---
title: FastAPI Fundamentals
summary: "How FastAPI turns a typed function into a validated, documented endpoint, what happens during one request, and how to lay out a first project."
level: core
tags: [fastapi, pydantic, openapi, routing, asgi]
checked: 2026-12-23
---

## Overview

A web designer who gets jobs through a freelance platform opens the browser's network tab on their own profile page. The JSON contains `"note": "often late, no big jobs"`. That note was for the staff only. The column was added last week, and nobody has touched this endpoint for a year:

```python
@app.get("/freelancers/{freelancer_id}")
async def get_freelancer(freelancer_id: int, session: SessionDep):
    return await session.get(Freelancer, freelancer_id)
```

The input is described with a type. The output is not. So FastAPI takes the database object and turns every loaded column into JSON, including one that didn't exist when the endpoint was written. An output model in the signature would have removed the note.

In FastAPI, the type hints do the work. FastAPI reads them, takes values from the request, converts and checks them, calls your function, turns the result into JSON, and writes the API documentation. It stands on two libraries:

- **Starlette** does the web part: routing, requests, responses, middleware, WebSockets.
- **Pydantic** does the data part: it checks input and creates JSON.

FastAPI connects them and adds dependency injection and the OpenAPI schema (a standard description of an API in JSON).

Beginners know the decorators. A stronger candidate can say what happens between the network and the function, when to write `def` or `async def`, and what the response model protects.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** normally Python ignores type hints at run time. FastAPI is different: it **reads** them when the app starts and builds the validation from them. Think of it as `Codable` or `json_serializable` for the whole request, plus the router, from one function signature.

## How it works under the hood

### At start-up: the signature becomes a plan

When Python runs `@app.get("/orders/{order_id}")`, FastAPI inspects the function once. For each parameter it decides where the value will come from, builds a validator, and stores this as a route. During a request it only follows the plan. That is why a wrong signature fails at start-up and not at the first call.

### Where each parameter comes from

| You write | Value comes from |
| --- | --- |
| Name appears in the path, `{order_id}` | Path |
| Simple type: `int`, `str`, `bool`, `datetime`, enum | Query string |
| Pydantic model, `list` or `dict` | JSON body |
| `Annotated[str, Header()]` or `Cookie()` | Header or cookie |
| `Annotated[Model, Query()]` | Query string, as a group |
| `Annotated[X, Depends(f)]` | The result of calling `f` |
| `Request`, `Response`, `BackgroundTasks` | The framework itself |

A parameter without a default is required. With a default it is optional.

### What Annotated means

`Annotated[int, Query(ge=1)]` is still an `int` for the editor and the type checker. The second part is extra information that Python keeps and FastAPI reads: take it from the query string, and it must be 1 or more.

You will see an older style in many tutorials: `limit: int = Query(20, ge=1)`. It works, but the default value is then a `Query` object and not `20`, so calling the function directly in a test gives a strange result. Use `Annotated`.

### One request, step by step

```mermaid
flowchart TD
  A["Uvicorn calls the app"] --> B["Middleware, going in"]
  B --> C["Router finds the path operation"]
  C --> D["Read the body"]
  D --> E["Run dependencies"]
  E --> F["Validate parameters and body"]
  F -->|invalid| X["422 response"]
  F -->|valid| G["Run your function"]
  G --> H["Validate and serialise the result"]
  H --> I["Middleware, going out"]
  I --> J["Background tasks, then yield clean-up"]
```

Details that come up in interviews:

- **Dependencies run before the endpoint's own parameters are validated.** So an authentication dependency can answer `401` before the client learns your field rules from a `422`. Only broken JSON gets its `422` earlier.
- **The body is read before the dependencies.** A large body is received even if the user turns out to be unknown. That is why you set a size limit, in the proxy or with `FastAPI(max_body_size=...)`.
- **The first matching route wins**, in the order you registered them.
- **Clean-up after `yield` in a dependency runs after the response is sent**, by default. The Dependency Injection topic explains how to change it.

### def or async def

This choice decides **where** your function runs:

| You write | It runs | Use it when |
| --- | --- | --- |
| `async def` | On the event loop | Everything slow inside is awaited |
| `def` | In a thread pool | You call blocking libraries |

Both are correct. The mistake is the mix: a blocking call inside `async def`. It stops the event loop, and with it every other request on that worker.

`def` has a limit too. The thread pool has 40 threads per process by default, so the 41st slow request waits. If you are not sure whether a library blocks, `def` is the safer choice.

