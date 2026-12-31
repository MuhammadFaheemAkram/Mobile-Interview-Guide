---
title: Engine, Models and Mappings
summary: "How a Python class becomes a Postgres table in SQLAlchemy 2: the engine, typed columns, defaults, relationships, cascades, enums and hybrid properties."
level: core
tags: [sqlalchemy, orm, postgres, models, mapping]
checked: 2026-12-23
---

## Overview

An ORM (object-relational mapper) connects two worlds. On one side you have Python classes and objects. On the other side you have tables and rows. A **mapping** is the description that says which class belongs to which table, and which attribute belongs to which column.

In SQLAlchemy the work is split between three things:

- the **engine** knows how to reach the database,
- the **model** describes a table,
- the **session** (next topic) loads and saves objects.

Interviewers ask about mappings because they decide the quality of everything after it. A wrong default, a missing constraint or a careless cascade is easy to write and hard to fix once there are ten million rows.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** a mapped class looks like a SwiftData `@Model`, a Room `@Entity` or a drift table. The big difference is who owns the data. Your phone's database has one user and one app version. Postgres has many server processes writing at the same time, so important rules must live in the **database**, not only in the class.

## How it works under the hood

### Two layers: Core and ORM

SQLAlchemy is really two libraries, one on top of the other.

```mermaid
flowchart TD
  A["Your models and the session"] --> B["ORM: objects and changes"]
  B --> C["Core: tables and SQL expressions"]
  C --> D["Dialect: Postgres flavour of SQL"]
  D --> E["Driver: psycopg or asyncpg"]
  E --> F["Postgres"]
```

**Core** knows tables, columns and SQL statements. It returns rows. **The ORM** knows classes, objects and relationships. It uses Core to do its work.

### The engine: one per process

The engine is the starting point for all database access. It holds two things: a **dialect** (how to speak to this database) and a **connection pool** (open connections that are used again).

The URL tells it both:

| Part of the URL | Example | Meaning |
| --- | --- | --- |
| Dialect | `postgresql` | Which SQL to write |
| Driver | `+psycopg` or `+asyncpg` | Which library talks to the server |
| The rest | `app:secret@db.example.com/shop` | Login, host, database |

Since SQLAlchemy 2.1, plain `postgresql://` means psycopg 3. Before, it meant psycopg2. It is safer to always write the driver.

Two facts to remember:

- `create_engine()` **does not connect**. The first connection opens when you run the first statement, so a wrong password fails there.
- Create **one engine per process**, when the app starts. A new engine per request means a new pool per request, and Postgres soon runs out of connections.

### What a model class creates

When Python reads a class that inherits from your `Base`, SQLAlchemy builds two objects from it:

1. A **Table**, stored in `Base.metadata`. This is the catalogue of your schema. Alembic compares it with the real database.
2. A **mapper**, which connects each attribute to a column.

It also replaces each attribute with a **descriptor** (an object that controls reading and writing). That is why `Order.total > 100` gives a SQL condition, while `order.total > 100` gives a normal `bool`. The class attribute builds SQL. The instance attribute holds a value.

### How a type hint becomes a column

`Mapped[...]` is the Python side. `mapped_column(...)` adds the details that a type can't say.

| You write | Postgres column |
| --- | --- |
| `Mapped[int]` | `INTEGER NOT NULL` |
| `Mapped[str]` | `VARCHAR NOT NULL`, no length limit |
| `Mapped[str \| None]` | `VARCHAR`, `NULL` allowed |
| `Mapped[Decimal]` | `NUMERIC NOT NULL` |
| `Mapped[bool]` | `BOOLEAN NOT NULL` |
| `Mapped[uuid.UUID]` | `UUID NOT NULL` |
| `Mapped[datetime]` | `TIMESTAMP WITHOUT TIME ZONE` (careful) |

So `None` in the type decides `NULL` in the table. Don't add `nullable=True` to a `Mapped[str]`: the type checker then promises "never `None`", and the database breaks that promise in production.

