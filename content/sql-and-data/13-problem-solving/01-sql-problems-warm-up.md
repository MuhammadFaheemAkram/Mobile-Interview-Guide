---
title: "SQL Problems: Warm-Up"
summary: "Fourteen short SQL problems from easy to medium, each with rows to paste, the query in steps, its real output and the extra row that breaks a careless answer."
level: core
tags: [sql, postgres, puzzles, interview-practice, joins, window-functions]
checked: 2026-12-30
---

## Overview

An arcade game keeps one best score per player. "Give me the second-best score", says the interviewer.

```sql
create table best (player, points) as values
  ('Ivy', 980),
  ('Jon', 940),
  ('Kai', 910);

select points
from best
order by points desc
limit 1 offset 1;
```

It returns 940. Correct, and it took one minute. Then the interviewer types one line, `insert into best values ('Lou', 980)`, and runs the same query again. Now it returns 980.

Nothing in the query was mistyped. It asks for the second **row**, and the question was about the second **score**. As long as all scores differ, nobody sees the difference. `select max(points) from best where points < (select max(points) from best)` gives 940 both times.

Many SQL rounds work like this. The first version is easy, and then comes a row with a tie, a null, a duplicate or an odd time. Strong candidates insert that row themselves, before anybody else does.

This page has 14 problems for practice, from easy to medium. In each, the interviewer leaves one thing unclear, so decide what you'd ask before you open the solution. Give yourself 5 minutes for the first six and 8 to 10 for the rest.

## How to work

### The same six steps each time

```mermaid
flowchart TD
  A["What is one row of the answer?"] --> B["Ask about the unclear word"]
  B --> C["Write the expected rows by hand"]
  C --> D["Build the query in steps, run each"]
  D --> E["Add the nasty row: null, tie, duplicate"]
  E --> F["Say the cost and the index"]
```

The first box is called the **grain**: "one row per member", "one row per line and day". Say it aloud. It tells you what to group by, and it shows at once when a join has made too many rows.

### Paste and run

Everything here ran on Postgres 18. An empty database in a container is enough. Tables are made in one statement:

```sql
create table demo (id, name, joined_on) as values
  (1, 'Ana', date '2026-12-01'),
  (2, 'Ben', null);
```

This form is handy for practice, because Postgres takes the types from the values. It also creates no keys and no constraints, so real tables need more than that. In the output, `(null)` marks a null (`\pset null '(null)'` in psql).

> [!NOTE]
> **Coming from mobile or backend:** treat a query like a small pure function. The rows are the input, the result is the return value, and the nasty rows are your unit tests.

## Problem solving

### Problem 1: Books that are late

A library. Today is 10 December 2026. "Which books are late, and by how many days?"

```sql
create table loans (id, book, due_on, returned_on)
as values
  (1, 'Dune',    date '2026-12-01', date '2026-11-28'),
  (2, 'Emma',    '2026-12-03', '2026-12-09'),
  (3, 'Ulysses', '2026-12-05', null),
  (4, 'Momo',    '2026-12-10', null),
  (5, 'Heidi',   '2026-12-20', null);
```

#### Solution

**Ask first:** late and still out, or also books that came back late? Emma is home, but it was six days late. And is a book late on the due day itself? I assume no.

Think aloud: one row per loan. "Still out" means `returned_on is null`.

```sql
select
  book,
  date '2026-12-10' - due_on as days_late
from loans
where returned_on is null
  and due_on < date '2026-12-10';
```

```text
  book   | days_late
---------+-----------
 Ulysses |         5
```

If the late returns count too, use today's date where the return date is missing:

```sql
select
  book,
  coalesce(returned_on, '2026-12-10') - due_on as days_late
from loans
where coalesce(returned_on, '2026-12-10') > due_on
order by days_late desc;
```

```text
  book   | days_late
---------+-----------
 Emma    |         6
 Ulysses |         5
```

**The trap:** `where returned_on > due_on`. For a book that's still out, the comparison is null, and `where` keeps only true. The worst cases disappear.

**Cost:** most loans in a library are finished. A partial index, `on loans (due_on) where returned_on is null`, holds only the open ones.

**Follow-up: "The fine is 20 cents a day, at most 5 euros."** `least(20 * days_late, 500)` in cents. `least` takes the smaller value. (With a null among the values, Postgres ignores it and MySQL returns null.)

### Problem 2: Books nobody borrowed

"Which books did nobody borrow this year?"

