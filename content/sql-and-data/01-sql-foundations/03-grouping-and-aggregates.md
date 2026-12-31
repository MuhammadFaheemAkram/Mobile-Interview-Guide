---
title: Grouping and Aggregates
summary: "From rows to groups on a table of nine payments: what may stand in the select list, which count to use, where and having and filter, and why averages of averages lie."
level: core
tags: [sql, group-by, having, aggregates, count, averages, postgres]
checked: 2026-12-30
---

## Overview

Two people in the same meeting show the average order value of the same shop, for the same months. One slide says **135.00 euros**. The other says **121.03**.

```sql
-- slide 1
select avg(total) from order_totals;

-- slide 2
select avg(country_average) from country_report;
```

Both queries run, and both numbers are calculated correctly. The first adds up eight orders and divides by eight. The second takes the average of Germany, the average of France and the average of Portugal, and then averages those three. France has one order and Portugal has four, but in slide 2 they weigh the same.

**Grouping** turns many rows into fewer: all rows with the same value become one row, and an **aggregate** such as `count`, `sum` or `avg` says something about each group. It's the step from "a list of payments" to "revenue per country".

An ORM user meets it as `.group_by()` and `func.sum()`, often copied from an older query. The hard part isn't the syntax. After `group by`, a row means something new, and you have to know what.

Interviewers ask for `where` against `having`, for the different counts, and for a group that should appear with zero. With senior candidates they show two numbers that disagree, and wait.

## How it works under the hood

### From nine rows to three

All output is from Postgres 18. The shop has nine payments:

```sql
select id, order_id, method, amount_cents
from payments
order by method, id;
```

```text
 id  | order_id |  method   | amount_cents
-----+----------+-----------+--------------
 501 |      101 | card      |        15900
 502 |      102 | card      |        24900
 504 |      104 | card      |         8400
 506 |      105 | card      |        19900
 508 |      108 | card      |        14100
 509 |      109 | card      |         3500
 505 |      105 | gift card |        10000
 503 |      103 | paypal    |         5700
 507 |      107 | paypal    |         5600
```

"How much did we take per method?" Rows with the same `method` fall together, and each group becomes one row:

```sql
select method, count(*) as payments,
  sum(amount_cents) as cents
from payments
group by method
order by cents desc;
```

```text
  method   | payments | cents
-----------+----------+-------
 card      |        6 | 86700
 paypal    |        2 | 11300
 gift card |        1 | 10000
```

Check it by eye: two PayPal payments, 5,700 plus 5,600, make 11,300. On an unknown table, do this for one group before you trust the rest.

```mermaid
flowchart TD
  A["9 payments"] --> B["where: keep some rows"]
  B --> C["group by method: 3 groups"]
  C --> D["count and sum per group"]
  D --> E["having: keep some groups"]
```

### What may stand in the select list

After grouping, one row stands for many. A column that differs inside the group has no single value any more:

```sql
select method, order_id, sum(amount_cents)
from payments
group by method;
```

```text
ERROR:  column "payments.order_id" must appear in the GROUP BY clause
  or be used in an aggregate function
LINE 1: select method, order_id, sum(amount_cents)
                       ^
```

The database asks: which of the six order ids of `card` should I print? You have three honest answers: group by it too, wrap it in an aggregate, or leave it out.

There is one useful exception. If you group by a table's **primary key**, you may select its other columns, because the key decides them. `group by c.id` allows `c.email`. Not every engine knows this rule. There you list both.

Two more facts about groups:

- Null forms a group of its own. All rows without a category end up together.
- `group by a, b` makes one group per **pair** that occurs. Pairs that don't occur aren't shown as zero.

### where, having and filter

Three clauses remove something, each at another moment:

| Clause | Works on | Example |
| --- | --- | --- |
| `where` | Rows, before grouping | Only card payments |
| `having` | Groups, after grouping | Only groups over 100 euros |
| `filter` | Rows, for one aggregate only | Count cards next to a full total |

