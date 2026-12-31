---
title: Decorators
summary: "What the @ line really does, how to write decorators with arguments, for async code and with correct types, and the mistakes that break FastAPI routes."
level: core
tags: [python, decorators, closures, typing]
checked: 2026-12-23
---

## Overview

A trainee with read-only access deletes a project by mistake, and the API answers `204`. The developer can't believe it, because the admin check is right there above the endpoint:

```python
@require_admin
@app.delete("/projects/{project_id}", status_code=204)
async def delete_project(project_id: int, user: CurrentUser) -> None:
    await projects.delete(project_id)
```

The check even has a passing test, which calls `delete_project` directly. Requests take another way. `@app.delete` ran first and stored the function without the check. `@require_admin` then wrapped it, too late for FastAPI to see. Swapping the two lines closes the hole.

A **decorator** is a function that takes a function and returns a function, usually a wrapped one that does something extra. The `@name` line above a `def` is short syntax for calling it.

You use decorators from the first day of FastAPI (`@app.get("/")`), dataclasses (`@dataclass`) and pytest (`@pytest.fixture`). They suit behaviour that repeats around many functions: timing, retries, caching, permission checks, registration.

"Write a retry decorator" is one of the most common live tasks in Python interviews. It tests closures, `*args` and `**kwargs`, import time against call time, and today also async and typing.

## How it works under the hood

### The @ line is an assignment

A function in Python is an ordinary object. You can pass it to another function and store the result under any name. These two versions do the same thing:

```python
def shout(func):
    def wrapper(name):
        return func(name).upper()     # call the original, change the result
    return wrapper

@shout
def greet(name):
    return f"hello {name}"

def bye(name):
    return f"bye {name}"
bye = shout(bye)                      # exactly what @shout does

print(greet("sara"))    # -> HELLO SARA
print(bye("sara"))      # -> BYE SARA
```

After decoration, the name `greet` points to `wrapper`. The original function still exists, but only `wrapper` can reach it, through its closure. A **closure** is a function that remembers variables from the function that created it. Here it remembers `func`.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** Kotlin and Dart annotations (`@Composable`, `@override`) are only notes for a compiler or a tool. A Python decorator is **code that runs** and can replace the function. The nearest thing you know is a higher-order function, such as Kotlin's `fun <T> timed(block: () -> T): T`.

### Two moments: decoration and call

```python
def trace(func):
    print("decorating", func.__name__)       # once, when the def runs
    def wrapper(*args, **kwargs):
        print("calling", func.__name__)      # on every call
        return func(*args, **kwargs)
    return wrapper

@trace
def pay(amount):
    return amount

print("module loaded")
print(pay(10))
```

```text
decorating pay
module loaded
calling pay
10
```

The outer part runs when Python executes the `def` statement. For a function at the top of a module that means **import time**. The inner part runs on each call.

This is why FastAPI knows all your routes before the first request. It is also why slow work in the outer part slows down every import of that module.

`*args, **kwargs` means "accept any arguments and pass them on". Without it, the decorator fits only functions with one exact signature.

### functools.wraps keeps the identity

The wrapper is a new function, so it has its own name, docstring and signature. `functools.wraps(func)` copies these from the original.

```python
import functools
import inspect

def plain(func):
    def wrapper(*args, **kwargs):
        return func(*args, **kwargs)
    return wrapper

def careful(func):
    @functools.wraps(func)
    def wrapper(*args, **kwargs):
        return func(*args, **kwargs)
    return wrapper

@plain
def a(user_id: int): ...

@careful
def b(user_id: int): ...

print(a.__name__, inspect.signature(a))    # -> wrapper (*args, **kwargs)
print(b.__name__, inspect.signature(b))    # -> b (user_id: int)
```

`wraps` also stores the original function in `__wrapped__`. That is how `inspect.signature` finds the real parameters.

This is not cosmetic. FastAPI reads the signature to know what your endpoint needs. We will see it break below.

### A decorator with arguments needs one more level

`@retry(times=3)` is a **call** that happens first. Its result must be a decorator. So you write three levels:

```python
import functools

def repeat(times: int):                      # 1. takes the settings
    def decorator(func):                     # 2. takes the function
        @functools.wraps(func)
        def wrapper(*args, **kwargs):        # 3. runs on each call
            return [func(*args, **kwargs) for _ in range(times)]
        return wrapper
    return decorator

@repeat(times=2)                  # the same as: ping = repeat(times=2)(ping)
def ping():
    return "pong"

print(ping())       # -> ['pong', 'pong']
```

To write this without getting lost, start from the inside. First write the wrapper, then the function around it, then add the settings level.

### Stacked decorators: apply from the bottom, run from the top

```python
@outer
@inner
def handler(): ...

# the same as
handler = outer(inner(handler))
```

The decorator closest to the function is applied first. When you call the function, the call enters through the **top** decorator.

```mermaid
flowchart TD
  A["Call handler"] --> B["outer: code before"]
  B --> C["inner: code before"]
  C --> D["original function"]
  D --> E["inner: code after"]
  E --> F["outer: code after"]
```

Order changes meaning. With `@timed` above `@retry`, you measure the total time of all attempts. With `@timed` below, you measure each attempt.

### Classes on both sides

A decorator can receive a **class**. It gets the finished class and usually returns the same one, changed. `@dataclass` works this way: it reads the annotations, adds `__init__`, `__repr__` and `__eq__`, and returns your class.

A decorator can also **be** a class. Any object with `__call__` can be called like a function. This is handy when the decorator holds state that you want to read later:

```python
import functools

class CountCalls:
    def __init__(self, func):
        functools.update_wrapper(self, func)    # wraps, for an instance
        self.func = func
        self.calls = 0

    def __call__(self, *args, **kwargs):
        self.calls += 1
        return self.func(*args, **kwargs)

@CountCalls
def ping():
    return "pong"

ping()
ping()
print(ping.calls)       # -> 2
```

## Code examples

### Timing, with correct types

Without types, a decorator hides the signature from your editor and type checker. `ParamSpec` fixes this. In `[**P, R]`, `P` stands for "all parameters of the function" and `R` for its return type.

```python
import functools
import time
from collections.abc import Callable

def timed[**P, R](func: Callable[P, R]) -> Callable[P, R]:
    @functools.wraps(func)
    def wrapper(*args: P.args, **kwargs: P.kwargs) -> R:
        start = time.perf_counter()
        try:
            return func(*args, **kwargs)
        finally:                           # also runs when func raises
            ms = (time.perf_counter() - start) * 1000
            if ms > 20:
                print("slow call:", func.__name__)
    return wrapper

@timed
def build_report(year: int) -> str:
    time.sleep(0.03)
    return f"report {year}"

print(build_report(2026))
```

```text
slow call: build_report
report 2026
```

Now `build_report("2026")` is an error in mypy or pyright, as it should be. The `[**P, R]` syntax needs Python 3.12 or newer.

### Retry with backoff and jitter

**Backoff** means waiting longer after each failure. **Jitter** means adding randomness, so that many clients don't all retry at the same moment.

```python
import functools
import random
import time

def retry(
    *exceptions: type[Exception],
    attempts: int = 3,
    base_delay: float = 0.1,
    sleep=time.sleep,               # tests can replace it
):
    def decorator(func):
        @functools.wraps(func)
        def wrapper(*args, **kwargs):
            for attempt in range(1, attempts + 1):
                try:
                    return func(*args, **kwargs)
                except exceptions:
                    if attempt == attempts:
                        raise                     # keep the original error
                    limit = base_delay * 2 ** (attempt - 1)
                    sleep(random.uniform(0, limit))
        return wrapper
    return decorator
```

```python
tries = 0

@retry(ConnectionError, attempts=3, sleep=lambda seconds: None)
def fetch_price():
    global tries
    tries += 1
    if tries < 3:
        raise ConnectionError("network down")
    return 42

print(fetch_price(), "after", tries, "tries")     # -> 42 after 3 tries
```

