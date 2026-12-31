---
title: HTTP and REST API Design
summary: "What HTTP methods, status codes, headers and ETags promise, and how to design an API that mobile clients can use, cache and retry safely."
level: core
tags: [http, rest, api-design, caching, etag, graphql, grpc]
checked: 2026-12-23
---

## Overview

A newsletter goes out, and 43 people at one company are unsubscribed within four seconds. None of them pressed the link. This is the code behind it:

```python
@app.get("/unsubscribe")
async def unsubscribe(token: str, session: SessionDep):
    await remove_subscriber(session, token)
    return {"status": "unsubscribed"}
```

The company's mail filter opens links in new messages to check that they are harmless. It is allowed to do that, because `GET` means "I only want to read". The server broke that promise. The usual repair is a page with a button that sends a `POST`. HTTP is full of such promises, and other people's software relies on them.

HTTP is a simple conversation. The client sends a **request** (a method, a path, headers, sometimes a body). The server sends one **response** (a status code, headers, usually a body). The server does not have to remember the client between requests: this is what **stateless** means.

REST is a style of using HTTP well. You name **resources** (things) with URLs, and you act on them with a small set of standard methods. The value is in the shared rules: any client, proxy or cache already knows what `GET`, `304` or `Cache-Control` means.

For an interviewer, this is the quickest way to see if you design APIs or only write handlers. The bugs are real: a payment charged twice after a retry, a `200` that hides an error, a stale cache. As a mobile engineer you have used many APIs. Now you make the decisions on the other side.

## How it works under the hood

### One request and one response

This is what travels over the connection for a simple read:

```http
GET /v1/orders/42 HTTP/1.1
Host: api.example.com
Accept: application/json
Authorization: Bearer <token>
If-None-Match: "v7"
```

```http
HTTP/1.1 200 OK
Content-Type: application/json
Cache-Control: private, no-cache
ETag: "v8"

{"id": 42, "status": "paid", "total": "19.90"}
```

HTTP/2 and HTTP/3 send the same things in a binary form, with many requests sharing one connection. HTTP/3 runs over QUIC (on UDP), so one lost packet does not hold up every other request, and a connection can survive a move from Wi-Fi to mobile data. The meaning of methods, codes and headers is the same in all versions.

### Methods: safe and idempotent

Two words do most of the work in this topic:

- **Safe**: the client asks only to read. It does not ask for any change.
- **Idempotent**: sending the same request twice has the same intended effect on the server as sending it once.

| Method | Use it to | Safe | Idempotent |
| --- | --- | --- | --- |
| `GET` | Read a resource | yes | yes |
| `HEAD` | Read only the headers | yes | yes |
| `PUT` | Replace or create at a known URL | no | yes |
| `DELETE` | Remove | no | yes |
| `PATCH` | Change some fields | no | not guaranteed |
| `POST` | Create, or run an action | no | not guaranteed |

Idempotent is about the **effect**, not the response. The first `DELETE` may return `204` and the second `404`. The order is gone in both cases, so `DELETE` is still idempotent.

Why it matters: on a bad network the client often cannot know if the request arrived. If the method is idempotent, it can simply send again. If not, a retry can create a second order.

```mermaid
sequenceDiagram
  participant App as Mobile app
  participant API as API
  App->>API: POST /orders
  API->>API: order 42 saved
  API--xApp: response lost
  App->>API: POST /orders again
  API->>API: order 43 saved
  API-->>App: 201 Created
```

The fix for `POST` is an **idempotency key**: a unique id that the client creates for one user action and sends with each retry. The server stores it and returns the first result again. The Pagination, Idempotency, Versioning and Rate Limits topic builds it.

> [!NOTE]
> There is also a newer method, `QUERY` (RFC 10008, June 2026). It is safe and idempotent like `GET`, but has a request body, for searches that don't fit in a URL. Support in proxies and tools is still arriving, so many teams keep using `POST /search`.

### Status codes: the part clients branch on

