---
title: How a Query Runs
summary: "What Postgres does between your SQL and the first row: parsing, planning from statistics, reading 8 kB pages, three ways to join, and why one query can have two very different plans."
level: core
tags: [postgres, planner, statistics, joins, buffers]
checked: 2026-12-30
---

## Overview

The nightly import has just added 150,000 lines for 21 December to two tables, `returns` and `return_checks`. A report joins the two for that day. It is stopped after five minutes, without a result.

```text
ERROR:  canceling statement due to statement timeout
Time: 300006.103 ms (05:00.006)
```

Ten minutes later, somebody runs the same report again. Same SQL, same rows, same machine, no new index:

```text
Time: 584.387 ms
```

In between, autovacuum, a background job of Postgres, had run `ANALYZE` and noticed the new day. The first time, Postgres believed that 21 December had **one** row in each table. For one row, it chose a way of joining that is perfect for one row and hopeless for 150,000.

SQL says **what** you want. The database decides **how** to get it, and it decides before it has seen a single row of your data. It works from notes, called **statistics**. If the notes are wrong, a correct query with correct indexes can run for hours.

This page follows one query through Postgres: how the text becomes a plan, what is read from memory and disk, and how rows are joined. Interviewers ask "what happens when you run this query?" to see whether you can go from the text to pages. Then they ask why the planner ignored an index, when a hash join beats a nested loop, and what you check when a query is suddenly slow.

The plans come from Postgres 18 in a small container, with parallel workers off so that they stay short. Compare the ratios, not the milliseconds.

## How it works under the hood

### Four steps from text to rows

```mermaid
flowchart TD
  A["SQL text"] --> B["Parse: is it valid?"]
  B --> C["Rewrite: open up views"]
  C --> D["Plan: pick the cheapest way"]
  S["Statistics"] --> D
  D --> E["Execute: read pages, return rows"]
```

1. **Parse.** First the grammar, then the names. `selct 1` fails with `syntax error at or near "selct"`. `select colour from orders` passes the grammar and fails one moment later with `column "colour" does not exist`.
2. **Rewrite.** A view is replaced by the query behind it. Row-level security policies are added here too.
3. **Plan.** The planner builds many possible plans, gives each a cost, and keeps the cheapest.
4. **Execute.** The chosen plan runs. In Postgres it doesn't change while it runs, even when the first thousand rows show that the guess was wrong.

Each connection has its own server process, and that process does all four steps. For a short query, planning can take longer than running: finding one order by its key took 0.07 ms to plan and 0.02 ms to run on my copy.

### The database reads pages, not rows

A table is a file cut into **pages** of 8 kB. The rows lie in them in no promised order, and this file is called the **heap**. Each row has an address: page number and position in the page. You can look at it:

```sql
select ctid, id, status
from orders
where id in (1, 2, 135, 136);
```

```text
  ctid   | id  | status
---------+-----+---------
 (0,1)   |   1 | shipped
 (0,2)   |   2 | shipped
 (0,135) | 135 | shipped
 (1,1)   | 136 | shipped
```

Page 0 holds 135 orders, and order 136 is the first one on page 1. The big copy of the shop has 2 million orders on 14,862 pages, which is 116 MB.

If you need one row, Postgres still fetches its whole page. So the honest unit of work is "how many pages did it touch?".

### Shared buffers, and what "read" means

Pages are kept in a piece of memory that all connections share: **shared buffers**, 128 MB by default. That is far too small for a real server, and a quarter of the memory is a common starting point.

`explain analyze` runs the query and shows where the pages came from:

```text
Buffers: shared hit=4 read=3      (first run)
Buffers: shared hit=4             (second run)
```

- `hit`: the page was already in shared buffers.
- `read`: Postgres asked the operating system for it. It may come from the disk, or from the memory that the operating system uses as its own cache. Postgres can't tell the two apart.

This explains the "it was slow only the first time" reports. It also explains why you compare **hit plus read** when you compare two plans. That sum depends on the plan much more than on luck.

