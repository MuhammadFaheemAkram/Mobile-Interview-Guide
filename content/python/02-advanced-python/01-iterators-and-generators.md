---
title: Iterators and Generators
summary: "How a for loop asks for values one at a time, how yield pauses a function, and how lazy pipelines process huge data in constant memory."
level: core
tags: [python, iterators, generators, memory]
checked: 2026-12-23
---

## Overview

A school uploads its list of pupils, the import ends without an error, and every class is still empty. The log has two lines:

```text
valid: 4812
saved: 0
```

```python
pupils = (parse(line) for line in upload)
print("valid:", sum(1 for p in pupils if p.email))
print("saved:", sum(1 for p in pupils if save(p)))
```

The round brackets make `pupils` a generator, and a generator can be read once. The first `sum` read it to the end. The second found nothing left, and for Python that is a normal, empty loop. With square brackets it would be a list and both lines would work, at the price of holding every pupil in memory.

An **iterator** is an object that hands out one value at a time, until it says "no more". Every `for` loop in Python works this way.

A **generator** is the easy way to make an iterator. The most common form is a function that uses `yield`. It gives one value, pauses, and continues from the same line when the next value is needed.

Interviewers like this topic for three reasons:

- It shows whether you know what a `for` loop does.
- It has a direct production use: reading a 5 GB file or a million rows without filling the memory of the server.
- `async`/`await` grew out of generators. A coroutine pauses at `await` in much the same way a generator pauses at `yield`.

## How it works under the hood

### Iterable and iterator are two different things

| Term | Must have | Example | Can you loop twice? |
| --- | --- | --- | --- |
| Iterable | `__iter__()`, which returns an iterator | `list`, `dict`, `str`, `range` | Usually yes |
| Iterator | `__next__()`, plus `__iter__()` returning itself | open file, `zip`, generator | No |

A list is like a book, and an iterator is like a bookmark in it. Each `for` loop over the list asks for a new bookmark, so two loops don't disturb each other. An iterator is only the bookmark: it moves forward and never goes back.

`iter(x)` calls `x.__iter__()`. `next(it)` calls `it.__next__()`. When there is nothing left, `__next__` raises `StopIteration`.

### What a for loop really does

These two pieces of code do the same thing:

```python
colours = ["red", "green"]

for colour in colours:
    print(colour)

it = iter(colours)         # ask the list for a new iterator
while True:
    try:
        colour = next(it)
    except StopIteration:  # the normal "finished" signal, not a failure
        break
    print(colour)
```

```text
red
green
red
green
```

So `StopIteration` is part of normal control flow. The `for` loop catches it for you.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** `__iter__` is Swift's `makeIterator()`, and `__next__` is `next()`. Swift returns `nil` at the end. Python can't use `None` for that, because `None` is a normal value that a sequence may contain, so it raises an exception instead.

### The same iterator, by hand and with yield

A class must store its position itself:

```python
class Countdown:
    def __init__(self, start: int):
        self.current = start

    def __iter__(self):
        return self              # an iterator returns itself

    def __next__(self) -> int:
        if self.current == 0:
            raise StopIteration
        self.current -= 1
        return self.current + 1

print(list(Countdown(3)))        # -> [3, 2, 1]
```

A generator function keeps the position in its local variables, so the code is only the logic:

```python
def countdown(start: int):
    while start > 0:
        yield start
        start -= 1

print(list(countdown(3)))        # -> [3, 2, 1]
```

### Where the paused function lives

When you call a normal function, Python makes a **frame**: the local variables plus the current position in the code. The frame disappears when the function returns.

Calling a generator function is different. It runs **none** of the body. It returns a generator object that owns a frame. Each `next()` runs that frame until the next `yield`, then stops and keeps everything in place.

```mermaid
stateDiagram-v2
  [*] --> Created: call the function
  Created --> Running: first next
  Running --> Suspended: yield
  Suspended --> Running: next or send
  Running --> Closed: return or exception
  Suspended --> Closed: close
  Closed --> [*]
```

You can watch the states:

```python
import inspect

def steps():
    print("body starts")
    yield 1

g = steps()                    # prints nothing: the body has not started
print(inspect.getgeneratorstate(g))
print(next(g))
print(inspect.getgeneratorstate(g))
print(next(g, "finished"))     # a default instead of StopIteration
print(inspect.getgeneratorstate(g))
```

```text
GEN_CREATED
body starts
1
GEN_SUSPENDED
finished
GEN_CLOSED
```

There is no thread and no scheduler here. The caller runs the generator's code on its own stack each time it calls `next()`.

