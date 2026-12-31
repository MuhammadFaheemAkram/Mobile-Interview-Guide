---
title: Mixing Sync and Async Code
summary: "How to call blocking code from the event loop and async code from threads, what FastAPI does with def and async def, and how to find a blocked loop."
level: advanced
tags: [python, asyncio, threads, fastapi, anyio]
checked: 2026-12-23
---

## Overview

Thirty-one endpoints get one new word, `async`, in a pull request called "Use async for better performance". This is one of them:

```python
@app.get("/parcels/{code}")
async def track(code: str):  # before: def track
    return requests.get(f"{COURIER_URL}/{code}", timeout=5).json()
```

The courier's API needs two seconds. Before the change, ten people who asked at the same moment each waited about two seconds. Now the last one waits twenty. The health check gets no answer in that time either.

As a plain `def`, every call had its own thread. As `async def`, all calls share the one thread that runs the event loop, and `requests.get` holds it until the courier answers. This is called **blocking the loop**. An `async def` function lets other work run only when it pauses at an `await`, and there is none here.

Real projects always mix both worlds: an async FastAPI app, plus an old payment SDK, a PDF library and a CPU-heavy password hash. Interviewers want to hear three things:

- how to call blocking code safely from async code (use a worker thread or a process);
- how to call async code from sync code (start a loop, or hand work to one that is running);
- how FastAPI decides where your endpoint runs, and what happens when its thread pool is full.

## How it works under the hood

### One rule: the loop thread must never wait

The event loop is one thread running one step at a time. A step ends only at an `await` that really has to wait, or when the function finishes. `time.sleep(1)`, `requests.get(...)` and a big loop contain no `await`, so they hold the thread the whole time.

This small program has a "heartbeat" task that should tick every 10 ms. We count its ticks while a 200 ms job runs, first on the loop, then in a thread.

```python
import asyncio
import time


async def heartbeat(ticks: list[float]) -> None:
    while True:
        await asyncio.sleep(0.01)
        ticks.append(time.perf_counter())


async def main() -> None:
    ticks: list[float] = []
    beat = asyncio.create_task(heartbeat(ticks))
    await asyncio.sleep(0)               # let the heartbeat start

    time.sleep(0.2)                      # blocks the loop
    print("blocked, ticks:", len(ticks))

    await asyncio.to_thread(time.sleep, 0.2)   # blocks a worker thread
    print("in a thread, ticked:", len(ticks) > 5)
    beat.cancel()


asyncio.run(main())
```

```text
blocked, ticks: 0
in a thread, ticked: True
```

In a server, each missing tick is another user's request that did not move.

### From async to sync: move the blocking call off the loop

`asyncio.to_thread(func, *args)` runs `func` in a worker thread and gives you something to await. Your coroutine pauses, the loop stays free, and you get the result (or the exception) when the thread is done.

```mermaid
sequenceDiagram
  participant L as Event loop
  participant P as Thread pool
  L->>P: submit blocking call
  Note over L: runs other tasks
  P-->>L: result, via call_soon_threadsafe
  L->>L: resume the coroutine
```

Underneath, `to_thread` calls `loop.run_in_executor(None, ...)`. `None` means the loop's default `ThreadPoolExecutor`, which has at most `min(32, cpu_count + 4)` threads. On a 2-CPU server that is only 6.

| Tool | Use it when |
| --- | --- |
| `asyncio.to_thread(f, x)` | Default choice for blocking I/O |
| `loop.run_in_executor(pool, f, x)` | You want your own pool, with its own size |
| `run_in_executor` with a `ProcessPoolExecutor` | CPU-heavy pure Python work |
| `anyio.to_thread.run_sync(f, x)` | FastAPI, Starlette or any AnyIO-based code |

One difference is easy to miss. `to_thread` copies the current **context variables** (request id, current user) into the thread. `run_in_executor` does not.

```python
import asyncio
from contextvars import ContextVar

request_id: ContextVar[str] = ContextVar("request_id", default="none")


def blocking_log() -> str:
    return f"request={request_id.get()}"


async def main() -> None:
    request_id.set("r-42")
    loop = asyncio.get_running_loop()
    print(await asyncio.to_thread(blocking_log))            # -> request=r-42
    print(await loop.run_in_executor(None, blocking_log))   # -> request=none


asyncio.run(main())
```

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** `to_thread` is Python's `withContext(Dispatchers.IO)`. In Dart, blocking calls are easy to spot because their names end in `Sync`, as in `readAsStringSync`. In Python nothing marks them: `requests.get` looks harmless and no compiler warns you.

