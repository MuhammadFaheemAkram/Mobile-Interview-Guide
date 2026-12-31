---
title: The Event Loop and Coroutines
summary: "What a coroutine object really is, what await does, how one turn of the asyncio loop works, and why one blocking call freezes every user."
level: core
tags: [python, asyncio, event-loop, coroutines, uvloop]
checked: 2026-12-23
---

## Overview

Every night, a task inside an API process rebuilds a feed of 200,000 products. The first run after a deploy takes ten minutes, and nobody notices it. The next night it needs only eight seconds, and during those eight seconds the process answers no request at all.

```python
async def price(product_id):
    if product_id not in cache:
        cache[product_id] = await fetch_price(product_id)
    return cache[product_id]

async def rebuild_feed(product_ids):
    return [render(p, await price(p)) for p in product_ids]
```

On the first run, each `await` really waited for a price, and other requests ran in the gaps. On the second, every price was in the cache. The code still passed 200,000 `await`s, and not one of them gave the other requests a turn. So what does `await` promise?

Think of a restaurant with **one waiter** and twenty tables:

- The **event loop** is the waiter: one thread that decides what to do next.
- A **coroutine** is one table's visit: a function that can pause and continue later.
- `await` is the moment the waiter may leave the table, if there is nothing to do but wait.
- The kitchen is the outside world: the network, the database, a timer.

This works because a web server mostly waits. A handler may use 1 ms of CPU and then wait 30 ms for Postgres. One thread can serve many other users in those 30 ms.

Interviewers use print-order puzzles to see who understands `await`. They also ask about a very common incident: one blocking call inside an `async def` handler.

## How it works under the hood

### A coroutine is a paused function

An `async def` function is a **coroutine function**. Calling it does not run its body. It returns a **coroutine object**: the function's code plus its saved position and local variables.

```python
async def make_tea(kind):
    print("boiling water")
    return f"{kind} tea"

coro = make_tea("green")     # nothing is printed here
print(type(coro).__name__)   # -> coroutine

try:
    coro.send(None)          # -> boiling water
except StopIteration as stop:
    print(stop.value)        # -> green tea
```

`send(None)` means "run until you pause or finish". You never write this in an application. The loop does it for you, and it helps to see that there is no magic behind it.

When a coroutine finishes, it raises `StopIteration` carrying the return value. Coroutines are built on the same machinery as generators: both can stop in the middle and keep their frame (position and locals) for later.

### An event loop in a few lines

If a coroutine can be stepped, then a loop only needs a queue of coroutines. This toy version is worth typing once:

```python
import types
from collections import deque

@types.coroutine
def pause():
    yield                      # hand control back to whoever called send()

async def cook(dish, steps):
    for step in range(1, steps + 1):
        print(f"{dish} step {step}")
        await pause()
    return f"{dish} served"

def run_all(*coros):
    ready = deque(coros)
    while ready:
        coro = ready.popleft()
        try:
            coro.send(None)    # run until the next pause
        except StopIteration as stop:
            print(stop.value)
        else:
            ready.append(coro)  # not finished: back of the queue

run_all(cook("soup", 2), cook("rice", 1))
```

```text
soup step 1
rice step 1
soup step 2
rice served
soup served
```

Two jobs made progress in turns, on one thread, with no locks. That is **cooperative** multitasking: a job gives up control only where it chooses to, at a pause.

The real loop adds two things: timers, and a way to sleep until the network has something for us.

### What the real loop holds

| Part | What it is | Who fills it |
| --- | --- | --- |
| Ready queue | Callbacks to run now, first in first out | `call_soon`, finished futures, new tasks |
| Timer heap | Callbacks with a due time, earliest first | `call_later`, `call_at`, `asyncio.sleep(n)` |
| Selector | Sockets we are waiting on (`epoll` on Linux, `kqueue` on macOS) | Network reads and writes |

