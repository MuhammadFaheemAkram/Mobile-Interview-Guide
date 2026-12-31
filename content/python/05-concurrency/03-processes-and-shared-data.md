---
title: Processes and Shared Data
summary: "Using several CPU cores from Python: how child processes start, what it costs to send data to them, and how to run them safely in a server."
level: advanced
tags: [python, multiprocessing, processes, pickle, shared-memory]
checked: 2026-12-23
---

## Overview

A **process** is a running program with its own memory. When Python needs several CPU cores for Python code, the classic answer is to start several Python processes and split the work between them. Each one has its own interpreter and its own GIL, so they really run in parallel.

The standard module is `multiprocessing`. Its API looks like `threading`, and that similarity is a trap: **processes share nothing by default**. A list you change in a child process doesn't change in the parent.

Interviewers ask about processes to see if you understand three costs:

- Starting a process, which depends on the **start method**.
- Moving data, because every argument and result is turned into bytes and back.
- Operating them in a server: memory, database connections, crashes and shutdown.

The start method question is also a good test of current knowledge, because the default on Linux changed in Python 3.14.

## How it works under the hood

### Three ways to start a child

| Method | What happens | Trade-off |
| --- | --- | --- |
| `fork` | The OS clones the current process | Fast, unsafe with threads |
| `spawn` | A new, empty Python starts | Clean, slow to start |
| `forkserver` | A small helper process is cloned | Clean and fast after the first |

Defaults today:

| Platform | Default |
| --- | --- |
| Windows, macOS | `spawn` |
| Linux, Python 3.13 and older | `fork` |
| Linux, Python 3.14 and newer | `forkserver` |

### Why the default moved away from fork

`fork` copies the whole process but only **one thread**, the one that called it. Imagine another thread was holding a lock at that moment, perhaps inside the logging module. In the child, the lock is still locked, but the thread that would release it doesn't exist. The child waits for ever.

Such hangs are rare and random, which is the worst kind. Since 3.12 Python shows a `DeprecationWarning` when it forks a process that has several threads. In 3.14 the default changed to `forkserver`: a small, single-threaded helper process is started once, and children are cloned from that helper.

```mermaid
flowchart LR
  A["Your process with threads"] -->|asks for a child| B["Fork server, one thread"]
  B -->|fork| C["Worker 1"]
  B -->|fork| D["Worker 2"]
```

### What the change means for your code

With `fork`, a child inherits everything the parent had in memory. With `spawn` and `forkserver`, the child **imports your main module again** and receives only what you send. So:

- The code that starts processes must be under `if __name__ == "__main__":`.
- The function and its arguments must be **picklable** (see below).
- Global variables you changed at run time have their original values in the child.

### Pickle: the price of every message

**Pickle** is Python's format for turning objects into bytes. `multiprocessing` pickles each argument, sends the bytes through a pipe, and unpickles them in the child. The result travels back the same way.

```mermaid
sequenceDiagram
  participant P as Parent
  participant C as Child
  P->>P: pickle arguments
  P->>C: bytes through a pipe
  C->>C: unpickle, compute, pickle
  C->>P: bytes through a pipe
  P->>P: unpickle result
```

Functions are pickled **by name**, not by content. The child imports the module and looks the name up. That is why lambdas and functions defined inside other functions don't work, and why a function at the top level of a module does.

Locks, open files, sockets and database sessions can't be pickled in the usual way. They belong to one process.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** think of `Isolate.spawn` in Dart. Separate memory, a top-level entry function, and messages that are copied. The difference is weight: a Dart isolate is a light unit inside one process, while a Python process is a full copy of the interpreter with its own imports.

### Memory in a forked child

A forked child doesn't copy memory at once. Both processes use the same pages until one of them writes to a page. This is **copy-on-write**.

In Python it works less well than in C. Reading an object changes its reference count, and that is a write. So pages that you only "read" are slowly copied anyway. Preloading data and forking saves some memory, but measure it before you promise a number.

## Code examples

### A process pool

A `Pool` keeps a number of workers alive and gives them work. Creating a process for each job would waste the start-up time.

