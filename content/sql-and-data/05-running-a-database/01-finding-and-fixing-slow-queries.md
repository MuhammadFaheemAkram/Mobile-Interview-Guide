---
title: Finding and Fixing Slow Queries
summary: "Find the query that costs the most, which is seldom the slowest one, and take it from symptom to proven fix with pg_stat_statements, auto_explain and one change at a time."
level: senior
tags: [postgres, performance, pg-stat-statements, auto-explain, pagination]
checked: 2026-12-30
---

## Overview

Tarn's database is busy all afternoon, and the app feels slow. Somebody opens the slow query log. It records every statement that takes more than one second, and it holds three lines:

```text
LOG:  duration: 1986.983 ms ... select c.country,
LOG:  duration: 1854.242 ms ... select c.country,
LOG:  duration: 2014.450 ms ... select c.country,
```

"It's the revenue report," says everyone, and two people start to tune it. In the same 40 seconds, the database's own statistics say this:

```text
 calls | total_ms | pct  |       query
-------+----------+------+--------------------
   659 |    78913 | 87.5 | select id, status,
     3 |     5856 |  6.5 | select c.country,
```

The first line is the order history of one customer. It takes 120 ms, so it never reaches the slow log. It runs 659 times, and it's nearly nine tenths of the work. The report is sixteen times slower and hardly matters.

So "which query is slow?" is often the wrong first question. **Which query uses the database's time?** comes before it. This page is a method: find that query, get its real plan, change one thing, and prove the gain with the same numbers.

Interviewers give you a symptom: "the API got slow on Tuesday, what do you do?" They want an order of steps, numbers that you'd look at, and something you'd check before you add an index.

Everything here ran on Postgres 18 in a small container with two million orders. Compare the ratios, not the milliseconds. Plans and logs are cut to the lines that matter.

## How it works under the hood

### Two questions, two places to look

| Question | Where | What it can't tell you |
| --- | --- | --- |
| What is stuck **now**? | `pg_stat_activity` | What happened an hour ago |
| What costs most **over time**? | `pg_stat_statements` | Which call was the bad one |
| Why was **that call** slow? | `auto_explain` in the log | Anything that stays under its limit |

Start with the first one if the site is down. A database with timeouts and a quiet CPU is usually waiting for locks, and no index helps against that. The Locks and Deadlocks topic shows that case. The rest of this page is about work, not about waiting.

### pg_stat_statements: total before mean

`pg_stat_statements` is an extension that comes with Postgres. It replaces the values in each statement by `$1`, `$2`, so that equal queries become one line, and adds up calls, time, rows and pages.

It needs memory from the start, so it must be listed in `shared_preload_libraries`, which means one restart. After that, `create extension pg_stat_statements` makes the view visible. Managed databases often have it switched on already.

```sql
select calls,
  round(total_exec_time) as total_ms,
  round(mean_exec_time::numeric, 2) as mean_ms,
  round((100 * total_exec_time
    / sum(total_exec_time) over ())::numeric, 1) as pct,
  left(query, 18) as query
from pg_stat_statements
order by total_exec_time desc
limit 5;
```

```text
 calls | total_ms | mean_ms | pct  |       query
-------+----------+---------+------+--------------------
   659 |    78913 |  119.75 | 87.5 | select id, status,
     3 |     5856 | 1951.89 |  6.5 | select c.country,
    35 |     5032 |  143.78 |  5.6 | select id from ord
  9229 |      231 |    0.03 |  0.3 | select product_id,
 13845 |      131 |    0.01 |  0.1 | select name from p
```

**Total** is calls times mean. It shows where the machine's time goes. **Mean** shows what one user waits for. Sort by total when the server is busy. Look at the mean when one screen is slow and the server is fine.

### What the list hides

- **Averages.** A mean of 5 ms can be 990 calls of 1 ms and 10 calls of 400 ms. `max_exec_time` and `stddev_exec_time` give a hint. Percentiles aren't there, so measure those in the app.
- **Statements that were cancelled.** I ran a query into a `statement_timeout`. It isn't in the list. So the worst query, the one that always times out, may be missing. Find it in the log.
- **Time before today.** Numbers grow since the last reset. A bad hour drowns in a good month.
- **One query on two lines.** Entries are separate for each user and database, and also for each parameter type. My first test showed the order history twice. The driver had sent small customer ids as `smallint` and larger ones as `integer`.
- **Waiting.** The time includes waiting for locks. A tiny `update` with a high mean is often in a queue.

