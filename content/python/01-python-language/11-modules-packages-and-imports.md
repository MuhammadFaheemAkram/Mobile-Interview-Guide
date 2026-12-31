---
title: Modules, Packages and Imports
summary: "What really happens when Python runs an import line, why the same module loads only once, and how to fix circular imports, wrong paths and slow start-up."
level: core
tags: [python, modules, packages, imports, circular-imports]
checked: 2026-12-23
---

## Overview

A **module** is one `.py` file. A **package** is a folder of modules. `import` finds a module, **runs its code from top to bottom once**, and gives you an object that holds the names it defined.

That middle part is the surprise. An import isn't an instruction to a compiler. It is code that executes while your program is running. If the file connects to a database at the top, importing it connects to a database.

Interviewers ask about imports because most "it works on my machine" problems in Python start here: `ModuleNotFoundError` on the server, circular imports in a growing codebase, a script that breaks when it moves to another folder.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** those compilers read all the files before they produce a program, so two files can freely mention each other. Python runs one file at a time, in the order of the imports. That is why circular imports are a daily Python problem, and why the order of lines at the top level matters.

## How it works under the hood

### The steps of an import

```mermaid
flowchart TD
  A["import shop.orders"] --> B{"In sys.modules?"}
  B -->|yes| F["Bind the name"]
  B -->|no| C["Search sys.path for the file"]
  C --> D["Create an empty module, add to sys.modules"]
  D --> E["Run the file inside that module"]
  E --> F
```

1. **Check the cache.** `sys.modules` is a dict of every module loaded so far. If the name is there, Python uses that object and runs nothing.
2. **Find the file.** Python walks through the folders in `sys.path`, in order. The first match wins.
3. **Create the module object** and put it in `sys.modules`, *before* running the code.
4. **Execute the code.** Each `def`, `class` and assignment adds a name to the module.
5. **Bind a name** in the file that wrote the import.

If the code raises an exception, Python removes the module from `sys.modules`, so the next import tries again.

You can watch the cache work. These lines write a small module to disk and import it twice:

```python
import sys
from pathlib import Path

Path("rates.py").write_text("print('loading rates')\nVAT = 20\n")

import rates                       # -> loading rates
import rates                       # nothing printed: cached

print(rates.VAT)                   # -> 20
print(sys.modules["rates"] is rates)  # -> True
```

So a module is effectively a **singleton** inside one process: every importer shares the same object. This is why a module-level `settings` object or logger works well. It is also why such state is *not* shared between processes. Four web workers import four separate copies.

Python also saves the compiled bytecode in `__pycache__`, so the next start can skip compiling. The code still runs again. Only the parsing is saved.

### Where Python looks: `sys.path`

`sys.path` is a list of folders. It normally contains, in this order:

1. The folder of the script (`python app/main.py` gives `app/`), or the current folder for `python -m` and `python -c`.
2. Folders from the `PYTHONPATH` environment variable.
3. The standard library.
4. `site-packages`, where installed libraries live. A virtual environment has its own.

The first entry explains two famous problems.

**Shadowing.** A file of yours called `random.py` or `logging.py` is found before the standard one. Since 3.13 the error message suggests the reason: "consider renaming ... since it has the same name as the standard library module".

**Different start, different path.** The same project behaves differently depending on how you start it:

| Command | First entry of `sys.path` | `import shop` |
| --- | --- | --- |
| `python shop/main.py` | the `shop/` folder | fails |
| `python -m shop.main` | the current folder | works |

### Packages and `__init__.py`

`__init__.py` runs when the package is first imported, **before** any module in it. `import shop.orders` runs `shop/__init__.py`, then `shop/orders.py`.

It has two good uses: marking the folder as a package, and offering a short public API:

```python
# shop/__init__.py
from shop.orders import Order, place_order

__all__ = ["Order", "place_order"]
```

Now users write `from shop import Order`. `__all__` lists the public names. It controls `from shop import *`, and linters and type checkers use it to know that these imports are exported on purpose.

