---
title: Type Hints Fundamentals
summary: "What annotations really do at run time, unions and None, Any against object, narrowing, callables, and how FastAPI and Pydantic turn hints into behaviour."
level: core
tags: [python, typing, type-hints, mypy, pydantic]
checked: 2026-12-23
---

## Overview

A **type hint** (or annotation) is a note in the code that says which type you expect: `def total(prices: list[float]) -> float`. Python stores the note and then ignores it. Nothing stops you passing the wrong type when the program runs.

The value comes from tools that read the notes:

- A **static checker** (mypy, pyright, ty) reads your code without running it and reports mistakes, much as a compiler would.
- Your **editor** uses hints for completion and safe renames.
- Some **libraries**, such as FastAPI, Pydantic and SQLAlchemy, read the hints while the program runs and change what they do.

Interviewers ask about this for three reasons:

- "Are type hints enforced?" quickly shows whether you understand Python or only its syntax.
- Most serious Python teams run a checker in CI, so they need people who can fix its errors properly, not silence them.
- FastAPI code is built on hints. If you can't say who reads them and when, you can't explain FastAPI.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** there the compiler refuses to build wrong code. In Python the checker is a separate program. If you don't run it, or you ignore it, the code still starts. TypeScript is the closest comparison: types are for tools, and the running program doesn't check them.

## How it works under the hood

### One annotation, two kinds of reader

```mermaid
flowchart TD
  A["Your code with hints"] --> B["Static checker and editor"]
  A --> C["Python interpreter"]
  B --> D["Errors before you run"]
  C --> E["Hints stored on the function or class"]
  E --> F["Pydantic, FastAPI and dataclasses read them"]
```

The interpreter keeps hints in a dictionary called `__annotations__`. Calling the function never looks at it.

```python
def add_vat(price: float) -> float:
    return price * 2


print(add_vat("5"))                      # -> 55
print(add_vat.__annotations__["price"])  # -> <class 'float'>
```

The call "worked" because a string supports `* 2`. A checker finds the mistake without running anything. mypy says:

```text
error: Argument 1 to "add_vat" has incompatible type "str"; expected "float"  [arg-type]
```

The word in square brackets is the **error code**. You use it to switch one rule on or off.

### The basic vocabulary

| You write | It means |
| --- | --- |
| `int`, `str`, `Order` | An instance of that class or a subclass |
| `list[int]`, `dict[str, float]` | A container and what it holds |
| `tuple[int, str]` | Exactly two items |
| `tuple[int, ...]` | Any number of ints |
| `int \| str` | One or the other: a **union** |
| `str \| None` | A string, or nothing |
| `type[User]` | The class itself, not an instance |
| `Literal["asc", "desc"]` | Only these exact values |
| `Callable[[int], str]` | A function taking an int, returning a string |

Two historical notes, because old code is full of them. `List[int]`, `Dict` and `Tuple` from `typing` are the pre-3.9 names of `list[int]`, `dict` and `tuple`. `Optional[str]` and `Union[int, str]` are the pre-3.10 spellings of `str | None` and `int | str`. They still work, but new code uses the short forms.

Variables rarely need hints. The checker **infers** `count = 0` as `int`. Annotate function parameters and return types, class attributes, and empty containers (`names: list[str] = []`), where there is nothing to infer from.

### None is a type you must handle

`str | None` says "this may be missing". The checker then refuses to let you use it as a string until you have checked:

```python
def find_email(user_id: int) -> str | None: ...

find_email(1).lower()
```

```text
error: Item "None" of "str | None" has no attribute "lower"  [union-attr]
```

Note the difference between "may be `None`" and "may be left out". The type says the first, a default value says the second.

| Signature | Caller can omit it? | Caller can pass None? |
| --- | --- | --- |
| `x: str` | no | no |
| `x: str = "a"` | yes | no |
| `x: str \| None` | no | yes |
| `x: str \| None = None` | yes | yes |

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** a Swift optional is a wrapper that you unwrap. `str | None` is a plain union: the value is either the string itself or `None`, as with `String?` in Kotlin and Dart. There is no `?.` or `??` operator, so you write `if x is None` or `x if x is not None else default`.

### Any and object are opposites

Both accept every value. What differs is what you may do next.

