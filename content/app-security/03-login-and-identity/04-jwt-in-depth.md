---
title: JWT in Depth
summary: "What a signature proves and what it doesn't, the exact order of checks, key rotation that logs nobody out, and the cases where a random string is the better token."
level: advanced
tags: [jwt, jwks, tokens, key-rotation, api-security]
checked: 2026-12-27
---

## Overview

The login service gets a new signing key at 14:02. Two minutes later the support chat fills up, and the pattern is strange: people who logged in a few minutes ago have no problem. Everybody who logs in **now** is thrown out at once.

```text
14:02:10  login       signing key "main" replaced
14:02:31  orders-api  401  InvalidSignatureError: Signature verification failed
14:02:44  orders-api  401  InvalidSignatureError: Signature verification failed
...
14:07:02  orders-api  200
```

At 14:07 it's over, and nobody has touched anything. The new key has the same name as the old one. The API kept its stored copy of "main" for five minutes and checked every new token against the wrong key. (Tokens from before 14:02 fail from now on, but the apps quietly fetch new ones.)

A **JWT** (JSON Web Token) is a small signed document. One system writes "this is user 8f3a2c, until 14:12, for the orders API" and signs it. Another system checks the signature with a key, with no call to a database.

That independence is the reason to use it, and the cause of its problems. The API must know which key to trust, what the document was meant for, and what to do when the content is no longer true.

Interviewers rarely stop at "what are the three parts". They ask what you check and in which order, what the `alg` attack was, how you change a key with no failed request, and how you take a token back.

## How it works under the hood

### What the signature proves

The token is `header.payload.signature`, each part in base64url, which is an encoding that anyone can reverse. Here are the first two parts of a real one, decoded:

```json
{"alg": "ES256", "kid": "2026-12", "typ": "at+jwt"}
```

```json
{
  "iss": "https://login.example.com",
  "aud": "https://api.example.com",
  "sub": "usr_8f3a2c",
  "client_id": "mobile-app",
  "scope": "orders:read",
  "iat": 1798372800,
  "exp": 1798373400
}
```

The statements in the payload are called **claims**. The signature covers the exact characters of the first two parts. Change one letter and it fails.

So a good signature proves one thing: somebody who holds the private key wrote this text. It does **not** prove:

- that the text was meant for you (that's `aud`, the audience),
- that it's still true (that's `exp`, and only roughly),
- that the sender is the person it names. Whoever holds a copy can send it. This is what **bearer token** means.

### Choosing an algorithm

With **HS256** the same secret signs and checks. Every service that can check a token can also create one, for any user. That's fine inside one service, and wrong across a company.

With the other algorithms the login service signs with a private key, and everybody else has only the public one. This is the same token of eight claims, signed in different ways with PyJWT on a small 4-core server:

| Algorithm | Whole token | Sign | Check |
| --- | --- | --- | --- |
| HS256 | 381 characters | 17 µs | 41 µs |
| RS256 (2048 bit) | 680 | 354 µs | 62 µs |
| ES256 | 424 | 36 µs | 109 µs |
| EdDSA (Ed25519) | 424 | 42 µs | 133 µs |

RSA is slow to sign, quick to check, and long. For an API that waits 20 ms for a database, none of these times matter.

**ES256 is a good default today.** It's short, every library has it, and phones can create such keys in hardware. RS256 is fine where a partner needs it.

> [!NOTE]
> RFC 9864 (October 2025) replaced the name `EdDSA` with `Ed25519`. PyJWT 2.15 knows only the old name, while `jose` for JavaScript knows both. Test both ends before you choose it.

### The checks, in order

The order matters, because everything in the token is the sender's text until the signature is checked.

```mermaid
flowchart TD
  A["Read header, still untrusted"] --> B{"alg and typ on my list?"}
  B -->|no| X["401"]
  B -->|yes| C{"kid in my key set?"}
  C -->|no| X
  C -->|yes| D{"Signature right?"}
  D -->|no| X
  D -->|yes| E{"iss, aud, exp right and present?"}
  E -->|no| X
  E -->|yes| F["Now read sub and scope"]
```

