---
title: Context Managers
summary: "How the with statement guarantees clean-up, how to write your own with a class or contextlib, and what it means for transactions, locks and async code."
level: core
tags: [python, context-managers, resources, transactions]
checked: 2026-12-23
---

## Overview

Some things must be given back after use: a file is closed, a lock is released, a transaction is committed or rolled back. A **context manager** is an object that knows how to do both parts: set something up, and clean it up afterwards. The `with` statement uses it and promises that the clean-up runs, even when an exception happens in between.

```python
with open("report.csv") as file:
    data = file.read()
# the file is closed here, whatever happened inside
```

Interviewers ask about this because forgotten clean-up is behind many real incidents: connection pools that run empty, locks that are never released, half-finished transactions. A senior candidate should know exactly **when** clean-up runs, and what happens to the exception.

You already use context managers all over a backend: `with Session(engine)`, `async with httpx.AsyncClient()`, `async with asyncio.timeout(5)`, and FastAPI's `lifespan`.

## How it works under the hood

### Two methods

A context manager is any object with `__enter__` and `__exit__`:

```python
class Door:
    def __enter__(self):
        print("open")
        return "the room"            # this becomes the value after "as"

    def __exit__(self, exc_type, exc, traceback):
        print("close, error:", exc_type)
        return False                 # False or None: let the error continue

with Door() as place:
    print("inside", place)
```

```text
open
inside the room
close, error: None
```

Notice that `place` is **what `__enter__` returned**, not the `Door` object. Many context managers return `self`, but they don't have to.

If the block raises, `__exit__` receives the exception type, the exception object and the traceback. If the block ends normally, all three are `None`.

### What the with statement does, step by step

This is roughly what Python does for you:

```python
manager = Door()
value = manager.__enter__()          # an error here: __exit__ is NOT called
try:
    place = value
    ...                              # your block
except BaseException as error:
    if not manager.__exit__(type(error), error, error.__traceback__):
        raise                        # continue with the same error
else:
    manager.__exit__(None, None, None)
```

```mermaid
flowchart TD
  A["Call enter"] --> B{"Enter failed?"}
  B -->|yes| X["Error goes up, exit never runs"]
  B -->|no| C["Run the block"]
  C --> D{"Block raised?"}
  D -->|no| E["exit with None values"]
  D -->|yes| F["exit with the error"]
  F --> G{"exit returned True?"}
  G -->|yes| H["Error is swallowed, go on after the block"]
  G -->|no| I["Error goes up"]
```

Three results of this design are worth remembering:

- `__exit__` also runs when you leave the block with `return`, `break` or `continue`.
- A **true** return value from `__exit__` swallows the exception.
- If `__enter__` fails halfway, it must clean up its own first half.

The clean-up is skipped only when the process stops without raising an exception: `kill -9`, `os._exit()`, losing the machine. Plain `SIGTERM`, which `docker stop` and systemd send, is in this group too. By default it ends Python at once and no `finally` runs. Servers such as uvicorn install a handler for it, but your own worker script must do that itself.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** `with` is close to Kotlin's `use { }` and does the job of Swift's `defer`. Don't look for `deinit` here. ARC releases an object at a predictable point, and many Swift types clean up there. In Python the clean-up belongs to the **block**, not to the life of the object.

### contextlib: a generator instead of a class

Writing a class for every small case is slow. `contextlib.contextmanager` turns a generator with exactly **one** `yield` into a context manager:

- Code before `yield` is `__enter__`.
- The yielded value goes to `as`.
- Code after `yield` is `__exit__`.
- If the block raises, the exception appears **at the `yield` line**.

```python
from contextlib import contextmanager

@contextmanager
def door():
    print("open")
    try:
        yield "the room"
    finally:
        print("close")

try:
    with door() as place:
        raise ValueError("fire")
except ValueError as error:
    print("still raised:", error)
```

```text
open
close
still raised: fire
```

