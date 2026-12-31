---
title: Relational Modelling and Postgres Types
summary: "How to turn a business into tables, keys and constraints, which Postgres type to pick for each column, and how to say it all as SQLAlchemy models."
level: core
tags: [postgres, sqlalchemy, data-modelling, constraints, uuid, jsonb]
checked: 2026-12-23
---

## Overview

A relational database keeps data in **tables**. A table is a list of rows, and every row has the same columns. Each column has a type and rules. Tables point to each other by storing ids.

**Modelling** means deciding which tables exist, what one row means, and which rules the database must protect. With SQLAlchemy you write this as Python classes. One class is one table, and one object is one row.

Interviewers care because the model outlives the code. You can rewrite an endpoint in a day. Changing a table with 200 million rows that five services read is a project. So they ask you to model something small, then push: "Can two rows contradict each other? What happens on delete? Why that id type?"

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** a Core Data, Room or Drift database has one user and one writer. A server database has many app processes writing at the same moment. A check in your Python code is not enough there, because another process can change the data between the check and the write. The rules have to live in the database too.

## How it works under the hood

### Keys: how rows are identified and connected

- A **primary key** identifies one row. It is unique and never null.
- A **foreign key** stores the primary key of another row. Postgres refuses a value that doesn't exist there, so broken links are impossible.
- A **surrogate key** is an id with no meaning, such as `42` or a UUID.
- A **natural key** is real data that is unique, such as an email or a country code.

The usual choice is a surrogate primary key, plus a `UNIQUE` constraint on the natural key. Emails change. If the email were the primary key, each change would touch every table that points to it.

### Three relationship shapes

| Shape | Where the key goes | Example |
| --- | --- | --- |
| One-to-many | Foreign key on the "many" side | An order belongs to one customer |
| Many-to-many | A third table with two foreign keys | Orders and products |
| One-to-one | Foreign key with `UNIQUE` | User and profile |

```mermaid
flowchart TD
  C["customers"] -->|has many| O["orders"]
  O -->|has many| I["order_items"]
  P["products"] -->|appears in many| I
```

`order_items` is the third table. It often starts as a pure link and then gets its own columns, such as quantity and price. That is a good sign: the link was a real thing in the business.

### Normalisation in plain words

**Normalisation** means that each fact is stored in exactly one place. If a customer's city is copied into every order, one update can miss a row, and then the database holds two answers.

The three forms people name in interviews:

1. **First:** one value per cell. No `"red,blue,green"` in a text column.
2. **Second:** in a table with a two-part key, every column depends on the whole key. A product's name doesn't belong in `order_items`.
3. **Third:** columns depend on the key and not on another column. If `city` follows from `postcode`, it belongs in a postcode table, if you really need that.

In practice, use one test: "If this fact changes, how many rows must I update?" The answer should be one.

### When to break the rule

**Denormalising** means storing something twice on purpose, usually to read faster. A typical case is a `comment_count` on a post. You now own the job of keeping the copy correct.

One case looks like duplication but isn't. The `unit_price` in `order_items` is not a copy of the product's price. It is a different fact: the price **at the time of the sale**.

### Constraints: rules that can't be skipped

| Constraint | It protects |
| --- | --- |
| `NOT NULL` | The value exists |
| `UNIQUE` | No second row with this value |
| `CHECK` | A condition on one row, like `quantity > 0` |
| `FOREIGN KEY` | The row it points to exists |
| `EXCLUDE` | No two rows overlap, like bookings |

A foreign key also decides what happens when the parent is deleted:

| `ondelete` | Effect | Use it for |
| --- | --- | --- |
| none (`NO ACTION`) or `RESTRICT` | Delete fails | Orders of a customer |
| `CASCADE` | Children are deleted too | Items of an order |
| `SET NULL` | The link becomes null | The assignee of a task |

> [!WARNING]
> Postgres creates an index for `PRIMARY KEY` and `UNIQUE`, but **not** for a foreign key column. Without it, "orders of this customer" scans the table, and so does every delete of a customer. Add `index=True` yourself.

### Choosing a type

| Data | Postgres type | In the model |
| --- | --- | --- |
| Text | `text` | `Mapped[str]` with `Text` |
| Money | `numeric(12, 2)` | `Mapped[Decimal]` |
| A moment in time | `timestamptz` | `DateTime(timezone=True)` |
| A calendar date | `date` | `Mapped[date]` |
| Id | `bigint` or `uuid` | `BigInteger` or `Mapped[UUID]` |
| Flexible object | `jsonb` | `JSONB` |

