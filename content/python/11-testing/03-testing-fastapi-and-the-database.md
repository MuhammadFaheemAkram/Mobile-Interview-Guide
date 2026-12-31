---
title: Testing FastAPI and the Database
summary: "Fast tests against a real Postgres: TestClient or AsyncClient, dependency overrides, testcontainers, one rolled-back transaction per test, factories, login helpers and migration tests."
level: senior
tags: [testing, fastapi, sqlalchemy, postgres, alembic]
checked: 2026-12-23
---

## Overview

All 212 tests pass, and an hour after the release `DELETE /products/7` answers `500`. There is a test for exactly this endpoint. It creates a product and an order for it, deletes the product, and expects `204`.

```text
ERROR:  update or delete on table "products" violates foreign key
        constraint "orders_product_id_fkey" on table "orders"
```

The tests ran on SQLite, because it is fast and needs no server. SQLite doesn't check foreign keys unless you turn that on. It deleted the product, left an order that points to nothing, and reported success. The test was right about SQLite, and production runs on Postgres.

Most backend bugs are between the parts: a wrong query, a forgotten permission check, a commit that never happens. So the most useful tests send a request to the API and use a **real database**, of the same kind as in production.

The usual objection is speed. This topic shows a set-up where such a test takes about 10 to 20 milliseconds:

1. Start one Postgres for the whole test run.
2. Create the tables once, with the real migrations.
3. Give each test a transaction, and **roll it back** at the end.

Interviewers ask for the details. What happens when the code under test calls `commit()`? Why does asyncpg complain about "a different loop"? Which bugs can this set-up not find?

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** This is like testing with a real Room or Core Data store in memory, and not with a mocked DAO. The difference is that a server database is shared and outlives the test. So isolation is your job.

## How it works under the hood

### Two ways to call the app

No server and no port are needed. Both clients call your ASGI app directly, inside the test process.

| | `TestClient` | `AsyncClient` with `ASGITransport` |
| --- | --- | --- |
| Test function | `def` | `async def` |
| Event loop | Its own, in another thread | The loop of the test |
| Start-up and shutdown | Yes, inside `with` | No, you do it yourself |
| WebSockets | Yes | No |
| Use it when | Tests don't touch async objects | Tests share an async session |

The row about the event loop decides. An asyncpg connection belongs to the loop that opened it. If a fixture opens it in the test's loop, and `TestClient` runs the endpoint in another loop, you get a `RuntimeError` that says `attached to a different loop`.

So with async SQLAlchemy, use `AsyncClient`, and let fixtures and tests run in **one** loop. With sync SQLAlchemy, `TestClient` is simpler.

### The rollback trick

Each test gets one connection, and a transaction is opened on it **outside** the application. The app's sessions use this connection. When the app says `commit()`, only a **savepoint** is released. At the end the outer transaction is rolled back, and the database is clean.

```mermaid
sequenceDiagram
  participant T as Fixture
  participant A as App session
  participant DB as Postgres
  T->>DB: BEGIN
  A->>DB: SAVEPOINT
  A->>DB: INSERT order
  A->>DB: RELEASE SAVEPOINT
  Note over A: app called commit
  T->>DB: ROLLBACK
  Note over DB: nothing was saved
```

In SQLAlchemy the switch for this is `join_transaction_mode="create_savepoint"` on the session. A rollback in the app then goes back only to the savepoint, so test data created before stays.

### The fixture graph

Slow things have the session scope. State has the function scope:

```mermaid
flowchart TD
  U["database_url (session)"] --> M["migrated (session)"]
  M --> C["factory (function): connection and rollback"]
  C --> S["db: session for the test"]
  C --> H["client: HTTP client for the app"]
```

## Code examples

### The application

A small shop. Two tables here, and a user is only an id in a token:

```python
# app/models.py
from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, func
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class Product(Base):
    __tablename__ = "products"
    __table_args__ = (CheckConstraint("stock >= 0", name="stock_not_negative"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(unique=True)
    stock: Mapped[int]


class Order(Base):
    __tablename__ = "orders"
    id: Mapped[int] = mapped_column(primary_key=True)
    owner_id: Mapped[int] = mapped_column(index=True)
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
```

The session factory is a dependency of its own. That is the place where the tests will step in:

```python
# app/deps.py
from collections.abc import AsyncIterator
from typing import Annotated

import jwt
from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

SECRET = "only-for-this-sample-use-settings-instead"
Factory = async_sessionmaker[AsyncSession]


def get_factory(request: Request) -> Factory:
    return request.app.state.factory  # created in the lifespan function


async def get_db(
    factory: Annotated[Factory, Depends(get_factory)],
) -> AsyncIterator[AsyncSession]:
    async with factory() as session:
        yield session


def get_user_id(
    token: Annotated[HTTPAuthorizationCredentials, Depends(HTTPBearer())],
) -> int:
    try:
        claims = jwt.decode(token.credentials, SECRET, algorithms=["HS256"])
    except jwt.InvalidTokenError:
        raise HTTPException(401, "Invalid token") from None
    return int(claims["sub"])
```

```python
# app/main.py
from typing import Annotated

from fastapi import Depends, FastAPI, HTTPException
from pydantic import BaseModel
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.deps import get_db, get_user_id
from app.models import Order, Product

app = FastAPI()  # the real app passes a lifespan that creates the engine
Db = Annotated[AsyncSession, Depends(get_db)]
UserId = Annotated[int, Depends(get_user_id)]


class OrderIn(BaseModel):
    product_id: int


@app.get("/health")
async def health():
    return {"ok": True}
```

```python
# app/main.py
@app.post("/orders", status_code=201)
async def create_order(body: OrderIn, db: Db, user_id: UserId):
    taken = await db.scalar(
        update(Product)
        .where(Product.id == body.product_id, Product.stock > 0)
        .values(stock=Product.stock - 1)
        .returning(Product.id)
    )
    if taken is None:
        raise HTTPException(409, "Out of stock")
    order = Order(owner_id=user_id, product_id=taken)
    db.add(order)
    await db.commit()
    return {"id": order.id, "product_id": order.product_id}


@app.get("/orders/{order_id}")
async def read_order(order_id: int, db: Db, user_id: UserId):
    order = await db.get(Order, order_id)
    if order is None or order.owner_id != user_id:
        raise HTTPException(404, "Order not found")
    return {"id": order.id, "product_id": order.product_id}
```

The real factory uses `expire_on_commit=False`, so `order.id` can be read after the commit.

### One Postgres for the run

**testcontainers** starts a Docker container from Python and removes it at the end. In CI there is often a Postgres service already, so an environment variable wins:

```python
# tests/conftest.py
import os

import pytest


@pytest.fixture(scope="session")
def database_url():
    if url := os.environ.get("TEST_DATABASE_URL"):
        yield url
        return
    from testcontainers.community.postgres import PostgresContainer

    with PostgresContainer("postgres:19-alpine", driver="asyncpg") as postgres:
        yield postgres.get_connection_url()
```

Use the same major version as production. Older code imports from `testcontainers.postgres`, which is deprecated now.

### The tables, from the real migrations

```python
# tests/conftest.py
from alembic import command
from alembic.config import Config


@pytest.fixture(scope="session")
def alembic_config(database_url):
    config = Config("alembic.ini")
    config.set_main_option("sqlalchemy.url", database_url.replace("%", "%%"))
    return config


@pytest.fixture(scope="session")
def migrated(alembic_config, database_url):
    command.upgrade(alembic_config, "head")
    return database_url
```

`create_all` would be shorter, but then the tests run on tables that production doesn't have. This way each run also tests the migrations.

`migrated` is a normal `def` on purpose. The async template of Alembic calls `asyncio.run()`, and that fails inside a running loop.

### One rolled-back transaction per test

This fixture is the heart of the set-up:

```python
# tests/conftest.py
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine


@pytest.fixture(scope="session")
async def engine(migrated):
    engine = create_async_engine(migrated)
    yield engine
    await engine.dispose()


@pytest.fixture
async def factory(engine):
    async with engine.connect() as connection:
        outer = await connection.begin()
        yield async_sessionmaker(
            connection,  # not the engine
            join_transaction_mode="create_savepoint",
            expire_on_commit=False,
        )
        await outer.rollback()


@pytest.fixture
async def db(factory):
    async with factory() as session:
        yield session
```

### The client

```python
# tests/conftest.py
import httpx

from app.deps import get_factory
from app.main import app


@pytest.fixture
async def client(factory):
    app.dependency_overrides[get_factory] = lambda: factory
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        yield c
    app.dependency_overrides.clear()
```

