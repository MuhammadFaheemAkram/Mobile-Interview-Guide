---
title: The Session and Unit of Work
summary: "What the SQLAlchemy session does between your Python objects and Postgres: identity map, object states, flush and commit, expiry, rollback and session scope."
level: core
tags: [sqlalchemy, session, orm, transactions, fastapi]
checked: 2026-12-23
---

## Overview

Two lines in the server log, one second apart, from the same phone:

```text
POST /notes       201  {"id": 8841}
GET  /notes/8841  404
```

Nobody deleted the note. The endpoint called `session.flush()` to get the new id for its answer, and never called `session.commit()`. The `INSERT` ran, and Postgres gave out the number 8841. Then the request ended, the session closed, and the transaction was rolled back. The id was real, but the row was never saved.

The **session** is your workspace for one piece of work with the database. You load objects into it, change them as normal Python objects, and add new ones. The session remembers everything and writes the changes to Postgres in one transaction. This idea is called **unit of work**: save all the changes together, or save nothing.

A daily comparison is git. You edit files (change objects). `flush` is a bit like staging: the changes have left your editor, but nobody else sees them. `commit` makes them final. `rollback` throws them away.

Most ORM bugs live here. In an interview, a strong candidate can look at ten lines of code and say which statements run, and when.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** the closest thing is SwiftData's `ModelContext` or Core Data's `NSManagedObjectContext`: objects are tracked, and a save writes the changes. The difference is lifetime. A main context can live as long as the app. A server session lives for **one request**, then it is thrown away.

## How it works under the hood

### Four jobs in one object

A session does four things:

1. It **tracks** objects: which are new, changed or deleted.
2. It keeps an **identity map**: one Python object for each database row.
3. It holds a **transaction**, and one connection from the engine's pool while the transaction is open.
4. It **runs queries** and turns rows into objects.

The connection is taken late. A new session costs almost nothing. The first query or flush takes a connection and starts the transaction. `commit`, `rollback` or `close` gives it back.

### Object states

Every object is in one of five states. You can ask with `inspect(obj)`.

```mermaid
stateDiagram-v2
  [*] --> Transient
  Transient --> Pending: add
  Pending --> Persistent: flush
  Persistent --> Deleted: delete and flush
  Persistent --> Detached: close
  Deleted --> Detached: commit
```

| State | In the session? | Row in the database? |
| --- | --- | --- |
| Transient | No | No: just a Python object |
| Pending | Yes | Not yet: waits for a flush |
| Persistent | Yes | Yes |
| Deleted | Yes, until commit | Deleted in this transaction |
| Detached | No | Probably: it was loaded once |

An object that comes from a query is persistent from the start. You don't call `add()` again after you change it. The session already watches it.

### Flush, commit, refresh, expire

These four words are the most common question of this topic.

| Call | What it does | Ends the transaction? |
| --- | --- | --- |
| `flush()` | Sends pending `INSERT`, `UPDATE`, `DELETE` | No, can be rolled back |
| `commit()` | Flushes, then `COMMIT`, then expires objects | Yes |
| `refresh(obj)` | Reads the row again now | No |
| `expire(obj)` | Marks values as old, reads again on next access | No |

After a flush, **your** transaction sees the new rows. Other transactions don't, until the commit. If the process dies between the two, nothing was saved.

### What happens inside a flush

The session looks at its new, changed and deleted objects. Then it plans the work:

1. It sorts tables by their foreign keys: parents are inserted first, children are deleted first.
2. It groups rows, so that many new objects of one class become few statements.
3. It writes only the **columns that changed** in an `UPDATE`.
4. It copies new primary keys from parents into children.

This is why you can write `Loan(book=book)` for a book that has no id yet.

### Autoflush: SQL you didn't ask for

Before the session runs a query, it flushes the pending changes. Without this, a query would miss the object you added one line above. It is called **autoflush** and it is on by default.

Since SQLAlchemy 2.1 this happens before every execution, also for `text()`. In 2.0 a textual query did not flush.

Autoflush can surprise you: an error from a half-finished object appears on a harmless `select`. Use `with session.no_autoflush:` when you need a query in the middle of building objects.

### Expire on commit

