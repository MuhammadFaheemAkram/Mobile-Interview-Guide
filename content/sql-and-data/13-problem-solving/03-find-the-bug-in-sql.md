---
title: Find the Bug in SQL
summary: "Twelve short queries, upserts and migrations that run without an error and give a wrong number: for each one the rows, the wrong output, the cause, the fix and the check that finds the next one."
level: advanced
tags: [sql, debugging, code-review, puzzles, interview-practice]
checked: 2026-12-30
---

## Overview

A bakery looks at its takings by week. On 27 December 2025, the chart shows 1,200 euros for the first week of 2025. On the 31st, the same bar shows 2,340 euros. Nobody has touched a row from last January.

```sql
select
  to_char(day, 'YYYY-IW') as week,
  sum(cents) / 100 as euros
from takings
group by week;
```

`YYYY` is the calendar year. `IW` is the ISO week, and ISO weeks belong to a year of their own. Monday, 29 December 2025 is in week 1 of **2026**. So the query calls it `2025-01` and adds it to a week twelve months earlier. The right format is `IYYY-IW`. With it, that bar shows 1,800 euros and stays there, because the first week also gets back its two days from December 2024.

The query was wrong from the start, by two days that nobody missed. It became visible in the last week of the year.

That's what SQL bugs are like. A syntax error stops you. A wrong join gives you a number, and the number looks fine. In this interview round you see 5 to 15 lines and one sentence about the symptom. You're asked for the cause, the fix, and how you would have noticed.

Each question has **one** real bug. I ran all of them on Postgres 18, and the dbt model on DuckDB, with the bug and without it. Decide on your answer before you open mine.

## How to look

### Say what one row means, then follow one row

```mermaid
flowchart TD
  A["What is one row after each step?"] --> B["Take one row and follow it through"]
  B --> C["Try the edges: null, zero, tie, last day"]
  C --> D["Name the line and prove it with a small query"]
  D --> E["Fix it, and say which test finds it"]
```

Don't read the query from top to bottom. Read it in the order it works: `from` and `join`, `where`, `group by`, `having`, `select`, `order by`, `limit`. After each step, say aloud what one row is: "one row per job and part". Many bugs are found in that sentence.

### Six questions that find most of them

| Ask | It finds |
| --- | --- |
| What is one row here? | Joins that multiply, averages of averages |
| What if this value is null? | `not in`, outer joins, upserts |
| Where are the edges? | Last day, week 1, empty groups |
| Is this order unique? | Pages, running totals |
| Which type is this calculated in? | Whole-number division |
| What comes late, twice or at once? | Loads, races, locks |

> [!TIP]
> Before you explain anything, propose one small check: "I'd compare this sum with the sum of the table alone." It shows that you don't trust a number because it looks right, and often it finds the bug for you.

> [!NOTE]
> **Coming from mobile or backend:** a crash report points to a line. Here nothing crashes, so the test has to be a second way to the same number.

### Where to start

| Area | Questions |
| --- | --- |
| Rows that vanish or multiply | Q1 to Q4 |
| Arithmetic and order | Q5 to Q8 |
| Writes and pipelines | Q9 to Q12 |

## Interview questions

### Q1. A choir reminds members who haven't paid for November. Since yesterday the list is empty, although two people still owe money. What happened?

```sql
select name
from members
where id not in (
  select member_id
  from payments
  where month = '2026-11'
);
```

```text
payments for 2026-11       result
 id | member_id            name
 11 |         1            ------
 12 |         3            (0 rows)
 13 |    (null)
```

*Members 1 to 4 exist, so 2 and 4 should be listed. Payment 13 came yesterday, from a bank account that nobody recognised.*

#### Answer

The null in the list. `id not in (1, 3, null)` means `id <> 1 and id <> 3 and id <> null`. The last part is never true, it's unknown. So for member 2 the whole condition is unknown, and `where` keeps only rows where it's true. One unknown payment empties the list for everybody.

```sql
select m.name
from members m
where not exists (
  select 1
  from payments p
  where p.member_id = m.id
    and p.month = '2026-11'
);
```

