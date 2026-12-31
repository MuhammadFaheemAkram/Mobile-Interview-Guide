---
title: Threads, Locks and Synchronisation
summary: "How threads share memory in Python, why `+=` can lose updates even with a GIL, and which tool fixes which kind of race."
level: advanced
tags: [python, threads, locks, race-conditions, queue]
checked: 2026-12-23
---

## Overview

A **thread** is a separate line of execution inside your process. All threads of a process see the same objects. That is what makes them useful, because sharing needs no copying, and what makes them dangerous, because two threads can change the same object at the same time.

A **race condition** is a bug whose result depends on the timing of the threads. It can pass a thousand test runs and fail once in production.

You will meet threads in Python backends even if you never create one. FastAPI runs normal `def` endpoints in a thread pool, Gunicorn has a threaded worker, and many libraries keep a background thread for metrics or logs.

Interviewers use this topic to check three things: do you know that **the GIL does not protect your data**, can you find a race by reading code, and do you choose the simplest tool that fixes it?

## How it works under the hood

### What a Python thread is

`threading.Thread` creates a real operating system thread. The OS decides when it runs. On top of that, the default build of CPython has the GIL, so only the thread that holds it can run Python bytecode.

The interpreter asks the running thread to give up the GIL after a short interval, 5 milliseconds by default, if another thread is waiting for it. The thread also gives it up when it starts to wait for I/O or a lock.

The important result: **a switch can happen in the middle of your line of code.** The GIL protects the interpreter's own data, not yours.

### Why `counter += 1` is not one step

One line of Python is several steps for the interpreter:

```python
import dis

counter = 0


def increment() -> None:
    global counter
    counter += 1


names = [step.opname for step in dis.get_instructions(increment)]
useful = [name for name in names if name.startswith(("LOAD", "BINARY", "STORE"))]
print(useful)
# -> ['LOAD_GLOBAL', 'LOAD_CONST', 'BINARY_OP', 'STORE_GLOBAL']
```

(This is Python 3.13. In newer versions some names differ, such as `LOAD_SMALL_INT`, but the steps are the same.)

Read, add, write. If two threads both read 5 before either of them writes, both write 6. One update is lost.

```mermaid
sequenceDiagram
  participant A as Thread A
  participant M as counter
  participant B as Thread B
  A->>M: read 5
  B->>M: read 5
  A->>M: write 6
  B->>M: write 6
```

This pattern is called **read, modify, write**. The second common pattern is **check, then act**: `if key not in cache: cache[key] = build()`. Two threads can both pass the check.

### What is atomic and what is not

An operation is **atomic** when no other thread can see it half done.

| Operation | Safe without a lock? |
| --- | --- |
| `items.append(x)`, `items.pop()` | Yes, one step on a built-in |
| `d[key] = value`, `d.get(key)` | Yes, for simple keys such as `str` or `int` |
| `x = y` | Yes, it only binds a name |
| `x += 1`, `d[key] += 1` | No: read, then write |
| `if k not in d: d[k] = v` | No: check, then act |
| Two changes that belong together | No, never |

"Simple keys" matters because a dictionary calls your own `__hash__` and `__eq__`, and that is Python code where a switch can happen.

> [!NOTE]
> On recent CPython versions a tight loop of plain `counter += 1` often shows no lost updates, because the interpreter switches threads only at certain points, such as loop jumps and function calls. Change it to `counter += step()` and updates disappear. Nobody promises this behaviour, and the free-threaded build doesn't have it. Use a lock.

### The toolbox

| Tool | Question it answers |
| --- | --- |
| `Lock` | How do I let one thread in at a time? |
| `RLock` | What if the same thread needs the lock twice? |
| `Semaphore(n)` | How do I let at most n threads in? |
| `Event` | How do I tell everybody "it happened"? |
| `Condition` | How do I sleep until shared state changes? |
| `Barrier(n)` | How do n threads wait for each other? |
| `queue.Queue` | How do I hand over work without shared state? |
| `threading.local` | How does each thread get its own copy? |

