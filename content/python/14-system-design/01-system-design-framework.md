---
title: The System Design Framework
summary: "A repeatable way to run a 45-minute backend design round: steps with timing, requirements, a worked estimate, API, data model, diagram, deep dives, trade-off words and mock scoring."
level: senior
tags: [system-design, interview, estimation, architecture, trade-offs]
checked: 2026-12-23
---

## Overview

The diagram looks finished: load balancer, API, Redis, Postgres. The interviewer points at the last box. "The database is down for five minutes. What does the user see?" The candidate says that a standby takes over. "And until then?"

For a review service, a good answer is short. People still read reviews, from the cache or a replica. Somebody who posts one gets a clear error and keeps their text, because we never say "saved" before it is. This answer comes from two requirements written down at the start: reading works when writing is broken, and an accepted review is never lost. Without them, the candidate can only guess.

In a system design round, you get one sentence, such as "design a review system for a shopping app", and about 45 minutes to turn it into a design that could work in production. There is no single correct answer. The interviewer wants to see what you ask, what you leave out, which numbers you use, and whether you can explain the price of each choice.

Most people fail this round for lack of **structure**, not lack of knowledge. They draw boxes in minute two, then find in minute thirty that they solved a different problem.

This topic gives you a fixed sequence of steps. One small example runs through all of it: a **product review service**. The other topics in this section use the same steps on bigger problems.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** a mobile design round is about one device: offline data, battery, app versions. A backend round is about many users sharing the same data at the same time. The new questions are: how many requests per second, what happens when two of them touch the same row, and what happens when one machine dies.

## How the round works

### The steps and the clock

| Step | Minutes | You finish with |
| --- | --- | --- |
| 1. Clarify and set scope | 5 | Features in, features out |
| 2. Estimate | 3 | Requests per second, storage |
| 3. API | 4 | 3 to 5 endpoints |
| 4. Data model | 5 | Tables, keys, indexes |
| 5. High-level design | 7 | One diagram, one request traced |
| 6. Deep dives | 14 | Two hard parts solved |
| 7. Failures and operations | 5 | What breaks, how you know |
| 8. Wrap up | 2 | Trade-offs, next steps |

The deep dives get the most time because they carry the most signal. The first five steps exist to reach them quickly with a correct problem.

```mermaid
flowchart TD
  A["Clarify and estimate: 8 min"] --> B["API and data model: 9 min"]
  B --> C["Diagram and one traced request: 7 min"]
  C --> D["Deep dives: 14 min"]
  D --> E["Failures, operations, wrap up: 7 min"]
  D -->|a wrong assumption| B
```

Say the plan at the start: "I'll clarify the scope, do a quick estimate, then API and data, then a diagram, and leave most of the time for the hard parts. Is that fine?" It takes ten seconds and shows that you lead.

### Step 1: Clarify and set the scope

Ask only questions whose answer would **change the design**. For the review service:

| Question | Why it changes the design |
| --- | --- |
| Who can write a review? | A buyer check needs the order data |
| One review per product, or many? | One means a unique constraint |
| Must a new review show at once? | If not, moderation can run later |
| How many users and products? | One database or more |
| Are photos included? | Photos need file storage and workers |

Then write two short lists. **Functional requirements** are what the system does. **Non-functional requirements** are how well it does it.

Functional, for our example:

1. A buyer writes one review per product: 1 to 5 stars and text.
2. Anyone reads the reviews of a product, newest first.
3. The product page shows the average and the number of reviews.

Non-functional:

- Reading takes under 200 ms for 95% of requests (this is called **p95**).
- Reading keeps working when writing is broken.
- An accepted review is never lost.
- The average may be a few seconds old.

Out of scope: photos, replies, fraud detection, recommendations. Say these aloud. A clear "not today" is a senior signal, because it shows that you saw them.

> [!TIP]
> If the interviewer answers "you decide", decide, and write it down: "I'll assume one review per product and buyer." Never wait for perfect requirements.

### Step 2: Estimate

The goal is not a precise number. The goal is a **decision**: does this fit on one database, or not? Is it a reading problem or a writing problem?

You need three simple facts:

- A day has 86,400 seconds. Round to **100,000** for mental arithmetic.
- One million requests per day is about **12 per second**.
- Peak traffic is often 2 to 5 times the average. Use 3 and say so.

Example, with 10 million daily users. Each opens 8 product pages a day, and 2% write one review:

- Reads: 80 million a day, about 930 per second, about **2,800 at peak**.
- Writes: 200,000 a day, about 2 per second, about **7 at peak**.
- Storage: 200,000 reviews of about 1 KB with indexes. That is 200 MB a day and about **73 GB a year**.

Now the important part, the conclusion: "Reads are 400 times the writes. One Postgres server can take the writes and store years of data. So I don't need sharding. The work is to make reads cheap, with a good index and a cache."

An estimate without a conclusion is wasted time.

### Numbers worth remembering

These are orders of magnitude for planning, not promises. Real systems must be measured.

| Operation | Rough time |
| --- | --- |
| Read from memory | 100 ns |
| Random read from SSD | 100 µs |
| Round trip in one data centre | 0.5 ms |
| Redis `GET` from your service | about 1 ms |
| Postgres lookup by primary key | 1 to 2 ms |
| Round trip between continents | 100 to 200 ms |
| Phone on a mobile network | 50 to 100 ms or more |

Two lessons follow. Network calls dominate, so ten calls in a row are slow even if each one is fast. And distance can't be optimised in code: you move the data closer with a CDN (a network of caches near users) or another region.

### Step 3: API

Write 3 to 5 endpoints. Each needs a method, a path, and the important fields.

```http
POST /v1/products/42/reviews
Idempotency-Key: 6f1c...
{"stars": 5, "text": "Fits well"}

201 Created

GET /v1/products/42/reviews?limit=20&cursor=...
GET /v1/products/42/rating
```

Mention four things quickly, because they show experience:

- **Who is calling**: the user id comes from the token, never from the request body.
- **Retries**: what happens when the same `POST` arrives twice. Here the unique constraint stops a second review, and the repeated key returns the first answer instead of a 409.
- **Paging**: a cursor, not page numbers.
- **Errors**: the two or three that matter, such as 409 for a second review.

### Step 4: Data model

List the tables, the keys and the indexes. Start from the **queries**, not from the entities. Our queries are "reviews of one product, newest first" and "the average of one product".

- `reviews`: unique on `(product_id, user_id)`, index on `(product_id, created_at, id)`.
- `rating_summaries`: one row per product with a count and a total.

The second table is **derived data**: it can always be rebuilt from the first. Say which table is the source of truth. The full models are in the code section below.

Choose the database with one sentence: "Postgres, because I need a unique constraint and a transaction over two tables, and the size fits on one server." Popularity is not a reason. A requirement is.

### Step 5: High-level design

Draw the smallest system that meets the requirements. Then trace one read and one write through it with your finger or cursor.

```mermaid
flowchart TD
  M["Mobile app and web"] --> LB["Load balancer"]
  LB --> API["Review API, several processes"]
  API --> R["Redis: rating and first page"]
  API --> DB["Postgres primary"]
  API --> Q["Queue"]
  Q --> W["Moderation worker"]
  W --> DB
```

"A read goes to the API and looks in Redis. On a miss it reads Postgres and fills the cache. A write goes to Postgres in one transaction and returns 201. Then a worker checks the text and hides it if needed."

If a box has no part in either story, delete it.

### When each box earns its place

Interviewers often ask "why did you add that?". Each box needs a trigger:

| Box | Add it when | What it costs |
| --- | --- | --- |
| Load balancer | You need two or more servers | Almost nothing |
| Cache | Same data read very often | Stale data, invalidation |
| Queue and workers | Work can happen after the reply | Duplicates, monitoring |
| Read replica | Reads fill the primary | Replication lag |
| CDN | Same bytes for many users | Purging old copies |
| Search engine | Text search that Postgres can't do well | A second copy to sync |
| Shards | Writes or size exceed one server | Hard queries, hard moves |
| Second service | A team or scaling need differs | Network failures, versions |

The order matters too. Start at the top. Shards and extra services come last because they are the hardest to undo.

### Step 6: Choose the deep dives

