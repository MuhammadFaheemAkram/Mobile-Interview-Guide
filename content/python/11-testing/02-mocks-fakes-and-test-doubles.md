---
title: Mocks, Fakes and Test Doubles
summary: "Mock, MagicMock and AsyncMock, why patch depends on where a name is used, autospec, when a small fake is better, testing HTTP clients and testing time."
level: advanced
tags: [testing, mock, fakes, httpx, time]
checked: 2026-12-23
---

## Overview

Your code sends an email, charges a card and reads the clock. A test can't do these things for real, and it needs to check cases such as "the payment service is down". So you give the code a replacement. Any such replacement is a **test double**, like a stunt double in a film.

Python makes replacing very easy. You can change any function in any module while the program runs. That is useful, and it is also the trap: a test can replace so much that it checks nothing.

Interviewers want to hear three things:

- You know the mechanics: what `patch` really changes, and what `autospec` protects you from.
- You choose the simplest double, often a small fake and not a mock.
- You know what a green test with mocks does **not** prove.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** In Swift you write a protocol and a fake by hand, or generate one. In Dart, mockito and mocktail need a mock class for each type. In Python no protocol is needed to replace something, because the type isn't checked at run time. So a double with the wrong methods is accepted too, unless you ask for a check.

## How it works under the hood

### Five words

People say "mock" for everything. In an interview it helps to use the exact words:

| Word | What it does | Example |
| --- | --- | --- |
| **Dummy** | Fills a parameter, never used | `logger=None` |
| **Stub** | Returns fixed answers | Rate service that says 1.1 |
| **Spy** | Records calls, you look later | List of sent emails |
| **Mock** | Checks **how** it was called | `assert_called_once_with(...)` |
| **Fake** | Really works, but simpler | Repository with a dict |

### State or interaction

There are two ways to check a result.

**State**: do something, then look at the outcome. "After the order is cancelled, its status is `cancelled`."

**Interaction**: check which calls were made. "`gateway.refund` was called once with order 7."

State survives refactoring, because it describes what the caller sees. Interaction describes how the code works inside. Use it when the call **is** the outcome: an email sent, a message published, a card charged.

### What a Mock object is

`Mock()` accepts everything. When you read an attribute it creates a new `Mock` for that name, keeps it, and returns it. When you call it, it records the arguments and returns `return_value`, which is another `Mock` unless you set it.

- `Mock` is the base.
- `MagicMock` also supports dunder methods, so it works with `len()`, `with` and `for`.
- `AsyncMock` gives a coroutine when you call it, so you can `await` it.

`patch()` creates a `MagicMock` for you, or an `AsyncMock` if the target is an `async def` function.

### Why patch depends on where the name is used

This is the most common question on the topic. `from shop.mail import send_email` creates a **second name** for the same function, in the module that imports it:

```mermaid
flowchart LR
  A["shop.mail.send_email"] --> F["the real function"]
  B["shop.orders.send_email"] --> F
  C["code in orders.py"] -->|reads| B
```

`patch("shop.mail.send_email")` moves only the first name to a mock. The code in `orders.py` reads the second name and still calls the real function. So patch the name that the code **reads**: `shop.orders.send_email`.

If `orders.py` does `from shop import mail` and calls `mail.send_email(...)`, it reads the name through the module each time. Then `patch("shop.mail.send_email")` works.

### Autospec: a mock with the real shape

A plain mock accepts wrong names and wrong arguments. `create_autospec(PaymentGateway, instance=True)` and `patch(..., autospec=True)` read the real object first. Then the mock:

- raises `AttributeError` for a method that doesn't exist
- raises `TypeError` for wrong arguments
- uses `AsyncMock` for `async def` methods

It checks names and signatures. It doesn't check that the **returned values** make sense.

## Code examples

### The basics in one block

```python
from unittest.mock import Mock, call

gateway = Mock()
gateway.charge.return_value = "ch_1"

print(gateway.charge(500, currency="EUR"))  # -> ch_1
gateway.charge.assert_called_once_with(500, currency="EUR")

# side_effect with a list: one result per call, an exception is raised
gateway.refund.side_effect = [TimeoutError("slow"), "re_1"]
try:
    gateway.refund("ch_1")
except TimeoutError as error:
    print("first:", error)                  # -> first: slow
print("second:", gateway.refund("ch_1"))    # -> second: re_1
print(gateway.refund.call_count)            # -> 2
print(gateway.refund.call_args_list == [call("ch_1"), call("ch_1")])  # -> True
```

