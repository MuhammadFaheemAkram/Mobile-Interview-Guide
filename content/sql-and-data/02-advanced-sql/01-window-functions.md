---
title: Window Functions
summary: "How OVER lets a row see its neighbours: partitions, order and frames, ranks, lag, running totals and moving averages, with the defaults that give wrong numbers."
level: core
tags: [sql, window-functions, postgres, analytics]
checked: 2026-12-30
---

## Overview

A sales chart has a line called "7-day average". For 28 April it says 154.29 euros. The shop sold one head torch that week, for 35.00.

```sql
select
  day,
  avg(total) over (
    order by day
    rows between 6 preceding and current row
  ) as avg_7_days
from daily_sales;
```

The query is valid and most reviewers would read past it. But `rows` counts **rows**, and this small shop has days without a sale, which have no row. The seven rows that end on 28 April begin on 2 March. The line shows an average over eight weeks.

A **window function** calculates a value for each row by looking at other rows around it: the sum of its group, its position, the row before it, everything up to now. `group by` folds many rows into one. A window function keeps every row and adds a column.

The word `over` marks it, and three things inside the brackets say which rows are seen: which group, in what order, and how far to look. The third one is called the **frame**, and most wrong numbers come from there.

Interviewers use window functions as the line between "has written some SQL" and "works with SQL". They ask for a rank, a running total or a difference to the row before. Then they add ties, nulls or missing days, and watch whether you notice.

## How it works under the hood

### The rows stay

The examples use Tarn, a small online shop for outdoor gear, on Postgres 18. `order_totals` is a view with one row per order: the customer, the status, the time and the total in cents.

```sql
create view order_totals as
select
  o.id, o.customer_id, o.status, o.placed_at,
  sum(i.quantity * i.unit_price_cents)::int as total_cents
from orders o
join order_items i on i.order_id = o.id
group by o.id;
```

Five orders of two customers, first grouped, then with a window:

```sql
select customer_id as cust, sum(total_cents) as cust_total
from order_totals
where customer_id in (1, 2)
group by customer_id;
```

```text
 cust | cust_total
------+------------
    1 |      27800
    2 |      30500
```

```sql
select
  customer_id as cust,
  id,
  total_cents as total,
  sum(total_cents) over (partition by customer_id) as cust_total
from order_totals
where customer_id in (1, 2)
order by customer_id, id;
```

```text
 cust | id  | total | cust_total
------+-----+-------+------------
    1 | 101 | 15900 |      27800
    1 | 104 |  8400 |      27800
    1 | 109 |  3500 |      27800
    2 | 102 | 24900 |      30500
    2 | 107 |  5600 |      30500
```

Now each order can be compared with its customer's total in the same row. With `group by` you'd need a second query and a join to get there.

### Partition, order, frame

| Part | Question it answers | If you leave it out |
| --- | --- | --- |
| `partition by` | Which rows belong together? | All rows are one group |
| `order by` | In what order are they seen? | No order, and the whole group is seen |
| Frame | How far does this row look? | Depends on `order by`, see below |

The `order by` inside `over` is only for the calculation. It doesn't promise the order of the output. For that you still write an `order by` at the end of the query.

Add an order, and the same `sum` becomes a running total:

```sql
select
  customer_id as cust,
  id,
  total_cents as total,
  sum(total_cents) over (
    partition by customer_id
    order by placed_at, id
  ) as so_far
from order_totals
where customer_id in (1, 2)
order by customer_id, id;
```

```text
 cust | id  | total | so_far
------+-----+-------+--------
    1 | 101 | 15900 |  15900
    1 | 104 |  8400 |  24300
    1 | 109 |  3500 |  27800
    2 | 102 | 24900 |  24900
    2 | 107 |  5600 |  30500
```

Why did `order by` turn a total into a running total? Because it changed the default frame.

### The frame, drawn

The frame is the part of the partition that the current row looks at. Take four sales. Two of them are on day 2, and the current row is day 5. Three frames all say "1 preceding", and each one means something else:

```text
 day  total |  rows  | range  | groups
------------+--------+--------+--------
   1     10 |   .   |   .    |   .
   2     20 |   .   |   .    |   in
   2     30 |   in  |   .    |   in
   5     40 |  here |  here  |  here
------------+--------+--------+--------
        sum |   70  |   40   |   90
```

