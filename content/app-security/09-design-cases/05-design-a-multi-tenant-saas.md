---
title: Design a Multi-Tenant SaaS
summary: "One product, 2,000 companies, one database: how the customer's id travels through every part, what still separates them when code is wrong, and how your own staff look inside only when a customer opens the door."
level: senior
tags: [security, multi-tenancy, saas, access-control, audit]
checked: 2026-12-27
---

## Overview

A bakery chain with 300 branches wants to buy a staff planning product. The contract is worth more than the next 40 customers together. Before they sign, their security team sends a spreadsheet:

```text
87  Can your employees read our data?            Yes, for support
88  Which employees?                             Support team, 6 people
89  Which of them did in the last 30 days, why?
```

Row 89 stays empty. All six use the same admin login, and the admin tool writes no log. Nobody did anything wrong. Nobody can show it, either.

The spreadsheet has 214 rows. Most of them ask one thing in many forms: **what stands between our data and everyone else who uses your product, or works for you?**

> "Design a staff planning product that 2,000 companies use. How do you keep them apart?"

A product that serves many customers with one system is **multi-tenant**. Each customer is a **tenant**. The interview usually starts with "shared tables or one database for each?", and many candidates spend 30 minutes there. It matters less than it seems. Data rarely leaks because of the tables. It leaks through the export job, the cache, the search, the consultant who works for two companies, and the support tool.

So this case follows one small value, the customer's id, on its way through the whole system, and then asks who can go around it. The Multi-Tenant Isolation topic teaches each mechanism. Here you choose, defend and price them.

## Step 1: Requirements

| You ask | They answer | What it changes |
| --- | --- | --- |
| How big are the customers? | 2,000 companies, from 5 to 20,000 employees | One model for all is probably wrong |
| What's the most delicate data? | Reasons for absence, wages | Illness is health data. A leak there is the headline |
| Does a person belong to one company? | Mostly. Consultants work for several | The login alone doesn't name the company |
| How do they log in? | Small ones by e-mail, large ones with their own system | Company login, and leavers must disappear |
| Must our support see data? | Sometimes | A separate path, with permission |
| Special contracts? | Three customers ask for "own database" | A second, more expensive option |

**In scope:** separating customers, logins, support access, connected apps, export and deletion, proof for customers.

**Out of scope:** the planning algorithm, payroll itself, the phone apps' screens.

I'll say **company** for tenant from here on, in the text and in the code.

## Step 2: What is worth stealing, and from where

The assets, in order: absence reasons and wages, the employee list with phone numbers, the power to act as a company's admin, and the **trust that companies are separate**. The last one is what we sell. One leak between two customers can end the contract with 50 others.

| Starting position | Wants | Without care, reaches |
| --- | --- | --- |
| Employee of company A | A colleague's wage | One company |
| Employee of company A | Anything of company B | All companies, with one missing filter |
| Someone who left company A | Still to read | One company, for months |
| Owner of a stolen integration token | The export | Every company that connected this app |
| One of our support people | To look at an acquaintance | All companies |
| Someone who has taken over our server | Everything | All companies |

Read the third column from top to bottom. That's the **blast radius**, and it sorts the design. Rows 2, 4, 5 and 6 go across companies, so they come first.

Three numbers:

- **Places with a filter.** Suppose 180 endpoints, 40 background jobs and 25 reports. If a developer remembers the filter 99.5% of the time, one of these 245 is still open: 245 x 0.5% is 1.2. *So the filter can't depend on memory.*
- **Keys.** One key per company in a cloud key service costs about 1 dollar a month (AWS, December 2026), up to 3 with two rotations. For 2,000 companies, that's **2,000 to 6,000 dollars a month**. *Worth it for the large ones. For the small ones, I look for something cheaper.*
- **Databases.** 2,000 separate databases mean that a change of the schema runs 2,000 times, and one of them will fail. *Own databases are for the few who pay for them.*

## Step 3: The drawing

```mermaid
flowchart TD
  U["Users"] -->|1| API["API"]
  X["Connected apps"] -->|2| API
  SUP["Our support"] -->|3| ADM["Support tool"]
  API --> DB["Shared database"]
  API --> JOB["Jobs, cache, files"]
  ADM --> DB
```

