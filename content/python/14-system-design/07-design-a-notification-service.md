---
title: Design a Notification Service
summary: "One service that accepts an event once, decides who may be told and how, and delivers push, email and SMS through providers that are slow, limited and sometimes down."
level: senior
tags: [system-design, notifications, queues, sqlalchemy, redis, push]
checked: 2026-12-23
---

## Overview

> "We have ten backend services. Each one sends its own push messages and emails. Users complain about duplicates and night-time marketing. Design one notification service for all of them."

A **notification service** is the one place that talks to the user's phone, inbox and SMS. Other services say what happened. This service decides whether to tell the user, on which **channel** (push, email, SMS, in-app), and when.

It looks like "call Apple and Google in a worker". The interview is about the rest:

- A caller retries, and the user must not get two messages.
- A marketing campaign to 8 million people must not delay a login code.
- A provider is down for 20 minutes, and nothing may be lost or sent too late.
- The user said no to marketing, and it is 03:00 where they live.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** you know the last metre: asking permission, getting the APNs or FCM token, handling the tap. This design is everything before it. Two facts you know become server rules: a token can change or die at any time, and a push is never guaranteed to arrive.

## Requirements and estimates

### Questions I would ask first

| Question | Assumption here |
| --- | --- |
| Which channels? | Push, email, SMS and an in-app inbox |
| Who sends? | Internal services only, not third parties |
| How fast? | Login codes in seconds, marketing within an hour |
| How strict on duplicates? | Rare duplicates are acceptable, lost codes are not |
| Do we build the email or SMS network? | No, we use providers |

**Functional:** accept a notification request, respect preferences and quiet hours, render a template in the user's language, deliver, retry, show an inbox, run campaigns, record what happened.

**Non-functional:** a login code reaches the provider within 5 seconds (p99). An accepted request is never lost. A slow provider or a big campaign never blocks another channel or a more urgent message.

**Out of scope:** the campaign editor for the marketing team, audience selection, and analytics beyond simple counts.

### Numbers

Assume 10 million registered users and 3 million daily active users.

| Item | Calculation | Result |
| --- | --- | --- |
| Transactional | 3M x 5 a day | 15M a day, about 175 a second |
| Transactional peak | 5 x the average | about 900 a second |
| Campaign | 8M users in 1 hour | about 2,200 a second |
| Pushes in a campaign | 1.4 devices per user | about 3,100 a second |
| Storage | 23M a day x about 1 KB | about 23 GB a day |

Three conclusions:

1. **The campaign, not normal traffic, sets the peak.** So it needs its own lane.
2. **Sending is waiting.** If a provider answers in 100 ms, one async worker with 100 requests in flight can do up to 1,000 a second. In practice I plan for about half, so 7 or 8 worker processes cover the campaign.
3. **Storage grows quickly.** The data needs an expiry date from day one.

There is also a limit that we don't control. FCM's default quota is 600,000 messages a minute for a project, so 10,000 a second. We are below it, but two campaigns together with a retry storm might not be.

## API

The internal API takes an intention, not a finished text. The caller doesn't choose the channel and doesn't know the user's token.

```http
POST /v1/notifications HTTP/1.1
Content-Type: application/json

{
  "user_id": 42,
  "kind": "order_delivered",
  "dedupe_key": "order:7:delivered",
  "params": {"order_id": 7, "shop": "Corner Bakery"},
  "expires_at": "2026-12-23T18:00:00Z"
}
```

The answer is `202 Accepted` with an id. It means "saved, and we will work on it", not "delivered".

`dedupe_key` is the important field. It names the **fact**, so a retry of the same fact has the same key. A random UUID made on each try would not help.

The other endpoints:

| Endpoint | For |
| --- | --- |
| `PUT /v1/devices/{installation_id}` | The app registers or refreshes its push token |
| `GET, PATCH /v1/me/preferences` | Settings screen in the app |
| `GET /v1/me/inbox?cursor=` | In-app inbox, keyset pagination |
| `POST /v1/webhooks/email` | Bounces and complaints from the provider |
| `POST /v1/campaigns` | Marketing, with start time and audience |

