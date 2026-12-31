---
title: The Data Model and Dunder Methods
summary: "How len(), ==, in, + and dict lookups call methods on your class, and the contracts you must keep when you write those methods."
level: core
tags: [python, data-model, dunder, hashing]
checked: 2026-12-23
---

## Overview

`len(cart)`, `a == b`, `item in cart`, `price * 3`: none of these are built in for your class. Python turns each one into a call to a method with a special name, such as `__len__` or `__eq__`. These names are called **dunder** methods, for "double underscore". The full set of rules is called the **data model**.

You write the method. Python calls it. You rarely call it yourself: use `len(cart)`, not `cart.__len__()`.

Interviewers ask about this for good reasons:

- `__eq__` and `__hash__` have a contract. Breaking it creates objects that "disappear" from a set or dict.
- `__getattr__` and `__getattribute__` explain how ORMs, mocks and proxies work.
- It shows whether you can design a class that feels natural to use, or only one that works.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** dunder methods play the role of `Equatable`, `Hashable`, `Comparable`, `CustomStringConvertible` and operator functions. The difference is that you don't declare conformance. If the method exists, the feature works. Nothing checks the contract for you.

## How it works under the hood

### Syntax becomes a method call

| You write | Python calls |
| --- | --- |
| `repr(x)`, `str(x)` | `__repr__`, `__str__` |
| `x == y`, `x < y` | `__eq__`, `__lt__` |
| `hash(x)` | `__hash__` |
| `len(x)`, `bool(x)` | `__len__`, `__bool__` |
| `x[k]`, `k in x`, `for i in x` | `__getitem__`, `__contains__`, `__iter__` |
| `x()` | `__call__` |
| `x + y` | `__add__`, then maybe `__radd__` |
| `x.name` | `__getattribute__`, then maybe `__getattr__` |

Python looks for these methods on the **class**, not on the instance. Adding one to a single object does nothing for the syntax:

```python
class Basket:
    pass


basket = Basket()
basket.__len__ = lambda: 3
try:
    len(basket)
except TypeError as error:
    print(error)  # -> object of type 'Basket' has no len()
```

This makes the lookup fast, and it avoids confusion for classes, which are objects too.

### `__repr__` and `__str__`

- `__repr__` is for developers. It is what you see in a debugger, in a list and in most logs. Make it exact and show the type.
- `__str__` is for people. `print(x)` and `f"{x}"` use it. If it is missing, Python uses `__repr__`.

```python
class Money:
    def __init__(self, cents, currency):
        self.cents = cents
        self.currency = currency

    def __repr__(self):
        return f"Money(cents={self.cents!r}, currency={self.currency!r})"

    def __str__(self):
        return f"{self.cents // 100}.{self.cents % 100:02d} {self.currency}"


price = Money(1250, "EUR")
print(price)          # -> 12.50 EUR
print([price])        # -> [Money(cents=1250, currency='EUR')]
print(f"{price!r}")   # -> Money(cents=1250, currency='EUR')
```

If you write only one, write `__repr__`. Never put secrets in it: a `repr` ends up in logs and error trackers.

### Equality: `__eq__`

Without `__eq__`, two objects are equal only if they are the same object. Your version should compare values, and return `NotImplemented` when it doesn't know the other type.

```python
class Point:
    def __init__(self, x, y):
        self.x, self.y = x, y

    def __eq__(self, other):
        if not isinstance(other, Point):
            return NotImplemented
        return (self.x, self.y) == (other.x, other.y)


print(Point(1, 2) == Point(1, 2))  # -> True
print(Point(1, 2) != Point(1, 2))  # -> False
print(Point(1, 2) == "a point")    # -> False
try:
    {Point(1, 2)}
except TypeError as error:
    print(error)                   # -> unhashable type: 'Point'
```

Two things to notice. `!=` works for free, because it is the opposite of `__eq__`. And the class became **unhashable**: when a class defines `__eq__` without `__hash__`, Python sets `__hash__` to `None`. It does this to protect you, as the next part shows.