1. **`alg`**, the algorithm, compared with a fixed list in your code.
2. **`typ`**, the kind of token. Access tokens that follow RFC 9068 say `at+jwt`.
3. **`kid`**, the key id: only a name to look up in a key set that you already trust.
4. **The signature**, with that key.
5. **`iss`** is exactly your login service, **`aud`** is exactly this API, **`exp`** is in the future. All three must exist.
6. Only now the content: `sub`, `scope`, and then your own permission check on the object.

Allow a small difference between clocks, 30 to 60 seconds. More than that quietly makes every token live longer.

### Algorithm confusion

The header says how to check the token, and the header is written by the sender. That's a strange design, and early libraries obeyed it.

**The first form** is `"alg": "none"`: no signature, please believe me. Some libraries did. A later round of bugs came from checks that refused `none` but accepted `nOnE`.

**The second form** is smarter. The server checks ES256 tokens with a public key. An attacker takes that key, which is public, and uses its text as the **shared secret** for an HS256 token. A verifier that follows the header now runs HMAC with the same text, and it matches:

```python
alg = header["alg"]              # the sender decides
if alg == "ES256":
    check_ecdsa(token, PUBLIC_KEY)
elif alg == "HS256":
    check_hmac(token, PUBLIC_KEY)   # the "secret" is on our website
```

Both forms have the same fix. The algorithm belongs to the key, not to the message. Write the list in your code, or keep `alg` beside each key in your key set, and never have HMAC and public-key algorithms in one list.

### Key sets, and changing a key

The login service publishes its public keys as a **JWKS** (JSON Web Key Set) at an address such as `/.well-known/jwks.json`:

```json
{"keys": [
  {"kid": "2026-12", "kty": "EC", "crv": "P-256", "use": "sig",
   "alg": "ES256", "x": "JYG6EaJ5...", "y": "Fo_FwCaE..."}
]}
```

Every API downloads the set and keeps it for a while. The defaults are worth knowing (versions of December 2026):

| | PyJWT `PyJWKClient` | `jose` remote key set |
| --- | --- | --- |
| Keeps the set for | 5 minutes | 10 minutes |
| Unknown `kid` | Downloads again | Downloads again |
| But not within | 30 s of the last download | 30 s of the last download |

The 30-second pause protects the login service. Without it, anybody could send tokens with random `kid` values and make each one cost a download.

So a safe change has four steps, and two of them are waiting:

```mermaid
flowchart TD
  A["Publish new key beside the old"] --> B["Wait: longest cache time"]
  B --> C["Sign with the new key"]
  C --> D["Wait: longest token life"]
  D --> E["Remove the old key"]
```

The new key always gets a **new name**. A date or the key's thumbprint works well. Here are three plans run against a small key server, with times shrunk to 2 s of cache and 3 s of token life:

```text
same kid, swapped                    39 of 354 refused
new kid, all at once                 38 of 354 refused
publish, wait, sign, wait, remove     0 of 354 refused
```

The second line surprises people. A new name alone doesn't help, because tokens signed with the old key are still in use when that key disappears, and a cache may wait up to 30 seconds before it looks for the new one.

> [!SENIOR]
> A **leaked** key is the opposite case. You want the old tokens to fail, so you remove the old key at once and accept that every user has to refresh. But caches still trust it for their 5 or 10 minutes. Name that window, restart the services if it matters, and choose cache times with this day in mind.

### Taking a token back

A signed token is a statement about the past. If you block a user at 14:03, a token from 14:00 still says that all is well until 14:10.

There are four answers, from cheap to strict:

- **Short life.** 5 to 10 minutes, and accept the window. Right for most endpoints.
- **Ask for the few actions that matter.** Changing the bank account reads the user's state from the database. Reading the menu doesn't.
- **Push a small list.** Put the session id in the token as `sid`. When a session ends, send its id to all APIs, and each keeps it in memory for one token life. With 2,000 logouts an hour and 10-minute tokens, that's about 330 ids.
- **Look up every token.** The API asks the login service each time (**introspection**, RFC 7662). Correct to the second, and the login service is now in the path of every request. If a product needs this everywhere, it doesn't need a JWT.

### When a random string is better