The first digit is the class: `2xx` worked, `3xx` look elsewhere or use your cache, `4xx` the request is the problem, `5xx` the server is the problem.

| Code | Say it when |
| --- | --- |
| `200` / `201` | It worked / it created something (add a `Location` header) |
| `202` | Accepted, the work continues in the background |
| `204` | It worked and there is no body |
| `304` | Your cached copy is still good |
| `400` | The request is malformed |
| `401` | I don't know who you are (missing or bad credentials) |
| `403` | I know who you are, and you may not do this |
| `404` | Not found, or I won't tell you that it exists |
| `409` | It conflicts with the current state (duplicate, wrong state) |
| `412` | Your precondition failed (`If-Match` did not match) |
| `422` | The format is right, the content is not valid |
| `429` | Too many requests, see `Retry-After` |
| `500` | A bug or an unexpected failure |
| `502` / `503` / `504` | Bad answer from upstream / not available now / upstream too slow |

The key question for each code is: **what should the client do next?** `401` means refresh the token. `409` and `422` mean show the user something. `429`, `503` and `504` mean wait and try again, if the request is safe to repeat.

### Headers that matter most

- `Content-Type`: what the body I send is. `Accept`: what I would like back.
- `Authorization`: the credentials.
- `Cache-Control`, `ETag`, `If-None-Match`, `If-Match`, `Vary`: caching, explained next.
- `Location`: the URL of what was created. `Retry-After`: when to try again.
- A request id (often `X-Request-ID`, or the standard `traceparent`): connects a user's error report to your logs.

### Caching: freshness and validation

HTTP caching answers two separate questions.

**Freshness: may I use my copy without asking?** The server decides with `Cache-Control`:

| Value | Meaning |
| --- | --- |
| `max-age=60` | Use it for 60 seconds without asking |
| `no-cache` | Keep it, but ask me before each use |
| `no-store` | Never keep it |
| `private` | Only the user's own device may keep it, not a shared CDN |
| `public, s-maxage=300` | A CDN may keep it for 300 seconds |

**Validation: is my old copy still right?** The server gives each version a label, the **ETag**. The client sends it back in `If-None-Match`. If nothing changed, the server answers `304 Not Modified` with no body.

```mermaid
sequenceDiagram
  participant App as Mobile app
  participant API as API
  App->>API: GET /orders/42
  API-->>App: 200 with ETag v8
  Note over App: saves body and ETag
  App->>API: GET with If-None-Match v8
  API-->>App: 304 and no body
```

A `304` saves bandwidth, battery and JSON parsing. It saves server work only if you can get the ETag cheaply, for example from a version column instead of building the whole response and hashing it.

The same label protects writes. The client sends `If-Match: "v8"` with its `PUT`. If someone else already saved `v9`, the server answers `412` and no work is lost. This is **optimistic concurrency** over HTTP.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** `URLSession` with its default cache does this for you: it stores the ETag, sends `If-None-Match`, and turns the `304` into a normal `200` with the cached body. OkHttp does the same once you give it a `Cache`. Dart's `http` package does not cache. If the server sends no cache headers, a client may guess.

### Naming resources

Use plural nouns, and let the method be the verb:

| Task | Good | Avoid |
| --- | --- | --- |
| List orders | `GET /orders?status=paid` | `GET /getPaidOrders` |
| One order | `GET /orders/42` | `GET /order?id=42` |
| Its items | `GET /orders/42/items` | `GET /items/by-order/42` |
| Change it | `PATCH /orders/42` | `POST /updateOrder` |
| Cancel it | `POST /orders/42/cancellation` | `GET /orders/42/cancel` |

Keep nesting to one level. `/users/7/orders/42/items/3` forces the client to know three ids when `/order-items/3` is enough.

For an action with rules, such as cancel or refund, model the action as a resource (`POST /orders/42/refunds`). A refund then has its own id, status and history.

### One error format

Clients need one shape for every error. The standard one is **Problem Details** (RFC 9457), sent as `application/problem+json`:

```json
{
  "type": "https://api.example.com/problems/insufficient-funds",
  "title": "Insufficient funds",
  "status": 409,
  "detail": "The wallet has 5.00 but the order costs 19.90.",
  "instance": "/v1/orders/42/payments",
  "code": "insufficient_funds"
}
```

`type`, `title`, `status`, `detail` and `instance` are the standard members. You may add your own, such as `code` here. The app branches on `type` or `code`, which never change. `detail` is for people, and its words can change any day.

### REST, GraphQL and gRPC

| | REST | GraphQL | gRPC |
| --- | --- | --- | --- |
| Shape | Many URLs, JSON | One URL, client picks fields | Function calls, Protobuf |
| Strong at | Caching, simplicity, public APIs | Many screens with different needs | Fast service-to-service, streaming |
| Weak at | Too much or too little data per call | HTTP caching, query cost, N+1 | Browsers, reading by eye |

They are not rivals inside one company. A common setup is REST or GraphQL for apps, and gRPC between internal services.

### Designing for mobile clients

A server team often forgets what you already know:

- **Old versions stay alive for months.** Only add optional fields. Never rename, remove or change the meaning of one. The app must ignore unknown fields and unknown enum values.
- **Round trips are expensive.** Give one screen what it needs in one or two calls. If screens differ a lot between platforms, use a small **backend for frontend** (BFF).
- **The network drops.** Every write needs a safe way to be retried.
- **Lists must be paged** from the first day. Adding pages later breaks old apps.
- **Money is a string or integer minor units**, never a float. Times are UTC in ISO 8601, for example `2026-12-01T09:30:00Z`.
- **The server owns the rules.** Send `"can_cancel": true` instead of making three platforms copy the logic.

## Code examples

The examples use FastAPI (see the FastAPI Fundamentals topic). `TestClient` calls the app in memory, so no server is needed.

### Conditional reads with an ETag

The order has a `version` number that goes up on each change. That makes a cheap ETag:

```python
from typing import Annotated
from fastapi import FastAPI, Header, HTTPException, Response
from fastapi.testclient import TestClient

app = FastAPI()
orders = {42: {"id": 42, "note": "ring the bell", "version": 8}}


def etag_of(order: dict) -> str:
    return f'"v{order["version"]}"'  # the double quotes are part of the value


@app.get("/orders/{order_id}")
def read_order(
    order_id: int,
    response: Response,
    if_none_match: Annotated[str | None, Header()] = None,
):
    order = orders.get(order_id)
    if order is None:
        raise HTTPException(404, "Order not found")
    headers = {"ETag": etag_of(order), "Cache-Control": "private, no-cache"}
    if if_none_match == headers["ETag"]:
        return Response(status_code=304, headers=headers)
    response.headers.update(headers)
    return order


client = TestClient(app)
first = client.get("/orders/42")
print(first.status_code, first.headers["etag"])  # -> 200 "v8"
again = client.get("/orders/42", headers={"If-None-Match": '"v8"'})
print(again.status_code, len(again.content))     # -> 304 0
```

This compares one plain value to stay short. A real client may send a list (`"v7", "v8"`), a weak tag (`W/"v8"`) or `*`, so parse the header or use a small helper.

### Safe writes with If-Match

Now two phones edit the same order. The second one must not silently delete the first one's change:

```python
@app.put("/orders/{order_id}/note")
def set_note(
    order_id: int,
    note: str,
    response: Response,
    if_match: Annotated[str | None, Header()] = None,
):
    order = orders[order_id]
    if if_match is None:
        raise HTTPException(428, "Send If-Match with the ETag you read")
    if if_match != etag_of(order):
        raise HTTPException(412, "The order changed")
    order.update(note=note, version=order["version"] + 1)
    response.headers["ETag"] = etag_of(order)
    return order


url, seen = "/orders/42/note", {"If-Match": '"v8"'}
phone_a = client.put(url, params={"note": "leave at door"}, headers=seen)
phone_b = client.put(url, params={"note": "call me"}, headers=seen)
print(phone_a.status_code, phone_a.headers["etag"])   # -> 200 "v9"
print(phone_b.status_code, phone_b.json()["detail"])  # -> 412 The order changed
```

