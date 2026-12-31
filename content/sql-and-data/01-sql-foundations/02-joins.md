---
title: Joins
summary: "Inner, left, full, cross, self, semi and anti joins from one small shop, with the skill that matters most: saying how many rows come out before you run it."
level: core
tags: [sql, joins, left-join, anti-join, cardinality, postgres]
checked: 2026-12-30
---

## Overview

The interviewer writes two table names on the board. `customers` has 8 rows, `orders` has 10. "How many rows does this return?"

```sql
select c.email, o.id
from customers c
left join orders o on o.customer_id = c.id;
```

"Eight", says the candidate. "A left join keeps the left table." The interviewer waits. "Ten, then, one for each order." It returns 12.

A left join keeps every customer **at least** once. Ana has three orders, so she is there three times. Goran and Hana have none, so they are there once each, with nothing on the right. Ten orders plus two customers without one makes twelve.

A **join** puts rows of two tables side by side when they pass a test, usually "this key equals that key". The types differ only in what happens to a row that has no partner.

In an ORM you write `.join()` or load a relationship, and objects come back without repeats. The database works with pairs of rows, and there a parent repeats once for each child. That difference is behind many wrong totals in reports.

Interviewers ask for the types, for `on` against `where`, and for "customers who never ordered". The question behind all of them is the one on the board: can you say how many rows come out, and why?

## How it works under the hood

### Two tables, one link

All output comes from Postgres 18 and a small shop. The parts that matter here are eight customers and ten orders. Read the result and not the query: it puts each customer's order ids on one line, with tools that come later.

```sql
select c.id, c.country,
  string_agg(o.id::text, ', ' order by o.id) as orders
from customers c
left join orders o on o.customer_id = c.id
group by c.id
order by c.id;
```

```text
 id | country |    orders
----+---------+---------------
  1 | PT      | 101, 104, 109
  2 | DE      | 102, 107
  3 | FR      | 103, 110
  4 | DE      | 105
  5 | SE      | 106
  6 | PT      | 108
  7 | DE      | (null)
  8 | FR      | (null)
```

`orders.customer_id` points to `customers.id`. One customer can have many orders, an order has exactly one customer. Say that sentence before you write any join. It tells you which side can repeat.

### A join is a filter over all pairs

Start with every pair. That is a **cross join**: 8 times 10 rows.

```sql
select count(*) as pairs
from customers c
cross join orders o;
```

```text
 pairs
-------
    80
```

Then keep the pairs that belong together. This is the **inner join**, and it is all that `join ... on` means:

```sql
select c.email, o.id, o.status
from customers c
join orders o on o.customer_id = c.id
where c.country = 'PT'
order by o.id;
```

```text
       email       | id  | status
-------------------+-----+---------
 ana@example.com   | 101 | shipped
 ana@example.com   | 104 | shipped
 farah@example.com | 108 | shipped
 ana@example.com   | 109 | paid
```

The database doesn't really build 80 pairs first. It uses an index, a hash table or two sorted lists to find partners quickly. For the result, this picture is exact.

Two consequences follow from "keep the pairs that pass":

- The test can be anything, not only `=`. `on p.price_cents between b.low and b.high` puts products into price bands.
- A null key never matches, not even another null, because `null = null` isn't true.

### What happens to rows without a partner

| Join | Keeps | Rows here |
| --- | --- | --- |
| `join` (inner) | Only pairs | 10 |
| `left join` | Pairs, plus lonely rows of the left | 12 |
| `right join` | Pairs, plus lonely rows of the right | 10 |
| `full join` | Pairs, plus lonely rows of both | 12 |
| `cross join` | Every pair | 80 |

The missing side is filled with nulls. `right join` finds nothing extra here, because every order has a customer: the foreign key and `not null` guarantee it. Most people never write a right join. They swap the tables and use left.

To predict the count of a left join, count matches per left row and use 1 where there are none: 3 + 2 + 2 + 1 + 1 + 1 + 1 + 1 = 12.

### on decides what matches, where decides what stays

"All customers, with their cancelled order if they have one." The filter is about orders. Put it in the wrong place and the customers disappear:

```sql
select c.id, c.email, o.id as cancelled_order
from customers c
left join orders o on o.customer_id = c.id
where o.status = 'cancelled';
```

```text
 id |      email       | cancelled_order
----+------------------+-----------------
  5 | emil@example.com |             106
```

The left join produced its 12 rows, and then `where` removed all rows whose status isn't `cancelled`, including those with a null. Move the condition into `on`, so that it takes part in the matching:

