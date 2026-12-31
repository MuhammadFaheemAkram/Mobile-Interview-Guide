---
title: Normalisation and When to Break It
summary: "Why one fact belongs in one place, how to split a wide table without losing rows, and how to store something twice on purpose and keep the copies equal."
level: core
tags: [sql, postgres, data-modelling, normalisation, denormalisation, triggers]
checked: 2026-12-30
---

## Overview

A customer sent back one of four pairs of socks. The refund went out, and support corrected the quantity in the admin tool. A week later somebody in finance asks what order 107 cost, and gets three answers from one database:

```text
 order_total | items | paid_net
-------------+-------+----------
        5600 |  4200 |     4200
```

The first number is `orders.total_cents`, written when the order was placed. The second is the sum of the order's lines today. The third is what was paid, minus the refund.

The tool changed the quantity and forgot the total. So the order screen says 56 euros, the invoice says 42, and no query can tell which one is right. That is what "the same fact in two places" means in practice.

**Normalisation** is the habit of storing each fact once, so that a change happens in one row. **Denormalisation** is storing it again on purpose, to make a read cheaper, with a plan to keep the copy equal.

Interviewers rarely want the textbook definitions. They show you a wide table and ask what will go wrong. Then they ask for the opposite: "This page is slow because of five joins. What do you do?" The strong answer measures first, and says who will keep the copy right.

The Python track covers the three normal forms in a few lines. This page shows the damage row by row, and what the copy costs under load.

## How it works under the hood

### One wide table and its three problems

Suppose Tarn had started with a single table, as many shops do, because the first import was a spreadsheet. Postgres 18, `order_sheet`, cut to a few rows and columns:

```text
 order_id | product      | category | qty
----------+--------------+----------+-----
      102 | Tent for two | camping  |   1
      105 | Head torch   | camping  |   2
      105 | Tent for two | camping  |   1
      107 | Wool socks   | clothing |   4
```

The category of the tent is stored in every order that has a tent. Three things go wrong, and they have names:

- **Update anomaly.** Somebody corrects the category in order 105 only. Now the tent is in two categories, and both rows look fine.
- **Insert anomaly.** A new product can't be stored until somebody buys it. There is no row for it to live in.
- **Delete anomaly.** Delete the only order that had the map of the Alps, and the shop forgets that it ever sold maps.

A query finds the first one. "For each product, how many different categories do we claim?"

```sql
select
  product,
  count(distinct category) as categories,
  min(category),
  max(category)
from order_sheet
group by product
having count(distinct category) > 1;
```

```text
   product    | categories |   min   |   max
--------------+------------+---------+---------
 Tent for two |          2 | camping | shelter
```

`count(distinct ...)` skips nulls, so a product that is null in one row and "camping" in another isn't reported. Check for that separately.

### Ask what decides what

Behind all the normal forms is one idea, the **functional dependency**: "if I know X, I know Y". Know the product, and you know its category. Know the order, and you know the customer. Know the order alone, and you don't know the quantity: for that you need order **and** product.

Write these sentences for the wide table, and the split follows:

| If you know | you also know | So it belongs in |
| --- | --- | --- |
| order | customer, date, status | `orders` |
| customer | email, country | `customers` |
| product | name, category | `products` |
| order and product | quantity, price paid | `order_items` |

The left side of each line becomes the key of a table. The right side becomes its columns. A table is well normalised when every column depends on the key, on the whole key, and on nothing else.

You can test a dependency in old data with the query above. If it returns no rows, the rule holds **so far**. Whether it's a real rule is a question for the business: "can one product be in two categories?"

### The normal forms, by the damage they prevent

| Form | Broken when | Seen as |
| --- | --- | --- |
| First | one cell holds a list | `'2,5,6'` in `product_ids` |
| Second | a column depends on half of the key | product name in `order_items` |
| Third | a column depends on another normal column | `country_name` next to `country` |
| Fourth | two independent lists share one table | sizes and care labels in every combination |

Between third and fourth there is **Boyce-Codd normal form**: whatever decides something else must itself be a key. In daily work, "third normal form" and this one mean the same goal.

Nobody normalises by walking through the numbers. You ask "what decides this column?" for every column, and the forms come out by themselves.

### What looks like a copy and isn't

`order_items.unit_price_cents` and `products.price_cents` often hold the same number. They are two facts. One is today's price, the other is what this customer agreed to pay. When today's price changes, the second one must not.

