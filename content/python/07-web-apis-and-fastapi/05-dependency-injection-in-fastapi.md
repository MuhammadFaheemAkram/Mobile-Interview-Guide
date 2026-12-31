---
title: Dependency Injection in FastAPI
summary: "What Depends really does on each request: sub-dependencies, caching, yield and exit timing, app-wide resources, concurrency limits, and replacing it all in tests."
level: advanced
tags: [fastapi, dependency-injection, sqlalchemy, testing, lifespan]
checked: 2026-12-23
---

## Overview

The endpoint works in the browser, but its first test gets a `422`. The answer complains about two query parameters that nobody has ever written:

```text
"loc": ["query", "args"],   "msg": "Field required"
"loc": ["query", "kwargs"], "msg": "Field required"
```

The test had replaced the database session with a mock:

```python
app.dependency_overrides[get_session] = MagicMock()
```

FastAPI expects a function there, and it reads the signature of that function to learn what the request must contain. A `MagicMock` accepts `*args` and `**kwargs`, so the client is asked for both. `lambda: fake_session` has no parameters, and the test passes.

That is how **dependency injection** (DI) works in FastAPI. The endpoint only says what it needs, with `Depends(some_function)` in its signature. FastAPI calls that function on each request and passes in the result, so endpoints don't repeat the code and a test can replace it.

A dependency can do three kinds of work:

- **Provide** a value: a session, settings, a parsed filter.
- **Guard** the endpoint: stop with `401` or `403` before your code runs.
- **Clean up** afterwards: close the session, release a lock.

The hard interview questions are about time: when does a session close, when does a commit run, and what does the client see if it fails?

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** Hilt, GetIt and Riverpod build a graph of long-lived objects for one user. In FastAPI most dependencies live for **one request**, and hundreds of requests are active at once. `dependency_overrides` in tests is close to `overrides` in a Riverpod `ProviderScope`.

## How it works under the hood

### At start-up: a tree

FastAPI reads the signature of the endpoint, finds each `Depends`, and reads the signature of **that** function too. The result is a tree. A dependency can use everything an endpoint can: path, query, header and body parameters, `Request`, and other dependencies.

```mermaid
flowchart TD
  E["Endpoint: cancel order"] --> O["get_order"]
  E --> S["get_session"]
  O --> U["get_current_user"]
  O --> S
  U --> S
```

### On each request: solve the tree

FastAPI goes through the tree from the bottom up. For each node:

1. Solve its own dependencies first.
2. If the same function already ran in this request, use the stored result.
3. Otherwise call it: `async def` on the event loop, `def` in the thread pool.

So in the picture `get_session` runs **once**, and all three users share one session. This is the most useful fact about `Depends`: the user, the order and the endpoint work in the same transaction.

The cache lives for one request. `Depends(f, use_cache=False)` turns it off for one place.

### Dependencies with yield

A function with `yield` has two halves. The code before `yield` prepares, the value goes to the endpoint, and the code after it cleans up. FastAPI treats it like a context manager.

If the endpoint raises an exception, it appears **at the `yield` line**. So `try`, `except` and `finally` work as you expect. The dependencies are closed in reverse order.

### When does the clean-up run?

This is the `scope` of a dependency:

| Scope | Starts | Code after `yield` runs |
| --- | --- | --- |
| `"request"` (default) | Per request | After the response is sent |
| `"function"` | Per request | After your function, before the response is sent |
| `"lifespan"` | Once, at start-up | At shutdown |

```mermaid
sequenceDiagram
  participant C as Client
  participant F as FastAPI
  participant E as Endpoint
  F->>E: call with values
  E-->>F: result
  F->>F: build JSON
  F->>F: exit function scope
  F-->>C: response
  F->>F: background tasks
  F->>F: exit request scope
```

Two results follow from this picture:

- With the default scope, **an error after `yield` can't change the response**. The client already has its `200`.
- With the default scope, the resource stays open during a slow download **and** during background tasks.

FastAPI changed this timing more than once (0.106, 0.118, and `scope` in 0.121), so old articles may say something else.

### Lifespan dependencies

An engine or an HTTP client should exist once per process, not once per request. Since version 0.166 you can write it as a dependency with `scope="lifespan"`. FastAPI finds all of them at start-up, runs them, and shares the value with every request.

