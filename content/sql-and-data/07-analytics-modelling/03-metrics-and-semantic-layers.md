---
title: Metrics and Semantic Layers
summary: "Why four careful people get four numbers for one question, how to write a metric so that it has one answer, which numbers may be added up, and what a semantic layer does about it."
level: advanced
tags: [metrics, semantic-layer, kpi, metricflow, analytics, governance]
checked: 2026-12-30
---

## Overview

A buyer at the outdoor shop Tarn asks in the team chat: "How much camping gear did we sell in Germany in March?" Four people answer within ten minutes. All of them wrote correct SQL.

```text
utc_month | berlin_month | list_price | after_refunds
----------+--------------+------------+--------------
    548.0 |        249.0 |      568.0 |         299.0
```

The first counted March in UTC. The second counted March in Berlin, where an order of 299 euros, placed at 22:30 UTC on 31 March, already belongs to April. The third multiplied by the price in the product table, and one tent had been sold at a discount. The fourth took off a refund that came in April.

Nobody made an SQL mistake. The question had no single answer, because "sold" and "March" were never defined.

A **metric** is a number with a definition that people agreed on: what is counted, what is left out, by which date. A **semantic layer** is the place where such definitions are stored as code, so that a dashboard, a notebook and a chat assistant all ask for `gross_sales` and get the same calculation.

Interviewers use this topic to see whether you can talk to the business. Typical questions: "Define active user", "Two dashboards disagree, what do you do?", "Can I add up daily active users?", and lately "Would a semantic layer make AI answers about our data correct?".

## How it works under the hood

### Six decisions inside one word

"Revenue" sounds like a column. It is at least six decisions:

| Decision | Choices for Tarn |
| --- | --- |
| Which rows | Paid and shipped, or also new orders? |
| Which amount | Price paid, list price, with or without VAT? |
| Which date | Ordered, paid, shipped? |
| Which day | In which time zone does it end? |
| What is taken off | Refunds, discounts, delivery, fees? |
| When taken off | On the refund's date, or on the order's? |

Two definitions can both be right for different jobs. Marketing asks how good an offer was, so refunds belong to the order's date. The bank account cares about the day the money left.

The harm comes when both are called `revenue`. So give them two names, for example `gross_sales` and `net_sales_by_refund_date`, and let the longer name start the conversation.

> [!WARNING]
> "Revenue" in a company's accounts follows accounting rules: often it counts only when the goods are delivered, over months for a subscription. If your number isn't that, don't call it revenue in front of finance. "Orders value" or "gross sales" avoids a painful meeting.

### Write the definition down

A useful definition fits on a small card. This is the one Tarn agreed on after that chat:

```text
Name       gross_sales
Sentence   What customers paid for goods, before refunds
Rows       order lines, status paid or shipped
Formula    sum(quantity * price paid), in euros
Date       order date, day ends in Europe/Berlin
Not in     delivery fees, refunds, cancelled orders
Owner      head of sales
Checked    daily against the shop's payments
```

The two lines that are most often missing are **Not in** and **Owner**. Without an owner, nobody can decide when two people disagree, and the analyst ends up doing it alone.

### What may be added up

Before a number goes on a dashboard, ask what happens when somebody sums it. There are three cases.

**Additive:** you can sum it across everything. Order amounts add up over days, products and countries.

**Semi-additive:** you can sum it across some dimensions, not across time. Stock is the classic one. These are two products on three evenings:

```text
stock_date | product_key | on_hand
-----------+-------------+--------
2026-04-28 |           3 |      12
2026-04-28 |           5 |      40
2026-04-29 |           3 |      11
2026-04-29 |           5 |      38
2026-04-30 |           3 |      11
2026-04-30 |           5 |      30
```

Across products, 11 + 30 = 41 items on the last evening makes sense. Across days, the sum is 142, and there were never 142 items. For a month, take the last day or the average.

