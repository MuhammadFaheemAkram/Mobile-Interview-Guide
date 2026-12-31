---
title: API and Database Exercises
summary: "Five timed exercises on one small project: build a FastAPI feature, fix an N+1, write eight queries, review a dangerous endpoint and design a schema."
level: advanced
tags: [python, fastapi, sqlalchemy, postgres, exercises]
checked: 2026-12-23
---

## Overview

Many backend interviews replace the puzzle round with a small piece of real work. You get a starter project and 45 to 90 minutes, or a take-home task for the weekend. You build an endpoint, repair a slow one, write some queries, or review somebody else's code.

Interviewers like this format because it looks like the job. They see how you read a task, what you ask, what you test and what you leave out.

This page has five exercises. The first four use one small project: a studio that runs **workshops**, where **members** sign up and may land on a waiting list.

| Exercise | Time | What it trains |
| --- | --- | --- |
| 1. Build a sign-up feature | 45 min | API, rules, a race, tests |
| 2. Fix a slow list | 10 min | N+1 and loading |
| 3. Eight query tasks | 40 min | `select()` and SQL |
| 4. Review an endpoint | 15 min | Reading code, priorities |
| 5. Design a schema | 25 min | Tables and constraints |

Set a timer and write your own version before you open a solution. A solution you only read is forgotten by next week.

## How to work in a timed exercise

### Split the time

For a 60-minute live task, this split works well:

| Minutes | Do this |
| --- | --- |
| 0 to 8 | Read twice, ask questions, write the rules as a list |
| 8 to 15 | Table changes and the shape of the API |
| 15 to 40 | One thin path that works end to end, then the rules |
| 40 to 52 | Tests for the rules that matter |
| 52 to 60 | Clean up, say what is missing |

The order matters more than the exact minutes. A working thin path at minute 30 is safe. Five half-finished files at minute 55 are not.

### Turn sentences into rules

Take each sentence of the task and ask: **what must never happen?** "A workshop has 10 places" means "there must never be 11 booked people". That is a rule with a race in it, so it needs a lock or a constraint, and a test.

### What gets scored

- **Correctness:** the rules hold, also when two requests arrive together.
- **Clarity:** small functions, honest names, business rules outside the endpoint.
- **Errors:** right status codes and one error shape.
- **Tests:** few, but on the risky parts.
- **Communication:** assumptions said out loud or written in the README.

> [!TIP]
> **Coming from Swift, Kotlin or Dart:** treat it like a small feature with a view model. The endpoint is the view: thin, only translating. The service function is the view model: it holds the rules and is easy to test. The new part is that many users run your "view model" at the same moment.

## The starter project

Three tables. A sign-up is `booked`, `waiting` or `cancelled`:

```python
import os
from datetime import UTC, datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, create_engine
from sqlalchemy import func, select
from sqlalchemy.orm import (
    DeclarativeBase, Mapped, Session, mapped_column, relationship,
)


class Base(DeclarativeBase):
    type_annotation_map = {datetime: DateTime(timezone=True)}


class Member(Base):
    __tablename__ = "members"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str]
    email: Mapped[str] = mapped_column(unique=True)


class Workshop(Base):
    __tablename__ = "workshops"
    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str]
    topic: Mapped[str]
    starts_at: Mapped[datetime]
    capacity: Mapped[int] = mapped_column(CheckConstraint("capacity > 0"))
    signups: Mapped[list["Signup"]] = relationship(back_populates="workshop")
```

```python
class Signup(Base):
    __tablename__ = "signups"
    id: Mapped[int] = mapped_column(primary_key=True)
    workshop_id: Mapped[int] = mapped_column(ForeignKey("workshops.id"))
    member_id: Mapped[int] = mapped_column(ForeignKey("members.id"), index=True)
    status: Mapped[str]
    attended: Mapped[bool] = mapped_column(default=False)
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    workshop: Mapped[Workshop] = relationship(back_populates="signups")
    member: Mapped[Member] = relationship()

    __table_args__ = (
        CheckConstraint("status IN ('booked', 'waiting', 'cancelled')"),
        # One active sign-up per person. Cancelled rows don't count.
        Index("uq_active_signup", "workshop_id", "member_id", unique=True,
              postgresql_where="status <> 'cancelled'"),
    )
```

The last index is a **partial unique index**: it only looks at rows where the condition is true. So a member can cancel and sign up again, but can't hold two active places.

Now some data. Today is 20 December 2026 in this story:

```python
NOW = datetime(2026, 12, 20, tzinfo=UTC)
WORKSHOPS = [("Clay basics", "clay", "2026-11-10", 3),
             ("Glazing", "clay", "2026-11-24", 2),
             ("Make a stool", "wood", "2026-12-08", 2),
             ("Carve a spoon", "wood", "2027-01-12", 4),
             ("Wheel evening", "clay", "2027-01-19", 2)]
# workshop, member, status, attended, signed up on
SIGNUPS = """1 1 booked yes 2026-10-05|1 2 booked yes 2026-10-09
1 3 booked no 2026-10-20|2 1 booked yes 2026-11-02|2 3 booked yes 2026-11-03
2 2 waiting no 2026-11-04|3 2 booked yes 2026-11-15|3 4 booked no 2026-11-16
3 1 cancelled no 2026-11-18|4 1 booked no 2026-12-01
5 1 booked no 2026-12-02|5 2 booked no 2026-12-03
5 4 waiting no 2026-12-04|5 3 waiting no 2026-12-05"""


def day(text: str) -> datetime:
    return datetime.fromisoformat(text).replace(tzinfo=UTC)


def seed(session: Session) -> None:
    for name in ["Ada", "Ben", "Cy", "Dua", "Eli"]:
        session.add(Member(name=name, email=f"{name.lower()}@example.com"))
    for title, topic, start, places in WORKSHOPS:
        session.add(Workshop(title=title, topic=topic, starts_at=day(start),
                             capacity=places))
    session.flush()
    for row in SIGNUPS.replace("\n", "|").split("|"):
        w, m, status, attended, created = row.split()
        session.add(Signup(workshop_id=int(w), member_id=int(m), status=status,
                           attended=attended == "yes", created_at=day(created)))
    session.commit()
```

```python
engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)
session = Session(engine)
seed(session)
print(session.scalar(select(func.count()).select_from(Signup)))  # -> 14
session.commit()
```

## Exercise 1: Build a sign-up feature

**Time: 45 minutes.** Add two endpoints:

1. `POST /workshops/{id}/signups` signs up the current member. Return 201 with the status: `booked` if a place is free, else `waiting`.
2. `DELETE /workshops/{id}/signups/me` cancels it with 204. The first person on the waiting list gets the free place.

Rules:

- 404 if the workshop doesn't exist, or if there is nothing to cancel.
- 409 if the member already has an active sign-up, or the workshop has started.
- The number of booked people never goes above the capacity, even with many requests at once.

Authentication is already done: a dependency gives you the member id. Here it reads a header, as a stand-in for a real token check.

### Problem 1: Write the rules

Write `sign_up` and `cancel` as plain functions that take a session. No FastAPI inside. Think first: where is the race?

#### Solution

The race is "count, then insert". Two requests count 9 of 10, and both insert. Lock the **workshop row** first, so sign-ups for one workshop go one after the other. Other workshops are not affected.

```mermaid
sequenceDiagram
  participant A as Request A
  participant P as Postgres
  participant B as Request B
  A->>P: lock the workshop
  B->>P: lock the workshop
  Note over B,P: B waits
  A->>P: count is 9, insert booked
  A->>P: commit, lock released
  P-->>B: lock granted
  B->>P: count is 10, insert waiting
```

```python
class NotFound(Exception): ...
class Conflict(Exception): ...


def lock_workshop(session: Session, workshop_id: int) -> Workshop:
    workshop = session.get(Workshop, workshop_id, with_for_update=True,
                           populate_existing=True)  # read fresh values
    if workshop is None:
        raise NotFound("workshop not found")
    return workshop


def active_signup(session: Session, workshop_id: int, member_id: int):
    return session.scalar(select(Signup).where(
        Signup.workshop_id == workshop_id, Signup.member_id == member_id,
        Signup.status != "cancelled"))


def free_places(session: Session, workshop: Workshop) -> int:
    booked = session.scalar(select(func.count()).select_from(Signup).where(
        Signup.workshop_id == workshop.id, Signup.status == "booked"))
    return workshop.capacity - booked
```

With these helpers, the rules read almost like the task text:

```python
def sign_up(session: Session, workshop_id: int, member_id: int, now: datetime):
    workshop = lock_workshop(session, workshop_id)
    if workshop.starts_at <= now:
        raise Conflict("workshop has started")
    if active_signup(session, workshop_id, member_id):
        raise Conflict("already signed up")
    status = "booked" if free_places(session, workshop) > 0 else "waiting"
    signup = Signup(workshop_id=workshop_id, member_id=member_id, status=status)
    session.add(signup)
    session.flush()
    return signup


def cancel(session: Session, workshop_id: int, member_id: int) -> None:
    workshop = lock_workshop(session, workshop_id)
    signup = active_signup(session, workshop_id, member_id)
    if signup is None:
        raise NotFound("no active sign-up")
    signup.status = "cancelled"
    session.flush()
    fill_free_places(session, workshop)


def fill_free_places(session: Session, workshop: Workshop) -> None:
    free = max(free_places(session, workshop), 0)
    waiting = select(Signup).where(
        Signup.workshop_id == workshop.id, Signup.status == "waiting"
    ).order_by(Signup.id).limit(free)
    for signup in session.scalars(waiting):
        signup.status = "booked"
```