### The response model is a filter

The return type (or `response_model=`) does three things:

1. It **removes** fields that are not in the model, such as a password hash.
2. It **checks** your output. If your code returns wrong data, the client gets a `500`, because this is a server bug and not the client's fault.
3. It **documents** the output, so client code can be generated.

If you return a `Response` object yourself, FastAPI sends it as it is, with no filter and no check.

### OpenAPI: the contract for free

FastAPI builds a schema from your routes and serves it at `/openapi.json`, with a test page at `/docs`. For a mobile team the schema is the valuable part. You can generate Swift, Kotlin or Dart clients from it, and a CI job can compare two versions to find a breaking change.

## Code examples

### A first app: path, query and body

```python
from datetime import datetime, timezone
from decimal import Decimal
from typing import Annotated

from fastapi import FastAPI, HTTPException, Path, Query, Response, status
from fastapi.testclient import TestClient
from pydantic import BaseModel, Field

app = FastAPI(title="Shop API")


class ProductIn(BaseModel):
    name: Annotated[str, Field(min_length=1, max_length=80)]
    price: Annotated[Decimal, Field(gt=0, decimal_places=2)]


class ProductOut(ProductIn):
    id: int
    created_at: datetime


db: dict[int, dict] = {}  # stands in for a real database
```

There are two models on purpose. The client may not choose `id` or `created_at`, so they are not in the input model. Now create and read:

```python
@app.post("/products", status_code=status.HTTP_201_CREATED)
def create_product(body: ProductIn, response: Response) -> ProductOut:
    product_id = len(db) + 1
    db[product_id] = body.model_dump() | {
        "id": product_id,
        "created_at": datetime.now(timezone.utc),
        "supplier_cost": Decimal("1.00"),  # internal, must not leak
    }
    response.headers["Location"] = f"/products/{product_id}"
    return ProductOut(**db[product_id])


@app.get("/products/{product_id}", response_model=ProductOut)
def read_product(product_id: Annotated[int, Path(ge=1)]):
    if product_id not in db:
        raise HTTPException(status_code=404, detail="Product not found")
    return db[product_id]  # a dict with too much in it


client = TestClient(app)
r = client.post("/products", json={"name": "Tea", "price": "4.50"})
print(r.status_code, r.headers["location"])  # -> 201 /products/1
found = client.get("/products/1").json()
print(sorted(found))  # -> ['created_at', 'id', 'name', 'price']
```

`supplier_cost` was in the stored dict, but the response model removed it.

### What the client sees when validation fails

All problems come back in one response, with the place of each one in `loc`:

```python
r = client.post("/products", json={"name": "", "price": "-1"})
print(r.status_code)
for error in r.json()["detail"]:
    print(error["loc"], error["msg"])
```

```text
422
['body', 'name'] String should have at least 1 character
['body', 'price'] Input should be greater than 0
```

### Query parameters as a model

A list endpoint often has many filters. Group them in one model, and use it again in other endpoints:

```python
from typing import Annotated, Literal

from fastapi import FastAPI, Header, Query
from fastapi.testclient import TestClient
from pydantic import BaseModel, Field

app = FastAPI()


class OrderFilter(BaseModel):
    model_config = {"extra": "forbid"}  # a spelling mistake becomes a 422

    status: Literal["paid", "sent", "done"] | None = None
    limit: int = Field(20, ge=1, le=100)
    tags: list[str] = []


@app.get("/orders")
async def list_orders(
    filters: Annotated[OrderFilter, Query()],
    app_version: Annotated[str | None, Header()] = None,
):
    return {"filters": filters, "app_version": app_version}


client = TestClient(app)
r = client.get("/orders?status=paid&tags=a&tags=b", headers={"App-Version": "7.2"})
print(r.json()["filters"])  # -> {'status': 'paid', 'limit': 20, 'tags': ['a', 'b']}
print(r.json()["app_version"])                      # -> 7.2
print(client.get("/orders?limit=500").status_code)  # -> 422
print(client.get("/orders?limt=5").status_code)     # -> 422
```

The parameter `app_version` matches the header `App-Version`: FastAPI changes underscores to hyphens, and header names ignore case.

### Seeing the difference between def and async def

Three endpoints wait for 0.2 seconds. We send five requests to each at the same time:

```python
import asyncio
import time

import httpx
from fastapi import FastAPI

app = FastAPI()


@app.get("/blocked")
async def blocked():
    time.sleep(0.2)  # wrong: holds the event loop


@app.get("/threads")
def threads():
    time.sleep(0.2)  # fine: runs in the thread pool


@app.get("/awaited")
async def awaited():
    await asyncio.sleep(0.2)  # fine: gives the loop back


async def main():
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://t") as c:
        for path in ("/blocked", "/threads", "/awaited"):
            start = time.perf_counter()
            await asyncio.gather(*(c.get(path) for _ in range(5)))
            print(path, f"{time.perf_counter() - start:.1f} s")


asyncio.run(main())
```

```text
/blocked 1.0 s
/threads 0.2 s
/awaited 0.2 s
```

### Routers: splitting the app

An `APIRouter` is a group of routes with a common prefix, tags and dependencies. Each feature has its own:

```python
from typing import Annotated

from fastapi import APIRouter, Depends, FastAPI, Header, HTTPException
from fastapi.testclient import TestClient


def require_token(authorization: Annotated[str | None, Header()] = None) -> None:
    if authorization != "Bearer secret":  # a real app checks a signed token
        raise HTTPException(401, "Not authenticated")


orders = APIRouter(
    prefix="/orders", tags=["orders"], dependencies=[Depends(require_token)]
)


@orders.get("/{order_id}")
async def read_order(order_id: int):
    return {"id": order_id}


app = FastAPI()
app.include_router(orders, prefix="/v1")

client = TestClient(app)
auth = {"Authorization": "Bearer secret"}
print(client.get("/v1/orders/7").status_code)          # -> 401
print(client.get("/v1/orders/x").status_code)          # -> 401
print(client.get("/v1/orders/7", headers=auth).json())  # -> {'id': 7}
```

The second call has a bad id **and** no token. It gets `401`, because dependencies run first.

### A project skeleton

One `main.py` is fine for ten endpoints. After that, group files by feature:

```text
app/
  main.py          creates the app, includes routers
  config.py        settings from environment variables
  db.py            engine and session dependency
  orders/
    router.py      HTTP only: parameters, status codes
    schemas.py     Pydantic models for input and output
    service.py     business rules, no FastAPI imports
    models.py      SQLAlchemy models
  users/
    ...
tests/
```

A small factory function creates the app. Tests can then build a fresh one with other settings:

```python
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app.db import engine
from app.orders.router import router as orders_router


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    yield                   # the app serves requests here
    await engine.dispose()  # runs once at shutdown


def create_app() -> FastAPI:
    app = FastAPI(title="Shop API", lifespan=lifespan)
    app.include_router(orders_router, prefix="/v1")
    return app


app = create_app()
```

Start it with `uvicorn app.main:app`, or `fastapi dev` while you develop.

## Pitfalls and interview traps

> [!TRAP]
> **Blocking inside `async def`.** `requests.get`, `time.sleep`, a synchronous SQLAlchemy session or a heavy loop stops all requests of the worker. There is no error message, only slow answers under load.

> [!TRAP]
> **`tags: list[str] = []` in a `GET`.** Without `Query()`, FastAPI reads a list from the **body**. The query string is ignored without any error, and you always get the default. Write `Annotated[list[str], Query()]`.

> [!TRAP]
> **Returning database objects without a response model.** Everything that can become JSON goes out, including `password_hash`. It also ties your public API to your table columns. Always declare an output model.

> [!TRAP]
> **`/users/{user_id}` before `/users/me`.** The first match wins, so `me` is taken as an id and the client gets a `422`. Put fixed paths first.

> [!TRAP]
> **`BackgroundTasks` for important work.** The task runs in the same process after the response. If the process restarts, the task is lost, with no retry. Use a queue for emails about money and similar work.

> [!WARNING]
> A JSON request without a `Content-Type` header is rejected with `422` since FastAPI 0.132. The body is then treated as plain bytes. Most HTTP clients set the header when you use their JSON option, but a hand-made request may not.

## Interview questions

### Q1. What is FastAPI, and what does it give you over plain Starlette?

FastAPI is a framework for APIs, built on Starlette for the web part and Pydantic for the data part. It is an ASGI app, so a server such as Uvicorn runs it.

Starlette gives me routing, requests, responses and middleware. With only that, I would read the JSON body by hand, check every field, and write the documentation separately.

FastAPI reads my function signature instead. From the type hints it does the parsing, conversion, validation, error messages and OpenAPI schema. It also adds dependency injection, which I use for the database session and the current user.

