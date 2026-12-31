---
title: Concurrency Patterns and Puzzles
summary: "Six patterns you can write from memory (worker pool, bounded fan-out, rate limiter, single-flight, retry, graceful shutdown) and eight puzzles that test them."
level: senior
tags: [python, asyncio, concurrency, patterns, puzzles]
checked: 2026-12-23
---

## Overview

Knowing `create_task` and `Semaphore` is like knowing the pieces in chess. This topic is about the moves: small, proven combinations that solve the same problems in every backend.

Interviewers use them in two ways. In a live coding round they ask you to write one: "process these 10,000 ids, at most 20 at a time". In a code review round they show you a broken one and wait for you to find the bug.

Each pattern below fits in about 20 lines. Learn the shape and the reason for each line, not the text.

## How the patterns fit together

Every pattern answers one question about limits or failure.

| Problem | Pattern |
| --- | --- |
| A long or endless stream of work | Worker pool with a bounded queue |
| One request needs 30 calls | Fan-out with a limit, then fan-in |
| The other side allows 10 calls per second | Rate limiter |
| 500 users ask for the same missing cache key | Single-flight |
| A call fails for a moment | Retry with backoff and jitter |
| The process must stop for a deploy | Graceful shutdown |

They also share three rules:

1. **Everything has a limit.** Number of tasks, queue length, attempts, waiting time. Code without a limit works in the demo and falls over in production.
2. **Someone owns every task.** Tasks live in a `TaskGroup` or in a collection that you cancel at the end.
3. **State changes happen between two awaits.** In asyncio, other tasks can run only at an `await`. Code with no `await` inside is safe from other tasks on that loop.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** a worker pool with a bounded queue is a Kotlin `Channel` with several consumers. Bounded fan-out is a Swift `withTaskGroup` where you add a new child each time one finishes. Rule 3 is the same trap as actor reentrancy in Swift: state can change across every `await`.

## Code examples

### Pattern 1: worker pool

A fixed number of workers takes items from one queue. The queue is **bounded**, so a fast producer has to wait instead of filling the memory. This waiting is called backpressure.

```mermaid
flowchart LR
  P["Producer"] --> Q["Queue, maxsize 10"]
  Q --> A["Worker 1"]
  Q --> B["Worker 2"]
  Q --> C["Worker 3"]
```

```python
import asyncio
from collections.abc import Iterable


async def worker(queue: asyncio.Queue[int], done: list[int]) -> None:
    while True:
        try:
            item = await queue.get()
        except asyncio.QueueShutDown:      # closed and empty
            return
        await asyncio.sleep(0.001)         # the real work
        done.append(item)


async def run_pool(items: Iterable[int], size: int) -> list[int]:
    queue: asyncio.Queue[int] = asyncio.Queue(maxsize=size * 2)
    done: list[int] = []
    async with asyncio.TaskGroup() as tg:
        for _ in range(size):
            tg.create_task(worker(queue, done))
        for item in items:
            await queue.put(item)          # waits when the queue is full
        queue.shutdown()                   # no more items will come
    return done


result = asyncio.run(run_pool(range(100), size=5))
print(len(result), sum(result))            # -> 100 4950
```

`Queue.shutdown()` exists since Python 3.13. On older versions, put one `None` per worker as a stop signal.

The `TaskGroup` matters: if a worker crashes, the group cancels the other workers and the producer, and raises. Without it, the producer could wait forever on a full queue.

### Pattern 2: fan-out and fan-in with a limit

Fan-out means starting many calls at once. Fan-in means collecting their results. A semaphore limits how many are in flight, and each call returns either a value or an error, so one failure does not destroy the other results.

