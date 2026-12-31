---
title: Monoliths, Microservices and DDD
summary: "How to find good boundaries with bounded contexts and aggregates, when splitting a system is worth its cost, who owns which data, and how to migrate step by step without a big rewrite."
level: senior
tags: [python, architecture, microservices, monolith, ddd, bounded-context, bff]
checked: 2026-12-23
---

## Overview

A **monolith** is one application that you deploy as one unit. **Microservices** are many small applications. Each has its own deployment and its own data, and they talk over the network.

Between them is the **modular monolith**: one deployment, but with clear modules inside that don't touch each other's internals. For most teams it is the best place to start, and often the best place to stay.

**Domain-driven design** (DDD) is a way to find the boundaries. It says that software should follow the business: its words, its areas and its rules. You need that skill in all three shapes.

Interviewers use this topic to test judgement. "Microservices scale better" is a weak answer. A strong answer names the problem that a split solves, the price, and the step before it.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** splitting an app into Swift packages or Gradle modules is like a modular monolith: calls stay in one process and always arrive. Splitting into microservices is more like putting an API between two of your screens. Each call can be slow, fail, or reach an older version.

## The ideas behind good boundaries

### Three shapes

| | Monolith | Modular monolith | Microservices |
| --- | --- | --- | --- |
| Deploy | Together | Together | One by one |
| Calls | Functions | Functions, public module | Network |
| Data | Shared tables | Each module owns tables | Each service owns a database |
| Transaction | One | One | Only inside a service |
| Main risk | Tangled code | Rules get ignored | Operations, consistency |

### What changes when a call uses the network

A function call takes less than a microsecond and never gets lost. A network call takes milliseconds, and it can time out *after* the other side did the work.

The numbers add up quickly. If a request needs several services, all of them must work:

```python
def together(availability: float, services: int) -> str:
    result = availability**services
    minutes_down = (1 - result) * 30 * 24 * 60
    return f"{result:.2%} up, {minutes_down:.0f} min down per month"

print(together(0.999, 1))   # -> 99.90% up, 43 min down per month
print(together(0.999, 10))  # -> 99.00% up, 430 min down per month

tries, layers = 3, 3
print(tries**layers)        # -> 27
```

The last number is **retry amplification**. If three layers each try three times, one click can hit the lowest service 27 times, exactly when it is already in trouble. So retry in one layer only.

### Bounded context: one meaning for each word

Take the word "product". For the catalogue, it is a name, photos and a description. For the warehouse, it is a weight and a shelf. For billing, it is a price and a tax rate.

One `Product` class for all of them gets 60 fields, and every team is afraid of it. A **bounded context** is an area in which each word has exactly one meaning. The warehouse has its own small `Product`. The contexts share only the id.

```mermaid
flowchart LR
  C["Catalogue: name, photos"] ---|product id| W["Warehouse: weight, shelf"]
  C ---|product id| B["Billing: price, tax rate"]
```

The words inside a context should be those of the business people, in conversations and in code. DDD calls this the **ubiquitous language**. If the warehouse says "picking", the method is `pick()`, not `process_items()`.

A bounded context is the best candidate for a module, and later perhaps for a service.

### Core, supporting and generic

Not every area deserves the same effort:

- **Core**: what makes the company special, such as matching drivers. Put your best design work here.
- **Supporting**: needed, but not special, such as a back office for refunds. Keep it simple.
- **Generic**: the same everywhere, such as login, email or accounting. Buy it, or use a library.

### Aggregate: what must be correct together

An **aggregate** is a group of objects that must always be consistent as a whole. An order with its lines is one. The **root** is the only entrance: you call `order.add_line()`, and never change a line directly.

Four rules help to choose the size:

1. Everything that a rule needs *immediately* belongs inside.
2. One transaction changes one aggregate.
3. Other aggregates are referenced by id, not by object.
4. Smaller is better. A big aggregate means big locks and many conflicts.

Rule 2 has exceptions inside one database. But when you need it often, the boundary is probably wrong.

Two more words: an **entity** has an identity that stays when its values change, such as a user. A **value object** is only its values, such as an amount of money or an address, and it doesn't change.

### Who owns the data

In microservices, each piece of data has **one owner**. Only that service writes it, and others don't read its tables. If two services share a table, neither can change it alone, and you have the costs of both worlds.

