---
title: Subqueries, CTEs and Set Operations
summary: "A query inside a query, step by step: names that look outward, exists against in, the not in trap, CTEs as named steps, lateral, and union with its relatives."
level: core
tags: [sql, subquery, cte, exists, lateral, union, postgres]
checked: 2026-12-30
---

## Overview

A shop wants to write to everybody in Sweden who has an order. Sweden has one such customer. The mail goes to all ten orders, in four countries.

```sql
select id as order_id, customer_id
from orders
where customer_id in (
  select customer_id
  from customers
  where country = 'SE'
);
```

Read the inner query again. The table `customers` has no column `customer_id`: its key is called `id`. Run alone, the inner query fails at once. Run inside the outer one, it works. SQL looks for an unknown name in the query **around** it, and `orders` does have a `customer_id`. So each order is asked whether its customer id is in a list of copies of itself. It always is, as long as there is one customer in Sweden.

A **subquery** is a query in brackets inside another one. It can stand for one value, for a list, or for a whole table. A **CTE** is the same thing with a name, written at the top. **Set operations** such as `union` put two results under each other.

These are the tools that let you write a hard question as small steps. ORM users meet them as `.subquery()`, `.exists()` and `.cte()`.

In interviews this is where a plain filter becomes a real problem: "customers whose orders were all delivered", "products above the average". You're also asked for `exists` against `in`, and for what a CTE costs.

## How it works under the hood

### Three shapes of a subquery

What the outer query expects decides the shape. All output here is from Postgres 18.

**One value.** Which products cost more than the average product?

```sql
select name, price_cents
from products
where price_cents > (
  select avg(price_cents)
  from products
);
```

```text
     name     | price_cents
--------------+-------------
 Rain jacket  |       12900
 Tent for two |       24900
```

Run the inner part alone first: it says 8,150. Then read the outer query with that number in place. A query like this is a **scalar subquery**. If it finds no row, the value is null. If it finds two, the statement fails:

```sql
select name
from products
where id = (
  select product_id
  from order_items
  where order_id = 101
);
```

```text
ERROR:  more than one row returned by a subquery used as an expression
```

It works for years with orders of one item, and fails on the first order with two.

**A list**, used with `in`. **A table**, used in `from`, where it needs a name if you want to refer to it:

```sql
select round(avg(t.cents) / 100, 2) as average_order
from (
  select order_id, sum(amount_cents) as cents
  from payments
  group by order_id
) t;
```

```text
 average_order
---------------
        135.00
```

### Correlated: the inner query looks outside

This is how a name inside the brackets is looked up:

```mermaid
flowchart TD
  A["Name in the inner query"] --> B{"Column of an inner table?"}
  B -->|yes| C["Use it"]
  B -->|no| D{"Column of the outer query?"}
  D -->|yes| E["Use that one, no warning"]
  D -->|no| F["Error"]
```

A subquery that uses a column of the outer query is **correlated**. It can't run alone, because its answer depends on the outer row:

```sql
select c.email, (
  select max(o.placed_at)::date
  from orders o
  where o.customer_id = c.id
) as last_order
from customers c
where c.country = 'DE'
order by c.id;
```

```text
       email       | last_order
-------------------+------------
 ben@example.com   | 2026-04-03
 deniz@example.com | 2026-03-31
 goran@example.com | (null)
```

Read it as a function call: for this customer, find the newest order. The dangerous version from the Overview uses the same rule by accident. The protection is a habit: **give every table in a subquery an alias and write it before every column**. `select c.customer_id from customers c` fails immediately.

How it runs is a separate matter. On the shop's large copy, with 2 million orders and no index on `customer_id`, counting orders for ten customers in this way gave this plan:

```text
   SubPlan 1
     ->  Aggregate (actual rows=1.00 loops=10)
           ->  Seq Scan on orders o (actual rows=110.40 loops=10)
                 Filter: (customer_id = c.id)
                 Rows Removed by Filter: 1999890
```

`loops=10` means that the whole table was read ten times. For a scalar subquery in the select list, Postgres really repeats the work per row. The same result written as a left join with `group by` read the table once and was about eight times faster in this run. With an index on `customer_id`, and a page of 20 customers, the subquery is fine.

### exists and in: the planner turns them into joins

Subqueries after `where` are treated better. `exists (...)` and `in (...)` are usually rewritten into a **semi join**: find one partner, then move on. For both, Postgres 18 made the same plan on the large tables, so the choice is about reading.

