---
title: Top N, Duplicates and Latest Row
summary: "Three questions with one answer: number the rows inside each group. How to write it, how to choose the tie-breaker, how to delete duplicates safely, and which plan stays fast."
level: core
tags: [sql, postgres, window-functions, distinct-on, lateral, deduplication]
checked: 2026-12-30
---

## Overview

The bookkeeper is looking for a gift card payment of 199.00 euros. The report shows it, on order 105. The gift card provider has never heard of it.

```sql
select
  order_id,
  max(paid_at) as last_paid,
  max(method) as method,
  max(amount_cents) as cents
from payments
group by order_id;
```

The line for order 105:

```text
 order_id |       last_paid        |  method   | cents
----------+------------------------+-----------+-------
      105 | 2026-03-31 22:32:00+00 | gift card | 19900
```

Somebody wanted "the latest payment of each order". But every `max` looks for its own largest value. Order 105 was paid in two parts: 100.00 by gift card and 199.00 by card. The time and the amount came from the second payment. The method came from the first, because `gift card` sorts after `card`. The report shows a payment that never happened.

The question behind it is one of the most common in SQL interviews and in real code: **pick whole rows from each group**. It has three faces:

- **Latest row:** the newest payment of each order, the current status of each parcel.
- **Top N:** the three best-selling products of each category.
- **Duplicates:** keep one row of each group, remove the rest.

All three are "number the rows in each group, keep some". An interviewer then asks what happens with ties, what happens with nulls, and what the plan looks like on a large table.

## The three patterns

### Number, then filter

Here are the payments of two orders. The arrow marks the row we want for each:

```text
 order_id |  method   | cents | paid_at | rn
----------+-----------+-------+---------+----
      105 | card      | 19900 | 22:32   |  1  <-
      105 | gift card | 10000 | 22:31   |  2
      107 | paypal    |  5600 | 13:12   |  1  <-
```

`row_number()` starts again at 1 for each order, newest first:

```sql
with ranked as (
  select
    p.*,
    row_number() over (
      partition by order_id
      order by paid_at desc, id desc
    ) as rn
  from payments p
)
select order_id, method, amount_cents, paid_at
from ranked
where rn = 1;
```

Three decisions are in this query, and you should say them aloud:

1. `partition by`: one result row for each what?
2. `order by`: what makes a row "first"?
3. The last sort column: which row wins if two are equal? Without a unique column, the database may pick a different one tomorrow.

For the top 2 products of each category, change the partition and the number. The groups are calculated first, then ranked:

```sql
with sold as (
  select p.id, p.category, p.name, sum(i.quantity) as units
  from products p
  join order_items i on i.product_id = p.id
  group by p.id
),
ranked as (
  select
    *,
    row_number() over (
      partition by category
      order by units desc, id
    ) as rn
  from sold
)
select category, name, units, rn
from ranked
where rn <= 2
order by category, rn;
```

```text
 category |      name       | units | rn
----------+-----------------+-------+----
 camping  | Head torch      |     4 |  1
 camping  | Tent for two    |     3 |  2
 clothing | Wool socks      |     9 |  1
 clothing | Rain jacket     |     3 |  2
 null     | Map of the Alps |     2 |  1
```

Products without a category form their own group: `partition by` puts nulls together, as `group by` does.

### Ties: ask before you choose

Suppose two products both sold 3 units, and the question is "top 2".

| Wish | Use |
| --- | --- |
| Exactly 2 rows, a fixed rule breaks the tie | `row_number`, unique order |
| 2 rows, plus everybody tied with the last one | `rank() <= 2` |
| All products with one of the 2 highest **values** | `dense_rank() <= 2` |

With `rank` or `dense_rank`, the result can have more rows than N. An app screen with three fixed places needs `row_number`. A prize list needs `rank`.

Without groups, Postgres has a short form: `order by price desc fetch first 4 rows with ties`. On Tarn's order lines it returns 6 rows, because three lines share the fourth price.

### DISTINCT ON: the Postgres shortcut

For exactly one row per group, Postgres has its own syntax:

```sql
select distinct on (order_id)
  order_id, method, amount_cents, paid_at
from payments
order by order_id, paid_at desc, id desc;
```

