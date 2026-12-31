---
title: Rapid-Fire Revision
summary: "About 120 short questions with answers of one to three sentences, in the order of the track, plus the defaults, numbers and small snippets to have ready before a call."
level: core
tags: [revision, flashcards, python, fastapi, sqlalchemy, postgres]
checked: 2026-12-23
---

## Overview

This page is for the evening before an interview, or the last 30 minutes before a call. Each answer is short: what you would say in a screening call, or the first sentence of a longer answer.

It does not teach. When an answer feels new or thin, go back to its topic. The groups follow the order of the track, so a weak group tells you which section to open again.

## How to use this page

1. Turn on **Practice mode**, so the answers are hidden.
2. Take one group. Say each answer **out loud**, then reveal it.
3. Write down the numbers of the questions you missed.
4. Repeat only those questions. Do it again the next morning.
5. Read the traps last.

A good short answer has three parts: **what it is**, **how it works one level down**, and **one trade-off**. Then stop. The interviewer will ask for the part that interests them.

> [!TIP]
> "A `TaskGroup` runs tasks inside a block. When one fails, it cancels the others and raises the errors together. It has no limit, so I add a semaphore for long lists." That takes ten seconds, and it opens three doors for the next question.

## Numbers and defaults to know

Interviewers don't need exact numbers, but a wrong order of magnitude hurts. These are the defaults of current versions.

| Setting | Default |
| --- | --- |
| FastAPI thread pool for `def` | 40 threads per process |
| SQLAlchemy pool | 5 plus 10 overflow, 30 s wait, per process |
| Postgres `max_connections` | 100 |
| Postgres isolation level | Read committed |
| Postgres `deadlock_timeout` | 1 second |
| HTTPX timeout | 5 seconds for each phase |
| uvicorn keep-alive | 5 seconds |
| Celery prefetch | 4 messages per worker process |
| Celery on Redis, visibility timeout | 1 hour |
| GIL switch interval | 5 ms |
| Recursion limit | 1,000 frames |

And the rough times that system design answers use:

| Operation | Rough time |
| --- | --- |
| Read from memory | 100 ns |
| Redis `GET` from your service | 1 ms |
| Postgres lookup by primary key | 1 to 2 ms |
| Round trip between continents | 100 to 200 ms |
| One million requests a day | 12 per second on average |

Versions in December 2026: Python 3.15 is the newest, 3.14 and 3.15 get bug fixes, and 3.10 is past its end of life. PostgreSQL 19 is the newest Postgres.

## Code examples

Five small pieces that come up again and again. Be able to write each one without looking.

**A decorator** that keeps the name and signature of the function:

```python
from collections.abc import Callable
from functools import wraps


def logged[**P, R](func: Callable[P, R]) -> Callable[P, R]:
    @wraps(func)
    def wrapper(*args: P.args, **kwargs: P.kwargs) -> R:
        print("call", func.__name__)
        return func(*args, **kwargs)

    return wrapper


@logged
def add(a: int, b: int) -> int:
    return a + b


print(add(2, 3))
```

```text
call add
5
```

**Many calls with a limit**, using structured concurrency:

```python
import asyncio


async def fetch(n: int, limit: asyncio.Semaphore) -> int:
    async with limit:
        await asyncio.sleep(0.01)  # stands for a network call
        return n * n


async def main() -> None:
    limit = asyncio.Semaphore(3)
    async with asyncio.TaskGroup() as group:
        tasks = [group.create_task(fetch(n, limit)) for n in range(5)]
    print([task.result() for task in tasks])  # -> [0, 1, 4, 9, 16]


asyncio.run(main())
```

The last three use one model and a real Postgres:

```python
import os

from sqlalchemy import CheckConstraint, create_engine, select, tuple_, update
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column


class Base(DeclarativeBase):
    pass


class Item(Base):
    __tablename__ = "items"
    __table_args__ = (CheckConstraint("stock >= 0"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    price: Mapped[int]
    stock: Mapped[int]


engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.drop_all(engine)  # the example can run twice
Base.metadata.create_all(engine)
with Session(engine) as session:
    session.add_all(Item(id=n, price=n // 2, stock=1) for n in range(1, 7))
    session.commit()
```

**Sell the last piece once**, with a condition inside the `UPDATE`:

```python
def buy(session: Session, item_id: int) -> bool:
    sold = session.scalar(
        update(Item)
        .where(Item.id == item_id, Item.stock > 0)
        .values(stock=Item.stock - 1)
        .returning(Item.id)
    )
    session.commit()
    return sold is not None


with Session(engine) as session:
    print(buy(session, 1), buy(session, 1))  # -> True False
```

**The next page by keyset**, with the id as the tie-breaker:

```python
def next_page(session: Session, price: int, last_id: int) -> list[int]:
    query = (
        select(Item.id)
        .where(tuple_(Item.price, Item.id) > (price, last_id))
        .order_by(Item.price, Item.id)
        .limit(2)
    )
    return list(session.scalars(query))


with Session(engine) as session:
    print(next_page(session, price=1, last_id=2))  # -> [3, 4]
```

**A row lock with fresh values**, for a decision that needs Python code:

```python
def restock(session: Session, item_id: int, count: int) -> int:
    item = session.get_one(
        Item, item_id, with_for_update=True, populate_existing=True
    )
    item.stock += count
    session.commit()
    return item.stock


with Session(engine) as session:
    print(restock(session, 1, 10))  # -> 10
```

## Pitfalls and interview traps

These sentences sound right and lose points.

> [!TRAP]
> **"The GIL makes my code thread-safe."** It protects the interpreter. Check-then-act on shared data is still a race, and across processes only the database can protect you.

> [!TRAP]
> **"Async makes it faster."** Async lets one process wait for many things at the same time. Each query takes as long as before, and a single blocking call stops every user of that worker.

> [!TRAP]
> **"Type hints check my input."** Python ignores them at run time. Pydantic and FastAPI check because they read the hints and validate.

> [!TRAP]
> **"I'll add a cache"** as the first answer to a slow endpoint. First count the queries and read the plan. A cache hides an N+1 and adds stale data.

> [!TRAP]
> **"The queue delivers exactly once."** Plan for at least once, and make the job safe to repeat.

> [!TRAP]
> **"We have a replica, so we have a backup."** A wrong `DELETE` reaches the replica at once. You need point-in-time recovery, and a restore that you have practised.

## Interview questions

### Language basics

### Q1. Is Python strongly or weakly typed?

Strongly and dynamically typed. Types belong to objects and are checked when the code runs, so `"1" + 1` raises `TypeError` instead of guessing.

### Q2. What is the difference between `is` and `==`?

`==` compares values, `is` asks if both names point to the same object. Use `is` only for `None` and sentinels.

### Q3. Which values are falsy?

`None`, `False`, zero, and empty strings and collections. That is why you write `is not None` when `0` or an empty value is valid.

### Q4. How do you store money?

`Decimal` created from strings, or integer cents. A `float` is a binary number and can't hold `0.1` exactly.

### Q5. How does Python pass arguments?

It passes a reference to the object. The function can change your list, but it can't make your variable point to something else.

### Q6. What is wrong with `def add(x, items=[])`?

The default list is created once, when `def` runs, and all calls share it. Use `None` and create the list inside.

### Q7. Shallow copy or deep copy?

A shallow copy is a new outer container with the same inner objects. `copy.deepcopy` copies everything below, and it is slow.

### Q8. What can be a dict key?

Any hashable object: its hash never changes, and equal objects have equal hashes. A tuple works only if everything inside it is hashable.

### Q9. List, tuple, set or dict?