The same is true for the delivery address on an order, the VAT rate on an invoice, and the exam result next to the pass mark of that year. A quick test: **if the source changes, should the other place change too?** Yes means it's a copy, and it can go wrong. No means it's history, and you must store it.

Leaving out such a snapshot is as wrong as storing a needless copy. It passes every review as "nicely normalised", until the first price change rewrites last year's revenue.

### Before you break it: measure

"Joins are slow" is folklore. A join over indexed keys for one screen touches few pages. I built 300,000 orders with three lines each, and asked for the orders of one customer (15 of them) with their totals. The machine is a small container, so compare the page visits (`Buffers` in the plan), not the time:

| Page visits for | Total computed from lines | Total stored |
| --- | --- | --- |
| Orders of one customer | 111 | 18 |
| The 20 largest orders of all | 906,243 | 23 |

For the first screen both answers are ready in a few milliseconds, and a stored total would buy nothing that a user can feel. For the second, the database has to add up every order in the shop before it can sort. Its plan walked through an index and visited the same pages again and again. The whole table of lines has only 5,733 pages, but even the leanest plan must read all of them. An index on the lines doesn't change that, because the number you sort by isn't stored anywhere.

So the real reasons to store something twice are:

1. You **sort or filter** by a computed value.
2. You read an aggregate over many rows, very often, and it may be slightly old.
3. The source is in another system, or it won't exist later.

A missing index or a query per row is not on the list. Repair those first.

### Four ways to store it twice

| Way | Who keeps it equal | Weak spot |
| --- | --- | --- |
| Generated column | The database, always | Only from columns of the same row |
| Materialised view | A refresh job | As old as the last refresh |
| Trigger | The database, on each write | Easy to get wrong, slows writes |
| Application code | Everyone who writes | The next script that doesn't know |

They are ordered by how much can go wrong. Take the first that does the job.

An event that updates a copy in another service, such as a search index, belongs in the last row too: it's a copy with a delay, and it needs a repair job.

## In practice

### Same row: let the database compute

```sql
alter table order_items
  add column line_cents int
  generated always as (quantity * unit_price_cents) virtual;
```

A **generated column** can't disagree with its source. Nobody can even try:

```text
update order_items set line_cents = 1 where ...;
ERROR:  column "line_cents" can only be updated
        to DEFAULT
DETAIL:  Column "line_cents" is a generated column.
```

Since version 18, `virtual` is the default: the value is computed when it's read. The constraints page compares it with `stored`.

### Many rows: a materialised view

A **materialised view** stores the result of a query like a table, until you refresh it.

```sql
create materialized view sales_by_day as
select
  (o.placed_at at time zone 'UTC')::date as day,
  sum(i.quantity * i.unit_price_cents) as cents
from orders o
join order_items i on i.order_id = o.id
where o.status <> 'cancelled'
group by 1;

create unique index on sales_by_day (day);
refresh materialized view concurrently sales_by_day;
```

```text
    day     | cents
------------+-------
 2026-03-02 | 40800
 2026-03-05 |  5700
 2026-03-18 |  8400
...
```

A plain refresh blocks readers while it runs. With `concurrently` they keep reading the old rows, and for that Postgres needs a unique index, so that it can match old and new. Without one you get `cannot refresh materialized view ... concurrently`.

Each refresh runs the whole query again. That is fine for a dashboard every ten minutes. When it takes longer than the gap between two runs, change to a table that is updated per day.

### The stored total, and a trigger that loses money

Back to `total_cents` on the order. This trigger function looks careful: it doesn't trust the old total and adds up the lines again.

```sql
update orders
set total_cents = (
  select sum(quantity * unit_price_cents)
  from order_items
  where order_id = new.order_id
)
where id = new.order_id;
```

Two sessions add a line to the same order at the same moment, one for 15 euros and one for 35. Both commit without an error:

```text
 total_cents | sum of lines
-------------+--------------
        3500 |         5000
```

```mermaid
sequenceDiagram
  participant A as A
  participant O as Order
  participant B as B
  A->>O: writes 15
  B->>O: sums, waits
  A->>O: commit
  O-->>B: lock free
  B->>O: writes 35
```

Session B waited for A's lock on the order row. But its statement had started before that, and in the default isolation level a statement sees the data as of **its start**. After the wait it wrote a sum that didn't include A's line.

Two versions gave 5,000 in the same test. The first adds the difference and doesn't look at the lines:

```sql
update orders
set total_cents = total_cents
  + new.quantity * new.unit_price_cents
where id = new.order_id;
```

It needs `total_cents` to be `not null default 0`, because null plus a number stays null.