> [!NOTE]
> Since Postgres 18, `in (1, 2)` and `in (1, 2, 3, 4)` count as one query. On older versions, each list length made its own line, and an ORM that loads by id lists could push everything else out of the 5,000 places.

### Fast five times, slow from the sixth

This one costs people days, because they can't reproduce it. A worker asks for the 50 oldest new orders. The table has one index on `placed_at` and one on `status`. Here is the same prepared statement, seven times in a row:

```text
execute oldest('new');   Time:   1.497 ms
execute oldest('new');   Time:   0.577 ms
execute oldest('new');   Time:   0.601 ms
execute oldest('new');   Time:   0.463 ms
execute oldest('new');   Time:   0.514 ms
execute oldest('new');   Time: 381.350 ms
execute oldest('new');   Time: 289.875 ms
```

A **prepared statement** is parsed once and run many times with different values. For the first five runs, Postgres makes a **custom plan**: it looks at the real value. After that it compares the average estimated cost of these with a **generic plan**, made for any value. If the generic one doesn't look more expensive, it stays with it.

Without a value, Postgres knows only that `status` has four different ones. So it assumes a quarter of the table, 500,000 rows. With so many matches, walking along `placed_at` until 50 are found looks very cheap. In truth, all 800 new orders are at the end:

```text
Limit  (cost=0.43..8.44 rows=50) (actual rows=50.00)
  ->  Index Scan using orders_placed on orders
        (cost=0.43..80169.56 rows=500000)
        Filter: (status = $1)
        Rows Removed by Filter: 1999200
```

If you paste the query into `psql` with `'new'` in it, you get the custom plan and half a millisecond.

`$1` in the plan is the sign. You can ask for this plan on purpose, without running the query:

```sql
explain (generic_plan)
select id, customer_id
from orders
where status = $1
order by placed_at
limit 50;
```

Three cures, in my order:

1. An index that is right for every value. With `(status, placed_at)`, the generic plan took 0.3 ms.
2. A constant in the SQL text when it really is constant: `where status = 'new'`. Then a tiny partial index works too.
3. `plan_cache_mode = force_custom_plan` for that role. It plans each time, which costs a little on every call.

Your driver decides when this can happen. `asyncpg` prepares everything. `psycopg` 3 starts to prepare after five uses of a query on a connection. Since version 19, `pg_stat_statements` also counts how often each kind of plan ran.

### N+1, seen from the database

An **N+1** is one query for a list, then one more for each row. In the app's code it hides behind a property. In the statistics it's visible as a ratio. Look at the `calls` column again: 659 histories, 9,229 item queries, 13,845 product names.

That's 1 + 14 + 21 = 36 statements for one screen. The database spends almost nothing on 35 of them, so no slow log and no list by total time will complain. The cost is on the road: with 0.5 ms for each round trip, they add about 18 ms, one after the other.

So make a second list, sorted by `calls`, and divide by something you know, such as the number of requests. A query that runs 14 times for each request needs a reason.

## In practice

### From symptom to proof

```mermaid
flowchart TD
  A["Symptom, with a time"] --> B{"Waiting or working?"}
  B -->|waiting| C["Find the blocker"]
  B -->|working| D["Top 5 by total time"]
  D --> E["Real plan, real values"]
  E --> F["Change one thing"]
  F --> G["Same measurement again"]
```

**The query and its plan.** I take one from the top of the list and give it a real customer id. Parallel query is off here, so one process does all the work:

```sql
explain (analyze)
select id, status, placed_at
from orders
where customer_id = 4711
order by placed_at desc
limit 20;
```

```text
Limit  (actual time=95.774..95.778 rows=20.00)
  Buffers: shared hit=14862
  ->  Sort  (actual rows=20.00)
        Sort Key: placed_at DESC
        ->  Seq Scan on orders  (actual rows=43.00)
              Filter: (customer_id = 4711)
              Rows Removed by Filter: 1999957
```

Two million rows read, 43 kept. There's a foreign key on `customer_id`, and many people believe that this creates an index. Postgres doesn't do it. MySQL does.

**One change.** Filter column first, then the sort column, built without stopping writes:

```sql
create index concurrently orders_customer_placed
on orders (customer_id, placed_at);
```

