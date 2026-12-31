---
title: Modelling and Pipeline Exercises
summary: "Four tasks to model (car sharing, a school timetable, subscriptions, hospital beds) and four pipeline problems (double files, moving pages, last March again, no updated_at), each with a model answer and what weak answers miss."
level: senior
tags: [data-modelling, pipelines, exercises, constraints, interview-practice]
checked: 2026-12-30
---

## Overview

A shop that hires out tools has one table for its machines:

```text
 id | tool        | rented_by | since
----+-------------+-----------+------------
  7 | Core drill  | Petra     | 2026-12-28
  8 | Tile cutter |           |
```

It worked for two years. Then the core drill comes back from repair, and the mechanic says the damage is from October. Who had it then? Every row in the table is correct, and nobody can answer. Each new customer has overwritten the last one.

The model stored the **state**, and the question was about an **event**. A table of rentals, with a start and an end, would have answered it, and the state would have been a query on top.

Interviewers give you tasks of this size because the first model is easy and the second question breaks it. The same is true for pipelines: "load this file each night" is easy until the file comes twice. They want to hear your questions, the rule for one row, what the database refuses, and what you decided to leave out.

This page has four modelling tasks and four pipeline tasks. Each takes 10 to 20 minutes on paper. After each model answer, there's a list of what a weak answer usually misses. I ran the SQL on Postgres 18 and the Python on 3.13.

## How to work on them

```mermaid
flowchart TD
  A["Ask three questions about use"] --> B["Say what one row is"]
  B --> C["Write the tables and the refusals"]
  C --> D["Test with the second question"]
  D -->|breaks| B
  D -->|holds| E["Name what you left out"]
```

The second question is nearly always one of these:

| For a model | For a pipeline |
| --- | --- |
| Who had it **then**? | What if it comes twice? |
| What did it cost **at that time**? | What if it comes late, or only half? |
| Can two people have it at once? | What if the source changes while I read? |
| What if somebody corrects it later? | Can I run last month again? |

Ask them yourself before the interviewer does.

> [!TIP]
> Write constraints as sentences first: "one car has at most one open trip". Then turn each sentence into a key, a `check`, a unique index or an exclusion constraint. What can't be turned into one becomes a test query. Say which is which.

> [!NOTE]
> **Coming from mobile or backend:** you'd check most of these rules in a service class. Two requests at the same moment both pass that check. A constraint in the database is the one place that sees both.

## Interview questions

### Q1. Model a car-sharing company: members book cars by the minute, and one car can't be used by two people. Which tables, and what must the database refuse?

*Members can book ahead or take a free car from the street. They sometimes return it late. Prices change.*

#### Solution

I'd ask first: is a booking the same as a drive? It isn't. A **booking** is a plan, a **trip** is what happened. A trip can start without a booking, and a booking can end without a trip. Beside a plain table `cars`, two tables carry the model:

```sql
create extension if not exists btree_gist;

create table bookings (
  id int primary key,
  car_id int not null references cars,
  member_id int not null,
  during tstzrange not null,
  status text not null default 'booked'
    check (status in ('booked', 'cancelled')),
  cents_per_minute int not null,
  exclude using gist
    (car_id with =, during with &&)
    where (status = 'booked')
);

create table trips (
  id int primary key,
  car_id int not null references cars,
  member_id int not null,
  booking_id int unique references bookings,
  started_at timestamptz not null,
  ended_at timestamptz,
  cents_per_minute int not null,
  check (ended_at > started_at)
);

create unique index one_open_trip
on trips (car_id) where ended_at is null;
```

The exclusion constraint says: no two active bookings with the same car and overlapping times. `&&` means "overlaps". Booking 9:00 to 11:00 and then 10:30 to 12:00 fails:

```text
ERROR:  conflicting key value violates exclusion
constraint "bookings_car_id_during_excl"
```

11:00 to 12:00 is accepted, since the range ends **before** 11:00. The partial index allows many finished trips and one open one.

