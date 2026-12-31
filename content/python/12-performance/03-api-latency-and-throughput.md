---
title: API Latency and Throughput
summary: "Percentiles, Little's law and the queue behind every slow API, then a practical way to find the time, load test, plan capacity and explain a p99 spike."
level: senior
tags: [performance, latency, throughput, load-testing, capacity]
checked: 2026-12-23
---

## Overview

Two numbers describe how fast an API is:

- **Latency**: how long one request takes, for example 80 ms.
- **Throughput**: how many requests the system completes per second, for example 500 RPS (requests per second).

They are connected, but they are not the same. A bus has worse latency than a taxi and better throughput.

Interviewers ask about this because it shows whether you have run a service or only written one. They want to hear percentiles instead of averages, a method to find where the time goes, and simple maths for capacity.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** on a phone, your code has one user and the device's CPU to itself. On a server, hundreds of users share the same workers and connections. A request can be slow because of **other** requests. That waiting in a queue is the main new idea here.

## How it works under the hood

### Percentiles, not averages

Sort all request times. The **p95** is the value that 95% of requests are below. The p50, or **median**, is the typical request. The p99 shows the slow tail.

```python
import statistics

times_ms = [40] * 95 + [2000] * 5
cuts = statistics.quantiles(times_ms, n=100)

print("mean", statistics.mean(times_ms))  # -> mean 138
print("p50 ", cuts[49])                   # -> p50  40.0
print("p99 ", cuts[98])                   # -> p99  2000.0
```

The mean says 138 ms, and **no user** had that experience. Most waited 40 ms and some waited two seconds.

The tail touches more people than it seems. If one app screen needs 20 requests, the chance that at least one is slower than p99 is 1 - 0.99^20, about 18%. Heavy users also make more requests and have more data, so your best customers live in the tail.

### Little's law

One formula explains a surprising amount:

```text
requests in progress = arrival rate x average time in the system
```

At 200 RPS and 0.05 s per request, 10 requests are in progress on average. It works for any part of the system: workers, threads, connections.

You can turn it around. If a pool has 5 connections and each request holds one for 20 ms, the maximum is 5 / 0.02 = **250 RPS**. No amount of CPU changes that.

### Why latency explodes before 100%

Requests don't arrive at equal intervals. They come in groups. When all workers are busy, the next request waits. The busier the system, the more often that happens.

This simulation shows it. There are 8 workers, and each request needs 50 ms of work on average.

```python
import heapq
import random
import statistics


def simulate(per_second, workers=8, service=0.05, requests=100_000):
    rng = random.Random(7)
    free_at = [0.0] * workers
    now, times = 0.0, []
    for _ in range(requests):
        now += rng.expovariate(per_second)  # next arrival
        start = max(now, heapq.heappop(free_at))  # wait for a worker
        done = start + rng.expovariate(1 / service)
        heapq.heappush(free_at, done)
        times.append((done - now) * 1000)
    cuts = statistics.quantiles(times, n=100)
    return [round(cuts[p - 1]) for p in (50, 95, 99)]


for load in (80, 120, 144, 152, 158):
    print(f"{load * 0.05 / 8:.0%} busy:", simulate(load))
```

```text
50% busy: [36, 151, 231]
75% busy: [44, 165, 247]
90% busy: [74, 264, 467]
95% busy: [117, 451, 1232]
99% busy: [370, 1510, 1858]
```

The work per request never changed. From 50% to 75% busy, almost nothing happens. From 90% to 99%, the median becomes five times worse. **That is why teams plan for 50 to 70% and not for 95%.**

### Where a request spends its time

```mermaid
flowchart TD
  A["Network: DNS, TLS, round trips"] --> B["Queue: wait for a worker or the loop"]
  B --> C["Queue: wait for a pool connection"]
  C --> D["Queries and calls to other services"]
  D --> E["Your Python code"]
  E --> F["Serialise, compress, send"]
```

| Stage | Typical cause | First fix |
| --- | --- | --- |
| Network | Many small calls, large payload | Fewer calls, smaller responses |
| Worker queue | Blocked loop, too few workers | Remove the block, then add workers |
| Pool queue | Connection held too long | Shorter transactions |
| Database | N+1, missing index | Loading strategy, index |
| Other services | One call after another | Run in parallel, timeouts |
| Serialising | Too many rows or fields | Page size, smaller model |

