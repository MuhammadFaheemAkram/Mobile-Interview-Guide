---
title: Async, Property-Based and Contract Tests
summary: "How pytest runs async code and its event loops, how Hypothesis finds and shrinks bugs, and how contract tests stop an API from breaking installed mobile apps."
level: advanced
tags: [pytest, asyncio, hypothesis, contract-testing, openapi]
checked: 2026-12-23
---

## Overview

A normal test calls a function with one example and checks one answer. Three kinds of bug escape it easily:

- **Timing bugs.** Two coroutines run at once and spoil each other's data. An **async test** can create that situation on purpose.
- **Inputs nobody thought of.** An empty list, one cent for two people, a strange character. A **property-based test** generates inputs for you.
- **Broken agreements.** The server renames a field, its own tests stay green, and an app that is already installed crashes. A **contract test** checks what the client really needs.

Interviewers use this topic to see if you go further than "I write unit tests". You don't need all three everywhere. The senior part is knowing which risk each one covers and what it costs.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** Swift Testing and `flutter_test` run `async` tests out of the box. pytest does not: it needs a plugin. Snapshot tests exist here too, but they compare JSON, not pixels.

## How it works under the hood

### Who runs an async test

Calling an `async def` function only creates a coroutine object. Someone must run it on an event loop. pytest alone doesn't, so an async test without a plugin **fails** with "async def functions are not natively supported".

Two plugins are common:

| | pytest-asyncio | AnyIO plugin |
| --- | --- | --- |
| Installed with | Separate package | Comes with FastAPI (through Starlette) |
| Mark a test | `@pytest.mark.asyncio` | `@pytest.mark.anyio` |
| No marks needed | `asyncio_mode = "auto"` | `anyio_mode = "auto"` |
| Loops | asyncio | asyncio and Trio |

Choose one per project. In strict mode, the default of both, you mark every async test. In auto mode the plugin takes every async test and fixture. In strict mode, an async fixture for pytest-asyncio needs `@pytest_asyncio.fixture`.

Async tests still run **one after another**. Only the code inside one test is concurrent.

### Fixture scope and loop scope

This is the part that confuses people. By default pytest-asyncio gives **each test function its own event loop**. That is good isolation. But a database connection belongs to the loop that opened it.

So a session-wide engine, created on one loop and used on another, breaks:

```mermaid
flowchart TD
  E["Engine fixture, whole session"] --> L1["Loop A"]
  L1 --> C["Open connection"]
  T["Test function"] --> L2["Loop B"]
  L2 -->|uses| C
  C --> X["Error: attached to a different loop"]
```

There are two settings to know. `scope` says how long the fixture **value** lives. `loop_scope` says on which **loop** it runs. The loop must live at least as long as the value, and the tests must use the same one.

### How Hypothesis finds a bug

With Hypothesis you describe the inputs with **strategies** (`st.integers()`, `st.lists(...)`), and you write a rule that must hold for all of them. This rule is the **property**.

```mermaid
flowchart TD
  G["Generate an input"] --> R["Run the test"]
  R --> Q{"Failed?"}
  Q -->|no| N{"100 passed?"}
  N -->|no| G
  N -->|yes| P["Test passes"]
  Q -->|yes| S["Shrink: try simpler inputs"]
  S --> M["Report and save the simplest failure"]
```

**Shrinking** is what makes it practical. The first failure may be `total=73921, people=17`. Hypothesis then looks for a simpler input that still fails, and shows you `total=1, people=2`.

Failures are saved in the `.hypothesis` folder, so the next run tries them first. When the environment looks like CI, Hypothesis loads its `ci` profile: the same inputs on every run and no time limit per input.

### Where do properties come from?

You can't write `assert f(x) == expected`, because you don't know `x`. These patterns help:

| Pattern | Example |
| --- | --- |
| Something is preserved | Parts of a bill add up to the total |
| Round trip | `decode(encode(x)) == x` |
| Same as a simple version | Fast search equals a plain loop |
| Doing it twice changes nothing | Normalising a phone number |
| Never crashes | A valid body never gives a `500` |