Four details to know:

- **`text` and `varchar(n)` have the same speed** in Postgres. `varchar(n)` only adds a length limit.
- **`float` is binary**, so `0.1 + 0.2` is not `0.3`. Never use it for money. `numeric` is exact.
- **`timestamptz` doesn't store a time zone.** It converts the value to UTC, stores the moment, and shows it in the zone of the session.
- **Plain `Mapped[int]` is a 4-byte `integer`.** It ends at 2,147,483,647.

### Fixed choices: enum, check or table

A status column can be a native `ENUM` type, text with a `CHECK`, or a foreign key to a **lookup table** (a small table that lists the values). Text with a `CHECK` is a calm default. Question 9 compares them.

### Ids: bigint, UUIDv4 or UUIDv7

An index keeps ids in sorted order. If new ids are always the largest, Postgres adds them at the right end. A random UUIDv4 lands anywhere, so inserts touch many index pages and leave half-empty ones.

**UUIDv7** starts with a timestamp in milliseconds, so new ids are nearly in order. Measured here on Postgres 16, primary key index after one million rows were loaded:

| Id | Bytes per value | Index size |
| --- | --- | --- |
| `bigint` | 8 | 21 MB |
| UUIDv7 | 16 | 30 MB |
| UUIDv4 | 16 | 38 MB |

Loading the UUIDv4 table also took about twice as long as the UUIDv7 one.

Python has `uuid.uuid7()` from 3.14, and Postgres has `uuidv7()` from version 18. UUIDv4 is still fine for small tables and for ids that must reveal nothing.

## Code examples

### The shop as models

First the base class and two simple tables:

```python
import os
from datetime import datetime
from decimal import Decimal

from sqlalchemy import (
    BigInteger, CheckConstraint, DateTime, ForeignKey, Identity, Numeric,
    Text, create_engine, func, select,
)
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import (
    DeclarativeBase, Mapped, Session, mapped_column, relationship,
)


class Base(DeclarativeBase):
    type_annotation_map = {
        int: BigInteger,
        str: Text,
        Decimal: Numeric(12, 2),
        datetime: DateTime(timezone=True),
    }


class Customer(Base):
    __tablename__ = "customers"
    id: Mapped[int] = mapped_column(Identity(), primary_key=True)
    email: Mapped[str] = mapped_column(unique=True)
    phone: Mapped[str | None]  # "| None" makes the column nullable
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class Product(Base):
    __tablename__ = "products"
    id: Mapped[int] = mapped_column(Identity(), primary_key=True)
    name: Mapped[str]
    price: Mapped[Decimal] = mapped_column(CheckConstraint("price >= 0"))
```

`type_annotation_map` sets the good types once for the whole project. Nobody can then forget the time zone or use a 4-byte id.

Now the order and its items. The item table uses both foreign keys together as its primary key, so a product appears once per order:

```python
class Order(Base):
    __tablename__ = "orders"
    __table_args__ = (
        CheckConstraint("status in ('new', 'paid', 'sent')", name="ck_orders_status"),
    )
    id: Mapped[int] = mapped_column(Identity(), primary_key=True)
    customer_id: Mapped[int] = mapped_column(
        ForeignKey("customers.id", ondelete="RESTRICT"), index=True
    )
    status: Mapped[str] = mapped_column(server_default="new")
    items: Mapped[list["OrderItem"]] = relationship(cascade="all, delete-orphan")


class OrderItem(Base):
    __tablename__ = "order_items"
    __table_args__ = (CheckConstraint("quantity > 0", name="ck_items_quantity"),)
    order_id: Mapped[int] = mapped_column(
        ForeignKey("orders.id", ondelete="CASCADE"), primary_key=True
    )
    product_id: Mapped[int] = mapped_column(
        ForeignKey("products.id", ondelete="RESTRICT"), primary_key=True, index=True
    )
    quantity: Mapped[int]
    unit_price: Mapped[Decimal]  # the price at the time of the sale
```

### What the ORM sends to create a table

```python
from sqlalchemy.dialects import postgresql
from sqlalchemy.schema import CreateTable

ddl = CreateTable(OrderItem.__table__).compile(dialect=postgresql.dialect())
print(str(ddl).replace("\t", "  "))
```

