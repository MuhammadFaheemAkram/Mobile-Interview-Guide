---
title: Layered and Clean Architecture for Services
summary: "How to split a service into routers, services, a domain and repositories with SQLAlchemy, who owns the transaction, which way imports point, and when all of this is too much."
level: senior
tags: [python, architecture, clean-architecture, repository, unit-of-work, sqlalchemy, fastapi]
checked: 2026-12-23
---

## Overview

A gym now lets members cancel their place in a class up to 12 hours before it starts. The limit used to be 24. One line changes, the tests pass, and the ticket is closed the same morning. A week later a member phones the front desk, 15 hours before a class, and the admin tool refuses to cancel.

```python
# routers/members.py
if gym_class.starts_at - now < timedelta(hours=12):
    raise HTTPException(409, "too late to cancel")

# routers/admin.py
if gym_class.starts_at - now < timedelta(hours=24):
    raise HTTPException(409, "too late to cancel")
```

The rule lived inside two endpoints, and the developer knew about one. Where should it live, so that one change is enough?

**Layered architecture** gives each kind of work its own place. HTTP code stays at the edge, business rules in the middle, and database code at the other edge. **Clean architecture** adds one rule about imports: the business code must not depend on the web framework or on storage details.

Interviewers want to hear:

- what each layer does, and one concrete benefit
- who opens and commits the database transaction
- when you would *not* do it

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** a router is like the presentation layer, a service is a use case, and a repository hides the data source. Two things are new. A service object lives for one request, not for one screen. And the use case also owns a **database transaction**, which most mobile apps never think about.

## The layers and the rules between them

### Four jobs

| Layer | Its job | It must not |
| --- | --- | --- |
| Router | HTTP in and out: parse, call, choose a status code | Contain business rules |
| Service | One use case: load, decide, save, commit | Know about HTTP |
| Domain | Rules and calculations | Do any I/O |
| Repository | Load and store objects | Commit or decide rules |

The service layer is also called the **application layer**. Its functions have names from the product: "book a place", "cancel a booking".

### One request through the layers

```mermaid
sequenceDiagram
  participant R as Router
  participant S as Service
  participant Q as Repository
  participant D as Domain
  R->>S: book_place(class 1, member 7)
  S->>Q: get class 1, locked
  Q-->>S: GymClass object
  S->>D: gym_class.book(member 7)
  D-->>S: a Booking, or an error
  S->>S: commit
  S-->>R: booking id
```

### The dependency rule

Imports point **towards** the business rules, never away from them.

```mermaid
flowchart TD
  R["Router (FastAPI)"] --> S["Service"]
  W["Worker or CLI"] --> S
  S --> D["Domain rules"]
  S --> P["Protocols: repository, gateway"]
  A["SQL repository"] -->|fits| P
  V["Payment adapter"] -->|fits| P
```

In a classic layered design the service imports the SQL repository directly. In clean architecture the service imports only a small `Protocol`, and the SQL class fits it. That is the dependency inversion principle from the SOLID in Python topic, used for a whole application.

You will hear three names for nearly the same idea: **clean**, **hexagonal** (also "ports and adapters") and **onion**. A *port* is the Protocol. An *adapter* is the class that talks to the real thing.

### Repository: a collection with useful names

A **repository** looks like a collection of business objects: `get`, `add`, `overlapping_with(...)`. The caller doesn't see `select()`.

SQLAlchemy's `Session` already does part of this: `session.get(User, 1)` and `session.add(user)`. So a repository that only repeats those two methods adds nothing. It starts to help when:

- a query is long, or used in several places
- loading needs care, such as a row lock or eager loading
- you want fast tests of a service without a database

Give methods business names and return complete objects. Avoid a generic `BaseRepository.filter(**kwargs)`. It is a second query language, and a worse one.

### Unit of work: who commits

A **unit of work** is "everything in this use case is saved, or nothing is". In SQLAlchemy, that is one session with one transaction.

The most important rule: **repositories never commit**. If each repository method commits, a use case with two writes can stop half-way, with the first write saved and the second lost.

There are three common places for the commit:

| Place | Good | Weak side |
| --- | --- | --- |
| A FastAPI dependency | Nobody forgets it | Tied to HTTP, hidden |
| `with session.begin()` in the service | Short and visible | Service sees the session |
| A unit of work object | Testable without a database | One more class |

