---
title: Python for Swift, Kotlin and Dart Engineers
summary: "A concept map from Swift, Kotlin and Dart to Python, the change from one user's app to a server with many users, and the habits that cause bugs on the way."
level: core
tags: [python, swift, kotlin, dart, concept-map]
checked: 2026-12-23
---

## Overview

You already know most of what Python needs: functions, classes, closures, generics, async code, tests and clean architecture. What changes is smaller than it looks, but it is in exactly the places interviewers ask about.

There are two separate moves here, and it helps to keep them apart:

1. **A new language.** Python checks far less before the program runs, and shares objects far more freely than Swift does.
2. **A new kind of program.** An app serves one person on one device. A server process serves many people at the same time, and runs for weeks.

The second move is the bigger one. Most mistakes of mobile engineers on the backend are not syntax mistakes. They are app habits in a server.

This page gives you the map. Every row has its own topic later in the track, so don't try to memorise it. Read it once now, and again after two weeks.

## The five shifts

### 1. Types are written down, not enforced

In Swift, Kotlin and Dart the compiler stops you. In Python, a type hint is a note for the editor and for a separate checker. The running program ignores it.

```python
def double(value: int) -> int:
    return value * 2


print(double(21))        # -> 42
print(double("ab"))      # -> abab
```

Nothing complained about the second call. A type checker such as mypy or ty would. So a professional Python project runs three things that the compiler did for you before: a **type checker**, a **linter** and more **tests**.

Data from outside is different. There you want a real check at run time, and Pydantic does it. The rule: *trust hints inside, validate at the edges*.

### 2. Every variable is a reference

Swift copies structs, arrays and dictionaries when you assign them. Python never copies on assignment. A variable is a name attached to an object, and two names can point at the same one.

```python
first = ["tea", "bread"]
second = first           # no copy: the same list
second.append("milk")
print(first)             # -> ['tea', 'bread', 'milk']

third = first.copy()     # a real copy
third.append("eggs")
print(len(first))        # -> 3
```

This is how Dart and Kotlin lists behave too, so it is the Swift reflex that bites here.

### 3. Errors appear when the line runs

There is no compile step that catches a wrong name or a missing argument. A typo in an error handler that nobody tested waits quietly until the first error in production.

That is why Python teams value short feedback loops: checks on save, tests in CI, and code paths that are easy to run.

### 4. Many users, one process

Your app has one user. Your server has hundreds of requests in progress **inside the same process**, and they all see the same global variables. There is no "current user" and no "current screen".

### 5. Many processes, no shared memory

In production you run several copies of the process, on several machines. A dictionary in one of them is invisible to the others, and disappears at every deploy. So a server process should be **stateless**: anything that matters lives in Postgres, Redis or a file store.

> [!SENIOR]
> If you say only one thing about the move from mobile to backend, say this: "On the device I protect one user's experience from a slow network. On the server I protect shared data from many users acting at once." It shows you understood what the job is, not just the syntax.

## Concept map: the language

### Everyday syntax

| You know | Python | Watch out |
| --- | --- | --- |
| `let`, `val`, `final` | just assign; `Final` for the checker | nothing stops reassignment |
| `{ }` blocks | indentation, 4 spaces | don't mix tabs and spaces |
| `a ?? b`, `a ?: b` | `a if a is not None else b` | `a or b` also replaces `0` and `""` |
| `a?.name` | an explicit `if a is not None` | no such operator |
| `&&`, `\|\|`, `!` | `and`, `or`, `not` | |
| `"Hi \(name)"`, `"Hi $name"` | `f"Hi {name}"` | needs the `f` |
| `===`, `identical()` | `is` | use only for `None` and identity |
| `switch`, `when` | `match` | not exhaustive at run time |
| `map`, `filter` | comprehensions | `[x * 2 for x in xs if x > 0]` |

### Numbers

| Expression | Python | Others |
| --- | --- | --- |
| `7 / 2` | `3.5` | Swift and Kotlin give `3`, Dart `3.5` |
| `7 // 2` | `3` | Dart writes `7 ~/ 2` |
| `-7 // 2` | `-4` (rounds down) | Swift, Kotlin and Dart go towards zero: `-3` |
| `-7 % 3` | `2` | Swift and Kotlin `-1`, Dart `2` |
| `2 ** 100` | exact, integers have no limit | On overflow, Swift crashes and Kotlin wraps around |

