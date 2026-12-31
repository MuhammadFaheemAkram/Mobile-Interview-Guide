---
title: A Real-Time Courier Dashboard
summary: "9,000 couriers, a live map and a list of orders that will be late: why the whole thing fits in a few small machines, how one phone with a wrong clock emptied the screen, and what a counter does when a message comes twice."
level: senior
tags: [data-engineering, streaming, kafka, real-time, system-design]
checked: 2026-12-30
---

## Overview

The screen in the control room of a meal delivery company shows how many couriers are riding in the harbour district. One line for every ten seconds:

```text
19:11:40   415
19:11:50   415
19:12:00   181
19:12:10     0
19:12:20     0
```

Nobody has stopped. All 415 are on their bikes and their phones keep sending. No machine is down, no error is logged.

At 19:12:02, one courier's phone set its clock two hours ahead. Its points now carry the time 21:12. The program that counts them has a sensible rule: "points that are more than 30 seconds older than the newest one are too late, ignore them." The newest one is now from 21:12. So everybody else is too late.

In a nightly job, one wrong point would be one wrong point. A program that runs all day and decides by itself what "too late" means can be stopped by it.

> "We deliver meals with 9,000 couriers in twelve cities. The operations team wants a live screen: where is everybody, and which orders will be late? Design it."

This is the streaming case. A **stream** is data that never ends, handled piece by piece while it arrives. Interviewers push on what "live" is worth, on messages that come late, twice or in the wrong order, on state that must survive a restart, and on this: how would you count last Tuesday again?

The rider's app, the offer to a courier and the connection to the phones are the Ride-Hailing case in the System Design track. This page starts behind the server that receives the points. The six steps come from The Data Design Framework.

## Step 1: Ask first

| You ask | They answer | What it changes |
| --- | --- | --- |
| Who does what when they see it? | A dispatcher calls the courier or gives the order to another one | A list to act on matters more than a map |
| How old may the number be? | "If I hear it within 30 seconds, I can still do something" | Seconds, not milliseconds |
| How wrong may it be? | A courier missing on the map: fine. A late order missing in the list: not | Two streams with different care |
| What is "late"? | Later than the time that we promised to the customer | The promise must be stored with the order |
| How many people look? | About 60, in one room and at home | Compute once, show to all |
| Who gets up at night? | Two engineers in turns, delivery ends at 1:00 | Few moving parts |

The second answer decides the price. People who say "real time" often mean "before the customer calls". Thirty seconds allow ordinary tools. A tenth of a second wouldn't.

**Out of scope:** choosing a courier for an order, the customer's map, paying couriers.

## Step 2: Sums that decide something

```python
couriers, every = 9_000, 5            # riding at the peak, seconds
points = couriers / every
print(f"{points:,.0f} points a second, {points * 150 / 1e3:.0f} KB a second")
print(f"last positions in memory: {couriers * 200 / 1e6:.1f} MB")

points_day = 12_000 * 5 * 3600 / every    # 12,000 shifts of 5 hours a day
print(f"{points_day / 1e6:.0f} million points a day, "
      f"{points_day * 25 / 1e9:.1f} GB stored, suppose 25 bytes each")

per_second = couriers * 2.5 / 3600    # 2.5 orders an hour each, 7 events an order
print(f"{per_second:.1f} orders a second, {per_second * 7:.0f} order events")
print(f"open orders at the peak: {per_second * 35 * 60:,.0f}")

month = 3 * 150 + 2 * 40 + 250        # suppose: brokers, workers, database
print(f"a month: machines {month}, positions of 30 days "
      f"{30 * points_day * 25 / 1e12 * 23:.2f} dollars")
```

```text
1,800 points a second, 270 KB a second
last positions in memory: 1.8 MB
43 million points a day, 1.1 GB stored, suppose 25 bytes each
6.2 orders a second, 44 order events
open orders at the peak: 13,125
a month: machines 780, positions of 30 days 0.75 dollars
```

