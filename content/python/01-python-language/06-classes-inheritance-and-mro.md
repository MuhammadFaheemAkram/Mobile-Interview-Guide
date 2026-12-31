---
title: Classes, Inheritance and the MRO
summary: "Where attributes live, what self really is, how super() follows the MRO, and when a mixin or composition is the better choice."
level: core
tags: [python, classes, inheritance, mro]
checked: 2026-12-23
---

## Overview

A Python class is an object, and so is each instance. Both can hold attributes. When you write `order.total`, Python looks on the instance first, then on its class, then on the parent classes. Almost everything in this topic follows from that one search.

Interviewers ask about classes to see whether you know:

- The difference between a class attribute (shared) and an instance attribute (one per object).
- What `self` is, and when to use `@classmethod`, `@staticmethod` and `@property`.
- How Python orders parent classes when there are several. This order is the **MRO**, the method resolution order.
- What `super()` really does. It is not "call my parent".
- When you would avoid inheritance completely.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** there is no `private` keyword and stored properties are not declared up front: assigning `self.name = ...` creates the attribute. Every method can be overridden, and a class may have several parent classes. Mixins look like Dart mixins, but they are ordinary classes. There is no separate mixin feature.

## How it works under the hood

### Creating an instance

`Order(7)` does two things. Python creates an empty object, then calls `__init__` on it to fill it in. `__init__` returns nothing. It is an initialiser, not the thing that creates the object. (The method that creates it is `__new__`, covered in The Data Model and Dunder Methods.)

```python
class Order:
    """One customer order. Amounts are in cents."""

    currency = "EUR"                       # class attribute: one, shared

    def __init__(self, order_id: int) -> None:
        self.order_id = order_id           # instance attributes: one per object
        self.amounts: list[int] = []

    def add(self, amount: int) -> None:
        self.amounts.append(amount)


order = Order(7)
order.add(250)
print(order.__dict__)               # -> {'order_id': 7, 'amounts': [250]}
print(order.currency)               # -> EUR
print("currency" in order.__dict__)  # -> False
```

The instance's own attributes live in a dict, `order.__dict__`. `currency` is not there. Python found it on the class.

### `self` is just the first argument

A method is a normal function stored on the class. When you access it through an instance, Python gives you a **bound method**: the function plus the instance. Calling it puts the instance in as the first argument.

```python
class Order:
    def __init__(self, order_id):
        self.order_id = order_id

    def label(self):
        return f"order {self.order_id}"


order = Order(7)
print(order.label())        # -> order 7
print(Order.label(order))   # -> order 7
```

The two calls are the same. That is why you must write `self` in the definition, and why forgetting it gives "takes 0 positional arguments but 1 was given".

### Reading and writing are different

This is the detail behind many bugs:

- **Reading** `obj.x` searches the instance, then the class and its parents. One exception: a property on the class wins over the instance.
- **Writing** `obj.x = 1` always writes to the **instance** (unless the class defines a property or another special descriptor for `x`).

```python
class Counter:
    total = 0


a, b = Counter(), Counter()
a.total += 1          # reads 0 from the class, writes 1 on the instance
print(a.total, b.total, Counter.total)  # -> 1 0 0

Counter.total = 10    # change the class attribute itself
print(a.total, b.total)                 # -> 1 10
```

`a` now has its own `total` that hides the class attribute. `b` still reads the shared one.

With a **mutable** class attribute, mutation goes through to the shared object:

```python
class Cart:
    items = []        # shared by every cart

    def add(self, item):
        self.items.append(item)


mine, yours = Cart(), Cart()
mine.add("book")
print(yours.items)  # -> ['book']
```

`self.items.append` only *reads* `self.items`, so it finds the class's list and changes it. Create the list in `__init__` instead.

### Three kinds of method

| Kind | First argument | Use it for |
| --- | --- | --- |
| Normal method | `self`, the instance | behaviour that needs the object |
| `@classmethod` | `cls`, the class | alternative constructors |
| `@staticmethod` | nothing | a helper that belongs with the class |

