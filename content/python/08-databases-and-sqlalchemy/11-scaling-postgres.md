---
title: Scaling Postgres
summary: "The order in which to scale a Postgres database, from fixing queries to replicas, partitions and shards, and how to survive a lost server or a wrong DELETE."
level: senior
tags: [postgres, scaling, replication, partitioning, backups, sqlalchemy]
checked: 2026-12-23
---

## Overview

Adding more copies of your API is easy, because an API process keeps no data. The database is different: it holds the one true copy. So when traffic grows, the database is usually the first thing that hurts.

"How would you scale the database?" is a favourite senior question. A weak answer jumps to sharding. A strong answer asks **what** is overloaded, and starts with the cheapest fix.

Scaling also has a second meaning here: staying alive. This topic covers backups, point-in-time recovery and high availability too, because a fast database that loses data is worth nothing.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** SQLite on a phone has one user, and if it is slow you add an index. A server database has thousands of users at the same moment. The new limits are connections, locks, memory shared by everyone, and copies that are slightly out of date.

## How it works under the hood

### Find the bottleneck first

| Sign | Likely cause | First step |
| --- | --- | --- |
| CPU high | Slow or too many queries | Indexes, N+1, cache |
| Disk reads high | Data doesn't fit in memory | Indexes, more RAM |
| "Too many clients" | Connections | Pooler |
| CPU low, requests slow | Waiting for locks | Shorter transactions |
| Writes at the limit of the disk | Write volume | Batches, fewer indexes, faster disk |

Half of these have nothing to do with the size of the server.

### The order of steps

```mermaid
flowchart TD
  A["1. Fix queries and indexes"] --> B["2. Bigger server"]
  B --> C["3. Connection pooler"]
  C --> D["4. Cache hot reads"]
  D --> E["5. Read replicas"]
  E --> F["6. Partition or archive big tables"]
  F --> G["7. Split by service, or shard"]
```

Each step costs more complexity than the one before. The first three don't change your code. The last one changes everything. Most products never need step 7.

### Vertical first

**Vertical scaling** means a bigger machine. **Horizontal scaling** means more machines.

For a database, vertical is a very good first answer. You click, you restart once, and joins and transactions still work as before. One modern server can handle thousands of transactions per second and tables with hundreds of millions of rows, if the indexes are right.

The most useful resource is usually **memory**. If the rows and indexes in daily use fit in RAM, Postgres almost never waits for the disk.

The limits: machines end at some size, the price grows fast, and one machine is one point of failure.

### Connection poolers

Each Postgres connection is a separate operating system **process** with its own memory. The default limit is 100. Twenty API processes with a pool of 10 can already ask for 200.

A pooler such as **PgBouncer** sits between. It accepts thousands of client connections and shares a few dozen real ones. The details are covered in the Async SQLAlchemy and Connection Pools topic.

### Read replicas and lag

Postgres writes every change to a log first, the **WAL** (write-ahead log). A **replica** receives this log and replays it, so it is a full copy that you can read from.

```mermaid
flowchart LR
  A["API"] -->|writes| P[("Primary")]
  P -->|"WAL stream"| R1[("Replica 1")]
  P -->|"WAL stream"| R2[("Replica 2")]
  A -->|reads| R1
  A -->|reads| R2
```

Replicas help **reads only**. Every replica must replay every write, so they add no write capacity.

By default replication is **asynchronous**. The primary answers "committed" without waiting for the replica. The delay is called **replication lag**. It is normally milliseconds, but a big migration or a long query on the replica can make it minutes.

This gives the classic bug. A user saves a profile (primary), the app reloads it (replica), and the old name appears. The missing guarantee is called **read-your-writes**. Solutions:

- Read from the primary in the same request, and for a few seconds after a write.
- Return the new object from the `POST` or `PATCH`, so the client doesn't have to read again.
- Wait until the replica has replayed your write. Postgres 19 has a command for this, `WAIT FOR LSN`. An **LSN** is a position in the WAL.