An aggregate in `where` can't work, since there are no groups yet:

```sql
select order_id, count(*) as parts
from payments
where count(*) > 1
group by order_id;
```

```text
ERROR:  aggregate functions are not allowed in WHERE
LINE 3: where count(*) > 1
              ^
```

With `having` it's the question "which orders were paid in more than one part":

```sql
select order_id, count(*) as parts
from payments
group by order_id
having count(*) > 1;
```

```text
 order_id | parts
----------+-------
      105 |     2
```

`filter` answers several questions in one pass over the table:

```sql
select count(*) as all_orders,
  count(*) filter (where status = 'cancelled') as cancelled,
  count(*) filter (where status = 'new') as unpaid
from orders;
```

```text
 all_orders | cancelled | unpaid
------------+-----------+--------
         10 |         1 |      1
```

Not every engine has `filter`; SQL Server, for one, doesn't. There you write `sum(case when status = 'cancelled' then 1 else 0 end)`, which works everywhere.

### Which count, and what happens to nulls

```sql
select count(*) as all_rows,
  count(category) as with_value,
  count(distinct category) as different
from products;
```

```text
 all_rows | with_value | different
----------+------------+-----------
        6 |          5 |         2
```

`count(*)` counts rows. `count(column)` counts rows where the column isn't null. `count(distinct column)` counts different values, and null isn't one of them.

The other aggregates skip nulls too. `avg(rating)` over the ratings 5, 3 and null is 4, because it divides by two. Whether that's right depends on what a missing rating means. If it should count as zero, write `avg(coalesce(rating, 0))`, and say so in the column name.

And an aggregate over **no rows** isn't always zero:

```sql
select count(*), sum(amount_cents), max(amount_cents)
from payments
where paid_at < '2020-01-01';
```

```text
 count |  sum   |  max
-------+--------+--------
     0 | (null) | (null)
```

`count` gives 0, `sum` gives null. Without `group by` you get one row. With `group by method` the same query gives no row at all, because there are no groups.

### Every result has a grain

The **grain** is the answer to "one row per what?". The table `payments` has one row per payment. Order 105 was paid in two parts, so "average payment" and "average order" are different numbers:

```sql
with order_totals as (
  select order_id, sum(amount_cents) as cents
  from payments
  group by order_id
)
select
  (select round(avg(amount_cents) / 100, 2)
   from payments) as per_payment,
  (select round(avg(cents) / 100, 2)
   from order_totals) as per_order;
```

```text
 per_payment | per_order
-------------+-----------
      120.00 |    135.00
```

1,080 euros divided by nine payments, or by eight orders. When a number surprises you, first ask what one row was at the moment of the division.

Grouping twice is normal: once to reach the grain you need, once to calculate over it. An aggregate can't be nested directly, so `max(count(*))` is an error. The first step goes in a CTE or a subquery.

### Averages don't add up

Back to the two slides. This is the country report behind the second one:

```sql
select c.country, count(*) as orders,
  round(avg(t.cents) / 100, 2) as average,
  round(sum(t.cents) / 100.0, 2) as revenue
from (
  select order_id, sum(amount_cents) as cents
  from payments
  group by order_id
) t
join orders o on o.id = t.order_id
join customers c on c.id = o.customer_id
group by c.country
order by c.country;
```

```text
 country | orders | average | revenue
---------+--------+---------+---------
 DE      |      3 |  201.33 |  604.00
 FR      |      1 |   57.00 |   57.00
 PT      |      4 |  104.75 |  419.00
```

(201.33 + 57.00 + 104.75) / 3 is 121.03. The right way back to the total is through the parts: 1,080 of revenue divided by 8 orders is 135.00.

Sums and counts can be added up again. Such numbers are called **additive**. Averages, percentages, medians and distinct counts can't:

- For an average, store the sum **and** the count.
- For a rate, store both numbers of the fraction.
- For distinct users, seven daily numbers don't give a weekly one, since the same person comes on Monday and Tuesday.

