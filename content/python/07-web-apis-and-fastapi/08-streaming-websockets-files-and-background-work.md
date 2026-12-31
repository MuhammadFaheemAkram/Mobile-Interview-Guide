---
title: Streaming, WebSockets, Files and Background Work
summary: "What to do when one request and one JSON answer are not enough: SSE and JSON Lines with yield, WebSockets across several workers, direct uploads, and the limits of BackgroundTasks."
level: advanced
tags: [fastapi, websockets, sse, uploads, redis]
checked: 2026-12-23
---

## Overview

Most endpoints are simple: one request, some work, one JSON answer. This topic covers the cases where that shape doesn't fit:

- The answer comes in pieces, or is too big for memory: **streaming**.
- The server must speak first, at any time: **SSE** or **WebSockets**.
- The client sends a big file: **uploads**.
- The work should continue after the answer: **background work**.

FastAPI makes each one easy to start. Interviewers ask about the second step: what happens with four workers, a slow client, a phone that loses its network, or a deploy in the middle.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** a function with `yield` is close to an `AsyncStream`, a `Flow` or an `async*` function. The big difference is scale. Your app has one socket. The server has thousands, spread over processes that can't see each other's memory.

## How it works under the hood

### Choosing a transport

| Tool | Direction | Good for |
| --- | --- | --- |
| Polling | Client asks again | Rare changes, simple clients |
| JSON Lines | Server to client, then ends | Exports, big lists |
| SSE | Server to client, stays open | Progress, live prices, AI text |
| WebSocket | Both ways | Chat, live location, games |

Start from the top and go down only when you must. Each step down is harder to run.

None of them reaches a phone whose app is closed. The system stops the app's sockets in the background. For that you need push notifications through APNs or FCM.

### How streaming works

A normal response is built in memory and sent once. A streaming response sends the headers first and then the body in **chunks**, as your generator yields them. Memory use stays flat, and the client sees the first part early.

This has one big consequence. The status code goes out **before** the first item. If item 500 fails, the client already has `200 OK`. You can't change it to `500`. The connection just breaks, or you send an error as part of the stream.

### Server-Sent Events

SSE is plain text over one long HTTP response. An event is a few lines and then an empty line:

```text
event: progress
data: {"percent": 40}
id: 17
```

- `data` is the content.
- `event` is an optional name.
- `id` is the position in the stream. After a lost connection, the client sends it back in the `Last-Event-ID` header, and the server continues from there.

Browsers reconnect by themselves. In a mobile app, you write this or use a library.

FastAPI helps with two details. It sends a small comment (`: ping`) after 15 quiet seconds, so that proxies don't close the connection. And it sets `X-Accel-Buffering: no`, which tells Nginx to pass each event on at once.

### WebSockets

A WebSocket starts as an HTTP request with an `Upgrade` header. After the server accepts, the same TCP connection carries messages both ways until one side closes it.

The connection belongs to **one process**. This is the fact behind most WebSocket bugs. If Ana is connected to worker 1 and Ben to worker 2, a list of connections in worker 1 doesn't contain Ben.

The usual answer is a shared channel, such as Redis pub/sub. Each worker listens to it and passes messages to its own clients:

```mermaid
flowchart TD
  A["Ana"] --> W1["Worker 1"]
  W1 -->|publish| R["Redis channel"]
  R -->|deliver| W1
  R -->|deliver| W2["Worker 2"]
  W2 --> B["Ben"]
```

### Two ways to upload a file

**Through your API.** The client sends `multipart/form-data`. FastAPI reads the whole file before your function starts. The first 1 MB stays in memory, and a bigger file moves to a temporary file on disk. This is fine for a profile picture.

**Directly to object storage.** Your API only signs a permission, and the client sends the file to storage such as S3:

```mermaid
sequenceDiagram
  participant App
  participant API
  participant Store as Object storage
  App->>API: I want to upload a video
  API->>API: Check user and quota
  API-->>App: Presigned URL, valid 5 minutes
  App->>Store: Send the file
  App->>API: Upload finished
  API->>Store: Check size and type
```

A **presigned URL** contains a signature for one action on one object for a short time. The storage checks it. Your servers never touch the bytes, so a 2 GB video on slow mobile data takes nothing from your API.

### What BackgroundTasks really does

`BackgroundTasks` is a list of functions that Starlette calls after it has sent the response. That is all:

- They run in the **same process**, one after another.
- If one fails, the ones after it don't run.
- If the process stops, they are lost. There is no retry and no record.

It fits small work that you can afford to lose, like clearing a cache entry. Anything that must happen needs a job queue, covered in the Background Jobs and Workers topic.

## Code examples

### JSON Lines: a big export with flat memory

Use `yield` and declare what you yield. FastAPI then sends one JSON object per line:

```python
from collections.abc import AsyncIterable

from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import BaseModel

app = FastAPI()


class Row(BaseModel):
    id: int
    total: int


@app.get("/export")
async def export() -> AsyncIterable[Row]:
    for n in range(1, 4):  # in real life: rows from the database
        yield Row(id=n, total=n * 10)


r = TestClient(app).get("/export")
print(r.headers["content-type"])
print(r.text)
```

```text
application/jsonl
{"id":1,"total":10}
{"id":2,"total":20}
{"id":3,"total":30}
```

The client can handle each line as it arrives. With one big JSON array, most parsers must wait for the last `]`.

### SSE that can continue after a lost connection

```python
from collections.abc import AsyncIterable
from typing import Annotated

from fastapi import FastAPI, Header
from fastapi.sse import EventSourceResponse, ServerSentEvent
from fastapi.testclient import TestClient

app = FastAPI()
steps = ["received", "packed", "sent"]  # in real life: a table or a Redis stream


@app.get("/orders/7/events", response_class=EventSourceResponse)
async def order_events(
    last_event_id: Annotated[int, Header()] = 0,
) -> AsyncIterable[ServerSentEvent]:
    for number, step in enumerate(steps, start=1):
        if number > last_event_id:
            yield ServerSentEvent(data={"step": step}, id=str(number))


client = TestClient(app)
r = client.get("/orders/7/events", headers={"Last-Event-ID": "1"})
print(r.text.strip())
```

```text
data: {"step": "packed"}
id: 2

data: {"step": "sent"}
id: 3
```

The client had seen event 1, so it gets 2 and 3. This works only if the events are **stored** somewhere. If you only pass live events on, anything sent during the gap is lost.

### The database session trap

A dependency with `yield` is cleaned up after the response. For a stream, that is after the **last** item. A stream that is open for an hour holds its database connection for an hour. With the default pool of 15, the 16th client waits and then gets an error.

Ask for the clean-up before the stream starts:

```python
@app.get("/live", response_class=EventSourceResponse)
async def live(user: Annotated[User, Depends(load_user, scope="function")]):
    async for event in events_for(user.id):
        yield event
```

If the stream itself needs data, open a short session inside the loop for each read.

### A WebSocket room, first version

The login is left out to keep it short. Q9 shows how to add it.

```python
from collections import defaultdict

from fastapi import FastAPI, WebSocket
from fastapi.testclient import TestClient


class Rooms:
    def __init__(self):
        self.members: dict[str, set[WebSocket]] = defaultdict(set)

    async def send(self, room: str, text: str):
        for member in list(self.members[room]):  # a copy: the set can change
            await member.send_text(text)


def create_app() -> FastAPI:
    app = FastAPI()
    app.state.rooms = rooms = Rooms()

    @app.websocket("/rooms/{room}")
    async def chat(socket: WebSocket, room: str):
        await socket.accept()
        rooms.members[room].add(socket)
        try:
            async for text in socket.iter_text():
                await rooms.send(room, text)
        finally:  # also runs when the client disappears
            rooms.members[room].discard(socket)

    return app
```