Such a dependency can only depend on other lifespan dependencies, because there is no request at start-up.

### Limiting concurrency

`Depends(f, max_concurrency=5)` lets five calls run at a time. The sixth waits without using a thread. With `yield`, the place is free again only after the clean-up.

The limit belongs to that one `Depends()` object, so put it in an alias and use the alias everywhere. It counts **per worker process**: four workers with a limit of 5 can make 20 calls.

## Code examples

### Values and guards

An `Annotated` alias gives the dependency a name that you can use everywhere:

```python
from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends, FastAPI, Header, HTTPException, Query
from fastapi.testclient import TestClient


@dataclass
class User:
    id: int
    role: str


TOKENS = {"t-ali": User(1, "customer"), "t-eve": User(2, "admin")}
calls: list[str] = []


async def get_user(authorization: Annotated[str, Header()] = "") -> User:
    calls.append("get_user")
    user = TOKENS.get(authorization.removeprefix("Bearer "))
    if user is None:
        raise HTTPException(401, "Not authenticated")
    return user


CurrentUser = Annotated[User, Depends(get_user)]


async def require_admin(user: CurrentUser) -> None:
    if user.role != "admin":
        raise HTTPException(403, "Admins only")
```

`require_admin` returns nothing, so it doesn't need to be a parameter. Put it in the `dependencies` list of a route or a whole router:

```python
app = FastAPI()


@app.get("/reports", dependencies=[Depends(require_admin)])
async def reports(user: CurrentUser):
    return {"for": user.id}


client = TestClient(app)
print(client.get("/reports").status_code)  # -> 401
ali = {"Authorization": "Bearer t-ali"}
print(client.get("/reports", headers=ali).status_code)  # -> 403
calls.clear()
eve = {"Authorization": "Bearer t-eve"}
print(client.get("/reports", headers=eve).json(), calls)  # -> {'for': 2} ['get_user']
```

`get_user` was needed twice and ran once.

### Dependencies with parameters

`Depends` needs something callable. When you want to configure it, use a function that returns a function, or an object with `__call__`:

```python
class RequireRole:
    def __init__(self, *roles: str) -> None:
        self.roles = roles

    async def __call__(self, user: CurrentUser) -> User:
        if user.role not in self.roles:
            raise HTTPException(403, "Not allowed")
        return user


Staff = Annotated[User, Depends(RequireRole("admin", "support"))]


@app.get("/tickets")
async def tickets(user: Staff):
    return {"role": user.role}


print(client.get("/tickets", headers=eve).json())       # -> {'role': 'admin'}
print(client.get("/tickets", headers=ali).status_code)  # -> 403
```

`__init__` runs once, when the module is imported. `__call__` runs on each request.

A class itself also works. FastAPI calls it and reads the parameters of `__init__`. Write `Annotated[Page, Depends()]`, and the type is used as the dependency.

### Engine for the process, session for the request

This is the pattern to know by heart. First the engine, once per process:

```python
import os
from collections.abc import AsyncIterator
from typing import Annotated

from fastapi import Depends, FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class Order(Base):
    __tablename__ = "orders"
    id: Mapped[int] = mapped_column(primary_key=True)
    owner_id: Mapped[int]
    status: Mapped[str] = mapped_column(default="new")


async def session_factory() -> AsyncIterator[async_sessionmaker[AsyncSession]]:
    engine = create_async_engine(os.environ["DATABASE_URL"], pool_size=5)
    async with engine.begin() as conn:  # demo only, use Alembic
        await conn.run_sync(Base.metadata.create_all)
    yield async_sessionmaker(engine, expire_on_commit=False)
    await engine.dispose()


Factory = Annotated[
    async_sessionmaker[AsyncSession], Depends(session_factory, scope="lifespan")
]
```

Then one session and one transaction per request:

```python
async def get_session(factory: Factory) -> AsyncIterator[AsyncSession]:
    async with factory() as session:
        async with session.begin():  # commit at the end, rollback on an exception
            yield session


Db = Annotated[AsyncSession, Depends(get_session, scope="function")]


async def current_user_id() -> int:
    return 1  # stands in for real authentication


async def get_own_order(
    order_id: int, db: Db, user_id: Annotated[int, Depends(current_user_id)]
) -> Order:
    order = await db.get(Order, order_id)
    if order is None or order.owner_id != user_id:
        raise HTTPException(404, "Order not found")
    return order


OwnOrder = Annotated[Order, Depends(get_own_order)]
```

`get_own_order` takes `order_id` from the path, loads the row and checks the owner. Every endpoint that uses `OwnOrder` gets the check for free:

```python
app = FastAPI()


@app.post("/orders", status_code=201)
async def create_order(db: Db):
    order = Order(owner_id=1)
    db.add(order)
    await db.flush()  # sends the INSERT, so the id exists
    return {"id": order.id}


@app.post("/orders/{order_id}/cancel")
async def cancel_order(order: OwnOrder):
    order.status = "cancelled"  # same session, so the commit saves it
    return {"status": order.status}


@app.get("/orders/{order_id}")
async def read_order(order: OwnOrder):
    return {"status": order.status}


with TestClient(app) as client:  # "with" runs start-up and shutdown
    print(client.post("/orders").json())            # -> {'id': 1}
    print(client.post("/orders/1/cancel").json())   # -> {'status': 'cancelled'}
    print(client.get("/orders/1").json())           # -> {'status': 'cancelled'}
    print(client.get("/orders/99").status_code)     # -> 404
```

### Why the scope matters for a commit

Here the "commit" fails after `yield`. The only difference is the scope:

```python
from collections.abc import AsyncIterator
from typing import Annotated

from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient


async def unit_of_work() -> AsyncIterator[None]:
    yield
    raise RuntimeError("commit failed: unique constraint")


app = FastAPI()


@app.post("/default")
async def default(_: Annotated[None, Depends(unit_of_work)]):
    return "saved"


@app.post("/early")
async def early(_: Annotated[None, Depends(unit_of_work, scope="function")]):
    return "saved"


client = TestClient(app, raise_server_exceptions=False)
print("default:", client.post("/default").status_code)  # -> default: 200
print("early:", client.post("/early").status_code)      # -> early: 500
```

With the default scope the user sees "saved", and nothing was saved. So either commit **inside** the endpoint or service, or commit after `yield` with `scope="function"`.

### Replace dependencies in tests

`app.dependency_overrides` is a dict: the original function is the key, the replacement is the value.

```python
async def user_two() -> int:
    return 2


app.dependency_overrides[current_user_id] = user_two
try:
    with TestClient(app) as client:
        print(client.get("/orders/1").status_code)  # -> 404
finally:
    app.dependency_overrides.clear()
```

User 2 can't see the order of user 1. The override also works for a dependency deep in the tree. For a lifespan dependency, set it **before** `with TestClient(app)`, since that is when it runs.

### Protect a weak service

A PDF service can handle two jobs at a time. We send six:

```python
import asyncio
import time
from collections.abc import AsyncIterator
from typing import Annotated

import httpx
from fastapi import Depends, FastAPI


async def pdf_slot() -> AsyncIterator[None]:
    yield


PdfSlot = Annotated[None, Depends(pdf_slot, scope="function", max_concurrency=2)]
app = FastAPI()


@app.post("/invoices/pdf")
async def make_pdf(_: PdfSlot):
    await asyncio.sleep(0.1)  # stands in for the call to the service


async def main() -> None:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://t") as c:
        start = time.perf_counter()
        await asyncio.gather(*(c.post("/invoices/pdf") for _ in range(6)))
        print(f"{time.perf_counter() - start:.1f} s")  # -> 0.3 s


asyncio.run(main())
```

Three rounds of two. This idea is called a **bulkhead**: only these requests wait, and the rest of the API stays healthy. There is no built-in time limit for waiting, so under heavy load requests pile up. Give the call a timeout, and use a job queue for long work.

## Pitfalls and interview traps

> [!TRAP]
> **Commit after `yield` with the default scope.** The response is already sent when the commit fails. The client gets a `200` for data that doesn't exist.

> [!TRAP]
> **`except Exception:` without `raise` in a `yield` dependency.** You swallow the error of the endpoint. FastAPI then has no response to send and answers `500`, even if the endpoint raised a `404`. Always re-raise.

