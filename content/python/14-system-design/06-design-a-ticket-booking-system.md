---
title: Design a Ticket Booking System
summary: "A complete case study: a million people want 50,000 seats at 10:00. Seat holds that expire, no double booking, a fair waiting room in Redis, and payments that finish too late."
level: senior
tags: [system-design, booking, concurrency, postgres, redis, waiting-room]
checked: 2026-12-23
---

## Overview

> "Design the backend of a ticket shop for concerts. Users open an event, choose seats on a map, pay and get tickets. Some events sell out in minutes. No seat may be sold twice."

On most days this is a small shop. Then a famous band opens its sale at 10:00, and a million people arrive in one minute for 50,000 seats.

So there are two separate problems, and it helps to say so early:

1. **Correctness.** Many people want the same seat, and payment takes minutes. One of them gets it, and nobody pays for nothing.
2. **The crowd.** The traffic of one minute is a thousand times the normal level. More servers alone don't help, because everybody wants the same few rows in the database.

My answer in short: Postgres decides who owns a seat, each hold has an end time, and a **waiting room** in front lets in only as many people as the shop can serve.

## Clarifying questions and requirements

### Questions that change the design

| Question | Why it matters | My assumption |
| --- | --- | --- |
| Numbered seats or just a count? | Rows or a counter | Both |
| How big is the largest sale? | Waiting room or not | 50,000 seats, 1 million people |
| How long may a user take to pay? | Length of the hold | 8 minutes |
| Is there a limit per person? | One more rule under load | 4 tickets |
| Is first come, first served required? | Order in the waiting room | No, but it must feel fair |

### Functional requirements

- See events and a seat map with free and taken seats.
- Choose seats, or ask for "the best 2 together".
- Hold them for some minutes, pay, and get tickets with a code for the gate.
- Cancel or refund an order. The seats go back on sale.

Out of scope: resale between fans, the tools for event organisers, and search.

### Non-functional requirements

| Requirement | Target |
| --- | --- |
| No double booking | Guaranteed by the database |
| Hold a seat | p95 under 300 ms, during the sale too |
| Seat map | At most 3 seconds old |
| Overload | A clear place in a line, no error pages |
| Clean end | Each unpaid seat is free again in minutes |

### Estimates

- **The crowd:** 1 million people with 10 requests each in the first minute is about **170,000 requests per second**. I will not build a booking database for that.
- **Real orders:** 50,000 seats with 2.5 tickets per order is only **20,000 orders**.
- **Shoppers at the same time:** I test the system for 5,000 active shoppers. One request every 2 seconds each is about 2,500 per second, which is normal work.

How fast can I let people in? **Little's law** says: people inside = arrival rate x time inside. A shopper stays about 4 minutes, so 5,000 / 240 s is about **21 people per second**.

If 60% of them buy, I must let in some 33,000 people. That takes about 27 minutes. This one number explains the whole architecture: the sale lasts half an hour, and the job is to keep 5,000 people inside and everybody else outside, calm and informed.

## API

| Endpoint | Does |
| --- | --- |
| `POST /v1/events/{id}/line` | Take a place in the waiting room |
| `GET /v1/events/{id}/sections/{s}/seats` | Seat states, cached for 1 second |
| `POST /v1/events/{id}/holds` | Hold these seats, or the best n |
| `POST /v1/orders/{id}/payment` | Start the payment, extend the hold |
| `GET /v1/orders/{id}` | State of the order, and the tickets |
| `DELETE /v1/orders/{id}` | Give the seats back early |

```http
HTTP/1.1 201 Created

{"order_id": 71, "seats": [1204, 1205], "total": {"value": 17800, "currency": "EUR"},
 "expires_in": 480}
```

If somebody else was faster, the answer is `409` with the seats that are gone, so that the app can mark them.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** the API sends `expires_in` in seconds, not only a time of day. The phone's clock can be wrong by minutes. The app starts its countdown from the moment of the response, with a monotonic clock. The countdown is only for the eyes: the server decides.

