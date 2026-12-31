---
title: "Ingestion, ETL and ELT"
summary: "How data gets out of shops, APIs and files into a warehouse, why an incremental load quietly loses rows, and the overlap, upsert and count that repair it."
level: core
tags: [ingestion, etl, elt, incremental-load, watermark, apis, files]
checked: 2026-12-30
---

## Overview

The nightly job has been green for months. Then finance compares last night's paid orders in the shop with the same orders in the warehouse:

```text
shop        112   113   114   115
warehouse         113   114   115

order 112   updated_at 01:58:40, committed 02:01:05
order 113   updated_at 01:59:10
job         started 02:00:00, green
job         started 03:00:00, green
```

The job asks for rows with `updated_at` above the highest one it already has. At 02:00 it saw order 113 and remembered 01:59:10. Order 112 has an older time, but its transaction was slow and committed after the job had looked. At 03:00 the job asks for "newer than 01:59:10", and it will never ask for anything older again.

Getting data from where it is made to where it is analysed is called **ingestion**. It sounds like copying, and the first version is a copy. The work is in what happens afterwards: rows that change, rows that disappear, an API that says "too many requests", a file that comes twice.

**ETL** and **ELT** name the order of the steps. Extract, transform, load: you clean the data on the way in. Extract, load, transform: you store it as it came and clean it inside the warehouse with SQL.

Interviewers ask for the difference between the two, and then for something harder: how do you load only what changed, and how would you know that a row is missing? The second question often decides the interview.

## How it works under the hood

### Land it raw, then transform

Most teams today use ELT. Warehouse computing is easy to scale, and keeping the raw copy solves a problem that ETL has: if the cleaning code had a bug for three months, you can run it again. With ETL the original values are gone, unless the source still has them.

```mermaid
flowchart TD
  S["Sources"] -->|extract and load| R["Raw: as it came"]
  R -->|SQL| T["Staging: types, one row per key"]
  T -->|SQL| M["Tables for reports"]
```

The raw layer has three rules:

- **Don't correct anything there.** Text stays text if a cast could fail. A bad value in raw is a row to repair. A bad value during extraction is a job that stopped at night.
- **Add load columns:** when it was loaded, by which run, from which file or page.
- **Keep it long enough to rebuild**, and no longer than your privacy rules allow. Raw is where personal data hides, so a deletion request has to reach it too.

ETL still wins in some places. You remove card numbers or health data **before** they land. You cut a huge stream to the 2 percent that somebody needs. Or the target has no computing power of its own.

### A full load is a good first answer

A **full load** reads the whole table every time and replaces the copy. It handles updates and deletes without any thought, and each run repairs the mistakes of the one before.

For a table with some hundred thousand rows, that is often seconds. Start with it, and change when the time, the bill or the load on the source gives you a reason. Two precautions:

- Load into a new table and swap, so that a failed run doesn't leave an empty one.
- Refuse a result that is far smaller than yesterday's. A source that answers with zero rows would otherwise wipe your copy.

### An incremental load and its watermark

An **incremental load** reads only what changed. It needs a column that says so, usually `updated_at`, and a **watermark**: the point up to which you have loaded. Streaming systems use the same word for a slightly different thing, a guess of how complete a time window is.

This is where rows get lost. Each of these happens with a green job:

| What happens | Why you miss it |
| --- | --- |
| A slow transaction commits late | Its `updated_at` is already behind your watermark |
| Two rows share one time | You stopped after the first and ask for "newer" |
| Somebody fixes data by hand | The `updated_at` column wasn't touched |
| A row is deleted | There is nothing left to find |
| A row changes twice between runs | You see only the last state |

The first one surprises people most. In Postgres, `now()` is the start time of the **transaction**, and nobody else can see a row before the commit. So rows become visible in a different order from their times. An increasing id has the same problem: the number is taken at the insert, and the row appears at the commit.

