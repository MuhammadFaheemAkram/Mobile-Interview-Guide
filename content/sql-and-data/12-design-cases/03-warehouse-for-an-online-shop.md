---
title: A Warehouse for an Online Shop
summary: "From the shop's Postgres to numbers that finance signs: which month a refund belongs to, why a full copy each night beats a clever one, a comparison with the payment provider, and how to correct a month that is closed."
level: senior
tags: [data-engineering, warehouse, finance, modelling, system-design]
checked: 2026-12-30
---

## Overview

On 1 October, an online plant shop closes September. The report says 230,000 euros, the managing director signs, and the tax office gets its form. In December, somebody opens the same report for September again. It says 150,000.

Nobody touched the code. The report takes all orders of September and subtracts their refunds:

```text
ordered     refunded    amount
2026-09-05              80,000
2026-09-05  2026-09-12  -20,000
2026-09-19              120,000
2026-09-19  2026-11-09  -30,000
2026-09-28              50,000
2026-09-28  2026-10-06  -50,000
```

Four of the lines existed on 1 October, two came later. A plant arrived with a broken pot, somebody waited, and the money went back in November. The report puts that refund into September, because the order was from September. So September gets smaller for as long as customers send plants back.

It's a good answer to "how well did September's orders turn out?" and a wrong one to "what did we book in September?" Both questions came from the same person, in one sentence.

> "Our plant shop runs on Postgres. Finance no longer trusts the reports. Design the warehouse."

There's little volume in this case, and that's the trap: many candidates bring tools for a hundred times the data. Interviewers push on what one row is, which day counts, how you get the data out without losing any, how you prove a total, and what happens to a month that's already closed.

The six steps come from The Data Design Framework.

## Step 1: Ask first

| You ask | They answer | What it changes |
| --- | --- | --- |
| Who decides what with it? | Finance closes the month. Buyers order plants for next week | Two dates for each amount |
| By when? | 7:00 each day. Month closed on working day 3 | One job at night |
| How wrong may it be? | Finance: not a cent without a reason. Buyers: 2% | A daily comparison with the payment provider |
| When is a sale a sale? | When the parcel leaves, without tax | Not at the order, and not at the payment |
| Which currencies? | Euro, pounds and Swedish kronor | Both amounts on each row |
| What exists? | One Postgres, a read replica, 60 dashboards | Dashboards read the replica today, with 60 private formulas |

The fourth answer belongs to finance, not to us. When revenue counts is an accounting rule. I'd write their sentence into the project and ask for an owner by name.

**Out of scope:** the bookkeeping software, advertising costs, and app events, which are a case of their own.

## Step 2: Sums that decide something

```python
orders = 12_000                   # a day
lines = orders * 2.4
three_years = 3 * 365 * (orders * 250 + lines * 120)     # bytes in the shop
copy = three_years * 1.15         # customers, products, refunds, payments
print(f"{orders * 365 / 1e6:.1f} million orders, "
      f"{lines * 365 / 1e6:.1f} million lines a year")
print(f"whole shop: {copy / 1e9:.1f} GB, {copy / 50e6 / 60:.0f} minutes at 50 MB a second")

nights = 35 + 24                  # 35 daily copies, 24 month ends
print(f"{nights} copies at a quarter of the size: {nights * copy / 4 / 1e9:.0f} GB")

hours = 0.5 * 30 + 2 * 22         # nightly job, people on working days
print(f"a month: compute {hours * 3:.0f} dollars, "      # suppose 3 an hour
      f"storage {nights * copy / 4 / 1e12 * 23:.1f}")    # suppose 23 per TB
```

```text
4.4 million orders, 10.5 million lines a year
whole shop: 8.1 GB, 3 minutes at 50 MB a second
59 copies at a quarter of the size: 120 GB
a month: compute 177 dollars, storage 2.8
```

- **Three years of the shop fit on a phone.** *No Spark, no streaming, no lake. One SQL engine.*
- **Everything can be copied in three minutes.** *That's the most important line. It removes the hardest part of the design, see step 5.*
- **59 full copies cost three dollars a month.** *So we keep them, and get a history that the shop itself doesn't have.*
- **People cost more than all of it.** *An engineer who looks after a clever pipeline for one day a month costs more than the warehouse.*

> [!TIP]
> Say it openly: "This is small. The difficulty is in the meaning, so I'll spend my time there." Interviewers who ask this case are often waiting for somebody who dares to draw five boxes.

## Step 3: What is one row?