The last row is a trap: the default for `datetime` has no time zone. A `type_annotation_map` on the `Base` fixes it for all models at once, as the first example shows.

### Where a default runs

This is a favourite question, because the names look alike:

| Option | Who sets the value | When |
| --- | --- | --- |
| `default=` | SQLAlchemy, in Python | At `INSERT`, if you gave no value |
| `server_default=` | Postgres | At `INSERT`, for **every** client |
| `onupdate=` | SQLAlchemy | At `UPDATE` through SQLAlchemy |

`default=` is not in the table definition. If a script inserts with plain SQL, it gets no default. `server_default=` is a part of the table, so everybody gets it. You also need it when you add a `NOT NULL` column to a table that already has rows.

`onupdate=` has the same limit: Postgres knows nothing about it. If other programs write to the table, use a database trigger.

### A relationship has two halves

- `ForeignKey("customers.id")` is a real column with a real constraint. Postgres enforces it.
- `relationship()` exists only in Python. It creates no column. It lets you write `order.customer` and `customer.orders`.

`back_populates` connects the two sides of one link. If you set `order.customer = c`, then `c.orders` shows the order at once, before any SQL.

### Cascades: two systems with the same word

When you delete a customer, what happens to the orders? There are two answers, and they work at different levels:

| | ORM `cascade=` | Database `ondelete=` |
| --- | --- | --- |
| Where | `relationship()` | `ForeignKey()` |
| Works for | `session.delete(obj)` only | Every `DELETE`, from anywhere |
| How | Loads children, deletes them by id | Postgres deletes them |
| Cost with many children | High | Low |

The ORM default is `save-update, merge`: adding a parent also adds its children, but deleting is not included. Without a delete cascade, `session.delete(customer)` sets `customer_id` to `NULL` on each child. If the column is `NOT NULL`, you get an `IntegrityError`.

- `delete`: delete the children with the parent.
- `delete-orphan`: also delete a child when you **remove it from the list**. Use it when a child makes no sense alone, like a line of an order.
- `passive_deletes=True`: do not load the children, trust `ON DELETE CASCADE` in Postgres.

## Code examples

### A base class with good habits

Put your decisions in one place. Every model then follows them:

```python
import enum
import os
from datetime import datetime
from decimal import Decimal
from typing import Annotated

from sqlalchemy import (CheckConstraint, DateTime, Enum, ForeignKey, MetaData,
                        Numeric, create_engine, event, func)
from sqlalchemy.orm import (DeclarativeBase, Mapped, Session, mapped_column,
                            relationship)

NAMES = {
    "pk": "pk_%(table_name)s",
    "fk": "fk_%(table_name)s_%(column_0_N_name)s",
    "ix": "ix_%(table_name)s_%(column_0_N_name)s",
    "uq": "uq_%(table_name)s_%(column_0_N_name)s",
    "ck": "ck_%(table_name)s_%(constraint_name)s",
}


class Base(DeclarativeBase):
    metadata = MetaData(naming_convention=NAMES)
    type_annotation_map = {datetime: DateTime(timezone=True)}
```

The **naming convention** gives each constraint a predictable name. Without it, Postgres invents names. Later a migration must drop a constraint, and it needs the exact name. Known names also help with errors: your code can turn `uq_customers_email` into "this email is already used".

### A mixin and a reusable type

A **mixin** is a small class that adds the same columns to many models. An `Annotated` type does the same for one column:

```python
Money = Annotated[Decimal, mapped_column(Numeric(12, 2))]


class TimestampMixin:
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        server_default=func.now(), onupdate=func.now()
    )


class OrderStatus(enum.StrEnum):
    NEW = "new"
    PAID = "paid"
```

### The models

