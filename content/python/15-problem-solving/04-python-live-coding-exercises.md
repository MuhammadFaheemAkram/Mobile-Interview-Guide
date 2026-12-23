---
title: Python Live Coding Exercises
summary: "Eight build-it-now exercises from backend rounds (LRU cache, rate limiter, retry, event emitter, worker pool, key-value store, log parser, dependency resolver) with tests and what interviewers check."
level: senior
tags: [python, live-coding, exercises, interview-practice]
---

## Overview

In this round you build a small component, not an algorithm. "Write a rate limiter." "Make an in-memory database with transactions." You have 30 to 45 minutes, an editor, and a person who asks for more as soon as the first version works.

The interviewer watches how you work: do you clarify, start small, name things well, test, and leave room for the next requirement? A finished simple version beats a clever half.

Each exercise shows the task first. Try it with a timer, then open the hint, then the solution.

| Exercise | Main skill | Time |
| --- | --- | --- |
| 1. LRU cache | Data structures, O(1) | 25 min |
| 2. Rate limiter | Time, state per user | 25 min |
| 3. Retry decorator | Functions, sync and async | 25 min |
| 4. Event emitter | API design, failures | 25 min |
| 5. Async worker pool | Futures, shutdown | 35 min |
| 6. Key-value store | Growing requirements | 40 min |
| 7. Log parser | Dirty data, streaming | 30 min |
| 8. Dependency resolver | Graphs, clear errors | 30 min |

## How to run the round

```mermaid
flowchart TD
  A["Ask 3 or 4 questions"] --> B["Write one example call"]
  B --> C["Smallest working version"]
  C --> D["Two or three asserts"]
  D --> E{"New requirement?"}
  E -->|yes| C
  E -->|no| F["Say the limits aloud"]
```

1. **Ask.** Size of the data? One thread or many? What should happen on bad input? Which part matters most to you?
2. **Write the call first.** `cache.put("a", 1)` on the screen fixes the API before any class exists.
3. **Build the smallest version** and run it within ten minutes.
4. **Test with plain `assert`.** Nobody needs a pytest setup in a live round. Say that in a project these would be pytest tests.
5. **Extend, then name the limits**: threads, memory, several processes.

> [!TIP]
> Pass time in as a parameter: `clock=time.monotonic`. Then a test can move the clock by hand. The rate limiter and the key-value store below use it. It is the cheapest way to make time-based code testable.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** you know this trick as an injected `Clock`. In Python you don't need a protocol for it. A function is a value, so `clock` is any callable that returns a number.

## Exercises

### Exercise 1: LRU cache without OrderedDict

Build a cache with a maximum size. When it is full, remove the entry that nobody has used for the longest time ("least recently used"). `get` and `put` must be O(1). You may not use `OrderedDict` or `lru_cache`.

#### Hint

A dict finds an entry in O(1), but it can't move one cheaply to "most recent". A doubly linked list can move a node in O(1), but it can't find one. Use both: the dict maps a key to its node.

#### Solution

The list keeps the newest entry at the front. Two empty **sentinel** nodes mark the ends, so no method needs a special case for "first" or "last".

```python
class Node:
    __slots__ = ("key", "value", "prev", "next")

    def __init__(self, key=None, value=None):
        self.key, self.value = key, value
        self.prev = self.next = self


class RecencyList:
    """Newest node at the front, oldest at the back."""

    def __init__(self) -> None:
        self._head, self._tail = Node(), Node()
        self._head.next, self._tail.prev = self._tail, self._head

    def remove(self, node: Node) -> None:
        node.prev.next, node.next.prev = node.next, node.prev

    def push_front(self, node: Node) -> None:
        first = self._head.next
        node.prev, node.next = self._head, first
        self._head.next = first.prev = node

    def pop_oldest(self) -> Node:
        node = self._tail.prev
        self.remove(node)
        return node
```

The list class does all the pointer work. The cache reads like the requirements:

```python
class LRUCache:
    def __init__(self, capacity: int) -> None:
        if capacity < 1:
            raise ValueError("capacity must be at least 1")
        self._capacity = capacity
        self._nodes: dict = {}
        self._order = RecencyList()

    def get(self, key, default=None):
        node = self._nodes.get(key)
        if node is None:
            return default
        self._order.remove(node)
        self._order.push_front(node)
        return node.value

    def put(self, key, value) -> None:
        node = self._nodes.get(key)
        if node is not None:
            self._order.remove(node)
            node.value = value
        else:
            if len(self._nodes) >= self._capacity:
                del self._nodes[self._order.pop_oldest().key]
            node = self._nodes[key] = Node(key, value)
        self._order.push_front(node)
```

```python
cache = LRUCache(2)
cache.put("a", 1)
cache.put("b", 2)
assert cache.get("a") == 1         # "a" is now the newest
cache.put("c", 3)                  # removes "b"
assert cache.get("b") is None
cache.put("a", 10)                 # update, nothing is removed
assert (cache.get("a"), cache.get("c")) == (10, 3)
print("ok")                        # -> ok
```

**What interviewers look for**

- You explain why both structures are needed.
- The node stores its key. Without it, you can't delete the dict entry when you evict.
- An update of an existing key doesn't evict anything.
- `get` counts as use.

**Follow-ups.** With `OrderedDict` this is ten lines, and that is what you would ship. For threads, put one `Lock` around both methods, because `get` also changes the list. For expiry, store a deadline in the node and check it in `get`.

### Exercise 2: Rate limiter per user

Allow each user at most `limit` requests in any period of `window` seconds. Return whether the request is allowed and, if not, how many seconds to wait. The limit must be exact: no double burst at the edge of a minute.

#### Hint

Store the times of the accepted requests for each user, oldest first. What can you throw away at each call?

#### Solution

This is a **sliding window log**. A `deque` holds the accepted times. At each call, drop the times that left the window, then count what remains.

```python
import time
from collections import deque
from collections.abc import Callable
from threading import Lock


class SlidingWindowLimiter:
    def __init__(self, limit: int, window: float,
                 clock: Callable[[], float] = time.monotonic) -> None:
        if limit < 1:
            raise ValueError("limit must be at least 1")
        self._limit, self._window, self._clock = limit, window, clock
        self._hits: dict[str, deque[float]] = {}
        self._lock = Lock()

    def check(self, user: str) -> tuple[bool, float]:
        with self._lock:
            now = self._clock()
            hits = self._hits.setdefault(user, deque())
            while hits and hits[0] <= now - self._window:
                hits.popleft()
            if len(hits) < self._limit:
                hits.append(now)
                return True, 0.0
            return False, hits[0] + self._window - now
```

The test moves a fake clock:

```python
now = 0.0
limiter = SlidingWindowLimiter(limit=2, window=60, clock=lambda: now)

assert limiter.check("ana") == (True, 0.0)
now = 50
assert limiter.check("ana") == (True, 0.0)
now = 59
assert limiter.check("ana") == (False, 1.0)    # the first hit leaves at 60
assert limiter.check("bo") == (True, 0.0)      # users are separate
now = 60
assert limiter.check("ana") == (True, 0.0)
print("ok")                                    # -> ok
```

Each hit is added once and removed once, so a call is O(1) on average.

**What interviewers look for**

- You use `monotonic`, not `time.time()`. The wall clock can jump when the machine syncs its time.
- Rejected requests are not stored. Otherwise an angry client is blocked forever. Say that this is a decision.
- "Read, decide, write" is one step under the lock.
- You notice the **memory**: users who never come back stay in the dict. A small job should remove empty or old entries.

**Follow-ups.** A limit of 10,000 per hour stores up to 10,000 numbers per user. A **token bucket** needs two, but allows a different burst shape; it is covered in the Concurrency Patterns and Puzzles topic. With several server processes, the state must move to Redis and be updated by one atomic script.

### Exercise 3: One retry decorator for sync and async

Write `@retry(ConnectionError, attempts=3)`. It must work on normal functions and on `async def` functions, wait longer after each failure, and raise the last error unchanged. A plain sync version is in the Decorators topic, so the new part here is supporting both without writing the logic twice.

#### Hint

The two versions differ only in `await`. Move everything else, the list of waiting times, into a small generator that both can use.

#### Solution

```python
import asyncio
import functools
import inspect
import random
import time
from collections.abc import Iterator


def waits(attempts, base, cap, rand=random.uniform) -> Iterator[float]:
    """The waiting times between the attempts, with full jitter."""
    for n in range(attempts - 1):
        yield rand(0, min(cap, base * 2**n))
```

