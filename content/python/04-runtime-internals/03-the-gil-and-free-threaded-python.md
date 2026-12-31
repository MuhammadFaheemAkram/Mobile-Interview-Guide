---
title: The GIL and Free-Threaded Python
summary: "What the global interpreter lock protects, why your threads still have races, and how the free-threaded build and subinterpreters change the answer you give in 2026."
level: senior
tags: [python, gil, threads, free-threading, concurrency]
checked: 2026-12-23
---

## Overview

A candidate says that a function which loads the tax rates once needs no lock, because the GIL lets only one Python thread run at a time. The interviewer shows what the server printed when its first four requests arrived together.

```python
def get_rates():
    global rates
    if rates is None:
        print("loading tax rates")
        rates = read_rates_file()
    return rates
```

```text
loading tax rates
loading tax rates
loading tax rates
loading tax rates
```

While the first thread waited for the file, it let go of the GIL. The other three then ran the `if`, and `rates` was still `None`. The GIL keeps the interpreter safe. A check followed by an assignment is yours to protect.

The **GIL** (global interpreter lock) is one lock inside a CPython process. A thread must hold it to run Python bytecode, so **only one runs Python code at any moment**. Threads that wait for the network, a disk or a timer release it. That is why threads work well for I/O and badly for calculations.

The correct answer to this common senior question has changed:

- Since Python 3.14 there is an officially supported **free-threaded build** with no GIL. It is optional. The Python you get by default still has the GIL.
- Since 3.14 the standard library also has **subinterpreters**, each with its own GIL.

An interviewer wants to hear the mechanism, the consequences for your service, and an honest view of the new options.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** Swift and Kotlin threads run in parallel on several cores. Default Python threads do not. A Dart isolate has its own heap and its own thread, and the closest Python match is a process or a subinterpreter, not a thread. Python threads share all memory, as in Swift, but no compiler checks for data races.

## How it works under the hood

### What the GIL protects

It protects **the interpreter**, not your program.

Every object has a reference count (covered in the Memory, Reference Counting and Garbage Collection topic). Two threads that change the same count at the same moment could lose an update, and then an object is freed while still in use. That is a crash. One global lock makes every such change safe, and it makes C extensions simpler to write.

The price is that Python code can't use several cores within one process.

### When a thread releases it

```mermaid
sequenceDiagram
  participant A as Thread A
  participant G as GIL
  participant B as Thread B
  A->>G: acquire
  A->>A: run bytecode
  A->>G: release, wait for socket
  B->>G: acquire
  B->>B: run bytecode
  Note over A: data arrives
  A->>G: request, after 5 ms ask B to yield
  B->>G: release at next check
  A->>G: acquire and continue
```

There are two ways.

**1. It is about to wait, or to do long work in C.** Blocking calls release the lock: sockets, files, `time.sleep`, waiting for a `Lock`, most database drivers. Some C code releases it during heavy work too, such as `hashlib` on large data, `zlib`, and many NumPy operations.

**2. Another thread asks for it.** A waiting thread waits for the **switch interval**, 5 milliseconds by default. Then it sets a flag. The running thread sees the flag at its next check and gives up the lock.

```python
import sys

print(sys.getswitchinterval())  # -> 0.005
```

The checks happen at certain points only: at the start of a function, at the end of each loop pass, and after some calls. One long call into C that does **not** release the lock can't be interrupted. A regular expression on a huge string or `json.loads` on a big payload blocks every other thread until it ends.

### What this means in numbers

Each job counts down from 20 million. Measured on one machine with four cores:

```text
one job                       0.41 s
four jobs in four threads     1.6  s
four jobs in four processes   0.6 to 0.8 s
```

Four threads took four times as long as one job. They only took turns. Four processes ran in parallel, each with its own GIL.

Now four threads that each wait 0.2 seconds:

```python
import threading
import time


def wait_for_network():
    time.sleep(0.2)


start = time.perf_counter()
threads = [threading.Thread(target=wait_for_network) for _ in range(4)]
for t in threads:
    t.start()
for t in threads:
    t.join()
elapsed = time.perf_counter() - start
print(elapsed < 0.4)  # -> True
```

Four waits took about 0.2 seconds in total, not 0.8.

### One busy thread slows the others

A thread that comes back from I/O needs the GIL again. If another thread is calculating, it may wait for the switch interval each time. I timed a `time.sleep(0.001)` in one thread while others were busy, on one machine:

```text
other threads        median     worst
none                  1.1 ms    2.5 ms
one busy thread       6.1 ms    9.6 ms
four busy threads      13 ms    221 ms
```

This is how one CPU-heavy endpoint hurts the latency of every other endpoint in the same worker process.

### The GIL does not prevent races

The GIL can move to another thread **between** bytecode instructions. One line of Python is often several instructions:

```python
import dis

counter = 0


def add_one():
    global counter
    counter += 1


names = [step.opname for step in dis.get_instructions(add_one)]
print(names[1:5])
# -> ['LOAD_GLOBAL', 'LOAD_CONST', 'BINARY_OP', 'STORE_GLOBAL']
```

Read, add, write. A switch between the read and the write loses an update.

> [!NOTE]
> On recent versions, a test that runs only `counter += 1` in several threads often gives the right total, because the interpreter doesn't check for a switch in the middle of that line. That is luck from an implementation detail. It is not a guarantee, and it disappears in the free-threaded build.

### The free-threaded build

PEP 703 described how to remove the GIL. The build appeared as an experiment in 3.13 and became officially **supported, but optional**, in 3.14 (PEP 779). No decision has been made about making it the default.

Removing one big lock needed several changes:

| Problem | Solution |
| --- | --- |
| Reference counts change in parallel | **Biased counting**: a fast path for the owning thread, a slower one for others |
| Hot shared objects | Immortal objects and deferred counting |
| Two threads change one list | A small lock inside each list, dict and set |
| Allocator is not thread-safe | `mimalloc` replaces pymalloc |

You install it as a separate interpreter, often named `python3.14t`:

```bash
uv python install 3.14t
uv run --python 3.14t python -VV
```

You can ask the running process which kind it is. This is the default build:

```python
import sys
import sysconfig

print("built without GIL:", sysconfig.get_config_var("Py_GIL_DISABLED") == 1)
print("GIL active now:", sys._is_gil_enabled())
```

```text
built without GIL: False
GIL active now: True
```

The second check matters. If you import a C extension that is not marked as safe, the free-threaded interpreter **turns the GIL back on** and prints a warning.

### What the free-threaded build costs

- **Single-thread speed.** The current documentation gives an average cost from about 1% on macOS Arm to 8% on x86-64 Linux.
- **Memory.** Objects have bigger headers, and some objects are freed later.
- **Extensions.** C and Rust packages need special wheels (`cp314t`, for example). Python 3.15 adds a stable ABI for them (PEP 803), so that one wheel can serve several versions.
- **Your own code.** Races that were rare can become frequent.

Built-in types keep similar guarantees: two threads can append to one list without corrupting it. Sharing one **iterator** or generator between threads is not safe.

### Subinterpreters: one GIL each

A **subinterpreter** is a second, isolated Python inside the same process. It has its own modules, its own globals and, since 3.12 (PEP 684), its own GIL. Python 3.14 added the `concurrent.interpreters` module (PEP 734).

- Nothing is shared by default. Most arguments are copied with pickle. Small immutable values such as `str` and `int` are passed cheaply, and a `memoryview` can share a buffer.
- It uses less memory than a process, more than a thread.
- Extension modules must support it, and many do not yet.

Think of it as the isolation of a process at a price closer to a thread. It is the Python idea nearest to a Dart isolate.

### The options side by side

| Option | Cores | Shared memory | Main cost |
| --- | --- | --- | --- |
| Threads, default build | One | Yes | No CPU speed-up |
| Processes | Many | No, copied | Memory, pickling |
| Subinterpreters | Many | No, copied | Young ecosystem |
| Threads, free-threaded | Many | Yes | Races, extensions |

asyncio is not in this table, because it runs in **one** thread. It gives cheap waiting, not more cores. Choosing between all of these is covered in Choosing a Concurrency Model.

## Code examples

### A race that the GIL allows

Two threads withdraw 80 from an account that has 100. The `sleep` stands for any I/O between the check and the change.

```python
import threading
import time


class Account:
    def __init__(self, balance):
        self.balance = balance

    def withdraw(self, amount):
        if self.balance >= amount:
            time.sleep(0.05)  # for example: call a payment provider
            self.balance -= amount


def run_two(account):
    threads = [
        threading.Thread(target=account.withdraw, args=(80,)) for _ in range(2)
    ]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return account.balance


print(run_two(Account(100)))  # -> -60
```

Both threads passed the check before either one changed the balance. This is a **check-then-act** race. The GIL can't know that your two lines belong together.

