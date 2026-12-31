---
title: Slowly Changing Dimensions
summary: "A customer moves, and last month's report changes by itself. How types 1, 2, 3 and 6 treat history, how a fact finds the right version, and what a late change does to a MERGE."
level: advanced
tags: [scd, dimensions, history, merge, as-of-join, late-data]
checked: 2026-12-30
---

## Overview

On 1 April, the outdoor shop Tarn prints its sales by country for March. On 10 April, somebody opens the same report again, with the same dates.

```text
March, printed 1 April     March, opened 10 April
---------+-------          ---------+-------
DE       | 249.0           PT       | 492.0
PT       | 243.0           FR       |  57.0
FR       |  57.0
```

Germany is gone. No order was changed, none was refunded, and the total is still 549 euros. A customer called Ben moved from Germany to Portugal on 2 April. The shop's `customers` table holds one row for Ben, with one country, and it was overwritten. The report joins on that row, so his March tent is now a Portuguese sale.

Is that wrong? It depends on the question. "Where do our customers live, and what have they bought?" wants the new country. "How did Germany do in March?" wants the old one.

A **slowly changing dimension** (SCD) is a table of descriptive data, such as customers or products, whose rows change now and then. The "types" are the agreed ways to treat such a change: overwrite it, keep every version, or keep both views.

Interviewers like this topic because it starts easy and gets hard quickly. They ask for type 1 and type 2, then for the MERGE statement, then: "And if the change arrives two weeks late?"

## How it works under the hood

### Decide per column, by the question

Don't ask "is this dimension type 1 or type 2?". Ask it for each column: **if this value changes, should old facts keep the old value?**

- A typing error in a name: no. Overwrite it.
- The country, for sales by region: yes. The sale happened there.
- The customer's phone number: nobody groups by it. Overwrite it, or leave it out of the warehouse.

A dimension with 40 columns often needs history for three or four of them. History for all of them means a new version each time somebody corrects a comma.

### The types in one table

| Type | What happens on a change | Old facts show |
| --- | --- | --- |
| 0 | Nothing, the first value stays | The original value |
| 1 | Overwrite | The value of today |
| 2 | Close the old row, add a new one | The value of that day |
| 3 | A second column, `previous_country` | Either, one step back |
| 6 | Type 2 rows plus a column with today's value | Both, your choice |

Type 0 suits values that must not move, such as the sign-up channel. Type 3 is rare: it fits one planned change, for example a new split of sales regions where people want to compare old and new for a year.

Type 6 takes its number from 1 + 2 + 3. There is also **type 4**. In Ralph Kimball's books, where the numbering comes from, it moves fast-changing attributes into a small table of their own. Many people use "type 4" for "current table plus history table", so say which one you mean.

### What type 2 looks like

One customer, two rows. Each row is a **version** with a start and an end.

```text
customer_key | country | valid_from | valid_to
-------------+---------+------------+-----------
2/2026-01-11 | DE      | 2026-01-11 | 2026-04-02
2/2026-04-02 | PT      | 2026-04-02 | 9999-12-31
```

Three details carry the design:

1. **The key names a version, not a person.** `customer_id` is 2 in both rows. `customer_key` is unique. Here it is the id and the start date, so that you can read it. Real projects usually hash the two.
2. **The end is not included.** The first row ends on 2 April and the second starts on 2 April. A date `d` belongs to a version when `d >= valid_from and d < valid_to`. With `between`, both ends count, and 2 April would match twice.
3. **The open end is a far date.** `9999-12-31` lets you compare without a special case for null. Null works too, if every query handles it. Pick one for the whole warehouse.

Most tables also carry `is_current`, because many queries want only today's row.

If a value can change twice in a day and that matters, use timestamps for both columns. With dates, only the last value of a day survives.

### A fact finds its version once, at load time

The fact is joined on the customer **and** on time. This is called an **as-of join**: give me the version that was valid at that moment.

