---
title: Executors and Futures
summary: "How `concurrent.futures` runs work in pools of threads, processes or interpreters, and what really happens with errors, timeouts and shutdown."
level: core
tags: [python, concurrent-futures, thread-pool, process-pool, future]
checked: 2026-12-23
---

## Overview

Creating threads and processes by hand means writing the same code again and again: start them, collect results, catch errors, wait for the end. The module `concurrent.futures` does this for you with two ideas:

- An **executor** is a pool of workers. You give it functions to run.
- A **future** is a ticket for a result that isn't ready yet. You can wait for it, ask if it's done, or get its error.

The same interface works for threads (`ThreadPoolExecutor`), processes (`ProcessPoolExecutor`) and, since Python 3.14, subinterpreters (`InterpreterPoolExecutor`). For most day-to-day concurrency in synchronous Python this is the right level to work at.

Interviewers like this topic because the happy path takes five lines, and the unhappy path separates people. Where does the exception go? Does a timeout stop the work? Why did the program hang at the end of the `with` block? Those are the questions to prepare.

## How it works under the hood

### From `submit` to `result`

```mermaid
flowchart LR
  A["Your code"] -->|submit| B["Work queue"]
  B --> C["Worker 1"]
  B --> D["Worker 2"]
  C -->|sets result| E["Future"]
  D -->|sets result| E
  E -->|result| A
```

`submit(fn, *args)` does three things: it creates a `Future`, puts the work in a queue, and returns the future at once. A free worker takes the item, runs the function, and stores the return value **or the exception** in the future. `future.result()` waits until one of them is there.

Workers are started when they are needed, up to `max_workers`. A thread pool reuses an idle worker before it starts a new one.

### The life of a future

```mermaid
stateDiagram-v2
  [*] --> Pending
  Pending --> Running
  Pending --> Cancelled
  Running --> Finished
  Cancelled --> [*]
  Finished --> [*]
```

There is no arrow from `Running` to `Cancelled`. Once a worker has started your function, `cancel()` returns `False` and the function runs to its end.

`Finished` covers success and failure. A failed job is still "done".

### The queue has no limit

The work queue accepts as much as you submit. If you submit a million jobs to eight threads, you hold a million futures and all their arguments in memory. `Executor.map` does the same: it reads the **whole** input at once, unless you pass `buffersize` (3.14 and newer).

### Default pool sizes

| Executor | Default `max_workers` |
| --- | --- |
| `ThreadPoolExecutor` | CPU count + 4, at most 32 |
| `ProcessPoolExecutor` | CPU count |
| `InterpreterPoolExecutor` | Same as threads |

"CPU count" here is `os.process_cpu_count()` (3.13 and newer), the number of CPUs this process may use. On a small server with 2 CPUs the thread default is 6. That is often too low for I/O work, so set the number yourself.

### Three ways to collect results

| Tool | Order | On the first error |
| --- | --- | --- |
| `pool.map(fn, items)` | Input order | Raises, later results are lost |
| `as_completed(futures)` | As they finish | You decide for each future |
| `wait(futures, ...)` | Two sets: done, not done | You decide |

Use `map` when every item must succeed. Use `submit` with `as_completed` when some may fail.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** a `concurrent.futures.Future` is close to a Swift `Task` handle or a Kotlin `Deferred`, with two differences. `result()` **blocks** the thread instead of suspending. And cancellation isn't cooperative: running code never finds out that you called `cancel()`. A Dart `Future` maps better to `asyncio.Future`, which is a different class.

## Code examples

### `map`: the short way

```python
import time
from concurrent.futures import ThreadPoolExecutor


def fetch_price(item: str) -> int:
    time.sleep(0.01)  # stands for a network call
    return len(item) * 10


with ThreadPoolExecutor(max_workers=4) as pool:
    prices = pool.map(fetch_price, ["tea", "coffee", "milk"])
    print(list(prices))  # -> [30, 60, 40]
```

The results come in input order, even if the last call finished first. The `with` block waits for all work and then closes the pool.

### `as_completed`: handle each result and each error

Keep a dictionary from future to input, so that you know which job a result belongs to.

