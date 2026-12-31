---
title: The SQL Behind the ORM
summary: "Enough SQL to read what SQLAlchemy sends and to pass the SQL round: joins, grouping, NULL logic, CTEs, window functions and upserts, with the ORM version first."
level: core
tags: [sql, sqlalchemy, postgres, joins, window-functions, cte]
checked: 2026-12-23
---

## Overview

Every morning a job writes to customers who have never ordered. On Tuesday it found 1,214 people. On Wednesday it found zero, with no error in the log.

```sql
SELECT id, email FROM customers
WHERE id NOT IN (SELECT customer_id FROM orders);
```

In between, somebody had bought as a guest, and that order was saved with `customer_id` as `NULL`, which means "unknown". Is customer 17 "not in" a list with an unknown value? SQL answers "unknown" again, and `WHERE` keeps only rows that are true. One guest removed every customer from the result. The ORM's `not_in()` does the same.

**SQL** is the language that a relational database understands. SQLAlchemy writes it for you, but it doesn't hide it. A `select()` in Python has the same parts as a `SELECT` in SQL, in almost the same words. If you can read one, you can read the other.

You describe the **result** you want, not the steps. "Customers with more than 70 in paid orders" is one statement. Postgres decides how to find them.

Interviewers ask about SQL even when the job uses an ORM. Slow endpoints are usually slow queries, and you can't fix a query that you can't read. Many companies also have a short SQL round: a join, a group and a "top one per customer".

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** think of a chain of `filter`, `map` and `Dictionary(grouping:)` over a list. A query does the same to a set of rows, but **next to the data**. Loading 100,000 orders to sum them in Python moves them all over the network. The query sends back one number.

## How it works under the hood

### The logical order of a query

You write `SELECT` first, but it is not evaluated first. The logical order is:

```mermaid
flowchart TD
  A["FROM and JOIN: build the rows"] --> B["WHERE: keep some rows"]
  B --> C["GROUP BY: put rows in groups"]
  C --> D["HAVING: keep some groups"]
  D --> E["SELECT and window functions"]
  E --> F["DISTINCT"]
  F --> G["ORDER BY"]
  G --> H["LIMIT and OFFSET"]
```

This order explains most beginner errors:

- `WHERE` can't use a name you created in `SELECT`, because it doesn't exist yet. `ORDER BY` can.
- `WHERE` can't use `sum()` or `count()`, because there are no groups yet. `HAVING` can.
- `WHERE` can't use a window function. Put it in a CTE and filter outside.

It is the order of **meaning**. Postgres may run the steps differently, as long as the result is the same.

### Joins: combining tables

| Join | What you get |
| --- | --- |
| `JOIN` (inner) | Only pairs that match |
| `LEFT JOIN` | All rows from the left, nulls where nothing matches |
| `FULL JOIN` | All rows from both sides |
| `CROSS JOIN` | Every row with every row |

A right join is a left join written the other way round, so people rarely use it.

One thing to keep in mind: a join can **multiply** rows. A customer with three orders appears three times.

### NULL: the third answer

`NULL` means "unknown". A comparison with something unknown is also unknown, so SQL logic has three values: true, false and null. `WHERE` keeps only rows where the condition is **true**.

| Expression | Result |
| --- | --- |
| `NULL = NULL` | null |
| `NULL <> 'x'` | null |
| `NULL IS NULL` | true |
| `NULL OR true` | true |
| `NULL AND true` | null |

Aggregates such as `sum` and `avg` skip nulls. `sum` over no rows gives null and not 0, so wrap it in `coalesce(..., 0)`.

### Seeing the SQL

You have three ways to look:

- `print(stmt)` shows the statement with placeholders.
- `create_engine(url, echo=True)` logs every statement that is sent.
- `stmt.compile(...)` with `literal_binds` puts the values in, for pasting into a SQL console.

In real requests the driver sends the values **separately** from the text, as asyncpg and psycopg 3 do, or quotes them safely itself, as psycopg2 does. Either way a value is never read as SQL. That is why `select()` is safe from SQL injection.

