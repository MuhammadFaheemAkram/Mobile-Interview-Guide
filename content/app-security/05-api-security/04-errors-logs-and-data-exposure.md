---
title: Errors, Logs and Data Exposure
summary: "The data that leaves through the side doors: error texts, log lines, crash trackers, caches, debug pages and the old API version that nobody switched off, with ways to find each one."
level: core
tags: [logging, error-handling, privacy, api-inventory, api-security, data-exposure]
checked: 2026-12-27
---

## Overview

A school's app can't save a new pupil. The answer is a model of good manners:

```json
{"title": "Something went wrong", "status": 500, "ref": "6878aa97b1bf"}
```

No database name, no stack trace, only a reference for support. The same moment in the team's error tracker, which 40 people and one outside company can read:

```text
IntegrityError: (psycopg.errors.UniqueViolation) duplicate key value
  violates unique constraint "pupils_parent_key"
DETAIL:  Key (parent)=(ana@example.com) already exists.
[SQL: INSERT INTO pupils (parent, born, note) VALUES (...)]
[parameters: {'parent': 'ana@example.com', 'born': datetime.date(2018, 4, 2),
 'note': 'speech therapy'}]
```

Nobody wrote a line of code that logs this child's therapy. SQLAlchemy puts the parameters of a failed statement into the exception text by default, and the tracker keeps exception texts for 90 days.

**Data exposure** is data that reaches somebody without an attack on the front door. It leaves through the ways that nobody thinks of as an output: error messages, logs, crash reports, caches, debug pages, and version 1 of an API that has been "gone" for two years.

Interviewers use this topic to see how you think about a whole system. "What do you return on an error?" is the warm-up. Then come "what is in your logs?", "who can read them?", "how would you find endpoints you've forgotten?", and "a token was logged for three weeks, what now?"

## How it works under the hood

### One error, four readers

The same failure has four readers, and each needs something else.

| Reader | Needs | Must not get |
| --- | --- | --- |
| The caller | What they can change, a reference | Tables, versions, addresses |
| Support | The same reference, a plain status | Personal data of others |
| The engineer | Stack trace, ids, timing | Passwords, tokens, notes |
| The alert | A count and an error code | Any text |

The **reference** is the bridge. The caller sees a random id, the log has the same id with the details. Support can find the failure and nobody has to send a screenshot of a stack trace.

For errors that the caller caused, be specific: "`born` must be a date in the past" helps an honest developer and tells an attacker nothing. For errors that **you** caused, be vague outside and exact inside.

### Small differences are answers too

An API can leak without printing anything. If a login says "unknown user" for one address and "wrong password" for another, anybody can find out who has an account. For a dating site, a clinic or a debt adviser, that is the secret itself. This is called **enumeration**.

The difference can be in the text, the status code, the size of the answer or the time. A login that returns after 2 ms for an unknown user and after 200 ms for a known one says it just as clearly, because only one of them calculated a password hash.

So decide where existence is private:

- **Login, reset, sign-up:** the same answer and about the same time. The details go into the e-mail: "you already have an account".
- **Another customer's object:** `404`, the same as for an id that doesn't exist.
- **Inside a team or company:** `403` with a clear text is friendlier, since people know that the document exists.

### How secrets get into logs

Hardly anybody writes `log(password)`. It happens by one of these ways:

| Way in | Example |
| --- | --- |
| URLs | `/reset?token=...` in every access log |
| "Log the request" | Headers with tokens, whole bodies |
| Exceptions | SQL parameters, a parser that quotes its input |
| Objects | `log.info(user)` prints all fields |
| Tools | Crash reporter, session replay, analytics SDK |

A log line is then **copied**: to the collector, the search system, the archive, the laptop of whoever investigates. The database has 5 people with access and an audit. The log search has the whole company, and no one asks why somebody reads it.

