---
title: Dataclasses, Enums and Value Types
summary: "What @dataclass generates and what it does not check, how Enum members behave, and how to choose between dataclass, NamedTuple, TypedDict, attrs and Pydantic."
level: core
tags: [python, dataclasses, enum, value-objects]
checked: 2026-12-23
---

## Overview

Much of a backend is small classes that only carry data: an address, a price, a search filter. Writing `__init__`, `__repr__` and `__eq__` by hand for each one is boring, and mistakes creep in. A **dataclass** generates them from a list of fields.

An **enum** is the partner idea: a fixed set of named values, such as the statuses of an order.

Interviewers use this topic to check three things:

- Do you know what `@dataclass` generates, and that it does **not** validate types?
- Can you use `frozen`, `slots`, `kw_only` and `default_factory` with a reason?
- Can you choose? Python has many ways to describe a record, and "dataclass or Pydantic?" comes up in almost every FastAPI interview.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** a dataclass is close to Kotlin's `data class`. It is **not** a Swift `struct`: assigning it to a second name does not copy it, and both names see a change. Python enum members also carry no associated values. For "one of several shapes, each with its own data", use a union of dataclasses.

## How it works under the hood

### `@dataclass` writes methods for you

The decorator runs once, when the class is created. It reads the annotations in the class body, generates methods and puts them on the class. The result is a normal class.

```python
from dataclasses import dataclass


@dataclass
class Address:
    street: str
    city: str
    country: str = "PK"


home = Address("1 Main Road", "Lahore")
print(home)
print(home == Address("1 Main Road", "Lahore"))
home.city = "Karachi"
print(home.city)
```

```text
Address(street='1 Main Road', city='Lahore', country='PK')
True
Karachi
```

By default you get `__init__`, `__repr__` and `__eq__`. Equality compares the fields in order, and only between objects of the same class.

A field needs an **annotation**. `retries = 3` without a type is a plain class attribute, and the dataclass ignores it.

### Types are not checked

The annotations are used to find the fields. Nothing checks the values at run time.

```python
from dataclasses import dataclass


@dataclass
class Item:
    name: str
    price: int


print(Item(name=None, price="free"))  # -> Item(name=None, price='free')
```

A static type checker reports this line. Python does not. That is the main difference from Pydantic, which checks and converts when you create the object.

### The options that matter

| Option | What it does | When to use it |
| --- | --- | --- |
| `frozen=True` | assignment raises an error; adds a hash | value objects, dict keys |
| `slots=True` | adds `__slots__` | many instances, typo protection |
| `kw_only=True` | all fields by name only | more than about three fields |
| `order=True` | adds `<`, `<=`, `>`, `>=` | one natural order |

My usual start for a small value is `@dataclass(frozen=True, slots=True)`.

`eq=True` is the default, and it has a consequence you know from the data model: a class with `__eq__` and no `__hash__` is unhashable. So a normal dataclass can't be a dict key, and a frozen one can.

```python
from dataclasses import FrozenInstanceError, dataclass


@dataclass(frozen=True, slots=True)
class Point:
    x: int
    y: int


visits = {Point(1, 2): 5}
print(visits[Point(1, 2)])  # -> 5
try:
    Point(1, 2).x = 9
except FrozenInstanceError as error:
    print(error)            # -> cannot assign to field 'x'
```

### Frozen is shallow

`frozen=True` blocks **assignment to a field**. It doesn't freeze the object that the field points to.

```python
from dataclasses import dataclass


@dataclass(frozen=True)
class Order:
    order_id: int
    tags: list[str]


order = Order(7, ["new"])
order.tags.append("paid")   # allowed: the list is mutable
print(order.tags)           # -> ['new', 'paid']
try:
    hash(order)
except TypeError as error:
    print(error)            # -> unhashable type: 'list'
```

Use immutable field types: `tuple[str, ...]` instead of a list, `frozenset` instead of a set. Python 3.15 adds a `frozendict` builtin for mappings.

