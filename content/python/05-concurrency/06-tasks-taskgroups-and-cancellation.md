---
title: Tasks, TaskGroups and Cancellation
summary: "How to run work concurrently in asyncio without losing tasks or errors: TaskGroup, gather, timeouts, shield and the rules of CancelledError."
level: advanced
tags: [python, asyncio, tasks, structured-concurrency, cancellation]
checked: 2026-12-23
---

## Overview

The travel app shows "Your trip could not be booked", because the hotel is full. A moment later, the flight ticket arrives by e-mail.

```python
try:
    await asyncio.gather(book_flight(trip), book_hotel(trip))
except HotelFull:
    raise HTTPException(409, "Your trip could not be booked")
```

`gather` passed on the hotel's error at once and left the flight task running. The handler returned its 409, nobody was waiting for the task any more, and it finished its work. A `TaskGroup` would have cancelled it. Even then the airline may already have the order, so you also need to know what a cancellation can't undo.

A **task** is a coroutine that you hand to the event loop to run beside your code. Starting tasks is easy. The hard questions come after:

- Who waits for the task to finish?
- Who sees its error?
- Who stops it when the result is no longer needed?

If nobody owns these answers, tasks leak, errors disappear and shutdowns hang. **Structured concurrency** is the idea that fixes this: a task lives inside a block of code, and the block can't end while its tasks are still running. In Python that block is `asyncio.TaskGroup`.

Interviewers ask what happens when the second of five calls fails. Cancellation is the favourite follow-up, since many experienced developers get it wrong.

## How it works under the hood

### The life of a task

```mermaid
stateDiagram-v2
  [*] --> Pending: create_task
  Pending --> Result: coroutine returns
  Pending --> Error: coroutine raises
  Pending --> Cancelled: CancelledError leaves the coroutine
  Result --> [*]
  Error --> [*]
  Cancelled --> [*]
```

A task is pending until its coroutine ends. Then it holds one of three outcomes. `await task` gives you that outcome: the value, the exception, or `CancelledError`.

The important part: an error stays **inside the task** until someone asks for it. If nobody awaits the task, the program goes on as if nothing happened.

### Tasks need an owner

The event loop keeps only a **weak reference** to a task. A weak reference doesn't keep an object alive. If you don't store the task either, the garbage collector may delete it in the middle of its work.

This example forces the two classic failures:

```python
import asyncio, gc

async def lost():
    await asyncio.get_running_loop().create_future()

async def broken():
    raise ValueError("payment failed")

async def main():
    loop = asyncio.get_running_loop()
    loop.set_exception_handler(lambda _, info: print(info["message"]))

    asyncio.create_task(lost())     # nobody keeps the task
    asyncio.create_task(broken())   # nobody awaits the task
    await asyncio.sleep(0)
    gc.collect()                    # a real program does this at random times

asyncio.run(main())
```

```text
Task exception was never retrieved
Task was destroyed but it is pending!
```

`payment failed` never reached any `except` block. In production these two lines are only log messages, and they appear long after the real problem.

### TaskGroup: a block that owns its tasks

```python
import asyncio

async def load(name, delay):
    await asyncio.sleep(delay)
    return f"{name} loaded"

async def main():
    async with asyncio.TaskGroup() as group:
        user = group.create_task(load("user", 0.02))
        orders = group.create_task(load("orders", 0.01))
    # the block ends only when both tasks are done
    print(user.result())      # -> user loaded
    print(orders.result())    # -> orders loaded

asyncio.run(main())
```

The rules are simple:

1. The group holds strong references, so no task is lost.
2. The `async with` block waits for all its tasks before it ends.
3. If one task fails, the group cancels the others, waits until they have stopped, and raises the errors together.
4. If the parent is cancelled, all children are cancelled too.

```mermaid
flowchart TD
  A["Task B raises an error"] --> B["Group cancels the other tasks and its own body"]
  B --> C["Waits until every task has stopped"]
  C --> D["Raises ExceptionGroup with the errors"]
```