In most CRUD APIs the database stage is the largest. But measure your own.

### Payload size and compression

Compression trades CPU for bytes. Here are 1,000 products, on one machine. The "full" model has 17 fields and the "small" one has the 5 that a list screen needs.

```text
                       size      dump to JSON    gzip level 6
full, 1,000 items     693 KB        2.0 ms      159 KB in 22.6 ms
small, 1,000 items    120 KB        0.3 ms       25 KB in  2.0 ms
small, 50 items         6 KB        0.02 ms     1.5 KB in  0.04 ms
```

Choosing the right fields and page size beats compression. Then compress what remains. Level 9, the default of Starlette's `GZipMiddleware`, took 36.5 ms for the first row and saved only 2 KB more than level 6. Pass a lower `compresslevel`, or let Nginx or the CDN do it.

### Workers, pools and the real bottleneck

A system is as fast as its narrowest part. Adding workers helps only if CPU or blocking is the limit. If the database is the limit, more workers send it **more** load at once and everything gets slower.

So ask first: what is at its limit? CPU of the workers, the connection pool, the CPU or disk of Postgres, or another service? How to choose the numbers is covered in the WSGI, ASGI and Application Servers topic and in Async SQLAlchemy and Connection Pools.

## Code examples

### See the database part of each request

This middleware counts queries and their time, and sends them back in the standard `Server-Timing` header. Browser developer tools and HTTP inspectors can show it.

A context variable holds the numbers for the current request. SQLAlchemy events fill them in.

```python
import os
import time
from contextvars import ContextVar
from dataclasses import dataclass

from sqlalchemy import event
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine


@dataclass
class DbStats:
    queries: int = 0
    seconds: float = 0.0


current: ContextVar[DbStats | None] = ContextVar("db_stats", default=None)
engine = create_async_engine(os.environ["DATABASE_URL"])
Session = async_sessionmaker(engine, expire_on_commit=False)


@event.listens_for(engine.sync_engine, "before_cursor_execute")
def started(conn, cursor, statement, params, context, many):
    context.started_at = time.perf_counter()


@event.listens_for(engine.sync_engine, "after_cursor_execute")
def finished(conn, cursor, statement, params, context, many):
    if stats := current.get():
        stats.queries += 1
        stats.seconds += time.perf_counter() - context.started_at
```

The middleware creates a fresh object for each request and adds the header when the response starts.

```python
class ServerTiming:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        stats = DbStats()
        token = current.set(stats)
        begin = time.perf_counter()

        async def send_with_header(message):
            if message["type"] == "http.response.start":
                total = (time.perf_counter() - begin) * 1000
                value = (
                    f'db;dur={stats.seconds * 1000:.1f};desc="{stats.queries}"'
                    f", total;dur={total:.1f}"
                )
                message["headers"].append((b"server-timing", value.encode()))
            await send(message)

        try:
            await self.app(scope, receive, send_with_header)
        finally:
            current.reset(token)
```

Now two versions of a list endpoint. The first asks for each customer separately.

```python
from contextlib import asynccontextmanager

from fastapi import FastAPI
from sqlalchemy import ForeignKey, select
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase): ...


class Customer(Base):
    __tablename__ = "customers"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str]


class Order(Base):
    __tablename__ = "orders"
    id: Mapped[int] = mapped_column(primary_key=True)
    customer_id: Mapped[int] = mapped_column(ForeignKey("customers.id"))


@asynccontextmanager
async def lifespan(app):
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    async with Session.begin() as session:
        session.add_all([Customer(id=n, name=f"C{n}") for n in range(50)])
        await session.flush()
        session.add_all([Order(id=n, customer_id=n) for n in range(50)])
    yield
    await engine.dispose()
```

```python
from fastapi.testclient import TestClient

app = FastAPI(lifespan=lifespan)
app.add_middleware(ServerTiming)


@app.get("/slow")
async def slow():
    async with Session() as session:
        orders = (await session.scalars(select(Order).limit(50))).all()
        return [
            {"id": o.id, "name": (await session.get(Customer, o.customer_id)).name}
            for o in orders
        ]


@app.get("/fast")
async def fast():
    query = select(Order.id, Customer.name).join(Customer).limit(50)
    async with Session() as session:
        return [dict(row) for row in (await session.execute(query)).mappings()]


with TestClient(app) as client:
    for path in ("/slow", "/fast"):
        header = client.get(path).headers["server-timing"]
        print(path, header.split('"')[1], "queries")
```

