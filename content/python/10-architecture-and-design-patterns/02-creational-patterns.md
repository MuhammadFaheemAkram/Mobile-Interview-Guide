---
title: Creational Patterns
summary: "Factory, abstract factory, builder, singleton, prototype and registry: the problem each one solves, the short Python version and when to leave it out."
level: advanced
tags: [python, design-patterns, factory, singleton, builder, registry]
checked: 2026-12-23
---

## Overview

A **creational pattern** answers one question: who creates an object, and how? You need one when a plain `Thing(...)` in the middle of your code causes a problem. For example, the class depends on a setting, creation takes many steps, or only one instance should exist.

The classic catalogue comes from a 1994 book known as "Gang of Four", with examples in C++ and Smalltalk. Many of its patterns work around things that Python doesn't have:

- A Python **class is a value**. You can put it in a dict, pass it as an argument and call it. So a class is already a factory.
- Functions can have **default and keyword arguments**. That removes most builders.
- A **module** is created once per process. That covers most singletons.

Interviewers ask about these patterns to see whether you know the problem behind each name, and whether you pick the small solution.

| Pattern | Problem | Python way |
| --- | --- | --- |
| Factory function | Which class do I need? | A function with an `if` or a dict |
| Factory method | Several ways to create one thing | `@classmethod` |
| Abstract factory | Parts that must fit together | One function that returns a bundle |
| Builder | Many optional steps | Keyword arguments, or a chain |
| Singleton | One shared instance | Module, or create at start-up |
| Prototype | A copy with small changes | `replace()` |
| Registry | New types without editing a list | A dict and a decorator |

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** a Dart `factory` constructor or a Kotlin companion `create()` is a `@classmethod` in Python. Kotlin's `copy(...)` is `replace(...)`. Swift's `static let shared` is closest to a module-level object, and has the same problems in tests.

## The patterns, one by one

### Factory function

**Problem.** The caller needs "a storage", but which class to use depends on configuration. If each caller decides, the same `if` appears everywhere.

**Python way.** One function decides. Callers see only the shape.

```python
from pathlib import Path
from typing import Protocol

class Storage(Protocol):
    def put(self, key: str, data: bytes) -> str: ...

class LocalStorage:
    def __init__(self, folder: Path) -> None:
        self.folder = folder

    def put(self, key: str, data: bytes) -> str:
        return f"file:{self.folder / key}"

class BucketStorage:
    def __init__(self, bucket: str) -> None:
        self.bucket = bucket

    def put(self, key: str, data: bytes) -> str:
        return f"bucket:{self.bucket}/{key}"

def build_storage(bucket: str | None) -> Storage:
    if bucket:
        return BucketStorage(bucket)
    return LocalStorage(Path("/tmp/uploads"))

print(build_storage(None).put("a.png", b""))      # -> file:/tmp/uploads/a.png
print(build_storage("media").put("a.png", b""))   # -> bucket:media/a.png
```

**Textbook form.** A `StorageFactory` class with a `create()` method. In Python that class has no state, so it is a function with extra typing.

You already use a good factory function: `create_engine("postgresql+psycopg://...")` reads the first part of the URL and picks the matching dialect and driver classes. One setting describes both the type and its options.

**Don't use it** when there is one class and no decision. `create_user_service()` that only returns `UserService()` hides nothing.

### Factory method

This name has two meanings, so say which one you mean.

**Meaning 1, common in Python: an alternative constructor.** Python has one `__init__` per class. When an object can come from several sources, give each source a named class method:

```python
from dataclasses import dataclass
from typing import Self

@dataclass(frozen=True)
class PaymentEvent:
    payment_id: str
    cents: int

    @classmethod
    def from_webhook(cls, payload: dict) -> Self:
        data = payload["data"]
        return cls(payment_id=data["id"], cents=int(data["amount"]))

print(PaymentEvent.from_webhook({"data": {"id": "p1", "amount": "900"}}))
# -> PaymentEvent(payment_id='p1', cents=900)
```

`__init__` stays simple: it takes values that are ready. Parsing lives in the named method. The standard library does the same: `datetime.fromisoformat`, `dict.fromkeys`.

**Meaning 2, the textbook form: a method that subclasses override.** A base class runs an algorithm and calls `self.make_x()`. The subclass decides what is created.

