---
title: Behavioural Patterns
summary: "How objects share work and talk to each other: strategy, observer, command, state, chain of responsibility, template method, iterator, visitor and mediator, mostly with plain functions, dicts and enums."
level: advanced
tags: [python, design-patterns, strategy, observer, state-machine, command, event-bus]
checked: 2026-12-23
---

## Overview

**Behavioural** patterns answer the question "who does what, and who tells whom?". They organise decisions, steps and messages, so that a new rule doesn't mean editing a long `if` chain.

The classic book on patterns (1994) shows C++ and Smalltalk code, and gives almost every small behaviour its own class. In Python a function is an object: you can put it in a dict, a list or an argument. So many of these patterns become very small.

| Pattern | The problem | Usual Python form |
| --- | --- | --- |
| Strategy | Swap one algorithm | A function argument or a dict |
| Observer | React to something that happened | A list of callbacks |
| Command | Store or send an action | A frozen dataclass plus a handler |
| State | Rules depend on the current status | An `Enum` and a table |
| Chain of responsibility | Try several handlers in order | A list and a loop |
| Template method | Same steps, one differs | A base class or a hook function |
| Iterator | Hide how items are fetched | A generator |
| Visitor | Many operations on many types | `match` or `singledispatch` |

Interviewers use these to see if you can remove a growing `if/elif` block without adding ten classes. State machines and events are the most common follow-ups for backend roles.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** a strategy is the closure you pass to `sorted`. Listening to a Combine publisher, a Kotlin `Flow` or a Dart `Stream` is the observer pattern. OkHttp and Dio interceptors are a chain of responsibility. A BLoC or reducer that maps an event and a state to a new state is the state pattern in table form.

## The patterns, one by one

### Strategy: swap the algorithm

**The problem.** Delivery price depends on the method. An `if/elif` chain grows with every new method, and the same chain appears again in the estimate, the checkout and the refund.

**The Python way.** One function per rule, and a dict that maps a name to a function.

```python
from collections.abc import Callable
from decimal import Decimal

type Pricing = Callable[[Decimal], Decimal]      # weight -> price

def standard(kg: Decimal) -> Decimal:
    return Decimal("4") + kg

def express(kg: Decimal) -> Decimal:
    return Decimal("9") + kg * 2

PRICING: dict[str, Pricing] = {"standard": standard, "express": express}

def quote(method: str, kg: Decimal) -> Decimal:
    try:
        price = PRICING[method]
    except KeyError:
        raise ValueError(f"unknown method: {method}") from None
    return price(kg)

print(quote("express", Decimal("1.5")))  # -> 12.0
```

**Textbook form.** An abstract `PricingStrategy` with one method and a class per rule. Use classes when a strategy has settings or two related methods. A frozen dataclass with fields such as `base` and `per_kg` is often enough.

**When not to use it.** Two branches that never change are fine as an `if`. And if the rules differ only in numbers, store the numbers in a table, not the functions.

### Observer: tell others that something happened

**The problem.** When an order is paid, you must send a receipt, update statistics and notify the warehouse. If `pay_order` calls all three, it depends on all three.

**The Python way.** Interested code registers a function. The publisher calls every registered function and doesn't know what they do. A small object that keeps the lists is called an **event bus**.

```python
import logging
from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass

@dataclass(frozen=True)
class OrderPaid:
    order_id: int

class EventBus:
    def __init__(self) -> None:
        self._handlers: dict[type, list[Callable]] = defaultdict(list)

    def subscribe(self, event_type: type, handler: Callable) -> None:
        self._handlers[event_type].append(handler)

    def publish(self, event: object) -> None:
        for handler in list(self._handlers[type(event)]):   # a copy
            try:
                handler(event)
            except Exception:
                logging.exception("handler failed for %r", event)
```

```python
def broken_stats(event: OrderPaid) -> None:
    raise RuntimeError("stats are down")

bus = EventBus()
bus.subscribe(OrderPaid, broken_stats)
bus.subscribe(OrderPaid, lambda e: print("receipt for", e.order_id))
bus.publish(OrderPaid(7))  # -> receipt for 7
```

One broken handler must not stop the others, so each call has its own `try`. The copy of the list protects the loop when a handler unsubscribes itself.