```sql
select c.id, c.email, o.id as cancelled_order
from customers c
left join orders o on o.customer_id = c.id
  and o.status = 'cancelled'
where c.country in ('SE', 'DE')
order by c.id;
```

```text
 id |       email       | cancelled_order
----+-------------------+-----------------
  2 | ben@example.com   |          (null)
  4 | deniz@example.com |          (null)
  5 | emil@example.com  |             106
  7 | goran@example.com |          (null)
```

The rule for a left join: a filter on the **right** table goes in `on`, a filter on the **left** table goes in `where`. For an inner join both places give the same result, so put the link in `on` and the filter in `where`, for the reader.

### Semi and anti: is there one, is there none

Often you don't want the other table's columns. You only ask whether a partner exists. That is a **semi join**, and you write it with `exists`. "None exists" is an **anti join**:

```sql
select c.id, c.email
from customers c
where not exists (
  select 1
  from orders o
  where o.customer_id = c.id
)
order by c.id;
```

```text
 id |       email
----+-------------------
  7 | goran@example.com
  8 | hana@example.com
```

The inner query is checked for each customer: is there an order with this customer's id? `select 1` is only a habit, because `exists` looks at whether a row comes back and never at its columns.

The names semi and anti don't appear in SQL. They appear in the plan, the database's own description of how it runs a query. On the shop's large copy, with 200,000 customers and 2 million orders, this is the shape:

```text
 Hash Right Anti Join
   Hash Cond: (o.customer_id = c.id)
   ->  Seq Scan on orders o
   ->  Hash
         ->  Seq Scan on customers c
```

Neither form can multiply rows: a customer is in or out. The older way to write an anti join is a left join plus `where o.customer_id is null`. It gives the same rows. Test the **join column**: with `o.id is null` Postgres 18 didn't recognise the pattern and built the whole join before filtering.

> [!NOTE]
> **Coming from mobile or backend:** `exists` is `orders.any { it.customerId == c.id }`. A join is a nested `flatMap`: for each customer, for each matching order, one row.

### Rows multiply when both sides have many

Order 105 has two items and was paid in two parts. Join both to the order, and every item meets every payment:

```sql
select i.product_id, p.id as payment, p.amount_cents
from orders o
join order_items i on i.order_id = o.id
join payments p on p.order_id = o.id
where o.id = 105
order by i.product_id, p.id;
```

```text
 product_id | payment | amount_cents
------------+---------+--------------
          3 |     505 |        10000
          3 |     506 |        19900
          5 |     505 |        10000
          5 |     506 |        19900
```

The customer paid 299.00 and this result holds 598.00. Nothing in the query looks wrong, and no error appears.

```mermaid
flowchart TD
  O["Order 105"] --> I["2 items"]
  O --> P["2 payments"]
  I --> X["2 x 2 = 4 rows"]
  P --> X
```

One "many" per query is safe to sum on its own column. Two independent ones multiply each other. The repair is to bring each side down to **one row per order** first, then join.

## Code examples

### Sum first, then join

What is each order worth, and what was paid? Both sides are grouped before they meet. `group by order_id` makes one row per order, and `with` gives a query a name, so that the main query can use it like a table:

```sql
with item_total as (
  select order_id, sum(quantity * unit_price_cents) as ordered
  from order_items
  group by order_id
), paid as (
  select order_id, sum(amount_cents) as paid
  from payments
  group by order_id
)
select o.id, t.ordered, coalesce(p.paid, 0) as paid
from orders o
join item_total t on t.order_id = o.id
left join paid p on p.order_id = o.id
where o.id in (105, 106, 107)
order by o.id;
```

```text
 id  | ordered | paid
-----+---------+-------
 105 |   29900 | 29900
 106 |   12900 |     0
 107 |    5600 |  5600
```

`paid` needs a left join, because order 106 was cancelled before anybody paid. With an inner join it would vanish, and the list would look complete.

### A full join finds what two lists disagree about

The payment provider sends a file each month. Load it into a table, here `provider_file` with the columns `order_id` and `amount_cents`, and compare it with your own payments, one row per order on both sides:

```sql
with ours as (
  select order_id, sum(amount_cents) as amount
  from payments
  group by order_id
)
select order_id, o.amount as ours, f.amount_cents as theirs
from ours o
full join provider_file f using (order_id)
where o.amount is distinct from f.amount_cents
order by order_id;
```

```text
 order_id |  ours  | theirs
----------+--------+--------
      107 |   5600 |   5000
      108 |  14100 | (null)
      999 | (null) |   1200
```

