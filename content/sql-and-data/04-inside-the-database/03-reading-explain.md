---
title: Reading EXPLAIN
summary: "How to read a Postgres plan line by line: loops, estimated against actual rows, buffers, filters. Then five real plans with what is wrong in each, and what fixed it."
level: senior
tags: [postgres, explain, query-plan, statistics, performance]
checked: 2026-12-30
---

## Overview

A dashboard counts the orders of all customers in Stockholm by status. It's too slow, and the plan is on the screen in a review:

```text
->  Nested Loop  (cost=0.43..32445.49 rows=4120)
       (actual time=0.428..488.366 rows=255616.00 loops=1)
  ->  Seq Scan on customers c
       (actual time=0.389..45.939 rows=25470.00 loops=1)
  ->  Index Scan using ..._idx on orders o
       (actual time=0.004..0.016 rows=10.04 loops=25470)
```

"The sequential scan is the problem," says the reviewer. "46 milliseconds. The index scan needs 0.016." Everybody nods. A new index on `customers` would have saved a few of these 46 milliseconds.

The most important number on the screen is the last one. The index scan ran **25,470 times**. 0.016 ms times 25,470 is about 400 ms, most of the whole query. And the real mistake is one line higher: the planner expected 4,120 rows and got 255,616.

A **plan** is the list of steps that Postgres chose for your query. `explain` shows the plan with its estimates. `explain analyze` also runs the query and puts the truth beside the guesses. Finding a slow step is mostly comparing the two.

Interviewers often put a plan on the table and ask you to talk. They listen for an order in what you look at. This page gives you one, and then five plans that go wrong in five different ways.

The plans come from Postgres 18 on a copy of the shop with 2 million orders, with parallel workers off. I cut them to fit a phone: `...` marks the cuts, and type casts are left out. The machine is small, so compare ratios.

## How it works under the hood

### One line, piece by piece

```text
Index Scan using orders_pkey on orders
  (cost=0.43..8.45 rows=1 width=31)
  (actual time=0.010..0.011 rows=1.00 loops=1)
  Index Cond: (id = 1234567)
  Index Searches: 1
  Buffers: shared hit=4
```

- `cost=0.43..8.45`: the planner's price, up to the first row and up to the last. It has no unit. It's good for comparing plans of the same query and for nothing else.
- first `rows`: how many rows the planner **expects**, per loop.
- `width`: expected bytes per row.
- `actual time=0.010..0.011`: milliseconds to the first and to the last row, **per loop**.
- second `rows`: how many rows really came, **per loop**, as an average. Since version 18 it has decimals.
- `loops`: how often this step ran.
- `Buffers`: pages touched, as a **total** over all loops, including the steps below.

So two numbers must be multiplied by `loops`, and one must not. That mix is behind most wrong readings.

### Order: from the inside out

Each `->` is a step, and the deeper it stands, the earlier it delivers rows. A step gets its rows from the steps directly below it.

```mermaid
flowchart TD
  S["Sort: by status"] --> N["Nested Loop"]
  N -->|once| C["Seq Scan on customers"]
  N -->|once per customer| O["Index Scan on orders"]
```

The time of a step includes its children. To find what a step costs itself, subtract them. In the plan above, the nested loop needs 488 ms, its two children about 46 and 407, so the joining itself is nearly free.

With parallel workers, the same rule gives a surprise. `rows=40042.67 loops=3` means that three processes found about 40,043 rows each, 120,128 together. The times are per process too, and those ran side by side, so don't add them up.

### My order of looking

1. **Total time and total buffers**, at the top. Is it slow at all, and does it touch far more pages than it returns rows?
2. **Estimated against actual rows**, from the bottom up. The first step where they differ by ten times or more is the suspect. Everything above it was planned on a wrong number.
3. **`loops`** on the inner side of a nested loop. Multiply.
4. **Rows thrown away**: `Rows Removed by Filter`, or by `Join Filter`.
5. **Memory**: `external merge`, `Batches` above 1, `temp read`.

Only then do I think about a fix.

### Index Cond is not Filter

Both show your condition. They mean different work.

- `Index Cond`: the index was used to find these rows.
- `Filter`: the rows were already read, and then checked one by one.

The same query can have both. With an index on `customer_id` only and `where customer_id = 42 and status = 'paid'`, the customer is in `Index Cond` and the status is in `Filter`. That's fine for 88 orders. With 400,000 orders it isn't, and `Rows Removed by Filter` tells you.

