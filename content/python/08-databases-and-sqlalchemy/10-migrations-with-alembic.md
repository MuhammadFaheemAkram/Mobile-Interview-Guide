---
title: Migrations with Alembic
summary: "How Alembic versions a Postgres schema, what autogenerate gets wrong, and how to change a large live table without stopping the service."
level: advanced
tags: [alembic, migrations, postgres, sqlalchemy, deployment]
checked: 2026-12-23
---

## Overview

Two people approve the migration that renames `phone` to `phone_number`. One line changed in the model, and Alembic wrote this file:

```python
def upgrade() -> None:
    op.add_column(
        "customers", sa.Column("phone_number", sa.Text(), nullable=True)
    )
    op.drop_column("customers", "phone")
```

The tests are green, because they start with an empty table. After the release, the new column is there, and it is empty for every customer. Alembic compared two lists of columns: one name was new and one was missing. It can't know that you meant the same data. The file was only a draft, and nobody read it as one.

Your SQLAlchemy models describe the tables you want. The database has the tables you had yesterday, with real data in them. A **migration** is a small Python file that moves the database from one state to the next.

**Alembic** is the migration tool made by the SQLAlchemy team. It does three jobs:

- keeps an ordered chain of migration files in your repository
- remembers in the database which one was applied last
- compares your models with the database and writes a draft of the next file

`Base.metadata.create_all()` can't replace it. It creates missing tables and never changes one that exists.

Interviewers first ask about the tool. Then comes the part for seniors: how do you change a table with 100 million rows while users write to it? That is about Postgres locks and release order.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** this is the same idea as a Room `Migration(1, 2)` or a Core Data model version. Two things are different. There is one shared database, not one per device. And during a deploy, old and new code use it **at the same time**.

## How it works under the hood

### A chain of revisions

Each file has an id (`revision`) and the id of its parent (`down_revision`). Together they form a linked list, from `base` (empty) to the newest file, the **head**.

The database holds one small table, `alembic_version`, with the id of the last applied revision. `alembic upgrade head` reads that id, walks the chain to the head, and runs `upgrade()` in each file on the way.

### The parts of a project

`alembic init migrations` creates:

- `alembic.ini`: settings and logging
- `migrations/env.py`: connects, points to your models, runs migrations
- `migrations/versions/`: one file per revision

You edit `env.py` once, so that `target_metadata = Base.metadata`. It must import every module with models. If one is missing, autogenerate thinks its tables should be dropped.

For an async engine, start with `alembic init -t async migrations`. Alembic itself is synchronous. That template opens an async connection and runs the migrations through `run_sync`.

### Transactions

Postgres has **transactional DDL**. DDL means schema statements such as `CREATE TABLE`. If a migration fails in the middle, Postgres rolls all of it back. MySQL can't do this.

By default, one `alembic upgrade` runs **all** pending files in one transaction. Set `transaction_per_migration=True` in `env.py` to give each file its own. Then locks are released sooner, and finished files stay applied when a later one fails.

### What autogenerate sees and misses

`alembic revision --autogenerate` compares two things: the metadata of your models, and the tables it reads from a database. The result is a draft that you must read.

| Change | Detected? |
| --- | --- |
| New or removed table, column, index | Yes |
| Foreign key, unique constraint | Yes |
| Nullable, column type | Yes |
| Server default | Only with `compare_server_default=True` |
| `CHECK` constraint on an existing table | No, unless you enable a plugin |
| Renamed column or table | No: it sees a drop and an add |
| New value in a Postgres enum | No |
| Triggers, views, data | No |

The rename is the dangerous one. The draft drops the old column **with its data**.

### Locks: why a fast statement can stop the site

Every schema change takes a lock on the table. The lock lasts until the transaction ends.

| Operation | Blocks reads | Blocks writes |
| --- | --- | --- |
| Add, drop or rename a column | Yes | Yes |
| `CREATE INDEX` | No | Yes |
| `CREATE INDEX CONCURRENTLY` | No | No |
| Add a foreign key | No | Yes, on both tables |
| `VALIDATE CONSTRAINT` | No | No |