`iter_text` ends when the client disconnects. `finally` removes the socket in every case. Without it, dead connections stay in the set.

It works with one process. Now act as if we had two workers, by creating the app twice:

```python
worker_1, worker_2 = create_app(), create_app()

with (
    TestClient(worker_1).websocket_connect("/rooms/tea") as ana,
    TestClient(worker_2).websocket_connect("/rooms/tea") as ben,
):
    ana.send_text("hello")
    print(ana.receive_text())
    print(len(worker_1.state.rooms.members["tea"]), "member in worker 1")
    print(len(worker_2.state.rooms.members["tea"]), "member in worker 2")
```

```text
hello
1 member in worker 1
1 member in worker 2
```

Ana got her own message back. Ben got nothing, and there was no error. In production this looks like "chat works sometimes".

### The same room with Redis between the workers

Each worker subscribes once, when it starts. A message from a client is **published**, and not sent directly:

```python
import asyncio
import os
from collections import defaultdict
from contextlib import asynccontextmanager

import redis.asyncio as redis
from fastapi import FastAPI, WebSocket
from fastapi.testclient import TestClient

async def listen(app: FastAPI, pubsub):
    async for message in pubsub.listen():
        if message["type"] == "pmessage":
            room = message["channel"].removeprefix("room:")
            for socket in list(app.state.members[room]):
                await socket.send_text(message["data"])


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.members = defaultdict(set)
    app.state.redis = redis.from_url(os.environ["REDIS_URL"], decode_responses=True)
    async with app.state.redis.pubsub() as pubsub:
        await pubsub.psubscribe("room:*")
        task = asyncio.create_task(listen(app, pubsub))
        yield
        task.cancel()
    await app.state.redis.aclose()
```

In the endpoint, the direct send becomes a `publish`. Everything else is the same:

```python
def create_app() -> FastAPI:
    app = FastAPI(lifespan=lifespan)

    @app.websocket("/rooms/{room}")
    async def chat(socket: WebSocket, room: str):
        await socket.accept()
        app.state.members[room].add(socket)
        try:
            async for text in socket.iter_text():
                await app.state.redis.publish(f"room:{room}", text)
        finally:
            app.state.members[room].discard(socket)

    return app


with TestClient(create_app()) as worker_1, TestClient(create_app()) as worker_2:
    with (
        worker_1.websocket_connect("/rooms/tea") as ana,
        worker_2.websocket_connect("/rooms/tea") as ben,
    ):
        ana.send_text("hello")
        print("ana:", ana.receive_text())  # -> ana: hello
        print("ben:", ben.receive_text())  # -> ben: hello
```

`listen` is still too simple for production. One slow phone delays the whole worker, and one failed `send_text` ends the task, so nobody on this worker gets messages any more. Give each client its own queue and sending task, as in Problem 2.

> [!WARNING]
> Redis pub/sub doesn't store anything. A worker that is restarting misses the message. For chat, save the message in Postgres first, and use pub/sub only to say "there is something new". After a reconnect the client asks for everything after its last message id.

### A small upload, checked

Never trust the file name or the `Content-Type`. Both come from the client. Check the size and the first bytes, and choose the name yourself:

```python
import shutil
import tempfile
import uuid
from pathlib import Path

from fastapi import FastAPI, HTTPException, UploadFile
from fastapi.testclient import TestClient

app = FastAPI(max_body_size=2_000_000)  # bigger requests get a 413
folder = Path(tempfile.mkdtemp())
PNG = b"\x89PNG\r\n\x1a\n"  # every PNG file starts with these bytes


@app.post("/avatars", status_code=201)
def upload_avatar(file: UploadFile):  # def: disk work belongs in a thread
    if file.file.read(len(PNG)) != PNG:
        raise HTTPException(415, "Only PNG images")
    file.file.seek(0)
    name = f"{uuid.uuid4()}.png"
    with open(folder / name, "wb") as target:
        shutil.copyfileobj(file.file, target)  # copies in small pieces
    return {"size": file.size}


client = TestClient(app)


def send(data: bytes) -> int:
    files = {"file": ("../../evil.png", data, "image/png")}
    return client.post("/avatars", files=files).status_code


print(send(PNG + b"pixels"), send(b"<script>"), send(PNG + b"x" * 3_000_000))
# -> 201 415 413
```