With 3 attempts there are 2 waiting times. "Full jitter" means a random value between zero and the current maximum. Now the decorator:

```python
def retry(*errors: type[Exception], attempts=3, base=0.1, cap=5.0):
    if not errors or attempts < 1:
        raise ValueError("name the errors, and use at least one attempt")

    def decorator(func):
        @functools.wraps(func)
        async def async_wrapper(*args, **kwargs):
            for wait in waits(attempts, base, cap):
                try:
                    return await func(*args, **kwargs)
                except errors:
                    await asyncio.sleep(wait)
            return await func(*args, **kwargs)      # the last try may raise

        @functools.wraps(func)
        def sync_wrapper(*args, **kwargs):
            for wait in waits(attempts, base, cap):
                try:
                    return func(*args, **kwargs)
                except errors:
                    time.sleep(wait)
            return func(*args, **kwargs)

        return async_wrapper if inspect.iscoroutinefunction(func) else sync_wrapper
    return decorator
```

The last attempt stands after the loop, outside any `try`. So its error reaches the caller with the original traceback, and there is no "was this the last one?" check.

```python
calls = []

@retry(ConnectionError, attempts=3, base=0)
async def load(user_id):
    calls.append(user_id)
    if len(calls) < 3:
        raise ConnectionError("closed")
    return "ok"

@retry(ConnectionError, attempts=2, base=0)
def broken():
    calls.append("sync")
    raise KeyError("bug")

print(asyncio.run(load(7)), calls)      # -> ok [7, 7, 7]
try:
    broken()
except KeyError:
    print(calls.count("sync"))          # -> 1
print(list(waits(5, 1, 5, rand=lambda low, high: high)))  # -> [1, 2, 4, 5]
```

**What interviewers look for**

- `except errors` with a clear list. Retrying a `KeyError` only repeats a bug.
- A sync wrapper around an `async def` would return the coroutine at once, and the `except` would never see the error. You must know why.
- `asyncio.sleep` in the async version. `time.sleep` there stops every request on the loop.
- The waiting times can be tested without waiting.

**Follow-ups.** Add types with `ParamSpec`. Add a total time budget. Read `Retry-After`. Explain when a retry is dangerous: a payment without an idempotency key.

### Exercise 4: Event emitter

Write an `Emitter` with `on(name, handler)`, `once(name, handler)` and `emit(name, *args)`. Handlers may be sync or async. A failing handler must not stop the others. Callers must be able to unsubscribe.

#### Hint

Decide what `on` returns. If it returns a function that unsubscribes, you don't need an `off(name, handler)`, and the same handler can be registered twice.

#### Solution

```python
import asyncio
import inspect
from collections import defaultdict
from collections.abc import Callable
from itertools import count


class Emitter:
    def __init__(self) -> None:
        self._handlers: dict[str, dict[int, Callable]] = defaultdict(dict)
        self._ids = count()

    def on(self, name: str, handler: Callable) -> Callable[[], bool]:
        token = next(self._ids)
        self._handlers[name][token] = handler
        return lambda: self._handlers[name].pop(token, None) is not None

    def once(self, name: str, handler: Callable) -> Callable[[], bool]:
        def wrapper(*args):
            if off():                       # true only for the first caller
                return handler(*args)
        off = self.on(name, wrapper)
        return off

    async def emit(self, name: str, *args) -> list[Exception]:
        errors: list[Exception] = []
        for handler in list(self._handlers[name].values()):
            try:
                result = handler(*args)
                if inspect.isawaitable(result):
                    await result
            except Exception as error:
                errors.append(error)
        return errors
```

A dict keeps the registration order and removes by token in O(1). `list(...)` makes a copy, so a handler may unsubscribe while the event is being sent.

```python
async def main() -> None:
    events, seen = Emitter(), []

    async def slow(order_id):
        await asyncio.sleep(0)
        seen.append(f"mail {order_id}")

    def bad(order_id):
        raise RuntimeError("stats down")

    events.on("paid", bad)
    stop_mail = events.on("paid", slow)
    events.once("paid", lambda order_id: seen.append(f"badge {order_id}"))

    first, second = await asyncio.gather(events.emit("paid", 1), events.emit("paid", 2))
    print(seen, len(first), len(second))
    print(stop_mail(), stop_mail())


asyncio.run(main())
```

