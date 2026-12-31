---
title: Transactions and Isolation
summary: "What a transaction sees while others write: snapshots, the five anomalies run in two sessions, serializable with retries, and where MySQL gives another answer."
level: senior
tags: [postgres, mysql, transactions, isolation, concurrency]
checked: 2026-12-30
---

## Overview

Once a month the shop sends a file to its bookkeeper. The first line holds the number of payments and their sum. Below it, one line for each payment. In May the bookkeeper sends it back:

```text
HEADER  payments=9   sum=1080.00
line 1  payment 501   159.00
...
line 10 payment 510   249.00
```

The header says 9, the list has 10. The developer opens the code. It has two queries, both inside **one transaction**, and nobody changed or deleted anything. "So how can they disagree?"

Somebody paid between the two queries. In the default level of Postgres, each statement looks at the database afresh, and a transaction doesn't change that. The developer had "all or nothing" and took it for "nothing moves while I look".

A **transaction** is a group of statements that is stored completely or not at all. How much it notices of others that run at the same time is a separate choice, the **isolation level**.

The Python track's topic on transactions shows the daily tools from SQLAlchemy. This page is about the database's side: what each level really does, statement by statement.

Interviewers ask for the levels, and then: "If the second one waits, what does it see afterwards?"

## How it works under the hood

### What the four letters promise

ACID stands for atomicity, consistency, isolation and durability. For a user of the database it comes down to this:

- **Atomicity:** a crash or a `rollback` leaves nothing half done. In Postgres that covers `create table` and `alter table` too. In MySQL, a schema change commits what came before it.
- **Consistency:** constraints hold at the end. Rules that you didn't write as a constraint are your job.
- **Isolation:** the subject of this page.
- **Durability:** when `commit` returns, the change is in the write-ahead log on disk. The table files follow later. After a crash, Postgres replays the log.

`synchronous_commit = off` lets the commit return before the disk has it. A crash can then lose the last fraction of a second of commits, but it can't damage the data. That is fine for page views and wrong for payments, and you can set it for a single transaction.

### Everything depends on the moment of the snapshot

A query sees the database through a **snapshot**: a note of which transactions were finished at one moment. The level decides when it's taken.

| Level in Postgres | Snapshot | On a row that others changed |
| --- | --- | --- |
| Read committed (default) | New for each statement | Waits, then takes the new version |
| Repeatable read | One, at the first query | Waits, then error `40001` |
| Serializable | One, at the first query | The same, plus a check of all reads |

`begin` alone takes no snapshot. I started a repeatable read transaction, changed a row in another session, and only then ran the first `select`: it saw the change. If the moment matters, run a small query straight after `begin`.

A plain `select` never waits for somebody who writes rows, at any of these levels. And there is no "dirty read" in Postgres: if you ask for read uncommitted, you get read committed.

### The anomalies, by name

An **anomaly** is a result that couldn't happen if the transactions ran one after another. In interviews you need five of them.

| Anomaly | In one sentence |
| --- | --- |
| Dirty read | I see data that is not committed |
| Non-repeatable read | I read the same row twice and it changed |
| Phantom | I run the same search twice and get new rows |
| Lost update | My write hides one that I never saw |
| Write skew | We read the same rows, write different ones, and break a rule together |

And which level lets them happen, in Postgres 18 and MySQL 8.4 (InnoDB):

| | Read committed | Repeatable read | Serializable |
| --- | --- | --- | --- |
| Dirty read | no | no | no |
| Phantom, changed row | **yes** | no, for plain reads | no |
| Lost update, Postgres | **yes** | error | error |
| Lost update, MySQL | **yes** | **yes** | error |
| Write skew | **yes** | **yes** | error |

Read it from the bottom: in both systems, serializable is the only level that stops write skew. And the same name, repeatable read, means less in MySQL.

### Read committed: the condition is checked twice

Two sessions sell tents. Product 3 has 10 on the shelf, and every statement has `where product_id = 3`:

| | Session A | Session B |
| --- | --- | --- |
| 1 | reads `on_hand`: 10 | |
| 2 | | reads `on_hand`: 10 |
| 3 | `set on_hand = 8` | |
| 4 | | `set on_hand = 7`, waits |
| 5 | `commit` | goes on |
| 6 | | `commit` |

The result is 7, though five tents were sold. That's the **lost update**. The application calculated 8 and 7 from an old read.

With `set on_hand = on_hand - 3` the same order of steps gives 5. After the wait, B doesn't use its old view of the row. Postgres takes the newest version, checks the `where` **again** on it, and calculates from there.

The same loss on a gift card, step by step, and three ways to stop it:

```play
lost-update
```

That second check has a side that surprises people. A table `shelf` has the rows (1, 9) and (2, 10):

| | Session A | Session B |
| --- | --- | --- |
| 1 | `set on_hand = on_hand + 1` | |
| 2 | | `delete from shelf where on_hand = 10`, waits |
| 3 | `commit` | `DELETE 0` |

Before A, one row had 10. After A, one row has 10. B deletes none. It had picked row 2, waited, and saw that this row now has 11. Row 1 had 9 in B's snapshot, so it was never looked at again. A single statement in read committed can work on a mix of two moments.

MySQL gives a different answer here. The same steps deleted row 1, because its `delete` reads the newest data in the first place.

### Repeatable read: one picture, and an error if you touch it

Now the tent again, both sessions in repeatable read:

| | Session A | Session B |
| --- | --- | --- |
| 1 | reads 10 | reads 10 |
| 2 | `set on_hand = 8` | |
| 3 | | `set on_hand = 7`, waits |
| 4 | `commit` | error `40001` |

```text
could not serialize access due to concurrent update
```

B may read its old picture, but it can't write on top of something that it can't see. The answer is to start again, with a fresh snapshot.

If A rolls back instead, B's update goes through.

This level is often called **snapshot isolation**. It is right for a report, an export, anything with several queries that must fit together.

### Write skew: two correct transactions, one wrong result

A rule says that one doctor must always be on call. Ana and Ben are both on the list, both feel ill, and both press "sign off". Each transaction counts the doctors on call, sees 2, and removes one, in repeatable read:

| | Ana | Ben |
| --- | --- | --- |
| 1 | counts: 2 | counts: 2 |
| 2 | sets Ana to false | |
| 3 | | sets Ben to false |
| 4 | `commit` | `commit` |

Nobody waited, nobody got an error, and nobody is on call. They wrote **different** rows, so there was no conflict to find.

Under serializable, the second commit fails:

```text
ERROR:  could not serialize access due to
        read/write dependencies among transactions
DETAIL: Reason code: Canceled on identification
        as a pivot, during commit attempt.
HINT:   The transaction might succeed if retried.
```

### How serializable finds it

Postgres notes what each serializable transaction has read. These notes look like locks in `pg_locks` (`SIReadLock`), but they never make anybody wait. Then it looks for one pattern: "I read something that you changed afterwards". That means I must have come **before** you.

```mermaid
flowchart LR
  A["Ana"] -->|"read what Ben changed: Ana first"| B["Ben"]
  B -->|"read what Ana changed: Ben first"| A
```

Both arrows can't be true in any order, so one of the two has to go. The method has the name **serializable snapshot isolation**, SSI.

It works with suspicion, not with proof, so it sometimes cancels a transaction that did no harm. In a table with six rows, two sessions sold two different products, and one was refused. Postgres had read the tiny table completely, so it noted "has read the table". In a table with 5,000 rows, where both used the primary key, nothing was refused. Good indexes make serializable quieter.

It protects only transactions that use it. One old script in read committed can break the rule without an error.

## In practice

### The report that agrees with itself

```sql
begin isolation level repeatable read, read only;

select
  count(*),
  sum(amount_cents)
from payments;

select id, amount_cents
from payments
order by id;

commit;
```

I put a new payment between the two queries. In read committed the header says 9 and the list has 10 rows. With these lines both say 9, and the new payment is in the next file.