Everything is a **callback** at this level. Even "continue this coroutine" is a callback: a method of the Task that calls `send(None)`.

### One turn of the loop

```mermaid
flowchart TD
  A["Ready queue empty?"] -->|no| B["Check sockets, do not wait"]
  A -->|yes| C["Sleep until a socket is ready or the next timer is due"]
  B --> D["Add callbacks of ready sockets, then due timers"]
  C --> D
  D --> E["Run the callbacks that are in the queue now"]
  E --> A
```

In words, each turn does this:

1. Ask the operating system which sockets are ready. If there is other work, don't wait for an answer.
2. Put the callbacks for those sockets in the ready queue.
3. Move every timer that is due into the ready queue.
4. Run the callbacks that are in the queue **at this moment**. Anything they add waits for the next turn.

Step 4 is why a callback that keeps scheduling itself does not block the network. The loop looks at the sockets again between turns.

When there is nothing to do, the thread sleeps inside the operating system and uses no CPU.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** Dart has two queues, and microtasks always go first. asyncio has **one** ready queue and no microtasks, so order is simply first in, first out. Swift may resume a task on any thread of its pool. asyncio always resumes on the loop's own thread.

### Coroutine, Task and Future

These three words cause most of the confusion.

| Object | In plain words | Does it run by itself? |
| --- | --- | --- |
| Coroutine | A paused function | No. Someone must await it or wrap it in a task |
| Task | A coroutine handed to the loop to drive | Yes, from the next turn |
| Future | An empty box for a result that will arrive later | No. Somebody calls `set_result` on it |

All three are **awaitable**: you can put them after `await`. A Task is a subclass of Future, so it is also a box: it holds the coroutine's return value when it is done.

You rarely create a Future yourself. Libraries do it to connect callback code (sockets, timers) with `await`.

### What `await` really does

`await x` means: "run `x`, and give me its result. If `x` can't finish now, pause me too." So `await` is a **possible** pause, not a certain one.

| You await | Does the loop get a turn? |
| --- | --- |
| A coroutine that never waits inside | No. It runs like a normal function call |
| A Future or Task that is already done | No. You get the result at once |
| A Future or Task that is not done | Yes |
| `asyncio.sleep(0)` | Yes, for exactly one turn |
| `asyncio.sleep(1)` | Yes, until the timer fires |

You can see it: a callback is waiting in the queue, but the first two awaits never let it run.

```python
import asyncio

async def no_waiting():
    return "plain result"

async def main():
    loop = asyncio.get_running_loop()
    loop.call_soon(print, "callback ran")

    print(await no_waiting())      # -> plain result

    box = loop.create_future()
    box.set_result("box was full")
    print(await box)               # -> box was full

    await asyncio.sleep(0)         # -> callback ran
    print("end")                   # -> end

asyncio.run(main())
```

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** Swift and Kotlin behave the same way: `await` or a `suspend` call *may* suspend. Dart is different, because `await` always gives way, even on a finished value. Also, a Dart `async` body starts running when you call it. A Python one does not run at all until it is awaited or made a task.

### How a paused task wakes up

Follow one database query. The Task is waiting for bytes on a socket.

```mermaid
sequenceDiagram
  participant T as Task
  participant F as Future
  participant L as Loop
  participant OS as Selector
  T->>L: register socket, wake Future when readable
  T->>F: await, not done yet, so pause
  L->>OS: which sockets are ready?
  Note over L: other tasks run here
  OS-->>L: your socket is readable
  L->>F: read bytes, set_result
  F->>L: queue the Task step
  L->>T: send(None), continue after await
```

Notice the last two arrows. `set_result` does **not** jump into the waiting task. It puts the task in the ready queue, behind whatever is already there. So a result can be ready while your code still waits for its turn. If the queue is long, that wait becomes real latency.

In this program, somebody else holds the thread, and a wait that is over has to go on waiting:

```play
blocked-event-loop
```

