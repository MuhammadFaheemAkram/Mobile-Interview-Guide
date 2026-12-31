---
title: Locks and Deadlocks
summary: "Who waits for whom and why: row and table locks, the queue behind a migration, a real deadlock read from the log, job queues with SKIP LOCKED, and advisory locks."
level: senior
tags: [postgres, mysql, locks, deadlocks, queues]
checked: 2026-12-30
---

## Overview

A shop takes stock for a paid basket, one `update` for each product. On a busy evening, a payment fails, and the Postgres log says this:

```text
ERROR:  deadlock detected
DETAIL: Process 238 waits for ShareLock on transaction 61943;
        blocked by process 237.
        Process 237 waits for ShareLock on transaction 61944;
        blocked by process 238.
        Process 238: update stock set on_hand = on_hand - $1
        where product_id = $2
        Process 237: update stock set on_hand = on_hand - $1
        where product_id = $2
```

"It's the same statement twice," says the developer. "How can a statement deadlock with itself?"

The log shows only what each session was **waiting for** at the end. It doesn't show what each one already **held**. Basket one had taken the tent and wanted a head torch. Basket two had taken the head torch and wanted the tent. The values are hidden behind `$2`.

A **lock** is a note in the database that says "I'm working on this, wait". Most of the time you never see one: a statement takes it, the transaction ends, it's gone. You notice locks when something hangs or when a deadlock fails.

Interviewers ask for a queue that hands each job to one worker, for a deadlock and its cure, and why a migration of five milliseconds can stop a whole site. The Python track shows the calls from SQLAlchemy. Here you learn to see locks, count them and read the log.

## How it works under the hood

### Two families

**Row locks** are taken by statements that change or reserve rows. **Table locks** are taken by every statement, even a `select`, so that nobody drops the table under it. Both are held **until the transaction ends**. There is no `unlock` for them.

A row lock in Postgres is written into the row itself, not into a list in memory. I updated 5,000 rows in one transaction, and `pg_locks` held five entries. So Postgres never turns many row locks into one table lock. SQL Server does, at about 5,000 locks on one table in one statement, and then other users can wait for rows that nobody touched. Its newer optimized locking, always on in Azure SQL, mostly avoids that.

### Table locks: only a few pairs matter

There are eight table locks. Five of them cover nearly every conversation:

| Lock | Taken by | Stops |
| --- | --- | --- |
| Access share | `select` | Only access exclusive |
| Row exclusive | `insert`, `update`, `delete` | Plain index builds, schema changes |
| Share update exclusive | `vacuum`, `create index concurrently` | Itself, plain index builds, schema changes |
| Share | `create index` | All writes |
| Access exclusive | Most `alter table`, `drop`, `truncate` | Everything, reads too |

Two sessions with row exclusive locks don't disturb each other. They meet only if they want the same row.

### Row locks: four strengths

The strength decides what another session may still do with the row. A plain `select` is never stopped.

| Lock | Taken by | Others can't |
| --- | --- | --- |
| For key share | The foreign key check of an insert | Delete the row or change its key |
| For share | By hand, rare | Change it at all |
| For no key update | A normal `update` | Change it, or take `for share` |
| For update | `delete`, a change of the key, or by hand | Take any lock on it |

This matters for foreign keys. If you insert an order for customer 7, Postgres locks that customer lightly, so that nobody deletes them in the meantime. A normal update of the customer still works beside it. But `select ... for update` on the customer blocks the insert:

| | Session A | Session B |
| --- | --- | --- |
| 1 | customer 7, `for update` | |
| 2 | | `insert` an order for 7, waits |
| 3 | `commit` | `INSERT 0 1` |

With `for no key update` in step 1, B doesn't wait. It's the better default if you want to change the parent and not delete it.

### The queue behind a waiting lock

Locks are given out in order of arrival. That sounds fair, and it is why a tiny migration can stop a site:

| | Session A | Session B | Session C |
| --- | --- | --- | --- |
| 1 | `begin`, reads `orders` | | |
| 2 | | `alter table`, waits | |
| 3 | | | `select`, waits |
| 4 | `commit` | done | done |