The second takes the lock first, in a statement of its own, and adds up after that:

```sql
perform 1 from orders
where id = new.order_id
for no key update;
-- now run the update with the sum
```

The lock mode matters. Each session already holds a light lock on the order, from the foreign key check of its new line. A plain `for update` conflicts with that, so two sessions could wait for each other, which is a deadlock. `for no key update` doesn't conflict with it.

The first version also needs code for updates and deletes of lines: subtract the old value, add the new one. Forgetting the delete is the classic bug, and it takes us back to order 107.

### A check that runs every night

Whichever way you choose, compare the copy with its source on a schedule:

```sql
select
  o.id,
  o.total_cents,
  coalesce(sum(i.quantity * i.unit_price_cents), 0)
    as items_cents
from orders o
left join order_items i on i.order_id = o.id
group by o.id, o.total_cents
having o.total_cents is distinct from
  coalesce(sum(i.quantity * i.unit_price_cents), 0);
```

```text
 id  | total_cents | items_cents
-----+-------------+-------------
 107 |        5600 |        4200
```

`is distinct from` also reports an order whose total is null, which `<>` would skip. Zero rows is the normal result. Any row is a bug in a writer that you have just found within a day, not at the end of the year.

### What each shortcut costs two years later

| Shortcut in week one | Two years later |
| --- | --- |
| List of ids in a text column | No foreign keys; "orders with product 5" reads everything and also finds 15 |
| Customer name copied into six tables | A name change is a project, and a privacy deletion misses one |
| Current price read from `products` in old orders | Last year's revenue changes with every price list |
| Total kept by the app | Three services write lines, one forgets the total |
| Counter on one hot row | Every write to it waits in line |

## Pitfalls and interview traps

> [!TRAP]
> **Removing the price from the order lines "because it is redundant".** It looks like a copy of the product's price and is a different fact: what was agreed that day. Ask whether it should follow when the source changes. If it shouldn't, it stays.

> [!TRAP]
> **Denormalising to repair a missing index.** One customer's orders with totals is a small read once the foreign keys are indexed. Show the plan and the number of pages before you add a second copy. Interviewers ask "how do you know that the join is the problem?"

> [!TRAP]
> **"I'll use a trigger" as the end of the answer.** A trigger that recounts under the default isolation level can miss the row of a parallel transaction. Say how it behaves with two writers, and what happens on update and delete of a line.

> [!TRAP]
> **A CHECK constraint for a rule across tables.** `check (total_cents = (select sum(...)))` fails with `cannot use subquery in check constraint`. Hiding the query in a function gets past the parser, and then the rule isn't checked when the other table changes.

> [!SENIOR]
> Name the owner. "The lines are the truth. The total is a copy, written in the same transaction, compared every night, and if they differ the lines win." An answer without a winner leaves the next incident to guess.

## Interview questions

### Q1. Explain normalisation to a colleague who has never heard of it.

Each fact is stored once, and everything else points to it.

Suppose every order row contains the product's category as text. When the category changes, thousands of rows must change. One is missed, and the database now has two answers with nothing to say which is right. If the category is in the product's row, the change is one update.

There are two more effects. With one wide table I can't store a new product until somebody orders it, and when I delete the last order of a product, I lose the product as well.

My working question for each column is: "what do I need to know to know this value?" If the answer isn't exactly the key of the table, the column belongs somewhere else. The numbered normal forms describe the ways in which that can be broken.

### Q2. What are first, second and third normal form, each with an example of the damage?

First: one value per cell. A text column with `'2,5,6'` as product ids can't have a foreign key, and a search for 5 also finds 15.

Second: with a key of several columns, every other column needs the whole key. In `order_items` with the key order and product, the product name depends on the product alone. So the name is repeated in every order, and a correction misses some.

Third: a column must not depend on another column that isn't a key. If a customer row has a country code and a country name, somebody will change one of them.

The short version is "the key, the whole key, and nothing but the key". In practice I ask what decides each column, and I arrive there without counting forms.

### Q3. Is storing the unit price in the order line a violation of normalisation?

No. It only looks like a duplicate because the numbers are usually equal on the first day.

The product's price is a fact about the product today. The line's price is a fact about an agreement on a date. My test is: if the product's price changes tomorrow, should the line change? It must not, so the line isn't a copy.

If I removed it and joined to the current price, last year's invoices and revenue would change with every new price list.