```text

CREATE TABLE order_items (
  order_id BIGINT NOT NULL, 
  product_id BIGINT NOT NULL, 
  quantity BIGINT NOT NULL, 
  unit_price NUMERIC(12, 2) NOT NULL, 
  PRIMARY KEY (order_id, product_id), 
  CONSTRAINT ck_items_quantity CHECK (quantity > 0), 
  FOREIGN KEY(order_id) REFERENCES orders (id) ON DELETE CASCADE, 
  FOREIGN KEY(product_id) REFERENCES products (id) ON DELETE RESTRICT
)
```

Print this in a code review. The model is only a description, and this is what the database really knows.

### Constraints at work

Each bad write fails, and the driver tells you which rule stopped it:

```python
engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)

with Session(engine) as s:
    s.add(Customer(email="a@example.com"))
    s.add(Product(name="Tea", price=Decimal("4.50")))
    s.commit()

bad_rows = [
    Customer(email="a@example.com"),
    Order(customer_id=999),
    Order(customer_id=1, status="lost"),
]
for row in bad_rows:
    with Session(engine) as s:
        s.add(row)
        try:
            s.commit()
        except IntegrityError as e:
            print(e.orig.diag.constraint_name)
```

```text
customers_email_key
orders_customer_id_fkey
ck_orders_status
```

In an API you catch the `UNIQUE` case and answer `409 Conflict`. Checking with a `select` first is not enough, because two requests can both see "free" and both insert.

### Time: one moment, many clocks

```python
from datetime import UTC, timedelta, timezone

dubai = timezone(timedelta(hours=4))
moment = datetime(2026, 3, 1, 9, 30, tzinfo=dubai)

with Session(engine) as s:
    s.add(Customer(email="b@example.com", created_at=moment))
    s.commit()
    saved = s.scalars(
        select(Customer.created_at).where(Customer.email == "b@example.com")
    ).one()
    print(saved == moment)        # -> True
    print(saved.astimezone(UTC))  # -> 2026-03-01 05:30:00+00:00
```

The moment is the same, but `+04:00` is lost. If the user's zone matters, for example for "every day at 9:00", store the zone name (`Asia/Dubai`) in its own column.

### JSONB: the change that is never saved

`jsonb` stores a JSON object that you can search. It fits data whose shape differs per row, such as product attributes. There is one famous trap:

```python
import os

from sqlalchemy import create_engine, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.mutable import MutableDict
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column


class Base(DeclarativeBase): ...


class Device(Base):
    __tablename__ = "devices"
    id: Mapped[int] = mapped_column(primary_key=True)
    plain: Mapped[dict] = mapped_column(JSONB)
    tracked: Mapped[dict] = mapped_column(MutableDict.as_mutable(JSONB))


engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.create_all(engine)

with Session(engine) as s:
    device = Device(plain={"os": "iOS"}, tracked={"os": "iOS"})
    s.add(device)
    s.commit()
    device.plain["os"] = "Android"
    device.tracked["os"] = "Android"
    s.commit()
    print(device.plain)    # -> {'os': 'iOS'}
    print(device.tracked)  # -> {'os': 'Android'}
    query = select(Device.id).where(Device.tracked.contains({"os": "Android"}))
    print(s.scalars(query).all())  # -> [1]
```

SQLAlchemy notices when you **assign** an attribute, not when you change the dict inside it. `MutableDict` adds that, but only for the top level of the object.

### Soft delete with a partial unique index

**Soft delete** means setting `deleted_at` instead of removing the row. A normal `UNIQUE` then blocks a user who wants to register again with the same email. A **partial index** covers only the rows you choose:

```python
class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        Index(
            "uq_users_email_active",
            "email",
            unique=True,
            postgresql_where=text("deleted_at IS NULL"),
        ),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    email: Mapped[str]
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
```

### Multi-tenancy: the tenant in the key

A **tenant** is one customer company of your product. The common design is one set of tables with a `tenant_id` column everywhere. A composite foreign key makes it impossible to link rows of two tenants:

```python
class Task(Base):
    __tablename__ = "tasks"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "project_id"], ["projects.tenant_id", "projects.id"]
        ),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    tenant_id: Mapped[int] = mapped_column(index=True)
    project_id: Mapped[int]
```

`projects` needs `UNIQUE (tenant_id, id)` for this. A task of tenant 1 can now never point to a project of tenant 2, even if the endpoint has a bug.

## Pitfalls and interview traps

> [!TRAP]
> **`Mapped[datetime]` without a time zone.** The default is `timestamp without time zone`. With asyncpg, saving `datetime.now(UTC)` there fails with "can't subtract offset-naive and offset-aware datetimes". Set `DateTime(timezone=True)` once in `type_annotation_map`.

