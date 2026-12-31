---
title: Secure Design Principles
summary: "Least privilege, deny by default, fail closed, complete mediation and the others, each as a real decision with its price: what you choose at 3 am when the permission service is down."
level: core
tags: [security, least-privilege, fail-closed, defence-in-depth, design]
checked: 2026-12-27
---

## Overview

The dashboard of a clinic's record system shows a strange thing at 14:10. The permission service is timing out, and the 4xx errors of the record API fall to **zero**. For four minutes everything is green. Later somebody reads the code:

```python
async def may_read(user, record):
    try:
        return await ask_policy_service(user, record)
    except TimeoutError:
        return True            # don't block the ward
```

For those four minutes, the receptionist could open every patient's file. The record API itself was never "down", so no alert fired. The comment shows that the author had thought about it, and had a good reason. A nurse must not be locked out in an emergency.

So was `True` wrong? And if you write `False`, who gets hurt?

That is what secure design principles are for. They are short rules, several of them described by Jerome Saltzer and Michael Schroeder in 1975, that tell you which way to lean when a design decision is hard. "Least privilege" and "fail closed" are easy to recite. The skill is to apply them where they cost something.

Interviewers ask for a definition first. Then they give you a case where two principles disagree, or where the safe choice hurts users.

## The principles and what they decide

| Principle | The question it answers |
| --- | --- |
| Least privilege | How much can this part do if it is stolen? |
| Deny by default | What happens to a case nobody thought of? |
| Fail closed | What happens when the check itself breaks? |
| Complete mediation | Is the check made every time, on every path? |
| Defence in depth | What if this one control is missing? |
| Separation of duties | Can one person do the whole harm alone? |
| Secure defaults | What does somebody get who configures nothing? |
| Simple mechanisms | Can one person check that it's right? |
| Never trust the client | Who really decides, their device or our server? |

### Least privilege limits the damage

**Least privilege** means: every user, service and key can do what its job needs, and nothing more. It doesn't stop the break-in. It decides how bad the break-in is.

Take an API that stores orders. If its database user owns the tables, one injection bug can read, change and drop everything. If it may only read and insert orders, the same bug can't touch the audit log or the payroll table next to it. Engineers call the reachable part the **blast radius**.

Think in three directions, because people remember only the first:

- **What:** which actions, on which data.
- **How long:** a token for 15 minutes is a smaller loss than a key that never ends.
- **From where:** a key that works only from your own servers is less useful to a thief.

The price is work. Narrow rights break things when a feature grows, and a team under pressure adds `*`. Keep rights in code, review them with the feature, and delete the unused ones.

### Deny by default handles the case you forgot

**Deny by default** means: if no rule allows something, the answer is no. The opposite is a list of forbidden things, and such a list is always one item short.

The difference shows when the system grows. A new route is added on a busy day and its author forgets the permission line. In an allow-by-default system it is open to everyone, and nobody notices for a year. In a deny-by-default system it answers 403 on the author's own machine, and the fix takes a minute.

The same rule fits everywhere: an upload that accepts three file types, a server that may only call four addresses, a switch over user roles whose `else` branch refuses.

### Fail closed is for the moment the check breaks

**Fail closed** (also "fail secure") means: if the check can't give an answer, the action doesn't happen. **Fail open** means the action goes ahead. The code at the top of this page fails open.

This is easy to confuse with the previous rule. Deny by default is about a **missing rule**. Fail closed is about a **broken check**: a timeout, an exception, a missing key, an empty answer. The OWASP Top 10 of 2025 has a new category, A10 Mishandling of Exceptional Conditions, and failing open is one of the mistakes in it.

Fail closed has a real price: your permission service becomes part of your availability. So decide per action, before the incident:

| Action | If the check is down | Why |
| --- | --- | --- |
| Pay, export, change rights | Refuse | Can't be undone |
| Read a private record | Refuse, with an emergency path | Harm on both sides |
| Post a comment, spam check down | Accept, hold for review | Small harm, easy to undo |
| Show prices, recommendations | Accept | Public anyway |

The emergency path is often called **break glass**: a named, trained person can go ahead after giving a reason, everybody can see that it happened, and somebody reviews it the next day. The nurse isn't locked out, and the receptionist isn't let in.