When a service needs foreign data, it has two options:

| | Ask when needed | Keep a copy |
| --- | --- | --- |
| How | API call | Listen to events |
| Freshness | Current | A little late |
| If the owner is down | You fail too | You still work |
| Cost | Latency on each request | Storage, repair jobs |

### How services talk

- **Synchronous** (REST or gRPC): the caller waits. Use it when the answer is needed to continue.
- **Asynchronous** (events through a broker): the caller goes on. Use it for everything that may happen a little later.

A long chain of synchronous calls is the main reason for fragile systems. The Messaging, Events and the Outbox topic covers events, outbox and sagas. Calling External Services Reliably covers timeouts and circuit breakers.

### Transactions across services

One database transaction can't span two services. **Two-phase commit** exists: a coordinator asks everybody to prepare and then to commit. But all participants hold their locks until the coordinator decides. If it crashes, they wait. Many brokers and HTTP APIs don't support it anyway.

So teams use a **saga**: local transactions, with a compensation for each step, such as a refund. Other people can see the state in between.

The better first question is: *do these steps belong in one service?*

### When to split

| A good reason | A weak reason |
| --- | --- |
| Teams block each other's releases | "The code is messy" |
| One part needs very different scaling or hardware | "It scales better" in general |
| A crash there must not stop the rest | A big company does it |
| Strict security or legal isolation | A new language would be fun |

Messy code doesn't get better by adding a network. If you can't keep modules apart in one process, you will build a **distributed monolith**: services that must be deployed together and fail together.

### Conway's law

**Conway's law** says that systems copy the communication structure of the organisation that builds them. Three teams will produce three parts, whatever the diagram says.

So plan teams and boundaries together. One service should have one owning team, and one team can own several. A service that two teams change is a coordination problem with an API.

### A backend for the mobile app

With many services, a mobile home screen may need six calls over a slow connection. A **backend for frontend** (BFF) is a small service for one kind of client. It calls the others inside the data centre, and returns one response in the shape of the screen.

```mermaid
flowchart TD
  M["Mobile app"] --> B["Mobile BFF"]
  W["Web app"] --> X["Web BFF"]
  B --> O["Orders"]
  B --> P["Profile"]
  X --> O
  X --> P
```

It contains no business rules, only collecting, shaping and caching. The mobile team should own it, or at least change it freely.

## Code examples

### An aggregate that protects its rule

An order may cost at most 100. The root checks this when a line is added. It also stores the total and a version number.

```python
import os
from sqlalchemy import ForeignKey, create_engine
from sqlalchemy.orm import (
    DeclarativeBase, Mapped, Session, mapped_column, relationship,
)
from sqlalchemy.orm.exc import StaleDataError

class Base(DeclarativeBase): ...

class OrderLine(Base):
    __tablename__ = "order_lines"
    id: Mapped[int] = mapped_column(primary_key=True)
    order_id: Mapped[int] = mapped_column(ForeignKey("orders.id"))
    product_id: Mapped[int]                  # only an id: another aggregate
    price: Mapped[int]

class Order(Base):
    __tablename__ = "orders"
    id: Mapped[int] = mapped_column(primary_key=True)
    total: Mapped[int] = mapped_column(default=0)
    version: Mapped[int] = mapped_column()
    lines: Mapped[list[OrderLine]] = relationship()
    __mapper_args__ = {"version_id_col": version}

    def add_line(self, product_id: int, price: int) -> None:
        if self.total + price > 100:
            raise ValueError("limit is 100")
        self.lines.append(OrderLine(product_id=product_id, price=price))
        self.total += price
```

Two requests load the same order with a total of 0. Each one adds 60, which is allowed alone, but not together:

```python
engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.create_all(engine)
with Session(engine) as s, s.begin():
    s.add(Order(id=1))

with Session(engine) as first, Session(engine) as second:
    a, b = first.get_one(Order, 1), second.get_one(Order, 1)
    a.add_line(product_id=10, price=60)
    b.add_line(product_id=11, price=60)
    first.commit()
    try:
        second.commit()
    except StaleDataError:
        print("conflict: load again and retry")
        second.rollback()

with Session(engine) as s:
    order = s.get_one(Order, 1)
    print(order.total, len(order.lines), order.version)
```