"Yes" is not always a problem. Adding a column takes a few milliseconds, because Postgres only changes its catalogue. There are two real dangers:

1. **The work is long.** The statement scans or rewrites the whole table while it holds the lock.
2. **The wait is long.** The statement must first wait for running queries. While it waits, every new query on that table waits behind it.

```mermaid
sequenceDiagram
  participant R as Slow report
  participant M as Migration
  participant T as orders table
  participant U as User requests
  R->>T: SELECT, runs for 5 minutes
  M->>T: ALTER TABLE, must wait for the report
  U->>T: SELECT, must wait for the ALTER
  Note over U,T: Site is down, and nothing has changed yet
```

The protection is `lock_timeout`. If the migration doesn't get its lock in, say, 3 seconds, it gives up and you try again later.

### Expand and contract

During a deploy, some servers run the old code and some run the new code. Both use one database. So each schema version must work with **both** code versions. The pattern for this has two names: **expand and contract**, or parallel change.

```mermaid
flowchart TD
  A["1. Expand: add the new column, nullable"] --> B["2. Deploy: write old and new"]
  B --> C["3. Backfill old rows in batches"]
  C --> D["4. Deploy: read the new column"]
  D --> E["5. Deploy: stop writing the old column"]
  E --> F["6. Contract: drop the old column"]
```

After every step you can stop, or go back one step, and nothing breaks. If you have kept an API compatible with old app versions, you already know this way of thinking.

## Code examples

### Before the first migration

Set a **naming convention** on `Base.metadata`, as shown in the Engine, Models and Mappings topic. Without it, Postgres invents the names of constraints, and `op.drop_constraint` needs a name that you don't know.

### What a migration sends to Postgres

`op` holds the operations you use in a migration file. Here we ask Alembic to print the SQL and not run it. On the command line, `alembic upgrade head --sql` does the same.

```python
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

ctx = MigrationContext.configure(dialect_name="postgresql", opts={"as_sql": True})
op = Operations(ctx)  # in a real migration file: from alembic import op

op.add_column("users", sa.Column("plan", sa.Text(), server_default="free"))
op.alter_column("users", "name", new_column_name="full_name")
op.create_check_constraint(
    "ck_users_plan", "users", "plan <> ''", postgresql_not_valid=True
)
```

```text
ALTER TABLE users ADD COLUMN plan TEXT DEFAULT 'free';

ALTER TABLE users RENAME name TO full_name;

ALTER TABLE users ADD CONSTRAINT ck_users_plan CHECK (plan <> '') NOT VALID;
```

### Watching autogenerate get a rename wrong

The table has a column `name`. In the new model it is called `full_name`, and there is a new check constraint:

```python
import os

import sqlalchemy as sa
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext

engine = sa.create_engine(os.environ["DATABASE_URL_SYNC"])
old, new = sa.MetaData(), sa.MetaData()
sa.Table("people", old, sa.Column("name", sa.Text))
sa.Table(
    "people", new,
    sa.Column("full_name", sa.Text),
    sa.CheckConstraint("full_name <> ''", name="ck_people_name"),
)

with engine.begin() as conn:
    old.create_all(conn)
    for change in compare_metadata(MigrationContext.configure(conn), new):
        print(change[0], change[-1])
    old.drop_all(conn)
```

```text
add_column people.full_name
remove_column people.name
```

The rename became add plus remove, and the check constraint isn't mentioned at all. You fix the draft by hand with `op.alter_column(..., new_column_name=...)` and `op.create_check_constraint(...)`.

### Measuring the locks yourself

You don't have to trust a table from a guide. This runs each operation, asks Postgres which lock it holds and whether the table file was rewritten, then rolls back:

```python
import os

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

engine = sa.create_engine(os.environ["DATABASE_URL_SYNC"])
FILE = sa.text("SELECT pg_relation_filenode('orders')")
LOCKS = sa.text(
    "SELECT mode FROM pg_locks WHERE relation = 'orders'::regclass"
    " AND mode IN ('AccessExclusiveLock', 'ShareLock') ORDER BY mode LIMIT 1"
)


def show(label, step):
    with engine.connect() as conn:
        conn.execute(sa.text("CREATE TABLE orders (id int, code varchar(20))"))
        conn.commit()
        before = conn.scalar(FILE)
        step(Operations(MigrationContext.configure(conn)))  # not committed
        rewritten = conn.scalar(FILE) != before
        print(f"{label:<22}{conn.scalar(LOCKS):<21}rewrite={rewritten}")
        conn.rollback()
        conn.execute(sa.text("DROP TABLE orders"))
        conn.commit()


def add(default):
    column = sa.Column("x", sa.Uuid(), server_default=sa.text(default))
    return lambda op: op.add_column("orders", column)


FIXED = "'00000000-0000-0000-0000-000000000000'"
show("add, constant default", add(FIXED))
show("add, random default", add("gen_random_uuid()"))
show("int to bigint", lambda op: op.alter_column("orders", "id", type_=sa.BigInteger()))
show("varchar to text", lambda op: op.alter_column("orders", "code", type_=sa.Text()))
show("create index", lambda op: op.create_index("ix_code", "orders", ["code"]))
```

```text
add, constant default AccessExclusiveLock  rewrite=False
add, random default   AccessExclusiveLock  rewrite=True
int to bigint         AccessExclusiveLock  rewrite=True
varchar to text       AccessExclusiveLock  rewrite=False
create index          ShareLock            rewrite=False
```

`AccessExclusiveLock` blocks everything, reads too. With `rewrite=True` it blocks until the whole table is copied. A constant default is cheap because Postgres stores it once, in the catalogue.

### An index on a busy table

`CREATE INDEX CONCURRENTLY` can't run inside a transaction, so the migration has to step out of it:

```python
from alembic import op

revision = "b3e3449ae1fa"
down_revision = "efc5fa06413e"


def upgrade() -> None:
    with op.get_context().autocommit_block():
        op.execute("SET lock_timeout = 0")  # this build must be able to wait
        op.create_index(
            "ix_orders_customer_id",
            "orders",
            ["customer_id"],
            postgresql_concurrently=True,
        )
        op.execute("SET lock_timeout = '3s'")


def downgrade() -> None:
    with op.get_context().autocommit_block():
        op.drop_index("ix_orders_customer_id", "orders", postgresql_concurrently=True)
```

`autocommit_block()` first commits everything before it. So keep one concurrent index per file, with nothing else in it.

Why change `lock_timeout`? A concurrent build waits for older transactions to finish, and this wait counts as a lock wait. With the usual 3 seconds, one slow transaction stops the build and leaves an invalid index.

### Making a column required, step by step

We add `currency` to a table that has data. First, expand and backfill. The backfill uses a small **table object**, not the app's `Order` model:

```python
import os

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

engine = sa.create_engine(os.environ["DATABASE_URL_SYNC"])
orders = sa.table("orders", sa.column("id", sa.Integer), sa.column("currency"))

with engine.begin() as conn:
    conn.execute(sa.text("DROP TABLE IF EXISTS orders"))
    conn.execute(sa.text("CREATE TABLE orders (id int PRIMARY KEY)"))
    conn.execute(sa.text("INSERT INTO orders SELECT generate_series(1, 2500)"))
    op = Operations(MigrationContext.configure(conn))
    op.add_column("orders", sa.Column("currency", sa.Text()))  # nullable: instant


def backfill(batch: int = 1000) -> int:
    batches, last_id = 0, 0
    while True:
        with engine.begin() as conn:  # one short transaction per batch
            ids = conn.scalars(
                sa.select(orders.c.id).where(orders.c.id > last_id)
                .order_by(orders.c.id).limit(batch)
            ).all()
            if not ids:
                return batches
            conn.execute(
                orders.update()
                .where(orders.c.id.in_(ids), orders.c.currency.is_(None))
                .values(currency="EUR")
            )
        batches, last_id = batches + 1, ids[-1]


print(backfill())  # -> 3
```

