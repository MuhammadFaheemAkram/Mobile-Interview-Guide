---
title: Exceptions and Error Handling
summary: "How exceptions travel through Python code, when to catch, translate or let them go, and how to design errors for a service that must be debugged at 3 a.m."
level: core
tags: [python, exceptions, error-handling, logging]
checked: 2026-12-23
---

## Overview

An **exception** is an object that says "I can't continue". When code raises one, Python stops the normal flow and walks back through the calling functions until it finds a handler. If there is none, the program (or the request) fails with a traceback.

Python uses exceptions for more than disasters. A missing dict key, a bad number and the end of a loop are all exceptions. So a good Python engineer is not someone who avoids them. It is someone who knows **which to catch, where, and what to do next**.

Interviewers ask because error handling separates tutorial code from production code. They look for three things: precise `except` clauses, errors that keep their original cause, and one clear place where errors become an HTTP response or a log line.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** Python exceptions are unchecked, like Kotlin and Dart. No `throws` in the signature and no `try` at the call site, so you must read the docs or the source. Also, bugs that would crash a Swift app (a wrong index, a call on `None`) are ordinary exceptions here. A broad `except` can catch, and hide, your own bugs.

## How it works under the hood

### What happens when you raise

`raise ValueError("bad age")` creates an object and starts **unwinding**: Python leaves the current function, then its caller, and so on. At each level it checks for a matching `except`. It runs `finally` blocks and closes `with` blocks on the way out.

The object collects a **traceback** as it travels: the list of files, lines and functions it passed through. That is why an exception is more useful than returning `None`.

```mermaid
flowchart TD
  A["Exception raised"] --> B{"Matching except here?"}
  B -->|yes| C["Run the handler"]
  B -->|no| D["Run finally, leave function"]
  D --> E{"Is there a caller?"}
  E -->|yes| B
  E -->|no| F["Print traceback, exit"]
```

A `try` block is nearly free when nothing goes wrong. Since Python 3.11, handlers live in a side table that the interpreter reads only when an exception happens. Raising is the slow part: Python must create the object, search the table and record the traceback.

### The hierarchy

Exceptions are classes. An `except` clause matches the named class **and all its subclasses**, so the family tree matters:

```text
BaseException
 |- SystemExit, KeyboardInterrupt, GeneratorExit
 |- asyncio.CancelledError
 |- Exception
     |- ValueError        right type, bad value (JSONDecodeError)
     |- TypeError         wrong type
     |- AttributeError    no such attribute
     |- LookupError       KeyError, IndexError
     |- RuntimeError      NotImplementedError, RecursionError
     |- OSError           FileNotFoundError, TimeoutError,
                          ConnectionError
```

The first two lines sit outside `Exception` on purpose. They mean "stop this program" or "stop this task". `except Exception` lets them pass, which is what you want. A bare `except:` catches them too, and then Ctrl+C or a task cancellation stops working.

### The four parts of `try`

```python
def parse(text: str) -> int | None:
    try:
        number = int(text)          # only the risky line
    except ValueError:
        print("bad input")
        return None
    else:
        print("parsed")             # runs only if try succeeded
        return number * 2
    finally:
        print("done")               # always runs

print(parse("21"))
print(parse("x"))
```

```text
parsed
done
42
bad input
done
None
```

- `try`: the line that may fail, and little else.
- `except`: what to do about a specific failure.
- `else`: code that needs the result, but whose own errors should *not* be caught here.
- `finally`: clean-up, whatever happened. For files, locks and transactions, a `with` block is usually better.

Notice that `finally` runs before the function really returns.

To catch several types, use a tuple: `except (ValueError, KeyError) as error:`. Since 3.14 you may drop the parentheses when there is no `as`.

### Chaining: cause and context

A low-level error is often meaningless to the caller. You **translate** it into your own type and keep the original with `from`:

```python
class ConfigError(Exception):
    pass

def read_port(settings: dict) -> int:
    try:
        return int(settings["port"])
    except (KeyError, ValueError) as error:
        raise ConfigError("port is missing or not a number") from error

try:
    read_port({"port": "80a"})
except ConfigError as error:
    print(error)                           # -> port is missing or not a number
    print(type(error.__cause__).__name__)  # -> ValueError
```

The traceback then shows both errors. The sentence between them tells you how they are related:

| You write | Traceback says | Meaning |
| --- | --- | --- |
| `raise New() from error` | "direct cause of" | I translated it on purpose |
| `raise New()` inside `except` | "During handling of ... another exception occurred" | looks like a bug in the handler |
| `raise New() from None` | only the new error | the original is noise |
| `raise` | the original | pass it on unchanged |

A bare `raise` re-raises the current exception with its full traceback. Use it when you only want to log or clean up.

### Adding notes

Since 3.11 you can attach text to an exception without wrapping it. The note appears under the message in the traceback:

```python
rows = ["10", "20", "3o"]
try:
    for number, row in enumerate(rows, start=1):
        try:
            int(row)
        except ValueError as error:
            error.add_note(f"while reading row {number}")
            raise
except ValueError as error:
    print(error.__notes__)  # -> ['while reading row 3']
```

This is the best choice when the type is already right and only context is missing.

### Exception groups and `except*`

Concurrent code can fail in several places at once. `ExceptionGroup` (3.11) is one exception that holds many. `asyncio.TaskGroup` raises it. The `except*` syntax picks out the matching ones and lets the rest continue:

```python
def handle(errors: list[Exception]) -> None:
    try:
        raise ExceptionGroup("sync failed", errors)
    except* TimeoutError as group:
        print("retry later:", len(group.exceptions))
    except* ValueError as group:
        print("bad data:", group.exceptions[0])

handle([TimeoutError(), ValueError("row 7"), TimeoutError()])
```

```text
retry later: 2
bad data: row 7
```

Two differences from normal `except`. **Several** branches can run for one group. And `group` is always a group, even with one error inside. Any error that no branch handles is raised again as a smaller group.

## Code examples

### An error hierarchy for a service

Give your application one base class. Below it, create a class for each case that a caller would treat **differently**, not for each message.

```python
class AppError(Exception):
    """Base class for every error this application raises on purpose."""

class NotFoundError(AppError):
    def __init__(self, resource: str, key: object) -> None:
        super().__init__(f"{resource} {key} was not found")
        self.resource = resource
        self.key = key

class ConflictError(AppError):
    pass

class UpstreamError(AppError):
    """Another service failed. A retry may help."""
```

Business code raises these. It knows nothing about HTTP:

```python
ORDERS = {1: "open", 2: "shipped"}

def cancel_order(order_id: int) -> None:
    status = ORDERS.get(order_id)
    if status is None:
        raise NotFoundError("order", order_id)
    if status == "shipped":
        raise ConflictError("a shipped order can't be cancelled")
    ORDERS[order_id] = "cancelled"
```

### One boundary that turns errors into responses

The **boundary** is the outermost layer: an HTTP handler, a queue worker, a command line `main`. It is the one place where a broad `except Exception` is correct, because there is no one above to handle it.

```python
import logging

logger = logging.getLogger("orders")
STATUS = {NotFoundError: 404, ConflictError: 409, UpstreamError: 502}

def handle_request(order_id: int) -> tuple[int, dict]:
    try:
        cancel_order(order_id)
    except AppError as error:              # expected: tell the client
        code = STATUS.get(type(error), 400)
        return code, {"detail": str(error)}
    except Exception:                      # a bug: log it, reveal nothing
        logger.exception("cancel failed", extra={"order_id": order_id})
        return 500, {"detail": "Internal error"}
    return 200, {"status": "cancelled"}

print(handle_request(1))  # -> (200, {'status': 'cancelled'})
print(handle_request(2))  # -> (409, {'detail': "a shipped order can't be cancelled"})
print(handle_request(9))  # -> (404, {'detail': 'order 9 was not found'})
```