### Threads do not fix CPU work

A worker thread still needs the GIL (the lock that lets only one thread run Python bytecode at a time in the default build). So the right place depends on what the function does:

| Work | Where | Why |
| --- | --- | --- |
| Blocking I/O: old SDK, file, `requests` | Thread | The GIL is released while waiting |
| C code that releases the GIL: Argon2, zlib, much of numpy | Thread | It runs truly in parallel |
| Pure Python CPU work: parsing, loops | Process | A thread would fight the loop for the GIL |
| Minutes of work | Job queue and a worker | It should survive a restart |

With pure Python work in a thread, the loop is not frozen, but it gets slower. The two threads take turns, with a switch about every 5 ms.

### From sync to async: who owns the loop?

There are three situations, and each has one correct tool.

```mermaid
flowchart TD
  A["Sync code wants to call an async function"] --> B{"Is a loop running?"}
  B -->|no| C["asyncio.run"]
  B -->|yes, in another thread| D["run_coroutine_threadsafe"]
  B -->|yes, in this thread| E["Make the caller async and await"]
```

1. **No loop yet**: a script, a CLI command, a Celery task. Call `asyncio.run(main())` once, at the top.
2. **A loop runs in another thread**: you are in a worker thread. Use `asyncio.run_coroutine_threadsafe(coro, loop)`, or AnyIO's `from_thread.run`.
3. **A loop runs in this same thread**: you are inside a coroutine, somewhere up the stack. There is no safe way to wait here. The function itself must become `async`.

Case 3 surprises people. `asyncio.run` checks for it and refuses:

```python
import asyncio


async def fetch() -> int:
    return 1


def helper() -> int:
    coro = fetch()
    try:
        return asyncio.run(coro)
    finally:
        coro.close()


async def main() -> None:
    try:
        helper()
    except RuntimeError as error:
        print(error)


asyncio.run(main())
```

```text
asyncio.run() cannot be called from a running event loop
```

Python refuses for a good reason. If `helper` could wait, it would hold the only thread that can complete what it waits for: a deadlock.

So async spreads upwards: once one function awaits, its callers must await too. People call this **function colouring**. A notebook hits the same error, because its cells already run on a loop; there, write `await main()` directly.

### Almost nothing on the loop is thread-safe

From another thread, never call `queue.put_nowait`, `event.set()`, `future.set_result()` or `loop.create_task` on asyncio objects. They do not lock, and they do not wake a sleeping loop, so the bug looks like "it sometimes hangs".

Only two doors are safe from outside:

- `loop.call_soon_threadsafe(callback, *args)`: run a normal function on the loop.
- `asyncio.run_coroutine_threadsafe(coro, loop)`: run a coroutine on the loop. It returns a `concurrent.futures.Future`, which you can wait on with `.result(timeout=...)`.

```python
import asyncio


async def load_price(sku: str) -> int:
    await asyncio.sleep(0.01)
    return len(sku) * 100


def legacy_report(loop: asyncio.AbstractEventLoop) -> int:
    """Runs in a worker thread, needs a value from async code."""
    future = asyncio.run_coroutine_threadsafe(load_price("ABC"), loop)
    return future.result(timeout=2) + 1


async def main() -> None:
    loop = asyncio.get_running_loop()
    print(await asyncio.to_thread(legacy_report, loop))  # -> 301


asyncio.run(main())
```

### What FastAPI does with `def` and `async def`

FastAPI accepts both, and treats them very differently:

- `async def` endpoint or dependency: awaited **on the event loop**.
- plain `def` endpoint or dependency: run **in a worker thread** from AnyIO's pool, so blocking code is fine there.

You can see it by asking each function whether it is running on a loop:

```python
import asyncio
from typing import Annotated

from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

app = FastAPI()


def where() -> str:
    try:
        asyncio.get_running_loop()
        return "event loop"
    except RuntimeError:
        return "worker thread"


def sync_dep() -> str:
    return where()


@app.get("/a")
async def a(dep: Annotated[str, Depends(sync_dep)]) -> dict[str, str]:
    return {"endpoint": where(), "dependency": dep}


@app.get("/b")
def b() -> dict[str, str]:
    return {"endpoint": where()}
```