If you remember one row, remember `queue.Queue`. Handing objects over through a queue removes most reasons to share them.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** a Python `Lock` is like `NSLock` or Swift's `Mutex`, and an `RLock` is like `NSRecursiveLock` or Kotlin's `synchronized`, which the same thread may enter again. There is no actor type and no compiler check: nothing like `Sendable` warns you about shared mutable state. Dart isolates share no mutable memory, so this whole topic is new if Dart is your main language.

## Code examples

### Starting threads and getting results back

`start()` begins the thread and `join()` waits for it to finish. A thread has no return value, so it must put its result somewhere.

```python
import threading

results: dict[str, int] = {}


def measure(name: str) -> None:
    results[name] = len(name)


threads = [threading.Thread(target=measure, args=(n,)) for n in ("ana", "omar")]
for thread in threads:
    thread.start()
for thread in threads:
    thread.join()

print(sorted(results.items()))  # -> [('ana', 3), ('omar', 4)]
```

Each thread writes its own key, so no lock is needed here. In real code you would normally use `ThreadPoolExecutor`, which gives you results and errors (see the topic on executors and futures).

### An exception in a thread does not reach you

```python
import threading


def fail() -> None:
    raise ValueError("bad input")


caught: list[str] = []
threading.excepthook = lambda args: caught.append(repr(args.exc_value))

thread = threading.Thread(target=fail)
thread.start()
thread.join()  # does not raise

print("main continues")  # -> main continues
print(caught)  # -> ["ValueError('bad input')"]
```

By default the traceback goes to stderr and the program continues. A background thread that dies this way is a classic silent failure: metrics stop, a queue fills up, and nobody notices for hours.

### The race, made visible every time

Races are hard to show because they are rare. This example forces the bad timing with a `Barrier`: neither thread may write until both have read.

```python
import threading

balance = 100
both_have_read = threading.Barrier(2)


def withdraw_unsafe(amount: int) -> None:
    global balance
    seen = balance
    both_have_read.wait()  # both threads now hold the same old value
    balance = seen - amount


threads = [threading.Thread(target=withdraw_unsafe, args=(30,)) for _ in range(2)]
for t in threads:
    t.start()
for t in threads:
    t.join()
print(balance)  # -> 70
```

Two withdrawals of 30 from 100 should leave 40. One of them was lost.

### The fix: hold a lock over the whole operation

```python
balance = 100
balance_lock = threading.Lock()


def withdraw(amount: int) -> bool:
    global balance
    with balance_lock:
        if balance < amount:
            return False
        balance -= amount
        return True


threads = [threading.Thread(target=withdraw, args=(30,)) for _ in range(4)]
for t in threads:
    t.start()
for t in threads:
    t.join()
print(balance)  # -> 10
```

Three details matter:

- The check and the change are under the **same** lock. A lock around the write alone fixes nothing.
- `with` releases the lock even if the body raises.
- **Every** access must use the lock. One function that forgets it brings the race back.

### Waiting for work: `queue.Queue`

A queue has its own lock inside. Producers `put`, workers `get`, and `maxsize` makes a fast producer wait. That waiting is called **backpressure**.

```python
import queue
import threading

jobs: queue.Queue[int] = queue.Queue(maxsize=10)
done: queue.Queue[int] = queue.Queue()


def worker() -> None:
    while True:
        try:
            number = jobs.get()
        except queue.ShutDown:
            return
        done.put(number * number)


workers = [threading.Thread(target=worker) for _ in range(3)]
for w in workers:
    w.start()
for n in range(5):
    jobs.put(n)
jobs.shutdown()  # no new items; workers finish what is left
for w in workers:
    w.join()

print(sorted(done.get() for _ in range(5)))  # -> [0, 1, 4, 9, 16]
```

`Queue.shutdown()` and `queue.ShutDown` arrived in Python 3.13. Before that, the usual way was to put one special "stop" value (often `None`) in the queue for each worker.

### Stopping a thread politely: `Event`

Python has no safe way to kill a thread from outside. You ask, and the thread checks.

