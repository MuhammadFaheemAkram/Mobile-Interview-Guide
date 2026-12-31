---
title: Names, Objects and Mutability
summary: "How names point to objects, why two names can change the same list, and how copying, default arguments and hashing follow from that one idea."
level: core
tags: [python, mutability, references, copy, hashing]
checked: 2026-12-23
---

## Overview

On some days, every new account starts with SMS alerts switched on, although nobody asked for them. A restart of the server makes the problem disappear for a few hours. The code review had looked for exactly this kind of bug and found that the defaults are copied:

```python
DEFAULTS = {"language": "en", "alerts": ["email"]}

def new_settings(wants_sms: bool) -> dict:
    settings = DEFAULTS.copy()
    if wants_sms:
        settings["alerts"].append("sms")
    return settings
```

`copy()` made a new dict, but both dicts point to the same `alerts` list. The first person who chose SMS chose it for everybody after them.

In Python a variable is a **name tag tied to an object**. Assignment ties the tag to an object. It never copies the object. That explains most of the "strange" behaviour that people meet: a list that changes when nobody touched it, a default argument that remembers earlier calls, a function that changes its caller's data, and a grid where one edit changes three rows.

Interviewers like this topic because if you can draw the arrows between names and objects, you can answer every question here without guessing.

## How it works under the hood

### Every object has an identity, a type and a value

- **Identity** never changes during the object's life. `id(obj)` returns it as a number. In CPython it is the memory address.
- **Type** decides what the object can do.
- **Value** may or may not be changeable, depending on the type.

Names live in a namespace, which is a mapping from a name to a reference. `a = []` creates a list and binds the name `a` to it. `b = a` binds a second name to the **same** list.

```python
a = [1, 2]
b = a           # no copy: one list, two names
b.append(3)
print(a)        # -> [1, 2, 3]
print(a is b)   # -> True

b = [9]         # rebinding: b now points somewhere else
print(a)        # -> [1, 2, 3]
```

The two operations look alike and are completely different:

- **Mutation** (`b.append(3)`, `b[0] = 5`, `b.name = "x"`) changes the object. Every name that points to it sees the change.
- **Rebinding** (`b = [9]`) moves one name tag. No object changes and no other name is affected.

```mermaid
flowchart TD
  A["name a"] --> L["list 1, 2, 3"]
  B["name b before rebinding"] --> L
  C["name b after rebinding"] --> M["list 9"]
```

### Mutable and immutable types

| Immutable | Mutable |
| --- | --- |
| `int`, `float`, `bool`, `Decimal` | `list` |
| `str`, `bytes` | `dict` |
| `tuple`, `frozenset` | `set`, `bytearray` |
| `None`, `datetime`, `UUID` | most classes you write |

An immutable object cannot change after it is created. `text.upper()` returns a new string, and `count += 1` creates another `int` and rebinds the name. Sharing an immutable object is always safe, which is why nobody worries about aliasing with numbers and strings.

Immutability is **shallow**. A tuple's slots are fixed, but a slot may point to a list, and that list can still change.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** a Swift array is a value type, so `var b = a` behaves like a copy. A Python list behaves like a list in Kotlin or Dart, or like a Swift `class` instance: assignment shares it. Python also has no `let`, `val` or `final` at run time. `typing.Final` is only checked by a type checker.

### How arguments are passed

Python passes **object references by value**. The parameter becomes a new local name for the caller's object. Some people call it "pass by object reference" or "call by sharing".

Two consequences follow:

```python
def add_item(items: list[str]) -> None:
    items.append("milk")     # mutates the caller's list


def replace(items: list[str]) -> None:
    items = ["bread"]        # rebinds the local name only


cart = ["eggs"]
add_item(cart)
replace(cart)
print(cart)   # -> ['eggs', 'milk']
```

It is not pass by value, because `add_item` changed the caller's list. It is not pass by reference either, because `replace` could not change what `cart` points to.

A common convention helps the reader: a function that mutates its argument returns `None`, like `list.sort()`. A function that returns a new object leaves the input alone, like `sorted()`.

### `+=` does two different things

`x += y` calls `x.__iadd__(y)` if the type has it, and then **assigns the result back to `x`**. Without `__iadd__` it becomes `x = x + y`.

- On a `list`, `+=` extends the same object in place.
- On a `tuple`, `str` or `int`, it creates a new object and rebinds the name.

```python
nums = [1]
same = nums
nums += [2]            # in place
print(same)            # -> [1, 2]
nums = nums + [3]      # new list
print(same, nums)      # -> [1, 2] [1, 2, 3]

point = (1,)
old = point
point += (2,)          # new tuple
print(old, point)      # -> (1,) (1, 2)
```

