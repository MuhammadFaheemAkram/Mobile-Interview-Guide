---
title: Multi-Tenant Isolation
summary: "Many customers in one system: where the tenant comes from, row-level security in Postgres and how it silently stops working, and the caches, jobs, files and exports people forget."
level: senior
tags: [multi-tenancy, row-level-security, postgres, sqlalchemy, isolation]
checked: 2026-12-27
---

## Overview

An app for sports clubs keeps all clubs in one database, and Postgres hides the rows of other clubs. That was tested. Still, a public page with no login sometimes lists the court bookings of club 17:

```text
10:13:58 GET   /bookings       club=17   200  rows=2
10:13:59 GET   /open-days      club=-    200  rows=0
10:14:02 PATCH /bookings/88    club=17   200
10:14:03 GET   /open-days      club=-    200  rows=2
```

No rows, then two. The difference is the request before it. The first only read, the second **changed** something.

The code told the database which club it is with `SET app.club_id = '17'`. The connection went back to the pool with that setting still on it, and the next request inherited it. After a read, the pool's rollback removes the setting. After a commit, it stays until something overwrites it.

A **tenant** is one customer of a shared system: a club, a clinic, a company, with its own users. **Tenant isolation** means that nothing of one tenant reaches another: no row, no cached page, no file, no search hit.

Interviewers like this subject because everybody says "a `tenant_id` column and row-level security" in ten seconds. Then they ask what happens in the cache, in the queue, for the table owner, and how you'd prove it to a customer who asks in writing.

## How it works under the hood

### Three ways to share

| Model | What is shared | Fits |
| --- | --- | --- |
| Pool | Tables, with a tenant column | Many small customers |
| Bridge | The server, own schema or database | Tens to a few hundred |
| Silo | Nothing, or only the code | Few, with strict contracts |

Most products start with a pool, because there's one migration to run and one database to pay for. Later some large customers move to a silo.

Isolation can differ per part: a shared database, but files encrypted with one key per customer. Say which part you mean.

### Where the tenant comes from

It comes from the **verified login**, once, at the edge. The rest of the request uses that value and nothing else.

A header `X-Club-Id`, a subdomain or a field in the JSON is only a wish. A person can belong to two clubs, so the client may say which one it wants now. The server then checks the membership and puts the club into the session or token.

If the address says `north.example.com` and the token says club 23, refuse the request. Don't pick one of them.

### Four layers in the database

Each layer catches a mistake that the one above it lets through:

```mermaid
flowchart TD
  A["Session that knows its club"] --> B["Filter added to each ORM query"]
  B --> C["Foreign keys that include the club"]
  C --> D["Row-level security"]
  D --> E["Rows of one club"]
```

The second layer is comfort for developers. It doesn't see `text()` or queries on a bare table. The fourth is the wall: it holds for those too.

**Row-level security (RLS)** is a rule on a table. Postgres adds it to every query of an ordinary role. If the rule is on and no policy fits, there are no rows: it fails closed.

### How the wall silently disappears

Tried on Postgres 18, without `FORCE`: three bookings in the table, two of them of club 17, and the session set to club 17.

| Who or what reads | Rows | Why |
| --- | --- | --- |
| App role | 2 | The rule works |
| Superuser | 3 | Never checked, nor is `BYPASSRLS` |
| Owner of the table | 3 | Exempt, unless you `FORCE` it |
| A normal view | 3 | Runs with the rights of its owner |
| `SECURITY DEFINER` function | 3 | Same reason |
| Materialised view | 3 | A copy, and the rule isn't on it |
| Two policies on one table | 3 | Joined with OR, the wider one wins |

No error, no log line. The owner is the common one: in many small projects the application connects with the same user that ran the migrations.

So use two roles. A **migration role** owns the tables. The **application role** owns nothing and can only read and write rows. It must not be a member of the owner role either, since a member is exempt too.

Views have been fixable since Postgres 15: `CREATE VIEW ... WITH (security_invoker = true)` uses the rights of the caller. With that option the same view returned 2.

