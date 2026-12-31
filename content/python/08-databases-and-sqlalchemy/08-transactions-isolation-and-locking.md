---
title: Transactions, Isolation and Locking
summary: "What Postgres guarantees when two requests change the same data, and how to prevent lost updates, deadlocks and double bookings from SQLAlchemy."
level: senior
tags: [postgres, sqlalchemy, transactions, locking, concurrency]
checked: 2026-12-23
---

## Overview

"How do you stop a gift card from being spent twice?" The candidate puts everything into one transaction and looks satisfied:

```python
async with session.begin():
    card = await session.get_one(GiftCard, card_id)
    if card.cents < total:
        raise HTTPException(409, "Not enough on the card")
    card.cents -= total
```

"The card holds 50," says the interviewer. "Two phones each pay an order of 40 with it, in the same second." Both requests read 50. Both pass the check, and both write 10. The shop has sold goods for 80, and the card still shows 10. The transaction did its job, but it never promised that the second request would wait before reading.

A **transaction** is a group of database changes that succeed or fail together. If you move money from one wallet to another, both updates happen or neither does.

That part is easy. The hard part is that many transactions run at the same time. The database has tools for this: isolation levels, row locks and constraints. The default does not protect you from everything, so you must choose.

This topic separates people who used an ORM from people who ran one in production. Another common form of the question: "two users buy the last ticket at the same moment, what happens?"

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** an actor or a mutex protects data inside **one** process. A backend runs many processes on many machines, so a lock in Python memory protects nothing here. The shared state is in Postgres, and the lock must be there too.

## How it works under the hood

### ACID in plain words

| Letter | Meaning | Who provides it |
| --- | --- | --- |
| Atomicity | All changes or none | Commit and rollback |
| Consistency | Your rules stay true | Constraints, plus your code |
| Isolation | Parallel work does not mix | Isolation level and locks |
| Durability | A commit survives a crash | The write-ahead log on disk |

The **write-ahead log** (WAL) is a file where Postgres writes each change before it touches the tables. After a crash, Postgres replays it.

### MVCC: many versions of one row

MVCC means **multi-version concurrency control**. An `UPDATE` in Postgres does not overwrite the row. It writes a new version and marks the old one as ended. A `DELETE` only marks.

Each query works with a **snapshot**: a list of which transactions count as finished. It sees only row versions that belong to its snapshot. The result is the famous rule:

- Readers do not block writers, and writers do not block readers.
- Two writers of the **same row** do block each other: the second waits until the first commits or rolls back.

The old versions stay in the table until `VACUUM` removes them. The next topic explains this cost.

### The isolation levels

The level decides **when the snapshot is taken** and what happens on a conflict.

| Level | Snapshot | Row changed by someone else |
| --- | --- | --- |
| Read committed (default) | New one per statement | Waits, then uses the new row |
| Repeatable read | One, at the first query | Waits, then error `40001` |
| Serializable | One, at the first query | Waits, then error `40001` |

**Serializable** adds one more promise: the result is as if the transactions ran one after another. Postgres does this by watching what each one read and wrote. If the pattern is dangerous, it cancels one of them.

Postgres has no real "read uncommitted". If you ask for it, you get read committed, so you never see uncommitted data.

### The lost update

This is the bug to know by heart:

```mermaid
sequenceDiagram
  participant A as Request A
  participant DB as Postgres
  participant B as Request B
  A->>DB: read balance, 100
  B->>DB: read balance, 100
  A->>DB: write 70, commit
  B->>DB: write 80, commit
  Note over DB: 50 is correct, 80 is stored
```

Both read 100. A subtracts 30, B subtracts 20. Each writes its own calculated value, and the change of A is lost. Read committed allows this, because no rule of that level was broken.

### Four ways to prevent it

| Tool | How | Good when |
| --- | --- | --- |
| Atomic update | `SET balance = balance - 30` | The change fits in one statement |
| Pessimistic lock | `SELECT ... FOR UPDATE` | You must read, think, then write |
| Optimistic lock | A version column | Conflicts are rare, or a user edits |
| Higher isolation | Serializable and retry | The rule covers several rows |