### What a contract test checks

A **contract** is what one client needs from one API: this request gives this status and at least these fields. The client team writes it down. The server's CI checks every contract before a deploy.

That is different from an end-to-end test. Client and server never run together, so it is fast and doesn't need a shared environment.

## Code examples

The tests below are in normal `test_*.py` files and run with `pytest`. They use this configuration:

```toml
[tool.pytest]
asyncio_mode = "auto"
asyncio_default_fixture_loop_scope = "function"
```

### Test a race without real waiting

This ticket desk has a classic bug. It checks, then waits for the payment, then changes the number:

```python
import asyncio
from collections.abc import Awaitable, Callable


class TicketDesk:
    def __init__(self, left: int, pay: Callable[[], Awaitable[None]]) -> None:
        self.left = left
        self.pay = pay

    async def buy(self) -> bool:
        if self.left == 0:
            return False
        await self.pay()  # another buyer can run here
        self.left -= 1
        return True
```

The test needs two buyers inside `buy` at the same time. No real delay is necessary. `asyncio.sleep(0)` gives control to the loop exactly once:

```python
async def pay_later() -> None:
    await asyncio.sleep(0)


async def test_last_ticket_is_sold_once():
    desk = TicketDesk(left=1, pay=pay_later)
    async with asyncio.timeout(1):  # a deadlock fails, it doesn't hang CI
        results = await asyncio.gather(desk.buy(), desk.buy())
    assert sorted(results) == [False, True]
```

It fails every time, not only sometimes:

```text
E       assert [True, True] == [False, True]
```

The fix is to take the ticket **before** the `await`, and give it back if the payment fails:

```python
class SafeTicketDesk(TicketDesk):
    async def buy(self) -> bool:
        if self.left == 0:
            return False
        self.left -= 1  # no await between check and change
        try:
            await self.pay()
        except BaseException:  # also covers cancellation
            self.left += 1
            raise
        return True
```

With `SafeTicketDesk` the same test passes. This protects one process. With several workers, the count must live in the database, as in the Transactions, Isolation and Locking topic.

### Share an async engine between tests

Creating an engine per test is slow. To share it, the fixture **and** the tests must use the session loop:

```toml
[tool.pytest]
asyncio_mode = "auto"
asyncio_default_fixture_loop_scope = "session"
asyncio_default_test_loop_scope = "session"
```

```python
import os

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine


@pytest.fixture(scope="session")
async def engine():
    engine = create_async_engine(os.environ["DATABASE_URL"])
    yield engine
    await engine.dispose()


async def test_database_answers(engine: AsyncEngine):
    async with engine.connect() as conn:
        assert await conn.scalar(text("select 1")) == 1
```

The price is weaker isolation: a task that one test forgets keeps running during the next one. The other solution is a new engine per test with `poolclass=NullPool`, so no connection is kept.

### A property finds a lost cent

This function splits a bill. It looks fine, and a test with 100 and 4 passes:

```python
from hypothesis import given
from hypothesis import strategies as st


def split_bill(total: int, people: int) -> list[int]:
    share = round(total / people)
    return [share] * people


@given(total=st.integers(0, 100_000), people=st.integers(1, 20))
def test_no_cent_is_lost(total: int, people: int):
    assert sum(split_bill(total, people)) == total
```

Hypothesis finds the problem at once, and shows the smallest case:

```text
E       assert 0 == 1
E        +  where 0 = sum([0, 0])
E        +    where [0, 0] = split_bill(1, 2)
E       Failing test case: test_no_cent_is_lost(
E           total=1,
E           people=2,
E       )
```

The correct version gives the remaining cents to the first people. A second property says that the split is fair:

```python
from hypothesis import example, given
from hypothesis import strategies as st


def split_bill(total: int, people: int) -> list[int]:
    share, rest = divmod(total, people)
    return [share + 1] * rest + [share] * (people - rest)


@given(total=st.integers(0, 100_000), people=st.integers(1, 20))
@example(total=1, people=2)  # the bug we had, always tried
def test_split_is_complete_and_fair(total: int, people: int):
    parts = split_bill(total, people)
    assert sum(parts) == total
    assert len(parts) == people
    assert max(parts) - min(parts) <= 1
```

`@example` keeps the old failure as a normal regression test. Without the check of the total, `return [0] * people` would pass as "fair". One property is rarely enough.

### Generate request bodies from a Pydantic model

Hypothesis understands type hints and the limits in `Field`. So the model is already a strategy:

```python
from typing import Annotated, Literal

from fastapi import FastAPI
from fastapi.testclient import TestClient
from hypothesis import given
from hypothesis import strategies as st
from pydantic import BaseModel, Field


class Line(BaseModel):
    quantity: Annotated[int, Field(ge=1, le=99)]
    price: Annotated[int, Field(ge=0, le=1_000_000)]


class QuoteIn(BaseModel):
    lines: Annotated[list[Line], Field(max_length=5)]
    currency: Literal["EUR", "PKR"]


app = FastAPI()


@app.post("/quotes")
def quote(body: QuoteIn) -> dict[str, int]:
    pieces = sum(line.quantity for line in body.lines)
    total = sum(line.quantity * line.price for line in body.lines)
    return {"total": total, "average": total // pieces}
```

The property is "a body that passes validation never gives a `500`":

```python
client = TestClient(app, raise_server_exceptions=False)


@given(body=st.from_type(QuoteIn))
def test_a_valid_quote_never_crashes(body: QuoteIn):
    response = client.post("/quotes", json=body.model_dump(mode="json"))
    assert response.status_code == 200
```

It fails with `QuoteIn(lines=[], currency='PKR')`: an empty order divides by zero. The fix is `min_length=1` on `lines`.

**Schemathesis** does this for a whole API. It reads the OpenAPI schema, generates requests for every endpoint, and checks the responses against the schema:

```python
import schemathesis

schema = schemathesis.openapi.from_asgi("/openapi.json", app)


@schema.parametrize()
def test_api(case):
    case.call_and_validate()
```

### Test a sequence of steps

Some bugs need several calls in a certain order. A **stateful** test lets Hypothesis choose the steps, and compares the real object with a simple model:

```python
from hypothesis import strategies as st
from hypothesis.stateful import RuleBasedStateMachine, invariant, rule


class RecentSearches:
    """The last `limit` different searches, newest first."""

    def __init__(self, limit: int) -> None:
        self.limit = limit
        self.items: list[str] = []

    def add(self, text: str) -> None:
        self.items.insert(0, text)
        del self.items[self.limit :]


class SearchMachine(RuleBasedStateMachine):
    def __init__(self) -> None:
        super().__init__()
        self.real = RecentSearches(limit=3)
        self.model: list[str] = []

    @rule(text=st.sampled_from("abcd"))
    def add(self, text: str) -> None:
        self.real.add(text)
        self.model = [text] + [t for t in self.model if t != text]

    @invariant()
    def same_as_model(self) -> None:
        assert self.real.items == self.model[:3]


TestRecentSearches = SearchMachine.TestCase
```

The report is a small program that shows the bug: adding the same text twice keeps it twice.

```text
E       AssertionError: assert ['a', 'a'] == ['a']
E       state.add(text='a')
E       state.same_as_model()
E       state.add(text='a')
```

Use this for a cache, a cart or a state machine. For a normal endpoint it is too much.

### A contract for an installed app

The mobile team commits a small file for each request that the app depends on. It lists only the fields the app **reads**:

```python
from typing import Any

from fastapi import FastAPI
from fastapi.testclient import TestClient

IOS_ORDER_SCREEN = {
    "name": "ios 4.2: order screen",
    "request": {"method": "GET", "url": "/orders/7"},
    "status": 200,
    "body": {"id": 7, "status": "paid", "items": [{"title": "Tea"}]},
}


def missing(expected: Any, actual: Any, path: str = "body") -> list[str]:
    """Compare shapes: names and types must match, extra fields are fine."""
    if type(expected) is not type(actual):
        got = type(actual).__name__
        return [f"{path}: expected {type(expected).__name__}, got {got}"]
    if isinstance(expected, dict):
        return [
            problem
            for key, value in expected.items()
            for problem in missing(value, actual.get(key), f"{path}.{key}")
        ]
    if isinstance(expected, list) and expected:
        return [p for item in actual for p in missing(expected[0], item, f"{path}[]")]
    return []
```

On the server, one test sends each request and compares:

```python
app = FastAPI()


@app.get("/orders/{order_id}")
def read_order(order_id: int) -> dict[str, Any]:
    items = [{"name": "Tea", "price": 250}]  # "title" was renamed
    return {"id": order_id, "status": "paid", "items": items, "total": 250}


response = TestClient(app).request(**IOS_ORDER_SCREEN["request"])
print(response.status_code)  # -> 200
print(missing(IOS_ORDER_SCREEN["body"], response.json()))
# -> ['body.items[].title: expected str, got NoneType']
```

The new field `total` is no problem. The renamed `title` is, and the message names the screen that would break. Tools such as **Pact** do the same with a shared store of contracts and a record of which version is deployed where.

### A snapshot of the schema

A **snapshot test** saves an output in a file and fails when it changes. The OpenAPI schema is a good candidate:

```python
import json
import os
from pathlib import Path

SNAPSHOT = Path("tests/openapi.json")


def test_openapi_did_not_change():
    current = json.dumps(app.openapi(), indent=2, sort_keys=True)
    if os.getenv("UPDATE_SNAPSHOTS"):
        SNAPSHOT.write_text(current)
    assert current == SNAPSHOT.read_text(), "Run with UPDATE_SNAPSHOTS=1"
```

It doesn't say if a change is wrong. It makes every change **visible in the pull request**, where the mobile team can see it.

## Pitfalls and interview traps

> [!TRAP]
> **Forgetting `await` in an assert.** `assert service.is_free("A1")` checks a coroutine object, which is always true. The test passes with only a warning. Set `filterwarnings = ["error"]`, and this test fails.

> [!TRAP]
> **`await asyncio.sleep(0.5)` to "wait until the task is done".** It is slow, and on a busy CI machine it fails sometimes. Await the task itself, or an `asyncio.Event` with a timeout.

> [!TRAP]
> **A function-scoped fixture with `@given`.** The fixture runs once for the whole test, not once for each of the 100 inputs. State leaks from one input to the next. Hypothesis stops you with a health check. Create the state inside the test.

> [!TRAP]
> **Copying the implementation into the property.** `assert total(x) == sum(i.price * i.qty for i in x)` repeats the code and its bugs. Look for a rule that is true for another reason.

> [!TRAP]
> **Snapshots that everyone updates without reading.** A 2,000-line snapshot with ids and dates changes in every pull request. Keep snapshots small and remove values that change by themselves.

> [!WARNING]
> A `200` and a valid schema don't prove a correct answer. Generated tests find crashes and broken promises. They don't know your business rules.

## Interview questions

### Q1. How do you test an async function with pytest?

pytest can't run a coroutine by itself, so I use a plugin: pytest-asyncio, or the one from AnyIO, which is already there in a FastAPI project.

With pytest-asyncio I set `asyncio_mode = "auto"`. Then I write `async def test_...` and use `await` normally, and async fixtures work too. In strict mode I mark each test with `@pytest.mark.asyncio`.

For mocks I use `AsyncMock`, because an awaited call must return an awaitable. For an API I use the sync `TestClient` when the test only makes HTTP calls. I use an async HTTP client when the test itself awaits something, for example an async session.

One rule I add: a timeout around anything that can wait, so a deadlock is a failure and not a job that hangs for an hour.

### Q2. What is property-based testing?

In an example test I choose the input and the exact answer. In a property-based test I describe **which inputs are valid** and a rule that holds for all of them. The library generates many inputs and looks for one that breaks the rule.

