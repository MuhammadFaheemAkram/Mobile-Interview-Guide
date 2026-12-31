---
title: Cost and Performance
summary: "A warehouse bill read line by line, where the waste hides, and the tools that cut both time and money: pruning, clustering, summary tables, materialised views, caches and hard limits."
level: advanced
tags: [cost, warehouse, clustering, materialized-views, performance]
checked: 2026-12-30
---

## Overview

The warehouse bill of a small shop, one month of 30 days. Finance asks why analytics costs more than the whole production system:

```text
line                 used      cost
DASHBOARDS, Medium   720 h     $11,664
LOADS, Medium         45 h     $   729
ANALYSTS, Small      160 h     $ 1,296
storage                6 TB    $   138
total                          $13,827
```

One number answers the question: 720 hours. That's every hour of the month. A dashboard refreshes every five minutes, and the cluster behind it stops only after ten quiet minutes. So it never stops. Its queries contain the current time, so the engine can't reuse an old answer either. Each refresh works for 20 seconds, which makes 48 hours of work a month and 672 hours of waiting.

The queries are fine. A bigger cluster or better SQL would change nothing here. The loads that everyone wanted to optimise are 5 percent of the bill.

In a warehouse, **speed and cost are mostly the same problem**, because you pay for time or for bytes, and a query that skips data saves both.

Interviewers like this topic for senior roles. "The bill doubled, what do you do?" shows quickly who measures first and who starts tuning.

## How it works under the hood

### First: what is the meter counting?

There are two kinds of meter, and they punish different mistakes.

- **Running time:** the cluster costs the same whether it works or waits. Waste is idle time, or a size that's too large.
- **Bytes read:** nothing costs while nobody asks. Waste is a query that reads data it doesn't need, or that runs too often.

These list prices are for December 2026, in us-east-1 or the US region, without discounts:

| What | Unit | List price |
| --- | --- | --- |
| Snowflake Enterprise, Medium | hour (5.4 credits x $3) | $16.20 |
| Snowflake Enterprise, Small | hour (2.7 credits x $3) | $8.10 |
| Snowflake storage | TB a month | $23 |
| BigQuery on demand | TiB read | $6.25 |

These are Snowflake's second-generation clusters, the default for new ones. Older ones use 4 and 2 credits an hour.

The minimum matters too. Snowflake bills at least 60 seconds each time a cluster starts. Ten seconds of work after a pause cost a minute, about $0.27 on that Medium. BigQuery counts at least 10 MB per table in a query.

Prices change every year. The method doesn't: hours or bytes, times the unit, compared with the work that was really done.

### The bill, repaired in three steps

The dashboard cluster runs 288 refreshes a day, each 20 seconds of work.

| Step | Hours a month | Cost |
| --- | --- | --- |
| As found: stops after 10 minutes | 720 | $11,664 |
| Stop after 60 seconds | 192 | $3,110 |
| And refresh hourly, 12 times on 22 working days | 5.9 | $95 |

The arithmetic for step two: 20 seconds of work plus 60 seconds of waiting, times 288, are 6.4 hours a day. For step three: 12 x 22 = 264 refreshes, each 80 seconds, are 5.9 hours.

Step two is one setting and saves $8,554. Step three needs a conversation: the data behind this dashboard is loaded once an hour, so refreshing every five minutes showed the same numbers twelve times.

> [!WARNING]
> A cluster that stops loses its local cache, so the next query reads from object storage again. For people who click through a report, one minute may feel slow. Five or ten minutes during working hours can be the better setting for them.

### Read less: columns, partitions, order

The three steps are always the same, whatever the product calls them:

1. **Name the columns.** A table with 60 columns and a query for 3 reads a small part.
2. **Filter on the partition or clustering column,** as a plain range.
3. **Store the rows in the order of that filter.**

How much does the order matter? The same 3 million order lines, stored in three orders, in blocks of 122,880 rows. The numbers say how many of 25 blocks each filter has to read:

| Stored in order of | December only | One customer |
| --- | --- | --- |
| Time | 2 | 25 |
| Customer | 25 | 1 |
| Nothing (shuffled) | 25 | 25 |