The main benefit is that one definition does everything. The code, the validation and the documentation can't disagree, because they come from the same place.

### Q2. How does FastAPI know if a parameter is a path, query or body value?

It uses simple rules when the app starts. If the name is in the path template, it is a path parameter. If the type is simple, like `int`, `str`, `bool` or an enum, it is a query parameter. If it is a Pydantic model, a dict or a list, it is the JSON body.

I can say it explicitly with `Annotated`, for example `Annotated[str, Header()]` or `Annotated[list[str], Query()]`. A list in the query string needs this, or it is read from the body.

With one body model, the model is the whole JSON object. With two body parameters, FastAPI expects one object with a key for each parameter name. Adding a second one to an existing endpoint therefore changes the format and breaks old clients.

### Q3. When do you use def and when async def for an endpoint?

I use `async def` when everything slow inside can be awaited: asyncpg or async SQLAlchemy, `httpx.AsyncClient`, async Redis. The function runs on the event loop.

I use plain `def` when I call blocking code, such as a synchronous database session or an SDK without async support. FastAPI then runs the function in a thread pool, so the loop stays free.

The dangerous case is `async def` with a blocking call inside. It freezes all requests on that worker.

`async def` doesn't make one request faster. It lets one process handle more requests that are waiting. For CPU-heavy work neither helps: threads share the GIL, so I would use a process pool or a background worker.

### Q4. What does this print?

```python
from fastapi import FastAPI
from fastapi.testclient import TestClient

app = FastAPI()


@app.get("/users/{user_id}")
async def by_id(user_id: int):
    return {"id": user_id}


@app.get("/users/me")
async def me():
    return {"id": "me"}


r = TestClient(app).get("/users/me")
print(r.status_code)  # -> 422
```

It prints `422`. Routes are checked in the order they were added, and `/users/{user_id}` matches `/users/me` first. Then `me` can't become an `int`, so validation fails. FastAPI does not go back and try the next route.

The fix is to put `/users/me` above. If `user_id` were a `str`, the result would be worse: no error, just a search for a user called "me".

### Q5. Why do you create separate models for input and output?

Because the client and the server own different fields. The client sends a name and a password. The server decides the id, the role and the creation time, and must never return the password hash.

With one shared model there are two risks. On input, a client could send `"is_admin": true` and I might save it. This is called **mass assignment**. On output, a new internal column can appear in the public API without anyone noticing.

So I normally have three: create, update with optional fields, and read. A small base class can hold the common fields.

It is some duplication, and I accept it. The API contract and the database table change for different reasons and at different speeds.

### Q6. What exactly does the response model do, and what does it cost?

It validates what I return, removes fields that are not declared, serialises the result to JSON, and documents the output.

If my data doesn't fit the model, the client gets a `500` and I get a `ResponseValidationError` in the logs. That is right, since the client did nothing wrong.

The cost is an extra validation pass. For normal objects it is small, because Pydantic's core is written in Rust, and since FastAPI 0.130 it writes the JSON bytes directly. That is also why `ORJSONResponse` is now deprecated.

For a list with tens of thousands of items the cost is real. First I would ask why we don't page it. If it is really needed, I stream it, or return a `Response` with JSON that I built myself, knowing that I then lose the filter.

### Q7. Walk me through the life of a request in FastAPI.

Uvicorn parses the HTTP bytes and calls the app through ASGI. The request goes through the middleware from the outside in. The router finds the first route that matches the path and method.

Then the route handler reads the body and parses the JSON. It runs the dependencies, such as the database session and the current user. It validates path, query, headers and body, and collects all errors. If there are any, the client gets a `422` and my function is never called.

If all is good, my function runs, on the event loop for `async def` or in the thread pool for `def`. The result goes through the response model and becomes JSON. The response travels back out through the middleware.

After the response is sent, background tasks run, and then dependencies with `yield` do their clean-up.

### Q8. What is wrong with this code?

```python
@app.get("/users/{user_id}")
async def get_user(user_id: int):
    user = session.execute(select(User).where(User.id == user_id)).scalar_one()
    return user
```

I see four problems.

The session is synchronous inside `async def`, so every query blocks the event loop. Either use an async session with `await`, or make the function a plain `def`.

The session is global. All requests share it, so one request can see or roll back the changes of another. It should come from a dependency that creates one session per request.