### Partitioning

**Partitioning** splits one large table into smaller ones on the **same** server. The application still sees one table. Usually you split by time: one partition per month.

It brings two benefits:

- **Pruning.** A query with a date filter reads only the partitions that can match.
- **Cheap deletion.** Dropping an old partition takes milliseconds. Deleting 100 million rows takes hours and leaves dead rows behind.

The price: the partition key must be part of the primary key and of every unique constraint. Queries without the key look into every partition, so they get slower, not faster.

### Sharding

**Sharding** puts different rows on **different** servers, for example by customer. It is the only step here that adds write capacity without a limit.

You lose much of what makes a relational database pleasant: joins across shards, transactions across shards, unique constraints and foreign keys across shards. Each migration runs on every shard.

### Backups are not replicas

A replica copies everything within milliseconds, also a wrong `DELETE`. It protects you from a broken server, not from a human.

| Tool | Protects from | Loses at most |
| --- | --- | --- |
| Replica with failover | Dead server | About the lag |
| Nightly `pg_dump` | Mistakes | Up to a day |
| **PITR** | Mistakes, dead storage | Seconds to minutes |

**PITR**, point-in-time recovery, is a full base backup plus all WAL since then. You choose a moment, for example 14:31:50, one second before the mistake. Postgres restores the backup and replays the log up to there, on a **new** server.

Two words you should use: **RPO** (recovery point objective) is how much data you may lose. **RTO** (recovery time objective) is how long you may be down. They decide how much money you spend.

## Code examples

### Two engines: primary and replica

The clearest design is two session factories, and the code chooses one. Here both point to the same local database. The "replica" is only set to read-only, which is how a real one behaves:

```python
import os

from sqlalchemy import create_engine, func, select
from sqlalchemy.exc import InternalError
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker

url = os.environ["DATABASE_URL_SYNC"]
primary = create_engine(url, pool_pre_ping=True)
replica = create_engine(
    url,  # in production: the address of the replica
    pool_pre_ping=True,
    connect_args={"options": "-c default_transaction_read_only=on"},
)
PrimarySession = sessionmaker(primary)
ReplicaSession = sessionmaker(replica)


class Base(DeclarativeBase): ...


class Profile(Base):
    __tablename__ = "profiles"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str]


Base.metadata.drop_all(primary)
Base.metadata.create_all(primary)
```

A write through the wrong session fails with a clear error. That is what you want:

```python
with PrimarySession.begin() as s:
    s.add(Profile(id=1, name="Mina"))

with ReplicaSession() as s:
    print(s.scalar(select(func.count()).select_from(Profile)))
    s.add(Profile(id=2, name="Omar"))
    try:
        s.commit()
    except InternalError as e:
        print(e.orig)
```

```text
1
cannot execute INSERT in a read-only transaction
```

You will also see a `Session` subclass that overrides `get_bind()` and sends each `SELECT` to a replica automatically. It looks elegant, but it hides the lag. It is better when a developer decides: "this list may be two seconds old".

### Waiting for a replica to catch up

After the commit, ask the primary for its WAL position. A read on the replica is safe when the replica has replayed at least that far:

```python
from sqlalchemy import text

POSITION = text("SELECT pg_current_wal_lsn()")
CAUGHT_UP = text("SELECT pg_last_wal_replay_lsn() >= CAST(:lsn AS pg_lsn)")

with PrimarySession() as s:
    s.get(Profile, 1).name = "Mina K."
    s.commit()
    lsn = s.scalar(POSITION)  # keep it in the user's session or a cookie

with ReplicaSession() as s:
    fresh = s.scalar(CAUGHT_UP, {"lsn": lsn})  # False: use the primary instead
```

In a test with a replica delayed by one second, this answered `False` for about a second. It changed to `True` when the new row was visible.

### A table partitioned by month