```python
class Customer(TimestampMixin, Base):
    __tablename__ = "customers"

    id: Mapped[int] = mapped_column(primary_key=True)
    email: Mapped[str] = mapped_column(unique=True)
    nickname: Mapped[str | None]
    orders: Mapped[list["Order"]] = relationship(
        back_populates="customer", cascade="all, delete-orphan"
    )


class Order(TimestampMixin, Base):
    __tablename__ = "orders"
    __table_args__ = (CheckConstraint("total >= 0", name="total_positive"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    customer_id: Mapped[int] = mapped_column(
        ForeignKey("customers.id", ondelete="CASCADE"), index=True
    )
    total: Mapped[Money]
    status: Mapped[OrderStatus] = mapped_column(
        Enum(OrderStatus, native_enum=False, create_constraint=True, length=20,
             name="status_valid", values_callable=lambda e: [m.value for m in e]),
        default=OrderStatus.NEW,
    )
    customer: Mapped[Customer] = relationship(back_populates="orders")
```

`Mapped[list["Order"]]` uses quotes because `Order` is defined later. SQLAlchemy finds the class by its name when it is first needed.

### What the ORM sends to create the table

You can print the SQL without a database. It is a good way to check that you wrote what you meant:

```python
from sqlalchemy.dialects import postgresql
from sqlalchemy.schema import CreateTable

ddl = CreateTable(Order.__table__).compile(dialect=postgresql.dialect())
print(str(ddl).strip().replace("\t", "  "))
```

```text
CREATE TABLE orders (
  id SERIAL NOT NULL,
  customer_id INTEGER NOT NULL,
  total NUMERIC(12, 2) NOT NULL,
  status VARCHAR(20) NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
  CONSTRAINT pk_orders PRIMARY KEY (id),
  CONSTRAINT ck_orders_total_positive CHECK (total >= 0),
  CONSTRAINT fk_orders_customer_id FOREIGN KEY(customer_id) REFERENCES customers (id) ON DELETE CASCADE,
  CONSTRAINT ck_orders_status_valid CHECK (status IN ('new', 'paid'))
)
```

Look at three things: the amount has a precision, the times have a time zone, and each constraint has a readable name.

The index on `customer_id` is created by a separate statement. Postgres **does not** index a foreign key by itself, so `index=True` is your job.

### When defaults appear on the object

```python
engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)

with Session(engine) as session:
    customer = Customer(email="a@example.com")
    order = Order(total=Decimal("9.90"), customer=customer)
    print(order.status, order.created_at, customer.orders == [order])

    session.add(customer)  # the order is added too (save-update cascade)
    session.flush()        # sends the INSERTs
    print(order.status, order.created_at is not None, order.customer_id)
    session.commit()
```

```text
None None True
new True 1
```

Before the flush, `status` is `None`, even though the column has a default. A default is for the `INSERT`, not for the Python object. During the flush, SQLAlchemy asks Postgres to return the generated values (`RETURNING`), so afterwards they are all there.

### Deleting: ORM cascade against database cascade

A small listener prints the statements, so we can compare. The customer has three orders:

```python
def delete_customer(email: str) -> None:
    with Session(engine) as session:
        customer = Customer(email=email, orders=[Order(total=1) for _ in range(3)])
        session.add(customer)
        session.commit()
        event.listen(engine, "before_cursor_execute", show)
        session.delete(customer)
        session.commit()
        event.remove(engine, "before_cursor_execute", show)


def show(conn, cursor, statement, parameters, context, executemany):
    rows = len(parameters) if executemany else 1
    print(" ".join(statement.split()[:3]), "x", rows)


delete_customer("b@example.com")
```

```text
SELECT customers.id, customers.email, x 1
SELECT orders.id, orders.customer_id, x 1
DELETE FROM orders x 3
DELETE FROM customers x 1
```

The first `SELECT` reads the customer again after the commit. The second one loads every order into memory, only to delete it. With 50,000 orders, this is slow and uses a lot of memory.

With `passive_deletes=True`, SQLAlchemy skips the loading and Postgres does the work:

```python
class Account(Base):
    __tablename__ = "accounts"
    id: Mapped[int] = mapped_column(primary_key=True)
    entries: Mapped[list["Entry"]] = relationship(
        cascade="all, delete-orphan", passive_deletes=True
    )


class Entry(Base):
    __tablename__ = "entries"
    id: Mapped[int] = mapped_column(primary_key=True)
    account_id: Mapped[int] = mapped_column(
        ForeignKey("accounts.id", ondelete="CASCADE"), index=True
    )


Base.metadata.create_all(engine)
with Session(engine) as session:
    session.add(Account(entries=[Entry() for _ in range(3)]))
    session.commit()

with Session(engine) as session:
    account = session.get_one(Account, 1)
    event.listen(engine, "before_cursor_execute", show)
    session.delete(account)
    session.commit()  # -> DELETE FROM accounts x 1
```

### Hybrid properties: one rule, Python and SQL

A normal `@property` works on an object, but you can't use it in a query. A **hybrid property** works in both places. On an instance it runs Python. On the class it builds SQL:

```python
from sqlalchemy import select
from sqlalchemy.ext.hybrid import hybrid_property
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class Product(Base):
    __tablename__ = "products"
    id: Mapped[int] = mapped_column(primary_key=True)
    stock: Mapped[int]
    reserved: Mapped[int]

    @hybrid_property
    def available(self) -> int:
        return self.stock - self.reserved


print(Product(stock=10, reserved=4).available)
print(select(Product.id).where(Product.available > 0))
```

```text
6
SELECT products.id
FROM products
WHERE products.stock - products.reserved > :param_1
```

This works because `-` means the same in Python and in SQL. An `if` or a `len()` does not translate. For those you write a second version with `@available.inplace.expression`.

### Models as dataclasses

By default the constructor accepts any mapped name as a keyword, and nothing is required. With `MappedAsDataclass` you get a real `__init__` with required arguments, and a `__repr__`:

```python
from sqlalchemy.orm import (DeclarativeBase, Mapped, MappedAsDataclass,
                            mapped_column)


class Base(MappedAsDataclass, DeclarativeBase, kw_only=True, eq=False):
    pass


class Tag(Base):
    __tablename__ = "tags"
    id: Mapped[int] = mapped_column(primary_key=True, init=False)
    name: Mapped[str]
    colour: Mapped[str] = mapped_column(default="grey")


print(Tag(name="urgent"))  # -> Tag(id=None, name='urgent', colour='grey')
```

Here the default **is** visible before the flush, which is what many people expect. `eq=False` keeps comparison by identity and keeps objects hashable. The session and `set` need that.

## Pitfalls and interview traps

> [!TRAP]
> **`default=datetime.now(timezone.utc)` with the brackets.** The function runs once, when the module is imported. Every row gets the start time of the server. Pass a function without calling it, or better, use `server_default=func.now()`.

> [!TRAP]
> **Reading `updated_at` after an update in async code.** `onupdate=func.now()` runs in Postgres, so SQLAlchemy doesn't know the new value and marks the attribute as expired. The next read needs a query, and with an async session you get `MissingGreenlet`. Set `__mapper_args__ = {"eager_defaults": True}` on the model, and the `UPDATE` returns the value.

> [!TRAP]
> **An enum stored by name.** With a Python `Enum`, SQLAlchemy stores the member **name** (`"PAID"`), not the value (`"paid"`). Other programs that read the table are surprised. Use `values_callable` to store the values, and decide this before the first row exists.

> [!TRAP]
> **`create_all()` as a migration tool.** It creates missing tables. It never changes an existing one, and it doesn't warn you. Use it in tests and Alembic everywhere else.

> [!TRAP]
> **`session.execute(delete(Customer).where(...))` ignores ORM cascades.** It is one SQL statement, and no objects are loaded. Only `ON DELETE CASCADE` in the database protects you there.

## Interview questions

### Q1. What is the difference between SQLAlchemy Core and the ORM?

Core is the lower layer. It has the engine, the connection pool, table definitions and the SQL expression language. When I run a statement with Core, I get rows.

