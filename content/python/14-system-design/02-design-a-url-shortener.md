---
title: Design a URL Shortener
summary: "A complete case study: short code generation and collisions, a fast redirect path with Redis, click counting that survives a crash, abuse, deep links, failure modes and scaling."
level: senior
tags: [system-design, sqlalchemy, redis, caching, fastapi, analytics]
checked: 2026-12-23
---

## Overview

> "Design a service like bit.ly. A user gives a long URL and gets a short one. Anyone who opens the short one is sent to the long one. The owner can see how many clicks it got."

This is the most common warm-up question in system design. The product fits in one sentence, so there is no time lost on explaining it. But it hides four real problems:

- How do you create short, unique codes without a bottleneck?
- How do you make one very simple read extremely fast and always available?
- How do you count clicks without slowing down that read?
- How do you stop people from using your domain for fraud?

A weak answer spends twenty minutes on the first problem. A strong one solves it in five, because the **redirect** is what users feel.

The main idea to say early: **creating a link is rare and can be careful. Opening a link is frequent and must be simple.** The two paths have different needs, so we design them separately.

## Requirements and estimates

### Questions that change the design

| Question | Assumption here |
| --- | --- |
| Can users choose their own code? | Yes, a custom alias |
| Can links expire or be disabled? | Yes, both |
| Can the target change later? | Yes, by the owner |
| Must click counts be exact? | No, but not lost in a normal crash |
| Are links private? | No, anyone with the link can open it |
| Same long URL twice: same code? | No, each owner gets their own |

Reusing one code for the same URL looks efficient. But two owners need separate statistics, and one of them may disable the link. So each request creates a new link.

### Functional requirements

1. A signed-in user creates a short link, with an optional alias and expiry.
2. Opening the link redirects to the target.
3. The owner can change the target, disable the link and see clicks per day.

### Non-functional requirements

| Requirement | Target |
| --- | --- |
| Redirect time on the server | p95 under 20 ms |
| Redirect availability | 99.99%, more important than creation |
| New link works | Immediately after creation |
| Disabled link stops | Within one minute |
| Click counts | Up to a minute late |

Out of scope: billing, teams, link previews, detailed audience analytics.

### Estimates

Assume 10 million new links a month, and 100 clicks per link.

```python
month = 30 * 86_400
new_links, clicks = 10_000_000, 1_000_000_000

print(round(new_links / month, 1))   # -> 3.9
print(round(clicks / month))         # -> 386
print(round(clicks / month * 5))     # -> 1929

links_5_years = new_links * 12 * 5
print(f"{links_5_years:,}")                 # -> 600,000,000
print(round(links_5_years * 500 / 1e9))     # -> 300
print(round(clicks * 100 / 1e9))            # -> 100
```

In words: 4 new links per second, about 400 redirects per second, and about 2,000 at a peak of five times the average. After five years: 600 million links, 300 GB at 500 bytes each. Raw click records would add 100 GB every **month**.

What follows from this?

- One Postgres server can hold all links and take all writes. No sharding.
- Reads are 100 to 1, and most hit a small set of popular links. A cache works very well.
- The clicks are the big data, not the links. So we store totals, not one row per click.

## API and data model

### The endpoints

| Endpoint | Reply |
| --- | --- |
| `POST /v1/links` | 201 with the code, 409 if the alias is taken |
| `PATCH /v1/links/{code}` | 200, change target or disable |
| `GET /v1/links/{code}/clicks` | 200, totals per day |
| `GET /{code}` | 302, 404 or 410 |

The first three need a token, and the owner id comes from that token. The last one is public. It lives on a short domain of its own, such as `sho.example`, separate from the domain of the website and its cookies.

404 means that the code never existed. **410 Gone** means that it existed and is now expired or disabled.

### Which redirect status?

This is a favourite question, because it looks like trivia but decides the design.

| Status | Browser behaviour | Effect for us |
| --- | --- | --- |
| 301, 308 | Permanent, may be cached for long | Later clicks never reach us |
| 302, 307 | Temporary, asks again each time | Every click is counted |

Choose **302**. The owner can change the target, disable the link and count clicks. The price is one more round trip for each click, and more load on our servers. If you only need a permanent move and no statistics, 301 is cheaper.

With 307 and 308, the browser must also keep the HTTP method. For links opened with `GET`, this makes no difference.