C only wants to read, and A's lock would allow it. But B stands in the queue before C, and B's lock doesn't fit with reading. So every new query on `orders` lines up behind the `alter`, although the `alter` itself would need a few milliseconds.

The real problem is A: a report, or a session that somebody left open. The cure is to make B give up early:

```sql
set lock_timeout = '2s';
alter table orders
add column gift_note text;
```

After two seconds it fails with SQLSTATE `55P03`, the queue moves on, and the script tries again later. The Safe Schema Changes topic lists what each kind of change locks.

### How a deadlock forms and ends

```mermaid
sequenceDiagram
  participant A as Basket 1
  participant DB as Postgres
  participant B as Basket 2
  A->>DB: take tent, ok
  B->>DB: take torch, ok
  A->>DB: take torch, waits
  B->>DB: take tent, waits
  Note over DB: after 1 second: a circle
  DB-->>A: error 40P01
  DB-->>B: tent, ok
```

A session that waits longer than `deadlock_timeout`, one second by default, starts a search: who blocks me, who blocks them, do I come back to myself? If yes, it cancels itself. Usually that is the one that has waited longer, but don't build on it.

The victim's whole transaction is rolled back, and the other one goes on. No data is damaged. The user of the victim sees an error, unless your code tries again.

### MySQL locks the index, and the gaps

InnoDB puts its locks on **index entries**. Three things follow, all run on MySQL 8.4 in its default level, repeatable read:

- **No index, everything locked.** `update pay set amount = 1 where amount = 300` changes one row, but there's no index on `amount`. A session that wanted a completely different row by its primary key had to wait.
- **Gap locks.** `select ... where order_id = 107 for update` found nothing and still locked the gap between the neighbours 105 and 109. An insert with order id 106 waited. In Postgres the same statement locks nothing.
- **Deadlock through a gap.** Two sessions run that empty `select` first and then both insert 107. Both gap locks are allowed at the same time, but each insert waits for the other's gap. One gets error 1213.

MySQL finds deadlocks at once, without a waiting time. A normal lock wait gives up after 50 seconds, and then only that one statement is undone, not the transaction.

## In practice

### Who blocks whom, right now

```sql
select
  pid,
  pg_blocking_pids(pid) as blocked_by,
  state,
  wait_event_type as waits_for,
  now() - xact_start as open_for,
  left(query, 60) as query
from pg_stat_activity
where cardinality(pg_blocking_pids(pid)) > 0
  or state = 'idle in transaction'
order by xact_start;
```

This is its answer for the migration from above, without the last two columns:

```text
 pid | blocked_by | state               | waits_for
 716 | {}         | idle in transaction | Client
 717 | {716}      | active              | Lock
 718 | {717}      | active              | Lock
```

Read it from the end of the chain. 718 waits for 717, which waits for 716, and 716 waits for nobody in the database: it waits for its application. Its `query` column shows the **last** statement, a harmless `select`, not the cause.

`pg_cancel_backend(pid)` stops a running statement. An idle session has none, so there it answers `true` and changes nothing. You need `pg_terminate_backend(pid)`, which closes the connection.

The log tells the same story later. `log_lock_waits` writes a line for each wait over one second. It's on by default since Postgres 19, before that switch it on yourself:

```text
LOG:  process 718 still waiting for AccessShareLock
      on relation 16409 ... after 1000.160 ms
DETAIL: Process holding the lock: 716.
        Wait queue: 717, 718.
```

### Reading the deadlock log

Go through it in this order:

1. **The two last statements** tell you the tables.
2. **"waits for ShareLock on transaction"** means a row lock: the session waits for another transaction to end. "On relation" would mean a table lock.
3. **`CONTEXT`** names the row by its address: `while updating tuple (0,44) in relation "stock"`.
4. **What did each one hold?** That isn't in the log. Find it in the code: which statements ran earlier in that transaction?

Step 4 is easier with the values. `log_parameter_max_length_on_error = 200` adds them, but only for the session that got the error:

```text
unnamed portal with parameters: $1 = '2', $2 = '5'
```

