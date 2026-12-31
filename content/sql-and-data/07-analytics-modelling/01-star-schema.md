---
title: The Star Schema
summary: "Facts, dimensions and grain, built step by step from an online shop's tables: which row means what, how two facts meet without doubling money, and when one wide table is enough."
level: core
tags: [star-schema, dimensional-modelling, facts, dimensions, grain, warehouse]
checked: 2026-12-30
---

## Overview

Two tiles sit side by side on the sales dashboard of Tarn, a small online shop for outdoor gear. Both are called "Sales", and both cover the same months.

```text
by country            by category
--------+-------      ---------+------
DE      | 604.0       camping  | 667.0
PT      | 419.0       clothing | 389.0
FR      |  57.0
```

The left one adds up to 1,080 euros, the right one to 1,056. The missing 24 euros are two maps of the Alps. That product has no category, and somebody wrote `where category <> 'internal'` on the right tile. A null never passes that test, so both maps disappeared without a word.

Each tile was correct SQL over the shop's own tables. That's the trouble: every report joins those tables again, and every report makes its own small decisions about nulls, time zones and cancelled orders.

A **star schema** makes those decisions once. It has two kinds of table:

- A **fact table** holds what happened, one row per event, with numbers you can add: quantity, amount.
- A **dimension table** holds what you want to filter and group by: product, customer, date.

Draw the fact in the middle with its dimensions around it, and you see the star.

Interviewers rarely ask for the definition alone. They ask "what is one row in your fact table?", "how do you join sales and refunds?", and "why not one big table?". This page builds a star for Tarn and answers all three.

## How it works under the hood

### Why the shop's own tables are awkward for reports

The shop's database is **normalised**: each fact is stored once, so that an update can't contradict itself. That is right for an app that changes one order at a time.

A report does the opposite. It reads thousands of rows, changes nothing, and wants words from several tables. In the shop's tables, "camping sales by country and month" needs four tables, a time zone rule, a status rule and a null rule.

| | Shop database | Star schema |
| --- | --- | --- |
| Built for | Many small writes | Large reads |
| Shape | Many tables, joined in chains | One fact, one step to each dimension |
| Repeated text | Avoided | Accepted in dimensions |
| Who decides the rules | Each query | The load, once |

The star is usually kept in a warehouse, away from the shop's database. Everything here was run in DuckDB, an analytics database that runs inside your own process.

### Grain: the sentence that comes first

The **grain** is what one row of the fact table means, written as a sentence: "one row per product per order". Write it before you choose any column.

```mermaid
flowchart TD
  D["Date"] --> F["Order lines: one row per product per order"]
  C["Customer"] --> F
  P["Product"] --> F
```

The grain decides what may live in the table. Quantity fits: it belongs to one product in one order. A delivery fee doesn't: it belongs to the order. Copy it onto every line, and an order with three products counts it three times.

Pick the **finest grain the source gives you**. From order lines you can always add up to orders, days and countries. From daily totals you can never get back to products.

> [!SENIOR]
> When an interviewer gives you a case, say the grain aloud before drawing anything: "One row per product per order. So the delivery fee needs another home." It shows that you know where wrong totals come from, and it makes every later question easier.

### Dimensions: words, keys and an unknown row

A dimension is wide and short: many descriptive columns, few rows compared with the facts. Repeating the word `camping` in it a thousand times is fine. A reader wants the word, not another join.

Three habits make a dimension safe:

1. **Its own key.** A **surrogate key** is a key made by the warehouse, without meaning, such as `product_key`. The shop's own `product_id` stays as an ordinary column. The warehouse key survives a second shop with overlapping ids, and it allows several versions of one customer, which is how history is kept.
2. **An unknown row.** Key `0` is a row called `(unknown)`. A fact whose product can't be found points there and stays in the total.
3. **No nulls in words people filter by.** `(no category)` is a value you can see, count and complain about. Null hides.

With the third habit, the two maps would have been on the tile from the start.

Four small terms come up in interviews:

| Term | Meaning | Example |
| --- | --- | --- |
| Degenerate dimension | An id in the fact with no table behind it | `order_id` |
| Role-playing dimension | One dimension used twice by one fact | Order date and delivery date |
| Junk dimension | A few flags combined into one small table | Gift, express, app or web |
| Conformed dimension | The same dimension, shared by several facts | `dim_customer` |

The **date dimension** looks silly until you need it. "Working days", "week by our calendar" and "sale season" are columns there, instead of a clever expression in 40 reports.

### Four kinds of fact table

| Kind | One row is | Example |
| --- | --- | --- |
| Transaction | One event | A product in an order, a payment |
| Periodic snapshot | One thing at the end of a period | Stock of a product each night |
| Accumulating snapshot | One process, updated as it moves | An order: placed, paid, refunded |
| Factless | An event or a link with no number | A product was on offer that day |

Transaction facts mostly grow. Stock in a snapshot can be added over products, but not over days. An accumulating snapshot is different: its rows are updated when the next step happens. For Tarn's orders it looks like this (real output, some rows cut):

```text
order_id | placed_on  | paid_on    | refunded_on
---------+------------+------------+------------
     101 | 2026-03-02 | 2026-03-02 |
     102 | 2026-03-02 | 2026-03-02 | 2026-04-15
     106 | 2026-04-01 |            |
     107 | 2026-04-03 | 2026-04-03 | 2026-04-09
```

"How long until a refund?" is now a subtraction: 44 days for order 102, 6 for order 107. With transaction facts alone you would have to match payments and refunds first.

### Two facts meet only after adding up

Sales have one row per product per order. Refunds have one row per refund. Join them on the customer, and each side repeats the other:

```sql
select
  c.country,
  sum(f.amount_cents) / 100.0 as sold,
  sum(r.amount_cents) / 100.0 as refunded
from mart.fct_order_lines f
join mart.dim_customer c using (customer_key)
left join mart.fct_refunds r
  on r.customer_key = f.customer_key
where f.status in ('paid', 'shipped')
group by c.country;
```

```text
country | sold  | refunded
--------+-------+---------
DE      | 909.0 |    526.0
FR      |  57.0 |
PT      | 419.0 |
```

Germany sold for 604 euros. Ben has two order lines and two refunds, so each of his lines counted twice, and so did each refund.

The fix has a name, **drilling across**: add up each fact alone to the same level, then join the small results.

```sql
with sold as (
  select c.country, sum(f.amount_cents) as cents
  from mart.fct_order_lines f
  join mart.dim_customer c using (customer_key)
  where f.status in ('paid', 'shipped')
  group by c.country
),
refunded as (
  select c.country, sum(r.amount_cents) as cents
  from mart.fct_refunds r
  join mart.dim_customer c using (customer_key)
  group by c.country
)
select
  country,
  coalesce(s.cents, 0) / 100.0 as sold,
  coalesce(r.cents, 0) / 100.0 as refunded
from sold s
full join refunded r using (country);
```

```text
country | sold  | refunded
--------+-------+---------
DE      | 604.0 |    263.0
FR      |  57.0 |      0.0
PT      | 419.0 |      0.0
```

It works because both facts use the **same** customer dimension. If marketing spells the country `Germany` and finance spells it `DE`, the last join matches nothing. That is what "conformed" protects.

### Snowflake, wide table, data vault

A **snowflake schema** splits dimensions again: product points to category, category to department. It saves little space, because dimensions are small, and gives readers more joins. Keep the split only when several facts need the parent alone, such as budgets by category.

A **wide table** ("one big table") goes the other way: the fact with all dimension words copied in. It is easy to query, and columnar engines read only the columns you name. The price is width and repair work.

A comparison in DuckDB on a small container: 20 million order lines, 200,000 customers, sales by country and category. The star took about 2.4 times as long. The wide table used about 2.6 times the storage, because it repeated customer and product names. Other columns give other ratios. When a customer moves, the star changes one row and the wide table every line that customer has.

So a common answer is both: a star as the governed layer, and a few wide tables **built from it** for the busiest dashboards. BigQuery's and Databricks' own advice also starts from the star. For a parent read together with its children, BigQuery also suggests nested columns: an order row with an array of its lines.

