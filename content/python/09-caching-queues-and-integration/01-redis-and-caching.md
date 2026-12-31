---
title: Redis and Caching
summary: "How to put Redis in front of Postgres, keep the copy fresh enough, survive a stampede or a full memory, and know what a Redis lock can't promise."
level: advanced
tags: [redis, caching, cache-aside, locks, http-caching]
checked: 2026-12-23
---

## Overview

A shop manager lowers a price from 30 to 25 and reloads the product page. It says 30, and it goes on saying 30 for an hour. The developer did think of the cache:

```python
product.price = body.price
await redis.delete(f"product:{product.id}")
await session.commit()
```

Between the last two lines, another visitor opened the product. The cache was empty, so that request read Postgres, where the old price was still the committed one, and stored 30 again with a TTL of one hour. The delete was there. It came one line too early, and on a quiet test server you never see it.

A **cache** is a second copy of data, kept in a place that is faster to read than the original. The original is the **source of truth**, for example a Postgres table. If the cache disappears, the app must still work, only slower.

**Redis** is a server that keeps data structures in memory and serves them over the network. A simple read normally takes well under a millisecond on the server, plus the network trip. Teams use it for caches, counters, rate limits, sessions, queues and short locks.

Adding a cache is easy. Interviewers ask about what follows: when is the copy wrong, for how long, and what happens when the cache is empty or down?

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** you know this problem from an image cache or an offline store. Two things change on a server. The cache is **shared** by many processes, so races between them are normal. And stale data (an old copy) is seen by every user, not by one device.

## How it works under the hood

### Why Redis is fast, and what that costs

Data lives in RAM, and the commands are simple. Redis runs commands **one at a time** on a single main thread. Newer versions can use extra threads for network work, but commands still run in order.

This has two results:

- **Each command is atomic.** `INCR` from 100 clients never loses a count. You don't need a lock around one command.
- **One slow command blocks everybody.** `KEYS *` on a million keys stops all clients. Use `SCAN`, which walks through the keys in small steps.

Several commands are not atomic together. For that you use a transaction (`MULTI`/`EXEC`, in Python `pipeline(transaction=True)`) or a small Lua script that runs inside Redis.

### The data structures

| Type | What it is | Typical use |
| --- | --- | --- |
| String | Bytes or a number | Cached JSON, counters |
| Hash | Fields inside one key | A session, an object |
| List | Ordered, push and pop | Simple queue, last 50 items |
| Set | Unique members | Tags, "who has seen this" |
| Sorted set | Members with a score | Leaderboard, delayed jobs |
| Stream | Log with consumer groups | Events with acknowledgement |

### Cache-aside, the usual pattern

The application talks to both stores. Redis knows nothing about Postgres.

```mermaid
flowchart TD
  A["Request for product 7"] --> B{"In Redis?"}
  B -->|hit| C["Return the copy"]
  B -->|miss| D["Read from Postgres"]
  D --> E["Store in Redis with a TTL"]
  E --> F["Return it"]
```

On a write, you change Postgres, commit, and then **delete** the cached key. The next read fills it again. The **TTL** (time to live) is the number of seconds until Redis removes the key by itself.

### Other ways to write

| Pattern | On a write | Trade-off |
| --- | --- | --- |
| Cache-aside | Database, then delete key | Simple, first read is slow |
| Write-through | Database and cache together | Fresh, but stores unread data |
| Write-behind | Cache now, database later | Fast, a crash loses writes |

Start with cache-aside. Write-behind fits only data you can afford to lose, such as view counters: a million `INCR` calls become one `UPDATE` every ten seconds. Never use it for orders.

### TTL and jitter

A TTL is your safety net: every invalidation bug ends when the key expires. So choose it by asking "how long may this be wrong?", not "how long can we keep it?".

If you fill 10,000 keys in the same minute with the same TTL, they also expire in the same minute, and the database gets all the misses at once. Add **jitter**, a small random part: `ttl + random(0, 10% of ttl)`.

