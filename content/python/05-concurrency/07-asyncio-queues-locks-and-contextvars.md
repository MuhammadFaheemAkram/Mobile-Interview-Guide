---
title: asyncio Queues, Locks and Context Variables
summary: "How asyncio tasks work together safely: bounded queues and backpressure, semaphores, locks for races across await, and context variables for request ids."
level: advanced
tags: [python, asyncio, queue, backpressure, locks, contextvars]
checked: 2026-12-23
---

## Overview

Tasks rarely work alone. They pass work to each other, they share limited things such as connections, and they change the same data. asyncio gives you a small set of tools for that:

- A **queue** passes work from one task to another.
- A **semaphore** limits how many tasks do something at the same time.
- A **lock** lets only one task at a time into a piece of code.
- An **event** tells waiting tasks that something has happened.
- A **context variable** carries a value, such as a request id, through a task without passing it to every function.

"But asyncio has one thread. Why do I need a lock?" That is the favourite interview question here. Many people answer "you don't", and that is wrong. The answer is about what happens at `await`.

The second favourite is **backpressure**: what does your system do when work arrives faster than you can handle it?

## How it works under the hood

### Races with only one thread

With threads, another thread can interrupt you almost anywhere. With asyncio, other code can run only while you are **paused at an `await`**. So this rule is safe to use:

> Code between two awaits can't be interrupted by another task on the same loop.

`counter += 1` alone is safe. The danger is a decision that crosses an `await`: you **read** a value, you **wait**, then you **write** based on the old value.

```python
import asyncio

stock = 1

async def buy(user):
    global stock
    if stock > 0:                  # read
        await asyncio.sleep(0)     # wait, for example for the payment
        stock -= 1                 # write, based on an old answer
        print(user, "bought it")

async def main():
    async with asyncio.TaskGroup() as group:
        group.create_task(buy("Amina"))
        group.create_task(buy("Omar"))
    print("stock:", stock)

asyncio.run(main())
```

```text
Amina bought it
Omar bought it
stock: -1
```

Both tasks checked the stock before either of them changed it. One item was sold twice, on one thread.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** this is the same problem as **actor reentrancy** in Swift. An actor also runs one thing at a time, and also lets other calls in while it is suspended at an `await`. In both worlds you must check your assumptions again after waiting.

### Three ways to fix it

1. **Don't wait in the middle.** Check and change in one step, then await. Here: `stock -= 1` first, then take the payment, and give the item back if it fails. No lock needed.
2. **Use an `asyncio.Lock`** when the steps can't be reordered.
3. **Let the database decide** when the data lives there. With several server processes, this is the only one of the three that works.

### What each tool does

| Tool | What it does | Typical use |
| --- | --- | --- |
| `Lock` | One task at a time | Refresh a token once |
| `Semaphore(n)` | At most `n` tasks at a time | Limit calls to another service |
| `Event` | Waiters continue after `set()` | "Configuration is loaded" |
| `Condition` | Wait until a shared state fits | Rare. A queue is usually simpler |
| `Queue` | Pass items, wait when full or empty | Producers and consumers |

They share the same inside. Each one keeps a list of waiting futures. When a lock is released, the first future gets its result, and the loop continues that task. No thread is blocked, only the task waits. Waiters are served in order, first come, first served.

Three limits to know:

- They are **not thread-safe**. They work for tasks on one loop.
- They live in **one process**. Four uvicorn workers have four separate locks.
- `asyncio.Lock` is **not reentrant**. If you hold it and ask for it again, you wait for yourself forever.

### Queues and backpressure

A queue sits between a **producer**, which puts items in, and a **consumer**, which takes them out.

```mermaid
flowchart LR
  P["Producer"] -->|put waits when full| Q["Queue, maxsize 100"]
  Q -->|get waits when empty| A["Worker 1"]
  Q --> B["Worker 2"]
```

What if the producer is faster? With `asyncio.Queue()` and no size, items collect in memory until the process is killed. The queue also hides the problem: everything looks fine, while each item waits longer and longer.

With `asyncio.Queue(maxsize=100)`, `await queue.put(item)` **waits** when the queue is full. The slow side automatically slows the fast side. That is **backpressure**.

Watch it work with a queue of two:

```python
import asyncio

async def producer(queue):
    for n in range(1, 5):
        await queue.put(n)
        print(f"put {n}, waiting in queue: {queue.qsize()}")
    queue.shutdown()                    # no more items will come

async def consumer(queue):
    try:
        while True:
            n = await queue.get()
            print(f"    got {n}")
            await asyncio.sleep(0.01)   # slow work
    except asyncio.QueueShutDown:
        print("    finished")

async def main():
    queue = asyncio.Queue(maxsize=2)
    async with asyncio.TaskGroup() as group:
        group.create_task(producer(queue))
        group.create_task(consumer(queue))

asyncio.run(main())
```

```text
put 1, waiting in queue: 1
put 2, waiting in queue: 2
    got 1
put 3, waiting in queue: 2
    got 2
put 4, waiting in queue: 2
    got 3
    got 4
    finished
```

The producer never gets more than two items ahead. It could put item 3 only after the consumer had taken item 1.

`Queue.shutdown()` (Python 3.13) is the clean way to say "that was all". Consumers still get the remaining items, and after that `get()` raises `QueueShutDown`. Before 3.13, people put a special "stop" value in the queue, one per consumer.

### `task_done` and `join`

A queue also counts unfinished items. `put` adds one, and `task_done()` removes one. `await queue.join()` waits until the count is zero.

So `join()` means "everything is **processed**", and an empty queue means only "everything is **taken**". An item that a worker holds right now is not in the queue any more, but it isn't finished either.

### Context variables

In a web server, one thread handles many requests in turns. So a global variable for "the current request id" doesn't work: request B overwrites it while request A is waiting. A thread-local doesn't work either, because all of them share one thread.

A **`ContextVar`** solves this. It looks like a global, but each task sees its own value.

The mechanism is simple. Every task has a **context**, which is a mapping from context variables to values. When you create a task, it gets a **copy** of the current context. The copy is cheap, because the data is shared until someone changes it.

```python
import asyncio
from contextvars import ContextVar

request_id = ContextVar("request_id", default="-")

async def child():
    print("child sees", request_id.get())
    request_id.set("changed")

async def main():
    request_id.set("req-1")

    await asyncio.create_task(child())        # -> child sees req-1
    print("after task:", request_id.get())    # -> after task: req-1

    await child()                             # -> child sees req-1
    print("after await:", request_id.get())   # -> after await: changed

asyncio.run(main())
```

Values flow **down** into new tasks, and never back **up**. A plain `await child()` is not a new task. It runs in the same context, so its change stays.

| You use | Does it see the caller's values? |
| --- | --- |
| `await coro()` | Yes, the same context |
| `create_task`, `TaskGroup`, `gather` | Yes, a copy made at creation |
| `asyncio.to_thread(f)` | Yes, a copy |
| `loop.run_in_executor(None, f)` | No |

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** this is Swift's `@TaskLocal`, Kotlin's `CoroutineContext`, or a Dart `Zone` value. The difference from Swift is that you can call `set()` anywhere, while a task-local is bound for the length of a block.

## Code examples

### A worker pool with a bounded queue

This is the standard shape for "many items, limited workers, limited memory".

```python
import asyncio

async def worker(queue, results):
    while True:
        try:
            order_id = await queue.get()
        except asyncio.QueueShutDown:
            return
        try:
            results.append(await process(order_id))
        except ValueError as error:
            print("skipped:", error)
        finally:
            queue.task_done()

async def run_pool(order_ids, workers=3):
    queue = asyncio.Queue(maxsize=workers * 2)
    results = []
    async with asyncio.TaskGroup() as group:
        for _ in range(workers):
            group.create_task(worker(queue, results))
        for order_id in order_ids:
            await queue.put(order_id)      # waits when workers are busy
        queue.shutdown()                   # workers stop when it is empty
    return results
```

```python
async def process(order_id):
    await asyncio.sleep(0.001)
    if order_id == 4:
        raise ValueError("order 4 has no address")
    return order_id

results = asyncio.run(run_pool(range(1, 11)))
print(sorted(results))
```

```text
skipped: order 4 has no address
[1, 2, 3, 5, 6, 7, 8, 9, 10]
```

Three details matter:

- One bad order doesn't stop the pool, because the worker catches the **expected** error. An unexpected error ends the group, and that is right for a bug.
- `task_done()` is in `finally`, so a failed item is counted too. You need this as soon as anyone calls `queue.join()`.
- Results arrive in the order of completion. If you need the input order, store them by index or key.

### Limiting concurrency with a semaphore

If the list of work is small and already in memory, a semaphore is less code than a queue.