- **All current positions fit in 2 MB.** *The state that a stream must remember is tiny. One process can hold it.*
- **44 order events a second.** *Postgres handles that without effort. The important half of the system can live in a normal table.*
- **13,000 open orders.** *The question "which are late?" may be asked of the whole table every five seconds.*
- **The machines cost 780 a month, day and night.** *A nightly job for the same data costs a few dollars. The price of live is mostly machines that never stop, and the two people who are on call.*

Most candidates hear "9,000 couriers, live" and draw a cluster for a stream processor. The sums say that a laptop could do it. What we need several machines for is safety, not speed.

## Step 3: What is one row?

| Table | One row is | How it changes |
| --- | --- | --- |
| `courier_now` | One courier, with the last known point | Overwritten every 5 seconds |
| `order_now` | One order, with its newest status and its promise | Overwritten at each step |
| `order_events` | One step of one order: placed, accepted, picked up, delivered, or cancelled | Only added to |
| `positions` | One point of one courier | Only added to, kept 30 days |
| `zone_minutes` | One zone in one minute: riding, open, late, at risk | One row a minute, for ever |

Two of them say **how it is now**, three say **what happened**. That's the split to name aloud. The screen reads the first kind. Every question about yesterday needs the second. If you only build the first, the operations manager asks on Friday "how was Tuesday?", and nobody can answer.

`zone_minutes` is a series of snapshots. You can average it over time. You can't add it up: an order that's late for 20 minutes appears in 20 rows.

Each order event carries a `version` that counts up per order. It's made by the order service in the same transaction as the change. We'll need it in step 5.

> [!NOTE]
> **Coming from mobile or backend:** `order_now` is the state in your view model, and `order_events` are the actions that led to it. A reducer that applies an old action twice shows nonsense on one screen. Here the same mistake shows it to 60 people who send couriers across the city.

## Step 4: The drawing

```mermaid
flowchart TD
  G["Gateways, order service"] -->|1| K["Kafka: two topics"]
  K -->|1| W["Workers"]
  W -->|1| N["Tables of now"]
  N --> S["Screens, every 5 s"]
  K -->|2| L["Files, by hour"]
  L -->|2| B["Nightly job, replay"]
```

**Kafka** is a log on several machines. Programs write messages to the end, and readers keep their own place in it, called the offset. A **topic** is one such log, divided into **partitions** so that several workers can share it. Messages with the same key go to the same partition and stay in order there. Positions have the courier's id as key, order events the order's id.

1. **Live:** message, log, worker, table, screen. The screen asks every 5 seconds for a finished result, computed once for everybody.
2. **What happened:** a second reader writes all messages to files, hour by hour. A nightly job makes clean tables from them, and any day can be computed again.
3. **Forget:** a courier is an employee, and this is a record of where a person was, second by second. Points exist only during a shift, exact points live for 30 days, and after that only the zone and the minute stay. Dispatchers see today, not last month.

**How old is what I see?** Up to 5 seconds until the phone sends, about one until it's in the table, up to 5 until the next result, up to 5 until the screen asks. That's about 16 in the worst normal case, and 30 are allowed. This sum is better than the word "real time".

**Trace one late order.** Order 81 is promised for 19:40. At 19:15 a courier accepts it. The event goes into the log, the worker sets `order_now` to version 2. At 19:23, the next result says that accepted orders need 18 more minutes at this hour. 19:41 is later than 19:40, so the order turns yellow. The dispatcher sees it 17 minutes before the promise breaks, and that is the whole reason for the system.

## Step 5: Decisions with a price

### How much streaming machinery?

| On the card | |
| --- | --- |
| Choice | Kafka as a managed service, two small workers in Python, Postgres for the tables of now |
| Refused | A stream processor such as Flink or Spark. It brings windows, joins and state of any size. We have 2 MB of state and no team for it |
| Refused | No log at all: gateways write directly into Postgres. It works at this size. But there's no second reader, no replay, and a slow database pushes back into the gateways |
| Price | About 780 a month, and offsets, keys and restarts are our own work |
| I'd change my mind | When questions need long windows or joins of two streams, such as "weather against speed per street over 30 minutes" |

The second refusal is a close call. For one city and one team, a table with an index is a good start. The log earns its place when a second reader appears, and here it's there from day one: the files for the night.

