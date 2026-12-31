---
title: Authentication and Authorisation
summary: "Sessions, JWTs, OAuth2 and OIDC in plain words, refresh tokens that detect theft, Argon2 password hashing, and permission checks that hold for every object."
level: senior
tags: [security, jwt, oauth2, fastapi, argon2]
checked: 2026-12-23
---

## Overview

"I changed 1041 to 1042 in the address, and I can read another company's invoice." The mail comes from a friendly customer who was logged in the whole time.

```python
@app.get("/invoices/{invoice_id}")
async def read_invoice(invoice_id: int, user: CurrentUser,
                       session: SessionDep) -> InvoiceOut:
    return await session.get_one(Invoice, invoice_id)
```

The endpoint looks protected. A request without a valid login gets a `401`. But the variable `user` is never used after that. The code proves who is calling and doesn't ask whose invoice this is. Better tokens would change nothing here, because the missing check is a different one.

These are two questions, often mixed up:

- **Authentication**: who are you? The server checks a password, a token or a key.
- **Authorisation**: may you do this? The server checks a role, a scope or who owns the data.

HTTP has a status code for each. `401 Unauthorized` means "I don't know who you are". `403 Forbidden` means "I know you, and the answer is no".

Almost every backend interview asks about this. A weak answer is "we use JWT". A strong answer explains what the token proves, how it is checked, how it is taken back, and where ownership is checked.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** you know the client half: keep tokens in the Keychain or Keystore, add a header, refresh after a `401`. This topic is the other half. The server can't trust anything the app sends, because an attacker can call the API without your app.

## How it works under the hood

### Sessions and tokens

After login, the client needs a way to say "it is me again" on each request. There are two designs.

| | Server session | Signed token (JWT) |
| --- | --- | --- |
| Client holds | A random id | The claims plus a signature |
| Server holds | The session, in Redis or Postgres | Only the key |
| Check per request | One lookup | A signature check, no lookup |
| Log out now | Delete the row | Hard, valid until it expires |
| Typical use | Web app, one backend | Mobile apps, several services |

Neither is more secure by itself. Most mobile backends mix them: a short-lived JWT for requests, and a stored refresh token that works like a session.

### What is inside a JWT

A JSON Web Token is three parts joined by dots: `header.payload.signature`. Each part is base64url text.

- **Header**: the algorithm, such as `{"alg": "HS256"}`.
- **Payload**: the claims, which are statements about the user and the token.
- **Signature**: proof that the holder of the key wrote the first two parts.

The payload is **signed, not encrypted**. Anyone who holds the token can read it, but can't change it.

| Claim | Meaning | The server checks |
| --- | --- | --- |
| `sub` | Subject: the user id | It exists, and it is a string |
| `exp` | Expiry time | Not in the past |
| `iss` | Who issued it | It is our auth server |
| `aud` | Who it is for | It is this API |
| `iat`, `jti` | Issued at, token id | Used for revocation |

### One key or two

- **HS256** uses one shared secret. Whoever can check a token can also create one. Good for a single service.
- **RS256, ES256 and EdDSA** use a key pair. The auth server signs with the private key. Every other service checks with the public key and can't create tokens.

Public keys are normally published at a URL as a JWKS (JSON Web Key Set). Each has an id, `kid`, and the token header names the one that was used. This lets you change keys without stopping anything.

### OAuth2 and OIDC in plain words

**OAuth2** lets an app get limited access to an API without seeing the user's password. The user logs in at the **authorisation server**, which gives the app an **access token** for the API.

**OpenID Connect (OIDC)** is a thin layer on top that answers "who logged in?". It adds an **ID token**, a JWT about the user, for the app itself.

The rule people forget: the **access token** goes to the API, the **ID token** stays with the client. An API that accepts ID tokens is a mistake.

### The mobile login flow: authorisation code with PKCE

A mobile app can't keep a secret, since anyone can unpack it. So it can't prove its identity with a fixed client secret. PKCE ("pixy") replaces that with a new secret for each login:

```mermaid
sequenceDiagram
  participant App
  participant Browser as System browser
  participant Auth as Auth server
  App->>App: Create random verifier
  App->>Browser: Open login with hash of verifier
  Browser->>Auth: User logs in
  Auth-->>App: Redirect with one-time code
  App->>Auth: Code plus verifier
  Auth->>Auth: Hash verifier and compare
  Auth-->>App: Access and refresh token
```

If another app on the phone catches the redirect, it has the code but not the verifier. The code is useless.

The app opens the **system browser**, not a web view inside the app. A web view would let the app read the password, and it doesn't share the user's existing login.

### Access and refresh tokens

- The **access token** is a JWT that lives for 5 to 15 minutes. If it leaks, the damage is short.
- The **refresh token** is a long random string that lives for weeks. It goes only to one endpoint, and the server keeps a hash of it in the database. Give the whole login a last day too, such as 90 days, because each refresh starts a new period.

**Rotation** means that each refresh token works once. Using it gives a new pair. If an old one appears again, two parties hold the same token, and one of them may be a thief. The server can't tell which, so it ends the whole login. This is **reuse detection**.

```mermaid
stateDiagram-v2
  [*] --> Active: login
  Active --> Used: refresh gives a new token
  Active --> Expired: weeks without use
  Used --> FamilyRevoked: same token sent again
  FamilyRevoked --> [*]: user logs in again
```

A **family** is the chain of refresh tokens that started from one login on one device.

### Passwords: slow on purpose

Never store a password, and never store a fast hash of it such as SHA-256. A graphics card can try billions of fast hashes per second against a stolen table.

**Argon2id** is slow and also needs a lot of memory for each try, which makes mass guessing expensive. It adds a random **salt**, so two users with the same password have different hashes. In Python use `pwdlib`. The older `passlib` is no longer maintained.

### Three levels of permission

| Level | Question | Example |
| --- | --- | --- |
| Scope | What may this **token** do? | `orders:read` |
| Role | What may this **user** do? | `support`, `admin` |
| Ownership | May they touch this **object**? | `order.user_id == user.id` |

The third is the one that gets forgotten. Changing `/orders/41` to `/orders/42` takes a second. This hole is called **broken object-level authorisation**, and it is number one in the OWASP API security list.

## Code examples

### Hashing passwords with Argon2

```python
from pwdlib import PasswordHash

hasher = PasswordHash.recommended()
stored = hasher.hash("correct horse battery")

print(stored.split("$")[1:4])  # -> ['argon2id', 'v=19', 'm=65536,t=3,p=4']
print(hasher.verify("correct horse battery", stored))   # -> True
print(hasher.verify("wrong horse battery", stored))     # -> False
print(hasher.hash("correct horse battery") == stored)   # -> False
```

The settings and the salt are part of the stored text. So you can raise the cost later, and old hashes still work. `verify_and_update` returns a new hash when the stored one uses old settings.

`m=65536` means 64 MB of memory for each check. Twenty logins at the same moment need more than 1 GB. On a small server, limit how many run at once.

### Creating and checking an access token

```python
import secrets
from datetime import UTC, datetime, timedelta

import jwt

KEY = secrets.token_bytes(32)  # in production: loaded from a secret store
ISSUER, AUDIENCE = "https://auth.example.com", "orders-api"


def make_token(user_id: int, scopes: str, **changes) -> str:
    now = datetime.now(UTC)
    claims = {
        "sub": str(user_id),  # must be a string
        "iss": ISSUER,
        "aud": AUDIENCE,
        "iat": now,
        "exp": now + timedelta(minutes=10),
        "scope": scopes,
    }
    return jwt.encode(claims | changes, KEY, algorithm="HS256")


def read_token(token: str) -> dict:
    return jwt.decode(
        token,
        KEY,
        algorithms=["HS256"],  # our choice, never the token's choice
        audience=AUDIENCE,
        issuer=ISSUER,
        options={"require": ["sub", "exp", "iss", "aud", "scope"]},
    )
```

