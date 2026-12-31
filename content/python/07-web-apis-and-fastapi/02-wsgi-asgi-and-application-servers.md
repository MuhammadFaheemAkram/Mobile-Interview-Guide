---
title: WSGI, ASGI and Application Servers
summary: "How a Python web app is called by its server, what workers, threads and the event loop each do, and how to size, proxy and stop them safely."
level: advanced
tags: [asgi, wsgi, uvicorn, gunicorn, deployment, workers]
checked: 2026-12-23
---

## Overview

Your FastAPI app does not open a network port. It is only a Python object that can be called. Another program, the **application server**, listens on the port, reads HTTP bytes, turns them into Python data and calls your app.

The two sides need an agreement on how that call looks. Python has two such agreements:

- **WSGI** (Web Server Gateway Interface): the older one, for synchronous apps such as Flask and classic Django.
- **ASGI** (Asynchronous Server Gateway Interface): the newer one, for async apps such as FastAPI and Starlette. Django supports both.

Interviewers ask about it because most production problems of a Python API are here: how many workers to run, why memory grew four times, why users see `502` during a deploy, why the app thinks every client is `127.0.0.1`.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** on a phone the system starts one process for one user, and the main thread draws the UI. On a server the process starts before any user arrives and serves thousands of them at once. There is no main thread to protect, but there is an event loop, and blocking it hurts every user of that process.

## How it works under the hood

### The layers

```mermaid
flowchart TD
  A["Client"] --> B["Nginx or load balancer"]
  B --> C["Uvicorn parent process"]
  C --> D["Worker 1: event loop"]
  C --> E["Worker 2: event loop"]
  D --> F["Your app"]
  E --> G["Your app, second copy"]
```

- The **reverse proxy** (Nginx, or a cloud load balancer) handles TLS, slow clients, compression and static files.
- The **server** (Uvicorn, Gunicorn, Hypercorn, Granian) speaks HTTP and calls the app.
- Each **worker** is a separate operating system process with its own memory and its own copy of your app.

The parent process does not touch requests. It opens the socket, starts the workers and replaces one that dies. All workers wait on the same socket, and the operating system gives each new connection to one of them.

### WSGI: one call, one response

A WSGI app is a function with two arguments. `environ` is a dict with the request. `start_response` sets the status and headers. The return value is the body.

The function call lasts as long as the request. During that time the thread can do nothing else, so 10 threads means at most 10 requests at once. Long-lived connections such as WebSockets don't fit this model.

### ASGI: three arguments

An ASGI app is an async callable with three arguments:

| Argument | What it is |
| --- | --- |
| `scope` | A dict that describes the connection: type, method, path, headers, client |
| `receive` | Await it to get the next event from the client, such as a piece of the body |
| `send` | Await it to send an event to the client, such as headers or a piece of the body |

Because sending and receiving are separate events, one call can stream a response for an hour or talk both ways over a WebSocket. While it waits, the event loop runs other requests.

`scope["type"]` has three values:

- `http`: one request and its response.
- `websocket`: one open connection.
- `lifespan`: sent once per worker. The app gets a start-up event before traffic and a shutdown event at the end. This is where FastAPI runs your `lifespan` function.

### Processes, threads and the event loop

Each one adds a different kind of capacity:

| Unit | Adds | Costs |
| --- | --- | --- |
| Process (worker) | Another CPU core, and isolation | A full copy of the app in memory |
| Thread | One more blocking call at the same time | A little memory, shares the GIL |
| Task on the loop | One more waiting request | Very little, but must not block |

An ASGI worker is one process with one event loop on one thread. It also has a **thread pool** for synchronous code: FastAPI runs plain `def` endpoints there. The default limit is 40 threads for each process.

In the normal build of Python, the GIL lets one thread run Python code at a time. So one worker uses about one CPU core, whatever its number of threads.

### Uvicorn and Gunicorn

**Uvicorn** is an ASGI server. In the past people ran Gunicorn as a process manager with Uvicorn's worker class inside. Today `uvicorn --workers 4` restarts dead workers and replaces workers one by one on `SIGHUP`, so many teams use Uvicorn alone.