### Types and data

| You know | Python |
| --- | --- |
| `String?` | `str \| None` |
| `struct`, `data class` | `@dataclass(frozen=True, slots=True)` |
| `Codable`, `json_serializable` | Pydantic `BaseModel` |
| `enum` with plain cases | `Enum` or `StrEnum` |
| `enum` with associated values, `sealed class` | a union of dataclasses plus `match` |
| `protocol`, `interface` | `typing.Protocol`, or an abstract base class |
| `extension` | a plain function in a module |
| computed property, getter | `@property` |
| `private` | a leading underscore, by agreement only |
| generics `<T>` | `class Repo[T]:`, `def first[T](...)` |

The enum with associated values deserves an example, because you will miss it. Each case becomes a small dataclass, and the type is their union.

```python
from dataclasses import dataclass
from typing import assert_never


@dataclass(frozen=True, slots=True)
class Paid:
    amount: int


@dataclass(frozen=True, slots=True)
class Failed:
    reason: str


type PaymentResult = Paid | Failed


def describe(result: PaymentResult) -> str:
    match result:
        case Paid(amount):
            return f"paid {amount}"
        case Failed(reason):
            return f"failed: {reason}"
        case _:
            assert_never(result)


print(describe(Paid(500)))             # -> paid 500
print(describe(Failed("no funds")))    # -> failed: no funds
```

`assert_never` gives you back the exhaustiveness check: if someone adds a third case, the type checker reports this line.

### Protocols without declaring them

In Swift a type must say that it conforms. In Python it is enough to have the right methods. This is called **structural typing**, or duck typing when no type hints are involved.

```python
from typing import Protocol


class Notifier(Protocol):
    def send(self, text: str) -> str: ...


class SmsNotifier:                     # does not mention Notifier
    def send(self, text: str) -> str:
        return f"sms: {text}"


def welcome(notifier: Notifier) -> str:
    return notifier.send("welcome")


print(welcome(SmsNotifier()))          # -> sms: welcome
```

You can write the protocol where it is **used**, even for a class from a library that you cannot change.

### Functions and closures

| You know | Python |
| --- | --- |
| argument labels, named parameters | most parameters can be passed by name; `*` makes it required |
| overloading by type | not available: default values, or a second name |
| `{ x in x + 1 }`, `(x) => x + 1` | `lambda x: x + 1`, one expression only |
| trailing closure | define a small `def` and pass it |
| `defer`, `use { }` | `with` block, or `try` / `finally` |
| property wrapper, `by lazy` | decorator, descriptor, `cached_property` |
| `[weak self]` | rarely needed: a garbage collector finds cycles |

One closure rule differs from all three languages. A Python loop has **one** variable for all rounds, so closures made in the loop share it.

```python
wrong = [lambda: n for n in range(3)]
print([f() for f in wrong])            # -> [2, 2, 2]

right = [lambda n=n: n for n in range(3)]
print([f() for f in right])            # -> [0, 1, 2]
```

### Errors

| You know | Python |
| --- | --- |
| `throw`, `throws` | `raise`; the signature does not show it |
| `do / catch`, `try / catch` | `try / except` |
| `try?` | `try / except` with the exact exception |
| `Result<T, E>` | rare; exceptions are the normal way |
| `fatalError`, `precondition` | raise an exception; `assert` can be switched off |

Python programmers use exceptions for ordinary cases, such as a missing key. "Try it and handle the failure" is considered normal style, not bad style.

## Concept map: memory and concurrency

| You know | Python | Key difference |
| --- | --- | --- |
| ARC | reference counting **plus** a cycle collector | cycles are cleaned up, a bit later |
| Dart or JVM garbage collector | same idea for cycles only | most objects die at once |
| Swift `Task`, Kotlin `launch` | `asyncio.create_task` | keep a reference to it |
| `async let`, `coroutineScope` | `asyncio.TaskGroup` | same structured idea |
| Dart isolate | a process | separate memory, messages are copied |
| `Dispatchers.IO` | `asyncio.to_thread` | for blocking calls |
| `actor` | no direct equivalent | asyncio lock, or a database lock |
| `Sendable` checks | none | the compiler will not warn you |

### Calling an async function does not start it

This is the difference that costs the most debugging time.

