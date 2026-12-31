---
title: Async SQLAlchemy and Connection Pools
summary: "How the async engine works on top of sync SQLAlchemy, how to use sessions safely with tasks, and how to size connection pools so they don't run out."
level: senior
tags: [sqlalchemy, asyncio, postgres, connection-pool, pgbouncer]
checked: 2026-12-23
---

## Overview

At noon the mail provider becomes slow, and ten minutes later the profile page is down. The profile page sends no mail.

```python
async with SessionLocal() as session:
    order = await session.get_one(Order, order_id)
    await mailer.send_receipt(order)  # needs a minute today
```

```text
GET /profile 500 after 30.0 s
TimeoutError: QueuePool limit of size 5 overflow 10 reached,
connection timed out, timeout 30.00
```

Each order keeps its database connection while it waits for the mail. With 15 orders waiting, this process has no connection left for anybody else. Postgres itself has almost nothing to do. The connections are busy with waiting.

This topic has two parts that belong together.

**Async SQLAlchemy** lets you write `await session.execute(...)`. While Postgres works on the query, the event loop can serve other requests.

A **connection pool** is a small set of open database connections that requests borrow and give back. Opening a connection is slow, and Postgres allows only a limited number, so we keep them and share them.

Async makes it easy to start 1,000 requests at once, while the database may accept only 100 connections. The pool is where these two numbers meet. "All requests hang for 30 seconds and then fail" is a common incident, and a common interview question.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** on a phone, one app talks to one SQLite file, and you rarely think about connections. On a server, many requests in several processes share one database over the network. A pool works like the connection reuse in `URLSession` or OkHttp, but with a hard limit that you must plan.

## How it works under the hood

### One engine, one pool, many sessions

| Object | How many | What it is |
| --- | --- | --- |
| Engine | One per process | Owns the pool, knows the dialect |
| Pool | One per engine | Keeps connections open |
| Session | One per request or task | Your working area, borrows a connection |
| Connection | A few | A real link to a Postgres process |

A session doesn't take a connection when you create it. It takes one at the **first query**, and gives it back at `commit()`, `rollback()` or `close()`. The time between these two points decides how many connections you need.

### The greenlet bridge

SQLAlchemy was written as synchronous code. The async version is not a rewrite. It runs the same sync code inside a **greenlet**: a small piece of execution that can be paused in the middle of a normal function.

When the driver needs the network, the greenlet pauses, and the outer `async` function does the real `await`. When the answer is there, the sync code continues as if nothing happened.

```mermaid
sequenceDiagram
  participant App as Your coroutine
  participant GL as Greenlet with sync ORM code
  participant PG as Postgres
  App->>GL: await session.execute
  GL->>GL: compile the SQL
  GL-->>App: pause, please await the driver
  App->>PG: send the query
  Note over App: the event loop runs other tasks
  PG-->>App: rows
  App->>GL: continue with the rows
  GL-->>App: result with objects
```

This explains the famous error `MissingGreenlet`. If you read `order.items` and it is not loaded, the ORM wants to run a query. But a plain attribute access is not inside the bridge, so there is nobody to do the `await`.

### What the pool does

```mermaid
flowchart TD
  A["Session needs a connection"] --> B{"Idle one in the pool?"}
  B -->|yes| C["Borrow it"]
  B -->|no| D{"Below size plus overflow?"}
  D -->|yes| E["Open a new one"]
  D -->|no| F["Wait up to pool_timeout"]
  F -->|one is returned| C
  F -->|time is over| G["TimeoutError"]
```

The settings of `create_engine` and `create_async_engine`:

| Setting | Default | Meaning |
| --- | --- | --- |
| `pool_size` | 5 | Connections kept open |
| `max_overflow` | 10 | Extra ones, closed after use |
| `pool_timeout` | 30 s | How long to wait for a free one |
| `pool_pre_ping` | `False` | Test a connection before use |
| `pool_recycle` | -1 (off) | Replace a connection older than this |

The real maximum per process is therefore 15. The pool starts empty and opens connections when they are needed. When one comes back, the pool rolls back any open transaction, so the next user gets a clean state.

Lower `pool_timeout` to a few seconds. A mobile client gives up long before 30 seconds, and failing early with a `503` lets the service recover.

### Why connections are limited

Each Postgres connection is a separate **process** on the database server, with its own memory. The default `max_connections` is 100, and 3 of them are reserved for administrators.

More connections do not mean more speed. A server with 4 cores can work on about 4 queries at the same moment. With 200 active queries it spends its time switching between them. A short queue in the pool is healthier than a crowd in the database.