### The `__eq__` and `__hash__` contract

A dict or set finds an object in two steps. First `hash(x)` picks a place in the table. Then `==` confirms the match. From this come two rules:

1. If `a == b`, then `hash(a) == hash(b)`. The opposite is not required: different objects may share a hash.
2. The hash must not change while the object is in a set or is a dict key.

```mermaid
flowchart TD
  A["Look up x in a set"] --> B["hash(x) picks a slot"]
  B --> C{"Slot empty?"}
  C -->|yes| D["Not found"]
  C -->|no| E{"Same hash and equal?"}
  E -->|yes| F["Found"]
  E -->|no| G["Try next slot"]
  G --> C
```

Break rule 2, and an object gets lost:

```python
class User:
    def __init__(self, email):
        self.email = email

    def __eq__(self, other):
        if not isinstance(other, User):
            return NotImplemented
        return self.email == other.email

    def __hash__(self):
        return hash(self.email)


user = User("old@example.com")
online = {user}
user.email = "new@example.com"   # the hash changes
print(user in online)            # -> False
print(len(online))               # -> 1
print(next(iter(online)) is user)  # -> True
```

The set still holds the user, but looks in the wrong place. So the practical rule is: only define `__hash__` from fields that never change. The usual form is `hash((self.x, self.y))`, a hash of a tuple of the same fields that `__eq__` compares.

### Ordering

`sorted()` needs only `__lt__`. For the full set of comparisons, define `__eq__` and `__lt__` and let `functools.total_ordering` fill in the rest.

```python
from functools import total_ordering


@total_ordering
class Version:
    def __init__(self, text):
        self.parts = tuple(int(part) for part in text.split("."))

    def __eq__(self, other):
        if not isinstance(other, Version):
            return NotImplemented
        return self.parts == other.parts

    def __lt__(self, other):
        if not isinstance(other, Version):
            return NotImplemented
        return self.parts < other.parts


print(Version("3.9") < Version("3.15"), "3.9" < "3.15")  # -> True False
print(Version("3.15") >= Version("3.9"))                 # -> True
```

Only add ordering when one natural order exists. For users or orders, `sorted(orders, key=...)` at the call site is clearer.

### Operators and `NotImplemented`

For `a + b`, Python asks both sides:

1. Call `a.__add__(b)`. If it returns a result, done.
2. If it returns `NotImplemented`, call `b.__radd__(a)`, the "reflected" version.
3. If that also returns `NotImplemented`, raise `TypeError`.

One exception: if `b`'s type is a subclass of `a`'s type and overrides the reflected method, `b` is asked first.

```python
class Money:
    def __init__(self, cents):
        self.cents = cents

    def __repr__(self):
        return f"Money({self.cents})"

    def __add__(self, other):
        if not isinstance(other, Money):
            return NotImplemented
        return Money(self.cents + other.cents)

    def __radd__(self, other):
        return self if other == 0 else NotImplemented


print(Money(100) + Money(50))         # -> Money(150)
print(sum([Money(100), Money(50)]))   # -> Money(150)
try:
    Money(100) + 5
except TypeError as error:
    print(error)
    # -> unsupported operand type(s) for +: 'Money' and 'int'
```

`sum` starts with `0`, so its first step is `0 + Money(100)`. `int` doesn't know `Money`, and `__radd__` saves it.

`NotImplemented` is a value that you **return**. `NotImplementedError` is an exception that you raise in an unfinished or abstract method. They are not related.

### `__new__` creates, `__init__` fills in

When you call `Point(1, 2)`:

1. `Point.__new__(Point, 1, 2)` creates and returns the object.
2. If the result is a `Point`, Python calls `__init__(1, 2)` on it.

You almost never write `__new__`. The honest use is subclassing an immutable type such as `str`, `int` or `tuple`, where the value must be set at creation:

```python
class Email(str):
    def __new__(cls, value: str) -> "Email":
        if "@" not in value:
            raise ValueError(f"not an email: {value!r}")
        return super().__new__(cls, value.strip().lower())


print(Email(" Sara@Example.com "))               # -> sara@example.com
print(Email("a@example.com") == "a@example.com")  # -> True
```

It is also how people write a singleton. There is a trap: `__init__` still runs on **every** call, so it resets the shared object. A module-level instance or a cached factory function is simpler.

### `__getattr__` and `__getattribute__`

- `__getattribute__` runs for **every** attribute access. The default version does the normal search. You rarely override it, because a mistake causes endless recursion.
- `__getattr__` runs only when the normal search **failed**. It is the safe hook for proxies and lazy loading.

```python
class ApiProxy:
    """Forwards unknown attributes and records which ones were used."""

    def __init__(self, target):
        self._target = target
        self.used = []

    def __getattr__(self, name):
        if name.startswith("_"):
            raise AttributeError(name)
        self.used.append(name)
        return getattr(self._target, name)


proxy = ApiProxy("hello")
print(proxy.upper(), proxy.used)  # -> HELLO ['upper']
print(hasattr(proxy, "missing"))  # -> False
```

The check for `_` names is not decoration. Copying or unpickling creates the object without calling `__init__`, so `self._target` doesn't exist yet. Then `__getattr__("_target")` would call itself for ever.

The proxy has one more limit: `len(proxy)` fails. Special methods are looked up on the class and don't go through `__getattr__`.

### `__slots__`

By default an instance can receive any attribute. `__slots__` lists the allowed names. Python then stores the values in fixed positions, without a `__dict__`.

```python
import tracemalloc


class Plain:
    def __init__(self, x, y):
        self.x, self.y = x, y


class Slotted:
    __slots__ = ("x", "y")

    def __init__(self, x, y):
        self.x, self.y = x, y


def bytes_for(cls, count=100_000):
    tracemalloc.start()
    keep = [cls(1, 2) for _ in range(count)]
    used, _ = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    return used / len(keep)


print(bytes_for(Slotted) < bytes_for(Plain) * 0.75)  # -> True
try:
    Slotted(1, 2).z = 3
except AttributeError:
    print("no attribute z allowed")  # -> no attribute z allowed
```

On CPython 3.13 this small class needed about 96 bytes per object without slots and 56 with them (list entry included). It's a real saving for millions of objects and irrelevant for a few hundred.

The costs:

- No new attributes, and `cached_property` doesn't work because it needs a `__dict__`.
- Every class in the hierarchy must define `__slots__`. If a parent has a `__dict__`, instances still have one and you lose most of the benefit.
- You can't inherit from two parents that both have non-empty slots.

## Code examples

### A collection that behaves like a sequence

Inherit from `collections.abc.Sequence`, write two methods, and Python gives you the rest: iteration, `in`, `reversed`, `index` and `count`.

```python
from collections.abc import Sequence


class Page(Sequence):
    """One page of results, plus the cursor for the next page."""

    def __init__(self, items, next_cursor=None):
        self._items = list(items)
        self.next_cursor = next_cursor

    def __len__(self):
        return len(self._items)

    def __getitem__(self, index):
        return self._items[index]


page = Page(["a", "b", "c"], next_cursor="c")
print(len(page), page[-1], "b" in page)      # -> 3 c True
print(list(reversed(page)), page.index("b"))  # -> ['c', 'b', 'a'] 1
print(bool(Page([])))                         # -> False
```

The last line is a detail with consequences. An object with `__len__` equal to 0 is **falsy**. So `if page:` means "has items", not "is not None".

### A callable object

`__call__` lets an instance be used like a function. It fits when a function needs configuration *and* state that you want to inspect.

