---
title: Design a Ride-Hailing Backend
summary: "Design the server side of a taxi app: 25,000 driver positions a second, a geo index in Redis, offers that can't double-book, a trip state machine in Postgres and live updates."
level: senior
tags: [system-design, geospatial, redis, sqlalchemy, state-machine, realtime]
checked: 2026-12-23
---

## Overview

> "Design the backend of a ride-hailing service. A rider asks for a trip, the system finds a nearby driver, both follow the trip live on a map, and the rider pays at the end."

You may know this product from the phone side. On the server the question changes. You no longer ask "how do I draw the car smoothly?" but "how do 100,000 phones write their position every few seconds, and how do I never give one driver two trips?"

The useful idea is that this system holds **two very different kinds of data**:

- **Positions**: a huge number of small writes. Each is worthless after ten seconds. Losing one is fine.
- **Trips and offers**: very few writes. Each is about money and trust. Losing or doubling one is a serious bug.

So positions go to memory (Redis), and trips go to Postgres with strict rules. Most of a good answer follows from that split, so say it in the first minutes.

## Requirements and scope

### Questions to ask first

| Question | Assumption here |
| --- | --- |
| Fixed price, or do rider and driver bargain? | Fixed price from a quote |
| One city or many countries? | Many cities, one region first |
| Offer to one driver or to many? | One at a time, 15 seconds each |
| Shared rides, scheduled rides? | Out of scope |
| Who gives us maps and travel times? | An external routing service |

### What it must do

1. A rider gets a price, then requests a trip.
2. The system finds a suitable driver and offers the trip.
3. The driver accepts, arrives, starts and ends the trip. Either side can cancel.
4. The rider sees the car move and sees each status change.
5. The completed trip goes to payments, which is covered in the payments case study.

### How well it must do it

| Quality | Target |
| --- | --- |
| Position age on the rider's map | Under 5 s |
| Request to first offer | p95 under 3 s |
| Double booking of a driver | Never |
| Trip data after a crash | No loss after we confirmed it |
| Position data after a crash | May be lost, must rebuild itself |

The last two lines are the split again, written as requirements.

## Estimates

Say your assumptions, round hard, and use the result to make a decision.

| Item | Calculation | Result |
| --- | --- | --- |
| Trips | 1 million a day, peak is 4 times the average | about 50 a second |
| Active trips at peak | 50 a second x 20 minutes | about 60,000 |
| Position writes | 100,000 drivers online, one every 4 s | 25,000 a second |
| Positions sent to riders | 60,000 trips, one every 4 s | 15,000 a second |
| Trip row writes | 50 trips x about 15 rows | under 1,000 a second |
| Track points kept | 1 million trips x 300 points x 20 bytes | about 6 GB a day |

The second line uses **Little's law**: things in progress = arrival rate x time each one takes.

What the numbers tell us:

- Trip data is **small**. One Postgres primary can do it. Don't start with sharding.
- Position data is **30 times bigger** in writes and doesn't need a disk. Keep it out of Postgres.
- 100,000 drivers and 60,000 riders on a trip are 160,000 open sockets, so we need several gateway processes.

## API

| Call | Who | Result |
| --- | --- | --- |
| `POST /quotes` | Rider | Price, `quote_id`, valid for 3 minutes |
| `POST /trips` | Rider | `201` with the trip; needs a `request_id` |
| `GET /trips/active` | Both | Full current state, used after a reconnect |
| `POST /offers/{id}/accept`, `decline` | Driver | Trip, or `409` if it is gone |
| `POST /trips/{id}/arrive`, `start`, `complete`, `cancel` | Both | New state, or `409` |
| `WS /live` | Both | Positions up, events down |

Three choices to explain:

- Clients send an **intention** ("I arrived"), never a status to store. The server decides if it is allowed.
- `request_id` is a UUID made by the phone, so a retry after a timeout can't create a second trip.
- Commands use HTTP even though a socket is open. HTTP gives a clear answer to each call, status codes and easy retries. The socket is for things that flow.

## Architecture

```mermaid
flowchart TD
  D["Driver app"] -->|position| G["Live gateways"]
  R["Rider app"] --> A["Trip API"]
  D -->|accept, arrive| A
  G --> L["Redis: live positions"]
  A --> P["Postgres: trips, offers, events"]
  M["Dispatcher workers"] --> L
  M --> P
  P --> O["Outbox relay"]
  O -->|trip events| G
  O --> N["Push and payments"]
  G -->|events, car position| R
```

