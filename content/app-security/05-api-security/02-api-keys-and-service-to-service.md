---
title: API Keys and Service-to-Service Calls
summary: "How one program proves to another who it is: keys that can be found and replaced, signed requests that can't be replayed, mutual TLS, and short-lived identities instead of shared secrets."
level: senior
tags: [api-keys, hmac, mtls, workload-identity, zero-trust, api-security]
checked: 2026-12-27
---

## Overview

A stranger writes to a clinic's support address:

```text
I found this in a public notebook. Is it yours?
  headers = {"X-Key": "9f2c61d0b7e84a35"}
```

The team hashes the value and finds a row in its table. So the key is real. This is the row:

```text
id  digest          created     owner  scopes  last_used
23  186a7910d6...   2024-03-11  NULL   NULL    NULL
```

Now somebody has to decide. If they switch it off, which laboratory stops sending results tonight? If they leave it on, what can the stranger do with it? Nothing in the system answers either question. The key was stored correctly, as a hash, and it's still a bad key.

This page is about programs that call programs: a partner's server, a nightly job, one of your services calling another. There is no person who can type a password or press "allow". The caller needs another way to prove who it is, and you need to know **what it may do, how to replace it, and how to notice when somebody else uses it**.

Interviewers like this area because many candidates stop at "we use an API key" and "that service is internal". They ask how you store keys, how you change one without an outage, what a signature adds, what mutual TLS proves, and why a private network isn't an answer.

## How it works under the hood

### Four ways to prove who is calling

| Way | What travels | If someone copies one request |
| --- | --- | --- |
| API key | The secret itself | They can do everything the key can |
| Signed request | A signature made with the secret | They can repeat that request, unless you stop it |
| Mutual TLS | Proof of a private key | Nothing to reuse |
| Workload token | A signed note, valid for minutes | They have it until it expires |

An **API key** suits partners: easy to explain, works with `curl`. **Signing** suits money and callbacks. The last two suit your own services, where you control both sides.

None of them belongs in a mobile app or a web page. Whatever you ship to a phone can be read by its owner, so a phone uses the person's login, and your server holds the keys.

### A key that helps you later

A good key looks like this:

```text
clinic_test_3225da264d50_MjFqba7kz-E_r_o7W7vgahbgaupfR-8GC26B6anSGEg
|      |    |            |
|      |    key id       secret: 32 random bytes
|      test or live
whose API
```

- **The prefix** makes the key searchable. A secret scanner can recognise it in a repository or a log. `9f2c61d0b7e84a35` looks like any other number.
- **test or live** stops the test key in production and the other way round.
- **The key id** isn't secret. It goes into logs, dashboards and support mails: "your key `3225da264d50` failed".
- **The secret** is long and random, from the system's secure generator. No person ever chooses it.

In your table: key id, hash of the secret, owner with a contact, scopes, created, expires, **last used**. Show the full key once and never again.

**Why a fast hash is fine here.** Passwords need a slow hash such as argon2id, because people choose guessable ones. A secret with 256 random bits can't be guessed at any speed, so plain SHA-256 is enough. A slow hash would only cost you CPU on every request.

### Signing: prove it without sending it

An **HMAC** is a hash that needs a secret: same text and same secret give the same result, and without the secret nobody can make it. The caller signs the request and sends the signature. The secret itself never travels, so it can't leak from a proxy log.

What you sign decides what you protect. Everything outside the signature can be changed:

| In the signature | Without it |
| --- | --- |
| Method and full path with query | A signed read becomes a delete |
| Hash of the body | The amount can be changed |
| Time | A request from last year still works |
| Nonce (a one-time value) | The same request works twice today |
| Key id | Trouble when you change keys |

**Replay** means sending a real, signed request again. The time limits it to a few minutes. The nonce, stored until that window has passed, closes the rest.

You don't have to invent the format. AWS signs its API calls in a similar way (Signature Version 4, with a time but no nonce), and RFC 9421 describes HTTP Message Signatures for everybody, with `created`, `expires` and `nonce` as parameters. It covers the body through a `Content-Digest` header, which you must include in the signature.