### Invalidation and the race that remains

Deleting after the commit is right, but one small race is left:

```mermaid
sequenceDiagram
  participant R as Reader
  participant C as Redis
  participant P as Postgres
  participant W as Writer
  R->>C: get, miss
  R->>P: read old price
  W->>P: commit new price
  W->>C: delete key
  R->>C: set old price
```

The old price now stays until the TTL ends. It needs a slow reader and a write in the same moment, so it is rare, and a short TTL limits the damage. If that isn't good enough, don't use a cache for that decision: read Postgres.

### Stampede

A popular key expires. In the same second, 500 requests miss, and all 500 run the same slow query. This is a **cache stampede**. Three defences:

1. **Single flight:** one request takes a short lock and loads. The others wait a little and read the cache again.
2. **Stale while revalidate:** keep the value longer than it is fresh. Serve the old copy at once and refresh it in the background.
3. **Warm up:** a scheduled job refreshes the few very hot keys before they expire.

### When memory is full

You set a limit with `maxmemory` and a policy for what happens at the limit:

| Policy | Behaviour at the limit |
| --- | --- |
| `noeviction` (default) | Writes fail with an error |
| `allkeys-lru` | Removes keys not used recently |
| `allkeys-lfu` | Removes keys used least often |
| `volatile-ttl` | Removes keys that expire soonest |

`allkeys-lru` or `allkeys-lfu` fits a pure cache. LRU and LFU are approximate: Redis checks a few random keys, not all. If the same Redis also holds job queues or sessions, eviction can delete them. Use two instances: one for the cache with eviction, one for data that must stay.

### Persistence

Redis can write its memory to disk in two ways:

- **RDB:** a snapshot from time to time. Small and quick to load, but you lose what came after the last one.
- **AOF:** a log of every write. With the usual `everysec` setting you lose about one second in a crash.

A pure cache needs neither. A queue should have AOF. Replication to a second server is asynchronous, so a failover can lose the last writes even with AOF.

### More than one Redis server

A **replica** is a copy, for reads and for failover. **Sentinel** watches the servers and promotes a replica when the primary dies.

**Redis Cluster** also splits the data. Each key belongs to one of 16,384 **hash slots**, and each server owns some of them. A transaction or script works only if all its keys are in one slot. Braces decide the slot, so `cart:{42}:items` and `cart:{42}:total` stay together.

### Locks across processes

`asyncio.Lock` works in one process. With four workers on two servers you need a shared lock. In Redis it is one command: `SET lock:x <random token> NX PX 10000`. `NX` means "only if the key doesn't exist". `PX` is the expiry in milliseconds, so a crashed owner can't hold the lock forever.

To release, delete the key only if it still contains **your** token. Compare and delete must be one atomic step: a Lua script, or `DELEX ... IFEQ` since Redis 8.4. The `lock()` helper in redis-py does this for you, as in the stampede example below.

The limit is time. If the owner pauses longer than the expiry, a second owner gets the lock while the first still thinks it has it. A failover can also lose the key. So a Redis lock is good for **efficiency** (avoid doing work twice). For **correctness** (never charge twice), let the database decide with a constraint or a version check.

### Caches before and inside your app

- **HTTP cache:** the phone or a CDN keeps the response. `Cache-Control` says how long. `ETag` lets a client ask "has it changed?" and get an empty `304`.
- **In-process cache:** a dict or `functools.lru_cache` in the worker. The fastest one, with no network. But each worker has its own copy, you can't delete it from outside, and `lru_cache` has no TTL.

### Redis or Valkey

In 2024 Redis changed its licence, and the community forked the last open version as **Valkey**, now under the Linux Foundation. Redis 8 added the open-source AGPL licence again. Both speak the same protocol, so redis-py works with both for the common commands. Newer features differ, so check which one your cloud provider runs.

## Code examples

The examples use the `redis` package. `redis.Redis` is synchronous, and `redis.asyncio.Redis` has the same methods with `await`.

### The data structures in practice