### Identity and interning

CPython reuses some immutable objects to save memory and time. This is called **interning** or caching:

- Small integers are created once and shared. The range is -5 to 256 up to Python 3.14 and goes up to 1024 in 3.15, so it is clearly not a language promise.
- String constants that look like identifiers are shared, and so are attribute names.
- Constants inside one compiled unit are often merged.

```python
x, y = int("256"), int("256")
print(x is y)    # -> True
x, y = int("5000"), int("5000")
print(x is y)    # -> False
print(x == y)    # -> True
```

This is why `is` on numbers and strings "works" in a small test and then fails. The result depends on the implementation, the version, and even on how the code was compiled. Use `==` for values.

### Shallow and deep copies

- A **shallow copy** creates a new outer container with the same inner objects. `list(x)`, `x[:]`, `x.copy()`, `dict(x)`, `{**x}` and `copy.copy(x)` are all shallow.
- A **deep copy**, `copy.deepcopy(x)`, copies everything that can be reached. It remembers what it has already copied, so shared objects and cycles stay correct.

```python
import copy

order = {"id": 1, "tags": ["new"]}
shallow = order.copy()
deep = copy.deepcopy(order)

order["id"] = 2
order["tags"].append("vip")

print(shallow)  # -> {'id': 1, 'tags': ['new', 'vip']}
print(deep)     # -> {'id': 1, 'tags': ['new']}
```

The shallow copy has its own `id` slot, but its `tags` slot points to the same list.

`deepcopy` is slow and can copy more than you want, such as a client or a cache that an object refers to. Copy only the level you are going to change, or use immutable data and skip the question.

### Hashable objects

An object is **hashable** if it has a hash that never changes during its life, and if equal objects have equal hashes. Only hashable objects can be a dict key or a set member, because the hash decides where the item is stored.

- Immutable built-ins are hashable. A `tuple` or `frozenset` is hashable only if **everything inside it** is.
- `list`, `dict` and `set` are not hashable.
- Instances of your classes are hashable by identity by default. If you define `__eq__` without `__hash__`, Python makes them unhashable, to protect you.

```python
print(hash((1, "a")) == hash((1, "a")))  # -> True
try:
    {(1, ["a"]): "x"}
except TypeError as error:
    print("unhashable" in str(error))    # -> True
```

## Code examples

### Defaults that remember

Default values are evaluated **once**, when the `def` line runs. They are stored on the function object and reused in every call. A mutable default is therefore shared between calls.

```python
def add_tag(tag: str, tags: list[str] = []) -> list[str]:
    tags.append(tag)
    return tags


print(add_tag("a"))            # -> ['a']
print(add_tag("b"))            # -> ['a', 'b']
print(add_tag.__defaults__)    # -> (['a', 'b'],)
```

The fix is to use `None` as the marker and create the list inside:

```python
def add_tag(tag: str, tags: list[str] | None = None) -> list[str]:
    result = [] if tags is None else list(tags)
    result.append(tag)
    return result


print(add_tag("a"), add_tag("b"))  # -> ['a'] ['b']
```

This version also copies the caller's list, so it never surprises the caller. The same trap applies to `def log(at=datetime.now())`: every call gets the time when the module was loaded.

### The shared row

Multiplying a list repeats the **reference**, not the object.

```python
wrong = [[0] * 3] * 2
wrong[0][0] = 7
print(wrong)   # -> [[7, 0, 0], [7, 0, 0]]

right = [[0] * 3 for _ in range(2)]
right[0][0] = 7
print(right)   # -> [[7, 0, 0], [0, 0, 0]]
```

`[0] * 3` is safe because the repeated object is an immutable `int`. The same trap hides in `dict.fromkeys(keys, [])`, where every key gets one shared list.

### Dataclasses protect you, class attributes do not

```python
from dataclasses import dataclass, field


class Basket:
    items: list[str] = []      # one list for the whole class


first, second = Basket(), Basket()
first.items.append("pen")
print(second.items)            # -> ['pen']


@dataclass
class SafeBasket:
    items: list[str] = field(default_factory=list)


one, two = SafeBasket(), SafeBasket()
one.items.append("pen")
print(two.items)               # -> []
```

A dataclass raises `ValueError` if you write a plain `[]` as a default. Pydantic models accept it and give each instance its own copy. In SQLAlchemy, write `default=dict` or `default=list`, passing the callable and not an instance.

### Updating without mutation

