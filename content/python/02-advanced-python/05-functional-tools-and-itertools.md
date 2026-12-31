---
title: Functional Tools and itertools
summary: "How functools, itertools and operator help you build pipelines and caches, and the traps in lru_cache, groupby and shared iterators."
level: core
tags: [python, functools, itertools, operator, caching]
checked: 2026-12-23
---

## Overview

Three small standard library modules help you work with functions and sequences:

- **`functools`**: tools that take a function and give you a new one. They can cache its results, fix some of its arguments, or choose an implementation by type.
- **`itertools`**: building blocks for loops. Each one takes iterables and returns a lazy **iterator**, an object that produces one item at a time.
- **`operator`**: normal functions for things that are usually syntax, such as `a + b`, `row["price"]` or `user.name`.

Interviewers ask about them for two reasons. First, they show whether you write Python or translate another language into Python. Second, `lru_cache` hides real production bugs: memory leaks, stale data and caches that differ between server processes.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** you chain methods: `list.where(...).map(...).take(5)`. Python has no such methods on `list`. You use a comprehension for map and filter, and `itertools` functions for the rest. The results are lazy, like Swift's `lazy` sequences, Kotlin's `Sequence` and Dart's `Iterable`, but with one big difference: most can be read **only once**.

## How it works under the hood

### `lru_cache`: a dictionary in front of your function

`@lru_cache(maxsize=128)` replaces your function with a wrapper. The wrapper does this on every call:

1. Build a **key** from the arguments. So every argument must be **hashable**.
2. Look the key up in a dictionary.
3. Hit: return the stored object. Your function does not run.
4. Miss: run the function, store the result, and drop the oldest entry if the cache is full.

LRU means "least recently used": the entry nobody asked for in the longest time goes first. `@cache` is simply `lru_cache(maxsize=None)`: no limit, so nothing is ever dropped.

```mermaid
flowchart TD
  A["Call with arguments"] --> B["Build a key from the arguments"]
  B --> C{"Key in cache?"}
  C -->|yes| D["Return the stored object"]
  C -->|no| E["Run the function"]
  E --> F["Store the result, drop the oldest if full"]
  F --> D
```

Four details matter in interviews:

- The cache keeps **strong references** to arguments and results, so they stay in memory.
- The result is **the same object** each time, not a copy.
- **Exceptions are not cached.** A failing call runs again next time.
- The cache is **safe to use from threads**, but two threads can miss together and both run the function.

### `itertools`: small lazy machines

An `itertools` function does no work when you call it. It returns an object that keeps a reference to the source iterator and a little state. Work happens only when something asks for the next item, such as a `for` loop, `list()` or `sum()`.

That gives you constant memory for long inputs. It also means that several iterators can share **one source**. If one of them moves forward, the others see it. This explains most `groupby` and `tee` bugs.

### The tools worth remembering

| Tool | What it does |
| --- | --- |
| `chain(a, b)` | One iterable after another |
| `chain.from_iterable(x)` | Flattens one level |
| `islice(it, 10)` | Slicing for any iterator |
| `batched(it, 100)` | Tuples of up to 100 items (3.12) |
| `pairwise(it)` | Overlapping pairs: (a, b), (b, c) |
| `groupby(it, key)` | Runs of neighbours with the same key |
| `accumulate(it)` | Running totals |
| `takewhile`, `dropwhile` | Take, or skip, while a test is true |
| `zip_longest(a, b)` | `zip` that fills the shorter one |
| `product`, `combinations` | Nested loops, choices without order |
| `count`, `cycle`, `repeat` | Endless sources |
| `tee(it, 2)` | Two iterators from one, with a buffer |

## Code examples

### `partial`: fix some arguments now

`partial` returns a callable that remembers arguments. Use it where an API wants a function with fewer parameters than yours has.

```python
from functools import partial

def send(channel: str, user_id: int, text: str, *, retries: int = 0) -> str:
    return f"{channel} to {user_id}: {text} (retries={retries})"

push = partial(send, "push", retries=3)

print(push(7, "Order shipped"))  # -> push to 7: Order shipped (retries=3)
print(push(7, "Hi", retries=0))  # -> push to 7: Hi (retries=0)
print(push.func.__name__, push.args)  # -> send ('push',)
```

`partial` stores the **values** at creation. A `lambda` reads its variables later, when it is called. That is why `partial` fixes the late-binding bug in loops.