**The same measurement again.** I reset the counters and let the same load run for 40 seconds:

| | Before | After |
| --- | --- | --- |
| History, mean | 119.75 ms | 0.13 ms |
| History, pages for a call | 14,862 | 23 |
| Screen, median | 117 ms | 11 ms |
| Screen, 95th percentile | 213 ms | 23 ms |
| Screens served | 659 | 1,951 |

Two lessons are in that table. The item query's total went **up**, from 231 to 700 ms. It didn't get worse: three times as many screens were served. So compare by call or by screen, not by the sum.

And the database now needs 0.7 ms for a screen that takes 11. The rest is 36 trips and Python. The next step isn't another index. It's one query in place of 36:

```sql
select o.id, o.status, p.name, i.quantity
from (
  select id, status, placed_at
  from orders
  where customer_id = 4711
  order by placed_at desc
  limit 20
) as o
join order_items as i on i.order_id = o.id
join products as p on p.id = i.product_id
order by o.placed_at desc, o.id;
```

**What it cost.** The index is 60 MB, and each new order writes to it. That's fair for the busiest query, not for the report.

### Catch the plan of the bad minute

By the time you look, the slow moment is over. `auto_explain` writes the plan into the log whenever a statement takes longer than your limit. Try it in one session first, as a superuser:

```sql
load 'auto_explain';
set auto_explain.log_min_duration = '200ms';
set auto_explain.log_analyze = on;
set auto_explain.log_timing = off;
```

```text
LOG:  duration: 251.473 ms  plan:
  Query Parameters: $1 = 'new'
  Limit  (cost=0.43..8.44 rows=50) (actual rows=50.00)
    ->  Index Scan using orders_placed on orders
          (cost=0.43..80169.56 rows=500000)
          Filter: (status = $1)
          Rows Removed by Filter: 1999200
```

There is the sixth run, caught with its value and with the plan that really ran. For a whole service, set it for one role with `session_preload_libraries`, or for the server.

Two warnings. `log_analyze` measures **every** statement, also those that stay under the limit, so set `auto_explain.sample_rate` on a busy server. And the log now contains customers' data, because the values are in it.

### Compare two moments

The counters only grow. To see the last ten minutes, keep a copy and subtract:

```sql
create table stat_snap as
select now() as taken_at, *
from pg_stat_statements;

-- ten minutes later
select left(s.query, 36) as query,
  s.calls - coalesce(o.calls, 0) as calls,
  round((s.total_exec_time
    - coalesce(o.total_exec_time, 0))::numeric) as ms
from pg_stat_statements as s
left join stat_snap as o
  using (userid, dbid, toplevel, queryid)
where s.calls > coalesce(o.calls, 0)
order by ms desc
limit 5;
```

That's better than a reset: other people may read the same counters. Monitoring tools do exactly this every minute. If the counters were reset in between, the difference is meaningless, so check `stats_reset` in `pg_stat_statements_info`.

### Page 5,000 of a list

`offset 100000` doesn't jump. Postgres reads 100,020 rows and throws 100,000 away. With an index on `(placed_at, id)`:

| Offset | Pages read | Time |
| --- | --- | --- |
| 0 | 4 | 0.1 ms |
| 1,000 | 16 | 0.4 ms |
| 100,000 | 1,130 | 24 ms |
| 1,000,000 | 11,266 | 208 ms |

**Keyset pagination** remembers the last row of the page and continues after it:

```sql
select id, status, placed_at
from orders
where (placed_at, id)
  < (timestamptz '2025-12-31 14:00:31.5+00', 1000001)
order by placed_at desc, id desc
limit 20;
```

This is the page after the millionth row, and it reads 4 pages. The `id` is there because two orders can have the same time. Write the comparison as a pair, as above. The same condition spelled out with `or` was used only as a filter: 23,954 pages.

The price: you can go to the next page, but not to page 312.

> [!TIP]
> **Coming from mobile or backend:** it's the cursor of a paged API. The cursor that you send back as an opaque string is this pair of values.

### Is something stuck right now?

```sql
select pid, application_name as app, state,
  wait_event_type as waits_on,
  pg_blocking_pids(pid) as blocked_by,
  now() - xact_start as open_for,
  left(query, 24) as query
from pg_stat_activity
where backend_type = 'client backend'
  and state <> 'idle'
order by xact_start;
```

