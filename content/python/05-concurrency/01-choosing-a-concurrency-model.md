---
title: Choosing a Concurrency Model
summary: "How to pick between threads, asyncio, processes and subinterpreters by asking one question first: is the program waiting or computing?"
level: core
tags: [python, concurrency, asyncio, threads, processes]
checked: 2026-12-23
---

## Overview

Two developers want to clean the address lines of a large import faster. One suggests threads, the other says that only processes help with CPU work. They measure both on a machine with four cores, with 200,000 lines and `pool.map(clean, lines)`, and add the plain loop to compare.

```text
plain loop      0.06 s
4 threads       2.1 s
4 processes    31 s
```

Both were wrong. Cleaning one line takes less than a microsecond. Handing it to another worker as a separate job takes much longer, and a process also needs every line and every result sent as bytes. Nobody had asked what the work was made of.

Python gives you four tools for doing many things at once:

- **Threads**: several workers inside one process, sharing memory.
- **asyncio**: one thread that switches between many waiting jobs.
- **Processes**: several separate Python programs, each with its own memory.
- **Subinterpreters**: several isolated Pythons inside one process (standard library since 3.14).

Each one solves a different problem. Interviewers ask "threads, processes or asyncio?" because the answer shows whether you understand the GIL, where your program spends its time, and what each option costs. A list of definitions is a junior answer. A senior answer starts with a question: **what is the work waiting for?**

## How it works under the hood

### Concurrency is not parallelism

**Concurrency** means several jobs are in progress during the same period. They may take turns.

**Parallelism** means several jobs run at the same instant, on different CPU cores.

One cook who puts rice on, then chops vegetables while it boils, is concurrent. Two cooks chopping at the same time are parallel. If most of the work is waiting for water to boil, a second cook adds almost nothing.

### I/O-bound or CPU-bound

This is the first thing to find out about any slow piece of work.

| | I/O-bound | CPU-bound |
| --- | --- | --- |
| The time goes to | Waiting for something outside | Computing |
| CPU during the work | Mostly idle | One core at 100% |
| Examples | HTTP calls, database, files | Resizing images, parsing, maths |
| What helps | Concurrency | Parallelism |

A typical API endpoint is I/O-bound: a few milliseconds of Python around tens of milliseconds of database time.

Do not guess. Compare **wall time** (the clock on the wall) with **CPU time** (time the processor worked for you):

```python
import time


def measure(work) -> str:
    wall, cpu = time.perf_counter(), time.process_time()
    work()
    wall = time.perf_counter() - wall
    cpu = time.process_time() - cpu
    return "CPU-bound" if cpu / wall > 0.5 else "I/O-bound"


print(measure(lambda: time.sleep(0.1)))  # -> I/O-bound
print(measure(lambda: sum(n * n for n in range(1_000_000))))  # -> CPU-bound
```

If CPU time is close to wall time, the work is computing. If it is far below, the work is waiting.

### The one rule about the GIL you need here

The standard build of CPython has a **global interpreter lock** (GIL): only one thread at a time may run Python bytecode in an interpreter. The full story is in the topic on the GIL and free-threaded Python. For choosing a model you need two facts:

- A thread **releases** the GIL while it waits for I/O. Many C functions also release it during heavy work, for example compression, hashing of large data and many NumPy operations.
- A thread running plain Python code **holds** it, apart from regular hand-overs to other threads.

So threads help when the work waits, or when the heavy part is inside C code that releases the GIL. They do not speed up a Python loop.

### The four options side by side

| | Runs in parallel? | Memory | Who decides to switch |
| --- | --- | --- | --- |
| Threads | No, for Python code | Shared | The interpreter and the OS |
| asyncio | No | Shared, one thread | Your code, at `await` |
| Processes | Yes | Separate | The OS |
| Subinterpreters | Yes | Separate, same process | The interpreter and the OS |