Three details show experience. The caller chooses which exceptions are worth a retry. The last failure is raised again, not swallowed. And `sleep` can be replaced, so the test takes no time.

### One decorator for sync and async functions

Calling an `async def` function only creates a coroutine object; the body runs when it is awaited. So a sync wrapper finishes **before** the work starts. An async function needs an async wrapper.

```python
import asyncio
import functools
import inspect

def logged(func):
    if inspect.iscoroutinefunction(func):
        @functools.wraps(func)
        async def wrapper(*args, **kwargs):
            print("start", func.__name__)
            try:
                return await func(*args, **kwargs)
            finally:
                print("end", func.__name__)
    else:
        @functools.wraps(func)
        def wrapper(*args, **kwargs):
            print("start", func.__name__)
            try:
                return func(*args, **kwargs)
            finally:
                print("end", func.__name__)
    return wrapper

@logged
async def load_user():
    await asyncio.sleep(0.01)
    print("loading")

asyncio.run(load_user())
```

```text
start load_user
loading
end load_user
```

The check happens once, at decoration time. The repeated code is the price; a context manager used in both branches makes it shorter (covered in the Context Managers topic). Use `inspect.iscoroutinefunction`, because the `asyncio` version is deprecated since 3.14.

### Registration: return the function unchanged

A decorator doesn't have to wrap. It can write the function down somewhere and return it as it is. Web routes, pytest fixtures and Celery tasks are built on this idea.

```python
from collections.abc import Callable

HANDLERS: dict[str, Callable[[dict], str]] = {}

def on(event: str):
    def decorator(func):
        if event in HANDLERS:
            raise ValueError(f"two handlers for {event}")
        HANDLERS[event] = func
        return func                 # the same function, not a wrapper
    return decorator

@on("trip.finished")
def send_receipt(data: dict) -> str:
    return f"receipt for trip {data['id']}"

print(HANDLERS["trip.finished"]({"id": 7}))    # -> receipt for trip 7
```

The weak point: the handler is registered only if its module is **imported**. "My task is not registered" is nearly always a missing import.

### Your decorator on a FastAPI route

Two rules: use `wraps`, and put your decorator **below** the route decorator.

```python
import functools
from fastapi import FastAPI
from fastapi.testclient import TestClient

app = FastAPI()

def audited(func):
    @functools.wraps(func)
    async def wrapper(*args, **kwargs):
        print("audit:", kwargs)
        return await func(*args, **kwargs)
    return wrapper

@app.get("/right/{trip_id}")
@audited
async def right(trip_id: int):
    return trip_id

@audited                         # wrong: the route is already registered
@app.get("/wrong/{trip_id}")
async def wrong(trip_id: int):
    return trip_id

client = TestClient(app)
print(client.get("/right/5").json())
print(client.get("/wrong/5").json())
```

```text
audit: {'trip_id': 5}
5
5
```

`@app.get` stores the function it receives and returns it. In the second route it stored the original, so requests never pass through `audited`. If the decorator checked permissions, that endpoint would be open, with no error anywhere.

If you forget `wraps`, FastAPI sees parameters called `args` and `kwargs`. It then expects them as query parameters and answers every request with 422.

## Pitfalls and interview traps

> [!TRAP]
> **Forgetting to return.** If the wrapper calls `func(...)` without `return`, every decorated function gives `None`. If the decorator forgets `return wrapper`, the function name itself becomes `None`, and the call fails with `'NoneType' object is not callable`.

> [!TRAP]
> **A sync wrapper around an async function.** Timing shows nearly 0 ms, and `try/except` in the wrapper catches nothing, because the coroutine has not run yet.

> [!TRAP]
> **Missing brackets.** `@retry` instead of `@retry()` passes your function as the first setting. The error then appears at call time, far from the real mistake.

> [!TRAP]
> **State shared by everyone.** A variable in the closure is shared by all calls, all threads and all users in the process. With four worker processes there are four separate copies, so an in-memory rate limit of 10 becomes about 40.