```python
with TestClient(app) as client:
    print(client.get("/a").json())
    print(client.get("/b").json())
```

```text
{'endpoint': 'event loop', 'dependency': 'worker thread'}
{'endpoint': 'worker thread'}
```

That gives a simple decision table:

| Your endpoint uses | Declare it | Result |
| --- | --- | --- |
| Async libraries only (asyncpg, `httpx.AsyncClient`) | `async def` | Best for many slow I/O calls |
| Blocking libraries (`requests`, sync SQLAlchemy) | `def` | Safe, limited by threads |
| Mostly async, one blocking call | `async def` + `to_thread` | Safe |
| Blocking call inside `async def` | never | Freezes the whole worker |

> [!WARNING]
> The worst choice is the one that looks most modern: `async def` with a blocking library inside. A plain `def` endpoint with the same body would have been fine.

### The 40-thread limit

AnyIO allows **40** threads at once by default, per event loop, so per worker process. This one limit is shared by sync endpoints, sync dependencies, sync `BackgroundTasks`, exception handlers written with `def`, and disk operations on large uploads.

When all 40 are busy, request 41 does not fail. It waits, without an error or a log line. Endpoints written with `async def` still answer, unless they have a sync dependency.

The default is not a law. You can change it at start-up, or give one slow integration its own limit.

```python
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import anyio.to_thread
from fastapi import FastAPI
from fastapi.testclient import TestClient


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    limiter = anyio.to_thread.current_default_thread_limiter()
    print("default:", limiter.total_tokens)
    limiter.total_tokens = 80
    yield


app = FastAPI(lifespan=lifespan)


@app.get("/limit")
async def limit() -> float:
    return anyio.to_thread.current_default_thread_limiter().total_tokens


with TestClient(app) as client:
    print("now:", client.get("/limit").json())
```

```text
default: 40
now: 80.0
```

> [!SENIOR]
> Before raising the limit, look at what the threads wait for. If each one needs a database connection and the pool holds 15, then 80 threads only means 65 of them wait for a connection instead of for a thread. Size the two together, or keep the thread limit low and let requests queue in one visible place.

## Code examples

### A timeout does not stop a thread

Python cannot kill a thread. When you cancel a coroutine that is waiting for `to_thread`, you stop **waiting**. The function keeps running.

```python
import asyncio
import time

log: list[str] = []


def slow_export() -> None:
    time.sleep(0.15)
    log.append("export finished anyway")


async def main() -> None:
    try:
        async with asyncio.timeout(0.05):
            await asyncio.to_thread(slow_export)
    except TimeoutError:
        log.append("caller timed out")
    await asyncio.sleep(0.2)
    print(log)


asyncio.run(main())
```

```text
['caller timed out', 'export finished anyway']
```

The consequence is serious for writes. If `slow_export` charged a card, the caller saw a timeout, but the charge happened. Retrying charges twice unless the call has an idempotency key.

So put the timeout **inside** the blocking call (`requests.get(..., timeout=5)`, a database statement timeout). Use the outer one only as a safety net.

For your own long loops, pass a `threading.Event` and check it:

```python
import asyncio
import threading
import time


def import_rows(stop: threading.Event) -> str:
    for row in range(1_000):
        if stop.is_set():
            return "stopped early"
        time.sleep(0.005)          # work on one row
    return "finished"


async def main() -> None:
    stop = threading.Event()
    job = asyncio.create_task(asyncio.to_thread(import_rows, stop))
    await asyncio.sleep(0.03)
    stop.set()                     # ask, do not kill
    print(await job)               # -> stopped early


asyncio.run(main())
```

> [!NOTE]
> **AnyIO**, the library under FastAPI and Starlette, chooses the other default. If an AnyIO cancel scope such as `anyio.fail_after(1)` expires during `anyio.to_thread.run_sync(f)`, it **waits** for the thread to finish, so no work continues behind your back. Pass `abandon_on_cancel=True` for harmless reads that you are happy to abandon.

### Measure how long the loop was blocked

