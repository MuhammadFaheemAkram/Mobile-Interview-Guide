---
title: Delivery Guarantees and Stream Design
summary: "What at least once and exactly once really promise, a consumer killed between work and commit, three ways to make the target safe, and how to choose between batch and stream."
level: senior
tags: [streaming, exactly-once, idempotency, kafka, design]
checked: 2026-12-30
---

## Overview

After a restart on Tuesday night, the ledger of a shop is too high. One query shows how much:

```text
 rows | payments |   sum
------+----------+---------
 2500 |     2000 | 2500000
```

2,000 different payments, 2,500 rows. The configuration of the stream says `exactly_once_v2`, and the team chose it for exactly this case.

The surplus is a clue. It's not 487 or 513. It's 500, the number of messages that the last step takes from Kafka at once. That step is a small program that reads from Kafka and writes to Postgres. It saved a batch, and the machine was restarted before it could tell Kafka "done". So Kafka gave it the same 500 again.

The setting did what it promises: exactly once, **from Kafka to Kafka**. The database is outside of that promise.

Every stream has this moment: the work is done and the note about it isn't. You can't remove it. You can decide what happens after a crash in that moment: lose something, do something twice, or do something twice and make the second time harmless.

Interviewers love the sentence "Kafka has exactly once", because the next question shows who understood it. This page answers that question, and the larger one behind it: does this need a stream at all?

## How it works under the hood

### Where the crash can hit

A consumer does two things: the work, and the commit of its position. They go to two systems, so one comes first.

Here are both orders, each with a crash in between:

```play
kafka-crash
```

```mermaid
sequenceDiagram
  participant K as Kafka
  participant C as Consumer
  participant D as Table
  K->>C: 1000 to 1499
  C->>D: 500 rows
  Note over C: crash here
  K->>C: 1000 to 1499
  C->>D: 500 rows again
```

| Order | A crash in between means | Name |
| --- | --- | --- |
| Commit, then work | The messages are lost | At most once |
| Work, then commit | The messages come again | At least once |

For most data, twice is better than never, because you can recognise "twice" later. So choose at least once, and make the target able to handle a repeat.

I ran this: a topic with 2,000 payments, 500 at a time, and a consumer that was killed after its third save.

```text
saved 500 rows, offsets up to 499
saved 500 rows, offsets up to 999
saved 500 rows, offsets up to 1499
(killed, then started again)
saved 500 rows, offsets up to 1499
saved 500 rows, offsets up to 1999
```

One detail matters at night: the second start did nothing for about 45 seconds. Kafka still waited for the dead member until its session timed out.

### What "exactly once" means

No system can promise that your code **runs** exactly once. After a crash, someone has to try again. What can be promised is the **effect**: the result looks as if each message had been handled once.

Kafka does this with **transactions**. A program reads from one topic, writes to another, and saves its position, all in one transaction. After a crash, the unfinished part is marked as aborted.

I killed such a program in the middle as well. Then I counted the output topic twice, with the two settings of `isolation.level`:

```text
read_uncommitted   2500
read_committed     2000
```

All 2,500 messages are in the log. The reader decides whether it sees the aborted ones. In Java's client the default is `read_uncommitted`. In `librdkafka` clients, such as Python's, it's `read_committed`. So "exactly once" needs the setting on the writer's side **and** the right setting for each reader.

Kafka Streams has this built in, and Flink and Spark have the same idea for their own state: a checkpoint holds the counts and the position in the input together. For each of them, the last step out into another system needs its own answer.

### Three ways to make the target safe

**1. A key that makes the repeat visible.** Each message has an id, and the table allows it once:

```sql
insert into ledger (payment_id, cents)
values (1001, 1000)
on conflict (payment_id) do nothing;
```

With the same kill in the same place, this table had 2,000 rows. It's the simplest way, so try it first. The id must come from the source. An id that the consumer makes itself is new on each try.

**2. The position in the same transaction as the data.** The database stores what was done and how far. Then there's one commit and no gap. The code is below. It works for any database with transactions, even if messages have no good id.