If you commit in a dependency after `yield`, use `Depends(scope="function")`. With the default scope the commit runs after the response was sent. The Dependency Injection in FastAPI topic shows this.

### Domain model and ORM model

A SQLAlchemy model describes a table. A domain model describes the business. Must they be two classes? There are three levels:

1. **Rules in plain functions, ORM models as data.** Fine for most services.
2. **Rules as methods on the ORM model.** SQLAlchemy models are normal Python classes. You can create one in a test without a database.
3. **Separate classes**, and the repository converts between them. The domain imports nothing from SQLAlchemy.

Level 3 costs a mapping for every field and loses the session's change tracking. Choose it when the rules are complex and the tables have a very different shape, or when the tables belong to somebody else.

### Where does each rule go?

| Kind of check | Place |
| --- | --- |
| Shape and type: "email is an email" | Pydantic model |
| Business rule: "class is not full" | Domain |
| Permission: "only the owner" | Dependency or service |
| Must hold for all writers: "unique" | Database constraint too |

The last row matters. Two processes can both run the Python check at the same moment. Only the database sees both.

## Code examples

One feature from end to end: a member books a place in a gym class. The class must not be full or started, and a member can book only once. The comments show which file each part belongs to. The session is sync to keep the code short. An async version has the same structure with `await`.

### Step 1: the domain

The rules are methods on the model (level 2). They raise errors that say nothing about HTTP. The current time comes in as an argument, so tests don't need to change the clock.

```python
# gym/domain.py
from datetime import UTC, datetime, timedelta
from sqlalchemy import DateTime, ForeignKey, UniqueConstraint
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship

class GymError(Exception): ...
class NotFound(GymError): ...
class BookingRefused(GymError): ...

class Base(DeclarativeBase): ...

class Booking(Base):
    __tablename__ = "bookings"
    __table_args__ = (UniqueConstraint("class_id", "member_id"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    class_id: Mapped[int] = mapped_column(ForeignKey("gym_classes.id"))
    member_id: Mapped[int]
```

```python
class GymClass(Base):
    __tablename__ = "gym_classes"
    id: Mapped[int] = mapped_column(primary_key=True)
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    capacity: Mapped[int]
    bookings: Mapped[list[Booking]] = relationship()

    def book(self, member_id: int, now: datetime) -> Booking:
        if now >= self.starts_at:
            raise BookingRefused("class has started")
        if any(b.member_id == member_id for b in self.bookings):
            raise BookingRefused("already booked")
        if len(self.bookings) >= self.capacity:
            raise BookingRefused("class is full")
        booking = Booking(member_id=member_id)
        self.bookings.append(booking)
        return booking
```

The rules can be tested now, with no database and no fakes:

```python
now = datetime(2026, 12, 1, 9, 0, tzinfo=UTC)
yoga = GymClass(capacity=1, starts_at=now + timedelta(hours=2))
yoga.book(member_id=7, now=now)
try:
    yoga.book(member_id=8, now=now)
except BookingRefused as error:
    print(error)  # -> class is full
```

### Step 2: the service

The service says what it needs with two small Protocols. It has no SQLAlchemy code of its own.

```python
# gym/service.py
from typing import Protocol, Self

class Classes(Protocol):
    def get_locked(self, class_id: int) -> GymClass | None: ...

class UnitOfWork(Protocol):
    classes: Classes
    def __enter__(self) -> Self: ...
    def __exit__(self, *exc: object) -> None: ...
    def commit(self) -> None: ...

def book_place(
    uow: UnitOfWork, class_id: int, member_id: int, now: datetime
) -> int:
    with uow:
        gym_class = uow.classes.get_locked(class_id)
        if gym_class is None:
            raise NotFound(f"class {class_id}")
        booking = gym_class.book(member_id, now)
        uow.commit()
        return booking.id
```

### Step 3: the SQLAlchemy side

`with_for_update()` locks the class row. A second request for the same class waits, and then reads the bookings again. That protects the last free place.

```python
# gym/storage.py
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload, sessionmaker

class SqlClasses:
    def __init__(self, session: Session) -> None:
        self._session = session

    def get_locked(self, class_id: int) -> GymClass | None:
        return self._session.scalar(
            select(GymClass)
            .where(GymClass.id == class_id)
            .options(selectinload(GymClass.bookings))
            .with_for_update()
        )

class SqlUnitOfWork:
    def __init__(self, factory: sessionmaker[Session]) -> None:
        self._factory = factory

    def __enter__(self) -> Self:
        self._session = self._factory()
        self.classes: Classes = SqlClasses(self._session)
        return self

    def __exit__(self, *exc: object) -> None:
        self._session.close()          # rolls back if there was no commit

    def commit(self) -> None:
        self._session.commit()
```