The model declares the partition key. The partitions themselves are created with plain DDL, normally in a scheduled job that works some months ahead:

```python
import os
from datetime import UTC, datetime

from sqlalchemy import BigInteger, DateTime, Identity, create_engine, select, text
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column


class Base(DeclarativeBase): ...


class Event(Base):
    __tablename__ = "events"
    __table_args__ = {"postgresql_partition_by": "RANGE (created_at)"}

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), primary_key=True  # the key must include it
    )
    kind: Mapped[str]


engine = create_engine(os.environ["DATABASE_URL_SYNC"])
months = ["2026-10-01", "2026-11-01", "2026-12-01", "2027-01-01"]

with engine.begin() as conn:
    Base.metadata.drop_all(conn)
    Base.metadata.create_all(conn)
    for start, end in zip(months, months[1:]):
        name = f"events_{start[:7].replace('-', '_')}"
        conn.execute(text(
            f"CREATE TABLE {name} PARTITION OF events"
            f" FOR VALUES FROM ('{start}+00') TO ('{end}+00')"))
```

You insert and query `Event` as usual. Now look at which partitions two queries read:

```python
def plan(session, query):
    sql = query.compile(engine, compile_kwargs={"literal_binds": True})
    lines = session.scalars(text(f"EXPLAIN (COSTS OFF) {sql}"))
    return [line.split(" on ")[1].split()[0] for line in lines if "Scan" in line]


with Session(engine) as s:
    s.add_all(
        Event(created_at=datetime(2026, m, 15, tzinfo=UTC), kind="login")
        for m in (10, 11, 12)
    )
    s.commit()
    since = datetime(2026, 12, 1, tzinfo=UTC)
    print(plan(s, select(Event).where(Event.created_at >= since)))
    print(plan(s, select(Event).where(Event.kind == "login")))
```

```text
['events_2026_12']
['events_2026_10', 'events_2026_11', 'events_2026_12']
```

The first query was pruned to one partition. The second has no date, so it reads all of them.

Removing October is one fast step, without a `DELETE`:

```python
with engine.connect() as conn:
    conn = conn.execution_options(isolation_level="AUTOCOMMIT")
    conn.execute(text(
        "ALTER TABLE events DETACH PARTITION events_2026_10 CONCURRENTLY"))
    # export it to cheap storage here if the law or the business needs it
    conn.execute(text("DROP TABLE events_2026_10"))

with Session(engine) as s:
    print(len(s.scalars(select(Event)).all()))  # -> 2
```

### A materialised view for a heavy report

A **materialised view** stores the result of a query as a table. SQLAlchemy 2.1 can create one from a `select()`:

```python
import os

from sqlalchemy import (
    Column, CreateView, Index, Integer, MetaData, Table, create_engine,
    func, insert, select, text,
)

engine = create_engine(os.environ["DATABASE_URL_SYNC"])
meta = MetaData()
sales = Table("sales", meta, Column("shop_id", Integer), Column("amount", Integer))
totals = CreateView(
    select(sales.c.shop_id, func.sum(sales.c.amount).label("total"))
    .group_by(sales.c.shop_id),
    "shop_totals",
    materialized=True,
)
report = select(totals.table.c.total).where(totals.table.c.shop_id == 1)
row = {"shop_id": 1, "amount": 50}

with engine.begin() as conn:
    meta.create_all(conn)
    conn.execute(insert(sales), row)
    conn.execute(totals)
    Index("uq_shop_totals", totals.table.c.shop_id, unique=True).create(conn)
    conn.execute(insert(sales), row)
    print(conn.scalar(report))  # -> 50
    conn.execute(text("REFRESH MATERIALIZED VIEW CONCURRENTLY shop_totals"))
    print(conn.scalar(report))  # -> 100
```

It doesn't update itself. You refresh it on a schedule. `CONCURRENTLY` lets readers continue during the refresh, and it needs a unique index. Each refresh runs the whole query again.

### Why shards need a map, not a modulo