No order is good for both. The file size changed as well: 28 MB by time, 35 MB by customer, 61 MB shuffled.

In a warehouse you don't sort by hand. You name a **clustering key**, and the engine keeps similar rows together, more or less, in the background. That work costs too. In Snowflake reclustering uses credits, in BigQuery it's free. A table that changes all day in random places is reclustered all day.

Good candidates are large tables where most queries filter on the same one or two columns. Snowflake advises it for tables of several terabytes. In BigQuery it's free and pays off much earlier. For a table of 2 GB, a full scan is quick anyway.

### Compute once, read many times

If 200 people open the same report, the sum should be calculated once. There are three levels:

| Level | Who keeps it fresh | Weak point |
| --- | --- | --- |
| Result cache | The engine, for about a day | Only the same query on unchanged data |
| Materialised view | The engine, when the base table changes | Limited SQL, hidden maintenance cost |
| Summary table | Your own job | As old as the last run |

A **result cache** gives the old answer if the text is the same and the data hasn't changed. It costs nothing in BigQuery and starts no cluster in Snowflake. A `current_timestamp` in the query prevents it. In BigQuery the cache belongs to one user, unless you're on the Enterprise editions.

A **materialised view** is a stored query result that the engine updates. In Snowflake and BigQuery it stays correct for the reader: if new rows aren't in it yet, the engine adds them from the base table. Both can use it even when the query names the base table. There are limits. In Snowflake it covers a single table, without joins, and needs the Enterprise edition.

A **summary table** is the simple solution. A job builds revenue per day and country after each load, and dashboards read only that. It's visible, testable, and you know exactly when it costs money.

### Three kinds of waste that no query shows

- **Work nobody reads.** Tables that are rebuilt each hour and haven't been queried for months. Compare the query log with the list of jobs.
- **Copies.** Development databases, old backups, "table_final_2". Storage is cheap, and rebuilding them each night isn't.
- **History.** Long time travel on tables that are rewritten each night keeps every old version. A 1 TB table that's rebuilt daily with 90 days of history keeps about 90 TB of old versions.

> [!NOTE]
> **Coming from mobile or backend:** it's like the battery of a phone. The big animation is rarely the reason for an empty battery. The small timer that wakes the radio every five minutes is.

## In practice

### Find the idle time

Snowflake reports per hour how much each cluster used, and how much of it belonged to queries. The difference is waiting:

```sql
select
  warehouse_name,
  sum(credits_used_compute) as credits,
  sum(credits_used_compute)
    - sum(credits_attributed_compute_queries) as idle
from snowflake.account_usage.warehouse_metering_history
where start_time >= dateadd('day', -10, current_date())
  and end_time < current_date()
group by warehouse_name
order by idle desc;
```

This view is some hours behind, so it's for reviews and not for alarms. For the cluster from the overview, more than nine tenths would be idle.

### Find the expensive queries

On BigQuery the question is bytes. The job log has them:

```sql
select
  user_email,
  count(*) as runs,
  round(sum(total_bytes_billed) / pow(1024, 4), 2) as tib
from `region-us`.INFORMATION_SCHEMA.JOBS
where creation_time >= timestamp_sub(
    current_timestamp(), interval 7 day)
  and job_type = 'QUERY'
  and statement_type != 'SCRIPT'
group by user_email
order by tib desc
limit 10;
```

The line with `SCRIPT` matters: a script is logged as a whole and again for each statement in it, so its bytes would count twice.

Group by the query text or by a label as well. The most expensive query is often a cheap one that runs 9,000 times.