The `try/finally` is not optional. Without it, the exception stops the generator at `yield`, and the "close" line never runs. This is the most common bug in this topic.

To swallow an error on purpose, catch it around the `yield` and don't raise it again.

### Several managers in one with

```python
with (
    open("in.csv") as source,
    open("out.csv", "w") as target,
):
    ...
```

They are entered from the first to the last and left in reverse order, like nested blocks. If opening `out.csv` fails, `in.csv` is still closed.

### The useful helpers in contextlib

| Helper | What it does |
| --- | --- |
| `suppress(KeyError)` | Ignores the named exceptions and leaves the block |
| `closing(obj)` | Calls `obj.close()` at the end |
| `aclosing(gen)` | The async version, for async generators |
| `nullcontext(value)` | Does nothing: for "maybe use a manager" code |
| `ExitStack()` | Collects any number of clean-ups at run time |
| `redirect_stdout(target)` | Sends `print` output elsewhere, for the whole process |

### Async context managers

`async with` calls `__aenter__` and `__aexit__` and **awaits** both. You need it when opening or closing does network I/O, for example returning a connection or sending a commit. `contextlib.asynccontextmanager` is the generator version.

```python
import asyncio
from contextlib import asynccontextmanager

@asynccontextmanager
async def connection(name: str):
    await asyncio.sleep(0)            # pretend to connect
    print("connected", name)
    try:
        yield name.upper()
    finally:
        await asyncio.sleep(0)        # pretend to disconnect
        print("disconnected", name)

async def main():
    async with connection("db") as conn:
        print("using", conn)

asyncio.run(main())
```

```text
connected db
using DB
disconnected db
```

A plain `with` on an object that has only `__aenter__` is a `TypeError`. `threading.Lock` uses `with`, and `asyncio.Lock` uses `async with`.

## Code examples

### Transactions: which with block commits?

This is the example to know for a backend interview. In SQLAlchemy, two `with` blocks look alike and do different things.

```python
import os
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

class Base(DeclarativeBase): ...

class Trip(Base):
    __tablename__ = "trips"
    id: Mapped[int] = mapped_column(primary_key=True)
    city: Mapped[str]

engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.create_all(engine)

def count() -> int:
    with Session(engine) as session:
        return session.scalar(select(func.count()).select_from(Trip))
```

```python
with Session(engine) as session:             # closes, does NOT commit
    session.add(Trip(city="Oslo"))
print("after close:", count())

with Session(engine) as session, session.begin():      # commits at the end
    session.add(Trip(city="Oslo"))
print("after begin:", count())

try:
    with Session(engine) as session, session.begin():
        session.add(Trip(city="Rome"))
        raise RuntimeError("payment failed")
except RuntimeError:
    print("after error:", count())            # the insert was rolled back
engine.dispose()
```

```text
after close: 0
after begin: 1
after error: 1
```

| Block | Normal end | Exception |
| --- | --- | --- |
| `with Session(engine)` | Closes; unsaved work is rolled back | Same |
| `with session.begin()` | Commits | Rolls back, error goes up |
| `with session.begin_nested()` | Releases the savepoint | Rolls back to the savepoint |

### Locks: a class when you need state

`with lock:` is the standard way to use a lock, because an exception can't leave it locked. Here is a small lock with a timeout, so a request never waits forever:

```python
import threading

class LockTimeout(Exception): ...

class TimedLock:
    def __init__(self, seconds: float):
        self._lock = threading.Lock()
        self._seconds = seconds

    def __enter__(self):
        if not self._lock.acquire(timeout=self._seconds):
            raise LockTimeout(f"no lock after {self._seconds}s")
        return self

    def __exit__(self, exc_type, exc, traceback):
        self._lock.release()           # returns None: errors are not swallowed

seats = TimedLock(0.05)
with seats:
    try:
        with seats:                    # already held, so this must time out
            print("never here")
    except LockTimeout as error:
        print(error)                   # -> no lock after 0.05s
```

