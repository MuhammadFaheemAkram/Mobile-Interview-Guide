---
title: Spark in Production
summary: "What goes wrong after the query is right: overwrites that delete a month, thousands of tiny files, reruns, executor sizes, tests, the bill, and what Spark 4 changed."
level: advanced
tags: [spark, production, partitioning, testing, cost]
checked: 2026-12-30
---

## Overview

One day of sales was wrong, so an engineer runs the job again for that day only:

```python
one_day.write.mode("overwrite") \
    .partitionBy("day").parquet("sales")
```

The job is green after a minute. The folder tells another story:

```text
before   30 days, 240 files
after     1 day,    4 files
```

The code reads like "overwrite this day". By default it means: delete everything under `sales`, then write what I have. The other 29 days are gone.

A Spark job that gives the right answer once is half of the work. It will run every night for years, sometimes twice, sometimes for one day in the past, on data that grows. This page is about that other half: how a job **writes**, how many **files** it leaves, how to **rerun** it, how large the machines should be, how to **test** it, and what it costs.

Interviewers ask about it with small questions. "Your job failed in the middle, can you just start it again?" "Why does this table have 6,000 files?" "How do you test a Spark job?" The answers show quickly who has been on call for one.

## How it works under the hood

### Three meanings of overwrite

I tried each way on a folder with one partition per day. The setting behind it is `spark.sql.sources.partitionOverwriteMode`, and its default is `STATIC`.

| Way to write | Other days | The day has no rows now |
| --- | --- | --- |
| Overwrite, static | Deleted | All deleted |
| Overwrite, dynamic | Kept | **Old rows stay** |
| Overwrite the day's own folder | Kept | Old rows gone |

**Dynamic** replaces only the partitions that appear in the new data:

```python
(one_day.write.mode("overwrite")
    .option("partitionOverwriteMode", "dynamic")
    .partitionBy("day").parquet("sales"))
```

The last column has a trap for it. If the corrected day has no rows at all, the day doesn't appear in the new data, so nothing is replaced. In my test, 10,072 wrong rows stayed. Naming the partition yourself avoids that:

```python
(one_day.drop("day").write.mode("overwrite")
    .parquet("sales/day=2026-03-14"))
```

### A plain folder has no transaction

What if the job fails during a static overwrite? I gave the job input that made it fail. The result: **0 days and 0 files**. Spark deletes first and writes second.

Reading a folder and overwriting the same folder ended the same way in Spark 4.3: the files were deleted, then the job tried to read them. A failed dynamic overwrite left all 30 days in place, because it prepares the new files next to the old ones. Only its last step, moving the folders into place one by one, can still stop halfway.

A **table format** such as Iceberg or Delta removes this whole class of problems. New files are written next to the old ones, and one small change of metadata makes them the current version. Readers see the old table or the new one. A failed job changes nothing, and you can go back a version. For any table that people depend on, that's a good reason to use one. The Open Table Formats topic in this track shows the inside.

### Files: tasks times partitions

Each task writes its own file for each day it meets. So the number of files is up to **tasks x days**:

| How the data was arranged | Files for 30 days |
| --- | --- |
| 8 tasks, all days mixed | 240 |
| 200 tasks, all days mixed | 6,000 |
| `repartition("day")` first | 30 |

6,000 files for 3 million rows means about 5 KB each. Reading them back took around 18 times as long as reading the 30 files, with the same rows. Opening a file costs more than the data in it. On object storage each open is a request over the network, so the gap is usually worse there.

Aim at files of roughly 100 MB to 1 GB. Arranging the rows by day before the write does it for small days:

```python
(sales.repartition("day")
    .write.partitionBy("day").parquet("sales"))
```

If one day has 80 GB, that puts 80 GB into one task. Then use the rebalance hint. It also groups by day, and adaptive execution splits a large day into several files:

```python
(sales.hint("rebalance", "day")
    .write.partitionBy("day").parquet("sales"))
```

In my test, a day of 600 MB became eight files of 75 MB. The target is `spark.sql.adaptive.advisoryPartitionSizeInBytes`, 64 MB by default, so raise it if you want larger files.

And don't partition by a column with many values. Partitioning by customer gives at least one file per customer and day.

