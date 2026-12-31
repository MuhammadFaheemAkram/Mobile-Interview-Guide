---
title: Generics and Variance
summary: "Type parameters with the modern syntax, bounds and constraints, a typed repository, why list[Dog] is not a list[Animal], and ParamSpec for decorators."
level: advanced
tags: [python, typing, generics, variance, paramspec]
checked: 2026-12-23
---

## Overview

A **generic** is a function or class that works with many types and still remembers which one it was given. Without generics, a function that returns the first item of a list could only say "returns something". With generics it says "returns the same type as the items".

**Variance** answers a follow-up question. A `Dog` is an `Animal`. So is a `list[Dog]` a `list[Animal]`? In Python the answer is no, and explaining why is one of the most common typing questions.

Interviewers ask about these because:

- Shared code in a service (repositories, pagination, caches, decorators) needs generics to keep its types.
- "list is invariant" is a mypy message every Python developer meets. A senior developer knows the reason and the right fix.
- It shows whether you design APIs with types or only add hints afterwards.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** the idea is the one you know. The big difference is that Python's type parameters exist only for the checker. `Stack[int]()` and `Stack[str]()` create objects of the same class, and nothing stops you pushing the wrong type while the program runs.

## How it works under the hood

### Type parameters

Since Python 3.12 you put type parameters in square brackets after the name:

```python
from collections.abc import Sequence


def first[T](items: Sequence[T]) -> T | None:
    return items[0] if items else None


print(first([10, 20]), first(["a"]), first([]))  # -> 10 a None
```

`T` is a **type variable**: a placeholder that the checker fills in at each call. For `first([10, 20])` it becomes `int`, so the result is `int | None`. You never pass `T` yourself.

A type variable is useful only when it **connects** two places: a parameter with another parameter, or a parameter with the return type. If it appears once, use `object` or a concrete type.

### Generic classes

```python
class Stack[T]:
    def __init__(self) -> None:
        self._items: list[T] = []

    def push(self, item: T) -> None:
        self._items.append(item)

    def pop(self) -> T:
        return self._items.pop()


numbers = Stack[int]()
numbers.push("oops")  # a checker reports this line
print(numbers.pop())                             # -> oops
print(type(numbers) is type(Stack[str]()))       # -> True
```

The program runs, because `[int]` is only for tools. This is called **type erasure**: the class doesn't know its type argument when it works. The consequences:

- `isinstance(x, Stack[int])` raises `TypeError`. You can only check `isinstance(x, Stack)`.
- Inside the class you can't write `T()` to create an instance. You must pass the class in as a value of type `type[T]`.

### The older syntax

Most existing code was written before 3.12, so you must be able to read this:

```python
from typing import Generic, TypeVar

T = TypeVar("T")


class Box(Generic[T]):
    def __init__(self, value: T) -> None:
        self.value = value


print(Box("tea").value)  # -> tea
```

It means the same as `class Box[T]:`. The new syntax needs no import, keeps `T` local to the class, and works out variance for you.

### Bounds and constraints

By default `T` can be anything, so you can do almost nothing with it: `item.id` is an error. Two tools limit what `T` may be.

- A **bound**, `[T: Animal]`: `T` is `Animal` or any subtype. You can use everything `Animal` has, and the exact subtype is kept.
- **Constraints**, `[T: (str, bytes)]`: `T` is exactly one of the listed types. All uses in one call must be the same one.

```python
from dataclasses import dataclass
from typing import Protocol


class HasPrice(Protocol):
    @property
    def cents(self) -> int: ...


@dataclass(frozen=True)
class Book:
    title: str
    cents: int


def cheapest[T: HasPrice](items: list[T]) -> T:
    return min(items, key=lambda item: item.cents)


def join[S: (str, bytes)](left: S, right: S) -> S:
    return left + right


print(cheapest([Book("A", 900), Book("B", 700)]).title)  # -> B
print(join("ab", "c"), join(b"ab", b"c"))                # -> abc b'abc'
```

`cheapest` returns a `Book`, not just "something with a price", so `.title` is allowed. A bound that is a `Protocol` is the most useful kind: any class with the right attribute fits, with no inheritance.

`join("ab", b"c")` is an error, because `S` must be one type for the whole call. If the parameters were `str | bytes`, the checker would allow the mix.