The ORM sits on top. It maps classes to tables, and a session tracks objects and writes their changes for me. It uses Core for every statement.

In an application I use the ORM for most work, because I think in objects, relationships and transactions. I go down to Core-style statements for bulk work, such as updating 100,000 rows with one `UPDATE`, because creating an object for each row would cost time and memory.

In 2.x both use the same `select()`, `insert()` and `update()`, in the same session and transaction.

### Q2. What does the engine do, and how many should an application have?

The engine knows how to reach one database. It holds the dialect, which writes SQL for Postgres, and the connection pool, which keeps connections open so they can be used again.

I create one per process, at start-up, and share it. Threads can share it safely. An engine per request is a serious bug: each one has its own pool, so nothing is reused and Postgres runs out of connections.

Creating it does not connect. A wrong password shows up at the first query. That is why I run a `SELECT 1` in the readiness check.

One warning: after a process fork, the child must not use the parent's connections. With several workers, each worker should create its own engine, or call `engine.dispose(close=False)` in the child.

### Q3. What does this print?

```python
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    active: Mapped[bool] = mapped_column(default=True)


print(User().active)  # -> None
```

It prints `None`. The default belongs to the column, and SQLAlchemy uses it when it writes the `INSERT`. Until the flush, nobody has set the attribute on this object.

It matters in real code: `if user.active:` right after creating the object is false. I have three fixes: pass the value in the constructor, flush first, or use `MappedAsDataclass`, where the default is visible on the object from the start.

### Q4. When do you use default and when server_default?

`default` runs in Python, inside SQLAlchemy. `server_default` is part of the table, and Postgres applies it for every client.

I use `server_default` for facts that must be true whoever writes: `created_at` with `now()`, or a flag that is false at the beginning. Clock time is a good example, because ten servers have ten slightly different clocks and the database has one.

I use `default` when the value needs Python logic, such as a UUID made by the application.

When I add a `NOT NULL` column to a table that already has rows, I need `server_default`, because the existing rows need a value during the `ALTER TABLE`. A Python default doesn't help there.

### Q5. What is the difference between a ForeignKey and a relationship?

`ForeignKey` is a database thing. It is on a column, and Postgres refuses an order whose customer doesn't exist.

`relationship()` is a Python thing. It adds no column. It tells the ORM how to go from an order to its customer object, and in which order to write things: the customer must be inserted first, so that its id can be copied into the order.

I can have one without the other. With only the foreign key, the data is safe, but I write the joins myself. With only a relationship and an explicit `primaryjoin`, navigation works, but nothing protects the data.

`back_populates` joins the two directions in memory. I prefer it to the older `backref`, because both sides are visible in the code and the type checker understands them.

### Q6. What is wrong with this model?

```python
class Payment(Base):
    __tablename__ = "payments"
    id: Mapped[int] = mapped_column(primary_key=True)
    amount: Mapped[float]
    order_id: Mapped[int] = mapped_column(ForeignKey("orders.id"))
    created_at: Mapped[datetime] = mapped_column(default=datetime.now())
    details: Mapped[dict] = mapped_column(JSON, default={})
```

`amount` is a `float`, and floats can't hold 0.10 exactly. Money needs `Numeric(12, 2)` with `Decimal`, and a currency.

`datetime.now()` is called at import time, so all rows get the same time. It is also a time without a zone. I would use `DateTime(timezone=True)` and `server_default=func.now()`.

`order_id` has no index. Finding the payments of an order reads the whole table, and so does Postgres when it checks a delete on `orders`.

`JSON` should be `JSONB` on Postgres. Also, a change inside the dict, such as `payment.details["x"] = 1`, is not detected and not saved. It needs `MutableDict` or a new dict.

I would also ask for a unique constraint on the id from the payment provider, so that a repeated webhook can't create two rows.

### Q7. Explain cascade="all, delete-orphan" and how it differs from ON DELETE CASCADE.