> [!TRAP]
> **A Python enum is stored by name, not by value.** For `PAID = "paid"`, SQLAlchemy saves `PAID`. Someone who queries `'paid'` by hand finds nothing. Pass `values_callable` to `Enum` to store the values, and decide this before the first migration.

> [!TRAP]
> **`Enum(..., native_enum=False)` has no check.** You get a plain `VARCHAR`. Python code is protected, but any other writer can store anything. Add `create_constraint=True` with a name.

> [!TRAP]
> **JSONB for everything.** It feels fast in week one. Later nobody knows which keys exist, types are not checked, and a join on a key is slow. If you filter by a field every day, make it a column.

## Interview questions

### Q1. How do you model one-to-many, many-to-many and one-to-one?

For one-to-many, the foreign key goes on the "many" side. Each order has a `customer_id`.

For many-to-many, I add a third table with two foreign keys, such as `order_items` with `order_id` and `product_id`. The two together are the primary key, so the same pair can't appear twice. If the link has its own data, like a quantity, I map it as a real model and not as a hidden table.

One-to-one is a foreign key with a unique constraint. I first ask if it should be one table. I split when one part is optional, large, rarely read, or has stricter access rules, such as identity documents.

### Q2. Explain normalisation without the textbook words.

Every fact lives in one place, and other tables refer to it by id.

If I store the customer's address in each order as text, a correction means updating many rows, and one will be missed. Then two rows disagree, and no query can tell me which is right. With one `customers` row, the update happens once.

My test for a column is the number of rows that one change must touch. More than one means that it is in the wrong table.

I also check that the facts are really the same. The delivery address of a finished order should **not** follow the customer's new address. It is a historical fact, so I copy it into the order on purpose.

### Q3. When would you denormalise, and how do you keep it safe?

When I have measured a read that is too slow or too frequent, and an index doesn't solve it. A typical case is a feed that shows a comment count for each post.

The price is that two places hold the same fact, so I need one clear owner. For a counter, I update it in the same transaction as the insert, with `count = count + 1` in the database and not in Python. For a dashboard, I use a summary table or a materialised view that is rebuilt every few minutes, and I tell the product team how old it can be.

I also plan for drift: a job recalculates the values from the source and reports differences.

### Q4. Pydantic already validates the input. Why add constraints in the database?

They protect against different things. Pydantic checks one request: the types, the length, the range. It gives the client a good message.

It can't see other requests. Two sign-ups with the same email, 5 ms apart, both pass validation and both pass a `select` that looks for the email. Only a unique constraint decides that race.

And the API is not the only writer. There are workers, migrations, admin scripts and a colleague with a SQL console. A constraint holds for all of them.

So I do both. I validate at the edge for good errors, put the rules that must never break into the database, and translate an `IntegrityError` on a known constraint name into a `409`.

### Q5. What is the difference between timestamp and timestamptz?

`timestamptz` is a moment in time. Postgres converts the input to UTC, stores that, and converts it to the session's time zone when it shows it. It does not store the original zone. Both types take 8 bytes.

Plain `timestamp` is only what a clock on a wall shows. The database can't tell whether 9:30 was in Madrid or in London. Comparing two of them from different servers is then wrong without any error.

So for events like `created_at` I always use `timestamptz` and aware datetimes in Python.

For a future local event, such as a class every Monday at 9:00, I store the local time and the zone name, because governments change the rules, and the UTC time of a future event can move.

### Q6. How do you store money?

As `numeric(12, 2)` with `Decimal` in Python, or as a `bigint` of the smallest unit, such as cents. Both are exact. A float is not: many amounts, like 0.10, have no exact binary form, and the errors add up in totals.

I also store the currency, as a three-letter code next to the amount, because 100 means nothing without it. Not all currencies have two decimals: the yen has none and the Kuwaiti dinar has three.

Payment providers often use integers, and `numeric` is easier to read in SQL. The important thing is one choice for the whole system, and that the JSON doesn't turn it into a float on the way to the app.

### Q7. What is wrong with this model?

```python
class Order(Base):
    __tablename__ = "orders"
    id: Mapped[int] = mapped_column(primary_key=True)
    customer_email: Mapped[str]
    product_ids: Mapped[str]  # "12,15,40"
    total: Mapped[float]
    status: Mapped[str]
    created_at: Mapped[datetime] = mapped_column(default=datetime.now)
```