In Python that is Hypothesis. For a function that splits a bill, the rule is that the parts add up to the total. It tries 100 inputs by default, including edge cases such as zero and an empty list.

When it finds a failure it shrinks it to the simplest input. That is why it's better than a loop with random numbers.

I use it next to example tests. Examples document the behaviour for people. Properties search the places I didn't think of.

### Q3. What is wrong with this test?

```python
class Seats:
    async def is_free(self, seat: str) -> bool:
        return seat != "A1"  # A1 is taken


def test_a1_is_free():
    assert Seats().is_free("A1")  # should fail


test_a1_is_free()
print("passed")  # -> passed
```

It never awaits, so it tests nothing. `is_free("A1")` returns a coroutine object. An object is true, so the assertion passes even though A1 is taken. Python only prints a "never awaited" warning.

The fix is `async def` for the test and `await` before the call.

I also want the tool to find it next time. `filterwarnings = ["error"]` in the pytest configuration turns the warning into a failure. A type checker with its unused-coroutine rules catches many similar cases before the test runs.

### Q4. Why does an async test fail with "attached to a different loop"?

A connection, a lock or a queue was created on one event loop and used on another one.

pytest-asyncio gives each test function a new loop. If the engine is a session-scoped fixture, its pooled connections belong to an older loop. The first test may pass and the second one fails, which looks random.

There are two solutions. Either both run on the session loop: set the default loop scope to `session` for fixtures and for tests. Or nothing survives a test: a function-scoped engine with `NullPool`.

I choose the first for a big suite, because opening connections is slow. The price is that a forgotten background task can disturb the next test.

The same error in production usually means that an engine was created in one `asyncio.run` and used in a second one.

### Q5. How do you test code that has a timeout, a retry or a delay?

I don't wait for real time. I make the time a dependency.

A retry function takes a `sleep` parameter, with `asyncio.sleep` as the default. The test passes a fake that records the delays and returns immediately. Then I can assert that the waits were 1, 2 and 4 seconds, in a test that takes a millisecond.

For a timeout I use a fake service that waits on an event nobody sets, and I configure the client with 10 milliseconds. It must raise `TimeoutError`.

For "wait until the worker has processed the message" I wait for a signal: the queue's `join()`, the task itself, or an event. Always with an upper limit.

Fixed sleeps are the most common cause of slow and flaky async suites.

### Q6. How do you write a reliable test for a race condition?

I control the moment where the switch happens. In asyncio that is possible, because another task can only run at an `await`.

So I pass in a fake for the slow step, for example the payment, and it does `await asyncio.sleep(0)`. Two calls with `gather` then both pass the check before either changes the data. The bug appears on every run.

For a database race I need two sessions and two transactions. The test lets both read, then both write, and checks the result. It must be a real Postgres, because SQLite and a mock have different locking.

With threads it is harder, because the switch can happen anywhere. There I use a `Barrier` to bring them to the same point, and I trust code review and simple designs more than the test.

### Q7. When is Hypothesis worth it, and when not?

It's worth it for code with many possible inputs and a clear rule: parsers, serialisers, money, date ranges, permissions, pagination cursors, a fast algorithm next to a simple one.

It's not worth it for a thin endpoint that reads a row and returns it. There the only property is a copy of the code.

There are costs. Every test runs 100 times, so I keep these tests on pure functions, away from the database. People need some practice to find properties. And a failure can appear in a pull request that didn't cause it. In CI the inputs are fixed by default, which avoids that surprise. I run a second job at night with random inputs and more examples.

I introduce it with one real bug it would have found. That convinces a team faster than a talk.

### Q8. A Hypothesis test fails in CI but passes on your machine. What do you do?

First I read the "Failing test case" in the log. It contains the exact input, so I copy it into an `@example(...)` line and run the test locally. In most cases this reproduces it.

If it passes with the same input, the test isn't deterministic. Typical reasons are a fixture shared between inputs, a global cache, the current time, or an order that depends on a set. Hypothesis reports some of these as "flaky".

