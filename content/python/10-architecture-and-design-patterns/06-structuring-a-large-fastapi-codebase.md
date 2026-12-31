---
title: Structuring a Large FastAPI Codebase
summary: "How to organise a FastAPI project that many people change: packages by feature, public modules, import rules in CI, wiring by hand or with a container, settings, and the way out of one big main.py."
level: senior
tags: [python, fastapi, architecture, project-structure, import-linter, dependency-injection]
checked: 2026-12-23
---

## Overview

FastAPI doesn't tell you where files go. The tutorial has one `main.py`, and that is right for ten endpoints. With 200 endpoints and eight developers, every change touches the same files, and nobody knows what a change can break.

A good structure answers three questions without a meeting:

1. Where does new code go?
2. What may this code import?
3. Where are the real objects created: engine, mail client, services?

Interviewers ask this to see if you have worked on a codebase that grew. They don't look for one correct folder tree. They want your rules, your reasons, and how you would get there from a messy start.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** a feature package is like a feature module in a modular app. The big difference: a Swift package or a Gradle module has `internal`, and the compiler enforces it. In Python every module can import every other module. A leading underscore is only a polite request, so you need a tool in CI.

## How to organise it

### By layer or by feature

```text
by layer                by feature
shop/                   shop/
  routers/                orders/
    orders.py               router.py
    payments.py             service.py
  services/                 models.py
    orders.py             payments/
    payments.py             router.py
  models/                   service.py
    orders.py               models.py
    payments.py           core/
```

**By layer** is easy at the start, because everyone knows where a router goes. But one feature is spread over four folders, and any service can use any model.

**By feature** puts everything about orders in one place. A pull request stays in one folder, a team can own it, and it can be deleted or moved as a unit. For a large codebase, this is the usual answer.

The layers don't disappear. They are now files *inside* each feature.

### Inside a feature package

| File | Contains |
| --- | --- |
| `router.py` | Endpoints |
| `schemas.py` | Pydantic models of the HTTP API |
| `service.py` | Use cases and transactions |
| `models.py` | SQLAlchemy models |
| `public.py` | What other features may use |

Create a file when you need it. A feature with two endpoints may have only `router.py` and `models.py`. When `service.py` grows over some hundred lines, split it by use case: `services/refund.py`.

### The public module

Features need each other. Orders must know the price of a product. Without a rule, the orders code imports `catalogue.models` and runs its own queries. Later the catalogue team renames a column, and orders breaks.

So each feature has one door. Other features import only `public.py`:

```python
# shop/catalogue/public.py
from collections.abc import Collection
from dataclasses import dataclass
from sqlalchemy.orm import Session

@dataclass(frozen=True)
class ProductInfo:
    id: int
    name: str
    price_cents: int

def get_products(
    session: Session, ids: Collection[int]
) -> dict[int, ProductInfo]:
    ...
```

Two details make this work well:

- It returns **small frozen dataclasses**, not ORM models. A caller can't change a product by accident, or trigger lazy loading.
- It takes **many ids at once**. With `get_product(id)` only, every caller would write a loop, which is an N+1 problem.

### Direction, and how to break a cycle

Draw the features with arrows for "imports". The picture must not have a circle.

```mermaid
flowchart TD
  M["main.py"] --> O["orders"]
  M --> P["payments"]
  O --> C["catalogue"]
  O --> P
  C --> K["core"]
  P --> K
```

When payments suddenly needs orders, for example to mark an order as paid, you have three ways out:

- **Pass it in or return it.** Payments returns a result, and orders updates itself.
- **Publish an event.** Payments says `PaymentReceived`, and orders listens. Payments doesn't know who reacts.
- **Move it up.** A third module, such as `checkout`, imports both and coordinates.

An import inside a function hides the error message, but the cycle is still there. And if two features always change together, they may be one feature.

### The core package

`core/` holds technical things that every feature uses: the database base class, settings, logging, the error base class, authentication helpers.

Some teams call the shared *business* types, such as `Money` or `UserId`, a **shared kernel**. Keep both very small. Everything depends on them, so each change there can touch every feature.

The rule: `core` never imports a feature. And a file named `utils.py` or `common.py` is where structure goes to die. Name modules by what they do: `money.py`, `clock.py`.

