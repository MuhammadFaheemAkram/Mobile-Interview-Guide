---
title: Constraints and Types
summary: "Rules that the database can enforce for you: null and check, unique in all its forms, no overlapping bookings, money and time types, generated columns, and where each has a hole."
level: core
tags: [sql, postgres, constraints, data-types, money, exclusion-constraint, generated-columns]
checked: 2026-12-30
---

## Overview

"All my orders are gone", writes a customer who has shopped here for months. Nothing was deleted. Her account exists twice:

```text
 id |      email      | orders
----+-----------------+--------
  1 | ana@example.com |      3
  9 | Ana@example.com |      0
```

She got a new phone and typed her address again. The keyboard made the first letter large. The app found no such account and offered to create one. The table has `unique (email)`, and it did its job: for the database, `A` and `a` are different letters.

A **constraint** is a rule that the database checks on every write, whoever writes. A **type** is the simplest one: a date column can't hold "tomorrow maybe". Constraints are the cheapest quality tool there is. They work for the API, for the import script and for the colleague with a console, on the worst day too.

But each does exactly what it says, and that is often a little less than you meant. This page goes through the common ones and shows the hole in each.

Interviewers ask: "The API validates the input, why repeat it in the database?", "How do you prevent a double booking?", "How do you store money?" And they like to add: "Can this constraint still be passed by bad data?"

## How it works under the hood

All output is from Postgres 18.

### Null: the hole in most rules

A check passes when its result is true **or null**. So this table accepts a voucher that gives nothing at all:

```sql
create table vouchers (
  code text primary key,
  percent_off int check (percent_off between 1 and 90),
  amount_off_cents int check (amount_off_cents > 0),
  currency text
);
insert into vouchers values ('SPRING', null, null, null);
-- INSERT 0 1
```

`null between 1 and 90` is neither true nor false, it is unknown, and unknown passes. Two habits close the hole. Write `not null` on every column unless you can say what null means there. And where one of several columns must be filled, say so (delete the useless voucher first, or the new rules are refused):

```sql
alter table vouchers
  add constraint one_kind check (
    num_nonnulls(percent_off, amount_off_cents) = 1
  ),
  add constraint amount_has_currency check (
    (amount_off_cents is null) = (currency is null)
  );
```

`num_nonnulls` counts the filled values. The second rule compares two questions that are never null: both empty or both filled. The same pattern ties a status to its date: `check ((status = 'cancelled') = (cancelled_at is not null))`, on a status that is `not null`.

> [!TIP]
> Name your constraints. `violates check constraint "one_kind"` tells you what happened at 3 am, and the API can turn that name into a message for the user. `vouchers_check1` can't.

### Unique, and what "the same" means

`unique` compares values as they are stored. Your idea of "the same" may be different:

| You mean | Write |
| --- | --- |
| Same email in any case | unique index on `(lower(email))` |
| Only one live row | unique index `... where deleted_at is null` |
| Null counts as a value | `unique nulls not distinct (a, b)` |
| Same name per customer | `unique (customer_id, name)` |

By default two nulls are not equal, so `unique (customer_id, label)` allows a hundred rows with an empty label. `nulls not distinct` (since version 15) allows one.

The repair for Ana's table is an index on an expression:

```text
create unique index customers_email_ci
  on customers (lower(email));
ERROR:  could not create unique index
        "customers_email_ci"
DETAIL:  Key (lower(email))=(ana@example.com)
         is duplicated.
```

It fails, since the damage is there already. First merge the accounts, then create the index, then look people up with `where lower(email) = lower(...)`. The index also makes that lookup quick. Keep the address as typed for sending mail, because only the comparison should ignore case.

### No two at the same time

"One tent can't be rented twice for the same days" is a rule about **overlap**. A unique constraint compares equal values, so it can't say that, and a check sees only its own row. An **exclusion constraint** can: "refuse a row if another one has the same item and an overlapping period".