```python
import os

import redis

r = redis.Redis.from_url(os.environ["REDIS_URL"], decode_responses=True)
keys = ["demo:views", "demo:session", "demo:seen", "demo:board"]
r.delete(*keys)

r.incr("demo:views")
print(r.incrby("demo:views", 5))  # -> 6

r.hset("demo:session", mapping={"user_id": 7, "theme": "dark"})
r.expire("demo:session", 1800)
print(r.hget("demo:session", "theme"))  # -> dark

print(r.sadd("demo:seen", "u1"), r.sadd("demo:seen", "u1"))  # -> 1 0

r.zadd("demo:board", {"sara": 90, "ali": 120, "mia": 70})
print(r.zrevrange("demo:board", 0, 1, withscores=True))
# -> [('ali', 120.0), ('sara', 90.0)]
r.delete(*keys)
```

`decode_responses=True` gives `str` instead of `bytes`. Everything comes back as text: `user_id` is now `"7"`, not `7`.

### Cache-aside with SQLAlchemy

First the table and the response model:

```python
import asyncio
import os
import random
from decimal import Decimal

from pydantic import BaseModel, ConfigDict
from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class Product(Base):
    __tablename__ = "products"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str]
    price: Mapped[Decimal]


class ProductOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    name: str
    price: Decimal
```

We cache the Pydantic model as JSON, not the SQLAlchemy object, which belongs to its session. The `v1` in the key is explained below.

```python
def product_key(product_id: int) -> str:
    return f"demo:product:v1:{product_id}"


async def get_product(
    r: Redis, session: AsyncSession, product_id: int
) -> ProductOut | None:
    key = product_key(product_id)
    try:
        if raw := await r.get(key):
            return ProductOut.model_validate_json(raw)
    except RedisError:
        pass  # cache is down: count it in a metric, then use Postgres

    if (row := await session.get(Product, product_id)) is None:
        return None
    result = ProductOut.model_validate(row)
    try:
        ttl = 300 + random.randint(0, 30)  # jitter
        await r.set(key, result.model_dump_json(), ex=ttl)
    except RedisError:
        pass
    return result
```

An error in Redis must not become an error for the user. This is called **failing open**. The write commits first and deletes the key after:

```python
async def change_price(
    r: Redis, session: AsyncSession, product_id: int, price: Decimal
) -> None:
    product = await session.get_one(Product, product_id)
    product.price = price
    await session.commit()
    try:
        await r.delete(product_key(product_id))
    except RedisError:
        pass  # the old price stays until its TTL ends


async def main() -> None:
    engine = create_async_engine(os.environ["DATABASE_URL"])
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
    async with Redis.from_url(os.environ["REDIS_URL"]) as r:
        await r.delete(product_key(1))
        async with AsyncSession(engine) as s:
            s.add(Product(id=1, name="Tea", price=Decimal("4.50")))
            await s.commit()
            print((await get_product(r, s, 1)).price)  # -> 4.50
            print(await r.exists(product_key(1)))      # -> 1
            await change_price(r, s, 1, Decimal("5.00"))
            print(await r.exists(product_key(1)))      # -> 0
            print((await get_product(r, s, 1)).price)  # -> 5.00
        await r.delete(product_key(1))
    await engine.dispose()


asyncio.run(main())
```

Why `v1` in the key? During a deploy, old and new code run together. If the new code adds a field to `ProductOut`, it can't read the old JSON. Change the key to `v2`, and each version has its own entries. During the overlap, a write from old code deletes only the `v1` key, which is one more reason for a short TTL.

### One client per process

Create the client in the lifespan, not per request. It holds a connection pool. Set timeouts yourself. Before version 8, redis-py waits forever by default. Since version 8 it waits 5 seconds, which is still too long for a cache:

```python
@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    app.state.redis = Redis.from_url(
        settings.redis_url,
        socket_connect_timeout=0.5,
        socket_timeout=0.5,   # a slow cache is worse than no cache
        max_connections=50,
    )
    yield
    await app.state.redis.aclose()
```

