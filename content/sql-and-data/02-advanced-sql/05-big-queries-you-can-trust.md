---
title: Big Queries You Can Trust
summary: "Why a total doubles without an error, what the grain of a query is, how to prove a number with small check queries, and how to review 120 lines of SQL that somebody else wrote."
level: senior
tags: [sql, grain, fan-out, data-quality, code-review, testing]
checked: 2026-12-30
---

## Overview

A pull request adds the payment method to the monthly sales report. One line in the `from` part is new:

```diff
 from orders o
 join order_items i on i.order_id = o.id
+join payments p on p.order_id = o.id
```

Sales of March go from 848.00 to 1,147.00 euros. April stays the same. The query runs without an error, and a colleague writes "nice month" under the pull request.

Nothing was sold. One order, number 105, was paid in **two parts**, by gift card and by card. The join finds two payments for it, so its items appear twice. All other orders have one payment, and for them the join does no harm. That is why the mistake looks like good news and not like a mistake.

SQL doesn't warn you about this. A wrong program often crashes. A wrong query returns a clean table with a plausible number. So a long query needs two things that its author has to add: a clear statement of **what one row means** at each step, and small checks that would fail if it weren't true.

Interviewers who hire for data work like to ask: "How do you know that the number is right?" "I would test it" is too little. This page gives a better answer.

## One row per what?

### Grain

The **grain** of a table or a step is the sentence "one row per ...". It is the most useful sentence you can write about a query.

| Table | One row per | Key |
| --- | --- | --- |
| `orders` | order | `id` |
| `order_items` | product in an order | `order_id, product_id` |
| `payments` | payment, several for one order | `id` |
| `refunds` | refund, several for one payment | `id` |

A join is safe for sums if the table you add has **at most one row** for each row you have. From `order_items` to `products`: safe, a line has one product. From `orders` to `payments`: not safe, even if 99% of the orders have one payment today.

Adding a table with many rows per key changes the grain. That can be what you want, but then a sum over the old columns counts some rows twice. This is called **fan-out**.

### How the total doubled

Order 105 after both joins:

```text
 order | product | item value | payment |  paid
-------+---------+------------+---------+-------
   105 |       3 |      22900 |     505 | 10000
   105 |       3 |      22900 |     506 | 19900
   105 |       5 |       7000 |     505 | 10000
   105 |       5 |       7000 |     506 | 19900
```

Two items times two payments are four rows. The order is worth 299.00, and so were its payments. Both sums over these four rows give 598.00. Items and payments have nothing to do with each other. They only share the order, so SQL builds every pair.

Order 101 shows that the damage isn't the same on both sides. It has two items and one payment: the item sum is right, and the paid sum is doubled.

A quick way to see where it happens is to count rows after each join. For the paid and shipped orders:

```text
    step    | rows | orders
------------+------+--------
 orders     |    8 |      8
 + items    |   13 |      8
 + payments |   15 |      8
```

From 8 to 13 is expected: now it is one row per item. From 13 to 15 is not: a payment method shouldn't create items.

### Why `distinct` is not the cure

The next idea in the pull request is often `sum(distinct item_value)`. For March it gives 848.00, which is correct. For April too: 232.00. Everybody is happy.

It is luck. `distinct` works on **values**, not on rows. For the two months together, the same expression gives 904.00 in place of 1,080.00. Two jackets for 129.00 each were sold, one in March and one in April, and `distinct` keeps one of them. The same goes for two head torches and two maps.

### Aggregate first, then join

The cure is to bring each table to the grain of the result **before** the join. The result here is one row per order:

```sql
create view order_facts as
with item_totals as (       -- one row per order
  select
    order_id,
    sum(quantity * unit_price_cents) as items_cents
  from order_items
  group by order_id
),
payment_totals as (         -- one row per order
  select order_id, sum(amount_cents) as paid_cents
  from payments
  group by order_id
),
refund_totals as (          -- one row per order
  select p.order_id, sum(r.amount_cents) as refunded_cents
  from refunds r
  join payments p on p.id = r.payment_id
  group by p.order_id
)
select                      -- one row per order
  o.id as order_id,
  o.customer_id,
  o.status,
  o.placed_at,
  coalesce(i.items_cents, 0) as items_cents,
  coalesce(p.paid_cents, 0) as paid_cents,
  coalesce(r.refunded_cents, 0) as refunded_cents
from orders o
left join item_totals i on i.order_id = o.id
left join payment_totals p on p.order_id = o.id
left join refund_totals r on r.order_id = o.id;
```

```mermaid
flowchart TD
  A["order_items: per product"] --> D["item_totals: per order"]
  B["payments: per payment"] --> E["payment_totals: per order"]
  D --> F["order_facts: per order"]
  E --> F
```

Now every join in the last step is one to one. For paid and shipped orders, the totals of March and April are 848.00 and 232.00 again, and you can add shipments or returns tomorrow in the same way.

What about the payment method that started it? An order can have several, so "the method of an order" doesn't exist. Either show a list, `string_agg(distinct method, ', ')` in the payments step. Or change the question to "money received per method", which has the grain of payments and doesn't need the items at all.

If you only want to know **whether** a row exists, don't join. `where exists (select 1 from refunds ...)` can't multiply anything.

### Rows that disappear

Fan-out makes numbers too large. The opposite is as quiet:

- An inner `join` drops rows without a partner. Orders without a payment vanish from the report.
- `where category <> 'camping'` drops products without a category, because null compared with anything isn't true.
- A filter on the right table of a `left join`, placed in `where`, turns it into an inner join.

So a check needs both directions: nothing twice, and nothing lost.

## Checks you can write as queries

### Is the grain true?

The sentence "one row per order" is a claim. This query tests it and should return **no rows**:

```sql
select order_id, count(*) as copies
from order_facts
group by order_id
having count(*) > 1;
```

Run the same thing on every table **before** you join it, on the columns of the join. For `payments` it answers at once:

```text
 order_id | copies
----------+--------
      105 |      2
```

That is the bug of the opening, found without reading the report.

### Does it add up to the source?

Compare the result with the simplest possible query on the raw table, a sum without a join. If the two differ, something was doubled or lost on the way.

Put all checks in one query with one line per rule, so that anybody can run it:

```sql
select 'order twice' as check, count(*) as bad
from (
  select order_id from order_facts
  group by order_id having count(*) > 1
) d
union all
select 'order missing', count(*)
from orders o
where not exists (
  select 1 from order_facts f where f.order_id = o.id
)
union all
select 'paid total differs', count(*)
from (select sum(paid_cents) as total from order_facts) f
cross join (select sum(amount_cents) as total from payments) p
where f.total is distinct from p.total
union all
select 'refund above payment', count(*)
from order_facts
where refunded_cents > paid_cents;
```

```text
        check         | bad
----------------------+-----
 order twice          |   0
 order missing        |   0
 paid total differs   |   0
 refund above payment |   0
```

Zero bad rows everywhere is what you want to see. Add the same line for the sum of the items: in the opening, that was the sum that doubled. The last rule is about the business and not about SQL. Such rules find errors that no technical check sees.

### What did my change do?

When you change an existing query, the most useful check is a comparison of old and new. Save both as views and show only the differences:

```sql
select
  month,
  o.sales as before,
  n.sales as after,
  n.sales - o.sales as diff
from sales_old o
full join sales_new n using (month)
where o.sales is distinct from n.sales;
```

For a pull request that repairs the report, it returns one line:

```text
   month    | before | after |  diff
------------+--------+-------+--------
 2026-03-01 | 114700 | 84800 | -29900
```

299.00 is exactly order 105. A `full join` also shows months that exist on one side only. If you can **explain each line** of this output, the change is ready. If a refactoring should change nothing, the output must be empty.

> [!SENIOR]
> Put this output into the pull request. "Totals before and after, with the reason for each difference" lets a reviewer judge the effect without running anything. A comment like "nice month" then has to face the reason.

### A test with the nasty case