```python
from multiprocessing import get_context


def slow_square(n: int) -> int:
    return n * n


if __name__ == "__main__":
    ctx = get_context("forkserver")
    with ctx.Pool(processes=2) as pool:
        print(pool.map(slow_square, range(5)))  # -> [0, 1, 4, 9, 16]
```

`get_context` chooses the start method for this piece of code only. That is better than `set_start_method`, which changes it for the whole program and can be called only once.

In new code, `ProcessPoolExecutor` is usually the nicer interface. It has its own topic, executors and futures.

### Seeing the start method difference

```python
from multiprocessing import get_context

settings = {"mode": "default"}


def child(method: str) -> None:
    print(method, "child sees:", settings["mode"])


if __name__ == "__main__":
    settings["mode"] = "changed at run time"
    for method in ("fork", "spawn"):
        process = get_context(method).Process(target=child, args=(method,))
        process.start()
        process.join()
```

```text
fork child sees: changed at run time
spawn child sees: default
```

Code that worked "by accident" with `fork` breaks after an upgrade to 3.14. The fix is to pass what the child needs as an argument, or through a pool `initializer`.

### Nothing is shared by default

```python
from multiprocessing import get_context

results: list[int] = []


def add(n: int) -> None:
    results.append(n)


if __name__ == "__main__":
    ctx = get_context("forkserver")
    process = ctx.Process(target=add, args=(1,))
    process.start()
    process.join()
    print(results, process.exitcode)  # -> [] 0
```

The child appended to **its own** list and exited successfully. No error tells you that the result is gone. Return values from a pool, or send them through a queue.

### Queues between processes, and the join trap

`ctx.Queue()` looks like `queue.Queue` but sends pickled objects through a pipe. A process that has put items in a queue doesn't exit until they have been read, so **read first, then join**.

```python
from multiprocessing import get_context


def produce(out) -> None:
    for n in range(3):
        out.put("x" * 100_000 + str(n))
    out.put(None)  # tells the reader that this is the end


if __name__ == "__main__":
    ctx = get_context("forkserver")
    out = ctx.Queue()
    process = ctx.Process(target=produce, args=(out,))
    process.start()
    while (item := out.get()) is not None:
        print(item[-1], len(item))
    process.join()  # after the queue is empty
```

```text
0 100001
1 100001
2 100001
```

If `join()` came before the loop, both sides could wait for ever: the child for space in the pipe, the parent for the child to end. `Pipe()` is the smaller tool for exactly two ends.

### Chunks decide the speed

`map` can send items one by one or in groups. I timed 20,000 very small jobs with a pool of 4 and different chunk sizes. One run on one machine (the first number varied a lot between runs):

```text
plain loop, no pool       0.001 s
pool.map, chunksize=1     1.11 s
pool.map, chunksize=50    0.01 s
pool.map, chunksize=1000  0.004 s
```

The plain loop won, because the work was too small to be worth sending. When a job is worth it, larger chunks mean fewer messages. `Pool.map` picks a chunk size for you. `ProcessPoolExecutor.map` uses 1 unless you pass one.

### Shared memory for large data

`shared_memory` gives several processes the same block of bytes, without pickling it. You send only the block's name.

```python
from multiprocessing import get_context
from multiprocessing.shared_memory import SharedMemory


def double_all(name: str, length: int) -> None:
    block = SharedMemory(name=name)
    try:
        for i in range(length):
            block.buf[i] *= 2
    finally:
        block.close()  # this process is done with it


if __name__ == "__main__":
    block = SharedMemory(create=True, size=4)
    try:
        block.buf[:4] = bytes([1, 2, 3, 4])
        ctx = get_context("forkserver")
        process = ctx.Process(target=double_all, args=(block.name, 4))
        process.start()
        process.join()
        print(list(block.buf[:4]))  # -> [2, 4, 6, 8]
    finally:
        block.close()
        block.unlink()  # delete the block, exactly once
```

The gain is large for big data. Sending 200 MB of bytes to a worker took about 0.4 seconds on one machine, and opening the same data as shared memory took less than a millisecond.

The price: you get raw bytes, not objects. It fits NumPy arrays, images and audio (`np.ndarray(shape, dtype, buffer=block.buf)`), not a list of dictionaries. Nothing protects the block either, so two writers need a lock or separate regions.