- **Trip API**: FastAPI. Owns trips and offers. The only code that changes them, together with the dispatcher.
- **Live gateways**: hold the WebSockets, write positions to Redis, pass events to phones. No business rules.
- **Dispatcher**: background workers that find a driver for each waiting trip.
- **Outbox relay**: publishes trip events after they are committed. The pattern is explained in the Messaging, Events and the Outbox topic.

Start with one repository and one database. Only the gateways are a separate **deployment**: they scale by connections, and we don't want to cut 160,000 sockets each time we change a trip rule.

## Data model

A trip, and the rules that the database itself protects. The ids are integers so that the examples are easy to read. In production, use a UUIDv7 in public URLs.

```python
import os
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index
from sqlalchemy import UniqueConstraint, create_engine, exists, func, select
from sqlalchemy import or_, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker


class Base(DeclarativeBase):
    type_annotation_map = {datetime: DateTime(timezone=True)}


class Trip(Base):
    __tablename__ = "trips"
    id: Mapped[int] = mapped_column(primary_key=True)
    rider_id: Mapped[int]
    driver_id: Mapped[int | None]
    request_id: Mapped[uuid.UUID]
    status: Mapped[str]
    version: Mapped[int]
    price_minor: Mapped[int]  # cents, copied from the quote
    try_at: Mapped[datetime | None]  # when to search again
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
```

`version` grows by one with each change. Phones use it later to ignore old messages.

Now the constraints. Each one is a sentence from the requirements:

```python
ON_ROAD = "status IN ('assigned', 'arrived', 'on_trip')"
OPEN = "status IN ('searching', 'assigned', 'arrived', 'on_trip')"

Trip.__table__.append_constraint(
    UniqueConstraint("rider_id", "request_id", name="uq_trip_request")
)
Trip.__table__.append_constraint(
    CheckConstraint(f"NOT ({ON_ROAD}) OR driver_id IS NOT NULL", name="has_driver")
)
Index("uq_rider_open_trip", Trip.rider_id, unique=True,
      postgresql_where=text(OPEN))
Index("uq_driver_open_trip", Trip.driver_id, unique=True,
      postgresql_where=text(ON_ROAD))
```

Normally you write these in `__table_args__`. They are separate here only to keep the blocks short.

The two partial unique indexes are the most important lines in the design. They contain only trips in progress, so a driver can have thousands of old trips but **only one open trip**. No bug in Python can break this rule.

```python
class Offer(Base):
    __tablename__ = "offers"
    id: Mapped[int] = mapped_column(primary_key=True)
    trip_id: Mapped[int] = mapped_column(ForeignKey("trips.id"), index=True)
    driver_id: Mapped[int]
    status: Mapped[str] = mapped_column(default="pending")
    expires_at: Mapped[datetime]
    __table_args__ = (
        Index("uq_driver_pending_offer", "driver_id", unique=True,
              postgresql_where=text("status = 'pending'")),
    )


class TripEvent(Base):
    __tablename__ = "trip_events"
    trip_id: Mapped[int] = mapped_column(ForeignKey("trips.id"), primary_key=True)
    version: Mapped[int] = mapped_column(primary_key=True)
    status: Mapped[str]
    actor: Mapped[str]
    at: Mapped[datetime] = mapped_column(server_default=func.now())
    published_at: Mapped[datetime | None]
```

`TripEvent` does two jobs. It is the history that support staff read ("who cancelled, and when?"), and it is the outbox that the relay publishes from.

## Deep dive 1: positions and the geo index

### How "who is near me?" works

A database index sorts values along one line. A position has two numbers, so a normal index on latitude finds a band around the whole planet.

A **geohash** solves this. It cuts the map into cells, again and again, and mixes the bits of latitude and longitude into one number. Points that are close usually get numbers that are close. So "near me" becomes a few range scans in a sorted list.

Redis GEO is exactly this: a sorted set whose score is a 52-bit geohash. `GEOSEARCH` finds the cells that cover your circle, reads **every** member in them, and then filters by real distance.

| Option | Good for | Weak side |
| --- | --- | --- |
| Redis GEO | Live positions, radius search | One key lives on one node |
| H3 or S2 cells | Splitting load, prices per area | You write the search over cells |
| PostGIS | City zones, reports | Not for 25,000 updates a second |

H3 (hexagons) and S2 (squares on a sphere) are libraries that give each point a cell id. You then keep one Redis set per cell. I start with Redis GEO, one key per metropolitan area, and move to cells if one area becomes too big for one node.