1. **Users** log in, and the session names exactly one company. If a consultant works for three, they choose one, and changing it makes a new session.
2. **Connected apps**, such as a payroll system, have their own tokens: for one company, with few rights.
3. **Our support** has a separate tool with a separate login. It isn't a flag called `is_superuser` in the product. A hole in the product then doesn't open the support view, and the other way round.

On every arrow, the company's id travels along, and there's one rule for its origin: **it comes from the login or the token, never from the request.** If the address contains it (`/companies/12/shifts`), the server compares it with the session and refuses a difference.

**Trace one export.** Rosa clicks on "Export shifts for 2026". The API takes `c_1` from her session and puts a job into the queue: company, user, what. The worker reads the company from the message, sets it for its database session, and writes the file under `c_1/`. Rosa gets a link to a page, not to the file. She logs in, the server compares the company again, and gives her a link for one minute.

Company, five times, in five parts of the system. Each of them can forget it.

## Step 4: One line per threat

| Who and where | Does what | Stopped by |
| --- | --- | --- |
| **Employee of A** | Changes an id, sees B's shift | Company in each query, a second wall in the database |
| Anyone | Gets B's page from the cache | Company inside each cache key |
| Worker | Runs without a company | An error, not "all companies" |
| **Leaver of A** | Uses a personal API token | Tokens end with the person |
| Admin of A | Invites `sam@b.example`, takes over an account | An invitation adds a membership and never touches the login |
| Connected app, hacked | Exports all connected companies | Few rights, address limits, a switch per app |
| **Our support** | Looks without a reason | Permission by the customer, visible log |
| Company A | Runs a huge report | Limits per company |
| Taken-over API server | Reads all | Keys per company for the worst fields, alerts |

Note the last line. All separation in this design is done by **our** code. If someone controls our server, the walls between customers are gone. Say that before the interviewer does.

## Step 5: Deep decisions

### Shared tables, own schema, own database

| | Shared tables | Own database each |
| --- | --- | --- |
| A forgotten filter | Leaks | Shows only their own rows |
| Taken-over server | Everything | Everything, if it holds all passwords |
| Schema change | Once | 2,000 times, some fail |
| Restore one company to yesterday | Hard | Easy |
| 1,900 small customers | Cheap | Mostly idle machines |
| "Delete all our data" | Many tables, and backups | Drop it, and backups |

There's a middle way, one schema per company in one database. It sounds like the best of both, and it gets the slow migrations of the right column with the shared machine of the left. I'd leave it out.

My decision: **shared tables for all, and an own copy of the whole system for the few who pay for it.** Not a third variant with special code. The own copy runs the same release from the same pipeline, only with one company in it. As soon as the large customer gets different code, you maintain two products.

The answer changes if a law demands it, or if you have 30 huge customers in place of 2,000 mixed ones.

### The id that nobody has to remember

The code of a feature should be able to forget the filter without a leak. In the application, the company sits in one place, set by the login, with **no default value**:

```python
_company: ContextVar[str] = ContextVar("company")   # no default, on purpose

def company() -> str:
    return _company.get()     # LookupError if nobody set it

def cache_key(*parts) -> str:
    return ":".join(["c", company(), *map(str, parts)])

def enqueue(queue: list, job: str, **data) -> None:
    queue.append({"company": company(), "job": job, "data": data})

def run(message: dict, work) -> None:
    mark = _company.set(message["company"])
    try:
        work(**message["data"])
    finally:
        _company.reset(mark)
```

```python
queue: list = []
mark = _company.set("c_1")                 # the login middleware does this
enqueue(queue, "export", year=2026)
_company.reset(mark)

run(queue[0], lambda year: print(cache_key("export", year)))
# -> c:c_1:export:2026
try:
    cache_key("export", 2026)
except LookupError:
    print("no company, no key")            # -> no company, no key
```

In FastAPI, set the value in middleware or in an `async def` dependency. A plain `def` dependency runs in a worker thread, and what it sets never reaches the endpoint.