### The models

```python
import os
from datetime import date, datetime
from sqlalchemy import BigInteger, DateTime, String, create_engine, func
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

class Base(DeclarativeBase):
    type_annotation_map = {datetime: DateTime(timezone=True)}

class Link(Base):
    __tablename__ = "links"
    code: Mapped[str] = mapped_column(String(30), primary_key=True)
    url: Mapped[str] = mapped_column(String(2048))
    owner_id: Mapped[int] = mapped_column(BigInteger, index=True)
    disabled: Mapped[bool] = mapped_column(server_default="false")
    expires_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())

class ClickDaily(Base):
    __tablename__ = "click_daily"
    code: Mapped[str] = mapped_column(String(30), primary_key=True)
    day: Mapped[date] = mapped_column(primary_key=True)
    clicks: Mapped[int] = mapped_column(BigInteger)

class StreamPosition(Base):
    __tablename__ = "stream_positions"
    stream: Mapped[str] = mapped_column(String(50), primary_key=True)
    last_id: Mapped[str] = mapped_column(server_default="0-0")
```

The code is the primary key. It never changes, it is what every redirect searches for, and one index is enough. The primary key also guarantees uniqueness, for random codes and custom aliases alike.

`StreamPosition` belongs to click counting. We come back to it in the third deep dive.

## Architecture

```mermaid
flowchart TD
  U["Browser or app"] --> LB["Load balancer"]
  LB -->|open a link| RD["Redirect service"]
  LB -->|manage links| API["Link API"]
  RD --> RE["Redis: links and click stream"]
  RD -->|cache miss| DB["Postgres"]
  API --> DB
  API -->|delete cached link| RE
  RE --> W["Click worker"]
  W --> DB
```

One code base, three processes: the API, the redirect service and the worker. They are deployed separately because they have different needs. A bad release of the API must not break millions of existing links.

Trace the two paths aloud:

- **Create**: check the URL, insert the row, delete any cached "not found" for that code, return 201.
- **Open**: look in Redis. On a miss, read Postgres and fill Redis. Add a click to the stream. Return 302.

## Deep dive 1: creating the code

### The options

We need short codes from the 62 characters `0-9`, `A-Z`, `a-z`. This is called **base62**. Seven characters give about 3.5 trillion codes.

| Way | Good | Bad |
| --- | --- | --- |
| Hash of the URL, cut to 7 | Same URL, same code | Collisions, no separate owners |
| Counter in base62 | Never collides | Easy to guess the next one |
| Random | Simple, no coordination | Rare collision, so retry |
| Codes made in advance | No collision when creating | One more service to run |

We choose **random codes with a unique constraint**. If the insert finds that the code exists, we try another one. The database is the judge, so there is no race between "check" and "insert".

### How often do random codes collide?

```python
space = 62 ** 7
stored = 600_000_000
print(f"{space:,}")                        # -> 3,521,614,606,208
print(f"1 in {space / stored:,.0f}")       # -> 1 in 5,869
print(f"{stored ** 2 / 2 / space:,.0f}")   # -> 51,113
```

When 600 million links exist, one new insert in about 5,900 finds a used code. Over five years, that is about 51,000 collisions in total. So a collision **will** happen, and the code must handle it. But the cost is one extra insert, so nobody notices.

The same number has a second meaning. Someone who tries random codes finds a real link once in 5,869 tries. With 1,000 requests per second, that is about 10 links a minute. **A short link is not a secret.** For private content, the target itself must check who is asking.

### The implementation

```python
import secrets
import string
from collections.abc import Callable
from sqlalchemy.dialects.postgresql import insert

ALPHABET = string.digits + string.ascii_letters

class AliasTaken(Exception):
    pass

def new_code() -> str:
    return "".join(secrets.choice(ALPHABET) for _ in range(7))

def create_link(session: Session, url: str, owner_id: int,
                alias: str | None = None, expires_at: datetime | None = None,
                make_code: Callable[[], str] = new_code) -> Link:
    for _ in range(5):
        link = session.scalar(
            insert(Link)
            .values(code=alias or make_code(), url=url,
                    owner_id=owner_id, expires_at=expires_at)
            .on_conflict_do_nothing(index_elements=["code"])
            .returning(Link))
        if link is not None:
            return link
        if alias:
            raise AliasTaken(alias)
    raise RuntimeError("no free code after 5 tries")
```