### Words worth knowing in a plan

| Line | Meaning |
| --- | --- |
| `Heap Fetches` | Table visits of an index only scan |
| `Heap Blocks: lossy` | The bitmap ran out of memory, or came from BRIN: whole pages are checked again |
| `Batches: 2` | The hash table didn't fit in memory |
| `Sort Method: external merge` | The sort used the disk |
| `Index Searches: 9` | The index was entered 9 times |
| `never executed` | Planned, but no row ever came here |
| `Trigger for constraint` | Time spent on foreign keys |

The last one is easy to overlook. A `delete` of one customer can be slow although its own plan is perfect, because the check for orders of this customer scans a table without an index. The plan doesn't show that scan. It shows only the time, at the bottom:

```text
Trigger for constraint orders_customer_id_fkey: time=... calls=1
```

### Options that help

| Option | Use |
| --- | --- |
| `analyze` | Really runs the query. Buffers included since 18, before that add `buffers` |
| `settings` | Shows settings that differ from the default |
| `wal` | How much log a write produces |
| `serialize` | Adds the work of turning rows into output, since 17 |
| `generic_plan` | Plan for a query with `$1` in it, since 16 |

`explain analyze` normally throws the rows away. The real query must also format and send them. For 50,000 orders, the plan ran in 9 ms, and `serialize` showed another 17 ms for turning rows into text. If a query is quick in `explain` and slow in the app, look there and at the network.

> [!WARNING]
> `explain analyze` on an `update` or `delete` changes your data. Wrap it: `begin; explain analyze delete ...; rollback;`. The locks and the work are real until the rollback, so don't do it with a big delete on a busy server.

## Five plans, explained

### 1. A lookup without an index

The payments of one customer. The result has 81 rows.

```text
Hash Join  (... rows=18) (actual ... rows=81.00 loops=1)
  Hash Cond: (p.order_id = o.id)
  Buffers: shared hit=280 read=15396
  ->  Seq Scan on payments p
        (actual time=0.167..97.977 rows=1870016.00 loops=1)
  ->  Hash
        ->  Bitmap Heap Scan on orders o
              (actual ... rows=88.00 loops=1)
Execution Time: 214.105 ms
```

15,676 pages for 81 rows. Postgres had the 88 orders quickly and then had no way to find their payments except reading all 1.9 million. `payments.order_id` is a foreign key, and Postgres doesn't index foreign keys for you.

```sql
create index payments_order_id_idx on payments (order_id);
```

```text
Nested Loop  (actual time=0.034..0.440 rows=81.00 loops=1)
  Buffers: shared hit=437
  ->  Bitmap Heap Scan on orders o (... rows=88.00 loops=1)
  ->  Index Scan using payments_order_id_idx on payments p
        (actual time=0.003..0.003 rows=0.92 loops=88)
```

437 pages, 36 times fewer. `rows=0.92` is an average: some orders have no payment. The lesson to say out loud: the planner didn't choose a bad join. It had no better one.

### 2. A wrong estimate, and what follows from it

The plan from the start. This is its lowest line in full:

```text
Seq Scan on customers c
  (cost=0.00..5659.00 rows=412) (actual ... rows=25470.00)
  Filter: ((country = 'SE') AND (region = 'Stockholm County')
           AND (city = 'Stockholm'))
```

412 expected, 25,470 came. (I added `region` and `city` to the shop for this example, and every Swedish customer in it lives in Stockholm.) About 13% of all customers match each of the three conditions. The planner multiplies: 0.13 x 0.13 x 0.13. It doesn't know that the three say the same thing.

For 412 customers, looking up the orders one customer at a time is right. For 25,470 it isn't. **Extended statistics** tell the planner that columns belong together:

```sql
create statistics customers_place (dependencies, mcv)
on country, region, city from customers;

analyze customers;
```

| | Before | After |
| --- | --- | --- |
| Expected customers | 412 | 26,040 |
| Join | Nested loop | Hash join |
| Pages touched | 334,909 | 17,021 |

20 times fewer pages. And the time? About 0.6 seconds for both, on my machine. All pages were in memory, and visiting a page in memory is cheap. On a server where the table doesn't fit, a large part of these 334,909 visits would go to the disk.

Say that honestly in a review: the fix makes the plan right and the load predictable. How many milliseconds you gain depends on your memory, so measure it there.

