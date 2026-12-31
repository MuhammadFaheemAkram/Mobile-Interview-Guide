---
title: Pagination, Idempotency, Versioning and Rate Limits
summary: "How to page large lists with a cursor, make a POST safe to retry, change an API without breaking old apps, and limit traffic fairly."
level: advanced
tags: [api-design, pagination, idempotency, versioning, rate-limiting, sqlalchemy]
checked: 2026-12-23
---

## Overview

By five o'clock a support agent has answered every page of the 60 open tickets, and 20 customers still have no answer. The tool shows the oldest first, 20 per page:

```text
GET /tickets?status=open&limit=20&offset=0    tickets 1 to 20
(the agent answers and closes all 20)
GET /tickets?status=open&limit=20&offset=20   tickets 41 to 60
(the agent closes these too)
GET /tickets?status=open&limit=20&offset=40   empty
```

After the first page was closed, tickets 21 to 40 moved up and became the new first page. The second request skipped exactly them. If new rows arrive at the top instead, the reader sees some rows twice. An offset counts positions, and in a changing list the positions move.

Paging is one of five things that work in a first version, with small tables, one app version and polite clients, and break later:

| Real life | The tool |
| --- | --- |
| A list has a million rows | **Pagination**: send it in pages |
| The phone lost the answer and sends again | **Idempotency key**: do the work once |
| Two people edit the same thing | **Optimistic concurrency**: detect it |
| Old app versions never update | **Versioning**: change without breaking |
| One client sends too much | **Rate limit**: say "slow down" |

Interviewers like these because each has an easy answer that fails under load or in a race.

The HTTP and REST API Design topic explains safe methods and ETags.

## How it works under the hood

### Offset pagination and its two problems

The simple way is "skip 40, take 20". In SQL this is `OFFSET 40 LIMIT 20`.

**Problem 1: deep pages are slow.** The database cannot jump to row 200,000. It must produce the first 200,000 rows in order, throw them away, and then give you 20. The cost grows with the page number.

**Problem 2: the list moves.** The user reads page 1, newest first. Then a new order arrives and everything shifts down by one. Page 2 now starts with a row that the user has already seen. If a row is deleted instead, one row is skipped and the user never sees it.

### Keyset pagination: continue after this row

Keyset pagination (also called cursor or seek pagination) does not count rows. The client says "I have seen up to this row, give me the next 20":

```sql
SELECT * FROM orders
WHERE (created_at, id) < ('2026-12-01 09:30:00+00', 981)
ORDER BY created_at DESC, id DESC
LIMIT 20;
```

With an index on `(created_at, id)`, Postgres goes directly to that place in the index and reads 20 rows. Page 10,000 costs the same as page 1. New rows at the top change nothing below.

Two rules make it correct:

- **The order must be unique.** Two orders can have the same `created_at`. Add the `id` at the end as a **tie-breaker**, or rows on the page border get lost.
- **Compare all sort columns together.** `(a, b) < (x, y)` means: `a` is smaller, or `a` is equal and `b` is smaller.

### The cursor is an opaque string

The **cursor** holds the sort values of the last row, packed into one string. **Opaque** means that the client sends it back but never looks inside.

The response holds `items` and `next_cursor`. When `next_cursor` is `null`, there are no more pages.

| | Offset | Keyset |
| --- | --- | --- |
| Deep pages | Slower and slower | Constant |
| Stable while rows are added | No | Yes |
| Jump to page 37 | Yes | No |
| Good for | Admin tables, small lists | Feeds, sync, infinite scroll |

### Idempotency keys: one tap, one order

The client creates a random id when the user taps "Pay" and sends it with every retry of that tap. The server saves the id **in the same transaction** as the order.

```mermaid
sequenceDiagram
  participant App as Mobile app
  participant API as API
  participant DB as Postgres
  App->>API: POST /orders with key K
  API->>DB: insert K and order 42, commit
  API--xApp: response lost
  App->>API: POST /orders with key K
  API->>DB: insert K
  DB-->>API: K already exists
  API-->>App: saved response for order 42
```

A **unique constraint** on user and key does the real work. "First check whether the key exists, then insert" has a gap between the two steps, and two parallel requests can both pass the check. The constraint has no gap.