### Which clock counts?

There are two times on each point. **Event time** is when it happened, by the phone. **Arrival time** is when our gateway got it. A **watermark** is the program's belief about how far time has moved: "I've seen everything up to 19:11:50". Many programs take the newest event time minus an allowed delay. That's how one phone could move it by two hours.

For positions, I bring both clocks together at the door:

```python
if at > now + timedelta(seconds=10):
    at = now                          # wrong clock: use our own
newest = max(newest, at)
if at < newest - timedelta(seconds=30):
    continue                          # too late: dropped
```

`at` is the phone's time, `now` is the gateway's. With this one rule, my small simulation of the evening shows 415 couriers in every line. A clock that's **behind** harms only its own courier, whose points are always too old. So count how often the rule fires per phone, and tell the app to use the server's time. For a live map, the arrival time alone would even do. I keep the phone's time, because after a tunnel a batch of old points arrives at once, and they shouldn't draw the bike where it isn't.

The opposite failure is a clock that stands still. If a program reads twelve partitions and waits until all have passed 19:12, one silent partition stops every result. That's normal at night, when a small town has no couriers. Stream processors have a setting to declare a partition idle. In our workers, time also moves when no message comes.

> [!SENIOR]
> Say which clock each number uses. "The map uses the last known point and shows its age. The late list uses our server's time, because a promise to a customer is broken by real time and not by a phone's. The nightly table uses event time, since it should come out the same whenever we run it."

### A message comes twice

A worker takes 100 messages, writes to the database, and then tells Kafka how far it has read. If it dies between the last two steps, the next worker gets the same 100 again. Kafka's word for this is **at least once**. Nothing is lost, and some things come twice.

I tried it with 750 order events on a real broker. The worker keeps a counter of deliveries, and also this table (the full version writes the zone and the promise too):

```sql
insert into order_now (order_id, version, status, changed_at)
values (%(order_id)s, %(version)s, %(status)s, %(at)s)
on conflict (order_id) do update
set version = excluded.version,
  status = excluded.status,
  changed_at = excluded.changed_at
where order_now.version < excluded.version
```

The first worker is stopped after writing its seventh batch and before reporting it. A second one goes on. Then I read everything again from the start:

```text
                    counter  table
worker stopped          100    100
second worker done      153    150
everything again        303    150
```

There were 150 deliveries. The counter believes in 153, and after the replay in 303. The table is right each time, because writing the same version again changes nothing. The `where` line also protects against an old message that comes after a newer one.

**The rule:** in a live system, don't count messages. Keep the newest state per thing, and count the things. "How many are late?" is then a query on 13,000 rows:

```sql
select s.zone,
  count(*) as open,
  count(*) filter (
    where s.promised_at < :'at') as late,
  count(*) filter (
    where s.promised_at >= :'at'
      and s.promised_at < :'at'::timestamptz
        + make_interval(mins => n.minutes)
  ) as at_risk
from order_now s
join still_needed n using (status)
group by s.zone
order by s.zone;
```

```text
zone     open  late  at_risk
harbour     3     1        1
north       2     0        2
```

`:'at'` is the moment that we ask about, a variable of `psql`. `still_needed` has one row per status: how many minutes an order usually still takes when you see it there. Here that's 25 for placed, 18 for accepted, 9 for picked up. Measure it at any moment and not only at the change of status. Then an order that is stuck in "accepted" turns yellow as well. Delivered and cancelled aren't in the table, so finished orders fall out of the join.

A nightly job computes these minutes from the last four weeks, per zone and hour. That's a good use of slow data in a fast system.

Which minutes, though? With the average, a large part of the orders take longer, and the warning comes too late for them. With a very careful value, everything is yellow, and people stop looking. I'd take the value that 80% stay under, and then measure: how many yellow orders were really late, and how many late orders were never yellow?

## Step 6: When it's wrong

### Zero late orders

At 20:30 on a rainy Saturday, the harbour shows no late orders. The dispatcher is pleased and moves two couriers to the north. At 18:00, the order service got a new version with a new status: `at_restaurant`, between accepted and picked up. Our table `still_needed` has no row for it. I put two of the six sample orders into this status and ran the query again:

