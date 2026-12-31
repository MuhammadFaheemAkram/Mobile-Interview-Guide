---
title: MVCC, Vacuum and Bloat
summary: "Why an update writes a second row, who removes the first one, and what stops the cleaning: row versions, HOT updates, autovacuum, long transactions and wraparound."
level: senior
tags: [postgres, mvcc, vacuum, bloat, operations]
checked: 2026-12-30
---

## Overview

A ticket says "make room in the event table". Somebody deletes the oldest 90% of the rows, checks the size before and after, and thinks the command failed:

```text
 rows      | size in bytes
 2,000,000 |   136,609,792

DELETE 1800000

 rows      | size in bytes
   200,000 |   136,609,792
```

Nothing failed. Not one byte came back, and a `count(*)` over the 200,000 rows that are left still reads all 16,667 pages. A **page** is the 8 kB block in which Postgres stores rows and moves them between disk and memory.

The reason is the most important design decision in Postgres. It never changes a row in place. An `UPDATE` writes a new copy of the row, a `DELETE` writes a mark on the old one, and the old copies stay until a cleaner comes. Other sessions may still need them.

This gives you readers that never wait for writers. It also gives you rubbish:

- **MVCC** (multi-version concurrency control) is the name of the method: several versions of a row live at the same time.
- **Vacuum** is the cleaner. It makes the space of dead versions usable again.
- **Bloat** is the space that is lost when the cleaner comes too late.

Interviewers start with "what happens on disk when you update a row?" and go on to an incident: a small table that gets slower every hour, or a warning about transaction ids. The Transactions, Isolation and Locking topic in the Python track has MVCC in ten lines. This page opens the file and looks.

## How it works under the hood

### An update writes a second row

Every example runs on Postgres 18. The shop Tarn gets a small table with the number of pieces on the shelf. Every table has hidden columns, and three of them show the versions:

```sql
select
  ctid,
  xmin,
  xmax,
  product_id,
  on_hand
from stock
where product_id in (1, 3);

update stock
set on_hand = 9
where product_id = 3;
```

The same `select` before and after the update:

```text
 ctid  | xmin  | xmax | product_id | on_hand
 (0,1) | 64792 |    0 |          1 |      10
 (0,3) | 64792 |    0 |          3 |      10

 (0,1) | 64792 |    0 |          1 |      10
 (0,7) | 64793 |    0 |          3 |       9
```

- `ctid` is the address: page 0, slot 7. The row **moved** from slot 3.
- `xmin` is the number of the transaction that made this version.
- `xmax` is the number of the transaction that ended it, or 0.

The old version is still there. The extension `pageinspect` shows the raw page:

```text
 slot | t_xmin | t_xmax | t_ctid
    3 |  64792 |  64793 | (0,7)
    7 |  64793 |      0 | (0,7)
```

Slot 3 says "made by 64792, ended by 64793, my successor is slot 7".

### Who sees which version

A **snapshot** is a small list that a query takes at its start: which transactions count as finished. It doesn't copy any data. For every version it meets, the query asks two questions:

```mermaid
flowchart TD
  A["Row version"] --> B{"xmin committed in my snapshot?"}
  B -->|no| X["Skip it"]
  B -->|yes| C{"xmax committed in my snapshot?"}
  C -->|yes| X
  C -->|no| V["Visible"]
```

My own changes count as finished for me. A version whose creator rolled back is never visible, so a rollback in Postgres is very cheap: nothing is undone, the number is just marked as aborted. The rubbish of the failed attempt stays behind like any other.

A version is **dead** once the transaction that ended it has committed, or the one that made it has failed. It may be removed only when no snapshot that still exists could see it. That gap will matter below.

### What vacuum does

Vacuum works through the table in this order:

1. Read the pages that changed. A tiny file, the **visibility map**, says which pages hold only rows that everybody can see, and those are skipped.
2. Collect the addresses of dead versions.
3. Go through the **indexes** and remove the entries that point to them.
4. Mark the slots as free, and write the page into the **free space map**, where the next insert looks for room.
5. Mark clean pages in the visibility map. An index-only scan needs that mark, or it must look at the table after all: the same 2,000 rows cost 4,014 page visits before a vacuum and 14 after it.