```python
import asyncio

active = 0
highest = 0

async def call_api(n):
    global active, highest
    active += 1
    highest = max(highest, active)
    await asyncio.sleep(0.005)
    active -= 1
    return n * 10

async def main():
    limit = asyncio.Semaphore(3)

    async def limited(n):
        async with limit:
            return await call_api(n)

    results = await asyncio.gather(*(limited(n) for n in range(10)))
    print(results[:4])               # -> [0, 10, 20, 30]
    print("highest:", highest)       # -> highest: 3

asyncio.run(main())
```

All ten tasks exist from the start, but only three are inside the block at any moment. For ten or a thousand items that is fine. For a million, the tasks themselves use too much memory, so use a queue with workers.

### A lock with a second check

Ten requests notice at the same time that the access token has expired. Only one should refresh it.

```python
import asyncio

class TokenStore:
    def __init__(self):
        self._token = None
        self._lock = asyncio.Lock()
        self.refreshes = 0

    async def get(self):
        if self._token is None:            # fast path, no lock
            async with self._lock:
                if self._token is None:    # check again inside
                    self._token = await self._refresh()
        return self._token

    async def _refresh(self):
        self.refreshes += 1
        await asyncio.sleep(0.01)
        return "new-token"

async def main():
    store = TokenStore()
    tokens = await asyncio.gather(*(store.get() for _ in range(10)))
    print(set(tokens), store.refreshes)    # -> {'new-token'} 1

asyncio.run(main())
```

The second check is the key. Nine tasks wait for the lock. When they get it, the work has already been done, and without the check each would refresh again.

### Event and Condition

An `Event` is a flag that tasks can wait for. Once it is set, all waiters continue, and later ones don't wait at all.

```python
import asyncio

async def handle(name, ready):
    await ready.wait()
    print(name, "served")

async def main():
    ready = asyncio.Event()
    async with asyncio.TaskGroup() as group:
        group.create_task(handle("request 1", ready))
        group.create_task(handle("request 2", ready))
        await asyncio.sleep(0.01)
        print("model loaded")
        ready.set()

asyncio.run(main())
```

```text
model loaded
request 1 served
request 2 served
```

A `Condition` is a lock plus "wake me when the state may have changed". You write `await condition.wait_for(lambda: len(items) >= 5)` while holding it, and other tasks call `notify_all()` after a change. `asyncio.Queue` covers most of the cases where you would need one.

### A request id in every log line

This is the use of context variables you will meet in almost every backend. A logging filter adds the id, so no function needs an extra parameter.

```python
import asyncio, logging, sys
from contextvars import ContextVar

request_id = ContextVar("request_id", default="-")

class RequestIdFilter(logging.Filter):
    def filter(self, record):
        record.request_id = request_id.get()
        return True

handler = logging.StreamHandler(sys.stdout)
handler.addFilter(RequestIdFilter())
handler.setFormatter(logging.Formatter("[%(request_id)s] %(message)s"))
log = logging.getLogger("shop")
log.addHandler(handler)
log.setLevel(logging.INFO)

async def load_cart():
    await asyncio.sleep(0)
    log.info("cart loaded")            # knows nothing about request ids

async def handle_request(rid):
    request_id.set(rid)
    log.info("start")
    await load_cart()

async def main():
    async with asyncio.TaskGroup() as group:
        group.create_task(handle_request("req-a"))
        group.create_task(handle_request("req-b"))

asyncio.run(main())
```

```text
[req-a] start
[req-b] start
[req-a] cart loaded
[req-b] cart loaded
```

The two requests overlap, and every line still has the right id. In FastAPI, you set the variable in a middleware, and both `async def` and plain `def` endpoints see it.

If code sets a value for only part of its work, put the old one back: keep the token from `token = var.set(...)` and call `var.reset(token)` in `finally`.

### Async generators and their clean-up

An **async generator** is an `async def` function with `yield`. You read it with `async for`. It is good for streaming rows or pages. Its weak point is clean-up when you stop early.

```python
import asyncio
from contextlib import aclosing

async def read_rows():
    try:
        for n in range(1, 100):
            yield n
    finally:
        print("cursor closed")

async def main():
    async for row in read_rows():
        if row == 2:
            break
    print("after break")
    await asyncio.sleep(0.01)          # clean-up happens some time later

    async with aclosing(read_rows()) as rows:
        async for row in rows:
            if row == 2:
                break
    print("after aclosing")

asyncio.run(main())
```

```text
after break
cursor closed
cursor closed
after aclosing
```

After a plain `break`, the generator is only paused. Its `finally` runs later, when Python destroys the object and the loop schedules the clean-up. In the meantime a database connection stays busy. `aclosing` runs the clean-up at the end of the block, where you expect it.