The important line is the missing default. A job that has lost its company should crash at night, not write a report about everybody. **A crash is a ticket. A wrong default is a leak.**

### Two walls in the database

The second wall catches the query that forgot its filter. In Postgres that's **row-level security**: the database itself adds "only this company" to each query, from a value that the application sets at the start of a transaction.

It only works if it's on for **every** table. Tables get added, and somebody forgets. So a test asks the database's own catalogue and lists each table with a `company` column that isn't fully protected:

```sql
SELECT c.relname AS "table", c.relrowsecurity AS "on",
       c.relforcerowsecurity AS owner_too,
       count(p.oid) AS rules
FROM pg_class c
JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'company'
LEFT JOIN pg_policy p ON p.polrelid = c.oid
WHERE c.relkind IN ('r', 'p') AND c.relnamespace = 'public'::regnamespace
GROUP BY c.oid
HAVING NOT (c.relrowsecurity AND c.relforcerowsecurity) OR count(p.oid) = 0
ORDER BY 1;
```

```text
  table  | on | owner_too | rules
---------+----+-----------+-------
 exports | f  | f         |     0
 shifts  | t  | f         |     1
```

`exports` has nothing. `shifts` looks protected and isn't quite: without `FORCE ROW LEVEL SECURITY`, the rule doesn't apply to the table's owner, and in many projects the app logs in as the owner. A superuser ignores these rules in any case. So the app gets a role of its own that is neither owner nor superuser, and `FORCE` stays on for the day when somebody connects as the wrong one.

The pipeline stops if this list isn't empty. It only proves that a rule exists, not that the rule is right. That's the job of the test with two companies in Q4.

There's a third protection that few people know, and it costs one line. Give each table a key of two parts, and let references carry the company as well:

```sql
CREATE TABLE shifts (
  company int NOT NULL, id int, branch int NOT NULL, note text,
  PRIMARY KEY (company, id),
  FOREIGN KEY (company, branch) REFERENCES branches (company, id)
);
INSERT INTO shifts VALUES (1, 2, 20, 'early');  -- branch 20 is company 2's
```

```text
ERROR:  insert or update on table "shifts" violates foreign key
        constraint "shifts_company_branch_fkey"
DETAIL:  Key (company, branch)=(1, 20) is not present in table "branches".
```

Without the company in the reference, this insert works, even with row-level security on both tables, because Postgres checks references past those rules. Then company 1 has a shift in company 2's branch. The first report that joins the two and filters only `shifts` shows the branch's name to the wrong people.

> [!WARNING]
> Neither wall helps against somebody who controls the application. The app tells the database which company it is, so a hostile app says whatever it likes. These walls stop mistakes, which are far more frequent. For the hostile case you need fewer rights per service, and keys.

### One person, two companies, and people who leave

**Login and membership are two things.** Sam's login belongs to Sam. A membership says "Sam is a planner at company 1". So an admin can invite and remove, but can't change Sam's password or e-mail address, because these also open company 7.

**A company's own login.** Large customers want their people to use the company's login system (single sign-on). Before we accept "everyone with `@bakery.example` logs in through this system", the customer must prove that they own the domain, with an entry in its DNS. Otherwise company A claims B's domain and logs in as B's people.

**Leavers.** This is where the promises break. Someone is removed at 9:00. What still works at 17:00?

| What | Ends |
| --- | --- |
| New logins | At once, their login system refuses |
| An open session | When we notice, so check membership on each request |
| The phone app's long token | At the next renewal, if we check then |
| **A personal API token** | Never, if nobody thought of it |
| A connected app that Sam approved | Never, if it belongs to Sam |

Two rules close the last lines. A personal token checks the person's membership each time it's used. And a connection that a company needs belongs to the **company**, not to the person who clicked on "connect". The customer's login system can also tell us about leavers by itself, with a standard called SCIM. I'd treat it as the fast path and still check.

### When our own people look inside

Support can't work blind. A customer calls: "The plan for Tuesday is wrong." So we need a door, with four properties: the customer opens it, it closes by itself, it's read only, and everybody can see who went through.