Think of personal data before you switch that on, since e-mail addresses are parameters too.

### The cure: the same order for everybody

If all baskets take their products in the order of the id, no circle can close. Lock first, sorted, then change:

```sql
begin;

select product_id, on_hand
from stock
where product_id in (5, 3)
order by product_id
for update;

update stock
set on_hand = on_hand - 1
where product_id = 5;

update stock
set on_hand = on_hand - 2
where product_id = 3;

commit;
```

The second basket now waits at the first product, holding nothing. I let two threads fight over two rows, a hundred transactions each, in opposite order:

| | Deadlocks | Time |
| --- | --- | --- |
| Two updates, opposite order | 57 of 200 | 57 s |
| Sorted `for update` first | 0 of 200 | 0.4 s |

The time is the better argument than the count: each deadlock holds two sessions for a full second before anybody notices.

The same happens in one statement. An upsert with many rows locks them in the order in which they come. Two batches with the same products in opposite order did deadlock in my test, and with sorted input they didn't:

```sql
insert into views (product_id, n)
select p, count(*)
from unnest($1::bigint[]) as p
group by p
order by p
on conflict (product_id) do update
set n = views.n + excluded.n;
```

The `group by` is needed for another reason: if a product comes twice in the batch, the upsert fails with SQLSTATE `21000`.

### A job queue in one table

Many workers want the next job, and each job must go to one of them. With a plain `for update` they all wait for the same first row. `skip locked` says: if somebody has it, take the next one.

```sql
update job
set state = 'running',
  attempts = attempts + 1,
  locked_until = now() + interval '5 minutes'
where id = (
  select id
  from job
  where state = 'ready'
    or (state = 'running' and locked_until < now())
  order by id
  limit 1
  for update skip locked
)
returning id, order_id, attempts;
```

The statement commits at once, so no lock is held while the work runs. `locked_until` is a **lease**: if the worker dies, the job becomes free after five minutes. The worker finishes with its own attempt number, so a slow worker whose lease ran out can't close a job that somebody else has taken over:

```sql
update job
set state = 'done'
where id = 1
  and state = 'running'
  and attempts = 1;
```

Zero rows means "it isn't yours any more". The work itself can still happen twice, so it must be safe to repeat.

For jobs of some milliseconds you can keep the row locked during the work, and no lease is needed. I gave four workers 200 jobs of 20 ms each, in that style: 5.2 seconds with plain `for update`, 1.3 with `skip locked`. Without it, four workers were as fast as one.

MySQL has `skip locked` too, but no `returning`, and it refuses the subquery on the same table. There you `select` first and `update` second, in one transaction.

### Don't wait, or not for long

| Setting | What it limits | Error |
| --- | --- | --- |
| `for update nowait` | Any wait for the row | `55P03` |
| `lock_timeout` | Each wait for a lock | `55P03` |
| `statement_timeout` | The whole statement | `57014` |
| `idle_in_transaction_session_timeout` | Doing nothing with an open transaction | `25P03`, connection closed |

All timeouts are off by default. Set them for each role: short for the API, longer for reports, and a small `lock_timeout` for whoever runs migrations.

### Advisory locks

Sometimes the thing to protect isn't a row: "only one server runs the stock export". An **advisory lock** is a lock on a number that you choose. The database keeps it, but it protects only code that asks for it.

```sql
begin;
select pg_try_advisory_xact_lock(
  hashtextextended('stock-export', 0)
);
-- false: somebody else is on it, stop here
-- true: do the work, the lock ends with commit
commit;
```

Take the variant with `xact`. The other one, `pg_advisory_lock`, belongs to the connection: in a test, the lock was still there after `commit`. With a connection pool it stays on a connection that somebody else gets next.

## Pitfalls and interview traps

> [!TRAP]
> **`for update` on a row that isn't there.** In Postgres it locks nothing, so two requests can both insert. A unique constraint solves it. In MySQL it locks a gap and can end in a deadlock.

> [!TRAP]
> **Reading the deadlock log as "these two statements are the problem".** They are the last step. The cause is the order of all statements in both transactions.

