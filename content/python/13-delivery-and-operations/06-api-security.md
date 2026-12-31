---
title: API Security
summary: "How the common API weaknesses appear in ordinary Python code, from broken object access and injection to SSRF and unsafe pickles, and how to prevent and test for each one."
level: senior
tags: [security, owasp, fastapi, injection, ssrf, privacy]
checked: 2026-12-23
---

## Overview

Most API security problems are not clever attacks. They are normal code that **trusts something it should not**: an id in the URL, an extra field in the JSON, a file name, a link, a package.

So one question covers most of this topic: **where does this value come from, and what can it make my server do?**

OWASP is a non-profit group that publishes lists of the most common risks. Its API Security Top 10 (the 2023 edition is the current one) is the list interviewers use. They rarely ask you to recite it. They show you an endpoint and ask what is wrong, or how you would stop that class of bug from coming back.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** certificate pinning, obfuscation and root detection make your app harder to study. They do not protect the API. Anyone can send any request with a simple script, so every rule that matters must be checked on the server.

## Where weaknesses come from

### The ten risks in plain words

| | Risk | In plain words | First defence |
| --- | --- | --- | --- |
| 1 | Object access | I can read your order | Owner in every query |
| 2 | Authentication | Weak login or token checks | Known libraries, login limits |
| 3 | Object properties | Extra fields in or out | Separate input and output models |
| 4 | Resource use | One caller uses everything | Limits on size, rate and time |
| 5 | Function access | A user calls an admin route | Deny by default |
| 6 | Business flows | Bots buy all the tickets | Limits per person, not only per IP |
| 7 | SSRF | My server fetches your URL | Check the address, limit outgoing traffic |
| 8 | Misconfiguration | Debug on, open CORS | Same checked settings everywhere |
| 9 | Inventory | Old version still running | A list of what is deployed |
| 10 | Unsafe consumption | Trusting a partner's data | Parse it into a model too |

Numbers 1, 3 and 5 are all **authorisation**. They come first because no framework can do them for you: only your code knows who owns an order.

### Trust boundaries

A **trust boundary** is a line where data passes from a place you don't control to a place you do. Validate at the line, then use the value in a safe way.

```mermaid
flowchart TD
  A["Client input"] --> B["Validate shape and size"]
  B --> C["Who is calling?"]
  C --> D["May they touch this object?"]
  D --> E{"Where does the value go?"}
  E -->|database| F["Bound parameter"]
  E -->|program| G["Argument list, no shell"]
  E -->|network| H["Checked address"]
```

People miss the last step. A value can be valid and still be dangerous in one place. `O'Brien` is a valid name, and it breaks SQL that was built with an f-string.

### Injection is one mistake with many names

SQL, command and template injection have the same cause: **data is pasted into text that another program will read as instructions**.

The cure is also the same. Send the instructions and the data **separately**:

- SQL: bound parameters, which SQLAlchemy uses by default.
- Programs: a list of arguments, without a shell.
- HTML and email: a fixed template, with the data passed as variables.

Removing "bad characters" is not a cure. You will forget one, or break a real name.

### Defence in layers

Plan for one check to fail. **Prevent** with safe defaults in code. **Limit** the damage with a database user that can't drop tables and tokens that expire. **Notice** it with alerts for many `403` or `404` answers from one account. This is called **defence in depth**.

## Code examples

### Deny by default, and test it

The Authentication and Authorisation topic shows the ownership check. The harder problem is the endpoint someone adds next month and forgets to protect.

Put the login on the **router**, so new endpoints get it for free:

```python
from typing import Annotated

from fastapi import APIRouter, Depends, FastAPI, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

USERS = {"token-ana": 7, "token-ben": 8}  # a stand-in for real tokens
INVOICES = {41: {"id": 41, "owner": 7}, 42: {"id": 42, "owner": 8}}


def current_user(
    header: Annotated[HTTPAuthorizationCredentials, Depends(HTTPBearer())],
) -> int:
    if (user_id := USERS.get(header.credentials)) is None:
        raise HTTPException(401, "Invalid token")
    return user_id


private = APIRouter(dependencies=[Depends(current_user)])


@private.get("/invoices/{invoice_id}")
def read_invoice(
    invoice_id: int, user_id: Annotated[int, Depends(current_user)]
):
    invoice = INVOICES.get(invoice_id)
    if invoice is None or invoice["owner"] != user_id:
        raise HTTPException(404, "Invoice not found")
    return invoice
```

