---
title: Idempotent Loads and Backfills
summary: "How to write a load that can run twice, late or beside itself without wrong numbers, what to do with rows that arrive days later, and how to rebuild history without harm."
level: core
tags: [idempotency, backfill, late-data, merge, partitions, pipelines]
checked: 2026-12-30
---

## Overview

The load of 10 April wrote its rows, and then the connection timed out before the job got its answer. The scheduler did what it was told: wait five minutes, try again. The second try was green.

```text
 sale_day   | rows | cents
------------+------+-------
 2026-04-10 |    2 | 28200
```

The shop had one payment that day, of 141.00 euros. Nobody made a mistake at 02:15 in the morning. The retry was right, the code was right for a job that runs exactly once, and no job runs exactly once.

A load is **idempotent** when running it again with the same input leaves the same table. The word comes from mathematics, and in data work it is worth more than speed: if every step can be repeated, then retries are harmless, a repair is "run it again", and you can rebuild last March on a Tuesday afternoon.

Rebuilding old days is called a **backfill**. You need it after a bug, for a new column, or when data arrives late.

Interviewers rarely ask for the definition. They ask what happens when your job dies halfway, when two copies run at once, or when a row from Monday arrives on Wednesday. Then they ask you to rebuild two years without anybody noticing.

## How it works under the hood

### Three ways to write

| Way | Twice gives | Finds removed rows |
| --- | --- | --- |
| Append | Double rows | No |
| Merge by key | The same rows | No |
| Replace a slice | The same rows | Yes, in the slice |

**Append** is an `insert` and nothing else. It is fine for a raw layer where every row carries its load id, because you can remove a load or pick the newest copy later. It is wrong for a table that people sum.

**Merge by key** updates the row if the key exists and inserts it otherwise. It fits rows that change over time and have a real key, such as orders. It leaves a row in place that has disappeared from the source.

**Replace a slice** deletes one day, or another clear part, and writes it again. It fits facts that belong to a day. It needs no key at all, and rows that vanished from the source vanish here too. That cuts both ways: if the source keeps only 90 days, rebuilding day 200 replaces good rows with nothing. Stop when a day comes back empty or far too small.

Many analytics engines have the third way as one command, often called **insert overwrite**: the new files replace the partition in one step.

### Delete and insert belong in one transaction

If the job deletes the day, commits, and dies before the insert, the dashboard shows an empty day. In one transaction, readers see the old rows until the commit and the new ones afterwards.

Where your engine has no transaction over two statements, use what it has instead: one `merge`, an atomic overwrite, or a new table that you swap in.

### Two runs at the same time

A slow run and its impatient retry, or a backfill and the nightly job, can touch the same day together. In Postgres at the default isolation level this goes wrong in a quiet way:

```text
run A   delete day      1 row
run B   delete day      waits for A
run A   insert day      1 row, commit
run B                   0 rows deleted
run B   insert day      1 row, commit
result  2 rows, 28200 cents
```

B's `delete` waited for the row that A had deleted, found it gone, and didn't see A's new row, because that row appeared after B's statement had begun. Both runs were green, and the table is wrong again.

There are three cures:

- **One at a time.** The scheduler allows one active run for this table, or the job takes a lock.
- **A key that the database checks.** A unique constraint on the payment id makes B fail in place of doubling the sum. Many cloud warehouses accept a primary key and don't check it, so there you need a test.
- **A stricter isolation level**, with a retry when the database refuses.

### Two dates: when it happened, when it arrived

A phone sends an event after a flight. A payment provider corrects a payment two days later. So each row has two times: the **event time**, when it happened, and the **arrival time**, when you got it.

If you load by event time and only yesterday, you lose what arrives later. If you load by arrival time, the sales of Friday appear on Sunday. The usual way is to select by arrival and write by event:

1. Find the days that got new rows since the last run.
2. Rebuild exactly those days.

```mermaid
flowchart TD
  A["New rows since the last run"] --> B["Which event days do they touch?"]
  B --> C["Rebuild each of these days"]
  C --> D["Remember this run's end"]
```

Start the search an hour or two before the last run's end. A row becomes visible at its commit, which can be later than its arrival time, and building a day once too often does no harm.

The simpler variant is to rebuild the last three days every night. It costs a bit of computing and needs no logic. Measure how late your rows are before you choose the number, and decide what happens with a row that is later than that.

### The run gets its date from outside

This line makes a job impossible to repeat:

```sql
where paid_at >= current_date - 1
```

Run it on Tuesday for a failed Monday, and it loads the wrong day. A run must get its date as a parameter from the scheduler, and `now()` may appear only in a column such as `loaded_at`.