```python
import time
from concurrent.futures import ThreadPoolExecutor, as_completed


def load(name: str, delay: float) -> str:
    time.sleep(delay)
    if name == "orders":
        raise ConnectionError("no answer")
    return f"{name} ok"


jobs = {"users": 0.2, "orders": 0.1, "stock": 0.0}

with ThreadPoolExecutor(max_workers=3) as pool:
    names = {pool.submit(load, n, d): n for n, d in jobs.items()}
    for future in as_completed(names):
        try:
            print(future.result())
        except ConnectionError as error:
            print(names[future], "failed:", error)
```

```text
stock ok
orders failed: no answer
users ok
```

`future.result()` raises the original exception, with the traceback from the worker. One failed job doesn't stop the others.

### An error nobody reads is silent

```python
from concurrent.futures import ThreadPoolExecutor


def send_receipt(order_id: int) -> None:
    raise RuntimeError(f"mail server refused order {order_id}")


with ThreadPoolExecutor() as pool:
    future = pool.submit(send_receipt, 7)

print("all good?")  # -> all good?
print(repr(future.exception()))
# -> RuntimeError('mail server refused order 7')
```

Without the last line, nothing would tell you that the receipt was never sent: no traceback, no warning. For "fire and forget" jobs, add a callback that logs failures:

```python
from concurrent.futures import Future, ThreadPoolExecutor


def report(future: Future) -> None:
    if error := future.exception():
        print("job failed:", error)


with ThreadPoolExecutor() as pool:
    pool.submit(int, "abc").add_done_callback(report)
# -> job failed: invalid literal for int() with base 10: 'abc'
```

The callback runs in the worker thread in most cases, so keep it short and thread-safe. If the future can be cancelled, check `future.cancelled()` first, because `exception()` raises on a cancelled future.

### A timeout stops the waiting, not the work

```python
import threading
from concurrent.futures import ThreadPoolExecutor

release = threading.Event()


def slow() -> str:
    release.wait()
    return "finished anyway"


with ThreadPoolExecutor(max_workers=1) as pool:
    future = pool.submit(slow)
    try:
        future.result(timeout=0.05)
    except TimeoutError:
        print("gave up waiting")
    print("cancelled:", future.cancel())
    release.set()
print(future.result())
```

```text
gave up waiting
cancelled: False
finished anyway
```

The worker was busy the whole time. If every job hangs like this, soon all workers are busy and the pool is dead. The real protection is a timeout **inside** the job: on the HTTP client, the database statement or the socket.

### Shutdown and `cancel_futures`

```python
import threading
from concurrent.futures import ThreadPoolExecutor

started = threading.Event()
release = threading.Event()


def job() -> str:
    started.set()
    release.wait()
    return "done"


pool = ThreadPoolExecutor(max_workers=1)
running, waiting = pool.submit(job), pool.submit(job)
started.wait()
pool.shutdown(wait=False, cancel_futures=True)
release.set()

print(running.result())  # -> done
print(waiting.cancelled())  # -> True
```

| Call | Running jobs | Waiting jobs |
| --- | --- | --- |
| `shutdown()` or end of `with` | Finish | Finish |
| `shutdown(cancel_futures=True)` | Finish | Cancelled |
| `terminate_workers()` (processes, 3.14) | Stopped at once | Never run |

Even with `wait=False`, Python doesn't exit until running jobs are finished, because worker threads are joined at exit.

### One client per worker: `initializer`

Some objects are expensive to create, such as a loaded model or a compiled rule set. An `initializer` runs once in each worker.

```python
from concurrent.futures import ProcessPoolExecutor
from multiprocessing import get_context

rules: dict[str, int] = {}


def load_rules(version: str) -> None:
    rules.update({"minimum": 10, "version": int(version)})


def is_valid(amount: int) -> bool:
    return amount >= rules["minimum"]


if __name__ == "__main__":
    with ProcessPoolExecutor(
        max_workers=2,
        mp_context=get_context("forkserver"),
        initializer=load_rules,
        initargs=("3",),
    ) as pool:
        print(list(pool.map(is_valid, [5, 10, 15])))  # -> [False, True, True]
```

Without it, you would send the rules with every job and pay for pickling each time. If the initialiser raises, the pool is marked as broken and every job fails.