This gives Joao and Leo again. `not exists` asks "is there a matching row?", and a null matches nobody.

Adding `and member_id is not null` inside the subquery also works, but the next person has to remember it. I'd use `not exists` as a habit. It's also easier for Postgres to plan as an anti join.

If a payment without a member is legal, the column stays nullable, and somebody needs a list of those payments. If it isn't, `not null` on the column is the real fix. The report also deserves a check: "0 people owe money" on the first of the month is a surprise, not a success.

### Q2. A report should show open complaints for every branch, including zero. Two of the three branches are missing. Which line removes them?

```sql
select b.name, count(c.id) as open
from branches b
left join complaints c
  on c.branch_id = b.id
where c.status = 'open'
group by b.name
order by open, b.name;
```

```text
complaints:  Harbour  2 open, 1 closed
             Station  2 closed
             Airport  none

  name   | open
---------+------
 Harbour |    2
```

#### Answer

The `where`. The left join keeps Airport with nulls in all columns of `c`. Then `where c.status = 'open'` compares null with `'open'`, which isn't true, and the row is gone. The left join has become an inner join.

The condition says which **complaints** count, so it belongs in the join:

```diff
 left join complaints c
   on c.branch_id = b.id
-where c.status = 'open'
+  and c.status = 'open'
 group by b.name
 order by open, b.name;
```

```text
  name   | open
---------+------
 Airport |    0
 Station |    0
 Harbour |    2
```

A popular repair is `where c.status = 'open' or c.status is null`. It brings Airport back, but not Station. Station's join did find rows, two closed ones, and both are filtered out. In my test it gave two branches, which looks almost right.

The second half of the trap is `count(*)`. After the fix it would report 1 for Airport, because the row with nulls is also a row. `count(c.id)` counts only real complaints.

The rule: with an outer join, conditions on the optional side go into `on`. The exception is a deliberate `where c.id is null`, which asks for rows without a partner. As a test, the number of rows in the report must equal the number of branches.

### Q3. A bicycle workshop adds up parts and working time per job. Job 2 shows 240.00 for parts, but the two tyres cost 40.00 each. Where does the rest come from?

```sql
select
  j.id,
  sum(p.price_cents) as parts,
  sum(l.minutes) as minutes
from jobs j
left join parts p on p.job_id = j.id
left join labour l on l.job_id = j.id
group by j.id
order by j.id;
```

```text
job 2: parts    4000, 4000        id | parts | minutes
       labour   20, 40, 15       ----+-------+---------
                                   1 |  1200 |      30
                                   2 | 24000 |     150
                                   3 |   900 |
```

#### Answer

A job has many parts and also many labour entries, and the two have nothing to do with each other. The join pairs each part with each entry: 2 × 3 = 6 rows. So each part is counted three times, and each labour entry twice. This is called fan-out. Jobs with one entry on each side are right, which is why it passed the test.

The cure is to bring each side to one row per job **before** the join:

```sql
with p as (
  select job_id, sum(price_cents) as parts
  from parts
  group by job_id
), l as (
  select job_id, sum(minutes) as minutes
  from labour
  group by job_id
)
select
  j.id,
  coalesce(p.parts, 0) as parts,
  coalesce(l.minutes, 0) as minutes
from jobs j
left join p on p.job_id = j.id
left join l on l.job_id = j.id
order by j.id;
```

Job 2 now shows 8000 and 75.

`sum(distinct p.price_cents)` is the wrong cure. It gives 4000 here, because the two tyres have the same price and count as one.

The check: `select sum(price_cents) from parts` must equal the sum of the report's column, as long as every part has a job. One such comparison in the pipeline catches each later join that multiplies.

> [!SENIOR]
> Say the grain aloud before each join: "one row per job, joined to one row per job". When the right side has more than one row per key, either you want that, or you aggregate first.

### Q4. A car park's report for November shows 13.50 euros. The barrier counted 30.00. All tickets are in the table. What does the filter leave out?