The simple way to choose a shard is `hash(customer) % number_of_shards`. Look at how many customers must move when you go from 4 to 5 servers:

```python
from zlib import crc32

customers = [f"customer-{n}" for n in range(10_000)]


def bucket(key: str, size: int) -> int:
    return crc32(key.encode()) % size  # stable, unlike Python's hash()


moved = sum(bucket(c, 4) != bucket(c, 5) for c in customers)
print(f"modulo: {moved / len(customers):.0%} move")

# 1,024 fixed buckets, and a small table that says which server has each one
owner = {b: b % 4 for b in range(1024)}
new_owner = {b: 4 if b % 5 == 0 else s for b, s in owner.items()}
moved = sum(owner[bucket(c, 1024)] != new_owner[bucket(c, 1024)] for c in customers)
print(f"bucket map: {moved / len(customers):.0%} move")
```

```text
modulo: 80% move
bucket map: 20% move
```

With the map, a customer's bucket never changes. You move whole buckets, one at a time.

## Pitfalls and interview traps

> [!TRAP]
> **"A replica is our backup."** A wrong `DELETE` arrives at the replica milliseconds later. You need PITR as well. And a backup that was never restored is only a hope: test it.

> [!TRAP]
> **Read, decide, write with a replica.** "Read the balance from the replica, then update on the primary" makes a decision on old data. Everything that leads to a write must read from the primary.

> [!TRAP]
> **Partitioning to make queries faster.** A good index finds one row in a table of a billion rows with a few page reads. Partitioning helps when queries filter by the key and when you delete old data. Without that, it only adds work.

> [!TRAP]
> **No partition for next month.** On the first of the month every insert fails with "no partition of relation found for row". Create partitions well ahead and alert when fewer than two are left.

> [!TRAP]
> **Adding replicas for a write problem.** Each replica replays all writes. If the primary is busy with inserts, five replicas are equally busy and you have saved nothing.

## Interview questions

### Q1. The database is slow and traffic is growing. What do you do first?

I measure before I change anything. I want to know which resource is at its limit: CPU, disk, connections or locks.

Then I look at `pg_stat_statements`, sorted by total time. Very often three to five queries cause most of the load. The usual findings are a missing index, an N+1 from lazy loading, or a list endpoint without a limit.

Fixing those can give ten times more room and costs a day. Only after that do I spend money: a larger server first, because it needs no code change.

Next are a cache for hot data that may be a little old, and read replicas. Partitioning and sharding come last, for a clear reason such as table size or write volume.

### Q2. How does a read replica work, and what can go wrong?

The primary writes each change to the WAL. The replica receives this stream and replays it. It accepts only reads.

The main problem is lag. Replication is asynchronous by default, so a replica can be milliseconds or, on a bad day, minutes behind. Users then don't see their own changes.

Second, a long report on the replica can conflict with the replay. Postgres then either waits, so the lag grows, or cancels the report with "conflict with recovery".

Third, if the primary dies, commits that weren't sent yet are lost.

So I use replicas for reads where a little age is fine: search, lists, reports. I measure lag, alert on it, and take a replica out of rotation when it falls too far behind.

### Q3. What is wrong with this code?

```python
@router.patch("/profile")
def update_profile(body: ProfileUpdate, user_id: CurrentUserId) -> ProfileOut:
    with PrimarySession.begin() as s:
        s.get(Profile, user_id).name = body.name
    with ReplicaSession() as s:
        return ProfileOut.model_validate(s.get(Profile, user_id))
```

It reads its own write from a replica. The second block runs a millisecond after the commit, so the replica may still have the old name. The user presses save and sees the old value. On a laptop with one database it always works, so tests don't find it.

The simple fix is to build the response in the first block, from the object I just changed. No second query is needed.

The same bug can come back between requests, when the app reloads the profile screen. For that I send this user to the primary for a few seconds after a write, with a short-lived key in Redis. Or I store the WAL position and check if the replica has reached it.