> [!NOTE]
> **Coming from mobile or backend:** the Sync topic in the system design track warns about the same bug for phones that ask "what is new since my last sync". A nightly job is one more client with a cursor.

### The repair has three parts

1. **Overlap.** Ask again for a period that you have already loaded, for example the last two hours. The overlap must be longer than your longest writing transaction, plus the difference between clocks.
2. **Upsert.** The overlap brings rows twice, so the load must insert or update by key. The cost of the overlap is then a bit of work and no duplicates.
3. **Reconcile.** Once a day, compare ids or counts between source and copy. It is the only one of the three that finds deletes and hand-made changes.

If you need every change, every delete, or minutes in place of hours, asking the table is the wrong tool. **Change data capture** reads the database's own log, and the topic with that name covers it.

### APIs: pages, limits and changing lists

An API gives you pages, and the list changes while you read it. With `offset`, page two means "skip the first 100". If somebody deletes a row from page one in the meantime, everything moves up by one place, and you skip a row that you have never seen.

Ask by position in a stable order when the API allows it: "100 rows after id 8412", often hidden in a `next` token.

The rest is manners:

- Read the `Retry-After` header on a 429 and wait that long. The topic on calling external services in the Python track covers retries and timeouts.
- Calculate the number of calls before you promise a schedule. 1.2 million returns at 100 a page are 12,000 calls. At 5 calls a second, that is 40 minutes.
- Save each page as it arrived. If the parser breaks on page 9,000, you repeat the parsing, not the calls.

### Files arrive twice, half, or changed

A partner's file will come late, come twice under another name, or come with a new column in the middle. Three habits cover most of it:

- **Know what you have loaded.** Keep a table of loaded files with a hash of the content, and write it in the same transaction as the rows.
- **Know that the file is complete.** Large uploads are visible before they end on many systems. Ask for a finished marker, an upload under a temporary name with a rename at the end, or a row count in the last line.
- **Check the header.** Put a file with unexpected columns aside and tell somebody. Loading by position is how amounts end up in the wrong column.

### Buy the connector or write it

Managed connectors (Fivetran, Airbyte) and libraries (dlt) already know pages, limits and schema changes of the common sources. Buying usually pays for the CRM and the advertising platforms that everybody has. For a small internal API, 100 lines that you understand may be fine.

Read two lines of the contract before you buy. What is counted: Fivetran bills rows that changed at least once in the month, and since January 2026 it counts deletes too. And what does the "merge" mode do without a key: in dlt, a merge with neither key set becomes an append.

## Code examples

The examples load the orders of Tarn, a small outdoor shop, from Postgres 18 into DuckDB. I added a column `updated_at` with the default `now()` to `orders`.

### The version that loses a row

```python
NEWER = """
    select id, customer_id, status, updated_at
    from orders
    where updated_at > %s
    order by updated_at
"""


def load_orders(source, wh):
    since = wh.execute("""
        select coalesce(max(updated_at), '2000-01-01 00:00+00')
        from orders
    """).fetchone()[0]
    rows = source.execute(NEWER, [since]).fetchall()
    if rows:
        wh.executemany(UPSERT, rows)
    return len(rows)
```

The watermark comes from the copy itself, which is a good habit: it can't get ahead of the rows. `UPSERT` is shown below. The mistake is in the `where`.

Now two sessions write at the same time. Order 112 is inserted first and stays uncommitted, order 113 is inserted and committed, and the job runs in between:

```text
run 1: 10 rows
run 2: 1 row      order 113, order 112 not visible yet
       order 112 commits
run 3: 0 rows
run 4: 0 rows
shop 12 orders, warehouse 11
```

### The version that asks again

