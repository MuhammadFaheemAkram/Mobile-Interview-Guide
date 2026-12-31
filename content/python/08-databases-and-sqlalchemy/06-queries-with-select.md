---
title: Queries with select()
summary: "How to build filters, joins, aggregates, window functions, upserts and streaming reads with select(), and how to keep dynamic queries safe."
level: advanced
tags: [sqlalchemy, postgres, select, upsert, orm]
checked: 2026-12-23
---

## Overview

`select()` is how you ask the database a question in SQLAlchemy 2. You write the question with your model classes, such as `select(Order).where(Order.status == "paid")`. SQLAlchemy turns it into SQL for Postgres, sends it, and gives you back objects or rows.

One function covers everything: a simple lookup, a report with totals, or the page of a feed. The older `session.query(...)` style still exists, but new code should not use it.

Interviewers ask about this for two reasons:

- They want to see if you can let the **database** do the work. Many candidates load 10,000 objects and count them in a Python loop.
- They look for safety: no SQL injection, no surprise duplicates, no query that eats all the memory.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** `select()` is close to Drift in Dart or Exposed in Kotlin: a typed query builder. It is not like SwiftData's `#Predicate` or a `filter` on a list. No Python code runs for each row. `Order.total > 40` doesn't compare anything, it creates a small piece of SQL.

## How it works under the hood

### A statement is only a description

`Order.status == "paid"` looks like a comparison that gives `True` or `False`. But SQLAlchemy redefines `==` on model columns. The result is an **expression object** that means "status equals this value".

`select()` collects such expressions. Each method, like `.where()` or `.order_by()`, returns a **new** statement and leaves the old one unchanged. Nothing goes to the database until you execute it.

```mermaid
flowchart TD
  A["Build the statement in Python"] --> B["session.execute or session.scalars"]
  B --> C["Autoflush pending changes"]
  C --> D["Compile to SQL, or take it from the cache"]
  D --> E["Send SQL and values separately"]
  E --> F["Turn rows into objects"]
```

Two steps here matter in interviews:

- **The compiled SQL is cached.** The second query with the same shape and other values skips the compile step.
- **Values travel separately from the SQL text.** They are called **bound parameters**. A value from a user is never read as SQL, so it can't inject anything.

### What comes back: rows or scalars

A query returns **rows**. Even with one column or one entity, each result is a row with one item inside. `scalars()` takes the first item of each row for you.

| You call | You get |
| --- | --- |
| `session.execute(stmt)` | Rows: use for several columns |
| `session.scalars(stmt)` | First item of each row: use for one entity |
| `session.scalar(stmt)` | One value, or `None` |
| `session.get(Order, 5)` | By primary key, may skip the query |

Then you choose how strict to be:

| Method | No row | One row | Several rows |
| --- | --- | --- | --- |
| `.all()` | `[]` | List | List |
| `.first()` | `None` | It | First one, rest dropped |
| `.one_or_none()` | `None` | It | Error |
| `.one()` | Error | It | Error |

Use `one_or_none()` for a lookup by a unique column. If two rows ever appear, you want to know. `first()` would hide the problem.

### JOIN or EXISTS

Both can answer "customers who have a paid order". They are not the same.

A **join** makes one row for each matching pair. A customer with three paid orders appears three times. An **EXISTS** only asks "is there at least one?", so each customer appears once, and Postgres can stop at the first match.

The rule: if you need **data** from the other table, join. If you only need to **filter** by it, use `exists()` or its short form, `Customer.orders.any(...)`.

### How an upsert works

An **upsert** means "insert this row, or update it if it already exists". Doing it in two steps has a race: two requests both see "not there" and both insert.

`INSERT ... ON CONFLICT DO UPDATE` is one atomic statement. Postgres needs a **unique constraint or unique index** on the conflict columns, because that index is what detects the conflict. Without one, the statement fails.

### Buffered or streamed

By default the driver reads the **whole** result into memory before you see the first row. For 50 rows this is best. For two million rows the process may be killed.

