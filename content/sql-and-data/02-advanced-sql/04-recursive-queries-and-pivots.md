---
title: Recursive Queries and Pivots
summary: "Walk trees and graphs with one query and stop safely when the data has a circle, then turn rows into columns and add subtotals without mixing up two kinds of null."
level: advanced
tags: [sql, postgres, recursive-cte, trees, pivot, grouping-sets]
checked: 2026-12-30
---

## Overview

A school orders one camp kit. The packing list from the database asks for 12 tent pegs. On the campsite, two of the three tents can't be fixed to the ground. The table behind the list was right:

```text
 kit         | part        | quantity
-------------+-------------+----------
 Camp kit    | Tent        |        3
 Camp kit    | Cooking set |        1
 Tent        | Peg         |       12
 Tent        | Pole        |        2
 Cooking set | Pot         |        2
 Cooking set | Gas stove   |        1
```

The query had done the hard part. It started at the kit, found the tent, looked inside it and found the pegs. But it returned the quantity of the last step only: 12 pegs in **a** tent. Nobody had told it to carry the 3 along.

Data that contains itself is everywhere: kits made of parts, categories inside categories, managers of managers, replies to replies. You don't know how deep it goes, so you can't write a fixed number of joins. A **recursive CTE** is SQL's answer: a query that uses its own last result to find the next rows, until there are none.

The second half of the page is about shape. A **pivot** turns rows into columns, because people read tables with months on one side and statuses on top. **Grouping sets** add subtotals and a grand total to the same result.

Interviews ask for a tree walk and then: "What if the data has a circle?" For pivots, the usual question is why you must know the columns in advance.

## Recursive queries

The examples run on Postgres 18.

### How the rounds work

```sql
with recursive parts as (
  select part, quantity
  from kit_parts
  where kit = 'Camp kit'

  union all

  select k.part, p.quantity * k.quantity
  from parts p
  join kit_parts k on k.kit = p.part
)
select part, sum(quantity) as needed
from parts
where part not in (select kit from kit_parts)
group by part
order by part;
```

There are two parts. The one above `union all` runs once and gives the start. The one below runs again and again, and the name `parts` inside it means **only the rows of the last round**, not everything so far:

```text
 round | part        | quantity
-------+-------------+----------
     1 | Tent        |        3
     1 | Cooking set |        1
     2 | Peg         |       36   <- 3 * 12
     2 | Pole        |        6   <- 3 * 2
     2 | Pot         |        2
     2 | Gas stove   |        1
     3 | (nothing, so it stops)
```

```text
   part    | needed
-----------+--------
 Gas stove |      1
 Peg       |     36
 Pole      |      6
 Pot       |      2
```

The multiplication `p.quantity * k.quantity` is the repair: each round carries the amount from above. The last `where` keeps only things that aren't kits themselves. The word "recursive" is a bit misleading, because nothing calls itself. It is a loop with a list of open rows.

```mermaid
flowchart TD
  A["Start query: first rows"] --> B["Join the last rows to the table"]
  B --> C{"New rows?"}
  C -->|yes| B
  C -->|no| D["Return the rows of all rounds"]
```

The part below `union all` has rules. An aggregate in it is refused: `aggregate functions are not allowed in a recursive query's recursive term`. So walk first, and sum outside.

### Down, up, and the way there

Tarn's categories are a tree: every row points to its parent, and the top ones point to nothing.

```text
 id |     name     | parent_id
----+--------------+-----------
  1 | Camping      | null
  2 | Tents        | 1
  3 | Family tents | 2
  4 | Stoves       | 1
  5 | Clothing     | null
  6 | Jackets      | 5
```

For a menu you want each child below its parent. `order by depth` doesn't give that. Collect the **path** on the way and sort by it:

```sql
with recursive tree as (
  select id, name, array[name] as path
  from categories
  where parent_id is null

  union all

  select c.id, c.name, t.path || c.name
  from tree t
  join categories c on c.parent_id = t.id
)
select
  repeat('  ', cardinality(path) - 1) || name as category,
  array_to_string(path, ' > ') as path
from tree
order by tree.path;
```

