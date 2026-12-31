---
title: History and Time
summary: "What was the price on Tuesday, who changed it, and what did we believe then? Status history, valid time and system time, temporal keys in Postgres 18, audit tables, and soft delete with its real cost."
level: senior
tags: [sql, postgres, data-modelling, history, temporal, audit, soft-delete]
checked: 2026-12-30
---

## Overview

A customer writes: "The tent was 229 euros on Tuesday. Today you want 249. Your colleague said I'd get the old price."

```text
select name, price_cents from products where id = 3;

     name     | price_cents
--------------+-------------
 Tent for two |       24900
```

Nobody can check. Marketing thinks there was an offer until Sunday. The table has an `updated_at` column, and it says that something in this row changed yesterday. It doesn't say what, or from which value. An `update` replaced the old price, and with it the answer.

Every table that you overwrite answers one question: "what is true now?" The questions that cost money are about the past. What was the price that day? How long do parcels wait? Who changed the bank account? What did last month's report know when we sent it?

**Modelling history** means deciding, column by column, which of these questions you'll have to answer, and storing just enough for them. You can't add it later: history starts on the day you begin to keep it.

In interviews this shows up as "how would you store price changes?", "soft delete, yes or no?" and "the auditor asks who did this". A senior answer separates two kinds of time that most people mix up.

## How it works under the hood

### Four questions, four designs

| Question | Name | Design |
| --- | --- | --- |
| What was agreed at the time? | Snapshot | Copy the value into the order |
| What steps did it go through? | Status history | One row per change |
| What was true on that day? | Valid time | Rows with a period |
| What did our database say on that day, and who changed it? | System time, audit | Old versions kept by a trigger |

Take the smallest one that answers the question. An order that keeps its own price needs no price history to print an invoice. A price history is needed once somebody asks "what did it cost on Tuesday?" without having bought it.

### Status history: the event is the fact

```mermaid
stateDiagram-v2
  [*] --> new
  new --> paid
  paid --> shipped
  new --> cancelled
  paid --> cancelled
```

`orders.status` says "shipped". The warehouse manager asks how long orders wait between paying and leaving. The column can't tell, so each change becomes a row:

```sql
create table order_status_changes (
  id bigint generated always as identity primary key,
  order_id bigint not null references orders (id),
  from_status text,
  to_status text not null,
  changed_at timestamptz not null default now(),
  changed_by text not null
);
create index on order_status_changes
  (order_id, changed_at);
```

Rows are only added, never changed. The arrows of the picture can be a table too, `status_moves (from_status, to_status)`: a foreign key on both columns then refuses a jump from new to shipped. The waiting time comes from comparing each row with the one before:

```sql
select
  order_id,
  to_status,
  changed_at - lag(changed_at) over (
    partition by order_id
    order by changed_at, id
  ) as waited
from order_status_changes
order by order_id, changed_at, id;
```

```text
 order_id | to_status |     waited
----------+-----------+-----------------
      104 | new       | (null)
      104 | paid      | 00:01:00
      104 | shipped   | 1 day 13:04:00
      107 | new       | (null)
      107 | paid      | 00:02:00
      107 | shipped   | 4 days 02:28:00
```

Keep `orders.status` as well. Most screens want only the current value, and reading the last event for each order is more work. It's a copy, so write both in one transaction.

The common shortcut is a set of columns: `paid_at`, `shipped_at`, `cancelled_at`. It's good when each step happens at most once. It fails when a parcel comes back and is shipped again: the second date replaces the first.

### Two kinds of time

This is the part that separates answers.

- **Valid time**: when something is true in the real world. "The offer runs from 20 March to 4 April."
- **System time**: when the database knew it. "We typed the offer in on 18 March."

They differ whenever someone enters a fact early or late. A price for June is typed in May. A salary change is agreed in January and entered in March. A customer moves on the 1st and tells you on the 20th.

A history table filled by a trigger holds system time. It can't say that the price of June is already known, because for the trigger, a change is true from the moment of the update. A table with periods that people enter holds valid time. It can't say what last month's report saw, because a corrected period leaves no trace.

Some businesses need both at once, which is called **bitemporal**: insurance, payroll, trading. For most tables one is enough. Ask: "Do people enter changes for another day?" If yes, start with valid time.

### Valid time with a temporal key

One row per price, with the period in which it applies. Postgres 18 can protect such periods with the key itself:

```sql
create extension if not exists btree_gist;

create table product_prices (
  product_id bigint not null references products (id),
  price_cents int not null check (price_cents >= 0),
  valid tstzrange not null,
  primary key (product_id, valid without overlaps),
  check (not lower_inf(valid))
);
```