> **Coming from mobile or backend:** your app has the same side doors. An HTTP logger left on in a release build prints `Authorization` headers to the device log, and a crash report can include the last requests. OkHttp's logging interceptor has `redactHeader("Authorization")` for this reason.

### Allow, don't hunt

There are two ways to keep logs clean. **Redaction** searches a finished line for bad things and hides them. An **allowlist** decides which fields may be logged at all.

Redaction finds what you thought of. It knows `password`, and then someone adds a field `pin`. An allowlist fails in the safe direction: a new field is missing in the log until someone adds it.

So the rule is: log an event name and named fields, never a whole object or body. Redaction stays behind it as a net.

And log **enough**. If a customer asks "who opened my file?", you need the caller, the action, the object's id, the result and the time. OWASP lists missing logging and alerting as a risk of its own (A09:2025). The ids answer the question, the content isn't needed.

### What you serve without knowing

You can only protect what you know. These are usually missing from the list:

- **Old versions.** `/v1` still runs for some old apps. It never got the ownership check that `/v2` has.
- **Debug and admin pages:** metrics, profilers, API documentation, a health page that prints settings.
- **Copies:** a test system with last month's production data and the password `test`.
- **Caches.** If a personal answer is stored by a shared cache, the next person gets it. Send `Cache-Control: no-store` for personal data, and check that the CDN obeys. The topic API Gateway, CloudFront and the Edge in the DevOps track shows how it can fail.

OWASP calls this improper inventory management (API9:2023). The boring cure is a list made by machines and compared with real traffic.

```mermaid
flowchart TD
  B["Route seen in traffic"] --> C{"In the description?"}
  C -->|yes| F["Known"]
  C -->|no| D["Forgotten door"]
  D --> E["Owner or end date"]
```

## Code examples

### Stop the database library from quoting data

One option in SQLAlchemy, and the parameters are gone:

```python
engine = create_engine(os.environ["DATABASE_URL"], hide_parameters=True)
```

```text
DETAIL:  Key (parent)=(ana@example.com) already exists.
[SQL: INSERT INTO pupils (parent, born, note) VALUES (...)]
[SQL parameters hidden due to hide_parameters=True]
```

Better, and still not clean. The `DETAIL` line comes from Postgres itself, and it also stands in the database's own log. There, `log_error_verbosity = terse` drops it.

The `STATEMENT` line in that log is another way out. psycopg 3 sends the values separately, so it shows `$1, $2, $3`. psycopg 2 writes them into the SQL, and the therapy note is in the log again, `terse` or not. `log_min_error_statement = panic` turns the line off.

In your code, catch the error you expect and log only the safe parts:

```python
except IntegrityError as error:
    name = error.orig.diag.constraint_name  # psycopg
    log.info("pupil_not_saved constraint=%s", name)
    if name != "pupils_parent_key":
        raise  # another fault, not a duplicate
    raise HTTPException(409, "This parent already has an account") from None
```

Whether that `409` is right is the question of enumeration again. For a teacher who is logged in, it helps. On a public sign-up page, it tells strangers who is registered.

### One handler for everything unexpected

```python
import logging
import uuid

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

log = logging.getLogger("api")
app = FastAPI(openapi_url=None)  # no /docs and no schema for strangers


@app.exception_handler(Exception)
async def unexpected(request: Request, error: Exception) -> JSONResponse:
    ref = uuid.uuid4().hex[:12]
    log.error("ref=%s %s %s", ref, request.method, request.url.path, exc_info=error)
    body = {"title": "Something went wrong", "status": 500, "ref": ref}
    return JSONResponse(body, 500, media_type="application/problem+json")
```

A route that fails with `could not connect to 10.20.4.8:5432 as school_app` now returns a clean answer like the one at the top. The address and the user name are only in the log. The log line has the **path**, not the full URL, so a token in the query string stays out.

### A net under the logs

This formatter cleans the finished text, so it also covers arguments and stack traces:

```python
import logging
import re

NAMES = r"password|passwd|secret|token|authorization|api[_-]?key|cookie|session|otp"
RULES = [
    (re.compile(r"\bBearer\s+[\w.~+/=-]+", re.I), "Bearer [hidden]"),
    (re.compile(r"\beyJ[\w-]+\.[\w-]+\.[\w-]*"), "[jwt]"),
    (re.compile(r"\bschool_(?:live|test)_([0-9a-f]{12})_[\w-]+"), r"[key \1]"),
    (re.compile(rf"""(["']?\b\w*(?:{NAMES})["']?\s*[:=]\s*)"""
                r"""("[^"]*"|'[^']*'|(?:(?:Basic|DPoP) )?[^\s,;&}\[]+)""", re.I),
     r"\1[hidden]"),
    (re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+"), "[email]"),
]


def clean(text: str) -> str:
    for pattern, replacement in RULES:
        text = pattern.sub(replacement, text)
    return text


class RedactingFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        return clean(super().format(record))
```

Six lines from a test:

```text
calling /results with {'Authorization': [hidden], 'lab': 7}
GET /reset?token=[hidden]&lang=en
key [key 3225da264d50] used by [email]
ValueError: bad row: {'password': [hidden], 'age': 38}
tokens used: 451, token_count=12
parent said her password is winter-coat-9
```

The fifth line is fine: the filter doesn't destroy useful numbers. The sixth is the honest limit. No pattern understands a sentence, so free text that people typed doesn't belong in a log at all.

Two details decide if this works. In Python, put it on the **handler**, as a formatter. A filter on the root **logger** sees only what is logged directly there: in my test, a line from `getLogger("shop.login")` went past it untouched.

And look for loggers that bring their own handler. Uvicorn does. Even with this formatter on the root, its access log showed `GET /x?token=9f2c61`, and its error log the full exception. Give its loggers your formatter too, with `--log-config`.

### A test with a canary

You can't review every line for ever. So send a value that exists nowhere else and look for it at the end:

```python
@pytest.mark.parametrize("field", ["password", "pin"])
def test_secret_stays_out_of_the_log(lines, field):
    client = TestClient(app, raise_server_exceptions=False)
    client.post("/login", json={"user": "ana", field: "canary-7c1e"})
    assert "canary-7c1e" not in lines.getvalue()
```

`lines` is a fixture that collects everything the formatter writes. The handler under test had one bad line, `log.info("login body %s", await request.json())`:

```text
FAILED test_canary.py::test_secret_stays_out_of_the_log[pin]
1 failed, 1 passed
```

`password` was caught by the net, and `pin` wasn't. The fix isn't a longer list of names. It's to stop logging the body. In a test system, do the same with real tools: log in with a canary password and search for it in the log system, the error tracker and the analytics.

### Find the doors that nobody described

This script compares the API description with an access log and prints what was answered although nobody described it:

```python
import json
import re
from collections import Counter

described = json.load(open("openapi.json"))["paths"]
patterns = [
    (method.upper(), re.compile(re.sub(r"\{[^}]+\}", "[^/]+", path) + "$"))
    for path, methods in described.items() for method in methods
]
unknown = Counter()
for line in open("access.log"):
    if not (hit := re.search(r'"([A-Z]+) ([^ ?"]+)[^"]*" (\d{3})', line)):
        continue
    method, path, status = hit.groups()
    if status == "404" or any(m == method and p.match(path) for m, p in patterns):
        continue
    unknown[f"{method} {re.sub(r'/\d+', '/{n}', path)} {status}"] += 1
for route, count in unknown.most_common():
    print(f"{count:6} {route}")
```

With a generated log of about 13,700 lines for a small API:

```text
  1412 GET /v1/pupils/{n} 200
    96 GET /metrics 200
     3 GET /debug/pprof/heap 200
```

