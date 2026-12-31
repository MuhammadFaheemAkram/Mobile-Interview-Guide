---
title: Duck Typing, Protocols and ABCs
summary: "Three ways to say 'this object can do X' in Python: just try it, inherit from an abstract base class, or describe the shape with a Protocol, and how to choose."
level: core
tags: [python, duck-typing, protocols, abc, interfaces]
checked: 2026-12-23
---

## Overview

In most languages, a function accepts an object because of its **declared type**. In Python, a function accepts an object because the object **has the methods the function calls**. Nobody checks before the call. If the method is missing, you get an exception at that line.

This is **duck typing**: if it walks like a duck and quacks like a duck, treat it as a duck.

Duck typing is flexible, but nothing in the code says what an object must provide. Python has two tools to write that contract down:

- An **abstract base class (ABC)**: a class you inherit from. Python refuses to create an object if a required method is missing.
- A **Protocol**: a description of a shape. Any class with the right methods matches, without inheriting anything. A type checker verifies it before you run the code.

Interviewers ask about this because it shows whether you design Python code or translate another language into it. The usual questions are "ABC or Protocol?", "what is EAFP?" and "does `runtime_checkable` make it safe?".

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** an ABC is close to a Kotlin or Dart abstract class: you must name it as a parent. A Python `Protocol` is *not* quite a Swift protocol. Swift needs a declared conformance (`struct S: Store`). Python only looks at the shape, like interfaces in Go or TypeScript.

## How it works under the hood

### Duck typing: a lookup at run time

When Python runs `store.get(key)`, it does not ask "is this a Store?". It looks up the attribute named `get` on the object, then calls the result. The lookup happens on every call, by name.

So one function can work with types that know nothing about each other:

```python
import io

def count_lines(source) -> int:
    return sum(1 for _ in source)

print(count_lines(["a", "b", "c"]))        # -> 3
print(count_lines(io.StringIO("x\ny\n")))  # -> 2
print(count_lines({"k1": 1, "k2": 2}))     # -> 2
```

A list, a file-like object and a dict share no useful parent class. They can all be iterated, and that is all this function needs.

Built-in syntax works the same way. `len(x)` looks for `__len__`, `for` looks for `__iter__`, `with` looks for `__enter__` and `__exit__`. These special methods are covered in The Data Model and Dunder Methods.

### EAFP and LBYL

Two styles exist for dealing with "maybe it can't do that":

- **LBYL**, "look before you leap": check first, then act.
- **EAFP**, "easier to ask forgiveness than permission": act, and catch the exception.

```python
prices = {"tea": 3}

def price_lbyl(name: str) -> int:
    if name in prices:          # check
        return prices[name]     # then act
    return 0

def price_eafp(name: str) -> int:
    try:
        return prices[name]     # act
    except KeyError:            # handle the failure
        return 0

print(price_lbyl("tea"), price_eafp("milk"))  # -> 3 0
```

Python code often prefers EAFP, for a real reason: a check can become false before you act on it. "Does the file exist?" followed by "open it" is a race, because another process can delete the file in between. `try: open(...)` has no gap.

Speed matters less. A `try` block costs almost nothing when no exception happens, and a raised exception costs more than an `if`. So use EAFP when failure is rare or when a race is possible, and a simple check when failure is common.

### Abstract base classes: the contract is a parent

An ABC is a class that inherits from `abc.ABC` and marks methods with `@abstractmethod`. The class records the names of its unfinished methods. When you try to create an object, Python looks at that record and raises `TypeError` if it isn't empty.

```python
from abc import ABC, abstractmethod

class Storage(ABC):
    @abstractmethod
    def put(self, key: str, data: bytes) -> None: ...

    @abstractmethod
    def get(self, key: str) -> bytes: ...

    def copy(self, src: str, dst: str) -> None:   # shared, not abstract
        self.put(dst, self.get(src))

class S3(Storage):
    def put(self, key: str, data: bytes) -> None: ...

try:
    S3()
except TypeError as error:
    print(error)
```

```text
Can't instantiate abstract class S3 without an implementation for abstract method 'get'
```

Two details matter in interviews:

- The check happens when you **create an object**, not when you define the class.
- Only the **name** is checked. A `get` with the wrong parameters passes at run time. A type checker catches it.