Points worth saying out loud:

- The lock also makes the "already signed up" check safe. The unique index is the safety net if someone later writes code without the lock.
- `fill_free_places` fills **all** free places, not exactly one. When an organiser raises the capacity, the same function does the work.
- The queue is ordered by `id`, not `created_at`. In Postgres, `now()` is the time when the transaction **started**. A request that waited for the lock could have an older time but a later turn.

### Problem 2: Add the endpoints

Map the rules to HTTP. Where does the commit go?

#### Solution

The endpoint translates and commits. Errors become responses in one place each:

```python
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, Header, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict

app = FastAPI()


def get_session():
    with Session(engine) as session:
        yield session


def get_member_id(x_member_id: Annotated[int, Header()]) -> int:
    return x_member_id


def get_now() -> datetime:
    return datetime.now(UTC)


Db = Annotated[Session, Depends(get_session)]
MemberId = Annotated[int, Depends(get_member_id)]
Now = Annotated[datetime, Depends(get_now)]
```

The two endpoints are short, because the rules live elsewhere:

```python
class SignupOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    workshop_id: int
    status: Literal["booked", "waiting", "cancelled"]


@app.exception_handler(NotFound)
def not_found(request: Request, exc: NotFound):
    return JSONResponse({"detail": str(exc)}, status_code=404)


@app.exception_handler(Conflict)
def conflict(request: Request, exc: Conflict):
    return JSONResponse({"detail": str(exc)}, status_code=409)


@app.post("/workshops/{workshop_id}/signups", status_code=201)
def create_signup(workshop_id: int, db: Db, member: MemberId, now: Now) -> SignupOut:
    signup = sign_up(db, workshop_id, member, now)
    db.commit()
    return SignupOut.model_validate(signup)


@app.delete("/workshops/{workshop_id}/signups/me", status_code=204)
def delete_signup(workshop_id: int, db: Db, member: MemberId) -> None:
    cancel(db, workshop_id, member)
    db.commit()
```

The commit is explicit and happens **before** the response. Code after `yield` in a normal dependency runs after the response is sent. If the commit were there and failed, the client would already have seen "201 booked".

If a rule raises, nobody commits. Closing the session rolls back and releases the lock.

`get_now` looks like too much, but it lets a test choose the date.

### Problem 3: Test what can go wrong

You have eight minutes. Which tests do you write?

#### Solution

The normal path, the conflict, the waiting list, and the race. Workshop 4 has four places and one is taken:

```python
from concurrent.futures import ThreadPoolExecutor

from fastapi.testclient import TestClient

app.dependency_overrides[get_now] = lambda: NOW
client = TestClient(app)


def call(method: str, workshop: int, member: int):
    path = f"/workshops/{workshop}/signups" + ("/me" if method == "DELETE" else "")
    return client.request(method, path, headers={"X-Member-Id": str(member)})


print(call("POST", 4, 5).json()["status"])
print(call("POST", 4, 5).status_code, call("POST", 4, 5).json())
print(call("POST", 1, 5).json(), call("POST", 99, 5).status_code)

print(call("DELETE", 5, 1).status_code)
first = session.scalar(select(Member.name).join(Signup).where(
    Signup.workshop_id == 5, Signup.status == "booked", Member.id != 2))
print("promoted:", first)
```

```text
booked
409 {'detail': 'already signed up'}
{'detail': 'workshop has started'} 404
204
promoted: Dua
```

Now the race. Twenty new members want the two free places of workshop 4 at the same time:

```python
session.add_all(Member(id=i, name=f"M{i}", email=f"m{i}@example.com")
                for i in range(100, 120))
session.commit()

with ThreadPoolExecutor(10) as pool:
    results = list(pool.map(lambda i: call("POST", 4, i), range(100, 120)))
statuses = [r.json()["status"] for r in results]
print(statuses.count("booked"), statuses.count("waiting"))  # -> 2 18
session.commit()
```

A test like this proves the lock only if it fails without it. With `with_for_update=True` removed, four runs of this example booked 4, 3, 6 and 3 people for two places.

## Exercise 2: Fix a slow list

**Time: 10 minutes.** The home page shows each workshop with the names of the booked members. It was fast in development. In production it takes two seconds. First we go back to the original data and count queries:

```python
from sqlalchemy import event

session.close()
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)
seed(session)
sent: list[str] = []
event.listen(engine, "before_cursor_execute",
             lambda conn, cur, sql, params, ctx, many: sent.append(sql))


def card(w: Workshop) -> str:
    names = sorted(s.member.name for s in w.signups if s.status == "booked")
    return f"{w.title}: {', '.join(names)}"


def home_page(session: Session) -> list[str]:
    workshops = session.scalars(select(Workshop).order_by(Workshop.starts_at))
    return [card(w) for w in workshops]


print(home_page(session)[0], len(sent))  # -> Clay basics: Ada, Ben, Cy 10
```

