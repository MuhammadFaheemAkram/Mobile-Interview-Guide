---
title: Select, Filter and NULL
summary: "How a query is built clause by clause, why a filter and its opposite don't add up to the whole table, and how to sort and page without surprises."
level: core
tags: [sql, postgres, null, where, order-by, distinct]
checked: 2026-12-30
---

## Overview

An outdoor shop has an admin screen with two buttons, **Clothing** and **Not clothing**. The first shows 2 products. The second shows 3. The shop sells 6.

```sql
select count(*) from products where category = 'clothing';   -- 2
select count(*) from products where category <> 'clothing';  -- 3
```

Nothing was deleted, and both queries are correct SQL. The missing product is a map of the Alps. Nobody has given it a category yet, so the column holds `NULL`. Is an unknown category different from clothing? SQL answers "unknown", and a filter keeps only the rows where the answer is **yes**.

A `select` describes the rows you want: where they come from, which to keep, which columns to show, in what order. You don't say how to find them. The database picks the way.

If you've only used an ORM, you already know these parts as `.where()`, `.order_by()` and `.limit()`. This page builds the same thing by hand, one clause at a time, on a table small enough to check with your eyes.

Interviewers start here because it's quick and it separates people. They ask for the order in which a query is evaluated, what `NULL` does in a filter, and why page 2 of a list repeats a row from page 1. Senior candidates get the follow-up: "How would you have noticed?"

## How it works under the hood

### One table, one question

Everything runs on Postgres 18. The shop is called Tarn, and this is its whole product table. Prices are whole cents.

```sql
select id, name, category, price_cents
from products
order by id;
```

```text
 id |      name       | category | price_cents
----+-----------------+----------+-------------
  1 | Rain jacket     | clothing |       12900
  2 | Wool socks      | clothing |        1500
  3 | Tent for two    | camping  |       24900
  4 | Gas stove       | camping  |        4900
  5 | Head torch      | camping  |        3500
  6 | Map of the Alps | (null)   |        1200
```

`(null)` is only how the terminal was told to print a missing value. The stored thing isn't text and isn't an empty string. It is the absence of a value.

The question: **which are the two most expensive products over 40 euros, with the price in euros?** Build it in the order in which the database thinks, not in the order in which you type.

First, the source and the filter. Look at the rows before you go on:

```sql
select *
from products
where price_cents > 4000;
```

```text
 id |     name     | category | price_cents
----+--------------+----------+-------------
  1 | Rain jacket  | clothing |       12900
  3 | Tent for two | camping  |       24900
  4 | Gas stove    | camping  |        4900
```

Then the columns, one of them calculated and given a name with `as`:

```sql
select name, round(price_cents / 100.0, 2) as euros
from products
where price_cents > 4000;
```

```text
     name     | euros
--------------+--------
 Rain jacket  | 129.00
 Tent for two | 249.00
 Gas stove    |  49.00
```

Last, the order and the cut:

```sql
select name, round(price_cents / 100.0, 2) as euros
from products
where price_cents > 4000
order by euros desc, id
limit 2;
```

```text
     name     | euros
--------------+--------
 Tent for two | 249.00
 Rain jacket  | 129.00
```

Working like this, one clause and one look, is also what an interviewer wants to watch.

### The order of evaluation

You type `select` first, but its meaning comes late:

| Step | Clause | What it does |
| --- | --- | --- |
| 1 | `from`, `join` | Builds the rows |
| 2 | `where` | Keeps some rows |
| 3 | `group by`, `having` | Makes groups, keeps some groups |
| 4 | `select` | Calculates the columns |
| 5 | `distinct` | Removes repeated rows |
| 6 | `order by` | Sorts |
| 7 | `limit`, `offset` | Cuts |

So `where` can't use the name `euros`, because that name is born two steps later:

```sql
select name, price_cents / 100.0 as euros
from products
where euros > 40;
```

```text
ERROR:  column "euros" does not exist
LINE 3: where euros > 40;
              ^
```

`order by` comes after `select`, so it can. Postgres has a small extra rule there: the name must stand alone. `order by euros` works, `order by euros * 2` fails with the same error.

This is the order of **meaning**. The planner may run the steps in another way if the result is the same, for example read an index that is already sorted and stop after two rows.

> [!NOTE]
> **Coming from mobile or backend:** it reads like `list.filter{}.map{}.sorted{}.take(2)`. The difference is that nothing here promises a sequence of steps. You describe the result, and the engine is free to rearrange the chain.

### Three answers: yes, no, unknown

A condition in SQL has three possible results: true, false and null. Null means "can't be decided". Put the condition in the `select` list and you can see all three:

```sql
select name,
  category = 'clothing' as is_clothing,
  category <> 'clothing' as is_other
from products
where id in (1, 3, 6)
order by id;
```

```text
      name       | is_clothing | is_other
-----------------+-------------+----------
 Rain jacket     | t           | f
 Tent for two    | f           | t
 Map of the Alps | (null)      | (null)
```

```mermaid
flowchart TD
  A["Condition for one row"] -->|true| B["Row stays"]
  A -->|false| C["Row is dropped"]
  A -->|null| C
```

`where` treats null like false. A `check` constraint does the opposite: it only refuses a row when the condition is **false**. So `check (price_cents > 0)` lets a null price in, unless the column is also `not null`.

Null spreads through `=`, `<>`, `<`, `+` and `||`. In `and` and `or` it depends on the other side:

| Expression | Result | Why |
| --- | --- | --- |
| `null and false` | false | False whatever the unknown is |
| `null and true` | null | Depends on the unknown |
| `null or true` | true | True whatever the unknown is |
| `null or false` | null | Depends on the unknown |
| `not (null)` | null | The opposite of unknown is unknown |

You don't have to memorise it. Ask: "could the answer change if I knew the value?" If yes, the result is null.

### Asking about null on purpose

`category = null` is never true. These tools exist for the job:

- `category is null` and `category is not null` always answer true or false.
- `category is distinct from 'clothing'` means "different, and null counts as a value of its own".
- `coalesce(category, 'none')` gives the first argument that isn't null.
- `nullif(a, b)` gives null when both are equal. `total / nullif(n, 0)` returns null in place of a division error.

The repaired second button:

```sql
select id, name
from products
where category is distinct from 'clothing'
order by id;
```

```text
 id |      name
----+-----------------
  3 | Tent for two
  4 | Gas stove
  5 | Head torch
  6 | Map of the Alps
```

2 plus 4 is 6. On a large table know one detail: `is not distinct from`, the null-safe version of `=`, can't use an ordinary index in Postgres 18. Write `a = x or (a is null and x is null)` there.

### Sorting, ties and cutting

Without `order by` the database promises no order. A small test table often comes back by id. After some updates, or when several processes read the table, it doesn't.

Two more rules matter as soon as you cut the result:

1. **Ties.** If two rows have the same sort value, their order isn't defined and may change between two runs. Add a unique column at the end: `order by placed_at desc, id desc`.
2. **Nulls have a place.** Postgres puts them last in ascending order and first in descending. So "highest first" begins with the rows that have no value.

```sql
select name, category
from products
order by category desc nulls last, id
limit 3;
```

```text
     name     | category
--------------+----------
 Rain jacket  | clothing
 Wool socks   | clothing
 Tent for two | camping
```

MySQL, SQL Server and SQLite treat null as the smallest value, so an ascending list starts with the nulls there. Write `nulls last` or `nulls first` where the engine has it, and nobody has to remember.

`offset 40` doesn't jump to row 41. The database produces 40 rows and throws them away. On the shop's large copy with 2 million orders, reading 20 rows at offset 1,000,000 took thousands of times longer than the first 20, although both used the primary key index.

### distinct works on the whole row

`distinct` removes rows that are equal in **every** selected column. It isn't a function, although people write it like one:

```sql
select distinct (customer_id), status
from orders
where customer_id in (1, 3)
order by customer_id, status;
```

```text
 customer_id | status
-------------+---------
           1 | paid
           1 | shipped
           3 | new
           3 | shipped
```

The brackets change nothing. Customer 1 appears twice, because the pairs differ. For `distinct`, two nulls count as equal, although `null = null` isn't true.

## Code examples

### and binds tighter than or

"Orders of customer 1 that are paid or new." Written without brackets:

```sql
select id, customer_id, status
from orders
where customer_id = 1 and status = 'paid' or status = 'new'
order by id;
```

```text
 id  | customer_id | status
-----+-------------+--------
 109 |           1 | paid
 110 |           3 | new
```

Order 110 belongs to customer 3. The database read it as `(customer_id = 1 and status = 'paid') or status = 'new'`. In a real API, that is one customer seeing another one's order. Use `in`, which needs no brackets:

```sql
select id, customer_id, status
from orders
where customer_id = 1
  and status in ('paid', 'new')
order by id;
```

```text
 id  | customer_id | status
-----+-------------+--------
 109 |           1 | paid
```

### Text filters

`like` compares with a pattern: `%` is any text, `_` is one character. It respects upper and lower case. `ilike` is the Postgres version that doesn't.

```sql
select name
from products
where name ilike '%tent%';
```