`tstzrange` is a start and an end in one value. `[` includes the start, `)` leaves out the end, and a missing end means "until further notice". `without overlaps` refuses two prices for one product at the same moment. The tent's history:

```text
 price_cents |  from_day  |   to_day
-------------+------------+------------
       24900 | 2026-01-01 | 2026-03-20
       22900 | 2026-03-20 | 2026-04-05
       24900 | 2026-04-05 | (null)
```

And the customer's question becomes one line. `@>` means "contains":

```sql
select price_cents
from product_prices
where product_id = 3
  and valid @> timestamptz '2026-03-31 22:30+00';
```

```text
 price_cents
-------------
       22900
```

Using "end is not included" everywhere saves you from a classic bug. If one price ends at 23:59:59 and the next begins at 00:00:00, an order placed at 23:59:59.5 has no price.

Two things the key doesn't do. It allows **gaps**, a week with no price at all. And changing a period stays your work: to insert a new price, you first have to end the old one.

### System time with a trigger

For "what did the row look like, and who changed it", copy the old version away on each update and delete. The table gets a column that says since when the current version exists.

Some databases do it for you: SQL Server and MariaDB have system-versioned tables. They keep the old versions, but not who made the change. Postgres 18 has no such feature, and its temporal keys are about valid time. There you write a trigger, or keep the history outside, from the change log.

### Soft delete, and what it really costs

**Soft delete** sets `deleted_at` and keeps the row. The Python track lists the reasons to be careful. Here is what it looks like in the numbers. A customer deletes a review with 2 stars and writes a new one with 5. One other customer gave 5 as well:

```text
 product_id | wrong | right
------------+-------+-------
          1 |   4.0 |   5.0
```

"Wrong" is `avg(stars)` by somebody who didn't know about the column. There was no error, and nobody will look for one. Each new query, each report and each join has to remember the condition, for as long as the table exists.

Ask what the wish behind it is:

| The wish | A better fit |
| --- | --- |
| Undo within 30 days | Soft delete **with** a job that removes for good |
| The thing ended | A status or an end date: closed, retired, cancelled |
| We must keep it for the law | Archive table with fewer readers |
| Who deleted it? | Audit history |

A cancelled order or a retired tent isn't deleted at all. It's a normal row in a state that the business has a word for.

## In practice

### Change a price, correctly

Inserting the new price alone is refused, because the old one is still open:

```text
ERROR:  conflicting key value violates exclusion
        constraint "product_prices_pkey"
```

End the old row and add the new one in one transaction:

```sql
begin;
update product_prices
set valid = tstzrange(
  lower(valid),
  timestamptz '2026-06-01 00:00+00'
)
where product_id = 3
  and upper_inf(valid);

insert into product_prices (product_id, price_cents, valid)
values (
  3,
  25900,
  tstzrange(timestamptz '2026-06-01 00:00+00', null)
);
commit;
```

This can run in May. The change happens by itself on 1 June, with no job at midnight. The shop reads the price with `valid @> now()`.

An offer in the middle of a period needs three pieces: shorten the old row, insert the offer, insert the old price again after it. The SQL standard has `for portion of` for this. Postgres has it neither in 18 nor in 19, so write one function for it and test the edges.

### A foreign key that knows about time

An advertising banner says "229 euros" for certain days. It should only exist while the product has a price at all:

```sql
create table offers (
  product_id bigint not null,
  during tstzrange not null,
  slogan text not null,
  foreign key (product_id, period during)
    references product_prices (product_id, period valid)
    deferrable initially deferred
);
```

The period of the offer must be covered completely, and several price rows together may cover it. An offer from 25 March to 10 April is accepted, although the price changes on 5 April. One that starts on 25 December, before the first price, is refused. The only behaviour on delete is to refuse, there is no `cascade`.

The word `deferred` matters for the price change above. Between the update and the insert, a banner for June has no price for a moment. A normal foreign key fails right there. A deferred one is checked at commit, when both rows are in place.

### Keep every version of a product

This is system time, so the columns are called `row_from` and `row_to`. The category is left out here to keep it short. In your table, copy every column that somebody may ask about.

```sql
alter table products
  add column row_from timestamptz not null default now();

create table products_history (
  id bigint not null,
  name text not null,
  price_cents int not null,
  row_from timestamptz not null,
  row_to timestamptz not null,
  changed_by text
);
create index on products_history (id, row_from);
```

