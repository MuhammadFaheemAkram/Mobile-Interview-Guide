---
title: Design a Chat Backend
summary: "Design the server side of a messaging app: order numbers per conversation, retries without duplicates, WebSocket gateways and fan-out, receipts as watermarks, sync after offline time and push."
level: senior
tags: [system-design, chat, websocket, redis, sqlalchemy, realtime]
checked: 2026-12-23
---

## Overview

> "Design the backend of a chat app like WhatsApp or Slack. One-to-one and group chats, several devices per user, delivery and read receipts, and it must work when people are offline."

From the phone side, chat is about a local database and an outbox. From the server side, it is about one promise. **When the server says "sent", the message is safe, has a fixed place in the conversation, and will reach every device sooner or later.**

The central idea of a good design is to separate two jobs that beginners mix:

- **Saving** a message: Postgres, slow but reliable. This is the truth.
- **Telling people** about it: WebSockets, Redis, push. This is fast, but it is allowed to fail.

If telling fails, the phone finds the missing message later by asking the truth. So the live path can be simple, and nobody loses a message.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** you know the client half: message id made on the phone, optimistic bubble, outbox, retry. This topic is the other half: what the server must do so that the retry is harmless and the gap can be found.

## Requirements and scope

### Questions to ask first

| Question | Assumption here |
| --- | --- |
| How big can a group be? | 500 members |
| Several devices per user? | Yes, up to 5 |
| Edit and delete? | Yes |
| End-to-end encryption? | Not now, discussed in Q10 |
| How long is history kept? | Forever |
| Calls, bots, public channels? | Out of scope |

Group size is the most important question. A design for 500 people is wrong for a channel with a million.

### What it must do

1. Send text to a person or a group. Photos are uploaded separately, and the message holds only a reference.
2. Show the same order of messages to everybody.
3. Show sent, delivered and read.
4. Catch up after hours without network.
5. Send a push notification when no device is connected.

### How well it must do it

| Quality | Target |
| --- | --- |
| Delivery when both are online | p95 under 500 ms |
| Loss after "sent" | Never |
| Duplicates on the screen | Never |
| Order | The same for all members |
| Typing and online status | Best effort, may be lost |

## Estimates

| Item | Calculation | Result |
| --- | --- | --- |
| Messages | 5 million daily users x 40 | 200 million a day |
| Peak messages | 2,300 a second average, x 4 | about 10,000 a second |
| Deliveries at peak | x 4 connected devices on average | about 40,000 a second |
| Open sockets at peak | 20% of daily users | 1 million |
| Gateway processes | 20,000 sockets each | about 50 |
| Text storage | 200 million x 300 bytes | 60 GB a day, 22 TB a year |

20,000 sockets per process is an assumption. The limit is usually memory per connection and messages per second, so test it with your own code.

What the numbers tell us:

- Reads and writes of single messages are cheap. The number of **connections** and the total **storage** are the hard parts.
- 22 TB a year doesn't fit comfortably in one Postgres, so the data model needs a **split key** from day one. That key is the conversation.

## API

| Call | Purpose |
| --- | --- |
| `WS /live` | Frames up: `send`, `delivered`, `read`, `typing`. Frames down: `ack`, `message`, `receipt` |
| `POST /conversations/{id}/messages` | The same send, when no socket is open |
| `GET /conversations/{id}/changes?after_rev=57` | Everything new, edited or deleted since then |
| `GET /conversations/{id}/messages?before_seq=900` | Older history, page by page |
| `GET /inbox` | My conversations with their newest numbers |

Every `send` frame holds a `client_id`, a UUID that the phone made **before** the first try. The server answers with an `ack` that holds this id and the message's place in the conversation.

A socket has no status codes and no built-in request and response. So the `ack` is your own protocol. If it doesn't come in some seconds, the phone sends the same frame again.

## Architecture

```mermaid
flowchart TD
  P["Phones"] <-->|WebSocket| G["Gateways"]
  G -->|send| M["Message service"]
  P -->|changes, history| M
  M --> D["Postgres: messages"]
  M --> Q["Queue: new message"]
  Q --> F["Fan-out workers"]
  F --> R["Redis: who is on which gateway"]
  F -->|one call per gateway| G
  F -->|nobody connected| N["Push service"]
```