```python
class ReportJob(ABC):
    def run(self, rows: list[dict]) -> bytes:
        writer = self.make_writer()      # the subclass decides
        return writer.write(rows)

    @abstractmethod
    def make_writer(self) -> Writer: ...
```

You meet this form in frameworks. `get_queryset()` and `get_serializer_class()` in Django REST Framework are factory methods: the generic view calls them, and you override them.

**Don't use it** in your own code when passing the object works. `ReportJob(writer=CsvWriter())` needs no subclass.

### Abstract factory

**Problem.** Several objects must come from the **same family**. In local development you want a memory queue *and* a memory cache. In production you want both real. A mix would be a bug.

**Python way.** Put the family in one object, and write one function per family:

```python
from collections.abc import Callable
from dataclasses import dataclass

class MemoryCache: ...
class RedisCache: ...
class MemoryQueue: ...
class RedisQueue: ...

@dataclass(frozen=True)
class Infra:
    cache: MemoryCache | RedisCache
    queue: MemoryQueue | RedisQueue

def local_infra() -> Infra:
    return Infra(MemoryCache(), MemoryQueue())

def production_infra() -> Infra:
    return Infra(RedisCache(), RedisQueue())

FAMILIES: dict[str, Callable[[], Infra]] = {
    "local": local_infra,
    "production": production_infra,
}
infra = FAMILIES["local"]()
print(type(infra.cache).__name__, type(infra.queue).__name__)
# -> MemoryCache MemoryQueue
```

The choice is made once, at start-up. No other code can mix the families. In real code, the two fields would be typed with small Protocols.

**Textbook form.** An abstract class with `create_cache()` and `create_queue()`, and one subclass per family. That is worth it only when callers must create *many* objects later, not one of each.

A real example is a **SQLAlchemy dialect**. The Postgres dialect brings its own SQL compiler, DDL compiler and type compiler. They belong together, and choosing the dialect chooses all of them.

**Don't use it** for one product. That is a factory function.

### Builder

**Problem.** Creating the object takes many optional parts, or the parts arrive step by step.

**Python way.** For "many optional parts", use keyword arguments. `Client(timeout=5, retries=3)` is as readable as any builder. A dataclass adds defaults and checks.

A builder is right when code **decides step by step**. You use one every day: SQLAlchemy's `select()`.

```python
from sqlalchemy import Select, select
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

class Base(DeclarativeBase): ...

class Order(Base):
    __tablename__ = "orders"
    id: Mapped[int] = mapped_column(primary_key=True)
    status: Mapped[str]
    cents: Mapped[int]

def order_query(status: str | None = None, min_cents: int = 0) -> Select:
    stmt = select(Order.id)
    if status:
        stmt = stmt.where(Order.status == status)
    if min_cents:
        stmt = stmt.where(Order.cents >= min_cents)
    return stmt

print(order_query(status="paid"))
```

```text
SELECT orders.id 
FROM orders 
WHERE orders.status = :status_1
```

Each call returns a **new** statement and leaves the old one unchanged. So a base query can be shared safely, but you must assign the result.

**Java form.** A separate `OrderBuilder` class with `set_x()` methods that return `self`, and a final `build()`. It is popular there because Java has no keyword arguments. Its one real advantage is a check at the end: `build()` can refuse an incomplete object. In Python, `__post_init__` or a Pydantic validator does that.

**Don't use it** to create a plain object with five fields.

### Singleton

**Problem.** Exactly one instance should exist, usually because it is expensive or holds a shared resource, such as a connection pool.

**Python way.** There are three levels. Use the lowest one that is enough:

1. **A module-level object** for things that need no set-up or clean-up: a logger, a compiled pattern.
2. **A cached function** for things to create on first use, such as settings.
3. **Create it at start-up and pass it in** for anything with connections. See the lifespan example below.

```python
from dataclasses import dataclass
from functools import cache

@dataclass(frozen=True)
class Settings:
    debug: bool = False

@cache
def get_settings() -> Settings:
    print("reading the environment")
    return Settings()

print(get_settings() is get_settings())
```

```text
reading the environment
True
```

A test calls `get_settings.cache_clear()` to start fresh.