### Settings

Settings come from environment variables through one `BaseSettings` class, which checks them at start-up. The Configuration and Secrets topic shows the class itself. In a large codebase, three habits matter:

- Read the environment in **one** place. No `os.environ` in feature code.
- Build the object at start-up, not when a module is imported. Otherwise tests and scripts need all variables only to import a file.
- Give a service only the **values** it needs, such as `mail_host`, not the entire settings object.

### Wiring: by hand or with a container

**Wiring** means creating the real objects and connecting them. There are three tools for it.

| Tool | Good for | Limit |
| --- | --- | --- |
| `Depends` | Things of one request | Works only in FastAPI |
| Plain functions | App-wide objects, workers, CLI | You write them |
| A container library | Large object graphs | Another concept to learn |

Most teams need only the first two. Plain functions build the engine and the clients once. `Depends` hands them to endpoints.

### One codebase, several programs

A large service is rarely only an API. It also has a queue worker, scheduled jobs and admin commands. They should share the same package and the same Docker image, and differ only in the start command:

```text
uvicorn --factory shop.main:create_app       the API
python -m shop.worker                        the queue worker
python -m shop.cli rebuild-search            an admin command
```

This works only if services don't depend on HTTP. If you have several *deployable* services in one repository, that is a monorepo. The Project Layout, Packaging and Publishing topic covers it with uv workspaces.

## Code examples

### Rules that CI can check

**import-linter** reads all imports and compares them with your contracts. The example creates a tiny project on disk, so you can run it. First the contracts:

```python
CONTRACTS = """
[tool.importlinter]
root_package = "shop"
include_external_packages = true

[[tool.importlinter.contracts]]
name = "Main, then features, then core"
type = "layers"
layers = ["shop.main", "shop.orders", "shop.payments", "shop.core"]

[[tool.importlinter.contracts]]
name = "Payments has one door"
type = "protected"
protected_modules = ["shop.payments.models", "shop.payments.service"]
allowed_importers = ["shop.payments"]

[[tool.importlinter.contracts]]
name = "Services do not know the web framework"
type = "forbidden"
source_modules = ["shop.*.service"]
forbidden_modules = ["fastapi"]
"""
```

- `layers`: a higher line may import a lower one, never the reverse.
- `protected`: only the listed importers may use these modules. This is the `internal` that Python lacks.
- `forbidden`: these modules must not reach that package, not even through a third module.

Now a project where orders uses the payments model directly:

```python
import os, subprocess, sys
from pathlib import Path

FILES = {
    "shop/core/__init__.py": "",
    "shop/main.py": "import shop.orders.service",
    "shop/orders/service.py": "from shop.payments.models import Payment",
    "shop/payments/public.py": "from shop.payments import service",
    "shop/payments/service.py": "from shop.payments import models",
    "shop/payments/models.py": "class Payment: ...",
    "pyproject.toml": CONTRACTS,
}
for name, text in FILES.items():
    path = Path(name)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
for folder in ("shop", "shop/orders", "shop/payments"):
    Path(folder, "__init__.py").touch()

tool = Path(sys.executable).with_name("lint-imports")
result = subprocess.run(
    [tool, "--no-logo", "--no-cache"],
    capture_output=True, text=True, env=os.environ | {"PYTHONPATH": "."},
)
for line in result.stdout.splitlines():
    if line.endswith(("KEPT", "BROKEN")) or line.startswith("- "):
        print(line)
print("exit code", result.returncode)
```

```text
Main, then features, then core KEPT
Payments has one door BROKEN
Services do not know the web framework KEPT
- shop.orders.service -> shop.payments.models (l.1)
exit code 1
```

The exit code stops the CI job. The fix is to import `shop.payments.public` instead.

In an old codebase, list today's violations under `ignored_imports` in the contract. New ones fail at once, and the list gets shorter over time.

### Wiring by hand

First the settings and the long-lived objects. One function builds them, and nothing happens at import time.