Positional arguments are filled from the left. Since 3.14 you can leave a gap with `functools.Placeholder`: `partial(send, Placeholder, 7)` fixes only the second argument.

### `lru_cache`: see hits and misses

```python
from functools import lru_cache

@lru_cache(maxsize=2)
def exchange_rate(currency: str) -> float:
    print("loading", currency)
    return {"EUR": 1.0, "USD": 1.1, "GBP": 0.9}[currency]

exchange_rate("EUR")
exchange_rate("EUR")   # a hit: nothing printed
exchange_rate("USD")
exchange_rate("GBP")   # the cache holds 2, so EUR is dropped
exchange_rate("EUR")   # a miss again
print(exchange_rate.cache_info())
exchange_rate.cache_clear()
```

```text
loading EUR
loading USD
loading GBP
loading EUR
CacheInfo(hits=1, misses=4, maxsize=2, currsize=2)
```

`cache_info()` is how you prove that a cache helps. `cache_clear()` empties it, which you need between tests.

### `cached_property`: compute once per object

```python
from functools import cached_property

class Report:
    def __init__(self, amounts: list[int]) -> None:
        self.amounts = amounts

    @cached_property
    def total(self) -> int:
        print("computing")
        return sum(self.amounts)

report = Report([10, 20])
print("total" in report.__dict__)  # -> False
_ = report.total                   # -> computing
print(report.total)                # -> 30
print("total" in report.__dict__)  # -> True
del report.total                   # forget the value
```

The value is stored in the **instance's own `__dict__`**. It disappears with the object, so there is no leak. It is like a Swift `lazy var`, and `del` resets it. It has no lock, so two threads can compute it twice.

### `singledispatch`: choose a function by type

`singledispatch` picks an implementation from the type of the **first argument**. It is useful when you can't add a method to the types, for example when you turn values into JSON.

```python
import json
from datetime import date
from decimal import Decimal
from functools import singledispatch

@singledispatch
def to_json(value: object) -> object:
    raise TypeError(f"Cannot serialise {type(value).__name__}")

@to_json.register
def _(value: Decimal) -> str:
    return str(value)

@to_json.register
def _(value: date | set) -> object:
    return value.isoformat() if isinstance(value, date) else sorted(value)

order = {"total": Decimal("9.90"), "day": date(2026, 12, 1), "tags": {"b", "a"}}
print(json.dumps(order, default=to_json))
```

```text
{"total": "9.90", "day": "2026-12-01", "tags": ["a", "b"]}
```

The first function is the fallback for all other types. Subclasses use the closest registered parent.

### `batched`, `chain` and `islice` in a pipeline

```python
from itertools import batched, chain, islice

pages = [[1, 2, 3], [4, 5], [6, 7, 8, 9]]

ids = chain.from_iterable(pages)     # flatten, lazily
first_seven = islice(ids, 7)         # stop after seven
for batch in batched(first_seven, 3):
    print(batch)
print(next(ids))                     # the source stopped exactly here
```

```text
(1, 2, 3)
(4, 5, 6)
(7,)
8
```

`batched(..., strict=True)` (3.13) raises `ValueError` if the last batch is short.

### Batches with SQLAlchemy

Loading a big import in one statement uses a lot of memory and holds a long transaction. `batched` keeps each step small.

```python
import os
from itertools import batched, groupby
from operator import attrgetter
from sqlalchemy import create_engine, insert, select
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

class Base(DeclarativeBase):
    pass

class Sale(Base):
    __tablename__ = "sales"
    id: Mapped[int] = mapped_column(primary_key=True)
    city: Mapped[str]
    amount: Mapped[int]

engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.create_all(engine)

rows = ({"city": "Rome" if i % 3 else "Oslo", "amount": i} for i in range(2500))
with Session(engine) as session:
    for batch in batched(rows, 1000):
        session.execute(insert(Sale), list(batch))
        session.commit()
        print(len(batch))
```

```text
1000
1000
500
```

`rows` is a generator expression, so the 2500 dictionaries never exist at the same time.

### `groupby` needs sorted input

`groupby` starts a new group **each time the key changes**. It does not collect all equal keys, as SQL `GROUP BY` does. So sort by the same key first. Here the database does the sorting:

```python
with Session(engine) as session:
    stmt = select(Sale).where(Sale.id <= 6).order_by(Sale.city, Sale.id)
    sales = session.scalars(stmt)
    for city, group in groupby(sales, key=attrgetter("city")):
        print(city, [sale.amount for sale in group])
```

