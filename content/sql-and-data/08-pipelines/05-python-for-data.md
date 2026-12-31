---
title: Python for Data
summary: "pandas, Polars, DuckDB and Arrow measured on one task: what each keeps in memory, how types and joins change your numbers in silence, fast ways in and out of Postgres, and how to test a transformation."
level: core
tags: [python, pandas, polars, duckdb, arrow, testing, memory]
checked: 2026-12-30
---

## Overview

A support colleague can't find a customer. The id in the export is 9007199254740992, and no such customer exists. In the database, the customer of that order is 9007199254740993. Between the two there is one line of pandas:

```python
joined = orders.merge(owners, on="order_id", how="left")
```

```text
   order_id   customer_id
0       101  9.007199e+15
1       102  9.007199e+15
2       103           NaN
```

Order 103 has no owner. A normal integer column in pandas can't hold "missing", so the whole column became floating-point numbers. Above 2 to the power of 53, a float can't tell neighbouring integers apart, and the last digit changed. One missing row damaged the ids of all the others, without a warning.

Python is the glue of data work: it calls APIs, reads files, moves tables, and does what is awkward in SQL. The best-known library is **pandas**. **Polars** and **DuckDB** do the same jobs in another way, often with a fraction of the memory, and **Arrow** is the format that lets them share data.

Interviewers ask which one you'd use for a file of 20 GB on a laptop. They show ten lines of pandas and ask what is wrong with the numbers. And they ask how you test code whose input is "whatever arrives tonight".

## How it works under the hood

### SQL or Python?

If the data is already in the warehouse and the question is filter, join and sum, write SQL there. Pulling a large table into Python to add it up costs network, memory and money.

Python is the better tool for the edges: calling an API, reading odd files, using a library for statistics or language, or logic with many branches that you want to test with small examples.

DuckDB blurs the border. It is a database **inside** your Python process, with no server, and it runs SQL on files and on the tables of pandas and Polars.

### Now or later: eager and lazy

pandas is **eager**: each line runs at once and produces a full result in memory. Read the file, then filter, then group. At the first line it doesn't know that you'll need three of eight columns.

Polars can work **lazily**. `scan_parquet` reads nothing. It builds a plan, and `collect()` runs it. Because the whole plan is known first, it can skip work. This is the plan for the example below, shortened:

```text
AGGREGATE
  [col("amount_cents").sum()] BY [day, country]
  FROM
    Parquet SCAN [payments.parquet]
    PROJECT 4/8 COLUMNS
    SELECTION: col("status") == "paid"
```

Four of eight columns are read, and the filter moved into the reading. DuckDB does the same with SQL. Both work in pieces and use all processor cores, so the file never has to be in memory as a whole.

### Measured on one task

A Parquet file with 8 million payments and 8 columns, 204 MB on disk. The task: the sum per day and country of all paid payments. Each version ran in its own process in a small container. The numbers are ratios to DuckDB, with the start of Python and the imports included:

| Version | Time | Peak memory |
| --- | --- | --- |
| pandas, read everything | about 9 | about 16 |
| pandas, needed columns and filter | about 4 | about 7 |
| Polars, lazy | about 1.4 | about 1.3 |
| DuckDB, SQL | 1 | 1 |

In absolute terms, the first line peaked at 2.1 GB for a file of 204 MB. That is why a job works on a laptop and dies in a container with 1 GB.

Take two lessons from it, not a ranking. Naming the columns made pandas more than twice as good in both. And the difference between the last two is small enough that your team's habits should decide. On another task or machine the order can change.

### What eats the memory

Parquet is compressed and stores each column apart. In memory it is unpacked: this file needs about 700 MB as a pandas table. The peak is higher, because the reading, each filter and each `assign` can hold a second copy for a moment.

A rule for pandas that you can say in an interview: have several times the size of the table in free memory. Then the ways out, in this order: read fewer columns and rows, use smaller types, work in pieces, or change to a tool that does this by itself.