```python
# shop/bootstrap.py
from dataclasses import dataclass
from pydantic_settings import BaseSettings
from sqlalchemy import Engine, create_engine
from sqlalchemy.orm import Session, sessionmaker

class Settings(BaseSettings):
    database_url: str
    mail_host: str = "localhost"

class Mailer:
    def __init__(self, host: str) -> None:
        self.host = host

    def send(self, to: str, text: str) -> None:
        print(f"[{self.host}] to {to}: {text}")

@dataclass(frozen=True)
class Resources:
    engine: Engine
    session: sessionmaker[Session]
    mailer: Mailer

def build_resources(settings: Settings) -> Resources:
    engine = create_engine(settings.database_url)
    return Resources(engine, sessionmaker(engine), Mailer(settings.mail_host))
```

A feature module has its service and its router. The small provider function connects the two worlds.

```python
# shop/invites/service.py and router.py
from typing import Annotated
from fastapi import APIRouter, Body, Depends, Request

class InviteService:
    def __init__(self, mailer: Mailer) -> None:
        self._mailer = mailer

    def invite(self, email: str) -> None:
        self._mailer.send(email, "please join")

def get_invites(request: Request) -> InviteService:
    resources: Resources = request.app.state.resources
    return InviteService(resources.mailer)

router = APIRouter(prefix="/invites", tags=["invites"])

@router.post("", status_code=202)
def create_invite(
    email: Annotated[str, Body(embed=True)],
    service: Annotated[InviteService, Depends(get_invites)],
) -> dict[str, str]:
    service.invite(email)
    return {"status": "sent"}
```

`main.py` only assembles. A function that builds the app is called an **app factory**. Each test can build its own app with its own settings.

```python
# shop/main.py
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from fastapi import FastAPI

def create_app(settings: Settings | None = None) -> FastAPI:
    resources = build_resources(settings or Settings())

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        yield
        resources.engine.dispose()

    app = FastAPI(lifespan=lifespan)
    app.state.resources = resources
    for feature_router in (router,):        # one line for each feature
        app.include_router(feature_router)
    return app
```

The API and a worker now use the same parts:

```python
from fastapi.testclient import TestClient

settings = Settings(
    database_url="postgresql+psycopg://localhost/demo", mail_host="mail.test"
)
with TestClient(create_app(settings)) as client:
    client.post("/invites", json={"email": "sam@example.com"})

def run_job(settings: Settings, email: str) -> None:      # shop/worker.py
    resources = build_resources(settings)
    InviteService(resources.mailer).invite(email)

run_job(settings, "kim@example.com")
```

```text
[mail.test] to sam@example.com: please join
[mail.test] to kim@example.com: please join
```

No database is needed here, because `create_engine` doesn't connect until the first query.

### The same idea with a container

`dependency-injector` is one of the known container libraries. You declare *how* to build each object, and it creates them on demand.

```python
from dependency_injector import containers, providers

class Mailer:
    def __init__(self, host: str) -> None:
        self.host = host

class InviteService:
    def __init__(self, mailer: Mailer) -> None:
        self.mailer = mailer

class Container(containers.DeclarativeContainer):
    config = providers.Configuration()
    mailer = providers.Singleton(Mailer, host=config.mail_host)
    invites = providers.Factory(InviteService, mailer=mailer)

box = Container()
box.config.from_dict({"mail_host": "mail.example.com"})
first, second = box.invites(), box.invites()
print(first is second, first.mailer is second.mailer)  # -> False True

unconfigured = Container()
print(unconfigured.invites().mailer.host)              # -> None
```

`Singleton` gives one shared object, and `Factory` gives a new one each time. The last line shows the usual price: a mistake in the wiring is not visible to the type checker. Here the missing setting silently becomes `None`.

### From one main.py to features

You can't stop feature work for a month. Go in small steps, and each one can be merged alone.

```mermaid
flowchart TD
  A["1. Tests through HTTP"] --> B["2. Move settings and engine to core"]
  B --> C["3. One APIRouter for each feature"]
  C --> D["4. Move rules into services"]
  D --> E["5. Add public.py, stop direct imports"]
  E --> F["6. Turn on import-linter in CI"]
```

Step 3 is mostly cut and paste. The URL stays the same:

```diff
-@app.get("/orders/{order_id}")
+router = APIRouter(prefix="/orders", tags=["orders"])
+
+@router.get("/{order_id}")
 def read_order(order_id: int, db: Db) -> OrderOut:
     ...
```

