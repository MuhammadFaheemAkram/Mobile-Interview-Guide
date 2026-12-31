---
title: Warehouse Engines
summary: "How Snowflake, BigQuery, Redshift, Databricks and ClickHouse store data, scale and bill, what they have in common, and how to choose one without a feature list."
level: core
tags: [snowflake, bigquery, redshift, databricks, clickhouse]
checked: 2026-12-30
---

## Overview

A payments table moves from Postgres to ClickHouse, a fast column store. The developer keeps the primary key. A load job is retried after a timeout, so payment 501 arrives a second time:

```sql
create table payments (
  id UInt64,
  order_id UInt64,
  amount_cents UInt32
) engine = MergeTree primary key id;

insert into payments values (501, 101, 15900);
insert into payments values (501, 101, 15900);

select count(), sum(amount_cents) from payments;
```

```text
2    31800
```

Two rows, double the money, no error. In ClickHouse a primary key says how rows are **sorted**. It doesn't say that they're unique. Snowflake, BigQuery, Redshift and Databricks let you declare a primary key too, and on their normal tables none of them checks it.

A **data warehouse** is a database built for analysis: columnar, spread over many machines, loaded in batches from other systems. The words look like Postgres, and the promises are different. That's what this page is about.

Interviewers rarely want product knowledge in depth. They ask: how is storage separated from compute, what happens when twenty analysts arrive at nine, what do you pay for, and how would you choose?

## How it works under the hood

### One picture for nearly all of them

In classic Postgres, one server owns the disk and the CPUs. A modern cloud warehouse splits them:

```mermaid
flowchart TB
  M["Service layer: SQL planner, table metadata, rights"]
  M --> A["Compute for dashboards"]
  M --> B["Compute for loads"]
  A --> S["Object storage: column files, statistics"]
  B --> S
```

- **Storage** holds the tables as files that never change. An update writes new files.
- **Compute** is a group of machines that you start, resize and stop. It keeps no data of its own except a cache.
- **The service layer** knows which files belong to which table, plans queries and checks who may see what.

This gives three things that one server can't. You can stop the compute at night and keep the data. You can double it for an hour. And two groups can read the same table without disturbing each other.

The price is distance. The first query after a start reads from object storage, which is slow compared with a local disk. That's why each engine has caches, and why it tries hard to skip files.

### A query on many machines

One machine plans, many work. For revenue per country:

1. The planner looks at the statistics and drops files that can't match.
2. Workers each read some of the files and add up **their part** per country.
3. The partial sums are sent so that each country lands on one worker. This move is called a **shuffle**.
4. The final sums go to one place and back to you.

Step 2 makes it cheap: each worker sends four numbers, not a million rows. A join of two large tables has no such trick. Both must be moved by the join key, and if half of the rows have the same key, one worker gets half of the work. That is **skew**, and more machines don't fix it.

### The five you'll be asked about

| Engine | How a table is stored | What you size |
| --- | --- | --- |
| Snowflake | Micro-partitions of 50 to 500 MB before compression | A virtual warehouse, XS and up |
| BigQuery | Google's own column files, with partitions and clusters | Nothing, or a number of slots |
| Redshift | Column blocks of 1 MB | Nodes, or RPUs in the serverless form |
| Databricks SQL | Parquet files with a Delta or Iceberg log, often in your own bucket | An SQL warehouse, 2X-Small and up |
| ClickHouse | Sorted parts that are merged in the background | Servers, or replicas in its cloud |

Some words in that table need a translation. A Snowflake **virtual warehouse** is a compute cluster, not a place where data lives. A BigQuery **slot** is a share of CPU and memory. An **RPU** is Redshift's unit of serverless capacity, with 16 GB of memory.

What each does differently, in two lines:

- **Snowflake:** independent clusters of a fixed size over shared storage. A bigger size makes heavy queries faster, more clusters of the same size serve more people. Since June 2026 there is also an adaptive kind without a size.
- **BigQuery:** no cluster to see at all. You send SQL, Google assigns slots, and you pay for bytes read or for slots.
- **Redshift:** began as a cluster with data on its nodes. Today's node types and the serverless form keep data in managed storage apart from the compute.
- **Databricks:** began with Spark on files. The tables are open files that other engines can read, and SQL is one of several ways in, next to Python and machine learning.
- **ClickHouse:** made for very fast scans over sorted data and for rapid ingestion. Good behind a product feature that shows statistics to users, if you design the sort key well.

Microsoft Fabric and MotherDuck (DuckDB as a service) are two more names that you may meet.

### Three ways to pay

| You pay for | Who | What makes it expensive |
| --- | --- | --- |
| Time that compute is on | Snowflake, Redshift, Databricks, ClickHouse Cloud | Machines that wait for work |
| Bytes read | BigQuery on demand | Queries that read too much |
| Reserved capacity | BigQuery slots, committed plans | Paying for the peak all day |

This isn't a detail for finance. It decides what a careless person can break. With pay-per-time, a dashboard that refreshes every five minutes keeps a cluster awake all month, if the cluster stops only after ten idle minutes (Snowflake's default). With pay-per-byte, one `select *` over a big table costs money in seconds, and a sleeping dashboard costs nothing.

Prices and a bill read line by line are in the topic about cost and performance.

### Many people at once

At nine o'clock twenty analysts open their dashboards. What happens depends on the model:

- **A fixed cluster** runs some queries and puts the rest in a queue. You add a second cluster of the same size (scale **out**). A bigger size (scale **up**) helps when single queries are heavy.
- **BigQuery** shares the available slots between the queries, so everyone gets slower. Separate reservations keep loads and dashboards apart.
- **ClickHouse** by default starts all of them. When memory runs out, or a limit that you set is reached, queries fail with an error.

The usual design gives each kind of work its own compute: loads, dashboards, analysts, data science. A bad query then hurts only its own group, and the bill shows who used what.

> [!SENIOR]
> "Scale up for heavy queries, scale out for many queries" is the short form. The strong addition is a third choice: look at the queue first. If twenty dashboards start at nine because all have the same schedule, spread the schedule and pay nothing.

### Keys are hints, and hints can lie

Why declare a key that nobody checks? Because the optimiser **believes** it. BigQuery, for example, can leave out a join when a declared key says that the join can't change the result. If the key isn't really unique, the answer is wrong, and it's wrong only for some queries.

So uniqueness becomes your job, in two places:

- **At the load:** write in a way that can be repeated. Remove duplicates in the new batch, and skip or replace rows that exist already.
- **After the load:** a test that counts duplicate keys and stops the pipeline when it finds one.

ClickHouse has a table engine that removes duplicates by the sort key, `ReplacingMergeTree`. It does so when it merges parts, at some later moment. The same two inserts into such a table gave this:

```text
query                    rows   sum
plain select             2      31800
select ... final         1      15900
after the parts merged   1      15900
```

`final` removes duplicates while reading, which makes the query do more work. Without it, a report can be wrong at ten and right at eleven. On replicated tables, ClickHouse also recognises an identical insert that comes again soon. A retry that cuts the batch differently still gets through.

## In practice

### Load a batch twice without harm

This works in the same form in several engines. It ran on DuckDB. The new rows wait in `staging`, where payment 502 is present twice, and 501 is in the target already:

```sql
insert into payments
select
  id,
  order_id,
  amount_cents
from staging s
where not exists (
  select 1
  from payments p
  where p.id = s.id
)
qualify row_number() over (
  partition by id
  order by loaded_at desc
) = 1;
```

```text
id  | order_id | amount_cents
----+----------+-------------
501 | 101      | 15900
502 | 102      | 24900
```

`qualify` filters on a window function, as `having` filters on a group. Snowflake, BigQuery, Redshift, Databricks and ClickHouse have it. Postgres doesn't, there you need a subquery.

Two loads that run at the same moment can still both see "not there yet" and both insert. So let one job at a time write to a table. `merge` alone is no guarantee: in BigQuery, two merges that only insert don't count as a conflict. Then check:

```sql
select
  id,
  count(*) as copies
from payments
group by id
having count(*) > 1;
```

The query must return no rows.

### See the sort key at work

The 3 million order lines from the page about rows and columns, in ClickHouse 26.12, sorted by country and time:

```sql
create table order_lines (
  order_id UInt64,
  placed_at DateTime64(3, 'UTC'),
  country LowCardinality(String),
  customer_id UInt64,
  quantity UInt32
  -- six more columns
) engine = MergeTree
order by (country, placed_at);
```

ClickHouse keeps one index entry per **granule**, a block of 8,192 rows. `explain indexes = 1` says how many of 367 granules a filter needs:

```text
filter                                    granules
country = 'PT' and placed_at in December  3
placed_at in December                     19
customer_id = 4711                        367
```

The first filter uses both parts of the sort key. The second skips the first part and still gains, because there are only four countries. The third gains nothing: customers are spread everywhere.

Every engine here has the same idea under another name: clustering keys in Snowflake, partitions and clusters in BigQuery, sort keys in Redshift, liquid clustering in Databricks. If you understand this table, you can tune all five.

> [!WARNING]
> ClickHouse wants inserts of at least a thousand rows, better ten thousand or more. Each insert writes a new part. Ten inserts of one row made ten parts in the test. At thousands per minute, merging can't keep up, and inserts are slowed down and then refused. Collect rows first, or switch on asynchronous inserts.

### Moving SQL from Postgres

Most of your SQL works. These differences cost people a day:

| Topic | Postgres | Elsewhere |
| --- | --- | --- |
| `7 / 2` | 3 | 3 in Redshift, 3.5 in the other four |
| Upper case in names | Folded to lower case | Snowflake folds to upper case |
| Adding a day | `d + interval '1 day'` | `dateadd` or `date_add` in several |
| JSON | `jsonb` with `->>` | Own types: `VARIANT`, `JSON`, `SUPER` |
| Transactions | Many tables, default | Limits differ, read the page first |

Tools can translate the syntax between dialects. They can't see that a sum lost its cents, so compare results on real data.

### How to choose

Five questions, in this order:

1. **Where is the data now?** Moving terabytes between clouds costs money and time each month. A company on Google Cloud has a reason to start with BigQuery, one on AWS with Redshift or a neutral product there.
2. **Who will use it?** SQL analysts, or also Python and machine learning teams on the same files?
3. **What shape has the work?** A few heavy hours a night, steady dashboards, or a product feature with thousands of small queries a second?
4. **Who will run it?** A team of two shouldn't operate a cluster by themselves.
5. **How would we leave?** Open table formats in your own bucket make that easier than a closed format.

Then test two candidates for two weeks with **your ten most important queries and one real load**, and compare the time, the bill and how it felt to work with. A published benchmark tests somebody else's queries, often tuned by the seller.

> [!NOTE]
> **Coming from mobile or backend:** a warehouse connection isn't a connection for request handlers. Queries take from half a second to minutes, and a sleeping cluster needs to wake up. If the app shows such numbers, a job writes them to Postgres or a cache, and the API reads them there.

## Pitfalls and interview traps

> [!TRAP]
> **Trusting a declared primary key.** In Snowflake, BigQuery, Redshift and Databricks it's information for the optimiser, and in ClickHouse it's a sort order. A retried load doubles rows without an error. Load with `merge` or a check, one job at a time, and test for duplicates.

> [!TRAP]
> **"Snowflake warehouse" as the place where data is.** It's compute. Dropping it deletes no table. People who mix this up also expect that a bigger warehouse stores more.

> [!TRAP]
> **Scaling up because of a queue.** Twenty light queries that wait for each other need a second cluster or another schedule. A machine twice as large costs twice as much per hour, and light queries hardly get faster.

> [!TRAP]
> **Row-by-row writes from an application.** Warehouses want batches. Single inserts create thousands of tiny files or parts, and each update rewrites far more than one row. Put a queue or a landing table in front.