`return_value` is one fixed answer. `side_effect` is for everything else: an exception, a list of results, or a function that calculates the answer.

### A plain mock hides a bug, autospec finds it

Somebody renamed the parameter `cents` to `amount` in the real class. The caller still uses the old name:

```python
from unittest.mock import Mock, create_autospec


class Gateway:
    async def charge(self, *, amount: int, currency: str) -> str:
        raise NotImplementedError("real network call")


plain = Mock()
plain.charge(cents=500)  # no error: this test stays green

strict = create_autospec(Gateway, instance=True)
try:
    strict.charge(cents=500)
except TypeError as error:
    print(error)  # -> missing a required keyword-only argument: 'amount'
print(type(strict.charge).__name__)  # -> AsyncMock
```

So use `autospec` as the normal case. A mock without a spec keeps your tests green while production fails.

### Patch the name that is read

```python
# shop/mail.py
def send_email(to: str, subject: str) -> None:
    raise RuntimeError("a test must never send a real email")
```

```python
# shop/orders.py
from shop.mail import send_email


def confirm(order_id: int, email: str) -> str:
    send_email(email, subject=f"Order {order_id} confirmed")
    return "confirmed"
```

```python
# tests/test_orders.py
from unittest.mock import patch

from shop.orders import confirm


def test_customer_gets_an_email():
    with patch("shop.orders.send_email", autospec=True) as send:
        assert confirm(7, "ali@example.com") == "confirmed"

    send.assert_called_once_with("ali@example.com", subject="Order 7 confirmed")
```

With `patch("shop.mail.send_email")` the same test fails with the `RuntimeError`. That is the lucky case. If the real function works, the test sends an email.

### Better: pass it in, and use a fake

The need for `patch` tells you that a dependency is hidden. If the service receives it, no patching is needed:

```python
# shop/billing.py
from dataclasses import dataclass
from typing import Protocol


class CardDeclined(Exception):
    pass


class Gateway(Protocol):
    def charge(self, order_id: int, cents: int) -> str: ...


@dataclass
class Order:
    id: int
    cents: int
    status: str = "new"


class BillingService:
    def __init__(self, gateway: Gateway) -> None:
        self._gateway = gateway

    def pay(self, order: Order) -> None:
        if order.status == "paid":
            return
        try:
            self._gateway.charge(order.id, order.cents)
        except CardDeclined:
            order.status = "payment_failed"
        else:
            order.status = "paid"
```

The fake is a small class that behaves like the real thing. It has rules, and it remembers what happened:

```python
# tests/fakes.py
from shop.billing import CardDeclined


class FakeGateway:
    def __init__(self, limit: int = 100_000) -> None:
        self.limit = limit
        self.charges: dict[int, int] = {}

    def charge(self, order_id: int, cents: int) -> str:
        if cents > self.limit:
            raise CardDeclined
        self.charges[order_id] = self.charges.get(order_id, 0) + cents
        return f"ch_{order_id}"
```

```python
# tests/test_billing.py
import pytest

from shop.billing import BillingService, Order
from tests.fakes import FakeGateway


@pytest.fixture
def gateway():
    return FakeGateway()


def test_paying_twice_charges_once(gateway):
    order, service = Order(id=7, cents=500), BillingService(gateway)

    service.pay(order)
    service.pay(order)

    assert order.status == "paid"
    assert gateway.charges == {7: 500}


def test_declined_card_is_recorded(gateway):
    order = Order(id=8, cents=gateway.limit + 1)

    BillingService(gateway).pay(order)

    assert order.status == "payment_failed"
    assert gateway.charges == {}
```

These tests read like rules of the business. If someone splits `charge` into two steps, only the fake changes, not 40 tests.

### Test an HTTP client

Don't mock `client.get`. Then you'd have to build a fake response by hand, and you'd never test the URL, the headers or the parsing. Replace the **transport** instead. HTTPX builds the real request and gives it to your function:

```python
# shop/rates.py
import httpx


class RatesUnavailable(Exception):
    pass


class RatesClient:
    def __init__(self, http: httpx.Client) -> None:
        self._http = http

    def rate(self, currency: str) -> float:
        try:
            response = self._http.get("/latest", params={"symbol": currency})
            response.raise_for_status()
        except httpx.HTTPError as error:
            raise RatesUnavailable(currency) from error
        return response.json()["rate"]
```

```python
# tests/test_rates.py
import httpx
import pytest

from shop.rates import RatesClient, RatesUnavailable


def client_for(handler) -> RatesClient:
    transport = httpx.MockTransport(handler)
    return RatesClient(
        httpx.Client(transport=transport, base_url="https://rates.example.com")
    )


def test_rate_is_read_from_the_response():
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/latest"
        assert request.url.params["symbol"] == "EUR"
        return httpx.Response(200, json={"rate": 1.1})

    assert client_for(handler).rate("EUR") == 1.1


def test_timeout_becomes_our_own_error():
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("too slow", request=request)

    with pytest.raises(RatesUnavailable):
        client_for(handler).rate("EUR")
```

When you can't pass a client in, because a library creates it, use **respx**. It patches HTTPX for the whole process:

```python
# tests/test_rates_respx.py
import httpx

from shop.rates import RatesClient


def test_rate_with_respx(respx_mock):
    route = respx_mock.get("https://rates.example.com/latest")
    route.respond(json={"rate": 1.1})

    http = httpx.Client(base_url="https://rates.example.com")

    assert RatesClient(http).rate("EUR") == 1.1
    assert route.call_count == 1
```

A request with no matching route raises an error, so nothing reaches the network. Current respx patches `httpx` only. Code that uses the `httpx2` fork goes past it, but `httpx2.MockTransport` works the same way as above.

### Test time

Code that calls `datetime.now()` inside has a hidden input. The clean way is to pass a clock, with the real one as the default:

```python
# shop/trial.py
from collections.abc import Callable
from datetime import UTC, datetime, timedelta


def utc_now() -> datetime:
    return datetime.now(UTC)


def trial_is_over(
    started: datetime, now: Callable[[], datetime] = utc_now
) -> bool:
    return now() - started >= timedelta(days=14)
```

```python
# tests/test_trial.py
from datetime import UTC, datetime, timedelta

import pytest

from shop.trial import trial_is_over

START = datetime(2026, 3, 1, tzinfo=UTC)


@pytest.mark.parametrize(
    ("age", "over"),
    [
        (timedelta(days=14) - timedelta(seconds=1), False),
        (timedelta(days=14), True),
    ],
    ids=["one second before", "exactly 14 days"],
)
def test_trial_ends_after_14_days(age, over):
    assert trial_is_over(START, now=lambda: START + age) is over
```

When the call is deep in code you can't change, **time-machine** changes the clock of the process:

```python
# tests/test_trial_travel.py
from datetime import UTC, datetime

import time_machine

from shop.trial import trial_is_over


def test_trial_with_the_real_clock_function():
    start = datetime(2026, 3, 1, tzinfo=UTC)

    with time_machine.travel(start, tick=False) as traveller:
        assert not trial_is_over(start)
        traveller.shift(14 * 24 * 3600)
        assert trial_is_over(start)
```

It works at the C level, so it also affects `from datetime import datetime`, which `patch` can't do easily. It doesn't change `time.monotonic()`, so timeouts in asyncio keep running on real time. It doesn't change the clock of Postgres either.

## Pitfalls and interview traps

> [!TRAP]
> **Patching where the function is defined.** After `from shop.mail import send_email`, patching `shop.mail` changes nothing for the importing module. Patch the name that the code reads.

> [!TRAP]
> **A mock is always true.** `Mock().is_admin` is a new `Mock`, and a mock counts as true. So `if user.is_admin:` always takes the first branch, and the test never tells you that you forgot to set it. Use a real `User` object for data.

> [!TRAP]
> **Asserts that aren't asserts.** `send.assert_called_once` without the brackets does nothing. `assert send.called_with("x")` was always true in old Python versions. Since 3.12, `Mock` refuses such misspelled names, but the missing brackets are still silent. Ruff's rule `PGH005` finds them.

> [!TRAP]
> **Mocks keep references, not copies.** If the code passes a list and changes it afterwards, `assert_called_with` compares with the **changed** list. Pass a new object, or record a copy in a `side_effect` function.