It runs beside normal work: reads and writes go on, only a schema change on that table has to wait. After it, the table from the opening is as large as before, and 89.7% of it is free:

```sql
select
  tuple_count,
  dead_tuple_count,
  free_percent
from pgstattuple('event_log');
```

The function comes from the extension `pgstattuple`:

```text
 tuple_count | dead_tuple_count | free_percent
      200000 |                0 |         89.7
```

I inserted 500,000 new rows then. The table stayed at 130 MB, because they went into the holes.

Plain vacuum gives space back to the operating system in one case only: when the pages at the **very end** of the file are empty and it can have the table alone for a moment, it cuts them off. Deleting the oldest rows empties the beginning, so nothing can be cut.

| Command | Frees space for | Blocks |
| --- | --- | --- |
| `vacuum` | New rows of this table | Schema changes |
| `vacuum full` | The disk: writes a new file | Everything, reads too |
| `repack (concurrently)`, since 19 | The disk | A short moment at the end |
| `analyze` | Nothing, it renews statistics | Schema changes |

### HOT: the update that skips the indexes

A moved row has a new address, so every index on the table needs a new entry, even an index on a column that didn't change.

There is a shortcut. **HOT** (heap-only tuple) leaves the indexes alone: they point to the old slot, and the chain inside the page leads to the new one. It needs two things:

- No column that any index uses has changed. Columns in the `where` part of a partial index count too. BRIN indexes don't count.
- The new version fits into the **same page**.

Dead parts of such a chain can be removed by any later query that visits the page, without vacuum. I updated every one of 20,000 rows once, in ten rounds, changing only the column `seen_at`:

| Table | HOT updates | Size of the indexes |
| --- | --- | --- |
| Primary key only | 17,428 of 20,000 | 456 kB, no growth |
| Extra index on `seen_at` | 0 | Grew from 608 to 1,392 kB |
| Primary key, `fillfactor` 70 | 20,000 | 456 kB, no growth |

`fillfactor = 70` tells inserts to leave 30% of each page empty, so there is usually room for the next version. The table starts about 40% larger. That pays only for tables with many updates.

### When autovacuum starts

You rarely run vacuum by hand. A background process checks every table once a minute and starts a worker when enough rows are dead:

```text
50 + 0.2 x rows in the table
(since Postgres 18, never more than 100,000,000)

    10,000 rows ->      2,050 dead rows
10,000,000 rows ->  2,000,050 dead rows
```

So the default lets every fifth row be rubbish. For a large, busy table that is late, and the vacuum that finally runs has a lot to do. Give such a table its own settings:

```sql
alter table basket set (
  autovacuum_vacuum_scale_factor = 0.01,
  autovacuum_vacuum_threshold = 1000
);
```

Tables that only get inserts are vacuumed too, for the visibility map and for the old transaction numbers below. The whole server shares three workers by default, and one giant table can keep one of them busy for hours.

### What stops the cleaning

Vacuum may remove a version only if **no open transaction could still see it**. The oldest snapshot sets the limit for the whole database, even if that session never reads your table.

I opened a repeatable read transaction on `customers`, updated 50,000 rows of `basket` in another session, and ran `vacuum (verbose)`:

```text
... 0 removed, ...
... 50000 are dead but not yet removable
```

"Not yet removable" is the line to look for. After the transaction ended, the same command removed all 50,000. Four things hold the limit back:

- A long query or a long `repeatable read` transaction, for example an export.
- A session that has written something and then sits "idle in transaction".
- A replica that reports its own oldest query (`hot_standby_feedback`). If it has a replication slot, the limit stays even after the replica is gone.
- A prepared transaction (two-phase commit) that nobody finished. The feature is off by default.

A detail most people get wrong: in read committed, a session that has only **read** and is idle holds nothing back, because its snapshot ended with the statement. I tested it, and vacuum removed everything. It still keeps its table lock, and that can block a migration.

### Transaction numbers run out

`xmin` has 32 bits. Postgres compares the numbers in a circle: about two billion are "older than me" and two billion "newer". If a row kept its number for more than two billion transactions, it would suddenly lie in the future and disappear.