`require` matters: without it, a token that has no `exp` at all is accepted and never expires.

Now try some bad tokens. The last one uses the algorithm `none`, which means "no signature":

```python
good = make_token(7, "orders:read")
print(read_token(good)["sub"])

unsigned = jwt.encode(read_token(good), None, algorithm="none")
bad_tokens = {
    "expired": make_token(7, "", exp=datetime.now(UTC) - timedelta(hours=1)),
    "other api": make_token(7, "", aud="billing-api"),
    "unsigned": unsigned,
}
for name, token in bad_tokens.items():
    try:
        read_token(token)
    except jwt.InvalidTokenError as error:
        print(name, type(error).__name__)
```

```text
7
expired ExpiredSignatureError
other api InvalidAudienceError
unsigned InvalidAlgorithmError
```

### The current user as a dependency

One dependency turns the header into a user. A second one checks a scope:

```python
from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends, FastAPI, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer


@dataclass(frozen=True)
class CurrentUser:
    id: int
    scopes: frozenset[str]


async def current_user(
    header: Annotated[HTTPAuthorizationCredentials, Depends(HTTPBearer())],
) -> CurrentUser:
    try:
        claims = read_token(header.credentials)
    except jwt.InvalidTokenError:
        raise HTTPException(
            401, "Invalid token", headers={"WWW-Authenticate": "Bearer"}
        ) from None
    return CurrentUser(int(claims["sub"]), frozenset(claims["scope"].split()))


def require(scope: str):
    async def check(user: Annotated[CurrentUser, Depends(current_user)]):
        if scope not in user.scopes:
            raise HTTPException(403, f"Missing scope {scope}")
        return user

    return check
```

The client gets one general message for every bad token. The exact reason goes to the log.

Many tutorials use `OAuth2PasswordBearer` here. It reads the same header, and adds a login form to `/docs`.

### Checking ownership

```python
from fastapi.testclient import TestClient

app = FastAPI()
orders = {41: {"id": 41, "user_id": 7}, 42: {"id": 42, "user_id": 8}}
Reader = Annotated[CurrentUser, Depends(require("orders:read"))]


@app.get("/orders/{order_id}")
async def read_order(order_id: int, user: Reader):
    order = orders.get(order_id)
    if order is None or order["user_id"] != user.id:
        raise HTTPException(404, "Order not found")
    return order


client = TestClient(app)


def status(path: str, token: str | None = None) -> int:
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    return client.get(path, headers=headers).status_code


print(status("/orders/41"))                             # -> 401
print(status("/orders/41", make_token(7, "profile")))   # -> 403
print(status("/orders/41", good))                       # -> 200
print(status("/orders/42", good))                       # -> 404
```

Order 42 exists, but it belongs to someone else. The client can't tell this from an order that doesn't exist.

With SQLAlchemy, put the owner **into the query**, so that a forgotten `if` can't leak a row:

```python
stmt = select(Order).where(Order.id == order_id, Order.user_id == user.id)
```

### Rotating refresh tokens with reuse detection

Two tables. A `Login` is one login on one device, so it is the family. Each `RefreshToken` belongs to a login:

```python
import hashlib
import os
import secrets
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import DateTime, ForeignKey, create_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column


class Base(DeclarativeBase):
    type_annotation_map = {datetime: DateTime(timezone=True)}


class Login(Base):
    __tablename__ = "logins"
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[int] = mapped_column(index=True)
    revoked_at: Mapped[datetime | None]


class RefreshToken(Base):
    __tablename__ = "refresh_tokens"
    token_hash: Mapped[str] = mapped_column(primary_key=True)
    login_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("logins.id"))
    expires_at: Mapped[datetime]
    used_at: Mapped[datetime | None]
```

Only a hash is stored. A fast hash is fine here, because the token is 32 random bytes and can't be guessed like a password:

```python
def digest(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()


def issue(session: Session, login_id: uuid.UUID) -> str:
    raw = secrets.token_urlsafe(32)
    session.add(
        RefreshToken(
            token_hash=digest(raw),
            login_id=login_id,
            expires_at=datetime.now(UTC) + timedelta(days=30),
        )
    )
    return raw  # the database never sees this value


def rotate(session: Session, raw: str) -> str | None:
    now = datetime.now(UTC)
    token = session.get(RefreshToken, digest(raw), with_for_update=True)
    if token is None or token.expires_at < now:
        return None
    login = session.get(Login, token.login_id)
    if login.revoked_at:
        return None
    if token.used_at:  # used before: somebody has a copy
        login.revoked_at = now
        return None
    token.used_at = now
    return issue(session, login.id)
```

`with_for_update=True` sends `SELECT ... FOR UPDATE`, which locks the row. If two requests bring the same token together, the second one waits and then sees `used_at`. Without the lock, both could succeed.

Now the theft. The attacker copies `first`, the real app refreshes, and then the attacker tries:

```python
engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.create_all(engine)


def refresh(raw: str) -> str | None:
    with Session(engine) as session, session.begin():
        return rotate(session, raw)  # None becomes a 401, after the commit


with Session(engine) as session, session.begin():
    login = Login(user_id=7)
    session.add(login)
    session.flush()  # creates login.id
    first = issue(session, login.id)

second = refresh(first)
print(second is not None)   # -> True
print(refresh(first))       # -> None
print(refresh(second))      # -> None
```

The third call uses a token that was fine a moment ago. The login is revoked, so both the attacker and the user must log in again.

### API keys for machines

A server or a script has no user to log in, so it uses a key. Treat it like a password that you generate:

```python
import hashlib
import hmac
import secrets

key_id, secret = secrets.token_hex(4), secrets.token_urlsafe(32)
api_key = f"shop_{key_id}_{secret}"  # shown to the customer once
table = {key_id: hashlib.sha256(secret.encode()).hexdigest()}


def check(key: str) -> bool:
    try:
        _, found_id, found_secret = key.split("_", 2)
    except ValueError:
        return False
    expected = table.get(found_id, "")
    actual = hashlib.sha256(found_secret.encode()).hexdigest()
    return hmac.compare_digest(expected, actual)


print(check(api_key), check(api_key + "x"), check("junk"))  # -> True False False
```

The id finds the row and can appear in logs. The prefix `shop_` lets secret scanners find a leaked key. `compare_digest` takes the same time for a near miss and a far miss, so an attacker learns nothing from timing.

## Pitfalls and interview traps

> [!TRAP]
> **Taking the algorithm from the token.** `algorithms=[header["alg"]]` lets the sender choose how they are checked. Always write a fixed list.

> [!TRAP]
> **Revoking the login and then raising an exception.** If the exception rolls back the transaction, the revocation is undone, and the thief stays logged in. Commit first, then answer `401`.

> [!TRAP]
> **Checking permission in the app only.** Hiding a button is not security. The API must check every object, including lists, exports and ids inside the body.

> [!TRAP]
> **Telling the attacker which emails exist.** "Unknown email" and "wrong password" should be the same answer. The time should match too: verify against a dummy hash when the user is not found. Sign-up and password reset leak in the same way.

> [!WARNING]
> Never log the `Authorization` header, cookies, or a URL that contains a token. Logs are copied to many systems, and more people can read them than the database.

## Interview questions

### Q1. What is the difference between authentication and authorisation, and when do you return 401 or 403?

Authentication is finding out who the caller is. Authorisation is deciding what that caller may do.

I return `401` when there is no valid identity: the token is missing, expired or has a bad signature. The client can fix that by logging in or refreshing. I return `403` when I know the user but they lack the permission. Logging in again would not help.

The difference matters for a mobile app. Its network layer refreshes the token on a `401`. If the server sends `401` for a missing permission, the app refreshes, retries, gets `401` again and may log the user out.

For an object that belongs to someone else, I usually return `404`, so I don't confirm that the id exists.

### Q2. Would you use server sessions or JWTs?

It depends on the clients and on how fast I must be able to revoke access.