```sql
create function keep_product_version() returns trigger
language plpgsql as $$
declare
  moment timestamptz := clock_timestamp();
begin
  if tg_op = 'UPDATE' and new is not distinct from old then
    return new;
  end if;
  insert into products_history
  values (
    old.id, old.name, old.price_cents, old.row_from, moment,
    nullif(current_setting('app.actor', true), '')
  );
  if tg_op = 'DELETE' then return old; end if;
  new.row_from := moment;
  return new;
end $$;

create trigger products_versions
  before update or delete on products
  for each row execute function keep_product_version();
```

Then somebody sets the price to 229, somebody saves the same form without a change, and later it goes back to 249:

```text
 price_cents |     row_from     |      row_to      | by
-------------+------------------+------------------+-------
       24900 | 2026-01-01 00:00 | 2026-12-30 17:33 | maria
       22900 | 2026-12-30 17:33 | 2026-12-30 17:34 | jon
```

`by` is the person who ended that version. The current version isn't in the list: for "what did the row look like on that day", search the history and `products` together. For rows that were there before the trigger, `row_from` is only the day you added the column; here it was set by hand.

Two details took some care. The save without a change leaves no row, thanks to the first `if`. And the function uses `clock_timestamp()`, the time on the clock, and not `now()`, which is the start of the transaction. A transaction that started early and wrote late would otherwise produce a version that ends before it begins. A bulk update of a million rows also writes a million history rows, in the same transaction.

### Who was it?

The trigger only sees the database user, and all requests share that one. The application has to tell the database who acts. With SQLAlchemy, do it once for every transaction:

```python
make_session = sessionmaker(engine)


@event.listens_for(make_session, "after_begin")
def tell_database_who(session, transaction, connection):
    connection.execute(
        text("select set_config('app.actor', :actor, true)"),
        {"actor": session.info.get("actor", "unknown")},
    )


with make_session(info={"actor": "user:42"}) as session:
    ...
```

The `true` makes the setting end with the transaction. With a connection pool that matters: a setting for the whole session would stay on the connection, and the next request would write under somebody else's name.

After the transaction, the setting on this connection is an empty text and not null. That's why the trigger uses `nullif`.

## Pitfalls and interview traps

> [!TRAP]
> **"We have updated_at."** It says that something changed, not what or from which value. The next update erases even that. Name the question that must be answered, then choose the table for it.

> [!TRAP]
> **Mixing up the two times.** "The trigger keeps all prices, so I can plan next month's price." The trigger only knows when the database was changed. Plans and late corrections need a period that people enter.

> [!TRAP]
> **A join on periods that touch.** With `between start and end` on both sides, the day of the change belongs to two rows, and the order counts twice. Use ranges that leave out the end, and one rule for the whole system.

> [!TRAP]
> **Calling soft delete "GDPR deletion".** The name and address are still in the table. A request to erase needs a real delete or an anonymised row, in the history tables as well.

> [!SENIOR]
> Talk about the history's own life. Who may read it, how long is it kept, how is it partitioned so that old months can be dropped, and how does a person's data get out of it? An audit table that keeps everything for ever is a second copy of all personal data, with fewer eyes on it.

## Interview questions

### Q1. How would you store the prices of a product so that you can answer "what did it cost on 12 March"?

With a table of prices, one row for each period: product, price, valid from, valid until. The end isn't included, and an open end means the current price. The question is then a lookup of the row whose period contains the 12th.

The database should refuse overlaps, or a join will find two prices and double the revenue. In Postgres I'd use a range type with an exclusion constraint, or from version 18 a primary key with `without overlaps`.

To change a price, I end the current row and insert the next in one transaction. Prices for the future are entered ahead and begin on their own.

I'd still copy the price into each order line. The history says what the list price was. The line says what this customer paid, after a voucher and a manual discount.

### Q2. What is the difference between valid time and system time?

Valid time is when something is true in the world. System time is when the database recorded it.

An example: an employee's raise applies from 1 January, and HR enters it on 10 March. In valid time the new salary starts in January. In system time it starts in March.

They answer different questions. "What was the right salary for February?" needs valid time. "Why did the February payslip show the old amount?" needs system time, because in February nobody had told the database.

A history table written by a trigger gives system time for free. It can't take plans or late corrections. A table with periods entered by people gives valid time, and overwriting a period leaves no trace of the old belief.

If both questions will be asked, as in payroll or insurance, each row gets both periods. That makes every query harder, so I'd do it only for the few tables that need it.

### Q3. Would you add deleted_at to every table by default?

No. It puts a condition into every query for ever, and the one that forgets it shows deleted data or counts it, without an error.

It also weakens the rules in the database. A unique constraint has to become partial, or a person can't sign up again. A foreign key accepts a parent that is "deleted". And the table keeps growing.

