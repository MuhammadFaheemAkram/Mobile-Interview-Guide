---
title: SOLID in Python
summary: "The five SOLID principles as before and after backend code, what duck typing changes about each one, and how to tell good design from ceremony."
level: core
tags: [python, solid, design, dependency-injection, architecture]
checked: 2026-12-23
---

## Overview

SOLID is a list of five design principles for code that will change. Each one answers a question you ask when a change hurts:

| Letter | Name | The question |
| --- | --- | --- |
| S | Single responsibility | Who asks for changes to this code? |
| O | Open/closed | Can I add a case without editing old code? |
| L | Liskov substitution | Can I swap the implementation safely? |
| I | Interface segregation | Do I depend on things I don't use? |
| D | Dependency inversion | Does business code know about vendors? |

You probably know the names already. What a Python interviewer wants to hear is different: can you apply them **without writing Java in Python**? Python has functions, modules and duck typing, so many of the classic solutions (one interface per class, one factory per interface) are not needed.

A strong answer has three parts: the principle in one plain sentence, a real example, and the moment when you would *not* apply it.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** the principles are the same ones you use in a view model or a repository. Two things change. The unit is often a function or a module, not a class. And adding an interface later costs almost nothing, because a Python `Protocol` matches existing classes that never heard of it.

## The five principles, before and after

Money in this topic is in whole cents, to keep the code short.

### S: Single responsibility

**In plain words:** a piece of code should have one reason to change. A "reason" is usually a group of people. Finance changes tax rules, marketing changes email text, operations changes the mail server.

It does *not* mean "a class does one thing" or "a class has one method".

This method serves three groups at once:

```python
class InvoiceService:
    def close_month(self, customer: Customer, lines: list[int]) -> None:
        total = sum(lines)
        if total > 100_000:                       # finance decides this
            total = total * 95 // 100
        body = f"Hi {customer.name}, you owe {total / 100:.2f}"  # marketing
        with smtplib.SMTP("mail.example.com") as smtp:           # operations
            smtp.sendmail("billing@example.com", customer.email, body)
```

To test the discount, you need a mail server. To change the text, you edit the file that holds the money rules.

Split it by reason. In Python, two of the three parts are plain functions:

```python
from collections.abc import Callable

def invoice_total(lines: list[int]) -> int:
    total = sum(lines)
    return total * 95 // 100 if total > 100_000 else total

def invoice_text(name: str, total: int) -> str:
    return f"Hi {name}, you owe {total / 100:.2f}"

def close_month(
    name: str, email: str, lines: list[int], send: Callable[[str, str], None]
) -> None:
    send(email, invoice_text(name, invoice_total(lines)))
```

```python
print(invoice_total([60_000, 60_000]))  # -> 114000
close_month("Sam", "sam@example.com", [2_500], lambda to, text: print(to, text))
# -> sam@example.com Hi Sam, you owe 25.00
```

`close_month` still "does three things", and that is fine. Its one job is to **coordinate**. The rule is now a pure function that you test with a list of numbers.

### O: Open/closed

**In plain words:** when a new case arrives, you should add code, not edit code that already works.

The usual sign of trouble is the same `if` chain in several places:

```python
def shipping_cost(method: str, grams: int) -> int:
    if method == "standard":
        return 490
    elif method == "express":
        return 900 + grams // 100 * 20
    raise ValueError(method)

def delivery_days(method: str) -> int:     # the same chain again
    if method == "standard":
        return 5
    ...
```

A third method means finding every chain. Instead, keep everything about one case in one place, and let the shared code look it up:

```python
from collections.abc import Callable
from dataclasses import dataclass

@dataclass(frozen=True)
class ShippingMethod:
    days: int
    cost: Callable[[int], int]

METHODS = {
    "standard": ShippingMethod(days=5, cost=lambda grams: 490),
    "express": ShippingMethod(1, lambda grams: 900 + grams // 100 * 20),
}

def quote(method: str, grams: int) -> str:
    chosen = METHODS[method]
    return f"{chosen.cost(grams)} cents, {chosen.days} day(s)"

print(quote("express", 500))  # -> 1000 cents, 1 day(s)
```