```sql
create extension if not exists btree_gist;

alter table rental_lines
  add constraint no_double_rent
  exclude using gist (
    item_id with =,
    daterange(from_day, to_day, '[]') with &&
  )
  where (returned_on is null);
```

`&&` means "overlaps". `'[]'` says that both the first and the last day belong to the rental: a tent that comes back on the 12th can't leave on the 12th. The extension lets a plain number take part in this kind of index.

```text
ERROR:  conflicting key value violates exclusion
        constraint "no_double_rent"
```

The check happens inside the index, so two requests can't both win. The second one waits for the first, and fails when that commits. A `select` in the application before the insert can't promise that.

When both arrive in the same instant, each can end up waiting for the other. Postgres then stops one with `deadlock detected`. It happened in my test with four sessions that inserted at once, and still exactly one booking got in each time. So the code should treat that error as "try again", and the retry gets the clear answer.

Version 18 has a shorter form for the key itself: `primary key (bench, during without overlaps)`. Differences worth knowing:

| | `exclude using gist` | `without overlaps` |
| --- | --- | --- |
| Can be a primary key | no | yes |
| Can ignore some rows (`where`) | yes | no |
| Refuses an empty range | no | yes |
| Target of a temporal foreign key | no | yes |

An **empty range** contains no moment, so it overlaps nothing and slips through an exclusion constraint. If you store ranges with it, add `check (not isempty(during))`.

### Money

Two exact ways exist: `numeric` with decimals, or an integer of the smallest unit. A float is not one of them. Both exact ways have a trap.

**`numeric(12, 2)` rounds without a word, and it accepts "not a number".** With `check (price >= 0)` on the column:

```text
insert into t values (1.005), ('NaN');
INSERT 0 2

 price
-------
  1.01
   NaN
```

Postgres sorts `NaN` above every number, so `NaN >= 0` is true. One such row makes `sum(price)` `NaN` as well. An upper limit (`price < 1000000`) keeps it out, and typing errors too.

**An integer overflows.** `int` ends at 2,147,483,647, which is about 21 million euros in cents. That is enough for a jacket. But a product of two `int` values is also an `int`:

```text
select 12900 * 200000;
ERROR:  integer out of range
```

Use `bigint` for amounts, or cast before you multiply. And `price_cents` has a wrong name in Japan: the yen has no smaller unit, and the Kuwaiti dinar has three decimals. An amount is only complete with its currency:

```text
 currency | amount_minor | shown
----------+--------------+--------
 EUR      |        12900 | 129.00
 JPY      |        21900 |  21900
 KWD      |        43500 | 43.500
```

Dividing by 100 everywhere in the code is a bug that waits for the first new country. Keep the number of decimals in a `currencies` table, and never sum rows of different currencies.

### Time, text and fixed choices

The Python track explains `timestamptz` against `timestamp`. The short rule: a moment that happened is `timestamptz`; a calendar day is `date`. A birthday or a delivery day has no time zone, and storing it as a moment moves it for some users. The same instant, 22:30 UTC on 31 March, is already 1 April in Berlin.

For text, `text` is the normal choice. A length limit is a rule like any other, so put it in a check if the business has one. `varchar(50)` "to save space" saves nothing.

For a fixed list of values, there are three ways:

| | Good at | Weak at |
| --- | --- | --- |
| Text with a check | Easy to add **and** remove a value | A new value needs a migration |
| Enum type | Strict, compact | No `drop value`; a new value can't be used before commit |
| Table with foreign key | Labels, order, "active", changed by an admin | One more table to join |

A boolean is often a date in disguise. `is_paid` answers one question. `paid_at`, null until it happens, answers "when" for the same price.

### Generated columns

A **generated column** is computed from other columns of the same row.

| | `virtual` (default since 18) | `stored` |
| --- | --- | --- |
| Computed | when read | when written |
| Adding it to a big table | quick, no rewrite | rewrites the table |
| Index on it | not possible | possible |
| Bad input fails | **when read** | when written |