### Writing positions

Phones can send late, twice or in the wrong order. `ZADD` with `GT` stores a time only if it is newer, and `CH` makes it report whether something changed. That is the whole "is this point new?" check:

```python
import os

import redis

r = redis.Redis.from_url(os.environ["REDIS_URL"], decode_responses=True)
GEO, SEEN, BUSY = "ride:7:geo", "ride:7:seen", "ride:7:busy"  # area 7
r.delete(GEO, SEEN, BUSY)


def save_positions(points: list[tuple[str, float, float, int]], now: int) -> int:
    valid = [p for p in points if now - 60 <= p[3] <= now + 5]
    with r.pipeline(transaction=False) as pipe:
        for driver, _, _, at in valid:
            pipe.zadd(SEEN, {driver: at}, gt=True, ch=True)
        changed = pipe.execute()
    values = []
    for (driver, lon, lat, _), is_new in zip(valid, changed, strict=True):
        if is_new:
            values += [lon, lat, driver]
    if values:
        r.geoadd(GEO, values)
    return len(values) // 3
```

The first line of the function matters. A phone with a clock one hour ahead would otherwise store a time in the future, and `GT` would refuse its real positions for an hour. When a driver connects, the server also sends its own time, so the app can correct its clock.

The function takes a **list**. A gateway collects points in a dictionary for about 100 ms, keeps only the newest per driver, and sends them together. A thousand points then cost two round trips to Redis, not two thousand.

### Reading candidates

```python
def nearby(lon: float, lat: float, radius_m: int, now: int, limit: int = 20):
    found = r.geosearch(
        GEO, longitude=lon, latitude=lat, radius=radius_m, unit="m",
        sort="ASC", count=limit * 3, withdist=True,
    )
    if not found:
        return []
    drivers = [driver for driver, _ in found]
    seen = r.zmscore(SEEN, drivers)
    busy = r.smismember(BUSY, drivers)
    return [
        (driver, round(dist))
        for (driver, dist), at, b in zip(found, seen, busy, strict=True)
        if at is not None and now - at <= 30 and not b
    ][:limit]


now = 1_800_000_000
saved = save_positions([
    ("d1", -9.140, 38.720, now),       # close
    ("d2", -9.150, 38.725, now - 2),   # a bit further
    ("d3", -9.141, 38.721, now - 45),  # close, but silent for 45 s
    ("d4", -9.142, 38.720, now),       # close, but on a trip
    ("d5", -9.139, 38.720, now + 3600),  # wrong clock
], now)
r.sadd(BUSY, "d4")
print(saved)                                        # -> 4
print(save_positions([("d1", -9.3, 38.9, now - 9)], now))  # -> 0
print(nearby(-9.1405, 38.7202, 3000, now))          # -> [('d1', 49), ('d2', 982)]
r.delete(GEO, SEEN, BUSY)
```

Notice what we don't trust:

- **Silence**: a phone in a tunnel stays in the index, so we filter by last seen time. A cleanup job removes drivers that are silent for some minutes.
- **`BUSY`**: it is filled from trip events, so it can be a moment late. That is acceptable, because Postgres has the last word. After a Redis restart, a small job fills it again from Postgres.

The cost depends on how many drivers are in the area, not on `count`. So begin with a small radius, for example 2 km, and grow it only if too few drivers come back.

> [!SENIOR]
> Nobody needs a backup of this data. If Redis restarts empty, every online driver writes again within a few seconds and the index has rebuilt itself. Choosing data that heals itself is better than protecting data that doesn't matter.

### The track of a trip

For receipts and disputes we need the full path. Don't insert one row per point. The gateway also sends points to a log such as Kafka, with the trip id as the key. A consumer writes **one compressed file per trip** to object storage when the trip ends, with a retention time.

## Deep dive 2: matching and offers

### Choosing a driver

The closest driver in metres can be on the other side of a river. So matching has two steps:

1. **Find** about 20 candidates by straight-line distance. Cheap, from Redis.
2. **Rank** the best few by travel time from the routing service, plus business rules: rating, vehicle type, how long the driver has been waiting.

Then make an offer. There are three styles, and the choice can be a setting per city:

| Style | Plus | Minus |
| --- | --- | --- |
| One at a time | Simple, fair, no lost races | Slow if drivers ignore it |
| Many at once | Fast | Most drivers lose, and get annoyed |
| Batches every few seconds | Best total waiting time | Complex, adds a small delay |