### Self

`Self` means "the class of this object, even in a subclass". Use it for methods that return `self`, and for class methods that build an instance.

```python
from typing import Self


class Query:
    def __init__(self) -> None:
        self.parts: list[str] = []

    def where(self, text: str) -> Self:
        self.parts.append(text)
        return self


class OrderQuery(Query):
    def open_only(self) -> Self:
        return self.where("status = open")


print(OrderQuery().where("id > 5").open_only().parts)
# -> ['id > 5', 'status = open']
```

If `where` returned `Query`, the checker would reject `.open_only()` after it.

### Variance, simply

Variance is a rule about containers. Given that every `Dog` is an `Animal`, what about "something of Dog"?

| Word | Rule | Typical type | Reason |
| --- | --- | --- | --- |
| **Covariant** | same direction | `Sequence[T]`, `Iterable[T]` | you only take `T` **out** |
| **Contravariant** | reversed | parameters of a `Callable` | you only put `T` **in** |
| **Invariant** | no relation | `list[T]`, `dict` values | both in and out |

```mermaid
flowchart TD
  A{"What can you do with T?"}
  A -->|only read| B["Covariant: Dog version fits Animal version"]
  A -->|only write| C["Contravariant: Animal version fits Dog version"]
  A -->|both| D["Invariant: types must match exactly"]
```

Think of three machines. A machine that **gives** dogs is a fine animal giver. A machine that **accepts** any animal is a fine dog acceptor. A machine that does both can't be replaced by either.

### Why list is invariant

If `list[Dog]` were accepted as `list[Animal]`, this would be legal:

```python
class Animal: ...


class Dog(Animal):
    def bark(self) -> str:
        return "woof"


class Cat(Animal): ...


def adopt(animals: list[Animal]) -> None:
    animals.append(Cat())  # fine: a cat is an animal


dogs: list[Dog] = [Dog()]
adopt(dogs)  # the checker stops us here
try:
    print([dog.bark() for dog in dogs])
except AttributeError as error:
    print(error)  # -> 'Cat' object has no attribute 'bark'
```

`adopt` is correct. `dogs` is correct. Joining them breaks the program, so the checker refuses the join. mypy even suggests the fix:

```text
error: Argument 1 to "adopt" has incompatible type "list[Dog]"; expected
"list[Animal]"  [arg-type]
note: "list" is invariant -- see https://mypy.readthedocs.io/...
note: Consider using "Sequence" instead, which is covariant
```

If your function only reads, accept `Sequence[Animal]`. It has no `append`, so the problem can't happen. For dictionaries, `Mapping[K, V]` is covariant in the value.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** Kotlin is the closest match: read-only `List` is covariant and `MutableList` is invariant. Swift allows `[Dog]` as `[Animal]` because arrays are values and get copied. Dart makes every class generic covariant and pays with a run-time type error when you add the wrong item.

### Functions reverse the direction

A callback parameter of type `Callable[[Dog], None]` will be called with a dog. A function that can handle **any** animal is acceptable there. The opposite isn't: if you will be called with any animal, a function that only handles dogs may receive a cat.

```python
from collections.abc import Callable

def groom_animal(a: Animal) -> None: ...
def groom_dog(d: Dog) -> None: ...

dog_job: Callable[[Dog], None] = groom_animal        # fine
animal_job: Callable[[Animal], None] = groom_dog     # error
```

So `Callable` is contravariant in its parameters and covariant in its return type. The same rule applies when you override a method: a subclass may accept **more** and return something **more exact**, never the reverse.

### Who decides the variance of your class?

With the 3.12 syntax, the checker works it out from how your class uses `T`. If methods only return `T`, the class is covariant. If you also accept `T`, or have a public attribute of type `T` that can be assigned, it is invariant. In the old syntax you had to say it: `TypeVar("T_co", covariant=True)`.

## Code examples

### A typed repository over SQLAlchemy

A **repository** is a class that hides how objects are stored. One generic class can serve every model:

```python
import os

from sqlalchemy import ColumnElement, create_engine, select
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column


class Base(DeclarativeBase): ...


class Product(Base):
    __tablename__ = "products"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str]
    cents: Mapped[int]


class Repository[M: Base]:
    def __init__(self, session: Session, model: type[M]) -> None:
        self.session = session
        self.model = model

    def add(self, item: M) -> M:
        self.session.add(item)
        self.session.flush()
        return item

    def get(self, key: int) -> M | None:
        return self.session.get(self.model, key)

    def find(self, *where: ColumnElement[bool]) -> list[M]:
        query = select(self.model).where(*where)
        return list(self.session.scalars(query))
```

`M: Base` accepts only mapped classes. The constructor takes `model: type[M]` because `M` doesn't exist at run time, and `session.get` needs the real class.

Now a specific repository fills in the type and adds its own queries:

```python
class ProductRepository(Repository[Product]):
    def __init__(self, session: Session) -> None:
        super().__init__(session, Product)

    def cheaper_than(self, cents: int) -> list[Product]:
        return self.find(Product.cents < cents)


engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.create_all(engine)

with Session(engine) as session:
    products = ProductRepository(session)
    products.add(Product(name="tea", cents=350))
    products.add(Product(name="cup", cents=900))
    print([p.name for p in products.cheaper_than(500)])  # -> ['tea']
    print(products.get(99))                              # -> None
```

`products.get(1)` has type `Product | None`, so the checker knows its attributes and forces you to handle the missing case.

### ParamSpec: decorators that keep the signature

A decorator receives a function and returns another one. If you type it as `Callable[..., Any]`, every decorated function loses its parameter types. A **ParamSpec**, written `**P`, stands for a whole parameter list.

```python
import time
from collections.abc import Callable
from functools import wraps


def timed[**P, R](func: Callable[P, R]) -> Callable[P, R]:
    @wraps(func)
    def wrapper(*args: P.args, **kwargs: P.kwargs) -> R:
        start = time.perf_counter()
        try:
            return func(*args, **kwargs)
        finally:
            ms = (time.perf_counter() - start) * 1000
            print("slow" if ms > 100 else "fast")

    return wrapper


@timed
def area(width: int, height: int = 1) -> int:
    return width * height


print(area(3, height=2))
```

```text
fast
6
```

`area(3, depth=2)` is still reported: `Unexpected keyword argument "depth" for "area"  [call-arg]`. When the decorator adds or removes the first argument, such as a database connection, use `Callable[Concatenate[Connection, P], R]` for the inner function.

### Type parameter defaults

Since Python 3.13 a type parameter can have a default. It is useful when you add a second parameter to a class that is already used everywhere.

```python
from dataclasses import dataclass


@dataclass
class Page[T, C = str]:
    items: list[T]
    next_cursor: C | None = None


page: Page[int] = Page([1, 2], "abc")           # means Page[int, str]
by_id: Page[str, int] = Page(["a"], next_cursor=7)
print(page.next_cursor, by_id.next_cursor)  # -> abc 7
```

### TypeVarTuple in one paragraph

`*Ts` stands for any number of types, in order. `def pack[*Ts](*args: *Ts) -> tuple[*Ts]` returns `tuple[int, str]` for `pack(1, "a")`. You will rarely write one. Libraries use it for array shapes and for functions that forward positional arguments, such as `loop.call_soon(callback, *args)`: the checker can then compare the arguments with the callback's parameters.

## Pitfalls and interview traps

> [!TRAP]
> "I'll change `list[Animal]` to `list[Any]` to fix the error." It silences the checker and loses the type. If you only read, use `Sequence[Animal]`. If you need the exact type back, use a bound: `def f[A: Animal](items: list[A]) -> A`.

> [!TRAP]
> Mixing up a bound and a union. `def f[T: Animal](x: T) -> T` returns a `Dog` when given a `Dog`. `def f(x: Animal) -> Animal` returns only an `Animal`, and the caller loses `bark()`.

> [!TRAP]
> A method called `list` in a repository class. Any later `-> list[M]` in the same class body now refers to your method. Python 3.13 fails at import with `TypeError: 'function' object is not subscriptable`. Python 3.14 imports it, but the checker still reports it. Name it `find` or `list_all`.

> [!TRAP]
> A mutable attribute in a `Protocol`. `id: int` in a protocol means "readable **and** writable", so a frozen dataclass doesn't match. Declare a read-only `@property`, as `HasPrice` does above.