The server stores these things with the key:

- **The user id.** A key belongs to one user, so nobody can read another user's saved response.
- **A fingerprint**: a hash of the path and body. The same key with another request is a client bug.
- **The response** (and its status, if that varies), to send the same answer again.
- **The creation time**, so that old keys can be deleted (left out of the example below).

The header is usually called `Idempotency-Key`. It is still an IETF draft, not an RFC. The draft suggests `400` for a missing key, `422` for a reused key with another body, and `409` while the first request is still running.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** don't create the key in the network layer or in a retry interceptor. Create it when the user taps, and save it with the pending action (Core Data, Room, a local database). Then a retry after the app was killed still sends the same key.

### Versioning: most changes need no version

First know which changes break an old app:

| Safe | Breaking |
| --- | --- |
| Add an optional request field | Make a field required |
| Add a response field | Remove or rename a field |
| Add an endpoint | Change a type or a meaning |
| Loosen a validation rule | Tighten a validation rule |

Adding a new **enum value** to a response is in between. It breaks every app that has no "unknown" case.

When you cannot avoid a breaking change, there are two common places for the version:

- **In the URL**, `/v2/orders`: visible in logs and easy to route, but people tend to copy the whole API.
- **In a header**, `Api-Version: 2026-12-01`: clean URLs and small steps, but easy to forget and harder to test by hand.

For a mobile product, URL versions for rare big changes, and only adding fields for everything else, is a good default.

### Rate limiting algorithms in brief

| Algorithm | How | Weak point |
| --- | --- | --- |
| Fixed window | Count per minute | Double traffic around the border |
| Sliding log | Keep each timestamp | Memory per request |
| Sliding counter | Mix this and the last window | An estimate, usually close enough |
| Token bucket | Tokens refill, each call takes one | Two numbers to choose |

The **border** problem: with 100 per minute, a client sends 100 at 10:00:59 and 100 more at 10:01:00. That is 200 in two seconds, and each window looks fine.

Token bucket is a common choice for public APIs. It allows a short burst, such as an app opening and sending eight calls, and still holds the average. For "five login attempts per 15 minutes", a simple window is easier to explain and good enough.

When the limit is reached, answer `429` with `Retry-After`. You can also tell clients in advance:

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 12
RateLimit-Policy: "default";q=100;w=60
RateLimit: "default";a=0;w=12
```

`q` is the quota, `a` what is still available, and `w` the seconds for it. These headers are also an IETF draft, and the names still change: until November 2026 they were `r` and `t`. Many APIs send older `X-RateLimit-...` headers, which have no common definition.

## Code examples

### Keyset pagination with SQLAlchemy

The model has an index that matches the sort order:

```python
import os
from datetime import datetime

from sqlalchemy import DateTime, Index, create_engine, select, text, tuple_
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

engine = create_engine(os.environ["DATABASE_URL_SYNC"])


class Base(DeclarativeBase): ...