```text
zone     open  late  at_risk
harbour     2     0        1
north       1     0        1
```

The join drops every order whose status it doesn't know. Orders that wait at a restaurant are often the late ones, and exactly those are gone. No error, all green. **An empty list looks like success**, and people send help elsewhere.

The other failure looks like the opposite. If a worker is stuck, orders are delivered and we don't hear of it. On our screen they stay open, and one after the other they turn red. Dispatchers call couriers who finished long ago.

What makes both visible:

| Check | It says |
| --- | --- |
| Age of the newest event and of the last result, on the screen itself | "Harbour: 25 min old", in red |
| Open orders in our table and in the query, against the order service, each minute | Orders are missing or stuck |
| Orders with a status that's neither finished nor in `still_needed` | A new status. Count them as at risk until somebody decides |
| A test order that is late on purpose, in each zone, hidden from dispatchers | The whole path works. If it isn't in the late list, an alarm goes off |
| Distance between the end of the log and the worker's place in it (consumer lag) | The worker is behind |

The first one needs no alarm system and helps the people who decide. If a number has no age, don't show it. The last one alone isn't enough: with the new status, the lag was zero all evening.

**What the screen does without us:** if the live path is down, it falls back to the order service's own list, sorted by promise. That was their tool before, so they know it.

### Count last Tuesday again

In December, the company decides that an order is late only five minutes after the promise. The manager wants the last eight weeks with the new rule. This is a **backfill**: building old results again.

Not by sending eight weeks through the live workers. They'd overwrite the tables of now with old orders. And the live rule asks "is it late **now**?", which for an order of October is always yes, or never.

The rule must take the time as a parameter. Then the same logic runs over files, for any minute of the past. This is DuckDB, which reads the files directly; here they're loaded as `order_events`:

```sql
select t.minute, count(o.order_id) as late
from generate_series(
  timestamp '2026-12-12 19:00', timestamp '2026-12-12 19:45',
  interval 15 minute) as t(minute)
left join (
  select order_id, promised_at,
    min(changed_at) filter (
      where status in ('delivered', 'cancelled')
    ) as finished_at
  from order_events
  group by order_id, promised_at
) o
  on o.promised_at < t.minute
  and (o.finished_at is null or o.finished_at > t.minute)
group by t.minute
order by t.minute
```

```text
minute   late
19:00       0
19:15       1
19:30       1
19:45       1
```

Four orders in the sample: two on time, one delivered at 19:31 for a promise of 19:12, one still on its way at 19:45 after a promise of 19:40. So the 1 at 19:30 and the 1 at 19:45 are two different orders. Without `cancelled` in the filter, each cancelled order would be late for ever. The new rule adds five minutes to `promised_at`, in one place.

Write the result to a new version of `zone_minutes`, compare the old rule with what the live system stored for a normal day, and then switch. The two never match exactly, since the live system couldn't wait for late events. If they differ by more than about 1%, one of the two has a bug.

**What I gave up.** A courier may be drawn 15 seconds behind. A warning is a guess from the usual times. And two engineers carry a phone for a system that a nightly job wouldn't need, so I'd ask each half year if dispatchers still act on it.

## Pitfalls and interview traps

> [!TRAP]
> **"Real time" without a number.** Ask what somebody does with it and how fast. Between 30 seconds and one second lies another architecture, another price and another team.

> [!TRAP]
> **Counting messages.** A counter that adds one per message is wrong after the first restart and can't be repaired. Keep the state per order with a version, and count orders.

> [!TRAP]
> **Letting one phone move the time.** If the watermark follows the newest event time, one wrong clock makes all others late. Limit event time by the arrival time.

> [!TRAP]
> **"Kafka gives us exactly once."** That promise holds from Kafka to Kafka, with transactions switched on and readers that respect them. Your database, a mail or a phone call isn't part of it. Make the write repeatable.

> [!TRAP]
> **Believing a zero.** No problems, missing rows and an old result look the same. Show how old the data is, and compare the number of open orders with the system that owns them.