If the interviewer picks a topic, follow them. If not, offer two: "The hardest parts are keeping the rating correct with parallel writes, and one very popular product. Which one would you like first?"

Good deep dives are usually about one of these:

- **Contention**: many requests want the same row, seat or counter.
- **Hot keys**: one celebrity, product or link gets most of the traffic.
- **Correctness across failures**: a crash between two writes.
- **Ordering and duplicates**: messages that arrive twice or late.
- **Growth**: the table that will not fit.

Go to the level of a real mechanism. "We use a lock" is shallow. "An atomic `UPDATE` with the arithmetic in SQL, so two transactions can't both write from the same old value" is deep.

### Step 7: Failures and operations

Walk along the arrows in your diagram. For each arrow, ask: what if this is slow, down, or answers twice?

- Redis down: read from Postgres. Can it take the full load? If not, limit the traffic or serve an older copy.
- Worker down: reviews stay unmoderated and the queue grows. Alert on the age of the oldest job.
- Postgres primary down: writes fail for the time of the failover. Reads continue from cache and replica.

Then two sentences on how you know that it works: request rate, error rate and p95 latency per endpoint, plus one **business metric**, such as reviews created per minute. And one on release: a feature flag, a small share of traffic first, and a way back.

### Step 8: Wrap up

Use the last two minutes. Repeat the main decision, its cost, and what you would do next: "With ten times the traffic, I would add a read replica first. The part I'm least sure about is moderation time, and I'd measure it."

### The trade-off words

Senior answers name both sides. These are the pairs you will use most:

| Pair | In plain words |
| --- | --- |
| Consistency or availability | During a network split: refuse, or answer with old data? |
| Latency or freshness | Fast from cache, or exact from the source? |
| Work on write or on read | Prepare the answer early, or compute it when asked? |
| Simple or scalable | Fewer parts today, or room for later? |
| Build or buy | Control, or time? |

**CAP** is the formal name of the first pair. When the network between two copies of the data breaks, a system must choose: stay consistent and refuse some requests, or stay available and risk old answers. Without a network failure, the real choice is latency or consistency.

Different parts of one system can choose differently. A payment must be consistent. A star average can be old.

> [!SENIOR]
> Use one sentence shape for every decision: "I choose **X** over **Y** because of **this requirement**. It costs us **Z**. I would change my mind if **W**." The last part is what most candidates leave out, and it is the most convincing.

### How a mobile background helps

You have lived on the other side of the API. Many backend engineers have not. Use it, in small doses:

- You know that networks fail **after** the server did the work. So you ask for safe retries without being told.
- You know that old app versions live for years. So your API changes are additive.
- You know the cost of five calls to draw one screen. So you offer one endpoint for it.
- You know that a million phones can reconnect in the same minute. So you ask for backoff with jitter (a random delay), and for limits on the server.

The risk is the opposite: talking about the app for ten minutes. Give the client one or two sentences and return to the server.

## Code examples

You will rarely write code in this round. But you must be able to defend every claim, and code is the best way to check that you really can.

### The estimate as a function

```python
def per_second(per_day: float, peak: float = 1) -> float:
    return per_day / 86_400 * peak

daily_users = 10_000_000
reads = daily_users * 8
writes = daily_users * 0.02

print(round(per_second(reads)))              # -> 926
print(round(per_second(reads, peak=3)))      # -> 2778
print(round(per_second(writes, peak=3), 1))  # -> 6.9
print(round(reads / writes))                 # -> 400

row_bytes = 1_000  # text, columns and index entries
print(round(writes * row_bytes * 365 / 1e9))  # -> 73
```

### How many requests are open at once

**Little's law** connects traffic and latency: requests in progress = requests per second multiplied by seconds per request. It tells you how many processes, threads and database connections you need.

```python
import math

def in_progress(per_second: float, seconds: float) -> float:
    return per_second * seconds

print(round(in_progress(2_800, 0.020)))  # -> 56
print(round(in_progress(2_800, 0.500)))  # -> 1400

# 90% of reads come from Redis, the rest hold a connection for 5 ms
db_reads = 2_800 * 0.10
print(math.ceil(in_progress(db_reads, 0.005)))  # -> 2
```