A service that already publishes events, as in the Messaging, Events and the Outbox topic, needs no HTTP call. The notification service consumes `OrderDelivered` and creates the same row, with the event id as the dedupe key.

## Data model

Four ideas, four tables: what we want to say, one attempt target, where the user can be reached, and what they allow.

```python
import os
from datetime import UTC, datetime, timedelta

from sqlalchemy import DateTime, ForeignKey, Index, UniqueConstraint, create_engine
from sqlalchemy import func, or_, select, text, update
from sqlalchemy.dialects.postgresql import JSONB, insert
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker


class Base(DeclarativeBase):
    type_annotation_map = {dict: JSONB, datetime: DateTime(timezone=True)}


class Notification(Base):
    __tablename__ = "notifications"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int]
    kind: Mapped[str]
    dedupe_key: Mapped[str] = mapped_column(unique=True)
    params: Mapped[dict]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    expires_at: Mapped[datetime | None]
    read_at: Mapped[datetime | None]
    __table_args__ = (Index("ix_inbox", "user_id", "id"),)
```

One notification can become three **deliveries**: a push to the phone, a push to the tablet, and an email. Each one succeeds or fails alone, so each one is a row:

```python
class Delivery(Base):
    __tablename__ = "deliveries"
    id: Mapped[int] = mapped_column(primary_key=True)
    notification_id: Mapped[int] = mapped_column(ForeignKey("notifications.id"))
    channel: Mapped[str]
    target: Mapped[str]  # "device:12" or "email", never the address itself
    status: Mapped[str] = mapped_column(default="pending")
    attempts: Mapped[int] = mapped_column(default=0)
    run_at: Mapped[datetime]  # not before this time
    lease_until: Mapped[datetime | None]
    provider_id: Mapped[str | None]
    error: Mapped[str | None]
    __table_args__ = (
        UniqueConstraint("notification_id", "channel", "target"),
        Index("ix_due", "run_at",
              postgresql_where=text("status IN ('pending', 'sending')")),
    )
```

The last two describe the user. A device is one installation of the app:

```python
class Device(Base):
    __tablename__ = "devices"
    id: Mapped[int] = mapped_column(primary_key=True)
    installation_id: Mapped[str] = mapped_column(unique=True)
    user_id: Mapped[int] = mapped_column(index=True)
    platform: Mapped[str]
    token: Mapped[str] = mapped_column(unique=True)
    last_seen_at: Mapped[datetime] = mapped_column(server_default=func.now())
    disabled_at: Mapped[datetime | None]


class Preference(Base):
    __tablename__ = "preferences"
    user_id: Mapped[int] = mapped_column(primary_key=True)
    category: Mapped[str] = mapped_column(primary_key=True)
    channel: Mapped[str] = mapped_column(primary_key=True)
    enabled: Mapped[bool]
```

- The unique constraint on deliveries makes the planning step safe to repeat.
- `ix_due` holds only unfinished rows, so it stays small next to millions of finished ones.
- `preferences` stores only what the user **changed**. Defaults live in code, so a new category needs no 10 million new rows.

> [!TIP]
> Use an installation id that the app creates once, not the token, as the identity of a device. When the token changes, you update the row. When another person logs in on the phone, you move the row to the new user. Otherwise the old user's messages appear on it.

## High-level architecture

```mermaid
flowchart TD
  S["Internal services"] --> API["Notification API"]
  API --> DB["Postgres"]
  DB --> P["Planner: who, where, when"]
  P --> Q1["Queue: critical"]
  P --> Q2["Queue: normal"]
  P --> Q3["Queue: bulk"]
  Q1 --> W["Channel workers"]
  Q2 --> W
  Q3 --> W
  W --> X["APNs, FCM, email, SMS"]
  X -->|receipts| API
```

The flow of one notification:

1. The API saves the notification and an outbox row in one transaction, then answers `202`.
2. The **planner** reads preferences, devices and time zone. It creates delivery rows and puts their ids in a queue.
3. A **channel worker** claims the delivery, renders the template, calls the provider and saves the result.
4. Later, the provider reports a bounce or a complaint through a webhook.