With `yield_per=1000`, SQLAlchemy opens a **server-side cursor**. The result stays in Postgres, and you fetch 1,000 rows at a time. The price is a transaction and a connection that stay busy during the whole loop.

## Code examples

### The models

All examples use two tables and a little data:

```python
import os
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from sqlalchemy import DateTime, ForeignKey, Numeric, create_engine, func, select
from sqlalchemy.orm import (
    DeclarativeBase, Mapped, Session, mapped_column, relationship,
)


class Base(DeclarativeBase):
    type_annotation_map = {datetime: DateTime(timezone=True)}


class Customer(Base):
    __tablename__ = "customers"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str]
    country: Mapped[str]
    orders: Mapped[list["Order"]] = relationship(back_populates="customer")


class Order(Base):
    __tablename__ = "orders"
    id: Mapped[int] = mapped_column(primary_key=True)
    customer_id: Mapped[int] = mapped_column(ForeignKey("customers.id"))
    status: Mapped[str]
    total: Mapped[Decimal] = mapped_column(Numeric(10, 2))
    created_at: Mapped[datetime]
    note: Mapped[str | None]
    customer: Mapped[Customer] = relationship(back_populates="orders")
```

```python
engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)

day = datetime(2026, 12, 1, tzinfo=UTC)
people = {n: Customer(name=n, country=c)
          for n, c in [("Ada", "UK"), ("Ben", "PK"), ("Cy", "PK")]}
data = [("Ada", "paid", 30), ("Ada", "paid", 50), ("Ada", "sent", 20),
        ("Ben", "paid", 70), ("Ben", "new", 10)]

session = Session(engine)
session.add_all(people.values())
session.flush()
for i, (name, status, total) in enumerate(data):
    session.add(Order(customer=people[name], status=status, total=total,
                      created_at=day + timedelta(days=i)))
    session.flush()
session.commit()
```

### Filtering

Several conditions in `where()` are joined with AND. Use `or_()` or `|` for OR:

```python
from sqlalchemy import or_

stmt = (
    select(Order.id)
    .where(Order.status == "paid", Order.total >= 40)
    .order_by(Order.id)
)
print(session.scalars(stmt).all())  # -> [2, 4]

stmt = select(Order.id).where(or_(Order.status == "new", Order.total > 60))
print(sorted(session.scalars(stmt)))  # -> [4, 5]

stmt = select(Order.id).where(Order.status.in_(["sent", "new"]))
print(sorted(session.scalars(stmt)))  # -> [3, 5]

stmt = select(Customer.name).where(Customer.name.icontains("a", autoescape=True))
print(session.scalars(stmt).all())  # -> ['Ada']
```

`autoescape=True` makes `%` and `_` in the user's text normal characters and not wildcards.

Print a statement to see its SQL. This is very useful while you learn:

```python
print(select(Order.id).where(Order.note.is_(None)))
```

```text
SELECT orders.id 
FROM orders 
WHERE orders.note IS NULL
```

### Joins and aggregates

`join(Order.customer)` follows the relationship, so you don't repeat the key columns. Here is a report per country:

```python
revenue = func.sum(Order.total).label("revenue")
stmt = (
    select(Customer.country, func.count(Order.id).label("orders"), revenue)
    .join(Order.customer)
    .where(Order.status != "new")      # filters rows, before grouping
    .group_by(Customer.country)
    .having(func.sum(Order.total) > 50)  # filters groups, after
    .order_by(revenue.desc())
)
for row in session.execute(stmt):
    print(row.country, row.orders, row.revenue)
```

```text
UK 3 100.00
PK 1 70.00
```

A plain join drops customers with no orders. Use `outerjoin` to keep them, and count a column of the **other** table:

```python
stmt = (
    select(Customer.name, func.count(Order.id))
    .outerjoin(Customer.orders)
    .group_by(Customer.id)
    .order_by(Customer.id)
)
print([tuple(r) for r in session.execute(stmt)])
# -> [('Ada', 3), ('Ben', 2), ('Cy', 0)]
```