> [!WARNING]
> `TRUNCATE` ignores row rules completely. Don't grant it to the application role.

### What the wall doesn't promise

It doesn't stop SQL injection. Someone who can run their own SQL as the app can also run `SET app.club_id = '23'`. The rule protects from forgotten filters.

It doesn't cover checks by **foreign keys and unique constraints**. They look at all rows. With a simple foreign key to `players.id`, club 17 could save a booking for a player of club 23, and Postgres accepted it. A key that includes the club refuses it.

It can also cost speed. Postgres won't run your own condition before the rule if that condition could reveal hidden rows. With 300,000 players, the superuser's `LIKE 'nabcd%'` used the index on the name. The app role's didn't: it read all of the club's rows and filtered them. An index that starts with `club_id` is the base.

### Everything that isn't the database

The wall ends at the edge of Postgres. After that it's your code again:

| Place | How it leaks | What helps |
| --- | --- | --- |
| Cache | Key without the tenant | One function that builds keys |
| Queue and jobs | Worker runs as a role that sees all | Tenant in the message, same session class |
| Search index | Filter forgotten | One search function, or an index per tenant |
| Files | Guessable path, wide link | Path starts with the tenant, short links |
| Exports, emails | Built by a nightly job over all tenants | One job per tenant |
| Logs, error tracker | Customer data in a shared tool | Tenant id only, no bodies |

Metrics get the tenant id as a label only if you have few tenants. With thousands that gets expensive, so put it into logs and traces.

### Blast radius and noisy neighbours

Isolation is also about load. One club imports 200,000 members, and everyone's evening gets slow. That's a **noisy neighbour**. Limits per tenant help: requests, running jobs, query time, export size.

The **blast radius** is how many customers one mistake can hit. Large systems split tenants into cells: complete copies of the system with, say, 200 customers each. A bad migration then hurts one cell. It costs more servers and a router that knows who lives where.

## Code examples

### Models that carry the club

```python
from sqlalchemy import ForeignKeyConstraint, Identity
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class ClubOwned:                                 # every table with club data
    club_id: Mapped[int] = mapped_column(primary_key=True)
    id: Mapped[int] = mapped_column(Identity(), primary_key=True)


class Player(ClubOwned, Base):
    __tablename__ = "players"
    name: Mapped[str]


class Booking(ClubOwned, Base):
    __tablename__ = "bookings"
    __table_args__ = (
        ForeignKeyConstraint(
            ["club_id", "player_id"], ["players.club_id", "players.id"]
        ),
    )
    player_id: Mapped[int]
    court: Mapped[str]
```

The primary key starts with the club, so the index for "rows of my club" is there for free. The foreign key contains the club, so a booking can't point at another club's player. `Identity()` is needed, because SQLAlchemy doesn't number a key of two columns by itself.

### A session that belongs to one club

The club is given when the session is opened. Everything else happens in three hooks:

```python
from sqlalchemy import event, text
from sqlalchemy.orm import Session, with_loader_criteria


class ClubSession(Session):
    """Open it as ClubSession(engine, info={"club_id": 17})."""


@event.listens_for(ClubSession, "after_begin")
def tell_postgres(session, transaction, connection):
    connection.execute(
        text("SELECT set_config('app.club_id', :club, true)"),
        {"club": str(session.info["club_id"])},   # KeyError if it is missing
    )


@event.listens_for(ClubSession, "do_orm_execute")
def add_club_filter(state):
    club = state.session.info["club_id"]
    state.statement = state.statement.options(with_loader_criteria(
        ClubOwned, lambda cls: cls.club_id == club, include_aliases=True))


@event.listens_for(ClubSession, "before_flush")
def stamp_new_rows(session, flush_context, instances):
    for row in session.new:
        if isinstance(row, ClubOwned):
            row.club_id = session.info["club_id"]
```

The `true` in `set_config` means "only for this transaction", like `SET LOCAL`. That's the fix for the opening. `after_begin` runs for each new transaction, so it's also right after a commit in the middle of a request.

Developers now write normal queries:

```python
for club in (17, 23):
    with ClubSession(engine, info={"club_id": club}) as session:
        print(club, session.scalars(select(Booking.court)).all())
# -> 17 ['Court 1', 'Court 2']
# -> 23 ['Court 9']
```

A `ContextVar` for the club looks neater than `session.info`, and has a trap in FastAPI. A plain `def` dependency runs in a worker thread with a copy of the context, so a value set there never reaches the endpoint.

### Turning on the wall

This runs in the migration, as the owner, for each table with club data. It's one transaction, since a table with the rule on and no policy yet looks empty to everyone:

```sql
BEGIN;
ALTER TABLE bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE bookings FORCE ROW LEVEL SECURITY;
CREATE POLICY one_club ON bookings
  USING (club_id = NULLIF(current_setting('app.club_id', true), '')::int);
GRANT SELECT, INSERT, UPDATE, DELETE ON bookings TO app_user;
COMMIT;
```

`USING` decides which rows are visible. Without a separate `WITH CHECK`, it's also the rule for new rows. Inserting for club 23 as club 17 gives:

```text
ERROR:  new row violates row-level security policy for table "bookings"
```

`NULLIF` handles a small surprise. Before the setting is used on a connection, `current_setting(..., true)` is null. After a transaction that used it has ended, it's an **empty text**, and `''::int` is an error. With `NULLIF` both mean "no club", and there are no rows.

> [!WARNING]
> `FORCE` also binds the owner, so your next migration is affected. An `UPDATE bookings ...` without a club changed 0 rows and reported success, and `pg_dump` as the owner stopped with an error. Run data migrations and backups as a separate role with `BYPASSRLS` that no service can use.

### The opening, reproduced

One connection in the pool, a request for club 17, then a request that sets nothing:

```python
engine = create_engine(URL, pool_size=1, max_overflow=0)


def handler(set_club: str | None, write: bool) -> int:
    with Session(engine) as session:
        if set_club:
            session.execute(text(set_club))
        rows = session.scalar(select(func.count()).select_from(Booking))
        if write:
            session.commit()
        return rows
```

```text
first request                     its rows   rows of the next request
SET app.club_id, read only        2          0
SET app.club_id, commit           2          2
set_config(..., true), commit     2          0
```

An outside pooler such as PgBouncer in transaction mode makes it worse: a plain `SET` can land on a connection that another copy of your service uses a moment later. Its documentation lists `SET` as "never" for this mode. The setting per transaction is right in both cases.

### A test that the wall is up

A new table without the rule is the most likely gap. Ask Postgres itself, **as the application role**:

```python
WALL = text("""
    SELECT relname FROM pg_class
    WHERE relname = ANY(:tables) AND relrowsecurity
      AND NOT pg_has_role(current_user, relowner, 'MEMBER')
""")
ROLE = text("""
    SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user
""")


def test_the_wall_is_up():
    tables = {m.class_.__tablename__ for m in Base.registry.mappers
              if issubclass(m.class_, ClubOwned)}
    with engine.connect() as connection:
        walled = set(connection.scalars(WALL, {"tables": list(tables)}))
        assert walled == tables
        assert connection.scalar(ROLE) is False
```

After `GRANT app_owner TO app_user` this test failed with an empty set, though all rules were still on. With `FORCE` the rows stay hidden even then, but a member of the owner can switch the rule off. The same query makes a good check at start-up in production, because that's where someone connects "just for now" as the wrong user.

### Marked rows find the other leaks

Plant one row per club with a name that can't be missed, then search every output for the wrong name:

```python
@pytest.mark.parametrize("output", [court_list, csv_export, week_plan])
def test_no_mark_of_another_club(output):
    for club in CLUBS:                       # each has rows named mark-<club>
        with ClubSession(engine, info={"club_id": club}) as session:
            found = output(session)
        assert f"mark-{club}" in found
        for other in set(CLUBS) - {club}:
            assert f"mark-{other}" not in found
```

`week_plan` keeps its result in a cache, under the key `plan:34`. The wall is perfect, and club 23 gets the plan of club 17:

```text
FAILED test_no_mark_of_another_club[week_plan]
  assert 'mark-23' in 'Court 1\nCourt 2\nmark-17'
```

With `club:17:plan:34` as the key it passes. The loop over **two** clubs in one test matters: with one club, or an empty cache each time, this bug can't show. Run the same markers through search, exports, emails and the job queue.

## Pitfalls and interview traps

> [!TRAP]
> **"We have row-level security, so we're isolated."** Ask which role the app uses. If it owns the tables, the rules do nothing. And they never cover the cache, the search index or the files.

> [!TRAP]
> **A plain `SET` with a connection pool.** It survives a commit and meets the next customer. Set the tenant per transaction, and let a missing tenant give no rows or an error.

> [!TRAP]
> **Taking the tenant from the request.** `X-Tenant-Id: 23` is a wish. Compare it with the memberships of the logged-in user, or don't read it at all.

> [!TRAP]
> **A second policy for the support team.** Policies are joined with OR by default. A rule `USING (true)` for one purpose opens the table for everyone it applies to. Limit it with `TO support_role`, or make it `AS RESTRICTIVE` if it should narrow. Restrictive policies alone show nothing: at least one normal policy must say yes.

> [!TRAP]
> **Testing as a superuser.** The test database often uses `postgres` as its user. There every row rule is skipped, so tests can neither prove the wall nor notice that it's missing.

## Interview questions

### Q1. How do you isolate tenants in one shared database?

I use several layers, since each will fail one day.

The tenant comes from the verified login and is fixed for the request. The database session is opened for that tenant, and it adds the filter to every ORM query. Primary and foreign keys include the tenant, so an object can't point into another customer's data.

Under that I put row-level security in Postgres. The application role owns no tables, and the tenant is set per transaction. A raw query without a filter then returns only the current customer's rows.

Then I leave the database: cache keys, queue messages, search, file paths and exports all carry the tenant.

And I test it with two tenants whose rows have unmistakable names, and look for the wrong name in every output. The cost is some performance and discipline. The gain is that one forgotten `where` isn't a data breach.

### Q2. When would you give a customer their own database?

When there's a reason that a column can't satisfy. A contract that demands it, a region where the data must stay, their own backup and restore times, their own encryption key for everything, or a load that hurts the others.

The price is operations. Each migration runs once per database, some will fail halfway, and I need to know which version each customer is on. Reports over all customers get harder. An idle database still costs money.

So I don't start there for 2,000 small customers. I start with a shared pool and prepare for the exception: a small table that says where each tenant lives, and code that asks it. Then moving one customer out is a planned job.

A schema per tenant looks like a middle way. With hundreds of tenants it has the same migration problems, and it still depends on choosing the right schema per request.

### Q3. In which cases does Postgres row-level security not apply?

Superusers and roles with `BYPASSRLS` are never checked. The table's owner and members of the owner role are exempt unless I add `FORCE ROW LEVEL SECURITY`.

A normal view and a `SECURITY DEFINER` function run with their owner's rights. For views, `security_invoker` fixes that since Postgres 15. A materialised view is a separate copy without the rule.

`TRUNCATE` ignores the rules. Foreign key and unique checks see all rows, so an error can reveal that a value exists.

And there's the quiet one: a table that never got the rule.

None of these gives an error. So I have a test that connects as the application role and asks the catalogue for each table: is the rule on, and am I really subject to it? The mistake I'd look for first is the app using the migration user.

### Q4. What is wrong with this code?

```python
@app.middleware("http")
async def set_tenant(request, call_next):
    tenant = request.headers["X-Tenant-Id"]
    async with engine.begin() as connection:
        await connection.execute(text(f"SET app.tenant_id = '{tenant}'"))
    return await call_next(request)
```

The tenant comes from a header that the client controls. I'd send another number and be that customer. It has to come from the verified token or a membership check.

The value is pasted into SQL, so it's also an injection. `set_config` takes a bound parameter, `SET` doesn't.

Then the lifetime. The block commits, so the setting stays on that connection when it goes back to the pool. The endpoint will probably take a different connection, with no tenant or with somebody else's. It seems to work in development, where one connection is reused.