### Lazy means "computed when asked"

A **generator expression** looks like a list comprehension with round brackets. It creates a generator and computes nothing yet.

Peak memory of adding one million squares, measured with `tracemalloc` on Python 3.13:

| Code | Peak memory |
| --- | --- |
| `sum([i * i for i in range(1_000_000)])` | about 40 MB |
| `sum(i * i for i in range(1_000_000))` | under 1 KB |

The list keeps a million integers alive at the same time. The generator keeps one.

The generator is not faster, though. On small inputs a list is often slightly quicker, because each `next()` has a small cost. Generators save **memory** and give you the **first result sooner**.

### return, and yield from

A generator may `return` a value. That value travels inside `StopIteration`, so a `for` loop ignores it. `yield from` gives it to you.

`yield from other` does two jobs: it yields everything from `other`, and then evaluates to the value that `other` returned.

```python
def read_page(page: list[int]):
    for row in page:
        yield row
    return len(page)              # not yielded: carried by StopIteration

def read_all(pages: list[list[int]]):
    total = 0
    for page in pages:
        total += yield from read_page(page)
    print("rows read:", total)

print(list(read_all([[1, 2], [3]])))
```

```text
rows read: 3
[1, 2, 3]
```

`yield from` also passes `send()`, `throw()` and `close()` through to the inner generator. A plain `for` loop with `yield` doesn't do that.

### send, throw and close

`yield` is an expression, so it can also **receive** a value. You will rarely write this, but interviewers ask about it because early coroutines were built on it.

| Method | What it does at the paused `yield` |
| --- | --- |
| `next(g)` | Continues; `yield` evaluates to `None` |
| `g.send(x)` | Continues; `yield` evaluates to `x` |
| `g.throw(exc)` | Raises `exc` there |
| `g.close()` | Raises `GeneratorExit` there, so `finally` blocks run |

```python
def running_average():
    total, count, average = 0.0, 0, None
    try:
        while True:
            value = yield average    # give the average, wait for a number
            total += value
            count += 1
            average = total / count
    finally:
        print("cleaned up")

avg = running_average()
next(avg)                # run to the first yield ("priming")
print(avg.send(10))
print(avg.send(20))
avg.close()
```

```text
10.0
15.0
cleaned up
```

You must call `next()` once first. A generator that has not started is not waiting at a `yield`, so it has nowhere to put the value.

## Code examples

### A pipeline over a large log file

This is the example to remember for interviews. Each step takes an iterable and yields results, so one line flows through all steps before the next line is read.

```python
from collections.abc import Iterable, Iterator
from pathlib import Path

def read_lines(path: Path) -> Iterator[str]:
    with path.open(encoding="utf-8") as file:
        for line in file:            # a file object is already lazy
            yield line.rstrip("\n")

def parse(lines: Iterable[str]) -> Iterator[tuple[str, int]]:
    for line in lines:
        route, status = line.split()
        yield route, int(status)

def server_errors(rows: Iterable[tuple[str, int]]) -> Iterator[str]:
    return (route for route, status in rows if status >= 500)
```

Now connect the steps. Nothing is read until `Counter` starts asking for values.

```python
from collections import Counter

log = Path("access.log")
log.write_text("/rides 200\n/pay 503\n/rides 200\n/pay 500\n/users 502\n")

failed = server_errors(parse(read_lines(log)))
print(Counter(failed).most_common(1))      # -> [('/pay', 2)]
```

```mermaid
flowchart TD
  A["Counter asks for a value"] --> B["server_errors"]
  B -->|next| C["parse"]
  C -->|next| D["read_lines"]
  D -->|reads one line| E["File on disk"]
```

The consumer pulls and each step pulls from the one before it. Memory stays flat, whether the file has five lines or fifty million.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** this is Swift's `lazy` collections, Kotlin's `Sequence` and Dart's lazy `Iterable`. One difference matters. A Dart `sync*` function or a Kotlin `sequence { }` can be looped again and starts from the beginning. A Python generator object works **once**.

### Hiding pagination from the caller

Many APIs return data in pages with a cursor. A generator turns that into one simple stream of items:

```python
from collections.abc import Callable, Iterator
from itertools import islice

FAKE_API = {None: ([1, 2], "a"), "a": ([3, 4], "b"), "b": ([5], None)}

def fetch(cursor: str | None) -> tuple[list[int], str | None]:
    print("request", cursor)
    return FAKE_API[cursor]

def all_items(fetch_page: Callable) -> Iterator[int]:
    cursor = None
    while True:
        items, cursor = fetch_page(cursor)
        yield from items
        if cursor is None:
            return

print(list(islice(all_items(fetch), 3)))
```