- **Gateways** hold the sockets. They check the token, limit the rate, and pass frames on. They know nothing about groups or permissions.
- **Message service** is the only writer. FastAPI plus Postgres.
- **Fan-out workers** take one new message and find who must hear about it.
- **Redis** holds short-lived facts: who is connected where, who is typing.

Why isn't fan-out done in the send request? In a group of 500, the sender would wait for 500 lookups. The `ack` must depend only on the database commit.

## Data model

Two numbers do most of the work in this design:

- `seq`: the **place** of a message in its conversation: 1, 2, 3. It never changes.
- `rev`: the **last change** of a message. A new message, an edit and a delete each take the next `rev` of the conversation.

`seq` is for showing messages in order. `rev` is for asking "what did I miss?".

```python
import os
import uuid
from datetime import UTC, datetime

from sqlalchemy import DateTime, ForeignKey, UniqueConstraint
from sqlalchemy import create_engine, func, select, update
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker


class Base(DeclarativeBase):
    type_annotation_map = {datetime: DateTime(timezone=True)}


class Conversation(Base):
    __tablename__ = "conversations"
    id: Mapped[int] = mapped_column(primary_key=True)
    last_seq: Mapped[int] = mapped_column(default=0)
    last_rev: Mapped[int] = mapped_column(default=0)


class Member(Base):
    __tablename__ = "members"
    conversation_id: Mapped[int] = mapped_column(
        ForeignKey("conversations.id"), primary_key=True
    )
    user_id: Mapped[int] = mapped_column(primary_key=True, index=True)
    delivered_seq: Mapped[int] = mapped_column(default=0)
    read_seq: Mapped[int] = mapped_column(default=0)
```

```python
class Message(Base):
    __tablename__ = "messages"
    conversation_id: Mapped[int] = mapped_column(
        ForeignKey("conversations.id"), primary_key=True
    )
    seq: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    rev: Mapped[int]
    sender_id: Mapped[int]
    client_id: Mapped[uuid.UUID]
    body: Mapped[str | None]  # None after a delete
    sent_at: Mapped[datetime] = mapped_column(server_default=func.now())
    edited_at: Mapped[datetime | None]
    __table_args__ = (
        UniqueConstraint("conversation_id", "sender_id", "client_id"),
        UniqueConstraint("conversation_id", "rev"),
    )
```

Look at the keys. Each one **starts with `conversation_id`**, so three things work well:

- Messages of one chat are found with one range scan of an index.
- Postgres can partition the table by `conversation_id`. It demands that unique keys contain the partition key, and ours do.
- Later, whole conversations can move to another database server.

## Deep dive 1: order and retries

### Why not sort by time?

Phone clocks are wrong, sometimes by hours. Server clocks differ by milliseconds, and two messages can have the same time. Time is for display only.

A **sequence number per conversation** has none of these problems. It also has no holes, so a phone that has 41 and receives 43 knows that something is missing.

One number for the whole system would work too, but every message in the world would wait for the same counter. Nobody needs an order between two different chats.

### Saving a message

```python
class NotAllowed(Exception):
    """Becomes a 404: don't reveal that the conversation exists."""


def lock_conversation(session, conversation_id: int, user_id: int) -> Conversation:
    if session.get(Member, (conversation_id, user_id)) is None:
        raise NotAllowed
    return session.get_one(
        Conversation, conversation_id, with_for_update=True, populate_existing=True
    )


def send_message(session, conversation_id: int, sender_id: int,
                 client_id: uuid.UUID, body: str) -> Message:
    chat = lock_conversation(session, conversation_id, sender_id)
    same = select(Message).where(
        Message.conversation_id == conversation_id,
        Message.sender_id == sender_id,
        Message.client_id == client_id,
    )
    if found := session.scalar(same):
        return found  # a retry: same message, same seq
    chat.last_seq += 1
    chat.last_rev += 1
    message = Message(
        conversation_id=conversation_id, seq=chat.last_seq, rev=chat.last_rev,
        sender_id=sender_id, client_id=client_id, body=body,
    )
    session.add(message)
    me = session.get_one(Member, (conversation_id, sender_id))
    me.read_seq = chat.last_seq  # who writes has also read
    return message
```

The row lock on the conversation does the ordering. Two senders in the same chat wait for each other for a few milliseconds. Senders in different chats don't notice each other at all.