```text
conflict: load again and retry
60 1 2
```

SQLAlchemy sends `UPDATE orders ... WHERE id = 1 AND version = 1`. The second update finds no row, so the whole transaction fails.

> [!WARNING]
> The version is checked only when the *root row* changes. If `add_line` only inserted a line and didn't touch `orders`, both would succeed. Here the stored `total` makes sure that the root always changes.

### A BFF endpoint with optional parts

The profile is required. The offers are nice to have, so they get a short time limit and a fallback.

```python
import asyncio
from collections.abc import Awaitable

async def profile(user_id: int) -> dict:
    await asyncio.sleep(0.01)                 # stands in for an HTTP call
    return {"name": "Sam"}

async def offers(user_id: int) -> list[str]:
    await asyncio.sleep(5)                    # a service in trouble
    return ["10% off"]

async def optional[T](call: Awaitable[T], default: T, seconds: float) -> T:
    try:
        async with asyncio.timeout(seconds):
            return await call
    except Exception:                         # also log and count this
        return default

async def home(user_id: int) -> dict:
    async with asyncio.TaskGroup() as group:
        who = group.create_task(profile(user_id))
        extra = group.create_task(optional(offers(user_id), [], 0.05))
    return {"profile": who.result(), "offers": extra.result()}

print(asyncio.run(home(1)))  # -> {'profile': {'name': 'Sam'}, 'offers': []}
```

The answer arrives after about 50 ms, although one service hangs. If `profile` fails, the task group cancels the rest, and the request fails, which is correct here.

### Moving a feature out, step by step

The **strangler fig** pattern replaces a system piece by piece. It is named after a plant that grows around a tree. A router in front decides who answers.

```mermaid
flowchart TD
  C["Clients"] --> G["Nginx or gateway"]
  G -->|most paths| M["Monolith"]
  G -->|invoices| N["New service"]
  M -->|public module| N
```

1. **Separate it inside the monolith** first: one public module, no joins from outside.
2. **Build the new service** and copy the data to it continuously.
3. **Shadow**: send real reads to both, answer with the old result, and compare.
4. **Move reads**, first 1% of users, then more.
5. **Move writes.** From now on, the new service is the owner.
6. **Delete** the old code and tables. A migration is finished only then.

Between steps 4 and 5 you can always go back. After step 5 it is harder, because new data exists only in the new place. So plan that step carefully, with a copy in the other direction if you need a way back.

## Pitfalls and interview traps

> [!TRAP]
> **"Microservices because of scaling."** A stateless monolith scales too: start more copies. The limit is usually the database, and splitting the code alone doesn't change that.

> [!TRAP]
> **A shared database.** Two services that write the same tables are one system with two deployments. A schema change needs both.

> [!TRAP]
> **Services cut by layer or by table.** A "user service" that only stores users, and is needed by every request, is a slow database with a single point of failure. Cut by business ability.

> [!TRAP]
> **Splitting on the first day.** You don't know the boundaries of a new product yet. Moving code between modules takes an hour. Moving it between services takes weeks.

> [!TRAP]
> **DDD as a set of class names.** `OrderAggregateRootFactory` is not DDD. The valuable parts are the language and the boundaries.

## Interview questions

### Q1. What are the differences between a monolith, a modular monolith and microservices?

A monolith is one deployable application. In a modular monolith, it is still one, but the modules inside have clear borders: each owns its tables, and others use only its public functions. With microservices, each part is deployed alone, has its own database, and is reached over the network.

A monolith is simple to run, test and debug, and it has real transactions. Its risk is that everything gets tangled, and that all teams must release together.

Microservices give teams independence and isolate failures, if they are done well. The price is network errors, data that is not consistent at every moment, and much more operations work.

I start with the modular monolith. It has most of the design benefits, and a module with a clean border can be extracted later.

### Q2. What is a bounded context?

It is a part of the system in which every word has one clear meaning, with its own model.

My usual example is "customer". For sales, that is somebody with interests and a history of offers. For billing, it is a tax number and an address. For support, it is a list of tickets. If all of them share one `Customer` model, it grows without end, and each change is a risk for the others.

With bounded contexts, each area has its own small model, and they share an id. At the border, data gets translated.

I find the borders by listening. When two people from the business use the same word and mean different things, there is one. Another sign is data that always changes together.