In FastAPI you write this once, as registered exception handlers. That is covered in the Errors, Middleware and Lifespan topic. The idea is the same.

### Logging an exception properly

`logger.exception(...)` logs at ERROR level and adds the traceback. Call it only inside an `except` block.

```python
import logging, sys

logging.basicConfig(stream=sys.stdout, format="%(levelname)s %(message)s")
logger = logging.getLogger("billing")

try:
    {"total": 10}["tax"]
except KeyError as error:
    logger.error("failed: %s", error)      # loses where it happened

try:
    {"total": 10}["tax"]
except KeyError:
    logger.warning("no tax field, using zero")
```

```text
ERROR failed: 'tax'
WARNING no tax field, using zero
```

The first line is what you see in many real logs: `failed: 'tax'`. No file, no line, no type. `logger.exception("invoice failed")` would have printed the whole traceback.

**Log or raise, not both.** If every layer logs and re-raises, one failure creates five log entries and five alerts. Log where you *handle* it.

### Retrying only what can succeed

Catch the narrow type that is temporary. Let everything else fail at once.

```python
import random, time

def with_retry(call, attempts: int = 3, base: float = 0.01):
    for attempt in range(1, attempts + 1):
        try:
            return call()
        except (TimeoutError, ConnectionError) as error:
            if attempt == attempts:
                error.add_note(f"gave up after {attempts} attempts")
                raise
            time.sleep(random.uniform(0, base * 2**attempt))

results = iter([TimeoutError(), ConnectionError(), "ok"])

def flaky():
    result = next(results)
    if isinstance(result, Exception):
        raise result
    return result

print(with_retry(flaky))  # -> ok
```

A retry is only safe if repeating the call is safe. A timeout doesn't tell you whether the other side did the work.

## Pitfalls and interview traps

> [!TRAP]
> **`return` inside `finally` swallows the exception.** The function returns normally and the error disappears, without a log line. `break` and `continue` that leave the block do the same. Python 3.14 and later show a `SyntaxWarning` for this.

> [!TRAP]
> **`except Exception: pass`.** It hides typos, wrong attributes and real failures alike. If ignoring one error is right, name it: `with contextlib.suppress(FileNotFoundError):`.

> [!TRAP]
> **Order matters.** Python uses the first matching `except`. `except Exception` above `except ValueError` makes the second one dead code. Put the most specific first.

> [!TRAP]
> **The name after `as` is deleted when the block ends.** Using `error` after `except ... as error:` raises `NameError`. Python removes it because the exception holds the traceback, the traceback holds the frame, and the frame would hold the exception: a reference cycle. Copy it to another name if you need it.

> [!WARNING]
> **Catching `BaseException` or using a bare `except:` in async code** catches `asyncio.CancelledError`. If you don't re-raise it, timeouts and shutdown stop working. Do your clean-up in `finally` instead.

> [!WARNING]
> **Don't use `assert` for validation.** Running Python with `-O` removes every assert. Use it for "this can't happen" checks and tests. Raise a real exception for bad input.

## Interview questions

### Q1. What is the difference between `except Exception` and a bare `except`?

A bare `except:` catches everything, including `KeyboardInterrupt`, `SystemExit` and `asyncio.CancelledError`. These derive from `BaseException` directly, because they are requests to stop and not errors. Catching them can make a program impossible to stop, or break task cancellation.

`except Exception` leaves them alone. It is still very broad: it catches programming mistakes such as `AttributeError` and `TypeError`.

So in normal code I name the exact exceptions that I can handle. I keep `except Exception` for the outermost layer, a request handler or worker loop, where I log the traceback and return a generic failure. I practically never write a bare `except`.

### Q2. When do `else` and `finally` run?

`else` runs only when the `try` block finished without an exception. `finally` always runs: after success, after an exception, and even when the block returns.

`else` has a real purpose. It keeps the `try` block small. If I put the follow-up code inside `try`, an error in that code could be caught by an `except` that was written for the first line. In `else`, it isn't caught.