An ABC can also carry real code. `copy` above works for every subclass. This is the main thing an ABC gives you that a pure shape does not.

### Protocols: the contract is a shape

`typing.Protocol` describes methods and attributes. A class matches when it has them with compatible types. This is called **structural typing**: the structure decides, not the family tree. An ABC is **nominal typing**: the declared name decides.

```python
from typing import Protocol

class Storage(Protocol):
    def put(self, key: str, data: bytes) -> None: ...
    def get(self, key: str) -> bytes: ...

class MemoryStorage:                  # no parent class
    def __init__(self) -> None:
        self._items: dict[str, bytes] = {}

    def put(self, key: str, data: bytes) -> None:
        self._items[key] = data

    def get(self, key: str) -> bytes:
        return self._items[key]

def save_avatar(storage: Storage, user_id: int, image: bytes) -> str:
    key = f"avatars/{user_id}.png"
    storage.put(key, image)
    return key

print(save_avatar(MemoryStorage(), 7, b"png"))  # -> avatars/7.png
```

At run time the `Storage` annotation does nothing. The value comes from a type checker such as mypy, pyright or ty. If `put` took `data: str`, mypy would report this before the code runs:

```text
error: Argument 1 to "save_avatar" has incompatible type
    "MemoryStorage"; expected "Storage"
note: Following member(s) of "MemoryStorage" have conflicts:
note:     Expected:
note:         def put(self, key: str, data: bytes) -> None
note:     Got:
note:         def put(self, key: str, data: str) -> None
```

No checker in your CI means no checking at all: the Protocol is then only documentation.

### `runtime_checkable` and its limits

By default, `isinstance(x, SomeProtocol)` raises `TypeError`. The `@runtime_checkable` decorator allows it, but the check is shallow: it only asks whether the names exist.

```python
from typing import Protocol, runtime_checkable

@runtime_checkable
class Closable(Protocol):
    def close(self) -> None: ...

class Door:
    def close(self, slowly: bool, times: int) -> str:   # wrong signature
        return "closed"

print(isinstance(Door(), Closable))  # -> True
print(isinstance(42, Closable))      # -> False
```

`Door` passes, yet `door.close()` would fail. Treat it as a quick "does it have this method?" test, never as validation.

### The ready-made ABCs in `collections.abc`

You rarely need to write contracts for basic behaviour. The standard library has them:

| Name | Needs | Means |
| --- | --- | --- |
| `Iterable` | `__iter__` | works in a `for` loop |
| `Sized` | `__len__` | has a length |
| `Sequence` | `__getitem__`, `__len__` | ordered, indexable, read only |
| `Mapping` | `__getitem__`, `__iter__`, `__len__` | dict-like, read only |
| `MutableMapping` | also `__setitem__`, `__delitem__` | dict-like, writable |
| `Callable` | `__call__` | can be called |

The small ones (`Iterable`, `Sized`, `Callable`, `Hashable`) recognise any class with the right method, without inheritance. They do this with a hook named `__subclasshook__`.

The big ones (`Sequence`, `Mapping`) don't. A class with `__getitem__` and `__len__` could be a list or a dict, so Python can't guess. You must inherit, or register the class. In return, inheriting gives you free methods: a `Mapping` gets `get`, `keys`, `items`, `values`, `__contains__` and `__eq__`.

### How to choose

```mermaid
flowchart TD
  A["Need to accept several types"] --> B{"One small script or helper?"}
  B -->|yes| C["Plain duck typing"]
  B -->|no| D{"Do subclasses share real code?"}
  D -->|yes| E["ABC"]
  D -->|no| F["Protocol"]
```

| | Duck typing | ABC | Protocol |
| --- | --- | --- | --- |
| Must inherit | no | yes | no |
| Checked when | call fails | object is created | type checker runs |
| Shared code | no | yes | only if inherited |
| Third-party classes | work | need `register()` | work |

## Code examples

### A Protocol at the edge of a service

The best place for a Protocol is the boundary between your business code and the outside world: storage, email, payments, a clock. The service says what it needs, in its own words.