## High-level architecture

```mermaid
flowchart TD
  A["Apps and web"] --> C["CDN: event pages, map shapes"]
  A --> W["Waiting room service"]
  W --> R[("Redis: numbers")]
  A -->|with entry pass| B["Booking API"]
  B --> D[("Postgres: seats, orders, tickets")]
  B --> M[("Redis: seat map cache")]
  K["Workers"] --> D
  K --> P["Payment provider"]
```

- The **CDN** serves everything that is equal for all: event pages, images, the shape of the seat map.
- The **waiting room** is a separate small service. If it is busy, the shop doesn't notice.
- The **booking API** accepts a request only with a valid entry pass.
- **Workers** charge cards, free expired seats, create tickets and send mail.

All bookings of one event live in **one** Postgres database. The seats of an event are a shared resource, so splitting them would make the main rule harder.

## Data model

A venue has a fixed plan. For each event, I create one row per seat. That row is the thing people fight for, and it exists **before** the sale. So holding a seat is always an update of an existing row, never an insert.

```mermaid
stateDiagram-v2
  [*] --> free
  free --> held: hold with end time
  held --> free: expired or given back
  held --> sold: paid
  sold --> free: refunded
```

```python
import os
from datetime import datetime, timedelta

from sqlalchemy import (CheckConstraint, DateTime, ForeignKey, Index, UniqueConstraint,
                        and_, create_engine, func, or_, select, text, update)
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker


class Base(DeclarativeBase):
    type_annotation_map = {datetime: DateTime(timezone=True)}


class Order(Base):
    __tablename__ = "orders"
    id: Mapped[int] = mapped_column(primary_key=True)
    event_id: Mapped[int]
    customer_id: Mapped[int] = mapped_column(index=True)
    key: Mapped[str] = mapped_column(unique=True)  # idempotency key of the tap
    seat_count: Mapped[int]
    total: Mapped[int]  # in cents
    status: Mapped[str] = mapped_column(default="pending")  # paid, lost, expired
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
```

```python
class EventSeat(Base):
    __tablename__ = "event_seats"
    __table_args__ = (
        UniqueConstraint("event_id", "section", "row", "number"),
        CheckConstraint("(status = 'free') = (order_id IS NULL)", name="has_owner"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    event_id: Mapped[int]
    section: Mapped[str]
    row: Mapped[int]
    number: Mapped[int]
    price: Mapped[int]
    status: Mapped[str] = mapped_column(default="free")  # held, sold
    order_id: Mapped[int | None] = mapped_column(ForeignKey("orders.id"), index=True)
    held_until: Mapped[datetime | None]


class Ticket(Base):
    __tablename__ = "tickets"
    __table_args__ = (
        Index("uq_one_valid_ticket", "seat_id", unique=True,
              postgresql_where=text("voided_at IS NULL")),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    order_id: Mapped[int] = mapped_column(ForeignKey("orders.id"))
    seat_id: Mapped[int] = mapped_column(ForeignKey("event_seats.id"))
    voided_at: Mapped[datetime | None]
```

Why does this prevent double booking?

- A seat is **one row** with **one** `order_id`. Two owners can't fit in it.
- The partial unique index allows only one valid ticket per seat. Even if my booking code has a bug, the second ticket is refused.
- A refunded ticket gets a `voided_at`. It stays in the table as history, and the seat can be sold again.

The event table and the venue plan are left out, because nothing difficult happens there.

## Deep dive 1: holding seats

### An expired hold counts as free

The user needs minutes to pay. A database lock can't stay open that long, so the hold is **data**: a status and an end time. We commit at once.

I don't wait for a cleaning job to free old holds. The query itself treats a hold as free when its time is over:

```python
class SeatsTaken(Exception): ...


def is_free():
    expired = and_(EventSeat.status == "held", EventSeat.held_until < func.now())
    return or_(EventSeat.status == "free", expired)


def hold_seats(s, key: str, customer_id: int, event_id: int, seat_ids: list[int],
               minutes: int = 8) -> int:
    old = s.scalar(select(Order.id).where(Order.key == key))
    if old:
        return old  # the same tap again
    stmt = (
        select(EventSeat)
        .where(EventSeat.event_id == event_id, EventSeat.id.in_(seat_ids), is_free())
        .order_by(EventSeat.id)
        .with_for_update(nowait=True)
        .execution_options(populate_existing=True)
    )
    seats = s.scalars(stmt).all()
    if len(seats) != len(set(seat_ids)):
        raise SeatsTaken  # all or nothing
    order = Order(key=key, customer_id=customer_id, event_id=event_id,
                  seat_count=len(seats), total=sum(seat.price for seat in seats))
    s.add(order)
    s.flush()
    for seat in seats:
        seat.status, seat.order_id = "held", order.id
        seat.held_until = func.now() + timedelta(minutes=minutes)
    return order.id
```

Three details are worth saying aloud:

- **`func.now()` is the database clock.** Ten API servers have ten slightly different clocks. One clock must decide when a hold ends.
- **The price comes from the row**, never from the request.
- **All or nothing.** Two seats of three are useless for a family.

### Wait, fail or skip?

If another request has locked the row, there are three options:

| Option | What happens | Good for |
| --- | --- | --- |
| Default | Wait for the other | Money, short queues |
| `nowait=True` | Fail at once | Exact seats chosen by a user |
| `skip_locked=True` | Pretend the row isn't there | Any row will do |

For exact seats, waiting is useless: the other person will almost surely get them. `nowait` answers in a few milliseconds, and the user can choose again while seats are left.

`skip_locked` has a trap here. A and B both want seats 1 and 2. A locks 1. B skips 1 and locks 2. Then A skips 2. **Both fail**, and nobody has the seats. With `nowait` and a fixed order, B stops at seat 1, and A gets both.

### Fifty people, two seats

```python
engine = create_engine(os.environ["DATABASE_URL_SYNC"], pool_size=10)
DB = sessionmaker(engine)
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)
with DB.begin() as s:  # event 7, section A: 5 rows of 20 seats, ids 1 to 100
    s.add_all(EventSeat(event_id=7, section="A", row=row, number=n, price=89_00)
              for row in range(1, 6) for n in range(1, 21))


def try_hold(customer: int, seat_ids: list[int], key: str = "") -> int | None:
    try:
        with DB.begin() as s:
            key = key or f"{customer}:{seat_ids}"
            return hold_seats(s, key, customer, 7, seat_ids)
    except SeatsTaken:
        return None
    except OperationalError as exc:
        if exc.orig.sqlstate == "55P03":  # lock_not_available
            return None
        raise
```

```python
from concurrent.futures import ThreadPoolExecutor

with ThreadPoolExecutor(10) as pool:
    results = list(pool.map(lambda c: try_hold(c, [1, 2]), range(50)))
winners = [order_id for order_id in results if order_id]
print(len(winners))  # -> 1

with DB() as s:
    owners = s.scalars(select(EventSeat.order_id).where(EventSeat.id.in_([1, 2])))
    print(set(owners) == set(winners))  # -> True
```

One winner, 49 fast answers "taken", and both seats have the same owner.

### The best two together

When the user says "the best 2", the server chooses. This is good for us: we can spread people over different seats, so they fight less.

Read the free seats **without** a lock, find groups of neighbours, pick one of the best at random, and try to hold it. If somebody was faster, try another group:

```python
import random
from itertools import islice


def neighbours(seats, size: int):
    """Groups of `size` seats side by side. Input: sorted by row and number."""
    for i in range(len(seats) - size + 1):
        first, last = seats[i], seats[i + size - 1]
        if first.row == last.row and last.number - first.number == size - 1:
            yield [seat.id for seat in seats[i:i + size]]


def hold_best(customer: int, size: int, tries: int = 20) -> int | None:
    free = (
        select(EventSeat.id, EventSeat.row, EventSeat.number)
        .where(EventSeat.event_id == 7, EventSeat.section == "A", is_free())
        .order_by(EventSeat.row, EventSeat.number)
    )
    for _ in range(tries):
        with DB() as s:
            groups = list(islice(neighbours(s.execute(free).all(), size), 20))
        if not groups:
            return None
        if order_id := try_hold(customer, random.choice(groups)):
            return order_id
    return None


with ThreadPoolExecutor(10) as pool:
    orders = list(pool.map(lambda c: hold_best(c, 2), range(100, 120)))
print(len(set(orders)), None in orders)  # -> 20 False
```