### Mutual TLS: both sides show a certificate

In normal TLS, only the server proves its name. In **mutual TLS** (mTLS), the client shows a certificate too, and proves that it holds the matching private key. The key never leaves the caller. A copied log line or a recorded request is worth nothing.

It answers **who**, and only that. If your internal authority signs certificates for 60 services, all 60 pass the handshake. Whether the newsletter service may create refunds is a second question, and your code or proxy must ask it.

The work is in the certificates: each service needs one, and it should live for hours or days and be renewed by a machine. That's why most teams let a service mesh or a small agent beside each service do it.

### Workload identity: no secret to keep

Every stored secret has the same problem: somebody must put it there, and it can be copied. **Workload identity** turns this round. The platform already knows which program it started, so the platform vouches for it.

```mermaid
sequenceDiagram
  participant O as Orders
  participant P as Platform
  participant B as Billing
  O->>P: Token for billing?
  P-->>O: Signed, 10 min
  O->>B: Refund and token
  B->>B: Check token
  B->>B: Orders may refund?
  B-->>O: 201 Created
```

Kubernetes does this with service account tokens, clouds do it with roles, and **SPIFFE** is an open standard for the names, such as `spiffe://shop.example/orders`. The token is short, and there's nothing to rotate by hand.

The field to look at is the **audience**: for whom the token was made. Without that check, every service you call can take your token and use it against the others.

### Inside isn't safe

"It's only reachable from our network" is a statement about cables. An attacker inside that network needs just one weak service: a link preview that can be sent to any address, a forgotten test server, a stolen laptop with VPN.

**Zero trust** is the opposite rule: the network gives no rights. Each call proves who it is, and the receiver decides. In practice you need three answers for each internal route:

1. **Which service is calling?** mTLS or a workload token.
2. **May this service do this?** A list per route, closed by default.
3. **For which user?** The user's own token or a signed one made from it, never a plain header.

The third one is often missing. If `orders` sends `X-User-Id: 81` and `billing` believes it, everybody who can reach `billing` is every user.

> [!SENIOR]
> Name the **confused deputy**: a service with strong rights that acts for a caller with weak ones. Billing sees "orders is asking", and orders may read all invoices. So a bug in orders opens all invoices. Passing the user's identity along lets billing check both.

> **Coming from mobile or backend:** you know this from apps. An exported Android component that trusts any caller because "only our app uses it" has the same fault as an internal API without a login.

## Code examples

### Issue and check a key

```python
import hashlib
import hmac
import secrets
import time

KEYS: dict[str, dict] = {}  # in real life: a table, key id is the primary key


def digest(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


def issue(owner: str, scopes: set[str], days: int = 90) -> str:
    key_id = secrets.token_hex(6)
    secret = secrets.token_urlsafe(32)  # 256 random bits
    KEYS[key_id] = {
        "owner": owner, "scopes": scopes, "digest": digest(secret),
        "expires": time.time() + days * 86_400, "last_used": None,
    }
    return f"clinic_test_{key_id}_{secret}"  # shown once, never stored
```

The check finds the row by key id, then compares hashes in constant time. A wrong key gives `401`, a good key without the right gives `403`:

```python
def check(key: str, scope: str) -> tuple[int, str]:
    parts = key.split("_", 3)
    row = KEYS.get(parts[2]) if len(parts) == 4 else None
    stored = row["digest"] if row else digest("")
    if not hmac.compare_digest(stored, digest(parts[-1])) or row is None:
        return 401, "unknown key"
    if time.time() > row["expires"]:
        return 401, "expired key"
    row["last_used"] = time.time()
    if scope not in row["scopes"]:
        return 403, f"key {parts[2]} lacks {scope}"
    return 200, row["owner"]


key = issue("lab-north", {"results:write"})
print(check(key, "results:write"))
print(check(key, "patients:read"))
print(check(key[:-1] + "x", "results:write"))
```

```text
(200, 'lab-north')
(403, 'key 3225da264d50 lacks patients:read')
(401, 'unknown key')
```