```text
     name
--------------
 Tent for two
```

A search box that passes user text into `like` needs care even with bound parameters. A user who types `%` gets everything, and `50%` isn't found as such. Escape the two signs and the backslash, or use `strpos(lower(name), lower('tent')) > 0` when you only need "contains".

Text goes in single quotes. Double quotes are for names of tables and columns, which gives a confusing message:

```sql
select id
from products
where name = "Gas stove";
```

```text
ERROR:  column "Gas stove" does not exist
LINE 3: where name = "Gas stove";
                     ^
```

### Integers divide as integers

```sql
select 12990 / 100 as cut,
  12990 / 100.0 as exact,
  round(12990 / 100.0, 2) as shown;
```

```text
 cut |        exact         | shown
-----+----------------------+--------
 129 | 129.9000000000000000 | 129.90
```

Both sides of the first division are integers, so the result is one too and the cents are gone. Keep cents as integers for sums, divide once at the end, and make one side `numeric`.

### Don't rely on left to right

A programming language stops at the first false in `d != 0 && n / d > 1`. SQL doesn't promise that. The planner may check the conditions in any order. With a join, the division can run while one table is read, before the other table's filter has removed the zeros. So a new plan can bring a division by zero that never happened before.

Put the protection into the expression itself. `values` makes a small table on the spot, here with the columns `n` and `d`:

```sql
select n, d, n / nullif(d, 0) as ratio
from (values (10, 2), (10, 0)) as t (n, d)
where n / nullif(d, 0) > 1 or d = 0;
```

```text
 n  | d | ratio
----+---+--------
 10 | 2 |      5
 10 | 0 | (null)
```

The second row stays because of `d = 0`: its division gives null and no error. `case when d <> 0 then n / d end` protects a division of columns in the same way. Neither depends on which condition runs first.

## Pitfalls and interview traps

> [!TRAP]
> **A filter and its opposite don't cover the table.** `status = 'x'` plus `status <> 'x'` leaves out every row where `status` is null. No error, only a number that is too small. Use `is distinct from`, or make the column `not null`.

> [!TRAP]
> **`not in` with a null in the list finds nothing.** `status not in ('shipped', null)` can be false or null and never true. The same happens when the list comes from a subquery. Use `not exists` for subqueries.

> [!TRAP]
> **"Latest first" with a nullable date.** `order by shipped_at desc limit 1` returns an order that was never shipped, if there is one, because Postgres sorts nulls first in descending order. Add `nulls last`, or filter them out.

> [!TRAP]
> **`limit` without a unique sort key.** Pages overlap or skip rows when many rows share the sort value. Small test data often has no ties, so the bug shows up only in production.

> [!TRAP]
> **`distinct` as a repair.** If a query returns a row twice, a join has usually multiplied it. `distinct` hides that in the list and leaves the sums wrong. Find out why there are two rows first.

## Interview questions

### Q1. In which order is a select statement evaluated?

Logically it starts with `from` and the joins, then `where`, then `group by` and `having`, then the `select` list, then `distinct`, `order by`, and at the end `limit` and `offset`.

That order explains most errors people get. A column alias from the `select` list doesn't exist yet in `where`, but it does in `order by`. An aggregate such as `count(*)` can't be in `where`, because there are no groups at that point, so it goes in `having`.

I'd add that this is the order of meaning and not of execution. The planner can push a filter down into an index, or stop early when there's a `limit`, as long as the result is the same. To see what really happens I look at `explain`.

### Q2. What does NULL mean, and how does it behave in a filter?

Null means there is no value: unknown, or doesn't apply. It isn't zero and, in Postgres, it isn't an empty string. Oracle is the exception that treats an empty string as null.

A comparison with null gives null, so a condition has three results: true, false and unknown. `where` keeps only true. That's why `category = null` finds nothing, and why `category <> 'clothing'` skips the rows without a category.

I ask for it on purpose with `is null`, or `is distinct from` when null should count as a value. The better fix is often in the table: a column is `not null` unless "we don't know" is a real state of the business, and then I want the team to say what it means.

### Q3. Two filters, status = 'active' and status <> 'active', return 700 and 250 rows. The table has 1,000. Explain.

The other 50 rows have a null status. For them both conditions are null, and `where` keeps only true, so they are in neither result.

I'd check with `select status, count(*) from users group by status`, which shows the nulls as a group of their own. Then I'd ask what a missing status means. If it's "not decided yet", the screen needs a third group with a name, and I wouldn't hide those rows inside "inactive". If it should never be missing, I'd fill the 50 rows and add `not null`, so the problem can't come back.