### The sizing maths

Two calculations. First, the **limit** that you must not pass:

```text
instances x workers x (pool_size + max_overflow)  <  max_connections - reserve
```

Four servers with 2 workers each and the default pool can open 4 x 2 x 15 = **120** connections. That is already over 100. During a rolling deploy, old and new versions run together, so it can be almost double.

Second, how many you **need**. Multiply requests per second by the time each one holds a connection:

```text
200 requests/s x 0.02 s  =  4 connections busy on average
200 requests/s x 0.5 s   =  100 connections busy on average
```

The load is the same in both lines. Only the holding time changed. So the best way to fix a pool problem is usually to hold connections for less time, not to add more.

### Poolers: PgBouncer and serverless Postgres

When you have many processes, each with its own pool, you put a **pooler** such as PgBouncer in between. Thousands of clients connect to it, and it uses a small number of real connections. Many serverless Postgres providers offer one under a second hostname.

It normally runs in **transaction mode**: you get a real connection for one transaction only. The next transaction may use a different one. Everything that lives longer than a transaction stops working:

- `SET` for the session (use `SET LOCAL`), temporary tables, `LISTEN`
- Session-level advisory locks (use the transaction version)
- SQL-level `PREPARE`

So migrations use the direct address, not the pooled one.

**Prepared statements** are the classic problem here. A driver can prepare a statement once under a name and then reuse it on that connection. asyncpg does this by default. Behind an old pooler, the next transaction reaches another connection, where the name is unknown or belongs to a different query. PgBouncer 1.21 and later can track these names for you (`max_prepared_statements`), so check the version first.

## Code examples

### Setup

```python
import asyncio
import os

from sqlalchemy import ForeignKey, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import (
    DeclarativeBase, Mapped, mapped_column, relationship, selectinload,
)

URL = os.environ["DATABASE_URL"]  # postgresql+asyncpg://user:pass@host/db

engine = create_async_engine(URL, pool_size=5, max_overflow=5, pool_timeout=5)
SessionLocal = async_sessionmaker(engine, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


class Order(Base):
    __tablename__ = "orders"
    id: Mapped[int] = mapped_column(primary_key=True)
    customer: Mapped[str]
    items: Mapped[list["Item"]] = relationship()


class Item(Base):
    __tablename__ = "items"
    id: Mapped[int] = mapped_column(primary_key=True)
    order_id: Mapped[int] = mapped_column(ForeignKey("orders.id"))
    name: Mapped[str]
```

By default, `commit()` marks all objects as old, and the next attribute access reloads them. In async code that reload fails with `MissingGreenlet`. That is why `expire_on_commit=False` is standard here.

```python
async def main():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)

    async with SessionLocal() as session:
        order = Order(customer="Ada", items=[Item(name="tea"), Item(name="mug")])
        session.add(order)        # no await: nothing is sent yet
        await session.commit()    # INSERTs are sent here
        print(order.id)

        stmt = select(Order).options(selectinload(Order.items))
        for o in await session.scalars(stmt):
            print(o.customer, [i.name for i in o.items])


asyncio.run(main())
```

```text
1
Ada ['tea', 'mug']
```

`run_sync` runs a sync function inside the bridge. You use it for code that only has a sync version, such as `create_all`.

Which calls need `await`? Those that can talk to the database: `execute`, `scalars`, `get`, `flush`, `commit`, `refresh`, `delete`. `add` only changes memory, so it is a normal call.

### A session per request in FastAPI

```python
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated

from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import (
    AsyncSession, async_sessionmaker, create_async_engine,
)

engine = create_async_engine(os.environ["DATABASE_URL"], pool_pre_ping=True)
SessionLocal = async_sessionmaker(engine, expire_on_commit=False)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    yield
    await engine.dispose()  # close all connections at shutdown


async def get_session() -> AsyncIterator[AsyncSession]:
    async with SessionLocal() as session:
        yield session  # closed after the request, rolls back if not committed


Db = Annotated[AsyncSession, Depends(get_session)]
app = FastAPI(lifespan=lifespan)


@app.get("/health/db")
async def health(session: Db):
    return {"ok": await session.scalar(text("SELECT 1")) == 1}


with TestClient(app) as client:
    print(client.get("/health/db").json())  # -> {'ok': True}
```

The engine is created once. A new engine per request would mean a new pool per request, and no reuse at all.

### One session per task

