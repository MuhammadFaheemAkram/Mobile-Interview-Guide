---
title: Messaging, Events and the Outbox
summary: "How services tell each other what happened: queues and logs, ordering with partitions, duplicates, the dual-write problem and a working transactional outbox in SQLAlchemy."
level: senior
tags: [messaging, kafka, rabbitmq, sqs, outbox, saga, sqlalchemy]
checked: 2026-12-23
---

## Overview

A customer places an order. Now the kitchen must see it, the customer must get an email, and the loyalty service must add points. The order endpoint could call each of them over HTTP. Then it is as slow as all three together, and it fails when any of them is down.

With **messaging**, the order service writes one message, "order 7 was placed", to a **broker**. The broker is a server that stores messages and hands them to other programs. Each service reads the message when it is ready.

The request is fast, a service can be down for a while without breaking the others, and you can add readers without changing the sender. The price is **eventual consistency**: for a moment, the order exists and the points do not.

Interviewers like it because the happy path is easy and the failures are not. Can a message be lost? Arrive twice? Arrive in the wrong order? What if the process dies between the database and the broker?

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** `NotificationCenter`, a `SharedFlow` or a `StreamController` has the same shape: publish once, many listeners. But those live in one process, and an event is gone if nobody listens. A broker keeps the message on disk, and it must assume that sender and reader can crash at any line.

## How it works under the hood

### Commands and events

A **command** asks one receiver to do something: `SendReceipt`. The sender knows who will act. Background jobs, covered in the previous topic, are commands.

An **event** says that something happened, in the past tense: `OrderPlaced`. There can be no receiver, one or many, and the sender doesn't know them. This topic is mostly about events.

### Queue or log

There are two families of broker.

A **queue** is a to-do list. A worker takes a message, does the work and confirms it with an **ack** (acknowledgement). Then the broker deletes the message.

A **log** is an append-only file. Reading does not delete anything. Each reader remembers its own position, called the **offset**, and old messages stay until a time or size limit.

```mermaid
flowchart TD
  P["Order service"] --> Q["Queue: message removed after ack"]
  P --> L["Log: messages stay"]
  Q --> W1["Worker 1"]
  Q --> W2["Worker 2"]
  L -->|own offset| E["Email service"]
  L -->|own offset| A["Analytics"]
```

| | Queue | Log |
| --- | --- | --- |
| After reading | Deleted | Kept, for example 7 days |
| Read old messages again | No | Yes, move the offset back |
| Many different readers | One queue each | Same log, own offsets |
| Retry one message | Easy | You build it |
| Order | Weak with many workers | Strict in a partition |
| Examples | RabbitMQ, SQS | Kafka, Redis Streams |

### The usual products

- **RabbitMQ**: a queue broker with flexible routing. You publish to an **exchange**, and rules copy the message into queues. For important data use **quorum queues**, which are replicated.
- **Amazon SQS**: a managed queue with nothing to operate. A message that you read is hidden for the **visibility timeout** (30 seconds by default). If you don't delete it in time, it appears again. For many receivers, publish to SNS, which copies into one SQS queue per service.
- **Kafka**: a distributed log for high volume, many readers and replay.
- **Redis Streams**: a small log with consumer groups. Useful if you already have Redis and can accept losing the last moments after a crash.

The border is no longer sharp. RabbitMQ has streams, and since Kafka 4.2 **share groups** give queue behaviour on a Kafka topic.

### Partitions: order and scale from one idea

A Kafka **topic** is a named log. It is split into **partitions**, and each partition is an ordered log of its own. There is no order between partitions.

The producer gives each message a **key**. The same key always goes to the same partition, so all messages with that key stay in order. For orders, the key is the order id.

A **consumer group** is the set of processes of one service. Kafka gives each partition to exactly one member of the group:

```mermaid
flowchart LR
  K["Key: order id"] --> P0["Partition 0"]
  K --> P1["Partition 1"]
  K --> P2["Partition 2"]
  P0 --> C1["Consumer 1"]
  P1 --> C1
  P2 --> C2["Consumer 2"]
```

Two results follow:

- With 3 partitions, a fourth consumer in the group has nothing to do. **Partitions are the limit of parallel reading** in a normal consumer group.
- If you add partitions later, a key can move to another partition. For a short time its order is not guaranteed.

SQS FIFO queues have the same idea under another name: the **message group id**.

### Delivery guarantees

| Guarantee | How | Risk |
| --- | --- | --- |
| At most once | Confirm, then work | Crash loses the message |
| At least once | Work, then confirm | Crash repeats the work |
| Exactly once | Not possible across two systems | See below |

