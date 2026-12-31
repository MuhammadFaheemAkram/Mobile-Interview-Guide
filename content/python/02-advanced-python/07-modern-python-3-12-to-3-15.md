---
title: "Modern Python: 3.12 to 3.15"
summary: "What each version from 3.12 to 3.15 added that interviewers mention, which changes can break a service, and how a team plans the upgrade."
level: advanced
tags: [python, versions, upgrade, deprecation, free-threading]
checked: 2026-12-23
---

## Overview

Python publishes one new feature version each October. Each one adds syntax and library features, makes some things faster, and removes old parts after a warning period.

Interviewers ask "what is new in Python?" for two reasons. They check that you follow the language. More importantly, they check your **judgement**: which features change how you write code, which are still experimental, and how you move a running service to a new version without an incident.

You don't need to remember every item. Know five or six features well, and know the upgrade process very well.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** those compilers find most problems when you build. Python finds a removed function only when that line runs. So a Python upgrade depends on tests and warnings much more than a Swift or Dart upgrade does.

## How it works: versions, support and warnings

### The release cycle

From 3.13 on, each version gets **two years of bug fixes**, then **three years of security fixes**. Versions 3.9 to 3.12 had one and a half years of bug fixes, then three and a half of security fixes. Both add up to five years.

| Version | Released | Status in December 2026 |
| --- | --- | --- |
| 3.15 | October 2026 | Bug fixes, newest |
| 3.14 | October 2025 | Bug fixes |
| 3.13 | October 2024 | Security fixes only |
| 3.12 | October 2023 | Security fixes only |
| 3.11 | October 2022 | Security fixes only |
| 3.10 | October 2021 | End of life |

After the **end of life**, nobody fixes security problems. Running such a version in production is a risk you must be able to explain.

### How something is removed

Python rarely removes a feature suddenly. The normal path has three steps.

```mermaid
flowchart TD
  A["Feature is deprecated in the docs"] --> B["Code emits DeprecationWarning"]
  B --> C["Usually two or more versions pass"]
  C --> D["Feature is removed: ImportError or AttributeError"]
```

- **Deprecated**: it works, but gives a `DeprecationWarning` and will be removed.
- **Soft deprecated**: don't use it in new code, but there is no plan to remove it. `re.match` is an example in 3.15: the clearer name is now `re.prefixmatch`.

By default, Python hides most `DeprecationWarning`s outside your main script. So a team can have hundreds and not know it. `pytest` shows them.

### The features to know, by version

| Version | Language | Runtime and library |
| --- | --- | --- |
| 3.12 | `class Box[T]`, `type` aliases, free nesting in f-strings | Own GIL per subinterpreter, `itertools.batched`, `distutils` removed |
| 3.13 | Defaults for type parameters | New REPL, experimental free-threaded build and JIT, `warnings.deprecated` |
| 3.14 | Lazy annotations, t-strings, `except A, B:` | Free-threading supported, `concurrent.interpreters`, `forkserver` default, `uuid7`, Zstandard |
| 3.15 | `lazy import`, `*` in comprehensions, `frozendict`, `sentinel` | UTF-8 default, sampling profiler, `TaskGroup.cancel` |

## Code examples

The 3.12 and 3.13 examples below run on 3.13. Blocks for 3.14 and 3.15 say so.

### 3.12: type parameters without `TypeVar`

```python
type Pair[T] = tuple[T, T]

def first[T](items: list[T]) -> T:
    return items[0]

class Box[T]:
    def __init__(self, value: T) -> None:
        self.value = value

pair: Pair[int] = (1, 2)
print(first(["a", "b"]), Box(3).value, pair)  # -> a 3 (1, 2)
```

`T` is declared where it is used and exists only there. Before 3.12 you wrote `T = TypeVar("T")` at module level and `Generic[T]` as a base class.

### 3.12: f-strings without the old limits

```python
user = {"tags": ["new", "vip"]}
print(f"tags: {", ".join(user["tags"])}")  # -> tags: new, vip
```

You can use the same quotes inside the braces, and also backslashes and comments. This is a syntax error in 3.11, so use it only when 3.12 is your lowest version.

### 3.13: mark your own code as deprecated

```python
import warnings

@warnings.deprecated("Use price_in_cents() instead")
def price() -> float:
    return 9.9

with warnings.catch_warnings(record=True) as caught:
    warnings.simplefilter("always")
    price()
print(caught[0].category.__name__)  # -> DeprecationWarning
print(caught[0].message)            # -> Use price_in_cents() instead
```