### A shared counter needs its lock

```python
from multiprocessing import get_context


def count(total, times: int) -> None:
    for _ in range(times):
        with total.get_lock():
            total.value += 1


if __name__ == "__main__":
    ctx = get_context("forkserver")
    total = ctx.Value("i", 0)  # a C integer in shared memory
    workers = [ctx.Process(target=count, args=(total, 500)) for _ in range(3)]
    for w in workers:
        w.start()
    for w in workers:
        w.join()
    print(total.value)  # -> 1500
```

`total.value += 1` is a read and a write, so it needs the lock, exactly as with threads. A better design has no counter at all: each worker returns its own number and the parent adds them.

### A pool inside a web service

Create the pool **once**, at start-up, and close it at shutdown. The endpoint waits for the worker without blocking the event loop.

```python
import asyncio
from concurrent.futures import ProcessPoolExecutor
from contextlib import asynccontextmanager
from multiprocessing import get_context

from fastapi import FastAPI
from fastapi.testclient import TestClient


def simulate(steps: int) -> int:
    return sum(n * n for n in range(steps))


@asynccontextmanager
async def lifespan(app: FastAPI):
    ctx = get_context("forkserver")
    with ProcessPoolExecutor(max_workers=2, mp_context=ctx) as pool:
        app.state.pool = pool
        yield


app = FastAPI(lifespan=lifespan)


@app.get("/simulations/{steps}")
async def run_simulation(steps: int) -> dict[str, int]:
    loop = asyncio.get_running_loop()
    result = await loop.run_in_executor(app.state.pool, simulate, steps)
    return {"result": result}


if __name__ == "__main__":
    with TestClient(app) as client:
        print(client.get("/simulations/1000").json())  # -> {'result': 332833500}
```

Do the arithmetic before you deploy this. Four Uvicorn workers with a pool of 4 each means 20 Python processes. If they compute on a 4-core machine, they fight for the same cores as your API. For anything longer than a second or two, a separate background worker is the better home.

### Subinterpreters: isolation inside one process

Python 3.14 added `concurrent.interpreters`. Each interpreter has its own modules, its own globals and its own GIL, but they all live in one process. This example needs 3.14 or newer:

```python
from concurrent import interpreters


def greet(name: str) -> str:
    return f"hello {name}"


interp = interpreters.create()
print(interp.call(greet, "world"))  # -> hello world
interp.close()
```

`greet` ran in the other interpreter, but `call` uses the current thread and waits. For parallel work you combine interpreters with threads, or use `InterpreterPoolExecutor`, which does it for you.

| | Processes | Subinterpreters |
| --- | --- | --- |
| Parallel Python code | Yes | Yes |
| A crash in C code | Kills one worker | Kills everything |
| Data | Pickled, sent by pipe | Mostly pickled, same process |
| C extensions | All work | Must support it |

## Pitfalls and interview traps

> [!TRAP]
> Missing `if __name__ == "__main__":`. With `spawn` or `forkserver` the child imports the main file, reaches the line that starts processes, and fails with `RuntimeError: An attempt has been made to start a new process before the current process has finished its bootstrapping phase`.

> [!TRAP]
> "Processes are always faster for CPU work." Not when the job is small or the data is large. If you spend 100 ms sending data for 20 ms of computing, one process is faster.

> [!TRAP]
> Database connections must not cross a fork. If parent and child write to the same socket, their messages mix and you get strange protocol errors. Create the engine in the child, or call `engine.dispose(close=False)` there first.

> [!WARNING]
> Never unpickle data from someone you don't trust. A pickle can run any code when it is loaded. It is a format for talking to your own processes, not for uploads, cookies or messages from other systems.

> [!TRAP]
> Containers have small limits. Docker gives a container 64 MB of shared memory (`/dev/shm`) unless you raise it with `--shm-size`. The fork server also needs a writable temporary directory, so a read-only container can fail when it starts workers.

## Interview questions

### Q1. When would you use multiprocessing in Python?

When the work is computing in Python code and one core isn't enough. In the default build, threads take turns because of the GIL. Separate processes each have their own GIL, so four of them can use four cores.