class Order(Base):
    __tablename__ = "orders"
    __table_args__ = (Index("ix_orders_feed", "created_at", "id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)
with engine.begin() as conn:  # 100,000 orders, five in each second
    conn.execute(text("""
        INSERT INTO orders (id, created_at)
        SELECT n, timestamptz '2026-12-01 00:00Z' + (n / 5) * interval '1 second'
        FROM generate_series(1, 100000) AS n"""))
with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
    conn.execute(text("VACUUM ANALYZE orders"))
```

Now the cursor and the query. We ask for one row more than the page size. If it arrives, there is a next page, and no `COUNT` is needed:

```python
import base64
import json


def encode_cursor(order: Order) -> str:
    raw = json.dumps([order.created_at.isoformat(), order.id]).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def decode_cursor(cursor: str) -> tuple[datetime, int]:
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        created_at, order_id = json.loads(base64.urlsafe_b64decode(padded))
        return datetime.fromisoformat(created_at), int(order_id)
    except (ValueError, TypeError) as error:
        raise ValueError("invalid cursor") from error  # the API answers 400


def feed(session: Session, cursor: str | None, limit: int = 20):
    newest_first = (Order.created_at.desc(), Order.id.desc())
    query = select(Order).order_by(*newest_first).limit(limit + 1)
    if cursor:
        last_seen = tuple_(*decode_cursor(cursor))
        query = query.where(tuple_(Order.created_at, Order.id) < last_seen)
    rows = session.scalars(query).all()
    page = rows[:limit]
    return page, encode_cursor(page[-1]) if len(rows) > limit else None


with Session(engine) as session:
    page, cursor = feed(session, None, limit=3)
    print([order.id for order in page])  # -> [100000, 99999, 99998]
    page, cursor = feed(session, cursor, limit=3)
    print([order.id for order in page])  # -> [99997, 99996, 99995]
```

Orders 99999 to 99995 have the same second, so the page border falls inside a group of equal times. The `id` in the cursor is what keeps 99997 from being lost.

### Measure it: how many rows are read?

`EXPLAIN ANALYZE` runs the query and reports each step. The deepest step reads the rows, so we print its row count:

```python
from sqlalchemy.dialects import postgresql


def rows_read(session: Session, query) -> tuple[str, int]:
    sql = query.compile(
        dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}
    )
    explain = text(f"EXPLAIN (ANALYZE, FORMAT JSON) {sql}")
    node = session.execute(explain).scalar_one()[0]["Plan"]
    while "Plans" in node:
        node = node["Plans"][0]
    return node["Node Type"], int(node["Actual Rows"])


by_time = select(Order).order_by(Order.created_at.desc(), Order.id.desc())
with Session(engine) as session:
    print(rows_read(session, by_time.offset(50_000).limit(20)))
    target = session.scalars(by_time.offset(49_999).limit(1)).one()
    after = tuple_(Order.created_at, Order.id) < tuple_(target.created_at, target.id)
    print(rows_read(session, by_time.where(after).limit(20)))
```

```text
('Index Only Scan', 50020)
('Index Only Scan', 20)
```

Both give the same 20 orders. The offset version reads 50,020 rows to do it.

### An idempotent POST

The key record has a primary key made of user and key. That is our unique constraint:

```python
import hashlib
import os
from typing import Annotated

from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy import create_engine, func, select
from sqlalchemy.dialects.postgresql import JSONB, insert
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker


class Base(DeclarativeBase): ...


class Payment(Base):
    __tablename__ = "payments"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int]
    amount_minor: Mapped[int]


class IdempotencyRecord(Base):
    __tablename__ = "idempotency_records"
    user_id: Mapped[int] = mapped_column(primary_key=True)
    key: Mapped[str] = mapped_column(primary_key=True)
    fingerprint: Mapped[str]
    response: Mapped[dict | None] = mapped_column(JSONB)


engine = create_engine(os.environ["DATABASE_URL_SYNC"])
SessionLocal = sessionmaker(engine)
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)
```

The handler tries to insert the key first. `ON CONFLICT DO NOTHING ... RETURNING` gives a row only to the request that won:

```python
app = FastAPI()


class PaymentIn(BaseModel):
    amount_minor: int


@app.post("/payments", status_code=201)
def pay(
    data: PaymentIn,
    x_user: Annotated[int, Header()],  # stands in for real authentication
    idempotency_key: Annotated[str, Header(min_length=16, max_length=100)],
):
    who = {"user_id": x_user, "key": idempotency_key}
    raw = "POST /payments " + data.model_dump_json()
    fingerprint = hashlib.sha256(raw.encode()).hexdigest()
    claim = (
        insert(IdempotencyRecord)
        .values(**who, fingerprint=fingerprint)
        .on_conflict_do_nothing()
        .returning(IdempotencyRecord.key)
    )
    with SessionLocal.begin() as session:  # one transaction for everything
        is_first = session.scalar(claim) is not None
        record = session.get_one(IdempotencyRecord, who)
        if not is_first:
            if record.fingerprint != fingerprint:
                raise HTTPException(422, "This key was used with another body")
            headers = {"Idempotency-Replayed": "true"}
            return JSONResponse(record.response, 201, headers)
        payment = Payment(user_id=x_user, amount_minor=data.amount_minor)
        session.add(payment)
        session.flush()  # sends the INSERT, so the id exists
        record.response = {"id": payment.id, "amount_minor": payment.amount_minor}
        return record.response