Three different problems in one list: 107 has a different amount, 108 is missing in the file, 999 is unknown to us. An inner join would show only the first. `using (order_id)` is short for `on o.order_id = f.order_id` and gives a single `order_id` column that is filled from whichever side has it.

### A table joined to itself

"Which products are bought together?" Both sides are `order_items`, under two aliases:

```sql
select a.product_id, b.product_id as with_product,
  count(*) as orders
from order_items a
join order_items b on b.order_id = a.order_id
  and b.product_id > a.product_id
group by a.product_id, b.product_id
order by orders desc, a.product_id, with_product;
```

```text
 product_id | with_product | orders
------------+--------------+--------
          1 |            2 |      1
          1 |            6 |      1
          2 |            6 |      1
          3 |            5 |      1
          4 |            5 |      1
```

The `>` does two jobs. It stops a product from pairing with itself, and it keeps (1, 2) without also showing (2, 1).

### A chain with a gap

Joins run from left to right, and an inner join after a left join can undo it:

```sql
select count(*) as wrong
from customers c
left join orders o on o.customer_id = c.id
join payments p on p.order_id = o.id;
```

```text
 wrong
-------
     9
```

Customers without an order have a null `o.id`. No payment matches null, so the last join drops them. If the first join is a left join because you want everybody, the ones that hang on its result must be left joins too.

### Checking a join before you trust it

Three small queries take a minute. First the grain: is the key unique on the side that shouldn't repeat?

```sql
select order_id, count(*) as payments
from payments
group by order_id
having count(*) > 1;
```

```text
 order_id | payments
----------+----------
      105 |        2
```

One row back means that a join to `payments` can repeat an order. Then compare `count(*)` before and after adding the join. Last, compare a total with the plain `sum` over its own table.

## Pitfalls and interview traps

> [!TRAP]
> **A filter on the right table in `where` turns a left join into an inner join.** `left join orders o ... where o.status = 'new'` loses everybody without a new order. Put it in `on`.

> [!TRAP]
> **Two one-to-many joins in one query.** Items and payments of the same order multiply each other. The list looks normal and the totals are too high. Group each side to one row per key first.

> [!TRAP]
> **`count(*)` after a left join counts lonely rows as 1.** A customer without orders still has a row. Count a column of the right table that can't be null: `count(o.id)`.

> [!TRAP]
> **Null keys drop out quietly.** An event without a customer id matches no customer. In an inner join it is gone, and the total of events no longer agrees with the source.

> [!TRAP]
> **`natural join`.** It joins on every column name that both tables share. Somebody adds `created_at` to both, and the query suddenly returns almost nothing. Always write the columns.

## Interview questions

### Q1. What is the difference between an inner, a left and a full join?

All three put matching rows side by side. They differ in what they do with a row that has no match.

An inner join drops it. A left join keeps every row of the left table and fills the right side with nulls. A full join keeps the unmatched rows of both sides.

I choose by asking what a missing partner means. An order always has a customer, so an inner join is right. A list of all customers with their orders must show those with none, so it's a left join. A full join is for comparing two lists that should be equal, such as our payments against the provider's file: it shows what is missing on either side.

All of them can also repeat rows. Left join doesn't mean "same number of rows as the left table".

### Q2. customers has 8 rows and orders has 10. How many rows can customers left join orders on the customer id return?

If the link is a proper foreign key that is never null, each order matches exactly one customer. So all 10 orders appear once, plus one row for each customer without an order.

If every customer has ordered, that's 10. If all 10 orders belong to one customer, it's 10 plus 7, so 17. The answer is between 10 and 17.

Without any guarantee on the keys the range is wider: at least 8, because every left row stays, and at most 80, if everything matches everything.

I say the keys out loud before I say the number. That's the useful habit in daily work too: which side is unique on the join column? If neither side is, the rows multiply, and I need a reason why that is wanted.

### Q3. What is wrong with this query? It should list all courses with their open bookings.

```sql
select c.title, b.id
from courses c
left join bookings b on b.course_id = c.id
where b.status = 'open';
```

Courses without an open booking are missing. The left join kept them, with nulls or with other bookings on the right. Then `where` threw those rows away, since a null status isn't `'open'`. In effect this is an inner join.

The condition belongs in the join: `left join bookings b on b.course_id = c.id and b.status = 'open'`. Now it decides which bookings match, and every course stays.

My rule is that a filter on the right table of a left join goes in `on`, and a filter on the left table goes in `where`. The exception is `where b.course_id is null`, which is written on purpose to find courses with no match at all.

### Q4. How do you find rows in one table that have no match in another?

My first choice is `not exists` with a subquery that refers to the outer row. It says what I mean, nulls don't break it, and Postgres runs it as an anti join.