> [!WARNING]
> Several `@patch` decorators apply from the bottom up. The lowest decorator is the first parameter of the test. With two mocks swapped, the asserts can look at the wrong one. Prefer `with` blocks or fixtures.

> [!TRAP]
> **Mocking the database session.** A mocked `session.execute().scalar_one()` checks that you typed the same calls twice. A wrong join or a missing constraint passes. Use a real Postgres, as the Testing FastAPI and the Database topic shows.

## Interview questions

### Q1. What is the difference between a stub, a mock and a fake?

All three replace a real object in a test.

A stub returns fixed answers, so that the code can go on. For example, a rate service that always says 1.1. I don't check anything on it.

A mock is about calls. After the test I check that `refund` was called once with the right order.

A fake is a small working version. A repository with a dict can save and find, and the test can look at the final state.

I use real objects for plain logic, a fake for an outside system, and a mock only where the call itself is the result. Python's `Mock` class can play the stub, the spy or the mock, which is why people mix the words.

### Q2. When do you use Mock, MagicMock and AsyncMock?

`Mock` records calls and creates attributes when I read them. `MagicMock` is the same plus the dunder methods, so it can be used in a `with` block or a `for` loop. `AsyncMock` returns a coroutine, so the code can `await` it.

In practice I rarely choose by hand. `patch` and `create_autospec` look at the real object and give me an `AsyncMock` for each `async def` method.

A `MagicMock` in an `await` raises a clear `TypeError`. The opposite mistake is quieter. An `AsyncMock` for a normal function returns a coroutine that nobody awaits, and I only see a warning. That is one more reason to treat warnings as errors in tests.

### Q3. You patched a function, but the real one still runs. Why?

Because I patched the wrong name.

`from shop.mail import send_email` copies the reference into the importing module. After that there are two names for one function. `patch` replaces one name in one module. If I replace it in `shop.mail`, the code in `shop.orders` still uses its own name.

So the rule is to patch where the name is **used**: `patch("shop.orders.send_email")`.

It's similar for objects created at import time. If a module did `client = PaymentClient()` when it was loaded, patching the class later doesn't change that object.

If I meet this often, I take it as a sign to pass the dependency as a parameter.

### Q4. What does autospec do, and what does it not do?

It builds the mock from the real object. Unknown attributes raise `AttributeError`, wrong arguments raise `TypeError`, and async methods become `AsyncMock`. When someone renames a parameter, the tests fail, as they should.

`spec=Gateway` is the weaker version. It checks attribute names, but not the arguments of the methods.

It has limits. It doesn't know attributes that are set only in `__init__`, so I use an instance or set them on the mock. It doesn't check return values: if the real method now returns an object and my mock returns a string, the test is still green. It is also slower on very large classes.

So autospec protects the call. A contract test or an integration test protects the meaning.

### Q5. What does this print?

```python
from unittest.mock import Mock

user = Mock()
user.name = "Ali"
sent = Mock()

items = ["tea"]
sent(items)
items.append("coffee")

print(user.is_admin is user.is_admin, bool(user.is_admin))
print(user.name, type(user.email).__name__)
print(sent.call_args)
```

```text
True True
Ali Mock
call(['tea', 'coffee'])
```

The attribute `is_admin` was never set. The mock creates it on the first read and keeps it, so both reads give the same object, and a mock counts as true. A permission check would pass by accident.

The last line shows that a mock stores a **reference** to its arguments. The list changed after the call, so an assert for `["tea"]` would fail, although the call was right.

### Q6. How do you test code that calls an external API?

In layers.

The class that talks to the API gets an HTTPX client from outside. In the test that client has a `MockTransport`. So the real request is built, and I check the path, the parameters and the auth header. I also test the bad cases: a timeout, a `500`, a `429`, a body with a missing field.

The business code doesn't know HTTP. It gets a fake with the same methods.

Then I need proof that my idea of the API is right, since both layers use my own assumptions. A few tests call the provider's sandbox, on a schedule and not on each pull request. A failed sandbox must not block my team.

I also block real network access in the normal suite, so a forgotten double fails at once.

### Q7. When is a fake better than a mock?

When many tests need the same dependency, or when the behaviour depends on earlier calls.

With mocks, every test repeats the set-up: this method returns that. It copies knowledge about the dependency into 40 tests. A fake has it in one place. It can also be consistent: what I save, I can read again.