```sql
create table books (id, title) as values
  (1, 'Dune'), (2, 'Emma'), (3, 'Momo'), (4, 'Heidi');

create table lendings (id, book_id, lent_on) as values
  (1, 1,    date '2026-03-02'),
  (2, 3,    '2025-06-11'),
  (3, 1,    '2026-10-20'),
  (4, null, '2026-11-05');
```

Row 4 is a book that came from another library.

#### Solution

**Ask first:** the calendar year, or the last twelve months? I take the calendar year.

One row per book, and I only need to know whether a row exists on the other side. That's `not exists`:

```sql
select b.title
from books b
where not exists (
  select 1
  from lendings l
  where l.book_id = b.id
    and l.lent_on >= date '2026-01-01'
    and l.lent_on < date '2027-01-01'
)
order by b.title;
```

```text
 title
-------
 Emma
 Heidi
 Momo
```

Momo is in the list because its loan is from 2025.

**The trap:** `where b.id not in (select book_id from lendings where ...)` returns **no rows at all**. The list contains a null. "Is 2 different from 1 and from unknown?" has the answer "unknown", so no book passes.

A `left join` has its own trap. The date condition must stand in `on`. In `where`, it removes exactly the books without a loan.

**Cost:** an anti join, one pass over each table. For one book, an index on `lendings (book_id, lent_on)` answers directly.

**Follow-up: "Which of them would you give away?"** Show the last loan of each: `left join lendings`, `max(lent_on)`, `group by` book, `order by max(lent_on) nulls first`. Books that nobody ever borrowed come first.

### Problem 3: Who is coming to class

A gym. "How many people are coming to each class today?"

```sql
create table classes (id, name, places) as values
  (1, 'Yoga', 3), (2, 'Boxing', 2), (3, 'Pilates', 4);

create table bookings (id, class_id, status) as values
  (1, 1, 'ok'), (2, 1, 'ok'), (3, 1, 'cancelled'),
  (4, 2, 'cancelled');
```

#### Solution

**Ask first:** should a class with nobody appear? Yes: the trainer wants to know exactly that.

One row per class, so I start from `classes` and keep all of them with a `left join`.

```sql
select
  c.name,
  count(b.id) as coming
from classes c
left join bookings b
  on b.class_id = c.id
  and b.status = 'ok'
group by c.id, c.name
order by c.id;
```

```text
  name   | coming
---------+--------
 Yoga    |      2
 Boxing  |      0
 Pilates |      0
```

**The trap has two halves.** First: `where b.status = 'ok'` instead of `on`. For Pilates, the left join fills `b.status` with null, and `where` throws the row away. Boxing loses its only, cancelled row. Just Yoga is left. Second: `count(*)` counts rows, and a class without bookings still has one row, so it shows 1. `count(b.id)` counts only values that aren't null.

**Cost:** a hash join over both tables. For one day in a big table, filter the classes by day first and have an index on `bookings (class_id)`.

**Follow-up: "Add the free places."** `c.places - count(b.id)`, and `c.places` goes into the `group by`.

### Problem 4: Members who are in the table twice

"Find members who registered twice."

```sql
create table members (id, name, email) as values
  (1, 'Ana',    'ana@example.com'),
  (2, 'Ana S.', 'Ana@Example.com '),
  (3, 'Ben',    'ben@example.com'),
  (4, 'Cleo',   null),
  (5, 'Dan',    null),
  (6, 'Ben',    'ben.k@example.com');
```

#### Solution

**Ask first:** what makes two rows the same person? A name isn't enough, since there are two Bens. We agree on the e-mail address, ignoring capitals and spaces.

One row per address that occurs more than once:

```sql
select
  lower(trim(email)) as address,
  count(*) as times,
  array_agg(id order by id) as ids
from members
where email is not null
group by lower(trim(email))
having count(*) > 1;
```

```text
     address     | times |  ids
-----------------+-------+-------
 ana@example.com |     2 | {1,2}
```

**The trap:** without `where email is not null`, Cleo and Dan come out as one person with two rows. Two nulls aren't equal in a comparison, yet `group by` puts them into one group.

**Cost:** one pass and a hash table. A normal index on `email` doesn't help, because the query groups by an expression.

**Follow-up: "How do you stop it from happening again?"** Merge the double rows first. Then `create unique index on members (lower(trim(email)))`. The database refuses the second one, also when two requests arrive at the same moment. Several nulls are still allowed.