The price stands in the trip. It's the price that the member agreed to, so tomorrow's change must not touch it. "Is the car free?" is a query, not a column.

One case no constraint here can see: somebody takes a car from the street that's booked in ten minutes. The code that starts a trip locks the row in `cars`, looks for a booking that begins soon, and then decides.

**Another model that holds:** one table `rentals` with a planned and an actual range, if every trip needs a booking. Here cars are also taken without one, so half of the columns would often be empty.

**What a weak answer misses**

- One table for plan and drive. Then a late return makes the plan wrong, or it can't be saved at all. Reality may overlap the next booking, so only bookings have the overlap rule.
- `cars.current_member_id`: the drill from the start of this page.
- The bill. Minutes, a fine and a refund are separate **charge lines** that are only added, never edited.
- GPS positions, one every few seconds, don't belong in these tables. They go to a store for time series, with a short retention, because they show where people were.
- Who drove before the damage was found? With trips, it's the last one that ended before that time.

### Q2. Model a school timetable. Lessons repeat every week, teachers fall ill, and rooms change for one day. How do you prevent double bookings, also for the exceptions?

#### Solution

There are two different things here: the weekly **pattern** ("7A has maths on Monday, period 2") and the **lesson on a date**. Teachers fall ill on dates, not in patterns.

`lessons` holds the pattern: group, subject, teacher, room, weekday, period. The second table holds each real lesson, generated from the pattern for one term without the holidays:

```sql
create table lesson_dates (
  lesson_id int not null references lessons,
  on_date date not null,
  period int not null,
  group_name text not null,
  teacher text not null,
  room text not null,
  cancelled boolean not null default false,
  primary key (lesson_id, on_date)
);

create unique index teacher_once
on lesson_dates (on_date, period, teacher)
where not cancelled;
```

Two more indexes of this kind cover `room` and `group_name`.

Is it wasteful to write out every date? 30 classes with 30 lessons a week and 40 weeks are 36,000 rows a year. That's nothing, and it buys a lot. A substitution is a plain update of one row, and the same index checks it:

```sql
update lesson_dates
set teacher = 'Costa'
where lesson_id = 1 and on_date = '2027-01-18';
```

```text
ERROR:  duplicate key value violates unique
constraint "teacher_once"
DETAIL:  Key (on_date, period, teacher)=
(2027-01-18, 2, Costa) already exists.
```

Costa teaches 7B at that time. With `'Dahl'` the update works.

One rule can't be an index: a **pupil** is in several groups. That needs a query, before the plan is published:

```sql
select g.pupil, d.on_date, d.period
from pupil_groups g
join lesson_dates d using (group_name)
where not d.cancelled
group by g.pupil, d.on_date, d.period
having count(*) > 1;
```

In my data it finds Mika, who is in class 7A and in the choir.

**What a weak answer misses**

- Columns `monday`, `tuesday` and so on. Every question then needs five conditions.
- A separate table of exceptions that is only laid over the pattern when it's read. It's smaller, and right for a personal calendar whose series never end. Here no constraint sees the result, so a substitute can be booked twice.
- What happens when the pattern changes in the middle of the term: rebuild only future dates, and keep the ones that were changed by hand. So a row needs a mark for "changed by hand".
- Two lessons that swap rooms. One `update` for both fails, because a unique index is checked row by row. An exclusion constraint with the same columns and `deferrable` allows it, since it's checked at the end of the statement.
- Names in place of ids. I used names here to keep the output short. A real table has `teacher_id`, `room_id` and `group_id`.
- Double periods, and weeks A and B. Ask. Both fit: more rows, or a filter in the generator.

### Q3. Model subscriptions for a streaming service. Prices rise, old customers keep their price for a while, and people switch plans. The finance team asks for monthly revenue at any past date.

#### Solution

I'd say the sentence that decides it: **the price belongs to the agreement with the customer, not to the plan.** The plan has a list price for new customers. Each subscription has periods, and each period has a plan and the price that was agreed.