There is a softer form of the same mistake. A backfill of March joins the customers table **as it is today**. Ana lived in Portugal in March and lives in France now, so March sales move to France. If the report should show the past as it was, the join needs the customer's row that was valid at that time. The topic Slowly Changing Dimensions covers how to keep those rows.

### A backfill is a deployment

Rebuilding history changes numbers that people have already used. Treat it like a release:

1. **Try one day.** Compare it with the old numbers and explain each difference.
2. **Write beside the old table**, not into it.
3. **Go in slices** that can each be repeated, and remember which are done.
4. **Limit the speed.** The nightly jobs and the source database still have to work.
5. **Compare everything**, tell the owners of the reports, then swap.
6. **Keep the old table** for some days.

## Code examples

The examples run on Postgres 18 with the payments of Tarn, a small outdoor shop. I added four payments and a column `received_at`:

```text
 id  | cents | method    | paid_at      | received_at
 510 | 24900 | card      | 04-09 15:41  | 04-09 15:41
 508 | 14100 | card      | 04-10 07:46  | 04-10 07:46
 511 |  1500 | gift card | 04-10 20:02  | 04-10 20:02
 512 |  1200 | card      | 04-10 23:58  | 04-12 06:30
 513 |  3500 | gift card | 04-11 09:15  | 04-11 09:15
```

Payment 512 happened just before midnight on 10 April and arrived on 12 April.

### Replace one day

```python
BUILD = """
    insert into sales (sale_day, payment_id, amount_cents)
    select %(day)s, id, amount_cents
    from payments
    where paid_at >= %(day)s::timestamp at time zone 'UTC'
      and paid_at <
          (%(day)s::date + 1)::timestamp at time zone 'UTC'
"""


def load_day(conn, day):  # day is a datetime.date
    with conn.transaction():
        conn.execute(
            "select pg_advisory_xact_lock(hashtext('sales'))")
        gone = conn.execute(
            "delete from sales where sale_day = %s", [day]).rowcount
        new = conn.execute(BUILD, {"day": day}).rowcount
    return gone, new
```

Before payments 510 to 513 existed, two runs for 10 April returned `(0, 1)` and `(1, 1)`, and the table had one row both times.

The advisory lock is a lock on a number that you choose, held until the transaction ends. A second run waits at that line, and then its `delete` starts late enough to see the new rows. With the lock, the race from above ended with one row.

The day is written as a half-open range, from midnight to before the next midnight, with the time zone in the query. Without a zone the borders depend on the session's setting, and a job on another server cuts the day somewhere else.

### Merge by key

```sql
merge into sales as s
using (
  select
    id,
    (paid_at at time zone 'UTC')::date as sale_day,
    amount_cents
  from payments
  where paid_at >= '2026-04-10 00:00+00'
    and paid_at < '2026-04-11 00:00+00'
) as p on p.id = s.payment_id
when matched
  and (s.sale_day, s.amount_cents)
    is distinct from (p.sale_day, p.amount_cents) then
  update set
    sale_day = p.sale_day,
    amount_cents = p.amount_cents
when not matched then
  insert (sale_day, payment_id, amount_cents)
  values (p.sale_day, p.id, p.amount_cents);
```

A second run reports `MERGE 0`: nothing was written, because nothing was different. The condition with `is distinct from` saves pointless writes. If payment 511 is then deleted in the source, the merge leaves it in `sales`.

### Which days got late rows?

The table `daily_sales` was built on the morning of 12 April at 02:00, before payment 512 arrived:

```text
    day     | payments | cents
------------+----------+-------
 2026-04-09 |        1 | 24900
 2026-04-10 |        2 | 15600
 2026-04-11 |        1 |  3500
```

The next night, ask by arrival which event days have to be built again:

```sql
select distinct
  (paid_at at time zone 'UTC')::date as day
from payments
where received_at >= '2026-04-12 02:00+00'
  and received_at < '2026-04-13 02:00+00';
```

```text
    day
------------
 2026-04-10
```

One day is rebuilt, two are left alone.

### A backfill of three days

Finance decides that gift cards don't count as sales: they were sold earlier. The past has to follow. The new table stands beside the old one, and a small log remembers the finished days.

```python
def rebuild(conn, day):
    with conn.transaction():
        conn.execute(
            "delete from daily_sales_new where day = %s", [day])
        rows = conn.execute(BUILD_NEW, {"day": day}).fetchone()[0]
        conn.execute("""
            insert into backfill_log values (%s, %s)
            on conflict (day) do update
            set payments = excluded.payments,
                finished_at = now()
        """, [day, rows])
    return rows


def backfill(conn, first, last):
    done = {d for (d,) in conn.execute(
        "select day from backfill_log")}
    day = first
    while day <= last:
        if day not in done:
            print(day, rebuild(conn, day), "payments")
        day += timedelta(days=1)
```

