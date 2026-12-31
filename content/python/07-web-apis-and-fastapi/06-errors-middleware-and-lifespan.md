---
title: Errors, Middleware and Lifespan
summary: "How an exception becomes a response, how to give every error one shape with a request id, how middleware wraps the app, and what belongs in start-up and shutdown."
level: advanced
tags: [fastapi, errors, middleware, cors, lifespan, logging]
checked: 2026-12-23
---

## Overview

This topic is about the code **around** your endpoints. Three tools do this work:

- **Exception handlers** turn a Python exception into an HTTP response.
- **Middleware** wraps every request. It can look at it on the way in and at the response on the way out.
- **Lifespan** is code that runs once when the process starts and once when it stops.

All three have the same purpose. Things that every endpoint needs should be written once: the error format, request ids, CORS, opening and closing the connection pool.

Interviewers ask about it because it shows production experience. The questions are often small stories: "The web team sees a CORS error, but only when the server crashes. Why?" To answer, you need to know what wraps what.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** server middleware is like an OkHttp or Dio **interceptor**, but on the receiving side. Lifespan is like `Application.onCreate`, with one difference: it runs once per **worker process**, and one server usually has several.

## How it works under the hood

### The layers

```mermaid
flowchart TD
  A["ServerErrorMiddleware: handler for Exception"] --> B["Your middleware, last added first"]
  B --> C["ExceptionMiddleware: all other handlers"]
  C --> D["Router"]
  D --> E["Dependencies"]
  E --> F["Endpoint"]
```

A request goes down through the layers, and the response comes back up. An exception also goes up, until a layer handles it.

This one picture explains most of the surprises:

- Your handlers for `HTTPException` and your own errors sit **inside** your middleware. So these responses still pass through CORS and logging.
- A handler for plain `Exception` sits **outside** everything. Its response gets no CORS headers and no request id header.
- An exception raised **in a middleware** is outside the normal handlers. An `HTTPException(401)` raised there becomes a `500`.

### How a handler is chosen

You register a handler for a class or for a status code. When an exception arrives, Starlette (the web library under FastAPI) looks for:

1. For an `HTTPException`: a handler for its status code.
2. A handler for the class of the exception, then for its parent class, and so on.

So one handler for your base class covers all its children. And the exception passes through your `yield` dependencies first, so they roll back before the response is built.

### Two kinds of error

| | Expected | Unexpected |
| --- | --- | --- |
| Example | Out of stock, not found | `KeyError`, database down |
| Whose problem | The caller can react | Ours |
| Response | `4xx` with a clear code | `5xx`, no details |
| Log | Info, no stack trace | Error with stack trace, alert |

Keep them apart. If both are logged as errors, nobody looks at the log any more.

### Middleware: two ways to write it

`@app.middleware("http")` and the class `BaseHTTPMiddleware` are comfortable: you get a `Request` and a `Response`. **Pure ASGI** middleware works directly with `scope`, `receive` and `send`, as shown in the WSGI and ASGI topic.

The comfortable way starts an extra task and sends each response through an internal channel. That has a price:

| Stack around a tiny endpoint | Time per request |
| --- | --- |
| No middleware | 52 µs |
| 5 pure ASGI | 53 µs |
| 1 `BaseHTTPMiddleware` | 183 µs |
| 5 `BaseHTTPMiddleware` | 649 µs |

I measured this without a network. A tenth of a millisecond rarely matters next to a database query. But a **context variable** set by the endpoint is also not visible in a `BaseHTTPMiddleware`, and it ignores WebSockets.

### Middleware or dependency?

| Question | Middleware | Dependency |
| --- | --- | --- |
| Runs for | Every request, also `404` | Routes that declare it |
| Knows the route and parameters | Not on the way in | Yes |
| Shown in OpenAPI | No | Yes |
| Good for | Request id, CORS, timing | Login, permissions, session |

### Lifespan

The server sends a start-up event before the first request and a shutdown event after the last one. FastAPI turns this into one function with a `yield` in the middle. If the code before `yield` fails, the server doesn't start, which is good: a wrong configuration is found before users are.