For a web app with one backend I like a server session. The browser holds a random id in a cookie, and the server holds the data. Logging out is deleting a row. The cost is one Redis lookup per request, which is small.

For mobile apps or several services I use short access tokens as JWTs. Each service checks the signature without calling a central store. The price is that I can't easily take a token back.

In practice I combine them: a 10-minute JWT and a refresh token stored in the database. I would avoid a JWT that lives for 30 days, because nothing can stop it.

### Q3. What is in a JWT, and is it safe to put user data in it?

It has a header with the algorithm, a payload with the claims, and a signature over both. Base64url is encoding, not encryption, so anyone with the token can read the payload.

I put in what each service needs to check the request: the user id in `sub`, the expiry, the issuer, the audience and the scopes. I leave out names, emails and anything private.

I also avoid data that changes. The token is a copy from the moment it was made. If an admin loses the role, the token still says admin until it expires. For sensitive actions I read the current role from the database.

### Q4. What exactly must the server check when it receives a JWT?

First the signature, with an algorithm that I fixed in the code and not the one the token names. Then the claims: `exp` is not in the past, `iss` is our auth server, and `aud` is this API.

The audience check is often missing. Without it, a token made for another service of the same company works here too.

I also make the claims **required**. In PyJWT an absent `exp` is not an error unless I list it under `require`.

With public keys I take the `kid` from the header, but only to pick a key from my own trusted set. I never follow a key URL that the token itself gives me.

After that, the token proves identity only. The permission check on the object still has to happen.

### Q5. How do you store passwords?

As an Argon2id hash with a random salt for each user, through `pwdlib`. I never store the password or a fast hash.

SHA-256 is made to be quick, and that helps the attacker. Argon2 is slow and needs a lot of memory for each guess, so a stolen table is expensive to attack.

It has a cost for us too. With the default settings one check needs 64 MB and roughly a tenth of a second. I run it outside the event loop, in a plain `def` endpoint or with `asyncio.to_thread`, and I limit logins per account and per address.

If the old system used bcrypt, I don't force a reset. I verify with the old hasher at the next login and store a new Argon2 hash.

### Q6. What is wrong with this code?

```python
def get_user(token: str) -> User:
    header = jwt.get_unverified_header(token)
    data = jwt.decode(token, PUBLIC_KEY, algorithms=[header["alg"]])
    return User(id=data["user_id"], is_admin=data["is_admin"])
```

The algorithm comes from the token, so the sender chooses it. The classic attack changes `RS256` to `HS256` and signs with the public key as the shared secret. PyJWT refuses a PEM public key as an HMAC secret, but I would not rely on a library to save me. The list must be fixed: `algorithms=["RS256"]`.

There is no check of the audience or issuer, and `exp` is not required.

`is_admin` comes from the token, so it may be out of date. There is also no error handling: a bad token gives a `500` instead of a `401`.

### Q7. Explain OAuth2 and OpenID Connect to a junior developer.

Think of a hotel. You show your passport at the reception and get a key card. The card opens your room and the gym until Friday. The gym door never sees your passport.

The reception is the authorisation server, the card is the access token, and the doors are the APIs. The token can do only what its scopes allow.

OAuth2 says what the app may access, but not who the user is. OpenID Connect adds that: an ID token with the user's identity, in a standard format. "Sign in with Google" is OIDC.

For a user-facing app I use the authorisation code flow with PKCE. For server to server I use client credentials. I avoid the password flow, where the app collects the password itself. Current OAuth security guidance (RFC 9700) says it must not be used.

### Q8. Why does a mobile app need PKCE, and what does the server do?

A mobile app is a **public client**. Any secret in the binary can be extracted, so a client secret proves nothing.

The login returns to the app through a redirect. Another app might catch it and take the code. PKCE makes that code useless. The app creates a random verifier, sends only its SHA-256 hash at the start, and sends the verifier when it exchanges the code. The server hashes it and compares.

On the server I make the code single use and short lived, about a minute. I bind it to the client, the redirect address and the challenge. I compare the redirect address exactly, with no wildcards, and accept only the `S256` method.