In a real table, write `last_used` at most once a minute per key, or a busy partner turns every read into a write.

Because the format is fixed, one rule for a secret scanner such as Gitleaks finds each key that lands in a repository:

```toml
[[rules]]
id = "clinic-api-key"
regex = '''clinic_(live|test)_[0-9a-f]{12}_[A-Za-z0-9_-]{43}'''
keywords = ["clinic_"]
```

For the old `9f2c61d0b7e84a35` you can't write such a rule. Gitleaks finds it only by luck, when a word like "key" stands next to it.

### Sign and verify a request

Both sides build the same text, one value on each line, and sign it:

```python
import hashlib
import hmac
import os
import time

import redis

SECRETS = {"lab-north-2": b"32-random-bytes-from-the-vault.."}
nonces = redis.Redis.from_url(os.environ["REDIS_URL"])


def signature(secret: bytes, key_id: str, method: str, target: str,
              sent_at: str, nonce: str, body: bytes) -> str:
    lines = [key_id, method, target, sent_at, nonce,
             hashlib.sha256(body).hexdigest()]
    return hmac.new(secret, "\n".join(lines).encode(), hashlib.sha256).hexdigest()
```

The separator matters. If you only glue the parts together, `/orders/1` with body `2{}` and `/orders/12` with body `{}` give the same text, and so the same signature.

Now the server's side. The order of the checks is part of the design:

```python
def verify(method: str, target: str, headers: dict[str, str], body: bytes) -> str:
    key_id, sent_at = headers["x-key-id"], headers["x-sent-at"]
    nonce, given = headers["x-nonce"], headers["x-signature"]
    if (secret := SECRETS.get(key_id)) is None:
        return "401 unknown key"
    if not sent_at.isdecimal() or abs(time.time() - int(sent_at)) > 300:
        return "401 clock"
    expected = signature(secret, key_id, method, target, sent_at, nonce, body)
    if not hmac.compare_digest(expected.encode(), given.encode()):
        return "401 signature"
    if not nonces.set(f"nonce:{key_id}:{nonce}", 1, nx=True, ex=660):
        return "401 replay"
    return "200"
```

A good request, the same one again, one with another path, one with another value in the body, and one signed an hour ago:

```text
first       200
same again  401 replay
other path  401 signature
other body  401 signature
an hour old 401 clock
```

The nonce is stored **after** the signature is right. Otherwise anyone could fill your Redis with invented nonces. It lives for 660 seconds, because a clock may be 300 seconds wrong in both directions.

A client that retries after a timeout must sign again with a new nonce. An idempotency key in the body then prevents a second payment. The nonce stops a stranger, the idempotency key stops your own retry.

### Mutual TLS, with the second question

A small Go service. The TLS part accepts only certificates from our own authority:

```go
callers := x509.NewCertPool()
callers.AppendCertsFromPEM(pem) // our own CA, not the public ones
server := &http.Server{
	Addr:    "127.0.0.1:46443",
	Handler: onlyAllowed(refunds),
	TLSConfig: &tls.Config{
		ClientAuth: tls.RequireAndVerifyClientCert,
		ClientCAs:  callers,
		MinVersion: tls.VersionTLS13,
	},
}
log.Fatal(server.ListenAndServeTLS("billing.pem", "billing.key"))
```

And `onlyAllowed` reads the caller's name from the certificate and compares it with a list:

```go
var allowed = map[string]string{ // everything else is refused
	"POST /refunds": "spiffe://shop.example/orders",
}

func onlyAllowed(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		caller := ""
		if uris := r.TLS.PeerCertificates[0].URIs; len(uris) == 1 {
			caller = uris[0].String()
		}
		want, ok := allowed[r.Method+" "+r.URL.Path]
		if !ok || caller != want {
			log.Printf("refused %q for %s %s", caller, r.Method, r.URL.Path)
			http.Error(w, "not allowed", http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}
```

I called it with `curl` without a certificate, then as the newsletter service, then as orders. All three trust the same authority:

```text
none        tlsv13 alert certificate required
newsletter  403 not allowed
orders      200 refund accepted
```

Without `onlyAllowed`, the newsletter service could have created refunds.

### A token for one receiver

In Kubernetes, a pod can ask for a token with an audience. The kubelet writes it to a file and renews it:

```yaml
volumes:
  - name: billing-token
    projected:
      sources:
        - serviceAccountToken:
            path: token
            audience: billing
            expirationSeconds: 600
```

Billing checks who signed it, for whom, and until when. The result is a name such as `system:serviceaccount:shop:orders`:

```python
def caller(token: str) -> str:
    claims = jwt.decode(
        token, platform_public_key, algorithms=["RS256"],
        audience="billing", issuer="https://identity.shop.example",
        options={"require": ["exp", "sub", "aud", "iss"]},
    )
    return claims["sub"]
```

A token that orders got for the newsletter service fails here with `InvalidAudienceError: Audience doesn't match`. So a hacked newsletter service can't use the tokens it receives to reach billing.

## Pitfalls and interview traps

> [!TRAP]
> **"We hash the keys, so we're fine."** Hashing protects you when the table leaks. It does nothing when a customer publishes the key. For that you need an owner, scopes, an expiry and a last-used time.

> [!TRAP]
> **Signing only the body.** The signature stays valid for every path and forever. Sign method, full target, time, nonce and body hash.

> [!TRAP]
> **Trusting `X-User-Id` or `X-Internal: true`.** A header is text. If the gateway sets it, the service must be sure that the call came through the gateway, and the gateway must delete what the client sent.

> [!TRAP]
> **A key in the query string.** `?api_key=...` is written to every access log, proxy and browser history on the way. Use the `Authorization` header.

## Interview questions

### Q1. What is an API key, and how is it different from a user's access token?

An API key identifies a **program or a customer**, not a person. It's a long random string that a partner's server sends with each request. It lives for months, and somebody creates it on purpose in a dashboard.

An access token comes out of a login. It stands for a user, or for a user in one app, has narrow scopes and lives for minutes.

So I use keys for server-to-server calls from customers, where simplicity counts. I don't use them to sign in people, and never inside a mobile app, because everybody can read them there.

The weakness is that a key is a **bearer** secret: who has it, can use it. I reduce the damage with scopes, an expiry, separate keys for test and live, and optionally a list of allowed addresses. For high-value calls I ask for a signed request instead.

### Q2. How do you store API keys in the database, and why not with bcrypt?

I store a key id in plain text and the SHA-256 hash of the secret. The customer sees the full key once.

A slow hash like bcrypt or argon2id exists because people choose weak passwords, and an attacker with the table can try billions of guesses. My secret has 256 random bits from the system's generator. Nobody can guess it, even with a fast hash. A slow one would add maybe 50 to 100 ms of CPU to **every** API call and become an easy way to overload me.

The key id gives me a direct lookup by primary key. Then I compare the two hashes in constant time.

I also store owner, scopes, expiry and last use. In an incident those fields matter more than the hash.

### Q3. How do you change a partner's API key without an outage?

With an overlap. Each customer can have **two** active keys.

They create the second one in the dashboard, put it in their system and deploy when they want. The table shows `last_used` for both, so everyone can see when the old one goes quiet. Then the old key is switched off, and deleted a week later.

What fails is "we'll change it on Monday at 10". One of the partner's servers always keeps the old value.

For keys with an expiry, I send a mail 30, 7 and 1 day before, to a team address and not to one person who has left.

If the key has leaked, the order is different. Then speed comes first, and I call the partner while I limit the key.

### Q4. What is wrong with this check?

```python
@app.post("/refunds/{order_id}")
async def refund(order_id: int, request: Request):
    body = await request.body()
    mine = hmac.new(SECRET, body, "sha256").hexdigest()
    if request.headers["x-signature"] == mine:
        return create_refund(order_id, await request.json())
    raise HTTPException(401)
```

The signature covers only the body. The order number is in the path, so one signed refund of 50 euros works for **any** order: change the number, keep the body and the signature.