`func.count()` without a column would give Cy `1`, because the outer join still makes one row for Cy, filled with NULL.

### Subqueries and EXISTS

```python
paid = Customer.orders.any(Order.status == "paid")
print(session.scalars(select(Customer.name).where(paid)).all())
# -> ['Ada', 'Ben']

joined = select(Customer.name).join(Customer.orders).where(Order.status == "paid")
print(session.scalars(joined).all())  # -> ['Ada', 'Ada', 'Ben']

average = select(func.avg(Order.total)).scalar_subquery()
big = select(Order.id).where(Order.total > average).order_by(Order.id)
print(session.scalars(big).all())  # -> [2, 4]
```

A **scalar subquery** is a query that gives one value, used inside another query. Postgres runs both in one trip.

### Window functions and CTEs

A **window function** calculates over a group of rows but keeps every row. A **CTE** is a named query at the top of the statement, so the next part can use it like a table. Together they solve "the newest order of each customer":

```python
rank = func.row_number().over(
    partition_by=Order.customer_id, order_by=Order.created_at.desc()
)
ranked = select(Order.id, rank.label("rank")).cte("ranked")

stmt = (
    select(Order)
    .join(ranked, ranked.c.id == Order.id)
    .where(ranked.c.rank == 1)
    .order_by(Order.id)
)
print([(o.id, o.status) for o in session.scalars(stmt)])
# -> [(3, 'sent'), (5, 'new')]
```

You can't write `.where(rank == 1)` directly, because `WHERE` runs before window functions. That is why the CTE is needed. The columns of a CTE or subquery are under `.c`.

### Dynamic filters and safe sorting

A list endpoint has optional filters. Since a statement never changes, you add conditions step by step:

```python
SORTS = {
    "newest": Order.created_at.desc(),
    "total": Order.total.asc(),
    "-total": Order.total.desc(),
}


def order_list(status=None, min_total=None, country=None, sort="newest"):
    stmt = select(Order)
    if status is not None:
        stmt = stmt.where(Order.status == status)
    if min_total is not None:
        stmt = stmt.where(Order.total >= min_total)
    if country is not None:
        stmt = stmt.where(Order.customer.has(Customer.country == country))
    return stmt.order_by(SORTS[sort], Order.id.desc())


stmt = order_list(min_total=0, country="PK", sort="-total")
print([o.id for o in session.scalars(stmt)])  # -> [4, 5]
```

Three details to point out:

- `is not None` and not `if min_total:`, because `0` is a real value.
- The client sends a **key**, and `SORTS` maps it to a column. Bound parameters protect values, but a column name can't be a parameter. An allow-list is the safe way.
- `Order.id` at the end makes the order stable when two totals are equal.

### UPDATE with RETURNING

`update()` changes many rows with one statement, without loading them. `returning()` gives back what changed:

```python
from sqlalchemy import update

stmt = (
    update(Order)
    .where(Order.status == "paid", Order.total < 60)
    .values(status="sent", total=Order.total + 5)
    .returning(Order.id, Order.total)
)
print(sorted((r.id, str(r.total)) for r in session.execute(stmt)))
# -> [(1, '35.00'), (2, '55.00')]
session.rollback()
```

`Order.total + 5` is calculated by Postgres on the current value. Reading the total, adding in Python and saving it could lose another request's change.

A bulk update skips per-object ORM features: events such as `before_update`, and the version check of `version_id_col`. If your audit log depends on them, write the audit rows yourself.

### Upsert

`insert` must come from the Postgres dialect, because `ON CONFLICT` is not standard SQL:

```python
from sqlalchemy.dialects.postgresql import insert


class Stock(Base):
    __tablename__ = "stock"
    sku: Mapped[str] = mapped_column(primary_key=True)
    quantity: Mapped[int]


Stock.__table__.drop(engine, checkfirst=True)
Stock.__table__.create(engine)


def receive(items: list[dict]) -> list[tuple[str, int]]:
    stmt = insert(Stock).values(items)
    stmt = stmt.on_conflict_do_update(
        index_elements=[Stock.sku],
        set_={"quantity": Stock.quantity + stmt.excluded.quantity},
    ).returning(Stock.sku, Stock.quantity)
    return sorted((r.sku, r.quantity) for r in session.execute(stmt))


print(receive([{"sku": "tea", "quantity": 5}]))
print(receive([{"sku": "tea", "quantity": 3}, {"sku": "mug", "quantity": 1}]))
session.commit()
```

```text
[('tea', 5)]
[('mug', 1), ('tea', 8)]
```

`Stock.quantity` is the value already in the table. `stmt.excluded` is the row you tried to insert. A Python-side `onupdate=` does not run here, so put `updated_at` into `set_` yourself.

### Streaming a large result

```python
stmt = select(Order.id).order_by(Order.id).execution_options(yield_per=2)
for batch in session.scalars(stmt).partitions():
    print(list(batch))
```

```text
[1, 2]
[3, 4]
[5]
```

Use it for exports and background jobs, with 500 to 5,000 rows per batch. Plain columns are lighter than entities, because the session has nothing to track.

Two limits: a `commit()` inside the loop closes the cursor, and `joinedload` of a collection doesn't work with `yield_per`. Use `selectinload` there.

### Keyset pagination

`OFFSET 100000` makes Postgres read 100,000 rows and throw them away. **Keyset** pagination remembers the last row of the page and asks for the rows after it:

```python
from sqlalchemy import tuple_


def page(after: tuple[datetime, int] | None = None, size: int = 2):
    stmt = select(Order).order_by(Order.created_at.desc(), Order.id.desc())
    if after is not None:
        stmt = stmt.where(tuple_(Order.created_at, Order.id) < after)
    return session.scalars(stmt.limit(size)).all()


first = page()
print([o.id for o in first])  # -> [5, 4]
second = page(after=(first[-1].created_at, first[-1].id))
print([o.id for o in second])  # -> [3, 2]
```

The comparison works on the pair: first the time, then the id for equal times. It needs an index on `(created_at, id)`. Cursor encoding for an API is covered in the Pagination topic.

### Raw SQL, safely

Sometimes SQL is clearer, for example a complex report. Use `text()` with named parameters:

```python
from sqlalchemy import text

stmt = text("SELECT name FROM customers WHERE country = :country ORDER BY name")
evil = "PK' OR '1'='1"
print(session.scalars(stmt, {"country": "PK"}).all())  # -> ['Ben', 'Cy']
print(session.scalars(stmt, {"country": evil}).all())  # -> []
```

The attack text is only a strange country name. With an f-string it would have returned every customer.

On Python 3.14 and later, SQLAlchemy 2.1 also has `tstring()`. A **t-string** keeps the values apart from the text, so each `{value}` becomes a bound parameter:

```python
from sqlalchemy import tstring

country = "PK"
stmt = tstring(t"SELECT name FROM customers WHERE country = {country}")
```

It looks like an f-string, but it is safe. The letter `t` makes the difference, so reviewers must look closely.

## Pitfalls and interview traps

> [!TRAP]
> **Python `and`, `or`, `not` on columns.** `where(Order.status == "paid" and Order.total > 40)` raises no error, and the total condition disappears. Python's `and` picks one of the two objects. Use a comma, `and_()`, `or_()` and `not_()`, or `&`, `|`, `~` with brackets.

> [!TRAP]
> **NULL and "not equal".** `Order.note != "gift"` doesn't return orders where the note is NULL, because NULL compared with anything is "unknown". Use `Order.note.is_distinct_from("gift")` when NULL should count as different.

> [!TRAP]
> **Forgetting the join.** `select(Order.id, Customer.name)` with no `join` combines every order with every customer. With 10,000 of each, that is 100 million rows. SQLAlchemy gives a "cartesian product" warning. Turn it into an error in tests.