The safe result is the default. If the service raises an error or forgets to commit, nothing is saved.

### Step 4: the router

The router turns HTTP into a call, and domain errors into status codes. It has no rules of its own. `expire_on_commit=False` lets the service read `booking.id` after the commit without another query.

```python
# gym/router.py and main.py
import os
from typing import Annotated
from fastapi import Depends, FastAPI, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy import create_engine

engine = create_engine(os.environ["DATABASE_URL_SYNC"])
SessionLocal = sessionmaker(engine, expire_on_commit=False)

def get_uow() -> UnitOfWork:
    return SqlUnitOfWork(SessionLocal)

class BookingIn(BaseModel):
    member_id: int          # in real life: from the access token

app = FastAPI()

@app.exception_handler(GymError)
def gym_error(request: Request, error: GymError) -> JSONResponse:
    status = 404 if isinstance(error, NotFound) else 409
    return JSONResponse({"detail": str(error)}, status_code=status)

@app.post("/classes/{class_id}/bookings", status_code=201)
def create_booking(
    class_id: int, body: BookingIn, uow: Annotated[UnitOfWork, Depends(get_uow)]
) -> dict[str, int]:
    return {"id": book_place(uow, class_id, body.member_id, datetime.now(UTC))}
```

```python
from fastapi.testclient import TestClient

Base.metadata.drop_all(engine)       # demo only: start with empty tables
Base.metadata.create_all(engine)
with SessionLocal.begin() as session:
    tomorrow = datetime.now(UTC) + timedelta(days=1)
    session.add(GymClass(id=1, capacity=2, starts_at=tomorrow))

client = TestClient(app)
for class_id, member in [(1, 7), (1, 7), (9, 7)]:
    r = client.post(f"/classes/{class_id}/bookings", json={"member_id": member})
    print(r.status_code, r.json())
```

```text
201 {'id': 1}
409 {'detail': 'already booked'}
404 {'detail': 'class 9'}
```

### Step 5: use the service without HTTP

Here eight threads want the one place that is left. There is no web server, just the service:

```python
from concurrent.futures import ThreadPoolExecutor

def attempt(member_id: int) -> str:
    try:
        book_place(SqlUnitOfWork(SessionLocal), 1, member_id, datetime.now(UTC))
        return "booked"
    except BookingRefused as error:
        return str(error)

with ThreadPoolExecutor(8) as pool:
    results = list(pool.map(attempt, range(100, 108)))
print(results.count("booked"), results.count("class is full"))  # -> 1 7
```

A command-line tool or a queue worker calls `book_place` in the same way. This is the clearest practical benefit of the service layer.

### Step 6: a fake for fast tests

```python
class FakeUnitOfWork:
    def __init__(self, *items: GymClass) -> None:
        self._items = {item.id: item for item in items}
        self.classes: Classes = self
        self.committed = False

    def get_locked(self, class_id: int) -> GymClass | None:
        return self._items.get(class_id)

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *exc: object) -> None: ...

    def commit(self) -> None:
        self.committed = True

fake = FakeUnitOfWork(GymClass(id=5, capacity=0, starts_at=tomorrow))
try:
    book_place(fake, 5, 7, now)
except BookingRefused as error:
    print(error, fake.committed)  # -> class is full False
```

> [!WARNING]
> A fake can't check locks, constraints or the SQL itself. The eight-thread test above needs the real Postgres. Keep a few integration tests for every repository.

### A separate domain model, when you need one

At level 3, the domain class is a plain dataclass, and the repository converts in both directions.

```python
from dataclasses import dataclass
from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

@dataclass
class Wallet:                                   # domain: no SQLAlchemy
    id: int
    cents: int

    def spend(self, cents: int) -> None:
        if cents > self.cents:
            raise ValueError("not enough money")
        self.cents -= cents

class Base(DeclarativeBase): ...

class WalletRow(Base):                          # storage: no rules
    __tablename__ = "wallets"
    id: Mapped[int] = mapped_column(primary_key=True)
    cents: Mapped[int]

def load(session: Session, wallet_id: int) -> Wallet:
    row = session.get_one(WalletRow, wallet_id)
    return Wallet(row.id, row.cents)

def save(session: Session, wallet: Wallet) -> None:
    session.get_one(WalletRow, wallet.id).cents = wallet.cents
```