For things that endpoints use, new code can use dependencies with `scope="lifespan"` (see the Dependency Injection topic). The lifespan function is still right for work that no endpoint asks for: starting a listener, warming a cache, flushing logs at the end.

## Code examples

We build one small app step by step: every error gets the same shape and carries the request id.

### Step 1: domain errors without HTTP

The business code raises its own errors. It knows nothing about status codes:

```python
class DomainError(Exception):
    code = "domain_error"
    status = 400  # only the web layer reads this


class NotFound(DomainError):
    code, status = "not_found", 404


class OutOfStock(DomainError):
    code, status = "out_of_stock", 409


def reserve(sku: str, qty: int) -> None:
    stock = {"TEA": 3}
    if sku not in stock:
        raise NotFound(f"Product {sku} does not exist")
    if stock[sku] < qty:
        raise OutOfStock(f"Only {stock[sku]} left")
```

Purists keep `status` out of the class and use a dict in the web layer. Both are fine, as long as `reserve` doesn't import FastAPI.

### Step 2: a request id for every request

A **request id** connects one response with its log lines. This pure ASGI middleware creates it, or takes it from the proxy:

```python
import re
import uuid
from contextvars import ContextVar

request_id: ContextVar[str] = ContextVar("request_id", default="-")
SAFE_ID = re.compile(r"[A-Za-z0-9-]{8,64}")


class RequestIdMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        sent = dict(scope["headers"]).get(b"x-request-id", b"").decode("latin-1")
        rid = sent if SAFE_ID.fullmatch(sent) else uuid.uuid4().hex
        token = request_id.set(rid)

        async def send_with_id(message):
            if message["type"] == "http.response.start":
                message["headers"].append((b"x-request-id", rid.encode()))
            await send(message)

        try:
            await self.app(scope, receive, send_with_id)
        finally:
            request_id.reset(token)
```

The check with `SAFE_ID` matters. The header comes from outside, and without a check a client can write anything into your logs.

### Step 3: one shape for all errors

One function builds the body, in the Problem Details format from the HTTP topic:

```python
import logging

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

log = logging.getLogger("shop")
app = FastAPI()
app.add_middleware(RequestIdMiddleware)


def problem(status: int, code: str, detail: str, headers=None, **extra):
    body = {
        "title": code.replace("_", " ").capitalize(),
        "status": status,
        "code": code,
        "detail": detail,
        "request_id": request_id.get(),
        **extra,
    }
    return JSONResponse(body, status, headers, "application/problem+json")


@app.exception_handler(DomainError)
async def on_domain_error(request: Request, exc: DomainError):
    log.info("rejected: %s", exc.code)
    return problem(exc.status, exc.code, str(exc))
```

Next, the errors that the framework itself creates:

```python
@app.exception_handler(StarletteHTTPException)
async def on_http_error(request: Request, exc: StarletteHTTPException):
    return problem(exc.status_code, "http_error", str(exc.detail), exc.headers)


@app.exception_handler(RequestValidationError)
async def on_invalid(request: Request, exc: RequestValidationError):
    fields = [
        {"field": ".".join(map(str, e["loc"])), "code": e["type"], "message": e["msg"]}
        for e in exc.errors()
    ]  # "input" is left out on purpose, it may hold a password
    return problem(422, "validation_failed", "Check the fields", errors=fields)
```

Register the **Starlette** `HTTPException`, not the one from FastAPI. The router raises the Starlette class for an unknown path, and FastAPI's class is a child of it. Pass the headers on too: a `405` needs `Allow`, and a `401` needs `WWW-Authenticate`.

> [!NOTE]
> Don't mix up `RequestValidationError` with `ResponseValidationError`. The second means that **your** output didn't fit the response model. It is a server bug, so leave it as a `500`.

### Step 4: try all of them

```python
from fastapi.testclient import TestClient


@app.post("/orders/{sku}")
async def order(sku: str, qty: int):
    reserve(sku, qty)
    return {"ok": True}


client = TestClient(app, headers={"X-Request-Id": "demo-0001"})
for method, url in [
    ("POST", "/orders/TEA?qty=9"),
    ("POST", "/orders/TEA?qty=x"),
    ("POST", "/orders/MUG?qty=1"),
    ("GET", "/nothing-here"),
]:
    r = client.request(method, url)
    print(r.status_code, r.json()["code"], r.json()["request_id"])
print(client.post("/orders/TEA?qty=x").json()["errors"][0]["field"])
```