| Question | Write | Why |
| --- | --- | --- |
| Is there one? | `exists` or `in` | Same plan in most cases |
| Is there none? | `not exists` | Correct with nulls |
| A short fixed list | `in ('paid', 'new')` | Clear |

`not in` is the odd one. `x not in (a, b, null)` means `x <> a and x <> b and x <> null`. The last part is null for every `x`, and "true and null" is null. So nothing can ever pass:

```sql
select count(*) as never_two
from products
where id not in (
  select i.product_id
  from orders o
  left join order_items i on i.order_id = o.id
    and i.quantity > 1
);
```

```text
 never_two
-----------
         0
```

Four products were never bought two at a time, but the left join put a null into the list. With `not exists`, a null inside is only a row that doesn't match.

> [!SENIOR]
> Nulls aren't the only reason. `not exists` becomes an **anti join**: match the two tables once, keep the rows without a partner. On 18, `not in` doesn't become a join. If the list is too big for `work_mem`, it is searched again for every outer row. "Customers without an order" written with `not in` was still running after 20 seconds on the large copy, where I stopped it. Since version 19 it can become an anti join too, but only if Postgres can prove that no null is possible.

### A CTE gives a step a name

`with name as (...)` defines a query that you can use below like a table. Nested brackets are read from the inside out. A chain of CTEs is read from top to bottom:

```sql
with order_totals as (
  select order_id, sum(quantity * unit_price_cents) as cents
  from order_items
  group by order_id
), big_orders as (
  select order_id, cents
  from order_totals
  where cents > 20000
)
select o.id, o.status, b.cents
from big_orders b
join orders o on o.id = b.order_id
order by o.id;
```

```text
 id  | status  | cents
-----+---------+-------
 102 | shipped | 24900
 105 | paid    | 29900
 110 | new     | 24900
```

Each step has its own grain, one row per order here. To debug, change the last `select` to `select * from order_totals` and look.

Is a CTE slower? You'll still read that it is a wall which the planner can't look behind. That was true before Postgres 12. Today:

- Used **once**, not recursive and without side effects: it is merged into the main query, as if you had written a subquery.
- Used **twice or more**: it is calculated once and kept. The plan says `CTE Scan`.
- `as materialized` and `as not materialized` force one or the other.

```sql
explain (costs off)
with o as (
  select * from orders
)
select * from o where id = 5;
```

```text
               QUERY PLAN
----------------------------------------
 Index Scan using orders_pkey on orders
   Index Cond: (id = 5)
```

```sql
explain (costs off)
with o as materialized (
  select * from orders
)
select * from o where id = 5;
```

```text
         QUERY PLAN
----------------------------
 CTE Scan on o
   Filter: (id = 5)
   CTE o
     ->  Seq Scan on orders
```

The second one reads 2 million orders to find one. The same can happen without the keyword when you use a wide CTE twice: a filter outside then doesn't reach inside.

> [!NOTE]
> **Coming from mobile or backend:** a CTE is a `let` with a good name, not a cache. It lives for one statement. If several statements need the result, that is a temporary table or a materialized view.

### lateral: a subquery that may look to its left

A subquery in `from` normally can't see the other tables in the same `from`. `lateral` allows it. For each row on the left, run the query on the right with that row's values:

```sql
select c.email, x.id, x.status
from customers c
cross join lateral (
  select o.id, o.status
  from orders o
  where o.customer_id = c.id
  order by o.placed_at desc, o.id desc
  limit 2
) x
where c.country = 'PT'
order by c.id, x.id desc;
```

```text
       email       | id  | status
-------------------+-----+---------
 ana@example.com   | 109 | paid
 ana@example.com   | 104 | shipped
 farah@example.com | 108 | shipped
```

It is a loop, written in SQL. It fits when the right side returns **several** rows or columns per left row, or needs its own `limit`. `cross join lateral` drops a customer without orders. `left join lateral (...) x on true` keeps them. With an index on `(customer_id, placed_at)`, each turn of the loop reads only two entries. SQL Server and Oracle call it `cross apply` and `outer apply`.

### Set operations: rows under rows

A join adds columns. A set operation adds or removes rows. Both sides need the same number of columns with fitting types.

| Operation | Result |
| --- | --- |
| `union all` | All rows of both |
| `union` | All rows, repeats removed |
| `intersect` | Rows that are in both |
| `except` | Rows of the first that aren't in the second |

Four rules that surprise people:

- Columns are matched by **position**, not by name. Two text columns in the wrong order go through without an error.
- `union`, `intersect` and `except` remove repeated rows from the whole result, also those that came from one side only.
- Two nulls count as equal here, as with `distinct`.
- `intersect` binds tighter than the other two, and one `order by` at the end sorts the combined result.