**Data vault** is a third style, for the layer before the star. It splits data into hubs (business keys), links (relations) and satellites (attributes with load time), and only adds rows. It suits companies with many source systems and strict audit rules. For one shop it is a lot of tables for little gain, and people still read from a star built on top.

## Code examples

### Step 1: the dimensions

Tarn's tables are `customers`, `products`, `orders`, `order_items`, `payments` and `refunds`. The star goes into its own schema, `mart`.

```sql
create table mart.dim_product as
select
  0 as product_key,
  null as product_id,
  '(unknown)' as name,
  '(unknown)' as category
union all
select
  row_number() over (order by id),
  id,
  name,
  coalesce(category, '(no category)')
from products;
```

`dim_customer` is built the same way from `customers`, with the country. The product table, without `product_id`:

```text
product_key | name            | category
------------+-----------------+--------------
          0 | (unknown)       | (unknown)
          1 | Rain jacket     | clothing
          2 | Wool socks      | clothing
          3 | Tent for two    | camping
          4 | Gas stove       | camping
          5 | Head torch      | camping
          6 | Map of the Alps | (no category)
```

`row_number()` is fine for a table that is rebuilt together with its facts. If you rebuild the dimension alone and a product was removed, every later number moves and old facts point to the wrong product. In a real pipeline, use a hash of the source id or a sequence that never gives a number twice.

The date dimension is generated, not loaded:

```sql
create table mart.dim_date as
select
  d::date as date_day,
  strftime(d, '%Y-%m') as month,
  dayname(d) as weekday,
  isodow(d) >= 6 as is_weekend
from generate_series(
  date '2026-01-01',
  date '2026-12-31',
  interval 1 day
) as t (d);
```

Older books use a number such as `20260302` as the key. A real `date` reads better.

### Step 2: the fact

```sql
create table mart.fct_order_lines as
select
  (o.placed_at at time zone 'Europe/Berlin')::date
    as order_date,
  coalesce(c.customer_key, 0) as customer_key,
  coalesce(p.product_key, 0) as product_key,
  o.id as order_id,
  o.status,
  i.quantity,
  i.quantity * i.unit_price_cents as amount_cents
from order_items i
join orders o on o.id = i.order_id
left join mart.dim_customer c
  on c.customer_id = o.customer_id
left join mart.dim_product p
  on p.product_id = i.product_id;
```

`fct_refunds` has one row per refund, with order and customer found through the payment.

Read the decisions in the order lines:

- The day is the shop's business day in Berlin. Order 105, placed at 22:30 UTC on 31 March, belongs to 1 April.
- Both dimensions are joined with `left join` and fall back to key `0`. No line can get lost.
- The amount uses the price that was **paid**, from the order line, and not today's list price.
- All statuses are kept. A report about cancelled orders needs them too. `status` changes later, so the load must also update or rebuild recent rows.

### Step 3: prove it against the source

```sql
select
  count(*) as n_lines,
  count(distinct (order_id, product_key)) as n_grain,
  sum(amount_cents) as cents,
  count(*) filter (
    where customer_key = 0 or product_key = 0
  ) as unknown
from mart.fct_order_lines;
```

```text
n_lines | n_grain | cents  | unknown
--------+---------+--------+--------
     15 |      15 | 145800 |       0
```

Lines equal the distinct grain, so nothing is doubled. The shop's `order_items` also has 15 rows and 145,800 cents, so nothing is lost. Run these after every load: the big cloud warehouses don't enforce keys.

### Step 4: ask

```sql
select
  p.category,
  sum(f.amount_cents) / 100.0 as euros
from mart.fct_order_lines f
join mart.dim_product p using (product_key)
where f.status in ('paid', 'shipped')
group by p.category
order by euros desc;
```

```text
category      | euros
--------------+------
camping       | 667.0
clothing      | 389.0
(no category) |  24.0
```

The three rows add up to 1,080. Every question to this star has the same form: join the dimensions you need, filter, group. BI tools such as Power BI and Tableau work well with that.