| Language | What `fetch()` without `await` does |
| --- | --- |
| Swift | Does not compile |
| Kotlin | Not callable outside a coroutine; inside, it runs and waits |
| Dart | Runs until its first `await`, continues later |
| Python | **Nothing runs.** You get a coroutine object and later a warning |

```python
import asyncio


async def save() -> str:
    return "saved"


async def main() -> None:
    result = save()                    # forgot await
    print(type(result).__name__)       # -> coroutine
    print(await result)                # -> saved


asyncio.run(main())
```

### The GIL in three sentences

In the default Python build, only one thread runs Python code at a time, because of a lock called the **GIL**. Threads still help when they wait for the network or the disk, and they do not help with pure Python calculation. For that you use several processes, which is also how web servers use all CPU cores.

## Concept map: tools

| You know | Python |
| --- | --- |
| Swift Package Manager, Gradle, pub | uv (or pip, Poetry) |
| `Package.swift`, `pubspec.yaml` | `pyproject.toml` |
| `Package.resolved`, `pubspec.lock` | `uv.lock` |
| Xcode toolchain, FVM | a virtual environment for each project |
| SwiftLint, ktlint, `dart format` | Ruff, for both linting and formatting |
| Compiler, `dart analyze` | mypy, pyright or ty |
| XCTest, JUnit, `flutter_test` | pytest |
| Hot reload | `uvicorn --reload`: restarts the process, state is lost |
| Core Data, Room, Drift | SQLAlchemy, with Alembic for migrations |
| URLSession, Retrofit, Dio | HTTPX |
| Fastlane, TestFlight | CI pipeline, container image, staging server |

The **virtual environment** is the one that confuses people at first. It is a folder (`.venv`) with its own set of packages for this project. If an import fails although you installed the package, you are almost always running Python from a different environment.

## From an app to a server

### The life of a process

```mermaid
flowchart TD
  A["Start: read config, open pools"] --> B["Ready: health check passes"]
  B --> C["Serve many requests at once"]
  C --> D["SIGTERM: stop taking new ones"]
  D --> E["Finish running requests, close pools"]
```

| Question | Mobile app | Server process |
| --- | --- | --- |
| Who uses it? | One person | Everyone, at the same time |
| How long does it live? | Minutes, then suspended | Days or weeks |
| What must never block? | The main thread | The event loop, if you use async |
| Where is the state? | Memory and a local database | Postgres and Redis, never memory |
| What does a leak do? | Rarely matters | Kills the process after some days |
| How do you ship a fix? | Store review, users update slowly | Deploy in minutes, for all users |
| Who can call you? | Your own UI | Anyone on the internet |

There is **no main thread** in the UI sense. Nothing draws, so nothing needs to come "back to main". The closest thing is the event loop of an async server. Blocking it does not freeze one screen: it freezes every user of that process.

### Why a "current user" singleton is dangerous

In an app, `Session.shared.currentUser` is fine. Here is the same idea on a server, with two requests that overlap by a few milliseconds.

```python
import asyncio

current_user = ""                      # an app habit


async def handle_request(user: str, db_time: float) -> str:
    global current_user
    current_user = user
    await asyncio.sleep(db_time)       # load something from the database
    return f"{user} sees the orders of {current_user}"


async def main() -> None:
    answers = await asyncio.gather(
        handle_request("amina", 0.02),
        handle_request("omar", 0.01),
    )
    print("\n".join(answers))


asyncio.run(main())
```

```text
amina sees the orders of omar
omar sees the orders of omar
```

This is a data leak, and it never appears when you test alone. Pass the user as an argument. In FastAPI, that is what dependencies are for: each request gets its own values.

### The two views of an API

You know the left column well. The right column is the new job.

| Topic | Client view | Server view |
| --- | --- | --- |
| Input | I send correct JSON | Any input is possible: validate all of it |
| Hidden button | The user can't do this | Anyone can call the endpoint: check permission |
| Timeout | I retry | The first try may have worked: be idempotent |
| Token | Store it in the Keychain or Keystore | Verify signature, expiry and owner each time |
| List | Load more on scroll | Stable order, a limit, an index |
| Error | Show a friendly message | A clear code, no internal details, a log entry |
| Old version | "Please update" | Old apps call me for years |
| Double tap | Disable the button | A unique constraint in the database |