```text
['mail 1', 'badge 1', 'mail 2'] 1 1
True False
```

The test sends two events at the same time on purpose. Both calls copied the handler list while the `once` handler was still in it. Because the wrapper checks `off()` before it runs, the badge is given only once.

**What interviewers look for**

- A decision about errors, said aloud. Here `emit` returns them, so the caller can log them. Silently dropping them is the worst choice.
- `isawaitable(result)` checks the **result**. It also works for a lambda or a `partial` that returns a coroutine.
- You know the leak: a handler that is a bound method keeps its object alive until you unsubscribe.

**Follow-ups.** Run the async handlers together with a `TaskGroup`. Then ask whether order matters. Typed events instead of strings are covered in the Generics and Variance topic. If an event must survive a crash, it needs a real queue.

### Exercise 5: Async worker pool with results

Write a pool that runs at most `size` async jobs at once. `await pool.submit(func, *args)` gives back a future with the result or the error of that job. Leaving `async with` waits for all jobs. If the block fails, running and waiting jobs are cancelled.

#### Hint

Create a future in `submit` and put it in the queue together with the job. The worker fills the future. The caller can await it whenever it wants.

#### Solution

A **future** is an empty box for one result. The caller holds it, and a worker fills it later.

```python
import asyncio
from collections.abc import Awaitable, Callable


class WorkerPool:
    def __init__(self, size: int, backlog: int = 100) -> None:
        self._size = size
        self._queue: asyncio.Queue = asyncio.Queue(maxsize=backlog)

    async def submit(self, func: Callable[..., Awaitable], *args) -> asyncio.Future:
        future = asyncio.get_running_loop().create_future()
        await self._queue.put((future, func, args))    # waits when it is full
        return future

    async def _work(self) -> None:
        while True:
            try:
                future, func, args = await self._queue.get()
            except asyncio.QueueShutDown:
                return
            if future.cancelled():
                continue                               # nobody wants it any more
            try:
                result = await func(*args)
            except asyncio.CancelledError:
                future.cancel()
                raise
            except Exception as error:
                if not future.done():
                    future.set_exception(error)
            else:
                if not future.done():
                    future.set_result(result)
```

Now starting and stopping, where most solutions are weak. In the interview these methods go into the same class; here they are separate to keep the blocks short.

```python
class Pool(WorkerPool):
    async def __aenter__(self):
        self._workers = [asyncio.create_task(self._work()) for _ in range(self._size)]
        return self

    async def __aexit__(self, exc_type, exc, tb) -> None:
        if exc_type is not None:
            while not self._queue.empty():             # drop the waiting jobs
                self._queue.get_nowait()[0].cancel()
            for worker in self._workers:
                worker.cancel()
        self._queue.shutdown()                         # no new jobs, finish the rest
        await asyncio.gather(*self._workers, return_exceptions=True)
```

`Queue.shutdown()` is new in Python 3.13. In older versions, put one stop marker per worker into the queue.

```python
running = peak = 0


async def resize(photo: int) -> str:
    global running, peak
    running += 1
    peak = max(peak, running)
    await asyncio.sleep(0.001)
    running -= 1
    if photo == 3:
        raise ValueError("photo 3 is broken")
    return f"photo {photo}"


async def main() -> None:
    async with Pool(size=2) as pool:
        futures = [await pool.submit(resize, n) for n in range(1, 5)]
    for future in futures:
        print(future.exception() or future.result())
    print("peak", peak)
    try:
        async with Pool(size=1) as pool:
            waiting = [await pool.submit(asyncio.sleep, 5) for _ in range(3)]
            await asyncio.sleep(0)
            raise RuntimeError("shutting down")
    except RuntimeError:
        print([future.cancelled() for future in waiting])


asyncio.run(main())
```

```text
photo 1
photo 2
photo 3 is broken
photo 4
peak 2
[True, True, True]
```

**What interviewers look for**

- One failed job doesn't kill its worker. Without the inner `try`, each bad job makes the pool smaller until everything hangs.
- Every future is always finished: result, error or cancelled. An empty future means that a caller waits forever.
- `CancelledError` is raised again, so workers can stop.
- The queue has a limit, so a fast producer waits.