After the block, nothing is still running. That guarantee is the whole point.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** this is Swift's `withThrowingTaskGroup` or Kotlin's `coroutineScope`. A bare `asyncio.create_task` is like Swift's unstructured `Task { }`. Two differences: Python raises **all** errors as a group, not only the first, and `create_task` returns a task object, so you read each result by name instead of iterating over the group.

### Choosing the right tool

| Tool | Use it when | If one fails |
| --- | --- | --- |
| `TaskGroup` | You need all results. The default choice | Others are cancelled, errors raised as a group |
| `gather(...)` | You want results as an ordered list | First error raised, **others keep running** |
| `gather(..., return_exceptions=True)` | Partial results are useful | Errors come back as values in the list |
| `as_completed(...)` | You handle results as they arrive | You get the error when you await that one |
| `wait(...)` | Low-level control, such as "first one done" | Nothing is raised, you inspect the tasks |

The second row holds the most asked detail. Look at what happens **after** the error is caught:

```python
import asyncio

async def charge():
    await asyncio.sleep(0.01)
    raise ValueError("card declined")

async def ship():
    try:
        await asyncio.sleep(0.03)
        print("  parcel shipped")
    except asyncio.CancelledError:
        print("  shipping cancelled")
        raise

async def main():
    print("gather")
    try:
        await asyncio.gather(charge(), ship())
    except ValueError as error:
        print("  caught:", error)
    await asyncio.sleep(0.04)

    print("TaskGroup")
    try:
        async with asyncio.TaskGroup() as group:
            group.create_task(charge())
            group.create_task(ship())
    except* ValueError as errors:
        print("  caught:", errors.exceptions[0])

asyncio.run(main())
```

```text
gather
  caught: card declined
  parcel shipped
TaskGroup
  shipping cancelled
  caught: card declined
```

With `gather`, the parcel left although the payment failed. The code had already moved on.

### What `cancel()` really does

`task.cancel()` does not kill anything. It is a **request**, and it works in steps:

1. `cancel()` marks the task and returns immediately.
2. On the next turn of the loop, `CancelledError` is raised **inside** the task, at the `await` where it is paused.
3. The exception travels up like any other. `finally` blocks and context managers run, so connections and locks are released.
4. If it leaves the coroutine, the task's state becomes cancelled.

So a task can only be cancelled at an `await` that waits. A task busy in a CPU loop, or stuck in a blocking call, can't be cancelled until it comes back to the loop.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** in Swift, cancelling sets a flag that stays set, and your code checks it. In Python an **exception is thrown into** your code, once. After you catch it, later awaits work normally, so clean-up code may use `await`. Kotlin's `CancellationException` is the closest match. Dart futures have no cancellation at all.

### The rules of `CancelledError`

- It inherits from `BaseException`, not `Exception`. So `except Exception` does **not** catch it, which is what you want.
- A bare `except:` or `except BaseException` does catch it. Always re-raise.
- Do clean-up in `finally`. If you catch it to log something, end with `raise`.
- Never turn it into a normal return value. `TaskGroup` and `timeout()` are built on cancellation, and they break if you swallow it.

This is what a swallowed cancellation does to a timeout:

```python
import asyncio

async def stubborn():
    for _ in range(2):
        try:
            await asyncio.sleep(0.02)
        except asyncio.CancelledError:
            print("ignored the request")
    return "finished anyway"

async def main():
    async with asyncio.timeout(0.01) as deadline:
        print(await stubborn())
    print("expired:", deadline.expired())

asyncio.run(main())
```

```text
ignored the request
finished anyway
expired: True
```

The deadline passed, and yet there was no `TimeoutError` and the work continued. With `while True` instead of `range(2)`, it would never end.

### How timeouts work

`asyncio.timeout(5)` starts a timer. When it fires, it cancels the current task. At the end of the block, it sees that **it** caused the cancellation and converts `CancelledError` into the built-in `TimeoutError`.

That explains two rules:

- Catch `TimeoutError` **outside** the `async with` block. Inside, you would see only `CancelledError`.
- A timeout can't interrupt blocking code, because cancellation can't.

`asyncio.wait_for(coro, 5)` is the older form for one awaitable. `timeout()` is usually better: it covers a whole block with several steps. Use `timeout_at()` when many steps share one deadline.

### What `shield` protects

`await asyncio.shield(task)` protects the **inner task**, not you. If your code is cancelled, you still get `CancelledError` at once, but the inner task goes on.

```python
import asyncio

async def save_order():
    await asyncio.sleep(0.02)
    print("order saved")

async def handler(saving):
    try:
        await asyncio.shield(saving)
    except asyncio.CancelledError:
        print("handler cancelled")
        raise

async def main():
    saving = asyncio.create_task(save_order())
    request = asyncio.create_task(handler(saving))
    await asyncio.sleep(0)
    request.cancel()
    await asyncio.wait([request, saving])

asyncio.run(main())
```

```text
handler cancelled
order saved
```

After that, somebody must still own `saving`: keep a reference, and wait for it before shutdown. `shield` does not survive a restart or a crash. Use it for "nice to complete", never for "must complete". Work that must happen belongs in the database or a durable queue.

## Code examples

### Handling several errors with `except*`

A group can fail in more than one way at once, so it raises an `ExceptionGroup`. `except*` picks out errors by type, and more than one branch can run.

```python
import asyncio

async def fail(error):
    raise error

async def main():
    try:
        async with asyncio.TaskGroup() as group:
            group.create_task(fail(ValueError("bad price")))
            group.create_task(fail(ConnectionError("stock service down")))
    except* ValueError as group_error:
        print("invalid:", [str(e) for e in group_error.exceptions])
    except* ConnectionError as group_error:
        print("retry later:", [str(e) for e in group_error.exceptions])

asyncio.run(main())
```

```text
invalid: ['bad price']
retry later: ['stock service down']
```

At the edge of a service, convert the group into one domain error. Callers should not need to know that you used tasks inside.

### Partial results: optional parts of a screen

A home screen needs the user, but it can live without recommendations. Handle the optional failure **inside** its own task, so it never reaches the group.

```python
import asyncio

async def get_user():
    await asyncio.sleep(0.01)
    return "Amina"

async def get_recommendations():
    await asyncio.sleep(1)          # today this service is slow
    return ["book"]

async def optional(coro, seconds, default):
    try:
        async with asyncio.timeout(seconds):
            return await coro
    except (TimeoutError, ConnectionError):
        return default

async def home_screen():
    async with asyncio.TaskGroup() as group:
        user = group.create_task(get_user())
        recs = group.create_task(optional(get_recommendations(), 0.03, []))
    return {"user": user.result(), "recommendations": recs.result()}

print(asyncio.run(home_screen()))
# -> {'user': 'Amina', 'recommendations': []}
```

This is clearer than `gather(return_exceptions=True)`, where you must check every item with `isinstance(item, BaseException)` and it is easy to forget one.

Catch only the errors you expect: a `TypeError` is a bug and should be loud. And tell the client that data is missing, for example with a `partial: true` field.

### Results as they arrive

```python
import asyncio

async def search(source, delay):
    await asyncio.sleep(delay)
    return f"3 results from {source}"

async def main():
    tasks = [
        asyncio.create_task(search("archive", 0.05), name="archive"),
        asyncio.create_task(search("cache", 0.01), name="cache"),
    ]
    async for done in asyncio.as_completed(tasks):
        print(done.get_name(), "->", await done)

asyncio.run(main())
```

```text
cache -> 3 results from cache
archive -> 3 results from archive
```

`async for` over `as_completed` needs Python 3.13. It gives you your original task objects, so you know which one finished. In older versions, use a plain `for` and await each item, without knowing which task it was.

### Background tasks that nobody awaits

Sometimes a task really must outlive the function that starts it. Then give it an explicit owner.