The last column matters for bugs. With threads, a switch can happen between almost any two steps, so shared data needs locks. With asyncio, a switch happens only at an `await` that really has to wait (or at `async for` and `async with`), so there are fewer places to check. With processes, there is no shared data by default, so the cost moves to copying.

### What each one costs

Order of magnitude on one machine (Linux, Python 3.13), measured by starting and finishing an empty job:

```text
asyncio task                 about 6 microseconds
thread                       about 80 microseconds
process (fork, forkserver)   about 2 milliseconds
process (spawn)              about 70 milliseconds
```

A process also carries its own Python with its own imports. For a service with many libraries that is often 50 to 200 MB per process. A waiting asyncio task is only a small object on the heap, so one process can hold many thousands of them.

### A decision you can draw

```mermaid
flowchart TD
  A["What is the work doing?"] -->|computing| B{"Inside C code that frees the GIL?"}
  A -->|waiting| C{"Libraries are async?"}
  B -->|yes| D["Threads"]
  B -->|no| E["Processes"]
  C -->|yes, many waits| F["asyncio"]
  C -->|no| G["Threads"]
```

| Situation | First choice | Why |
| --- | --- | --- |
| Thousands of open connections | asyncio | Waiting is nearly free |
| A script calling 200 URLs | Threads or asyncio | Both are fine at this size |
| Blocking library, no async version | Threads | The library stays as it is |
| Pure Python number crunching | Processes | Needs several cores |
| NumPy, compression, hashing | Threads | C code releases the GIL |
| Work that outlives the request | A job queue | Must survive a restart |

The last row is easy to forget. If a job takes 40 seconds and must not be lost, the answer is a background worker, not a cleverer thread.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** a Swift `Task` or a Kotlin coroutine on `Dispatchers.Default` runs on a pool of about one thread per core, so CPU work in several tasks really runs in parallel. An asyncio task never does: all tasks of a loop share **one** thread, like async code in one Dart isolate. The closest thing to a Dart isolate is a process or a subinterpreter: own memory, messages in between.

## Code examples

### Measuring all of it yourself

The best way to remember the rules is to see the numbers. First, two jobs: one that only waits, one that only computes.

```python
import asyncio
import time
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from multiprocessing import get_context


def call_service(_: int) -> int:
    time.sleep(0.1)  # stands for a blocking network call
    return 1


def count_primes(limit: int) -> int:
    found = 0
    for n in range(2, limit):
        if all(n % d for d in range(2, int(n**0.5) + 1)):
            found += 1
    return found


def timed(label, work):
    start = time.perf_counter()
    total = work()
    print(f"{label:<18}{time.perf_counter() - start:5.2f} s  total={total}")
```

Now the waiting job, eight times: in sequence, with threads, and with asyncio.

```python
def io_demo() -> None:
    jobs = range(8)
    timed("one by one", lambda: sum(map(call_service, jobs)))

    with ThreadPoolExecutor(max_workers=8) as pool:
        timed("8 threads", lambda: sum(pool.map(call_service, jobs)))

    async def call_service_async() -> int:
        await asyncio.sleep(0.1)  # waits without blocking the thread
        return 1

    async def all_at_once() -> int:
        return sum(await asyncio.gather(*(call_service_async() for _ in jobs)))

    timed("asyncio", lambda: asyncio.run(all_at_once()))


if __name__ == "__main__":
    io_demo()
```

On one machine:

```text
one by one         0.80 s  total=8
8 threads          0.10 s  total=8
asyncio            0.10 s  total=8
```

Threads and asyncio tie. Both let the eight waits overlap.

Then the computing job, four times:

```python
def cpu_demo() -> None:
    jobs = [120_000] * 4
    timed("one by one", lambda: sum(map(count_primes, jobs)))

    with ThreadPoolExecutor(max_workers=4) as pool:
        timed("4 threads", lambda: sum(pool.map(count_primes, jobs)))

    ctx = get_context("forkserver")
    with ProcessPoolExecutor(max_workers=4, mp_context=ctx) as pool:
        list(pool.map(count_primes, [10] * 4))  # start the workers first
        timed("4 processes", lambda: sum(pool.map(count_primes, jobs)))


if __name__ == "__main__":
    cpu_demo()
```

On the same machine, with 4 cores:

```text
one by one         0.54 s  total=45204
4 threads          0.55 s  total=45204
4 processes        0.15 s  total=45204
```

Four threads were no faster than one, because they took turns holding the GIL. Four processes were 3.6 times faster, not 4 times: sending the work and collecting the results is not free.

### Threads that do run in parallel

`hashlib` releases the GIL while it hashes a large block, so the same thread pool now uses all the cores.

```python
import hashlib
import time
from concurrent.futures import ThreadPoolExecutor

blob = b"x" * 50_000_000


def digest(_: int) -> str:
    return hashlib.sha256(blob).hexdigest()


start = time.perf_counter()
one_by_one = [digest(n) for n in range(4)]
print(f"one by one {time.perf_counter() - start:.2f} s")

start = time.perf_counter()
with ThreadPoolExecutor(max_workers=4) as pool:
    in_threads = list(pool.map(digest, range(4)))
print(f"4 threads  {time.perf_counter() - start:.2f} s")
assert one_by_one == in_threads
```

On one machine:

```text
one by one 0.14 s
4 threads  0.05 s
```

This is why "threads never help CPU work in Python" is wrong. The correct sentence is "threads don't speed up CPU work **written in Python**".

### Mixing models: wait in threads, compute in processes

Real jobs are often mixed: download a file (waiting), then process it (computing). Use one pool for each part.

```python
import time
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from multiprocessing import get_context


def download(name: str) -> str:
    time.sleep(0.02)  # stands for a network call
    return f"{name} " * 1000


def count_words(text: str) -> int:
    return len(text.split())


if __name__ == "__main__":
    names = ["a.txt", "b.txt", "c.txt"]
    ctx = get_context("forkserver")
    with ThreadPoolExecutor(8) as io, ProcessPoolExecutor(2, ctx) as cpu:
        texts = io.map(download, names)
        print(list(cpu.map(count_words, texts)))  # -> [1000, 1000, 1000]
```

The two pools have different sizes on purpose. The I/O pool is sized by how many waits you want to overlap. The CPU pool is sized by cores.

## Pitfalls and interview traps

> [!TRAP]
> "The GIL makes threads useless." Most backend work is waiting, and a waiting thread does not hold the GIL. Threads are a good tool for I/O and for C libraries that release the lock.

> [!TRAP]
> "asyncio makes code faster." It makes **waiting** cheaper. One request that runs three queries in a row takes the same time with `async def`. You gain only when waits overlap, or when many requests wait at once.

> [!TRAP]
> "`async def` runs in the background." The body runs on the event loop's thread. A blocking call inside it, such as `time.sleep` or a synchronous database driver, stops every other task in the process.

> [!TRAP]
> "More workers means more speed." For CPU work, processes beyond the number of cores only add switching. For I/O, the limit is often downstream: 200 threads against a database that accepts 20 connections gives you 180 threads in a queue.

> [!WARNING]
> Small jobs in a process pool can be slower than a plain loop. Every argument and result is turned into bytes, sent, and rebuilt. If the job takes 50 microseconds, the transport costs more than the work.

## Interview questions

### Q1. What is the difference between concurrency and parallelism?

Concurrency means several jobs are in progress over the same period, possibly taking turns on one core. Parallelism means they run at the same instant on several cores.

A single-threaded asyncio server is concurrent but not parallel: it can hold a thousand open requests, but only one piece of Python runs at a time. A process pool on four cores is parallel.

The difference matters because they fix different problems. Concurrency helps when jobs wait. Parallelism helps when jobs compute. If I add parallelism to a program that mostly waits for the database, I pay for more memory and get very little back.