## Code examples

### Tasks take turns only at await points

```python
import asyncio

async def worker(name):
    print(f"{name} start")
    await asyncio.sleep(0)
    print(f"{name} end")

async def main():
    a = asyncio.create_task(worker("A"))
    b = asyncio.create_task(worker("B"))
    print("tasks created")
    await a
    await b
    print("all done")

asyncio.run(main())
```

```text
tasks created
A start
B start
A end
B end
all done
```

`create_task` only puts the task in the ready queue. Nothing runs until `main` pauses at `await a`. Then A and B alternate, because each `sleep(0)` sends a task to the back of the queue.

### Sequential or concurrent?

Awaiting coroutines one after another gives **no** concurrency. This surprises many people.

```python
import asyncio, time

async def fetch(name):
    await asyncio.sleep(0.1)   # stands for a network call
    return name

async def timed(label, coro):
    start = time.perf_counter()
    await coro
    print(f"{label}: about {time.perf_counter() - start:.1f} s")

async def one_by_one():
    await fetch("user")
    await fetch("orders")

async def together():
    async with asyncio.TaskGroup() as group:
        group.create_task(fetch("user"))
        group.create_task(fetch("orders"))

async def main():
    await timed("one by one", one_by_one())
    await timed("together", together())

asyncio.run(main())
```

```text
one by one: about 0.2 s
together: about 0.1 s
```

The rule: `await` alone means "wait here". Concurrency starts when you create **tasks**. (`asyncio.gather` also wraps coroutines in tasks for you.)

### One blocking call stops everyone

A background task should tick every 20 ms. We count the ticks while a "handler" waits for 0.2 seconds, first in the wrong way and then in the right way.

```python
import asyncio, time

ticks = 0

async def heartbeat():
    global ticks
    while True:
        ticks += 1
        await asyncio.sleep(0.02)

async def main():
    global ticks
    beat = asyncio.create_task(heartbeat())
    await asyncio.sleep(0)

    ticks = 0
    time.sleep(0.2)            # blocks the thread, so it blocks the loop
    print(ticks)               # -> 0

    await asyncio.sleep(0.2)   # pauses only this task
    print(ticks > 3)           # -> True
    beat.cancel()

asyncio.run(main())
```

In a real API, each missed tick is another user's request that got no attention. `time.sleep` stands for any call that waits without `await`: the `requests` library, a sync database driver, or a heavy loop over a large list.

### Debug mode names the guilty task

Debug mode makes the loop measure every callback. It logs a warning when one runs for longer than 0.1 seconds (`loop.slow_callback_duration`). Turn it on with `asyncio.run(main(), debug=True)` or the environment variable `PYTHONASYNCIODEBUG=1`.

```python
import asyncio, time

async def build_report():
    time.sleep(0.15)          # someone's blocking call

async def main():
    await asyncio.create_task(build_report(), name="report")

asyncio.run(main(), debug=True)
```

The log says which task and which function (path and timing will differ on your machine):

```text
Executing <Task finished name='report' coro=<build_report() done,
defined at app.py:3> result=None created at ...> took 0.150 seconds
```

Debug mode also shows where a never-awaited coroutine was created, and raises an error if you call `call_soon` from the wrong thread. It costs speed, so use it in development and tests, not on every production server.

For a task that hangs instead of blocking, Python 3.14 and newer have `python -m asyncio ps PID`. It lists the tasks of a running process and where each one waits.

### Measuring loop lag in production

In production, measure **loop lag**: ask to wake up after a short time and see how late you are.

```python
import asyncio, time

async def watch_lag(report, interval=0.05):
    loop = asyncio.get_running_loop()
    while True:
        expected = loop.time() + interval
        await asyncio.sleep(interval)
        report(loop.time() - expected)

async def main():
    lags = []
    watcher = asyncio.create_task(watch_lag(lags.append))
    await asyncio.sleep(0.12)      # healthy: the watcher wakes on time
    print(max(lags) < 0.1)         # -> True
    time.sleep(0.3)                # someone blocks the loop
    await asyncio.sleep(0.01)
    print(max(lags) > 0.1)         # -> True
    watcher.cancel()

asyncio.run(main())
```