```sql
create table plan_prices (
  plan text not null,
  valid daterange not null,
  cents int not null,
  primary key (plan, valid without overlaps)
);

create table subscription_periods (
  subscription_id int not null,
  during daterange not null,
  plan text not null,
  cents_per_month int not null,
  primary key
    (subscription_id, during without overlaps)
);
```

`without overlaps` is new in Postgres 18 and needs the extension `btree_gist`. On older versions, an exclusion constraint does the same. It means that a subscription can't have two prices on one day.

A switch of plan closes one period and opens the next, in one transaction. A price rise for old customers is the same step, and it can be written in advance with a future date. A cancellation sets the end.

Recurring revenue at a date is then one join. The second join is only there to show the usual mistake, today's list price for old months:

```sql
select
  m.day,
  count(*) as subs,
  sum(p.cents_per_month) as agreed,
  sum(l.cents) as list_today
from (values
  (date '2026-04-01'),
  (date '2026-07-01'),
  (date '2026-10-01')) as m (day)
join subscription_periods p
  on p.during @> m.day
join plan_prices l
  on l.plan = p.plan
  and l.valid @> current_date
group by m.day
order by m.day;
```

`@>` means "contains". With a small set where Basic rose from 9 to 11 euros on 1 July:

```text
    day     | subs | agreed | list_today
------------+------+--------+------------
 2026-04-01 |    3 |   2700 |       3300
 2026-07-01 |    2 |   1800 |       2200
 2026-10-01 |    3 |   3900 |       4100
```

`list_today` is what you get if a plan has only one price column: revenue in April that nobody has ever paid.

**Another model that holds:** a log of events (started, switched, price changed, cancelled), with the periods computed from it. It keeps the reason for each change. But then the database can't refuse two prices on one day.

**What a weak answer misses**

- **Invoices are a third thing.** An invoice copies its lines and amounts and is never changed. A mistake gets a credit note. The query above shows what was agreed. Only invoices and payments show money.
- `cancelled_at` and the end of the period are two dates. Someone cancels on the 3rd and watches until the 30th.
- Free trials and discounts: periods with a lower price or 0, and a reason. Otherwise "3 subs" counts people who pay nothing.
- A switch in the middle of a month: who calculates the part, by days or not at all? That's a rule from finance, so ask.
- Yearly plans, currencies and tax. Name them, then leave them out aloud.

### Q4. Model the beds of a hospital so that staff can ask who shared a ward with a certain patient last month. Nurses often enter a transfer hours after it happened.

#### Solution

One row is **one patient in one bed for one period**. A transfer ends one row and starts another. The second sentence of the task is the hard part. There are two times: when it happened, and when we learned about it.

```sql
create table bed_stays (
  id int generated always as identity primary key,
  admission_id int not null,
  bed_id text not null references beds,
  during tstzrange not null,
  recorded_at timestamptz not null default now(),
  replaced_at timestamptz,
  exclude using gist
    (bed_id with =, during with &&)
    where (replaced_at is null),
  exclude using gist
    (admission_id with =, during with &&)
    where (replaced_at is null)
);
```

A bed holds one patient at a time, and a patient lies in one bed. A correction never overwrites. It marks the old row as replaced and adds a new one, in one transaction. Admission 801 after two entries and one correction:

```text
    until     |   recorded   |   replaced
--------------+--------------+--------------
              | 02 Nov 10:05 | 04 Nov 09:05
 04 Nov 09:00 | 04 Nov 09:05 | 04 Nov 11:15
 04 Nov 07:00 | 04 Nov 11:15 |
```

The correction came because the constraint refused the next patient at 08:00: the bed was still taken until 09:00. It found a wrong time within hours.

`current_stays` is a view of the rows that aren't replaced, with the ward from `beds`. The question itself:

```sql
select
  o.admission_id,
  sum(upper(c.common) - lower(c.common)) as together
from current_stays s
join current_stays o
  on o.ward = s.ward
  and o.admission_id <> s.admission_id
cross join lateral (
  select s.during * o.during
    * tstzrange('2026-11-01', '2026-12-01') as common
) c
where s.admission_id = 801
  and not isempty(c.common)
group by o.admission_id
order by together desc;
```