```python
NEWER = """
    select id, customer_id, status, updated_at
    from orders
    where updated_at >= %s::timestamptz - %s::interval
"""
UPSERT = """
    insert into orders values (?, ?, ?, ?)
    on conflict (id) do update
    set customer_id = excluded.customer_id,
        status = excluded.status,
        updated_at = excluded.updated_at
"""


def load_orders(source, wh, overlap="2 hours"):
    since = wh.execute(
        "select max(updated_at) from orders"
    ).fetchone()[0]
    start = since or "2000-01-01 00:00+00"
    rows = source.execute(NEWER, [start, overlap]).fetchall()
    if rows:
        wh.executemany(UPSERT, rows)
    return len(rows)
```

The next run reads the last two hours again, so order 112 comes with it, and the count is 12 on both sides. The run after that brings the same rows once more and changes nothing.

How long should the overlap be? Look at your writers. This query, run every minute for a week, tells you how old an open transaction gets. The role needs `pg_monitor`: without it you see only your own sessions, and the answer is a comforting 0.

```sql
select max(now() - xact_start) as oldest
from pg_stat_activity
where state <> 'idle';
```

Then add a margin: twice the worst value you saw is a sensible start.

### What the overlap can't see

Somebody cancels order 109 by hand, with an `update` that doesn't touch `updated_at`. Somebody else deletes order 113. The loader runs and finds nothing new. So once a day, load the ids and statuses of the source into a small table and compare:

```sql
select
  coalesce(s.id, w.id) as id,
  s.status as in_shop,
  w.status as in_warehouse
from shop_now s
full join orders w on w.id = s.id
where s.status is distinct from w.status
order by id;
```

```text
 id  | in_shop   | in_warehouse
 109 | cancelled | paid
 113 | NULL      | paid
```

`full join` keeps rows that exist on one side only, and `is distinct from` treats null as a value. For a large table, compare a count and a sum per day first, and look at single ids only for the days that differ.

> [!SENIOR]
> Postgres can give you an exact watermark. Store `pg_current_xact_id()` in a column by trigger on insert and update. Each run takes `pg_snapshot_xmin(pg_current_snapshot())`, the oldest writing transaction that is still open, as its upper limit, reads from the last limit up to there, and stores the new one. With the two sessions above, the run beside the slow transaction loads nothing, and the next one brings both orders. The price: one forgotten transaction that has written something stops the whole feed, and the numbers mean nothing after a move to a new server by dump and restore. Say when you'd take this over a two-hour overlap: rarely.

### A page that skips a row

A small local API holds returns 1 to 10 and gives four at a time. After page one, somebody deletes return 2:

```text
offset 0  [1, 2, 3, 4]
offset 4  [6, 7, 8, 9]
offset 8  [10]                  return 5 was never seen

after 0   [1, 2, 3, 4]
after 4   [5, 6, 7, 8]
after 8   [9, 10]               nothing missing
```

### A file loader that remembers

```python
EXPECTED = ["refund_id", "payment_id", "amount_cents"]


def load_file(wh, path):
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    seen = wh.execute(
        "select name from loaded_files where sha256 = ?", [digest]
    ).fetchone()
    if seen:
        return f"skipped, same content as {seen[0]}"
    with path.open(encoding="utf-8-sig") as f:
        header = f.readline().strip().split(",")
    if header != EXPECTED:
        return f"quarantined, columns are {header}"
    with wh.cursor() as cur:
        cur.begin()
        rows = cur.execute("""
            insert into raw_refunds
            select *, ?
            from read_csv(?, header = true, all_varchar = true)
        """, [digest, str(path)]).fetchone()[0]
        cur.execute(
            "insert into loaded_files (sha256, name, rows)"
            " values (?, ?, ?)", [digest, path.name, rows])
        cur.commit()
    return f"loaded {rows} rows"
```

Three files arrive. The third is a second download of the first:

```text
refunds_2026-04-15.csv      loaded 2 rows
refunds_2026-04-16.csv      quarantined, columns are
                            ['refund_id', 'payment_id', 'amount']
refunds_2026-04-15 (1).csv  skipped, same content as
                            refunds_2026-04-15.csv
```