Adding `"pickup"` is one new entry. `quote` doesn't change. No base class was needed, because in Python a function is already a value that you can store.

**When an `if` is better.** If the set of cases is small and fixed, such as three order states, a `match` statement is easier to read. With an enum and `assert_never`, the type checker even lists every place you forgot. Open/closed is for the axis that really grows.

### L: Liskov substitution

**In plain words:** if code works with the parent, it must work with every child. The child may do the job differently, but it must keep the parent's promises.

This cache looks harmless:

```python
class InvoiceNotFound(Exception): ...

class InvoiceStore:
    def __init__(self, rows: dict[int, str]) -> None:
        self._rows = rows

    def get(self, invoice_id: int) -> str:
        if invoice_id not in self._rows:
            raise InvoiceNotFound(invoice_id)
        return self._rows[invoice_id]

class CachedInvoiceStore(InvoiceStore):
    def get(self, invoice_id: int) -> str | None:
        return self._rows.get(invoice_id)      # None instead of raising
```

The caller was written for the parent's promise, "you get an invoice or `InvoiceNotFound`":

```python
def show(store: InvoiceStore, invoice_id: int) -> str:
    try:
        return "200 " + store.get(invoice_id).upper()
    except InvoiceNotFound:
        return "404"

print(show(InvoiceStore({}), 7))  # -> 404
try:
    show(CachedInvoiceStore({}), 7)
except AttributeError as error:
    print(error)  # -> 'NoneType' object has no attribute 'upper'
```

A clean 404 became a 500. The rules for a safe replacement are:

- **Accept at least as much** as the parent. Don't demand stricter input.
- **Return no more kinds of result** than the parent. No surprise `None`.
- **Raise no new kinds of error** that callers don't expect.
- **Keep the behaviour promises**: "saved" means saved, "sorted" means sorted.

A type checker catches part of this. mypy says:

```text
error: Return type "str | None" of "get" incompatible with
    return type "str" in supertype "InvoiceStore"  [override]
```

It can't catch the rest. If the child returned an *old* invoice from the cache, every type would match and the promise would still be broken.

### I: Interface segregation

**In plain words:** don't force code to depend on methods it doesn't use. Ask for the small part you need.

Here a report needs one query, but asks for the entire repository:

```python
class RevenueReport:
    def __init__(self, repo: InvoiceRepository) -> None:   # 14 methods
        self.repo = repo
```

A reader can't see what the report touches. A typed test fake must provide 14 methods. A change to any of them may concern this class.

Describe only the need:

```python
from typing import Protocol

class PaidTotals(Protocol):
    def paid_total(self, month: str) -> int: ...

def revenue_report(invoices: PaidTotals, month: str) -> str:
    return f"{month}: {invoices.paid_total(month) / 100:.2f}"

class FakeInvoices:
    def paid_total(self, month: str) -> int:
        return 12_050

print(revenue_report(FakeInvoices(), "2026-05"))  # -> 2026-05: 120.50
```

The real repository matches `PaidTotals` without any edit.

The same idea applies to plain data, and this is where it appears most in web code. A service that takes the whole `Request` or the whole `Settings` object depends on everything inside. Pass `user_id: int` or `max_retries: int` instead.

### D: Dependency inversion

**In plain words:** business rules should not import technical details. Both should depend on a small contract, and the business side owns that contract.

```python
from vendor_sdk import VendorClient      # business code knows the vendor

class RefundService:
    def refund(self, payment_id: str, cents: int) -> None:
        client = VendorClient(api_key=os.environ["VENDOR_KEY"])
        client.create_refund(charge=payment_id, amount=cents)
```

You can't run this rule without the vendor's package, a key and a network. "Inverted" means the arrow is turned round: the adapter now depends on a contract from the business code.

```mermaid
flowchart TD
  M["main.py: builds everything"] --> S["RefundService"]
  M --> A["VendorGateway adapter"]
  S --> P["RefundGateway Protocol"]
  A -->|matches the shape| P
  A --> V["Vendor SDK"]
```