`secrets` uses the random source of the operating system. The `random` module is predictable, so an attacker could work out the next codes.

`ON CONFLICT DO NOTHING` returns no row when the code exists. It doesn't raise an error, so the transaction stays usable for the next try.

We can prove the retry with a fake generator that returns a used code first:

```python
engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)

with Session(engine) as session, session.begin():
    create_link(session, "https://example.com/a", 1, alias="aaaaaaa")
    fake = iter(["aaaaaaa", "bbbbbbb"])
    link = create_link(session, "https://example.com/b", 1,
                       make_code=lambda: next(fake))
    print(link.code)  # -> bbbbbbb
    try:
        create_link(session, "https://example.com/c", 2, alias="aaaaaaa")
    except AliasTaken as error:
        print("taken:", error)  # -> taken: aaaaaaa
```

If five tries in a row fail, the space is filling up or something is broken. Raise an error and an alert. The planned solution is to use 8 characters for new links, which gives 62 times more space. Old codes keep working.

### When a counter is the better answer

Some interviewers want the counter version. Take a number from a Postgres sequence and write it in base62:

```python
import string

ALPHABET = string.digits + string.ascii_letters

def to_base62(number: int) -> str:
    text = ""
    while True:
        number, rest = divmod(number, 62)
        text = ALPHABET[rest] + text
        if number == 0:
            return text

print(to_base62(0))            # -> 0
print(to_base62(600_000_000))  # -> EBxpm
print(to_base62(600_000_001))  # -> EBxpn
```

There are no collisions, and the codes start short. But anyone can count your links and visit all of them in order. You can hide the order with a reversible shuffle of the number, which adds a secret and some code.

If one sequence were a bottleneck, each server could take a **block** of 1,000 numbers at a time.

> [!SENIOR]
> Say why you stop here: "Both ways work at this scale. Random needs no coordination between servers, so it also survives sharding. I'd choose it and spend the time on the redirect." Knowing when a decision is good enough is part of what they score.

## Deep dive 2: the redirect path

### Cache-aside, with three kinds of answer

The redirect asks one question: "what does this code mean now?". The answer is a target, "never existed" or "gone". We cache all three:

- **Found**: up to one day, but never longer than the link's own expiry.
- **Unknown or gone**: one minute. This is **negative caching**. Without it, every click on a dead link that is still shared goes to Postgres. It doesn't stop a bot that tries random codes, because each code is a new miss. Limit the requests per IP address for that.

```python
import json
import random
from datetime import UTC
import redis

cache = redis.Redis.from_url(os.environ["REDIS_URL"], decode_responses=True,
                             socket_timeout=0.2)
CLICKS = "shortener:clicks"

def load(code: str) -> tuple[int, str | None, int]:
    """Return status, target and how many seconds to cache it."""
    with Session(engine) as session:
        link = session.get(Link, code)
    if link is None:
        return 404, None, 60
    now = datetime.now(UTC)
    if link.disabled or (link.expires_at and link.expires_at <= now):
        return 410, None, 60
    seconds = 86_400 - random.randrange(3_600)
    if link.expires_at:
        left = int((link.expires_at - now).total_seconds())
        seconds = max(1, min(seconds, left))
    return 302, link.url, seconds
```

The random part of the lifetime is **jitter**. It stops many links from expiring in the same second.

Now the function around it. Redis is an optimisation, so an error in Redis must never become an error for the user:

```python
def resolve(code: str) -> tuple[int, str | None]:
    key = f"shortener:link:{code}"
    try:
        if cached := cache.get(key):
            status, url = json.loads(cached)
            return status, url
    except redis.RedisError:
        pass  # count it in a metric, then use Postgres
    status, url, seconds = load(code)
    try:
        cache.set(key, json.dumps([status, url]), ex=seconds)
    except redis.RedisError:
        pass
    return status, url

def forget(code: str) -> None:
    try:
        cache.delete(f"shortener:link:{code}")
    except redis.RedisError:
        pass  # the row is saved: let a job delete the key later

def record_click(code: str) -> None:
    at = datetime.now(UTC).isoformat()
    try:
        cache.xadd(CLICKS, {"code": code, "at": at},
                   maxlen=5_000_000, approximate=True)
    except redis.RedisError:
        pass  # a lost click is better than a broken link
```