The header check did more than protect a column name. In the second file the partner had changed the unit from cents to euros. A loader that takes the third column as it comes would have stored 12 euros as 12 cents.

The hash finds only an identical copy. A corrected file for the same day has another hash, and then you need a rule: replace that day, or upsert by `refund_id`.

## Pitfalls and interview traps

> [!TRAP]
> **`where updated_at > last_max` and a green job.** It loses rows that commit late and can't see deletes. Say "overlap, upsert, reconcile" before the interviewer asks what could go wrong.

> [!TRAP]
> **The watermark saved in a separate step.** If it is stored before the rows and the job dies, those rows are skipped for ever. Store it in the same transaction, or read it from the loaded table.

> [!TRAP]
> **One row from the future.** A client with a wrong clock writes `updated_at` in 2031, the maximum jumps there, and nothing newer arrives for years. Cap the watermark at the time of the run, and let the server set the column.

> [!TRAP]
> **Reading ten years of orders from the shop's primary database at noon.** The query competes with customers. Read from a replica, in slices, at a quiet hour. On a Postgres replica a long query can be cancelled when it stands in the way of replay, 30 seconds by default, so slices help there too.

## Interview questions

### Q1. What is the difference between ETL and ELT, and which one would you choose?

The difference is where the data is changed. With ETL it is cleaned on the way, and only the result is stored. With ELT it is stored as it came, and SQL in the warehouse makes the clean tables.

I choose ELT by default. The raw copy lets me repair history: if a rule was wrong since March, I fix the SQL and build it again. The transformations are SQL in version control, so analysts can read and test them.

I use ETL for data that must never land, such as card numbers or health details, and for streams where we keep a small part. Many real pipelines do a little of both: a light filter or masking before the load, the business rules after it.

### Q2. When is a full load better than an incremental one?

When it is fast enough and cheap enough. It is simple, it handles updates and deletes without special code, and each run corrects all earlier mistakes. For a table with a few hundred thousand rows I wouldn't write anything else.

I change to incremental when the run takes too long, when the source suffers, or when the warehouse bill shows it. Then I often keep both: incremental every hour, and a full load at the weekend that repairs what the hourly job can't see.

I protect a full load in two ways. It goes into a new table that is swapped at the end, and it stops if the new table is much smaller than the old one.

### Q3. How does an incremental load with a watermark work?

The source has a column that grows with each change, usually `updated_at`. The job remembers the highest value it has loaded, asks for newer rows, writes them by key and stores the new highest value.

The details decide whether it is correct. The watermark must be saved together with the rows, or a crash creates a gap. I ask again for a period before it, because transactions can commit late. The write is an upsert, so repeated rows don't count twice.

And I say what it can't do: it doesn't see deleted rows, and it depends on every writer setting `updated_at`. So a daily comparison with the source belongs to it.

### Q4. An hourly job loads `where updated_at > max(updated_at)` and now and then a row is missing. Why?

The most likely reason is a transaction that commits late. In Postgres, `now()` gives the start of the transaction. A row can carry the time 01:58 and become visible at 02:01. If the job ran at 02:00 and saw a row from 01:59, its watermark has passed the late row for good.

Rows with equal times are a second reason, if the job reads in limited batches. A third is an application that sets `updated_at` itself: two servers with different clocks write times in the wrong order.

I'd prove it by listing the missing ids and comparing their `updated_at` with the watermark of the run around that time. The repair is an overlap longer than the longest writing transaction, with an upsert. Then I load the missing rows by id, and I add a daily count so that we find the next cause ourselves.

### Q5. How do you find rows that were deleted in the source?

A query for changed rows can't find them, because they aren't there. There are four ways.

The source can mark rows as deleted and keep them. That is the easiest if we own the application, and it needs a rule for real deletion later. We can compare the full list of ids once a day and mark what is missing. For a few million ids that is cheap, since it is one column. A full load handles it by itself. And change data capture reads the delete from the database's log.

