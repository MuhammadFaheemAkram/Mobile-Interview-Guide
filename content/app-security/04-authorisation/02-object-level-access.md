---
title: Object-Level Access
summary: "The weakness that leads every API list: a valid user, a valid request, someone else's data. Object, function and field checks, queries that carry the owner, and the test that finds the gaps."
level: senior
tags: [authorisation, bola, idor, mass-assignment, fastapi, sqlalchemy]
checked: 2026-12-27
---

## Overview

The reviewer looked for the access check, found it in the first line, and approved:

```python
@app.get("/accounts/{account_id}/parcels/{parcel_id}")
def read_parcel(account_id: int, parcel_id: int, user: User, session: Db):
    require_member(session, user, account_id)
    parcel = session.get(Parcel, parcel_id)
    if parcel is None:
        raise HTTPException(404, "Not found")
    return {"id": parcel.id, "street": parcel.street}
```

Ana belongs to account 3. Parcel 9120 belongs to account 8:

```text
GET /accounts/8/parcels/9120   404
GET /accounts/3/parcels/9120   200  {"id":9120,"street":"4 Mill Lane"}
```

The check is there, and it's correct. It's about account 3. The parcel was loaded by its own id, and nobody asked whether the two belong together.

This is **broken object-level authorisation (BOLA)**: the server knows who you are and forgets to ask whether *this* object is yours. The older name is IDOR, insecure direct object reference. It's number one in the OWASP API list (2023 edition), and broken access control is number one in the general Top 10 of 2025.

Interviewers show you an endpoint like this one and wait. After that they ask how you'd make the mistake hard to repeat over 80 endpoints, and how a test can find it.

## How it works under the hood

### Three levels in one request

One line, `PATCH /parcels/9121 {"price_cents": 1}`, needs three separate answers:

| Level | Question | If it's missing |
| --- | --- | --- |
| Function | May this caller change parcels at all? | A viewer edits, a user calls an admin route |
| Object | May they touch parcel 9121? | Another customer's parcel |
| Field | May they set `price_cents`? | They choose their own price |

OWASP lists them as API5, API1 and API3. The field level goes both ways. Too much accepted is called **mass assignment**, too much returned is **excessive data exposure**.

A pass on one level says nothing about the others.

### Why every test is green

The feature works. Each test logs in one user, creates one parcel and reads it back. The developer's own account owns everything in the development database.

Scanners don't help much. To a scanner, `200` with a parcel in it is a healthy answer. Only your data knows that it went to the wrong person.

So this bug isn't found by looking at one request. It's found by sending the **same request as a second person**.

### Where ids hide

People protect the detail route, because the id is in plain sight. The others get forgotten:

| Place | Example |
| --- | --- |
| Second id in the path | `/accounts/3/parcels/9120` |
| Body | `{"parcel_ids": [9121, 9120]}` |
| Reference to another object | `{"pickup_address_id": 77}` |
| Filter or search | `?account_id=8` |
| Export, report, file name | `/exports/2026-08-8.csv` |
| Other channels | WebSocket topics, GraphQL ids, queue messages |

The third is sneaky. Ana creates her own parcel, and points it at Ben's address 77. Everything she writes is hers. Then she reads her parcel, and the answer includes the address.

### Put the question into the query

The pattern "load it, then compare the owner" works until someone forgets the second half. It's safer to make the wrong row impossible to load:

```mermaid
flowchart TD
  A["Id from the request"] --> B["Query with the caller's limits"]
  B --> C{"Row found?"}
  C -->|no| D["404"]
  C -->|yes| E{"Action allowed?"}
  E -->|no| F["403"]
  E -->|yes| G["Do it, allowed fields only"]
```

The limits come from the login session, never from the request. An `account_id` in the URL may choose among accounts, but it proves nothing.

The same function serves the list, the detail route, the export and the search. If the rule changes, it changes in one place.

### 404 or 403

Answer `404` when the caller can't see the object at all. A `403` would confirm that it exists. That's a small leak for parcel numbers, and a serious one for `/patients/anna.meyer@example.com`.