```python
import threading

stop = threading.Event()
started = threading.Event()
log: list[str] = []


def poll() -> None:
    started.set()
    while not stop.wait(timeout=0.01):  # sleeps, but wakes at once on stop
        pass
    log.append("cleaned up")


thread = threading.Thread(target=poll)
thread.start()
started.wait()
stop.set()
thread.join()
print(log)  # -> ['cleaned up']
```

`stop.wait(timeout=...)` is better than `time.sleep(...)`, because a long sleep would delay the shutdown.

### Waiting for a state: `Condition`

A `Condition` is a lock plus a waiting room. `wait_for` releases the lock while the thread sleeps and takes it again before it returns. Here a small pool lends out connections:

```python
import threading


class TinyPool:
    def __init__(self, items: list[str]) -> None:
        self._free = items
        self._changed = threading.Condition()

    def take(self, timeout: float) -> str:
        with self._changed:
            if not self._changed.wait_for(lambda: self._free, timeout):
                raise TimeoutError("no free connection")
            return self._free.pop()

    def give_back(self, item: str) -> None:
        with self._changed:
            self._free.append(item)
            self._changed.notify()  # wake one waiting thread


pool = TinyPool(["conn-1"])
conn = pool.take(timeout=1)
threading.Timer(0.02, pool.give_back, [conn]).start()
print(pool.take(timeout=1))  # -> conn-1
```

`wait_for` checks the condition again after each wake-up. With plain `wait()` you must write that `while` loop yourself, because another thread may have taken the item first.

### Limiting access: `Semaphore`

A semaphore is a lock with a number: up to n threads may be inside.

```python
import threading
import time

slots = threading.BoundedSemaphore(2)
guard = threading.Lock()
inside = highest = 0


def call_partner_api() -> None:
    global inside, highest
    with slots:
        with guard:
            inside += 1
            highest = max(highest, inside)
        time.sleep(0.01)
        with guard:
            inside -= 1


threads = [threading.Thread(target=call_partner_api) for _ in range(6)]
for t in threads:
    t.start()
for t in threads:
    t.join()
print("never more than 2:", highest <= 2)  # -> never more than 2: True
```

`BoundedSemaphore` raises an error if you release more often than you acquired. That turns a hidden bug into a visible one, so prefer it.

### One value per thread: `threading.local`

```python
import threading

current = threading.local()
seen: dict[str, str] = {}


def handle(user: str) -> None:
    current.user = user  # visible only in this thread
    seen[user] = current.user


for name in ("ana", "omar"):
    t = threading.Thread(target=handle, args=(name,))
    t.start()
    t.join()

print(seen)  # -> {'ana': 'ana', 'omar': 'omar'}
print(hasattr(current, "user"))  # -> False
```

Older frameworks keep the current request this way. In async code it breaks, because many requests share one thread. There you use `contextvars`, covered with the asyncio queues and locks.

## Pitfalls and interview traps

> [!TRAP]
> "The GIL makes my code thread-safe." It makes single operations on built-in types safe. It does nothing for a read followed by a write, or for two objects that must change together.

> [!TRAP]
> Locks inside one process don't protect data outside it. With four Uvicorn workers there are four copies of your `Lock`. For a seat, a balance or a coupon in Postgres you need a row lock, a unique constraint or an atomic `UPDATE`.

> [!TRAP]
> `Lock` is not re-entrant. If a method holds the lock and calls another method that takes the same lock, the thread waits for itself for ever. Use an `RLock`, or better, split out a private method that expects the lock to be held.

> [!TRAP]
> Daemon threads (`daemon=True`) are stopped abruptly when the program exits. `finally` blocks may not run and buffered data can be lost. Use them only for work you can lose.

> [!WARNING]
> Never hold a lock during slow I/O. If a thread holds a lock while it calls another service, every other thread waits for that service too. Read what you need, release, make the call, then lock again to store the result.

## Interview questions

### Q1. What is a race condition? Give a Python example.

It's a bug where the result depends on which thread runs first. The classic one is `counter += 1`. That is a read, an addition and a write. If two threads read the same value, both write the same result and one update is lost.

The second common form is check-then-act, for example "if the user isn't in the cache, create it". Two threads both see a missing user and both create one.

The fix is to make the whole operation indivisible, normally with a lock around the read and the write together. Or I avoid the shared state: each thread returns its own number and the main thread adds them up.