**Gunicorn** is the classic WSGI server for Django and Flask. It now also has its own `asgi` worker type. The class `uvicorn.workers.UvicornWorker` that you see in old tutorials is deprecated: it moved to the separate `uvicorn-worker` package.

```bash
# FastAPI, one server with 4 cores
uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 4

# Django or Flask with threads
gunicorn shop.wsgi --workers 4 --threads 8

# FastAPI with Gunicorn's own ASGI worker
gunicorn app.main:app --worker-class asgi --workers 4
```

Their supervision is different in one important way. Gunicorn's timeout (30 seconds by default) expects a sign of life from the worker's own loop, so it kills a worker whose event loop is blocked. Uvicorn's health check is answered by a separate thread, so a worker with a blocked loop can still look healthy.

### How many workers?

Start from what limits you:

- **Async app, mostly waiting on a database or other APIs:** about one worker per CPU core. More workers than cores do not add CPU.
- **WSGI app with sync workers:** a worker is blocked while it waits, so you need more. Gunicorn's documentation suggests 2 to 4 per core. Threads are cheaper than processes for waiting.
- **Kubernetes or a container platform:** usually one worker per container, and the platform adds containers.

Then check three limits:

1. **Memory.** If one worker needs 180 MB, four need about 720 MB.
2. **Database connections.** Every worker has its own pool. 4 workers with `pool_size=5` and `max_overflow=10` can open 60 connections. With 3 servers it is 180, and Postgres allows 100 by default.
3. **CPU count in containers.** `os.cpu_count()` often reports the cores of the host, not the limit of the container. Set the number by hand.

The final number comes from a load test.

### Behind a proxy

The proxy opens its own connection to your server. Without help the app sees the proxy's address and plain `http`. The proxy passes the facts in headers:

| Header | Tells the app |
| --- | --- |
| `X-Forwarded-For` | The client address, and any proxies on the way |
| `X-Forwarded-Proto` | The original scheme, `https` |
| `Host` | The name the client used |

Anyone can send these headers, so the server must believe them only from your own proxy. In Uvicorn that is `--forwarded-allow-ips`, which trusts only `127.0.0.1` and `::1` by default. If Nginx runs on another machine or container, add its address or network.

Test this for your own server. Gunicorn 27's `asgi` worker applies `X-Forwarded-Proto`, but leaves the proxy's address as the client address.

**Root path.** Suppose the public URL is `https://api.example.com/shop/orders` and Nginx removes `/shop` before it forwards. The app gets `/orders` and works, but its docs page looks for `/openapi.json` at the wrong place. `--root-path /shop` tells the app its public prefix.

```nginx
location /shop/ {
    # the slash at the end of proxy_pass removes /shop
    proxy_pass http://127.0.0.1:8000/;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

> [!WARNING]
> Use `--root-path` only when the proxy removes the prefix. Uvicorn adds the root path in front of the path it receives. If the proxy keeps `/shop`, the app sees `/shop/shop/orders` and answers `404`.

The `root_path` argument of `FastAPI()` is deprecated. Set it on the server.

### Graceful shutdown

A deploy sends `SIGTERM` to the process. A good server then stops in order:

```mermaid
flowchart TD
  A["SIGTERM arrives"] --> B["Stop accepting connections"]
  B --> C["Finish requests in progress"]
  C --> D["Run lifespan shutdown: close pools"]
  D --> E["Exit"]
  C -->|too slow| F["Cancel tasks after the timeout"]
  F --> D
```

Uvicorn has **no** time limit for the third box by default. One open WebSocket or long stream can hold the process until systemd or Kubernetes sends `SIGKILL`, and then the clean-up code never runs. Set `--timeout-graceful-shutdown`, and keep it below the limit of the platform (30 seconds by default in Kubernetes).

## Code examples

### A WSGI app without a framework

This is all that Flask gives to its server:

```python
from wsgiref.util import setup_testing_defaults