> [!TRAP]
> **Catching too much.** A wrapper with `except Exception: return None` turns every bug into a missing value. Catch named exceptions, and log or raise the rest.

> [!WARNING]
> A class-based decorator with only `__call__` does not work on methods: `self` is not passed. Use a function, or add `__get__` (covered in the Descriptors, Properties and Metaclasses topic).

## Interview questions

### Q1. What is a decorator?

It is a callable that takes a function or class and returns something to put in its place, usually a wrapper with extra behaviour. `@timed` above `def f` means `f = timed(f)`. There is no other magic.

It works because functions are objects and because an inner function remembers the variables around it. The wrapper remembers the original function and calls it.

I use decorators for behaviour that is separate from the business logic and repeats: timing, retries, caching, registration. In FastAPI, `@app.get` registers the function as a route and returns it unchanged. So a decorator doesn't always wrap.

### Q2. Why should you use functools.wraps?

Without it, the decorated function looks like the wrapper. Its name is `wrapper`, its docstring is gone, and its signature is `(*args, **kwargs)`. Logs, tracebacks and generated documentation become useless.

Some tools don't only display this data, they depend on it. FastAPI reads the signature to find path, query and body parameters. pytest reads it to find fixtures.

`wraps` copies the name, qualified name, module, docstring and annotations, updates the wrapper's `__dict__`, and sets `__wrapped__` to the original. Through `__wrapped__`, `inspect.signature` finds the real parameters, and a test can reach the undecorated function.

### Q3. When does the code in a decorator run?

There are two moments. The decorator body runs once, when Python executes the `def` or `class` statement. For top-level functions that is during import. The wrapper body runs on each call.

This has practical results. Reading configuration or opening a connection in the decorator body happens at import, even in tests that never use the function. And if a setting is read there, changing the environment variable later has no effect.

So I keep the outer part small: check the arguments, maybe register the function. Everything that depends on the environment goes inside the wrapper.

### Q4. What does this print?

```python
def mark(label):
    print("make", label)
    def decorator(func):
        print("apply", label)
        def wrapper():
            print("enter", label)
            func()
        return wrapper
    return decorator

@mark("A")
@mark("B")
def task():
    print("task")

task()
```

```text
make A
make B
apply B
apply A
enter A
enter B
task
```

The expressions after `@` are evaluated from top to bottom, so "make A" is first. The resulting decorators are applied from bottom to top: `mark("A")(mark("B")(task))`. At call time the outermost wrapper runs first, and that is A.

### Q5. How do you write a decorator that takes arguments?

I add one more level. The outer function takes the settings and returns a decorator. The decorator takes the function and returns the wrapper. The wrapper runs on each call and can see both the settings and the function through closures.

`@retry(times=3)` first calls `retry(times=3)`, and then calls the result with the function.

I make settings keyword-only, so that `@retry(3, 0.5)` can't be misread. If I want both `@retry` and `@retry(times=3)` to work, I check whether the first argument is a function. That is what `@dataclass` does. For a team, one clear form is often better than supporting both.

### Q6. What is wrong with this decorator?

```python
import asyncio

def safe(func):
    def wrapper(*args, **kwargs):
        try:
            return func(*args, **kwargs)
        except ValueError:
            return "default"
    return wrapper

@safe
async def load():
    raise ValueError("bad data")

try:
    print(asyncio.run(load()))
except ValueError as error:
    print("escaped:", error)      # -> escaped: bad data
```

`load` is an async function. Calling it inside the `try` only creates a coroutine, and no line of the body runs, so nothing can fail there. The wrapper returns the coroutine, and the error appears later, when someone awaits it outside the `try`.

The fix is an `async def wrapper` with `return await func(...)`. The `await` inside the `try` is the important part: `return func(...)` in an async wrapper would have the same bug. Also `wraps` is missing.

### Q7. How would you type a decorator?

With `ParamSpec` for the parameters and a type variable for the return type: `def timed[**P, R](func: Callable[P, R]) -> Callable[P, R]`. The wrapper uses `*args: P.args, **kwargs: P.kwargs` and returns `R`. Now the checker sees the same signature as before decoration.

