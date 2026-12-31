---
title: Advanced Typing and Static Checkers
summary: "TypedDict, NewType, overloads, type guards and exhaustiveness, how mypy, pyright and ty differ, and how to bring types to a large untyped codebase."
level: senior
tags: [python, typing, mypy, pyright, ty, code-quality]
checked: 2026-12-23
---

## Overview

Basic hints say "this is an `int`". The tools in this topic say more precise things: "this dictionary has exactly these keys", "this number is an order id, not a user id", "every status is handled".

The second half is about the programs that check your hints, called **static checkers**, and about using one in a real team. A checker nobody runs is worth nothing. A checker so strict that everyone silences it is not worth much more.

Interviewers ask about these because:

- The answers show whether you have worked in a typed codebase or only read about one.
- "How would you add types to 200,000 lines of old Python?" is a real senior question about risk and people, not syntax.
- Typing changed recently. Python 3.14 changed when annotations are evaluated, and that affects FastAPI and Pydantic code.

## How it works under the hood

### Two worlds: static and run time

Every feature here works mostly in one world. Knowing which one answers half of the interview questions.

| Feature | Checker sees | Run time does |
| --- | --- | --- |
| `TypedDict` | A dict with known keys | A plain `dict`, no checks |
| `NewType` | A separate type | Returns the value unchanged |
| `overload` | Several signatures | Only the last definition runs |
| `TypeIs`, `TypeGuard` | Narrows the type | Your function returns a bool |
| `Annotated` | The first type only | Extra data that libraries read |
| `assert_never` | Must be unreachable | Raises `AssertionError` |

### TypedDict: a dictionary with known keys

Use it when the data must stay a dictionary, for example JSON you pass on, or keyword options.

```python
from typing import NotRequired, TypedDict


class ProductRow(TypedDict):
    id: int
    name: str
    colour: NotRequired[str]


def title(row: ProductRow) -> str:
    colour = row.get("colour")
    return f"{row['name']} ({colour})" if colour else row["name"]


print(title({"id": 1, "name": "cup"}))      # -> cup
print(type(ProductRow(id="x", name="cup")))  # -> <class 'dict'>
```

The checker reports a missing key, an unknown key or a wrong value type. At run time there is only a dictionary, and the wrong `id="x"` is accepted.

`NotRequired[str]` means that the key may be absent. `str | None` means that the key is present but its value may be `None`. Python 3.15 adds `closed=True`, which says that no other keys are allowed.

### NewType: same value, different meaning

`order_id` and `user_id` are both integers, and swapping them is an easy bug. `NewType` makes them different types for the checker, at almost no cost.

```python
from typing import NewType

OrderId = NewType("OrderId", int)
UserId = NewType("UserId", int)


def cancel(order_id: OrderId, by: UserId) -> str:
    return f"order {order_id} cancelled by {by}"


print(cancel(OrderId(7), UserId(42)))  # -> order 7 cancelled by 42
print(type(OrderId(7)))                # -> <class 'int'>
```

`cancel(UserId(42), OrderId(7))` runs, but the checker reports it: `expected "OrderId"`. A plain alias, `type OrderId = int`, would not help, because an alias is only another name.

### Overloads: the result depends on the arguments

Sometimes the return type depends on how you call the function. `@overload` lists the possible signatures. Only the final definition, without the decorator, has a body that runs.

```python
import os
from typing import overload


@overload
def setting(name: str) -> str | None: ...
@overload
def setting(name: str, default: str) -> str: ...
def setting(name: str, default: str | None = None) -> str | None:
    return os.environ.get(name, default)


region = setting("APP_REGION", "eu-west-1")
print(region.upper())  # -> EU-WEST-1
```

With a default, the result is `str`, so `.upper()` is allowed. Without one it is `str | None`, and the caller must check.

### TypeIs and TypeGuard: your own narrowing

`isinstance` can't answer "is this a list of strings?". You write a function that returns a boolean and tell the checker what `True` means.

```python
from typing import TypeGuard, TypeIs


def is_number(value: object) -> TypeIs[int | float]:
    return isinstance(value, int | float) and not isinstance(value, bool)


def all_text(values: list[object]) -> TypeGuard[list[str]]:
    return all(isinstance(v, str) for v in values)


data: list[object] = ["a", "b"]
if all_text(data):
    print(", ".join(data))  # -> a, b
```