A list for ordered data that changes, a tuple for a small fixed record, a set for membership, a dict for lookup by key. `in` is O(n) on a list and O(1) on average on a set or dict.

### Q10. What do `*args` and `**kwargs` do?

They collect extra positional arguments into a tuple and extra keyword arguments into a dict. In a call, the same stars unpack them.

### Q11. Why do all lambdas made in a loop return the last value?

A closure keeps the variable, not its value, and reads it when it is called. Bind the value early with `lambda n=n: n`.

### Q12. `@classmethod` or `@staticmethod`?

A class method receives the class, so it suits alternative constructors that also work for subclasses. A static method receives nothing: often a plain function in the module is better.

### Q13. What is the MRO?

The order in which Python searches classes for an attribute. `super()` means "the next class in that order", which can be a sibling and not only the parent.

### Q14. You define `__eq__`. What happens to `__hash__`?

Python sets it to `None`, and the objects can't be dict keys any more. Define a hash from the same fields that never change, or use a frozen dataclass.

### Q15. Dataclass or Pydantic model?

Pydantic at the border, where data is not trusted: it validates and converts. A dataclass inside, because it only generates methods and checks nothing.

### Q16. Protocol or abstract base class?

A Protocol describes a shape, and any class with the right methods fits. An ABC is a parent class: use it when subclasses share code and you want an error for missing methods at creation.

### Q17. Which exceptions should you catch?

The narrowest type that you can really handle. A bare `except:` also catches `KeyboardInterrupt` and `CancelledError`, which must pass.

### Q18. What does `raise NewError(...) from error` do?

It stores the original exception as the cause, so the traceback shows both. Use it to translate errors between layers.

### Q19. How do you fix a circular import?

Move the shared part to a third module, or turn one dependency around. An import inside a function or under `TYPE_CHECKING` helps, but it often hides a design problem.

### Advanced Python

### Q20. Iterable or iterator?

An iterable can give you a new iterator each time, like a list. An iterator gives its values once, and then it is empty.

### Q21. What happens when you call a generator function?

Nothing in the body runs. You get a generator object, and the first `next()` runs the code up to the first `yield`.

### Q22. What does `@decorator` above a function mean?

`func = decorator(func)`. The decorator runs once, when the function is defined, and the wrapper runs on every call.

### Q23. Why `functools.wraps`?

It copies the name, the docstring and a link to the original function. FastAPI reads the signature through that link, so without it your route loses its parameters.

### Q24. What does `with` guarantee?

If `__enter__` succeeded, `__exit__` runs on every way out, also after an exception or a `return`. It does not run when the process is killed.

### Q25. What is a descriptor?

An object on the class with a `__get__` or `__set__` method that controls attribute access. Methods, `property` and SQLAlchemy columns all work this way.

### Q26. Why is `lru_cache` on a method risky?

`self` becomes part of the key, so the cache keeps each object alive. Use `cached_property` for a value per object.

### Q27. How do you handle dates and times?

Only aware datetimes: `datetime.now(UTC)` in code and `timestamptz` in Postgres. For a future event chosen by a person, store the local time and the zone name.

### Type hints

### Q28. `Any` or `object`?

Both accept everything. `Any` switches checking off and spreads. `object` forces you to narrow the type before you use it.

### Q29. Is `name: str | None` an optional field in Pydantic?

No. It may be null, but it is still required. Only a default value makes it optional.

### Q30. Why is `list[Dog]` not a `list[Animal]`?

Because someone could append a `Cat` through the second name. For read-only use, accept `Sequence[Animal]`, which is covariant.

### Q31. How do you add types to a large old codebase?

With a ratchet: gentle settings everywhere, strict for new and important modules, and a list of old errors that may only become shorter. CI blocks new ones.

### Runtime internals

### Q32. What is the GIL?

A lock that lets one thread at a time run Python bytecode in a process. It is released during blocking I/O and in some C code, so threads help with waiting but not with Python computing.