### Q4. Synchronous or asynchronous replication?

With asynchronous replication the primary commits without waiting. It is fast, but if the primary dies, the last few transactions may be gone.

With synchronous replication, `COMMIT` waits until a replica has stored the WAL. Then a failover loses nothing. The price is latency on each write, about one network round trip. And there is a new risk: if the only synchronous replica is down, writes stop. So you need at least two candidates.

I would choose synchronous inside one region for payments, and asynchronous for a feed or analytics. Postgres can also decide per transaction with `synchronous_commit`, so only the important writes pay.

Between regions I normally stay asynchronous, because 80 ms extra on every write is too much.

One detail: even a synchronous replica can be slightly behind for **reads**. Only `synchronous_commit = remote_apply` waits until the change is visible there.

### Q5. When would you partition a table, and how do you choose the key?

I partition when the table is very large **and** has a natural slice, normally time. Typical cases are events, logs, messages and measurements that we keep for a fixed period. The biggest benefit is deletion: dropping a partition instead of a huge `DELETE`.

The key must be in almost every query, or there is no pruning. It must also be in the primary key. So with monthly partitions on `created_at`, the database can't guarantee that `id` alone is unique.

For the size, I want tens of partitions, maybe a few hundred, and not thousands. Planning gets slower with many.

I would not do it for a table of 20 million rows. And I would decide early if I expect it, because changing a live table into a partitioned one means copying it.

### Q6. How is sharding different from partitioning?

Partitioning splits a table on one server. Postgres does it for me, and joins and transactions still work. It makes maintenance easier, but the CPU, memory and disk are still those of one machine.

Sharding splits the rows over several servers. It gives more write capacity and more storage. But now my application, or an extension such as Citus, must know where each row is.

Joins, unique constraints and transactions across servers are gone or expensive. Reports have to ask every shard. Moving data between shards is a project of its own.

So partitioning is maintenance, and sharding is architecture. People mix up the two words, so I first ask which one is meant.

### Q7. You must delete 500 million old rows from a live table. How?

Not with one `DELETE`. It would run for hours, write a huge amount of WAL, make the replicas lag, and leave 500 million dead rows for vacuum.

If the table is partitioned by time, I detach and drop the old partitions. Done in seconds.

If not, I ask how much stays. If only 10% stays, I create a new table with the rows to keep, copy the new changes too, and swap the names in a short transaction.

If most rows stay, I delete in batches of a few thousand by primary key, with a commit and a pause after each one, and watch the lag. This can run for days, which is fine.

Afterwards the file doesn't get smaller by itself. The free space is used again for new rows. To give it back to the disk without blocking, there is `pg_repack`, or `REPACK (CONCURRENTLY)` in Postgres 19.

Then I set up partitions, so nobody has to do this again.

### Q8. A dashboard query takes 8 seconds. Cache, materialised view or summary table?

First I check whether an index makes it fast enough. If it really must read millions of rows, I store the result somewhere.

**Redis cache**: simplest for a few fixed queries. The first user after expiry still waits 8 seconds, unless a job fills it.

**Materialised view**: good when people filter and sort the result, because it is a table with indexes. It is as old as the last refresh, and each refresh runs all 8 seconds of work again.

**Summary table**: for example, one row per shop and day, updated by a job or in the same transaction as the sale. It is the most work, and it is cheap to update because only the new part is calculated.

I ask the business how old the numbers may be. "Ten minutes" makes a materialised view an easy choice. I run the refresh on the primary, because a replica is read-only, and let the dashboard read from a replica.

### Q9. Someone ran DELETE without a WHERE on production. What do you do?

First, stop the damage: stop the job or the service that depends on the table, so it doesn't make decisions with missing data. I note the exact time, and I tell the team.

Replicas don't help, because they have deleted the rows as well.

