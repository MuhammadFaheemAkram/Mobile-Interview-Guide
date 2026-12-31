---
title: Sessions and Tokens
summary: "How a server remembers who you are, how to end that on every device, and how refresh tokens can be rotated so that a thief is noticed and a bad network isn't."
level: core
tags: [sessions, cookies, refresh-tokens, logout, session-fixation]
checked: 2026-12-27
---

## Overview

A tester logs in, copies the session cookie, and presses "log out". The app shows the login page. Then the tester sends the copied cookie again.

```text
POST /logout   200   set-cookie: session=null; path=/; expires=Thu, 01 Jan 1970 ...
GET  /me       401   the browser, after logout
GET  /me       200   {"user_id":7}   the copied cookie, after logout
```

The logout code is one line, `request.session.clear()`, and it did what it says. This web framework keeps the whole session **inside the cookie**, signed so that nobody can change it. Clearing it tells one browser to forget. The server has nothing that it could delete, so every copy goes on working until it expires, two weeks later by default.

HTTP forgets you after each request. So after the login, the client must show something with every call that says "it's me again". That something is either an **id** that points to a record on the server, or a **token** that carries the facts itself. A **session** is the time between login and logout, whatever carries it.

For an attacker the carrier is better than the password. It comes after every check, after the second factor and after the passkey. Whoever holds it is the user.

That's why interviewers stay here for so long. They ask "sessions or JWT?", and then what they really want to know: how do you take it back, how do you notice a copy, and what happens when a phone loses the answer halfway through a refresh?

## How it works under the hood

### Three places for the truth

| Design | The client holds | Ending it now |
| --- | --- | --- |
| Server session | random id | delete the record |
| Signed cookie | all session data | not possible without a list on the server |
| Token pair | short access token, long refresh token | end the refresh token, wait for the access token |

The first is the simplest to reason about, and it's my default for a web app. Its price is one lookup per request. Against Redis on the same small machine I measured 0.24 ms at the median for reading and renewing one. For most products that ends the argument about speed.

The token pair is common for mobile apps and for several APIs behind one login. The access token lives for minutes and is checked without a lookup. The refresh token lives for weeks, goes to one endpoint only, and **is a server session in every way that matters**: a random value with a record behind it.

A signed cookie is fine for a language choice. For a login you need an extra check on the server, and then you have a server session again.

### What a good session id looks like

- **Random and long.** NIST and OWASP ask for at least 64 bits. Use 128 or more: `secrets.token_urlsafe(32)` has 256.
- **Meaningless.** No user id, no date, no email inside.
- **Stored as a hash.** If someone reads your session table or a Redis dump, raw ids are open doors. A fast hash is enough, since the value can't be guessed.
- **Never in a URL or a log.** URLs end up in histories, proxy logs and screenshots. Log the hash, so that you can still follow a session.
- **In a strict cookie** for browsers: `HttpOnly`, `Secure`, `SameSite`, `Path=/`, no `Domain`, and a `__Host-` name.

### New id at every rise in power

**Session fixation** turns the theft round. The attacker doesn't steal your id. They give you theirs before you log in, for example through another page on a sister subdomain that can set cookies. If the server keeps the same id after the login, the attacker already knows it.

I ran both versions with an id called `chosen-by-attacker`, then asked with the attacker's client who is logged in:

```text
login keeps the old id     attacker sees {'user': 7}
login creates a new id     attacker sees {'user': None}
```

So: create a fresh id at login, after the second factor, at a step-up, and when an administrator switches into another role. Delete the old record. Good frameworks do this if you call their login function, and don't if you write `session["user_id"] = 7` yourself.

### Two clocks

Every session needs both:

- The **idle limit** ends it after a time without activity. It helps with the forgotten laptop in the library.
- The **absolute limit** ends it at a fixed time after login, even in constant use. It helps against a stolen copy, because a thief can keep the idle clock running for ever.