Every new field now needs a change in two classes and two functions. If you forget to call `save`, the change is lost without an error. That is the price, so ask what you get for it.

## Pitfalls and interview traps

> [!TRAP]
> **`HTTPException` in the service.** Then a worker has to catch a web error. Raise a domain error, and translate it once at the edge.

> [!TRAP]
> **A commit inside a repository.** The next step can fail, and half of the use case is already saved. It also releases the row lock too early.

> [!TRAP]
> **Pass-through layers.** If a service method only calls a repository method with the same name, that layer does nothing for this case. For a simple read, let the router call the query function.

> [!TRAP]
> **Slow calls inside the unit of work.** A payment call of three seconds between `get_locked` and `commit` holds a lock and a pool connection for three seconds. Under load, the whole API waits.

> [!TRAP]
> **"We can swap the database later."** This is rarely the real benefit, and experienced interviewers don't believe it. Say instead: tests, reuse from workers, and rules that are easy to find.

## Interview questions

### Q1. How do you structure a FastAPI service?

I use three or four layers. Routers handle HTTP: they parse the request with Pydantic, call one service function and return a response model. Services contain the use cases. They load data, apply the rules, and own the transaction. The rules themselves are plain functions or methods without I/O. Repositories or query functions contain the SQLAlchemy code.

The benefit I care about most is that a use case can run from anywhere. The same `book_place` works from the API, from a queue worker and in a test.

I don't add every layer everywhere. A simple list endpoint can call a query function directly.

### Q2. What is the difference between layered and clean architecture?

Both separate the same jobs. The difference is the direction of the dependencies.

In the classic layered style, each layer imports the one below it. So the service imports the SQL repository, and the business code depends on storage. In clean architecture, the service defines a small Protocol for what it needs, and the SQL code fits that Protocol. Now all imports point to the business rules.

Hexagonal architecture, or ports and adapters, says the same with other words. The port is the contract, and the adapter is the implementation.

In practice I invert the dependency for external services first, such as payments and email, because I never want to call those in a test. For the database, I decide case by case.

### Q3. The SQLAlchemy session is already a unit of work. Why write a repository or a UoW class?

Often I don't. The session tracks changes and saves them in one transaction, and `session.get` works like a repository. For a small service, the service function takes a `Session`, and queries live in a few named functions.

I add a repository when the queries are complex or repeated, or when loading has rules, such as "always lock this row and load its bookings".

I add a unit of work class when I want to test services without a database, or when one use case needs several repositories in one transaction.

What I avoid is a generic repository with `get`, `list`, `create`, `update` for every table. It hides SQLAlchemy's good features and adds no meaning.

### Q4. Where do you validate data?

In three places, because there are three different questions.

Pydantic answers "is this request well formed?": types, lengths, a valid email. The client gets a 422. The domain answers "is this allowed now?": the class is full, the order is already shipped. That becomes a 409 or similar. The database answers "is it still true when we write?", with unique, foreign key and check constraints.

For uniqueness, Python alone is not enough: two requests can both find that the email is free. So I keep the constraint and convert the `IntegrityError` into a domain error.

I don't query the database inside Pydantic validators. It hides I/O in a place where nobody expects it.

### Q5. What does this print?

```python
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

class Base(DeclarativeBase): ...

class Ticket(Base):
    __tablename__ = "tickets"
    id: Mapped[int] = mapped_column(primary_key=True)
    status: Mapped[str] = mapped_column(default="open")

    def close(self) -> str:
        if self.status != "open":
            return f"cannot close: {self.status}"
        self.status = "closed"
        return "closed"

print(Ticket().close())  # -> cannot close: None
```

`default="open"` is a **column** default. SQLAlchemy uses it when it sends the INSERT, not when Python creates the object. Before the flush, `status` is `None`.

This surprises people who put rules on ORM models and test them without a database. The fix is to set the value in `__init__`, or to map the class as a dataclass with `MappedAsDataclass`, where `default` also applies to the constructor.

This is a real argument for separate domain classes: a part of the ORM model's behaviour needs the database.

### Q6. What is wrong with this code?