Each line is a question for a person. Who still uses `/v1`? Why can the internet read `/metrics`? And the last one is typical for Go: a single import, `_ "net/http/pprof"`, adds profiling pages to the default server, and a heap profile answers anyone who asks.

For the old version, tell its users in a way that programs can read. `Deprecation` (RFC 9745) says since when, `Sunset` (RFC 8594) when it stops:

```http
Deprecation: @1798761600
Sunset: Wed, 30 Jun 2027 23:59:59 GMT
```

Until that day, `/v1` gets the same security fixes as `/v2`. If you can't afford that, you can't afford to keep it running.

## Pitfalls and interview traps

> [!TRAP]
> **"The user sees a generic message, so we're safe."** The details moved to the log and the tracker. Ask who can read those, for how long, and what an exception text contains.

> [!TRAP]
> **Debug mode in production.** Flask's debugger or Django's debug page shows code, settings and variables to strangers, and an interactive debugger can run code. Make the start fail if the flag is on in production.

> [!TRAP]
> **Hiding fields in the app.** If the API sends `internal_note` and the screen doesn't show it, it has still been sent. Everybody can read the response with a proxy tool.

> [!TRAP]
> **"It's only an internal log."** A log that holds tokens is a list of keys. Whoever reads it can act as those users until the tokens end.

> [!TRAP]
> **Writing user text into plain log lines.** A name that contains a line break can fake a second entry, such as `login ok user=admin`. Write JSON, where the line break is escaped.

## Interview questions

### Q1. What should an API return when something goes wrong?

It depends on whose fault it is.

If the caller made the mistake, a `4xx` with a clear reason: which field, which rule, a stable error code that the app can use. That's helpful and reveals nothing.

If it's our fault, a `500` with a general message and a **reference**, a random id. The same id is in our log next to the stack trace. So support can find the case, and the caller learns nothing about tables, versions or internal addresses.

I use one format for all errors, such as Problem Details (RFC 9457), and one central handler. If each endpoint builds its own error, sooner or later one of them returns the exception text.

I also test it. One test makes a route fail and checks that the answer contains no part of the exception.

### Q2. What must never be in a log, and what should be there?

Never: passwords, tokens, API keys, session ids, one-time codes, full card numbers. A log is read by many people, copied to several systems and kept for months.

Not by default: e-mail addresses, names, health or money details, free text and whole request bodies. An internal user id does the same job.

What **should** be there: time, event name, caller's id, action, the object's id, the result, a request id and how long it took. For security, I want failed logins, refused access, changes of rights and exports. Without them I can't answer "who read this file?" after an incident.

So it's not "log less". It's named fields instead of whole objects. And logs have an end, for example 30 days for detailed ones, longer for a small audit log with stricter access.

### Q3. How do you prevent secrets from reaching the logs?

In three layers.

First, design. Secrets aren't in URLs, and we log chosen fields, never a body or an object. A type like Pydantic's `SecretStr` prints stars instead of the value.

Second, a net. A formatter or a processor in the pipeline hides known patterns: bearer tokens, our own key format, fields called `password`. I know that it misses things. It finds only what somebody listed, so a new field `pin` goes through.

Third, proof. A test sends a canary value through login and payment, and fails if it appears anywhere in the output. In the test environment I repeat this against the real log system, the error tracker and the analytics tool, because each has its own way in.

If a secret gets through anyway, I treat it as leaked. I replace it first and clean the log afterwards.

### Q4. What is wrong with this error handling?

```python
@app.exception_handler(Exception)
async def failed(request: Request, error: Exception):
    log.error("failed: %s headers=%s", request.url, dict(request.headers))
    return JSONResponse({"error": str(error), "type": type(error).__name__}, 200)
```

The answer contains `str(error)`. For a database error, that can be the SQL, the values, an internal address and a user name.

The log line has all headers, so each failure writes a valid access token or session cookie into the log. The full URL can hold a token in the query.

The status is `200`. Monitoring sees no errors, a cache may store the answer, and apps treat it as success.