- `object` is the base class of everything. The checker lets you do almost nothing with it until you check what it is. It is **safe**.
- `Any` switches checking off. You may call anything on it, and assign it to anything. It is an **escape hatch**.

```python
from typing import Any

def handle(loose: Any, strict: object) -> None:
    loose.launch()   # no error, may crash at run time
    strict.launch()  # error: "object" has no attribute "launch"
```

`Any` also spreads. `json.loads()` returns `Any`, so `data["user"]["id"]` is `Any`, and so is every value you take from it. One untyped call can silently turn off checking for a whole function.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** Python's `Any` is Dart's `dynamic`. Swift's and Kotlin's `Any` behave like Python's `object`: you must cast or check before you can use the value.

### Narrowing: how a check changes the type

**Narrowing** means that the checker follows your `if` statements and uses a more exact type inside each branch. Kotlin calls it a smart cast, Dart calls it type promotion.

```python
def describe(value: int | str | list[str]) -> str:
    if isinstance(value, str):
        return value.upper()        # here value is str
    if isinstance(value, list):
        return ", ".join(value)     # here value is list[str]
    return f"{value:,}"             # only int is left


print(describe("ok"), describe(["a", "b"]), describe(12000))  # -> OK a, b 12,000
```

These all narrow: `isinstance`, `is None` and `is not None`, `==` with a `Literal`, `in`, truthiness (`if value:`), `callable()`, `match`, and an early `return` or `raise`.

Narrowing has a limit that catches people. mypy, pyright and ty all keep a narrowed attribute after a function call, even if that call changed it:

```python
from dataclasses import dataclass


@dataclass
class User:
    email: str | None


def anonymise(user: User) -> None:
    user.email = None


def notify(user: User) -> None:
    if user.email is not None:
        anonymise(user)
        print(user.email.lower())  # no checker complains


try:
    notify(User("a@example.com"))
except AttributeError as error:
    print(error)  # -> 'NoneType' object has no attribute 'lower'
```

The fix is to copy the value to a local name first: `email = user.email`, then check and use `email`. It is the same habit as `guard let` in Swift.

### Literal, Final and type aliases

`Literal` limits a value to a fixed set. It is ideal for sort orders, modes and status strings from an API, because a spelling mistake becomes an error.

`Final` says that a name must not be assigned again. It protects the **name**, not the object: a `Final` list can still be appended to.

A **type alias** gives a long type a short name. Since Python 3.12 you use the `type` statement:

```python
from typing import Final, Literal

type SortOrder = Literal["asc", "desc"]
type Json = dict[str, Json] | list[Json] | str | int | float | bool | None

MAX_PAGE_SIZE: Final = 100


def page_size(requested: int) -> int:
    return min(requested, MAX_PAGE_SIZE)


print(page_size(500))   # -> 100
print(type(SortOrder))  # -> <class 'typing.TypeAliasType'>
```

The right side of `type` is evaluated only when needed, which is why `Json` can mention itself. In older code you will see `SortOrder: TypeAlias = Literal[...]` or a plain assignment.

### Functions as values

`Callable[[int, str], None]` describes a function with two positional parameters that returns nothing useful. `Callable[..., str]` accepts any parameters. An `async def` handler returns something you can await, so its type is `Callable[[str], Awaitable[None]]`.

`Callable` can't express keyword names or default values. When you need those, write a `Protocol` with a `__call__` method (protocols are covered in the Duck Typing, Protocols and ABCs topic).

### How libraries use hints at run time

A library can call `typing.get_type_hints(func)` and receive a dictionary of real type objects. That is the whole trick. FastAPI does it **once**, when your decorator runs at import time, and prepares validators. For each request it only runs those validators.

- **Pydantic** builds a validator from the hints of a model's fields.
- **FastAPI** decides from the hints where each parameter comes from (path, query, body) and how to convert it, then writes the OpenAPI schema.
- **SQLAlchemy** reads `Mapped[str | None]` and makes the column nullable.
- **dataclasses** use hints only to find the fields. They check nothing.

> [!SENIOR]
> A strong answer separates the two jobs. Inside the service, hints are checked **statically** and cost nothing per call. At the edges (HTTP, queues, files, environment variables) data arrives untyped, so it must be checked **at run time**, once, by Pydantic. After that border you trust the types.

## Code examples

### Same hint, three behaviours