```python
import asyncio

class TaskOwner:
    def __init__(self):
        self._tasks = set()

    def start(self, coro, name):
        task = asyncio.create_task(coro, name=name)
        self._tasks.add(task)                 # strong reference
        task.add_done_callback(self._finished)

    def _finished(self, task):
        self._tasks.discard(task)
        if not task.cancelled() and task.exception():
            print(f"{task.get_name()} failed: {task.exception()}")

    async def close(self):
        for task in self._tasks:
            task.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)

async def refresh_cache():
    raise ConnectionError("cache is down")

async def main():
    background = TaskOwner()
    background.start(refresh_cache(), "refresh")
    await asyncio.sleep(0.01)                 # -> refresh failed: cache is down
    await background.close()

asyncio.run(main())
```

In a web app, create this object in the lifespan function and call `close()` at shutdown. If losing the work in a restart is not acceptable, use a real job queue.

### Clean up with a limit

Clean-up code may await. But a clean-up that hangs also makes the shutdown hang, so give it its own short timeout.

```python
import asyncio

class Connection:
    async def close(self):
        await asyncio.sleep(0.01)
        print("connection closed")

async def consume(connection):
    try:
        await asyncio.sleep(60)               # waiting for messages
    finally:
        async with asyncio.timeout(1):
            await connection.close()

async def main():
    task = asyncio.create_task(consume(Connection()))
    await asyncio.sleep(0)
    task.cancel()
    await asyncio.wait([task])                # -> connection closed
    print(task.cancelled())                   # -> True

asyncio.run(main())
```

`asyncio.wait([task])` waits for the end without raising the task's outcome. That is handy after `cancel()`, when you only want to be sure it has stopped.

### Stopping a group early

Sometimes the goal is reached before all tasks are done. Python 3.15 adds `TaskGroup.cancel()`: the group stops its tasks, and the block ends normally, without an exception.

```python
import asyncio

async def first_available(mirrors):
    winner = None

    async def probe(name, delay):
        nonlocal winner
        await asyncio.sleep(delay)      # stands for a health check
        if winner is None:
            winner = name
            group.cancel()              # goal reached, stop the others

    async with asyncio.TaskGroup() as group:
        for name, delay in mirrors.items():
            group.create_task(probe(name, delay))
    return winner

print(asyncio.run(first_available({"slow": 60, "fast": 0.01})))  # -> fast
```

Problem 1 shows a version for older Pythons.

## Pitfalls and interview traps

> [!TRAP]
> **Fire and forget with `asyncio.create_task(send_email())`.** The loop keeps only a weak reference, and nobody sees an error. Store the task, or start it in a group. Ruff rule `RUF006` finds this.

> [!TRAP]
> **"When `gather` raises, the other tasks stop."** They continue without an owner. They may write to the database after your handler has returned an error. Use a `TaskGroup` if all must succeed together.

> [!TRAP]
> **`except BaseException:` or a bare `except:` in a worker loop.** It swallows `CancelledError`, so the worker can't be stopped and the deploy hangs until the process is killed. Catch `Exception` in loops.

> [!TRAP]
> **Sharing one SQLAlchemy `AsyncSession` between tasks of a group.** A session is one conversation on one connection. Two tasks using it at once fail or corrupt its state. Give each task its own session.

> [!TRAP]
> **`finally` in a task that never started.** If you cancel a task before its first turn, its body never runs, and so its `finally` doesn't either. Don't open a resource outside the task and count on the task to close it.

> [!WARNING]
> A `TaskGroup` has no limit. A group with 10,000 `create_task` calls starts 10,000 downloads at once. Use a semaphore or a queue with workers, covered in the asyncio Queues, Locks and Context Variables topic.

## Interview questions

### Q1. What is the difference between awaiting a coroutine and creating a task?

`await coro()` runs the coroutine as part of my own code: I stop until it returns, and nothing in this function runs beside it. `asyncio.create_task(coro())` gives it to the event loop. It starts on a later turn and runs while my code is paused, so I get concurrency.