**Postgres is the truth, and the queue is only a signal.** A message contains a delivery id and nothing else. If the queue loses it, a **sweeper** finds rows that are due but not finished and queues them again. It needs a `queued_at` column, or it would add the whole waiting backlog again on each run. If the queue delivers it twice, the claim step below stops the second worker.

There is one queue per channel **and** priority, for example `push.critical` and `email.bulk`, with separate workers. When the email provider hangs, only email workers wait.

## Deep dive 1: accept once, then decide

### Accept once

The unique key does the work. A check in Python ("does it exist?") would fail when two retries arrive together.

```python
engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Session = sessionmaker(engine)
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)


def accept(session, *, user_id: int, kind: str, dedupe_key: str,
           params: dict, expires_at: datetime | None = None) -> tuple[int, bool]:
    new_id = session.scalar(
        insert(Notification)
        .values(user_id=user_id, kind=kind, dedupe_key=dedupe_key,
                params=params, expires_at=expires_at)
        .on_conflict_do_nothing(index_elements=["dedupe_key"])
        .returning(Notification.id)
    )
    if new_id is not None:
        return new_id, True  # here the real code also adds the outbox row
    old = select(Notification.id).where(Notification.dedupe_key == dedupe_key)
    return session.scalars(old).one(), False


for _ in range(2):  # the caller timed out and tried again
    with Session.begin() as session:
        print(accept(session, user_id=42, kind="order_delivered",
                     dedupe_key="order:7:delivered", params={"order_id": 7}))
```

```text
(1, True)
(1, False)
```

Both calls get the same id and `202`. The caller can retry as often as it wants.

### Kinds and rules in code

Each kind of notification has a small definition. It is code, so it is reviewed and tested:

```python
from dataclasses import dataclass


@dataclass(frozen=True)
class Kind:
    category: str
    channels: tuple[str, ...]
    lane: str = "normal"
    mandatory: bool = False      # the user can't switch it off
    ignores_quiet_hours: bool = False


KINDS = {
    "login_code": Kind("security", ("sms",), "critical", True, True),
    "order_delivered": Kind("orders", ("push", "email")),
    "weekly_offers": Kind("marketing", ("push", "email"), "bulk"),
}
DEFAULTS = {("marketing", "push"): False}  # everything else is on
```

What the user saved wins over the default, and a mandatory kind ignores both:

```python
def allowed_channels(kind: Kind, saved: dict[tuple[str, str], bool]) -> list[str]:
    if kind.mandatory:
        return list(kind.channels)
    result = []
    for channel in kind.channels:
        key = (kind.category, channel)
        if saved.get(key, DEFAULTS.get(key, True)):
            result.append(channel)
    return result


offers = KINDS["weekly_offers"]
print(allowed_channels(offers, {}))                               # -> ['email']
print(allowed_channels(offers, {("marketing", "push"): True}))    # -> ['push', 'email']
print(allowed_channels(KINDS["login_code"], {("security", "sms"): False}))  # -> ['sms']
```

`mandatory` is powerful, so changing it should need a review. Teams will want to mark their own news as important. What may be on by default for marketing depends on local law, so I would ask the legal team instead of guessing.

### Quiet hours

Between 22:00 and 08:00 local time, a normal message waits until the morning. We store the user's **time zone name**, not an offset, because an offset changes with daylight saving time.

```python
from datetime import time
from zoneinfo import ZoneInfo

QUIET_FROM, QUIET_TO = time(22), time(8)


def not_before(now: datetime, tz_name: str) -> datetime:
    """The first allowed moment, in UTC."""
    local = now.astimezone(ZoneInfo(tz_name))
    if QUIET_TO <= local.time() < QUIET_FROM:
        return now
    day = local.date()
    if local.time() >= QUIET_FROM:
        day += timedelta(days=1)
    morning = datetime.combine(day, QUIET_TO, tzinfo=ZoneInfo(tz_name))
    return morning.astimezone(UTC)


evening = datetime(2026, 12, 23, 18, 30, tzinfo=UTC)
print(not_before(evening, "Europe/London"))  # -> 2026-12-23 18:30:00+00:00
print(not_before(evening, "Asia/Karachi"))   # -> 2026-12-24 03:00:00+00:00
```