> [!NOTE]
> A scan of a table bigger than a quarter of shared buffers uses a small ring of buffers, so that one report doesn't push everybody's pages out. My second full scan of `orders` found only 96 of its 14,862 pages in shared buffers. Running it again doesn't "warm it up".

### The planner does a sum

Costs are numbers without a unit. The default prices are: 1 for a page read in order, 4 for a page read at a random place, 0.01 for each row, 0.0025 for each comparison. A full scan of `orders` with one filter is therefore:

```text
14,862 pages x 1            = 14,862
2,000,000 rows x 0.01       = 20,000
2,000,000 checks x 0.0025   =  5,000
                              39,862
```

And the plan says exactly that:

```text
Seq Scan on orders  (cost=0.00..39862.00 rows=9533 ...)
  Filter: (status = 'new'::text)
```

The price of 4 for a random page goes back to the time of spinning disks. On SSDs many teams set `random_page_cost` close to 1.1, and then index plans win more often.

### The same column, three plans

This is the part that surprises people. An index on `customer_id` exists, and customers are spread over the whole table. I ask for more and more of them:

| Filter | Rows | Scan chosen | Pages touched |
| --- | --- | --- | --- |
| `customer_id <= 10` | 1,104 | Bitmap | 1,072 |
| `<= 1000` | 62,947 (3%) | Bitmap | 14,712 |
| `<= 20000` | 660,596 (33%) | Bitmap | 15,461 |
| `<= 100000` | 1,693,673 (85%) | Seq Scan | 14,862 |

Look at the second line. Only 3% of the rows, and 99% of the table's pages were needed, because each page holds 135 orders and almost every page has one that matches.

A plain **index scan** goes to the heap once per row. For the third line I forced one, and it touched 660,413 pages, many of them again and again. A **bitmap scan** first notes all page numbers, sorts them and visits each page once. A **sequential scan** skips the index and reads everything.

Now the same amount of rows by date. Orders are stored in the order they were placed, so three weeks of orders are neighbours:

```text
Index Scan using orders_placed_at_idx on orders
  (cost=... rows=59385) (actual ... rows=60343.00 loops=1)
  Buffers: shared read=618 written=15
```

60,343 rows from 618 pages, against 14,712 pages for a similar number above. The planner knows the difference from a statistic called **correlation**: 1 means the rows lie in the order of this column, 0 means no order at all.

> [!TIP]
> "Use an index below 5% and a full scan above" is a rule that people repeat. This table shows why no such number holds: 3% was nearly the whole table for one column and 4% of the pages for another.

### Statistics: the notes the planner works from

`ANALYZE` takes a random sample of a table, 30,000 rows by default, and stores a few facts per column in `pg_stats`:

| Fact | Used for |
| --- | --- |
| Number of distinct values | `=` on a value it doesn't know |
| Most common values, with their share | `=` on a frequent value |
| Histogram: 100 slices with equally many rows | `<`, `>`, `between` |
| Correlation | How many pages an index scan touches |

It works well for `status`, where the few values and their shares are known. It is rough for `customer_id`. In the big copy, customer 1 has 131 orders and customer 150000 has 5. The planner expects **19** for both, which is the average.

Back to the import. Each table held 20 days with 50,000 rows a day, and each day was in the list of common values. Together they covered 100% of the rows. When the query asked for 21 December, the arithmetic left nothing for it. The planner never estimates zero, so it said one.

With more than 100 different days, the list isn't complete any more, and `=` gets an average, which is fine. But then a range like `loaded_on >= '2026-12-21'` has the same trouble: it lies beyond the end of the histogram. In a test with 300 days and 50,000 new rows, the planner expected 104. With an index on the date it looks up the real maximum there, and it expected 3,497: better, and still far too low.

Autovacuum runs `ANALYZE` by itself when 50 rows plus 10% of the table have changed, and it looks about once a minute. Here the import was 15%, so it came soon, but too late for the first report. That leaves two gaps: the minutes right after a big load, and a new day that is less than 10% of a big table. So the last step of an import is `analyze returns;`, in the job itself.