The counter and the message are in one transaction. If it fails, both disappear, so there is no hole.

Let's test it with 20 messages at the same moment, and each one is sent twice, like a phone with a bad network:

```python
from concurrent.futures import ThreadPoolExecutor

engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Session = sessionmaker(engine, expire_on_commit=False)
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)

with Session.begin() as s:
    s.add_all([Conversation(id=1), Conversation(id=2)])
    s.flush()
    s.add_all([Member(conversation_id=c, user_id=u) for c in (1, 2) for u in (7, 8, 9)])


def send(client_id: uuid.UUID) -> int:
    with Session.begin() as s:
        return send_message(s, 1, 7, client_id, "hello").seq


ids = [uuid.uuid4() for _ in range(20)]
with ThreadPoolExecutor(8) as pool:
    seqs = list(pool.map(send, ids + ids))

print(len(seqs), len(set(seqs)))                   # -> 40 20
print(sorted(set(seqs)) == list(range(1, 21)))     # -> True
print(seqs[:20] == seqs[20:])                      # -> True
```

40 requests, 20 messages, no holes. Each retry got the same number as the first try.

### Edits and deletes

An edit changes the text, but not the place. So `seq` stays, and `rev` moves to the end:

```python
def change_message(session, conversation_id: int, user_id: int,
                   seq: int, body: str | None) -> Message:
    chat = lock_conversation(session, conversation_id, user_id)
    message = session.get(Message, (conversation_id, seq))
    if message is None or message.sender_id != user_id:
        raise NotAllowed
    if message.body is None:
        return message  # a late edit must not bring back a deleted message
    chat.last_rev += 1
    message.rev = chat.last_rev
    message.body = body  # None means deleted
    message.edited_at = datetime.now(UTC)
    return message


def changes_after(session, conversation_id: int, user_id: int,
                  rev: int, limit: int = 200) -> list[Message]:
    if session.get(Member, (conversation_id, user_id)) is None:
        raise NotAllowed
    return list(session.scalars(
        select(Message)
        .where(Message.conversation_id == conversation_id, Message.rev > rev)
        .order_by(Message.rev)
        .limit(limit)
    ))


with Session.begin() as s:
    change_message(s, 1, 7, seq=3, body="hello, corrected")
    change_message(s, 1, 7, seq=5, body=None)
with Session() as s:
    print([(m.seq, m.rev, m.body) for m in changes_after(s, 1, 8, rev=20)])
# -> [(3, 21, 'hello, corrected'), (5, 22, None)]
```

A phone that was offline asks one question, "what changed after 20?", and gets new, edited and deleted messages in one list. We keep the deleted row as a marker without text. If we removed it, offline phones would never learn about the delete.

> [!SENIOR]
> The lock gives us something less visible: changes become visible **in the order of their numbers**. With a normal database sequence they don't, and a reader can jump over a message forever. Q4 shows this bug. It is worth mentioning even if nobody asks.

## Deep dive 2: gateways and fan-out

### Sending over a socket

This is a gateway in its smallest form, in one process. The database call is synchronous here, so it runs in a thread:

```python
from collections import defaultdict

from fastapi import FastAPI, WebSocket
from fastapi.concurrency import run_in_threadpool

app = FastAPI()
online: dict[int, set[WebSocket]] = defaultdict(set)


def save(user_id: int, frame: dict) -> tuple[dict, list[int]]:
    chat_id = frame["conversation_id"]
    with Session.begin() as s:
        m = send_message(s, chat_id, user_id, uuid.UUID(frame["client_id"]),
                         frame["body"])
        members = s.scalars(
            select(Member.user_id).where(Member.conversation_id == chat_id)
        ).all()
        return {"seq": m.seq, "rev": m.rev, "body": m.body}, list(members)


@app.websocket("/live/{user_id}")  # real code takes the user from a token
async def live(socket: WebSocket, user_id: int):
    await socket.accept()
    online[user_id].add(socket)
    try:
        async for frame in socket.iter_json():
            message, members = await run_in_threadpool(save, user_id, frame)
            ack = {"ack": frame["client_id"][:4], "seq": message["seq"]}
            await socket.send_json(ack)
            for device in [d for m in members for d in list(online[m])]:
                if device is not socket:
                    await device.send_json(message)
    finally:
        online[user_id].discard(socket)
```