### 3. The LIMIT that reads everything

A worker asks for the ten oldest new orders. There's an index on `placed_at`. In this copy, as in a real shop, old orders are finished, and only the last days contain new ones.

```sql
select id, placed_at
from orders
where status = 'new'
order by placed_at
limit 10;
```

```text
Limit  (cost=0.43..11363.17 rows=10)
  (actual time=317.208..317.399 rows=10.00 loops=1)
  Buffers: shared hit=107763 read=8796
  ->  Index Scan using orders_placed_at_idx on orders
        Filter: (status = 'new'::text)
        Rows Removed by Filter: 1970811
```

The planner's idea: walk from the oldest order, and stop at the tenth new one. It assumed that new orders are spread evenly over the two years. In truth all of them are at the end, so it walked past 1,970,811 finished orders first.

More statistics don't help, because Postgres has none about "where in this order do the matches lie". An index that contains only new orders removes the bad option:

```sql
create index orders_new_idx
on orders (placed_at)
where status = 'new';
```

```text
Limit  (actual time=0.016..0.025 rows=10.00 loops=1)
  Buffers: shared hit=6 read=1
```

From 116,559 pages to 7. When you see `Limit` above an index scan with a huge `Rows Removed by Filter`, it's this one.

### 4. A sort that doesn't fit

An export of all orders since January, sorted by status:

```text
Sort  (actual time=1419.444..1587.689 rows=998858.00 loops=1)
  Sort Key: status, id
  Sort Method: external merge  Disk: 41584kB
  Buffers: shared hit=7952 read=6910, temp read=10389 ...
  ->  Seq Scan on orders  (actual ... rows=998858.00 loops=1)
```

One million rows didn't fit into 4 MB of `work_mem`, so the sort wrote temporary files. The usual advice is to raise `work_mem`. I did, to 128 MB:

```text
Sort Method: quicksort  Memory: 71866kB
```

Two things to notice. It needed **70 MB** in memory for what took 41 MB on disk, so "41 MB on disk, then I set 48 MB" doesn't work. And it wasn't faster here: 1.9 seconds against 1.7. The temporary files were probably still in the operating system's cache.

So a spill is a hint, not a verdict. On a server with a busy disk it hurts. Ask first whether the export needs the order at all, or whether an index can supply it.

### 5. NOT IN, and a cost with eleven digits

Orders without a payment, written in the most natural way:

```sql
explain
select id
from orders
where id not in (select order_id from payments);
```

```text
Seq Scan on orders  (cost=0.00..55614319861.00 rows=1000000)
  Filter: (NOT (ANY (id = (SubPlan 1).col1)))
  SubPlan 1
    ->  Materialize  (... rows=1870016)
          ->  Seq Scan on payments  (... rows=1870016)
```

I didn't run this one. 55 billion, where the other plans cost thousands: for each order, Postgres would search a list of 1.9 million payments. The list is too big for `work_mem`, so it can't be turned into a hash table.

On 18, `not in` doesn't become a join, because a single null in the list changes the result. `not exists` has no such problem:

```sql
select o.id
from orders o
where not exists (
  select 1
  from payments p
  where p.order_id = o.id
);
```

```text
Hash Anti Join  (cost=64964.36..133747.49 rows=129984)
  (actual time=381.312..1347.167 rows=129984.00 loops=1)
  Buffers: shared hit=2107 read=28338, temp read=12414 ...
```

1.4 seconds for 130,000 orders without a payment. Since version 19, Postgres can treat `not in` the same way when it can prove that no null is possible. `not exists` is still the safer habit.

## Pitfalls and interview traps

> [!TRAP]
> **Reading `actual time` without `loops`.** 0.016 ms looks like nothing. Times 25,470 it was most of the query.

> [!TRAP]
> **Treating cost as milliseconds, or comparing the costs of two different queries.** Cost is the planner's own currency. A high cost with a short time is no problem.

> [!TRAP]
> **Repairing the slowest step.** The slow step is often a victim. Look for the first wrong row estimate below it, and repair that.

> [!TRAP]
> **Testing with a value of your choice.** The plan for a customer with 5 orders tells you nothing about the one with 400,000. Use the values from the slow query log.

> [!TRAP]
> **`enable_nestloop = off` as a fix.** It's a tool to see the other plan. In production it moves the problem to the next query, where a nested loop would have been right.

## Interview questions

### Q1. What is the difference between EXPLAIN and EXPLAIN ANALYZE, and which one is safe in production?