| | `TypeIs[X]` (3.13) | `TypeGuard[X]` (3.10) |
| --- | --- | --- |
| Result `True` | narrows to `X` | becomes `X` |
| Result `False` | removes `X` | tells nothing |
| `X` must fit the input type | yes | no |
| Use it for | most checks | containers such as `list[str]` |

The checker believes your function, even when it is slightly wrong. `is_number(True)` returns `False`, but a `bool` is an `int`. So for a `bool | str`, the checker thinks that the `else` branch holds only a `str`. `TypeIs` is right only when `False` really means "not `X`".

### Never and exhaustiveness

`Never` is the type with no values. If the checker thinks a variable is `Never`, that code can't be reached. `assert_never(x)` uses this to prove that you handled every case.

```python
from enum import StrEnum
from typing import assert_never


class Status(StrEnum):
    OPEN = "open"
    PAID = "paid"
    VOID = "void"


def label(status: Status) -> str:
    match status:
        case Status.OPEN:
            return "Waiting for payment"
        case Status.PAID:
            return "Paid"
        case Status.VOID:
            return "Cancelled"
        case _:
            assert_never(status)


print(label(Status.PAID))  # -> Paid
```

Add a fourth status and forget it here, and mypy fails the build:

```text
error: Argument 1 to "assert_never" has incompatible type "Literal[Status.REFUNDED]";
expected "Never"  [arg-type]
```

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** this is how you get the exhaustive `switch` of Swift enums, or `when` over a sealed class. Python doesn't give it to you by default. You have to add the last `case _: assert_never(...)` yourself.

### Annotated: a type plus data for a library

`Annotated[int, Field(gt=0)]` means `int` to the checker. The rest is extra data that a library can read. You can give the whole thing a name and reuse it:

```python
from typing import Annotated, get_type_hints

from pydantic import BaseModel, Field

PositiveInt = Annotated[int, Field(gt=0)]


class Line(BaseModel):
    sku: str
    quantity: PositiveInt


def plain(limit: Annotated[int, "max 100"]) -> None: ...


print(get_type_hints(plain)["limit"])  # -> <class 'int'>
print(get_type_hints(plain, include_extras=True)["limit"].__metadata__)
# -> ('max 100',)
```

FastAPI works in the same way: in `Annotated[Session, Depends(get_session)]`, the checker sees `Session` and FastAPI sees the dependency.

### When annotations are evaluated

An annotation is an expression, so it matters when Python evaluates it. There are three models in use:

| Mode | What happens | Effect |
| --- | --- | --- |
| Up to 3.13 | Evaluated when `def` or `class` runs | A later class must be quoted: `"Order"` |
| `from __future__ import annotations` | Kept as text | Libraries must evaluate the strings |
| 3.14 and newer | Evaluated only when somebody asks | No quotes needed, real objects |

So on 3.14 this works without quotes or an import:

```python
class Order:
    def merge(self, other: Order) -> Order: ...   # NameError on 3.13

print(Order.merge.__annotations__["other"])  # -> <class '__main__.Order'>
```

Tools that read annotations should use `annotationlib.get_annotations()` on 3.14. The `__future__` import is now deprecated. It will not be removed before Python 3.13 reaches its end of life in 2029.

### Stub files

A **stub file** has the extension `.pyi` and contains only signatures. It gives types to code that can't have them inline, such as a C or Rust extension or an old library.

```python
# pricing.pyi, next to pricing.py
def quote(sku: str, *, quantity: int = ...) -> int: ...
```

If a stub exists, the checker reads it and ignores the `.py` file. A wrong stub is therefore worse than none. Three facts to know:

- Types for the standard library come from **typeshed**, a collection of stubs that is shipped inside every checker.
- Many older packages have a separate stub package, such as `types-PyYAML`.
- If you publish a typed package, include an empty file called `py.typed`. Without it, checkers may ignore your hints.

### mypy, pyright and ty

All three follow the same typing specification. They differ in defaults, speed and how much they infer.

| | mypy 2.5 | pyright 1.1 | ty 1.5 |
| --- | --- | --- | --- |
| Made by | Python community | Microsoft | Astral |
| Written in | Python, compiled | TypeScript | Rust |
| Strong at | Plugins, long history in CI | Inference, editor | Speed, editor |
| Unannotated functions | Skipped by default | Checked | Checked, but forgiving |

The last row surprises people. mypy finds nothing wrong here in its default mode, because the function has no annotations:

```python
def total(prices):
    return sum(prices) + "x"   # mypy: silent. pyright: error.
```

