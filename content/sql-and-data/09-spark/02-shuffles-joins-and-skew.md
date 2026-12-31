---
title: Shuffles, Joins and Skew
summary: "Why one task out of 200 can hold up a whole Spark job, how Spark picks a join method, what adaptive execution repairs by itself, and the three repairs that are left to you."
level: advanced
tags: [spark, shuffle, joins, data-skew, performance]
checked: 2026-12-30
---

## Overview

The progress bar of a nightly job has looked like this for half an hour:

```text
[Stage 7:=============================> (199 + 1) / 200]
```

199 tasks are done and one is running. A colleague doubles the number of executors and starts again. The bar gets to 199 faster, and then it stands still for the same half hour.

The job joins app events with customers. Two out of five events come from people who aren't signed in, so their `customer_id` is null. Spark sends all rows with the same key to the same task. All the nulls have the same key.

This is **data skew**: the work is cut by key, and the keys aren't equally common. A second machine can't help, because one key can't be cut in the normal way.

To repair it you need to know what a **shuffle** is, which moves rows so that equal keys meet, and how Spark chooses a **join method**. Interviewers like this topic because it shows who has looked at a real job. Expect: which join methods exist, why the last task hangs, what adaptive execution does, and what it can't do.

## How it works under the hood

### What a shuffle does

Rows with the same key are spread over all machines, and a join or a group needs them together. So each task of the first stage computes a target for every row:

```text
partition = hash(customer_id) mod 200
```

It sorts its rows by target and writes them to the local disk. Then the 200 tasks of the next stage each fetch their part from every machine.

```mermaid
flowchart TD
  A["Task 1: events"] -->|"hash of key"| P0["Partition 0"]
  A --> P1["Partition 1"]
  B["Task 2: events"] --> P0
  B -->|"all nulls"| P1
  P1 --> S["One task, most of the work"]
```

That costs disk, network, and CPU to pack and unpack rows. In a plan the shuffle is called `Exchange`. The 200 comes from `spark.sql.shuffle.partitions`.

The hash spreads different keys well. It can't split one key.

### Three ways to join

| Method | What happens | When |
| --- | --- | --- |
| Broadcast hash join | The small table is copied to every executor. The large one stays where it is | One side is small |
| Sort-merge join | Both sides are shuffled by key, sorted, then read side by side | Two large tables |
| Shuffled hash join | Both sides are shuffled, then a hash table is built from the smaller | Large and medium, memory is enough |

The **broadcast** join has no shuffle of the large table, so skew can't hurt it. Spark chooses it when it estimates one side below 10 MB (`spark.sql.autoBroadcastJoinThreshold`). You can ask for it with a hint.

The copy goes through the driver and must fit into the memory of **each** executor. In files, a table is compressed. 300 MB of Parquet can be some gigabytes in memory.

An outer join limits the choice. In `events left join customers`, only the right side can be sent as a copy. If the left side were copied, each executor would think that it alone must report the rows without a partner.

### What skew looks like in numbers

I built 8 million events, 40% of them with a null customer, and joined them with 200,000 customers. Adaptive execution was off and broadcast was forbidden, to see the bare behaviour. All numbers come from Spark 4.3 with four cores in a small container, so compare ratios only.

| 200 join tasks | Middle one | Largest one |
| --- | --- | --- |
| Rows | 25,027 | 3,225,810 |
| Data read from the shuffle | 1.1 MB | 137 MB |
| Time | 0.12 s | 7.1 s |
| Written to disk for lack of memory | 0 | 90 MB |

The largest task had 129 times as many rows as the middle one. This table is what the Spark UI shows you for each stage under "Summary Metrics", with the columns min, median and max. **Max far above median is skew.** If all tasks are slow, it's something else.

An inner join wouldn't have this problem with nulls. A null never equals anything, so Spark adds `isnotnull(customer_id)` to the plan by itself and drops those rows before the shuffle. A left join must keep them, so they travel.

### What adaptive execution repairs

A normal plan is made from estimates, before anything runs. **Adaptive query execution** (AQE) waits until a shuffle is written, looks at the real sizes, and changes the rest of the plan. It's on by default and does three things:

1. **Merges small partitions.** 200 tiny ones become a few.
2. **Changes the join.** If one side turns out to be small after its filters, a sort-merge join becomes a broadcast join.
3. **Splits skewed partitions** in a join. The large part is cut into pieces, and each piece is joined with a copy of the matching rows.