And the useful part is missing: no stack trace, no reference to connect a complaint with a line.

I'd return `500` with a general text and a random reference, and log the reference, the method, the path without query and the exception with `exc_info`. The headers I log are a short fixed list, such as the app version.

### Q5. How can an API reveal who has an account, even with good error messages?

Through any difference. "Wrong password" against "unknown user" is the obvious one. A sign-up form that says "this e-mail is taken", or a reset that says "no such user", gives the same information.

It also works without text: another status code, a longer answer, or time. If the password hash is calculated only for existing users, unknown ones come back much faster.

I return the same text and code, and calculate a hash of a dummy password when the user doesn't exist. For sign-up and reset, the page always says "check your inbox", and the mail explains the case.

It has a cost. People with a typing mistake wait for a mail that never comes. So I decide by product: for a clinic it's worth it, for a public forum where user names are visible anyway, it isn't. And I add a rate limit, because a tiny difference needs many requests to measure.

### Q6. The mobile team says that the API returns more fields than the app shows. Is that a security problem?

Yes, if the caller shouldn't have those fields. The app is only one reader of the answer. Everyone can look at the traffic of their own phone with a proxy tool, so "the screen doesn't show it" protects nothing.

It happens when the endpoint returns the database object. Then each new column is public on the day it's added: an internal note, a risk score, another person's phone number.

I use an explicit output model for each answer, with the fields listed. If staff and customers need different fields, there are two models and not one with a flag in the app.

To find old cases, I go through the most used endpoints with a normal account and ask for each field "who needs this?". A test that compares the list of keys with a fixed list keeps it that way.

There's a bonus: smaller answers are faster on a phone.

### Q7. How do you find API endpoints that your company has forgotten?

I compare what we **say** with what we **serve**.

From the inside: the routes of each service, the rules in the gateway and load balancers, DNS names, cloud accounts. From traffic: the paths in the access logs that got an answer. A small script matches them with the API description and prints the rest. That usually shows an old version, a metrics page and something with "test" in its name.

From the outside: names in public certificate logs, where nearly every certificate from a public authority is listed (a wildcard hides the single names), and old app versions, whose addresses can still be read.

For each find there's a decision: an owner and normal security, or an end date. "Nobody knows" means we block it in a quiet hour with a way back, and see who calls.

To keep it clean, the pipeline refuses routes that aren't in the description, and the comparison runs every week.

### Q8. How do you retire an old API version that some mobile apps still use?

First I measure: which app versions call `/v1`, how many people, and which routes. Often it's three routes, not fifty.

Then I tell the clients. The answers carry `Deprecation` and `Sunset` headers, partners get a mail with a date, and the app shows "please update" for old versions. For that, the app must have a minimum version check that was built in **years before**. If it's missing, I add it now.

Before the end, I turn `/v1` off for an hour in a quiet time, and again for a day. The complaints show who was missed. Then it answers `410` with a clear text.

While it lives, it gets every security fix. The best way is that `/v1` is only a thin translation over the same code as `/v2`, so an ownership check can't be in one and not in the other.

For a few old devices that can't update, I'd rather keep one safe route than the whole version.

### Q9. You find that access tokens were written to the logs for three weeks. What do you do?

First I stop it: a fix, or a rule in the log collector that drops the field, which is often faster.

Then I treat the tokens as leaked. If they live for 15 minutes, nearly all are dead. Refresh tokens or session ids are different: I revoke those that were logged in that time, and people log in again. It's unpleasant, so I tell support first.

Next: who could read these logs? People with access, exports, the outside company that runs the log system. I look at the access records and search for unusual use of accounts in the period.

Then I delete the lines, including archives and copies. I note the facts and bring in the person responsible for data protection, because whether we must report depends on who could read what.

Last, the class: a canary test in the pipeline, named fields instead of headers, and shorter token lives.