It means: sort like this, then keep the first row for each `order_id`. The `order by` must begin with the same columns, or you get `SELECT DISTINCT ON expressions must match initial ORDER BY expressions`.

It is short and clear, but it isn't standard SQL. It can't do "top 3", and the final result can only be sorted differently in an outer query. DuckDB and ClickHouse know it. Snowflake, BigQuery and Databricks don't. They have `qualify row_number() over (...) = 1`, and `max_by(method, paid_at)`: "the method in the row with the largest time".

### LATERAL: ask once per group

The third way turns the question round. Start from the list of groups, and for each one run a small query with a `limit`:

```sql
select c.id as cust, o.id as order_id, o.status, o.day
from customers c
left join lateral (
  select id, status, placed_at::date as day, placed_at
  from orders
  where customer_id = c.id
  order by placed_at desc, id desc
  limit 2
) o on true
where c.id in (1, 4, 7)
order by c.id, o.placed_at desc;
```

```text
 cust | order_id | status  |    day
------+----------+---------+------------
    1 |      109 | paid    | 2026-04-28
    1 |      104 | shipped | 2026-03-18
    4 |      105 | paid    | 2026-03-31
    7 |     null | null    | null
```

`lateral` allows the inner query to use `c.id` from the left side. Think of a loop over customers. With `left join lateral ... on true`, a customer without orders stays in the result. The two patterns before can't show customer 7, because they only look at `orders`.

### What the plans do

A test table: 1,000,000 orders of 20,000 customers, about 50 each, in a small container. The question: the latest order of each customer. The index is `(customer_id, placed_at desc, id desc)`. Times are relative to the first line; a page is 8 kB.

| Query | Index | Pages touched | Time |
| --- | --- | --- | --- |
| `row_number` | no | 7,359 and a 37 MB sort on disk | 1.0 |
| `row_number` | yes | 1,001,717 | 1.0 |
| `distinct on` | yes | 1,001,717 | 0.95 |
| `lateral` | yes | 80,147 | **0.1** |

The second line surprises people. The index removed the sort, but `row_number` still has to see **every row** to number it. And for each index entry, Postgres visits the table to fetch the other columns: a million visits, no time saved.

`lateral` reads the first index entry for a customer, stops at the `limit`, and jumps to the next one:

```text
Nested Loop (... rows=20000.00 loops=1)
  ->  Seq Scan on big_customers c (... loops=1)
  ->  Limit (... rows=1.00 loops=20000)
        ->  Index Scan using big_orders_cust_latest
              on big_orders o (... rows=1.00 loops=20000)
              Index Cond: (customer_id = c.id)
```

So the shape of the data decides:

```mermaid
flowchart TD
  A{"One group only?"} -->|yes| B["WHERE, ORDER BY, LIMIT"]
  A -->|no| C{"Many rows per group?"}
  C -->|yes| D["LATERAL with an index"]
  C -->|no| E["row_number or DISTINCT ON"]
```

With only 2 rows per group (500,000 groups, the same number of orders), the two ways took about the same time, so the simpler query wins. The more rows `lateral` can skip in each group, the larger its lead. In a columnar warehouse there is no such index, and `row_number` or `max_by` is the normal way.

> [!NOTE]
> **Coming from mobile or backend:** the ORM version of this problem is a list screen that loads all orders of each customer to show the newest one. The query was one line and the memory was full. All three patterns above can be written in SQLAlchemy, with `over()`, `distinct(...)` and `lateral()`.

### Null and "latest"

Shipments of order 104: one was delivered on 21 March, and one is still on its way, so its `delivered_at` is null.

```sql
select distinct on (order_id) order_id, id, delivered_at
from shipments
order by order_id, delivered_at desc;
```

It returns the parcel with the null. In Postgres, nulls come **first** in descending order. If you want the latest delivery that happened, write `delivered_at desc nulls last`, or filter with `where delivered_at is not null`. If you want "still open, or else the latest", null first is what you need. Say which one you mean.

## In practice: removing duplicates

### First agree on what a duplicate is

A sign-up table from a form that some people sent twice:

```text
 id |      email      | source |   created_at
----+-----------------+--------+----------------
  1 | ivy@example.com | app    | 05-01 09:00
  2 | Ivy@example.com | web    | 05-01 09:02
  3 | jon@example.com | null   | 05-02 10:00
  4 | jon@example.com | null   | 05-02 10:00
  5 | kim@example.com | app    | 05-03 11:00
  6 | jon@example.com | web    | 05-04 12:00
```

`select distinct` finds nothing to remove, because every `id` is different. Is `Ivy@` the same person as `ivy@`? That is a question for the business, not for SQL. Here the answer is yes, so the key is `lower(email)`:

```sql
select lower(email) as email, count(*) as n
from signups
group by lower(email)
having count(*) > 1
order by email;
```

```text
      email      | n
-----------------+---
 ivy@example.com | 2
 jon@example.com | 3
```

### Then choose the survivor

"Keep the oldest" is one rule. Another is "keep the one with the most information". Put the rule into the `order by`. This one prefers rows with a known source, then the oldest:

```sql
order by (source is null), created_at, id
```

`false` sorts before `true`, so rows with a source come first. For Jon, row 6 wins over rows 3 and 4.

### Look, delete, lock the door

Run the numbering as a `select` first and read the rows with `rn > 1`. Then delete in a transaction, by primary key. Here with the simple rule, the oldest stays:

```sql
begin;

with ranked as (
  select
    id,
    row_number() over (
      partition by lower(email)
      order by created_at, id
    ) as rn
  from signups
)
delete from signups s
using ranked r
where r.id = s.id
  and r.rn > 1
returning s.id, s.email;
```

```text
 id |      email
----+-----------------
  2 | Ivy@example.com
  4 | jon@example.com
  6 | jon@example.com
```

Here every row has an email. If the key can be null, add `where email is not null` inside `ranked`. Otherwise all rows without an email are one group, and the delete keeps **one** of them.

Three rows, as counted: 1 of Ivy's and 2 of Jon's. If the number is a different one, `rollback`. If it's right, add the rule that prevents the next duplicate, and commit:

```sql
create unique index signups_email_key on signups (lower(email));
commit;
```

Without the index, the duplicates come back. On a busy table you'd build it with `create index concurrently`, outside the transaction. If a new duplicate arrives in the meantime, that build fails and leaves an invalid index: drop it, clean again, retry. The insert in the app should handle the conflict **before** you begin, with `on conflict do nothing` or a readable error. Leave out the conflict target at first: naming `(lower(email))` is an error until the index exists.

A table without a key, such as a raw landing table, has nothing to name a single row. Postgres has a hidden column `ctid`, the physical place of the row version. Use it inside one statement only, because it changes with every update:

```sql
delete from raw_clicks a
using (
  select
    ctid,
    row_number() over (partition by customer_id, name, at) as rn
  from raw_clicks
) d
where a.ctid = d.ctid
  and d.rn > 1;
```

> [!WARNING]
> Before you delete rows that other tables point to, move the references to the survivor. Otherwise the foreign key stops you. If it is defined with `on delete cascade`, it's worse: the favourites and orders of the duplicate go with it, silently.

## Pitfalls and interview traps

> [!TRAP]
> **Several `max()` calls don't describe one row.** Each finds its own maximum. The result can be a combination that was never in the table. Pick a whole row with `row_number`, `distinct on` or `lateral`.

> [!TRAP]
> **Joining back on `max(time)`.** "Join the table to `max(paid_at)` per order" returns whole rows, but **two** of them if two payments have the same time. Then a later join or sum counts double.

> [!TRAP]
> **Filter inside or outside?** "Customers whose latest order is shipped" and "the latest shipped order of each customer" are different questions. In Tarn's data the first gives 2 customers, the second 4. The filter on status goes outside the numbering for the first, and inside for the second.

> [!TRAP]
> **`distinct` as a repair.** If a query returns the same row twice, usually a join multiplied it. `distinct` hides that and costs a sort or a hash. Find the join that did it.

> [!TRAP]
> **Descending order puts nulls first in Postgres.** "Latest" then finds the row without a date. Write `nulls last`, or filter.

## Interview questions

### Q1. How do you get the latest order of each customer?

I number the orders inside each customer, newest first, and keep number 1: `row_number() over (partition by customer_id order by placed_at desc, id desc)` in a CTE, and `where rn = 1` outside.