**Textbook form.** Override `__new__` so that the class always returns the same object:

```python
class Metrics:
    _instance = None

    def __new__(cls):
        if cls._instance is None:
            cls._instance = super().__new__(cls)
        return cls._instance

    def __init__(self):
        self.count = 0
```

Q5 shows the bug in it.

**Why singletons hurt:**

- **Hidden dependency.** The signature `place_order(cart)` doesn't show that it uses a global client.
- **Tests affect each other.** State from one test is still there in the next.
- **One per process, not one per system.** Four workers have four instances. A counter in a singleton is wrong as soon as you scale.
- **Wrong moment of creation.** An object created at import may be copied into forked workers, or tied to an event loop that no longer runs.

Notice the difference: having **one instance** is normal. Making it **globally reachable** is the part that hurts.

### Prototype

**Problem.** You have a configured object and need another one that is almost the same.

**Python way.** Use an immutable dataclass and `replace`. Since Python 3.13, `copy.replace()` works for dataclasses, named tuples, `datetime` and more.

```python
from copy import replace
from dataclasses import dataclass

@dataclass(frozen=True)
class CallPolicy:
    timeout: float = 5.0
    attempts: int = 3
    backoff: float = 0.2

DEFAULT = CallPolicy()
payments = replace(DEFAULT, attempts=1)      # never retry a charge blindly
reports = replace(DEFAULT, timeout=60.0)

print(payments)  # -> CallPolicy(timeout=5.0, attempts=1, backoff=0.2)
print(DEFAULT.attempts)  # -> 3
```

`replace` calls `__init__` again on a dataclass, so `__post_init__` checks run. A Pydantic model has `model_copy(update={...})`, which does **not** validate the new values. In both cases a list field is shared by the two objects, so use tuples.

**Textbook form.** Every class has a `clone()` method. Python has `copy.copy` and `copy.deepcopy` for all objects, so you rarely write one.

**Don't use it** on objects that own something live. A copied client, session or lock is a bug. For an ORM row, create a new object from the columns you choose, because a copy would carry the identity and the session state.

### Registry

**Problem.** The set of types grows, and different people add to it. A central `if` chain or dict becomes the file that every pull request edits.

**Python way.** A dict, filled by a decorator beside each implementation:

```python
from collections.abc import Callable

Handler = Callable[[dict], str]
HANDLERS: dict[str, Handler] = {}

def handles(job: str) -> Callable[[Handler], Handler]:
    def register(func: Handler) -> Handler:
        if job in HANDLERS:
            raise ValueError(f"job {job!r} already has a handler")
        HANDLERS[job] = func
        return func
    return register

@handles("send_receipt")
def send_receipt(data: dict) -> str:
    return f"receipt for order {data['order_id']}"

def run_job(message: dict) -> str:
    handler = HANDLERS.get(message["job"])
    if handler is None:
        raise LookupError(f"no handler for {message['job']!r}")
    return handler(message["data"])

print(run_job({"job": "send_receipt", "data": {"order_id": 7}}))
# -> receipt for order 7
```

Celery tasks and FastAPI routes work like this: the decorator puts your function into a table. (`__init_subclass__` does the same for classes, covered in the Descriptors, Properties and Metaclasses topic.)

**Don't use it** for four cases in one file. A written dict shows everything at once, and "go to definition" works.

> [!WARNING]
> A decorator runs when its module is **imported**. If nothing imports `jobs/receipts.py`, the handler doesn't exist, and you see "no handler" in production only. Import all handler modules explicitly at start-up, and test that every expected name is present.

### Which one do I need?

```mermaid
flowchart TD
  A["Creating the object is a problem"] --> B{"What varies?"}
  B -->|the class| C["Factory function"]
  B -->|the input format| D["classmethod"]
  B -->|the steps| E["Builder chain"]
  B -->|a few fields| F["replace"]
  C --> G{"Do other teams add types?"}
  G -->|yes| H["Registry"]
  G -->|no| I["Keep the function"]
```

## Code examples

### One client per process, without a global

This is the server version of a singleton. The lifespan function creates the shared object, gives it to requests, and closes it at the end.

```python
class RatesClient:                      # imagine a connection pool inside
    def __init__(self) -> None:
        print("client opened")

    async def aclose(self) -> None:
        print("client closed")
```