A left join with `where o.customer_id is null` gives the same rows. I test the join column there, because Postgres recognises that form, and because a column that may be null in real rows would give false hits.

I avoid `not in (select customer_id from orders)`. One null in that list makes the whole result empty. Before Postgres 19 it also can't become an anti join, so it gets very slow when the list is too big for memory. In a test with 200,000 customers and 2 million orders the anti join needed about two seconds, and the `not in` was cancelled after twenty.

### Q5. When do you use exists and when a join?

If I need columns from the other table, I join. If I only need to know whether something is there, I use `exists`.

The reason is the number of rows. "Customers with a paid order" as a join returns a customer once per paid order. People then add `distinct`, so the database builds all the copies and removes them again. `exists` keeps or drops the customer and never copies.

`exists` and `in` with a subquery usually get the same plan in Postgres, so between those two I choose what reads better. For "none", the answer is different: `not exists` is safe with nulls and `not in` isn't.

Interviewers sometimes ask whether `select 1` inside `exists` is faster than `select *`. It isn't, the columns are never read.

### Q6. A revenue report became too high after somebody added the shipping table. How do you find out why?

I suspect that the new join multiplied rows. An order with two parcels has two shipping rows, so its amount is counted twice.

To prove it I count: rows before the join, rows after it, and `group by order_id having count(*) > 1` on the shipping table. Then I compare the report's total with a plain `sum` over the payments.

`sum(distinct amount)` isn't a repair, because two orders with the same amount become one. The repair is to reduce shipping to one row per order before joining, or to use `exists` if the report only asks whether something was shipped.

Afterwards I'd ask how the wrong number passed. A test order with two parcels and two payments fails at once. I'd also have the report compare its total with the source every day, because a total that is 4% too high looks plausible to everybody.

### Q7. What is a self join? Give an example.

It's a normal join in which both sides are the same table under different aliases. It answers questions about pairs of rows.

The usual example is an employee and the manager, where `manager_id` points into the same table: `from employees e left join employees m on m.id = e.manager_id`. The left join matters, because the person at the top has no manager.

Another is finding pairs, like products bought in the same order: join `order_items` to itself on `order_id` with `b.product_id > a.product_id`. The comparison removes self-pairs and mirror images.

Comparing a row with the one before it used to be done this way too. For that I'd use the window function `lag`, which reads the table once. A self join on "all earlier rows" grows with the square of the group size.

### Q8. Does the order in which I write the joins matter?

For the result of inner joins, no. For speed usually not either: the planner estimates sizes and picks the order itself. By default Postgres plans up to 8 tables of explicit joins freely. Beyond that, the written order starts to matter.

For outer joins the order is part of the meaning. `a left join b` keeps all of `a`, and an inner join added afterwards on a column of `b` throws the unmatched ones out again.

So I write for the reader. I start from the table that defines one row of the result, for example `orders`, then add one table after another and think after each: can this repeat my rows, or remove some? If a plan is bad, I look at wrong row estimates before I start moving joins around.

### Q9. What happens to rows whose join key is null?

They never match, because `null = null` isn't true. In an inner join they disappear. In a left join, rows of the left table with a null key stay, with nulls on the right.

It matters with events. If guests have no `customer_id`, then joining events to customers drops all guest traffic, and a conversion rate can look better than it is. I'd use a left join and show "guest" as its own group with `coalesce(c.country, 'guest')`, or count them separately.

It's possible to join on `is not distinct from`, so that nulls match nulls. I'd be careful: a hundred nulls on one side and a hundred on the other make ten thousand rows. A null usually means "unknown", and two unknown people aren't the same person.

### Q10. A colleague puts all conditions in the on clause of an inner join, another puts all of them in where. Who is right?

For inner joins both give the same result and the same plan in Postgres. It's a question of reading. I put the link between the tables in `on` and the filters in `where`, so a missing link is easy to see.

The old style, `from a, b where a.id = b.a_id`, is legal too. I avoid it because a forgotten condition gives a cross join without any warning. With `join`, Postgres refuses a query that has no `on` or `using`.

As soon as one join is a left join, the choice changes the meaning, so a team that has the habit of "it doesn't matter" will produce a bug there one day. That's the argument I'd use in the review: one clear rule for both cases costs nothing.

### Q11. This join takes minutes on production. Both tables have indexes. What do you look at?

First the plan with `explain (analyze)`, and there the gap between estimated and real rows. If the planner expected 50 rows and got 2 million, it may have chosen a nested loop that runs an index lookup 2 million times.