Now a colleague adds two routes directly on the app:

```python
app = FastAPI()
app.include_router(private)


@app.get("/health")
def health():
    return {"ok": True}


@app.get("/exports/{export_id}")  # forgotten: no login
def read_export(export_id: int):
    return {"id": export_id}


PUBLIC = {("GET", "/health")}


def open_routes(app: FastAPI) -> set[tuple[str, str]]:
    return {
        (method.upper(), path)
        for path, operations in app.openapi()["paths"].items()
        for method, operation in operations.items()
        if not operation.get("security")
    }


print(open_routes(app) - PUBLIC)  # -> {('GET', '/exports/{export_id}')}
```

In CI this is one line: `assert open_routes(app) == PUBLIC`. To make a route public, someone must now edit the list, and a reviewer sees it.

It has two limits. It misses WebSockets and routes with `include_in_schema=False`. And it proves that a login is needed, not that the ownership check is right.

### Test object access with a second user

For ownership, call every route that has an id as the **wrong** user:

```python
from fastapi.testclient import TestClient

client = TestClient(app)
OWNED_BY_ANA = [("GET", "/invoices/41")]  # one line for each route with an id


def call(method: str, path: str, token: str) -> int:
    headers = {"Authorization": f"Bearer {token}"}
    return client.request(method, path, headers=headers).status_code


for method, path in OWNED_BY_ANA:
    print(call(method, path, "token-ana"))  # -> 200
    print(call(method, path, "token-ben"))  # -> 404
```

The first call matters too: without it, a route that is always `404` would pass.

### SQL: bound parameters and safe sorting

```python
import os

from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column


class Base(DeclarativeBase):
    pass


class Customer(Base):
    __tablename__ = "customers"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str]


engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.create_all(engine)
session = Session(engine)
session.add_all([Customer(name="Ana"), Customer(name="Ben")])
session.flush()

typed = "x' OR '1'='1"  # what someone typed in the search box

unsafe = text(f"SELECT id FROM customers WHERE name = '{typed}'")
safe = select(Customer.id).where(Customer.name == typed)

print(len(session.execute(unsafe).all()))  # -> 2
print(len(session.execute(safe).all()))    # -> 0
```

The f-string turned the text into part of the **condition**, so every row matched. The ORM sent the statement with a placeholder, and the value separately.

If you need `text()`, use `:name` in the string and pass the value beside it.

A parameter can hold a **value**, not a column name or `ASC`. So for sorting, let the client choose from a fixed map:

```python
SORTS = {"name": Customer.name, "newest": Customer.id.desc()}


def list_customers(sort: str):
    if sort not in SORTS:
        raise ValueError("unknown sort")
    return session.scalars(select(Customer).order_by(SORTS[sort])).all()


print([c.name for c in list_customers("newest")])  # -> ['Ben', 'Ana']
```

In FastAPI, type the parameter as `Literal["name", "newest"]`, and a wrong value gets a `422`.

### Templates: user text is data

```python
from jinja2 import Environment

env = Environment(autoescape=True)
typed = "{{ 7 * 7 }} <b>"

print(env.from_string("Hi " + typed).render())          # -> Hi 49 <b>
print(env.from_string("Hi {{ n }}").render(n=typed))    # -> Hi {{ 7 * 7 }} &lt;b&gt;
```

In the first line the user's text became **part of the template**, and the server ran it. A template can reach Python objects, so this can end in someone running code on your machine.

In the second line it is only data, and `autoescape` made the HTML harmless. Plain `Environment()` has autoescape **off**. FastAPI's `Jinja2Templates` turns it on for `.html` files.

### Mass assignment: extra fields in, private fields out

**Mass assignment** means that the client sends a field you never planned to accept, and your code saves it.