Nearly everyone uses **at least once**. A consumer can finish the work and die before the ack, so the broker must send the message again.

In Kafka the ack is the offset commit. Client libraries often commit on a timer by default, which can confirm a message while your handler is still running. Turn that off and commit after the work.

You then make the consumer **idempotent**: handling the same message twice has the same effect as once. At-least-once delivery plus an idempotent consumer is often called **effectively once**.

Kafka's transactions give exactly-once results, but only from Kafka to Kafka. They do not cover your Postgres or your email provider.

### The dual-write problem

Look at two lines that appear in many code bases: commit the order, then publish the event. They write to two systems, and no transaction covers both.

- Commit works, then the process dies: the order exists, and nobody hears about it.
- Publish first, then the commit fails: everybody hears about an order that does not exist.

No order of the two lines is safe, and `try`/`except` can't help because the process itself can be gone. The bug is rare and leaves nothing in the logs.

### The transactional outbox

The solution is to write only to **one** system. In the same database transaction, save the order **and** a row in a table called `outbox`. Both are saved or neither is. A separate process, the **relay**, reads the outbox and publishes.

```mermaid
sequenceDiagram
  participant API as Order API
  participant DB as Postgres
  participant R as Relay
  participant B as Broker
  API->>DB: insert order and outbox row
  API->>DB: commit
  R->>DB: read waiting rows
  R->>B: publish
  B-->>R: stored
  R->>DB: mark as published
```

If the relay dies between "publish" and "mark", it publishes the row again after a restart. So the outbox turns "maybe lost" into "maybe twice", and an idempotent consumer can handle "twice".

There are two kinds of relay. A **polling** relay runs a query every second or so, which is what we build below. **Change data capture** (CDC), for example Debezium, reads the Postgres write-ahead log instead. It is faster and has no polling load, but it is another system to run. If it stops, Postgres keeps the log for it, and the disk can fill up. So start with polling, and move to CDC for high volume.

### Sagas: a transaction across services

"Place order" needs a payment, a stock reservation and a courier, in three services. One database transaction can't cover them. A **saga** is a chain of local transactions. If step three fails, you run **compensations** for steps two and one: release the stock, refund the payment.

| | Choreography | Orchestration |
| --- | --- | --- |
| Who decides | Each service reacts to events | One coordinator sends commands |
| Good for | 2 or 3 simple steps | Longer flows, money |
| Weak side | Nobody can see the whole flow | The coordinator knows a lot |

A compensation is not a rollback. Other people saw the state in between, and an email can't be unsent. So use visible states such as `pending`, and put the step that is hardest to undo last.

### Schema evolution

A message format is a public API with one extra difficulty: old messages are still in the log, and you can't deploy the producer and all consumers in the same second.

| Change | Safe? |
| --- | --- |
| Add an optional field | Yes |
| Add a new event type | Yes, if readers skip unknown types |
| Add an enum value | Only if readers accept unknown values |
| Remove or rename a field | No |
| Change a type or a unit | No |

A consumer that ignores what it doesn't know is a **tolerant reader**. Pydantic models ignore unknown fields by default, so don't set `extra="forbid"` on events. Give each new field a default, because old messages don't have it.

For an unsafe change, publish the new version next to the old one, move the consumers, then stop the old one. With many teams, a **schema registry** checks each new version automatically, usually with Avro, Protobuf or JSON Schema.

## Code examples

### A tiny log, to see partitions and offsets

This is Kafka's model in a few lines, without disks and networks:

```python
from collections import defaultdict
from zlib import crc32

logs: list[list[str]] = [[], []]  # one topic with two partitions
offsets: dict[tuple[str, int], int] = defaultdict(int)


def publish(key: str, value: str) -> None:
    logs[crc32(key.encode()) % len(logs)].append(f"{key} {value}")


def read(group: str, partition: int) -> list[str]:
    batch = logs[partition][offsets[group, partition]:]
    offsets[group, partition] += len(batch)  # the commit
    return batch


for status in ("placed", "paid"):
    for order in ("A1", "B2", "C3"):
        publish(order, status)

print(logs[0])
print(logs[1])
print(len(read("email", 0)), len(read("email", 0)), len(read("analytics", 0)))
```

```text
['B2 placed', 'B2 paid']
['A1 placed', 'C3 placed', 'A1 paid', 'C3 paid']
2 0 2
```