Here `orders_by_day` has one row per order, with its date in Berlin.

```sql
select f.order_id, f.order_date, d.customer_key
from orders_by_day f
left join dim_customer d
  on d.customer_id = f.customer_id
  and f.order_date >= d.valid_from
  and f.order_date < d.valid_to;
```

Do this in the load and store `customer_key` in the fact. From then on a report is a plain join on one key, and nobody has to remember the time condition.

Snowflake, DuckDB and ClickHouse also have an `asof join`, which picks the nearest row at or before the date by itself. It's shorter, but it doesn't look at `valid_to`, so a customer who was closed on purpose still matches.

```mermaid
flowchart TD
  O["Order of 2 March, customer 2"] --> Q{"Which version was valid?"}
  Q -->|before 2 April| A["2/2026-01-11: DE"]
  Q -->|from 2 April| B["2/2026-04-02: PT"]
```

### Late changes break the simple load

The usual load compares the new value with the **current** row, closes that row, and opens a new one. It assumes that changes arrive in the order in which they happened.

They don't always. A support tool sends its corrections once a week. A phone was offline. A file was forgotten. Then a change with an old date arrives after a newer one, and it belongs in the middle of the history. The examples below show what the simple MERGE does with it.

The way out is to keep the **raw changes** in a table where rows are only added, and to treat the dimension as a result that can be computed from it again. Two dates matter there: when the change was true (`changed_on`) and when you heard of it (`loaded_at`).

## Code examples

All of this ran in DuckDB 2.0.1. The MERGE also ran unchanged on Postgres 18, apart from the `returning` line.

### Closing and opening with one MERGE

The batch holds four rows: Ben (2) moved, Ana (1) moved, Chloe (3) is unchanged, and customer 9 is new.

`MERGE` compares a source with a target and may update, insert or delete. The difficulty: one source row can do **one** thing, and a move needs two, closing the old version and inserting the new one. The trick is to send changed customers twice, once with an id that matches and once with null, which never does.

```sql
merge into dim_customer as d
using (
  select customer_id as match_id, *
  from changes
  union all
  select null, c.*
  from changes c
  join dim_customer d
    on d.customer_id = c.customer_id
    and d.is_current
    and d.country <> c.country
) as s
on d.customer_id = s.match_id and d.is_current
when matched and d.country <> s.country then
  update set
    valid_to = s.changed_on,
    is_current = false
when not matched then
  insert values (
    s.customer_id || '/' || s.changed_on,
    s.customer_id, s.country, s.changed_on,
    '9999-12-31', true
  )
returning merge_action, customer_key,
  country, valid_from, valid_to;
```

```text
UPDATE | 1/2026-01-04 | PT | 2026-01-04 | 2026-04-20
UPDATE | 2/2026-01-11 | DE | 2026-01-11 | 2026-04-02
INSERT | 9/2026-04-22 | SE | 2026-04-22 | 9999-12-31
INSERT | 1/2026-04-20 | FR | 2026-04-20 | 9999-12-31
INSERT | 2/2026-04-02 | PT | 2026-04-02 | 9999-12-31
```

Two versions closed, three opened, and Chloe wasn't touched. Running the same batch again returned zero rows, because now nothing differs. That makes a retry safe, as long as no newer change came in between.

If the column can be null, write `is distinct from` in place of `<>`. A comparison with null is never true, so `<>` would miss a change from "unknown" to `DE`.

Two separate statements, an `update` and then an `insert`, do the same job and are easier to read. Put them in one transaction. If the job dies between them, the customer has no current row at all.

### The late row

On 2 May a correction arrives: Ana had already lived in Germany from 15 March, before she moved to France on 20 April. The same MERGE takes it without an error. This is Ana's history afterwards:

```text
customer_key | country | valid_from | valid_to
-------------+---------+------------+-----------
1/2026-01-04 | PT      | 2026-01-04 | 2026-04-20
1/2026-03-15 | DE      | 2026-03-15 | 9999-12-31
1/2026-04-20 | FR      | 2026-04-20 | 2026-03-15
```