(Both statements follow the vendors' documentation of December 2026. They need a real account, so try them on yours before you rely on them.)

### One query, two versions, in money

The same dashboard on BigQuery, with 8,640 refreshes a month. The first version reads all columns of the whole table, 200 GiB:

```text
200 GiB / 1,024 x $6.25      = $1.22 a run
$1.22 x 8,640 runs           = about $10,547 a month
```

The second version names three columns and filters on the last day's partition, 2 GiB:

```text
2 GiB / 1,024 x $6.25        = $0.012 a run
x 8,640 runs                 = about $105 a month
```

And if the table changes only once an hour, identical queries in between can come from the cache and cost nothing. Then 720 runs are billed, about $9. For that, the dashboard must use one account and write the date as a fixed value, not as `current_date()`.

> [!TIP]
> `limit 10` doesn't make the first version cheap. On a table without clustering, the engine reads the columns in full and then shows ten rows. To look at a table, use the free preview.

### Write filters that can skip

This loses the pruning in many engines, because the column is inside a function:

```sql
where to_char(placed_at, 'YYYY-MM') = '2026-12'
```

This keeps it, and it also gets the last evening of the month right:

```sql
where placed_at >= '2026-12-01'
  and placed_at < '2027-01-01'
```

Some engines can turn simple functions such as `date_trunc` into a range, so check the plan instead of believing a rule. A second trap: in Snowflake, a filter whose value comes from a subquery doesn't prune, even if the subquery returns one constant. Read the value first and pass it as a parameter.

### Test how your materialised view handles deletes

The words are the same, the behaviour isn't. In ClickHouse, a normal materialised view is a trigger on **inserts**. It adds up new rows and never looks at the base table again:

```sql
create materialized view revenue_daily_mv
to revenue_daily as
select
  toDate(placed_at) as day,
  country,
  sum(quantity * unit_price_cents) as cents
from order_lines
group by day, country;
```

Two order lines arrive, 2,000 and 500 cents. Then the first one is deleted from `order_lines`:

```text
revenue_daily after the inserts   PT   2500
revenue_daily after the delete    PT   2500
```

The deleted order is still in the revenue. Also, 3 million lines that were in the table before the view was created aren't counted. For cancelled orders you need a design with a negative row, a rebuild of the affected days, or a view that is refreshed as a whole.

### Limits before the accident

```sql
alter warehouse dashboards set
  auto_suspend = 60
  statement_timeout_in_seconds = 300;

create resource monitor dashboards_limit with
  credit_quota = 300
  triggers
    on 80 percent do notify
    on 100 percent do suspend;

alter warehouse dashboards set
  resource_monitor = dashboards_limit;
```

```bash
bq query --use_legacy_sql=false --dry_run "$(cat report.sql)"
bq query --use_legacy_sql=false \
  --maximum_bytes_billed=20000000000 "$(cat report.sql)"
```

In Snowflake, only an account administrator can create the monitor. Its quota starts again each month, and `suspend` lets running queries finish. 300 credits are $900 in our example.

The dry run says how many bytes a query would read, for free. The maximum, here 20 GB or about 11 cents, refuses a query before it costs anything. BigQuery also has a limit per project and day, which is 200 TiB by default. That's $1,250 a day at the list price, so set your own.

> [!SENIOR]
> A limit that stops a cluster also stops the finance report. Decide in advance which groups may be cut off and which only raise an alarm. "Experiments stop at 100 percent, loads never stop, and somebody is called" is an answer that shows operation experience.

## Pitfalls and interview traps

> [!TRAP]
> **Tuning the slowest query first.** It runs once a month. The query that takes four seconds and runs 9,000 times is the bill. Sort by total cost: cost per run times runs.

> [!TRAP]
> **"A bigger cluster costs more."** Per hour, yes. If a job scales well, twice the size takes half the time for the same money, and it's done earlier. If it doesn't scale, because of one skewed join or because it waits for files, you pay double. Test both sizes once.

> [!TRAP]
> **Clustering every table.** The engine then keeps sorting tables that nobody filters. It pays off for large tables with selective queries and few changes. Look at the maintenance cost after a week.

> [!TRAP]
> **Saving on storage first.** In the bill above, storage is 1 percent. Deleting old tables feels productive and changes nothing. The exception is long history on tables that are rewritten every night.

> [!TRAP]
> **Assuming that a view called "materialised" is always right.** In some engines it follows every change, in others only inserts, in Postgres only when you refresh it. Test an update and a delete.

## Interview questions

### Q1. The warehouse bill doubled last month. What do you do?

I first find out where, before I touch any query. I split the bill by cluster or project, by day, and by compute against storage. The day when the line goes up usually points to a cause: a new dashboard, a changed schedule, a backfill, a larger cluster.

Then I ask what the meter counts. With running time, I compare hours that were paid with hours of real work. A cluster that's awake all night for a dashboard is a very common find. With bytes, I list the queries by bytes times number of runs.

I fix the largest cause with the smallest change, often a setting or a refresh interval, and check the next day's cost. After that I add what was missing: a budget with an alarm per team, labels so that each cost has an owner, and a limit for experiments. A doubling should be noticed after two days and not at the end of the month.

### Q2. How do you make a slow warehouse query faster?

I open the query profile and see where the time goes. If it waits in a queue, the query isn't the problem. If reading takes most of it, I check how much of the table was read. A good filter should skip most files. If it doesn't, the filter wraps the column in a function, or the table isn't ordered by it.

If a join takes most of the time, I look at row counts before and after. A join that multiplies rows is often a mistake in the logic. I filter and aggregate before joining, and I look for one very frequent key.

If the query is good and still heavy because it adds up two years each time, I store daily sums once and read those. A larger cluster comes last. It's the quickest fix, and it stays on the bill. I compare bytes read before and after, not only seconds, because caches make a second run look better.

### Q3. What is pruning, and what prevents it?

Pruning means that the engine leaves out files or blocks because their stored minimum and maximum show that no row can match. A filter on one day then reads a small part of a table of several years.

Four things prevent it. The rows aren't ordered by the filter column, so each block contains all values. The column is hidden in a function or converted to another type, and the engine can't derive a range. The value is only known while the query runs, for example from a subquery, in engines that prune earlier. Or the filter is on a different column from the one the table is organised by, such as the load date against the event date.

I check it in the profile: partitions scanned against partitions in total. If it's 100 percent for a filter on one day, I know what to repair.

### Q4. When do you use a materialised view, and when a summary table built by a job?

I use a materialised view when the query is simple, for example sums per day on one table, the base table gets new rows all the time, and readers need the current result. The engine keeps it up to date, and in some products it's used automatically for queries on the base table.

I use a table built by a job when there are joins and business rules, when I want to test the result before others see it, or when the data arrives once a night anyway. It's more work to schedule and much easier to understand.

Before I use a materialised view I read the limits of the engine: which SQL is allowed, what happens with updates and deletes, and what the background maintenance costs. In ClickHouse a normal materialised view sees only inserts, so deletions make it wrong. In Postgres it's a snapshot until I refresh it. The word alone promises little.

### Q5. How do you choose a clustering key?

From the query log. I count which columns the frequent, expensive queries filter on. Usually it's a date, sometimes plus a customer or region. I take one or two columns, seldom more.

Order and number of values matter. If a column has very few values, such as country, it can stand first and the date second. A column with a different value in each row, like an event id, is a bad start, because nobody filters by ranges of it and maintenance is expensive. Reducing it helps: the day and not the timestamp.

Then I check whether it's worth it at all. For a small table, a full scan is cheap. For a table with random updates all day, the engine keeps reordering. I compare bytes read for the top queries before and after, and I look at the cost of the maintenance after a week. Each table has one physical order, so queries by another column don't profit.

### Q6. What is wrong with this setup?

```text
cluster:       X-Large, stops after 30 minutes
used by:       loads, 40 dashboards, 12 analysts
dashboards:    refresh every 10 minutes, day and night
result cache:  never hit, each query has now() in it
```

The dashboards query every 10 minutes and the cluster needs 30 quiet minutes, so the largest machine runs all month. The size was probably chosen for the loads, and everybody pays for it.

All kinds of work share it. A heavy load slows the dashboards, and nobody can say who causes which cost.

`now()` in each query prevents reuse, so 40 dashboards calculate the same numbers again and again, also at three in the morning when nobody looks.

I'd separate loads, dashboards and analysts. The loads keep a large cluster that stops right after the work. The dashboards get a small one, refresh after each load in working hours, and use a fixed time such as the last load time in place of `now()`. Then I'd build one summary table for the sums that all of them share. I'd expect the largest saving from the idle time, and I'd measure after each step.

### Q7. Is it better to run a job on a small cluster for an hour or on a large one for fifteen minutes?

If the job scales perfectly, both cost the same with billing per second: four times the size for a quarter of the time. Then I take the large one. The data is ready earlier, and a failed run can be repeated before the morning.

Many jobs don't scale like that. If one step runs on a single worker, because of skew or a final sort, the extra machines wait and I pay for them. Small jobs have the opposite problem: with a minimum of one minute per start, a job of ten seconds costs a minute at the large size.

So I test two sizes with a real run and compare time and money. On a graph of both there's usually a point where the time stops falling. I also look at spilling: if the small cluster writes intermediate data to remote storage because its memory is full, the larger one can be faster **and** cheaper.

### Q8. How do caches in a warehouse work, and can you rely on them?

There are mainly two. The result cache returns a finished answer if the same query runs again, the data hasn't changed and the rights fit, usually for about 24 hours. The data cache keeps files on the local disks of the cluster, so that later queries read less from object storage. It disappears when the cluster stops.

They're good for dashboards that many people open. I can help by keeping the query text identical, avoiding functions such as the current time, and loading in batches, because each load makes old results invalid.

I don't rely on them for a promise. After each load the first user waits. If a report must be fast, I prepare the numbers in a small table. And when I compare two versions of a query, I switch the result cache off, or I'm measuring the cache. In Snowflake that's a session parameter, in BigQuery an option of the query.

### Q9. How do you give 50 analysts freedom without getting a surprise on the bill?

I give them good defaults and visible costs. They get their own compute with a budget, a maximum run time, and on a byte-based engine a maximum per query. Tables have clear names and require a filter on the date where the engine supports that. Popular questions have prepared tables, so nobody needs to scan raw events.

Each query has a label or a role that shows the team. Every week the teams see their spending and their three most expensive queries, with a hint for each. I start with this visibility, because people often react to their own numbers sooner than to a policy.

Hard stops are for accidents and not for daily use. If analysts reach a limit each week, the limit or the tables are wrong. I'd rather have one curious analyst run an expensive query that finds something than fifty who are afraid to ask.

### Q10. When is a flat capacity price better than paying per query?

When the use is steady and predictable. I take the last three months, calculate what the same work would cost as bytes and as capacity, and look at the shape of the day. A load that runs around the clock fits capacity. A few questions a day fit pay-per-query.

The danger of capacity is buying for the peak. If nine o'clock needs 400 units and the rest of the day 50, I'd commit to the 50 that are always used and let the rest scale on demand.

The danger of pay-per-query is that one mistake has no upper limit, so I set maximum bytes per query and per day.

I'd also look at the length of a commitment. Discounts for one or three years are attractive, but first I'd remove the waste. Otherwise we sign a contract for our worst habits. And I'd leave some room, since a planned migration or a new product changes the use.

### Q11. Management wants 40 percent off the data platform cost in one quarter. What is your plan?

Week one: measure. Cost per team, per cluster and per job, and next to it who uses the result. I'd expect that a small number of lines makes most of the total.

Then I go from cheap to expensive changes. Settings first: suspend times, refresh intervals, sizes, history on tables that are rebuilt daily. Next, switch off what nobody reads: unused jobs, forgotten copies. I announce it, stop it for two weeks, and delete it only after that. Then the ten most expensive queries and models: incremental loads in place of full rebuilds, partition filters, shared summary tables. Contract talks come at the end, when we know our real use.

I'd show progress every week with real numbers, and I'd say what I won't cut: tests, backups, the freshness that customers see. If after all this 30 percent is what's possible without harm, I'd say so with the list of what the other 10 would cost us.

> [!SENIOR]
> Add how you keep it: a budget per team, a cost check in the review of new models, and one person who looks at the bill every Monday for ten minutes. Without that, the saving is gone after two quarters.

### Q12. How would you estimate the cost of a new dashboard before building it?

I need four numbers: how much one query reads or how long it runs, how many queries a page has, how often it refreshes, and how many people open it without a shared cache.

For example, a page with 8 charts on a byte-priced engine, each reading 5 GiB, is 40 GiB per view, or about 24 cents at $6.25 per TiB. 60 people open it 10 times a day on 22 days: 13,200 views, about $3,200 a month. If each chart reads 100 MB from a summary table, the same page costs about $65.

I take the bytes from a dry run and not from a guess. On an engine priced by time, I ask instead how many additional hours the cluster stays awake.

Then I put the number next to the use. If the dashboard helps to plan staff for 40 shops, $3,200 may be fine. But when half a day of work brings it down to $65, I'd do that first.

## Problem solving

### Problem 1: Find the money

A clinic group runs analytics on an engine that bills by time, at $4 an hour for a Small and $8 for a Medium (invented prices). One month:

| Cluster | Size | Hours billed | Hours of work |
| --- | --- | --- | --- |
| loads | Medium | 60 | 52 |
| reports | Small | 700 | 30 |
| science | Medium | 90 | 80 |
| test | Small | 310 | 6 |

Calculate the cost and the waste per cluster. What do you change first, and what do you leave alone?

#### Solution

| Cluster | Cost | Waste |
| --- | --- | --- |
| loads | $480 | 8 h = $64 |
| reports | $2,800 | 670 h = $2,680 |
| science | $720 | 10 h = $80 |
| test | $1,240 | 304 h = $1,216 |
| total | $5,240 | $4,040 |

77 percent of the bill is waiting.

**First: reports.** It's awake nearly all month for one hour of work a day. Look at its suspend time and at who queries at night. Probably a dashboard or a monitoring check asks every few minutes. Shorter suspend time, refresh after the load, and no refresh at night.

**Second: test.** 6 hours of work in 310. A person starts it and it stays on, or an automatic test runs each half hour. Suspend after a minute, and run the scheduled tests together once a day.

**Leave alone:** loads and science. Together they waste $144. Tuning their queries by a third would save about $350 with days of work, and that comes after the settings.

Say also what you don't know: work hours are an average. If the reports are 30 people for a minute each at nine o'clock, check that a quickly stopped cluster doesn't make all of them wait.

### Problem 2: Which layout for this table?

A table `trips` with 5 TB belongs to a scooter company. The log of last month shows:

| Query pattern | Runs | Read per run |
| --- | --- | --- |
| Filter on `started_at`, last 7 days | 9,000 | 5 TB |
| Filter on `scooter_id` | 400 | 5 TB |
| Sum per city and month, all time | 2,000 | 5 TB |

Nothing is partitioned. Two years of data, about equal per day. Suggest changes and estimate the bytes read after them.

#### Solution

**Partition by day of `started_at`.** 5 TB / 730 days = about 7 GB a day. Seven days are 48 GB in place of 5 TB, 99 percent less for the most frequent pattern. In BigQuery the documentation suggests clustering in place of partitions if they'd hold less than about 10 GB, so there months or clustering by date are worth a test.

**Cluster by `scooter_id` inside the partitions.** A query for one scooter still touches each partition, but only a small part of each. With a date range from the user, it becomes tiny. I'd ask whether support needs all time.

**A summary table for the third pattern:** one row per city and month. With 50 cities and 24 months, that's 1,200 rows. The job rebuilds the current month after each load. 2,000 full scans become 2,000 reads of a few kilobytes.

Before: 11,400 runs x 5 TB = 57,000 TB in the month. After: 9,000 x 48 GB = 432 TB for the first pattern, almost nothing for the third. The second has 400 x 5 TB = 2,000 TB before clustering, so it's the largest until the clustering works: measure it. After that the first pattern dominates again, and the next step is to ask whether 9,000 runs need all columns.

## Recap

- Ask first what the meter counts: running time or bytes. The kinds of waste are different.
- Idle clusters are the classic waste. Compare paid hours with hours of work.
- Sort by total cost, which is cost per run times number of runs.
- Queries get cheaper when they read less: named columns, plain ranges, rows stored in the order of the filter.
- One table has one order. Choose it from the query log.
- Compute shared sums once: cache, materialised view or summary table. Test how the view handles updates and deletes.
- A bigger cluster can cost the same if the work scales, and double if it doesn't.
- Set limits before the accident, and decide which work must never be stopped.
- Change settings before queries, and queries before contracts.