```python
from dataclasses import dataclass

from pydantic import BaseModel, ValidationError


@dataclass
class PlainItem:
    quantity: int


class CheckedItem(BaseModel):
    quantity: int


print(PlainItem(quantity="3"))    # -> PlainItem(quantity='3')
print(CheckedItem(quantity="3"))  # -> quantity=3

try:
    CheckedItem(quantity="three")
except ValidationError as error:
    print(error.errors()[0]["type"])  # -> int_parsing
```

The dataclass stored a string in an `int` field and said nothing. Pydantic converted `"3"` to a number and rejected `"three"`.

### Hints that drive an HTTP API

```python
from typing import Annotated, Literal

from fastapi import FastAPI, Query
from fastapi.testclient import TestClient

app = FastAPI()


@app.get("/orders/{order_id}")
def read_order(
    order_id: int,
    sort: Literal["asc", "desc"] = "asc",
    limit: Annotated[int, Query(le=100)] = 20,
) -> dict[str, int | str]:
    return {"id": order_id, "sort": sort, "limit": limit}


client = TestClient(app)
print(client.get("/orders/7?limit=5").json())  # -> {'id': 7, 'sort': 'asc', 'limit': 5}
print(client.get("/orders/seven").status_code)  # -> 422
print(client.get("/orders/7?sort=up").status_code)  # -> 422
```

There is no parsing or validation code here. `order_id` arrived as the text `"7"`, and FastAPI converted it because the hint says `int`.

### Accept wide types, return exact ones

Ask for the least you need. A function that only loops should accept `Iterable`, so callers can pass a list, a tuple, a set or a generator. For what you return, be exact, so that the caller knows what they can do.

```python
from collections.abc import Iterable, Mapping


def total_cents(quantities: Mapping[str, int], prices: Mapping[str, int]) -> int:
    return sum(count * prices[sku] for sku, count in quantities.items())


def unique_sorted(names: Iterable[str]) -> list[str]:
    return sorted({name.strip().lower() for name in names})


print(total_cents({"tea": 2}, {"tea": 350}))          # -> 700
print(unique_sorted(n for n in ["Bo ", "al", "bo"]))  # -> ['al', 'bo']
```

| Your function | Parameter type |
| --- | --- |
| only loops once | `Iterable[T]` |
| needs `len()` or an index | `Sequence[T]` |
| looks up keys, never writes | `Mapping[K, V]` |
| changes the container | `list[T]`, `dict[K, V]` |

Import these from `collections.abc`. One warning: a `str` is an `Iterable[str]` and a `Sequence[str]`, so passing `"abc"` where you want a list of names is not an error.

## Pitfalls and interview traps

> [!TRAP]
> "Type hints make Python statically typed" or "faster". Neither is true. Python stays dynamically typed, and CPython does not use hints to optimise. Tools such as mypyc compile annotated code, but that is a separate step.

> [!TRAP]
> `def f(name: str = None)` looks normal in old code but is wrong. The default doesn't fit the type. Modern checkers report it: write `name: str | None = None`.

> [!TRAP]
> `if not discount:` when `discount: int | None`. It treats `0` like `None`. The types are correct, so no checker warns you. When zero or an empty string is a valid value, use `is None`.

> [!TRAP]
> A hint of `float` also accepts an `int`, because the typing rules make a special case. But at run time `isinstance(3, float)` is `False`. Also, `bool` is a subclass of `int`, so `True` passes wherever `int` is expected.

> [!TRAP]
> `isinstance(value, list[int])` raises `TypeError`. A list doesn't remember what it was meant to hold, so nothing can be checked. Use `isinstance(value, list)` and check the items, or validate with Pydantic.

> [!WARNING]
> `cast(User, value)` does nothing at run time: it returns `value` unchanged. It tells the checker "trust me". If you are wrong, the crash comes later and further away. Prefer an `isinstance` check that raises.

## Interview questions

### Q1. What are type hints, and does Python enforce them?

They are annotations that describe the expected types of parameters, return values and attributes. Python doesn't enforce them. It stores them in `__annotations__` and runs the code whatever you pass.

They matter because other tools read them. A static checker such as mypy finds mistakes before the code runs, and the editor gives better completion. Some libraries also read them at run time: Pydantic builds validation from them, FastAPI builds request parsing and the OpenAPI document.

So I treat them as checked documentation inside the service, and I rely on Pydantic at the edges, where data comes from outside. Hints without a checker in CI are only comments that slowly become wrong.