`save` returns only after the commit, and only then we send the `ack`. The order of these lines is the promise from the overview.

```python
from fastapi.testclient import TestClient

frame = {"conversation_id": 2, "client_id": str(uuid.UUID(int=1)), "body": "tea?"}
with (
    TestClient(app) as client,
    client.websocket_connect("/live/7") as ana,
    client.websocket_connect("/live/8") as ben,
):
    ana.send_json(frame)
    print(ana.receive_json())  # -> {'ack': '0000', 'seq': 1}
    ana.send_json(frame)       # the ack was lost, so the phone tries again
    print(ana.receive_json())  # -> {'ack': '0000', 'seq': 1}
    print(ben.receive_json())  # -> {'seq': 1, 'rev': 1, 'body': 'tea?'}
    print(ben.receive_json())  # -> {'seq': 1, 'rev': 1, 'body': 'tea?'}
```

Ben hears about the message twice and ignores the second one, because he already has `rev` 1. Telling again is good: perhaps the first time failed.

### Finding the right gateway

With 50 processes, Ben's socket is somewhere else. There are three common ways to find it:

| Way | How | Problem |
| --- | --- | --- |
| Tell all gateways | One shared channel | 50 processes read each message |
| Channel per user | Gateway subscribes for each user | A million channels |
| Registry | Redis stores user to gateway | Entries can be old |

I choose the **registry**, because a group of 500 becomes only a few calls: one per gateway, with a list of devices. The "call" can be an internal HTTP request or a message on that gateway's own Redis channel.

```python
import os
from collections import defaultdict

import redis

r = redis.Redis.from_url(os.environ["REDIS_URL"], decode_responses=True)


def key(user: int) -> str:
    return f"chat:conn:{user}"


def heartbeat(user: int, device: str, gateway: str, now: int) -> None:
    """Called on connect and every 30 s while the socket is alive."""
    r.zadd(key(user), {f"{gateway}|{device}": now + 75})
    r.expire(key(user), 150)


def route(users: list[int], now: int) -> tuple[dict[str, list[str]], list[int]]:
    with r.pipeline(transaction=False) as pipe:
        for user in users:
            pipe.zrange(key(user), now, "+inf", byscore=True)
        rows = pipe.execute()
    by_gateway, offline = defaultdict(list), []
    for user, entries in zip(users, rows, strict=True):
        if not entries:
            offline.append(user)
        for entry in entries:
            gateway, device = entry.split("|")
            by_gateway[gateway].append(f"{user}:{device}")
    return dict(by_gateway), offline
```

Each entry has its own end time as the score. So a gateway that crashes needs no cleanup: its entries simply become too old.

```python
now = 1_800_000_000
heartbeat(7, "phone", "gw1", now)
heartbeat(7, "laptop", "gw2", now)
heartbeat(8, "phone", "gw1", now - 100)  # its gateway died
heartbeat(9, "phone", "gw1", now)

print(route([7, 8, 9], now))
# -> ({'gw1': ['7:phone', '9:phone'], 'gw2': ['7:laptop']}, [8])
r.delete(key(7), key(8), key(9))
```

### Slow phones

A phone on a bad network reads slowly. If the gateway waits for it, messages for all other users wait too. So give each socket its own small queue and its own sending task. When the queue is full, close the socket. The phone reconnects and asks for changes. This pattern is built step by step in the Streaming, WebSockets, Files and Background Work topic.

### Big groups

For 500 members, sending the full message to each device is fine. For a channel with 100,000, it isn't. There you send only a small signal, "conversation 5 is now at 812", at most once a second, and only to people who have that channel **open**. Their apps then read the changes, which come from a cache.

This is called **fan-out on read**, and the small-group way is **fan-out on write**. The news feed case study uses the same two words.

## Deep dive 3: delivered and read

The simple model is a table with one row per message and member. In a group of 500, one message creates 500 rows, and each is updated twice. That is more work than the messages themselves.

A **watermark** is much cheaper. Reading is almost always from top to bottom, so "I have read up to 118" says it all. One number per member:

```python
def mark_read(session, conversation_id: int, user_id: int, seq: int) -> None:
    last = (
        select(Conversation.last_seq)
        .where(Conversation.id == conversation_id)
        .scalar_subquery()
    )
    upto = func.least(seq, last)  # never past the newest message
    session.execute(
        update(Member)
        .where(Member.conversation_id == conversation_id, Member.user_id == user_id)
        .values(
            read_seq=func.greatest(Member.read_seq, upto),
            delivered_seq=func.greatest(Member.delivered_seq, upto),
        )
    )


with Session.begin() as s:
    mark_read(s, 1, 8, 12)
    mark_read(s, 1, 8, 9)    # an old frame arrives late
    mark_read(s, 1, 9, 999)  # a broken client
with Session() as s:
    rows = select(Member.user_id, Member.read_seq).order_by(Member.user_id)
    print(s.execute(rows.where(Member.conversation_id == 1)).all())
# -> [(7, 20), (8, 12), (9, 20)]
```

`greatest` makes the update safe to repeat and safe in any order. From these numbers we get everything the screen needs:

- **Unread badge**: `last_seq - read_seq`. No counting of rows.
- **Two blue ticks**: the smallest `read_seq` of the other members is at least my message's `seq`.
- **"Read by"**: the members with `read_seq >= seq`.

The weak side: a watermark can't say "I read message 10 but not 9". In a chat that is fine. In an email product, where people open single items, you need a row per item.

Phones collect receipts and send the highest number once per second, not one frame per message. In large groups, send receipts only to the author of the message.

## Deep dive 4: catching up, push and presence

### After offline time

```mermaid
sequenceDiagram
  participant P as Phone
  participant G as Gateway
  participant M as Message service
  P->>G: connect
  P->>M: GET inbox
  M-->>P: chat 5 at rev 61, chat 9 at rev 12
  P->>P: compare, I have 57 and 12
  P->>M: changes of chat 5 after 57
  M-->>P: 58 to 61
  G-->>P: live message rev 62
```

The phone connects **first**, so nothing falls between the sync and the live stream. The inbox tells it which chats changed. It then loads only those, the visible chat first.

The live rule is short: if `rev` is the one I have plus one, apply it. If it is older, ignore it. If it is higher, there is a gap, so ask for changes.

If a phone was away for a month, don't make it read 30,000 changes. When the distance is too big, the app drops its copy of that chat, loads the newest page and fetches older pages on scroll.

### Push

A push goes out if no device is connected. But a phone can look connected while it is already in a tunnel. So the worker waits a few seconds and then checks `delivered_seq`. If the message isn't delivered, it sends a push, even if a socket is registered.

To avoid too many: a new push replaces the older one of the same conversation. If the user is active on a laptop, the phone waits longer. If the product promises privacy, the push holds no text, and the app loads the message itself.

Push is a hint, not the transport. It can be late, merged or dropped. When the app opens, it syncs as always. Priorities, quiet hours and limits are part of the notification service case study.

### Typing and online status

These live only in Redis with a short lifetime, for example 5 seconds for typing. They never touch Postgres. Send online status only to people who have the chat open, because "tell all contacts that I am online" is a fan-out larger than the messages.

## Failure modes

| What fails | What the user sees | Why nothing is lost |
| --- | --- | --- |
| Socket drops before the `ack` | Clock icon stays | Retry with the same `client_id` |
| Fan-out worker dies | Message comes later | Queue gives the job to another worker |
| Redis is empty | Live messages stop for a moment | Heartbeats fill it; phones sync |
| Gateway dies | Reconnect | Changes after my last `rev` |
| One lost live frame | Gap at the next message | `rev` is not the next one |

One case is missing: a lost frame with **no** next message. Then there is no gap to see. So each heartbeat answer includes the newest `rev` of the open chat, and the phone compares it.

Another gap is between "commit" and "put a job in the queue". If the process dies there, live delivery and push don't happen. For the socket that is acceptable. For push it isn't, because a sleeping phone doesn't sync. Write the job through a transactional outbox, as in the Messaging, Events and the Outbox topic.

## Scaling and operations

### The database

1. Start with one Postgres and **hash partitions** of `messages` by `conversation_id`. Indexes stay smaller, and vacuum works on one part at a time.
2. Move old messages to cheaper storage, in small batches. Hash partitions don't help here, because each one holds old and new messages. Almost nobody scrolls back two years.
3. Then **shard**: conversations are divided over several servers. A small table says which conversation lives where.