### `field()` and default factories

A mutable default would be shared by all instances. For `list`, `dict` and `set`, dataclasses refuse it with an error. Give a **factory** instead: a function that is called for each new object.

```python
from dataclasses import dataclass, field


@dataclass
class User:
    email: str
    roles: list[str] = field(default_factory=list)
    password_hash: str = field(default="", repr=False)
    cache: dict = field(default_factory=dict, init=False, compare=False)


user = User("sara@example.com", password_hash="secret")
print(user)
```

```text
User(email='sara@example.com', roles=[], cache={})
```

- `repr=False` keeps a secret out of logs.
- `compare=False` leaves a field out of `==` and ordering.
- `init=False` means the caller can't pass it.

The check for mutable defaults looks at whether the default is **hashable**. An instance of your own class usually is, so `config: Config = Config()` is accepted and shared by all objects. Use a factory there too.

### `__post_init__`: rules and derived values

The generated `__init__` calls `__post_init__` at the end. Put checks and computed fields there.

```python
from dataclasses import dataclass, field
from datetime import date


@dataclass(frozen=True)
class DateRange:
    start: date
    end: date
    days: int = field(init=False)

    def __post_init__(self) -> None:
        if self.end < self.start:
            raise ValueError("end is before start")
        object.__setattr__(self, "days", (self.end - self.start).days)


print(DateRange(date(2026, 1, 1), date(2026, 1, 8)).days)  # -> 7
try:
    DateRange(date(2026, 1, 8), date(2026, 1, 1))
except ValueError as error:
    print(error)  # -> end is before start
```

In a frozen class, even `__post_init__` can't assign normally, so you see `object.__setattr__`. It is the accepted trick, but a `@property` is often simpler for a derived value.

### Changing a frozen object: `replace`

You don't change it. You make a new one with some fields different.

```python
from dataclasses import asdict, dataclass, replace


@dataclass(frozen=True)
class SearchFilter:
    term: str
    page: int = 1
    limit: int = 20


first = SearchFilter("lamp")
second = replace(first, page=2)
print(second)         # -> SearchFilter(term='lamp', page=2, limit=20)
print(asdict(first))  # -> {'term': 'lamp', 'page': 1, 'limit': 20}
```

`replace` calls `__init__`, so `__post_init__` checks run again. `asdict` converts nested dataclasses, lists and dicts too, and deep-copies everything else. That is convenient and slow for large trees.

### Enums

An `Enum` class creates one object per member. Those objects are the only ones that will ever exist, so you compare them with `is` or `==`.

```python
from enum import Enum


class Status(Enum):
    PENDING = "pending"
    PAID = "paid"


status = Status("paid")               # from a value
print(status is Status.PAID)          # -> True
print(status.name, status.value)      # -> PAID paid
print(Status["PENDING"])              # -> Status.PENDING
print(Status.PAID == "paid")          # -> False
print([member.value for member in Status])  # -> ['pending', 'paid']
try:
    Status("refunded")
except ValueError as error:
    print(error)                      # -> 'refunded' is not a valid Status
```

Look at the comparison with `"paid"`. A plain `Enum` member is not equal to its value. That is type safety, and also a common bug when one side comes from JSON.

### `StrEnum`, `IntEnum` and `Flag`

| Type | Members are | Use it for |
| --- | --- | --- |
| `Enum` | only themselves | logic inside your code |
| `StrEnum` (3.11) | also `str` | values in JSON, URLs, databases |
| `IntEnum` | also `int` | existing numeric codes |
| `Flag` | combinable with a pipe | sets of permissions or options |

```python
import json
from enum import Flag, StrEnum, auto


class Status(StrEnum):
    PENDING = auto()      # auto() gives the lowercase name
    PAID = auto()


class Permission(Flag):
    READ = auto()
    WRITE = auto()
    DELETE = auto()


print(Status.PAID == "paid", f"order is {Status.PAID}")  # -> True order is paid
print(json.dumps({"status": Status.PAID}))               # -> {"status": "paid"}
editor = Permission.READ | Permission.WRITE
print(Permission.WRITE in editor, Permission.DELETE in editor)  # -> True False
```