def app(environ, start_response):
    body = f"{environ['REQUEST_METHOD']} {environ['PATH_INFO']}".encode()
    start_response("200 OK", [("Content-Type", "text/plain")])
    return [body]


environ = {"PATH_INFO": "/orders"}
setup_testing_defaults(environ)  # fills in the rest of a fake request


def start_response(status, headers):
    print(status, headers)


print(app(environ, start_response))
```

```text
200 OK [('Content-Type', 'text/plain')]
[b'GET /orders']
```

### An ASGI app without a framework

The same idea with `scope`, `receive` and `send`. This app reads the whole body, then answers with its length:

```python
async def app(scope, receive, send):
    assert scope["type"] == "http"
    size, more = 0, True
    while more:
        event = await receive()
        size += len(event.get("body", b""))
        more = event.get("more_body", False)

    text = f"{scope['method']} {scope['path']} got {size} bytes".encode()
    await send({
        "type": "http.response.start",
        "status": 200,
        "headers": [(b"content-type", b"text/plain")],
    })
    await send({"type": "http.response.body", "body": text})
```

Now play the role of the server. The body arrives in two pieces, as a large upload would:

```python
import asyncio

events = [
    {"type": "http.request", "body": b"hello ", "more_body": True},
    {"type": "http.request", "body": b"world", "more_body": False},
]


async def receive():
    return events.pop(0)


async def send(event):
    print(event["type"], event.get("status") or event.get("body"))


scope = {"type": "http", "method": "POST", "path": "/upload", "headers": []}
asyncio.run(app(scope, receive, send))
```

```text
http.response.start 200
http.response.body b'POST /upload got 11 bytes'
```

FastAPI is this same shape with routing, validation and docs added.

### Middleware is an app around an app

Since an app is a callable with three arguments, you can wrap it. This one adds a header by changing the `send` events. It buffers nothing, so it also works for streaming:

```python
import time
from fastapi import FastAPI
from fastapi.testclient import TestClient


class TimingMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":  # let lifespan and websocket pass
            return await self.app(scope, receive, send)
        start = time.perf_counter()

        async def timed_send(event):
            if event["type"] == "http.response.start":
                ms = (time.perf_counter() - start) * 1000
                event["headers"].append((b"server-timing", b"app;dur=%.1f" % ms))
            await send(event)

        await self.app(scope, receive, timed_send)


app = FastAPI()
app.add_middleware(TimingMiddleware)


@app.get("/")
async def home():
    return {"ok": True}


r = TestClient(app).get("/")
print(r.headers["server-timing"].startswith("app;dur="))  # -> True
```

### Trusting proxy headers

Uvicorn uses its own `ProxyHeadersMiddleware` for this. Here it is applied by hand, to see what trust means. `TestClient` lets us choose the address the request comes from:

```python
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

app = FastAPI()


@app.get("/me")
def me(request: Request):
    return f"{request.url.scheme} from {request.client.host}"


wrapped = ProxyHeadersMiddleware(app, trusted_hosts="10.0.0.5")
# the client invented 1.2.3.4, then our proxy added the address it really saw
headers = {
    "X-Forwarded-For": "1.2.3.4, 203.0.113.9",
    "X-Forwarded-Proto": "https",
}

for peer in ("10.0.0.5", "198.51.100.7"):
    client = TestClient(wrapped, client=(peer, 5000))
    print(client.get("/me", headers=headers).json())
```

```text
https from 203.0.113.9
http from 198.51.100.7
```

The first request came through the trusted proxy. Uvicorn reads the list from the right and takes the first address it doesn't trust, so the invented `1.2.3.4` is ignored. The second came from a stranger, so its headers are ignored completely.

### Watching a graceful shutdown

This starts a real Uvicorn server on a free port and asks it to stop while a request is running:

```python
import asyncio
import httpx
import uvicorn
from fastapi import FastAPI

app = FastAPI()


@app.get("/slow")
async def slow():
    await asyncio.sleep(0.5)
    return {"done": True}