Answer `403` when they can see it and lack the right for this action. A viewer who can read the parcel gains nothing from a fake `404`, and support gets confused calls.

Other answers can give it away too: `409 name already taken`, a slower response, or an error text with a name in it.

### Random ids are a seat belt, not a lock

With ids 9120, 9121, 9122, one missing check gives away the whole table to a small loop. With random UUIDs (version 4, 122 random bits) nobody can guess the next one. The same bug then hurts far less.

It's still a bug. Ids travel in links, screenshots, logs, support tickets and other people's API answers. Use hard-to-guess ids to limit the damage, and check as if they were public.

UUID version 7 is popular because it's sorted by time and friendly to indexes. It also tells everyone who sees it when the row was created, to the millisecond.

### The second wall

Even with a good pattern, somebody will write a raw query in a hurry. Postgres can add the condition itself with **row-level security**: a rule on the table that hides rows. It fits best where the rule is simple and the same everywhere, such as "only rows of this customer". The Multi-Tenant Isolation topic shows it, together with the ways it silently doesn't work.

Fine rules, like "a viewer may not change", stay in the application. Two copies of a complicated rule will soon disagree.

## Code examples

### Models, and one function that knows the rule

```python
from sqlalchemy import Select, select
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class Member(Base):                         # who works for which account
    __tablename__ = "members"
    account_id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(primary_key=True)
    role: Mapped[str]                       # "viewer" or "manager"


class Parcel(Base):
    __tablename__ = "parcels"
    id: Mapped[int] = mapped_column(primary_key=True)
    account_id: Mapped[int] = mapped_column(index=True)
    street: Mapped[str]
    price_cents: Mapped[int]
    risk_note: Mapped[str] = mapped_column(default="")   # for our staff only


def parcels_of(user_id: int) -> Select[tuple[Parcel]]:
    accounts = select(Member.account_id).where(Member.user_id == user_id)
    return select(Parcel).where(Parcel.account_id.in_(accounts))
```

`parcels_of` returns a query, not rows. Each caller adds its own filter, order and limit, and none of them can lose the owner. The membership is read from the table on every call, so a removed colleague is out at once.

### Endpoints that can't skip it

```python
def visible_parcel(session: Session, user_id: int, parcel_id: int) -> Parcel:
    query = parcels_of(user_id).where(Parcel.id == parcel_id)
    if (parcel := session.scalar(query)) is None:
        raise HTTPException(404, "Parcel not found")
    return parcel


class ParcelOut(BaseModel):                  # what may leave
    model_config = ConfigDict(from_attributes=True)
    id: int
    street: str


class ParcelChange(BaseModel):               # what may come in
    model_config = ConfigDict(extra="forbid")
    street: str = Field("", min_length=1, max_length=120)  # may be left out, not null


@app.get("/parcels", response_model=list[ParcelOut])
def list_parcels(user: User, session: Db):
    return session.scalars(parcels_of(user).order_by(Parcel.id).limit(100)).all()


@app.get("/parcels/{parcel_id}", response_model=ParcelOut)
def read_parcel(parcel_id: int, user: User, session: Db):
    return visible_parcel(session, user, parcel_id)
```

`User` and `Db` are ordinary dependencies: the id of the logged-in person and a database session. The account has left the URL. It wasn't needed, and it invited the bug.

The change needs all three levels:

```python
@app.patch("/parcels/{parcel_id}", response_model=ParcelOut)
def change_parcel(parcel_id: int, body: ParcelChange, user: User, session: Db):
    parcel = visible_parcel(session, user, parcel_id)               # object
    if session.get(Member, (parcel.account_id, user)).role != "manager":
        raise HTTPException(403, "Only a manager can change a parcel")  # function
    for name, value in body.model_dump(exclude_unset=True).items():  # fields
        setattr(parcel, name, value)
    session.commit()
    return parcel
```

Vic is a viewer of account 3, Ana a manager. Real answers:

```text
vic  GET   /parcels/9121                          200
vic  PATCH /parcels/9121 {"street":"1 New Road"}  403
ana  PATCH /parcels/9121 {"street":"1 New Road"}  200
ana  PATCH /parcels/9121 {"price_cents":1}        422  extra_forbidden
ana  GET   /parcels/9120                          404
```

`setattr` in a loop is safe here only because `ParcelChange` lists the fields. Loop over the raw JSON, and `account_id` becomes editable.

The empty default for `street` is never written, because `exclude_unset` skips a field that wasn't sent. With `str | None` instead, a client could send `null`, and the database would answer with an error `500`.

### Many ids in one call

For a bulk action, load through the same function and count:

```python
def visible_parcels(session: Session, user_id: int, ids: set[int]) -> list[Parcel]:
    query = parcels_of(user_id).where(Parcel.id.in_(ids))
    parcels = session.scalars(query).all()
    if len(parcels) != len(ids):
        raise HTTPException(404, "At least one parcel was not found")
    return list(parcels)


print(len(visible_parcels(session, 7, {9121})))   # -> 1
visible_parcels(session, 7, {9121, 9120})         # -> HTTPException 404
```

Refusing the whole call is easier to reason about than doing half of it. Set a maximum size on the list in the input model as well.

### A test that knows every route

One table, with each route and what three people should get. Ben belongs to another account:

```python
MARK = "High Street"      # text that only parcel 9121 of account 3 contains
TOKENS = ["token-ben", "token-vic", "token-ana"]
TABLE = {   # route: (body, stranger, viewer, manager)
    ("GET", "/parcels"): (None, 200, 200, 200),
    ("GET", "/parcels/{parcel_id}"): (None, 404, 200, 200),
    ("PATCH", "/parcels/{parcel_id}"): ({}, 404, 403, 200),
}


def routes() -> set[tuple[str, str]]:
    paths = app.openapi()["paths"]
    return {(m.upper(), p) for p, operations in paths.items() for m in operations}


def test_every_route_is_in_the_table():
    assert routes() == set(TABLE)


@pytest.mark.parametrize("route", TABLE)
def test_who_may_call_it(route):
    (method, path), (body, *expected) = route, TABLE[route]
    url = path.replace("{parcel_id}", "9121")
    answers = [client.request(method, url, json=body,
                              headers={"Authorization": f"Bearer {token}"})
               for token in TOKENS]
    assert [answer.status_code for answer in answers] == expected
    assert MARK not in answers[0].text      # also catches lists and errors
```

A colleague adds `/parcels/{parcel_id}/label` and loads the parcel by id alone. The build stops before anyone has to think of a test:

```text
FAILED test_every_route_is_in_the_table
  Extra items in the left set:
  ('GET', '/parcels/{parcel_id}/label')
```

Status codes aren't enough for lists: a list always answers `200`. The marker finds a leak there. This is the result with `select(Parcel)` in the list route:

```text
FAILED test_who_may_call_it[route0]
  assert 'High Street' not in '[{"id":9120...gh Street"}]'
```

Two rules keep this test honest. The bodies must be valid, since a `422` would hide a missing check. And at least one person must succeed, or a broken route passes as "secure".

It can't see routes hidden from the OpenAPI document, WebSockets or queue workers. Keep a short list of those and test them by hand-written cases.

### Watching for someone who walks through ids

Log the caller, the route pattern, the object id and the result, without personal data. Then a query answers "who got many different `404`s in an hour?":

```python
suspicious = (
    select(AccessLog.user_id, func.count(distinct(AccessLog.object_id)))
    .where(AccessLog.status == 404, AccessLog.at > an_hour_ago)
    .group_by(AccessLog.user_id)
    .having(func.count(distinct(AccessLog.object_id)) > 50)
)
```

This finds people who are being refused. If your check is missing, they get `200`, and this alert stays quiet. So also watch for one user reading far more **different** objects than others, and set the limit from your own numbers.

## Pitfalls and interview traps