**Non-additive:** you can't sum it at all. Ratios, averages, percentiles and distinct counts belong here.

### Distinct counts are the usual surprise

This is the number of people who bought something, per month and together, by the card above (paid or shipped, Berlin days):

```text
month       | buyers | orders | euros
------------+--------+--------+-------
2026-03     |      3 |      4 |  549.0
2026-04     |      4 |      4 |  531.0
both months |      5 |      8 | 1080.0
```

Orders and euros add up. Buyers don't: 3 + 4 is 7, and only 5 people exist, because two bought in both months.

The consequence for a data model: you can't store daily active users in a small table and add them up to a month. You need the people behind the number, one row per user per day, or a **sketch**. A sketch is a small summary of a set that can be merged and gives the distinct count with an error of a percent or two. HyperLogLog is the best-known kind.

### Ratios: store the two parts

Average order value is money divided by orders. Take it per country, then average the three countries, and you get 121.03 euros. Divide all money by all orders, and you get 135.00.

The second is the average order. In the first, France with one order weighs as much as Portugal with four.

So never store only the ratio. Store **numerator and denominator** as two additive numbers and divide at the end, at the level somebody asks for. This holds for conversion rates, error rates and delivery times alike.

### Where the definition lives

```mermaid
flowchart TD
  S["Star: facts and dimensions"] --> L["Semantic layer: metrics by name"]
  L --> D["Dashboard"]
  L --> N["Notebook or API"]
  L --> A["AI assistant"]
```

A definition can sit in four places. Each step costs more and covers more:

1. **In each dashboard.** Quick, and the start of every dispute.
2. **In a shared table**, such as `sales_by_country`. One definition, but only for the columns and the level somebody prepared.
3. **In the BI tool's model**, such as LookML in Looker or measures in Power BI. Good, as long as everybody uses that tool.
4. **In a semantic layer** outside the tools. The metric is defined once, and the layer writes the SQL for each question.

The last one has three parts. **Semantic models** say which tables exist, what their keys are and how they join. **Dimensions** say what you may group by. **Metrics** say what to calculate. A request is then "`gross_sales` by `customer country` and `month`", without any table names.

Examples at the end of 2026: MetricFlow, the engine behind dbt's semantic layer; Cube; and definitions inside the warehouse, such as semantic views in Snowflake and metric views in Databricks. Each has its own file format. Apache Ossie, formerly called Open Semantic Interchange, wants to be a shared one. It is in the Apache Incubator, and its specification is still at 0.1, so don't plan on it yet.

### Does it make AI answers right?

It helps, within its limits. dbt Labs, which sells such a layer, published a small test in April 2026: one insurance data set, 11 questions, each asked 20 times. A model that wrote SQL freely was right about 65 percent of the time.

Through the semantic layer it was right every time when the question was **inside** the model, and gave an error instead of an answer when it was outside. Over all questions, that made 73 percent.

The more interesting part came next. After three well-modelled tables were added, free SQL reached 84 to 90 percent, and the layer 98 to 100. So good modelling did more than the layer alone.

The behaviour outside its limits is worth a lot, though. "I don't have that metric" is a better answer than a confident wrong number.

## Code examples

### One definition for sales, run for real

This is MetricFlow (`dbt-metricflow`) with dbt 1.12 on DuckDB, over a star of order lines and customers. The YAML sits next to the models. First the tables: what is a key, what can be grouped.

```yaml
models:
  - name: dim_customer
    semantic_model:
      enabled: true
    columns:
      - name: customer_id
        entity: {type: primary, name: customer}
      - name: country
        dimension: {type: categorical}

  - name: fct_order_lines
    semantic_model:
      enabled: true
    agg_time_dimension: order_date
    columns:
      - name: order_line_id
        entity: {type: primary, name: order_line}
      - name: customer_id
        entity: {type: foreign, name: customer}
      - name: order_date
        granularity: day
        dimension: {type: time}
      - name: status
        dimension: {type: categorical}
```