A session is one conversation on one connection. It can't do two things at the same time. Here three queries of 0.2 seconds share one session, and then each gets its own:

```python
import asyncio
import os
import time

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

engine = create_async_engine(os.environ["DATABASE_URL"])
SessionLocal = async_sessionmaker(engine)
slow = select(func.pg_sleep(0.2))


async def own_session():
    async with SessionLocal() as session:
        await session.execute(slow)


async def main():
    async with SessionLocal() as shared:
        await shared.scalar(select(1))
        start = time.perf_counter()
        await asyncio.gather(*(shared.execute(slow) for _ in range(3)))
        print(f"shared: {time.perf_counter() - start:.1f} s")

    start = time.perf_counter()
    await asyncio.gather(*(own_session() for _ in range(3)))
    print(f"own:    {time.perf_counter() - start:.1f} s")
    await engine.dispose()


asyncio.run(main())
```

```text
shared: 0.6 s
own:    0.2 s
```

The shared version was lucky: the queries only ran one after another. Remove the first `SELECT 1`, or let one task commit, and it fails with errors like "another operation is in progress". Never share a session between tasks.

The second version uses three connections for one request. Do it only when the queries are slow, and limit it with a semaphore: twenty parallel queries for one dashboard can empty the whole pool.

### Watching the pool run out

This pool allows two connections. Six tasks want one:

```python
import asyncio
import os
import time

from sqlalchemy import func, select
from sqlalchemy.exc import TimeoutError as PoolTimeout
from sqlalchemy.ext.asyncio import create_async_engine


async def work(engine, seconds):
    async with engine.connect() as conn:
        await conn.execute(select(func.pg_sleep(seconds)))


async def main():
    engine = create_async_engine(
        os.environ["DATABASE_URL"], pool_size=2, max_overflow=0, pool_timeout=0.3
    )
    start = time.perf_counter()
    await asyncio.gather(*(work(engine, 0.1) for _ in range(6)))
    print(f"6 short jobs: {time.perf_counter() - start:.1f} s")

    jobs = [work(engine, 0.6) for _ in range(3)]
    results = await asyncio.gather(*jobs, return_exceptions=True)
    print([type(r) is PoolTimeout for r in results])
    print("busy now:", engine.pool.checkedout())
    await engine.dispose()


asyncio.run(main())
```

```text
6 short jobs: 0.3 s
[False, False, True]
busy now: 0
```

Short jobs wait a moment, and all succeed. With long jobs the third one gives up. The message in your logs is `QueuePool limit of size 2 overflow 0 reached, connection timed out`.

### Don't hold a connection while you wait for something else

This is the most common cause of a real incident. The code reads a row, then calls a slow service, all inside one session:

```python
import asyncio
import os
import time

from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

engine = create_async_engine(
    os.environ["DATABASE_URL"], pool_size=2, max_overflow=0
)
SessionLocal = async_sessionmaker(engine, expire_on_commit=False)


async def slow_service():
    await asyncio.sleep(0.2)  # stands in for a payment or AI call


async def holds():
    async with SessionLocal() as session:
        await session.scalar(select(1))
        await slow_service()  # the connection is borrowed, doing nothing


async def releases():
    async with SessionLocal() as session:
        await session.scalar(select(1))
        await session.commit()  # gives the connection back
        await slow_service()


async def main():
    for handler in (holds, releases):
        start = time.perf_counter()
        await asyncio.gather(*(handler() for _ in range(6)))
        print(handler.__name__, f"{time.perf_counter() - start:.1f} s")
    await engine.dispose()


asyncio.run(main())
```

```text
holds 0.6 s
releases 0.2 s
```

One line changed, and the same pool serves three times more requests. In Postgres the bad version shows up as `idle in transaction`. So what costs a connection is an open **transaction**, not an open session.

### Dead connections and pre-ping

A connection in the pool can die while nobody looks: the database restarts, a firewall closes idle links, or a serverless database goes to sleep. We can simulate it by killing the connection from another one:

```python
import asyncio
import os

from sqlalchemy import func, select
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import create_async_engine

URL = os.environ["DATABASE_URL"]


async def survives(pre_ping: bool) -> bool:
    engine = create_async_engine(URL, pool_pre_ping=pre_ping)
    admin = create_async_engine(URL)
    async with engine.connect() as conn:
        pid = await conn.scalar(select(func.pg_backend_pid()))
    async with admin.connect() as conn:
        await conn.execute(select(func.pg_terminate_backend(pid)))
    await asyncio.sleep(0.1)
    try:
        async with engine.connect() as conn:
            await conn.execute(select(1))
        return True
    except DBAPIError:
        return False
    finally:
        await engine.dispose()
        await admin.dispose()


print(asyncio.run(survives(False)))  # -> False
print(asyncio.run(survives(True)))   # -> True
```