### The endpoints

```python
import re
from fastapi import FastAPI, HTTPException, Response
from pydantic import BaseModel, HttpUrl

app = FastAPI()
CODE = re.compile(r"[0-9A-Za-z_-]{4,30}")

class NewLink(BaseModel):
    url: HttpUrl
    alias: str | None = None

@app.post("/v1/links", status_code=201)
def create(body: NewLink) -> dict[str, str]:
    if body.alias and not CODE.fullmatch(body.alias):
        raise HTTPException(422, "alias: 4 to 30 letters, digits, _ or -")
    try:
        with Session(engine) as session, session.begin():
            link = create_link(session, str(body.url), 1, body.alias)
            code = link.code
    except AliasTaken:
        raise HTTPException(409, "alias is taken") from None
    forget(code)
    return {"code": code}
```

The owner id is fixed to 1 here to keep the example short. In the real service, it comes from the token, and `NewLink` also accepts an expiry and uses the stricter URL check shown later.

Why `forget` after creating? Somebody may have opened `summer-sale` just before it existed. Then "not found" is in the cache for a minute, and the new link looks broken. Note the order: first commit, then delete.

```python
@app.api_route("/{code}", methods=["GET", "HEAD"], include_in_schema=False)
def open_link(code: str) -> Response:
    if not CODE.fullmatch(code):
        raise HTTPException(404)
    status, url = resolve(code)
    if url is None:
        raise HTTPException(status)
    record_click(code)
    return Response(status_code=status, headers={
        "Location": url, "Cache-Control": "no-store"})
```

This route matches almost any path, so declare it **last**. `HEAD` is there because link checkers and chat apps use it, and FastAPI doesn't add it to a `GET` route. In production, you would not count `HEAD` requests or known bots as clicks.

Let us try it, including the negative cache:

```python
from fastapi.testclient import TestClient

for name in ("summer-sale", "unknown1"):
    forget(name)
cache.delete(CLICKS)
client = TestClient(app, follow_redirects=False)

print(client.get("/summer-sale").status_code)  # -> 404
body = {"url": "https://example.com/sale", "alias": "summer-sale"}
print(client.post("/v1/links", json=body).status_code)  # -> 201
print(client.post("/v1/links", json=body).status_code)  # -> 409

reply = client.get("/summer-sale")
print(reply.status_code, reply.headers["location"])
# -> 302 https://example.com/sale
print(cache.ttl("shortener:link:summer-sale") > 80_000)  # -> True
print(client.get("/unknown1").status_code)  # -> 404
print(cache.get("shortener:link:unknown1"))  # -> [404, null]
```

### Changing and disabling a link

`PATCH` updates the row, commits, then calls `forget`. There is still a small race. A redirect may have read the old row just before the commit, and may write it into Redis just after our delete. Then the old target could live for a day.

"Stops within one minute" is a requirement, so close the gap. A simple way is to delete the key a second time after a few seconds, from a background job. The same job repeats a delete that failed because Redis was down. Another way is a shorter lifetime: with 60 seconds, the worst case is one minute, and the hit rate for popular links is still high.

### The very popular link

A famous person posts one link, and it gets 50,000 requests per second. All of them ask Redis for the **same** key, so more Redis servers don't help. This is a **hot key**.

Two layers solve it:

1. **A small cache in each process**, a few thousand links for 5 seconds. With 20 processes, Redis gets at most about 4 requests per second for that link, not 50,000.
2. **A CDN** that keeps the 302 for some seconds (`Cache-Control: s-maxage=30`). Then most requests never reach us. The price is that clicks must be counted from the CDN logs.

Both add seconds to the time until a disabled link stops. Say this aloud, and check it against the requirement.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** short links meet your world in Universal Links and App Links. If your app is registered for the short domain, the system opens the app directly, and our redirect service never sees the click. So the app needs an API call to resolve the code, and that endpoint must record the click. The association files under `/.well-known/` must be served without a redirect, so they need their own routes.

## Deep dive 3: counting clicks

### Why not in the request?

The simple way is an `UPDATE ... SET clicks = clicks + 1` during the redirect. It has two problems. The redirect now needs Postgres for each click, so the cache is useless. And a popular link makes all requests wait for one row lock.

