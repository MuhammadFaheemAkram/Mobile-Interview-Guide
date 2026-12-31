---
title: Data Quality Tests
summary: "Six checks that find most broken loads, where to put them so that they stop a wrong number in time, what to do with bad rows, and why equal row counts prove very little."
level: core
tags: [data-quality, sql, dbt, quarantine, reconciliation]
checked: 2026-12-30
---

## Overview

```text
04:52  dbt run    daily_sales               OK
05:00  mail       Sales of 4 May: 4,040.00 EUR  (38 readers)
05:04  dbt test   unique_orders_order_id    FAIL 1
```

The test did its job. It found an order that was in the table twice, one of several mistakes in that night's file. But it ran four minutes after the mail had left, so 38 people started their morning with a wrong number. The right one was 871.00.

A **data quality test** is a question to the data that has a known right answer: "Is any order in here twice?" You ask it again with every load, because the code can be perfect and the data still wrong. A file arrives twice, an app sends an empty field, a colleague adds a new status.

Two things decide if such tests help. **What** you ask: five or six simple checks find most of the damage. And **where** you ask: before anybody reads the table, with a clear rule for what happens on red.

Interviewers begin with "How do you make sure that the data is right?" Weak answers name a tool. Good ones name a check, its place, and what happens to the bad rows. Then they ask how you know that nothing is **missing**, and that's where most candidates stop.

## How it works under the hood

### A test is a query for bad rows

The usual form: write a query that returns the rows that break the rule. Nothing comes back, so the test passes.

```sql
select order_id
from orders_next
group by order_id
having count(*) > 1;
```

Tools such as dbt, Soda or Great Expectations run many of these, with names, thresholds and a report.

This isn't a unit test. A **unit test** feeds invented rows into your code and runs when the code changes. A **data test** looks at today's real rows and runs when the data changes. You need both: one finds your mistakes, the other finds everybody else's.

### Six checks that find most problems

| Check | Question | Typical cause of red |
| --- | --- | --- |
| Not empty | Did anything arrive? | Failed export, wrong date |
| Unique | Is each key there once? | File sent twice, join that multiplies |
| Present | Is the needed field filled? | Failed conversion, app bug |
| Known values | Is the status one we handle? | New feature in the shop |
| Reference | Does the customer exist? | Tables loaded in the wrong order |
| Plausible | Is the amount possible? | Cents and euros mixed |

The first one looks silly and is needed. An empty table has no duplicates, no empty fields and no strange amounts. All the other checks look for bad rows, so on zero rows they all pass.

Null needs its own check: `total not between 0 and 200000` is unknown for a missing total, so the plausible check doesn't report it.

Begin with the tables that people act on, and with the columns that go into a sum, a join or a filter.

### Where the tests stand

```mermaid
flowchart TD
  A["Raw: as it came"] --> B["Next version, not visible"]
  B --> C{"Checks"}
  C -->|fine| D["Publish: swap the tables"]
  C -->|some bad rows| E["Quarantine them"]
  E --> D
  C -->|broken| F["Stop, old version stays"]
```

This pattern is called **write, audit, publish**. You build the new version under another name, test it there, and only then let readers see it. If it fails, readers keep yesterday's table: old, but right. For most reports that's the better kind of wrong, as long as the page shows its date.

Testing after the publishing tells you about a problem that your readers already have.

There's a second place: right after the load, on the raw data. A failure there says "the source sent something odd", and you know whom to call. The same failure five tables later costs you an hour of searching.

### Stop, hold back or warn

Each check needs its reaction, written down before the first alarm:

| Reaction | When | Example |
| --- | --- | --- |
| Stop | The whole table can't be trusted | Empty, duplicate keys |
| Hold back rows | A few rows are bad, the rest is usable | Amount missing |
| Warn | Strange, but numbers stay right | Customer not loaded yet |

A warning needs an owner and an end. If the same yellow line stands there for three weeks, either repair it, change the limit or delete the check. Otherwise people learn to skip the list, and the next real one is in it.