> [!TRAP]
> **`len(session.scalars(...).all())` to count.** It loads every object to get one number. Use `select(func.count()).select_from(Order)`. To know if anything exists, use `select(exists().where(...))`.

> [!TRAP]
> **The same key twice in one upsert.** Postgres fails with "ON CONFLICT DO UPDATE command cannot affect row a second time". Merge duplicates in Python before you send the batch.

> [!WARNING]
> `filter_by(id=5)` after a join raises `AmbiguousColumnError` in SQLAlchemy 2.1 if both models have an `id`. In 2.0 it silently used one of them. With joins, write `where(Order.id == 5)`.

## Interview questions

### Q1. What is the difference between execute(), scalars() and scalar()?

All three send the statement. The difference is the shape of the result.

`execute()` gives rows. I use it when I select several columns, and I read them by name, like `row.revenue`.

`scalars()` takes the first item of each row. For `select(Order)` each row holds one `Order`, so with `scalars()` I get the objects directly and not tuples of one.

`scalar()` returns just one value from the first row, or `None`. It fits counts and existence checks.

A small warning: if I call `scalars()` on a query with two columns, the second one is dropped with no error.

### Q2. When do you use one(), one_or_none() and first()?

It depends on what I believe about the data.

`one()` says there must be exactly one row, and anything else is a bug. `one_or_none()` says zero or one, which fits a lookup by a unique email. An endpoint can then turn `None` into a 404.

`first()` says I only want the top row of an ordered list, such as the latest order. It doesn't complain about more rows, so for a "unique" lookup it hides duplicates.

Also, `first()` doesn't add `LIMIT 1` to the SQL in the 2.x style. If the query can match many rows, I add `.limit(1)` myself.

### Q3. How does SQLAlchemy protect you from SQL injection, and where can you still get it wrong?

Values become bound parameters. The SQL text has a placeholder, and the driver sends the value separately. Postgres never parses the value as SQL, so quotes in a user's text do nothing.

It goes wrong when I build SQL text myself. `text(f"... WHERE name = '{name}'")` is a normal injection hole, even with SQLAlchemy. Inside `text()` I use `:name` parameters.

The second place is names of columns or tables, because these can't be parameters. For sorting I take a key from the client and look it up in a dictionary of allowed columns. `getattr(Order, user_input)` is not safe enough: a user could sort by an internal column and learn something about its values.

### Q4. What is wrong with this code?

```python
def search(session, status=None, min_total=None):
    stmt = select(Order)
    if status:
        stmt.where(Order.status == status)
    if min_total:
        stmt = stmt.where(Order.total >= min_total)
    orders = session.scalars(stmt).all()
    return sorted(orders, key=lambda o: o.created_at)[:20]
```

Three things. The first `where` has no effect. A statement is immutable, so `where()` returns a new one, and here it is thrown away. The filter is silently ignored, which could show a user orders they should not see.

`if min_total:` skips the filter for `0`. It should be `is not None`.

And it loads every matching order to sort in Python and keep 20. With a million rows this uses a lot of memory. The database should do it: `.order_by(Order.created_at, Order.id).limit(20)`, with an index that supports it.

A test for each filter would catch the first bug. A linter normally doesn't.

### Q5. A list shows the same customer three times. What happened?

Most likely the query joins customers to orders and returns one row for each match. A customer with three orders appears three times. The join is correct, but it answers another question.

A quick fix is `.distinct()`, but I avoid it as a first reaction. The database still builds all the duplicates and then removes them, and it may hide a wrong join.

If I only filter by orders, I use `Customer.orders.any(...)`, which becomes `EXISTS`. Each customer comes once.

The same effect breaks sums. If I join orders to items and also to payments, each order total is counted several times. Then I aggregate each side in its own subquery and join the results.

### Q6. How do you get the latest three orders for each customer?