```text
request None
request a
[1, 2, 3]
```

`islice` takes three items, so the third page is never requested. The caller decides how much work is done, and does not know that pages exist.

### Streaming rows from Postgres through the ORM

`session.scalars(select(Event))` normally loads every row into memory first. The option `yield_per` makes SQLAlchemy use a server-side cursor and fetch in batches.

```python
import os
from collections.abc import Iterator
from sqlalchemy import create_engine, select
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

class Base(DeclarativeBase): ...

class Event(Base):
    __tablename__ = "events"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str]

def export_csv(session: Session) -> Iterator[str]:
    yield "id,name\n"
    query = select(Event).order_by(Event.id).execution_options(yield_per=500)
    for event in session.scalars(query):
        yield f"{event.id},{event.name}\n"

engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.create_all(engine)
with Session(engine) as session:
    session.add_all(Event(name=f"event{i}") for i in range(2_000))
    session.flush()
    lines = export_csv(session)
    print(next(lines) + next(lines), end="")
    print(sum(1 for _ in lines), "more lines")
engine.dispose()
```

```text
id,name
1,event0
1999 more lines
```

In FastAPI you would pass such a generator to `StreamingResponse`. The client starts to receive data at once, and the server holds one batch at a time.

## Pitfalls and interview traps

> [!TRAP]
> **Using a generator twice.** The second loop sees nothing, and there is no error. `max(gen)` after `sum(gen)` raises `ValueError` if you are lucky, and a silent empty result if you are not.

> [!TRAP]
> **Expecting errors at call time.** A validation line at the top of a generator function runs at the first `next()`, not when you call the function. To fail early, validate in a normal function that then returns an inner generator.

> [!TRAP]
> **Letting the resource close first.** `with open(p) as f: return (line for line in f)` returns a generator over a file that is already closed. Put the `with` inside the generator.

> [!TRAP]
> **`x in gen` consumes values.** Membership tests on an iterator read until they find a match, so everything up to it is gone.

> [!TRAP]
> **Changing a collection while looping over it.** Removing from a list makes the loop skip items. Adding keys to a dict raises `RuntimeError: dictionary changed size during iteration`. Loop over a copy (`list(d)`) or build a new collection.

> [!WARNING]
> A paused generator keeps its resources: an open file, a database cursor, a transaction. If the consumer stops halfway, they stay open until the generator is closed or freed.

## Interview questions

### Q1. What is the difference between an iterable and an iterator?

An iterable is something you can loop over: it has `__iter__`, which returns an iterator. An iterator does the actual walking: it has `__next__`, which returns the next value or raises `StopIteration`. It also has `__iter__` that returns itself, so it can be used in a `for` loop too.

A list is an iterable but not an iterator, so `next([1, 2])` is a `TypeError`. Each loop over a list gets a new iterator. A file object, `zip`, `map` and a generator are iterators, so they work once.

This matters for function parameters. If my function loops twice over its argument, I should accept a `Sequence` or `Collection`, or turn the input into a list first.

### Q2. What does yield do?

It gives a value to the caller and pauses the function. The local variables and the position in the code are kept in the generator object. The next call to `next()` continues on the line after the `yield`.

Any function that contains `yield` is a generator function. Calling it does not run the body. It returns a generator object straight away, and the body starts at the first `next()`.

I use it when the caller can work on items one by one: large files, database exports, paged APIs. If the data is small and used several times, I return a list, because it is simpler and has a length and indexes.

### Q3. When would you not use a generator?

When the caller needs `len()`, indexing, sorting or several passes, because a generator gives none of these. Also when the data is small: a list is clearer, easier to print in a debugger, and often slightly faster.

There is a second reason: resource lifetime. A lazy function keeps its file or database cursor open until the consumer finishes. If the consumer makes a slow HTTP call for each row, a database transaction stays open for minutes. In that case I load a bounded batch, close the transaction, and then do the slow work.

### Q4. What does this print?

```python
def numbers():
    print("start")
    yield 1
    print("middle")
    yield 2
    print("end")

g = numbers()
print("created")
print(next(g))
print(sum(g))
print(list(g))
```

```text
created
start
1
middle
end
2
[]
```

"created" comes first, because calling `numbers()` runs no code from the body. `next(g)` prints "start" and returns `1`. Then `sum(g)` continues from the pause, not from the beginning, so it only sees `2`. The generator is now finished, and `list(g)` is empty with no error.

### Q5. What is wrong with this code?