Each short transaction locks only 1,000 rows for a moment. The `IS NULL` filter makes the job safe to restart.

A plain `SET NOT NULL` would now scan the whole table under the strongest lock. We avoid that with a `CHECK` constraint in two steps:

```python
def step(change):
    with engine.begin() as conn:  # each step is its own migration file
        change(Operations(MigrationContext.configure(conn)))


# 1. New rows are checked from now on. Old rows are not read: instant.
step(lambda op: op.create_check_constraint(
    "ck_currency", "orders", "currency IS NOT NULL", postgresql_not_valid=True))
# 2. Old rows are scanned, but reads and writes continue.
step(lambda op: op.execute("ALTER TABLE orders VALIDATE CONSTRAINT ck_currency"))
# 3. Postgres trusts the valid check and skips its own scan: instant.
step(lambda op: op.alter_column("orders", "currency", nullable=False))
step(lambda op: op.drop_constraint("ck_currency", "orders"))

column = sa.inspect(engine).get_columns("orders")[1]
print(column["name"], column["nullable"])  # -> currency False
```

Since Postgres 18, `NOT NULL` itself can be added as `NOT VALID` and validated later.

### Safer settings in env.py

```python
from alembic import context
from sqlalchemy import create_engine, pool, text

from app.config import settings
from app.models import Base


def run_migrations_online() -> None:
    engine = create_engine(settings.migration_url, poolclass=pool.NullPool)
    with engine.connect() as connection:
        connection.execute(text("SET lock_timeout = '3s'"))
        connection.commit()  # needed, see the trap below
        context.configure(
            connection=connection,
            target_metadata=Base.metadata,
            transaction_per_migration=True,
            compare_server_default=True,
        )
        with context.begin_transaction():
            context.run_migrations()
```

`migration_url` should be the **direct** address of the database. Through a pooler in transaction mode, a session setting like `lock_timeout` isn't reliable.

## Pitfalls and interview traps

> [!TRAP]
> **Importing app models in a migration.** `from app.models import User` gives today's model. In six months it has columns that don't exist at that point of the chain, and a new developer's `upgrade head` fails. Declare a small `sa.table(...)` in the file.

> [!TRAP]
> **`if_not_exists=True` on a concurrent index.** When a concurrent build fails, it leaves an index marked `INVALID`. It costs writes and queries never use it. With `if_not_exists`, the next run sees the name, does nothing, and reports success. Drop the invalid index first, then build again.

> [!TRAP]
> **A query in `env.py` without `commit()`.** `connection.execute(...)` starts a transaction. Alembic sees that a transaction is already open and leaves the commit to you. The log says "Running upgrade", the command exits with 0, and nothing is saved.

> [!TRAP]
> **Dropping a column in the release that stops using it.** SQLAlchemy names every mapped column in each `SELECT`. Servers with the old code still ask for the column, and every query that loads the model fails until the rollout ends.

## Interview questions

### Q1. What is Alembic, and why don't you use create_all in production?

Alembic is the migration tool for SQLAlchemy. Each schema change is a Python file with an `upgrade` and a `downgrade` function. The files are in Git, they are reviewed, and every environment gets the same steps in the same order.

`create_all` only creates tables that don't exist. If I add a column to a model, it does nothing for the existing table, and my first query fails.

It also has no history. With Alembic I can ask any database which revision it is on.

I do use `create_all` in a prototype. In tests I prefer to run the real migrations.

### Q2. How does Alembic know which migrations to run?

Every file has its own revision id and the id of its parent in `down_revision`. That makes a chain. The database has a table called `alembic_version` with the current revision.

On `upgrade head`, Alembic reads that row, finds the path from there to the newest file, and runs each `upgrade()` in order. It updates the row after each file.

Alembic doesn't check that the tables really match. If someone changed the schema by hand, it won't notice. `alembic check` finds such drift: it compares the models with the database and fails if they differ.