In the warehouse I usually set a flag `is_deleted` instead of removing the row, so that old reports can be explained. The exception is a privacy deletion, where the personal data really has to go.

### Q6. What is wrong with this loader?

```python
since = read_watermark()
save_watermark(datetime.now(UTC))
rows = shop.execute(
    "select * from orders where updated_at > %s", [since])
warehouse.executemany("insert into orders values (...)", rows)
```

Three things. The watermark is saved before the rows. If the insert fails, the next run starts at the new time, and everything in between is lost with no error.

It has no overlap, so a transaction that began before the watermark and commits later is missed. And it uses a plain insert: an order that changed twice in a week appears twice, which doubles its revenue.

I'd read rows from the watermark minus an overlap, upsert by order id, and store the new watermark in the same warehouse transaction. I'd also name the columns in place of `select *`, because a new column in the shop would break or shift the insert.

### Q7. You have to load 3 million records from an API that allows 10 calls a second. How do you plan it?

I calculate first. With 100 records a page that is 30,000 calls, so 50 minutes at full speed. I'd use perhaps half of the limit, because the shop's own systems may share it, and get about 100 minutes.

The first load is a job on its own that can be stopped and continued: it saves each page as it came and remembers the last token. For the daily run I look for a filter such as `updated_since`, and I use it with an overlap.

If 100 minutes a day are fine, I may keep the full load and skip the filter. I also ask the provider for an export file or webhooks. A webhook alone isn't enough, since some calls get lost, so I keep a daily run that corrects the copy.

### Q8. Why does paging with offset lose or repeat records?

Because the offset counts positions, and positions move. If I have read items 1 to 100 and one of them is deleted, item 101 becomes number 100. The next page starts at the new number 101, so I never see the one that moved. An insert at the front does the opposite and gives me one record twice.

With a key, the question is "the next 100 with an id above 8412". It doesn't depend on what happened before that id. Many APIs hide this in a token called `next` or `cursor`.

If an API has only offsets, I sort by something that doesn't change, such as the creation time, oldest first. Then new rows arrive at the end. Deletes can still shift the pages, so I let each page overlap the last one by some rows, write with an upsert, and compare the total count afterwards.

### Q9. A partner sends a CSV file every day. What do you agree on, and what do you check?

I agree on the name with the date in it, the columns and units, the encoding, the time by which it arrives, and how corrections come: as a new full file for that day, or as single rows.

On my side the loader checks that the file is complete, that the header is exactly the expected one, and that the content isn't one that we have loaded before. I store everything as text first, with the file name and the load time. Types come in the next step, where a bad row can be put aside with its reason.

I also watch for the file that doesn't come. A job that starts when a file arrives can't notice its absence, so there is a separate alert at the agreed time.

### Q10. How do you know that yesterday's load is complete?

The job's green state says only that the code ended. I compare with the source: the number of rows and the sum of an important amount for yesterday, on both sides, after the load. A difference beyond a small limit blocks the next step.

The comparison needs the same definition on both sides, above all the same day border in the same time zone. And the source goes on changing, so I compare a closed period.

If I can't ask the source again, I compare with expectations: the volume of the same weekday in the last weeks, and the newest timestamp in the table. That finds an empty or doubled load, and it won't find three missing orders. I'd say that limit openly.

### Q11. Would you buy a connector or build the ingestion yourself?

I look at the source first. For common products such as a CRM or an advertising platform, I buy. Their APIs change every few months, and following them isn't work that makes us better at our own business.

For our own Postgres, or an internal API with two endpoints, I may write it, because it is small and we control both sides. Libraries are a middle way: we run the code, and they handle pages and schema changes.

The price needs a calculation with our data. Billing by changed rows is cheap for a customer list and expensive for a table where a job touches each row every night. I'd also ask where the data passes through, how a new column is treated, and how we get out again.

### Q12. The source team renames a column on Friday evening. What happens to your load?

With named columns, the query fails, and that is the good case: we get an alert and the old data stays correct. With `select *` into a table by position, values can move into the wrong column without any error.