```text
409 out_of_stock demo-0001
422 validation_failed demo-0001
404 not_found demo-0001
404 http_error demo-0001
query.qty
```

The app needs one parser for all of these. It branches on `code`, shows its own translated text, and offers the request id in the "contact support" screen.

### Put the request id into every log line

A logging filter reads the context variable, so no function has to pass the id along:

```python
import sys


class AddRequestId(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        record.request_id = request_id.get()
        return True


handler = logging.StreamHandler(sys.stdout)
handler.addFilter(AddRequestId())
handler.setFormatter(logging.Formatter("%(levelname)s [%(request_id)s] %(message)s"))
log.addHandler(handler)
log.setLevel(logging.INFO)

client.post("/orders/TEA?qty=9")
```

```text
INFO [demo-0001] rejected: out_of_stock
```

### CORS

**CORS** is a rule of the **browser**. JavaScript from `https://app.example.com` may read a response from your API only if the API allows this origin. For many requests the browser first sends an `OPTIONS` request, the **preflight**, to ask.

```python
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.testclient import TestClient

app = FastAPI()


@app.get("/me")
async def me():
    return {"name": "Sara"}


app.add_middleware(
    CORSMiddleware,
    allow_origins=["https://app.example.com"],
    allow_methods=["GET", "POST", "PATCH", "DELETE"],
    allow_headers=["Authorization"],
    allow_credentials=True,
)

client = TestClient(app)
for origin in ("https://app.example.com", "https://evil.example"):
    r = client.get("/me", headers={"Origin": origin})
    print(r.status_code, r.headers.get("access-control-allow-origin"))
```

```text
200 https://app.example.com
200 None
```

Look at the second line. The server still answered with `200`. CORS didn't stop this request: the browser only hides the answer from the script. Only when a preflight is refused does the browser not send the real request. So CORS protects **users in a browser**. It is not access control, and a mobile app or `curl` ignores it.

### Lifespan: open, serve, close

```python
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    print("start: open the client")
    async with httpx.AsyncClient(timeout=5) as http:
        app.state.http = http
        yield  # requests are served while we wait here
    print("stop: client closed")


app = FastAPI(lifespan=lifespan)


@app.get("/")
async def index(request: Request):
    return {"open": not request.app.state.http.is_closed}


with TestClient(app) as client:
    print(client.get("/").json())
```

```text
start: open the client
{'open': True}
stop: client closed
```

`async with` around the `yield` closes the client even if something fails. The older `@app.on_event("startup")` is deprecated.

> [!TIP]
> `TestClient` raises unhandled errors in your test. To see the `500` response instead, create it with `raise_server_exceptions=False`.

## Pitfalls and interview traps

> [!TRAP]
> **`raise HTTPException(401)` inside a middleware.** It is outside the layer that knows this exception, so the client gets a `500`. In a middleware, **return** a response instead. Or do the check in a dependency.

> [!TRAP]
> **Middleware order.** The **last** one you add is the outermost. If your authentication middleware is outside the CORS middleware, it rejects the preflight request, which has no token. The web app then can't call anything. Add CORS last.

> [!TRAP]
> **`allow_origins=["*"]` with `allow_credentials=True`.** Browsers forbid this pair, so Starlette sends back the origin of the caller instead of `*`. In effect, every website may read answers that your API gives with your user's cookies. List the origins.

> [!TRAP]
> **`detail=str(exc)` for unknown errors.** A database error can contain table names, values and the host. Log it, and send only a general text and the request id.

> [!TRAP]
> **Reading the body in a middleware.** Logging every body puts passwords into the log, and a 200 MB upload is held in memory. It also costs time on every request.

> [!WARNING]
> Lifespan runs once **per worker**. A migration or a scheduled job started there runs four times with four workers, at the same moment.

## Interview questions

### Q1. How do you return an error from a FastAPI endpoint?