There's no time and no nonce, so the same request also works again tomorrow.

The comparison with `==` can stop at the first different character. That leaks a little timing information, so I use `hmac.compare_digest`.

And there's one global `SECRET` for all partners. I can't tell who called, and I can't replace it for one of them.

I'd sign key id, method, full path with query, time, nonce and the body's hash, each on its own line.

### Q5. When do you choose a signed request over a bearer key, and when mutual TLS?

I ask who can see the request on its way and who controls the clients.

A **bearer key** is fine for a normal partner API over TLS. Its risk is copies: logs, screenshots, a proxy that ends TLS.

A **signature** helps when a copy must be useless: payments, webhooks, or calls that pass through several companies. The secret never travels, and the content can't be changed. The price is that both sides must build exactly the same text.

**Mutual TLS** is the strongest of the three for "who is it", and no code signs anything. But certificates must be issued and renewed, and a load balancer in front may end the connection. It's my choice between my own services, where a platform does the renewal, and for banks that demand it.

They combine: mTLS for the caller, and a token for the user.

### Q6. What does mutual TLS prove, and what doesn't it prove?

It proves that the other side holds the private key of a certificate from an authority I trust, and nobody can read or change the data on the way. Because the key never travels, there's nothing to copy from a log.

It doesn't prove that the caller **may** do this. All my services have certificates from the same authority. So after the handshake I read the name in the certificate and check it against a list for this route.

It also says nothing about the user behind the call, or whether the service itself was taken over. A hacked service still has its valid key.

And it ends where TLS ends. If a load balancer does the handshake, my app sees only a header with the client's name. Then the app must accept calls from that balancer alone, and the balancer must remove such a header when a client sends it.

### Q7. What is workload identity, and what problem does it solve?

It replaces the stored secret with the platform's own knowledge. Kubernetes or the cloud started my service, so it can sign a short statement: "this is `orders`, for `billing`, valid for ten minutes".

It solves the **first secret** problem. With a vault, my service still needs a secret to open the vault. With workload identity, the proof comes from where the program runs, and there's nothing in a file, a variable or a repository.

The receiver checks signature, issuer, expiry and above all the **audience**. Without the audience, each service that receives my token could use it against another one.

What stays: whoever runs code inside my pod can ask for the token too. So rights are narrow, and every service has its own identity.

### Q8. A colleague says the service needs no login because it is internal. What do you answer?

I'd ask what it does. If it can create refunds or read customers, then "internal" means that any single weak program in our network can do that too.

Attackers rarely stay where they come in. A feature that fetches links can be pointed at an internal address. A forgotten test server or a laptop on the VPN is enough. Then the only question is whether the next door is open.

I wouldn't win this with a principle, so I make it cheap. The platform gives each service an identity, and a small library or the mesh checks it. The team writes one line for each route: who may call.

I'd start with the routes that move money or return personal data, first logging unknown callers and then refusing them. A private network stays as an extra layer.

### Q9. How should a service pass on the user's identity when it calls another service?

Not as a plain header like `X-User-Id`, because every caller could write any number there.

There are two good ways. If both services accept the same audience, I forward the user's token, and the second service checks it itself. It's simple, but the token becomes powerful, because every service that sees it can use it everywhere.

Better is **token exchange** (RFC 8693): the first service gives the user's token to the identity server and gets a new one for the next service only, with fewer rights and a short life. It can hold both names: the user and the service that acts for them.

The receiver checks both. May `orders` call this route, and may user 81 see this invoice?

A background job has no live user. It gets its own identity with narrow rights, and we record who asked.

### Q10. A customer's live key for your API appears in a public repository. What do you do in the first hour?

The key id tells me who owns it, what it may do and when it was used. That's why I want those fields.

I look at the use since the commit: new addresses, unusual routes, more volume. If it looks bad or the scope is dangerous, I switch it off now and call the customer at once. If the use is normal and the scope is small, I limit it first, for example to the customer's known addresses, and agree on a time today to replace it. Leaving it active "until next week" isn't an option.