The third one is the reason why many people think skew is solved. It has two conditions, and both must hold. The partition is larger than 256 MB, **and** more than five times the median. With defaults, my 137 MB partition was left alone:

| Run | Shuffled | Largest partition |
| --- | --- | --- |
| Without AQE | 362 MB | 137 MB |
| AQE, default limits | 362 MB | 137 MB |
| AQE, both sizes set to 8 MB | 362 MB | 34 MB |
| Broadcast customers | 0 | none |
| Nulls kept out of the join | 226 MB | 1.2 MB |

In the third run the plan said so: `SortMergeJoin(skew=true)`, with `AQEShuffleRead coalesced and skewed` below it. That's how you check whether AQE helped. Spark can cut only between the outputs of earlier tasks. There were four of those, so the largest piece was still a quarter of 137 MB.

### What it leaves to you

The splitting works for joins only. A **window function** needs all rows of a key in one task, in order. So does `collect_list`. I ran `row_number()` per customer on the same events with AQE on, and the largest task still got 137 MB and 3.2 million rows.

There's one exception. If you keep only the first rows of each key, with `rn = 1` for example, Spark (since 3.5) lets each task throw away the others **before** the shuffle. The plan shows `WindowGroupLimit` twice. In a run with 2 million events, 120,000 rows travelled in place of all.

A plain `sum` or `count` per key is no problem, though. Each task adds up its own rows first and sends one row per key. The same 8 million events, grouped and counted, sent only 7 MB through the shuffle.

So ask of each step: does it need all rows of a key together, or only a partial result per task?

### Spill: when a task runs out of memory

Joins and sorts share a part of the executor's memory. With default settings it's 60% of the heap, after 300 MB for Spark itself. For an executor with 8 GB:

```text
(8,192 MB - 300 MB) x 0.6 = about 4,700 MB
shared by 4 running tasks   = about 1,200 MB each
```

If a sort needs more, Spark writes sorted pieces to disk and merges them later. That's called **spill**. The job survives, and gets slower. In the UI you see "Spill (Memory)" and "Spill (Disk)": the same data, before and after it was packed.

Some spill in one large sort is normal. Spill in all tasks means that partitions are too large, so raise the number of shuffle partitions. Spill in one task is skew, and more partitions won't cure it.

## In practice

### Find the key first

Don't guess. Ask the data on the join column:

```sql
select
  customer_id,
  count(*) as rows_in_key,
  round(100.0 * count(*) / sum(count(*)) over (), 1) as pct
from events
group by customer_id
order by rows_in_key desc
limit 5
```

The answer decides the repair. The usual suspects are null, an empty string, 0 or -1 for "unknown", a test account, and one real customer who is very large.

### Repair 1: keep empty keys out of the join

An event without a customer can't find one. So don't send it on the journey:

```python
wanted = ["event_id", "name", "customer_id", "country"]

known = (events.where("customer_id is not null")
         .join(customers, "customer_id", "left")
         .select(wanted))
anonymous = (events.where("customer_id is null")
             .withColumn("country", F.lit(None).cast("string"))
             .select(wanted))
result = known.unionByName(anonymous)
```

No row is lost, and the largest partition fell from 137 MB to 1.2 MB. The price is that the events file is read twice. If the report doesn't need anonymous events at all, a filter is even better, but that's a question for the owner of the report.

### Repair 2: broadcast

```python
result = events.join(F.broadcast(customers), "customer_id", "left")
```

In my run this took less than half the time of the first version. A hint is a promise that you make, though. The customers table grows, and in two years the promise is false. Write the limit into a check, or let Spark decide with a higher threshold.

### Repair 3: salt a real hot key

Sometimes the big key is real: one marketplace seller with 40% of all orders. Then cut the key yourself. Add a random-looking number from 0 to 15 to each row of the large side, and copy each row of the small side 16 times, once per number.

```python
SALTS = 16
big = orders.withColumn("salt", F.expr(f"pmod(hash(order_id), {SALTS})"))
small = sellers.withColumn(
    "salt", F.explode(F.sequence(F.lit(0), F.lit(SALTS - 1))))

result = big.join(small, ["seller_id", "salt"]).drop("salt")
```

Rows before and after, for seller 7:

```text
seller  order        seller  salt  order
7       1            7       13    1
7       2      ->    7       8     2
7       3            7       3     3
```