Or get both numbers from **one** statement, since one statement always uses one snapshot. A window function such as `count(*) over ()` puts the total beside each line.

For very long reports under serializable there is `begin isolation level serializable, read only, deferrable`. It waits for a safe moment first and can't get a serialisation error afterwards.

### Choosing the tool

| Situation | Take |
| --- | --- |
| The new value follows from the old one | One atomic `update`, condition in `where` |
| A rule about one row or a unique value | A constraint |
| Several reads that must fit together | Repeatable read, read only |
| Read, think in code, write the same row | `for update`, or a version column |
| A rule over several rows | Lock one common row, or serializable |

For the doctors, a lock also works without a higher level. Both ask for the list with `for update`:

```sql
select name
from on_call
where on_call
order by name
for update;
```

Ben waits until Ana has committed, and then he gets one row back: his own. He stays. This works because the rows that matter exist. If the danger is a **new** row, such as a second booking for the same hour, there is nothing to lock: use a constraint, a lock on the room, or serializable.

### Retries belong to the level

An error `40001` is normal operation under repeatable read and serializable. The whole transaction has to run again, reads included. In Python with psycopg 3:

```python
import random
import time

from psycopg import IsolationLevel, errors

RETRY = (errors.SerializationFailure, errors.DeadlockDetected)


def run_serializable(conn, work, tries=5):
    conn.isolation_level = IsolationLevel.SERIALIZABLE
    for attempt in range(1, tries + 1):
        try:
            with conn.transaction():
                return work(conn)
        except RETRY:
            if attempt == tries:
                raise
            time.sleep(random.uniform(0, 0.02 * 2**attempt))
```

`work` is a function that reads **and** decides **and** writes:

```python
def sign_off(name):
    def work(conn):
        others = conn.execute(
            "select count(*) from on_call where on_call and name <> %s",
            [name],
        ).fetchone()[0]
        if others == 0:
            return "stay, you are the last one"
        conn.execute(
            "update on_call set on_call = false where name = %s", [name]
        )
        return "signed off"
    return work
```

I let two threads press the button at the same time, a hundred times. A hundred times one signed off and the other had to stay, with 98 retries. The connection is in autocommit mode here, so `conn.transaction()` opens a real transaction and commits it inside the `try`. That matters: the error can come from the commit.

### An error in the middle

In Postgres, the first error spoils the transaction. Everything after it is refused, and then comes a trap:

```text
update stock ... on_hand = -1   ERROR 23514 (check)
select on_hand ...              ERROR 25P02 (aborted)
commit                          ROLLBACK
```

`commit` answers `ROLLBACK`, and that is **not an error**: psycopg's `conn.commit()` returns as usual, and so does the end of a `conn.transaction()` block. Code that swallowed the first exception and then commits believes that everything was stored.

If a step is allowed to fail, put a savepoint before it. It's a mark inside the transaction that you can go back to:

```sql
begin;
update stock set on_hand = 9 where product_id = 3;
savepoint voucher;
update stock set on_hand = -1 where product_id = 5;
-- ERROR: violates check constraint
rollback to savepoint voucher;
commit;
```

The tent now has 9. MySQL behaves differently: a duplicate key undoes only that one statement, the transaction lives on, and `commit` stores the rest. Code that moves between the two must know this.

### Repeatable read in MySQL

It's the default there, and it mixes two views. A plain `select` reads the snapshot. An `update`, a `delete` and `select ... for update` read the **newest** committed data:

| | Session A, repeatable read | Session B |
| --- | --- | --- |
| 1 | reads `on_hand`: 10 | |
| 2 | | `set on_hand = 5`, commits |
| 3 | reads: 10 | |
| 4 | reads `for update`: **5** | |
| 5 | `set on_hand = on_hand - 1` | |
| 6 | reads: **4** | |

In Postgres, step 4 ends with error `40001`. MySQL raises nothing, so the lost update from above goes through in its default level. Phantoms can come in by the same door: after an `update` that also hits a row that B has just inserted, A sees that row in its plain reads too.

