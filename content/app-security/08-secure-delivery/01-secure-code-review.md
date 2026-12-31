---
title: Secure Code Review
summary: "How to read a change for security in fifteen minutes: identity, data, deleted lines and what is missing, with a full review of a small diff that a scanner rates almost clean."
level: senior
tags: [code-review, security, authorisation, testing, pull-request]
checked: 2026-12-27
---

## Overview

The pull request is called "Tidy up decorators". It touches a staff page of a school's payroll service:

```diff
-@app.get("/salaries")
 @staff_only
+@app.get("/salaries")
 def salaries():
     return jsonify(load_salaries())
```

One line moved. No word is new, the tests are green, and two people approve. From the next release on, anybody can read the salaries without a login.

In Flask, `@app.get` registers the function that it receives. Before the change, that was the guarded version. Now it registers the bare function, and `@staff_only` wraps a name that no request ever uses. Before: `403` for a stranger. After: `200`.

A **secure code review** reads a change with one extra question: what can somebody do with this who doesn't want what we want? You don't need a list of a thousand attacks for it. You need a fixed way of reading, because normal reading follows the author's story, and the hole is where the story has nothing to say.

In an interview you often get 40 to 80 lines and 20 minutes. They watch the order in which you look, whether you find the missing check and not only the odd line, how you rank what you found, and how you'd write the comment to a colleague.

## How to read a change

### Start with the map, not with line 1

Files in a diff are sorted by name. Risk isn't. Spend the first two minutes on a map:

1. **What is it for?** One sentence. "A patient can invite a relative who then sees the visits."
2. **Which new doors are there?** Routes, message handlers, deep links, exported components, jobs, webhooks.
3. **What's behind them that's worth something?** Other people's data, money, an account, a key, the server itself.

Then read from each door inwards. A 900-line change usually has two or three doors, and most of the other lines can be read quickly.

```mermaid
flowchart TD
  A["What is the change for?"] --> B["New or changed doors"]
  B --> C["Who may come in?"]
  C --> D["Where does the data go?"]
  D --> E["What was removed?"]
  E --> F["What is missing?"]
```

### Two threads to follow

At every door, follow two things separately. People tend to follow only the second one.

**Identity.** Where does the user come from, and where is it used again? Finding `current_user` in the parameters proves nothing. It has to appear in the decision, usually in the query: `where id = ? and owner_id = ?`. An identity that is loaded and never used is the most common serious finding in APIs.

**Data.** Take each value that a caller can choose, and follow it to the place where it acts: an SQL text, a file path, a URL that the server opens, HTML, a log line, a price, a role. At that place ask what the worst value would do.

"A value that a caller can choose" is a wide group. The body and the query are in it, and so are headers such as `Host`, file names, webhook payloads, a deep link, and everything that your own mobile app sends. A row in the database is in it too, if a user wrote it last week.

### Read the red lines

Reviewers look at green lines. A deleted line can hold the only check. For each red line, ask what it did and which green line does it now:

- a condition in a query, such as `and released = 1`
- a decorator, a middleware or a dependency
- a limit, a timeout or a size check
- a test with "forbidden" or "other user" in its name

"Refactoring" is the most dangerous word in a title, because it tells you that nothing changes. Say thanks, and compare the old and the new behaviour anyway.

### Ask what isn't there

A tool and a tired person see what is on the page. The expensive bugs are lines that nobody wrote. It helps to know what a complete change of each kind has:

| The change adds | Look for | Often missing |
| --- | --- | --- |
| An endpoint with an id | Owner or role in the query | Test with a second user |
| Create or update | List of allowed fields | `role`, `price`, `owner_id` refused |
| A link, invite or code | Random, short life, one use | Bound to one person |
| Upload or import | Size, type, new name | Limits for unpacked content |
| A call to a given URL | Fixed list of hosts | Redirects, internal addresses |
| A webhook | Signature over raw bytes | Replay check |
| An app screen by link | Same checks as by tap | The link can't confirm an action |
| Logging | Ids, not contents | Tokens and links in URLs |