> [!WARNING]
> Older code writes `class Status(str, Enum)`. It compares equal to `"paid"`, but since Python 3.11 its f-string gives `Status.PAID`, not `paid`. That broke log lines and cache keys during upgrades. `StrEnum` gives `paid`.

## Code examples

### A value object with behaviour

A **value object** is defined by its values. It has no identity, doesn't change, and protects its own rules. An **entity**, such as a user row, keeps its identity while its values change.

```python
from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class Money:
    cents: int
    currency: str

    def __post_init__(self) -> None:
        if len(self.currency) != 3 or not self.currency.isupper():
            raise ValueError(f"bad currency {self.currency!r}")

    def __add__(self, other: "Money") -> "Money":
        if not isinstance(other, Money):
            return NotImplemented
        if other.currency != self.currency:
            raise ValueError("cannot add different currencies")
        return Money(self.cents + other.cents, self.currency)


print(Money(250, "EUR") + Money(100, "EUR"))  # -> Money(cents=350, currency='EUR')
```

Once a `Money` exists, it is valid, and every function that receives one can stop checking. This is much safer than passing `amount: int, currency: str` everywhere.

### One of several shapes

Swift would use an enum with associated values. In Python, write one small class per case and join them with `|`.

```python
from dataclasses import dataclass
from typing import assert_never


@dataclass(frozen=True)
class Paid:
    receipt: str


@dataclass(frozen=True)
class Declined:
    reason: str


PaymentResult = Paid | Declined


def message(result: PaymentResult) -> str:
    match result:
        case Paid(receipt=receipt):
            return f"Thank you. Receipt {receipt}"
        case Declined(reason=reason):
            return f"Payment failed: {reason}"
        case _:
            assert_never(result)


print(message(Declined("card expired")))  # -> Payment failed: card expired
```

`assert_never` makes the type checker complain if somebody adds a third case and forgets this function. At run time it raises an error.

### The same record in five ways

| Tool | Run-time check | Mutable | Best for |
| --- | --- | --- | --- |
| `dataclass` | no | yes, or frozen | data inside your code |
| `NamedTuple` | no | no | small results, unpacking |
| `TypedDict` | no, it is a dict | yes | describing existing dicts |
| Pydantic model | yes | yes, or frozen | data from outside |

`attrs` is the fifth: the library that inspired dataclasses. It adds validators and converters per field, and turns on slots by default. Choose it if your codebase already uses it or you need those features without Pydantic.

```python
from typing import NamedTuple, TypedDict


class Page(NamedTuple):
    items: list[str]
    total: int


class UserRow(TypedDict):
    id: int
    email: str


items, total = Page(["a", "b"], 12)     # unpacks like a tuple
print(total, Page(["a"], 1) == (["a"], 1))  # -> 12 True
row: UserRow = {"id": 1, "email": "sara@example.com"}
print(type(row).__name__)               # -> dict
```

The second result matters: a `NamedTuple` equals any tuple with the same values. That can surprise you when two unrelated types compare equal.

A quick way to decide:

```mermaid
flowchart TD
  A["New record type"] --> B{"Untrusted input?"}
  B -->|yes| P["Pydantic model"]
  B -->|no| C{"Must stay a dict?"}
  C -->|yes| T["TypedDict"]
  C -->|no| D["Dataclass, frozen if you can"]
```

### Boundary outside, dataclass inside

Pydantic checks the request. The core of the application gets a plain object that has no knowledge of HTTP.