> [!TRAP]
> **Overriding with a `MagicMock()` or a function with new parameters.** FastAPI reads the signature of the replacement as request parameters. A `MagicMock` has `args` and `kwargs`, so you get a `422` asking for them. Use a plain function without parameters.

> [!TRAP]
> **A session as a global or as a lifespan dependency.** All requests would share one transaction and one connection. Share the **engine** and the session factory. Create a session per request.

> [!TRAP]
> **Setting a context variable in a `def` dependency.** It runs in another thread with a copy of the context, so the endpoint doesn't see the value. Use `async def` for this.

> [!WARNING]
> `TestClient(app)` without `with` doesn't run start-up. A lifespan dependency then fails with `DependencyScopeError`.

## Interview questions

### Q1. What is dependency injection, and how does FastAPI do it?

Dependency injection means that a function receives what it needs instead of creating it. The code is easier to test, because I can pass in something else.

In FastAPI I write a normal function, for example `get_session`, and declare `Annotated[AsyncSession, Depends(get_session)]` in the endpoint. FastAPI sees this at start-up and builds a tree of dependencies. On each request it solves the tree, passes the values, and does the clean-up at the end.

It differs from a classic container in two ways. There is no registry: the function itself is the key. And a dependency can read the request, so it is also the tool for authentication, paging and loading a resource.

I use it for infrastructure and for checks. Business logic stays in normal classes and functions.

### Q2. A dependency is used by three other dependencies. How often does it run?

Once per request. FastAPI stores the result in a cache for that request, and the key is the function. The next request starts with an empty cache.

This is important for the database session. The current user, the loaded order and the endpoint all get the same session object, so they share one transaction and one identity map.

`use_cache=False` makes it run again, which I need very rarely, for example for a value that must be fresh.

There are limits. The same function with two different `scope` values counts as two dependencies. And two lambdas or two `RequireRole("admin")` objects are different keys even if they look the same. So I create such an object once and give it a name.

### Q3. What happens before and after yield in a dependency?

The code before `yield` runs before the endpoint. The yielded value is injected. The code after `yield` is the clean-up.

By default the clean-up runs after the response has been sent, and also after background tasks. If the endpoint raises an exception, it is thrown into my dependency at the `yield`, so I can roll back in `except` and close in `finally`. After that I must raise it again, so that the exception handler can build the response.

Several such dependencies close in reverse order, like nested `with` blocks. This is right, because the last one may use the first one.

If I need the clean-up before the response, I set `scope="function"`. The typical case is a commit, because then a failure can still become an error response.

### Q4. Should a dependency be def or async def?

The same rule as for endpoints. `async def` runs on the event loop, so it must not block. `def` runs in the thread pool.

One thing is easy to miss. A small `def` dependency that only reads a header still goes to the thread pool. That costs a thread switch, and it needs one of the 40 threads. If slow `def` endpoints use all threads, this small function waits, and with it every endpoint that uses it, async ones too.

So for simple logic without I/O, I write `async def`, even if there is no `await` inside. For a blocking library I write `def`.

The session dependency follows the engine: an async engine with `async def`, a sync engine with `def`, and then the endpoints that use it are `def` too.

### Q5. What does this print?

```python
from typing import Annotated

from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

app = FastAPI()


def step(name: str):
    async def dependency():
        print("open", name)
        yield
        print("close", name)

    return dependency


@app.get("/")
async def endpoint(
    a: Annotated[None, Depends(step("a"))],
    b: Annotated[None, Depends(step("b"), scope="function")],
):
    print("endpoint")


TestClient(app).get("/")
```

```text
open a
open b
endpoint
close b
close a
```

They open in the order of the parameters. `b` closes first, for two reasons: it was opened last, and it has the function scope, so it closes before the response is sent. `a` has the default scope and closes after the response.

If I swap the two scopes, `a` closes first. The scope is stronger than the opening order. So a request-scoped dependency may not depend on a function-scoped one: the inner resource would be gone while the outer one still needs it. FastAPI refuses this at start-up.

### Q6. How do you test an endpoint that depends on a database and an external service?