## Pitfalls and interview traps

> [!TRAP]
> **"One thread, so no race conditions."** Any read, `await`, write sequence can race. The check before the `await` may no longer be true after it.

> [!TRAP]
> **An `asyncio.Lock` to protect a database row.** It works on your laptop with one worker. With four workers or two servers there are several locks, and none of them knows about the others. Use a constraint, an atomic update or a row lock in Postgres.

> [!TRAP]
> **`asyncio.Queue()` without `maxsize`.** It turns "too much load" into "out of memory", later and with less information. Choose a limit, and decide what happens when it is reached.

> [!TRAP]
> **`threading.Lock` around an `await`.** If a second task tries to take it, it blocks the whole thread. The first task can then never continue and release it: a deadlock. Use `asyncio.Lock` between tasks, and `threading.Lock` only between threads.

> [!TRAP]
> **Putting items in an asyncio queue from another thread.** The queue is not thread-safe, and the loop may not wake up. Use `loop.call_soon_threadsafe(queue.put_nowait, item)`.

> [!WARNING]
> Setting a context variable in a child task does not change it for the parent. The same goes for a plain `def` dependency in FastAPI: it runs in a thread with a copy, so the endpoint doesn't see the value. Set it in a middleware or in an `async def` dependency.

## Interview questions

### Q1. asyncio runs on one thread. Why would you ever need a lock?

Because other tasks run whenever I'm paused at an `await`. If I read a value, wait, and then write based on what I read, another task may have changed it in between. No thread is needed for that. A typical example: two requests both see that a token has expired, and both refresh it.

Between two awaits I am safe, so I often don't need a lock. I move the check and the change together, with no `await` between them. When that isn't possible, I use `asyncio.Lock` and check the condition again inside it. If the state is in the database, neither is enough with several processes, so I use an atomic update or a row lock there.

### Q2. What is backpressure?

It is a way for a slow part of the system to slow down the fast part, instead of letting work collect without a limit. With an `asyncio.Queue(maxsize=100)`, `put` waits when the queue is full. A producer reading a file then reads more slowly, and memory stays flat.

It has to go all the way to the source. If the source is a user, I can't slow them down for long, so at the limit I reject early with 429 or 503 and a `Retry-After` header. If it is a broker, I fetch fewer messages. Without backpressure the system still fails, only later: memory grows, and each item waits so long that its result is useless.

### Q3. What does this print?

```python
import asyncio

total = 0

async def add(n):
    global total
    current = total
    await asyncio.sleep(0)
    total = current + n

async def main():
    await asyncio.gather(*(add(1) for _ in range(100)))
    print(total)

asyncio.run(main())
```

```text
1
```

All 100 tasks read `total` as 0 before any of them writes. Then each writes 1. It is a lost update, and it happens every time, not just sometimes.

The fix here needs no lock: `total += n` with no `await` in the middle is safe between tasks on one loop. With threads, `+=` would not be safe, because a thread switch can come between the read and the write.

### Q4. Semaphore or queue with workers: how do you choose?

Both limit concurrency. A semaphore is simpler: I create all tasks and each waits at `async with limit`. I use it when the number of items is small and I want results in order with `gather`.

A queue with workers creates only as many tasks as there are workers, and reads the input step by step. I use it when the input is large or endless: a big file, a message stream, a paginated API. It also gives backpressure to the source, and one natural place for retries and for stopping. A rule of thumb: a list of up to a few thousand items gets a semaphore, and a stream gets a queue.

### Q5. How do you stop queue workers cleanly?

There are two cases. If the producer is finished, I call `queue.shutdown()` in Python 3.13 or later. Workers process what is left, then `get()` raises `QueueShutDown` and they return. In older versions I put one stop value per worker, or I wait for `queue.join()` and then cancel the workers.

If the process must stop now, I first stop the producer, give the workers a limited time to finish, then cancel them. Items still in an in-memory queue are lost at that point. If that isn't acceptable, the queue should not be in memory: I use a broker or a Postgres table, and mark an item done only after processing.

### Q6. What does `queue.join()` wait for, and how does it go wrong?

It waits until every item that was put has a matching `task_done()` call. So it means "all processed", not "queue empty".

It goes wrong in two ways. If a worker raises before it calls `task_done()`, the count never reaches zero and `join()` waits forever. So I call it in `finally`. And if all workers have died, nobody makes progress, and `join()` also hangs. A `TaskGroup` protects from that, because a crashed worker cancels the group, including the task that waits at `join()`.