Twenty couples got twenty different pairs. The read can be old, and that is fine, because `hold_seats` checks again under the lock. **Read loosely, write strictly** is the pattern of the whole system.

## Deep dive 2: from hold to ticket

### The payment that comes too late

The dangerous case: the user pays in the last second of the hold. The bank takes 20 seconds. Meanwhile the hold ends, and another person gets the seats. The first user has paid for nothing.

I reduce the risk in three steps:

1. **Extend the hold when the payment starts**, once, for example by 5 minutes. If the hold is already gone, refuse before any money moves.
2. **Authorise first, capture later.** An authorisation only reserves the money on the card. If we lose the seats, we cancel it, and the user never sees a charge.
3. **Decide in one transaction**, when the bank has said yes:

```python
def confirm(order_id: int) -> str:
    with DB.begin() as s:
        order = s.get_one(Order, order_id, with_for_update=True)
        if order.status != "pending":
            return order.status  # webhook and direct answer both call this
        mine = select(EventSeat).where(EventSeat.order_id == order_id)
        seats = s.scalars(mine.order_by(EventSeat.id).with_for_update()).all()
        complete = len(seats) == order.seat_count
        for seat in seats:
            seat.held_until = None
            seat.status = "sold" if complete else "free"
            seat.order_id = order_id if complete else None
        if complete:
            s.add_all(Ticket(order_id=order_id, seat_id=x.id) for x in seats)
        order.status = "paid" if complete else "lost"
        return order.status
```

`confirm` doesn't look at the clock. It asks only: "do these seats still carry my order id?". If the hold ended a second ago and nobody took the seats, the user still gets them. If somebody did, `order_id` has changed.

Both cases, with a hold that we let expire by hand:

```python
def let_expire(order_id: int) -> None:
    past = func.now() - timedelta(seconds=1)
    with DB.begin() as s:
        s.execute(update(EventSeat).where(EventSeat.order_id == order_id)
                  .values(held_until=past))


lucky = try_hold(201, [99, 100])
let_expire(lucky)
print(confirm(lucky), confirm(lucky))  # -> paid paid

slow = try_hold(202, [97, 98])
let_expire(slow)
fast = try_hold(203, [96, 97])         # takes one of the two seats
print(confirm(slow), confirm(fast))    # -> lost paid
print(try_hold(204, [98]) is not None) # -> True
```

After `paid`, a worker captures the money and sends the tickets. After `lost` (or `expired`, if the cleaning job was first), it cancels the authorisation, and the app says "you were not charged". The state machine around the provider, with `pending` rows and a status job, is in the Design a Payments and Wallet Service topic.

### The cleaning job

If expired holds count as free, do we need a job? Yes, for three other reasons: the seat map should show the seat as free, the order must get the state `expired`, and general tickets (below) need their count back.

It runs every few seconds and takes a batch of `pending` orders with `skip_locked`. It looks at the end of the hold, not at the age of the order, because a payment extends the hold. It is not needed for correctness. If it stops for an hour, no seat is sold twice.

### Tickets without a seat

For a standing area, there is only a number. One atomic update is enough:

```python
class Area(Base):
    __tablename__ = "areas"
    __table_args__ = (CheckConstraint("remaining >= 0", name="not_oversold"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    remaining: Mapped[int]


def take(s, area_id: int, count: int) -> bool:
    stmt = (
        update(Area)
        .where(Area.id == area_id, Area.remaining >= count)
        .values(remaining=Area.remaining - count)
        .returning(Area.remaining)
    )
    return s.scalar(stmt) is not None


Base.metadata.create_all(engine)
with DB.begin() as s:
    s.add(Area(id=1, remaining=5))
    s.flush()
    print([take(s, 1, 2) for _ in range(3)])  # -> [True, True, False]
```