The price: importing any small part of the package now loads everything that `__init__.py` imports. Keep it short.

A folder *without* `__init__.py` also imports, as a **namespace package**. That feature lets several installed distributions share one top-level name. In an application it is usually an accident, and some tools skip such folders. Add the file.

Importing a package doesn't load its submodules. `import xml` followed by `xml.etree` raises `AttributeError` until something runs `import xml.etree`.

### Absolute and relative imports

```python
# inside shop/api/routes.py
from shop.services.orders import place_order   # absolute
from ..services.orders import place_order      # relative: up one package
from . import schemas                          # relative: same package
```

Absolute imports are clear and survive moving the file that contains them. Relative imports survive renaming the whole package. PEP 8 recommends absolute ones and accepts simple relative ones. Choose one style for the team and let Ruff enforce it.

Relative imports use the module's package name, not its folder. Run a file directly and it has no package, so you get `attempted relative import with no known parent package`.

### `if __name__ == "__main__"`

Every module has a `__name__`. For an imported module, it is the module's name. For the file you start, it is the string `"__main__"`. So this block runs only when the file is started, and not when it is imported:

```python
def main() -> None:
    print("running as", __name__)

if __name__ == "__main__":
    main()  # -> running as __main__
```

It keeps tests and other modules from starting your program by accident. It is also required for `multiprocessing` with the `spawn` and `forkserver` methods, because each child process imports your main file again.

`python -m shop.main` finds the module through the import system and runs it as `__main__`. If you run a package, `python -m shop`, Python runs `shop/__main__.py`.

### What `from x import y` really does

`from config import TIMEOUT` loads the module and then copies the **reference** into a new name in your file. It isn't a live link:

```python
from pathlib import Path
Path("config.py").write_text("TIMEOUT = 5\n")

import config
from config import TIMEOUT

config.TIMEOUT = 30          # someone changes the setting

print(TIMEOUT)               # -> 5
print(config.TIMEOUT)        # -> 30
```

This is the reason behind the rule "patch where the name is used" in tests. If `orders.py` says `from mailer import send`, replacing `mailer.send` doesn't affect the copy inside `orders`.

## Code examples

### A circular import, step by step

Two modules that need each other:

```python
# shop/orders.py
from shop.users import User

class Order:
    def __init__(self, owner: User) -> None:
        self.owner = owner
```

```python
# shop/users.py
from shop.orders import Order

class User:
    def orders(self) -> list[Order]:
        return []
```

`import shop.orders` fails:

```text
ImportError: cannot import name 'Order' from partially initialized module
'shop.orders' (most likely due to a circular import)
```

Follow the steps. `orders` is created and starts to run. Its first line imports `users`. `users` starts, and its first line asks for `Order` from `shop.orders`. That module *is* in `sys.modules`, but it is still at line 1, so `Order` doesn't exist yet.

```mermaid
sequenceDiagram
  participant M as main
  participant O as orders
  participant U as users
  M->>O: import, starts running
  O->>U: import, starts running
  U->>O: asks for Order
  O-->>U: not defined yet
  U-->>O: ImportError
  O-->>M: ImportError
```

### Four ways to fix it

**1. Remove the cycle.** Move the shared part to a third module that both import, or turn one dependency around. This is the real fix, because a cycle usually means that two files are one unit or that a layer points the wrong way.

**2. Import only for types.** Very often, one direction exists only for annotations:

```python
# shop/users.py
from __future__ import annotations      # not needed on 3.14+
from typing import TYPE_CHECKING

if TYPE_CHECKING:                       # False at run time
    from shop.orders import Order

class User:
    def orders(self) -> list[Order]:
        return []
```

`TYPE_CHECKING` is `False` when the program runs and treated as true by type checkers. On Python 3.14 and later, annotations are evaluated only when someone asks for them. On older versions, the `__future__` line (or quotes around the type) does the job.

**3. Import the module, not the name.** `import shop.orders as orders` works if you use `orders.Order` only inside functions. By the time a function runs, both modules are complete.

