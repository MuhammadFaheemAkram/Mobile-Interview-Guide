---
title: "Pydantic: Validation and Serialisation"
summary: "How Pydantic turns untrusted JSON into typed objects and back: conversion rules, validators, aliases, unions, PATCH models, settings and what it all costs."
level: core
tags: [pydantic, validation, serialisation, fastapi, settings]
checked: 2026-12-23
---

## Overview

Data from outside is only text. A client can send a missing field, a wrong type or a negative price. **Pydantic** is the library that stands at this border. You describe the data once, as a class with type hints, and Pydantic does two jobs:

- **Validation** (going in): take a dict or JSON, convert and check it, and give you a typed object or a full list of errors.
- **Serialisation** (going out): take the object and produce a dict or JSON.

FastAPI uses it for every request body and response. You also use it alone: for settings, webhooks, queue messages and answers from other services.

Interviewers ask about it because API bugs often live here: a `PATCH` that erases data, a secret that leaks, a field name that breaks the app. They want to hear the rules behind it.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** a Pydantic model is close to a `Codable` struct, a `@Serializable` class or a `freezed` class with JSON support. Two differences matter. Pydantic **converts** by default (`"5"` becomes `5`), where `Codable` fails. And it collects **all** errors, where a decoder usually stops at the first one.

## How it works under the hood

### A class becomes a validator

When Python creates your model class, Pydantic reads the hints and builds a **core schema**, a plan of all the checks. A compiled part written in Rust, `pydantic-core`, runs that plan for each object. This gives you two practical rules:

- Building the class is slow, using it is fast. Create models at import time, not inside a function.
- The more you say with types and `Field`, the more runs in Rust. Each Python validator you add is a call back into slower Python.

### The path of one value

```mermaid
flowchart TD
  A["Raw value"] --> B["Before validators"]
  B --> C["Type conversion and Field limits"]
  C --> D["After validators"]
  D --> E["All fields done"]
  E --> F["Model validator, mode after"]
  F --> G["Your object"]
```

If a field fails, Pydantic notes the error and goes on with the other fields. The model validator with `mode="after"` runs only if all fields are good.

### What is converted: lax and strict

The default mode is **lax**: convert when it is reasonably safe, otherwise fail.

| Input | Target | Lax result |
| --- | --- | --- |
| `"5"` or `5.0` | `int` | `5` |
| `5.5` | `int` | error, it would lose data |
| `5` | `str` | error |
| `"yes"` or `1` | `bool` | `True` |
| `"2026-12-23T10:00:00Z"` | `datetime` | a datetime with time zone |

**Strict** mode accepts only the right type. One detail surprises people: JSON has no date type, so strict mode still accepts a date string when it parses **JSON**, but not when it gets a Python dict.

### Validation is not repeated later

By default, checks run when the object is created and not when you change it. `item.qty = "oops"` is accepted. Set `validate_assignment=True` to check changes, or `frozen=True` to forbid them.

Unknown fields are **ignored** by default. `extra="forbid"` turns them into errors.

### Which fields were sent

Each object remembers the field names that came from the input in `model_fields_set`. So Pydantic knows the difference between "the client sent `null`" and "the client sent nothing". That is what makes a correct `PATCH` possible.

## Code examples

### Declare, validate, read the errors

```python
from decimal import Decimal
from typing import Annotated

from pydantic import BaseModel, Field, ValidationError


class Item(BaseModel):
    sku: Annotated[str, Field(min_length=3, max_length=20)]
    qty: Annotated[int, Field(ge=1, le=99)] = 1
    price: Annotated[Decimal, Field(gt=0, decimal_places=2)]


item = Item.model_validate({"sku": "TEA-1", "qty": "2", "price": "4.50"})
print(repr(item))
print(item.model_dump())
print(item.model_dump_json())
```

```text
Item(sku='TEA-1', qty=2, price=Decimal('4.50'))
{'sku': 'TEA-1', 'qty': 2, 'price': Decimal('4.50')}
{"sku":"TEA-1","qty":2,"price":"4.50"}
```

`model_dump()` gives a dict with Python objects. `model_dump_json()` gives JSON text. A `Decimal` becomes a **string** in JSON, so no digit is lost. Tell the mobile team, because they must parse it as a decimal too.