So the redirect only **appends** a small event to a Redis Stream, which is an append-only log. A worker reads events in batches and adds the totals to Postgres. A thousand clicks on one link become one update.

```mermaid
sequenceDiagram
  participant R as Redirect
  participant S as Redis Stream
  participant W as Worker
  participant DB as Postgres
  R->>S: append click
  W->>DB: lock and read last position
  W->>S: read events after it
  W->>DB: add totals, save new position
  W->>DB: commit
```

### Not counting twice after a crash

The danger is a crash in the middle. If the worker saves the totals, dies, and reads the same events again, clicks are counted twice.

The solution is to store the **position in the stream** in the same transaction as the totals. Either both are saved, or neither is.

```python
from collections import Counter

def consume(limit: int = 1_000, crash: bool = False) -> int:
    with Session(engine) as session, session.begin():
        position = session.get_one(
            StreamPosition, CLICKS, with_for_update=True)
        reply = cache.xread({CLICKS: position.last_id}, count=limit)
        if not reply:
            return 0
        events = reply[0][1]
        totals = Counter(
            (event["code"], date.fromisoformat(event["at"][:10]))
            for _, event in events)
        rows = insert(ClickDaily).values([
            {"code": code, "day": day, "clicks": clicks}
            for (code, day), clicks in sorted(totals.items())])
        session.execute(rows.on_conflict_do_update(
            index_elements=["code", "day"],
            set_={"clicks": ClickDaily.clicks + rows.excluded.clicks}))
        position.last_id = events[-1][0]
        if crash:
            raise RuntimeError("worker died before commit")
        return len(events)
```

The row lock on the position has a second use. If two workers start by mistake, the second one waits, and then reads the new position. It can't process the same events.

```python
from sqlalchemy import select

with Session(engine) as session, session.begin():
    session.add(StreamPosition(stream=CLICKS))
cache.delete(CLICKS)
for _ in range(250):
    client.get("/summer-sale")

try:
    consume(crash=True)
except RuntimeError as error:
    print(error)  # -> worker died before commit

print(consume(limit=200), consume(limit=200), consume())  # -> 200 50 0
with Session(engine) as session:
    print(session.scalar(select(func.sum(ClickDaily.clicks))))  # -> 250
```

250 clicks, one crash, and the total is 250.

### What can still be lost?

Be honest about the limits:

- With its append-only file switched on, Redis writes to disk once per second. A crash can lose about the last second of clicks. With snapshots only, it can lose minutes.
- The stream has a maximum length of about 5 million events. If the worker is down for longer than that covers, the oldest events are gone. At 2,000 per second, that is about 40 minutes. So alert on the delay long before.
- If Redis is down, redirects work, but clicks are not recorded.
- If Redis may evict any key when memory is full, it can drop the whole stream. Choose a policy that evicts only keys with an expiry, such as `volatile-lru`.

For statistics, this is acceptable. If customers **pay per click**, it is not. Then use a durable log such as Kafka or a queue such as SQS, and keep the raw events in object storage so that you can count again.

## Abuse and security

A shortener hides the real address, so fraud finds it quickly. One wave of phishing can put your domain on block lists, and then **all** links stop working. This is a business risk, not a detail.

First, check the URL when it is created:

```python
from typing import Annotated
from pydantic import AfterValidator, HttpUrl, TypeAdapter, ValidationError

def check(url: HttpUrl) -> HttpUrl:
    host = (url.host or "").lower().rstrip(".")
    if host == "sho.example" or host.endswith(".sho.example"):
        raise ValueError("a short link to a short link")
    if url.username or url.password:
        raise ValueError("user names in the address are not allowed")
    return url

Target = TypeAdapter(Annotated[HttpUrl, AfterValidator(check)])

for text in ["https://example.com/a?b=1", "javascript:alert(1)",
             "https://sho.example/abc", "https://bank.example@evil.example/"]:
    try:
        print("ok", Target.validate_python(text))
    except ValidationError as error:
        print("no", error.errors()[0]["type"])
```

```text
ok https://example.com/a?b=1
no url_scheme
no value_error
no value_error
```

The last example looks like a bank, but the real host is `evil.example`. The part before `@` is only a user name.

Then the rest of the defence:

- Compare new targets with a list of known bad sites, and check again later. A page can turn bad after it was approved.
- Limit how many links one account and one IP address can create.
- Let anyone report a link, and give the support team a fast way to disable it.
- Reserve words such as `login`, `admin` and `docs`, so nobody takes them as an alias.
- Check ownership on `PATCH` and on statistics. Reply 404 for a link of someone else.

If you later add link previews, your server fetches a URL that a user chose. This opens a new attack called **SSRF**: the URL can point inside your own network. Run the fetch in an isolated worker that can't reach internal addresses.

Clicks with IP addresses are personal data. We store only totals per day, which avoids most of the problem.

## Failure modes

| What fails | What users see | What we do |
| --- | --- | --- |
| Redis | Slower redirects, no clicks | Short timeout, read Postgres |
| Postgres primary | No new links | Cached links work, replica for misses |
| Click worker | Old statistics | Alert on delay, restart, catch up |
| Link API release | Can't manage links | Redirects run separately |
| Whole region | Everything stops | Second region with a replica |

The first row needs one more thought. Can Postgres take 2,000 reads per second by primary key? Yes, one server with enough memory does that well. But each redirect process has a limited connection pool. So the timeout for Redis must be short, or all threads wait for a dead Redis instead of using Postgres. A circuit breaker, which stops calling after repeated errors, helps here.

> [!SENIOR]
> Test this before you claim it. Turn Redis off in staging under a realistic load and watch the redirect latency. Many systems discover during the incident that their "optional" cache is not optional.

## Scaling, monitoring and rollout

### What breaks first when traffic grows

| Growth | First limit | Next step |
| --- | --- | --- |
| 10 times the clicks | Processes, hot keys | More processes, local cache, CDN |
| 10 times the links | 3 TB of data | Delete or archive expired links |
| Users on other continents | Distance, 150 ms | Read replica and Redis per region |
| 100 times the links | One primary server | Shard by a hash of the code |

Sharding fits this system unusually well, because each redirect contains the code. The query that suffers is "all links of one owner", which would touch all shards. A second small table, sharded by owner, solves it.

### What to watch

- Redirect p95 and p99 latency, and the rate of 5xx. This is the main alert.
- Cache hit rate. A sudden drop predicts database load.
- The rate of 404. A rise means a scanner or a bug.
- Delay of the click worker, in seconds.
- Links created per account, for abuse.

Also open a known link from outside every minute. This finds DNS and certificate problems that internal metrics miss.

### Rollout

If you replace an existing shortener, copy the old links first. Then let the new service answer a small share of traffic, and compare its target with the old one for each code. A wrong redirect is worse than a slow one.

## Pitfalls and interview traps

> [!TRAP]
> **"I check if the code exists, then insert it."** Two servers can check at the same moment, and both see that it is free. Let the unique constraint decide.

> [!TRAP]
> **Cutting an MD5 of the URL to 7 characters.** Cutting brings back collisions, so you still need the retry. And two owners of the same URL get the same link.

> [!TRAP]
> **Forgetting the negative cache, or forgetting to clear it.** Without it, every click on a dead link reaches your database. With it, a new alias can answer 404 for a minute unless creation deletes the key.

> [!WARNING]
> **Reusing codes of expired links.** An old printed poster would suddenly open somebody else's page. With 3.5 trillion codes, there is no need to reuse any.

## Interview questions

### Q1. How do you generate the short code?

I generate 7 random characters from base62 with a secure random source, and I insert the row with a unique constraint on the code. If the insert reports a conflict, I try again with a new code.

Seven characters give 3.5 trillion codes. With 600 million links stored, one insert in about 5,900 needs a second try, so the cost is almost zero. It needs no coordination between servers. The alternative is a counter in base62, which never collides. But it is guessable, and it needs a shared sequence. I would choose the counter if the shortest possible codes were the priority.

### Q2. Why 302 and not 301?

A 301 is permanent, so browsers may cache it for a long time. After the first click, that user goes straight to the target and we never see them again. We lose the click count, and we can't change or disable the link for them.

A 302 is temporary, so the browser asks us each time. I also send `Cache-Control: no-store` to be explicit. The cost is an extra round trip and more traffic for us. For a pure "this page has moved for ever" case without statistics, 301 is correct and cheaper.

### Q3. Which database would you use, and why?

