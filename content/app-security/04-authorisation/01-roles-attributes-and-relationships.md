---
title: Roles, Attributes and Relationships
summary: "How RBAC, ABAC and ReBAC answer different questions, where the check must stand, what OPA, Cedar and Zanzibar-style engines give you, and how to test it all with one table."
level: senior
tags: [authorisation, rbac, abac, rebac, opa, cedar]
checked: 2026-12-27
---

## Overview

The pull request adds one line. The description says "small change, one new role".

```diff
 ROLES = {
     "nurse_ward3": {"record:read", "dose:write"},
     "nurse_ward5": {"record:read", "dose:write"},
+    "nurse_ward3_nights": {"record:read", "dose:write"},
     ...
 }
```

It's the 61st role of a clinic with 48 staff. The permissions on the new line are the same as on the line above it. So what does this role say that the old one didn't?

Read the name again. `nurse` is a **job**. `ward3` is a **relationship**: this nurse looks after these patients, not those. `nights` is an **attribute**: a fact about the moment. Three different questions were pressed into one word, and each new ward or shift multiplies the list.

**Authorisation** decides whether a known caller may do one action on one thing. The three classic models are three kinds of fact you can base that decision on: roles, attributes and relationships. Real systems use all three together.

Interviewers rarely want the definitions alone. They ask where you put the check, how you'd let support staff in without opening everything, when a policy engine is worth it, and how you'd prove that the rules are right.

## How it works under the hood

### One question with four parts

Every decision has the same shape: may this **principal** do this **action** on this **resource**, in this **context**? The principal is the caller: a user, a service or a job. The context is everything about the moment: time, device, how fresh the login is.

The answer is yes or no, and the default is no. If no rule says yes, or a fact is missing, or the engine doesn't answer, it's no. That's "deny by default", and later on this page you'll see how easily it breaks.

| Model | Decides by | Example | Gets hard when |
| --- | --- | --- | --- |
| RBAC | Job | Nurses may write a dose | The answer depends on which patient |
| ABAC | Facts and rules | Not if the record is locked | Nobody can list who has access |
| ReBAC | Links between things | Nurse of this patient's ward | You need every link, fresh |

### Roles: easy to explain, easy to explode

In **role-based access control (RBAC)** a role is a named set of permissions, and people get roles. An auditor can read the table. HR can hand out a role without a developer.

The code should ask for a **permission**, never for a role. `if user.role == "doctor"` in forty places means that a new role needs forty changes. `can(user, "record:write", record)` needs one row in a table.

A role answers "what kind of work?" It can't answer "whose data?" When people try, they put the object into the role name. That's **role explosion**, and it is the opening of this page.

### Attributes: rules over facts

In **attribute-based access control (ABAC)** a rule compares facts: the invoice is below 5,000, the record isn't locked, the login is younger than ten minutes, the user's country matches the document's.

It needs few rules. But nobody can answer "who can open this record?" by looking at a table. You have to run the rule for each person.

Some rules need the object's history. "Whoever enters a payment may not approve it" is called **separation of duties**. A role can't say that, but `payment.created_by != user` can.

A decision is only as good as its facts. Somebody must fetch them, for every request, from a source you trust.

### Relationships: access is a path

In **relationship-based access control (ReBAC)** the system stores links: Ada is a member of the day team, the day team are nurses of ward 3, record r1 belongs to ward 3. Ada may read r1 if there's a path from the record to her.

```mermaid
flowchart TD
  R["record r1"] -->|ward| W["ward w3"]
  W -->|nurse| T["day team"]
  T -->|member| A["Ada"]
```

This fits products where users share things: documents in folders, repositories in organisations, family accounts. Move a folder, and everyone's access moves with it.

Google described this design in its **Zanzibar** paper (2019), which is why people say "Zanzibar-style". Each link is a small record called a tuple, such as `ward:w3#nurse@team:day#member`.

### Where the check stands

Three words help here. The **decision point** works out yes or no. The **enforcement point** is the code that stops the request. The **information point** supplies the facts.