Checks on real data find what is wrong today. A test with invented rows protects the rule. Choose the rows so that a wrong join **must** show: an order with two items **and** two payments, and an order with none.

```python
SEED = """
insert into customers values (1, 'a@example.com', 'PT', now());
insert into products values
  (1, 'Map', null, 1200), (2, 'Tent', 'camping', 24900);
insert into orders values
  (1, 1, 'paid', now()), (2, 1, 'new', now());
insert into order_items values
  (1, 1, 2, 1200), (1, 2, 1, 20000), (2, 1, 1, 1200);
insert into payments values
  (1, 1, 10000, 'gift card', now()), (2, 1, 12400, 'card', now());
"""


def test_two_items_and_two_payments_do_not_multiply():
    with psycopg.connect(os.environ["TEST_DATABASE_URL"]) as db:
        db.execute(SEED)
        rows = db.execute(
            "select order_id, items_cents, paid_cents"
            " from order_facts order by order_id"
        ).fetchall()
        db.rollback()

    assert rows == [(1, 22400, 22400), (2, 1200, 0)]
```

Against a version with direct joins, the first order comes back as 44,800 and the test fails. With one item and one payment per order, the same test would pass on the broken query. Use an empty test database with the tables and the view in it, never the real one.

## Writing SQL that others can check

- **One job per CTE, and its grain in a comment.** Read, clean, aggregate, join, in this order.
- **Names that say the unit and the filter:** `paid_cents`, `orders_shipped`, not `total` or `val2`.
- **Filters at the first possible step**, once. A rule like "cancelled orders don't count" that stands in three places will be changed in two.
- **Every column with its table alias** as soon as there is a join. It also protects against a column name that silently means another table.
- **No `select *`** in the final step. A new column in a source table shouldn't change your report.
- **Comments for reasons:** `-- gift cards count as payment, decided with finance`. The code already says what it does.

Short isn't the goal. Four CTEs of ten lines are easier to check than one clever block of twenty. In Postgres, a CTE that is used once is normally merged into the query, so the clear form costs nothing. One that is used twice is calculated once and kept, and then outer filters don't reach into it. If it's slow, the plan will show that.

> [!NOTE]
> **Coming from mobile or backend:** treat a CTE like a small function with a return type. The grain is the type. You wouldn't merge a function that sometimes returns a list and sometimes a single value.

## Reviewing somebody's 120 lines

Don't start at line 1 and check commas. Go in this order:

1. **The question.** What should this number say, and who uses it? Without that, nobody can call it right or wrong.
2. **The last `select`.** One row per what? Is that the grain that the reader needs?
3. **The steps.** Write the grain next to each CTE. If you can't, ask the author.
4. **Each join.** Can the right side have two rows for one key? Can it have none? Is there a unique constraint that proves it?
5. **Each `where`.** Nulls, statuses that aren't in the list, borders of dates, time zone.
6. **Each aggregate.** What does it count: rows, or things? Is an average an average of averages?
7. **The numbers.** Totals before and after, the check queries, one customer calculated by hand.
8. **The plan**, if it runs often or on a large table.

Steps 1 to 4 find most errors that change totals, and you only need the query and the table definitions.

Taking one customer by hand sounds old-fashioned, and it works. Choose somebody with several orders, a refund and a split payment, not the first row in the table.

## Pitfalls and interview traps

> [!TRAP]
> **"It has one row per order, I looked."** You looked at today's rows. If no unique constraint promises it, a second row can come any day. Test the key, don't look at it.

> [!TRAP]
> **`distinct` or `group by` over all columns to remove copies.** It hides the join that made them, and real rows with equal values disappear with the copies.

> [!TRAP]
> **`count(*)` after a join counts pairs.** "Orders per customer" becomes "items per customer". Use `count(distinct o.id)`, or better, count before you join.

> [!TRAP]
> **An average after a fan-out.** On Tarn's data, the average order value is 135.00. Joined to the items first, it says 140.00: orders with more items count more often. Averages hide it better than sums, because the size looks right.