## Code examples

### The sample data

Four customers and six orders. The examples below use them. Each `sql` block shows what SQLAlchemy sends, with the values filled in and new lines added for reading.

```python
import os
from datetime import date

from sqlalchemy import ForeignKey, and_, create_engine, exists, func, select
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column


class Base(DeclarativeBase): ...


class Customer(Base):
    __tablename__ = "customers"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str]
    city: Mapped[str | None]


class Order(Base):
    __tablename__ = "orders"
    id: Mapped[int] = mapped_column(primary_key=True)
    customer_id: Mapped[int] = mapped_column(ForeignKey("customers.id"))
    total: Mapped[int]
    status: Mapped[str]
    day: Mapped[date]
```

```python
engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)
db = Session(engine)

people = [(1, "Sara", "Madrid"), (2, "Omar", "Madrid"),
          (3, "Lena", "Berlin"), (4, "Noor", None)]
db.add_all(Customer(id=i, name=n, city=c) for i, n, c in people)
db.flush()
rows = [(1, 1, 30, "paid", 5), (2, 1, 50, "paid", 9), (3, 1, 20, "new", 9),
        (4, 2, 70, "paid", 6), (5, 3, 70, "paid", 8), (6, 3, 10, "new", 6)]
db.add_all(
    Order(id=i, customer_id=c, total=t, status=s, day=date(2026, 1, d))
    for i, c, t, s, d in rows
)
db.commit()


def show(stmt) -> None:
    for row in db.execute(stmt):
        print(*row)


print(select(Order.id).where(Order.status == "paid"))
```

```text
SELECT orders.id 
FROM orders 
WHERE orders.status = :status_1
```

### Joins: inner and left

An inner join drops Noor, who has no orders. A left join keeps her:

```python
show(
    select(Customer.name, func.count(Order.id).label("orders"))
    .outerjoin(Order)
    .group_by(Customer.id)
    .order_by(Customer.id)
)
```

```text
Sara 3
Omar 1
Lena 2
Noor 0
```

```sql
SELECT customers.name, count(orders.id) AS orders
FROM customers LEFT OUTER JOIN orders ON customers.id = orders.customer_id
GROUP BY customers.id ORDER BY customers.id
```

SQLAlchemy found the `ON` condition from the foreign key. `count(orders.id)` skips nulls, so Noor gets 0. With `count(*)` she would get 1, because the left join made one row for her.

Selecting `customers.name` is allowed although we group by `id`. Postgres knows that the primary key decides the name.

### GROUP BY and HAVING

```python
spent = func.sum(Order.total)
show(
    select(Customer.name, spent.label("spent"))
    .join(Order)
    .where(Order.status == "paid")   # filters rows, before grouping
    .group_by(Customer.id)
    .having(spent > 70)              # filters groups, after grouping
)  # -> Sara 80
```

```sql
SELECT customers.name, sum(orders.total) AS spent
FROM customers JOIN orders ON customers.id = orders.customer_id
WHERE orders.status = 'paid'
GROUP BY customers.id
HAVING sum(orders.total) > 70
```

To count several things in one pass, give the aggregate its own filter:

```python
paid = func.count().filter(Order.status == "paid")
new = func.count().filter(Order.status == "new")
show(select(paid, new).select_from(Order))  # -> 4 2
```

```sql
SELECT count(*) FILTER (WHERE orders.status = 'paid'),
       count(*) FILTER (WHERE orders.status = 'new')
FROM orders
```

### NULL in filters

Who does not live in Madrid? The first version forgets Noor, whose city is unknown:

```python
show(select(Customer.name).where(Customer.city != "Madrid"))  # -> Lena
print("--")  # -> --
other = Customer.city.is_distinct_from("Madrid")
show(select(Customer.name).where(other).order_by(Customer.id))
# -> Lena
# -> Noor
```

`IS DISTINCT FROM` treats null as a normal value. To test for null, write `Customer.city.is_(None)`, which becomes `IS NULL`.

### Rows without a match

"Customers with no orders" is a classic. `NOT EXISTS` says it directly:

```python
has_order = exists().where(Order.customer_id == Customer.id)
show(select(Customer.name).where(~has_order))  # -> Noor
```

```sql
SELECT customers.name FROM customers
WHERE NOT (EXISTS (SELECT * FROM orders WHERE orders.customer_id = customers.id))
```

The inner query uses a column of the outer one. This is called a **correlated subquery**. Postgres doesn't really run it once per customer: it turns it into a special join.

### CTEs: naming a step

A **CTE** (common table expression) is a named query at the top, used like a table below. Here we want customers who spent more than the average customer:

```python
per = (
    select(Order.customer_id, func.sum(Order.total).label("spent"))
    .group_by(Order.customer_id)
    .cte("per_customer")
)
average = select(func.avg(per.c.spent)).scalar_subquery()
show(
    select(Customer.name, per.c.spent)
    .join(per, per.c.customer_id == Customer.id)
    .where(per.c.spent > average)
)  # -> Sara 100
```

```sql
WITH per_customer AS (
  SELECT orders.customer_id AS customer_id, sum(orders.total) AS spent
  FROM orders GROUP BY orders.customer_id
)
SELECT customers.name, per_customer.spent
FROM customers JOIN per_customer ON per_customer.customer_id = customers.id
WHERE per_customer.spent > (SELECT avg(per_customer.spent) FROM per_customer)
```

A CTE makes a long query readable from top to bottom, like local variables in a function.

### Window functions: a group value on every row

`GROUP BY` turns many rows into one. A **window function** looks at related rows but **keeps every row**. `OVER` says which rows belong together and in what order.

"The biggest order of each customer" uses it. Number the orders inside each customer, then keep number 1:

```python
position = func.row_number().over(
    partition_by=Order.customer_id,
    order_by=(Order.total.desc(), Order.id),
)
ranked = select(
    Order.customer_id, Order.id, Order.total, position.label("rn")
).cte("ranked")
show(
    select(ranked.c.customer_id, ranked.c.id, ranked.c.total)
    .where(ranked.c.rn == 1)
    .order_by(ranked.c.customer_id)
)
```

```text
1 2 50
2 4 70
3 5 70
```

```sql
WITH ranked AS (
  SELECT orders.customer_id AS customer_id, orders.id AS id,
         orders.total AS total,
         row_number() OVER (PARTITION BY orders.customer_id
                            ORDER BY orders.total DESC, orders.id) AS rn
  FROM orders
)
SELECT ranked.customer_id, ranked.id, ranked.total
FROM ranked WHERE ranked.rn = 1 ORDER BY ranked.customer_id
```

This "top N per group" pattern is the most useful one to know by heart. The others you will meet:

| Function | Gives |
| --- | --- |
| `rank()` | Position; ties share it, then a gap: 1, 1, 3 |
| `dense_rank()` | Position; ties share it, no gap: 1, 1, 2 |
| `lag(x)`, `lead(x)` | The value in the row before or after |
| `sum(x) OVER (ORDER BY ...)` | A running total |

### Upsert: insert or update in one statement

An **upsert** inserts a row, or updates it if the key already exists. In Postgres this is `ON CONFLICT`. It needs a unique constraint to detect the conflict:

```python
import os

from sqlalchemy import create_engine, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column


class Base(DeclarativeBase): ...


class PageViews(Base):
    __tablename__ = "page_views"
    page: Mapped[str] = mapped_column(primary_key=True)
    views: Mapped[int]


engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.create_all(engine)

stmt = insert(PageViews).values(page="/home", views=1)
stmt = stmt.on_conflict_do_update(
    index_elements=[PageViews.page],
    set_={"views": PageViews.views + stmt.excluded.views},
)
with Session(engine) as s:
    for _ in range(3):
        s.execute(stmt)
    s.commit()
    print(s.scalars(select(PageViews.views)).one())  # -> 3
```

```sql
INSERT INTO page_views (page, views) VALUES ('/home', 1)
ON CONFLICT (page) DO UPDATE
SET views = (page_views.views + excluded.views)
```