### Reruns and new data only

Reading three years to add one day is waste. An **incremental** job reads what's new and changes only the parts of the target that it touches.

Make the day a parameter, not "yesterday" computed inside the job:

```bash
spark-submit daily_sales.py --day 2026-03-14
```

Then the same command repairs an old day, and running it twice gives the same result. In Python, `date.today()` in the code makes both impossible.

Two kinds of target need two kinds of write. Facts that belong to a day are replaced by day, as above. Rows that change later, such as an order's status, need a `merge` by key, which needs a table format. The topic about idempotent loads in this track covers late rows and backfills in detail.

### How large should an executor be?

An executor has cores and memory, and its running tasks share the memory. So look at **memory per core**.

One huge executor per machine means long garbage collection, and a crash loses a lot. Many tiny ones hold many copies of each broadcast table. Four or five cores each is a common start.

Memory has a second part outside the Java heap, called **overhead**. Python processes live there. The default is 10% of the heap, and 40% for Python jobs on Kubernetes.

```text
spark.executor.cores     4
spark.executor.memory    16g     (heap)
overhead 0.4             6.4 GB  (Python on Kubernetes)
container                22.4 GB
heap for joins and sorts about 9.4 GB, 2.4 GB a task
```

When Kubernetes kills the container for its memory while the Java heap looks fine, the overhead was too small. Raise that number, not the heap.

## In practice

### A job that can be tested

Keep reading and writing at the edge. Put the rules into functions that take DataFrames and return one:

```python
def daily_revenue(payments, refunds):
    back = refunds.groupBy("payment_id").agg(F.sum("cents").alias("back"))
    return (
        payments.join(back, "payment_id", "left")
        .groupBy("day")
        .agg(F.sum(F.col("cents") - F.coalesce("back", F.lit(0)))
             .alias("cents"))
    )
```

The test needs no cluster and no files, only a local Spark and four rows:

```python
def test_two_refunds_do_not_double_the_payment():
    spark = SparkSession.builder.master("local[1]").getOrCreate()
    day = date(2026, 4, 3)
    payments = spark.createDataFrame(
        [(507, day, 5600), (508, day, 1000)],
        "payment_id int, day date, cents int")
    refunds = spark.createDataFrame(
        [(507, 1400), (507, 600)], "payment_id int, cents int")
    want = spark.createDataFrame([(day, 4600)], "day date, cents bigint")
    assertDataFrameEqual(daily_revenue(payments, refunds), want)
```

`assertDataFrameEqual` comes from `pyspark.testing` and ignores the order of rows. I also ran the test against a version that joins `refunds` directly, without adding them up first. It fails and prints the reason: the payment of 5,600 was counted once per refund.

```text
*** actual ***    Row(day=2026-04-03, cents=10200)
*** expected ***  Row(day=2026-04-03, cents=4600)
```

A test like this takes about ten seconds, mostly to start Spark. So share one session between all tests.

> [!NOTE]
> Spark 4.3 doesn't fully support pandas 3 yet and says so in a warning. In the test above, the import failed with pandas 3.1 and worked with 2.x. Pin `pandas<3` in Spark projects for now.

Tests on small rows check the rules. They don't find skew, bad files or memory problems. For those, run the job on one real day before each larger change, and compare row counts and sums with the last version.

### One file, please

Somebody wants one CSV, so the code ends in `coalesce(1)`. That was my plan with two ways to write one file:

| Ending | Tasks that read and filter |
| --- | --- |
| `coalesce(1)` | 1 |
| `repartition(1)` | 4, then 1 to write |

`coalesce` avoids a shuffle by putting the partitions together **before** the work. So the whole stage runs in one task, including the reading and filtering. `repartition(1)` adds a shuffle and keeps the earlier stage parallel. For a heavy job, use `repartition(1)`, and only for small results.

### What changed with Spark 4

Many jobs still run on 3.5, and interviewers ask about the move.

| Change | What you notice |
| --- | --- |
| ANSI mode is on (4.0) | Bad casts and overflows stop the job |
| Python UDFs use Arrow (4.2) | Faster, needs `pyarrow` and `pandas` |
| `VARIANT` type (4.0) | JSON in a compact form, without fixed columns |
| Declarative Pipelines (4.1) | You describe tables, Spark orders and runs them |
| Java 17 or later, Scala 2.13 | Old libraries must be replaced |