### Q3. What is an aggregate, and how do you choose its size?

It is a group of objects with a rule that must always be true for the whole group. All changes go through the root, which checks the rule. Then the group is saved in one transaction.

An order with its lines is an aggregate, because the total must match the lines. The customer is not part of it. The order only holds the customer's id.

I keep it as small as the rule allows. If I put all orders of a customer into one aggregate, two orders at the same time would conflict.

In the database, I need protection for concurrent changes, too. With SQLAlchemy, I use a version column on the root or lock the root row. A check in Python alone isn't enough.

### Q4. What does this print, and what does it say about value objects?

```python
from dataclasses import dataclass

@dataclass(frozen=True)
class Money:
    cents: int
    currency: str

class Customer:
    def __init__(self, id: int, name: str) -> None:
        self.id, self.name = id, name

print(Money(500, "EUR") == Money(500, "EUR"))  # -> True
print(Customer(1, "Sam") == Customer(1, "Sam"))  # -> False
```

`Money` is a value object. The dataclass compares the fields, so two amounts with equal values are equal. It is frozen, so a change means a new object.

`Customer` is an entity. A normal class compares by identity in memory, so these are two different objects, although they describe the same customer. For an entity, I want to compare by id. In one SQLAlchemy session I usually don't need that, because the identity map returns the same object for the same primary key.

Value objects are a cheap and useful part of DDD. `Money` can refuse to add euros to dollars, and such a rule is then in one place.

### Q5. What is wrong with this code?

```python
async def place_order(session: AsyncSession, data: OrderIn) -> None:
    async with session.begin():
        order = Order(user_id=data.user_id)
        session.add(order)
        await session.flush()
        await stock_api.post("/reserve", json=data.items)
        await billing_api.post("/charge", json={"cents": data.total})
        await loyalty_api.post("/points", json={"user": data.user_id})
```

The transaction covers only our own database. If billing fails, the order is rolled back, but the stock stays reserved. If the final commit fails, the customer has paid for an order that doesn't exist.

It also holds a connection open during three network calls. And the order depends on the loyalty service, although points could come a minute later.

I'd save the order as `pending` together with an outbox event, and commit. Then a saga reserves the stock and charges the card, with idempotency keys and compensations. At the end, the order becomes `confirmed`. Loyalty simply listens to that event.

I would also ask if stock and orders should be one service.

### Q6. When would you split a service out of a monolith?

When there is a specific problem that a split solves, and simpler steps didn't help.

Good reasons are teams that wait for each other's releases, or one part with a very different load, such as image processing that needs a lot of CPU. Isolation is another: a crash in reports must not stop payments. Legal rules can force it too, for example for card data.

Before that, I try the cheaper steps. A background worker from the same codebase often solves the load problem. Clear modules and code owners often solve the team problem.

I also check if we are ready: automatic deployment, central logs, tracing, and somebody on call for the new service. Without these, each new service makes every incident longer.

### Q7. How should services communicate?

I decide by one question: does the caller need the answer to continue?

If yes, it is a synchronous call, with REST or gRPC. It needs a timeout, and usually a plan for what to do without the answer. If no, it is an event. The order service says "order paid", and invoices, emails and statistics react in their own time.

I prefer events between contexts, because a problem in one service then only makes others late, not broken. The price is that data arrives later, and a flow is harder to follow. So I need trace ids across the events.

I avoid long chains, where A calls B, B calls C and C calls D. The delays add up, and the weakest one decides the availability.

### Q8. Service A needs data that belongs to service B on every request. What are the options?

First I check the boundary. If A can't do anything without B's data, perhaps they belong together.

If the boundary is right, I have three options. A can call B each time. That is simple and current, but A is down when B is down. A can cache the answers for a short time, which helps with load and short failures. Or A keeps its own copy, updated by B's events. Then A works alone.

I like the copy for data that is read often and changes rarely, such as product names. A copy needs a way to be filled at the start, and a repair job, because sooner or later an event gets lost or handled wrongly.

What I don't do is read B's tables directly. It's the fastest solution today, and it blocks every later change of B.

### Q9. How do you keep data consistent across services?

I accept that it isn't consistent at every moment, and design what happens in between.

