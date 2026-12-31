---
title: Functions, Arguments and Closures
summary: "How Python matches arguments to parameters, when defaults run, where a name is looked up, and why closures in a loop surprise people."
level: core
tags: [python, functions, closures, scope]
checked: 2026-12-23
---

## Overview

A Python function is an **object**. `def` is a statement that runs: it builds a function object and binds it to a name. You can pass that object around, store it in a dict, or return it from another function.

Interviewers like this topic because a few small rules explain a lot of behaviour:

- How arguments are matched to parameters, including `*args`, `**kwargs`, `/` and `*`.
- When default values are created. The answer (once, at `def` time) causes one of Python's most famous bugs.
- Where Python looks for a name, and what `nonlocal` and `global` change.
- What a closure keeps: the **variable**, not a copy of its value.

You use all of these daily in a backend. Decorators are closures. FastAPI reads your function's parameters to decide what comes from the path, the query or the body. A dependency is just a callable that you pass as a value.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** a Python argument can be passed by position *or* by name unless you say otherwise. Swift labels are part of the function's name. In Python they are the parameter names themselves, so renaming a parameter can break callers. There is also no overloading: a second `def` with the same name replaces the first.

## How it works under the hood

### `def` runs, and it creates an object

When Python reaches a `def`, the body does not run. It was compiled earlier into a **code object**. The `def` statement wraps that code object together with the default values and the surrounding scope, then binds the name.

```python
def total(price: int, quantity: int = 1) -> int:
    """Return the line total in cents."""
    return price * quantity


print(type(total).__name__)      # -> function
print(total.__defaults__)        # -> (1,)
print(total.__doc__)             # -> Return the line total in cents.
handler = total                  # another name, same object
print(handler(250, 3))           # -> 750
```

Two details to remember:

- The first string in the body is the **docstring**. It is stored in `__doc__`, and tools such as `help()` and FastAPI's OpenAPI page show it.
- A function without `return` returns `None`. So does a bare `return`.

### Five kinds of parameter

| Kind | Written as | How the caller passes it |
| --- | --- | --- |
| Positional-only | before `/` | by position only |
| Normal | no marker | position or name |
| Var-positional | `*args` | extra positions, as a tuple |
| Keyword-only | after `*` or `*args` | by name only |
| Var-keyword | `**kwargs` | extra names, as a dict |

They must appear in that order:

```python
def search(table, /, term, *extra_terms, limit=20, **filters):
    print(table, term, extra_terms, limit, filters)


search("users", "ali", "khan", limit=5, city="Lahore")
search("users", term="ali")
```

```text
users ali ('khan',) 5 {'city': 'Lahore'}
users ali () 20 {}
```

If the call does not fit, Python raises `TypeError` **before** any line of the body runs.

```python
def search(table, /, *, limit=20):
    return table, limit


for call in (lambda: search(table="users"), lambda: search("users", 5)):
    try:
        call()
    except TypeError as error:
        print(error)
```

```text
search() got some positional-only arguments passed as keyword arguments: 'table'
search() takes 1 positional argument but 2 were given
```

### Why use `/` and `*`

These markers are API design tools.

- **Keyword-only (`*`)** makes calls readable and safe. `create_user(email, admin=True)` is clear, `create_user(email, True)` is not. You can also add or reorder keyword-only parameters later without breaking anyone.
- **Positional-only (`/`)** keeps a parameter name private. You can rename it later. It also lets `**kwargs` contain the same name without a clash.

A good default for a function with options: one or two obvious positional parameters, then `*`, then everything else.

### Unpacking at the call site

The same symbols do the opposite job in a call. `*` spreads an iterable into positions. `**` spreads a mapping into named arguments.

```python
def connect(host, port, *, timeout=5.0):
    return f"{host}:{port} timeout={timeout}"


address = ("db.example.com", 5432)
options = {"timeout": 2.5}
print(connect(*address, **options))  # -> db.example.com:5432 timeout=2.5
```

This is how a wrapper forwards everything it received: `return func(*args, **kwargs)`.

### Defaults are evaluated once

A default expression runs **one time**, when `def` runs. The result is stored on the function and reused for every call that omits the argument.