> [!SENIOR]
> Say the order aloud: stop, revoke, find out who read it, clean, prevent. Many people begin with cleaning, and destroy the evidence for the third step.

### Q10. Developers want full request bodies in the logs to debug faster. Security says no. How do you decide?

Both have a point. Without details, a bug takes days. With all bodies, the log becomes a second database without its protection.

I ask which questions they can't answer today. Usually it's "which fields were sent?" and "why was it refused?". For that we log the field names, the sizes, the rule that failed and an id. No values.

For rare hard cases we build a **controlled** way: capture bodies for one test account or one customer who agreed, for one hour, into a separate store that few people can read and that empties itself after a day. Turning it on leaves a record.

Then I look after a month: do they still need more? Often the real problem was vague error codes, and those we can improve at once.

The decision is written down with an owner, so the next team doesn't begin the discussion again.

### Q11. A security review says "sensitive data in logs" for 25 services. How do you fix that as a team lead?

I don't send 25 teams a list and hope. I look for the shared part.

Most lines come from few sources: the HTTP middleware, the database library, the error tracker's default settings. If the services use a common logging package, I change it there: path without query, a fixed list of headers, parameters hidden. That cleans most of it with one upgrade.

At the same time, the log collector gets a rule that hides our key format and bearer tokens. That covers the services that upgrade late, and it's in one place.

Then I rank the rest. Tokens and health data this week, e-mail addresses this quarter.

To keep it, each service runs the canary test from a template, and a scanner on the log system counts matches per service. That number goes to the teams every week.

I also cut the time that logs are kept. It costs nothing and makes every remaining mistake smaller.

## Problem solving

### Problem 1: Read this response like a reviewer

A logged-in parent opens the profile of their child. List everything that shouldn't be in this answer, and say what each item gives to a stranger or a curious parent.

```http
HTTP/1.1 200 OK
Server: nginx/1.24.0
X-Debug-Query-Count: 14
Cache-Control: public, max-age=300

{"id": 1041, "name": "Mia", "teacher": {"name": "T. Berg",
 "phone_private": "+49 151 0000000"}, "parents": [{"email": "ana@example.com",
 "password_hash": "$argon2id$v=19$..."}], "note_internal": "talk to youth office",
 "photo": "https://files.example.com/mia.jpg?sig=ab12&expires=2099-01-01"}
```

#### Solution

From worst to least:

1. **`password_hash`.** Whoever has it can try passwords offline, without your rate limit. The whole user object was returned.
2. **`note_internal`.** Very private and possibly dangerous for the child, if the wrong parent reads it.
3. **`Cache-Control: public`.** A shared cache may give this answer to the next person. It should be `no-store`.
4. **`phone_private`** of the teacher, and the other parent's e-mail. After a separation, that can be a real risk.
5. **The photo link** is valid until 2099. Anyone who gets it can see the picture. Make it valid for minutes.
6. **`Server` and `X-Debug-Query-Count`.** Small: a version to look up, and a sign that debug code runs in production.
7. **`id: 1041`** isn't a leak, but a number to count up. It's only safe if the ownership check is right, so test with a second account.

The fix isn't deleting seven things. It's one output model for "parent sees child", with the fields listed, `no-store` as the default for all personal routes, and a test that compares the keys with a fixed list.

## Recap

- An error has four readers. The caller gets a reference, the log gets the details, the alert gets a number.
- Exception texts carry data. Database libraries quote parameters, and Postgres quotes the duplicate key.
- Differences in text, status, size or time reveal who has an account.
- Log named fields, never bodies or objects. Redaction is the net, and it misses new names.
- Put the redaction on the handler, and check servers and libraries that bring their own.
- Send a canary through the system and search for it. That tests the logs you forgot.
- The app isn't a filter. List the output fields on the server.
- Compare the API description with real traffic, and give every unknown route an owner or an end.
- After a leak into logs: stop, revoke, find out who read it, clean, prevent.
