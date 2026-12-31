---
title: How Spark Works
summary: "What a driver, an executor, a partition, a stage and a task are, why Spark does nothing until you ask for a result, and how to tell that your data doesn't need it."
level: core
tags: [spark, distributed-computing, dataframe, partitions, query-plan]
checked: 2026-12-30
---

## Overview

Someone adds timing to a report job for the outdoor shop Tarn, and opens a ticket with the title "speed up count()":

```text
read     0.24 s
filter   0.03 s
join     0.02 s
group    0.02 s
count    2.12 s
```

The ticket sounds fair. The first four lines handle six million orders in no time, and then counting a few rows takes two seconds. But nothing was filtered or joined in the first four lines. Spark only took notes. The `count` was the first line that needed an answer, so it paid for all of them.

**Apache Spark** is an engine that runs one query on many machines. You write it as if the data were one table. Spark cuts the table into pieces, sends the work to where free processors are, and puts the answer together. You use it from Python, from SQL, or from Scala and Java.

Four ideas explain most of it: the plan is **lazy**, the data is in **partitions**, a **task** works on one partition, and moving rows between machines is the expensive step.

Interviewers ask what happens when you call `count()`, how a job becomes stages and tasks, and why Python functions are slow. Senior candidates also get the question that saves the most money: does this job need Spark at all?

## How it works under the hood

### One driver, many executors

Spark usually runs on a **cluster**: a group of ordinary servers that work on one job together. Your program and the processes that Spark starts for it are called an **application**. There are two kinds of process in it:

- The **driver** runs your program. It holds the plan, splits the work, and collects small results.
- The **executors** do the work. Each one has some memory and some **cores**. One core runs one task at a time.

```mermaid
flowchart TD
  P["Your code"] --> D["Driver: plan and schedule"]
  D -->|tasks| E1["Executor 1"]
  D -->|tasks| E2["Executor 2"]
  F["Files in object storage"] --> E1
  F --> E2
  E1 <-->|shuffle| E2
```

You hand your program in with a command, `spark-submit job.py`, or a managed service does that for you. A **cluster manager**, such as Kubernetes or YARN, finds servers with free room and starts the executors there. The data usually lives somewhere else, in files on object storage, so a cluster can be created for one job and thrown away.

The arrow named shuffle means that executors also swap rows among themselves. More about that below.

The arrow that people forget is the one that's missing: the big data doesn't flow through the driver. Only small results do, and small tables that Spark copies to every executor. If you pull a large table there with `collect()`, one process must hold it all.

On your laptop, `local[4]` puts driver and executor in one process with four cores. The plans look the same as on a cluster, so you can learn and test there. All runs on this page used Spark 4.3 that way, in a small container.

### Lazy: transformations and actions

In your code, a table is a **DataFrame**: an object with column names and types, and a description of how to get the rows. Calls such as `where`, `join`, `select` and `groupBy` are **transformations**. They return a new DataFrame, so only a longer description. Calls such as `count`, `collect` and `write` are **actions**. They need a result, so they start a **job**.

This is the code behind the timing log:

```python
from pyspark.sql import functions as F

orders = spark.read.parquet("sales_orders")
customers = spark.read.parquet("customers")

paid = orders.where(orders.status == "paid")
joined = paid.join(customers, paid.customer_id == customers.id)
per_country = joined.groupBy("country").agg(
    F.sum("total_cents").alias("cents"))

per_country.count()
```

Being lazy lets Spark see the whole question before it reads a byte. It can then read three columns in place of five and throw away unpaid orders while reading.

It has a second effect. A DataFrame holds no rows, so **every action runs the whole chain again**. Two actions on `per_country` read the files twice.

`read` took 0.24 seconds because it opened the files to find the column names and types. That is work on metadata, not on rows.

### Partitions and tasks

A **partition** is a piece of the table that one task can handle alone. **One partition, one task, one core.** So the number of partitions is the limit of how much can happen at once.

Suppose you have four servers, each with one executor of four cores. That's 16 tasks at a time. A table in 160 partitions needs about ten rounds, and twice as many servers make it five. A table in 16 partitions needs one round, and the new servers have nothing to do.

When Spark reads files, it packs them into partitions of at most 128 MB (`spark.sql.files.maxPartitionBytes`). With little data it makes them smaller, so that all cores have work. Here, 12 files with 129 MB in total became 4 partitions on 4 cores.

Both extremes hurt:

| Partitions | What happens |
| --- | --- |
| Too few | Cores stand still, and one task may not fit in memory |
| Too many | Tasks of a few milliseconds, and starting them costs more than the work |

A task that runs for some seconds up to a few minutes is healthy.

### Stages: cut where rows must move

Filtering can be done inside each partition, without knowing the others. That's a **narrow** step. A sum per country can't: German orders are in every partition. Rows with the same key must first come together, which is called a **shuffle**. A step that needs one is **wide**.

Spark cuts the plan at each shuffle. The parts between the cuts are **stages**. This is what `per_country.collect()` did, from Spark's own event log:

| Stage | Tasks | What it did |
| --- | --- | --- |
| 1 | 2 | Read customers, send a copy to every executor |
| 2 | 4 | Read orders, filter, join, add up per country |
| 3 | 1 | Combine the sums of the 4 tasks |

Look at what travelled between stage 2 and 3: **16 rows**. Each of the four tasks had already added up its own orders, so it sent one row for each of the four countries. This early sum is called **partial aggregation**, and it turned a million paid orders into about a kilobyte.

Group by customer in place of country, and the same trick saves far less: about 570,000 rows went through the shuffle. The number of different keys decides the cost.

### The optimiser, and why SQL and DataFrame are equal

SQL text and DataFrame calls become the same plan. An optimiser (its name is **Catalyst**) rewrites it. So choose by what your team reads best, not by speed.

`explain()` shows the plan. Read it **from the bottom up**. This one is for the sum per customer, shortened:

```text
HashAggregate(keys=[customer_id], [sum(total_cents)])
+- Exchange hashpartitioning(customer_id, 200)
   +- HashAggregate(keys=[customer_id], [partial_sum(...)])
      +- Filter (status = paid)
         +- FileScan parquet
              [customer_id, status, total_cents]
              PushedFilters: [EqualTo(status,paid)]
```

- `FileScan` lists the columns that are read: three of five.
- `PushedFilters` is given to the Parquet reader, which can skip blocks that can't match.
- `Exchange` is the shuffle. Count these lines first when a job is slow.
- 200 is the default number of partitions after a shuffle. While the query runs, Spark looks at the real sizes and merges small ones. This is **adaptive query execution**, on by default. Here, 4 tasks did the last step.

### When a machine dies

Executors fail, and cheap machines are taken away. Spark doesn't keep a second copy of the working data. It keeps the plan, so it can compute a lost partition again from its source.

A failed task is tried again, by default up to four times in total. Then the job fails. (On your laptop, in `local` mode, the first failure ends it.) That's why a bad row, which fails in the same way each time, costs you four tries before you see the error.

If the driver dies, the application is over. And because tasks can run twice, code inside a task must not send emails or call a payment API.

## In practice

### A Python function in the middle

The built-in functions run inside the engine, in the Java process. Your own Python function, a **UDF** (user-defined function), can't. Spark starts Python processes next to the executor and sends the values there and back.

```python
@F.udf("boolean")
def is_paid(status):
    return status == "paid"

orders.where(is_paid("status")).select("id").explain()
```

```text
Filter pythonUDF0: boolean
+- ArrowEvalPython [is_paid(status)]
   +- FileScan parquet [id,status]
        PushedFilters: []
```

Two costs are visible. There's a new step for Python, and `PushedFilters` is empty, because Spark can't look inside your function. It has to read every order.

Then I measured a price calculation over six million rows, each version three times:

| Version | Seconds, best run |
| --- | --- |
| UDF, one value at a time | 1.77 |
| UDF with Arrow | 1.27 |
| `F.expr("total_cents * 119 div 100")` | 0.14 |

**Arrow** is a column format that both sides can read, so values travel in batches. Since Spark 4.2 it's the default for Python UDFs. It needs the packages `pyarrow` and `pandas`. If one is missing, Spark prints a warning and uses the slow way. The plan then says `BatchEvalPython`.

Arrow makes the trip cheaper, but there is still a trip. Search the built-in functions first: there are several hundred.

### Keep a result that you use twice

```python
per_country.cache()          # a wish, nothing happens yet
per_country.count()          # computed and kept
per_country.collect()        # read from memory
per_country.unpersist()      # give the memory back
```

`cache` pays off if two or more actions need the same expensive result. For a chain with one action at the end it's pure cost: memory that joins and sorts could have used. A cached partition can be dropped when memory is short. Then it's computed again.