The setting must be made in the same transaction as the queries, with `set_config('app.tenant_id', :t, true)`. I'd do that in the session's `after_begin` hook, so that no endpoint has to remember it.

### Q5. A customer sees another customer's data for one page view, then it's gone. Where do you look?

"Once, then gone" sounds like shared state, not a missing filter. A missing filter would show it each time.

I look at caches first: the CDN, a cache in Redis, a dictionary in the process. Does each key contain the tenant? Does a private answer have `Cache-Control: private` or `no-store`? Then pooled things: a database connection with a leftover setting, a client object that stores the current user in a field. In an async server, a global variable that changes between two `await`s.

At the same time it's an incident. I turn off the suspected cache, save the logs, and find which tenant's data went to whom. That needs the tenant id and the request id in each log line.

To prove the cause, I run two tenants at once against a test system with one connection in the pool.

### Q6. How do background jobs keep the tenant?

A job has no login, so the tenant must travel in the message, set by our own code when the job is created. The worker opens its session for that tenant. If the field is missing, the job fails. It never runs "for all".

I give the worker the same restricted database role as the API. Many teams give it a powerful one "because it's internal", and then one wrong id in a message crosses every border.

A nightly task for all customers becomes a small planner that creates one job per tenant. That has three advantages. A crash hits one customer, retries don't repeat everything, and no process holds data of two customers in memory at the same time. Emails with the wrong attachment usually come from one loop with a variable that wasn't reset.

If a user started the job, I pass the user id as well and check their rights again when it runs.

### Q7. How do you stop one tenant from slowing down all others?

First I need to see it: requests, queue time and database time per tenant. Without that I only know that "it's slow".

Then I set limits per tenant, not only per user or per address. A rate limit at the API, a maximum number of running jobs, a time limit for queries, a size limit for exports. A big customer can have higher numbers in their contract.

In the queue I avoid a single first-in-first-out line. Either I take turns between tenants, or each tenant may use only a few workers at once.

If one customer is simply that big, I move them to their own database or cell.

### Q8. Does row-level security make queries slow?

Usually not much, if the tenant column leads the indexes. The rule becomes a normal condition, and Postgres uses the index for it.

There are two cases to watch. If the policy contains a subquery, such as a lookup in a membership table, it can be expensive for large tables. I keep the policy to one comparison with a setting.

The other is less known. Postgres must not run a condition before the rule if that condition could reveal hidden rows, through an error message for example. Equality on the common types is marked as safe. `LIKE` and many functions aren't. So a text search that used an index for the superuser may read all rows of the tenant for the application role. For a tenant with 2,000 rows that's nothing. For one with 5 million it's a problem.

So I check plans with `EXPLAIN` **as the application role**, using the largest tenant. Plans made as the owner tell a different story.

### Q9. A large customer asks: "How do you prove that others can't see our data?" What do you show?

I'd answer on three levels.

The design, on one page: what is shared and what isn't, where the tenant is decided, and the layers. If they're in a shared database, I say so.

The evidence: the automated tests with two tenants that run on each release, the latest penetration test with cross-tenant access in its scope, and an audit report such as SOC 2 if we have one. A test in which their own tester gets two test tenants and tries it convinces more than any document.

The operation: who of our staff can access data, how it's approved and logged, and whether they can see that log.

I don't promise "impossible". I say how we'd notice a leak, whom we'd inform and how fast. If they need more, I offer the options with a price: their own key, their own database.

### Q10. A tenant leaves and wants all their data deleted. What makes that hard?

In a shared system their data is in many places. The database rows are the easy part. There's also the search index, caches, files, exports, analytics, the error tracker, emails in a provider's system, and backups.

I need a list of these places before the first customer leaves, with an owner for each. The tenant id in every key and path makes it possible at all: I can delete a prefix or filter by a field.

Backups are the special case. I can't cut one customer out of a database backup. I state how long backups live, for example 35 days, and that a restore repeats all deletions made since then. So I keep a small record of what must be deleted.