```python
try:
    Item.model_validate_json('{"sku": "T", "qty": 0}')
except ValidationError as exc:
    for e in exc.errors():
        print(e["loc"], e["type"], "|", e["msg"])
```

```text
('sku',) string_too_short | String should have at least 3 characters
('qty',) greater_than_equal | Input should be greater than or equal to 1
('price',) missing | Field required
```

`type` is a stable code for programs. `msg` is English text for developers.

### Rules of your own

Look for a ready constraint first. When there is none, write a validator. It gets a value and returns the value to keep, or raises `ValueError`:

```python
from datetime import date
from typing import Annotated, Self

from pydantic import AfterValidator, BaseModel, BeforeValidator, model_validator


def split_commas(value: object) -> object:
    return value.split(",") if isinstance(value, str) else value


def known_country(value: str) -> str:
    if value not in {"PK", "GB", "DE"}:
        raise ValueError("unknown country code")
    return value


Tags = Annotated[list[str], BeforeValidator(split_commas)]
Country = Annotated[str, AfterValidator(known_country)]


class Trip(BaseModel):
    country: Country
    tags: Tags = []
    start: date
    end: date

    @model_validator(mode="after")
    def check_dates(self) -> Self:
        if self.end < self.start:
            raise ValueError("end must not be before start")
        return self


t = Trip(country="PK", tags="food,city", start="2026-12-01", end="2026-12-05")
print(t.tags)  # -> ['food', 'city']
```

- **Before** sees the raw input, which can be anything, so check its type. Use it to repair a format.
- **After** sees the converted value. This is the normal choice.
- **Wrap** gets the value and a `handler` to call. Use it to run code on both sides, for example to log or give a fallback.
- A **model validator** is for rules between fields.

`Country` is now a reusable type. There is also a decorator, `@field_validator("country")`, for a rule that belongs to one model.

### Python names inside, camelCase outside

Python uses `snake_case`, most mobile JSON uses `camelCase`. Let one base model translate:

```python
from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel


class ApiModel(BaseModel):
    model_config = ConfigDict(
        alias_generator=to_camel,
        validate_by_name=True,  # Python code may use the real name
    )


class Profile(ApiModel):
    first_name: str
    avatar_url: str | None = None


p = Profile.model_validate({"firstName": "Sara"})
print(p.first_name)                     # -> Sara
print(p.model_dump())                   # -> {'first_name': 'Sara', 'avatar_url': None}
print(p.model_dump_json(by_alias=True))  # -> {"firstName":"Sara","avatarUrl":null}
```

FastAPI uses aliases for responses automatically. Your own `model_dump()` doesn't, unless you pass `by_alias=True` or set `serialize_by_alias=True`.

### Create, read and update models

The client may send different fields than it may see, so use three models. Here is the full flow with a SQLAlchemy model (SQLite in memory keeps it short):

```python
from typing import Annotated

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from pydantic import BaseModel, Field
from sqlalchemy import StaticPool, create_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

Name = Annotated[str, Field(min_length=1, max_length=50)]


class UserCreate(BaseModel):
    name: Name
    password: str


class UserUpdate(BaseModel):
    name: Name = ""          # not nullable: sending null is an error
    bio: str | None = None   # nullable: sending null clears it


class UserRead(BaseModel):
    id: int
    name: str
    bio: str | None
```

The default in `UserUpdate` is never used as data. It only makes the field optional. Next, the table and the endpoints:

```python
class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str]
    bio: Mapped[str | None]
    password_hash: Mapped[str]


engine = create_engine(
    "sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False}
)
Base.metadata.create_all(engine)
app = FastAPI()


@app.post("/users", status_code=201, response_model=UserRead)
def create_user(body: UserCreate):
    with Session(engine, expire_on_commit=False) as db:
        user = User(name=body.name, bio="Hello", password_hash="not-real")
        db.add(user)
        db.commit()
        return user
```

```python
@app.patch("/users/{user_id}", response_model=UserRead)
def update_user(user_id: int, body: UserUpdate):
    with Session(engine, expire_on_commit=False) as db:
        user = db.get(User, user_id)
        if user is None:
            raise HTTPException(404, "User not found")
        for field, value in body.model_dump(exclude_unset=True).items():
            setattr(user, field, value)
        db.commit()
        return user


c = TestClient(app)
print(c.post("/users", json={"name": "Ali", "password": "x"}).json())
print(c.patch("/users/1", json={"name": "Omar"}).json())
print(c.patch("/users/1", json={"bio": None}).json())
print(c.patch("/users/1", json={"name": None}).status_code)
```