Immutable data plus "make a changed copy" is easier to reason about than careful mutation.

```python
from dataclasses import dataclass, replace


@dataclass(frozen=True)
class Address:
    city: str
    zip_code: str


home = Address("Oslo", "0150")
moved = replace(home, zip_code="0250")
print(home.zip_code, moved.zip_code)  # -> 0150 0250

defaults = {"page": 1, "size": 20}
params = defaults | {"size": 50}      # new dict, defaults untouched
print(params, defaults["size"])       # -> {'page': 1, 'size': 50} 20
```

`replace` is the Python version of Kotlin's `copy(...)`. Since 3.13 there is also a general `copy.replace()` that works with dataclasses, named tuples and `datetime`.

## Pitfalls and interview traps

> [!TRAP]
> "Python passes simple types by value and objects by reference." There is one rule for everything: the reference is passed. An `int` only *looks* passed by value because nothing can mutate it.

> [!TRAP]
> `result = items.sort()` sets `result` to `None`. Methods that mutate return `None` on purpose. Use `sorted(items)` when you want a new list.

> [!TRAP]
> "A tuple is always hashable because it is immutable." Only if all its items are hashable. `(1, [2])` cannot be a dict key.

> [!TRAP]
> Removing items from a list while looping over it skips elements, because the positions shift under the loop. Build a new list, or loop over a copy. A dict raises `RuntimeError` when its size changes during iteration.

> [!WARNING]
> Changing a JSON column in place, such as `user.settings["theme"] = "dark"`, is **not saved** by SQLAlchemy by default. The attribute still points to the same dict, so the session sees no change. Assign a new dict, or map the column with `MutableDict.as_mutable(JSONB)`, which tracks top-level changes only.

## Interview questions

### Q1. What happens when you write `b = a` in Python?

The name `b` is bound to the same object that `a` points to. Nothing is copied. If the object is mutable and I change it through `b`, I see the change through `a`, because there is only one object.

If I then write `b = something_else`, only `b` moves. `a` still points to the first object. So the question I always ask is: did this line **mutate** an object, or did it **rebind** a name? When I need an independent list, I make a copy with `a.copy()` and I remember that this copies only the outer level.

### Q2. Is Python pass by value or pass by reference?

Neither, in the classic sense. Python passes a reference to the object, and the parameter is a new local name for it. People call that pass by object reference or call by sharing.

The function can mutate a mutable argument, and the caller sees it. The function cannot make the caller's variable point to another object. It is the same model as class instances in Swift, Kotlin or Dart, but in Python it applies to everything, including numbers and lists.

In practice I avoid mutating arguments. If a function must do it for speed, I say so in the name and return `None`.

### Q3. Which built-in types are mutable, and why does it matter?

`list`, `dict`, `set` and `bytearray` are mutable. `int`, `float`, `bool`, `str`, `bytes`, `tuple`, `frozenset` and `None` are immutable.

It matters in four places. **Sharing**: two names pointing to a mutable object affect each other. **Keys**: only hashable objects can be dict keys, and mutable built-ins are not hashable. **Defaults**: a mutable default argument is shared between calls. **Concurrency**: an immutable object can be read from many threads without a lock.

So I use tuples and frozen dataclasses for values that travel between layers, and I keep lists and dicts local to one function.

### Q4. What does this print?

```python
def extend(values, extra=[]):
    extra.append(len(values))
    values += extra
    return extra


data = [10, 20]
extend(data)
print(data)
print(extend([], [5]))
print(extend(data))
print(data)
```

```text
[10, 20, 2]
[5, 0]
[2, 3]
[10, 20, 2, 2, 3]
```

The default list is created once. The first call puts `2` in it, and `values += extra` extends the caller's list in place.

The second call passes its own list, so the default is not touched. It returns `[5, 0]`.

The third call uses the default again. It still holds `2`, and gets `3`, because `data` now has three items. Then both numbers are added to `data`. There are two separate bugs here: the mutable default, and the `+=` that silently changes the argument.

### Q5. What is the difference between a shallow copy and a deep copy?

A shallow copy creates a new container and puts the same inner objects in it. A deep copy also copies the inner objects, all the way down.

For a flat list of numbers or strings, they give the same result, and shallow is much cheaper. For nested data, a shallow copy shares the inner lists and dicts, so a change deep inside is visible in both.

I rarely use `deepcopy` in production. It is slow on big structures, and it can follow references to things that should not be copied, such as a lock or an open connection, which raises an error. I copy the level I change, or convert the data to an immutable model at the boundary.

### Q6. Why does `a is b` return `True` for 100 but `False` for 5000?