A task that sleeps for a fixed time and checks how late it woke up measures **loop lag**. It is a few lines, cheap, and the best single health metric for an async service.

```python
import asyncio
import time
from collections.abc import Callable


async def watch_loop(
    report: Callable[[float], None], interval: float = 0.02, limit: float = 0.1
) -> None:
    while True:
        start = time.perf_counter()
        await asyncio.sleep(interval)
        lag = time.perf_counter() - start - interval
        if lag > limit:
            report(lag)          # in production: a histogram metric


async def main() -> None:
    lags: list[float] = []
    watcher = asyncio.create_task(watch_loop(lags.append))
    await asyncio.sleep(0)
    time.sleep(0.2)              # somebody's blocking call
    await asyncio.sleep(0.05)
    print("alerts:", len(lags), "over 100 ms:", lags[0] > 0.1)
    watcher.cancel()


asyncio.run(main())
```

```text
alerts: 1 over 100 ms: True
```

Lag tells you **that** the loop was blocked. To find **who** did it, use asyncio's debug mode in development. It logs every step that takes longer than `loop.slow_callback_duration` (100 ms by default) and names the task.

```python
asyncio.run(weather(), debug=True)
```

The log then holds a warning such as `Executing <Task ... coro=<weather()> ...> took 0.150 seconds`.

For a whole server, set `PYTHONASYNCIODEBUG=1`. Debug mode adds overhead, so in production take stack samples with a sampling profiler such as py-spy instead: the blocking line is at the top of the main thread again and again.

### Wrapping a sync client as a small adapter

Do not scatter `to_thread` over the codebase. Hide the blocking SDK behind one class. The rest of the app sees an async interface, and later you can swap in a real async client without touching any caller.

```python
import asyncio
import time


class LegacySmsSdk:                      # third-party, blocking
    def send(self, to: str, text: str) -> str:
        time.sleep(0.01)
        return f"sent:{to}"


class SmsGateway:
    """Async face of a blocking SDK."""

    def __init__(self, sdk: LegacySmsSdk, max_parallel: int = 5) -> None:
        self._sdk = sdk
        self._slots = asyncio.Semaphore(max_parallel)

    async def send(self, to: str, text: str) -> str:
        async with self._slots:
            return await asyncio.to_thread(self._sdk.send, to, text)


async def main() -> None:
    gateway = SmsGateway(LegacySmsSdk())
    print(await gateway.send("user-1", "Your code is ready"))  # -> sent:user-1


asyncio.run(main())
```

The semaphore is a **bulkhead**: this one slow integration can never take more than five threads, so it cannot starve everything else that shares the pool. In AnyIO code, pass `limiter=anyio.CapacityLimiter(5)` to `run_sync` for the same effect.

Check that the SDK is thread-safe first. If its documentation does not say so, use one client per thread or a parallel limit of 1.

### Common blocking libraries and their replacements

| Blocking | Async option |
| --- | --- |
| `time.sleep` | `asyncio.sleep` |
| `requests` | `httpx.AsyncClient`, aiohttp |
| psycopg in sync mode, psycopg2 | asyncpg, psycopg 3 async |
| Sync SQLAlchemy `Session` | `AsyncSession`, or keep it in `def` endpoints |
| `redis.Redis` | `redis.asyncio.Redis` |
| `open()` on slow or network disks | `to_thread`, or `anyio.open_file` (threads inside) |
| Password hashing, image work | `to_thread` or a process pool |

## Pitfalls and interview traps

> [!TRAP]
> "I wrote `async def`, so it does not block." The keyword does not make anything non-blocking. Only an `await` on something that really waits gives the loop back. An `async def` with `requests.get` inside is still blocking code.

> [!TRAP]
> "`to_thread` makes CPU work faster." For pure Python it does not: the GIL allows one thread at a time in the default build. It only stops the loop from being fully frozen. Use a process pool, or C code that releases the GIL.

> [!TRAP]
> "The timeout cancelled the work." It cancelled the waiting. The thread runs on, holds its pool slot and may still write to the database. Ten such timeouts can quietly fill a pool of ten.

> [!TRAP]
> Passing an ORM `Session` or a loaded object with lazy relationships into `to_thread`. A session is not safe to share: while the thread uses it, the coroutine must not touch it. Open the session inside the thread function, or pass plain ids and values.