When the inner `__enter__` raises, the inner `__exit__` does not run. That is what we want: we must not release a lock that we never got.

### Changing a setting for a short time

Clean-up is not only about closing. "Put it back as it was" is the other big use, mostly in tests:

```python
from contextlib import contextmanager

settings = {"currency": "EUR"}

@contextmanager
def override(**changes):
    before = settings.copy()
    settings.update(changes)
    try:
        yield settings
    finally:
        settings.clear()
        settings.update(before)

with override(currency="USD"):
    print(settings)      # -> {'currency': 'USD'}
print(settings)          # -> {'currency': 'EUR'}
```

This changes a global, so it is safe in a test but not in a server, where other requests would see the change. For per-request values use `contextvars`.

### ExitStack: when the number of resources is not known

`ExitStack` collects clean-ups while the program runs and calls them in reverse order. It also solves the "failed halfway" problem.

```python
from contextlib import ExitStack

def connect(name: str) -> str:
    if name == "broken":
        raise ConnectionError(name)
    print("connect", name)
    return name

def connect_all(names: list[str]) -> ExitStack:
    with ExitStack() as stack:
        for name in names:
            conn = connect(name)
            stack.callback(print, "disconnect", conn)
        return stack.pop_all()          # success: hand clean-up to the caller

with connect_all(["a", "b"]):
    print("working")
try:
    connect_all(["c", "broken"])
except ConnectionError as error:
    print("failed:", error)
```

```text
connect a
connect b
working
disconnect b
disconnect a
connect c
disconnect c
failed: broken
```

`pop_all()` moves the clean-ups to a new stack, so leaving the inner `with` runs nothing. If a connection fails first, `pop_all()` is never reached, and everything opened so far is closed.

### The FastAPI lifespan

`lifespan` is an async context manager around the whole life of the server. Code before `yield` runs at start-up, and code after it runs at shutdown.

```python
from contextlib import asynccontextmanager
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

@asynccontextmanager
async def lifespan(app: FastAPI):
    print("open pool")
    try:
        yield {"pool": "pool-1"}          # becomes request.state
    finally:
        print("close pool")

app = FastAPI(lifespan=lifespan)

@app.get("/")
async def index(request: Request):
    return request.state.pool

with TestClient(app) as client:           # "with" is what runs the lifespan
    print(client.get("/").json())
```

```text
open pool
pool-1
close pool
```

Dependencies with `yield` follow the same idea for one request: open a session, `yield` it, close it.

## Pitfalls and interview traps

> [!TRAP]
> **`yield` without `try/finally`** in a `@contextmanager` function. It works in every test where nothing fails, and leaks in production on the first exception.

> [!TRAP]
> **Swallowing by accident.** `__exit__` must return a true value only when you want to hide the error. `return self.connection.close()` hides errors if `close()` happens to return something true.

> [!TRAP]
> **Thinking `with Session(engine)` commits.** It only closes. The data is gone, and no error is shown.

> [!TRAP]
> **Reusing a one-shot manager.** An object from `@contextmanager` works once, because the generator behind it is finished. Call the function again for each `with`.

> [!TRAP]
> **Suppressing too much code.** `with suppress(KeyError):` around five lines leaves the block at the first error, so the remaining lines are skipped without a word. Keep one statement inside.

> [!WARNING]
> `with ThreadPoolExecutor() as pool` waits for **all** submitted work at the end of the block. If one job hangs, the clean-up hangs too.

## Interview questions

### Q1. What is a context manager and why use one?

It is an object that sets something up and guarantees the clean-up. The `with` statement calls `__enter__` at the start and `__exit__` at the end. `__exit__` runs if the block finishes, returns early or raises.

I could write `try/finally` each time, but then each caller must remember it. With a context manager, the author of the resource writes the clean-up once, and all callers get it right.

I use them for files, locks, database sessions, HTTP clients and temporary changes in tests. A rule I follow: if an object has a `close()` method, it should be opened in a `with` block or owned by something that is, such as the application lifespan.