```python
from dataclasses import dataclass, field
from typing import Protocol

class Mailer(Protocol):
    def send(self, to: str, subject: str, body: str) -> None: ...

@dataclass
class SignupService:
    mailer: Mailer

    def register(self, email: str) -> None:
        # ... save the user here ...
        self.mailer.send(email, "Welcome", "Thanks for joining")
```

In a test, pass a small fake. It doesn't import or inherit anything from the service:

```python
@dataclass
class FakeMailer:
    sent: list[str] = field(default_factory=list)

    def send(self, to: str, subject: str, body: str) -> None:
        self.sent.append(f"{subject} -> {to}")

mailer = FakeMailer()
SignupService(mailer).register("sam@example.com")
print(mailer.sent)  # -> ['Welcome -> sam@example.com']
```

The production class can wrap any provider's SDK. The SDK's author never heard of `Mailer`, and that is fine.

### A small Protocol accepts more

Ask for the least you need. A function that only reads should not demand a full storage object:

```python
from typing import Protocol
import io

class SupportsRead(Protocol):
    def read(self, size: int = -1, /) -> bytes: ...

def checksum(source: SupportsRead) -> int:
    total = 0
    while chunk := source.read(1024):
        total = (total + sum(chunk)) % 65536
    return total

print(checksum(io.BytesIO(b"hello")))  # -> 532
```

Open files, `BytesIO`, an upload object and an HTTP response wrapper can all match. The `/` says the parameter is positional only, so implementations may name it differently. This is the "interface segregation" idea from SOLID, and Protocols make it cheap. Python 3.14 added ready-made `io.Reader` and `io.Writer` protocols for this case.

### An ABC that shares an algorithm

Here every exporter does the same three steps. Only one step differs, so the base class owns the flow. This is the template method pattern.

```python
from abc import ABC, abstractmethod

class Exporter(ABC):
    def export(self, rows: list[dict]) -> str:
        if not rows:
            raise ValueError("nothing to export")
        return self.render(rows) + "\n"

    @abstractmethod
    def render(self, rows: list[dict]) -> str: ...

class CsvExporter(Exporter):
    def render(self, rows: list[dict]) -> str:
        header = ",".join(rows[0])
        lines = [",".join(str(v) for v in row.values()) for row in rows]
        return "\n".join([header, *lines])

print(CsvExporter().export([{"id": 1, "city": "Oslo"}]), end="")
```

```text
id,city
1,Oslo
```

### Proving a match at the definition

With a Protocol, the error appears where the object is *used*, which may be far from the class. One line next to the class moves the check there:

```python
class S3Storage:
    def put(self, key: str, data: bytes) -> None: ...
    def get(self, key: str) -> bytes: ...

# The type checker fails here if S3Storage drifts from the Protocol.
_check: type[Storage] = S3Storage
```

You may also inherit from the Protocol explicitly (`class S3Storage(Storage)`). The checker then verifies the class at its definition, and readers see the intent. It is optional.

## Pitfalls and interview traps

> [!TRAP]
> **"`isinstance` with a `runtime_checkable` Protocol proves the object is valid."** It only checks that the names exist. Parameters, types and return values are ignored. For untrusted data such as a JSON body, use Pydantic.

> [!TRAP]
> **"A Protocol stops a wrong class at run time."** It doesn't. Without a type checker in CI, nothing is enforced. An ABC does fail at run time, but only on creation and only for missing names.

> [!TRAP]
> **A string is a valid `Iterable[str]` and `Sequence[str]`.** If a function takes `tags: Iterable[str]` and someone passes `"admin"`, it iterates over `a`, `d`, `m`, `i`, `n`. The type checker accepts it. Take a `list[str]` or `set[str]`, or reject `str` explicitly.

> [!TRAP]
> **A `try` block that is too big.** In EAFP code, keep only the risky line inside `try`. If you wrap ten lines in `except KeyError`, a bug inside a helper function looks like "key not found".

> [!WARNING]
> `abstractmethod` without `ABC` does nothing. If the class doesn't inherit from `ABC` (or use the `ABCMeta` metaclass), Python happily creates the incomplete object. Inheriting from a Protocol is fine, because `Protocol` already uses that metaclass.

## Interview questions

### Q1. What is duck typing?

Python decides what an object can do by looking for the method at the moment of the call, not by checking its declared type. If I write a function that iterates over its argument, it works with a list, a file, a generator or my own class, as long as the object supports iteration.