```text
/slow 51 queries
/fast 1 queries
```

A number such as 51 in a header needs no profiler. In production, record it as a metric per route, and don't show it to the public.

### Load test with Locust

**Locust** simulates users in Python. Each user repeats tasks and waits between them.

```python
from locust import FastHttpUser, constant_throughput, task


class Shopper(FastHttpUser):
    wait_time = constant_throughput(1)  # at most 1 task per second

    @task(5)  # five times more often than checkout
    def list_orders(self):
        self.client.get("/orders?limit=20")

    @task(1)
    def order_detail(self):
        self.client.get("/orders/7", name="/orders/[id]")
```

```bash
locust -f load.py --headless --users 200 --spawn-rate 20 \
  --run-time 5m --host https://staging.example.com
```

`name=` groups all ids into one line of the report.

Here is a real result. The endpoint holds a database connection for 20 ms, the pool has 5 connections and no overflow. Users send the next request immediately. One worker, on one machine:

```text
users     RPS     p50      p95      p99
1          45    22 ms    24 ms    26 ms
5         222    22 ms    25 ms    28 ms
10        237    42 ms    43 ms    55 ms
25        235   110 ms   110 ms   190 ms
100       233   430 ms   440 ms   840 ms
```

Read it like this:

- Up to 5 users, throughput grows and latency stays flat. There is free capacity.
- After 5, throughput stays near 235, just below the 250 that Little's law gives as the limit.
- Every extra user only adds waiting: 100 users / 233 RPS = 0.43 s, exactly the measured median.

The point where the line bends is the **knee**. Your safe capacity is below it.

### Capacity on one page

A campaign is expected to bring 1,200 RPS at peak. From measurements, a request uses 5 ms of CPU and holds a connection for 12 ms.

```python
peak_rps = 1200
cpu_ms, db_ms = 5, 12
target_use = 0.6

cores_busy = peak_rps * cpu_ms / 1000
print("cores", cores_busy / target_use)            # -> cores 10.0
print("connections busy", peak_rps * db_ms / 1000)  # -> connections busy 14.4
```

So about 10 cores, plus spare for one failed server, and a pool total well above 15 to absorb groups of requests. Then a load test must confirm it, because the 5 ms was measured on a quiet system.

### Incident: p99 jumps, the median doesn't

This is a typical story to tell in an interview. At 10:05 an alert fires: p99 went from 300 ms to 1.4 s. The p50 is still 60 ms, and errors are low.

1. **Limit the damage.** Did anything change? No deploy for two days. No flag. So there is nothing to roll back yet.
2. **Split the metric.** By route: all routes have a bad p99. By worker: the slow requests come in groups, one worker at a time. That points to something that blocks a whole worker.
3. **Compare two clocks.** For one slow `/profile` request, the load balancer measured 1.2 s. The app's own trace shows only 30 ms, and 5 ms of it in the database. So the request waited before the app could even start on it.
4. **Find the neighbour.** In the same worker, just before, there is `GET /products?limit=10000`, with an 8 MB response. Creating the objects and validating them kept the event loop busy.
5. **Find the reason.** The user agent shows a new mobile version, released that morning. A developer had removed paging "for offline mode".
6. **Fix.** Now: the server caps `limit` at 100. Later: an export endpoint for offline sync that streams from a background job.
7. **Prevent.** A maximum for every list parameter, an alert on response size, and an event loop delay metric.

The size is realistic: on one machine, loading 10,000 products with 6 variants each through SQLAlchemy, validating and serialising them used about 1 second of CPU. During that second, the worker answers nobody.

The lesson: the slow route was not the guilty route.

> [!SENIOR]
> Say what you ruled out and how, not only the final cause. "All routes, one worker at a time, database time normal" removes most theories in one sentence. That is the skill they are testing.

## Pitfalls and interview traps

> [!TRAP]
> Averaging percentiles. The p99 of server A and the p99 of server B can't be averaged into a p99 for both. Combine the raw values or the histogram buckets, then calculate.