In Karachi it is 23:30, so the message waits until 08:00 there. The result goes into `Delivery.run_at`, and the sweeper queues the row when it is due. If `run_at` is after `expires_at`, we don't create the delivery at all: "your courier is outside" is useless the next morning.

Millions of rows due at exactly 08:00 make a new peak. Add a random delay of some minutes for messages that are not urgent.

## Deep dive 2: send, retry and survive a crash

### Claim with a lease

A worker must not hold a database transaction while it waits for a provider. It would block a connection for the whole call. So the worker first **claims** the row with a **lease**: "this is mine for 60 seconds".

```python
def claim(session, delivery_id: int, now: datetime) -> Delivery | None:
    free = or_(
        Delivery.status == "pending",
        (Delivery.status == "sending") & (Delivery.lease_until < now),
    )
    return session.scalar(
        update(Delivery)
        .where(Delivery.id == delivery_id, Delivery.run_at <= now, free)
        .values(status="sending", attempts=Delivery.attempts + 1,
                lease_until=now + timedelta(seconds=60))
        .returning(Delivery)
    )


now = datetime.now(UTC)
with Session.begin() as session:
    session.add(Delivery(notification_id=1, channel="push",
                         target="device:12", run_at=now))

with Session.begin() as session:
    print(claim(session, 1, now).attempts)            # -> 1
with Session.begin() as session:
    print(claim(session, 1, now))                     # -> None
with Session.begin() as session:                      # the first worker died
    print(claim(session, 1, now + timedelta(minutes=2)).attempts)  # -> 2
```

One `UPDATE` with a condition is atomic, so two workers can't both win. If a worker dies, its lease ends and another worker takes the row. The provider timeout must be clearly shorter than the lease.

### Three kinds of failure

Each provider adapter turns its own answers into one of these results. The rest of the code never sees an APNs or FCM error name.

| Result | Examples | Action |
| --- | --- | --- |
| Temporary | Timeout, `429`, `500`, `503` | Retry later |
| Permanent | Bad payload, message too large | Stop, alert the team |
| Target is dead | APNs `410`, FCM `UNREGISTERED`, hard bounce | Stop, disable the target |

```python
import random


@dataclass(frozen=True)
class Result:
    outcome: str  # "sent", "temporary", "permanent" or "dead_target"
    provider_id: str | None = None
    error: str | None = None
    retry_after: float | None = None


MAX_ATTEMPTS = 10  # the waits add up to at least 50 minutes


def next_delay(attempts: int, retry_after: float | None) -> float:
    base = min(900, 10 * 2 ** (attempts - 1))  # 10 s, 20 s, 40 s ... 15 min
    return max(retry_after or 0, base) * random.uniform(1, 1.5)
```

Check that the attempts last longer than an outage. With 6 attempts, the last one comes after 5 to 8 minutes, and a provider that is down for 20 minutes makes us lose messages.

The random part is **jitter**. Without it, 50,000 failed messages come back in the same second. FCM's own advice is similar: wait at least 10 seconds, follow `retry-after`, and never retry other `4xx` errors.

### Save the result

```python
def finish(session, d: Delivery, r: Result, now: datetime) -> None:
    d.provider_id, d.error, d.lease_until = r.provider_id, r.error, None
    if r.outcome == "sent":
        d.status = "sent"
        return
    if r.outcome == "dead_target" and d.target.startswith("device:"):
        device_id = int(d.target.removeprefix("device:"))
        session.execute(
            update(Device).where(Device.id == device_id).values(disabled_at=now)
        )
    notification = session.get_one(Notification, d.notification_id)
    again = now + timedelta(seconds=next_delay(d.attempts, r.retry_after))
    too_late = notification.expires_at is not None and again > notification.expires_at
    if r.outcome != "temporary" or d.attempts >= MAX_ATTEMPTS or too_late:
        d.status = "failed"
    else:
        d.status, d.run_at = "pending", again


results = [Result("temporary", error="503"), Result("sent", provider_id="m-81")]
for result in results:
    now += timedelta(minutes=10)
    with Session.begin() as session:
        delivery = claim(session, 1, now)
        finish(session, delivery, result, now)
        print(delivery.attempts, delivery.status, delivery.run_at > now)
```