```text
     category     |              path
------------------+--------------------------------
 Camping          | Camping
   Stoves         | Camping > Stoves
   Tents          | Camping > Tents
     Family tents | Camping > Tents > Family tents
 Clothing         | Clothing
   Jackets        | Clothing > Jackets
```

For a breadcrumb, walk **up**: start at one category and join `on parent.id = child.parent_id`. The direction of the join is the only difference. Say it in words before you write it: "from the row I have, which row do I want next?"

### Totals for every level

"Sales of Camping" should include tents and stoves. (To keep it short, every order counts here, also cancelled ones.) Start a walk from **every** category at once, and remember where each walk began:

```sql
with recursive below as (
  select id as top_id, id
  from categories

  union all

  select b.top_id, c.id
  from below b
  join categories c on c.parent_id = b.id
)
select
  t.name,
  count(distinct p.id) as products,
  coalesce(sum(i.quantity * i.unit_price_cents), 0) as sales
from below b
join categories t on t.id = b.top_id
left join products p on p.category_id = b.id
left join order_items i on i.product_id = p.id
group by t.id
order by sales desc;
```

```text
     name     | products | sales
--------------+----------+-------
 Camping      |        3 | 91600
 Tents        |        1 | 72700
 Clothing     |        2 | 51800
 Jackets      |        1 | 38700
 Stoves       |        1 |  4900
 Family tents |        0 |     0
```

`below` is a list of all pairs of a category and something under it, itself included. Six categories give 11 pairs. Such a list, stored as a table, is called a **closure table**: reads become a plain join, and moving a branch becomes more work.

Don't add up the column: tents are counted in "Tents" and again in "Camping".

### Circles

An administrator makes "Family tents" the parent of "Camping". Every row is valid: the foreign key only asks that the parent exists. But now Camping, Tents and Family tents form a circle. Two different things happen:

- A walk **from the top** (`parent_id is null`) no longer finds Camping or anything under it. No error, the branch is only missing.
- A walk **from Tents** never ends. Each round finds one more row it has seen before.

A runaway query doesn't stay in memory. In a small container with a limit of 200 MB for temporary files, the walk over this table with six rows ran for more than a minute and ended like this:

```text
ERROR:  temporary file size exceeds "temp_file_limit" (204800kB)
```

By default, `temp_file_limit` is -1: no limit. Then the disk is the limit.

Since version 14, Postgres has a clause that notices when a row comes back:

```sql
with recursive tree as (
  select id, name, 0 as depth
  from categories
  where name = 'Tents'

  union all

  select c.id, c.name, t.depth + 1
  from tree t
  join categories c on c.parent_id = t.id
)
cycle id set is_cycle using path
select id, name, depth, is_cycle, path
from tree;
```

```text
 id |     name     | depth | is_cycle |       path
----+--------------+-------+----------+-------------------
  2 | Tents        |     0 | f        | {(2)}
  3 | Family tents |     1 | f        | {(2),(3)}
  1 | Camping      |     2 | f        | {(2),(3),(1)}
  2 | Tents        |     3 | t        | {(2),(3),(1),(2)}
  4 | Stoves       |     3 | f        | {(2),(3),(1),(4)}
```

The walk marks the repeated row and doesn't continue from it. Add `where not is_cycle` to hide it. How to refuse the move that makes the circle is in the topic Trees, Tags and Flexible Data.

What else people use:

| Protection | What it does |
| --- | --- |
| `union` in place of `union all` | Drops rows that are **completely** equal. Ends the walk only if no column changes per round |
| `where depth < 20` | Always ends, but cuts a deep tree without telling you |
| An array of visited ids | The manual form of `cycle`, works in more engines |
| `statement_timeout` | The safety belt for everything you forgot |

The first line hides a surprise. With `id, name` alone, `union` stops the walk. Add a `depth` column, and each repeat has a new depth, so no two rows are equal and the query runs forever.

### Speed

Each round is a join on the parent column. Postgres makes no index for a foreign key by itself, so without an index on `parent_id` every round may read the whole table. The number of rounds is the depth of the tree, not the number of rows, so a tree of 100,000 categories and 6 levels needs about 7 rounds.

> [!NOTE]
> **Coming from mobile or backend:** the version with an ORM often loads a category, then its children, then their children: one query per row. The recursive query makes one trip. SQLAlchemy writes it with `.cte(recursive=True)` and `.union_all()`.