```text
 admission_id | together
--------------+----------
          803 | 21:30:00
          802 | 11:00:00
```

`*` on ranges is their common part, here of both stays and November. The month also gives an end to stays that are still open. Without it, `upper` is null and so is the time together. `sum` adds up a patient who changed beds within the ward. "Who was in bed 3-01 on the 3rd at midnight?" is `during @> timestamptz '...'`.

**Another model that holds:** store the movements (admitted, moved, left) as the wards report them, and compute the stays. It's close to how staff work. But the overlap rules then need a second table.

**What a weak answer misses**

- `beds.patient_id`. It's the state again, without a past.
- The second time axis. After an incident, somebody asks "what did the screen show at 10:00?". Only `recorded_at` and `replaced_at` answer that.
- Beds move, and wards are renamed. Then the ward of a bed needs a period too, or old answers change.
- A bed can be closed or waiting for cleaning. That's a period of the bed without a patient, in the same or a second table.
- Access. This table says who was ill, where and when. I'd log each read of a patient's history, and give analysts counts, not names.

> [!SENIOR]
> Two time axes make every query longer, and most tables don't need them. Say where you'd use them: health, money, law. And hide them behind a view of the current rows, so that nobody forgets the filter.

### Q5. A partner sends a file of payouts each night. Some nights it arrives twice, some nights as a corrected version with the same name. How do you load it so that each day is right?

#### Solution

"Twice" can mean three things: the same bytes again, a corrected file, or a file that was still uploading when we read it. And two equal lines **inside** a file can both be real: two sales of 4.50 at the same kiosk.

So I treat the file as a unit. It has a day inside and an end line with the row count. A table `files` keeps the hash of each one with a unique constraint. The core of the load:

```python
first, *lines, last = data.decode().splitlines()
day = first.removeprefix("DAY;")
if last != f"END;{len(lines)}":
    return "refused: incomplete"
sha = hashlib.sha256(data).hexdigest()
with conn.transaction():
    conn.execute(
        "select pg_advisory_xact_lock(hashtext(%s))",
        ["payouts " + day])
    new = conn.execute(
        "insert into files (sha256, name, day) "
        "values (%s, %s, %s) "
        "on conflict (sha256) do nothing "
        "returning id", [sha, name, day]).fetchone()
    if new is None:
        return "skipped: known content"
    conn.execute(
        "delete from payouts where day = %s", [day])
    ...  # insert the lines: file id, line number, values
```

The key of `payouts` is `(file_id, line_no)`, so two equal lines are two rows. The new file **replaces** its day. All in one transaction: readers see the old day or the new one, never half. The lock makes two workers with files of the same day wait for each other. An empty file raises an error at the first line and changes nothing.

Four arrivals, in this order:

```text
first file         loaded                  3 rows 2100
same bytes again   skipped: known content  3 rows 2100
half a file        refused: incomplete     3 rows 2100
corrected version  loaded                  3 rows 2150
```

**What a weak answer misses**

- "Skip it if the name is known" loses the correction. "Always append" doubles the day.
- `select distinct`, or a unique key on shop and amount, deletes the second real sale.
- An upsert by the partner's payout id also works, if there is one. But a line that's missing in the correction must then be deleted too.
- The day comes from the file, not from the clock. A file for the 14th can come on the 16th.
- Order: an old version that we've never seen may arrive **after** the correction and replace it. And if they go **back** to the first version, its hash is known, so we skip it. Only the partner can solve that, with a version number in the file. Ask for it, and refuse a lower one.
- The original file stays in storage, unchanged. Then a bug in our parser is a reload, not a mail to the partner.
- What if no file comes? A load that isn't started can't fail. An alert asks "do we have yesterday?".

### Q6. You copy orders from a partner's API, page by page with a token. Orders change while you read, and some are missing afterwards. How do you read without gaps?

#### Solution