After a commit, other transactions may change the same rows. So the session forgets the loaded values, and the next attribute access reads the row again. This is `expire_on_commit=True`, the default.

It is correct, but in a web app it has two costs:

- An extra `SELECT` per object, just to build the response.
- With an **async** session, that hidden `SELECT` fails with `MissingGreenlet`.

So for APIs, `expire_on_commit=False` is the normal choice. The request ends right after the commit anyway.

### When a flush fails

If Postgres rejects a statement, for example because of a unique constraint, the whole transaction is broken. The session rolls it back and refuses further work with `PendingRollbackError`, until you call `rollback()`.

A **savepoint** (`session.begin_nested()`) limits the damage. It is a marker inside the transaction. If the part after it fails, only that part is undone.

## Code examples

### Setup with a statement log

We print each statement in short form, so that you can see **when** SQL is sent. In your own code, `create_engine(..., echo=True)` prints the full statements.

```python
import os

from sqlalchemy import CheckConstraint, ForeignKey, create_engine, event, select
from sqlalchemy.orm import (DeclarativeBase, Mapped, Session, mapped_column,
                            relationship)


class Base(DeclarativeBase):
    pass


class Book(Base):
    __tablename__ = "books"
    __table_args__ = (CheckConstraint("copies >= 0", name="ck_books_copies"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(unique=True)
    copies: Mapped[int] = mapped_column(default=1)


class Loan(Base):
    __tablename__ = "loans"
    id: Mapped[int] = mapped_column(primary_key=True)
    book_id: Mapped[int] = mapped_column(ForeignKey("books.id"), index=True)
    reader: Mapped[str]
    book: Mapped[Book] = relationship()
```

```python
engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)


@event.listens_for(engine, "before_cursor_execute")
def log_sql(conn, cursor, statement, params, context, executemany):
    words = statement.replace(",", "").split()
    print("  sql:", words[0], next(w for w in words if w in ("books", "loans")))


event.listen(engine, "commit", lambda conn: print("  sql: COMMIT"))
event.listen(engine, "rollback", lambda conn: print("  sql: ROLLBACK"))
```

### Watching the states and the flush

```python
from sqlalchemy import inspect


def state(obj) -> str:
    names = ("transient", "pending", "persistent", "deleted", "detached")
    return next(n for n in names if getattr(inspect(obj), n))


with Session(engine) as session:
    loan = Loan(reader="Sara", book=Book(title="Dune"))
    print(state(loan))
    session.add(loan)  # no SQL yet
    print(state(loan), loan.id)
    session.flush()
    print(state(loan), loan.id, loan.book_id)
    session.commit()
print(state(loan))
```

```text
transient
pending None
  sql: INSERT books
  sql: INSERT loans
persistent 1 1
  sql: COMMIT
detached
```

We added only the loan. The book came with it, was inserted first, and its new id was copied into `loan.book_id`.

### The identity map: one row, one object

```python
with Session(engine) as session:
    first = session.scalars(select(Book).where(Book.title == "Dune")).one()
    second = session.scalars(select(Book).where(Book.id == first.id)).one()
    print(first is second)
    third = session.get(Book, first.id)
    print(third is first)
```

```text
  sql: SELECT books
  sql: SELECT books
True
True
  sql: ROLLBACK
```

Two things to see here. Both queries gave the **same object**, so two parts of your code can't hold two different versions of one row. And `get()` sent no SQL at all, because it looks in the identity map first.

The `select()` did go to the database the second time. The identity map is not a query cache.

### Autoflush and rollback in action

```python
with Session(engine) as session:
    book = session.get_one(Book, 1)
    book.copies = 3
    print("modified:", session.is_modified(book))
    print("count:", len(session.scalars(select(Book)).all()))  # autoflush first
    session.rollback()
    print(book.copies)
```

```text
  sql: SELECT books
modified: True
  sql: UPDATE books
  sql: SELECT books
count: 1
  sql: ROLLBACK
  sql: SELECT books
1
  sql: ROLLBACK
```

The `UPDATE` was sent before the second `SELECT`: this is the autoflush. The rollback then undid it. It also expired the object, so `book.copies` read the old value again with a new query.

The last `ROLLBACK` is normal. Closing a session that only read data ends its transaction this way.

### Expire on commit, and the detached error