**Pessimistic** means "a conflict will happen, so lock first". **Optimistic** means "it probably won't, so check at the end".

And always ask first whether a **constraint** can do the job. `UNIQUE` and `CHECK` are correct under any concurrency and any code path.

## Code examples

The examples use synchronous sessions so that two of them can take turns in one script. With `AsyncSession` the calls are the same, plus `await`.

### Setup, and a transfer that is atomic

```python
import os

from sqlalchemy import CheckConstraint, create_engine, func, select, update
from sqlalchemy.exc import DBAPIError, IntegrityError, OperationalError
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker

engine = create_engine(
    os.environ["DATABASE_URL_SYNC"],
    connect_args={"options": "-c lock_timeout=1s"},  # never wait for ever
)
DB = sessionmaker(engine)


class Base(DeclarativeBase):
    pass


class Wallet(Base):
    __tablename__ = "wallets"
    __table_args__ = (CheckConstraint("cents >= 0", name="cents_not_negative"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    cents: Mapped[int]


def fresh_table(model) -> None:
    model.__table__.drop(engine, checkfirst=True)
    model.__table__.create(engine)


fresh_table(Wallet)
with DB.begin() as s:
    s.add_all([Wallet(id=1, cents=100), Wallet(id=2, cents=0)])
```

`DB.begin()` opens a session and a transaction. It commits at the end of the block, or rolls back if an exception leaves it:

```python
def balances():
    with DB() as s:
        return list(s.scalars(select(Wallet.cents).order_by(Wallet.id)))


try:
    with DB.begin() as s:
        s.get_one(Wallet, 2).cents += 500
        s.flush()  # this UPDATE is sent and works
        s.get_one(Wallet, 1).cents -= 500  # the CHECK refuses this one
except IntegrityError as exc:
    print(exc.orig.diag.constraint_name)  # -> cents_not_negative

print(balances())  # -> [100, 0]
```

The first update had already worked, and the rollback removed it.

### The lost update, live

Two sessions, two transactions, in the order of the diagram:

```python
with DB() as a, DB() as b:
    wallet_a = a.get_one(Wallet, 1)
    wallet_b = b.get_one(Wallet, 1)
    wallet_a.cents -= 30
    a.commit()
    wallet_b.cents -= 20  # still calculates from 100
    b.commit()

print(balances())  # -> [80, 0]
```

SQLAlchemy sent `UPDATE wallets SET cents=80 WHERE id=1`. The calculation was done in Python, with an old value.

### Fix 1: let the database calculate

```python
def spend(session, wallet_id: int, amount: int) -> bool:
    stmt = (
        update(Wallet)
        .where(Wallet.id == wallet_id, Wallet.cents >= amount)
        .values(cents=Wallet.cents - amount)
        .returning(Wallet.cents)
    )
    return session.scalar(stmt) is not None


with DB.begin() as s:
    print(spend(s, 1, 50))  # -> True
    print(spend(s, 1, 50))  # -> False
print(balances())  # -> [30, 0]
```

The check and the change are one statement. If another transaction holds the row, Postgres waits, then checks the `WHERE` **again** on the new version. No rows back means "not enough money".

### Fix 2: lock the row first

Use this when the decision needs Python code between the read and the write:

```python
def lock_wallet(session, wallet_id: int, **options) -> Wallet:
    stmt = select(Wallet).where(Wallet.id == wallet_id).with_for_update(**options)
    return session.scalars(
        stmt, execution_options={"populate_existing": True}
    ).one()


with DB() as a, DB() as b:
    lock_wallet(a, 1).cents -= 10
    print(b.get_one(Wallet, 1).cents)  # -> 30
    try:
        lock_wallet(b, 1, nowait=True)
    except OperationalError as exc:
        print(exc.orig.sqlstate)  # -> 55P03
    a.commit()
```

A normal read in B still works and shows the old value. Only the second locker is refused. Without `nowait=True`, B would wait for A, up to `lock_timeout`.