NIST's guideline from July 2025 gives a frame. Only the 12 hours are a must, the rest is "should":

| Level | Log in again after | Idle limit |
| --- | --- | --- |
| AAL1, one factor | 30 days | optional |
| AAL2, two factors | 24 hours | 1 hour |
| AAL3, hardware key | 12 hours | 15 minutes |

Consumer phones are usually more generous, such as 30 days idle and 90 days in total. The phone has its own lock, and nobody wants to log in to a recipe app every morning. That's a product decision about risk. Write down who made it, and ask for fresh proof before dangerous actions instead of shortening everything.

### Refresh tokens: one step back is allowed

**Rotation** means that each refresh token works once and gives a new one. If an old token comes back, there are two copies, so the server ends the whole login. That's **reuse detection**.

Follow one login, first with a bad network and then with a thief:

```play
stolen-refresh-token
```

The theory has a hole that every mobile team falls into. The phone sends the refresh, the server rotates, and the answer is lost in a lift. The phone still has the old token and sends it again. It looks exactly like theft.

Many servers allow the old token for some seconds more. There is a rule without a timer: **the previous token stays valid until its replacement is used.** The use of the new token proves that the phone received it.

```mermaid
sequenceDiagram
  participant P as Phone
  participant S as Server
  participant T as Thief
  P->>S: T1
  S--xP: T2, answer lost
  P->>S: T1 again
  S-->>P: T3, T2 is dead
  Note over T: has a copy of T1
  P->>S: T3
  S-->>P: T4
  T->>S: T1
  S-->>T: login ended for all
```

At the third line the server can't know whether the phone or a thief is asking. So it answers, but it kills T2, which was never used. At any moment only one newest token is alive. If a thief and the phone both go on, one of them must soon present a dead token, and the alarm goes off. The order doesn't matter.

What the rule costs: a thief who acts in that gap gets in until the real app refreshes next. With a ten-minute access token and an app in daily use, that's short. For someone who never opens the app again, no rotation scheme ever notices.

### Ending a session, and all of them

| Event | What ends |
| --- | --- |
| Log out | this session, on the server first |
| Log out everywhere | all, including this one |
| Password changed or reset | all others, remembered devices too |
| Second factor changed | all others |
| Account closed or employee left | all, plus API keys and app connections |
| Role removed | nothing, if you read the role on each request |

With access tokens there's a rest: they work until they expire. Say so openly, "up to ten minutes". If a product can't accept that for some endpoints, store one time per user, "tokens issued before this are void", and compare it there.

A page that lists the devices is worth building early. It gives users a button instead of a support call.

### Where the client keeps it

In a browser, JavaScript shouldn't be able to read it. That rules out `localStorage`, and it's the reason why the current standard for browser apps (RFC 10017, August 2026) puts a **backend for frontend** first: a small server of your own holds the tokens, and the browser only has an `HttpOnly` cookie. Cookies are sent automatically, so the server then needs protection against forged requests from other sites (CSRF).

On a phone, the access token stays in memory and the refresh token goes into the Keychain, or into a file encrypted with a Keystore key. The compare page "Store secrets on the device" has the details.

### When the cookie itself is stolen

Malware on a laptop copies the browser's cookie file. No login method helps, because the login is over. There are two answers.

**Bind it to the device.** The client proves with each use that it holds a key which can't be copied. For APIs that's DPoP. For browser cookies it's **Device Bound Session Credentials (DBSC)**: the cookie lives for minutes, and Chrome renews it by signing with a key in the computer's security chip. Chrome on Windows has it since spring 2026, and on macOS it rolls out gradually from version 147. A browser without it goes on with the normal cookie, so it's an extra layer.

**Notice it.** One session that is active from two countries in five minutes, or that changes from a phone to a server's address. Ask for fresh proof then. Don't tie the session strictly to an IP address: phones change it on every train ride.