> [!TRAP]
> Calling `asyncio.run` for every item inside a sync loop. Each call builds a new event loop and closes it. A pooled client or database engine created in the first loop then breaks in the second, with errors such as "attached to a different loop" or "Event loop is closed".

## Interview questions

### Q1. What does "blocking the event loop" mean?

An asyncio program runs all its tasks on one thread. The loop runs one task until it reaches an `await` that has to wait, then runs the next. If a task calls something slow that does not await, such as `time.sleep`, `requests.get` or a heavy calculation, the thread is stuck there. No other task runs, no socket is read, no timer fires.

In a web server that means every request in that worker waits, including the health check. One 2-second call does not slow one user; it adds up to 2 seconds for everyone on that worker. The fix is an async library, a worker thread for blocking I/O, or a process for CPU work.

### Q2. In FastAPI, when do you use `def` and when `async def`?

I look at what the function calls. If everything inside is async, such as asyncpg or an async HTTP client, I use `async def`, and it runs directly on the event loop. If it uses blocking libraries, such as sync SQLAlchemy or `requests`, I use plain `def`, and FastAPI runs it in a worker thread.

The dangerous mix is `async def` with a blocking call, because FastAPI trusts the keyword and runs it on the loop. If I have mostly async code and one blocking call, I keep `async def` and wrap that one call in `to_thread`.

For a trivial function with no I/O at all, `async def` is slightly cheaper, because it avoids the thread hop. That also applies to tiny dependencies.

### Q3. What is the difference between `asyncio.to_thread` and `run_in_executor`?

`to_thread` is a thin helper on top of `run_in_executor`. It always uses the loop's default thread pool, accepts keyword arguments, and copies context variables into the thread, so a request id in the logs still works.

`run_in_executor` is lower level. It takes the executor as an argument, so I can pass a dedicated thread pool or a process pool. It accepts positional arguments only, so I need `functools.partial` for keywords, and it does not copy context.

I use `to_thread` by default, and `run_in_executor` when I need my own pool: to limit one slow dependency, or to use processes.

### Q4. What is wrong with this code?

```python
import requests
from fastapi import FastAPI

app = FastAPI()


@app.get("/weather/{city}")
async def weather(city: str) -> dict:
    response = requests.get(f"https://api.example.com/weather/{city}")
    return response.json()
```

The main problem: `requests.get` is blocking and runs on the event loop. While it waits, this worker answers nobody.

The second problem is that `requests` has no timeout by default. If the other service hangs, this worker hangs forever. Third, it opens a new connection for each call and never checks the status code.

The quick fix is to remove `async`, so FastAPI uses a thread, and to add a timeout. The better fix is one shared `httpx.AsyncClient`, created in the lifespan, with explicit timeouts, and `await client.get(...)`. In review I would also ask for a cache, since weather does not change every second.

### Q5. How do you call an async function from synchronous code?

It depends on where the loop is. In a script or a worker process with no loop, I call `asyncio.run(main())` once at the entry point and stay async inside it.

If I am in a worker thread and a loop is running in another thread, I use `asyncio.run_coroutine_threadsafe(coro, loop)` and wait on the future it returns, with a timeout. In FastAPI code, `anyio.from_thread.run` does the same from a `def` endpoint.

If a loop is running in my own thread, I cannot wait synchronously, because I would block the loop that must do the work. The honest answer is to make the function async.

### Q6. What does this print, and how long does the program take?

```python
import asyncio
import time


async def main() -> None:
    try:
        async with asyncio.timeout(0.05):
            await asyncio.to_thread(time.sleep, 0.4)
    except TimeoutError:
        print("timeout")


start = time.perf_counter()
asyncio.run(main())
print("fast exit" if time.perf_counter() - start < 0.3 else "slow exit")
```

```text
timeout
slow exit
```

The timeout fires after 50 ms and `main` finishes. But `asyncio.run` shuts down the default executor before it returns, and that waits for running threads (up to 5 minutes by default). So the program takes about 400 ms.

It shows two facts at once: cancelling does not stop a thread, and shutdown waits for it. In production this is a common reason why a container ignores a graceful stop until it is killed. The blocking call needs its own timeout.

### Q7. Which work shares FastAPI's thread pool, and what happens when it is full?