## Rows into columns

### A pivot is a group with conditions

The database gives one row per month and status. People want the statuses side by side:

```sql
select
  date_trunc('month', placed_at at time zone 'UTC')::date as month,
  count(*) filter (where status = 'shipped') as shipped,
  count(*) filter (where status = 'paid') as paid,
  count(*) filter (where status = 'cancelled') as cancelled,
  count(*) as orders
from orders
group by 1
order by 1;
```

```text
   month    | shipped | paid | cancelled | orders
------------+---------+------+-----------+--------
 2026-03-01 |       4 |    1 |         0 |      5
 2026-04-01 |       2 |    1 |         1 |      4
 2026-05-01 |       0 |    0 |         0 |      1
```

This is **conditional aggregation**: one group per month, and each column counts only its own rows. The table is read once, however many columns you add. `at time zone 'UTC'` comes first, so that the month doesn't depend on the time zone of the session.

In May, the columns give 0 and the total says 1. The order has the status `new`, and no column asked for it. That's why the last column belongs in every pivot: it shows what your list forgot.

Where `filter` doesn't exist, use `sum(case when status = 'paid' then 1 else 0 end)`. Be careful with `count(case when ... then 1 else 0 end)`: `count` counts everything that isn't null, and 0 isn't null.

### The rest column

Sales by category, with everything else in one column:

```sql
sum(total) filter (
  where category is null
    or category not in ('camping', 'clothing')
) as other
```

The first condition is needed. For Tarn's map, which has no category, `null not in ('camping', 'clothing')` is null and not true. Without the first line, the map is in no column, and the row doesn't add up to its total.

### Why the columns must be known

A query has a fixed list of columns before it runs. The program that reads it needs their names and types. So a plain SQL statement can't say "one column for each status that you find".

You have four ways out:

1. **Write them down.** Right for statuses, weekdays, months of one year.
2. **Two queries.** Read the distinct values first, then let the program build the statement. Quote the names properly, because they come from data.
3. **Return rows and pivot in the client.** A chart or a table component can often do it. This is the most flexible.
4. **Return JSON.** `jsonb_object_agg(status, n)` gives one column with all pairs.

Snowflake, BigQuery, Databricks, SQL Server and DuckDB have a `pivot` keyword, which is a short form of the same idea. Snowflake (with `any`) and DuckDB can also find the values themselves. Postgres has the function `crosstab` in the extension `tablefunc`, and you still have to name the result columns.

### Back again: columns into rows

A survey table has one column per question. That is hard to filter or average. In Postgres, `lateral` with `values` makes one row per question:

```sql
select s.hut, v.question, v.score
from survey s
cross join lateral (
  values ('food', s.food), ('beds', s.beds), ('view', s.view)
) as v (question, score)
where v.score is not null
order by s.hut, v.question;
```

```text
  hut  | question | score
-------+----------+-------
 Lake  | beds     |     3
 Lake  | food     |     4
 Lake  | view     |     5
 Ridge | food     |     2
 Ridge | view     |     5
```

Store data in this long form, and pivot at the end, for the reader. A new question is then a new row and not a new column.

### Subtotals in one pass

`group by rollup (country, category)` groups by both, then by country alone, then by nothing. The result has the details, a subtotal per country and the grand total. For two countries, without cancelled orders:

```text
 country | category | sales | grouping
---------+----------+-------+----------
 FR      | camping  | 24900 |    0
 FR      | clothing |  4500 |    0
 FR      | null     |  1200 |    0
 FR      | null     | 30600 |    1
 PT      | camping  | 11900 |    0
 PT      | clothing | 28800 |    0
 PT      | null     |  1200 |    0
 PT      | null     | 41900 |    1
 null    | null     | 72500 |    3
```

Look at the two lines `FR | null`. One is "products without a category", the other is "all categories". A subtotal row has null in the columns it summed over, so it looks the same as a real null.

`grouping(country, category)` tells them apart. It is a number with one bit per column: 1 for the last column, 2 for the one before it. Here 0 is a detail row, 1 means "category is summed over", and 3 means both. Use it to write real labels, here for all orders:

```sql
select
  case
    when grouping(p.category) = 1 then 'all categories'
    else coalesce(p.category, 'no category')
  end as category,
  sum(i.quantity * i.unit_price_cents) as sales
from order_items i
join products p on p.id = i.product_id
group by rollup (p.category)
order by grouping(p.category), sales desc;
```

```text
    category    | sales
----------------+--------
 camping        |  91600
 clothing       |  51800
 no category    |   2400
 all categories | 145800
```

| Form | Groups you get |
| --- | --- |
| `rollup (a, b)` | (a, b), (a), () |
| `cube (a, b)` | (a, b), (a), (b), () |
| `grouping sets ((a), (b), ())` | Exactly these |

The other way is one query per level, glued with `union all`. It reads the table once for each part. And if you run the levels as separate statements, data may change in between, and the total doesn't match its parts.

## Pitfalls and interview traps

> [!TRAP]
> **A circle in the data.** Foreign keys allow it. A walk from inside the circle never ends, and a walk from the top silently loses the branch. Use `cycle` or a list of visited ids, and set a `statement_timeout`.

> [!TRAP]
> **`union` as protection, with a depth column.** Each repeat has a different depth, so the rows are never equal, and the query doesn't stop.

> [!TRAP]
> **Quantities that aren't carried down.** In a parts list, multiply along the path. Reading only the last level gives plausible numbers that are too small.

> [!TRAP]
> **Two kinds of null after `rollup`.** "No category" and "all categories" look alike. Use `grouping()` for the label, never `coalesce(category, 'Total')`.

> [!TRAP]
> **A pivot without a total column.** A new status appears in no column, and nobody misses it. Keep `count(*)` next to the parts.

## Interview questions

### Q1. What is a recursive CTE, and how does the database run it?

It is a CTE that refers to itself. It has a start query, then `union all` (or `union`), then a second query that uses the CTE's own name.

The database runs the start query once. Then it runs the second part repeatedly. In each round, the CTE's name stands for the rows of the **last** round only. When a round returns nothing, it stops and gives back the rows of all rounds together.

I use it for data with unknown depth: a category tree, an organisation chart, a list of parts inside parts, all replies in a thread. For a fixed depth of two or three, ordinary joins are easier to read.

The two things I always think about are an index on the column that I join on in each round, and what happens if the data contains a circle.

### Q2. Given employees(id, name, manager_id), return everybody below a given manager with their level.

The start is the manager with level 0. Each round joins employees whose `manager_id` is in the last round:

```sql
with recursive team as (
  select id, name, 0 as level
  from employees
  where id = 2

  union all

  select e.id, e.name, t.level + 1
  from team t
  join employees e on e.manager_id = t.id
)
select id, name, level
from team
where level > 0
order by level, name;
```

The last filter removes the manager from their own team. For "all bosses above a person", I turn the join round: start with the person, and join `on e.id = t.manager_id`.

I'd ask whether somebody can have two managers. Then it's a graph and not a tree, and a person can appear twice, on different levels. I'd group by person and take `min(level)`, because `distinct` keeps both rows. And I'd add an index on `manager_id`.

### Q3. How do you stop a recursive query from running forever?

A circle in the data makes it endless, for example a category that is its own grandparent.

In Postgres, since version 14, I add `cycle id set is_cycle using path`. It keeps the list of visited ids for each path and doesn't continue from a repeated one. In other engines I keep that list myself, in an array or a string, and check that the new id isn't in it.

`union` in place of `union all` removes complete duplicates. That is enough when I select only the id, but not when a column such as the depth changes in each round.

A limit on the depth is a simple extra, for example `depth < 50`. I'd raise an error or log it when the limit is reached, because a silent cut gives an incomplete result. Some engines have such a limit built in: by default, SQL Server fails after 100 rounds and MySQL after 1,000. Postgres has none.

And I prevent the circle where it's created: when a parent changes, check that the new parent isn't below the node. A `statement_timeout` for the application's role catches the rest.

### Q4. How do you turn rows into columns in SQL?

With conditional aggregation. I group by what should be a row, for example the month, and write one aggregate per column: `count(*) filter (where status = 'paid') as paid`. In engines without `filter` it is `sum(case when status = 'paid' then 1 else 0 end)`.