### Problem 4: Fewer queries

Explain the number 10. Then fix it without changing `card`.

#### Solution

One query for the workshops, one for the sign-ups of each of the 5 workshops, and one for each of the 4 members who appear. The session remembers a member it has already loaded, so nobody is fetched twice. With 200 workshops this becomes hundreds of round trips.

Tell the query what the page needs:

```python
from sqlalchemy.orm import joinedload, selectinload


def home_page(session: Session) -> list[str]:
    booked = selectinload(Workshop.signups.and_(Signup.status == "booked"))
    stmt = (
        select(Workshop)
        .options(booked.joinedload(Signup.member))
        .order_by(Workshop.starts_at)
        .limit(50)
    )
    return [card(w) for w in session.scalars(stmt)]


session.expunge_all()
sent.clear()
print(home_page(session)[0], len(sent))  # -> Clay basics: Ada, Ben, Cy 2
```

Two queries for any number of workshops. `selectinload` fits a collection. `joinedload` fits the single member of each sign-up.

The `and_()` part loads only booked rows. Be careful: `w.signups` is now a **filtered** list, so use it for reading, not for code that changes the collection.

If the page only needs the **number** of booked people, don't load people at all. Query 1 below is the right answer then.

Finally, add a test that counts queries, so the problem can't come back.

## Exercise 3: Eight query tasks

**Time: 5 minutes each.** Use the starter data. Write the SQLAlchemy version first, then say the SQL out loud. The SQL in the solutions is shortened for reading.

### Query 1: Free places

List every **future** workshop with its number of free places. Include workshops with no sign-ups.

#### Solution

```python
free = (Workshop.capacity - func.count(Signup.id)).label("free")
stmt = (
    select(Workshop.title, free)
    .outerjoin(Signup, (Signup.workshop_id == Workshop.id)
               & (Signup.status == "booked"))
    .where(Workshop.starts_at > NOW)
    .group_by(Workshop.id)
    .order_by(Workshop.starts_at)
)
print([tuple(r) for r in session.execute(stmt)])
# -> [('Carve a spoon', 3), ('Wheel evening', 0)]
```

```sql
SELECT w.title, w.capacity - count(s.id) AS free
FROM workshops w
LEFT JOIN signups s ON s.workshop_id = w.id AND s.status = 'booked'
WHERE w.starts_at > :now
GROUP BY w.id
ORDER BY w.starts_at;
```

The status condition is in the `ON` part. In `WHERE` it would remove workshops without sign-ups, because their status is NULL.

### Query 2: Never attended

Which members have never attended a workshop?

#### Solution

```python
came = select(Signup.id).where(Signup.member_id == Member.id, Signup.attended)
stmt = select(Member.name).where(~came.exists()).order_by(Member.name)
print(session.scalars(stmt).all())  # -> ['Dua', 'Eli']
```

```sql
SELECT m.name FROM members m
WHERE NOT EXISTS (
  SELECT s.id FROM signups s WHERE s.member_id = m.id AND s.attended)
ORDER BY m.name;
```

`NOT IN` with a subquery looks similar, but it returns nothing if the subquery contains one NULL. `NOT EXISTS` has no such surprise.

### Query 3: Attendance rate

For each topic, what share of booked people came to **past** workshops? Return a percentage.

#### Solution

```python
came = func.count().filter(Signup.attended)
stmt = (
    select(Workshop.topic, func.round(100.0 * came / func.count()).label("rate"))
    .join(Workshop.signups)
    .where(Workshop.starts_at < NOW, Signup.status == "booked")
    .group_by(Workshop.topic)
    .order_by(Workshop.topic)
)
print([(topic, int(rate)) for topic, rate in session.execute(stmt)])
# -> [('clay', 80), ('wood', 50)]
```

```sql
SELECT w.topic,
       round(100.0 * count(*) FILTER (WHERE s.attended) / count(*)) AS rate
FROM workshops w JOIN signups s ON s.workshop_id = w.id
WHERE w.starts_at < :now AND s.status = 'booked'
GROUP BY w.topic ORDER BY w.topic;
```

`FILTER` counts only some rows of the group. The `100.0` matters: in SQL, an integer divided by an integer drops the decimals.

### Query 4: Next in line

For each workshop with a waiting list, show who is next.

#### Solution

```python
stmt = (
    select(Workshop.title, Member.name)
    .join(Workshop.signups)
    .join(Signup.member)
    .where(Signup.status == "waiting")
    .distinct(Signup.workshop_id)
    .order_by(Signup.workshop_id, Signup.id)
)
print([tuple(r) for r in session.execute(stmt)])
# -> [('Glazing', 'Ben'), ('Wheel evening', 'Dua')]
```