## Code examples

### One feed from three tables

Payments and refunds of one order, in order of time. The tables have different columns, so each part brings its rows into one common shape:

```sql
select 'payment' as kind, p.amount_cents, p.paid_at as at
from payments p
where p.order_id = 107
union all
select 'refund', -r.amount_cents, r.refunded_at
from refunds r
join payments p on p.id = r.payment_id
where p.order_id = 107
order by at;
```

```text
  kind   | amount_cents |           at
---------+--------------+------------------------
 payment |         5600 | 2026-04-03 13:12:00+00
 refund  |        -1400 | 2026-04-09 12:00:00+00
```

`union all`, because two equal payments in the same second are two payments. The constant in the first column says where a row came from. Names are taken from the first part.

### Is my rewritten query the same?

You turned a slow query into a fast one. `except all` in both directions shows every difference, repeats included:

```sql
with old_version as (
  select distinct c.id
  from customers c
  join orders o on o.customer_id = c.id
), new_version as (
  select c.id
  from customers c
  where exists (
    select 1 from orders o where o.customer_id = c.id
  )
)
(select 'only old' as side, * from old_version
 except all
 select 'only old', * from new_version)
union all
(select 'only new', * from new_version
 except all
 select 'only new', * from old_version);
```

```text
 side | id
------+----
(0 rows)
```

No rows means the same result **on this data**. It's no proof for all data, so run it on a copy with nulls, customers without orders and repeated values.

### A name for a row of constants

`values` makes a small table on the spot. It is handy for tests and for lists that come from the app:

```sql
with wanted (country, label) as (
  values ('DE', 'Germany'), ('NO', 'Norway')
)
select w.label, count(c.id) as customers
from wanted w
left join customers c on c.country = w.country
group by w.label
order by w.label;
```

```text
  label  | customers
---------+-----------
 Germany |         3
 Norway  |         0
```

## Pitfalls and interview traps

> [!TRAP]
> **A wrong column name inside a subquery isn't always an error.** If the outer table has a column of that name, SQL uses it and the condition becomes true for every row. Prefix every column with an alias. With `delete`, the same slip empties the table.

> [!TRAP]
> **`not in` with a subquery.** One null in the list and the result is empty. `not exists` doesn't have the problem.

> [!TRAP]
> **`= (select ...)` where two rows are possible.** It runs until the data has a second row, then every call fails. Adding `limit 1` without an `order by` hides the problem, and which row you get isn't defined.

> [!TRAP]
> **`union` where you meant `union all`.** Two real payments of the same amount on the same day melt into one. The total is too low, and nothing warns you.

> [!TRAP]
> **"CTEs are always slow", or "always free".** Used once they are merged into the query. Used several times they are stored first, without an index, and filters from outside don't get in.

## Interview questions

### Q1. What is a correlated subquery?

It's a subquery that uses a value from the outer query, so logically it's evaluated once for each outer row. "For each customer, the date of the last order" is the typical case: the inner query filters by the customer id of the row outside.

An uncorrelated one can run alone, and its result is the same for all rows, for example the average price of all products.

"Logically once per row" doesn't always mean that it runs so. Postgres turns `exists` and `in` conditions into semi joins and reads the inner table once. A correlated subquery in the select list, however, is really repeated. For a page of 20 rows with a good index that's fine. For a report over 200,000 customers I'd group the orders once and join the result.

### Q2. exists or in: which one do you use?

For "is there at least one", they give the same result, and in Postgres usually the same plan. I use `in` for short lists and simple cases, and `exists` when the condition has more than one column or needs a filter that refers to the outer row.

For the negative form there's a real difference. `not in` returns nothing at all if the subquery contains one null. `not exists` behaves as people expect, and Postgres runs it as an anti join, which stays fast on large tables. So for "customers without an order" I write `not exists`.

The old advice that `exists` is faster than `in` comes from planners of long ago. I'd check the plan before I repeated it.

A related question is `exists` against a join: a join repeats the outer row for each match, and `exists` doesn't.

### Q3. This cleanup ran on production and emptied the table. Why?

```sql
delete from sessions
where user_id in (
  select user_id
  from users
  where status = 'deleted'
);
```

The table `users` has the columns `id` and `status`.

`users` has no column `user_id`. The name isn't found in the inner query, so SQL looks one level out and finds `sessions.user_id`. That's allowed, because correlated subqueries work this way. The condition then means "is my user id in a list of my own user id", which is true for every session with a user, as long as one deleted user exists.