## Code examples

### A server session with two clocks

```python
r = redis.Redis(decode_responses=True)
IDLE, ABSOLUTE = 30 * 60, 12 * 3600


def key(raw: str) -> str:
    return "session:" + hashlib.sha256(raw.encode()).hexdigest()


def create(user_id: int, method: str) -> str:
    raw, now = secrets.token_urlsafe(32), time.time()
    data = {"user_id": user_id, "method": method, "proved_at": now,
            "ends_at": now + ABSOLUTE}
    r.sadd(f"user:{user_id}:sessions", key(raw))   # index first
    r.set(key(raw), json.dumps(data), ex=IDLE)
    return raw   # only the browser gets this value


def load(raw: str) -> dict | None:
    text = r.get(key(raw))
    if text is None:
        return None
    data = json.loads(text)
    left = int(data["ends_at"] - time.time())
    if left <= 0:
        r.delete(key(raw))
        return None
    r.expire(key(raw), min(IDLE, left))   # idle clock starts again
    return data
```

The index comes first: if the process dies between the two lines, no session exists that "log out everywhere" can't find. Redis removes idle sessions by itself. `ends_at` never moves, so activity can't stretch the second clock.

Saving and ending are where bugs hide:

```python
def save(raw: str, data: dict) -> bool:
    return bool(r.set(key(raw), json.dumps(data), xx=True, keepttl=True))


def end_all(user_id: int, keep: str | None = None) -> int:
    index = f"user:{user_id}:sessions"
    doomed = [k for k in r.smembers(index) if keep is None or k != key(keep)]
    if not doomed:
        return 0
    r.srem(index, *doomed)
    return r.delete(*doomed)
```

`xx=True` means "only if it still exists". Without it, this happens: a slow request loads the session, the user logs out everywhere, and the slow request writes its copy back. In my test the plain `SET` brought the ended session back to life. With `xx` the late save returned `False`.

The index also collects names of sessions that have expired. Clean it at each login.

### Rotation that survives a lost answer

The basic version, with one row per token, is in the Authentication and Authorisation topic of the Python track. This one keeps the newest two hashes in the login's own row:

```sql
create table logins (
  id            bigint generated always as identity primary key,
  user_id       bigint not null,
  current_hash  text not null unique,
  previous_hash text unique,
  last_used_at  timestamptz not null default now(),
  ends_at       timestamptz not null default now() + interval '90 days',
  revoked_at    timestamptz,
  revoked_for   text
);
create table spent_tokens (
  hash     text primary key,
  login_id bigint not null references logins on delete cascade
);
```

`FIND` looks for a living login by either hash and locks the row:

```sql
select id, current_hash, previous_hash from logins
where (current_hash = %(h)s or previous_hash = %(h)s)
  and revoked_at is null and ends_at > now()
  and last_used_at > now() - interval '30 days'
for update
```

```python
def refresh(db: psycopg.Connection, raw: str) -> tuple[str, str | None]:
    sent = digest(raw)
    with db.transaction():
        row = db.execute(FIND, {"h": sent}).fetchone()
        if row is None:
            return revoke_if_spent(db, sent), None
        login_id, current, previous = row
        retry = sent == previous
        out_of_play = current if retry else previous
        if out_of_play:
            db.execute("insert into spent_tokens values (%s, %s)",
                       (out_of_play, login_id))
        fresh, fresh_hash = new_token()
        db.execute(
            "update logins set current_hash = %s, previous_hash = %s,"
            " last_used_at = now() where id = %s",
            (fresh_hash, sent, login_id),
        )
        return ("retry" if retry else "rotated"), fresh
```

`new_token` returns a random value and its SHA-256 hash. `revoke_if_spent` sets `revoked_at` on the login that the dead token belongs to. It returns normally and doesn't raise, so the transaction commits and the revocation stays. A random string that was never a token is only refused.

Three runs against Postgres 18:

```text
answer lost      phone T1      rotated
                 phone T1      retry
                 phone T3      rotated
thief is late    phone T1      rotated
                 thief T1      retry
                 phone T2      reuse: login revoked
thief is first   thief T1      rotated
                 phone T1      retry
                 thief T2      reuse: login revoked
```

Then eight parallel requests with the same token: one `rotated`, seven `retry`, and exactly one of the eight answers was still valid. So the app must run **one refresh at a time** and let the other calls wait for it. If it stores a wrong one of the eight, the next refresh ends the login.

## Pitfalls and interview traps

> [!TRAP]
> **Logout that only clears the client.** The app deletes its token and the server never hears of it. Call the server first. If there's no network, delete locally anyway. The idle limit and the device list end the rest.

> [!TRAP]
> **Changing the password and leaving the sessions alone.** The user changes it because somebody is in the account. If the stranger's session stays, the change did nothing for them.

> [!TRAP]
> **Writing an ended session back.** A slow request saves its old copy after the logout, and the session lives again. Save only if the record still exists.

> [!TRAP]
> **One session type for everything.** An administrator, a customer and a kiosk in a waiting room need different clocks. Put the limits in the session record at login, not in one global constant.

## Interview questions

### Q1. Server sessions or tokens: which do you choose?

I look at who the clients are and how fast I must be able to end access.

For a web app with its own backend I take a server session: a random id in an `HttpOnly` cookie and a record in Redis or Postgres. Logging out is one delete. The lookup costs well under a millisecond in the same data centre.

For mobile apps, or several APIs with one login, I take a pair. A short access token that each API checks alone, and a refresh token with a record on the server. So I still have a session. It's only asked every ten minutes instead of every request.

What I avoid is the version in between: a self-contained token that lives for weeks. It has the costs of both and can't be ended.

### Q2. What happens on the server when a user presses "log out"?

The server deletes or marks the session record, so every copy of that id stops working. Only then does it clear the cookie. For a token pair it ends the login that the refresh token belongs to. The access token goes on until it expires, a few minutes at most.

A common mistake is to clear only the cookie or the phone's storage. Then a copy still works. I have an automatic test for it: log in, keep the cookie, log out, send the old cookie, expect `401`.

On a phone I also remove the push token for this user, the cached data and local databases. Otherwise the next person on the device sees the last one's messages. If the login came from a company's identity provider, I decide with the product whether to end that session too.

### Q3. What is session fixation, and how do you prevent it?

The attacker plants a session id that they know in the victim's browser, before the victim logs in. A page on another subdomain that can set cookies is one way. If the server keeps that id when the victim logs in, the attacker's copy is now a logged-in session.

The fix is one rule: at login the server creates a new random id and throws the old one away. The same after the second factor and whenever the rights go up. The server also never accepts an id that it didn't create.

A cookie name with the `__Host-` prefix helps as a second layer, since a sister subdomain can't set such a cookie. In a code review I look for a login handler that writes the user id into the existing session by hand.

### Q4. Why do you need both an idle and an absolute timeout?

They answer different problems. The idle limit is for the user who walks away from a shared computer. After, say, 30 minutes without a request the session is gone.

The absolute limit is for a stolen copy. A thief can send one request every few minutes, so the idle clock never runs out. A fixed end date, counted from the login, stops that.

For numbers I take the risk. The NIST guideline suggests 24 hours in total and one hour idle for a two-factor login. A bank would go lower. A consumer app on a phone might allow 30 days idle and 90 in total, and ask again before sensitive actions.

Both are checked on the server. A timer in the app that shows the login screen is comfort, not a control.

### Q5. How does refresh token rotation detect a thief?

Each refresh token works once and gives a successor. If a token that was already replaced comes back, two parties hold it. The server can't tell which one is honest, so it ends the whole login and both must sign in.

It works in either order. If the thief is first, the honest app shows up later with the old token. If the app is first, the thief does.

