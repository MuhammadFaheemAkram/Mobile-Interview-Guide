---
title: Indexes and Query Performance
summary: "How a B-tree index works, how to read EXPLAIN ANALYZE, why Postgres ignores an index, and how to find and fix the slow queries your ORM sends."
level: senior
tags: [postgres, sqlalchemy, indexes, performance, explain]
checked: 2026-12-23
---

## Overview

"The index on `users.email` went live this morning," says the developer. "Finding the user at login still takes 300 ms," says the person who looks after the servers. Both are right, and the query plan shows why:

```text
Parallel Seq Scan on users
  Filter: (lower(email) = 'ana@example.com'::text)
  Rows Removed by Filter: 1333333
```

The query compares `lower(email)`, so that `Ana@Example.com` can log in too. The index is sorted by `email`, with the capital letters, and can't answer that question. Three processes read all four million users and keep one. An index has to match what the query asks, not only the column it mentions.

An **index** is an extra, sorted copy of one or more columns, with a pointer to each full row. With it, Postgres can jump to the rows it needs. Without it, Postgres reads the whole table and throws most of it away.

With 500 rows in development, both ways feel instant. With 50 million rows, one takes a millisecond and the other can take a minute. No test finds that bug.

Indexes are not free: every insert has to update them. So interviewers ask which index you would add, how you know that it helps, and what it costs.

The method is always the same: **find the slow query, read its plan, change one thing, measure again.**

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** SQLite in a mobile app has the same B-tree indexes and also has an `EXPLAIN QUERY PLAN`. What is new here is the scale, many writers at once, and a planner that changes its mind when the data changes.

## How it works under the hood

### Tables are made of pages

Postgres stores a table as a file of 8 kB blocks, called **pages**. The rows lie there in no special order. This is the **heap**. Postgres always reads whole pages, so "fast" mostly means "few pages".

### A B-tree is a sorted tree of pages

```mermaid
flowchart TD
  R["Root: up to 500, up to 1000"] --> A["Page: up to 250, up to 500"]
  R --> B["Page: up to 750, up to 1000"]
  A --> L1["Leaf: 1 to 250"]
  A --> L2["Leaf: 251 to 500"]
  B --> L3["Leaf: 501 to 750"]
  B --> L4["Leaf: 751 to 1000"]
```

To find 620, Postgres starts at the root and follows the right branch down. A real page holds hundreds of entries, so three or four levels are enough for many millions of rows.

The leaves are sorted and linked to each other. That is why one B-tree can do several jobs:

- find one value (`=`) or a list (`IN`)
- read a range (`<`, `BETWEEN`, `LIKE 'abc%'` with the right collation or operator class)
- return rows already sorted, so `ORDER BY ... LIMIT 20` can stop after 20

### Four ways to read a table

| Scan in the plan | What it does | Chosen when |
| --- | --- | --- |
| Seq Scan | Reads all pages | Small table, or many rows match |
| Index Scan | Index, then heap, row by row | Few rows, or sorted output |
| Bitmap Scan | Collects pages first, then reads each once | A medium number of rows |
| Index Only Scan | Only the index | It has all the columns needed |

A Seq Scan is not an error. If 90% of the rows match, jumping between index and heap is slower than reading everything once.

### How the planner decides

The **planner** estimates the cost of each possible plan and takes the cheapest. It doesn't know your data, only **statistics**: how many rows, how many different values, the most common ones. `ANALYZE` collects them, and autovacuum runs it for you.

If the statistics are old or wrong, the plan can be bad even with perfect indexes.

### Column order in a composite index

An index on `(customer_id, created_at)` is like a phone book: sorted by surname, then by first name inside each surname. You can find all "Khan" entries quickly. You can't find everyone called "Sara".

| Filter | Uses `(customer_id, created_at)`? |
| --- | --- |
| `customer_id = 42` | Yes |
| `customer_id = 42`, newest first | Yes, no sort needed |
| `customer_id = 42 AND created_at > x` | Yes, both columns |
| `created_at > x` | Not well |

The rule: **columns with `=` first, then the one with a range or the sort.**