```python
import asyncio

active = peak = 0


async def fetch_stock(shop: int) -> int:
    global active, peak
    active += 1
    peak = max(peak, active)
    await asyncio.sleep(0.002)
    active -= 1
    if shop == 7:
        raise ConnectionError("shop 7 is offline")
    return shop * 10


async def fetch_all(shops: list[int], limit: int) -> list[int | Exception]:
    slots = asyncio.Semaphore(limit)

    async def one(shop: int) -> int | Exception:
        async with slots:
            try:
                return await fetch_stock(shop)
            except ConnectionError as error:
                return error

    return await asyncio.gather(*(one(shop) for shop in shops))


results = asyncio.run(fetch_all(list(range(10)), limit=3))
good = [r for r in results if not isinstance(r, Exception)]
print(len(good), "ok,", len(results) - len(good), "failed, peak", peak)
```

```text
9 ok, 1 failed, peak 3
```

Only the expected error is turned into a value. A bug such as `KeyError` still raises, which is what you want. For all-or-nothing work, use a `TaskGroup` and let the first error cancel the rest.

### Pattern 3: rate limiter

A semaphore limits how many calls run **at the same time**. A rate limiter limits how many **start per second**. Ten parallel calls of 50 ms each are 200 calls per second, so a semaphore alone does not protect you from a "10 per second" rule.

The usual algorithm is the **token bucket**. The bucket holds up to `burst` tokens and refills at `rate` per second. Each call takes one token, and waits if there is none.

```python
import asyncio
import time


class RateLimiter:
    def __init__(self, rate: float, burst: int, *,
                 clock=time.monotonic, sleep=asyncio.sleep) -> None:
        self._rate, self._burst = rate, burst
        self._clock, self._sleep = clock, sleep
        self._tokens = float(burst)
        self._updated = clock()

    async def wait(self) -> None:
        now = self._clock()
        refill = (now - self._updated) * self._rate
        self._tokens = min(self._burst, self._tokens + refill)
        self._updated = now
        self._tokens -= 1                  # below zero means "reserved for later"
        if self._tokens < 0:
            await self._sleep(-self._tokens / self._rate)


async def main() -> None:
    waits: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        waits.append(round(seconds, 2))

    limiter = RateLimiter(rate=10, burst=2, clock=lambda: 0.0, sleep=fake_sleep)
    await asyncio.gather(*(limiter.wait() for _ in range(5)))
    print(waits)                           # -> [0.1, 0.2, 0.3]


asyncio.run(main())
```

Two calls go at once (the burst) and the next three are spaced by 0.1 seconds. No lock is needed, because there is no `await` between reading and changing `_tokens`.

Passing `clock` and `sleep` in makes the test exact and instant. Interviewers notice that.

### Pattern 4: single-flight

A popular cache key expires. In the next 50 ms, 500 requests find it missing, and all 500 run the same slow query. This is a **cache stampede**. Single-flight lets the first caller start the work, and the others wait for the same result.

```mermaid
sequenceDiagram
  participant A as Request A
  participant B as Request B
  participant S as SingleFlight
  participant DB as Postgres
  A->>S: get menu
  S->>DB: query
  B->>S: get menu
  Note over S: already running, join it
  DB-->>S: rows
  S-->>A: result
  S-->>B: same result
```

```python
import asyncio
from collections.abc import Callable, Coroutine
from typing import Any


class SingleFlight[T]:
    def __init__(self) -> None:
        self._running: dict[str, asyncio.Task[T]] = {}

    async def do(self, key: str, load: Callable[[], Coroutine[Any, Any, T]]) -> T:
        task = self._running.get(key)
        if task is None:
            task = asyncio.create_task(load())
            self._running[key] = task
            task.add_done_callback(lambda _: self._running.pop(key, None))
        return await asyncio.shield(task)


async def main() -> None:
    queries = 0

    async def load_menu() -> str:
        nonlocal queries
        queries += 1
        await asyncio.sleep(0.01)
        return "menu"

    flight: SingleFlight[str] = SingleFlight()
    answers = await asyncio.gather(*(flight.do("menu", load_menu) for _ in range(500)))
    print(len(answers), "answers,", queries, "query")  # -> 500 answers, 1 query


asyncio.run(main())
```