`all` means that adding, merging, refreshing and deleting the parent also applies to the children. `delete-orphan` adds one more rule: a child that is removed from the parent's collection is deleted. It says that the parent **owns** the child, like an order owns its lines.

This lives in the ORM, so it works only when I load an object and call `session.delete`. `ON DELETE CASCADE` lives in Postgres and works for every delete, including a script. It is also much faster, because no rows travel to Python.

Normally I use them together, with `passive_deletes=True`. Then the ORM lets Postgres delete the children that aren't loaded.

I don't add a cascade everywhere. For invoices or audit rows I want the opposite, `RESTRICT`: the delete must fail, so that nobody removes business history by mistake.

### Q8. How do you map inheritance, for example card and bank payments?

There are two common ways. Both need a **discriminator**: a column such as `kind` that says which class a row is. In SQLAlchemy I set it with `polymorphic_on` and `polymorphic_identity`.

**Single table**: all kinds share one table. It is simple and fast, with no joins. But a column that only card payments have must allow `NULL`, so I need a `CHECK` to say "required when kind is card".

**Joined table**: a base table has the common columns, and each kind has its own table with the same id. The rules are clean, but every full read needs a join. If I query the base class and then read a field of one kind, each object sends another query. That is N+1 again, and `selectin_polymorphic()` fixes it.

I start with a single table when the kinds differ in a few columns. Often I use no inheritance at all: a `kind` column and a relationship to a details table are easier to understand.

### Q9. What is a hybrid property, and when does it hurt?

It is a property that works on an object and in a query. `product.available` calculates in Python. `Product.available > 0` becomes `stock - reserved > 0` in the SQL. I write the business rule once.

If I need an `if` or a function, I give it a separate SQL version. Then two versions must agree, so a test compares them.

It hurts in two cases. A filter on a calculated value can't use a normal index on the columns, so a big table needs an expression index or a generated column. And a hybrid that goes through a relationship causes a lazy load for each object, which is an N+1 problem.

### Q10. Do you use one class for the table, the API and the business logic?

I separate the API from the table always. Pydantic models describe what clients send and see. ORM models describe storage. They change for different reasons, and one shared class can leak a column such as a password hash.

I don't always separate the business logic from the ORM model. For most services, a small method on the ORM class, like `order.can_be_cancelled()`, is clear and easy to test. A separate domain class for each table means mapping code in both directions, and the session can no longer track changes for me.

I pay that price when the rules are complex and don't match the tables, or when several storage systems are behind one concept.

So: two classes by default, three when the domain has earned it.

> [!SENIOR]
> Say what you lose when you separate domain objects: change tracking, lazy loading and the identity map. Then explain how you replace them, for example with a repository that loads and saves whole aggregates.

### Q11. Deleting one customer takes 40 seconds and sometimes times out. How do you investigate?

I look at the statements first. I turn on SQL logging, or look at the trace of one request, and count them.

If I see a big `SELECT` on child tables followed by many deletes by id, the ORM cascade is loading everything into Python. The fix is `ON DELETE CASCADE` in the database plus `passive_deletes=True` on the relationship.

If there is only one `DELETE` and it is still slow, I suspect a missing index. For each deleted customer, Postgres must look for rows in every table with a foreign key to it. Without an index on the foreign key column, that is a full scan of the table, sometimes several. `EXPLAIN ANALYZE` in a transaction that I roll back shows the time per foreign key. I add the indexes with `CONCURRENTLY`.

If the customer simply has millions of rows, no cascade is a good idea inside a request. I mark the customer as deleted, answer at once, and let a worker delete the data in small batches.

> [!SENIOR]
> Mention the lock. A long delete holds row locks for its whole duration, so other requests for the same customer wait. Small batches keep each transaction short.

### Q12. You join a team with a legacy database of 300 tables and SQLAlchemy 1.3-style models. What do you do?

I would not rewrite 300 models at once. The risk is high and users see nothing.