Each order is in the right sequence inside its partition. `email` finds nothing the second time, but `analytics` still gets everything, because its offset is separate.

### The outbox table

The rest uses real SQLAlchemy on Postgres. The code is synchronous to stay short. With `AsyncSession` it is the same with `await`.

```python
import os
import uuid
from datetime import UTC, datetime
from decimal import Decimal

from sqlalchemy import DateTime, Index, create_engine, func, select, text
from sqlalchemy.dialects.postgresql import JSONB, insert
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker


class Base(DeclarativeBase):
    type_annotation_map = {dict: JSONB, datetime: DateTime(timezone=True)}


class Order(Base):
    __tablename__ = "orders"
    id: Mapped[int] = mapped_column(primary_key=True)
    customer_id: Mapped[int]
    total: Mapped[Decimal]


class OutboxEvent(Base):
    __tablename__ = "outbox"
    id: Mapped[int] = mapped_column(primary_key=True)
    event_id: Mapped[uuid.UUID] = mapped_column(default=uuid.uuid4, unique=True)
    type: Mapped[str]
    key: Mapped[str]  # decides the partition
    payload: Mapped[dict]
    published_at: Mapped[datetime | None]
    __table_args__ = (
        Index("ix_outbox_waiting", "id", postgresql_where=text("published_at IS NULL")),
    )
```

The partial index contains only the waiting rows. It stays small even if the table has millions of old ones.

### Saving the order and the event together

```python
engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Session = sessionmaker(engine)
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)


def place_order(session, customer_id: int, total: Decimal) -> Order:
    order = Order(customer_id=customer_id, total=total)
    session.add(order)
    session.flush()  # sends the INSERT, so order.id exists
    session.add(OutboxEvent(
        type="OrderPlaced",
        key=str(order.id),
        payload={"order_id": order.id, "customer_id": customer_id,
                 "total": str(total)},
    ))
    return order


with Session.begin() as session:  # commits at the end
    place_order(session, customer_id=42, total=Decimal("19.50"))

try:
    with Session.begin() as session:
        place_order(session, customer_id=43, total=Decimal("5.00"))
        raise RuntimeError("something failed before the commit")
except RuntimeError:
    pass

with Session() as session:
    print(session.scalar(select(func.count(Order.id))))        # -> 1
    print(session.scalar(select(func.count(OutboxEvent.id))))  # -> 1
```

`place_order` never commits. The caller owns the transaction, so the order and the event can't be separated by accident.

### The relay

```python
class FakeBroker:
    def __init__(self) -> None:
        self.messages: list[dict] = []

    def publish(self, topic: str, key: str, message: dict) -> None:
        self.messages.append(message)


def relay_once(broker: FakeBroker, batch: int = 100) -> int:
    waiting = (
        select(OutboxEvent)
        .where(OutboxEvent.published_at.is_(None))
        .order_by(OutboxEvent.id)
        .limit(batch)
        .with_for_update(skip_locked=True)
    )
    with Session.begin() as session:
        events = session.scalars(waiting).all()
        for event in events:
            message = {"id": str(event.event_id), "type": event.type,
                       "data": event.payload}
            broker.publish("orders", event.key, message)
            event.published_at = datetime.now(UTC)
        return len(events)
```

A small loop calls `relay_once` again and sleeps for a second when it returned nothing. `skip_locked` lets a second relay run without publishing the same rows, but then two events of one order can go out in the wrong order. If order matters, keep one relay active.

The relay calls the broker inside a transaction, which an endpoint should never do. Here it is acceptable: it holds one connection, and it locks only rows that no request needs.

Now the bad case. The broker accepts the message, and then the relay dies before its commit:

```python
class DyingBroker(FakeBroker):
    def publish(self, topic: str, key: str, message: dict) -> None:
        super().publish(topic, key, message)
        raise SystemExit("process killed")


broker = DyingBroker()
try:
    relay_once(broker)
except SystemExit:
    print("sent:", len(broker.messages))  # -> sent: 1

healthy = FakeBroker()
print("relayed:", relay_once(healthy))    # -> relayed: 1
print("relayed:", relay_once(healthy))    # -> relayed: 0

sent = broker.messages + healthy.messages
print(len(sent), len({m["id"] for m in sent}))  # -> 2 1
```

Two messages, one `id`. Nothing was lost, and the stable id lets the consumer see the duplicate.

### An idempotent consumer with an inbox table

The consumer stores the id of each handled event **in the same transaction** as its own change:

```python
class Inbox(Base):
    __tablename__ = "inbox"
    consumer: Mapped[str] = mapped_column(primary_key=True)
    event_id: Mapped[uuid.UUID] = mapped_column(primary_key=True)


class Points(Base):
    __tablename__ = "points"
    customer_id: Mapped[int] = mapped_column(primary_key=True)
    balance: Mapped[int]


Base.metadata.create_all(engine)
with Session.begin() as session:
    session.merge(Points(customer_id=42, balance=0))


def add_points(message: dict) -> str:
    claim = (
        insert(Inbox)
        .values(consumer="loyalty", event_id=uuid.UUID(message["id"]))
        .on_conflict_do_nothing()
        .returning(Inbox.event_id)
    )
    with Session.begin() as session:
        if session.scalar(claim) is None:
            return "duplicate, skipped"
        points = session.get_one(
            Points, message["data"]["customer_id"], with_for_update=True
        )
        points.balance += int(Decimal(message["data"]["total"]))
        return f"balance {points.balance}"


for message in sent:
    print(add_points(message))
```

```text
balance 19
duplicate, skipped
```

If two copies arrive at the same moment, the second `INSERT` waits for the first transaction and then finds the conflict. The primary key does the work, not a check in Python. A job can delete inbox rows that are older than any possible second delivery.

## Pitfalls and interview traps

> [!TRAP]
> **"Kafka guarantees order."** Only inside one partition, and only if you publish with a key. And if your consumer starts a new `asyncio` task for each message, you lose the order again in your own code.

> [!TRAP]
> **"Kafka gives us exactly once."** Only for reading from Kafka and writing to Kafka. As soon as a handler writes to Postgres or calls an API, you need an idempotent consumer.

> [!TRAP]
> **Marking a message as handled in a separate transaction.** If you save the id first and crash, the work is lost. If you do the work first and crash, it repeats. The id and the change must share one commit.

> [!WARNING]
> Python's `hash("order-7")` gives a different value in each process. Never use it to choose a partition. Use a stable function such as `crc32`, or let the client library do it.

## Interview questions

### Q1. Why would you put a message broker between two services?

To separate them in time. The sender writes the message and continues. The receiver can be slow, restarting or down for ten minutes, and it catches up later.

It also absorbs peaks. If 5,000 orders arrive in one minute and the email provider allows 20 a second, the messages wait in the broker instead of failing. And I can add a new reader, such as analytics, without touching the order service.

The cost: the result is not immediate, so the app needs a "processing" state. Messages can arrive twice, debugging is harder, and somebody must run the broker.

So if the caller needs the answer now, for example "is this card valid", I use a normal HTTP call. For "tell others that this happened", I use a message.

### Q2. What is the difference between a queue and a log?

A queue deletes a message after a worker confirms it. A log keeps messages for a set time, and each reader stores its own position.

So with a log I can add a new service today and let it read last week's events, or move the offset back after fixing a bug.

A queue is better for work. Each message is confirmed or retried alone, so one bad message doesn't block the others, and I add workers freely.

My default: jobs go to a queue such as SQS or RabbitMQ. Facts that many services need, with replay or high volume, go to a log such as Kafka. For a small product I start with a queue, or even with Postgres, because Kafka is a lot to operate for a few messages a second.

### Q3. How does Kafka keep messages in order?

A topic is split into partitions, and each partition is an ordered log. The producer sends a key, and the key is hashed to a partition. In a consumer group, one partition is read by only one consumer. So all messages with the same key are read in order. Between partitions there is no order.

That is why I choose the key carefully: the smallest thing that really needs order, usually the id of the order or the account. If the key is too wide, such as the country, one partition gets most of the traffic. That is a **hot partition**, and more consumers don't help.

### Q4. You have 6 partitions and add a tenth consumer to the group, but it doesn't get faster. Why?

Because a partition belongs to exactly one consumer in the group. With 6 partitions, 6 consumers work and 4 wait as spares.

I can add partitions, but that changes the mapping from key to partition, so I plan it. For new topics I choose more partitions than I need today.

Before that, I check why each message is slow. Often it is one HTTP call or one commit per message. Handling a batch with one database transaction can give ten times more without any new partition.

If I don't need order at all, a queue, or a Kafka share group, fits better, since there the number of workers isn't tied to partitions.

### Q5. What does at-least-once delivery mean for your consumer code?

It means that my handler will see some messages twice, so running it twice must be harmless. The usual reason: the handler finished, and the process died before the ack.

I prefer work that is naturally idempotent, such as "set status to paid". For work like "add 10 points", I store the event id in an inbox table with a unique key, in the same transaction as the points. A second delivery hits the key and is skipped.