They also disagree on details. For `def pick[T](a: T, b: T) -> T`, the call `pick("a", 1)` is `object` in mypy and `str | int` in pyright. So choose **one** checker as the judge in CI. Developers may use another in the editor, but only one can fail the build.

Pyright drives the Python support in VS Code, through Pylance. ty is the newest and the fastest, and it is made by the team behind Ruff and uv. mypy still matters where you need a plugin, such as the one for Django models.

## Code examples

### The path to a typed codebase

```mermaid
flowchart TD
  A["Checker runs in CI, gentle settings"] --> B["New modules are strict"]
  B --> C["Type shared models and signatures"]
  C --> D["Make important old modules strict"]
  D --> E["Count of ignores may only fall"]
  E -->|next module| C
```

### A configuration that grows with the codebase

Start gentle everywhere and be strict where it counts. In mypy you do it with overrides per module:

```toml
[tool.mypy]
python_version = "3.13"
files = ["src"]
warn_unused_ignores = true
warn_redundant_casts = true
enable_error_code = ["ignore-without-code"]

[[tool.mypy.overrides]]
module = ["shop.billing.*", "shop.auth.*"]
disallow_untyped_defs = true
disallow_any_generics = true
warn_return_any = true

[[tool.mypy.overrides]]
module = "shop.legacy.*"
ignore_errors = true
```

List the separate flags in an override. If you write `strict = true` there, mypy 2.5 applies it to **every** module, not only to the ones you named.

Pyright has the same idea with folders, and ty has a level for each rule:

```toml
[tool.pyright]
include = ["src"]
typeCheckingMode = "standard"
strict = ["src/shop/billing"]

[tool.ty.rules]
invalid-argument-type = "error"
missing-attribute = "warn"
```

### What strict mode adds in mypy

| Flag in `--strict` | What it catches |
| --- | --- |
| `disallow_untyped_defs` | Functions without hints |
| `disallow_untyped_calls` | Calls from typed into untyped code |
| `disallow_any_generics` | A bare `list` or `dict` |
| `warn_return_any` | Promising `int`, returning `Any` |
| `warn_unused_ignores` | Old `# type: ignore` comments |
| `strict_equality` | Comparing types that can't be equal |

### Exceptions that stay honest

When the checker is wrong, silence one rule on one line, and say why:

```python
raw = client.fetch()  # type: ignore[no-untyped-call]  # vendor has no types
```

A bare `# type: ignore` hides every error on that line, including the ones that appear next year. With `warn_unused_ignores`, mypy tells you when the comment is no longer needed.

The comments aren't portable. ty 1.5 doesn't accept mypy's `# type: ignore[assignment]` and still reports the line. It wants `# ty: ignore[invalid-assignment]`. That is one more reason to choose one judge.

## Pitfalls and interview traps

> [!TRAP]
> "TypedDict validates my JSON." It checks nothing at run time. `row: ProductRow = json.loads(text)` only moves an unchecked `Any` into a type you now trust. Validate with Pydantic, or with `TypeAdapter(ProductRow)`.

> [!TRAP]
> Importing a model under `if TYPE_CHECKING:` in a module where FastAPI or Pydantic needs it. The checker is happy, the app may even start, and then fails with "is not fully defined". Python 3.14 doesn't fix it: the name still doesn't exist when somebody asks for it.

> [!TRAP]
> Adding `case _: raise ValueError(...)` to a `match` over an enum. It works, but it also hides a missing case until production. `assert_never` reports it before merge **and** raises at run time.

> [!TRAP]
> Passing a normal variable where a `TypedDict` or `Literal` is expected. `d = {"name": "Up"}` is inferred as `dict[str, str]`, so passing `d` where a `Movie` is expected fails, although the same literal written directly in the call is accepted. Annotate the variable: `d: Movie = {"name": "Up"}`.

> [!WARNING]
> `cast()` and `TypeGuard` are promises. The checker never verifies them. In code review, ask for a test or a run-time check next to each one.

## Interview questions

### Q1. TypedDict, dataclass or Pydantic model: how do you choose?

By where the data is and what it must do.

At a border, such as a request body or a webhook, I use a **Pydantic** model, because it checks and converts at run time.

Inside the service I use a **dataclass**. The data is already trusted, a dataclass is cheap, and it can have methods.

I use a **TypedDict** when the value must remain a dictionary: a JSON fragment I pass on, keyword options, or rows from a library that returns dictionaries. It costs nothing at run time but also protects nothing.