| Place | Can check | Can't know |
| --- | --- | --- |
| App or web page | Which buttons to show | Anything, for security |
| Gateway | Valid token, coarse scope | Who owns object 981 |
| Service code | Role, attributes, links | Little, if it loads the object |
| Query and database | Which rows come back | Business meaning |

Coarse checks early, exact checks next to the data. A gateway or a framework middleware is a useful first filter, but it sees a path and a token. The exact check belongs where the object is loaded, because every way in ends there: the API, the export, the queue worker, the GraphQL resolver.

The app may get a list of allowed actions to hide a button. The server checks again.

### What a policy engine gives you

A policy engine moves the rules out of your code into their own files, with their own tests and release.

| Engine | Kind | Strong at |
| --- | --- | --- |
| OPA (language Rego) | General rules over JSON | One tool for APIs, Kubernetes, pipelines |
| Cedar | Rules for app permissions | Readable, typed, `forbid` always wins |
| OpenFGA, SpiceDB | Stored relationships | Sharing, groups in groups, large graphs |

OPA and Cedar store no users and no objects: you pass the facts in, or sync them. The Zanzibar-style engines are databases of links, so your service must write a tuple whenever somebody shares something. That's a second copy of the truth.

Since January 2026 there's also a standard call from an app to any decision engine, the OpenID **AuthZEN** Authorization API 1.0. It makes the engine easier to replace.

> [!SENIOR]
> Say when you wouldn't use one. One service, five roles and an owner column don't need an engine: a table, a function and a query filter are easier to read and debug. An engine earns its place when several services in several languages must agree, when someone outside the team has to read or change the rules, or when users build their own sharing.

### Old answers: caches and the revoked member

Checking on every request costs time, so people cache decisions or put roles into the token. Then a removed member keeps access until the cache or the token ends.

Zanzibar's paper names the worse version, the **new enemy problem**. Leo is removed from a folder, and then a private file is added to it. If the check uses an old copy of the links with the new file, Leo gets in. Their fix is a small token, the "zookie", stored with the content. It says "check with links at least this fresh". SpiceDB has the same idea as a ZedToken. OpenFGA instead lets each call ask for higher consistency, which skips its cache.

Decide per action. For reading a public roster, a minute of delay is fine. For removing a person, exporting data or paying, read the current state.

## Code examples

### The three facts in one function

The clinic needs three roles, a list of wards per person, and one small function:

```python
from dataclasses import dataclass

ROLES = {
    "nurse": {"record:read", "dose:write"},
    "doctor": {"record:read", "record:write", "dose:write"},
    "billing": {"invoice:read", "invoice:write"},
}


@dataclass(frozen=True)
class Staff:
    id: str
    roles: frozenset[str]
    wards: frozenset[str] = frozenset()


@dataclass(frozen=True)
class Record:
    id: str
    ward: str
    locked: bool = False


def can(staff: Staff, action: str, record: Record, on_shift: bool) -> bool:
    allowed = set().union(*(ROLES.get(role, set()) for role in staff.roles))
    if action not in allowed:                      # role
        return False
    if record.ward not in staff.wards:             # relationship
        return False
    if record.locked and action != "record:read":  # attribute
        return False
    return on_shift                                # attribute of the moment
```

`ROLES.get(role, set())` matters: a role with a typing mistake gives no permission, not an error page and not a yes. Night shifts need no new role. They're a line in the shift plan.

### The matrix: rules a doctor can read

Test authorisation with a table of who against what. People who know the clinic can check it without reading code:

```python
import pytest

W3, W5 = frozenset({"w3"}), frozenset({"w5"})
STAFF = {
    "nurse here": Staff("n1", frozenset({"nurse"}), W3),
    "nurse elsewhere": Staff("n2", frozenset({"nurse"}), W5),
    "doctor here": Staff("d1", frozenset({"doctor"}), W3),
    "billing": Staff("b1", frozenset({"billing"}), W3),
    "typo role": Staff("x1", frozenset({"docter"}), W3),
}
ACTIONS = ["record:read", "record:write", "dose:write", "record:delete"]
MATRIX = {
    "nurse here":      [True, False, True, False],
    "nurse elsewhere": [False, False, False, False],
    "doctor here":     [True, True, True, False],
    "billing":         [False, False, False, False],
    "typo role":       [False, False, False, False],
}


@pytest.mark.parametrize("who", MATRIX)
def test_matrix(who):
    record = Record("r1", ward="w3")
    got = [can(STAFF[who], action, record, on_shift=True) for action in ACTIONS]
    assert got == MATRIX[who]
```

Most cells are "no", and that's right. Teams tend to test only that the right person gets in. Include an action nobody has, a role that doesn't exist, and the right job in the wrong place. This table has an open record and a person on shift, so add a second one for the locked record and the free day.

### A path through links

Here is the core of a relationship check. Real engines add storage and caching:

```python
TUPLES = {
    ("record:r1", "ward", "ward:w3"),
    ("ward:w3", "nurse", "team:day#member"),
    ("team:day", "member", "staff:ada"),
}
# you may view a record if you are a nurse of its ward
RULES = {("record", "viewer"): ("ward", "nurse")}


def check(thing: str, relation: str, user: str, depth: int = 10) -> bool:
    if depth == 0:
        return False                      # a loop in the data ends in "no"
    if rule := RULES.get((thing.split(":")[0], relation)):
        link, there = rule
        return any(check(target, there, user, depth - 1)
                   for t, r, target in TUPLES if (t, r) == (thing, link))
    for t, r, who in TUPLES:
        if (t, r) == (thing, relation):
            if who == user:
                return True
            if "#" in who and check(*who.split("#"), user, depth - 1):
                return True
    return False


print(check("record:r1", "viewer", "staff:ada"))   # -> True
TUPLES.remove(("team:day", "member", "staff:ada"))
print(check("record:r1", "viewer", "staff:ada"))   # -> False
```

One link was removed, and Ada lost every record of the ward.

The reverse question is harder: "show Ada all records she may view". Calling `check` for 200,000 records isn't a list endpoint. Either the engine offers a "list objects" call, or you keep the links in your own database and turn the rule into a query filter.

### The same clinic in Cedar, and a missing fact

Cedar has `permit` and `forbid`. Without a `permit` the answer is no, and one matching `forbid` beats every `permit`:

```text
permit (
  principal is Staff,
  action in [Action::"readRecord", Action::"writeRecord"],
  resource is Record
) when { principal in Role::"doctor" && resource.ward in principal.wards };

forbid (principal, action == Action::"writeRecord", resource)
when { resource.locked };
```

Ada is a doctor in ward 3, Leo in ward 5. Wards are entities here, not strings, because `in` works on entities. The record `imported` came from the old system, which had no `locked` field. The Python package `cedarpy` gives these answers:

```text
ada readRecord  open      Allow  []
leo readRecord  open      Deny   []
ada writeRecord closed    Deny   []
ada writeRecord imported  Allow  ['error while evaluating policy `policy1`:
  `Record::"imported"` does not have the attribute `locked`']
```

The last line is the one to remember. The `forbid` rule failed with an error, and Cedar **skips** a policy that fails. The `permit` stayed, so the answer is Allow.

Two things fix it. Write the ban so that a missing fact also bans, and check policies against a schema before release:

```text
forbid (principal, action == Action::"writeRecord", resource)
unless { resource has locked && !resource.locked };
```

With `locked?: Bool` in the schema, the validator refused the first version: "unable to guarantee safety of access to optional attribute `locked`". It accepted the second.

### OPA has the same hole in other words

```text
package clinic

default allow := false

allow if {
	input.action in data.roles[input.staff.role]
	input.record.ward in input.staff.wards
	not input.record.locked
}
```

In Rego, a field that isn't there is **undefined**, and `not` undefined is true. So a record without `locked` counts as open. A test with an incomplete input shows it:

```text
data.clinic_test.test_locked_unknown_is_no: FAIL (373.091µs)
PASS: 2/3
FAIL: 1/3
```

Writing `input.record.locked == false` instead makes all three tests pass, because undefined isn't equal to false. `default allow := false` didn't help here: it only speaks when no rule says yes.

### Support staff: a door with a clock

Support needs to see customer data sometimes. The usual shortcut is a role `admin` that sees everything, for ever. Better is a grant for one person, one customer and one hour:

```python
class SupportGrant(Base):
    __tablename__ = "support_grants"
    __table_args__ = (CheckConstraint("approved_by <> staff_id"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    staff_id: Mapped[str]
    account_id: Mapped[int]
    reason: Mapped[str]            # a ticket number
    approved_by: Mapped[str]
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


def may_support(session: Session, staff_id: str, account_id: int) -> bool:
    return session.scalar(select(exists().where(
        SupportGrant.staff_id == staff_id,
        SupportGrant.account_id == account_id,
        SupportGrant.expires_at > datetime.now(UTC),
    )))
```

The constraint refuses a grant that someone approved for themselves. An expired grant no longer matches, so access ends without a clean-up job.

When support acts inside a customer's account, the log must name **both** people: "Kim, as user 7, because of T-881". A token can carry this in the `act` (actor) claim from OAuth token exchange. Keep such sessions read-only by default, and show the customer who was in.

## Pitfalls and interview traps

> [!TRAP]
> **Asking for the role in the code.** `if user.role in ("admin", "manager")` is copied everywhere and forgets the next role. Ask for an action on an object, and keep the mapping in one place.

> [!TRAP]
> **Trusting `default allow := false` or "deny by default" alone.** It covers the case that no rule matched. It doesn't cover a rule that says yes because a fact was missing. Test with incomplete input, and make the ban the answer when a fact is unknown.

> [!TRAP]
> **Taking the facts from the request.** A policy that reads `input.user.department` is worthless if the client sent the department. Facts come from the verified token or your own database.

> [!TRAP]
> **Checking only at the gateway.** The gateway sees `GET /records/r1` and a valid token. It doesn't know the ward. And an internal caller or a queue worker never passes it.

> [!TRAP]
> **Deciding yes when the engine is down.** If the call to the policy service times out, the answer is no for anything sensitive. An engine beside the service or in the process makes that rare.

## Interview questions

### Q1. Explain RBAC, ABAC and ReBAC with one example each.

They base the decision on different facts.

RBAC uses the person's job: accountants may approve invoices. It's easy to read and to audit, and HR can manage it.

ABAC uses facts about the person, the object and the moment: an accountant may approve an invoice below 5,000, during the open booking period. It's exact, but nobody can list who has access without running the rule.

ReBAC uses links between things: you may open a document because it's in a folder that was shared with a team you belong to. It fits products where users share.

In practice I combine them. The role says which kinds of action you can do, the relationship says on whose data, and a few attributes add conditions, such as a locked record. If I had to start with one, I'd take roles plus an owner or membership column, because most business apps need no more.

### Q2. What is role explosion, and how do you get out of it?

It's when the number of roles grows with your objects, not with the jobs. You start with `editor`, then need `editor_germany`, then `editor_germany_readonly`. Soon there are more roles than people, and nobody knows what one of them allows.

The cause is that a role is asked to carry facts it can't express: a place, a customer, a time.

To get out, I list the roles and split each name into job, scope and condition. The job stays a role. The scope becomes data, such as a membership row that says "editor in Germany". The condition becomes a rule. Then I run the old and the new check side by side for a full business cycle, a month end included, and let the old one decide.

"Old yes, new no" means that somebody loses access: often a person who kept it from an earlier job. "Old no, new yes" is the dangerous kind, and I explain every single case before I switch.

### Q3. Where should an authorisation check live: gateway, middleware, service or database?

In more than one place, with different depth. The gateway or middleware checks that the token is valid and that the scope roughly fits. That stops noise early.