Send that number to your metrics system as a histogram. A healthy API stays at a few milliseconds. If lag jumps while the database looks fine, something is blocking the loop.

### Starting the loop, and choosing uvloop

`asyncio.run(main())` creates a loop, runs `main` to the end, cancels leftover tasks and closes the loop. Call it **once**, at the entry point. With FastAPI you never call it, because the server (uvicorn) starts the loop.

**uvloop** is a drop-in replacement for the standard loop, written in Cython on top of libuv, the C library behind Node.js. Your code doesn't change:

```python
import asyncio
import uvloop

async def main():
    return type(asyncio.get_running_loop()).__module__

print(asyncio.run(main()))     # -> asyncio.unix_events

new_loop = uvloop.new_event_loop
print(asyncio.run(main(), loop_factory=new_loop))   # -> uvloop
```

It makes the loop's own work faster: sockets, callbacks and timers. It does not make your handlers or your queries faster. uvicorn uses it automatically when it is installed.

## Pitfalls and interview traps

> [!TRAP]
> **"`async def` makes my function run in the background."** It does not. Calling it runs nothing. Awaiting it runs it right here, on the same thread. Only a task runs beside your code, and even then only while your code is paused.

> [!TRAP]
> **Forgetting `await`.** `save(order)` without `await` creates a coroutine object and throws it away. Nothing is saved. You only get `RuntimeWarning: coroutine 'save' was never awaited` in the log, often noticed days later. Make this warning an error in your tests.

> [!TRAP]
> **"`await` always lets other tasks run."** Only if something inside really waits. A loop of 100,000 awaits on a coroutine that returns a cached value never gives the loop a turn, so other users are frozen the whole time.

> [!TRAP]
> **Calling `asyncio.run()` inside a running loop.** You get `RuntimeError: asyncio.run() cannot be called from a running event loop`. In async code, just `await`. This often appears in Jupyter notebooks, which already run a loop.

> [!TRAP]
> **Touching the loop from another thread.** Loop methods and futures are not thread-safe. From a thread, use `loop.call_soon_threadsafe(...)` or `asyncio.run_coroutine_threadsafe(...)`. A plain `call_soon` may leave a sleeping loop asleep, so the callback runs late.

## Interview questions

### Q1. What is a coroutine, in your own words?

A coroutine is a function that can pause in the middle and continue later, keeping its local variables. In Python I write it with `async def`. Calling it gives me a coroutine object and runs nothing. It starts when something drives it, either `await` or a task.

The difference from a thread is who decides when to switch. The operating system can stop a thread anywhere. A coroutine stops only at an `await` that really has to wait. That makes shared state easier to reason about, but a coroutine that never waits blocks all the others. Coroutines are also cheap, so thousands of them in one process is normal, while thousands of threads is usually a problem.

### Q2. What is the event loop?

It is a loop on one thread that repeats the same steps. It asks the operating system which sockets are ready, collects the timers that are due, and runs the callbacks in its ready queue. Continuing a paused coroutine is one of those callbacks.

When nothing is ready, it sleeps until a socket or timer wakes it, so waiting costs no CPU. That is how one thread handles many connections: it never waits for one of them, it waits for all of them together. The price is that each callback must be short, because nothing else can run at the same time.

### Q3. What does this print?

```python
import asyncio

async def child():
    print("child")

async def main():
    task = asyncio.create_task(child())
    print("one")
    await asyncio.sleep(0)
    print("two")
    await task

asyncio.run(main())
```

```text
one
child
two
```