```sql
select count(*), sum(cents) as cents
from tickets
where left_at
  between '2026-11-01' and '2026-11-30';
```

```text
 id |         left_at        | cents
----+------------------------+-------
  1 | 2026-11-01 07:10:00+00 |   400
  2 | 2026-11-15 12:00:00+00 |   650
  3 | 2026-11-30 00:00:00+00 |   300
  4 | 2026-11-30 09:20:00+00 |   900
  5 | 2026-11-30 18:45:00+00 |   750
  6 | 2026-12-01 08:00:00+00 |   500

result:  count 3, cents 1350
```

#### Answer

`left_at` is a moment, and `'2026-11-30'` becomes the moment `2026-11-30 00:00`. `between` includes both ends, so the last day counts only for its first instant. Tickets 4 and 5 are missing. With real data that's about a thirtieth of the month, too little for anybody to notice.

```sql
where left_at >= '2026-11-01'
  and left_at <  '2026-12-01'
```

This gives 5 tickets and 3000 cents. From the first moment, up to but without the next period: nothing is counted twice and nothing falls between two months. It works for hours and years too.

Two repairs that I'd refuse. `23:59:59` as the end loses the last second and everything in it. `left_at::date between ...` is right, but a normal index on `left_at` can't be used for it.

There's one more question for the author: midnight **where**? With `timestamptz`, the text is read in the session's time zone. For a car park in Vienna I'd write `timestamptz '2026-11-01 00:00 Europe/Vienna'`. Otherwise the report depends on who runs it.

`between` is fine for whole numbers and for columns of type `date`.

### Q5. A courier company compares late deliveries by route. North shows 27.5 percent, although only 15 of its 210 stops were late. What is wrong with the calculation?

```sql
select
  route,
  round(avg(100.0 * late / stops), 1) as late_pct
from driver_days
group by route
order by route;
```

```text
 route | stops | late          route | late_pct
-------+-------+------        -------+----------
 North |   200 |   10          North |     27.5
 North |    10 |    5          South |     11.0
 South |   100 |   12
 South |   110 |   11
```

#### Answer

It averages two percentages: 5 percent and 50 percent. A day with 10 stops gets the same weight as a day with 200. The question was "how many of the stops were late?", and for that we add first and divide once:

```sql
round(
  100.0 * sum(late) / nullif(sum(stops), 0), 1
) as late_pct
```

```text
 route | late_pct
-------+----------
 North |      7.1
 South |     11.0
```

The ranking turns round. By the first query somebody would have talked to the wrong team.

South looks the same in both, because its two days have nearly the same size. So this bug hides while the groups are equal, and grows when a small one joins.

`nullif` returns null in place of an error for a route without stops. Null is honest: there's no rate.

The average of rates isn't always wrong. "What does a typical driver's day look like?" is a fair question, and there each day counts once. It needs another name in the report. For stored tables the rule is: keep the two counts, `late` and `stops`, and never only the percentage, because counts can be added up later and percentages can't.

### Q6. Four coaches with 50 seats were sold 50, 45, 40 and 49 times. The report says 25 percent occupancy. Why does nobody get an error?

```sql
select
  round(100 * avg(sold / seats), 1) as pct
from trips;
```

```text
 pct
------
 25.0
```

*`sold` and `seats` are both `int`.*

#### Answer

A whole number divided by a whole number gives a whole number in Postgres, and the rest is cut off. 45 / 50 is 0, not 0.9. So each coach counts as 1 if it's full, and as 0 otherwise. One full coach of four makes 25 percent.

It's a real number about something: the share of **full** coaches. That's why it survives a review.

`avg` returns a `numeric`, but the harm is done one step earlier, inside the brackets. Multiplying by 100.0 outside doesn't help either.

```diff
-round(100 * avg(sold / seats), 1)
+round(100.0 * sum(sold) / nullif(sum(seats), 0), 1)
```

This gives 92.0. The `100.0` makes the calculation decimal from the first step, and the sums give a large coach more weight than a small one.