Deleting the commit doesn't help. Bots scan public repositories, and it stays in the history and in forks.

Then I check what was read, because that may be personal data with a duty to report.

Afterwards I improve the system: a scanner rule for our key format, reports from code hosts straight into our tool, and scopes that are small by default.

> [!SENIOR]
> Decide in advance who may switch off a customer's key at night, and write it into the contract. Otherwise the first hour goes into looking for permission.

### Q11. Thirty services share one internal secret in a header. How do you move to real identities without stopping anything?

One secret for thirty means that nobody knows who called, and that it can never be changed. I'd do it in steps that each bring something.

**See.** The services add their name to each call, and receivers log caller and route. After two weeks I have a map of who calls whom.

**Prove.** The platform gives each service a token or certificate. Receivers accept both the old secret and the new identity, and I count how many calls still use the old way.

**Decide.** From the map I write the list of allowed callers for each route. First it only logs what it would refuse, then it refuses. The risky services go first: money, customer data, admin functions.

**Remove.** When the counter of the old way is zero for a month, including the monthly jobs, the secret is deleted.

The migration needs an owner and an end date. The danger is stopping at 80%, because while the old secret works, the attacker uses that one.

## Problem solving

### Problem 1: One signature in fifty fails

A laboratory signs its requests as in the example above. About 2% fail with `401 signature`. All failing requests are searches such as `/results?name=Anna Maria`. The secret is right, and the clocks too. What is it, and how do you find it?

#### Solution

A space in a query string can be written as `%20` or as `+`. The client signs one form and its HTTP library sends the other. Or a proxy on the way decodes the path and writes it again.

So the two sides sign **different text for the same meaning**. The rule is to sign exactly the bytes that go over the wire: the server takes the raw target from the request line, before any framework decodes it, and the client signs the final URL that its library built.

To find it quickly, let the server write the text it signed into its own log, with the body only as a hash, and give partners a test route that sends the same text back. Compare the two line by line, and the difference is visible in a minute:

```text
partner:  GET  /results?name=Anna%20Maria
server:   GET  /results?name=Anna+Maria
```

Never put the expected **signature** in the answer or in the log. That would sign any request for whoever sees it.

### Problem 2: Close the internal door

`invoices` is reachable only inside the cluster. The gateway checks the user's token and calls it like this:

```http
GET /invoices/5512 HTTP/1.1
Host: invoices.internal
X-User-Id: 81
```

Another team runs a service in the same cluster that fetches pictures from links that users type. Which two problems meet here, and what do you change first?

#### Solution

The picture service can be made to send requests to an address of the attacker's choice (**SSRF**). If the attacker can also influence headers, or if some route doesn't need the header, `invoices` answers. Even without that, any program in the cluster can write `X-User-Id: 1` and read that person's invoices.

Changes, in this order:

1. **Today:** a network rule so that only the gateway can reach `invoices`. It's a layer that can be added without code.
2. **This week:** `invoices` checks the user's token itself. The header disappears, and a call without a valid token gets `401`.
3. **Next:** a service identity for the gateway, and a list: gateway may read invoices, picture service may call nothing inside.
4. **For the other team:** the picture service runs in its own network zone with no way to internal addresses.

Then prove it: a test in the pipeline calls `invoices` from another pod with an invented header and expects `401`.

## Recap

- A good key has a prefix, a key id, a long random secret, an owner, scopes, an expiry and a last-used time.
- A fast hash is right for a random secret. A slow hash is for passwords.
- Change keys with an overlap: two valid, watch the last use, then switch off the old one.
- A signature protects only what it covers: method, full target, time, nonce, body hash, with clear separators.
- Store the nonce after the signature is checked, and longer than the time window.
- Mutual TLS proves who is calling. A list per route decides what they may do.
- Workload identity removes the stored secret. Check the audience, or your token works everywhere.
- A private network is an extra layer. Internal routes still ask who is calling, whether they may, and for which user.
- Never believe a header with a user id. Pass a signed token made for the next service.