`pool_pre_ping=True` costs one small round trip each time a connection is borrowed. For most services that is worth it. It can't help if the connection dies in the middle of a transaction.

### Settings for production

```python
engine = create_async_engine(
    settings.database_url,
    pool_size=5,
    max_overflow=5,
    pool_timeout=5,       # fail fast
    pool_pre_ping=True,
    pool_recycle=1800,    # replace connections after 30 minutes
    connect_args={
        "server_settings": {
            "application_name": "orders-api",  # visible in pg_stat_activity
            "statement_timeout": "10000",      # milliseconds
        }
    },
)
```

A pooler may refuse unknown start-up settings such as `statement_timeout`. Then set it on the database role instead.

For an old PgBouncer in transaction mode, turn off both statement caches. One belongs to asyncpg and one to SQLAlchemy:

```python
engine = create_async_engine(
    settings.pooled_database_url,
    poolclass=NullPool,  # PgBouncer is the pool
    connect_args={
        "statement_cache_size": 0,
        "prepared_statement_cache_size": 0,
    },
)
```

`NullPool` opens a connection for each use and closes it after. It fits short-lived serverless functions. For a long-running server near a modern pooler, a small normal pool is faster, because it skips the connection handshake.

## Pitfalls and interview traps

> [!TRAP]
> **`asyncio.gather` with one session.** It either gives no speed-up or fails with a confusing error. One task, one session.

> [!TRAP]
> **Raising `pool_size` as the first fix.** If connections are held too long, a bigger pool moves the problem to Postgres. There, "too many clients already" hits **every** service that uses the database.

> [!TRAP]
> **Forgetting to multiply.** `pool_size=20` is per **process**. With 4 workers on 5 servers, that is 400 connections before overflow.

> [!TRAP]
> **`sslmode=require` with asyncpg.** That name is for psycopg. In a SQLAlchemy URL for asyncpg it raises a `TypeError`. Write `?ssl=require`.

> [!TRAP]
> **One engine, two event loops.** Connections belong to the loop that opened them. A test suite that starts a new loop per test gets "attached to a different loop". Create the engine per loop, or use `NullPool` in tests.

> [!WARNING]
> Since SQLAlchemy 2.1, `greenlet` is not installed by default. Install `sqlalchemy[asyncio]`, or the async calls fail with an import error.

## Interview questions

### Q1. What is a connection pool, and why do we need one?

It is a set of open database connections that the application reuses. A request borrows one, runs its queries, and gives it back.

There are two reasons. Speed: a new connection needs a network handshake, usually TLS, a password check and a new process in Postgres. That can take longer than the query itself.

And protection: Postgres has a hard limit on connections, and it gets slower when too many are active. The pool puts a limit on each process, and extra requests wait for a moment instead of overloading the database.

In SQLAlchemy the pool is part of the engine, so I create one engine per process and keep it for its whole life.

### Q2. How can SQLAlchemy be async if most of its code is synchronous?

It uses greenlets. The async methods start the normal sync code in a greenlet, which is a function that can be paused in the middle. When the driver needs the network, the greenlet hands an awaitable to the outer coroutine. That one does the real `await`, and later the greenlet continues with the result.

The advantage is one code base for both worlds. The cost is a little overhead per call, and it is small compared to a database round trip.

It also explains `MissingGreenlet`: database access outside the bridge, usually a lazy load on an attribute, has nobody to await for it.

### Q3. Why can't two tasks share one AsyncSession?

Three reasons. A session uses one connection, and a Postgres connection runs one query at a time. So sharing gives no real parallelism.

Second, a session is one transaction. If one task fails and rolls back, it takes the changes of the other task with it. If one commits, it saves half-finished work of the other.

Third, the session's internal state is not protected. SQLAlchemy may raise an error, but it can also appear to work in a simple test and fail under load.

When I really want parallel queries, each task opens its own session. I accept that they are separate transactions and that one request now uses several connections.

### Q4. What is wrong with this code?

```python
@app.post("/orders/{order_id}/pay")
async def pay(order_id: int, session: Db):
    order = await session.get(Order, order_id)
    result = await payment_client.charge(order.total)  # up to 10 s
    order.status = "paid" if result.ok else "failed"
    await session.commit()
```