A fake also allows refactoring. If the service calls `save_all` instead of `save` in a loop, a test on the final state stays green. A test with `assert_called_with` fails, although nothing is broken.

The price is that a fake is code. It can be wrong, and it must follow the real one. So I keep it small, and I run the same test suite against the fake and the real implementation.

For one call in one test, for example "raise a timeout here", a mock is shorter and fine.

### Q8. What is wrong with this test?

```python
def test_discount():
    repo = Mock()
    calculator = Mock()
    repo.get.return_value = Mock(total=100)
    calculator.apply.return_value = 90

    result = CheckoutService(repo, calculator).checkout(1)

    repo.get.assert_called_once_with(1)
    calculator.apply.assert_called_once_with(100, "TEN")
    assert result == 90
```

It tests the mocks. The 90 comes from the test itself, not from a discount calculation. The real calculator could be completely wrong.

It also fixes the inner structure. If I merge the calculator into the service, the behaviour is the same and the test fails. So it fails when it shouldn't and passes when it shouldn't.

I would use the real calculator, since it is pure and fast, a real `Order`, and a fake repository with that order in it. Then there is one assert: the result is 90. The test name should say the rule, for example "coupon TEN takes ten percent off".

### Q9. How do you test code that depends on the current time?

I make time an input. The function or the class gets a `now` function with a real default, and the test passes a fixed one. Then I can test the exact borders: one second before and exactly at the limit.

If the call is deep inside code that I can't change, I use time-machine. It changes what the process sees, also for libraries. freezegun is the older tool for the same job.

Three details matter. I use time zones everywhere, since a naive time in a test hides real bugs. The database has its own clock, so `func.now()` as a default isn't changed. And `time.monotonic()` isn't changed either, so timeouts run in real time.

For retry delays I pass the `sleep` function in. The test gives a function that only records the values, and it checks `[1, 2, 4]` in a millisecond. I also test that a `400` is never retried.

### Q10. Would you mock the database in unit tests?

Not the session. The query is the part that can be wrong, and a mocked session never runs it. Such a test also breaks with every change of style, for example from `scalar_one` to `scalars().first()`.

I separate the code instead. Business rules are plain functions and classes that take objects and return objects. They need no database at all. For a use case with several steps I can use a fake repository, if there is an interface already.

The repositories and queries get tests with a real Postgres, in a transaction that is rolled back. That costs around ten milliseconds per test.

I avoid SQLite as a fast replacement, since types, locks, JSON and constraints are different.

### Q11. Your tests with fakes are green, but the integration broke in production. What do you change?

The fake no longer matched reality. More unit tests don't help, because they all use the same wrong assumption.

First I look at the incident: what did the real service return, and why didn't we know? Then I add this exact response as a test case for the adapter.

Next I add a check against reality. If we own both sides, a contract test in the CI of both teams. If it's an external provider, a small scheduled suite against the sandbox, with an alert to the owning team.

And I make the edge strict: parse the response with a Pydantic model and fail with a clear error, so a changed field is found at the border and not three layers deeper.

> [!SENIOR]
> Say what each kind of test can prove. A fake proves your logic, a transport mock proves your request and parsing, and only a call to the real system proves your assumptions. A team needs a few of the last kind, not hundreds.

### Q12. The suite has 3,000 tests full of patch, and every refactoring breaks hundreds. What is your plan?

These tests are tied to the structure, so they stop the change that they should protect.

I wouldn't rewrite them all. I start in the module that the team changes most. For each important use case I add a test one level higher: call the service or the API, with a real database and fakes at the outer edge. When that test covers the behaviour, I delete the mock tests below it. Deleting is part of the plan, and the team has to agree on it.

In parallel I change how new code is written. Dependencies come in through the constructor, a set of maintained fakes lives in one place, and `patch` on our own modules needs a reason in the review.

I measure it with two numbers: how many tests fail in a refactoring that changes no behaviour, and how many bugs reach production.

> [!SENIOR]
> Agree on a simple rule with the team: "Mock only at the borders of the system, and only things we wrapped ourselves." It is easy to remember and easy to check in a review.

## Problem solving

### Problem 1: The sign-up rules

Write `SignUp` so that it can be tested, and test three rules. An email can be used only once. A new user gets a welcome email. If the mail service is down, the user is still created and the failure is recorded for a later retry.