Since version 18, Postgres can also "skip" over the first column if it has few different values. It helps by luck, so don't design for it.

### Other index types

| Type | Use |
| --- | --- |
| B-tree | The default, for almost everything |
| GIN | Many values inside one row: `jsonb`, arrays, full text |
| GiST | Ranges, geometry, "no overlap" rules |
| BRIN | Huge tables in time order, tiny index |

## Code examples

### A table with 100,000 orders

```python
import os
from datetime import datetime

from sqlalchemy import DateTime, Index, create_engine, event, func, select, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

engine = create_engine(
    os.environ["DATABASE_URL_SYNC"],
    connect_args={"options": "-c max_parallel_workers_per_gather=0"},  # simple plans
)


class Base(DeclarativeBase):
    pass


class Order(Base):
    __tablename__ = "orders"
    id: Mapped[int] = mapped_column(primary_key=True)
    customer_id: Mapped[int]
    status: Mapped[str]
    total_cents: Mapped[int]
    email: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    attrs: Mapped[dict] = mapped_column(JSONB)
```

`generate_series` fills the table quickly inside the database. 1% of the orders are pending:

```python
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)
auto = engine.execution_options(isolation_level="AUTOCOMMIT")
with auto.connect() as conn:
    conn.execute(text("""
        INSERT INTO orders (customer_id, status, total_cents, email, created_at, attrs)
        SELECT i * 7919 % 1000,
               CASE WHEN i % 100 = 0 THEN 'pending' ELSE 'paid' END,
               100 + i * 31 % 9000,
               'User' || i * 7919 % 1000 || '@Example.com',
               timestamptz '2026-01-01' + i * interval '1 minute',
               jsonb_build_object('gift', i % 500 = 0)
        FROM generate_series(1, 100000) AS i"""))
    conn.execute(text("VACUUM ANALYZE orders"))  # fresh statistics
```

### A helper that shows the plan

You need the plan of the query that the ORM really sends. SQLAlchemy lets you change a statement just before it goes out, so this hook puts `EXPLAIN` in front when we ask for it:

```python
@event.listens_for(engine, "before_cursor_execute", retval=True)
def add_explain(conn, cursor, statement, parameters, context, executemany):
    options = context.execution_options.get("explain") if context else None
    if options:
        statement = f"EXPLAIN ({options}) {statement}"
    return statement, parameters


def explain(stmt, options: str = "ANALYZE, BUFFERS") -> str:
    with engine.connect() as conn:
        result = conn.execute(stmt.execution_options(explain=options))
        return "\n".join(row[0] for row in result)


def scans(stmt) -> str:
    """Only the names of the scans, for short output."""
    lines = explain(stmt, "COSTS OFF").splitlines()
    return ", ".join(x.strip(" ->") for x in lines if "Scan" in x)


latest = (
    select(Order.id, Order.total_cents)
    .where(Order.customer_id == 42)
    .order_by(Order.created_at.desc())
    .limit(20)
)
print(scans(latest))  # -> Seq Scan on orders
```

### Reading EXPLAIN ANALYZE

This is the real output of `explain(latest)`, slightly shortened:

```text
Limit (cost=2487.66..2487.71 rows=20) (actual time=4.262..4.265 rows=20 loops=1)
  Buffers: shared hit=1235
  -> Sort (cost=2487.66..2487.91 rows=100) (actual time=4.261..4.262 rows=20 loops=1)
       Sort Key: created_at DESC
       Sort Method: top-N heapsort  Memory: 26kB
       -> Seq Scan on orders
            (cost=0.00..2485.00 rows=100) (actual time=0.033..4.236 rows=100 loops=1)
            Filter: (customer_id = 42)
            Rows Removed by Filter: 99900
Execution Time: 4.278 ms
```

Read it from the inside to the outside, because the deepest line runs first:

1. **Seq Scan**: read all pages, keep 100 rows, throw away 99,900. `Rows Removed by Filter` is the clearest sign of a missing index.
2. **Sort**: sort these 100 by date and keep the best 20.
3. **Limit**: return them.

What each number means:

- `cost=0.00..2485.00`: the planner's estimate, in its own units, not in milliseconds.
- First `rows`: the estimate. Second `rows`: the truth. A big difference (10 times or more) points to bad statistics.
- `actual time=a..b`: milliseconds to the first row and to the last row, **per loop**. Multiply by `loops`.
- `Buffers: shared hit`: pages found in memory. `read` means pages from outside Postgres's memory.

`EXPLAIN` alone only guesses. `EXPLAIN ANALYZE` really runs the query, so put an `UPDATE` or `DELETE` in a transaction and roll back. Since Postgres 18, `ANALYZE` shows the buffers without asking.

### The right composite index

```python
by_customer = Index("ix_orders_customer_created", Order.customer_id, Order.created_at)
by_customer.create(engine)
print(scans(latest))
```

```text
Index Scan Backward using ix_orders_customer_created on orders
```

```text
Limit (cost=0.42..79.16 rows=20) (actual time=0.014..0.034 rows=20 loops=1)
  Buffers: shared hit=23
  -> Index Scan Backward using ix_orders_customer_created on orders
       (cost=0.42..394.15 rows=100) (actual time=0.014..0.031 rows=20 loops=1)
       Index Cond: (customer_id = 42)
Execution Time: 0.047 ms
```

The scan stops after 20 rows, and there is no sort. It touches 23 pages instead of 1,235. "Backward" is fine: a B-tree can be read in both directions.

In a real project you declare the index in the model with `__table_args__` and create it in a migration.

### Covering index: no visit to the table

If the index holds every column of the query, Postgres can answer from the index alone. `INCLUDE` adds a column as extra data, not as part of the sort:

```python
covering = Index(
    "ix_orders_covering",
    Order.customer_id, Order.created_at,
    postgresql_include=["total_cents"],
)
covering.create(engine)
page = select(Order.created_at, Order.total_cents).where(Order.customer_id == 42)
print(scans(page))  # -> Index Only Scan using ix_orders_covering on orders
covering.drop(engine)
```

It helps only when you select columns. `select(Order)` asks for all of them, so an ORM entity query almost never gets an index only scan.

### Partial index: only the rows you search

A worker looks for pending orders, which are 1% of the table:

```python
pending = select(Order).where(Order.status == "pending").order_by(Order.created_at)

partial = Index(
    "ix_orders_pending", Order.created_at,
    postgresql_where=Order.status == "pending",
)
partial.create(engine)
print(scans(pending.limit(10)))

with engine.connect() as conn:
    size = "SELECT pg_relation_size('{}') / 1024"
    for name in ("ix_orders_customer_created", "ix_orders_pending"):
        print(name, conn.exec_driver_sql(size.format(name)).scalar(), "kB")
```

```text
Index Scan using ix_orders_pending on orders
ix_orders_customer_created 3104 kB
ix_orders_pending 40 kB
```

The index is tiny, and paid orders don't touch it. A partial **unique** index is also the standard answer for "the email must be unique among users that are not deleted".

### Expression index: when the filter uses a function

```python
Index("ix_orders_email", Order.email).create(engine)
find = select(Order.id).where(func.lower(Order.email) == "user42@example.com")
print(scans(find))  # -> Seq Scan on orders

Index("ix_orders_email_lower", func.lower(Order.email)).create(engine)
print(scans(find).split(" on ")[-1])  # -> ix_orders_email_lower
```

The first index is sorted by `email`, not by `lower(email)`, so it can't help. The function in the index and in the query must be the same.

### GIN: search inside a value

```python
gifts = select(Order.id).where(Order.attrs.contains({"gift": True}))
print(scans(gifts))  # -> Seq Scan on orders

Index(
    "ix_orders_attrs", Order.attrs,
    postgresql_using="gin",
    postgresql_ops={"attrs": "jsonb_path_ops"},
).create(engine)
print(scans(gifts).split(" on ")[-1])  # -> ix_orders_attrs

same_meaning = select(Order.id).where(Order.attrs["gift"].astext == "true")
print(scans(same_meaning))  # -> Seq Scan on orders
```

The last line surprises many people. This index supports `contains()` (the SQL operator `@>`), not `->>`. Each index type works only with certain operators.