### The fix inside one process

```python
class SafeAccount(Account):
    def __init__(self, balance):
        super().__init__(balance)
        self._lock = threading.Lock()

    def withdraw(self, amount):
        with self._lock:
            super().withdraw(amount)


print(run_two(SafeAccount(100)))  # -> 20
```

This holds a lock during I/O, so withdrawals queue up. In a real service it is also not enough: with four worker processes there are four separate locks. Money belongs in the database, with a transaction and a row lock.

### CPU work in subinterpreters

This needs Python 3.14 or later. The interface is the same as the thread and process pools.

```python
from concurrent.futures import InterpreterPoolExecutor


def count_primes(limit):
    found = 0
    for n in range(2, limit):
        if all(n % d for d in range(2, int(n**0.5) + 1)):
            found += 1
    return found


if __name__ == "__main__":
    with InterpreterPoolExecutor(max_workers=4) as pool:
        print(list(pool.map(count_primes, [50_000] * 4)))
        # -> [5133, 5133, 5133, 5133]
```

Each worker is a thread with its own interpreter and its own GIL, so the four calls can run on four cores.

### Code that is ready for both builds

Use shared data that is safe by design. A `queue.Queue` has its own lock, and each result has one owner.

```python
import queue
import threading


def worker(jobs, results):
    while (number := jobs.get()) is not None:
        results.put((number, number * number))


jobs, results = queue.Queue(), queue.Queue()
threads = [
    threading.Thread(target=worker, args=(jobs, results)) for _ in range(3)
]
for t in threads:
    t.start()
for number in range(5):
    jobs.put(number)
for _ in threads:
    jobs.put(None)  # one stop signal per worker
for t in threads:
    t.join()

print(sorted(results.get() for _ in range(5)))
# -> [(0, 0), (1, 1), (2, 4), (3, 9), (4, 16)]
```

There is no shared counter and no shared iterator, so nothing here depends on the GIL.

## Pitfalls and interview traps

> [!TRAP]
> "The GIL makes my code thread-safe." It makes single bytecode steps and the interpreter safe. Any sequence of read, decide and write still needs a lock or a database transaction.

> [!TRAP]
> "Python threads are useless." They are very good for I/O, because waiting releases the lock. They also help when the work happens in C code that releases it.

> [!TRAP]
> "Python 3.14 removed the GIL." It made a **separate** build officially supported. The default interpreter, including in 3.15, still has the GIL.

> [!TRAP]
> "asyncio avoids the GIL." It uses one thread, so the GIL hardly matters, but it doesn't add CPU power. A calculation in a coroutine blocks every other coroutine in that process.

> [!WARNING]
> Installing the free-threaded build is not enough. One old extension can switch the GIL back on for the whole process. Check `sys._is_gil_enabled()` at start-up and log it.

## Interview questions

### Q1. What is the GIL?

It is a lock in CPython that a thread must hold to run Python bytecode. In the default build only one thread per process runs Python code at a time, even on a machine with many cores.

It exists mainly because memory management uses reference counts, and one lock makes all those counts safe and cheap. The consequence is simple. Threads help when the program waits, because waiting releases the lock. They don't speed up pure Python calculations. It belongs to CPython and its default build, not to the language itself.

### Q2. When is the GIL released?

In two situations. First, voluntarily: before a blocking operation such as socket or file I/O, `time.sleep` or waiting for a lock, and during some long C work, such as hashing large data or many NumPy operations.

Second, on request: if another thread has waited for the switch interval, 5 ms by default, the running thread gives it up at its next check point. Those points are between instructions, for example at each loop pass. A single long C call that keeps the lock can't be interrupted, so a very large `json.loads` can freeze the other threads.

### Q3. If only one thread runs at a time, why do I need locks?

Because the switch can happen in the middle of my operation. `x += 1` is a read, an add and a write. `if key not in d: d[key] = make()` is a check and then an action. Another thread can run between those parts.

The GIL guarantees that a dict isn't corrupted. It doesn't guarantee that my rule, such as "the balance never goes below zero", stays true. For that I need a lock, a queue that gives data one owner, or a database transaction when several processes are involved.

### Q4. What does this print, and why?

```python
import threading
import time

stock = {"book": 1}
sold = []


def buy(customer):
    if stock["book"] > 0:
        time.sleep(0.05)
        stock["book"] -= 1
        sold.append(customer)


threads = [threading.Thread(target=buy, args=(name,)) for name in ("Ana", "Bo")]
for t in threads:
    t.start()
for t in threads:
    t.join()
print(stock["book"], len(sold))  # -> -1 2
```