Look at the second line. If a dependency slows down from 20 ms to 500 ms, the same traffic needs 25 times more open requests. That is why a slow dependency can stop a healthy service, and why every network call needs a timeout.

### Availability multiplies

If a request needs four services and each works 99.9% of the time, the request works less often than any of them.

```python
def in_series(*parts: float) -> float:
    result = 1.0
    for part in parts:
        result *= part
    return result

def in_parallel(part: float, copies: int) -> float:
    return 1 - (1 - part) ** copies

print(f"{in_series(0.999, 0.999, 0.999, 0.999):.4%}")  # -> 99.6006%
print(f"{in_parallel(0.99, 2):.4%}")                   # -> 99.9900%

minutes_per_month = 30 * 24 * 60
print(round(minutes_per_month * 0.001, 1))  # -> 43.2
print(round(minutes_per_month * 0.004))     # -> 173
```

99.9% allows 43 minutes of failure a month. Four such services in a row allow 173. So you remove services from the critical path, or make them optional with a fallback. The parallel formula assumes that copies fail independently, which is rarely true: they share a region, a network and the same bug.

### The data model

```python
import os
from datetime import datetime
from sqlalchemy import (BigInteger, CheckConstraint, Identity, Index,
                        SmallInteger, UniqueConstraint, create_engine, func)
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column
from sqlalchemy.types import DateTime

class Base(DeclarativeBase):
    pass

class Review(Base):
    __tablename__ = "reviews"
    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    product_id: Mapped[int] = mapped_column(BigInteger)
    user_id: Mapped[int] = mapped_column(BigInteger)
    stars: Mapped[int] = mapped_column(SmallInteger)
    text: Mapped[str]
    hidden: Mapped[bool] = mapped_column(server_default="false")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now())
    __table_args__ = (
        UniqueConstraint("product_id", "user_id"),
        CheckConstraint("stars BETWEEN 1 AND 5", name="stars_range"),
        Index("ix_reviews_feed", "product_id", "created_at", "id"),
    )
```

The rules of the business are in the database: one review per buyer, 1 to 5 stars. A bug in one endpoint can't break them.

The index serves the main query. Postgres can read a B-tree index backwards, so it also gives "newest first" without sorting.

The summary table is small, and its key is the product:

```python
class RatingSummary(Base):
    __tablename__ = "rating_summaries"
    product_id: Mapped[int] = mapped_column(
        BigInteger, primary_key=True, autoincrement=False)
    count: Mapped[int]
    stars_total: Mapped[int]

engine = create_engine(os.environ["DATABASE_URL_SYNC"], pool_size=10)
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)
```

We store the total, not the average. A total can be updated with a simple addition. An average can't be updated without the count, and it collects rounding errors.

### A deep dive: a correct rating with parallel writes

The naive version reads the summary, adds one in Python and writes it back. Two requests that read the same old value lose one review. The fix is to let Postgres do the arithmetic, in the **same transaction** as the review:

```python
from sqlalchemy.dialects.postgresql import insert

def add_review(product_id: int, user_id: int, stars: int, text: str) -> bool:
    with Session(engine) as session, session.begin():
        new_id = session.scalar(
            insert(Review)
            .values(product_id=product_id, user_id=user_id,
                    stars=stars, text=text)
            .on_conflict_do_nothing(
                index_elements=["product_id", "user_id"])
            .returning(Review.id))
        if new_id is None:
            return False  # this buyer already has a review
        row = insert(RatingSummary).values(
            product_id=product_id, count=1, stars_total=stars)
        session.execute(row.on_conflict_do_update(
            index_elements=["product_id"],
            set_={"count": RatingSummary.count + 1,
                  "stars_total": RatingSummary.stars_total + stars}))
        return True
```

Now 60 parallel requests from 50 buyers. Ten of them are retries:

```python
from concurrent.futures import ThreadPoolExecutor

buyers = list(range(50)) + list(range(10))
with ThreadPoolExecutor(10) as pool:
    results = list(pool.map(
        lambda user: add_review(42, user, 4, "Good"), buyers))

with Session(engine) as session:
    summary = session.get(RatingSummary, 42)
    print(results.count(True), results.count(False))  # -> 50 10
    print(summary.count, summary.stars_total)         # -> 50 200
```