The `id` at the end is the tie-breaker. If two orders have the same timestamp, I still get exactly one row, and the same one each time.

In Postgres I might write `select distinct on (customer_id) ... order by customer_id, placed_at desc, id desc`. It's shorter, but it's special to Postgres and a few others.

Then I'd ask two things. Should customers without orders be in the list? If yes, I start from `customers` and use a left join. And do we need all customers or one? For one customer, `where customer_id = ... order by placed_at desc, id desc limit 1` with an index is all it takes.

### Q2. What is wrong with this query for "the latest status of each parcel"?

```sql
select parcel_id, max(changed_at), max(status)
from parcel_status
group by parcel_id;
```

It returns the latest time and the status that is **last in the alphabet**. The two come from different rows. A parcel that went from `returned` to `delivered` would show the newest time and `returned`.

`group by` with aggregates never gives you "the other columns of that row". Each aggregate looks at the group separately.

I'd use `row_number() over (partition by parcel_id order by changed_at desc, id desc)` and keep 1. In Postgres `distinct on (parcel_id)` does the same. Some engines have an aggregate for exactly this, called `max_by(status, changed_at)` or `arg_max`.

If I met this query in a review, I'd also ask for a test: one parcel with two statuses, where the later one comes earlier in the alphabet.

### Q3. Return the three best-selling products of each category. What do you ask first?

I ask three things. What is "best-selling": units or money? Do cancelled orders count? And what should happen with a tie on place three?

Then I build it in steps. First one row per product with its category and `sum(quantity)`. Then `row_number() over (partition by category order by units desc, product_id)`. Then `where rn <= 3`.

If ties should be kept, I use `rank()` in place of `row_number()`, and I say that a category can then have more than three rows. With `dense_rank()` I'd get all products that have one of the three highest values.

I also mention what is missing from the result: products that never sold, and categories with fewer than three products. If they have to appear with zero, I start from `products` with a left join and use `coalesce`.

### Q4. Compare ROW_NUMBER, DISTINCT ON and LATERAL for the latest row of each group.

`row_number` is standard SQL, works in nearly every engine and handles "top N". It has to look at all rows of all groups.

`distinct on` is a Postgres extension. It is short, it gives exactly one row per group, and its cost is about the same: it also passes over all rows, sorted or through an index.

`lateral` starts from a list of groups and runs a small `limit` query for each. With an index on `(group, time desc)`, it touches only a few pages per group. When groups have many rows, it can be ten times faster or more. When groups have one or two rows, there is nothing to skip and the advantage is gone. It also keeps groups without rows, with a left join.

So I choose by the data: many rows per group and an index, `lateral`. Otherwise I use the one that the team reads most easily.

### Q5. How do you find duplicates in a table?

First I define the key that should be unique, because "duplicate" is a business word. Usually that isn't the whole row: technical ids and load times differ. It may be `lower(email)`, or customer, amount and minute.

Then: `select key, count(*) from t group by key having count(*) > 1`. That gives the groups. To see the rows with all columns, I add `count(*) over (partition by key) as n` in a CTE and filter `n > 1`.

I also look at the difference between the copies. The same content twice within a second looks like a double click or a retry. Copies from two sources look like an import problem. The same key with different content is a conflict that somebody must decide.

Then I check whether nulls are in the key. `group by` puts nulls in one group, so 5,000 rows without an email look like one person with 5,000 accounts.

### Q6. How do you delete duplicates and keep one row, safely, in production?

I agree on the rule for the survivor, for example the oldest, and write it as `row_number() over (partition by key order by created_at, id)`. Rows with a null key stay out, because `partition by` would treat them all as one person. I run it as a `select` first and look at the rows with `rn > 1`.

Then in a transaction: delete by primary key where `rn > 1`, with `returning`, and compare the count with what I expected. If it's wrong, I roll back. On a large table I delete in batches of a few thousand, so that locks are short and replicas keep up.

References from other tables move to the survivor before the delete.

Finally, I stop it from happening again: a unique constraint, and an insert that handles the conflict. Order matters: the app must cope with the conflict first, or it shows errors from the moment the constraint exists.