A counter can't expire by itself. So here the job must give the tickets back, in the same transaction that changes the order from `pending` to `expired`. The status change happens once, so the count is returned once.

## Deep dive 3: the waiting room

### Numbers, like at the bakery

Each person gets a fixed number. A public counter says "now serving 4,200". If your number is lower, you may enter.

This idea is very cheap. The counter is the **same for everybody**, so the CDN can cache it for some seconds. A million waiting phones read one small file from the CDN and compare it with their own number. My servers hardly see them.

Who gets which number?

- People who come **before** 10:00 are mixed at random when the sale opens. So it makes no sense to arrive at 5:00 or to refresh quickly.
- People who come **after** 10:00 get the next number at the end.

```python
import os
import random

import redis

r = redis.Redis.from_url(os.environ["REDIS_URL"], decode_responses=True)
EARLY, NUMBERS, LAST, SERVING = (f"line:7:{x}" for x in
                                 ("early", "numbers", "last", "serving"))
r.delete(EARLY, NUMBERS, LAST, SERVING)


def join(customer: str) -> int | None:
    if not r.exists(SERVING):  # the sale isn't open yet
        r.sadd(EARLY, customer)
        return None
    number = r.hget(NUMBERS, customer)
    if number is None:
        r.hsetnx(NUMBERS, customer, r.incr(LAST))  # the first writer wins
        number = r.hget(NUMBERS, customer)
    return int(number)


def open_sale() -> None:
    people = list(r.smembers(EARLY))
    random.shuffle(people)
    if people:
        r.hset(NUMBERS, mapping={p: i for i, p in enumerate(people, 1)})
    r.set(LAST, len(people))
    r.set(SERVING, 0)  # last step: now the line is open
```

With a million names, read the set in parts with `sscan_iter`, because `smembers` blocks Redis for a moment. Somebody who joins while `open_sale` runs gets a number at the end with their next request.

The number belongs to the **account**, so ten browser tabs give one place. When it is your turn, you exchange the number for an entry pass:

```python
import time

import jwt

SECRET = "change-me-this-key-comes-from-settings"


def enter(customer: str) -> str | None:
    number = join(customer)
    if number is None or number > int(r.get(SERVING)):
        return None
    claims = {"sub": customer, "event": 7, "exp": int(time.time()) + 15 * 60}
    return jwt.encode(claims, SECRET, algorithm="HS256")


for i in range(100):
    join(f"early-{i}")
open_sale()
print(join("late"), join("late"))  # -> 101 101

r.incrby(SERVING, 40)              # let 40 people in
print(sum(enter(f"early-{i}") is not None for i in range(100)))  # -> 40
print(enter("late"))               # -> None
```

The booking API checks only the signature, the event and the end time of the pass. It doesn't ask Redis, so the shop continues if the waiting room is down.

### How fast to let people in

A small **admission job** runs every second and raises the counter. It starts with 21 per second from the estimate and then follows the real situation:

`let in = 5,000 - inside now - called but not here yet`, with a maximum per second

The third number is easy to forget. The public counter is cached, so people need some seconds to see that it is their turn. Without it, the job gives away the same free places again every second, and lets in far too many.

Many people have left the line and never come. After about a minute, the job stops counting them as "called", so their places go to the next numbers.

This is also the big brake for problems. If the database or the payment provider becomes slow, let in fewer people. If something is broken, set the rate to zero. People keep their place, and those inside can finish.

> [!SENIOR]
> Explain what the waiting room does to the rest of the design. With 21 new shoppers per second, one Postgres primary is enough, a simple counter row is enough, and there is no need for sharding or a queue in front of the database. One control at the door removes five complex solutions behind it.

## The seat map