Seller 7 is now 16 different keys, and the hash spreads them over the tasks. The result is the same, because each order still meets exactly one copy of its seller.

I tried it with a customer who had 3.2 million of 8 million events. The largest partition fell from 115 MB to 17 MB, and the longest join task from 3.3 to 0.4 seconds. The **whole** run took the same 8 seconds: my four cores were busy either way, and the small side was now 16 times larger. Salting helps when a cluster waits for one task. It isn't free speed.

Use a hash of a column for the salt, not `rand()`. If a task is repeated after a failure, a random salt could send a row to a different place than the first time.

### Reading the Spark UI in five minutes

1. **Jobs:** which one takes the time?
2. **Stages** of that job: sort by duration. Look at input, shuffle read and shuffle write.
3. **Tasks** of the slow stage: compare median and max of duration and of shuffle read.
4. **Spill** and garbage collection: in all tasks, or in one?
5. **SQL tab:** the plan with real row counts. Look for a join whose output has far more rows than its input.

Point 5 finds the fault that no tuning can fix: a join on a key that isn't unique on either side. It multiplies rows, and then every later step is slow. The Joins topic in this track shows how that happens in plain SQL.

> [!SENIOR]
> Say what you'd do about the cause, not only the plan. A `customer_id` of null, 0 and "" for the same meaning comes from three app versions. The repair in Spark takes an hour. The rule "unknown is null, and nothing else", checked where events come in, keeps it repaired.

## Pitfalls and interview traps

> [!TRAP]
> **"I'd raise the shuffle partitions" as the answer to skew.** All rows of one key still land in one partition. With 2,000 partitions, 1,999 are finished sooner. It helps when all partitions are too large.

> [!TRAP]
> **"Adaptive execution handles skew."** For joins, above both limits. A running total or a list per key isn't covered. Say that, and say how you'd see in the plan whether it did anything.

> [!TRAP]
> **Broadcasting a table because it's small on disk.** Compressed files can be several times larger in memory, and each executor holds a copy. The table also passes through the driver. The error is an out-of-memory crash or a broadcast timeout, often months after the hint was written.

> [!TRAP]
> **A filter on the right table after a left join.** `where country = 'DE'` removes the rows without a partner, so the left join was an inner join all along. Spark's optimiser turns it into one, and the null rows are gone from the result.

> [!TRAP]
> **`repartition("customer_id")` to "prepare" a skewed join.** It makes the same uneven partitions, one step earlier, and the skew splitting may no longer apply.

## Interview questions

### Q1. What is a shuffle in Spark, and why is it expensive?

A shuffle moves rows so that all rows with the same key are in one partition. Joins, group by, distinct and window functions need it.

Each task computes a hash of the key for every row, sorts its rows by target partition, and writes them to local disk. Then every task of the next stage fetches its part from all machines. So I pay for packing, disk, network and unpacking. It's also a barrier: the next stage waits until the last task of the previous one is done.

I reduce it in three ways. I send less, with early filters and fewer columns. I avoid it, by broadcasting a small table. Or I use it twice, by doing two steps on the same key one after another. In the plan I count the `Exchange` lines.

### Q2. Which join methods does Spark have, and how does it choose?

Mainly three. A broadcast hash join copies the small table to every executor, so the large table doesn't move. A sort-merge join shuffles both sides by the key, sorts them, and walks through both in parallel. A shuffled hash join also shuffles both, then builds a hash table from the smaller side.

Spark takes broadcast when it estimates one side below 10 MB. Otherwise it's usually sort-merge, because that one works for any size: it can use the disk. Adaptive execution can change the choice while the query runs, when a filtered side turns out to be small.

For conditions that aren't equality, such as a range, there's a nested loop join. It compares every pair, so on two large tables it practically never ends. If I see `BroadcastNestedLoopJoin` or `CartesianProduct` in a plan, I ask if a condition was forgotten.

### Q3. A Spark stage has 200 tasks. 199 finish in seconds, one runs for 40 minutes. What is happening and what do you do?

One key has far more rows than the others, and all of its rows are in one partition. More machines don't help, since it's one task on one core.

I check it in the stage page: the max of shuffle read is far above the median. Then I count rows per join key to see which value it is.

If it's null or a placeholder, I keep those rows out of the join and add them again with a union. If the other table is small, I broadcast it, and then nothing is moved by key. If it's a real large customer, I look at why adaptive execution didn't split it: its limits are 256 MB and five times the median. I can lower the first one. Salting the key is my last choice, because it makes the code harder to read.