```sql
SELECT DISTINCT ON (s.workshop_id) w.title, m.name
FROM workshops w
JOIN signups s ON s.workshop_id = w.id
JOIN members m ON m.id = s.member_id
WHERE s.status = 'waiting'
ORDER BY s.workshop_id, s.id;
```

`DISTINCT ON` is a Postgres feature: keep the first row of each group, in the given order. The `ORDER BY` must start with the same column. For "the first three" you need `row_number()`.

### Query 5: The most popular workshop of each topic

Count sign-ups that were not cancelled. If two workshops are equal, show both.

#### Solution

```python
total = func.count(Signup.id)
place = func.rank().over(partition_by=Workshop.topic, order_by=total.desc())
ranked = (
    select(Workshop.topic, Workshop.title, total.label("total"),
           place.label("place"))
    .join(Workshop.signups)
    .where(Signup.status != "cancelled")
    .group_by(Workshop.id)
    .subquery()
)
stmt = (select(ranked.c.topic, ranked.c.title, ranked.c.total)
        .where(ranked.c.place == 1).order_by(ranked.c.topic))
print([tuple(r) for r in session.execute(stmt)])
# -> [('clay', 'Wheel evening', 4), ('wood', 'Make a stool', 2)]
```

```sql
SELECT topic, title, total FROM (
  SELECT w.topic, w.title, count(s.id) AS total,
         rank() OVER (PARTITION BY w.topic ORDER BY count(s.id) DESC) AS place
  FROM workshops w JOIN signups s ON s.workshop_id = w.id
  WHERE s.status <> 'cancelled'
  GROUP BY w.id
) ranked
WHERE place = 1 ORDER BY topic;
```

Window functions run **after** grouping, so `rank()` can use the count. `rank()` keeps ties. `row_number()` would pick one of them by chance.

### Query 6: The complete set

Which members attended **every** past clay workshop?

#### Solution

Compare two counts: what the member attended, and how many there were.

```python
past_clay = (Workshop.topic == "clay", Workshop.starts_at < NOW)
needed = select(func.count(Workshop.id)).where(*past_clay).scalar_subquery()
stmt = (
    select(Member.name)
    .join(Signup, Signup.member_id == Member.id)
    .join(Signup.workshop)
    .where(Signup.attended, *past_clay)
    .group_by(Member.id)
    .having(func.count(Workshop.id.distinct()) == needed)
)
print(session.scalars(stmt).all())  # -> ['Ada']
```

```sql
SELECT m.name FROM members m
JOIN signups s ON s.member_id = m.id
JOIN workshops w ON w.id = s.workshop_id
WHERE s.attended AND w.topic = 'clay' AND w.starts_at < :now
GROUP BY m.id
HAVING count(DISTINCT w.id) = (
  SELECT count(id) FROM workshops WHERE topic = 'clay' AND starts_at < :now);
```

`DISTINCT` protects the count if a member ever has two rows for one workshop. Ask what should happen with zero past clay workshops: this version returns nobody.

### Query 7: Month over month

Show the number of new sign-ups per month and the change from the month before.

#### Solution

```python
month = func.date_trunc("month", Signup.created_at, "UTC").label("month")
monthly = select(month, func.count().label("n")).group_by(month).cte("monthly")
change = monthly.c.n - func.lag(monthly.c.n).over(order_by=monthly.c.month)
stmt = select(monthly.c.month, monthly.c.n, change).order_by(monthly.c.month)
print([(m.strftime("%b"), n, c) for m, n, c in session.execute(stmt)])
# -> [('Oct', 3, None), ('Nov', 6, 3), ('Dec', 5, -1)]
```

```sql
WITH monthly AS (
  SELECT date_trunc('month', created_at, 'UTC') AS month, count(*) AS n
  FROM signups GROUP BY 1)
SELECT month, n, n - lag(n) OVER (ORDER BY month)
FROM monthly ORDER BY month;
```

`lag()` reads the previous row. The first month has none, so the change is NULL. A month with no sign-ups would be **missing**, not zero. Real reports join to a list of months.

Without the time zone argument, the month depends on the setting of the connection.

### Query 8: Cancel in one statement

The teacher of workshop 5 is ill. Cancel all active sign-ups and get the email addresses to notify, without loading objects in a loop.

#### Solution

```python
from sqlalchemy import update

stmt = (
    update(Signup)
    .where(Signup.workshop_id == 5, Signup.status != "cancelled",
           Signup.member_id == Member.id)
    .values(status="cancelled")
    .returning(Member.email)
)
print(sorted(session.scalars(stmt)))
session.rollback()
```

```text
['ada@example.com', 'ben@example.com', 'cy@example.com', 'dua@example.com']
```