```python
def load(limit: int):
    if limit <= 0:
        raise ValueError("limit must be positive")
    for i in range(limit):
        yield i

try:
    rows = load(-1)
    print("no error yet")      # -> no error yet
except ValueError:
    print("caught")
```

The developer expects "caught". But `load` contains `yield`, so the call only creates a generator. The check runs later, at the first `next()`, probably outside this `try` and far away in the stack trace.

The fix is to split it: a normal function validates, then returns an inner generator.

```python
def load(limit: int):
    if limit <= 0:
        raise ValueError("limit must be positive")
    return (i for i in range(limit))      # no yield in this function

try:
    load(-1)
except ValueError as error:
    print("caught:", error)     # -> caught: limit must be positive
```

### Q6. How would you process a 10 GB log file on a server with 1 GB of memory?

I would loop over the file object, which reads line by line with a small buffer, and build a pipeline of generators: read, parse, filter, aggregate. Only one line is in memory at a time. The thing to avoid is `read()` or `readlines()`.

Then I check the end of the pipeline, because that is where memory grows. A `Counter` keyed by route is small. A `set` of every user id is not. For writing to a database I would group rows with `itertools.batched` and insert maybe 1,000 at a time.

If it is too slow, the work is probably CPU-bound parsing, so I would split the file by byte ranges and use several processes. Generators solve memory, not CPU time.

### Q7. What does yield from add over a loop with yield?

For simple cases it is shorter: `yield from items` instead of a loop. The real difference is delegation. `yield from inner()` forwards `send`, `throw` and `close` to the inner generator, and it evaluates to the value that the inner generator returned.

A typical use is recursion over a tree, or splitting a long generator into smaller ones. Historically it was also the base for coroutines: before `async def`, asyncio code used `yield from` where we now write `await`.

One limit: you can't use `yield from` inside an `async def` function. There you need `async for` with `yield`.

### Q8. What happens if next() raises StopIteration inside a generator?

It becomes a `RuntimeError`: "generator raised StopIteration". This is the rule from PEP 479, active for everyone since Python 3.7.

Before that, a stray `StopIteration` from a bare `next(it)` silently ended the generator. You lost data and saw no error. Now it is loud.

So inside a generator I always write `next(it, default)`, or catch `StopIteration` and `return`. To end a generator I use `return`, never `raise StopIteration`.

### Q9. What does this print, and why?

```python
numbers = [1, 2, 3]
factor = 10

result = (n * factor for n in numbers)
numbers = [100]
factor = 2

print(list(result))      # -> [2, 4, 6]
```

A generator expression evaluates its **first iterable immediately**, so it holds the original list `[1, 2, 3]`. Assigning a new list to the name `numbers` doesn't change that.

Everything else is evaluated lazily, when values are requested. At that time `factor` is `2`. That gives `[2, 4, 6]`.

The bug in real code is a generator that is created in one place and consumed later, after a variable it uses has changed. If I need fixed values I pass them as arguments to a generator function.

### Q10. Is a generator thread-safe?

No. If two threads call `next()` on the same generator while it is running, one of them gets `ValueError: generator already executing`. It is protected against corruption, but not made for sharing.

The simple solution is a `queue.Queue`: one thread reads the generator and puts items, and workers take from the queue. You can also wrap `next()` in a lock. Python 3.15 adds `threading.serialize_iterator`, which does exactly that wrapping.

I prefer the queue in a service, because with a `maxsize` it also gives backpressure: the reader waits when the workers are slow.

### Q11. What happens to a finally block in a generator that is never finished?

It runs when the generator is closed. `close()` raises `GeneratorExit` at the paused `yield`, so `finally` and `with` blocks run normally.

If nobody calls `close()`, CPython calls it when the generator's reference count reaches zero. After a `break` that is usually immediate, but only if nothing else holds a reference. A traceback, a variable or a reference cycle can keep it alive for longer.

For something important, like a transaction, I don't depend on that. I use `with contextlib.closing(gen):`. Also, a generator must not `yield` again while it is closing, or Python raises `RuntimeError: generator ignored GeneratorExit`.

### Q12. How are generators related to async and await?

They share the same idea and much of the same machinery: a function with its own frame that can pause and continue. A generator pauses at `yield`, to give a value to its caller. A coroutine pauses at `await`, to give control back to the event loop until an I/O operation is ready.

So a generator is driven by whoever calls `next()`, and a coroutine is driven by the event loop.

You can combine them. An `async def` function with `yield` is an async generator, and you read it with `async for`. FastAPI uses this style for streaming. If you loop over a normal generator inside an `async def` endpoint and it does blocking I/O, the whole event loop waits.