```

Now five copies of the same request arrive together:

```python
from concurrent.futures import ThreadPoolExecutor

from fastapi.testclient import TestClient

client = TestClient(app)
headers = {"X-User": "7", "Idempotency-Key": "3f0c8a52-tap-on-pay"}


def send(amount: int):
    return client.post("/payments", json={"amount_minor": amount}, headers=headers)


with ThreadPoolExecutor(5) as pool:
    answers = list(pool.map(send, [1990] * 5))
print({(a.status_code, a.json()["id"]) for a in answers})         # -> {(201, 1)}
print(sum("idempotency-replayed" in a.headers for a in answers))  # -> 4
print(send(5000).status_code)                                     # -> 422
with SessionLocal() as session:
    print(session.scalar(select(func.count(Payment.id))))         # -> 1
```

Why this is safe: the second `INSERT` of the same key **waits** until the first transaction ends. If the first commits, the second gets no row back and reads the saved answer. If the first fails, its key is rolled back too, and the second one does the work.

> [!NOTE]
> This works because all the work is in one database. If the handler calls a payment provider, one transaction is not enough. Problem 2 shows that case.

### Optimistic concurrency in the database

SQLAlchemy can keep a version number for you. Every `UPDATE` then also checks it:

```python
class Profile(Base):
    __tablename__ = "profiles"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str]
    version: Mapped[int] = mapped_column()
    __mapper_args__ = {"version_id_col": version}
```

The ORM sends `UPDATE profiles SET name=..., version=2 WHERE id = 1 AND version = 1`. If another transaction saved first, no row matches and the flush raises `StaleDataError`. Turn that into `412` or `409`.

This protects two requests that overlap. A user may also have read the data a minute ago, in an earlier request. So the client must send the version it saw (`If-Match` or a body field), and you compare it with the loaded row before you change anything.

### A rate limit as a dependency

The count must live outside the process, because each worker has its own memory. Redis `INCR` is atomic: two workers can't both read 4 and write 5.

```python
import os
from typing import Annotated

import redis
from fastapi import Depends, FastAPI, Header, HTTPException, Response
from fastapi.testclient import TestClient

store = redis.Redis.from_url(os.environ["REDIS_URL"])
LIMIT, WINDOW = 3, 60


def rate_limit(response: Response, x_user: Annotated[str, Header()]) -> None:
    key = f"rate:orders:{x_user}"
    with store.pipeline(transaction=True) as pipe:
        pipe.incr(key)
        pipe.expire(key, WINDOW, nx=True)  # only when it has no expiry yet
        pipe.ttl(key)
        used, _, seconds_left = pipe.execute()
    state = f'"orders";a={max(LIMIT - used, 0)};w={seconds_left}'
    headers = {"RateLimit": state}
    if used > LIMIT:
        headers["Retry-After"] = str(seconds_left)
        raise HTTPException(429, "Too many requests", headers)
    response.headers.update(headers)


app = FastAPI()


@app.get("/orders", dependencies=[Depends(rate_limit)])
def list_orders():
    return []


store.delete("rate:orders:7")
client = TestClient(app, headers={"X-User": "7"})
print([client.get("/orders").status_code for _ in range(4)])
blocked = client.get("/orders")
print(blocked.headers["ratelimit"], "| wait", blocked.headers["retry-after"])
```

```text
[200, 200, 200, 429]
"orders";a=0;w=60 | wait 60
```

This is a fixed window that starts with the first call. A token bucket needs "read, calculate, write" as one step, which in Redis means a small Lua script.

### Two versions, one piece of logic

Only the edge of the system knows about versions. The v1 route calls the same service function and translates the result:

```python
def deprecated(response: Response) -> None:
    response.headers["Deprecation"] = "@1782864000"  # 1 July 2026, Unix time
    response.headers["Sunset"] = "Thu, 01 Jul 2027 00:00:00 GMT"


@app.get("/v1/orders/{order_id}", deprecated=True, dependencies=[Depends(deprecated)])
def order_v1(order_id: int) -> OrderV1:
    order = load_order(order_id)  # the v2 route calls this too
    return OrderV1(id=order.id, total=Decimal(order.total_minor) / 100)