The right version is `select u.id from users u where u.status = 'deleted'`. With the alias prefix, the mistake `u.user_id` would have been an error.

And there should have been a second safety: run the `select` with the same condition first, and do the delete inside a transaction, compare the number of rows with what I expected, and only then commit.

### Q4. What is the difference between a CTE, a subquery and a temporary table?

A subquery sits in brackets where it's used. A CTE is the same query with a name at the top, so a long statement reads from top to bottom, and I can use it more than once. Both live for one statement.

In Postgres since version 12, a CTE that's used once is merged into the main query, so there's no price. If it's used twice, it's calculated once and stored for the statement, and outer filters don't reach inside. I can choose with `materialized` and `not materialized`.

A temporary table lives for the session or the transaction. I use it when several statements need a large intermediate result, because I can put an index on it and run `analyze`, so the planner knows its size. That's for batch jobs. Behind a connection pooler in transaction mode it isn't reliable beyond the transaction.

### Q5. union or union all?

`union all` puts the rows under each other and that's it. `union` also removes repeated rows, so it has to sort or hash the whole result.

My default is `union all`, for two reasons. It's cheaper, and it doesn't change the data. `union` also removes repeats that come from **one** side. If I combine card payments and cash payments and select only date and amount, two sales of 20 euros on one day become one, and the total is wrong.

I use `union` when I really want a set, for example all e-mail addresses that appear as a customer or as a newsletter reader. There the repeats have no meaning.

In both cases the columns are matched by position. When I read a `union` in a review, I compare the order of the columns first.

### Q6. How would you find customers whose orders were all delivered?

"All" is hard to say directly in SQL, so I turn it round: there is no order of this customer that isn't delivered. That's `not exists (select 1 from orders o where o.customer_id = c.id and o.status <> 'delivered')`.

Then I look at two edge cases. A customer without any order passes, because there's nothing that breaks the rule. Usually that isn't wanted, so I add `and exists (...)` for at least one order.

And if `status` can be null, then `status <> 'delivered'` is null and the order isn't counted as a problem. I'd write `status is distinct from 'delivered'`.

Another way is grouping: `having bool_and(o.status = 'delivered')`. It drops customers without orders by itself, and it skips nulls, so it has the same question to answer.

### Q7. What does lateral do, and when do you need it?

It lets a subquery in the `from` clause use columns of the tables before it. For each row on the left, the right side runs with that row's values, like a loop.

I need it when a per-row query returns more than one row or column. "The last three comments of each article" with `order by created_at desc limit 3` inside the lateral subquery is the classic. A scalar subquery can only return one value.

For speed it depends on the shape. With few outer rows and an index on `(article_id, created_at)`, each turn reads three index entries, and that beats a window function that numbers all comments. With all articles in the table, thousands of index lookups can be slower than one pass.

`cross join lateral` drops outer rows without a result. For keeping them it's `left join lateral ... on true`.

### Q8. A query with six CTEs is slow. How do you approach it?

I look at the plan first and find the step that takes the time or where the estimated rows are far from the real ones.

Typical findings: one CTE is used twice, so it's calculated in full although the outer query needs only one customer. There I put the filter inside the CTE, or write `not materialized` so that each use is planned separately. Or a CTE joins and groups far more than the last step uses, and the filter on the date sits at the end and not at the beginning.

If a stored step is large and joined again, it has no index and no statistics of its own. In a batch job I'd make that step a temporary table with an index and `analyze` it.

I'd also ask whether six steps are needed. Some are there because each author added one. But I keep the names: a query that people can read is one that they can repair at night.

### Q9. What do intersect and except do, and how do they treat nulls and repeats?

`intersect` returns rows that appear in both results. `except` returns rows of the first result that don't appear in the second. Both compare whole rows and remove repeats. `intersect all` and `except all` keep count: three equal rows minus one leaves two.

Nulls count as equal in all set operations. That makes `except` a safe way to compare tables with nullable columns, where a join on `=` would report every null as a difference.

I use `except all` in both directions to test that a rewritten query returns the same as the old one, or that a copied table is complete.

For application queries I use them less. "Products that were never ordered" reads well as `select id from products except select product_id from order_items`, but as soon as I want the name too, `not exists` is the better form.

### Q10. In what order are the parts of "a union b intersect c" evaluated?

`intersect` binds tighter, so it's `a union (b intersect c)`. `union` and `except` have the same rank and go from left to right.

I'd write the brackets anyway. The next reader shouldn't need to know this rule, and not every database follows it in the same way.