```python
class RateCounter:
    """Allows a fixed number of calls per key. Not for several processes."""

    def __init__(self, limit: int) -> None:
        self.limit = limit
        self.calls: dict[str, int] = {}

    def __call__(self, key: str) -> bool:
        self.calls[key] = self.calls.get(key, 0) + 1
        return self.calls[key] <= self.limit


allow = RateCounter(limit=2)
print([allow("sara"), allow("sara"), allow("sara")])  # -> [True, True, False]
print(allow.calls)                                    # -> {'sara': 3}
```

FastAPI uses this idea: `Depends(RoleChecker("admin"))` passes a configured instance, and FastAPI calls it for each request.

### Truthiness done on purpose

`bool(x)` calls `__bool__`. If that is missing it uses `__len__`. If both are missing, the object is true.

```python
class Result:
    def __init__(self, errors):
        self.errors = errors

    def __bool__(self):
        return not self.errors


print(bool(Result([])), bool(Result(["too short"])))  # -> True False
```

Use this carefully. `if result:` may read as "is there a result?". A named property such as `result.ok` leaves no doubt.

## Pitfalls and interview traps

> [!TRAP]
> **`__eq__` without `__hash__`.** The class becomes unhashable. A type that worked as a dict key yesterday raises `TypeError` today, after somebody added `__eq__`.

> [!TRAP]
> **Hash of a mutable field.** Change the field while the object is in a set, and `in` returns `False` although the object is there.

> [!TRAP]
> **Returning `False` or raising for an unknown type in an operator.** Return `NotImplemented`. Otherwise the other operand never gets its chance, so in a test, `order == mock.ANY` would be `False`.

> [!TRAP]
> **`if x:` when you mean `if x is not None:`.** Empty collections, zero and any object with `__len__` equal to 0 are falsy.

> [!TRAP]
> **Relying on `__del__` for clean-up.** You don't control when it runs, and it may not run at interpreter exit. Use a context manager.

## Interview questions

### Q1. What are dunder methods?

They are methods with double underscores on both sides, like `__len__` or `__eq__`, that Python calls when you use built-in syntax or functions on an object. `len(x)` calls `__len__`, `x[k]` calls `__getitem__`, `with x:` calls `__enter__` and `__exit__`.

They let my own classes work with the language and the standard library. If I implement `__iter__`, then `for`, `list()`, `sum()` and unpacking all work.

I implement the ones that make sense for the type, and I call the built-in function rather than the method. I also don't invent new dunder names, because that naming style is reserved for the language.

### Q2. What is the difference between `__str__` and `__repr__`?

`__repr__` is for developers: exact, and showing the type and important fields. The debugger, the interactive shell and containers use it. `__str__` is for end users, and `print` and f-strings use it.

If only one exists, it should be `__repr__`, because `str()` falls back to it. A list of objects always shows the `repr` of its items, so without it your logs say `<Order object at 0x7f...>`.

In production I treat `repr` as something that will be logged. I include the id and the status, and leave out tokens, passwords and personal data. Pydantic has `SecretStr` for exactly this reason.

### Q3. What does this print?

```python
class Tag:
    def __init__(self, name):
        self.name = name

    def __eq__(self, other):
        if not isinstance(other, Tag):
            return NotImplemented
        return self.name == other.name


tags = [Tag("new"), Tag("sale")]
print(Tag("new") in tags)   # -> True
print(Tag.__hash__)         # -> None
```

It prints `True` and then `None`.

`in` on a list compares the items one by one with `==`, so `__eq__` is enough.

But because the class defines `__eq__` without `__hash__`, Python set `__hash__` to `None`. `set(tags)` or `{Tag("new"): 1}` would raise `TypeError: unhashable type`.

If tags don't change after creation, I'd add `__hash__` returning `hash(self.name)`, or make it a frozen dataclass, which generates both methods correctly. If tags can change, unhashable is the right answer and I'd use the name as the key.

### Q4. Explain the contract between `__eq__` and `__hash__`.

Equal objects must have equal hashes, and the hash must stay the same while the object is in a set or used as a dict key.