```python
from sqlalchemy.orm.exc import DetachedInstanceError


def rename(expire: bool) -> None:
    with Session(engine, expire_on_commit=expire) as session:
        book = session.get_one(Book, 1)
        book.title += "!"
        session.commit()
    try:
        print(book.title)
    except DetachedInstanceError:
        print("detached: cannot load the title")


rename(expire=True)
rename(expire=False)
```

```text
  sql: SELECT books
  sql: UPDATE books
  sql: COMMIT
detached: cannot load the title
  sql: SELECT books
  sql: UPDATE books
  sql: COMMIT
Dune!!
```

In the first call, the commit expired the title and then the session was closed. Nobody is left to load the value. In the second call the value is still in memory.

### Savepoints: keep the good part

`begin_nested()` as a context manager creates a savepoint. If the block raises, it goes back to that point, and the outer transaction stays usable:

```python
import os

from sqlalchemy import create_engine, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column


class Base(DeclarativeBase):
    pass


class Tag(Base):
    __tablename__ = "tags"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(unique=True)


engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)

with Session(engine) as session, session.begin():
    for name in ["new", "sale", "new", "gift"]:
        try:
            with session.begin_nested():
                session.add(Tag(name=name))
        except IntegrityError:
            print("skipped", name)  # -> skipped new

with Session(engine) as session:
    print(session.scalar(select(func.count(Tag.id))))  # -> 3
```

`session.begin()` as a context manager is a good habit too: it commits at the end of the block, and rolls back if there was an exception.

### Many rows: skip the objects

For a few hundred rows, `add_all()` is fine. For large jobs, objects are the expensive part. Send plain dicts through the session, and use one statement to change many rows:

```python
from sqlalchemy import insert, update

rows = [{"name": f"tag-{n}"} for n in range(5000)]

with Session(engine) as session, session.begin():
    session.execute(insert(Tag), rows)  # no Tag objects are created
    result = session.execute(
        update(Tag)
        .where(Tag.name.like("tag-%"))
        .values(name=func.upper(Tag.name))
    )
    print(result.rowcount)  # -> 5000
```

You lose something: cascades on relationships and most ORM events don't run for these statements. Column defaults still work.

### One session per request in FastAPI

This is the standard shape. The factory is created once. The dependency opens a session for one request and always closes it:

```python
import os
from typing import Annotated

from fastapi import Depends, FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import (DeclarativeBase, Mapped, Session, mapped_column,
                            sessionmaker)


class Base(DeclarativeBase):
    pass


class Shelf(Base):
    __tablename__ = "shelves"
    id: Mapped[int] = mapped_column(primary_key=True)
    code: Mapped[str] = mapped_column(unique=True)


engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.create_all(engine)
SessionLocal = sessionmaker(engine, expire_on_commit=False)


def get_session():
    with SessionLocal() as session:  # close() rolls back what isn't committed
        yield session


SessionDep = Annotated[Session, Depends(get_session)]
app = FastAPI()


@app.post("/shelves/{code}", status_code=201)
def create_shelf(code: str, session: SessionDep) -> dict[str, int]:
    shelf = Shelf(code=code)
    session.add(shelf)
    try:
        session.commit()
    except IntegrityError:
        raise HTTPException(409, "This shelf already exists")
    return {"id": shelf.id}


client = TestClient(app)
print(client.post("/shelves/A1").json())         # -> {'id': 1}
print(client.post("/shelves/A1").status_code)    # -> 409
print(client.post("/shelves/B1").status_code)    # -> 201
```

The commit is in the endpoint and not in the dependency, for a reason explained in Q9. The async version has the same shape, with `async_sessionmaker` and `await`. It is in the async topic.

## Pitfalls and interview traps

> [!TRAP]
> **Thinking that `flush()` saves.** The id is there and queries find the row, so it looks saved. But when the session closes without a commit, everything is rolled back. There is no error, only missing data.

> [!TRAP]
> **One session for many tasks.** A session is not safe for threads or for `asyncio.gather`. It has one connection and one transaction. Give each task its own session, or load the data one after another.

> [!TRAP]
> **Changing a JSON column in place.** `user.settings["theme"] = "dark"` doesn't tell the session anything, so no `UPDATE` is sent. Assign a new dict, or map the column with `MutableDict.as_mutable(JSONB)`.