```python
def add_tag(tag, tags=[]):
    tags.append(tag)
    return tags


print(add_tag("new"))        # -> ['new']
print(add_tag("sale"))       # -> ['new', 'sale']
print(add_tag.__defaults__)  # -> (['new', 'sale'],)
```

The list belongs to the function, so it remembers. In a web server the same list is shared by every request in that process, which is how one user's data leaks into another user's response.

The fix is a `None` default and a new object inside the body:

```python
def add_tag(tag, tags=None):
    if tags is None:
        tags = []
    tags.append(tag)
    return tags


print(add_tag("new"), add_tag("sale"))  # -> ['new'] ['sale']
```

The same rule catches `def log(at=datetime.now())`: the time is fixed when the module is imported.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** Swift and Kotlin evaluate a default expression again on every call. Dart only allows constant defaults. Python does neither: it accepts any expression and runs it once.

### LEGB: where a name is looked up

When you read a name inside a function, Python searches four scopes in order:

```mermaid
flowchart TD
  A["Read a name"] --> L["Local: this function"]
  L -->|not found| E["Enclosing: outer functions"]
  E -->|not found| G["Global: this module"]
  G -->|not found| B["Built-in: len, print, ..."]
  B -->|not found| X["NameError"]
```

Three facts that people miss:

- "Global" means **this module**, not the whole program.
- `if`, `for`, `while`, `with` and `try` do **not** create a scope. A variable set inside an `if` is still visible after it.
- Whether a name is local is decided at **compile time**. If a function assigns to a name anywhere in its body, that name is local everywhere in that body.

The third fact explains this error:

```python
count = 0


def increment():
    print(count)   # looks like a read of the global
    count = count + 1


try:
    increment()
except UnboundLocalError as error:
    print(error)
```

```text
cannot access local variable 'count' where it is not associated with a value
```

The assignment on the second line of the body makes `count` local for the whole function, so the first line reads a local that has no value yet.

### `global` and `nonlocal`

You only need these words to **rebind** an outer name. Reading it, or mutating the object it points to, needs nothing.

- `global count` means "assignments here go to the module's `count`".
- `nonlocal count` means "assignments here go to the nearest enclosing function's `count`".

```python
def make_counter():
    count = 0

    def increment():
        nonlocal count
        count += 1
        return count

    return increment


first, second = make_counter(), make_counter()
print(first(), first(), second())  # -> 1 2 1
```

Each call to `make_counter` creates a new `count`, so the two counters are independent.

### What a closure really keeps

A **closure** is a function plus the variables it uses from enclosing functions. Python stores each such variable in a small box called a **cell**. The outer function and the inner function share the same cell.

```python
def make_greeter(greeting):
    def greet(name):
        return f"{greeting}, {name}"

    greeting = greeting.upper()  # changes the shared cell
    return greet


greet = make_greeter("hello")
print(greet("Sara"))                       # -> HELLO, Sara
print(greet.__code__.co_freevars)          # -> ('greeting',)
print(greet.__closure__[0].cell_contents)  # -> HELLO
```

The inner function saw the *later* value. It captured the variable, and it reads that variable when it is **called**. This is called **late binding**.

### Late binding in a loop

```python
callbacks = [lambda: n for n in range(3)]
print([call() for call in callbacks])  # -> [2, 2, 2]

fixed = [lambda n=n: n for n in range(3)]
print([call() for call in fixed])      # -> [0, 1, 2]
```

All three lambdas share one variable, `n`. By the time you call them the loop is over and `n` is 2.

`lambda n=n: n` works because defaults are evaluated at creation time. Each lambda gets its own stored value. A cleaner fix in real code is `functools.partial` or a small factory function, because the extra parameter in the lambda can be overwritten by a caller.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** a Swift `for n in ...` or a Dart `for (var n ...)` creates a new variable for each iteration, so closures capture different values. Python reuses one variable for the whole loop. There is also no capture list: `n=n` is the closest thing to Swift's `[n]`.

### Lambda, and when not to use it

A `lambda` is a function with one expression and no name. It is good as a short argument, such as a sort key. It cannot contain statements, a docstring or type hints.