> [!WARNING]
> `populate_existing` matters. If the session has already loaded this wallet, SQLAlchemy keeps the old values in the object, even though the new query locked the row and returned fresh ones. You then hold the lock and calculate with old data. `session.refresh(wallet, with_for_update=True)` is also safe.

One side effect: `FOR UPDATE` on a parent row also blocks **inserts of its children**, because the foreign key check needs a small lock on the parent. If you don't change the key, use `with_for_update(key_share=True)`. It sends `FOR NO KEY UPDATE`: other writers of the row still wait, and new children don't.

### Fix 3: a version column

SQLAlchemy has optimistic locking built in:

```python
from sqlalchemy.orm.exc import StaleDataError


class Article(Base):
    __tablename__ = "articles"
    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str]
    version: Mapped[int] = mapped_column()
    __mapper_args__ = {"version_id_col": version}


fresh_table(Article)
with DB.begin() as s:
    s.add(Article(id=1, title="Draft"))

with DB() as a, DB() as b:
    mine, yours = a.get_one(Article, 1), b.get_one(Article, 1)
    mine.title = "From A"
    a.commit()
    yours.title = "From B"
    try:
        b.commit()
    except StaleDataError:
        print("conflict, reload and try again")
```

```text
conflict, reload and try again
```

Each update sends `WHERE id = 1 AND version = 1` and sets `version` to 2. If no row matches, someone was faster. No lock is held while a user thinks.

For a form in an app, the client must send back the version it loaded, and you compare it. Otherwise you only protect the few milliseconds inside one request.

### When the rule covers several rows: write skew

A team may spend at most 100. Two requests each check the sum, then insert **different** rows. No row is changed twice, so row locks and repeatable read see no problem. This is **write skew**, and serializable finds it:

```python
class Expense(Base):
    __tablename__ = "expenses"
    id: Mapped[int] = mapped_column(primary_key=True)
    amount: Mapped[int]


fresh_table(Expense)


def add_expense(session, amount: int) -> None:
    total = session.scalar(select(func.coalesce(func.sum(Expense.amount), 0)))
    if total + amount <= 100:
        session.add(Expense(amount=amount))


def total_after_race(level: str) -> int:
    Maker = sessionmaker(engine.execution_options(isolation_level=level))
    with Maker() as a, Maker() as b:
        add_expense(a, 60)
        add_expense(b, 60)
        a.commit()
        try:
            b.commit()
        except DBAPIError as exc:
            b.rollback()
            print(level, "refused with", exc.orig.sqlstate)
        return b.scalar(select(func.sum(Expense.amount)))


print(total_after_race("REPEATABLE READ"))
fresh_table(Expense)
print(total_after_race("SERIALIZABLE"))
```

```text
120
SERIALIZABLE refused with 40001
60
```

### Retry the whole transaction

With repeatable read or serializable, error `40001` is normal, not a bug. The code for a deadlock is `40P01`. The answer to both is to start again from the beginning.

```python
import random
import time

Serializable = sessionmaker(engine.execution_options(isolation_level="SERIALIZABLE"))
RETRYABLE = {"40001", "40P01"}


def in_transaction(work, attempts: int = 5):
    for attempt in range(1, attempts + 1):
        try:
            with Serializable.begin() as session:
                return work(session)
        except DBAPIError as exc:
            code = getattr(exc.orig, "sqlstate", None)
            if code not in RETRYABLE or attempt == attempts:
                raise
            time.sleep(random.uniform(0, 0.02 * 2**attempt))


tries = []


def withdraw(session):
    wallet = session.get_one(Wallet, 1)
    tries.append(wallet.cents)
    if len(tries) == 1:  # a competitor commits in the middle of our first try
        with DB.begin() as other:
            spend(other, 1, 5)
    wallet.cents -= 5


in_transaction(withdraw)
print(tries, balances())  # -> [20, 15] [10, 0]
```

The function reads again on each try, so the second try starts from 15. It must have no other side effects: an email inside `withdraw` would be sent twice.