The usual mistake is to use Pydantic everywhere, so every internal step validates again, or to use `TypedDict` for external input and believe it is validated.

### Q2. What does this print?

```python
from typing import NewType, TypedDict

Cents = NewType("Cents", int)


class Item(TypedDict):
    price: Cents


item = Item(price=Cents("12"))
print(item, type(item).__name__, isinstance(item["price"], int))
```

```text
{'price': '12'} dict False
```

`Cents("12")` returns its argument unchanged, so it stays a string. It doesn't call `int()`. `Item(...)` creates a normal dictionary and checks nothing. So the price is the text `'12'` and `isinstance` says `False`.

A checker reports `Cents("12")`, because it expects an `int`. The lesson is that `NewType` and `TypedDict` are static tools. If the value comes from outside, I convert and validate first, then wrap it: `Cents(int(text))`.

### Q3. When is `NewType` worth using?

When two values have the same Python type but must never be mixed, and mixing them would be expensive. Ids are the classic case: `UserId`, `OrderId`, `TenantId`. Money in cents against a normal count is another.

It costs one cheap call at run time and gives the checker a separate type. The value is still an `int`, so the database, JSON and arithmetic work as before. But `OrderId(1) + 1` gives an `int` again.

I don't use it for everything, because each value must be wrapped where it enters the system, and too many wrappers create noise. If the value also has rules, such as "must be positive" or "has a currency", a small frozen dataclass is better, since it can validate and have methods.

### Q4. What is `@overload`, and when would you avoid it?

It declares several signatures for one function, so the return type can depend on the arguments. A typical example is `get(key)` returning `str | None`, and `get(key, default)` returning `str`. Python runs only the last definition. The overloads above it exist for the checker.

The checker compares the implementation with the overloads only loosely, so the body can still be wrong for one of them. I test each form.

I avoid overloads when a union or one type variable is enough, and when I control the design. A flag such as `as_dict=True` that changes the return type is often two functions pretending to be one. `load_user()` and `load_user_dict()` need no overloads and read better.

### Q5. What is the difference between `TypeGuard` and `TypeIs`?

Both mark a function that returns a boolean and narrows its argument. The difference is what `False` means.

With `TypeIs[int]`, `True` narrows to `int` and `False` removes `int`. For `int | str`, the `else` branch becomes `str`. This works as `isinstance` does, and it's what I want most of the time. The function must be correct in both directions.

With `TypeGuard[list[str]]`, `False` tells nothing. In exchange, the target type doesn't need to fit the input type. That is necessary for "this `list[object]` is really a `list[str]`": lists are invariant, so `TypeIs` is rejected there.

`TypeIs` arrived in Python 3.13. For older versions it is in `typing_extensions`. In both cases the checker trusts my function without proof.

### Q6. How do you make sure that every enum member is handled when someone adds a new one?

I use `match` with a case per member and end with `case _: assert_never(value)`. When all members are handled, the checker sees the type `Never` in the last branch and accepts it. When someone adds `REFUNDED`, the branch now has a real type, and CI fails at every place that forgot it.

At run time `assert_never` raises an `AssertionError`, so bad data from the database also fails loudly.

I compare it with a dictionary `LABELS: dict[Status, str]`. The dictionary is shorter, but no checker verifies that it is complete, so I would add a test that loops over the enum.

The same technique works for unions, such as a set of event classes.

### Q7. What is `Annotated` for?

It attaches extra data to a type without changing the type. `Annotated[int, Field(gt=0)]` is just `int` for mypy. Pydantic reads the `Field` part and adds a rule. FastAPI reads `Depends`, `Query` or `Header` from the same place.

Before it, people wrote `limit: int = Query(20)`. That puts a library object where a default belongs, so calling the function directly in a test gives you a `Query` object and not `20`. With `Annotated[int, Query(le=100)] = 20` the default is a real default, and the function works as normal Python.

I also name common ones, for example `CurrentUser = Annotated[User, Depends(get_current_user)]`. Then the security rule is defined once and used in forty endpoints.

### Q8. What is a stub file, and what is `py.typed`?

A stub is a `.pyi` file with signatures and no code. Checkers use it when a module can't carry inline types, such as a compiled extension or an old third-party library. Types for the standard library come from stubs in the typeshed project.

`py.typed` is an empty marker file in a package. It tells checkers that the package's own hints are meant to be used. I add it when I publish an internal library. If it is missing, mypy reports the import as untyped and everything from the package becomes `Any`.

