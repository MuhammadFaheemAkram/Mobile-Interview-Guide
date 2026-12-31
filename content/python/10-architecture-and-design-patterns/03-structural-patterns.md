---
title: Structural Patterns
summary: "Seven ways to put objects together: adapter, decorator, facade, proxy, composite, bridge and flyweight, each with the short Python form, a backend example and the moment to leave it out."
level: advanced
tags: [python, design-patterns, adapter, decorator, facade, proxy, composition]
checked: 2026-12-23
---

## Overview

A **design pattern** is a known answer to a problem that keeps coming back, with a name that a team can share. **Structural** patterns are about how objects are connected: which object holds which, and what the outside sees.

Most of them are one idea with different goals. You put an object **inside** another object, and the outer one passes calls on. This is called **wrapping**. What changes is the reason for the wrapper.

| Pattern | The problem it solves | Interface seen from outside |
| --- | --- | --- |
| Adapter | A class has the wrong methods | Changed |
| Decorator | Add behaviour without editing a class | Same |
| Proxy | Control access to an object | Same |
| Facade | Many parts are hard to use together | New and simpler |
| Composite | Treat one thing and a group the same | Same |
| Bridge | Two things vary independently | Split in two |
| Flyweight | Many equal objects waste memory | Same |

Interviewers rarely ask you to draw the class diagrams. They ask "how would you swap the payment provider?" or "is a decorator the same as `@decorator`?". They want the problem, the simplest Python solution, and the cost.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** you use these every day. A Flutter widget tree is a composite, and `Padding(child: ...)` is a decorator. In SwiftUI, `.padding()` returns a new view that wraps the old one. A Retrofit interface is a proxy for a remote API. The ideas are the same, but Python needs less code, because a class doesn't have to declare which interface it follows.

## The patterns, one by one

### Adapter: make a foreign class fit

**The problem.** Your code wants `charge(amount, token)`. The vendor's SDK offers `create_payment(cents=..., source=...)` and raises its own errors. If you call the SDK directly, vendor names spread through the whole codebase.

**The Python way.** Write down what your code needs as a Protocol. Then write one small class that translates.

```python
from dataclasses import dataclass
from decimal import Decimal
from typing import Protocol

@dataclass(frozen=True)
class Receipt:
    id: str
    amount: Decimal

class PaymentError(Exception): ...
class CardDeclined(PaymentError): ...

class PaymentGateway(Protocol):      # what our code needs
    def charge(self, amount: Decimal, token: str) -> Receipt: ...

class VendorError(Exception): ...

class VendorClient:                  # stands in for an SDK we can't edit
    def create_payment(self, *, cents: int, source: str) -> dict:
        if source == "tok_bad":
            raise VendorError("card_declined")
        return {"payment_id": "p_1", "cents": cents}
```

The adapter converts three things: names, data and **errors**. People often forget the third.

```python
class VendorAdapter:
    def __init__(self, client: VendorClient) -> None:
        self._client = client

    def charge(self, amount: Decimal, token: str) -> Receipt:
        try:
            raw = self._client.create_payment(
                cents=int(amount * 100), source=token
            )
        except VendorError as error:
            if str(error) == "card_declined":
                raise CardDeclined("card declined") from error
            raise PaymentError("payment failed") from error
        return Receipt(raw["payment_id"], Decimal(raw["cents"]) / 100)

gateway = VendorAdapter(VendorClient())
print(gateway.charge(Decimal("12.50"), "tok_ok").amount)  # -> 12.5
```

This example assumes a currency with two decimal places. A real adapter also takes the currency, because the yen has none.

**Textbook form.** An `Adapter` class inherits from a `Target` interface and holds an `Adaptee`. Python drops the inheritance: a matching shape is enough. If only one function is needed, the adapter can be a plain function.

**When not to use it.** Don't wrap a library that *is* your foundation. An adapter around all of SQLAlchemy or FastAPI is a large, worse copy. Wrap vendors you may replace, and calls you must fake in tests.

### Decorator: add behaviour, keep the interface

**The problem.** You want to compress files before storing them, only in some environments. Editing the storage class mixes two jobs. A subclass per combination (`GzipS3`, `ChecksumS3`, `GzipChecksumS3`) grows fast.

**The Python way.** A wrapper has the *same* methods as the object inside, and does a little work before or after the call.