## Interview questions

### Q1. Design a live dashboard for 9,000 couriers. Give me the overview in two minutes.

I'd ask first what a dispatcher does with it. Suppose: call a courier or move an order, and 30 seconds of delay are fine.

9,000 phones with a point every five seconds are 1,800 a second. Order events are under 50 a second. So it's a small stream, and what I need is safety and not power.

Gateways and the order service write into Kafka, one topic for points, one for order events. Two small workers keep tables of now: the last point per courier, the newest status per order. Every five seconds, one query computes late and at risk per zone, and all screens read that result.

A second reader writes everything to files, for questions about the past and to compute old days again.

The parts I'd go deeper into are the clock of the phones, messages that come twice, and how the screen shows that its data is old or incomplete. The last is the one that sends help to the wrong place when it's missing.

### Q2. How do you decide if a dashboard really needs streaming?

I ask what happens at 15:10 with a number from 15:09. If somebody calls a courier, reroutes an order or stops a machine, it's worth it. If the answer is "it looks good in the meeting", a refresh every hour is enough.

Then I ask how old it may be. For five minutes, a small batch job with SQL does it. It can be run again and tested, and it doesn't wake anybody. For thirty seconds, I need something that runs all the time. For less than a second, it becomes a different project.

The cost isn't mainly machines. It's that a live system fails live, so somebody must be reachable, and that every number exists twice: once now, once correctly in the night.

Often, one number out of twelve needs to be live. Then I stream that one and leave the rest in the nightly run.

### Q3. A message can be delivered twice. How do you keep the numbers right?

I make the write repeatable. Each order event has the order id and a version that counts up. The worker keeps one row per order and changes it only if the new version is higher. The same message again changes nothing, and an old one that comes late is ignored.

Then I count rows, not messages. "Delivered today" is a query on orders with that status.

If I really must add up, for example money, I store the ids of the events, with a unique key, and add from that table. Or I save my place in the log in the same database transaction as the result. Then both happen or neither.

I wouldn't rely on the promise of exactly once in the message system. It covers the way inside that system. When the last step is a database or a mail, the repeat can still happen there.

### Q4. What is a watermark, and how can a single device break it?

A watermark is the program's belief about time: "events up to 19:12 have arrived, so I can finish that window". It's needed because events come late, and at some point I must stop waiting.

A common way is the newest event time seen so far, minus an allowed delay. If one phone's clock is two hours ahead, its event moves the watermark two hours. All normal events are now older than allowed and may be thrown away. The numbers fall to zero while everything is running.

The protection is at the door: compare the event time with the time of arrival. If it's more than a few seconds in the future, use the arrival time and count the case.

The opposite exists too. With several inputs, the slowest one decides. If one partition sends nothing, no window ever closes. For that there's a setting that declares an input idle after some time.

### Q5. What is wrong with this worker?

```python
while True:
    message = consumer.poll(1.0)
    if message is None or message.error():
        continue
    event = json.loads(message.value())
    if event["status"] == "delivered":
        db.execute("update stats set delivered = delivered + 1")
        db.commit()
    consumer.commit()
```

It counts messages. If it dies between the two commits, the same message comes again and is counted twice. After some restarts, the number is too high, and nobody can say by how much.

Nothing can be computed again. If I read the topic from the start, the count doubles.

One bad message stops everything. If the JSON is broken, the program ends, restarts, reads the same message and ends again. It needs a place for such messages and an alarm.

It's slow, because it confirms each message alone. It hides errors from `poll`. And I'd check that auto-commit is off: it's on by default, and it can confirm a message before the database has it. Then a delivery is lost.

I'd keep one row per order with a version, write in batches, confirm after the database commit, and count with a query. A message that can't be read goes to a second topic, with the reason.

### Q6. How would you predict that an order will be late?

I start with arithmetic and not with a model. From the last four weeks I compute, per zone and hour, how long an order that is seen in a status still takes until it's delivered. Then: now plus that time, compared with the promise.

I don't take the average, because a large part of the orders are slower. I'd take the value that 80% stay under, and tune it with the dispatchers.