```python
from pydantic import BaseModel, ConfigDict, ValidationError


class UserUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    display_name: str | None = None


user = {"display_name": "Ana", "is_admin": False}
body = {"display_name": "Ana B.", "is_admin": True}

print({**user, **body}["is_admin"])  # -> True
try:
    UserUpdate.model_validate(body)
except ValidationError as error:
    print(error.errors()[0]["type"], error.errors()[0]["loc"])
    # -> extra_forbidden ('is_admin',)
```

By default Pydantic **ignores** unknown fields. That is already safe, if you save only what the model gives you. `extra="forbid"` also tells the client about the mistake. On a mobile API it has a risk: a newer app that sends one new field gets a `422` from an older server.

The other direction is as important. A `response_model` lists what may leave. Never return the ORM object and hope that nobody adds a `password_hash` column.

### SSRF: when your server opens the link

**SSRF** is server-side request forgery. A feature such as "import image from URL" makes **your server** send the request. Your server can reach places the user can't: internal services, the database port, or the cloud metadata address `169.254.169.254`, which can hand out credentials.

Check the **resolved address**, not the text of the URL. `https://example.com.other.example` starts correctly, and an address can be written in many forms.

```python
import ipaddress
import socket
from urllib.parse import urlsplit


class UnsafeUrl(ValueError):
    pass


def checked_address(url: str, resolve=socket.getaddrinfo) -> tuple[str, str]:
    parts = urlsplit(url)
    if parts.scheme != "https" or not parts.hostname:
        raise UnsafeUrl("only https links")
    if parts.port not in (None, 443) or parts.username:
        raise UnsafeUrl("no ports or logins")
    found = resolve(parts.hostname, 443, type=socket.SOCK_STREAM)
    addresses = [ipaddress.ip_address(row[4][0]) for row in found]
    for address in addresses:
        if not address.is_global or address.is_multicast:
            raise UnsafeUrl("address is not public")
    return parts.hostname, str(addresses[0])
```

`is_global` is a good single check: it is false for private, loopback and link-local addresses. If your network uses NAT64, also refuse `64:ff9b::/96`, which can hide a private IPv4 address. A test passes a fake resolver, so it needs no network:

```python
def fake_dns(answer: str):
    return lambda host, port, type: [(None, None, None, "", (answer, port))]


for answer in ["8.8.8.8", "10.0.0.5", "127.0.0.1", "169.254.169.254"]:
    try:
        host, ip = checked_address("https://img.example.com/a.png", fake_dns(answer))
        print("allowed", ip)
    except UnsafeUrl as error:
        print(answer, error)
```

```text
allowed 8.8.8.8
10.0.0.5 address is not public
127.0.0.1 address is not public
169.254.169.254 address is not public
```

There is still a gap. If you now give the **name** to the HTTP client, it asks DNS again, and the second answer can be different. So connect to the address you checked:

```python
import httpx

host, ip = checked_address("https://img.example.com/a.png", fake_dns("8.8.8.8"))
client = httpx.Client(follow_redirects=False, timeout=5)
request = client.build_request(
    "GET",
    f"https://{ip}/a.png",
    headers={"Host": host},
    extensions={"sni_hostname": host},  # the certificate is checked for this name
)
print(request.url.host, request.headers["Host"])  # -> 8.8.8.8 img.example.com
```

Redirects stay off, because a public page can redirect to an internal address. To follow one, run the same check on the new link. For an IPv6 address, put `[ ]` around it in the URL.

> [!SENIOR]
> Say that this code is the second-best answer. The strong control is in the **network**: fetch user links from a separate small service that has no access to internal addresses, or through an outgoing proxy. Then a mistake in the check doesn't matter much. On AWS, also require IMDSv2, which a simple forwarded `GET` can't use.

### Pickle and YAML: loading data that can run code

`pickle` rebuilds Python objects, and to do that it calls functions **named in the data**:

```python
import pickle


class Surprise:
    def __reduce__(self):
        return print, ("this ran during loads()",)


data = pickle.dumps(Surprise())
pickle.loads(data)  # -> this ran during loads()
```