```python
import gzip
from typing import Protocol

class Storage(Protocol):
    def put(self, key: str, data: bytes) -> None: ...
    def get(self, key: str) -> bytes: ...

class MemoryStorage:
    def __init__(self) -> None:
        self.items: dict[str, bytes] = {}
    def put(self, key: str, data: bytes) -> None:
        self.items[key] = data
    def get(self, key: str) -> bytes:
        return self.items[key]

class GzipStorage:
    def __init__(self, inner: Storage) -> None:
        self._inner = inner
    def put(self, key: str, data: bytes) -> None:
        self._inner.put(key, gzip.compress(data))
    def get(self, key: str) -> bytes:
        return gzip.decompress(self._inner.get(key))

base = MemoryStorage()
storage: Storage = GzipStorage(base)
storage.put("log", b"ok " * 1000)
print(len(storage.get("log")), len(base.items["log"]) < 100)  # -> 3000 True
```

The caller sees a `Storage`. Because the wrapper is also a `Storage`, you can wrap it again: `GzipStorage(EncryptedStorage(S3Storage()))`. The order matters. This one compresses first and then encrypts, which is right, because encrypted bytes don't compress.

**Is this the same as `@decorator`?** They share an idea and a name, but not a target:

| | Decorator pattern | `@decorator` syntax |
| --- | --- | --- |
| Wraps | an object | a function or class |
| Applied | when the program builds the object | when the function is defined |
| Can vary per instance | yes | no, all callers get it |

ASGI middleware is the pattern in its pure form. Each middleware is an app that holds another app, and Starlette builds the stack by wrapping in a loop.

**When not to use it.** With wide interfaces. If `Storage` has 20 methods, every wrapper must pass on 20. Make the interface smaller first. For one behaviour that is always on, a line in the class is simpler.

### Proxy: control access to an object

**The problem.** An object is expensive to create, slow to call or must not be used by everyone. You want a stand-in that decides *if and when* the real one is used.

**The Python way.** Python calls `__getattr__` only when normal lookup fails. One method can therefore forward everything. This proxy creates a heavy object on first use:

```python
class Lazy:
    def __init__(self, factory):
        self._factory = factory
        self._target = None

    def __getattr__(self, name):
        if self._target is None:
            self._target = self._factory()
        return getattr(self._target, name)

class PdfEngine:
    def __init__(self):
        print("loading fonts...")
    def render(self, text: str) -> str:
        return f"<pdf {text}>"

engine = Lazy(PdfEngine)
print("app started")
print(engine.render("invoice 7"))
print(engine.render("invoice 8"))
```

```text
app started
loading fonts...
<pdf invoice 7>
<pdf invoice 8>
```

Common kinds are the **lazy** proxy above, the **caching** proxy (answers from memory), the **protection** proxy (checks permission first) and the **remote** proxy (looks local, calls the network).

SQLAlchemy uses the idea too: `AsyncSession` is documented as a proxy for a normal `Session`, which it keeps in `sync_session`.

**Proxy or decorator?** The code can look identical. The intent differs. A decorator adds to every call and the caller chooses the layers. A proxy may decide *not* to call the real object, and often creates it itself.

**When not to use it.** When it hides cost. A remote proxy that looks like a local attribute invites someone to call it in a loop. For simple lazy creation, `functools.cached_property` or a cached factory function is clearer.

### Facade: one simple door to several parts

**The problem.** To tell a customer that an order shipped, the caller must load preferences, choose a template, render it and pick a channel. Five endpoints repeat these steps, each slightly differently.

**The Python way.** Often a **function** is enough. The module is the facade, and its public functions are the door.

```python
_prefs = {7: "sms"}                       # details behind the door
_templates = {"shipped": "Order {id} is on its way"}

def _send_sms(user_id: int, text: str) -> str:
    return f"sms to {user_id}: {text}"

def _send_email(user_id: int, text: str) -> str:
    return f"email to {user_id}: {text}"

def notify_order_shipped(user_id: int, order_id: int) -> str:
    text = _templates["shipped"].format(id=order_id)
    send = _send_sms if _prefs.get(user_id) == "sms" else _send_email
    return send(user_id, text)

print(notify_order_shipped(7, 1001))  # -> sms to 7: Order 1001 is on its way
```

**Textbook form.** A `Facade` class holds the subsystem objects. Use a class when the parts must be passed in for tests. A package's `__init__.py` that exports three names out of thirty is also a facade.

**When not to use it.** When it becomes the only door. A `NotificationManager` with 40 methods is a **god object**. Keep one facade per use case or module, and let advanced callers reach the parts.