The reason is how a hash table works. The hash decides where to look, and equality only confirms what is found there. If two equal objects have different hashes, the second lookup goes to another place and misses.

So I compute both from the same immutable fields, normally `hash((self.a, self.b))`. A constant hash such as `return 1` is legal but turns every lookup into a linear scan.

For database entities I'm careful. The primary key is `None` before the insert, so a hash based on it changes after a flush. SQLAlchemy models keep identity equality by default, and I leave that alone.

### Q5. When should you return `NotImplemented`, and what happens then?

In a binary operator or comparison when I don't know how to handle the other type. It tells Python "ask the other side".

For `a + b`, Python then tries `b.__radd__(a)`. If that also says `NotImplemented`, Python raises a clear `TypeError` with both type names. For `==`, it falls back to comparing identity, so the result is `False` and not an error.

If I returned `False` or raised immediately, a newer type that knows how to work with mine could never take part.

It must be returned, not raised. People confuse it with `NotImplementedError`, the exception for a method that a subclass has to provide. Since Python 3.14, using `NotImplemented` in a boolean test raises `TypeError`, which catches some of these mistakes.

### Q6. What is the difference between `__new__` and `__init__`?

`__new__` creates the object and returns it. It receives the class. `__init__` receives the finished object and fills it in, and must return `None`. Python calls `__init__` only if `__new__` returned an instance of the class.

I need `__new__` when I subclass an immutable type like `str` or `tuple`, because by the time `__init__` runs the value is already fixed.

Other uses are returning a cached instance or a different class. I avoid those: `Thing()` that doesn't create a new thing surprises readers, and `__init__` runs again on the cached object. A classmethod or a factory function says the same in an honest way.

### Q7. How do `__getattr__` and `__getattribute__` differ?

`__getattribute__` is called for every attribute access and contains the normal lookup. `__getattr__` is called only when that lookup raised `AttributeError`.

So `__getattr__` is the one to use for proxies, lazy loading or delegating to a wrapped object. It costs nothing for attributes that exist. Overriding `__getattribute__` slows down every access, and using `self.anything` inside it recurses. You must call `super().__getattribute__(name)`.

Two traps with `__getattr__`. It must raise `AttributeError` for names it doesn't know, or `hasattr` always says yes and `copy` and `pickle` behave strangely. And a property that raises `AttributeError` by mistake inside its body triggers `__getattr__`, so the real error is hidden.

### Q8. How would you make a custom class sortable?

Usually I wouldn't touch the class. `sorted(orders, key=lambda order: order.created_at)` is explicit, and different screens need different orders. `operator.attrgetter("created_at", "id")` does it for several fields.

If the type has one natural order, like a version number or a priority, I define `__lt__`. That is enough for `sorted`, `min` and `heapq`. For `<=` and `>=` as well, I add `functools.total_ordering` with `__eq__` and `__lt__`, or use `@dataclass(order=True)`, which compares fields in the order they are declared.

The easiest implementation compares tuples: `(self.major, self.minor) < (other.major, other.minor)`. I keep it consistent with `__eq__`, or sorting and equality disagree and the bugs are very confusing.

### Q9. What does `__slots__` do and when would you use it?

It declares the exact set of instance attributes. Python stores them in fixed positions and doesn't create a `__dict__` for each instance. The objects are smaller, and a typo such as `user.emial = ...` raises an error.

I use it for small objects that exist in very large numbers, such as points, tokens of a parser or events in memory. The easy way is `@dataclass(slots=True)`.

I don't use it everywhere. It blocks `cached_property`, complicates multiple inheritance, and loses most of its benefit if a parent class has no slots. For ordinary services the memory goes to query results and caches, so I'd measure first with `tracemalloc`. Often the better fix is not to hold a million objects at once.

### Q10. What is wrong with this code?

```python
class Settings:
    def __init__(self, values):
        self.values = values

    def __getattr__(self, name):
        return self.values.get(name)


settings = Settings({"debug": True})
print(settings.debug)         # -> True
print(settings.databse_url)   # -> None
print(hasattr(settings, "x"))  # -> True
```