> [!TRAP]
> **An old object after another writer changed the row.** A new `select` finds the row, but keeps the values of an object that is already loaded in this session. Use `refresh(obj)` or `.execution_options(populate_existing=True)` when you need the current values.

> [!TRAP]
> **Calling a slow external API with an open transaction.** After the first query, the session holds a connection. If you then wait 5 seconds for a payment provider, the connection does nothing for 5 seconds. A few such requests empty the pool.

## Interview questions

### Q1. What is a SQLAlchemy session?

It is the workspace for one unit of work. It tracks the objects I load, add, change and delete, and writes the changes to the database in one transaction.

It has three parts that matter. The identity map makes sure that one row is one Python object in this session. The change tracking knows which attributes changed, so an `UPDATE` contains only those columns. And the transaction gives all or nothing.

It is not a connection. It takes a connection from the pool when it first needs one, and returns it at commit, rollback or close.

It is also not something to share. It is cheap to create, so I make one per request or per job, use it from one thread or task, and close it. The engine is the opposite: expensive, shared and long-lived.

### Q2. What is the difference between flush, commit and refresh?

`flush` sends the pending changes as SQL, inside the open transaction. After it, I have generated ids, and constraints were checked. Nobody else sees the rows, and I can still roll back.

`commit` does a flush first, then ends the transaction. Now the data is permanent and visible for others. By default it also expires all objects, so they are read again on the next access.

`refresh` goes the other way: it reads one object's row from the database again.

I rarely call `flush` myself. I do it when I need an id before the commit, for example to put it into an event row, or when I want a constraint error at an exact line. I also rarely need `refresh`, because Postgres returns generated values with the `INSERT`.

### Q3. What is the identity map? Is it a cache?

It is a dictionary inside the session, from class and primary key to the object. If two queries return the same row, I get the same object twice.

Its purpose is consistency. If one function changes `book.copies`, another function in the same request sees the change, because it holds the same object. At the flush there is one version to write.

It is a cache only in one case: `session.get()` with a primary key looks there first and can skip the query. A normal `select` always goes to the database. It then uses the row to find the existing object, and it doesn't overwrite values that are already loaded.

It disappears with the session, so it never shares anything between requests. It also holds only weak references: an unchanged object that my code no longer uses can be freed.

### Q4. How many statements does this send, and what does it print?

```python
import os

from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column


class Base(DeclarativeBase):
    pass


class Note(Base):
    __tablename__ = "notes"
    id: Mapped[int] = mapped_column(primary_key=True)
    text: Mapped[str]


engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.create_all(engine)

with Session(engine) as session:
    session.add(Note(text="a"))
    note = session.scalars(select(Note)).one()
    note.text = "b"
    note.text = "a"

with Session(engine) as session:
    print(session.scalar(select(func.count(Note.id))))  # -> 0
```

It prints `0`. The `select` triggers an autoflush, so the note is inserted and then found. But there is no commit. When the first block ends, the session closes and the transaction is rolled back.

There are three statements: the `INSERT` from the autoflush, the `SELECT`, and the final count. No `UPDATE` is sent, because closing a session does not flush. Even with a commit there would be none: the value went back to `"a"`, and the session sees that nothing really changed.

### Q5. What is wrong with this code?

```python
def register(session: Session, email: str) -> User:
    try:
        user = User(email=email)
        session.add(user)
        session.flush()
        return user
    except IntegrityError:
        return session.scalars(select(User).where(User.email == email)).one()
```

After the `IntegrityError`, the transaction is broken. The query in the `except` block fails with `PendingRollbackError`, not with a user.

Adding `session.rollback()` makes the query work, but it creates a new problem. It throws away everything the caller did before in the same transaction. A helper function should not do that.

I put the insert into a savepoint with `with session.begin_nested():`. If it fails, only the insert is undone, and then I select the existing user.

On Postgres there is an even better way: `INSERT ... ON CONFLICT DO NOTHING`, which SQLAlchemy supports. No exception and no savepoint are needed.

I would not check first with a `select` and then insert. Two requests can both see "not found" at the same moment.

### Q6. What does expire_on_commit do, and what do you set it to?