### Arrow: one layout for all of them

**Apache Arrow** describes how a table lies in memory: column by column, with a separate mark for missing values. pandas, Polars, DuckDB and Spark can read it. So a table can often go from one to another without being converted row by row, and many types even without a copy. You notice it as a missing problem: `duckdb.sql("... from my_frame").pl()` works in the middle of a script.

### Types that change without a word

These changes cost more hours than slow code. All ran on pandas 3.1, Polars 2.2 and DuckDB 2.0:

| What happens | pandas | Polars | DuckDB |
| --- | --- | --- | --- |
| Integer column gets a missing value | Becomes float | Stays integer | Stays integer |
| Postcode `01067` in a CSV | 1067 | 1067 | `01067` kept |
| Missing key in a group-by | Row dropped | Group "null" | Group "null" |
| Missing key on both sides of a join | They **match** | No match | No match |

The third line changes totals: in pandas, the sums per category don't add up to the total as soon as one category is missing. `dropna=False` keeps the group.

The fourth is the opposite of SQL, where null never equals null.

> [!NOTE]
> **Coming from mobile or backend:** a data frame has no compiler. The column names are strings, and the types are decided by the data that arrives. Think of it as JSON without a decoder: you have to write the check at the border yourself.

### The same frame, or a copy?

Since pandas 3, this line never changes `orders`:

```python
orders[orders["id"] == 1]["status"] = "paid"
```

The first pair of brackets makes a new object, and the assignment changes that one. pandas warns, and in a job the warning goes into a log. Write it in one step with `orders.loc[orders["id"] == 1, "status"] = "paid"`. Old answers on the internet say "it sometimes works", and that is no longer true.

## Code examples

### The task in Polars and in DuckDB

```python
import polars as pl

out = (
    pl.scan_parquet("payments.parquet")
    .filter(pl.col("status") == "paid")
    .group_by(pl.col("paid_at").dt.date().alias("day"), "country")
    .agg(pl.col("amount_cents").sum())
    .sort("day", "country")
    .collect()
)
```

The `sort` isn't decoration. A group-by in Polars gives no order of rows unless you ask for one, and since version 2 a join doesn't either. A test that compared rows by position can fail after an update.

```python
import duckdb

out = duckdb.sql("""
    select
      paid_at::date as day,
      country,
      sum(amount_cents) as amount_cents
    from 'payments.parquet'
    where status = 'paid'
    group by day, country
    order by day, country
""").fetchall()
```

If you stay with pandas, tell it what you need:

```python
import pandas as pd

df = pd.read_parquet(
    "payments.parquet",
    columns=["paid_at", "country", "amount_cents"],
    filters=[("status", "==", "paid")],
)
```

### Keep the ids

Three repairs for the bug from the beginning. The first uses pandas' own integer type that knows missing values, with a capital I:

```python
owners = owners.astype({"customer_id": "Int64"})
joined = orders.merge(owners, on="order_id", how="left")
```

```text
   order_id       customer_id
0       101  9007199254740993
1       102  9007199254740995
2       103              <NA>
```

The conversion must come **before** the join. Afterwards the digits are gone, and `Int64` only keeps the wrong ones.

The second is to treat ids as text. You never add two customer ids. The third is to say the types while reading a CSV, in every library:

```python
pd.read_csv("customers.csv",
            dtype={"customer_id": "Int64", "postcode": "str"})
pl.read_csv("customers.csv",
            schema_overrides={"postcode": pl.String})
```

### Joins that multiply

Order 105 of Tarn, a small shop, has two products and was paid in two parts. Join both and sum the payments:

```python
m = items.merge(payments, on="order_id")
print(len(m), m["paid"].sum())   # -> 4 59800
```

The customer paid 29900. Each payment was counted once per product. pandas and Polars can check what you believe about the keys:

```python
items.merge(payments, on="order_id", validate="many_to_one")
# MergeError: Merge keys are not unique in right dataset;
# not a many-to-one merge
```