> [!TRAP]
> "We have low CPU, so we have free capacity." A service can be full with idle CPU, when all requests wait for five connections or one slow partner. Look at queues, not only at CPU.

> [!TRAP]
> Trusting the time measured inside the handler. It starts after the request has already waited in the socket and for the event loop. Compare it with the time measured by the load balancer. A growing gap means queueing.

> [!TRAP]
> Load testing with tiny data. An empty table makes every query fast. Use production-like row counts, sizes and a realistic mix of routes.

> [!WARNING]
> Retries multiply load exactly when the system is weak. If a full service answers slowly and each client tries three times, you get three times the traffic. Use backoff with jitter, and a retry limit.

## Interview questions

### Q1. What is the difference between latency and throughput?

Latency is the time for one request. Throughput is how many requests finish per second. I can improve one without the other. Adding workers raises throughput, but a single request takes as long as before. Processing records in batches raises throughput and makes the first record wait longer.

They meet at the limit. While there is free capacity, latency is flat. When throughput reaches its maximum, extra requests wait in a queue, and latency grows. So I always state them together: "p95 of 150 ms at 500 requests per second".

### Q2. Why do you prefer percentiles to the average?

Because response times are not spread evenly. A few very slow requests can pull the average up, or a mass of fast cached requests can hide a serious problem. The average often describes nobody.

I watch p50 for the typical user, p95 or p99 for the bad experience. p99 also matters because one screen makes several calls. With 20 calls, about 18% of screens meet at least one p99 response.

I also look at the number of requests behind it. The p99 of 50 requests is really just the slowest one, so on low traffic I use longer time windows.

### Q3. Explain Little's law with an example from an API.

The number of requests in progress equals the arrival rate times the average time each one stays. At 300 requests per second and 100 ms each, 30 are in progress.

I use it to size pools. If a request holds a database connection for 20 ms, then 300 per second need 6 busy connections on average. I plan more than that, because arrivals come in groups.

I also use it backwards. A pool of 5 with 20 ms of holding time can never do more than 250 per second. If I need more, I shorten the holding time first, because that also lowers latency.

### Q4. CPU is at 85% and latency is still acceptable. Is that fine?

It works now, but it has no safety margin. Waiting time doesn't grow in a straight line. Between 50% and 75% use, almost nothing changes. Close to 100% it grows very fast, because each group of arrivals finds all workers busy.

At 85%, a normal peak, one failed server or a slightly slower query can move us over the edge. With three servers at 85%, losing one means the other two need 127%. So I plan for about 60% at peak, and I check that we survive the loss of one server.

### Q5. What does this print, and why is it wrong?

```python
from statistics import mean, quantiles


def p95(values):
    return quantiles(values, n=100, method="inclusive")[94]


busy_server = [50] * 980 + [60] * 20
quiet_server = [900] * 20

print(mean([p95(busy_server), p95(quiet_server)]))  # -> 475.0
print(p95(busy_server + quiet_server))               # -> 50.0
```

It prints `475.0` and `50.0`. The first line averages two percentiles, and gives the quiet server with 20 requests the same weight as the busy one with 1,000. The second line is the real p95 over all requests.

In monitoring this happens when a dashboard averages the p95 of each instance. The solution is to export histogram buckets from each instance, add the buckets, and calculate the percentile from the sum. But I wouldn't ignore the quiet server either: 900 ms there is worth its own look.

### Q6. What is wrong with this endpoint?

```python
@app.get("/dashboard")
async def dashboard(user: CurrentUser, session: SessionDep, limit: int = 1000):
    orders = (await session.scalars(select(Order).limit(limit))).all()
    weather = await http.get("https://weather.example.com/today")
    offers = await http.get("https://offers.example.com/list")
    return {"orders": orders, "weather": weather.json(), "offers": offers.json()}
```

Four things. The two HTTP calls run one after the other, although they are independent, so their times add up. I would run them in a `TaskGroup`.

The session is still open during those calls, so a pooled connection may be held for seconds without work. I would finish with the database first.

`limit` has no maximum, so one client can ask for a million rows. I would use `Query(le=100)`. It also returns all columns and doesn't filter by user, which is a security bug.

And weather should never break the dashboard: a short timeout with a fallback of `None`.

### Q7. An endpoint takes 900 ms. How do you find out where the time goes?

