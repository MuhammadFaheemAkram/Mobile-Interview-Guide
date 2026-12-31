---
title: Load Balancers, Proxies and CDNs
summary: "What stands between the user and your code: balancing connections or requests, health checks that help or hurt, who really says 502, 503 and 504, client addresses you can trust, CDN cache keys, and WebSocket and gRPC on the way."
level: core
tags: [networking, load-balancing, nginx, cdn, health-checks, websocket]
checked: 2026-12-27
---

## Overview

Three healthy servers stand behind Nginx. One customer searches for something, and the query is slow. This is the log:

```text
504 GET /search up=127.0.0.1:8001, 127.0.0.1:8002, 127.0.0.1:8003
502 GET /orders up=shop
502 GET /orders up=shop
```

The search hit the time limit of 5 seconds on the first server. Nginx tried the second, then the third. Each time it noted: this server failed. After the last one, no server was left for a moment, and other people's orders got a `502` at once. The error log says `no live upstreams`. All three servers were fine. With a few such searches at once, the moment becomes an outage.

Nobody wrote a bug here. These are Nginx's defaults: retry on a timeout, and set a server aside for 10 seconds after one failure.

A **reverse proxy** takes a request from a client and passes it to a server behind it. A **load balancer** is a proxy with several servers to choose from. A **CDN** is a network of proxies near the users that also keep copies. A normal request passes two or three of them before it reaches your code.

Each of them can answer in your name, retry, wait, remember and give up. So the interview question is rarely "what is a load balancer?". It's "the user sees a 502, who said it?", or "how do you deploy without dropping requests?".

## How it works under the hood

### Balance connections, or balance requests

The two kinds are named after the layers of the network model.

- **Layer 4** works with TCP or UDP. It picks a server when a connection opens and then only passes bytes. It's fast and works for any protocol.
- **Layer 7** understands HTTP. It ends the connection of the client, reads each request, and chooses a server for each one. It can look at the path, the host and the cookies.

The difference shows as soon as a client keeps its connection. One client, one connection, 30 requests, three servers called a, b and c:

```text
layer 4:   30 a
layer 7:   10 a   10 b   10 c
```

With layer 4 everything went to one server, because there was only one connection to place. With normal web traffic from thousands of users it evens out. With ten internal services that hold connections for hours, it doesn't.

In AWS, the Network Load Balancer is layer 4 and the Application Load Balancer is layer 7.

### How the next server is chosen

| Method | Picks | Good when |
| --- | --- | --- |
| Round robin | The next in the list | Servers and requests are alike |
| Least connections | The one with the least open work | Some requests or servers are slow |
| Hash | By user, address or path | The same key should meet the same cache |
| Two random choices | The better of two random ones | There are many balancers |

Here is why it matters. Three servers, one of them ten times slower, 12 clients that send as fast as they can:

```text
round robin   a 398   b 398   c 398    149 requests/s   p95 202 ms
least conn    a 1504  b 1504  c 160    396 requests/s   p95 200 ms
```

Round robin gives the slow server its fair third, and soon most clients are waiting there. Least connections notices that c still has open work and sends less. The p95 stays the same, because about 5 percent still meet the slow server.

Least connections has a trap: a server that fails fast has no open work, so it looks like the best choice and attracts everybody. That's why you also need health checks.

### Health checks: active and passive

An **active** check asks each server regularly: `GET /healthz`, every 5 to 30 seconds. After some failures in a row the server gets no traffic. An ALB and Kubernetes do this. In Nginx it's part of the paid version.

A **passive** check watches real requests. Nginx counts errors and timeouts, and by default one failure (`max_fails=1`) puts a server aside for 10 seconds (`fail_timeout=10s`). That's the mechanism from the opening.

What should `/healthz` test? Two bad answers exist:

- **Nothing at all.** A process that can't serve any request still says 200.
- **Everything.** If each server checks the shared database and the database is slow for a moment, all servers become unhealthy together. The balancer removes all of them, and a small problem becomes a complete outage.