A JWT earns its place when **several services**, or services that shouldn't call each other, must check the same login.

For one backend with one database, a random session id is shorter, has no algorithm to get wrong, and ends when you delete a row.

A mix is common at scale. The app holds a random token, the gateway exchanges it for a short JWT, and only internal services see the JWT. Logout then works at the gateway.

> [!NOTE]
> **Coming from mobile or backend:** an app should treat its access token as an opaque string, even if it can decode it. The API's answers and `expires_in` from the login response are the contract. The content is a private matter between the login service and the API.

## In practice

### A verifier that refuses the right things

One function, used by every endpoint. The list of required claims and the fixed algorithm are the important lines:

```python
import jwt
from jwt import PyJWKClient

ISSUER = "https://login.example.com"
AUDIENCE = "https://api.example.com"

keys = PyJWKClient(f"{ISSUER}/.well-known/jwks.json", timeout=3)


def verify_access_token(token: str) -> dict:
    header = jwt.get_unverified_header(token)
    if str(header.get("typ")).lower() not in ("at+jwt", "application/at+jwt"):
        raise jwt.InvalidTokenError("not an access token")
    key = keys.get_signing_key(header.get("kid", ""))
    return jwt.decode(
        token,
        key,
        algorithms=["ES256"],
        issuer=ISSUER,
        audience=AUDIENCE,
        leeway=30,
        options={
            "require": ["exp", "iat", "iss", "aud", "sub", "client_id"],
            "strict_aud": True,
        },
    )
```

`strict_aud` accepts exactly one audience as plain text. A token that's good for five APIs can be replayed by any one of them against the other four.

### Test it with tokens that must fail

A verifier that says yes to a good token proves nothing. Keep a table of bad tokens as a test and run it against **every** service. This is the output for the function above:

```text
good                   ok usr_8f3a2c
changed sub            InvalidSignatureError: Signature verification failed
other key, same kid    InvalidSignatureError: Signature verification failed
unknown kid            PyJWKClientError: Unable to find a signing key ...
alg none               InvalidAlgorithmError: The specified alg value is ...
HS256 with public key  InvalidAlgorithmError: The specified alg value is ...
ID token               InvalidTokenError: not an access token
other API              InvalidAudienceError: Audience doesn't match (strict)
two audiences          InvalidAudienceError: Invalid claim format in token ...
other issuer           InvalidIssuerError: Invalid issuer
expired                ExpiredSignatureError: Signature has expired
no exp                 MissingRequiredClaimError: Token is missing the "exp" ...
```

Remove a check from the function, and a line should turn to `ok`. If none does, either a case is missing or two checks cover the same door. Here, the ID token is stopped by `typ` and by `aud`, which is what you want.

### Bad token or broken key server

`PyJWKClientError` is not a subclass of `InvalidTokenError`. Code that catches only the second one answers `500` for an unknown `kid`. The opposite mistake is worse: answering `401` when the key server is down makes every app throw away a good login.

```python
import json
from jwt.exceptions import PyJWKClientConnectionError


def authenticate(token: str) -> dict:
    try:
        return verify_access_token(token)
    except (PyJWKClientConnectionError, json.JSONDecodeError) as error:
        raise ServiceUnavailable("cannot reach key server") from error  # 503
    except jwt.PyJWTError as error:
        log.info("token refused: %s", type(error).__name__)
        raise Unauthorized("invalid token") from None                   # 401
```

`JSONDecodeError` is what you get when a proxy answers for the key server with an HTML page. The log gets the reason, the client gets one general message, and the token itself goes to neither.

### The same in TypeScript

`jose` has all checks in one call, with the key set as a function:

```typescript
import { createRemoteJWKSet, jwtVerify } from "jose";

const ISSUER = "https://login.example.com";
const keys = createRemoteJWKSet(new URL(`${ISSUER}/.well-known/jwks.json`));

export async function verifyAccessToken(token: string) {
  const { payload } = await jwtVerify(token, keys, {
    algorithms: ["ES256"],
    issuer: ISSUER,
    audience: "https://api.example.com",
    typ: "at+jwt",
    clockTolerance: 30,
    requiredClaims: ["exp", "iat", "sub", "client_id"],
  });
  return payload;
}
```