`EXPLAIN` shows the plan that Postgres would use, with estimated costs and rows. It doesn't run the query, so it returns at once, even for a query that would take hours.

`EXPLAIN ANALYZE` runs it and adds the truth: actual rows, time, loops, and buffers, which are included since version 18.

Plain `EXPLAIN` is safe almost everywhere. `EXPLAIN ANALYZE` costs as much as the query itself. A heavy report puts the same load on the server, and an `UPDATE` or `DELETE` really happens. I wrap writes in a transaction and roll back, and I remember that locks are held until then.

For a query that never finishes, I start with the plain one. A nested loop over two tables where I know there are hundreds of thousands of rows, and the plan says `rows=1`, is usually enough.

### Q2. You get an unknown plan with 40 lines. What do you look at, in which order?

First the bottom line: the total time, and the buffers of the top step. I compare the pages with the number of rows returned.

Then estimated against actual rows, from the deepest steps up. The first place where they're ten times apart is my main suspect, because every decision above was based on it.

Then loops. In a nested loop I multiply the inner time by the loops.

Then waste: many rows removed by a filter, a sort on disk, a hash in several batches.

I say what I see before I propose anything. A typical result is: "The estimate on `customers` is 60 times too low. That's why it uses a nested loop, and the loop is where the time goes. I'd fix the estimate, not the loop."

### Q3. A step says actual time=0.02..0.05 rows=3 loops=200000. How much time and how many rows is that?

The time is per loop. 0.05 ms times 200,000 is 10,000 ms, so 10 seconds. The rows are per loop too: about 600,000 in total.

The buffers in the same step are different. They're already the sum of all loops.

In a parallel plan I'm careful with the time. There, `loops` counts the processes that worked side by side. 100 ms with `loops=3` is about 100 ms on the clock, not 300. The rows still add up.

Because it's an average, it also hides differences. 199,999 loops could take almost nothing and one could take most of the time, for one customer with a huge number of orders. If that matters, I run the inner query alone with the largest value.

### Q4. Estimated rows 50, actual rows 80,000. What could cause it, and what do you do?

Several causes, and each has its own cure.

Old statistics: after a large load, or for today's date. I run `ANALYZE` and look again.

Conditions on columns that depend on each other, such as city and country. The planner multiplies the shares. `CREATE STATISTICS` on both columns, then `ANALYZE`.

An expression: for `extract(year from placed_at) = 2026` the planner guesses 0.5% of the table. In a test it expected 10,000 rows and got 998,858. I rewrite it as a range, or build statistics on the expression.

A skewed column: the big customer isn't in the list of common values. A higher statistics target for that column.

And estimates above several joins are just products of guesses. There, I look for the lowest wrong step, or split the query with a materialised step.

### Q5. What does "Rows Removed by Filter" tell you, and is a high number always bad?

It counts rows that were read and then thrown away in this step, per loop. If a scan removes 2 million rows and keeps 10, Postgres did almost all of its work for nothing. An index that contains the condition would go directly to the 10.

It isn't always bad. If a query keeps 90% of a table, a sequential scan with 10% removed is the best plan. For a nightly report that reads a table once, nobody needs an index. And inside a small table the number doesn't matter.

A case that people miss: an **index scan** with a high number. The index was used for one condition or for the order, and the rest was filtered after reading each row from the table. "It uses an index" hides it. The cure is an index with the filter column inside, often a partial one.

### Q6. What is wrong with this conclusion from the plan below: "the index scan takes 0.013 ms, so the query is fast enough"?

```text
Nested Loop  (actual time=0.034..9120.412 rows=610000.00 loops=1)
  ->  Seq Scan on members m
        (actual time=0.011..40.237 rows=610000.00 loops=1)
  ->  Index Scan using visits_member_idx on visits v
        (actual time=0.012..0.013 rows=1.00 loops=610000)
```

The time of the index scan is per loop, and it ran 610,000 times. That's about eight seconds. With the work of the join around it, the query takes nine.

Each lookup is fast, and there are far too many. For 610,000 rows on the outer side, a hash join would read each table once.

So I ask why the planner chose a nested loop. I need the estimate of the `members` scan, which this cut-out doesn't show. If it says 100, the estimate is the problem. If it's right, then maybe `random_page_cost` is set very low, or the hash table wouldn't fit in `work_mem`.