## Pitfalls and interview traps

> [!TRAP]
> **Mixed grain in one fact.** An order's delivery fee is copied onto each of its lines, or total rows sit beside detail rows. Any plain `sum` is then wrong. Give each grain its own table, or share the fee out over the lines on purpose and say so in the column name.

> [!TRAP]
> **Joining two fact tables directly.** Sales joined to refunds on the customer repeats both sides. Tarn's German sales went from 604 to 909 euros that way. Add up each fact to a shared level first, then join the results.

> [!TRAP]
> **An inner join to a dimension.** One missing product, and its sales leave the report without an error. Load with a left join and an unknown row, and alert when the unknown row gets facts.

> [!TRAP]
> **Trusting a declared primary key.** The big cloud warehouses accept `primary key` as a promise and don't check it on standard tables. In BigQuery a false promise can even give wrong results, because the optimiser may drop a join it believes is safe. Test first.

> [!TRAP]
> **"Star schemas are out of date, storage is cheap."** Storage was only half the reason. The other half is one place for each rule and each word. A wide table built straight from raw data brings the old disagreements back.

## Interview questions

### Q1. What is a star schema, and why would you build one?
It's a way to arrange tables for reports. In the middle is a fact table with one row per event, such as one product in one order, holding numbers you can add. Around it are dimension tables with the words people filter and group by: customer, product, date. Each dimension is one join away from the fact.

I'd build it because the application's own tables are shaped for writes. A report over them joins many tables, and each author decides again what to do with nulls, time zones and cancelled orders. In a star, those rules are applied once, in the load.

The cost is a pipeline to maintain and data that is some minutes or hours old. For a small product with three reports, a few views on a read replica may be enough. I'd move to a star when several people build reports and their numbers start to disagree.

### Q2. What does "grain" mean, and why do you decide it first?
The grain is what one row of a fact table stands for, as a sentence: "one row per product per order". I decide it first because it tells me which columns are allowed. Quantity fits that sentence. A delivery fee doesn't, because it belongs to the whole order, and on every line it would be counted several times.

I choose the finest grain the source can give. Fine rows can be added up to any level, and totals can't be split again. If the business asks tomorrow for sales by colour, order lines can answer and daily totals can't.

Then I test it: the row count must equal the count of distinct grain keys. That one query after each load catches most doubled numbers before a person sees them.

### Q3. Why give a dimension its own key when the source already has an id?
There are three practical reasons. First, history: if I keep two versions of a customer who moved, both have the same customer id, so the fact needs a key that names the version. Second, several sources: two shops may both have a product 17. Third, missing rows: I can reserve a key for "unknown", and facts with no match point there instead of getting lost.

The source id stays in the dimension as a normal column, so I can trace a row back.

The key must stay stable. If I number rows again on every rebuild, old facts may point to other products. So I use a hash of the source key, plus the start date for versions, or a sequence that never reuses a number. If there's one source and no history, using the source id directly is a fair shortcut.

### Q4. How would you report sales and refunds side by side by country?
I'd add up each fact table on its own to country level, then join the two small results with a full join. Joining the raw tables is the mistake: if a customer has two order lines and two refunds, the join gives four rows, and both sums double.

This only works if both facts use the same customer dimension, with the same country values. That's called a conformed dimension.

I'd also ask what "refunds in April" means. A refund in April may belong to a sale in March. By refund date, the report matches the bank. By order date, it shows how good March's sales really were. Both are useful, so I'd put the choice in the column name.

### Q5. What kinds of fact table do you know?
A **transaction** fact has one row per event: an order line, a payment. It mostly grows. A **periodic snapshot** has one row per thing per period, such as the stock of each product every night. I use it when the state matters and rebuilding it from events would be slow or impossible.

An **accumulating snapshot** has one row per process with a date for each step: ordered, paid, delivered. The row is updated as the process moves. It answers "how long between two steps" with a subtraction. A **factless** fact has no number: which products were on offer on which day. You need it for questions about things that did not happen, like offered and not sold.