> [!SENIOR]
> Fail-open code hides from normal monitoring, because it turns errors into successes. Count every time a check could not answer, and alert on that number. "Zero refusals while the permission service is down" should wake somebody up.

### Complete mediation: every time, on every path

**Complete mediation** means that each access is checked at the moment it happens. Nothing gets through because it was allowed earlier or because it came through a side door. Two failures are common.

**The old yes.** You check on Monday and remember the answer. On Tuesday the person leaves the company, but the cached permission, the long-lived token or the signed download link still works. Some delay is normal. Choose it on purpose: "after we remove someone, access ends within 10 minutes" is a decision that you can defend and test.

**The other door.** The web page checks the owner, and the CSV export, the GraphQL field, the admin job and the search index don't. Count the paths to the data, not the screens.

```mermaid
flowchart TD
  W["Web and app"] --> C{"One access check"}
  X["Export job"] --> C
  S["Search"] --> C
  C -->|yes| D["Orders"]
  C -->|no or unknown| R["Refuse and count"]
```

The cure for the second failure is structural: put the check next to the data, in one function or in the query itself, so that a new path has to pass it.

### Defence in depth means layers that fail for different reasons

**Defence in depth** is having a second control for when the first one fails. The word "different" matters. Two layers that break together are one layer.

Take a script that somebody saved as a shop name. Layer one escapes it on the page, so that it shows as text. Layer two is a content security policy, a header that tells the browser which scripts may run. Layer three is a session cookie that scripts can't read. A mistake in a template breaks only the first.

Compare that with one validation function copied into the app and the server. One wrong pattern is wrong twice.

Each layer also costs money, time and false alarms. Ask what a new one catches that the others miss.

### Separation of duties needs a second person

**Separation of duties** means that one person can't do the whole harmful thing alone. Whoever asks for a large refund can't approve it. Whoever writes the code doesn't approve its release.

It protects against a dishonest colleague. Far more often, it protects an honest one whose account was stolen or who made a typing mistake at midnight.

It slows people down, so set a limit. Refunds under 50 euros need one person and appear in a weekly sample. Above that, two.

### Secure defaults and simple mechanisms help the tired engineer

**Secure defaults** mean that the lazy path is the safe path. If a developer has to remember an option to be safe, some will forget. If they have to write something extra to be unsafe, you can find it with a search.

**Simple mechanisms** (the 1975 paper says "economy of mechanism") means: keep the part that decides about security small enough that one person can read it and be sure. Five roles that everybody understands beat 60 permissions with inheritance, which nobody can predict.

A related rule from the same paper is "open design": assume that an attacker has your app file and your API documentation. Only the keys must be secret.

### Never trust the client

The **client** is anything outside your servers: your own app, a browser, a partner's system. It can suggest. The server decides.

In practice, sort the fields of each request into two groups. The user's wishes come from the client: which product, how many, which address. Facts come from your side: the price, who the user is, whether they are an admin, whether the discount applies, whether they paid.

> [!NOTE]
> **Coming from mobile or backend:** checks in the app are still worth writing. They give fast, friendly errors. Just imagine each time that the request was typed by hand, because a person with `curl` never sees your disabled button.

Signals such as App Attest and Play Integrity make cheating harder. They tell the server something about the app and device. They say nothing about whether this user may read that order.

## In practice

### The clinic, fixed

The new check has three results instead of two: yes, no, and "I can't tell".

```python
async def check_read(user: str, record: str, reason: str | None):
    try:
        allowed = await policy.may_read(user, record)
    except Exception:
        if not (reason and on_duty(user)):
            raise HTTPException(503, "can't check access right now")
        await audit.write("emergency_read", user, record, reason)
        return
    if not allowed:
        raise HTTPException(403, "not your patient")
```

With the permission service stopped, three requests give:

```text
reception                      503
nurse of the ward, no reason   503
doctor on duty, with a reason  200   + one audit record
```

Three details carry the design. 503 says "try again", while 403 would tell a nurse that the patient isn't theirs. `on_duty` must read from a place that works while the permission service is down, or the emergency path fails with it. And the audit record is written **before** the function returns: if the log can't be written, there is no emergency access either.

### Least privilege and two people, enforced by Postgres

A refund table where the API can ask and pay, but one person can't do both sides:

```sql
CREATE TABLE refund (
  id           bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  order_id     text NOT NULL,
  cents        int  NOT NULL CHECK (cents > 0),
  requested_by text NOT NULL,
  approved_by  text,
  paid_at      timestamptz,
  CHECK (approved_by <> requested_by),
  CHECK (cents <= 5000 OR paid_at IS NULL OR approved_by IS NOT NULL)
);
CREATE TABLE audit_log (
  at     timestamptz NOT NULL DEFAULT now(),
  who    text NOT NULL,
  action text NOT NULL
);
CREATE ROLE shop_api LOGIN;
GRANT SELECT, INSERT ON refund TO shop_api;
GRANT UPDATE (approved_by, paid_at) ON refund TO shop_api;
GRANT INSERT ON audit_log TO shop_api;
```

`GRANT UPDATE (columns)` is a little-known tool: the API may set the approval and the payment time, and never the amount. Connected as `shop_api`, for a refund of 84.50 that Sam asked for:

```text
UPDATE refund SET paid_at = now() WHERE id = 1;
ERROR:  new row for relation "refund" violates check constraint "refund_check1"
UPDATE refund SET approved_by = 'sam' WHERE id = 1;
ERROR:  new row for relation "refund" violates check constraint "refund_check"
UPDATE refund SET approved_by = 'noor', paid_at = now() WHERE id = 1;
UPDATE 1
UPDATE refund SET cents = 99999 WHERE id = 1;
ERROR:  permission denied for table refund
DELETE FROM audit_log;
ERROR:  permission denied for table audit_log
```

The database can't know whether Noor really clicked. The API must take that name from the session and never from the request body. The database catches the forgotten check and the stolen API password, up to a point: a thief with that password can still write a false name. That is why it is one layer among several.

### A default that is hard to get wrong

A share link in Kotlin. Whoever creates one without thinking gets a private, read-only link for seven days:

```kotlin
import kotlin.time.Duration
import kotlin.time.Duration.Companion.days

enum class Audience { NAMED_PEOPLE, WHOLE_TEAM }

sealed interface Expiry {
    data class After(val time: Duration) : Expiry
    data class NeverBecause(val reason: String) : Expiry
}

data class ShareLink(
    val fileId: String,
    val audience: Audience = Audience.NAMED_PEOPLE,
    val expiry: Expiry = Expiry.After(7.days),
    val canEdit: Boolean = false,
)
```

A link without an end is possible. It needs `Expiry.NeverBecause("public price list")`, which a reviewer sees in the change and which you can search for later.

## Pitfalls and interview traps

> [!TRAP]
> **"Fail closed, always."** For a payment, yes. For a fire door or a doctor in an emergency, a blind "refuse" can hurt people. Decide per action, and give the hard cases an emergency path with a name, a reason and a review.

> [!TRAP]
> **Mixing up deny by default and fail closed.** The first covers a rule that doesn't exist. The second covers a check that couldn't run. A system can have one without the other, and interviewers ask for exactly this difference.

> [!TRAP]
> **Counting layers that share a cause.** A firewall, a gateway and an API that all trust the same leaked admin token are one layer. Ask of each: what must go wrong for this one to fail?

> [!TRAP]
> **Least privilege on the first day only.** Rights grow and never shrink by themselves. Without an end date, or a regular look at unused rights, everybody is an admin after two years.

> [!TRAP]
> **Reciting nine principles.** One principle with a real decision, its price and how you tested it is a stronger answer than the whole list.

## Interview questions

### Q1. What is least privilege? Give an example from an API you could build.

Least privilege means that every person, service and key gets only the rights its job needs, for as long as it needs them. It accepts that something will be broken into one day, and limits what the intruder can do.

For an order API, the database user can read and insert orders. It can't drop tables, change the audit log or read the payroll schema. Migrations run with a different user, and only in the deploy job. The key for object storage can write to one folder. The token for the payment partner lives for minutes.

The cost is that something breaks when the feature grows, and then a tired person adds a star. So I keep rights in code next to the feature, review them in the same pull request, and look for unused rights every few months. To check it, I ask one question: if this key is on the internet tonight, what exactly can a stranger do with it?

### Q2. What is the difference between "deny by default" and "fail closed"?

Both end in "no", but for different reasons.

Deny by default is about a missing rule. Nobody wrote a permission for this new endpoint, so it is refused. Fail closed is about a broken check. The rule exists, but the permission service timed out or the code threw an exception, and we refuse because we don't know the answer.