`428 Precondition Required` tells the client that it forgot the header.

With a real database the check and the write must happen in one step, for example `UPDATE ... WHERE id = 42 AND version = 8`. SQLAlchemy does this with a version column. Otherwise two requests can both pass the check.

### Problem Details for every error

One exception type and one handler give the whole API the same error shape:

```python
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

app = FastAPI()


class Problem(Exception):
    def __init__(self, status: int, code: str, title: str, detail: str):
        self.status, self.code = status, code
        self.title, self.detail = title, detail


@app.exception_handler(Problem)
async def problem_handler(request: Request, exc: Problem) -> JSONResponse:
    body = {
        "type": f"https://api.example.com/problems/{exc.code}",
        "title": exc.title, "status": exc.status, "detail": exc.detail,
        "instance": request.url.path, "code": exc.code,
    }
    return JSONResponse(body, exc.status, media_type="application/problem+json")


@app.post("/orders/{order_id}/refunds", status_code=201)
def refund(order_id: int):
    raise Problem(409, "already_refunded", "Already refunded", "Nothing left")


r = TestClient(app).post("/orders/42/refunds")
print(r.status_code, r.headers["content-type"])  # -> 409 application/problem+json
print(r.json()["code"])                          # -> already_refunded
```

### A client that knows what it may retry

This function puts the rules of this topic into one decision:

```python
IDEMPOTENT = {"GET", "HEAD", "PUT", "DELETE", "OPTIONS"}
TEMPORARY = {429, 502, 503, 504}


def may_retry(method: str, status: int | None, has_key: bool = False) -> bool:
    """status is None when no response arrived at all."""
    repeatable = method in IDEMPOTENT or has_key
    if status is None:
        return repeatable
    return repeatable and status in TEMPORARY


print(may_retry("GET", None))                 # -> True
print(may_retry("POST", None))                # -> False
print(may_retry("POST", None, has_key=True))  # -> True
print(may_retry("GET", 422))                  # -> False
```

## Pitfalls and interview traps

> [!TRAP]
> **`200 OK` with `{"success": false}`.** Monitoring counts it as a success, and a cache or CDN may store it. Clients must open every body to find out if it worked. Use real status codes.

> [!TRAP]
> **A `GET` that changes something.** Link previews, crawlers, prefetching and automatic retries all send `GET` freely. A `GET /unsubscribe?id=7` can run without any person pressing it.

> [!TRAP]
> **Mixing up `401` and `403`.** `401` is about identity: log in or refresh. `403` is about permission: logging in again will not help. An API that sends `401` for both puts the app in a refresh loop.

> [!TRAP]
> **Building an ETag with Python's `hash()`.** String hashes are randomised in each process. Two workers give different ETags for the same data, so `304` works only sometimes. Use a version number, or `hashlib.sha256` of the exact bytes.

> [!TRAP]
> **Caching a user's data in a shared cache.** `Cache-Control: public` on `/me` can show one user's profile to another. Use `private` or `no-store`, and add `Vary` for every request header that changes the response.

> [!WARNING]
> `no-cache` does **not** mean "don't cache". It means "keep it, but check with me first". To forbid storing, use `no-store`.

## Interview questions

### Q1. What makes an API RESTful?

It models the system as resources with stable URLs, and it uses standard HTTP methods and status codes to act on them. Each request carries everything the server needs, so the server keeps no client session in memory. Responses say whether they can be cached.

In the original definition by Roy Fielding there is one more rule, hypermedia: responses contain links that tell the client what it can do next. Most APIs that people call REST skip this, and that is usually fine for a mobile app with fixed screens.

What I care about in practice is predictability. Someone who has used one endpoint can guess the next one, and proxies, caches and monitoring understand the traffic without special code.

### Q2. What is the difference between safe and idempotent?