First, what's in the token? If it's only an offset ("start at row 3"), then a row that leaves the list moves all others up by one, and we jump over one.

Asking for "changed between A and B, oldest first" is a good start, because the window has a fixed end. But an edit during the read gives a row a **new** time and takes it out of the window. A small imitation shows it: seven orders, with the times 1 to 7. `api.page` returns three rows and the next token, which is an offset. After the first page, somebody edits order 2:

```python
def by_token(api, change):
    seen, token = {}, 0
    while token is not None:
        rows, token = api.page(until=7, token=token)
        seen.update({n: t for t, n in rows})
        change(api)
    return seen

def by_last_seen(api, change):
    seen, after = {}, 0
    while True:
        rows, more = api.page(after=after, until=7)
        seen.update({n: t for t, n in rows})
        change(api)
        if more is None:
            return seen
        if rows[-1][0] == after:
            raise RuntimeError("one time fills a page")
        after = rows[-1][0]
```

```text
by_token missing: {4}
by_last_seen missing: set()
```

Nobody touched order 4, and it's the one that's lost. The next window doesn't bring it either, since its time is in the past.

The second function never uses the token. It asks for the first page **after the last time it saw**, that time included, so rows with equal times are read again. A dictionary, or an upsert by id in the database, absorbs the repeats. If one time fills a whole page, it stops loudly, because it would never move on.

If the partner's token holds a position ("after time 3, id 3"), then it's as good, and I'd use it. The documentation should say so. If it doesn't, ask.

**What a weak answer misses**

- The mark for the next run is saved only **after** all pages are stored. If the job dies on page 40, the window starts again, and the upsert makes that harmless.
- The next window begins a few minutes before the end of the last one. An order can carry the time 10:00:00 and become visible at 10:00:03.
- An upsert must not go back in time: update only if the new `updated_at` is not older.
- **Deletes** never appear in such a list. Compare all ids once a week, or ask for a feed of deletions.
- Limits: wait as long as `Retry-After` says, and store each raw page, so that a parser bug doesn't cost another 40,000 requests.

### Q7. An auditor wants the revenue report for last March again. You run the same query with the same dates, and the number is different. Why, and how do you make a report repeatable?

#### Solution

I'd first ask which one they want: March **as we knew it then**, or March **as we know it today**? Both are right. They answer different questions, and a report must say which one it is.

The number moved because March kept changing after it was over. These are the March rows of a small theatre, where `day` is the day of the performance:

```text
 id |    day     | cents |     note      |  recorded
----+------------+-------+---------------+------------
  1 | 2026-03-04 | 50000 | tickets       | 2026-03-04
  2 | 2026-03-21 | 70000 | tickets       | 2026-03-21
  4 | 2026-03-21 | -8000 | refund of 2   | 2026-04-19
  5 | 2026-03-30 | 12000 | late cash box | 2026-05-06
```

If corrections are new rows and each row has the time when it was recorded, one query gives both answers. The three names with a colon are its parameters:

```sql
select sum(cents) as cents
from entries
where day >= :'from_day'
  and day < :'to_day'
  and recorded_at < :'as_of';
```

```text
as_of 2026-04-03   120000
as_of 2026-12-30   124000
```

And the difference can be listed row by row: entries 4 and 5. That list is what the auditor really needs.

Three things must be fixed for a repeatable report: the **period**, the **as-of time**, and the **version of the code**. I'd store them with the result of each published run, in a table `report_runs`. The published number is a document. It stays, and a new one gets a new row.

**What a weak answer misses**

- `now()` or `current_date` inside the query. Then no run can be repeated. Dates are parameters.
- Dimensions change too. If a show moved from "drama" to "family" in June, March by category is different. The category needs a history, or the report keeps a copy.
- "We use time travel of the warehouse." In December 2026, BigQuery keeps at most 7 days, and Snowflake at most 90, on the higher editions. That's for accidents, not for auditors.
- Running old code. A scheduler may start a backfill with **today's** code. In Airflow 3 that's the default for backfills. If the definition of revenue changed in May, that's a third number.
- Sources that overwrite. If the shop's database updates rows in place, the raw layer must keep each day's version, and that only works from the day you start.