On the app side I use a verified app link or universal link. PKCE is now advised for web clients as well.

### Q9. How do refresh token rotation and reuse detection work?

The access token lives for minutes. The refresh token lives for weeks, and the server stores its hash together with the login it belongs to: the family.

Each refresh token works once. The server marks it as used and returns a new pair in the same family. If a used token comes back, there are two copies. I can't know which one is the thief, so I revoke the family and both must log in.

Two details decide whether it works. Two requests with the same token must not both succeed, so I lock the row while I check and mark it. And the revocation must be committed even though the request fails.

> [!SENIOR]
> Say what goes wrong in production. A phone on a bad network sends a refresh, the server rotates, and the response is lost. The retry looks like theft and logs out an honest user. So I allow a short grace period, and I watch the rate of reuse events after each app release.

### Q10. A user presses "log out everywhere". How does that work with JWTs?

I revoke all refresh token families of the user. I do the same after a password change. No device can get a new access token. But the existing ones still work until they expire, up to 10 minutes.

Often that is acceptable, and I say it openly. If it is not, I have two options. One is a deny list in Redis of token ids (`jti`), each kept until its expiry. The other is one time per user: "tokens issued before this moment are invalid", compared with `iat`. That covers all devices with one small value.

Both bring back a lookup on every request, so the token is no longer stateless. I would do it only for sensitive endpoints such as payments. For a banking app I might choose server sessions from the start.

### Q11. Where should clients keep their tokens?

In a mobile app: the Keychain on iOS, and storage encrypted with a Keystore key on Android. Not in `UserDefaults`, shared preferences or a plain file. The access token can stay in memory only.

In a browser the best place for a session or refresh token is a cookie with `HttpOnly`, `Secure` and `SameSite`. JavaScript can't read it, so injected script can't steal it. `localStorage` is readable by every script on the page.

Cookies bring another problem. The browser sends them automatically, so another site can trigger a request: CSRF. `SameSite=Lax` stops most of it, and I add a CSRF token or check the `Origin` header for changes. A bearer token in a header has no CSRF problem, because the browser doesn't add it by itself.

### Q12. How do you design permissions: scopes, roles and ownership?

As three separate questions. A scope limits the **token**, a role describes the **user**, and ownership is about the **object**.

Scopes and roles are easy to check in a dependency on the router. FastAPI's `Security` with `SecurityScopes` also puts scopes into the OpenAPI schema.

Ownership needs the data, so it belongs in the query or the service: `where(Order.user_id == user.id)`. This is the check that people forget, so I make it hard to forget. The repository takes the user as a required argument, and there is no method that loads by id alone, apart from a clearly named admin one.

For every endpoint with an id I want a test where user B asks for the object of user A and gets `404`.

### Q13. Your JWT signing key was committed to a public repository. What do you do?

I treat it as leaked from the first second. With an HS256 key anyone can create a token for any user, including admins. Deleting the commit doesn't help.

First I create a new key and deploy it. Normally I would accept old and new together during a rotation, but not here: the old key must stop working at once. All access tokens become invalid. Because refresh tokens are random values in our database, the apps refresh quietly and most users notice nothing. I would check that the refresh endpoint can take the load.

Then I look for abuse: tokens we never issued, admin calls from new addresses, unusual exports. Security and legal decide about informing users.

Afterwards: keys in a secret manager, secret scanning before push, and a rotation we practise.

> [!SENIOR]
> Say what the design should have been: a key pair with a `kid`, the private key only in the auth service, and a tested rotation.

### Q14. Would you build authentication yourself or use a provider?

For most companies I would use a provider or a mature open source server, through standard OIDC. Login looks small but grows: email verification, reset, multi-factor, passkeys, attack protection, audit logs. None of that makes our product special.

I would build it when the need is simple and stable, such as an internal tool, or when rules about where data is stored rule out a provider. Even then I use known libraries and never my own cryptography.

The risks of a provider are price per user, being locked in, and their outage being ours. To reduce them I keep our own user table with our own id and store the provider's `sub` beside it. The services only check standard tokens. Before signing I ask whether we can export the password hashes.