5,000 shoppers look at the map and expect fresh colours. Split it by how often things change:

- **Shapes and positions** never change. They are a static file on the CDN.
- **States** are one character per seat (`0` free, `1` taken) in a fixed order. A section of 500 seats is 500 bytes.

The API keeps each section in Redis for 1 second. So the database gets about one query per section and second, no matter how many people look.

The app asks again every 2 seconds for the section on the screen. I could push changes with Server-Sent Events, but polling 500 cached bytes is simpler, and with the 1 second in Redis, the map is at most 3 seconds old. A map is always a bit old. The user learns the truth at the hold.

## Failure modes

| Failure | Effect | What I do |
| --- | --- | --- |
| API server dies during a hold | Transaction rolls back | Seats stay free |
| App is killed during payment | Order stays `pending` | Webhook confirms, app reads the order at the next start |
| Payment provider is slow | Holds fill up | Let in fewer people, extend the hold once |
| Waiting room Redis dies | No new entries | Passes stay valid; restore numbers from its log on disk |
| Postgres primary fails | No bookings for seconds | Stop entry, fail over, continue |

After a failover to an asynchronous standby, the last holds could be missing. For the time of a big sale, I use a synchronous standby.

## Scaling

- **Several big sales on one day:** give each event a home database. An event never needs data from another event, so `event_id` is a natural shard key.
- **API servers:** start them **before** 10:00. Automatic scaling needs minutes, and the crowd needs seconds.
- **Connections:** 40 API processes with 10 connections each are 400. Use a pooler such as PgBouncer.
- **Old events:** partition or archive seats some weeks after the show.

## Security and fairness

Bots are the real opponent. No single measure stops them, so I use several:

- One number per account, and accounts created in the last days get stricter checks.
- A limit per customer and per payment card.
- Rate limits per account and address at the edge, and a human check at the waiting room, not at the payment.
- Seat ids and prices from the client are only wishes. The server checks event, state and price.
- A hold costs the user nothing, so somebody can block many seats. Allow **one** open order per customer.

## Observability and rollout

On the dashboard during a sale:

- people waiting, let in per second, shoppers inside
- share of holds that end with "taken" (if it is high, the map is too old)
- share of holds that are paid, and orders with the state `lost`
- p95 of the hold request, lock waits, free database connections

After the sale, a check compares four numbers: sold seats, valid tickets, seats in paid orders, captured payments.

Before the first big event, test with the **shape** of the real traffic: a million people at the door in one minute, not a slow rise. Then start with medium events. On the day itself, no deployments, and one named person may stop the entry.

## Pitfalls and interview traps

> [!TRAP]
> **Checking and then writing.** "If the seat is free, set it to held" in two steps lets two requests pass the check. The check must happen under the lock or inside the `UPDATE`.

> [!TRAP]
> **Keeping the lock while the user pays.** 5,000 open transactions need 5,000 connections, and one lost phone blocks a seat until a timeout. Store the hold as data, and commit.

> [!TRAP]
> **Seats become free only when a job runs.** If the job stops, a sold-out event has hundreds of empty seats. Let the query treat an expired hold as free, and use the job to tidy up.

> [!TRAP]
> **"Kubernetes will scale up."** The new pods all wait for the same rows in the same database. Limit the people first, then talk about servers.

## Interview questions

### Q1. How do you guarantee that a seat is never sold twice?

Each seat of an event is one row that exists before the sale. The row has one owner, `order_id`. To hold it, I lock the row, check that it is free or that its hold has expired, and write my order id. Two requests can't do that at the same time.

At the end, the ticket table has a unique index on the seat for all valid tickets. If some new code forgets the lock, the database refuses the second ticket.

So there are two levels. The lock gives a quick and friendly answer, and the constraint gives the guarantee.

I would not use a check in Redis as the guarantee. It can lose data in a failover, and it isn't in the same transaction as the ticket.

### Q2. What is wrong with this code?