### Presigned upload for big files

This runs without a network call, because signing is only maths with your secret key:

```python
import uuid

import boto3
from botocore.config import Config

s3 = boto3.client(
    "s3",
    region_name="eu-west-1",
    aws_access_key_id="example",  # in production: the server's own role
    aws_secret_access_key="example",
    config=Config(signature_version="s3v4"),
)


def presign(user_id: int) -> dict:
    return s3.generate_presigned_post(
        Bucket="videos",
        Key=f"incoming/{user_id}/{uuid.uuid4()}.mp4",
        Fields={"Content-Type": "video/mp4"},
        Conditions=[
            {"Content-Type": "video/mp4"},
            ["content-length-range", 1, 500_000_000],
        ],
        ExpiresIn=300,
    )


form = presign(user_id=7)
print(sorted(form))                   # -> ['fields', 'url']
print(form["fields"]["key"][:11])     # -> incoming/7/
```

This is the form variant, a presigned `POST`. It can limit the size, which a simple presigned `PUT` link can't do.

The server chooses the key and the limits, and the storage enforces them. When the app says "finished", check that the object exists, then start processing. The form can be used again until it expires, so copy the file to a private key first and check the copy. Otherwise it can be replaced after your check. Files in `incoming/` that nobody confirms are deleted by a storage rule after a day.

## Pitfalls and interview traps

> [!TRAP]
> **A connection list in memory.** It passes every test, because tests use one process. With two workers, half of the users miss messages.

> [!TRAP]
> **Expecting an error status from a stream.** After the first chunk the status is already `200`. Check permissions and load what can fail **before** the first `yield`, and define an error event for the rest.

> [!TRAP]
> **`await file.read()` on a big upload.** It loads the whole file into memory. Ten users with 200 MB each need 2 GB. Read in pieces, or use a presigned URL.

> [!TRAP]
> **It streams on my laptop, but not in production.** A proxy collects the chunks and sends them together. FastAPI sets the Nginx header `X-Accel-Buffering: no` for SSE but **not** for JSON Lines. Set it in a dependency. Inside the generator is too late, because the headers have already gone.

## Interview questions

### Q1. When would you use polling, SSE or WebSockets?

I choose the simplest one that meets the need.

Polling is good when a change is rare or a delay of 30 seconds is fine. It works everywhere, needs no state on the server, and can use an ETag to answer `304`.

SSE is my choice when only the server has news: progress of a job, live scores, text from an AI model. It is normal HTTP, so authentication, logs and proxies work as usual.

WebSockets are for real two-way traffic with little delay, such as chat with typing signs or a driver's location. They cost more: long connections, own message format, own reconnect logic, and a shared channel between workers.

For a mobile app I add push notifications, because in the background none of these stays alive.

### Q2. How does a streaming response work in FastAPI?

The endpoint is a generator. Instead of returning one object, it yields items. FastAPI sends the headers first, then writes each item as soon as it is ready.

With a return type like `AsyncIterable[Row]` and nothing else, I get JSON Lines: one JSON object per line. With `response_class=EventSourceResponse` I get SSE. For raw bytes, such as a CSV file, I use `StreamingResponse`.

The gain is flat memory and a fast first byte. An export of a million rows never sits in memory, if the database query is streamed as well.

The price is that the status code is already sent. An error in the middle can't become a `500`. The response also has no `Content-Length`, so the client can't show an exact progress bar.

### Q3. What happens on the server when the client disconnects during a stream?