> [!TRAP]
> **Choosing by a public benchmark.** The seller picked the queries, the size and the settings. Your join on a skewed customer id isn't in it. Run your own ten queries.

## Interview questions

### Q1. What is a data warehouse, and how is it different from the application's database?

It's a database for questions over a lot of data, usually from several systems: the shop, the payment provider, the app's events. It stores columns instead of rows, spreads a query over many machines, and is loaded in batches.

The application's database is made for many small transactions that must be right at once. It enforces keys and locks single rows. A warehouse typically gives up some of that: primary keys aren't checked in the big cloud products, and single-row changes are expensive.

I use both. The app writes to Postgres. A pipeline copies the data to the warehouse, and analysts work there without slowing down customers. The cost is a second system, a pipeline to watch and data that is minutes or hours old. For a small company I'd start with reports on a read replica.

### Q2. What does separation of storage and compute mean, and what does it give you?

The tables lie as files in object storage. The machines that run queries are separate, keep only a cache, and can be started, resized or stopped without touching the data.

So I pay for compute when I use it. I can give the nightly load a large cluster for one hour. And I can run dashboards and data science on different clusters over the same tables, so that they don't compete.

The disadvantage is latency. Object storage is slower than a local disk, so the first query after a start is slow until the cache is warm. If I stop clusters after one minute, I save money and lose the cache each time. That is a setting I'd choose per workload: short for loads, somewhat longer for dashboards in working hours.

### Q3. Compare how Snowflake and BigQuery charge for compute, and what that means for your team.

Snowflake charges for the time a virtual warehouse is running, per second, with at least 60 seconds at each start. It doesn't matter how many queries run in that time. So waste is idle time, and the controls are auto-suspend, size, and separate warehouses per team.

BigQuery on demand charges for the bytes a query reads. Nothing runs when nobody asks. Waste is a query that reads too much, so the controls are partitions, naming columns, and a maximum of bytes per query. BigQuery can also be paid by slots, which is capacity over time and closer to the Snowflake model.

For a team, the habits differ. On Snowflake I look at the hours of each warehouse. On BigQuery I look at the ten queries with the most bytes. With steady heavy use, capacity is usually cheaper than bytes. With rare use, bytes win.

### Q4. A load job was retried and revenue doubled, although the table has a primary key. Why?

Because most cloud warehouses don't enforce primary keys. On normal tables in Snowflake, BigQuery, Redshift and Databricks, the declaration is information for the optimiser. In ClickHouse it defines the sort order. The second insert is accepted without an error.

The repair has three steps. First remove the duplicates, keeping one row per key. Then make the load repeatable: replace the whole day, or use `merge` with the key, after removing duplicates inside the batch. Then add a test after each load that counts keys with more than one row, and stop the pipeline before the dashboards refresh.

I'd also check which reports went out meanwhile and tell the readers. And I'd be careful with declared keys: if the optimiser trusts a key that isn't unique, it may drop a join and return wrong results.

### Q5. Users say the warehouse is slow every morning at nine. How do you approach it?

I look at the query history and split the time of the slow queries: waiting in a queue, starting the cluster, reading, computing. The fix depends on which part is large.

If they wait in a queue, too many start at once. I'd spread the schedules of the dashboards first, which is free. Then I'd let the cluster scale out in that hour. If the cluster sleeps and must start, a warm-up shortly before nine is enough. If the reading is large, a dashboard scans a table without using its partitions, or it should read a prepared summary table. If one join does all the work on one machine, it's skew.

I'd make the cluster bigger only when single queries are heavy and already well written. It's the easiest step and the one that stays on the bill for ever.

### Q6. When would you pick ClickHouse over Snowflake or BigQuery?

When the product itself shows analytics to its users, with many short queries over events and an answer expected in well under a second. For example a page where shop owners see views of the last hour. ClickHouse is built for fast ingestion and scans over sorted data, and I can put it behind an API.