**4. Import inside the function.** This delays the import to the first call. It is fine as a quick repair or for a rarely used heavy library. As a habit, it hides the design problem.

### SQLAlchemy models in separate files

Two models that point to each other are the most common cycle in a backend. SQLAlchemy is built for this: a relationship can name the other class as a string, and SQLAlchemy looks it up later in its own registry.

```python
# app/models/user.py
from __future__ import annotations
from typing import TYPE_CHECKING
from sqlalchemy.orm import Mapped, mapped_column, relationship
from app.models.base import Base

if TYPE_CHECKING:
    from app.models.order import Order

class User(Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    orders: Mapped[list[Order]] = relationship(back_populates="user")
```

There is one condition. Both files must have been imported before you first use the models. If nobody imported `order.py`, creating a `User` fails with `expression 'Order' failed to locate a name ('Order')`. So import every model in one place:

```python
# app/models/__init__.py
from app.models.base import Base
from app.models.order import Order
from app.models.user import User

__all__ = ["Base", "Order", "User"]
```

Alembic needs the same thing. If its `env.py` imports only `Base`, autogenerate sees an empty model list and can propose dropping your tables.

### Finding a slow import

`-X importtime` prints the time of each import. Times are in microseconds, and the second column includes everything the module imports itself:

```bash
python -X importtime -c "import app.main" 2> imports.txt
sort -t'|' -k2 -n imports.txt | tail
```

```text
import time: self [us] | cumulative | imported package
import time:       391 |     210972 | pandas
```

These are real numbers from one run: `import pandas` took about 0.2 seconds. If one admin endpoint needs pandas, every worker, test run and command line call pays for it.

### Lazy imports in Python 3.15

Python 3.15 added a keyword for this. A lazy import stays at the top of the file, but the module loads when you first use the name:

```python
lazy import pandas as pd
lazy from app.reports.pdf import render_pdf

def export_csv(rows: list[dict]) -> str:
    return pd.DataFrame(rows).to_csv(index=False)   # pandas loads here
```

The rules:

- Only at module level. Not inside functions, classes or `try` blocks, and not with `import *`.
- If the module is missing, the error comes at **first use**, not at start-up.
- `python -X lazy_imports=all` makes eligible top-level imports lazy without changing code. Useful for an experiment.
- For code that must also run on older versions, set `__lazy_modules__ = ["pandas"]` at the top of the file. Older versions ignore it.

Before 3.15, the usual way is an import inside the function.

> [!SENIOR]
> Lazy imports change *when* code runs, so they break modules that are imported for their side effects: SQLAlchemy models, Celery tasks, routes added by a decorator. If the name is never used, the registration never happens. In a long-running server you often want the opposite, too: load everything at start-up, so the first user doesn't wait and a missing package fails the deploy. Lazy imports help most in command line tools and serverless functions.

## Pitfalls and interview traps

> [!TRAP]
> **"Importing a module twice runs it twice."** It runs once per process. The exception is a file loaded under two names, for example as `__main__` and as `shop.state`. Then you get two copies of its classes and variables, and `isinstance` checks fail in confusing ways.

> [!TRAP]
> **`from config import DEBUG` and later changing `config.DEBUG`.** Your copy doesn't change. Read it as `config.DEBUG` if it can change, or better, don't change it.

> [!TRAP]
> **Fixing imports with `sys.path.append("..")`.** It depends on the current folder and hides the real problem. Start the program with `python -m`, or install the project in the environment.

> [!WARNING]
> **Work at import time.** Connecting to a database, reading a secret or calling an API at the top of a module makes the file impossible to import in a test. It also makes a network problem look like an import problem. Do it in a function that start-up calls.

> [!TRAP]
> **`TYPE_CHECKING` imports for types that are needed at run time.** FastAPI and Pydantic read annotations while the program runs. If a request model is imported only under `TYPE_CHECKING`, they can't find it. Keep a real import for these.

## Interview questions

### Q1. What happens when Python executes `import foo`?