Then the join condition. If a column is wrapped in a function or a cast, such as `lower(a.email)` or `a.order_id::text`, an ordinary index on that column can't be used.

Then I ask whether the rows have to be joined at all. Grouping 2 million items to one row per order before the join often helps more than an index. And if the query needs most of both tables, a hash join over full scans is the right plan, and an index won't help: then the question is memory, or whether a report should run on this database at 11 in the morning.

### Q12. In a service-oriented system the two tables live in different databases. What replaces the join?

First I'd check whether they really should be apart. If every screen needs orders with customer names, the border may be in the wrong place.

If they must be, there are three ways. The service calls the other one with a **batch** of ids and joins in memory: fine for a page of 50 rows, bad for a report. Or it keeps a small local copy of what it needs, such as id and name, updated by events: fast, but behind by seconds, and somebody has to repair it when an event gets lost. Or reports move to a warehouse that receives both tables, which is the normal answer for analytics.

What gets lost in all three is the foreign key. An order can point to a customer that no longer exists, so the code has to treat a missing partner as normal, like a left join does. I'd count those cases and set an alert on them.

## Problem solving

### Problem 1: Which country buys what

For each country, show how many customers it has, how many orders they placed, and how much was paid. Every country must appear, and the number of customers must be right.

#### Solution

The trap is to join everything and count afterwards. A customer with three orders would count as three. So bring orders and payments down to one row per customer first:

```sql
with paid as (
  select order_id, sum(amount_cents) as cents
  from payments
  group by order_id
), per_customer as (
  select o.customer_id, count(*) as orders,
    coalesce(sum(p.cents), 0) as cents
  from orders o
  left join paid p on p.order_id = o.id
  group by o.customer_id
)
select c.country, count(*) as customers,
  coalesce(sum(x.orders), 0) as orders,
  round(coalesce(sum(x.cents), 0) / 100, 2) as paid_eur
from customers c
left join per_customer x on x.customer_id = c.id
group by c.country
order by paid_eur desc;
```

```text
 country | customers | orders | paid_eur
---------+-----------+--------+----------
 DE      |         3 |      3 |   604.00
 PT      |         2 |      4 |   419.00
 FR      |         2 |      2 |    57.00
 SE      |         1 |      1 |     0.00
```

Each step has one row per something: per order, per customer, per country. Check it: 3 + 2 + 2 + 1 is 8 customers, 3 + 4 + 2 + 1 is 10 orders, and the money adds up to 1,080, which is `sum(amount_cents)` over `payments` divided by 100.

A shorter answer is one big join with `count(distinct c.id)` and `count(distinct o.id)`. It works for the counts. The payments are the only "many" that is summed there, so the sum is right too. The day somebody joins the items as well, it breaks.

### Problem 2: The export that lost its guests

An analyst exports app events with the customer's country. The table has 13 events, the export has 12 lines. Find the reason and repair it.

```sql
select e.id, e.name, c.country
from events e
join customers c on c.id = e.customer_id;
```

#### Solution

Look for events without a partner:

```sql
select e.id, e.name, e.customer_id
from events e
where not exists (
  select 1
  from customers c
  where c.id = e.customer_id
);
```

```text
 id |   name   | customer_id
----+----------+-------------
 13 | app_open |      (null)
```

The event has no customer, because the visitor wasn't signed in. That is a valid state, so a left join with a label is the repair. `group by 1` means "by the first column of the list":

```sql
select coalesce(c.country, 'not signed in') as country,
  count(*) as events
from events e
left join customers c on c.id = e.customer_id
group by 1
order by events desc, country;
```

```text
    country    | events
---------------+--------
 DE            |      4
 FR            |      4
 PT            |      4
 not signed in |      1
```

4 + 4 + 4 + 1 is 13. In a table without a foreign key there could be another cause. Had the event carried an id that isn't in `customers`, it would be an event for a deleted customer, or a copy of the table that is behind. A single label for both would hide that.

## Recap

- A join keeps the pairs that pass a test. The types differ in what they do with rows that have no partner.
- Say the keys first: which side is unique on the join column? That gives you the number of rows.
- In a left join, filters on the right table go in `on`, filters on the left table in `where`.
- Need only "is there one"? Use `exists`. Need "is there none"? Use `not exists`. Neither multiplies rows.
- Two one-to-many joins in one query multiply each other. Group each side to one row per key first.
- A null key matches nothing. Decide where those rows should appear.
- An inner join after a left join can throw out what the left join kept.
- A full join compares two lists and shows what is missing on either side.
- Trust a join after three checks: uniqueness of the key, row count before and after, and the total against its own table.