### Q2. What does this print?

```python
from dataclasses import dataclass


@dataclass
class Point:
    x: int
    y: int = 0


def double(n: int) -> int:
    return n * 2


p = Point("4")
print(double(p.x), double(p.y))
```

```text
44 0
```

The dataclass accepts `"4"` although the hint says `int`, because dataclasses don't check types. `double("4")` repeats the string, giving `44`. `y` is a real integer, so `0 * 2` is `0`.

The lesson is that no exception appears. The wrong value travels on and may fail far away, for example in a database insert. A checker would report the `Point("4")` line, and a Pydantic model would convert the value or raise an error.

### Q3. What is the difference between `Optional[str]` and an optional parameter?

`Optional[str]` is the old spelling of `str | None`. It means the **value** may be `None`. It says nothing about whether you can leave the argument out.

A parameter is optional to pass when it has a **default**. So `def f(x: str | None)` must be called with something, even if that is `None`. `def f(x: str = "a")` can be called with nothing, but not with `None`.

This matters in FastAPI. A field `nickname: str | None` with no default is **required** in the body, but may be `null`. Adding `= None` makes it possible to omit. For a PATCH endpoint that difference is the whole design. I avoid `Optional` in new code because the name misleads people.

### Q4. When would you use `object` instead of `Any`?

Use `object` when a function really accepts everything and does nothing special with it, such as a logger that only calls `str(value)`. The checker then makes sure I don't use anything that not every object has. To do more, I must narrow with `isinstance`.

Use `Any` when I want to leave the type system: a library without types, or very dynamic code where the correct type would cost more than it gives.

The danger of `Any` is that it spreads silently. Every value that comes out of it is also `Any`, so a whole function can look typed and be checked for nothing. I keep it at the border: receive `Any`, validate it, and return an exact type.

### Q5. What is type narrowing? Name some checks that do it.

Narrowing is the checker learning from control flow. If `x` is `int | None` and I write `if x is None: return`, then after that line the checker knows that `x` is `int`.

The common ones are `isinstance`, comparison with `None`, `==` against a `Literal` value, truthiness, `in`, `callable`, and `match` patterns. An early `return` or `raise` narrows the rest of the function. For my own checks I can write a function that returns `TypeIs` or `TypeGuard`.

There is a gap. Checkers keep the narrowed type of an attribute such as `user.email` even after a call that could change it. So I copy the attribute to a local variable, check that, and use the local variable. It also protects against another task changing it across an `await`.

### Q6. What is wrong with this code?

```python
def final_price(price: int, override: int | None = None) -> int:
    return override or price


print(final_price(500, override=0))  # -> 500
```

The caller asked for a price of zero, for example a free item, and got the full price. `or` returns the right side when the left side is **falsy**, and `0` is falsy just like `None`.

The type hints are correct, so mypy reports nothing. This is a logic error, not a type error. The fix is to test for the exact thing we mean: `return price if override is None else override`.

I would add a test for zero, and look for the same pattern with empty strings and empty lists. It is a common bug when someone brings the habit of `??` from another language, because `??` only reacts to null and `or` reacts to every falsy value.

### Q7. Should a function parameter be `list[str]`, `Sequence[str]` or `Iterable[str]`?

It should be the weakest type that gives me what I use. If I only loop once, `Iterable[str]` lets the caller pass a list, a set, a dictionary view or a generator. If I need `len` or indexing, or I loop twice, I ask for `Sequence[str]`. I ask for `list[str]` only if I change it.

For return types I do the opposite and return the exact type, usually `list[str]`, so the caller isn't limited.

There is a safety benefit too. `Sequence` has no `append`, so the checker stops my function from changing the caller's data. And `Sequence[Animal]` accepts a `list[Dog]`, while `list[Animal]` doesn't, because of variance.

### Q8. Literal, Enum or plain str for a status field?

I avoid plain `str`, because a spelling mistake such as `"shiped"` passes everywhere.

`Literal["paid", "shipped"]` is light. The values are normal strings, JSON needs no conversion, and Pydantic validates it. I like it for small, closed sets used in one place, such as a query parameter `sort`.

An `Enum`, often `StrEnum`, is better when the values are a real domain concept used across modules. It has one definition, methods can live on it, and I can loop over its members. It also survives renames better.