### Stopping a stampede

This function loads a value once, even if many requests ask together:

```python
import asyncio
import os
from collections.abc import Awaitable, Callable

from redis.asyncio import Redis

type Loader = Callable[[], Awaitable[str]]


async def get_or_load(r: Redis, key: str, ttl: int, load: Loader) -> str:
    if (hit := await r.get(key)) is not None:
        return hit
    lock = r.lock(f"{key}:lock", timeout=5, blocking_timeout=2, sleep=0.02)
    if not await lock.acquire():
        return await load()  # don't let the user wait longer
    try:
        if (hit := await r.get(key)) is not None:  # someone was faster
            return hit
        value = await load()
        await r.set(key, value, ex=ttl)
        return value
    finally:
        if await lock.owned():
            await lock.release()
```

The lock lives at most 5 seconds, and a request waits for it at most 2. Both must be longer than a normal load. If the query takes 3 seconds, every waiting request gives up after 2 and runs it too, and the stampede is back. The second `get` after taking the lock matters. Without it, the waiting requests would load one after another. To see the effect, we need a slow query that counts its calls, and a version without the lock:

```python
calls = 0


async def slow_query() -> str:
    global calls
    calls += 1
    await asyncio.sleep(0.1)
    return "report"


async def naive(r: Redis, key: str) -> str:
    if (hit := await r.get(key)) is not None:
        return hit
    value = await slow_query()
    await r.set(key, value, ex=60)
    return value
```

Now compare 50 requests at once:

```python
async def main() -> None:
    global calls
    url = os.environ["REDIS_URL"]
    async with Redis.from_url(url, decode_responses=True) as r:
        await r.delete("demo:a", "demo:b")
        await asyncio.gather(*(naive(r, "demo:a") for _ in range(50)))
        print("naive:", calls)  # -> naive: 50
        calls = 0
        tasks = (get_or_load(r, "demo:b", 60, slow_query) for _ in range(50))
        await asyncio.gather(*tasks)
        print("single flight:", calls)  # -> single flight: 1
        await r.delete("demo:a", "demo:b")


asyncio.run(main())
```

### HTTP caching with an ETag

The `ETag` is a fingerprint of the response. If the client already has that version, we send no body:

```python
import hashlib
from typing import Annotated

from fastapi import FastAPI, Header, Response
from fastapi.testclient import TestClient

app = FastAPI()
MENU = b'{"items": ["tea", "cake"]}'


@app.get("/menu")
async def menu(if_none_match: Annotated[str | None, Header()] = None):
    etag = f'"{hashlib.sha256(MENU).hexdigest()[:16]}"'
    headers = {"ETag": etag, "Cache-Control": "public, max-age=60"}
    if if_none_match == etag:
        return Response(status_code=304, headers=headers)
    return Response(MENU, media_type="application/json", headers=headers)


client = TestClient(app)
first = client.get("/menu")
second = client.get("/menu", headers={"If-None-Match": first.headers["etag"]})
print(first.status_code, len(first.content))    # -> 200 26
print(second.status_code, len(second.content))  # -> 304 0
```

A real `If-None-Match` can also hold a list or a weak tag like `W/"abc"` (Nginx makes tags weak when it compresses), so compare with care.

For 60 seconds the phone doesn't ask at all. After that it asks, and usually gets a tiny answer. For personal data use `private` instead of `public`, so a CDN never stores it.

## Pitfalls and interview traps

> [!TRAP]
> **User data under a shared key.** `cache:/me` without the user id in the key shows one person's profile to another. Everything that changes the result must be in the key: user or tenant, language, filters, permissions.

> [!TRAP]
> **Deleting the key before the commit.** A reader comes in between, reads the old row and caches it again. Always commit first, then delete.

> [!TRAP]
> **`INCR` and `EXPIRE` as two calls.** If the process dies between them, the counter has no TTL and lives forever. A rate limiter then blocks that user for good. Send both in one `MULTI` pipeline or a script.