async def start_server():
    server = uvicorn.Server(uvicorn.Config(app, port=0, log_level="warning"))
    serving = asyncio.create_task(server.serve())
    while not server.started:
        await asyncio.sleep(0.02)
    port = server.servers[0].sockets[0].getsockname()[1]
    return server, serving, f"http://127.0.0.1:{port}"
```

Setting `should_exit` is exactly what Uvicorn's `SIGTERM` handler does:

```python
async def main():
    server, serving, url = await start_server()
    async with httpx.AsyncClient(base_url=url) as client:
        in_flight = asyncio.create_task(client.get("/slow"))
        await asyncio.sleep(0.1)
        server.should_exit = True
        await asyncio.sleep(0.2)
        try:
            await client.get("/slow")
        except httpx.ConnectError:
            print("new request: refused")
        print("request in progress:", (await in_flight).status_code)
    await serving
    print("server stopped")


asyncio.run(main())
```

```text
new request: refused
request in progress: 200
server stopped
```

The running request finished, and the new one was refused. So a clean stop is only half of a zero-downtime deploy: the load balancer must stop sending traffic first, or another worker must already be ready.

## Pitfalls and interview traps

> [!TRAP]
> **State in a module variable.** A dict used as a cache, a rate limiter or a list of WebSocket connections exists once **per worker**. With four workers, users get different answers depending on which one they hit. Shared state belongs in Postgres or Redis.

> [!TRAP]
> **A scheduler started in `lifespan`.** Lifespan runs in every worker, so the nightly email goes out four times. Run scheduled jobs in one separate process, or take a lock.

> [!TRAP]
> **`--forwarded-allow-ips "*"` on a server that the internet can reach directly.** Anyone can now choose their own IP address, which breaks rate limits by IP and audit logs. Use `*` only when nothing but the proxy can connect.

> [!TRAP]
> **More workers to fix a slow query.** If the database is the limit, more workers mean more connections and more load on it. Find where the time goes first.

> [!TRAP]
> **Opening connections before the fork.** With `gunicorn --preload`, the app is imported once and then the process is copied. A database connection opened at import time is now shared by all workers, and their messages mix. Create engines freely, but connect only inside the worker.

## Interview questions

### Q1. What is ASGI, and why was WSGI not enough?

ASGI is the agreement between a Python web server and an async app. The app is an async callable that gets a `scope` dict, a `receive` function and a `send` function.

WSGI is the older agreement. It is one synchronous call per request: the thread enters the function and is busy until the response is ready. That is simple and still fine for many apps. But a thread that waits for a database does nothing useful, and WSGI has no place for connections that stay open, such as WebSockets.

In ASGI the app exchanges events with the server and can wait without holding a thread. So one process can keep thousands of open connections. It also added a lifespan part, so an app can open and close shared resources at start and stop.

### Q2. Why do we need Uvicorn? Can't FastAPI listen by itself?

FastAPI only knows how to answer a call. It doesn't know sockets, HTTP parsing, keep-alive, timeouts, signals or processes. Uvicorn does that work and then calls the app through ASGI.

The separation is useful. I can test the app in memory with no server, as `TestClient` does. I can swap Uvicorn for Hypercorn or Granian without changing code. And the same server runs any ASGI framework.

The `fastapi run` command also starts Uvicorn underneath.

### Q3. Why put Nginx in front of Uvicorn?

Nginx does several jobs better: TLS and certificates, HTTP/2 to the client, static files, compression, request size limits and several apps on one machine. It also protects the app from slow clients. It collects a slow upload first, and only then passes it on.

On a cloud platform the load balancer often does the TLS and routing, so a separate Nginx may not be needed. I would not add it only from habit, because it is one more thing to configure, and wrong timeouts between the layers create `502` and `504` errors.

On a server that I manage myself, I would not expose Uvicorn directly to the internet.

### Q4. How many workers would you run on a 4-core server?

For an async FastAPI service I start with four, one per core. Each worker runs one event loop, and that loop uses about one core at most. Waiting is handled by the loop, so I don't need extra workers for it.

For a sync Django app on Gunicorn I would think differently. A sync worker is blocked while it waits, so I would use, for example, four processes with eight threads each.

Then I check memory and database connections, since both grow with the number of workers. If the same machine also runs Postgres or Redis, I leave cores for them.

After that I load test. I watch CPU per worker, latency at the 95th percentile and time spent waiting for the pool. If CPU is low and latency is high, more workers won't help. Something else is slow.

### Q5. Workers, threads and async tasks: what does each one give you?

A worker is a process. It gives real parallel CPU use and isolation: if one crashes, the others continue. It costs a full copy of the app in memory.

A thread lets one more blocking call run at the same time. In the normal build the GIL allows one thread at a time to run Python code, so threads help with waiting, not with calculation.

A task on the event loop is the cheapest. Thousands fit in one process, because a waiting task is only a small object. The condition is that nobody blocks the loop.

A normal set-up combines them: a few processes for the cores, an event loop in each for the waiting, and a small thread pool for synchronous libraries.

### Q6. What happens to other requests if an async endpoint calls time.sleep(5)?

Every request on that worker stops for five seconds, not only this one. The event loop is one thread. `time.sleep` holds it, so no other task can continue, not even to send a finished response. Health checks on that worker also hang.

With four workers, the other three still serve, so it looks like random slowness. That makes it hard to find.

The fix is `await asyncio.sleep(5)`, or in real life an async library such as `httpx.AsyncClient` or `asyncpg`. If the library is only synchronous, I make the endpoint a plain `def`, so FastAPI runs it in the thread pool, or I use `asyncio.to_thread`.

I would also mention supervision. Gunicorn's timeout would kill that worker after a while. Uvicorn's check would not notice.

### Q7. What is wrong with this code?

```python
attempts: dict[str, int] = {}