A system can have one and lack the other. Imagine an API where every route without a rule returns 403, which is deny by default. In its permission call there is a `catch` that returns true, so it fails open whenever that service is slow.

I test them differently as well. For the first, a test lists all routes and fails if one has no rule. For the second, a test makes the permission service time out and expects a refusal, with a metric that counts it.

### Q3. Your permission service is down. Should the API let people in or keep them out?

It depends on the action, and I want that decided before the incident. For anything that can't be undone, such as payments, exports or changes of rights, I refuse. For low-harm actions like posting a comment while the spam check is down, I accept and review later. Public data doesn't need the check at all.

The hard case is private data that somebody needs urgently, like a patient's record. There I refuse by default and add an emergency path: a person on duty gives a reason, it's logged with their name, and somebody reviews each use the next day.

Then I reduce how often the question comes up. The service can keep the last known rules in memory for a few minutes, so a short outage changes nothing. The price is that a removed right lives those minutes longer, so I'd choose that number with the owner of the data. And I'd alert on "checks that couldn't answer", because open failures look healthy on a dashboard.

### Q4. What does defence in depth mean, and when is another layer a waste?

It means that when one control fails, a different one still limits the damage. A good example is a script stored in a shop name. The page escapes it, the content security policy stops unknown scripts from running, and the session cookie can't be read by scripts. A mistake in one template breaks only the first layer.

The layers must fail for different reasons. If the app and the server share the same validation code, one bug passes both. If three systems accept the same admin token, stealing it opens all three.

A new layer is a waste when nobody can say which failure it catches, or when it creates so many false alarms that people stop looking. Then I'd rather put the effort into the first layer: a test for each rule. Layers also shouldn't be an excuse. "The firewall will catch it" is a common reason for leaving an injection bug in place, and firewalls miss things.

### Q5. What is complete mediation, and how does caching work against it?

It means that every access is checked, every time, on every path to the data. An earlier yes doesn't count, and there is no side door.

Caching keeps an old yes. If I store "Lena may read project 7" for an hour and she is removed after one minute, she reads for another 59. Signed download links and self-contained access tokens have the same effect, because nobody asks again until they end.

I don't forbid caching, because asking a permission service for each row can be too slow. I choose the delay on purpose, for example five minutes for reading and none for payments or exports. When a person is removed, I can also delete the cached entry at once. And I write a test: remove access, wait for the promised time, expect a refusal.

The second half is the paths. Exports, search, background jobs and admin tools often skip the check that the page has. So I put it next to the data, where all of them have to pass.

### Q6. "Never trust the client": what does that mean for an app that your own team wrote?

It means that the server treats a request from our app like a request from a stranger, because it can be one. The app runs on a device that somebody else owns. They can change it, or skip it and send requests by hand.

So I split the fields. Wishes come from the client: which product, how many, which address. Facts come from the server: the price, the user's identity from the token, their role, whether a coupon is valid, whether the payment arrived. If a fact arrives in the request, I ignore it or compare it.

Checks in the app still have value for the user, because errors appear at once. They have no security value. Attestation services can tell me that a request probably comes from a real copy of the app on a normal device. That helps against bots. It doesn't tell me that this person owns this order, so the check on the server stays.

### Q7. What is wrong with this code?

```python
def is_admin(user):
    try:
        return "admin" in roles_api.get(user.id)["roles"]
    except Exception:
        log.warning("roles api failed, using role from token")
        return user.token.get("role") != "customer"
```

It fails open twice. When the roles service has a problem, the code falls back to a weaker rule, and an attacker may even be able to cause the problem, for example by overloading that service.

The weaker rule is also written the wrong way round. It asks whether the role is not "customer". So a token with no role, a new role such as "courier" or a spelling mistake makes the person an admin. That breaks deny by default. It should name what is allowed: the role equals "admin".

`except Exception` hides ordinary bugs too. If the answer changes shape and `roles` disappears, everyone gets the fallback, and there is only a warning that nobody reads.

I'd return false when the answer is missing, let the caller send a 503 instead of a 403, count these cases in a metric with an alert, and add two tests: the service times out, and the token has no role.

### Q8. Two principles disagree. Give an example and how you'd decide.