- `rows between 1 preceding and current row`: one **row** back, whatever its day is. Which of the two day 2 rows comes last isn't fixed without a tie-breaker.
- `range between 1 preceding and current row`: values from day 4 to day 5. Nothing was sold on day 4.
- `groups between 1 preceding and current row`: one **group of equal values** back, so both rows of day 2.

Rows with the same `order by` value are called **peers**. `rows` ignores peers. `range` and `groups` always take them together.

The defaults, worth knowing by heart:

| You write | Frame you get |
| --- | --- |
| No `order by` | The whole partition |
| With `order by` | `range between unbounded preceding and current row` |

"Current row" in a `range` frame means "up to the **last peer** of this row". To predict a value, find the last row with the same `order by` value and add up everything until there. For the first sale of day 2 that is 10 + 20 + 30:

```text
 day  total | default | rows
------------+---------+------
   1     10 |      10 |   10
   2     20 |      60 |   30
   2     30 |      60 |   60
   5     40 |     100 |  100
```

So both rows of day 2 show 60, and the `rows` column shows the total growing one sale at a time. The jump is right for "total up to the end of this day" and wrong for "total up to this sale". The cure is an order without ties: add the primary key, as `order by placed_at, id` did above.

### Numbers for positions

Order lines sorted by price, with the three ways to number them:

```sql
select
  order_id,
  unit_price_cents as price,
  row_number() over (order by unit_price_cents desc, order_id) as rn,
  rank() over (order by unit_price_cents desc) as rank,
  dense_rank() over (order by unit_price_cents desc) as dense
from order_items
order by price desc, order_id
limit 7;
```

```text
 order_id | price | rn | rank | dense
----------+-------+----+------+-------
      102 | 24900 |  1 |    1 |     1
      110 | 24900 |  2 |    1 |     1
      105 | 22900 |  3 |    3 |     2
      101 | 12900 |  4 |    4 |     3
      106 | 12900 |  5 |    4 |     3
      108 | 12900 |  6 |    4 |     3
      104 |  4900 |  7 |    7 |     4
```

- `row_number`: every row gets its own number. Among ties the order is **arbitrary** unless you add a tie-breaker.
- `rank`: ties share a place, and the next place is skipped. Like two gold medals and no silver.
- `dense_rank`: ties share a place, nothing is skipped. It counts **different values**.

`ntile(4)` cuts the rows into four parts of nearly equal size, for quartiles. `percent_rank` gives the position as a number from 0 to 1.

### Looking at a neighbour

`lag(x)` is the value of `x` one row earlier, and `lead(x)` one row later. How long does Ana, customer 1, wait between orders?

```sql
select
  id,
  placed_at::date as day,
  placed_at::date - lag(placed_at::date) over (
    partition by customer_id
    order by placed_at, id
  ) as gap_days
from orders
where customer_id = 1
order by placed_at;
```

```text
 id  |    day     | gap_days
-----+------------+----------
 101 | 2026-03-02 |     null
 104 | 2026-03-18 |       16
 109 | 2026-04-28 |       41
```

The first row has no neighbour, so the result is null. `lag(x, 1, 0)` would give a default of 0 in its place, and here that would be a lie: there is no gap of zero days.

`first_value` and `last_value` read the ends of the **frame**, not of the partition. `lag`, `lead` and the ranking functions ignore the frame.

### When windows are calculated

```mermaid
flowchart TD
  A["FROM, JOIN, WHERE"] --> B["GROUP BY, HAVING"]
  B --> C["Window functions"]
  C --> D["DISTINCT, ORDER BY, LIMIT"]
```

This order has three results that come up in interviews:

- A window sees only rows that survived `where`. Filter to April, and `lag` on the first row of April is null, although March exists.
- You can't filter on a window in the same query. Postgres says `window functions are not allowed in WHERE`. Wrap it in a CTE and filter outside.
- Windows can use aggregates, because groups are finished by then. `sum(sum(x)) over ()` is the sum of all group sums.