Nearly everything is wrong here. The current row says Germany, and Ana lives in France. The French version ends before it starts. And her order of 18 March now finds two versions, so an as-of join counts it twice.

### Rebuild the versions from the changes

Keep every value in `customer_log`, starting with the first one you know, with the day it became true and the time it was loaded. Then the versions are a query:

```sql
create view customer_versions as
with one_a_day as (
  select *
  from customer_log
  qualify row_number() over (
    partition by customer_id, changed_on
    order by loaded_at desc
  ) = 1
),
real_changes as (
  select *
  from one_a_day
  qualify country is distinct from
    lag(country) over (
      partition by customer_id order by changed_on
    )
)
select
  customer_id || '/' || changed_on as customer_key,
  customer_id,
  country,
  changed_on as valid_from,
  coalesce(
    lead(changed_on) over w, '9999-12-31'
  ) as valid_to,
  lead(changed_on) over w is null as is_current
from real_changes
window w as (
  partition by customer_id order by changed_on
);
```

`qualify` filters on a window function, as `having` filters on a group. DuckDB, Snowflake, BigQuery and Databricks have it. Postgres doesn't: use a subquery there.

The three steps: keep the last word for each day, drop rows that change nothing, and let each version end where the next one starts. The order of arrival no longer matters.

```text
customer_key | country | valid_from | valid_to
-------------+---------+------------+-----------
1/2026-01-04 | PT      | 2026-01-04 | 2026-03-15
1/2026-03-15 | DE      | 2026-03-15 | 2026-04-20
1/2026-04-20 | FR      | 2026-04-20 | 9999-12-31
```

For a few million customers, rebuild the whole table each night. For more, do it only for the customers in today's batch, in one transaction:

```sql
begin;
create temp table touched as
select distinct customer_id
from customer_log
where loaded_at >= '2026-05-02';

delete from dim_customer
where customer_id in (
  select customer_id from touched
);
insert into dim_customer
select * from customer_versions
where customer_id in (
  select customer_id from touched
);
```

### Facts must follow

Ana's order of 18 March still carries the Portuguese key. So before the `commit`, facts of the touched customers look up their version again:

```sql
update fct_orders f
set customer_key = d.customer_key
from dim_customer d
where d.customer_id in (
    select customer_id from touched
  )
  and f.customer_id = d.customer_id
  and f.order_date >= d.valid_from
  and f.order_date < d.valid_to
  and f.customer_key
    is distinct from d.customer_key
returning f.order_id, f.order_date, f.customer_key;
commit;
```

```text
order_id | order_date | customer_key
---------+------------+-------------
     104 | 2026-03-18 | 1/2026-03-15
```

One fact moved. This is why the fact keeps `customer_id` beside the version key: without it, the repair has to go back to the source. It is also why the key is built from id and start date: versions that didn't change keep their key after the rebuild. With numbers from a sequence, all of Ana's facts would have to be updated.

> [!SENIOR]
> A late change moves numbers in months that are already closed. Technically it's a small update. For finance it can be a problem. Agree on a rule: up to which age do late changes rewrite the past, and who is told? Older ones can start on the day they arrived.

### Both answers from one table

Type 6 adds today's value to every version. A view is enough:

```sql
create view dim_customer_both as
select
  *,
  max(country) filter (where is_current)
    over (partition by customer_id) as country_now
from dim_customer;
```

March sales, with all changes above applied, grouped by each column:

```text
by country       by country_now
---+-------      ---+-------
DE | 333.0       FR | 300.0
PT | 159.0       PT | 249.0
FR |  57.0
```

Both add up to 549. Call the columns `country_at_order` and `country_now` in front of users, or somebody will pick the wrong one.

### Checks after every load

- Each customer has exactly one current row. Customers deleted in the shop are the exception, if you close their last version.
- No version ends before or on its start, and each one ends where the next begins.
- Each fact finds exactly one version.