In Polars the same argument is `validate="m:1"`. It costs one check for duplicates. Write it into every join of a pipeline: it is an assertion about the grain of your data.

### Into Postgres: use COPY

100,000 small rows, four ways, with psycopg 3 against a local Postgres 18. Ratios again:

| Way | Time |
| --- | --- |
| `copy` | 1 |
| `executemany` | about 20 |
| `execute` in a loop, one commit | about 200 to 400 |
| `execute` and commit per row | about 700 to 2,000 |

```python
with conn.cursor() as cur:
    with cur.copy(
        "copy landing (id, country, cents) from stdin"
    ) as copy:
        for row in rows:
            copy.write_row(row)
conn.commit()
```

The loop waits for an answer after each row. Across a real network the gap is larger than here, where both sides were on one machine. `copy` can't do an upsert, so load into an empty staging table first and then `insert ... on conflict` from there.

### Out of Postgres: don't take it all at once

Reading 2 million short rows and counting them, with three ways of asking:

```text
conn.execute(q).fetchall()       498 MB
for row in conn.execute(q)       177 MB
cursor with a name                44 MB
```

The middle line surprises people. It looks like streaming, but the driver has already received the complete result. A cursor with a name lives in the server and sends pieces:

```python
with conn.cursor(name="export") as cur:
    cur.itersize = 10_000
    cur.execute("select id, note from big_table")
    for row in cur:
        handle(row)
```

It needs an open transaction for the whole time, so read from a replica if it takes long.

### A transformation that can be tested

Keep reading and writing outside, and let the middle be a function from table to table:

```python
def daily_revenue(payments, tz="UTC"):
    """One row per day and country, without refunded payments."""
    day = pl.col("paid_at").dt.convert_time_zone(tz).dt.date()
    return (
        payments.filter(pl.col("status") == "paid")
        .group_by(day.alias("day"), "country")
        .agg(pl.col("amount_cents").sum())
        .sort("day", "country")
    )
```

The tests need three lines of data each. A helper `payments(...)` builds a frame with the right types:

```python
LATE = datetime(2026, 4, 10, 23, 30, tzinfo=UTC)


def test_refunded_payments_do_not_count():
    got = daily_revenue(payments((LATE, "DE", "paid", 900),
                                 (LATE, "DE", "refunded", 500)))
    assert got.rows() == [(date(2026, 4, 10), "DE", 900)]


def test_day_follows_the_shop_time_zone():
    got = daily_revenue(payments((LATE, "DE", "paid", 900)),
                        tz="Europe/Berlin")
    assert got["day"].to_list() == [date(2026, 4, 11)]


def test_no_rows_gives_the_same_columns():
    got = daily_revenue(payments())
    assert got.columns == ["day", "country", "amount_cents"]


def test_a_missing_country_is_not_lost():
    rows = [(LATE, None, "paid", 100), (LATE, "PT", "paid", 250)]
    assert daily_revenue(payments(*rows))["amount_cents"].sum() == 350
```

The last test would fail with a plain pandas group-by. The cases to think of are always similar: nothing, a missing value, a duplicate, midnight in another time zone, and a value that is allowed but strange.

Tests with invented rows check your code. They can't check tonight's data. For that, validate at the border: columns, types, ranges, unique keys. **Pandera** and similar libraries let you write such a schema once and call it on each frame.

## Pitfalls and interview traps

> [!TRAP]
> **`apply` with a Python function for each row.** It runs one row after another in Python and is often hundreds of times slower than an operation on the whole column. Look for a built-in expression first.

> [!TRAP]
> **Money as float.** Cents as integers, or a decimal type. A CSV with `12.90` becomes a float unless you say otherwise.

> [!TRAP]
> **"It ran on my laptop."** With 32 GB and last month's file. Measure the peak memory with a full-size file, and give the container a limit in the test.

> [!TRAP]
> **"Polars is faster, let's rewrite everything."** If the slow part is an API call or a missing filter in SQL, nothing changes. Measure first, and replace the one job that needs it.