> [!WARNING]
> Autovacuum can't see temporary tables, because they belong to one session. If you fill one with many rows and then join it, run `ANALYZE` on it yourself.

### Three ways to join

**Nested loop.** For each row on the left, look up the partners on the right. With an index on the right side and few rows on the left, nothing beats it.

**Hash join.** Read the smaller side once and build a hash table in memory. Then read the bigger side once and look up each row. No index needed, but it works only for `=` conditions.

**Merge join.** Both sides sorted by the key, then walk through them together like a zip. Good when both come sorted from an index, or the result must be sorted anyway.

I made Postgres use the wrong one, to see the difference. First, the customers of 11 orders:

| Join | Pages |
| --- | --- |
| Nested loop (chosen) | 51 |
| Hash join (forced) | 1,671 |

The hash join had to read every customer to find 11. Then, all 2 million orders with their customers:

| Join | Pages |
| --- | --- |
| Hash join (chosen) | 16,529 |
| Nested loop (forced) | 601,668 |

Each lookup is cheap, and 200,000 of them are not. The report from the start did something worse. Its tables had no index at all, so the nested loop had to read the second table from start to end **for each row** of the first. It would have been 150,000 full scans.

With several tables, the planner also picks the **order** of the joins. The order you wrote doesn't matter for inner joins, up to 8 tables (`join_collapse_limit`). Above that, the way you wrote it begins to count.

### The executor pulls one row at a time

A plan is a tree. The top step asks the step below for a row, that one asks the next, and so on. So a `limit` can stop everything early:

```text
Limit  (actual ... rows=5.00 loops=1)
  Buffers: shared hit=2 read=7
  ->  Seq Scan on orders  (actual ... rows=5.00 loops=1)
        Filter: (status = 'new'::text)
        Rows Removed by Filter: 954
```

It is a sequential scan, and it touched 9 pages out of 14,862. The fifth match came after 959 rows, which is 8 pages, and Postgres reads a little ahead.

Some steps can't work like this. A sort, or the building of a hash table, must swallow all its input before the first row comes out. These steps need memory, up to `work_mem` (4 MB by default) **for each such step in each process**. A hash may take twice that. If it doesn't fit, they use temporary files:

```text
->  Hash  (actual ... rows=200000.00 loops=1)
      Buckets: 262144  Batches: 2  Memory Usage: 6749kB
      Buffers: shared hit=2159, temp written=438
```

`Batches: 2` means that the hash table was too big and was cut in two, one half on disk.

## In practice

### Watch a plan change with one ANALYZE

The report, and its plan right after the import:

```sql
explain
select c.result, count(*)
from returns r
join return_checks c on c.return_id = r.id
where r.loaded_on = '2026-12-21'
  and c.loaded_on = '2026-12-21'
group by c.result;
```

```text
...
->  Nested Loop  (cost=0.00..44206.65 rows=1 width=4)
      Join Filter: (r.id = c.return_id)
      ->  Seq Scan on returns r  (... rows=1 width=8)
      ->  Seq Scan on return_checks c  (... rows=1 width=12)
```

`explain` without `analyze` doesn't run the query. It's what you use when a query never comes back. Now the notes are refreshed:

```sql
analyze returns;
analyze return_checks;
```

```text
...
->  Hash Join  (cost=25085.47..46826.06 rows=19410 width=4)
      Hash Cond: (c.return_id = r.id)
      ->  Seq Scan on return_checks c  (... rows=149730 ...)
      ->  Hash
            ->  Seq Scan on returns r  (... rows=149078 ...)
```

The two scans are the same. Only the expected number of rows changed, from 1 to about 150,000, and with it the join. Notice the costs: 44,206 and 46,826. The planner thought the bad plan was **cheaper**. A cost is only as good as the row counts under it.

The estimate for the join itself, 19,410, is still wrong (150,000 came). The planner doesn't know that both tables have the same days for the same ids. Here it does no harm.

### Read the notes yourself