Least privilege and simple mechanisms often pull in opposite directions. Perfect least privilege in an admin tool means 80 small permissions. Then nobody can say what a given person can do, and admins hand out all 80 to stop the complaints. Five clear roles give each person slightly more than needed, and everybody understands them.

I'd start with the roles, and look at the few actions that would really hurt: exports, refunds, changing somebody's login. For those I add a separate right, a second person or an extra login step. So the detail goes where the harm is.

Another pair is fail closed against availability. There I ask which mistake can be undone. Refusing a payment for five minutes is annoying. Paying out twice is money gone.

In both cases I write down the decision, what it costs, and what would make me change it. Then the next engineer knows that it was a choice.

### Q9. How do you make the secure way the easy way for 30 teams?

I look for the mistakes that repeat and move the answer into something the teams already use. If ten teams forget owner checks, I don't write a guideline. I offer a data access function that needs the current user and can't be called without one.

The service template comes with login, denied routes by default, structured logs that hide secrets, and a database user with few rights. Leaving the safe path stays possible, but it needs a visible word in the code, like `public_route(reason="...")`, so that reviewers and a search can find it.

Then I measure adoption, and I listen. If teams go around the template, it is often slow or missing something, and that is my bug to fix. Security that costs a team two days loses against a deadline. If it saves them two days, they'll ask for it.

### Q10. It's 3 am. An on-call engineer wants to switch off the permission check because customers can't log in. You get the call. What do you say?

First I ask what is really failing. "Can't log in" and "can't get permissions" are different, and switching off a check may not even help. Then I ask for the smallest change. Often there is a better one: go back to the last version, use the cached rules for longer, or open only the pages with low risk.

If the check does have to be loosened, I want limits: which actions, for how long, who decides, and a record of every access in that time. Payments, exports and account changes stay closed. A switch with an automatic end is better than a manual change, because at 5 am everybody goes to bed and forgets it.

I don't argue about principles at that moment. The company loses money each minute, and that counts too. The next day we'd look at the design: why did one service stop everything, and why was "switch it off" the only tool the engineer had? The result should be a decided behaviour for this failure and a test for it.

### Q11. How would you prove that a system really fails closed?

By breaking the check on purpose and looking at what comes out. I list each decision point: permission service, token verification, signature check, rate limiter, virus scan. For each I test at least four failures: a timeout, an error, an empty or strange answer, and a missing key or setting. The expected result is a refusal, or the behaviour that we wrote down for that action.

Unit tests cover most of it, because I can replace the service with one that raises. Then I do it once for real in a test environment: stop the service, send normal traffic, and compare the answers. Real clients have retries and fallbacks that nobody remembers.

In production I count "check could not answer" separately from yes and no. If that number rises while refusals don't, something is failing open. I'd also search the code for broad `catch` blocks around permission calls.

## Problem solving

### Problem 1: The feature flag service

Your app reads feature flags from a service. One of them, `require_second_factor`, turns on the second login step. If the service is unreachable, the library returns `false` for every flag. What is the problem, and what do you change?

#### Solution

The library's default is fine for features: when in doubt, the new button stays hidden. For a security control, `false` means "check switched off". So a flag service that is down, or blocked by somebody, removes the second factor for everyone. It fails open.

Changes, from quick to better:

1. Turn the meaning round. Name the flag `skip_second_factor`, so that the default `false` keeps the control on.
2. Pass the default at the call: `flag("require_second_factor", default=True)`, and add a test with the service stopped.
3. Don't control security with a tool that 60 people can click in. Put it into reviewed configuration. If a flag is needed for the rollout, delete it afterwards.

Also ask who can change flags. If anyone in the company can switch off the second factor with one click and no record, the flag tool needs the same protection as the admin page.

## Recap

- Least privilege decides how bad a break-in is: limit what, how long and from where.
- Deny by default covers the rule nobody wrote. Fail closed covers the check that couldn't run.
- Decide the behaviour for a broken check per action, before the incident. Hard cases get an emergency path with a reason, a log and a review.
- Complete mediation: check each time and on each path. Choose the delay of a cached yes on purpose.
- Layers count only if they fail for different reasons.
- Separation of duties protects honest people with stolen accounts as well as against dishonest ones.
- Make the safe way the default, and make the unsafe way visible and easy to search for.
- The client sends wishes. Facts such as price, identity, role and payment come from the server.
- Test the failure: a timeout, an error, an empty answer, a missing key.