`BUILD_NEW` counts and sums the payments of one day without gift cards. I stopped the first run after two days and started it again for all three:

```text
2026-04-09 1 payments
2026-04-10 2 payments
-- started again
2026-04-11 0 payments
```

The day and its log entry are in one transaction, so a day is either finished and noted, or neither. This holds only if the connection was opened with `autocommit=True`. By default psycopg opens a transaction at the first `select`, each `conn.transaction()` inside it is only a savepoint, and a crash on day 300 takes all 300 days with it. 11 April has no payments now and still gets a row with 0, which a reader can tell apart from "not loaded".

### Compare, explain, swap

```sql
select
  coalesce(o.day, n.day) as day,
  o.cents as old,
  n.cents as new,
  n.cents - o.cents as diff
from daily_sales o
full join daily_sales_new n on n.day = o.day
order by day;
```

```text
    day     |  old  |  new  | diff
------------+-------+-------+-------
 2026-04-09 | 24900 | 24900 |     0
 2026-04-10 | 15600 | 15300 |  -300
 2026-04-11 |  3500 |     0 | -3500
```

The last line is a gift card of 35.00. But why -300 on 10 April, when the gift card that day was 15.00? Because **two** things changed: minus 1500 for the gift card, plus 1200 for the late payment 512, which the old table never got.

This is the part of a backfill that people skip. A small difference can hide two large ones, and "it's only 3 euros" would have been the wrong conclusion. Separate the causes: rebuild with the old rule first, then with the new one.

```sql
begin;
set local lock_timeout = '2s';
alter table daily_sales rename to daily_sales_old;
alter table daily_sales_new rename to daily_sales;
commit;
```

Three traps are in this swap. The rename needs an exclusive lock for a moment. While it waits for a long report, everybody else waits behind it, so limit the waiting time and try again. Rights belong to the table, not to its name: a table made with `like daily_sales including all` has no grants, so the dashboard's user gets "permission denied" right after a perfect backfill. And views follow the old table, because they point to it by its internal id.

## Pitfalls and interview traps

> [!TRAP]
> **`total = total + 20`.** Adding to a stored sum can't be repeated. Store the single rows and compute the sum again, or remember in the same transaction which input was already added.

> [!TRAP]
> **A row that changes its day.** The provider corrects a payment from 10 to 11 April. You rebuild only the 11th, and now the payment is in both days. Rebuild the old day and the new one. A merge by key moves the row by itself.

> [!TRAP]
> **`select distinct` as protection against duplicates.** It hides equal copies and lets a duplicate through as soon as `loaded_at` differs. It also removes two real sales that look alike. Repair the load, then test that the key is unique.

> [!TRAP]
> **A pipeline that sends things.** Tables can be replaced, e-mails can't. If a step writes to people or calls a payment provider, keep it out of the part that a backfill repeats, or give each message a key that the receiver checks.

> [!WARNING]
> Running a backfill for the whole history with the nightly job's settings, on the nightly job's machines. The backfill finishes, and this morning's numbers are missing.

## Interview questions

### Q1. What does it mean that a data load is idempotent, and why do you want it?

Running it once or five times with the same input gives the same table. The second run may do work, but it changes nothing in the result.

I want it because jobs are repeated all the time: the network fails after the write, a machine is replaced, somebody presses the button again. If the load isn't idempotent, each of these is an incident with doubled numbers and a manual clean-up. If it is, the answer to most problems is to run it again.

It also makes backfills possible, since a backfill is only many old runs. I get it by replacing a clear slice, such as one day, or by merging on a key, never by a plain append into a table that people sum.

### Q2. When do you replace a partition, and when do you merge by key?

I replace a partition when rows belong to a slice for good, such as payments of a day. It is simple, needs no key, and removes rows that no longer exist in the source.

I merge when single rows change over a long time and I know which ones changed. Orders are the usual case: ten changed orders can lie in ten different months, and rebuilding ten months for them would be a waste.

The price of a merge is that it needs a unique key in the source data, or it fails or doubles rows, depending on the engine. It also doesn't notice deletes. On large columnar tables a merge can rewrite many files for few rows, so I give it a condition on the date as well when I can.

### Q3. A job deletes yesterday's rows and inserts them again. What can still go wrong?

First, the two steps may not be one transaction. Then a crash between them leaves an empty day, and readers can see it.