Two numbers tell me if it's good. Of the orders that turned yellow, how many were really late? If it's one in five, people stop looking. And of the late orders, how many had never been yellow, or only two minutes before?

I'd keep each warning with its time, so that these numbers can be computed at all.

A model with distance, weather and the restaurant's queue comes later, and it has to beat this table on the same two numbers. The table also has an advantage in the control room: anybody can understand why an order is yellow.

### Q7. The dashboard shows zero late orders in one city for half an hour. What do you check?

First whether the zero is true. I count the open orders of that city in the order service and in our query. If the service says 900 and we say 400, orders are missing, and I tell the control room at once to use the service's own list.

Then I look for the reason. When was the result computed? If the job that fills the screen stopped at 19:50, everybody looks at an old zero. When did the newest event arrive? And which orders are lost between the table and the query? A common cause is an inner join: a new status or a renamed zone has no row in a small table, and all its orders disappear without an error.

A stuck worker is less likely here. It leaves delivered orders open, so the late list would grow, not shrink.

Afterwards: the age of the result on the screen, an alarm for unknown status values, and one test order per city that is always late. If it's missing from the list, something is broken.

### Q8. How do you recompute last month with a new rule in a streaming system?

Not through the live path. The live workers would overwrite today's state with old orders, and the rule probably asks for the current time.

All events are also written to files, so I have the month in order. The rule is a query with the time as a parameter: which orders were past their promise at 19:15 and not yet delivered or cancelled? I run it for each minute of the month, in parallel by day.

The result goes into a new version of the table. I first run the old rule and compare it with what the live system stored. Small differences are normal, because late events weren't there in the evening. When that fits, I trust the new rule's result and switch.

What makes it possible was decided earlier: events are kept outside of Kafka, which may delete them after some days, each has its own time, and the promise was stored in the order and not only shown to the customer.

### Q9. When would you use Flink or Spark in place of a simple consumer?

When the state or the question gets difficult. A window over 30 minutes per street, a join of two streams where one side comes late, state for hundreds of millions of keys, or a result that must be written with transactions into another topic. These tools save state regularly and go on from there after a crash. Writing that by hand is a bad idea.

For "newest state per order", a consumer of 100 lines and a Postgres table do the job. The database is the state, and a restart needs nothing.

The other side is the team. A stream processor is a cluster with its own upgrades, its own memory problems and its own words. If nobody has run one, the first bad evening is long.

So I'd name a sign that makes me change: the second time that we write our own window code with late events in it, we've started to build a stream processor. Then I'd take a real one, and a managed one if possible.

### Q10. How do you partition the topics, and what can go wrong?

Order events by order id, so that all steps of one order stay in sequence. Positions by courier id, for the same reason.

I don't use the city as the key. It looks natural for a screen per city, but the capital would have a third of all couriers in one partition, and the worker that reads it would fall behind while the others wait.

For the number of partitions, I'd take about twelve, though two would carry the load. It can be raised later, but then keys move to other partitions, and for a while the order per key isn't guaranteed. The version in each event protects me there.

What goes wrong in practice: somebody sends without a key, so the messages of one order are spread. Or two services write about the same order with different keys, one with a number, one with text. I'd keep the sending in one small shared piece of code and check the sequence of versions in the worker.

### Q11. Couriers complain that they are being watched. How does that change the design?

They have a point. A file with a person's position every five seconds is one of the most private things a company can have, and in some countries staff representatives must agree to it.

I go back to the purpose. The dispatcher needs the last point now. The planners need times per zone. Nobody needs to see where Omar was on a Tuesday in October.

So points are taken only during a shift, and the app shows it. The exact trace lives for a short time, such as 30 days for complaints and accidents. After that, only zone and minute are kept, without the name. Dispatchers see today. Access to an old trace needs a reason and is logged.

I'd also remove the ranking of couriers by speed that somebody will ask for. It wasn't the purpose, and it makes people ride through red lights.

The design gets smaller and cheaper by this. And I'd explain it to the couriers in one page.

### Q12. The company grows to 200,000 couriers. What breaks first?