### Q2. How do you know whether work is I/O-bound or CPU-bound?

I measure it. I compare wall time with CPU time, for example `time.perf_counter()` against `time.process_time()`. If the two are close, the work is computing. If CPU time is much smaller, it is waiting.

In production I look at the same thing from outside. High latency with a CPU at 10% means waiting: I go to the traces and the slow queries. High latency with one core at 100% means computing: I take a profile.

Many endpoints are mixed. An endpoint that loads 5,000 rows and turns them into JSON waits for the database first and then burns CPU on serialisation. Those two halves need different fixes.

### Q3. If Python has a GIL, why use threads at all?

Because a thread releases the GIL whenever it waits for the network, a file or a lock. While it waits, other threads run. So ten threads making ten HTTP calls finish in about the time of the slowest call.

Threads also help when the heavy work is inside a C extension that releases the GIL, such as hashing, compression or many NumPy operations.

What threads don't do is speed up a pure Python loop. The threads take turns, so the total time is the same or slightly worse because of the switching.

### Q4. What does this print, and why is it a problem?

```python
import asyncio
import time


async def handle(name: str) -> None:
    print(name, "start")
    time.sleep(0.01)
    print(name, "end")


async def main() -> None:
    await asyncio.gather(handle("A"), handle("B"))


asyncio.run(main())
```

```text
A start
A end
B start
B end
```

`gather` runs both coroutines on the same thread. `time.sleep` blocks that thread and contains no `await`, so the loop never gets a chance to start B until A is finished. The code looks concurrent but runs in sequence.

With `await asyncio.sleep(0.01)` the order would be A start, B start, A end, B end. In a real service the hidden blocking call is usually a synchronous HTTP client or database driver, and every request in that process pays for it.

### Q5. What are the main differences between a thread and a process?

Threads live inside one process and share its memory. They are cheap to start and can pass objects by reference, but shared objects need locks, and in the default build only one thread runs Python code at a time.

Processes have separate memory and each has its own interpreter and its own GIL. They use several cores and a crash in one doesn't kill the others. The price is start-up time, memory for each copy, and serialisation: everything sent between them is pickled.

My short rule: threads when I need to share or to wait, processes when I need cores or isolation.

### Q6. Why does asyncio handle many connections better than threads?

The cost of waiting. A waiting task is a small Python object plus an entry in the operating system's list of watched sockets. A waiting thread has its own stack, is managed by the OS scheduler, and takes longer to create and to switch to.

At 50 connections nobody will notice. At 10,000 mostly idle connections, for example WebSockets or slow streaming responses, one asyncio process copes and 10,000 threads is a bad plan.

The trade-off is discipline. Every library on the path must be async, and one blocking call hurts every connection. With threads, one slow call blocks only its own thread.

### Q7. When would you choose threads over asyncio?

When the libraries are synchronous and good. If the code uses a vendor SDK with no async version, a thread pool lets the calls overlap without changing it.

Also when the scale is small and the team knows synchronous code better. A script that fetches 200 files is six lines with `ThreadPoolExecutor`. Making it async brings a new client library, `async` in every function above it, and a new class of bugs.

And inside an async application I still use threads for the odd blocking call, through `asyncio.to_thread`. It isn't one or the other for the whole codebase.

### Q8. What is wrong with this code?

```python
from concurrent.futures import ThreadPoolExecutor


def score(row: dict) -> float:
    return sum(value * 0.5 for value in row.values())


def score_all(rows: list[dict]) -> list[float]:
    with ThreadPoolExecutor(max_workers=32) as pool:
        return list(pool.map(score, rows))
```

It uses threads for pure Python CPU work, so the GIL makes them take turns. It is also worse than a plain loop: `pool.map` creates a future and a queue entry for each row, and each row needs only a few microseconds of work.