If it fails only by exceeding the deadline, 200 milliseconds per input by default, the machine was slow. The `ci` profile turns the deadline off. I check that it is active.

After the fix the `@example` line stays. It is a free regression test, and it doesn't depend on the local `.hypothesis` folder.

### Q9. What is a contract test, and how is it different from an end-to-end test?

A contract test checks the agreement between two systems without running both.

The client describes what it needs: this request gives status 200 and at least these fields with these types. On the client side, the test runs the app's networking code against a fake with these answers. On the server side, the test sends the same request to the real API and compares.

An end-to-end test starts everything together. It finds more, for example wrong configuration. But it is slow, it needs a shared environment, and a failure doesn't say who is guilty.

For a mobile app I find contracts very useful, because I can't update the client. The contract of version 4.2 must stay green as long as people use version 4.2.

> [!SENIOR]
> Say who acts when it fails. A consumer-driven contract is a social tool: the server team sees by name which client they would break, before the merge. Without an owner on the client side, contracts get old and people start to skip them.

### Q10. You already have an OpenAPI schema. Do you still need contract tests?

They answer different questions. The schema says what the server **offers**. A contract says what a client **uses**.

With the schema I can find out that a field was removed. I can't find out if anybody reads it. With contracts I know, and I can delete unused fields safely.

For a public API with unknown clients, I compare the new schema with the last released one, and block breaking changes: a removed field, a new required input, a changed type. For two teams in one company, that check plus a generated client is often enough, and cheaper than a contract tool.

I use real contracts when there are several clients with different speeds, like iOS, Android and a partner. A schema check also doesn't see a change in meaning. If `amount` changes from cents to euros, the type is the same.

### Q11. Your team breaks the mobile app twice in a quarter with API changes. What do you introduce?

I start with the two incidents. What changed, and which check would have seen it? Often it is a removed field or a new enum value that old apps can't read.

Step one costs a day: commit the OpenAPI schema and compare it in CI. A breaking change needs a label and an approval from the mobile team.

Step two: contracts for the five most important screens, written by the mobile team, tested in the server's pipeline. They include old app versions that still have users.

Step three is on the client: unknown enum values and extra fields must not crash. A test for this belongs in the app.

I also agree on a process for removing things: mark as deprecated, measure the use per app version, then remove.

> [!SENIOR]
> Give the result a number: breaking changes that reached production, before and after. If the schema check alone brings it to zero, don't build step two. A process that isn't needed is a cost too.

### Q12. How do you fit these tests into the pipeline of a large service?

By speed and by who needs the answer.

On every pull request: unit tests, properties on pure functions with fixed inputs, async tests with fakes, the schema comparison and the contracts. All of it runs in a few minutes, because nothing needs a shared environment.

At night: Hypothesis with many more examples and random inputs, and Schemathesis against the whole API in a test environment. A failure there creates a ticket with the input. It doesn't block a release.

Before a deploy: the check that all contracts of the client versions in production are green for this build.

I watch two numbers: how long a pull request waits, and how often a test fails without a real bug. If a generated test makes people distrust the pipeline, I move it to the night job.

## Problem solving

### Problem 1: Find the properties of a cursor

A list endpoint uses a cursor. `encode_cursor(created_at, id)` makes a text that is safe in a URL, and `decode_cursor` reads it back. A damaged cursor must raise `ValueError`, because the API turns that into a `400`. Write the functions, and tests that don't depend on examples.

#### Solution

There are two properties: a round trip, and "any other text gives `ValueError`, never a different error".