Snowflake, BigQuery, Databricks, Redshift and DuckDB have `qualify`, a filter that runs after the windows. Postgres doesn't.

### What it costs

The database needs each partition together and in order. So it sorts, or it reads an index that has that order already. In a plan you see a `Sort` below a `WindowAgg` node. Windows with the same `over` share one sort, and so does an order that is the beginning of another. Unrelated orders need a sort each.

The frame matters too. For a moving `sum` of integers, Postgres adds the row that enters and subtracts the row that leaves. A moving `max` can't be "un-maxed", so the frame is read again for every row whose old edge moves away.

On 100,000 rows with a frame of 1,001 rows, in a small container, the moving `max` took **40 to 60 times** as long as the moving `sum`. A `max` from the start to the current row was fast, because nothing ever leaves that frame.

> [!NOTE]
> **Coming from mobile or backend:** a window is what you'd write as a loop over a sorted list with a variable `previous` and a variable `total`. `partition by` resets the variables. The difference: the rows never leave the database.

## In practice

### A 7-day average that covers 7 days

There are two problems to solve: the frame must follow the calendar, and empty days must count as zero.

`range` with an interval solves only the first one:

```sql
avg(total) over (
  order by day
  range between interval '6 days' preceding and current row
)
```

For 28 April it gives 35.00, the average of the **days that had a sale**. Seven days with 35.00 in total are 5.00 a day. So make a row for every day first, then `rows` is right again:

```sql
with days as (
  select generate_series(
    date '2026-03-01', date '2026-05-01', interval '1 day'
  )::date as day
),
daily as (
  select d.day, coalesce(sum(t.total_cents), 0)::int as total
  from days d
  left join order_totals t
    on t.placed_at >= d.day
    and t.placed_at < d.day + 1
    and t.status <> 'cancelled'
  group by d.day
)
select
  day,
  total,
  round(avg(total) over w) as avg_7,
  count(*) over w as days_seen
from daily
window w as (order by day rows between 6 preceding and current row)
order by day;
```