> [!TRAP]
> **Checking one id and using another.** In a nested path every id must be tied to the next: this account, and this parcel *of this account*. The easiest fix is one query that contains both.

> [!TRAP]
> **"The ids are UUIDs, so it's fine."** They limit the damage of a missing check. They don't replace it, because ids are copied into links, logs and tickets.

> [!TRAP]
> **Filtering after the page was cut.** Loading 20 rows and then removing the foreign ones gives short pages, and a total that counts other people's data. Filter in the query.

> [!TRAP]
> **Hiding a field in the app.** If the JSON contains `risk_note`, the user has it, whatever the screen shows. The output model is the list of what may leave.

> [!TRAP]
> **One test user.** A green test suite with a single account proves nothing about this weakness. Every object needs an owner, a colleague with fewer rights and a stranger.

## Interview questions

### Q1. What is broken object-level authorisation, and how is it different from broken function-level authorisation?

At object level, the caller may use the feature, but not on this object. I can read invoices, and by changing the id I read yours. At function level, the caller may not use the feature at all: a normal user calls the admin route for refunds, and it works because only the button was hidden.

There's a third level, the field. I may edit my profile, but I add `"role": "admin"` to the JSON and the server saves it.

The fixes differ. Function level is a rule per route, and it can be declared in one place with "no" as the default. Object level needs the data, so it belongs in the query. Field level needs separate models for what comes in and what goes out.

Object level is the most common because no framework can guess who owns a row.

### Q2. Why don't scanners and normal tests find broken object-level authorisation?

Because every single request looks healthy. The login is valid, the input is valid, the answer is `200` with well-formed JSON. The error is in the relation between the caller and the object, and only our own data knows that relation.

Normal tests use one user who owns everything, so they can't fail.

What finds it is a comparison: send the same request as the owner, as a colleague with fewer rights and as a stranger, and compare. Some tools can replay traffic with a second login, and that's useful in a pentest. But they need two prepared accounts and someone who knows which answers are public.

So I build it into our own tests, with a table of routes and expected answers. The build fails when a route isn't in the table. That catches the endpoint someone adds next month.

### Q3. Would you return 403 or 404 for an object the user may not access?

If the user can't see the object at all, I return `404`, the same answer as for an id that doesn't exist. A `403` confirms that it exists, and with ids such as email addresses or company names that's already information.

If the user can see it but may not do this action, I return `403`. A viewer who opens a document and presses "delete" should be told that they lack the right. A `404` there only creates support tickets.

I check that the two `404`s are really the same: same body, same headers. Response time can differ slightly, and I'd only work on that for sensitive data.

In the log I keep the difference. A query limited to the caller can't tell me which case it was, so on a miss a second lookup by id, only for the log, records "exists, refused". That's the signal I want to alert on.

### Q4. Our ids are random UUIDs. Do we still need the check?

Yes. A random id is hard to guess, but it isn't secret. It appears in links that people forward, in browser history, in analytics, in screenshots for support, and in our own answers: a comment may contain the id of its author.

An id also can't be taken back. When a colleague leaves the company, they still know the ids of the documents they opened. Only a check at the moment of the request closes that door.

I still like random ids, because they change the size of an accident. In 2025 researchers showed that a hiring chatbot's API returned other applicants' data when they changed a number, and the numbers went up to about 64 million. With random ids the same missing check would have been much harder to use at that scale.

So: random ids to limit the damage, the check to prevent it.

### Q5. What is wrong with this endpoint?

```python
@app.patch("/projects/{project_id}/tasks/{task_id}")
def update_task(project_id: int, task_id: int, body: dict, user: User, db: Db):
    if not is_member(db, user.id, project_id):
        raise HTTPException(404)
    task = db.get(Task, task_id)
    for key, value in body.items():
        setattr(task, key, value)
    db.commit()
    db.refresh(task)
    return task
```

Three separate problems. The membership is checked for the project in the URL, and then the task is loaded by its own id. I can use my project and anybody's task. The query needs both: `Task.id == task_id` and `Task.project_id == project_id`.