Postgres. The main access is a lookup by primary key, which any database does well. But creation needs a guarantee that a code is unique. Management needs normal queries, such as all links of one owner. The size is 300 GB after five years and 4 writes per second, so one server is enough.

A key-value store such as DynamoDB is also a good answer, because the redirect only needs a key. It needs a conditional write for uniqueness and a secondary index for the owner's list. I'd start with the one that my team already operates.

### Q4. What is wrong with this code?

```python
def open_link(code):
    url = cache.get(code)
    if url is None:
        url = db.find_url(code)
        cache.set(code, url)
    db.execute("UPDATE links SET clicks = clicks + 1 WHERE code = :c",
               {"c": code})
    return RedirectResponse(url, status_code=301)
```

Several things. For an unknown code, `url` is `None`. The Redis client refuses to store it, and the user gets a 500 instead of a 404. The cache entry has no expiry, so a disabled link works for ever. The key has no prefix, so it can clash with other data in Redis.

The `UPDATE` writes to the database on every click, so the cache saves little, and popular links wait for one row lock. The 301 hides later clicks, so the counter is wrong anyway. And there is no expiry check and no fallback if Redis is down. I'd fix the `None` first, because it is visible to users today.

### Q5. How do you count clicks without slowing the redirect?

The redirect appends an event to a stream and returns. A worker reads events in batches, sums them per link and day, and adds the totals with one upsert. A thousand clicks on one link become one row change.

To avoid double counting after a crash, the worker saves its position in the stream in the same Postgres transaction as the totals. If it dies before the commit, both are rolled back, and the next run repeats the batch safely. If clicks were billed, I'd use a durable log instead of Redis and keep the raw events.

### Q6. A user creates a custom alias, opens it at once, and gets a 404. Why?

The most likely cause is negative caching. Somebody opened that code before it existed, perhaps the user, to see if it was free. "Not found" is then cached for a minute. The fix is to delete the cache key after the commit that creates the link.

There are two other candidates. With a local cache in each process, another process can still hold the old "not found", so keep negative entries there very short, or don't store them. And with read replicas, the copy may be behind. On a miss in the replica, I ask the primary before I answer 404. I'd check which one it is with the logs of that request.

### Q7. How do you handle expired links?

At read time. The redirect compares `expires_at` with the current time and answers 410. The cache lifetime is never longer than the remaining time, so Redis can't serve an expired link. This is correct even if no cleanup ever runs.

Then a scheduled job removes old rows in small batches, for example 90 days after expiry, so the owner can still see statistics or extend the link. I don't give the code to somebody else, because old posters and messages still contain it. To be sure of that, I keep a small record of used codes, or I accept the tiny chance that a random code repeats one.

### Q8. One link gets 50,000 requests per second. What happens?

All of these requests hit one key, so they land on one Redis server, and adding servers doesn't spread them. Redis may survive, but it becomes a risk for all the other links.

I add a cache inside each process with a lifetime of about 5 seconds. Then Redis sees a few requests per second for that link. If that is not enough, a CDN keeps the redirect for 30 seconds, and we count clicks from its logs. The click stream also needs attention: at that rate, 5 million events are less than two minutes. So each process should add up clicks for a second and send one event with a number.

### Q9. How do you prevent abuse?

In layers. At creation: only `http` and `https`, no links to our own domain, no user names in the address, a check against known bad sites, and limits per account and IP. New accounts get lower limits.

After creation: check targets again, because a page can change. Accept reports, and let support disable a link within a minute. Watch for patterns, such as one account with thousands of links to one new domain.

The reason is not only the victims. If browsers and mail providers block our domain, every customer's links stop. So I might put free users and paying customers on different short domains.

### Q10. How do short links work with a mobile app?

If the short domain is registered for Universal Links on iOS or App Links on Android, the system opens the app and passes it the URL. Our redirect service is not called. So the app must resolve the code with an API request, and that endpoint should record the click with a source such as "app".

The domain must serve the association files under `/.well-known/` directly, without a redirect. A catch-all route such as `/{code}` can break that by accident, so I'd add a test for it. If the app can't resolve the code, because it is offline or has an old version, it should open the link in the browser as a fallback.

### Q11. How would you run this in several regions?

Reads everywhere, writes in one place. Each region has the redirect service, its own Redis, and a read replica of Postgres. Creation goes to the primary region, which adds perhaps 150 ms to a rare operation.