The lifespan creates it, and a small provider function hands it to routes:

```python
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import TypedDict
from fastapi import FastAPI, Request

class State(TypedDict):
    rates: RatesClient

@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[State]:
    client = RatesClient()
    try:
        yield {"rates": client}         # becomes request.state.rates
    finally:
        await client.aclose()

def get_rates(request: Request) -> RatesClient:
    return request.state.rates
```

```python
from typing import Annotated
from fastapi import Depends
from fastapi.testclient import TestClient

app = FastAPI(lifespan=lifespan)

@app.get("/client")
async def client_id(rates: Annotated[RatesClient, Depends(get_rates)]) -> int:
    return id(rates)

with TestClient(app) as http:
    print(http.get("/client").json() == http.get("/client").json())
```

```text
client opened
True
client closed
```

There is one instance, but nothing imports it. It is created in the right process, on the right event loop, and it is closed properly. A test can override `get_rates`.

## Pitfalls and interview traps

> [!TRAP]
> **Building the object from a string that a user sent.** `globals()[name]()` or `getattr(module, name)()` lets a caller choose any class. A registry is an allow-list: only registered names work.

> [!TRAP]
> **`@cache` on a factory with arguments.** Each different argument creates and keeps one more object, forever. With a tenant id or a token as the argument, that is a memory leak. Use a limit, or manage the lifetime yourself.

> [!TRAP]
> **Creating clients at import time.** `client = make_client()` at the top of a module means that importing it for a test needs valid settings, and maybe a network. Create it at start-up.

## Interview questions

### Q1. What are creational patterns, and why do you see fewer of them in Python?

They separate *deciding what to create and how* from *using it*. The benefit is that the using code doesn't change when the class, the configuration or the steps change.

You see fewer named patterns in Python because the language already gives the tools. A class is an ordinary object, so I can store it in a dict or pass it as a parameter. Keyword arguments replace most builders. A module gives one shared instance. `replace` gives modified copies.

The problems still exist. I still need one place that chooses the storage backend, and one that owns the connection pool. But the solution is usually a ten-line function, not a class hierarchy.

### Q2. When is a factory function better than calling the class directly?

When there is a decision or a set-up step that callers should not know about. Choosing between local disk and a bucket from a setting is a decision. Creating a client with the right timeouts, headers and retry policy is set-up that must be the same everywhere.

If neither exists, I call the class. A function that only forwards its arguments is one more jump for the reader.

A side benefit is the return type. The function can promise a small Protocol, so the caller can't use methods that only one backend has. And in FastAPI, a factory function is exactly what `Depends` expects, so it becomes the point that tests override.

### Q3. Why are alternative constructors written as class methods and not as static methods?

A class method receives the class as `cls`, so `cls(...)` creates the class it was called on. If I subclass `PaymentEvent` as `RefundEvent`, then `RefundEvent.from_webhook(...)` returns a `RefundEvent`. A static method that writes `PaymentEvent(...)` would return the parent type.

I annotate the result with `Self`, so the type checker follows the same rule.

I use them to keep `__init__` simple. It takes finished values and checks them. Reading JSON, a row or a header happens in `from_webhook` or `from_row`, and the name says which source it expects. If the parsing needs a network call or a database, it is no longer a constructor, and I write a normal function.

### Q4. What is the difference between a factory function, a factory method and an abstract factory?

A factory function is one function that decides which object to return.

A factory method, in the textbook sense, is a hook in a base class. The parent runs the general steps and the subclass overrides the method that creates one part. Django REST Framework's `get_serializer_class` is an example. In Python, many people use the name for a `@classmethod` constructor, so I say which one I mean.

An abstract factory creates a family of related objects that must match, such as a cache and a queue for the same environment.

In my own code I mostly write the first. For a family, I return one small dataclass that holds all the parts.

### Q5. What does this print?

```python
first = Metrics()
first.count = 10
second = Metrics()

print(first is second)  # -> True
print(first.count)      # -> 0
```

This uses the `Metrics` class from the Singleton section. It is one object, so the first line is `True`. The surprise is the `0`.