### Q7. What is wrong with this code?

```python
lock = asyncio.Lock()

async def get_rate(currency):
    async with lock:
        if currency not in cache:
            cache[currency] = await fetch_rate(currency)
        return cache[currency]
```

It is correct, but slow. There is one lock for everything, and it is held during a network call. While we fetch the rate for euros, a request for dollars waits, even if dollars are already in the cache. If the other service hangs for 30 seconds, every caller hangs.

I would check the cache first without the lock, use one lock **per currency**, and put a timeout on the fetch. The general rule: hold a lock for as short a time as possible, and be careful with any network call inside it.

### Q8. What is a `ContextVar`, and why not a global or a thread-local?

It is a variable whose value belongs to the current context, and every asyncio task has its own context. I use it for request-wide values: a request id for logs, a trace id, the current tenant.

A global is shared by all requests in the process, so they overwrite each other. A thread-local separates threads, but on an event loop all requests share one thread, so they'd overwrite each other as well. A context variable is copied when a task is created, so each request has its own value, and the tasks it starts inherit it. I keep it for cross-cutting data. If a function needs the user to do its job, I pass the user as a parameter.

### Q9. You set a context variable in a child task. Does the parent see it?

No. The child got a copy of the context when it was created. Changes stay in the copy. With a plain `await child()` the answer is yes, because no new task was created and both share one context.

This explains a common FastAPI surprise. A plain `def` dependency runs in a thread pool with a copied context, so a value set there isn't visible in the endpoint. The same line in an `async def` dependency works. To send data up, I return it, or I put a mutable object in the variable before starting the child and let the child fill it.

### Q10. Are asyncio primitives thread-safe?

No. They assume that everything happens on one loop's thread, so they use no real locks inside. If another thread calls `queue.put_nowait`, it may damage the state, or the loop may stay asleep and not notice the item.

From a thread, I send the call to the loop with `loop.call_soon_threadsafe(queue.put_nowait, item)`. To wait for space in the queue as well, I use `asyncio.run_coroutine_threadsafe(queue.put(item), loop).result()`. That blocks my thread until there is room, so backpressure reaches the thread too. If both sides are threads, I use `queue.Queue` from the standard library instead.

### Q11. Why can an async generator leak a database connection?

If I `break` out of an `async for`, the generator isn't finished. It is paused at its `yield`, and its `finally` has not run. The clean-up happens only when the object is destroyed, and then the loop has to schedule it. Until then the connection stays checked out of the pool. If some variable or a traceback still holds the generator, that can be a long time.

I wrap it in `contextlib.aclosing`, so the clean-up runs at the end of the block. Even better, I open the session **outside** the generator and pass it in, so the connection has a clear owner.

### Q12. Your service calls a partner API that allows 20 concurrent requests. You run 4 workers on 3 servers. How do you respect the limit?

A semaphore is per process, and I have 12 processes. With `Semaphore(20)` in each, I could send 240 requests at once. The simple fix is to divide: 20 / 12 is 1.67, so one per process, which is safe but wastes capacity when the load is uneven.

If the limit matters, I move the calls to one place. A small pool of background workers with total concurrency 20 is easiest to reason about, and it adds retries and visibility. If the calls must stay inside the request, I use a shared counter in Redis with an expiry, so a crashed process doesn't hold a slot forever. In both cases I still handle 429 with backoff, because the partner's count is the one that matters.

> [!SENIOR]
> Always multiply per-process numbers by workers and servers, for semaphores, connection pools and in-memory caches alike. Saying "that's 20 per process, so 240 in total" without being asked is a strong senior signal.

### Q13. Memory grows for hours, then the consumer service is killed. Processing looks normal until then. What do you check?

I suspect an unbounded buffer. First I look at the queue length over time and at the age of the oldest item. If both grow, messages arrive faster than we process them, and "processing looks normal" only means that the workers are busy.

To stop the damage, I limit the intake: a `maxsize` on the internal queue and a lower prefetch count on the broker, so the waiting messages stay in the broker, where they are safe and visible. Then I fix the rate. Maybe one slow call holds all workers, or there are simply too few. More workers help only if the database can take it.

Afterwards I add an alert on the age of the oldest message, not on memory. It warns us hours earlier.

### Q14. How do you decide the size of a bounded queue?

I start from waiting time, not memory. If 10 workers take 100 ms per item, we handle 100 items per second. A queue of 1,000 then means up to 10 seconds of waiting. If the result is useless after 2 seconds, a queue longer than 200 only stores work that nobody wants any more.