For async functions the input is `Callable[P, Awaitable[R]]`, and the wrapper is `async def` returning `R`.

If the decorator adds an argument to the front, `Concatenate[Request, P]` describes that. The bad version is `Callable[..., Any]`: it switches off type checking for every decorated function, and in a large codebase that hides real errors.

### Q8. How can a decorator keep state between calls?

There are three ways. A variable in the closure with `nonlocal`, a mutable object in the closure such as a dictionary, or a class whose instance replaces the function. I choose the class when other code must read the state, for example `func.calls`. An attribute on the wrapper, like `cache_clear` on `lru_cache`, is another good way.

Then I think about scope. The state lives in one process. Threads share it, so `count += 1` needs a lock. Other worker processes don't see it. After a deploy it is empty.

So a counter for debugging is fine there. A rate limit or a cache that must agree between servers belongs in Redis.

### Q9. Decorator, dependency or middleware: how do you choose in FastAPI?

Middleware wraps **every** request and works at HTTP level. I use it for request ids, access logs and CORS.

A dependency, `Depends(...)`, is for one route or router. It can read the request, return a value to the endpoint, appear in the OpenAPI schema, and be replaced in tests with `dependency_overrides`. So authentication, permissions and the database session are dependencies.

My own decorators are for functions that know nothing about HTTP: a service method that needs a retry, timing or a cache. A permission decorator on a route is a common habit from Flask. In FastAPI it has no direct access to the request, it is harder to override in tests, and the wrong order silently switches it off.

### Q10. Why does a class-based decorator fail on a method?

```python
class Logged:
    def __init__(self, func):
        self.func = func

    def __call__(self, *args):
        return self.func(*args)

class Trip:
    @Logged
    def finish(self):
        return "finished"

Trip().finish()      # TypeError: missing 1 required positional argument: 'self'
```

A normal function in a class becomes a bound method when you read it from an instance, because functions have a `__get__` method. `Logged` has no `__get__`, so Python gives back the plain object and nobody passes `self`.

I would use a function-based decorator, since its wrapper is a real function and binds correctly. If I need a class, I add `__get__` that returns `functools.partial(self, instance)`, or `self` when `instance` is `None`.

### Q11. How do you combine decorators with property, classmethod and staticmethod?

Put `@property`, `@classmethod` or `@staticmethod` at the top and your own decorator directly above the `def`. Then your decorator receives a normal function.

In the other order it receives a `property` or `classmethod` object, which is not a normal function. Calling a `property` object is a `TypeError`.

For abstract methods the rule is the same: `@abstractmethod` goes innermost, right above the `def`, for example `@property` over `@abstractmethod`.

This is the general way to think about stacking: each decorator gets what the one below it returned, so ask what type that is.

### Q12. How do you test decorated code?

I test the two parts separately. The decorator gets its own tests with small fake functions: does it retry the right number of times, pass arguments through, raise the last error, keep the name? Time is a parameter, so tests never sleep.

For the decorated function, I normally test it with the decorator, because that is what production runs. If the decorator is in the way, `func.__wrapped__` gives the original.

What I avoid is patching a decorator with `mock.patch`. It was applied at import, so patching it later changes nothing. If tests need to switch the behaviour off, the wrapper should read a setting at call time.

### Q13. After a payment provider was slow for ten minutes, your service went down too. The code uses a retry decorator everywhere. What happened?

Most likely a **retry storm**. Each call waited for its timeout and then tried twice more, so we sent three times the traffic to a service that was already struggling. Our workers were all busy waiting, so healthy endpoints failed too. If two layers both retried three times, one request became nine.

I would limit the damage first: turn retries down with configuration. Then I fix the design. Retry in one layer only, use short timeouts, exponential backoff with jitter, and a total time limit. Retry only errors that can heal, such as timeouts and 503, never a 400.