Limits can be a share: "stop if more than 5% are held back". One bad order in 50,000 shouldn't stop the finance report. A quarter of the orders should.

### Quarantine: hold back, don't throw away

A **quarantine table** takes the rows that failed, with the reason and the day. It beats a silent `where total is not null`, because that filter loses money without telling anybody.

Three rules keep it honest:

1. **Show it.** The report says "3 orders held back". Otherwise a hidden problem became a hidden gap.
2. **Somebody empties it.** Repair at the source, or change the rule, then load the rows again.
3. **It has personal data too.** It needs the same access rules and the same deletion as the real table.

### Reconciliation: is everything here?

All checks so far look at rows that arrived. None can see a row that didn't. For that you ask the source and compare: **reconciliation**.

Compare three things for a closed period: number of distinct keys, a sum, and, when they differ, the keys themselves. "Closed" matters: if the shop is still selling while you count, the two sides differ for a good reason. Compare yesterday, not today.

In autumn 2020, 15,841 positive Covid tests in England were missing from the daily figures. The files with the results had become larger than the next system could load, says the official statement. Nothing looked broken inside the data that did arrive. A comparison of "rows sent" with "rows loaded" would have shown it on the first day.

### What tests can't tell you

A test checks a rule that somebody thought of. It doesn't know that the shop now counts gift cards as sales. It doesn't see that all amounts are 3% too low, because each one looks normal.

So add two things: a view of the usual size and distribution, which has its own topic in this section, and a person from the business who looks at new numbers before they're official.

## In practice

### A day with planted mistakes

Tarn is a small shop. On 4 May it had eight orders. The nightly job reads a CSV file with them and writes `orders_next`. I use DuckDB here, the SQL also runs on Postgres with small changes.

```sql
create table raw_orders as
select *
from read_csv('orders_2026-05-04.csv', all_varchar = true);

create table orders_next as
select
  order_id::int as order_id,
  customer_id::int as customer_id,
  status,
  try_cast(total_cents as int) as total_cents
from raw_orders;
```

Everything lands as text first. The conversion is a second step, so a strange value can't stop the load, and you can still see what really came. `try_cast` gives null for text that isn't a number. It isn't strict: the text `35.00` becomes 35.

```text
order_id  customer_id  status    total_cents
111       1            paid      12900
112       2            paid      24900
112       2            paid      24900
113       4            paid
114       3            returned  4900
115       9            paid      12900
116       7            paid      300000
118       8            paid      28400
```

Eight orders in the shop, eight rows here. It looks fine, and only two rows are without a problem.

### All checks in one view

```sql
create view failures as
select 'order_id is unique' as rule, order_id
from orders_next
group by order_id
having count(*) > 1
union all
select 'total is present', order_id
from orders_next
where total_cents is null
union all
select 'status is known', order_id
from orders_next
where status is null
   or status not in ('new', 'paid', 'shipped', 'cancelled')
union all
select 'customer exists', o.order_id
from orders_next o
where not exists (
  select 1 from customers c where c.id = o.customer_id)
union all
select 'total is plausible', order_id
from orders_next
where total_cents not between 0 and 200000;
```

```text
rule                failures  example
order_id is unique  1         112
total is present    1         113
status is known     1         114
customer exists     1         115
total is plausible  1         116
```

That's the view counted per rule. Five red checks, and five different stories:

- **112** was sent twice. Harmless, if you keep one.
- **113** had `35,00` in the file: euros with a comma, where cents belong. With a dot it would have passed as 35 cents.
- **114** isn't wrong. The shop has a new status, `returned`, and nobody told us.
- **115** belongs to a customer who registered late that evening, after the customers were loaded. Tomorrow it's fine.
- **116** should be 3000. Somebody multiplied cents by 100 again.

So red doesn't mean "bad row". It means "somebody has to decide", and the decision is different each time.

### The row that isn't there