Second, two copies can run together. In Postgres at read committed, the second delete waits for the first run, then doesn't see its new rows, and inserts its own. The day is doubled although each run deleted first. I'd allow one run at a time, take a lock, or have a unique constraint.

Third, "yesterday" may come from the clock. If the job is repeated two days later, it replaces the wrong day. The date has to be a parameter.

And fourth, late rows: a payment that arrives after the run is missing until somebody builds that day again.

### Q4. How do you deal with data that arrives late?

I keep two times for each row: when it happened and when we received it. Reports are by the first, loading is by the second.

Every run asks which event days got new rows since the last run, and rebuilds those days. The simple version is to rebuild the last few days always. I measure the delay first: if 99.9 percent arrive within two days, three days are a good window, and the rest is caught by a weekly run over a longer period.

Then I agree with the readers on a rule. A daily number may change for three days and is then final. For finance, a closed month stays closed, and a late row is booked in the open one with a note. Without such a rule, people compare two exports and lose trust in both.

### Q5. What is wrong with this incremental model?

```sql
insert into daily_sales (day, cents)
select current_date - 1, sum(amount_cents)
from payments
where paid_at::date = current_date - 1;
```

It isn't repeatable. A second run adds a second row for the day, or fails if there is a primary key. And if it runs late, `current_date - 1` is another day, so a failed Monday can't be repaired on Wednesday.

The day also depends on the session's time zone, twice: in `current_date` and in the cast. The cast has another cost: a normal index on `paid_at` can't be used for it.

If there were no payments, `sum` gives null, not 0, and a payment that arrives tomorrow is never counted. I'd pass the day as a parameter, use a half-open range with a time zone, replace the day in one transaction, and rebuild the last days every night.

### Q6. How do you backfill two years of a daily table that people look at every morning?

I write into a second table and leave the live one alone. First one day, then a month, each compared with the old numbers, and I explain the differences before I go on.

Then I run the rest in slices of a month or a week. Each slice is one transaction and is noted as done, so that I can stop and continue. I limit how many run in parallel and pause while the nightly jobs run. Before that I calculate: 730 days at two minutes are about 24 hours in a row, or six hours with four at a time.

At the end I compare both tables completely, rebuild the days that were added in the meantime, tell the people who use the report, and swap the names. The old table stays for two weeks. I also check grants and views, because they don't follow a rename.

### Q7. Why should a job never compute "yesterday" by itself?

Because then the same run gives different results at different times. The scheduler knows for which period a run is meant. If the run of 3 March fails and is repeated on 5 March, it has to load the data of the original period.

With the period as a parameter, a backfill is a loop over dates, a test can use a fixed day, and two days can be built in parallel. With the clock inside, each of these needs a change in the code.

I search for more than `now()`: `current_date`, a file name with today's date, "the newest file in the folder", or a join to a table that holds only the current state. They are all hidden clocks. The one place where the real time belongs is a column that says when the row was loaded.

### Q8. Your warehouse accepts a primary key but doesn't enforce it. How do you keep duplicates out?

I treat the key as something that my pipeline has to prove. The load replaces a slice or merges by key, and before the merge I reduce the incoming rows to one per key: the newest by a version or a time, with a fixed rule for equal times.

After the load, a test counts keys that occur more than once, and the job fails before the table is published. It is a cheap query, and I run it on the new slice each night and on the whole table now and then.

I also ask where duplicates come from. If the source sends twice, the raw layer may keep both, and the cleaning is one clear step. If our own retry made them, I repair the load. A `distinct` in each report would only move the problem to the people who write reports.

### Q9. What is the difference between a retry, a rerun and a backfill?

A retry is automatic and short after a failure: the same task, the same period, usually minutes later. It protects against problems that go away, such as a lost connection.

A rerun is a decision by a person. A task that was green or red is run again for its period, perhaps because the source delivered a corrected file.

A backfill runs many old periods, for a new column, a changed rule or a job that didn't exist then. It creates load like a small project, so it needs a plan, limits and a comparison.

All three rely on the same two properties: the run knows its period from outside, and running it again doesn't add anything. If I have both, they are the same operation with different numbers of days.

### Q10. On Monday morning yesterday's revenue is exactly double. What do you do?

Exactly double points to a load that ran twice, or a join that now finds two rows. I check that first: rows per key in the fact table, and the load ids or times of the rows. The scheduler shows if there was a retry.

Then I tell the readers that the number is wrong and when I expect the right one. A short message now is better than a perfect one at noon.

If the rows are there twice, I rebuild that day with the job itself. If the job only appends, I delete one load id by hand in a transaction, after a look at the count. Then I check the tables that are built from this one, because they have copied the mistake.