**Follow-ups.** Add a timeout per job (`asyncio.timeout` around the call). Add priorities (`PriorityQueue` with a counter to break ties). If you only need results for a known list, say that `gather` with a `Semaphore` is enough, and don't write a pool.

### Exercise 6: Key-value store with TTL and transactions

This one grows while you write. **Part 1:** `set(key, value, ttl=None)`, `get(key)` and `delete(key)`. A key with a TTL (time to live, in seconds) disappears after that time. **Part 2:** `begin()`, `commit()` and `rollback()`. Transactions can be nested.

#### Hint

For part 2, don't copy the whole store at `begin`. Put only the changes into a new empty dict on top. What must a delete look like in that dict?

#### Solution

Keep a list of layers. The bottom one is the real data, and each `begin` adds an empty one. Writes go to the top layer. Reads go from the top down and stop at the first layer that knows the key.

```mermaid
flowchart TD
  G["get price"] --> T["Layer 2: no entry"]
  T --> M["Layer 1: deleted"]
  M --> N["Return None"]
  M -.->|not reached| B["Base: price 10"]
```

A delete inside a transaction must hide the value below. So it writes a marker, called a **tombstone**. Here the marker is `None` in place of an entry.

```python
import time
from collections.abc import Callable
from typing import Any, NamedTuple


class Entry(NamedTuple):
    value: Any
    expires_at: float | None


class Store:
    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._layers: list[dict[str, Entry | None]] = [{}]

    def set(self, key: str, value: Any, ttl: float | None = None) -> None:
        expires_at = None if ttl is None else self._clock() + ttl
        self._layers[-1][key] = Entry(value, expires_at)

    def delete(self, key: str) -> None:
        if len(self._layers) == 1:
            self._layers[0].pop(key, None)         # nothing below to hide
        else:
            self._layers[-1][key] = None

    def get(self, key: str) -> Any:
        for layer in reversed(self._layers):
            if key in layer:
                entry = layer[key]
                if entry is None or self._expired(entry):
                    return None
                return entry.value
        return None

    def _expired(self, entry: Entry) -> bool:
        return entry.expires_at is not None and entry.expires_at <= self._clock()
```

With this design, part 2 is short, and part 1 doesn't change. (Again a subclass only to split the code.) Commit moves the top layer one step down, and rollback throws it away.

```python
class TransactionalStore(Store):
    def begin(self) -> None:
        self._layers.append({})

    def commit(self) -> None:
        self._need_transaction()
        changes = self._layers.pop()
        self._layers[-1].update(changes)
        if len(self._layers) == 1:                 # the markers did their job
            for key, entry in changes.items():
                if entry is None:
                    del self._layers[0][key]

    def rollback(self) -> None:
        self._need_transaction()
        self._layers.pop()

    def _need_transaction(self) -> None:
        if len(self._layers) == 1:
            raise RuntimeError("no transaction is open")
```

```python
now = 0.0
db = TransactionalStore(clock=lambda: now)
db.set("price", 10)
db.set("code", "1234", ttl=30)

db.begin()
db.delete("price")
db.begin()
db.set("price", 12)
assert db.get("price") == 12
db.rollback()                         # only the inner one
assert db.get("price") is None        # still deleted in the outer one
db.rollback()
assert db.get("price") == 10

now = 30
assert db.get("code") is None         # expired
db.begin()
db.delete("price")
db.commit()
print(db.get("price"), len(db._layers[0]))  # -> None 1
```

The last line shows a limit: `code` has expired, but it still uses memory.

**What interviewers look for**

- Part 2 doesn't force a rewrite. If your part 1 returned values from one dict, say what you change and why.
- Tombstones. A version without them passes most tests, but a delete inside a transaction does nothing for older keys.
- An expired entry in an upper layer also hides the one below.
- `commit` without `begin` has a clear answer.

**Follow-ups.** Remove expired keys in the background: a heap ordered by `expires_at`, or check a few random keys at a time, as Redis does. Count keys by value in O(1). Two users at the same time: now each needs their own layers, and you must talk about isolation and conflicts. Survive a restart: append each commit to a log file.

### Exercise 7: Log parser