First it looks in `sys.modules`. If `foo` is there, it binds the name and finishes. If not, it searches the folders in `sys.path`, creates an empty module object, puts it in `sys.modules`, and runs the file's code inside that module. Finally it binds the name `foo` in the importing file.

Two consequences are worth saying. The code runs once per process, so module-level objects are shared by all importers. And the module goes into the cache *before* its code runs, so in a circular import another file can see it half finished. That is where the "partially initialized module" error comes from.

### Q2. What is the difference between a module and a package?

A module is a single file with Python code. A package is a module that can contain other modules: normally a folder with an `__init__.py`. When you import the package, its `__init__.py` runs, and the names defined there become attributes of the package.

A folder without `__init__.py` can still be imported as a namespace package, whose parts may come from several places. That is meant for organisations that publish several libraries under one name.

In an application I always add `__init__.py`. It avoids surprises with test discovery and packaging tools, and an empty file is enough.

### Q3. What is `if __name__ == "__main__"` for?

Python sets `__name__` to `"__main__"` in the file it starts, and to the module name in every imported file. So the block runs only when the file is executed directly.

It lets one file be both a script and an importable module. Tests can import its functions without starting the program.

It is also necessary with `multiprocessing` when child processes don't start by copying the parent. With `spawn` or `forkserver`, the child imports the main file again. Without the guard, it would try to start more children. `forkserver` is the default on Linux since Python 3.14, so older code without the guard can suddenly fail after an upgrade.

### Q4. What does this print?

```python
from pathlib import Path

Path("counter.py").write_text(
    "total = 0\n"
    "def add():\n"
    "    global total\n"
    "    total += 1\n"
)

import counter
from counter import add, total

add()
add()
print(total, counter.total)  # -> 0 2
```

`from counter import total` creates a new name in my file that points to the number 0. `add()` uses `global total`, which is the variable of the `counter` module. It makes *that* name point to a new integer. My name still points to 0.

`counter.total` reads the attribute from the module at that moment, so it shows 2.

If `total` were a list and `add` appended to it, both would show the change, because both names would point to the same list. The difference is rebinding a name against mutating an object.

### Q5. Why does `python app/main.py` fail with `ModuleNotFoundError: No module named 'app'`, while `python -m app.main` works?

When you run a file by path, Python puts that file's folder, `app/`, first in `sys.path`. From inside `app/`, there is no folder called `app`, so the import fails. With `-m`, Python puts the current folder first, finds `app` as a package, and runs the module as part of it. Relative imports work too, because the module knows its package.

So I start applications with `-m` or through an installed entry point. `uvicorn app.main:app` works from the project root for a similar reason: it adds the current folder to the path.

In production I prefer installing the project into the virtual environment. Then the import works from any folder.

### Q6. What is wrong with this code, and how do you fix it?

```python
# app/services/orders.py
from app.services.emails import send_receipt

def place_order(cart): ...
def order_total(order): ...
```

```python
# app/services/emails.py
from app.services.orders import order_total

def send_receipt(order):
    return f"You paid {order_total(order)}"
```

It is a circular import. Importing `orders` first starts `emails`, which asks for `order_total` before `orders` has defined it. We get an `ImportError` about a partially initialised module.

A local import inside `send_receipt` would stop the error. But I would look at the design. `order_total` is a pure calculation, and both modules need it. I would move it to `pricing.py`. Or I would pass the total into `send_receipt`, so the email module doesn't know about orders at all.

The second one is my favourite, because emails should be a low-level helper and shouldn't depend on business code.

### Q7. Absolute or relative imports: which do you prefer?

Absolute, for most code: `from app.orders.service import place_order`. The reader sees where the name comes from, a search finds every use, and the line still works if I move the file that contains it.

Relative imports are reasonable inside one small package, for example `from .schemas import OrderRead`. The package can then be renamed or moved as a unit without edits. I avoid going up more than one level, because `from ...core.db import x` is hard to read and breaks on every move.

The more important point is consistency. Ruff has a rule that bans relative imports from parent packages (`TID252`), so nobody argues about it in reviews.

### Q8. Is importing thread-safe? Can two threads load the same module twice?