The simple way is `raise HTTPException(status_code=404, detail="Order not found")`. I raise it, I don't return it, so it also works from a dependency and stops everything after it. FastAPI turns it into JSON with a `detail` field.

In a larger app I use `HTTPException` only in the web layer. The service raises its own errors, such as `OutOfStock`, and one exception handler maps them to a status and a code.

The reason is reuse. The same service runs in a background worker and in tests, and an HTTP status makes no sense there.

The other benefit is consistency. With `HTTPException` in 80 places there will be 80 texts and no stable codes. With a class for each error, the mobile app gets a fixed list of codes.

### Q2. What does this print?

```python
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

app = FastAPI()


@app.middleware("http")
async def one(request: Request, call_next):
    print("one in")
    response = await call_next(request)
    print("one out")
    return response


@app.middleware("http")
async def two(request: Request, call_next):
    print("two in")
    response = await call_next(request)
    print("two out")
    return response


@app.get("/")
async def home():
    print("endpoint")


TestClient(app).get("/")
```

```text
two in
one in
endpoint
one out
two out
```

Each new middleware is put around the existing app, so the last one added is the first to see the request and the last to see the response.

It matters in practice. CORS should be outside authentication, so it is added after it. A request id should be created before anything logs, so it also belongs on the outside.

With `FastAPI(middleware=[...])` the order is the natural one: the first in the list is the outermost.

### Q3. When do you use middleware and when a dependency?

I ask: is this for **every** request, or for certain endpoints?

Middleware is for things that don't depend on the endpoint: request ids, timing, CORS, compression. It also sees requests that match no route.

A dependency is for things that belong to the endpoint: the current user, a permission, the session. It knows the path parameters, tests can override it, and an `HTTPException` works.

The common mistake is authentication in a middleware. Then I need a list of public paths like `/health` and `/docs`, compared as strings. If someone changes a path, a check disappears without any error. With a dependency on the router, an endpoint is protected because of where it is defined.

### Q4. What is wrong with this code?

```python
@app.post("/pay")
async def pay(body: PaymentIn):
    try:
        result = await payments.charge(body)
        return {"success": True, "data": result}
    except Exception as e:
        return {"success": False, "error": str(e)}
```

Every failure is a `200`. Monitoring sees no errors, the load balancer thinks all is well, and HTTP clients can't use their normal error path.

`str(e)` shows internal details to the client.

`except Exception` treats "card declined" and a `KeyError` in our code the same way. The first is a normal result, the second is a bug that nobody will see, because there is no log.

Also, the exception never reaches the session dependency. If that commits at the end, half-finished changes are saved.

I would delete the `try`. `payments.charge` raises `CardDeclined` for the expected case, and a handler maps it to a `402` or `409` with a code. Everything else goes up, is logged once with its stack trace, and becomes a `500`.

### Q5. BaseHTTPMiddleware or pure ASGI middleware?

`BaseHTTPMiddleware` is easier to write, because I get request and response objects. For a small internal API it is fine.

Pure ASGI is what I use for a shared library or a busy service. It works directly with the events, so it adds almost nothing. In my measurement `BaseHTTPMiddleware` added about 0.13 milliseconds each.

Speed is not the main reason. `BaseHTTPMiddleware` runs the app in a separate task. A context variable set further inside, such as the user id, is not visible to it afterwards. That breaks logging middleware in a confusing way. It also handles only HTTP, not WebSockets.

In pure ASGI I must remember a few things: let other scope types pass, change headers in the `http.response.start` message, and use `try/finally` for the clean-up.

### Q6. What is CORS, and does a mobile app need it?

By default a browser doesn't let a script from one origin read answers from another one. CORS is how a server says "this origin may". An origin is scheme, host and port together. For requests with JSON or an `Authorization` header, the browser first asks with an `OPTIONS` preflight.

A native mobile app doesn't need it, because there is no browser that enforces the rule. A web app needs it, and a WebView inside a mobile app too.

It is often misunderstood as protection for the API. It isn't: a simple request, such as a `GET`, is executed anyway, and any client that is not a browser ignores the rule. Authentication does the protecting.

I list the exact origins for each environment. If the web app and the API can live under one domain, for example with `/api`, I don't need CORS at all, and there are no preflight requests.