### The same question without Spark

DuckDB is a database engine that runs inside one process. It read the same 129 MB of Parquet files on the same four cores:

```sql
select
  c.country,
  sum(o.total_cents) as cents
from 'sales_orders/*.parquet' o
join 'customers/*.parquet' c on c.id = o.customer_id
where o.status = 'paid'
group by c.country
```

The sums were equal to the cent. DuckDB needed about 0.1 seconds. Spark, already warm, needed about 0.6, and several more to start. That's not a fault of Spark. Planning, scheduling and shuffling for many machines is overhead, and it's repaid when the work is too much for one machine.

> [!SENIOR]
> The size to look at is what a query **scans**, not what the company stores. MotherDuck, which sells a DuckDB service, counted public data of Amazon's Redshift warehouse: 75% of the queries scanned less than 1 GB. It says itself that the sample is biased. The habit is still right: measure your own scans before you choose a cluster.

| Sign | Points to |
| --- | --- |
| Reads under some tens of GB, one join or two | One machine, or the warehouse that you have |
| Tables of terabytes joined with each other | Spark or a warehouse |
| Custom Python on huge files | Spark |
| The team already runs a warehouse in SQL | The warehouse |

> [!NOTE]
> **Coming from mobile or backend:** a lazy DataFrame is like a `Sequence` in Kotlin or a query object in SQLAlchemy. Building it is free. The terminal call does the work, each time you make it.

## Pitfalls and interview traps

> [!TRAP]
> **"The count is slow."** The action pays for everything before it. To find the slow step, look at the stages in the Spark UI, not at a timer around each line of code.

> [!TRAP]
> **`collect()` to look at the data, or to loop over it.** All rows go to the driver, which has 1 GB of memory by default. Use `show()`, `limit()`, or keep the work in the DataFrame.

> [!TRAP]
> **"More executors will make it faster."** Only if there are waiting tasks. With 4 partitions, core number 5 has nothing to do. With one huge partition, 100 executors wait for one task.

> [!TRAP]
> **`cache()` everywhere, to be safe.** Cached tables compete with joins and sorts for the same memory. Those may then have to write to disk, and the job can get slower than before.

> [!TRAP]
> **"Spark is an in-memory database."** It stores nothing for you between applications. It reads files, computes and writes files. It uses memory for speed, and disk when memory isn't enough.

## Interview questions

### Q1. In Spark, what happens between calling filter and join and calling count?

Almost nothing until `count`. Filter and join are transformations: they return a new DataFrame, which is only a plan. `count` is an action, so now Spark needs a result.

The driver optimises the whole plan. It pushes the filter into the file reader, drops columns that nobody uses, and picks a join method. Then it cuts the plan into stages at each shuffle and gives every partition of a stage to a task. The executors run the tasks, and the driver gets one number back.

The practical result: a timer around the `count` line measures the reading, the filter and the join too. And a second action on the same DataFrame does all of it again, unless I cached it.

### Q2. What do the driver and the executors do in Spark, and what if one of them dies?

The driver runs my program. It builds the plan, schedules tasks, and receives small results. The executors have cores and memory. They read partitions, compute, and exchange rows among themselves.

If an executor dies, the job goes on. Its tasks are started on other executors, and lost pieces are computed again from the source files. A task gets four tries by default.

If the driver dies, the application is over, so I don't put it on a machine that can be taken away. The most common way to kill it is my own code: `collect()` on a large table brings all rows into one process.

### Q3. Explain job, stage, task and partition in Spark.

A partition is a piece of the data. A task is the work on one partition, and it takes one core.

A stage is a group of tasks that run the same steps without needing rows from each other. A new stage begins where rows have to move between machines, at a shuffle.

A job is what an action starts, and it has one or more stages. With adaptive execution, one action can show up as several jobs, because Spark runs the plan in parts and looks at the sizes in between.

Example: a sum of orders per country. Stage one reads the files, filters and builds partial sums, with one task per file partition. Stage two receives those small sums and adds them up.

### Q4. What is the difference between a narrow and a wide transformation?

In a narrow one, each output partition needs one input partition. Filter, select and adding a column are narrow. They run one after another in the same task, without network.

In a wide one, an output partition needs rows from many input partitions. Group by, distinct, most joins, a global sort and window functions with a partition key are wide. Spark has to shuffle: write rows to disk sorted by target, and send them over the network.