So vacuum **freezes** old rows: it marks them as "visible to everybody, ignore the number". The age of a table is the age of its oldest number that isn't frozen.

| Age | What happens (defaults) |
| --- | --- |
| 200 million | A forced autovacuum, even if autovacuum is off |
| 1.6 billion | Vacuum drops its brakes and skips the indexes |
| About 2.1 billion, 3 million before the end | No new numbers: writes fail, reads work |

Warnings start in the log 40 million numbers before the end, since 19 already 100 million before. You get there only if something blocks the cleaning for weeks: a dead slot, an old transaction, a vacuum that somebody kills every night.

> [!SENIOR]
> The way out is dull: end what holds the limit back, then run a plain `vacuum`. Not `vacuum full`, and not single-user mode, which old articles recommend. Monitoring `age(datfrozenxid)` with an alert at 500 million makes the topic boring for good.

## In practice

### Three queries for the daily check

Which tables carry rubbish?

```sql
select
  relname,
  n_live_tup as live,
  n_dead_tup as dead,
  last_autovacuum::time(0) as cleaned
from pg_stat_user_tables
order by n_dead_tup desc
limit 3;
```

`n_dead_tup` is an estimate. For an exact number use `pgstattuple`, which reads the whole table, or `pgstattuple_approx`, which skips clean pages.

Who holds the cleaning back?

```sql
select
  pid,
  application_name as app,
  state,
  age(backend_xid) as xid_age,
  age(backend_xmin) as xmin_age
from pg_stat_activity
where backend_xid is not null
  or backend_xmin is not null
order by greatest(
  age(backend_xid), age(backend_xmin)
) desc;
```

```text
 pid | app        | state               | xid_age | xmin_age
 618 | export-job | idle in transaction |       2 |
```

The list also holds your own query and others that run right now, which I cut. Look at both columns. A session that has written and is idle shows an `xid_age` and an empty `xmin_age`, so the many scripts that read only `backend_xmin` miss it. Slots are in `pg_replication_slots`, with their own `xmin`.

How far are we from wraparound?

```sql
select
  datname,
  age(datfrozenxid) as age
from pg_database
order by age desc;
```

### One open transaction against a small queue

This is the classic incident, small enough for a laptop. A table holds jobs, and about 20 are ready at any time. Workers take the first one, over a partial index:

```sql
select id
from jobs
where state = 'ready'
order by id
limit 1;
```

I worked off 5,000 jobs, ran vacuum, and counted the pages that this query reads. Then I did the same while another session kept one repeatable read transaction open:

| Jobs done | Pages, normal | Pages, transaction open |
| --- | --- | --- |
| 5,000 | 2 | 92 |
| 10,000 | 2 | 160 |
| 15,000 | 2 | 227 |

The query walks over all the finished jobs that nobody can remove. The plan is perfect, and the time goes up with every job. When I ended the transaction and vacuumed, the query was back at 2 pages.

### Getting the space back

First ask whether you need it back. A table that will fill up again next month can keep its holes. If you do:

- On Postgres 19: `repack (concurrently) event_log`. It builds a compact copy while people work and swaps at the end. On a table with 90% deleted rows it went from 75 to 7.7 MB, while another session made 247 updates. The slowest of them took 0.12 seconds. It needs a primary key and free disk for the copy.
- On 18 and older: the extension `pg_repack` does the same job from outside. `vacuum full` blocks even a `select`, so it's for a maintenance window. It took the event table from 130 to 13 MB.
- For a bloated index alone: `reindex index concurrently`.

For data that you throw away by age, avoid the delete altogether. With one partition a month, "remove January" is a `drop table` that takes a moment and leaves nothing to clean.

### The same in MySQL

InnoDB (the storage engine of MySQL) changes the row **in place** and writes the old values to a separate area, the **undo log**. A reader with an older snapshot follows a pointer and rebuilds the old version.

| | Postgres | MySQL InnoDB |
| --- | --- | --- |
| Old versions | In the table | In the undo log |
| Cleaner | Vacuum | Purge threads |
| Index entries on update | All, unless HOT | Only for changed columns |
| Rollback | Instant | Has to undo the work |
| Long transaction | Table and indexes grow | Undo log grows |