Your client experience is a real advantage in the interview. You know what a bad API feels like: no error codes, no pagination, a field that changes type. Few backend candidates can say that from daily work.

### The same feature, two languages

First the Swift you could write today, then the Python.

```swift
struct CartItem { let name: String; let price: Int; let quantity: Int }

func total(_ items: [CartItem], voucher: Int?) throws -> Int {
    guard !items.isEmpty else { throw CartError.empty }
    let sum = items.reduce(0) { $0 + $1.price * $1.quantity }
    return max(0, sum - (voucher ?? 0))
}
```

```python
from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class CartItem:
    name: str
    price: int
    quantity: int


class EmptyCartError(Exception):
    pass


def total(items: list[CartItem], voucher: int | None = None) -> int:
    if not items:
        raise EmptyCartError
    subtotal = sum(item.price * item.quantity for item in items)
    return max(0, subtotal - (voucher or 0))


print(total([CartItem("tea", 300, 2), CartItem("mug", 900, 1)], voucher=500))  # -> 1000
```

`guard` becomes an early `if`. `reduce` becomes `sum` over a generator expression, because Python has a built-in for the common case. Here `voucher or 0` is safe, since `None` and `0` mean the same thing. `throws` disappears from the signature, so the docstring or a test must tell readers about it.

## Pitfalls and interview traps

> [!TRAP]
> **Writing Swift in Python.** A protocol, a factory and a class for something that one function does. Python modules are already namespaces and functions are objects. Start with a function, and add a class when there is state to hold.

> [!TRAP]
> **Mutable default arguments.** `def add(item, items=[])` creates the list once, when the function is defined, and all calls share it. Swift, Kotlin and Dart do not behave this way. Use `None` as the default and create the list inside.

> [!TRAP]
> **Truthiness instead of a None check.** `if discount:` is false for `None` and also for `0`. If zero is a valid value, write `if discount is not None:`.

> [!TRAP]
> **Caching in a module-level dictionary.** It works on your laptop with one process. With four workers, users see old or new data depending on which worker answers, and the dictionary grows until the process dies.

> [!TRAP]
> **Trusting the app.** "The app never sends a negative amount" is not a protection. The server must check every value and every permission, even when you wrote both sides.

> [!TRAP]
> **"Python is slow, so the backend will be slow."** Most requests spend their time waiting for the database. A missing index costs far more than the language does. Measure before you blame Python.

## Interview questions

### Q1. You come from Swift and Dart. What was the biggest change in Python?

The language itself was quick to pick up. The bigger change was when I find out about mistakes. The Swift compiler catches a missing case or an optional that I forgot. Python finds it when the line runs. So I moved that safety into tools: strict type checking, Ruff, tests in CI, and Pydantic for all input.

The second change was the kind of program. A server has many users inside one process, and several processes that share nothing. So I stopped keeping state in memory, and I think about two requests that change the same row at the same time. That question almost never came up on a phone.

### Q2. Python is dynamically typed. Is it weakly typed too?

No. Python is dynamically but **strongly** typed. Dynamic means that types belong to objects and are checked while the program runs: the same name can point to a number now and a string later. Strong means that Python does not silently convert unrelated types. `"3" + 4` raises a `TypeError`, where JavaScript would give `"34"`.

Type hints add a static layer on top. They are optional, checked by a separate tool, and ignored at run time, except by libraries that read them, such as Pydantic and FastAPI.

### Q3. How do you handle optional values without `?.` and `??`?

A value that may be missing is typed `User | None`. The type checker then forces me to test it before I use it: after `if user is None: return`, it knows that `user` is a `User`. That is Swift's `guard let` in other words.

For a default I write `x if x is not None else default`. I use the short form `x or default` only when empty values should be replaced too, because `0`, `""` and an empty list are all falsy.

The important part is the culture: a codebase without a type checker has no protection here, and `'NoneType' object has no attribute ...` is one of the most common production errors in Python.

### Q4. What does this print?

```python
def add_tag(tag, tags=[]):
    tags.append(tag)
    return tags


print(add_tag("new"))
print(add_tag("sale"))
```

```text
['new']
['new', 'sale']
```

Default values are created once, when Python runs the `def` line, not at each call. So both calls use the same list. In Dart a default must be a constant, and in Swift and Kotlin it is evaluated at each call, so this bug is new for people from mobile.