CPython creates small integers once and reuses them, so every `100` is the same object. For larger numbers, each calculation usually creates a new object, so two equal values have different identities.

It gets more confusing: two `5000` constants in the same file can be the same object, because the compiler merges equal constants. So the answer also depends on where the numbers came from.

The exact range is not the point, and it grew in Python 3.15. The lesson is that identity of immutable values is an implementation detail. I compare values with `==` and keep `is` for `None`, enum members and sentinels. A linter rule catches `is` with a literal.

### Q7. What happens here, and why?

```python
row = ("total", [1, 2])
try:
    row[1] += [3]
except TypeError as error:
    print(error)
print(row)
```

```text
'tuple' object does not support item assignment
('total', [1, 2, 3])
```

It fails **and** it works. `row[1] += [3]` has two steps. First it calls `__iadd__` on the list, which extends the list in place and succeeds. Then Python assigns the result back to `row[1]`, and a tuple does not allow that, so it raises.

The list has already changed when the exception appears. `row[1].append(3)` or `row[1].extend([3])` would work without an error, because there is no assignment. The wider lesson: do not put mutable objects in a tuple that you want to treat as a constant.

### Q8. What makes an object hashable, and what goes wrong if you break the rule?

It needs a `__hash__` that stays the same for its whole life, and an `__eq__` that agrees with it: if `a == b`, then `hash(a) == hash(b)`.

A dict uses the hash to choose where to look. If I use an object as a key and then change a field that takes part in the hash, the dict looks in the wrong place. The entry is still there, but `key in d` returns `False`. It becomes a lost entry, and in a cache it is a slow memory leak.

So for keys I use tuples, strings, enums or a `@dataclass(frozen=True)`, which generates a matching `__eq__` and `__hash__`. I never write `__hash__` on a mutable class.

### Q9. How do you write a function that takes an optional list?

```python
def notify(user_id: int, channels: list[str] | None = None) -> None:
    selected = ["push"] if channels is None else channels
    ...
```

`None` is the default, and the real value is created inside. If `None` is itself a meaningful argument, for example "clear this field", I use a private sentinel such as `_MISSING = object()` and test `if value is _MISSING`. Python 3.15 adds a built-in `sentinel` type for this.

Another good choice is an immutable default: `channels: tuple[str, ...] = ("push",)`. It cannot be changed, so sharing it is safe. If the function only reads the argument, I type it as `Sequence[str]` or `Iterable[str]`, and the type checker then stops me from mutating it by mistake.

### Q10. How do you protect an object's internal list from its callers?

If a method returns `self._items`, the caller receives the real list and can change my state without my knowledge. Python has no access control to stop this, so I decide what to return.

Usually I return a tuple, `tuple(self._items)`, which is a cheap shallow copy and clearly read-only. For a dict I can return `types.MappingProxyType(self._data)`, a read-only live view with no copying. I also copy on the way in: `self._items = list(items)`, because the caller may keep their reference and change it later.

For a hot path with a large list, I might skip the copy, type the result as `Sequence[str]` and trust the checker. That is a deliberate trade-off, not the default.

### Q11. What do `del` and garbage collection have to do with names?

`del x` removes the **name**, not the object. The object is destroyed when nothing refers to it any more. CPython counts references, so that usually happens at once. It is close to ARC in Swift.

The practical point is that an object stays alive as long as anything still points to it: a global cache, a closure, a stored exception with its traceback. If a service's memory grows, I look for a long-lived container that keeps references, not for a missing `del`. A cache dict with no size limit is the most common one. The internals are covered in the Memory, Reference Counting and Garbage Collection topic.

### Q12. A user sometimes sees another user's data in a response. The code has no obvious bug. Where do you look?

I look for **shared mutable state between requests**. A server process handles many users with the same module-level objects. This is the biggest difference from an app, where one process serves one person.

My checklist:

- a mutable default argument
- a class attribute used as an instance attribute
- a module-level dict that holds the "current user"
- an `lru_cache` that returns a mutable object, which a caller then edits
- a singleton service that stores request data on `self`

I confirm it by sending requests from two accounts at the same time in a test. The fix is to keep request data in parameters or in a `ContextVar`, and to make shared objects immutable. I also treat it as a privacy incident: stop the leak first, find who was affected, then prevent it with a lint rule. Ruff's B006 catches mutable defaults and RUF012 catches mutable class attributes.

> [!SENIOR]
> Say out loud that it is a security incident and not only a bug. Containment, scope and notification come before the elegant fix.