Type checkers understand it too, so the editor shows callers the message before they run anything.

### 3.14: annotations are evaluated only when needed

```python
# Python 3.14 or newer
class Node:
    parent: Node | None = None   # no quotes needed

    def add(self, child: Leaf) -> None: ...

class Leaf(Node): ...

print(Node.add.__annotations__["child"])  # -> <class '__main__.Leaf'>
```

Until 3.13, `Node` and `Leaf` here gave a `NameError`, because annotations ran while the class was being created. People used quotes or `from __future__ import annotations`. In 3.14 Python stores a small function and runs it only if someone asks for the annotations, as Pydantic and FastAPI do.

### 3.14: t-strings keep the parts apart

An f-string gives you a finished `str`. A **template string** gives you an object that still knows which parts were fixed text and which were inserted values.

```python
# Python 3.14 or newer
from html import escape
from string.templatelib import Interpolation, Template

def html(template: Template) -> str:
    parts = []
    for part in template:
        if isinstance(part, Interpolation):
            parts.append(escape(str(part.value)))   # never trust values
        else:
            parts.append(part)
    return "".join(parts)

name = "<script>"
print(html(t"<p>Hello {name}</p>"))  # -> <p>Hello &lt;script&gt;</p>
```

The function escapes only the value. With an f-string this is impossible: once the text is joined, you can't see what came from the user. The same idea can protect SQL or shell commands.

### 3.15: lazy imports

```python
# Python 3.15 or newer
import sys

lazy import sqlite3
lazy from decimal import Decimal

print("sqlite3" in sys.modules)   # -> False
_ = sqlite3.sqlite_version        # first use: the module is loaded here
print("sqlite3" in sys.modules)   # -> True
```

`import` normally finds, compiles and runs the module at once. With `lazy`, Python creates a small stand-in object, and the real import happens on first use. This makes command-line tools start faster, and also serverless functions that use only part of their code. `lazy` is allowed only at the top level of a module: inside a function or a `try` block it is a `SyntaxError`.

If your library must also support older versions, set a module variable. Older versions ignore it:

```python
__lazy_modules__ = ["json"]   # lazy on 3.15, a normal import before

import json

print(json.dumps({"ok": True}))  # -> {"ok": true}
```

### 3.15: `frozendict`, `sentinel` and unpacking

```python
# Python 3.15 or newer
LIMITS = frozendict(free=10, paid=1000)   # can't change, can be a dict key

MISSING = sentinel("MISSING")             # a unique "no value given" object

def update(name: str | None | MISSING = MISSING) -> str:
    return "not sent" if name is MISSING else f"set to {name}"

pages = [[1, 2], [3], [4, 5]]

print(isinstance(LIMITS, dict), {LIMITS: "ok"}[LIMITS])  # -> False ok
print(update(), "|", update(None))        # -> not sent | set to None
print([*page for page in pages])          # -> [1, 2, 3, 4, 5]
```

`frozendict` is hashable when all its keys and values are. It is **not** a subclass of `dict`, so `isinstance(x, dict)` is `False`. Check for `collections.abc.Mapping` instead.

### Profile a running service in 3.15

The new `profiling.sampling` module reads the call stacks of a running process from outside. You don't change code or restart anything.

```bash
# Which functions are slow, including waiting time
python -m profiling.sampling attach -a --flamegraph 12345

# One snapshot of every thread: useful when a process hangs
python -m profiling.sampling dump -a 12345

# The same for asyncio tasks, also the waiting ones
python -m profiling.sampling dump --async-aware 12345

# Since 3.14: the tree of asyncio tasks and who awaits whom
python -m asyncio pstree 12345
```

The old `cProfile` measures every call and slows the program down. It still works as an alias of `profiling.tracing`.

## Planning a version upgrade in a team

### The order of work

```mermaid
flowchart TD
  A["Check that dependencies support the new version"] --> B["Fix deprecation warnings on the old version"]
  B --> C["Run CI on old and new together"]
  C --> D["Release to staging, then to a small part of traffic"]
  D --> E["Move everything, then raise the minimum version"]
  E --> F["Use new syntax"]
```

1. **Dependencies first.** The most common blocker is a package with C or Rust code that has no **wheel** (a ready-built package) for the new version. Then `pip` or `uv` tries to compile it, and your slim image has no compiler.
2. **Fix warnings on the old version.** These changes are safe to merge today, one by one.
3. **Test both versions in CI.** The code must work on both until the move is complete.
4. **Release step by step.** Compare errors, latency and memory with the old version.
5. **Use new syntax last.** After the first `lazy import`, you can't go back to 3.14.