```

`Deprecation` (RFC 9745) says since when it is deprecated. `Sunset` (RFC 8594) says when it stops working. They help outside developers. Your own old apps don't read them, so you also need usage numbers and an update screen.

## Pitfalls and interview traps

> [!TRAP]
> **Sorting by a column that is not unique.** `ORDER BY created_at LIMIT 20` may return equal rows in any order, and in a different order next time. Rows get lost or repeated at page borders, with offset too. Always end with the primary key.

> [!TRAP]
> **`total_count` on every page.** Counting all matching rows of a big table can cost far more than the page itself. Infinite scroll needs only "is there more?". If people need a number, send a cached count or "1,000+".

> [!TRAP]
> **A new idempotency key for each retry.** Then every retry looks like a new action. The key belongs to the user's tap, not to the HTTP call.

> [!TRAP]
> **Limiting by IP address only.** Mobile operators and offices put thousands of people behind one address, so one busy user can block all of them. Use the user id or API key after login, and a generous IP limit only for calls such as login.

> [!WARNING]
> A cursor is not a permission. Base64 is not encryption, and a user can edit it. Always add `WHERE user_id = ...` from the token, never from the cursor.

## Interview questions

### Q1. Which ways do you know to paginate a list, and which is your default?

Offset pagination skips a number of rows. Keyset pagination continues after the last row the client saw, and gives that position to the client as an opaque cursor.

My default for a mobile API is keyset. The app shows an infinite list, nobody jumps to page 37, and rows are added while the user scrolls. Keyset stays stable, and page 500 is as fast as page 1. I use offset for small tables and admin screens, where people want page numbers and any sort column.

In both cases I set a maximum page size on the server. Otherwise somebody will ask for `limit=1000000`.

### Q2. Why does OFFSET get slow, even with an index?

A B-tree index is sorted, but it does not store positions. Postgres doesn't know where row 200,000 is. So it walks the index from the start, throws away 200,000 entries and returns 20. The index avoids a sort, but the work still grows with the offset.

"Rows after this value" is something a B-tree is good at: it goes down the tree once, then reads 20 neighbours.

Users rarely reach deep pages, but crawlers, exports and sync jobs do.

### Q3. Why does a keyset cursor need the id as well as the date?

The sort order must be unique. If five orders have the same `created_at` and the page ends in the middle of them, "older than this date" skips the rest of the five. "Older or equal" sends some of them twice.

With `(created_at, id)` each row has exactly one position. The condition compares both values together: earlier date, or the same date and smaller id.

The index needs the same columns in the same order, so that it serves both the filter and the sort.

One small trap: Postgres stores microseconds. If the cursor rounds to milliseconds, rows near the border get lost.

### Q4. What do you put in the cursor, and do you sign it?

I put in the sort values of the last row, and often the sort name and a hash of the filters. Then I can reject a cursor from "newest" that is used with "cheapest". I encode it as base64url, which is safe in a URL.

It is opaque by contract: the documentation says "send it back, don't parse it". So I can change the inside later, with a version number in it if old cursors must keep working.

I usually don't sign it. A changed cursor only starts the list at another place, and the query still filters by the user from the token. I validate it strictly and answer `400` if it is broken.

### Q5. What is wrong with this code?

```python
@app.post("/orders", status_code=201)
def create_order(data: OrderIn, key: IdempotencyKey, session: SessionDep):
    saved = session.get(IdempotencyRecord, key)
    if saved is not None:
        return saved.response
    order = Order(**data.model_dump())
    session.add(order)
    session.commit()
    session.add(IdempotencyRecord(key=key, response={"id": order.id}))
    session.commit()
    return {"id": order.id}