> [!TRAP]
> **The green check that checks nothing.** Comparing a result with a copy of the same query proves only that the copy is equal. Compare with a simpler path, or with a number from another system.

## Interview questions

### Q1. What is the grain of a table, and why do you care?

The grain says what one row stands for: one row per order, per item in an order, per customer and day. I try to say it in one sentence, and then I check that the key in that sentence is really unique.

It matters because every aggregate depends on it. If I sum an order's total in a table with one row per item, orders with three items count three times.

It also tells me which joins are safe. If I join a table that has at most one row for each of mine, the grain stays. If it can have more, the grain changes, and sums over my old columns count some rows several times.

When I write a long query, I put the grain in a comment at each step. When I review one, missing grain is my first question. In interviews I ask it before I write: "One row per customer and month, is that what you want?"

### Q2. After somebody added a join, revenue went up by 8%. How do you find out why?

I suspect fan-out: the new table has more than one row for some keys.

First I count rows and distinct orders before and after the join. If the rows go up and the orders don't, it's confirmed. Then I look at the new table alone: `group by` the join column, `having count(*) > 1`. That shows which keys are repeated.

I take one of them and look at all its rows, to understand whether the repetition is real, like a split payment, or bad data, like a file loaded twice.

If it's real, I aggregate the table to one row per key before the join, or use `exists` if I only need to know whether there is a match. If it's bad data, I fix the load and add a unique constraint or a test.

I don't use `distinct`. It might give the right number today, and it removes honest rows with equal values tomorrow.

### Q3. What is wrong with this query? It should show paid and refunded money per customer.

```sql
select
  o.customer_id,
  sum(p.amount_cents) as paid,
  sum(r.amount_cents) as refunded
from orders o
join payments p on p.order_id = o.id
left join refunds r on r.payment_id = p.id
group by o.customer_id;
```

A payment with two partial refunds appears twice, so its amount is added twice. As long as every payment has at most one refund, the numbers are right. The bug sleeps until the first customer gets a second refund.

I'd sum the refunds per payment first, in a CTE with one row per `payment_id`, and left join that. Then each payment is there once.

Two more points. `sum(r.amount_cents)` is null for customers without a refund, so `paid - refunded` is null too, and I'd add `coalesce(..., 0)`. And customers whose orders were never paid are missing because of the inner join. That may be right for "paid money", but I'd ask.

A test for this needs one payment with two refunds. With one refund per payment, it passes.

### Q4. Why is `sum(distinct amount)` dangerous?

It removes equal **values**, not repeated rows. If two different orders cost 129.00, only one is counted.

People reach for it when a join has multiplied rows. For a small sample, the result is often right, because by chance no two amounts are the same. So it passes the review and even a test. With more data, equal prices are normal, and the total is too low. The error grows with the number of sales, which is the worst kind.

`count(distinct order_id)` is different. It works on a key, and counting different keys is exactly what I mean.

The right repair is one level earlier: aggregate each table to the grain of the result before joining. If I really can't change the joins, I can take the amount once per key in a subquery, with `distinct on (order_id)` or `max(amount)` per order, and sum outside.

### Q5. How do you convince yourself and others that a number is right?

I use several independent checks, because each one finds other errors.

First the structure: the result has one row per key, no key is missing, no key is doubled. Then the total: a plain sum on the source table without joins must match. Then a sample: I take two or three difficult customers and calculate them by hand from the raw rows.

After that, I compare with something outside my query: the payment provider's report, last month's number, or a figure that finance knows. It doesn't have to be equal, but I must be able to explain the difference.

And I check whether it is plausible. Average order value of 4,000 euros in a shop that sells socks is wrong, whatever the SQL says.

> [!SENIOR]
> I write down what the number does **not** contain: refunds after the end of the month, orders in other currencies, test accounts. Many disputes about a "wrong" number are about a definition that nobody wrote down.

### Q6. How do you review a 120-line query from a colleague?

I ask what question it answers, and then I read from the end. The last `select` tells me what one row should be.