Inside one service, I use normal transactions. Across services, I use a saga: each step is a local transaction and has a compensation, such as releasing the stock. The state in between is visible and has a name, like `pending`. Events go through an outbox, so that they can't get lost between the database and the broker. Handlers are idempotent.

I also add reconciliation: a job that compares both sides every day and reports differences. For money, that isn't optional.

I avoid two-phase commit, because everybody holds locks while waiting for the coordinator, and web APIs don't offer it.

If the business can't accept the state in between, the two things should live in one database.

### Q10. What is a distributed monolith, and how do you recognise it?

It is a system of services that can't be changed or deployed alone. It has the costs of microservices without their benefits.

I look for these signs. A normal feature needs pull requests in four repositories, in a certain order. Releases are planned with a list. Two services write to the same tables. A shared library with business models must have the same version everywhere. Or one service stops, and the entire product is down.

The cause is nearly always wrong boundaries, often one service per table.

The cure is not more infrastructure. I'd merge services that always change together, give each table one owner, and replace synchronous chains with events. Merging feels like going backwards, so I show numbers: how many services an average change touches.

### Q11. When does a mobile app need a BFF, and who should own it?

It helps when one screen needs data from several services, or when mobile and web need very different shapes. A phone pays for each round trip in time and battery. The BFF makes those calls inside the data centre and returns one small response.

It is also a good place to protect old app versions. Users don't update at once. The BFF can keep an old response format alive, while the services behind it change.

The mobile team should own it, because it changes together with the screens. If another team owns it, each screen needs a ticket.

There are risks. Business rules must not move into it, or web and mobile will behave differently. And with one backend and one client, I don't build it. An endpoint for that screen in the existing API does the same job.

### Q12. What is Conway's law, and how do you use it?

It says that a system's structure ends up like the communication structure of the organisation. If two teams rarely talk, there will be a hard border between their parts, and it may be in the wrong place.

I use it in two directions. As a diagnosis: when a strange API exists, I look at who built both sides. And as a plan: if we want an independent payments service, we need a payments team that can decide, build and run it alone.

It also gives me a limit. A team of six can't care well for 15 services. If there are more services than people, most of them have no real owner.

As a lead, I change the responsibilities first and the architecture after that. The other way round, the old structure comes back.

### Q13. Your CTO wants to move to microservices. The team has eight people. What do you say?

I ask which problem we want to solve, because there usually is a real one: slow releases, incidents, or worry about growth.

Then I take each problem and look for the cheapest solution. Slow releases often come from slow tests and manual steps. Incidents need isolation of one heavy job, so a separate worker. Growth is mostly a database topic: indexes, pooling, caching, read replicas.

I explain the cost in their terms. Eight people would spend a large part of their time on deployment, monitoring and network problems, not on features.

My proposal is a modular monolith with enforced borders and named owners. We also write down triggers for a split, for example three teams, or one module that needs ten times the resources.

> [!SENIOR]
> Don't just say no. Take the concern seriously, offer a plan that solves it now, and agree on measurable triggers for the bigger step. That is what the interviewer wants to hear from a lead.

### Q14. How would you extract invoices from a live monolith without downtime?

Most of the work happens before a new service exists. I first make invoices a real module: one public interface, no joins from outside, foreign keys replaced by plain ids.

Then I build the service and fill it with existing data. Changes come through events from an outbox. I compare counts and sums until they match for some weeks.

After that I send real read requests to both, answer with the old result and log each difference. When there are none left that I can't explain, I move the reads, starting with a small percentage.

Writes move last, in one short, planned step, because there must be exactly one owner at any time. I keep a copy flowing back to the monolith for a while, so there is a way back.

At the end I remove the old code and tables. I plan this from the start, because many migrations stop at 90%, and then you maintain two systems forever.

> [!SENIOR]
> Say what you would measure, and what would make you stop. "If reads differ in more than one of 10,000 cases, we don't move on" is a plan. "We test it well" is a hope.

### Q15. Incident: the recommendations service gets slow, and then checkout fails. How can that happen, and what do you change?

Checkout probably waits for recommendations, for example in the page that shows the basket. The calls have no short timeout. So the waiting requests fill the connection pool or the worker threads. Then requests that don't need recommendations can't get a place either. This is a **cascading failure**. Retries make it worse.

During the incident, I switch recommendations off with a feature flag, and check that checkout recovers.