Create `keys` once, at start. Inside the request handler it would download the set for every call.

## Pitfalls and interview traps

> [!TRAP]
> **"The token is encrypted, so we can put anything in it."** A normal JWT is signed. Anyone with a copy reads the payload in a second. Leave out names, emails, prices and internal notes.

> [!TRAP]
> **Decoding in place of verifying.** Most libraries have a `decode` that only splits and parses. It's for debugging. In a review, search for it by name, and for `verify_signature: False`.

> [!TRAP]
> **Following an address from the token.** The header may contain `jku` or `x5u`, addresses of keys. If the server downloads from there, the attacker brings their own key and also makes your server call any address they like. Ignore both. Treat `kid` as text from a stranger: a dictionary lookup, never a file path or part of a query.

> [!TRAP]
> **Accepting an ID token at the API.** It has a good signature from the right issuer. It was made for the app, as proof of a login, and never for the API. `aud` and `typ` tell them apart.

> [!TRAP]
> **Reusing one key for everything.** Session tokens, email confirmation links and partner tokens signed with the same key can be swapped for each other. Give each kind its own `typ` and audience, and better its own key. The same goes for staging and production: with a shared key, any test account is a real login.

> [!TRAP]
> **A readable HS256 secret.** `shop-secret-2026` can be guessed offline from one single token, with no request to your server. Use at least 32 random bytes from a generator.

## Interview questions

### Q1. What does the signature of a JWT prove, and what does it not prove?

It proves that somebody with the signing key wrote exactly this header and payload, and that nobody has changed them since.

It doesn't prove that the token was meant for my API. That's the audience claim. It doesn't prove that the content is still true, since it's a copy from the moment of issue. And it doesn't prove that the sender is the user. A JWT is a bearer token: whoever has it can use it.

It also hides nothing. The payload is base64url, so anyone can read it.

So before the signature I fix the algorithm and pick a key I trust, and after it I check issuer, audience and expiry. To tie the token to one device I need more, such as DPoP, where the client also signs each request with its own key.

### Q2. Walk me through how your API checks an incoming JWT.

First the header, which I treat as untrusted text. The algorithm must be on my fixed list, usually one entry. The type must be an access token, `at+jwt` if our login service sets it.

Then I use `kid` to find a key in a set that I downloaded from our own login service. An unknown id is a refusal, after one new download at most.

Then the signature. Then the claims: the issuer is exactly ours, the audience is exactly this API, the token hasn't expired with 30 seconds of tolerance. I require these claims to exist, because some libraries skip a check when the claim is missing.

After that I know who is calling. Whether this user may touch this order is a separate check in the query. A bad token gives a general `401`, and the exact reason goes to the log.

### Q3. When would you use HS256, and when a public key algorithm?

HS256 uses one shared secret, so everyone who can check a token can also create one. I use it when the same service signs and checks, such as a single backend that wants a small signed value.

As soon as a second service checks tokens, I use a key pair. The private key stays in the login service. If the image service is broken into, the attacker finds a public key and can't make themselves an admin.

My default is ES256. The signature is 86 characters against 342 for RSA with 2048 bits, and support is everywhere.

If I do use HS256, the secret is 32 random bytes. A phrase can be guessed offline from one captured token.

### Q4. Explain the JWT algorithm confusion attack. How do you prevent it?

The token's header names the algorithm, and the header is written by whoever sends the token. The attack uses verifiers that obey it.

The simple version is `alg: none`, a token without a signature. The better version is against a server that checks RSA or ECDSA tokens. Its public key is known. The attacker makes an HS256 token and uses the text of that public key as the secret. If the server picks HMAC because the header says so, and passes in the same key, the signature matches.

The fix is to decide the algorithm on my side: a fixed list in code, or the `alg` stored with each key in the key set. I never put HMAC and public-key algorithms in one list.

Current libraries refuse the worst cases. I still keep a test that sends such tokens, because the next service may use another library.

### Q5. How do you rotate the signing key without logging anyone out?