For an old database without Alembic, I write a first migration that matches it, and use `alembic stamp head` to record it as applied without running it.

### Q3. How far do you trust autogenerate?

As a first draft. It is good at new tables, columns, indexes, foreign keys and type changes.

It can't know my intention, so a rename becomes a drop and an add. It misses new values in a Postgres enum, and by default check constraints on existing tables.

It also doesn't know what is safe. It writes a plain `create_index`, and on a large table that blocks all writes until the index is ready.

So I read each file and ask three questions. Does it keep the data? What does it lock, and for how long? Does the running version of the code still work after it?

### Q4. What does this print, and is it a problem?

```python
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

ctx = MigrationContext.configure(dialect_name="postgresql", opts={"as_sql": True})
op = Operations(ctx)
column = sa.Column("status", sa.Text(), default="new", nullable=False)
op.add_column("orders", column)
```

```text
ALTER TABLE orders ADD COLUMN status TEXT NOT NULL;
```

The default is missing in the SQL. `default=` is a Python-side default: SQLAlchemy fills it when the ORM inserts a row. The database never hears about it.

This works on an empty table on my laptop. In production the existing rows would all get `NULL`, and Postgres refuses the change.

I need `server_default="new"`. It covers the old rows. It also protects the deploy: servers with the old code insert rows without this column, and the database fills it.

### Q5. How do you rename a column on a live system?

The statement itself is trivial. `op.alter_column` with `new_column_name` takes milliseconds. The problem is the code: the moment it runs, all servers with the old code use a name that no longer exists.

For an internal tool, a minute of downtime may be the honest and cheap answer.

Otherwise I use expand and contract. Add the new column, write both, backfill, switch reads, stop writing the old one, drop it. That is several releases for a nicer name.

Often the best answer is not to rename in the database at all. In SQLAlchemy the attribute can have a different name from the column: `full_name: Mapped[str] = mapped_column("name")`. The code gets the good name, and there is no migration and no risk.

### Q6. Two developers each added a migration, and the deploy fails with "Multiple head revisions". What happened?

Both branches started from the same parent revision. After both were merged, that parent has two children, so the chain has two heads. `alembic upgrade head` doesn't know which one you mean and stops.

There are two fixes. `alembic merge heads` creates an empty revision with both as parents. It is safe even if one of them was already applied somewhere. Or I change `down_revision` in the newer file, so it comes after the first. The history stays linear, but I only do that if nobody has applied that file yet.

To catch it early, CI runs `alembic heads` and fails if there is more than one line. A merge queue helps, because each branch is then tested on top of the latest main.

### Q7. You need an index on a table with 200 million rows. How do you add it?

A normal `CREATE INDEX` blocks writes for the whole build, which could be many minutes. So I build it with `CREATE INDEX CONCURRENTLY`. In Alembic that is `postgresql_concurrently=True` inside an `autocommit_block()`, because it can't run in a transaction.

It has costs. It reads the table twice and takes longer. It waits for old transactions to finish, so one forgotten open transaction can block it for hours. And if it fails, it leaves an invalid index that I must drop.

I would check the disk space first and choose a quiet time. The file holds only this index, and it switches `lock_timeout` off for the build.

For an index this big I may run it by hand outside the deploy, so the pipeline isn't stuck. The migration then uses `if_not_exists`, after I have checked that the index is valid.

### Q8. How do you make a column NOT NULL on a big table without downtime?

First the application must write a value in every new row. Then I backfill the old rows in small batches.

Now the constraint. A direct `SET NOT NULL` scans the table with a lock that blocks reads and writes. So I split it:

1. Add `CHECK (col IS NOT NULL) NOT VALID`. Instant, and new rows are checked from now on.
2. `VALIDATE CONSTRAINT`. It scans the table, but reads and writes continue.
3. `SET NOT NULL`. Postgres sees the valid check and skips the scan.
4. Drop the check.

Steps 1 and 2 must be in separate transactions. If not, the strong lock from step 1 is held during the long scan of step 2.

