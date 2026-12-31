---
title: Event Time, Windows and Watermarks
summary: "When may a program say 'this hour is finished' if phones send their events days later? Windows, watermarks, late events and state, run in Spark and Flink with the same twelve events."
level: advanced
tags: [streaming, event-time, windows, watermarks, spark, flink]
checked: 2026-12-30
---

## Overview

A chart shows how often the app of the shop Tarn was opened, hour by hour. On Saturday evening, the hour from 14:00 to 15:00 says 212. On Tuesday somebody opens the same chart for the same hour, and it says 340. No code was changed, and no event was loaded twice.

Tarn sells outdoor gear. On a sunny Saturday, many customers are on a mountain without a network. The app keeps its events and sends them when the phone is online again:

```text
received_on  opens  total
2026-05-02     212    212
2026-05-03      61    273
2026-05-04      52    325
2026-05-05      15    340
```

Both numbers were right on the day they were read. The question is what "the number for 14:00" means, and when it's finished.

Each event has two times. **Event time** is when it happened, on the phone. **Processing time** is when your program sees it. A nightly job can ignore the difference for a while. A program that runs all day and shows results at once can't: it must decide when to stop waiting.

Three ideas do that work. A **window** cuts endless data into pieces of time. A **watermark** says "I believe everything up to here has arrived". A **lateness rule** says what happens to events that prove the belief wrong. Interviewers ask you to explain them with an example, so this page has one with twelve events that you can follow by hand.

## How it works under the hood

### Windows: cutting time into pieces

| Kind | What it is | Example |
| --- | --- | --- |
| Tumbling | Fixed length, side by side | Orders per 10 minutes |
| Hopping (sliding) | Fixed length, they overlap | Last hour, new value every 5 minutes |
| Session | Ends after a pause | One visit to the app |

In a tumbling window, each event belongs to one window. In a hopping window of 60 minutes with a step of 5, it belongs to twelve, so the program does twelve times the counting.

A window includes its start and excludes its end. An event at 14:10 belongs to 14:10 to 14:20, and not to the window before.

A session has no fixed length. If two sessions are open and a late event falls into the gap between them, they become one. So sessions are harder to finish and harder to correct.

### The watermark: a belief about time

The program can't know what is still on its way. It makes a simple guess: the **newest event time it has seen, minus a delay** that you choose.

Take windows of 10 minutes and a delay of 10 minutes. The newest event is from 14:26. The watermark is 14:16. The program now believes that all events up to 14:16 have arrived. So the window 14:00 to 14:10 is finished: its result goes out, and its counter is deleted.

```mermaid
stateDiagram-v2
  [*] --> Open: first event
  Open --> Open: event in time
  Open --> Closed: watermark passes the end
  Closed --> [*]: result written, state deleted
  Closed --> TooLate: event arrives after all
```

Look at what moves the watermark: **events**, not the clock on the wall. If no event arrives, time stands still inside the program, and the last window stays open. On a quiet night, the count for 23:50 may appear in the morning.

### Twelve events, step by step

These events reached the program in six small groups. Each time is an event time on 2 May. I ran it with Spark 4.3, tumbling windows of 10 minutes, a delay of 10 minutes:

| Arrives | Watermark after | Finished |
| --- | --- | --- |
| 14:01, 14:04, 14:09 | 13:59 | |
| 14:12, 14:07 | 14:02 | |
| 14:21, 14:26 | 14:16 | 14:00 has 4 |
| **14:08**, 14:27 | 14:17 | |
| 14:41 | 14:31 | 14:10 has 1, 14:20 has 3 |
| **14:19**, 14:44 | 14:34 | |

- 14:07 came after 14:12. That's out of order, but within the delay, so it was counted.
- 14:08 came when the watermark was 14:16. Its window was already written and deleted. The event was dropped.
- 14:19 was dropped for the same reason.

At the end I counted the same twelve events with a normal batch query. It gives 5 for 14:00 and 2 for 14:10. The stream said 4 and 1. Nothing failed. The stream had a rule, and two events were outside it.

> [!NOTE]
> The promise goes in one direction. Spark guarantees that events less late than the delay are counted. Later ones **may** be dropped, but if their window is still in memory, they can be counted as well. So don't use the watermark as an exact filter.

### State: what the program must remember