The connection is taken by the first query and held during the payment call. If the payment service gets slow, a few requests are enough to use the whole pool. Then endpoints that have nothing to do with payments fail too.

It is also unsafe for the money. If the process stops after the charge and before the commit, the customer paid and the database doesn't know.

I would split it: set the status to `pending` and commit, which returns the connection. Then charge with an idempotency key and a timeout. Then save the result in a new short transaction. A background job checks orders that stay pending too long.

### Q5. What does pool_pre_ping do, and when is pool_recycle better?

`pool_pre_ping` tests a connection each time it is borrowed. If it is dead, SQLAlchemy replaces it, and the request never notices. It costs one small round trip.

`pool_recycle` replaces connections older than a given age when they are borrowed. It costs nothing per request. It helps when I know that something in the middle closes connections after a fixed time, so I set it lower than that.

They work together. Recycle avoids the known case, and pre-ping catches surprises like a failover. With serverless Postgres that sleeps when idle, I always turn pre-ping on.

Neither saves a transaction that is already running when the connection dies. That needs a retry of the whole unit of work.

### Q6. How do you choose the pool size?

I start from the database, not from the application. Say `max_connections` is 100. I keep some for admin access, migrations and workers, so perhaps 80 are left. With 4 instances and 2 workers each, that is 10 per process, for example 5 plus 5 overflow. For rolling deploys I need room for both versions, so I may go lower.

Then I check it against the need: requests per second multiplied by the time a connection is held. 200 requests per second at 20 milliseconds keep only 4 busy on average, so 10 per process is plenty.

If the need is higher than the limit, I look at the holding time first, then at a pooler, then at a bigger database.

Finally I measure. Wait time for a connection is the metric to watch.

### Q7. What does PgBouncer add if SQLAlchemy already has a pool?

The SQLAlchemy pool lives inside one process and knows nothing about the others. With 50 processes, even 5 each means 250 connections, and most of them are idle.

PgBouncer sits in front of Postgres and shares a few real connections between all clients. In transaction mode a client holds one only during a transaction.

The price is that session features stop working: session `SET`, session advisory locks, `LISTEN`, temporary tables. Migrations should use the direct connection. Prepared statements need PgBouncer 1.21 or later with the feature on, or the driver's cache turned off.

I add it when the number of processes grows, with autoscaling, or with serverless functions. For two servers with a good pool size, it is one more thing to operate.

### Q8. After moving to a pooled database address you see "prepared statement does not exist". Explain.

asyncpg prepares each statement under a name on the current connection and reuses the name later. This is good for speed when the connection stays the same.

Behind a pooler in transaction mode, the next transaction may land on another real connection. There the name doesn't exist, or it already exists from another client. So we see "does not exist" or "already exists", and only sometimes, which makes it confusing.

The best fix is a pooler that supports protocol-level prepared statements. PgBouncer has this since 1.21, through `max_prepared_statements`.

If I can't change the pooler, I set both caches to 0: `statement_cache_size` for asyncpg and `prepared_statement_cache_size` for SQLAlchemy. With psycopg 3 the setting is `prepare_threshold=None`.

### Q9. Would you use async or sync SQLAlchemy for a new FastAPI service?

I look at what the service waits for. If it calls other APIs, streams responses or holds many open connections, I use async everywhere, because the loop handles thousands of waiting requests cheaply.

If it is a normal CRUD service, sync with `def` endpoints is a good choice too. FastAPI runs them in a thread pool. The code is simpler, lazy loading works, and more libraries fit.

Async doesn't make a query faster. In both cases the number of connections limits the database work. A sync service has one extra detail: 40 threads but only 15 connections by default, so I match these numbers.

The choice I avoid is a mix: a sync session inside `async def`. It blocks the loop for everybody.

> [!SENIOR]
> Talk about the team as well. Async needs discipline: no lazy loads, no blocking libraries, care with cancellation. If the team is new to it and the load is modest, sync is the lower risk.

### Q10. What happens to the query when the client disconnects or a timeout fires?

If the task is cancelled, for example by `asyncio.timeout`, the `await` gets a `CancelledError`. asyncpg then asks Postgres to cancel the running query. The session's `async with` cleans up, so the pool gets its place back.

This works only if my code lets the cancellation pass. A `try/except BaseException` that swallows it can leave things in a bad state.

A client that disconnects doesn't cancel a normal FastAPI endpoint. It runs to the end. So I don't rely on it. I set a `statement_timeout` in Postgres, because it works even if the application process is gone or stuck.