### Composite: one thing and a group look the same

**The problem.** Some users get an email. Some get email plus push. An incident alert goes to a group that contains another group. You don't want `if isinstance(channel, list)` in the caller.

**The Python way.** The group has the same method as a single item. It loops over its children, and a child may be another group.

```python
from typing import Protocol

class Notifier(Protocol):
    def send(self, text: str) -> int: ...     # how many were sent

class Channel:
    def __init__(self, name: str) -> None:
        self.name = name
    def send(self, text: str) -> int:
        print(f"{self.name}: {text}")
        return 1

class Group:
    def __init__(self, *children: Notifier) -> None:
        self._children = children
    def send(self, text: str) -> int:
        return sum(child.send(text) for child in self._children)

on_call = Group(Channel("sms"), Channel("push"))
everyone = Group(on_call, Channel("email"))
print(everyone.send("DB down"))
```

```text
sms: DB down
push: DB down
email: DB down
3
```

SQLAlchemy conditions work like this. `and_()` and `or_()` take conditions and return a condition, so you can nest them to any depth.

**When not to use it.** When there are only two levels and always will be. A `list` and a `for` loop are easier to read. Also decide what one failing child means before you write the group.

### Bridge: two things that vary separately

**The problem.** You have message kinds (receipt, alert) and channels (email, SMS). With inheritance you write `EmailReceipt`, `SmsReceipt`, `EmailAlert`, `SmsAlert`. Three kinds and four channels make twelve classes.

**The Python way.** Split the two dimensions and connect them by composition. Now it is three plus four.

```mermaid
flowchart LR
  A["Message kinds"] -->|uses| B["Channel protocol"]
  C["Receipt"] --> A
  D["Alert"] --> A
  E["Email"] --> B
  F["SMS"] --> B
```

```python
class Sms:
    limit = 20
    def deliver(self, text: str) -> str:
        return "SMS " + text[: self.limit]

class Email:
    def deliver(self, text: str) -> str:
        return "MAIL " + text

class Alert:
    def __init__(self, channel) -> None:   # the bridge
        self._channel = channel
    def send(self, service: str) -> str:
        return self._channel.deliver(f"[ALERT] {service} is down")

print(Alert(Sms()).send("billing"))    # -> SMS [ALERT] billing is d
print(Alert(Email()).send("billing"))  # -> MAIL [ALERT] billing is down
```

The standard `logging` module is a good example to name: handlers decide *where* a record goes, formatters decide *how* it looks, and you combine them freely.

**When not to use it.** When only one side really varies. Then it is just an ordinary dependency, and the word "bridge" adds nothing.

### Flyweight: share equal objects

**The problem.** You load a million rows, and each row creates its own `Currency("EUR", 2)` object. They are all equal, and they fill the memory.

**The Python way.** Keep one shared, **immutable** object per value, and hand it out from a cached factory.

```python
from dataclasses import dataclass
from functools import lru_cache

@dataclass(frozen=True, slots=True)
class Currency:
    code: str
    decimals: int

@lru_cache(maxsize=None)
def currency(code: str) -> Currency:
    return Currency(code, 0 if code == "JPY" else 2)

prices = [(n, currency("EUR")) for n in range(100_000)]
print(currency("EUR") is currency("EUR"))   # -> True
print(len({id(c) for _, c in prices}))      # -> 1
```

Python does this for you in places: small integers and many short strings are shared, `sys.intern()` shares a string on request, and every `Enum` member exists once.

**When not to use it.** When the objects can change, because every holder would see the change. And not before you have measured memory. An unlimited cache keyed by user input is a leak.

## Code examples

### Combining three patterns in a FastAPI service

Real services stack these patterns. Here an adapter hides the vendor, a decorator records each payment, and one function builds the stack. It continues the payment example from above.

```python
class AuditedGateway:                      # decorator
    def __init__(self, inner: PaymentGateway, log: list[str]) -> None:
        self._inner = inner
        self._log = log

    def charge(self, amount: Decimal, token: str) -> Receipt:
        try:
            receipt = self._inner.charge(amount, token)
        except PaymentError as error:
            self._log.append(f"failed {type(error).__name__}")
            raise
        self._log.append(f"ok {receipt.id}")
        return receipt

audit: list[str] = []

def get_gateway() -> PaymentGateway:       # the only place that knows all
    return AuditedGateway(VendorAdapter(VendorClient()), audit)
```

The endpoint depends on the Protocol only. It knows neither the vendor nor the audit log.