```python
class OrderRepository:
    def add(self, order: Order) -> None:
        self.session.add(order)
        self.session.commit()

class OrderService:
    def place(self, order: Order, item_id: int) -> None:
        self.orders.add(order)
        if not self.stock.take_one(item_id):
            raise HTTPException(409, "sold out")
```

The repository commits, so the order is saved before the stock check. When the item is sold out, the client gets a 409, but the order exists. The commit belongs to the service, once, after both steps.

The service also raises `HTTPException`. If a worker calls `place`, it has to handle an HTTP error. I would raise `SoldOut`, and one exception handler maps it to 409.

I would add a test for exactly this: sold out, then check that no order exists.

### Q7. One service function needs another one, and both commit. What do you do?

This is a sign that the transaction is owned at the wrong level. If the inner function commits, the outer one can't roll back that part any more.

I split the inner function in two. The part that does the work takes a session or a unit of work and doesn't commit. The public use case opens the transaction, calls the work function and commits. Other use cases then call the work function inside *their* transaction.

The rule for the team is simple: only the outermost use case commits.

A savepoint, with `session.begin_nested()`, is right when the inner part may fail and the outer part should go on. It is not a way to hide unclear ownership. If the two parts may succeed separately, an event after the commit is often the better design.

### Q8. Should ORM models and domain models be separate classes?

By default I keep one class. SQLAlchemy models are normal Python classes, so they can have methods, and I can build them in tests. The session tracks changes, so I don't write mapping code.

I separate them in three situations. The tables have a very different shape from the business concept, for example a legacy schema. The rules are complex, and I want to change them without thinking about loading and flushes. Or the domain must run where there is no database.

The cost is real. Every field exists twice, and I lose change tracking. For a CRUD service, that is only typing.

I always separate a third kind of class: the Pydantic models of the API. Tables and the public contract must be able to change independently, because old mobile versions depend on the contract.

### Q9. What should a service return: an ORM object, a Pydantic model or something else?

I decide by what is safe after the transaction. After the commit, attributes of an ORM object are expired by default. When the session is closed, reading one raises `DetachedInstanceError`. With an async session, lazy loading fails too. So returning an ORM object is a promise that everything needed is loaded.

For simple services, I return the ORM object with `expire_on_commit=False` and explicit eager loading, and the router's response model converts it.

For larger ones, I return a small frozen dataclass with what the caller needs. It is clear and safe, and workers can use it too.

I avoid returning the API's response model. Then a change in the JSON changes the business code.

### Q10. Do read endpoints have to go through all the layers?

No. Rules protect changes. A list screen usually has no rules, only filters, and it needs fields from several tables.

So I let the router call a query function that selects exactly those columns and returns simple rows. No entities, no repository for each table, no lazy loading by accident. It is fast and easy to tune.

This is a light form of **CQRS**: commands go through the domain, queries take the short path. I don't mean two databases. That is a much bigger step, with data that is late.

Authorisation must not be skipped. The filter "only this user's rows" belongs in the query function, and I test it.

### Q11. A use case must save a booking and charge a card. Where does the payment call go?

Not in the middle of the transaction. The call can take seconds, and the row lock and the connection would be held all that time. A rollback also can't undo a charge.

I use three steps. In the first transaction, I save the booking as `pending_payment`, and commit. Then I call the provider without an open transaction, with an idempotency key made from the booking id. In a second transaction, I set `confirmed` or `failed`.

If the process dies in between, the booking stays pending. A job looks for old pending rows and asks the provider what happened. If the provider also sends webhooks, those complete the booking.

The service depends on a `PaymentGateway` Protocol, so I can test "charged but we crashed" with a fake.

> [!SENIOR]
> The architecture question behind this is "what are the states between two systems?". A senior answer names the state `pending`, and says who repairs it. The diagram of layers is less important.

### Q12. How does this compare to clean architecture in a mobile app?

The idea is the same: rules in the middle, frameworks at the edges, contracts between them. The reasons are partly different.

In an app, a repository often hides whether data comes from the network or a local cache. On the server, the database is the source of truth, so the repository mostly hides *how* objects are loaded and locked. An app has one user, and state that lives for a long time. A server has many requests at once, and each one starts with empty memory. So shared state must be in the database, and concurrency is part of the use case.

I would also use less ceremony. Mobile projects often have a class for each use case and three models for each entity. In Python, a function and two models are usually enough.