| Table | One row is | The day it counts for |
| --- | --- | --- |
| `money_lines` | One movement of money: sale, discount or refund of an order line, or shipping of an order | `booked_on` and `order_day`, both |
| `orders` | One order, as it is now | Day of the order |
| `stock_days` | One product on one evening, with the number in stock | That evening |
| `products`, `customers` | One product, one customer | None, they describe |

The main table is the first one. A sale is plus, a refund is minus, and **a row is never changed later**. A refund doesn't edit the sale, it's a new row with its own day. This is how bookkeepers have worked for centuries, and it makes the sum of the column always mean something. If the shop doesn't record which plant a refund is for, that row has no product. Ask the shop to store it, and don't guess one silently.

Such a table of things that happened is called a **fact table**. Tables that describe, such as products, are **dimensions**.

Now the opening again. The first column adds by `booked_on`, the second by `order_day`, over the rows above plus two sales from October, in thousands. To keep it short, every parcel left on the day of its order:

```text
month       by_booking_day  by_order_day
2026-09-01             230           150
2026-10-01              80           130
2026-11-01             -30          NULL
```

The totals of both columns are the same: 280. Finance reads the first, and a late refund no longer moves a closed month. The buyers read the second and see that September's plants came back in large numbers. With one date per row, you'd have to choose who gets the wrong report.

What else belongs into the row: the amount in the customer's currency, the exchange rate that was used and the amount in euro, the tax as the shop charged it, and the price paid. Copy these from the sale. Don't look the price up in `products`, since that is today's price.

> [!SENIOR]
> `stock_days` is a different kind of number. Sales can be added over days, stock can't: 40 ferns on Monday and 40 on Tuesday are 40 ferns. Such numbers are called semi-additive. Add them over products, but take the last day or an average over time. Say this before somebody builds a chart called "total stock in March".

## Step 4: The drawing

```mermaid
flowchart TD
  X["Deletion"] -->|3| S["Shop, replica"]
  S -->|1| N["Full copy, each night"]
  P["Provider files"] -->|1| N
  N -->|1 and 2| C["money_lines, orders"]
  C --> V["Comparison"]
  C -->|1| R["Reports"]
  V -->|stops| R
```

1. **Daily.** At 0:30, a script copies all tables from the replica in one transaction. At 2:00 the provider's file for the day arrives. SQL builds the tables, the comparison runs, and at 7:00 the reports are open.
2. **Repair.** Build from the copies again, with other code or for other days.
3. **Forget.** Names, addresses and mail sit in `customers` alone. Many shops also write the delivery address on each order, and then the copy leaves those columns out. The money rows only know a customer number. A deletion empties one row in the shop, and the next copy brings that. Old daily copies vanish after 35 days, and the month-end copies are stored without the customer table.

The transformations are SQL files in a repository, run in order by a tool such as dbt, with a test for each table. The 60 dashboards lose their private formulas one by one and read `money_lines`.

**Trace one order.** Order 81 is placed on 28 September and paid at once. Nothing is booked yet. On the 30th the parcel leaves: three sale rows and one shipping row, `booked_on` 30 September. On 6 October one plant is refunded: one row with minus, booked on the 6th, `order_day` 28 September.

> [!NOTE]
> **Coming from mobile or backend:** `money_lines` is an append-only log of events, and every report is a view of its state. If you've built an app with a list of actions and a state computed from them, you know the advantage: you can compute the state of any past day again.

## Step 5: Decisions with a price

### Copy everything, or only what changed?

The usual advice is an incremental load: remember the newest `updated_at` that you've seen, and next time ask for everything after it. It looks safe. I tried it on Postgres with two sessions. One starts to write order 1 and takes a while, the other writes order 2 and commits first:

```python
def pull(mark):
    rows = job.execute("""
        select id, updated_at from plant_orders
        where updated_at > %s order by updated_at""", (mark,)).fetchall()
    return [r[0] for r in rows], (rows[-1][1] if rows else mark)
```

```text
run 1 copies [2]
run 2 copies []
in the shop [1, 2]
```

Order 1 is never copied. `now()` in Postgres is the start of the transaction, and the row became visible only at its end. By then, the mark had moved past it. No error, no log line, one order missing for ever. There are more holes: deleted rows send no sign, and a script that corrects data by hand may forget `updated_at`.