The `shield` is the senior detail. Suppose request A has its own timeout and is cancelled. Without `shield`, that would also cancel the shared task, and the other 499 would fail because of one impatient caller.

### Pattern 5: retry with backoff and jitter

Networks fail for short moments, so a second try often works. But retries can also finish off a service that is already struggling. Three things keep them polite:

- **Backoff**: wait longer after each failure (0.2 s, 0.4 s, 0.8 s).
- **Jitter**: make each wait random, so 1,000 clients do not come back in the same millisecond.
- **A limit**: a few attempts, and an overall deadline.

```python
import asyncio
import random
from collections.abc import Awaitable, Callable


async def retry[T](
    call: Callable[[], Awaitable[T]], *, attempts: int = 4,
    base: float = 0.2, cap: float = 5.0, sleep=asyncio.sleep, rand=random.uniform,
) -> T:
    for attempt in range(1, attempts + 1):
        try:
            return await call()
        except (ConnectionError, TimeoutError):
            if attempt == attempts:
                raise
            longest = min(cap, base * 2 ** (attempt - 1))
            await sleep(rand(0, longest))
    raise ValueError("attempts must be at least 1")


async def main() -> None:
    answers = iter([ConnectionError(), TimeoutError(), "ok"])
    waits: list[float] = []

    async def flaky() -> str:
        answer = next(answers)
        if isinstance(answer, Exception):
            raise answer
        return answer

    async def fake_sleep(seconds: float) -> None:
        waits.append(seconds)

    result = await retry(flaky, sleep=fake_sleep, rand=lambda low, high: high)
    print(result, waits)                   # -> ok [0.2, 0.4]


asyncio.run(main())
```

Retry only errors that can heal: connection errors, timeouts, 429, 502, 503, 504. A 400 or 403 fails the same way every time. And retry a write only when it is **idempotent**, meaning that running it twice has the same effect as once.

Put the deadline outside: `async with asyncio.timeout(3): await retry(...)`.

### Pattern 6: graceful shutdown

On every deploy the platform sends `SIGTERM`, waits (often 10 to 30 seconds) and then kills the process. Good code uses that time: stop taking new work, finish what is running, then close connections.

```python
import asyncio
import os
import signal


async def worker(queue: asyncio.Queue[int], done: list[int]) -> None:
    while True:
        try:
            item = await queue.get()
        except asyncio.QueueShutDown:
            return
        await asyncio.sleep(0.01)
        done.append(item)


async def main(grace: float) -> None:
    loop = asyncio.get_running_loop()
    stop = asyncio.Event()
    loop.add_signal_handler(signal.SIGTERM, stop.set)
    loop.call_later(0.005, os.kill, os.getpid(), signal.SIGTERM)  # the "deploy"

    queue: asyncio.Queue[int] = asyncio.Queue()
    done: list[int] = []
    for item in range(6):
        queue.put_nowait(item)
    workers = [asyncio.create_task(worker(queue, done)) for _ in range(2)]

    await stop.wait()
    queue.shutdown()                       # 1. refuse new work
    try:
        async with asyncio.timeout(grace):
            await asyncio.gather(*workers) # 2. let running work finish
        print("drained", len(done))
    except TimeoutError:
        print("gave up after", len(done))  # 3. gather cancelled the workers


asyncio.run(main(grace=2))                 # -> drained 6
```

Choose `grace` a little shorter than the platform's limit, so your code decides what is dropped. uvicorn already handles the signal and drains HTTP requests. Inside FastAPI, put steps 1 to 3 for your own background tasks after the `yield` of the lifespan function, and leave the signal to the server.

> [!SENIOR]
> Graceful shutdown makes stops cleaner, but it is never a guarantee: machines lose power and processes run out of memory. Work that must not be lost belongs in a durable queue and is acknowledged only after it is done. Say this, and the interviewer knows you have run such a system.

## Puzzles

Decide on your answer before you open it. All of them give the same result on every run.