```python
class Money:
    def __init__(self, cents: int) -> None:
        self.cents = cents

    @classmethod
    def from_text(cls, text: str) -> "Money":
        euros, _, cents = text.partition(".")
        return cls(int(euros) * 100 + int(cents.ljust(2, "0")))

    @staticmethod
    def is_valid(text: str) -> bool:
        return text.replace(".", "", 1).isdigit()


class Refund(Money):
    pass


print(Money.from_text("12.5").cents)           # -> 1250
print(type(Refund.from_text("3.00")).__name__)  # -> Refund
print(Money.is_valid("abc"))                    # -> False
```

Because `from_text` calls `cls(...)` and not `Money(...)`, a subclass gets an instance of itself. That is the main reason to prefer `@classmethod` for constructors.

A static method is only a function in the class's namespace. If it doesn't need the class at all, a module-level function is usually simpler.

### Properties

A **property** looks like an attribute but runs a method. Start with a plain attribute. If you later need validation or a computed value, turn it into a property and no caller has to change.

```python
class Account:
    def __init__(self, limit: int) -> None:
        self.limit = limit          # goes through the setter below

    @property
    def limit(self) -> int:
        return self._limit

    @limit.setter
    def limit(self, value: int) -> None:
        if value < 0:
            raise ValueError("limit must not be negative")
        self._limit = value


account = Account(100)
account.limit = 250
print(account.limit)      # -> 250
try:
    account.limit = -1
except ValueError as error:
    print(error)          # -> limit must not be negative
```

This is why Python code has no `get_limit()` and `set_limit()`. Keep properties cheap. A reader of `user.orders` does not expect a network call.

### Privacy is a convention

| Name | Meaning |
| --- | --- |
| `name` | public |
| `_name` | internal: please don't use it from outside |
| `__name` | name mangling: stored as `_ClassName__name` |
| `__name__` | reserved for Python's own protocols |

Two leading underscores do **not** make an attribute private. Python rewrites the name so that a subclass does not overwrite it by accident.

```python
class Base:
    def __init__(self):
        self.__token = "base"


class Child(Base):
    def __init__(self):
        super().__init__()
        self.__token = "child"


print(Child().__dict__)
```

```text
{'_Base__token': 'base', '_Child__token': 'child'}
```

Most teams use a single underscore and keep `__name` for base classes that strangers will subclass.

### The MRO: one line through the family tree

With several parents, Python needs a clear order to search. It builds a flat list for each class when the class is created: the **MRO**.

```python
class Base: ...
class Left(Base): ...
class Right(Base): ...
class Child(Left, Right): ...


print([cls.__name__ for cls in Child.__mro__])
```

```text
['Child', 'Left', 'Right', 'Base', 'object']
```

```mermaid
flowchart LR
  C["Child"] --> L["Left"] --> R["Right"] --> B["Base"] --> O["object"]
```

The rules are easy to say, and the algorithm that applies them is called **C3 linearisation**:

1. A class comes before its parents.
2. Parents keep the order in which you wrote them.
3. Each class appears once, after **all** of its subclasses in the list.

Rule 3 is why `Base` comes after `Right`, and not directly after `Left`. If no order satisfies all the rules, creating the class fails with `TypeError`.

### `super()` means "next in the MRO"

`super()` does not mean "my parent". It means "the class after me in the MRO **of this instance**". In `Left`, the next class can be `Right`, although `Left` has never heard of it.

```python
class Base:
    def save(self):
        print("Base")


class Left(Base):
    def save(self):
        print("Left")
        super().save()


class Right(Base):
    def save(self):
        print("Right")
        super().save()


class Child(Left, Right):
    def save(self):
        print("Child")
        super().save()


Child().save()
```

```text
Child
Left
Right
Base
```

Every class ran once, including `Base`. This is **cooperative multiple inheritance**. It only works when each class calls `super()` and the signatures are compatible. If `Left` wrote `Base.save(self)` instead, `Right` would be skipped silently.

### Cooperative `__init__`

The usual pattern is that each class takes the keyword arguments it knows and passes the rest on.

```python
class Named:
    def __init__(self, *, name, **rest):
        super().__init__(**rest)
        self.name = name


class Priced:
    def __init__(self, *, price, **rest):
        super().__init__(**rest)
        self.price = price


class Product(Named, Priced):
    pass


print(Product(name="Mug", price=900).__dict__)  # -> {'price': 900, 'name': 'Mug'}
```

At the end of the chain, `object.__init__` receives nothing. An unknown argument reaches it and raises `TypeError`, which is what you want.