> [!SENIOR]
> Offer the design consequence before you are asked: a daily summary table should hold sums and counts, never finished averages. Anyone can then roll it up by week, country or method and get the right number. For distinct counts say that it needs the raw data again, or a mergeable estimate such as HyperLogLog.

## Code examples

### Groups that should show zero

`group by` can only show groups that exist in the rows. Hana and Goran never ordered, so a count over `orders` can't mention them. Start from the table that has everybody:

```sql
select c.id, c.email, count(o.id) as orders
from customers c
left join orders o on o.customer_id = c.id
group by c.id
having count(o.id) <> 1
order by orders desc, c.id;
```

```text
 id |       email       | orders
----+-------------------+--------
  1 | ana@example.com   |      3
  2 | ben@example.com   |      2
  3 | chloe@example.com |      2
  7 | goran@example.com |      0
  8 | hana@example.com  |      0
```

`count(o.id)` and not `count(*)`: the left join gives Hana one row full of nulls, and `count(*)` would count it. The `having` line is only there to keep the output short: it hides the three customers with exactly one order.

### Divide by whom?

"How many orders does a customer place?" Here are two answers from the same data:

```sql
select
  round(count(*) * 1.0 / count(distinct customer_id), 2)
    as per_buyer,
  round(count(*) * 1.0 / (select count(*) from customers), 2)
    as per_customer
from orders;
```

```text
 per_buyer | per_customer
-----------+--------------
      1.67 |         1.25
```

Ten orders by six buyers, or by eight registered customers. Neither is wrong. A report without the denominator in its name will start a discussion later. The `* 1.0` avoids integer division, which would give 1 and 1.

### A percentage per group

```sql
select method,
  round(100.0 * sum(amount_cents)
    / (select sum(amount_cents) from payments), 1) as pct
from payments
group by method
order by pct desc;
```

```text
  method   | pct
-----------+------
 card      | 80.3
 paypal    | 10.5
 gift card |  9.3
```

The parts add up to 100.1 because each one was rounded. The query in brackets gives one value, the grand total, and is calculated once. If you add a `where` to the outer query, add it to the subquery as well, or the shares no longer add up to 100. A window function avoids the repetition: `sum(sum(amount_cents)) over ()`.

### Average or median

One large order pulls an average up. The median, the value in the middle, hardly moves. In Postgres it is `percentile_cont(0.5)`: 0.5 means halfway, and `within group` says which values to sort:

```sql
select round(avg(amount_cents)) as average,
  percentile_cont(0.5) within group (order by amount_cents)
    as median,
  max(amount_cents) as biggest
from payments;
```

```text
 average | median | biggest
---------+--------+---------
   12000 |  10000 |   24900
```

For order values, waiting times and response times, ask for the median and a high percentile such as 95, and show the average only next to them. `percentile_cont` interpolates between two values when the count is even. `percentile_disc` returns a value that really occurs.

### What it costs

Grouping 2 million orders by customer, on the shop's large copy, in a small container:

```text
 HashAggregate (actual rows=181686.00 loops=1)
   Group Key: customer_id
   Batches: 5  Memory Usage: 8249kB  Disk Usage: 11920kB
   ->  Seq Scan on orders (actual rows=2000000.00 loops=1)
```

Postgres keeps a hash table with one entry per group. The size depends on the number of **groups**, not of rows. This one didn't fit into the memory for one operation (`work_mem`, 4 MB by default, doubled for hash tables), so part of it went to disk. With `work_mem` at 64 MB the disk line was gone.

If the rows arrive already sorted by the group key, for example from an index, Postgres can finish one group after another and needs almost no memory. The plan then says `GroupAggregate`.

## Pitfalls and interview traps

> [!TRAP]
> **An average of averages.** Groups of different size count the same. Go back to sums and counts, and divide once at the end.