The fix is `tags: list[str] | None = None`, and then `tags = [] if tags is None else tags` inside. Ruff can report this pattern automatically.

### Q5. Swift has structs. How do you get value semantics in Python?

Not fully, because assignment never copies. What I can get is immutability, which gives most of the same benefit. A `@dataclass(frozen=True)` can't be changed after creation, is compared by its values, and can be used as a dictionary key. To "change" it I create a new one with `dataclasses.replace`.

The limit is that frozen is shallow. A frozen dataclass that holds a list still has a list that others can change, so I use tuples inside. For shared mutable data I copy on purpose at the boundary: `list(items)`, or `copy.deepcopy` for nested data. I use deep copies rarely, because they are slow.

### Q6. How does memory management compare to ARC?

The base is the same. Each object has a reference count, and when it reaches zero the object is freed at once. The difference is cycles. In Swift, two objects that hold each other leak, so I use `weak`. CPython has an extra collector that runs from time to time and frees unreachable cycles, so I almost never write weak references.

Leaks still happen, but in another form: a global dictionary, an unbounded cache or a list of listeners that only grows. On a phone the user closes the app. A server process runs for weeks, so a small leak per request matters. I limit caches and watch memory as a metric.

### Q7. What is wrong with this code?

```python
@app.post("/orders")
async def create_order(data: OrderIn, orders: Annotated[OrderService, Depends()]):
    orders.create(data)               # an async method
    return {"status": "created"}
```

The `await` is missing. In Python, calling an async method only creates a coroutine object. Nothing is saved, but the client gets "created". The only sign is a warning in the log: `coroutine 'OrderService.create' was never awaited`.

A Swift compiler would refuse this. In Dart the method would at least start. In Python I need tools: mypy, pyright and ty all report an unused coroutine. They stay quiet if the result is assigned to a variable, so I also want a test that reads the order back from the database and doesn't only check the status code.

### Q8. Which thread is the "main thread" of a Python server?

There is no UI, so nothing has to return to a main thread. Technically the process has one, and in an async server it usually runs the event loop. All `async def` handlers of that process take turns on it.

The familiar rule is still useful in a new form: do not block it. On a phone, blocking the main thread freezes one person's screen. On a server it stops every request in that process. Plain `def` endpoints in FastAPI run in worker threads instead, so blocking code is acceptable there.

### Q9. Why can't you keep state in a global variable on the server?

Three reasons. First, all requests in the process share it, so one user's data can reach another user. Second, there are several processes and machines, and each has its own copy, so users see different answers depending on where the request lands. Third, it is lost at every deploy or crash.

Some things are fine as globals: configuration that never changes, and pools that are built to be shared, such as the database engine or an HTTP client. The test is simple: is it read-only or designed for sharing? If not, it goes to Postgres or Redis, or into a parameter.

### Q10. How does your mobile experience help you as a backend engineer?

I have been the customer of many APIs. I know that networks fail halfway, so I design writes with idempotency keys. I know that old app versions stay in use for years, so I add fields and never change the meaning of an existing one. I think about battery and round trips, so I offer one useful response instead of five small ones, and small pages.

I also bring general senior skills: architecture, concurrency, reviews, releases, incidents.

I am honest about what is newer to me, such as deep Postgres tuning, and I explain how I close that gap: I read query plans for my own endpoints, and ask for review from people who know more.

> [!SENIOR]
> Don't present yourself as a beginner, and don't pretend to have ten years of backend. "Senior engineer, newer in this stack, and here is how I reduce the risk" is a strong and believable position.

### Q11. A field in an API response must change its type. How do you roll that out?

I assume that old apps in the store will call us for a long time, and that I can't force everyone to update. So I never change the existing field in place. An old app that decodes a number would fail on a string, perhaps with a crash on start.

I add a new field next to the old one, and fill both. New app versions read the new one. I measure how much traffic still comes from versions that need the old field, for example from a version header. When it is low enough for the business, I remove it, or keep it if it costs nothing.

If the whole contract changes, I use a new version of the endpoint. In both cases the server change ships first.

### Q12. Your team wants to write the backend in Swift or Dart, because everyone knows it. What do you say?

It is a fair idea: one language, shared models, no learning cost. I would compare it with the full cost of owning the service. How mature are the database tools, monitoring, cloud SDKs and authentication libraries? Can we hire for it? Who has run it in production at 3 a.m.?