### Puzzle 1. In which order do these print?

```python
import asyncio


async def step(name: str) -> None:
    print(name)


async def main() -> None:
    first = step("first")
    second = step("second")
    print("main")
    await second
    await first


asyncio.run(main())
```

#### Answer

```text
main
second
first
```

Calling an `async def` function runs nothing. It only creates a coroutine object. The body starts when you await it, so the order of the `await` lines decides. With `create_task` instead, both would be scheduled in creation order.

### Puzzle 2. Where does the task start?

```python
import asyncio


async def say(name: str) -> None:
    print(name, 1)
    await asyncio.sleep(0)
    print(name, 2)


async def main() -> None:
    task = asyncio.create_task(say("A"))
    print("main")
    await say("B")
    await task


asyncio.run(main())
```

#### Answer

```text
main
B 1
A 1
B 2
A 2
```

`create_task` only schedules `A`. `await say("B")` does not go through the loop: it runs directly inside `main`, like a normal call, so `B 1` comes first. The first real pause is `sleep(0)`. Then the loop starts `A`, and after that the two take turns.

### Puzzle 3. Finish order or argument order?

```python
import asyncio


async def ping(delay: float) -> float:
    await asyncio.sleep(delay)
    return delay


async def main() -> None:
    delays = [0.06, 0.02, 0.04]
    print(await asyncio.gather(*(ping(d) for d in delays)))
    print([await done for done in asyncio.as_completed([ping(d) for d in delays])])


asyncio.run(main())
```

#### Answer

```text
[0.06, 0.02, 0.04]
[0.02, 0.04, 0.06]
```

`gather` always returns results in the order of its arguments. `as_completed` gives them as they finish. Use the second when you can show or store partial results early.

### Puzzle 4. Find the bug in this wallet

```python
import asyncio

balance = 100


async def withdraw(amount: int) -> bool:
    global balance
    if balance >= amount:
        await asyncio.sleep(0.001)         # call the bank
        balance -= amount
        return True
    return False


async def main() -> None:
    results = await asyncio.gather(withdraw(80), withdraw(80))
    print(results, balance)


asyncio.run(main())
```

#### Answer

```text
[True, True] -60
```

A check-then-act race on a single thread. Both tasks check the balance, both pause at the `await`, and both subtract. The GIL and the single thread do not help.

Fix it inside one process by reserving first (`balance -= amount` before the `await`, and give it back on failure) or with an `asyncio.Lock` around the whole block. With several server processes neither works. Then the database must decide, for example with a conditional update or `SELECT ... FOR UPDATE`.

### Puzzle 5. What happens to the slow call?

```python
import asyncio


async def fail() -> None:
    raise ValueError("bad id")


async def save() -> None:
    await asyncio.sleep(0.02)
    print("saved")


async def main() -> None:
    try:
        await asyncio.gather(save(), fail())
    except ValueError as error:
        print("error:", error)
    await asyncio.sleep(0.05)


asyncio.run(main())
```

#### Answer

```text
error: bad id
saved
```

`gather` raises the first error at once but does **not** cancel the others. `save` keeps running in the background after your error handling is done. If that surprises the caller, use `asyncio.TaskGroup`: it cancels the siblings, waits for them, and then raises an `ExceptionGroup`.

### Puzzle 6. Does the cleanup run?

```python
import asyncio


async def job() -> None:
    try:
        print("started")
        await asyncio.sleep(1)
    finally:
        print("cleanup")


async def main() -> None:
    task = asyncio.create_task(job())
    task.cancel()
    try:
        await task
    except asyncio.CancelledError:
        print("cancelled")


asyncio.run(main())
```

#### Answer

```text
cancelled
```

The task was cancelled before its first step, so the body never started and there was no `try` block to leave. If you open a resource **before** creating the task and expect the task to close it, this leaks it. Open resources inside the task, or close them in the code that owns the task.

### Puzzle 7. Why is there no timeout?

