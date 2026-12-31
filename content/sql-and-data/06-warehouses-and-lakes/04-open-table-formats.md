---
title: Open Table Formats
summary: "How Iceberg, Delta and Hudi turn a folder of files into a table with transactions: snapshots, the pointer swap that is a commit, deletes, time travel, catalogs, and the maintenance nobody plans for."
level: core
tags: [iceberg, delta-lake, lakehouse, snapshots, catalog]
checked: 2026-12-30
---

## Overview

A correction job rewrites six monthly Parquet files. It deletes the old ones, then writes the new ones. The numbers don't even change. A report that adds up the folder runs while the job is working:

```text
before the job      145,489,620
after file 1         24,918,326
after file 2         47,425,439
after file 3         72,344,063
after file 4         96,457,568
after file 5        121,375,581
after file 6        145,489,620
```

Five of these sums are wrong, and each one arrived without an error. If the job dies after file 3, the wrong sum stays. Writing the new files first doesn't help: then the old and new rows are counted together for a while.

The files are fine. What's missing is somebody who says **which files are the table at this moment**.

A **table format** is exactly that: a set of extra files that list the data files belonging to the table, for every version of it. **Apache Iceberg**, **Delta Lake** and **Apache Hudi** are the well-known ones. They give files in object storage what a database table has: transactions, a schema, deletes, and a history. Several engines can then work on the same table, which is why people call the result a **lakehouse**.

Interviewers ask how a commit works without a database server, what a delete really does, and what you must clean up.

## How it works under the hood

### A table is a pointer to a list

Data files never change. Every write adds files and creates a new list. A single pointer says which list is current. This is the tree of an Iceberg table:

```mermaid
flowchart TD
  C["Catalog: shop.orders points to metadata 3"] --> M["Metadata file: schema, snapshots"]
  M --> L["Manifest list of the newest snapshot"]
  L --> A["Manifest: data files, min and max"]
  A --> D1["Parquet file"]
  A --> D2["Parquet file"]
```

- The **catalog** knows the name of the table and the current metadata file.
- The **metadata file** (JSON) has the schema, the partitioning and the list of snapshots.
- A **snapshot** is the complete table at one moment. It points to a manifest list, which points to **manifests**.
- A **manifest** names data files with their row counts, partition values and column statistics.

A reader takes the pointer once and follows it down. Whatever is written meanwhile, its list stays the same. The report from the overview would have shown one sum.

The statistics in the manifests give a second advantage. The engine finds the files for a query without listing folders, and it can leave out files before it opens them.

### A commit is one swap

A writer works in four steps:

1. Read the current pointer, say version 3.
2. Write new data files. Nobody sees them.
3. Write new manifests and a new metadata file, version 4.
4. Ask the catalog: "Set the pointer to 4, **if it's still 3**."

Step 4 is one small atomic action, a compare-and-swap. If it succeeds, all changes become visible together. If the writer dies before it, the table hasn't changed, and some unused files lie around.

If another writer was faster, the pointer is already at 4 and the swap is refused. Then the writer looks at what the other one did. Two appends don't disturb each other, so it writes new metadata on top and tries again. Two deletes in the same file do, and one of them fails.

This is **optimistic concurrency**: nobody locks, and conflicts show at the end. It fits a few writers that commit every few minutes. Fifty writers that commit to one table every second would mostly repeat work.

### Two ways to delete a row

You can't cut a row out of a Parquet file. There are two answers:

| | Copy-on-write | Merge-on-read |
| --- | --- | --- |
| On delete | Rewrite each file that has a matching row, without it | Leave the file and note which rows are deleted |
| Write cost | High: one row may rewrite 512 MB | Low |
| Read cost | None | Each reader applies the notes |
| Good for | Rare changes, many reads | Frequent changes, streaming |

The notes have had several forms. **Position deletes** say "file 7, row 1,204". **Deletion vectors**, new in version 3 of the Iceberg format, are a bitmap per data file, at most one, so they stay quick to apply. **Equality deletes** say "everything where id = 501". They're cheap for a streaming writer, who doesn't have to look for the row, and expensive for readers, who must check all older rows against them.