So I name the columns and let a missing one stop the load for that table only. An additional column shouldn't stop anything: it is ignored or added as nullable, and somebody hears about it.

The long-term repair is between people. The source team has to know that we read their table. I'd propose a view or an agreed export that they keep stable, and a check in their build that fails when they change it. Reading another team's private tables directly makes each of their refactorings our incident.

### Q13. The daily full load of the largest table now takes five hours and slows down the shop. What do you do this week, and what next quarter?

This week I take the pressure off the shop: read from a replica, in slices by id range, with a limit on parallel reads, and at night. I also check what we load. Often there is a wide text column that nobody uses, or years of closed orders that never change.

Then I go incremental: `updated_at` with an overlap of some hours, an index on that column in the source, an upsert in the warehouse, and a full comparison of ids on Sundays.

For next quarter I'd put change data capture on the table. It puts little query load on the shop and sees deletes, but it needs somebody who watches it, since a stopped reader can fill the shop's disk. I'd choose it if we have several such tables or need fresher data, not for this one table alone.

## Problem solving

### Problem 1: How long will it take?

A returns API gives 100 records a page and allows 5 calls a second. There are 1.2 million returns today, growing by 4,000 a day, and about 6,000 old ones change each day. Finance wants the data by 06:00, and the job may start at 04:00. The API has a filter `updated_since`. Is a full load possible? What do you build?

#### Solution

Full load: 1,200,000 / 100 = 12,000 calls. At 5 a second that is 2,400 seconds, or 40 minutes. It fits into two hours today, with room for one repeat.

In a year there are about 2.7 million returns, so 90 minutes. A failed run could then no longer be repeated before 06:00.

Incremental: about 10,000 changed records a day are 100 calls, or 20 seconds. With a three-day overlap it is about 400 calls, still under two minutes.

I'd build the full load first, because the initial copy needs it anyway. It runs every Sunday and finds deleted returns. On the other days the incremental job runs with a three-day overlap and an upsert on the return's id. If the API is down at 04:00, the watermark doesn't move, and the next run catches up by itself.

### Problem 2: The file that was half there

A supplier uploads a stock file of about 2 GB to a folder at some time after 01:00. A job looks every five minutes and loads what it finds. On Tuesday the stock report shows 40 percent of the products. The job was green, and the file in the folder is complete. What happened, and how do you prevent it?

#### Solution

The job found the file while it was still being uploaded. A CSV file that ends early is a valid shorter CSV file, so nothing failed. When people looked in the morning, the upload was long finished.

First the repair: delete the rows of that load, which is easy if each row carries the file's name or hash, and load again.

Then the prevention, best first:

1. The supplier uploads as `stock.csv.part` and renames at the end, or writes an empty `stock.csv.done` after it. The job looks for the final sign only.
2. The file has a last line with the number of rows, and the loader checks it.
3. If the supplier can't change anything: load only when the size has been the same for ten minutes. That is weaker, since an upload can stop for longer than that.

Object storage such as S3 shows an object only after the upload has finished, so there the problem moves to the job that writes several files. A list of the files, written last, plays the same role.

In all cases I'd add a check on volume: a stock file with less than 80 percent of yesterday's rows waits for a person.

## Recap

- ELT stores the data as it came and transforms it with SQL. The raw copy lets you repair history.
- ETL still fits for data that must never land and for streams that you cut down.
- Start with a full load. Swap it in at the end, and refuse a result that is far too small.
- `updated_at > last maximum` loses rows that commit late, and it never sees deletes.
- Overlap, upsert, reconcile: ask again, write by key, compare with the source once a day.
- Store the watermark together with the rows, and cap it at the present.
- Page by key, not by offset. Calculate the number of calls before you promise a time.
- Keep a list of loaded files with a hash, check the header, and know when a file is complete.
- A green job says that the code ended. A count against the source says that the data arrived.