A real warehouse has several together: for orders, often a transaction fact for money and an accumulating one for delivery times.

### Q6. Star schema or one big table: which would you choose?
I'd keep the star as the main layer and build wide tables from it where they pay off. A wide table is easy to query and saves joins. In one small test with 20 million rows in DuckDB, the star query took about 2.4 times as long, while the wide table needed about 2.6 times the storage. Those ratios depend on the data.

The bigger difference is change. If a product gets a new category, the star updates one row, and the wide table rewrites every row with that product. With several facts, wide tables also copy the same dimension words again and again, and the copies drift.

So for one dashboard with one fact, a wide table is fine. For a company with sales, refunds, stock and visits, I want shared dimensions, with wide tables rebuilt from them.

### Q7. An order has a delivery fee, but your fact has one row per product. Where does the fee go?
The simplest honest place is a second fact table with one row per order, holding fee, discount and other order-level amounts. It shares the customer and date dimensions, so reports can add up both and join the results.

The alternative is allocation: split the fee over the lines, for example by each line's share of the order amount. That lets me show profit per product, which the first option can't. But it's a business rule, so finance has to agree, and rounding needs care: three lines sharing 5.00 euros must still add up to 5.00. I give the leftover cent to one line.

What I wouldn't do is copy the full fee onto each line with a comment saying "don't sum this". Somebody will sum it.

### Q8. What is wrong with this fact load?

```sql
insert into fct_sales
select o.placed_at::date, p.product_key,
       i.quantity, i.quantity * p.list_price
from order_items i
join orders o on o.id = i.order_id
join dim_product p on p.product_id = i.product_id
```

I see four problems. The amount uses the list price from the dimension, not the price the customer paid, so discounts vanish and old sales change when prices do. The inner join drops lines whose product isn't in the dimension yet. If `placed_at` stores a moment, its date depends on the session's time zone, so an order near midnight can land on another day.

And there's no order id, so I can't trace a row, check the grain or remove a day safely. If the job runs twice, the insert doubles everything.

I'd take the paid price from the order line, use a left join with an unknown key, convert to a named business time zone, keep the order id, and replace whole days instead of only inserting. Then I'd compare count and sum with the source.

### Q9. What do you do when a fact arrives before its dimension row?
It's normal: orders load every five minutes, products once a night. I don't drop the fact and I don't hold the load. There are two ways.

The simple one points the fact to the "unknown" row, key 0. The total is right and the product shows as unknown. A later job has to look up those facts again, so the fact must keep the source's product id.

The better one creates a placeholder in the dimension at once, with the real source id and "not loaded yet" as the name. The fact gets its final key now, and when the product arrives, the placeholder is filled in. Nobody has to repair facts.

In both cases I'd watch the number of unknown facts. A growing count usually means the dimension load is broken.

### Q10. Do foreign keys work in a warehouse? How do you keep facts and dimensions consistent?
In the large cloud warehouses, primary and foreign keys on standard tables are mostly information. Snowflake, BigQuery, Redshift and Databricks accept them and don't check them. Some optimisers use them, and BigQuery may skip a join because a key says it's safe. If the key is false, the result is wrong.

So I replace the constraint with tests after each load: the dimension key is unique and not null, every fact key exists in its dimension, and counts and sums match the source. A failed test should stop the tables behind it.

I'd still declare the keys once the tests hold, because some queries get faster. DuckDB and Postgres do enforce keys, which is good for small warehouses.

### Q11. Sales by category don't add up to total sales. How do you find out why?
I'd first find the size and the rows. I take the total per order from both queries and list the orders where they differ. That turns a discussion into a handful of ids.

Then I'd check the usual causes. If the category report is lower, rows are lost: an inner join to a missing product, or a filter such as `category <> 'x'`, which drops nulls. If it's higher, rows are doubled: a product in two categories, or duplicates in the dimension. If only some days differ, it's a time zone or a late load.

The repair belongs in the model, not in the chart: a "no category" value instead of null, and a test for unique products. Then I'd add a check that totals by category and by country agree, and tell the people who used the wrong number since when it was wrong.