I use a window function. `row_number()` partitioned by customer and ordered by date, newest first, gives each order a number inside its customer. I put it in a CTE and keep the rows with a number of 3 or less.

The outer level is needed because `WHERE` is evaluated before window functions.

For many orders and few customers I would compare it with a `LATERAL` join, which runs a small `LIMIT 3` query per customer. With an index on `(customer_id, created_at)` it reads only the rows it needs, while the window version may number all of them.

The version I would refuse is a loop in Python that runs one query per customer.

### Q7. You run a bulk update(). What happens to objects that are already loaded?

`session.execute(update(Order)...)` sends one statement to Postgres. The session may already hold some of these orders, so its copies could now be old.

For ORM statements SQLAlchemy corrects this by default. The option is `synchronize_session="auto"`. It first tries to apply the same change to the matching objects in Python. If it can't evaluate the condition there, it asks Postgres which rows changed, with `RETURNING`.

There are two cases where I get old values. One is `synchronize_session=False`, which people use for speed. The other is an update through `text()`, because the session doesn't know which rows it touched. Then I call `session.expire_all()`, or I start with a new session.

The bulk update also doesn't change the version column of optimistic locking, so I increase it in `values()` myself if I use one.

### Q8. What does this print?

```python
from sqlalchemy import column

age, city = column("age"), column("city")

print((city == "Lahore") and (age > 18))
print((city == "Lahore") & (age > 18))
```

```text
city = :city_1
city = :city_1 AND age > :age_1
```

The first line lost the age condition.

Python's `and` asks the left side "are you true?". SQLAlchemy must give a real answer for `==`, because Python also needs it for things like `x in list`. It compares the two sides as objects, finds that they differ, and says `False`. So `and` returns the left expression and never uses the right one.

`&` can be redefined by a library, and SQLAlchemy uses it for AND. `and` can't be redefined. With `&` I need brackets, because it binds tighter than `==`. In `where()` I prefer commas, so the question never comes up.

### Q9. You need to export five million rows as CSV. How?

I don't call `.all()`, because it would hold five million rows in memory.

I select only the columns I need, not entities, and set `yield_per` to a few thousand. SQLAlchemy then uses a server-side cursor and reads in batches. I write each batch out and forget it, so memory stays flat.

There is a cost. The transaction stays open for minutes. It holds a connection, and it stops vacuum from removing old row versions. So I run this in a background job, against a read replica if we have one, and the user gets a link when the file is ready.

If it must restart after a failure, I page by primary key instead: `id > last_id`, limit 5,000, each page in its own short transaction. I lose the single consistent snapshot, but it can continue where it stopped.

### Q10. How do you decide between ORM queries, Core and raw SQL?

My default is `select()` with models. It is typed, it can be composed, and a renamed column is easy to find.

If I only need a few columns, I still use `select()`, but with columns and not entities. This skips object tracking and is much lighter for large reads.

I use `text()` when the SQL is easier to read than the Python version, often a report with many CTEs, or a Postgres feature with no good support. I keep it in one place, with named parameters and a test that runs it against real Postgres.

I don't think of it as ORM against SQL. The question is who has to maintain the query. I would still read the SQL that the ORM sends for any query on a hot path.

### Q11. Your list endpoint has fifteen optional filters. What problems do you expect in production?

The code is easy, each filter adds a `where`. The database is the hard part.

Fifteen filters give thousands of combinations, and I can't have an index for each. So I look at real usage. Usually two or three filters appear in most requests, such as tenant and status, and I index those with the sort column at the end.

The rare combinations need protection: always a limit with a maximum, a statement timeout, and a required main filter, for example the tenant or a date range. Free text search gets its own index, not `ILIKE '%x%'` on a big table.

For paging I use keyset. An exact total count is often slower than the page itself, so I ask the product team if "more than 1,000" is enough.

> [!SENIOR]
> Point out that the API contract decides the database cost. A filter that is public today must be fast for years, because mobile clients in the field will keep sending it. It is cheaper to refuse a filter in review than to remove it later.