I use `finally` for clean-up that must happen. When the resource supports it, I prefer a `with` block, because the clean-up is written once inside the resource and nobody can forget it.

### Q3. What does this print?

```python
def compute():
    try:
        raise ValueError("lost")
    except ValueError:
        return "from except"
    finally:
        print("cleaning")
        return "from finally"

print(compute())
```

```text
cleaning
from finally
```

The `except` block prepares to return, but `finally` must run first. It prints, and then its own `return` replaces the earlier one.

The dangerous version is the same function without the `except` block. Then `return` in `finally` throws away the `ValueError`, and the caller sees a normal result. Python 3.14 and later warn about it when compiling. The rule is simple: `finally` cleans up and never returns.

### Q4. What does `raise ... from ...` do, and when would you use `from None`?

It sets `__cause__` on the new exception, so the traceback shows the original error, then "The above exception was the direct cause of the following exception", then the new one.

I use it at layer borders. A repository catches the driver's unique-violation error and raises `EmailAlreadyUsed` from it. Callers depend on my type, and whoever debugs it still sees the database message.

Without `from`, Python still links the two through `__context__`, but the text says "During handling of the above exception, another exception occurred". That suggests that the handler itself broke.

`from None` hides the original. I use it when the original only confuses, for example when an internal `KeyError` implements a "setting not found" error.

### Q5. How do you design custom exceptions for an application?

I start with one base class, such as `AppError`, so a boundary can catch everything we raise on purpose. Below it I create a class for each *decision* a caller makes: not found, conflict, not allowed, upstream failed. If two errors are always handled the same way, one class with a different message is enough.

I store data as attributes, for example `resource` and `key`, so handlers don't parse text. I don't put HTTP status codes in the domain errors. The web layer maps types to codes, because a worker or a CLI may raise the same errors.

For a library, a public base class is even more important, because it lets users catch "anything from this library" in one line.

### Q6. What is wrong with this code?

```python
def get_discount(user_id):
    try:
        user = repo.get(user_id)
        plan = user.subscription.plan
        return DISCOUNTS[plan.name]
    except (KeyError, AttributeError):
        return 0
```

It hides at least three different situations: the user doesn't exist, the user has no subscription, and the plan is missing from `DISCOUNTS`. It also hides bugs. If someone renames `subscription`, every customer silently loses the discount and no alert fires.

I would handle each expected case explicitly: raise `NotFoundError` for a missing user, return 0 when `user.subscription is None`, and use `DISCOUNTS.get(plan.name, 0)` only if an unknown plan is really allowed. Anything else should fail loudly.

The general lesson is that `AttributeError` and `TypeError` almost always mean a bug. Catching them turns a bug into wrong data, which is worse than an error.

### Q7. Are exceptions slow in Python? Should they be used for control flow?

Entering a `try` block costs almost nothing since 3.11. Raising and catching costs more than an `if`: in a small test on my machine, tens of nanoseconds more. Against a database query of a millisecond, that is nothing. In a loop over ten million rows where half of them fail, it matters.

Python itself uses exceptions for control flow: `StopIteration` ends every `for` loop. So `try: return cache[key] except KeyError:` is normal code.

I avoid exceptions for a result that is just as normal as success. If "no match" is a common answer to a search, returning `None` is clearer, and the type `User | None` tells the caller. An exception's type isn't visible in the signature.

### Q8. When should a function return `None` and when should it raise?

I return `None` when absence is an ordinary answer and the caller will decide what it means: `find_by_email` when checking whether an address is free. The return type `User | None` makes a type checker force the caller to handle it.

I raise when the caller asked for something that must exist, or when continuing would be wrong: `get_order(order_id)` in a cancel flow.

A useful convention is two names: `find_...` returns `None`, `get_...` raises. What I avoid is returning `None` for *failure*. If the database is down, `None` would say "no such user", and the application could then create a duplicate account.

### Q9. What is an `ExceptionGroup` and when do you meet one?