It prints `-1 2`. We sold one book twice.

The first thread checks the stock and then sleeps, which releases the GIL. The second thread checks too and still sees 1. Both continue. The check and the change must happen under one lock. In a real shop I would do it in the database: update the row only where the stock is above zero, then check how many rows changed.

### Q5. Threads or processes for CPU-bound work?

In the default build, processes. Each process has its own interpreter and its own GIL, so four workers can use four cores.

The costs are start-up time, memory for each process, and pickling of arguments and results. So the jobs should be large and the data small. Sending a 200 MB list to a worker to save 100 ms is a loss.

There are two exceptions. If the heavy work is inside NumPy or another library that releases the GIL, threads are enough and avoid copying. And on the free-threaded build, threads do run in parallel.

### Q6. What is wrong with this endpoint?

```python
from concurrent.futures import ThreadPoolExecutor

pool = ThreadPoolExecutor(max_workers=16)


def score(row):
    return sum(ord(c) * i for i, c in enumerate(row))


def score_all(rows):
    return list(pool.map(score, rows))
```

`score` is pure Python calculation, so the 16 threads take turns on one core. It is no faster than a simple loop, and probably slower because of the switching. It also hurts others: the busy threads compete with every request thread in the same process, so all endpoints get slower.

I would first improve `score`. If it is still heavy, I would send the batch to a process pool, or better, to a background worker outside the web process.

### Q7. How does the GIL affect a FastAPI service?

Usually very little, because most of the time is spent waiting for the database and other services. We scale with several worker processes, each with its own GIL.

It becomes visible when a request does heavy work in Python: building a big response, image work, a large JSON body. Then one core is full while the others are idle, and unrelated requests in that worker wait. I would see high CPU on one process and a growing p99. The fix is to move that work to a separate worker, and to keep web processes for I/O.

### Q8. What is the free-threaded build, and what is its status?

It is a separate CPython build without the GIL, described in PEP 703. It was experimental in 3.13 and has been officially supported since 3.14, but it is optional. The default build still has the GIL in 3.15, and no date is set for a change.

With it, threads run Python code in parallel on several cores. The costs are some single-thread speed, about 1 to 8% depending on the platform, more memory, and the need for compatible C extensions. An incompatible extension turns the GIL on again. So I treat it as a real option that must be tested, not as a free upgrade.

### Q9. How can CPython be correct without the GIL?

The main problem is reference counting. The free-threaded build uses biased counting. Most objects are used by the thread that created them, so that thread has a fast count without atomic operations. Other threads use a second, slower count. Very common objects such as `None` are immortal and are not counted at all.

Built-in containers get a small internal lock each, so parallel appends don't corrupt a list. The memory allocator was replaced with a thread-safe one. Earlier attempts to remove the GIL failed because they made single-threaded code far slower. This design keeps that cost low.

### Q10. What are subinterpreters, and when would you use them?

They are several isolated Python interpreters inside one process. Each has its own modules, globals and GIL, so they can run in parallel. Python 3.14 brought them into the standard library, with `InterpreterPoolExecutor` as the simple entry point.

I would consider them for CPU-heavy tasks that need isolation but less overhead than processes, for example many small independent calculations. Data is mostly copied, as between processes. Today the main limit is extensions: many packages with C code don't support them yet. So I would check every import of the worker first, and keep a process pool as the fallback, because the interface is the same.

### Q11. Would you move a production service to free-threaded Python this year?

I would decide by workload. A normal I/O-bound API gains little, because it already scales with processes. I would leave it on the default build.

It becomes interesting when CPU work needs **shared memory**: a large model or index that is copied into eight processes today, or a pipeline where pickling dominates. Then I would check three things. Do all our extensions publish free-threaded wheels? Does the test suite pass under parallel stress? Is the gain visible with our own load test?

I would start with one internal worker, log whether the GIL is really off, and keep the default image ready for rollback.

> [!SENIOR]
> Name the hidden cost: the code has to be **audited**. Lazy singletons, module-level caches and "it always worked" counters were protected by luck. The migration work is reviewing shared mutable state, not changing the interpreter.

### Q12. How do you make an existing codebase safe for parallel threads?

I start with a list of shared mutable state: module-level variables, class attributes, singletons, caches and clients. For each one I choose the cheapest safe option:

- make it immutable, or build it once at start-up
- give each thread or request its own copy
- pass data through a queue, so it has one owner
- protect it with a lock, with the lock stored beside the data

Then I add stress tests with a barrier, so that threads start at the same moment, and run them on the free-threaded build in CI. That build shows hidden races much faster, so it is useful as a **test tool** even if production stays on the default build. A passing test doesn't prove there is no race, so the review matters more.

### Q13. p99 latency rises every hour for a minute, with low database load. One CPU core is at 100%. What do you suspect?

The pattern suggests a CPU-bound job inside the web process, such as an hourly export or cache rebuild in a background thread. Threads share the GIL, so while that job runs, each request thread must wait for its turn, often several milliseconds at each step.

I would confirm it with a sampling profiler such as `py-spy` during the spike. It shows which thread holds the GIL. As a quick step I would move the job to a separate process or stop it at peak time. The lasting fix is a background worker with its own CPU limit. I would also add a rule for the team: no scheduled work inside web workers.

### Q14. Can the GIL be a problem even when the heavy work is in a C library?

Yes, if the library doesn't release it. Releasing is a decision in the extension's code. NumPy does it for many operations, and a database driver does it while waiting. A small image library may not.

I test it directly: run the call in one thread and in four threads. If four take about the same time as one, the lock is released. If they take four times as long, it is not. If it isn't released, I use processes, or look for another library. If we own the extension, we release the lock around the part that touches no Python objects.

## Problem solving

### Problem 1: Build the value once

`get_config` loads a slow configuration the first time it is called. Under parallel requests it loads several times. Fix it without taking a lock on every call.

```python
import threading
import time

loads = []
_config = None


def load():
    loads.append(1)
    time.sleep(0.02)
    return {"region": "eu"}


def get_config():
    global _config
    if _config is None:
        _config = load()
    return _config


def call_in_threads(func, count=8):
    threads = [threading.Thread(target=func) for _ in range(count)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()


call_in_threads(get_config)
print(len(loads) > 1)  # -> True
```

#### Solution

Check, take the lock, then check **again**.

```python
_config = None
_config_lock = threading.Lock()
loads.clear()


def get_config_once():
    global _config
    if _config is None:
        with _config_lock:
            if _config is None:
                _config = load()
    return _config


call_in_threads(get_config_once)
print(len(loads))  # -> 1
```

- Threads that waited for the lock find the value already set, because of the second check.
- After start-up, calls don't touch the lock.
- `_config` is assigned only when the value is complete, so no thread sees half of it.

A simpler answer is often better: load it once at application start-up, before any request arrives. Mention that `functools.cache` doesn't solve this. Its docs allow the function to run more than once if a second thread calls it before the first result is stored.

### Problem 2: Is this library releasing the GIL?

Write a function that tells you whether a call can run in parallel in threads.

#### Solution

Compare one call with several calls at the same time.

```python
import threading
import time


def slowdown(func, threads=3):
    def timed(count):
        group = [threading.Thread(target=func) for _ in range(count)]
        start = time.perf_counter()
        for t in group:
            t.start()
        for t in group:
            t.join()
        return time.perf_counter() - start

    return timed(threads) / timed(1)


def pure_python():
    n = 1_000_000
    while n:
        n -= 1


print("sleep releases it:", slowdown(lambda: time.sleep(0.05)) < 1.8)
print("a Python loop does not:", slowdown(pure_python) > 1.8)
```

```text
sleep releases it: True
a Python loop does not: True
```

A result near 1 means the calls ran in parallel. A result near the number of threads means they took turns. Run it on a machine with free cores, use a call that takes at least tens of milliseconds, and repeat it, because timing is noisy.

## Recap

- The GIL lets one thread at a time run Python bytecode in a process. It protects the interpreter, not your logic.
- Blocking I/O and some C code release it. Otherwise a waiting thread asks for it after 5 ms.
- Threads suit I/O. In the default build, CPU work needs processes, subinterpreters or a native library.
- One CPU-heavy thread raises latency for every other thread in that process.
- Check-then-act races exist with the GIL. Use locks inside a process, and the database across processes.
- The free-threaded build is supported since 3.14 and optional. The default build in 3.15 still has the GIL.
- It costs some single-thread speed and memory, and one unprepared extension turns the GIL back on.
- Subinterpreters have one GIL each and copy most data, similar to Dart isolates.
- The real migration work is reviewing shared mutable state.