```python
@app.post("/seats/{seat_id}/hold")
def hold(seat_id: int, s: SessionDep, user: UserDep):
    seat = s.get(EventSeat, seat_id)
    if seat.status == "free" or seat.held_until < datetime.now():
        seat.status = "held"
        seat.customer_id = user.id
        seat.held_until = datetime.now() + timedelta(minutes=8)
        s.commit()
        return {"ok": True}
    raise HTTPException(409, "Taken")
```

- **A race.** Two requests read "free" and both write. The last one wins, and both users see `ok`.
- **A sold seat** has no `held_until`, so the comparison with `None` raises a `TypeError` and the user gets a 500. If the old value was still there, it would be worse: a sold seat could be held again.
- **The server's local clock**, without a time zone. Postgres returns aware datetimes, so comparing them with a naive one raises too. And each server has another time.
- **One seat per request.** For three seats, the app must call three times and may get only two.

I would select all seats `with_for_update(nowait=True)`, with the free check in the `WHERE` and `func.now()` as the clock.

### Q3. Why not put the holds in Redis, with `SET NX` and an expiry?

It works, and it is fast. `SET seat:1204 order-71 NX EX 480` gives one winner and frees itself. Many teams do this.

The price is a second source of truth. The hold is in Redis and the sale is in Postgres, so I must keep both equal. For three seats, I need a script to make it all or nothing. If Redis fails over, some holds disappear, and two users can be in the payment for one seat. The unique index then stops the second one after they have entered their card.

With the waiting room, Postgres gets perhaps 50 holds per second. That is little, so I keep one source of truth.

I would change my mind if we can't limit the entry, for example with a partner that sends us all traffic at once. Then Redis is a filter in front, and Postgres still decides.

### Q4. The bank says yes, but the hold has expired. What happens?

First I make it rare: when the payment starts, I extend the hold by five minutes.

If it still happens, `confirm` decides in one transaction. It locks the order and reads the seats that still carry its id. Are all of them there? Then nobody took them, and the user gets the tickets, although the time was over. Is one missing? Then the order is `lost`, and I free the others.

Because I only **authorised** the card, I cancel the authorisation. The user sees no charge, and the app offers similar seats.

Some payment methods can't authorise without charging. For them, a `lost` order starts an automatic refund, and I choose a longer hold.

### Q5. How do you enforce four tickets per customer?

Counting first and then inserting has a race: two parallel requests both count two and both add two. They touch different rows, so row locks on the seats don't help. This is write skew.

I add a partial unique index on `orders(event_id, customer_id)` for orders that are `pending`. So a customer has one open order at a time. In the hold transaction I insert the order **first**. A parallel request waits at the index and is then refused. After the insert, I count the paid tickets plus the new ones, and roll back if there are more than four.

An expired order that nobody cleaned would block its owner. So the hold first sets the customer's own expired orders to `expired`.

Of course, one person can have several accounts. The same limit per payment card catches a part of that.

### Q6. A festival sells 80,000 tickets without seats. What changes?

A row per ticket makes no sense, because all are equal. I use a counter with an atomic update: take two where at least two are left. A `CHECK` keeps it at zero or more.

The counter doesn't know about expired holds, so the job that expires an order also gives its tickets back, in the same transaction.

The new problem is a **hot row**: all orders update it. If a transaction holds it for 5 ms, the limit is about 200 orders per second. I do this update last, just before the commit.

With a waiting room, I stay far below that. Without one, I split the counter into 20 rows and choose one at random. If it is empty, I try the others. The last tickets then need more tries, which is acceptable.

### Q7. Is a random order fair? People who came first will complain.

I would discuss this with the product team, because it is a decision about people, not technology.

"First come, first served" sounds fair, but at 10:00:00 the order depends on network speed and on scripts. Everybody also comes hours early and refreshes, which creates load. A bot always wins this race.

With a random draw for all who are there at the start, a person with a slow phone has the same chance as a script. After the start, it is a normal line.

What makes it feel fair is information: your number, a rough waiting time, and a clear message when only few tickets are left. If the event is sold out, say it at once to all who wait. And the rules must be public before the sale.