I replace each dependency where it helps. `app.dependency_overrides[get_mail_client] = lambda: fake_mail` gives the endpoint a fake that records the messages. For authentication I override `get_current_user`, so tests don't create tokens. I keep a few tests with the real one.

For the database I don't use a mock. I run a real Postgres and override the session dependency with one that is inside a transaction. The test rolls it back at the end.

Two details. The replacement's own parameters are read from the request, so it should have none. And overrides are global on the app object, so I set and clear them in a fixture. A forgotten override makes other tests fail in a confusing order.

### Q7. What is wrong with this code?

```python
async def get_db():
    db = SessionLocal()
    try:
        yield db
        await db.commit()
    except Exception:
        await db.rollback()
    finally:
        await db.close()
```

There are two serious bugs.

The `except` block swallows the exception. If the endpoint raises a `404`, FastAPI never sees it and the client gets a `500`. A `raise` is missing after the rollback.

The commit runs after `yield`. If this is used with plain `Depends(get_db)`, the response is already sent at that moment. A failed commit, for example a constraint error, is invisible to the client.

I would write `async with SessionLocal() as db, db.begin(): yield db`, which commits, rolls back, closes and re-raises correctly. And I declare it with `scope="function"`, or I commit explicitly in the service.

### Q8. Where do you put the commit: in the dependency or in the service?

Both work. The team must choose one.

In the dependency, with the function scope: every request is one transaction. Nobody can forget the commit, and any exception rolls back everything. The weak side is that it is hidden, and it is tied to HTTP. A worker that uses the same service needs its own wrapper. Also, returning an error response instead of raising an exception commits the changes.

In the service: `async with session.begin()` around the use case. The transaction is visible, it is as short as I make it, and it works from any caller. The weak side is discipline. When one service calls another one, it must be clear who commits.

For a small API I take the dependency. For a larger system with workers I prefer the explicit version.

### Q9. How do you share an engine, an HTTP client or an ML model between requests?

They are expensive to create and safe to share, so there should be one per process.

In current FastAPI I write a dependency with `scope="lifespan"`. The code before `yield` runs at start-up, the code after it at shutdown. Endpoints get it like any other dependency, with the right type, and tests can override it. The older way is a lifespan function that puts the object on `app.state`, and it is still fine.

I avoid creating them at import time. Then every import of the module, also in a test or a migration script, creates them, needs their settings and may load a big model.

And I remember that "per process" means each worker has its own copy. For an ML model of 2 GB, four workers need about 8 GB.

### Q10. Depends or a DI container, which one do you choose?

I start with `Depends`. It is built in, it is typed, it handles clean-up, and every FastAPI developer knows it.

Its limit is that it works only inside a request. A background worker, a command-line script or a scheduled job can't use `Depends`. They need to build the same objects another way.

The simple solution is manual wiring: a few plain factory functions such as `build_order_service(session, mail)`. The dependency calls the factory, and so does the worker. No library is needed.

A container library makes sense for a big object graph that several applications share. The price is another concept to learn, and errors that appear at run time.

What I avoid is `Depends` in the signatures of service classes. Then the business code knows about the web framework.

### Q11. Your API starts to fail with connection pool timeouts, but the queries are fast. Where do you look?

A connection is held longer than the query needs. I check what happens between the first query and the end of the session.

In FastAPI the first suspect is the scope. With the default scope the session closes after the response is sent and after background tasks. If a background task sends an email for three seconds, the connection is blocked for three seconds. A slow client that downloads a big response has the same effect.

The second suspect is an external call between two queries, with the transaction open.

I confirm it in Postgres: many connections in the state "idle in transaction". Then I fix it: `scope="function"` for the session, or an explicit short transaction in the service. Background work opens its own session.

A bigger pool only hides the problem.

> [!SENIOR]
> Do the maths aloud. A pool of 10 and a hold time of 3 seconds give about 3 requests per second per worker. With 30 milliseconds it is over 300. The hold time is the lever, not the pool size.

### Q12. How do you use dependencies for authorisation in a large API?

In layers. The router has a dependency that requires a valid user, so a new endpoint is protected by default. Public endpoints live on their own router, which makes them easy to review.

Role checks are small configured objects such as `RequireRole("support")`, used in the `dependencies` list.