> [!TRAP]
> **Dates without a zone.** `2026-04-10 23:30` from the server, grouped by day, is another day in Berlin. Convert first, then cut to the day.

## Interview questions

### Q1. When do you use Python and when SQL for a transformation?

SQL when the data is already in a database or warehouse and I filter, join or sum. The work happens where the data is, and more colleagues can read it.

Python for the edges and for logic that is awkward in SQL: calling an API, reading strange files, text processing, models, or rules with many branches that I want to test one by one.

I avoid loading a large table into Python only to group it. If I want SQL without a server, for example on Parquet files, I use DuckDB inside Python. In a pipeline I often have both: Python brings the raw data in, and SQL builds the tables from it.

### Q2. What is the difference between pandas and Polars?

pandas runs each line at once and holds full tables in memory, mostly on one core. Polars can build a plan first and run it at the end. So it reads only the needed columns, filters while reading, works in pieces and uses all cores.

In daily use, Polars is stricter about types and has no row index, and missing values don't turn integers into floats. Its group-by gives no order of rows unless I sort.

pandas has the larger ecosystem: plotting, statistics and most machine learning examples start from it, and everybody has seen it. For a new pipeline with files of some gigabytes I'd choose Polars or DuckDB. For an existing small job in pandas I'd leave it, and only name the columns while reading.

### Q3. You have a 20 GB CSV file and a laptop with 16 GB of memory. You need totals per customer. What do you do?

I don't load it. I use DuckDB with one query on the file, or a lazy scan in Polars. Both read the file in pieces and keep only the running totals. A few million customers fit easily into memory.

I set the types for the ids and the amounts myself, because a guess from the first rows can be wrong later in the file.

If I need the file more than once, I first convert it to Parquet, also in a streaming way. It becomes much smaller, and later queries read only the columns they need.

With pandas alone it is possible with `chunksize`: sum each piece, then sum the sums. That works for sums and counts. It doesn't work for a median or a distinct count, and I'd say that before I start.

### Q4. Why did my integer ids turn into numbers like 1.0 and 2.0 in pandas?

Because a value is missing. The normal integer type in pandas has no place for "missing", so the column is changed to float, and the gap becomes `NaN`. It typically happens after a left join or while reading a CSV with an empty field.

For small ids it only looks bad. Above 2 to the power of 53, about 9 times 10 to the 15, a float can't hold each integer any more. Then ids change their last digits, and joins on them find nothing or the wrong row.

I use the type `Int64` with a capital letter, which knows missing values, before the join. Or I keep ids as text. In Polars and DuckDB, integers can be null, so the problem doesn't exist there.

### Q5. What is wrong with this script?

```python
orders = pd.read_csv("orders.csv")
refunds = pd.read_csv("refunds.csv")
df = orders.merge(refunds, on="order_id")
df["net"] = df["amount"] - df["refund"]
report = df.groupby("country")["net"].sum()
```

The merge is an inner join, so all orders without a refund disappear, and that is most of the revenue. It should be a left join, with a missing refund counted as 0. Otherwise the difference is missing too, and the sum skips it.

If an order has two refunds, it appears twice, and its amount is counted twice. I'd sum the refunds per order first, and add `validate="one_to_one"` to the join.

The group-by drops orders without a country, so the report doesn't add up to the total. The amounts are floats, and an id with leading zeros loses them. I'd give types while reading, and compare the total of the report with the total of the orders at the end.

### Q6. How do you test a data transformation?

I separate it from reading and writing. The middle is a function: tables in, table out. Then a test builds three rows by hand and compares the result, in milliseconds.

I choose cases by what breaks in real life: no rows, a missing value in a key, a duplicate, a time just before midnight in another zone, a refund larger than the amount. For each bug that we find, I add its rows as a new test.

I compare without relying on the order of rows, because some engines don't promise one.