`__getattr__` never raises `AttributeError`, so every name "exists". The typo `databse_url` returns `None` and the service fails later, far from the mistake. `hasattr` is always true.

There is a hidden second bug. `copy.copy(settings)` creates the object without `__init__`, looks for special methods, and `self.values` is missing, so `__getattr__` calls itself until `RecursionError`.

The fix is to raise `AttributeError(name)` when the key is missing, and to guard names that start with an underscore plus `values` itself. For configuration I wouldn't write this at all. A Pydantic settings class gives validation at startup, types and autocompletion.

### Q11. Why is `len(x)` a function and not a method?

Partly history, partly a good design reason. One function gives one name for the idea across all types: you never have to remember `size()`, `count` or `length`. Python can also check the result. `len()` raises an error if `__len__` returns a negative number or something that isn't an integer.

For built-in types it's fast too. CPython reads the stored size directly from the C structure, without looking up a method.

The general pattern is: the user calls the function or syntax, the class author implements the dunder method, and Python stands between them with checks and fallbacks. `iter()`, `bool()` and `in` are the same. `in`, for example, falls back to iteration when `__contains__` is missing.

### Q12. When is operator overloading a good idea in a business codebase?

When the operator already has that meaning for the type in the reader's mind. `money + money`, `date - date`, `permissions | extra` are fine. SQLAlchemy's `User.age > 18` and `pathlib`'s `/` also work, because the whole library is built around them.

It's bad when it's only shorter. `user + order` or `queue << job` makes a reader search for the definition.

With money I'd be strict: adding two different currencies raises an error, and multiplying money by money isn't defined. That's the real benefit. The type refuses calculations that make no sense.

> [!SENIOR]
> Bring in the team view: operators can't be searched for by name, they show up badly in stack traces, and they are hard to deprecate. A named method such as `money.plus(fee)` costs a few characters and avoids all three.

### Q13. Users report duplicates in a "unique" list that is built with a `set`. How do you debug it?

A set removes duplicates with `__hash__` and `__eq__`, so I'd look there first.

I take two objects that look the same and check `a == b` and `hash(a) == hash(b)`. If `a == b` is false, the class probably has no `__eq__` and uses identity, which is common when each object comes from a different session or was parsed twice. If they are equal but the hashes differ, the two methods use different fields. A third option is that an object was changed after it was added.

I'd also look at the data: `"Sara@example.com"` and `"sara@example.com "` are different strings.

The fix is normally to build uniqueness on an explicit key, `{order.id: order for order in orders}.values()`, which doesn't depend on how the class defines equality. And if this list must be unique by a business rule, a unique constraint in Postgres is the real guarantee.

### Q14. A colleague wants to add `__eq__` to all SQLAlchemy models to make tests easier. What do you say?

I understand the wish, but I'd say no for the models.

Inside one session, SQLAlchemy already gives one object per row, so identity works. Defining `__eq__` alone makes the model unhashable, so it can't be a dict key, go into a `set`, or be used in a `Mapped[set[...]]` relationship. Adding a hash on the primary key has its own problem: the key is `None` until the flush, so the hash changes.

Comparing all fields is worse, because reading an unloaded relationship or an expired attribute can start a query from inside `==`.

I'd offer a test helper instead: `as_dict(model)`, or compare the Pydantic response models, which already have value equality. That gives the test the same comfort and leaves production behaviour alone.

> [!SENIOR]
> The pattern in this answer is what is being judged: find the real need (readable assertions), name the concrete risk, and offer a cheaper way to get it.

## Problem solving

### Problem 1: A case-insensitive header map

Build `Headers`, a mapping where `headers["content-type"]` and `headers["Content-Type"]` are the same entry, but the original spelling is kept when you iterate. It should support `in`, `len`, `get`, `dict(...)` and `==`.

#### Solution