Afterwards comes the real repair: make the load replace its day, add a uniqueness test before publishing, and look for other jobs with the same pattern. The retry setting stays, since it wasn't the cause.

### Q11. A backfill changed the numbers of a closed quarter. Finance is angry. What went wrong, and what do you change?

The technical part may be right. What was missing is the agreement on which numbers may change.

I'd first restore the published numbers from the old table, if we kept it, and list the differences with their causes. Perhaps late payments, perhaps a rule that is now applied to the past.

Then I'd agree on a rule with finance. For closed periods the published figure is frozen as a snapshot, and corrections appear in the open period or in a separate column. The pipeline enforces it: a backfill can't write to a closed period without an approval, and the comparison goes to finance before the swap.

I'd also separate two tables that were one until now: "as reported" and "as we know it today". Both are true, and people need to see which one they are reading.

### Q12. Would you rebuild a whole table every night to avoid all these questions?

For many tables, yes. If the full build takes ten minutes and costs little, it is the most honest pipeline there is. It handles late rows, corrections and new rules without any special code.

It stops being right for three reasons. The time or the bill gets too large. The source doesn't keep its history, so the past can't be built again from it. Or published numbers must not change, which a full rebuild does silently.

So I start with a full rebuild over a raw layer that keeps everything, and move single large tables to daily slices. For those I still run a full rebuild now and then beside the live table, and compare. If both agree, my incremental logic is right.

## Problem solving

### Problem 1: Which steps can be repeated?

A nightly job for a clinic has five steps. Which are safe to run twice, and how do you repair the others?

1. `truncate` the staging table, then load the day's file into it.
2. `insert into visits select ... from staging`
3. `update doctors set visits = visits + ...` from staging
4. Export the day to `visits_2026-04-10.csv`, replacing the file.
5. Send a text message to each patient with a visit tomorrow.

#### Solution

Step 1 is safe: the table is emptied first. Truncate and load should be one transaction, or another step could read an empty table. Two days can't run in parallel, since they share the table.

Step 2 doubles the visits. Give `visits` a unique visit id and merge, or delete the day first in the same transaction.

Step 3 can't be repeated, because it adds to a stored number. Compute the number from `visits` for all affected doctors: `set visits = (select count(*) ...)`. Or drop the column and use a view.

Step 4 is safe, because the name contains the day of the data and the file is replaced. It would be unsafe with the time of the run in the name. Write to a temporary name first, so that nobody reads half a file.

Step 5 would send twice. Move it into its own job that isn't part of a backfill. Keep a table with one row per visit and message, with a unique key, and write the row before sending. If the job dies between the two, one message may be missing. If a doubled reminder is less bad than a missing one, send first. For a reminder I'd pass the key to the provider if it accepts one, and otherwise choose the doubled message.

### Problem 2: The backfill that has to fit into the nights

A table of delivery routes has to be rebuilt for 400 days. One day takes 6 minutes and reads heavily from a database that is also used by the dispatchers from 05:00 to 23:00. The nightly jobs need the database from 02:00 to 03:00. Make a plan.

#### Solution

The work is 400 times 6 minutes: 2,400 minutes, or 40 hours one after another.

The free time is 23:00 to 02:00 and 03:00 to 05:00, so five hours a night. With one day at a time that takes eight nights. With three in parallel it could be under three nights, **if** the database can take three. I'd try two in the first night and watch its load and the time per day. Two in parallel, at the same speed, mean four nights.

The steps:

1. Build three typical days by hand, compare them with the old table, and explain the differences.
2. Build into a new table, one day per transaction, with a log of finished days.
3. Start with the **newest** days. They are used most, and if the plan is stopped, the useful part exists.
4. The loop checks the clock before each day and doesn't start one that would run past the end of the window.
5. Compare by day and by month, build the days added in the meantime, swap, and keep the old table for two weeks.

A better question may be whether the job has to read from this database at all. If the raw rows are in the warehouse, the backfill can run at noon and disturbs nobody. That is the strongest argument for keeping raw data.

## Recap

- No job runs exactly once. Write each load so that a second run changes nothing.
- Append doubles, merge keeps one row per key, replacing a slice also removes what is gone.
- Delete and insert belong in one transaction, with one run at a time or a key that is checked.
- Rows have an event time and an arrival time. Select by arrival, rebuild by event day.
- The period of a run is a parameter. `current_date` in a load is a hidden clock.
- A backfill writes beside the live table, in slices, with a log of finished days.
- Compare old and new, and explain every difference: a small one can hide two large ones.
- A swap by rename doesn't carry grants or views with it.
- Agree on when a number is final. A closed quarter shouldn't change because of a rebuild.