The same goes for the delivery address, the tax rate and the exchange rate on a paid order. A history table of prices, joined by date, could also give the price, but it breaks as soon as there is a voucher or a manual discount. The amount that was really charged belongs on the line.

### Q4. When would you denormalise a table?

When I've measured a read that matters, and an index or a better query doesn't solve it. Three cases come up again and again.

Sorting or filtering by a computed value: "the largest orders" needs the total of every order before it can sort, so a stored, indexed total changes the work from the whole table to a few pages.

Aggregates that are read all the time and may be some minutes old, such as sales per day. There I'd take a materialised view or a summary table.

And data from another system that I can't query on each request.

Then I decide who writes the copy, how old it may be, and how I'd notice that it's wrong. For a stored total: same transaction, and a nightly comparison with the lines. If the team can't name an owner for the copy, I'd rather live with the slower query.

### Q5. A pull request adds comment_count to posts. What do you ask in the review?

First, whether we need it. With an index on `post_id`, counting the comments of the twenty posts on a screen is cheap. If the feed sorts by the number of comments, a stored value makes sense.

Then, how it's changed. `set comment_count = comment_count + 1` in the same transaction as the insert is right. Reading the count into the application and writing it back loses updates when two people comment together.

I'd look for the other paths: deleting a comment, hiding it as spam, deleting a user with their comments, the import script. Each of them must change the count.

One very popular post makes that row hot: every comment waits for the same row lock. If that is likely, I'd collect counts in small batches.

Finally, a job that recounts and reports the difference, and the backfill for old posts.

### Q6. What is wrong with this table?

```sql
create table bookings (
  id bigint primary key,
  guest_name text,
  guest_email text,
  room_no int,
  room_type text,
  room_price_cents int,
  hotel_name text,
  hotel_city text,
  night date
);
```

It holds four things: guests, rooms, hotels and bookings. The room type depends on the hotel and the room number, not on the booking. The city depends on the hotel. If a hotel changes its name, we have to change every booking ever made.

There is no key against the real mistake: two bookings of the same room and the same night. An id alone doesn't stop that.

I'd split it into `hotels`, `rooms` with a unique `(hotel_id, room_no)`, `guests`, and `bookings` with foreign keys. A stay of several nights should have a start and an end rather than one row per night, and overlaps for one room must be refused by a constraint.

`room_price_cents` is the one I'd keep in the booking. It's the price that was agreed, and next season's price must not change it.

### Q7. Materialised view, summary table or trigger: how do you choose?

By how fresh the number must be, and how large the source is.

A materialised view is the least work: one query, one refresh. It recomputes everything each time, so it suits a source that can be read in seconds, and a number that may be ten minutes old. In Postgres I'd refresh `concurrently`, which needs a unique index, so readers aren't blocked.

A summary table that a job fills per day scales further. The job rebuilds only the last days, and late corrections are a decision: how far back do we look?

A trigger or an update in the same transaction gives a number that is always current. It makes each write slower, and it can make many writers wait for one row. I'd use it when the user must see the change at once, such as the total of an order.

In all three I'd keep the source and be able to rebuild from it.

### Q8. A trigger recalculates an order's total from its lines after every insert. Under load, some totals are too low. How can that happen?

Two transactions insert a line for the same order at the same time. Each one's trigger runs an update of the order with the sum of the lines. The second update waits for the first transaction, because both write the same order row.

Under read committed, the statement sees committed data as of the moment it started, which was before the wait. So its sum doesn't contain the first transaction's line. It then overwrites the correct total. There is no error.

Two repairs: change the total by the difference, `total = total + new amount`, since the update takes the current value of the row after the wait. Or lock the order row first in a separate statement, and sum up afterwards with a new snapshot.

I'd prove it with a test that has two connections, one of them holding its transaction open. A test with one connection will always pass.

### Q9. A team says: normalisation is outdated, storage is cheap, we just store documents. What do you answer?

Storage was never the main reason. The reason is that a fact which lives in one place can't contradict itself.

I agree with them for data that is written once and read as a whole: an order confirmation, a webhook body, a report. A document is a good form for that, and nothing needs to be updated in many places.

For facts that change and are shared, copies cost work. If the product name is inside every cart document, a rename means finding and rewriting all of them, and between the first and the last write the data disagrees. That job exists in a document database too. It just isn't called normalisation.

So I'd go through their entities and ask which ones change after they're written, and who else needs them. Usually the result is a mix: tables for the shared things, and a JSON column for the parts that are read as a whole.

### Q10. In an analytics warehouse, wide tables with repeated values are normal. Does that contradict what you do in the application's database?