Test what is **local** to this server: it has started, it has its configuration, it isn't stuck. Shared dependencies belong in monitoring. Some balancers protect you: when all targets are unhealthy, an ALB sends traffic to all of them, because that's better than to none.

### Who said it: 502, 503, 504

These codes come from a proxy, not from your handler. The proxy tells you what it saw behind it.

| Code | What the proxy saw | First thing to check |
| --- | --- | --- |
| 502 | Refused, reset, or garbage | Did the app crash or close the connection? |
| 503 | Nobody available, or a limit | Registered targets, rate limits |
| 504 | Connected or tried, no answer in time | Slow query, or a firewall that drops |
| 499 (Nginx), 460 (ALB) | The client left first | Client timeout shorter than yours |

There may be three proxies in a row, so find out which one spoke. Look at the body and the `Server` header: an Nginx error page looks different from CloudFront's. Then read that proxy's log. In an ALB log, `elb_status_code` 502 with `target_status_code` `-` means that your app never gave a valid answer.

### The 502 that only hits payments

Proxies keep connections to your app open. Nginx does it without extra configuration since version 1.30 (April 2026), so an upgrade can bring this problem. Your app keeps them too, but with its own limit. Now suppose the app closes idle connections after 5 seconds and the proxy after 60. Sometimes the proxy sends a request in the same moment as the app says goodbye.

```mermaid
sequenceDiagram
  participant P as Proxy
  participant A as App
  Note over P,A: connection idle for 5 seconds
  A->>P: FIN, I close this
  P->>A: POST /pay, sent before FIN arrived
  A-->>P: reset
  P-->>P: 502 for the user
```

It's rare, it needs no load, and the app logs no error. In the Nginx log it's `upstream prematurely closed connection while reading response header`.

There's one more twist. Nginx repeats a `GET` silently on a new connection, but not a `POST`, because a `POST` may have been executed:

```text
200 GET  /pay up=127.0.0.1:8001, 127.0.0.1:8001 us=502, 200
502 POST /pay up=127.0.0.1:8001 us=502
```

So only writes fail, and people search in the payment code. The rule: **the side that sends requests must close idle connections first.** The app's keep-alive must be longer than the proxy's idle time.

Node and Uvicorn default to 5 seconds. An ALB keeps idle connections for 60. So set the app to 65 or 75 behind an ALB.

### Whose address is it?

Your app sees a connection from the proxy. The user's address comes in a header, `X-Forwarded-For`. Each proxy adds the address that it saw, at the end:

```text
X-Forwarded-For: 192.0.2.66, 198.51.100.7
```

Anyone can send this header with a false value. The proxy only appends. So the **left** side is whatever the client claims, and the right side is what your own proxies wrote.

If you use the first value for rate limits or an allow list, an attacker changes it with each request. Count from the right instead, and skip only the proxies that you own.

### CDNs and the cache key

A CDN has two effects. TLS ends near the user, so handshakes are short. And copies of responses are served without asking you. The rules for how long come from `Cache-Control`, which the HTTP and REST API Design topic in the Python track explains.

The operational part is the **cache key**: the values that decide if two requests are the same. By default it's roughly host and path, plus the query string where you include it.

- **Too much in the key** and nothing is ever found. `?utm_source=mail` and `?utm_source=app` are the same page and two copies.
- **Too little in the key** and people get the wrong page. If the response depends on the language and the language isn't in the key, the first visitor decides for everybody.

A CDN also protects your servers when a popular item expires. It should send **one** request to you and let the others wait, and it may show the old copy while it fetches (`stale-while-revalidate`) or when you are down (`stale-if-error`).

## In practice

### Repair the opening

Two changes stop one slow search from hurting everybody else:

```nginx
upstream shop {
    zone shop 64k;                  # all workers share what they know
    server 10.20.1.11:8000 max_fails=3 fail_timeout=10s;
    server 10.20.1.12:8000 max_fails=3 fail_timeout=10s;
    server 10.20.1.13:8000 max_fails=3 fail_timeout=10s;
}
server {
    listen 80;
    location / {
        proxy_pass http://shop;
        proxy_connect_timeout 1s;
        proxy_read_timeout 5s;
        proxy_next_upstream error;  # no retry after a timeout
    }
}
```