For the check "does this order belong to this user" I use a dependency that loads the resource **and** checks the owner, like `OwnOrder`. An endpoint can't get the order without the check. This prevents the most common API security bug, broken object-level authorisation.

It has limits. For lists, the owner must be part of the query. And a rule about the state of the order is a business rule, so it belongs in the service.

> [!SENIOR]
> Add a test that walks over all routes of the app and fails if one has no authentication dependency and is not on an allow list. Then the protection doesn't depend on code review.

## Problem solving

### Problem 1: Paging that every list can use

Several lists need `limit` (1 to 100, default 20) and `offset` (0 or more). Admins may ask for up to 500. Write it once. A customer who asks for too much gets a `422`.

#### Solution

The highest limit depends on the user, so `Query(le=...)` can't express it. The dependency uses the user as a sub-dependency and does the check itself:

```python
from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends, FastAPI, Header, HTTPException, Query
from fastapi.testclient import TestClient


async def is_admin(x_role: Annotated[str, Header()] = "customer") -> bool:
    return x_role == "admin"  # a real app reads this from the token


@dataclass
class Page:
    limit: int
    offset: int


async def get_page(
    admin: Annotated[bool, Depends(is_admin)],
    limit: Annotated[int, Query(ge=1, le=500)] = 20,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> Page:
    if limit > 100 and not admin:
        raise HTTPException(422, "limit must be 100 or less")
    return Page(limit, offset)


PageDep = Annotated[Page, Depends(get_page)]
app = FastAPI()


@app.get("/orders")
async def orders(page: PageDep):
    return page


c = TestClient(app)
print(c.get("/orders").json())  # -> {'limit': 20, 'offset': 0}
print(c.get("/orders?limit=300").status_code)  # -> 422
print(c.get("/orders?limit=300", headers={"X-Role": "admin"}).status_code)  # -> 200
```

The parameters `limit` and `offset` also appear in the OpenAPI schema of each endpoint that uses `PageDep`.

### Problem 2: The session that comes back to life

After an order is saved, a background task loads the order and sends an email. A developer changed the session to `scope="function"` to fix a pool problem. The emails still arrive. But the log now shows warnings about connections that were never returned to the pool. Why, and what is the right design?

```python
@app.post("/orders")
async def create(body: OrderIn, db: Db, tasks: BackgroundTasks):
    order = await save_order(db, body)
    tasks.add_task(send_receipt, db, order.id)
    return {"id": order.id}
```

#### Solution

The task runs after the response. With the function scope the session is closed **before** the response. You would expect an error, but a closed SQLAlchemy session can be used again: the first query silently takes a **new** connection. Nobody closes the session a second time, so this connection stays out of the pool until the garbage collector finds it.

Going back to the default scope hides the symptom and brings the old pool problem back.

The task must own its resources. Give it the **factory** and the id, not the session and not the object:

```python
async def send_receipt(factory: async_sessionmaker[AsyncSession], order_id: int):
    async with factory() as db:
        order = await db.get(Order, order_id)
        email = render_receipt(order)
    await mail.send(email)  # the connection is already free here


@app.post("/orders")
async def create(
    body: OrderIn, db: Db, factory: Factory, tasks: BackgroundTasks
):
    order = await save_order(db, body)
    tasks.add_task(send_receipt, factory, order.id)
    return {"id": order.id}
```

The function scope also helps here in another way: the commit is done before the task starts, so the task can see the order.

Then say what is still weak. If the process stops, the email is lost. An email that must arrive belongs in a job queue.

## Recap

- `Depends` builds a tree from signatures at start-up and solves it on each request.
- A dependency runs once per request and is shared. That gives everyone the same session.
- Code after `yield` runs after the response by default, so a failed commit is invisible to the client. Use `scope="function"` or commit inside the endpoint.
- After `except` in a `yield` dependency, always raise again.
- `scope="lifespan"` is for one object per process: engine, HTTP client, model. Never for a session.
- `max_concurrency` protects a weak resource, per process and without a timeout.
- Load a resource and check its owner in one dependency.
- Tests use `dependency_overrides` with a plain function without parameters, and clear it afterwards.
- `Depends` works only in requests. Keep it out of services, so workers can use them.