```sql
select
  attname,
  n_distinct,
  correlation
from pg_stats
where tablename = 'orders';
```

```text
   attname   | n_distinct | correlation
-------------+------------+-------------
 id          |         -1 |           1
 customer_id |     102936 |      -0.003
 status      |          4 |        0.82
 placed_at   |         -1 |           1
```

`-1` means "every row has a different value". A number like 102,936 is an estimate from the sample. In truth more than 180,000 customers have orders. Too few distinct values means too many expected rows per customer.

When a column matters and its notes are poor, take a larger sample for that column only:

```sql
alter table orders
  alter column customer_id set statistics 1000;
analyze orders;
```

And to see when a table was last analysed, look at `last_analyze` and `last_autoanalyze` in `pg_stat_user_tables`. It is my first look when somebody says "it was fast yesterday".

## Pitfalls and interview traps

> [!TRAP]
> **"The database runs my query in the order I wrote it."** The planner reorders inner joins, moves filters down to the scans and drops joins that it can prove useless. Writing the small table first is not a tuning method. For the logic of a result, the written clauses matter. For speed, the plan does.

> [!TRAP]
> **"A sequential scan means a missing index."** For most of the rows, or for a small table, it is the fastest way. Ask how many of the pages the query needs, not whether an index exists.

> [!TRAP]
> **Comparing times and forgetting the cache.** You run the old query, then the new one, and the new one wins because the pages are in memory now. Run each twice, and compare the pages (`hit` plus `read`).

> [!TRAP]
> **Raising `work_mem` for the whole server because one report spills.** It is a limit per sort or hash, per process. With 100 connections and 3 such steps each, 256 MB can become 75 GB. Set it for one session, one role, or with `set local` in one transaction.

> [!TRAP]
> **Loading a million rows and querying at once.** Until `ANALYZE` has run, the planner works with yesterday's notes. The job that loads the data should also analyse it.

## Interview questions

### Q1. What happens inside Postgres between sending a SELECT and getting the first row?

The text is parsed: first the grammar, then the names are checked against the catalog. The rewriter replaces views with their queries. The planner then builds possible plans, estimates the cost of each from statistics, and picks the cheapest. The executor runs that plan as a tree of steps, where each step pulls rows from the one below.

The rows come from 8 kB pages. If a page is in shared buffers, that's a memory access. If not, Postgres asks the operating system, which may have it in its own cache or must go to the disk.

Two consequences matter in practice. The plan is chosen before any data is read, so wrong statistics give wrong plans. And work is counted in pages, so I judge a query by the pages it touches and not only by its time.

### Q2. How does the planner estimate how many rows a filter will return?

It uses statistics that `ANALYZE` collects from a sample: the most common values with their share, a histogram for ranges, and the number of distinct values.

For `status = 'paid'`, the value is in the list of common values, so it takes the stored share times the number of rows. For a range on a date it counts how many histogram slices are covered. For a customer that isn't in the list, it divides the rows by the number of distinct customers, so every customer looks average.

With two filters it multiplies the shares, as if the columns had nothing to do with each other. That is wrong for city and country, for example, and it is the most common reason for an estimate that is far too low. Extended statistics can teach it that two columns belong together.

### Q3. Why would Postgres ignore an index and read the whole table?

Usually because it's right. An index gives addresses, and each address may be on another page. If matching rows are spread out, a few percent of the rows can already be on nearly all pages. Then reading everything once, in order, is cheaper.

If I think it is wrong, I check four things. Can the index serve this condition at all, or is there a function or a cast around the column? Is the row estimate close to the truth? Is the table so small that it doesn't matter? And is `random_page_cost` still 4 on a server with SSDs?

To compare, I set `enable_seqscan = off` in my own session and look at the pages touched by both plans. That setting is for finding out, not for production.

### Q4. Explain nested loop, hash join and merge join, and when each one wins.

A nested loop takes each row of one side and looks up its partners on the other. It wins when the first side is small and the second has an index. Ten orders and their customers: a nested loop.