Keep a table like this in the repository, with your own framework's names.

### What tools see and what they don't

A static scanner knows dangerous **shapes**: text pasted into SQL, `shell=True`, a weak hash. It doesn't know your **rules**: that a parent may see only their own child, that a draft isn't for patients, that a refund can't be larger than the payment.

So let machines take the shapes, before a person looks. Then the person has time for the rules. The page on security testing tools shows how to set that up.

An AI reviewer is better than a pattern scanner at noticing "this query has no owner". It's also confident when it's wrong, and it doesn't know the rule that was agreed in a meeting. Use it as a first reader, not as the approval.

### When to slow down

You can't read every change this way. Make the slow path depend on what is touched, not on size or on a feeling:

- login, sessions, permissions, payments, uploads, cryptography, exports
- anything that a person without an account can reach
- the build files, the lock file and the permissions of an app

A `CODEOWNERS` file asks the right reviewers for those folders by itself. It only blocks the merge if the branch rule requires their approval. The group has to be big enough: two people who must approve everything become a queue, and then they approve without reading.

After a few hundred lines, people stop following threads and start to scroll. "Please split this" is a security comment.

## A full worked review

### The change

A physiotherapy clinic has an app. Patients see the notes of their visits. The pull request says: "Patients can invite a relative by e-mail. The relative can then read the visits. Tests added." First part:

```diff
+def can_read(patient_id: int, user: int = Depends(current_user)):
+    row = con.execute(
+        "select p.* from patients p "
+        "left join members m on m.patient_id = p.id "
+        "where p.id = ? and (p.owner_id = ? or m.user_id = ?)",
+        (patient_id, user, user)).fetchone()
+    if row is None:
+        raise HTTPException(404)
+    return row
+
 @app.get("/patients/{patient_id}/visits")
-def visits(patient=Depends(own_patient)):
+def visits(patient=Depends(can_read)):
     rows = con.execute(
-        "select day, note from visits where patient_id = ? and released = 1",
-        (patient["id"],))
+        "select day, note from visits where patient_id = ?", (patient["id"],))
     return [dict(r) for r in rows]
```

The second part creates the invite and accepts it:

```diff
+class InviteIn(BaseModel):
+    email: str
+    role: str = "viewer"
+
+@app.post("/patients/{patient_id}/invites", status_code=201)
+def invite(patient_id: int, body: InviteIn, request: Request,
+           user: int = Depends(current_user)):
+    token = "".join(random.choices(string.ascii_letters + string.digits, k=20))
+    con.execute(
+        "insert into invites (token, patient_id, email, role) values (?,?,?,?)",
+        (token, patient_id, body.email, body.role))
+    link = f"{request.base_url}invites/{token}"
+    log.info("invite for %s: %s", body.email, link)
+    send_mail(body.email, "You are invited", link)
+    return {"invited": body.email}
+
+@app.post("/invites/{token}")
+def accept(token: str, user: int = Depends(current_user)):
+    row = con.execute("select * from invites where token = ?",
+                      (token,)).fetchone()
+    if row is None:
+        raise HTTPException(404)
+    con.execute("insert into members values (?,?,?)",
+                (row["patient_id"], user, row["role"]))
+    return {"patient_id": row["patient_id"], "role": row["role"]}
```

Stop here and write down what you see. There are eight findings.

### Doors, identity, data

Two new doors, `invite` and `accept`, and one changed door, `visits`. Behind them is health data, so the bar is high.

**Identity in `invite`:** `user` is loaded and never used again. Nothing connects the caller with `patient_id`. A stranger can invite themselves to any patient. Here it is with user 30, who has nothing to do with patient 1:

```text
GET  /patients/1/visits   user 30   404
POST /patients/1/invites  user 30   201 {"invited": "eve@example.com"}
POST /invites/AjSuongJ... user 30   200 {"patient_id": 1, "role": "owner"}
GET  /patients/1/visits   user 30   200 [... "Draft: call first"]
```

The check that was needed, `own_patient`, already exists in the same file.