### Q13. An export endpoint is killed for using too much memory. How do you fix it?

First I confirm where the memory goes. The usual cause is one query with `.all()`, then a list of dictionaries, then one large string: three full copies of the data.

I change each layer to be lazy. The query uses `yield_per`, a generator formats one row at a time, and `StreamingResponse` sends the chunks. All layers matter: one `list()` or `"".join()` in the middle brings the problem back.

> [!SENIOR]
> Then I name the new costs. The status code is already sent, so an error at row 50,000 can only cut the connection. The database connection and its snapshot stay open for as long as the slowest client downloads. For large exports I would move to a background job that writes a file to object storage and returns a download link.

### Q14. A teammate wants to turn every function that returns a list into a generator. What do you say?

I would say no as a rule, and yes for specific places. Laziness changes the contract: the result has no length, works once, raises errors later, and keeps resources open. Existing callers that loop twice would break silently, which is the worst way to break.

I would ask for a measurement first. If a function returns 50 items, there is nothing to save. If it returns the whole table, a generator helps, but pagination may be the better fix.

> [!SENIOR]
> A good team rule: accept the widest type (`Iterable`), return a concrete type (`list`) by default, and make lazy functions obvious with a name such as `iter_events` and the return type `Iterator[Event]`. The type tells the caller that it works once.

## Problem solving

### Problem 1: Merge sorted streams

You have several log streams. Each one is sorted by timestamp and may be very large. Write `merge(*streams)` that yields all entries in time order. Don't load the streams into memory, and don't use `heapq.merge`.

#### Solution

Keep only the **current head** of each stream in a heap (a structure that always gives the smallest item quickly). Take the smallest, yield it, and refill from the same stream.

```python
import heapq
from collections.abc import Iterable, Iterator

def merge(*streams: Iterable[tuple]) -> Iterator[tuple]:
    heap = []
    for index, stream in enumerate(streams):
        it = iter(stream)
        if (head := next(it, None)) is not None:
            heap.append((head, index, it))
    heapq.heapify(heap)
    while heap:
        entry, index, it = heap[0]
        yield entry
        if (following := next(it, None)) is not None:
            heapq.heapreplace(heap, (following, index, it))
        else:
            heapq.heappop(heap)

api = [(1, "api start"), (4, "api error")]
worker = iter([(2, "job"), (3, "job done")])
print([time for time, _ in merge(api, worker, [])])     # -> [1, 2, 3, 4]
```

With `k` streams and `n` entries in total, this is O(n log k) time and O(k) memory.

The `index` is there for ties. If two entries are equal, Python compares the next tuple field, and comparing two iterators would raise `TypeError`. In real code I would use `heapq.merge(*streams, key=...)`, which does the same job.

### Problem 2: A sliding window that is lazy

Write `windows(values, size)` that yields tuples of `size` neighbouring items, from any iterable, including a generator that never ends. Use it to find the first three readings in a row above a limit.

#### Solution

```python
from collections import deque
from collections.abc import Iterable, Iterator
from itertools import count

def windows[T](values: Iterable[T], size: int) -> Iterator[tuple[T, ...]]:
    window: deque[T] = deque(maxlen=size)     # drops the oldest by itself
    for value in values:
        window.append(value)
        if len(window) == size:
            yield tuple(window)

readings = (n * n % 10 for n in count(1))     # endless: 1, 4, 9, 6, 5, ...
hot = next(w for w in windows(readings, 3) if min(w) > 4)
print(hot)                         # -> (9, 6, 5)
print(list(windows("ab", 3)))      # -> []
```

`deque(maxlen=size)` keeps memory at O(size). We yield `tuple(window)` and not `window` itself, because the deque changes on the next step. A caller who stored it would find the same deque several times.

Follow-up: what if the input is shorter than the window? This version yields nothing, which is a decision to say out loud.

## Recap

- An iterable gives you an iterator; an iterator gives values and works once.
- A `for` loop is `iter()`, repeated `next()`, and a caught `StopIteration`.
- Calling a generator function runs nothing. The body starts at the first `next()`.
- The generator object owns the paused frame. There is no extra thread.
- Generators save memory and give the first result sooner. They don't make CPU work faster.
- `yield from` delegates to another generator and gives you its return value.
- `close()` raises `GeneratorExit` at the pause, so `finally` and `with` still run.
- Errors come late, resources stay open, and a second loop is silently empty.
- Return a list by default. Go lazy for large or endless data, and show it in the name and type.