A task also brings responsibility: I must keep a reference, await it, and decide what happens if it fails or I'm cancelled. So I create tasks only when I really want overlap, and normally inside a `TaskGroup`, which does that work for me. Three independent network calls: yes. Three quick steps that need each other: just await them.

### Q2. Why must you keep a reference to a task?

Because the event loop holds only a weak reference to it. If my code holds none, the garbage collector may destroy the task while it is waiting, and the work silently stops. Python logs "Task was destroyed but it is pending!", but nothing raises.

It depends on when the collector runs, so it works in tests and fails sometimes in production. The simplest fix is a `TaskGroup`. For background work that outlives the function, I keep tasks in a set, remove them with `add_done_callback`, and log their exceptions in the same callback.

### Q3. Compare `gather` and `TaskGroup`.

Both run things concurrently and give me all the results. The difference is failure. With `gather`, the first exception is raised to me and the other tasks **keep running** with no owner. With `TaskGroup`, the others are cancelled, the group waits for them to stop, and then raises an `ExceptionGroup` with all the errors.

So I use `TaskGroup` by default (Python 3.11 and later). `gather` is still fine when I want a list of results in order and can accept partial failure, with `return_exceptions=True`. One behaviour is the same in both: if the caller is cancelled, the children are cancelled as well.

### Q4. What does this print?

```python
import asyncio

async def job(name, delay, fail=False):
    try:
        await asyncio.sleep(delay)
        if fail:
            raise RuntimeError(name)
        print(name, "ok")
    finally:
        print(name, "cleanup")

async def main():
    try:
        async with asyncio.TaskGroup() as group:
            group.create_task(job("A", 0.01))
            group.create_task(job("B", 0.02, fail=True))
            group.create_task(job("C", 0.30))
        print("after group")
    except* RuntimeError:
        print("handled")

asyncio.run(main())
```

```text
A ok
A cleanup
B cleanup
C cleanup
handled
```

A finishes normally. B fails, so the group cancels C, which is still sleeping. C's `finally` runs, but not its `print(name, "ok")`. Only when C has stopped does the group raise, so `after group` is skipped and `handled` comes last. The order "cleanup, then handled" is guaranteed: that is structured concurrency.

### Q5. How does cancellation work in asyncio?

`task.cancel()` is a request. It schedules a `CancelledError` to be raised inside the task at the `await` where it is paused. The exception goes up through the code, so `finally` blocks and context managers release their resources. When it leaves the coroutine, the task is marked as cancelled.

Two results follow. First, cancellation needs a real pause, so CPU work or a blocking call can't be cancelled until it returns to the loop. Second, the task can refuse by catching the exception. That is why library and application code must let it pass. After calling `cancel()`, I also await the task, because it is not finished until its clean-up is done.

### Q6. Why is `CancelledError` a `BaseException`?

So that ordinary error handling doesn't catch it by accident. Much code says `except Exception:` to log and continue, or to retry. If cancellation were a normal `Exception`, a retry loop would treat "please stop" as a temporary failure and try again. Until Python 3.7 that was the case, and it caused exactly those bugs.

In practice I catch `Exception` in worker loops, use `finally` for clean-up, and if I must catch `CancelledError`, I re-raise it.

### Q7. What is wrong with this worker?

```python
async def worker(queue):
    while True:
        try:
            message = await queue.get()
            await handle(message)
        except:
            logger.exception("message failed")
```

The bare `except:` also catches `CancelledError`. When the service shuts down and cancels the worker, the worker logs an error and goes back to `queue.get()`. The shutdown waits forever, until the platform sends SIGKILL, and then other work is lost as well.

The fix is `except Exception:`, so cancellation passes through. I would also narrow the `try` to the `handle` call, because an error from `queue.get()` is not a failed message. And I'd decide what happens to the failed message: retry it, or move it to a dead-letter queue. Only logging it means losing it.

### Q8. How do you put a time limit on an operation?