```text
3 pending True
4 sent False
```

This demo uses one transaction for claim and finish because there is no real call. In production there are three steps: claim and commit, call the provider with no transaction open, then finish in a new transaction. That last step must check that `attempts` is still the number it claimed. Otherwise a slow worker can overwrite the result of the one that took over. Before the call, the worker also checks `expires_at` again.

### The gap that never closes

The provider accepts the message, and the worker dies before `finish`. The lease ends, and another worker sends it again. **We can't have exactly once with a provider that doesn't offer idempotency.** We make the second copy harmless:

- For push, set `apns-collapse-id`, or a tag on Android, to the notification id. The second push replaces the first on the screen.
- For email and SMS, pass the delivery id as an idempotency key if the provider supports one.
- For a login code, a second SMS with the **same** code is annoying, but not wrong. So store the code once, and never create it inside the send step.

> [!SENIOR]
> Choose the direction of the error for each kind. For a login code or a payment alert, I prefer a rare duplicate to a loss: retry when unsure. For marketing I prefer a loss: after an unclear timeout, mark it as failed. Saying this shows that "at least once" is a product decision, not a law.

## Deep dive 3: lanes, limits and campaigns

### Why priorities need separate queues

Suppose one queue holds 3 million campaign pushes, and then a login code arrives. At 3,000 a second it waits about 17 minutes. A priority field inside one queue helps only partly, because the workers are already busy with slow bulk calls.

So each lane has its own queue and its own workers. Bulk workers get a fixed share of the provider quota, for example 60%. A shared token bucket in Redis, as in the Concurrency Patterns and Puzzles topic, enforces it.

### A limit per user

Ten services with good intentions can still send 15 messages a day to one person. The user then turns off all notifications, and you lose the channel for good. So we cap marketing per user, for example 2 in 24 hours.

A plain counter has a bug: when the planner runs twice for the same notification, it counts twice. A sorted set with the notification id as the member counts it once:

```python
import os
import time

import redis

r = redis.Redis.from_url(os.environ["REDIS_URL"], decode_responses=True)
DAY = 86_400


def under_cap(user_id: int, notification_id: int, cap: int, now: float) -> bool:
    key, member = f"cap:marketing:{user_id}", str(notification_id)
    with r.pipeline() as pipe:  # MULTI ... EXEC: all or nothing
        pipe.zremrangebyscore(key, 0, now - DAY)
        pipe.zadd(key, {member: now}, nx=True)
        pipe.zrank(key, member)
        pipe.expire(key, DAY)
        rank = pipe.execute()[2]
    if rank >= cap:
        r.zrem(key, member)
        return False
    return True


r.delete("cap:marketing:42")
now = time.time()
for n, notification_id in enumerate([1, 1, 2, 3]):
    print(notification_id, under_cap(42, notification_id, cap=2, now=now + n))
r.delete("cap:marketing:42")
```

```text
1 True
1 True
2 True
3 False
```

If Redis is down, I let transactional messages pass, since they don't use this cap, and I pause marketing.

### A campaign that can stop and continue

A campaign is a loop over 8 million users. It will be interrupted by a deploy, so it must remember its place. We save a **cursor**, the last user id, in the same transaction as the rows of that chunk:

```python
class User(Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)


class Campaign(Base):
    __tablename__ = "campaigns"
    id: Mapped[int] = mapped_column(primary_key=True)
    kind: Mapped[str]
    status: Mapped[str] = mapped_column(default="running")
    last_user_id: Mapped[int] = mapped_column(default=0)


def run_chunk(session, campaign_id: int, size: int) -> int:
    c = session.get_one(Campaign, campaign_id, with_for_update=True)
    if c.status != "running":
        return 0
    users = session.scalars(
        select(User.id).where(User.id > c.last_user_id).order_by(User.id).limit(size)
    ).all()
    if not users:
        c.status = "done"
        return 0
    rows = [{"user_id": u, "kind": c.kind, "params": {},
             "dedupe_key": f"campaign:{c.id}:{u}"} for u in users]
    session.execute(insert(Notification).on_conflict_do_nothing(), rows)
    c.last_user_id = users[-1]
    return len(users)
```