I ask what the wish is. "Undo" is a good reason: then I use it on that table, with a view that hides the deleted rows, and a job that really deletes after thirty days. "It has ended" is a status, such as closed or retired. "We need to know who did it" is an audit history. "The law wants ten years" is an archive with few readers.

And a request to erase personal data isn't fulfilled by a flag.

### Q4. How do you find out how long orders spend in each status?

I need one row for each change of status: order, new status, time, and who did it. A single status column can't tell, and `updated_at` moves with every other change too.

With that table, a window function compares each change with the previous one of the same order, and the difference is the time in the previous status. For the status an order is in now, I take the current time minus its last change.

Then I'd look at the distribution, not the average: the median and the slowest five per cent, by week. One forgotten order that waited ninety days bends an average.

If this history was never stored, I'd say so instead of guessing from `updated_at`. We can start to record today. Perhaps other traces help for the past, such as the parcel service's scans or the payment provider's times.

### Q5. What is wrong with this audit trigger?

```sql
create function log_change() returns trigger
language plpgsql as $$
begin
  insert into audit (table_name, row_id, changed_by, at)
  values (tg_table_name, new.id, current_user, now());
  return new;
end $$;
```

It says that a row changed, but not how. Without the old and the new values, the auditor's question "what was it before?" stays open.

`current_user` is the database user. The whole application shares one, so every line says `app`. The application must pass the real person, for example with a setting that lasts for the transaction.

On a delete, `new` is null. So `new.id` is null, and if the trigger fires before the delete, `return new` returns null and silently cancels it.

It also logs updates that changed nothing. And the audit table should be protected: the application's user may insert rows, but not change or delete them, or the person who did it can also remove the proof.

### Q6. Triggers, application code or the change log: where do you record history?

A trigger sees every write to the table, also from a script or a console. It runs in the same transaction, so there is no change without its history. It makes writes slower, it's invisible to people who read only the code, and it doesn't know the reason or the person unless the application tells it.

Application code knows the reason: "refund approved by the team lead". It misses every write that goes another way.

Reading the database's change log, change data capture, costs the application little and can feed a warehouse. The history then lives elsewhere, arrives a bit later, and the person is missing unless the row itself holds it.

For "nobody may change this without a trace", I use a trigger. For steps with a meaning in the business, such as approvals, I write an explicit event in the code. For analytics I'd take the change log.

### Q7. How do you join orders to a price history without counting an order twice?

The join has the product and the time: the order's time must lie in the price's period. Each order line must meet exactly one price row.

Two or more matches happen when periods overlap, or when the end of one period equals the start of the next and both ends are included. So I leave out the end in every period, and let a constraint refuse overlaps.

No match happens when there is a gap. With an inner join, those orders disappear from the revenue with no message. I'd use a left join and count the rows without a price.

Then I check the grain: the number of rows after the join must equal the number of order lines before. That one comparison finds both mistakes, and I'd keep it as a test that runs with the report.

### Q8. A manager wants "complete history of everything, just in case". What do you answer?

I'd ask for three questions that somebody will ask of that history. They usually name prices, contracts and permissions, and no one needs old versions of the search settings.

Everything has a price. Each update writes one more row, history tables grow faster than the data, backups and restores take longer, and personal data exists in one more place that a deletion has to reach.

There is also a trap in "just in case": nobody tests it. In the first real case, people find that the history doesn't say who made the change, or that it stopped after a migration.

So I'd propose a list of tables with a reason, an owner and a time to keep each one, and a small screen that reads the history, so that it's used and stays correct. For rare questions about the rest, the backups with point-in-time recovery may be enough, and I'd say how far back those go.

### Q9. A user asks for erasure of their personal data. Your tables have full history. How did you design for that?

I'd design so that personal data sits in few places. The history of an order refers to the customer by id and doesn't repeat name and address in each version.

For history tables with personal columns, I use the same key as the main table, so one job can find all versions of one person and delete or anonymise them. An audit row can keep "who changed what kind of field, when", without the old value of an address.

Some records must stay for the accounts, for example invoices. Those have their own legal reason and time limit, and I'd keep them away from the daily tables, with fewer readers.

Backups are the remaining part. Usually they expire after a fixed time, and a list of erased ids is applied again after any restore. I'd check the exact rules with the privacy team rather than decide alone.

> [!SENIOR]
> Mention the test: create a person, use the product for a day, erase them, then search every table and the warehouse for their email. That finds the history table which nobody had on the list.

### Q10. A nightly report for March gives a different number each time you run it. Finance is angry. What could be the reason, and how do you make it stable?