### Turn warnings into errors

Do this in the tests. Then nobody can add new use of old features.

```toml
[tool.pytest.ini_options]
filterwarnings = [
    "error::DeprecationWarning",
    # A library we can't fix today. Remove after its next release.
    "ignore::DeprecationWarning:old_library.*",
]

[tool.ruff]
target-version = "py313"
```

`target-version` tells Ruff the lowest version you support, so its upgrade rules (`UP`) suggest only syntax that you can use.

### Changes that really break services

| Version | Change | What you see |
| --- | --- | --- |
| 3.12 | `distutils`, `imp`, `asyncore` removed; no `setuptools` in a new venv | `ModuleNotFoundError` |
| 3.13 | 19 old modules removed, such as `cgi`, `crypt`, `telnetlib` | `ModuleNotFoundError` |
| 3.14 | Default process start on Linux is `forkserver`, not `fork` | Pickling errors, missing globals |
| 3.14 | `asyncio.get_event_loop()` no longer creates a loop | `RuntimeError` |
| 3.15 | Files without `encoding` are read as UTF-8 | `UnicodeDecodeError` on old files |
| 3.15 | `strptime` with a day but no year fails | `ValueError` |

Also plan for 3.16: the asyncio policy system and `asyncio.iscoroutinefunction` will be removed. Use `asyncio.run(..., loop_factory=...)` and `inspect.iscoroutinefunction`.

## Pitfalls and interview traps

> [!TRAP]
> **"Python 3.14 removed the GIL."** It did not. The **free-threaded build** is a separate, optional build. It became officially supported in 3.14, but the standard build still has the GIL.

> [!TRAP]
> **"The JIT makes Python 3.15 much faster."** The JIT is still experimental and not on by default. The release notes report about 7 to 8% on x86-64 Linux as an average of benchmarks, and single results go from slower to more than twice as fast. Measure your own service.

> [!TRAP]
> **"`lazy import` fixes circular imports."** It can hide one, because the import runs later. The two modules still depend on each other. Also, an error such as a missing package now appears on **first use**, perhaps in the middle of a request.

> [!TRAP]
> **t-strings are not "safer f-strings" by themselves.** A `Template` does nothing until a function processes it. The safety comes from that function.

> [!WARNING]
> **Python versions are not semantic versions.** 3.14 to 3.15 looks like a small step, but it can remove functions. Treat every October release as one that can break you.

## Interview questions

### Q1. How long is a Python version supported, and which one would you choose today?

Five years in total. From 3.13 on, that is two years of bug fixes and three years of security fixes.

For a new service in December 2026, I would choose 3.14. It still gets bug fixes, has had more than a year of real use, and libraries have wheels for it. 3.15 is only two months old. I would run CI on it now and move when our dependencies are ready.

I would not start on 3.13 or older, because they get only security fixes. If a service is still on 3.10, it is past its end of life, and I would plan that upgrade first.

### Q2. Which recent features have changed how you write code?

I would name three and say why.

The type parameter syntax from 3.12: `def first[T](items: list[T]) -> T`. Generic code is shorter, and it is clear where `T` belongs.

Lazy annotations in 3.14: classes can refer to each other without quotes, which is common in models with relationships.

Lazy imports in 3.15, for command-line tools and serverless functions, where start-up time matters. Before, we hid imports inside functions, and it was hard to see what a module needs.

Then I say which ones I **don't** use yet, such as the JIT in production, because it is still experimental.

### Q3. What are t-strings, and what problem do they solve?

A t-string looks like an f-string with the prefix `t`, but it returns a `Template` object, not a `str`. You can loop over it and see the fixed text and the inserted values separately.

The problem is injection. With an f-string, a value from a user is mixed into the text before any function can check it. With a t-string, an `html` or `sql` function receives both parts and can escape or bind each value.

It matters only when a library accepts templates. For database access, I still use SQLAlchemy expressions or bound parameters, which already keep values separate.

### Q4. What does this print, and what changed in 3.14?

```python
def load() -> str:
    try:
        raise ValueError("bad data")
    finally:
        return "ok"

print(load())  # -> ok
```

It prints `ok`, and the error disappears. A `return` in `finally` replaces everything, also an exception that is on its way out. The caller never learns that something failed.