Full-text search uses GIN in the same way: index `to_tsvector('english', title)` and search it with `@@`. For `ILIKE '%tea%'` you need the `pg_trgm` extension with a GIN index.

### Finding slow queries: pg_stat_statements

This extension groups equal queries, with the values removed, and counts their time. Managed Postgres services normally offer it.

```python
with auto.connect() as conn:  # start counting from zero, for this database only
    conn.execute(text("CREATE EXTENSION IF NOT EXISTS pg_stat_statements"))
    conn.execute(text("""
        SELECT pg_stat_statements_reset(0, oid, 0)
        FROM pg_database WHERE datname = current_database()"""))

with Session(engine) as session:
    for customer in range(30):  # an N+1, as a loop in the code
        session.scalars(
            select(Order.id).where(Order.customer_id == customer)
        ).all()

top = text("""
    SELECT s.calls, s.rows, replace(s.query, chr(10), '') AS query
    FROM pg_stat_statements s JOIN pg_database d ON d.oid = s.dbid
    WHERE d.datname = current_database() AND s.query LIKE 'SELECT orders%'
    ORDER BY s.total_exec_time DESC LIMIT 5""")
with engine.connect() as conn:
    for row in conn.execute(top):
        print(row.calls, "calls,", row.rows, "rows")
        print(row.query)
```

```text
30 calls, 3000 rows
SELECT orders.id FROM orders WHERE orders.customer_id = $1::INTEGER
```

Sort by **total** time, not by the slowest single call. A query of 2 ms that runs a million times costs more than a report of 10 seconds. A huge `calls` number for a tiny query is the mark of an N+1.

### Vacuum and bloat

An `UPDATE` writes a new row version and leaves a dead one. **Vacuum** marks the dead space as free for new rows. Usually it does not make the file smaller:

```python
import os

from sqlalchemy import create_engine, text

url = os.environ["DATABASE_URL_SYNC"]
with create_engine(url, isolation_level="AUTOCOMMIT").connect() as conn:

    def show(label: str) -> None:
        kb = conn.scalar(text("SELECT pg_relation_size('counters') / 1024"))
        print(kb, "kB", label)

    conn.execute(text("DROP TABLE IF EXISTS counters"))
    conn.execute(text("""
        CREATE TABLE counters AS
        SELECT i AS id, 0 AS n FROM generate_series(1, 20000) AS i"""))
    show("new")
    conn.execute(text("UPDATE counters SET n = n + 1"))
    show("after updating every row")
    conn.execute(text("VACUUM counters"))
    show("after VACUUM")
    conn.execute(text("UPDATE counters SET n = n + 1"))
    show("after a second update: the free space was used")
```

```text
848 kB new
1544 kB after updating every row
1544 kB after VACUUM
1544 kB after a second update: the free space was used
```

Space that stays unused is called **bloat**. Tables and indexes get bigger than their data, so every scan reads more pages.

**Autovacuum** does this work in the background. By default it starts when about 20% of the rows are dead. For a table with 100 million rows that is late, so lower `autovacuum_vacuum_scale_factor` for big, busy tables.

Vacuum can't remove versions that an open transaction might still need. One forgotten "idle in transaction" session can let the whole database grow.

## Pitfalls and interview traps

> [!TRAP]
> **Thinking that Postgres indexes foreign keys.** It indexes primary keys and unique constraints only. Without `index=True` on `orders.customer_id`, loading `customer.orders` reads the whole table, and so does deleting one customer.

> [!TRAP]
> **A function around the column.** `func.date(Order.created_at) == day` can't use an index on `created_at`. Write a range instead: `created_at >= day` and `created_at < next_day`.

> [!TRAP]
> **Testing with 100 rows.** Postgres picks a Seq Scan for a tiny table even with a perfect index. A plan means something only with realistic data and after `ANALYZE`.

> [!TRAP]
> **An index on every column.** Each one slows down writes, and five single-column indexes don't replace one good composite index. If you have `(customer_id, created_at)`, a separate index on `customer_id` is normally a waste.