The retries changed nothing, and no update was lost. What is the cost? All writers of one product wait for one row. With 7 writes per second in the whole system, that is nothing. With thousands per second on **one** product, you would write only the review and let a worker add up the totals in batches.

One more detail that a careful interviewer will ask for: when the worker hides a review, it must subtract it from the summary, also in one transaction.

This is the shape of a good deep dive: the problem, the mechanism, the limit, and what comes after the limit.

## Pitfalls and interview traps

> [!TRAP]
> **Drawing before asking.** A diagram in the first two minutes answers a question nobody asked. Write the requirements first, where both of you can see them.

> [!TRAP]
> **Big-company architecture for a small problem.** Kafka, Cassandra and twelve services for 7 writes per second shows that you copy designs. Start with one service and one Postgres, and say what would make you grow.

> [!TRAP]
> **Numbers without a decision.** Five minutes of arithmetic, and then the design ignores it. After each number, say "so this means...".

> [!TRAP]
> **Naming products instead of mechanisms.** "We use Redis for that" invites the question "how?". Say which structure, which key, which expiry, and what happens when it is empty.

> [!TRAP]
> **"It is exactly once" or "it is always consistent".** These claims end badly. Say at-least-once delivery with an idempotent consumer. Say which data can be old, and for how long.

> [!WARNING]
> **Silence.** Two quiet minutes feel short to you and long to the interviewer. If you need time, say so: "Let me think about the failure case for a moment."

## Interview questions

### Q1. How do you start a system design question?

I repeat the problem in one sentence to check that I understood it. Then I ask the few questions that change the design: who uses it, which two or three features matter most, how many users, how fresh the data must be, and what must never go wrong.

I write the features that are in scope and, just as clearly, the ones that are not. If the interviewer says "you decide", I state an assumption and move on. This takes about five minutes. After that, every later choice can point back to a requirement, so the design doesn't look like a matter of taste.

### Q2. What is the difference between functional and non-functional requirements?

A functional requirement is something the system does: a buyer can write a review. A non-functional requirement is how well it does it: reading takes under 200 ms for 95% of requests, or an accepted review is never lost.

The functional ones give me the API and the tables. The non-functional ones give me the architecture. For example, "the average can be a few seconds old" allows a cache. "A review must survive a crash" means I reply only after the database commit. I also try to put a number on each one, because "fast" and "scalable" can't be tested.

### Q3. Do estimates really matter? Many people skip them.

They matter when they lead to a decision. I spend three minutes on requests per second, the ratio of reads to writes, and storage per year. If the result is 7 writes per second and 73 GB a year, I can say with confidence that one Postgres server is enough, and I don't discuss sharding.

If the result were 200,000 writes per second, the whole design would change. I round hard, 86,400 seconds becomes 100,000, and I say my assumptions, so the interviewer can correct them. What I avoid is a long calculation that the design then never uses.

### Q4. How do you choose between SQL and NoSQL?

I start with Postgres and look for a reason to leave it. It gives me transactions, unique constraints, flexible queries and JSON columns, and one server goes a long way.

A reason to leave would be a very high write rate with simple access by key, such as chat messages or sensor data. Then a wide-column or key-value store spreads the writes over many machines. The price is that I must know my queries in advance, and I lose joins and multi-row transactions, or pay extra for them. "NoSQL scales better" is not a reason on its own. The access pattern is.

### Q5. Explain CAP without the usual slogan.

Imagine two copies of the data, and the network between them breaks. A write reaches one copy. Now somebody reads from the other. The system can refuse to answer, which keeps it consistent but not available. Or it can answer with the old value, which keeps it available but not consistent. That is the whole theorem.

"Pick two of three" is misleading, because you can't choose to have no network failures. And most of the time the network works, so the daily trade-off is latency against consistency. I decide per feature: a wallet balance refuses, a star rating answers with old data.

### Q6. What is wrong with this estimate?

> "We have 50 million registered users. If each sends 10 requests per second, that is 500 million requests per second. So we need a thousand shards."