> [!TRAP]
> **Not caching "not found".** If someone asks for ids that don't exist, each request misses and goes to the database. Cache the empty result too, with a short TTL such as 30 seconds.

> [!TRAP]
> **`pickle` for cached values.** Loading a pickle can run code, so whoever can write to Redis controls your servers. It also breaks when a class moves. Use JSON.

> [!WARNING]
> Redis must never be open to the internet. Keep it in a private network, with a password and TLS where the provider offers it.

## Interview questions

### Q1. What is Redis, and why is it fast?

Redis is an in-memory data structure server. Applications talk to it over the network and store strings, hashes, lists, sets, sorted sets and streams.

It is fast because the data is in RAM, and because most commands do very little work. There is no query planner, no joins and no disk read for a normal command. It also runs commands one after another on one thread, so it spends no time on locks between them.

The single thread has a price. A slow command, like `KEYS *` or reading a list with a million items, delays all clients. So I keep values small and avoid commands that touch everything.

I use it for caching, counters, rate limits and queues, and not instead of Postgres: memory is expensive and the durability is weaker.

### Q2. Walk me through cache-aside.

On a read, I look in Redis first. If the key is there, I return it. If not, I read from Postgres, store the result in Redis with a TTL, and return it.

On a write, I update Postgres, commit, and delete the key. I delete instead of writing the new value for two reasons. Two writers could store their values in the wrong order, and I'd be caching something that maybe nobody reads.

It is simple, only requested data is cached, and if Redis is down, the app can still read from the database.

Its weak points are a slow first read after each miss, a stampede when a hot key expires, and a small window of stale data. The TTL limits that last one.

### Q3. How do you choose a TTL?

I ask the product question first: how long may this be wrong, and what happens if it is? A country list can be a day old. A product description, maybe five minutes. The balance that decides a payment: zero, so I don't cache it.

Then I look at the gain. If a key is read once a minute, a 30 second TTL almost never gives a hit. If it is read 100 times a second, even five seconds removes nearly all of the load, and may make invalidation unnecessary.

I always add jitter, so keys filled together don't expire together. And I never store an entry with no TTL. It is the last defence against a forgotten invalidation.

### Q4. What does this print?

```python
import os

import redis

r = redis.Redis.from_url(os.environ["REDIS_URL"], decode_responses=True)
r.set("demo:code", "1111", ex=60)
print(r.ttl("demo:code"))      # -> 60
r.set("demo:code", "2222")
print(r.ttl("demo:code"))      # -> -1
r.set("demo:code", "3333", ex=60)
r.set("demo:code", "4444", keepttl=True)
print(r.ttl("demo:code") > 0)  # -> True
r.delete("demo:code")
print(r.ttl("demo:code"))      # -> -2
```

It prints 60, -1, True and -2.

A plain `SET` replaces the whole key and also removes the expiry. `-1` means "exists, but never expires". This is a real bug source: one code path sets a TTL, another updates the value without it, and the memory slowly fills. `keepttl=True` keeps the old expiry. `-2` means the key doesn't exist.

`INCR` and `HSET` are different. They change the value in place and leave the TTL alone.

### Q5. When do you use an in-process cache instead of Redis?

When the data is small, changes rarely, and may differ between workers for a short time. Feature flags, exchange rates for display and public keys for token checks are good examples. Reading a dict takes nanoseconds, while Redis needs a network trip and JSON parsing.

The problem is the copies. With 4 workers on 5 servers there are 20 of them. I can't easily invalidate them from outside, so for a while users see different values depending on the worker. After a deploy all of them are empty.

So I use a short TTL, like 30 seconds, and a size limit. For very hot keys I combine both: a few seconds in the process, then Redis, then Postgres.

`functools.lru_cache` alone isn't enough here, because it has no TTL.

### Q6. What is wrong with this code?

```python
@app.put("/users/{user_id}")
async def rename(user_id: int, body: UserIn, session: SessionDep, r: RedisDep):
    user = await session.get(User, user_id)
    user.name = body.name
    await r.set(f"user:{user_id}", pickle.dumps(user))
    await session.commit()
    return user
```