> [!WARNING]
> This bus lives in one process and one memory. If the process dies after the commit and before a handler runs, that work is lost. Use it for things you can afford to lose. For the rest, use a queue with an outbox, covered in the Messaging, Events and the Outbox topic.

**When not to use it.** When the step is part of the operation. If an order without a stock reservation is wrong, call `reserve_stock()` directly. Events are for reactions, not for requirements.

### Command: turn an action into data

**The problem.** You want to run something later, in another process, or again after a failure. A function call can't be stored in a queue. A description of the call can.

**The Python way.** A frozen dataclass holds the parameters. A separate handler does the work.

```python
import json
from dataclasses import asdict, dataclass

@dataclass(frozen=True)
class SendReceipt:
    order_id: int
    email: str

def send_receipt(cmd: SendReceipt) -> None:
    print(f"receipt {cmd.order_id} to {cmd.email}")

REGISTRY = {"send_receipt": (SendReceipt, send_receipt)}

def encode(name: str, cmd: object) -> str:            # web process
    return json.dumps({"name": name, "args": asdict(cmd)})

def execute(message: str) -> None:                    # worker process
    data = json.loads(message)
    command_type, handler = REGISTRY[data["name"]]
    handler(command_type(**data["args"]))

execute(encode("send_receipt", SendReceipt(7, "sam@example.com")))
# -> receipt 7 to sam@example.com
```

This is the core of every job queue. Celery and similar tools send the task's name and arguments, never the code.

**Textbook form.** A `Command` object with `execute()` and often `undo()`. Undo is common in editors. On a server you usually write a second command that compensates, such as a refund.

**When not to use it.** For a direct call in the same request. `create_order(data)` is clearer than building a command and passing it to a dispatcher that finds the one handler.

### State: rules that depend on the status

**The problem.** An order may be shipped only if it is paid, and cancelled only before shipping. Those checks spread over many endpoints, and one of them forgets a case.

**The Python way.** Put the statuses in an `Enum`, and put **all** allowed moves in one table.

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> paid
  pending --> cancelled
  paid --> shipped
  paid --> cancelled
  shipped --> [*]
  cancelled --> [*]
```

```python
from enum import StrEnum

class Status(StrEnum):
    PENDING = "pending"
    PAID = "paid"
    SHIPPED = "shipped"
    CANCELLED = "cancelled"

ALLOWED: dict[Status, set[Status]] = {
    Status.PENDING: {Status.PAID, Status.CANCELLED},
    Status.PAID: {Status.SHIPPED, Status.CANCELLED},
    Status.SHIPPED: set(),
    Status.CANCELLED: set(),
}

class InvalidTransition(Exception): ...

def move(current: Status, new: Status) -> Status:
    if new not in ALLOWED[current]:
        raise InvalidTransition(f"{current} -> {new}")
    return new

print(move(Status.PAID, Status.SHIPPED))  # -> shipped
try:
    move(Status.SHIPPED, Status.CANCELLED)
except InvalidTransition as error:
    print(error)                          # -> shipped -> cancelled
```

The table is easy to read, to test and to show to a product manager.

**Textbook form.** One class per state, each with methods such as `pay()` and `ship()`, and the order passes calls to its current state object. Choose it when each state has a lot of its own *behaviour*, for example a protocol connection. When states only have rules, a table is better.

**When not to use it.** For a single yes/no fact. But if you see `is_paid`, `is_shipped` and `is_cancelled` on one model, change them to one status. Three booleans allow eight combinations, and most are nonsense.

### Chain of responsibility: ask each handler in turn

**The problem.** A payment must pass several checks. Some apply only to certain countries, and the order matters because one of them is slow.

**The Python way.** Each check is a function that returns an answer or `None`, meaning "not my case". A loop stops at the first answer.

```python
from collections.abc import Callable

type Check = Callable[[dict], str | None]

def too_large(payment: dict) -> str | None:
    return "over the limit" if payment["amount"] > 1000 else None

def blocked_country(payment: dict) -> str | None:
    return "country blocked" if payment["country"] == "XX" else None

CHECKS: list[Check] = [too_large, blocked_country]    # cheap ones first

def reject_reason(payment: dict) -> str | None:
    for check in CHECKS:
        if reason := check(payment):
            return reason
    return None

