---
title: Descriptors, Properties and Metaclasses
summary: "What happens when you write obj.name, how property, methods and SQLAlchemy columns are built on descriptors, and why __init_subclass__ usually beats a metaclass."
level: advanced
tags: [python, descriptors, properties, metaclasses, sqlalchemy]
checked: 2026-12-23
---

## Overview

When you write `trip.city`, it looks like Python reads a stored value. Often it does more than that. The class can **run code** on each read or write. The objects that do this are called **descriptors**. Properties, normal methods, `classmethod`, `cached_property` and SQLAlchemy columns all work this way.

A **metaclass** goes one level higher: it controls how a class itself is created.

You will rarely write either of them in application code. Interviewers still ask, because they explain the "magic" in the libraries you use every day:

- Why is `Trip.city == "Oslo"` a SQL condition, while `trip.city == "Oslo"` is `True` or `False`?
- Why does `trip.finish()` receive `self`?
- How does a Pydantic model know its fields?

A good answer explains the mechanism, and then says why a simpler tool is normally enough.

## How it works under the hood

### A descriptor is an object with __get__

If a **class attribute** has a `__get__` method, Python calls it instead of returning the object. If it has `__set__`, Python calls that on assignment.

```python
class Loud:
    def __get__(self, instance, owner):
        print("read, instance is None:", instance is None)
        return 42

class Trip:
    price = Loud()          # lives on the class

print(Trip().price)         # through an instance
print(Trip.price)           # through the class
```

```text
read, instance is None: False
42
read, instance is None: True
42
```

`instance` is the object you read from, or `None` when you read from the class. `owner` is the class. That small difference is how SQLAlchemy gives you two different results for `trip.city` and `Trip.city`.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** this is very close to Kotlin's delegated properties. `val x by lazy { }` calls `getValue(thisRef, property)`, and `__get__(instance, owner)` is the same idea. Swift's property wrappers solve similar problems with `wrappedValue`. Dart has getters and setters only, which match Python's `property`.

### The lookup order for obj.name

Python separates two kinds of descriptor. The difference decides who wins.

| Kind | Has | Against the instance dictionary | Examples |
| --- | --- | --- | --- |
| Data descriptor | `__set__` or `__delete__` | Wins | `property`, SQLAlchemy columns, `__slots__` |
| Non-data descriptor | only `__get__` | Loses | functions, `cached_property`, `classmethod` |

Each object normally keeps its own values in a dictionary, `obj.__dict__`. The order for a read is:

```mermaid
flowchart TD
  A["Read obj.name"] --> B{"Data descriptor on the class or its parents?"}
  B -->|yes| C["Call its get method"]
  B -->|no| D{"In the instance dictionary?"}
  D -->|yes| E["Return that value"]
  D -->|no| F{"Anything on the class or its parents?"}
  F -->|yes| G["Call get if it has one, else return it"]
  F -->|no| H["Call the getattr fallback if defined, else AttributeError"]
```

You can see both rules in one example:

```python
class Trip:
    @property
    def status(self):            # data descriptor
        return "from class"

    def label(self):             # function: non-data descriptor
        return "from class"

trip = Trip()
trip.__dict__["status"] = "from instance"
trip.__dict__["label"] = "from instance"

print(trip.status)       # -> from class
print(trip.label)        # -> from instance
```

Three more facts complete the picture:

- The fallback in the last box is the `__getattr__` method. It runs only when nothing was found.
- Writing is simpler. If the class has a data descriptor with that name, its `__set__` runs. Otherwise the value goes into the instance dictionary.
- Descriptors work only on the **class**. A `property` object stored in `self.x` is only an object.

### Methods are descriptors

There is no special rule for methods. A function has a `__get__`, which returns a **bound method**: the function together with its instance.

```python
class Trip:
    def finish(self):
        return f"finished {self.id}"

trip = Trip()
trip.id = 7

raw = Trip.__dict__["finish"]                # the plain function
print(raw.__get__(trip, Trip)())             # -> finished 7
print(trip.finish())                         # -> finished 7
print(Trip.finish is raw, trip.finish is trip.finish)     # -> True False
```

