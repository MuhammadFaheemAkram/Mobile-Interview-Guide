---
title: Rows, Columns and Analytics
summary: "Why a report that is slow in Postgres can be thirty times faster in a column store with the same rows: what is read, how columns compress, what vectorised execution does, and what you give up."
level: core
tags: [olap, columnar, duckdb, compression, analytics]
checked: 2026-12-30
---

## Overview

A sales report by country takes too long. It counts shipped order lines, so a colleague adds an index on `status` and deploys it. The report is as slow as before, and the plan shows why:

```text
->  Parallel Seq Scan on order_lines
      (actual rows=900086.33 loops=3)
      Filter: (status = 'shipped'::text)
      Rows Removed by Filter: 99914
      Buffers: shared hit=256 read=45912
```

Postgres ignored the index, and it was right. Nine of ten rows are shipped, so it needs nearly every page anyway: 46,168 pages, 361 MB. The report uses four columns out of eleven. The other seven came along because they sit in the same rows.

That is the difference between the two kinds of database work:

- **OLTP** (online transaction processing) is what an app does: find one order, change it, save it safely, thousands of times a second.
- **OLAP** (online analytical processing) is what a report does: read a few columns of very many rows and add them up.

A **row store** such as Postgres keeps each row together. A **column store** keeps each column together. Data warehouses are column stores, and so is DuckDB, which runs inside your own process.

Interviewers ask for the difference first. Then they ask why columns are faster, in numbers, and what gets worse. The last question separates people who have read about it from people who have run it.

## How it works under the hood

### The same three rows, stored twice

Take three order lines with four columns:

```text
order_id | country | quantity | price
---------+---------+----------+------
101      | PT      | 1        | 12900
101      | PT      | 2        | 1500
102      | DE      | 1        | 24900
```

On disk, a row store and a column store put the same values in a different order:

```text
rows:     101 PT 1 12900 | 101 PT 2 1500 | 102 DE 1 24900

columns:  101 101 102
          PT PT DE
          1 2 1
          12900 1500 24900
```

"Show me order 101" is one short read in the first form and four reads in the second. "Add up all quantities" is one short read in the second form, and a walk through everything in the first.

A disk or an object store doesn't hand over single values. Postgres reads pages of 8 kB. If a row has 126 bytes and you need 10 of them, the page still brings all 126.

### Saving one: read fewer columns

The test: a wide table of 3 million order lines with eleven columns, and the same question for Postgres 18 and DuckDB 2.0. The machine is a small container, so compare the ratios, not the times.

```sql
select
  country,
  count(*) as lines,
  sum(quantity * unit_price_cents) / 100 as euros
from order_lines
where status = 'shipped'
group by country
order by euros desc;
```

| | Postgres | DuckDB |
| --- | --- | --- |
| Table on disk | 361 MB | 57 MB |
| Read for this query | 361 MB | about 12 MB |
| Time, one CPU core | more than 30x | 1x |
| Time, default settings | about 20x | 1x |

In its default setting Postgres used three processes and DuckDB four threads.

Two effects explain the 12 MB. Four columns instead of eleven, and each of them is compressed. The rest of the gap is CPU work, which comes in a moment.

> [!NOTE]
> The rows are generated, so they repeat more regularly than real data. Your ratios will differ. Measure with a copy of your own table before you promise a number to anybody.

### Saving two: similar values compress well

A column holds values of one type that look alike. That allows encodings which are far better than general compression, and which are cheap to undo:

- **Dictionary:** store each different text once, and small numbers in its place.
- **Run length:** store "DE, five times" instead of five values.
- **Delta:** store the difference to the value before. Times that grow slowly become small numbers.
- **Bit packing:** if the largest number is 3, two bits per value are enough.

All of them fit in a few lines, which is worth doing once:

```python
def dictionary(values):
    words = sorted(set(values))
    code = {w: i for i, w in enumerate(words)}
    return words, [code[v] for v in values]

def run_length(values):
    runs = []
    for v in values:
        if runs and runs[-1][0] == v:
            runs[-1][1] += 1
        else:
            runs.append([v, 1])
    return runs

country = ["DE", "DE", "FR", "DE", "FR", "DE", "PT", "DE"]
print(dictionary(country))
print(run_length(country))
print(run_length(sorted(country)))
```