The cache is written before the commit. If the commit fails, everybody sees a name that was never saved.

It writes the new value instead of deleting. Two parallel requests can commit in one order and write Redis in the other, so the cache keeps the older name.

There is no TTL, so that wrong value stays forever.

It pickles a SQLAlchemy object. That is a security risk, it breaks when the class changes, and the object has no session after loading.

And if Redis is down, the update fails, although the database is fine. I would commit, then delete the key, and catch and count Redis errors. A missing user also needs a `404`.

### Q7. What is a cache stampede, and how do you prevent it?

A hot key expires, and hundreds of requests miss together. All of them run the same expensive query. The database slows down, so even more requests miss. A small event becomes an outage.

My first tool is single flight. One request takes a short Redis lock and loads. The others wait briefly and read the cache again, always with a time limit.

If a slightly old value is fine, I prefer stale while revalidate. The entry stores when it stops being fresh, and its real TTL is longer. A request that finds an old entry returns it immediately and starts one refresh, so almost no user waits.

Jitter solves a related problem: many **different** keys that expire in the same moment.

### Q8. Redis runs out of memory. What happens?

It depends on the settings. With no `maxmemory` limit, Redis grows until the operating system kills it. With a limit and the default `noeviction`, reads still work, and writes fail with an error. If the app doesn't catch it, users see `500` responses because of a cache.

For a pure cache I set `maxmemory` and `allkeys-lru` or `allkeys-lfu`. Redis then removes old keys, and we only see a lower hit rate. LFU is better when a night job reads everything once, because with LRU those reads push out the really popular keys.

In production I first ask what grew. Usual causes are keys without a TTL, user input in the key, or very large values. `redis-cli --bigkeys` helps.

I also check what shares the instance. With an `allkeys` policy, a job queue in the same Redis can be evicted, and jobs disappear without an error.

### Q9. Can Redis be your main database?

It can keep data on disk, but I wouldn't use it as the source of truth for business data.

The snapshot, RDB, loses everything after the last one. The log, AOF, loses about one second with the usual setting. Replication is asynchronous, so a failover can lose writes that the client believes are saved.

There are no foreign keys, no constraints across keys and no free queries. And all data must fit in RAM, which costs far more than disk.

It is a good home for data with a natural end: sessions, one-time codes, rate-limit counters. My test is: what do we tell the customer if the last minute is gone?

### Q10. How does a distributed lock in Redis work, and when is it not enough?

I set a key with a random token, only if it doesn't exist, with an expiry. To release it, a script checks that the token is still mine and deletes the key in one step. Otherwise I could delete the lock of the next owner.

The weak point is time. Say the lock lives 10 seconds, and my process pauses for 12. Another worker takes the lock, then I continue, and two of us are working. A failover can cause the same.

So I use it to save work, such as one worker refreshing a cache. If two run, we only waste a query. And it means "not at the same time", not "only once": a worker that comes later does the job again.

If two would corrupt data, the database must protect it: a unique constraint, `SELECT ... FOR UPDATE`, or a **fencing token**. That is a number that grows with each lock, and the database rejects a write with an older number.

> [!SENIOR]
> Say if the lock is for **efficiency** or for **correctness**. Then say that Postgres is usually already there, and a row lock in the same transaction has no expiry problem.

### Q11. Which caching would you use for a mobile app's home screen?

I start from the outside. The fastest request is the one the phone doesn't send, so I set `Cache-Control: private, max-age=30` and an `ETag`. An unchanged screen then costs an empty `304`.

If I must build the response to compute the `ETag`, I save bandwidth but no database work. A version number or update time is cheaper.

Then I split the response. Banners and categories are the same for everybody, so they can go to a CDN with `public`, or to one Redis key. The personal part, like the basket, comes from Postgres or a short per-user key.

A long `max-age` with a mistake in it can't be recalled from phones. I keep those times short, and give each new image a new URL.