`trip.finish()` is therefore two steps: make a bound method, then call it. The last line is `False` because each read makes a new bound method. (The interpreter has a shortcut for the common call, so you don't pay for it each time.)

`classmethod` is a descriptor that binds the class instead of the instance. `staticmethod` returns the function with nothing bound.

### property is a ready-made descriptor

`property` turns methods into something that reads like an attribute. Start with a plain attribute, and add a property later when you need a rule. Callers don't change.

```python
class Wallet:
    def __init__(self, balance: int):
        self.balance = balance             # goes through the setter below

    @property
    def balance(self) -> int:
        return self._balance

    @balance.setter
    def balance(self, value: int) -> None:
        if value < 0:
            raise ValueError("balance can't be negative")
        self._balance = value              # a different name, no recursion

wallet = Wallet(10)
wallet.balance += 5
print(wallet.balance)                      # -> 15
try:
    wallet.balance = -1
except ValueError as error:
    print(error)                           # -> balance can't be negative
```

Without a setter the property is read-only, and assignment raises `AttributeError`. It is still a data descriptor, so nothing in the instance dictionary can hide it.

### A class is an object, made by type

In Python a class is also an object. The thing that makes it is its **metaclass**, and the normal one is `type`. The `class` statement is a friendly way to call it:

```python
Trip = type("Trip", (), {"wheels": 4, "ring": lambda self: "ding"})

print(Trip.wheels, Trip().ring())      # -> 4 ding
print(type(Trip()), type(Trip))        # -> <class '__main__.Trip'> <class 'type'>
```

An instance comes from its class, and a class comes from its metaclass. If you write your own metaclass, you can change the class while it is being made.

### The steps of a class statement, and the hooks

Python first runs the class body and collects its names in a dictionary. Then it calls the metaclass. During that call it runs two hooks that need no metaclass of your own:

- `__set_name__(owner, name)` on each attribute that has it. The descriptor learns its own name.
- `__init_subclass__(**options)` on the parent class. The parent learns about a new child.

```python
class Field:
    def __set_name__(self, owner, name):
        print("2. __set_name__", name)

class Meta(type):
    def __new__(meta, name, bases, namespace, **options):
        print("1. metaclass gets", name)
        cls = super().__new__(meta, name, bases, namespace, **options)
        print("4. class is ready")
        return cls

class Base(metaclass=Meta):
    def __init_subclass__(cls, **options):
        super().__init_subclass__()
        print("3. __init_subclass__", options)

print("---")

class Trip(Base, table="trips"):
    city = Field()
```

```text
1. metaclass gets Base
4. class is ready
---
1. metaclass gets Trip
2. __set_name__ city
3. __init_subclass__ {'table': 'trips'}
4. class is ready
```

All of this happens once, when the class statement runs. For a normal module that is at import time.

A metaclass is **inherited**: `Trip` uses `Meta` because its parent does. That is powerful, and it is also the reason metaclasses are hard to combine.

## Code examples

### A reusable validated field

A `property` is fine for one attribute. If you need the same rule on ten attributes, write the rule once as a descriptor.

```python
class Positive:
    def __set_name__(self, owner, name):
        self.public = name
        self.private = "_" + name        # where the value is stored

    def __get__(self, instance, owner):
        if instance is None:             # Product.price
            return self
        return getattr(instance, self.private)

    def __set__(self, instance, value):
        if value <= 0:
            raise ValueError(f"{self.public} must be positive, got {value}")
        setattr(instance, self.private, value)
```

```python
class Product:
    price = Positive()
    stock = Positive()

    def __init__(self, price: int, stock: int):
        self.price = price
        self.stock = stock

book = Product(price=20, stock=3)
pen = Product(price=2, stock=100)
print(book.price, pen.price)          # -> 20 2
try:
    book.stock = 0
except ValueError as error:
    print(error)                      # -> stock must be positive, got 0
```

The value is stored on the **instance**, not on the descriptor. There is only one `Positive` object per field, and all products share it.

### How SQLAlchemy columns work

Mapped columns are data descriptors. The class access gives you a query object, and the instance access gives you the value.

```python
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

class Base(DeclarativeBase): ...

class Trip(Base):
    __tablename__ = "trips"
    id: Mapped[int] = mapped_column(primary_key=True)
    city: Mapped[str]

print(type(Trip.city).__name__)      # -> InstrumentedAttribute
print(Trip.city == "Oslo")           # -> trips.city = :city_1

trip = Trip(city="Oslo")
print(trip.city == "Oslo")           # -> True
print(hasattr(type(Trip.city), "__set__"))      # -> True
```

Here is what the two sides do:

- **Reading `Trip.city`** calls `__get__` with `instance=None`. It returns the `InstrumentedAttribute`, whose `==` is overloaded to build SQL.
- **Reading `trip.city`** returns the value. If the value is not loaded, `__get__` can run a query. This is **lazy loading**.
- **Writing `trip.city = "Rome"`** calls `__set__`, which records the change. At the next flush the session knows it must send an `UPDATE` with that one column.

So "an attribute read ran a query" is not magic. It is a `__get__` method.

### A registry with __init_subclass__

A common need: each subclass should register itself. You don't need a metaclass for that.

```python
class PaymentProvider:
    registry: dict[str, type["PaymentProvider"]] = {}

    def __init_subclass__(cls, *, code: str, **kwargs):
        super().__init_subclass__(**kwargs)
        if code in cls.registry:
            raise TypeError(f"provider code {code!r} is used twice")
        cls.registry[code] = cls

    def charge(self, amount: int) -> str:
        raise NotImplementedError

class CardProvider(PaymentProvider, code="card"):
    def charge(self, amount: int) -> str:
        return f"card charged {amount}"

class WalletProvider(PaymentProvider, code="wallet"):
    def charge(self, amount: int) -> str:
        return f"wallet charged {amount}"

print(PaymentProvider.registry["wallet"]().charge(5))    # -> wallet charged 5
```

A duplicate or missing code fails at import, so a broken build never starts. That is much better than an error on the first payment.

### Which tool for which job

Take the first row that solves your problem.

| You need | Use |
| --- | --- |
| A computed or checked attribute | `property` |
| A value computed once per object | `functools.cached_property` |
| The same rule on many attributes | A descriptor, or Pydantic at the edges |
| To change one finished class | A class decorator |
| To react to every subclass | `__init_subclass__` |
| To change class creation itself, or operators on the class | A metaclass |

## Pitfalls and interview traps

> [!TRAP]
> **Storing the value on the descriptor.** `self.value = value` inside `__set__` looks right in a test with one object. With two objects they share the value, and in a server that means one user sees data of another.

> [!TRAP]
> **Recursion in a setter.** `self.balance = value` inside the `balance` setter calls the setter again, until `RecursionError`. Store under another name, such as `_balance`.

> [!TRAP]
> **Descriptor in `__init__`.** `self.price = Positive()` does nothing special. Descriptors work only as class attributes.

> [!TRAP]
> **Dunder methods on an instance.** `obj.__len__ = lambda: 5` has no effect on `len(obj)`. Python looks up special methods on the **type**, not on the object.

> [!TRAP]
> **Slow work in a property.** `user.orders_total` looks free, but it may run a query. In a loop over 100 users that is 100 queries. If it is slow or can fail, make it a method.

> [!WARNING]
> A class with two parents that have unrelated metaclasses fails with `TypeError: metaclass conflict`. You meet this when you mix an ORM base with an `ABC` or another framework's base class.

## Interview questions

### Q1. What is a property, and when do you use one?

It is a way to run a method when somebody reads, writes or deletes an attribute. Callers write `wallet.balance`, not `wallet.get_balance()`.

In Python I start with a normal public attribute. I don't write getters and setters "just in case", because I can change the attribute into a property later and no caller has to change.

I use it for a cheap computed value, such as `full_name`, for a read-only view, or for a check on assignment. I don't use it for something slow or something that can fail for outside reasons. A reader expects an attribute read to be fast, so a database call or an HTTP request should be a method.

### Q2. What is a descriptor?

An object that controls attribute access for another class. It is stored as a class attribute and has `__get__`, and optionally `__set__` or `__delete__`. When I read `obj.x` and the class has a descriptor called `x`, Python calls `__get__(obj, type(obj))` and returns the result.

It is the base for much of the language: functions become bound methods through it, and `property`, `classmethod` and `cached_property` are descriptors. In libraries, SQLAlchemy columns and Django model fields use the same mechanism.

I write my own only when the same access rule repeats on many attributes. For one attribute, `property` is clearer.

### Q3. What is the order of attribute lookup?

First Python searches the class and its parents, in MRO order, for the name. If it finds a **data descriptor** there, it calls its `__get__`. If not, it looks in the instance dictionary. After that it uses whatever it found on the class: a non-data descriptor is called through `__get__`, and a normal value is returned. If nothing was found, it calls `__getattr__` when the class defines it, and else raises `AttributeError`.

The practical part: a `property` can't be hidden by an instance value, but a method can. And `__getattr__` is only the last step, while `__getattribute__` runs this whole process on every read.

### Q4. What does this print?

```python
class Counter:
    def __init__(self):
        self.value = 0

    def __get__(self, instance, owner):
        return self.value

    def __set__(self, instance, value):
        self.value = value

class Page:
    views = Counter()

home, about = Page(), Page()
home.views = 5
print(about.views)       # -> 5
about.views += 1
print(home.views)        # -> 6
```

There is one `Counter` object, created when the class body ran. Both pages use it, so they share one value.

The fix is to store per instance: use `__set_name__` to learn the field name, and keep the value in `instance.__dict__` or under a private name. A `WeakKeyDictionary` keyed by the instance also works, but it needs hashable instances and is slower.

### Q5. How does self get into a method?

Functions are non-data descriptors. When I read `trip.finish`, Python finds the function on the class and calls its `__get__(trip, Trip)`. That returns a bound method, which remembers `trip`. When I call it, the bound method puts `trip` in as the first argument.

So `trip.finish()` and `Trip.finish(trip)` do the same work.

This explains two common surprises. A function stored on the **instance**, `trip.finish = some_function`, gets no `self`. And a decorator written as a class breaks on methods, because its instances have no `__get__`. The bound method also keeps the object alive, which matters if I store callbacks for a long time.

### Q6. What is the difference between property and cached_property?

`property` runs its function on every read. `cached_property` runs it once, stores the result in the instance dictionary under the same name, and then never runs again for that object.

It works because `cached_property` is a **non-data** descriptor: after the first read, the instance dictionary wins. To reset the value I use `del obj.name`.

There are limits. It needs an instance `__dict__`, so it fails with plain `__slots__`. Since Python 3.12 it has no lock, so two threads may both compute the value. And the value can become stale if the object changes later. I use it for expensive values on objects that don't change, such as parsed configuration.

### Q7. How does Trip.city == "Oslo" become SQL?

`Trip.city` is read from the class, so the descriptor's `__get__` receives `None` as the instance. SQLAlchemy then returns the `InstrumentedAttribute` itself, not a value.

That object overloads the operators. `__eq__` doesn't compare anything: it returns an expression object that holds the column and a bound parameter. `select().where(...)` collects these objects, and the dialect turns them into SQL text with parameters. That is also why this is safe against SQL injection.

There is one trap. `Trip.city == "Oslo" and Trip.paid` uses Python's own `and`, which can't be overloaded. Here it returns only the first condition, and the second one is lost without an error. I pass several conditions to `where`, or use `&` with brackets.

### Q8. What is a metaclass?

It is the class of a class. As an object is made by calling its class, a class is made by calling its metaclass, and the default one is `type`. By inheriting from `type` I can change the namespace, check rules, or register the class while it is created. I can also add behaviour to the class object itself, like `len(MyEnum)`.

`Enum`, `ABC`, Django models and Pydantic models use metaclasses. They need to look at the whole class body and build something new from it.

In application code I have not needed one for a long time. `__init_subclass__`, `__set_name__` and class decorators cover nearly all cases, and they are easier to combine and to read.

### Q9. What is wrong with this code?

```python
class Config:
    def __getattr__(self, name):
        raise AttributeError(f"no setting called {name!r}")

    @property
    def url(self):
        return f"https://{self.hots}/api"        # typo

try:
    Config().url
except AttributeError as error:
    print(error)        # -> no setting called 'url'
```

The property exists, but the message says it doesn't. The typo `self.hots` raises `AttributeError` **inside** the property. Python takes any `AttributeError` from the property as "attribute not found" and calls `__getattr__("url")`, which gives the misleading message.

A developer can lose an hour on this. I keep properties small, so there is little to go wrong, and avoid `__getattr__` where I can. If I need it, I use it only for names that I know are dynamic. `hasattr(obj, "url")` has the same problem: it returns `False` when the property has this kind of bug.

### Q10. When does __init_subclass__ replace a metaclass?

When I want to react to a new subclass: register it, check that it defines something, or set defaults from class arguments. It is a method on the parent class, it receives the finished subclass, and it accepts keyword arguments from the class line.

The gain is simplicity. There is no second class hierarchy, no metaclass conflict, and every developer can read it. I must call `super().__init_subclass__(**kwargs)`, so that other parents work too.

It can't do everything. It runs **after** the class exists, so it can't change how the body was collected, add `__slots__`, or define operators on the class itself. For those I need a metaclass, or a class decorator that builds a new class, as `@dataclass(slots=True)` does.

### Q11. You get a metaclass conflict. What does it mean, and how do you fix it?

A class can have only one metaclass, and it must be compatible with the metaclasses of all parents. If one parent uses `ABCMeta` and the other uses its own metaclass, and neither is a subclass of the other, Python can't choose and raises `TypeError`.

The best fix is often to remove one of the parents. If I wanted an interface with `ABC`, I use a `typing.Protocol` for it instead, and don't inherit at all. Or I use composition: the class holds the other object.

If I really need both, I create a small metaclass that inherits from both and use it. I treat that as a last choice, because now my code depends on internals of two libraries, and an upgrade can break it.

### Q12. How does Pydantic know the fields of a model?

`BaseModel` has a metaclass. When Python creates my model class, the metaclass looks at the annotations in the class body and collects a field for each one, with its default and `Field()` settings. From this it builds a validator and a serialiser, which run in compiled Rust code.

So the expensive part happens once, when the class is created. Validation of each request uses the prepared validator.

This explains two things in practice. Models with many fields add to import and start-up time, not to each request. And a model that refers to a class that isn't defined yet can't be finished immediately, so Pydantic completes it later, or I call `model_rebuild()`. SQLAlchemy does similar work with its base class and `Mapped[...]` annotations.

### Q13. A colleague wants to add a metaclass to validate all service classes. How do you respond in the review?

I first ask what problem we have. Usually it is "a service was missing a method" or "a name was used twice". Then I compare tools by cost. A type checker with a `Protocol` finds missing methods with no run-time code. `__init_subclass__` can check a name at import. A test that loops over all services can check almost anything.

My problem with the metaclass is who maintains it. Errors appear at import with strange tracebacks, editors understand it badly, and it is inherited by every subclass forever.

> [!SENIOR]
> I would accept one if we were building a framework used by many teams, where the class body is the public interface, as in an ORM. Even then I would ask for clear error messages, tests for inheritance, and a page of documentation. For one service, the simple tool wins, and I would say that in the review with an example, not only with "too complex".

### Q14. An endpoint became slow after someone added a property to a model. What happened, and how do you prevent it?

Probably the property touches a relationship, such as `return len(self.trips)`. The response model reads that property for each item in the list. Each read triggers a lazy load, so one endpoint for 50 drivers now sends 51 queries. In the diff it looks like one harmless line.

I confirm it by counting the SQL statements per request in the logs or traces. The quick fix is `selectinload`, or better, computing the count in the query itself.

> [!SENIOR]
> To prevent it, I set `lazy="raise"` on relationships, so an accidental load raises an error that the tests catch. I add a test that fails when a list endpoint sends more than a fixed number of queries. The team rule is simple: a property on a model may only use columns of the same row.

## Problem solving

### Problem 1: Build your own cached_property

Write a descriptor `lazy` that computes a value on first read and then stores it. Don't use `functools`. Explain why it needs no check for "already computed".

#### Solution

```python
class lazy:
    def __init__(self, func):
        self.func = func
        self.__doc__ = func.__doc__

    def __set_name__(self, owner, name):
        self.name = name

    def __get__(self, instance, owner):
        if instance is None:
            return self
        value = self.func(instance)
        instance.__dict__[self.name] = value     # from now on this wins
        return value

class Route:
    def __init__(self, points: list[int]):
        self.points = points

    @lazy
    def distance(self) -> int:
        print("computing")
        return sum(abs(a - b) for a, b in zip(self.points, self.points[1:]))

route = Route([0, 5, 2])
print(route.distance, route.distance)
del route.distance                                # forget the value
print(route.distance)
```

```text
computing
8 8
computing
8
```

`lazy` has no `__set__`, so it is a non-data descriptor. After the first read, the instance dictionary has an entry with the same name, and lookup finds it **before** the descriptor. `__get__` is never called again, so later reads are as fast as any normal attribute.

If you added a `__set__`, the descriptor would win each time, and it would compute the value on every read.

### Problem 2: Replace a metaclass

An old codebase has this metaclass. It checks that every handler has an `event`, and registers it. Rewrite it without a metaclass, keep the checks at import time, and allow abstract base handlers.

```python
class HandlerMeta(type):
    handlers = {}

    def __new__(meta, name, bases, namespace):
        cls = super().__new__(meta, name, bases, namespace)
        if bases:
            if "event" not in namespace:
                raise TypeError(f"{name} needs an event")
            meta.handlers[namespace["event"]] = cls
        return cls
```

#### Solution

```python
from typing import ClassVar

class Handler:
    handlers: ClassVar[dict[str, type["Handler"]]] = {}
    event: ClassVar[str]

    def __init_subclass__(cls, *, abstract: bool = False, **kwargs):
        super().__init_subclass__(**kwargs)
        if abstract:
            return
        event = cls.__dict__.get("event")        # own value, not inherited
        if event is None:
            raise TypeError(f"{cls.__name__} needs an event")
        if event in Handler.handlers:
            raise TypeError(f"{event} already has a handler")
        Handler.handlers[event] = cls

class EmailHandler(Handler, abstract=True): ...

class ReceiptEmail(EmailHandler):
    event = "trip.finished"

print(list(Handler.handlers))         # -> ['trip.finished']
try:
    class Broken(Handler): ...
except TypeError as error:
    print(error)                      # -> Broken needs an event
```

We look in `cls.__dict__`, because `getattr(cls, "event")` would also find a parent's value and hide the mistake. The `abstract` flag is not stored, so it applies to one class and not to its children.

How to roll it out: the class line `class X(Handler)` stays the same, so existing handlers need no change. Compare the two registries in a test before you delete the old one. The remaining risk is unchanged: a handler in a module that nobody imports is never registered.

## Recap

- A descriptor is a class attribute with `__get__`, and maybe `__set__`.
- Read order: data descriptor, instance dictionary, other class attribute, `__getattr__`.
- Functions are non-data descriptors. That is how `self` arrives.
- `property` is a data descriptor. `cached_property` is not, and that is why it caches.
- Store descriptor values on the instance, never on the descriptor.
- `Trip.city` builds SQL and `trip.city` gives the value, because `__get__` sees the difference.
- A property should be cheap. A hidden query in a property is a classic N+1.
- A metaclass creates classes; `type` is the default one.
- Try `property`, a class decorator, `__set_name__` and `__init_subclass__` before a metaclass.