```python
from typing import Protocol

class RefundGateway(Protocol):          # lives next to the service
    def refund(self, payment_id: str, cents: int) -> None: ...

class RefundService:
    def __init__(self, gateway: RefundGateway) -> None:
        self._gateway = gateway

    def refund(self, payment_id: str, paid: int, cents: int) -> None:
        if not 0 < cents <= paid:
            raise ValueError("refund must be between 1 and the paid amount")
        self._gateway.refund(payment_id, cents)
```

Three terms get mixed up, so separate them clearly:

- **Dependency inversion** is the principle: which way the imports point.
- **Dependency injection** is a technique: pass the object in instead of creating it inside.
- **A DI container** is a tool that does the passing for you. You don't need one to do the other two.

### What duck typing changes

| | Classic answer | In Python |
| --- | --- | --- |
| S | Split into classes | Split into functions and modules too |
| O | Interface plus subclasses | Often a dict of functions |
| L | Compiler checks signatures | Only a type checker does, so run it in CI |
| I | Split one interface into many | Small `Protocol` beside each consumer |
| D | Interface needed before you can swap | Any matching object works, `Protocol` documents it |

The effect is that **S and L matter most** in Python. O, I and D become cheap, so you can wait until you need them. L becomes more dangerous, because nothing stops a bad substitute at run time.

## Code examples

### Dependency inversion with FastAPI

The place where real objects are created and connected is called the **composition root**. In FastAPI, small provider functions with `Depends` do this job. The service itself doesn't import FastAPI.

```python
from typing import Annotated
from fastapi import Depends, FastAPI, HTTPException
from pydantic import BaseModel

class VendorGateway:
    def refund(self, payment_id: str, cents: int) -> None:
        raise RuntimeError("would call the network")

def get_refund_service() -> RefundService:       # composition root
    return RefundService(VendorGateway())

class RefundIn(BaseModel):
    cents: int

app = FastAPI()

@app.post("/payments/{payment_id}/refunds", status_code=202)
def create_refund(
    payment_id: str,
    body: RefundIn,
    service: Annotated[RefundService, Depends(get_refund_service)],
) -> dict[str, str]:
    try:
        service.refund(payment_id, paid=5_000, cents=body.cents)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    return {"status": "accepted"}
```

The `paid=5_000` stands in for a database lookup. In a test, replace one function and no vendor code runs:

```python
from fastapi.testclient import TestClient

class FakeGateway:
    def __init__(self) -> None:
        self.calls: list[tuple[str, int]] = []

    def refund(self, payment_id: str, cents: int) -> None:
        self.calls.append((payment_id, cents))

fake = FakeGateway()
app.dependency_overrides[get_refund_service] = lambda: RefundService(fake)

client = TestClient(app)
print(client.post("/payments/p1/refunds", json={"cents": 900}).status_code)
print(client.post("/payments/p1/refunds", json={"cents": 9_000}).status_code)
print(fake.calls)
```

```text
202
422
[('p1', 900)]
```

### Over-engineering, and the way back

This is "SOLID" applied by habit. It has one implementation, no second one planned, and three names to learn:

```python
class ITaxCalculator(ABC):
    @abstractmethod
    def calculate(self, cents: int) -> int: ...

class TaxCalculatorImpl(ITaxCalculator):
    def calculate(self, cents: int) -> int:
        return cents * 20 // 100

class TaxCalculatorFactory:
    def create(self) -> ITaxCalculator:
        return TaxCalculatorImpl()
```

The same thing in Python:

```python
def tax(cents: int) -> int:
    return cents * 20 // 100

print(tax(1_000))  # -> 200
```

If a second country arrives, callers can accept a `Callable[[int], int]`, and `tax` already matches it. The function was open to extension all along.

> [!TIP]
> A useful test for any abstraction: name the second implementation. "The test fake" counts when the first one touches the network, the clock or the disk. "We might need it one day" doesn't.

## Pitfalls and interview traps

> [!TRAP]
> **"Single responsibility means small classes."** Ten classes with one method each can be harder to change than one class of 150 lines. If a normal feature touches eight files every time, the code was split along the wrong line. Things that change together should stay together.

> [!TRAP]
> **"I use `Depends`, so I follow dependency inversion."** Injection is not inversion. If the service receives a `VendorClient` and calls `create_refund(charge=...)`, the vendor's names and errors are still inside your business code.