Everything FastAPI runs synchronously on my behalf: `def` endpoints, `def` dependencies, sync background tasks and sync exception handlers. They share one AnyIO limit of 40 threads per process. My own `asyncio.to_thread` calls use a different pool, the loop's default executor.

When all 40 are busy, new sync work waits in line. There is no error. Users see latency grow, while CPU looks idle. An `async def` endpoint without sync dependencies still answers fast, which is a useful hint when diagnosing.

I can raise the limit in the lifespan, but first I check what the threads wait for. Usually it is a slow downstream call without a timeout, or a database pool smaller than the thread pool.

### Q8. How do you safely pass data from a thread to an asyncio task?

Through `loop.call_soon_threadsafe`. asyncio's own queue, event and future are not thread-safe: calling `queue.put_nowait` from a thread may work many times and then hang, because nothing wakes the loop from its sleep on sockets.

So a callback from an SDK thread does `loop.call_soon_threadsafe(queue.put_nowait, item)`. That schedules the put on the loop thread and wakes it. If I need backpressure, meaning the producer must slow down when the consumer is behind, I use `asyncio.run_coroutine_threadsafe(queue.put(item), loop).result()`. This blocks the producer thread until there is space, which is exactly what I want.

### Q9. Is a sync FastAPI app a bad design?

No. `def` endpoints with sync SQLAlchemy are simple, easy to debug, and fast enough for most products. Each request uses a thread while it waits, so the ceiling is the number of threads and database connections. For typical CRUD, where a request takes 20 ms, 40 threads can serve far more traffic than most apps get.

Async wins when requests spend a long time waiting: calling slow external APIs, streaming answers, WebSockets, thousands of idle connections. There a thread per request is expensive and a coroutine is cheap.

What I would avoid is a half-converted app where nobody knows which rule applies. Pick one style as the default and write down the exceptions.

### Q10. How would you detect a blocked event loop in production?

First, a metric. A small background task sleeps for, say, 100 ms and records how late it woke up. I export that as a histogram and alert on the 99th percentile. Loop lag rises before users complain, and it separates "our loop is blocked" from "the database is slow".

Then, finding the cause. I take stack samples from the running process with py-spy. If the main thread is repeatedly inside the same function, that is the culprit. Traces help too: a request with a long gap where no child span is active is suspicious.

To prevent the next one, I run tests with asyncio debug mode and use Ruff, whose `ASYNC` rules flag calls such as `time.sleep` and `requests` inside `async def`.

### Q11. Incident: every 10 minutes all requests on one worker freeze for 3 seconds. How do you investigate?

All requests at once points to something shared by the process: the event loop, the garbage collector, or a lock. The regular interval points to a scheduled job or an expiring cache.

I would check loop lag for that worker first. If it spikes to 3 seconds, I look for periodic work in the process: a cache refresh, a metrics export, a cleanup task. A typical find is an `async def refresh()` that loads a big file and parses it with pure Python on the loop.

To confirm, I capture stacks during the freeze. The immediate fix is to move the parse to a process or a separate job. The lasting fix is a loop-lag alert, a lint rule, and a team rule that scheduled work does not run inside API workers.

> [!SENIOR]
> A strong answer says what the evidence makes unlikely. "Only one worker" makes the database unlikely. "All its endpoints" makes one slow query unlikely. Say this reasoning aloud; it is what the interviewer is scoring.

### Q12. You own a large sync codebase and the team wants to "move to async". What do you say?

I ask which problem we are solving. If the slow part is the database or CPU, async will not make it faster; it only lets one process wait for more things at once. Often better indexes, a few more workers or a job queue give more for less.

If the need is real, for example many slow external calls or streaming, I go step by step. FastAPI allows both styles in one app, so existing endpoints stay `def`. New I/O-heavy endpoints are `async def`, with an async client. I start at the edges and keep business logic as plain functions with no I/O, which work in both worlds.

The database layer comes last, because `AsyncSession` changes how lazy loading behaves. I set a measurable goal, compare on real traffic, and keep the right to stop halfway in a stable state.

### Q13. Your team maintains an internal client library. Should it be sync, async, or both?

I would ask who calls it. If all services are async, async only is fine. If batch jobs and sync services use it too, we need both, but not two copies of the logic.

