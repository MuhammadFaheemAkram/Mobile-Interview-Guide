---
title: Calling External Services Reliably
summary: "How to call payment, map and model APIs from Python without going down with them: one pooled client, the right timeouts, safe retries, circuit breakers, webhooks and streaming."
level: senior
tags: [httpx, resilience, timeouts, retries, circuit-breaker, webhooks]
checked: 2026-12-23
---

## Overview

Almost every backend calls services that somebody else runs: payments, maps, email, AI models. They will be slow, return errors and sometimes disappear. Your job is to make sure that their bad day doesn't become your bad day.

The most dangerous case is not "down". A dead service fails at once, and you handle the error. A **slow** service keeps your connections and memory busy while you wait. A few minutes later your whole API is slow, even endpoints that never use that service.

"I add a retry" is a junior answer. Which errors, how many times, with what total time limit, and is it safe to repeat this call? That is the part interviewers look for.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** `URLSession`, OkHttp and Dio taught you to share one client, set timeouts and handle errors. All of that still holds. The new part is scale: here one process makes calls for hundreds of users at once, so they share one connection pool, and one slow supplier can use all of it.

## How calls fail, and what protects you

### Every call has three results

A local function succeeds or fails. A network call has a third result: **you don't know**.

If you send "charge 20 euros" and the answer doesn't come in time, there are two possibilities. The request never arrived, or the money was taken and only the answer was lost. From your side they look the same. Everything about idempotency below exists because of this third result.

### One client, many connections

Opening an HTTPS connection costs several trips over the network: DNS, TCP and TLS. This can take 100 ms or more before your request is even sent.

`httpx.AsyncClient` keeps a **pool** of open connections and uses them again. So create one client per external service when the app starts, and close it at shutdown. The top-level `httpx.get()` makes a new client for each call and throws the connection away.

The pool has limits. By default HTTPX allows 100 connections in total, keeps 20 of them when idle, and closes an idle one after 5 seconds.

HTTPX2 is a maintained fork with the same API. Everything here works with `import httpx2` too.

### The four timeouts, and the one that is missing

HTTPX waits 5 seconds by default for each of these:

| Timeout | Waits for | If it is hit |
| --- | --- | --- |
| `connect` | The connection to open | Network or server down |
| `write` | A piece of the request to be sent | Rare |
| `read` | The **next piece** of the answer | Server slow |
| `pool` | A free connection in your pool | **You** are overloaded |

Look at `read` again. It limits the silence between two pieces, not the whole answer. A server that sends one byte every 4 seconds never hits a 5-second read timeout.

So there is no total timeout in HTTPX. Add one yourself: `async with asyncio.timeout(3):` around the call, with all its retries inside. This total is called the **deadline**.

### What to retry

Two questions decide it. Can the error go away by itself? And is it safe to send the request again?

| Result | Retry? |
| --- | --- |
| Could not connect | Yes, nothing was sent |
| Read timeout, connection lost | Only if the call is idempotent |
| `429` | Yes, after `Retry-After` if it is there |
| `502`, `503`, `504` | Only if idempotent, also after `Retry-After` |
| `500` | Maybe once, if idempotent |
| `400`, `401`, `403`, `404`, `422` | No, it will fail again |

`GET`, `PUT` and `DELETE` are idempotent by definition. A `POST` becomes safe if the provider supports an **idempotency key**: a unique id that you send with the request. If the provider has seen it, it returns the first result and doesn't do the work twice.

Between attempts you wait a random time that grows, called **backoff with jitter**. The Concurrency Patterns and Puzzles topic shows how it works.

### Circuit breaker: stop calling

If a service has failed 20 times in a row, call 21 will probably fail too. But the user waits for the full timeout first, and the service gets more load while it tries to recover.

A **circuit breaker** counts failures. After too many it "opens" and refuses calls at once, without the network. After a pause it lets one trial call through:

```mermaid
stateDiagram-v2
  [*] --> Closed
  Closed --> Open: too many failures
  Open --> HalfOpen: pause is over
  HalfOpen --> Closed: trial call works
  HalfOpen --> Open: trial call fails
```