Safe means the request only reads. `GET` and `HEAD` are safe. Idempotent means that repeating the request has the same intended effect as sending it once. `PUT` and `DELETE` are idempotent but not safe, because they do change data.

The practical reason is retries. When a phone loses signal after sending a request, it doesn't know if the server got it. For an idempotent method it can send it again. For a `POST` it can't, unless the API supports an idempotency key.

A detail people miss: the response may differ. The second `DELETE` can return `404`. The state of the server is the same, and that is what counts.

### Q3. When do you use PUT, PATCH and POST?

`PUT` replaces the whole resource at a URL the client knows. If I leave out a field, I am saying it should be gone or reset. `PATCH` changes only the fields I send. `POST` creates something when the server picks the URL, or starts an action.

For mobile apps I prefer `PATCH` for edits. An old app version doesn't know about new fields. If it sends a full `PUT`, it can wipe data that a newer version wrote.

`PATCH` needs one clear rule: the difference between "field missing" (don't touch it) and "field is null" (clear it). Setting values is naturally repeatable. "Add 1 to quantity" is not, so for that I would send the target value or use an idempotency key.

### Q4. How do you choose between 400, 409 and 422?

`400` means I could not even read the request, for example broken JSON. `422` means I read it, but the content breaks a rule that needs no other data, such as a negative quantity. `409` means the request is valid by itself but conflicts with the current state, such as cancelling an order that has shipped or registering an email that exists.

FastAPI returns `422` for all validation errors, including broken JSON, and I normally keep that default.

Being consistent matters more than the exact choice. The client needs to know whether to fix the input or reload the state. I put a stable `code` in the body for the exact reason, because there are far more reasons than status codes.

### Q5. What is the difference between 401 and 403, and when would you return 404 instead?

`401` means the server doesn't know who is calling: no token, or an expired one. The app should refresh the token or show the login screen. `403` means the identity is fine but the permission is missing. Refreshing changes nothing.

I return `404` when even the existence of the thing is private. If user A asks for user B's order, `403` confirms that order 43 exists. With ids that count up, someone could learn how many orders we have. `404` gives away nothing.

I would use `403` when the user can already see the resource but not do this action, for example a member who can read a project but can't delete it. There an honest message is more helpful.

### Q6. How does an ETag work, and what does it save?

An ETag is a label for one version of a response. The server sends it with the body. Next time the client sends it in `If-None-Match`. If the label still matches, the server replies `304` with no body and the client uses its copy.

It always saves download size, and on a phone also battery and parsing. It does not save the round trip, because the client still asks. To skip even that, use `max-age`.

It saves server work only if the ETag is cheap. If I load everything, build JSON and hash it, I did the full work and saved only bandwidth. So I prefer a `version` or `updated_at` column that one small query can read.

### Q7. What is wrong with this code?

```python
@app.get("/orders/{order_id}/cancel")
def cancel_order(order_id: int):
    order = orders.get(order_id)
    if order is None:
        return {"success": False, "error": "not found"}
    order["status"] = "cancelled"
    return {"success": True}
```

Three things. First, a `GET` changes state. Any prefetch, crawler or automatic retry can cancel an order. It should be `POST /orders/{id}/cancellation`, or a `PATCH` of the status.

Second, "not found" comes back as `200`. Dashboards show no errors and the app must read the body to notice. It should be a `404` with the common error format.

Third, there are no rules. It cancels an order that already shipped, and it never checks that the order belongs to the caller. I would return `409` when the state doesn't allow it, and `404` when it is someone else's order.

If the order is already cancelled, I would return success again. That makes the call safe to retry.

### Q8. How would you design error responses for an app with many clients?

One shape everywhere, including errors from validation, authentication and unexpected crashes. I would use Problem Details, RFC 9457: `type`, `title`, `status`, `detail`, `instance`, plus our own `code`, a request id and a list of field errors for forms.

The contract is `code`. It is documented, it never changes, and the app maps it to its own translated text. The app must not match on `detail`, because that is a sentence for people.

I also think about what must not be there: stack traces, SQL and internal host names. Those go to the logs under the same request id. When a user sends a screenshot with that id, we can find the exact request.

Last, unknown codes must be safe. An old app version shows a general message when it gets a code it has never seen.

### Q9. How do you make a POST safe to retry?

The client creates a random id, usually a UUID, when the user taps the button. It sends that id in an `Idempotency-Key` header, and sends the same id on each retry.

The server saves the key together with the result, in the same database transaction as the order itself, with a unique constraint on user and key. If the key comes again, it returns the saved response and does nothing else.

The details that show experience: the unique constraint handles two copies arriving at the same moment. The same key with a different body is an error, usually `422`. Keys expire, for example after 24 hours. And the client must save the key before it sends, so that it survives an app restart.

An alternative is `PUT /orders/{client-made-uuid}`. The URL itself is then the key.

### Q10. An endpoint returns data for a mobile home screen in 7 calls. How do you improve it?

First I would measure. Over HTTP/2, seven parallel calls cost about the same latency as one. Seven calls where each needs the result of the one before is the real problem, because each adds a full round trip, often 100 ms or more on mobile.

Then I have a few options. The smallest is to let one endpoint include related data: `GET /orders?include=items,driver`. The next is a screen endpoint, `GET /home`, that collects the data on the server, where the services are a millisecond away. If iOS, Android and web need very different things, I would look at a BFF or GraphQL.

The trade-off of a screen endpoint is coupling: the API now follows the UI. One slow part can also delay the whole screen. I would set a timeout for each part, return the parts that worked, and mark the others as missing.

### Q11. REST, GraphQL or gRPC: how do you choose for a new product?

I start with REST. It is simple, easy to debug, cacheable and every client has support for it. With OpenAPI I also get generated Swift, Kotlin or Dart clients.

I choose GraphQL when there are many different clients or screens over the same connected data, and teams wait on each other for new fields. I must then pay for it: limits on query depth and cost, batching to avoid N+1 queries, permission checks per field, and a different approach to caching, since most calls are `POST` to one URL.

I choose gRPC between internal services that need low latency, streaming or strict contracts in several languages. Browsers can't use it directly without a proxy layer.

A team of five with one app gets very little from GraphQL.

### Q12. You must rename a field that old app versions still read. What do you do?

I don't rename it. I add the new field and keep the old one, both filled from the same source. New app versions read the new field. The OpenAPI schema marks the old one as deprecated.

Then I measure. Each request carries the app version, so I can see how much traffic still comes from versions that need the old field. When it is small enough, we decide with product: a forced update for those versions, or keep the field longer. Often keeping one extra field costs almost nothing.

I would create a `/v2` only if both meanings can't live in one response. It means two versions to test, secure and fix for years.

> [!SENIOR]
> The point to make: the cost of a breaking change is paid by people who can't update quickly. Agree on a support window with product, watch real usage by version, and add a contract check to CI that fails when a field disappears from the OpenAPI schema.

### Q13. Users sometimes see old data after they save a change. Walk me through how you investigate.

I would find which layer gives the old copy. From the outside in: the app's own cache, the CDN, a server cache such as Redis, and a database read replica.

The headers tell a lot. I repeat the request with `curl -i` and look at `Age`, `Cache-Control`, `ETag` and the CDN's hit or miss header. If the CDN returns a hit on user data, the `Cache-Control` is wrong. If the response is fresh with `curl` but old in the app, it is the client cache, usually a missing `Cache-Control` where the client guessed.

If the server itself returns old data, I check whether the write goes to the primary and the read to a replica a few hundred milliseconds behind.

The fixes match the layer: `private, no-cache` with an ETag for user data, deleting the server cache key on write, and reading from the primary just after a write. A simple step that helps everywhere: the `PATCH` returns the full updated resource and the app stores that.

### Q14. After enabling gzip in Nginx, every update with If-Match fails with 412. Why?

A strong ETag promises that the bytes are identical. Compression changes the bytes, so when Nginx compresses a response on the fly it turns `"v8"` into the weak form `W/"v8"`. A weak tag says "same meaning, maybe not the same bytes".

The client sends back what it got: `If-Match: W/"v8"`. The standard says `If-Match` must use the strong comparison, and a weak tag never matches there. My own code comparing strings also fails, because `W/"v8"` is not equal to `"v8"`. `If-None-Match` uses the weak comparison, so reads with a correct implementation still work. That is why only writes broke.

I would fix it by not mixing the two jobs. I put the version in the body as a normal field, and the client sends it back with the update. The ETag stays for caching. If the header must stay, I can accept the weak form on purpose, since my tag is a version number and not a hash of bytes, and document that choice.

> [!SENIOR]
> A senior answer explains why reads kept working, and prefers a version field in the body for concurrency because it survives every proxy, CDN and client library.

## Problem solving

### Problem 1: Design the API for a food-order screen

An app shows an order: its items, its live status and the driver. The user can change the delivery note until the food is picked up, cancel until it is cooked, and tip after delivery. Networks are bad. Design the endpoints and the important responses.

#### Solution

Start from resources, then add the actions as resources too:

| Need | Request | Main responses |
| --- | --- | --- |
| Load the screen | `GET /orders/42?include=items,driver` | `200` with ETag, `304`, `404` |
| Change the note | `PATCH /orders/42` with `note` and `version` | `200`, `409` |
| Cancel | `POST /orders/42/cancellation` | `201`, `409 too_late` |
| Tip | `POST /orders/42/tips` with `Idempotency-Key` | `201`, `409`, `422` |

Reasons to say out loud:

- The response includes `"allowed_actions": ["edit_note", "cancel"]`. The app shows buttons from it, so the rule lives in one place. The server still checks again on each call, because the state can change between reading and tapping.
- A tip moves money, so it needs an idempotency key. A repeated cancellation returns the same result, so it needs none.
- The note edit sends the `version` it was based on. If the driver picked up the food in between, the answer is `409` with a `code`, and the app reloads.
- Status is polled with an ETag, so most answers are an empty `304`. If the screen needs updates every second, move to server-sent events or push.

### Problem 2: Write a correct If-None-Match check

Write `matches(if_none_match, etag)` for `GET`. It must handle a missing header, `*`, a list of tags and weak tags. Tags may contain commas inside the quotes.

#### Solution

`If-None-Match` uses weak comparison: ignore the `W/` prefix on both sides and compare the rest. A regular expression finds each quoted tag, so a comma inside the quotes does no harm:

```python
import re

TAG = re.compile(r'(?:W/)?("[^"]*")')


def matches(if_none_match: str | None, etag: str) -> bool:
    if if_none_match is None:
        return False
    if if_none_match.strip() == "*":
        return True
    return etag.removeprefix("W/") in TAG.findall(if_none_match)


print(matches(None, '"v8"'))               # -> False
print(matches('"v7", W/"v8"', '"v8"'))     # -> True
print(matches('"a,b"', 'W/"a,b"'))         # -> True
print(matches('"v80"', '"v8"'))            # -> False
print(matches("*", '"v8"'))                # -> True
```

`findall` returns only the group in brackets, which is the tag without `W/`. The simple shortcut `etag in if_none_match` looks right but fails for a stored weak tag: `W/"v8"` is not inside the text `"v8"`.

## Recap

- HTTP is stateless: each request carries all the server needs, so any worker can answer it.
- Safe means read only. Idempotent means a repeat has the same effect. This decides what may be retried.
- A status code tells the client what to do next: refresh, fix the input, reload, or wait.
- `max-age` skips the request. An ETag with `304` skips only the body.
- `If-Match` or a version field stops two clients from overwriting each other.
- Name resources with plural nouns, and model actions such as refunds as resources.
- Use one error format (RFC 9457) with a stable `code` that clients branch on.
- Mobile rule: only add, never rename or remove, and page every list from day one.
- REST is the default. GraphQL and gRPC solve specific problems and bring their own costs.