`excluded` is the row that you tried to insert. The `insert` comes from the `postgresql` dialect, because `ON CONFLICT` isn't in the SQL standard.

## Pitfalls and interview traps

> [!TRAP]
> **A filter on the right table turns a left join into an inner join.** `LEFT JOIN orders ... WHERE orders.status = 'new'` removes customers without orders, because null is not `'new'`. Put the condition into the `ON` part.

> [!TRAP]
> **`NOT IN` with a null in the list returns nothing.** `x NOT IN (1, NULL)` can never be true. If the subquery can give one null, you get zero rows and no error. Use `NOT EXISTS`.

> [!TRAP]
> **No `ORDER BY` means no order.** Rows often come back by id in a small test. After updates, or with a parallel scan, they don't. `LIMIT` without `ORDER BY` returns any rows it likes. Add a unique column as the last sort key, or paging can skip and repeat rows.

> [!TRAP]
> **Integer division.** In Postgres `1 / 2` is `0`. For a percentage in raw SQL, cast to `numeric` first. SQLAlchemy's `/` adds the cast for you, and its `//` keeps the integer result.

> [!TRAP]
> **`DISTINCT` as a repair.** If a query returns duplicates, a join multiplied the rows. `DISTINCT` hides that, costs a sort or a hash, and doesn't fix a wrong `sum`. Find the join.

## Interview questions

### Q1. In what order is a query evaluated, and why does it matter?

Logically: `FROM` and joins, `WHERE`, `GROUP BY`, `HAVING`, then `SELECT` with window functions, `DISTINCT`, `ORDER BY`, and `LIMIT` at the end.

It explains the rules that seem random. I can't use an alias from `SELECT` in `WHERE`, because `WHERE` comes earlier. I can use it in `ORDER BY`. An aggregate condition goes in `HAVING`, because groups don't exist before that. And a window function can only be filtered from outside, in a CTE or subquery.

This is the logical order, and the planner is free to run it differently. For example, with an index on the sort column and a `LIMIT 20`, Postgres can read 20 rows from the index and stop, instead of sorting the whole table.

### Q2. What is the difference between an inner join and a left join?

An inner join returns only the pairs that match. A left join returns every row of the left table, and fills the right side with nulls when there is no match.

I choose by asking what should happen to a row without a partner. For "orders with the customer's name", each order has a customer, so an inner join is right. For "all customers with their number of orders", I want to see the ones with zero, so I need a left join and `count(orders.id)`.

In SQLAlchemy it is `.join()` and `.outerjoin()`.

I also think about multiplication. If the right side has many rows per left row, the left row is repeated, and that changes counts and sums.

### Q3. What is wrong with this code? It should list all customers with their new orders.

```python
show(
    select(Customer.name, Order.id)
    .outerjoin(Order)
    .where(Order.status == "new")
    .order_by(Customer.id)
)
# -> Sara 3
# -> Lena 6
```

Omar and Noor are missing. The left join kept them, but with nulls or with other orders on the right side. Then `WHERE` threw them away. In effect it is an inner join.

The condition must be part of the join, so that it decides **what matches** and not what is kept:

```python
is_new = and_(Order.customer_id == Customer.id, Order.status == "new")
show(select(Customer.name, Order.id).outerjoin(Order, is_new).order_by(Customer.id))
```

```text
Sara 3
Omar None
Lena 6
Noor None
```

My rule for a left join: a filter on the left table goes into `WHERE`, a filter on the right table goes into `ON`.

### Q4. When do you use WHERE and when HAVING?

`WHERE` filters rows before they are grouped. `HAVING` filters groups after the aggregates are calculated.

"Customers who spent more than 70 on paid orders" needs both. `status = 'paid'` is about one order, so it goes into `WHERE`. `sum(total) > 70` is about the group, so it goes into `HAVING`.

A condition on the group key works in either place, and Postgres often moves it to the `WHERE` step by itself. I still write it in `WHERE`, because it says what I mean: this is about rows, not about a result of the group.

### Q5. What do count(*), count(column) and count(distinct column) return?