It is an exception that contains other exceptions, added in Python 3.11. You meet it with `asyncio.TaskGroup`: if two child tasks fail, both errors must be reported, so the group raises one `ExceptionGroup` with both inside. It does this even when only one task failed.

You handle it with `except*`, where each branch takes the matching errors and several branches may run. The unhandled rest is raised again. You can't use `return`, `break` or `continue` inside an `except*` block, and you can't mix `except` and `except*` in one `try`.

An important consequence: a plain `except ValueError` does **not** catch a group that contains a `ValueError`. So moving from `gather` to `TaskGroup` can break existing handlers. I usually unwrap the group near the task group, so the rest of the code sees normal exceptions.

### Q10. How do you log exceptions in a service?

I log once, at the place that handles the error, with `logger.exception("...")` or `exc_info=True`, so the traceback is included. The message is a constant string, and the variable data goes into structured fields such as the request id and order id. Then an error tool can group a thousand failures into one issue.

I separate two kinds. Expected errors, such as a 404 or a validation failure, are logged at INFO or not at all. Unexpected ones are ERROR and may wake someone up. If every wrong password is an ERROR, people stop reading alerts.

I also check what goes in. An exception message can contain a full SQL statement with personal data, or a URL with a token. And the client receives a generic message plus the request id, never the traceback.

### Q11. What happens to an exception in a background task or thread?

It doesn't reach the code that started it, so it is easily lost.

In a plain `threading.Thread`, the traceback is printed to stderr and the thread ends. The main thread never knows. With an executor, the exception is stored in the `Future` and raised only when someone calls `result()`. If nobody does, it is silent. With `asyncio.create_task`, it is stored in the task. asyncio logs "Task exception was never retrieved" only when the task is garbage collected.

So I make sure somebody collects the result: a `TaskGroup`, `future.result()`, or a done callback that logs. For work that must not be lost, I use a job queue with retries and a failure list, not an in-process task.

### Q12. In a layered service, where do you catch exceptions?

In three places, and most functions catch nothing.

First, **at the edge to an external system**: the repository or API client. It catches driver and HTTP errors and translates them into our own types, with `from`. Second, **where there is a real alternative**: a retry, a cached value, a default. Third, **at the outer boundary**: the handler that turns our errors into responses and logs the unexpected ones.

The business layer in the middle lets exceptions pass. A `with` block closes the session and rolls back the transaction on the way out.

If I see `try` in every function, I read it as a sign that nobody decided who is responsible. Most of those blocks log and re-raise, which only repeats the same traceback.

> [!SENIOR]
> A strong answer names the owner of each failure. "The client adapter owns timeouts, the use case owns the fallback, the boundary owns the response and the log line." Then a reviewer can say exactly why a given `try` block should or shouldn't exist.

### Q13. A dependency fails 5% of the time. Your service returns 500 for these. How would you improve it?

First I would look at what fails: timeouts, 503s or bad responses. The exception types should already tell me. If everything is a generic `Exception`, fixing that comes first.

For temporary failures of safe or idempotent calls, I would retry two or three times with backoff and jitter, inside a total time limit that is shorter than our own client's timeout. For a non-idempotent call I need an idempotency key first.

Then I would decide what the user should get if it still fails. If the data is optional, serve the page without it, or a cached copy. If it is required, return 502 or 503 with `Retry-After`, not a 500, so our own alerts don't mix it with bugs.

Finally I would count these errors by type and add a circuit breaker if the retries put more load on a service that is already struggling.

### Q14. A custom exception works locally but breaks when raised inside a process pool or a task queue. Why?

These systems send the exception to another process, so it is **pickled**: turned into bytes and rebuilt on the other side. Python rebuilds an exception by calling the class with `self.args`, which holds what was passed to `super().__init__()`.

If my `__init__` takes `(order_id, reason)` but passes one formatted message to `super().__init__()`, the rebuild calls it with one argument and raises `TypeError`. The original error is lost, and a process pool may report itself as broken.