```text
{'id': 1, 'name': 'Ali', 'bio': 'Hello'}
{'id': 1, 'name': 'Omar', 'bio': 'Hello'}
{'id': 1, 'name': 'Omar', 'bio': None}
422
```

The second call kept `bio`, because it was not sent. The third one cleared it. The endpoint returns a `User` row and `UserRead` picks only its own fields, so the hash stays inside.

> [!TIP]
> FastAPI reads attributes from ORM objects for you when it builds a response. When you call `UserRead.model_validate(user)` yourself, you need `from_attributes=True` in the call or in the config.

### One of several shapes

A payment is a card **or** a wallet. A **discriminated union** looks at one field, the tag, to choose the model:

```python
from typing import Annotated, Literal

from pydantic import BaseModel, Field, ValidationError


class Card(BaseModel):
    type: Literal["card"]
    token: str


class Wallet(BaseModel):
    type: Literal["wallet"]
    phone: str


Method = Annotated[Card | Wallet, Field(discriminator="type")]


class Plain(BaseModel):
    method: Card | Wallet


class Tagged(BaseModel):
    method: Method


for model in (Plain, Tagged):
    try:
        model.model_validate({"method": {"type": "wallet"}})
    except ValidationError as exc:
        print(model.__name__, [e["loc"] for e in exc.errors()])
```

```text
Plain [('method', 'Card', 'type'), ('method', 'Card', 'token'), ('method', 'Wallet', 'phone')]
Tagged [('method', 'wallet', 'phone')]
```

The plain union tried every model and reported all failures. The tagged one names the real problem. It is also faster and gives a clean OpenAPI schema for Swift enums or Dart sealed classes.

### Control the output

```python
from datetime import datetime, timezone
from decimal import Decimal

from pydantic import BaseModel, Field, computed_field, field_serializer


class Invoice(BaseModel):
    net: Decimal
    vat: Decimal
    issued_at: datetime
    internal_note: str = Field("", exclude=True)

    @computed_field
    @property
    def total(self) -> Decimal:
        return self.net + self.vat

    @field_serializer("issued_at")
    def to_utc(self, value: datetime) -> str:
        return value.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


when = datetime.fromisoformat("2026-12-23T15:00:00+05:00")
inv = Invoice(net="10.00", vat="2.00", issued_at=when, internal_note="late payer")
print(inv.model_dump_json())
```

```text
{"net":"10.00","vat":"2.00","issued_at":"2026-12-23T10:00:00Z","total":"12.00"}
```

### Settings from the environment

`pydantic-settings` fills a model from environment variables, so a wrong configuration stops the app at start-up:

```python
import os

from pydantic import PostgresDsn, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="SHOP_", env_file=".env")

    database_url: PostgresDsn
    jwt_secret: SecretStr
    debug: bool = False


os.environ["SHOP_DATABASE_URL"] = "postgresql://app@db.example.com/shop"
os.environ["SHOP_JWT_SECRET"] = "change-me"
settings = Settings()
print(settings.debug, settings.jwt_secret)       # -> False **********
print(settings.jwt_secret.get_secret_value())    # -> change-me
```

A real environment variable wins over the `.env` file, which is only for local development. `SecretStr` hides the value when someone prints or logs the object.

### What it costs

An order with 1,000 lines, measured on my machine:

| Work | Time |
| --- | --- |
| `json.loads` only, no checks | 0.34 ms |
| `model_validate_json(raw)` | 0.50 ms |
| `json.loads`, then `model_validate` | 0.66 ms |
| `model_dump_json()` | 0.21 ms |
| `model_dump`, then `json.dumps` | 0.64 ms |

Validation is cheap next to a database query. If you have JSON text, use the `_json` methods: they skip the step of building Python dicts.

## Pitfalls and interview traps

> [!TRAP]
> **`PATCH` with `model_dump()` and no `exclude_unset`.** Fields that the client didn't send get their defaults, so a rename also clears the bio. No error appears, only lost data.

> [!TRAP]
> **`str | None` does not mean optional.** `bio: str | None` is **required** and may be null. `bio: str | None = None` may be left out. The type says which values are allowed, the default says if the field can be missing.