With `proxy_next_upstream error`, the same search costs one server 5 seconds and not three. The user gets the `504` after 5 seconds, not 15. The orders in between all returned 200. A timeout still counts as a failure of that server, which is why `max_fails` goes up as well: one slow search must not be enough to set a server aside.

A slow request is slow on every server. Repeating it only multiplies the work, at the worst moment. Retry when the connection failed, not when the answer is late.

### Trust only your own proxies

Nginx can find the real client address for you. It walks from the right and stops at the first address that isn't in your list:

```nginx
set_real_ip_from 10.20.0.0/16;      # our load balancers
real_ip_header X-Forwarded-For;
real_ip_recursive on;
```

A request with the header `192.0.2.66, 198.51.100.7` and a trusted proxy in front gives `198.51.100.7`. The invented first value is ignored. After that, `$remote_addr` is right in logs, limits and rules.

### A small CDN to play with

Nginx's own cache shows all the ideas of a CDN in a few lines:

```nginx
# in the http block
proxy_cache_path /var/cache/nginx keys_zone=pages:10m max_size=1g;

# in the server block
location /pub/ {
    proxy_pass http://shop;
    proxy_cache pages;
    proxy_cache_key "$host$uri?page=$arg_page";
    proxy_cache_lock on;
    proxy_cache_use_stale error timeout updating;
    proxy_cache_background_update on;
    add_header X-Cache $upstream_cache_status;
}
```

```text
/pub/menu?page=2                      X-Cache: MISS
/pub/menu?page=2&utm_source=mail      X-Cache: HIT
/pub/menu?page=3                      X-Cache: MISS
```

The app must allow caching, here with `Cache-Control: max-age=60`. Without such a header or a `proxy_cache_valid` line, every request is a `MISS`.

Only `page` is in the key, so tracking parameters don't hurt. With `proxy_cache_lock`, 20 requests at the same moment for a page that wasn't cached gave 1 `MISS` and 19 `HIT`. The app worked once.

### WebSocket through a proxy

A WebSocket starts as an HTTP/1.1 request with an `Upgrade` header. That header belongs to one connection only, so a proxy doesn't pass it on unless you say so. Without these lines the app never sees the wish to upgrade:

```nginx
# map goes in the http block, location in the server block
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      "";
}

location /ws {
    proxy_pass http://shop;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_read_timeout 90s;
}
```

`proxy_read_timeout` counts silence. After 90 quiet seconds Nginx closes the socket. So let the server send a ping every 30 seconds. Raising the limit to an hour only hides dead connections.

### Take a server out without losing requests

The order is the whole trick:

1. **Tell the balancer first.** Deregister the server, or let its health check fail.
2. **Wait.** Running requests finish, and other proxies need some seconds to learn about it. In an ALB this is the deregistration delay, 300 seconds by default.
3. **Then stop the app** with `SIGTERM`. It accepts nothing new and finishes what it has.
4. **Only then** let the machine go.

Most lost requests in deployments come from doing 3 before 1. The time in step 2 should fit your longest normal request, not the default: with 300 seconds and connections that stay open, a deploy of ten servers one by one takes almost an hour.

> [!SENIOR]
> Long connections need their own plan. A WebSocket doesn't end because you wait. Send the clients a "please reconnect" message, spread over a minute or two, with a random delay in the client. Otherwise 20,000 phones reconnect in the same second, and the servers that are left fail next.

## Pitfalls and interview traps

> [!TRAP]
> **Raising the timeout to cure a 504.** The user is gone after 10 or 15 seconds. A limit of 120 only means that more slow requests are open at once, until memory or connections run out. Move the work to a background job, or fix the query.

> [!TRAP]
> **A health check on the database.** One slow database makes every server "unhealthy" at the same time. The balancer then removes servers that could still answer many requests from cache.