The simplest fix is to pass all the arguments to `super().__init__(order_id, reason)` and build the text in `__str__`. Another is to define `__reduce__`. I would add a test that does `pickle.loads(pickle.dumps(error))` for every custom exception that crosses a process border.

> [!SENIOR]
> This is a good story for "tell me about a hard bug". It shows that you know errors are data, and that data must survive the trip between processes.

## Problem solving

### Problem 1: Validate everything, report everything

A user imports a file of contacts. The current code stops at the first bad row, so people fix one row, upload again and find the next. Report all bad rows at once, and save nothing if any row is bad.

#### Solution

Collect the errors while validating, then raise them together as an `ExceptionGroup`. Save only after the loop.

```python
def parse_contact(row: dict) -> tuple[str, int]:
    if "@" not in row.get("email", ""):
        raise ValueError("email is not valid")
    return row["email"], int(row["age"])

def parse_all(rows: list[dict]) -> list[tuple[str, int]]:
    contacts, errors = [], []
    for number, row in enumerate(rows, start=1):
        try:
            contacts.append(parse_contact(row))
        except (ValueError, KeyError) as error:
            error.add_note(f"row {number}")
            errors.append(error)
    if errors:
        raise ExceptionGroup("import rejected", errors)
    return contacts

rows = [
    {"email": "a@example.com", "age": "31"},
    {"email": "nobody", "age": "20"},
    {"email": "b@example.com", "age": "x"},
]
try:
    parse_all(rows)
except* ValueError as group:
    for error in group.exceptions:
        print(error.__notes__[0], "->", error)
```

```text
row 2 -> email is not valid
row 3 -> invalid literal for int() with base 10: 'x'
```

Mention the limits. For a file of a million rows, stop after, say, 100 errors, or one wrong file fills the memory. And `"invalid literal for int()"` is a message for developers, so translate it before a user sees it. In a real API, Pydantic already collects all field errors for you.

### Problem 2: Make this exception survive pickling

This exception loses its data in a worker process. Show the failure and fix it.

```python
import pickle

class PaymentDeclined(Exception):
    def __init__(self, order_id: int, reason: str) -> None:
        super().__init__(f"order {order_id} declined: {reason}")
        self.order_id = order_id
        self.reason = reason

try:
    pickle.loads(pickle.dumps(PaymentDeclined(5, "no funds")))
except TypeError as error:
    print(error)
```

```text
PaymentDeclined.__init__() missing 1 required positional argument: 'reason'
```

#### Solution

Give `super().__init__()` the same arguments that your own `__init__` takes, and format the message in `__str__`.

```python
class PaymentDeclined(Exception):
    def __init__(self, order_id: int, reason: str) -> None:
        super().__init__(order_id, reason)      # stored in self.args
        self.order_id = order_id
        self.reason = reason

    def __str__(self) -> str:
        return f"order {self.order_id} declined: {self.reason}"

copy = pickle.loads(pickle.dumps(PaymentDeclined(5, "no funds")))
print(copy)                       # -> order 5 declined: no funds
print(copy.order_id, copy.args)   # -> 5 (5, 'no funds')
```

One more thing gets lost in the trip: the traceback object can't be pickled. `concurrent.futures` works around this by sending the traceback as text and attaching it as the cause. Your own transport should log the traceback in the worker, before sending the error.

## Recap

- Catch the narrowest type that you can really handle. Let the rest go up.
- `Exception` is for errors. `KeyboardInterrupt`, `SystemExit` and `CancelledError` sit outside it and must pass.
- Keep `try` small, put follow-up code in `else`, and clean up in `finally` or `with`.
- Never `return` from `finally`: it swallows the exception.
- Translate errors at layer borders with `raise New(...) from error`.
- `add_note` adds context without changing the type.
- `ExceptionGroup` and `except*` handle several failures at once. A plain `except` doesn't see inside a group.
- One base class per application, and one subclass per decision that a caller makes.
- Log once, where you handle it, with the traceback. Tell the client little.
- Retry only temporary errors on operations that are safe to repeat.