`count(*)` counts rows. `count(city)` counts rows where `city` is not null. `count(distinct city)` counts the different non-null values. In our sample data with cities Madrid, Madrid, Berlin and null, they give 4, 3 and 2.

The difference matters most after a left join. A customer without orders still has one row with nulls, so `count(*)` says 1 and `count(orders.id)` says 0.

About speed: there is a myth that `count(1)` is faster than `count(*)`. In Postgres it isn't. All of them have to visit the matching rows or index entries, so an exact count of a huge table is slow. For a page header that says "about 2 million", I use an estimate from the statistics or a stored counter.

### Q6. How does NULL behave, and where has it surprised you?

Null means unknown. Any comparison with it gives null, and `WHERE` only keeps true. So `city = NULL` finds nothing, and `city <> 'Madrid'` misses rows with no city. I use `IS NULL`, or `IS DISTINCT FROM` when null should count as a value.

The worst surprise is `NOT IN` with a subquery. If one value inside is null, the whole result is empty. No error, only an empty report. That is why I write `NOT EXISTS`.

Others: `sum` over zero rows is null, so I add `coalesce`. Text joined with a null using `||` becomes null. Nulls sort last in ascending order in Postgres and first in descending, unless I say `NULLS LAST`.

The best protection is in the model: columns are `NOT NULL` unless "unknown" really is a valid answer.

### Q7. How do you find customers who never ordered?

I have three options.

`NOT EXISTS` with a correlated subquery is my first choice. It reads like the question, it handles nulls correctly, and Postgres runs it as an **anti-join**, which means "rows without a partner".

A left join with `WHERE orders.id IS NULL` gives the same result, but not always the same plan. It is also a little less clear, and I have to test a column that is never null in a real match.

`NOT IN (SELECT customer_id ...)` is the one I avoid. It breaks with nulls. Before Postgres 19 it also never became an anti-join, so it could be very slow for a large list. Version 19 can convert it, but only when no nulls are possible.

In SQLAlchemy I write `~exists().where(...)`, or `~Customer.orders.any()` if the relationship is mapped. Both send `NOT EXISTS`.

### Q8. What does this print?

```python
running = func.sum(Order.total).over(order_by=Order.total.desc())
show(
    select(Order.id, Order.total, running)
    .order_by(Order.total.desc(), Order.id)
    .limit(3)
)
```

```text
4 70 140
5 70 140
2 50 190
```

The surprise is 140 in the first row, where many people expect 70.

With `ORDER BY` in the window, the default frame is "from the start to the current row, **including its ties**". Orders 4 and 5 have the same total, so they are ties, and both see the sum of both.

To get 70, 140, 190, I make the order unique by adding the id: `order_by=(Order.total.desc(), Order.id)`. I could also set the frame to `rows=(None, 0)`, which counts single rows, but then it isn't defined which of the two comes first. I prefer the unique order.

### Q9. How do you get the second highest order value? What about ties?

First I ask what second means when two orders share the top. With the values 70, 70, 50 it is either 70 or 50.

If they want the second **different** value, I use `dense_rank() OVER (ORDER BY total DESC)` in a CTE and keep rank 2. That gives 50. `row_number()` would give the second row, so 70. `rank()` gives 1, 1, 3, so filtering for 2 finds nothing. That is a common bug.

For one single value, `select(Order.total).distinct().order_by(Order.total.desc()).offset(1).limit(1)` is simpler.

The window version is worth knowing, because adding `PARTITION BY customer_id` changes it into "second highest per customer", and that is usually the next question.

### Q10. CTE, subquery or temporary table?

A subquery is fine for something small that is used once. A CTE does the same with a name, so a query with four steps reads from top to bottom. I use CTEs for anything longer.

For performance, since Postgres 12 a CTE that is used once is merged into the main query, like a subquery. If it is used more than once, it is calculated once and stored. I can force either with `MATERIALIZED` or `NOT MATERIALIZED`. On older versions every CTE was a wall for the planner, and filters outside didn't get in.