> [!TRAP]
> **Raising `deadlock_timeout` against deadlocks.** It only makes everybody wait longer before the same error. Lowering it costs CPU for searches and cures nothing either.

> [!TRAP]
> **A `skip locked` query for a report.** It leaves out rows without saying so. It's right for "give me any free one" and wrong for sums.

> [!TRAP]
> **Killing the sessions that wait.** Most of them are victims, and new ones take their place. Find the one with an empty `blocked_by`. The exception is a migration in the middle: cancel it, and everybody behind it runs again.

## Interview questions

### Q1. Which locks does a plain UPDATE take, and what do they stop?

On the table it takes a row exclusive lock. That lets other reads and writes through and stops schema changes and a plain `CREATE INDEX`.

On each row that it changes it takes a row lock. If I don't change a key column, that is the kind called `FOR NO KEY UPDATE`: other sessions can't change the row, but they can read it, and they can insert child rows that point to it.

Both locks stay until the transaction ends, not until the statement ends. So the order of statements matters: the update of a hot row, such as a counter, belongs right before the commit.

Readers are never stopped by it, because they see the old version of the row.

### Q2. Someone locks a customer with SELECT FOR UPDATE, and suddenly new orders for that customer hang. Why?

Inserting an order checks the foreign key. For that, Postgres takes a light lock on the customer row, `FOR KEY SHARE`, so that nobody deletes the customer before the insert commits.

`FOR UPDATE` is the strongest row lock. It says "I may delete this row or change its key", so it doesn't go together with the light one. The insert waits until the other transaction ends.

If the code only wants to change normal columns, `FOR NO KEY UPDATE` is enough. It still keeps other writers away, but lets the foreign key check through. In SQLAlchemy that is `with_for_update(key_share=True)`.

I'd also ask why the lock is held so long that people notice. Often there's a call to another service inside the transaction.

### Q3. What is a deadlock, and what does the database do about it?

Two or more transactions wait for each other in a circle. The first holds row 1 and wants row 2, the second holds row 2 and wants row 1. Waiting longer won't help.

Postgres lets a session wait for one second, then it searches for a circle. If it finds one, the session that searched is cancelled with SQLSTATE `40P01`, and its transaction is rolled back. The other one continues. MySQL checks immediately and picks a victim that has changed little.

The application should run the failed transaction again from the start. To avoid the situation, all code takes its rows in the same order, usually by primary key, and touches few rows for a short time.

A deadlock isn't data damage. But each one costs a second of waiting, and many of them are a sign that the write paths need order.

### Q4. A deadlock report shows two sessions with the same UPDATE on the same table. How can that be?

The report shows the statement each session was waiting in, and not what it had done before. Both transactions run the same statement several times with different ids. The first changed product 3 and then wants 5. The second changed 5 and then wants 3.

So I look at the code around it: a loop over the items of a basket, in the order in which the customer added them. That order is different in each basket.

The fix is to sort by id before the loop, or to lock all rows with one `SELECT ... ORDER BY id FOR UPDATE` first. Then the second transaction waits at its first row and holds nothing.

If I can't see it from the code, I switch on the logging of parameters for errors. Then the log shows at least the ids of the cancelled statement, and the address of the row.

### Q5. A migration adds one nullable column. In staging it took 5 ms, in production the site was down for four minutes. What happened?

Adding such a column is a change in the catalog, so the work itself is short. But it needs an access exclusive lock on the table. In production a transaction was open that had read the table, for example a long report. The `ALTER` had to wait for it.

The damage came from the queue. Every new query on that table stood behind the waiting `ALTER`, plain reads too. After a moment all connections of the pool were waiting.

I'd set `lock_timeout` to one or two seconds for migrations and try again in a loop, with a pause. Then a blocked migration fails quietly and the site doesn't notice. Before starting I look for long transactions. And I'd set a limit for idle transactions, because usually it's one of those.

### Q6. How do you build a job queue in Postgres so that no job goes to two workers?