`create_task` only adds the child to the ready queue, so `one` comes first. `sleep(0)` pauses `main` and puts it **behind** the child in the queue. The child runs, then `main` continues with `two`. By the time we reach `await task`, the task is already finished, so that line returns at once.

### Q4. What happens if I forget `await`?

The function's body never runs. The call creates a coroutine object, and because nobody uses it, it is thrown away. Python prints `RuntimeWarning: coroutine '...' was never awaited` when the object is destroyed. There is no exception, so the request can still return 200 while the email was never sent.

I catch this in three ways. mypy reports a coroutine that is never used (`unused-coroutine`). In pytest I turn that warning into an error. That needs two filters, `error::RuntimeWarning` and `error::pytest.PytestUnraisableExceptionWarning`, because it is raised while the object is destroyed. In development, asyncio debug mode shows the line where the coroutine was created.

### Q5. Are these two lines concurrent?

```python
user = await get_user(user_id)
orders = await get_orders(user_id)
```

No. The second call starts only after the first one has finished, so the times add up. Other requests can run while we wait, but inside this request it is sequential.

If the calls don't depend on each other, I start both as tasks, usually in a `TaskGroup`, and the total time becomes the slower of the two. I would not do that blindly, though. Two concurrent queries need two database connections, and one SQLAlchemy `AsyncSession` must not be shared between tasks. For two 5 ms queries, sequential is often the better choice.

### Q6. Does `await` always give control back to the loop?

No. `await` is a possible pause. If I await a coroutine that never waits inside, it runs like a normal function call. If I await a future that is already done, I get the result immediately. The loop gets a turn only when something at the bottom of the chain is not ready yet.

It matters in two places. For correctness, I still treat every `await` as a point where other code may run. For fairness, I can't rely on it: a long loop over cached results needs an occasional `await asyncio.sleep(0)`, or the work should move to a thread or process.

### Q7. What does this print, and why is it different from Q3?

```python
import asyncio

async def step(name):
    print(name, 1)
    await asyncio.sleep(0)
    print(name, 2)

async def main():
    asyncio.get_running_loop().call_soon(print, "callback")
    await step("direct")
    task = asyncio.create_task(step("task"))
    print("main")
    await task

asyncio.run(main())
```

```text
direct 1
callback
direct 2
main
task 1
task 2
```

`await step("direct")` does not create a task. It runs inside `main`, so `direct 1` prints immediately. At `sleep(0)` the whole chain pauses, `main` included, and the waiting callback runs. With `create_task`, the body waits for a later turn, so `main` prints before `task 1`.

The short version: `await` a coroutine means "do it now, as part of me". A task means "put it in the queue".

### Q8. What is the difference between a coroutine, a Task and a Future?

A coroutine is a paused function and does nothing alone. A Future is a box for a result that arrives later: it is pending, then done with a value, an exception or a cancellation. A Task connects the two. It drives a coroutine step by step on the loop, and it is itself a Future that holds the coroutine's result.

In application code I work with coroutines and tasks. Futures appear when I wrap a callback-based library: I create one with `loop.create_future()`, the callback sets its result, and my code awaits it. That is the same job as a continuation in Swift or a `Completer` in Dart.

### Q9. In one turn of the loop, what is the order of sockets, timers and `call_soon` callbacks?

The loop first polls the selector and queues callbacks for ready sockets. Then it queues the timers that are due. Then it runs what is in the ready queue at that moment. Callbacks added while running wait for the next turn, so sockets are checked between turns.

Callbacks that were already in the queue run before both. So `call_soon(f)` runs before `call_later(0, g)`, even if I scheduled `g` first. But that is how the standard loop is written, not a promise. uvloop treats a zero delay like `call_soon`, so there `g` runs first. If my code depends on such an order, I make it explicit with an `Event`, a future or a plain `await`.

### Q10. What is wrong with this handler?

```python
@app.get("/rates")
async def rates():
    response = requests.get("https://rates.example.com/latest")
    return response.json()
```