```sql
select customer_key, valid_to, next_from
from (
  select *, lead(valid_from) over (
    partition by customer_id order by valid_from
  ) as next_from
  from dim_customer
) v
where valid_from >= valid_to or next_from <> valid_to;
```

No rows means healthy. Run on the broken table from the late row, it reports all three of Ana's versions.

## Pitfalls and interview traps

> [!TRAP]
> **Loading facts with `is_current`.** It looks right for today's orders. Reload March in May, and every March order gets the May version. Always look up the version by the date of the fact.

> [!TRAP]
> **History that starts on the day you built it.** The first load gives all customers `valid_from` = today, and older orders find no version. Give the first version an early start, such as `1900-01-01`, and write down that history before your start date is an assumption.

> [!TRAP]
> **Two changes for one customer in one batch.** Postgres stops with "MERGE command cannot affect row a second time". DuckDB 2.0.1 gives no error, and one of the two values wins without a warning. Reduce the batch to one row per customer, or use the rebuild from the log.

> [!TRAP]
> **`between` with shared boundaries.** The old version ends on 2 April and the new one starts on 2 April. `between` includes both ends, so an order of that day is counted twice.

> [!TRAP]
> **Versions for columns nobody asked about.** `last_login` in a type 2 dimension adds a row per customer per day. Put such values in a fact or a snapshot table.

## Interview questions

### Q1. What is a slowly changing dimension? Explain types 1, 2 and 3.
A dimension is a table of descriptions, such as customers or products. "Slowly changing" means its values change now and then: a customer moves, a product gets a new category. The type says what we do with the old value.

**Type 1** overwrites it. There's no history, and old sales appear under the new value. **Type 2** closes the old row with an end date and adds a new one, so each sale stays connected to the value of its day. **Type 3** keeps one previous value in an extra column, which fits a single planned change.

I decide per column. A corrected spelling is type 1. The country used in sales reports is type 2. Type 2 costs more: more rows, a version key, and a load that must handle time. So I use it where somebody would really ask "what was it then?".

### Q2. How does a fact row find the right version of a customer?
By the customer's id and the date of the event. The version is valid from its start date up to, and not including, its end date. So the condition is: same customer, order date greater than or equal to `valid_from`, and less than `valid_to`. It's called an as-of join.

I do this once, when the fact is loaded, and store the version's key in the fact. Reports then use a simple join on one key. I also keep the customer's own id in the fact, because a late correction may force me to look the version up again.

A common mistake is joining on the current row during the load. It works on a normal day and gives wrong results on the first reload of an old month.

### Q3. Write the logic to load a type 2 dimension. Why is a single MERGE awkward?
For each incoming row I compare the tracked columns with the current version. If there's no version, I insert one. If something differs, I set the end date on the current version and insert a new one that starts at the change date. If nothing differs, I do nothing.

A MERGE is awkward because each source row can cause one action, and a change needs two. The known trick is to feed changed rows twice: once with the real key, to close the old version, and once with a null key, which matches nothing and is inserted.

I often prefer two statements in one transaction, because the next person can read them. In both forms I first reduce the input to one row per customer, use a comparison that handles null, and make sure that a second run changes nothing.

### Q4. A customer's change of address arrives two weeks late. What happens in a type 2 table?
With the usual load, damage. It compares with the current version only. So it closes today's version with an end date in the past and makes the old address the current one. You get a version that ends before it starts, and two versions that overlap, so some sales count twice.

I handle it by keeping all changes in an append-only table, with the date the change was true and the time it arrived. For customers touched by a batch, I delete their versions and compute them again: sort by date, drop rows without a change, end each version where the next starts. Then I repoint the facts of those customers.

One question remains for the business: may a late change alter a month that is already reported? I'd agree on a limit with finance and log what moved.

### Q5. The finance team says last quarter's numbers changed, and nobody touched the orders. Where do you look?
At the dimensions. If a report groups by region and customers' regions are overwritten, old sales move with each customer. The sign is that the total is the same and only the split moved.