You get a log file that may be larger than memory. A line looks like `2026-12-01T10:00:00Z GET /orders/17 200 35ms`. For each route, report the number of requests, the share of server errors and the 95th percentile of the duration. `/orders/17` and `/orders/18` are the same route. Some lines are broken.

#### Hint

Write three small functions: text to record, record to route, records to report. A generator between them keeps memory flat.

#### Solution

**Step 1: one line to one record, or `None`.** `fullmatch` rejects half a line. The names in the pattern document the format.

```python
import math
import re
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass, field
from typing import NamedTuple

LINE = re.compile(
    r"(?P<time>\S+) (?P<method>[A-Z]+) (?P<path>/\S*) "
    r"(?P<status>\d{3}) (?P<ms>\d+)ms"
)


class Record(NamedTuple):
    route: str
    status: int
    ms: int


def parse(line: str) -> Record | None:
    match = LINE.fullmatch(line.strip())
    if match is None:
        return None
    path = match["path"].partition("?")[0]
    route = re.sub(r"/\d+(?=/|$)", "/{id}", path)
    return Record(f"{match['method']} {route}", int(match["status"]), int(match["ms"]))
```

**Step 2: collect the numbers for each route.** The function accepts any iterable of lines: a file, a list in a test, a network stream.

```python
@dataclass
class RouteStats:
    errors: int = 0
    durations: list[int] = field(default_factory=list)

    def percentile(self, share: float) -> int:
        ordered = sorted(self.durations)
        return ordered[math.ceil(share * len(ordered)) - 1]


def summarise(lines: Iterable[str]) -> tuple[dict[str, RouteStats], int]:
    stats: dict[str, RouteStats] = defaultdict(RouteStats)
    broken = 0
    for line in lines:
        record = parse(line)
        if record is None:
            broken += 1
            continue
        route = stats[record.route]
        route.errors += record.status >= 500
        route.durations.append(record.ms)
    return dict(stats), broken
```

**Step 3: test it with a few lines, including bad ones.**

```python
sample = """\
2026-12-01T10:00:00Z GET /orders/17 200 35ms
2026-12-01T10:00:01Z GET /orders/18?full=1 503 900ms
2026-12-01T10:00:01Z GET /orders/18/items 200 20ms
2026-12-01T10:00:02Z POST /orders 201 80ms
Traceback (most recent call last):
2026-12-01T10:00:03Z GET /orders/19 200
"""
stats, broken = summarise(sample.splitlines())
for route, s in sorted(stats.items(), key=lambda item: -item[1].errors):
    print(f"{route}: {len(s.durations)}, {s.errors / len(s.durations):.0%}, "
          f"p95 {s.percentile(0.95)} ms")
print("broken:", broken)
```

```text
GET /orders/{id}: 2, 50%, p95 900 ms
GET /orders/{id}/items: 1, 0%, p95 20 ms
POST /orders: 1, 0%, p95 80 ms
broken: 2
```

For the real file: `with open(path, encoding="utf-8", errors="replace") as f: summarise(f)`. A file object gives one line at a time.

**What interviewers look for**

- Broken lines are **counted**, not hidden and not fatal. If 40% are broken, the format has changed and the report is wrong.
- Parsing is separate from counting, so each can be tested alone.
- You ask what p95 means. Here it is "nearest rank": a value that really happened.
- You see the remaining memory problem: one integer per request.

**Follow-ups.** For flat memory, count durations in fixed buckets (0 to 10 ms, 10 to 25 ms, and so on). You get an approximate p95, as Prometheus histograms do. For many files, use one process per file and merge the bucket counts. That works because counts can be added, while percentiles can't.

### Exercise 8: Dependency resolver

You get `{"api": {"db", "cache"}, "db": {"config"}, ...}`: each service and what it needs. Return the start order as **groups**, where all services in one group can start at the same time. If there is a cycle, show it. If a dependency is unknown, say which one.

#### Hint

Which services can start first? Those with nothing left to wait for. Take them all out, then ask the same question again.

#### Solution

This is topological sorting, done level by level.