After sharding, "show my conversations" would ask every server. So keep a second table, `inbox`, divided by `user_id`: one row per user and conversation, updated by the fan-out workers. It may be a second late, and that is fine for a list.

### The gateways

The number of sockets decides the number of processes. Deploy them rarely and slowly. When a gateway stops, 20,000 phones reconnect, so the apps wait a random time, and the login check needs a cache.

### Security

- Check membership for **every** frame, not only at connect. People are removed from groups while they are online.
- Decide if a new member may read old messages. If not, store a `joined_seq` in `Member` and filter by it.
- Tokens expire while a socket is open. Close the socket when the token ends, or accept a new token in a frame.
- Limit message size and messages per second per user. Let users block others, and check it before saving.
- Don't log message text. Decide with the lawyers how long deleted text stays in backups.

### What to measure

- **Send to ack** at p95, and **send to delivered** for online users.
- Age of the oldest fan-out job. This is the best early warning.
- Reconnects per second, open sockets per process, full send queues.
- Share of syncs that found a gap. If it grows, the live path is losing messages.

## Pitfalls and interview traps

> [!TRAP]
> **Sending to the socket before the commit.** The other person reads a message, then the transaction fails, and the message never existed. Commit, then `ack`, then tell the others.

> [!TRAP]
> **Making Redis pub/sub the only path.** It stores nothing. A subscriber that is away for a second misses the message. It is fine for speed, but only if Postgres and a number per conversation stand behind it.

> [!TRAP]
> **"Exactly once delivery."** No network gives you that. Say: we send at least once, and we remove duplicates with `client_id` on the server and `rev` on the phone. The user sees each message once.

> [!TRAP]
> **Locking the conversation while doing slow work.** The lock is cheap only if the transaction is short. No push call, no virus scan, no link preview inside it.

## Interview questions

### Q1. What is the main idea of your design?

I separate saving from telling. A message is first saved in Postgres with a place in its conversation. Only then does the sender get the confirmation. After that, we try to tell all devices quickly with WebSockets, and with a push if nobody is connected.

The fast path is allowed to fail, because each device knows the last number it has and can ask for the rest. This makes the hard part small. One transaction must be correct, and all the rest can be retried.

Then I name what I expect to be difficult: a million open connections, big groups, and about 22 TB of new text a year. I ask the interviewer which one to go into first.

### Q2. Why do you need both a client id and a sequence number?

They answer different questions. The `client_id` says "is this the same message?". The phone makes it before the first try, so after a timeout it can send again, and the server sees that it already has it. The phone can also match the confirmation to the bubble on the screen.

The `seq` says "where is its place?". Only the server can know that, because several people write at the same time. It also shows gaps.

One of them alone isn't enough. With only a sequence number, a retry creates a second message. With only the phone's id, even a time-ordered one like UUIDv7, the order depends on phone clocks, and nobody can see that something is missing.

### Q3. How do you guarantee that everyone sees the same order?

One writer per conversation at a time. The transaction locks the conversation row, takes the next number and inserts the message. All devices sort by this number, so they agree, even if frames arrive in another order.

I don't sort by time. Clocks differ, and two messages can have the same timestamp.

The cost is that writes in one conversation are serial. If a commit takes 3 milliseconds, that is a few hundred messages a second in **one** chat, which is far more than people can read. Different chats don't block each other. For a giant live channel I would think again, for example with batches: one transaction that saves 50 waiting messages.

### Q4. What does this print?

```python
import os

from sqlalchemy import Column, Integer, MetaData, Table, Text
from sqlalchemy import create_engine, insert, select

engine = create_engine(os.environ["DATABASE_URL_SYNC"])
feed = Table("feed", MetaData(), Column("id", Integer, primary_key=True),
             Column("body", Text))
feed.metadata.create_all(engine)


def read_after(cursor: int) -> list[int]:
    with engine.connect() as c:
        rows = c.scalars(select(feed.c.id).where(feed.c.id > cursor))
        return list(rows)


with engine.connect() as slow, engine.connect() as fast:
    slow.execute(insert(feed).values(body="first"))   # takes id 1
    fast.execute(insert(feed).values(body="second"))  # takes id 2
    fast.commit()
    seen = read_after(0)
    print(seen)                    # -> [2]
    slow.commit()
    print(read_after(max(seen)))   # -> []
feed.metadata.drop_all(engine)
```