### `__init_subclass__`: a hook for the parent

A parent class can run code each time someone subclasses it. It is a simple way to register or check subclasses, and it often replaces a metaclass.

```python
class Exporter:
    registry: dict[str, type["Exporter"]] = {}

    def __init_subclass__(cls, *, format: str, **kwargs) -> None:
        super().__init_subclass__(**kwargs)
        Exporter.registry[format] = cls


class CsvExporter(Exporter, format="csv"): ...
class JsonExporter(Exporter, format="json"): ...


print(sorted(Exporter.registry))  # -> ['csv', 'json']
```

One catch: a class is registered only when its module is **imported**. If nobody imports `exporters/pdf.py`, there is no PDF exporter.

## Code examples

### A mixin that adds one ability

A **mixin** is a small class that adds one feature and is not useful alone. Put it before the main base class, so that its methods come first in the MRO.

```python
import json


class JsonMixin:
    """Adds to_json(). Needs instances that have a __dict__."""

    def to_json(self) -> str:
        public = {k: v for k, v in vars(self).items() if not k.startswith("_")}
        return json.dumps(public, sort_keys=True)


class Entity:
    def __init__(self, entity_id: int) -> None:
        self.id = entity_id


class Customer(JsonMixin, Entity):
    def __init__(self, entity_id: int, email: str) -> None:
        super().__init__(entity_id)
        self.email = email
        self._cache = {}


print(Customer(1, "sara@example.com").to_json())
```

```text
{"email": "sara@example.com", "id": 1}
```

You will meet real mixins in SQLAlchemy models (for example, one that adds `created_at` and `updated_at` columns) and in Django's class-based views.

### Composition instead of inheritance

Inheritance says "is a". Composition says "has a". This service **has** a notifier, so tests and new channels need no subclass.

```python
class SmtpSender:
    def send(self, to: str, text: str) -> str:
        return f"smtp to {to}: {text}"


class FakeSender:
    def __init__(self) -> None:
        self.sent: list[tuple[str, str]] = []

    def send(self, to: str, text: str) -> str:
        self.sent.append((to, text))
        return "ok"


class OrderService:
    def __init__(self, sender) -> None:
        self._sender = sender

    def confirm(self, order_id: int, email: str) -> None:
        self._sender.send(email, f"Order {order_id} confirmed")


sender = FakeSender()
OrderService(sender).confirm(7, "sara@example.com")
print(sender.sent)  # -> [('sara@example.com', 'Order 7 confirmed')]
```

With inheritance, `OrderService(SmtpSender)` would get every method of the sender as part of its own public interface, and changing the channel would mean a new class. In real code you would type `sender` with a `Protocol`, covered in the Duck Typing, Protocols and ABCs topic.

### Delegation: wrap an object, change one thing

Subclassing built-in types is a common trap. `dict.update` and the `dict` constructor do not call your `__setitem__`.

```python
from collections import UserDict


class LowerDict(dict):
    def __setitem__(self, key, value):
        super().__setitem__(key.lower(), value)


class LowerUserDict(UserDict):
    def __setitem__(self, key, value):
        super().__setitem__(key.lower(), value)


print(LowerDict({"Content-Type": "json"}))      # -> {'Content-Type': 'json'}
print(LowerUserDict({"Content-Type": "json"}))  # -> {'content-type': 'json'}
```

The C code of `dict` takes a short cut past your override. `UserDict` wraps a real dict and sends every write through `__setitem__`, so your rule always applies.

## Pitfalls and interview traps

> [!TRAP]
> **Mutable class attributes.** `items = []` in the class body is one list for all instances. In a web process it is one list for all requests. Create it in `__init__`.

> [!TRAP]
> **"`super()` calls the parent class."** It calls the next class in the MRO of the instance. With multiple inheritance that can be a sibling. Saying this clearly is often the whole point of the question.

> [!TRAP]
> **Forgetting `super().__init__()`.** Python does not call it for you. The parent's attributes are then missing, and the `AttributeError` appears much later, in another method.

> [!TRAP]
> **"Double underscore makes it private."** It only renames the attribute to `_Class__name`. Its purpose is to avoid clashes in subclasses.