The same cut happens with money: `cents * 19 / 119` drops the fraction of each line, so the total differs by some cents from the invoice.

Not every engine does this. In MySQL, `/` gives a decimal, and `div` cuts. In DuckDB and BigQuery `/` doesn't cut either. So a query that moves to another engine can change its result without a changed letter. My test for such a report has one row with a known answer that isn't 0 or 1.

### Q7. A student account went below zero on 2 December, and no overdraft warning was sent. The query for the running balance shows no negative number. Why?

```sql
select
  id, day, cents,
  sum(cents) over (order by day) as balance
from movements
order by day, id;
```

```text
 id |    day     | cents | balance
----+------------+-------+---------
  1 | 2026-12-01 | 10000 |   10000
  2 | 2026-12-02 | -3000 |    3000
  3 | 2026-12-02 | -9000 |    3000
  4 | 2026-12-02 |  5000 |    3000
  5 | 2026-12-03 | -1000 |    2000
```

#### Answer

With `order by` and no frame, a window uses `range between unbounded preceding and current row`. `range` doesn't end at the current row. It ends at the last row with the **same** `day`. So all three movements of 2 December show the balance at the end of that day.

```diff
-sum(cents) over (order by day) as balance
+sum(cents) over (
+  order by day, id
+  rows unbounded preceding
+) as balance
```

```text
  2 | 2026-12-02 | -3000 |    7000
  3 | 2026-12-02 | -9000 |   -2000
  4 | 2026-12-02 |  5000 |    3000
```

Now row 3 shows the overdraft.

It needs both changes. `rows` alone would count row by row, but in any order within the day, so the result could differ from run to run. `id` makes the order unique.

Then the question for the bank: is `id` really the order in which things were booked? If not, I need a booking time or a sequence number. For a balance per day, the first query was even correct.

The same default surprises with `last_value`. It returns the last row of the current day, not of the whole account. As a check, `rank()` with the same `order by` must never give two rows of an account the same number.

### Q8. An export reads 20 volunteers in pages of five. The file has 20 lines, but Vera gets two letters and Vito none. What is the page query missing?

```sql
select id, city
from volunteers
order by city
limit 5
offset 5;
```

```text
page 1: 12, 3, 6, 9, 15
page 2:  6, 10, 13, 16, 7
...
all pages: 20 lines, 19 different people
```

#### Answer

Several people live in the same city, and `order by city` says nothing about their order among each other. Postgres may return them in any order, and it may choose another one for the next page. Here person 6 was on both pages, and person 18 on none. No row changed in between: for a different `limit` and `offset`, the sort simply worked in a different way.

The number of lines is right, so a count doesn't find it. `count(distinct id)` does.

```sql
select id, city
from volunteers
where (city, id) > ('Bergen', 15)
order by city, id
limit 5;
```

`id` as the last sort column makes the order unique. That alone repairs this export. The `where` goes further: it continues **after the last row we saw** instead of counting rows from the start. So new or deleted rows don't shift the pages, and with an index on `(city, id)`, page 1,000 is about as fast as page 1.

For an export I wouldn't page at all if I can avoid it. One statement, or a cursor in one transaction, reads from one snapshot.

The worse relative is `limit 1` without any `order by`, "the customer's address". It returns the same row for months, and another one after an update or with a new plan.

### Q9. A warehouse loads the supplier's list each night. New quantities arrive, but every morning some shelf numbers are gone. Which line deletes them?

```sql
insert into stock (sku, name, quantity)
values
  ('L-10', 'Lamp', 6),
  ('T-30', 'Table', 2)
on conflict (sku) do update
set
  name = excluded.name,
  quantity = excluded.quantity,
  shelf = excluded.shelf;
```

```text
before:   L-10 | Lamp  | 4 | B-07
after:    L-10 | Lamp  | 6 |
          T-30 | Table | 2 |
```

#### Answer

The last one. `excluded` is the row that we tried to insert, with **all** columns of the table. The insert doesn't name `shelf`, so there it has the column's default, which is null. The update writes this null over `B-07`. No error, because the column exists and may be empty.