The first one is the one that breaks jobs. In Spark 3, a price of `'12,90'` became null in silence. Now:

```sql
select cast('12,90' as int)
```

```text
[CAST_INVALID_INPUT] The value '12,90' of the type "STRING"
cannot be cast to "INT" because it is malformed.
... Use `try_cast` to tolerate malformed input and return NULL
```

Where null is what you want, write `try_cast` and count the nulls. Don't switch ANSI mode off for the whole job: each row that stops the job now was a silent null before.

### Read the bill

The price is machines x time. Suppose a core costs 5 cents an hour, everything included:

```text
20 executors x 4 cores x 1.5 h  = 120 core hours = $6.00 a night
only 30% of that time in tasks  =  84 core hours paid for nothing
```

The second line is where money hides. Compare the total task time in the UI with cores x run time. Common reasons for idle cores: one skewed task at the end, too few partitions, a driver that lists files, or a notebook that somebody left open.

**Dynamic allocation** gives executors back when they're idle. It's off by default in plain Spark, and managed platforms often set it for you. An executor whose disk holds shuffle files that are still needed isn't given back, so expect less from it in the middle of a large join. Spot machines are cheaper and can disappear: use them for executors, never for the driver.

> [!SENIOR]
> Put the cost next to the use. A job for $6 a night is $2,190 a year. If a dashboard with two readers is the only user, the best tuning is a weekly schedule. Ask that before you spend three days on the join.

## Pitfalls and interview traps

> [!TRAP]
> **`mode("overwrite")` with `partitionBy` for one day.** It deletes all other days unless the mode is dynamic. Ask which default the job runs with. Some platforms and table formats behave differently.

> [!TRAP]
> **"We'll compact the small files later."** Later is a second job with its own failures, and until then every reader pays. Arrange the rows before the write first. Compaction is for streams, which must write often.

> [!TRAP]
> **`coalesce(1)` at the end of a heavy job.** It takes the parallel work away from the steps before it as well.

> [!TRAP]
> **Append in a job that is retried.** If the job fails after its write, in a later step, the scheduler starts it again and the rows are there twice. Replace a partition or merge by key, so that a second run changes nothing.

> [!TRAP]
> **Turning off ANSI mode to finish the upgrade.** It hides the bad rows again. Repair the casts that fail, with `try_cast` and a count.

## Interview questions

### Q1. In Spark, what does mode("overwrite") with partitionBy("day") delete?

By default, everything under the target path, also the days that aren't in my data. The setting is called `partitionOverwriteMode`, and `static` is its default.

With `dynamic`, Spark replaces only the partitions that appear in the new data. That's what most people expect. It has one gap: if a day now has no rows, it isn't in the data, so its old rows stay.

For a rerun of one day I prefer to name the partition, by writing to that day's folder or with a table format that replaces rows by a condition. Then the empty case works too. And I'd test the write on a copy first, because this mistake deletes data and shows a green job.

### Q2. A Spark job failed halfway through its write. Can you start it again?

It depends on how it writes, and I want the answer to be yes for each job.

With append, I can't be sure. If it failed before the final commit, nothing is visible yet. If it failed during or after it, rows from the first try are there and I'd get duplicates. With a static overwrite of a plain folder, I can start it again, but the old data is already deleted. So readers have nothing until it works.

With Iceberg or Delta, yes. A failed write never became the current version, so the table still shows the state before the job. If the job replaces a day or merges by key, the second run gives the same result as one run.

So I design it that way: the day is a parameter, the write is a replace or a merge, and the table format makes it visible in one step. Then a retry by the scheduler is safe at 3 am without me.

### Q3. Why does a Spark job write thousands of small files, and how do you fix it?

Because each task writes one file for each partition value that it has. 200 tasks with rows for all of 30 days make 6,000 files.

It hurts the readers. Each file must be listed and opened, and compression works badly on a few kilobytes. In a small test, 6,000 files took about 18 times as long to read as 30 files with the same rows.