In the Iceberg library, copy-on-write is the default for delete, update and merge. Delta has deletion vectors too.

Merge-on-read borrows time from the readers. Compaction pays it back: it rewrites data files with the deletes applied.

### Partitions without folders in the query

With plain folders, the person who writes the query must know that a column `month` exists. If they filter on `placed_at` alone, a simple reader opens everything.

Iceberg stores a rule: "partition by month of `placed_at`". You filter on `placed_at`, and the engine derives the month. This is called **hidden partitioning**. In a test with half a year of order lines:

```text
filter                      planned files
none                        6 files, 7,064 KB
placed_at >= '2026-12-01'   1 file,  1,165 KB
```

The rule can change. New data then follows the new rule, old files keep theirs, and queries work across both.

### Columns have numbers

In a folder of Parquet files, columns are matched by name. Rename one, and old files show null for the new name. Drop `price` and later add another `price`, and the old values come back from the dead.

Iceberg gives each column an ID and matches by it. Rename, drop, add and reorder change only metadata. Some type changes are allowed too, those that can't lose anything, such as int to long. All others need a new column or a rewrite.

### The catalog is the part that decides

The pointer must live somewhere that can do an atomic swap. For Iceberg that's a **catalog**: a service or a database with a line per table. Many of them speak the same protocol, the Iceberg REST catalog. Examples are Apache Polaris, AWS Glue and the open source Unity Catalog.

In open source Delta, the log lies in a folder beside the data, and a commit is the file with the next number. Newer versions can leave that to a catalog too.

So "open format" answers one question only: can other engines **read the files**? Ask also who may write, who holds the pointer, and where the rights are checked. A reader with direct access to the bucket goes around every rule in the catalog.

> [!SENIOR]
> The question that shows experience: "Which version of the format, and can all our engines read it?" In December 2026, Iceberg version 3 is ready in Snowflake and Databricks, but Amazon Athena can't read it, and new tables in the Iceberg library still start with version 2. An upgrade can't be undone.

## In practice

All of this runs on a laptop: `pip install "pyiceberg[pyarrow,sql-sqlite]"`, then `mkdir /tmp/lake` and run the code in `/tmp`. The catalog is a small SQLite file. The output is from version 0.12.

### Create a table and write twice

```python
import pyarrow as pa
from pyiceberg.catalog.sql import SqlCatalog

catalog = SqlCatalog(
    "local",
    uri="sqlite:///lake/catalog.db",
    warehouse="file:///tmp/lake",
)
catalog.create_namespace("shop")

schema = pa.schema([
    ("order_id", pa.int64()),
    ("email", pa.string()),
    ("cents", pa.int64()),
])
orders = catalog.create_table("shop.orders", schema=schema)

def rows(*values):
    names = ("order_id", "email", "cents")
    dicts = [dict(zip(names, v)) for v in values]
    return pa.Table.from_pylist(dicts, schema=schema)

orders.append(rows((101, "ana@example.com", 15900),
                   (102, "ben@example.com", 24900)))
orders.append(rows((103, "chloe@example.com", 5700),
                   (104, "ana@example.com", 8400)))
```

### Delete a customer and look at the history

```python
orders.delete("email = 'ana@example.com'")

for s in orders.snapshots():
    info = s.summary
    print(s.snapshot_id, info.operation.value,
          info["total-records"], "rows",
          info["total-data-files"], "files")
```

```text
9205443638595061974 append 2 rows 1 files
6164957163691906907 append 4 rows 2 files
1861300713000504397 overwrite 2 rows 2 files
```

The delete is an `overwrite`: Ana was in both files, so both were written again without her. That is copy-on-write.

### Time travel

Every snapshot is still a complete table:

```python
before = orders.snapshots()[1].snapshot_id
now = orders.scan().to_arrow()
old = orders.scan(snapshot_id=before).to_arrow()
print(sorted(now["order_id"].to_pylist()))
print(sorted(old["order_id"].to_pylist()))
```