So never load a pickle that another party could have written. The same risk hides in tools that use pickle inside, such as `joblib` files and some model weight formats. Use JSON with a Pydantic model instead.

For YAML, use `yaml.safe_load`. It builds only plain values such as text, numbers, lists and dicts, and raises an error for anything else.

### Limits: size, count and time

An API without limits can be stopped by one careless client. Set a limit for each resource:

```python
from typing import Annotated

from fastapi import FastAPI, Query
from fastapi.testclient import TestClient
from pydantic import BaseModel, Field

app = FastAPI(max_body_size=10_000)  # bytes, for the whole app


class Note(BaseModel):
    text: Annotated[str, Field(max_length=2_000)]


@app.post("/notes")
def create(note: Note):
    return {"length": len(note.text)}


@app.get("/notes")
def index(limit: Annotated[int, Query(ge=1, le=100)] = 20):
    return {"limit": limit}


client = TestClient(app)
print(client.post("/notes", json={"text": "a" * 50_000}).status_code)  # -> 413
print(client.post("/notes", json={"text": "a" * 5_000}).status_code)   # -> 422
print(client.get("/notes?limit=100000").status_code)                   # -> 422
```

`max_body_size` came in FastAPI 0.164, and a single route can have its own value for uploads. Keep a limit in Nginx as well, so that large bodies never reach Python.

Then add a rate limit per user and per IP address, timeouts on outgoing calls, and a `statement_timeout` in Postgres. Lists need a `max_length` too.

### CSRF: only when a cookie logs the user in

A browser adds cookies to a request **by itself**, even when another site started it. If a cookie is your login, that site can make the browser send a change. This is **cross-site request forgery**.

Browsers send an `Origin` header with every `POST`, `PUT`, `PATCH` and `DELETE`. Compare it with your own list:

```python
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.testclient import TestClient

ALLOWED = {"https://app.example.com"}


def same_site(request: Request) -> None:
    if request.method in {"GET", "HEAD", "OPTIONS"}:
        return
    if request.headers.get("origin") not in ALLOWED:
        raise HTTPException(403, "Request from an unknown site")


app = FastAPI(dependencies=[Depends(same_site)])


@app.post("/email")
def change_email():
    return {"ok": True}


client = TestClient(app)
for origin in ["https://app.example.com", "https://other.example"]:
    print(client.post("/email", headers={"Origin": origin}).status_code)
```

```text
200
403
```

Together with `SameSite=Lax` cookies this covers most apps, if a `GET` never changes anything. Put it only on routes that use the cookie. A mobile app sends no `Origin` and doesn't need this check.

### Response headers

For a JSON API, a few headers are enough. Set them in Nginx or in one small middleware:

```http
Strict-Transport-Security: max-age=31536000; includeSubDomains
X-Content-Type-Options: nosniff
Content-Security-Policy: default-src 'none'; frame-ancestors 'none'
Cache-Control: no-store
```

In order: always use HTTPS, don't guess the content type, load nothing and allow no frames, and don't store private answers. The third one breaks the `/docs` page, so give that path its own rule. `includeSubDomains` affects **every** subdomain, so check them first.

### Dependencies and automatic checks

Most of the code you deploy was written by strangers. Let machines watch it:

```bash
uv sync --locked              # exactly the versions and hashes in uv.lock
uv audit --locked             # known vulnerabilities (pip-audit does the same)
ruff check --select S .       # security rules for your own code
```

The Ruff `S` rules find several mistakes from this page: string-built SQL (`S608`), `shell=True` (`S602`) and `pickle` (`S301`).

No database knows a harmful **new** package yet. So read the exact name before you add one, and wait a few days before you take a fresh release (`exclude-newer` in uv).

### Personal data in logs

Logs are copied to more places than the database, and more people read them. Decide once what may go in:

| Data | In logs? | Instead |
| --- | --- | --- |
| Password, token, card number | Never | Nothing |
| Email, phone, exact location | No | Internal user id |
| Request and response bodies | Not by default | Field names, sizes, error codes |
| User id, order id, request id | Yes | |