### Q2. What are the three arguments of `__exit__`, and what does its return value do?

They describe the exception that ended the block: its type, the exception object and the traceback. All three are `None` when there was no error. So a transaction manager can look at the first one and choose between commit and rollback.

The return value decides what happens to the exception. A true value means "I handled it", and the program continues after the `with` block. `False` or `None` means the exception continues upwards.

I return nothing almost always. Hiding an exception is a surprise for the reader, so I do it only when the name says so, as `suppress` and `pytest.raises` do. Inside `__exit__` I never raise the same exception again; returning `False` does that.

### Q3. How does `@contextmanager` work?

It wraps a generator function in an object that has `__enter__` and `__exit__`. `__enter__` calls `next()` on the generator, which runs the code up to `yield`, and returns the yielded value.

`__exit__` continues the generator. After a normal block it calls `next()` again and expects the generator to end. After an error it uses `throw()`, so the exception appears at the `yield` line inside my function. That is why `try/finally` around the `yield` works, and why the clean-up is skipped without it.

There must be exactly one `yield` on every path. None gives `RuntimeError: generator didn't yield`, and two gives `generator didn't stop`.

### Q4. What does this print?

```python
class Step:
    def __init__(self, name, swallow=False):
        self.name, self.swallow = name, swallow

    def __enter__(self):
        print("enter", self.name)

    def __exit__(self, exc_type, exc, tb):
        print("exit", self.name, exc_type is not None)
        return self.swallow

with Step("A"), Step("B", swallow=True), Step("C"):
    raise ValueError
print("done")
```

```text
enter A
enter B
enter C
exit C True
exit B True
exit A False
done
```

The managers are left in reverse order. C sees the error and lets it continue. B sees it and returns `True`, so the error stops there. For A the block ended normally, so it gets `None`. No exception is left, and "done" is printed.

### Q5. What is wrong with this code?

```python
from contextlib import contextmanager

pool = ["conn-1"]

@contextmanager
def borrow():
    conn = pool.pop()
    yield conn
    pool.append(conn)

try:
    with borrow() as conn:
        raise ValueError("bad row")
except ValueError:
    print("connections left:", len(pool))     # -> connections left: 0
```

The connection is never given back when the block fails. The exception is raised at the `yield` line, so `pool.append` doesn't run.

In production this shows up slowly. Each failed request loses one connection, and after some hours the pool is empty and **every** request waits and times out. The metrics point at the database, but the bug is here.

The fix is `try: yield conn` with `finally: pool.append(conn)`. I would also add a test that raises inside the block.

### Q6. Does `with Session(engine) as session` commit in SQLAlchemy?

No. It closes the session at the end, and closing rolls back anything that was not committed. There is no error, so the first sign is missing data.

To commit, I either call `session.commit()` myself or use `with session.begin():`, which commits at the end and rolls back on an exception. `sessionmaker` also has a shortcut: `with SessionLocal.begin() as session:` does both parts, commit and close.

In a FastAPI service I like one clear owner of the commit. Usually the dependency only opens and closes the session, and the service function decides where the transaction ends. Then a `return` in a route can't commit half of the work by surprise.

### Q7. What is the difference between with and async with?

`with` calls normal methods. `async with` awaits `__aenter__` and `__aexit__`, so the event loop can run other tasks while the resource is opened or closed. It is only allowed inside an `async def` function.

I need it when set-up or clean-up does I/O: getting a connection from an async pool, committing, closing an HTTP client. An `asyncio.Lock` also uses it, because waiting for the lock must not block the loop.

A mistake I look for in reviews is a `threading.Lock` held in a normal `with` around an `await`. The task pauses while it holds the lock. If another task on the same thread then asks for the lock, the whole loop stops, and nothing can ever release it.

### Q8. Can a context manager be used more than once?