We replace the **factory**, not the session. So each request still opens its own session, as in production. If the test and the endpoint shared one session object, they would share its identity map too. An endpoint that forgets to commit could then look correct.

The settings put all async fixtures and tests into one loop. Set **both** scopes. With only one of them, the tests get the loop error again:

```toml
# pyproject.toml
[tool.pytest]
testpaths = ["tests"]
pythonpath = ["."]
strict = true
asyncio_mode = "auto"
asyncio_default_fixture_loop_scope = "session"
asyncio_default_test_loop_scope = "session"
```

### Factories and login

Plain functions with good defaults. They commit, so the row is visible to the session of the request:

```python
# tests/factories.py
from datetime import UTC, datetime, timedelta
from itertools import count

import jwt

from app.deps import SECRET
from app.models import Product

_numbers = count(1)


async def make_product(db, **changes) -> Product:
    product = Product(**({"name": f"product {next(_numbers)}", "stock": 5} | changes))
    db.add(product)
    await db.commit()
    return product


def login(user_id: int, *, expires_in: int = 60) -> dict[str, str]:
    expires = datetime.now(UTC) + timedelta(seconds=expires_in)
    claims = {"sub": str(user_id), "exp": expires}
    return {"Authorization": f"Bearer {jwt.encode(claims, SECRET, 'HS256')}"}
```

`login` makes a real token with the test secret, so every test also runs the real check. The other option is to override `get_user_id`. That is fine when login goes through an external provider.

### The tests

Now a test is short, and it covers routing, validation, authentication, SQL and constraints:

```python
# tests/test_orders.py
import pytest
from sqlalchemy import func, select

from app.models import Order
from tests.factories import login, make_product


async def test_order_takes_one_from_the_stock(client, db):
    tea = await make_product(db, stock=2)

    response = await client.post(
        "/orders", json={"product_id": tea.id}, headers=login(1)
    )

    assert response.status_code == 201
    await db.refresh(tea)
    assert tea.stock == 1


async def test_sold_out_product_creates_no_order(client, db):
    tea = await make_product(db, stock=0)

    response = await client.post(
        "/orders", json={"product_id": tea.id}, headers=login(1)
    )

    assert response.status_code == 409
    assert await db.scalar(select(func.count()).select_from(Order)) == 0
```

`db.refresh(tea)` is important. The test's session still holds the old values. The change was made by another session.

The permission tests are just as short:

```python
# tests/test_orders.py
async def test_other_users_cannot_see_the_order(client, db):
    tea = await make_product(db)
    created = await client.post(
        "/orders", json={"product_id": tea.id}, headers=login(1)
    )
    url = f"/orders/{created.json()['id']}"

    assert (await client.get(url, headers=login(1))).status_code == 200
    assert (await client.get(url, headers=login(2))).status_code == 404


@pytest.mark.parametrize("headers", [{}, login(1, expires_in=-1)], ids=["none", "old"])
async def test_order_needs_a_valid_token(client, headers):
    response = await client.get("/orders/1", headers=headers)
    assert response.status_code == 401
```

### Testing the migrations

Three cheap tests catch most mistakes:

```python
# tests/test_migrations.py
from alembic import command
from alembic.script import ScriptDirectory


def test_there_is_one_head(alembic_config):
    assert len(ScriptDirectory.from_config(alembic_config).get_heads()) == 1


def test_models_and_migrations_agree(alembic_config, migrated):
    command.check(alembic_config)  # raises when autogenerate finds a difference


def test_last_migration_can_go_back(alembic_config, migrated):
    command.downgrade(alembic_config, "-1")
    command.upgrade(alembic_config, "head")
```

The third one changes the shared database, so give it its own database if you run tests in parallel. A migration that moves data needs its own test: upgrade to the version before, insert old rows, upgrade, and look at the result.

### Start-up and server errors with TestClient

`TestClient` is still the simplest tool for things that don't share a session:

```python
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.testclient import TestClient


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.rates = {"EUR": 1.1}
    yield


app = FastAPI(lifespan=lifespan)


@app.get("/rates/{currency}")
async def rate(currency: str):
    return app.state.rates[currency]


with TestClient(app) as client:  # "with" runs the lifespan
    print(client.get("/rates/EUR").json())  # -> 1.1
    try:
        client.get("/rates/XXX")
    except KeyError as error:
        print("raised in the test:", error)  # -> raised in the test: 'XXX'

with TestClient(app, raise_server_exceptions=False) as client:
    print(client.get("/rates/XXX").status_code)  # -> 500
```

By default an unhandled exception comes out in your test, with a full traceback. Switch that off only when you test the `500` response itself.

## Pitfalls and interview traps

> [!TRAP]
> **`TestClient` with fixtures that hold an async connection.** The app runs in another event loop, and asyncpg fails with a loop error. Use `AsyncClient` with `ASGITransport`, and one loop scope for fixtures and tests.

> [!TRAP]
> **Reading an old object after the request.** The test's session keeps loaded values. Without `refresh()` the assert compares with the state before the request, and passes or fails for the wrong reason.

> [!TRAP]
> **SQLite in tests, Postgres in production.** By default SQLite doesn't check foreign keys and accepts text in an integer column. It has no `JSONB`, no row locks and other rules for dates. Green tests then say little.

> [!TRAP]
> **Fixed ids.** A rollback doesn't reset a sequence. The first test gets id 1, the next one id 2. An assert such as `json()["id"] == 1` works alone and fails in the suite.

> [!TRAP]
> **Time stands still in the transaction.** `func.now()` in Postgres is the start of the transaction. All rows of a test get the same `created_at`, so a test for "newest first" needs explicit times.

> [!WARNING]
> `ASGITransport` doesn't run the lifespan. If an endpoint needs something from `app.state`, override that dependency, or enter `app.router.lifespan_context(app)` in the fixture.

## Interview questions

### Q1. How do you test a FastAPI endpoint?

I send a request to the app inside the test process, without a real server. For simple cases I use `TestClient`, which has the API of HTTPX. For async database code I use HTTPX's `AsyncClient` with an `ASGITransport`.

The request goes through the whole stack: routing, middleware, validation, dependencies, the endpoint, serialisation. So I check what the client sees, the status and the JSON, and then the state in the database.

I replace only what is outside our system, such as the payment provider, with `app.dependency_overrides`.

For each endpoint I want the happy path, the important business errors, one validation error, and the permission cases: no token, and the token of another user. Rules with many combinations get unit tests on plain functions.

### Q2. TestClient or AsyncClient, how do you choose?

`TestClient` is synchronous. It starts an event loop in another thread and runs the app there. Used with `with`, it also runs start-up and shutdown, and it can test WebSockets.

`AsyncClient` with `ASGITransport` runs the app in the same loop as my test. That matters when the test and the app share an async object. An asyncpg connection can only be used in the loop that created it, so with a shared connection `TestClient` fails.

So: sync database code or no database, `TestClient`. Async SQLAlchemy with a rollback fixture, `AsyncClient`.

`ASGITransport` doesn't run the lifespan, and it collects the full response before it returns it. For real streaming behaviour I start uvicorn on a free port in a few tests.

### Q3. What is dependency_overrides, and what goes wrong with it?

It's a dict on the app. The key is the original dependency function, and the value is the replacement. FastAPI looks there first when it solves the tree, so it works for nested dependencies too.

I use it for the session factory, for clients of external services, and sometimes for the current user.

Typical mistakes: The override stays active and changes later tests, so I clear it in the teardown of a fixture. The replacement has parameters, and FastAPI reads them from the request, which gives a strange `422`. The key is a different function object, for example a second `RequireRole("admin")`, so nothing is replaced. And too much is overridden: if every test replaces the user, nobody tests the real token check.

### Q4. How do you keep database tests isolated from each other?

I know three ways.

**Rollback**: each test runs in a transaction that is never committed. It's the fastest, and my default. The code under test may commit, because its sessions work with savepoints.

**Truncate**: the test commits for real, and the tables are emptied before the next one. It's slower, but needed when several connections must see the data.

**A new database**: Postgres can copy a prepared one with `CREATE DATABASE ... TEMPLATE`. That is the strongest isolation. I use it per parallel worker, not per test.

What I avoid is deleting "my" rows at the end by hand. When a test crashes in the middle, the rows stay, and the next run fails.

### Q5. The code calls commit. How can the test still roll back?

Because the transaction belongs to the test and not to the session.