```text
(['DE', 'FR', 'PT'], [0, 0, 1, 0, 1, 0, 2, 0])
[['DE', 2], ['FR', 1], ['DE', 1], ['FR', 1], ...]
[['DE', 5], ['FR', 2], ['PT', 1]]
```

The last line is the important one: **order decides how well data compresses**. In the 3 million lines, written as Parquet files, the country column takes 619 KB when the lines are in time order. Sorted by country, it takes 8 KB.

It isn't free. In the same test the product column grew from about 580 KB to 3.2 MB, because sorting by country broke up its own pattern. The whole file even grew, from 44 to 49 MB. You choose one order, and it should serve your most frequent filter.

### Saving three: skip blocks without opening them

A column store cuts the table into blocks of rows. DuckDB calls them row groups of 122,880 rows, Snowflake calls them micro-partitions. For each block and column it keeps the smallest and the largest value. (ClickHouse goes by the sort key instead: it notes the first key of every 8,192 rows.) For the order lines in DuckDB:

```text
block  min(placed_at)  max(placed_at)
1      2025-01-01      2025-01-30
2      2025-01-30      2025-03-01
...
26     2026-12-18      2026-12-31
```

A query for the last week of December looks at this small list first and opens one block out of 26. This is called **pruning**, and the list is often called a **zone map**.

It helps only if the values of a block are close together. Rows that arrive in time order give tight ranges for time, for free. For `customer_id`, nearly every block contains small and large ids, so nothing can be skipped.

An index in Postgres says where each row is. A zone map says where a row can't be. It's tiny and cheap to keep, and it can't find one row quickly in unsorted data.

### Saving four: work on batches, not on rows

Postgres normally hands one row at a time from step to step. For each row it finds the columns inside the row, calls the function for `*`, then the one for `sum`. The administration around each value costs more than the multiplication.

A **vectorised** engine passes batches, in DuckDB 2,048 values at a time. One call multiplies a whole array of quantities with a whole array of prices. The CPU likes that: values lie next to each other in its cache, the loop is short, and one instruction can handle several values.

```mermaid
flowchart TB
  subgraph R["Row at a time"]
    A["Read one row"] --> B["Find 4 columns in it"]
    B --> C["Filter, multiply, add"]
  end
  subgraph V["Batch at a time"]
    D["Read 2,048 values per column"] --> E["Filter the whole batch"]
    E --> F["Multiply and add arrays"]
  end
```

Some engines compile the query to machine code instead, and some do both. The aim is the same: less administration per value. Postgres can compile parts of a query too (JIT), but that doesn't change how the rows are stored or how many pages it reads.

### What gets worse

A column store pays for all this when rows come and go one by one:

- **One full row** needs a read in every column. Fetching an order by id took DuckDB about ten times as long as Postgres with an index. Both were fast enough for one person. For an API with thousands of requests a second it matters.
- **One changed value** sits in a compressed block. Most warehouse engines write new blocks and throw the old ones away, so changing one row can rewrite many thousands.
- **Many small writers** are a bad fit. DuckDB lets only one process at a time open a file for writing. Cloud warehouses accept many connections, but want data in large batches.
- **Promises are weaker.** Warehouses usually don't enforce primary or foreign keys.

A fair remark: single-row updates in local DuckDB weren't slow in the same test. The limit there is concurrency, so many clients changing data at once, and not the speed of one update.

## In practice

### Try it on your laptop in five minutes

DuckDB needs no server. Export a table from Postgres as CSV and ask your question:

```bash
psql -d shop -c "copy order_lines to stdout
  with (format csv, header)" > lines.csv
pip install duckdb
```

```python
import duckdb

db = duckdb.connect("shop.duckdb")
db.execute("""
    create table order_lines as
    select * from read_csv('lines.csv')
""")
rows = db.execute("""
    select country, count(*) as lines
    from order_lines
    where status = 'shipped'
    group by country
    order by lines desc
""").fetchall()
print(rows)
```

```text
[('DE', 1340035), ('FR', 673615), ('SE', 345052), ('PT', 341557)]
```

The CSV had 281 MB, the DuckDB file 57 MB. Take the export from a replica or outside busy hours, because it reads the whole table.

### Compare the results before the times

The two engines agreed on the lines, and not on the money:

```text
country | Postgres  | DuckDB
--------+-----------+-------------
DE      | 261674039 | 261674039.86
FR      | 131679543 | 131679543.28
```