To prove that nothing changed, save `app.openapi()` as JSON before and after, and compare. Database tables don't move in any of these steps.

## Pitfalls and interview traps

> [!TRAP]
> **Models that nobody imported.** SQLAlchemy knows a table only after its module was imported. If Alembic's `env.py` misses one feature, autogenerate thinks that table was removed and writes `drop_table`. Keep one `all_models.py` that imports every `models.py`.

> [!TRAP]
> **Work at import time.** `engine = create_engine(os.environ["DB"])` at the top of a module runs when anything imports it. Tests, scripts and `--help` then need a full environment.

> [!TRAP]
> **`core` that knows the business.** When `core/helpers.py` imports `Order`, everything depends on orders. Move that code into the feature.

> [!TRAP]
> **Logic in `__init__.py`.** Importing `shop.orders.schemas` first runs `shop/orders/__init__.py`. If that file imports the router and services, you get slow imports and strange cycles. Keep it empty.

## Interview questions

### Q1. How do you structure a large FastAPI project?

By feature. Each business area, such as orders or payments, is a package with its own router, service, models and schemas. `main.py` only assembles the app, and a small `core` package has settings, database set-up and logging.

The most important part isn't the folders but the rules between them. A feature may use another one only through its public module, and `core` never imports a feature. I check both with import-linter in CI.

I don't start like that for a small service. With ten endpoints, a flat layout by layer is fine. I change when I see clear business areas, or when two teams start to edit the same files.

### Q2. What are the advantages of package by feature over package by layer?

Things that change together are together. When I add a refund, I work in one folder, and the reviewer sees the whole story there. A team can own a folder. And if we ever extract the feature into its own service, we can see what it depends on.

By layer has one real advantage: everybody understands it on the first day. For a small app that's enough.

Its problem is that it hides the coupling. In a `services` folder with 40 files, nothing shows that shipping uses three internal functions of payments.

By feature has a weak point too: some code belongs to two features, and the team must decide who owns it.

### Q3. How may one feature use another?

Through its public module, which has a few functions and small dataclasses. The caller never imports the other feature's models, and never writes queries on its tables.

For reads, I offer functions that take many ids, so that callers don't create N+1 queries.

For writes that must succeed together, the caller can pass its session, for example `stock.reserve(session, items)`. Both changes are then in one transaction. This is a big advantage of living in one process, and I use it where the business needs it.

For reactions, such as "send an email when the order is paid", I publish an event. Then the orders feature doesn't know the notification feature at all.

### Q4. What belongs in a shared or core package?

Technical things that are stable and used by almost everyone: the SQLAlchemy base class, settings, logging, error base classes, pagination helpers, authentication. A few business value types, like money, can be shared too.

My test is: does this code know a business rule of one feature? Then it stays in that feature, even if two others use it.

I also accept some duplication. Two features with a similar ten-line function are often better than one shared function with three flags. They look the same today, but they change for different reasons.

### Q5. What does this print, and why does it matter for migrations?

```python
from pathlib import Path

Path("db.py").write_text("""
from sqlalchemy.orm import DeclarativeBase
class Base(DeclarativeBase): ...
""")
Path("payment_models.py").write_text("""
from sqlalchemy.orm import Mapped, mapped_column
from db import Base
class Payment(Base):
    __tablename__ = "payments"
    id: Mapped[int] = mapped_column(primary_key=True)
""")

from db import Base
print(list(Base.metadata.tables))  # -> []
import payment_models
print(list(Base.metadata.tables))  # -> ['payments']
```

First an empty list, then `['payments']`. The class statement registers the table, and that code runs only when the module is imported.

Alembic compares `Base.metadata` with the real database. If `env.py` imports only `Base`, the metadata is empty. Then autogenerate believes that all tables should be dropped. With packages by feature, it's easy to forget one.

So I keep one module that imports all models, and `env.py` imports that. A test can check that every `models.py` in the project is listed. And a person reads every generated migration.

### Q6. What is wrong with this module?

```python
# shop/core/db.py
from shop.orders.models import Order
from shop.core.settings import Settings

engine = create_engine(Settings().database_url)

def count_open_orders(session: Session) -> int:
    return session.scalar(
        select(func.count()).where(Order.status == "open")
    ) or 0
```