The weak point is the same. With one snapshot open, 3,000 updates of one row in MySQL 8.4 left a history of 3,001 undo entries. It can only shrink after that transaction ends.

## Pitfalls and interview traps

> [!TRAP]
> **"Vacuum shrinks the table."** It makes the space free for new rows of the same table. The file gets smaller only if its last pages are empty. For the disk you need a rewrite.

> [!TRAP]
> **"Autovacuum costs I/O, so we switched it off."** The rubbish and the old numbers pile up, and one day a forced vacuum starts anyway, with months of work, usually on the busiest day. Tune it to run more often and do less each time.

> [!TRAP]
> **"xmax is set, so the row is deleted."** It can come from a transaction that rolled back, or from a row lock. After a rolled-back update I saw a living row with `xmax` 64794.

> [!TRAP]
> **Adding an index on a column that changes all the time.** `updated_at` and `last_seen` are the usual ones. Every update of the row now writes to every index, and HOT is gone for the table.

## Interview questions

### Q1. What happens on disk when you update one column of a row in Postgres?

Postgres writes a complete new version of the row, with my transaction number as its creator, and marks the old version as ended by me. The old one stays in the page. A very large value that didn't change isn't copied: it lives in a side table, and the new version points to the same place.

Then come the indexes. The new version has a new address, so each index gets a new entry, also the ones on columns I didn't touch. The exception is a HOT update: no indexed column changed and the page has room, so the indexes stay as they are.

All of it goes to the write-ahead log. And later vacuum has to remove the old version and its index entries. So "one small update" can be five or ten writes, and the number of indexes decides.

### Q2. What is the difference between VACUUM, VACUUM FULL and ANALYZE?

`VACUUM` removes dead row versions and makes their space usable for new rows. It runs beside reads and writes and normally doesn't shrink the file.

`VACUUM FULL` writes the table into a new, compact file. It gives space back to the disk, but it needs room for the copy and locks out everybody, readers too, until it's finished. On a big production table that is an outage. Postgres 19 has `REPACK (CONCURRENTLY)` for this, and before that there is the `pg_repack` extension.

`ANALYZE` has nothing to do with space. It samples the table and renews the statistics that the planner uses for its row estimates.

Autovacuum does the first and the third for me. I use the second only as a repair.

### Q3. You delete 90% of a table and the database is not one byte smaller. Why, and what do you do?

`DELETE` only marks the rows. Vacuum then makes the space reusable inside the table, but the file keeps its length, unless the empty pages are at its end. So the disk sees no change, and a full scan still reads all the pages.

What I do depends on the future. If the table grows back, I leave it: new rows fill the holes. If the space is needed or full scans matter, I rewrite the table online, with `REPACK (CONCURRENTLY)` on 19 or `pg_repack` before. I check first that there is room for a second copy.

And I ask why we delete so much at once. If old data leaves every month, partitions by month turn the delete into a `DROP TABLE`, which gives the space back at once and leaves nothing to vacuum.

### Q4. What is a HOT update, and how do you get more of them?

HOT stands for heap-only tuple. The new row version is put in the same page as the old one and the indexes aren't touched. They still point to the old slot, and a short chain in the page leads to the new version. That saves the index writes, and dead versions in the chain can be removed by any query that visits the page.

There are two conditions: no column used by an index changed, and there is room in the page.

I compare `n_tup_hot_upd` with `n_tup_upd` in `pg_stat_user_tables`. If the share is low on a busy table, I look for an index on a column that changes all the time and ask whether anyone needs it. If the pages are full, I lower the `fillfactor`, for example to 80, so each page keeps some free room.

### Q5. Why can one forgotten transaction make a whole database slow?

Vacuum may only remove versions that nobody can still see. The limit is the oldest snapshot, or the oldest transaction that has written something, whichever tables it touches. If an export has been open since the morning, every version that died since then stays, in all tables.

Tables with many updates suffer first: queues, counters, sessions. Their queries read page after page of dead rows. The plans look right, but each execution touches more and more pages.

I find it in `pg_stat_activity` by the age of `backend_xmin` and `backend_xid`, and I also look at replication slots. I end it, and vacuum catches up.