> [!TRAP]
> **A Protocol that copies the vendor.** `class Gateway(Protocol): def create_payment_intent(...)` looks abstract but describes one supplier. Name the methods after what *your* code needs, or the second supplier won't fit.

> [!TRAP]
> **Raising `NotImplementedError` in a subclass.** `ReadOnlyStore(Store)` whose `save()` raises is a Liskov violation. Callers that hold a `Store` will crash. Make the reading part its own small contract, and let only writable stores have `save`.

## Interview questions

### Q1. Explain SOLID briefly, as you would to a new team member.

They are five habits that keep code cheap to change.

Keep together what changes for the same reason, and separate the rest. Arrange code so that a new case is an addition, not an edit in six places. Make sure a replacement keeps the promises of what it replaces. Ask only for the methods you use. And let business rules define what they need from the outside, so they don't import a vendor or a database driver.

Then I'd add the warning: they are answers to a problem. If nothing hurts when the code changes, applying them adds files and gives nothing back. In Python, many of the solutions are a function, a dict or a small Protocol, not a class hierarchy.

### Q2. What does "one reason to change" really mean?

It is about who asks for the change. If finance can ask for a new discount rule and marketing can ask for new email text, those two parts should not live in one function, because each change puts the other at risk.

It isn't about counting methods. A repository with ten queries on invoices has one responsibility: how invoices are stored. A coordinator function that loads, calculates and sends also has one: the order of the steps.

My practical check is version history. If two parts of a file always change in separate commits, for separate reasons, I split them. If two files always change together, I consider joining them.

### Q3. How do you follow open/closed in Python without inheritance?

I keep the thing that varies in data. If each shipping method has a price function and a delivery time, I put these in a small dataclass and store the instances in a dict by name. The shared code looks one up and calls it. A new method is a new entry.

Functions are values in Python, so a one-method interface is usually unnecessary. I move to classes when a variant needs several methods and its own state, for example a payment provider with a client inside.

For a small, fixed set of cases I keep `match`, because all the logic is visible in one screen. The question is which axis grows: new cases, or new operations on the same cases.

### Q4. What does this print, and which principle is involved?

```python
from datetime import date, datetime

day = date(2026, 5, 1)
moment = datetime(2026, 5, 1)

print(isinstance(moment, date), moment == day)  # -> True False
try:
    print(moment < day)
except TypeError as error:
    print("TypeError")                          # -> TypeError
```

`datetime` is a subclass of `date`, so `isinstance` is true. But the comparison with a `date` is always unequal, and ordering them raises `TypeError`. That is a Liskov problem in the standard library: a function that accepts any `date` and compares it with another date breaks when it receives a `datetime`.

It causes real bugs. A field annotated `date` accepts a `datetime` for the type checker too, because it is a subclass. I convert at the boundary with `moment.date()`, after choosing the right time zone, and I let Pydantic validate incoming dates.

### Q5. Does Liskov substitution matter if I use Protocols and no inheritance?

Yes, even more. The principle is about replacing one implementation with another, not about the `class Child(Parent)` syntax. A fake, a cache wrapper and a second vendor are all substitutes.

With Protocols the type checker compares names and types. It can't see that one implementation raises `NotFound` and another returns an empty object, or that one is safe to call twice and another charges the customer twice.

So I write the promises down in the Protocol's docstring: what happens when the item is missing, which errors can appear, whether a repeat call is safe. Then I check them with one shared set of tests that runs against every implementation, including the fake.

### Q6. What is wrong with this code?

```python
class Repository(Protocol):
    def get(self, id: int) -> Order: ...
    def add(self, order: Order) -> None: ...
    def delete(self, id: int) -> None: ...
    def search(self, text: str) -> list[Order]: ...
    def export_csv(self) -> bytes: ...

def order_label(repo: Repository, order_id: int) -> str:
    order = repo.get(order_id)
    return f"{order.number} for {order.customer_name}"
```

`order_label` asks for five abilities and uses one. A fake that satisfies the type checker must provide all five, and a reader can't tell that this function never deletes.