Read it from the top: the oldest open transaction is first. `Lock` in `waits_on` means that it's waiting for the process in `blocked_by`. A state of `idle in transaction` means that somebody opened a transaction and does nothing with it. `active` without a wait is real work, and `IO` means that it's reading or writing the disk.

## Pitfalls and interview traps

> [!TRAP]
> **"The slow log is empty, so the database is fine."** A query of 40 ms that runs 100 times a second keeps four CPU cores busy, and it's in no slow log. Sort by total time as well.

> [!TRAP]
> **Testing with a value in `psql`.** The app sends `$1`, and Postgres may use a generic plan there. Test with `explain (generic_plan)`, or `prepare` the statement and run it six times.

> [!TRAP]
> **Two changes at once.** A new index, a rewritten query and a bigger server on the same evening: it's faster, and nobody knows why. Then the useless index stays for years.

> [!TRAP]
> **Tuning on the small copy.** With 100 rows in staging, a full scan is the right plan. A plan is an answer to the data, so use production's size and production's statistics.

> [!TRAP]
> **"The statistics say it takes 0.03 ms, so it isn't the database."** Each call is cheap, and the screen makes 36 of them. Count the trips too.

## Interview questions

### Q1. The API became slow on Tuesday. How do you find out whether it's the database, and which query?

I look at the API's own times first: how much of a slow request is spent waiting for the database? If it's little, I stop there and look elsewhere.

If it is the database, I ask whether it's working or waiting. A high CPU means work. A low CPU with slow answers usually means locks or a full connection pool, and `pg_stat_activity` shows who waits for whom.

For work, I open `pg_stat_statements` sorted by total time. Three to five lines usually make up most of it. I compare with the time before Tuesday: new queries, more calls, or a higher time per call. These have different causes: a release, more traffic, or a plan that changed.

Then I take one query, get its real plan with real values, change one thing, and measure the same numbers again.

### Q2. Why sort pg_stat_statements by total time and not by mean?

Total time is what the server really spends. A query of 2 ms that runs a million times costs 2,000 seconds. A report of 10 seconds that runs once a day costs ten. If I want to give the machine air, the first one is the target, although nobody would call it slow.

The mean answers another question: how long does one person wait? If the server is relaxed and one screen is slow, I look there.

I also check a third order, by number of calls. Very many calls of a tiny query usually mean an N+1 in the app. It costs the database little and the user a lot, because each call is a trip over the network.

### Q3. A query takes 0.5 ms in psql, and 300 ms in the application. Same SQL, same database. What could it be?

My first suspect is the plan of the prepared statement. The app sends the query with `$1`. For the first five runs, Postgres plans with the real value. After that it may switch to a generic plan that fits an average value. If my value is rare, that plan can be terrible. In `psql` I typed the value, so I never see it.

I check with `explain (generic_plan)`, or with `auto_explain`, which logs the plan that really ran. A `$1` inside the plan proves it.

Other candidates: different settings for the app's role, such as `work_mem` or `search_path`, a parameter with another type so that the index doesn't fit, waiting for a lock, or the app fetches far more rows than `psql` showed me.

The best fix is an index that is good for every value. `plan_cache_mode = force_custom_plan` helps quickly.

### Q4. What is missing from pg_stat_statements?

First, percentiles. It has averages, minimum and maximum, but no percentiles. A mean of 5 ms can hide one call in a hundred that takes 400.

Statements that end with an error or are cancelled aren't counted. So a query that always runs into the timeout doesn't appear, although it burns a lot of CPU.

It doesn't know time. The counters grow from the last reset, so I need snapshots and differences to see Tuesday afternoon.

And it has no plans and no values. I know which query is expensive, but not for which customer. For that I use `auto_explain` or the log.

It also has a limited number of places, 5,000 by default. Values don't matter for that, but different shapes do. If the app makes temporary tables with random names, each one is a new entry, and useful ones are thrown out.

### Q5. How do you recognise an N+1 from the database's side only, without the code?

By the ratio of calls. I look for tiny queries that filter by one id, with an enormous number of calls and a very low mean. Then I compare their calls with the calls of the query that makes the list. If one ran 1,000 times and the other 14,000 times, each list probably triggers 14 more.

A second sign is a connection that is "idle in transaction" most of the time, for a few milliseconds each. The database waits for the app to ask the next small question.