With two waits. I publish the new public key beside the old one, under a new `kid`. Then I wait longer than the longest cache time of any API, for example 15 minutes. Only then does the login service start to sign with the new key.

Then I wait again, for the longest life of an access token plus some tolerance, and remove the old public key.

If I swap both at once, tokens signed with the old key are still in use and fail. If I reuse the same `kid`, every API keeps checking against its stored copy, and new logins fail until the cache ends.

I'd automate this and run it every few months, so that it's practised on the day a key leaks. On that day I'd skip the second wait, since I want the old tokens to stop.

### Q6. Users say that the app logs them out at random, a few minutes after each deployment of the login service. What do you look at?

I'd suspect the keys before the app. First I look at the exact reason for the 401s in the API log: expired, wrong signature or unknown key id. They lead to different places.

Wrong signature or unknown key right after a deployment suggests that the service makes a new key pair at every start, in memory. With several copies it's worse: each copy has its own key, and a token from copy A fails against the key set of copy B. That looks random to users.

I'd confirm it by calling the key set address a few times and comparing the `kid` values. If they change from call to call, that's the cause.

The fix is one key in a key store or a key management service, shared by all copies, with a `kid` that belongs to the key. After that, rotation is a planned step and never a side effect of a restart.

### Q7. What is wrong with this JWT verifier?

```typescript
import { createRemoteJWKSet, decodeJwt, jwtVerify } from "jose";

export async function currentUser(token: string) {
  const { iss } = decodeJwt(token);
  const keys = createRemoteJWKSet(new URL(`${iss}/.well-known/jwks.json`));
  const { payload } = await jwtVerify(token, keys);
  return { id: payload.sub, admin: payload.role === "admin" };
}
```

The issuer comes from the token before anything is checked. An attacker sets `iss` to their own site, publishes their own key there, and signs whatever they want. The signature is perfect. It's the wrong key.

It also makes my server send a request to any address, including internal ones, which is server-side request forgery.

The usual reason for this code is several login providers. The right version has a fixed map from issuer to key set, created at start. An issuer that isn't in the map is refused.

There's more. No audience, so tokens for other services pass. No algorithm list. The key set is created for each request, so nothing is cached. And the admin role is as old as the token.

### Q8. Your API accepts JWT access tokens. A user is blocked: how long can they still call it, and how do you shorten that?

With only a signature check, until the access token expires. With 10-minute tokens that's 10 minutes at most, if the refresh token is revoked at the same moment.

For many endpoints I'd accept that. For payments, exports and admin actions I'd read the user's state from the database, so they stop at once.

If the business needs it everywhere, I'd put a session id into the token and push ended sessions to all APIs over a message channel. Each API keeps the ids in memory for ten minutes, because after that the tokens are expired anyway.

The strict answer is to look up every token at the login service. Then I've built server sessions with extra steps, and a plain session id is the honest choice.

> [!SENIOR]
> Give the number for the normal path and for the failure path. If the push channel is down, blocked users keep access for one token life. That's a limit you can defend. "Instantly" isn't.

### Q9. Should a user's permissions be inside the JWT?

Only coarse and slow-changing ones, such as scopes. Not a full list of what the user may do.

There are two reasons. The first is age: if a clinic removes a doctor's access to a ward, the token still grants it for minutes. The second is size. A token with 3 permission entries of about 30 characters is around 530 characters. With 150 it's about 7,000. A browser cookie holds about 4,096 bytes, and nginx refuses a single header line above 8 KB by default. The failure arrives late, for the customer with the most rights, as a strange 400 or 431 from a proxy.

So the token says who the user is, for which tenant, and what the client app may do in general. The fine decision happens in the service that owns the data.

### Q10. What is the difference between a signed and an encrypted JWT, and does encryption make it safe?

A signed token, a JWS, has three parts, and everybody can read it. An encrypted token, a JWE, has five parts, and only the holder of the decryption key can read it.

Encryption with a public key doesn't say who wrote it. The key is public, so anyone can encrypt a message to me. So the usual form is a signed token inside an encrypted one, and I must check the inner signature after decrypting.

That mistake is real. In March 2026 a Java library, pac4j-jwt, got a CVE with the top score of 10.0. It accepted an unsigned token when it came wrapped in encryption. An attacker needed only the server's public key.