The server notices that the connection is closed, and FastAPI cancels my generator. At the current `await` it gets a `CancelledError`. The `finally` blocks run, and then the dependencies are cleaned up.

So I put clean-up code in `finally`, and I never swallow `CancelledError`. If my generator is calling an AI model, the cancellation should also close that call. Otherwise I pay for text that nobody reads.

There are two limits. Cancellation arrives only at an `await`, so a long calculation continues. And a phone that loses its signal doesn't say goodbye. The server finds out only when a write fails or a ping gets no answer, which may take a while.

### Q4. Your chat works locally, but in production some messages don't arrive. Why?

I would first ask how many processes run. Locally it is one. In production there are several workers or servers, and each has its own memory.

If the code keeps connections in a dict, a message reaches only the users on the same worker. With two workers about half of the pairs can talk, so it looks random.

The fix is a shared channel. Each worker subscribes to Redis pub/sub, publishes what it receives from clients, and delivers what it hears to its own connections.

One worker would hide the problem, but there will be two processes again during the next deploy.

I would also store the messages, because pub/sub delivers "at most once": if nobody is listening, the message is gone.

### Q5. What does this print?

```python
from fastapi import BackgroundTasks, FastAPI
from fastapi.testclient import TestClient

app = FastAPI()


def log(text: str):
    print(text)


def send_email():
    raise ConnectionError("mail server is down")


@app.post("/orders")
async def create_order(tasks: BackgroundTasks):
    tasks.add_task(log, "task 1")
    tasks.add_task(send_email)
    tasks.add_task(log, "task 3")
    print("endpoint done")
    return {"ok": True}


client = TestClient(app, raise_server_exceptions=False)
print(client.post("/orders").status_code)
```

```text
endpoint done
task 1
200
```

The endpoint finishes before any task starts. Tasks run in order, one at a time. `send_email` fails, so "task 3" never runs.

The client still gets `200`, because the response was already sent. The test client prints it last only because it waits for the tasks. A real client has its answer before "task 1".

So the failure is visible only in the server log.

### Q6. When is BackgroundTasks enough, and when do you need a queue?

I ask one question: what happens if this work is lost? If the answer is "nothing much", `BackgroundTasks` is fine. Examples are updating a "last seen" time or removing a temporary file.

I use a queue with a worker when the work must happen, takes more than a second or two, needs retries, or uses a lot of CPU. The job is stored outside the web process, so it survives a restart, and I can scale the workers separately.

Long background tasks also hurt the API. They use the same event loop and thread pool as the requests, and they delay shutdown during a deploy.

Without new infrastructure, a table in Postgres also works: I save the job in the same transaction as the order, and a small worker reads it.

### Q7. How do you handle file uploads?

By size. For small files, up to a few megabytes, the client sends multipart to my API. I set a body limit, check the first bytes to know the real type, create my own file name, and store the file in object storage. Not on the server's disk, because the next request may reach another server.

For big files I give the client a presigned URL. My API checks the user and the quota, and signs a permission for one key, one type, a maximum size and a few minutes. The app uploads directly to storage and then tells the API.

Then a worker checks the file and creates thumbnails. The record has a status: `waiting`, `processing`, `ready`, `failed`.

For very large files on mobile networks I use multipart upload in parts, so a lost connection repeats one part and not the whole video.

### Q8. Is it safe to give a client a presigned URL?

Yes, if I treat it like a short-lived key. Whoever has the URL can do that one action until it expires, with no further login.

So I keep it narrow. The server chooses the object key, never the client. The time is a few minutes. For uploads I limit the size and type. I don't write the URL to logs, because the query string holds the signature.

It can't easily be taken back before it expires. A user who loses access can still use an old link for some minutes, so for private files I keep the time very short.

After an upload I don't trust the client's "finished" message. I check that the object is there and inspect it before anyone else can download it. Uploaded files are served from a separate domain, so that an HTML file can't run as our site.