It prints `[2]` and `[]`. Message 1 is saved, but this reader never sees it.

A database sequence gives numbers when a row is **inserted**, but others see the row at **commit**. The slow transaction took number 1 and committed last. The reader had already moved its cursor to 2.

This bug is rare and looks like "sometimes a message is missing until I reinstall the app". My design avoids it, because the lock on the conversation is held until the commit. So number 1 is always visible before anyone can take number 2.

### Q5. The server saves the message, then crashes before the ack. What happens?

The phone doesn't know if it worked, so it keeps the clock icon and sends the same frame again with the same `client_id`, now to another gateway.

The message service locks the conversation, finds a message with this id, and returns it with its original number. The user sees one bubble that changes to "sent".

If the crash happened **before** the commit, the retry is simply the first success. The phone doesn't have to know the difference.

The unique constraint on conversation, sender and `client_id` is behind it. Even if someone removes the check from the code, a duplicate can't be saved. And the retry repeats the notification of the others, which repairs a fan-out that was lost in the crash.

### Q6. What is wrong with this code?

```python
async def send(session, redis, chat_id: int, user_id: int, body: str):
    last = await session.scalar(
        select(func.max(Message.seq)).where(Message.conversation_id == chat_id)
    )
    message = Message(conversation_id=chat_id, seq=(last or 0) + 1,
                      sender_id=user_id, body=body)
    session.add(message)
    await redis.publish(f"chat:{chat_id}", body)
    await session.commit()
```

Four things.

- **A race**: two senders read the same maximum and both take the next number. The primary key stops the second one, so a normal message fails with an error.
- **Publish before commit**: readers can see a message that is then rolled back. And a phone that asks for changes at once doesn't find it yet.
- **No client id**, so a retry creates a duplicate.
- **No membership check**, so any logged-in user can write into any chat.

I would lock the conversation row and keep the counter there, check the member, look for the `client_id`, and publish after the commit. The published frame should also contain the number, or the phone can't find gaps.

### Q7. Ben is connected to another server. How does the message reach him?

Each gateway writes to Redis which devices it holds, with an end time that a heartbeat renews. The fan-out worker reads the entries of all members, groups them by gateway, and makes one call per gateway.

If an entry is old because the gateway crashed, the call fails or the device isn't there. That is not a problem. Ben's phone reconnects and asks for changes.

For two or three processes I would start simpler, with one Redis channel that all gateways read. The registry is worth it when the numbers grow, and it also tells us who is offline and needs a push.

### Q8. Product wants channels with 100,000 members. Does your design still work?

Saving still works, because it is one row for any number of members. The fan-out doesn't. One message would create 100,000 lookups and a wave of frames, and ten messages a second would be a million frames.

So I treat these channels differently. We don't deliver to all members. Only people who have the channel open are subscribed, and they get a small signal with the newest number, at most once per second. Then they read the changes, and that answer is the same for everyone, so it is cached.

Read receipts and typing are switched off. Push goes only to mentions. The watermark per member stays, because it is cheap and only written when somebody reads.

I would put a clear limit, for example 1,000 members, where a conversation changes to this mode.

### Q9. A gateway with 20,000 connections dies. What happens in the next minute?

20,000 phones notice it, some at once and some only at their next heartbeat. If all reconnect in the same second, the other gateways and the token check get a wave, and that can take down the next process.

So the clients wait a random time that grows with each failure. The gateways limit new connections per second and refuse the rest early. A refusal is cheap, and a slow login is not. The token check uses a signature, so it needs no database.

After connecting, each phone asks for its inbox and the changes. That query must be fast, because it now runs 20,000 times. I would test exactly this before launch: kill a gateway under load and watch reconnects and p95 of the inbox query.

### Q10. The company wants end-to-end encryption. What changes on the server?

The server can't read the text any more, so everything that needs text moves or disappears. Server search, link previews, content moderation and message text in a push must move to the device or be given up.

The message row holds encrypted bytes. The server also gets a new job: a directory of public keys per device. With several devices, the sender encrypts for each of them, so a message can have several encrypted copies or keys.

Order, receipts, sync and fan-out stay the same, because they never needed the text. That is a good test of the design.