### Problem 5: How full are the buses

A bus line. "How full are the buses on each line, in percent?"

```sql
create table trips (id, line, seats, riders) as values
  (1, 4, 20, 18),
  (2, 4, 80, 20),
  (3, 7, 50, 25),
  (4, 7, 50, 30),
  (5, 7, 50, null);
```

Trip 5 had a broken counter.

#### Solution

**Ask first:** the average over the **trips** or over the **seats**? A small full bus and a big empty one make the difference. I show both.

```sql
select
  line,
  round(avg(100.0 * riders / seats), 1) as per_trip,
  round(100.0 * sum(riders) / sum(seats), 1) as per_seat
from trips
where riders is not null
group by line
order by line;
```

```text
 line | per_trip | per_seat
------+----------+----------
    4 |     57.5 |     38.0
    7 |     55.0 |     55.0
```

For line 4, the average trip is 57.5 % full, but only 38 of 100 seats were used. Both are right, and they answer different questions. An operator who pays for seats wants the second.

**The traps:**

- `avg(riders / seats)` divides whole numbers, and `18 / 20` is 0. Multiply by `100.0` first.
- Without the `where`, line 7 shows 36.7 per seat. `sum(riders)` skips the null, `sum(seats)` still counts the 50 seats of that trip.

**Cost:** one pass. If it runs often, keep riders and seats per line and day. Never store the percentages alone, because you can't combine them later.

**Follow-up: "How full is it for the average passenger?"** Most people sit in the full bus. Weight each trip by its riders: `sum(100.0 * riders * riders / seats) / sum(riders)` gives 55.8 for line 4.

### Problem 6: Patients who don't come

A clinic. "What is the no-show rate of each doctor?"

```sql
create table visits (id, doctor, status) as values
  (1, 'Adler', 'done'),   (2, 'Adler', 'no_show'),
  (3, 'Adler', 'done'),   (4, 'Adler', 'cancelled'),
  (5, 'Bose',  'no_show'), (6, 'Bose', 'done'),
  (7, 'Costa', 'booked'), (8, 'Costa', 'cancelled');
```

#### Solution

**Ask first:** out of what? A visit that the patient cancelled in time or that is still to come can't be a no-show. So the base is `done` plus `no_show`.

One row per doctor. I need two counts from the same rows, so I use `filter`:

```sql
select
  doctor,
  count(*) filter (where status = 'no_show') as missed,
  count(*) filter (
    where status in ('done', 'no_show')) as due
from visits
group by doctor
order by doctor;
```

```text
 doctor | missed | due
--------+--------+-----
 Adler  |      1 |   3
 Bose   |      1 |   2
 Costa  |      0 |   0
```

Then the division:

```sql
select
  doctor,
  round(100.0
    * count(*) filter (where status = 'no_show')
    / nullif(count(*) filter (
        where status in ('done', 'no_show')), 0)
  , 1) as no_show_pct
from visits
group by doctor
order by doctor;
```

```text
 doctor | no_show_pct
--------+-------------
 Adler  |        33.3
 Bose   |        50.0
 Costa  |      (null)
```

**The trap:** Costa has no due visits. Without `nullif(..., 0)`, the whole query fails with `division by zero`, for all doctors. Null means "not known yet", which is honest. A 0 would look like a perfect record.

**Cost:** one pass for any number of conditions. Three subqueries would read the table three times. MySQL 8.4 and SQL Server have no `filter`: write `sum(case when status = 'no_show' then 1 else 0 end)`.

**Follow-up: "Show only doctors above 20 %."** That's a condition on groups, so `having`. I'd add a minimum, for example ten due visits. One patient out of two says nothing about Bose.

### Problem 7: Visits per day

A gym in Athens closes at one in the morning. "How many visits did we have each day?"

```sql
create table entries (id, entered_at) as values
  (1, timestamptz '2026-12-04 21:30+00'),
  (2, '2026-12-04 22:10+00'),
  (3, '2026-12-05 09:00+00'),
  (4, '2026-12-05 22:40+00'),
  (5, '2026-12-06 16:00+00');
```

#### Solution

**Ask first:** whose day? The gym's, so Athens, two hours ahead of UTC in December.

`timestamptz` stores a moment. A day exists only in a time zone, so I convert first and cut afterwards. Both versions side by side:

```sql
select
  id,
  to_char(entered_at at time zone 'UTC',
    'Dy HH24:MI') as utc,
  to_char(entered_at at time zone 'Europe/Athens',
    'Dy HH24:MI') as athens
from entries
order by id;
```

```text
 id |    utc    |  athens
----+-----------+-----------
  1 | Fri 21:30 | Fri 23:30
  2 | Fri 22:10 | Sat 00:10
  3 | Sat 09:00 | Sat 11:00
  4 | Sat 22:40 | Sun 00:40
  5 | Sun 16:00 | Sun 18:00
```

```sql
select
  (entered_at at time zone 'Europe/Athens')::date as day,
  count(*) as visits
from entries
group by day
order by day;
```

```text
    day     | visits
------------+--------
 2026-12-04 |      1
 2026-12-05 |      2
 2026-12-06 |      2
```

**The trap:** `entered_at::date` uses the time zone of the **session**. On a server in UTC it gives 2, 2, 1. On a laptop set to Athens it gives the right numbers, so the bug passes every local test.

**Cost:** one pass. If you filter for one day, leave the column alone, so that an index on it can be used:

```sql
select count(*)
from entries
where entered_at >= timestamp '2026-12-05'
    at time zone 'Europe/Athens'
  and entered_at < timestamp '2026-12-06'
    at time zone 'Europe/Athens';
```

**Follow-up: "Someone who comes at ten past midnight belongs to the evening before."** Move the border: subtract three hours **after** the conversion, then take the date. The rule belongs in one view, not in five reports.

### Problem 8: The latest reading

"Give me the latest blood pressure of each patient."

```sql
create table readings (id, patient, taken_on, systolic)
as values
  (1, 'Ana', date '2026-11-02', 128),
  (2, 'Ana', '2026-12-01', 141),
  (3, 'Ben', null, 150),
  (4, 'Ben', '2026-11-20', 133),
  (5, 'Cem', '2026-12-03', 160),
  (6, 'Cem', '2026-12-03', 122);
```

#### Solution

**Ask first:** what if a patient has two readings on the latest day? We agree on the one entered last, so the highest `id`.

`max(taken_on)` gives the day but not the value that belongs to it. I need the whole row. This form works in most engines. (MySQL and SQL Server have no `nulls last`. With `desc` they put nulls last anyway.)

```sql
select patient, taken_on, systolic
from (
  select
    r.*,
    row_number() over (
      partition by patient
      order by taken_on desc nulls last, id desc
    ) as rn
  from readings r
) ranked
where rn = 1
order by patient;
```

```text
 patient |  taken_on  | systolic
---------+------------+----------
 Ana     | 2026-12-01 |      141
 Ben     | 2026-11-20 |      133
 Cem     | 2026-12-03 |      122
```

Postgres has a shorter form that keeps the first row of each group:

```sql
select distinct on (patient)
  patient, taken_on, systolic
from readings
order by patient, taken_on desc nulls last, id desc;
```

**The trap:** in Postgres, `desc` puts nulls **first**. Without `nulls last`, Ben's latest value is the 150 without a date. And without `id desc`, Cem gets 160 or 122, and nobody promises that it's the same one tomorrow.

**Cost:** a sort of the table. An index in the same order, `(patient, taken_on desc nulls last, id desc)`, can avoid it. With few patients and thousands of readings each, a `lateral` join from the patient table that takes one row per patient is faster.

**Follow-up: "Also show the value before it."** Add `lead(systolic)` over the same window. The rows run from new to old, so the next one is the earlier one. Ben's would be the 150 without a date: ask if it may count.

### Problem 9: The top two of each level

"Who are the top two players of each level?"

```sql
create table scores (player, level, points) as values
  ('Ivy', 1, 980), ('Ivy', 1, 950),
  ('Jon', 1, 940), ('Kai', 1, 940),
  ('Lou', 1, 870),
  ('Kai', 2, 700), ('Ivy', 2, 650);
```

#### Solution

**Ask first:** what happens with a tie on place two? Jon and Kai both have 940. We agree that both are shown.

The table has one row per **attempt**, and the answer needs one per player. So I reduce first and rank afterwards:

```sql
with best_of as (
  select level, player, max(points) as points
  from scores
  group by level, player
),
ranked as (
  select
    b.*,
    rank() over (
      partition by level
      order by points desc
    ) as place
  from best_of b
)
select level, place, player, points
from ranked
where place <= 2
order by level, place, player;
```