The last line surprises people. With `100 / a` as a virtual column and `a = 0`, the insert works. Later every `select` that includes the column fails with `division by zero`. Use `stored` when the expression can fail, or guard it with `nullif(a, 0)`.

The expression has to give the same result forever for the same row. `created_at::date` is refused for a `timestamptz`, since the day depends on the session's time zone. `(created_at at time zone 'UTC')::date` is accepted.

## In practice

### The same rules in SQLAlchemy

Constraints belong in the models, so that autogenerated migrations and tests know them. The forms from this page:

```python
class Customer(Base):
    __tablename__ = "customers"
    __table_args__ = (
        Index("customers_email_ci", text("lower(email)"), unique=True),
    )
    id: Mapped[int] = mapped_column(
        BigInteger, Identity(always=True), primary_key=True
    )
    email: Mapped[str] = mapped_column(Text)


class Voucher(Base):
    __tablename__ = "vouchers"
    __table_args__ = (
        CheckConstraint(
            "num_nonnulls(percent_off, amount_off_cents) = 1",
            name="one_kind",
        ),
    )
    code: Mapped[str] = mapped_column(Text, primary_key=True)
    percent_off: Mapped[int | None]
    amount_off_cents: Mapped[int | None]
```

`Computed("...")` gives a generated column. In SQLAlchemy 2.1 with Postgres 18 it is virtual, and `persisted=True` makes it stored. For `without overlaps` there is no helper in 2.1, so write that constraint as SQL in the migration.

### Reordering photos: when the check comes too early

A product has photos at positions 1, 2, 3, with `unique (product_id, position)`. Someone adds a new first photo, so all others move down:

```text
update photos set position = position + 1
where product_id = 1;
ERROR:  duplicate key value violates unique
        constraint "photo_pos"
DETAIL:  Key (product_id, "position")=(1, 2)
         already exists.
```

The end result would be valid. But Postgres checks each row as it changes, and after the first one there were two photos at position 2. A **deferrable** constraint checks at the end of the statement, or at commit if you ask for that:

```sql
alter table photos
  drop constraint photo_pos,
  add constraint photo_pos
    unique (product_id, position)
    deferrable initially immediate;
```

Now the update works. The price: `on conflict` can't use a deferrable constraint, and a foreign key can't point to one.

### A rule for a table that is already dirty

You want a new rule, and old rows break it. `not valid` applies it to new and changed rows only:

```sql
alter table products
  add constraint name_not_blank
  check (btrim(name) <> '') not valid;

select id, name
from products
where btrim(name) = '';

alter table products
  validate constraint name_not_blank;
```

Between the two steps you repair what the query finds. An old bad row stays as it is, but it can't be updated any more without being repaired, not even in another column. Tell support before you do it. The locks of these steps are the subject of the page on safe schema changes.

### Rules that no constraint can hold

A check sees one row. These rules need something else:

- **"Refunds must not exceed the payment."** It spans rows. Lock the payment row, add up its refunds, insert, all in one transaction. A trigger can do the same for every writer.
- **"At most eight children per course."** The same, or numbered places: `place_no` between 1 and 8, unique per course. Then a plain unique constraint does the counting.
- **"Not in the past."** Postgres accepts `check (day >= current_date)`, and that is a trap. The row is right today and breaks the rule tomorrow. Restoring a dump writes the rows again, and fails. Check it when the booking is made, in the application.

The second one shows a useful habit: before you write a trigger, ask whether another column would turn the rule into a unique one.

## Pitfalls and interview traps

> [!TRAP]
> **"There is a check, so the value is valid."** A check lets null through. `check (price_cents > 0)` on a nullable column accepts a product without a price. Say "check **and** not null" as one phrase.