Three things. First, registered users are not active users. Perhaps 10% open the app on a given day. Second, active users are not all active at the same moment, and nobody sends 10 requests per second. A realistic number is 20 to 50 requests per **day**.

With 5 million daily users and 40 requests each, we get 200 million requests a day. That is about 2,300 per second, and about 7,000 at peak. The estimate was wrong by a factor of 70,000. Third, it jumps from requests to shards. Most requests are reads, and a cache or a replica can take those. Only writes and data size lead to shards.

### Q7. How do you decide where to put a cache?

First I ask if I need one. If the query takes 3 ms with a good index and the database is calm, a cache only adds stale data.

If reads are many and repeated, I go from the user inwards. Public, equal for all: a CDN. Shared between processes: Redis. Tiny and almost constant: the memory of the process. For each cache, I say the key, the expiry, how it is updated after a write, and what happens when it is empty or down. That last point is the important one. If the system only survives with a warm cache, the cache is part of the critical path, and I must plan for a cold start.

### Q8. Your design has a queue. Why not do the work in the request?

Because the user doesn't need to wait for it, or because it can fail for reasons that are not the user's problem. Sending an email, checking text with a slow model or resizing a photo are examples. The queue also absorbs a peak: the backlog grows for some minutes, and the database stays calm.

It is not free. Jobs can run twice, so they must be idempotent. They can be late, so I watch the age of the oldest job. The user sees "in progress" for a while, so the API needs a status. If the work takes 5 ms and must succeed together with the main write, I keep it in the request.

### Q9. How do you make the system highly available?

I look for each part that exists only once. API processes keep no state, so I run at least two behind a load balancer, in different zones. Postgres gets a standby with automatic failover. Redis gets a replica, or the system works without it.

Then I reduce what each request needs, because availability multiplies. Four services with 99.9% give about 99.6%. So optional parts get a short timeout and a fallback: no recommendations, but the page still loads. I also ask how much is needed. Going from 99.9% to 99.99% means 4 minutes of failure a month instead of 43. That needs automation and on-call people, not only servers.

### Q10. The interviewer says: now you have 100 times more traffic. What do you do?

I don't redesign everything. I ask which number grew and which part reaches its limit first. In the review service, reads would go from 2,800 to 280,000 per second at peak. Writes would go from 7 to 700.

Reads: public review pages go to a CDN with a 30-second lifetime, and that takes most of them. Then Redis, then read replicas. API processes just multiply. Writes: 700 per second is still possible on one good Postgres server. But storage becomes over 7 TB a year, so I would plan partitions and move old reviews to cheaper storage. Sharding by `product_id` is the last step, because every main query contains that key.

### Q11. The interviewer disagrees with one of your choices. How do you react?

I treat it as new information, not as an attack. I ask what worries them: "Is it the load on the row, or the extra table?" Often they have seen a failure that I didn't mention.

If they are right, I say so and change the design: "Yes, with that many writes to one product, the row becomes a bottleneck. I'd move the counting to a worker." If I still prefer my choice, I explain it once, with the requirement behind it, and name the case where their option wins. What loses points is to defend a choice with no reason, or to drop it immediately without one. Both show that there was no reasoning behind it.

### Q12. How do you use your mobile experience in a backend round without going off topic?

I use it where it changes the server. For example: a phone can lose the reply after the server has saved the data, so every create endpoint must accept a retry. Old app versions stay for years, so I add fields and don't remove them. And after an outage, all phones reconnect together, so the client uses backoff with jitter and the server limits new connections.

Each of these is one sentence, and each adds something to the design. I don't draw the app's layers or discuss its state management unless I'm asked.

### Q13. Would you begin with microservices?

Usually no. I begin with one service that has clear modules inside, and one database. It is faster to build and easier to change, and a transaction can cover several tables. At the start, I don't yet know where the right borders are.

I split when there is a concrete reason. A part needs very different scaling, such as image processing. Or a separate team wants to release on its own. Or a failure must be isolated. The split costs network calls, versioned contracts and no shared transactions. A background worker from the same code base often gives most of the benefit, and it is not a second service.