The result is the same in 3.14, but the compiler now gives a `SyntaxWarning` for `return`, `break` or `continue` that leaves a `finally` block. The fix is to move the `return` after the block and keep only clean-up inside `finally`.

### Q5. What changed about annotations in 3.14, and who can be affected?

Before 3.14, Python evaluated each annotation when it defined the function or class. Now it stores them and evaluates them only when something asks.

Most application code just gets better: no quotes for names defined later, and less work at import. Code that **reads** annotations at run time can be affected: frameworks, dependency injection tools and custom decorators. They should use `annotationlib.get_annotations`, not read the class dictionary.

`from __future__ import annotations` still works, but it is deprecated. The release notes say that it won't be removed before 3.13 reaches its end of life in 2029. In practice: update Pydantic and similar libraries first, then Python.

### Q6. Is the free-threaded build ready for production?

It is officially supported since 3.14, so it is no longer an experiment of the core team. But it is a separate build, and the standard one still has the GIL.

The gain is real parallelism for CPU work in threads. The costs: single-threaded code is slower on average, from about 1% on macOS Arm to 8% on x86-64 Linux, C extensions must support it, and code that was safe only by luck under the GIL can now show race conditions.

For a normal web API that waits for a database, I would stay with the standard build and several processes. I would test free-threading for a CPU-heavy service with large shared data, where copying between processes is the real cost.

### Q7. How do you find what will break before an upgrade?

I use four sources, from cheap to expensive:

1. The "Porting" section and the "Removed" section of the release notes for **each** version I pass, not only the last one.
2. Static tools: Ruff's upgrade rules and the type checker with the new target version.
3. The test suite on the current version with `DeprecationWarning` as an error. This shows what future versions will remove.
4. The test suite on the new version, then staging with real traffic patterns.

Tests don't cover everything, so I also search for rare paths: scripts, scheduled jobs, admin commands and Dockerfiles. Those are the parts that fail one week later.

### Q8. After moving to 3.14 on Linux, a job with `ProcessPoolExecutor` fails. Why?

The default way to start processes on Linux changed from `fork` to `forkserver`.

With `fork`, a child is a copy of the parent, so it sees every global variable that the parent had set. With `forkserver`, a child starts from a clean process and imports your module again. A global that you filled at run time is not there, and functions and arguments must be **picklable** (convertible to bytes).

It worked on Linux and failed for colleagues on macOS already, because `spawn` is the default there.

The right fix is to pass data as arguments or set it up with the pool's `initializer`. As a temporary step, I can ask for `fork` explicitly with `mp_context`, but fork together with threads can deadlock, which is why the default changed.

### Q9. Why can 3.15 break a program that only reads a text file?

If you call `open("data.txt")` without an encoding, versions before 3.15 used the encoding of the machine. On many Windows computers that is not UTF-8. In 3.15 the default is UTF-8 everywhere.

So a file saved in an old Windows encoding was read correctly before, and now raises `UnicodeDecodeError` or shows wrong characters. On most Linux servers nothing changes.

The fix is to always give `encoding=`. To find such places before the upgrade, I run the tests with `-X warn_default_encoding`. If I need time, `PYTHONUTF8=0` brings back the old behaviour for the whole process.

### Q10. What does this print on 3.13? Why does it matter for the upgrade?

```python
import asyncio
from contextlib import contextmanager

@contextmanager
def timer():
    print("start")
    yield
    print("stop")

@timer()
async def query() -> None:
    print("query")

asyncio.run(query())
```

```text
start
stop
query
```

`stop` comes **before** `query`. Used as a decorator, the context manager closed as soon as the coroutine object was created, before its body ran. So the timer measured nothing.

In 3.15 this is fixed: the context stays open until the coroutine finishes. I like this example because it is a silent change. No warning appears, but durations, locks or transactions behave differently. Release notes need to be read for such changes, not only for removals.

### Q11. Would you upgrade on the day of a release?

> [!SENIOR]
> Use facts, not caution as a habit. The two examples below are in the official release notes.

No. I start testing in CI early, but production waits for a few patch releases.

Python 3.14.0 came with a new incremental garbage collector. Production users reported strong memory pressure, and 3.14.5 went back to the old one. In 3.15.0, a fix in the import system caused a new risk of deadlock when threads import at the same time. It was corrected in 3.15.2.

Neither problem would appear in a normal unit test. They need real load and time. So I watch memory and hung requests during a slow rollout, and keep the old image ready.

Waiting too long is also a risk: skipping three versions makes one large, dangerous upgrade. My usual rhythm is one version each year, about six months after its release.