| Option | What speaks for it | What speaks against it |
| --- | --- | --- |
| **Full copy each night** | Deletes and late rows are included. A second run repairs everything | Grows with the shop. Changes within the day are lost |
| Only rows with a newer `updated_at` | Small and quick | The three holes above. Needs an overlap and a nightly comparison |
| **Change data capture**: read each change from the database's log | Every change, within seconds, deletes too | One more system. If it stops, the shop's disk can fill with log |

I take the full copy, because it takes three minutes. **I'd change my mind** when it takes longer than 20 minutes, when finance needs the day's numbers at noon, or when we must see each status between two nights. Then I'd choose change data capture, and leave the middle option out.

Two details make the copy correct:

```sql
begin isolation level repeatable read read only;
\copy orders to 'orders.csv' csv header
\copy order_items to 'order_items.csv' csv header
commit;
```

The one transaction gives all tables the same moment. Without it, an order that arrives between two commands has lines and no head. `\copy` is the form for the `psql` program.

And the source is the **replica**, so customers don't feel it. But a replica must also repeat what the main server does. If vacuum removes old rows there that our open transaction may still need, the replica waits, by default up to 30 seconds, and then ends our session with `conflict with recovery`.

Don't split the copy into several transactions, or the tables show different moments again. Raise the limit, `max_standby_streaming_delay`, on that replica above the length of the copy, and let the job repeat the whole copy if it breaks. The price: the replica can fall some minutes behind while we copy.

### Which day gets the correction?

When the third working day is over, finance presses a button and the month's totals go into a small table, `reported`. From then on, that month is frozen. This is needed even with a booking day on each row: `money_lines` is built from the newest copy each night, so somebody who edits an old order in the shop can still move September. A test compares both each night. Whatever we find later is booked in the open month, with a note about the month it belongs to.

**Refused:** building old months again silently. The number on a signed page and in the system must be the same, even if it was wrong. **Price:** the open month contains corrections that aren't its own business. So the report shows them as a line of their own.

### How to store it

One small managed warehouse, stopped when nobody asks. A second Postgres would also do for 8 GB, and if the company has no warehouse yet, I'd offer it seriously. What decides for me is the 60 dashboards. Buyers run heavy questions at 9:00, and a columnar engine, which stores each column apart, reads three columns of ten million lines without touching the rest. Whoever prefers Postgres saves a contract and a bill, and I wouldn't fight about it.

## Step 6: When it's wrong

### The copy of a stale copy

On a Thursday, the replica stops receiving changes at 16:10, because its connection to the main server broke. It still answers questions. At 0:30 our job copies all tables, in three minutes, without an error. The report shows a weak evening.

All tests on the tables pass: keys are unique, nothing is null, totals fit the lines. **The data is consistent and old.** Two checks would see it:

1. **How old is the newest row?** If there's no order after 23:00 in a shop that sells until midnight, stop. Better still, a job writes the time into a small table in the shop each minute, and the copy must contain a value from the last few minutes.
2. **A number from somebody else.** The payment provider sends its own list each night. A copy that stops at 16:10 lacks all payments of the evening.

The second is worth building on day one, since it finds many kinds of mistakes at once. Both sides are first added up to one row per order, because an order can have two payments:

```sql
select order_id,
  o.cents as ours, p.cents as provider,
  case
    when p.order_id is null then 'only here'
    when o.order_id is null then 'only there'
    else 'amount differs'
  end as problem
from ours o
full join provider p using (order_id)
where o.cents is distinct from p.cents
order by order_id
```

```text
order_id  ours  provider  problem
       3  2450      2540  amount differs
       5  3100      NULL  only here
       6  NULL      1990  only there
```

A `full join` keeps rows that exist on one side only, and `is distinct from` treats NULL as a value. Compare payments with payments, not with revenue. Revenue counts at dispatch, so it rarely matches the bank on the same day.

"Only here" may be a bank transfer that didn't go through this provider. "Only there" is the bad one: a customer paid, and we don't know them. Print the list, not only the difference of the totals. In the total, the first line is hidden behind the others. A few open lines are shown on the report itself. More than, say, 20 stop it.

### The backfill: shipping was missing

On 16 December, somebody finds that shipping income of one country was never loaded. October and November are closed. In my small sample, 9.00 is missing in October and 7.00 in November.

First, correct the code and build all lines again from the copies. Then compute what each closed month should have said, minus what was said about it so far:

```sql
insert into corrections
with told as (
  select month, cents from reported
  union all
  select about_month, cents from corrections
), said as (
  select month, sum(cents) as cents
  from told group by month
), now_right as (
  select date_trunc('month', booked_on)::date as month,
    sum(cents) as cents
  from money_lines group by all
)
select $today, month, n.cents - s.cents
from now_right n
join said s using (month)
where n.cents <> s.cents
```