### Q9. How do you authenticate a WebSocket?

The connection starts as an HTTP request, so I check it there, before `accept()`. A mobile client can send the normal `Authorization` header, and since FastAPI 0.144 the same security dependency works. A browser can't set headers on a WebSocket.

For the browser there are two good ways. One is the session cookie, together with a check of the `Origin` header, because CORS doesn't protect WebSockets. The other is a **ticket**: the client calls a normal endpoint, gets a random value that works once and for 30 seconds, and adds it to the URL. I avoid putting the real token in the URL, because URLs end up in logs.

Two things are easy to forget. The user may join only rooms they have access to, so I check that for each join. And the connection can outlive the token. I close it when the token expires, and the client reconnects with a new one.

### Q10. What is wrong with this code?

```python
@app.get("/jobs/{job_id}/progress", response_class=EventSourceResponse)
async def progress(job_id: int, session: SessionDep):
    while True:
        job = await session.get(Job, job_id)
        yield {"percent": job.percent}
        await asyncio.sleep(1)
```

There are four problems.

It never ends. When the job is done, the loop should send a last event and stop.

It holds one database connection for each viewer, as long as the page is open. A few dozen viewers use up the pool, and then the whole API is slow.

It always shows the same number. The session keeps the loaded object in its identity map, so `get` returns it without asking the database again.

And there is no check that the job exists or belongs to this user. After the first `yield` it is too late for a `404`.

I would check access in a dependency with `scope="function"`, open a short session for each read, and stop at 100 percent. For many viewers, one process should read the state and publish it through Redis.

### Q11. One client on a bad network makes the chat slow for everybody in the room. Why, and how do you fix it?

The broadcast loop sends to one member after another and awaits each send. If a phone doesn't read its data, the buffers fill, and `send_text` waits. Everyone after it in the loop waits as well. This is called **head-of-line blocking**.

I separate receiving from sending. Each connection gets a small queue and its own task that writes to the socket. The broadcast only puts the message into the queues and never waits.

Then I must decide what a full queue means. For live positions I drop the old value, since only the newest matters. For chat I close the connection with a clear code. The client reconnects and loads what it missed from the database.

An unlimited queue is not a fix. It moves the problem into memory, until the process is killed.

### Q12. How do you deploy a new version when thousands of WebSockets are open?

Each deploy closes connections, so I make that a normal event and not an error.

On the client: reconnect with growing delays and a **random** part. If 20,000 phones reconnect in the same second, the login check and the database get the full load at once. After connecting, the client sends its last message id and gets the rest.

On the server: replace the instances one by one. An old instance stops taking new connections, then closes its sockets in small groups. I set a limit for graceful shutdown, because Uvicorn has none by default and one open stream would keep the old process alive.

If deploys are frequent, I split the service. A small gateway only holds connections and rarely changes. The business API behind it can deploy ten times a day.

> [!SENIOR]
> Give the number you would watch: reconnects per second during a deploy, next to login latency. It shows whether the random delay is wide enough, before an incident shows it.

### Q13. Design live order tracking for a delivery app with 50,000 active orders.

I start with the needs. The customer sees the courier move, a delay of a few seconds is fine, and only the newest position matters.

The courier app sends a position every 5 seconds: about 10,000 writes per second if each order has one courier. That goes to Redis and not to Postgres. I save a thinner history in batches.

The customer app only listens, so I use SSE. Each API process subscribes only to the orders its clients watch. 50,000 open streams are fine for async workers if each one is cheap, so no stream holds a database connection.

When the app opens, a normal `GET` returns the current state, and then the stream starts. If the stream fails, the app polls every 15 seconds. In the background, a push notification says "your courier is here".

> [!SENIOR]
> Say what you would build first: polling every 5 to 10 seconds with a cached answer. At 50,000 users that is 5,000 to 10,000 cheap reads per second from Redis. It may be good enough for the first year, and it needs no long connections.