`Metrics()` calls `__new__` and then `__init__` on the result, **every time**. The second call returns the same object, but `__init__` sets `count` back to zero. In a real system, metrics or cached connections disappear whenever some code calls the constructor.

You could guard `__init__` with a flag, but there is also a race between two threads in `__new__`, and subclasses share `_instance`. I don't repair it. I create one normal object at start-up and pass it to the code that needs it.

### Q6. Is the singleton an anti-pattern?

One instance is fine, and often necessary. A process should have one database engine, because the engine owns the connection pool. What causes trouble is global access.

When any function can reach the instance, its signature no longer tells the truth, and tests must patch a global. The object is often created at import too, before I control the settings, the process or the event loop.

So I separate the two. The application creates one instance in its lifespan and injects it. Code that uses it receives a parameter and doesn't know that there is only one.

I accept true globals for things without changing state: loggers, constants, compiled patterns and, usually, settings.

### Q7. When would you write a builder in Python?

When the code really builds in steps and the steps depend on conditions. A search endpoint with ten optional filters is the best example, and there I use SQLAlchemy's `select()`, which is already a builder. Test data is another: "an order, paid, with two items".

For an object with many options, keyword arguments with defaults are better. The type checker sees missing and misspelled names at the call, while a chain of `set_x()` calls can only fail at `build()`.

If I write my own chain, I make each step return a new object and not change `self`. Then a half-finished builder can be shared as a template without surprises.

### Q8. What is wrong with this code?

```python
def paid_orders(min_cents: int | None) -> Select:
    stmt = select(Order.id).where(Order.status == "paid")
    if min_cents is not None:
        stmt.where(Order.cents >= min_cents)
    return stmt

print("cents" in str(paid_orders(500)))  # -> False
```

The second filter is lost. `where()` returns a new statement and leaves `stmt` unchanged, and the result isn't assigned. It must be `stmt = stmt.where(...)`.

The bug is dangerous because nothing fails. The endpoint returns valid orders, only too many. If the missing filter were the tenant id, it would be a data leak.

I'd catch it with a test that has one row on each side of the filter. For something as important as the tenant, I don't trust each query to remember it. I'd add the condition in one shared function or use row-level security in Postgres.

### Q9. How does a decorator-based registry work, and what can go wrong?

The decorator receives a function or a class, stores it in a dict under a name, and returns it unchanged. The dispatcher looks names up in the dict. New types need no change in central code.

Four things go wrong in practice. A module that is never imported never registers, so the start-up must import all of them. Two entries can use the same name, so I raise an error on duplicates. The names often live outside the code, in queued messages or database rows, so renaming one breaks old data. And navigation gets harder, because no code calls the function directly.

For those reasons, I start with a written dict and move to a decorator when several teams or many files add entries.

### Q10. After a deployment, some requests fail with strange database protocol errors. The team recently enabled `--preload` in gunicorn. What do you suspect?

I suspect a singleton that was created too early. With `--preload`, gunicorn imports the application once in the main process and then forks the workers. If a module creates the engine and also opens a connection at import, each worker inherits the *same socket*. Two processes then write to one connection, and their messages mix.

To confirm, I'd look for queries at import time and check whether the errors stop with one worker or without preload.

The quick fix is to turn preload off. The proper fix is to create the engine in the lifespan, which runs in each worker after the fork. If the engine must exist earlier, each child calls `engine.dispose(close=False)` first, which forgets the inherited connections without closing the parent's.

> [!SENIOR]
> The lesson for the team is a rule: importing a module must not open connections. I'd add a test that imports the application with an invalid database URL and expects success.

### Q11. Each of your 3,000 business customers has their own storage credentials. How do you create and keep the clients?

One client per request is simple, but each one repeats the connection set-up. One client per customer, kept forever, fills memory and sockets, and `@cache` would do exactly that.

So I'd use a keyed factory with a limit: a cache by customer id, for example at most 100 clients, that removes the least recently used one. When it removes a client, it must **close** it, and not while a request is using it. That needs a use count or a short delay.

Creation must happen once per key, so I hold a lock per customer while it is created. Credentials change too, so an entry also gets a maximum age, and an authentication error removes it at once.

Before building this, I'd check whether one client can take credentials per call. Many SDKs separate the connection pool from the credentials, and then most of this work disappears.