### A job queue with SKIP LOCKED

Many workers need the next job, but never the same one. `SKIP LOCKED` ignores rows that another transaction holds:

```python
class Job(Base):
    __tablename__ = "jobs"
    id: Mapped[int] = mapped_column(primary_key=True)
    done: Mapped[bool] = mapped_column(default=False)


fresh_table(Job)
with DB.begin() as s:
    s.add_all([Job(id=1), Job(id=2)])

next_job = (
    select(Job).where(~Job.done).order_by(Job.id).limit(1)
    .with_for_update(skip_locked=True)
)
with DB() as a, DB() as b, DB() as c:
    job_a, job_b = a.scalar(next_job), b.scalar(next_job)
    print(job_a.id, job_b.id, c.scalar(next_job))  # -> 1 2 None
    job_a.done = True
    a.commit()  # finished
    b.rollback()  # worker B crashed, so its job is free again
    print(c.scalar(next_job).id)  # -> 2
```

The lock disappears with the transaction, so a crash frees the job without extra code. For jobs longer than a few seconds, mark the row as running with a time limit and commit. The Background Jobs topic goes further.

### Savepoints: undo only a part

After any error, Postgres refuses further statements until a rollback. A **savepoint** is a point inside the transaction that you can go back to. In SQLAlchemy it is `begin_nested()`:

```python
added = 0
with DB.begin() as s:
    for job_id in (2, 3, 4):
        try:
            with s.begin_nested():
                s.add(Job(id=job_id))
            added += 1
        except IntegrityError:
            print("skipped", job_id)  # the outer transaction is still fine
print("added", added)
```

```text
skipped 2
added 2
```

For thousands of rows use `on_conflict_do_nothing` instead.

### A deadlock, and the simple cure

A holds wallet 1 and wants 2. B holds 2 and wants 1. Nobody can move. Postgres notices after `deadlock_timeout` (1 second by default) and cancels one transaction:

```python
import threading

from sqlalchemy import text

both_locked = threading.Barrier(2)
result = {}


def touch(name: str, first: int, second: int, notice_ms: int) -> None:
    with DB() as s:
        s.execute(text(f"SET LOCAL deadlock_timeout = {notice_ms}"))
        lock_wallet(s, first)
        both_locked.wait(timeout=5)
        try:
            lock_wallet(s, second)
            result[name] = "ok"
        except OperationalError as exc:
            result[name] = exc.orig.sqlstate


# B checks after 100 ms, so in this demo B is always the one that is cancelled
threads = [
    threading.Thread(target=touch, args=args)
    for args in (("A", 1, 2, 900), ("B", 2, 1, 100))
]
for t in threads:
    t.start()
for t in threads:
    t.join()
print(result["A"], result["B"])  # -> ok 40P01
```

The cure is to **always lock in the same order**, for example by id. Then the second transaction waits at the first row and no circle can form.

### Advisory locks: a lock on an idea

Sometimes there is no row to lock: "only one worker may build tonight's report". An advisory lock is a lock on a number that you choose:

```python
def try_lock(session, name: str) -> bool:
    key = func.hashtextextended(name, 0)
    return session.scalar(select(func.pg_try_advisory_xact_lock(key)))


with DB() as a, DB() as b:
    print(try_lock(a, "nightly-report"))  # -> True
    print(try_lock(b, "nightly-report"))  # -> False
    a.commit()  # the lock ends with the transaction
    print(try_lock(b, "nightly-report"))  # -> True
```

Use the `_xact_` versions. The session versions stay with the connection, which is unsafe with a pool or PgBouncer.

## Pitfalls and interview traps

> [!TRAP]
> **"It is in a transaction, so it is safe."** A transaction gives you all-or-nothing. With read committed it does not stop a lost update. You still need an atomic update, a lock or a version.

> [!TRAP]
> **Locking a row that does not exist.** `FOR UPDATE` on "is this email free?" returns nothing and locks nothing, so two requests can both insert. Use a unique constraint and handle the `IntegrityError`.