An **entity** is a join key with a name. Both tables have an entity called `customer`, so the layer knows how to join them and in which direction it is safe.

The simple metrics belong to the fact, still under `fct_order_lines`:

```yaml
    metrics:
      - name: gross_sales
        description: "Paid or shipped, before refunds."
        type: simple
        label: Gross sales
        agg: sum
        expr: amount_eur
        filter: |
          {{ Dimension('order_line__status') }}
            in ('paid', 'shipped')
      - name: paid_orders
        type: simple
        label: Paid orders
        agg: count_distinct
        expr: order_id
        filter: |
          {{ Dimension('order_line__status') }}
            in ('paid', 'shipped')
```

The ratio refers to them by name, at the top level of the file:

```yaml
metrics:
  - name: average_order_value
    label: Average order value
    type: ratio
    numerator: gross_sales
    denominator: paid_orders
```

It also needs a table with one row per day, marked as the time spine, for questions such as "month to date". Now ask, without writing SQL:

```bash
mf query \
  --metrics paid_orders,average_order_value \
  --group-by customer__country
```

```text
customer__country      paid_orders    average_order_value
-------------------  -------------  ---------------------
Portugal                         4                104.75
Germany                          3                201.333
France                           1                 57
```

Leave out `--group-by`, and `average_order_value` is 135, not 121.03. The layer divides after adding up, at whatever level you ask.

### What it writes for you

`--explain` shows the SQL. This is it for `gross_sales` by country, with shorter names:

```sql
select
  customer__country,
  sum(gross_sales) as gross_sales
from (
  select
    f.status as order_line__status,
    c.country as customer__country,
    f.amount_eur as gross_sales
  from fct_order_lines f
  left outer join dim_customer c
    on f.customer_id = c.customer_id
) subq
where order_line__status in ('paid', 'shipped')
group by customer__country;
```

There is no magic. It's the query you'd write, with the filter that nobody can forget. It also shows a limit: the layer trusts your model. If `dim_customer` holds a customer twice, the sum is wrong with full confidence.

### Explaining a gap between two numbers

When two numbers disagree, don't argue about definitions first. Go down to the rows, and give each side its own column:

```sql
select
  order_id,
  utc_day,
  berlin_day,
  quantity * unit_price_cents / 100.0 as sold,
  quantity * price_cents / 100.0 as at_list
from order_lines_flat
where country = 'DE'
  and category = 'camping'
  and status in ('paid', 'shipped')
order by order_id;
```

```text
order_id | utc_day    | berlin_day | sold  | at_list
---------+------------+------------+-------+--------
     102 | 2026-03-02 | 2026-03-02 | 249.0 |   249.0
     105 | 2026-03-31 | 2026-04-01 | 229.0 |   249.0
     105 | 2026-03-31 | 2026-04-01 |  70.0 |    70.0
```

Now the gaps have names. From 548 to 249: order 105 is on the other side of midnight, 299 euros. From 548 to 568: list price against paid price, 20 euros. From 548 to 299: the refund of order 102, 249 euros. Such a list is called a **bridge**, and it ends most disputes, because nothing is left to believe.

## Pitfalls and interview traps

> [!TRAP]
> **Adding up distinct counts.** Daily active users summed over a month count a loyal user 30 times. Count distinct people for the month from the rows, or merge sketches.

> [!TRAP]
> **Averaging averages.** A mean of daily conversion rates gives a quiet Sunday the same weight as a sale day. Keep both parts and divide last.

> [!TRAP]
> **Changing a definition in place.** On Monday `active_users` includes people who only opened a notification, and the chart jumps by a fifth. Publish a second metric, show both for some weeks, note the date, then retire the old one.

> [!TRAP]
> **"We bought a semantic layer, so we have one truth."** The tool stores definitions. It can't make sales and finance agree, and it can't stop a query that goes round it. The agreement comes first.