> [!WARNING]
> Generics don't validate. `Repository[Product]` never checks that a row is a `Product`, and `Stack[int]` accepts a string at run time. Pydantic's generic models are the exception: `Page[Item].model_validate(...)` really checks, because Pydantic builds a new class for each type argument.

## Interview questions

### Q1. What is a generic, and what problem does it solve?

A generic is a function or class with a type parameter, so it works for many types without losing information. For example `first[T](items: Sequence[T]) -> T | None`. Given a list of integers, the checker knows that the result is `int | None`.

The alternatives are worse. With `Any` the caller gets no checking. With a base class the caller gets only the general type and must cast. Writing one function per type repeats code.

In Python this is only for the checker. There is no specialised code per type as in Swift, and no speed difference. I use generics mainly in shared code: a repository, a page wrapper, a cache, a retry decorator. In ordinary business functions, concrete types are clearer.

### Q2. What does this print, and what does a checker say?

```python
class Bag[T]:
    def __init__(self) -> None:
        self.items: list[T] = []


a = Bag[int]()
b = Bag[str]()
a.items.append("x")
print(type(a) is type(b), a.items)
```

```text
True ['x']
```

Both objects have the same class, `Bag`, because type arguments are erased. So the first value is `True`. Appending a string to a `Bag[int]` works at run time.

A checker reports the `append` line, since `a.items` is `list[int]`. So generics protect me only if a checker runs. If I need real checks, for example on data from a request, I use a Pydantic model or an explicit `isinstance` test.

### Q3. What is the difference between a bound and constraints?

A **bound**, `[T: Animal]`, means "Animal or any subtype". `T` keeps the exact subtype, so if I pass a `Dog` I get a `Dog` back. Inside the function I can use everything that `Animal` offers.

**Constraints**, `[T: (str, bytes)]`, mean "exactly one of these". The classic use is a function that joins two values: both must be `str` or both `bytes`. With a union, `str | bytes`, the checker would allow one of each, and `+` would then fail.

In practice I use a bound nearly every time, and often the bound is a `Protocol`, so I ask for a capability and not for a base class. Constraints are rare outside low-level text and number code.

### Q4. Why can't I pass `list[Dog]` where `list[Animal]` is expected?

Because a list can be changed. If it were allowed, the function could append a `Cat` to it, since a cat is an animal. The caller would then have a `list[Dog]` that contains a cat, and `dog.bark()` would crash. So `list` is **invariant**: the types must match exactly.

The fix depends on what the function does. If it only reads, I change the parameter to `Sequence[Animal]` or `Iterable[Animal]`. They can't be modified through that type, so they are covariant and accept `list[Dog]`. If it must return the same type, I use a bounded type variable. If it really adds animals, the caller should create a `list[Animal]` from the start.

I don't cast. The error is pointing at a real design question.

### Q5. Explain covariance and contravariance with an example that isn't a list.

Take a producer and a consumer. A function that returns a `Dog` can be used wherever one returning an `Animal` is needed. Reading is safe, and the direction is the same as the types. That is **covariance**.

A consumer goes the other way. If an event system needs a handler for `OrderPaid` events, a handler that accepts any `Event` is fine, because it can handle more than required. A handler for only `OrderPaid` isn't good enough where any `Event` may arrive. The direction is reversed. That is **contravariance**.

So for `Callable`, parameters are contravariant and the return type is covariant. If a type both takes in and gives out `T`, only an exact match is safe, and it is invariant.

### Q6. What is wrong with this code?

```python
class Repository[M]:
    def create(self, **fields: object) -> M:
        return M(**fields)
```

`M` is only a placeholder for the checker. At run time it is a `TypeVar` object, not the class `User`, so calling it fails with `TypeError: 'typing.TypeVar' object is not callable`. mypy also rejects it.

The fix is to pass the class as a value: `def __init__(self, model: type[M])`, store it, and call `self.model(**fields)`. `type[M]` connects the class object with the instance type, so `Repository(User)` is inferred as `Repository[User]`.

Some libraries read the argument from the subclass's `__orig_bases__` to avoid passing it. That works, but it is clever code. I would rather pass the class: one extra argument, and everybody understands it.