> [!TRAP]
> **Looking before inserting.** "I select whether the room is free, then I insert." Two requests can both see it free. Say that the constraint decides, and that your code translates its error into "sorry, just taken".

> [!TRAP]
> **`numeric(12, 2)` as a safety net.** It rounds 1.005 to 1.01 without an error. If three decimals mean that something is wrong upstream, you'll never hear of it. Validate the scale at the edge, or store integers.

> [!TRAP]
> **A partial constraint with the wrong condition.** `exclude ... where (returned_on is null)` protects tents that are out. If "cancelled" is a status that nobody added to the condition, a cancelled booking blocks the tent for ever. List every state and decide for each whether it counts.

> [!SENIOR]
> Say which rules you would **not** put into the database. "A discount above 30% needs approval" changes every quarter and has exceptions. "A payment belongs to an order" doesn't. Rules that are true by nature go into constraints, policies that change go into code, and the team knows where to look.

## Interview questions

### Q1. The API validates all input. Why do you still want constraints in the database?

Because validation sees one request, and the database sees all of them.

Two sign-ups with the same email arrive five milliseconds apart. Both are valid on their own, and both find no existing account. Only a unique constraint can refuse the second.

And the API isn't the only writer. There are jobs, imports, a support tool, a migration script, and in two years a second service. Each of them would have to repeat the same checks correctly.

I use both for different reasons. The API gives good messages, field by field. The database guarantees the rules that must never be broken, and I map the constraint's name to a friendly answer, for example 409.

What I keep out of constraints are policies that change often, because each change would be a migration.

### Q2. Which of these inserts fail?

```sql
create table seats (
  show_id int not null,
  seat_no int check (seat_no > 0),
  unique (show_id, seat_no)
);
insert into seats values (1, 7);
insert into seats values (1, 7);
insert into seats values (1, null);
insert into seats values (1, null);
insert into seats values (1, 0);
```

The second and the fifth fail. The second repeats the pair (1, 7), and the fifth breaks the check.

Both rows with null go in. The check passes, because `null > 0` is unknown and a check only fails on false. The unique constraint passes, because two nulls don't count as equal by default.

So the table now holds two tickets with no seat. The repair is `not null` on `seat_no`. If a ticket without a seat is a real case, such as standing places, I'd model it openly with a column for the kind of ticket, and a check that a seat number exists for exactly one of the kinds.

If at most one null should be allowed, `unique nulls not distinct` does that from Postgres 15 on.

### Q3. How do you prevent two bookings of the same room from overlapping?

With an exclusion constraint in the database. It says: no two rows may have the same room and overlapping periods. In Postgres that is `exclude using gist (room_id with =, during with &&)`, where `during` is a range type. Since version 18 a key can say it as `(room_id, during without overlaps)`.

A check in the application isn't enough, because two requests can both see a free room. With the constraint, the second insert waits for the first transaction and fails when that commits, and I answer "just taken". Inserts in the same instant can also end in a deadlock error for one of them, so I retry on that.

Details I'd raise: ranges that include the start and exclude the end, so that one booking can begin when another ends. Cancelled bookings must not block, so the constraint needs a condition. And an empty range overlaps nothing, so I add a check against it.

In a database without this feature, I'd store one row per room and slot with a unique constraint, or lock the room's row before checking.

### Q4. How do you store money?

As an exact type together with a currency. Either `bigint` in the smallest unit, or `numeric` with a fixed number of decimals. Never as a float, since 0.1 has no exact binary form and sums drift.

I tend to use integers in the smallest unit, because payment providers do, and nothing can be rounded silently. The trap is the assumption of two decimals: the yen has none, the Kuwaiti dinar has three. So the number of decimals comes from a currency table and isn't a constant 100 in the code.

With `numeric(12, 2)` I'd remember that Postgres rounds extra decimals without an error.

Two more rules. Never add up different currencies. And when an amount is split, for example 10 euros in three parts, decide who gets the remaining cent and check that the parts add up to the whole.