```python
grants, log = [], []

def open_door(company, by, staff, reason, hours):
    if by not in company["admins"]:
        raise PermissionError("only the customer's admin can do this")
    grants.append({"company": company["id"], "staff": staff, "reason": reason,
                   "by": by, "scope": "read",
                   "until": datetime.now(UTC) + timedelta(hours=min(hours, 24))})

def staff_may(staff, company_id, obj, scope="read"):
    now = datetime.now(UTC)
    ok = any(g["staff"] == staff and g["company"] == company_id
             and g["scope"] == scope and now < g["until"] for g in grants)
    log.append((company_id, staff, scope, obj, "ok" if ok else "refused"))
    return ok
```

Lena from support tries before and after Rosa, the customer's admin, opens the door:

```text
c_1 lena read shift/881 refused
c_1 lena read shift/881 ok
c_1 lena write shift/881 refused
c_2 lena read shift/12 refused
```

This log is a feature of the product. Rosa sees it on a page called "Access by our support". From then on, it answers row 89 for every customer, and **people look less when they know that it shows**.

An emergency needs a second way: the customer sleeps and the plan for the whole chain is empty. Then two of our people open the door together, and the customer gets a message at the same moment.

> [!SENIOR]
> Engineers with a database login go around all of this. So nobody has one by default. A request gives a read-only login for an hour, to a copy without wages and absence reasons when that's enough. Say how many people have production access today, and by when the number should be two.

### Keys per company, without the bill

Encrypting the worst fields (absence reason, wage) with a key per company does three jobs. Somebody with a copy of the database can't read these fields. A query that mixes up companies gets text that it can't open. And when a customer leaves, destroying their key makes these fields unreadable even in old backups.

A key in the key service for each of 2,000 companies costs a few thousand dollars a month. The usual way out: one key in the service, and a **data key** per company that we store ourselves, locked with the first one. That costs almost nothing.

One catch: if the locked data keys lie in the same backup as the data, destroying a key destroys nothing, because the backup brings it back. So they live in a small store of their own, whose backups end after a few days. The large customers get a key of their own in the service, or bring theirs.

The price is in the product. You can't sort by an encrypted wage or search in encrypted reasons. So encrypt the few fields that make the headline, not everything. The Keys and Envelope Encryption topic explains the mechanism.

## Step 6: Notice, stop, leave

**Notice.** A leak between customers makes no error. The request succeeds with the wrong data. So we have to look for it:

| Signal | What it says |
| --- | --- |
| **Two test companies in production** ask for each other's objects every minute | If one ever gets an answer, wake somebody |
| Database error "company not set" | Some code lost the id. Nobody was harmed, fix it today |
| Row whose company differs from the session, counted at the exit of the API | Should be zero for ever |
| A connected app reads ten times its usual amount | The Salesloft Drift case of August 2025: stolen tokens of one integration, many companies' data |
| Support access per employee per week | Curiosity shows as a pattern |

**Stop.** One company to read only. One connected app for all companies at once. All support access. The export function. Each of these must work without a release.

**Leave.** A shared machine means shared secrets in the worst case, and we tell customers who ask. An admin of company A can always harm company A. And a consultant who works for two competitors carries things in the head.

**Prove.** Large customers don't believe a design, they believe evidence. Have four things ready: the log of support access, the result of the last penetration test with two test companies, the list of partners who get data, and the date of the last tested restore of a single company.

## What each level covers

- **Mid-level:** a company column in each table, the id from the session, roles inside a company, company login for large customers.
- **Senior:** no default company, a second wall in the database with a test that finds new tables, jobs, cache and files included, tokens that end with the person, a support door that the customer opens.
- **Staff:** one product for all with an own copy as a price option, says plainly what a taken-over server means, turns the support log into a selling point, and measures how long a new customer's security questions take to answer.

## Pitfalls and interview traps

> [!TRAP]
> **Half an hour about schemas.** Shared or separate is one decision with a table of trade-offs. Give it four minutes. Jobs, caches, exports, support and connected apps are where the leaks come from.

> [!TRAP]
> **"We have row-level security, so it's safe."** It covers one database. It says nothing about the cache, the search index and the files, it's off for the table's owner unless forced and always off for a superuser, and an attacker inside the app sets the company freely.