> [!SENIOR]
> I keep the deleted rows for a while, in a table with the same columns and the id of the survivor. It costs little, and it is a far easier way back than a backup if the rule was wrong for 1% of the cases.

### Q7. A `row_number` query for each customer's latest order is slow, although there is an index on (customer_id, placed_at desc). Why?

I'd look at the plan with `explain (analyze, buffers)`. With `row_number`, the database must number **every** order before it can throw away all but the first. The index gives the right order and saves the sort. But the query still walks through the whole index, and it visits the table for the columns that aren't in it. That can be as slow as a plain scan with a sort.

What I'd change depends on the need. For a single customer, a `limit 1` query reads a handful of pages. For all customers with many orders each, I'd use `lateral` from the `customers` table, so that each customer costs one short index lookup.

If only a few columns are needed, a covering index with `include` avoids the visits to the table.

If an app screen reads this all day, I'd consider storing `last_order_id` on the customer, updated in the same transaction as the order.

### Q8. "Customers whose latest order was cancelled": how do you write it, and what is the common mistake?

First find the latest order of each customer, whatever its status. Then filter:

```sql
with latest as (
  select distinct on (customer_id)
    customer_id, id, status
  from orders
  order by customer_id, placed_at desc, id desc
)
select customer_id, id
from latest
where status = 'cancelled';
```

The common mistake is `where status = 'cancelled'` inside the CTE. Then the query finds the latest **cancelled** order of everybody who ever cancelled, even if they bought three things since.

In Python terms: "take the last, then check it" against "filter, then take the last". Both run without an error, so only a test shows it. I'd write one with a customer who cancelled first and bought later. That customer must not be in the result.

### Q9. Why can the same "top 10" query return different rows on two runs, with no change in the data?

Because the order isn't complete. If ten places are filled by `order by score desc` and rows 9 to 14 have the same score, the database may return any two of them. Which ones depends on the plan, on parallel workers, on whether a sort or an index was used, and in Postgres also on where updated rows were stored.

The fix is a unique last sort column, normally the primary key: `order by score desc, id`.

It is more than cosmetic. With paging, a row can appear on page 1 and again on page 2 while another is never shown. In a job that keeps "the first" of each duplicate, two runs can keep different rows, so the job isn't repeatable. In tests it shows up as a failure once a week.

Whether the tie should be broken by id at all is a product question. Sometimes the fair answer is to show everybody with the same score.

### Q10. A feed delivers the same event several times. Where do you remove the duplicates?

I expect duplicates, because most delivery systems promise "at least once". So the write must be safe to repeat.

If each event has an id from the producer, that is the key. In an operational database, I put a unique constraint on it and insert with `on conflict do nothing`. In a warehouse, constraints on keys often aren't enforced, so I keep the raw rows as they came, and the next step builds a clean table with `row_number() over (partition by event_id order by received_at desc) = 1`.

Which copy to keep depends on the feed. If copies are identical, any will do. If a later copy is a correction, I take the highest version from the producer, not the latest arrival.

If there is no id, I'd ask for one. Guessing from customer, name and second can merge two real taps.

> [!SENIOR]
> On a large table I don't deduplicate the whole history each night. I limit it to the partitions that got new rows, with a look back of a few days for late copies, and I measure how late they really come.

### Q11. The table has 2 billion rows and 50 million devices. You need the latest reading of each device every minute. What do you do?

Not that query every minute. Finding the latest row again and again in a huge history is the wrong shape for a question that is asked so often.

I'd keep a second table with one row per device, the **current state**, and update it when a reading arrives: `insert ... on conflict (device_id) do update set ... where excluded.read_at > latest.read_at`. The `where` is important, because readings can arrive late, and an old one must not overwrite a newer one.

The history stays as it is, partitioned by time, for analysis.

To build the table the first time, I'd run the window query once, or start from the last few partitions and fill in the silent devices afterwards.

The cost: an extra write per reading, and 50 million rows that are updated often, so I'd watch vacuum and keep that table narrow with few indexes. A nightly check compares a sample with the history.

> [!SENIOR]
> I'd first ask who needs it each minute, and for how many devices. A dashboard that shows 200 devices needs 200 index lookups, not a new table.

### Q12. When is it wrong to deduplicate?