### Q12. A report query worked for a year and now takes 40 seconds and blocks other work. What do you do?

First I stop the damage. I find it in `pg_stat_activity`, cancel it if needed, and give report queries their own statement timeout and a small separate pool. Then they can't take the connections of normal requests.

Then I look for the cause. I print the SQL from SQLAlchemy and run `EXPLAIN (ANALYZE, BUFFERS)` with the same values. Typical reasons are data growth that made the plan change, old statistics, or a filter that no index supports.

Fixes from cheap to expensive: a better index, only the columns needed, aggregating before joining. If it still reads millions of rows each time, the design is wrong for a live table. Then I pre-calculate: a materialised view or a summary table updated by a job, or run it on a replica.

> [!SENIOR]
> Add how the team would have seen it earlier: a dashboard on mean time per query from `pg_stat_statements`, with an alert on growth. A query rarely becomes slow overnight. Someone just notices it overnight.

## Problem solving

### Problem 1: Customers who stopped buying

Find customers who have at least one order but no order in the last N days. Return the name and the date of their last order, oldest first. Use one query.

#### Solution

"No order since a date" is the same as "the newest order is before that date". So group by customer and filter on the maximum with `having`:

```python
def inactive_since(cutoff: datetime):
    last_order = func.max(Order.created_at).label("last_order")
    return (
        select(Customer.name, last_order)
        .join(Customer.orders)
        .group_by(Customer.id)
        .having(func.max(Order.created_at) < cutoff)
        .order_by(last_order)
    )


for name, last in session.execute(inactive_since(day + timedelta(days=4))):
    print(name, last.date())  # -> Ada 2026-12-03
```

A common wrong answer is `where(Order.created_at < cutoff)`. It finds everyone who **has** an old order, including customers who also bought today. Ben would appear.

The plain join leaves out Cy, who never ordered, and that is what the task asks for. `group_by(Customer.id)` is enough to select the name, because `id` is the primary key.

### Problem 2: Get or create without a race

Two requests can create the same tag at the same time. Write `get_or_create_tag(session, name)` so that both get the same row, and neither gets an error.

#### Solution

Try to insert and ignore a conflict. If nothing came back, the row already exists, so read it:

```python
class Tag(Base):
    __tablename__ = "tags"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(unique=True)


Tag.__table__.drop(engine, checkfirst=True)
Tag.__table__.create(engine)


def get_or_create_tag(session: Session, name: str) -> Tag:
    stmt = (
        insert(Tag)
        .values(name=name)
        .on_conflict_do_nothing(index_elements=[Tag.name])
        .returning(Tag)
    )
    tag = session.scalars(stmt).one_or_none()
    if tag is None:
        tag = session.scalars(select(Tag).where(Tag.name == name)).one()
    return tag


a = get_or_create_tag(session, "sale")
b = get_or_create_tag(session, "sale")
print(a.id == b.id)  # -> True
```

If another transaction has inserted the name but not committed yet, `ON CONFLICT` waits for it to finish. After its commit, our insert does nothing and the select finds the row. This works at the default level, read committed, where each statement sees newly committed rows.

If tags exist most of the time, do the `select` first. It avoids a write and a used-up sequence number on each call.

## Recap

- A statement is an immutable description. Always keep the result of `.where()`, and nothing runs until you execute.
- `execute()` gives rows, `scalars()` gives the first item of each. Choose `one_or_none()` for unique lookups.
- Never use Python `and`, `or` or `not` on columns. Use commas, `or_()` and `not_()`.
- Join when you need the other table's data. Use `any()`, `has()` or `exists()` when you only filter.
- Count, sort, limit and total in the database, not in a Python loop.
- Bound parameters protect values. Column names for sorting need an allow-list.
- An upsert is atomic, needs a unique index, and reads the new values from `excluded`.
- `yield_per` keeps memory flat, but holds a connection and a transaction open.
- Keyset pagination compares a tuple with a unique last column, and stays fast on deep pages.