It usually comes from generated code: "update all columns except the key".

```diff
   name = excluded.name,
-  quantity = excluded.quantity,
-  shelf = excluded.shelf;
+  quantity = excluded.quantity;
```

The supplier owns `name` and `quantity`. The shelf belongs to our own staff, so the feed must not touch it. That's the rule: for each column, one owner.

`coalesce(excluded.shelf, stock.shelf)` also keeps the value, and it's right if the feed sometimes sends a shelf. But then "empty on purpose" can no longer be sent.

On Postgres 18 I'd let the load show what it did, with `returning sku, old.quantity, new.quantity`. For a new row, `old.quantity` is null. Before release I'd run the upsert against a row with every column filled, and compare all of them. Repair needs a backup or a history table, because the old shelf numbers are gone.

### Q10. A pottery course has 2 places. Booking is one single statement with the check inside, and still 3 people are booked. How can that be?

```sql
insert into places (course_id, person)
select c.id, 'Noor'
from courses c
where c.id = 7
  and (
    select count(*)
    from places p
    where p.course_id = c.id
  ) < c.capacity;
```

*One place was taken. Noor and Oskar booked in the same second. Both got "1 row inserted".*

#### Answer

One statement isn't the same as one at a time. Under the default level, read committed, each statement sees what was committed when it **started**. Noor's insert isn't committed yet when Oskar's statement counts. Both see 1 of 2, and both insert.

The two rows are different, so no lock and no unique key makes them meet. They need a common row to queue for, the course:

```sql
begin;
select capacity from courses
where id = 7
for update;

-- then the insert from above, unchanged
commit;
```

Oskar's `select` now waits for Noor's commit. His insert is a new statement, sees 2 of 2, and adds 0 rows. The app must read that row count and say "full".

A tempting shortcut fails. I put the `for update` into a CTE of the same statement, and got 3 people again: the statement waits for the lock, but it still counts with the picture from its start.

It also depends on the level. Under repeatable read, the whole transaction keeps its first picture, and the lock alone gave 3 people as well.

Alternatives: a `booked` counter on the course with `update ... set booked = booked + 1 where booked < capacity`, or serializable with a retry. With serializable, one of the two got an error in my test and had to try again.

No unit test finds this. It takes two connections, where the second one starts before the first commits.

### Q11. A migration ran in no time on staging. In production, all requests to the rides table hung until it was done. What is special about this column?

```sql
alter table rides
add column public_id uuid
  not null
  default gen_random_uuid();
```

```text
2 million rows                 alter    slowest read
add source text default 'app'  0.01 s   0.05 s
add public_id (above)          44 s     44 s
```

*Measured on a small, busy container. "Slowest read" is a second connection that reads one row by its key, again and again.*

#### Answer

"Adding a column with a default is instant" is true for a **constant** default. Postgres stores the value once in its catalogue. `gen_random_uuid()` must give each row its own value, so the whole table is rewritten. During that time the `alter` holds an `access exclusive` lock, and even a simple `select` waits.

Staging has few rows, so nobody saw it. The way without a pause, in small steps:

```sql
set lock_timeout = '2s';
alter table rides add column public_id uuid;
alter table rides alter column public_id
  set default gen_random_uuid();

-- backfill, one commit per 100,000 ids
update rides
set public_id = gen_random_uuid()
where id > 0 and id <= 100000
  and public_id is null;

alter table rides add constraint rides_public_id_nn
  not null public_id not valid;
alter table rides
  validate constraint rides_public_id_nn;
```

Then `create unique index concurrently`, outside a transaction. All of it took longer, 74 seconds, but the slowest read was 0.09 seconds.

`not null ... not valid` needs Postgres 18. Before that, use a `check (public_id is not null)` in the same two steps. The backfill leaves dead rows, so I'd watch vacuum and replica lag, and pause between batches.

Two habits prevent this. Set `lock_timeout` for migrations, because even an instant `alter` can wait behind a long query and block everyone behind it. And rehearse on a copy with the real number of rows, with a reader running beside it.