Every open window is a counter in memory, and so is each key. That's called **state**. With 10-minute windows and a delay of 10 minutes, there are two or three windows per key. With a delay of 3 days, there are more than 430.

Without a watermark, the state is never deleted. Such a program runs well for weeks and then dies for lack of memory.

State must survive a crash. So the program saves it regularly to safe storage, together with its position in the input. That's a **checkpoint**. After a restart, it loads the last one and reads on from there.

### The delay is a price

A long delay gives fuller numbers and later results. A short one is fast and loses more. You can't have both from one number, so measure how late your events are. This needs both times in the table:

```sql
with late as (
  select extract(epoch from received_at - occurred_at)::int as sec
  from app_events
)
select
  percentile_disc(0.5) within group (order by sec) as p50,
  percentile_disc(0.95) within group (order by sec) as p95,
  percentile_disc(0.99) within group (order by sec) as p99,
  round(100.0 * avg((sec > 600)::int), 1) as pct_over_10_min
from late;
```

```text
 p50 | p95 | p99  | pct_over_10_min
-----+-----+------+-----------------
  14 | 335 | 7200 |             3.0
```

This is invented data in a typical shape: half of the events arrive within 14 seconds, and the last percent takes from two hours to days. No delay is good for all of them. Ten minutes loses 3%. Two hours loses 1% and makes each result two hours old.

The usual answer is two paths: the stream shows a quick number, marked as preliminary, and a batch job counts the day again when the late events are in.

## In practice

### The window in Spark

**Structured Streaming** is Spark's way to treat a stream as a table that grows. It works in small batches, one after another.

```python
events = (spark.readStream
    .schema("id int, name string, occurred_at timestamp")
    .json("in"))

per_window = (events
    .withWatermark("occurred_at", "10 minutes")
    .groupBy(F.window("occurred_at", "10 minutes"))
    .count())

query = (per_window.writeStream
    .outputMode("append")
    .foreachBatch(save)             # your function
    .option("checkpointLocation", "checkpoints/opens")
    .start())
```

`withWatermark` must come before `groupBy` and use the same column. Forget it, and Spark refuses to start in `append` mode, because it would never know when a window is finished.

The **output mode** decides when you see a result:

| Mode | You get | The target must |
| --- | --- | --- |
| `append` | Each window once, when it's finished | Accept new rows |
| `update` | A row each time a count changes | Replace rows by key |
| `complete` | All windows, each time | Accept a full rewrite |

With `update`, the same twelve events gave 3 for 14:00 after the first group and 4 after the second. The screen is fresh, and the number can still grow. If the target adds rows in place of replacing them, 14:00 appears twice, and the sum is 7.

### See what was dropped

Nobody tells you about late events. You have to ask:

```python
for progress in query.recentProgress:
    for op in progress.stateOperators:
        print(progress.batchId, op.numRowsTotal,
              op.numRowsDroppedByWatermark)
```

In the run above, the batches with 14:08 and 14:19 reported one dropped row each. So zero means that nothing was lost.

But it isn't a count of events. Spark adds up each batch first and drops the result, so I sent four late events for one window in one batch, and the counter said 1. Use it as an alarm. For the real share, compare the time of receipt with the event time in the raw table. If the share of late events jumps from 0.5% to 8% after an app release, the release has a problem with sending, and the chart looks only a little low.

`numRowsTotal` is the size of the state. It should go up and down with the day. If it only goes up, find out which key never closes.

### The same window in Flink

**Apache Flink** handles events one by one and keeps its state next to the computation. In its SQL, the watermark is part of the table:

```sql
create table app_events (
  id int,
  occurred_at timestamp(3),
  watermark for occurred_at
    as occurred_at - interval '10' minute
) with ('connector' = 'filesystem', ...);

select window_start, window_end, count(*) as opens
from tumble(
  table app_events,
  descriptor(occurred_at),
  interval '10' minutes)
group by window_start, window_end;
```

I fed the same groups to Flink 2.4, and it gave the same results: 4, 1 and 3, with the two late events dropped without a message. In Flink's Java and Python interface you have two more tools. **Allowed lateness** keeps a finished window for some time and writes a corrected result when a late event comes. A **side output** sends events that are too late to another place, where you can count or store them.

With ten more minutes of allowed lateness, the same events gave 14:00 twice: first 4, then 5, when 14:08 arrived. So the target must replace the old number. 14:19 was too late even for that and went to the side output.