For a quick repair of the second filter I'd write `status is distinct from 'active'`, which gives 300.

### Q4. What is wrong with this query? It should list a customer's open orders.

```sql
select id, status
from orders
where customer_id = 42
  and status = 'paid' or status = 'new';
```

`and` binds tighter than `or`, so this means "paid orders of customer 42, or any new order of anybody". The list shows other customers' orders. If this is behind an API, it's a data leak and not only a wrong list.

The fix is `where customer_id = 42 and status in ('paid', 'new')`, or brackets round the `or`.

The test that finds it needs a second customer with a new order. A test with one customer passes. In review I treat any `or` next to a tenant or owner condition as a reason to stop and read, and I like to have that condition added in one place in the code, away from the optional filters.

### Q5. How do you compare two columns that can both be null?

`a = b` is null when either side is null, so two missing values don't count as equal. When I want them to be equal, I write `a is not distinct from b`. For "something changed", I write `a is distinct from b`, which is what I use to compare an old and a new version of a row.

`coalesce(a, '') = coalesce(b, '')` is the version I avoid. It mixes up "missing" and "empty", and the replacement value may exist in the data one day.

On a big table I check the plan. In Postgres 18 `is not distinct from` can't use a normal B-tree index, so for a lookup I write `a = x or (a is null and x is null)`.

### Q6. Page 2 of a list shows two rows that were already on page 1. Why?

There are two usual reasons. The first is a sort that isn't unique. With `order by created_at desc limit 20 offset 20` and many rows from the same second, their order isn't defined, so each request may arrange them in its own way. I add the primary key as the last sort column.

The second is new data. If two rows arrive at the top between the requests, everything moves down by two, and `offset` counts from the new top. A unique sort doesn't fix that.

What fixes both is paging by position in the data: `where (created_at, id) < (:last_created_at, :last_id) order by created_at desc, id desc limit 20`. The comparison looks at the date first, and at the id only when the dates are equal. With an index on both columns it also stays fast on deep pages, because nothing is read and thrown away. The price is that the user can't jump to page 57.

### Q7. Where do nulls go when you sort?

It depends on the engine, so I say it in the query. Postgres and Oracle treat null as larger than everything: last in ascending order, first in descending. MySQL, SQL Server and SQLite treat it as smaller, so it comes first in ascending order.

The case that hurts is "the most recent one" on a nullable column. `order by finished_at desc limit 1` gives a job that hasn't finished. Either I filter with `finished_at is not null`, or I write `desc nulls last`.

An index matters here as well. A plain Postgres index is ascending with nulls last, so it can be read backwards for `desc nulls first`, which is the default for `desc`. For `desc nulls last` with a small limit the index has to be created that way, or the database has to sort.

### Q8. Is distinct a good way to remove duplicates from a result?

It's right when the question is about different values: which countries do we ship to, which statuses occur. There it says exactly what I mean.

It's wrong as a repair. If a list of customers shows Ana three times, a join gave one row per order. `distinct` makes the list look right, but the database still builds all the rows and then sorts or hashes them. And as soon as somebody adds a `sum`, the total is wrong. If I only want to know whether an order exists, `exists` never multiplies the row.

Two details people miss: `distinct` covers the whole selected row, brackets or not, and it treats nulls as equal to each other. In review I ask the author which join makes the copies.

### Q9. This survey query works in the test and fails in production with "invalid input syntax for type integer". It checks for number questions first. How can that be?

```sql
select a.id
from answers a
join questions q on q.id = a.question_id
where q.kind = 'number'
  and a.value::int > 5;
```

SQL doesn't promise to evaluate `and` from left to right. In the test, the plan may start from the number questions and look up their answers, so the cast `::int` only meets numbers. With more data the planner may read the whole `answers` table first. Then it casts every value, also the text ones, before it knows the kind of question.

I put the protection inside the expression: `case when q.kind = 'number' then a.value::int end > 5`. For other kinds the result is null, and `where` drops the row.

Moving the first check into a subquery isn't a safe fix, because the planner can merge the subquery into the outer query. The same trap exists with a division by zero, and there `nullif(clicks, 0)` is the short protection. In the long run, numbers deserve a number column.

### Q10. When is a nullable column the right choice?

When "we don't know" or "hasn't happened yet" is a real state that the business can explain. `shipped_at` is null until the parcel leaves, and that is honest. A fake date such as 1 January 1970 would end up in an average one day.

I don't want null when there's a clear default. A counter starts at 0. A text field that users may leave blank needs a decision between null and an empty string, otherwise half of the rows have one and half the other, and each query must check both.