```text
 level | place | player | points
-------+-------+--------+--------
     1 |     1 | Ivy    |    980
     1 |     2 | Jon    |    940
     1 |     2 | Kai    |    940
     2 |     1 | Kai    |    700
     2 |     2 | Ivy    |    650
```

**The trap:** `row_number()` directly on `scores` gives Ivy both places of level 1.

Know the three functions. For 980, 940, 940, 870:

| Function | Result |
| --- | --- |
| `row_number` | 1, 2, 3, 4 |
| `rank` | 1, 2, 2, 4 |
| `dense_rank` | 1, 2, 2, 3 |

"Second-best score" is `dense_rank() = 2`.

**Cost:** one grouping and one sort. Snowflake, BigQuery, Databricks and DuckDB allow `qualify rank() over (...) <= 2`, which saves the outer query. Postgres doesn't.

**Follow-up: "There are 5 levels and 80 million scores."** With an index on `(level, points desc)`, a `lateral` query per level can read from the top and stop after a few rows. Repeated players are the hard part, so I'd keep a table with the best score per player and level.

### Problem 10: The longest wait

One bus stop, one day. "For each line, what was the longest wait between two buses?"

```sql
create table passages (line, passed_at) as values
  (4, time '08:00'), (4, '08:12'),
  (4, '08:47'),      (4, '08:55'),
  (7, '08:05'),      (7, '08:35'),
  (9, '08:20');
```

#### Solution

**Ask first:** does the time before the first bus count? No. And what about a line with a single bus? It should appear with an empty gap.

`lag` reads a value from the row before, in the order I give:

```sql
with gaps as (
  select
    line,
    lag(passed_at) over w as from_bus,
    passed_at as to_bus,
    passed_at - lag(passed_at) over w as gap
  from passages
  window w as (partition by line order by passed_at)
)
select distinct on (line)
  line, from_bus, to_bus, gap
from gaps
order by line, gap desc nulls last;
```

```text
 line | from_bus |  to_bus  |   gap
------+----------+----------+----------
    4 | 08:12:00 | 08:47:00 | 00:35:00
    7 | 08:05:00 | 08:35:00 | 00:30:00
    9 | (null)   | 08:20:00 | (null)
```

**The trap:** forget `partition by line`, and the first bus of line 7 is compared with some bus of line 4. The numbers look plausible: line 4 would have a longest gap of 12 minutes. The second trap is `nulls last` again. Without it, the first bus of each line wins, because its gap is null.

**Cost:** one sort by line and time. An index on `(line, passed_at)` can save it.

**Follow-up: "Now the table has a whole month."** Then the column must be a full timestamp. Partition by line **and** day, or the pause in the night is the longest wait each time.

### Problem 11: A direct bus

"Which lines take me from the station to the hospital without changing?"

```sql
create table stops (line, pos, stop) as values
  (4, 1, 'Station'),  (4, 2, 'Market'), (4, 3, 'Hospital'),
  (7, 1, 'Hospital'), (7, 2, 'Market'), (7, 3, 'Station'),
  (9, 1, 'Station'),  (9, 2, 'Park'),
  (12, 1, 'Station'), (12, 2, 'Hospital'),
  (12, 3, 'Park'),    (12, 4, 'Hospital');
```

#### Solution

**Ask first:** does the direction matter? Yes: line 7 goes the other way.

The answer compares two rows of the same table, so I join the table with itself. One copy is where I get on, the other where I get off.

```sql
select
  a.line,
  min(b.pos - a.pos) as stops_to_ride
from stops a
join stops b
  on b.line = a.line
  and b.pos > a.pos
where a.stop = 'Station'
  and b.stop = 'Hospital'
group by a.line
order by a.line;
```

```text
 line | stops_to_ride
------+---------------
    4 |             2
   12 |             1
```

**The trap:** `where stop in ('Station', 'Hospital') group by line having count(*) = 2` looks clever. It finds line 7, which runs the wrong way, and loses line 12, which stops at the hospital twice. That double stop is also the reason for the `group by` in my version. Without it, line 12 appears twice.

**Cost:** small with an index on `(stop, line, pos)`: it reads only the rows of two stops.

**Follow-up: "And with one change?"** Two rides that share a stop: join four copies, get on, get off, get on, get off. For any number of changes, it's a path search with a recursive query and a limit on the depth.

### Problem 12: What is still open

A vet. "Which bills are still open, and how much is missing on each?"