### Q12. A parcel service counts scans per day with an incremental dbt model. The number for 7 December stays at 3, but the source has 5. No run failed. Which rows are lost?

```sql
{{ config(materialized='incremental') }}

select scan_id, parcel, scanned_at
from {{ source('raw', 'scans') }}
{% if is_incremental() %}
where scanned_at > (
  select max(scanned_at) from {{ this }}
)
{% endif %}
```

```text
 id | scanned_at       | loaded_at
----+------------------+------------------
  1 | 2026-12-07 09:00 | 2026-12-07 09:01
  2 | 2026-12-07 14:00 | 2026-12-07 14:01
  3 | 2026-12-07 17:30 | 2026-12-07 17:31
  4 | 2026-12-07 11:20 | 2026-12-07 19:45
  5 | 2026-12-07 13:05 | 2026-12-07 19:45
```

*The model ran at 18:00 on the 7th and again the next morning.*

#### Answer

Scans 4 and 5. A driver's device was offline and sent them in the evening. After the first run, the highest `scanned_at` in the model is 17:30. Everything that arrives later with an earlier time is below that mark, and is skipped by this run and by every later one.

The filter confuses two times: when it **happened** and when it **reached us**. "What is new?" is a question about arrival:

```sql
{{ config(
  materialized='incremental',
  unique_key='scan_id'
) }}

select scan_id, parcel, scanned_at, loaded_at
from {{ source('raw', 'scans') }}
{% if is_incremental() %}
where loaded_at >= (
  select
    coalesce(max(loaded_at), timestamp '1900-01-01')
      - interval '1 hour'
  from {{ this }}
)
{% endif %}
```

The hour of overlap covers loads that were still running, so it must be longer than the longest load. Because of it, rows are read twice, and `unique_key` makes the second time an update, not a duplicate. The fixed model gave 5 for the 7th. The model that already exists needs one `--full-refresh`, for the lost rows and the new column.

`coalesce` is for a first run that finds no rows. Then `max` is null, nothing is greater than null, and the model stays empty for ever. I tried that too.

Without a `loaded_at`, I'd reprocess the last days each time, for example three, and accept that anything later is lost until a full rebuild. dbt's microbatch strategy has `lookback` for this, and its default is one batch.

I ran it with dbt 1.12. The test that finds it compares counts per day between source and model for the last week, with an alert on any difference.

> [!SENIOR]
> The honest answer includes the report: the number for the 7th will change after it was published. Agree with its readers how long a day stays open, and show that on the dashboard.

## Pitfalls and interview traps

> [!TRAP]
> **Naming a style problem as the bug.** "I'd use a CTE here" or "there's no index" doesn't explain a wrong number. Say it in half a sentence and go back to the symptom.

> [!TRAP]
> **`distinct` as a cure.** It hides the double rows of a bad join, and it also removes real ones, such as two tyres at the same price. Find out why the rows are double.

> [!TRAP]
> **"It has always worked."** Several of these were right until one row came: a null, a second labour entry, a late scan. Ask what the data has today that it didn't have before.

> [!TRAP]
> **Stopping at the fix.** The wrong numbers were already read by somebody. Say which period is affected, how you correct it, and who needs to know.

## Recap

- SQL bugs give a number, not an error. Get the same number a second way.
- `not in` with one null in the list returns nothing. Use `not exists`.
- With a left join, conditions on the right side go into `on`. Count a column of that side, not `*`.
- Two one-to-many joins multiply each other. Aggregate each side first. `sum(distinct ...)` isn't a cure.
- For moments, use `>= start` and `< next start`. Format weeks with `IYYY-IW`.
- Add up first, then divide once, and never in whole numbers.
- A window with `order by` and no frame includes ties. Write `rows` and make the order unique. Pages need a unique order too.
- An upsert updates only the columns that the source owns.
- One statement isn't safe against a second session. Lock a common row first, then count in a new statement.
- A column default that differs per row rewrites the table under the strictest lock.
- An incremental load filters by arrival, with an overlap and a unique key.