With `async with asyncio.timeout(seconds):` around the block, and `except TimeoutError` outside it. It covers everything in the block, for example getting a connection, sending the request and reading the body. Internally it cancels the current task at the deadline and converts that cancellation into `TimeoutError`.

I also set the client's own timeouts, such as HTTPX connect and read timeouts, because they give better error messages. The outer one is the total budget. In a chain of services I like one deadline for the whole request, so three steps with 5 seconds each can't add up to 15. And I remember that it can't stop blocking code or a query that is already running in Postgres. For that I set `statement_timeout`.

### Q9. What is structured concurrency, and how does Python compare with Swift?

It means that concurrent work has a clear scope. Children start inside a block, and the block can't end until they are done, failed or cancelled. So there are no leaked tasks, errors go to the parent, and cancelling the parent cancels the children.

`TaskGroup` gives this in Python from version 3.11. Swift built it into the language with `async let` and task groups, and Swift's compiler also checks data races, which Python doesn't. The cancellation style differs too. Swift sets a flag and the code checks it. Python throws an exception into the paused `await`. Also, a failing child in Python cancels its siblings immediately. In a Swift throwing group, that happens when the error leaves the group's body.

### Q10. A client asks for a report, then goes away. Should the work stop?

For a read, I'd like it to stop, because that saves database time and money. For a write, I want it to finish or roll back completely, never stop halfway.

FastAPI doesn't stop a normal endpoint by itself: the handler runs to the end and the answer is thrown away. Only a streaming response stops early when the client disconnects. For a long read I check `await request.is_disconnected()` between steps.

For writes, a transaction protects me. If a cancellation arrives before the commit, the `async with session.begin()` block rolls back. The difficult part is an outside effect such as a payment: if I'm cancelled after sending the request, I don't know whether it happened. So I store the intention first, use an idempotency key, and let a retry or a worker complete it. I treat a cancellation like a crash at that line, and ask whether the data would still be correct.

### Q11. How do you shut down a service that has running tasks?

In order. On SIGTERM I stop taking new work: the server stops accepting connections, and consumers stop reading messages. Then I give running work a limited time to finish, for example 20 seconds. After that I cancel what is left and await it, so the `finally` blocks run. Last I close shared resources, such as the database pool and HTTP clients.

The time must be shorter than the platform's kill timeout, which is 30 seconds by default in Kubernetes. Uvicorn has `--timeout-graceful-shutdown` for the HTTP part. My own background tasks belong to the lifespan function. And since a hard kill is always possible, jobs have to be idempotent anyway.

> [!SENIOR]
> Don't stop at "cancel the tasks". Name the budget (graceful time below the platform's kill timeout), the order (stop intake, drain, cancel, close pools), and what protects you when all of that fails (idempotent jobs and a durable queue).

### Q12. After adding a `TaskGroup` to an endpoint, the service hits "too many connections" at peak. Why?

The concurrency multiplied. Before, each request used one connection at a time. Now it runs five queries in five tasks, each with its own session, so 40 concurrent requests want 200 connections. The pool runs out, requests wait for a connection, and latency gets **worse** than in the sequential version.

I would check the pool wait time to confirm it. Then I'd go back to one session with sequential queries, or load the data in fewer queries. Five small queries on one connection usually take a few milliseconds. I keep the group for calls to other services, where the waiting time is large. And I limit those per process with a semaphore, because the other service has limits too.

### Q13. How do you introduce structured concurrency into a codebase full of `create_task` and `gather`?

Step by step, starting where it hurts. First I turn on Ruff's `RUF006`, so no new unowned tasks appear, and send unhandled task exceptions to our error tracker with a loop exception handler. That shows how many errors we were losing.

Then I sort the existing calls. If all results are needed, `gather` becomes a `TaskGroup`. This changes behaviour: siblings are now cancelled and the error type is an `ExceptionGroup`, so I check the `except` blocks and add a failure test. If the results are optional, the error handling moves into the task. Fire-and-forget tasks go to an owner created in the lifespan, or to the job queue when losing them is not acceptable. I write that rule down for code review, because the decision matters more than the syntax.