It depends on the object, and there are three groups. **Single use**: anything made by `@contextmanager`, and an open file. **Reusable**: `threading.Lock` can be entered again after it was left, but entering it twice at the same time from one thread is a deadlock. **Reentrant**: `threading.RLock` can be entered again while it is already held.

For my own classes I decide this and write it down. If the class stores the resource on `self` in `__enter__`, then a second nested use overwrites the first one, and the first resource leaks. The simple answer is one object per use, and a factory function that makes it.

### Q9. When would you write a class instead of using `@contextmanager`?

I start with the generator form, because the set-up and clean-up are next to each other and it is short.

I write a class when callers need methods or attributes on the object, when it must be reusable, or when it must support both `with` and an explicit `close()`, like a client. The class is also better when the exit logic depends on the exception in several ways.

There is one difference in debugging: the generator version adds frames from `contextlib` to the traceback. And for a public library a class is easier to extend and to describe with types.

### Q10. What does this print?

```python
from contextlib import contextmanager

@contextmanager
def quiet():
    try:
        yield
    except ZeroDivisionError:
        print("caught")

def divide(a, b):
    with quiet():
        return a / b
    print("after block")
    return 0

print(divide(6, 3))
print(divide(1, 0))
```

```text
2.0
caught
after block
0
```

The first call returns from inside the block. The exit code still runs, and then `2.0` is returned. In the second call the division fails, `quiet` catches the error at its `yield` and does not raise it again. That counts as swallowing, so the function **continues after the block**.

This is why swallowing is risky. Code after a `with` block can run although the work inside was not finished.

### Q11. You used `@contextmanager` as a decorator on an async function and the timing was wrong. Why?

A manager made with `@contextmanager` can also decorate a function: the whole function then runs inside the `with`. But up to Python 3.14, it treated an `async def` function like a normal one. The call only creates the coroutine, so the block opens and closes **before** the body runs. My span measured almost zero.

Python 3.15 fixes this: it recognises async and generator functions and keeps the block open while they run.

On older versions I write `with span():` inside the function body, which works everywhere. For managers that need `await`, I use `asynccontextmanager`, which can decorate async functions.

### Q12. What happens to an async with block when the task is cancelled?

Cancellation raises `CancelledError` at the current `await`. It is an exception like others here, so `__aexit__` runs and gets it. That is good: sessions and connections are released when a timeout fires or a stream's client disconnects.

There are two rules. First, don't swallow it. A manager that catches `BaseException` and returns `True` breaks timeouts and TaskGroups. Second, the clean-up itself may contain an `await`, and a **second** cancellation can interrupt that. So clean-up should be short and have its own time limit.

> [!SENIOR]
> For clean-up that must finish, such as returning a paid seat to the pool, I don't trust the process at all. A crash skips every `__exit__`. I store a hold with an expiry time in the database, so the system repairs itself. The context manager is the fast path, not the guarantee.

### Q13. After a release, requests time out waiting for a database connection. How do you investigate?

I first check whether the pool is **leaking** or just **busy**. If the number of checked-out connections only grows and stays high at night, it is a leak. If it follows traffic, connections are held too long.

For a leak I look at the diff for sessions opened without `with`, a dependency without `finally`, or a `@contextmanager` without `try`. In SQLAlchemy, the pool events or `pool.status()` show checked-out connections.

If it is busy, I look for slow work inside the block. The typical one is an HTTP call to another service between opening the session and the commit.

> [!SENIOR]
> The lasting fix is about scope: read what is needed, leave the block, call the other service, then open a new short transaction for the result. I would also set a pool timeout and an `idle_in_transaction_session_timeout` in Postgres, so the next mistake gives a clear error and not a full outage.

### Q14. How would you design a client library so that callers can't forget the clean-up?

I give the client `__aenter__` and `__aexit__`, plus an explicit `aclose()` for owners with a longer life, such as the application lifespan. All documentation shows the `async with` form.