Inherit from `MutableMapping`. You write five methods, and `get`, `pop`, `update`, `items`, `in` and `==` come from the base class.

```python
from collections.abc import MutableMapping


class Headers(MutableMapping):
    def __init__(self, initial=()):
        self._data: dict[str, tuple[str, str]] = {}
        self.update(initial)

    def __setitem__(self, name, value):
        self._data[name.lower()] = (name, value)

    def __getitem__(self, name):
        return self._data[name.lower()][1]

    def __delitem__(self, name):
        del self._data[name.lower()]

    def __iter__(self):
        return (original for original, _ in self._data.values())

    def __len__(self):
        return len(self._data)

    def __repr__(self):
        return f"Headers({dict(self)!r})"


headers = Headers({"Content-Type": "text/html"})
headers["content-type"] = "application/json"
print(headers)
print("CONTENT-TYPE" in headers, len(headers))
print(headers.get("x-missing", "none"))
```

```text
Headers({'content-type': 'application/json'})
True 1
none
```

What to say:

- Inheriting from `dict` would be wrong here. The `dict` constructor and `update` don't call an overridden `__setitem__`.
- `Mapping.__eq__` compares `dict(self)` with `dict(other)`, so `==` is still case-sensitive for names. If that matters, override it and compare the lowercase keys.
- A mutable mapping is unhashable, which is correct.
- Real HTTP headers can repeat (`Set-Cookie`), so real libraries store a list of pairs. Say this before the interviewer does.

### Problem 2: Money that refuses nonsense

Write an immutable `Money` with an amount in cents and a currency. Equal money must work as a dict key. Adding different currencies must raise an error. `3 * money` must work.

#### Solution

```python
class Money:
    __slots__ = ("_cents", "_currency")

    def __init__(self, cents: int, currency: str) -> None:
        self._cents, self._currency = cents, currency

    def __repr__(self) -> str:
        return f"Money({self._cents}, {self._currency!r})"

    def __eq__(self, other):
        if not isinstance(other, Money):
            return NotImplemented
        return self._key() == other._key()

    def __hash__(self) -> int:
        return hash(self._key())

    def _key(self):
        return (self._cents, self._currency)

    def __add__(self, other):
        if not isinstance(other, Money):
            return NotImplemented
        if other._currency != self._currency:
            raise ValueError(f"{self._currency} + {other._currency}")
        return Money(self._cents + other._cents, self._currency)

    def __mul__(self, times):
        if not isinstance(times, int):
            return NotImplemented
        return Money(self._cents * times, self._currency)

    __rmul__ = __mul__
```

And how it behaves:

```python
price = Money(250, "EUR")
print(3 * price, {price: "mug"}[Money(250, "EUR")])  # -> Money(750, 'EUR') mug
try:
    price + Money(100, "USD")
except ValueError as error:
    print(error)                                     # -> EUR + USD
```

Two different failures get two different answers. An unknown **type** returns `NotImplemented`. A known type with a wrong **value** raises an error.

`__eq__` and `__hash__` share `_key()`, so they can't drift apart. "Immutable" here is a convention: underscore names and no setters. In real code `@dataclass(frozen=True, slots=True)` writes half of this for you, as the Dataclasses, Enums and Value Types topic shows.

## Recap

- Built-in syntax and functions call dunder methods, looked up on the class.
- Write `__repr__` first, and keep secrets out of it.
- Defining `__eq__` alone makes a class unhashable. Equal objects need equal hashes.
- Build the hash only from fields that never change.
- Return `NotImplemented` for unknown types in operators and comparisons. Raise for known types with bad values.
- `__new__` creates, `__init__` fills in. You need `__new__` mainly for immutable types.
- `__getattr__` runs only for missing names. `__getattribute__` runs for every access.
- An object with `__len__` equal to 0 is falsy. Use `is not None` when you mean it.
- `__slots__` saves memory for very many small objects and costs flexibility.
- Inherit from `collections.abc` classes to get a complete container from a few methods.