Now the comparison with the shop's own database for the same day:

```text
side       rows  orders  cents
shop       8     8       92000
warehouse  8     7       408900
```

Rows agree: 8 and 8. One order twice and one missing cancel each other out. Distinct keys and the sum tell the truth. A join by key then names each difference:

```sql
with w as (
  select
    order_id,
    any_value(total_cents) as total_cents,
    count(*) as copies
  from orders_next
  group by order_id
)
select
  coalesce(s.order_id, w.order_id) as order_id,
  s.total_cents as shop,
  w.total_cents as warehouse,
  w.copies
from source_orders s
full join w on w.order_id = s.order_id
where s.total_cents is distinct from w.total_cents
   or w.copies <> 1
order by order_id;
```

```text
order_id  shop   warehouse  copies
112       24900  24900      2
113       3500              1
116       3000   300000     1
117       1500
```

Order 117 is the one that no check could see. `is distinct from` is needed here, because `<>` with a null gives unknown and would hide exactly 113 and 117.

On a table with a billion rows you don't join everything. Compare count and sum for each day first, then look at keys only for the days that differ.

### Publish only what passed

The rules move into two groups: some stop everything, some hold back rows.

```python
BLOCK = {
    "has rows": """
        select 'none' where not exists (select 1 from orders_next)""",
    "order_id is unique": """
        select order_id from orders_next
        group by order_id having count(*) > 1""",
}
HOLD = {
    "total is present": "total_cents is null",
    "total is plausible": "total_cents not between 0 and 200000",
    "status is known": """status is null or status not in
        ('new', 'paid', 'shipped', 'cancelled')""",
}
MAX_HELD = 0.05
```

```python
def publish(db):
    for rule, sql in BLOCK.items():
        bad = db.execute(sql).fetchall()
        if bad:
            raise SystemExit(f"STOP {rule}: {bad[:3]}, old table stays")
    any_rule = " or ".join(f"({c})" for c in HOLD.values())
    total, held = db.execute(f"""
        select count(*), count(*) filter (where {any_rule})
        from orders_next""").fetchone()
    print(f"{held} of {total} orders held back")
    if held > MAX_HELD * total:
        raise SystemExit("STOP too many held back, old table stays")
    db.execute("begin")
    db.execute(f"""create or replace table orders_quarantine as
        select * from orders_next where {any_rule}""")
    db.execute(f"delete from orders_next where {any_rule}")
    db.execute("drop table if exists orders")
    db.execute("alter table orders_next rename to orders")
    db.execute("commit")
    print("published", total - held)
```

Four different days:

```text
## the file as it came
STOP order_id is unique: [(112,)], old table stays
## after removing exact copies
3 of 7 orders held back
STOP too many held back, old table stays
## an empty file
STOP has rows: [('none',)], old table stays
## a normal day, one bad order in 100
1 of 100 orders held back
published 99
```

`select distinct` removes 112's exact copy. If two rows with one key **differ**, `distinct` keeps both. Then you need a rule such as "the newest wins", and the test stays red until you have one.

This version keeps only the last quarantine. A real one appends, with the load day and the reason. The swap works because DuckDB and Postgres can roll back `drop` and `rename`. In Postgres, views and access rights hang on the old table, so give them to the new one in the same transaction. In a warehouse where these commands end the transaction, use its own way: `alter table ... swap with` in Snowflake, or a branch on an Iceberg table.

### The same in dbt

dbt keeps the checks beside the model, and a missing customer is a `relationships` test. This is the spelling that version 2 demands and 1.12 accepts too, with the values under `arguments`:

```yaml
models:
  - name: orders
    columns:
      - name: order_id
        data_tests: [unique, not_null]
      - name: status
        data_tests:
          - accepted_values:
              arguments:
                values: [new, paid, shipped, cancelled]
              config:
                severity: warn
```

The opening came from two commands: `dbt run`, then `dbt test`. One command, `dbt build`, tests each model before it builds the next. On our bad day, with dbt 1.12:

```text
1 of 7 OK created sql table model main.orders .. [OK 8]
...
5 of 7 FAIL 1 unique_orders_order_id ........... [FAIL 1]
6 of 7 SKIP relation main.daily_sales .......... [SKIP]
7 of 7 SKIP exposure sales_mail ................ [SKIP]
```

`daily_sales` keeps the old number. But look at line 1: `orders` itself was already replaced when the test ran. Whoever reads `orders` directly sees the double row. For a table with direct readers, build it under a private name first.

A `warn` doesn't change the exit code. A build with only warnings ends with 0, so the scheduler is green and only the log knows.

## Pitfalls and interview traps

> [!TRAP]
> **"The row counts match, so the load is complete."** One row twice and one missing give the same count. Compare distinct keys and a sum, then the keys.

> [!TRAP]
> **Only tests that search for bad rows.** An empty table passes `unique`, `not_null` and `accepted_values`. Add "has rows", better "has about as many rows as usual".

> [!TRAP]
> **Filtering bad rows away in the model.** `where total_cents is not null` makes the test green and the revenue wrong. Hold them back, count them, show the count.

> [!TRAP]
> **`unique` on a key that you made yourself.** A new number for each row is always unique, also for a copy. Test the key from the business: order id, or order plus product.

> [!SENIOR]
> Talk about the reaction, not the number of tests. "We have 40 tests on 9 tables. Six of them stop the load, each has an owner, and last quarter they stopped it four times. Three were real." That says more than "800 tests, 98% coverage".

## Interview questions

### Q1. How do you make sure that the data in a warehouse is correct?

I check at three points. When data arrives: is it there, is it complete against the source, does it have the expected columns? Before I publish a table: keys unique, needed fields filled, values known, references exist, amounts plausible. And over time: are size and distribution like on other days?

Each check has a reaction. Some stop the load, so readers keep yesterday's version. Some put single rows into quarantine. Some only warn, with an owner.

I'd start small, with the five tables that people really decide on. Then I add a check after each real incident, because that's a mistake that has proved it can happen.

And tests only check rules that somebody thought of. For the meaning of a number I need the finance colleague who says "that can't be, we had a holiday".

### Q2. What is the difference between a unit test and a data test?

A unit test checks my code with rows that I invented. It runs when code changes, in the pull request, and gives the same result every time. For example: an order with a refund must give a net amount of zero.

A data test checks today's real rows. It runs with each load in production, and it can turn red although nobody touched the code, because the source changed.

They find different things. A wrong join condition should fail in the unit test. A file that was delivered twice shows only in the data test.

If a team has only data tests, each logic mistake is first found with real data in production. If it has only unit tests, it learns about a new status value from a user. When money is involved, I want both, and the unit tests cover the awkward cases: no rows, a null, two rows with the same time.

### Q3. Which tests would you add first to an orders table?

First, that it isn't empty and that the newest order is from yesterday. Many bad mornings are that simple.

Then the order id: unique and never null. Duplicates are the most expensive mistake, because each join multiplies them.

Then the columns that go into numbers. The amount is present and in a possible range. The status is one of the values that our revenue rule knows. If there's a new one, somebody has to say if it counts.

Then the customer exists. I'd make that a warning, because a customer who registered last night may arrive one load later.

Finally one comparison with the shop database for the closed day: number of orders and sum of amounts.

That's fewer than ten checks. I'd leave the notes field and the browser version alone, until somebody uses them for a decision.

### Q4. A uniqueness test fails at five in the morning. What should the pipeline do?

It should stop before readers see the new table, and keep the last good version. Then it tells the person on duty which test failed, how many keys, and two or three examples. With that you see in a minute if it's one order or all of them.

Why stop and not warn? A double key doesn't only make one row wrong. Each join on it multiplies, so sums in all later tables grow, and nobody sees where it began.

Whether somebody gets woken up depends on the use. A report for ten o'clock can wait until eight. A feed that sends parcels at six can't.