### Q13. A team applies clean architecture strictly. Adding one field changes nine files. What do you do?

First I look at facts, because this discussion easily becomes a matter of taste. I take the last few pull requests and ask which abstraction helped: a test that needed it, a second implementation, a rule in one place.

Usually there are two groups. A few use cases have real rules, and the structure helps there. Most are CRUD, and there it is only copying.

So I propose two allowed paths. Simple features: router, query or service function, ORM model, API models. Complex features: the full structure. We write down when to use which, with one example of each in the code.

Then we remove the empty layers when we touch a feature, not in one big rewrite. I measure the result by how long a small change takes.

> [!SENIOR]
> Removing an abstraction is as much an architecture decision as adding one. Say that you would do it, and how you would keep the team together on it.

### Q14. When is this architecture too much, and how do you notice that you need more?

It is too much for a prototype, an internal tool or a service that mostly copies data.

A few signs tell me that I need more. The same rule appears in two endpoints. A worker imports from a router. A test for one rule needs a login, five tables and a mock. Or people are afraid to change a function because it does everything.

Then I move one thing: the use case leaves the router and becomes a function. That single step gives most of the value. Repositories, Protocols and separate domain classes come later, only where they solve a problem I can name.

## Problem solving

### Problem 1: Take the fat endpoint apart

This endpoint redeems a gift card. Keep the behaviour, but make the rule testable without HTTP, and close the race when the same code is sent twice.

```python
@app.post("/gift-cards/{code}/redeem")
def redeem(code: str, user: CurrentUser, db: Db):
    card = db.scalar(select(GiftCard).where(GiftCard.code == code))
    if not card or card.used_by or card.expires_on < date.today():
        raise HTTPException(400, "invalid card")
    card.used_by = user.id
    user.credit_cents += card.cents
    db.commit()
    return {"credit": user.credit_cents}
```

#### Solution

Separate three things: the rule (pure), the use case (load, decide, save) and the HTTP part. The rule becomes a method.

```python
import os
from datetime import date
from sqlalchemy import create_engine, select
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

class Base(DeclarativeBase): ...
class CardRefused(Exception): ...

class User(Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    credit_cents: Mapped[int]

class GiftCard(Base):
    __tablename__ = "gift_cards"
    code: Mapped[str] = mapped_column(primary_key=True)
    cents: Mapped[int]
    expires_on: Mapped[date]
    used_by: Mapped[int | None]

    def redeem_for(self, user: User, today: date) -> None:
        if self.used_by is not None or self.expires_on < today:
            raise CardRefused(self.code)
        self.used_by = user.id
        user.credit_cents += self.cents
```

The use case locks the card first. A second request waits, then sees `used_by`.

```python
def redeem(session: Session, code: str, user_id: int, today: date) -> int:
    with session.begin():
        card = session.scalar(
            select(GiftCard).where(GiftCard.code == code).with_for_update()
        )
        if card is None:
            raise CardRefused(code)
        user = session.get_one(User, user_id, with_for_update=True)
        card.redeem_for(user, today)
        return user.credit_cents

engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.create_all(engine)
today = date(2026, 12, 1)
with Session(engine) as s, s.begin():
    s.add_all([User(id=1, credit_cents=100),
               GiftCard(code="GIFT", cents=500, expires_on=today)])

with Session(engine) as s:
    print(redeem(s, "GIFT", 1, today))  # -> 600
with Session(engine) as s:
    try:
        redeem(s, "GIFT", 1, today)
    except CardRefused:
        print("refused")                # -> refused
```

The router keeps two lines: call `redeem`, and map `CardRefused` to an error response. The user row is locked too, because another request may change the credit at the same time. All code must lock in the same order, card then user, or deadlocks become possible.

## Recap

- Router: HTTP. Service: the use case and its transaction. Domain: rules. Repository: loading and storing.
- Imports point towards the business rules. Contracts are small Protocols beside the service.
- Clean, hexagonal and onion are three names for almost the same idea.
- Repositories never commit. Only the outermost use case does.
- The SQLAlchemy session is already a unit of work. Wrap it only for a reason you can name.
- One class for table and domain is a good default. Keep API models separate.
- Column defaults are applied at flush, so they are `None` in tests without a database.
- Raise domain errors, and map them to HTTP once.
- Don't call slow external services inside a transaction. Save a `pending` state instead.
- Reads may take a short path. Simple features don't need all the layers.