Which one should you choose? Spark's small batches give results after seconds, or after some hundred milliseconds. If the team has Spark jobs already, it's one tool less. Flink is stronger when each event must be handled at once, or with large state and many timers. Spark has also had a real-time mode since 4.1, with limits: it reads from Kafka and works in update mode only.

### The mechanism in thirty lines

If an interviewer asks how a watermark works, write this. It handles one event at a time:

```python
from collections import Counter

WINDOW, DELAY = 10, 10          # minutes
opens, newest = Counter(), 0

def handle(t):                  # t: event time in minutes
    global newest
    start = t - t % WINDOW      # the window it belongs to
    if start + WINDOW <= newest - DELAY:
        print("too late", t)
        return
    opens[start] += 1
    newest = max(newest, t)
    for s in sorted(opens):
        if s + WINDOW <= newest - DELAY:
            print("window", s, "has", opens.pop(s))
```

It finds the same results for the twelve events: 4, 1, 3, and two too late. What's missing for real work is the difficult part: many keys, state on several machines, and a crash in the middle.

### One slow partition, one wrong clock

A topic in Kafka has several partitions, and each has its own newest event. Flink takes the **smallest** of their watermarks, because the slowest partition may still have old events.

So one partition without any traffic holds back all windows. Everything is healthy, and no result comes out. I ran it with a second input that was silent for a minute: no window was written in all that time. The setting `withIdleness` says after which silence an input is ignored. With one second, the windows came as usual. The price is that events from the silent input can be late when it wakes up.

In Spark's Kafka source, all partitions count together, so the danger is another one: a partition that's behind has its events dropped as late.

The opposite is worse. One phone with a wrong clock sends an event from the future. I put a single event with the time 16:12 between the ones from 14:00. The watermark jumped to 16:02, the open window was closed, and **every correct event after it was dropped**. It stays that way until real time catches up, two hours later.

Protect the program at the door: if an event is more than a few minutes ahead of the server's clock, don't let it reach the watermark. Put it in a separate table, or use the time of receipt for it.

> [!SENIOR]
> Say who decides about the delay. It's a promise to the reader: "the live number is about 20 minutes old and about 3% too low; the final number is there at 9 am on the third day". Write that next to the chart. Without it, two people compare Saturday's 212 with Tuesday's 340, and stop trusting both.

## Pitfalls and interview traps

> [!TRAP]
> **Counting by the time of receipt because it's easier.** The chart is stable, and it shows when phones found a network. Monday at 8 looks like a rush hour for hiking.

> [!TRAP]
> **"The watermark is the current time minus ten minutes."** It follows the newest event, not the clock. Without events it stops, and one event from the future moves it for everybody.

> [!TRAP]
> **"Late events are dropped, that's fine."** Fine for a live chart, wrong for invoices. Keep the raw events, so that a batch can count again.

> [!TRAP]
> **A grouping or a duplicate check without a watermark.** The state grows for ever. It passes each test and fails after weeks. For repeated events with the same id, Spark has `dropDuplicatesWithinWatermark`.

> [!TRAP]
> **`update` mode into a table that only appends.** Each correction becomes a new row, and sums count the window several times. Write with an upsert on window and key.

## Interview questions

### Q1. In streaming, what is the difference between event time and processing time?

Event time is when something happened, written by the device or service that saw it. Processing time is when my program handles it. Between them are the network, a queue, a restart, or a phone that was offline for two days.

If I count by processing time, the result depends on how the system felt that day. After an outage of an hour, all events arrive at once and I'd see a peak that never happened. A replay of old data would put everything into today.

With event time, a replay gives the same windows as the first run. The price is that I must decide how long to wait for late events. I store both times, always. The difference between them tells me how late my data is, and that's how I choose the delay.

### Q2. Explain a watermark with a simple example.

It's a statement by the program: I don't expect events older than this any more. Usually it's the newest event time minus a delay.

Say I count per ten minutes, with a delay of ten minutes. Events come from 14:01, 14:09 and 14:12. The newest is 14:12, so the watermark is 14:02, and the window from 14:00 to 14:10 stays open. Now one from 14:26 arrives. The watermark is 14:16, the window is written and its counter is deleted. If an event from 14:08 comes after that, it's too late.