```text
booked_on    about_month  cents
2026-12-16   2026-10-01     900
2026-12-16   2026-11-01     700
```

I ran it twice, and the second run added nothing, because `told` includes earlier corrections. The finance report now shows the closed months as reported, 140.00 and 90.00, and December with its own lines plus a correction of 16.00.

The buyers' report uses the rebuilt lines, so there October is right at once. Two readers, two rules, one set of rows.

**Who has to know:** finance before the run, with the amounts per month. For a large sum or a closed year, they decide if the old report must be corrected officially. That isn't an engineer's decision.

**What I gave up.** No numbers during the day. A status that changed twice between two nights is seen once. Each mistake in a closed month needs an extra line, and people will ask about it.

## Pitfalls and interview traps

> [!TRAP]
> **Large tools for a small shop.** 12,000 orders a day are eight a minute. If your drawing has Kafka and Spark in it, the next question is "why?", and there's no good answer. Say the size, and spend the time on meaning.

> [!TRAP]
> **One date per amount.** With only the order day, closed months move. With only the booking day, nobody can see that one week's plants came back. Keep both and name them clearly.

> [!TRAP]
> **Trusting `updated_at`.** It misses transactions that commit late, deleted rows and hand-made corrections. If you must use it, load again with an overlap of some hours, replace rows by key, and compare counts with the source each night.

> [!TRAP]
> **Computing the past with today's facts.** Today's price, today's exchange rate or today's tax applied to an old order gives a number that never existed. Take what was true at the sale from the sale.

> [!TRAP]
> **Joining lines with payments.** An order with two lines and two payments becomes four rows, and both sums double. Bring each side to one row per order first.

## Interview questions

### Q1. Design the data warehouse for an online shop with 12,000 orders a day. Start with the overview.

I'd first say that it's small: about 10 million order lines a year, some gigabytes. So the difficulty is meaning and trust, and not volume.

Each night, I copy the whole shop from a read replica in one transaction. That takes minutes at this size. The payment provider's file comes in beside it. SQL files then build the tables.

The main table has one row per movement of money: sale, discount, shipping, refund, with plus and minus. Each row has the day it was booked and the day of the order, because finance and buyers ask different questions.

Before the reports open, a job compares our payments with the provider's list, order by order. A few differences are listed on the page, and many stop the report.

Closed months are frozen. Later corrections go into the open month with a note. What I'd ask finance on day one is when a sale counts: at order, payment or dispatch.

### Q2. A closed month shows a different revenue today than on the day it was closed. What can cause that?

Most often, refunds are booked to the day of the original order. Then each return makes an old month smaller. The repair is a day of its own for each movement of money.

Other causes: a job builds all history again each night, and somebody changed a rule or a tax rate. An exchange rate is looked up fresh, so old amounts in kronor move with today's rate. A product moved to another category, so its old sales moved with it. Or orders were deleted in the shop.

I'd find it by comparing two copies. If I keep a copy of each month's end, I can join the lines of then and now and list which rows differ. Without such a copy, it's guessing.

Then I'd freeze: when finance closes a month, its totals are stored, and a test fails if the finance report ever shows something else.

### Q3. How do you get data out of the shop's production database without hurting the shop?

I read from a replica, at night, in one read-only transaction with a fixed snapshot, so that all tables show the same moment.

For a small shop I copy whole tables. It's simple, deletes are included, and a second run repairs a failed one. For large tables, I'd take the changes from the database's log.

What I avoid is a dashboard that reads the production tables directly. One question without an index can slow the checkout.

There are limits on the replica too. It may cancel long queries when they conflict with incoming changes, so I raise its waiting limit above the length of the copy, and repeat the whole copy if it breaks. And it can fall behind, so I check how old the newest row is before I trust the copy.

The account for the job may only read, and only the tables that we need. The table with the password hashes isn't one of them.

### Q4. What is wrong with this incremental load?

```sql
insert into warehouse.orders
select * from shop.orders
where updated_at >
  (select max(updated_at) from warehouse.orders);
```

It can lose rows. In Postgres, `now()` is the start of the transaction. An order that starts to be written before the newest row and commits after our run has an older time. The next run skips it for ever.

It also never starts: in an empty table `max` is NULL, so the first run copies nothing. It needs a `coalesce` with an old date.

It inserts changed orders again. An order that goes from paid to shipped is in the table twice, so it must replace by key.