I start with one at a time. Batching is the usual next step in dense cities, and the problem at the end shows why.

### The dispatcher as a repair loop

The obvious design is "trip created, so send an event to the dispatcher". But if that event is lost, the rider waits forever.

Instead, the worker asks the database the same question again and again: *which trips are searching and have no pending offer?*

This covers a new trip, an expired offer, a declined offer and a driver who cancelled, all with the same query. An event only wakes the worker earlier.

```python
def dispatch_one(session, find_drivers, now: datetime) -> Offer | None:
    has_offer = exists().where(Offer.trip_id == Trip.id, Offer.status == "pending")
    trip = session.scalar(
        select(Trip)
        .where(Trip.status == "searching", ~has_offer,
               or_(Trip.try_at.is_(None), Trip.try_at <= now))
        .order_by(Trip.id)
        .limit(1)
        .with_for_update(skip_locked=True)
    )
    if trip is None:
        return None
    offers = session.execute(
        select(Offer.driver_id, Offer.status).where(Offer.trip_id == trip.id)
    ).all()
    if any(status == "pending" for _, status in offers):
        return None  # another worker was faster
    asked = {driver_id for driver_id, _ in offers}
    for driver_id in find_drivers(trip):
        if driver_id in asked:
            continue
        offer = session.scalar(
            insert(Offer)
            .values(trip_id=trip.id, driver_id=driver_id,
                    expires_at=now + timedelta(seconds=15))
            .on_conflict_do_nothing()
            .returning(Offer)
        )
        if offer:
            return offer
    trip.try_at = now + timedelta(seconds=3)
    return None
```

Four details carry the design:

- `skip_locked=True` lets many dispatcher workers run at once. Each takes a different trip.
- The **second look at the offers**, after the lock, closes a race. Two workers can both read the trip as "no offer yet". The slower one gets the lock when the first has already committed. Postgres repeats the `WHERE` only if the trip row itself changed, and here only `offers` did.
- `on_conflict_do_nothing()` uses the index "one pending offer per driver". If another worker offered a trip to this driver a millisecond ago, we get nothing back and try the next driver.
- `try_at` moves a trip without candidates out of the way for 3 seconds. Without it, the oldest trip in an empty suburb would block every trip behind it.

`find_drivers` runs while the trip row is locked, so it must be quick. A Redis call is fine. A slow routing call is not: do it before the transaction, and check the trip again after you take the lock.

## Deep dive 3: the trip state machine

### States

```mermaid
stateDiagram-v2
  [*] --> searching
  searching --> assigned
  searching --> no_drivers
  assigned --> searching: driver cancels
  assigned --> arrived
  arrived --> on_trip
  on_trip --> completed
  searching --> cancelled
  assigned --> cancelled
  arrived --> cancelled
```

In code, one dictionary and one function. **Every** status change goes through it:

```python
ALLOWED = {
    "searching": {"assigned", "cancelled", "no_drivers"},
    "assigned": {"arrived", "searching", "cancelled"},
    "arrived": {"on_trip", "cancelled"},
    "on_trip": {"completed"},
}


class Conflict(Exception):
    """Becomes HTTP 409, with the current trip in the body."""


def lock_trip(session, trip_id: int) -> Trip:
    return session.get_one(
        Trip, trip_id, with_for_update=True, populate_existing=True
    )


def move(session, trip: Trip, new: str, actor: str) -> None:
    if new not in ALLOWED.get(trip.status, set()):
        raise Conflict(f"{trip.status} -> {new} is not allowed")
    trip.status = new
    trip.version += 1
    session.add(TripEvent(trip_id=trip.id, version=trip.version,
                          status=new, actor=actor))
```

The rule for the team is short: **lock the trip row first, then decide**. Accept, cancel and start all queue for the same row, so each one sees the result of the one before it. The idea of the lock is explained in the Transactions, Isolation and Locking topic.

### Creating a trip, safely repeated

```python
def create_trip(session, rider_id: int, request_id: uuid.UUID, price: int) -> Trip:
    trip = session.scalar(
        insert(Trip)
        .values(rider_id=rider_id, request_id=request_id, price_minor=price,
                status="searching", version=1)
        .on_conflict_do_nothing()
        .returning(Trip)
    )
    if trip:
        session.add(TripEvent(trip_id=trip.id, version=1,
                              status="searching", actor="rider"))
        return trip
    same = select(Trip).where(
        Trip.rider_id == rider_id, Trip.request_id == request_id
    )
    if (trip := session.scalar(same)) is None:
        raise Conflict("rider already has an open trip")
    return trip
```