```python
from typing import Annotated
from fastapi import Depends, FastAPI, HTTPException
from fastapi.testclient import TestClient

app = FastAPI()
Gateway = Annotated[PaymentGateway, Depends(get_gateway)]

@app.post("/payments")
def pay(amount: Decimal, token: str, gateway: Gateway) -> dict[str, str]:
    try:
        return {"id": gateway.charge(amount, token).id}
    except CardDeclined:
        raise HTTPException(402, "card declined")

client = TestClient(app)
for token in ("tok_ok", "tok_bad"):
    r = client.post("/payments", params={"amount": "5", "token": token})
    print(r.status_code, r.json())
print(audit)
```

```text
200 {'id': 'p_1'}
402 {'detail': 'card declined'}
['ok p_1', 'failed CardDeclined']
```

The function that builds the stack is called the **composition root**. To add a second vendor or a timing wrapper, you change that function and nothing else. In tests, `app.dependency_overrides[get_gateway]` swaps the whole stack for a fake.

## Pitfalls and interview traps

> [!TRAP]
> **An adapter that lets vendor errors or vendor models escape.** If a route catches `VendorError` or reads `raw["payment_id"]`, the vendor is not isolated. The day you change it, you still edit every caller.

> [!TRAP]
> **A `__getattr__` proxy does not forward dunder methods.** `len(proxy)`, `with proxy:` and `proxy[0]` look at the *type*, not at the instance, so `__getattr__` is never asked. Write those methods on the proxy class yourself.

> [!TRAP]
> **Calls inside the object skip the wrapper.** When the inner object calls `self.get()`, `self` is the inner object. Logging, caching or permission checks in the wrapper don't run for that call.

> [!TRAP]
> **Stacking retries.** A retry wrapper around an SDK that already retries multiplies the calls: 3 times 3 is 9. Know what each layer does before you add another.

## Interview questions

### Q1. What are structural patterns, and which ones do you really use?

They describe how to combine objects so that parts can change without breaking the rest. The classic seven are adapter, decorator, facade, proxy, composite, bridge and flyweight.

In backend Python, I use three all the time. An adapter around each third-party service, so vendor names stay in one file. Decorator-style wrappers for caching, metrics and auditing, and middleware is the same idea. Facades, usually a service function or a small package API.

Composite appears when data is a tree, such as filters or permission rules. Bridge is mostly ordinary composition. Flyweight is rare in application code, because interned strings and enums already do it. I start from the problem and mention the name afterwards.

### Q2. Adapter, decorator, proxy and facade all wrap something. What is the difference?

The intent, and what happens to the interface.

An adapter **changes** the interface, because the existing one doesn't fit. A decorator **keeps** the interface and adds behaviour, and you can stack several. A proxy also **keeps** the interface, but controls access: it may create the object later, answer from a cache or refuse the call. A facade gives a **new, simpler** interface over several objects.

A quick test: if I remove the wrapper and the caller breaks, it was an adapter or a facade. If the caller still works but loses a feature, it was a decorator or a proxy.

The line between decorator and proxy is thin, and a caching wrapper can be called either. I would not argue about the label in a code review.

### Q3. Is Python's `@decorator` the decorator pattern?

It is related, but it isn't the same thing. `@timed` above a function means `func = timed(func)`. It happens once, when the module is loaded, and all callers get the wrapped version.

The pattern works with objects at run time. I build `GzipStorage(S3Storage())` in production and use plain `MemoryStorage()` in tests. Two instances of one class can have different layers, and the layers can come from configuration.

I use `@` for behaviour that belongs to the function everywhere, such as registering a route or a task. I use an object wrapper when the choice depends on the environment or when I need the undecorated object too, which makes testing easier.

### Q4. How do you isolate a third-party SDK?

I define a small Protocol next to the code that uses it, with only the methods we need and our own types. Then one adapter class implements it and is the only module that imports the SDK.

The adapter translates arguments, results and errors. It also sets what the SDK leaves open: timeouts, API version, idempotency keys. The rest of the code sees `CardDeclined`, never the vendor's exception.

For tests I use a simple fake with the same methods. The adapter itself gets a few tests against the vendor's sandbox or recorded responses, because a fake can't tell me that the vendor changed something.

The trade-off is that we use only the common features. If the product depends on something special in one vendor, I add it to the Protocol openly.

### Q5. What does this print, and why?