print(reject_reason({"amount": 50, "country": "XX"}))  # -> country blocked
print(reject_reason({"amount": 50, "country": "NO"}))  # -> None
```

**Textbook form.** Each handler holds a reference to the next one and decides whether to call it. Web middleware works this way, because a handler can also act *after* the next one returns. Problem 1 below builds it.

**When not to use it.** When every check must always run, for example to show all form errors. That is a plain loop that collects results.

### Template method: fixed steps, one hole

**The problem.** Every import job opens a source, parses rows, skips bad ones and reports a count. Only the parsing differs.

**The textbook form** is a base class that owns the steps and calls a method that subclasses override. The Duck Typing, Protocols and ABCs topic shows one with an exporter. Django's class-based views and `unittest.TestCase` with `setUp` also work this way.

**The Python way** for one hole is a function parameter:

```python
from collections.abc import Callable, Iterable

def run_import[T](lines: Iterable[str], parse: Callable[[str], T]) -> list[T]:
    good: list[T] = []
    bad = 0
    for line in lines:
        try:
            good.append(parse(line))
        except ValueError:
            bad += 1
    print(f"imported {len(good)}, skipped {bad}")
    return good

print(run_import(["1", "x", "3"], int))
```

```text
imported 2, skipped 1
[1, 3]
```

**When not to use inheritance here.** When subclasses need to call `super()` in the right place, or override three steps in ways that affect each other. Then pass in small objects. Use a base class when there are several connected holes with useful defaults.

### Iterator: hide how the items arrive

**The problem.** An API returns 100 items per page with a cursor. Callers should not know about pages.

**The Python way.** The language has this pattern built in. A generator function gives you an iterator without a class.

```python
from collections.abc import Iterator

PAGES = {None: (["a", "b"], "c2"), "c2": (["c"], None)}   # a fake API

def all_items() -> Iterator[str]:
    cursor = None
    while True:
        items, cursor = PAGES[cursor]
        yield from items
        if cursor is None:
            return

print(list(all_items()))  # -> ['a', 'b', 'c']
```

If the caller stops after the first item, the second page is never requested. Details are in the Iterators and Generators topic. Prefer returning a `list` when the data is small and callers need its length or a second pass.

### Visitor: new operations on a fixed set of types

**The problem.** You have several event types. You need to render them as text, export them to CSV and count their cost. Adding three methods to each data class mixes jobs. A chain of `isinstance` checks is easy to leave incomplete.

**The Python way.** For a closed set of types that you own, use a union and `match`. `assert_never` makes the type checker report a missing case.

```python
from dataclasses import dataclass
from typing import assert_never

@dataclass(frozen=True)
class TextMsg:
    body: str

@dataclass(frozen=True)
class ImageMsg:
    url: str
    size_kb: int

type Message = TextMsg | ImageMsg

def preview(msg: Message) -> str:
    match msg:
        case TextMsg(body=body):
            return body[:10]
        case ImageMsg(size_kb=size):
            return f"[image, {size} KB]"
        case _:
            assert_never(msg)

print(preview(ImageMsg("https://example.com/a.png", 80)))  # -> [image, 80 KB]
```

For an open set, where other modules add types, use `functools.singledispatch`. Each module registers its own case.

```python
from functools import singledispatch

@singledispatch
def storage_kb(msg: object) -> int:
    raise TypeError(f"no rule for {type(msg).__name__}")

@storage_kb.register
def _(msg: TextMsg) -> int:
    return 1

@storage_kb.register
def _(msg: ImageMsg) -> int:
    return msg.size_kb

print(storage_kb(TextMsg("hi")), storage_kb(ImageMsg("x", 80)))  # -> 1 80
```

**Textbook form.** Each data class has `accept(visitor)`, and the visitor has `visit_text` and `visit_image`. That works around languages without pattern matching. In Python you meet it in the `ast` module: `ast.NodeVisitor` calls `visit_FunctionDef` and similar methods by name.

**When not to use it.** When new *types* arrive more often than new operations. Then a normal method on each class is better, because each new class brings its own code.

### Mediator, in short

When many objects talk to each other directly, every one knows all the others. A **mediator** sits in the middle, and each object knows only the mediator. A chat room that forwards messages between connections is one. A service that coordinates stock, payment and delivery is another. The risk is that the mediator collects all the logic, so keep one per use case.

## Code examples

### A safe status change in the database

The transition table protects one process. Two requests can still both read `paid`, one ships and the other cancels. The database must check again. With SQLAlchemy, put the expected status in the `WHERE` part of the update.

```python
import os
from sqlalchemy import create_engine, update
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