Python has a very large ecosystem for web, data and machine learning, and many engineers know it. Shared models matter less than they seem, because we can generate clients from the OpenAPI file.

For a small internal tool, the familiar language could be right. For a core product, I would choose the platform with the lower risk over five years, and budget time for training. I would test my opinion with a two-week prototype, not a debate.

### Q13. How do you keep quality high in a team that is new to Python?

I put the rules into tools, so reviews can be about design. One project template with uv, Ruff, a strict type checker and pytest, all running in CI from the first day. Pydantic at every edge. A short list of agreements: `def` or `async def`, where transactions start, how errors become HTTP answers.

Then I share knowledge on purpose: pair on the first features, collect the typical traps from reviews on one page, and let people present a bug they found.

The risk I watch most is app architecture copied into the server, with too many layers and state in singletons. I use one well-built feature as the example that everybody copies.

## Problem solving

### Problem 1: Find the app habits

A mobile developer wrote this first endpoint. It works on their laptop. Find four problems that come from app thinking.

```python
class OrderManager:
    shared = None

    def __init__(self):
        self.user = None
        self.cache = {}


OrderManager.shared = OrderManager()


@app.get("/orders/{order_id}")
async def get_order(order_id: int, user_id: int):
    manager = OrderManager.shared
    manager.user = user_id
    if order_id not in manager.cache:
        manager.cache[order_id] = await load_order(order_id)
    return manager.cache[order_id]
```

#### Solution

1. **A shared current user.** `manager.user` is overwritten by every request. While one request waits for the database, another changes it.
2. **Trust in the client.** `user_id` comes from the query string, so anyone can write any id. The user must come from a verified token.
3. **No ownership check.** Even with the right user, the code returns any order. It must check that the order belongs to the user, and answer 404 if not.
4. **A cache that is never cleaned and never correct.** It grows for weeks, each worker has a different copy, and an updated order stays old.

The fixed version is shorter, because the class disappears:

```python
@app.get("/orders/{order_id}")
async def get_order(
    order_id: int,
    user: Annotated[User, Depends(current_user)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> OrderOut:
    query = select(Order).where(Order.id == order_id, Order.user_id == user.id)
    order = await session.scalar(query)
    if order is None:
        raise HTTPException(status_code=404, detail="Order not found")
    return OrderOut.model_validate(order)
```

(`OrderOut` needs `from_attributes=True` so Pydantic can read the ORM object.) If this is ever too slow, add an index first, then Redis with an expiry time.

### Problem 2: Translate this Dart code

```dart
Future<Map<String, int>> countByCity(List<User> users) async {
  final result = <String, int>{};
  for (final user in users) {
    final city = user.address?.city ?? 'unknown';
    result[city] = (result[city] ?? 0) + 1;
  }
  return result;
}
```

Write it the way a Python developer would, not word by word.

#### Solution

```python
from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class Address:
    city: str | None


@dataclass(frozen=True, slots=True)
class User:
    address: Address | None


def city_of(user: User) -> str:
    if user.address is None or user.address.city is None:
        return "unknown"
    return user.address.city


def count_by_city(users: Iterable[User]) -> Counter[str]:
    return Counter(city_of(user) for user in users)


people = [User(Address("Oslo")), User(None), User(Address("Oslo"))]
print(dict(count_by_city(people)))     # -> {'Oslo': 2, 'unknown': 1}
```

Three choices to explain. It is a normal function, because nothing in it waits, and an `async def` would only force every caller to be async. Counting is already solved by `Counter` in the standard library. And the parameter is `Iterable`, so it also accepts a generator or a query result.

## Recap

- Two moves at once: a new language, and a program for many users instead of one.
- Type hints are not enforced. A type checker, Ruff, tests and Pydantic replace the compiler.
- Assignment never copies. Two names can share one list, and default values are created once.
- Protocols are structural: having the right methods is enough.
- Calling an async function runs nothing until you await it.
- Reference counting works like ARC, and an extra collector handles cycles. Growing global caches are the usual leak.
- No main thread, no current user, no shared memory between processes. Important state lives in Postgres or Redis.
- The server trusts no client: validate, check permission, check ownership.
- Old app versions keep calling you, so add fields and don't change existing ones.
- Your experience as an API client is a strength. Say so, and be honest about what is new.