The exact decision belongs next to the data, because only there do I know the object. If I check in the repository or in the query, every way in is covered: the REST route, the export, the background job, the GraphQL resolver.

I don't rely on middleware as the only wall. It matches paths, and paths can be written in more ways than you expect. Next.js, for example, says in writing that its Proxy, the former middleware, is not an authorisation boundary.

In the app I only hide what the user can't do. That protects nothing.

### Q4. When would you introduce a policy engine such as OPA or Cedar, and when not?

I wouldn't for one service with a handful of roles. A permission table, one `can` function and scoped queries are easier to read, and a stack trace shows me why somebody was refused.

I'd consider one when several services in different languages must give the same answer, when a security or compliance team needs to read the rules, or when customers write their own rules.

I choose by the shape of the rules. For general conditions over JSON, also for infrastructure, OPA. For application permissions with a schema and readable rules, Cedar. For sharing and nested groups, a Zanzibar-style engine such as OpenFGA or SpiceDB.

The costs are real: a new language, facts that must be delivered to the engine, a new thing that can be down, and list endpoints. An engine first of all answers yes or no for one object. OPA can turn a policy into a SQL filter, and OpenFGA can list objects, but I have to build and test that path separately.

### Q5. What is wrong with this policy?

```text
permit (principal in Role::"accountant",
        action == Action::"payInvoice", resource);
forbid (principal, action == Action::"payInvoice", resource)
when { resource.supplier.blocked };
```

The intention is good: accountants pay invoices, except for blocked suppliers. The problem is what happens if `blocked` or `supplier` is missing on an invoice.

Cedar skips a policy whose evaluation fails. If the attribute isn't there, the `forbid` drops out, the `permit` is left, and the payment is allowed. The engine reports the error beside the decision, but most callers only look at the decision.

I'd turn it round: forbid unless the supplier is known and is not blocked. I'd validate the policies against a schema in the pipeline, where the attribute is marked as optional, so that the unsafe access is refused. And I'd alert on evaluation errors in production, because each one is a rule that didn't run.

There's also no limit on whose invoices an accountant can pay. If there are several companies in the system, that's missing too.

### Q6. How do you test authorisation rules?

With a matrix: people on one side, actions on the other, and an expected yes or no in each cell. I generate one test per cell or row. A product owner can read the table and say "no, billing should see that".

Most cells must be "no". I include the right job in the wrong place, a role that doesn't exist, an action nobody has, and an input with a missing fact.

I also test the enforcement, through the real API with real tokens, because a route may forget to call the function. There I compare the list of routes with the table, so that a new route without an entry fails the build.

After a rule change I replay a sample of yesterday's decisions against the new rules and read the differences before the release.

### Q7. How do you let support staff access customer data safely?

I start by asking what they really need. Often it's a status page with a few fields, not the customer's account.

For the rest I use access for a limited time: one employee, one customer, a ticket number as the reason, a second person who approves, and an end after an hour or so. It's read-only unless the case needs a change. Some companies ask the customer to approve.

When support works "as" the customer, both identities go into the token and the log. The customer's history shows "changed by support", never as if they did it themselves. Some actions stay closed in this mode: changing the password, the email address or the payout account.

I'd also have an emergency path for incidents. It works at once without approval, and it alerts the security channel and forces a review the next day.

### Q8. How does a Zanzibar-style system answer "may Ada view this document"?

It stores relationships as small tuples: document 5 has the parent folder 2, folder 2 has the viewer "members of team Sales", team Sales has the member Ada. A model says how relations combine, for example "a viewer of the folder is a viewer of its documents".

The check walks from the document through these links until it finds Ada or runs out of paths. Many branches are looked up in parallel and cached, since popular groups appear everywhere.

The hard part is freshness. If Ada was removed a second ago and the check reads an old copy, she still gets in. So the caller can ask for an answer that is at least as fresh as a certain write.

The cost for my team is that every share, move and delete must also write tuples. If that second write fails, the two stores disagree. I'd send it through an outbox and compare both sides regularly.

### Q9. The policy service is down for four minutes. What should happen?