### Q7. Why do you want a request id, and how do you implement it?

When a user reports a problem, I want to find the log lines of that one request among millions. With several services I want to follow it through all of them.

A middleware takes the id from the `X-Request-Id` header if our proxy set it, or creates a new one. It checks the format, since a client could send anything. The id goes into a context variable, so every log line gets it without passing it around. It goes into the response header and into error bodies, so the app can show it to the user. Calls to other services send it too.

A context variable is right and a global is wrong, because many requests are active in one thread at the same time.

In a larger system I use OpenTelemetry. Then the trace id does this job.

### Q8. What belongs in the lifespan, and what doesn't?

Opening shared resources belongs there: the database engine, an HTTP client, Redis, a loaded model. And closing them at shutdown, so that connections end cleanly.

It is also a good place to fail early. I check the configuration there. If a secret is missing, the new version never starts, and the old one keeps running.

What doesn't belong there: database migrations, because every worker would run them at once. Scheduled jobs, for the same reason. And slow work, like loading a big cache, if it is not needed for the first request. A long start-up slows down every deployment and every scaling step.

I'm careful with checks of other systems. If the app can't start while a payment provider is down, I can't deploy a fix during their incident.

### Q9. Two users register with the same email at the same time. How does the error reach the client correctly?

The unique constraint in the database decides, not a query before the insert. Both requests could pass such a query.

The second insert raises SQLAlchemy's `IntegrityError`. I catch it in the service or repository, near the insert, and translate it:

```python
async def register(db: AsyncSession, email: str) -> User:
    user = User(email=email)
    db.add(user)
    try:
        await db.flush()
    except IntegrityError as exc:
        raise EmailTaken(email) from exc
    return user
```

The handler maps `EmailTaken` to a `409` with the code `email_taken`. The `from exc` keeps the original in the log.

I don't register one global handler for `IntegrityError`. It is also raised for a missing foreign key or a null value, and those are usually bugs that should be a `500`. If a table has several constraints, I check the constraint name.

### Q10. The web team says: "We get a CORS error, but only sometimes." What do you check?

First, whether it is really CORS. The browser shows a CORS error for every response without the header, even when the real problem is something else.

The usual cause is a `500`. An unhandled exception is answered outside the CORS middleware, so the header is missing. The team sees "CORS", and our log has a stack trace at the same time. Another cause is the proxy: a `502`, a `504` or a `413` from Nginx never reaches our app.

I look at the status in the network tab, or repeat the request with `curl` and an `Origin` header, and search our logs by time or request id.

Then I fix the real error. I also convert crashes to a response **inside** the CORS layer, so that next time the web team sees a `500` with a request id. Allowing all origins would change nothing here, except security.

> [!SENIOR]
> Say how you prevent the wrong diagnosis next time: a test that calls a crashing endpoint with an `Origin` header and checks the status **and** the CORS header.

### Q11. Your API has three error formats, and old mobile versions depend on them. How do you unify them?

I can't change them in place. An old app that reads `detail` as text may crash when it finds a list.

First I collect facts: which formats exist, and what each app version reads. The version header in our logs shows who still calls what.

Then I define the target: Problem Details with a stable `code`, a request id and field errors. New endpoints and new API versions use only this. For old endpoints I **add** the new fields beside the old ones, so both kinds of client work. All formats are built in one place, from the same exception.

For the future I add contract tests, the error model in the OpenAPI schema, and a list of codes with an owner. When the old versions are below the agreed limit, I remove the old fields.

> [!SENIOR]
> The code list is an API contract. Name two rules: a code never changes its meaning, and the app must have a default for codes it doesn't know, because the server will add new ones.

### Q12. A colleague wants a middleware that logs every request and response body, to help support. What do you say?

I understand the goal: support can't see what happened. But I would not do it like this.

Bodies contain passwords, tokens and personal data. In the logs they are copied, kept for long and visible to many people. This can be a legal problem. It also holds whole uploads in memory and makes the log bill grow.

I would offer something better. One structured line per request: method, route template, status, duration, user id, app version, request id and error code. This answers most support questions.

If support needs more, we log chosen fields for chosen endpoints, with an allow list. Full bodies only for one user, for a short time, masked.