```python
from dataclasses import dataclass

from pydantic import BaseModel, Field, ValidationError


class CreateOrderRequest(BaseModel):       # outside: untrusted JSON
    sku: str = Field(min_length=3)
    quantity: int = Field(gt=0, le=100)

    def to_domain(self) -> "OrderLine":
        return OrderLine(self.sku, self.quantity)


@dataclass(frozen=True, slots=True)
class OrderLine:                           # inside: already valid
    sku: str
    quantity: int


request = CreateOrderRequest.model_validate_json('{"sku": "MUG-1", "quantity": "2"}')
print(request.to_domain())  # -> OrderLine(sku='MUG-1', quantity=2)
try:
    CreateOrderRequest(sku="MUG-1", quantity=0)
except ValidationError as error:
    print(error.errors()[0]["msg"])  # -> Input should be greater than 0
```

Pydantic turned the string `"2"` into the number 2. A dataclass would have kept the string. For a small CRUD service this extra layer is not worth it. It pays off when the business rules are bigger than the HTTP layer.

## Pitfalls and interview traps

> [!TRAP]
> **"Dataclasses validate types."** They don't. `Item(price="free")` works. Use Pydantic for untrusted input, or check in `__post_init__`.

> [!TRAP]
> **"Frozen means immutable."** Only the field assignment is blocked. A list inside can still change, and it makes the object unhashable.

> [!TRAP]
> **Defaults and inheritance.** If a base dataclass has a field with a default, a child can't add one without a default: "non-default argument follows default argument". `kw_only=True` removes the problem.

> [!TRAP]
> **Comparing a plain `Enum` with a string.** `Status.PAID == "paid"` is `False`, with no warning. Convert at the edge with `Status(text)`, or use `StrEnum`.

> [!TRAP]
> **Overriding `__init__` in a dataclass.** If you write your own `__init__`, the decorator keeps yours and `__post_init__` is never called. Use `__post_init__` or a `@classmethod` constructor.

## Interview questions

### Q1. What does `@dataclass` generate?

By default `__init__`, `__repr__` and `__eq__`, based on the annotated fields in the class body. It also sets `__match_args__`, so the class works with positional patterns in `match`. With options it can add ordering methods, a hash, slots, and blocking of assignment.

It does this once, when the class is created. The result is an ordinary class, so I can add methods and properties, and there is no special base class.

What it doesn't do is check types at run time. The annotations tell it which fields exist. For validation I use Pydantic, or `__post_init__` for one or two rules.

### Q2. Why do you need `field(default_factory=list)`?

A default value is created once and would be shared by every instance, the same problem as a mutable default argument. One object's `append` would show up in all the others.

`default_factory` takes a function with no arguments and calls it for each new instance, so every object gets its own list.

Dataclasses protect you partly. For a `list`, `dict` or `set` default they raise `ValueError` when the class is created. The check is based on hashability, so `config: Config = Config()` with a normal class passes and is shared silently. The same goes for `created_at: datetime = datetime.now(UTC)`, which is fixed at import time. Both need a factory.

### Q3. What does this print?

```python
from dataclasses import dataclass


@dataclass
class Job:
    name: str
    attempts: int = 0
    limit = 3


a = Job("sync")
b = a
b.attempts += 1
print(a == Job("sync", 1), a is b)  # -> True True
print("limit" in repr(a))           # -> False
```

It prints `True True` and `False`.

`b = a` doesn't copy. Both names point to one object, so `a.attempts` is 1 and equals a new `Job("sync", 1)` field by field. A Swift developer would expect a struct-like copy here. For a copy I'd use `dataclasses.replace(a)` or `copy.copy(a)`.

`limit = 3` has no annotation, so it's not a field. It is a class attribute shared by all jobs. It isn't in `__init__`, `__repr__` or `__eq__`. If I want a constant that is clearly not a field, I write `limit: ClassVar[int] = 3`.

### Q4. What does `frozen=True` do, and what does it cost?

It makes assignment to a field raise `FrozenInstanceError`, and together with the default `eq=True` it generates a `__hash__` from the fields. So the object can be a dict key, be in a set, and be shared between tasks or threads without a defensive copy.