Then I go through the CTEs and write "one row per ..." next to each. Where I can't, I ask. For each join, I check two things: can there be more than one match, and can there be none? I look for a unique constraint and don't trust the name of the table.

Next come the filters: how null behaves, whether the list of statuses is complete, whether date ranges are half open, and which time zone is used.

I also look at the evidence. The pull request should show totals before and after and explain the difference. If it doesn't, I run that comparison.

Style comes last. I comment on names and structure if they made the review hard, because they'll make the next one hard too. I don't argue about commas: a formatter does that.

### Q7. How do you split a query that has grown to 300 lines?

First I make it safe to change. I save the current result for a fixed period, so that I can compare every step with it.

Then I look for the grains. Usually there are a few natural parts: cleaning a source, one row per order, one row per customer and month, the final presentation. Each becomes a CTE with a clear name and a comment.

If a part is used by other queries too, I move it out: into a view, or into a model in a tool like dbt, with its own tests. Then "one row per order" is written once for everybody.

After each step I compare old and new with a `full join` and expect no differences. If I find a real bug on the way, I don't repair it in the same change. The refactoring keeps the wrong number, and a second, small pull request corrects it with an explanation.

A line limit isn't the goal. A 200-line query with ten clear steps can be fine.

### Q8. How do you test SQL?

On two levels.

**Tests with invented data** check the logic. I create the tables in an empty database, insert a handful of rows, run the query and compare the result exactly. The rows are chosen to break things: an order with two items and two payments, a customer without orders, a null category, an event at midnight. They run in CI with the same database engine as in production, because SQLite treats dates and types differently from Postgres.

**Checks on real data** test the assumptions: the key is unique, a column is never null, every order has a customer, totals match the source. They run after each load, and a failure stops the next step or raises an alert.

The first kind catches my mistakes, the second catches surprises in the data. One without the other leaves a hole.

I don't test that SQL can add. I test the rules that somebody could break.

### Q9. Finance says revenue for March is 84,800, your dashboard says 114,700. What do you do?

I take it seriously, and I don't defend my number.

I compare the definitions first: paid or ordered, with or without tax, refunds subtracted, which date decides the month, which time zone. If they differ, both numbers can be right and need different names.

If the definitions agree, I split the difference: per day, then per order. A `full join` of both lists on the order id shows which orders differ. Usually it's a handful, and one look at them explains it. Here it might be an order with two payments that my join counted twice.

I tell the users early: "The March figure is too high, we're correcting it", before they put it into a presentation.

Then I fix the query, add the check that would have caught it, and look for other reports with the same join.

> [!SENIOR]
> I also ask how long it was wrong and which decisions used it. If the number went to investors or into bonuses, correcting the dashboard isn't enough, and the owner of those decisions must know.

### Q10. A colleague says: "CTEs are slow, write it as one query." How do you answer?

It was partly true in old versions. Before Postgres 12, each CTE was calculated separately and stored, and filters from outside couldn't get in. Since then, a CTE that is used once and has no side effects is merged into the main query, so the plan is the same as with a subquery.

There are still cases where it matters. A CTE that is used twice is calculated once and stored. That is good if it's expensive, and bad if each use needs only a few rows, because the outer filter isn't applied inside. I can control it with `materialized` and `not materialized`.

Other engines behave differently. BigQuery and ClickHouse, for example, normally calculate a CTE again for each use.

So I don't argue from memory. I write the readable form, look at the plan, and change it if the plan shows a problem. Reading time is a cost too: a query that nobody can check will be wrong for longer than it is slow.

### Q11. You join a customer table with "one row per customer" and it works. Why add a check?

Because "works" describes today's data. Without a constraint, nothing stops a second row: a retry of a load, a merge of two systems, a new kind of customer record with a validity period.

When it happens, there is no error. Revenue of those customers doubles. If it's 20 of 50,000 customers, the total moves by a fraction of a percent, and nobody sees it for months.

In an operational database, I'd put a primary key or a unique constraint there, and then the case is closed. In many warehouses, such keys are only documentation and aren't enforced, so I add a test: group by the key, having more than one. It costs one scan per load.