The fixture opens a connection and begins a transaction on it. Then it creates the session with `bind=connection`. A SQLAlchemy session that gets a connection with an open transaction joins it, and `join_transaction_mode` says how.

With `"create_savepoint"`, the session works in a savepoint. `commit()` releases the savepoint, and `rollback()` goes back to it. The outer transaction isn't touched. At the end the fixture rolls it back.

The default mode, `"conditional_savepoint"`, survives a commit too. But if the app rolls back, the outer transaction is rolled back as well, and the rows that the test prepared are gone. So I set the mode explicitly.

### Q6. What is wrong with this fixture?

```python
@pytest.fixture(scope="session")
async def db(engine):
    async with AsyncSession(engine) as session:
        yield session
        await session.rollback()
```

One session is shared by the whole run, and it's connected to the engine. So a `commit()` in the code saves for real. The rollback at the end removes only what is left open. The rows of the first test are visible in the next one, and the order of the tests decides the result.

The shared session is a second problem. Its identity map keeps objects from earlier tests, so a query can return stale attributes. After one failed flush, every following test gets `PendingRollbackError`.

I'd split it: the engine with the session scope, and for each test a connection with an outer transaction, plus a session factory with `create_savepoint`.

### Q7. Which bugs can't the rollback approach find?

Everything that depends on a real commit or on more than one connection.

- **Concurrency**: two requests share one connection, so they can't lock each other. Lost updates and deadlocks stay invisible.
- **Deferred constraints**: they are checked at the commit, and it never comes.
- **`NOTIFY` and other effects at commit**: they don't happen.
- **A second process**: a worker with its own connection doesn't see the data.
- **Time**: `now()` is the same for the whole test.

So I keep a small group of tests with real commits and a truncate afterwards. They cover the risky points: the last item in stock, the idempotency key, the job queue with `SKIP LOCKED`.

Most tests don't need this, and they stay fast.

### Q8. create_all or migrations in tests?

Migrations. `create_all` builds the tables from the models. Production is built from the migrations. If somebody forgets a migration, tests with `create_all` are green and the deployment fails.

Some things exist only in migrations: extensions, triggers, partial indexes written by hand, seed data.

The argument against it is time. With hundreds of migration files the start is slow. Then I squash old ones, or I build a template database once and copy it.

I also run `alembic check`, which fails if the models and the migrated database differ, and a test that there is only one head. Together they catch the usual accidents before the merge.

### Q9. How do you create test data?

With factory functions. `await make_product(db, stock=0)` creates a valid row, and the test mentions only the value that matters. The unique values come from a counter.

I avoid one big shared seed file. Every test then depends on it, nobody dares to change it, and a reader can't see why the result should be 3.

I create data through the models, not through API calls. It's faster, and a bug in the create endpoint doesn't break the tests of all others. A few long scenario tests go only through the API.

For large models a library helps: factory_boy for related models, Polyfactory for Pydantic models. I add one when plain functions become repetitive.

### Q10. How do you handle authentication in tests?

I prefer real tokens. A helper creates a JWT with the test secret, so each request goes through the real check. It costs almost nothing, and expired or wrong tokens are easy to test.

If the tokens come from an external provider, I create a key pair in the tests and make the app load my public key. Or I override the user dependency, and I keep separate tests for the real check.

What I don't do is log in through `/login` in every test. Password hashing is slow on purpose, so 500 tests can lose a minute or more. The login endpoint has its own tests, with cheaper hash settings.

The most valuable tests are the negative ones: user 2 asks for the order of user 1 and must get a `404`.

### Q11. How do you run these tests in parallel in CI?

With pytest-xdist, each worker is a separate process with its own session fixtures. The danger is a shared database.

With rollback, several workers can use one database most of the time. But they can block each other on a unique value, and tests with real commits disturb everybody. So I give each worker its own database. The fixture reads the `worker_id`, creates `test_gw0`, `test_gw1` and so on, and migrates it, or copies a template.

In GitHub Actions I use a Postgres service, pass its URL, and start with as many workers as CPUs. I also turn off `fsync` for this test server. If it crashes, we lose nothing.

### Q12. A service has no tests and a large database. How do you start?

I don't begin with unit tests, because the code probably isn't built for them. I start at the outside, where I can test without changing anything.