@app.post("/login")
async def login(request: Request, form: LoginForm):
    ip = request.client.host
    attempts[ip] = attempts.get(ip, 0) + 1
    if attempts[ip] > 5:
        raise HTTPException(429, "Too many attempts")
    return await check_password(form)
```

It works on a laptop and fails in production, for four reasons.

The counter lives in one worker. With four workers an attacker gets about 20 tries, and a restart resets everything. It belongs in Redis, with an expiry.

The dict never shrinks, so it is a memory leak that any attacker can feed.

Behind a proxy, `request.client.host` may be the proxy's address for everyone. Then six failed logins from the whole world block all users. Proxy headers must be set up and trusted only from the proxy.

And it counts good logins too, with no time window. I would count failures, per account as well as per IP, because many phones share one address on a mobile network.

### Q8. Explain graceful shutdown. What can go wrong?

On `SIGTERM` the server stops accepting connections, finishes the requests in progress, runs the lifespan shutdown to close pools, and exits.

The common failures:

- The signal never arrives. In Docker, a command written as a plain string starts a shell first, and the shell may not pass the signal on. I use the JSON array form.
- It never finishes. A WebSocket or a long stream keeps it waiting until the platform kills it. I set `--timeout-graceful-shutdown` below the platform's limit.
- New traffic still comes. In Kubernetes the pod gets `SIGTERM` at about the same time as it is removed from the load balancer. For a few seconds requests still arrive and are refused. A short wait before stopping solves it, with a `preStop` sleep or Uvicorn's `--timeout-lame-duck`.
- Background tasks inside the process are lost if they take longer than the limit. Important work goes to a queue.

### Q9. How do you deploy a new version without dropping requests on a single server?

The rule is that a new process must be ready before the old one stops accepting.

With `uvicorn --workers 4`, I can send `SIGHUP` to the parent. It starts a new worker, waits until it is ready, then stops one old worker, and repeats. The socket stays open in the parent the whole time, so no connection is refused. If the new code fails to start, the old workers stay. A slow start counts as a failure too: Uvicorn waits only 5 seconds by default, and `--timeout-worker-healthcheck` raises that. Gunicorn has a similar reload.

The other way is two copies of the service on two ports. I start the new one, check its health endpoint, switch Nginx to it, reload Nginx and stop the old one. It needs more memory for a minute, but going back is just as easy.

In both cases old and new code run together for a while. So database changes must work with both versions, and that is usually the harder part.

### Q10. In production, redirects from the API go to http:// instead of https://. Why?

TLS ends at the proxy. The proxy talks to Uvicorn over plain HTTP, so the app believes the scheme is `http` and builds absolute URLs with it. FastAPI's automatic redirect for a missing slash at the end is the usual place where people see it.

The fix has two halves. The proxy must send `X-Forwarded-Proto`. And Uvicorn must trust it. By default it trusts only `127.0.0.1` and `::1`, so on one machine it works. In Docker, Nginx has another address, and the header is silently ignored. I set `--forwarded-allow-ips` to the proxy's network.

I would confirm with one temporary endpoint or log line that prints the scheme and the client address. Mobile clients show this problem clearly: iOS blocks plain `http` by default, so the redirect simply fails there.

### Q11. The logs show random 502 errors from the load balancer, with no error in the app. What do you check?

A `502` means the proxy got no valid response. If the app logged nothing, the connection probably broke before the app saw the request.

My first suspect is keep-alive timing. The load balancer keeps idle connections open, often for 60 seconds, and uses them again. Uvicorn closes an idle connection after 5 seconds by default. Sometimes the balancer sends a request at the same moment as Uvicorn closes. The result is a rare `502`, mostly at quiet times. The fix is to make the server's `--timeout-keep-alive` longer than the balancer's idle timeout.

Then I look for workers that die: killed for memory by the system, killed by Gunicorn's timeout, or restarted by a deploy. The kernel log and the process uptime show this.

A `504` is a different story. There the app was reached but too slow, so I look at queries and external calls.

> [!SENIOR]
> The strong part of this answer is the method: which layer produced the code, does it match deploys or quiet periods, and which side closed the connection. State the rule: idle timeouts get longer as you go from the client to the app.

### Q12. When would you choose one worker per container instead of many?

On Kubernetes or a similar platform I normally run one. The platform already does what a process manager does: restart, scale and health checks. With one process per container, a crash is visible, memory limits mean something, and automatic scaling reacts to the real load of each unit.

With four workers in one container, a leak in one worker can get the whole container killed, and all four go down together.

There are reasons for more. With Gunicorn's `--preload`, several workers can share a large read-only data set loaded before the fork, which saves memory. Uvicorn starts fresh processes, so there nothing is shared. And on one plain virtual machine there is no platform, so there I use `--workers`.

With many small containers, the total number of database connections grows quickly. I would plan a pooler such as PgBouncer early.

### Q13. Memory of each worker grows by a few MB per hour. What do you do today, and what next week?

Today I limit the damage. I set `--limit-max-requests` with `--limit-max-requests-jitter`, so each worker is replaced after some thousands of requests, and not all at the same moment. Gunicorn has the same idea as `--max-requests`. I also add an alert on memory, and write down that this is a temporary step.

Next week I find the cause. First I check that it is a real leak and not only a cache that is filling up: does it become flat after some time? Then I compare two `tracemalloc` snapshots in a staging environment under steady load, or use memray.

The usual causes in web services are module-level dicts without a limit, `lru_cache` on methods, metrics with user ids as labels, and tasks or connections that are never closed.

> [!SENIOR]
> Recycling workers is a valid safety net, and many teams keep it. But say clearly that it hides the bug, and that you would track the root cause with an owner and a date.

### Q14. Your team wants to move a sync Django service from WSGI to ASGI "for performance". What do you say?

I would ask what is slow. If the time goes to database queries, ASGI changes nothing: the query takes just as long. Django's ORM offers async methods, but in important parts they still run sync code in a thread, so a simple move can even add overhead.

ASGI pays off when the service has many connections that mostly wait: WebSockets, server-sent events, or fan-out to slow external APIs such as language models. There one process can hold thousands of connections where threads would run out.

So I would propose steps. First fix the queries and add threads to the current workers, which is a config change. If there is a real streaming need, put only that part in a small ASGI service. Measure both with the same load test.

The risk I would name is hidden blocking. One sync library called from async code blocks every user of that worker. In WSGI it would block one thread.

## Problem solving

### Problem 1: Size a service

An async FastAPI service must handle 600 requests per second at peak. Each request uses 8 ms of CPU and waits 60 ms for the database, with one connection held for those 60 ms. Servers have 4 cores and 8 GB. One worker uses 200 MB. How many servers, workers and database connections do you need?

#### Solution

**CPU first.** 600 requests x 8 ms is 4.8 seconds of CPU per second, so 4.8 cores fully busy. Aim for about 60% use, so that latency stays stable: 4.8 / 0.6 is 8 cores. That is 2 servers with 4 workers each.

**One server down.** With 2 servers, the last 4 cores can't do 4.8 cores of work. So take 3 servers. If one fails, 8 cores remain, at 60%.

**Database connections.** By Little's law, busy connections = rate x time held: 600 x 0.06 s = 36 on average. 12 workers with `pool_size=5` give 60, which covers the average with room for peaks. The upper limit with `max_overflow=5` is 120. That is above the Postgres default of 100, so lower the overflow, raise the limit, or add a pooler.

**Memory.** 4 workers x 200 MB is 800 MB per server. Memory is not the limit here.

| Item | Result |
| --- | --- |
| Servers | 3 with 4 cores |
| Workers | 4 each, 12 in total |
| Pool | 5 per worker, small overflow |

End with the honest part: these are starting numbers. The 8 ms and 60 ms must come from measurements, and a load test decides.

### Problem 2: Write an ASGI middleware that limits concurrency

When a worker already handles `limit` requests, answer `503` at once, instead of letting a queue grow. Lifespan events must pass through.

#### Solution

Count requests in and out. No lock is needed: there is no `await` between the check and the increment, so no other task can run in between.

```python
class ConcurrencyLimit:
    def __init__(self, app, limit: int):
        self.app, self.limit, self.active = app, limit, 0

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        if self.active >= self.limit:
            headers = [(b"retry-after", b"1"), (b"content-length", b"0")]
            await send({
                "type": "http.response.start", "status": 503, "headers": headers,
            })
            return await send({"type": "http.response.body", "body": b""})
        self.active += 1
        try:
            await self.app(scope, receive, send)
        finally:
            self.active -= 1  # also runs on errors and cancellation