```sql
create table bill_items (bill_id, cents) as values
  (1, 3000), (1, 2000), (2, 4500), (3, 2500);

create table bill_payments (bill_id, cents) as values
  (1, 1000), (1, 1000), (3, 2500);
```

#### Solution

**Ask first:** can a bill be paid in parts? Yes, and one bill can have several items.

One row per bill. The direct way is to join both tables and sum:

```sql
select
  i.bill_id,
  sum(i.cents) as billed,
  sum(p.cents) as paid
from bill_items i
left join bill_payments p on p.bill_id = i.bill_id
group by i.bill_id
order by i.bill_id;
```

```text
 bill_id | billed |  paid
---------+--------+--------
       1 |  10000 |   4000
       2 |   4500 | (null)
       3 |   2500 |   2500
```

Bill 1 is 5000, not 10000. Its two items meet its two payments, which makes four rows, and each amount is counted twice. This is called **fan-out**. So reduce each side to one row per bill **before** the join:

```sql
with billed as (
  select bill_id, sum(cents) as cents
  from bill_items
  group by bill_id
),
paid as (
  select bill_id, sum(cents) as cents
  from bill_payments
  group by bill_id
)
select
  b.bill_id,
  b.cents - coalesce(p.cents, 0) as open_cents
from billed b
left join paid p on p.bill_id = b.bill_id
where b.cents > coalesce(p.cents, 0)
order by b.bill_id;
```

```text
 bill_id | open_cents
---------+------------
       1 |       3000
       2 |       4500
```

**The traps:** `sum(distinct cents)` seems to repair the first version. It doesn't: the two payments of 1000 are equal, so one disappears. And without `coalesce`, bill 2 has null open cents and vanishes, although it's the one nobody has paid.

**Cost:** two groupings and a join. For a single bill, filter by `bill_id` in both parts and have an index on it.

**Follow-up: "How would you prove the total?"** The sum of `open_cents` over all bills must equal all items minus all payments. I'd run it without the last `where`, so that overpaid bills count too. If the two still differ, there's a payment for a bill without items: the left join drops it.

### Problem 13: Members per month

"How many members did the gym have in each month, from September to December?"

```sql
create table contracts (member, starts_on, ends_on)
as values
  ('Ana',  date '2026-08-15', null::date),
  ('Ben',  '2026-09-10', '2026-10-31'),
  ('Cleo', '2026-10-01', '2026-11-01'),
  ('Dan',  '2026-11-20', '2026-11-28'),
  ('Ana',  '2026-11-01', null);
```

#### Solution

**Ask first:** counted on one day, or everybody who was a member at any time in the month? I show both. The last day of a contract still counts.

The months aren't in any table, so I make them with `generate_series` and join the contracts to them:

```sql
with months as (
  select m::date as first_day
  from generate_series(
    timestamp '2026-09-01', '2026-12-01', '1 month'
  ) as m
)
select
  to_char(m.first_day, 'YYYY-MM') as month,
  count(distinct c.member) filter (
    where c.starts_on <= m.first_day
      and (c.ends_on >= m.first_day or c.ends_on is null)
  ) as on_the_first,
  count(distinct c.member) as any_time
from months m
left join contracts c
  on c.starts_on < m.first_day + interval '1 month'
  and (c.ends_on >= m.first_day or c.ends_on is null)
group by m.first_day
order by m.first_day;
```

```text
  month  | on_the_first | any_time
---------+--------------+----------
 2026-09 |            1 |        2
 2026-10 |            3 |        3
 2026-11 |            2 |        3
 2026-12 |            1 |        1
```

Say the overlap rule aloud: it starts before the month is over, and it doesn't end before the month begins.

**The traps:** `ends_on >= first_day` alone loses Ana, whose contract has no end. `count(*)` counts her twice, because she has two contracts. Dan came and left between two firsts, so only `any_time` sees him.

**Cost:** months times contracts. For 12 months and 50,000 contracts that's 600,000 comparisons, which is fine. For days over ten years, count the starts and ends per day and build a running total.

**Follow-up: "Which number goes on the chart?"** I'd ask what it's for. Staff planning needs the people who use the gym. A comparison of months needs one fixed day.

### Problem 14: The league table

A table football league, here with three teams. "Build the table: 3 points for a win, 1 for a draw."

```sql
create table matches (id, home, away, h, a) as values
  (1, 'Owls', 'Bees', 2, 1),
  (2, 'Owls', 'Cats', 2, 1),
  (3, 'Bees', 'Cats', 0, 0),
  (4, 'Bees', 'Owls', 3, 1),
  (5, 'Cats', 'Owls', null, null);
```