To prevent it: `idle_in_transaction_session_timeout` for the application, long reports on a replica or in small pieces, and an alert on the oldest transaction, say at 15 minutes.

### Q6. When does autovacuum run, and what would you change for a table with 200 million rows?

It checks once a minute. A table is due when its dead rows pass 50 plus 20% of its rows. For 200 million rows that is 40 million dead ones. By then the table is noticeably fatter, and the vacuum has a very long run with a lot of I/O.

I'd set `autovacuum_vacuum_scale_factor` to 0.01 for this table, so it starts at about 2 million. The vacuums come more often, and each one is short, since clean pages are skipped. I'd lower the analyze factor as well if the plans depend on fresh data.

Then I'd check that it finishes. If it runs for hours, the brakes are too tight: I'd lower `autovacuum_vacuum_cost_delay` or raise the cost limit. Many indexes also make it slow, because each vacuum goes through all of them.

### Q7. Explain transaction ID wraparound to a colleague who has never heard of it.

Each writing transaction gets a number, and each row version remembers the number that made it. The numbers have 32 bits and are compared in a circle, so only about two billion can count as "in the past". A row older than that would look as if it came from the future, and become invisible.

To avoid it, vacuum freezes old rows: it marks them as visible to everybody, and their number doesn't matter any more. If a table gets 200 million transactions behind, Postgres starts a vacuum for it even if autovacuum is switched off.

It becomes an incident only when something stops the vacuum for a long time. Then Postgres first warns in the log and finally refuses new writes, to protect the data. Reads still work. The cure is to remove the blocker and run a plain `VACUUM`. I'd have an alert long before, on `age(datfrozenxid)`.

### Q8. What is wrong with this Postgres configuration?

```ini
autovacuum = off
idle_in_transaction_session_timeout = 0
max_slot_wal_keep_size = -1
# cron, every night at 02:00:
# vacuumdb --all --full
```

Autovacuum is off, so nothing cleans during the day. Statistics get old too, because it also runs `ANALYZE`, and plans go wrong after big changes.

In its place there is a nightly `VACUUM FULL` of everything. It locks each table completely while it copies it, so a shop has an outage every night. It writes the whole database again, all of it also to the write-ahead log and to the replicas. And the tables grow again the next morning, because a freshly packed table has no free room for updates.

A session idle in a transaction may stay for ever, and that stops even a good vacuum. A dead replication slot may keep log files until the disk is full.

I'd switch autovacuum on with lower factors for the busy tables, delete the cron line, set the idle timeout to a minute or so, and give the slots a size limit.

### Q9. How do you measure bloat, and when do you act?

I start with cheap numbers: `n_dead_tup` against `n_live_tup`, and when autovacuum last ran. They show whether cleaning keeps up now.

They don't show old damage, because free space isn't dead rows. For that I use the extension `pgstattuple`: `free_percent` for a table, and `pgstatindex` for a B-tree. The first reads the whole table, so on a big one I use the approximate version or a quiet hour.

Some free space is healthy: updates need it. I don't act on a number alone, like 30% free. I act if scans or index lookups read clearly more pages than the rows need, or if the disk is a problem. And I fix the reason first. A rewrite without that is back to the same size in a few weeks.

### Q10. A job queue table has 200 ready rows and gets slower every hour. How do you go about it?

Few live rows and growing time sounds like dead versions. I run `EXPLAIN ANALYZE` on the query that takes the next job and look at the buffers. If a query for one row reads thousands of pages, it is walking over dead entries.

Then I ask why vacuum doesn't remove them. `VACUUM VERBOSE` on the table answers it in one line: "dead but not yet removable" means somebody holds the limit back. I look in `pg_stat_activity` for the oldest transaction, and at the replication slots. Usually it's an export, or an application that waits for a web service inside a transaction. I end it, vacuum by hand, and the queue is fast again.

If vacuum could remove everything but came too rarely, I set lower thresholds for this one table.

> [!SENIOR]
> Then the design question: does this queue have to share a database with four-hour reports? Move the reports to a replica that doesn't send feedback, or cut them into short transactions. Otherwise the next export brings the incident back.

### Q11. How does MVCC in MySQL differ from Postgres, and when does it matter?