After that, I change the design. Recommendations are optional, so they get a timeout of perhaps 100 ms and an empty fallback. A circuit breaker stops the calls when most of them fail. The calls get their own limit, so they can never use all connections.

Then I mark every dependency of checkout as required or optional, and we test by making the optional ones slow on purpose.

## Problem solving

### Problem 1: Compare old and new in shadow mode

You move the shipping price from the monolith to a new service. Write a function that asks both, always returns the old result, and records differences. A failure or a slow answer of the new service must never hurt the user.

#### Solution

The old answer is returned at once. The comparison runs in a separate task that has a time limit and handles its own errors.

```python
import asyncio
from collections import Counter

stats: Counter[str] = Counter()
background: set[asyncio.Task[None]] = set()

async def old_price(kg: int) -> int:
    return 400 + 100 * kg

async def new_price(kg: int) -> int:
    if kg == 3:
        await asyncio.sleep(5)                    # hangs
    return 400 + 100 * kg if kg < 5 else 950      # different from 5 kg

async def compare(kg: int, expected: int) -> None:
    try:
        async with asyncio.timeout(0.05):
            actual = await new_price(kg)
        stats["same" if actual == expected else "different"] += 1
    except Exception as error:
        stats[type(error).__name__] += 1
```

The public function starts that task and doesn't wait for it:

```python
async def shipping_price(kg: int) -> int:
    price = await old_price(kg)
    task = asyncio.create_task(compare(kg, price))
    background.add(task)                          # keep a reference
    task.add_done_callback(background.discard)
    return price

async def main() -> None:
    print([await shipping_price(kg) for kg in range(1, 6)])
    await asyncio.gather(*background)
    print(dict(stats))

asyncio.run(main())
```

```text
[500, 600, 700, 800, 900]
{'same': 3, 'different': 1, 'TimeoutError': 1}
```

In production, do three more things. Compare only a sample, such as 5% of the requests, so that the new service isn't surprised by the full load. Log the input of each difference, because you need it to find the reason. And use this only for **reads**. Sending a write to both would, for example, charge a card twice.

### Problem 2: Find the boundaries

A food delivery product has restaurants with menus, orders, couriers with live positions, payments, and ratings. Five developers work on it. Propose the boundaries, say what is one deployment and what isn't, and name one word with several meanings.

#### Solution

Start with what changes together and who talks about it:

| Context | Owns | Kind |
| --- | --- | --- |
| Catalogue | Restaurants, menus, prices | Supporting |
| Ordering | Orders and their status | Core |
| Dispatch | Couriers, positions, assignment | Core |
| Payments | Charges, refunds, payouts | Generic, use a provider |
| Ratings | Stars, comments | Supporting |

**Deployment.** With five developers: one modular monolith, plus a worker from the same codebase. The only candidate for an early split is the intake of courier positions. It gets a write every few seconds from each courier, its data is short-lived, and it may lose some points. That is a very different load from orders.

**A word with several meanings.** "Order" is a list of dishes and a price for ordering, a pick-up and a drop-off point for dispatch, and an amount for payments. Dispatch should have its own `Delivery` with the order id, not the full order.

**Copies.** An order stores the name and price of each dish at the time of purchase. This isn't a bad duplication. The menu may change tomorrow, and the receipt must not.

**Communication.** Ordering publishes `OrderAccepted`, and dispatch creates a delivery. The payment has to be confirmed before that, so ordering waits for it.

What the interviewer listens for: business words, one owner for each piece of data, and a small start with a clear trigger for the next step.

## Recap

- Start with a modular monolith. Split for a specific problem, not for fashion.
- Network calls are slow, can fail, and multiply: availability goes down, retries go up.
- A bounded context gives each word one meaning. It is the best candidate for a module or service.
- An aggregate is what must be correct together. Keep it small, and protect the root with a version or lock.
- Each piece of data has one owner. Others ask, or keep a copy.
- Across services: sagas, outbox, idempotency and reconciliation, not two-phase commit.
- A distributed monolith is worse than a monolith. Merging services is allowed.
- A BFF gives a mobile screen one call. It has no business rules, and the mobile team owns it.
- Teams and boundaries go together: one service, one owner.
- Migrate step by step: separate, copy, shadow, reads, writes, delete.