I'd also ask whether anyone needs 610,000 rows. If the page shows 50, the `LIMIT` belongs in the query.

### Q7. When would you use CREATE STATISTICS?

When the planner multiplies conditions that aren't independent. City and country, brand and model, `status` and `shipped_at is null`. The sign in the plan is an estimate that gets worse with every condition I add, while each condition alone is estimated well.

There are three kinds. `dependencies` says that one column determines another. `mcv` stores the common combinations. `ndistinct` stores how many combinations there are, and helps `GROUP BY`. After creating it, I must run `ANALYZE`, or it stays empty.

It costs little: a bit more work for `ANALYZE` and planning, nothing on writes. That's an advantage over an index.

Its limits: it works for columns of one table, not across a join. And it isn't carried along everywhere. After an upgrade with `pg_upgrade` to version 18, for example, I run `ANALYZE` to fill it again.

### Q8. The same query is slow, but EXPLAIN ANALYZE says it takes 9 ms. Where is the rest?

Outside of what `EXPLAIN ANALYZE` measures. It runs the plan and throws the rows away. It doesn't turn them into text, doesn't send them, and doesn't load large values that are stored outside the row.

So I ask how much the query returns. 50,000 rows with a big JSON column can take seconds to send. `EXPLAIN (ANALYZE, SERIALIZE)`, since version 17, adds the formatting to the measurement.

Then the time before the query: waiting for a connection from the pool, or for a lock. A blocked query is slow only while the lock is there, so my later test is fast.

Then a different plan. The app uses a prepared statement with other values, or other settings. And at last the client: the ORM needs time to build 50,000 objects.

I'd compare the time in the database's statistics with the time in the trace. The difference tells me on which side to look.

### Q9. A query with ORDER BY and LIMIT 10 got slower after you added an index on the sort column. How can that be?

The new index gave the planner a tempting plan: walk along the index in the wanted order, check the filter on each row, and stop after ten matches. If matches are frequent and evenly spread, that's excellent.

The planner assumes exactly that. If the matches are rare, or all at the far end, the walk goes through almost the entire table. In a test with 2 million orders, it removed 1.97 million rows to find ten. Before the index existed, the planner had to find the matching rows first and sort them, and that was faster.

I recognise it by a `Limit` above an index scan with a very large `Rows Removed by Filter`.

The cure is an index that has the filter first and the sort second, or a partial index when the filter value is fixed. Then the first ten entries are the answer. Dropping the new index would help this query and hurt the one it was made for.

### Q10. How do you compare two versions of a query fairly?

Same data, same values, same settings, and each version more than once, so that both find a warm cache. Then I compare buffers first, hit plus read, and time second.

Pages are the stable number. If version A touches 335,000 pages and version B 17,000, B does less work, even if both take 0.6 seconds on my machine because everything is in memory. On a loaded server with a bigger table that difference comes back as disk reads.

I also use realistic sizes. A plan on 1,000 rows has nothing to do with the plan on 10 million. And I test at least three values: a typical one, the largest customer, and one with no rows.

If the difference in pages is small and the time differs by 10%, I call it a tie and take the version that's easier to read.

### Q11. A team disables nested loops globally because one report had a bad plan. What do you tell them?

I understand why: the report got fast. But the setting applies to every query on that server. The most frequent queries, one order with its lines and its customer, are exactly those where a nested loop is the best plan. With the setting off, Postgres only avoids them where it can, and small lookups may turn into scans.

I'd offer three steps. Now: put the setting on the report alone, with `SET LOCAL` in its transaction, so the damage stays small. This week: find the wrong estimate that led to the nested loop, and fix it with `ANALYZE`, extended statistics or a rewritten condition. Then remove the setting.

To convince them I'd show numbers: the ten most frequent queries, pages per call, with and without the setting. That's a better argument than a rule.

> [!SENIOR]
> A workaround is fine if it has the smallest possible scope, a ticket and a date. A global switch without a comment will still be there in three years.

### Q12. The nightly job ran 6 hours instead of 20 minutes, and it's finished now. How do you find out why, from the plan's side?

The plan of that run is gone, unless something wrote it down. So I first look for traces: the log of slow statements, `auto_explain` if it's on, the statistics for the query and for temporary files, and what the server waited for at night.

Then I compare. I run plain `EXPLAIN` now. If autovacuum has analysed the tables since, I may see the good plan and not the bad one. The time of `last_autoanalyze` tells me if that's possible. In a copy restored to last night, I can see what the planner believed before the load and after it.