> [!TRAP]
> **Calling another service inside a transaction.** SQLAlchemy starts the transaction at the first query. A payment call of 3 seconds after it keeps the connection, the locks and an old snapshot. Commit first, or call first.

> [!TRAP]
> **Catching `IntegrityError` and continuing.** The transaction is already broken, and the next query fails with `PendingRollbackError` or "current transaction is aborted". Roll back, or use a savepoint around the risky part.

> [!WARNING]
> By default Postgres waits for a lock with no limit. Set `lock_timeout`, `statement_timeout` and `idle_in_transaction_session_timeout` for the application, so that one stuck request can't stop the others.

## Interview questions

### Q1. What is MVCC, and what does it cost?

Multi-version concurrency control. Postgres keeps several versions of a row instead of overwriting it. An update writes a new version and leaves the old one for transactions that still need it.

A snapshot tells each statement or transaction which versions it can see. So readers and writers don't block each other. Only two writers of the same row wait.

The price is garbage. Dead versions stay in the table until vacuum removes them. A transaction that stays open for hours stops this cleaning for the whole database, because it could still need the old versions. That is why I watch for long transactions.

### Q2. Compare read committed and repeatable read in Postgres.

The difference is when the snapshot is taken. In read committed each statement gets a new one, so two identical queries in the same transaction can give different results. In repeatable read the first query takes the snapshot and all later ones use it.

They also act differently on a write conflict. In read committed, my update waits for the other transaction, then works on the new row version. In repeatable read, it fails with a serialisation error, `40001`, and I have to retry.

I keep read committed for normal requests and use atomic updates or locks for the hot spots. I use repeatable read for a report or an export with several queries that must show the same moment.

### Q3. What does this print?

```python
import os

from sqlalchemy import create_engine, text

engine = create_engine(os.environ["DATABASE_URL_SYNC"])
with engine.begin() as setup:
    setup.execute(text("DROP TABLE IF EXISTS stock"))
    setup.execute(text("CREATE TABLE stock (qty int)"))
    setup.execute(text("INSERT INTO stock VALUES (5)"))

read = text("SELECT qty FROM stock")
with engine.connect() as a, engine.connect() as b:
    print(a.scalar(read))  # -> 5
    b.execute(text("UPDATE stock SET qty = 4"))
    print(a.scalar(read))  # -> 5
    b.commit()
    print(a.scalar(read))  # -> 4
```

It prints 5, 5, 4. The second read happens while B has an open update. A doesn't wait and doesn't see the change, because uncommitted data is never visible.

After the commit of B, A sees 4, although A is still in the same transaction. That is read committed: each statement takes a new snapshot. With repeatable read, the third line would be 5 too.

### Q4. What is a lost update, and how do you prevent it?

Two transactions read the same value, both calculate a new one in the application, and both write. The second write hides the first. With an ORM it happens easily, because `wallet.cents -= 20` looks harmless.

My first choice is an atomic update: `cents = cents - 20` with the condition in the `WHERE`. It is one statement, with one short lock.

If I need Python logic between the read and the write, I use `with_for_update()`. If the time between them includes a person, such as an edit form, I use a version column, because I can't hold a lock while somebody drinks coffee.

And I add a `CHECK` such as `cents >= 0`. It doesn't find every lost update, but it stops the worst result.

### Q5. Pessimistic or optimistic locking: how do you choose?

I look at how often conflicts happen and how expensive a retry is.

Pessimistic, `SELECT FOR UPDATE`, makes the others wait. It fits when conflicts are common, such as stock of a popular product. Nobody does wasted work. The risk is waiting: a slow transaction holds everybody, and deadlocks become possible.

Optimistic uses a version column and checks at the write. It fits when conflicts are rare, or when the time between read and write is long. There is no lock, but the loser must start again or show a conflict message, usually a `409` or `412`.

With many conflicts, optimistic is bad: most of the work is thrown away.

### Q6. What is wrong with this code?