One insert covers both unique rules. If nothing was inserted, either this is a retry, and we return the first trip, or the rider already has another open trip.

### Accepting an offer

```python
def accept_offer(session, offer_id: int, driver_id: int, now: datetime) -> Trip:
    trip_id = session.scalar(
        select(Offer.trip_id)
        .where(Offer.id == offer_id, Offer.driver_id == driver_id)
    )
    if trip_id is None:
        raise Conflict("no such offer for this driver")
    trip = lock_trip(session, trip_id)
    offer = session.get_one(Offer, offer_id, with_for_update=True)
    if offer.status == "accepted" and trip.driver_id == driver_id:
        return trip  # the same tap, sent twice
    if offer.status != "pending" or offer.expires_at <= now:
        raise Conflict("offer is no longer open")
    trip.driver_id = driver_id
    move(session, trip, "assigned", actor="driver")
    offer.status = "accepted"
    session.execute(
        update(Offer)
        .where(Offer.trip_id == trip.id, Offer.status == "pending",
               Offer.id != offer.id)
        .values(status="lost")
    )
    return trip
```

Now try to break it. We give the same trip to three drivers, and all three accept at the same time:

```python
from concurrent.futures import ThreadPoolExecutor

engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Session = sessionmaker(engine, expire_on_commit=False)
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)
now = datetime.now(UTC)
key = uuid.uuid4()

with Session.begin() as s:
    trip = create_trip(s, rider_id=1, request_id=key, price=1250)
with Session.begin() as s:
    again = create_trip(s, rider_id=1, request_id=key, price=1250)
print(again.id == trip.id)  # -> True

with Session.begin() as s:
    first = dispatch_one(s, lambda trip: [11, 12, 13], now)
    later = now + timedelta(seconds=15)
    others = [Offer(trip_id=trip.id, driver_id=d, expires_at=later) for d in (12, 13)]
    s.add_all(others)


def accept(offer: Offer) -> str:
    try:
        with Session.begin() as s:
            accept_offer(s, offer.id, offer.driver_id, now)
        return "accepted"
    except (Conflict, IntegrityError):
        return "refused"


with ThreadPoolExecutor(3) as pool:
    print(sorted(pool.map(accept, [first, *others])))
# -> ['accepted', 'refused', 'refused']
```

The code catches `IntegrityError` too. If a driver somehow accepts offers for two different trips at once, the two trips have different locks. Then the partial unique index stops the second one.

### Expired offers

A worker marks old offers every second. It uses `skip_locked`, so it never waits for a driver who is accepting right now:

```python
def expire_offers(session, now: datetime) -> int:
    old = (
        select(Offer.id)
        .where(Offer.status == "pending", Offer.expires_at <= now)
        .limit(500)
        .with_for_update(skip_locked=True)
    )
    done = session.execute(
        update(Offer).where(Offer.id.in_(old)).values(status="expired")
    )
    return done.rowcount


with Session.begin() as s:
    waiting = create_trip(s, rider_id=2, request_id=uuid.uuid4(), price=900)
with Session.begin() as s:
    print(dispatch_one(s, lambda trip: [21, 22], now).driver_id)  # -> 21
after = now + timedelta(seconds=16)
with Session.begin() as s:
    print(expire_offers(s, after))                                # -> 1
with Session.begin() as s:
    print(dispatch_one(s, lambda trip: [21, 22], after).driver_id)  # -> 22
```

Driver 21 didn't answer, so the loop moved on to driver 22 by itself.

## Deep dive 4: live updates

The rider's phone needs two streams with different rules:

- **Status events**: must arrive in the end. Few of them.
- **Car positions**: only the newest matters. A lost one is replaced in 4 seconds.

Both arrive through Redis pub/sub on a channel per trip, and the rider's gateway subscribes to it. The basic code is in the Streaming, WebSockets, Files and Background Work topic.

Pub/sub forgets everything. If the phone is offline for a second, the event is gone. So don't try to make the channel reliable. Make **recovery** simple:

```mermaid
sequenceDiagram
  participant P as Rider phone
  participant G as Gateway
  participant T as Trip API
  P->>G: connect
  G->>G: subscribe to trip channel
  P->>T: GET active trip
  T-->>P: arrived, version 4
  G-->>P: event version 3
  P->>P: ignore, 3 is older than 4
  G-->>P: event version 5
  P->>P: apply
```