### Q7. When do you use `Self`?

When a method returns the same object or a new object of the same class, and I want subclasses to keep their own type. The usual cases are builder methods that `return self`, `__enter__` of a context manager, and alternative constructors such as `from_dict` written as a `classmethod`.

If I wrote the class name instead, then `OrderQuery().where(...)` would have type `Query`, and the subclass's methods would disappear from the checker's view.

One mistake to avoid: in a method annotated `-> Self` I must not `return Query()`. That creates the base class even when called on a subclass, so the checker reports it. I write `type(self)()` or `cls()`.

### Q8. How do you type a decorator so that callers keep their parameter types?

With a `ParamSpec`. The decorator is `def timed[**P, R](func: Callable[P, R]) -> Callable[P, R]`, and the inner function takes `*args: P.args, **kwargs: P.kwargs`. `P` captures the complete parameter list with names and defaults, and `R` the return type.

Before that, people wrote `Callable[..., Any]`. It works at run time, but every decorated function becomes unchecked. In a service where all handlers have a decorator, that quietly removes checking from the most important functions. mypy's `disallow_any_decorated` can show where this happens.

For a decorator that supplies the first argument I use `Concatenate`. For async functions, `R` is wrapped in an awaitable: `Callable[P, Awaitable[R]]`, and the wrapper is an `async def`.

### Q9. How does Python know if my generic class is covariant?

With the 3.12 syntax the checker infers it from use. If `T` appears only in return types and private attributes, the class is covariant. If it appears only in parameters, contravariant. If both, or if there is a public attribute of type `T` that can be reassigned, invariant.

With the old `TypeVar`, I declare it: `TypeVar("T_co", covariant=True)`. The names `T_co` and `T_contra` in library code are a convention for this.

It becomes a design tool. If I want `Page[Dog]` to be accepted as `Page[Animal]`, I make the page read-only: the items live in a private attribute, and a property returns them as `tuple[T, ...]`. The private attribute must be a tuple too: a private `list[T]` makes the class invariant for mypy, pyright and ty. A frozen dataclass is less clear: for Python 3.13 mypy accepts it as covariant, but pyright and ty don't, because of its generated `__replace__` method.

### Q10. A bound with a base class, or a Protocol?

I choose a base class when the types really share an implementation or identity, such as `M: Base` for SQLAlchemy models, where the function needs a mapped class.

I choose a `Protocol` when I need only a capability, such as "has a `cents` value" or "can be compared". Then a dataclass, a Pydantic model and an ORM model all fit, with no shared parent. It also keeps modules apart: the function doesn't import the domain classes.

One detail matters. In a protocol I declare attributes as read-only properties unless I write to them. A plain `id: int` promises that the attribute can be assigned, so frozen dataclasses don't match.

### Q11. Generic functions or overloads: how do you decide?

I look at how the result depends on the input. If the relationship is "same type in, same type out", or "a list of T gives a T", one type variable says it exactly. That is a generic.

If the result changes in a way that a type variable can't express, I need `@overload`. Examples: `get(key)` returns `str | None`, but `get(key, default)` returns `str`. Or a flag `as_json: Literal[True]` that changes the return type.

If I need many overloads, I take it as a sign that the function does too many things. Two functions with clear names are usually better than six overloads, for the checker and for readers.

### Q12. Your team has a `BaseRepository[T]` with 25 methods, and people keep adding more. What do you do?

This is a design problem that generics made comfortable. A generic base is good for the small part that is truly the same for all models: get by id, add, delete. The rest is usually specific, and putting it in the base gives every model operations it shouldn't have, such as deleting ledger entries.

I would keep three or four methods in the base and move the others to specific repositories with names from the domain, such as `overdue_invoices()`. Where only some models need something, like soft delete, I'd use a small mixin with a protocol bound.

I would do it gradually: find callers through the type checker, move one method at a time, and agree in review that the base takes no new methods without a second real use. The type parameter should describe a relationship, not collect features.

> [!SENIOR]
> Generic code has a cost: harder error messages, slower reading and fewer people who dare to change it. A senior answer says when **not** to use a generic. Two concrete functions are often better than one clever one.

### Q13. You maintain a shared library used by services on Python 3.11 and 3.14. How do you write generics?