I use point-in-time recovery to create a **new** server with the state just before the `DELETE`. I don't overwrite production, because other tables received good data since then. From the copy I export the lost rows and insert them again, and I check foreign keys and rows that were changed in between.

After that comes a postmortem without blame. Why could a person do this by hand? The usual results are read-only access by default, reviewed scripts for changes, and a restore exercise every quarter.

> [!SENIOR]
> Give RPO and RTO in numbers: "WAL is archived continuously, so we lose at most a minute or so, and our last exercise took 40 minutes for 300 GB." Numbers show you have actually restored a backup.

### Q10. The primary server dies. What happens, and what must your Python code do?

With high availability, a tool notices the failure, promotes a replica to primary, and moves the address. That can be Patroni, or the managed service. It usually takes from some seconds to two minutes.

During that time writes fail, and all open connections break. Three things matter in my code.

`pool_pre_ping=True` tests a connection before use, so dead ones from the pool are replaced. Without it, each old connection gives one error to a user.

Connect timeouts must be short, or all workers hang and the API can't even answer health checks.

Retries are only for operations that are safe to repeat. If the connection breaks during `COMMIT`, I don't know whether it was saved. An idempotency key solves that.

The database tool must also prevent **split brain**, where two servers both think they are the primary. That is a reason to use a proven tool and not a script.

### Q11. How do you choose a shard key, and what do you try before sharding?

Before sharding I try a larger server, fewer indexes, batch inserts, and moving events out of the main database. Then I give one heavy module its own database. That is easier than sharding, because the border follows the business.

If we still have to, the key decides everything. It must be in nearly every query, so that a request goes to one shard. It must spread the load evenly. And data that belongs together must stay together.

For business software, the tenant id is the natural choice: all data of one company is on one shard, and joins inside it still work. The risk is one giant customer, who may need a shard alone. Time is a bad key: all new writes go to the newest shard.

I would use many logical buckets with a map to servers, and ids that are unique everywhere, such as UUIDv7.

> [!SENIOR]
> Name the point of no return: once data is split, going back is another big migration. Say which number would trigger the decision, for example "when the primary's write load passes 60% on the largest reasonable server".

### Q12. How do you upgrade Postgres to a new major version with little downtime?

A minor update is only a restart. A major version changes the internal files, so the data has to be converted. I know three ways.

**Dump and restore** is the simplest, but the downtime grows with the size of the data.

**`pg_upgrade`** converts the server in place. With its link mode it takes minutes even for a big database, because the table files are not copied. Going back is hard once the new server has started, so I take a backup first.

**Logical replication** has the shortest pause. A new server with the new version copies the data and then follows the changes. When it has caught up, I stop writes for some seconds and switch the address. The work is in the details: tables need a primary key, schema changes are not copied, and before version 19 sequences are not either.

If ten minutes at night are fine, I choose `pg_upgrade`. In each case I rehearse on a copy, with real queries.

### Q13. Managed, serverless or your own Postgres server?

For most teams I choose **managed**, such as Amazon RDS or Cloud SQL. Backups, PITR, patches and failover are exactly the work that is boring until it goes wrong. It costs more than a virtual machine, but less than an engineer's time.

**Serverless** Postgres, such as Neon, separates storage from compute. It can scale down to zero, and it can make a copy of the database, a branch, in seconds. That is great for test environments and for uneven traffic. I check three things: the first request after a pause is slow, connections go through a pooler with its rules, and steady heavy load can cost more than a fixed server.

**Self-hosted** makes sense with a strong operations team, special extensions or strict rules on where data lives.

In every case I ask how we would leave again. `pg_dump` and logical replication make that possible.

### Q14. When would you choose another database instead of Postgres?

I start with Postgres and need a reason to add something. It covers more than people think: JSON with `jsonb`, full-text search, simple queues with `SKIP LOCKED`, and vectors for AI search with the `pgvector` extension.

Good reasons to add another system:

- **Analytics** over billions of rows: a column store such as ClickHouse or BigQuery.
- **Search** with ranking, typing mistakes and facets: Elasticsearch or OpenSearch.
- **Very high write volume with simple key lookups**: DynamoDB or Cassandra.
- **Short-lived data** such as sessions and counters: Redis.

Postgres usually stays the source of truth, and the other system gets a copy that I can rebuild.

Each new database has a price: backups, monitoring, upgrades, on-call knowledge, and keeping two copies in agreement. "It scales better" isn't enough. I want the query and the number that Postgres can't handle.

## Problem solving

### Problem 1: Choose the next step

For each case, name one next step and one thing you would **not** do.

1. CPU is at 90%. One query makes 70% of the total time and reads 2 million rows to return 20.
2. Every Monday at 09:00: "sorry, too many clients already". CPU is at 20%.
3. An audit table grows by 200 GB per month. Only the last 90 days are read. Backups now take 9 hours.
4. The product catalogue is read 8,000 times per second and changes five times a day.
5. The API is fast, but between 02:00 and 03:00 the finance export slows down everything.

#### Solution

1. Add an index that fits the filter and the order. Not a replica: the same bad query would then burn a second server.
2. Add a pooler, and calculate the pool sizes of all processes. Not a higher `max_connections` alone: each process costs memory, and the next peak brings it back.
3. Partition by month and drop or export old partitions. Not sharding: there is no write problem, only old data.
4. Cache it, in Redis or with HTTP caching, and clear it on change. Not partitioning: the data is small.
5. Run the export on a replica, with a longer `max_standby_streaming_delay` there, so it isn't cancelled. Not a bigger primary for one hour per day.

In an interview, say the signal that made you choose. "CPU is low, so it isn't the queries" is worth more than the name of the tool.

### Problem 2: Pin a user to the primary after a write

Write a small class that chooses the session factory. After a write, the same user reads from the primary for 5 seconds. All other users read from the replica. How does it work with several API processes?

#### Solution

The clock is a parameter, so that a test doesn't need to sleep:

```python
import time
from collections.abc import Callable


class ReadRouter:
    def __init__(self, primary, replica, seconds: float = 5.0,
                 clock: Callable[[], float] = time.monotonic):
        self.primary, self.replica = primary, replica
        self.seconds, self.clock = seconds, clock
        self._pinned_until: dict[int, float] = {}

    def wrote(self, user_id: int) -> None:
        self._pinned_until[user_id] = self.clock() + self.seconds

    def for_read(self, user_id: int):
        if self._pinned_until.get(user_id, 0.0) > self.clock():
            return self.primary
        self._pinned_until.pop(user_id, None)
        return self.replica


now = 100.0
router = ReadRouter("primary", "replica", clock=lambda: now)
router.wrote(7)
print(router.for_read(7), router.for_read(8))  # -> primary replica
now = 105.1
print(router.for_read(7))  # -> replica
```

The dictionary lives in one process. With several workers, the next request may reach another one that knows nothing about the write. So the pin must be shared: in Redis, `SET pin:7 1 EX 5`, and a read checks if the key exists. A signed cookie works too, without a server.

Five seconds is a guess about the lag. If the lag can be longer, compare WAL positions instead. And if Redis is down, read from the primary: slower, but correct.

## Recap

- Measure first. Most "scaling" problems are a missing index, an N+1 or too many connections.
- Order: queries, bigger server, pooler, cache, replicas, partitions, and shards last.
- Replicas add read capacity, not write capacity, and they are always a little behind.
- Anything that leads to a write, or reads a user's own change, goes to the primary.
- Partition by time for pruning and cheap deletion. The key must be in the primary key and in the queries.
- Sharding splits rows over servers. Choose the key well, and use a bucket map, not a modulo.
- A replica is not a backup. Use PITR, know your RPO and RTO, and practise a restore.
- For failover: `pool_pre_ping`, short timeouts, and retries only with idempotency.
- Postgres first. Add another database when you can name the query that Postgres can't handle.