```python
class DependencyError(Exception): ...


def start_groups(needs: dict[str, set[str]]) -> list[list[str]]:
    for name, deps in needs.items():
        if unknown := deps - needs.keys():
            raise DependencyError(f"{name} needs unknown {sorted(unknown)}")

    waiting = {name: set(deps) for name, deps in needs.items()}    # don't edit input
    groups: list[list[str]] = []
    while waiting:
        ready = sorted(name for name, deps in waiting.items() if not deps)
        if not ready:
            raise DependencyError("cycle: " + " -> ".join(find_cycle(waiting)))
        groups.append(ready)
        for name in ready:
            del waiting[name]
        for deps in waiting.values():
            deps.difference_update(ready)
    return groups
```

If nothing is ready, every remaining service waits for another remaining one. So you can start anywhere and follow the arrows, and you must come back to a name you have seen:

```python
def find_cycle(waiting: dict[str, set[str]]) -> list[str]:
    path = [min(waiting)]
    while True:
        following = min(waiting[path[-1]])
        if following in path:
            return path[path.index(following):] + [following]
        path.append(following)


services = {
    "config": set(), "db": {"config"}, "cache": {"config"},
    "api": {"db", "cache"}, "worker": {"db"}, "web": {"api"},
}
print(start_groups(services))

for change in ({"db": {"web"}}, {"db": {"vault"}}):
    try:
        start_groups(services | change)
    except DependencyError as error:
        print(error)
```

```text
[['config'], ['cache', 'db'], ['api', 'worker'], ['web']]
cycle: api -> db -> web -> api
db needs unknown ['vault']
```

**What interviewers look for**

- An error message that helps. "Cycle detected" with 200 services is useless; the path tells you what to fix.
- A stable order (`sorted`), so tests and deployments give the same result every time.
- The input isn't changed.
- The cost: each round looks at all remaining services, so a long chain is O(n²). With a counter per service and a list of "who needs me", it becomes O(services + dependencies). For 50 services, the simple version is right.

**Follow-ups.** The standard library has `graphlib.TopologicalSorter`. Its `get_ready()` and `done()` let a service start as soon as its own dependencies are up, without waiting for the whole group. In real work I'd use it, and I'd say so after showing that I can write it.

## Pitfalls and interview traps

> [!TRAP]
> **Building for requirements nobody gave.** Threads, plugins and a config class in the first ten minutes leave no time for the core. Write the simple version, then say what you would add.

> [!TRAP]
> **Coding in silence.** The interviewer can't give points for thoughts they don't hear, and can't give a hint. One sentence per decision is enough.

> [!TRAP]
> **`if value:` for "is it there?".** A cached `0`, `""` or empty list is a valid value. Use `is None`, or a special marker object when `None` itself can be stored.

> [!TRAP]
> **Sleeping in tests.** `time.sleep(1.1)` to test a TTL is slow, and it sometimes fails. Inject the clock.

> [!SENIOR]
> Close with the limits in production terms, before they ask: "This lives in one process. With four workers each has its own copy, so the real limit is four times higher. For a shared limit I'd use Redis." That one sentence separates an exercise from experience.

## Interview questions

### Q1. The task is one sentence long. What do you ask before you write code?

I ask only questions whose answer changes the code. For a cache: how many entries, is it used from several threads, should entries expire, and what does a miss return? For a rate limiter: per user or global, exact or approximate, one server or many?

Then I state my assumptions for the rest: "I'll assume one process and strings as keys. I'll keep the clock replaceable so that I can test it." If the interviewer disagrees, they will say so now, and not after twenty minutes.

I stop after three or four questions. After that, writing an example call shows more than another question.

### Q2. When do you use the standard library, and when do you write it yourself?

I say what exists first: `OrderedDict`, `functools.lru_cache`, `graphlib`, `heapq`. In a project I would use it, because it is tested and the next developer knows it.

Then I ask: "Do you want me to use it, or to build the structure by hand?" Usually they want the second for the core part, and the library for everything around it.

Hiding that I know the library is a mistake. So is using it and being unable to explain how it works. I try to show both.

### Q3. What is wrong with this cache?

```python
import time


class TTLCache:
    def __init__(self, ttl):
        self.ttl, self.data = ttl, {}

    def get(self, key, load):
        value, saved = self.data.get(key, (None, 0))
        if value and time.time() - saved < self.ttl:
            return value
        self.data[key] = (load(), time.time())
        return self.data[key][0]


calls = []
cache = TTLCache(ttl=60)
for _ in range(3):
    cache.get("unread", lambda: calls.append(1) or 0)
print(len(calls))  # -> 3
```