```python
Base.metadata.create_all(engine)
with Session.begin() as session:
    session.add_all([User() for _ in range(25)])
    session.add(Campaign(id=9, kind="weekly_offers"))

try:
    with Session.begin() as session:
        run_chunk(session, 9, size=10)
        raise RuntimeError("deploy in the middle of a chunk")
except RuntimeError:
    pass

sizes = []
while True:
    with Session.begin() as session:
        sizes.append(run_chunk(session, 9, size=10))
    if sizes[-1] == 0:
        break
print(sizes)  # -> [10, 10, 5, 0]

with Session() as session:
    campaign_rows = Notification.dedupe_key.startswith("campaign:9:")
    print(session.scalar(select(func.count()).where(campaign_rows)))  # -> 25
```

The first chunk was rolled back, cursor included, so nobody is missed and nobody is counted twice. In real life a chunk has about 1,000 users.

Setting `status` to `paused` is the **kill switch**. It stops the next chunk, and bulk workers check it before they send. Somebody will start a campaign with a wrong price, so this button matters more than speed.

Also spread the start. FCM asks senders to ramp up slowly and to avoid the minutes around :00, :15, :30 and :45. And if 8 million people open the app at the same second, your own API feels it first.

## Failure modes

| Failure | What the user sees | What the system does |
| --- | --- | --- |
| Provider down | A late message | Retries, circuit breaker, expiry |
| Queue loses messages | A short delay | Sweeper reads due rows from Postgres |
| Worker dies while sending | Maybe one duplicate | Lease ends, collapse id merges |
| Postgres down | Nothing new | API answers `503`, callers' outbox waits |
| Bad template | Nothing | Permanent failure, alert, other kinds continue |
| Dead push token | Email instead, if planned | Device disabled |

For SMS login codes, a second provider is worth its cost. After one temporary failure, the worker tries the other one at once, without the 10-second wait. For push there is no second provider: only Apple can reach an iPhone.

## Scaling and data lifetime

- **API and workers** have no state. Add processes when the age of the oldest message in a queue grows. That age says more than the queue length.
- **Postgres writes** are the first limit. Plan and insert in chunks, and save results in groups of a few hundred.
- **Partition by time.** Deliveries older than 30 days go to cheap storage, and dropping a partition is instant.
- **Campaign inbox entries** don't need 8 million rows. Store the campaign once, and join it with the user's own rows at read time.

> [!WARNING]
> On a partitioned Postgres table, a unique constraint must include the partition key. So `dedupe_key` alone can't be unique if you partition `notifications` by month. Keep the keys in a small separate table, or include the month in the key on purpose.

## Security, observability and rollout

**Security.** A push can appear on a locked screen, so no codes, balances or medical details in it. Send "You have a new message" and let the app fetch the rest. Callers authenticate as services, and each service may send only its own kinds. Check the signature of provider webhooks. Never log tokens, addresses or codes, and remove addresses and parameters when a user deletes the account.

**Metrics**, per channel, kind and lane:

- time from `created_at` to accepted by the provider (p50, p99)
- age of the oldest waiting message
- results by outcome, and the share of dead tokens
- email complaint rate: Gmail wants it below 0.1%, and 0.3% causes real trouble

"Sent" means that the provider accepted it, not that a person saw it. The app can report "received" and "opened" events, and the difference shows real problems. An alert on **too few** login codes per minute finds failures that no error rate shows.

**Rollout.** Move one kind at a time. First run the new service in **shadow mode**: it plans and records but doesn't send, and you compare it with the old system. Then switch a small percentage of users, with a flag, and make sure that only one system sends for each user.

## Pitfalls and interview traps

> [!TRAP]
> **"I check the database first, then send, so there are no duplicates."** Two workers can pass the check together, and a crash after the send repeats it. You need a unique key on entry, a claim before sending, and a collapse id for the rest.