### Q33. Is the GIL gone in Python 3.15?

No. The free-threaded build is officially supported since 3.14, but it is a separate, optional build. The default build still has the GIL.

### Q34. How does Python free memory?

By counting references: an object goes away when its count reaches zero. A garbage collector finds the groups that only point at each other. Swift's ARC has the counting but not the collector, so there you need `weak`.

### Q35. The memory of your service keeps growing. What is the usual cause?

Something still reachable: a cache without a limit, a global list, stored exceptions. Compare two `tracemalloc` snapshots, or use `memray` when native code is involved.

### Q36. Why is a dict lookup O(1)?

The hash of the key gives a position in a table. On a collision, Python tries other positions, so the average stays constant and only the worst case is O(n).

### Q37. Why is Python slow, and when does it matter?

Each operation goes through the interpreter with objects and type checks. It matters in tight loops, and hardly at all when a service waits for the database.

### Concurrency and asyncio

### Q38. Threads, asyncio or processes?

Asyncio for very many waiting connections with async libraries. Threads for blocking libraries. Processes for Python code that computes and needs several cores.

### Q39. What does calling an `async def` function do?

It returns a coroutine object, and nothing runs. It starts when you await it or put it into a task.

### Q40. Do two awaits in a row run at the same time?

No, the second starts after the first is finished. For overlap you need tasks, best in a `TaskGroup`.

### Q41. `gather` or `TaskGroup`?

On an error, `TaskGroup` cancels the other tasks and raises all errors as a group. `gather` raises the first error and leaves the others running. `TaskGroup` is the default.

### Q42. Why can a task from `create_task` disappear?

The event loop keeps only a weak reference, so the task may be collected before it ends. Keep your own reference, or use a `TaskGroup`.

### Q43. How does cancellation work?

`cancel()` is a request: `CancelledError` is raised in the task at its current or next `await`. Clean up in `finally` and always raise it again.

### Q44. Can asyncio code have races without threads?

Yes, across an `await`: another task can change the data while you wait. Check and change without an `await` between, or use a lock.

### Q45. You must call a blocking library from async code. How?

`await asyncio.to_thread(func, ...)`, with a timeout inside the blocking call itself. Pure Python computing belongs in a process.

### Q46. `def` or `async def` for a FastAPI endpoint?

`async def` when everything you wait for is async. A plain `def` with a blocking library, because FastAPI runs it in a thread. A blocking call in `async def` is the worst mix.

### Q47. How do you prevent a deadlock?

Take locks always in the same order, keep the locked part short, and use timeouts. The same rule works for row locks in Postgres.

### Q48. What is backpressure?

A full queue makes the producer wait or refuse work. Without a `maxsize`, a fast producer fills the memory instead.

### Q49. How do you find what blocks the event loop?

Measure loop lag in production, take a stack dump with `py-spy dump`, and use asyncio debug mode locally: it logs every callback over 100 ms.

### Tooling and packaging

### Q50. What is a virtual environment?

A folder with its own packages and a link to a Python installation. One environment holds only one version of each package, so each project gets its own.

### Q51. `pyproject.toml` or the lock file?

`pyproject.toml` says what you want, the lock file says exactly what you get, with hashes. Commit both, and install from the lock in CI and production.

### Q52. What does Ruff do, and what doesn't it do?

It lints and formats, very fast. It does not check types, so you still need mypy, pyright or ty.

### Web APIs and FastAPI

### Q53. What does idempotent mean?

Repeating the request has the same effect as sending it once. `GET`, `PUT` and `DELETE` are idempotent by definition. A `POST` needs an idempotency key to be safe to retry.

### Q54. `401`, `403` or `404`?

`401`: I don't know who you are. `403`: I know you, and you may not. For another user's object I often answer `404`, so that I don't confirm that it exists.

### Q55. What is ASGI?

The agreed interface between an async server such as uvicorn and your app: a function with `scope`, `receive` and `send`. WSGI is the older, synchronous one.