It reads the table once and works everywhere. Several warehouses have a `pivot` keyword, which does the same with a shorter syntax.

The columns must be known when I write the query, because a result has a fixed list of columns. If new values can appear, I add a total column, so that a missing one is visible, or I return rows and let the client build the table.

I keep the long form, one row per month and status, in the database and in the lower layers of a pipeline. The wide form is for the last step, where a person reads it.

### Q5. What is wrong with this pivot? The columns don't add up to the total.

```sql
select
  sum(amount) filter (where method = 'card') as card,
  sum(amount) filter (where method = 'paypal') as paypal,
  sum(amount) filter (
    where method not in ('card', 'paypal')
  ) as other,
  sum(amount) as total
from payments;
```

Payments with a null method are in `total` but in no other column. For them, `method not in (...)` is null, and the filter keeps only true. I'd write `where method is null or method not in ('card', 'paypal')`, or `method in (...) is not true`.

A second problem: a column with no matching rows gives null, not 0. If the application adds the columns, the sum is null. I wrap each in `coalesce(..., 0)`.

I'd also look at how the values are written. `PayPal` with capitals would land in `other`.

This is a good example of why the total column should stay in the result. Without it, the missing payments would be found by the accountant in March.

### Q6. What do ROLLUP, CUBE and GROUPING SETS do?

They group by several column lists in one query.

`rollup (year, month)` gives the detail per month, a subtotal per year and the grand total. It follows a hierarchy from right to left. `cube (country, category)` gives all combinations: both, each alone, and the total. `grouping sets` lets me name exactly the groups I want.

Compared with a `union all` of several queries, it is shorter and usually needs fewer passes over the table. Compared with separate statements, it also sees one snapshot of the data, so the total fits the details.

The trap is null. A subtotal row has null in the columns it doesn't group by. If the data has real nulls there too, I can't tell them apart by looking. The function `grouping(category)` returns 1 for a subtotal row and 0 for a real value.

`cube` over many columns grows quickly: 5 columns give 32 groupings.

### Q7. You have a table with 40 columns like answer_1 to answer_40. What do you do with it?

I turn it into rows: one row per person and question, with the answer. In Postgres, I do it with `cross join lateral (values (1, answer_1), (2, answer_2), ...)`, in other engines with `unpivot`.

In the wide form, "average per question" needs 40 expressions, a new question needs a schema change, and "who answered nothing" is a condition with 40 parts. In the long form, all of these are ordinary groups and filters.

I'd write the 40 lines with a small script from the column list, not by hand. After the load I check the count: rows times 40, minus the nulls I removed.

The long form has costs: more rows, and one type for all answers. If questions have very different types, I'd keep text plus a type, or separate tables.

I'd ask where the table comes from. If a form tool exports it, I keep the raw export as it is, and make the long table in the next step.

### Q8. When is a recursive query the wrong tool for a tree?

When the tree is read very often and rarely changes. A menu that is shown on every page shouldn't be calculated for each request. I'd cache the result, or store the path in each row, such as `camping/tents/family`, and find everything under a branch with a prefix search.

For questions like "sum of everything below each node" on a large tree, a closure table helps: all pairs of ancestor and descendant, stored. Reads are a simple join. The price is that moving a branch changes many rows.

It's also the wrong tool for heavy graph questions, like the shortest path in a road network with millions of edges. A recursive CTE explores all paths and doesn't stop at the best one. A graph library or a graph database is made for that.

For a tree with a few thousand rows and an index on the parent, the recursive query is fine, and I don't add a second structure that has to be kept in step.

### Q9. A recursive query was fast for a year and now takes minutes. How do you investigate?

First I check that it ends at all. I run it with a `statement_timeout` and a limit on the depth, and count the rows per depth. In a healthy tree, the numbers rise and then fall to zero. If they stay constant or grow with the depth, there is a circle, or a node can be reached on many ways.

If there is a circle, I find it with the `cycle` clause, repair the row, and add a check where parents are changed.

If the counts are normal, I read the plan with `explain (analyze, buffers)`. In the recursive part I look for a sequential scan with many `loops`: that is a missing index on the parent column. The planner guesses badly inside recursion, because it doesn't know how many rows a round will have, so I compare estimated and real rows.