class Base(DeclarativeBase): ...

class Order(Base):
    __tablename__ = "orders"
    id: Mapped[int] = mapped_column(primary_key=True)
    status: Mapped[str] = mapped_column(default="pending")

ALLOWED_FROM = {                  # target status -> where it may come from
    "paid": {"pending"},
    "shipped": {"paid"},
    "cancelled": {"pending", "paid"},
}

def change_status(session: Session, order_id: int, new: str) -> bool:
    changed = session.scalar(
        update(Order)
        .where(Order.id == order_id, Order.status.in_(ALLOWED_FROM[new]))
        .values(status=new)
        .returning(Order.id)
    )
    return changed is not None
```

`ALLOWED_FROM` is the same table read backwards. In a real project, compute it from `ALLOWED`, so that the rules exist only once.

One statement checks and changes. If another request was faster, no row matches and the function returns `False`.

```python
engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.create_all(engine)

def request(new: str) -> str:
    with Session(engine) as session:
        ok = change_status(session, 1, new)
        session.commit()
        return "done" if ok else "409 conflict"

with Session(engine) as session:
    session.add(Order(id=1, status="paid"))
    session.commit()

print("ship:", request("shipped"))
print("cancel:", request("cancelled"))
```

```text
ship: done
cancel: 409 conflict
```

The endpoint turns `False` into a 409 response. Publish events only after `commit()`, and only when the function returned `True`. That way a repeated request doesn't send a second email.

## Pitfalls and interview traps

> [!TRAP]
> **Publishing before the commit.** If the transaction rolls back, the customer already has an email about an order that doesn't exist. Collect events during the work, and dispatch them after `commit()`.

> [!TRAP]
> **A class for every function.** A `StandardPricingStrategy` with one method and no state is a function with extra steps. Interviewers notice Java written in Python.

> [!TRAP]
> **Pickled commands.** Sending Python objects through a queue with `pickle` ties the worker to the exact class version, and loading untrusted pickle data can run any code. Send JSON with ids and simple values.

> [!TRAP]
> **Chains with no default.** If no handler answers, what happens? For permission or fraud checks, decide clearly if the default is "allow" or "deny", and test it.

## Interview questions

### Q1. Which behavioural patterns do you use in Python, and how do they look?

The ones I use most are strategy, state and observer, and they rarely look like the diagrams in the book.

Strategy is a dict of functions. State is an enum plus a table of allowed transitions, with the check repeated in the database. Observer is a small event bus for optional reactions, or a message broker when the reaction must not be lost.

Command appears whenever I send a job to a queue. Chain of responsibility is middleware. Iterator is a generator. For different message types I use `match` where the book uses a visitor.

The reason they are smaller is that functions are objects in Python. I add a class only when the behaviour has state or several methods that belong together.

### Q2. When should a strategy be a class and not a function?

I start with a function. If it needs configuration, I can still use a closure or `functools.partial`.

I change to a class in three cases. The strategy has two or more methods that must match, such as `quote()` and `refund()`. It has several settings that I want to see in a `repr` and compare in tests, so a frozen dataclass helps. Or it holds a resource, such as an HTTP client.

The caller doesn't need to notice the change. A class with `__call__` can take the place of a function, because both are just callables. This is a good example of delaying a decision: the simple version doesn't close any door.

### Q3. What is the difference between an in-process event bus and a message queue?

An in-process bus is a loop over function calls. It is fast and simple, it runs in the same process, and it disappears when the process dies. By default it is also synchronous, so a slow handler makes the request slow.

A queue stores the message outside the process. Another service can read it, it survives a restart, and failed work can be retried. The cost is infrastructure, delay, and messages that can arrive twice, so handlers must be idempotent, meaning that running twice has the same effect as running once.

I use the bus to keep modules separate inside one service, for example to clear a cache. I use a queue for anything a customer would miss: receipts, webhooks, stock updates.

### Q4. What does this print?

```python
handlers = []

def once():
    print("once")
    handlers.remove(once)

def always():
    print("always")

handlers += [once, always]
for handler in handlers:
    handler()