> [!TRAP]
> **`count(*)` after a left join.** The row full of nulls is counted, so a customer without orders shows 1. Count the key of the right table.

> [!TRAP]
> **`sum` over nothing is null, not 0.** The total then turns every later addition into null. Use `coalesce(sum(x), 0)` where zero is the true answer.

> [!TRAP]
> **Adding up distinct counts.** Daily active users of seven days don't sum to weekly active users. Count again over the week.

> [!TRAP]
> **`having` as a second `where`.** `having country = 'DE'` groups all countries first and throws most of them away. A condition on single rows belongs in `where`. Postgres often moves it for you, other engines and other readers may not.

## Interview questions

### Q1. What is the difference between where and having?

`where` filters rows before they're grouped. `having` filters groups after the aggregates are calculated.

"Customers who spent more than 100 euros by card" needs both. "By card" is about a single payment, so it goes in `where`. "More than 100 euros" is about the sum of a group, so it goes in `having`.

A condition on the group key itself would work in either place. I put it in `where`, because fewer rows then reach the grouping, and because it tells the reader that this is about rows. Postgres can usually move such a condition by itself, but I don't want to depend on that.

There's a third one worth naming: `filter (where ...)` on a single aggregate. It limits one count or sum and leaves the others alone.

### Q2. Explain count(*), count(column) and count(distinct column).

`count(*)` counts rows, whatever is in them. `count(column)` counts rows where that column isn't null. `count(distinct column)` counts the different values, again without null.

For six products with the categories clothing, clothing, camping, camping, camping and null, that gives 6, 5 and 2.

The difference bites after a left join. A customer without orders still has one row, so `count(*)` says 1 and `count(orders.id)` says 0.

On speed: `count(1)` isn't faster than `count(*)` in Postgres. `count(distinct ...)` is the expensive one, because the database must sort or hash the values. For a dashboard over billions of rows I'd ask whether an estimate with a small error is good enough, which warehouses offer as an approximate count.

### Q3. Why does this query fail, and how would you fix it?

```sql
select author_id, title, max(published_at)
from articles
group by author_id;
```

`title` isn't in the `group by` and isn't inside an aggregate. An author has many titles, and the database can't know which one to print. Postgres refuses.

Adding `title` to the `group by` removes the error and answers a different question: one row per author **and title**. `max(title)` runs too, and gives the last title in the alphabet next to the newest date, so the two values may come from different articles.

What the author wanted is probably "the newest article of each author". That isn't an aggregate, it's picking one row per group. In Postgres I'd use `distinct on (author_id)` with `order by author_id, published_at desc`, or `row_number()` in a subquery, which works in every engine.

MySQL ran such queries for years and returned any title. That's worse than an error.

### Q4. The average per country is 200, 60 and 100. Is the overall average 120?

Only if every country has the same number of orders, or by luck. The average of averages gives a country with one order the same weight as a country with ten thousand.

To get the real number I need the sums and the counts: total revenue divided by total orders. If I only have averages and counts, I can rebuild it as a weighted average: each average times its count, added up, divided by the sum of the counts. With averages alone it can't be recovered.

That's why I don't store finished averages in a summary table. I store the sum and the count next to each other, and divide in the last step, in the query or the dashboard.

The same goes for percentages, conversion rates and percentiles. A percentile can't even be repaired with weights: it needs the raw values or a mergeable sketch.

### Q5. How do you show groups with a count of zero?

`group by` only sees rows that exist, so a day without sales or a customer without orders can't appear. I start from a list of everything that should appear and left join the facts to it.

For customers that's the customers table. For days it's `generate_series`, or a calendar table, which many teams keep anyway because it also knows weekends and holidays.

Then two details. I count a column of the right table, `count(o.id)`, so an empty partner gives 0. And a filter on the right table goes in the `on` clause, otherwise the empty groups disappear again.

For sums I add `coalesce(sum(...), 0)`. A chart with missing days is worse than it looks, since the line is drawn straight across the gap and hides the outage.