Both allow the checker to prove that a `match` handles every case. In a service I typically use `StrEnum` for order status and `Literal` for API options.

### Q9. What does the `type` statement give you over a plain assignment?

`type UserId = int` creates a proper alias object. The checker knows for sure that it is an alias and not a normal variable. The right side is evaluated lazily, so it can refer to itself or to a class defined later. It also takes type parameters: `type Pair[T] = tuple[T, T]`.

It needs Python 3.12, so a library that supports older versions still uses `TypeAlias` or a plain assignment. One difference: because it is an alias object, `isinstance(x, UserId)` raises a `TypeError`.

An alias is only another name. `UserId` and `int` are interchangeable, so it won't stop me passing an order id as a user id. For that I need `NewType`.

### Q10. How does FastAPI use type hints? Does it cost time on every request?

When the module is imported, the decorator inspects the function's signature and resolves its hints. For each parameter it decides the source: a name that is in the path is a path parameter, a simple type is a query parameter, a Pydantic model is the body. It then builds validators, and the OpenAPI document comes from the same information.

This inspection happens once at start-up. Each request only runs the prepared validators, whose core is written in Rust. So the hints themselves aren't read per request, but validating and serialising large payloads does cost time.

The consequence is that hints must be available at run time. If I import a model only under `if TYPE_CHECKING:`, the checker is happy but FastAPI can't find the class.

### Q11. `json.loads` returns `Any`. Why is that a problem, and what do you do?

Because nothing after it is checked. I can write `data["user"]["emial"]`, assign the result to an `int`, and the checker accepts everything. The error appears in production as a `KeyError` or, worse, as a wrong value that gets saved.

I convert at the border. For real input I use a Pydantic model, such as `Webhook.model_validate_json(body)`. It checks at run time and gives me a typed object. For small trusted data I might use `isinstance` checks or a `TypedDict`, knowing that a `TypedDict` checks nothing at run time.

mypy's `--strict` mode helps. It includes `warn_return_any`, which reports a function that promises `int` but returns an `Any`.

### Q12. How do you type a callback, including an async one?

`Callable[[Order], None]` for a normal function: parameter types in a list, then the return type. For an async callback, the function returns an awaitable, so I write `Callable[[Order], Awaitable[None]]`.

A frequent bug is typing an async callback as `Callable[[Order], None]`. The caller then never awaits it, and the work never runs. mypy reports a mismatch when an `async def` function is passed there, since a coroutine isn't `None`.

When the callback has keyword arguments or defaults, `Callable` isn't enough. I define a `Protocol` with a `__call__` method, which also gives the parameters names. For a decorator that must keep the wrapped function's signature, I use `ParamSpec`.

### Q13. The type check is green in CI, but production raised `AttributeError: 'NoneType'`. How can that happen?

A green check only means "consistent, given what the hints claim". I would look for the place where a claim is false.

1. **Untyped data**: an `Any` from JSON, an old library or an untyped function.
2. **A lie to the checker**: a `cast`, a `# type: ignore`, or a wrong stub.
3. **Unchecked code**: by default mypy skips the body of functions without annotations.
4. **Narrowing that went out of date**: an attribute was changed between the check and the use.
5. **A database null** in a column whose model says `Mapped[str]`.

I fix the false claim, not only the crash. For example, validate that payload or correct the column. Then I make the class of error harder: stricter settings for that package, and a check for unused ignores. Types reduce this kind of incident. They don't remove the need for tests.

### Q14. A team says type hints are a waste of time in a dynamic language. What do you say?

I agree with part of it. In a 50-line script they add little, and chasing perfect types for clever dynamic code is a poor use of time.

In a service with several developers I see three clear returns. `None` errors are caught before deployment. Refactoring becomes possible, because after renaming a field the checker lists every place to change. And new people read signatures instead of asking.

I wouldn't demand 100% coverage. I would start with function signatures in new code and in the most changed modules, run the checker in CI, and allow `Any` where it is honest. After a month I would count the bugs that types would have caught. That evidence convinces a team better than an argument about style.

> [!SENIOR]
> Show judgement about where types pay: public functions, shared domain models and data borders first. Private helpers and tests later, or never. A candidate who wants strict typing everywhere on day one sounds inexperienced.

## Problem solving

### Problem 1: Convert query strings using hints