> [!SENIOR]
> The payment part needs its own answer. A timeout doesn't mean the charge failed. So a retried `POST` must carry an idempotency key, or the customer pays twice. I would also add a circuit breaker, and make the decorator require an explicit list of exceptions, so nobody can retry "everything" by accident.

### Q14. When are decorators the wrong tool?

When they hide something the reader must know. A function with five decorators can open a transaction, retry, cache, check permissions and swallow errors, and none of that is visible in the body. Debugging means reading six files, and the order matters as well.

I use a decorator when the behaviour is general and the function would be correct without it. If the function **needs** the behaviour, such as a transaction, I prefer an explicit `with` block or a parameter, because it shows the exact scope.

> [!SENIOR]
> In a team I would set a few rules: at most two or three decorators per function, always `wraps` and `ParamSpec`, no I/O at import time, and no decorator that changes the return type without saying so in its name. A shared, tested set in one module is better than each developer writing another retry.

## Problem solving

### Problem 1: A decorator that works with and without brackets

Write `logged` so that both `@logged` and `@logged(level="DEBUG")` work. Keep the function's name.

#### Solution

With `@logged`, Python passes the function as the first positional argument. With `@logged(level=...)`, there is no positional argument, so the call must return a decorator.

```python
import functools

def logged(func=None, /, *, level: str = "INFO"):
    def decorator(target):
        @functools.wraps(target)
        def wrapper(*args, **kwargs):
            print(level, target.__name__)
            return target(*args, **kwargs)
        return wrapper

    if func is None:              # used as @logged(level=...)
        return decorator
    return decorator(func)        # used as @logged

@logged
def start(): ...

@logged(level="DEBUG")
def stop(): ...

start()     # -> INFO start
stop()      # -> DEBUG stop
```

`/` makes `func` positional-only and `*` makes `level` keyword-only. So `@logged("DEBUG")` can only fail: a string would be taken as the function. A clear extra check, `if not callable(func)`, gives a better message.

### Problem 2: A cache with an expiry time

Write `ttl_cache(seconds)`. It remembers results for a limited time ("time to live"). It must be safe with several threads, and testable without sleeping. Say what is still missing for production.

#### Solution

```python
import functools
import threading
import time

def ttl_cache(seconds: float, *, clock=time.monotonic):
    def decorator(func):
        store: dict[tuple, tuple[float, object]] = {}
        lock = threading.Lock()

        @functools.wraps(func)
        def wrapper(*args):
            now = clock()
            with lock:
                if args in store and store[args][0] > now:
                    return store[args][1]
            value = func(*args)               # outside the lock
            with lock:
                store[args] = (now + seconds, value)
            return value

        wrapper.cache_clear = store.clear
        return wrapper
    return decorator
```

The test controls the clock:

```python
now = 0.0

@ttl_cache(30, clock=lambda: now)
def rate(currency: str) -> str:
    print("loading", currency)
    return f"{currency} rate"

rate("EUR"); rate("EUR")
now = 31.0
print(rate("EUR"))
```

```text
loading EUR
loading EUR
EUR rate
```

We use `time.monotonic`, because the wall clock can jump. The function runs outside the lock, so one slow call doesn't block calls for other keys.

What is missing: there is no size limit, so memory grows with the number of keys. Two threads that miss at the same moment both do the work. It doesn't support keyword arguments or async functions. And each process has its own copy, so with several workers users may see different values for up to 30 seconds.

## Recap

- `@d` above `def f` means `f = d(f)`. Everything else follows from that.
- The decorator body runs once, usually at import. The wrapper runs on each call.
- Always use `functools.wraps`; FastAPI and pytest read the signature.
- Arguments need a third level: settings, function, call.
- Stacked decorators are applied from the bottom and entered from the top.
- Async functions need an async wrapper with `await` inside the `try`.
- Put your decorator below `@app.get`, or it is silently skipped.
- Type with `[**P, R]` and `Callable[P, R]`, never `Callable[..., Any]`.
- State in a decorator belongs to one process. Shared limits and caches go to Redis.
- Retry named errors only, in one layer, with backoff, jitter and an idempotency key.