`requests` is synchronous. While it waits for the network, it holds the only thread of the event loop, so this worker serves nobody else. If the other service takes 5 seconds, every user of this worker waits 5 seconds, health checks included. There is also no timeout, so it could wait forever.

The best fix is an async client such as HTTPX with a timeout, reused between requests. If I must keep the sync library, I declare the handler with plain `def`, and FastAPI runs it in a thread pool. In other async code I call it through `asyncio.to_thread`. Small, fast blocking work is fine. The question is always how long it holds the loop.

### Q11. How can one thread serve thousands of connections?

Because the connections are mostly idle. The operating system can watch many sockets with a single call (`epoll` on Linux), and it reports only the ones with something to do. For each idle connection we keep a socket and a small paused coroutine, not a thread with its own stack.

The limit is CPU, not the number of connections. If each request needs 2 ms of Python work, one loop can't pass about 500 requests per second, however many are waiting. To go further I run more processes, normally one uvicorn worker per core, and I check that the next limit, usually database connections, can take it.

### Q12. When do you use `call_soon_threadsafe`?

When code in **another thread** needs to give something to the loop. For example, a message broker's client library calls me back on its own thread and I want to put the message in an asyncio queue. Loop objects are not thread-safe, so I must not touch them directly.

`call_soon_threadsafe` adds the callback safely and also wakes the loop if it is asleep waiting for sockets. If I need to run a coroutine and get its result, I use `asyncio.run_coroutine_threadsafe(coro, loop)`, which returns a `concurrent.futures.Future` that my thread can wait on. In the other direction, from the loop to a thread, I use `asyncio.to_thread`.

### Q13. Would you switch a service to uvloop?

Usually yes for a Linux API, but I expect a modest gain. uvloop speeds up the loop itself: sockets, callbacks and timers. If a request spends 30 ms in Postgres and 3 ms in Pydantic and my code, the loop is a tiny part and users won't notice. It helps most when there are many small messages, such as WebSockets, proxies and gateways.

The costs are small but real: a compiled dependency, no Windows support, and small differences in callback order. I would load-test our real endpoints before and after, and keep it if p99 latency or CPU improves. Many teams already run it without knowing, because `uvicorn[standard]` installs it.

> [!SENIOR]
> A strong answer names what will **not** improve. "uvloop makes FastAPI faster" is a slogan. "It cuts the loop's overhead, which is a small share of our request time, so I'd fix the N+1 query first" is an engineering judgement.

### Q14. p99 latency jumped from 80 ms to 2 s after a release. The database is healthy and CPU is at 30%. What do you do?

If users are hurt, I roll back first. Then I look for a blocked loop, because the pattern fits: unrelated endpoints became slow **together**, and the median is less affected than the p99.

I check the loop lag metric first. If lag spikes match the latency spikes, something holds the thread. Then I find it. I take a few stack dumps of a slow worker with `py-spy dump`, and look at what the main thread is doing. In staging I run debug mode under load, which names the slow task. I also search the release for new sync calls: an SDK, a file read, password hashing, a large JSON response.

The fix is an async client, a thread, or a background job. Afterwards I add an alert on loop lag and a lint rule against known blocking calls in async code, so the next one is caught in review.

### Q15. When would you not use asyncio?

When the work is mainly CPU, such as image processing or number crunching. asyncio gives no parallelism, so I would use processes or a worker queue. Also when the important libraries are sync only. Wrapping everything in threads gives me the complexity of async with little benefit.

And sometimes when the team and traffic don't need it. A sync Django app with a few worker processes and threads is easy to understand and handles a lot. Async helps when requests wait a long time on other services, or when we hold many open connections: chat, streaming, calls to slow model APIs. I would rather choose it for one service that needs it than convert everything because it is modern.