It finds the theft only when both sides keep refreshing. If the user stopped using the app, nothing rings, so I still need an absolute end.

In a strict banking setup I'd bind the token to a key on the device instead, with DPoP or mutual TLS. A copy is then useless. The FAPI 2.0 banking profile even says not to rotate in that case, because it only adds lost sessions.

### Q6. After you shipped rotation, users on trains are logged out. What is happening?

The server rotates and the answer gets lost. The phone tries again with the old token, and the server thinks that it's a theft. The second cause is five parallel requests that all get `401` and each start a refresh.

The second one I fix in the app: one refresh at a time, and the others wait for the result.

For the first, the server must forgive one step back. Either the old token stays valid for perhaps 30 seconds, or better, until the new one has been used once. If the old token comes again before that, the server gives a fresh one and kills the one that got lost. There's still only one newest token, so a real thief is found a bit later.

I'd measure it: reuse alarms per thousand refreshes, by app version and network type. Real theft doesn't rise on release day.

### Q7. A user changes their password. What else must happen?

All other sessions end, including refresh tokens and remembered devices. The one on the current device can stay, with a new id, because the user has just proved themselves with the old password.

After a reset through email I end all of them, and the user logs in fresh, with the second factor.

I tell the user through a channel that wasn't part of the change: "Your password was changed. Wasn't you? Press here." Personal API keys and connected apps are the forgotten part. They don't depend on the password, so I show them on the same page and ask.

Technically I like one operation, "end all except this one", that every such event calls. If each feature deletes sessions in its own way, one of them will miss the refresh tokens.

### Q8. What is wrong with this code?

```python
@app.post("/login")
def login(form: LoginForm, request: Request):
    user = check_password(form.email, form.password)
    request.session["user_id"] = user.id
    request.session["role"] = user.role
    log.info("login ok session=%s", request.cookies.get("session"))
    return {"token": request.cookies.get("session")}
```

The session keeps its old id, so fixation is possible. The handler must start a new session.

The role is copied into the session. If an administrator loses the role, the session still has it until it ends. I store only the user id and read the role on each request.

The raw session id goes to the log, so everybody who can read logs can become the user. I'd log a hash.

It also returns the id in the body. The point of `HttpOnly` was that scripts can't read it, and here it's handed to them. Apart from that: a wrong password isn't handled, there's no limit on tries, and I'd ask where this framework stores the session. If it's inside the cookie, logout can't end it.

### Q9. Where should a web app keep its tokens?

Best: nowhere in the browser. A small backend of our own does the login and keeps the tokens. The browser has a session cookie with `HttpOnly`, `Secure` and `SameSite`. RFC 10017 puts this design first for business apps and for apps with personal data.

`localStorage` can be read by every script on the page, including a compromised package. Keeping the token in memory is better, but injected script can still use it or start its own login.

Honest limits: with a cookie, injected script can't steal the session, but it can send requests while the page is open. So I still need protection against script injection. And the cookie is sent automatically, so I add a check against requests from other sites, such as a required custom header.

### Q10. You run on Redis. What happens to logins when Redis goes down?

Everybody is logged out at the same moment, if the code treats an error as "no session".

An unreachable store means that we don't know, so the answer is `503`, not `401`. A `401` makes a million apps log in again, which kills the login service next.

Then the setup: a replica with automatic failover, and storage on disk, so that a restart doesn't end all sessions. The memory policy matters as well. If this Redis is also the cache and may evict any key when it's full, it evicts sessions on the busiest day. Sessions get their own instance with `noeviction` and an alarm.

For long mobile logins I keep the refresh record in Postgres, because it must not vanish.

> [!SENIOR]
> Offer the middle way for a large site: a signed cookie that is trusted for one minute between lookups. A short outage is hidden, and logout takes at most a minute. Say the number and let the product owner agree to it.