For the accidental kind of leak, give a password field the Pydantic type `SecretStr`. It prints as `**********`.

Query strings are in every access log, so never put a token or an email in a URL. Give logs a retention time, such as 30 days, so that deleting a user really ends there too.

## Pitfalls and interview traps

> [!TRAP]
> **"We use random UUIDs, so nobody can guess the id."** Ids leak through links, logs, screenshots and shared lists. A hard-to-guess id is a small extra, never the permission check.

> [!TRAP]
> **"We use an ORM, so SQL injection is impossible."** It is still possible in `text()` with an f-string, `literal_column()`, and a column name taken from the request.

> [!TRAP]
> **Treating CORS as protection.** CORS only decides whether a **browser script** may read the answer. Scripts, servers and apps ignore it.

> [!TRAP]
> **Protecting the detail route and forgetting the others.** The list, the CSV export, the search and the ids inside a request body (`{"invoice_id": 42}`) need the same ownership check.

> [!WARNING]
> Never show a traceback or a database error to the client. It tells an attacker your table names and versions. Send a general message with a request id, and keep the details in the log.

## Interview questions

### Q1. How do you approach security for a new API?

I start with what could hurt us: which data is valuable, who can call the API, and where outside data enters.

Then I choose safe defaults, so that the easy way is the right way. Login is required on the router. Repositories take the user as an argument. Input and output have separate models. Limits exist from day one.

Then I make machines check it: a dependency audit, secret scanning and Ruff's security rules in CI, plus tests with a second user.

Last, I limit the damage of a mistake: least privilege for the database user, short-lived tokens, and alerts for strange patterns.

### Q2. What is broken object-level authorisation, and why is it so common?

It means the API checks **who** you are, but not whether this **object** is yours. You log in as yourself, change the id in the URL and get another person's invoice.

It is common because the endpoint works in every normal test. Frameworks and scanners can't warn you, because they don't know who owns what.

I put the owner in the query: `where(Invoice.id == id, Invoice.owner_id == user.id)`. A missing row gives `404`. I also write the test that people forget: user B asks for the object of user A.

For a product with many tenants I would add Postgres row-level security as a second wall. The cost is that the tenant must be set in each transaction.

### Q3. How does SQL injection happen when you use SQLAlchemy?

Not through the normal API. `select(User).where(User.name == value)` sends the statement and the value separately, so the value can't become SQL.

It comes back in two places. The first is `text()` with an f-string, often in a report someone wrote in a hurry. The second is dynamic sorting: names can't be parameters, so people paste a column name from the query string.

For `text()` I use `:name` parameters. For sorting I use a map from allowed words to columns. Ruff's rule `S608` finds most string-built SQL in CI.

As a second layer, the application's database user can't change the schema. A separate migration user does that.

### Q4. What does this print?

```python
from pydantic import BaseModel


class SignUp(BaseModel):
    email: str


class Account:
    def __init__(self, **data):
        self.is_admin = False
        self.__dict__.update(data)


body = {"email": "a@example.com", "is_admin": True}
print(Account(**body).is_admin)
print(Account(**SignUp(**body).model_dump()).is_admin)
```

```text
True
False
```

The first line passes the raw body to the object, so the client decided who is an admin. That is mass assignment.

In the second line the body goes through `SignUp` first. Pydantic ignores unknown fields by default, so `is_admin` never reaches the account.

So the **input model** is the protection. If I reuse one `User` model for everything, `is_admin` is in it, and the protection is gone.

### Q5. What is wrong with this code?

```python
@router.post("/avatars/import")
async def import_avatar(url: str, user: CurrentUser):
    if "localhost" in url or "127.0.0.1" in url:
        raise HTTPException(400, "Bad URL")
    async with httpx.AsyncClient(follow_redirects=True) as client:
        response = await client.get(url)
    return Response(response.content, media_type=response.headers["content-type"])
```

It is an SSRF hole. The server opens any link the user gives, and the check looks at the text only. A normal domain name can point to an internal address, and a public page can redirect to one. The answer is even sent back, so the user can read internal pages.