Several things. `product_ids` holds a list inside a string, so there is no foreign key, no quantity, no price at the time of sale, and no index for "orders with product 15". It should be an `order_items` table.

`customer_email` is a link by a value that can change. It should be `customer_id` with a foreign key.

`total` is a float. Money needs `numeric` or integer cents.

`status` accepts any text, so `"Paid"` and `"paid"` can both exist. I want a check or an enum.

`created_at` has no time zone and uses the local clock of each server. I would use `DateTime(timezone=True)` with `server_default=func.now()`.

Finally, the id is a 4-byte integer. For orders I would start with `BigInteger`.

### Q8. bigint, UUIDv4 or UUIDv7 for primary keys?

My default for a new service today is UUIDv7, or `bigint` for internal tables with very many rows.

`bigint` is the smallest and fastest, and pleasant in logs. But it needs the database to create it, and in a URL it lets people guess other ids and count our orders. That must never be the protection, since each request still checks ownership, but it makes a missing check worse.

UUIDv4 can be made anywhere, but it is random. Each insert goes to a random page of the index, so the index grows larger and the cache works less well.

UUIDv7 keeps the benefit and is ordered by time, so inserts go to the end. A phone can create the id offline and retry safely. The cost is 16 bytes instead of 8, in every foreign key too, and that it shows the creation time. When that matters, I expose a separate random id.

### Q9. Native Postgres enum, text with a check, or a lookup table?

It depends on who changes the values.

If they are part of the code, such as `new`, `paid`, `sent`, I like text with a `CHECK`. Adding or removing a value is a small migration. The Python side still uses an enum, so the code is type-safe.

A native enum is stricter and compact. Adding a value is easy, but removing one means creating a new type and rewriting the column. Alembic's autogenerate also doesn't notice a changed value by itself.

If the values are data, for example categories that an admin edits or that need a label in four languages, they belong in a table with a foreign key.

For mobile clients I add one rule: they must handle an unknown value, because old app versions stay in use after we add a new status.

### Q10. When do you use JSONB, and when a column?

A column when I know the field, filter or sort by it, or need a rule on it. That covers most of the data.

JSONB when the shape really varies or is not mine: the raw body of a webhook, settings of plugins, product attributes that differ between shoes and laptops. A GIN index makes "contains this key and value" fast.

I pay for it. There are no types and no foreign keys inside. Changing one key rewrites the whole value, so a large, often updated document is expensive. Postgres also has worse statistics for it, so query plans can be poor.

A good middle way is normal columns for what we query, and one `extra` JSONB column for the rest.

### Q11. Does this insert fail? The unique constraint is on (user_id, device_id).

```python
import os

from sqlalchemy import UniqueConstraint, create_engine, func, select
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column


class Base(DeclarativeBase): ...


class Login(Base):
    __tablename__ = "logins"
    __table_args__ = (UniqueConstraint("user_id", "device_id"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int]
    device_id: Mapped[str | None]


engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.create_all(engine)
with Session(engine) as s:
    s.add_all([Login(user_id=1), Login(user_id=1)])
    s.commit()
    print(s.scalar(select(func.count()).select_from(Login)))  # -> 2
```

It doesn't fail. Both rows are saved, because `device_id` is null. Null means "unknown", and two unknown values are not equal. The constraint only works when all its columns have a value.

I would first ask if the column should be nullable at all. If it should, I add `postgresql_nulls_not_distinct=True` to the constraint, which needs Postgres 15 or later.

### Q12. Would you use soft delete?

Only where the business needs it, such as "restore my project within 30 days" or records we must keep. Not on every table by habit.

It has a real cost. Every query must remember `deleted_at IS NULL`, and one forgotten filter shows deleted data. Unique constraints need a partial index. Foreign keys no longer help, because a deleted parent still exists. And the table keeps growing.

It is also not a real deletion for privacy law. If a user asks us to erase their data, we have to remove or anonymise it.

Alternatives are often better: a status such as `archived`, or moving the record to an archive table in the same transaction. If I do use it, a shared session filter adds the condition, and a job removes old rows for good.

### Q13. How do you design multi-tenancy?

There are three levels: shared tables with a `tenant_id`, one schema per tenant, or one database per tenant.

I start with shared tables. It is the cheapest and there is one migration to run. The danger is a missing filter that shows one company's data to another. So I use several layers: a tenant taken from the token and never from the request, one place in the code that adds the filter, composite foreign keys, and often **row-level security** in Postgres, where the database adds the filter itself.