If each tenant's data is encrypted with their own key, deleting the key makes those copies unreadable, backups included. Plain copies in a search index or a log still have to be deleted.

I finish with a written confirmation, and I test the job on a fake tenant with marked rows.

### Q11. You find 60 tables without row-level security in a running product. How do you add it without an outage?

In small steps, because a wrong rule doesn't fail loudly. It makes data look empty.

First the roles: I create an application role that owns nothing, and move the services to it. That alone can break things, such as code that creates tables at run time.

Second, the services set the tenant in every transaction, while no rule exists yet. I log each transaction that has none. These are the jobs, admin pages and scripts that would later see nothing.

Third, I switch on the rule table by table, starting with one that is simple and well tested. Enabling it needs a short exclusive lock, so I use a lock timeout and retry. Turning it off again is one command, and that's my way back.

Fourth, the test over all tables goes into the pipeline.

I'd order the tables by damage: personal data, invoices and files first. For staff tools that need all tenants, I create a separate role with its own logging.

> [!SENIOR]
> Name the signal you'd watch during the rollout: rows returned per endpoint and tenant, not errors. A drop to zero is the typical failure, and no error rate shows it.

## Problem solving

### Problem 1: Review a cached report

A pull request makes the dashboard faster. The database has working row-level security. What do you write in the review?

```python
@app.get("/dashboard")
def dashboard(month: str, user: User, session: ClubDb):
    key = f"dashboard:{month}:{user.role}"
    if hit := redis.get(key):
        return json.loads(hit)
    data = build_dashboard(session, month)
    redis.set(key, json.dumps(data), ex=3600)
    return data
```

#### Solution

The key contains the month and the role, but not the club. The first manager who opens it in each hour decides what all managers of all clubs see. The rule in Postgres did its job, and its result was then shared.

The author thought about roles, so the review shouldn't stop at "add the club". Ask for a helper that every cache call uses, so that the next key can't forget it:

```python
def club_key(session: ClubSession, *parts: object) -> str:
    return ":".join(["club", str(session.info["club_id"]), *map(str, parts)])
```

Next, does `build_dashboard` depend on more than club, month and role? If a coach sees only their own teams, the user belongs in the key as well.

`month` comes from the client without a format. Any text creates a new entry, so one user can fill Redis. Accept only `YYYY-MM`.

Last, ask for the test: two clubs, the same month, one cache, and marked rows. If the club is ever removed from the key, that test fails and a unit test with one club doesn't.

### Problem 2: The support tool

Support needs a page that searches bookings over all clubs. A colleague suggests connecting it as the table owner, "since the rules don't apply there". Offer something better.

#### Solution

As the owner, the tool could change everything and drop tables. And with `FORCE` on, it wouldn't even work.

First ask what they search for. Usually it's one booking number, to find the club. That needs a tiny result: booking id, club, date. No names.

Create a role `support_reader` with `SELECT` on a view that has only those columns, and a policy that applies to this role alone:

```sql
CREATE POLICY support_lookup ON bookings
  FOR SELECT TO support_reader USING (true);
```

Because of `TO support_reader`, the app role isn't affected. The view is made with `security_invoker`, so the role needs rights on exactly those columns.

For the details they open the club through the normal application, as a session for one club, with a reason and a time limit. Every search is logged with the person's name. If 40 clubs are opened in an hour, somebody gets a message.

## Recap

- The tenant comes from the verified login. Headers and subdomains are wishes that you check.
- Set it per transaction with `set_config(..., true)`. A plain `SET` survives a commit and meets the next customer.
- Row-level security fails closed for a normal role, and does nothing for superusers, owners, plain views and definer functions.
- The app role owns no tables, and a test asks Postgres whether the rules really apply to it.
- Foreign keys include the tenant, because key checks look at all rows.
- Caches, queues, search, files, exports and logs need the tenant too. The database can't help there.
- Test with two tenants and marked rows, in the same process, with the same cache.
- Limits per tenant protect the others from load. Cells limit how many a mistake can hit.
- Be able to say what is shared, how you'd notice a leak, and how you'd delete one customer everywhere.