In Postgres an integer divided by an integer is an integer, so `/ 100` drops the cents. Write `/ 100.0` to keep them. In DuckDB `7 / 2` is 3.5, and `7 // 2` is 3. BigQuery, Snowflake, Databricks and ClickHouse also return a fraction, while Redshift behaves like Postgres.

Whenever you move a query to another engine, run both on the same rows and compare counts and sums. Division, time zones, sorting of nulls and upper case are where they differ.

### Read what the engine skipped

`explain analyze` in DuckDB names the columns and the blocks. This is the report above, shortened:

```text
Table Scan
  Projections: country, quantity, unit_price_cents
  Filters: status = 'shipped'
  Row Groups Scanned: 26 / 26
  2,700,259 rows
```

`Projections` is the list of columns it read for the result. `Row Groups Scanned` is the pruning. Here nothing was skipped, because every block has shipped lines, so the whole gain came from columns, compression and batches.

### Postgres can go a long way first

Before you add a second system, look at what the report asks. This summary table is built once a night:

```sql
create table revenue_daily as
select
  placed_at::date as day,
  country,
  count(*) as lines,
  sum(quantity * unit_price_cents) as cents
from order_lines
where status in ('paid', 'shipped')
group by placed_at::date, country;
```

It has 2,920 rows and 256 KB. A report over it reads 32 pages instead of 46,168. No new system can beat that for a question you know in advance. A column store wins when people ask new questions every day.

> [!TIP]
> Order of steps that I'd defend in an interview: a summary table, then a read replica for reports, then a small columnar copy (DuckDB on Parquet files), then a warehouse. Each step needs a reason: too slow, too many sources, or too many people.

> [!NOTE]
> **Coming from mobile or backend:** a column store is the same idea as keeping `List<int> quantities` instead of `List<OrderLine>`. Looping over one array of numbers is fast. Showing one full order line means picking one element out of eleven arrays.

## Pitfalls and interview traps

> [!TRAP]
> **"The report is slow, so add an index."** An index helps when a query needs few rows. A report that needs most rows reads the table anyway, and each extra index makes every insert slower. Check the share of matching rows first.

> [!TRAP]
> **`select *` in a column store.** It throws the main advantage away. On an engine that bills by bytes read, it also costs money: you pay for eleven columns and use four.

> [!TRAP]
> **"Column stores are faster."** For what? They are faster for scans over few columns. For one row by its key, a row store with an index is faster, and it handles many small changes at the same time.

> [!TRAP]
> **Comparing a cold run with a warm one.** The first query fills caches in the engine and in the operating system. Run each side several times, take the middle value, and say how many cores each one used.

> [!TRAP]
> **Pointing the dashboard at the production database.** One analyst's query can read the whole table, push hot pages out of the cache, and hold back vacuum for as long as it runs. Reports belong on a replica or a copy.

## Interview questions

### Q1. What is the difference between OLTP and OLAP?

OLTP is the work of an application: many short transactions, each touching a few rows, found by a key. Create an order, change its status, show it to the customer. What counts is latency, many users at once, and correctness of each change.

OLAP is the work of reports: few queries, each reading a large part of the table but only a few columns, then grouping and adding. What counts is how fast you can scan.

The same database can do both while the data is small. They get in each other's way later, because a report fills the cache with old rows and competes for CPU. So the usual design keeps a row store such as Postgres for the app and copies the data into a column store for analysis, accepting that the copy is a few minutes or hours old.

### Q2. Why is a column store faster for analytics?

Four reasons that add up. It reads only the columns the query names, so four of eleven instead of whole rows. Each column compresses well, because its values are alike, so even those four are small. It keeps the minimum and maximum per block and skips blocks that can't match. And it processes values in batches of a thousand or more, so there's little administration per value.

In a test with 3 million order lines, Postgres read 361 MB for a revenue report and DuckDB about 12 MB, and on one core DuckDB was about thirty times faster. I'd add that generated data flatters compression, so I'd measure with our own tables before I promise a factor.

### Q3. When is a row store the better choice?

When the work is about single rows. An order page needs all columns of one order, and a row store gets them with one index lookup and one page. In a column store the same row lies in many places.

It's also better when many clients change data at the same time. Postgres locks single rows and enforces keys and constraints. An analytical engine usually rewrites blocks, prefers large batches, and often doesn't check a primary key at all. So the source of truth for orders and payments stays in the row store. The column store is a copy that I can rebuild. If I'm asked for one database only and the data is small, I take Postgres, because it does the reports acceptably, while the warehouse does the app's work badly.