One schema per tenant isolates better, but with 2,000 tenants every migration runs 2,000 times. One database each is for a few large customers who need their own backups, region or contract.

> [!SENIOR]
> Add two things. First, the "noisy neighbour": one huge tenant slows down the others, so you want limits per tenant and a way to move one tenant out. Second, row-level security is skipped by superusers and, by default, by the table owner, so the app must connect as another role, and with a pooler the tenant must be set per transaction.

### Q14. Inserts into a big table suddenly fail with "nextval: reached maximum value of sequence". What happened, and what do you do?

The primary key is a 4-byte `integer`, and its sequence passed 2.1 billion. It can happen with fewer rows, because rolled-back inserts and `ON CONFLICT` upserts also use up numbers.

First I restore writes. The sequence can start again at the lowest negative number, since those ids are unused. This takes seconds and gives us time. A direct `ALTER COLUMN ... TYPE bigint` rewrites the table under a lock, which could mean hours of downtime.

Then the real fix, online: add a new `bigint` column, fill it in batches while a trigger copies new rows, build a unique index concurrently, and swap the columns in one short transaction. The foreign key columns in other tables need the same.

Afterwards I add an alert at 60% of the range for all sequences, and make `BigInteger` the default in our base class.

> [!SENIOR]
> The order matters: stop the damage, then fix properly, then make sure it can't return. Also say that you would test the negative ids with the oldest mobile version first, since it may parse the id as an unsigned number.

## Problem solving

### Problem 1: Meeting rooms without double bookings

Model bookings for meeting rooms. A booking has a room, a person, a start and an end. Two bookings of the same room must never overlap, even if two requests arrive at the same moment. A booking may start exactly when another one ends.

#### Solution

A check in Python has a race: both requests see a free room. A `UNIQUE` constraint can't help, because overlapping times are not equal. This is the job of an **exclusion constraint** on a range type. `tstzrange` holds a start and an end in one value.

```python
import os
from datetime import UTC, datetime

from sqlalchemy import create_engine, text
from sqlalchemy.dialects.postgresql import TSTZRANGE, ExcludeConstraint, Range
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column


class Base(DeclarativeBase): ...


class Booking(Base):
    __tablename__ = "bookings"
    __table_args__ = (
        ExcludeConstraint(
            ("room_id", "="), ("during", "&&"), name="no_overlap", using="gist"
        ),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    room_id: Mapped[int]
    person: Mapped[str]
    during: Mapped[Range[datetime]] = mapped_column(TSTZRANGE)
```

Read the constraint as: "refuse a row if another one has the **same** room and a time that **overlaps** (`&&`)". The extension `btree_gist` lets a normal column take part.

```python
engine = create_engine(os.environ["DATABASE_URL_SYNC"])
with engine.begin() as conn:
    conn.execute(text("CREATE EXTENSION IF NOT EXISTS btree_gist"))
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)


def book(room: int, person: str, start: int, end: int) -> str:
    day = datetime(2026, 5, 4, tzinfo=UTC)
    during = Range(day.replace(hour=start), day.replace(hour=end))
    with Session(engine) as s:
        s.add(Booking(room_id=room, person=person, during=during))
        try:
            s.commit()
            return "booked"
        except IntegrityError as e:
            return e.orig.diag.constraint_name


print(book(1, "Sara", 9, 11))   # -> booked
print(book(1, "Omar", 10, 12))  # -> no_overlap
print(book(2, "Omar", 10, 12))  # -> booked
print(book(1, "Lena", 11, 12))  # -> booked
```

Lena can start at 11 because a range includes its start and excludes its end by default. Follow-ups to mention: `room_id` should be a foreign key, a cancelled booking needs a `where` on the constraint, and the API turns `no_overlap` into a `409`. Since Postgres 18, `UNIQUE (room_id, during WITHOUT OVERLAPS)` says the same rule in a shorter way.

## Recap

- One row means one thing. Say what a row is before you list its columns.
- Surrogate primary key, plus `UNIQUE` on the natural key.
- Each fact lives in one place. A price at the time of sale is a different fact, not a copy.
- Rules that must never break belong in the database: many processes write at once.
- Postgres doesn't index foreign key columns. Do it yourself.
- `timestamptz` for moments, `numeric` or integer cents for money, `bigint` or UUIDv7 for ids.
- Python enums are stored by name unless you set `values_callable`.
- `UNIQUE` allows many nulls.
- JSONB is for data whose shape varies. What you filter by should be a column.
- Soft delete and multi-tenancy touch every query, so decide on them early and enforce them in one place.