### Q12. A codebase uses global singletons everywhere, and tests are slow and unreliable. How do you improve it without a big rewrite?

I go from the edges inwards, and keep the old access working while I move.

First I collect the globals and rank them by pain. Usually the database session, the HTTP client and the clock cause most of it.

For each one, I create the object in the lifespan and add a provider function. The old global name stays for now, and points to the same object. Then new code, and code we touch anyway, takes the dependency as a parameter with no default. A lint rule or an import check blocks new uses of the global.

I measure something visible: time of the test suite, and the number of tests that can run in parallel. When the last use is gone, I delete the global. I'd expect this to take months beside feature work, and that is fine, because each step is useful alone.

> [!SENIOR]
> Don't start by choosing a DI container. It changes every file and moves the globals into the container. Constructor parameters and one wiring function solve most of the problem.

## Problem solving

### Problem 1: A shared object that behaves in tests

Write a small `Lazy` class. It takes a factory, creates the object on the first call and returns the same one afterwards, also with many threads. Tests can replace the object for a while and get the old state back.

#### Solution

```python
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager

class Lazy[T]:
    def __init__(self, factory: Callable[[], T]) -> None:
        self._factory = factory
        self._lock = threading.Lock()
        self._items: list[T] = []          # empty means "not created yet"

    def __call__(self) -> T:
        with self._lock:
            if not self._items:
                self._items = [self._factory()]
            return self._items[0]

    @contextmanager
    def override(self, item: T) -> Iterator[None]:
        with self._lock:
            before, self._items = self._items, [item]
        try:
            yield
        finally:
            with self._lock:
                self._items = before
```

Use a slow factory to show that eight threads get one object:

```python
import time
from concurrent.futures import ThreadPoolExecutor

created = []

def slow_client() -> str:
    time.sleep(0.05)
    created.append(1)
    return "real client"

get_client = Lazy(slow_client)
with ThreadPoolExecutor(8) as pool:
    results = list(pool.map(lambda _: get_client(), range(8)))

print(len(created), set(results))  # -> 1 {'real client'}
with get_client.override("fake"):
    print(get_client())            # -> fake
print(get_client())                # -> real client
```

Points to discuss:

- `functools.cache` doesn't promise a single call. Two threads that arrive together can both run the factory. For settings that is harmless, for a connection pool it isn't.
- If the factory raises, nothing is stored, so the next call tries again. That is what you want when a service was down for a moment.
- It is still a global. It is a good step while you migrate, not the final design.

### Problem 2: Name the smallest tool

For each situation, choose the simplest solution and say why.

1. A push notification must be sent through one of two vendors, chosen by a setting.
2. A `Money` object can come from a string such as `"12.50 EUR"` or from a database row.
3. Twelve teams add report types to one platform.
4. A nightly job needs the default HTTP settings, but with a longer timeout.
5. An app needs one `Settings` object.
6. A sandbox mode needs a fake payment gateway and a fake bank feed, never only one of them.

#### Solution

| | Tool | Why |
| --- | --- | --- |
| 1 | Factory function | One decision, made once at start-up |
| 2 | Two class methods | Same object, different input formats |
| 3 | Registry | Many authors, no shared file to edit |
| 4 | `replace` on a frozen dataclass | One field differs |
| 5 | Cached function | No clean-up needed, easy to reset |
| 6 | One function that returns a bundle | The parts must match |

The common thread: only number 3 needs machinery. A good follow-up is "what would make you change your answer?". For number 1, a third vendor or per-customer choice moves the decision from start-up to each message. The function then takes the customer as an argument, and the clients are created once and looked up.

## Recap

- Creational patterns separate choosing and building an object from using it.
- A class is a value in Python, so most factories are a function or a dict.
- Use `@classmethod` with `cls(...)` and `Self` for alternative constructors.
- For parts that must match, return one bundle from one function.
- Keyword arguments beat builders. Use a chain when conditions decide the steps, and assign each result.
- One instance is fine, global access is the problem. Create it in the lifespan and inject it.
- The `__new__` singleton runs `__init__` on every call and resets its state.
- Use `replace` on frozen dataclasses, and never copy live clients or sessions.
- A registry needs explicit imports, an error on duplicates and stable names.