### Q13. A cached settings dictionary sometimes contains wrong values. How would you debug and prevent it?

The likely cause is aliasing. The cache returns the same dict to everybody, and one caller changes it, for example `settings.pop("debug")`. After that, everyone sees the changed version until the process restarts. With several workers, only one of them is wrong, so it looks random.

To find it, I wrap the cached value in `MappingProxyType` in staging. The code that tries to change it now raises an error, with a traceback that points to the line.

To prevent it, I cache immutable objects: a frozen Pydantic model or a frozen dataclass. Returning a deep copy on each read also works but costs time on every request. On Python 3.15 a built-in `frozendict` exists, which fits this case well.

> [!SENIOR]
> The strong part of this answer has two steps. First turn a silent, random bug into a loud one at the exact line. Then remove the whole class of bug with an immutable type.

### Q14. Would you make everything immutable in a Python codebase?

No. I use immutability where data is **shared or long-lived**, and mutation where it is **local**.

Value objects, configuration, events, cache entries and dict keys are frozen. They cross layers or threads, and nobody should be able to change them from a distance. Inside a function, building a list with `append` is clear and fast, and a persistent-collections library would only add cost and confusion.

SQLAlchemy models are mutable by design, because the session tracks changes to them. So I keep them inside the service layer and return separate read models. The cost of immutability in Python is real: a frozen dataclass is slower to create, and copies take memory. For most services that is far below the cost of one database query.

## Problem solving

### Problem 1: Merge nested settings without touching the inputs

Write `merge(base, override)`. It returns a new dictionary where values from `override` win. When both sides have a dictionary under the same key, merge them recursively. Neither input may change, now or when the result is changed later.

#### Solution

`base | override` is not enough: it is shallow, so a nested section would be replaced as a whole.

```python
import copy
from typing import Any


def merge(base: dict[str, Any], override: dict[str, Any]) -> dict[str, Any]:
    result = copy.deepcopy(base)
    for key, value in override.items():
        current = result.get(key)
        if isinstance(current, dict) and isinstance(value, dict):
            result[key] = merge(current, value)
        else:
            result[key] = copy.deepcopy(value)
    return result
```

```python
base = {"db": {"host": "localhost", "pool": 5}, "tags": ["a"]}
prod = {"db": {"host": "db.example.com"}}

merged = merge(base, prod)
print(merged["db"])   # -> {'host': 'db.example.com', 'pool': 5}

merged["tags"].append("b")
print(base["tags"])   # -> ['a']
```

The deep copies are what protect the inputs. Without them, `merged["tags"]` would be the list from `base`. The function copies nested parts more than once, which is fine for configuration. For large data, build the result key by key and copy only the leaves.

Ask the interviewer what should happen with lists (replace or join?) and with an explicit `None` in the override. Here lists are replaced and `None` wins.

### Problem 2: Find the lost key

A colleague's cache never returns a hit after an update. Explain the output and fix the class.

```python
class Region:
    def __init__(self, name: str) -> None:
        self.name = name

    def __eq__(self, other: object) -> bool:
        return isinstance(other, Region) and self.name == other.name

    def __hash__(self) -> int:
        return hash(self.name)


region = Region("north")
cache = {region: "tiles"}
region.name = "north-east"
print(region in cache, len(cache))  # -> False 1
```

#### Solution

The entry was stored in the place chosen by `hash("north")`. After the rename, the lookup uses `hash("north-east")` and looks elsewhere. Looking it up with a fresh `Region("north")` fails too: the hash matches, but the stored key no longer equals it. The entry can only be reached by looping over the dict.

The rule is that a key must not change. A frozen dataclass enforces it and writes both methods for you:

```python
from dataclasses import dataclass, replace


@dataclass(frozen=True)
class Region:
    name: str


region = Region("north")
cache = {region: "tiles"}
renamed = replace(region, name="north-east")
print(cache[Region("north")], renamed in cache)  # -> tiles False
```

If the object must stay mutable, use a stable value as the key instead, such as its database id.

## Recap

- A name is a tag on an object. Assignment never copies.
- Mutation changes the object for every name. Rebinding moves one name only.
- Arguments are passed as references: a function can mutate your list, but cannot rebind your variable.
- `+=` extends a list in place and creates a new tuple, string or number.
- Default arguments are evaluated once. Use `None` and create the value inside.
- `copy()` and slicing are shallow. `deepcopy` copies everything and is slow.
- Compare values with `==`. Interning is an implementation detail.
- Dict keys must be hashable and must not change. Frozen dataclasses are a good choice.
- In a server, module-level mutable state is shared by all users of that process.