> [!TRAP]
> **Sticky sessions as a repair for state in memory.** They hide the problem until the first deploy, when everybody on that server loses the cart. They also balance badly. Keep session data in Redis or a database, and use stickiness only as an optimisation.

> [!TRAP]
> **Retries in every layer.** The app, the mesh and the proxy each try three times. One failing request becomes 27 at the bottom, exactly when the service is weak. Choose one layer that retries.

## Interview questions

### Q1. What's the difference between a layer 4 and a layer 7 load balancer?

A layer 4 balancer decides once per connection. It sees addresses and ports, passes the bytes on, and doesn't understand what's inside. That makes it fast and right for any protocol, and it can leave TLS to the server.

A layer 7 balancer understands HTTP. It ends the client's connection, reads each request and can route by host, path or header. It can add headers, retry, cache, end TLS and check the user. That costs more work per request.

The practical difference shows with long connections. With HTTP/2 or gRPC, layer 4 sends all requests of a client to one server, while layer 7 spreads them.

For a normal web API I take layer 7. I choose layer 4 for databases, message brokers, games over UDP, or when I need fixed addresses and very high throughput.

### Q2. Round robin or least connections?

If all requests cost about the same and all servers are equal, round robin is fine and easy to predict.

Real APIs mix 5 ms reads with 2 s reports. Then round robin can place several reports on one server by accident. Least connections looks at the open work and avoids it. It also helps when one server is slower, for example because of a noisy neighbour.

It has two weak points. A server that returns errors immediately looks free, so it needs a good health check next to it. And a new server with zero connections gets a flood while its caches are cold, so a slow start is useful.

With many balancers, each one sees only its own connections. Then "pick two at random and take the better one" works surprisingly well and needs no shared state.

### Q3. How do you design a health check endpoint?

I separate two questions. "Is this process alive?" decides about a restart. "Should this server get traffic?" decides about routing. They need different answers during start and shutdown.

The routing check tests local things: the configuration is loaded, warm-up is finished, the worker isn't stuck. It returns quickly and needs no login.

I leave shared dependencies out. If the database is slow, all servers would fail together, and the balancer would remove everything. Some endpoints could still work, and users would get a clear error from the others.

I also choose the numbers. A check every 10 seconds with 3 failures means up to 30 seconds of errors for a part of the users. Faster checks find problems earlier but remove servers for a short pause. During shutdown the endpoint fails first, while the app still answers.

### Q4. Users get a 502. How do you find out who said it and why?

First which proxy. There may be a CDN, a load balancer and Nginx in a row. The response body and headers usually show it. Then I look for the request in that proxy's log and see which target it used and how long it took.

The time is the best clue. A 502 after 0 ms means refused: the app isn't listening, so I look for a crash or a wrong port. A 502 after some seconds means that the app died or closed during the request, for example killed for memory.

If the app is healthy and the 502s are rare, without a pattern in load, and only on `POST`, I suspect the keep-alive race: the app closes idle connections earlier than the proxy. The error log then says that the upstream closed the connection prematurely.

If it started with a deploy, I roll back first and read later.

### Q5. What do 502, 503 and 504 mean, in one sentence each?

502: the proxy asked the app and got a broken answer or a refused connection. 503: nobody is available to take the request, or something refuses it on purpose, such as a limit or maintenance. 504: the proxy waited for the app and the time ran out.

They lead to different first steps. For 502 I look at crashes and closed connections. For 503 at registered targets, health checks and limits. For 504 at slow queries, locks and dropped packets.

Products differ in detail. Nginx says 502 when it has marked all servers as failed, while an ALB says 503 if there are no targets at all. So I check the documentation of the proxy that spoke.

### Q6. What is wrong with this rate limiter?

```python
def client_ip(request):
    header = request.headers.get("X-Forwarded-For")
    return header.split(",")[0].strip() if header else request.client.host
```

It trusts the first value, and that's the one that the client can write. Anybody can send `X-Forwarded-For: 203.0.113.9`. Our proxy only appends the real address at the end. So an attacker gets a new identity with each request, or blocks another person by using their address.