> [!TRAP]
> **Business checks inside validators.** "Is this email already used?" needs the database. A validator is synchronous, so the query blocks the event loop. And two requests can both pass the check. Use the service and a unique constraint.

> [!TRAP]
> **`model_dump()` of a nested subclass.** If a field is typed `User` and you put an `AdminUser` in it, only the fields of `User` come out. This protects you from leaks, but surprises people who expect polymorphism.

> [!TRAP]
> **`model_construct()` for speed.** It skips validation, so wrong data goes in silently. For small models it isn't even faster: building 1,000 items took 1.6 ms against 0.7 ms for the normal constructor in my test.

> [!WARNING]
> Error details contain the rejected `input`. If you log or return them unchanged, a password can end up in a log file. Use `exc.errors(include_input=False)`, or `hide_input_in_errors=True` for the text form.

## Interview questions

### Q1. What does Pydantic do, and where do you use it?

It turns data I don't trust into typed objects, or gives me a list of what is wrong. I declare a class with type hints, and Pydantic validates, converts and serialises based on them. It also creates a JSON Schema, which FastAPI uses for the documentation.

I use it at every border of the system: request bodies, responses, environment settings, webhook payloads, queue messages and answers from other APIs.

Inside the border I don't need it everywhere. A plain dataclass or the ORM object is fine there. The principle is "parse once at the edge, then trust the types". Checking the same data in each layer costs time and hides who is responsible.

### Q2. A client sends "5" for an int field. What happens, and is that good?

By default it is accepted and becomes `5`. Pydantic's lax mode converts when no information is lost. `"5.5"` for an int fails, and so does the number 5 for a `str` field.

It is useful, because query strings, headers and environment variables are always text.

The downside is that sloppy clients stay hidden. If I get `"yes"` for a boolean, it is probably a bug in the client. For money or for messages between our own services I turn on strict mode, for one field or for the whole model.

I decide this before the release. Turning on strict later can break existing apps.

### Q3. Explain the different kinds of validators.

A **before** validator gets the raw input. I use it to repair a format, for example to split a comma-separated string. It can get any type, so it must check.

An **after** validator gets the converted value. It is the safest and most common: the value is already an `int` or a `date`, and I only test my rule.

A **wrap** validator surrounds the normal validation and decides when to call it. I need it rarely, for example to replace an invalid value with a default and log it. A **plain** validator replaces the normal validation completely.

For a rule between fields, like "end after start", I use a model validator with `mode="after"`. It runs only when every field is valid.

Before writing any of them, I check if `Field` can do it. It is faster and it appears in the OpenAPI schema.

### Q4. What does this print?

```python
from pydantic import BaseModel


class Job(BaseModel):
    name: str
    retries: int = 3


job = Job(name="sync", retires=5)
job.retries = "many"
print(job)  # -> name='sync' retries='many'
```

Two silent problems.

`retires` is a spelling mistake. Unknown fields are ignored by default, so there is no error and `retries` was `3`.

Then I assign text to an `int` field. Pydantic validates on creation only, so the wrong value is stored. When you serialise this object later, you get a warning and still the wrong value.

I would set `extra="forbid"` for the first, and `validate_assignment=True` or `frozen=True` for the second. A type checker finds both, which is one more reason to run it in CI.

### Q5. How do you implement PATCH correctly?

The difficulty is that three things look similar: a new value, an explicit `null` and a field that was not sent.

I create an update model where each field has a default, so all are optional. In the endpoint I call `body.model_dump(exclude_unset=True)`. That returns only the fields that were in the request, and I set those on the ORM object.

The types say which fields can be cleared. `bio: str | None` accepts `null`, and a name typed as `str` rejects it.

On the client side there is the same problem. Many Swift and Kotlin encoders leave out nil values, so the app can't say "clear this". We agree on it with the mobile team and test it. Two people editing at the same time is a separate problem, solved with a version number or an ETag.

### Q6. Should an API ignore or reject unknown fields?

It depends on who sends the data.

For requests from our clients I prefer to reject, with `extra="forbid"`. A misspelled optional field gives a clear `422` during development, and nobody thinks a setting was saved when it was not. The price is that a new app talking to an old server fails, for example during a rolling deployment or after a rollback. So the server is released first.