The cost of a nullable column is paid in every query after it: filters, `not in`, sorting, sums and client models all need a decision. So my default is `not null`, and a nullable column gets a comment that says what null means. If I see one column with two meanings of null, I'd ask for a status column.

### Q11. A search endpoint has twelve optional filters. How do you write the query?

I build the statement in code and add only the conditions that the caller has set, always with bound parameters for values. The query builder of an ORM does this well. Column names for sorting come from a fixed list, since a name can't be a parameter.

The version I avoid is one fixed text with `(:country is null or country = :country)` twelve times. It works, but it is harder for the planner. If it makes one plan for all calls, that plan has to fit every combination.

Then I ask which combinations people really use. Three of them usually carry most of the traffic, and those get indexes. For the rest I set a statement timeout and a maximum page size, so that one strange search can't hold the database. If users want free text and any mix of fields over a large table, that's the point where I'd talk about a search engine.

### Q12. An executive says the number of "inactive" users in a report is too low. Where do you start?

With the definition, then with the rows that fit nowhere. I'd run one query that shows all states side by side: total, active, inactive and null. If the parts don't add up to the total, some rows were dropped by a filter on a column with missing values.

Then I'd look at when it began. A column that was added last spring is null for everybody who signed up before it. That gives a report that was right for new users only.

The repair has three parts: fix the query, decide what the old rows should contain and fill them, and add a constraint. I'd also tell the readers of the report which past numbers were wrong and by how much. For the future I like a simple check that runs with the report: the groups must add up to `count(*)`. It costs one line and finds this whole family of errors.

## Problem solving

### Problem 1: A filter with three choices

The admin screen gets a dropdown with **Clothing**, **Camping** and **Not set**. The app sends the category as text, and null for "Not set". Write one condition that serves all three.

#### Solution

The parameter itself can be null, so `category = :wanted` finds nothing for "Not set". The null-safe comparison handles all three. `prepare` stores a query with a parameter, `$1`, and `execute` runs it with a value, which is what a database driver does for you:

```sql
prepare by_category (text) as
select id, name
from products
where category is not distinct from $1
order by id;

execute by_category('clothing');
execute by_category(null);
```

```text
 id |    name
----+-------------
  1 | Rain jacket
  2 | Wool socks

 id |      name
----+-----------------
  6 | Map of the Alps
```

Two things to say aloud. "Not set" and "no filter at all" are different requests, so the API must not use null for both: send a separate value or leave the parameter out. And if the table grows, this condition can't use an index on `category` in Postgres 18. In that case the code should pick between `category = $1` and `category is null`, which both can.

### Problem 2: A price list that never jumps

A list of products sorted by category, with the ones without a category at the end, four per page. Rows must not repeat or go missing between pages while nobody changes the data.

#### Solution

The category isn't unique and it can be null. So the sort needs a fixed place for nulls and a unique last column:

```sql
select id, name, category
from products
order by category nulls last, id
limit 4 offset 4;
```

```text
 id |      name       | category
----+-----------------+----------
  2 | Wool socks      | clothing
  6 | Map of the Alps | (null)
```

The first page holds the products 3, 4, 5 and 1, this one the rest. For six products `offset` is fine.

For a long list you'd continue from the last row seen, here clothing with id 1. With a nullable sort column that gets awkward: `(category, id) > ('clothing', 1)` is null for the map, so the last page would lose it. Make every part of the comparison non-null:

```sql
select id, name, category
from products
where (category is null, coalesce(category, ''), id)
    > (false, 'clothing', 1)
order by category is null, coalesce(category, ''), id
limit 4;
```

```text
 id |      name       | category
----+-----------------+----------
  2 | Wool socks      | clothing
  6 | Map of the Alps | (null)
```

False sorts before true, so rows with a category come first. A `not null` column with a real value such as `uncategorised` would make all of this unnecessary.

## Recap

- Meaning runs `from`, `where`, `group by`, `having`, `select`, `distinct`, `order by`, `limit`. An alias works in `order by` and not in `where`.
- A condition is true, false or null, and `where` keeps only true. A `check` constraint refuses only false.
- `x = 'a'` and `x <> 'a'` together miss the null rows. `is distinct from` treats null as a value.
- `and` binds tighter than `or`. Prefer `in`, and use brackets.
- No `order by`, no order. Ties need a unique last sort column, nulls need `nulls last` or `nulls first`.
- `offset` reads and throws away. Continue from the last row for deep pages.
- `distinct` is about the whole row and is no cure for a join that multiplies.
- Protect a division with `nullif` inside the expression. Conditions have no promised order.
- Make columns `not null` unless null has a meaning you can say in one sentence.