### Q56. How many workers do you run?

For an async service about one per core, and usually one per container. Each worker has its own memory and its own connection pool, so count the database connections first.

### Q57. What does the response model do?

It filters, validates and documents the output. Fields that are not in it, such as a password hash, never leave the server.

### Q58. How do you implement `PATCH`?

An update model with optional fields, and `model_dump(exclude_unset=True)`. That keeps "not sent" apart from "set to null".

### Q59. What does `Depends` give you?

FastAPI calls the function for you, once per request, and shares the result. Tests replace it with `dependency_overrides`.

### Q60. Where do you commit in FastAPI?

In the service or endpoint, before the response. Code after `yield` in a dependency runs after the response by default, so a failed commit there would be invisible. `scope="function"` changes that.

### Q61. How do you keep all errors in one format?

Services raise domain errors, and exception handlers turn them into one shape with a stable `code`. Cover validation errors and unknown exceptions too, and never send `str(exc)` to the client.

### Q62. What is inside a JWT, and is it secret?

Claims such as `sub` and `exp`, with a signature. It is signed, not encrypted: anyone who has it can read it.

### Q63. How do you log out a user who has a JWT?

Keep access tokens short, and revoke the refresh token in the database. Rotate refresh tokens, and revoke the whole family when an old one comes back.

### Q64. How do you store passwords?

As an Argon2id hash with a salt, for example through `pwdlib`. It is slow on purpose, so run it in a thread, not on the event loop.

### Q65. Offset or keyset pagination?

Offset reads and throws away all earlier rows, and pages shift when data changes. Keyset continues after the last row and stays fast, but it can't jump to page 50.

### Q66. How do you change an API that old app versions still use?

Add, never rename or remove. For a real break, run both versions and measure how many users are on the old one before you delete it.

### Q67. SSE or WebSockets?

SSE for one direction, server to client, over normal HTTP. WebSockets when both sides send often. A closed mobile app needs push for both.

### Q68. When is `BackgroundTasks` enough?

For small work that may be lost. It runs in the same process, without retry, so important work goes to a queue.

### Q69. FastAPI or Django?

FastAPI for APIs with typed contracts and much waiting. Django when you want the admin, authentication and ORM ready from one source. The knowledge of the team often decides.

### Databases with SQLAlchemy

### Q70. What is a SQLAlchemy session?

One unit of work: the objects it tracks, an identity map and one transaction. Use one per request or job, and never share it between tasks or threads.

### Q71. `flush` or `commit`?

`flush` sends the SQL inside the open transaction. `commit` flushes and makes it permanent, so others can see it.

### Q72. What is N+1, and how do you fix it?

One query for a list, and then one more for each item, because of lazy loading. Use `selectinload` for collections and `joinedload` for single objects.

### Q73. Why not two `joinedload` on two collections?

The rows multiply: 10 orders times 10 comments gives 100 rows for one user. `selectinload` sends one extra query per collection instead.

### Q74. What causes `MissingGreenlet`?

Lazy loading in async code: reading an attribute would need a query, and there is no `await`. Load everything in the query, and use `expire_on_commit=False`.

### Q75. `WHERE` or `HAVING`?

`WHERE` filters rows before grouping, `HAVING` filters the groups after it.

### Q76. Why is `NOT IN` with a subquery dangerous?

One null in the subquery makes the result empty. Use `NOT EXISTS`, in SQLAlchemy `~exists()` or `~Parent.children.any()`.

### Q77. What is a window function?

A calculation over related rows that keeps every row. `row_number()` with `PARTITION BY` gives the newest three orders of each user.

### Q78. What is a composite index good for?

Queries that use its first columns. Put the columns compared with `=` first, then the range or sort column.

### Q79. Why does Postgres ignore your index?

Many rows match, the table is small, a function wraps the column, or the statistics are old. Read `EXPLAIN ANALYZE` and compare estimated with actual rows.