### Q11. Someone sells session cookies of your users. How do you react?

Selling cookies usually means malware on users' computers, not a hole in our server. I check that first: are the cookies from many unrelated people, and do they look like files from a browser? Or do they all come from one day and one log?

Immediately I end the sessions that are offered, or all of them if I can't tell. That's one operation, and the login service must survive the wave, so I'd do it in batches. I also remove factors and API keys added recently, because a thief with a session makes a permanent door.

Then I make a copy worth less: shorter absolute limits, fresh proof for sensitive actions, and device-bound cookies where the browser supports them.

I tell the affected users that their computer is probably infected. A new password typed on that computer is stolen again.

> [!SENIOR]
> Name what you'd look at to prove it: session hash, device, country and time for each use. If those aren't logged today, that's the first ticket after the incident.

### Q12. How would you move a mobile app from 1-year JWTs to short tokens without logging everyone out?

I add before I remove. First the server gets the refresh endpoint and the login table, and the new app version uses them.

Next, an exchange: the new app sends its old token once to a special endpoint and gets a pair. The endpoint checks the signature, that the user is still active, and that this token id wasn't exchanged before. So nobody has to type a password.

Old app versions go on with the old token for a while. I put a date on it, watch the share of requests with old tokens, and show an update message.

Then I shorten the tail: from the date on, the API refuses tokens issued before the switch. The last few percent log in again.

The risk I name: a stolen old token can be exchanged too. So the window is short, and each exchange shows up in the user's device list.

## Problem solving

### Problem 1: Choose the sessions for a clinic

Three clients: a website for patients, a tablet at the reception that five people share, and a mobile app for doctors on call. Design the session for each.

#### Solution

| | Patients, web | Reception tablet | Doctors, app |
| --- | --- | --- | --- |
| Carrier | server session, cookie | server session per person | token pair |
| Idle | 30 minutes | 2 minutes, then a PIN | 15 minutes to a biometric check |
| Absolute | 12 hours | end of the shift | 7 days |
| Fresh proof | download of a record | another person's file | prescriptions |

The shared tablet is the hard one. If five people use one login, the audit log is worthless: it says "reception" opened the file. So each person has a session, and changing between them must take two seconds, for example a badge plus a PIN. The PIN reopens an existing session on this tablet only, and five wrong tries end it.

The doctor's app must open at 3 am without a long login. The biometric check unlocks the stored refresh token on the phone, and the server still ends everything after 7 days, or at once when the phone is reported lost.

### Problem 2: The session that wouldn't die

A user presses "log out everywhere". The device list is empty, but a tablet still shows new messages. Name the likely causes and how you check each.

#### Solution

1. **An access token is still valid.** Wait for its lifetime. If the tablet stops then, it's working as designed.
2. **A long connection.** A WebSocket was checked at the start and never again. Look at the open connections of this user. On "end all", the server must close them, and it should check long connections again every few minutes.
3. **A write-back.** A slow request saved an old copy of the session. Look for a session that exists in the store and not in the index. Save only if it still exists.
4. **Push.** The messages arrive through the push service, which knows nothing about sessions. Delete the device's push token when the session ends.
5. **A cache.** The API gateway remembers "this token is fine" for some minutes. Check its setting.

Then write the test that would have found it: two clients, one ends all, and the other must fail at HTTP, WebSocket and push within the promised time.

## Recap

- The session is worth more than the password, because every check is already behind it.
- If the server has nothing to delete, logout doesn't end anything.
- 128 random bits or more, stored as a hash, never in a URL or a log.
- New id at login and at each rise in rights.
- Idle limit for the forgotten computer, absolute limit for the thief.
- Rotate refresh tokens, and accept the previous one until the new one is used. One refresh at a time in the app.
- A password change ends all other sessions, remembered devices included.
- Save a session only if it still exists.
- Device-bound cookies and tokens make a copy useless. Use them where the client can.