It is shallow. A list inside can still be changed, and then hashing fails. I use tuples and frozensets inside frozen classes.

The cost is small: creating the object is a bit slower, because `__init__` has to go through `object.__setattr__`, and every change makes a new object with `replace`. For values like money, date ranges or filters, that is a very good trade. For an object that changes often, like a counter in a loop, I'd leave it mutable.

### Q5. When do you use a dataclass and when Pydantic?

The question I ask is: do I trust the data?

At the edge I don't. A request body, a config file, a message from a queue or a response from another service goes through Pydantic. It validates, converts, gives good error messages and creates a JSON schema.

Inside the application the data is already checked. There I use dataclasses: they are in the standard library, cheap to create and don't silently convert values. In a quick test on my machine, creating a three-field object took about 0.1 microseconds as a dataclass and 0.6 as a Pydantic model. That matters in a loop over a million rows, not in one request.

I'm pragmatic about layers, though. In a small CRUD service I use Pydantic models all the way, because copying fields between identical classes is only noise.

### Q6. How do `NamedTuple` and `TypedDict` differ from a dataclass?

A `NamedTuple` **is** a tuple. It's immutable, it unpacks, it can be indexed, and it equals any tuple with the same values. I use it for a small result such as `(items, total)`, where unpacking reads well. The risk is that adding a field breaks every caller that unpacks it.

A `TypedDict` **is** a plain dict at run time. It only tells the type checker which keys exist. It fits when I have to work with dicts anyway, for example JSON from a library or `**kwargs`.

A dataclass is its own type with attributes and methods. It's my default for anything with a name in the business language.

### Q7. What is wrong with this code?

```python
from enum import Enum


class Role(Enum):
    ADMIN = "admin"
    EDITOR = "editor"


def can_delete(role: str) -> bool:
    return role == Role.ADMIN


print(can_delete("admin"))  # -> False
```

A plain `Enum` member isn't equal to its value, so an admin can't delete anything. There's no error, just the wrong answer. In a check like `role != Role.BANNED` the same bug would let everyone in.

The best fix is to convert at the edge. The function takes a `Role`, and the string from the token or the database is parsed once with `Role(text)`, which raises `ValueError` for unknown values. A type checker in strict mode also reports comparisons like this one that can never be true.

If the values travel through JSON a lot, `StrEnum` is practical, because its members are strings. I'd still parse at the edge, so that bad values are stopped there.

### Q8. What is a value object? Give an example.

It's an object defined only by its values, without identity. Two amounts of 5 euros are the same thing. Two users called Sara are not: a user is an **entity** with an id.

A value object is immutable and checks its own rules when it's created. `Money`, `EmailAddress`, `DateRange` and `Coordinates` are typical. In Python I write `@dataclass(frozen=True, slots=True)` with a `__post_init__`.

The benefit is that a rule lives in one place. Without `DateRange`, the check "end is after start" is repeated in five functions and forgotten in the sixth. It also prevents mix-ups: `transfer(amount: Money)` can't be called with a number of unknown currency.

I don't wrap every string. I do it when there is a rule, a unit or a real chance of confusion.

### Q9. What are the trade-offs of `slots=True`?

Instances get smaller, and assigning a misspelled attribute raises an error instead of creating a new one. For small, numerous objects it's nearly free.

There are limits. There is no `__dict__`, so `functools.cached_property` and code that uses `vars(obj)` don't work. Weak references need `weakref_slot=True`. And because slots must exist when a class is created, the decorator builds and returns a **new class**. Code that kept a reference to the original, for example registration in `__init_subclass__`, sees two classes.

I use it by default for frozen value objects and leave it off for bigger service classes, where there's one instance and memory doesn't matter.

### Q10. How do you store an enum in the database and send it over an API?

For the API, I send a stable lowercase string, usually with `StrEnum`. FastAPI and Pydantic validate it and list the allowed values in the OpenAPI schema.