Closed is the normal state, as in electricity: a closed circuit lets the current flow.

### Bulkhead: limit the damage

A ship has walls inside, so that one hole doesn't fill the whole ship. In a service, a **bulkhead** is a limit for each dependency. Give the maps API at most 20 calls at the same time. If it becomes slow, 20 requests wait and the rest get a quick error. Other endpoints keep working.

In HTTPX this is one client per service with its own `Limits` and a short `pool` timeout. A plain `Semaphore` limits too, but the others wait in line unless you add a timeout. To choose the number, multiply calls per second by seconds per call (**Little's law**). With 50 calls a second at 200 ms, 10 are active at once. Double it for peaks.

### Webhooks: when they call you

For slow work, a provider answers "accepted" and later sends a `POST` to your URL: a **webhook**. Now you are the server, and anyone on the internet can call that URL. Four rules:

1. **Check the signature** over the raw bytes, with a shared secret.
2. **Check the time**, so that nobody can send an old, valid request again (a **replay attack**).
3. **Expect duplicates.** Store the event id with a unique key.
4. **Answer fast.** Save the event, return a `2xx`, and do the work in a background job.

## Code examples

### One client for the whole app

The client is created in the lifespan function, and a dependency hands it to the endpoints:

```python
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated

import httpx
from fastapi import Depends, FastAPI, Request
from fastapi.testclient import TestClient


def fake_maps_api(request: httpx.Request) -> httpx.Response:
    return httpx.Response(200, json={"km": 4.2})


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    async with httpx.AsyncClient(
        base_url="https://maps.example.com",
        timeout=httpx.Timeout(3.0, connect=1.0, pool=0.5),
        limits=httpx.Limits(max_connections=20),
        transport=httpx.MockTransport(fake_maps_api),  # only in this sample
    ) as client:
        app.state.maps = client
        yield


def get_maps(request: Request) -> httpx.AsyncClient:
    return request.app.state.maps


app = FastAPI(lifespan=lifespan)


@app.get("/distance")
async def distance(maps: Annotated[httpx.AsyncClient, Depends(get_maps)]) -> dict:
    response = await maps.get("/route", params={"from": "A", "to": "B"})
    response.raise_for_status()
    return response.json()


with TestClient(app) as client:  # "with" runs the lifespan
    print(client.get("/distance").json())  # -> {'km': 4.2}
```

`MockTransport` replaces the network with a function. The rest of the client works as usual, so it is also the best tool for tests.

### Seeing connection reuse and the read timeout

Mocks have no real connections, so here we start a small ASGI app on a free local port:

```python
import asyncio
import time
from contextlib import asynccontextmanager

import httpx
import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import StreamingResponse

api = FastAPI()
connections: set[int] = set()


@api.get("/ping")
async def ping(request: Request) -> None:
    connections.add(request.client.port)  # a new port means a new connection


@api.get("/drip")
async def drip() -> StreamingResponse:
    async def body():
        for _ in range(5):
            await asyncio.sleep(0.1)
            yield b"."
    return StreamingResponse(body())


@asynccontextmanager
async def local_server():
    server = uvicorn.Server(uvicorn.Config(api, port=0, log_level="error"))
    task = asyncio.create_task(server.serve())
    while not server.started:
        await asyncio.sleep(0.01)
    yield f"http://127.0.0.1:{server.servers[0].sockets[0].getsockname()[1]}"
    server.should_exit = True
    await task
```

`/drip` sends five pieces with 0.1 seconds between them. Now compare the client styles and the timeouts:

```python
async def main() -> None:
    async with local_server() as url:
        for _ in range(5):
            async with httpx.AsyncClient() as client:  # wrong: one per call
                await client.get(url + "/ping")
        print("new client each time:", len(connections))
        connections.clear()

        async with httpx.AsyncClient(timeout=0.3) as client:
            for _ in range(5):
                await client.get(url + "/ping")
            print("shared client:", len(connections))

            start = time.perf_counter()
            response = await client.get(url + "/drip")
            print(response.text, f"{time.perf_counter() - start:.1f} s")

            try:
                async with asyncio.timeout(0.3):
                    await client.get(url + "/drip")
            except TimeoutError:
                print("stopped by the deadline")


asyncio.run(main())
```

```text
new client each time: 5
shared client: 1
..... 0.5 s
stopped by the deadline
```

The third line is the surprise. The answer took 0.5 seconds although the timeout was 0.3, because no single pause was longer than 0.3.

### Retries that respect the server

```python
import asyncio
import random

import httpx

RETRY_STATUS = {429, 502, 503, 504}
RETRY_ERRORS = (  # not PoolTimeout: that one means we are overloaded
    httpx.ConnectError, httpx.ConnectTimeout,
    httpx.ReadError, httpx.ReadTimeout, httpx.RemoteProtocolError,
)


async def send(client: httpx.AsyncClient, method: str, url: str, *,
               attempts: int = 3, sleep=asyncio.sleep, **kwargs) -> httpx.Response:
    """Only for calls that are safe to repeat."""
    for attempt in range(1, attempts + 1):
        wait = random.uniform(0, 0.2 * 2 ** (attempt - 1))
        try:
            response = await client.request(method, url, **kwargs)
        except RETRY_ERRORS:
            if attempt == attempts:
                raise
        else:
            if response.status_code not in RETRY_STATUS or attempt == attempts:
                return response
            after = response.headers.get("retry-after", "")
            if after.isdigit():  # it can also be a date
                wait = int(after)
        await sleep(wait)
    raise ValueError("attempts must be at least 1")
```

If the server asks for 60 seconds, a user can't wait for that. The deadline around the call ends it.

HTTPX has a small built-in option, `AsyncHTTPTransport(retries=2)`. It repeats only a failed **connection**, which is always safe. It doesn't look at timeouts of the answer or at status codes.

### An adapter with an idempotency key

Keep each provider behind one class. It speaks the provider's language on one side and yours on the other:

```python
class PaymentDeclined(Exception): ...


class PaymentUnknown(Exception):
    """We can't say if the customer was charged. Check again later."""


class PaymentGateway:
    def __init__(self, client: httpx.AsyncClient) -> None:
        self._client = client

    async def charge(self, payment_id: int, cents: int) -> str:
        try:
            async with asyncio.timeout(10):
                response = await send(
                    self._client, "POST", "/charges",
                    json={"amount": cents, "currency": "eur"},
                    headers={"Idempotency-Key": f"payment-{payment_id}"},
                )
        except (httpx.TransportError, TimeoutError) as error:
            raise PaymentUnknown(payment_id) from error
        if response.status_code == 402:
            raise PaymentDeclined(response.json()["code"])
        # 409: the provider still works on the first attempt
        if response.is_server_error or response.status_code in (409, 429):
            raise PaymentUnknown(payment_id)
        response.raise_for_status()  # another 4xx is a bug on our side
        return response.json()["id"]
```

The key comes from a payment row that you saved before, not from `uuid4()` inside the method. If a job repeats the call after a restart, it is still the same key.

Why not the order id? Many providers also store a **declined** result under the key. When the user tries another card, that is a new payment row with a new key. Providers also forget keys after some time, often a day.

Now the hard case: the provider takes the money, but the first answer gets lost.

```python
charges: dict[str, dict] = {}
calls = 0


def fake_provider(request: httpx.Request) -> httpx.Response:
    global calls
    calls += 1
    key = request.headers["idempotency-key"]
    charge = charges.setdefault(key, {"id": f"ch_{len(charges) + 1}"})
    if calls == 1:
        raise httpx.ReadTimeout("answer lost", request=request)
    return httpx.Response(201, json=charge)


async def main() -> None:
    async with httpx.AsyncClient(
        base_url="https://pay.example.com",
        transport=httpx.MockTransport(fake_provider),
    ) as client:
        print(await PaymentGateway(client).charge(payment_id=7, cents=1950))
    print("calls:", calls, "charges:", len(charges))


asyncio.run(main())
```

```text
ch_1
calls: 2 charges: 1
```

### Receiving a webhook

Providers use different header names. This sample follows the open Standard Webhooks format: an id, a timestamp, and a signature over `id.timestamp.body`.

```python
import base64
import hashlib
import hmac
import json
import time
from typing import Annotated

from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.testclient import TestClient

SECRET = b"from-your-settings"
app = FastAPI()
events: dict[str, dict] = {}  # in real life: a table with a unique event id


def sign(event_id: str, timestamp: int, body: bytes) -> bytes:
    content = f"{event_id}.{timestamp}.".encode() + body
    digest = hmac.new(SECRET, content, hashlib.sha256).digest()
    return b"v1," + base64.b64encode(digest)


@app.post("/webhooks/payments", status_code=202)
async def receive(
    request: Request,
    webhook_id: Annotated[str, Header()],
    webhook_timestamp: Annotated[int, Header()],
    webhook_signature: Annotated[str, Header()],
) -> dict:
    body = await request.body()  # the raw bytes, not the parsed JSON
    expected = sign(webhook_id, webhook_timestamp, body)
    given = webhook_signature.encode().split()  # two while a secret is changed
    if not any(hmac.compare_digest(expected, one) for one in given):
        raise HTTPException(401, "Bad signature")
    if abs(time.time() - webhook_timestamp) > 300:
        raise HTTPException(401, "Too old")
    if webhook_id in events:
        return {"status": "duplicate"}
    events[webhook_id] = json.loads(body)  # a worker does the rest
    return {"status": "stored"}
```

And the four cases:

```python
client = TestClient(app)
body = b'{"type": "charge.paid", "order_id": 7}'


def deliver(body: bytes, signed: bytes, age: int = 0) -> str:
    sent_at = int(time.time()) - age
    headers = {"webhook-id": "evt_1", "webhook-timestamp": str(sent_at),
               "webhook-signature": sign("evt_1", sent_at, signed).decode()}
    response = client.post("/webhooks/payments", content=body, headers=headers)
    return f"{response.status_code} {response.json()}"


print(deliver(body, signed=body))             # -> 202 {'status': 'stored'}
print(deliver(body, signed=body))             # -> 202 {'status': 'duplicate'}
print(deliver(b'{"order_id": 8}', signed=body))  # -> 401 {'detail': 'Bad signature'}
print(deliver(body, signed=body, age=3600))   # -> 401 {'detail': 'Too old'}
```

### Streaming from a slow model API

A language model can need 30 seconds for a full answer, but the first words come quickly. So you read the answer as a stream. Many providers use **server-sent events** (SSE): lines that begin with `data:`. We add a fake one to the local app:

```python
@api.post("/chat")
async def chat() -> StreamingResponse:
    async def body():
        for word in ("Tea", " is", " ready"):
            yield f"data: {word}\n\n"
            await asyncio.sleep(0.1)
        yield "data: [DONE]\n\n"
    return StreamingResponse(body(), media_type="text/event-stream")


async def ask(client: httpx.AsyncClient, url: str, question: str):
    timeout = httpx.Timeout(5.0, read=30.0)  # 30 s of silence is too much
    async with client.stream(
        "POST", url, json={"question": question}, timeout=timeout
    ) as response:
        response.raise_for_status()
        async for line in response.aiter_lines():
            if line.startswith("data: ") and line != "data: [DONE]":
                yield line.removeprefix("data: ")


async def stream_demo() -> None:
    async with local_server() as url, httpx.AsyncClient() as client:
        start = time.perf_counter()
        async for part in ask(client, url + "/chat", "Is it ready?"):
            print(repr(part), f"{time.perf_counter() - start:.1f} s")


asyncio.run(stream_demo())
```

```text
'Tea' 0.0 s
' is' 0.1 s
' ready' 0.2 s
```

`client.stream` doesn't load the body. Use it with `async with`, or the connection never goes back to the pool. Retry only **before** the first part, because after that the user has already seen half of an answer.

## Pitfalls and interview traps

> [!TRAP]
> **"We set a timeout of 5 seconds, so it takes 5 seconds at most."** Each phase has its own 5 seconds, `read` starts again with every piece, and three attempts multiply everything. Only a deadline around the whole call gives a real maximum.

> [!TRAP]
> **A new idempotency key for each attempt.** Then every retry is a new payment. Create the key once for each business action and store it before the first call.

> [!TRAP]
> **Two different timeout errors.** `asyncio.timeout` raises the built-in `TimeoutError`. HTTPX raises `httpx.TimeoutException`, which is not a subclass of it. Catch both.

> [!TRAP]
> **Calling out inside a database transaction.** While you wait 8 seconds for a provider, the transaction keeps a pool connection and its locks. Commit first, call, then open a new transaction for the result.

## Interview questions

### Q1. Why not simply call `httpx.get()` inside an endpoint?

First, `httpx.get()` is synchronous. In an `async def` endpoint it blocks the event loop, and with it all other requests of that worker.

Second, it creates a new client each time. So every call pays for DNS, TCP and TLS again.

I create one `AsyncClient` per external service in the lifespan function and close it at shutdown. Endpoints get it through a dependency, which also makes it easy to replace in tests. With one client per service, a slow supplier fills only its own pool.

### Q2. What does this print?

```python
import httpx

transport = httpx.MockTransport(lambda request: httpx.Response(503))
with httpx.Client(transport=transport) as client:
    try:
        response = client.get("https://api.example.com/prices")
    except httpx.HTTPError:
        print("failed")
    else:
        print("fine", response.status_code)  # -> fine 503
```

It prints `fine 503`. For HTTPX, an answer with an error status is still an answer, so nothing is raised.

Exceptions come only when there is no answer, such as `ConnectError` or `ReadTimeout`. If I want one for `4xx` and `5xx`, I call `raise_for_status()`. It raises `HTTPStatusError`, which is also a subclass of `httpx.HTTPError`, so the `except` above would then catch it.

### Q3. Which timeouts do you set, and how do you choose the values?

I set four in HTTPX: connect, read, write and pool. Connect is short, about one second, because a healthy server accepts quickly. Pool is short too, since waiting there means that I am overloaded, and it is better to fail fast.

For read I look at the provider's real latency. If the 99th percentile is 800 ms, I choose about 2 seconds. A value of 30 seconds "to be safe" is the opposite of safe, because each waiting request holds resources.

Then I add a deadline around all attempts, based on the caller. If the mobile app gives up after 10 seconds, my total must be lower.

HTTPX has a default of 5 seconds per phase. The older `requests` library has **no** timeout, so one stuck server can hold a thread for ever.

### Q4. What is wrong with this code?

```python
@app.post("/orders/{order_id}/pay")
async def pay(order_id: int, session: SessionDep):
    order = await session.get_one(Order, order_id, with_for_update=True)
    async with httpx.AsyncClient(timeout=60) as client:
        for _ in range(3):
            r = await client.post(PAY_URL, json={"amount": order.cents})
            if r.status_code == 200:
                order.status = "paid"
                await session.commit()
                return {"status": "paid"}
    raise HTTPException(502)
```

The worst problem: the retry has no idempotency key. If a gateway returns `504` after the charge was made, the loop charges the customer again.

Second, the row lock and the database connection are held during the calls, up to several minutes. A few slow payments empty the pool.

Third, it repeats every status, even `402 declined`, at once and with no pause.

I would save a payment row with status `pending` and a key, and commit. Then I call the provider outside the transaction, with a deadline, and store the result in a new one. If the result is unknown, it stays `pending`, and a webhook or a job finds out later.

### Q5. The payment call timed out. What do you tell the user, and what do you do?

I don't know if the money was taken, so I say neither "paid" nor "failed". "Failed" is dangerous, because the user pays again.

The order stays `pending`, and the app shows "we are confirming your payment". On the server I repeat the call with the **same** idempotency key. If the first one worked, I get its result back.

If it still isn't clear, a background job asks the provider for the status by our order id, and a webhook may arrive first. Both use the same function to move the order from `pending` to `paid` or `failed`, and that function is safe to run twice.

After a limit, for example 30 minutes, I cancel the charge if possible and alert a person. A daily **reconciliation** compares our payments with the provider's report and finds what everything else missed.

### Q6. What is a circuit breaker, and when would you not use one?

It stops calls to a service that is failing. After a number of failures it opens, and calls fail at once. After a pause it lets one trial through, and closes if that works. Users get a fast answer, and the other side gets time to recover.

It is only useful if I have something to do when it is open: show cached prices, hide the map, put the email in a queue. If the answer is just an error, I win speed and protection, but not a working feature.

I skip it for low traffic, since three failures in an hour say nothing. One detail: a `400` must not count as a failure, or one bad client opens the breaker for everybody.

### Q7. How do you receive webhooks safely?

I verify the signature with an HMAC over the raw body, using a constant-time comparison. The timestamp is part of the signed content, and I refuse anything older than about five minutes, so a copied request can't be used later.

Then I insert the event into a table with a unique event id and return `202`. A second delivery hits the unique key and also gets a `2xx`. If I returned an error, the provider would send it again and again. A worker does the real work later.

I also accept two secrets for a short time, so we can change the secret without losing events.

### Q8. Webhooks arrive in the wrong order, or not at all. How does your design handle this?

I treat a webhook as a hint that something changed, not as the truth.

For order, I don't let an old event overwrite a newer state. Either the state machine refuses to go from `refunded` back to `paid`, or, simpler, the worker takes only the object id from the event and asks the provider's API for the current state. Then the order no longer matters.

For missing events, I need a second way to learn the truth. A job looks for payments that have been `pending` for more than 15 minutes and asks the provider about them. It covers lost webhooks, our own downtime, and a wrong secret after a deploy.

### Q9. Where does the code for a third-party API live, and how do you test it?

In one adapter class per provider. The rest of the app sees my own types and errors, such as `PaymentDeclined`, never an `httpx.Response`. If the provider changes its API, or we change provider, one file changes.

I test on three levels. The adapter gets an HTTPX client with a `MockTransport`, so I can check the exact request and test every bad case: a timeout, a `429` with `Retry-After`, broken JSON. The business logic gets a simple fake gateway, a class with the same methods and a list of charges. And a few tests call the provider's sandbox, on a schedule and not on each pull request. They find out when the real API no longer matches my mocks.

### Q10. You add a feature that calls a language model and takes 5 to 40 seconds. How do you design it?

For a chat, I stream. The user sees the first words in a second, so 20 seconds in total feels fine. The endpoint is async and passes each part on as it arrives. The read timeout is the longest silence I accept between parts, and a separate deadline limits the whole answer.

For work without a person watching, such as a summary of a document, I use a job: return `202` with an id, and let the app poll or get a push.

These calls cost money per use, so I set limits per user and a maximum output length. If the user closes the app, the upstream call must stop too (a streaming response is cancelled on disconnect, a normal endpoint is not), or I pay for text nobody reads. Providers have strict rate limits, so I need a shared limiter. And response buffering in Nginx must be off for this route, or the stream arrives as one block.

> [!SENIOR]
> Mention the database. A stream can stay open for 40 seconds, so load what you need, close the session, and only then start streaming. Otherwise 20 chats can use up the connection pool.

### Q11. The SDK retries, your code retries and the API gateway retries. What is the problem?

They multiply. Three layers with three attempts each give 3 x 3 x 3 = 27 calls for one user action. The supplier gets this at the worst moment, when it is already overloaded.

I choose one layer to retry, usually the one closest to the failing call, because it knows which errors are safe. In the others I set retries to zero. Many SDKs have a default above zero, so I check it.

Then I add a **retry budget**: retries may be at most, for example, 10% of normal calls. A single failure is still repaired, but in a real outage the retries stop.

> [!SENIOR]
> Ask about deadlines too. If the gateway gives up after 10 seconds, but my code retries for 30, I do work for a client that has left. The remaining time should be passed down from layer to layer.

### Q12. Incident: at 12:00 the maps provider becomes slow, 200 ms to 25 seconds. At 12:03 your whole API returns errors, even login. Explain and fix it.

Login doesn't use maps, so they share something that ran out. I would check the database pool first. Probably the maps endpoint opens a session, calls the provider and holds the connection for 25 seconds. After a few dozen such requests the pool is empty, and login waits for a connection until it times out.

To stop it now, I switch the maps feature off with a flag, or set its timeout to one second. Login recovers in moments, because connections are released.

Then the real fixes: no session during external calls, a 2-second deadline, a limit of 20 calls at once, and a fallback, such as a straight-line distance marked as an estimate.

Afterwards I add a latency alert per dependency, and we make a fake supplier slow in staging to see what else breaks.

## Problem solving

### Problem 1: Write a circuit breaker

Write a class with `await breaker.call(func)`. After 3 failures in a row it refuses calls for 30 seconds. Then it lets **one** trial call through. It must be testable without waiting.

#### Solution

The clock is a parameter, so a test can move the time:

```python
import asyncio
import time
from collections.abc import Awaitable, Callable

import httpx


class CircuitOpen(Exception): ...


class CircuitBreaker:
    def __init__(self, max_failures=3, pause=30.0, clock=time.monotonic) -> None:
        self._max, self._pause, self._clock = max_failures, pause, clock
        self._failures = 0
        self._opened_at: float | None = None

    async def call[T](self, func: Callable[[], Awaitable[T]]) -> T:
        if self._opened_at is not None:
            if self._clock() - self._opened_at < self._pause:
                raise CircuitOpen
            self._opened_at = self._clock()  # half open
        try:
            result = await func()
        except (httpx.TransportError, TimeoutError):
            self._failures += 1
            if self._failures >= self._max:
                self._opened_at = self._clock()
            raise
        self._failures, self._opened_at = 0, None
        return result


async def main() -> None:
    now, healthy = 0.0, False
    breaker = CircuitBreaker(clock=lambda: now)

    async def maps() -> str:
        if not healthy:
            raise httpx.ConnectError("down")
        return "ok"

    for second in (0, 1, 2, 3, 40, 41):
        now, healthy = second, second >= 40
        try:
            print(second, await breaker.call(maps))
        except (httpx.ConnectError, CircuitOpen) as error:
            print(second, type(error).__name__)


asyncio.run(main())
```

```text
0 ConnectError
1 ConnectError
2 ConnectError
3 CircuitOpen
40 ok
41 ok
```

At second 3 nothing was sent. When the pause is over, the first caller sets `_opened_at` to now before it calls. So all the others are still refused while the trial runs.

Real breakers often use a failure **rate** over a time window, so that a few errors in heavy traffic don't open them. They also count `5xx` answers and slow calls.

### Problem 2: Webhooks that fail once a day

About 1 in 200 webhooks from a partner fails with "Bad signature". The secret is correct. All failing events have a customer name such as "Zoë" or "José". Here is the check:

```python
data = await request.json()
expected = hmac.new(SECRET, json.dumps(data).encode(), hashlib.sha256).hexdigest()
```

#### Solution

The code signs a **new** text, not the one that was sent. `json.dumps` writes non-ASCII letters as escapes, and the partner sent them as UTF-8:

```python
import json

sent = '{"name": "Zoë"}'.encode()
rebuilt = json.dumps(json.loads(sent)).encode()
print(rebuilt)          # -> b'{"name": "Zo\\u00eb"}'
print(sent == rebuilt)  # -> False
```

It worked for the other names only because the partner's spaces happened to be the same as Python's. The fix is to use `await request.body()` for the signature, and to parse the JSON after the check.

Test it with a real, recorded request body. One made by your own `json.dumps` would never show this bug.

## Recap

- A network call can succeed, fail or be **unknown**. Design for the third one.
- One pooled `AsyncClient` per external service, created in the lifespan and closed at shutdown.
- HTTPX timeouts are per phase, and `read` is per piece. Add a deadline with `asyncio.timeout`.
- Retry only errors that can heal, only when repeating is safe, with jitter, and in one layer.
- An idempotency key belongs to the business action. Create it once and store it.
- A circuit breaker stops useless calls. A bulkhead limits what one supplier can use.
- Never hold a database session or lock while you wait for another service.
- Webhooks: raw-body signature, timestamp, unique event id, fast `2xx`, work in a job, and a reconciliation job for the lost ones.
- Stream slow model answers, limit silence and total time, and cancel when the user leaves.