Deleted orders stay for ever, because nothing tells us about them.

And it trusts that every piece of code sets `updated_at`, also the script that somebody ran by hand in March.

For a table of a few gigabytes, I'd copy it completely. If that's too slow, I'd read again from the mark minus some hours, replace by key, and compare counts and sums per day with the source each night. Beyond that comes change data capture, which reads the log.

### Q5. What is one row in your main table for shop revenue, and why?

One movement of money for one order line. A line that's sold is one row with plus. A discount on it is a row with minus, a refund is another one with minus, and shipping is a row for the order.

The advantage is that the sum of the amount always means something, for any filter: a month, a country, a product. Nobody has to know which status to leave out.

Rows aren't changed afterwards. If a refund comes, I add a row with its own booking day. So I can compute what we knew on any past date.

The alternative is one row per order with columns for amount, discount and refund. It reads nicely, and I'd build it as a second table for people who ask about orders. But a partial refund of one plant doesn't fit in it, and a second refund overwrites the first.

### Q6. This query reports 140 euros of revenue, but the shop sold for 90. Where do the other 50 come from?

```sql
select sum(l.cents) / 100 as revenue,
  sum(p.cents) / 100 as paid
from order_lines l
join payments p using (order_id);
```

From an order with two lines and two payments. Suppose order 1 has lines of 30 and 20 euros, and was paid with 10 by voucher and 40 by card. The join pairs each line with each payment, so it gives four rows. The lines count twice, 100 in place of 50. The second order with one line and one payment for 40 is right. That makes 140.

The payments double as well, so both columns agree and look trustworthy.

The repair: add up each side to one row per order in its own subquery, then join those two. Or don't join them at all, if the question doesn't need both.

As a protection, I'd test the total: revenue from the joined query must be the same as from the lines alone. A doubled sum never raises an error, so somebody has to look for it.

### Q7. How do you prove to finance that the warehouse's numbers are right?

With a source that we didn't make. For payments, that's the provider's nightly list. I compare order by order, and the result is a list of differences with a reason, not just a percentage.

Then a path between numbers. "Payments received: 100. Minus paid but not yet sent: 6. Plus sent on invoice: 4. Minus tax: 15. Revenue: 83." Each step is a query, and finance can follow it with their own totals.

I'd let both systems run side by side for two closed months and explain each difference. It's slow, and it's what builds trust. Usually some of the mistakes turn out to be in the old report.

After that, the comparison runs each night, and the report shows its result. A page that says "3 orders differ, 90 euros" gets more trust than a page that's always green.

### Q8. When does a full nightly copy stop being a good idea?

When it no longer fits into the night, when it disturbs the source, or when the question needs more than one state a day.

I'd set a number early: for example 20 minutes. At 8 GB we need three. If the data doubles each year, we have almost three years, and I can see the day coming on a chart.

Mostly it isn't the whole database that grows. One table, such as page views or stock movements, gets large. Then that one is loaded in a different way, and the other forty stay as they are.

The next step is change data capture. It brings each change within seconds, and also a system that must run always. In Postgres, a reader that stops makes the server keep its log, and the shop's disk can fill up. So I'd set a limit and an alarm for that before the first day in production.

### Q9. How do you handle several currencies in a sales warehouse?

Each row keeps the original amount, the currency, the rate that was used and the amount in the company's currency. The rate is fixed at the moment that finance chooses, for example the day of the booking.

I don't recompute old rows with a new rate. Otherwise last year's revenue changes each morning. A refund is a question for finance: it can use the rate of the original sale or that of its own day, and the difference is a gain or a loss.

For planning, a second number is useful: revenue at a constant rate, which means that all months use the same one. It shows if we really sold more in Sweden, or if the krona rose. It gets its own name and never stands on a finance page.

The rates come from one named source, with one row per currency and day. A test checks that yesterday exists, because a missing rate turns a sale into NULL, and `sum` silently ignores it.

### Q10. You find an error that affects two closed months. What do you do?

First the size, per month, with an example that somebody can check by hand. Then finance hears it from me before anything runs.

I correct the code and build the detailed rows again from stored copies, in a second table, and compare.

The closed months stay as they were reported. I compute what each month should have said minus what was said, and book the difference in the open month, with a note about the month it belongs to. The statement counts earlier corrections, so that a second run adds nothing.

Reports for planning use the corrected rows at once. There, nobody signed anything.

If the amount is large, or the year is closed, the accountant decides if an official correction is necessary. I bring numbers, not opinions.