For the database I look at two details. SQLAlchemy's `Enum` type stores the member **name** by default, not the value, so the column would contain `PAID`. With `values_callable` it stores values. And a native Postgres enum type needs a migration for each new value, and removing one is hard.

So I often use a text column with a check constraint, `Enum(Status, native_enum=False, create_constraint=True)`, or plain text checked by the application. It's easier to change.

Either way, I never store the position of a member. Someone will reorder the list one day.

### Q11. Why should you be careful with `asdict()`?

It's recursive, and it deep-copies values that aren't dataclasses, lists, tuples or dicts. For a big tree in a hot path this is slow: for 1,000 small nested objects I measured about one millisecond, compared with almost nothing for building the few fields that I needed.

It also exports **everything**. Someone adds `password_hash` to the class, and it appears in a response or a log line. `repr=False` doesn't affect `asdict`.

And the result isn't JSON yet. Dates, decimals and UUIDs still need a serialiser.

For API output I define an explicit response model, so that a new field is private until I decide otherwise. For internal use, I list the fields or use `dataclasses.fields(obj)` for a shallow version.

### Q12. How do you model a payment that is pending, paid with a receipt, or failed with a reason?

I avoid one class with `status`, `receipt: str | None` and `reason: str | None`. It allows nonsense, such as a paid payment with no receipt, and every reader has to check for `None`.

I write one frozen dataclass per state: `Pending`, `Paid(receipt)`, `Failed(reason)`, and a union of the three. A `match` handles each case, and `assert_never` in the last branch lets the type checker find places I forgot. It's the closest thing to a Swift enum with associated values.

At the API edge the same idea is a Pydantic **discriminated union**, with a `Literal` field such as `type: Literal["paid"]` that tells which model to use.

In the database it's usually still one table with nullable columns, plus a check constraint that ties them to the status. The mapping code turns a row into the right class.

> [!SENIOR]
> The phrase to use is "make invalid states impossible to represent". Then show the balance: the database keeps a flat row for simplicity, and the constraint protects it.

### Q13. You need to add a new value to a `Status` enum that a mobile app also uses. What can go wrong?

Old app versions don't know the new value. If the app decodes strictly, as a Swift `Codable` enum does by default, the whole response fails to parse, and the user sees an empty order list. I can't force everyone to update that day.

So the order matters. First, clients need an "unknown" case, and that should be in the API guidelines from the start. Second, until enough users have such a version, the server maps the new status to an old one for old clients, based on the API version or the app version header. Then I add the value to the database and the code that reads it, on all instances, before any code writes it. During a rolling deploy, old and new servers run side by side, and an old one would crash on `Status("on_hold")`.

I'd watch decoding errors in the app and `ValueError` in the API logs during the rollout.

> [!SENIOR]
> This answer connects three worlds: client decoding, rolling deploys and database migration. The general rule is "readers first, writers second".

### Q14. A codebase uses plain dicts everywhere for business data. How would you introduce types?

Not in one big change. I'd find where dicts hurt most: the functions with many `KeyError` incidents, or the dict that passes through the most layers.

Step one is cheap. I describe the existing dicts with `TypedDict` and run the type checker on those modules. Nothing changes at run time, and it already finds misspelled keys.

Step two is at the edges. Incoming data goes through Pydantic, so bad data stops there with a clear error. Step three: inside, I replace one dict at a time with a dataclass, starting where there is a rule to protect. A small `to_dict` keeps the old callers working until they are moved.

I'd set a rule for new code and let CI enforce typing only in converted packages. For success I'd count something real, such as `KeyError` and `TypeError` in production, and not the percentage of typed files.

## Problem solving

### Problem 1: Find three problems in this class

```python
from dataclasses import dataclass
from datetime import UTC, datetime


@dataclass(frozen=True)
class AuditEvent:
    action: str
    payload: dict
    created_at: datetime = datetime.now(UTC)
```