I pay with design work. The sort key must fit the queries, duplicates are my problem, updates are possible but not its strength, and joins of several large tables need care. If I run it myself, I also need people for upgrades, backups and replication.

For a company-wide warehouse with analysts, many joins and fine access rules, I'd rather use Snowflake, BigQuery or Databricks. Some companies have both: the warehouse for the business, ClickHouse for the feature. I'd only accept two systems if one can't meet a measured need.

### Q7. What is wrong with this ClickHouse table for app events?

```sql
create table events (
  event_id UUID,
  customer_id UInt64,
  name String,
  occurred_at DateTime
) engine = MergeTree
order by event_id;
```

The typical questions are "events of the last week by name" and "one customer's events this month".

The table is sorted by a random id. Nobody filters by it, and because it's random, each block contains events from all days and all customers. So every query reads all blocks. Random values next to each other also compress badly. The author probably wanted uniqueness, and in ClickHouse the sort key doesn't give that.

I'd sort by what queries filter on, few values first: `order by (name, occurred_at)` for the first question. The second one could get a projection or a second table sorted by customer, if it's frequent. If the engine should remove duplicates, I'd put the id at the end of the key and use a replacing engine, knowing that this happens later, during merges. I'd also use a compact type for `name`, since it has few values.

### Q8. What is a shuffle, and why do people try to avoid it?

It's the step where workers exchange rows, so that all rows with the same key end up on the same machine. A join of two large tables needs it, and a `group by` needs a small one.

It costs network traffic, memory, and sometimes temporary files on disk, and all workers have to wait for the slowest. If one key is much more frequent, for example "unknown customer", one worker gets most rows.

I can reduce it. Filter and drop columns before the join. Aggregate before the join, if the question allows. Let the engine send a small table to all workers, which it normally does by itself when the statistics are right. In Redshift, two tables that are always joined can be stored by the same distribution key. In BigQuery, order lines can live as a nested list inside the order. I'd check the query profile first, since the planner often does this already.

### Q9. How would you run a fair comparison between two warehouses?

I'd take our own work: the ten queries that matter most, by frequency and by pain, one full nightly load, and a test with many users at once. I'd use a copy of real data, or masked data of the same size and with the same skew. Uniform test data hides exactly the problems we'd have.

Both sides get equal effort. If I tune sort keys on one, I tune them on the other. I run each query several times and note cold and warm results. Then I convert everything into money per month at our volume, storage and data transfer included.

Half of the decision isn't speed. How do we manage access? Does it work with our tools? How long did a new colleague need for the first report? And what would leaving cost? I'd write that down with the numbers, so that in two years somebody understands why we chose it.

### Q10. Your warehouse is closed technology, and management is afraid of lock-in. What do you say?

I separate three kinds of lock-in. The data: can we get it out, how fast, and what does the transfer cost? The SQL and pipelines: how much uses functions that only this product has? And the people: what does the team know?

For the data, open table formats such as Iceberg in our own bucket help, because several engines can read them. For the code, I'd keep transformations in a tool with standard SQL and put special functions in few places. The third part costs the most and appears in no contract.

I wouldn't avoid every special feature. If it saves the team months, it can be worth being tied to it. I'd ask what a move would cost us today, write the number down, and look at it once a year. Full independence has a price as well, and we'd pay it every day.

### Q11. How do you isolate teams from each other in one warehouse?

By compute first. Each kind of work gets its own cluster or its own share of slots: loads, dashboards, analysts, experiments. Then an analyst's bad join can't delay the finance report, and the bill shows who caused what.

Then limits: a maximum run time, a maximum number of bytes or a budget per group with a warning before the stop. And rights by role: raw data for the platform team, checked tables for everyone.

Too much isolation is wasteful. Ten small clusters that each run at five percent cost more than two shared ones. So I start with three groups, loads, dashboards and people, and split further only when the history shows a real conflict. New options that assign compute per query change the arithmetic, but separate budgets and limits are still needed.

> [!SENIOR]
> Interviewers like to hear who owns the limits. "Each team sees its spending every week and may raise its own limit up to a point. Above it, they talk to us." A limit that only the platform team can change turns into a queue of tickets.