For a pipeline inside one process, a small queue is enough: about one or two items per worker keeps them busy. A bigger queue smooths short bursts, but it never fixes a consumer that is too slow on average. And I define what happens at the limit: wait, reject or drop the oldest. That choice belongs to the product, not only to the code.

> [!SENIOR]
> Use Little's law in plain words: waiting time is queue length divided by throughput. It turns "let's make the queue bigger" into a number the team can discuss.

## Problem solving

### Problem 1: One lock per account

Transfers for the **same** account must run one after another. Different accounts must not wait for each other. Locks must not stay in memory forever, because there are millions of accounts. Everything runs in one process.

#### Solution

Keep the locks in a `WeakValueDictionary`. It drops an entry as soon as nobody uses that lock any more.

```python
import asyncio
from weakref import WeakValueDictionary

class KeyedLocks:
    def __init__(self):
        self._locks = WeakValueDictionary()

    def get(self, key):
        lock = self._locks.get(key)
        if lock is None:
            lock = self._locks[key] = asyncio.Lock()
        return lock            # no await above, so no race here

locks = KeyedLocks()

async def transfer(account, amount, seconds):
    async with locks.get(account):
        print(f"{account} {amount} start")
        await asyncio.sleep(seconds)
        print(f"{account} {amount} end")

async def main():
    async with asyncio.TaskGroup() as group:
        group.create_task(transfer("A", 10, 0.01))
        group.create_task(transfer("A", 20, 0.01))
        group.create_task(transfer("B", 99, 0.06))
    print("locks left:", len(locks._locks))

asyncio.run(main())
```

```text
A 10 start
B 99 start
A 10 end
A 20 start
A 20 end
B 99 end
locks left: 0
```

B did not wait for A, the second A transfer waited for the first, and no lock is left at the end. The `async with` statement keeps the lock alive while a task holds it or waits for it.

Then say the limit: this protects one process. For real money, the guarantee belongs in the database, with a row lock (`with_for_update()` in SQLAlchemy) or a version column. Also, a transfer that locks **two** accounts must take them in a fixed order, for example by id, or two opposite transfers can deadlock.

### Problem 2: A two-step pipeline with bounded memory

Read a very large file of URLs, download each page (slow, 5 at a time), and save the results in batches of 100 (one writer). Memory must stay flat. Describe the design, then write the writer.

#### Solution

Use two bounded queues, so backpressure goes from the writer all the way back to the file.

```mermaid
flowchart LR
  R["Reader"] --> Q1["Queue, 10 URLs"]
  Q1 --> D["5 downloaders"]
  D --> Q2["Queue, 200 pages"]
  Q2 --> W["Writer"]
```

If the database is slow, the second queue fills, the downloaders wait, the first queue fills, and the reader stops reading. The writer collects a batch and saves the rest at the end:

```python
import asyncio

async def writer(queue, save, size=100):
    batch = []
    try:
        while True:
            batch.append(await queue.get())
            if len(batch) == size:
                await save(batch)
                batch = []
    except asyncio.QueueShutDown:
        if batch:
            await save(batch)          # the last, smaller batch

async def main():
    async def save(rows):
        print("saved", len(rows))

    queue = asyncio.Queue(maxsize=200)
    async with asyncio.TaskGroup() as group:
        group.create_task(writer(queue, save))
        for n in range(250):
            await queue.put(n)
        queue.shutdown()

asyncio.run(main())
```

```text
saved 100
saved 100
saved 50
```

The shutdown goes in the same direction as the data. The reader shuts down the first queue. When **all** downloaders have finished, shut down the second one. A nested `TaskGroup` around the downloaders gives you that moment.

Good follow-ups: what if the process dies halfway (save progress, make writes idempotent), and what if items arrive slowly (add a time limit, so a small batch doesn't wait forever).

## Recap

- Between two awaits, no other task on the loop can interrupt you. Across an `await`, anything can change.
- First try to check and change without an `await` in the middle. Then think about a lock.
- After getting a lock, check the condition again.
- asyncio primitives are not thread-safe and work inside one process only.
- Give every queue a `maxsize`. Backpressure should reach the source of the work.
- `join()` waits for processed items, so call `task_done()` in `finally`.
- Use a semaphore for a short list, and a queue with workers for a stream.
- `ContextVar` values are copied into new tasks, and changes never come back up.
- Close async generators with `aclosing` when you may stop early.
- Multiply every per-process limit by workers and servers.