```text
Oslo [0, 3]
Rome [1, 2, 4, 5]
```

If you only need totals per city, use `func.sum` with `group_by` in the query. Use `groupby` when you need the objects themselves.

### `operator`: readable keys

```python
from operator import attrgetter, itemgetter, methodcaller

rows = [("Oslo", 3), ("Rome", 1), ("Oslo", 1)]

print(sorted(rows, key=itemgetter(0, 1)))
print(max(rows, key=itemgetter(1)))
print(list(map(methodcaller("upper"), ["a", "b"])))
print(attrgetter("real.denominator")(5))
```

```text
[('Oslo', 1), ('Oslo', 3), ('Rome', 1)]
('Oslo', 3)
['A', 'B']
1
```

`itemgetter(0, 1)` returns a tuple, so you sort by two columns at once. `attrgetter` accepts dotted names.

## Pitfalls and interview traps

> [!TRAP]
> **`lru_cache` on a method keeps objects alive.** `self` is part of the key, and the cache belongs to the class. Every instance stays in memory until it is evicted, or forever with `@cache`. Use `cached_property`, or cache a module-level function that takes only the values it needs.

> [!TRAP]
> **A cached mutable result is shared.** If a caller appends to the returned list, every later caller gets the changed list. Return a tuple or a frozen object.

> [!TRAP]
> **`@lru_cache` on an `async def` function caches the coroutine, not the result.** The second `await` fails with `RuntimeError: cannot reuse already awaited coroutine`. Cache the awaited value yourself, or use a library made for async.

> [!TRAP]
> **`groupby` on unsorted data gives repeated groups.** No error appears, only wrong numbers. Building a dictionary from it silently keeps the last group for each key.

> [!TRAP]
> **`list(groupby(...))` loses the groups.** All groups share one source. Moving to the next group throws away the previous one, so every saved group is empty. Convert each group to a list inside the loop.

> [!WARNING]
> `f(1)` and `f(x=1)` are different cache keys, so the function runs twice. Equal values of different types may share an entry: after `f(1, 2)`, the call `f(1.0, 2)` returns the stored result. Set `typed=True` to keep types apart.

## Interview questions

### Q1. What does `functools.partial` do, and when is it better than a lambda?

It creates a new callable with some arguments already filled in. Calling it adds your new arguments and runs the original function.

I use it to adapt a function to an API that expects fewer parameters, such as a callback or `run_in_executor`, which does not accept keyword arguments. Compared with a lambda, it saves the values when it is created, so it avoids the late-binding bug in loops. It can also be pickled if the function can, so it works with process pools, where a lambda fails. For a one-line expression, a lambda is still easier to read.

### Q2. What is the difference between `cache` and `lru_cache`?

`cache` is `lru_cache(maxsize=None)`: an unlimited dictionary. It never drops anything, so it is slightly simpler and faster per call.

`lru_cache` has a limit, 128 by default, and drops the least recently used entry. In a script with a small set of inputs, `cache` is fine. In a server I use `lru_cache` with an explicit size, because arguments that come from users can grow without limit. An unlimited cache keyed by user input is a memory leak that an attacker can control.

### Q3. Why must the arguments of a cached function be hashable?

The arguments become a dictionary key, and dictionary keys must be hashable. A list or a dict as an argument raises `TypeError: unhashable type`.

The usual fix is to pass a tuple, a `frozenset` or a frozen dataclass. That is also a good hint about design: if an argument can change, a cached answer for it could be wrong. If converting the input costs as much as the work itself, the cache is not worth it.

### Q4. What does this print?

```python
from functools import lru_cache

@lru_cache
def permissions(role: str) -> list[str]:
    return ["read"]

permissions("admin").append("delete")
print(permissions("admin"))  # -> ['read', 'delete']
```

It prints `['read', 'delete']`. The first call stores the list and returns **that same list**. The caller changes it, and the second call returns the changed object from the cache.

In a real service this is serious: one request changes permissions for all later requests in that process. The fix is to return an immutable value, such as a tuple or `frozenset`. A copy at each call site also works, but one person will forget it.

### Q5. Why can `lru_cache` on a method leak memory? How do you fix it?

The decorator runs once, when the class is created. So there is one cache for **all instances**, and `self` is part of each key. The cache holds a strong reference to every instance it has seen.