#### Solution

**Ask first:** what decides if the points are equal? Goal difference. Match 5 hasn't been played.

Each match is one row, but the answer needs one row per **team and match**. So turn each match into two rows, one from each side:

```sql
with sides as (
  select home as team, h as won, a as lost
  from matches
  union all
  select away, a, h
  from matches
)
select
  team,
  count(*) as played,
  sum(case
    when won > lost then 3
    when won = lost then 1
    else 0
  end) as points,
  sum(won - lost) as diff
from sides
where won is not null
  and lost is not null
group by team
order by points desc, diff desc, team;
```

```text
 team | played | points | diff
------+--------+--------+------
 Owls |      3 |      6 |    0
 Bees |      3 |      4 |    1
 Cats |      2 |      1 |   -1
```

**The traps:** `union` instead of `union all` removes equal rows. The Owls won 2:1 twice, and one win disappears: they'd have 3 points. And without the `where`, the match that's still to come counts as played, with 0 points for both, because the null falls into `else`.

**Cost:** two reads of `matches`. `cross join lateral (values (home, h, a), (away, a, h)) s (team, won, lost)` does the same with one.

**Follow-up: "A team that hasn't played yet is missing."** Start from a table of teams, `left join` the sides, count `won` and not `*`, and use `coalesce` for the difference. The condition on the result moves into `on`, as with the empty gym class.

## Pitfalls and interview traps

> [!TRAP]
> **Typing before asking.** "Late", "active", "per day", "top two" all have two meanings. One question costs ten seconds and shows that you've met real users.

> [!TRAP]
> **Repairing with `distinct`.** Rows that appear twice have a reason, mostly a join that multiplies. `distinct` hides it, and sums stay wrong. Find the join.

> [!TRAP]
> **A condition on the right table of a `left join` in `where`.** It removes the rows that the left join was there to keep. Put it into `on`.

> [!TRAP]
> **An order that isn't complete.** `order by day desc` with two rows on that day gives one of them, and not always the same. End the order with something unique.

> [!SENIOR]
> When your query is right, say when it stops being right: "This is correct while an order has one payment. With part payments, I'd group first."

## Interview questions

### Q1. How do you start when an interviewer gives you two tables and a question for a live SQL round?

I look at the rows, not only at the columns. Then I say what one row of each table stands for, and what one row of the answer will be, for example "one row per customer".

Next comes one question about the unclear word. "Active customer: with an order in the last 30 days, or with an open contract?" If the interviewer says "you decide", I decide aloud and write it as a comment.

Then I write two or three expected rows by hand from the sample. Now I have a test.

I build in steps: the join first, look at it, then the grouping. After the first correct result I add a null, a tie and a duplicate, and fix what breaks. I finish with the cost and the index I'd want.

### Q2. Which rows do you add to test an SQL query?

Five kinds, and each finds a different bug:

- a **null** in each column that I compare, sum or sort by
- a **tie** in the column that decides an order
- a **duplicate**, such as the same event sent twice
- a parent **without children**: a customer with no orders
- a value exactly **on the border**: midnight, the due date, the thirtieth minute

Then I run the query on an empty table too. `count` gives 0, but `sum` gives null, and a caller may not expect that.

In real work I keep these rows. They become a small test, with the expected result next to them, and the next person who changes the query runs it.

### Q3. What is wrong with this query? It should count the orders of December.

```sql
select count(*)
from orders
where placed_at between '2026-12-01' and '2026-12-31';
```

`placed_at` is a timestamp, and `'2026-12-31'` becomes midnight at the start of that day. So nearly the whole of 31 December is missing. In a shop, that's one day in 31, about 3 %, and nobody notices.

The fix is a half-open range: `placed_at >= '2026-12-01' and placed_at < '2027-01-01'`. It works for dates and for timestamps, and it needs no thought about 30 or 31 days or 23:59:59.999.

The second problem is the time zone. If the column is `timestamptz`, both borders are midnight in the zone of the session. For a report about a shop in Lisbon, I'd write the zone into the query.

I avoid `between` for time in general. For whole dates it's fine, since both ends are included and that's what people mean.

### Q4. What is the difference between row_number, rank and dense_rank, and when do you use each?

All three number the rows of a window in an order. They differ when two rows are equal.