Sensitive actions are refused. If "no answer" means "yes", an attacker only has to overload the policy service.

But I'd design it so that this question rarely comes up. A decision is needed on every request, so a remote service is a single point of failure for everything. OPA can run beside the service and Cedar as a library inside it, with the policies already loaded. If the source of new policies is down, the engine continues with the last good version.

For relationship engines, which hold data, I need several copies and a tight timeout. I could accept a cached yes for a minute or two for harmless reads, but only for a decision made before the outage.

Afterwards I check the alert: refused requests must look different in the dashboard when the reason is "engine unavailable". Otherwise the on-call engineer debugs roles for an hour.

### Q10. An auditor asks who could read a certain patient record in March. Can you answer?

With roles only, partly. I need the history of role assignments, not just the current state, plus the version of the role table at that time.

With attributes and relationships it's harder: I'd have to run the March rules over the March data. So I plan for the question early. Memberships and grants get a start and an end instead of being deleted. Policies live in Git with a release tag. And each decision is logged with the principal, the action, the object, the result and the policy version.

Then there are two answers. "Who did read it" comes from the decision or access log, and that's usually what matters after a complaint. "Who could have" comes from replaying the rules.

I'd say openly if we can't answer the second one for past dates. Those logs are personal data too, so they need restricted access and an end date.

### Q11. You inherit an app with `if user.is_admin` in 300 places. What is your plan?

I don't rewrite it all in one go. First I find out what `is_admin` protects, by grouping the 300 places into actions: refund, export, edit user, see logs. It's usually 15 to 20.

Then I add one function, `can(user, action, object)`, which at first returns `user.is_admin`. Nothing changes yet, but each call now names its action. I replace the places in small steps, the dangerous ones first: money, exports, user management. A lint rule stops new uses of the flag.

Now the mapping is in one place, so I can split it. I look at the log to see which admins really use which action. Often 40 people have the flag and 5 need refunds.

The argument for the business is concrete: today one stolen support login can export every customer. Once exports are split off, it can't.

> [!SENIOR]
> Show how you'd measure progress: the number of raw flag checks left, the number of people with each dangerous permission, and grants that were not used for 90 days and can be removed.

## Problem solving

### Problem 1: Rules for a shared family calendar

A family app has parents, children and guests such as a babysitter. Parents can do everything in their family. Children can add events and change only their own. A babysitter sees events only for the evening they're booked, and never events marked private. Which facts do you store, and which rules do you write?

#### Solution

Store **relationships with a role on the link**: `(family, person, role)`. The role belongs to the membership and not to the person, since a babysitter in one family may be a parent in another.

Store on the event: the family, the creator, the time and `private`. For the babysitter, store bookings with a start and an end.

| Who | Read | Add | Change |
| --- | --- | --- | --- |
| Parent of the family | All | Yes | All |
| Child of the family | All not private | Yes | Own events |
| Babysitter, booked now | Not private, in the booking | No | No |
| Everyone else | No | No | No |

The question left open is whether children see private events. Ask, don't guess. The safer choice is no, and it's written in the table where a parent can object.

The list endpoint needs the same rules as a filter: events of families where I'm a member, `private` only for parents, and for a babysitter a join with bookings that overlap. Test with a person who is a parent in one family and a babysitter in another: that's the case a global role gets wrong.

## Recap

- A decision has four parts: principal, action, resource and context. No rule, no fact or no answer means no.
- Roles describe jobs, relationships say whose data, attributes add conditions. Most systems need all three.
- If role names contain places, customers or times, those facts belong in data.
- Code asks for an action on an object, never for a role name.
- Coarse checks at the edge, the exact check next to the data. Hidden buttons protect nothing.
- A missing fact can turn into yes: Cedar skips a `forbid` that fails, and in Rego `not` undefined is true.
- An engine pays off when several services or teams must agree. It doesn't filter your lists for free.
- Support access is for one person, one customer, one reason and a short time, with both names in the log.
- Test with a matrix where most cells say no, and replay real decisions before you change rules.