So when I look at a slow job, I count the shuffles. Then I ask if one can go: a small table can be broadcast, two group-bys with the same key can share one shuffle, and a `distinct` that somebody added for safety can often be removed.

### Q5. What is wrong with this PySpark code?

```python
result = {}
for c in ["DE", "FR", "PT", "SE"]:
    rows = orders.where(orders.country == c).collect()
    result[c] = sum(r.total_cents for r in rows)
```

It uses Spark as a slow file reader. Each turn of the loop is an action, so the files are scanned four times. Then `collect()` brings every order of a country to the driver, and plain Python adds them up on one core. With real volume the driver can run out of memory.

I'd write one query: filter to the four countries, group by country, sum, and collect four rows. Spark scans once, each task sends only its partial sums, and the driver receives almost nothing.

The rule I use: `collect()` is fine when I can say how many rows come back. Here the answer is four. In the first version it was millions.

### Q6. Is Spark SQL slower or faster than the DataFrame API?

Neither. Both become the same logical plan and pass through the same optimiser. I can check it with `explain()`: the physical plans are equal.

The old RDD interface is different. It works on plain objects, so the optimiser doesn't know which columns I use or what my function does. I'd use it only for something the DataFrame API can't express.

I choose by readability. Joins and window functions often read better in SQL. Steps that are built from parameters, or that I want to test one by one, are better as Python functions that take and return a DataFrame.

### Q7. Why can a Python UDF make a Spark job slow, and what do you do instead?

Because the engine runs in Java and the function runs in Python. Values have to travel to a Python process and back. And the optimiser can't look inside, so a filter in a UDF isn't pushed down to the files: Spark reads everything.

First I look for a built-in function, because most UDFs that I see are string cleaning, dates or a `when` chain. In one small test, a price calculation as an expression was about nine times faster than the UDF.

If I do need Python, for a library for example, I use Arrow, which sends batches in a column format. It's the default for Python UDFs since Spark 4.2, if `pyarrow` and `pandas` are installed. And I filter with built-in functions before the UDF, so that fewer rows go through it.

### Q8. How many partitions should a Spark job have?

Enough that every core has work, and few enough that each task does something useful. I aim at 100 to 200 MB of data for one task, and I want tasks that take seconds to minutes.

Reading is mostly automatic: files are packed into pieces of up to 128 MB. After a shuffle the default is 200, and adaptive execution merges small ones while the query runs. So I don't tune the number for normal jobs. For very large shuffles I raise it: one terabyte in 200 partitions is 5 GB a task, which is too much.

I check it in the Spark UI. Tasks of ten milliseconds mean too many. Tasks that write to disk for lack of memory mean too few, or a skewed key.

### Q9. When do you cache a DataFrame in Spark, and when is it a mistake?

I cache when an expensive result is used by more than one action: for example, a cleaned table that I write out and also count for a quality check.

It's a mistake in a straight job with one action at the end. It's also a mistake with a huge table that doesn't fit: parts are dropped or written to disk, and joins have less memory.

Two details matter. `cache()` is lazy too, so the first action still pays the full price. And I call `unpersist()` when I'm done. In a long pipeline I often write the middle result to a table in place of caching. It survives a crash, and I can look at it.

### Q10. When would you not use Spark?

When one machine can do it. A query that scans ten gigabytes of Parquet runs well in DuckDB or Polars on one server, or in the warehouse that the company already pays for. There's no cluster to start, the tests are fast, and one person can debug it.

I look at three numbers: how much a run reads, how large the biggest join is, and how fast both grow. If the answer is "30 GB a night, twice as much in two years", I stay on one machine.

Spark earns its cost with joins between very large tables, with custom code over terabytes of files, or if the company has a platform team and fifty other Spark jobs. In that last case, one more job is cheaper than a second tool.

### Q11. A nightly Spark job took 40 minutes and now takes 3 hours. Where do you start?

With what changed, before I tune anything. I open the Spark UI or the history server and compare a good run with a bad one, stage by stage.

I look at three things. Input size: maybe a source grew, or somebody loaded a second copy. The number and size of shuffles: maybe a small table passed the broadcast limit and the join method changed. And the longest task against the median: if one task needs two hours and the others one minute, it's a skewed key.

Then I check the outside: were fewer executors available, or did we wait for them? A job that waits an hour for machines isn't slow, it's late.