### Q12. A startup with 50 GB of data asks you which warehouse to buy. What do you answer?

Maybe none yet. 50 GB fits on one ordinary machine. Reports on a Postgres replica with a few summary tables, or DuckDB over Parquet files, would answer most questions for very little money.

Then I'd ask what hurts. If they must join the shop, the payment provider and the ad platform, and three people want to explore the data in a browser, a small managed warehouse is reasonable. With pay-per-use, 50 GB costs little, and nobody has to run a server. In that case I'd take the one in their cloud, because the people and the rights are already there.

I'd put more thought into what stays when the product changes: clean table names, a tested transformation project, one written definition of revenue. With these, moving to another engine later is a project of weeks. Without them, no product will help.

## Problem solving

### Problem 1: Translate the complaint

Four complaints about a cloud warehouse. For each, say what you'd look at first and what the likely fix is.

1. "The first dashboard in the morning takes a minute. The second one is fast."
2. "The bill doubled, and nobody changed a query."
3. "One query hangs at 99 percent."
4. "A query on one day of data reads the whole table."

#### Solution

1. **Start and cold cache.** The cluster was asleep and the cache empty. Look at the start time in the query profile. Fix: a warm-up query before working hours, or a longer auto-suspend during them. It's a trade between seconds and money.
2. **More runs or more data, not other queries.** Look at the hours per cluster, then at the number of runs per dashboard. A new refresh interval is a common reason. With pay-per-byte, check whether a table has grown and is read without a partition filter.
3. **Skew.** One worker has most of the rows, often because of one frequent key such as null or "guest". Count rows per join key. Fix: filter such rows out before the join, or treat them separately.
4. **Pruning doesn't work.** Either the table isn't partitioned or sorted by that date, or the filter wraps the column in a function that the engine can't turn into a range. Write the filter as a range: from the start of the day to before the start of the next.

### Problem 2: Sketch the compute for a company

A chain of garden centres has: a nightly load from 1:00 to 2:30, 15 dashboards opened between 7:00 and 9:00 on weekdays, 6 analysts during the day, and a monthly closing report that takes 3 hours on a small cluster. Sketch the compute groups for an engine that bills by running time.

#### Solution

| Group | Size | Runs |
| --- | --- | --- |
| Loads | Medium | 1:00 to 2:30, stops after a minute |
| Dashboards | Small, may add a second cluster | 6:45 to 9:15, then on demand |
| Analysts | Small | On demand, stops after five minutes |
| Closing | Large | Once a month |

Reasons to say aloud:

- **The load** has one job, so its cache is worth nothing afterwards. Suspend at once.
- **The dashboards** are many light queries: allow a second cluster instead of a bigger one. Start shortly before seven, so that the first visitor doesn't wait.
- **Analysts** pause between queries. Five minutes keep the cache warm. Set a maximum run time, so that a forgotten query stops.
- **The closing report** on a cluster four times as large may take about 45 minutes for the same money, if it scales well. Test this once. If most of the time is one skewed join, it won't.

Then ask the free question: do all 15 dashboards need live queries? After the nightly load nothing changes, so a result computed at 2:30 is as good as one computed at 7:00.

## Recap

- A cloud warehouse separates storage (files), compute (clusters you start and stop) and a service layer (metadata, planning, rights).
- Primary keys aren't enforced on normal tables in the big cloud warehouses. In ClickHouse the key is a sort order. Test uniqueness yourself.
- Billing is by running time, by bytes read, or by reserved capacity. Each one has its own kind of waste.
- Scale up for heavy queries, scale out for many queries, and look at the schedule before both.
- Micro-partitions, blocks, granules: names differ, the principle is the same. Data sorted by your filter is skipped, the rest is read.
- Load in batches, in a way that can run twice.
- When you move SQL, check division, name case, dates and JSON, and compare sums.
- Choose by where the data is, who uses it and who runs it, then test with your own ten queries.