Python holds a lock per module while it is being imported. If two threads import the same module for the first time, one runs the code and the other waits. So the module body runs once.

What isn't protected is what I do with the module's state later. A module-level dict used as a cache is shared by all threads, and a check-then-write sequence on it needs its own lock.

There is also a deadlock risk if module code starts a thread and waits for it, and that thread imports the same module. That is another reason to keep start-up work out of the top level of a module.

### Q9. How would you use a module as a singleton? Is it a good idea?

I create the object at module level, for example `settings = Settings()` in `config.py`, and import it everywhere. The import cache guarantees one object per process. It is simpler than the Singleton pattern from other languages.

It works well for things that never change and need no clean-up: settings, loggers, compiled regular expressions. It is a poor fit for a database engine or an HTTP client. They need async set-up and clean shutdown, and tests want to replace them. For those I create the object in the application's lifespan and pass it through dependency injection.

I also remember the limit: one object per *process*. A counter or cache in a module isn't shared between four workers. Shared state belongs in Redis or Postgres.

### Q10. What does `importlib.reload` do, and why isn't it used in production?

It runs the module's code again inside the same module object. New definitions replace the old ones there. But everything that already took a reference keeps the old one: `from x import f` in other files, existing objects of an old class, registered callbacks. So half of the program uses new code and half uses old code. `isinstance` between an old object and the new class returns `False`.

It is fine in a notebook. For development servers, tools such as `uvicorn --reload` restart the whole process instead, because this is the only reliable way.

In production I deploy by starting new processes and stopping the old ones. For values that must change while running, I use configuration or feature flags and not new code.

### Q11. What changed with lazy imports in Python 3.15?

There is now explicit syntax: `lazy import pandas`. Python binds a small placeholder, and the real import happens when the name is first used. Before that, people moved imports into functions, which scattered them over the file.

The gain is start-up time and memory for programs that use only a part of their dependencies, such as command line tools, serverless functions and test runs.

The trade-offs are about timing. A missing package now fails at first use instead of at start-up. The first request that touches the name pays the loading time. And modules imported for side effects, like model or task registration, must stay normal imports.

For a web server I would keep normal imports for everything on the main path, and make only heavy, rarely used libraries lazy.

> [!SENIOR]
> Good judgement here is choosing the failure you want. A server should fail during the deploy, not at 3 a.m. on the first PDF export. If you do use lazy imports in a service, add a test or a start-up check that really touches them.

### Q12. Your test suite takes eight seconds before the first test runs. How do you investigate?

That time is mostly imports, so I measure: `python -X importtime` with the application's main module, sorted by cumulative time. Usually one of three things shows up.

A heavy library, such as pandas or a cloud SDK, imported for one feature. I make it lazy or move it inside the function. An `__init__.py` that imports the whole package, so touching one helper loads everything. I shorten it. Or real work at import time: reading a remote secret, connecting to a database, building a large table. I move that into a start-up function.

I do the biggest one first and measure again. Then I protect the result with a small CI check, for example a test that starts a new Python process, imports the app, and asserts that `"pandas"` isn't in `sys.modules`. Without it, the problem comes back in two months.

### Q13. Circular imports keep appearing in a codebase with twenty developers. What do you do beyond fixing each one?

I treat them as a sign that there are no agreed dependency directions. So first I would write down the rule: for example, routers import services, services import repositories, and feature packages talk to each other only through a small public module.

Then I would make a tool enforce it. `import-linter` lets us declare layers and fails the CI build when an import breaks them. For an existing codebase, I would list the current violations as allowed exceptions, block new ones, and remove the old ones step by step.

Common causes have standard answers. Models use string names in relationships and a `TYPE_CHECKING` import. Shared types and constants move to a low-level module that imports nothing from the app. For "when X happens, also do Y", an event or a callback removes the back reference.

I would also stop accepting function-level imports without a comment that gives the reason. They make the error disappear and keep the cycle.

### Q14. What is the `src` layout, and what does it have to do with imports?