The direction is wrong. `core` imports a feature, and `orders.models` certainly imports the base class from `core`. That is a circular import, or it will be one soon. `count_open_orders` belongs in the orders package.

The second problem is the engine. It is created when the module is imported, and `Settings()` fails if a variable is missing. So a unit test that only needs a helper from here must have a database URL.

I'd build the engine in one function that runs at start-up, and pass it on. The module then has no side effects.

### Q7. Orders imports payments, and now payments must update the order. How do you solve the cycle?

First I ask who should know whom. Payments is more general: it could also be paid subscriptions tomorrow. So payments shouldn't know orders.

If the call is direct, the simplest solution is a return value. Orders calls `payments.charge()`, gets the result and updates itself.

If the result comes later, through a webhook, payments publishes `PaymentReceived` with a reference id. Orders subscribes to it. If a lost event would hurt, I use the outbox and not only an in-process call.

If the flow has many steps, I create a `checkout` module above both, which imports the two of them.

I don't fix it with an import inside a function. Python stops complaining, but the two features still can't be understood or changed separately.

### Q8. Do you use a DI container in FastAPI projects?

Usually not. `Depends` handles everything that belongs to a request. For long-lived objects, I have one plain function that builds the engine, the HTTP client and so on. The worker and the command-line tool call the same function. The type checker sees all of it, and a new colleague can read it from top to bottom.

A container pays off when the object graph is large, the same graph is used by several programs, and parts of it change with the configuration. Then writing it by hand becomes repetitive.

The price is indirect code. You look for who creates an object and find a string or a provider. Mistakes appear when the app starts, or even later.

If a team already uses one well, I keep it. I wouldn't add it only out of habit from Spring or .NET.

### Q9. How do you handle settings in a large codebase?

There's one settings class, built with `pydantic-settings`, and it is created once at start-up. If a variable is missing or wrong, the process stops at once with a clear message. That is much better than an error at the first payment.

For many values I use groups: a nested model for the database, one for mail, one for each provider.

Feature code doesn't read `os.environ`, and it doesn't receive the entire object. The wiring code passes `timeout=settings.payments.timeout`. So I can see what each part really needs, and tests pass simple values.

Secrets have the type `SecretStr`, so they don't appear in logs. And I don't write `if settings.env == "production"` in the code. I use a setting for the behaviour itself, because then I can test it.

### Q10. The API, a queue worker and a nightly job need the same logic. How do you organise this?

They are one codebase with three entry points. The logic is in services that know nothing about HTTP or the queue. The endpoint, the task and the command are thin: they parse their input, call the service and report the result in their own way.

All three use the same function to build resources, maybe with other settings. A worker needs a different pool size than the API.

I build one Docker image and start it with different commands. So all three always run the same version of the models. During a deploy, old and new versions still overlap for some minutes, so database changes must be compatible with both.

I'd separate the worker image only for very different dependencies, such as a large machine learning library.

### Q11. May a feature have a foreign key to a table of another feature? May it join?

In one database, I allow foreign keys. They protect the data, and a wrong reference is a much more expensive problem than some coupling. The key can use the table name as a string, `ForeignKey("users.id")`, so there is no import between the features. The program must still load both `models.py` files at start-up. Otherwise the first save fails with `NoReferencedTableError`.

Joins in normal use cases are different. If orders joins `products` directly, the catalogue team can't change its table any more. So I ask for the data through the public module, usually with one query for many ids.

Reports are the exception. A sales report over six tables needs a join. I put it in a separate reporting module that may read many tables but never writes. Everyone knows that it can break when a table changes, and it has tests for that.

If we plan to extract a feature, I'd remove its foreign keys as one of the last steps.

> [!SENIOR]
> The senior part is to make the exception explicit. "Reporting may read everything, and it is the only one" is a rule that people can follow. "Avoid joins if possible" is not.

### Q12. You inherit a 5,000-line main.py, and features must continue. What is your plan?

I don't rewrite. I also don't ask for a stop, because I wouldn't get it.

In the first week I add tests through HTTP for the most important flows, and save the OpenAPI schema. They tell me if I break something.