When the copies are real. A customer who buys the same map twice in one day isn't an error. If I remove rows because all visible columns are equal, I may delete true sales, and the total looks plausible, only a bit low.

It's also wrong when it hides a cause. If a report shows each order twice, `distinct` or `row_number() = 1` makes the page look right. The reason may be a join to a table with several rows per order. The next person who adds a `sum` gets double numbers.

So I ask two questions. What makes a row unique here, by definition? And where did the second copy come from? If I can't answer them, I don't delete anything.

When I do deduplicate in a pipeline, I log how many rows were removed. If the usual number is 0.1% and today it is 40%, something upstream changed, and I want an alert.

## Problem solving

### Problem 1: Which price was valid?

`product_prices` has one row for each announced price: `product_id`, `price_cents`, `valid_from` and `loaded_at`. Sometimes a price for the same day is sent again with a correction. Future prices are already in the table. Return the price of each product on 1 May 2026.

```text
 product_id | price | valid_from | loaded_at
------------+-------+------------+-------------
          3 | 24900 | 2026-01-01 | 01-01 05:00
          3 | 22900 | 2026-03-25 | 03-24 05:00
          3 | 23900 | 2026-03-25 | 03-24 09:00
          3 | 24900 | 2026-06-01 | 04-20 05:00
          1 | 12900 | 2026-01-01 | 01-01 05:00
```

#### Solution

This is "latest row" with a limit in time. Drop the future first, then take the newest `valid_from`, and among equal days the newest load:

```sql
select distinct on (product_id)
  product_id, price_cents, valid_from
from product_prices
where valid_from <= date '2026-05-01'
order by product_id, valid_from desc, loaded_at desc;
```

```text
 product_id | price_cents | valid_from
------------+-------------+------------
          1 |       12900 | 2026-01-01
          3 |       23900 | 2026-03-25
```

Here the date filter belongs **inside**, before the numbering. Outside, product 3 would vanish: its latest row of all is the one from June.

A follow-up is often "for every order line, the price valid on that day". Then the same query goes into a `lateral` join, with `valid_from <= order_day` and `limit 1`. This kind of join is called an **as-of join**, and some engines have it built in.

### Problem 2: Merge duplicate accounts that have data

`favourites(signup_id, product_id)` points to `signups`, with a unique constraint on both columns together. Ivy (1 and 2) and Jon (3, 4 and 6) have favourites on several of their accounts. Remove the duplicate accounts and lose no favourite.

#### Solution

First build the mapping from each old id to the survivor. Every later step uses it:

```sql
create temp table dup as
select
  id as old_id,
  first_value(id) over (
    partition by lower(email)
    order by created_at, id
  ) as keep_id
from signups;

delete from dup where old_id = keep_id;
```

```text
 old_id | keep_id
--------+---------
      2 |       1
      4 |       3
      6 |       3
```

A plain `update favourites set signup_id = keep_id` can fail: Ivy may have saved product 3 on **both** accounts, and the unique constraint refuses the second one. So insert the moved rows, skip those that exist, then remove the old ones:

```sql
insert into favourites (signup_id, product_id)
select d.keep_id, f.product_id
from favourites f
join dup d on d.old_id = f.signup_id
on conflict (signup_id, product_id) do nothing;

delete from favourites f using dup d where f.signup_id = d.old_id;
delete from signups s using dup d where s.id = d.old_id;
```

All of it runs in one transaction, with a count before and after: the number of **different** pairs of person and product must be the same. In a real system, you'd list every table with a foreign key to `signups`, and you'd ask whether two accounts with one address really are one person before you merge their data.

## Recap

- Latest row, top N and duplicates are one pattern: number the rows in each group and keep some.
- Several `max()` calls in one `group by` can build a row that never existed.
- End the order with a unique column. Decide about ties and nulls out loud.
- `distinct on` is the short form in Postgres, `qualify` in many warehouses.
- `row_number` reads every row, even with an index. `lateral` with a matching index reads a few pages per group.
- "Latest, then filter" and "filter, then latest" answer different questions.
- Duplicates: define the key, choose the survivor, look, delete in a transaction, then add a unique constraint.
- For a "latest" question asked all day, keep a table with the current state.