There is a simpler fix than a smaller Protocol. The function doesn't need a repository at all. It needs an order. I would write `order_label(order: Order)` and let the caller load it. Then it is a pure function with no fake in its test.

`export_csv` also looks out of place. It is about presentation, and it changes for other reasons than storage.

### Q7. What is the difference between dependency inversion, dependency injection and a DI container?

Dependency inversion is a rule about imports: business code must not depend on technical details. It defines a small contract, and the detail fits itself to that.

Dependency injection is one way to get there: I pass the object in through the constructor or a parameter, instead of creating it inside. You can inject without inverting, for example by passing a vendor's client straight into the service.

A container is a library that builds the objects and passes them for you. In FastAPI, `Depends` covers this for requests. In a worker or a script I wire objects by hand in `main`, which is often ten lines. I'd consider a container only when manual wiring becomes a real burden.

### Q8. In a FastAPI project, where does the wiring belong?

At the edge, in one place per application. Long-lived objects such as the engine, the HTTP client and the cache client are created in the lifespan function. Provider functions then build a request's service from them, and routes receive it with `Depends`.

The service and the rules import nothing from FastAPI. The reason is practical: the same `RefundService` must also run in a queue worker and in a command-line script, where there is no request. If the service signature contains `Depends(...)`, it is tied to the web framework.

In tests I have two options. For the rules, I construct the service directly with a fake. For the API, I use `app.dependency_overrides`.

### Q9. How do the principles look different in Python than in Swift or Kotlin?

The goals are identical. The price of each step is different.

In Swift, I need a protocol before I can substitute a type, and each type must declare that it conforms, at least in an extension. So people add protocols early. In Python, any object with the right methods already works, and a Protocol added later matches the old classes unchanged. So waiting is safe.

On the other side, the Swift compiler checks every conformance. Python checks nothing when it runs. I replace that with a type checker in CI and with shared tests.

And the unit is smaller. A use case with one `execute` method is often just a function in Python, with its dependencies as parameters.

### Q10. When would you deliberately break one of these principles?

Often, when the code is small or won't live long. A script that runs once can mix reading, rules and printing. A `match` over three order states violates open/closed on paper, and I prefer it, because the states are fixed and the type checker finds missing cases.

I also import SQLAlchemy directly in services of simple CRUD apps. Hiding it behind repositories would mean writing a second, worse query language.

I would not relax two things. A substitute must keep its promises, because the damage appears far away, in production. And rules about money or permissions stay in pure functions, because they need many tests.

> [!SENIOR]
> Say what would change your mind. "I keep the direct import until we have a second storage or until tests become slow because of it" is a decision with a trigger. "It depends" is not.

### Q11. You inherit a 2,000-line `OrderService` class. How do you apply SOLID to it?

I don't rewrite it. First I look at what hurts: which parts change most, and where bugs come from. Version history answers both.

Then I protect behaviour with a few tests through the public methods, because I'm going to move code.

Next I pull out pure rules: price, refund limits, allowed state changes. They become functions with their own fast tests. This gives the most value for the least risk. Then I replace direct vendor calls with small gateways that are passed in. After that, groups of methods that share no data can become separate modules.

I do each step in a small pull request beside normal feature work, and start with the parts that the next feature touches. Quiet, ugly code stays as it is.

> [!SENIOR]
> Tie the refactoring to an outcome the business sees: "refund changes took a week and needed a full manual test, now they take a day". Without that, a refactoring project is the first thing to be cancelled.

### Q12. How would you make sure a second payment provider can really replace the first?

Types are the easy part. I'd write down the promises first: which errors mean "try again", which mean "declined", whether the same idempotency key can be sent twice, and whether a refund is immediate or only accepted.

Then I write one contract test suite and run it against the fake, and against both providers' sandbox environments on a schedule.

Real differences will appear. One provider confirms at once, and the other answers "pending" and calls a webhook later. If I hide that, I break Liskov in production. So I change the contract to the weaker promise, "accepted, result comes later", and make both fit.

The roll-out is gradual: a small percentage of traffic, with success rate and cost compared per provider.

## Problem solving

### Problem 1: Untangle a cancellation

This function works. List what makes it hard to test and change, then fix it in the smallest number of steps. The rule: free more than 24 hours before the start, otherwise half of the price.