The points go up to 40,000 a second. Kafka is fine with that, with more partitions. The state is 40 MB, so that's still nothing.

What breaks first is writing each point into Postgres as an update. 40,000 updates a second on one table is heavy, and most of them are never read. I'd keep the last points in memory, in the workers or in a store such as Redis, and write a snapshot every few seconds.

The orders grow to about 140 a second at the peak and 300,000 open ones. The query every five seconds still works with a good index, but I'd split it by country, so that one slow region doesn't stop all.

The harder part is no longer the machines: many control rooms, other rules for "late", other laws for tracking. I'd make each country its own copy of the system before I make one system bigger. A failure then stays in one country.

## Problem solving

### Problem 1: The courier who jumps

On the map, one courier jumps back and forth between two places, 900 metres apart, every few seconds. The gateway accepts every point, and the phones report a small error radius. Find two possible causes and one fix for each.

#### Solution

**Two phones, one courier.** The person is signed in on an old phone, too, which lies at home and still sends. Both write to the same row in `courier_now`, and the last one wins, each few seconds. You'd see it in the points: two device ids. Fix: a shift belongs to one device. When a second one starts, the first is told to stop, and the gateway refuses its points.

**Old points after a tunnel.** The phone collected 40 points without a network and sends them as a batch, while new ones come on a second connection. If the worker writes whatever arrives last, the bike runs through its past. Fix: change the row only when the new point has a higher number:

```sql
insert into courier_now
  (courier_id, shift_id, seq, lat, lon, at)
values (71, 9001, 812, 48.137, 11.575, '2026-12-12 19:12:05+00')
on conflict (courier_id) do update
set shift_id = excluded.shift_id,
  seq = excluded.seq,
  lat = excluded.lat,
  lon = excluded.lon,
  at = excluded.at
where (courier_now.shift_id, courier_now.seq)
    < (excluded.shift_id, excluded.seq);
```

`seq` counts up on the phone and starts again with each shift. So the shift's id has to be compared first, and it must grow with time.

A third candidate is bad GPS between high buildings. That looks different: small jumps in all directions, with a large error radius that the phone reports. Points with an error of more than 100 metres can be shown as a circle, or not at all.

### Problem 2: The Saturday bill

A colleague proposes to compute the late list with the warehouse, "because all data ends up there anyway". A query every five seconds, from 11:00 to 1:00. Suppose the warehouse costs 3 dollars for each hour that it runs, and it bills at least 60 seconds each time it wakes up. What does it cost, and what would you offer?

#### Solution

A query every five seconds means that it never sleeps in these 14 hours. 14 times 3 dollars are 42 a day, so about **1,260 a month** for one list. The three brokers, the workers and the database together were 780, and they do more.

The money isn't the main point. New data gets into a warehouse in batches or through a paid stream, so the list is as old as the last load. And when an analyst starts a heavy query at 19:00, the dispatchers wait.

**A warehouse is made for few large questions.** This is a small question, asked very often, on 13,000 rows that change all the time. That's the daily bread of a normal database with an index.

**The offer:** the live list stays in Postgres. The warehouse gets the events each hour and answers "how was Tuesday?". The table `still_needed` goes the other way each night, from the warehouse to Postgres.

If a refresh every 15 minutes were enough for the user, the answer would change. Then: 14 hours, four times an hour, one minute each, which is 56 minutes and under 3 dollars a day. Ask first.

## Recap

- Ask what somebody does with the number and how old it may be. Thirty seconds and one second are different systems.
- Do the sums. 9,000 couriers are 1,800 points a second and 2 MB of state.
- Separate tables of now from tables of what happened. You need both.
- Event time comes from a phone that may be wrong. Limit it by the arrival time before it moves the watermark.
- Messages come twice. Keep the newest version per order and count orders, never messages.
- A small worker with a database is enough until you need long windows or joins of streams.
- Zero late orders can mean dropped rows or an old result. Show the age, and compare the open orders with their source.
- Write the rule with the time as a parameter, so that last Tuesday can be computed from files.
- Slow data helps fast data: usual times per zone and hour come from the nightly job.
- Positions of people are private. Short life, clear purpose, logged access.