When it is on, a commit marks all loaded attributes as old. The next access reads the row again. The idea is right: after the transaction ends, the values may have changed.

In a web API I set it to `False`. Usually I commit and then build the response from the same objects. With expiry on, each object costs one more `SELECT`. With an async session it is worse, because reading an attribute can't wait for the database, so I get `MissingGreenlet`.

The trade-off is that I may return values which are a few milliseconds old. For a response this is fine, since the response is old when it arrives anyway.

In a long-running worker I think again. If one session does many transactions, stale objects are a real risk. My answer there is a new session per job.

### Q7. You see a DetachedInstanceError. What does it mean and how do you fix it?

It means that an object needs to load something, but it no longer belongs to a session. There are two typical cases: a relationship that was never loaded, or an attribute that expired at the commit. In both, the session was closed before the access.

In a web app I usually find it when a function opens its own session, returns an object, and the caller reads `order.items`.

The fix is not to keep the session open longer. I decide what the caller needs and load it inside the session, for example with `selectinload(Order.items)`. Or I convert the result to a Pydantic model or a dataclass before the session closes, so that nothing lazy leaves the function. And I set `expire_on_commit=False`.

`session.add(obj)` would attach it to a new session. It works, but it hides the real problem: the borders of the unit of work are not clear.

### Q8. Why one session per request, and not a global one?

A global session mixes users. It has one transaction, so a rollback for one request throws away the changes of another. It isn't safe for threads or tasks, so under load it breaks in strange ways. Its identity map also gives old values, because it lives too long.

A session per query is the other extreme. Then one request has several transactions, and it can fail in the middle with half of the work saved.

One per request fits the natural unit: one user action, all or nothing. In FastAPI it is a dependency with `yield`, which closes the session also after an error.

For other programs I look for the same natural unit: one job in a worker, one message from a queue, one batch in an import. The question I ask is "what must succeed or fail together?"

### Q9. Where do you put the commit: in the dependency, the endpoint or the service?

I commit explicitly at the end of the use case, in the service or the endpoint. Lower functions, like repositories, only add and flush. So one use case is one transaction, and I can read where it ends.

Many tutorials commit in the dependency after `yield`. In FastAPI this has a trap. By default, the code after `yield` runs **after** the response was sent. So the client can receive `201`, and then the commit fails. The app shows success and the data doesn't exist.

If a team wants the automatic commit, `Depends(get_session, scope="function")` makes the exit code run before the response is sent. This exists since FastAPI 0.121.

An explicit commit is one line more, and it is very easy to forget. So I have a test for each write endpoint that reads the result with a new session.

> [!SENIOR]
> The commit has a natural partner: side effects. Don't send an email or publish a message before the commit, because the commit can fail. Say how you would solve it: do it after the commit, or write an outbox row in the same transaction.

### Q10. How do you insert 200,000 rows?

Not with 200,000 `add()` calls and one big flush at the end. It works, but every object needs memory and tracking.

I use `session.execute(insert(Model), list_of_dicts)`. No objects are created, and SQLAlchemy sends the rows in batches. I read the source as a stream and send maybe 5,000 rows at a time, so memory stays flat.

If that is too slow, Postgres `COPY` is the fastest way in. I use it through the driver, psycopg or asyncpg, often into a staging table first. Then one `INSERT ... SELECT ... ON CONFLICT` moves the clean rows.

The other question is the transaction. One transaction for everything is simple, but it stays open for a long time, and one bad row loses all the work. A commit per batch needs a job that can continue after a crash, so I make it idempotent with a unique key.

### Q11. What does session.merge do, and when do you need it?

`merge` takes an object from outside the session and copies its state onto the version in this session. It looks up the primary key, loads the row if necessary, copies the attributes, and returns the **attached** object. If there is no such row, it creates one.

The usual mistake is to ignore the return value and continue with the old object, which is still outside.

I need it rarely: when I have a detached object from a cache or from another session, and its values should win.

For an API update I don't use it. I load the row with `get`, check that the user may change it, and set only the fields that were sent. `merge` copies every attribute that is set on the given object, so it can silently overwrite a column that the client should not touch.

### Q12. A background task gets an ORM object from the endpoint and sometimes fails. Why?