**The red line:** `and released = 1` is gone. That last answer contains a draft that the therapist wanted to talk about by phone first. Nobody mentioned it in the description, so it was probably lost while copying.

**Data in `invite`:** `role` comes from the body, and it goes straight into the membership. `Host` is also a value that the caller chooses, and `request.base_url` is built from it. If the proxy passes that header on, our own mail carries a link to somebody else's site, with a valid token in it.

**The token:** `random` isn't made for secrets. Anyone who collects enough of its outputs can compute the next ones, and here a user can invite their own address as often as they like. The token also has no expiry, works any number of times and for any account, is written to the log, and is stored in readable form.

### The findings in order

| # | Finding | Rank |
| --- | --- | --- |
| 1 | Anyone with a login can invite themselves to any patient | Blocks |
| 2 | Drafts are now visible, a filter was removed | Blocks |
| 3 | The sender chooses the role, also `owner` | Blocks |
| 4 | Invite never expires, works many times, for any account | Blocks |
| 5 | Token from `random` | Blocks, one-line fix |
| 6 | Link built from the `Host` header | Blocks, one-line fix |
| 7 | Token written to the log | Fix here |
| 8 | Token stored in readable form | Fix here |

Number 1 comes first, because it needs no luck and no preparation. If you have time for one comment, that's the one.

One more point is worth a question: the route sends mail to any address, so how many invites may one patient send in a day?

And the scanner? `bandit` reads this file and reports exactly one problem, number 5, with severity **Low**. With the common setting "medium and higher", it would report nothing. It's right about the shape. It can't know the other seven.

### The comment

> [!TIP]
> **Blocking: any logged-in user can add themselves to any patient.** `invite` takes `patient_id` from the path, and `user` isn't used. With user 30 I could invite myself to patient 1 and read the visits. Could you use `patient=Depends(own_patient)` here, as in the visits route before? A test with a second user would keep it closed. Happy to pair on it.

It says what an attacker can do, shows the proof, names a fix that fits the code base, and asks for the test. No "you forgot", no lecture.

### The repaired version

```python
class InviteIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str


def digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


@app.post("/patients/{patient_id}/invites", status_code=201)
def invite(body: InviteIn, patient=Depends(own_patient)):
    token = secrets.token_urlsafe(32)
    con.execute(
        "insert into invites (token_hash, patient_id, email, role, expires_at) "
        "values (?, ?, ?, 'viewer', datetime('now', '+2 days'))",
        (digest(token), patient["id"], body.email.lower()))
    send_mail(body.email, "You are invited", f"{PUBLIC_URL}/invites/{token}")
    log.info("invite created patient=%s", patient["id"])
    return {"invited": body.email}
```

A plain SHA-256 is enough for this hash. The token has 256 random bits, so nobody can guess it from a list, as they can with a password.

Accepting uses the invite up in one statement. Two requests at the same moment can't both win:

```python
@app.post("/invites/{token}")
def accept(token: str, user: int = Depends(current_user)):
    row = con.execute(
        "delete from invites where token_hash = ? and email = ? "
        "and expires_at > datetime('now') returning patient_id, role",
        (digest(token), USERS[user])).fetchone()
    if row is None:
        raise HTTPException(404)
    con.execute("insert into members values (?, ?, ?)",
                (row["patient_id"], user, row["role"]))
    return {"patient_id": row["patient_id"], "role": row["role"]}
```

`USERS[user]` stands for the verified address of the account that is logged in, in lower case. Put the delete and the insert in one transaction. Otherwise a crash between them uses up the invite and gives no access.

### Tests that keep it closed

```python
@pytest.mark.parametrize("who, status", [(ADA, 201), (BEN, 404), (EVE, 404)])
def test_only_the_owner_invites(who, status):
    assert invite(who).status_code == status

def test_the_role_is_not_the_senders_choice():
    assert invite(ADA, role="owner").status_code == 422

def test_an_invite_works_once_and_only_for_its_address():
    invite(ADA)
    assert [accept(EVE), accept(BEN), accept(BEN)] == [404, 200, 404]
```