### Q6. What does sum return if no row matches?

Null. `count` returns 0, but `sum`, `avg`, `min` and `max` return null over zero rows. The database doesn't claim that the total is 0, because there was nothing to add.

There is a second difference. Without `group by`, the query returns one row that contains the null. With `group by`, it returns no row at all. Client code has to handle both: a null value and an empty list.

I use `coalesce(sum(amount), 0)` for money, where "nothing sold" really is zero. For an average I leave the null, because the average of nothing isn't zero, and a chart should show a gap there.

The bug I'd look for is `revenue - refunds`: a month without refunds gives null, and the revenue is gone from the report.

### Q7. How do you count several conditions in one query?

With conditional aggregation: one pass over the table, one aggregate per condition. In Postgres that's `count(*) filter (where status = 'cancelled')`. In engines without `filter` it's `sum(case when status = 'cancelled' then 1 else 0 end)`.

A dashboard that sends five queries reads the table five times, and the five numbers come from slightly different moments. One query gives numbers that agree with each other.

A common mistake is `count(case when status = 'cancelled' then 1 else 0 end)`. It counts every row, since 0 isn't null either. For `count` you leave the `else` away.

The limit is selectivity. If each condition matches a handful of rows and has an index, five small queries can be faster than one scan of everything.

### Q8. Weekly active users is lower than the sum of the daily numbers. A manager thinks it's a bug. What do you say?

It's correct. A person who opens the app on Monday and on Thursday is one user in each daily number, and still one user for the week. The sum counts them twice.

I'd show it with three users and two days on a whiteboard. Then I'd say which question each number answers: the daily ones say how busy a day was, the weekly one says how many people we reached.

Technically, a distinct count can't be added up over time, country or platform. A user with a phone and a tablet is in both platform numbers as well. So each level has to be counted from the raw events, or from a table with one row per user and day.

If that gets too expensive, there are sketches such as HyperLogLog. They can be merged, at the price of a typical error of one or two percent. Snowflake, for example, gives 1.6% as its average.

### Q9. Average response time is 180 ms and users complain. What do you look at?

I'd stop looking at the average. If 97% of the calls take 50 ms and 3% take more than 4 seconds, the average is about 180 ms, and no single call was like that.

I ask for the median, the 95th and the 99th percentile. In Postgres that's `percentile_cont(array[0.5, 0.95, 0.99]) within group (order by duration_ms)`, grouped by endpoint. Often one endpoint or one large customer makes the tail.

Then I count per user and not per call. Somebody who makes 50 calls per session, of which 3% are slow, meets at least one slow call in most sessions.

I'm careful when percentiles are combined. The average of the 95th percentiles of ten servers isn't the 95th percentile of the service. That needs the raw values or histograms that can be added.

### Q10. A group by over a large table is slow. What are your options?

First I read the plan. If the scan takes the time, I need fewer rows: a date filter with an index or a partition, or an index that contains all the columns the query needs.

If the aggregate itself spills to disk, the plan says so. Then more `work_mem` for this session helps, or fewer groups. I'd set it for the one report and not for the whole server, because each sort or hash of each connection may use that much.

If the same report runs every minute, I'd stop calculating it from zero. A summary table per day with sums and counts, or a materialized view, turns millions of rows into hundreds. The price is freshness and one more thing that can go wrong.

And if people want free analysis over years of data, the shop's row-based database is the wrong place. A columnar engine reads only the two columns it needs.

### Q11. Two teams report different revenue for March. Both queries look reasonable. How do you settle it?

I don't start by reading 200 lines of SQL. I first compare definitions: before or after refunds, with or without cancelled orders, tax in or out, the date of the order or of the payment, and which time zone ends the month.

Then I bring both to the same grain, one row per order, and full join the two lists. The orders that are only on one side, or have different amounts, usually fall into two or three groups, and each group is one difference in the definition.

At the end, somebody from the business decides which definition is "revenue", and it gets written down in one place that both reports use. If both numbers are needed, they get different names, like gross and net.