### Q4. What does adaptive query execution do in Spark?

It plans again while the query runs. After each shuffle, Spark knows the real size of every partition, and it uses that for the rest of the plan.

It does three things: it merges many small partitions into fewer, it changes a sort-merge join to a broadcast join when one side is small after filtering, and it splits very large partitions in a join. It's on by default since Spark 3.2.

It has limits that I'd mention. It splits skew for joins, not for window functions that need all rows of a key. A partition must be over 256 MB and over five times the median. And changing to a broadcast after the shuffle is late: the large side was already written, so a good plan from the start is still cheaper.

### Q5. What is wrong with this Spark job?

```python
w = Window.partitionBy("customer_id").orderBy("occurred_at")
gaps = (events
    .withColumn("previous", F.lag("occurred_at").over(w))
    .withColumn("pause", F.expr("occurred_at - previous")))
```

It looks right, and for signed-in users it is. But anonymous events have no `customer_id`. For a window, all nulls are one group. So one task gets every anonymous event and must sort them all. The result is the pause between the events of two strangers, which means nothing.

Adaptive execution doesn't split this, because a window needs its whole group in one task.

I'd filter `customer_id is not null` before the window. The result is more correct and the job is faster.

A follow-up is the latest event per customer. With `row_number()` and a filter on 1, Spark since 3.5 drops the other rows in each task before the shuffle. An aggregate such as `max_by(name, occurred_at)` is cheap too, because each task sends one partial result per key. So the danger is in windows that need all rows, such as `lag` or a running total.

### Q6. When does a broadcast join fail or make things worse?

When the "small" table isn't small. It's collected on the driver, then copied into the memory of each executor. So 2 GB in memory on 100 executors is 200 GB of traffic and 2 GB less room for everything else on each of them. The driver may run out of memory first.

It also isn't possible for each side of an outer join. In a left join only the right table can be copied, and a full outer join can't use a broadcast hash join at all.

The case I've to plan for is growth. A hint in the code stays when the table is ten times larger. I prefer to raise the threshold for the job and let Spark decide by size. If I use a hint, I add a check on the table's size that warns early.

### Q7. What is spill in Spark, and is it always bad?

Spill means that a sort or a join needed more memory than its task could get, so Spark wrote part of it to local disk and merged it later. It's the reason why Spark can sort more data than it has memory.

A little is fine. It becomes a problem when each task spills several times its size, because the disk is then the slowest part of the job.

I look at how it's spread. If all tasks spill, partitions are too large: I raise the number of shuffle partitions, or give each task more memory by running fewer tasks per executor. If one task spills, it's skew, and I look for the key. Before I buy memory, I check if I carry columns that nobody needs. Dropping one wide text column can remove the spill.

### Q8. How does salting a skewed join key work in Spark, and what does it cost?

It cuts one hot key into several. I add a number from 0 to N-1 to each row of the large table, computed from a stable column. I copy each row of the other table N times, once with each number. Then I join on the key **and** the number.

The hot key is now N keys that go to different tasks. Each large row still meets exactly one copy, so the result doesn't change.

The costs: the small table is N times larger, the shuffle has more rows, and the code needs a comment. To limit it, I salt only the hot keys and give all others the number 0, with one copy.

For an aggregation it's done in two steps: first group by key and salt, then group the partial results by key. That works for sums and counts, and not for a median or a distinct count.

### Q9. Why can a left join be skewed by nulls while an inner join isn't?

Because null equals nothing, not even another null. For an inner join, rows with a null key can't be in the result. Spark knows this and filters them out before the shuffle. I can see `isnotnull` in the plan.

A left join must return each row of the left table, with or without a partner. So the null rows have to travel, and since they all have the same hash, they travel to one task.

It gives a simple repair: split them off, fill the columns of the right table with null, and union them back. Or ask whether the report needs them. Quite often nobody noticed that 40% of the rows have no customer, and then the interesting question isn't about speed.

### Q10. A Spark job with a broadcast hint worked for a year and now crashes with out of memory. How do you handle the incident and what do you change?

First the data for the morning. I remove the hint and turn off automatic broadcast for this one run, so Spark uses a sort-merge join. It'll be slower, and it can spill to disk in place of crashing.

Then the cause. I compare the size of the small table with a year ago. Maybe it grew slowly, and somebody could have seen it. Maybe it jumped, because a load ran twice or a filter was lost. In that case the crash was the first sign of wrong data, and the numbers of the last days need a check as well.