The clean way is to split the library. The core builds requests, parses responses and decides on retries; it does no I/O at all. On top sit two thin shells, one with a sync HTTP client and one with an async client. HTTPX offers both with the same API, so each shell is small.

What I would not do is wrap the async version with `asyncio.run` inside each sync method. It breaks when a loop is already running, and it cannot reuse connections between calls.

## Problem solving

### Problem 1: Turn a callback SDK into an async stream

A device SDK runs its own thread and calls `on_reading(value)` for each sensor value, and `on_close()` at the end. Write `readings(sdk)` so that async code can use `async for value in readings(sdk)`. The producer must slow down if the consumer is slow.

#### Solution

The values cross from a foreign thread to the loop, so use the two safe doors. A bounded queue gives backpressure: `run_coroutine_threadsafe(queue.put(...)).result()` makes the SDK thread wait for a free place.

```python
import asyncio
import threading
from collections.abc import AsyncIterator, Callable


class SensorSdk:
    """Stand-in for a third-party SDK with its own thread."""

    def start(self, on_reading: Callable[[int], None], on_close: Callable[[], None]):
        def work() -> None:
            for value in (3, 5, 8):
                on_reading(value)
            on_close()

        threading.Thread(target=work).start()
```

```python
CLOSED = object()


async def readings(sdk: SensorSdk) -> AsyncIterator[int]:
    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[object] = asyncio.Queue(maxsize=2)

    def push(item: object) -> None:          # runs in the SDK thread
        asyncio.run_coroutine_threadsafe(queue.put(item), loop).result()

    sdk.start(on_reading=push, on_close=lambda: push(CLOSED))
    while (item := await queue.get()) is not CLOSED:
        yield item


async def main() -> None:
    print([value async for value in readings(SensorSdk())])  # -> [3, 5, 8]


asyncio.run(main())
```

Follow-ups to mention: if the consumer stops early, the SDK thread waits forever in `result()`, so a real version adds a `finally` that stops the SDK, and a timeout on `result()`. If losing old values is acceptable, `call_soon_threadsafe` with a "drop the oldest" rule never blocks the device thread.

### Problem 2: Review this endpoint

```python
@app.post("/register")
async def register(data: RegisterIn, db: Annotated[Session, Depends(get_db)]):
    user = User(email=data.email, password=hasher.hash(data.password))
    db.add(user)
    db.commit()
    smtp.send_message(welcome_mail(user))
    return {"id": user.id}
```

`Session` is the sync SQLAlchemy session, `hasher` is an Argon2 hasher, and `smtp` is a standard library `smtplib` client. Find the problems and give a fix that changes as little as possible.

#### Solution

Three blocking calls run on the event loop: the Argon2 hash (tens of milliseconds of CPU on purpose), the database commit (network), and the mail (network, often the slowest). Under load, registrations freeze every other endpoint in this worker.

**Smallest fix:** delete the word `async`. FastAPI then runs the whole function in a worker thread. Argon2 releases the GIL while hashing, so even that part no longer holds up the loop.

**Better design:** the mail should not be in the request. If the mail server is down, the user is created but sees an error, tries again, and gets "email already used". Move it to a background job, stored in the same transaction as the user (the outbox pattern).

**Also worth saying:** a shared `smtplib` connection is not made for use from several threads, and the unique constraint on the email column must be handled, because two parallel requests can both pass a "does it exist?" check.

## Recap

- The event loop is one thread. A call that waits without `await` freezes every task in the process.
- Blocking I/O goes to a thread (`asyncio.to_thread`), pure Python CPU work to a process, long work to a job queue.
- `to_thread` copies context variables; `run_in_executor` does not.
- A timeout stops the waiting, not the thread. Put timeouts inside the blocking call and make writes idempotent.
- From sync code: `asyncio.run` once at the top, or `run_coroutine_threadsafe` when a loop runs in another thread.
- From another thread, touch asyncio objects only through `call_soon_threadsafe` or `run_coroutine_threadsafe`.
- FastAPI runs `async def` on the loop and `def` in a pool of 40 threads shared by endpoints, dependencies and background tasks.
- `async def` with a blocking library is the worst mix; a plain `def` is safe.
- Watch loop lag in production, use debug mode and lint rules earlier.
- Migrate from sync to async only for a measured reason, endpoint by endpoint.