**3. Replace a whole piece.** The result of one window or one batch replaces what was there: delete and insert in one transaction, or overwrite one partition. Spark passes a `batch_id` to `foreachBatch` for this. A repeated batch has the same id and the same rows, so writing it a second time changes nothing.

### An update can be repeated, an addition can't

Look at what the write **says**:

| Write | Twice gives |
| --- | --- |
| "Order 105 is shipped" | The same |
| "Add 10 to the total" | A wrong total |
| "Insert a row" | Two rows |

`set total = total + 10` inside an upsert looks safe, and it isn't. The upsert protects the row, not the sum. Store the single events with their id and add them up when you read. Or save the ids that were already added, in the same transaction.

### Old news that arrives last

After a retry, an old event can come after a newer one. "Paid" would then replace "shipped". Give each event a version from the source, and let the table refuse older ones:

```sql
insert into order_now as t (order_id, status, version)
values (105, 'paid', 2)
on conflict (order_id) do update
set
  status = excluded.status,
  version = excluded.version
where excluded.version > t.version;
```

I sent version 2, then 3, then 2 again. The third statement answered `INSERT 0 0`, and the order stayed "shipped".

### Things you can't take back

An email, a card payment and a push message have no transaction. If the process dies after the call, you don't know whether it worked.

Ask the other side to help: many payment services accept an **idempotency key** and give the first answer again for the same key. If there's no such help, choose which error is better. A second "your parcel has left" is annoying. A second charge isn't acceptable, so record the intent first, and check with the provider before you try again. The Safe Retries topic in the System Design track follows such a key all the way.

## In practice

### The position stored with the data

One row per reader and partition holds the next offset:

```sql
create table read_position (
  reader      text,
  topic       text,
  part        int,
  next_offset bigint not null,
  primary key (reader, topic, part)
);
```

When Kafka assigns partitions, the consumer asks the **database** where to start:

```python
def on_assign(consumer, partitions):
    for p in partitions:
        row = db.execute(
            "select next_offset from read_position "
            "where reader = %s and topic = %s and part = %s",
            (READER, p.topic, p.partition)).fetchone()
        if row is None:
            raise RuntimeError(f"no start position for {p}")
        p.offset = position[p.partition] = row[0]
    db.rollback()                  # ends the read transaction
    consumer.assign(partitions)
```

A missing row stops the program on purpose. Starting at 0 without a word could load everything again. So the rows are created once, when the job is set up.

Then the data and the new position are saved together. `messages` are those of one partition:

```python
def save(part, messages):
    following = messages[-1].offset() + 1
    with db.transaction():
        with db.cursor() as cur:
            cur.executemany(
                "insert into ledger values (%s, %s)",
                [to_row(m) for m in messages])
        moved = db.execute(
            "update read_position set next_offset = %s "
            "where reader = %s and topic = %s and part = %s "
            "and next_offset = %s",
            (following, READER, TOPIC, part, position[part]))
        if moved.rowcount != 1:
            raise RuntimeError("another reader has moved on")
    position[part] = following
```

I killed it twice, once right after the database commit and once right before. The table had 2,000 rows each time I let it finish, without a unique key.

The last condition, `and next_offset = %s`, is for a **zombie**: a consumer that was asleep, lost its partition to another one, and wakes up with old messages in its hands. Its position no longer matches, so its whole transaction is rolled back. Kafka has the same protection for its own transactions and calls it fencing.

### Duplicates inside one batch

A retry can put the same key twice into one batch. A single statement with several rows then fails in Postgres:

```text
ERROR:  ON CONFLICT DO UPDATE command cannot affect row
a second time
```

Keep only the newest version per key before you write the batch. `do nothing` has no problem with it.

### Batch, small batches, or a stream

Start from the question "who does what with the result, and how soon?"

| | Batch each night or hour | Small batches | Stream |
| --- | --- | --- | --- |
| Result after | Hours | 1 to 15 minutes | Seconds or less |
| Late events | Counted at the next run | Count the last days again | Need a rule |
| After a bug | Run the day again | Run the day again | Replay, with care |
| To operate | A failed run waits until morning | The same, more often | Runs all night, so somebody is on call |