### Q2. If Python has the GIL, why do we need locks?

The GIL guarantees that one thread at a time runs bytecode. It doesn't guarantee that a thread finishes your statement, your function or your business rule before another thread gets its turn.

So a single `list.append` is safe, but `balance -= amount` is not, and neither is "check stock, then reduce stock". The GIL protects the interpreter's reference counts and internal structures. My invariants are my job.

It is also worth writing correct locks now, because in the free-threaded build threads really run at the same time and such races appear far more often.

### Q3. What does this print?

```python
import threading


def work() -> None:
    print("worker")


t = threading.Thread(target=work)
print("before")
t.start()
t.join()
print("after")
try:
    t.start()
except RuntimeError as error:
    print(error)
```

```text
before
worker
after
threads can only be started once
```

Creating a thread doesn't start it. `join()` blocks the main thread until the worker has finished, so "after" always comes last of the three.

A thread object can run only once. To repeat work, create a new thread, or keep one alive that reads jobs from a queue. Without the `join`, the order of "worker" and "after" would not be guaranteed.

### Q4. What is the difference between `Lock` and `RLock`?

A `Lock` can be taken once. If the thread that holds it tries again, it blocks for ever. An `RLock`, a re-entrant lock, remembers its owner and a count, so the same thread can take it several times and must release it the same number of times.

Another difference is ownership. Any thread may release a `Lock`, but only the owner may release an `RLock`.

I use `Lock` by default. Needing an `RLock` often means public methods call each other while holding the lock. I prefer to have small private methods, such as `_add_unlocked`, that assume the caller has the lock.

### Q5. What is a deadlock and how do you prevent it?

A deadlock is when threads wait for each other in a circle. Thread A holds lock 1 and wants lock 2, thread B holds lock 2 and wants lock 1. Both wait for ever, with no error and no CPU use.

The main prevention is a **fixed order**: everyone takes locks in the same order, for example sorted by account id. Other rules help too: hold one lock at a time, keep the locked section short, don't call unknown code while holding a lock, and use `acquire(timeout=...)` where failing is better than hanging.

Databases have the same problem with row locks. The difference is that Postgres detects the circle and cancels one transaction. Python doesn't.

### Q6. How do you stop a running thread?

You can't kill it safely from outside, and Python offers no public way to do it. A thread killed at a random point could leave a lock held or data half written.

So stopping is a request. I pass a `threading.Event`, the thread checks it in its loop, and it waits with `event.wait(timeout)` instead of `time.sleep`, so that it reacts at once. For queue workers I use `queue.shutdown()`.

If the thread is stuck in a blocking call, the event doesn't help. That is why every network call in a thread needs a timeout. If I must be able to kill work at any moment, I put it in a process.

### Q7. What are daemon threads, and when would you use one?

The program doesn't wait for daemon threads. When only daemon threads are left, Python exits and they are cut off in the middle of whatever they were doing.

They suit work that has no value after exit, such as a heartbeat or a cache refresher. I don't use them to write files, send events or finish database work, because the last items can be lost without any error.

A safer pattern is a normal thread with a stop event and a `join(timeout=...)` during shutdown. In a FastAPI app I would start and stop it in the lifespan handler.

### Q8. Why is `queue.Queue` often better than a list with a lock?

It solves more than locking. Workers can wait for an item without a busy loop, the producer can wait when the queue is full, and shutdown is built in.

It also changes the design. An object is given to one thread at a time, so it has one owner and there is nothing to lock. This is the same idea as "share by communicating" in Go or messages between Dart isolates.

I almost always set `maxsize`. An unbounded queue hides an overload: everything looks fine while memory grows, and then the process is killed with thousands of jobs inside.

### Q9. What is wrong with this cache?

```python
import threading

_cache: dict[int, dict] = {}
_lock = threading.Lock()


def get_user(user_id: int) -> dict:
    if user_id not in _cache:
        user = load_from_db(user_id)
        with _lock:
            _cache[user_id] = user
    return _cache[user_id]
```