A hash join reads the smaller side into a hash table in memory, then reads the other side once. It wins when both sides are large and the condition is `=`. It needs no index, but it needs memory, and it goes to disk in batches when the memory isn't enough.

A merge join walks through two sorted inputs together. It wins when both already come sorted, for example from indexes, or for very large inputs.

The dangerous mistake is a nested loop chosen because the planner expected 1 row and got 100,000. A wrong hash join costs one scan too many. A wrong nested loop multiplies.

### Q5. What do shared hit and shared read mean in a plan, and is read always a disk access?

`shared hit` counts pages found in Postgres's own cache, shared buffers. `shared read` counts pages that Postgres had to ask the operating system for.

It isn't always the disk. The operating system keeps files in memory too, and Postgres can't see which case it was. A `read` that takes a few microseconds came from memory. If I need to know, I turn on `track_io_timing`, and the plan shows the time spent on reads.

When I compare two versions of a query, I add hit and read. The split changes with whatever ran before. The sum shows how much work the plan does.

### Q6. A report over newly imported data runs for hours, and next morning it takes a second. What happened?

My first guess is stale statistics. Right after the import, the planner didn't know the new rows. If the report filters on today's date, and today isn't in the statistics, it may expect a single row and choose a nested loop. With hundreds of thousands of rows, that never ends. During the night autovacuum ran `ANALYZE`, and the planner changed to a hash join.

I'd confirm it with `last_autoanalyze` in `pg_stat_user_tables`, and with a plain `EXPLAIN` right after the next import: an estimate of 1 row, or far too few, is the proof.

The fix is one line at the end of the import job: `ANALYZE` on the tables it loaded. For a very large table, where a day is far below 10%, I'd do that even if everything looks fine today.

### Q7. What is wrong with this advice: "set work_mem to 1 GB so that sorts never go to disk"?

`work_mem` isn't a budget per query or per server. It's a limit for each sort or hash step, in each process that works on the query. Hash steps may use twice the value. A query with four such steps and two parallel workers can use many gigabytes, and a hundred connections can do it at the same time. The likely end is that the operating system kills a Postgres process, and then all connections are cut while the server recovers.

So I keep a modest global value and raise it where it's needed: `SET LOCAL work_mem` in the transaction of the report, or a setting on the role that runs reports.

I'd also ask whether the spill hurts. A sort of 40 MB on a local SSD can be about as fast as in memory. An index that gives the order, or fewer rows, often helps more.

### Q8. Does the order of tables in my JOIN matter for performance?

For inner joins, normally not. The planner tries different orders and picks the cheapest by its estimates. The query says what belongs together, and not what comes first.

There are limits. It considers all orders only up to `join_collapse_limit`, which is 8 tables. Above that, explicit joins keep more of the written order. From 12 tables on, a genetic search looks at only a part of the possibilities. And outer joins can't be reordered freely, because the result would change.

When a query with 15 joins has a bad plan, I don't shuffle the tables. I look for the wrong row estimate first. Then I ask if one step can be split off, for example into a materialised CTE or a temporary table that I analyse.

### Q9. Two customers call the same endpoint. For one it takes 5 ms, for the other 3 seconds. The SQL is the same. Why?

The value is different, and with it the amount of work. One customer has 20 orders and the other has 400,000. The first plan reads a few pages. The second reads a good part of the table, even if the plan is ideal.

Or the plan is wrong for one of them. If the big customer isn't among the most common values, the planner treats them as average, expects 20 rows and picks nested loops. With a prepared statement, the same general plan may be used for both.

I take the real values from the log and run `EXPLAIN (ANALYZE)` for each. If the estimates are wrong for the big one, a higher statistics target on that column can put them into the common values. If the plan is fine and the result is simply large, the endpoint needs paging or a stored total.

> [!SENIOR]
> Test with your largest customer, not with a random one. Average data hides exactly the rows that cause the incident.

### Q10. Why can a query with LIMIT 10 be fast with a sequential scan, and what can go wrong?