I would start with `[score(row) for row in rows]` and measure. If that is too slow, I would look at NumPy or at doing the calculation in the database. Only after that would I use a process pool, with a large `chunksize` so that each message carries thousands of rows.

### Q9. What are subinterpreters, and how do they compare with processes?

A subinterpreter is a second, isolated Python inside the same process. Since 3.12 each can have its own GIL, so several of them, each in its own thread, run Python code in parallel. Python 3.14 added them to the standard library: `concurrent.interpreters` and `InterpreterPoolExecutor`.

Compared with processes they avoid separate operating system processes and can pass some data more cheaply. Most objects are still copied with pickle, because mutable objects can't be shared.

The limits today are start-up cost that isn't optimised yet, and C extensions that don't support them. I would check every important dependency first. For most teams a process pool is still the safe default, and subinterpreters are something to benchmark.

### Q10. Does the free-threaded build change your decision?

It changes one row of the table: threads can then run pure Python in parallel, without copying data between processes. It has been officially supported since 3.14, but it is still a separate, optional build.

I would check three things before I used it. First, dependencies: importing a C extension that doesn't declare support switches the GIL back on. Second, single-thread speed: the documentation gives an average overhead of about 1% to 8%, depending on the platform. Third, our own code: races that rarely showed under the GIL become much more likely.

For an I/O-bound API the gain is small. For CPU-heavy work on large shared data, it is worth a trial.

### Q11. How many workers should each pool have?

For CPU work, about the number of cores the process may really use. `os.process_cpu_count()` is the starting point. In a container with a CPU limit, check the limit too, because Python may see all the cores of the host.

For I/O work, the number comes from the thing you wait for. If the database pool has 10 connections, 100 threads that all need one is pointless. If an external API allows 20 parallel calls, that is my number.

A useful formula is Little's law: work in progress = arrival rate × time per job. At 50 jobs per second and 0.2 seconds each, about 10 are in progress at any moment, so 10 workers is the minimum and 15 leaves some room.

### Q12. Why did four processes not give four times the speed?

Some of the work can't be split. Starting workers, pickling arguments, collecting results and any sequential step stay on one core. This is **Amdahl's law**: the part you can't parallelise limits the total.

If 90% of a job can be split over 8 cores, the best speed-up is 1 / (0.1 + 0.9 / 8), about 4.7 times, not 8. With infinite cores it would still be only 10 times.

So before I add workers I look at the sequential part: send file paths instead of file contents, make chunks larger, and return small results.

### Q13. Your async API has good average latency, but p99 jumps to seconds a few times an hour. How do you investigate?

My first guess is that something blocks the event loop, because that pattern hits every request in one process at the same moment. I would check whether the slow requests cluster in time and in one worker. If the health check is slow at the same moment, it isn't the database.

Then I look for the event that matches: a report endpoint, a large JSON response, a synchronous client. A sampling profiler shows the stack during a spike.

The fix depends on the cause. A blocking library call goes to a thread. Heavy computing goes to a process pool or, better, to a background worker, so that it can't compete with user requests. Then I add a metric and an alert for event loop delay.

> [!SENIOR]
> Name the blast radius. A blocked thread hurts one request, a blocked event loop hurts every request in that process, and a saturated machine hurts every process on it. Good architecture puts heavy work where the smallest number of users can feel it.

### Q14. The team wants to rewrite a synchronous service to async "for performance". What do you say?

I ask which problem we have. If the service has slow queries, async returns the same slow queries. If the CPU is the limit, async doesn't help at all.

Async makes sense when we have many concurrent waits: long external calls, streaming, WebSockets, or a thread pool that is always full while the CPU is idle. I would want to see that on a dashboard before planning a rewrite.

The cost is real: every library in the path, the tests, and the team's debugging habits all change. So I would try the cheap options first: indexes, more workers, a larger thread pool. If the case is still good, I would move the one service or endpoint that needs it and compare the numbers.