What I change: no hint without a guard. A check before the join fails with a clear message when the table is larger than, say, 200 MB. And I search the other jobs for the same hint, because the same table is probably used in more places.

### Q11. A Spark job waits for one slow task. How do you explain to a manager that a larger cluster won't help?

I'd use the last task. "The job is 200 parcels. 199 are small, one is a piano. We finished the small ones in two minutes with ten people. With twenty people we finish them in one minute, and the piano still takes one person 40 minutes."

Then I give the choice with numbers. The larger cluster costs twice as much an hour and saves about one minute. Changing the join takes me a day and should bring the job under ten minutes.

I'd also say how I'll know. The stage page shows the longest task, so before and after are easy to compare. And I'd say what I'm not sure about: if a second problem hides behind the first, we'll see it only when the piano is gone.

### Q12. How do you decide between fixing data skew in one Spark job and changing the shared tables?

By how many jobs meet the same key. One job: I fix it there. If five teams each have their own trick for the same null or the same giant customer, the trick belongs in the shared table.

For example, I'd split events into two tables when they're loaded: signed-in and anonymous. Most reports need only the first, so they get faster and simpler at once. For a very large customer, I could store daily totals per customer, so that few jobs need the single rows.

The cost is a change that others depend on. So I'd list who reads the table, keep the old one as a view for a while, and measure the total run time of the affected jobs before and after. If only one job wins, the change isn't worth the meetings.

## Problem solving

### Problem 1: Read the stage page

A join stage shows these numbers. What's wrong, and what do you do first?

```text
Metric          Min     Median  Max
Duration        48 s    1.1 min 1.4 min
Shuffle read    0.9 GB  1.0 GB  1.2 GB
Spill (memory)  4.1 GB  4.6 GB  5.3 GB
Spill (disk)    1.0 GB  1.1 GB  1.3 GB
Tasks           200
```

#### Solution

There's no skew: median and max are close. Every task is too large. Each reads about 1 GB from the shuffle, and all of them spill.

The whole shuffle is about 200 GB in 200 partitions. For something near 150 MB a task, you need about 1,400. So set `spark.sql.shuffle.partitions` to 1,500 or 2,000 for this job. Adaptive execution merges the ones that turn out too small, so a high number does little harm.

Then check that it helped: spill near zero, and tasks of some seconds. More tasks need cores to run on, so the total time falls because the disk work is gone, and not because the count is higher.

Before that, look at the columns. If 200 GB contain a JSON text that the join doesn't use, dropping it early is the better repair.

### Problem 2: The join that grew

After a small change, a job's output has 1.9 billion rows. Yesterday it had 210 million. The new code joins orders with a table of exchange rates:

```python
orders.join(rates, "currency")
```

`rates` has one row per currency **and day**. What happened, why did the job also get slow, and how would you prevent it?

#### Solution

Each order meets every day's rate of its currency. With more days in the table, the result grows each day. The join needs the day too, and an order has only a time, so make the day first:

```python
per_day = orders.withColumn("day", F.to_date("placed_at"))
result = per_day.join(rates, ["currency", "day"], "left")
```

It was slow for two reasons. The output has nine times as many rows, and all later steps carry them. And `currency` has few values, so with a shuffle most rows would be in a handful of partitions: EUR is a giant key.

Now `rates` is small, so Spark can broadcast it. The left join keeps orders whose rate is missing, for example at a weekend, so you can count them in place of losing them.

To prevent it: test that `(currency, day)` is unique in `rates`, and check that the number of rows after the join equals the number of orders. Both take a line each, and the second one would have stopped the job before anyone saw a wrong total.

## Recap

- A shuffle sends all rows of one key to one task. One key can't be split by adding machines or partitions.
- Skew: max far above median in the stage page. Too few partitions: all tasks large, all spill.
- Broadcast when one side is small in memory, not on disk. Then the large side doesn't move.
- Adaptive execution merges small partitions, can switch to broadcast, and splits skewed joins above 256 MB and five times the median.
- Windows that need all rows of a key, and lists per key, aren't split. Sums and counts are safe through partial results.
- Count rows per key before you choose a repair.
- Nulls: keep them out of the join and union them back. Hot real keys: salt with a stable hash, and know the price.
- A join on a key that isn't unique looks like a performance problem and is a wrong result.