The middle column is used less than it deserves. A query every five minutes that computes the last three days again has no state, forgives late events, and can be repaired by running it once more.

Take a stream when an action follows within seconds: block a card, call another courier, stop a machine. Or when the volume is so high that repeated counting costs more than keeping state.

### Design the replay before the first release

One day the code will have a bug, and you'll need to compute the last month again. A stream can do it if you prepared four things:

1. **The raw events are kept** longer than a bug needs to be found. Seven days in Kafka are rarely enough, so write them to object storage too.
2. **The new result goes to a new table.** Compare it with the old one, then switch the readers.
3. **Side effects have a switch.** A replay must not send last month's emails.
4. **Time comes from the event**, not from `now()`. Otherwise a replay puts March into December.

With this, one program can serve both the live flow and the correction. Older designs had two: a fast stream and a separate batch job with the same rules written twice (**lambda architecture**). Two versions of one rule drift apart. One code path that reads the log again is called **kappa architecture**. In practice, many teams mix: stream for the quick number, SQL over raw events for the final one, and a daily comparison of both.

> [!SENIOR]
> Prove the guarantee, don't only claim it. Two checks do most of it. In a test: kill the consumer between the write and the commit, start it again, and compare counts. In production: every day, compare the number of events and a sum at the source with those in the target. A difference of exactly one batch size tells you where to look.

## Pitfalls and interview traps

> [!TRAP]
> **"We use Kafka's exactly once, so duplicates can't happen."** From Kafka to Kafka, with readers on `read_committed`. Say what makes the database or the email safe.

> [!TRAP]
> **Auto-commit with slow work.** In Python's `confluent-kafka`, a timer confirms messages that are still in progress. In Java it happens in the next `poll`, so it bites when another thread does the work. Either way, a default setting can lose messages.

> [!TRAP]
> **Remembering the ids in memory or in a cache.** The memory is empty after the crash that causes the duplicate. A cache is a second system, and it can disagree with the database. Keep the ids where the effect is, in the same transaction.

> [!TRAP]
> **`on conflict do update set total = total + excluded.total`.** The second delivery adds again. Store events and sum them, or replace the total.

> [!TRAP]
> **Checking for duplicates only for an hour.** A replay or a week-old retry comes later than that. For money, a unique key without an end date is the safe choice.

## Interview questions

### Q1. What do at most once, at least once and exactly once mean in messaging?

At most once: I confirm the message and then work. If I crash in between, the message is lost. Fine for a metric that comes again in ten seconds.

At least once: I work and then confirm. If I crash in between, the message comes again. Nothing is lost, but something can happen twice. This is what most systems do.

Exactly once can't be promised for the running of my code, because after a crash someone must try again. It can be promised for the effect, inside one system or with help from the target. Kafka does it from topic to topic with transactions.

In practice I take at least once and make the write safe to repeat, for example with a unique key on the payment id. The result is what people mean by exactly once.

### Q2. Kafka supports exactly once. Why can your database still have duplicates?

Because the transaction ends at Kafka's border. It covers messages written to topics and the positions of the group. My insert into Postgres isn't part of it.

So this can still happen: the consumer saves 500 rows, the process is killed, the position wasn't committed, and after the restart the same 500 rows come again.

I have two good repairs. A unique key from the source, with `on conflict do nothing`. Or I store the position in Postgres, in the same transaction as the rows, and start from there after a restart. Then Kafka's own position is only for monitoring.

I'd also check the readers inside Kafka. If one of them uses `read_uncommitted`, which is the default in the Java client, it sees messages of aborted transactions too.

### Q3. How do you make a consumer idempotent?

I look at what the write says. "Set the status to shipped" can be repeated. "Add ten" can't, and "insert a row" can't without a key.

For inserts, I use an id that the source gave, and a unique constraint. For changing rows, an upsert with a version, so that an old event doesn't replace a newer one. For sums, I keep the single events and calculate the sum, or I write "seen" and "added" in one transaction. For whole windows, I replace the window.

For calls to others, I send an idempotency key that's the same for each try.

And I test it the direct way: run the handler twice with the same input and compare the tables. Then kill it between write and commit, and compare again. It takes an hour to write and finds this fault before customers do.