### Q15. Design the processing for 10,000 user images: download, resize, upload, record in Postgres.

I split it by kind of work. Download and upload wait, so they go to asyncio or threads with a limit, perhaps 20 at a time to respect the storage service. Resizing computes. Pillow releases the GIL in much of its C code, so I would measure threads first and use a process pool of one worker per core if that isn't enough.

I pass file paths or object keys between the steps, not image bytes. The queues between steps are bounded, so that fast downloads can't fill the memory while resizing falls behind.

For a one-off script that is enough. As a product feature I would use a job queue with one job per image, so that a crash loses one image, retries are possible and progress is visible. Each step must be safe to run twice.

> [!SENIOR]
> Say what happens on failure before you are asked. "What if it dies after image 6,000?" is the natural follow-up, and it usually decides between a pool inside a process and a durable queue.

## Problem solving

### Problem 1: Pick the model

For each workload, choose a model and give the reason in one sentence.

1. A chat gateway with 20,000 open WebSockets, a few messages per minute each.
2. A nightly job that calculates risk scores for 2 million rows in pure Python.
3. A FastAPI endpoint that must call a payment SDK with no async support.
4. Gzip compression of 500 log files.
5. An endpoint that needs three independent HTTP calls before it can answer.
6. Sending a welcome email after sign-up.

#### Solution

1. **asyncio.** Almost everything is waiting, and waiting tasks are cheap.
2. **Processes**, with large chunks. It is pure Python computing. First check whether the database or NumPy can do it.
3. **A thread.** Write the endpoint as a normal `def`, or call the SDK with `asyncio.to_thread`.
4. **Threads.** Reading files waits, and `zlib` releases the GIL while it compresses. Processes also work, but copy more.
5. **asyncio** with a `TaskGroup` (or `gather`). The time becomes that of the slowest call instead of the sum.
6. **A background job queue.** The user shouldn't wait, and the email must survive a restart. None of the four in-process models gives you that.

### Problem 2: Overlap the waits and keep a limit

Write `fetch_all(names, fetch, limit)` that calls a blocking `fetch` for each name with at most `limit` calls at once, and returns the results in the order of `names`. Show that the limit is respected.

#### Solution

A thread pool is already a limiter: it can't run more calls than it has threads. `map` keeps the input order whatever finishes first.

```python
import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor


def fetch_all[T](
    names: list[str], fetch: Callable[[str], T], limit: int
) -> list[T]:
    with ThreadPoolExecutor(max_workers=limit) as pool:
        return list(pool.map(fetch, names))


lock = threading.Lock()
active = 0
highest = 0


def fake_fetch(name: str) -> str:
    global active, highest
    with lock:
        active += 1
        highest = max(highest, active)
    time.sleep(0.02)
    with lock:
        active -= 1
    return name.upper()


print(fetch_all(["a", "b", "c", "d", "e", "f"], fake_fetch, limit=3))
print("at most 3:", highest <= 3)
```

```text
['A', 'B', 'C', 'D', 'E', 'F']
at most 3: True
```

The follow-up is usually "and with async code?" There the answer is a semaphore around the call, because creating a task has no limit of its own.

## Recap

- Ask first: is the work **waiting** or **computing**? Measure with wall time against CPU time.
- Concurrency overlaps waits. Parallelism uses several cores.
- Threads: good for blocking I/O and for C code that releases the GIL, not for Python loops.
- asyncio: one thread, very cheap waits, best for many connections. One blocking call stops everything.
- Processes: real parallelism with separate memory. You pay in start-up, memory and pickling.
- Subinterpreters (3.14) and the free-threaded build give parallelism inside one process. Check extension support first.
- Size CPU pools by cores and I/O pools by what the other side can take.
- Work that must not be lost belongs in a job queue, not in a pool inside the web process.
- The parts you can't split limit the speed-up (Amdahl's law).