### Q11. When would you advise a team not to use JWTs?

When one backend with one database serves the app. A random session id is shorter, it can be ended by deleting a row, and there's no algorithm, key set or rotation to run. A lookup by id takes about a millisecond.

Also when "log out now" is a hard requirement on every request, as in some banking screens. You'd need a lookup anyway.

And for one-time links such as a password reset. A signed link can be used twice, unless you also store that it was used. A random value with a row in the database can be marked as used.

I'd choose JWTs when several services or an outside partner must check the same login without calling us each time.

### Q12. At 3 am every API starts to answer 401. No deployment happened. What do you check?

One cause hits all services at once, so I look at what they share: the login service, its key set, and time.

The log reason decides. "Expired" for brand-new tokens means a clock has drifted. I'd compare the time on the login server and on an API server. "Unknown key" or "bad signature" means the key set changed, perhaps by an automatic rotation that ran for the first time. I'd fetch the set and compare its `kid` values with the header of a fresh token. A connection error to the key set means the services can't reach it, and they should answer 503 there, not 401.

To recover from a bad rotation I'd publish the old public key again, which is safe if it didn't leak. That repairs old tokens within one cache time.

> [!SENIOR]
> Say what a 401 does to clients. Every app now refreshes at the same moment, so the login service gets its peak load during the incident. Watch it before you restart anything, and make sure that apps wait a random time between tries.

### Q13. Your company has 25 services in four languages, each with its own JWT code. How do you make that safe?

I'd start by measuring. I'd write one table of bad tokens: wrong audience, missing expiry, another algorithm, an ID token, a token of the test environment. Then I'd send them to all 25 services and publish the result. That turns an opinion into a list.

Then I'd reduce the number of implementations. Two options: check at the gateway, or give each language one small library with a fixed configuration. I prefer the library, because a check only at the gateway trusts everyone inside the network. The gateway can check too, to stop rubbish early.

The bad-token table becomes a shared test in every service's pipeline.

The cost is ownership: someone has to update four libraries when a flaw is published. I'd rather pay that than ask 25 teams to do it.

## Problem solving

### Problem 1: Plan a rotation

Access tokens live 15 minutes. One API uses `jose` with its defaults, another uses PyJWT with `lifespan=3600`, and a partner says that they "check the key set daily". You want to change the key. Write the timetable.

#### Solution

The waits come from the slowest member of each group.

| Step | When | Why |
| --- | --- | --- |
| Publish the new key, new `kid` | Day 0, 10:00 | Nothing signs with it yet |
| Sign with the new key | Day 1, 12:00 | The partner looks once a day, plus a reserve |
| Remove the old key | Day 1, 12:30 | 15 minutes of token life, plus clocks and reserve |

Without the partner, the first wait would be a bit more than an hour. PyJWT would also download early on an unknown `kid`, but a plan shouldn't depend on that. With `cache_keys=True` it keeps single keys with no time limit, so check that option too.

The better long-term fix is outside this table. "Daily" means that after a leak the partner trusts the stolen key for up to a day. Ask them to reload on an unknown `kid`, at most every 30 seconds, and to keep the set for no longer than an hour.

Between the steps, watch refused tokens per `kid`. If the number moves after 12:00, sign with the old key again. That costs nothing while both are published.

## Recap

- A signature proves who wrote the text. `aud`, `iss` and `exp` say whether it's for you and still valid, so require all three.
- Fix the algorithm in your code. The header is text from a stranger, and so are `kid`, `jku` and `x5u`.
- HS256 only where one service both signs and checks. Otherwise a key pair, ES256 as the default.
- Rotation: publish, wait for the caches, sign, wait for the tokens, remove. Always a new `kid`.
- After a leak you skip the waiting, and caches still trust the old key for minutes. Know your number.
- Test the verifier with a table of tokens that must fail, in every service.
- `401` for a bad token, `503` when the key server can't be reached.
- Short tokens, a lookup for the dangerous actions, and a pushed list of ended sessions if you need more.
- One backend and one database: a random session id is simpler and ends at once.