`row_number` gives each row its own number, so one of two equal rows gets the lower one by chance, unless the order is complete. `rank` gives both the same number and leaves a gap after them: 1, 2, 2, 4. `dense_rank` leaves no gap: 1, 2, 2, 3.

I use `row_number` when I want exactly one row, such as the latest status of an order. There I add a unique column to the order. `rank` fits a competition: two silver medals and no bronze. `dense_rank` fits a question about values: the three highest prices.

In an interview I ask what should happen with a tie before I choose. The function follows from the answer.

### Q5. What is the difference between WHERE and HAVING?

`where` filters rows before they're grouped. `having` filters groups after the counting. So "orders above 50 euros" is `where`, and "customers with more than ten orders" is `having`.

It isn't only a rule of syntax. A condition in `where` means less work: fewer rows to group, and an index can help. If a condition is about a grouped column, such as `country = 'PT'`, both places give the same result, and I write it in `where`, because that says what I mean.

A question that needs both: "customers with more than ten paid orders this year". Paid and this year go into `where`, the ten goes into `having`.

A typical slip is `where count(*) > 10`. Postgres refuses it, since there is nothing to count yet when `where` runs.

### Q6. You need all customers without an order. Which ways are there, and which do you choose?

Three. `not exists` with a subquery that looks for an order of this customer. A `left join` to orders with `where orders.id is null`. And `not in` with a list of customer ids.

I choose `not exists`. It says what I mean, and nulls can't hurt it. `not in` returns nothing at all if the list has one null in it, and that can happen a year later, when somebody allows guest orders.

On speed, Postgres 18 plans `not exists` as an anti join: it stops at the first order it finds. The left join gets the same plan only if I test the column that I joined on, `orders.customer_id is null`. With `orders.id is null` the rows are the same, but it joins everything first and filters afterwards. Postgres 19 makes an anti join of both.

`not in` gets another plan, which can be far slower on big tables. Postgres 19 can turn it into an anti join too, but only when it can prove that there are no nulls.

### Q7. Your query is right on ten rows. The interviewer says: "The table has two billion." What do you say?

I ask what the query is for. A page that opens for one customer needs an index and reads twenty rows, no matter how big the table is. A report over all customers must read a lot, so an index won't save it.

For the page: which columns are in the filter, then the order, and that's the index. I'd check with `explain analyze` that it's used.

For the report: read less. Only the columns and the days I need, with the table partitioned by day. Then reduce early, before the joins. And don't compute the past again every morning: keep a table with one row per day and add yesterday.

If many such reports come, they belong in a column store or a warehouse, not on the database that serves the app. I'd say that last, because it's the most expensive answer.

### Q8. In the middle of a live SQL round you forget a function's name. What do you do?

I say so, and describe what it does: "There's a function that gives me the value from the row before. I think it's `lag`." Most interviewers help or don't mind.

If looking it up isn't allowed, I use a way that I know. `lag` can be a self join on the row number minus one. `filter` can be `sum(case ...)`. `distinct on` can be `row_number() = 1`. A second route shows more understanding than a remembered name.

What I don't do is go quiet or invent syntax and hope. And I tell them which database I'm used to. Date and text functions differ between products.

### Q9. You now run the SQL round for your own team. What do you ask, and what do you look at?

I give two small tables with rows and a question with one unclear word, close to our real work. It must be solvable in ten minutes, so that there's time for changes: a tie, a null, more data.

I write down four things. Did they ask what the word means? Did they build in steps and look at the rows? Did they find a mistake themselves? Could they explain what happens with a big table?

I let people look up syntax, and I say so at the start.

I use the same question and the same notes for everybody. And I check the exercise on two colleagues first. If one of them needs twenty minutes, the exercise is too hard.

## Recap

- Say the grain first: what is one row of the answer?
- One question about the unclear word: late, active, per day, top two.
- Null: comparisons drop it, `not in` breaks on it, `desc` sorts it first in Postgres, `group by` puts all of them together.
- Keep empty parents: `left join`, the condition in `on`, `count(child.id)`.
- Two child tables: group each one before you join, or the sums multiply.
- One row per group: `row_number() = 1` with a complete order. Ties shown: `rank`.
- Convert to the local time zone first, then cut to a day. Filter with half-open ranges.
- A ratio is a sum divided by a sum. Multiply by `100.0`, protect the zero with `nullif`.
- Add the nasty row yourself, then say the cost.