So the watermark does two jobs: it decides when a result can be given, and when memory can be freed. It isn't a guarantee about the world. It's a guess, and I choose how careful the guess is.

### Q3. In Spark or Flink, what happens to events that arrive later than the watermark allows?

It depends on what I set up, so I decide it before the first late event.

By default they're dropped, in Spark and in Flink, and without an error. In Flink I can keep a finished window for longer and send a corrected result, or send late events to a side output. In Spark, the query's progress tells me that rows were dropped, and I count late events in the raw data, because Spark's counter works on rows that are already added up.

In a live chart I accept the loss and show that the number is preliminary. For anything with money, I don't rely on the stream alone. All raw events are stored first, and a daily job counts again when most late events are in. The stream gives a fast answer and the batch gives the final one.

### Q4. How do you choose the watermark delay for a streaming job?

From data. I take the difference between time of receipt and event time for a few weeks and look at the 50th, 95th and 99th percentile.

For server events, the 99th is often seconds, so one minute is plenty. For phones, half arrive in seconds and the last percent takes hours or days. No delay covers that.

Then I ask what the result is for. An alert about failed payments must come within a minute, so I choose a short delay and accept a small error. A daily report can wait.

I also calculate the state: delay divided by window length, times the number of keys. A delay of three days with ten-minute windows and a million keys is a lot of memory for the last one percent. There I'd let a batch job correct it.

### Q5. What are tumbling, hopping and session windows, and when do you use each?

Tumbling windows have a fixed length and don't overlap: orders per hour. Each event is in one window, so I can add the windows up.

Hopping windows have a fixed length and a smaller step: "the last 60 minutes, new every 5". They're smooth, and good for alerts. An event is counted in several windows, so adding them up is wrong.

Session windows belong to one user and end after a pause, for example 30 minutes without an event. They answer "how long was a visit".

Sessions cost the most. They can grow, two can join when a late event falls between them, and I need state for each active user. If the question is only "how many visits yesterday", I'd compute sessions in a nightly SQL query.

### Q6. A streaming job is running and healthy but writes no results. What could be the reason?

First I check if the watermark moves. In append mode, a window is written only when the watermark has passed its end.

Reasons that I'd go through. The delay: with one hour of delay, the first result comes after more than an hour. A partition without traffic: where the program takes the minimum over all partitions, one silent one stops the time. In Flink, an idle timeout repairs that. No new events at all, so the last window stays open, which is common in a test with ten messages. Or the time column is wrong, such as seconds read as milliseconds, and all events are from January 1970.

I look at the current watermark in the job's metrics, compare it with the newest event time per partition, and usually see which one it is.

### Q7. What is wrong with this Spark streaming query?

```python
(events
    .groupBy(F.window("occurred_at", "5 minutes"), "customer_id")
    .count()
    .writeStream
    .outputMode("update")
    .foreachBatch(lambda df, i: df.write.mode("append")
                  .saveAsTable("activity"))
    .start())
```

There are three faults. No watermark: the program keeps a counter for each customer and each five minutes for ever, until the memory is full.

`update` sends a row each time a count changes, and the table is written with append. So one window appears with 1, then 3, then 4. Someone who sums the column gets 8 in place of 4.

And there's no checkpoint location. After a restart the query may start from the beginning or skip data, depending on the source and the defaults.

I'd add `withWatermark` before the grouping, set a checkpoint, and either use append mode, which writes each window once, or keep update and `merge` into the table by window and customer.

### Q8. What is state in a stream processor, and what can go wrong with it?

It's everything that the program must remember between events: open windows, ids already seen, the last status of an order. Unlike in a batch job, it lives for as long as the job runs.

It can grow without limit if nothing removes it. So each piece of state needs an end: a watermark or a time to live.

It must survive a crash. The program saves it in checkpoints together with its position in the input. If I lose the checkpoint, I lose the counts.

And it ties me to the code. When I change the grouping or the windows, the old state may no longer fit. Then I start the new version beside the old one with a fresh checkpoint, let it read some days again, compare, and switch. I plan that before the first release, because the first change comes soon.

### Q9. A phone with a wrong clock sends events from the future. What does it do to a streaming job, and how do you protect it?

If the watermark follows the newest event time, one such event moves it forward. An event that's two hours ahead makes the program believe that everything before is finished. It closes the open windows, and correct events of the next two hours are dropped as late. One phone empties the dashboard.