The report reads current values for a past month. Any later change flows in: a customer moved to another country, a product changed its category, an order from March was corrected in April, a refund arrived.

First I'd find out which of these happened, by comparing two saved outputs row by row.

Then there are two different needs. Finance wants a number that stays: at month end we store the result, or the rows behind it, with the date when it was made. Later corrections go into the next month, as in bookkeeping.

Analysts want the best current knowledge of March. That number may move, and the report should say "as of today".

For attributes that change, such as the country, I store the value that was true at the time of the order, or a history with periods. Which of the two is right for a report is a question for finance and not for me.

### Q11. How do you build "undo" for a delete in an app, without soft delete on every table?

I separate undo within seconds from recovery within weeks.

For seconds, the app can wait: it shows "Deleted. Undo" and sends the request only when the message is gone, or the server accepts a restore for a few minutes.

For weeks, I'd use a trash for the few things that users miss: a project, a document. The top object gets `deleted_at` and a view hides it. Its children are found through it, so they need no flag of their own. A job removes everything after thirty days.

Restoring has its own problems, and I'd raise them early. The name may be taken in the meantime. The parent folder may be gone. The person may have lost the right to it. So restore is a real operation with checks, and not "set the flag back to null".

For mistakes by our own staff, an archive table filled in the same transaction as the delete is often enough.

## Problem solving

### Problem 1: Which report was right?

A clinic pays its doctors per shift. Dr Ito's rate is 80 euros. On 5 May the office enters a new rate of 90, valid from 1 April. The April payslip was sent on 30 April. Design a table that can answer both: "what is the correct rate for April?" and "what did we believe on 30 April?"

#### Solution

Two times are involved, so each row needs both. Rows are never changed, except to close the time in which we believed them.

```text
 rate | valid from | we knew it from | until
------+------------+-----------------+--------
   80 | 1 Jan      | 1 Jan           | 5 May
   80 | 1 Jan to   | 5 May           | (open)
      | 31 Mar     |                 |
   90 | 1 Apr      | 5 May           | (open)
```

On 5 May, the belief "80, with no end" is closed. Two new beliefs replace it: 80 until the end of March, and 90 from April.

"What is correct for 15 April?" takes the rows with an open belief whose valid period contains 15 April: 90. "What did we believe on 30 April?" takes the rows that we knew on 30 April: 80. So the payslip was right by what was known, and the difference of 10 per shift is a correction in May.

As a table in Postgres:

```sql
create table doctor_rates (
  doctor_id bigint not null,
  rate_cents int not null check (rate_cents > 0),
  valid daterange not null,
  known tstzrange not null,
  exclude using gist (
    doctor_id with =,
    valid with &&,
    known with &&
  ),
  check (not isempty(valid) and not isempty(known))
);
```

The constraint says that at no moment did we believe two rates for the same day. Say the cost as well: each question now needs two conditions, so hide the table behind a view for "current knowledge".

### Problem 2: Soft delete on a live system

A project tool has `deleted_at` on 30 tables. Twice this year deleted projects appeared in customer reports. Propose a way out that doesn't stop the team for a month.

#### Solution

First make it hard to forget. For each table, give the raw table a new name such as `projects_all`, and create a view with the old name that filters. Existing queries keep working and are right by default. Simple views in Postgres accept inserts and updates, too. Give the application the same rights on the view. If the tables use row-level security, create the view `with (security_invoker = true)`: without it, the rules are applied for the view's owner, who usually sees every row. Only the trash screen and the clean-up job read the raw table. Renaming and creating the view belong in one transaction, table by table.

Then reduce. Go through the 30 tables with one question: did anyone restore a row of this table in the last year? For most, the answer is no. Children of a project don't need their own flag: they are gone when the project is.

For those tables, archive and delete in one statement:

```sql
with gone as (
  delete from reviews
  where id = 1
  returning *
)
insert into reviews_archive
select *, now()
from gone;
```

Finally, add the job that removes old rows for good. Without it, soft delete is only a slow way to keep everything.

## Recap

- An update destroys the old value. Decide per table which questions about the past you must answer.
- Snapshot for what was agreed, status rows for steps, periods for "true on that day", versions for "what did we know".
- Valid time is the world's clock, system time is the database's. A trigger only knows the second.
- Periods leave out their end. A constraint refuses overlaps, and gaps need their own check.
- `without overlaps` and `period` foreign keys exist since Postgres 18. Cutting periods is still your code.
- In a history trigger: skip saves without a change, use the clock time, and pass the real person per transaction.
- Soft delete is for undo, with a clean-up job. Things that ended have a status.
- History is personal data too: plan who reads it, how long it lives, and how someone gets out of it.