A temporary table is for a different case: a large intermediate result that several statements use, where I want an index and fresh statistics. It is for batch jobs. In an API it is a bad fit, and with a transaction pooler like PgBouncer it may disappear between transactions.

### Q11. What is the difference between UNION and UNION ALL?

Both put the rows of two queries under each other. The columns must match in number and type. `UNION` also removes duplicates from the result, and `UNION ALL` keeps everything.

Removing duplicates means sorting or hashing all rows, so it costs time and memory. I use `UNION ALL` by default, for example for an activity feed from comments and likes, where the two sets can't overlap. I use `UNION` when duplicates are possible and unwanted.

It can also hide a mistake. `UNION` removes duplicates **inside** each part too, so two real payments of the same amount on the same day become one if I didn't select the id. That gives a wrong total, and nobody notices it quickly.

### Q12. The totals are too high since someone added a second join. Why?

```python
stmt = (
    select(Customer.name, func.sum(Order.total), func.count(Ticket.id))
    .join(Order)
    .join(Ticket, Ticket.customer_id == Customer.id)
    .group_by(Customer.id)
)
```

Two one-to-many joins multiply each other. A customer with 3 orders and 4 tickets gives 12 rows. Each order is counted four times, so a sum of 100 becomes 400. Each ticket is counted three times. This is often called **fan-out**.

`DISTINCT` doesn't repair it. `count(distinct ticket.id)` works for the count, but `sum(distinct total)` drops two orders with the same amount.

The fix is to aggregate each side **before** joining. I write one CTE with the sum per customer and one with the ticket count per customer, and left join both. Then every join is one-to-one.

> [!SENIOR]
> Say how you would catch it: compare the report's total with a simple `sum` over the `orders` table. A small test with a customer who has two orders and two tickets fails at once, and one with a single row in each table never shows the bug.

### Q13. How does an upsert work, and what can go wrong?

`INSERT ... ON CONFLICT (key) DO UPDATE` tries the insert. If a unique constraint would be broken, it updates the existing row instead, in one atomic statement. Without it, "select, then insert or update" has a race between the two steps.

Things I watch for:

- It needs a unique index on exactly those columns.
- For a counter I add to the old value, and don't write a number that I calculated in Python.
- In a bulk upsert, the same key twice in one statement is an error, so I remove duplicates first.
- `DO NOTHING` with `RETURNING` gives back no row for the conflicts. Postgres 19 adds `DO SELECT` for this.
- Each conflict still uses up a sequence number, so ids have gaps.

And `ON CONFLICT DO UPDATE` can overwrite newer data with older data. For events that arrive out of order, I add `WHERE excluded.updated_at > table.updated_at`.

> [!SENIOR]
> An upsert that **sets** a value also makes a job safe to repeat: the second run writes the same row again. An upsert that **adds**, like the counter above, is not safe: a repeated job counts twice. Mention this, because queues deliver a message at least once.

### Q14. Would you calculate a report in SQL or in Python?

I filter, join and aggregate in SQL. The database has the data, indexes and statistics. Pulling 500,000 rows into an API process to add them up costs network, memory and a long response, and with an ORM it also builds 500,000 objects.

I use Python for what SQL does badly: calling other services, formatting, or complex business rules that need unit tests. The rule stays readable, and I run it on a small result.

There is a middle ground that I watch. A 150-line query that only one person understands is also a problem. I split it into named CTEs built by small Python functions, and test it against a real Postgres.

If a heavy report runs often, I stop running it on the main database during the day. It goes to a read replica, a summary table that a job refreshes, or an analytics store.

> [!SENIOR]
> Name the limit of the database too. Its CPU is shared by all app servers, and it is the hardest part to scale. So "do it in SQL" is right for reducing data, and wrong for heavy calculation on data that is already small.

### Q15. The team uses only the ORM. Do they still need to know SQL?

Yes, to read it. The ORM saves typing and gives safe parameters, but it doesn't choose a good query for you. The N+1 problem, a fan-out or a missing index are only visible in the SQL and its plan.