> [!WARNING]
> A plain `CREATE INDEX` blocks all writes to the table until it is ready. In production use `CREATE INDEX CONCURRENTLY`. The Alembic topic shows how.

## Interview questions

### Q1. What is an index, and why not index everything?

An index is a sorted copy of some columns with pointers to the rows. The database can go straight to the matching rows instead of reading the whole table. In Postgres the default type is a B-tree.

It costs something on every write. An insert must add an entry to each index. An update normally must too. Postgres can skip it only when no indexed column changes and the new version fits on the same page (a **HOT** update). Indexes also use disk and, more important, memory.

So I add an index for a query that I know: one that is frequent, or slow, or on a foreign key. I check the plan before and after. And from time to time I look in `pg_stat_user_indexes` for indexes with `idx_scan = 0` and remove them, after I check the replicas too.

### Q2. How do you choose the order of columns in a composite index?

First the columns that I compare with `=`, then the column with a range or the sort. After a range column, later columns can't narrow the search any more. They are only checked.

For "the latest orders of one customer" I use `(customer_id, created_at)`. Inside one customer the entries are already in date order, so there is no sort, and `LIMIT 20` reads 20 entries.

A common answer is "put the most selective column first". That is mostly wrong. If both columns use `=`, the order hardly matters for this query. What matters is which other queries can use the same index, because they need its first column.

### Q3. How do you read an EXPLAIN ANALYZE?

From the deepest line to the top. At each step I look at three things.

First, estimated rows against actual rows. If the planner expected 10 and got 100,000, it probably chose the wrong join, and I check the statistics.

Second, where the time is. The time of a step includes its children and is per loop, so I multiply by `loops`. A nested loop with 50,000 loops of 0.02 ms is one full second.

Third, wasted work: `Rows Removed by Filter`, a sort on disk (`external merge`), or many buffers for a few rows.

I look at buffers more than at milliseconds, because the time changes with the cache, and the number of pages doesn't.

### Q4. Which of these queries can use an index on created_at?

```python
a = select(Order).where(func.date(Order.created_at) == day)
b = select(Order).where(Order.created_at >= day, Order.created_at < next_day)
c = select(Order).order_by(Order.created_at.desc()).limit(20)
d = select(Order).where(Order.created_at + timedelta(days=30) < now)
```

B and C. B is a range on the plain column. C reads the index backwards and stops after 20 entries.

A and D have an expression around the column. The index is sorted by `created_at`, not by the result of a function, so Postgres must calculate it for every row. D is easy to fix: move the calculation to the other side, `created_at < now - 30 days`.

For A, I rewrite it as B. That is also clearer about the time zone, because `date()` on a `timestamptz` uses the time zone of the session, and that can differ between my laptop and the server.

### Q5. You added an index, and Postgres still does a Seq Scan. Why?

I go through a list.

Is the scan simply right? If the query returns a third of the table, or the table is small, it is cheaper.

Can the index match at all? A function around the column, a leading wildcard such as `'%tea'`, the wrong first column, a different type, or an operator that the index type doesn't support.

Are the statistics fresh? After a big import I run `ANALYZE`.

Is the index valid? A failed `CREATE INDEX CONCURRENTLY` leaves an invalid index that is never used. `pg_index.indisvalid` shows it.

To test, I set `enable_seqscan = off` in my own session and compare the two plans. If the index plan really costs less time on SSD storage, the planner's settings may be wrong: `random_page_cost` is 4 by default, and a value near 1.1 is common for SSDs.

### Q6. What are partial and covering indexes good for?

A partial index contains only the rows that match a condition. If 1% of the jobs are open and I only ever search open ones, the index is a hundred times smaller, and finished jobs cost nothing. The query must contain the same condition, or the planner can't use it.

It is also a tool for rules: a unique index on `email WHERE deleted_at IS NULL` allows a new account after a soft delete.

A covering index has all columns that the query needs, some of them with `INCLUDE`. Then Postgres can skip the table. This works only for pages that vacuum has marked as visible to everyone, so on a table with heavy updates the gain is smaller. `Heap Fetches` in the plan shows it.