### Large inputs: `buffersize`

In Python 3.14 and newer, `map` can read its input step by step. At most `buffersize` submitted results wait for you. Here we count how many rows it has read:

```python
from concurrent.futures import ThreadPoolExecutor

rows_read = 0


def rows():  # stands for a huge file
    global rows_read
    for n in range(1_000):
        rows_read += 1
        yield n


with ThreadPoolExecutor(max_workers=2) as pool:
    results = pool.map(str, rows(), buffersize=10)
    print("read:", rows_read)  # -> read: 10
    print(next(results), "read:", rows_read)  # -> 0 read: 11
```

Each result you take lets `map` read one more row. Without `buffersize`, all 1,000 rows are read before the first result.

On older versions you build this yourself. Problem 1 below shows how.

### The interpreter pool

`InterpreterPoolExecutor` (3.14 and newer) is a thread pool in which each thread has its own interpreter, with its own GIL:

```python
from concurrent.futures import InterpreterPoolExecutor


def count_primes(limit: int) -> int:
    return sum(
        all(n % d for d in range(2, int(n**0.5) + 1)) for n in range(2, limit)
    )


if __name__ == "__main__":
    with InterpreterPoolExecutor(max_workers=4) as pool:
        print(list(pool.map(count_primes, [50_000] * 4)))
        # -> [5133, 5133, 5133, 5133]
```

Python code runs in parallel without extra processes. With 100,000 instead of 50,000, on a 4-core machine with Python 3.15, this pool took 0.14 s, a process pool 0.21 s and a plain thread pool 0.44 s.

Arguments and results are still copied between interpreters, normally with pickle. So follow the same habit as with processes: top-level functions and plain data. A lock or an open file can't be sent.

## Pitfalls and interview traps

> [!TRAP]
> "The `with` block returns when I have my result." It returns when **all** submitted work is finished. If you `break` out of `as_completed` after the first answer, the block still waits for the slowest job.

> [!TRAP]
> A job that submits to its own pool and waits for the result can deadlock. If all workers wait for jobs that are still in the queue, nobody is left to run them.

> [!TRAP]
> `pool.map(fn, items)` without reading the result hides every exception. The work is done, but errors appear only when you iterate.

> [!TRAP]
> An exception class that pickle can't rebuild breaks a process pool. If `ApiError.__init__(self, code, detail)` passes one combined string to `super().__init__`, the parent fails to load it, and you see `BrokenProcessPool` instead of your error. Pass all arguments on: `super().__init__(code, detail)`.

> [!WARNING]
> Don't create an executor for each request or each function call in a server. You pay the start-up every time, and 100 parallel requests with 8 workers each is 800 threads. Create one for the application and share it.

## Interview questions

### Q1. What is a `Future`?

It's an object that stands for a result that will exist later. When I submit work to an executor, I get a future at once, while the work waits or runs elsewhere.

I can call `result()` to wait for the value, `exception()` to get the error without raising it, `done()` to check, and `cancel()` to remove work that hasn't started.

It carries exactly one outcome: a return value, an exception, or "cancelled". The worker sets it and the caller reads it, so the future is also the safe hand-over point between threads. I don't need my own lock for the result.

### Q2. What is the difference between `submit` and `map`?

`submit` runs one call and gives me one future. I control each result, each error and each timeout, and I can submit different functions.

`map` runs the same function over many inputs and gives me the **results**, not futures, in input order. It's shorter, but at the first error the iterator stops, and I can't get the results after it.

So I use `map` when all the items are alike and every one must succeed. If partial failure is normal, for example calling 50 suppliers, I use `submit` with `as_completed`, or I let the function catch its own error and return it as a value.

### Q3. What does this print?

```python
from concurrent.futures import ThreadPoolExecutor


def check(n: int) -> int:
    if n == 2:
        raise ValueError("bad item")
    return n


with ThreadPoolExecutor(max_workers=2) as pool:
    pool.map(check, [1, 2, 3])
print("import finished")

with ThreadPoolExecutor(max_workers=2) as pool:
    results = pool.map(check, [1, 2, 3])
    print(next(results))
    try:
        print(next(results))
    except ValueError as error:
        print("error:", error)
    print(list(results))
```