Related details that cause errors: `order by` and `limit` at the end belong to the combined result. To sort or cut one part, it needs its own brackets. The column names come from the first part, so `order by` can only use those names or a position number. And types are matched per position, two parts at a time. If the first two parts have a plain null in a column and the third a date, Postgres has already chosen text and stops with an error. A cast in the first part, `null::date`, fixes it.

### Q11. An API endpoint shows 50 projects, each with four numbers. It is written as four scalar subqueries in the select list. Do you change it?

Not by reflex. Four subqueries for 50 projects are 200 small lookups. If each has an index on `project_id`, that's a few milliseconds, all in one trip to the database, and every number is calculated correctly, because separate subqueries can't multiply each other's rows.

The alternative that people suggest, joining all four tables and grouping, is often wrong: tasks times comments times files.

I'd change it if the plan shows a sequential scan inside the loop, or if the endpoint starts to return thousands of projects. Then I'd group each table once in a CTE, filtered to the projects of this page, and left join the four results.

If two of the numbers come from the same table, one lateral subquery with two aggregates saves half of the reads. And if the numbers are shown on every screen, I'd discuss stored counters.

### Q12. When is a query so complex that it should be split?

I look at who can still change it. If the author needs an hour to add a filter, it's too much, whatever the number of lines.

Before splitting I try to make it readable: one CTE per step, each with a name that says its grain, such as `one_row_per_order`, filters as early as possible, and no step that does two things. Many 200-line queries become fine that way.

I split into separate statements when steps are useful alone, when one must be stored and indexed, or when a failure in the middle should be repeatable. In a data team, those become models with their own tests. In an application, I'd ask whether it's a report that shouldn't run in a request at all.

What I don't do is move the joining into application code only to make the SQL shorter. That turns one readable statement into many trips, and the numbers may come from different moments.

## Problem solving

### Problem 1: Every order shipped

List the customers for whom **every** order has the status `shipped`. Say what should happen to customers without orders.

#### Solution

Turn "every" into "there is none that isn't":

```sql
select c.id, c.email
from customers c
where not exists (
  select 1
  from orders o
  where o.customer_id = c.id
    and o.status <> 'shipped'
)
order by c.id;
```

```text
 id |       email
----+-------------------
  2 | ben@example.com
  6 | farah@example.com
  7 | goran@example.com
  8 | hana@example.com
```

Goran (7) and Hana (8) have never ordered, and still they're in the list: no order of theirs breaks the rule. For a "thank you for your orders" mail that's embarrassing. Add the second condition:

```sql
select c.id, c.email
from customers c
where exists (
  select 1 from orders o where o.customer_id = c.id
)
and not exists (
  select 1
  from orders o
  where o.customer_id = c.id
    and o.status <> 'shipped'
)
order by c.id;
```

```text
 id |       email
----+-------------------
  2 | ben@example.com
  6 | farah@example.com
```

The column `status` is `not null` in this table. If it could be null, use `is distinct from`.

### Problem 2: Who bought everything on the list?

Marketing has a list of products: Rain jacket (1) and Map of the Alps (6). Find the customers who bought **both**, in one order or in several.

#### Solution

`product_id in (1, 6)` finds everybody who bought at least one. Count how many different ones each customer has, and compare with the length of the list:

```sql
with wanted (product_id) as (
  values (1), (6)
)
select o.customer_id
from orders o
join order_items i on i.order_id = o.id
join wanted w on w.product_id = i.product_id
where o.status in ('paid', 'shipped')
group by o.customer_id
having count(distinct i.product_id) =
  (select count(*) from wanted);
```

```text
 customer_id
-------------
           6
```

Customer 6 is Farah. `distinct` matters, because somebody who bought two jackets in two orders would otherwise reach two as well. The status filter matters too: "bought" shouldn't include a cancelled order, and it's worth asking. If the list can contain the same product twice, count `distinct` on the right side as well.

This pattern is called **relational division**. The version with a double `not exists` ("there is no wanted product that this customer hasn't bought") gives the same answer, but takes longer to read.

## Recap

- A subquery stands for one value, a list or a table. Run the inner part alone first.
- Unknown names are searched in the outer query. Prefix every column with an alias.
- `exists` and `in` usually share a plan. For "none", write `not exists`.
- A scalar subquery in the select list runs once per row. Fine for a page with an index, bad for a report.
- A CTE used once is merged, used twice it's stored. `materialized` and `not materialized` decide by force.
- `lateral` is a loop: per left row, a query with its own `limit`.
- `union all` by default. `union` removes repeats, even real ones.
- "All" becomes "there is none that doesn't". Check the case with nothing in it.
- Compare two versions of a query with `except all` in both directions.