```python
def cancel_booking(booking_id: int) -> None:
    with SessionLocal() as session:
        booking = session.get(Booking, booking_id)
        hours = (booking.starts_at - datetime.now(UTC)).total_seconds() / 3600
        fee = 0 if hours > 24 else booking.price // 2
        VendorClient(os.environ["VENDOR_KEY"]).charge(booking.card_ref, fee)
        booking.status = "cancelled"
        session.commit()
```

#### Solution

The problems: the fee rule can't run without a database, a vendor and the real clock. It charges even when the fee is 0. The vendor is created inside.

Step one is the most valuable. Take out the rule, with time as a parameter:

```python
from datetime import UTC, datetime, timedelta

def cancellation_fee(price: int, starts_at: datetime, now: datetime) -> int:
    return 0 if starts_at - now > timedelta(hours=24) else price // 2

start = datetime(2026, 5, 2, 12, tzinfo=UTC)
print(cancellation_fee(8_000, start, start - timedelta(hours=25)))  # -> 0
print(cancellation_fee(8_000, start, start - timedelta(hours=24)))  # -> 4000
```

Step two passes in what touches the outside world:

```python
def cancel_booking(
    session: Session, charge: Callable[[str, int], None],
    booking_id: int, now: datetime,
) -> None:
    booking = session.get_one(Booking, booking_id)
    fee = cancellation_fee(booking.price, booking.starts_at, now)
    booking.status = "cancelled"
    if fee:
        charge(booking.card_ref, fee)
```

The caller owns the transaction and commits. `charge` is a plain function, so no Protocol is needed yet.

Say this aloud too: the charge and the commit are still two systems. If the commit fails after the charge, the customer paid for a booking that is not cancelled. An idempotency key, or an outbox record handled by a worker, solves that. Better structure makes the problem visible, but doesn't solve it.

### Problem 2: One test suite for every substitute

You have a `Counter` contract for rate limiting: `hit(key)` returns the number of hits so far, starting at 1, and keys are independent. Write a reusable check that finds an implementation that breaks the promise, although its types are right.

#### Solution

The check takes a **function that builds** the object, so that every test starts clean:

```python
from collections import Counter as Tally
from collections.abc import Callable
from typing import Protocol

class HitCounter(Protocol):
    def hit(self, key: str) -> int: ...

def check_contract(make: Callable[[], HitCounter]) -> list[str]:
    broken = []
    counter = make()
    if [counter.hit("a"), counter.hit("a")] != [1, 2]:
        broken.append("first hit must be 1, then 2")
    counter = make()
    counter.hit("a")
    if counter.hit("b") != 1:
        broken.append("keys must be independent")
    return broken

class MemoryCounter:
    def __init__(self) -> None:
        self._hits: Tally[str] = Tally()

    def hit(self, key: str) -> int:
        self._hits[key] += 1
        return self._hits[key]

class ZeroBased(MemoryCounter):
    def hit(self, key: str) -> int:
        return super().hit(key) - 1        # hits *before* this one
```

```python
print(check_contract(MemoryCounter))  # -> []
print(check_contract(ZeroBased))
# -> ['first hit must be 1, then 2', 'keys must be independent']
```

With `ZeroBased`, a limit of 100 would let 101 requests through. mypy accepts it, and a code review could miss it.

In a real project this is a pytest fixture with parameters: the in-memory version and the Redis version both run the same tests. It also keeps your fake honest, which matters because every other test trusts it.

## Recap

- SOLID is about the cost of change. No pain, no need for the cure.
- S: separate code by who asks for the change, not by size. A coordinator is a valid job.
- O: put the varying part in data, often a dict of functions. Keep `match` for small fixed sets.
- L: a substitute keeps every promise: inputs, results, errors and behaviour. Types cover only part.
- I: ask for the smallest thing. Often that is a value, not an object.
- D: business code owns the contract and the adapter fits it. Injection alone is not inversion.
- In Python a Protocol can be added later without touching classes, so wait for a real need.
- Wire real objects in one place at the edge, and keep `Depends` out of services.
- Run one contract test suite against every implementation, fakes included.