The team wants to put events in a `set` to remove duplicates, and the times in the log look wrong. Explain and fix.

#### Solution

1. `created_at` is computed once, when the module is imported. All events share the start time of the process. It needs `default_factory`.
2. `payload` is a dict. The frozen class generates a hash from all fields, so `hash(event)` raises `TypeError`, and a `set` can't hold it. The payload can also be changed after creation.
3. If we fix the time, two events with equal content still differ in `created_at`, so a set would not remove duplicates. The time must be left out of the comparison.

```python
from dataclasses import dataclass, field
from datetime import UTC, datetime


@dataclass(frozen=True, slots=True)
class AuditEvent:
    action: str
    payload: tuple[tuple[str, str], ...]
    created_at: datetime = field(
        default_factory=lambda: datetime.now(UTC), compare=False
    )

    @classmethod
    def of(cls, action: str, **payload: str) -> "AuditEvent":
        return cls(action, tuple(sorted(payload.items())))


events = {
    AuditEvent.of("login", user="7", ip="192.0.2.1"),
    AuditEvent.of("login", ip="192.0.2.1", user="7"),
}
print(len(events))  # -> 1
```

`compare=False` removes the field from both `==` and the hash. Sorting the items makes the order of the keyword arguments irrelevant. On Python 3.15 a `frozendict` payload would be simpler.

A good follow-up: is removing duplicates by content right at all? Two real logins from the same address are two events. An event id created by the producer is usually the better key.

### Problem 2: An order status with allowed transitions

Model an order status so that only these changes are possible: pending to paid or cancelled, and paid to shipped or refunded. Anything else raises an error. Keep the rules in one place.

#### Solution

```python
from enum import StrEnum, auto


class Status(StrEnum):
    PENDING = auto()
    PAID = auto()
    SHIPPED = auto()
    CANCELLED = auto()
    REFUNDED = auto()

    def move_to(self, target: "Status") -> "Status":
        if target not in _ALLOWED[self]:
            raise ValueError(f"cannot go from {self} to {target}")
        return target


_ALLOWED: dict[Status, frozenset[Status]] = {
    Status.PENDING: frozenset({Status.PAID, Status.CANCELLED}),
    Status.PAID: frozenset({Status.SHIPPED, Status.REFUNDED}),
    Status.SHIPPED: frozenset(),
    Status.CANCELLED: frozenset(),
    Status.REFUNDED: frozenset(),
}
assert set(_ALLOWED) == set(Status), "a status has no rule"

print(Status.PENDING.move_to(Status.PAID))  # -> paid
try:
    Status.SHIPPED.move_to(Status.PENDING)
except ValueError as error:
    print(error)  # -> cannot go from shipped to pending
```

Why it is built this way:

- The table is outside the class, because every plain assignment inside an enum body becomes a member.
- The check after the table fails at import if someone adds a status without a rule. In production code I'd put it in a unit test, because `python -O` removes `assert`.
- The enum protects one object in memory. Two requests can still both read "pending" and move it. The database update needs its own guard, such as `UPDATE ... WHERE status = 'pending'` and a check of the row count, or a version column.

## Recap

- `@dataclass` generates `__init__`, `__repr__` and `__eq__` from annotated fields. It does not check types.
- Assigning a dataclass to another name doesn't copy it. Use `replace` for a changed copy.
- `frozen=True` blocks assignment and adds a hash, but it is shallow. Use tuples and frozensets inside.
- Use `default_factory` for lists, dicts, times and your own mutable objects.
- `__post_init__` is the place for rules. `kw_only=True` helps with many fields and inheritance.
- A plain `Enum` member is not equal to its value. `StrEnum` members are strings.
- Pydantic at the edge for untrusted data, dataclasses inside, `TypedDict` for existing dicts, `NamedTuple` for small results.
- A union of frozen dataclasses replaces an enum with associated values.
- New enum values: teach all readers first, then let writers use them.