The repair begins with the question why it's twice. If they're exact copies from a repeated file, I load that day again in a way that replaces it. If the rows differ, I need a rule for which one counts, and that comes from the shop's team, not from me.

### Q5. What is a quarantine table, and what can go wrong with it?

It's a table for rows that failed a check. The good rows go on, the bad ones wait there with the reason and the load day, until somebody repairs or accepts them.

It's useful when single rows are bad and the rest can be trusted. One order without an amount shouldn't stop the report for a whole country.

It goes wrong in three ways. Nobody looks at it, so it slowly becomes a place where revenue disappears. Too much goes in: if 30% are held back, the published number is misleading, so I stop above a limit. And it's forgotten in other rules. It holds personal data, so access rights and deletion requests apply to it as well.

So I show the number of held rows in the report itself, and I have one owner who looks at it each working day. If a kind of error stays for a month, we either fix the source or change the rule.

### Q6. How do you find out that rows are missing in the warehouse?

I can't see it in the warehouse alone. All rows that are there may be perfect. So I compare with the source.

For a closed day I ask both sides for the number of distinct orders and the sum of the amounts. Distinct is important. If one order came twice and another is missing, the plain counts are the same.

If the numbers differ, I narrow it down: by hour or country, then a full join on the key for that part only. That gives me the ids, and the ids usually tell the story. All from one hour: a page of the API failed. Only one country: a new shop system isn't connected.

Two traps: time zones, because "4 May" in the shop may be local time. And the moment of counting, because orders still change. So I compare a day that's over, and I allow a small difference only if I can explain it.

### Q7. What is wrong with this check?

```sql
-- must be 0
select count(*)
from orders o
join customers c on c.id = o.customer_id
where o.total_cents < 0
   or o.status not in ('new', 'paid', 'shipped', 'cancelled');
```

The inner join is the main problem. An order whose customer doesn't exist falls out before the check looks at it. So the rows that are most likely broken are never tested. I'd check the orders without a join and write a separate query for missing customers.

Then the nulls. If the amount is null, `< 0` is unknown. If the status is null, `not in` is unknown. A row with both missing passes. I'd add `or total_cents is null or status is null`.

It also returns only a number. Two rules are mixed in it, so "3" doesn't say what's wrong. I'd return the order ids and the name of the rule.

And on an empty table it says 0, so "fine". It needs a second check that there are rows for the day.

### Q8. What does "write, audit, publish" mean?

You write the new version of a table where readers don't see it, you check it there, and then you make it visible in one step.

It solves a timing problem. If you first replace the table and then test, readers may use the wrong data for minutes, and a mail may already have gone out. With this order, a failed test means that readers keep the last good version.

The step at the end should be atomic. In Postgres I rename two tables in one transaction, and give the new one the same rights. Snowflake can swap two tables. With Iceberg I can write to a branch and move the main one to it after the check.

The cost is some storage for two versions, and a decision that people should know: on a bad day the report is old. So it shows its date.

### Q9. Your team has 900 data tests, and 60 of them are yellow every morning. What do you do?

I'd treat it as broken, because nobody can find the real problem among 60 old ones.

First I'd group the 60. Usually a few causes make most of them: one column that's no longer filled, a list of allowed values that nobody updated, a limit that was a guess.

Then each group gets a decision within two weeks. Repair at the source, change the rule with a reason, or delete the test. I need the owner of each table for that, and a table without an owner is a finding of its own.

Then I sort what's left by what depends on it. Tests on finance tables stop the load. Tests on tables that no report has read for three months go away.

The aim is that the list is empty on a normal morning. Then one yellow line is news. And I'd ask the same question for each new test in review: who does what when it turns red?

### Q10. How would you compare two copies of a table with two billion rows?

Not row by row at first. I compare summaries per day: count, sum of one or two amounts, and a hash over the row contents that doesn't depend on the order, for example the sum of the row hashes. Both sides compute this where the data is, and I only move a few hundred lines.