The right way is to count from the right, and to skip only addresses of proxies that we own. It's best to let the edge proxy or the server do this once and give the code one clean value.

The app must also not be reachable without the proxy, or the whole header is invented.

And I'd ask if an address is the right key at all. A whole office or mobile network can share one address. After login I'd limit by user or API key.

### Q7. How do you take servers out during a deployment without failed requests?

I stop new traffic before I stop the process. The server is deregistered or its readiness check fails. Then I wait until the balancer and all other proxies know it and running requests have ended. Then the app gets `SIGTERM`, finishes open work and exits. The machine goes last.

The app has to cooperate. It must handle `SIGTERM`, and the time before it's killed must be longer than its longest request.

New servers get traffic only when they're really ready, with caches and connection pools prepared.

I'd prove it: a constant load during a deploy in staging, and zero errors as the pass condition. Without that test, most teams find that a few requests fail with every release, and have simply become used to the small spike.

### Q8. A gRPC service has six instances, but one does nearly all the work. Why?

gRPC uses HTTP/2, and a client opens one connection and sends all calls through it. If the balancer works on connections, that connection stays with one instance for its whole life. Five new instances from the autoscaler get nothing, because nobody opens new connections.

There are three fixes. A layer 7 proxy that understands HTTP/2 spreads single calls. Or the client balances itself: it knows all instances from DNS or a registry and opens a connection to each. Or a service mesh does this next to each service.

A cheap help is a maximum connection age on the server, for example 5 minutes. Clients then reconnect regularly and find new instances. It isn't perfect balance, but it stops the worst case.

I'd choose by the number of clients. For a few internal services, client-side balancing is light. For many languages and teams, the proxy keeps the logic in one place.

### Q9. What do you put into a CDN cache key?

Everything that changes the response, and nothing else. Host and path always. From the query string only the parameters that the page uses, such as `page` or `size`. Tracking parameters I leave out, because they create a new copy for each campaign and the hit rate falls.

If the response depends on a header, for example the language or the format, that value belongs in the key too. I normalise it first: three languages, not thousands of different `Accept-Language` strings.

The dangerous mistake is a personal response with a key that has no user in it. Then one person sees another's data. For those I send `private` or `no-store`, and I configure the CDN to cache only paths that I list.

To check it, I look at the hit rate per path and at the `Age` header. A public page with a hit rate of 20 percent almost always has something useless in its key.

### Q10. Do you like sticky sessions?

Rarely. Stickiness means that a user always reaches the same server, through a cookie or a hash of the address. People need it when the session lives in the server's memory.

It makes three things worse. Load gets uneven, because heavy users stay together. Scaling out doesn't help the users who are already there. And when that server goes away, its users lose their state, so every deploy hurts.

I'd move the state into a shared store and let any server answer. That usually takes a few days and removes a whole group of problems.

There are honest uses. A local cache works better if the same user returns to the same server, and losing it costs only a slower request. The test is simple: if I kill one server now, does a user lose something?

### Q11. Your CDN has a hit rate of 95 percent. It falls to 60, and the servers are overloaded. What do you do?

From 5 percent to 40 percent misses is eight times the traffic on my servers, so I treat it as an incident.

First I protect the origin: serve old copies while refreshing and on errors, combine parallel requests for the same item, and limit the expensive paths. More servers help too, but slowly.

At the same time I ask what changed. The usual suspects are a deploy that changed `Cache-Control` or added a cookie, a purge of everything, a new parameter in marketing links, or a bot that asks for random addresses. The CDN's log by path and by result shows it in minutes. Then I undo that change.

Later I'd size the origin for the day when the cache is cold, or at least know how much it can take. And I'd alert on the traffic that reaches the origin, not just on the hit rate, because that number shows the danger directly.

> [!SENIOR]
> A cache that the system can't live without is no longer an optimisation. It's part of your capacity, so it needs the same care: a tested cold start, a limit on "purge all", and a plan for the hour after it.