## Problem solving

### Problem 1: The crash that looks like CORS

An endpoint raises an unexpected `RuntimeError`. The web app sees a CORS error instead of a `500`. Make sure that crashes also have the CORS header, a JSON body and a log entry with the stack trace.

#### Solution

The handler for `Exception` runs outside the CORS layer. So catch the exception **inside** it, with a small middleware that is added first:

```python
import logging

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

log = logging.getLogger("shop")


class CrashMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        started = False

        async def watch(message):
            nonlocal started
            started = started or message["type"] == "http.response.start"
            await send(message)

        try:
            await self.app(scope, receive, watch)
        except Exception:
            log.exception("unhandled error on %s", scope["path"])
            if started:
                raise  # too late for a new response, let the server cut the line
            body = {"code": "internal_error", "status": 500}
            await JSONResponse(body, 500)(scope, receive, send)
```

```python
app = FastAPI()
app.add_middleware(CrashMiddleware)  # first added, so the inner one
app.add_middleware(CORSMiddleware, allow_origins=["https://app.example.com"])


@app.get("/boom")
async def boom():
    raise RuntimeError("bug")


r = TestClient(app).get("/boom", headers={"Origin": "https://app.example.com"})
print(r.status_code, r.json()["code"])           # -> 500 internal_error
print(r.headers["access-control-allow-origin"])  # -> https://app.example.com
```

The `started` flag is the detail that interviewers look for. During a stream, the status line has already left. A second response would break the protocol, so the only correct action is to stop the connection.

This middleware handles the exception, so the server no longer sees it. That is why it must log the stack trace itself. Check also that your error tracker still receives it.

### Problem 2: Errors of a service you call

Your API calls a shipping service. When it is slow or broken, your users get a `500` with no explanation, and your team gets the alert. Give the right status for each case, without a `try` in every endpoint.

#### Solution

HTTPX errors for failed connections, time-outs and bad status codes have the parent `httpx.HTTPError`. Register one handler for it and a more specific one for time-outs:

```python
import httpx
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

app = FastAPI()


@app.exception_handler(httpx.HTTPError)
async def upstream_failed(request: Request, exc: httpx.HTTPError):
    return JSONResponse({"code": "upstream_failed"}, 502)


@app.exception_handler(httpx.TimeoutException)
async def upstream_slow(request: Request, exc: httpx.TimeoutException):
    return JSONResponse({"code": "upstream_timeout"}, 504)


def fake_service(request: httpx.Request) -> httpx.Response:
    if request.url.path == "/slow":
        raise httpx.ReadTimeout("too slow", request=request)
    return httpx.Response(500)


@app.get("/rates/{kind}")
async def rates(kind: str):
    transport = httpx.MockTransport(fake_service)
    async with httpx.AsyncClient(transport=transport) as http:
        reply = await http.get(f"https://ship.example.com/{kind}")
        reply.raise_for_status()
        return reply.json()


c = TestClient(app)
print(c.get("/rates/slow").json(), c.get("/rates/broken").json())
```

```text
{'code': 'upstream_timeout'} {'code': 'upstream_failed'}
```

`502` says "the service behind us failed" and `504` says "it was too slow". The app can offer "try again", and your dashboard shows whose problem it is. Be careful with calls that change something, such as a payment: a time-out means "unknown", not "failed", so retry only with an idempotency key.

With several external services, wrap each one in its own client class with its own error, such as `ShippingUnavailable`. Then the error says which one failed.

## Recap

- Layers from outside: handler for `Exception`, your middleware, the other handlers, router, dependencies, endpoint.
- Services raise domain errors. One handler maps them to a status and a stable `code`.
- Handle Starlette's `HTTPException` and `RequestValidationError` too, so all errors have one shape.
- Never send `str(exc)` of an unknown error. Log it and send the request id.
- The last middleware added is the outermost. Add CORS last.
- Don't raise `HTTPException` in a middleware. Return a response.
- Pure ASGI middleware is almost free and keeps context variables working.
- CORS is a browser rule, not protection for the API. Native apps ignore it.
- Lifespan opens and closes shared resources once per worker. No migrations and no scheduled jobs there.