First, safety. I compare the models with the real database, by running Alembic's autogenerate and reading the result. Old models often don't match production, and I want to know before I touch anything.

Then the official upgrade path: move to 1.4 with its 2.0 warnings turned on in CI, remove the warnings step by step, then move to 2.x. Old `Column()` style models still work there, so typing them is not part of the upgrade.

After that, I convert a model to `Mapped` when we work on it, starting with the modules that change most. A lint rule stops new code in the old style.

The team can stop at any point and still have a working system. That is why I prefer this to a big rewrite.

## Problem solving

### Problem 1: Model a meeting room booking

Rooms have a name that is unique. A booking belongs to one room and has a start, an end and an optional note. Rules: the end is after the start, a room with bookings can't be deleted, and times have a zone. The common query is "bookings of a room, by start time". Write the models, so that the **database** protects the rules.

#### Solution

```python
import os
from datetime import datetime, timedelta, timezone

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, create_engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import (DeclarativeBase, Mapped, Session, mapped_column,
                            relationship)


class Base(DeclarativeBase):
    type_annotation_map = {datetime: DateTime(timezone=True)}


class Room(Base):
    __tablename__ = "rooms"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(unique=True)
    bookings: Mapped[list["Booking"]] = relationship(
        back_populates="room", passive_deletes="all"
    )


class Booking(Base):
    __tablename__ = "bookings"
    __table_args__ = (
        CheckConstraint("ends_at > starts_at", name="ck_bookings_order"),
        Index("ix_bookings_room_start", "room_id", "starts_at"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    room_id: Mapped[int] = mapped_column(ForeignKey("rooms.id", ondelete="RESTRICT"))
    starts_at: Mapped[datetime]
    ends_at: Mapped[datetime]
    note: Mapped[str | None]
    room: Mapped[Room] = relationship(back_populates="bookings")
```

Three decisions to say aloud:

- The index on `(room_id, starts_at)` serves the common query, and it also covers the foreign key. A separate index on `room_id` is not needed.
- `passive_deletes="all"` tells the ORM to leave the children alone. Without it, the ORM would first try to set `room_id` to `NULL`.
- `RESTRICT` then makes Postgres refuse the delete.

Now test the rules:

```python
engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)
nine = datetime(2027, 1, 11, 9, tzinfo=timezone.utc)
hour = timedelta(hours=1)

with Session(engine) as session:
    session.add(Booking(room=Room(name="Blue"), starts_at=nine, ends_at=nine + hour))
    session.commit()


def try_commit(session: Session) -> None:
    try:
        session.commit()
    except IntegrityError as error:
        print(error.orig.diag.constraint_name)


with Session(engine) as session:  # ends before it starts
    session.add(Booking(room_id=1, starts_at=nine, ends_at=nine - hour))
    try_commit(session)

with Session(engine) as session:  # the room still has a booking
    session.delete(session.get_one(Room, 1))
    try_commit(session)
```

```text
ck_bookings_order
bookings_room_id_fkey
```

What is still missing? Two bookings can **overlap**. A check constraint sees only one row, so it can't stop this. Postgres can, with an **exclusion constraint** on a time range (`ExcludeConstraint` in SQLAlchemy's Postgres dialect). The Relational Modelling and Postgres Types topic builds this one.

## Recap

- Core knows tables and SQL. The ORM adds classes, objects and relationships on top.
- One engine per process. Creating it does not open a connection.
- The type in `Mapped[...]` decides the column type and `NULL`. `mapped_column()` adds the rest.
- Set the naming convention and the time zone rule on `Base` on day one.
- `default` runs in Python at `INSERT`. `server_default` belongs to the table and works for everyone.
- `ForeignKey` protects data in Postgres. `relationship()` gives navigation in Python.
- ORM cascades load children. `ON DELETE CASCADE` with `passive_deletes=True` doesn't.
- Postgres does not index foreign keys for you.
- Enums are stored by name unless you use `values_callable`.
- Put rules that must never break into constraints, because many processes write at once.