For an external call, such as a payment, I pass the event id as the idempotency key, so the provider removes the duplicate.

### Q6. What is wrong with this endpoint?

```python
@app.post("/orders", status_code=201)
async def create_order(body: OrderIn, session: SessionDep) -> OrderOut:
    order = Order(**body.model_dump())
    session.add(order)
    await session.commit()
    await producer.send_and_wait("orders", order_event(order))
    return OrderOut.model_validate(order)
```

It is a dual write. If the process dies after `commit`, or the broker is down, the order is saved and no event is published. The kitchen never sees it.

Also, if `send_and_wait` raises, the client gets a `500` for an order that exists. The app tries again, and now there are two orders. Swapping the lines doesn't help, because then we could announce an order that was never saved.

I would add an outbox row in the same transaction and let a relay publish it. The endpoint then depends only on Postgres, so it also stays available when the broker is down. For the retry from the app, I would add an idempotency key to the endpoint.

### Q7. Explain the transactional outbox and its costs.

The service writes its change and an `outbox` row in one transaction. A relay reads the unpublished rows, sends them to the broker, waits for the confirmation and marks them.

The guarantee is: if the order is committed, the event will be published at least once. If the transaction rolls back, there is no event.

The costs: a short delay, more writes in the main database, a new process to run, and duplicates, so consumers must be idempotent. I also plan the clean-up: published rows are deleted after some days.

The metric that matters is the **age of the oldest waiting row**. If it grows, the relay is dead or the broker refuses messages, and users will notice soon.

### Q8. A consumer meets a message that always fails. What happens, and what should happen?

In a queue, the message comes back again and again. Quorum queues in RabbitMQ stop after 20 deliveries by default and drop the message, unless a dead-letter exchange is configured. In SQS I set a maximum receive count and a dead-letter queue.

In Kafka it is worse. The consumer can't pass the message without moving its offset, so everything behind it in the partition waits.

So I separate two cases. If the dependency is down, all messages will fail. I pause and retry with backoff, since skipping would only fill the dead-letter topic. If this one message is bad, such as invalid data, I try a few times, write it to a dead-letter topic with the error, and continue.

Then somebody must look at it: an alert when the count is above zero, and a tool to send messages back after the fix. If order matters, I also hold later messages with the same key.

### Q9. How do you do a transaction across the payment, stock and delivery services?

First I ask if they must be separate. If two of them always change together, one service with one database transaction is much simpler.

If they are separate, I use a saga. Each step is a local transaction, and each step has a compensation: reserve and release, charge and refund. For a flow with money I prefer an orchestrator. It stores the state of each order in a table, sends the next command and handles timeouts. Then I can answer "where is order 7?" with one query.

The order of steps matters. I authorise the card early and capture the money last, because releasing an authorisation is easier than a refund. Compensations can fail too, so they are retried and idempotent, and in the end a person gets an alert.

I avoid two-phase commit: it holds locks while waiting for other services, and most HTTP APIs don't support it.

### Q10. What do you put inside an event: only the id, or all the data?

There are two styles. A **thin** event has the id and type, and the consumer calls back for details. It is small, but every event causes a request to the producer, so the services depend on each other again.

A **fat** event carries the data that readers need at that moment. Consumers work alone, even if the producer is down. The cost is a larger contract, and copies of data in other places.

I usually choose the fat form with only the fields that readers use, plus an envelope: event id, type, version, time and correlation id.

I keep personal data out, because events are copied widely, which makes a deletion request hard. For large content I send a reference to object storage, since brokers have size limits, for example 1 MiB in SQS.

### Q11. How do you change an event that five teams consume?

I treat it as a public API. Adding an optional field is safe, so most changes should be that. The consumers must ignore unknown fields and unknown types, and I would write this rule down for all teams.

For a breaking change, such as splitting `name` into two fields, I use expand and contract. The producer sends both forms for a while. Each team moves to the new one. When no one reads the old form, I remove it. If the shape is really different, I publish `OrderPlaced.v2` next to the first.

With a log, old messages are still there. A consumer that replays from the start must be able to read all versions.

> [!SENIOR]
> Describe how it is enforced, not only the rule: the schemas live in one repository or a registry, and CI rejects an incompatible change. Then nobody has to remember it.

### Q12. Incident: a consumer is two million messages behind. What do you do?

First I check whether the **lag** (messages written but not read) is growing or shrinking, and since when. If it began at a deploy, I roll back.