The executor pulls rows one by one, and `LIMIT` stops asking after ten. If matches are frequent, the scan finds ten of them on the first pages and ends. So a sequential scan under a `LIMIT` isn't a problem by itself.

It goes wrong in two ways. With `ORDER BY` on a column without an index, the sort needs all rows first, so nothing stops early. And when matches are rare, or all at the far end of the table, the scan runs through millions of rows before the tenth match. The planner assumes that matches are spread evenly, so it doesn't see this coming.

I look at `Rows Removed by Filter` below the `Limit`. If it's huge, I want an index that contains the filter and the sort together.

### Q11. You move the database to a new server with a restored dump, and everything is slow. What do you check?

Statistics first. A restore from `pg_dump` usually loads the rows without them, so I run `vacuumdb --analyze-in-stages` right after it. It makes rough statistics within minutes and refines them after that. With `pg_upgrade`, Postgres 18 and later keep most of the statistics, and older versions don't.

Second, settings. A new server starts with 128 MB of shared buffers, and with whatever `work_mem` and `random_page_cost` were not copied over.

Third, cold caches. The first hour reads everything from disk, and on some cloud disks a volume made from a snapshot loads its blocks slowly at first use.

Then I compare a few important queries by plan and by pages. If the plans are equal and only the time differs, it is storage or memory. If the plans differ, it is statistics or settings.

### Q12. How many buffers would you accept for a query on a hot endpoint, and why do you think in buffers?

I don't have one number, but I compare pages with rows. To return 20 rows, tens of pages are fine: a few for the index and about one for each row. If it's thousands, the query finds rows and throws them away, or walks through a badly matching index.

I like pages because they are stable. Time depends on the cache, the machine and the neighbours. On my laptop everything is in memory, so a bad query looks fast. The pages show the same number on the laptop and in production, if the data is similar.

They also add up. 5,000 pages are 40 MB. At 200 calls a second, that is 8 GB of memory traffic each second for one endpoint. Seen like that, a "20 ms query" can be the reason for a busy server.

## Problem solving

### Problem 1: Guess the pages before you run it

A table has 4 million rows on 50,000 pages, so 80 rows a page. A query keeps 0.5% of the rows, and another keeps 5%. An index exists on the filter column. About how many pages does each query touch (a) when matching rows are spread at random, (b) when they lie next to each other? Which scan do you expect?

#### Solution

0.5% are 20,000 rows, 5% are 200,000 rows.

**(a) Spread at random.** 20,000 rows can't fill 20,000 different pages, because some share one. A good estimate for the pages that get at least one row is `pages x (1 - e^(-rows / pages))`.

```python
from math import exp

pages = 50_000
for rows in (20_000, 200_000):
    print(rows, round(pages * (1 - exp(-rows / pages))))
```

```text
20000 16484
200000 49084
```

With 0.5% of the rows, a third of the table is touched: a bitmap scan. With 5%, it is 98% of the table. The planner then chooses a bitmap scan or a sequential scan, and the difference is small.

**(b) Next to each other.** 20,000 rows fill 250 pages, and 200,000 rows fill 2,500. An index scan is best for both.

Say in the interview that the percentage of rows alone doesn't decide it. How the rows lie in the table decides it.

## Recap

- SQL says what, the planner decides how, and it decides from statistics before it reads data.
- Four steps: parse, rewrite, plan, execute. The plan doesn't change while it runs.
- The unit of work is the 8 kB page. Compare `hit` plus `read` between plans.
- An index scan pays for spread rows. 3% of the rows can be 99% of the pages, or only 4%.
- `=` on an unlisted value usually gets the average, and a brand-new date can get one row. Run `ANALYZE` at the end of every load.
- Nested loop: few rows and an index. Hash join: many rows and `=`. Merge join: both sides sorted.
- The costly mistake is a nested loop chosen for 1 row that gets 100,000.
- `work_mem` is per sort or hash and per process. Raise it for one job, not for the server.
- `LIMIT` stops the plan early, unless a sort or a hash has to finish first.