The check belongs to the table and not to my query. Then all queries that join it are protected.

> [!SENIOR]
> I'd make this failure stop the pipeline, not only warn. A report that is late causes one question. A report that is wrong causes a hundred, weeks later.

### Q12. The deadline is in an hour and the query is 150 lines that you didn't write. How do you get the most certainty?

I can't verify everything, so I look where errors are likely and expensive.

Ten minutes for the final `select` and the joins: what is one row, and which joins can multiply? For each suspicious table, I run the `having count(*) > 1` query on the join key.

Ten minutes for totals: compare the main figures with plain sums on the source tables, and with last month.

Ten minutes for one difficult example by hand.

Then I say clearly what I did and what I didn't check: "Revenue matches the payments table to the cent. The split by region depends on a mapping that I haven't verified." I'd rather deliver one figure that I can stand behind than ten with the same weight.

> [!SENIOR]
> And I name the condition under which I wouldn't send it. If the total differs from the source and I can't explain why, the report goes out later, or without that number.

## Problem solving

### Problem 1: Review this query

It should return orders and sales per country and month, for orders that are paid or shipped. Find the problems.

```sql
select
  c.country,
  date_trunc('month', p.paid_at at time zone 'UTC')::date as month,
  count(o.id) as orders,
  sum(i.quantity * i.unit_price_cents) as sales
from orders o
join customers c on c.id = o.customer_id
join order_items i on i.order_id = o.id
left join payments p on p.order_id = o.id
where o.status <> 'cancelled'
group by 1, 2
order by 1, 2;
```

```text
 country |   month    | orders | sales
---------+------------+--------+-------
 DE      | 2026-03-01 |      5 | 84700
 DE      | 2026-04-01 |      1 |  5600
 FR      | 2026-03-01 |      2 |  5700
 FR      | null       |      1 | 24900
 PT      | 2026-03-01 |      4 | 24300
 PT      | 2026-04-01 |      3 | 17600
```

#### Solution

Four findings, the most expensive first:

1. **Fan-out through `payments`.** An order with two payments counts twice. Germany in March shows 847.00, and it is 548.00.
2. **`count(o.id)` counts items**, and items times payments. Germany had 2 orders in March, not 5.
3. **The filter isn't the definition.** "Not cancelled" includes `new` orders, which aren't paid. That is the line without a month. And a status that is invented next year will be included automatically.
4. **Which date is the month?** The query uses the payment's date. "Orders per month" suggests the order's date. Ask, and write the answer in a comment.

With one row per order as the base, all four are easy to repair:

```sql
select
  c.country,
  date_trunc('month', f.placed_at at time zone 'UTC')::date as month,
  count(*) as orders,
  sum(f.items_cents) as sales
from order_facts f
join customers c on c.id = f.customer_id
where f.status in ('paid', 'shipped')
group by 1, 2
order by 1, 2;
```

```text
 country |   month    | orders | sales
---------+------------+--------+-------
 DE      | 2026-03-01 |      2 | 54800
 DE      | 2026-04-01 |      1 |  5600
 FR      | 2026-03-01 |      1 |  5700
 PT      | 2026-03-01 |      2 | 24300
 PT      | 2026-04-01 |      2 | 17600
```

The check: the five lines sum to 1,080.00, the same as `sum(amount_cents)` on `payments`. For this data the two must agree, because every paid or shipped order was paid in full.

## Recap

- Say "one row per ..." for the result, for each table and for each step.
- A join to a table with several rows per key multiplies. The query doesn't fail, the number grows.
- Bring each table to the grain of the result before you join it. Use `exists` when you only need yes or no.
- `sum(distinct ...)` removes equal values, not copies. It is right by luck.
- Three checks for every important result: the key is unique, nothing is missing, the total equals a plain sum on the source.
- For a change, show the differences between old and new, and explain each one.
- Test with an order that has two items and two payments.
- Review from the question to the final `select`, the grain of each step, the joins, the filters, and style last.