I look at a trace of one slow request, not at the code. It shows the spans: waiting, each query, each outside call. If there is no tracing, I add simple timing: number of queries, database time, total time.

Then the numbers decide. Many short queries mean N+1. One long query means I run `EXPLAIN ANALYZE`. If database time is small, I compare the time outside: other services, or CPU in serialisation, which a sampling profiler shows. If the handler is fast but the client sees 900 ms, the time is in a queue or in the network.

I check it with production-like data. Many of these problems don't exist with 20 rows.

### Q8. When would you compress responses, and what can go wrong?

I compress text such as JSON above about 1 KB. It usually shrinks by 70 to 80%, which is a big gain on mobile networks. Images and videos are already compressed, so I skip them.

The cost is CPU. For a 700 KB response I measured 23 ms at gzip level 6, and 6 ms at level 1. In an async worker, small responses are compressed on the event loop. So I prefer to do it in Nginx or at the CDN, with a middle level.

Two details: the response needs `Vary: Accept-Encoding` for caches, and pages that mix a secret with text from the user need care, because compressed size can leak information.

### Q9. You double the number of workers and throughput doesn't change. Why?

Because workers were not the bottleneck. Something shared is at its limit: the database CPU, a lock on one hot row, a rate limit of a partner, or the maximum number of connections.

It can even get worse. More workers bring more parallel queries, Postgres switches between them, and each one takes longer. On a machine with 4 cores, 16 CPU-heavy workers also only compete.

I look for the queue. If requests wait for the pool while the database is idle, the pool is too small or held too long. If the database is at 100%, I reduce the work there: fewer queries, indexes, caching. Only then does scaling out help.

### Q10. How do you design a useful load test?

I start with a question, for example "can we handle 1,000 RPS with p95 below 200 ms?" Then I use a realistic mix of routes from production logs, realistic data size, and different user ids, so that caches don't make everything look good.

I increase the load in steps, and watch the server at the same time: CPU, pool waiting, database. I look for the knee and for the first resource that is full. A long run at normal load finds memory leaks.

One important detail: in a **closed** test, each user waits for the answer before sending more. If the server slows down, the test sends less, and hides the problem. Real traffic is **open**: people keep arriving. So for peak tests I fix the arrival rate, and I check that the load generator itself is not the limit.

### Q11. The mobile team says the API is slow, but your p95 is 80 ms. Who is right?

Probably both. My 80 ms is measured at the server. The user also pays for the connection set-up, the round trips on a mobile network, the download and the parsing. With 150 ms per round trip, a screen that makes four calls in sequence waits 600 ms, even with an instant server.

So I ask for client-side timings, split by country and network type. The usual fixes are on the shape of the API: one endpoint for one screen, calls in parallel, smaller responses, compression, HTTP/2 or HTTP/3, and caching with ETag. A CDN or a region closer to the users shortens each round trip.

I would then agree on one shared number: time until the screen shows content.

### Q12. What should a service do when it gets more traffic than it can handle?

It should answer some requests well and refuse the rest quickly. Without a limit, all requests wait, clients time out, and the server finishes work that nobody reads any more. Then the clients retry. Throughput of **useful** answers goes to zero.

So I limit the number of requests in progress, keep queues short, and return 503 or 429 with `Retry-After` when they are full. Every call has a timeout, and the inner timeout is shorter than the outer one. Less important features are switched off first, such as recommendations, so that checkout keeps working.

This is called load shedding. Autoscaling helps too, but it needs minutes, and it can't scale the database.

> [!SENIOR]
> Add who decides. Which features to drop first is a product decision, made calmly before the incident and stored as flags. During the incident nobody should debate whether search is more important than payments.

### Q13. Marketing plans a campaign with five times the normal traffic in three weeks. What do you do?

First I get better numbers: which screens, over how many minutes, in which countries. A push notification to a million users creates a peak in the first minute, and I would ask to send it in waves.

Then I load test at 5x on a copy of production, fix the first bottleneck, and repeat. Usual results are a missing index, a cacheable response such as the campaign page, and too many connections.

I add capacity before the event, not by autoscaling during it. I prepare feature flags to switch off heavy parts, freeze risky deploys, tell our payment and SMS providers, and have a person watching the dashboards. Afterwards I compare the forecast with reality and scale down.

### Q14. You have one month to improve p99 for a service with 80 endpoints. Where do you start?