For a library without types I have three choices: install a `types-...` package if it exists, write a small stub for only the functions we call, or wrap the library in one typed adapter. I usually choose the adapter, because it also isolates the dependency.

### Q9. mypy, pyright or ty: which would you choose?

They implement the same specification, so the choice is about the team.

For a new service I would look at **ty** or **pyright** first. Both are fast enough to run on every save, and they check functions without annotations too. For a codebase that depends on a plugin, for example Django's, I would stay with **mypy**. If the project already passes with one of them, I wouldn't change without a reason such as very slow CI.

The more important decision is to have one judge in CI, with its version pinned in the lock file. Each tool has its own error codes, ignore comments and inference, so running two as blocking checks doubles the work for little gain.

Before switching I would run the new tool without blocking for two weeks and compare what each one finds.

### Q10. What changed about annotations in Python 3.14?

They are now evaluated lazily. Before, `def f(x: Order)` evaluated `Order` when the `def` line ran, so a class that was defined later caused a `NameError` and had to be quoted. Now Python stores a small function and evaluates the annotation only when someone reads it.

In practice: quotes for forward references are no longer needed, start-up does less work, and `from __future__ import annotations` is deprecated. That import turned everything into strings, and libraries that needed real types had to evaluate them again.

What didn't change is that the name must exist when a library asks. Code that reads `__annotations__` directly should move to `annotationlib.get_annotations()`. When I upgrade, I check first that FastAPI, Pydantic and SQLAlchemy are at versions that support it.

### Q11. This passes the type check but fails when called. Why?

```python
from __future__ import annotations
from typing import TYPE_CHECKING

from fastapi import FastAPI

if TYPE_CHECKING:
    from datetime import date

app = FastAPI()

@app.get("/report")
def report(day: date) -> str:
    return f"report for {day:%d %B}"
```

`TYPE_CHECKING` is `True` for a checker and `False` at run time. So the checker sees `date`, but the running program never imported it. The `__future__` import hides the problem at definition, because the annotation is only a string.

FastAPI needs the real class to build a validator. It can't resolve `date`, so the request fails with a Pydantic error that the type "is not fully defined". With current versions the app even starts, and the first request fails.

The fix is a normal import. I keep `TYPE_CHECKING` for names used only by the checker, usually to break an import cycle. A test that calls each endpoint once would have found this.

### Q12. How do you handle `# type: ignore` and `cast` in code review?

I accept them, with rules. An ignore must name the error code, such as `# type: ignore[no-untyped-call]`, and have a short reason. A bare ignore hides future errors on the same line, so I let the tool reject it with the `ignore-without-code` setting. `warn_unused_ignores` removes the ones that are no longer needed.

For `cast`, I ask "how do we know?". If the answer is "we just checked it above", a `TypeIs` function or `isinstance` is better, because it proves it. If the answer is "the library always returns that", I'd put the cast in one adapter and not in ten callers.

I also watch the number of ignores over time. A sudden increase tells me that a rule is wrong for us, or that a design is fighting the type system.

### Q13. You inherit 200,000 lines of untyped Python. How do you introduce types?

Gradually, and never as a "stop everything" project.

1. **Run the checker in CI on day one** with gentle settings, and make it pass by ignoring errors in old modules. Now it can only get better.
2. **Make new code typed.** New modules go in the strict list. That rule is easy to explain.
3. **Choose old modules by value**: shared models, the most changed files, payments and authentication. The centre of the import graph first, because its types reach everyone.
4. **Type signatures first**, bodies later.
5. **Ratchet**: a CI script fails if the number of ignores or ignored modules goes up.

I keep typing changes separate from behaviour changes, so review is easy and a bug has one possible cause. Every added type can reveal a real bug, and I collect those examples, because they pay for the work.

I wouldn't promise 100%. After the core is typed, the remaining scripts may never be worth it.

> [!SENIOR]
> Talk about people as well as tools: who owns the configuration, how a blocked developer gets help, and what you measure. "Zero new ignores, two modules per sprint, bugs found so far" is a plan. "Turn on strict" is a wish.

### Q14. You upgrade the checker and get 900 new errors. A release is due on Friday. What do you do?

I don't mix the two. The checker is a development tool, so its version is pinned, and the release goes out with the old one. An upgrade must never block shipping.

Then I group the 900 errors by code. Usually three or four codes cause most of them, and often one change in a stub or a base class removes hundreds. I fix the causes with a wide effect first.

For the rest, I add specific ignores automatically in one commit, so the new version can be merged and new code is held to the new rules. A ticket lists the ignored codes, and the ratchet makes the number go down.