I use partial indexes often and covering ones for a few very hot queries.

### Q7. How do you index and query JSONB?

If I search many different keys, I use a GIN index on the column and query with `contains()`, which is `@>`. The variant `jsonb_path_ops` is smaller and faster, but it doesn't support the "key exists" operators.

If I always filter on one key, a B-tree on that expression is better, for example on `attrs->>'channel'`. It is small and also supports ranges and sorting.

And if a key is used in most queries, I ask why it is not a normal column. A column has a type, a constraint and, very important, statistics. For JSONB contents the planner mostly guesses, and the guess can lead to a bad join.

GIN is slower to update than a B-tree, so I avoid it on tables with very many writes.

### Q8. How do you find the slow queries in an application that uses an ORM?

I start in the database, not in the code. `pg_stat_statements` shows which queries use the most total time, how often they run and how many rows they return.

Then I need the way back to the code. Tracing with OpenTelemetry shows the queries inside each request, so I see "this endpoint sends 80 queries". SQLAlchemy events can also log each statement that takes longer than some limit.

For one-off problems I set `log_min_duration_statement`, for example to 500 ms, and `auto_explain` to get the plan as it was in production.

Two patterns come from ORMs. Many equal small queries mean N+1, and an index won't fix that. A query with all columns and five joins means that we load whole entities where a few columns would do.

### Q9. A query is fast in psql but slow from the application. What can be different?

First the values. I tested with one customer, and production used the one with a million orders. I take the real parameters from the log.

Second, the plan. The driver uses prepared statements. After five executions Postgres may switch to a **generic plan**, made without looking at the values. For uneven data that can be bad. I test it with `plan_cache_mode = force_custom_plan`.

Third, types. If the application sends another type than the column has, a cast can stop the index.

Fourth, maybe the query is not slow. The request may wait for a pool connection or a lock, or spend its time building 50,000 ORM objects in Python. The time in `pg_stat_statements` against the time in the trace shows this quickly.

> [!SENIOR]
> Separate the three times clearly: waiting for a connection, running in Postgres, and turning rows into objects. Many "slow database" reports are the first or the third.

### Q10. What is bloat, and how do you deal with it?

Postgres keeps old row versions after updates and deletes. Vacuum makes their space reusable. If it can't keep up, the table and its indexes grow and contain a lot of nothing. Scans read more pages, and memory holds dead data.

I look at `n_dead_tup` and `last_autovacuum` in `pg_stat_user_tables`. Then I look for the cause. Usually it is a long open transaction, an old replication slot, or autovacuum settings that are too relaxed for a large table.

The first fix is to remove the cause and make autovacuum more aggressive on this table. For the space that is already lost, `VACUUM FULL` rebuilds the table but blocks reads and writes. `pg_repack` does it online, and Postgres 19 has this built in as `REPACK (CONCURRENTLY)`. A bloated index can be rebuilt with `REINDEX CONCURRENTLY`.

### Q11. At 10:00 one endpoint goes from 20 ms to 8 seconds. Nobody deployed. How do you proceed?

No deploy means that the data, the load or the plan changed. I look at `pg_stat_activity` first: are the queries running or waiting for locks? If they wait, I find the blocker.

If they run, I take the query with its real values and look at the plan. A typical case is a plan flip. The table grew, or autovacuum just ran `ANALYZE`, and now the planner believes that a nested loop will handle 1 row while 200,000 come.

As first aid I run `ANALYZE` on the table, or switch off the feature that sends the query. If one filter combination is the problem, extended statistics (`CREATE STATISTICS`) can teach the planner that two columns belong together.

Afterwards I make it robust: a better index, so that all plans are acceptable, a `statement_timeout`, and an alert on the mean time per query.

> [!SENIOR]
> A strong answer has first aid, cause and prevention as separate steps, and mentions what you would **not** do: add an index in a panic with a plain `CREATE INDEX`, which blocks all writes in the middle of the incident.

### Q12. The team wants filters on any combination of 12 columns, on 80 million rows. What do you say?

I can't build an index for each combination, so I ask what users really do. Logs usually show that a few combinations make up most of the traffic, and that nearly all have a tenant or a date.