### Q11. Every request hangs for 30 seconds and then returns 500. The database CPU is at 5%. Walk me through it.

30 seconds is the default `pool_timeout`, so I expect `QueuePool limit ... reached` in the logs. A quiet database means that the connections are taken but not working.

I check `pg_stat_activity`, grouped by state. Many rows with `idle in transaction` mean that our code holds connections while it does something else. The `query` column shows the last statement of each, and this points to the endpoint.

Typical causes are a slow external call inside a session, a leaked session without `async with`, or a streaming response that keeps its session open.

First aid: turn off the slow feature or give that call a short timeout, and restart if connections are leaked. I don't raise the pool size blindly.

The real fix is to release before the slow call. Then I add an `idle_in_transaction_session_timeout`, a shorter pool timeout, and a graph of busy connections.

> [!SENIOR]
> Separate the two pictures out loud. Pool full and database **idle**: connections are held for nothing, fix the code. Pool full and database **busy**: slow queries or real load, fix queries and indexes or add capacity. The first graph you open tells you which way to go.

### Q12. How would you move a sync SQLAlchemy service to async?

First I ask why. If the problem is slow queries, async won't help. A good reason is that threads are full of waiting requests, or that we need streaming.

I prepare while still sync: set `lazy="raise"` on relationships and fix every place that breaks. This removes most of the later `MissingGreenlet` errors. I also convert old `Query` code to `select()`, since the same statements work in both.

Then I run two engines side by side and move one router at a time. The connection limit now covers both pools, so I make each one smaller.

Shared functions are the hard part, because a sync function can't call an async one. I move from the endpoint down, and use `run_sync` as a temporary bridge.

I compare latency and errors after each step. If the numbers don't improve after the first busy endpoint, I stop.

## Problem solving

### Problem 1: The hidden deadlock

Under load this service freezes for the full pool timeout, then recovers, again and again. In tests it always works. Why?

```python
async def create_order(session: AsyncSession, customer_id: int) -> None:
    await session.get(Customer, customer_id)
    await write_audit("order created")
    await session.commit()


async def write_audit(message: str) -> None:
    async with SessionLocal() as own_session:
        own_session.add(Audit(message=message))
        await own_session.commit()
```

#### Solution

Each request holds one connection and then asks for a **second** one. When enough requests are at this point together, all connections are taken, and every request waits for one that nobody will give back. This is a deadlock on the pool. Postgres can't see it.

With a pool of two and two requests we can see it:

```python
import asyncio
import os

from sqlalchemy import select
from sqlalchemy.exc import TimeoutError as PoolTimeout
from sqlalchemy.ext.asyncio import create_async_engine


async def request(engine):
    async with engine.connect() as first:
        await first.execute(select(1))
        await asyncio.sleep(0.05)
        async with engine.connect() as second:  # needs one more
            await second.execute(select(1))


async def main():
    engine = create_async_engine(
        os.environ["DATABASE_URL"], pool_size=2, max_overflow=0, pool_timeout=0.3
    )
    for users in (1, 2):
        jobs = [request(engine) for _ in range(users)]
        results = await asyncio.gather(*jobs, return_exceptions=True)
        print(users, sum(isinstance(r, PoolTimeout) for r in results), "failed")
    await engine.dispose()


asyncio.run(main())
```

```text
1 0 failed
2 2 failed
```

Fixes, best first:

1. Pass the same session to `write_audit`. The audit row is then in the same transaction, which is usually what you want.
2. If the audit must be saved even when the order fails, write it **after** the first transaction has ended.
3. Give audit writes their own small engine, so the two pools can't block each other.

A bigger pool only makes the freeze rarer. The rule: one request holds one connection at a time.

## Recap

- One engine per process, one session per request or task, and never a session shared between tasks.
- A session borrows a connection at the first query and returns it at commit, rollback or close.
- Async SQLAlchemy runs sync code in a greenlet. Lazy loading outside this bridge gives `MissingGreenlet`.
- Default pool: 5 plus 10 overflow per **process**, with a wait of 30 seconds. Multiply by workers and instances.
- Connections needed = requests per second x time held. Shorten the time before you grow the pool.
- Never hold a connection during a slow external call, and never ask for a second one while holding the first.
- `pool_pre_ping` handles dead connections. `statement_timeout` stops endless queries.
- A pooler in transaction mode breaks session features, and may break prepared statements.
- Pool full and database idle means held connections. Pool full and database busy means slow queries.