```python
async def use_coupon(session: AsyncSession, code: str, user_id: int) -> None:
    coupon = await session.scalar(select(Coupon).where(Coupon.code == code))
    if coupon.used_count >= coupon.max_uses:
        raise CouponExhausted
    await payment_client.reserve_discount(user_id)
    coupon.used_count += 1
    session.add(CouponUse(coupon_id=coupon.id, user_id=user_id))
    await session.commit()
```

Two requests can pass the `if` together, so the coupon is used more often than allowed. The counter also loses updates, because the new value is calculated in Python.

There is a network call inside the open transaction. For its whole time we hold a database connection. If the commit fails afterwards, the discount is reserved and we have no record of it.

Nothing stops one user from using the coupon twice. I would add a unique constraint on `(coupon_id, user_id)`.

And an unknown code gives an `AttributeError` on `None`.

My fix: insert the `CouponUse`, then one atomic `UPDATE ... WHERE used_count < max_uses`, and commit. If no row matched, roll back. The external call comes after the commit, with an idempotency key.

### Q7. What is a deadlock, and what do you do about it?

Transaction A holds row 1 and waits for row 2. B holds row 2 and waits for row 1. Neither can continue. Postgres checks for such circles after one second of waiting and cancels one transaction with error `40P01`. The other one goes on.

To prevent it, I lock rows in a fixed order everywhere, normally by primary key. I keep transactions short and touch few rows.

I also retry on `40P01`, and I read the Postgres log, which shows both queries. A rare deadlock with a retry is acceptable. A frequent one is a design problem.

### Q8. Two people buy the last ticket at the same moment. Walk me through it.

If the code reads the remaining count, checks it, and writes the new count, both can see 1 and both get a ticket.

If tickets are only a number, I use one update: decrease `remaining` where `remaining >= 1`. The second request waits a few milliseconds, the condition is checked again on the new row, and no row matches. That user gets "sold out".

If each seat is a row, I use a unique constraint on the seat in the bookings table. The database then guarantees one booking per seat, even if some other code has a bug.

Payment takes minutes, so I don't hold a lock for it. I store a hold with an expiry time, commit, and confirm it after payment. An expired hold counts as free.

> [!SENIOR]
> Say where the guarantee lives. "The constraint makes a double booking impossible, and the lock only makes the error rare" is stronger than a list of tools. It also survives the next developer.

### Q9. What is write skew?

Two transactions read the same set of rows, each makes a decision from it, and they write **different** rows. Each one alone is correct. Together they break a rule.

An example is a team budget. Both read the sum of expenses, both see room for theirs, and both insert. No row was updated twice, so repeatable read accepts it.

I have three solutions. Serializable isolation with a retry finds it for me. Or, in read committed, I lock one common row, such as the budget itself, before I read the sum, so the requests form a line. Or I store the total in the budget row and use an atomic update with a check.

For one hot rule, I prefer the lock on the parent row, because it is easy to understand and to test.

### Q10. Why not use serializable everywhere?

It is the simplest to reason about: if each transaction is correct alone, all together are correct. But there are costs.

Every transaction needs retry code, reads too, and the code must be safe to run twice. Postgres must track what each transaction read, which costs memory and CPU. With large scans it tracks whole pages or tables, and then it cancels transactions that had no real conflict. On hot rows many are cancelled.

It also protects only if **all** transactions that touch the data use it.

So I use it for a small part, for example the ledger, where rules cover many rows and correctness is worth the retries. For the rest I use read committed, constraints and atomic updates.

### Q11. Requests start to time out. The database CPU is low, but there are many active connections. What do you check?

Low CPU with many connections says that they are waiting, probably for locks.

I query `pg_stat_activity` for sessions with `wait_event_type = 'Lock'`, and `pg_blocking_pids(pid)` shows who blocks them. At the start of the chain there is often a session "idle in transaction": it took a lock, and now the application does something slow, such as an HTTP call. Or there is a migration: an `ALTER TABLE` waits for one long query, and all new queries wait behind the `ALTER`.