> [!SENIOR]
> Mention the hidden cost: async spreads. One async function makes its callers async, needs async drivers and async tests, and makes every blocking call a possible incident for all users of that worker. Say how you would protect the team: lag metrics, lint rules, and a clear rule for where sync code may live.

## Problem solving

### Problem 1: Predict the order

Write down the output before you open the solution. Assume the standard asyncio loop.

```python
import asyncio

async def job(name, naps):
    for i in range(naps):
        print(name, i)
        await asyncio.sleep(0)
    return name

async def main():
    loop = asyncio.get_running_loop()
    a = asyncio.create_task(job("A", 2))
    loop.call_soon(print, "callback")
    print(await job("B", 1))
    print(await a)

asyncio.run(main())
```

#### Solution

```python
import asyncio

async def job(name, naps):
    for i in range(naps):
        print(name, i)
        await asyncio.sleep(0)
    return name

async def main():
    loop = asyncio.get_running_loop()
    a = asyncio.create_task(job("A", 2))
    loop.call_soon(print, "callback")
    print(await job("B", 1))
    print(await a)

asyncio.run(main())
```

```text
B 0
A 0
callback
B
A 1
A
```

Track the ready queue on paper, one turn at a time:

1. `main` runs. The queue becomes: A, callback. Then `await job("B", 1)` runs **directly**, so `B 0` prints. `sleep(0)` puts `main` at the back.
2. Next turn: A prints `A 0` and goes to the back. The callback prints. `main` continues, `job` returns, and we see `B`. Now `main` waits for A.
3. Next turn: A prints `A 1` and goes to the back once more.
4. Next turn: A finishes. That puts `main` in the queue, and one turn later it prints `A`.

This method solves every puzzle of this kind: a plain await runs now, a task goes to the back, `sleep(0)` goes to the back.

### Problem 2: Keep the API alive during a heavy loop

An endpoint scores 50,000 rows in pure Python. It takes about a second, and during that second nobody else gets an answer. Make the smallest change that keeps other requests alive. Then say what you would do with more time.

```python
async def score_all(rows):
    return [score(row) for row in rows]
```

#### Solution

Smallest change: do the work in chunks, and give the loop a turn between them.

```python
import asyncio

def score(row):
    return row * row % 97

async def score_all(rows, chunk=1_000):
    results = []
    for start in range(0, len(rows), chunk):
        results.extend(score(r) for r in rows[start:start + chunk])
        await asyncio.sleep(0)     # let other requests run
    return results

async def main():
    turns = 0

    async def other_requests():
        nonlocal turns
        while True:
            turns += 1
            await asyncio.sleep(0)

    other = asyncio.create_task(other_requests())
    results = await score_all(list(range(50_000)))
    other.cancel()
    print(len(results), turns)     # -> 50000 50

asyncio.run(main())
```

The other task got 50 turns instead of none. Choose the chunk size by time: a few milliseconds of work per chunk is a good target.

This keeps the server responsive, but it does not make the job faster, and it still uses this worker's CPU. With more time:

- **`asyncio.to_thread(score_all_sync, rows)`** keeps the loop responsive, but with the GIL the thread still competes with the loop for CPU.
- **A process pool** uses another core, at the cost of copying the rows there and back.
- **A background job** is best if the client doesn't need the answer in this request. Return 202 with a job id.

## Recap

- One thread, one ready queue, first in first out. There is no microtask queue.
- Calling an `async def` function runs nothing. It returns a coroutine object.
- `await coroutine` runs it now, as part of the caller. `create_task` puts it in the queue.
- `await` is a possible pause. It gives the loop a turn only if something is really not ready.
- One turn: poll sockets, collect due timers, run what is in the queue now.
- A finished future does not jump into the waiting task. It queues it.
- Two awaits in a row are sequential. Concurrency needs tasks.
- One blocking call stops every user of that worker. Find it with debug mode, loop lag metrics and stack dumps.
- uvloop speeds up the loop, not your code or your database.