```python
import gc, weakref
from functools import lru_cache

class Client:
    @lru_cache
    def config(self) -> str:
        return "ok"

client = Client()
client.config()
ref = weakref.ref(client)
del client
gc.collect()
print(ref() is not None)  # -> True
Client.config.cache_clear()
print(ref() is None)      # -> True
```

The object survives `del`, and only clearing the cache frees it. For a value without parameters I use `cached_property`, which stores the result on the instance. With parameters, I cache a module-level function that receives plain values, or keep a dictionary on the instance.

### Q6. `cached_property` or `property` with `lru_cache`: what is the difference?

`cached_property` stores the value in the instance's `__dict__` under the same name. The next read finds it there and never reaches the function. It dies with the object, and `del obj.name` resets it.

`property` plus `lru_cache` stores the value in a class-level cache keyed by `self`. That needs a hashable instance and keeps it alive.

`cached_property` has two limits. It needs a `__dict__`, so it fails on a class with `__slots__` that has none. And since 3.12 it has no lock, so threads can compute the value twice. It also does not notice when the data it came from changes.

### Q7. How does `itertools.groupby` differ from SQL `GROUP BY`?

SQL collects all rows with the same key, wherever they are. `groupby` only joins **neighbours** with the same key. If the input is not sorted by that key, one key can appear several times.

It works that way because it is lazy: it reads one item at a time and remembers only the current key. That lets it work on a stream larger than memory. When the data is not sorted, I use a `defaultdict(list)`, which is O(n) instead of the O(n log n) of sorting, but keeps everything in memory.

### Q8. What is wrong with this code?

```python
from itertools import groupby

words = ["ant", "axe", "bee"]
groups = dict(groupby(words, key=lambda w: w[0]))
print(list(groups["a"]))  # -> []
```

The groups are empty. Each group is not a list. It is a small iterator that reads from the **same source** as `groupby`. When `dict()` asks for the next key, `groupby` skips the rest of the current group, so nothing is left to read later.

The fix is to materialise each group before moving on: `{k: list(g) for k, g in groupby(...)}`. The same idea explains many iterator bugs: check who else is reading from the source.

### Q9. When would you use `reduce`, and why do many Python developers avoid it?

`reduce` combines items into one value by applying a function again and again. For sums, products, minimum, maximum and joins, Python has clearer tools: `sum`, `math.prod`, `min`, `max`, `any` and `"".join`.

I use `reduce` when the combining step is an operator and there is no built-in, for example merging many sets with `reduce(operator.or_, sets, set())`. I always give the third argument, the start value, because without it an empty input raises `TypeError`. If the lambda needs more than one short expression, a loop with a named variable is easier to read and debug.

### Q10. When does `tee` make memory usage worse than a list?

`tee` gives you two independent iterators from one. To do that, it must keep every item that one of them has read and the other has not.

If both move together, the buffer stays small. That is the good case. If you read the first one to the end before touching the second, `tee` has stored everything, with more overhead than a list. Then `list()` once is simpler and faster. `tee` is also not thread-safe, and you must not use the original iterator after calling it. For looking at neighbours I use `pairwise`, not `tee`.

### Q11. How would you choose between `singledispatch`, methods, `match` and a dictionary of functions?

If I own the classes, a method is the first choice: the behaviour lives with the data. If I don't own them, or the behaviour does not belong there (JSON output, for example), `singledispatch` lets each module register its own type without editing a central function.

`match` is best for a small, closed set of cases that I want to see in one place, or when the shape of the data matters and not only its type. A dictionary is best when I choose by a value, such as an event name.

The limits of `singledispatch`: only the first argument counts, and it can't see inside generics. `list[int]` and `list[str]` are both just `list`.

### Q12. You added `lru_cache` to a database lookup in FastAPI. What can go wrong in production?

> [!SENIOR]
> A strong answer names the process model first: the cache lives in one process, and a service usually runs several.

There are four problems:

- **Several copies.** Each worker process has its own cache. After an update, one worker returns the new value and another the old one. Users see values that change back and forth.
- **No expiry.** `lru_cache` has no time limit, so stale data lives until a restart.
- **ORM objects.** A cached SQLAlchemy object belongs to a closed session. Loading a lazy relationship on it raises `DetachedInstanceError`.
- **Keys.** If the session is an argument, each request has a new one: no hits, and sessions kept alive.