Inside, each request uses its own short manager, so a caller can't lose one connection by accident. `aclose()` may be called twice without error, because in practice both a framework and a developer will call it.

> [!SENIOR]
> I add a safety net, not a second mechanism: if the object is freed while still open, it gives a `ResourceWarning`, and the test suite turns warnings into errors. I would not close from `__del__`. It runs at an unknown time, perhaps without an event loop, so an async close can't work there.

## Problem solving

### Problem 1: A savepoint for each row

You import 1,000 rows in one transaction. Some rows are bad. Skip the bad rows, keep the good ones, and return how many failed. Use the ORM.

#### Solution

After a failed statement, Postgres refuses all further work in that transaction. A **savepoint** is a marker inside the transaction that you can roll back to. `session.begin_nested()` is its context manager.

```python
import os
from sqlalchemy import create_engine, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

class Base(DeclarativeBase): ...

class Driver(Base):
    __tablename__ = "drivers"
    id: Mapped[int] = mapped_column(primary_key=True)
    phone: Mapped[str] = mapped_column(unique=True)

def import_drivers(session: Session, phones: list[str]) -> int:
    failed = 0
    for phone in phones:
        try:
            with session.begin_nested():        # SAVEPOINT ... RELEASE
                session.add(Driver(phone=phone))
        except IntegrityError:                  # ROLLBACK TO SAVEPOINT
            failed += 1
    return failed

engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.create_all(engine)
with Session(engine) as session, session.begin():
    print("failed:", import_drivers(session, ["1", "2", "1", "3"]))
with Session(engine) as session:
    print("saved:", session.scalar(select(func.count(Driver.id))))
engine.dispose()
```

```text
failed: 1
saved: 3
```

The `try` is **outside** the `with`. The manager must see the error first, so that it can roll back to the savepoint. If you catch the error inside the block, the manager thinks all went well.

For a large import, one savepoint per row is slow. A better way is one `INSERT ... ON CONFLICT DO NOTHING` per batch, when duplicates are the only problem.

### Problem 2: Limit the number of users of a resource

Write an async context manager `Limiter(n)` for calls to a slow external API: at most `n` at the same time. It should also report the highest number of calls that were active together.

#### Solution

```python
import asyncio

class Limiter:
    def __init__(self, n: int):
        self._slots = asyncio.Semaphore(n)
        self.active = 0
        self.peak = 0

    async def __aenter__(self):
        await self._slots.acquire()          # may wait here
        self.active += 1
        self.peak = max(self.peak, self.active)
        return self

    async def __aexit__(self, exc_type, exc, traceback):
        self.active -= 1
        self._slots.release()

limiter = Limiter(3)

async def call_api(i: int) -> int:
    async with limiter:
        await asyncio.sleep(0.01)
        return i

async def main():
    results = await asyncio.gather(*(call_api(i) for i in range(10)))
    print(sum(results), "peak:", limiter.peak)     # -> 45 peak: 3

asyncio.run(main())
```

One object is shared by all tasks, so it must not store per-call data on `self`. The counters are safe without a lock, because there is no `await` between reading and writing them.

If a task is cancelled while it waits in `acquire()`, `__aenter__` raises and `__aexit__` doesn't run. That is correct, since no slot was taken. The limit is per process: four workers allow twelve calls.

## Recap

- `with` calls `__enter__`, runs the block, and always calls `__exit__`.
- The name after `as` is what `__enter__` returned.
- A true result from `__exit__` swallows the exception. Return nothing by default.
- If `__enter__` fails, `__exit__` does not run.
- With `@contextmanager`, put `try/finally` around the single `yield`.
- `with Session(engine)` closes; `with session.begin()` commits or rolls back.
- Use `async with` when opening or closing does I/O.
- `ExitStack` handles a changing number of resources and failures halfway.
- Keep blocks short: don't call other services while you hold a connection or a lock.
- A crash, or a `SIGTERM` without a handler, skips all clean-up. Important holds need an expiry in the database.