I arrange the rows before the write, with `repartition` on the partition column, or with the rebalance hint if some days are very large. I also check the partition column: if a day has only 50 MB, monthly folders may be better. For streams that must write every minute, I plan a regular compaction, which table formats have as a command.

### Q4. What is wrong with this nightly Spark job?

```python
day = date.today() - timedelta(days=1)
orders = spark.read.parquet("orders").where(F.col("day") == day)
clean = orders.dropDuplicates(["order_id"])
clean.write.mode("append").parquet("orders_clean")
```

Two things break as soon as anything goes wrong. The day is computed inside the job, so I can't run it for last Tuesday. If it starts after midnight because of a delay, it takes the wrong day. And it appends, so a second run writes the day twice. `dropDuplicates` works inside one run and doesn't see rows that are already in the target.

I'd pass the day as an argument from the scheduler and replace that day in the target. Then a rerun is harmless.

I'd also ask about `dropDuplicates`: which row wins when two have the same id? Spark picks any. If the rows differ, I need a rule, such as the newest `updated_at`.

### Q5. How do you test a Spark job?

At three levels. The rules are functions that take DataFrames and return one. I test them with a local Spark session and a few rows each, for the cases that hurt: nulls, duplicates, two refunds for one payment, a missing partner in a join. `assertDataFrameEqual` compares the result.

Then the job as a whole, on a small sample of real, masked data: does it read, write and run twice with the same result?

And in production, checks on the output: the number of rows against the source, a sum against another system, no duplicate keys.

I don't try to test speed with small data. Skew and memory show only at real size, so before a large change I run one full day and compare plan and times with the old version.

### Q6. How do you choose the number and size of Spark executors?

I start with the work and not with the machines. If a stage has 1,000 tasks of one minute each and must be done in ten minutes, I need about 100 cores.

Then the shape: four or five cores in one executor, and memory by what the tasks need. If tasks spill, I give more memory per core, or make the partitions smaller, which is cheaper.

For Python I plan the overhead memory, because the Python processes live outside the Java heap. A container that is killed for memory while the heap looks fine is that case.

After that I measure: total task time divided by cores times run time. If the cores work only a third of the time, fewer cores may cost less and take nearly as long. I'd let executors come and go with dynamic allocation if the job has quiet parts.

### Q7. What breaks when a job moves from Spark 3.5 to Spark 4?

Mostly things that were silently wrong. ANSI mode is the default since 4.0: a cast of text that isn't a number, or an integer that overflows, now stops the job. In Spark 3 you got null or a wrong number.

I'd run the job in the new version on a copy, with the same input, and compare counts, sums and the number of nulls per column. For casts that should tolerate bad input, I use `try_cast` and report how many rows were affected.

Then the platform: Java 17 or later, Scala 2.13 only, so all extra libraries need a matching version. For Python, `pyarrow` and a pandas version below 3, since UDFs use Arrow by default from 4.2 on.

I'd move jobs one by one, small ones first, and keep the old runtime until the last one has run for some weeks.

### Q8. Why do teams put Iceberg or Delta under Spark instead of plain Parquet folders?

For the things that a folder can't do. A write becomes visible in one step, so readers never see half of it, and a failed job leaves the old version in place. Rows can be changed or deleted by key with `merge`. Two jobs can write at the same time, and one is told to try again in place of destroying the other's work. And I can look at the table as it was yesterday, which is worth a lot after a bad load.

The price is upkeep: old versions and small files must be cleaned up regularly, and someone runs the catalog that knows which version is current.

For a temporary folder between two steps of one job, plain Parquet is fine. For a table with a name that others read, I'd use a table format.

### Q9. How do you find out where a Spark job wastes money?

I compare what we pay for with what is used. Paid is cores times run time. Used is the total task time, which the Spark UI shows. If 30% is used, tuning a query is the second step.

The usual waste: one skewed task at the end while all other machines wait, a cluster that starts large for a small first step, or interactive clusters that nobody stops at night.

Then I look at the work itself: columns that nobody uses, a full read of three years to add one day, a `count()` for a log line that runs the plan again.

And I ask who reads the result. A job that runs every hour for a report that's opened on Mondays is the easiest saving. I'd bring a list with five jobs and their yearly cost, because usually a few jobs make most of the bill.