And I add the check that would have found it: here, the shipping income per country compared with the number of parcels per country.

### Q11. Why not let everybody query the read replica with SQL?

For a small team, it's a fair start, and I wouldn't laugh at it. The problems come later.

The replica has only the present. "What was the stock on 1 March?" can't be answered, because yesterday was overwritten.

The meaning is spread. With 60 dashboards, there are 60 versions of "revenue", and some forget cancelled orders.

The tables are made for the shop. Status numbers, old columns and test orders need an explanation that only two developers can give. And when they rename a column, reports break without anybody knowing.

It also has names and addresses in it, which most readers don't need.

So I'd put a small layer in between: a nightly copy, a few tables with clear names and one definition each. The replica stays for developers who look for a problem of today.

### Q12. The company buys a second shop with its own system. What survives in your design, and what changes?

The main table survives: one row per movement of money, with both dates. The second shop needs its own copy step and its own SQL that brings its data into this form. A column says which shop a row comes from, and it becomes part of each key, because both have an order 1001.

What's harder is the meaning. The other shop may count a sale at payment, keep prices with tax, and call a plant by another number. I'd write a list of these differences with finance before I write SQL.

Products need a mapping table that a person maintains. Customers I'd not merge at first. Two people with the same mail address are probably one person, but the law and the old promises to customers may say something about combining them.

For three months I'd show both side by side, and the sum only when finance agrees with each part.

## Problem solving

### Problem 1: The best customer

The report "revenue per customer group" shows that the group Gold brought 70% of last year's revenue. Gold was introduced in October, for customers who had spent more than 500 euros. What's wrong, and how do you model it?

#### Solution

The report joins last year's sales with the group that a customer has **today**. Gold means "spent a lot", so of course the people who spent a lot brought most of the revenue. The group is a result of the sales and can't explain them. In March, nobody was Gold.

**The model:** a table with one row per customer and period: `customer_id`, `customer_group`, `valid_from`, `valid_to`. A sale is joined with the row that was valid on its day:

```sql
select g.customer_group, sum(m.cents) / 100 as amount
from money_lines m
join customer_groups g
  on g.customer_id = m.customer_id
  and m.booked_on >= g.valid_from
  and m.booked_on < g.valid_to
group by g.customer_group;
```

`valid_to` must be filled for the current row, for example with 9999-12-31, or its sales disappear. A table that keeps old versions like this is called a slowly changing dimension of type 2.

**Where does the history come from?** The shop only stores today's group. Our nightly copies go back 35 days, so the periods since then can be built from them. The month-end copies have no customer table. For older days, say honestly that we don't know.

**A better question** for marketing: of the customers who became Gold in October, how much did they buy in the three months before and the three after? And of similar customers who didn't?

### Problem 2: Midnight in Stockholm

The shop stores times in UTC. The Swedish team sends its newsletter on Saturday evening. They say that your Saturday is always a bit too high and your Sunday too low. The total of the month is right, except for a few orders. Why?

#### Solution

In summer, Stockholm is two hours ahead of UTC, in winter one. An order at 0:30 on Sunday in Stockholm is Saturday 22:30 in UTC. So with days cut in UTC, **each day loses its own first hours and gets the first hours of the next one**. In the night after the newsletter, many people order between 0:00 and 2:00 on Sunday. With us, those orders count for Saturday. Sunday gets the first two hours of Monday in exchange, when hardly anybody buys.

The month is nearly right, since only the first and last hours move.

**Repair:** decide which day counts, once, for all. For the company's finance report, I'd use the company's own zone for every country. For the Swedish team, a second column `local_day`, computed with the zone's name:

```sql
select (placed_at at time zone 'Europe/Stockholm')::date
from orders;
```

This works for a column of the type `timestamptz`. Use the name and never "+2 hours", or it's wrong for half of the year.

Then check the first of each month by hand with finance, because there the zone decides about money.

## Recap

- Say the size first. Three years of this shop are 8 GB, so the work is in the meaning.
- One row per movement of money, plus or minus, never changed later.
- Each row has a booking day for finance and an order day for buyers.
- A full copy each night in one transaction is the safest load, as long as it's quick.
- `updated_at` misses late commits, deletes and hand-made changes.
- A copy can be complete, consistent and old. Check the age of the newest row.
- Compare payments with the provider's list each night, order by order.
- A closed month stays as reported. Corrections are booked in the open month, with a note.
- Price, tax and exchange rate come from the sale, never from today.
- Personal data lives in one table. Money rows know only a number.