As first aid, I end the blocker with `pg_terminate_backend`. Then I fix the reason: move the slow call out of the transaction, set `idle_in_transaction_session_timeout`, and give migrations a short `lock_timeout`.

> [!SENIOR]
> Add the prevention: log slow lock waits (on by default since Postgres 19), alert on the age of the oldest transaction, and set the timeouts per role, so that a report user and the API have different limits.

### Q12. A wallet row of a big merchant receives 500 updates per second and everything queues. What now?

One row can have only one writer at a time. If each transaction holds the lock for 5 milliseconds, the maximum is about 200 per second, whatever the hardware.

First I make the lock shorter: move the hot update to the last statement before the commit, and remove network calls. This alone can give a large gain.

If it is not enough, I change the model. Instead of updating a balance, I **insert** ledger entries. Inserts don't block each other. The balance is the sum, with a stored total that a job updates every few seconds.

I would ask which rule must hold at every moment. Income for a merchant can usually be counted a second later. A user's spending limit can't.

### Q13. How do you test concurrency code like this?

A normal unit test runs one transaction at a time, so it can't find the bug.

I write tests against a real Postgres with two sessions, and take the steps in the bad order by hand: A reads, B reads, A commits, B commits. That is deterministic and quick. I expect either the correct total or a clear error.

Then I add one stress test with threads and check the final balance. It can miss a bug, but it finds surprises such as deadlocks. I always set `lock_timeout` in tests, so that a mistake fails instead of hanging the build. The usual trick of one rolled-back transaction per test doesn't work here, because the sessions must really commit. These tests clean their tables themselves.

## Problem solving

### Problem 1: A transfer that is safe under load

Write `transfer(from_id, to_id, amount)`. It must never create or lose money, never go below zero, and never deadlock when A pays B while B pays A. Prove it with threads.

#### Solution

Lock both rows in one query, ordered by id. Then decide in Python:

```python
from concurrent.futures import ThreadPoolExecutor


class NotEnoughMoney(Exception):
    pass


def transfer(from_id: int, to_id: int, amount: int) -> None:
    if amount <= 0 or from_id == to_id:
        raise ValueError("bad transfer")
    with DB.begin() as s:
        rows = s.scalars(
            select(Wallet)
            .where(Wallet.id.in_([from_id, to_id]))
            .order_by(Wallet.id)  # the same order for everybody
            .with_for_update()
        )
        wallets = {w.id: w for w in rows}
        if wallets[from_id].cents < amount:
            raise NotEnoughMoney
        wallets[from_id].cents -= amount
        wallets[to_id].cents += amount
```

The session is new, so no old object can be in it. Now 200 transfers in both directions:

```python
with DB.begin() as s:
    s.execute(update(Wallet).values(cents=1000))

with ThreadPoolExecutor(8) as pool:
    jobs = [
        pool.submit(transfer, *((1, 2) if i % 2 else (2, 1)), 7) for i in range(200)
    ]
errors = [j.exception() for j in jobs if j.exception()]
print(len(errors), balances())  # -> 0 [1000, 1000]
```

100 transfers went each way, so both wallets end where they began. If each transfer locked the sender first and the receiver second, this test would deadlock often. In an interview, name what is missing: a ledger row for each transfer, and an idempotency key against client retries.

## Recap

- A transaction is all-or-nothing. It does not automatically protect you from other transactions.
- MVCC keeps old row versions: readers and writers don't block each other, two writers of one row do.
- Read committed takes a snapshot per statement, repeatable read and serializable one per transaction.
- Prevent a lost update with an atomic `UPDATE`, `FOR UPDATE`, or a version column.
- After taking a lock, make sure the object is fresh: `populate_existing` or `refresh`.
- Rules over several rows need serializable, or a lock on one common row.
- On `40001` and `40P01`, run the whole transaction again, with a small random wait.
- Lock rows in a fixed order, keep transactions short, and never call another service inside one.
- Constraints are the last line of defence and the only one that every code path respects.
- Set `lock_timeout`, `statement_timeout` and `idle_in_transaction_session_timeout`.