The problem is freshness. A new link may not be in the replica yet, so on a miss I ask the primary. A disabled link must be removed from every region's cache, so I publish the change to all of them, and I keep the lifetime short in case a message is lost. Clicks are counted per region and added together. I would avoid writes in several regions, because two of them could then give out the same alias.

### Q12. Redirect errors rise after a release. What do you do?

First I roll back, then I investigate. The redirect service is separate and small, so a rollback is quick and doesn't affect link management.

Then I look at which status rises. 5xx with slow responses points to Postgres or Redis. 404 points to a change in how codes are read, for example lower-casing the path, which destroys base62 codes. Afterwards, I add the missing protection: a canary release that gets 1% of traffic and stops automatically, and a test with a set of real codes.

### Q13. Would you build this or buy it?

For most companies, buy. Link shortening is not what makes them different, and the hard part, fighting abuse and protecting the domain's reputation, never ends. A service costs less than one engineer.

I would build if the links are part of the product: millions of links where the price per link matters, or strict privacy rules about click data. In both cases, I'd use our **own domain** from the first day. The codes are public for ever. If we own the domain and can export the links, we can change the provider later.

## Problem solving

### Problem 1: Five million push messages

Marketing sends a push message with one new short link to 5 million phones at 18:00. About 10% open it, most of them within the first minute. Estimate the peak, find what breaks, and say what you change.

#### Solution

500,000 opens in 60 seconds is about 8,300 per second on average, and perhaps 15,000 in the worst second. The normal peak is 2,000.

What breaks:

- **A cold cache.** The link is new. In the first milliseconds, hundreds of requests miss together and all query Postgres. This is a **stampede**.
- **Capacity.** Automatic scaling needs minutes. The peak is over by then.
- **The hot key**, and a burst in the click stream.

What to change, cheapest first:

1. Send the message over ten minutes instead of one. Ask marketing first, because this may solve everything.
2. Put the link into the cache when the campaign is saved.
3. Use the local cache in each process, and let only one request per process load a missing key (single flight).
4. Add processes before 18:00, on a schedule.

And look beyond your own service. The same half a million people arrive at the **target page** one second later. If it is also ours, that page is the real problem.

### Problem 2: Unique visitors

The owner wants "unique visitors per day", not only clicks. Storing every visitor id for each link and day is too large. An error of about 1% is fine. What do you use?

#### Solution

Use a **HyperLogLog**, a structure that estimates how many different values it has seen. It needs at most about 12 KB, for a hundred visitors or a hundred million. Redis has it built in.

```python
import os
import redis

r = redis.Redis.from_url(os.environ["REDIS_URL"])
key = "shortener:visitors:summer-sale:2026-12-01"
r.delete(key)

with r.pipeline(transaction=False) as pipe:
    for number in range(100_000):
        pipe.pfadd(key, f"visitor-{number}")
        if number % 2 == 0:
            pipe.pfadd(key, f"visitor-{number}")  # opens it twice
    pipe.execute()

unique = r.pfcount(key)
print(abs(unique - 100_000) / 100_000 < 0.02)  # -> True
print(r.memory_usage(key) < 20_000)            # -> True
r.delete(key)
```

Adding the same visitor twice changes nothing, so a repeated event after a crash does no harm. You can also merge days: `PFCOUNT` with seven keys gives unique visitors per week. Adding the seven daily numbers would be wrong.

The limits: you can't list the visitors or remove one. The visitor id must also respect privacy, for example a hash with a secret that changes each day. Then you can't merge days any more. That is a real trade-off to put to the product owner.

## Recap

- Creation is rare and careful. The redirect is frequent and simple. Design and deploy them separately.
- Random 7-character codes plus a unique constraint and a retry are enough. A short link is not a secret.
- Use 302 with `no-store`, so that you can count, change and disable.
- Cache found, unknown and gone links. Delete the key after each commit that changes a link.
- Treat Redis as optional: short timeout, fall back to Postgres, and test it under load.
- A hot link needs a cache in the process or a CDN, not more Redis servers.
- Append clicks to a stream, add them up in batches, and save the position with the totals.
- Abuse can block your whole domain. Check at creation, check again, and disable quickly.
- Sharding by code is easy because every redirect contains it. You don't need it at the start.