### Q12. Redis goes down at peak time. What happens to your service, and what do you do?

The first protection is in the code: timeouts below a second, and errors are treated as misses. Without that, every request waits and then fails.

But failing open moves all the load to Postgres. With a 95% hit rate, the database suddenly gets 20 times the reads. It may go down too, and then a cache problem has become a full outage.

So I need more behind it. A circuit breaker stops us from waiting for a dead Redis on every request. A small in-process cache catches the hottest keys. A limit on parallel loads keeps the database alive, and less important parts return an empty list or a `503`.

When Redis comes back, it may be empty. I bring traffic back slowly or warm the hot keys first.

> [!SENIOR]
> The point to make: a high hit rate hides how much the system depends on the cache. State what the database can carry **without** it, and what you will switch off to stay under that number.

### Q13. A list endpoint takes 800 ms. A colleague wants to add Redis. What do you say?

First I'd ask what makes it slow. 800 ms for a list often means N+1 queries, a missing index or too much data. A cache would hide that, and the first request after each expiry would still be slow.

A cache also has a permanent cost: invalidation in every write path, a new server to run, and support tickets about old data.

If the query is good and still expensive, like a sum over millions of rows, a cache can be right. I'd check how many requests ask for the **same** thing. A list with ten filters and a user id in the key has almost no repeated reads. Sometimes a summary table is the simpler answer.

If we add the cache, I want numbers: hit rate, latency for hits and misses, and database load before and after. If the hit rate stays at 20%, we remove it.

> [!SENIOR]
> Show that you would say no. "Measure, fix the query, then cache with a target hit rate" is a stronger answer than a perfect caching design for the wrong problem.

## Problem solving

### Problem 1: Invalidate a whole group of keys

You cache each page of a shop's product list: `products:{shop_id}:{page}:{sort}`. When the shop changes one product, all its pages may be wrong. You don't know which pages are cached, and `KEYS` is forbidden. Design the invalidation.

#### Solution

Put a **version number** in the key and keep it in its own small key. Changing the number makes all old pages unreachable at once, and their TTL cleans them up.

```python
import os

import redis

r = redis.Redis.from_url(os.environ["REDIS_URL"], decode_responses=True)
VERSION = "demo:shop:{}:version"


def page_key(shop_id: int, page: int, sort: str) -> str:
    version = r.get(VERSION.format(shop_id)) or "0"
    return f"demo:products:{shop_id}:v{version}:{page}:{sort}"


def invalidate_shop(shop_id: int) -> None:
    r.incr(VERSION.format(shop_id))  # one atomic command, any number of pages


r.delete(VERSION.format(5))
before = page_key(5, 1, "price")
r.set(before, "[old page]", ex=60)
print(r.get(page_key(5, 1, "price")))  # -> [old page]
invalidate_shop(5)
print(page_key(5, 1, "price"))         # -> demo:products:5:v1:1:price
print(r.get(page_key(5, 1, "price")))  # -> None
r.delete(before, VERSION.format(5))
```

The cost is one more read per request. The version key needs care: if it were evicted, the number would start again at 0 and old pages could come back. To avoid that, use a timestamp as the version, or store it in the shop's database row.

## Recap

- A cache is a copy. The database stays the source of truth, and the app must work without the cache.
- Redis runs one command at a time: each command is atomic, and a slow one blocks everyone.
- Cache-aside: read Redis, then Postgres, then store with a TTL. On a write: commit first, then delete the key.
- Pick the TTL from "how long may this be wrong?", and add jitter.
- Stop a stampede with single flight or stale while revalidate.
- Put everything that changes the result into the key, plus a version for the data shape.
- Set `maxmemory` and an eviction policy, and keep queues and sessions on another instance.
- Use short timeouts, treat Redis errors as misses, and know what the database can carry alone.
- A Redis lock saves duplicate work. For correctness, use a database constraint, a row lock or a fencing token.
- Fix the slow query first. Then cache, and measure the hit rate.