A table with a state, and an index on the open jobs. A worker takes the next one with `SELECT ... FOR UPDATE SKIP LOCKED LIMIT 1` inside an `UPDATE` that sets it to running and returns it. `SKIP LOCKED` makes workers pass over rows that others hold, so they don't wait for each other.

I commit right away and don't keep the transaction open during the work. In return the job needs a lease: a time until which it belongs to the worker. If the worker dies, another one takes it later. When it finishes, it checks that the job is still its own, for example by the number of the attempt.

That gives "at least once". A job can run twice, if a worker is slow and loses its lease. So the job itself must be safe to repeat.

I also add a maximum of attempts, and I watch the age of the oldest open job.

### Q7. What is wrong with this worker?

```python
while True:
    with conn.transaction():
        job = conn.execute(
            "select id, video from job where state = 'ready'"
            " order by id limit 1 for update skip locked"
        ).fetchone()
        convert_video(job[1])  # takes about ten minutes
        conn.execute(
            "update job set state = 'done' where id = %s", [job[0]]
        )
```

The transaction stays open for ten minutes. The row lock is fine, since others skip it. But the open transaction keeps a connection, and vacuum can't remove rows that died since it started, in the whole database. The queue table itself suffers most, because it changes all the time.

If the connection breaks after nine minutes, everything starts again, and nothing counts the attempts. One broken video can come back for ever.

When the queue is empty, `job` is `None` and the worker crashes. After fixing that, it would ask the database in a tight loop.

I'd claim the job in a short transaction, with an attempt counter and a lease. Then convert without a transaction and extend the lease now and then. Then mark it as done in a second short transaction. If there's no job, sleep a little or use `LISTEN` and `NOTIFY`.

### Q8. When do you use an advisory lock, and what can go wrong with it?

When the thing that must not happen twice isn't a row. "Only one server runs the nightly export" is the usual one. I turn a name into a number with a hash function and try to take that lock. Who gets `false` stops.

Two things go wrong. It protects only the code that asks for it, so a second script without the lock changes the data all the same. And there are two kinds. The one for the session stays after the commit, until it's released or the connection closes. With a pool the connection goes back with the lock still on it, and nobody knows who holds it. In PgBouncer's transaction mode it doesn't work, because the next transaction may run on another connection. So I use the one that ends with the transaction.

That means the transaction is open as long as the work runs. For long work I'd take a lease in a table instead, a row with a name and an expiry time.

### Q9. SELECT FOR UPDATE finds no row. Is anything locked?

In Postgres, no. There's no row, so there's no place for the lock. Two transactions can both ask for a booking on Friday at 10, both find nothing, and both insert. A unique or exclusion constraint has to decide, or both must lock something that exists, such as the row of the room.

In MySQL with its default level, yes. InnoDB locks the gap in the index where the row would be, so nobody can insert there. That looks like protection. But two sessions may both hold the same gap, and when both insert, each waits for the other: a deadlock, and one has to repeat.

So for "insert if it isn't there yet" I use a constraint in both systems, with `ON CONFLICT` in Postgres and `ON DUPLICATE KEY UPDATE` in MySQL.

### Q10. It is 3 am, the API answers with timeouts, and the database has almost no CPU load. What do you do?

No CPU and many active sessions means waiting, and the first suspect is a lock. I list the sessions in `pg_stat_activity` with `pg_blocking_pids`. Many wait, and their chains lead to one process that waits for nobody.

Before I touch it, I write down what it is: user, application, start of the transaction, last query. If it's idle in a transaction, cancelling does nothing, so I terminate the connection. If it's a migration, I cancel it. If it's an important job, I weigh it against the outage, but the shop usually wins.

Then I check that the queue is really gone and that the same thing doesn't come back in a minute.

> [!SENIOR]
> In the morning I'd fix the class of problem, not the one session: `idle_in_transaction_session_timeout` for the application's role, `lock_timeout` for the migration role, lock waits in the log, and an alert on "sessions waiting for a lock for more than 10 seconds". That alert comes minutes before the API's.

### Q11. Since the last release you have 300 deadlocks a day instead of two. How do you find the reason?