Only then do I change something, one thing at a time, and I keep the old plan next to the new one. The follow-up is an alert on run time, so that we hear about it at 50 minutes and not at three hours.

### Q12. Your team wants to rewrite its nightly Postgres and pandas jobs in Spark "to be ready for growth". What do you say?

I'd ask which job fails today, and at what size. "Ready for growth" is a cost that starts now for a problem that has no date.

Moving to Spark means a cluster or a managed service to pay for, a new way to debug, slower tests and people who have to learn it. If the largest job reads 5 GB, we could replace pandas with DuckDB or Polars, stay on one server, and have room for years.

I'd propose a limit in writing: for example, when a run reads more than 200 GB, or when it no longer fits its time window on our largest machine, we look again. Until then I'd keep the logic in SQL and small functions, and the data in Parquet. Both can move to Spark later, so waiting costs us little.

### Q13. How does Spark recover data when an executor is lost in the middle of a job?

It computes it again. Each partition has a history, called lineage: the files it came from and the steps applied to it. Spark doesn't copy working data to a second machine, it repeats the steps for the lost partitions only.

Shuffle files make it more expensive. They lie on the disk of the executor that wrote them. If that machine is gone, tasks of an earlier stage run again to make the files a second time. In a long job on cheap machines that can be taken away, this can cost a lot of time.

Two consequences for my code: the steps should give the same result when they run twice, and a task shouldn't have side effects. The final write must be safe as well, so that a half-finished attempt never becomes visible.

## Problem solving

### Problem 1: The source that is read three times

A colleague asks why the bill for reading files is three times what the data size suggests. How often is `events` read, and what would you change?

```python
clean = (spark.read.parquet("events")
         .where("customer_id is not null")
         .withColumn("day", F.to_date("occurred_at")))

print("rows", clean.count())
bad = clean.where("name = 'unknown'").count()
clean.write.partitionBy("day").parquet("events_clean")
if bad > 1000:
    raise ValueError("too many unknown events")
```

#### Solution

Three times: `count`, the second `count` and `write` are actions, and each runs the chain from the files. There's a second fault. The check raises **after** the bad data was written.

Write first, to a place nobody reads yet, then check what was written:

```python
clean.write.partitionBy("day").parquet("events_clean_new")

stats = (spark.read.parquet("events_clean_new")
         .agg(F.count("*").alias("total"),
              F.count_if(F.col("name") == "unknown").alias("bad"))
         .first())
if stats.bad > 1000:
    raise ValueError(f"{stats.bad} of {stats.total} unknown")
```

The source is read once. Both numbers come from one scan, which reads only the `name` column of the new files. If the check passes, the next step publishes the new data, for example with a table format that switches to a new version in one step.

`cache()` would also remove the extra reads. But it keeps all columns in memory for two counts, and the check would still need to come before the write.

### Problem 2: Choose the engine

A delivery company has 60 GB of new JSON events a day. Every night it needs the active couriers per city, and once a quarter it wants to compute two years again with a new rule. Which engine, and why?

#### Solution

Look at the two jobs separately.

**Every night:** 60 GB of JSON shrinks a lot when it's stored as Parquet. Suppose to a fifth, and measure it on one real day. The report needs three or four columns of it. That's a few gigabytes to scan: one machine, or the warehouse.

**Turning JSON into Parquet:** 60 GB of text on one 16-core machine is a job of minutes, and it can be split by hour. Still no cluster needed.

**The quarterly run:** two years are about 44 TB of JSON. If the files were kept as Parquet, it's about 9 TB, and the query needs a part of the columns. Here many machines help, for a few hours, four times a year.

So: the nightly job on one machine or in the warehouse, and a cluster that exists only for the quarterly run, or a warehouse that bills by use. Write the rule once in SQL that both can run, and compare the two on one day before you trust the big run.

## Recap

- Spark runs one query on many machines. The driver plans, the executors work, and big data stays away from the driver.
- Transformations build a plan. Actions run it, each time from the start.
- One partition is one task on one core. Partitions limit how parallel a job can be.
- A stage ends where rows must move. That's a shuffle, `Exchange` in the plan, and the first thing to count.
- Partial aggregation makes sums with few groups cheap. Many different keys make them expensive.
- SQL and DataFrame give the same plan. Python UDFs leave the engine and hide filters from it.
- Cache what several actions share, and give it back.
- Lost partitions are computed again, so tasks may run twice.
- Measure what your queries scan. If one machine can do it, use one machine.