This doesn't check tonight's input. For that I have checks in the pipeline: expected columns and types, a unique key, amounts in a range, and a total that must equal the source. They stop the job before it publishes.

### Q7. What is Apache Arrow, and why does it matter?

It is a common description of how a table lies in memory: column by column, with a fixed layout per type and a separate marking for nulls. It isn't a database and not a file format like Parquet, though the two work well together.

It matters because tools can pass tables to each other without converting every value. DuckDB can query a Polars frame and give the result back as Arrow. Spark sends data to Python functions this way. Before, each step wrote and parsed rows, and that was often the slowest part.

I see it as plumbing. I rarely use the library directly, except for reading files in batches. But it lets me choose the tool per step, and that is why I don't have to pick one library for everything.

### Q8. A job inserts 2 million rows into Postgres and needs an hour. How do you make it faster?

I look at how it writes. If it sends one `insert` per row, it waits for the network 2 million times, and with a commit per row also for the disk.

The fastest normal way is `copy`: one command, then a stream of rows. In a small local test it was about 20 times faster than `executemany` and many hundred times faster than a loop with a commit per row.

If I need an upsert, I copy into a staging table and then run one `insert ... on conflict` from there. That also gives me a place to check the rows first.

Then I look at the target: many indexes make each row more expensive, and triggers run for each one. For a first load I create the indexes afterwards. I don't start with parallel writers, because they hide the real cause and put more load on the database.

### Q9. A pandas job is killed in production, but works on your machine. How do you find out why?

Killed without a Python error usually means out of memory: the container has a limit, and the system ends the process. I check the exit code, 137, and the container's memory over time.

Then I compare the input. Production may have ten times the rows of my test file. I run the job with a full-size file and measure the peak, not the size at the end, since copies in between make the peak.

The quick repair is more memory, so that tonight's run works. The real one: read only the needed columns and rows, use smaller types, and don't keep five names for old versions of the table. If that isn't enough, I move the heavy step to DuckDB or Polars, which work in pieces. I'd also add an alert at 80 percent of the limit, since the data keeps growing.

### Q10. The total in the report is lower than the total in the source, and all steps are green. Where do you look?

I count rows and sum the amount after each step, until I see the step where they differ. It is nearly always a filter, a join or a group-by.

An inner join drops rows without a partner. A filter such as `status != "test"` behaves differently with missing values in different tools: SQL drops them, pandas keeps them. A group-by in pandas drops missing keys. A cast with "errors to null" turns a bad amount into nothing, and a sum ignores it.

If the total is higher, I look for a join that multiplies.

Afterwards I leave the counters in the job. Each step logs rows in, rows out and the total, and the last step compares with the source and fails beyond a small limit. The next time, the log says where it happened.

### Q11. Your team has 60 pandas jobs. Somebody proposes to move all of them to Polars. What do you say?

I ask which problem we'd solve. I'd list the jobs by run time, memory and failures. Usually five of them make nearly all the trouble.

Those five are candidates, and I'd look at each: often naming the columns or moving a sum into SQL is enough. If not, I'd rewrite one in Polars or DuckDB, run both versions for two weeks, and compare results row by row. The differences are the interesting part, because missing values and order behave differently.

If the result convinces us, new jobs start in the new tool and old ones move when somebody has to change them anyway. A complete rewrite costs months, brings new mistakes into correct jobs, and leaves the readers with the same numbers.

I'd also count people: a second library for everybody to learn has a price. Sixty small, boring, correct jobs are a good situation.

### Q12. When do you stop using one machine and move to Spark?

Later than most people think. What counts is how much a job has to read and hold at once, not how large the storage is. If a query reads 50 GB out of a table of 10 TB, one machine with DuckDB or Polars can do it.

I move when the working set, such as a join of two very large tables, doesn't fit on the largest reasonable machine even with spilling to disk. Or when the job takes longer than its window allows, or when the company runs everything on such a platform already.