Then I look for the reason. One partition behind means a bad message or a hot key. All partitions behind means that the consumer is slow or restarting. A common loop: handling takes longer than the broker's time limit, the consumer is removed from the group, the partitions move, and the same batch starts again.

To catch up, I scale up to the number of partitions, use larger batches, and turn off optional work. I watch the database, because a consumer at full speed can take down the main app.

I also ask what is still useful. A push notification from six hours ago should be dropped. A payment must be processed.

Afterwards I add an alert on lag in **time**, since "30 minutes behind" says more than a message count.

> [!SENIOR]
> A catch-up is a load test of everything after the consumer. Limit the consumer's own concurrency to protect the shared database.

## Problem solving

### Problem 1: The event that the relay never saw

A colleague made the relay "simpler": it doesn't use `published_at`. It remembers the last id and asks for `id > last_id`. In production, a few events are never published. Find out why.

#### Solution

An id is taken from a sequence at **insert** time, but a row becomes visible at **commit** time. A slow transaction can take id 1 and commit after a fast one that took id 2. With the outbox model from above:

```python
with Session() as session:
    last_id = session.scalar(select(func.max(OutboxEvent.id)))
published = []


def simple_relay() -> None:
    global last_id
    query = select(OutboxEvent).where(OutboxEvent.id > last_id)
    with Session() as session:
        for event in session.scalars(query.order_by(OutboxEvent.id)):
            published.append(event.key)
            last_id = event.id


def new_event(key: str) -> OutboxEvent:
    return OutboxEvent(type="OrderPaid", key=key, payload={})


with Session() as slow, Session() as fast:
    slow.add(new_event("slow"))
    slow.flush()    # takes the lower id, not committed yet
    fast.add(new_event("fast"))
    fast.commit()   # takes the next id, visible now
    simple_relay()  # publishes "fast" and remembers its id
    slow.commit()
simple_relay()      # asks only for higher ids
print(published)    # -> ['fast']
```

The event "slow" is lost for ever. A flag on each row (`published_at IS NULL`) doesn't have this problem, because a row that appears late is still waiting. CDC avoids it too, since it follows the commit order.

So ids don't give a strict order for the whole table. For one order it is normally fine: change the order and flush before you add the event. The row lock then makes the next change of that order wait for your commit.

### Problem 2: The status that goes backwards

A search service keeps a copy of each order's status. After a retry, events can arrive late, and support sees delivered orders as "paid". The inbox table works correctly. Fix the consumer.

#### Solution

The late event isn't a duplicate, it is **old**, and the inbox can't detect that. The producer must send a version that it increases with each change of the order. The consumer accepts only a higher one:

```python
class OrderView(Base):
    __tablename__ = "order_view"
    order_id: Mapped[int] = mapped_column(primary_key=True)
    status: Mapped[str]
    version: Mapped[int]


Base.metadata.create_all(engine)


def apply(session, order_id: int, status: str, version: int) -> None:
    new = insert(OrderView).values(order_id=order_id, status=status, version=version)
    session.execute(new.on_conflict_do_update(
        index_elements=[OrderView.order_id],
        set_={"status": new.excluded.status, "version": new.excluded.version},
        where=OrderView.version < new.excluded.version,
    ))


with Session.begin() as session:
    apply(session, 7, "placed", 1)
    apply(session, 7, "delivered", 3)
    apply(session, 7, "paid", 2)       # late
    apply(session, 7, "delivered", 3)  # duplicate
    print(session.scalar(select(OrderView.status)))  # -> delivered
```

The `WHERE` in the upsert ignores old events and duplicates in one step, so this consumer needs no inbox.

It works because each event carries the **full status**. If events were changes, such as "add 1 item", skipping version 2 would lose data. Then you must wait for the missing version.

## Recap

- A command asks one receiver to act. An event tells anyone that something happened.
- A queue deletes a message after the ack. A log keeps it, and each consumer group has its own offset.
- Order exists only inside a partition, so the key decides what stays in order. Partitions also limit parallel consumers.
- Assume at-least-once delivery, and make each consumer idempotent with an inbox table, a version or an idempotency key.
- Database plus broker is a dual write. Write the event to an outbox in the same transaction, and let a relay publish it.
- A relay must not use "id greater than the last one", because ids are not in commit order.
- A saga replaces a distributed transaction with local steps and compensations. Put the hardest step to undo last.
- Add optional fields freely. Rename or remove only with expand and contract.
- Watch the age of the oldest outbox row, consumer lag in time, and the dead-letter count.