The lock is in the wrong place. A single dictionary write was already safe. The race is between the check and the write: ten threads can all miss and all run the query. If another thread deletes entries, the last line can even raise `KeyError`.

Holding the lock over the whole function fixes the duplicates, but then one slow query blocks every user. The better answer is one lock per key, so that only threads that want the same user wait.

I would also ask whether duplicates matter. If the query is cheap, loading twice is harmless, and the simple version without a lock is easier to maintain. Finally, the cache has no size limit and no expiry, which is a bigger problem in production.

### Q10. When would you use a `Condition` instead of an `Event`?

An `Event` is a flag: something happened, everyone may go. It fits "start" and "stop" signals.

A `Condition` is for waiting until shared state has a certain shape, such as "there is a free connection". It combines the lock for that state with a way to sleep and be woken. The check and the change happen under the same lock, so nothing can slip in between.

In practice I rarely write one, because `Queue` is built on conditions and covers most cases. But I should know the rule: re-check the condition in a loop after waking, or use `wait_for`, which does that for me.

### Q11. Which operations are thread-safe in Python, and can you rely on it?

Single operations on built-in types behave as one step: `append`, `pop`, setting or reading a dictionary key with a simple key type. The free-threaded build keeps similar behaviour with small internal locks on lists, dictionaries and sets.

What isn't safe is anything made of two steps: `+=`, check-then-act, or iterating while another thread changes the collection.

I use these guarantees only for the simplest cases, such as several threads appending to one list. The official advice for the free-threaded build is also to prefer explicit locks. A lock tells the next reader that sharing is intended. A comment like "safe because of the GIL" tells them to be afraid.

### Q12. Can several threads use the same SQLAlchemy session or the same generator?

No to both. A SQLAlchemy `Session` holds one transaction and a map of loaded objects, and it isn't designed for concurrent use. Each thread, in practice each request, gets its own session. The **engine** is safe to share, because its connection pool does the locking.

A generator raises `ValueError: generator already executing` when a second thread calls `next` while the first is still inside. You can wrap it in a lock or feed a queue from one thread. Python 3.15 adds helpers for this, such as `threading.serialize_iterator`.

The general habit is to read the documentation of every shared client. Connection pools are usually safe to share, single connections and sessions usually are not.

### Q13. A service hangs every few days: no CPU use, no errors, and requests time out. How do you find the cause?

No CPU and no errors suggests that threads are waiting: a deadlock, an exhausted pool, or a network call without a timeout.

I need the stacks of all threads **before** anyone restarts the process. `py-spy dump` can take them from outside. If it was prepared, `faulthandler` can print them on a signal. If two threads each wait inside `acquire` while they hold the other's lock, it's a deadlock. If all of them wait in the same network read, it's a missing timeout.

The quick fix is a restart plus timeouts. The real fix is a consistent lock order or fewer locks. Then I add what was missing: a gauge for busy threads, and an alert when the pool stays full.

> [!SENIOR]
> Offer the operational part without being asked: keep one hung instance out of the load balancer for investigation and restart the others. You restore the service and keep the evidence.

### Q14. Two users booked the last seat, although the code uses a `threading.Lock`. Why?

Because the lock lives in one process. In production we run several workers on several machines, each with its own lock. Two requests in different processes never meet.

The protection must live where the data lives. In Postgres I would do one of these: an atomic update such as "set status to booked where status is free" and check that one row changed, a `SELECT ... FOR UPDATE` on the seat, or a unique constraint on seat and event. In SQLAlchemy that is `with_for_update()` or an `update()` with the condition in its `where`.

I like the unique constraint as the last line of defence, because it still works when somebody adds a new code path and forgets the lock.

### Q15. How do you test and review code for thread safety?

Tests alone can't prove it, so I start with design: as little shared mutable state as possible, and one class that owns each piece together with its lock.

In review I look for module-level dictionaries, singletons, lazy initialisation, and attributes changed without a lock. For every lock I ask which data it protects, and I want that written next to it.

For tests, I force the bad order instead of hoping for it. A `Barrier` or an `Event` can hold both threads at the critical point, so the test fails every time without the fix. A stress test with many threads and a tiny `sys.setswitchinterval` is a useful extra, but a pass proves little. In 2026 I would also run the suite on the free-threaded build.