#### Solution

Three things come from outside: the users, the mailer and the retry list. Pass them in. A fake for each is a few lines:

```python
# shop/signup.py
class MailDown(Exception):
    pass


class EmailTaken(Exception):
    pass


class SignUp:
    def __init__(self, users, mailer, retries) -> None:
        self._users, self._mailer, self._retries = users, mailer, retries

    def run(self, email: str) -> None:
        email = email.strip().lower()
        if not self._users.add(email):  # False when it already exists
            raise EmailTaken(email)
        try:
            self._mailer.send(email, "Welcome")
        except MailDown:
            self._retries.append(email)
```

```python
# tests/test_signup.py
import pytest

from shop.signup import EmailTaken, MailDown, SignUp


class FakeUsers:
    def __init__(self):
        self.emails = set()

    def add(self, email):
        is_new = email not in self.emails
        self.emails.add(email)
        return is_new


class FakeMailer:
    def __init__(self):
        self.sent, self.down = [], False

    def send(self, to, subject):
        if self.down:
            raise MailDown
        self.sent.append((to, subject))


@pytest.fixture
def world():
    users, mailer, retries = FakeUsers(), FakeMailer(), []
    return SignUp(users, mailer, retries), users, mailer, retries
```

```python
# tests/test_signup.py
def test_new_user_gets_a_welcome_email(world):
    sign_up, users, mailer, _ = world
    sign_up.run("Ali@Example.com ")
    assert users.emails == {"ali@example.com"}
    assert mailer.sent == [("ali@example.com", "Welcome")]


def test_email_is_unique_in_any_case(world):
    sign_up, _, mailer, _ = world
    sign_up.run("ali@example.com")
    with pytest.raises(EmailTaken):
        sign_up.run("ALI@example.com")
    assert len(mailer.sent) == 1


def test_mail_failure_does_not_lose_the_user(world):
    sign_up, users, mailer, retries = world
    mailer.down = True
    sign_up.run("ali@example.com")
    assert users.emails == {"ali@example.com"}
    assert retries == ["ali@example.com"]
```

There is no `patch` and no `Mock`. `FakeUsers.add` returns `True` or `False` because the real one is an insert with a unique constraint. "First check, then insert" would have a race between two requests.

These tests can't prove that the database really has the unique constraint. That needs one test with Postgres.

### Problem 2: A cache with an expiry, tested in no time

Write a small cache where each value lives for `ttl` seconds. Test that it expires at the right moment, without `sleep`.

#### Solution

Inject the clock. The default is `time.monotonic`, since the wall clock can jump when the server corrects its time:

```python
import time
from collections.abc import Callable


class TtlCache:
    def __init__(
        self, ttl: float, clock: Callable[[], float] = time.monotonic
    ) -> None:
        self._ttl, self._clock = ttl, clock
        self._data: dict[str, tuple[float, object]] = {}

    def set(self, key: str, value: object) -> None:
        self._data[key] = (self._clock() + self._ttl, value)

    def get(self, key: str) -> object | None:
        expires, value = self._data.get(key, (0.0, None))
        if self._clock() >= expires:
            self._data.pop(key, None)
            return None
        return value
```

```python
class FakeClock:
    now = 1000.0

    def __call__(self) -> float:
        return self.now


clock = FakeClock()
cache = TtlCache(ttl=60, clock=clock)
cache.set("rate", 1.1)
clock.now += 59.9
print(cache.get("rate"))  # -> 1.1
clock.now += 0.1
print(cache.get("rate"))  # -> None
```

The test controls time completely, so it can check both sides of the border. A version with `sleep(60)` is slow, and a version with `sleep(0.01)` fails on a busy CI machine.

## Recap

- Use the exact words: a stub answers, a mock checks calls, a fake really works.
- Prefer checking state. Check calls only when the call is the outcome.
- `patch` replaces a **name in a module**, so patch where the code reads it.
- Always use `autospec`. A plain mock accepts any name and any argument, and it counts as true.
- Autospec checks the call, not the meaning of the returned value.
- A need for `patch` often shows a hidden dependency. Pass it in.
- For HTTP, replace the transport and keep the real client.
- Inject the clock and the sleep. Use time-machine where you can't.
- Don't mock the database session.
- Fakes drift from reality. Run one suite against the fake and the real thing.