```sql
UPDATE signups SET status = 'cancelled'
FROM members
WHERE signups.workshop_id = 5 AND signups.status <> 'cancelled'
  AND signups.member_id = members.id
RETURNING members.email;
```

`RETURNING` gives exactly the rows this statement changed. If you run it twice, the second run returns nothing, so nobody gets two emails. Send the emails **after** the commit, from a background job.

## Exercise 4: Review this endpoint

**Time: 15 minutes.** A colleague asks for a review. Write down every problem, most serious first.

```python
@app.post("/refunds")
async def refund(body: dict, db: Db):
    payment = db.get(Payment, body["payment_id"])
    if payment.status == "refunded":
        return {"error": "already refunded"}
    amount = float(payment.amount) * 0.9  # we keep a 10% fee
    try:
        requests.post(
            PROVIDER_URL, json={"charge": payment.charge_id, "amount": amount}
        )
        payment.status = "refunded"
        db.commit()
    except Exception:
        pass
    return {"ok": True}
```

### Problem 5: List the problems and fix the design

#### Solution

| Problem | What happens |
| --- | --- |
| No member check | Anyone can refund any payment by guessing an id |
| Check, then act | Two clicks both see "paid" and refund twice |
| Pay first, save later | If the commit fails, money is gone with no record |
| Response not checked | A 402 or 500 from the provider still counts as refunded |
| `except: pass` | Every failure answers `{"ok": true}` |
| No timeout | A slow provider blocks the request, and `requests` waits forever by default |
| Blocking call in `async def` | The whole event loop stops for all users |
| `float` for money | Rounding errors, use `Decimal` and a rounding rule |
| `body: dict` | A missing key gives 500, not 422 |
| Payment not found | `None.status` gives 500, not 404 |

The first five lose money. Start your review with them. The rest matters, but a comment list that begins with `body: dict` shows wrong priorities.

A better design has three steps: **claim** the refund in the database and commit, **call** the provider with an idempotency key, then **record** the result.

```python
from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy import Numeric


class Payment(Base):
    __tablename__ = "payments"
    id: Mapped[int] = mapped_column(primary_key=True)
    member_id: Mapped[int] = mapped_column(ForeignKey("members.id"))
    charge_id: Mapped[str]
    amount: Mapped[Decimal] = mapped_column(Numeric(10, 2))
    status: Mapped[str] = mapped_column(default="paid")


def refund(session: Session, provider, payment_id: int, member_id: int) -> str:
    claim = (
        update(Payment)
        .where(Payment.id == payment_id, Payment.member_id == member_id,
               Payment.status == "paid")
        .values(status="refund_pending")
        .returning(Payment.charge_id, Payment.amount)
    )
    row = session.execute(claim).one_or_none()
    session.commit()
    if row is None:
        raise Conflict("nothing to refund")
    amount = (row.amount * Decimal("0.90")).quantize(Decimal("0.01"), ROUND_HALF_UP)
    provider(charge=row.charge_id, amount=amount, key=f"refund-{payment_id}")
    session.execute(update(Payment).where(Payment.id == payment_id)
                    .values(status="refunded"))
    session.commit()
    return str(amount)
```

A fake provider that only records its calls is enough to test it:

```python
calls = []
session.close()
Payment.__table__.create(engine)
session.add(Payment(member_id=1, charge_id="ch_1", amount=Decimal("24.95")))
session.commit()

for who in (2, 1, 1):  # a stranger, the owner, the owner again
    try:
        print(who, refund(session, lambda **kw: calls.append(kw["key"]), 1, who))
    except Conflict as error:
        print(who, error)
print(calls)
```

```text
2 nothing to refund
1 22.46
1 nothing to refund
['refund-1']
```

The `UPDATE` checks and claims in one statement, so only one request can win. No transaction is open during the slow call.

If the provider times out, the row stays `refund_pending`, and nobody knows if the money moved. A background job retries with the **same key**, so the provider can't pay twice. Say this part, because it is what the interviewer waits for.

## Exercise 5: Design a schema

**Time: 25 minutes.** A company wants expense claims:

- An employee creates a claim with one or more items. An item has a date, a category, an amount and a currency.
- A claim is a draft until it is submitted. Then one or two people approve it, in order.
- Nobody approves their own claim.
- Finance must see who decided what and when, also years later.

### Problem 6: Tables, constraints and two hard questions

Write the models. Then answer: which rules can the database protect, and which can't it?

#### Solution

Name the decisions before you write code:

- **Money** is `Numeric`, with a currency next to it. Never add different currencies.
- **Total** is calculated from the items, not stored. Store it only if a slow query proves the need.
- **Approvals** are their own table: one row for each step. `approver_1` and `approver_2` columns break when the company wants three.
- **Employees** are deactivated, never deleted, so old decisions keep their names.