```python
class Repo:
    def get(self, id: int) -> str:
        return f"row {id}"
    def get_many(self, ids: list[int]) -> list[str]:
        return [self.get(i) for i in ids]

class LoggingRepo:
    def __init__(self, inner: Repo) -> None:
        self._inner = inner
        self.calls = 0
    def get(self, id: int) -> str:
        self.calls += 1
        return self._inner.get(id)
    def __getattr__(self, name: str):
        return getattr(self._inner, name)

repo = LoggingRepo(Repo())
repo.get(1)
repo.get_many([2, 3])
print(repo.calls)  # -> 1
```

It prints 1, not 3. `get_many` isn't defined on the wrapper, so `__getattr__` returns the *inner* object's bound method. Inside it, `self` is the plain `Repo`, and its `self.get()` calls never pass through the wrapper.

This is a general limit of wrapping compared with inheritance. With a subclass that overrides `get`, `self.get()` would reach the override and the count would be 3. In real code this bug looks like "the cache works for one endpoint and not for the other". The fix is to wrap `get_many` explicitly.

### Q6. What is wrong with this proxy?

```python
class Proxy:
    def __init__(self, target):
        self._target = target
    def __getattr__(self, name):
        return getattr(self._target, name)

p = Proxy([1, 2, 3])
print(p.count(2))  # -> 1
try:
    len(p)
except TypeError as error:
    print(error)   # -> object of type 'Proxy' has no len()
```

`p.count(2)` works, because `count` isn't found on the proxy and `__getattr__` forwards it. `len(p)` fails, because Python looks for `__len__` on the class, without using `__getattr__`. The same is true for `with`, `for`, `[]` and `==`.

There are two more problems. Setting `p.name = 1` writes to the proxy and not to the target, unless you also define `__setattr__`. And type checkers see nothing useful.

For a known interface I write the methods explicitly. I keep `__getattr__` forwarding for debugging tools or for very wide objects.

### Q7. Why does everybody prefer wrapping to subclassing for adding behaviour?

Because combinations multiply with inheritance. Storage with optional compression, encryption and metrics has eight combinations. As wrappers it is three small classes that I combine when the program starts.

Wrapping also works with objects I don't create, such as a client from a library. And each wrapper depends only on the public interface, while a subclass depends on internal details of its parent, which can change in the next release.

Inheritance has two advantages. Internal `self.method()` calls reach my override, and `isinstance` keeps working. If I need to change a step *inside* an algorithm, subclassing a class designed for it is right. For adding something around a call, I wrap.

### Q8. Where do you see the composite pattern in backend work?

Wherever a rule or structure contains smaller ones of the same kind. SQLAlchemy conditions are the example I use daily: `and_(a, or_(b, c))` is itself a condition. Others are permission rules, nested categories, pricing rules and groups of notification channels.

The gain is that the caller handles one object and doesn't know if it is a leaf or a tree. Recursion does the rest.

There are three risks. A tree built from user input needs a depth and size limit, or one request can exhaust the CPU. A tree stored in a table can cause a query per level, so I load it with one recursive query. And I must define what a failure in one child means: stop, continue or collect the errors.

### Q9. When would you use a flyweight in Python?

When I hold a very large number of equal, immutable objects in memory at once, and a measurement shows they matter. A typical case is a batch job that parses millions of rows in which a country, currency or status repeats.

The simplest version is `sys.intern()` for repeated strings, or a cached factory function for small frozen dataclasses. For status values an `Enum` is already a flyweight.

Conditions: the objects must be immutable, and the number of different values must be small. A cache with no limit that is keyed by email addresses only moves the memory problem.

Often there is a better answer. A generator avoids holding all rows, and a columnar library such as pandas stores a category as small integers.

### Q10. A teammate added a repository class, an adapter around it, and a facade over both, with one method each. What do you say in review?

I would ask what each layer protects us from. If all three have the same methods and only pass the call on, two of them are cost: more files, longer stack traces and more places to change when we add a field.

A useful layer changes something. An adapter translates between two shapes. A facade hides several collaborators. A decorator adds behaviour. If I can't finish the sentence "this exists because...", it should go.

I would suggest calling the repository directly from the service. If a second storage appears, Python lets us introduce a Protocol later without changing the existing class.

I would phrase it as a question first. There may be a plan I don't know, but "we might need it" is not enough.

> [!SENIOR]
> A strong answer names a test for a layer: it must change the interface, hide complexity or add behaviour. A layer that does none of these is called a pass-through, and removing it is an improvement you can defend.