Total time won't show it. In one test, 35 of the 36 statements on a screen took under a millisecond together. The cost was the round trips.

The fix is in the app: one join, or one query with a list of ids. Adding an index would change nothing, because each lookup is already perfect.

### Q6. Why is OFFSET slow for deep pages, and what do you use instead?

`offset 100000 limit 20` reads 100,020 rows in order, and gives back the last 20. The database can't know where row 100,000 is without counting. So each page is slower than the one before.

There's a second problem that users see: if a new row arrives while I read, everything moves by one, and I see one row twice.

I use keyset pagination: `where (placed_at, id) < (last_placed_at, last_id)`, with the same order and an index on both columns. Each page then costs the same, at any depth. The second column is needed because times can be equal.

What I lose is jumping to page 312 and a total count. If someone needs those in a small admin screen, `offset` is fine for the first few hundred rows.

### Q7. What is wrong with this plan for a slow endpoint?

```text
1. create index on orders (status);
2. create index on orders (customer_id);
3. create index on orders (placed_at);
4. alter system set work_mem = '512MB';
5. deploy on Friday, check on Monday if it's better
```

Nobody has looked at a plan. The changes are guesses, and all come at once, so on Monday nobody can say what helped.

The three indexes are one column each. A query that filters by customer and sorts by time wants one index on `(customer_id, placed_at)`. An index on `placed_at` alone can even make a query worse if the planner decides to walk along it. And each index slows down every insert.

Built like this, they also block writes to `orders` while they're made. It should be `create index concurrently`.

`work_mem` counts for each sort in each process. 512 MB with a hundred connections can kill the server.

I'd find the query by total time, read its plan, make one index, and compare calls and pages within the hour.

### Q8. How do you prove that a fix worked?

I decide the numbers before I change anything: mean time and pages for each call of that query, and the 95th percentile of the endpoint. I write them down with the time.

I take a snapshot of `pg_stat_statements`, make one change, wait until the traffic is comparable, and take the difference.

I compare by call, not in total. When a database gets faster, it often serves more requests, so the sums of other queries go up.

Pages are my favourite number, because they don't depend on how busy the machine is. From 14,862 to 23 is a proof. From 120 ms to 80 ms could be a quieter hour.

Then I look for losers: did another query change its plan? Is the insert slower? And I leave a note with the numbers in the pull request.

### Q9. When would you leave a slow query alone?

When it costs less than the work of fixing it, or the cost of the fix for others.

A report of two seconds that runs three times a day uses six seconds of the machine. An index only for it would be written to with every order. I'd rather run it on a replica or at night.

I also leave it if the screen is used by two colleagues who are happy with it. And I'm careful near the busiest tables: one more index costs something on every insert.

What I do check is whether it hurts others. A long report keeps an old snapshot open, so vacuum can't clean up, and it can push hot pages out of memory. Then its price is higher than its own time.

> [!SENIOR]
> Say what you *won't* fix, with a number. "It's 0.2% of the total time, so not this quarter" shows more judgement than a plan with twelve optimisations.

### Q10. How do you use auto_explain in production without hurting the server?

I set a high limit first, for example two seconds, so that only outliers are logged. I start without `log_analyze`: then it writes only the estimated plan, which is nearly free, and often enough to see that the wrong index was used.

If I need real row counts, I switch on `log_analyze` with `log_timing = off`. Reading the clock for each row is the expensive part. The counting itself still happens for every statement, also those that aren't logged in the end, so I set a sample rate, for example 5%.

I can switch it on for one role only, such as the worker that has the problem.

And I treat the log as sensitive. It holds the parameters, so names and addresses may be in it. The access and the retention must fit that.

### Q11. It's 3 am. Database CPU is at 100%, all endpoints are slow, and nobody deployed. What do you do?

First I look at what runs: `pg_stat_activity`, active sessions, grouped by query. If twenty sessions run the same statement, I have my suspect.

Then I buy time. I cancel the worst ones with `pg_cancel_backend`, or switch off the feature or the job that sends them. If it's a runaway report, that's already the end of the night.

If the same normal query is suddenly slow, the plan has probably changed. Without a deploy, the usual reasons are data that grew past a border, statistics that are out of date after a large load, or an index that is gone or invalid. I look at the plan. `analyze` on that table is cheap and safe, and often brings the old plan back.