```python
import os
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Numeric
from sqlalchemy import UniqueConstraint, create_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column


class Base(DeclarativeBase):
    type_annotation_map = {datetime: DateTime(timezone=True)}


class Employee(Base):
    __tablename__ = "employees"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str]
    active: Mapped[bool] = mapped_column(server_default="true")
```

```python
class Claim(Base):
    __tablename__ = "claims"
    id: Mapped[int] = mapped_column(primary_key=True)
    employee_id: Mapped[int] = mapped_column(ForeignKey("employees.id"), index=True)
    status: Mapped[str] = mapped_column(server_default="draft")
    submitted_at: Mapped[datetime | None]
    __table_args__ = (
        CheckConstraint("status IN ('draft','submitted','approved','rejected')"),
        CheckConstraint("status = 'draft' OR submitted_at IS NOT NULL"),
        UniqueConstraint("id", "employee_id"),  # used by Approval below
    )


class ClaimItem(Base):
    __tablename__ = "claim_items"
    id: Mapped[int] = mapped_column(primary_key=True)
    claim_id: Mapped[int] = mapped_column(
        ForeignKey("claims.id", ondelete="CASCADE"), index=True)
    spent_on: Mapped[date]
    category: Mapped[str]
    amount: Mapped[Decimal] = mapped_column(
        Numeric(12, 2), CheckConstraint("amount > 0"))
    currency: Mapped[str] = mapped_column(CheckConstraint("currency ~ '^[A-Z]{3}$'"))
```

"Nobody approves their own claim" compares two tables, and a `CHECK` only sees one row. The trick is to copy `employee_id` into the approval. A **composite foreign key** (a key of two columns) guarantees that the copy is correct:

```python
from sqlalchemy import ForeignKeyConstraint
from sqlalchemy.exc import IntegrityError


class Approval(Base):
    __tablename__ = "approvals"
    claim_id: Mapped[int] = mapped_column(primary_key=True)
    step: Mapped[int] = mapped_column(primary_key=True)
    employee_id: Mapped[int]
    approver_id: Mapped[int] = mapped_column(ForeignKey("employees.id"), index=True)
    decision: Mapped[str | None]
    decided_at: Mapped[datetime | None]
    __table_args__ = (
        ForeignKeyConstraint(["claim_id", "employee_id"],
                             ["claims.id", "claims.employee_id"]),
        CheckConstraint("approver_id <> employee_id", name="ck_not_own_claim"),
        CheckConstraint("decision IN ('approved', 'rejected')"),
        CheckConstraint("(decision IS NULL) = (decided_at IS NULL)"),
    )
```

Try to break the rule:

```python
engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.create_all(engine)
session = Session(engine)
session.add(Employee(id=1, name="Ada"))
session.flush()
session.add(Claim(id=1, employee_id=1))
session.flush()
session.add(Approval(claim_id=1, step=1, employee_id=1, approver_id=1))
try:
    session.flush()
except IntegrityError as error:
    print(error.orig.diag.constraint_name)  # -> ck_not_own_claim
session.rollback()
```

What the database **can't** easily protect: "at least one item when submitted", and "step 2 only after step 1". These live in one service function that locks the claim row, as in Exercise 1.

For finance, a decision row must never change. If a claim can be rejected, edited and sent again, this key is too small. Add a round number to it, or keep an append-only `claim_events` table. Ask which one they need.

## Pitfalls and interview traps

> [!TRAP]
> **Coding before asking.** "Can a member sign up again after cancelling?" changes the unique constraint. Two good questions at the start save a rewrite at minute 40.

> [!TRAP]
> **Checking a rule only in Python.** `if count < capacity` is correct for one user and wrong for two. For each rule ask: which lock or constraint holds it?

> [!TRAP]
> **Trusting an id from the body.** If `member_id` comes in the JSON, anyone can sign up or cancel for somebody else. The identity comes from the authentication dependency.

> [!TRAP]
> **Too much architecture.** Repositories, an event bus and six folders for two endpoints cost you the tests. Use a service function and an endpoint. Say how you would split it when it grows.

> [!TRAP]
> **Silence.** In a live round, a long quiet minute looks like being stuck. Say one line: "I'm checking whether the lock covers the cancel path too."

## Interview questions

### Q1. What do you do in the first ten minutes of a practical task?

I read it twice and write the rules as a short list. For each one I ask what must never happen, because that shows me where I need a constraint or a lock.

Then I ask two or three questions that change the design, such as "can the capacity change later?". If nobody can answer, I choose the simple option and write it down as an assumption.

Then I say my plan: the tables, the endpoints, and which part I will finish first. This takes two minutes, and it lets the interviewer correct me early. After that I build one thin path that works, and add the rules one by one.

### Q2. Which tests do you write when you only have time for a few?

I choose by risk, not by layer. For a sign-up endpoint I write four: the normal path, the most likely conflict, one permission case, and the race if the task has a limit.