Not with the slowest endpoint. I rank by impact: traffic x time above the target, with extra weight for flows that earn money, such as checkout. Often five endpoints hold most of the problem.

Then I look for shared causes, because one fix may help all 80: pool waiting, a blocked event loop, a slow authentication query on every request, garbage from large responses. These I do first.

For the rest, I work per endpoint with traces. I set a target together with product, for example p99 below 500 ms, and stop there. I add a query count check in tests and a dashboard per route, so the gain doesn't disappear. And I report in terms the business understands: "checkout above one second went from 4% to 0.5%".

## Problem solving

### Problem 1: Percentiles without storing every request

Your service handles millions of requests. Storing every duration is too much. Write a class that records durations in fixed memory, can be merged with the one from another worker, and estimates a percentile.

#### Solution

Use a histogram: count how many values fall into each bucket. Only the counts are stored.

```python
from bisect import bisect_left


class Histogram:
    BOUNDS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000]  # ms

    def __init__(self):
        self.counts = [0] * (len(self.BOUNDS) + 1)  # last: above 5000

    def record(self, ms):
        self.counts[bisect_left(self.BOUNDS, ms)] += 1

    def merge(self, other):
        self.counts = [a + b for a, b in zip(self.counts, other.counts)]

    def percentile(self, p):
        """Upper bound of the bucket that holds the percentile."""
        needed = sum(self.counts) * p / 100
        seen = 0
        for bound, count in zip([*self.BOUNDS, float("inf")], self.counts):
            seen += count
            if count and seen >= needed:
                return bound
        return None


a, b = Histogram(), Histogram()
for ms in [12, 18, 30, 41, 44]:
    a.record(ms)
for ms in [9, 20, 22, 700, 45]:
    b.record(ms)
a.merge(b)
print(a.percentile(50), a.percentile(95))  # -> 25 1000
```

Recording costs O(log buckets), and memory is constant. Merging works because counts can be added, while percentiles can't.

The trade-off is precision. The real slowest value is 700, and the answer is "at most 1000". So choose bounds close together around your target. If the target is 300 ms, you need a bound at 300. Metric systems such as Prometheus use the same idea and interpolate inside the bucket.

### Problem 2: Keep the screen inside its budget

A home screen needs a profile (required), orders (required) and recommendations (optional). The recommendation service is usually fast but sometimes takes a second. The endpoint must answer within about 100 ms even then. Write the function.

#### Solution

Run all three in parallel, and give the optional one its own time limit and a fallback.

```python
import asyncio
import time


async def fetch(value, seconds):
    await asyncio.sleep(seconds)  # a stand-in for a network call
    return value


async def optional(call, seconds, default):
    try:
        async with asyncio.timeout(seconds):
            return await call
    except (TimeoutError, ConnectionError):
        return default


async def home_screen():
    async with asyncio.TaskGroup() as group:
        profile = group.create_task(fetch("Ana", 0.03))
        orders = group.create_task(fetch([7, 8], 0.05))
        tips = group.create_task(optional(fetch(["hat"], 1.0), 0.08, []))
    return profile.result(), orders.result(), tips.result()


begin = time.perf_counter()
print(asyncio.run(home_screen()))              # -> ('Ana', [7, 8], [])
print(time.perf_counter() - begin < 0.2)       # -> True
```

One after the other would take 1.08 s. In parallel it takes as long as the slowest part, and the slowest part is cut at 80 ms.

Good follow-up points: count how often the fallback is used and alert on it, otherwise the feature can be dead for weeks. Required parts need timeouts too, but they return an error instead of a default. And if the optional service keeps failing, a circuit breaker avoids waiting 80 ms each time.

## Recap

- Latency is per request, throughput is per second. State them together.
- Use p50, p95 and p99. Never average percentiles: merge histograms.
- Little's law: in progress = rate x time. It gives the size and the limit of every pool.
- Waiting explodes near full use, so plan for about 60% and for one lost server.
- Find the stage first: network, queue, pool, database, your code, serialising.
- Query count per request is the cheapest and most useful metric.
- Fewer fields and a maximum page size help more than compression.
- Load test with real data and a fixed arrival rate, and look for the knee.
- In a p99 incident, split by route, worker and time. The slow route may be a victim.
- Under overload, refuse early and keep the important features alive.