Five of the 62 rows (the session's time zone is UTC):

```text
    day     | total | avg_7 | days_seen
------------+-------+-------+-----------
 2026-03-02 | 40800 | 20400 |         2
 2026-04-03 |  5600 |  5071 |         7
 2026-04-10 | 14100 |  2014 |         7
 2026-04-28 |  3500 |   500 |         7
 2026-05-01 | 24900 |  4057 |         7
```

`days_seen` shows the last trap: the first six days have a shorter frame. Hide them, or start the calendar six days before the first day you show.

The `window` clause gives the definition a name, so two columns can't drift apart.

### Share of the total, and change to last month

Over all order lines:

```sql
select
  p.category,
  sum(i.quantity * i.unit_price_cents) as total,
  round(
    100.0 * sum(i.quantity * i.unit_price_cents)
    / sum(sum(i.quantity * i.unit_price_cents)) over (), 1
  ) as pct
from order_items i
join products p on p.id = i.product_id
group by p.category
order by total desc;
```

```text
 category | total | pct
----------+-------+------
 camping  | 91600 | 62.8
 clothing | 51800 | 35.5
 null     |  2400 |  1.6
```

The three shares add up to 99.9 because each one is rounded. Say so before somebody else does.

Growth is `lag` on a grouped query:

```sql
with monthly as (
  select
    date_trunc('month', placed_at at time zone 'UTC')::date as month,
    sum(total_cents) as total
  from order_totals
  where status <> 'cancelled'
  group by 1
)
select
  month,
  total,
  round(100.0 * total / lag(total) over (order by month) - 100, 1) as pct
from monthly
order by month;
```

```text
   month    | total |  pct
------------+-------+-------
 2026-03-01 | 84800 |  null
 2026-04-01 | 23200 | -72.6
 2026-05-01 | 24900 |   7.3
```

`at time zone 'UTC'` fixes the zone that cuts the months, so the session's setting can't move an order.

`lag` means "the row before", not "the month before". If April had no orders, May would be compared with March. The calendar table fixes that as well. And if a month can have a total of zero, wrap the divisor in `nullif(..., 0)`.

## Pitfalls and interview traps

> [!TRAP]
> **`last_value` returns the current row.** With `order by`, the frame ends at the current row and its peers, so the "last" value is your own. Write `rows between unbounded preceding and unbounded following`, or use `first_value` with the order reversed.

> [!TRAP]
> **Ties in a running total.** The default frame is `range`, which takes all peers at once. Two orders with the same timestamp both show the sum of both. Add the primary key to the `order by`.

> [!TRAP]
> **`rows` is not time.** `rows between 6 preceding` is seven rows. It equals seven days only if every day has exactly one row in each partition.

> [!TRAP]
> **Filtering too early.** `where placed_at >= '2026-04-01'` removes March before `lag` or the moving average can see it. Calculate on the longer period in a CTE, then filter the days you show.

> [!TRAP]
> **`row_number` without a tie-breaker.** Two rows with the same sort value may swap numbers between two runs. The report changes, no data did.

## Interview questions

### Q1. What is a window function, and how does it differ from GROUP BY?

A window function calculates a value for each row from a set of related rows, and it keeps all rows. `group by` returns one row per group, so the single rows are gone.

An example: "each order with the customer's total next to it". With `group by` I get the total per customer, and then I have to join it back to the orders. With `sum(total) over (partition by customer_id)` I have both in one row.

I use `group by` when the result has one row per group, and a window when I need the detail and the group value together: a share of the total, a rank, a running sum, a difference to the row before.

They also work together. Groups are calculated first, then windows, so I can rank customers by `sum(total)` in one query.

### Q2. Explain PARTITION BY, ORDER BY and the frame.

`partition by` splits the rows into independent groups, for example one per customer. Without it, all rows are one group.

`order by` inside `over` sets the order in which the function sees the rows of a partition. It doesn't sort the final output.

The frame says which part of the partition the current row looks at, for example "from the start to here" or "this row and the six before it". It matters for aggregates and for `first_value` and `last_value`. Ranking functions, `lag` and `lead` ignore it.

The default is the part people forget. Without `order by`, the frame is the whole partition. With it, the frame goes from the start to the current row **including its ties**. So adding an `order by` changes a total into a running total.

### Q3. What is the difference between ROW_NUMBER, RANK and DENSE_RANK?

They differ only when there are ties. For the values 100, 90, 90, 80:

- `row_number` gives 1, 2, 3, 4. Every row is different, and which of the two 90s comes first is arbitrary.
- `rank` gives 1, 2, 2, 4. Ties share a place and the next one is skipped.
- `dense_rank` gives 1, 2, 2, 3. Nothing is skipped, so it counts distinct values.

I choose by the question. Exactly one row per group, such as the latest order: `row_number` with a unique tie-breaker. "Everybody who shares the top score": `rank`. "The second highest **value**": `dense_rank`, because with `rank` the place 2 doesn't exist when two people share the first place.

In an interview I ask about ties before I write anything, because the choice depends on the answer.

### Q4. What is wrong with this query? It should show each order with the customer's most recent order total.

```sql
select
  customer_id,
  id,
  last_value(total_cents) over (
    partition by customer_id
    order by placed_at
  ) as latest_total
from order_totals;
```

`latest_total` is the order's own total. With an `order by`, the default frame ends at the current row, so the last row that the function can see is the current one, or a tie of it.

The clearest fix is to turn the order round: `first_value(total_cents) over (partition by customer_id order by placed_at desc, id desc)`. The frame starts at the first row, so the default works.

The other fix is an explicit frame: `rows between unbounded preceding and unbounded following`.

I also add `id` to the order. If a customer has two orders at the same time, the result should be the same in every run.

### Q5. How do you calculate a running total, and what happens with ties?

`sum(amount) over (partition by account_id order by booked_at, id)`.

The `id` is there for ties. The default frame is `range between unbounded preceding and current row`, and in a `range` frame the current row stands for all rows with the same sort value. With only `booked_at`, two bookings at the same moment both get the sum that includes both.

With a unique order, or with `rows unbounded preceding`, each row adds only itself. I prefer the unique order. `rows` alone still leaves open which of the two bookings comes first, so the numbers could differ between runs.

Sometimes the jump is what people want: "balance at the end of the day" for every row of that day. Then ordering by the date with the default frame is right, and I leave a comment so that nobody corrects it.

### Q6. Compare ROWS, RANGE and GROUPS in a frame.

`rows` counts physical rows: `rows between 6 preceding and current row` is at most seven rows.

`range` works on the **value** of the sort column: `range between interval '6 days' preceding and current row` takes everything whose date is within six days, whether that is one row or a thousand. It needs exactly one sort column when an offset is used.

`groups` counts groups of equal values: one preceding group is all rows with the previous distinct value.

For a moving average over days I like to have one row per day and use `rows`. If days are missing, `range` keeps the right period, but `avg` then divides by the number of rows, not by seven. That is a second decision: average per day, or average per day with sales?

Support differs. MySQL and Snowflake have `rows` and `range` but no `groups`, so I check that in an engine I don't know.

### Q7. Why can't you use a window function in WHERE? What do you do instead?

`where` is evaluated before the window functions. At that moment the row numbers don't exist yet. If it were allowed, it would be circular: the filter would change the rows that the number was calculated from.

In Postgres I put the window in a CTE or subquery and filter outside:

```sql
with ranked as (
  select
    o.*,
    row_number() over (
      partition by customer_id
      order by placed_at desc, id desc
    ) as rn
  from orders o
)
select customer_id, id, status
from ranked
where rn = 1;
```

Some engines, such as Snowflake, BigQuery and DuckDB, have `qualify`, which filters after the windows in the same query.

The related mistake is a filter in the inner query. If I add `where status = 'shipped'` inside, I get "the latest shipped order", not "customers whose latest order is shipped".

### Q8. A dashboard needs month-over-month growth. How would you write it, and what can go wrong?

I group to one row per month in a CTE, then use `lag(total) over (order by month)` and calculate `100.0 * total / previous - 100`.

What can go wrong:

- **Missing months.** `lag` takes the previous row. A month without sales has no row, so the next month is compared with the one before the gap. I left join from a calendar.
- **Division.** Integer division in Postgres cuts the decimals, so I start with `100.0`. A previous month of zero needs `nullif`, and the result is then null, shown as "no comparison".
- **The current month.** It isn't finished, so it usually looks like a fall. I leave it out or compare the same number of days.
- **Filters.** If the outer query needs only 2026, I still calculate from December 2025, or January has no neighbour.
- **Time zone.** Which month an order at midnight belongs to must be decided once, for all reports.

### Q9. How do you fill missing values with the last known value?

Suppose a table has one row per product and day, and the price is null on days without a change. Some engines, and Postgres since version 19, let me write `last_value(price) ignore nulls over (partition by product_id order by day)`, because the frame ends at the current row anyway. BigQuery and DuckDB want `ignore nulls` inside the brackets, after `price`.

On Postgres 18 and older I do it in two steps. `count(price) over (partition by product_id order by day)` counts only non-null prices, so it goes up by one at every real price and stays the same on empty days. That makes groups: each group begins with one real price. Then `max(price) over (partition by product_id, grp)` spreads it over the group.

Days before the first known price stay null, and that is correct.

Before I fill anything, I ask what null means. "No change" can be filled. "The import failed that day" should be visible, not covered with an old number.

### Q10. How does a window function perform on a large table?

The database has to bring each partition together in the right order. Usually that is a sort of all rows, and the sort spills to disk when it is larger than the memory for it. In Postgres I look for `Sort Method: external merge Disk` below the `WindowAgg`.

What helps, in this order: filter and aggregate first, so that fewer rows are sorted. Select fewer columns, because they all travel through the sort. Use the same window for several functions. An index on partition and order columns can replace the sort, but if it doesn't contain all needed columns, the database jumps into the table for every row, and that can be slower.

Frames matter as well. A moving `sum` is cheap in Postgres, while a moving `max` or `min` over a long frame reads the frame again and again.

> [!SENIOR]
> In a distributed engine, rows of one partition must meet on one worker. A window **without** `partition by` over a billion rows puts everything on a single machine. For a global running total, aggregate per day first and run the window over the days.

### Q11. Two analysts compute a "7-day active users" line and get different numbers. Where do you look?

First at the definition, because both can be correct SQL.

A moving **sum** of daily active users counts a person once per day, so somebody who came on three days counts three times. "Active in the last 7 days" means **distinct** people. A window doesn't help much there: Postgres refuses `count(distinct user_id) over (...)` with "DISTINCT is not implemented for window functions".

For the distinct version I join a calendar with the activity: for each day, count distinct users with an activity in the six days before it or on it. On large data I reduce the activity to one row per user and day first.

Then I check the edges: does the frame count rows or days, is today included although it isn't finished, which time zone cuts the day, and do the first days have a full frame?

> [!SENIOR]
> I'd end with one written definition and one shared table for this metric. Two private queries will differ again next quarter.

### Q12. Would you calculate a running balance in SQL each time, or store it?

It depends on who reads it and how often.

For a report, I calculate it with a window. The data is the truth, and nothing can get out of step.

For an account screen that opens thousands of times a minute, summing years of bookings for each request is wasteful, even with an index. Then I store the balance, and update it **in the same transaction** as the booking, with the row locked, so that two bookings can't overwrite each other. Some systems store the new balance on each booking row, which also makes statements cheap.

The price is a second source of truth. So I run a check, for example every night: compare the stored balance with `sum(amount)` per account and alert on any difference.

> [!SENIOR]
> A late or corrected booking in the past changes every later running balance. With a window that is free. With stored values it's a rewrite, so I don't change old bookings: I add a correcting one with today's date.

## Problem solving

### Problem 1: The order that made a customer valuable

Tarn calls a customer "valuable" from the order that brings their total to 300.00 euros or more. Cancelled orders don't count. Return one row for each such customer: the order and the total reached.

#### Solution

Calculate the running total, then keep the first row that reaches the limit. "First" can be written without a second window: the total has reached the limit, but it hadn't before this order.

```sql
with running as (
  select
    customer_id,
    id,
    total_cents,
    sum(total_cents) over (
      partition by customer_id
      order by placed_at, id
    ) as so_far
  from order_totals
  where status <> 'cancelled'
)
select customer_id, id as order_id, so_far
from running
where so_far >= 30000
  and so_far - total_cents < 30000
order by customer_id;
```

```text
 customer_id | order_id | so_far
-------------+----------+--------
           2 |      107 |  30500
           3 |      110 |  30600
```

Points to say out loud: the filter on `status` must be inside, or cancelled orders would push people over the limit. The `id` in the order makes the result stable. The trick with `so_far - total_cents` works because totals are never negative; with refunds as negative rows, a customer could cross the line twice, and then you need `row_number` over the rows that qualify.

### Problem 2: Which orders are unusual for this customer?

Mark orders that are more than twice the average of the same customer's **earlier** orders.

#### Solution

The frame must stop before the current row. Otherwise a very large order lifts the average that it is compared with.

```sql
select
  customer_id,
  id,
  total_cents,
  total_cents > 2 * avg(total_cents) over (
    partition by customer_id
    order by placed_at, id
    rows between unbounded preceding and 1 preceding
  ) as unusual
from order_totals
where customer_id = 3
order by placed_at, id;
```

```text
 customer_id | id  | total_cents | unusual
-------------+-----+-------------+---------
           3 | 103 |        5700 | null
           3 | 110 |       24900 | t
```

The first order has an empty frame, so the average is null and the answer is null. That is honest: we don't know yet. If the app needs true or false, decide it with the product team and write `coalesce`. One earlier order is also a thin basis, so in practice you'd ask for at least a few, with `count(*)` over the same frame.

## Recap

- A window function adds a column and keeps every row. `group by` folds rows.
- `partition by` is who, `order by` is in what order, the frame is how far.
- With `order by`, the default frame ends at the current row **and its ties**. Without it, the frame is the whole partition.
- `rows` counts rows, `range` compares values, `groups` counts groups of equal values.
- For a moving average, build one row per day first, with zeros.
- `row_number` numbers rows, `rank` leaves gaps after ties, `dense_rank` counts distinct values.
- `lag` is the previous row, not the previous month.
- Windows run after `where` and `group by`. Filter their result from outside.
- Always end the window's `order by` with a unique column when the answer must be stable.