```python
import asyncio


async def poll() -> str:
    for _ in range(3):
        try:
            await asyncio.sleep(0.03)
        except BaseException as error:     # "never crash"
            print("ignored", type(error).__name__)
    return "poll finished"


async def main() -> None:
    try:
        async with asyncio.timeout(0.01):
            print(await poll())
    except TimeoutError:
        print("timeout")


asyncio.run(main())
```

#### Answer

```text
ignored CancelledError
poll finished
```

A timeout works by cancelling the task, which raises `CancelledError` at the current `await`. This code catches and drops it, so the timeout has no effect. A bare `except:` does the same. Use `except Exception`, which does not catch `CancelledError`, or re-raise it after your cleanup.

### Puzzle 8. Why does this service hang?

```python
import asyncio


async def worker(queue: asyncio.Queue[int]) -> None:
    while True:
        item = await queue.get()
        10 // item
        queue.task_done()


async def main() -> None:
    queue: asyncio.Queue[int] = asyncio.Queue()
    for item in (5, 0, 2):
        queue.put_nowait(item)
    task = asyncio.create_task(worker(queue))
    try:
        await asyncio.wait_for(queue.join(), timeout=0.05)
    except TimeoutError:
        print("still waiting, items left:", queue.qsize())
        print("worker:", type(task.exception()).__name__)


asyncio.run(main())
```

#### Answer

```text
still waiting, items left: 1
worker: ZeroDivisionError
```

The worker dies on item `0`, and nobody looks at its exception. `task_done` is never called for that item, and the last one is never taken, so `queue.join()` waits forever. Without the `wait_for` you would see only a silent hang.

The fix has three parts: catch `Exception` for each item and record it, call `task_done` in a `finally`, and run workers in a `TaskGroup` so an unexpected crash is loud.

## Pitfalls and interview traps

> [!TRAP]
> "I limit it with a semaphore, so memory is fine." `gather` over a million ids still creates a million tasks at once; the semaphore only makes them wait. For very long inputs, use the worker pool.

> [!TRAP]
> Holding a semaphore slot or a lock while sleeping between retries. All slots can end up asleep while the service does nothing. Release the slot before the backoff, so the wait happens outside.

> [!TRAP]
> Retries at every layer. If the HTTP client, the service function and the job runner each try 3 times, one failure becomes 27 calls. Retry in one layer only.

> [!TRAP]
> Trusting an in-process limiter in a multi-worker deployment. Four workers with "10 per second" each send up to 40 per second. A shared limit needs shared state, such as Redis.

## Interview questions

### Q1. What is the difference between a concurrency limit and a rate limit?

A concurrency limit caps how many operations are in progress at the same moment. In asyncio that is a `Semaphore` or a fixed number of workers. It protects something with limited capacity, such as a database pool.

A rate limit caps how many operations start in a period of time. That is a token bucket or similar, and it protects against a quota, such as "100 calls per minute".

They are independent. With 10 slots and calls of 10 ms, I send 1,000 calls per second. If each call suddenly takes 10 seconds, a rate limiter of 100 per second lets 1,000 pile up. For an external API I normally use both.

### Q2. When do you use a worker pool, and when `gather` with a semaphore?

`gather` with a semaphore is the short version for a known, moderate list, say up to a few thousand items. I get results in input order, and the code is five lines.

A worker pool is for long or endless input: a million rows, a message stream. It keeps only a few tasks and a bounded queue in memory, and the producer slows down when workers are busy. It also gives a natural place for things that belong to one worker, like its own database session.

The cost is more code: closing the queue, collecting results, and handling a crashed worker.

### Q3. Why should the queue have a maximum size?

Because without one, a queue hides overload until the process runs out of memory. If work arrives at 100 per second and leaves at 80, an unbounded queue grows by 20 every second. Everything seems fine, but each item waits longer and longer, and after some time the results are too old to be useful.