```text
import finished
1
error: bad item
[]
```

In the first block nobody reads the iterator, so the exception stays hidden inside its future. The program happily says "import finished".

In the second block the error appears when we ask for the second result. After that the iterator is closed, so item 3 is lost for us, even if it ran. That is why `map` isn't a good fit when some items may fail.

### Q4. Does `future.result(timeout=5)` stop the task after five seconds?

No. It stops **my waiting**. The function keeps running and keeps its worker busy. `cancel()` doesn't help either, because it only works on jobs that haven't started.

For threads the answer is to put the limit inside the job: connect and read timeouts on the HTTP client, a statement timeout in Postgres, or an `Event` that the job checks in its loop.

If I must be able to stop arbitrary code, it has to run in a process. Python 3.14 added `terminate_workers()` and `kill_workers()` to the process pool, but they stop all workers of that pool. For a limit per job I start a separate process for it.

### Q5. How do you choose `max_workers`?

For CPU work in processes: the number of cores I may use, sometimes one less to leave room for the main process.

For I/O in threads, I start from the other side. If the database pool has 10 connections or the partner allows 20 parallel calls, more threads only wait.

There is also a limit from the GIL. If a job waits 45 ms and computes for 5 ms, one core is full with about ten such threads: (45 + 5) / 5. More threads in the same process won't raise the throughput, so I would add processes instead.

Then I test under load and watch throughput and p95 latency. When latency grows and throughput doesn't, the pool is already too big.

### Q6. Why can this code hang for ever?

```python
from concurrent.futures import ThreadPoolExecutor

pool = ThreadPoolExecutor(max_workers=4)


def load_order(order_id: int) -> dict:
    items = pool.submit(load_items, order_id)
    customer = pool.submit(load_customer, order_id)
    return {"items": items.result(), "customer": customer.result()}


orders = list(pool.map(load_order, range(100)))
```

`load_order` runs in the pool and waits for two other jobs in the **same** pool. With four orders in progress, all four workers are waiting. The jobs they wait for sit in the queue, and no worker is free to run them. This is pool starvation, a kind of deadlock.

It's nasty because it depends on load: with one or two orders at a time, everything works.

I would fix it by not nesting: submit all the small jobs from the outside and combine the results there. Two separate pools, one for each level, also work. Making the pool bigger only moves the point where it hangs.

### Q7. What happens when a worker process dies?

All futures that are running or waiting get `BrokenProcessPool`, and the executor refuses new work. The pool doesn't repair itself. Typical causes are the kernel's out-of-memory killer, a crash in a C extension, or `os._exit`.

In a service I catch `BrokenProcessPool`, log it as serious, create a new pool and retry only jobs that are safe to repeat, a limited number of times.

Jobs that did nothing wrong also fail, because they were in the same pool. So I retry the affected jobs one by one after a crash. The one that kills the worker again is the bad input, and it goes aside for investigation.

### Q8. When do you use `as_completed`, and when `wait`?

`as_completed` gives me futures one at a time as they finish. It's right when I want to process or show results early, and the time of the whole loop is about the time of the slowest job.

`wait` gives me two sets, done and not done, and I choose when it returns: after all of them, after the first one, or after the first error. I use it to keep a window of running jobs, or for "take whichever answers first".

Both accept a timeout. With `as_completed` the timeout is measured from the original call, not per item, so it's a deadline for the whole batch. That is usually what I want for a user request.

### Q9. How do you stop a pool from using too much memory with a huge input?

By default both `submit` in a loop and `map` accept everything at once. Ten million rows become ten million futures, before the first result is used.

On 3.14 and newer I pass `buffersize` to `map`, which reads the input only as fast as I consume the results. On older versions I keep a window: submit up to N jobs, wait for the first to finish, handle it, submit the next. A semaphore that is acquired before `submit` and released in a done callback also works.

I also check the results. If I collect everything in a list, the memory problem is back on the other side. Write results out in batches instead.

### Q10. What is the difference between `concurrent.futures.Future` and `asyncio.Future`?

They have the same idea and similar methods, but live in different worlds. The first belongs to threads and processes: `result()` blocks the calling thread, and it's safe to use across threads.