What I ask from the team is concrete. Everybody can turn on `echo`, read a join and run `EXPLAIN`. In a pull request with a complex query, the author adds the generated SQL and the plan. Tests for list endpoints count the queries.

I don't want raw SQL strings all over the code, because they break silently when a column is renamed. Most things, including window functions and upserts, can be written with `select()`. For the rare exception I use `text()` with bound parameters, in one place and with a test.

## Problem solving

### Problem 1: Daily sales with no missing days

Return one row per day from 5 to 9 January with the total of that day and the difference from the day before. A day without orders must show 0, not be missing. Use the sample data above.

#### Solution

A `GROUP BY` can only show days that exist in the table. So start from a list of all days, which Postgres makes with `generate_series`, and left join the orders to it:

```python
from datetime import timedelta

from sqlalchemy import Date, cast

first, last = date(2026, 1, 5), date(2026, 1, 9)
series = func.generate_series(first, last, timedelta(days=1))
days = select(cast(series, Date).label("day")).cte("days")
daily = (
    select(days.c.day, func.coalesce(func.sum(Order.total), 0).label("total"))
    .outerjoin(Order, Order.day == days.c.day)
    .group_by(days.c.day)
    .cte("daily")
)
before = func.lag(daily.c.total).over(order_by=daily.c.day)
show(
    select(daily.c.day, daily.c.total, daily.c.total - before)
    .order_by(daily.c.day)
)
```

```text
2026-01-05 30 None
2026-01-06 80 50
2026-01-07 0 -80
2026-01-08 70 70
2026-01-09 70 0
```

The first day has nothing before it, so `lag` gives null. If the client wants a number, wrap it in `coalesce`. Say in the interview that "day" depends on a time zone: with a `timestamptz` column you must convert to the user's zone before grouping.

### Problem 2: Everything below a category

Categories form a tree: each row has a `parent_id`. Return all categories under "Drinks", at any depth, with one query.

#### Solution

A **recursive CTE** has two parts. The first gives the starting row. The second joins the table to the rows found so far, and repeats until nothing new appears:

```python
import os

from sqlalchemy import ForeignKey, create_engine, literal, select
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column


class Base(DeclarativeBase): ...


class Category(Base):
    __tablename__ = "categories"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str]
    parent_id: Mapped[int | None] = mapped_column(ForeignKey("categories.id"))


tree = (
    select(Category.id, Category.name, literal(0).label("depth"))
    .where(Category.name == "Drinks")
    .cte("tree", recursive=True)
)
tree = tree.union_all(
    select(Category.id, Category.name, tree.c.depth + 1)
    .join(tree, Category.parent_id == tree.c.id)
)

engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.create_all(engine)
data = [(1, "Food", None), (2, "Drinks", None), (3, "Tea", 2), (4, "Green tea", 3)]
with Session(engine) as s:
    s.add_all(Category(id=i, name=n, parent_id=p) for i, n, p in data)
    s.flush()
    for row in s.execute(select(tree).order_by(tree.c.depth)):
        print(*row)
```

```text
2 Drinks 0
3 Tea 1
4 Green tea 2
```

Loading the children level by level from Python would need one query per level. Two things to add: an index on `parent_id`, and protection against a cycle in bad data, for example a limit on `depth`, because the query would never end.

## Recap

- Logical order: `FROM`, `WHERE`, `GROUP BY`, `HAVING`, `SELECT`, `DISTINCT`, `ORDER BY`, `LIMIT`.
- `WHERE` filters rows, `HAVING` filters groups. Window functions are filtered from outside.
- Left join: conditions on the right table go into `ON`.
- Null is "unknown". Use `IS NULL`, `IS DISTINCT FROM` and `NOT EXISTS`, never `NOT IN` with a nullable subquery.
- Two one-to-many joins multiply. Aggregate each side first.
- A window function keeps every row. `row_number()` with `PARTITION BY` gives the top N per group.
- Make the order in a window and in paging unique, or ties give surprises.
- Upserts need a unique constraint and remove the race between select and insert.
- Reduce data in SQL, and do the rest in Python.