### Q10. At 6 am, finance reports that all sales before yesterday are missing. The nightly Spark job is green. What do you do?

First I stop the damage: pause the job and everything that reads from the table, so the hole isn't copied into other tables. I tell finance that the data is missing, that it's known, and when I'll report next.

Then I look at what's there. One day left in a partitioned folder looks like a static overwrite. I check last night's change to the job and its write mode.

Recovery depends on the storage. With a table format I go back to the version before the run, which takes minutes. With a plain folder I use the storage's older object versions, if they're switched on, or I run the job again for each day from the raw data.

Afterwards: dynamic mode or a named partition, a check that the number of days never falls, and a test that runs the job twice for one day. And a table format if this was a plain folder, because "delete first" is the deeper cause.

### Q11. Would you run Spark yourself on Kubernetes or buy a managed service?

With one or two data engineers, managed. The software is free, but someone has to build images, upgrade versions, tune the start of machines, keep logs and the history server, and answer at night. That's easily half a person.

Running it ourselves can make sense if the company already has a strong Kubernetes team, many Spark jobs with steady load, or rules about where data is processed. Then the markup of a managed service is real money.

I'd compare yearly cost with people included, and not only the price per core. I'd also keep the exit open: plain Spark code, an open table format in our own storage, and few features that exist only on one platform. Then the choice can be changed later, and I don't need to be right for ten years.

## Problem solving

### Problem 1: Safe rerun for a range of days

A bug made the days from 10 to 16 March wrong. The table `sales` is a folder of Parquet files, partitioned by day, with three years in it. The job takes `--day`. How do you repair the week without a moment in which the report has wrong or missing data, as far as a folder allows it?

#### Solution

1. **Fix the code and test the bug** with a small test that fails on the old version.
2. **Write to a new place first.** Run the job for the seven days into `sales_fix/day=...`.
3. **Compare** old and new per day: number of rows, sum of cents, and a few orders by hand. The days before and after serve as a control: run one of them too, and expect no difference.
4. **Tell the readers** that the week will change, and by how much.
5. **Replace the seven folders**, one after another, and keep the old ones under another name for some weeks.
6. **Run what depends on it:** monthly totals and other tables made from these days.

Between the first and the last folder, a report can still see a mix of old and new days. A folder can't do better. With a table format, step 5 is one commit for all seven days. If this happens more than once a year, that's the argument for moving the table.

### Problem 2: Size the job

A daily job reads 400 GB of Parquet, joins it with a table of 40 GB, and writes 100 GB. It should finish in 30 minutes. A test on a tenth of the data used 14 core hours of task time. How many cores do you ask for, and what do you check before you believe the number?

#### Solution

If the work grows in line with the data, the full job needs about 140 core hours. In half an hour that's 280 cores, if they all work all the time. They don't. With 70% real use it's 400 cores: 100 executors with 4 cores each.

What can make this wrong:

- **Joins don't always grow in line.** With ten times the data, partitions that fitted in memory may spill. Raise the shuffle partitions with the data: 400 GB in pieces of 150 MB is about 2,700.
- **Skew grows with the data.** The largest key is ten times larger too. Check the longest task in the test: one minute on a tenth can be ten minutes or more on the whole.
- **The write.** 100 GB in files of 500 MB is 200 files, so only 200 tasks write.

Then the question back: what is 30 minutes worth? With 100 cores it takes about two hours for the same core hours. If the report is read at 8 am and the data is ready at 2 am, the smaller cluster is easier to get, and nobody will notice.

## Recap

- `mode("overwrite")` with `partitionBy` replaces the whole folder by default. Use dynamic mode, or name the partition.
- Plain folders have no transaction: a failed overwrite can leave nothing. Table formats switch versions in one step.
- Files are tasks times partition values. Arrange rows by the partition column before the write.
- The day is a parameter. A second run must give the same result as one run.
- Think in memory per core, and remember the overhead for Python.
- Rules live in functions with DataFrames in and out, tested on a few rows in local mode.
- Spark 4 stops on bad casts. Use `try_cast` where null is wanted, and count.
- The bill is cores times time. Compare it with task time, and with who reads the result.