The second belongs to an event loop. You `await` it, `result()` raises immediately if it isn't ready, and it isn't thread-safe.

Mixing them up causes a real bug: calling `future.result()` on an executor future inside an `async def` blocks the whole loop. The bridge is `loop.run_in_executor(...)`, which returns an awaitable, or `asyncio.wrap_future(...)` for a future you already have. For threads, `asyncio.to_thread` is the short form.

### Q11. Why did my request id disappear from the logs inside a thread pool?

Because the request id is usually stored in a context variable, and in the default build a pool's worker threads don't get the context of the code that calls `submit`. The worker sees the default value.

The fix is to copy the context for each job and run the function inside it:

```python
import contextvars
from concurrent.futures import ThreadPoolExecutor

request_id = contextvars.ContextVar("request_id", default="none")

with ThreadPoolExecutor(max_workers=1) as pool:
    request_id.set("req-42")
    print(pool.submit(request_id.get).result())  # -> none
    ctx = contextvars.copy_context()
    print(pool.submit(ctx.run, request_id.get).result())  # -> req-42
```

`asyncio.to_thread` does this copy for me, `loop.run_in_executor` doesn't. In a large codebase I would wrap it once in a small helper, because tracing libraries depend on the same mechanism.

### Q12. What is wrong with this "fastest mirror" function?

```python
from concurrent.futures import ThreadPoolExecutor, as_completed


def fastest(urls: list[str]) -> bytes:
    with ThreadPoolExecutor() as pool:
        futures = [pool.submit(download, url) for url in urls]
        for future in as_completed(futures):
            return future.result()
```

It has the right answer early and returns it late. `return` leaves the `with` block, which waits for **all** downloads. So the function is as slow as the slowest mirror.

A second bug: if the first mirror to finish fails, the error is raised, although another mirror may be fine.

I would use a shared, long-lived pool instead of the `with` block, skip failed futures in the loop, and cancel the rest when I have a result. Downloads that already run can't be cancelled, so they need a network timeout. In async code this is easier, because cancelling a task really closes its connection.

### Q13. How do you shut down a pool cleanly when the service is deployed?

On deployment the process gets `SIGTERM` and has a limited time, often around 30 seconds. My order is: stop accepting new work, let running jobs finish, drop what hasn't started, and exit before the platform kills me.

For the pool that is `shutdown(wait=True, cancel_futures=True)`, called from the lifespan handler. It only works if each job is short or has a timeout, because a thread that hangs also blocks the exit of the interpreter.

Cancelled jobs are lost, so nothing important may live only in an executor's queue. If losing a job is a problem, it should have been written to a table or a broker first. Then a deploy is boring, and that is the goal.

> [!SENIOR]
> Point out that an executor queue is invisible. It has no public method for its length, so export your own gauge: jobs submitted minus jobs finished. That number tells you about trouble minutes before the timeouts start.

### Q14. A FastAPI service shares one thread pool for all partner calls. One slow partner makes everything slow. What do you change?

The slow partner's calls take all the workers, and calls to healthy partners wait in the queue. The shared pool turns one failure into a general one.

First I set strict timeouts for that client, because without them nothing else helps. Second, I separate: each partner gets its own small pool or its own semaphore, so a bad partner can use at most its share. This is called a **bulkhead**, after the walls inside a ship.

Third, I limit waiting. If the partner's queue is full, I fail fast or return cached data instead of adding to the queue. A circuit breaker does this automatically after several failures.

If most of the service is waiting for partners, I would later look at async clients. The bulkheads stay useful there too.

> [!SENIOR]
> Say what the user sees during the incident. "Shipping quotes are missing, but checkout works" is a design decision that the team should make before the incident, together with product people.

### Q15. Would you use `InterpreterPoolExecutor` in production?

For the right job, after a test. It gives parallel Python code with less overhead than processes, behind the interface we already use, so trying it is close to a one-word change.

My checklist: Python 3.14 or newer everywhere, all C extensions in the worker code support multiple interpreters, and we accept that a hard crash takes the whole process with it. Memory has to be measured, because each interpreter imports its own copy of the modules.

I would start with a CPU-heavy function that uses only the standard library, compare it with the process pool on real data, and keep the pool type in configuration, so that we can switch back without a release.