There is no size limit, so a huge file fills the memory. The content type comes from the other server, so our domain could serve someone else's HTML.

I would accept only `https`, resolve the name, reject non-public addresses, connect to the checked address, and turn redirects off. Then read the body in chunks up to a limit, decode it as an image, and store our own copy.

Simpler still: let the app upload the file directly.

### Q6. Why is `pickle` dangerous, and what do you use instead?

Pickle is a list of steps to rebuild objects, and a step can be "call this function". Whoever writes the bytes chooses what runs in my process.

So I accept it only between my own processes, such as in `multiprocessing`. I never use it for uploads, cookies, or messages that others can write.

People forget the cache. If Redis holds pickles and someone can write to Redis, they can run code in my service. So I store JSON and validate it with Pydantic when I read it.

For machine learning models I use the `safetensors` format, which holds only numbers.

### Q7. Do you need CSRF protection for your API?

It depends on how the user is logged in.

If the client sends a bearer token in the `Authorization` header, no. The browser never adds that header by itself, so another site can't use it. Mobile apps are in this group.

If the login is a **cookie**, yes. The browser attaches it automatically. I set `SameSite=Lax`, `Secure` and `HttpOnly`, and I check the `Origin` header on every change. A CSRF token is the classic solution and still good, mainly for server-rendered forms.

I also separate it from XSS, where foreign script runs **inside** our page. CSRF protection doesn't help there, because that script has our origin.

### Q8. How do you protect login and other sensitive endpoints from automated abuse?

First I ask what the attacker wants, because the limits are different.

For login it is usually **credential stuffing**: trying stolen email and password pairs. One IP limit isn't enough, because they use thousands of addresses. So I limit per account **and** per address, slow down after failures, and compare the total failure rate with a normal day. I avoid hard account locks, because then anyone can lock out my users. Multi-factor login or passkeys solve most of it.

For business flows, such as limited tickets, each request looks valid. There I limit per person, card or device.

Every limit returns `429` with `Retry-After`. I watch how many real users hit it, because a strict limit on a shared mobile network blocks innocent people.

### Q9. How do you handle personal data in logs and in the database?

The best protection is not to have it. I ask why we need each field and how long.

In logs I use internal ids, never emails or tokens. A redaction step in the logger is my safety net, but the real rule is an allow list: we log named fields, not whole bodies. Logs expire after a fixed time.

In the database, encryption at rest and TLS are the base. Very sensitive fields I also encrypt in the application, with the key in a key service. The cost is that I can't search them easily.

I also plan for deletion. When a user asks for it, I must know every copy: the search index, analytics, backups. So we keep a list of where personal data lives.

### Q10. On Friday afternoon a critical vulnerability is published in a package you use. What do you do?

First I find out whether we are really affected. Which services have that version? The lock files answer this. Then: do we use the vulnerable function, and can outside data reach it?

If yes, I treat it as an incident with an owner. Often there is a quick way to reduce the risk before the upgrade: turn off a feature, or block a path at the proxy.

Then I upgrade only that package with `uv lock --upgrade-package name`, run the tests and deploy. I check the logs for signs of earlier use.

If outside data can't reach the function, I say so in writing and fix it on Monday.

> [!SENIOR]
> Talk about being ready. A team that updates every week can ship a patch in an hour. A team that is two years behind has to do a migration during an incident.

### Q11. A researcher reports that any user can read other users' invoices. Lead the response.

I thank them, confirm the problem on test accounts, and open an incident with one lead and one place for notes.

**Stop it first.** If the fix is one condition in a query, I deploy it. If not, I turn the endpoint off. A missing feature is better than an open leak.

**Find the size.** The access logs show which user asked for which invoice id. I compare that with the owner, and get a list of what was really read and since when. I save those logs before they expire.

**Tell people.** Legal and the data protection owner decide about users and authorities. Under GDPR the authority must normally hear within 72 hours of us knowing, so I bring them in on the first day.

**Then fix the class.** I search for the same pattern in all endpoints and add the second-user test for each route with an id.

> [!SENIOR]
> The weak ending is "we fixed the endpoint". The strong ending is "we changed the repository so that this query can't be written without an owner, and CI proves it".