The benefit is loose coupling: I can pass a fake in a test or a wrapper in production without a shared parent class. The cost is that errors appear late, at the line that uses the object, and the expected shape isn't written anywhere. That is why larger codebases add type hints and Protocols. They keep the flexibility and make the contract visible.

### Q2. What is the difference between EAFP and LBYL?

LBYL checks a condition and then acts: `if key in d: use d[key]`. EAFP acts and catches the exception: `try: d[key] except KeyError`.

I prefer EAFP when the check and the action could be separated by a change, such as files, database rows or network resources. Checking that a username is free and then inserting it is a race. Inserting it and handling the unique constraint error is correct.

I use a check when failure is common and cheap to test, because raising an exception costs more than an `if`. For simple defaults, neither is needed: `d.get(key, default)` is clearer than both.

### Q3. What is an abstract base class, and when does Python enforce it?

It is a class that inherits from `abc.ABC` and has methods marked `@abstractmethod`. It says "subclasses must provide these". Python enforces it when you instantiate: creating an object of a subclass with missing abstract methods raises `TypeError`.

Defining the incomplete subclass is allowed, because it may itself be an intermediate abstract class. And Python compares names only, so a method with a wrong signature still passes. I use an ABC when the base class also holds shared behaviour, or when I want a clear failure at start-up for plugin authors who may not run a type checker.

### Q4. What is a Protocol, and how is it different from an ABC?

A Protocol describes the methods and attributes an object must have. Any class with a matching shape satisfies it, without inheriting. This is structural typing. An ABC is nominal: the class must inherit from it or be registered.

They are also enforced in different places. A type checker enforces the Protocol before the program runs. The interpreter enforces the ABC when an object is created.

In practice, I use a Protocol for what my code *needs* from outside, because it also fits third-party classes I can't edit. I use an ABC for a family of classes that I own and that share code.

### Q5. What does this print?

```python
from typing import Protocol, runtime_checkable

@runtime_checkable
class Repo(Protocol):
    def get(self, id: int) -> dict: ...

class Broken:
    get = "not even a method"

class Good:
    def get(self, id: int) -> dict:
        return {"id": id}

print(isinstance(Broken(), Repo), isinstance(Good(), Repo))  # -> True True
```

Both are `True`. The run-time check only asks whether an attribute called `get` exists. It doesn't check that it is callable with an `int`, or even that it is callable. The one special case is `None`: setting `get = None` makes the check fail, which is the conventional way to say "not supported".

So I never use this check to validate input. A type checker would reject `Broken` immediately.

### Q6. What is wrong with this code?

```python
def add_tags(existing: set[str], new) -> set[str]:
    try:
        return existing | {t.strip().lower() for t in new}
    except TypeError:
        return existing

print(sorted(add_tags({"a"}, "Sale")))  # -> ['a', 'e', 'l', 's']
print(sorted(add_tags({"a"}, None)))    # -> ['a']
```

Two problems. First, a string is iterable, so `"Sale"` becomes four one-letter tags. Second, the broad `except TypeError` hides mistakes: passing `None` silently does nothing, and so would a bug inside the comprehension.

I would annotate `new: Iterable[str]`, reject a plain string at the top with `if isinstance(new, str): raise TypeError(...)`, and remove the `try`. Duck typing means accepting anything that *behaves* correctly. It doesn't mean swallowing errors when something behaves badly.

### Q7. How does `isinstance(x, Iterable)` work if the class never inherited from `Iterable`?

`Iterable` is an ABC that defines a class method named `__subclasshook__`. When you call `isinstance`, the ABC machinery asks this hook, and the hook answers "yes" if the class defines `__iter__`.

There are two gaps. A class that only has `__getitem__` works in a `for` loop through an old fallback, but `isinstance(x, Iterable)` says `False`. The reliable test is to call `iter(x)`. And for `Hashable`, a tuple that contains a list says `True`, although `hash()` on it fails, because the check looks at the type and not at the contents.

`Sequence` and `Mapping` have no such hook, so for them you must inherit or register.

### Q8. What is `register()` on an ABC?