Serializable in MySQL is another method too. Every plain `select` in a transaction takes a shared lock. The two doctors then block each other, and one gets a deadlock error. In Postgres reading stays free and the conflict shows up as `40001`.

> [!SENIOR]
> The level is a promise of one engine, not a word from the standard. SQL Server's read committed makes readers wait for writers unless a database option is on. Azure SQL has that option on. Oracle's "serializable" is snapshot isolation and lets write skew through. When somebody says "we use repeatable read", ask "on which database?".

## Pitfalls and interview traps

> [!TRAP]
> **"It's in one transaction, so both queries see the same data."** Not in read committed. Each statement gets a new snapshot. For one picture you need repeatable read or one statement.

> [!TRAP]
> **Retrying only the statement that failed.** After `40001` the decision was made on old data. Repeat the whole transaction from the first read, and keep mails and payments out of it, or they happen twice.

> [!TRAP]
> **"Repeatable read prevents lost updates."** In Postgres it does, with an error. In MySQL it doesn't. Name the database in your answer.

## Interview questions

### Q1. What does each letter of ACID mean, and which part is left to you?

Atomicity: all statements of a transaction are stored, or none. Consistency: constraints are true at the end. Isolation: parallel transactions disturb each other only as far as the level allows. Durability: after the commit returned, a crash can't take the change away, because it is in the log on disk. A failover to a replica that lags still can.

Two of them depend on me. Consistency covers only the rules that the database knows. "A refund is never higher than the payment" is not protected until I write it as a constraint or handle it with locks.

And isolation isn't complete by default. In read committed, a check in my code can be out of date when I write. So I decide for each important rule where it's enforced: first a constraint, then an atomic update, then a lock or a higher level.

### Q2. Two queries in one transaction return different totals although your code changed nothing. Explain it and fix it.

The transaction runs in read committed, the default in Postgres. Each statement takes its own snapshot, so the second query also sees what others committed after the first one.

For a report I start the transaction with `repeatable read, read only`. The first query fixes the snapshot and all later ones use it. It takes no extra locks, and because it only reads, it can't get a serialisation error at this level.

If it's possible, I use a single statement instead, because one statement always has one snapshot.

There is a price: while the report runs, vacuum must keep every version that it could still need. For a report of some minutes that's fine. A long one I run on a replica.

### Q3. When exactly does a repeatable read transaction in Postgres fix its view of the data?

At its first query, not at `BEGIN`. Changes that others commit between `BEGIN` and that first statement are visible. After it, only my own changes appear.

It matters in two cases. In a test with two sessions, I have to run a small query in the first session before the second one writes, or I test nothing. And if a program opens the transaction early and then does something slow, the picture is younger than the author thinks.

### Q4. What is the difference between a non-repeatable read and a phantom?

Both happen when I read twice in one transaction. A non-repeatable read is about a row that I already had: the second time its values are different, or it's gone. A phantom is about a search: the second time new rows match my condition.

The difference is important for systems with locks. A lock on the rows I read prevents the first, but a row that doesn't exist yet can't be locked. MySQL therefore also locks the **gaps** between index entries.

In a system with snapshots both have the same cure. Postgres in repeatable read shows neither, because the whole picture is fixed, although the SQL standard would allow phantoms at that level. What stays possible there is write skew, and that isn't in the standard's list at all.

### Q5. Give an example of write skew and three ways to stop it.

A hospital wants at least one doctor on call. Two are. Both open the app, both transactions count two, and each removes its own doctor. They write different rows, so no lock and no update conflict shows up, and in the end nobody is on call. Repeatable read lets this pass.

First way: serializable. One of them gets error `40001`, runs again, sees the new count and stops.

Second: lock what the decision depends on. Both read the rows with `FOR UPDATE`, or lock the row of the ward. The second one waits and then counts correctly.

Third: change the model so that the conflict is on one row, for example a counter `on_call_count` in the ward with a check that it stays above zero.

I'd pick the lock for one clear rule, and serializable if there are many.

### Q6. How does serializable work in Postgres, and how is that different from MySQL?