The body is a raw dict, so I can set every column: `project_id`, `created_by`, `approved`. That's mass assignment. It needs an input model with the editable fields.

It returns the database object, so each new column leaks by itself. It needs an output model.

I'd also ask whether every member may edit, or only some roles. And if a new assignee is set, that person must belong to the project too. A missing task crashes with a `500` instead of a `404`.

### Q6. You have 80 endpoints. How do you make a missing ownership check hard to repeat?

I change the default, because reminders don't scale.

First, the data layer: one function per kind of object returns a query that is already limited to the caller. There's no public method that loads by id alone. The one for background jobs has an ugly name such as `load_without_access_check`, and a lint rule or a code owner watches its use.

Second, the routes: each one needs a login by default and declares which permission it needs. The app refuses to start if one doesn't.

Third, the test table. It lists each route with the expected answer for a stranger, a colleague with fewer rights and the owner. A route that isn't in the table fails the build.

Fourth, for customer data I add row-level security in the database, so that a forgotten filter returns nothing.

Then I'd check the old endpoints in order of what they expose: exports, files and personal data first.

### Q7. What is mass assignment, and what is its opposite direction?

Mass assignment means that the server copies all fields from the request into the object. The client adds a field we didn't plan, such as `is_admin`, `price` or `owner_id`, and it's saved.

The defence is an input model per action that names the allowed fields. An admin may have a second model with more. I don't use a list of forbidden fields, because the next column won't be on it.

The opposite direction is returning too much. The API sends the whole object and the app shows three fields. Everyone with a proxy tool sees the rest: internal notes, the other person's phone number, a password hash.

The defence is the same idea: an output model per audience. In a review I look for one shared model for reading, writing and storage. It's convenient, and it's the usual cause of both. My test compares the keys of the answer with a fixed list.

### Q8. A permission check passes and the action runs a moment later. Can that go wrong?

Yes, that's a gap between the check and the use. I check that Ana is a manager, she's removed at that moment, and then the change is saved. For a street name that's harmless. For a payout or a state change it isn't.

A more common form is the state of the object: "only drafts can be edited" is checked, two requests run at once, and one edits after the other has submitted.

I close it by doing both in one step. Either I lock the row while I check and change it, with `with_for_update()` in the same transaction. For the first example that has to be the membership row, not only the order. Or I put the condition into the update itself: `update(Order).where(id, owner, status == "draft")`. Then I look at how many rows changed. Zero means that it wasn't allowed any more.

For long jobs I check twice: when the job is created, and again when the worker starts it.

### Q9. How do object checks work in GraphQL, WebSockets and background jobs?

The rule is the same, but there's no route to hang it on. So it has to be in the layer that loads objects.

In GraphQL one request can reach an object by many paths: a direct query, or from a comment to its author to their orders. A check on the top query misses the second path. I check in the loader or service for each type, for the current viewer. If a data loader caches objects, it lives for one request only.

With WebSockets I check at subscribe time that the user may listen to `order.41`. That right can end while the connection is open, so on removal I close the subscription.

A job has no user session. The message carries the user id and the tenant, and the worker checks again as that user. A worker with a database account that sees everything, and an id from the message, is the same bug in a quieter place.

### Q10. A document service gives out signed download links. Where is the authorisation?

It moved. The storage service checks only the signature and the time, not the person. Whoever has the link has the file until it expires.

So the decision is made when we **create** the link, and that endpoint needs the full object check. It must take a document id, look up the file path in our database, and never accept a path from the client.

After that the link works like a short password. I keep it valid for a minute or a few, create it when the user taps, and never store it in the database, a log or an email. The response that carries it gets `Cache-Control: no-store`.

If access must end immediately, or every download must be recorded per person, signed links are the wrong tool. Then I stream the file through our API. That costs bandwidth and servers, and it gives me a check on each request.

### Q11. How would you notice in production that someone is walking through other people's ids?

There are two cases, and they look different.