### Q12. You join a team whose API has never had a security review. What do you do in the first month?

I look for the largest risk per hour of work, not for a perfect list.

In week one I make an inventory: which services, versions and admin tools can be reached from the internet, and which secrets are where. I run the dependency audit and a secret scan, because both are quick.

Next I check authorisation by hand on the ten most sensitive endpoints, with two accounts. That usually finds real problems.

Then I add checks that stop new ones: the open-routes test, Ruff's `S` rules on changed code, and a short list of questions in the pull request template.

I start with five rules that block the build, not with 300 warnings that people learn to ignore. An outside penetration test comes later. Otherwise we pay experts to find what a script could.

## Problem solving

### Problem 1: Serve report files safely

Users download reports by name: `GET /reports/{name}`. The first version returned `FileResponse(f"/srv/reports/{name}")`, with a `{name:path}` parameter. What can go wrong? Write a function that returns a safe path.

#### Solution

A name with `..` in it leaves the folder, so a user could read the application's settings. This is **path traversal**. An absolute path is also a problem, because `Path("/a") / "/b"` is `/b`.

Resolve the final path first, then ask whether it is still inside the folder:

```python
import tempfile
from pathlib import Path

ROOT = Path(tempfile.mkdtemp()).resolve()
(ROOT / "may.pdf").write_text("report")


def report_path(name: str) -> Path | None:
    path = (ROOT / name).resolve()  # also follows symbolic links
    if not path.is_relative_to(ROOT) or not path.is_file():
        return None
    return path


for name in ["may.pdf", "../settings.ini", "/etc/hostname", "june.pdf"]:
    print(name, report_path(name) is not None)
```

```text
may.pdf True
../settings.ini False
/etc/hostname False
june.pdf False
```

A text check such as `if ".." in name` misses the absolute path.

This function still doesn't ask **whose** report it is. A better design avoids names. The client sends a report id, and the database row holds the owner and a storage key that we created. The file lives in object storage behind a short-lived signed link.

### Problem 2: Review this endpoint

Find at least five problems, the most serious first.

```python
@app.patch("/users/{user_id}")
async def update_user(user_id: int, request: Request, db: Session = Depends(get_db)):
    body = await request.json()
    logger.info("update %s: %s", user_id, body)
    user = db.get(User, user_id)
    for key, value in body.items():
        setattr(user, key, value)
    db.commit()
    return user.__dict__
```

#### Solution

1. **No login and no ownership check.** Anyone can change any user.
2. **Mass assignment.** `setattr` with the client's keys can set `is_admin`, `password_hash` or `email_verified`.
3. **Too much data in the answer.** `__dict__` includes every loaded column, the password hash too.
4. **Personal data in the log.** The whole body is written, perhaps with a new password.
5. **No validation or limits.** Any type and any size is accepted.
6. **An unknown id gives a `500`**, because `user` is `None`.
7. A blocking database call in an `async def` stops the event loop, so the API is easy to overload.

The fixed shape:

```python
@private.patch("/me", response_model=UserRead)
def update_me(change: UserUpdate, user: CurrentUser, db: Db):
    for key, value in change.model_dump(exclude_unset=True).items():
        setattr(user, key, value)
    db.commit()
    return user
```

The path has no id any more. When a user can only change their own profile, `/me` removes the ownership question completely. `UserUpdate` holds only the fields they may change, so the loop is now safe.

## Recap

- Ask of every value: where does it come from, and what can it make my server do?
- Authorisation bugs come first. Put the owner in the query, and test each route with a second user.
- Deny by default on the router, and let CI compare the open routes with a short public list.
- Injection has one cure: keep instructions and data separate. Use a fixed map for sort columns.
- Separate input and output models stop extra fields in both directions.
- For user links, check the resolved address, connect to that address, and limit outgoing traffic in the network.
- Never unpickle data from others. Use `safe_load` for YAML.
- CSRF matters for cookies, not for bearer tokens. CORS is not protection.
- Limit body size, page size, rate and time.
- Update dependencies every week in small steps, and keep personal data out of logs.