> [!TRAP]
> **Putting the full message in the queue.** The user can log out, change preferences or cancel the order while it waits. Send an id, and read the current state just before sending.

> [!TRAP]
> **Forgetting expiry.** After a one-hour outage, the backlog goes out: old codes and "your driver is here". Every kind needs a maximum age. Pass it to the provider too, for example with `apns-expiration`.

## Interview questions

### Q1. Why build one service instead of letting each team call FCM?

Because the difficult part is shared. Preferences, quiet hours, tokens, retries and limits must be the same for every message, and a user sees one app, not ten services.

With ten senders, nobody can answer "why did I get this?" or stop everything during an incident. Each team also needs the provider's secrets.

The cost is a central dependency. If it is down, nobody can notify. So callers don't wait for it: they publish an event or keep an outbox. The team must also make new kinds easy to add, or others will go around it.

### Q2. How do you prevent duplicates?

At three places. On entry, a dedupe key names the fact, such as `order:7:delivered`, with a unique constraint. Retries from the caller end there.

In planning, one delivery per notification, channel and target is unique, so running the planner twice changes nothing.

In sending, a worker claims the row with an atomic update. One gap stays: a crash after the provider accepted and before we saved. For that I use the collapse id for push, and the provider's idempotency key for email.

So I promise "at least once, with duplicates rare and mostly invisible". I would not promise exactly once.

### Q3. A login code takes two minutes during a campaign. What went wrong?

It shares something with the campaign. I would check each shared thing in order: the queue, the workers, the database connections and the provider quota.

The fix is isolation. Login codes have their own queue and workers, which are idle most of the time, and that is fine. Bulk traffic gets a fixed part of the quota.

I would also compare our time "created to accepted" with the total time. If we are fast and the SMS is slow, the provider or the mobile network is the problem. Then a second SMS provider for that country, or codes from an authenticator app, helps more than any change on our side.

### Q4. How do you manage push tokens?

A token belongs to an installation of the app, not to a user. The app sends it at each start and whenever it changes, and I update the row by installation id.

At logout, the app calls the API and I detach the device from the user. If the call fails because the phone is offline, the next login on that phone moves the row.

When APNs answers `410` or FCM says `UNREGISTERED`, I disable the device. I compare times first: if the app registered again after the moment in the APNs answer, the token is good and I keep it.

I also ignore devices that were not seen for months. They cost quota and make the statistics look worse than they are.

### Q5. What is wrong with this worker?

```python
async def send_push(delivery_id: int) -> None:
    async with Session.begin() as session:
        d = await session.get(Delivery, delivery_id, with_for_update=True)
        if d.status == "sent":
            return
        await push_client.send(d)
        d.status = "sent"
```

It holds a row lock and a database connection during a network call. If the provider needs 10 seconds, 20 workers use 20 connections for nothing, and the pool is empty.

If the process dies after `send`, the change is lost, so the message goes out again. That gap can't be removed fully, but here nothing makes the duplicate harmless.

Any exception leaves no trace either: no attempt count, no error text, no plan for a retry.

I would claim with a lease and commit, call the provider with a timeout and no transaction, then save the outcome in a second transaction.

### Q6. How do you handle a provider outage of 30 minutes?

First, workers must fail fast. A circuit breaker opens after many errors, so they stop calling and the messages stay `pending` in Postgres.

Expiry decides what is still worth sending. Codes die after 5 minutes, "courier is outside" after 15, a receipt can wait for hours.

Afterwards the backlog must not return at once. Retries have jitter, and the token bucket limits the speed. Critical goes first.

If the channel is critical, I switch to a second provider. For push I can fall back to email or SMS, but only for important kinds, because SMS costs money and a silent fallback for 8 million people is an expensive surprise.

### Q7. Where do you check preferences: when accepting or when sending?

Both, for different reasons. The planner checks them to avoid creating useless rows. The worker checks the cheap part again just before sending, because a message can wait all night in quiet hours, and the user may have unsubscribed at 23:00.

