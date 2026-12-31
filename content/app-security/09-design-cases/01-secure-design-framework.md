---
title: The Secure Design Framework
summary: "Six steps with a clock for the security design round: what is worth stealing, where each attacker starts, a drawing with boundaries, one line per threat, two deep decisions, and how you'd notice."
level: senior
tags: [security, system-design, threat-modelling, interview, framework]
checked: 2026-12-27
---

## Overview

A home care company sends 400 carers to 3,000 people who live alone. The app shows today's visits: address, medicine notes, and the code of the key box beside the front door. One evening a carer leaves the phone on a bus, unlocked.

How many front doors does it open? That depends on one rule on the server:

| Who may see a door code | The phone opens |
| --- | --- |
| Every carer who is logged in | 3,000 doors |
| Carers with a visit there today | 15 doors |
| The assigned carer, from 30 minutes before the visit to 15 minutes after | One door, for about 90 minutes |

All three designs have TLS, a second factor at login and an encrypted database. On a slide they look the same. An interviewer who asks about the phone on the bus sees the difference in ten seconds.

A **security design round** gives you one sentence, "design a secure app for home care visits", and about 45 minutes. You aren't asked for a list of security products. You're asked who would attack this, what they would get, which decisions make that small, and how you'd find out.

This page gives you six steps with a clock, and the home care app runs through all of them. The four cases after it use the same steps.

Expect to be pushed in three places: "the attacker already has that", "you can't have both, choose", and "how would you know?"

## The six steps

### The clock

| Step | Clock | You finish with |
| --- | --- | --- |
| 1. What is worth stealing | 0 to 7 | Three or four assets, in order, and what is out of scope |
| 2. Where attackers start | 7 to 11 | Four starting positions |
| 3. The drawing | 11 to 19 | Boxes, arrows, trust boundaries |
| 4. One line per threat | 19 to 27 | Eight to ten lines, three of them marked |
| 5. Two deep decisions | 27 to 39 | Mechanism, trade-off, failure |
| 6. Notice, stop, leave | 39 to 45 | Alerts, off switches, accepted risks |

```mermaid
flowchart TD
  A["Assets and attackers: 11 min"] --> B["Drawing with boundaries: 8 min"]
  B --> C["One line per threat: 8 min"]
  C -->|a missing arrow| B
  C --> D["Two deep decisions: 12 min"]
  D --> E["Notice, stop, leave: 6 min"]
```

If you know the System Design track's method, the first half will feel familiar. The new parts are step 2, where you invite the attacker, and step 6, where you admit what you didn't stop.

> [!TIP]
> Say the plan first: "I'll name what's worth stealing and who wants it, draw the system with its boundaries, walk the arrows for threats, and go deep on two of them. I keep five minutes for detection." Many candidates never reach detection, so naming it early already helps.

### Step 1: What is worth stealing

An **asset** is something that hurts when it's read, changed or gone. Ask questions that put the assets in order, because the order decides everything later.

| You ask | They answer | What it changes |
| --- | --- | --- |
| What is the worst headline? | "Burglars used our app" | Door codes and visit times come first |
| Who else sees the data? | Office staff, family, a payroll company | Three more ways in |
| Do carers have signal at the door? | Often not | Something must live on the phone |
| Who joins and leaves? | 20 people a month | Leaving must work within minutes |
| Which law applies? | Health data in the EU | Notes about medicine need extra care |
| What exists already? | Company login for the office only | Carers need a login of their own |