It declares an existing class a "virtual subclass": `Storage.register(LegacyStorage)`. After that, `isinstance(obj, Storage)` is true, although the class did not inherit.

It is only a promise. Python doesn't check that the methods exist, the class gets none of the shared methods from the ABC, and it doesn't appear in the class's MRO. Static type checkers don't follow it either.

It was useful before Protocols, to fit third-party classes into an ABC. Today I would use a Protocol, or write a small adapter class that really implements the interface. The standard library still uses `register` to mark `list` as a `MutableSequence`, for example.

### Q9. Can a Protocol have attributes and default methods?

Yes to both, with rules worth knowing.

An attribute such as `name: str` means readable *and writable*. A class with a read-only property doesn't match. If the function only reads it, declare a `@property` in the Protocol, and then both plain attributes and properties match.

A Protocol method can have a body, but only classes that inherit from the Protocol explicitly receive it. A class that matches by shape gets nothing. So if I find myself adding real code to a Protocol, that is a sign that I want an ABC or a plain helper function that takes the Protocol as a parameter.

### Q10. How do Python Protocols compare to Swift protocols?

The purpose is the same: depend on a capability, not on a concrete class. Three differences matter.

First, conformance. Swift needs a declaration, possibly in an extension. Python needs nothing but a matching shape. Second, enforcement. The Swift compiler always checks. In Python, only a separate type checker does, so it must run in CI. Third, default implementations. A Swift protocol extension gives methods to every conforming type. A Python Protocol gives its method bodies only to classes that inherit from it.

Accidental matches are therefore possible in Python. If two methods share a name and signature but mean different things, the checker can't tell.

### Q11. Where should a Protocol live: next to the implementation or next to the code that uses it?

Next to the code that uses it. The consumer knows which two methods it needs. If the checkout service needs `charge` and `refund`, it defines a `PaymentGateway` Protocol with those two, and the adapter for the provider lives elsewhere and simply matches.

This gives the right dependency direction: business code doesn't import infrastructure code. It also keeps Protocols small. When the Protocol sits beside a big client class, people tend to copy all thirty methods into it, and every fake must then implement thirty methods.

The exception is a widely shared contract, such as a plugin interface. That belongs in a small package of its own, with a version.

### Q12. Would you put an interface in front of every class?

No. In Python an interface isn't needed for testing or substitution, because any object with the right methods already works. One Protocol per class with one implementation adds a file, a jump when reading, and no safety.

I add one in three cases: there are two or more real implementations, the dependency crosses a boundary I want to fake in tests (network, clock, storage), or a layer must not import another layer.

Adding it later is cheap, which is a real difference from nominal languages. The existing classes don't change, because they already match the shape. So I wait until the need is visible.

> [!SENIOR]
> A senior answer names the cost of abstraction and the moment it pays off. "We can introduce the Protocol the day we get a second provider, without touching the first one" shows that you understand structural typing, not only its syntax.

### Q13. Your team has a large codebase with ABCs everywhere. A developer proposes replacing them all with Protocols. What do you say?

I would not do a mass rewrite. An ABC that holds shared code or that external plugin authors subclass is doing its job. Replacing it removes a run-time check and gains little.

I would look for ABCs that cause pain: classes that inherit only to satisfy an interface, test fakes that must implement unused methods, wrappers around third-party classes that exist only for `isinstance`, or a domain package that imports infrastructure to get its base class.

For those I would define a Protocol at the consumer, change the annotations, and drop the inheritance one module at a time. Two conditions first: the type checker runs in CI and is strict enough on those modules, and nobody relies on `isinstance` with the ABC. Otherwise we would trade a weak check for none.

### Q14. A plugin system loads classes written by other teams. How do you make failures early and clear?

I would use both tools, because the authors may not run a type checker. The contract is an ABC in a small versioned package, so a missing method fails with a clear `TypeError`. The host creates every plugin at start-up, not on first use, and refuses to start or disables that plugin with a logged reason.

Names alone aren't enough, so I would also ship a reusable contract test suite that plugin authors run in their own CI. It calls each method with realistic data and checks the results.

Finally, I would version the contract. New methods get a default implementation in the ABC first, so existing plugins keep working. They become abstract only in the next major version.

> [!SENIOR]
> Type systems check shapes. Only tests check behaviour. For anything that several teams implement, a shared contract test suite is worth more than a perfect interface.