The object belongs to the session of the request. By the time the task runs, that session can be closed, so any lazy load gives `DetachedInstanceError`. With threads, there is also a chance that two threads use one session at the same time, which causes errors that are very hard to repeat.

There is a second problem. The object is a copy from the past. If the task runs one minute later, it works with old data.

The rule is simple: pass the **id**, not the object. The task opens its own session, loads the row, checks that the work is still needed, and commits on its own.

And I start the task after the commit. Otherwise the worker can be faster than the commit and find no row. For a real queue the same rules apply, and there an ORM object can't even be serialised safely.

### Q13. The API returns pool timeouts, and Postgres shows many connections "idle in transaction". What do you do?

"Idle in transaction" means that a transaction is open, but no statement is running. The application is busy with something else and keeps the connection.

In SQLAlchemy the reason is often this order: load a user, call an external service, then save. The first query takes the connection, and the session holds it during the slow call. If the external service becomes slow, all connections wait, and even fast endpoints fail.

First aid: a short timeout on the external call, and `idle_in_transaction_session_timeout` in Postgres, so that a stuck transaction is ended.

The real fix is to split the work: read what I need and end the transaction, call the service **without** a transaction, then open a short one to save. Between the two, the data can change, so I check the state again when I save, or use a version column.

After that I add a metric for the time a connection is held, not only for query time.

> [!SENIOR]
> Explain why a bigger pool is the wrong first answer: it moves the queue into Postgres, where each connection is a process with its own memory. The connections are not busy, they are blocked.

## Problem solving

### Problem 1: Read the code and predict the SQL

A colleague says: "This function lends a book. It takes a copy, creates the loan and saves." Say which statements are sent, in which order, and what happens when `copies` is already 0. (It uses the `Book` and `Loan` models with the log from the examples.)

```python
def lend(session: Session, title: str, reader: str) -> None:
    book = session.scalars(select(Book).where(Book.title == title)).one()
    loan = Loan(book_id=book.id, reader=reader)
    session.add(loan)
    book.copies -= 1
    already = session.scalars(select(Loan).where(Loan.reader == reader)).all()
    print("loans now:", len(already))
    session.commit()
```

#### Solution

Run it once with a free copy and once without:

```python
from sqlalchemy.exc import IntegrityError

with Session(engine) as session:
    session.add(Book(title="Emma", copies=1))
    session.commit()

for reader in ("Omar", "Lina"):
    print(reader)
    with Session(engine) as session:
        try:
            lend(session, "Emma", reader)
        except IntegrityError as error:
            print("failed:", error.orig.diag.constraint_name)
```

```text
  sql: INSERT books
  sql: COMMIT
Omar
  sql: SELECT books
  sql: UPDATE books
  sql: INSERT loans
  sql: SELECT loans
loans now: 1
  sql: COMMIT
Lina
  sql: SELECT books
  sql: UPDATE books
  sql: ROLLBACK
failed: ck_books_copies
```

For Omar: the first `SELECT`, then the autoflush sends the `UPDATE` and the `INSERT` **before** the second `SELECT`. The order follows the foreign key (`books` first), not the order of your Python lines. The commit has nothing left to write.

For Lina, the check constraint rejects `copies = -1`. The error comes from the line with the second `select`, which looks innocent. The loan is not saved either, because it belongs to the same flush and transaction. This is what we want.

Two improvements to mention in an interview. Create the loan **after** the check of existing loans, so that the count isn't confused by the new row. And `book.copies -= 1` calculates in Python, so two requests at the same time can both read 1 and write 0. Use `book.copies = Book.copies - 1`, so that Postgres calculates, or lock the row. The transactions topic goes deeper.

## Recap

- A session is one unit of work: tracked objects, an identity map and one transaction.
- `add` sends nothing. `flush` sends SQL. `commit` makes it permanent.
- Closing without a commit is a rollback, without any warning.
- Autoflush runs before every query, so errors can appear on an innocent `select`.
- One row is one object per session. A new `select` doesn't refresh loaded values.
- Use `expire_on_commit=False` in APIs, and always with async sessions.
- After a failed flush you must roll back. A savepoint keeps the rest of the work.
- One session per request or job. Never share it between threads or tasks.
- Commit at the end of the use case, before the response and before side effects.
- Pass ids to background work, not ORM objects.