### Q14. How do you show seniority in this round, beyond the diagram?

In four ways. I connect decisions to the business: which failure loses money, and which is only ugly. I name what each choice costs and when I would change it. I describe the way there, not only the final picture: what we release first, how we move existing data, and how we go back.

And I talk about running it. Who gets an alert, on which number, and what do they do? A design with two services that three engineers can operate is better than one with nine services that nobody can. If I don't know something, I say so and explain how I would find out, for example with a load test on the riskiest part.

> [!SENIOR]
> In a real team, the result of this process is a one or two page design document: the problem, the options, the decision, the risks. If you have written one, mention it. It shows that the framework is how you work, not something you learned for the interview.

## Problem solving

### Problem 1: Estimate a photo feature

The review service gets photos. Of the 200,000 reviews a day, 30% have photos, with 2 photos each. An original is 3 MB. You also store two smaller versions of 200 KB and 30 KB. A review photo is viewed 50 times as often as it is uploaded, almost always the 30 KB version. What do you calculate, and what does it change?

#### Solution

Calculate uploads, storage and outgoing traffic, because those are the three costs of media.

```python
photos = 200_000 * 0.30 * 2
stored_mb = photos * (3 + 0.2 + 0.03)
views = photos * 50

print(round(photos))                       # -> 120000
print(round(photos / 86_400 * 3, 1))       # -> 4.2
print(round(stored_mb / 1e6 * 365))        # -> 141
print(round(views * 0.03 / 1e3))           # -> 180
print(round(photos * 3 / stored_mb * 100)) # -> 93
```

- 120,000 photos a day, about 4 per second at peak. A small group of workers can resize them.
- **141 TB a year** of storage. Compare that with 73 GB for the reviews. So photos go to object storage, never to Postgres.
- 180 GB a day of outgoing traffic, which a CDN should serve.
- 93% of the storage is originals. So the best question for the product owner is: do we need to keep them? A smaller original or a cheaper storage class after 30 days saves more than any code.

The upload itself should go directly from the phone to object storage with a presigned URL, so 3 MB bodies don't occupy the API processes.

### Problem 2: Score this mock answer

A candidate gets "design a review service". They say: "I'd use microservices: a review service, a user service, a rating service and an API gateway. Reviews go in MongoDB because it scales. Kafka connects the services. Redis caches everything. For high availability we use Kubernetes in three regions." It took 12 minutes, and the diagram is tidy. Score it, and say what to fix first.

#### Solution

Use the same table for your own practice. Give 0 (missing), 1 (mentioned) or 2 (reasoned):

| Area | Score | Why |
| --- | --- | --- |
| Scope | 0 | No questions, no limits |
| Estimates | 0 | "It scales" with no number |
| API and data | 0 | No endpoint, no key, no index |
| Diagram | 1 | Clear, but no request traced |
| Depth | 0 | No mechanism explained |
| Trade-offs | 0 | No cost named |
| Failures, operations | 1 | Regions named, no reason |
| Communication | 1 | Fluent, but one direction |

That is 3 of 16. A pass at senior level is around 11, with a 2 in depth and in trade-offs. This scale is a practice tool, not an official one.

The first fix is not technical. Ask four questions and do one estimate. With 7 writes per second, most of the boxes disappear by themselves. The second fix is depth: explain how the average stays correct when two reviews arrive together.

To practise, set a timer, speak aloud and record it. Then fill in this table while you listen. Repeat the **same** problem a few days later. The second attempt teaches more than a new problem.

## Recap

- Follow fixed steps: clarify, estimate, API, data, diagram, deep dives, failures, wrap up.
- Ask only questions that change the design, and say what is out of scope.
- One million requests a day is about 12 per second. Multiply by about 3 for the peak.
- End each estimate with a decision.
- Model the data from the queries, and name the source of truth.
- Start with the smallest design. Each box needs a trigger and has a cost.
- Spend most of the time on two deep dives, down to the mechanism and its limit.
- Say "X over Y, because of this requirement, it costs Z, I'd change it if W".
- Walk along each arrow: slow, down, or twice?
- Use your mobile experience for retries, old versions and reconnects, in one sentence each.