The order matters: **subscribe first, then read the state**. The other way round leaves a small hole in which an event can disappear. Each event carries the full status and a version, so duplicates and old events do no harm.

We don't ask for missed events one by one. Someone who comes out of a tunnel wants to know the state now, not the history. If the socket can't open at all, the app asks for the active trip every 5 seconds, and everything still works.

When the app is in the background there is no socket. The relay also asks the push service to send the important changes: driver found, driver arrived, trip cancelled.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** this is the server half of something you have probably built. The app replaces its state if `new.version > old.version`, like a reducer that is safe to call twice. The server's job is to make that possible with a full snapshot and a version in every message.

## Failure modes

| What fails | What happens | What we do |
| --- | --- | --- |
| Redis loses all positions | No candidates for some seconds | Drivers resend, loop retries |
| A gateway dies | Its phones disconnect | Reconnect with random delay, read snapshot |
| Dispatcher dies mid-trip | Its transaction rolls back | Another worker takes the trip |
| Routing service is slow | Ranking blocks | Timeout, use straight-line distance |
| Postgres primary fails | No new trips or changes | Failover to a synchronous replica; apps retry |
| Relay stops | Phones see old status | Alert on age of oldest unpublished event |

> [!WARNING]
> Think about the driver in the car. If "complete trip" fails because the API is down, the driver must still be able to leave. The app stores the action with its time and an id, and sends it later. The server accepts it, because the change is idempotent.

## Scaling and operations

### In this order

1. **Gateways**: add processes. They hold no state that matters.
2. **Redis**: one key per area. Move busy areas to their own node. Split a very big area into H3 cells.
3. **Postgres**: first a connection pooler and a read replica for history screens. Then partition old trips by month.
4. **Regions**: a trip never crosses a continent, so give each region its own full copy of the system. This limits the damage of an incident too.

Splitting by **area** works because riders and drivers are local. The hard places are the borders: use whole metropolitan areas, not legal city limits, and let a search near a border ask two keys.

### Security and privacy

- Check ownership on each call: only the assigned driver can start this trip. Return `404` to anyone else.
- A rider may see a driver's position only during their own trip. Close the subscription when the trip ends.
- Positions are personal data about where people live. Limit who can query them, log each access, delete old tracks.
- Don't trust the phone. A jump of 3 km in 4 seconds is a fake GPS app or a broken sensor.

### What to measure

- Business: share of requests that find a driver, time to first offer, acceptance rate, cancellations after assignment. Per city.
- Technical: position age when we search, age of the oldest unpublished event, open sockets, pool wait time.
- One very good alert: **number of trips in `searching` for more than 3 minutes**. It catches almost any fault in the chain.

## Pitfalls and interview traps

> [!TRAP]
> **"Redis says the driver is free, so assign them."** Redis is a hint. Between reading and writing, another worker can take the driver. The decision needs a constraint or a lock in Postgres.

> [!TRAP]
> **A lock in Redis as the only protection.** A lock with a timeout can expire while its owner is paused. It is fine for saving work, but not as the reason a driver is never double-booked.

> [!TRAP]
> **Starting with microservices and Kafka.** 50 trips a second fits in one service and one database. Draw the simple version, then say which number would make you split it.

## Interview questions

### Q1. How do you start this design in an interview?

I first ask what is in scope: fixed price or bidding, how many cities, how offers work. Then I estimate, and the estimate gives me the main idea. There are about 50 trips a second, but 25,000 positions a second.

So I say that I see two systems: a fast stream of throwaway data in Redis, and a small, strict set of records in Postgres.

After that I draw the flow of one trip from request to payment, and I offer three deep dives: the geo index, double booking and live updates. The interviewer can choose.

### Q2. Why not store driver positions in Postgres?

It is possible at a small size, and PostGIS is very good at geo queries. The problem is the write pattern. Every driver updates the same row every 4 seconds. Postgres doesn't overwrite a row, it writes a new version, writes the log to disk, updates the index and later cleans up the old version.

We would pay for durability that we don't want, and this load would hurt the trips in the same database.

I still use PostGIS for data that changes rarely: city borders, airport zones, price areas. For a pilot with 200 drivers, I would even accept positions in Postgres, behind one small class, so that it can be changed later.

### Q3. How do you guarantee that a driver never has two trips?