### Q4. How do dictionary and run-length encoding work?

Dictionary encoding stores each distinct value once and replaces it in the column by a small number. A country column with four values needs two bits per row instead of a text. Run-length encoding stores repeats as a pair: value and count. "DE" five hundred times becomes one entry.

They work together: first the dictionary, then runs of equal numbers. The engine can also calculate on them. To filter on `country = 'PT'`, it looks up the number of PT once and compares numbers.

Both depend on the data. An email column with mostly different values gains little from a dictionary, and runs appear only when equal values stand next to each other. That's why the sort order of a table matters for its size as well as for skipping blocks.

### Q5. What is vectorised execution?

It means that the steps of a query pass batches of column values to each other instead of single rows. In DuckDB a batch has 2,048 values. A multiplication then is one function call over two arrays, not two thousand calls.

It's faster because the overhead per value nearly disappears, the values sit next to each other in the CPU cache, and the compiler can use instructions that handle several numbers at once.

It's separate from columnar storage, though they fit well. An engine could read rows from disk and still process batches. And the alternative is compiling each query into machine code, which removes the same overhead another way. For me as a user, the visible effect is that CPU-heavy aggregations get much faster, while a lookup of one row gains nothing.

### Q6. A report in Postgres takes 40 seconds. Walk me through what you do.

First I read the plan with buffers: how many rows match, how many pages are read, from cache or from disk. If the query needs one percent of the rows, an index or a better filter may solve it.

If it needs most rows, I ask how fresh the answer must be. For a daily report I build a summary table once a night, and the report reads a few thousand rows instead of millions. For questions that change all the time, I move the reading away: a replica first, so that customers aren't affected, then a columnar copy if scans are still too slow.

I also check who opens the report and when. If five people look at it on Monday morning, a job at six o'clock is cheaper than any new system.

### Q7. What is a zone map, and how is it different from a B-tree index?

A zone map keeps the minimum and maximum of a column for each block of rows, for example each 100,000 rows. When I ask for December, the engine skips all blocks whose maximum is before December. It's a few numbers per block, so it costs almost nothing to store or to update.

A B-tree has an entry for every row and leads straight to it. It works whatever order the rows are in, but it's large and each insert must maintain it.

The zone map depends on physical order. With rows sorted by time, a filter on time reads one block. With the same rows shuffled, every block contains some December row, and nothing is skipped. Postgres has the same idea as a BRIN index.

### Q8. What is wrong with this plan: "Reports slow down our API, and a warehouse is thirty times faster than Postgres, so we move the whole application there"?

The factor belongs to scans over few columns. The application does the opposite: it finds single rows and changes them. In a warehouse, a lookup typically takes far longer than an index lookup in Postgres, small updates rewrite blocks, and unique constraints often aren't enforced. An order could be stored twice without an error.

I'd separate the two kinds of work. The app stays on Postgres. The reports move to a replica today and to a columnar copy later, fed by a load every few minutes or every night. That solves the actual problem, which is reports competing with customers. The new cost is a pipeline that somebody has to watch, and a report that is slightly old, so I'd agree with the readers how old it may be.

### Q9. Two engines give different sums for the same query. How do you find out why?

I make the question smaller until the difference is visible. First only `count(*)`: if that differs, the rows differ, so it's about loading, filters or time zones. If the counts agree, I compare the sum per day or per country, take one group that differs, and look at single rows.

Typical causes: integer division, which cuts off cents in Postgres and gives a fraction in many warehouses; a date built in another time zone, which moves late orders to another day; text comparison with or without upper case; decimals that became floating point numbers at the import.

I'd keep these comparisons as an automatic check, counts and sums per day in both systems, because the next difference will come too.

### Q10. The company wants "real-time analytics". How do you decide on the architecture?

I ask what decision depends on it and how old the number may be. Often "real time" means "not yesterday", and a load every fifteen minutes is enough. That's a small job from a replica into a warehouse.

If it's truly seconds, for example a live view of couriers, I'd stream changes into an engine made for fast ingestion with quick scans, such as ClickHouse or Druid, and accept more operation work. There are also databases that keep a row and a column copy and update both. They're convenient, but one more thing to buy and learn.

I'd start with the slowest answer that the business accepts, with the freshness shown on the dashboard. Each step towards seconds costs more money and more nights on call, so I want somebody to say what they'd do differently with the faster number.