I'd resist repairing one query until the numbers match by accident. Next month they won't.

### Q12. How do you find duplicates with SQL, and what do you do before you delete them?

I group by the columns that should be unique and keep the groups with more than one row: `select lower(trim(email)), count(*) from customers group by 1 having count(*) > 1`. The `lower` and `trim` are there because duplicates often differ only in case or a space.

Before deleting I look at real pairs. Maybe they aren't duplicates, only two people with one family address. Then I check what points to them: orders of both customers have to move to the one that stays, in the same transaction.

I keep a rule for which row wins, for example the oldest id, and I save the removed rows in a table first.

The last step is the one people forget: a unique index on the same expression, `lower(trim(email))`, so the problem can't return. Creating it also proves that the clean-up is complete, because it fails if one duplicate is left.

## Problem solving

### Problem 1: Repair the refund report

This report should show, per payment method, the money taken and the money given back. The result has a hole in it. Find two faults.

```sql
select p.method,
  sum(p.amount_cents) as taken,
  sum(r.amount_cents) as refunded,
  sum(p.amount_cents) - sum(r.amount_cents) as net
from payments p
left join refunds r on r.payment_id = p.id
group by p.method
order by p.method;
```

```text
  method   | taken | refunded |  net
-----------+-------+----------+--------
 card      | 86700 |    24900 |  61800
 gift card | 10000 |   (null) | (null)
 paypal    | 11300 |     1400 |   9900
```

#### Solution

The visible fault is the null. Gift cards have no refund, so `sum` over nothing is null, and the subtraction loses the 10,000.

The hidden fault doesn't show with this data. A payment can have **several** refunds. Then the left join repeats the payment, and its amount is counted once per refund. So bring the refunds to one row per payment first:

```sql
with back as (
  select payment_id, sum(amount_cents) as cents
  from refunds
  group by payment_id
)
select p.method,
  sum(p.amount_cents) as taken,
  coalesce(sum(b.cents), 0) as refunded,
  sum(p.amount_cents) - coalesce(sum(b.cents), 0) as net
from payments p
left join back b on b.payment_id = p.id
group by p.method
order by p.method;
```

```text
  method   | taken | refunded |  net
-----------+-------+----------+-------
 card      | 86700 |    24900 | 61800
 gift card | 10000 |        0 | 10000
 paypal    | 11300 |     1400 |  9900
```

Test it with a payment that has two partial refunds. That one row makes the first version fail.

### Problem 2: How many customers placed one order, two orders, three orders?

Return a small table with the number of orders and how many customers have that many, including those with none.

#### Solution

The word "many" appears twice, so group twice. First orders per customer, then customers per number of orders:

```sql
with per_customer as (
  select c.id, count(o.id) as orders
  from customers c
  left join orders o on o.customer_id = c.id
  group by c.id
)
select orders, count(*) as customers
from per_customer
group by orders
order by orders;
```

```text
 orders | customers
--------+-----------
      0 |         2
      1 |         3
      2 |         2
      3 |         1
```

Check both ways: 2 + 3 + 2 + 1 is 8 customers, and 0×2 + 1×3 + 2×2 + 3×1 is 10 orders. Such a distribution says more than "1.25 orders per customer": a quarter of the customers never bought at all.

## Recap

- After `group by`, a row means something new. Say its grain: one row per what?
- The select list may hold group keys, aggregates, and columns that a grouped primary key decides.
- `where` filters rows, `having` filters groups, `filter` limits one aggregate.
- `count(*)` counts rows, `count(x)` values, `count(distinct x)` different values. Nulls are skipped.
- `sum` over no rows is null. `group by` over no rows gives no rows.
- Never average averages. Keep sums and counts, divide last.
- Distinct counts and percentiles can't be added up over days or countries.
- Groups with zero need a full list on the left side of a left join.
- Name the denominator: per buyer or per customer, per payment or per order.