> [!SENIOR]
> The strongest answer to most thread-safety questions is to remove the sharing: immutable values, one owner per object, queues between threads, and the database for anything that must be right across processes.

## Problem solving

### Problem 1: Fix the transfer deadlock

This code works in tests and hangs in production. Explain why, then fix it.

```python
class Account:
    def __init__(self, account_id: int, balance: int) -> None:
        self.id = account_id
        self.balance = balance
        self.lock = threading.Lock()


def transfer(source: Account, target: Account, amount: int) -> None:
    with source.lock:
        with target.lock:
            source.balance -= amount
            target.balance += amount
```

#### Solution

A transfer from A to B takes lock A, then B. A transfer from B to A at the same moment takes B, then A. Each holds what the other needs.

The fix is a global order. Always lock the account with the smaller id first, whatever the direction of the money.

```python
import threading


class Account:
    def __init__(self, account_id: int, balance: int) -> None:
        self.id = account_id
        self.balance = balance
        self.lock = threading.Lock()


def transfer(source: Account, target: Account, amount: int) -> None:
    if source is target:
        return  # the same Lock twice would block for ever
    first, second = sorted((source, target), key=lambda a: a.id)
    with first.lock, second.lock:
        source.balance -= amount
        target.balance += amount


a, b = Account(1, 1000), Account(2, 1000)


def many(source: Account, target: Account) -> None:
    for _ in range(500):
        transfer(source, target, 1)


threads = [threading.Thread(target=many, args=pair) for pair in ((a, b), (b, a))]
for t in threads:
    t.start()
for t in threads:
    t.join()
print(a.balance, b.balance)  # -> 1000 1000
```

Then say what an interviewer is waiting for: real money lives in a database, so the real version is one transaction that locks both rows in id order.

### Problem 2: A background writer that loses nothing

Write a class that accepts log events from many threads and writes them in batches from one thread. `close()` must write everything that is left.

#### Solution

One thread owns the output, so the output needs no lock. The queue is bounded, so memory can't grow without limit.

```python
import queue
import threading
from collections.abc import Callable


class BatchWriter:
    def __init__(self, write: Callable[[list[str]], None], size: int) -> None:
        self._write, self._size = write, size
        self._events: queue.Queue[str] = queue.Queue(maxsize=1000)
        self._thread = threading.Thread(target=self._run, name="batch-writer")
        self._thread.start()

    def add(self, event: str) -> None:
        self._events.put(event)

    def close(self) -> None:
        self._events.shutdown()  # refuse new events, drain the rest
        self._thread.join()

    def _run(self) -> None:
        batch: list[str] = []
        while True:
            try:
                batch.append(self._events.get())
            except queue.ShutDown:
                break
            if len(batch) == self._size:
                self._write(batch)
                batch = []
        if batch:
            self._write(batch)


writer = BatchWriter(print, size=2)
for name in ("login", "search", "logout"):
    writer.add(name)
writer.close()
```

```text
['login', 'search']
['logout']
```

Good follow-ups to raise yourself:

- A quiet period leaves a small batch waiting. Use `get(timeout=...)` and write on `queue.Empty` too.
- If `write` raises, the thread dies and `add` blocks once the queue is full. Catch the error, log it and decide whether to retry or drop.
- If the process is killed, up to 1,000 events are lost. If that isn't acceptable, the events belong in a durable queue.

## Recap

- Threads share all memory. The GIL protects the interpreter, not your data.
- `+=` and check-then-act are the two races to look for. Lock the whole operation, not only the write.
- `with lock:` always, and never hold a lock during slow I/O.
- `Lock` blocks its own owner on a second acquire. `RLock` doesn't.
- Prevent deadlocks with one fixed lock order, short locked sections and timeouts.
- `queue.Queue` with a `maxsize` is the best default for giving work to threads.
- Threads can't be killed. Ask them to stop with an `Event` or `Queue.shutdown()`.
- An exception in a plain thread doesn't reach the caller of `join()`.
- A lock works inside one process only. Shared data in Postgres needs protection in Postgres.