Together with one more test for the drafts, that's six cases. Against the first version of the pull request, five of the six fail. The one that passes is the owner's normal path, which was also the only thing that the author's own tests covered.

> [!NOTE]
> **Coming from mobile or backend:** you already review apps like this for memory and threads: "who holds this reference?", "which thread is this?". Security is the same habit with two other questions: "who is asking?" and "who chose this value?".

## Pitfalls and interview traps

> [!TRAP]
> **"There's an authentication check, so it's fine."** Login answers who somebody is. It doesn't answer whether they may touch this object. Look for the identity in the query, not in the parameter list.

> [!TRAP]
> **Reading only the green lines.** The most harmful line of a change can be a red one: a filter, a limit or a decorator that has no successor.

> [!TRAP]
> **Starting with the first odd thing you see.** In interviews, candidates spend eight minutes on a weak hash and never reach the missing owner check. Walk through all doors first, then go deep.

> [!TRAP]
> **Reviewing only the diff.** The hole may be in how the change meets old code: a helper that expects a checked id is now called from a place that doesn't check. Open the callers of a changed function.

> [!SENIOR]
> Don't stop at the finding. Ask what would make the whole class impossible: a query helper that can't be called without a user, a test that runs every route with a second account, a rule in the scanner for the pattern you just found. A reviewer who finds the same bug for the fourth time has a design problem, not an attention problem.

## Interview questions

### Q1. How do you review a pull request for security?

I use the same order each time. First I read the description and say in one sentence what the change is for. Then I list the doors: new or changed routes, handlers, deep links, jobs.

For each door I follow two threads. The identity: where does the user come from, and is it part of the decision, for example in the query? And the data: each value that a caller can choose, up to the place where it acts, such as SQL, a path, a URL, HTML or a log.

Then I read the deleted lines, because a removed filter doesn't stand out. Last I ask what's missing: the owner check, the limit, the expiry, the test with a second user.

I do this fully for login, payments, personal data and public endpoints. For a colour change I don't. Scanners run before me.

### Q2. What do you look at first if you have only five minutes?

Authorisation at the doors. I search the change for routes and handlers, and for each one that takes an id I check whether the caller's identity is used in the query or in a check just before it. It's the most common serious problem in APIs, it's quick to see, and it needs no special knowledge to abuse.

With the next minute I read the deleted lines of the security-relevant files. Then I look at where input becomes something else: string building near SQL, shell, paths and URLs.

I'd also say openly what I did: "I checked the access rules and the removed lines, not the file import." An approval that suggests more than a quick look is dangerous, since the next person relies on it.

### Q3. What is wrong with this change?

```diff
 @app.get("/reports/{report_id}")
 def report(report_id: int, user=Depends(current_user)):
-    r = db.scalar(select(Report).where(Report.id == report_id,
-                                       Report.owner_id == user.id))
+    r = cache.get(f"report:{report_id}") or load_report(report_id)
     if r is None:
         raise HTTPException(404)
     return r
```

The ownership check has gone. The old query returned the report only if it belonged to the caller. The new one reads by id alone, from the cache or from a loader, and `user` is no longer used. Every logged-in user can read every report by trying numbers.

It's a typical way to lose a check: the change is about speed, the description says "add caching", and the condition was hidden in the query.

I'd keep the cache and put the decision next to it: load the report, then compare `r.owner_id` with `user.id`, and answer `404` if it isn't theirs. The other way is the user's id in the cache key, but then a check that is done only on a cache miss must be exactly right.

I'd ask for a test with a second user, once with an empty cache and once with a warm one, because those are two different paths.

### Q4. A scanner reports nothing on a change. Can you skip the security review?

No. A clean scan means that no known dangerous shape was found. It says nothing about the rules of our product.

A scanner sees text pasted into SQL or a weak random generator. It can't see that a patient's draft must stay hidden, that a coupon works once, or that a manager may approve only the holidays of their own team. Those are the bugs that cost most, and they look like ordinary, clean code.

I use the scan result to decide where I don't have to look. If the tool covers injection well in our framework, I spend my time on access rules, on the order of steps and on what's missing.