### Q11. How do you prove to a sceptical team that a column store is worth it?

With their own queries and data. I take the ten slowest reports from the query log, export the tables they use, load them into DuckDB on a laptop or into a trial account of a warehouse, and run both sides several times. I report the bytes read and the times, with the same number of cores or an honest note about it.

I compare the results too, because a faster wrong number is no gain. Then I add the other side of the bill: the pipeline that copies data, the monitoring, the delay, who repairs it at night.

Sometimes the test shows that three summary tables in Postgres solve eight of the ten reports. Then I'd do that and stop. I've still gained numbers for the day when we outgrow it.

> [!SENIOR]
> A strong answer names the point at which you'd change your mind: "When analysts wait more than a minute for new questions, or when we join data from more than two systems, we add the warehouse." It shows that the decision rests on a need, not on a tool.

### Q12. Can Postgres itself become a column store?

Partly, through extensions. Some add a columnar table format, others run DuckDB inside Postgres so that analytical queries use its engine. They can help a mid-sized system that wants to stay with one database.

I'd check three things. Does my managed provider allow the extension, because many offer only a fixed list? Which features stop working on columnar tables, such as updates or certain indexes? And does the analytical work still share CPU and memory with my customers? If it runs on the same server, a fast scan can still push the API aside.

So for a small team it can be a reasonable step on a replica. Once several sources and many analysts come together, a separate engine is easier to scale and to pay for separately.

## Problem solving

### Problem 1: Estimate before you measure

A table has 200 million rows and 60 columns. A row takes 600 bytes in Postgres. A report filters on a date column and adds up an amount for one month out of 24. In a column store, the date and the amount take about 2 bytes each per row after compression, and the table is sorted by date.

Estimate how many bytes each side reads. Then say which assumption you trust least.

#### Solution

**Row store without a useful index:** 200 million x 600 bytes = 120 GB.

**Column store without skipping:** two columns x 2 bytes x 200 million = 800 MB. That's 150 times less, from columns and compression alone.

**With skipping:** the table is sorted by date and one month of 24 is needed: 800 MB / 24 = about 33 MB, plus the edges of the first and last block.

An honest comparison gives Postgres its best chance too. With an index on the date and rows stored in time order, it reads one month of rows: 120 GB / 24 = 5 GB. So the realistic factor is about 150, and not 3,600.

The assumption to doubt is the 2 bytes. It depends on the values: an amount with few different prices packs well, a random number doesn't. Load one day of real data, look at the size per column, and multiply.

### Problem 2: Choose the sort order

A table of app events gets 50 million rows a day. These are the queries, by how often they run:

1. Events of the last 7 days, by event name: 400 times a day.
2. Everything one customer did, for support: 30 times a day.
3. Events of one country in a month: 5 times a day.

You can sort the table by one list of columns. What do you choose, and what do you do for the others?

#### Solution

**Sort by day first, then by event name.** Query 1 dominates. It reads 7 days instead of the whole history, and inside each day the rows of one event stand together, so they're skipped or read in one run. Equal names next to each other also compress to almost nothing.

**Query 3** profits from the day as well: it reads one month. Inside the month it scans all blocks for the country column only, which is small. For five runs a day that's fine.

**Query 2** is the problem. One customer's events are spread over all days, so every block is a candidate. Options:

- Ask support for a time range. The last 30 days is often what they need.
- Keep a second copy sorted by customer. It doubles the storage and the loading, and it's exact.
- Keep recent events per customer in the operational database, where an index makes the lookup quick.

I'd start with the time range. A second copy for 30 queries a day needs a stronger reason. Don't try to serve all three by sorting on customer, day and event: the first column does most of the skipping, and the 400 daily queries would lose it.

## Recap

- OLTP touches few rows completely. OLAP reads few columns of very many rows.
- A row store reads whole rows even if you need four columns of eleven. In the test that was 361 MB against about 12 MB.
- Columns compress because their values are alike: dictionary, run length, delta, bit packing. Sort order decides how well.
- Zone maps hold minimum and maximum per block and let the engine skip blocks, if the data is ordered by what you filter on.
- Vectorised engines work on batches of values, so there's little overhead per value.
- Column stores are weaker at single rows, many small concurrent changes and enforced keys.
- An index doesn't help a query that needs most of the rows.
- For a question known in advance, a small summary table beats every engine.
- When you move a query, compare counts and sums first. Integer division alone can change the result.