### Q11. You must replace the payment provider with no downtime. Which patterns help, and what is the plan?

First an adapter around the current vendor, with no change in behaviour. That is one safe pull request, and afterwards no other code imports the SDK. Then a second adapter for the new vendor, tested in its sandbox.

Next comes a small router object with the same interface. It chooses a vendor per payment by a feature flag or a percentage. To the service it looks like one gateway. I start with internal users, then 1%, 10%, 50%, and compare success rate and latency per vendor.

The hard part is state, not code. Refunds must go to the vendor that took the payment, so each row stores a provider name and the vendor's id. Saved cards may need a migration between vendors. Webhooks from both must work during the change, and I never retry a payment at the second vendor after a timeout, because the first may have succeeded.

### Q12. Can wrappers hurt performance?

Rarely by themselves. One extra Python call costs well under a microsecond, and a database call takes about a millisecond. In a request handler, five wrappers are invisible. In a loop over ten million items they are not, and there I would move the loop inside the wrapper: one `get_many` in place of many `get` calls.

The real cost is hidden behaviour. A caching proxy can serve stale data. A lazy proxy moves a slow start to the first user's request, and with threads two requests may both create the object. Every buffering layer holds the full body in memory, which breaks streaming of large files.

So I measure, and I also ask what each layer does with large inputs, errors and concurrency.

> [!SENIOR]
> Mention observability. With several layers, a trace span or a metric per layer shows where the time goes. Without it, "the payment call is slow" can mean the vendor, the retry wrapper or the audit write.

## Problem solving

### Problem 1: Turn a JSON filter into a query condition

A mobile client sends a nested filter such as `{"and": [{"field": "city", "op": "eq", "value": "Oslo"}, {"or": [...]}]}`. Convert it to a SQLAlchemy condition. Only allow known fields and operators, and limit the depth.

#### Solution

The filter is a composite, so the solution is recursive. A leaf becomes a comparison, and a group becomes `and_` or `or_` of its children.

```python
import operator
from sqlalchemy import ColumnElement, and_, or_
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

class Base(DeclarativeBase): ...

class Shop(Base):
    __tablename__ = "shops"
    id: Mapped[int] = mapped_column(primary_key=True)
    city: Mapped[str]
    rating: Mapped[int]

FIELDS = {"city": Shop.city, "rating": Shop.rating}
OPS = {"eq": operator.eq, "gte": operator.ge, "lt": operator.lt}
GROUPS = {"and": and_, "or": or_}
```

`FIELDS` and `OPS` are allow-lists: anything not in them is refused. Now the recursion:

```python
def build(node: dict, depth: int = 0) -> ColumnElement[bool]:
    if depth > 5:
        raise ValueError("filter is too deep")
    for name, combine in GROUPS.items():
        if children := node.get(name):
            return combine(*(build(c, depth + 1) for c in children))
    try:
        return OPS[node["op"]](FIELDS[node["field"]], node["value"])
    except KeyError as error:
        raise ValueError(f"unknown or missing: {error}") from None

print(build({"and": [
    {"field": "city", "op": "eq", "value": "Oslo"},
    {"or": [{"field": "rating", "op": "gte", "value": 4},
            {"field": "rating", "op": "lt", "value": 1}]},
]}))
```

```text
shops.city = :city_1 AND (shops.rating >= :rating_1 OR shops.rating < :rating_2)
```

Points to say out loud: values become bound parameters, so there is no SQL injection. A client can't filter on `password_hash`, because it isn't in `FIELDS`. A real endpoint should also use Pydantic to check value types and refuse extra keys: here, an `or` next to an `and` in one node is silently ignored. And it should limit the number of conditions, not only the depth.

## Recap

- Structural patterns are about wrapping and combining objects. The intent is what separates them.
- Adapter changes an interface. It must translate errors as well as names and data.
- Decorator keeps the interface and adds behaviour. It wraps objects, while `@` wraps functions at definition.
- Proxy keeps the interface and controls access: lazy, caching, protection or remote.
- Facade is a simple door to several parts, and in Python it is often a function or a module.
- Composite gives a group the same method as one item. Limit depth when users build the tree.
- Bridge turns N times M classes into N plus M. Flyweight shares immutable objects.
- `self` calls inside a wrapped object skip the wrapper, and `__getattr__` doesn't forward dunder methods.
- Build the stack in one place, the composition root, and depend on small Protocols elsewhere.
- A layer that changes nothing, hides nothing and adds nothing should be removed.