If a review finds something that a rule could have found, I write that rule. Over time the machine takes more, and people do the part that needs understanding.

### Q5. How do you write a review comment about a security problem without starting a fight?

I describe what can happen, not what the person did. "With a second account I can read this invoice" is a fact that we can both look at. "You forgot authorisation" is about them.

A good comment has four parts: what an attacker can do, how I saw it, a proposal that fits our code, and the test that would keep it closed. I say clearly whether it blocks. If everything sounds equally urgent, the important one gets lost.

For a serious one I talk to the person first and write the comment afterwards. Nobody should learn in public that they opened patient data.

I also say what's good, if it's true. And if I'm not sure, I ask: "What stops user B from sending A's id here?" Sometimes there is an answer that I missed.

If the problem is already live, I use the incident channel, not a public pull request.

### Q6. Somebody opens a 2,400-line pull request called "refactor, no functional change", with a deadline tomorrow. What do you do?

I'd say that I can't review it in this form, and offer a way that keeps the date.

First I ask for a split: moves and renames in one change, real edits in another. A tool can show moved lines, so the first part goes fast. What remains is usually a few hundred lines.

Then I test the claim "no functional change". Which routes does it touch? Do the tests for "forbidden" and "other user" still exist, and were they edited? A changed test in a refactoring is the first thing I read. I'd also compare the list of routes and their guards, before and after.

If the date is really fixed, I review the risky folders fully, say in writing what I didn't look at, and we ship behind a flag or to a small group first. The product owner decides with that information.

### Q7. What can a secure code review not find?

Everything that isn't in the code. A storage bucket that is open, an old API version still running, a default password on an admin tool, a header that the proxy changes. For this you need a look at the running system.

It's also weak for problems that need two changes, each harmless alone. In March a function starts to trust its caller, in June somebody calls it from a public route. A threat model for the feature sees that better than a review of either change.

And people get tired. Attention falls with the size of a change, so I don't build a process that depends on a perfect reader.

That's why I'd combine: a short threat model before the work, scanners on each push, a focused review, tests with a second user, and an outside test from time to time. Each one misses something else.

### Q8. Half of the code is now written with AI assistants. What changes in your reviews?

The amount grows, and the text looks good. Before, messy code was a warning sign. Generated code is tidy, has comments and handles errors, and the missing owner check looks just as clean as the rest. So I trust style even less, and I go to the doors faster.

I look at three things more often. New packages: does this one exist, who owns it, and do we need it? Repeated patterns: if the assistant copied a weak query once, it's probably in six places. And tests that were written from the code: they prove that the code does what it does.

The author stays responsible. I ask them to explain the access rule in their own words, and if they can't, we aren't ready to merge.

I'd also use it on our side: give the assistant our rules in the repository, and let it do a first pass with our checklist. But the approval has a person's name on it.

### Q9. You find a serious hole in code that was merged months ago, while reviewing something else. What now?

I don't write it into the pull request, which half the company or the public can read. I check quickly and carefully that it's real, with my own test account and as few requests as possible, and I write down what I did.

Then I tell the person responsible for security, or the on-call lead, in a private channel: what it is, who can use it, what data it touches, since when it's live. From here it's an incident until we know more.

The first question is whether we can close it in minutes, with a switch or a one-line fix. The second is whether anybody used it. The logs answer that, so somebody saves them before they expire. If personal data could be involved, the legal team hears about it today.

Afterwards I'd search for the same pattern in other places. It's often there more than once.

And I'd say it plainly in the review of the current change: "I'm holding this one, details in private."

### Q10. How would you get twenty developers to do good security reviews, with no security team?

I'd begin with our own bugs. We take the last ten security problems, sort them by cause, and see which two or three classes come back. The checklist has those, and it fits on one screen.

Then I make the right thing easy: a helper that loads an object only with its owner, a test template with a second user, a few scanner rules for our framework. A review that must catch everything by reading will fail.

I'd find one interested person in each team and spend an hour a month with them on a real diff, in pairs. People learn this by watching somebody follow a thread, not from slides.