Both keep old versions so that readers don't block writers. Postgres keeps them in the table itself, and vacuum removes them later. InnoDB updates the row in place and puts the old values into an undo log, from which a reader rebuilds what it needs.

So in MySQL an update touches only the indexes whose columns changed. That helps tables with many indexes and many updates. In return a big rollback takes long, because the changes really have to be undone. In Postgres it is instant.

Both suffer from long transactions. In one the tables grow, in the other the undo log. I'd never choose between them for this reason alone. But it tells me what to monitor: dead rows and bloat here, history length there.

### Q12. The team wants to turn autovacuum off because it is always running and uses disk. What do you say?

I'd first ask what is slow because of it. "Always running" is normal on a busy database: it's the other half of every update.

Then I'd look at which tables it works on and why it doesn't finish. A frequent reason is an old transaction: vacuum starts, may remove nothing, and starts again a minute later. That is a lot of reading for no result, and the cure is to end the transaction. Another reason is a giant table with many unused indexes. Dropping them helps vacuum and every write.

If it really competes with users, I can slow it down with the cost settings, but only as far as it still keeps up. Switching it off just moves the work: scans read dead rows, plans get worse, and at 200 million transactions a forced vacuum starts at a time I didn't choose.

## Problem solving

### Problem 1: The column that made everything slow

The app sends a heartbeat every minute, and the API runs `update customers set last_seen = now() where id = ...`. The table has nine indexes, one of them on `last_seen` for the list "active today". Since the release the disk writes have tripled and the customer pages are slower. What do you change?

#### Solution

Each heartbeat writes a full new version of a wide row and, because `last_seen` is indexed, an entry in all nine indexes. Reads of customers now walk over more versions, and vacuum has more to do.

Steps, cheapest first:

1. **Write less.** Nobody needs the second. Update only if the value is older than ten minutes:

```sql
update customers
set last_seen = now()
where id = $1
  and (last_seen is null
    or last_seen < now() - interval '10 minutes');
```

2. **Drop the index on `last_seen`** if a scan or another query can answer "active today". Then most updates can be HOT.
3. **Move the hot column into its own narrow table**, `customer_presence(customer_id, last_seen)`. The customer row is quiet again, and the small table can have its own `fillfactor` and vacuum settings.
4. If the number only feeds a chart, send it to the event stream and don't store it here at all.

Check the result with `n_tup_hot_upd` and with the amount of write-ahead log an hour. Point 1 alone removes about nine of ten writes.

### Problem 2: The disk is filling and nobody can say why

On a Sunday the table `sessions` grows by 2 GB an hour. The number of rows is constant. Autovacuum ran on it five minutes ago. Write down your first four steps.

#### Solution

1. `vacuum (verbose) sessions;` and read one line. "0 removed, 9,000,000 are dead but not yet removable" means that vacuum works and is not allowed to clean.
2. Find the holder: the query on `pg_stat_activity` with `backend_xid` and `backend_xmin`, then `pg_replication_slots`, then `pg_prepared_xacts`.
3. Decide with its owner. An idle session of a crashed script can go at once with `pg_terminate_backend(pid)`. For a replica that is down, dropping the slot can mean that it has to be rebuilt later. A full disk stops everything, so this is usually right, but say it aloud.
4. Vacuum again and see "removed". Growth stops, and new rows use the holes. The file stays large: plan the rewrite for later, when the disk has room for the copy.

The lasting fix is a timeout for idle transactions and an alert on the age of the oldest one.

## Recap

- An update writes a new row version, a delete only marks one. `xmin` and `xmax` say who made and who ended it.
- A snapshot is a list of finished transactions. Readers pick the version that fits and don't wait for writers.
- Plain vacuum makes space reusable inside the table. Only a rewrite gives it back to the disk.
- HOT updates skip the indexes: no indexed column changed, and room on the same page.
- Autovacuum starts at 20% dead rows by default: lower it for large, busy tables.
- The oldest transaction or slot sets the limit for vacuum. "Dead but not yet removable" is the line to search for.
- Freezing prevents wraparound. Alert on the age, and never fight a forced vacuum.
- MySQL keeps old versions in an undo log. Long transactions hurt there too.
- Delete by age with partitions, not with `delete`.