> [!TRAP]
> **Taking the company from the address or a header.** `X-Company-Id: 7` is a wish. Take it from the session, and if the address holds one too, compare.

> [!TRAP]
> **`is_superuser` in the product.** One stolen support login opens 2,000 companies, and the same field can be set by a careless update call. Support belongs in another tool with another login.

> [!TRAP]
> **Promising "your data is deleted" too quickly.** Backups, logs, exports, the search index and three partner services still hold it. Say when each one forgets.

## Interview questions

### Q1. Shared tables or a separate database for each customer?

For 2,000 companies of mixed size, shared tables with a company column. It's cheap, one schema change reaches everybody, and small customers cost almost nothing.

The risk is a forgotten filter. So I don't rely on memory: the company comes from one place in the code, and the database enforces it a second time.

Separate databases make a forgotten filter harmless and make it easy to restore one customer. But 2,000 schema changes per release fail somewhere, and most machines are idle.

So I'd offer a second option for the few who pay: an own copy of the whole system, same release, same pipeline, no special code.

I'd decide differently for 30 large hospitals. There the number is small, and the contracts usually ask for separation anyway.

### Q2. Where does the tenant id come from, and where does it have to go?

It comes from the login or the API token. Never from a header, a field in the body or the address. If the address contains it, I compare it with the session and refuse a difference.

Then it has to go everywhere that data lives or moves. The database, on each query. The cache, inside the key. The queue, in each message. Files, in the path and in the check. The search index, as a filter that the server adds. Logs, so that I can answer "what happened at this customer?" And calls to our own services, signed, not as a plain header that anyone inside can set.

The rule for a missing id is as important: an error. A default such as "no filter" or "company 1" turns a small bug into a leak. I'd rather explain a failed night job than a mail with someone else's wages.

### Q3. What is wrong with this background job?

```python
def nightly_report(company_id: int | None = None):
    q = select(Shift)
    if company_id:
        q = q.where(Shift.company_id == company_id)
    rows = db.scalars(q).all()
    path = f"/reports/{date.today()}.csv"
    write_csv(path, rows)
    cache.set("last_report", path)
```

If the company is missing, the filter is missing. A message without the field then produces a report with everybody's shifts. The same happens with an id of 0. The parameter must be required, and an empty value must raise an error.

The file has only the date in its name, so two companies' reports overwrite each other. The later one wins, and the earlier customer downloads the other's data. The path needs the company, and the download needs a check.

The cache key has the same mistake: `last_report` is one entry for all.

I'd fix the pattern, not only this job. The worker sets the company from the message before any code runs, `cache_key()` adds it, and the database refuses queries without it. Then the next job can't make the same mistakes.

### Q4. How do you make sure that a new endpoint can't forget the filter?

Three layers, so that forgetting isn't enough.

In the code, features don't get the raw database session. They get one that's already limited to a company, and the company has no default.

In the database, row-level security adds the filter again. A test reads the catalogue and fails the build if any table with a company column has no policy. That catches the new table, which is the usual hole.

In the tests, one check runs over the list of all endpoints. It creates two companies, calls each endpoint as company A with ids of company B, and expects 404. A new endpoint is in the list by itself. If someone wants an exception, they write it down with a reason.

And in production, two test companies ask for each other's data every minute. Tests check what we thought of. This one also catches a wrong setting on a Friday evening.

### Q5. A customer asks: "Can your employees read our data?" What do you answer?

The honest answer is: "Some can, technically. Here is how it's controlled, and here is where you can see it."

Support has no standing access. Your admin opens the door for one person, for some hours, with a case number, and only for reading. You see each access on a page in the product. In an emergency, two of our people can open it, and you get a message right then.

Engineers don't have a database login by default. If they need one, it's for an hour, and it's logged.

What I wouldn't say is "no, never", because someone operates the system, and a good security team knows that. A claim that's too smooth costs more trust than a limit that I explain.

If they need more, there's the option with their own key, which they can take away. It costs them some functions, such as search in those fields.

### Q6. An employee leaves one of your customers. How do you make sure that they're out?

I list what they may still hold: an open session, a long-lived token in the phone app, personal API tokens, links to files, and connected apps that they approved.