### Q4. What is wrong with this consumer that updates balances?

```python
for msg in poll_messages():
    event = json.loads(msg.value())
    if redis.set(f"seen:{event['id']}", 1, nx=True, ex=3600):
        db.execute("update account set balance = balance + %s "
                   "where id = %s", (event["cents"], event["account"]))
        db.commit()
    consumer.commit(msg)
```

It marks the event as seen **before** the balance changes. If the process dies between the two, the message comes again, Redis says "seen", and the money is never booked. Turning the order around gives the opposite fault: booked twice.

The mark and the effect are in two systems, so there's always a gap. The hour is a second problem: a replay tomorrow books everything again.

I'd put both into Postgres in one transaction: insert the event id into a table with a primary key and `on conflict do nothing`, and change the balance only if a row was inserted. No Redis, no time limit.

For money I'd go one step further and store the booking itself with the event id as a unique key. The balance is then a sum that can be checked.

### Q5. How does storing the offset in the target database give exactly-once results?

It turns two writes into one. The rows and the note "I've read up to 1,500" are saved in the same transaction. Either both are there or none.

After a crash, the consumer doesn't ask Kafka where it was. It reads the position from the database and starts there. If the crash was before the commit, the rows aren't there, and they come again. If it was after, the position is already further on.

Two details. When partitions move to another consumer, the new one must read the position from the database too. And an old consumer that wakes up late must not write any more. I update the position only where it still has the value that I started from. If no row was changed, I roll back.

It needs a target with transactions. For files or a search index, I use fixed names or ids, and replace.

### Q6. When would you choose a stream over a batch job?

When someone or something acts on the result within seconds or a few minutes, and waiting costs money. Blocking a stolen card, showing couriers on a map, stopping a machine.

If the result is read at a morning meeting, a batch job is better: it's simple to repeat, late events are included, and a failure at 2 am can wait until 7.

There's a middle that I propose often: small batches every few minutes that count the last days again. It feels live to most people and keeps the simplicity.

I ask for the decision behind "real time". If finance wants revenue live, I ask what they'd do at 14:05 that they can't do at 15:00. Often the answer is "nothing", and then we save a system that needs somebody on call.

### Q7. How do you repair a month of wrong results from a streaming job?

First I need the input. If Kafka keeps seven days, I read the older part from the raw events in object storage. If nobody kept them, the month can't be repaired from here, and I look for the source database.

I don't write over the live table. The corrected program runs as a second consumer group with its own checkpoint and writes to a new table. When it has caught up with the present, I compare both tables day by day. The days before the bug should be equal, and the differences after it should be explainable.

Then I switch the readers with a view, and keep the old table for some weeks.

Before I start, I check side effects. The second run must not send emails or push messages. I also limit its speed, so that a month of events doesn't slow the live job or the database.

### Q8. What is a zombie consumer, and how do you protect data from it?

A consumer that Kafka believes to be dead, but it's only slow: a long pause, a frozen virtual machine, a call that hung. Its partitions went to somebody else. Then it wakes up and still has messages in memory, and it writes them.

Now two processes write the same data, and the old one may replace newer values.

The protection must be at the target, because the zombie doesn't know its state. With the position in the database, I update it only where it still equals my starting value. The zombie's update finds no row, and its transaction is rolled back. With versions on the rows, its old values are refused.

Kafka does the same for its transactions: each new start of a producer with the same id gets a higher number, and the broker refuses the older one. That's called fencing.

### Q9. Events for one order arrive in the wrong order. How do you handle it?

First I find out why, because it often has a cause that I can remove. Maybe the events have no key and are in different partitions. Maybe two services publish about the same order. Or my own retries send a failed event again after newer ones.

I set the key to the order id, so the log keeps the order. For what remains, I make the write independent of the order. Each event carries a version from the source, and the table only accepts a higher one. That works when an event contains the full state: "order 105 is now shipped, version 3".

If an event is only a change, such as "one item added", skipping isn't allowed. Then I store all events and compute the state by sorting them by version. A gap in the versions tells me that one is still missing.