If the summaries for a day agree, I'm done with that day. If not, I go down: by hour or by a part of the key, then a full join for that small piece.

The hash needs care. Both systems must write values in the same way: the same decimals, time zone, and text for null. Otherwise everything differs. With two different engines I often compare counts and sums only, and take some thousand random rows for a full comparison.

I'd run it for the last few days each night, and for older data once a week, because old days change as well after corrections.

### Q11. Management wants "a data quality score" for each table. What do you answer?

I'd ask what they want to decide with it. Usually it's "can I trust this report?" One number from 0 to 100 answers that badly, because 98 can mean "two unused columns are empty" or "revenue is counted twice".

I'd offer three facts per report. Is it complete and from today? Did it pass the checks that its owner calls important? How many days in the last quarter was it late or wrong? The last one is a promise that we can measure and improve.

A score has another problem. If teams are measured by it, they add easy tests and remove the hard ones, and the number goes up.

So I'd show a simple state beside each important report. And once a quarter I'd report incidents: how many wrong numbers did users find before we did? If that goes down, quality goes up.

## Problem solving

### Problem 1: Choose the reactions

A library loads its loans every night. Last night's load has these findings: (a) 14 of 9,200 loans have no book id. (b) 1 loan id appears twice, with different return dates. (c) The table has 9,200 rows, the usual number for a Tuesday is about 9,000. (d) 2,300 loans have a branch code `B12` that isn't in the list of branches. Decide for each: stop, hold back, warn or nothing. Say what you'd find out.

#### Solution

**(a) Hold back.** 0.15% of the rows. Show "14 loans held back" and look for a pattern: same branch, same scanner?

**(b) Stop, or repair with a rule.** The id must be unique, or each join doubles that loan. The two return dates suggest an older and a newer version of one row. If the source has a time of change, "the newest wins" is a good rule, agreed with the library system's owner. Then the test stays, and stays green.

**(c) Nothing.** 2% more is normal.

**(d) Don't publish yet, call somebody.** A quarter of all loans from an unknown branch isn't a typing error. Probably a new branch opened, or two were merged and got a new code. The loans are real, so holding back 2,300 of them would make all numbers wrong. Ask, add the branch to the list, load again. If nobody answers, a report by city can wait, and the total number of loans can go out with a note.

The pattern: one strange row is about the row, a quarter of the table is about your list.

### Problem 2: The warehouse always has a little less

Each morning the comparison shows 0.1 to 0.3% fewer orders in the warehouse than in the shop for the day before. The team has set the limit to 0.5%, "because it's always like that". What do you do?

#### Solution

A small constant gap has a cause, and a limit hides it.

1. **Get the ids** for one day with a full join on the key. At 50,000 orders a day it's about 100.
2. **Look at their time.** Near midnight: the two sides cut the day in different time zones, or orders placed at 23:59 are committed after the export started. Spread over the day: orders that were changed or came late, for example from phones without a connection.
3. **Look again at the same day one week later.** If the gap is closed, rows arrive late, and the comparison is only too early. If it's still there, they're lost for good.

Then repair the cause: the same definition of the day on both sides, or a load that fetches the last three days again and replaces them. After that, set the limit near zero.

And say what it's worth: 0.2% of the orders, if they're really lost, is about 0.7 days of revenue a year.

## Recap

- A data test is a query that returns bad rows. It runs with each load.
- Six checks: not empty, unique, present, known values, reference, plausible.
- Test before readers see the table: write, audit, publish. On red, the old version stays.
- `dbt run` then `dbt test` finds the problem after it is public. `dbt build` stops what comes next.
- Each check has a reaction: stop, hold back or warn. A warning without an owner is noise.
- Quarantine counts, shows and gets emptied. A silent filter loses money.
- Missing rows are only visible in a comparison with the source. Distinct keys and sums, not row counts.
- Red means that somebody has to decide. A new status isn't a bad row.