With a partial unique index in Postgres on `driver_id`, only for trips that are assigned, arrived or on trip. Even if two servers have the same bug at the same moment, the second transaction fails.

A second index allows one pending offer per driver, so we rarely reach that conflict. The set of busy drivers in Redis only saves useless work.

The order of trust is important. The cache is a hint, the lock on the trip makes races orderly, and the constraint is the guarantee. In the API the integrity error becomes a `409`, and the driver's app shows "this trip is no longer available".

### Q4. The driver taps Accept in the same moment as the rider taps Cancel. What happens?

Both requests lock the same trip row with `SELECT ... FOR UPDATE`. One gets it first, and the other waits a few milliseconds.

If cancel is first, the trip is `cancelled` when accept gets the lock. The change from `cancelled` to `assigned` isn't in the table of allowed moves, so the driver gets a `409`.

If accept is first, the trip is `assigned`, and cancel is still allowed from there. The rider cancels an assigned trip, the driver is free again and receives an event. Perhaps a cancellation fee applies, but that is a business rule.

I don't need to prevent the race. I need to make sure it has only correct endings, and the version number tells both phones which state is the last.

### Q5. What is wrong with this code?

```python
def accept(session, trip_id: int, driver_id: int):
    trip = session.get(Trip, trip_id)
    if trip.status != "searching":
        raise Conflict("too late")
    trip.driver_id = driver_id
    trip.status = "assigned"
    session.commit()
```

It checks and then acts, without a lock. Two drivers can both read `searching`, both pass the check, and both write. The second commit overwrites the first, so driver one thinks they have the trip and drives to the rider for nothing. The unique index doesn't help here, because these are two **different** drivers.

It also doesn't check that this driver had an offer, and it leaves no event.

I would read with `with_for_update=True`. Another correct way is one conditional update: `update(Trip).where(Trip.id == trip_id, Trip.status == "searching")`, and then check that one row changed. I prefer the lock here because I also change the offers in the same transaction.

### Q6. What does this print?

```python
import os

import redis

r = redis.Redis.from_url(os.environ["REDIS_URL"])
key = "ride:quiz:seen"
r.delete(key)
print(r.zadd(key, {"d1": 100}, gt=True, ch=True))  # -> 1
print(r.zadd(key, {"d1": 90}, gt=True, ch=True))   # -> 0
print(r.zadd(key, {"d1": 110}, gt=True))           # -> 0
print(r.zscore(key, "d1"))                         # -> 110.0
r.delete(key)
```

It prints `1`, `0`, `0` and `110.0`.

`GT` means "update only if the new score is greater". The first call adds the member. The second is older, so nothing changes. The third **does** update the score, but without `CH` the command returns only the number of *added* members, which is zero.

This is a real bug source. If you forget `ch=True`, your code thinks that every update after the first one is old, and cars stop moving on the map.

### Q7. One offer at a time, or many at once?

One at a time is the simple start. No driver loses a race, and we can choose the best one. The weak side is time: if three drivers ignore a 15 second offer, the rider has waited 45 seconds.

Sending to many is faster, but most drivers who tap get "too late", and after a while they stop trusting offers. It makes sense when acceptance is low, or when drivers bid with their own price.

My first improvements are smaller: predict who will probably accept, and shorten the time. With enough traffic I would move to batches. The locking code doesn't change, so I can try the style in one city and measure it.

### Q8. Would you really write the position ingest in Python?

I would start in Python, and I would measure early. The work per message is small: parse, validate, put in a buffer. An asyncio process can do thousands of these per second, and the load splits easily over processes because connections are independent.

I would help it with small messages, uvloop, and batches to Redis so that we don't pay one round trip per point.

If we then need, say, 40 processes only for this, a small gateway in Go or Rust can be cheaper to run. It is a good candidate, because it has almost no business logic. But a second language costs hiring, tooling and on-call knowledge, so I want a cost figure before I bring that to the team.

### Q9. Redis goes down at Friday 18:00. Walk me through it.

New trips can still be created, because they only need Postgres, but the dispatcher finds no candidates. Trips stay in `searching`. Drivers on a trip can still arrive, start and complete. Riders don't see the car move, and status events come by push and by polling.

The dispatcher must handle this calmly: short timeouts, a circuit breaker, and it doesn't mark trips as `no_drivers` during the incident. That last point is easy to forget.

When the replica takes over, drivers write their positions within seconds, and waiting trips get offers. The danger now is the wave: all waiting trips search at once, and all sockets reconnect. So retries have random delays, and the loop has a limit per second.