For data from other systems, such as webhooks or partner APIs, I always ignore. They add new fields at any time, and that must not break us.

For our own responses, the mobile app must ignore unknown fields too. Otherwise we can never add anything. The rule for old app versions is: adding is safe, removing or changing is not.

### Q7. How do you handle camelCase in JSON and snake_case in Python?

With aliases in one base model. I set `alias_generator=to_camel` and all API models inherit from it. The Python code keeps `first_name`, and the JSON has `firstName`. FastAPI uses the alias in requests, in responses, in the error location and in the OpenAPI schema.

I also set `validate_by_name=True`, so that my own code and tests can create objects with Python names.

One trap: `model_dump()` uses Python names unless I ask for `by_alias=True`. If I put such a dict into a cache or send it to a queue, the format differs from the API. So I decide explicitly.

For renaming a field without breaking old apps, `AliasChoices` accepts both the old and the new name on input for a while.

### Q8. What is wrong with this code?

```python
class UserOut(BaseModel):
    id: int
    email: str
    orders: list["OrderOut"]

@app.post("/users")
async def create(user: UserOut) -> UserOut:
    exists = await db.scalar(select(User).where(User.email == user.email))
    if exists:
        raise HTTPException(409)
    db.add(User(**user.model_dump()))
    await db.commit()
    return user
```

The output model is used as input. The client can choose the `id` and must send `orders`. If someone adds `is_admin` to the model for display, a client can set it. That is mass assignment.

`User(**user.model_dump())` passes everything to the database model, and `orders` would be a list of dicts where SQLAlchemy expects `Order` objects, so it fails.

The check for an existing email has a race: two requests can both see nothing. The unique constraint must decide, and I catch the `IntegrityError` and return `409`.

`db` looks like a global session shared by all requests. It should come from a dependency.

I would write `UserCreate` with only the allowed fields, and return `UserRead` built from the saved row.

### Q9. When do you use a discriminated union?

When one field decides the shape of the rest: payment methods, chat message types, events. Each model has a `Literal` tag, and I say `Field(discriminator="type")`.

Without it, Pydantic tries the models and picks the best match. If all fail, the client gets errors from every model, and nobody can read that. With the tag it checks one model and gives errors for that one. A union without a tag can also pick the wrong model when two shapes overlap.

The risk is evolution. An old app that receives a new type must not crash. We agree that clients have an "unknown" case, or the server sends new types only to app versions that know them.

### Q10. An endpoint became slow after someone added validators. How do you analyse it?

First I measure, because validation is rarely the main cost. I profile the endpoint with a real payload and compare the time in the database, in validation and in serialisation.

If it is validation, I look for three things:

- A validator that does I/O, such as a query per item. I move it to the service and do it once for the whole list.
- A Python validator on each element of a huge list. I replace it with a `Field` constraint, which runs in Rust.
- A model or `TypeAdapter` that is created inside the function. I move it to module level.

Then I question the payload. If one request holds 50,000 items, `max_length` on the list helps more than any tuning. It also protects against abuse.

> [!SENIOR]
> FastAPI parses and validates the body on the event loop, even for a `def` endpoint. A few hundred milliseconds there delay every other request of the worker. So mention the size limit and where the CPU work runs, not only the speed of the library.

### Q11. Do you share Pydantic models between the API and the database layer?

Normally I keep them apart. The API models are a contract with clients, and the SQLAlchemy models describe tables. They change for different reasons. I may split a table or rename a column, and an app version from last year must still work.

Libraries such as SQLModel combine both in one class. For a small service or a prototype that saves typing. With growth, one class gets too many jobs.

The cost of separate models is mapping code. With `from_attributes` and `exclude_unset`, most of it is one line.

I add a third layer, plain domain objects, only where there are real business rules to protect.

### Q12. You need to rename a response field that three mobile versions use. How?

I can't rename it in one step, because users with old versions don't update.

I add the new field next to the old one and fill both, for example with a `computed_field` for the old name, marked `deprecated` so it shows in the OpenAPI schema. New app versions read the new field. For input I accept both names with `AliasChoices`.

Then I measure. Requests carry the app version in a header, so I can see how much traffic still comes from old versions. When it is under the limit we agreed with the product team, I remove the old field.