> [!SENIOR]
> Point out the hidden break: callers with `except ValueError` stop matching when the error arrives inside an `ExceptionGroup`. Unwrapping it at the boundary of the function lets you migrate one function at a time without touching its callers.

## Problem solving

### Problem 1: The first good answer wins

Three mirrors hold the same file. Ask all of them and return the first **successful** answer. Cancel the others and wait until they have stopped. If all fail, raise the errors. It must work on Python 3.13.

#### Solution

```python
import asyncio

async def first_success(coros):
    tasks = [asyncio.create_task(c) for c in coros]
    errors = []
    try:
        async for task in asyncio.as_completed(tasks):
            try:
                return await task
            except Exception as error:
                errors.append(error)
        raise ExceptionGroup("all mirrors failed", errors)
    finally:
        for task in tasks:
            task.cancel()          # does nothing if it is already done
        await asyncio.gather(*tasks, return_exceptions=True)
```

Now test it with one fast failure, one good answer and one slow mirror:

```python
async def mirror(name, delay, ok=True):
    try:
        await asyncio.sleep(delay)
    except asyncio.CancelledError:
        print(name, "cancelled")
        raise
    if not ok:
        raise ConnectionError(name)
    return f"file from {name}"

async def main():
    print(await first_success([
        mirror("fast-broken", 0.01, ok=False),
        mirror("good", 0.03),
        mirror("slow", 5),
    ]))

asyncio.run(main())
```

```text
slow cancelled
file from good
```

Points to say out loud:

- The `finally` block runs on success, on failure and when the **caller** is cancelled, so no task is ever left behind.
- The `gather` in `finally` waits for the clean-up of the losers. `return_exceptions=True` collects their `CancelledError`.
- `except Exception` doesn't catch our own cancellation, so the function can still be stopped.
- This multiplies load on the mirrors. A real system often starts the second request only after a short delay (a "hedged request").

### Problem 2: One deadline for three steps

`checkout` calls three services in order. Each has its own 2 second timeout, but the client gives up after 3 seconds in total. Users see a failure, and then the order goes through. Fix the time handling, and say what is still open.

```python
async def checkout(cart):
    async with asyncio.timeout(2):
        await reserve_stock(cart)
    async with asyncio.timeout(2):
        payment = await charge_card(cart)
    async with asyncio.timeout(2):
        return await create_order(cart, payment)
```

#### Solution

Use one budget, below the client's limit, for the whole operation.

```python
import asyncio

async def step(name, seconds):
    await asyncio.sleep(seconds)
    print(name, "done")

async def checkout(budget):
    try:
        async with asyncio.timeout(budget):
            await step("reserve", 0.02)
            await step("charge", 0.02)
            await step("order", 5)
    except TimeoutError:
        print("out of time, start recovery")

asyncio.run(checkout(0.2))
```

```text
reserve done
charge done
out of time, start recovery
```

The user now gets a clear answer in time. But look at the output: the card was charged and there is no order. A timeout only stops **our waiting**. It can't undo what other systems did.

So the full fix is in the design:

1. Save the order as `pending` in our database first.
2. Charge with an idempotency key based on the order id, so a retry never charges twice.
3. If time runs out, answer "we are processing your order" and let a worker finish or refund it.

## Recap

- A task needs an owner: someone who keeps it, awaits it and handles its error.
- `TaskGroup` is the default. When the block ends, nothing is still running.
- `gather` raises the first error but leaves the other tasks running.
- `cancel()` is a request. `CancelledError` is raised at the task's current `await`.
- `CancelledError` is a `BaseException`. Clean up in `finally`, and always re-raise it.
- `asyncio.timeout()` cancels your block and raises `TimeoutError` outside it. It can't stop blocking code.
- `shield` protects the inner task only, and not from a restart.
- Treat a cancellation like a crash at that line: transactions and idempotency keep the data correct.
- `TaskGroup.cancel()` in Python 3.15 ends a group early without an exception.