Write `call_with_strings(func, raw)`. It receives a function and a `dict[str, str]`, as a web framework would get from a URL. It must convert each value using the function's hints, then call the function. Support `int`, `float`, `bool`, `str` and `X | None`. Use defaults for missing parameters.

#### Solution

This is a very small version of what FastAPI does. Resolve the hints, convert, call.

```python
import inspect
from collections.abc import Callable, Mapping
from types import NoneType
from typing import Any, get_args, get_type_hints


def to_bool(text: str) -> bool:
    if text.lower() in {"1", "true", "yes"}:
        return True
    if text.lower() in {"0", "false", "no"}:
        return False
    raise ValueError(f"not a boolean: {text!r}")


CONVERTERS: dict[Any, Callable[[str], object]] = {
    int: int, float: float, str: str, bool: to_bool,
}


def convert(text: str, hint: Any) -> object:
    options = [t for t in get_args(hint) if t is not NoneType] or [hint]
    if len(options) != 1 or options[0] not in CONVERTERS:
        raise TypeError(f"unsupported hint: {hint}")
    return CONVERTERS[options[0]](text)
```

`get_args(int | None)` returns `(int, NoneType)`. For a plain `int` it returns an empty tuple, so we fall back to the hint itself.

```python
def call_with_strings[R](func: Callable[..., R], raw: Mapping[str, str]) -> R:
    hints = get_type_hints(func)
    values: dict[str, object] = {}
    for name, param in inspect.signature(func).parameters.items():
        if name in raw:
            values[name] = convert(raw[name], hints.get(name, str))
        elif param.default is inspect.Parameter.empty:
            raise ValueError(f"missing parameter: {name}")
    return func(**values)


def search(
    q: str, page: int = 1, max_price: float | None = None, new: bool = False
) -> str:
    return f"{q!r} page={page!r} max={max_price!r} new={new!r}"


print(call_with_strings(search, {"q": "tea", "page": "2", "new": "false"}))
print(call_with_strings(search, {"q": "tea", "max_price": "9.5"}))
```

```text
'tea' page=2 max=None new=False
'tea' page=1 max=9.5 new=False
```

Points an interviewer looks for:

- `bool("false")` is `True`, because every non-empty string is truthy. So booleans need their own converter.
- `get_type_hints` is better than `__annotations__`, because it also resolves hints that are stored as strings.
- A real framework calls `get_type_hints` once at registration, not on every call.
- `Any` is acceptable here: a hint can be a class, a union or a special form.

### Problem 2: Make this handler honest

This code passes mypy in its default mode. List what can go wrong, then rewrite it.

```python
import json

def parse_payment(body: str):
    data = json.loads(body)
    return data["id"], data["amount"], data.get("note").strip()
```

#### Solution

The return type is missing, so callers get `Any`. `data` is `Any` too, so nothing inside is checked. `amount` may be a string or a float. `note` may be missing, and then `.strip()` fails on `None`. The caller receives an anonymous tuple of unknown types.

```python
from pydantic import BaseModel, Field, ValidationError


class Payment(BaseModel):
    id: str
    amount_cents: int = Field(gt=0, alias="amount")
    note: str | None = None


def parse_payment(body: str) -> Payment:
    return Payment.model_validate_json(body)


print(parse_payment('{"id": "p1", "amount": 500}'))
# -> id='p1' amount_cents=500 note=None

try:
    parse_payment('{"id": "p1", "amount": -5}')
except ValidationError as error:
    print(error.errors()[0]["msg"])  # -> Input should be greater than 0
```

Now the border is checked once at run time, and every caller gets a typed object. The missing note is visible in the type, so the checker forces callers to handle it.

## Recap

- Hints are stored, not enforced. A checker, an editor or a library gives them meaning.
- Write `list[int]` and `str | None`. `List` and `Optional` are the older names.
- "May be None" is the type. "May be left out" is the default value.
- `object` is the safe "anything". `Any` switches checking off and spreads.
- Narrow with `isinstance`, `is None` and early returns. Copy attributes to a local name before checking.
- Use `is None`, not truthiness, when `0` or `""` is valid.
- Accept `Iterable`, `Sequence` or `Mapping`. Return exact types.
- FastAPI and Pydantic resolve hints once at start-up, then run prepared validators.
- Check statically inside the service, and at run time once at the edges.