If you are about to write `square = lambda x: x * x`, write a `def`. The behaviour is the same, but a `def` gives the function a real name in tracebacks and profilers.

## Code examples

### Functions as values: a dispatch table

A dict of functions replaces a long `if/elif` chain, and new cases are added without touching the caller.

```python
from collections.abc import Callable
from decimal import Decimal

PriceRule = Callable[[Decimal], Decimal]


def no_discount(total: Decimal) -> Decimal:
    return total


def ten_percent(total: Decimal) -> Decimal:
    return total * Decimal("0.90")


RULES: dict[str, PriceRule] = {"WELCOME10": ten_percent}


def price_after(total: Decimal, code: str | None) -> Decimal:
    rule = RULES.get(code or "", no_discount)
    return rule(total)


print(price_after(Decimal("50.00"), "WELCOME10"))  # -> 45.0000
print(price_after(Decimal("50.00"), None))         # -> 50.00
```

Notice `no_discount` without parentheses: we pass the function, we don't call it. In FastAPI, `Depends(get_session)` follows the same idea.

### A closure as a configured function

A closure is often the smallest way to carry configuration. Compare it with a class that has one method.

```python
from collections.abc import Callable


def in_range(low: int, high: int) -> Callable[[int], bool]:
    """Return a check that remembers its limits."""

    def check(value: int) -> bool:
        return low <= value <= high

    return check


valid_port = in_range(1, 65_535)
print(valid_port(8000), valid_port(70_000))  # -> True False
```

Use a closure for one operation and a little fixed state. Move to a class when you need several operations, want to inspect the state, or need to pickle it (a nested function cannot be pickled, so it cannot be sent to a process pool).

### Telling "not given" from `None`

In an update function, `None` may be a real value ("clear this field"). Then you need a different marker for "the caller did not pass this". A private object works, because nothing else is identical to it.

```python
_UNSET = object()


def update_profile(profile: dict, *, name=_UNSET, bio=_UNSET) -> dict:
    changes = {"name": name, "bio": bio}
    given = {key: value for key, value in changes.items() if value is not _UNSET}
    return profile | given


profile = {"name": "Sara", "bio": "Runner"}
print(update_profile(profile, bio=None))  # -> {'name': 'Sara', 'bio': None}
```

Python 3.15 adds a `sentinel` builtin for this: `UNSET = sentinel("UNSET")`. It has a clear `repr` and can be used in type hints. Before 3.15, `object()` or a one-member `Enum` does the job.

### Forwarding arguments in a wrapper

```python
import logging

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")


def call_logged(func, /, *args, **kwargs):
    """Call func and log its name. Works for any signature."""
    logging.info("calling %s", func.__name__)
    return func(*args, **kwargs)


def send_email(to, *, func):
    return f"{to} via {func}"


print(call_logged(send_email, "sara@example.com", func="smtp"))
```

```text
sara@example.com via smtp
```

The log line `INFO calling send_email` goes to stderr, so you don't see it above.

The `/` matters. Without it, the caller's `func="smtp"` would clash with our own `func` parameter and raise `TypeError: got multiple values for argument 'func'`.

## Pitfalls and interview traps

> [!TRAP]
> **Mutable defaults.** `def f(items=[])` shares one list across all calls. The same applies to `{}`, `set()` and any object built in the default, such as `config=Config()` or `at=datetime.now()`. Use `None` and create the object inside.

> [!TRAP]
> **Reading before assigning.** One assignment to `x` anywhere in the function makes `x` local everywhere in it. `x += 1` is also an assignment. The error is `UnboundLocalError`, not "global not found".

> [!TRAP]
> **Closures in loops.** `lambda: n` reads `n` when it is called. After the loop, every callback sees the last value. This also bites with buttons, scheduled jobs and tasks created in a loop.

> [!TRAP]
> **Calling instead of passing.** `Depends(get_session())` or `Thread(target=work())` runs the function now and passes its **result**. You want the name without parentheses.

> [!TRAP]
> **Swallowing typos with `**kwargs`.** `def create(**options)` accepts `tiemout=5` without complaint. Name your parameters, and keep `**kwargs` for real pass-through code.

## Interview questions