> [!TRAP]
> **Too many metrics.** With 400 metrics, three of them are nearly revenue, and people pick by name. Keep a short list that is reviewed and marked as certified, and hide the rest.

## Interview questions

### Q1. How would you define "active user" for a mobile app?
I'd ask first what the number is for, because the definition follows from the decision. For "is the product useful?", active should mean doing the thing the app exists for: sending a parcel, finishing a lesson. Opening the app isn't enough, and a background refresh or a push that was only received certainly isn't.

Then I'd fix the details. The period: a day, 7 days or 28 days, where 28 has the same number of each weekday. The time zone in which a day ends. Who counts: signed-in users, and how one person with a phone and a tablet becomes one. What's left out: staff, test accounts, bots.

I'd write it as one sentence with an owner. I'd also keep the events in the fact, so that a stricter version can be calculated for the past. When the definition changes, it gets a new name and a period with both.

### Q2. What are additive, semi-additive and non-additive measures?
An additive measure can be summed across every dimension. Sales amount works over days, products and countries.

A semi-additive one can be summed across some dimensions and not across time. Stock and account balances are the examples: I can add the stock of all warehouses tonight, but adding tonight and tomorrow counts the same items twice. Over time I use the last value or an average.

A non-additive one can't be summed: ratios, averages, percentiles, distinct counts. For ratios I store the numerator and denominator, which are additive, and divide at the end. For distinct counts I keep the ids or a mergeable sketch such as HyperLogLog.

It matters because BI tools sum by default. If I publish a table with a stored rate, somebody will drag it into a chart and get a sum of rates.

### Q3. Two dashboards show different revenue for the same month. How do you handle it?
I'd take the two queries and find the first level where they differ: month, then day, then order. At order level I get a list of ids that are in only one, or have different amounts. Then I group these by reason: cancelled orders, time zone, refunds, VAT, late data, duplicates.

The result is a bridge from one number to the other, with an amount per reason. That changes the talk from "your dashboard is wrong" to "which of these do we want?".

If it's a bug, I fix it and say since when it was wrong. If both definitions make sense, they get two names. The owner of the metric decides which one is called revenue. Then I move the definition out of the dashboards into one model, so that the next report can't drift, and I add a daily check against the source of money.

### Q4. What is a semantic layer, and what does it add over a set of clean tables?
It's a layer between tables and tools where metrics are defined as code: which rows, which formula, which joins, which dimensions are allowed. A tool asks for "revenue by country and month", and the layer writes the SQL.

Clean tables already give most of the value. But a table has a fixed level. A table of sales by country can't answer by product. And distinct counts and ratios can't be rolled up from it. With a semantic layer, the calculation is made at the level somebody asks for, so average order value is right per country and in total.

The cost is one more system to run, learn and secure, and its SQL can be slow. With one BI tool, that tool's own model is usually enough. I'd add a separate layer when several consumers need the same numbers: two BI tools, an API for customers, an AI assistant.

### Q5. Why can't you compute monthly active users from a table of daily active users?
Because the daily number has forgotten who they were. A person who came on ten days is in ten daily counts, and the month should count them once. The sum is too high, and by how much depends on loyalty, so no fixed factor repairs it.

I'd store one row per user per active day. The month is then a distinct count over those rows. It's still small compared with the raw events, because a user with 200 taps has one row.

If even that is too big, I'd store a sketch per day, such as HyperLogLog. Sketches can be merged, so 30 daily ones give the month with an error of a percent or two. That's fine for a trend. For an invoice or a contract, I'd count exactly.

### Q6. What is wrong with this metric table?

```sql
create table daily_kpis as
select order_date, country,
       avg(order_total) as avg_order,
       count(distinct customer_id) as buyers,
       sum(order_total) as sales
from orders_clean
group by order_date, country
```

Only `sales` can be rolled up. For a week, people will average `avg_order`, which gives a day with two orders the same weight as a day with two thousand. They will sum `buyers`, which counts returning customers again and again.