### Q8. The user taps "Hold", the app shows an error, and they tap again. What do they see?

Without care, they see "these seats are taken", because their own first request took them.

So each tap has an idempotency key that is stored in the order with a unique constraint. The second request finds the order and returns it, with the time that is left.

If both requests run at the same moment, the second one meets the row lock and gets `409`. So before the app shows "taken", it asks for the customer's open order. If there is one with these seats, it opens the payment screen.

The same call repairs a killed app: at the start, ask for the open order, and continue with the server's remaining time. The phone never decides whether a hold is still valid.

### Q9. How do the scanners at the gate work when the network is bad?

20,000 people enter in an hour, and the mobile network in a full stadium is weak. So a scan must work offline.

The code on the ticket holds the ticket id, the event and a **signature** made with our private key. The scanner has only the public key. It can check that a ticket is real, without a server and without a secret that could be stolen from the device.

A signature doesn't show that a ticket was used twice or refunded. So the scanners load the list of voided tickets before the doors open, and share scans with each other over the local network, or with a small server at the gate. They send everything to us when they can.

Against screenshots, the app can show a code that changes every 30 seconds. That needs a time window, because phone clocks differ.

### Q10. Incident: the sale has started, and holding a seat takes 20 seconds. What do you do?

First the brake: set the entry rate to zero. People who wait lose nothing, and those inside get the capacity.

Then I look at where the time goes. Active connections at the maximum and low database CPU means waiting. `pg_stat_activity` shows for what. If it is `Lock`, I search the session at the front of the chain: often a transaction that does a slow call, such as the payment provider, while it holds rows. If the CPU is high, I look for one query, for example the seat map after its cache was lost.

I fix or switch off that part, then raise the entry rate slowly: 5 per second, 10, 20.

> [!SENIOR]
> Two things show experience. You protect the system before you understand the problem, with a control that was prepared for this. And afterwards you ask why the load test didn't find it: usually it tested many different seats, while real people all click on the front row.

### Q11. The concert is cancelled. 20,000 orders need a refund. How?

Not in one request, and not in one transaction.

I set the event to `cancelled`, which stops sales and holds at once. In the same transaction, an outbox event starts the work. A job then creates one refund row per paid order, with a unique constraint on the order. If the job dies and starts again, no order gets two refunds.

Workers send the refunds to the provider with the refund id as the idempotency key, at a speed the provider accepts. At 20 per second, 20,000 refunds take about 17 minutes. That is fine, if the mail to the users says "within some days".

Some refunds fail, for example because a card is closed. They go to a list for people in support. A dashboard shows done, open and failed, because the organiser will ask every hour.

### Q12. When would you use a message queue in front of the booking database?

A queue takes requests quickly and works on them at a steady speed. The API answers "we are working on it", and the client asks later for the result.

For exact seats I don't like it. The user waits without knowing if the seats are theirs, and most messages in the queue are for seats that are already gone. A direct answer in 50 ms is better for them and easier for us.

It fits when the user doesn't choose. In a **lottery** sale, people send a wish during two days, and a job then draws winners and charges cards. That is a very calm design, and I would suggest it for extreme demand.

A waiting room is also a queue, but one of people instead of requests. It limits the load **before** any work is created, and that is why I prefer it.

## Recap

- Two problems: correct seats, and a crowd at 10:00. Solve them separately.
- One row per seat and event, one owner per row, and a unique index on valid tickets as the guarantee.
- A hold is data with an end time by the database clock, not an open lock. Expired counts as free.
- Exact seats: `nowait` in a fixed order. Any seats: choose for the user and spread them.
- Extend the hold at payment, authorise first, and let one transaction decide between `paid` and `lost`.
- Without seats, use a counter with an atomic update, and give tickets back together with the status change.
- Little's law gives the entry rate. The waiting room gives numbers, and one public counter that the CDN can cache.
- The entry rate is your brake in every incident.
- The seat map may be 3 seconds old, because the hold tells the truth.