The second reason is isolation. If a library leaks memory or crashes, I would rather lose a worker than the whole service. And a process can be killed, which a thread can't.

I don't use it for I/O. For waiting on many network calls, threads or asyncio do the same with far less memory and no pickling.

### Q2. What is the difference between fork, spawn and forkserver?

`fork` clones the current process, memory included. It's fast, but only the calling thread survives in the child, so a lock held by another thread stays locked for ever.

`spawn` starts a fresh Python that imports what it needs. It's clean and works everywhere, but each start costs tens of milliseconds or more, depending on the imports.

`forkserver` starts one small helper process and forks every child from it. The helper has a single thread, so the fork is safe, and it's nearly as fast as `fork`. It has been the default on Linux since 3.14. macOS and Windows use `spawn`.

### Q3. What does this print?

```python
from multiprocessing import get_context

counter = 10


def bump() -> None:
    global counter
    counter += 1
    print("child", counter)


if __name__ == "__main__":
    process = get_context("fork").Process(target=bump)
    process.start()
    process.join()
    print("parent", counter)
```

```text
child 11
parent 10
```

The child starts with a copy of the parent's memory, so it sees 10 and makes it 11. That change happens only in the copy. The parent still has 10.

With threads both lines would show 11, because threads share the variable. This is the difference I want to show first when somebody replaces `Thread` with `Process` and expects the same behaviour.

### Q4. Why does multiprocessing need `if __name__ == "__main__"`?

With `spawn` and `forkserver`, the child is a new interpreter. To find your function, it imports your main module. If the code that starts processes is at the top level, the child would run it too and try to start its own children. Python detects this and raises a `RuntimeError`.

The guard works because in the child the module has a different name, `__mp_main__`, so the block is skipped.

With `fork` the code worked without the guard, so older Linux projects often don't have it. It's one of the first things I check before an upgrade to 3.14.

### Q5. What can and can't be sent to another process?

Anything pickle can handle: numbers, strings, lists, dictionaries, dataclasses, and most ordinary objects whose class is at the top level of a module.

What fails: lambdas, functions inside functions, locks, open files, sockets, generators, and database sessions. Those describe something that lives in one process.

The habit I follow is to send **identifiers**, not resources. I send a user id and let the worker open its own session. I send a file path and let the worker open the file. The messages stay small and the errors disappear.

### Q6. How do processes share data?

Four ways, from simplest to most work:

- **Arguments and return values** of a pool. This should be the default.
- A **queue or pipe** for a stream of messages.
- **Shared memory** for large numeric data or images, when copying is the bottleneck.
- A **manager**, which keeps objects such as a dictionary in a separate process and gives you proxies. It's convenient, but each access is a round trip between processes.

And for data that must survive or be seen by other machines, none of these. That belongs in Postgres or Redis. If I find myself building complicated shared state between processes, I take it as a sign that I need one of those.

### Q7. What is wrong with this code?

```python
from multiprocessing import Pool


def total(orders: list[dict]) -> float:
    return sum(order["amount"] for order in orders)


def report(orders: list[dict]) -> float:
    with Pool() as pool:
        parts = [orders[i::8] for i in range(8)]
        return sum(pool.map(total, parts))
```

The transport costs more than the work. All orders are pickled, sent and unpickled only to do one addition for each. A plain `sum` in the parent is faster.

It also creates a new pool on each call. In a web service that means new processes for each request, and with several concurrent requests the machine has far more processes than cores.

The right fix is probably not Python at all: `select(func.sum(Order.amount))` lets Postgres do it without sending any row. If the calculation were really heavy, I would send date ranges, let each worker load its own part, and keep one pool alive.

### Q8. How do you handle a worker process that crashes?

First I need to notice. With a bare `Process` I check `exitcode` after `join`: 0 is success, a positive number is an error exit, and a negative one is the signal that killed it. `-9` often means that the kernel killed it because memory ran out.

With `ProcessPoolExecutor`, a dead worker raises `BrokenProcessPool` for every pending job, and the pool can't be used again. With `multiprocessing.Pool` the job that was running can simply never return, so I prefer the executor.