If the customer uses single sign-on, new logins fail at once. That's the only part that works by itself. With SCIM, their system also tells us about the leaver, and we end the membership.

On our side, the membership is checked on each request, or at least every few minutes. The phone's token is refused at the next renewal. Personal API tokens are tied to the membership, so they die with it. Company connections belong to the company, so payroll doesn't stop because Sam left.

Then I test exactly this: remove a test person and check after five minutes that every path refuses. Old API tokens are what I'd expect to find open, because they were built by another team at another time.

### Q7. How do you handle a person who belongs to two companies?

I separate the login from the membership. The login is the person: how they prove who they are. The membership is a row: person, company, role.

After the login, they choose a company, and the session names exactly one. Switching creates a new session. I don't keep "all my companies" in one session, since then each query has to decide which one is meant, and mixing them up is a matter of time.

The company's admin can end the membership, but can't touch the login. Otherwise an admin of A could reset the password and enter B.

There's a conflict with company logins: A demands its own login system with a second factor, B doesn't. So the strength of the login belongs to the session, and entering A asks for A's way.

In the app, I show the company's name clearly on every screen. Many "leaks" are people who planned a shift in the wrong company.

### Q8. A partner's app is connected to 600 of your customers, and the partner gets hacked. What does your design do?

The partner holds 600 tokens. The damage depends on what I allowed.

Each token is for one company and few rights: payroll gets hours and employee numbers, not absence reasons. The company chose that, on a screen in plain words. Tokens live for an hour, and renewing them needs the partner's own key, best from known addresses.

I watch the amount per partner. If payroll normally reads 50 employees a night per company and now reads everything at noon, it's paused and somebody is woken.

I have one switch for the partner: all 600 connections off at once. I'd use it before I know everything, because payroll can wait for a day.

Then the log tells each customer what was read from theirs. A real case was the Drift integration in August 2025: tokens of one chat tool opened the Salesforce data of many companies, and there was no flaw in Salesforce itself.

### Q9. One customer wants all of their data deleted. What do you do, and what do you promise?

I ask first who's asking, since a deletion can also be an attack. Two admins confirm, and there's a waiting time of some days in which it can be stopped.

Then the main database, file storage, search index, cache and the open jobs. I keep a list of all places, because nobody remembers the search index a year later.

Backups are the honest difficulty. I can't cut one company out of last week's backup. If the delicate fields have a key per company, and that key isn't in the same backup, destroying it makes them unreadable there too. The rest disappears when the backups end, say after 35 days. After a restore in that time, a list of deleted companies is applied again.

Some things must stay, such as invoices, for as long as tax law wants.

So I promise: "Out of the product on the agreed day, delicate data unreadable within a week, all backups after 35 days, invoices for the legal period." That's better than "everything, immediately", which isn't true.

### Q10. How do you stop one large customer from slowing down the others?

With limits per company, not only per user. Requests per second, running reports at the same time, database time, and size of exports. A chain with 20,000 employees gets higher limits than a café, and they're a setting, not code.

Jobs go into fair queues: the workers take turns between companies. So 5,000 messages from one company don't make the others wait an hour.

In the database, each query has a time limit, and heavy reports run on a read copy.

It's a security topic too, because it's availability: a hostile or careless customer shouldn't be able to stop 1,999 others.

I'd watch each company's share of database time. The one with 40% is a candidate for its own copy, and that's a sales talk, not a punishment.

### Q11. A bug showed company B's shifts to company A for two hours. What are your first steps?

I stop it. Which release or setting started it? If I know, I roll back. If I don't, I switch off the function, even if that hurts everybody. A plan that isn't shown is better than a plan shown to the wrong company.

If a cache is involved, I empty it, because the wrong data stays there after the fix.

Then who saw what. The log at the exit has company, user and object ids, so I can list each case. I keep the logs safe before anything rotates.

Within the first hours I bring in the person for data protection. The reason for an absence can be health data. In the EU, our customers usually have to report it to their authority within 72 hours after they learn of it, so we must tell them without delay. I deliver facts with times.