### Q12. You inherit 200 report tables, each built from raw data. How do you get to a shared model?
I wouldn't start with a big redesign. First I'd look at query logs: which of the 200 were read in the last 90 days, and by whom. Many can be archived after a warning.

Then I'd take the most argued number, usually revenue, and build one fact with its customer, product and date dimensions. I'd run it beside the old tables for a month and explain every difference in writing. Some differences will be old bugs that people have got used to, so the owner of the number must decide, not me.

After that, I'd move reports one by one, starting with those read by management, and delete each old table when its readers are gone. I'd measure progress as tables removed and disputes closed. The second and third fact are quicker, because the dimensions already exist.

## Problem solving

### Problem 1: A star for a library

A library wants to know: how many books are borrowed per branch and month, how long people keep them, and which books nobody borrowed. The source has `members`, `books`, `copies` (several per book, each at a branch) and `loans(id, copy_id, member_id, borrowed_at, returned_at)`. Design the facts and dimensions, and say the grain of each.

#### Solution

**Fact one, `fct_loans`:** one row per loan. It is an accumulating snapshot: borrowed date, returned date, and days kept once the book is back. The row is updated on return. Keys: member, book, branch, and the date dimension in two roles. `loan_id` and `copy_id` stay as plain ids.

**Dimensions:** `dim_date`, `dim_member` (age group and home branch, no name or address), `dim_book` (title, subject, language), `dim_branch`.

**"Books nobody borrowed"** can't come from loans alone, because a loan that didn't happen has no row. Start from the books the library owned:

- For "never", an anti-join from `dim_book` to `fct_loans` is enough.
- For "not in March, though it was on the shelf", you need a periodic snapshot: one row per copy per month, with branch and status.

**Traps to name:** a loan that isn't back yet has a null return date, so an average of days kept covers finished loans only, and long loans are missing from recent months. And a copy can move between branches, so store the branch on the loan at the time of borrowing.

### Problem 2: Which products lost money?

Tarn wants "sales after refunds" per product. A refund in the source belongs to a **payment**, and a payment belongs to an order. It doesn't say which product came back. What can you deliver, and what do you ask for?

#### Solution

The finest true grain of a refund is "one row per refund of a payment". It has no product. So say it openly: this number can't be read from the data, it can only be estimated.

**An estimate for now:** share the refund over the lines of the order by amount.

```sql
with lines as (
  select
    order_id, product_key, amount_cents,
    sum(amount_cents)
      over (partition by order_id) as order_cents
  from mart.fct_order_lines
)
select
  l.order_id,
  l.product_key,
  l.amount_cents,
  round(r.amount_cents * l.amount_cents
    / l.order_cents) as refund_cents
from lines l
join mart.fct_refunds r using (order_id);
```

```text
order_id | product_key | amount_cents | refund_cents
---------+-------------+--------------+-------------
     102 |           3 |        24900 |      24900.0
     107 |           2 |         5600 |       1400.0
```

Here both refunded orders had one product, so the result is exact. With a mixed order it's a guess: a returned tent would put part of its refund on the socks. Rounding can also lose a cent, and an order with an amount of zero needs its own rule, because you can't divide by it.

Name the column `refund_cents_allocated`, and keep the total by country from the refund fact itself.

**The real repair** is in the shop: when support refunds an order, store the order line and the reason. Ask for it now, because the past can't be filled in later.

## Recap

- A fact table holds what happened, one row per event. A dimension holds the words you filter and group by.
- Say the grain as a sentence before choosing columns, and take the finest grain the source gives.
- Give dimensions their own stable keys, an unknown row, and a visible value instead of null.
- Transaction, periodic snapshot, accumulating snapshot, factless: each answers other questions.
- Never join two facts row by row. Add up each to a shared level, then join the results.
- Shared (conformed) dimensions are what lets sales, refunds and visits stand in one report.
- Keep the star as the governed layer and build wide tables from it where speed or ease pays.
- Most cloud warehouses don't enforce keys on standard tables, so test uniqueness, missing keys, counts and sums after each load.