A missing user gives a `500`, because `scalar_one` raises an exception when there is no row. I would use `scalar_one_or_none` and raise a `404`.

And there is no response model, so columns such as `password_hash` can leave the server. I would add `response_model=UserOut`. There is also no check that the caller may see this user.

### Q9. How does validation behave, and would you change the default error format?

FastAPI collects all validation errors and returns `422` with a list. Each item has a `type`, a `loc` such as `["body", "address", "city"]`, a message and the input value. By default Pydantic converts sensible values: the text `"5"` becomes the number 5.

I usually change the format, for two reasons. Our other errors have one shape with a stable `code`, and mobile clients should not need a second parser for validation errors. And the default includes the input, so a rejected password could end up in a client log.

I register an exception handler for `RequestValidationError` and map the list to our format: field path, code, message. I keep `422` as the status.

I would do this before the first public release, because later it is a breaking change.

### Q10. How do you organise a FastAPI project as it grows?

I start with one file and split when it hurts, usually by feature: `orders`, `users`, `payments`. Each folder has its router, schemas, service and database models. When I work on orders, everything is in one place.

The rule inside a feature is that the router knows HTTP and the service knows the business. The service doesn't import FastAPI. It raises its own errors, such as `OrderAlreadySent`, and a handler maps them to a status code. Then I can call the same service from a worker or a script and test it without HTTP.

`main.py` stays small: create the app, add middleware, include the routers.

I would not begin with many layers. For a small CRUD service, a router that uses the session directly is easier to read. I add a layer when there is a rule to protect.

### Q11. How do you use the OpenAPI schema with mobile teams?

I treat it as the contract. CI exports the schema on each pull request and compares it with the main branch. Removing a field or making an optional input required fails the build, unless someone approves it.

From the schema we can generate the Swift, Kotlin or Dart models and client. For this I set clear operation ids, because the default is built from the function name and path, like `read_order_v1_orders__order_id__get`, and that becomes an ugly method name. FastAPI has `generate_unique_id_function` for this.

Generated code needs care. A new enum value on the server can crash a strict client, so we agree that unknown values must be handled.

In production I consider hiding `/docs` for a private API with `openapi_url=None`. It is not real security, but it gives away less.

### Q12. An endpoint returns SQLAlchemy objects through a response model. It is slow, and sometimes raises an error in the async version. What is happening?

The response model reads the attributes of each object. If the model includes a relationship, such as `order.items`, reading it can start a query. With 50 orders, that is 50 extra queries. This is the N+1 problem, hidden in serialisation, so the endpoint code looks clean.

With an async session the same access fails with `MissingGreenlet`, because a lazy load would need an `await`, and reading an attribute can't do that.

The fix is to load what the response needs in the query, for example `options(selectinload(Order.items))`. I also like to set `lazy="raise"` on relationships, so that a forgotten load fails in tests instead of being slow in production.

The general lesson: the response model decides what gets loaded, so design the query and the output model together.

> [!SENIOR]
> Add how you would keep it fixed: a test that counts the queries of the list endpoint, so that a new nested field in the output model can't bring N+1 back.

### Q13. One endpoint is slow, and suddenly all endpoints of the service are slow. How do you investigate?

This pattern means that a shared resource is used up. In FastAPI I check three.

The event loop: someone calls blocking code or heavy CPU work in an `async def`. I look with `py-spy dump` on the worker. If the main thread is inside `requests` or a big JSON loop, that is it.

The thread pool: 40 slow `def` endpoints fill it. After that, every other `def` endpoint **and** every `def` dependency waits, while pure async endpoints stay fast. That difference is a good clue.

The database pool: slow queries hold all connections, and other requests wait for one, then fail with a pool timeout.

As first aid I put a timeout on the slow call, or switch the feature off. Then I fix the cause: an async client, a separate limit for the slow dependency, or moving the work to a background job. After that I add metrics for loop delay and pool wait time.

> [!SENIOR]
> Naming the shared resources before naming a fix is what makes this a senior answer. It also shows why one slow dependency needs its own limit: a failure in one feature should not take down the others.

### Q14. FastAPI is still on version 0.x. Would you choose it for a company's main backend?

Yes for an API-first service, with my eyes open. It is widely used in production, it is typed, the documentation comes for free, and it is strong at async work such as streaming from AI models.

The 0.x number has a practical meaning. A new minor version may contain breaking changes, and recent ones did. So I pin the exact version with a lock file, read the release notes, upgrade often in small steps, and rely on tests that call the real endpoints.