## Problem solving

### Problem 1: Stream an answer that can fail halfway

A slow text model produces an answer word by word. Build an SSE endpoint that sends each word at once. The client must be able to tell three cases apart: finished, failed, and connection lost.

#### Solution

The status code can't tell, so the stream needs its own protocol. Every stream ends with exactly one `done` or `failed` event. If the client sees neither, the connection was lost and it may try again.

```python
import logging
from collections.abc import AsyncIterable

from fastapi import FastAPI
from fastapi.sse import EventSourceResponse, ServerSentEvent
from fastapi.testclient import TestClient

app = FastAPI()
log = logging.getLogger("answers")
log.addHandler(logging.NullHandler())


async def model(question: str) -> AsyncIterable[str]:  # stands in for a real model
    yield "Water"
    yield "boils"
    if question == "broken":
        raise TimeoutError("model did not answer")


@app.get("/answer", response_class=EventSourceResponse)
async def answer(q: str) -> AsyncIterable[ServerSentEvent]:
    try:
        async for word in model(q):
            yield ServerSentEvent(event="word", data=word)
    except Exception:  # CancelledError is not an Exception, so it passes
        log.exception("answer failed")
        yield ServerSentEvent(event="failed", data={"code": "model_failed"})
    else:
        yield ServerSentEvent(event="done", data={"words": 2})


client = TestClient(app)
for q in ("ok", "broken"):
    text = client.get("/answer", params={"q": q}).text
    print([line[7:] for line in text.splitlines() if line.startswith("event")])
```

```text
['word', 'word', 'done']
['word', 'word', 'failed']
```

The client gets a stable code and never the text of the exception. The details are in the log.

I didn't call the event `error`, because browsers already use that name for a lost connection.

### Problem 2: A broadcaster that no slow client can block

Write a class for one process. `publish` must never wait. Each subscriber gets messages in order. A subscriber who falls more than `limit` messages behind is removed.

#### Solution

One bounded queue per subscriber. `put_nowait` either works at once or raises `QueueFull`:

```python
import asyncio


class Broadcaster:
    def __init__(self, limit: int):
        self.limit = limit
        self.queues: dict[str, asyncio.Queue[str]] = {}

    def subscribe(self, name: str) -> asyncio.Queue[str]:
        self.queues[name] = asyncio.Queue(self.limit)
        return self.queues[name]

    def publish(self, message: str) -> None:
        for name, queue in list(self.queues.items()):
            try:
                queue.put_nowait(message)
            except asyncio.QueueFull:
                del self.queues[name]  # in real life: also close the socket


async def main():
    hub = Broadcaster(limit=2)
    fast, _slow = hub.subscribe("fast"), hub.subscribe("slow")
    for n in range(4):
        hub.publish(f"message {n}")
        print(await fast.get(), sorted(hub.queues))


asyncio.run(main())
```

```text
message 0 ['fast', 'slow']
message 1 ['fast', 'slow']
message 2 ['fast']
message 3 ['fast']
```

In the endpoint, one task reads the queue and writes to the socket, and another reads from the socket. When one ends, cancel the other. A `TaskGroup` does this well.

`publish` is a plain function on purpose. It has no `await`, so nothing can change the dict in the middle of the loop.

## Recap

- Use the simplest transport: polling, then SSE, then WebSockets. A closed app needs push.
- Streams send `200` first. Check everything before the first `yield`, and end with a `done` or `failed` event.
- `yield` with a return type gives JSON Lines. `EventSourceResponse` gives SSE with pings.
- Resume after a gap needs stored events and the last id.
- A WebSocket lives in one process. Put Redis between workers, and store what must not be lost.
- Don't hold a database connection for the life of a stream.
- One bounded queue per client, so a slow phone can't block the others.
- Small files through the API with a limit and a content check. Big files with a presigned URL.
- `BackgroundTasks` has no retry and no memory. Important work goes to a queue.