First the infrastructure: Postgres in a container, the migrations or a schema dump of production, the rollback fixture, a client. That is one or two days and pays back at once.

Then I choose by risk: login and permissions, money, and the endpoints with the most traffic and incidents. For each I write tests that record what the API does **today**, even if it looks strange. These are characterisation tests. They make the next change safe.

After that, a rule for the team: each bug fix comes with a test that failed before, and new code has tests.

I don't set a coverage target for old code. People would write tests for easy parts, and the risk is elsewhere.

> [!SENIOR]
> Talk about cost too. The first ten tests are slow to write, and the fixtures are the real investment. Ask for this time openly and link it to a recent incident.

## Problem solving

### Problem 1: No endpoint without a login

Your API has 80 endpoints. Write one test that fails when someone adds an endpoint and forgets the login. `/health` is public.

#### Solution

The app knows its own endpoints, so ask the OpenAPI schema. Call each one without a token and expect a `401`:

```python
# tests/test_every_endpoint_needs_login.py
import re

from app.main import app

PUBLIC = {("get", "/health")}
METHODS = {"get", "post", "put", "patch", "delete"}


async def test_every_endpoint_needs_a_login(client):
    open_endpoints = []
    for path, operations in app.openapi()["paths"].items():
        for method in operations.keys() & METHODS:
            url = re.sub(r"{.*?}", "1", path)
            response = await client.request(method, url)
            if response.status_code != 401:
                open_endpoints.append((method, path))

    assert set(open_endpoints) == PUBLIC
```

No body is needed. FastAPI solves the dependencies before it validates the parameters of the endpoint, so a missing token gives `401` and not `422`.

The assert compares both directions. If `/health` disappears or gets a login, the list must be updated too. Every new public endpoint is then a visible line in a pull request.

Limits: routes with `include_in_schema=False` and WebSockets are not in the schema. The test also says nothing about **who** may see what. That needs the "other user" tests.

### Problem 2: Two buyers, one item

One item is left, and two requests arrive at the same moment. Prove that only one gets it. Why can't you use the `client` fixture, and what do you need instead?

#### Solution

The `client` fixture puts all sessions on **one connection**. Two requests at once can't use it, and they couldn't block each other anyway. This test needs two real connections and real commits. So the factory uses the engine, and the clean-up is a truncate:

```python
# tests/test_last_item.py
import asyncio

import httpx
import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.deps import get_factory
from app.main import app
from app.models import Order
from tests.factories import login, make_product


@pytest.fixture
async def committed(engine):
    factory = async_sessionmaker(engine, expire_on_commit=False)
    app.dependency_overrides[get_factory] = lambda: factory
    yield factory
    app.dependency_overrides.clear()
    async with engine.begin() as connection:
        await connection.execute(text("TRUNCATE orders, products CASCADE"))
```

```python
# tests/test_last_item.py
async def test_last_item_is_sold_once(committed):
    async with committed() as db:
        tea = await make_product(db, stock=1)

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        responses = await asyncio.gather(
            *(
                c.post("/orders", json={"product_id": tea.id}, headers=login(user))
                for user in range(1, 6)
            )
        )

    assert sorted(r.status_code for r in responses) == [201, 409, 409, 409, 409]
    async with committed() as db:
        assert await db.scalar(select(func.count()).select_from(Order)) == 1
```

The endpoint passes because check and change are one `UPDATE`. The second request waits for the row lock, then sees `stock = 0`, and gets no row back.

Now break it on purpose. Load the product, check `stock > 0` in Python, then write `product.stock = product.stock - 1`. This test turns red, with more than one `201`, while all the others stay green. If it doesn't, it creates no real race and proves nothing.

## Recap

- Test the API through the app, in the same process, with a real Postgres.
- `TestClient` has its own event loop. With async SQLAlchemy use `AsyncClient` and one loop for all.
- One database per run, the migrations once, a transaction per test.
- `join_transaction_mode="create_savepoint"` lets the app commit and roll back while the test keeps control.
- Override the session factory, not the session, so each request behaves as in production.
- Refresh objects after a request. Don't rely on ids or on `now()`.
- Factories show only the values that matter. Tokens are real, made with a test secret.
- Test the migrations: one head, `alembic check`, and a step back and forward.
- Concurrency, deferred constraints and workers need real commits and a truncate.
- Always test the other user.