I'd compare the old and new report by region, take one region that changed, and list its customers. Then I'd look for those whose region was updated since the first report. The shop's audit table or a backup can show it if the warehouse keeps no history.

If the total changed too, it's something else: late orders, refunds booked on the order date, or a changed definition.

The repair is type 2 for region, so that old sales keep it. I'd be honest that history starts now: values that were overwritten before can be restored only if a backup or an old copy still holds them.

### Q6. What is wrong with this query?

```sql
select c.region, sum(f.amount)
from fct_sales f
join dim_customer c
  on c.customer_id = f.customer_id
group by c.region
```

If `dim_customer` keeps versions, this joins each sale to **all** versions of its customer. Somebody who moved twice has three rows, so each of their sales counts three times. The total is too high, and only for customers who changed, which makes it hard to notice.

The fact should store the key of the version that was valid at the time, and the join should use that key. If today's region is wanted, add `and c.is_current`.

To find such queries, I compare the report's total with the plain sum of the fact. To prevent them, I publish a view with one row per customer for people who don't need history, and I keep the versioned table under a name that says so, such as `dim_customer_history`.

### Q7. When would you not use type 2?
When nobody asks about the past value, when the value changes very often, or when the past value was simply an error. A corrected birth date should be overwritten, because the old one was never true.

Values that change daily, such as an account balance or a last login, would flood the dimension with versions. They belong in a fact or a daily snapshot.

For small dimensions there's also a plain alternative: store a full copy per day, with the date in the table. Ten thousand products times 365 days is under four million rows, which is nothing for a columnar database. The join is on id and date, there's no merge and no overlap, and a bad day can be replaced alone. It gets expensive with millions of customers. I like it because a junior colleague can repair it.

### Q8. How do you handle deleted customers?
First I need to know that they were deleted. An incremental load by `updated_at` never sees a row that's gone. I need a delete event from change data capture, a soft-delete flag in the source, or a comparison of all ids now and then.

Then I close the last version with the deletion date and don't open a new one, or I open one with status "deleted". I prefer the second when reports count customers by status. The old versions stay, because old sales still need them. If versions are rebuilt from a change log, the deletion must be a row in that log, or the next rebuild opens the customer again.

A deletion for privacy is different. Then the name, email and address have to go from every version, not only the current one. I keep personal data out of the versioned table for that reason: the history holds country and segment, and the personal columns live in one table by customer id that I can clean in one place.

### Q9. What is type 6, and when is it worth it?
Type 6 is type 2 with an extra column that holds today's value on every version. Each row then says "country at that time" and "country now". The name comes from 1 + 2 + 3, because it mixes overwriting, versions and an extra column.

It's worth it when both questions are asked all the time. A sales manager wants last year's results in the current region structure, so that this year is comparable. Finance wants the regions as they were.

I'd build the extra column in a view over the type 2 table, with a window function, so there's nothing to keep in step. If the view is too slow, I'd store it, and then every change updates all versions of that customer. The names of the two columns matter more than the technique: people must see which one they are using.

### Q10. How do you test a type 2 table?
I check the shape and then the meaning. Shape: exactly one current row per customer, no version that ends on or before its start, and each version ends exactly where the next one starts, so there are no gaps and no overlaps. Each is a query that must return no rows.

Meaning: every fact finds exactly one version, and the total by region equals the plain sum of the fact. That catches both lost and doubled rows.

For the load itself I write small cases with fixed rows: a new customer, a change, no change, two changes in one batch, a change that arrives late, a null that becomes a value, and the same batch twice. The last three are where real loads fail. They run in seconds on DuckDB, so they can run on each pull request.

### Q11. You have type 2 history only since January. Management wants last year's sales by region, "as it was then". What do you offer?
I'd say first what the data can't do: if regions were overwritten last year, the warehouse doesn't know them any more. A report that hides this would be a guess with two decimals.