```

There are three bugs. The first is a race. Two copies arrive together, both find nothing, and both create an order. A check in Python is not enough. I would insert the key first and let the unique constraint decide who wins.

The second is two commits. If the process dies between them, the order exists but the key does not. The retry creates a second order. Both writes belong in one transaction.

The third is security: the key is not tied to a user. If I send another person's key, I get their response. The primary key should be user and key.

### Q6. What do you return for a reused key with another body, a request still running, or a request that failed?

**Another body:** `422` with a clear code. It is a client bug. Returning the old result silently is worse: the user changed the amount to 50 and sees a success for 20.

**Still running:** if the work is one short transaction, the second insert waits a moment on the unique index and then gets the saved answer. I set a lock timeout so that a stuck transaction doesn't block every retry. If the work is long, I save the key as "in progress" and answer `409` with `Retry-After`.

**Failed:** a final business result, such as "card declined", I save and replay. A crash or `500` in our own transaction rolls back together with the key, so a retry can do the work. A timeout from an outside provider is **unknown**, not failed: the key stays, as in Problem 2.

I keep keys at least as long as clients may retry. With an offline queue in the app, that can be days.

### Q7. How do you version an API for mobile apps that you cannot force to update?

I try not to need versions. I only add: new optional fields, new endpoints. The app ignores what it doesn't know, including unknown enum values. That covers most changes.

For a real break I use a new URL version for that resource, not for the whole API. Both versions call the same service code.

I also put two things in the first release of the app, because later is too late. Every request sends the app version and platform. And the app understands a "this version is no longer supported" answer and shows an update screen.

### Q8. How do you retire an old API version?

First I stop the growth: no new client may use it. I mark it as deprecated in OpenAPI and send the `Deprecation` and `Sunset` headers for outside developers.

Then I look at who still calls it: by app version, platform and country. Often the last few per cent have old phones that cannot install the new app. That is a product decision, because we lose those users.

Next I show an "update available" message, later a required update for the oldest versions. Before the final date I do short planned switch-offs, called **brownouts**: v1 fails for ten minutes on a weekday morning. Forgotten scripts and partner systems show up then.

At the end the endpoint returns `410 Gone` with a clear message.

> [!SENIOR]
> Give product a comparison: the cost of keeping it (tests, security fixes, slower changes) against the number of real users. Agree on a support window, for example 12 months.

### Q9. When do you use optimistic concurrency, and when a lock?

Optimistic means: don't lock, check at the end. Each row has a version, and the update succeeds only if the version is still the one I read. It fits when conflicts are rare and when a person thinks between reading and saving. I can't hold a database lock while someone edits a form.

A pessimistic lock, `SELECT ... FOR UPDATE`, fits short work inside one transaction where conflicts are common, such as taking the last items from stock.

When the check fails, the API answers `412` for `If-Match`, or `409` for a version field in the body. The app reloads and lets the user decide. Retrying automatically with the new version would bring back the lost update that we wanted to prevent.

### Q10. Where do you enforce rate limits, and what if Redis is down?

In layers. The CDN or Nginx stops obvious floods by IP before they reach Python. In the application I limit per user or API key, because only there I know who it is and how expensive the endpoint is. A search can cost 100 times more than reading a profile, so expensive endpoints get their own limit.

The counters are in Redis, shared by all workers, and the update must be atomic.

If Redis is down, I must choose. For normal endpoints I **fail open**: let requests through, and send an alert. A broken limiter should not take the product down. For login or sending text messages I **fail closed** or fall back to a strict limit in each process, because there the limit is a security control.

The Redis call also needs a short timeout, or a slow Redis makes every request slow.

> [!SENIOR]
> The senior part is "fail open or closed, per endpoint", decided before the incident, plus the difference between fairness (rate limits per client) and survival (a cap on total work in progress, with fast `503` answers).

### Q11. After a short outage, the API comes back and falls over again within seconds. Why, and what do you do?

This is a retry storm. During the outage every app kept failing and retrying. When we come back, all of them arrive together, plus the normal traffic. If they all got `Retry-After: 30`, they even arrive in the same second.

Right now I would cut the load at the edge: let a part of the traffic in, answer the rest with a cheap `503`, and open it step by step. Caches need a moment to fill again.

For the future, the clients need exponential backoff with **jitter**, which is a random part in the waiting time, and a maximum number of tries. On the server I add some randomness to `Retry-After`, a limit on work in progress, and timeouts so that dead requests don't hold connections.

Old app versions with a bad retry loop stay in the field for a year, so the server's protection must work without their help. And without idempotency keys, the storm creates duplicate orders too.

### Q12. An app must sync 50,000 changed records after being offline. How do you design the endpoint?

I use a keyset cursor over changes: `GET /changes?cursor=...&limit=500`, ordered by `(updated_at, id)`. The app saves the cursor together with the records in one local transaction. If it is killed in the middle, it continues from there.

Deletes need care. A deleted row does not appear in any query, so I keep a marker row (a **tombstone**) for a period such as 30 days. If the cursor is older than that, I answer "start again" and the app does a full sync.

There is a subtle bug with timestamps. A long transaction can commit a row with an older `updated_at` after the app has already passed that time. The app never sees it. A simple fix is to serve only rows older than some seconds, longer than my longest write transaction. I also let the app apply a row twice without harm.

## Problem solving

### Problem 1: Keyset with mixed directions

A shop lists products by price from high to low, and equal prices by id from low to high. Write the condition for "after the product with price 500 and id 7".

#### Solution

`(price, id) < (500, 7)` is wrong here. A tuple comparison uses one direction for all columns. With mixed directions, write the rule in words: "a lower price, or the same price and a higher id".

```python
def after(price: int, id_: int):
    same_price = and_(Product.price == price, Product.id > id_)
    return or_(Product.price < price, same_price)