Postgres lets everybody read a snapshot without waiting. It notes what each transaction read, by row, page or whole table. If it finds a dangerous pattern of "I read what you then changed", it cancels one with `40001`. Reads and writes don't block each other more than usual. The price is retries, some of them without a real conflict.

MySQL uses locks. In serializable, each plain read inside a transaction takes a shared lock on the rows and the gaps. Readers block writers, and two transactions that read and then want to write the same rows end in a deadlock.

So under load the first shows up as repeated work and the second as waiting. In both, the application must be ready to run a transaction again, and full scans make it worse.

### Q7. What is wrong with this retry code?

```python
def book(conn, room, start):
    free = is_free(conn, room, start)
    for _ in range(3):
        try:
            with conn.transaction():
                if free:
                    insert_booking(conn, room, start)
                    send_mail(room, start)
            return
        except SerializationFailure:
            pass
```

The read is outside the transaction. The decision `free` is made once and never again, so each retry works with the old answer. And since the transaction itself reads nothing, the database can't see the dependency and may not raise an error at all.

The mail goes out before the commit. If the commit fails, the customer has a confirmation without a booking, and with retries maybe two.

After three failures the function just returns, as if all were well. If the room isn't free, it returns the same way.

I'd move the read into the block, return a clear result, raise after the last try, wait a random moment between tries, and send the mail after the commit, best through an outbox table. A unique or exclusion constraint on the room and time should be there in any case.

### Q8. In read committed, your UPDATE waits for another transaction. What does it do when that one commits?

It takes the newest version of the row and checks my `WHERE` again on it. If the condition still holds, it calculates with the new values. So `SET on_hand = on_hand - 1 WHERE on_hand >= 1` is safe: the second buyer of the last piece gets zero rows back.

If the condition doesn't hold any more, the row is skipped without an error. That's why I always look at the number of changed rows.

There's a gap in this: the search isn't repeated. A row that starts to match only because of the other transaction isn't found. So a `DELETE` can report zero rows although one row matched before the wait and another one matches after it.

In repeatable read the same wait ends with error `40001` instead, because my snapshot can't include the change.

### Q9. How does repeatable read in MySQL surprise people who know Postgres?

A plain `SELECT` reads the snapshot, but `UPDATE`, `DELETE` and `SELECT ... FOR UPDATE` read the newest committed row. So in one transaction I can read 10, then read 5 with `FOR UPDATE`, without any error.

The consequence is the lost update. Two transactions read 10, each calculates in the application and writes, and the second one wins silently. Postgres stops the second with a serialisation error.

My rule for code that has to run on both: never carry a value from a plain read into a write. Either let the database calculate, or read with `FOR UPDATE` first.

### Q10. The log of your service says "commit ok", but the rows are missing. How can that be?

In Postgres my first suspect is a swallowed error. After any failed statement the transaction is aborted. If the code catches that exception and calls commit, the server answers `ROLLBACK` as its result and raises nothing. Many programs never look at that answer.

I'd search the database log for `current transaction is aborted` or for constraint errors at that time, and the code for an `except` that goes on.

The fix is to let the exception leave the transaction block, or to put a savepoint around the step that may fail.

Other suspects: a later job deleted the rows, or I'm reading from a replica that is behind.

### Q11. The connection breaks while your service waits for the answer to COMMIT. Was the order stored?

I can't know from the error. The server may have finished the commit and only the answer was lost, or the connection broke before the command arrived.

So a blind retry may create the order twice, and a message "failed, try again" may be wrong. I need a way to ask. The client sends an id that it made itself, an idempotency key, and the orders table has a unique constraint on it. Then I can repeat the whole transaction: if the first one went through, the insert hits the constraint and I return the existing order.

With `40001` it's different: there the server tells me for certain that nothing was stored.

> [!SENIOR]
> The same question comes back at every border between two systems: queue, payment provider, second database. A unique key that travels with the request answers all of them, and it costs one column.

### Q12. Your team argues about making serializable the default. What would you decide, and how?