> [!TRAP]
> **Overriding a method with a different signature.** Code that works with the base class breaks with the subclass. This violates substitutability, and a type checker will report it.

## Interview questions

### Q1. What is `self`?

`self` is the instance that the method was called on. It is an ordinary first parameter, and the name is only a convention.

`order.add(5)` is really `Order.add(order, 5)`. When you access a function through an instance, Python returns a bound method that remembers the instance and passes it first.

Unlike `this` or Swift's `self`, it is always explicit. You need it in the parameter list and for every attribute access. Without it, `total = 5` in a method just creates a local variable that disappears when the method ends.

### Q2. What is the difference between a class attribute and an instance attribute?

A class attribute is defined in the class body and lives on the class. There is one, and all instances read it. An instance attribute is set on `self`, usually in `__init__`, and each object has its own.

Reading looks at the instance first, then the class. Writing through an instance creates an instance attribute, which then hides the class one.

I use class attributes for constants and defaults that are immutable, such as `page_size = 20`. I never put a list or dict there unless I want a shared registry, because mutating it from one instance changes it for all of them.

### Q3. When do you use `@classmethod` and `@staticmethod`?

A `@classmethod` receives the class as `cls`. Its main use is an alternative constructor: `Money.from_text("12.50")` or `Settings.from_env()`. Because it builds with `cls(...)`, subclasses get their own type back.

A `@staticmethod` receives nothing extra. It is a function that happens to live in the class, for example a small check that is only meaningful there.

In practice I write class methods often and static methods rarely. If a function uses neither the instance nor the class, a module-level function is easier to import and test. Python has no rule that everything must be inside a class.

### Q4. What does this print?

```python
class Settings:
    debug = False
    plugins = []


one, two = Settings(), Settings()
one.debug = True
one.plugins.append("auth")

print(two.debug, two.plugins)  # -> False ['auth']
```

It prints `False ['auth']`.

`one.debug = True` is an assignment through an instance, so it creates `debug` on `one` only. `two` still reads the class's `False`.

`one.plugins.append(...)` is not an assignment. It reads `plugins`, finds the shared list on the class and mutates it. `two` sees the change.

The rule to say aloud: assignment goes to the instance, mutation goes to whatever object was found. The fix is to create `self.plugins = []` in `__init__`, or to use a dataclass with `field(default_factory=list)`.

### Q5. Why does Python use properties instead of getters and setters?

Because switching from an attribute to a property doesn't change the caller's code. In Java you write `getLimit()` from day one in case you need logic later. In Python you start with `self.limit`, and if you later need validation you add `@property` and a setter. `account.limit` still works.

So writing trivial getters is considered noise.

I use a property for a value that is cheap and has no side effects: a computed total, a validated field, or a read-only view of an internal attribute. If it does I/O, may fail in an interesting way or takes long, I make it a method, so the parentheses warn the reader. For an expensive value that never changes, `functools.cached_property` stores the result on the instance.

### Q6. What is the MRO and how is it decided?

The MRO is the ordered list of classes that Python searches for an attribute. You can see it in `Child.__mro__`. It is computed once, when the class is created.

The algorithm is C3 linearisation. It guarantees three things: a class comes before its parents, the parents keep the order you wrote, and a shared base comes after all the classes that inherit from it. So in a diamond, `Child(Left, Right)` with a common `Base` gives Child, Left, Right, Base, object.

If the rules conflict, Python refuses to create the class with "Cannot create a consistent method resolution order". You see that when you list a base before its own subclass, for example `class X(Base, Left)`. The fix is usually to put the more specific class first.

### Q7. What does `super()` do exactly?

It returns a proxy that continues the search from the class **after the current one** in the MRO of the instance.

With single inheritance that is the parent, so "call the parent" looks right. With multiple inheritance it may be a sibling class that the author didn't know about. That is what makes cooperative inheritance work: each class does its part and passes the call along, and every class runs exactly once.

It has requirements. Every class in the chain must call `super()`, and the signatures must fit together, usually with keyword arguments and `**kwargs`. If one class calls `Base.method(self)` directly, it cuts out the siblings after it.

The version without arguments works because the compiler stores the defining class in a hidden `__class__` cell. In old code you'll see `super(Child, self)`, which means the same.

### Q8. What does this print?