### Q80. Does Postgres index foreign keys?

No. It creates indexes only for primary keys and unique constraints. Add the index yourself, or joins and deletes of the parent become slow.

### Q81. What is MVCC?

An update writes a new version of the row, and each statement or transaction sees a snapshot. So readers and writers don't block each other, and vacuum removes old versions later.

### Q82. How do you prevent a lost update?

An atomic `UPDATE` with the condition inside, a row lock with `FOR UPDATE`, or a version column that must match. Reading, calculating in Python and writing back is the bug.

### Q83. What do you do on a serialisation failure or a deadlock?

Run the **whole** transaction again, from the first read, with a small random wait and a maximum number of attempts.

### Q84. How do you size a connection pool?

Instances times workers times the pool with its overflow must stay below the limit of the database. Then keep connections for a short time: no slow external call while you hold one.

### Q85. How do you add a required column to a large live table?

Add it as nullable, let new code write it, and fill old rows in batches. Then add a `NOT VALID` check, validate it, and set `NOT NULL`. Always with a `lock_timeout`.

### Q86. When do migrations run in a deploy?

Once, before the new code, and compatible with the old code that still runs. Roll back the code, not the data.

### Q87. UUIDv4, UUIDv7 or `bigint` as a primary key?

`bigint` is small and fast. UUIDv7 can be made anywhere and is ordered by time, so the index stays compact, but it shows when the row was created. UUIDv4 is random and spreads inserts over the whole index.

### Q88. In which order do you scale Postgres?

Fix the queries, take a bigger server, add a pooler, cache, add read replicas, then partition. Sharding comes last.

### Caching, queues and integration

### Q89. How does cache-aside work?

Read Redis, on a miss read Postgres and store the result with a TTL. On a write, commit first and then delete the key.

### Q90. What is a cache stampede?

A popular key expires and many requests rebuild it at once. Let one of them do the work (single flight), and add jitter to the TTL.

### Q91. Is a Redis lock safe?

It is good for avoiding duplicate work. It can expire while you still work, so for correctness use a constraint, a row lock or a fencing token.

### Q92. Why must a job be idempotent?

A worker can crash after the work and before the acknowledgement, and then the job runs again. A unique key in the same transaction makes the second run harmless.

### Q93. What problem does the outbox solve?

Saving to the database and publishing to a broker can't be one transaction. Write the event to a table in the same transaction, and let a separate process publish it.

### Q94. Queue or log?

A queue such as RabbitMQ or SQS removes a message after it is handled. A log such as Kafka keeps it, so several groups read at their own speed and can read again.

### Q95. When is a retry correct?

When the error can heal, the call is safe to repeat, and only one layer retries. Add exponential backoff, jitter and a total deadline.

### Q96. What does a circuit breaker do?

After many failures it stops calling the broken service for a while and fails fast. A few test calls then decide if it closes again.

### Q97. How do you receive a webhook safely?

Check the signature on the raw body and the timestamp, store the event id as unique, answer `2xx` fast, and do the work in a job. Lost webhooks need a regular reconciliation.

### Architecture

### Q98. What does dependency inversion look like in Python?

The service defines a small Protocol for what it needs, and the adapter fits it. Real objects are connected in one place, at the edge.

### Q99. How do you do a singleton in Python?

Create one object at start-up and pass it in. A module-level object is also one instance, but as a global it makes tests and settings harder.

### Q100. Who commits in a layered service?

The use case, in the service layer. A repository never commits, because it can't know if more steps belong to the same transaction.

### Q101. When do you split a monolith?

When a part needs its own scaling, release rhythm or team, and its boundary is already clean. Before that, a modular monolith is cheaper.

### Testing and performance

### Q102. Where do you patch?

In the module that uses the name, not where it is defined. Add `autospec=True`, so that a wrong call fails.

### Q103. Would you mock the database?