`lru_cache` is right for data that can't change while the process lives, such as parsed settings. For shared data, I use Redis with an expiry time and invalidate after a write. I cache plain values, never ORM objects.

### Q13. A cache is thread-safe, but your slow function still runs ten times at start-up. Why?

Thread-safe here means that the cache's internal structure is never damaged. It does **not** mean "one call per key". The function runs outside the lock, so ten threads that miss together all run it, and the last result is stored.

This is called a **cache stampede**. It hurts most when a popular entry disappears under load, because many requests hit the database at once. The solution is **single flight**: the first caller does the work and the others wait for its result, usually with one lock per key. For start-up, it is simpler to warm the cache before the server accepts traffic.

### Q14. In a review, a colleague replaced a clear loop with a chain of `map`, `filter`, `reduce` and `itertools`. What do you say?

I start from what the code must do, not from style rules. I ask whether the new version is measurably faster or uses less memory. For small lists it is usually neither.

Then I look at who will maintain it. In Python, comprehensions are the common form for map and filter, and a named generator function is the common form for a pipeline with several steps. It has a name, a docstring, and you can test it and set a breakpoint in it. I keep `itertools` where a single function says exactly what happens: `batched`, `pairwise`, `chain.from_iterable`.

If the discussion comes back often, I agree on a short team guideline, so that each review does not reopen it.

## Problem solving

### Problem 1: Find gaps in event times

You have a sorted, possibly very long stream of timestamps in seconds. Yield each gap longer than `limit` as `(start, end)`. Use constant memory.

#### Solution

A gap is a fact about two neighbours, so `pairwise` fits exactly.

```python
from collections.abc import Iterable, Iterator
from itertools import pairwise

def gaps(times: Iterable[int], limit: int) -> Iterator[tuple[int, int]]:
    for start, end in pairwise(times):
        if end - start > limit:
            yield start, end

print(list(gaps(iter([0, 5, 9, 40, 42, 90]), limit=10)))  # -> [(9, 40), (42, 90)]
print(list(gaps([], limit=10)))                           # -> []
```

Time is O(n) and memory is O(1), because `pairwise` keeps only the previous item. Empty and one-item inputs give no pairs, so they need no special case. A follow-up question is unsorted input: sorting costs O(n log n) and needs all the data in memory.

### Problem 2: Join small functions into a pipeline

Write `pipe(*steps)`. It returns one function that sends a value through every step, from left to right. With no steps, the value comes back unchanged. Use it to turn a title into a URL slug.

#### Solution

"Combine many items into one, step by step" is what `reduce` does. The value is the start, and each function is one item.

```python
import re
from collections.abc import Callable
from functools import partial, reduce
from operator import methodcaller
from typing import Any

def pipe(*steps: Callable[[Any], Any]) -> Callable[[Any], Any]:
    def run(value: Any) -> Any:
        return reduce(lambda result, step: step(result), steps, value)
    return run

slug = pipe(
    str.strip,
    str.lower,
    partial(re.sub, r"[^a-z0-9]+", "-"),
    methodcaller("strip", "-"),
)
print(slug("  Hello, New World! "))  # -> hello-new-world
print(pipe()(42))                    # -> 42
```

`re.sub` takes pattern, replacement and text. `partial` fills the first two, so one argument is left. `methodcaller("strip", "-")` calls `text.strip("-")`.

Say the trade-offs too. The types are lost, because each step may change the type and `Any` hides that. A loop inside `run` does the same as `reduce` and is easier to debug. For three fixed steps, a plain function with three lines is better. `pipe` is worth it when the list of steps is built at run time, for example from configuration.

## Recap

- `itertools` functions are lazy and usually single-use: work happens when you ask for an item.
- `lru_cache` is a dictionary keyed by arguments: they must be hashable, and results are shared objects.
- Set a `maxsize` in servers. `cache` never forgets.
- Don't put `lru_cache` on methods or `async def` functions. Use `cached_property` for a value per object.
- An in-process cache has no expiry and is different in every worker process.
- `groupby` joins only neighbours: sort by the same key first, and turn each group into a list before moving on.
- `batched`, `pairwise`, `islice` and `chain.from_iterable` cover most daily needs.
- `partial` saves values at creation; a lambda looks them up when it is called.
- `singledispatch` chooses by the type of the first argument only.
- A comprehension or a named generator is often clearer than `map`, `filter` and `reduce`.