print(len(handlers))
```

```text
once
1
```

`always` is never called. The loop remembers an index. After the first step, `once` removes itself, so `always` moves from index 1 to index 0. The loop then looks at index 1, finds nothing and stops.

This is a classic observer bug, and it is hard to find because there is no error. The fix is to iterate over a copy: `for handler in list(handlers)`. A dict or a set would at least raise `RuntimeError` when its size changes during iteration. A list doesn't.

### Q5. What is wrong with this code?

```python
def pay_order(session, bus, order_id: int) -> None:
    order = session.get(Order, order_id)
    if order.status == "pending":
        order.status = "paid"
        bus.publish(OrderPaid(order.id))
        session.commit()
```

Three things. The event is published before the commit. If the commit fails, handlers have already sent emails about a payment that isn't saved. A handler that reads the order in another session also sees the old status.

Second, the check and the change are separate, so two requests at the same time can both see `pending` and both publish. I would use an `UPDATE ... WHERE status = 'pending'` or `with_for_update()`.

Third, `session.get` can return `None`, and a status other than `pending` is ignored silently. The caller should learn that nothing happened.

Even with publish after commit, a crash between the two loses the event. If that matters, I write the event to an outbox table in the same transaction.

### Q6. How would you model an order's life cycle?

One status column, not several booleans, so impossible combinations can't be stored. The allowed transitions are in one table in the code, and every change goes through one function.

In the database I add a check constraint or enum type for the values, and I make each change conditional on the current status. I also keep a history table with the old status, the new one, the time and who did it. Support and finance will ask for it.

Side effects, such as emails and refunds, are connected to transitions and run after the commit.

I would not start with a state machine library. A dict and a function cover most cases. If the process runs for days with timers and many external calls, I would look at a workflow engine.

### Q7. What is the difference between state and strategy?

The structure is similar: an object passes work to another object that can be swapped. The difference is who swaps it and why.

With strategy, the *caller* or the configuration chooses. The strategies don't know each other, and the choice usually stays for the whole operation. Express or standard delivery is a strategy.

With state, the object changes its own behaviour as things happen to it, and the states are related: from paid you can go to shipped but not back to pending. The transitions are the important part.

A test I use: if a diagram with arrows between the options makes sense, it is state. If the options are just a menu, it is strategy.

### Q8. How is middleware a chain of responsibility, and where would you not use it?

Each middleware receives the request and a way to call the next layer. It can stop and answer itself, for example with a 401. Or it can call the next one and then change the response. The order matters: request ids and error handling go outside, so that they see everything.

I use it for things that apply to *all* requests: request ids, timing, security headers. I don't use it for rules about certain endpoints. Middleware runs for every path, doesn't know the parsed request body and can't use FastAPI dependencies. Permission checks and loading the user belong in a dependency, which is visible in the function signature and easy to override in tests.

Business checks, like fraud rules, are a plain list of functions in the service layer.

### Q9. Template method or strategy: which do you prefer?

I prefer strategy, which means passing the varying part in. The dependency is visible in the signature, I can test the part alone, and I can combine parts freely.

Template method uses inheritance. The subclass depends on when the base class calls its methods and in which order. A change in the base class can break subclasses in other teams. This is the fragile base class problem.

It is still a good choice for frameworks, where there are several hooks with sensible defaults, such as `setUp` and `tearDown` in `unittest`. Then I keep the hooks few, document when each is called, and mark the main method with `typing.final`, so a type checker stops people from overriding it.

### Q10. Do you need the visitor pattern in Python?

Not the classic form with `accept` and `visit` methods. The problem it solves is real, though: adding operations without editing the data classes.

For types that I own, I use a union and `match`, and I end with `assert_never`. When someone adds a type, the type checker points to every function that must handle it. That is the biggest advantage.

If other packages must add types, I use `singledispatch`, where each package registers its own function. The cost is that a missing case is found only at run time.

The trade-off is about direction. With functions, a new operation is easy and a new type touches many functions. With methods on classes, it is the opposite. I ask which one will change more often.

### Q11. Your job queue stores commands as JSON. You need to add a required field. How do you deploy it?

During a deploy, old and new versions run at the same time, and old messages are still waiting in the queue. So the new worker must accept messages without the field, and the old worker must not crash on messages with it.

I do it in steps. First I deploy workers that accept the field as optional with a safe default. Then I deploy the producers that send it. When all old messages are gone, including delayed retries and the dead letter queue, I make it required.

For a bigger change I create a new command name, such as `send_receipt_v2`, keep both handlers for a while and then delete the old one.

It helps to send ids in place of full objects, because the worker then reads current data. I also validate each message with Pydantic, so a bad one fails with a clear error.

> [!SENIOR]
> A senior answer treats a queued message as a public contract, like an API. "Workers first, then producers" and "what about the messages already waiting?" are the two sentences that show experience.

### Q12. You add a new order status, `partially_refunded`. What can break?

Inside the service: every place that lists statuses. That means the transition table, the check constraint, reports with `status IN (...)`, and `match` statements. With `assert_never`, the type checker finds the last group.

Outside is harder. Mobile apps that are already installed may decode the status into an enum and crash or show an empty screen. We can't force everybody to update. So I check first how the released versions handle an unknown value.

If they can't, I keep the old field compatible, for example by still sending `paid`, and put the detail in a new field. Or I send the new value only to app versions that support it.

The order of work is: migrate the constraint, deploy code that can *read* the new status, and only then start to write it. That keeps a rollback possible.

> [!SENIOR]
> Tell the client teams to always decode unknown enum values to an `unknown` case. It costs one line today, and it makes every later status change safe.

### Q13. A codebase uses events for everything, and nobody can say what happens when an order is paid. What do you do?

First I make the flow visible. I list every event with its handlers and add a trace id that follows an order through them. This often shows handlers that publish more events, and hidden dependencies on order.

Then I sort the handlers by one question: is the business operation wrong if this doesn't happen? If yes, it isn't a reaction, it is a step. I move those steps into one service function that calls them directly, in order, and reads like the business process.

What stays as events are true reactions: analytics, notifications, cache updates. The critical ones among them go through the outbox and a queue.

I do this one flow at a time, starting with the one that causes incidents. And I agree on a rule with the team: events cross module borders, while calls stay inside a module.

## Problem solving

### Problem 1: Build a middleware pipeline

Write `compose(middlewares, endpoint)`. Each middleware is a function `(request, call_next)`. It can change the request, stop the chain, or change the response. The first in the list must be the outermost.

#### Solution

Start with the endpoint and wrap it from the last middleware to the first. `functools.partial` fills in `call_next`.

```python
from collections.abc import Callable
from functools import partial, reduce