After the incident I would ask whether pub/sub and positions should be in separate Redis instances.

### Q10. How would surge pricing fit in?

Divide the city into cells, for example with H3. Every minute, a job counts the open requests and the free drivers in each cell, smooths them with the neighbours, and calculates a multiplier. It stores the result in Redis with a short lifetime.

The quote endpoint reads the multiplier and saves the final price **in the quote**. The rider pays the price they saw, even if the multiplier changes a second later. If the data is missing, the multiplier is 1.

The interesting parts aren't technical. There must be a maximum, and an operator must be able to switch it off in an emergency, when high prices would be wrong. I would also log the inputs for each quote, because someone will ask why a price was high.

### Q11. A concert ends and one area gets ten times the traffic. What breaks first?

Not the database: the rows are small and the peak is short. The first problem is the search. Thousands of requests find the same few drivers, and most inserts of an offer conflict. The workers do a lot of useless work.

Batch matching solves this well: take all requests in the area together every two seconds, and assign them in one calculation. Until we have it, I limit the workers per area, so one stadium can't use all the capacity of other cities.

On the product side, I would show an honest waiting time and offer pickup points away from the crowd.

### Q12. How do you test a new matching algorithm in production?

First offline: replay a week of real requests and compare waiting times. Then **shadow mode**, where it runs next to the old one and only logs its choice.

Then a real experiment, and here is a trap. A normal A/B test by rider gives wrong numbers, because both groups share the same drivers. If group A takes the best drivers, group B looks worse, even if nothing changed for the city.

So I would use a **switchback** test: the whole city uses algorithm A for an hour, then B, changing in a random order over some weeks. I watch waiting time, cancellations and driver income, not only one number. The rollout goes city by city, with a flag that turns it off in seconds.

## Problem solving

### Problem 1: Match a batch of riders and drivers

You get the travel time in minutes from each driver to each rider. Compare two ways: give each rider, in order, the closest free driver, or find the assignment with the smallest total. When is the simple way bad?

#### Solution

```python
from itertools import permutations

ETA = {  # rider -> driver -> minutes
    "Ana": {"d1": 2, "d2": 3, "d3": 9},
    "Ben": {"d1": 3, "d2": 9, "d3": 11},
    "Cleo": {"d1": 6, "d2": 5, "d3": 4},
}


def greedy(eta: dict) -> dict[str, str]:
    free, result = set(next(iter(eta.values()))), {}
    for rider, times in eta.items():
        result[rider] = min(sorted(free), key=times.__getitem__)
        free.remove(result[rider])
    return result


def best(eta: dict) -> dict[str, str]:
    riders, drivers = list(eta), list(next(iter(eta.values())))
    options = (dict(zip(riders, p)) for p in permutations(drivers, len(riders)))
    return min(options, key=lambda pairs: total(eta, pairs))


def total(eta: dict, pairs: dict[str, str]) -> int:
    return sum(eta[rider][driver] for rider, driver in pairs.items())


for method in (greedy, best):
    pairs = method(ETA)
    print(method.__name__, pairs, total(ETA, pairs))
```

```text
greedy {'Ana': 'd1', 'Ben': 'd2', 'Cleo': 'd3'} 15
best {'Ana': 'd2', 'Ben': 'd1', 'Cleo': 'd3'} 10
```

Ana takes `d1` and saves one minute, but Ben then waits six minutes longer. The simple way is bad when several riders want the same driver, which is normal in a busy centre.

Trying all permutations is only for the explanation: 10 riders already give 3.6 million options. This is the **assignment problem**, and `scipy.optimize.linear_sum_assignment` solves it in polynomial time. Run it per area, every few seconds, and add a rule that nobody waits more than a few rounds.

## Recap

- Split the data first: **positions** are many and worthless after seconds, **trips** are few and strict.
- Positions go to Redis GEO, one key per area, in batches. The index rebuilds itself after a crash.
- Filter by last seen time, and don't trust the phone's clock.
- Find candidates by distance, choose by travel time.
- Partial unique indexes guarantee one open trip per driver and per rider. Redis is only a hint.
- Lock the trip row, check the allowed moves, then write the change and its event in one transaction.
- The dispatcher is a repair loop over the database, so a lost message can't leave a rider waiting.
- For live updates: subscribe, read a full snapshot, ignore older versions.
- Scale by area. Watch trips that stay in `searching` too long.