## Problem solving

### Problem 1: A bounded `map` for older Python versions

Write `bounded_map(pool, fn, items, limit)` that yields results in input order and never has more than `limit` jobs submitted but not yet yielded. The input may be endless.

#### Solution

Keep a small queue of futures. Submit until it is full, then yield the oldest result before you submit the next one.

```python
from collections import deque
from collections.abc import Callable, Iterable, Iterator
from concurrent.futures import Executor, Future, ThreadPoolExecutor
from itertools import count, islice


def bounded_map[T, R](
    pool: Executor, fn: Callable[[T], R], items: Iterable[T], limit: int
) -> Iterator[R]:
    window: deque[Future[R]] = deque()
    try:
        for item in items:
            window.append(pool.submit(fn, item))
            if len(window) == limit:
                yield window.popleft().result()
        while window:
            yield window.popleft().result()
    finally:
        for future in window:  # after an error or an early stop
            future.cancel()


def square(n: int) -> int:
    return n * n


with ThreadPoolExecutor(max_workers=4) as pool:
    endless = bounded_map(pool, square, count(1), limit=8)
    print(list(islice(endless, 5)))  # -> [1, 4, 9, 16, 25]
    endless.close()
```

`count(1)` never ends, so plain `pool.map` would run until memory is gone. The `finally` block matters: without it, an early stop would leave jobs in the queue.

The trade-off is **head-of-line blocking**: one slow job at the front delays results that are ready behind it. If order doesn't matter, use `wait(..., return_when=FIRST_COMPLETED)` and yield whatever is done.

### Problem 2: Collect partial results before a deadline

A product page needs prices from several suppliers. Return all the answers that arrive within a deadline, and say which suppliers are missing or failed. Don't make the user wait for the slow ones.

#### Solution

Submit everything, `wait` with a timeout, then read the two sets. The pool lives outside the function, so nothing waits for the slow calls at the end.

```python
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor, wait


def collect(
    pool: ThreadPoolExecutor, calls: dict[str, Callable[[], int]], seconds: float
) -> tuple[dict[str, int], dict[str, str]]:
    names = {pool.submit(call): name for name, call in calls.items()}
    done, late = wait(names, timeout=seconds)
    prices: dict[str, int] = {}
    problems: dict[str, str] = {}
    for future in late:
        future.cancel()  # helps only if it hasn't started
        problems[names[future]] = "too slow"
    for future in done:
        if error := future.exception():
            problems[names[future]] = str(error)
        else:
            prices[names[future]] = future.result()
    return prices, problems
```

Now three suppliers: one answers, one fails, one is too slow.

```python
import threading

never_in_time = threading.Event()


def cheap() -> int:
    return 90


def broken() -> int:
    raise ConnectionError("refused")


def slow() -> int:
    never_in_time.wait()
    return 80


pool = ThreadPoolExecutor(max_workers=8, thread_name_prefix="suppliers")
prices, problems = collect(
    pool, {"cheap": cheap, "broken": broken, "slow": slow}, seconds=0.3
)
print(prices)  # -> {'cheap': 90}
print(sorted(problems.items()))
# -> [('broken', 'refused'), ('slow', 'too slow')]
never_in_time.set()
pool.shutdown()
```

What to say next:

- The slow call still holds a worker. Give the HTTP client a timeout just above the deadline, or a dead supplier will fill the pool.
- Return the problems to the caller, so the page can show "2 of 3 suppliers answered".
- Cache the last good price for each supplier, with its age, as a fallback.

## Recap

- An executor is a pool with a queue. A future is a ticket for one result or one exception.
- `map`: input order, stops at the first error. `submit` with `as_completed`: finish order, one decision per job.
- Exceptions stay in the future until you read it. Add a callback or read every result.
- A timeout on `result()` doesn't stop the work, and running jobs can't be cancelled. Put timeouts inside the job.
- The end of a `with` block waits for everything.
- Never wait inside a pool for another job in the same pool.
- The queue is unbounded. Use `buffersize` (3.14) or a window for large inputs.
- A dead worker breaks the whole process pool. Create a new one and retry only safe jobs.
- One long-lived pool per kind of work, sized by the resource behind it, with its own limit for each partner.