```

Send five requests at once with a limit of two:

```python
import asyncio
import httpx
from fastapi import FastAPI

app = FastAPI()


@app.get("/")
async def work():
    await asyncio.sleep(0.05)
    return "ok"


async def main():
    transport = httpx.ASGITransport(app=ConcurrencyLimit(app, limit=2))
    async with httpx.AsyncClient(transport=transport, base_url="http://t") as c:
        replies = await asyncio.gather(*(c.get("/") for _ in range(5)))
        print(sorted(r.status_code for r in replies))  # -> [200, 200, 503, 503, 503]
        print((await c.get("/")).status_code)          # -> 200


asyncio.run(main())
```

Failing fast is called **load shedding**. A quick `503` lets clients back off, while a long queue makes every request slow and most of them time out anyway. The limit is per worker. Uvicorn has a built-in version, `--limit-concurrency`.

## Recap

- The server speaks HTTP and calls your app through an agreed interface: WSGI for sync, ASGI for async.
- An ASGI app is `async def app(scope, receive, send)`. Middleware is an app that wraps another app.
- Workers are processes with separate memory. They add CPU cores, and they multiply memory and database connections.
- For async services start with one worker per core. In containers, usually one worker per container.
- Anything in module memory exists once per worker. Shared state goes to Postgres or Redis.
- Trust `X-Forwarded-*` headers only from your own proxy. Set `--root-path` when the proxy removes a prefix.
- Shutdown: stop accepting, finish requests, close pools, exit. Set a time limit for it.
- Idle timeouts must be longer in the app than in the proxy, or you get rare `502` errors.