If the plan was the same, then it waited: for a lock, or for a disk shared with a backup.

After that I make the next time easier. `auto_explain` with a limit of a few minutes for that role, `ANALYZE` as a step in the job after each load, and an alert when the job takes twice its usual time.

> [!SENIOR]
> Say openly when you can't know. "I have two candidates and here is what will tell us next time" is a better answer than a guess told as a fact.

## Problem solving

### Problem 1: Explain this plan to the team

A gym chain lists the members of one club who have a premium contract and haven't visited since 1 November. It takes 13.5 seconds and finds 48 people.

```text
Nested Loop Anti Join  (... rows=1)
  (actual time=143.154..13548.097 rows=48.00 loops=1)
  Join Filter: (v.member_id = m.id)
  Rows Removed by Join Filter: 66293307
  Buffers: shared hit=1299699
  ->  Seq Scan on members m  (... rows=1)
        (actual time=0.054..19.706 rows=225.00 loops=1)
        Filter: ((club_id = 12) AND (city = 'City 12')
                 AND (contract = 'premium'))
  ->  Seq Scan on visits v  (... rows=603782)
        (actual time=... rows=294637.71 loops=225)
        Filter: (visited_on >= '2026-11-01')
```

What is wrong, in which order did it go wrong, and what do you change?

#### Solution

1. **The first wrong number** is on `members`: 1 expected, 225 came. A club lies in one city, so `club_id` and `city` say the same thing twice, and the planner multiplied.
2. **Because of that 1**, reading `visits` once per member looked fine. In truth it was read 225 times, about 5,800 pages each time.
3. **The result**: 66 million comparisons that led to nothing, and 1.3 million pages.

The estimate on `visits` looks wrong too (603,782 against 294,638), but it isn't. For each member the scan stops at the first visit it finds, so it often ends early.

Two changes. First, delete `city = 'City 12'` from the query. It adds nothing to the result. Second, give the join an index:

```sql
create index visits_member_visited_idx
on visits (member_id, visited_on);
```

| Version | Join | Pages | Time |
| --- | --- | --- | --- |
| As it was | Nested loop | 1,299,699 | 13.5 s |
| Without the city | Hash join | 10,586 | 0.12 s |
| And with the index | Nested loop | 3,619 | 0.02 s |

A condition that changed nothing in the result cost a factor of 100. With the index, a nested loop is right, and it stays harmless even when the estimate is wrong again. If a report tool insists on adding the city, use `create statistics` on `club_id` and `city`.

Most of the 3,619 pages are now the scan of `members`. An index on `club_id` would be next.

### Problem 2: Put the numbers in order

Three queries of a shop, from the statistics of one day. Which one do you work on first?

| Query | Calls a day | Pages per call | Rows per call |
| --- | --- | --- | --- |
| A: monthly report | 2 | 900,000 | 40 |
| B: product page | 3,000,000 | 9 | 5 |
| C: order list in the app | 400,000 | 2,600 | 20 |

#### Solution

Multiply calls by pages.

- A: 2 x 900,000 = 1.8 million pages a day.
- B: 3,000,000 x 9 = 27 million.
- C: 400,000 x 2,600 = 1,040 million.

C does more than 97% of the work of these three. It's also wasteful in itself: 2,600 pages for 20 rows, where about 25 would do with an index on the customer and the date.

B is called most, and 9 pages for 5 rows is as good as it gets. If it must go down, that's a job for a cache, not for the plan.

A is the slowest for the person who waits for it, and it's nearly nothing for the server. If the finance team is happy with it, leave it alone.

After fixing C: 400,000 x 25 = 10 million pages. Then B leads the list, and you can stop.

## Recap

- Read from the inside out. Time and rows are per loop, buffers are a total.
- Look for the first step where expected and actual rows differ by ten times. Repair that, not the slowest step.
- `Index Cond` finds rows. `Filter` throws them away after reading.
- Conditions that depend on each other are multiplied: `create statistics`, then `analyze`.
- `Limit` over an index scan with a huge `Rows Removed by Filter`: the matches are at the far end. Index the filter and the order together.
- A spill to disk is a hint. The same sort needs more room in memory than on disk.
- `not exists` instead of `not in` for large lists.
- Compare plans by pages, with real values and real sizes. Time depends on what is in memory.
- `explain analyze` runs the query, including the `delete`.