I write for the oldest supported version. `class Repo[T]:` is a syntax error on 3.11, and a syntax error can't be hidden behind an `if`. So the library uses `TypeVar` and `Generic`, and takes newer features from `typing_extensions`, which provides backports, for example of type parameter defaults.

I set the checker's target version to 3.11 and run tests on every supported version, so new syntax can't slip in.

Python 3.11 only gets security fixes, so I also plan the end of support: announce it, release a major version that needs 3.12 or later, and keep the old line for critical fixes for a fixed period. Ruff's `UP` rules (`UP046` and `UP047`) can then convert most of the old generic syntax automatically.

## Problem solving

### Problem 1: A typed event bus

Write an `EventBus`. `subscribe(EventType, handler)` registers a handler and `publish(event)` calls every handler for that event's type. The checker must reject a handler with the wrong event type. A handler for the base class `Event` may be registered for any event.

#### Solution

A type variable connects the event class and the handler's parameter. `Callable` is contravariant in its parameters, so a handler for `Event` is accepted for `OrderPaid` with no extra work.

```python
from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any


class Event: ...


@dataclass(frozen=True)
class OrderPaid(Event):
    order_id: int


@dataclass(frozen=True)
class UserJoined(Event):
    name: str


class EventBus:
    def __init__(self) -> None:
        self._handlers: dict[type[Event], list[Callable[[Any], None]]]
        self._handlers = defaultdict(list)

    def subscribe[E: Event](self, kind: type[E], handler: Callable[[E], None]) -> None:
        self._handlers[kind].append(handler)

    def publish(self, event: Event) -> None:
        for handler in self._handlers[type(event)]:
            handler(event)
```

```python
def send_receipt(event: OrderPaid) -> None:
    print(f"receipt for {event.order_id}")


def audit(event: Event) -> None:
    print(f"audit {type(event).__name__}")


bus = EventBus()
bus.subscribe(OrderPaid, send_receipt)
bus.subscribe(OrderPaid, audit)
bus.subscribe(UserJoined, audit)
bus.publish(OrderPaid(7))
bus.publish(UserJoined("Bo"))
```

```text
receipt for 7
audit OrderPaid
audit UserJoined
```

`bus.subscribe(UserJoined, send_receipt)` is rejected by the checker. The dictionary itself uses `Any`, because one dictionary can't express "the value's type depends on the key". That is an honest use of `Any`: it is private, small and guarded by a typed public method.

Follow-up questions: should a handler for `Event` receive all events automatically (loop over `type(event).__mro__`), and what happens when one handler raises (catch and log per handler, or stop)?

### Problem 2: Fix the signature

This helper gives mypy errors for callers and loses types. Improve the signature without changing the body.

```python
def index_by(items: list[object], key) -> dict:
    return {key(item): item for item in items}
```

#### Solution

`list[object]` rejects `list[User]`, because lists are invariant. `key` is untyped, and the bare `dict` returns `Any` values. The function only loops, so it should accept `Iterable`. Two type variables describe the relationship.

```python
from collections.abc import Callable, Hashable, Iterable


def index_by[T, K: Hashable](items: Iterable[T], key: Callable[[T], K]) -> dict[K, T]:
    return {key(item): item for item in items}


by_length = index_by(["tea", "milk"], key=len)
print(by_length)  # -> {3: 'tea', 4: 'milk'}
```

The checker infers `dict[int, str]`. `K: Hashable` documents that a dictionary key must be hashable. A good candidate also asks what should happen with duplicate keys: here the last item wins silently, which may hide a data problem.

## Recap

- A type variable connects places in a signature. If it appears once, you don't need it.
- `[T: Base]` is a bound and keeps the exact subtype. `[T: (A, B)]` means exactly one of them.
- Type arguments are erased. Pass `type[T]` when you need the class at run time.
- `Self` keeps the subclass type in builders and alternative constructors.
- Read-only containers are covariant, mutable ones are invariant, callback parameters are contravariant.
- Fix "list is invariant" with `Sequence` or `Mapping` for reading, or a bounded type variable. Not with `Any`.
- `**P` keeps a decorated function's signature. `Concatenate` adds or removes a first argument.
- Keep generic base classes small. Specific methods belong in specific classes.