### Q1. What are `*args` and `**kwargs`?

In a function definition, `*args` collects extra positional arguments into a tuple, and `**kwargs` collects extra keyword arguments into a dict. The names are a convention; the stars are the syntax.

In a call, the same stars do the reverse. `f(*items)` spreads an iterable into positional arguments, and `f(**options)` spreads a mapping into keyword arguments.

I use them mostly for code that forwards calls, such as decorators and wrappers. For normal functions I name the parameters, because `**kwargs` hides the real signature. A reader, the type checker and the editor can't see what is allowed, and a misspelled name is accepted silently.

### Q2. What does this print, and why?

```python
def collect(value, bucket={}):
    bucket[value] = len(bucket)
    return bucket


first = collect("a")
second = collect("b")
print(first)            # -> {'a': 0, 'b': 1}
print(first is second)  # -> True
```

It prints a dict with both keys, then `True`. The default `{}` is created once, when `def` runs, and stored on the function in `__defaults__`. Both calls omit `bucket`, so both change and return the same dict.

The fix is `bucket=None` and `if bucket is None: bucket = {}`. I'd avoid `bucket = bucket or {}`, because it also replaces an empty dict that the caller passed on purpose and expected to be filled.

In a web service this is a data leak between requests, so I turn on the lint rule for it (Ruff's `B006`).

### Q3. What happens when a function calls itself too many times?

Python raises `RecursionError`. The default limit is 1,000 nested calls, and each unfinished call keeps its own frame in memory. Python doesn't turn a tail call into a loop, so rewriting the function in that form doesn't help.

I use recursion for trees with a small, known depth, such as a category tree. When the depth comes from users or can grow, I write a loop with my own stack, which is just a list. Its only limit is memory.

`sys.setrecursionlimit` can raise the limit, but that is a quick repair: the next deeper input fails again. In an API, very deep input can also be an attack, so I limit the depth when I validate it.

### Q4. Explain LEGB.

It is the order in which Python looks up a name: **L**ocal, **E**nclosing functions, **G**lobal (the current module), then **B**uilt-in.

Local is special. The compiler decides which names are local by looking for assignments in the function body. That is why assigning to a global name inside a function creates a new local unless you declare `global`.

Two practical points. Blocks such as `if` and `for` don't create a scope, but functions, classes, comprehensions and lambdas do. And a class body is not an enclosing scope for its methods, so a method must write `self.LIMIT` or `Order.LIMIT`, not just `LIMIT`.

### Q5. What is the difference between `global` and `nonlocal`?

Both say "an assignment here should rebind an outer name instead of creating a local one". `global` targets the module's namespace. `nonlocal` targets the nearest enclosing function that has that name, and it is a `SyntaxError` if there is none.

Neither is needed for reading, or for mutating an object such as `cache["x"] = 1`, because that doesn't rebind the name.

I use `nonlocal` now and then in small closures such as counters. I avoid `global` in services. Module state is shared by all threads and requests in one process, but **not** across worker processes, so it is both a race risk and wrong as a shared cache. State belongs in an object that is created at startup and passed in, or in Redis or Postgres.

### Q6. What is a closure and how does Python implement it?

A closure is a function together with the variables it uses from an enclosing function. Those variables stay alive after the outer function returns.

CPython puts each captured variable in a **cell** object. The outer frame and the inner function both point to that cell. You can see the names in `func.__code__.co_freevars` and the cells in `func.__closure__`.

Because the cell is shared, the closure sees later changes. It captures the variable, not the value. That explains both the useful case, a counter with `nonlocal`, and the classic bug with lambdas in a loop.

One side effect in production: a closure keeps everything it captured alive. A long-lived callback that captured a big response body or a database session is a memory leak.

### Q7. What does this print? How would you fix it?

```python
handlers = {}
for event in ("created", "paid", "shipped"):
    handlers[event] = lambda: f"handling {event}"

print(handlers["created"]())  # -> handling shipped
```

It prints `handling shipped`. The three lambdas share the one variable `event`, and it is read at call time, after the loop has ended.

The quick fix is to bind the value when the lambda is created: `lambda event=event: f"handling {event}"`. In production code I prefer `functools.partial(handle, event)`. It says clearly "call `handle` with this value", it can be pickled if `handle` is a module-level function, and a caller can't replace the value by accident.

### Q8. When would you make parameters keyword-only or positional-only?

Keyword-only, after a bare `*`, for options, flags and any two parameters of the same type that are easy to swap. `transfer(source=a, target=b)` can't be read the wrong way round. It is also the friendliest choice for the future, because I can add a new option or change the order without breaking callers.

Positional-only, before `/`, when the parameter's name has no meaning for the caller or I want to be free to rename it. Another reason is a function that accepts `**kwargs`, so the caller's keys can't clash with my own parameter names.

For an internal library used by several teams, I treat parameter names as public API unless they are positional-only.

### Q9. What does it mean that functions are first-class objects?

It means a function is a value like any other. You can bind it to a name, store it in a list or dict, pass it as an argument, return it, and read or set attributes on it.

Much of Python's design depends on this. `sorted(users, key=...)` takes a function. Decorators take one function and return another. FastAPI's `Depends` takes a callable and calls it for each request. Many classic patterns get smaller too: a strategy can be a plain function instead of an interface with one method and several classes.

The related idea is **callable**: anything with a `__call__` method can be used in the same places, including classes themselves and instances that define it.

### Q10. A teammate wrote this. What is wrong with it?

```python
from datetime import UTC, datetime


def create_token(user_id: int, issued_at: datetime = datetime.now(UTC)) -> dict:
    return {"sub": str(user_id), "iat": issued_at}
```

`datetime.now(UTC)` runs once, when the module is imported. Every token created by this process gets the same `iat`: the time the server started. If the expiry is computed from it, tokens work for a while after each deploy, and then every new token is already expired.

It is a nasty bug because tests pass (the process is fresh) and it "fixes itself" on restart. The fix is `issued_at: datetime | None = None` and `issued_at = issued_at or datetime.now(UTC)` inside. For testability I'd rather pass in a clock function, `now: Callable[[], datetime]`, which is correct as a default because the function itself is not called at `def` time.

### Q11. Does Python support function overloading?

Not at run time. A second `def` with the same name rebinds the name, and the first function is gone. There is one function, and it can accept different shapes of arguments with defaults, `*args` and `isinstance` checks.

There are three tools that cover the need:

- `typing.overload` describes several signatures to the type checker. It has no effect at run time.
- `functools.singledispatch` picks an implementation by the type of the **first** argument.
- Separate names, often classmethods such as `Money.from_cents` and `Money.from_string`.

I usually choose separate names. They are easier to read and to search for than one function whose behaviour depends on argument types.

### Q12. When is a closure better than a class, and when is it worse?

A closure is better when there is one operation and some fixed configuration: a validator with limits, a key function, a decorator with arguments. It is short and the state is private.

It gets worse as soon as you need more. You can't easily inspect or change the captured state in a test, you can't add a second operation cleanly, a nested function can't be pickled for a process pool or a job queue, and its `repr` in logs says nothing useful.

So my rule is: one behaviour and read-only state, closure. Mutable state, several methods, or something that lives as long as the application, class. If a closure needs two `nonlocal` lines, it wants to be a class.

> [!SENIOR]
> Mention lifetime. A closure registered as a callback keeps its captured variables alive as long as the callback is registered. Capture the `user_id`, not the whole ORM object or session.

### Q13. You maintain a shared Python library used by ten services. How do you change a function's signature safely?

First I decide what is public. For a normal parameter, both its **position** and its **name** are part of the contract, because callers may use either.

Safe changes are additive: a new keyword-only parameter with a default that keeps the old behaviour. For a rename, I accept both names for a while. The old one defaults to a sentinel, and if it is passed I emit a `DeprecationWarning` with `stacklevel=2` so that the warning points at the caller's line. Then I remove it in the next major version.

I'd also make it visible: a changelog entry, CI in the services that turns our library's deprecation warnings into errors, and a search across repositories to see who still uses the old name. For new functions I use `*` early, because it is much easier to relax a signature than to tighten it.

> [!SENIOR]
> The strongest answer turns this into design policy: keyword-only by default for options, no bare `**kwargs` in public functions, and type hints that let the services' type checkers find broken calls before production does.

### Q14. After a deploy, users sometimes see another user's filters in their search results. How do you investigate?

Data crossing between requests suggests state that lives longer than a request. In Python the usual suspects are a mutable default argument, a module-level dict or list, a class attribute used as an instance attribute, or a cache with an incomplete key.

"Sometimes" fits too: with several worker processes, each has its own copy of the state, so the result depends on which worker answers.

I'd roll back first, since this is a privacy incident. Then I'd read the diff for those four patterns, and reproduce with one worker and two requests from different users in sequence. A regression test would do exactly that. Afterwards I'd enable Ruff's `B006` and `B008` rules in CI and check logs to see whose data was exposed, because we may have to notify someone.

## Problem solving

### Problem 1: Collect handlers with a decorator

Write a function `make_registry()` that returns two functions: `on(event)`, used as a decorator to register a handler, and `emit(event, *args, **kwargs)`, which calls every handler for that event in order and returns their results. Two registries must not share state.

#### Solution

```python
from collections import defaultdict


def make_registry():
    handlers = defaultdict(list)

    def on(event):
        def register(func):
            handlers[event].append(func)
            return func  # keep the original name usable
        return register

    def emit(event, /, *args, **kwargs):
        return [func(*args, **kwargs) for func in handlers.get(event, [])]

    return on, emit


on, emit = make_registry()


@on("order.paid")
def send_receipt(order_id, *, email):
    return f"receipt {order_id} to {email}"


@on("order.paid")
def update_stats(order_id, **_):
    return f"stats {order_id}"


print(emit("order.paid", 7, email="sara@example.com"))
print(emit("order.cancelled", 7))
```

```text
['receipt 7 to sara@example.com', 'stats 7']
[]
```

Points to say aloud:

- `handlers` lives in the closure, so each call to `make_registry` gets its own. No `nonlocal` is needed because we mutate the dict and never rebind the name.
- `emit` uses `handlers.get`, not `handlers[event]`. On a `defaultdict`, indexing would create an empty list for every unknown event.
- `event` is positional-only, so a handler may have its own keyword argument called `event`.
- Follow-up: what if a handler raises? Decide on purpose: stop, or collect errors and continue. Log either way.

### Problem 2: Bind arguments like Python does

Given a function and a call's arguments, return a dict with the final value of every parameter, including defaults. This is the core of a caching or audit decorator, where `f(1, 2)` and `f(a=1, b=2)` must be treated as the same call.

#### Solution

Don't write the matching rules yourself. `inspect.signature` knows them, and raises the same `TypeError` as a real call.

```python
import inspect


def bound_arguments(func, /, *args, **kwargs) -> dict:
    call = inspect.signature(func).bind(*args, **kwargs)
    call.apply_defaults()
    return dict(call.arguments)


def list_orders(user_id, *, status="open", limit=20):
    ...


print(bound_arguments(list_orders, 7))
print(bound_arguments(list_orders, user_id=7, limit=20))
```

```text
{'user_id': 7, 'status': 'open', 'limit': 20}
{'user_id': 7, 'status': 'open', 'limit': 20}
```

Both calls give the same dict, so they can share one cache key. The trade-off is speed: `inspect.signature` is slow compared with a normal call, so compute the signature **once** when the function is decorated and reuse it. FastAPI does the same kind of inspection at startup to learn what your endpoint needs.

## Recap

- `def` is a statement that creates a function object. Functions are values.
- Parameter order: positional-only `/`, normal, `*args`, keyword-only, `**kwargs`.
- Use keyword-only parameters for options and flags. Parameter names are part of your public API.
- Defaults are evaluated once, at `def` time. Use `None` for mutable or time-dependent defaults.
- Name lookup is Local, Enclosing, Global (module), Built-in. An assignment makes a name local to the whole function.
- `nonlocal` and `global` are only for rebinding, not for reading or mutating.
- Closures capture variables, not values, and read them when called. Watch out for loops.
- A closure suits one operation with fixed state. A class suits everything bigger.
- Module state and mutable defaults are shared by every request in a process.