I also look at a sample by hand. If the new version found real bugs in payment code, those come before everything else.

## Problem solving

### Problem 1: Handle webhook events safely

A payment provider sends events of different shapes, marked by a `kind` field. Model them so that the input is validated, each branch knows its own fields, and a new event type can't be forgotten.

#### Solution

This is a **tagged union**: one `Literal` field says which shape it is. Pydantic uses the tag to choose the model, and the checker uses it to narrow.

```python
from typing import Annotated, Literal, assert_never

from pydantic import BaseModel, Field, TypeAdapter, ValidationError


class Paid(BaseModel):
    kind: Literal["paid"]
    order_id: int
    cents: int


class Failed(BaseModel):
    kind: Literal["failed"]
    order_id: int
    reason: str


Event = Annotated[Paid | Failed, Field(discriminator="kind")]
parser: TypeAdapter[Paid | Failed] = TypeAdapter(Event)


def handle(event: Paid | Failed) -> str:
    match event:
        case Paid():
            return f"order {event.order_id}: received {event.cents}"
        case Failed():
            return f"order {event.order_id}: {event.reason}"
        case _:
            assert_never(event)
```

```python
for text in (
    '{"kind": "paid", "order_id": 7, "cents": 900}',
    '{"kind": "failed", "order_id": 8, "reason": "limit"}',
):
    print(handle(parser.validate_json(text)))

try:
    parser.validate_python({"kind": "refunded", "order_id": 9})
except ValidationError as error:
    print(error.errors()[0]["type"])
```

```text
order 7: received 900
order 8: limit
union_tag_invalid
```

Two different protections work here. A developer who adds `Refunded` to the union gets a checker error in `handle`. An **unknown** event from the provider fails validation at run time. In production you would normally log unknown kinds and answer with a success status, so that the provider doesn't send them again for ever.

### Problem 2: Write the ratchet

Write a function for CI that counts `# type: ignore` comments per top-level package and fails when any package has more than its recorded limit. Limits may only go down.

#### Solution

```python
import re
import tempfile
from collections import Counter
from collections.abc import Mapping
from pathlib import Path

IGNORE = re.compile(r"#\s*(type|ty|pyright):\s*ignore")


def count_ignores(root: Path) -> Counter[str]:
    counts: Counter[str] = Counter()
    for path in root.rglob("*.py"):
        package = path.relative_to(root).parts[0]
        text = path.read_text(encoding="utf-8")
        counts[package] += len(IGNORE.findall(text))
    return counts


def check(counts: Mapping[str, int], limits: Mapping[str, int]) -> list[str]:
    problems: list[str] = []
    for package, found in sorted(counts.items()):
        limit = limits.get(package, 0)
        if found > limit:
            problems.append(f"{package}: {found} ignores, limit is {limit}")
        elif found < limit:
            problems.append(f"{package}: good, now lower the limit to {found}")
    return problems


with tempfile.TemporaryDirectory() as folder:
    root = Path(folder)
    for name, body in {
        "billing": "x = f()  # type: ignore[no-any-return]\n",
        "legacy": "a = g()  # type: ignore\n",
    }.items():
        (root / name).mkdir()
        (root / name / "main.py").write_text(body)
    for line in check(count_ignores(root), {"legacy": 3}):
        print(line)
```

```text
billing: 1 ignores, limit is 0
legacy: good, now lower the limit to 1
```

A new package has a limit of zero, so new code starts clean. Failing also when the number is **below** the limit keeps the record honest: otherwise someone could use the free space later.

A regular expression can be fooled by the same text inside a string. That is acceptable here. An interviewer wants to hear that you noticed, and that you didn't build a parser for it.

## Recap

- `TypedDict`, `NewType` and `overload` help the checker. They check nothing at run time.
- Pydantic at the border, dataclasses inside, `TypedDict` when it must stay a dictionary.
- `TypeIs` narrows both branches. `TypeGuard` narrows only the `True` branch and can change a container's type.
- End a `match` over an enum or a union with `assert_never`.
- `Annotated` keeps the type clean and gives data to FastAPI and Pydantic.
- Python 3.14 evaluates annotations lazily, but names must still exist when a library asks.
- Choose one checker as the judge in CI and pin its version.
- mypy skips functions without annotations by default. Pyright and ty check them.
- Adopt types with a ratchet: gentle everywhere, strict for new and important code, and the count of ignores only goes down.