If it's an attack or a client in a retry loop, I limit it at the API.

I write down each step with its time. The permanent fix, with an index and a review, waits for daylight.

### Q12. Your team fixes slow queries only when customers complain. How do you change that?

I'd make the cost visible before I make rules. A small job stores the difference of `pg_stat_statements` every few minutes. A page shows the top ten by total time and by calls, with last week next to it. Once a week, the team spends fifteen minutes on it and picks at most one item.

Second, I'd catch new ones early. Tests count the queries of the main endpoints, so an N+1 fails in the pull request. A new query on one of the big tables needs its plan in the description, taken from a copy with realistic data.

Third, limits: a `statement_timeout` for the API's role, so that one bad query can't take the whole server.

I'd measure success with the 95th percentile of the important screens and the CPU at the peak, not with the number of indexes that we made.

## Problem solving

### Problem 1: Choose the target

A clinic's booking system is at 85% CPU between 8 and 10 in the morning. This is the difference between two snapshots, taken 10 minutes apart. You have one day. What do you fix, and in which order?

| Query | Calls | Mean |
| --- | --- | --- |
| A: free slots of a doctor | 24,000 | 45 ms |
| B: patient by id | 310,000 | 0.05 ms |
| C: monthly statistics | 2 | 38,000 ms |
| D: set booking to "arrived" | 900 | 210 ms |

#### Solution

Calls times mean gives the total:

```python
queries = {"A": (24_000, 45), "B": (310_000, 0.05),
           "C": (2, 38_000), "D": (900, 210)}
for name, (calls, mean) in queries.items():
    print(name, round(calls * mean / 1000), "s")
```

```text
A 1080 s
B 16 s
C 76 s
D 189 s
```

**A first.** It's 1,080 of 1,361 seconds, about 79%. Get the plan, probably an index on doctor and time, then measure again.

**D second, and carefully.** An update of one row shouldn't take 210 ms. It may be waiting for a lock, and then an index is no help. Look at `pg_stat_activity` at 8:30, or switch on `log_lock_waits`. It's also what the person at the reception desk is waiting for.

**B: count.** 310,000 calls against 24,000 of A is about 13 for each, which smells of an N+1. It costs the database little, but the screen will feel it.

**C last.** Move it to another hour or to a replica. No index: it's a report that reads everything.

### Problem 2: The feed that got slower every month

A library app shows a member's loans, newest first, 30 on a page. Users scroll. The query is `where member_id = $1 order by lent_on desc offset $2 limit 30`, and there's an index on `(member_id)`. Schools share one account and have 80,000 loans. Name the problems and write the new query and index.

#### Solution

Three problems, all of them worst for the schools:

1. The index finds the member, but the rows come unsorted. Each page goes through all 80,000 loans to show 30.
2. `offset` counts again from the start for each page.
3. `lent_on` is a date. Many loans have the same one, so the order among them isn't fixed, and rows can appear twice or never.

```sql
create index concurrently loans_member_newest
on loans (member_id, lent_on, id);

select id, title, lent_on
from loans
where member_id = $1
  and (lent_on, id) < ($2, $3)
order by lent_on desc, id desc
limit 30;
```

The first page has no last row, so it uses the same query without the second condition. An index can be read backwards, so it needs no `desc`.

Then drop the old index on `(member_id)`: the new one starts with the same column and does its job. It's smaller, so a query that only counts a member's loans may have used it. Check the plans of the other queries on `loans` first.

To test it, use a school's id and not your own. With 12 loans, both versions are fast.

## Recap

- Ask which query uses the database's time, not only which one is slow. Total is calls times mean.
- Waiting and working are different problems. Look at `pg_stat_activity` first when CPU is low.
- `pg_stat_statements` has no percentiles, no plans, no values, and no cancelled statements. Take snapshots and subtract.
- Fast in `psql` and slow in the app: suspect the generic plan, which may start with the sixth run. `$1` in a plan is the sign.
- N+1 shows as a ratio of calls. Count round trips, not only milliseconds.
- `auto_explain` catches the plan of the moment that you missed. Sample it, and protect the log.
- Change one thing, then compare time and pages for each call. Pages don't depend on how busy the machine is.
- Deep `offset` reads everything before it. Keyset pagination needs a unique order and a pair comparison.
- A foreign key doesn't create an index in Postgres.