Foreign keys work the same way. For a unique constraint, I build a unique index concurrently and then attach it with `ADD CONSTRAINT ... UNIQUE USING INDEX`.

### Q9. An ALTER TABLE that needs 5 milliseconds took the site down for 4 minutes. Explain.

It was waiting, not working. `ALTER TABLE` needs a lock that conflicts with everything, even a `SELECT`. Some long query or an idle open transaction was using the table, so the `ALTER` went into the lock queue.

New queries that conflict with the waiting `ALTER` line up behind it. So every request that reads the table stops, the connection pool fills up, and the whole API is down.

The first aid is to cancel the migration. The queue clears at once.

The fix is `lock_timeout` for migrations, for example 3 seconds, and a retry. Then the worst case is a short pause. I also set `idle_in_transaction_session_timeout`, so a forgotten transaction can't live for hours, and I check for long queries before I migrate.

> [!SENIOR]
> Explaining the lock **queue** is what separates this answer. Many candidates say "ALTER locks the table", but they can't explain why a 5 ms statement hurts for 4 minutes.

### Q10. Where do you run migrations in a deployment with several servers?

As one separate step, before the new code starts: a release job in the pipeline, or one command on one server. If it fails, the deploy stops and the old version keeps running.

I don't run them when the app starts. Several instances start together and race to run the same file. A slow migration makes the health check fail, and the platform kills the process in the middle.

Because migrations run before the new code, the old code must work with the new schema. So this step only holds additive changes. Drops go in a later release.

Some teams add an advisory lock in `env.py` for safety. A detail there: a session that **waits** for that lock can deadlock with `CREATE INDEX CONCURRENTLY`. Use `pg_try_advisory_lock` in a loop, or let the pipeline allow only one deploy at a time.

### Q11. How do you backfill a new column in a table with 50 million rows?

Not with one `UPDATE`. It would lock all those rows until it commits, make replicas fall behind, and leave 50 million dead row versions. If it fails at 95%, everything rolls back.

I walk through the primary key in batches of 1,000 to 10,000 rows, and commit after each one. The job filters on `IS NULL`, so it can restart. I pause between batches, and slow down if replication lag grows.

For this size it is a separate script or background job, not a migration. It may run for hours, and a deploy shouldn't wait.

The order matters. First deploy the code that writes the new column, then backfill. In the other order, rows created in between stay empty.

At the end I count the remaining `NULL` rows. Only then do I add the constraint.

### Q12. Do you write downgrades, and do you use them in production?

I write them when they are simple, and I use them mostly on my machine and in tests, to go back and change a migration.

In production I normally roll **forward**. A downgrade that drops a column also drops all data users wrote since the release.

What I roll back is the code. If every migration is compatible with the previous version, I can deploy the old version and leave the schema as it is. An extra nullable column hurts nobody.

For a dangerous step I prepare something else, such as a tested point-in-time recovery. A downgrade that can't work should raise an error. An empty `pass` would pretend that it worked.

### Q13. How do you remove a column safely when the code uses SQLAlchemy?

In two releases at least, and the ORM adds a detail. SQLAlchemy lists every mapped column in its `SELECT`, even if my code never reads that attribute. So an unused attribute on the model still needs the column.

Release one removes the attribute from the model. If the column is `NOT NULL` without a server default, I must drop the `NOT NULL` first, or each insert from the new code fails.

Release two drops the column, when no server runs the old code and I'm sure I won't roll back to it.

Between the two, autogenerate wants to drop the column on every run, and `alembic check` fails in CI. I can exclude it for that time with an `include_object` function in `env.py`, with a comment and a ticket.

I also look for other readers, such as reports. The ORM knows only our own code.

### Q14. How would you make migrations safe in a team of ten, with several releases per day?

I would put the rules into tools, so that nobody has to remember them.

In CI: apply all migrations to an empty Postgres of the same major version, run `alembic check` so models and migrations agree, and fail on more than one head. A linter such as Squawk reads the SQL from `alembic upgrade --sql` and flags risky statements.