type Handler = Callable[[dict], str]
type Middleware = Callable[[dict, Handler], str]

def compose(middlewares: list[Middleware], endpoint: Handler) -> Handler:
    return reduce(
        lambda inner, mw: partial(mw, call_next=inner),
        reversed(middlewares),
        endpoint,
    )

def timing(request: dict, call_next: Handler) -> str:
    print("start")
    response = call_next(request)
    print("stop")
    return response

def auth(request: dict, call_next: Handler) -> str:
    if "user" not in request:
        return "401"                     # stop: never calls the next one
    return call_next(request)

app = compose([timing, auth], lambda request: f"hello {request['user']}")
print(app({"user": "sam"}))
print(app({}))
```

```text
start
stop
hello sam
start
stop
401
```

`timing` runs for both requests, because it is outside `auth`. If you swap them, a rejected request is never timed. That is a common reason for missing metrics in real services.

Points to say out loud: the chain is built once and reused, so nothing is wrapped per request. For async handlers the shape is the same, with `await call_next(request)`. If `timing` should print "stop" after an exception too, it needs `try/finally`.

## Recap

- Functions are objects in Python, so many behavioural patterns become a dict, a list or an argument.
- Strategy: a dict of functions. Use a class when it needs settings, several methods or a resource.
- Observer: publish after the commit, isolate handler errors, iterate over a copy of the list.
- An in-process bus loses events when the process dies. Use an outbox and a queue for important ones.
- Command: an action as data. Treat queued messages as a contract with old and new versions.
- State: one status, one table of transitions, and a conditional `UPDATE` in the database.
- Chain of responsibility: an ordered list of handlers. Middleware is the version that wraps.
- Prefer passing a function in to a template method, unless there are several related hooks.
- Visitor: `match` with `assert_never` for closed sets, `singledispatch` for open ones.
- Required steps are direct calls. Events are for reactions.