Then I decide per job: is it safe to repeat? I would create a new pool and retry a limited number of times, because the same input may kill the next worker as well. A job that always crashes should be set aside and reported.

### Q9. How does memory behave with many worker processes?

Each process has its own interpreter, its own imported modules and its own data. If the app needs 150 MB after its imports, eight workers need about 1.2 GB.

With `fork`, pages are shared until someone writes to them. Python's reference counts write to objects even when you only read them, so the sharing fades over time. Calling `gc.freeze()` before the fork helps a little, because it keeps the garbage collector from touching the existing objects.

To control memory I use fewer workers with more concurrency in each, keep heavy imports out of processes that don't need them, and put large read-only arrays in shared memory. For leaks I recycle workers with `max_tasks_per_child`, and I treat that as a bandage, not a cure.

### Q10. How do you use a process pool from an async web application?

I create one pool in the lifespan handler, use `loop.run_in_executor(pool, func, arg)` in the endpoint, and close the pool at shutdown. The event loop stays free while the worker computes.

I set the start method explicitly, `forkserver` or `spawn`, because a running server has threads and forking it isn't safe.

Then I protect it. The number of waiting jobs needs a limit, with a 503 when it is full, or slow requests will pile up without end. And cancelling the request doesn't stop the worker: it finishes a result that nobody reads. If jobs take more than a few seconds, I return 202 with a job id and use a real queue.

### Q11. Why must database connections not be shared across a fork?

A connection is a socket with a conversation on it. After a fork, parent and child hold the same socket. If both send a query, the bytes mix and each may read the other's answer. The symptoms are random: protocol errors, results from the wrong query, broken SSL sessions.

The rule is one engine per process, created **after** the fork. In SQLAlchemy, if the engine was made before, I call `engine.dispose(close=False)` in the child. That drops the inherited pool without closing the parent's connections.

This appears in practice with Gunicorn's preload option and with Celery's prefork workers. And I remember the sum: processes multiplied by pool size must stay under what Postgres accepts.

### Q12. When would you choose subinterpreters over processes?

When I want several cores but the overhead of processes hurts: many small jobs, or a memory limit that a dozen full processes would break. Starting and talking to an interpreter in the same process can be cheaper.

I would check three things. First, do all C extensions support multiple interpreters? Many still don't. Second, do I need crash isolation? A segmentation fault kills all interpreters at once. Third, is it measurably better for our job? Start-up isn't optimised yet and most data is still pickled.

So in 2026 I present them as a promising option to benchmark, not as my default.

### Q13. You upgrade a Linux service from Python 3.12 to 3.14 and the workers fail. What do you suspect?

The start method. The default changed from `fork` to `forkserver`, so children no longer inherit the parent's memory.

The typical signs match the cause. A `RuntimeError` about bootstrapping means a missing main guard. A pickling error means a lambda or a local function that was never pickled before. Globals that are suddenly empty mean that configuration or a model was loaded at run time and inherited by accident.

For a quick, low-risk fix I would pass `get_context("fork")` explicitly to keep the old behaviour, and only if the process has no threads. Then I would do it properly: guard the entry point, pass data as arguments, and load shared resources in a pool initialiser. I'd test this **before** the upgrade by setting `forkserver` on the old version.

> [!SENIOR]
> The last sentence is the senior part: the new behaviour can be switched on in the old version, so the risky change and the version upgrade become two separate, small deployments.

### Q14. A nightly job over 50 million rows takes 9 hours on one core. How do you make it fast?

First I check that it must be computed in Python at all. Many such jobs are aggregations that Postgres can do, or per-row arithmetic that NumPy does many times faster on a single core.

If it's truly Python work, I split by key ranges, not by rows: each task is "ids from a to b". Every worker reads its own range with its own connection, computes, and writes its result. The parent sends only two numbers, so pickling costs nothing.

Each range is saved together with a progress record in one transaction, so a crash repeats one range and not the night. I run about one worker per core and watch the database, because eight parallel readers can move the bottleneck there. If one machine isn't enough, the same ranges become jobs in a queue, and the design stays the same.

### Q15. How would you decide between a process pool in the API and a separate worker service?

I ask who waits and what may be lost.