> [!SENIOR]
> Offer a process, not only a table: the month stays open until the fifth working day, then it's closed. Later entries appear in the next report as "corrections for earlier months". Finance has worked like that for a long time, and it ends the discussion about moving numbers.

### Q8. A supplier's database has a stock table with 4 million rows and no updated_at column. You need the changes each night, and you may only read. What do you do?

#### Solution

In order of preference:

1. **Ask.** A column `updated_at` with a trigger is little work for the owner. It doesn't show deleted rows, so ask for a table of deletions as well. The answer may be no, but ask.
2. **Read the database's own log** (change data capture). It has every change and every delete, in order. It needs rights and settings on their server, so it's also their decision.
3. **Copy everything and compare** with yesterday. It needs only the right to read, and 4 million narrow rows are a small nightly job. Ask for a quiet hour or a replica to read from.

For the third way, load today's copy next to yesterday's:

```sql
select
  coalesce(t.sku, y.sku) as sku,
  case
    when y.sku is null then 'insert'
    when t.sku is null then 'delete'
    else 'update'
  end as change
from yesterday y
full join today t on t.sku = y.sku
where (y.sku, y.quantity, y.note)
  is distinct from (t.sku, t.quantity, t.note)
order by sku;
```

```text
 sku | change
-----+--------
 B2  | update
 C3  | delete
 D4  | update
 E5  | insert
```

A full join keeps rows that exist on one side only, so inserts and deletes come out of the same query. `is distinct from` treats null as a normal value. For B2, only the note changed, from `fragile` to null. With `y.note <> t.note`, the query found D4 and missed B2.

The result can go into a history table, with the date of the comparison.

**What a weak answer misses**

- **Half a copy looks like a mass delete.** If the connection breaks after 1 million rows, the comparison reports 3 million deletes. Check the count first: stop if today has, say, 5 percent fewer rows than yesterday, and let a person decide.
- Hashes. Comparing `md5` of all columns saves space, but `'a' || null` is null, and `1 || '23'` equals `12 || '3'`. Use a separator, and replace nulls with a mark that can't occur.
- Changes in between are lost. Stock that goes from 5 to 0 and back to 5 during the day was never empty for us. If somebody needs that, only the log helps.
- The time of the change is unknown. We know "between two copies". Don't call the column `updated_at`; `seen_at` is honest.
- "Only rows with a higher id" finds new rows, and no change to an old one.

## Pitfalls and interview traps

> [!TRAP]
> **Drawing tables before asking.** "Can a trip start without a booking?" changes the whole model. Two or three such questions cost a minute.

> [!TRAP]
> **Storing the state only.** `rented_by`, `current_bed`, `price`. Ask for each such column: will somebody want to know what it was in October?

> [!TRAP]
> **Rules that live only in words.** "The app makes sure of that" fails with two requests at once, and with the first script that writes past the app. Name the constraint, or the test query if no constraint is possible.

> [!TRAP]
> **"We remove duplicates."** Say by which key, and why two equal rows can't both be real. Often they can.

> [!TRAP]
> **History for everything.** Two time axes on a table of opening hours is work without use. Say what you leave simple, and why.

## Recap

- Say what one row is before you draw the second table.
- Plan and reality are two tables: booking and trip, pattern and date, agreement and invoice.
- A price is copied to where it was agreed. List prices are only for the next customer.
- Overlaps are refused by an exclusion constraint, or by `without overlaps` since Postgres 18.
- If facts are corrected later, keep two times: when it happened and when it was recorded.
- A file is a unit: hash it, check that it's complete, and replace its day in one transaction.
- With offset tokens, rows can be lost while you read. Continue after the last value you saw, and upsert.
- A repeatable report fixes the period, the as-of time and the code version.
- Without `updated_at`: ask, read the log, or compare full copies, and guard against half a copy.
- After each answer, name what you left out.