A bounded queue makes the problem visible at once. Then I choose what happens when it is full: the producer waits (backpressure), new work is rejected with a 503 or 429, or old items are dropped. The right choice depends on the product, but it must be a choice.

### Q4. Which errors do you retry, and why add jitter?

I retry errors that are likely to go away: connection failures, timeouts, 429 and most of 502, 503 and 504. If the server sends `Retry-After`, I follow it. I do not retry validation or permission errors, and I retry a write only if it is idempotent or carries an idempotency key, because after a timeout I do not know whether it happened.

Jitter solves a group problem. If a service fails for a second, all clients fail together and, with the same backoff, all return together. That spike can bring it down again. A random wait spreads them out. I use full jitter: a random value between zero and the current maximum.

### Q5. What is a cache stampede and how does single-flight help?

A stampede happens when a popular cache entry expires and many requests miss at the same time. They all run the same expensive query, the database slows down, and so even more requests arrive before the cache is filled again.

Single-flight keeps a dictionary from key to running task. The first caller starts the task, later callers await the same one, and the entry is removed when it is done. 500 misses become one query.

Its limit is the process. With 20 workers I still get up to 20 queries, which is usually fine. If one query is very expensive, I add a short Redis lock, or refresh the entry in the background before it expires.

### Q6. How can asyncio code have race conditions if it uses one thread?

Because a race needs interleaving, not parallelism. Every `await` that pauses lets other tasks run. If I read shared state, await something, and then write based on the old value, another task may have changed it in between.

So I look for the pattern "read, await, write". The fixes, in order of preference: do the check and the change with no `await` between them; give the state to one task that others talk to through a queue; or hold an `asyncio.Lock`.

I also remember that production runs several processes. For anything that matters, such as money or stock, the database must enforce the rule.

### Q7. You call 50 suppliers for prices and 3 fail. What do you return?

It is a product question first. For a price comparison I would return the 47 good results, and mark the response as partial, so the client can show "some suppliers did not answer". For a payment that needs all parts, I would fail the whole thing.

Technically, I wrap each call so that expected errors become a result value, and I set a timeout per call plus an overall deadline. The slowest supplier must not decide my response time. When the deadline passes, I cancel what is left and answer with what I have.

I also record the failure rate for each supplier. If one always fails, a circuit breaker stops calling it for a while.

### Q8. How do you test concurrent code without flaky tests?

I remove real time and luck. Clock, sleep and random are parameters, so a retry test checks the exact list of waits and finishes in microseconds.

For ordering, I use events instead of sleeps. To test single-flight, the fake loader waits on an `asyncio.Event`. I start ten callers, check that the loader was called once, then set the event and check all ten results. That test is deterministic.

I also test the unhappy paths on purpose: a worker that raises, a caller that is cancelled, a queue that is full. And every async test has a timeout, so a deadlock fails quickly instead of hanging the pipeline.

### Q9. How do you shut down an async service cleanly?

In order. On `SIGTERM` the service first stops accepting work: readiness turns false, the server stops accepting connections, consumers stop fetching. Then it waits for running requests and jobs, with a time limit slightly under the platform's kill time. Whatever is left gets cancelled. Last, it closes shared resources such as the HTTP client and the database pool, after the tasks that use them.

Common mistakes are closing the pool first, swallowing `CancelledError`, and a shell script as the main process in the container that never passes the signal on.

And I design jobs so that a hard kill is still safe: acknowledged late, and idempotent.

### Q10. All these patterns live in one process. What changes with 4 workers on 5 servers?

There are 20 separate copies of every limiter, lock and cache, and they do not know each other. So I ask for each one whether "per process" is good enough.

Single-flight: usually yes, 20 queries instead of 10,000 is fine. Concurrency limit for the database: yes, but the numbers multiply, so 20 processes with 10 connections need 200 on the server. Rate limit for a supplier: no. Either I divide the quota by 20, which wastes some of it, or I keep the bucket in Redis with an atomic script. A lock around money: no, that belongs in the database.