In the `src` layout, the package lives in `src/shop/` and not in the project root. The root folder is often on `sys.path`, because you run commands from there. With a flat layout, `import shop` then works even if the project isn't installed, and tests may pass on code that is missing from the built package.

With `src/`, the import works only after the project is installed, normally in editable mode, which `uv sync` does for a packaged project. So tests see the package as a user would.

For a library, I always use `src`. For a service that runs from a Docker image and is never published, a flat `app/` folder is fine and common. The Project Layout, Packaging and Publishing topic goes deeper.

## Problem solving

### Problem 1: A plugin loader

An application should load every module in its `plugins` package at start-up. Each plugin registers a command with a decorator. One broken plugin must not stop the others. Write the loader.

#### Solution

Use `pkgutil` to list the modules and `importlib` to import each by name. First, a registry and two plugin files for the demo, one of them broken:

```python
from pathlib import Path

Path("registry.py").write_text('''
COMMANDS = {}

def command(name):
    def register(func):
        COMMANDS[name] = func
        return func
    return register
''')
Path("plugins").mkdir()
Path("plugins/__init__.py").touch()
Path("plugins/broken.py").write_text("import not_installed\n")
Path("plugins/hello.py").write_text('''
from registry import command

@command("hello")
def hello(name):
    return f"Hello {name}"
''')
```

Then the loader:

```python
import importlib
import pkgutil
from types import ModuleType

def load_plugins(package: ModuleType) -> dict[str, Exception]:
    failed: dict[str, Exception] = {}
    for info in pkgutil.iter_modules(package.__path__):
        name = f"{package.__name__}.{info.name}"
        try:
            importlib.import_module(name)
        except Exception as error:      # a boundary: isolate each plugin
            failed[name] = error
    return failed

import plugins
from registry import COMMANDS

print(load_plugins(plugins))
print(COMMANDS["hello"]("Sam"))
```

```text
{'plugins.broken': ModuleNotFoundError("No module named 'not_installed'")}
Hello Sam
```

The import *is* the registration: running the file runs the decorator. That is why these modules must not be lazy.

In an interview, add two remarks. Importing a plugin runs its code with all your permissions, so only load plugins you trust. And for plugins installed as separate packages, the standard way is **entry points**, read with `importlib.metadata.entry_points()`, not a folder scan.

### Problem 2: Prove that a heavy module isn't loaded

A colleague moved `import decimal` into a function to speed up start-up. Write a check that fails if someone moves it back to the top.

#### Solution

The current process may already have loaded it, so ask a **new** Python process, and look at `sys.modules` there.

```python
import subprocess, sys
from pathlib import Path

Path("invoice.py").write_text('''
def total(amounts):
    from decimal import Decimal
    return sum(Decimal(a) for a in amounts)
''')

def loaded_after_import(module: str, heavy: str) -> bool:
    code = f"import sys, {module}; print({heavy!r} in sys.modules)"
    result = subprocess.run(
        [sys.executable, "-c", code],
        capture_output=True, text=True, check=True,
    )
    return result.stdout.strip() == "True"

print(loaded_after_import("invoice", "decimal"))  # -> False
```

A test that only checks `sys.modules` in its own process would be wrong: another test may have imported `decimal` earlier. This kind of false result, which depends on test order, is a good thing to mention.

## Recap

- `import` runs the file once per process and caches the module in `sys.modules`.
- The module enters the cache before its code runs. That makes circular imports fail half way.
- `sys.path` decides what is found. The script's folder or the current folder comes first.
- Start applications with `python -m package.module`, not with a file path.
- `from x import y` copies a reference. Later changes to `x.y` don't reach you.
- Fix cycles by moving shared code or turning a dependency around. Use `TYPE_CHECKING` when only types need the import.
- Import all SQLAlchemy models in one place, so relationships and Alembic can find them.
- Keep the top level of a module free of connections, secrets and slow work.
- `lazy import` (3.15) delays loading until first use. Don't use it for modules that register things.
- Measure start-up with `-X importtime` before you change anything.