No. I run a real Postgres in a container and roll back a transaction after each test. A mocked session proves only that I called it.

### Q104. What do you do with a flaky test?

Find what it doesn't control: time, order, shared state, network. Quarantine it with an owner and a date, and remember that it may show a real race.

### Q105. How do you start with a slow endpoint?

Measure where the time goes: number of queries, slow queries, waiting for the pool, external calls, serialising. A profiler comes after that, when the time is in Python itself.

### Q106. Why p95 and p99, and not the average?

The average hides the slow requests, and a screen with ten calls meets them often. Never average percentiles of several servers: merge the histograms.

### Q107. What does Little's law say?

Requests in progress equal rate times duration. 200 per second at 50 ms means 10 at the same time, and that sizes your pools.

### Delivery and operations

### Q108. How do you make a small, safe Python image?

A multi-stage build on a `slim` base, dependencies before code for the cache, and a non-root user. No secrets in any layer, because later layers can't remove them.

### Q109. Your container always stops with exit code 137. Why?

It got `SIGKILL`: out of memory, or it didn't stop in time. For the second case, check that the app is PID 1 through the JSON form of `CMD` and handles `SIGTERM`.

### Q110. `502` or `504` from Nginx?

`502`: no working app answered, so check if the process runs and listens. `504`: the app was too slow, so look for slow queries or a blocked loop.

### Q111. Liveness or readiness?

A failed liveness probe restarts the container. A failed readiness probe only stops the traffic. Never check the database in liveness.

### Q112. A secret was pushed to the repository. What now?

Revoke and replace it first. Removing it from the history comes later, because someone may already have copied it. Then check how it was used.

### Q113. What is the most common serious API weakness?

Broken object-level authorisation: a user changes the id in the URL and sees someone else's data. Put the owner in the query, and test with a second user.

### Q114. How do you prevent SQL injection?

Values go in as bound parameters, which SQLAlchemy does for you. Never build SQL with f-strings, and choose sort columns from a fixed list, because names can't be parameters.

### Q115. Does CORS protect your API?

No. It is a rule for browsers about which sites may read a response. Mobile apps and scripts ignore it, so every request still needs authentication.

### Q116. Logs, metrics or traces?

Metrics show that something is wrong, traces show where, logs show why. A shared trace id connects them.

### Q117. What is an error budget?

The failures your target allows: 99.9% in 30 days is about 43 minutes. When it is used up, the team works on stability before new features.

### System design and senior questions

### Q118. What are your first five minutes in a design round?

Clarify the users, the main actions and what is out of scope. Then one estimate that ends with a decision. No boxes before that.

### Q119. How do you guarantee that a seat is not sold twice?

With a unique constraint or a conditional update in Postgres. A hold is a row with an end time, not an open lock. Redis may only help with speed.

### Q120. How do you design a payment that may time out?

Save it as `pending` with an idempotency key before the call. A timeout means "unknown", so a webhook or a status job decides the end, and a daily reconciliation finds the rest.

### Q121. Production is down. What do you do first?

Make the damage smaller: roll back or switch the feature off, and tell people. Look for the root cause when users are fine again.

### Q122. You don't know the answer. What do you say?

Say so, say what you do know, and how you would find out. A guess in a confident voice costs more trust than a gap.

## Recap

- Answer in three beats: what it is, how it works, one trade-off. Then stop.
- Names point to objects, assignment never copies, and defaults are created once.
- The GIL protects the interpreter. Your data needs locks, constraints or atomic updates.
- Async is for waiting. One blocking call stops the whole worker.
- One session per unit of work, commit before the response, and load relationships on purpose.
- Every network call can fail, repeat or stay unknown: timeouts, idempotency and an outbox.
- Measure first: count queries, read the plan, look at p95 and p99.
- Every limit is per process. Multiply by workers and instances.
- Go back to a topic only for the questions you missed twice, then rest.