> [!SENIOR]
> Add the safety net: a CI job compares the OpenAPI schema with the released one and fails on a breaking change. Then a rename can't happen by accident, whoever edits the model.

## Problem solving

### Problem 1: The order request

Model the body of `POST /orders` for a mobile client: camelCase JSON, 1 to 50 lines, no product twice, `deliverAt` must have a time zone, and unknown fields are errors. The server calculates the number of pieces.

#### Solution

Use the types for as much as possible. Only "no product twice" needs a validator:

```python
from typing import Annotated, Self

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field
from pydantic import ValidationError, model_validator
from pydantic.alias_generators import to_camel


class ApiModel(BaseModel):
    model_config = ConfigDict(
        alias_generator=to_camel, validate_by_name=True, extra="forbid"
    )


class Line(ApiModel):
    product_id: int
    qty: Annotated[int, Field(ge=1, le=99)]


class OrderCreate(ApiModel):
    lines: Annotated[list[Line], Field(min_length=1, max_length=50)]
    deliver_at: AwareDatetime

    @model_validator(mode="after")
    def no_duplicates(self) -> Self:
        ids = [line.product_id for line in self.lines]
        if len(ids) != len(set(ids)):
            raise ValueError("a product may appear only once")
        return self

    def pieces(self) -> int:
        return sum(line.qty for line in self.lines)
```

```python
line = {"productId": 7, "qty": 2}
good = {"lines": [line], "deliverAt": "2026-12-24T09:00:00+05:00"}
print(OrderCreate.model_validate(good).pieces())

for change in (
    {"lines": []},
    {"lines": [line, line]},
    {"deliverAt": "2026-12-24T09:00:00"},
    {"total": 1},
):
    try:
        OrderCreate.model_validate(good | change)
    except ValidationError as exc:
        print(exc.errors()[0]["loc"], exc.errors()[0]["type"])
```

```text
2
('lines',) too_short
() value_error
('deliverAt',) timezone_aware
('total',) extra_forbidden
```

The location of the duplicate error is empty, because the rule belongs to the whole model. Say also what is **not** checked here: whether the products exist and are in stock. That is the job of the service.

### Problem 2: One bad event must not lose the batch

A provider sends a list of events. New event types appear without warning. Today one unknown type makes the whole list fail. Process the known events and report the rest.

#### Solution

Validate each event alone. A `TypeAdapter` gives validation methods to any type, here a union. Create it once, at module level:

```python
from typing import Annotated, Literal

from pydantic import BaseModel, Field, TypeAdapter, ValidationError


class Paid(BaseModel):
    type: Literal["paid"]
    order_id: int


class Refunded(BaseModel):
    type: Literal["refunded"]
    order_id: int
    amount: str


Event = Annotated[Paid | Refunded, Field(discriminator="type")]
event_adapter: TypeAdapter[Paid | Refunded] = TypeAdapter(Event)


def parse(batch: list[dict]) -> tuple[list[Paid | Refunded], list[str]]:
    good, bad = [], []
    for raw in batch:
        try:
            good.append(event_adapter.validate_python(raw))
        except ValidationError as exc:
            bad.append(exc.errors(include_input=False)[0]["type"])
    return good, bad


events, problems = parse(
    [{"type": "paid", "order_id": 1}, {"type": "disputed"}, {"type": "refunded"}]
)
print(events)    # -> [Paid(type='paid', order_id=1)]
print(problems)  # -> ['union_tag_invalid', 'missing']
```

The two problems need different reactions. `union_tag_invalid` is a new type: count it and go on. `missing` in a known type means that the contract changed: store the raw event and raise an alert.

## Recap

- Pydantic validates at the border and serialises on the way out. Inside, trust the types.
- Lax mode converts safe values. Strict mode doesn't. Unknown fields are ignored unless you forbid them.
- Validation runs on creation, not on assignment, by default.
- Prefer types and `Field` limits. Then an after validator. A model validator is for rules between fields.
- `str | None` allows null. Only a default makes a field optional.
- `PATCH` needs `model_dump(exclude_unset=True)`.
- Separate create, update and read models stop mass assignment and leaks.
- One base model with an alias generator gives camelCase JSON and `snake_case` Python.
- A discriminated union gives clear errors and maps to sealed classes in the app.
- Use `model_validate_json` and `model_dump_json`, and limit the size of lists.