query = (
    select(Product)
    .where(after(500, 7))
    .order_by(Product.price.desc(), Product.id.asc())
)
```

With the products 3 (900), 5, 7 and 8 (all 500) and 9 (200), this returns 8 and then 9.

For speed, the index needs the same mixed order: `Index("ix_feed", Product.price.desc(), Product.id)`. Postgres is also not as good at using an `OR` as a start point, so add the redundant `Product.price <= price`. It gives the index one clear range to begin with.

If you can, sort all columns in one direction and keep the simple tuple form. Avoid `NULL` in sort columns: comparing with `NULL` gives neither true nor false, so those rows vanish.

### Problem 2: Idempotency around a payment provider

`POST /payments` must charge a card through an outside provider. The process can die at any line. Design it so that a customer is never charged twice and no payment is forgotten.

#### Solution

You cannot put an HTTP call to another company inside your database transaction. A rollback does not undo the charge. So split the work into steps, and save the state before and after the call:

```mermaid
stateDiagram-v2
  [*] --> pending: key and payment saved
  pending --> succeeded: provider says paid
  pending --> failed: provider says declined
  pending --> pending: timeout, ask again
  succeeded --> [*]
  failed --> [*]
```

1. **Transaction 1:** insert the idempotency key and a `Payment` with the state `pending`. Commit.
2. **Call the provider**, with no transaction open. Send your payment id as **their** idempotency key.
3. **Transaction 2:** save the result and the response. Commit.

Then go through the failures:

| Dies when | What is true | Who repairs it |
| --- | --- | --- |
| Before step 2 | Not charged, `pending` | The repair job calls again |
| During step 2 | Unknown | Same call, same key: the provider returns the first result |
| Before step 3 | Charged, still `pending` | The repair job or the provider's webhook |

- A **repair job** looks for payments that are `pending` for more than a minute. It asks the provider for the status, or repeats the call with the same key.
- A retry from the app that finds `pending` gets `409` with `Retry-After`, or `202` with a link to the payment.
- A timeout is **not** a failure. Never mark it as `failed`, because the charge may have worked.
- After the provider's key expiry time, ask for the status and don't repeat the call.

Say this sentence in the interview: "Exactly once delivery is not possible, so I send at least once and make the receiver ignore duplicates."

## Recap

- Offset reads and throws away all earlier rows, and pages shift when data changes. Keyset continues after the last row.
- A keyset order must be unique: add the id, and give the index the same columns.
- One tap has one idempotency key. A unique constraint on user and key decides who wins, in the same transaction as the work.
- A call to another system needs saved states, their idempotency key, and a repair job.
- Add fields, don't change them. Version only real breaks, keep one implementation, and measure usage by app version.
- Compare the version the client saw, and let `UPDATE ... WHERE version = n` catch the race.
- Limit per user in a shared store, answer `429` with `Retry-After`, and decide per endpoint whether to fail open or closed.