The loader runs three times, although the TTL is 60 seconds. The value is `0`, which is falsy, so `if value` treats it as a miss. "No unread messages" is the most common result, and it is never cached.

I would check whether the key exists, not whether the value is truthy. I would also use `time.monotonic()`, because the wall clock can jump, and pass it in for tests.

Two more limits: the dict never shrinks, and several callers can run `load` for the same key at the same time.

### Q4. How do you make a class thread-safe?

First I ask whether it must be. A class used by one asyncio loop doesn't need a thread lock.

If it must, I look for every "read, then write" on shared state and put it under one `threading.Lock`, as a `with` block. The lock covers the whole decision, not single lines. In an LRU cache even `get` writes, because it moves the entry.

I keep slow work outside the lock. If the loader calls a database while holding it, all other users wait. And I don't rely on the GIL: it protects the interpreter, not my logic, and the free-threaded build doesn't have it.

### Q5. How do you test in a live round, when time is short?

With plain `assert` lines right under the class, as soon as the first method works. I run them after every change, so I always have a working version to go back to.

I choose three kinds of case: the normal one, the edge (size one, empty input, exactly at the limit), and the one that my design makes risky. For the LRU cache that is "an update of an existing key doesn't evict".

Time and randomness are parameters, so nothing sleeps. At the end I name the tests I would add in a project, for example a property test that compares my cache with a simple slow version.

### Q6. You are stuck and ten minutes are left. What do you do?

I say it: "I'm stuck on the eviction order. Let me go back to the example." Then I trace one small case by hand, because the bug is usually a wrong idea and not a typo.

If that doesn't help within two or three minutes, I make it simpler. An O(n) search for the oldest entry works, passes the tests, and I can explain how to make it O(1). A slow, correct version with a clear plan is worth more than broken fast code.

Interviewers often give a hint at this moment. Taking it and using it well is a good sign, not a bad one.

### Q7. How does each exercise change with ten servers?

I ask what happens if every process has its own copy.

- **LRU cache:** usually fine. The hit rate is lower, and data can be stale for a while on some servers.
- **Rate limiter:** wrong, because the real limit becomes ten times higher. The counter moves to Redis.
- **Event emitter:** only for things inside one process. Events between services need a broker.
- **Key-value store:** now it is a distributed database, and I should not write one. I would take Postgres or Redis.
- **Worker pool:** fine for a limit per process. A global limit or jobs that must not be lost need a job queue.

The interviewer wants to hear that I check each one, not that "Redis" is the answer to everything.

### Q8. The interviewer adds a requirement that breaks your design. How do you react?

I treat it as the real test, because that is what happens at work. I repeat the requirement in my own words and say what it changes: "With nested transactions, a delete must be visible as a delete, so a missing key is no longer enough."

Then I compare two options in a sentence each, usually a small patch and a cleaner change, and I choose with the time left in mind. I keep the old tests running while I change the structure, so I know that I didn't break part 1.

What I avoid is defending the first design, or starting again from zero without saying why.

### Q9. How would you review this kind of code from a colleague?

In order of risk. First correctness: is there a race between check and change, can something wait forever, is an error lost? Then limits: does anything grow without an end, such as a dict of users or a queue? Then the interface: can a caller use it wrongly? Names and style come last, and a tool should handle most of them.

I ask questions instead of giving orders: "What happens here if two requests arrive together?" Often the author sees the problem alone.

And I ask whether we need the code at all. A well-known library for a rate limiter or a cache is often the better review comment.

## Recap

- Ask three or four questions, write an example call, then build the smallest version that runs.
- LRU: a dict to find, a linked list to order. In a project, `OrderedDict`.
- Sliding window log: exact, but memory grows with the limit. Drop old times first, then count.
- Retry: put the waiting times in a generator, share it between sync and async, and let the last attempt raise.
- A pool must finish every future, survive a bad job and cancel cleanly.
- Transactions: layers of changes with tombstones, not copies of the store.
- Log parsing: count broken lines, stream the input, and know that percentiles can't be added.
- Dependencies: take out what is ready, repeat, and print the path of a cycle.
- Inject the clock. Test the edge, not only the normal case.
- Finish with the limits: threads, memory, restarts, several processes.