I check the time where events enter. The server adds its own time of receipt. If the event time is more than a few minutes ahead of it, the event goes to a separate table, or it gets the time of receipt with a mark.

Better still, the app sends its own clock with each batch. The server compares that with its clock and corrects all events of the batch by the difference.

I also alert when the watermark is ahead of real time. That can't happen with correct clocks.

### Q10. The product owner wants the live dashboard and the monthly report to show exactly the same numbers. What do you answer?

They can use the same rules, and they can't be equal at each moment. The live number is made while events are still on their way. For our app, 3% arrive after more than ten minutes, and some after days.

I'd offer a clear agreement. Until the third day, the number is called preliminary, and the dashboard says so. After that, a batch job counts the day again from the raw events and replaces the live value. From then on, both places read from the same table, so they agree.

I'd also measure the usual gap. "Live is 2 to 4% below final" makes the live number useful. And if the gap is suddenly 10%, that's an alert.

If they still want one number with no change afterwards, the honest way is to show the day only when it's complete.

### Q11. When is a stream processor too much, and what do you do instead?

When nobody acts within minutes on the result. A job that runs every ten minutes and counts the last three days again from the raw table is much simpler. Late events are included at the next run, there's no state to lose, and I can repair it by running it again.

I'd ask what someone does with the number at 14:07 that they couldn't do at 14:15. For a fraud check or a courier map there's an answer. For most dashboards there isn't.

The cost of a stream is less the software than the attention: it runs all night, it can fall behind, and an upgrade must keep the state. I'd start with small batches and keep both times in the data. Then a later move to a stream changes the engine, and not the meaning of the numbers.

## Problem solving

### Problem 1: Work it out by hand

Tumbling windows of 5 minutes, delay of 5 minutes, one event at a time. A window closes when the watermark is at or past its end. The events arrive in this order:

```text
09:01  09:03  09:07  09:04  09:11  09:02  09:16  09:09
```

Which windows are written, with which counts, and which events are too late?

#### Solution

| Event | Watermark | What happens |
| --- | --- | --- |
| 09:01, 09:03 | 08:58 | 09:00 has 2 |
| 09:07 | 09:02 | 09:05 has 1 |
| 09:04 | 09:02 | In time: 09:00 has 3 |
| 09:11 | 09:06 | **09:00 is written with 3** |
| 09:02 | 09:06 | Too late |
| 09:16 | 09:11 | **09:05 is written with 1** |
| 09:09 | 09:11 | Too late |

Two windows are still open: 09:10 with 1 and 09:15 with 1. If no event follows, they stay open for ever.

An engine that works in small batches moves its watermark after each batch, so an event can be saved by arriving in the same batch as the one that would have closed its window. Say that when you're asked for exact numbers.

### Problem 2: Alert on failed payments

A shop wants an alert when more than 5% of card payments fail within 5 minutes. Events come from the shop's own servers, 99% within 3 seconds. In a quiet night there are ten payments an hour. Choose the window, the delay and the rule.

#### Solution

**Window:** 5 minutes with a step of 1 minute, so a problem is seen after about a minute and not only at the end of a fixed window.

**Delay:** 10 seconds. The events come from servers, so there's little to wait for. An alert that's late is worse than one missing event.

**Rule:** a share alone is dangerous with small numbers. In a quiet night, one failed payment out of one is 100%. Ask for both: more than 5% **and** at least 10 failures, for example. For the night, add a slower rule: more than half failed within the last hour.

**The silent case:** if the payment service is down, no events arrive. The watermark stands still, no window closes, and no alert comes. So a second alert must use the real clock: "no payment event for 15 minutes in the daytime". It must not live in the same job, since the job itself can be what's broken.

## Recap

- Event time is when it happened, processing time is when you saw it. Store both.
- Windows cut the stream. Tumbling ones can be added up, hopping ones can't, sessions are the expensive kind.
- A watermark is the newest event time minus a delay. It closes windows and frees memory.
- It moves with events. No events: it stops. One event from the future: it jumps, and good events are lost.
- Late events are dropped in silence by default. Count them in the raw data.
- Choose the delay from measured lateness, and say what it means to the reader.
- State needs an end and a checkpoint.
- `append` gives finished windows. `update` needs a target that replaces rows by key.
- Fast and preliminary from the stream, final from a batch over the raw events.