I would also say what it doesn't give: no ORM, no admin, no user system, no migrations. For a content or back-office product with many forms, Django gives that on day one and saves months.

To lower the risk, I keep business logic free of FastAPI imports. If we ever change framework, the routers are rewritten and the services stay.

## Problem solving

### Problem 1: Build a small to-do API

Create `POST /todos`, `GET /todos` with an optional `done` filter, and `PATCH /todos/{id}`. Rules: a title has 1 to 100 characters, a `PATCH` changes only the fields that were sent, an unknown id gives `404`, and an unknown field gives `422`.

#### Solution

The models first. The update model has every field optional, and `exclude_unset` later tells which ones the client really sent:

```python
from typing import Annotated

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from pydantic import BaseModel, ConfigDict, Field

Title = Annotated[str, Field(min_length=1, max_length=100)]


class TodoCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: Title


class TodoUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: Title = ""  # the default only means "not sent"
    done: bool = False


class Todo(BaseModel):
    id: int
    title: str
    done: bool = False
```

`title` is not `str | None`, so an explicit `null` is an error. A title can be changed but not removed. Now the endpoints:

```python
app = FastAPI()
todos: dict[int, Todo] = {}


@app.post("/todos", status_code=201)
async def create(body: TodoCreate) -> Todo:
    todo = Todo(id=len(todos) + 1, title=body.title)
    todos[todo.id] = todo
    return todo


@app.get("/todos")
async def list_todos(done: bool | None = None) -> list[Todo]:
    return [t for t in todos.values() if done is None or t.done == done]


@app.patch("/todos/{todo_id}")
async def update(todo_id: int, body: TodoUpdate) -> Todo:
    if todo_id not in todos:
        raise HTTPException(404, "Todo not found")
    changes = body.model_dump(exclude_unset=True)
    todos[todo_id] = todos[todo_id].model_copy(update=changes)
    return todos[todo_id]
```

And a check of each rule:

```python
c = TestClient(app)
c.post("/todos", json={"title": "Buy tea"})
print(c.patch("/todos/1", json={"done": True}).json())
print(len(c.get("/todos?done=false").json()))
print(c.patch("/todos/1", json={"title": None}).status_code)
print(c.patch("/todos/1", json={"dnoe": True}).status_code)
print(c.patch("/todos/9", json={"done": True}).status_code)
```

```text
{'id': 1, 'title': 'Buy tea', 'done': True}
0
422
422
404
```

In an interview, say what is missing: the dict works only with one worker, the ids are not safe after a delete, and the list needs paging.

### Problem 2: Find the reason for the empty filter

A mobile developer reports: "`GET /search?colour=red&colour=blue` returns everything, as if there were no filter." The server shows no error. Find and fix it.

```python
from typing import Annotated

from fastapi import FastAPI, Query
from fastapi.testclient import TestClient

app = FastAPI()


@app.get("/search")
async def search(colour: list[str] = []):
    return {"filter": colour}


client = TestClient(app)
url = "/search?colour=red&colour=blue"
print(client.get(url).json())  # -> {'filter': []}
```

#### Solution

`list[str]` is not a simple type, so FastAPI reads it from the JSON body. A `GET` normally has no body, so the default is used. The page at `/docs` shows this: the endpoint has a request body and no query parameter.

```python
@app.get("/v2/search")
async def search_v2(colour: Annotated[list[str] | None, Query()] = None):
    return {"filter": colour or []}


print(client.get("/v2" + url).json())  # -> {'filter': ['red', 'blue']}
```

To stop it from coming back, set `extra="forbid"` on a query model. Then a parameter that nobody reads gives a clear `422` instead of a wrong result.

## Recap

- FastAPI is Starlette (web) plus Pydantic (data), connected by your function signature.
- Path names, simple types and models decide where each value comes from. Use `Annotated` to be explicit.
- Order in a request: middleware, route, read body, dependencies, validation, function, response model.
- `async def` runs on the event loop, `def` in a pool of 40 threads. Never block inside `async def`.
- The response model filters, checks and documents the output. Always declare one.
- Bad input gives `422`. Bad output is your bug and gives `500`.
- The first matching route wins, so fixed paths come before paths with parameters.
- Routers keep HTTP, services keep the rules, and `main.py` only connects them.
- The OpenAPI schema is the contract with the mobile team: compare it in CI.