```python
import base64
import json
from datetime import UTC, datetime

from hypothesis import given
from hypothesis import strategies as st


def encode_cursor(created_at: datetime, row_id: int) -> str:
    raw = json.dumps([created_at.isoformat(), row_id]).encode()
    return base64.urlsafe_b64encode(raw).decode()


def decode_cursor(cursor: str) -> tuple[datetime, int]:
    try:
        created_at, row_id = json.loads(base64.urlsafe_b64decode(cursor))
        if type(row_id) is not int:
            raise TypeError("id must be an integer")
        return datetime.fromisoformat(created_at), row_id
    except (ValueError, TypeError) as error:
        raise ValueError("invalid cursor") from error


times = st.datetimes(timezones=st.just(UTC))


@given(created_at=times, row_id=st.integers(1, 2**63 - 1))
def test_round_trip(created_at: datetime, row_id: int):
    assert decode_cursor(encode_cursor(created_at, row_id)) == (created_at, row_id)


def pack(value: object) -> str:
    return base64.urlsafe_b64encode(json.dumps(value).encode()).decode()


wrong_json = st.integers() | st.lists(st.none() | st.integers() | st.text())


@given(st.text() | wrong_json.map(pack))
def test_a_bad_cursor_is_a_value_error(text: str):
    try:
        decode_cursor(text)
    except ValueError:
        pass
```

The second strategy matters. Random text is almost never a valid cursor, so it only tests the first step. `wrong_json` builds correct base64 and correct JSON with the wrong content, so it reaches the later steps. For example, the JSON `5` can't be unpacked into two values, which is a `TypeError`.

The type check of the id is there for a case that is hard to find by chance. Python's `json` accepts `Infinity`, and `int(float("inf"))` raises `OverflowError`, which is not a `ValueError`.

A follow-up: a valid cursor can be **changed** by the user. If that matters, sign it with HMAC.

### Problem 2: Block a breaking schema change

Write `breaking(old, new)` for two OpenAPI schemas. It reports a removed endpoint, a removed or changed field of a model, and a new required field. Keep it simple: assume the models are flat.

#### Solution

A removed field breaks readers. A new **required** field breaks clients that send the model. A new optional field is safe.

```python
from typing import Any


def breaking(old: dict[str, Any], new: dict[str, Any]) -> list[str]:
    found = []
    for path, methods in old["paths"].items():
        for method in methods:
            if method not in new["paths"].get(path, {}):
                found.append(f"removed {method.upper()} {path}")
    for name, before in old["schemas"].items():
        after = new["schemas"].get(name)
        if after is None:
            found.append(f"removed model {name}")
            continue
        for field, kind in before["properties"].items():
            now = after["properties"].get(field)
            if now != kind:
                found.append(f"{name}.{field}: {kind} -> {now}")
        added = set(after.get("required", [])) - set(before.get("required", []))
        found += [f"{name}.{f} is now required" for f in sorted(added)]
    return found


old = {
    "paths": {"/orders": {"get": {}, "post": {}}},
    "schemas": {"Order": {"properties": {"title": "string"}, "required": []}},
}
new = {
    "paths": {"/orders": {"get": {}}},
    "schemas": {
        "Order": {
            "properties": {"name": "string", "note": "string"},
            "required": ["note"],
        }
    },
}
for line in breaking(old, new):
    print(line)
```

```text
removed POST /orders
Order.title: string -> None
Order.note is now required
```

A real schema has nested references, enums and separate rules for requests and responses. So in production I use an existing OpenAPI diff tool. Writing the small version shows that I know which changes are breaking and why.

## Recap

- pytest needs a plugin for async tests: pytest-asyncio or AnyIO. Choose one, and use auto mode if the project is all asyncio.
- Each test gets its own event loop by default. A shared engine needs the session loop for fixtures **and** tests.
- Make races happen with `asyncio.sleep(0)` in a fake. Never wait with a fixed sleep, and always set a timeout.
- A missing `await` makes an assertion always true. Turn warnings into errors.
- A property is a rule for all valid inputs. Hypothesis generates inputs, shrinks a failure and saves it.
- Good properties: preserved totals, round trips, comparison with a simple version, never a `500`.
- A contract lists what a client reads. The server checks it before every deploy.
- A schema shows what you offer, a contract shows what is used. Neither sees a change in meaning.
- Keep pull requests fast with fixed inputs. Search with random inputs at night.