If our checks work, the person collects refusals. I log the user, the route pattern and the object id, and alert when one account gets `404` or `403` on many different ids within an hour. A normal user has a few, from old links.

If a check is missing, there are no refusals. Each answer is `200`. Then I need a number per person: how many different objects did they read compared with a normal day? An account with one parcel that reads 4,000 is worth a call at night. I compute it from the access log every few minutes.

I add a daily check on the data itself: join a sample of the log with the owners, and count reads where they don't match. The right number is zero.

> [!SENIOR]
> Mention the log that makes this possible. Many teams log the path and the status, but not the object's owner or the reason for a refusal. After an incident they can't say whose data was read, and then they have to inform everyone.

### Q12. Would you use Postgres row-level security for this instead of checks in the code?

As a second wall, not as a replacement. It's very good at one simple rule that holds for every query, like "only rows of the current customer". It also covers reports, ad hoc queries and the endpoint where someone forgot the filter.

I keep the detailed rules in the application: roles, states, "a manager may edit until the parcel has left". In SQL policies these are hard to read, hard to test for most teams, and a refused read simply looks like an empty table.

It needs discipline. The application must connect as a role that doesn't own the tables, and the customer id must be set in each transaction. Otherwise the rule is there and does nothing.

For a small app with one kind of user I'd start with scoped queries and the test table. With many customers in one database I'd add it early, since adding it to 60 tables later is a project.

## Problem solving

### Problem 1: Move a parcel to another account

Product wants `POST /parcels/9121/transfer {"to_account": 8}`. A company with two accounts wants to move parcels between them. A colleague suggests: "Load the parcel with `visible_parcel`, then set `account_id`." What's missing?

#### Solution

A move touches **two** objects, the parcel and the target account, and only the first one is checked. Ana could push parcels into account 8, which isn't hers. That's a cost for account 8, and perhaps a street name she wants them to see.

The rule should be: manager in the old account **and** manager in the new one. If a stranger's account is a real use case, it's a different feature: an offer that the other side accepts.

```python
managed = set(session.scalars(select(Member.account_id).where(
    Member.user_id == user, Member.role == "manager")))
parcel = visible_parcel(session, user, parcel_id)
if parcel.account_id not in managed or body.to_account not in managed:
    raise HTTPException(403, "You need to be a manager in both accounts")
```

Think about what travels with the parcel. Internal notes, invoices and the history belong to the old account. Decide which of them the new one may see.

Write both sides into the audit log. The tests need a person who manages only the old account, one who manages only the new one, and one who manages both. In most code of this kind, the first two are the missing ones.

### Problem 2: The export that was checked last week

A user starts an export. A worker writes `exports/{export_id}.csv` to storage, and the app polls `GET /exports/{export_id}`. The export belongs to the user, and the check is in the query. A tester still gets data they shouldn't have. How?

#### Solution

Look at time. The export was made on Monday with everything the user could see on Monday. On Wednesday they were removed from one of two accounts. The export is still "theirs", and it contains rows of the account they left.

Two more places: the worker may run its query without the user's limits, since it has no session. And the file may be reachable directly by its name in storage.

Fixes, in this order. The worker gets the user id, and builds its query with the same `parcels_of(user_id)`. The file is private and is only handed out through the endpoint. The export stores which accounts it contains, and the download needs access to **all** of them today. The file is deleted after a day, which also makes a leak smaller.

Test it with a member who is removed between the creation and the download.

## Recap

- Three questions per request: may they use this function, touch this object, set these fields?
- An access check about the wrong object is as good as none. Tie every id in the path or body to the caller.
- Write one function that returns a query limited to the caller, and use it for lists, details, exports and jobs.
- `404` when the caller can't see it, `403` when they can see it but may not do this.
- Random ids limit the damage. The check prevents it.
- Input models name what may come in, output models what may leave.
- Test each route as owner, as colleague and as stranger, and let an unknown route fail the build.
- Alert on many refusals, and also on one account that reads far too many different objects.