I start with the simplest version that is correct, and write the assumption in the code.

### Q11. Incident: a supplier had a 30-second outage, but your service was down for 20 minutes. Why?

That sounds like a **retry storm**. During the outage every request waited for its timeout and then retried, so tasks, connections and queue length grew. When the supplier came back, it received the normal traffic plus all the retries, and failed again. The system stayed in the bad state after the cause was gone.

To recover quickly I would reduce load: switch the feature off with a flag, or cut the retry count to zero and let queues drain.

For the long term: shorter timeouts, retries in one layer only, jitter, a retry budget (for example, retries may add at most 10% to normal traffic) and a circuit breaker. Old queue items should expire instead of being processed for users who left long ago.

### Q12. When is an in-process pattern not enough, so that you need a real job queue?

I ask what happens if the process dies right now. If losing the work is acceptable, or the caller is still waiting and will try again, in-process tasks are fine, and simpler.

If the work was promised to the user, such as sending a receipt or processing an upload, it must survive a restart, so it goes to a durable queue with a separate worker. Other reasons are work that takes minutes, work that needs a different machine size, and scaling workers without scaling the API.

The price is real: another system to operate, at-least-once delivery, idempotent handlers and monitoring. I would not add it only to send one optional notification.

## Problem solving

### Problem 1: A polite nightly sync

Sync 100,000 products from a supplier. Rules: at most 5 calls in flight, at most 1,000 starts per second, a failed product is reported and does not stop the run, and memory stays flat. Design it by combining the patterns, and show it with a smaller number.

#### Solution

A worker pool gives the parallel limit and flat memory. Every worker waits for the shared rate limiter before each call. Expected errors are counted for each item. The limiter here simply spaces out the starts, which is a token bucket with a burst of one.

```python
import asyncio
import time
from collections.abc import Iterable


class Pace:
    def __init__(self, per_second: float) -> None:
        self._gap = 1 / per_second
        self._next = 0.0

    async def wait(self) -> None:
        now = time.monotonic()
        start = max(now, self._next)
        self._next = start + self._gap     # reserve a slot, no await before this
        await asyncio.sleep(start - now)


async def sync_product(product_id: int) -> None:
    await asyncio.sleep(0.001)
    if product_id % 50 == 0:
        raise ConnectionError(f"product {product_id}")


async def sync_all(ids: Iterable[int], size: int, pace: Pace) -> tuple[int, int]:
    source = iter(ids)
    ok = failed = 0

    async def worker() -> None:
        nonlocal ok, failed
        for product_id in source:          # all workers share one iterator
            await pace.wait()
            try:
                await sync_product(product_id)
                ok += 1
            except ConnectionError:
                failed += 1

    async with asyncio.TaskGroup() as tg:
        for _ in range(size):
            tg.create_task(worker())
    return ok, failed


print(asyncio.run(sync_all(range(1, 201), 5, Pace(1_000))))  # -> (196, 4)
```

The shared iterator replaces the queue: each worker takes the next id when it is free. It works because `next()` on a normal iterator has no `await`. With an async source you need the queue again.

Follow-ups to offer: wrap `sync_product` in `retry`, save the last finished id so a restart can continue, and write results to the database in batches instead of one by one.

## Recap

- Give everything a limit: tasks, queue size, attempts, time.
- Worker pool plus bounded queue for long input; `gather` plus semaphore for short lists.
- A semaphore limits "at once", a token bucket limits "per second". External APIs often need both.
- Single-flight turns many identical misses into one query. `shield` protects it from one cancelled caller.
- Retry only healing errors and idempotent calls, in one layer, with backoff, jitter and a deadline.
- Shutdown: stop intake, drain with a time limit, cancel the rest, close resources last.
- Races in asyncio come from "read, await, write".
- `gather` does not cancel siblings on error, `TaskGroup` does. Never swallow `CancelledError`.
- In-process limits are per process. Across servers use Redis or the database, and a durable queue for work you must not lose.