In the runner: `lock_timeout`, one transaction per file, and a retry.

In the process: schema changes in their own small pull request, deployed before the code that needs them. For large tables, a test run on a recent copy of production, because ten test rows say nothing about duration.

And one owner per large change. Expand and contract plans often stop half way, and old columns stay for years. So the contract step gets a ticket on day one.

## Problem solving

### Problem 1: Review this migration

A colleague asks you to approve this file. `payments` has 80 million rows, and the service can't stop. Find the problems and write a plan.

```python
from alembic import op
import sqlalchemy as sa
from sqlalchemy.orm import Session

from app.models import Payment


def upgrade() -> None:
    op.add_column("payments", sa.Column("country", sa.String(2), nullable=False))
    session = Session(bind=op.get_bind())
    for payment in session.scalars(sa.select(Payment)).all():
        payment.country = payment.card_country or "DE"
    session.flush()
    op.create_index("ix_payments_country", "payments", ["country"])
    op.drop_column("payments", "card_country")
```

#### Solution

The problems, the most serious first:

1. `nullable=False` without a server default fails at once, because the table has rows.
2. `.all()` loads 80 million objects into memory and updates them one by one.
3. The strong lock from `add_column` would be held until the transaction ends. No request could read the table during the backfill.
4. `card_country` is dropped while old servers still use it. The original data is lost too, so a wrong `"DE"` can't be corrected.
5. The index blocks writes.
6. It imports `Payment`, which will change later.

Also ask about `"DE"`: is an invented country right for a payment, or should unknown stay `NULL`?

The plan:

| Step | Kind | What |
| --- | --- | --- |
| 1 | Migration | Add `country`, nullable |
| 2 | Release | Code writes both columns |
| 3 | Script | Backfill in batches, then count the `NULL` rows |
| 4 | Migration | Index, concurrently, alone in its file |
| 5 | Migrations | `CHECK` not valid, validate, `SET NOT NULL` |
| 6 | Release | Code reads only `country` |
| 7 | Migration | Drop `card_country`, a week or more later |

### Problem 2: The integer primary key is running out

`events.id` is a normal `integer`, and its largest value is 1.7 billion. The type ends at 2,147,483,647. The table grows by 4 million rows per day. How much time do you have, and what do you do?

#### Solution

```python
left = (2_147_483_647 - 1_700_000_000) // 4_000_000
print(left, "days")  # -> 111 days
```

So there is time for a careful change, but it should start now. When the limit is reached, every insert fails.

A direct change to `bigint` rewrites the table and blocks reads and writes for all that time, maybe hours. Do this instead:

1. Add `id_new bigint`, nullable.
2. Copy `id` to `id_new` for new rows with a **trigger**. A trigger is better than ORM code here, because it also covers scripts and other services.
3. Backfill the old rows in batches.
4. Build a unique index on `id_new` concurrently, and make the column `NOT NULL` with the check method.
5. In one short transaction with `lock_timeout`: rename both columns, move the primary key to the new index, and connect the sequence. Change the sequence's own type to `bigint` too.
6. Drop the old column later.

Tables with a foreign key to `events.id` have the same limit. Change those columns **first**.

For new tables, use `BigInteger` or a UUID from the first day.

## Recap

- A migration is a versioned step. The order comes from `down_revision`, the state from `alembic_version`.
- Autogenerate writes a draft. It sees a rename as drop plus add, and misses check constraints and enum values.
- Ask of each change: which lock, for how long, and does the old code still work?
- A waiting `ALTER TABLE` blocks everyone behind it. Always set `lock_timeout`.
- Build indexes with `CONCURRENTLY` in an `autocommit_block()`, one per file, and check for invalid ones.
- For `NOT NULL` and foreign keys: `NOT VALID` first, `VALIDATE` later.
- Expand, backfill in batches, switch, contract. Drops go in a later release.
- Run migrations once per deploy, before the new code. Roll back code, not data.