> [!SENIOR]
> During the incident, I'd first cancel the runaway sessions and watch the disk, because temporary files can fill it and stop writes for everybody. The cause comes second.

### Q10. A product manager wants a table with one column per week, for any period. How do you deliver it?

I'd return one row per week and metric, and let the tool that shows the table do the pivot. The query stays the same for 4 or 60 weeks. Most dashboard tools have a pivot table.

In SQL, the number of columns is fixed when the statement is prepared. Building the statement in code is possible: first read the weeks, then generate one expression per week. But then every period is a different statement, column names change each week, and whoever consumes the result can't rely on it.

If it's an export to a spreadsheet, I'd build the wide form in Python with a data frame pivot, just before writing the file.

I'd also ask what they do with 60 columns. Often the real wish is a line chart, or this week next to last week and the same week last year. That is three fixed columns.

> [!SENIOR]
> I treat wide tables as a display format. If a pipeline stores them, every new week is a schema change, and every consumer has to handle it.

### Q11. Subtotals in a report don't match the sum of the details. What could be the reason?

I see several honest reasons and some bugs.

**Distinct counts don't add up.** A customer who bought in two categories is counted in both, but once in the total. That's correct, and it needs a note.

**A tree counted twice.** If the list shows parents that include their children, adding all lines counts the children again.

**Rounding.** Shares or amounts rounded per line give a slightly different sum.

**Different moments.** If total and details come from two queries, an order may have arrived in between. One query with `rollup` avoids that.

**Nulls.** A detail list that filters `category in (...)` drops rows without a category, and the total keeps them.

I'd take one small group, find the rows that are in the total and not in the details, and look at one of them.

> [!SENIOR]
> I'd decide with the reader which behaviour is right and write it below the table: "a customer can appear in several categories". An unexplained difference costs more trust than the number is worth.

## Problem solving

### Problem 1: All routes between two huts

`trails(hut_a, hut_b, km)` lists hiking trails, which can be walked in both directions. Find all routes from Lake to Summit of at most 20 km that visit no hut twice.

```text
 hut_a  | hut_b  | km
--------+--------+----
 Lake   | Forest |  4
 Lake   | Ridge  |  7
 Forest | Ridge  |  5
 Forest | Pass   |  9
 Ridge  | Summit |  3
 Pass   | Summit |  6
```

#### Solution

First make both directions explicit. Then walk, carry the path and the distance, and use the path to avoid circles. In a graph with trails in both directions, there are circles everywhere: Lake, Forest, Lake is one.

```sql
with recursive both_ways as (
  select hut_a as a, hut_b as b, km from trails
  union all
  select hut_b, hut_a, km from trails
),
routes as (
  select b as hut, km, array[a, b] as path
  from both_ways
  where a = 'Lake'

  union all

  select t.b, r.km + t.km, r.path || t.b
  from routes r
  join both_ways t on t.a = r.hut
  where t.b <> all (r.path)
    and r.hut <> 'Summit'
    and r.km + t.km <= 20
)
select array_to_string(path, ' > ') as route, km
from routes
where hut = 'Summit'
order by km;
```

```text
             route              | km
--------------------------------+----
 Lake > Ridge > Summit          | 10
 Lake > Forest > Ridge > Summit | 12
 Lake > Forest > Pass > Summit  | 19
```

The three conditions keep the work small: don't revisit, stop at the goal, stop when it's too long. The number of routes still explodes in a large network, because the query lists **all** of them. Say that for a real map you'd use an algorithm for shortest paths outside the database.

## Recap

- A recursive CTE is a loop: start rows, then join the **last** round's rows, until nothing is new.
- Say the direction in words: from the row I have, which row do I want next?
- Carry what you need along the path: depth, names, distance, multiplied quantities.
- Circles: `cycle`, a list of visited ids, a timeout. `union` doesn't help when a column changes each round.
- Put an index on the parent column.
- A pivot is `group by` with one filtered aggregate per column, and a total column to catch what you forgot.
- Columns of a query are fixed before it runs. Dynamic ones belong in the client.
- Subtotals: `rollup`, `cube`, `grouping sets`. Label them with `grouping()`, because a subtotal's null looks like a real one.