### Q12. Your company has 40 Python services on five different versions. How do you plan the upgrade?

I would treat it as a programme with a clear order, not 40 separate tasks.

First, an inventory: version, owner, traffic, test coverage and native dependencies. Services past end of life go first, because they are a security risk.

Then I upgrade one small but real service completely and write down each problem. From that I build shared parts: a base image, a CI template that tests two versions, and a short guide. Shared internal libraries must support both versions before the services move.

Teams then upgrade in groups. I agree on a policy with managers: two supported versions, one planned upgrade each year. I report simple numbers, such as services per version. The hard part is priority, not code. I explain it as risk: after end of life, a security hole has no official fix.

### Q13. A teammate wants to add `lazy` to every import. What do you say?

I ask what problem we want to solve, and measure first with `python -X importtime`.

For a command-line tool, start-up time is what the user feels, so lazy imports for heavy packages make sense. For a web server that starts once and runs for days, a **normal** import is often better. It fails at start-up if a package is missing, so the deployment stops. With `lazy`, the first user request pays the loading time and gets the error.

Some modules also do work on import, for example they register SQLAlchemy models or Celery tasks. If they are never touched, that registration never happens.

So my rule would be: lazy for heavy, rarely used packages in tools and scripts, with a measured gain. To see the possible gain without editing any code, I can run the tool once with `-X lazy_imports=all`.

## Problem solving

### Problem 1: Find imports of removed modules

Write a function that takes Python source and returns the removed modules it imports, with line numbers. It must not run the code.

#### Solution

Text search finds comments and strings too. Parse the source with `ast` and look only at import statements.

```python
import ast

REMOVED = {"distutils": "3.12", "imp": "3.12", "asyncore": "3.12",
           "cgi": "3.13", "crypt": "3.13", "telnetlib": "3.13"}

def removed_imports(source: str) -> list[tuple[int, str, str]]:
    found = []
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Import):
            names = [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom) and node.level == 0:
            names = [node.module or ""]
        else:
            continue
        for name in names:
            top = name.split(".")[0]
            if top in REMOVED:
                found.append((node.lineno, top, REMOVED[top]))
    return sorted(found)

code = "import os, cgi\n# import imp\nfrom distutils.version import X\n"
print(removed_imports(code))  # -> [(1, 'cgi', '3.13'), (3, 'distutils', '3.12')]
```

`node.level == 0` skips relative imports such as `from .cgi import x`, which are your own modules. Time is linear in the size of the code. The limits: it can't see `importlib.import_module("cgi")`, and it doesn't check your dependencies, so also run it over the installed packages.

### Problem 2: "Not sent" is different from `None`

A PATCH function must tell three cases apart: no value given, `None` (clear the field), and a new value. It must work on 3.13 and be typed.

#### Solution

A default of `None` can't separate the first two. Use a unique object. Before the `sentinel` builtin of 3.15, a one-member enum is the form that type checkers understand.

```python
from enum import Enum

class Missing(Enum):
    MISSING = "MISSING"

MISSING = Missing.MISSING

def patch(user: dict, *, phone: str | None | Missing = MISSING) -> dict:
    if phone is MISSING:
        return user
    return {**user, "phone": phone}

user = {"phone": "123"}
print(patch(user))              # -> {'phone': '123'}
print(patch(user, phone=None))  # -> {'phone': None}
print(patch(user, phone="9"))   # -> {'phone': '9'}
```

Compare with `is`, never `==`. After the check, a type checker knows that `phone` is `str | None`. A plain `object()` also works at run time, but it has no useful `repr` and its type is just `object`, so the checker can't help. In 3.15 this becomes `MISSING = sentinel("MISSING")`.

## Recap

- One feature version each October, five years of support. 3.14 and 3.15 get bug fixes now, and 3.10 is past its end of life.
- 3.12: `[T]` syntax, `type` aliases, free f-strings, `batched`. `distutils` is gone.
- 3.13: new REPL, first free-threaded build and JIT, 19 old modules removed.
- 3.14: lazy annotations, t-strings, subinterpreters in the library, `forkserver` by default, free-threading supported but optional.
- 3.15: `lazy import`, `frozendict`, `sentinel`, unpacking in comprehensions, UTF-8 by default, a sampling profiler.
- Fix deprecation warnings on the old version first, and make them errors in tests.
- Read the notes of every version you pass, also for silent behaviour changes.
- Wait for a few patch releases before production, but don't skip years.
- Use new syntax only after every environment has moved.