Then I'd look for other traces. Orders often store a delivery address, and that is a good record of where the customer was on that day. Old exports, backups, printed reports or invoices may help. Database backups are often kept for weeks only, so I'd check early.

If I find a source, I load it into the change log with its real dates and rebuild the versions. For the rest I'd use today's region and mark those rows as assumed, with the share of sales they stand for. "92 percent known, 8 percent assumed" is something management can decide with.

### Q12. Your customer dimension has 80 million customers and the nightly type 2 load takes four hours. What do you do?
I'd measure where the time goes. Usually the load compares all customers with all current rows although one percent changed. So I'd bring in only the changes, from change data capture or a reliable `updated_at`, and touch only those customers.

Next, the tracked columns. If one noisy column causes most of the new versions, I'd take it out. I'd count versions per column change to show it. A hash over the tracked columns makes the comparison cheap, if nulls are handled inside it.

Then the layout: a merge often rewrites whole files that hold matching rows, so I'd separate current and closed versions by partition or cluster on the customer id, and compare the bytes written before and after.

If the business needs only a monthly view, a monthly snapshot might replace the whole mechanism. I'd ask that before tuning.

## Problem solving

### Problem 1: Price changes at a cinema

A cinema chain has `dim_film_ticket` with `ticket_type`, `price` and `category`. Marketing changes prices every few days, and the category twice a year. Reports show revenue by category, as it was, and the average list price per month. The table is type 2 on all columns and has grown to 300 versions for some ticket types. What would you change?

#### Solution

Split by how the values behave:

1. **Category** stays type 2. It changes rarely, and old sales must keep the old category.
2. **The price that was paid** belongs on the sale itself, in the fact, as an amount. Revenue must never be computed from a dimension.
3. **The list price** becomes a fact of its own: one row per ticket type per price change with a start and an end, or a daily snapshot. "Average list price per month" is then an average over days, weighted by how long each price was valid.

Afterwards a ticket type has a handful of versions, and the version key in the sales fact is stable for months.

To migrate, build the new dimension beside the old one from the same history: keep only rows where the category differs from the row before. Map each old key to a new key, update the fact in batches, and compare revenue by category and month before you switch.

### Problem 2: Overlaps in production

A check reports 41 customers with overlapping versions. Revenue by region is 0.3 percent too high. It is 9 a.m., and the board reads the numbers at 11. What do you do, in which order?

#### Solution

1. **Limit the damage.** Tell the report's owner now that revenue by region is slightly too high, and that the total from the plain fact is right if that is what your check shows. Give the next update time.
2. **Look at two of the 41.** Are the extra versions late rows, or did the same batch run twice at the same moment? `loaded_at` and the job log answer that.
3. **Repair from the log.** Rebuild the versions of those 41 customers and repoint their facts in one transaction. Keep a copy of the old rows first.
4. **Check.** No overlaps, one version per fact, sum by region equals the sum of the fact. Then refresh the report.
5. **Without a change log**, end each version at the start of the next one. That removes the double counting. It doesn't prove the history is right, so say so.
6. **After 11.** Make the overlap check block the tables behind it, so that a bad dimension keeps yesterday's report in place. Then replace the load that compares with the current row only, and stop two runs from working at the same time.

## Recap

- Decide per column whether old facts should keep the old value. Type 1 overwrites, type 2 adds a version.
- A version has its own key, a start, and an end that is not included.
- Facts look up their version by the date of the event, once, at load time. Never by `is_current`.
- A MERGE needs changed rows twice: once to close, once to insert. Two statements in one transaction do the same.
- A late change makes the simple load produce overlaps. Keep an append-only change log and rebuild the touched customers.
- After a rebuild, facts of those customers must be repointed. Keep the source id in the fact for that.
- Type 6 answers "then" and "now" from one table. Name the columns so that nobody mixes them up.
- Test for one current row, no gaps or overlaps, and exactly one version per fact.