I would never design the cryptography myself. I would use a known protocol with an existing library, such as the Signal protocol, or MLS for groups. The hard product question comes early: what happens to the history when a user loses the phone?

### Q11. Postgres or Cassandra for the messages?

I start with Postgres. The team knows it, transactions make the counter simple, and with partitions it handles a large amount. 10,000 inserts a second is much, but possible when it is spread over several servers.

Cassandra or ScyllaDB fit the access pattern well: write once, read by conversation, sorted. They add servers easily and are built for many terabytes. But I lose the transaction over the counter and the message, so ordering needs another solution. And the team must learn to run it.

My reason to move would be a number, for example when a new shard is needed every few months and moving data takes the team's time. I keep the access to messages behind one repository class with five methods, and all of them take a `conversation_id`. That is what makes a later move possible.

### Q12. Users report that messages arrive 30 seconds late in the evening. How do you investigate?

First I find the part that is slow. The time from send to ack, and from ack to delivered, are measured separately. If the ack is fast, the database is fine, and the delay is in the fan-out.

Then I look at the age of the oldest job in the queue. If it grows every evening, workers are too slow or too few. I look at what one job costs: maybe someone added a large group, and each job makes one Redis call per member instead of one pipeline.

The fast repair is more workers, if Redis and the gateways can take it. A better one is a separate queue for big groups, so that they can't delay private chats.

After the incident I would add an alert on job age at 5 seconds, because users should not be our monitoring. And I would check why the phones didn't notice: the heartbeat should have shown them a newer number.

## Problem solving

### Problem 1: Find the gap

Write the logic that a client uses for live frames of one conversation. It has a last `rev`. For each frame it must apply it, ignore it or ask the server for changes. Frames can come twice, late or not at all. While a sync is running, new frames must not start another one.

#### Solution

Three cases and one flag. The class does no input or output, so it is easy to test, and it looks the same in Swift or Dart:

```python
class Timeline:
    def __init__(self, rev: int) -> None:
        self.rev = rev
        self.syncing = False
        self.texts: list[str] = []

    def on_frame(self, rev: int, text: str) -> str:
        if rev <= self.rev:
            return "ignore"
        if self.syncing:
            return "wait"
        if rev > self.rev + 1:
            self.syncing = True
            return f"sync after {self.rev}"
        self.rev = rev
        self.texts.append(text)
        return "apply"

    def on_sync(self, changes: list[tuple[int, str]], last_rev: int) -> None:
        self.texts += [text for rev, text in changes if rev > self.rev]
        self.rev = max(self.rev, last_rev)
        self.syncing = False


t = Timeline(rev=10)
print(t.on_frame(11, "a"))  # -> apply
print(t.on_frame(11, "a"))  # -> ignore
print(t.on_frame(14, "d"))  # -> sync after 11
print(t.on_frame(15, "e"))  # -> wait
t.on_sync([(12, "b"), (14, "d")], last_rev=14)
print(t.rev, t.texts)       # -> 14 ['a', 'b', 'd']
print(t.on_frame(16, "f"))  # -> sync after 14
```

Two details are easy to miss:

- The answer contains 12 and 14, but not 13. That is correct. Revision 13 was a change of a message that changed again in 14. So the client takes `last_rev` from the server and doesn't count the rows. The server must send the `rev` of the last row **in this answer**. A number read separately from the conversation can already be higher, and the client would skip a change.
- Frame 15 came during the sync and is not saved. The next frame shows the gap, and a second sync repairs it. A better version keeps waiting frames in a dictionary and applies them after the sync. The simple one is already correct, only a bit slower.

## Recap

- **Save first, then tell.** The ack means "committed", nothing less.
- `client_id` from the phone makes retries harmless. `seq` from the server gives order.
- A second number, `rev`, covers new, edited and deleted messages in one sync query.
- Take the number under a lock on the conversation, so that numbers become visible in order.
- A registry in Redis says which gateway holds which device. Entries expire by themselves.
- Receipts are one watermark per member, and the unread badge is a subtraction.
- Connect first, then sync. A frame that isn't "my number plus one" means: ask for changes.
- Push is a hint. Check `delivered_seq` before you decide that a user is reachable.
- Every key starts with `conversation_id`, so the data can be divided later.
- Big channels need another way: a small signal and cached reads.