I'd replace `avg_order` with the count of orders. Then any level can divide sales by orders. For buyers, I'd point people to a table with one row per customer per day, or store a sketch.

The name `daily_kpis` also says nothing about rules. Which statuses are in, which time zone, before or after refunds? I'd put that in the description. If a tool offers column defaults, I'd set `buyers` to "don't summarise", so that a chart can't add it up by itself.

### Q7. How do you change the definition of a metric that management looks at every week?
As a release, with a version and a date. First I'd calculate the new definition for the past, at least a year back, and put both lines in one chart. That shows the size of the change and whether the trend is the same.

Then I'd write one paragraph: what changes, why, how the number moves, from when. The owner of the metric approves it, not the data team.

For some weeks I'd show both, with the new one under its own name. After that the old one is marked as retired, stays readable for old reports, and disappears later.

The worst way is an edit in place on a Monday. Someone sees a jump, assumes the business changed, and acts on it. If a target or a bonus depends on the number, the target has to be recalculated too, so I'd ask who has one before I start.

### Q8. Would you let an AI assistant answer business questions on your warehouse?
Yes, with limits, and I'd start with a narrow area. It gets a read-only role that sees modelled tables and no personal data, plus a limit on cost and run time for each query.

For known metrics it should go through the semantic layer, so that "revenue" is the agreed one. Outside those, I'd let it write SQL only on well-described tables and show the query and the definition with the answer. A clear "I don't have that metric" is better than a guess.

I'd build a test set of perhaps 50 real questions with checked answers and run it on every change of model, prompt or tables. Published tests come mostly from vendors and are small, so I'd trust my own set more. And I'd say openly that well-modelled tables with good descriptions improve the answers a lot, whichever model reads them.

### Q9. Who should own a metric, the data team or the business?
The business owns the meaning, the data team owns the implementation. The head of sales decides whether cancelled orders count. We make sure that the code does exactly that, is tested, and is fresh in the morning.

If the data team decides alone, the number is "yours", and people build their own when they don't like it. If the business owns the code too, every department has a version.

In practice I want a name on each important metric, a pull request for each change, and the owner as a required reviewer for the definition. For metrics that cross departments, such as active customer, someone above both has to settle it.

I'd do this for ten or twenty numbers that decisions depend on. Doing it for all 300 columns turns into paperwork that nobody follows.

### Q10. The sales dashboard and the finance report never match exactly. Is that a problem?
Not by itself. They answer different questions. Sales counts orders on the day they are placed. Finance may count revenue on delivery, without VAT, after refunds, in the accounting period, and it closes a month and then books corrections later.

What I want is a gap that is explained and stable. So I'd build a monthly bridge: start at gross sales, take off VAT, move orders not yet delivered, take off refunds, and arrive at finance's number. If a small rest remains, we track its size and set an alert when it grows.

The bridge often finds real bugs, such as a payment method missing from one side. It also lets both reports live in peace, under different names. I'd refuse only one thing: a "correction factor" that makes one report equal the other without a reason.

### Q11. How do you decide whether your company needs a semantic layer now?
I'd count the pain first. How many places define the main metrics? How often did two numbers disagree in the last quarter, and how many hours did that cost? How many tools read the warehouse?

If one BI tool serves everyone, I'd put the measures in its model and keep the logic in tested tables. That's one system less. If we have two BI tools, a customer-facing API and an assistant that all need the same twenty metrics, a separate layer pays off.

I'd run a pilot with five metrics that people argue about, and compare its answers with the current reports. I'd check speed, access rules and how a definition is reviewed and rolled back. I'd also look at the exit: formats differ between products and the shared standard is young, so I'd keep the hard logic in tables and the layer thin.

### Q12. On Monday morning "active users" is 30 percent lower. The CEO asks why. What do you do in the first 30 minutes?
I'd first test whether the drop is real or measured. Is the data complete: did yesterday's load finish, are events of all platforms and countries there, is the count of raw events also down? A drop only on Android points to an app release or a broken event, not to the users.