```python
class A:
    def who(self):
        return "A"

    def hello(self):
        return f"hello from {self.who()}"


class B(A):
    def who(self):
        return "B"


class C(A):
    def who(self):
        return "C > " + super().who()


class D(B, C):
    pass


print(D().hello())    # -> hello from B
print(D.__mro__[2].__name__, C().hello())  # -> C hello from C > A
```

`hello` is found on `A`, but `self` is still a `D`, so `self.who()` starts the search again from `D`. `B` comes first in the MRO and returns "B". `B.who` doesn't call `super()`, so `C.who` never runs for a `D`.

For a plain `C`, the next class after `C` is `A`, so we get "C > A".

Two lessons: calls through `self` always use the most specific override, and one class that doesn't call `super()` ends the chain.

### Q9. What is a mixin and what rules do you follow for it?

A mixin is a small class that adds one ability to other classes through inheritance, like "can be turned into JSON" or "has created and updated timestamps". You never create an instance of it alone.

My rules: one responsibility, no `__init__` if possible, no assumptions about other mixins, and list it before the main base class so its methods win. If it needs something from the host class, I document that or declare it with a `Protocol`.

The cost is that behaviour becomes hard to find. With four mixins, a reader needs the MRO to know which `save` runs. When a mixin starts to hold state or call other mixins, I turn it into a separate object and use composition.

### Q10. What is name mangling, and is it privacy?

A name that starts with two underscores and doesn't end with two, used inside a class body, is rewritten to `_ClassName__name`. It's done by the compiler.

It isn't privacy. Anyone can still read `obj._Account__balance`. The purpose is to prevent accidents: a base class and a subclass can both use `__token` without overwriting each other.

Python's privacy is social. One underscore says "internal, may change without notice". Linters and reviewers enforce it. I use a single underscore nearly always. Double underscores make debugging and testing awkward, and `getattr(self, "__token")` fails because a string isn't rewritten.

### Q11. When do you prefer composition to inheritance?

Almost always, when the goal is to **reuse** code. Inheritance gives you the whole parent, including methods you don't want, and it ties you to the parent's internals. A change in the base class can break subclasses in other files.

With composition, the object holds a collaborator and calls it. I can swap it at run time, pass a fake in tests, and combine several without thinking about the MRO.

I still use inheritance when there is a true "is a" relation and the base is designed for it: exception hierarchies, SQLAlchemy's `DeclarativeBase`, Pydantic models, or a small abstract class with one hook.

> [!SENIOR]
> A useful sentence for an interview: "I inherit for substitutability, not for reuse." Then give the test: can every caller of the base class use the subclass without knowing it?

### Q12. Would you use `__init_subclass__`, a decorator or an explicit dict to register plugins?

All three work, and the difference is how visible the registration is.

An explicit dict in one module is the clearest. You can read it, search for it, and it can't be missing by accident. For a handful of handlers inside one service I choose that.

A decorator, such as `@register("csv")`, keeps the registration next to the class and also works for functions. `__init_subclass__` goes further: subclassing is enough, nobody can forget the decorator, and the base can validate the subclass at import time.

The last two share a weakness: registration is a side effect of an import. If a module isn't imported, the plugin doesn't exist, and that often shows up only in production or only in the worker process. So I add one place that imports all plugins, and a test that checks the registry's keys.

### Q13. You inherit a service with a `BaseService` of 2,000 lines and 40 subclasses. What do you do?

I don't start with a rewrite. A base class like that is risky because every change affects 40 classes, so first I want safety and facts.

I'd map which subclasses use which methods. Usually the base mixes several jobs: database access, logging, HTTP calls, permissions. I'd add tests around the most used behaviour, then extract one job at a time into its own class and have the base **delegate** to it. Callers see no change yet.

New services take those collaborators in the constructor and don't inherit. Old ones move when someone is already working on them. I'd block new subclasses with a lint rule or a review rule, so the number only goes down.

> [!SENIOR]
> Interviewers listen for the order: understand, protect with tests, extract behind the same interface, migrate gradually, stop the growth. And for a business reason, such as "a change to permissions takes three days because of this class".

### Q14. Does an instance with many attributes cost much memory? What can you do about it?

Each normal instance stores its attributes in a per-instance dict or an equivalent inline structure. CPython shares the key names between instances of the same class, so it's cheaper than a separate dict each, but it still adds up with millions of objects.