### Q5. Should a status be an enum type, text with a check, or a lookup table?

I ask who changes the list, and how often.

If the values are part of the code, such as `new`, `paid`, `shipped`, I use text with a check. Adding or removing a value replaces the constraint, which is a small migration.

A Postgres enum is strict and takes four bytes. A new value is easy to add, but it can't be used in the same transaction, which surprises people in migrations. A value can't be dropped: you create a new type and convert the column.

If the values have labels, a sort order or an "active" flag, or if an admin adds them, they are data. Then a table with a foreign key is right.

Whichever I choose, the mobile app needs a plan for a value it doesn't know, because old versions stay installed after the server has learned a new status.

### Q6. What is a generated column, and what is the difference between virtual and stored?

It's a column that the database computes from other columns of the same row. Nobody can write to it, so it can't disagree with its source. Typical uses are a line total, a lowercase email, or a field taken out of JSON.

A virtual one is computed when it's read. Since Postgres 18 that is the default. Adding it is quick even on a large table, but it can't be indexed, and an expression that fails breaks the read and not the write.

A stored one is computed when the row is written. It takes space, it can be indexed, and adding it rewrites the whole table under a strict lock.

If I only want to search by a computed value, I often need neither. An index on the expression, for example on `lower(email)`, does it. I'd use the column when several queries repeat the expression, so that it's defined once.

### Q7. A product owner wants "at most eight people per course". How do you enforce it when two people book the last place at the same moment?

Counting first and then inserting doesn't work: both transactions count seven and both insert.

One repair is to lock the course row at the start, with `select ... for update`, then count, then insert. All bookings for one course now wait in line, which is fine for a course and wouldn't be for a concert.

Another is to make the rule a unique one: each booking gets a place number from 1 to 8, with a check on the range and `unique (course_id, place_no)`. Two people can't take place 8. The booking code tries the lowest free number and retries when it loses.

A counter on the course with `check (booked <= places)` works too: `set booked = booked + 1` fails for the ninth. Then every cancellation has to subtract one.

I'd pick by load and by who else writes. The unique version protects against every writer.

### Q8. What is wrong with this constraint?

```sql
alter table appointments
  add constraint only_future
  check (starts_at > now());
```

The rule depends on the moment when you look. An appointment for tomorrow is valid today, and next week the same row breaks the rule although nobody touched it.

Postgres accepts it and checks it only when a row is written. So three things happen later. Setting the status of a past appointment to "done" fails, because the update checks the row again. Restoring a dump fails, because the rows are inserted again. And adding the constraint to an existing table fails on the first old appointment.

A check should depend only on the columns of its row. "Not in the past" is a rule about the act of booking, so I'd check it in the application, or in a trigger that runs only on insert. What can be a check is a comparison inside the row: `ends_at > starts_at`.

### Q9. How do you make emails unique without case, and what else do you think about?

A unique index on `lower(email)`, and every lookup uses `lower()` too. The original spelling stays in the column for display and sending.

The index will fail if duplicates exist already, so I'd first find them with `group by lower(email) having count(*) > 1`. Merging accounts is the real work: orders, addresses and payment methods must move to the account that stays, and the person should know.

Alternatives are a case-insensitive collation or the `citext` type. They work without `lower()` in each query, but people forget that the column behaves differently.

I'd also trim spaces before saving. I wouldn't remove dots or `+shop` from addresses, because the meaning of these depends on the mail provider. And the app's field should switch off automatic capital letters, since that is where many of these duplicates begin.

### Q10. You add a constraint to a table with 200 million rows, and you suspect that some old rows break it. How do you go about it?

In two steps. First I add it as `not valid`. That needs a strict lock only for a moment, and from then on every new or changed row is checked. The number of bad rows stops growing.

Then I look for the old ones with a query on the opposite of the rule, on a replica if there is one. I'd group them by month and source, because the cause is more interesting than the rows: if they all come from one import, that import is the bug.