Next I'd compare with a number from another system: logins on the server, orders, payments. If those are normal, tracking is broken.

Then definition and calendar: was the metric or a model changed on Friday? Is it a public holiday, or was last Monday a campaign day?

After ten minutes I'd write a short message: what we see, what we've ruled out, when the next update comes. I'd mark the dashboard as under investigation. A guess with a reason that turns out to be wrong costs more trust than "we don't know yet, next update at 9:30".

## Problem solving

### Problem 1: Define "churn" for a gym app

A gym chain sells monthly memberships that renew on the day of signing. Members can pause for up to three months. The marketing lead wants "churn per month" on a dashboard. Write a definition, list the cases that need a decision, and say how you store it.

#### Solution

**A first definition:** monthly churn = members whose membership ended during the month and who did not renew, divided by members who were active on the first day of the month.

**Cases that need a decision:**

- **Paused members.** Proposal: they are neither active nor lost. Otherwise a pause looks like churn, and the return looks like a new customer.
- **When does it count?** On the day of notice, or on the day the membership ends? Notice is an early warning, the end is the money. Use the end for churn, and a second metric for notices.
- **Failed payments.** Someone whose card expired isn't gone yet. Give them a grace period, such as 14 days, and correct the past afterwards, or publish the number with a delay.
- **People who joined and left within the month.** They aren't in the denominator, so leave them out of the numerator and report them separately.
- **Returning after two months.** A new member, or a win-back? Pick one.

**Storage:** a daily or monthly snapshot with one row per member and a status (`active`, `paused`, `grace`, `ended`). From it, store `lost_members` and `members_at_start` per month, branch and tariff. The rate is calculated at the end, because it can't be averaged over branches.

Put the recent month in grey on the chart until the grace period is over. Otherwise the last bar always looks wrong and then changes.

### Problem 2: The rate that fell everywhere

A delivery service reports "on time" per city. In May, the rate rose in both cities. The total rate fell. The manager says the total must be a bug. These are the numbers:

```text
month | city  | on_time | parcels
------+-------+---------+--------
April | North |     900 |    1000
April | South |      70 |     100
May   | North |     460 |     500
May   | South |     450 |     600
```

Is it a bug? What do you show the manager?

#### Solution

It isn't a bug. Per city: North went from 90 to 92 percent, South from 70 to 75 percent. In total: April has 970 of 1,100, which is 88.2 percent. May has 910 of 1,100, which is 82.7 percent.

The **mix** changed. In April, most parcels were in North, the easier city. In May, more than half were in South. Each city improved, and the weight moved to the weaker one. This effect is known as Simpson's paradox.

What to show:

1. Both rates, with the number of parcels beside them. A rate without its denominator hides this.
2. The total with April's mix held constant: 1,000 parcels at 92 percent and 100 at 75 percent give 90.5 percent. So the service got better by 2.3 points, and the shift between cities cost the rest.
3. The decision: nothing is wrong with the drivers. If South keeps growing, it needs attention, because it now decides the total.

For the model, it confirms the rule: store `on_time` and `parcels`, never only the rate.

## Recap

- A metric needs a sentence, the rows it counts, a formula, a date with a time zone, a list of what is left out, and an owner.
- Two definitions that are both useful need two names. The word "revenue" belongs to accounting rules, so use it with care.
- Amounts add up. Stock adds up across products but not across time. Ratios, averages and distinct counts don't add up.
- Store the numerator and the denominator, and one row per user per day or a sketch for distinct counts.
- Explain a gap with a bridge: go down to the rows, give each difference a reason and an amount.
- Change a definition like a release: new name, history recalculated, both shown for a while.
- A semantic layer stores metrics as code and writes the SQL at the level asked for. It pays off with several consumers.
- It trusts the tables below. Good modelling and tests come first, for people and for AI assistants.