`__slots__` declares a fixed set of attributes and removes the `__dict__`. It saves memory and blocks accidental new attributes. The costs are that you can't add attributes freely, and mixing it with multiple inheritance needs care.

For an API that builds a few hundred objects per request I'd leave it alone. For a job that loads millions of rows I'd measure with `tracemalloc`, then choose between slots, streaming the rows instead of keeping them, or a columnar structure such as a NumPy array. Not keeping the objects at all usually wins.

## Problem solving

### Problem 1: Find the silent bug in a diamond

`AuditMixin` should print an audit line for every save, but for `Invoice` it never appears. Explain why and fix it.

```python
class Model:
    def save(self):
        print("saved")


class TimestampMixin(Model):
    def save(self):
        print("timestamp set")
        Model.save(self)


class AuditMixin(Model):
    def save(self):
        print("audit written")
        super().save()


class Invoice(TimestampMixin, AuditMixin):
    pass


Invoice().save()
```

```text
timestamp set
saved
```

#### Solution

The MRO of `Invoice` is Invoice, TimestampMixin, AuditMixin, Model, object. `TimestampMixin.save` runs first, but it calls `Model.save(self)` by name. That jumps over `AuditMixin`.

Replace the direct call with `super().save()`:

```python
class Model:
    def save(self):
        print("saved")


class TimestampMixin(Model):
    def save(self):
        print("timestamp set")
        super().save()


class AuditMixin(Model):
    def save(self):
        print("audit written")
        super().save()


class Invoice(TimestampMixin, AuditMixin):
    pass


Invoice().save()
```

```text
timestamp set
audit written
saved
```

Follow-ups worth mentioning:

- Nothing failed. The audit line was simply missing, which is worse than an exception. A test on `Invoice` would catch it, tests on each mixin alone would not.
- An audit log that depends on the order of base classes is fragile. For something that must never be skipped, a database trigger, an ORM event or an explicit call in the service is safer.

### Problem 2: Validate subclasses at import time

Every payment provider must define a class attribute `code` (a lowercase string, unique). A missing or duplicate code should fail when the app starts, not when a customer pays. Write the base class.

#### Solution

```python
class PaymentProvider:
    code: str
    _by_code: dict[str, type["PaymentProvider"]] = {}

    def __init_subclass__(cls, **kwargs) -> None:
        super().__init_subclass__(**kwargs)
        code = cls.__dict__.get("code")
        if not isinstance(code, str) or not code.islower():
            raise TypeError(f"{cls.__name__} needs a lowercase 'code'")
        if code in PaymentProvider._by_code:
            raise TypeError(f"duplicate provider code {code!r}")
        PaymentProvider._by_code[code] = cls

    @classmethod
    def for_code(cls, code: str) -> "PaymentProvider":
        return cls._by_code[code]()


class CardProvider(PaymentProvider):
    code = "card"


print(type(PaymentProvider.for_code("card")).__name__)  # -> CardProvider
try:
    class WalletProvider(PaymentProvider):
        code = "card"
except TypeError as error:
    print(error)  # -> duplicate provider code 'card'
```

Key points:

- `cls.__dict__.get("code")` looks only at the new class. `cls.code` would also accept a value inherited from a parent provider.
- `_by_code` is a mutable class attribute, which is normally a trap. Here sharing is the purpose, and writing it as `PaymentProvider._by_code` makes that visible.
- The trade-off: abstract intermediate classes can't exist without a code. If you need them, add a class keyword such as `abstract=True` and skip the check.

## Recap

- Attribute reads search the instance, then the classes in the MRO. Writes go to the instance.
- Mutable class attributes are shared by all instances. Create them in `__init__`.
- `self` is the first argument of a normal function. `order.add(1)` is `Order.add(order, 1)`.
- Use `@classmethod` for alternative constructors, with `cls(...)`. Use a property for cheap computed or validated values.
- One underscore means internal. Two underscores mean name mangling, not privacy.
- The MRO is class before parents, parents in written order, shared base last.
- `super()` is the next class in the MRO, possibly a sibling. Every class in the chain must cooperate.
- `__init_subclass__` registers or checks subclasses at import time without a metaclass.
- Inherit for substitutability, compose for reuse.