### Q12. An API on Node runs behind an ALB. A few requests a day return 502, payments among them, and never under load. The team wants to add retries. What do you say?

First I'd find the cause, because the pattern fits a known race. Node closes idle connections after about 5 seconds, and the ALB keeps them for 60. In a quiet hour, connections often become idle for just that time. The ALB then sends a request on a connection that Node is closing. Under load it doesn't happen, because connections are never idle that long.

I'd check the ALB log: a 502, no status from the target, nothing in the app log. The fix is one setting: `keepAliveTimeout` of 65 seconds or more. On old Node versions `headersTimeout` must be above it too.

About the retries I'd be careful. A `POST` may have been executed before the connection broke, so an automatic retry can charge somebody twice. Clients on mobile networks need safe retries anyway, so I'd support an idempotency key. But that's a second project, not the repair for this one.

## Problem solving

### Problem 1: Read the log

The format is status, method, path, upstream address, upstream status, upstream time. `proxy_read_timeout` is 30 s. Give the most likely cause for each line.

```text
A 502 GET  /cart     10.20.1.11:8000                  502       0.000
B 502 POST /cart     10.20.1.12:8000                  502       0.001
C 504 GET  /export   10.20.1.11:8000                  504       30.001
D 499 GET  /export   10.20.1.12:8000                  -         10.002
E 200 GET  /cart     10.20.1.11:8000, 10.20.1.12:8000 502, 200  0.000, 0.021
F 502 GET  /cart     shop                             502       0.000
```

#### Solution

- **A: refused or closed at once.** Nothing listens on server 11, or it just restarted. Check with the error log: "Connection refused".
- **B: the same picture, but a `POST`.** If server 12 answers other requests, it's the keep-alive race. The error log says "prematurely closed connection".
- **C: too slow.** The app got the request and gave no answer in 30 s.
- **D: the client left after 10 s**, a round number, so probably its timeout. C and D are the same slow endpoint, seen by a patient and an impatient client.
- **E: a hidden failure.** The user got 200, but only because the second server helped. Count these lines. They are the early warning for A.
- **F: no server left.** The address is the name of the group, so Nginx had marked all of them as failed.

A and E on server 11 come first: it's failing now. Then `/export` should become a background job.

### Problem 2: Plan the timeouts and the shutdown

A phone app waits 15 s. In between are an ALB (idle timeout 60 s), Nginx and an app whose slowest normal request takes 4 s. Choose the values for Nginx's read timeout, the app's keep-alive, the deregistration delay and the time before the app is killed.

#### Solution

| Setting | Value | Reason |
| --- | --- | --- |
| Nginx read timeout | 10 s | Longer than 4 s, shorter than the phone's 15 s |
| Nginx keep-alive to the ALB | 75 s | Longer than the ALB's 60 s |
| App keep-alive | 75 s | Longer than Nginx's 60 s to its upstreams |
| Deregistration delay | 20 s | Longest request plus some room |
| Kill the app after | 15 s | Longer than 10 s, so nothing is cut |

The two rules behind the numbers:

- **Waiting for an answer:** the outer layer waits longer than the inner one. Then the inner one can still give a proper error.
- **Idle connections:** the inner layer waits longer than the outer one. The one that sends requests must be the first to close.

They point in opposite directions, and that's what makes this question hard. If you can explain why, you don't need to remember the numbers.

## Recap

- Layer 4 places connections, layer 7 places requests. Long connections make the difference visible.
- Least connections handles uneven work. It needs health checks, because a broken server looks free.
- Health checks test the server itself, not shared dependencies.
- 502: broken or refused. 503: nobody available. 504: too slow. Find out which proxy said it.
- The app's keep-alive must be longer than the proxy's idle timeout, or rare 502s hit your writes.
- Don't retry after a timeout, and retry in one layer only.
- In `X-Forwarded-For` only the right side is yours.
- The cache key contains everything that changes the response, and nothing else.
- For a clean deploy: out of the balancer, wait, `SIGTERM`, then remove.
- WebSockets need the upgrade headers and a heartbeat. gRPC needs balancing per request.