No, because the two have different writers and different questions.

In the application, many small transactions change single facts. One place per fact makes these changes small and safe.

In the warehouse, one controlled job writes, and people read millions of rows at a time. The customer's country repeated in every sales row saves a join on each query, and columnar storage compresses repeated values very well. Nobody edits it by hand: when something was wrong, the job rebuilds the table from the source.

So the rule isn't dropped. The source stays normalised, and the wide table is a copy with an owner and a way to rebuild it. I'd get worried if people started to correct numbers in the wide table directly, because then it would be a source itself.

### Q11. Finance reports that order totals and order lines differ for 1,900 orders of the last year. Walk me through what you do.

First I'd stop guessing which is right. I'd take ten of the orders and compare both numbers with a third source, the payments and refunds. That tells me which side to trust, and there may be two different causes.

Then I'd look for a pattern: by month, by version, by the tool that wrote last. If it began in one week, the release of that week is the lead. If all affected orders have a refund, support's tool changes lines without changing the total.

I'd fix the writer before the data. Otherwise the list grows again.

The correction needs care, since some of these numbers are in closed accounts. I'd save the old values, agree with finance on whether old periods may change, and correct the rest with a script that was reviewed and can be repeated.

Last, the comparison becomes a scheduled check with an alert, and we decide in writing which of the two is the truth.

## Problem solving

### Problem 1: The gym's spreadsheet

A gym gives you this table and asks for a database. A member can have one contract at a time, a trainer teaches several classes, and prices change each January.

```text
 member | plan | plan_price | class  | trainer | room
--------+------+------------+--------+---------+------
 Ida    | Plus | 3900       | Yoga   | Sam     | 2
 Ida    | Plus | 3900       | Boxing | Kim     | 1
 Leo    | Mini | 1900       | Yoga   | Sam     | 2
```

Find the dependencies, name the tables, and say which column must be stored in a second place on purpose.

#### Solution

What decides what:

- The plan decides today's plan price.
- The class decides trainer and room, if a class always has the same ones. Ask.
- The member decides the current contract, and the contract decides the plan.
- Member and class together decide only that this member takes part.

So: `members`, `plans (id, name, price_cents)`, `contracts (id, member_id, plan_id, price_cents, starts_on, ends_on)`, `trainers`, `classes (id, name, trainer_id, room_no)`, and `class_members (class_id, member_id)` with the pair as the key.

The price goes into the contract as well. In January, the plan's price changes for new members. Whether Ida pays more is written in her contract, and that is a different fact.

"One contract at a time" is a rule that must be protected, not hoped for. A partial unique index does it for open contracts:

```sql
create unique index one_open_contract
  on contracts (member_id)
  where ends_on is null;
```

It doesn't stop a contract with an end date from overlapping the next one. If the gym sells contracts in advance, use a constraint on the period, as on the page about constraints.

### Problem 2: The slow ranking

An app shows "top 50 sellers this month", computed from 40 million sale rows on each request. It takes six seconds. Sellers say that a delay of up to five minutes is fine, but their own total must include the sale they just made. Design it.

#### Solution

Two requirements, so two paths.

The ranking may be old: keep a table `seller_month (month, seller_id, cents)` with one row per seller and month, and an index on `(month, cents desc)`. A job runs every few minutes and rebuilds the current month's rows from the sales. The request reads 50 rows from the index.

The seller's own total must be current: compute it on request from `sales` with an index on `(seller_id, sold_at)`. One seller's month is a small part of the table, so this is cheap, as long as no seller has a very large share of the rows. Look up the biggest one before you promise that.

Then the two numbers can disagree on one screen: "you: 1,250", and in the list "1,190". Decide that with the product owner now. Showing "updated at 14:05" next to the list is often enough.

Late changes also matter: a refund for last month changes last month's rows. The job should rebuild the previous month too, for as long as refunds are allowed.

## Recap

- One fact, one place. Otherwise the database gives two answers, and none of them is marked as wrong.
- Ask of each column: what do I need to know to know this? The answer is the key of its table.
- Update, insert and delete anomalies are the three kinds of damage in a wide table.
- If the value must stay when the source changes, it isn't a copy. Store it.
- Measure before you store twice. Sorting and filtering by a computed value is the strongest reason.
- Generated column, then materialised view, then trigger or code: take the first that does the job.
- A recounting trigger can miss a parallel writer. Add the difference, or lock first and count after.
- Every copy needs an owner, a tolerated age, and a nightly check that says which side wins.