I'd measure little: how many findings of the known classes reach production, and how long the careful reviews wait. If the first falls and the second stays under a day, it works.

What I wouldn't do is a mandatory form in each pull request. After two weeks everyone ticks it without reading.

### Q11. In an interview you get 60 lines and 20 minutes. How do you use the time?

I'd talk while I read, because they want to see the method. For two minutes I only ask and map: who calls this, what is worth something here, which lines are doors?

Then I go door by door, identity first, data second. I name each problem with its consequence, "so a customer can read other invoices", and move on. I don't stop at the first interesting one.

At about minute twelve I look at removed or missing things: limits, expiry, logs, errors, a test with a second user.

The last five minutes I use to rank. "If I could block for one thing, it's this one", with a fix in a line or two and the test that proves it.

If I don't know a library, I say so and say what I'd check.

## Problem solving

### Problem 1: The status link

A ticket app opens a page of the payment provider in a browser. When the customer has paid, the provider sends them back by deep link. Review this change:

```swift
func handle(_ url: URL) {
    let parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
    let query = Dictionary(uniqueKeysWithValues:
        (parts?.queryItems ?? []).map { ($0.name, $0.value ?? "") })
    guard url.host == "payment", let order = query["order"] else { return }
    if query["status"] == "paid" {
        store.markPaid(order)
        analytics.log("paid", ["url": url.absoluteString])
        router.show(.ticket(order))
    }
}
```

#### Solution

1. **The link decides that the order is paid.** Anybody can write such a link, on a website or in a message. The app must take it only as "something may have happened", ask the server for the state of the order, and show what the server says. The server knows it from the provider's signed webhook.
2. **If the ticket is shown from local state,** a forged link produces a ticket screen. How bad that is depends on the gate. If staff look only at the screen, it's a free entry. The ticket itself should come from the server, signed.
3. **The whole URL goes to analytics.** Return links often carry a session or payment reference. Log the order's id and nothing else.
4. **A crash by link.** `Dictionary(uniqueKeysWithValues:)` stops the app if a name appears twice, for example `?order=1&order=2`. Input from outside needs the version that decides what happens with duplicates: `uniquingKeysWith`.

Number 1 blocks. The question for the author is: "What happens if I send this link to myself without paying?"

### Problem 2: Rank these five comments

You reviewed a change of a library's API and wrote these notes. The team can fix two before today's release. Which two, and what do you say about the rest?

1. `GET /members/{id}/loans` doesn't compare `id` with the caller. Needs a login.
2. The error page of an internal admin tool shows a stack trace. Reachable only through the company network.
3. Passwords are hashed with bcrypt, and argon2id would be better today.
4. `DELETE /loans/{id}` checks the role in the app, but not on the server.
5. The new CSV export has no limit on the number of rows.

#### Solution

**1 and 4 block the release.** Both are missing access rules that anyone with an account can use with a normal request. 4 changes data, so I'd fix it first: any member can end any loan. 1 shows what other people read, which is private even if no money is involved.

**5 follows within days.** One user can load the server heavily, but a small limit is quick, and it can be watched until then. If the export is open to everyone and the database is small, I'd move it up.

**2 goes into the normal list** with an owner. **3 isn't a finding for this change.** Bcrypt with a proper cost is acceptable. Moving to argon2id is a plan for later, done at each user's next login.

The interviewer listens for the reasons: who can reach it, what they get, and how much preparation it needs.

## Recap

- Map first: what is it for, which doors are new, what is behind them.
- Follow identity and data as two separate threads. A user that is loaded and never used is a finding.
- Read deleted lines. "Refactoring" and "caching" are where checks get lost.
- Ask what a complete change of this kind would have: owner, limit, expiry, one use, second-user test.
- Tools find shapes, people find broken rules. In the worked example the scanner saw one of eight.
- A good comment: what an attacker can do, the proof, a fix that fits, the test, and whether it blocks.
- Rank by reach, gain and effort. Say what you didn't review.
- When a class of bug comes back, change the design so that it can't.