Now write them down in order: **door codes with visit times**, health notes, the visit log (it's what gets paid), names and addresses.

A door code alone is worth little. A door code, an address and "nobody visits before 17:00" together are a burglary. **Say which combination is dangerous**, since that's a design hint: keep the three apart and join them only for the person who needs them.

Then say what is out: the office laptops, the payroll company's own systems, attacks by a state.

### Step 2: Where attackers start

"A hacker" is no use for a design. Describe an attacker by a **starting position**: what they already have before they begin. For most systems, four are enough.

| Starting position | Already has | Wants |
| --- | --- | --- |
| Stranger on the internet | Nothing, or a list of leaked passwords | Any working account |
| Insider or customer | A valid login | Other people's data |
| Person with a phone or a laptop | A live session | Whatever it can open now |
| Owner of a stolen key | A partner's token, a build secret | Everything that key may do |

This table stops a bad habit: spending 20 minutes on the login. The login only stops the first line. The other three are already inside.

For home care, the second line is a carer who left yesterday, or one who is curious about a neighbour. The third is the bus.

> [!SENIOR]
> Ask "how much would they get?" for each position before you name any control. That number is the **blast radius**: everything one stolen thing can reach. It plays the role that requests per second play in a normal design round. "One carer's session is worth 15 clients a day, so an attacker needs 200 sessions for everybody" is a sentence that sorts all later decisions.

### Step 3: The drawing, with boundaries

Draw the parts and the arrows. Then mark **trust boundaries**: the lines where data comes from someone you control less than yourself. Every arrow that crosses one needs a check on the receiving side.

```mermaid
flowchart TD
  P["Carer's phone"] -->|1| API["Visits API"]
  O["Office browser"] -->|2| API
  API --> DB["Visits"]
  API --> K["Door codes"]
  API -->|3| PAY["Payroll"]
```

The phone, the browser and the payroll company are outside. Everything the API hears from them is a claim until it's checked. The door codes sit in their own store with their own key, because of step 1.

On each arrow, say three facts: **who is calling, how the other side knows that, and what this caller may do at most.** "The payroll company calls with its own key and can read hours and employee numbers, never addresses." One sentence, and a whole class of accidents is gone.

Don't forget the arrows without a user: the pipeline that deploys, the engineer who looks into the database, the backup. If nobody drew them, add them in step 4.

### Step 4: One line per threat

Walk each arrow and ask what could go wrong there. The Threat Modelling topic has a full method with six letters (STRIDE). In an interview there's no time for a complete table, so use one sentence with five parts:

> **Who** starts **where**, does **what**, gets **how much**, and is stopped by **this**.

| Who and where | Does what | Gets | Stopped by |
| --- | --- | --- | --- |
| Finder of the phone | Opens the visit list | 1 code, not 3,000 | Time window, re-check of the lock |
| Carer who left | Uses an old session | Nothing from the next read on | Active flag, checked every time |
| Curious carer | Changes the visit id in a request | Nothing | Assignment check per visit |
| Stranger | Tries leaked passwords | An account, sometimes | Second factor, limits |
| Payroll's stolen key | Reads the export | Hours and numbers only | A narrow answer, one address range |
| Our engineer | Reads the table | Codes in cipher text | Separate key, logged use |

Six to ten lines are enough. Then mark the three that matter, and say why: "The phone, the leaver and the changed id. They need no skill, they'll happen this year, and they lead to the asset at the top of the list."

Sorting out loud is worth more than a longer list. Anyone can produce thirty threats. Few people say which twenty-seven can wait.

### Step 5: Two deep decisions

Offer two and let the interviewer choose. A deep decision has a mechanism, a price and a way to fail.

Take "when can a carer see a code?" The rule is small enough to write down:

```python
from datetime import datetime, timedelta

EARLY, LATE = timedelta(minutes=30), timedelta(minutes=15)

def may_see_door_code(user, visit, now):
    """Deny unless every line says yes. Runs on the server, at each read."""
    return (
        user["active"]
        and user["company"] == visit["company"]
        and user["id"] == visit["carer"]
        and visit["state"] in ("planned", "started")
        and visit["start"] - EARLY <= now <= visit["end"] + LATE
    )
```

Now attack your own rule. Change one fact at a time and look at the answer:

```python
nine = datetime(2027, 3, 1, 9, 0)
visit = {"company": "north", "carer": "ana", "state": "planned",
         "start": nine, "end": nine + timedelta(minutes=45)}
ana = {"id": "ana", "company": "north", "active": True}

tests = {
    "Ana, ten minutes early": (ana, visit, nine - timedelta(minutes=10)),
    "Ana, the evening before": (ana, visit, nine - timedelta(hours=14)),
    "Ana, left the company": (ana | {"active": False}, visit, nine),
    "Ben, same company": (ana | {"id": "ben"}, visit, nine),
    "Ana, visit cancelled": (ana, visit | {"state": "cancelled"}, nine),
    "other company, same id": (ana | {"company": "south"}, visit, nine),
}
for name, args in tests.items():
    print(f"{name:26}{may_see_door_code(*args)}")
```

```text
Ana, ten minutes early    True
Ana, the evening before   False
Ana, left the company     False
Ben, same company         False
Ana, visit cancelled      False
other company, same id    False
```

One yes and five kinds of no. The same table later becomes the automatic test.

**The price.** At a door without signal, the server can't be asked. Three options:

| Option | A lost phone holds | The carer feels |
| --- | --- | --- |
| Codes never leave the server | Nothing offline | Stands in the rain, calls the office |
| Fetch the next code at the last place with signal | One code | Works almost always |
| Load the whole day in the morning | 15 codes | Always works |

I'd take the middle one, delete the code when the visit ends, and give the office a phone procedure for the rest. **Name the option you rejected and what it would have given.** Interviewers often pick up exactly there.

**The way to fail.** What if the visit plan is wrong and a carer swaps at short notice? Then the office reassigns the visit, which is logged, and the code appears. If the safe way is slow, people send door codes in a chat group, and your design has made things worse.

### Step 6: Notice, stop, leave

**Notice.** For each of the three marked threats, say what you'd see. A carer opens about 15 codes a day. Forty in an hour isn't work, so it alerts. A normal web dashboard would show nothing, because every one of those requests is a clean 200.

**Stop.** Which switch ends it, who may use it, and how long does it take? "The office blocks a person, and the next read is refused." "We change the codes of the clients that this session opened. We know which ones, because each read is logged."

**Leave.** Say what you didn't solve: "A carer can write a code on paper. I can't stop that. We change codes when somebody leaves, and I'd have the company accept the rest in writing." A design that claims to stop everything hasn't been looked at closely.

## Decisions you'll be asked to defend

### Defaults, and what moves you

| Question | Default | Move when |
| --- | --- | --- |
| Build the login? | Use an existing identity provider | Login is the product, as in a bank |
| Session or token? | Short access, long part can be cancelled | Many services in many regions |
| Where is access checked? | On the server, beside the data | Never moves to the client |
| Encrypt fields? | Only the top asset, with its own key | A law or a customer asks |
| Certificate pinning in the app? | No | A contract demands it, with backup pins |
| Firewall for web requests? | Fine as an extra layer | Never as the answer to a hole |

The last column shows that you hold opinions for reasons. "It depends" is only a good start if the next words are "on".

### Three sentences for a trade-off

- "This stops the finder of a phone and costs carers a tap. For door codes I'd take that, for the visit list I wouldn't."
- "I can make this impossible or I can make it visible. Impossible costs two months, visible costs two days."
- "I'd accept this risk for the first release, and here is the number that would change my mind."

> [!NOTE]
> **Coming from mobile or backend:** you know things that security specialists often guess: that a phone has no signal at the door, that an app is killed and restarted, that people share a tablet. Use them. A control that breaks real use gets switched off, so knowing the use is security knowledge.

## What each level sounds like

Same system, same question: "What if a phone is stolen?"

| Level | A typical answer |
| --- | --- |
| Mid-level | "The data is encrypted, and we can wipe the phone remotely." |
| Senior | "An unlocked phone has a live session. It shows one door code, for about 90 minutes. The app asks for the face or fingerprint again before a code. The office ends the session, and the log tells us which codes to change." |
| Staff | "The same, and I'd ask why codes exist for months. Codes that change after each visit make this whole question small. The locks cost money, so I'd bring the number of lost phones a year." |

The first answer names features. The second counts what's lost and says how it ends. The third questions the asset itself.

## Pitfalls and interview traps

> [!TRAP]
> **A list of controls in place of a design.** TLS, WAF, MFA, encryption at rest, in three minutes and in no order. Each may be right. None says what a stolen session can reach. Start with the asset and the starting position, and let the controls follow.

> [!TRAP]
> **Twenty minutes on the login.** It feels productive, and it only covers the attacker who has nothing. Broken access control is number one in the OWASP Top 10 of 2025. It's about people who reach what isn't theirs, often with a valid login.

> [!TRAP]
> **"Encrypted at rest" as an answer to a stolen account.** The database decrypts for the API, and the API answers whoever is logged in. Disk encryption helps against a stolen disk or a lost backup.

> [!TRAP]
> **Making it so strict that people walk around it.** If a code takes four steps in the rain, it will be in a group chat by Friday. Ask who uses the thing, where, and in what hurry.

> [!TRAP]
> **Ending without "how would you know?"** Every design is wrong somewhere. If the interviewer has to ask about logs and alerts, you've left five easy minutes unused.

## Interview questions

### Q1. How do you spend the 45 minutes of a security design round?

Seven minutes on what's worth stealing, in order, with the worst headline first. Four minutes on attackers, described by what they already have: nothing, a login, a live phone, a stolen key.

Then eight minutes for a drawing with trust boundaries, and eight to walk the arrows and write one line per threat. I mark three of them and say why these three.

After that I go deep on two decisions for about twelve minutes: mechanism, trade-off, and how each can fail. The last six are for detection, off switches and the risks I accept.

I say this plan at the start. If time runs short, I shorten the list of threats, never the ending, because "how would you notice?" separates people more than a tenth threat.

### Q2. How does a security design round differ from an ordinary system design round?

In an ordinary round, I start from use and load. In a security round, I start from harm: what's worth stealing, and what does one stolen thing give away?

The numbers change with that. In place of requests per second, I estimate the blast radius: how many customers does one session reach, how many tries does a six-digit code survive, how long does a token work after somebody leaves?

The drawing is nearly the same, but I add boundaries, and for each arrow the identity of the caller and the most it may do.

And the ending is different. I say what I'd see in the logs, which switch stops it, and which risk stays. The two rounds share one habit: each decision has a price, and I name it.

### Q3. What is a trust boundary, and how do you find one in a drawing?

It's the line where data or control passes between parties that I trust to a different degree. A phone and my API. My API and a partner. My service and a library that parses a stranger's file.

I find them with one question per arrow: "If the sender lied, would I notice?" If the honest answer is no, there's a boundary without a check.

The easy ones are at the edge. The ones people miss are inside: a worker that takes a customer id from a queue message and believes it, an admin tool that anyone on the office network can open, a webhook without a signature.

On the receiving side of each boundary I want three things: who is calling, is this input in the shape I expect, and may this caller do this to this object.

### Q4. How do you decide which threats deserve time in an interview, and at work?

I ask three things. How likely is it, given what the attacker already needs? How much do they get? And how hard is it to undo?

A changed id in a request needs a browser and five minutes, may expose everybody, and can't be undone once the data is copied. That goes to the top. A broken cipher needs a research team, so it goes to the bottom.

In an interview I mark three and say why. At work I'd add cost: some threats of medium size can be fixed in an hour, and I do those first simply because they're cheap.

What I avoid is a score with two decimals. A sentence such as "needs no skill, happens every year, hits the top asset" convinces a product owner better than 7.4.

### Q5. What does "blast radius" mean, and how do you make it smaller?

It's everything that one stolen or broken thing can reach. For a session, it's the data that the user may open. For a service's database login, it's every table it can read. For a signing key, it's every token that it can create.

I make it smaller in four ways. Less right: the key for reports can't write. Less time: a token for ten minutes, a door code for an hour. Fewer objects: only the visits of this carer. And separate keys: if each customer's data has its own, one leak isn't all leaks.

I like it as a measure since it doesn't depend on guessing how the break-in happens. I can't know which library fails next year. I can decide today what the attacker finds behind it.

### Q6. What is wrong with this design?

```text
App      login with e-mail and password, token valid 30 days
API      checks the token's signature, then answers
Visits   GET /visits/{id}   returns address, notes, door code
Office   same API, the app hides the office buttons
Logs     errors only
```

The largest hole is in line three. The API checks that a token is real but not whether this visit belongs to this carer. Changing the number shows other clients' doors. It also returns the code with everything else, to anyone who is logged in, at any time.

The office line is the same mistake for functions: hidden buttons aren't a check, since the call works without them.

The token lives for 30 days and nothing suggests that it can be cancelled, so a carer who leaves keeps access for up to a month.

And with errors only in the log, reading all 3,000 visits leaves no trace, because every answer is a success.

I'd fix the access check first, then take the code out into its own call, then shorten the token, then log reads of codes.

### Q7. The interviewer says: "Assume the attacker already has a valid login." What changes?

Everything about the login stops mattering, and the question becomes what a normal account can reach.

First, objects: does each call check that this thing belongs to this user? I'd look at reads, lists, search, exports and file links, because the check is often in one and missing in another. Second, functions: can they call the admin endpoints? Third, fields: does the answer hold more than the screen shows, or does an update accept fields such as `role`?

Then volume. A real user opens 15 records a day. If an account can open 3,000 in an hour, limits and alerts are missing.

Last, what lets them become someone else: changing the e-mail address, adding a device, resetting a password. Those need a fresh proof, not only a session.

### Q8. When do you say no to a security control?

When it costs more than the harm it prevents, or when people will work around it.

Certificate pinning is a good example. It protects against a false certificate that the phone trusts, which is rare, and it can lock out every user on the day a key changes. For most apps I don't pin, and I say so. Google and Apple now advise against it in most cases.

Another one is forcing a new password every 90 days. It leads to weaker passwords, and NIST's current rules forbid it.

I also say no to controls without an owner. An alert that nobody reads gives a false feeling of safety. When I refuse one, I offer what I'd do with the same money: "The two weeks for this would pay for an access test on each endpoint."

### Q9. How do you bring detection into a design without turning it into a logging lecture?

I take the three threats that I marked and ask for each: what would be different on that day? Then I need one signal per threat.

For a stolen session in the care app, it's the number of door codes per person per hour. For a leaver, it's any successful read after the last working day, which should be zero. For a partner's stolen key, it's a new address or a new time of day.

These are counters on business actions, so an ordinary error dashboard doesn't have them. All the requests succeed.

I add who gets the alert and what they do in the first ten minutes, since an alert without a next step is noise. And I keep the read log itself complete for sensitive things: it's what tells us later whom we have to inform.

### Q10. You have five minutes left and three topics open. What do you do?

I say it out loud: "I have detection, key handling and the payroll company left. I'd spend three minutes on detection and one sentence on each of the others. Do you prefer something else?"

That shows I can put things in order under pressure, which is much of the job. It also lets the interviewer steer me to what's on their sheet.

For the short ones I give the decision and the reason, not the details. "Door codes get their own key, so a copy of the database doesn't hold them in the clear." "The payroll company gets hours and numbers only, over its own key with one scope."

What I don't do is talk faster. Three rushed topics leave a worse impression than two clear ones and an honest list.

### Q11. The product owner says your design is too expensive. They have two weeks, not eight. What do you cut?

I go back to the threats and ask which control removes the most harm per day of work.

For home care I'd keep three things: the access check on each visit, door codes only in the time window, and blocking a person at once. Together that's perhaps a week, and it covers the bus, the leaver and the changed id.

What can wait: a separate key for door codes, the alert on unusual reads (a daily report does at first), and device checks.

What I don't cut is the read log, because it can't be added afterwards for the days that are already gone.

Then I write down what we left open, with an owner and a date, and the product owner agrees to it in writing. They may take that risk. They shouldn't take it without knowing.

### Q12. What separates a senior from a staff answer in this round?

The senior designs this system safely. They start from assets, count what one stolen thing gives away, choose two or three controls with their price, and know how they'd notice.

The staff answer also asks why the problem exists and who else has it. Do we need to store door codes at all, or could the lock take a code that dies after the visit? If four teams each write an access check, should there be one, with a test that every new endpoint gets for free?

It also covers the time after the launch: who owns this rule in two years, and what stops a new endpoint from skipping it?

It takes only a few sentences, and it only works on top of a sound design. Strategy above a missing access check doesn't impress anybody.

## Problem solving

### Problem 1: Score this mock answer

A candidate gets: "Design a secure system for a school that lets parents report a child as ill." Here is the answer in short:

> "I'd use OAuth with JWTs, TLS 1.3 everywhere and AES-256 in the database. There's a WAF in front, with rate limiting. Parents log in with MFA. We follow OWASP and do a penetration test every year. Passwords are hashed with argon2id."

What is good, what is missing, and how would you open?

#### Solution

**Good:** nothing is wrong. Argon2id is the right choice, and a second factor for parents is a real gain.

**No asset.** What's worth stealing here? Two things: which child is at home today, perhaps alone, and health information about children. The answer names neither, so nobody can tell whether the controls fit.

**No attacker inside.** The likely one is another parent, a separated parent who has lost custody, or a pupil who reports themselves ill. All of them get past MFA, or never meet it.

**No harm from a false report.** If somebody can report a child ill, the school won't look for that child. So a wrong *write* is as bad as a wrong read. The confirmation should go to both guardians, and staff need a list of who is absent and since when.

**No detection and no end.** What happens when custody changes at 10:00?

**A better opening:** "The worst case is that somebody reports a child as ill and the school stops looking. So I'd start with who may speak for a child, how that right ends on the day it changes, and who else is told about each report. Reading comes second: one parent sees one child, and teachers see their own class, for today."

### Problem 2: Find the missing arrows

A team shows this drawing for a library app: phone, API, database. "Everything goes through the API, and the API checks access." You have two minutes. Which arrows do you ask about?

#### Solution

Six that are almost always there and seldom drawn:

1. **The engineer.** Who can open the production database, with which login, and is it logged?
2. **The pipeline.** It can replace the API. Who can change it, and what secrets does it hold?
3. **The backup.** Same data, usually another place and other rights.
4. **The outside services.** Push messages, crash reports, e-mail, analytics. Each gets some data. Does a push show the title of a book about an illness on a locked screen?
5. **Support.** How does staff help a member who can't log in? That path avoids the login.
6. **The files.** Do covers and exports come through the API, or from a storage link that checks nobody?

For each: who's calling, how do we know, what is the most they can do? If the answer to one is "I'd have to ask", that's the first task after the meeting.

## Recap

- Start with what is worth stealing, in order, and say which combination of data is dangerous.
- Describe attackers by what they already have: nothing, a login, a live phone, a stolen key.
- Count the blast radius of each stolen thing before you name a control.
- On every arrow: who calls, how you know, and the most this caller may do.
- One line per threat: who, where, what, how much, stopped by what. Mark three and say why.
- Two deep decisions, each with a mechanism, a price and a way to fail. Name the option you rejected.
- A control that people walk around makes things worse. Ask who uses it, where and in what hurry.
- Finish with what you'd see, which switch stops it, and which risk stays with whose agreement.