First I take the reports from the log and group them by the pair of statements. Usually one or two pairs make nearly all of them. That tells me the tables.

Then I compare with the release: which transaction is new, or does something in another order now? Typical reasons are a new batch job that updates the same rows as the API in a different order, a bulk upsert without sorting, or an extra `FOR UPDATE` on a parent row after a child was inserted. I write down for each of the two transactions which rows it locks, in order.

The fix is one order for both, or shorter transactions, or a batch that works in small sorted pieces.

Until that is live, a retry on `40P01` keeps users from seeing it. I'd not stop there: each deadlock costs a second, and under load the retries make more of them.

### Q12. When is a table with SKIP LOCKED enough, and when do you want a real message broker?

A table is enough for a long time, and it has one advantage that no broker gives: the job is written in the same transaction as the order. Either both exist or none.

It's right when the rate is moderate, there is one kind of consumer, and the team already runs Postgres. I can look at the queue with a query and repair it with an update.

It gets uncomfortable when many consumers want the same event, when history must be replayed, or when the rate gets so high that the table is always busy with its own rubbish. Every job is several row versions, so vacuum has to keep up, and one long transaction slows the queue down.

Then I'd use a broker, and still write the event into an outbox table first. I'd measure before moving: often the real problem is a missing index on the open jobs.

## Problem solving

### Problem 1: Take a whole basket or nothing

A basket has product 5 once and product 3 twice. On the shelf there are 10 and 1. Write the statements so that no deadlock is possible between baskets, and nothing is taken if one product is short.

#### Solution

Lock in a fixed order, then change all rows with one statement:

```sql
begin;

select product_id, on_hand
from stock
where product_id in (5, 3)
order by product_id
for update;

update stock s
set on_hand = s.on_hand - b.qty
from (
  values (5, 1), (3, 2)
) as b (product_id, qty)
where s.product_id = b.product_id
  and s.on_hand >= b.qty
returning s.product_id, s.on_hand;
```

```text
 product_id | on_hand
          5 |       9
```

One row came back, and the basket has two products. So the application rolls back, and product 5 has its 10 again. The first `select` has already shown the reason: product 3 has 1 on the shelf.

Two details. The basket must hold each product once: with two lines for the same product, `update ... from` uses only one of them, so add them up first. And a `check (on_hand >= 0)` stays in the table for all the code that forgets this.

### Problem 2: Who is the culprit?

You get this list. What happened, which session do you end, and what do you change tomorrow?

```text
 pid | blocked_by | state               | last query
 410 | {}         | idle in transaction | select ... stock
 415 | {410}      | active              | alter table stock ...
 416 | {415}      | active              | select ... stock
 417 | {415}      | active              | update stock ...
 418 | {415}      | active              | select ... stock
```

#### Solution

410 read the table and left its transaction open. 415 is a migration that needs the table alone. 416, 417 and 418 are normal traffic, which waits behind the migration and not behind 410.

The quickest way to free the users is to **cancel 415**. The queue is gone at once, since the lock of 410 allows reads and writes. Ending 410 also works, but then the migration runs in the middle of the evening, and you may destroy the work of somebody you don't know.

Then look at 410 in peace: which application, how long open, who owns it?

Tomorrow: `lock_timeout` for migrations with a retry, a timeout for idle transactions, and a check in the deploy script that stops if a transaction is older than a minute.

## Recap

- Locks end with the transaction. Keep transactions short and put the hot row last.
- Only access exclusive stops a plain `select`, but a waiting one stops everybody behind it. Use `lock_timeout`.
- A foreign key check locks the parent lightly. `for update` on the parent blocks inserts of children, `for no key update` doesn't.
- A deadlock report shows what each session waited for, not what it held.
- The cure for deadlocks is one order for all, by primary key, in batches too. Retry on `40P01`.
- `skip locked` plus a lease makes a job queue. The work must be safe to repeat.
- MySQL locks index entries and gaps: a missing index locks the table, an empty `for update` blocks inserts.
- In a chain of waiting sessions, look for the one that waits for nobody.
- Advisory locks: the `xact` kind, and only for code that asks for them.