I run them through the API with a real Postgres, because the rules depend on constraints and locks. SQLite would accept code that fails in production, and it has no row locks.

I skip tests that only repeat the framework, for example that a missing field gives 422. In the README I list what I would test next, so the gap is a decision and not an accident.

### Q3. What is wrong with this query?

```python
stmt = (
    select(Workshop.title, func.count(Signup.id))
    .outerjoin(Workshop.signups)
    .where(Signup.status == "booked")
    .group_by(Workshop.id)
)
```

It should list all workshops with their number of booked people, but workshops with none are missing.

The outer join keeps such a workshop with NULL in the sign-up columns. Then `WHERE status = 'booked'` compares NULL, the result is unknown, and the row is removed. So the outer join behaves like an inner join.

The fix is to move the condition into the join, or to keep the join and count with `func.count(Signup.id).filter(Signup.status == "booked")`. I like the second form when I need several counts from the same join, such as booked and waiting.

### Q4. How else could you protect the capacity, and why did you choose a row lock?

I see three options.

A **row lock** on the workshop is easy to read and to explain. It makes sign-ups for one workshop go one by one, which is fine for a studio.

A **counter column** with a conditional update, `SET booked = booked + 1 WHERE booked < capacity`, is faster, because the check and the change are one statement. But the counter can drift from the real rows, so every path must update it.

**Serializable** isolation lets Postgres detect the conflict. Then the code must retry failed transactions, and every transaction that takes part must use that level.

I start with the lock. If one workshop became very popular, I would move to the counter.

### Q5. Why is the commit in the endpoint and not in the service function?

So the caller decides what belongs together. `sign_up` can be used alone, or inside a bigger operation, for example "create a member and sign up", and both parts succeed or fail as one. If the function commits by itself, the first half stays when the second fails.

The endpoint is the place that knows the whole request is done. I also want the commit before the response is sent, so a failed commit becomes an error and not a false success.

Some teams put the commit in a unit of work object or a function-scoped dependency. That is fine too. The important part is one clear rule for the whole codebase.

### Q6. You find ten problems in a colleague's pull request. How do you write the review?

I start with the ones that can lose money, data or privacy, and I mark them as blocking. For each one I describe a concrete case: "two quick clicks both pass this check, and we refund twice". A scenario is easier to accept than "this is not thread-safe".

Smaller points I mark as optional, and if there are many, I keep only the useful ones. Style belongs to the linter.

If the design itself is wrong, I don't write ten comments. I offer a call, we agree on the new shape, and I write a short summary in the pull request. I also say what is good, when it is true.

> [!SENIOR]
> Look for the reason behind the review. If payment code can reach a pull request with no timeout and no idempotency key, a shared client with safe defaults will help more than another comment.

### Q7. How would your sign-up design change if 5,000 people press the button in the same second?

The rule stays, the path changes. With a row lock, all requests for one workshop wait in a line, and each waiting request holds a database connection. At 5 ms per sign-up, 5,000 requests need 25 seconds, and the pool is empty much earlier. So the whole API suffers, not only this page.

First I make the hold short: the conditional counter update, and nothing slow inside the transaction. Then I set a lock timeout and limit the number of requests at the front, so the rest of the API stays healthy.

If that isn't enough, I accept the request into a queue, answer 202 with a place in line, and let one worker per workshop decide. The user sees "we will tell you in a moment".

I would measure first. With 12 places, most requests only need a fast "full, you are on the waiting list".

### Q8. A take-home task looks like 20 hours of work, but they say "about four". What do you do?

I don't work 20 hours in secret, because then we discuss a wrong picture of my speed. I ask if the scope is right, and tell them which part I would do in four hours.

If there is no answer, I choose depth over width. One feature that is complete, with constraints, tests, a migration and a README, says more than five half-finished endpoints.

In the README I write how to run it with one command, my assumptions, what I left out and why, and what I would do next. The follow-up call is often about that last part, so I prepare for it: how it scales, what breaks first, and which decision I'm least sure about.

> [!SENIOR]
> Commit in small steps with clear messages. Reviewers read the history, and it shows how you think better than the final code does.

## Recap

- Read twice, write the rules as a list, and ask what must never happen.
- Build one thin path end to end, then add rules, then test the risky ones.
- "Count, then insert" is a race. Use a row lock, a conditional update or a constraint.
- A concurrency test is worth trusting only after you saw it fail without the lock.
- Commit before the response. Keep slow calls to other services outside the transaction.
- Load what a page needs with `selectinload` and `joinedload`, and count queries in a test.
- Conditions on the optional side of an outer join belong in `ON`, not in `WHERE`.
- In a review, put money, data and privacy first, each with a concrete scenario.
- Put rules into the schema where you can, and name the ones that must stay in the service.