## Problem solving

### Problem 1: One address or many

This function should accept one email address or several. It works for a list and for a single string, but a caller with a tuple gets an error. Fix it, and say which signature you would prefer.

```python
def clean(emails):
    if type(emails) == list:
        targets = emails
    else:
        targets = [emails]
    return [email.strip().lower() for email in targets]

print(clean(["Ana@example.com"]), clean("Bo@example.com"))
try:
    clean(("Ana@example.com", "Bo@example.com"))
except AttributeError as error:
    print(error)
```

```text
['ana@example.com'] ['bo@example.com']
'tuple' object has no attribute 'strip'
```

#### Solution

The check asks "is it exactly a list?". So tuples, sets, generators and even subclasses of `list` go down the wrong path. Turn the question around: a string is the only special case, and everything else just has to be iterable.

```python
from collections.abc import Iterable

def clean(emails: str | Iterable[str]) -> list[str]:
    targets = [emails] if isinstance(emails, str) else emails
    return [email.strip().lower() for email in targets]

print(clean("Bo@example.com"))               # -> ['bo@example.com']
print(clean(("Ana@example.com",)))           # -> ['ana@example.com']
print(clean(f"u{n}@Example.com" for n in range(2)))
# -> ['u0@example.com', 'u1@example.com']
```

Points to say out loud:

- `isinstance` accepts subclasses, and `type(x) == list` doesn't. Compare exact types only when a subclass must be refused.
- `clean(None)` raises `TypeError`. That is right: a missing value should be loud.
- For a new API I would accept only `Iterable[str]` and let callers write `[email]`. "One or many" is convenient, but every function that receives the value must repeat the check.

### Problem 2: Swap a provider without touching the service

A service calls a vendor SDK directly, `client.send_message(phone_number=..., text=...)`. The company wants a second SMS vendor whose SDK has `deliver(to, body)`. The first should be tried, then the second. Design it so that the service doesn't know about vendors.

#### Solution

Define what the service needs, adapt each vendor to it, and combine the adapters. The combination has the same shape, so the service can't tell the difference.

```python
from typing import Protocol

class SmsSender(Protocol):
    def send(self, to: str, text: str) -> None: ...

class SmsError(Exception): ...

class FallbackSender:
    def __init__(self, *senders: SmsSender) -> None:
        self._senders = senders

    def send(self, to: str, text: str) -> None:
        errors: list[Exception] = []
        for sender in self._senders:
            try:
                return sender.send(to, text)
            except SmsError as error:
                errors.append(error)
        raise ExceptionGroup("all SMS providers failed", errors)
```

Each adapter translates one vendor's names and errors. Here the first vendor is down:

```python
class VendorA:
    def __init__(self, client) -> None:
        self._client = client

    def send(self, to: str, text: str) -> None:
        try:
            self._client.send_message(phone_number=to, text=text)
        except ConnectionError as error:
            raise SmsError("vendor A failed") from error

class DownClient:
    def send_message(self, *, phone_number, text):
        raise ConnectionError("timed out")

class PrintSender:
    def send(self, to: str, text: str) -> None:
        print(f"sent to {to}: {text}")

sender = FallbackSender(VendorA(DownClient()), PrintSender())
sender.send("+10000000000", "Your code is on its way")
```

```text
sent to +10000000000: Your code is on its way
```

Points to say out loud: only `SmsError` triggers the fallback, so a programming bug still surfaces. A timeout may mean the first message *was* sent, so the user can receive two. That is acceptable for a notification and not for a payment.

## Recap

- Duck typing: Python looks up the method when it is called, and doesn't check the type first.
- EAFP avoids the gap between a check and an action. Keep the `try` block to the one risky line.
- An ABC is a parent class. Python checks missing method names when an object is created.
- A Protocol is a shape. A type checker verifies it, and nothing is enforced at run time.
- `runtime_checkable` only checks that names exist. It is not validation.
- Use a Protocol for what your code needs from outside, and an ABC when subclasses share code.
- Define small Protocols next to the code that uses them.
- `collections.abc` gives many methods for free: write five, get a full mapping.
- A string is an `Iterable[str]`. Guard against it when you accept collections.