Both companies get a message: what, when, who, what we've done. A knows something it shouldn't, so we ask them to delete it.

Then the question that matters later: why did neither wall stop it? The answer is the real fix.

### Q12. A sales colleague has promised a large customer "your own database" within a month. You've only got shared tables. What do you do?

I first find out what the customer wants. "Own database" often stands for something else: a fear of leaks between customers, a rule in their company, a wish to restore on their own, or a line that somebody copied into a form.

If it's the fear, I show them the walls, the log of support access and the last test report, and offer a key of their own. That may be enough, and it exists.

If it's a hard rule, I'd set up a complete copy of the system for them, from the same pipeline. Is a month realistic? Only if our setup is written as code. Otherwise I say two or three months, now and not in week four.

What I'd refuse is special code for one customer in the shared system. It costs us each month, for years.

With sales I'd agree on a price: the copy needs machines, monitoring and care. And on a one-page list of what may be promised.

## Problem solving

### Problem 1: The search box

The team adds search across employees, branches and notes, with a separate search engine. The index holds documents from all companies. The browser sends the query text and gets the hits directly from the search engine, "because it's faster that way". Review it.

#### Solution

**The browser must not talk to the engine.** Whoever can send a query can send one without the filter for the company. Hiding the filter in the page's code changes nothing. Queries go through the API, which adds `company = c_1` from the session. If the engine supports tokens with a fixed filter inside, signed by our server, that's the other acceptable way.

**The company alone isn't enough.** Inside company 1, not everyone may see the notes about absences. So the documents need the role or the branch as fields, or the notes stay out of the index. I'd leave them out in the first version. An index is one more copy of the most delicate data.

**The names give things away.** Suggestions while typing ("Mar..." shows "Maria K., dismissed") are also results. Same filter.

**Removal is late.** Someone loses access to a branch, and the index knows it some seconds or hours later. So the API checks the hits again in the main database before showing them. The index finds, the database decides.

**Deletion:** add the index to the list of places for "delete all our data".

**The test:** two companies, one with a rare word such as `zebrafinch`. The other searches for it and must get zero hits, zero suggestions and a count of zero. The count is what most people forget: "0 of 14 results shown" is an answer, too.

### Problem 2: The questionnaire in one week

The bakery's 214 questions are due on Friday. You have three engineers and none of the walls from this page except the company column. What do you do this week, and what do you write?

#### Solution

**Don't write what isn't true.** The answers become part of the contract. A wrong "yes" is worse than a "no, planned for March", for the customer and later in court.

**This week, by effect:**

1. *Row 89.* Six personal logins for the support tool in place of one, with a second factor, and a log line for each opened company. One to two days, and it changes the honest answer the most.
2. *A test over all endpoints* with two companies. It takes two days, and it probably finds something. Fix that first, before anything else is written.
3. *A list*: where is customer data, who has access to production, which partners get what. Half a day, mostly questions to colleagues.

**Then write three kinds of answers:** "Yes, and here is the evidence." "Partly: today we do X, and Y follows by this date, owner Z." "No, and this is why we think it's acceptable." Security teams read hundreds of these. A few plain limits with dates make the rest believable.

**Offer a call.** Ask which ten questions decide. Usually it's the separation of customers, access by staff, reports of incidents, and backups. An hour of talking replaces fifty rows.

**Afterwards:** the second wall in the database and the support door go onto the roadmap, with the contract's value next to them. That's the best argument you'll ever get for this work.

## Recap

- The customer's id comes from the login or token, and travels through queries, cache keys, jobs, files, search and logs.
- A missing id is an error. A default is a leak.
- Shared tables for most, an own copy of the same system for the few who pay. No special code.
- Two walls in the database: row-level security on every table, checked by a test, and references that carry the company.
- These walls stop mistakes. Someone who controls the app server gets past all of them.
- A login belongs to a person, a membership to a company. Personal tokens end with the membership.
- Support enters through a door that the customer opens, for hours, read only, with a log the customer can see.
- Connected apps get one company, few rights, and one switch that turns them off everywhere.
- Leaks between customers make no error. Two test companies in production look for them every minute.
- Write only what's true in a security questionnaire, with dates for the rest.