For marketing email this is also a rule from outside: Gmail expects one-click unsubscribe from big senders, and that the request is honoured within 48 hours. I would make it immediate.

The second check is one primary key lookup, or a short Redis cache. If the check itself fails, I hold marketing and send mandatory kinds.

### Q8. How would you store and change templates?

A template has a kind, a channel, a language and a version. I start with files in the repository, using Jinja2. They get code review, and a test renders each one with example parameters.

If marketing must edit texts without a deploy, templates move to the database with draft, preview and publish. Published versions never change, and the delivery stores the version it used. So support can see exactly what a user got.

I use strict undefined variables, so a missing name is an error and not "Hello ,". Values are escaped in HTML email. If a language is missing, I use the base language and count it.

### Q9. Would you use Kafka here?

Not as the work queue. Deliveries are independent jobs: each one is confirmed, delayed and retried alone. A normal queue such as SQS, RabbitMQ or Redis with Taskiq does that directly. In a classic Kafka partition, one slow message holds the ones behind it.

Kafka is useful at the edges, if the company already has it: events such as `OrderDelivered` come in, and delivery results go out to analytics.

At 175 messages a second on average, even Postgres with `SKIP LOCKED` works for the transactional part. I would start with the queue that the team already operates, because the design doesn't depend on it. The state is in Postgres.

### Q10. How do you group messages, such as "Sara and 4 others liked your photo"?

I add a waiting window. The first like creates a group with a key, for example `likes:photo:9`, and a send time two minutes later. New likes in that time only update the group's list. When it is due, one message is rendered from the group.

For very popular photos I make the window longer after each message: 2 minutes, then 30, then a few hours.

If a push is already on the screen, the next one uses the same collapse id, so it replaces the old one with the new number.

The trade-off is delay, so grouping is a property of the kind. A chat message or a payment alert never waits.

### Q11. Push, SSE or WebSocket: how does the app show new notifications?

They solve different problems. A push reaches a phone when the app is closed, but it can be late, dropped or disabled. A socket is fast while the app is open.

So the inbox in Postgres is the truth. A push or a socket message is only a hint: "something is new". The app then loads the inbox, and after each start it also loads what it missed.

If the app is open, I send over the socket first and skip the visible push, or let the app hide it. For the badge I send the total number of unread items, never "+1", because messages can be lost or repeated.

### Q12. How would you migrate ten services to this without an incident?

One kind at a time, starting with something low-risk such as "review your order". Login codes go last.

First I collect all kinds, their owners and their volume. Half of them are often old and can be deleted.

For each kind: shadow mode, compare the plans, then 1%, 10% and 100% of users with a flag that both systems read. The flag decides who sends, so a user never gets both.

I keep the old path for two weeks as the rollback. And I agree on one rule with the other leads: new notifications are built only in the new service. Without that rule, the migration never ends.

### Q13. What changes at 100 times the volume?

The shape stays, but Postgres as the store for every delivery becomes the limit. 2 billion deliveries a day are about 25,000 inserts a second.

I would split by user id into shards, since almost every query is for one user. Campaign rows stop being stored before they are sent: the campaign keeps chunk positions, and only results go to a log and then to cheap analytics storage. Only transactional kinds keep the full row.

I would run regions separately, for delay and data rules. And I would talk to the providers about quotas early, since that takes weeks.

I would not build any of this today. I would only keep the user id in each table, so sharding stays possible.

## Recap

- Callers send a fact with a `dedupe_key`. The service decides the channel, the time and the text.
- One notification has many deliveries, and each succeeds or fails alone.
- Postgres is the truth. The queue carries ids, and a sweeper repairs lost signals.
- Claim with a lease, call the provider without a transaction, save the result.
- Classify errors: temporary, permanent, dead target. Retry only the first, with jitter and an expiry.
- Exactly once is not possible, so make duplicates harmless with a collapse id or an idempotency key.
- Give critical, normal and bulk messages separate queues and workers.
- Quiet hours need a time zone name, and preferences are checked again before sending.
- Campaigns save a cursor with each chunk, ramp up slowly and have a kill switch.
- Watch the age of the oldest message and the time to the provider, and alert on too few login codes.