Then I move code without changing it: settings and engine to `core`, and endpoints into one router per feature. These pull requests are large but boring. I do them quickly, one feature at a time, and announce them, so that others don't get merge conflicts.

After that, improvement goes together with feature work. When we touch refunds, refunds get a service. New code follows the new structure from the first day.

In the end I turn on import-linter, with today's violations as exceptions. The number of exceptions is my progress chart. Some parts will never be cleaned, and that's fine if nobody changes them.

> [!SENIOR]
> Separate "move" from "change" in different pull requests. A reviewer can approve a pure move in minutes, and if something breaks, you know which kind of change did it.

### Q13. Six teams work in one FastAPI codebase. How do you keep it healthy?

I need clear ownership, automatic rules and a cheap way to follow them.

Ownership: every feature package has one team, and a `CODEOWNERS` file asks that team for a review. Changes to a public module need the owner's approval.

Rules: import-linter for boundaries, type checks and Ruff in CI. If a rule can't be checked by a tool, I try to have few of them, written on one page with an example.

Speed: tests run only for the packages that a change can affect, and the whole set runs before the release. Slow CI makes people combine changes, and then reviews get worse.

The hard part is the deploy. All teams ship together, so one bad change blocks everybody. Feature flags and quick rollbacks help. If one team is blocked again and again in spite of that, that is a real reason to think about a separate service.

> [!SENIOR]
> Mention how you notice decay early: a public module that grows every month, `ignored_imports` that gets longer, or pull requests that often need three teams. These numbers start a better discussion than "the code is messy".

## Problem solving

### Problem 1: Names for a list of orders

The orders feature must return a list with customer names. Names belong to the `users` feature. A colleague writes `order.user.name` through a relationship between the two. Design it with a clear boundary, and with a fixed number of queries.

#### Solution

The users feature offers one function for many ids. Orders loads its own rows, asks once for the names, and combines both in Python.

```python
import os
from collections.abc import Collection
from sqlalchemy import ForeignKey, create_engine, event, select
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

class Base(DeclarativeBase): ...

class User(Base):                                  # users/models.py
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str]

def get_names(session: Session, ids: Collection[int]) -> dict[int, str]:
    rows = session.execute(                        # users/public.py
        select(User.id, User.name).where(User.id.in_(ids))
    )
    return {user_id: name for user_id, name in rows}

class Order(Base):                                 # orders/models.py
    __tablename__ = "orders"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
```

```python
def list_orders(session: Session) -> list[tuple[int, str]]:
    orders = session.scalars(select(Order).order_by(Order.id).limit(50)).all()
    names = get_names(session, {order.user_id for order in orders})
    return [(o.id, names.get(o.user_id, "deleted user")) for o in orders]

engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.create_all(engine)
queries: list[str] = []

with Session(engine) as session:
    session.add_all([User(id=1, name="Sam"), User(id=2, name="Kim")])
    session.flush()
    session.add_all([Order(id=n, user_id=n % 2 + 1) for n in range(1, 21)])
    session.flush()
    event.listen(engine, "before_cursor_execute", lambda *a: queries.append(a[2]))
    print(list_orders(session)[:2], len(queries))
```

```text
[(1, 'Kim'), (2, 'Sam')] 2
```

Two queries for 20 orders, and still two for 50. The set removes repeated ids. The default name covers a user who was deleted.

A join would be one query, but it connects orders to the columns of `users`. The boundary has a limit, though. You can't *sort or filter by name* this way without loading everything. If the product needs that, use a read-only reporting query, or store a copy of the name in `orders`.

## Recap

- Package by feature when the codebase grows. The layers become files inside each feature.
- Each feature has one public module, with small dataclasses and functions for many ids.
- `core` is small and technical, and it never imports a feature.
- Python has no `internal`, so import-linter in CI enforces the boundaries.
- Break cycles with a return value, an event or a module above both.
- Build settings, engine and clients in one function at start-up, never at import time.
- `Depends` plus plain functions is enough for most teams. Containers move errors to run time.
- API, worker and commands are entry points of the same package and image.
- Import all models in one place, or Alembic may want to drop tables.
- Refactor in small steps: tests, move, then improve. Freeze old violations and reduce them.