Authorisation I keep in our code. The provider can't know who owns an order.

## Problem solving

### Problem 1: Review this login endpoint

Find at least five problems.

```python
@app.post("/login")
async def login(email: str, password: str):
    user = await repo.by_email(email)
    if user is None:
        raise HTTPException(404, "No account with this email")
    if hashlib.sha256(password.encode()).hexdigest() != user.password_hash:
        raise HTTPException(401, "Wrong password")
    logger.info("login %s %s", email, password)
    return {"token": jwt.encode({"id": user.id}, "secret", algorithm="HS256")}
```

#### Solution

1. `email: str` and `password: str` are **query parameters**. The password ends up in access logs. It must be a JSON body.
2. Different answers for an unknown email and a wrong password show who has an account.
3. SHA-256 is fast and there is no salt.
4. The password is written to the log.
5. The key is a short word in the source code. It can be guessed offline from one token.
6. The token has no `exp`, `iss` or `aud`, so it is valid for ever.
7. There is no rate limit, so an attacker can try lists of stolen passwords.

A better core, with the same work whether the user exists or not:

```python
import asyncio
from pwdlib import PasswordHash

hasher = PasswordHash.recommended()
DUMMY = hasher.hash("not a real password")
users = {"a@example.com": hasher.hash("tea and biscuits")}


async def password_ok(email: str, password: str) -> bool:
    stored = users.get(email)
    # Argon2 is CPU work: keep it off the event loop
    matches = await asyncio.to_thread(hasher.verify, password, stored or DUMMY)
    return matches and stored is not None


async def main():
    print(await password_ok("a@example.com", "tea and biscuits"))  # -> True
    print(await password_ok("a@example.com", "coffee"))            # -> False
    print(await password_ok("nobody@example.com", "coffee"))       # -> False


asyncio.run(main())
```

### Problem 2: Users are logged out at random

After you ship rotation, support reports that some users are logged out several times a week, mostly on trains. The logs show many reuse events. There is no sign of an attack. What is happening, and what do you change?

#### Solution

There are two likely causes, and both are honest clients:

- **A lost response.** The server rotated, but the phone lost the connection. It still holds the old token and tries again.
- **Parallel refreshes.** Five requests get a `401` together, and each one starts a refresh with the same token.

Fix the second one in the app: one refresh at a time, and the others wait for its result.

Fix the first one on the server with a **grace period**. A used token that comes back within about 30 seconds gets a new token in the same family, and nothing is revoked:

```python
GRACE = timedelta(seconds=30)


def is_retry(token: RefreshToken, now: datetime) -> bool:
    return now - token.used_at < GRACE
```

In `rotate`, ask this before revoking the login. If it is true, call `issue` again for the same login.

The trade-off: a thief who acts inside those 30 seconds gets a token of their own, and no alarm goes off. So keep the window short, log each use of it, and compare the device or address.

A phone in a long tunnel comes back after more than 30 seconds. To cover that too, some servers accept the old token until its replacement is used for the first time. If both copies are then used, the second one still raises the alarm.

A stronger choice for high-risk apps is to bind the token to a key in the phone's secure hardware (DPoP). A copied token is then useless on another device.

## Recap

- Authentication is who you are (`401`). Authorisation is what you may do (`403`, or `404` for someone else's object).
- A JWT is signed, not encrypted. Fix the algorithm in code, and require `exp`, `iss`, `aud` and `sub`.
- Short access token, long refresh token stored as a hash. Rotate it, and revoke the family on reuse.
- Lock the token row while you rotate it, and commit the revocation before you answer `401`.
- Passwords: Argon2id through `pwdlib`, off the event loop, with login limits and one general error.
- Mobile login: authorisation code with PKCE in the system browser. No secrets in the app binary.
- Check ownership in the query, for every object. Test it with a second user.
- API keys: random, stored as a hash, with an id, a prefix and a way to revoke them.
- Plan revocation and key rotation before you need them.