```text
[102, 103]
[101, 102, 103, 104]
```

After a bad load, you compare the table with yesterday's version and set the pointer back. In Spark SQL it's `select ... from shop.orders version as of 6164957163691906907`.

It isn't a backup. Whoever can delete the bucket deletes all versions.

### What a delete leaves behind

Ana asked to be forgotten. Count the Parquet files that still contain her address:

```python
import pathlib

def files_with(text):
    found = pathlib.Path("lake").rglob("*.parquet")
    return sum(text in p.read_bytes() for p in found)

print(files_with(b"ana@example.com"))    # -> 2
```

Two old files hold her data, because the old snapshots need them. (A search in the raw bytes works on these tiny files. Large files are compressed, so there you'd read them with a Parquet reader.) The next step is to expire those snapshots:

```python
from datetime import datetime, timedelta

soon = datetime.now() + timedelta(minutes=1)
orders.maintenance.expire_snapshots().older_than(soon).commit()

orders = catalog.load_table("shop.orders")
print(len(orders.snapshots()), "snapshot left")
print(files_with(b"ana@example.com"), "files with Ana")
```

```text
1 snapshot left
2 files with Ana
```

Time travel is gone, and the files are still there. This version of PyIceberg removes the snapshot from the metadata only. Spark's `expire_snapshots` procedure deletes the files as well. The files that are left now belong to no snapshot. They're **orphans**, and another job has to find and remove them.

The manifests need the same care. They store the smallest and largest value of each column, and here her address is one of them.

The lesson holds for every tool: after a legal deletion, prove it in the storage and not with a `select`. The topic about privacy and access in data has the full list of places to clean.

### Two writers at once

Both loaded the same version of the table. First two appends, then two deletes of the same row:

```text
Commit failed due to a concurrent update, retrying ...
4 rows

Commit failed due to a concurrent update, retrying ...
ValidationException: Deleted data files were found
matching the filter ...
```

The appends don't conflict, so the second one was repeated by itself, and both rows are in the table. The second delete wanted to rewrite a file that no longer exists in the current version. It failed, and that's right: your job has to read the table again and decide.

### The maintenance plan

Snapshots, manifests and small files grow with every commit. Without maintenance, a table with a commit per minute gets 1,440 snapshots a day.

| Job | What it does | How often |
| --- | --- | --- |
| Compact data files | Many small files become few, deletes are applied | Daily for streaming tables |
| Expire snapshots | Ends time travel before a date, frees files | Daily, keep for example 7 days |
| Remove orphan files | Deletes files that no snapshot knows | Weekly, older than 3 days or more |
| Rewrite manifests | Shorter lists, faster planning | When planning gets slow |

Iceberg's library has a default age of 5 days for snapshots, but it expires them only when you run the job. Managed services do parts of this for you. Amazon S3 Tables, for example, compacts by itself and expires snapshots after 120 hours by default. Read what your service does before you add your own job or promise anybody a month of time travel.

### The formats side by side

| | Iceberg | Delta Lake | Hudi |
| --- | --- | --- | --- |
| Current state is in | Metadata tree, pointer in a catalog | Log of commits in a folder, or a catalog | Timeline of actions in a folder |
| At home in | Many engines | Spark and Databricks | Streams with upserts by key |
| Row deletes | Delete files, deletion vectors | Deletion vectors | Built around record keys |

They have moved close to each other. Delta can also write Iceberg metadata for its files, so that Iceberg readers can open them, for reading only. **DuckLake** takes another road: all metadata in an SQL database, only the data as Parquet.

So choose by your engines. If one platform does all the work, take its native format. If three engines must read and two must write, find the format that all of them support in the version you need, and test a write from each.

> [!NOTE]
> **Coming from mobile or backend:** it's Git for tables. Data files are blobs, a snapshot is a commit, the catalog's pointer is the branch name. A push is refused when somebody else pushed first, and old objects are cleaned up later.

## Pitfalls and interview traps

> [!TRAP]
> **Reading the folder directly.** `read_parquet('orders/data/*.parquet')` on an Iceberg or Delta table reads old versions and deleted rows too. The files in the folder aren't the table. Go through the catalog or the format's own reader.

> [!TRAP]
> **"DELETE removes the data."** It creates a new version without the rows. The bytes stay until snapshots are expired and files are removed. For a legal deletion, that difference is the whole task.

> [!TRAP]
> **Removing orphan files too early.** A running job has written files that aren't in any snapshot yet. A clean-up with an age of one hour deletes them, the job commits, and the table points to missing files. Choose an age longer than your longest write, with a margin of days.

> [!TRAP]
> **No maintenance at all.** The table works for months. Then planning a query takes longer than running it, and storage is several times the size of the live data. Plan compaction and expiry on day one.

## Interview questions

### Q1. What problem does a table format such as Iceberg solve?

A folder of Parquet files has no notion of "the current table". While a job replaces files, readers see half of the change. If it crashes, the half stays. Two writers overwrite each other, and the schema is whatever each file says.

A table format adds metadata that lists exactly which files belong to each version, and a commit that switches from one version to the next in one step. That gives atomic writes, consistent reads, one schema, row deletes and time travel. The metadata includes statistics per file, so engines also plan faster than by listing folders.

The price is work that a database does by itself: compaction, expiring old snapshots, and a catalog to run. For a few files that one job replaces once a night, I wouldn't bother.

### Q2. How can a commit be atomic on object storage?

The writer prepares everything first: data files, manifests and a new metadata file. None of it is visible, because no reader knows these files. Then it changes one thing, the pointer to the current metadata. That change is a compare-and-swap in the catalog: set it to the new version, if it's still the version I started from.

Readers take the pointer at the start and follow it, so they see the old version or the new one, never a mix.

If the swap is refused, somebody else committed. The writer checks whether the changes conflict. Two appends don't, so it rebuilds the metadata and tries again. Two changes to the same file do, and one fails. In classic open source Delta the same role is played by creating the next numbered log file, which must succeed for one writer only.

### Q3. Copy-on-write or merge-on-read: how do you decide?

I look at how often rows change and how often the table is read. Copy-on-write rewrites each affected file at once. A delete of one row can rewrite hundreds of megabytes, but readers have no extra work. That suits a table with a nightly correction and dashboards all day.

Merge-on-read writes a small note about deleted rows. The write is quick, and each reader has to apply the notes. That suits changes arriving every few minutes from a source database. It needs compaction on schedule, because reads get slower with every commit.

Equality deletes are the extreme case: cheapest for the streaming writer, most expensive for the reader. Deletion vectors in Iceberg version 3 keep reads quicker. Before I use them I check that every engine that reads the table supports that version.

### Q4. A customer must be erased from an Iceberg table. What are the steps?

First the delete itself, which creates a version without the rows. If the table uses merge-on-read, the old data files still contain them, so I rewrite those files with the deletes applied.

Then I expire all snapshots from before the delete. Until then anyone can travel back and read the customer. Some tools only remove the entries and leave the files, so I check. After that I remove orphan files, from failed jobs for example, and I look at the bucket: versioning may keep deleted objects for some more weeks.

I prove the result by reading the files that are left in the storage, metadata included, not by a query on the table. And this is only one table. The raw files, exports, backups and other systems need the same. If such requests are frequent, I'd keep personal data in one small table and only a key everywhere else.

### Q5. What is wrong with this maintenance schedule?

```text
every hour:   remove orphan files older than 1 hour
every month:  compact data files
never:        expire snapshots
```

The first line can destroy the table. A job that runs for two hours has written files that no snapshot lists yet. The clean-up sees unknown files older than an hour and deletes them. Then the job commits, and the table refers to files that are gone. I'd use several days, and longer than the longest job.

Monthly compaction is too rare for a table that gets data every few minutes. A commit every five minutes makes more than 8,000 small files a month. I'd compact closed partitions daily.

Without expiring snapshots nothing is ever freed. Each compaction even adds storage, because the old files stay for old snapshots. Deleted personal data stays readable too. I'd expire daily and keep about seven days for repairs.

### Q6. What is time travel good for, and what isn't it?

It's good for repairs and explanations. After a bad load I compare the table with the version from yesterday and roll back in seconds, because only the pointer changes. I can also run a report on Monday's version to explain Monday's number.

It isn't a backup. All versions are in the same bucket with the same rights. A wrong script or an attacker removes them together. For that I need a copy in another account.

It also isn't a history of business facts. It shows what the table contained and not what was true at the time, and it ends when snapshots expire. If the business needs last year's address of a customer, I model that with valid-from and valid-to columns.

### Q7. What does the catalog do, and why do people argue about it?

It maps a table name to the current metadata file and performs the atomic switch at each commit. So it's the place that decides which version is true. Without it, two engines could each believe in their own.

Catalogs also handle permissions and credentials for the storage. That's why vendors care. The files may be open, but if only one vendor's catalog can commit, I depend on that vendor.

I'd check: does it speak the Iceberg REST protocol, which engines can write through it, how are rights enforced for all of them, and how do I move the tables out? Two catalogs must never both commit to one table. One owns it, others may register it read-only.

### Q8. How do partitions in Iceberg differ from Hive-style folders?

With Hive-style folders the partition is a separate column that the writer calculates and the query must name. If someone filters on the timestamp and forgets the month column, the reader may open everything.

Iceberg stores the partition as a rule on a column, such as the day of `placed_at`. Writers and readers both derive it, in UTC, so a plain filter on the timestamp is enough. The metadata holds the value for each file, and folder names don't matter.

The rule can also be changed. When we grow from monthly to daily partitions, only new data uses days. Old files keep their months until I rewrite them. Partitioning a small table by hour still makes tiny files, though.

### Q9. Would you move an existing warehouse to a lakehouse with open tables?

Only with a reason that I can name. Good ones: several engines need the same data and we copy it between them today; data science reads the tables with Spark or Python; storage and exports cost a lot; or we want to be able to change the engine.

I'd start with one large table that two teams use, in a format that both engines support for the operations we need. I'd measure query time and cost against the native table. And I'd count the new work that the vendor did before: compaction, expiry, a catalog, permissions in two places. It needs an owner.

If one warehouse does everything and the team is three people, I'd stay. There's a middle way too: keep the warehouse and store only the shared tables as Iceberg.

### Q10. Queries on an Iceberg table became slow over three months, with the same amount of data. What do you check?

I start with the table's own metadata, which can be queried: number of data files and their average size, number of delete files, number of snapshots, and size of the manifests.

Many small files point to frequent commits without compaction. Many delete files point to merge-on-read without compaction. If the time is lost before reading starts, planning is slow, and the manifests need rewriting, or there are far too many partitions. If files are large and few and it's still slow, the data may no longer be sorted by what people filter on, so nothing is skipped.

I also look at the writer. A commit every ten seconds makes 8,640 a day. Every five minutes is often fresh enough and makes 288.

I'd run compaction once by hand and measure the same query again. If it helps, the job goes into the schedule.

### Q11. Two pipelines write to the same table and one keeps failing with commit conflicts. What do you do?

I first see what they do. Appends from both are normally no problem: the second one repeats its commit on top of the first. Conflicts come from updates, deletes, merges and compaction that touch the same files.

Then I'd make them touch different files. If each pipeline changes its own partition and the condition says so, the engine can see that they don't overlap. Compaction should leave out the partitions that are being written at the moment, for example today's.

If both really change the same rows, I'd ask why. Often it's better to let each write to its own table and to build the final one in a single job. Retrying is fine when conflicts are rare, but a job that repeats after a conflict must read the table again, not write its old result.

### Q12. When would you choose plain Parquet files and no table format?

When there's one writer, the data is replaced as a whole, and nobody needs to change single rows. A nightly export for a partner, a frozen training set, or an archive are examples.

I'd still avoid half-visible results. The job writes into a new folder with a run id, checks it, and then changes one small thing that readers use: a view, or a file that names the current folder. That's the pointer of Iceberg in a very simple form.

I'd switch when a second writer appears, when somebody asks for corrections of single rows, or when the schema starts to change. Iceberg and Delta can take over existing Parquet files without rewriting them.

### Q13. Iceberg or Delta Lake: how do you choose?

By the engines that must read and write the table, because the two do nearly the same job today. Both have atomic commits, time travel, schema changes and deletion vectors.

If the company works in Databricks, I take Delta. It's the native format there, and Iceberg metadata can be written beside it for others that only read. If Snowflake, Spark, Flink and Athena must share tables, I look at Iceberg first, because it was made for many engines and has a common catalog protocol.

Then I test the exact version. Can each engine read tables with deletion vectors, and which ones can write? I also ask who runs the catalog and the maintenance.

## Problem solving

### Problem 1: Make the folder safe without a table format

The correction job from the overview must stay with plain files for now. Change it so that no reader ever sees half of it. Readers run this query through a DuckDB view named `revenue`.

#### Solution

Write into a new folder, check it, then switch the view. One statement is the commit.

```python
import pathlib
import uuid
import duckdb

db = duckdb.connect("reports.duckdb")
pathlib.Path("revenue").mkdir(exist_ok=True)

def publish(select_sql, expected_rows):
    folder = f"revenue/run={uuid.uuid4().hex}"
    db.execute(f"""
        copy ({select_sql}) to '{folder}'
        (format parquet, partition_by (month))
    """)
    path = f"{folder}/*/*.parquet"
    found = db.execute(
        f"select count(*) from read_parquet('{path}')"
    ).fetchall()[0][0]
    if found != expected_rows:
        raise ValueError(f"{found} rows, not {expected_rows}")
    db.execute(f"""
        create or replace view revenue as
        select * exclude (run)
        from read_parquet('{path}')
    """)
```

A crash before the last statement leaves a folder that nobody reads. `select_sql` comes from our own code and never from a user, since it's pasted into the statement.

DuckDB reads `run=...` as a column, so the view leaves it out. It also lets only one process open the file for writing, and no other process can read it then. So open the connection just for the switch.

What's still open: old folders must be deleted, but only when no query uses them. And of two jobs at once, the later one wins. Clean-up and conflicts are what a table format takes care of.

### Problem 2: Calculate the storage

A table has 1 TB of live data in 2,000 files of 512 MB. Every night a job corrects about 200 rows, spread at random over the table. It uses copy-on-write. Snapshots are kept for 30 days. How much storage do you pay for, and how would you change it?

#### Solution

200 random rows hit about 190 different files. Take 190 x 512 MB = about 95 GB, written again every night.

The old versions stay for 30 days: 30 x 95 GB = 2.85 TB. With the live 1 TB, that's nearly 4 TB for 1 TB of data, plus the compute for writing 95 GB to change 200 rows.

Options:

1. **Shorter history:** 7 days in place of 30 gives 7 x 95 = 665 GB of old versions. Ask who uses day 30.
2. **Correct in one place:** if the corrections are mostly about recent orders and the table is partitioned by month, they hit few files. "Spread at random" deserves a check.
3. **Merge-on-read:** the nights write only small delete files and one file with corrected rows. But calculate the weekly compaction: 1,400 random rows hit about 1,000 files, so it rewrites 500 GB, against 665 GB for seven nights.

I'd begin with 1, because it's one setting, and look at the data for 2 before I change the write mode.

## Recap

- A table format says which files are the table, for every version. The data files never change.
- A commit is one atomic swap of a pointer in the catalog, under the condition that nobody else was faster.
- Appends at the same time are repeated automatically. Changes to the same files conflict.
- Copy-on-write makes writes expensive, merge-on-read makes reads expensive until you compact.
- A delete creates a new version. The bytes go only after snapshots expire and files are removed. Check the storage.
- Time travel is for repairs and comparisons. It's no backup.
- Plan maintenance on day one: compaction, expiry, orphan files with an age of days.
- Never read the folder of a managed table directly.
- "Open" depends on format version, engine and catalog. Test reading and writing from each.