After the repair, `validate constraint` reads the table while reads and writes go on.

One side effect to announce: an old row that breaks the rule can't be updated any more in between, not even in another column. If support works with such rows daily, I repair those first.

And I set a short lock timeout for the first step, so that it doesn't wait behind a long query and block everybody else.

### Q11. Your team argues: "Constraints slow down writes and make deployments harder. Let's keep all rules in the services." What is your position?

I'd agree that they have a price, and be specific about it. A check costs almost nothing. A unique constraint is one more index to maintain. A foreign key looks up the parent for each new row. On a normal application that isn't what makes writes slow, and I'd rather measure than argue.

The gain is that a whole class of incidents can't happen: orphans, duplicates, double bookings. Cleaning those up costs days, and the customers have seen them.

There are places where I'd go without. A table that takes a very fast stream of events, staging tables of a pipeline, or links between databases of different services, where no foreign key is possible. There I'd have a scheduled check that counts violations.

So my line is: rules by nature in the database, policies in code, and for every rule left out, a query that finds violations and someone who gets its result.

## Problem solving

### Problem 1: Price lists that don't overlap

Tarn sells in several currencies and wants to plan prices ahead: "from 1 June the tent costs 259". For one variant and one currency, only one price may be valid at a time. Amounts must be positive and complete. Write the table.

#### Solution

```sql
create table variant_prices (
  variant_id bigint not null
    references product_variants (id),
  currency text not null references currencies (code),
  amount_minor bigint not null
    check (amount_minor > 0),
  valid daterange not null,
  constraint one_price_at_a_time primary key
    (variant_id, currency, valid without overlaps),
  constraint price_has_a_start check (
    not lower_inf(valid)
  )
);
```

The key needs the extension `btree_gist` and does three jobs: it identifies the row, it refuses a second price for the same day, and it refuses an empty range. `daterange` fits, because prices change at midnight. Whose midnight is a question for the product owner, and it should be written down.

What it doesn't prevent is a **gap**: a variant with a price until 31 May and the next one from 3 June. No constraint in this table can see that. A daily query for "active variants without a price today, or in the next seven days" can.

On Postgres before 18, the same rule is an `exclude using gist` constraint with an own id as the primary key, plus a check against empty ranges.

### Problem 2: One default address

A customer has many addresses, and exactly one should be the default for deliveries. A colleague proposes `is_default boolean` with a check in the code. Two taps on "make default" led to two defaults. Repair it, and say which half of "exactly one" the database can guarantee.

#### Solution

"At most one" is a partial unique index:

```sql
create unique index one_default_address
  on addresses (customer_id)
  where is_default;
```

Changing the default then needs an order: first clear the old one, then set the new one, in one transaction. A single update that swaps both can fail, depending on which row is written first.

"At least one" is harder, since no index can demand that a row exists. Often it isn't even true: a new customer has no address. So the app must be able to handle "none".

The other design is `default_address_id` on the customer. It can hold one value only, so two defaults are impossible, and the change is one update. Make the foreign key cover both columns, `(id, default_address_id)` pointing to `addresses (customer_id, id)`, which needs a unique constraint there. Otherwise a customer could get somebody else's address as the default.

## Recap

- Constraints hold for every writer and in every race. Validation in the API gives the nice messages.
- A check passes on null. Say "check and not null".
- Decide what "the same" means: `lower()`, a condition, or `nulls not distinct`.
- Overlaps need an exclusion constraint or, since 18, `without overlaps`. Think of cancelled rows and empty ranges.
- Money: exact type plus currency, with the number of decimals from a table.
- A date instead of a boolean, a `date` for calendar days, `timestamptz` for moments.
- Virtual columns fail when read, stored ones when written. Only stored ones can be indexed.
- `not valid`, repair, `validate` brings a rule to a dirty table.
- Never tie a check to `now()`. Turn counting rules into unique ones where you can.