So I make one filter mandatory, for example the tenant plus a time range, and build composite indexes that begin with it. If a few thousand rows are left, filtering them is fast enough. Postgres can also combine several single-column indexes with a bitmap `AND`, which is slower but flexible.

I limit the damage: only allowed sort columns, keyset pagination, no exact total count, and a statement timeout.

If they truly need free search with counts per filter, that is the job of a search engine or a column store. It is a second system to keep in sync, so I want proof of the need first.

## Problem solving

### Problem 1: Three queries, as few indexes as possible

A `tasks` table has 20 million rows, and 2% are open. These queries run all the time. Which indexes do you create?

1. Tasks of one project, newest first, 50 per page.
2. Open tasks of one user, ordered by due date.
3. All tasks of a project that were created this week.

#### Solution

Two indexes. Queries 1 and 3 share one: `=` on the project, then the date, which is the sort for one query and the range for the other. Query 2 gets a partial index, because only open tasks matter.

```python
from datetime import datetime

from sqlalchemy import Index, text
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column
from sqlalchemy.schema import CreateIndex


class Base(DeclarativeBase):
    pass


class Task(Base):
    __tablename__ = "tasks"
    __table_args__ = (
        Index("ix_tasks_project_created", "project_id", "created_at"),
        Index(
            "ix_tasks_user_due_open", "user_id", "due_at",
            postgresql_where=text("status = 'open'"),
        ),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int]
    user_id: Mapped[int]
    status: Mapped[str]
    due_at: Mapped[datetime]
    created_at: Mapped[datetime]


for index in sorted(Task.__table__.indexes, key=lambda i: i.name):
    print(CreateIndex(index).compile(dialect=postgresql.dialect()))
```

```text
CREATE INDEX ix_tasks_project_created ON tasks (project_id, created_at)
CREATE INDEX ix_tasks_user_due_open ON tasks (user_id, due_at) WHERE status = 'open'
```

If `user_id` is a foreign key and users can be deleted, the partial index doesn't help that delete, because it doesn't contain the closed tasks. Say this in the interview: it shows that you think about more than the three queries.

### Problem 2: Deep pages are slow

`GET /orders?page=4000` takes seconds, and page 1 is instant. The query uses the primary key index. Explain it with the plan and fix it.

```python
deep = select(Order.id).order_by(Order.id).offset(80_000).limit(20)
for line in explain(deep, "ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF").splitlines():
    print(line)
```

```text
Limit (actual rows=20 loops=1)
  ->  Index Only Scan using orders_pkey on orders (actual rows=80020 loops=1)
        Heap Fetches: 0
```

#### Solution

The index is used, and it still reads 80,020 entries to return 20. `OFFSET` means "produce the rows and throw them away", so page 4000 costs 4000 times more than page 1. No index can fix this.

Keyset pagination remembers where the last page ended. The index then jumps directly to that place:

```python
after_id = 80_000  # the last id of the page before
fast = select(Order.id).where(Order.id > after_id).order_by(Order.id).limit(20)
for line in explain(fast, "ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF").splitlines():
    print(line)
```

```text
Limit (actual rows=20 loops=1)
  ->  Index Only Scan using orders_pkey on orders (actual rows=20 loops=1)
        Index Cond: (id > 80000)
        Heap Fetches: 0
```

Every page now costs the same. The price is that users can't jump to page 4000, which a mobile list with endless scrolling never needs.

## Recap

- An index is a sorted copy of columns. Speed comes from reading fewer pages.
- Composite index: columns with `=` first, then the range or the sort column.
- Partial indexes for a small part of the rows, expression indexes for functions, GIN for `jsonb` and text search.
- Postgres does not index foreign keys for you.
- Read a plan from the inside out: compare estimated and actual rows, multiply by loops, and look for removed rows and many buffers.
- A Seq Scan is right when many rows match or the table is small.
- Start with `pg_stat_statements`, ordered by total time. Many calls of a small query mean N+1.
- Every index makes writes slower. Remove the ones that nobody uses.
- Vacuum makes dead space reusable. Long transactions stop it and cause bloat.