I'd ask which rules break today. If they're about one row, atomic updates and constraints fix them. If we have many rules over several rows, as in bookings or accounting, serializable is attractive: each transaction has to be correct alone, and the database does the rest.

Before that, three conditions. All code that writes these tables must use it, scripts and admin tools too. Every transaction needs a retry, so the code has to be free of side effects. And the queries need good indexes, because scans cause false alarms.

I'd start with one part, for example the bookings, and measure the share of `40001` errors under real load. A few in a thousand are fine. If one hot row causes most of them, I handle that one with a lock. For the rest I'd stay with read committed.

### Q13. A finance export reads forty tables for three hours and must be consistent. How do you run it without hurting the shop?

Consistent means one snapshot for all queries: repeatable read, read only. On the primary that would be harmful. For three hours vacuum couldn't remove any row version that died in the meantime, and busy tables would swell.

So I look for another place. A physical replica works, but it has the same conflict in another form: either the replica cancels long queries when cleaning arrives, or it falls behind, or it sends feedback and the primary keeps the versions after all. One replica just for reports, allowed to lag for hours, is a common answer. A restored backup is even simpler, and it tests the backup.

In the long run I'd not export from live tables at all. Changes flow to a warehouse all day, and finance reads a closed day there.

## Problem solving

### Problem 1: Never more than eight people on a tour

A table `tour_booking(id, tour_id, people)`. A tour has eight places. The code reads `sum(people)`, compares, and inserts. On busy days there are tours with nine or ten. Give a solution in read committed and say why a `check` on the table isn't enough.

#### Solution

A `check` sees one row. The rule is about a sum over many. And `for update` on the existing bookings doesn't stop a new one: the transaction that waited gets the old rows, without the one that was inserted in the meantime. For the first booking of a tour there is nothing to lock at all.

Give the tour a row that everybody has to pass:

```sql
create table tour (
  id bigint primary key,
  places int not null default 8,
  booked int not null default 0,
  check (booked between 0 and places)
);

begin;
update tour
set booked = booked + 3
where id = 12
  and booked + 3 <= places
returning places - booked as left_over;
-- no row: full (or no such tour), roll back
insert into tour_booking (tour_id, people)
values (12, 3);
commit;
```

The `update` locks the row of the tour. A second booking waits, checks again, and sees the new number. The `check` guards against code that forgets the condition. A cancellation gives the places back in the same transaction as the delete. Before the switch, fill `booked` from the existing bookings and settle the tours that are already too full, or the `check` refuses them.

### Problem 2: Prove it with two sessions

A colleague says "in Postgres, `insert ... where not exists` can't create duplicates, it is one statement". Customer 7 has no order yet. Show with two terminals what happens.

#### Solution

```sql
insert into orders (id, customer_id, status, placed_at)
select 111, 7, 'new', now()
where not exists (
  select 1
  from orders
  where customer_id = 7
);
```

| | Session A | Session B |
| --- | --- | --- |
| 1 | `begin`, insert 111: `INSERT 0 1` | |
| 2 | | insert 112: `INSERT 0 1` |
| 3 | `commit` | |

Customer 7 has two orders. B's snapshot doesn't contain A's row, because A hasn't committed, and nothing makes B wait. One statement is atomic, but others run beside it.

The fix is a unique index on what must be unique. B's insert then waits for A: after A's commit it fails, or does nothing with `on conflict do nothing`, and after a rollback it goes through.

## Recap

- A transaction gives all or nothing. The isolation level decides what you see of others.
- Read committed takes a snapshot for each statement, repeatable read and serializable at the first query.
- After a wait, read committed checks the condition again on the new row. Rows that match only now are missed.
- Postgres stops a lost update in repeatable read with `40001`. MySQL doesn't.
- Write skew: same rows read, different rows written. Lock a common row or use serializable.
- Serializable in Postgres cancels, in MySQL it locks. Both need retries of the whole transaction.
- After an error, `commit` answers `ROLLBACK` without raising. Use savepoints for steps that may fail.
- A lost connection during commit leaves the result open. An idempotency key settles it.