If the user waits, the job is under about a second, and losing it on a restart is acceptable, a small pool inside the API is simple: no broker, no extra deployment.

If the job is longer, must survive a deploy, needs retries, or competes for CPU with normal requests, it belongs in a separate worker. Then I can scale it alone, give it other limits, and deploy the API without killing half-finished work.

The price is a queue, monitoring, idempotent jobs, and a way to tell the client when it's done. For one small endpoint that can be too much on day one. If the function doesn't know where it runs, moving it later is easy.

> [!SENIOR]
> Give the numbers that would change your mind, for example "if p95 of this job passes 2 seconds or CPU on the API nodes stays above 60%, we move it". A decision with a trigger is easier to agree on than an opinion.

## Problem solving

### Problem 1: Parallel word count without waste

Count words in a set of large text files using several cores. Keep the data sent between processes small.

#### Solution

Send paths, not contents. Each worker reads one file and returns a small `Counter`. The parent merges them. This is the "map, then reduce" shape.

```python
import tempfile
from collections import Counter
from multiprocessing import get_context
from pathlib import Path


def count_file(path: Path) -> Counter[str]:
    counts: Counter[str] = Counter()
    with path.open(encoding="utf-8") as lines:
        for line in lines:
            counts.update(line.lower().split())
    return counts


def count_all(paths: list[Path], workers: int) -> Counter[str]:
    total: Counter[str] = Counter()
    with get_context("forkserver").Pool(workers) as pool:
        for part in pool.imap_unordered(count_file, paths):
            total += part
    return total


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        for n in range(3):
            Path(folder, f"{n}.txt").write_text("Red blue red\n", "utf-8")
        result = count_all(sorted(Path(folder).glob("*.txt")), workers=2)
    print(result.most_common())  # -> [('red', 6), ('blue', 3)]
```

`imap_unordered` gives each result as soon as it is ready, so the parent merges while others still count. The order changes from run to run, but adding counters doesn't depend on the order.

Follow-up: one 50 GB file. Then split it by byte offsets, and let each worker move forward to the next line break before it starts.

### Problem 2: Run a function with a hard time limit

Write `run_with_timeout(func, arg, seconds)` that returns the result, or stops the work for real if it takes too long.

#### Solution

A thread can't be stopped, so this needs a process.

```python
import time
from multiprocessing import get_context


def _child(conn, func, arg) -> None:
    conn.send(func(arg))


def run_with_timeout(func, arg, seconds: float):
    ctx = get_context("forkserver")
    receiver, sender = ctx.Pipe(duplex=False)
    process = ctx.Process(target=_child, args=(sender, func, arg))
    process.start()
    sender.close()  # our copy; now a dead child gives EOFError
    try:
        if not receiver.poll(seconds):
            process.kill()
            raise TimeoutError(f"stopped after {seconds} s")
        return receiver.recv()
    finally:
        process.join()
        receiver.close()


def double(n: int) -> int:
    return n * 2


if __name__ == "__main__":
    print(run_with_timeout(double, 21, seconds=5))
    try:
        run_with_timeout(time.sleep, 60, seconds=0.2)
    except TimeoutError as error:
        print(error)
```

```text
42
stopped after 0.2 s
```

Points to mention:

- If the function raises, the child ends without sending and the parent gets `EOFError`. A complete version catches the exception in the child and sends it back.
- `kill` gives no chance to clean up, so the function must not leave half-written files. `terminate` asks more politely first.
- The time limit includes starting the process, so very short limits make no sense.

## Recap

- Processes give parallel Python code, crash isolation, and the ability to kill work. They share nothing by default.
- `fork` clones everything and is unsafe with threads. `spawn` starts clean. `forkserver` is the Linux default since 3.14.
- Always write the `__main__` guard and send only picklable data: ids and paths, not sessions and files.
- Pickling is the hidden cost. Use large chunks, small results, and shared memory for big numeric data.
- Read a multiprocessing queue until it is empty **before** you join the producer.
- Create database engines after the fork, one per process.
- In a server: one pool for the whole lifetime, a limit on waiting jobs, and a separate worker for long jobs.
- Subinterpreters are lighter, but a crash takes everything down and extensions must support them.
- Never unpickle data you don't trust.