### Q10. You inherit a streaming pipeline that finance no longer trusts. What do you do in the first two weeks?

I measure before I repair. I take one closed month and compare the source with the target per day: count and sum. The shape of the error helps. A few days with a surplus of a fixed size point to restarts. A small loss each day points to late events. A jump on one date points to a release.

I tell finance what I found with numbers, and which report they can use until then. That's worth more than a promise.

Then I close the cause: a unique key at the target, or a daily count from raw events for the final number. I compute the wrong period again into a new table and let finance compare it.

And I leave the daily comparison running, with an alert that they can see too. Trust comes back when they notice that we find a difference before they do.

### Q11. Your team has the same revenue rule in a stream and in a batch job, and they differ. What do you change?

I'd stop maintaining the rule twice. For next week, I find the differences: usually refunds, time zones, late events, or orders that were cancelled later. I write down which version is right, with finance.

Then I choose one place for the rule. One way: the final number always comes from SQL over the raw events, and the stream shows only a simple count that's called preliminary. Another way: one program for both, which reads the log live and can read it again for corrections.

I prefer the first for revenue, because SQL can be read and checked by more people. The second fits when the live number must be exact, such as a credit limit.

In both cases I compare the two each day, with a limit such as 1%. Then the next difference is an alert and not a discussion in a meeting.

## Problem solving

### Problem 1: Loyalty points

A cinema chain gives 10 points for each ticket. Events `TicketBought` and `TicketRefunded` are in Kafka, with the member's id as the key. The app shows the points a few seconds after the purchase. Design the consumer so that points are right after crashes, repeats and a replay of the last year.

#### Solution

Don't store a total that's added to. Store each booking:

```sql
create table point_booking (
  event_id   uuid primary key,
  member_id  bigint not null,
  points     int not null,
  booked_at  timestamptz not null
);
create index on point_booking (member_id);
```

`TicketBought` writes +10, `TicketRefunded` writes -10, both with `on conflict (event_id) do nothing`. A repeat changes nothing, and a replay of a year neither. `booked_at` is the time in the event and not `now()`.

The app needs `sum(points)` for one member. That's a few hundred rows with an index, so it's fast. If it's ever too slow, keep a total as well, and change it in the same transaction, only when the booking was really inserted.

A refund can arrive before the purchase if two services publish them. With bookings it doesn't matter: -10 and +10 give 0 in either order. The app should show 0 in place of a negative number for that second.

### Problem 2: Find the gap

A consumer reads orders, writes a file to object storage every 1,000 messages, and then commits. The file name is `orders-<current time>.parquet`. Once a week, the number of orders in the warehouse is higher than in the shop. Why, and what's the smallest repair?

#### Solution

The crash hits between the file and the commit. After a restart, the same 1,000 messages are written again. The name contains the current time, so it's a **new** file, and the warehouse loads both.

Make the name follow from the content: topic, partition and first offset.

```text
orders/p3/offset-0000048000.parquet
```

After a crash, the consumer starts at the last committed offset. So it writes the same name again and replaces the first try. This works if it commits after each file.

Then look at who loads the files. If the warehouse has already loaded the first try, it must not add the second. That's easy when both hold the same rows: cut at fixed offsets, such as each multiple of 1,000, and let the loader skip names that it knows. If you cut by time, the second try can hold more rows or fewer. Then let the loader replace the rows of that file, or remove duplicates by order id in the warehouse. A table format can go further and save the offsets in the same commit as the files.

For the orders that are already there twice, keep one row per order id.

## Recap

- Between the work and the commit there's always a moment for a crash. Work first, then commit, and expect repeats.
- Exactly once describes the effect, and has a border. Kafka's ends at Kafka.
- Make the target safe: a unique id from the source, the position in the same transaction, or replacing a whole piece.
- Setting a value can be repeated. Adding can't.
- Versions stop old news. A condition on the position stops zombies.
- For emails and payments, use an idempotency key, or decide which error is better.
- Small batches that count the last days again are often enough. A stream needs a reason that acts within seconds.
- Plan the replay: raw events kept, new table, side effects off, time from the event.
- Kill the consumer in a test, and compare source and target each day.