The price of a cluster is high: start times, partitions, shuffles, harder debugging, and a bill. So first I'd partition the files, read less and process day by day. If I'm asked for a number, I'd say that several hundred gigabytes per run is where I start to compare seriously, and that I'd measure it with our own job.

## Problem solving

### Problem 1: Repair the order export

A hotel chain exports bookings every night with this function. Guests complain about wrong invoices, and the job needs 11 GB of memory. Name the problems and write a better version.

```python
def export(conn):
    b = pd.DataFrame(
        conn.execute("select * from bookings").fetchall())
    r = pd.DataFrame(
        conn.execute("select * from rooms").fetchall())
    df = b.merge(r, left_on=1, right_on=0, how="left")
    df["price"] = df.apply(
        lambda x: x["2_x"] * float(x["3_y"]), axis=1)
    df.to_csv("export.csv")
```

#### Solution

The problems, by damage:

1. Columns by position. Somebody adds a column to `bookings`, and nights are multiplied by the wrong number. That explains the invoices.
2. All bookings since the beginning, with all columns, held several times in memory.
3. Money as float, and the join isn't checked: a room that is listed twice doubles its bookings.
4. A fixed file name. A failed run leaves half a file, and a second run overwrites the first.
5. `apply` per row is slow.

The join and the product belong in SQL, and then Python has nearly nothing to do:

```python
from psycopg import sql

QUERY = sql.SQL("""
    copy (
      select
        b.id,
        b.guest_id,
        b.nights * r.price_cents as price_cents
      from bookings b
      join rooms r on r.id = b.room_id
      where b.check_out >= {day}
        and b.check_out < {day} + 1
      order by b.id
    ) to stdout with (format csv, header)
""")


def export(conn, day: date, folder: Path) -> Path:
    target = folder / f"bookings_{day:%Y-%m-%d}.csv"
    part = target.with_suffix(".part")
    query = QUERY.format(day=sql.Literal(day))
    with conn.cursor() as cur, part.open("wb") as out:
        with cur.copy(query) as rows:
            for block in rows:
                out.write(block)
    part.rename(target)
    return target
```

The database streams, so memory stays small whatever the size. The file has its final name only when it is complete. `copy` takes no parameters on the server, so the day must become part of the text. `sql.Literal` from psycopg quotes it correctly. Never do that with an f-string.

A foreign key from bookings to rooms, on a column that can't be null, makes the inner join safe. Without it, compare the counts.

### Problem 2: Choose the tool

For each job, choose a tool and give one reason.

1. A finance colleague sends an Excel file with 300 rows each month, to be joined with a small table.
2. Every hour, 5 GB of JSON lines from object storage must become daily Parquet files.
3. A 900 GB fact table in the warehouse needs a new column with a running total.
4. A script calls a weather API for 2,000 cities and stores the answers.

#### Solution

1. **pandas.** Small, irregular, and its Excel support is good. Check the columns and the number of rows, since people edit such files by hand.
2. **DuckDB or Polars** in one container. 5 GB is no reason for a cluster. The output replaces its hour, so that a retry is harmless.
3. **SQL in the warehouse**, as a window function. Moving 900 GB out and back would cost more than the calculation.
4. **Plain Python** with an HTTP client, limited parallel calls and retries. Store the raw answers first and build tables later. No data frame is needed for 2,000 answers.

## Recap

- Use SQL where the data already is, Python for the edges, and DuckDB when you want SQL without a server.
- pandas works at once and in memory. Polars and DuckDB plan first and work in pieces.
- Name the columns and the filter while reading. It helps every library.
- The peak counts, not the file size: 204 MB on disk became 2.1 GB in the worst version.
- A missing value turns pandas integers into floats and can change large ids. Use `Int64` before the join.
- pandas drops missing keys in a group-by and matches them in a join. SQL does neither.
- Put `validate` on every join: it catches rows that multiply.
- Write with `copy`, and read large results with a named cursor.
- Keep transformations as functions from table to table, and test nothing, null, duplicates and midnight.
- Move one job to a new tool because you measured it, not all of them because it is new.
