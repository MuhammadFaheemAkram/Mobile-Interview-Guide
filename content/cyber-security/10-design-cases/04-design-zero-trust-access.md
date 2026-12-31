---
title: Design Zero Trust Access
summary: "1,200 people, 40 internal apps and a VPN that opens 1,900 machines to everybody: one gate that asks who, from which device and for which app, a policy you can test, and an order for moving 40 apps with two people."
level: senior
tags: [security, architecture, zero-trust, identity, network]
checked: 2026-12-30
---

## Overview

A tester with a written order sits down in a meeting room, pulls the network cable out of the screen and plugs in her own laptop. No badge, no account. After 40 minutes, this is her note:

```text
machines that answer                 1,900
apps that show a password page          31
open with no login at all                4
   wiki, address book of a printer, camera in hall 2, a test database
places that asked "who are you?"         0
```

The company has a firewall, and it's configured well. It keeps the internet out. But inside, a single question was asked, once, at the front door: **are you in the building?** Whoever is in the building, or on the VPN, may knock at every machine.

> "We have 1,200 people, half of them at home, and a VPN from 2014. The board has heard of zero trust. Design it."

**Zero trust** means that being on the network proves nothing. Each request for each app is decided from facts: who is asking, how did they prove it, which device is it, which app do they want. A **VPN** (virtual private network) does the opposite. It checks you once and then places your computer inside.

It isn't a product that you can order. NIST described it in 2020 in its publication 800-207, as principles and three roles. You'll meet them in the drawing.

Interviewers push on five points: what it does better than the VPN, what happens to the old app that speaks no web language, how often people must log in, what you do when the login service is down, and how you move 40 apps without stopping the company.

The six steps come from the topic The Security Architecture Framework.

## Step 1: Ask first

The company makes building materials at three sites.

| You ask | They answer | What it changes |
| --- | --- | --- |
| Which apps are there? | "About 40." 22 in the browser, 12 with their own program, 6 strange ones | Three kinds of work, and an order |
| Who connects from outside? | 600 people, and 60 technicians of suppliers | Suppliers first: most risk, fewest people |
| Is there one login for all? | Yes for mail, but 31 apps have their own passwords | The login must come first, or there's nothing to decide with |
| Are devices managed? | 1,100 laptops yes, 100 unknown | We can ask for a healthy device |
| Must production run without internet? | Yes, the kilns run day and night | They keep a local way, separate from the office |
| Who does the work? | Two engineers, three days a week each | 78 days of work in 13 weeks |

The third line decides if the project can start. A gate that asks "who are you?" needs an answer that you trust. If the company login still allows a password only, fix that first.

**Out of scope:** the kiln controls themselves, and customers who use the web shop.

## Step 2: What matters, and who attacks

In order: production and shipping go on, payroll and prices stay inside, and engineers' drawings aren't copied.

| Attacker | Already has | On today's network |
| --- | --- | --- |
| Buyer of stolen VPN logins | One name and password | All 1,900 machines |
| Malware on a technician's laptop | The technician's tunnel | All 1,900 machines, at night too |
| Guest in the meeting room | A cable | All 1,900 machines |
| Curious colleague | A normal account | The password page of payroll |

Three very different people, one identical line. That's the diagnosis. Look at the word "all": it's what we're going to change.

### The sums

```python
people, suppliers, apps, used, machines = 1_200, 60, 40, 9, 1_900
print(f"pairs of person and app, possible {people * apps:>10,}")
print(f"pairs that somebody needs         {people * used:>10,}")
print(f"pairs of person and machine, VPN  {(people + suppliers) * machines:>10,}")
print(f"gateway at 8 a head, per year     {(people + suppliers) * 8 * 12:>10,}")
for nines in (99.9, 99.99):
    down = (100 - nines) / 100 * 30 * 24 * 60
    print(f"login service at {nines}%: {down:.0f} minutes down a month")
```

```text
pairs of person and app, possible     48,000
pairs that somebody needs             10,800
pairs of person and machine, VPN   2,394,000
gateway at 8 a head, per year        120,960
login service at 99.9%: 43 minutes down a month
login service at 99.99%: 4 minutes down a month
```

- Suppose each person needs nine apps. Then 10,800 pairs are work. The VPN opens **2.4 million doors** between people and machines. *That's the number for the board, not a word like "modern".*
- About 121,000 a year at a supposed 8 a head. *We compare it with the VPN's licences and with one lost day of shipping.*
- If nine apps each ask for a login daily, that's nine prompts per person. *People then stop reading prompts, and that helps the attacker. So one login, and the device proves itself in silence.*
- Everything now depends on the login service. *43 minutes a month in the wrong hour stops shipping. So we need a plan for that day.*

## Step 3: The drawing

```mermaid
flowchart TD
  U["Person on a company laptop"] -->|1| G["Gateway"]
  T["Technician"] -->|2| G
  G -->|4| D["Decision, logged"]
  G --> C["Connector, dials out"]
  C --> W["Web apps"]
  C --> O["Old server apps"]
```

NIST's three roles are all here. The **policy engine** decides. The **policy administrator** carries the decision out and hands over a session. The **policy enforcement point** is the gate that opens or stays shut. In most products, the first two are a cloud service and the third is the gateway.

1. **Staff** open `payroll.example.com`. The name leads to the gateway, not to the server. At home and in the office it's the same way.
2. **Power:** technicians and administrators use the same gateway with a stricter rule: one machine, a time window, an approval.
3. **Copies:** the backup network isn't an app in the gateway. Nobody gets there with an everyday account.
4. **Eyes:** each decision is a log line with person, device, app and reason. A typical VPN log shows a person and an address, but neither the app nor the reason.

The **connector** is a small program beside the apps. It builds a connection from inside to the gateway, so the firewall needs no open port for incoming traffic. A server with no open port on the internet can't be found by a scanner out there.

One request, step by step:

```mermaid
sequenceDiagram
  participant L as Laptop
  participant G as Gateway
  participant A as Payroll
  L->>G: open page
  G->>G: ask policy: yes
  G->>A: signed name
  A-->>G: page
  G-->>L: page
```

The third arrow matters. The app receives the person's name in a signed header or token and **must check the signature**. If it simply believes a header called `X-User`, anybody who reaches the app directly can be anybody.

> [!NOTE]
> **Coming from mobile or backend:** you've built this already. It's an API gateway that checks a token and the claims in it, only for people and old software in place of apps. Your question "does the service still answer if somebody goes around the gateway?" is the best question in this whole case.

## Step 4: Decisions with a price

### Gateway, better VPN, or build it

| Option | Price | What it leaves open |
| --- | --- | --- |
| Keep the VPN, add a passkey and rules per group | Two weeks of work | One hole in the VPN box opens the network. Rules by address, which nobody can read after a year |
| **Buy a gateway service** | About 121,000 a year | A supplier now stands in front of everything |
| Build a proxy with open source | Little licence, 1 or 2 people for ever | We run and patch the most attacked machine ourselves |

I'd buy it, with two engineers in the team. Examples of the kind are Zscaler Private Access, Cloudflare Access and Microsoft's Entra Private Access.

I'd still do the first line **in week one**, because the project takes months and the stolen password works today. If the box from 2014 can't use the company login, it gets replaced now and not at the end. Authorities in the US, Canada and New Zealand have advised companies since 2024 to move from broad VPN access to this model. It's advice, not a ban. A well-kept VPN with a passkey and narrow groups is better than a half-finished gateway.

**I'd change my mind** for a company of 100 people whose apps are all bought services. They need single sign-on and a device rule, and no gateway.

### How strict, and for what

Three levels are enough. More levels, and nobody knows which one an app has.

| Level | Example | Fresh login | Device |
| --- | --- | --- | --- |
| 1 Normal | Wiki, canteen, staff news | 3 days | Any, also private |
| 2 Sensitive | Payroll, prices, drawings | 12 hours | Company's own, updated |
| 3 Can break things | Servers, network devices, databases | 1 hour | As 2, plus an approval |

Technicians have no laptop of ours, so level 3 as written would refuse them. They get a rule of their own: one remote screen in the browser, after an approval, and nothing else.

As code, the policy for staff fits on a screen. That's an advantage, since you can test it:

```python
from dataclasses import dataclass

@dataclass(frozen=True)
class App:
    groups: frozenset
    level: int                      # 1 normal, 2 sensitive, 3 can break things

@dataclass(frozen=True)
class Ask:
    groups: frozenset
    login: str                      # "passkey", "code" or "password"
    login_age_h: float
    device: str                     # "healthy", "stale" or "unknown"
    approved: bool = False          # a ticket for this hour, level 3 only
```

```python
def decide(app, ask):
    """Every request for every app. Returns (allowed, reason)."""
    if app is None:
        return False, "app not registered"
    if not app.groups & ask.groups:
        return False, "not in a group for this app"
    if ask.login != "passkey":
        return False, "sign in with a passkey"
    if ask.device != "healthy" and app.level > 1:
        return False, ("update this device" if ask.device == "stale"
                       else "company device needed")
    if ask.login_age_h > {1: 72, 2: 12, 3: 1}[app.level]:
        return False, "sign in again"
    if app.level == 3 and not ask.approved:
        return False, "needs an approval for this hour"
    return True, "ok"
```

Now change one fact at a time:

```python
G = frozenset
wiki, payroll, db = App(G({"staff"}), 1), App(G({"hr"}), 2), App(G({"dba"}), 3)
good = dict(login="passkey", login_age_h=0.5, device="healthy")
clerk, hr, dba = G({"staff"}), G({"staff", "hr"}), G({"staff", "dba"})
tests = {
    "clerk opens the wiki": (wiki, Ask(clerk, **good)),
    "clerk opens payroll": (payroll, Ask(clerk, **good)),
    "HR, own private tablet": (payroll, Ask(hr, **good | {"device": "unknown"})),
    "HR, 3 weeks without updates": (payroll, Ask(hr, **good | {"device": "stale"})),
    "HR, password and code": (payroll, Ask(hr, **good | {"login": "code"})),
    "DBA, no approval": (db, Ask(dba, **good)),
    "DBA, approved": (db, Ask(dba, **good, approved=True)),
    "app nobody registered": (None, Ask(clerk, **good)),
}
for name, (app, ask) in tests.items():
    ok, why = decide(app, ask)
    print(f"{name:29}{'yes' if ok else 'no':5}{why}")
```

```text
clerk opens the wiki         yes  ok
clerk opens payroll          no   not in a group for this app
HR, own private tablet       no   company device needed
HR, 3 weeks without updates  no   update this device
HR, password and code        no   sign in with a passkey
DBA, no approval             no   needs an approval for this hour
DBA, approved                yes  ok
app nobody registered        no   app not registered
```

**The reason is for the person.** "Access denied" creates a call to the help desk. "Update this device" creates an update. With 1,200 people, that decides if the project survives its first month.

Two details that a strong candidate adds. The rule runs at the start of a session and **again during it**: if the device becomes unhealthy or the account is disabled, an open session must end within minutes. And the reason goes into the log for refused and for allowed requests.

### When the login service is down

Two failures look the same to people. If only the **login** is down, open sessions can go on. If the **gateway** is down, nothing passes, open sessions included.

In both cases somebody has to choose. If the gate fails open, an attacker who can disturb the login gets in. If it fails closed, nothing ships.

| App | When the login or the gateway is down |
| --- | --- |
| Level 1 and 2 | Login down: open sessions go on until their time is over, new ones wait. Gateway down: everybody waits |
| Shipping | Two named computers per site may reach the server directly, with a sealed local account, two people, alarm on use |
| Kilns | Not affected. Own network, local operation, no gateway in between |
| Repairing the login itself | Two emergency accounts with security keys, tested every 90 days |

**Refused:** "we fail open for one hour". That hour is exactly what an attacker would wish for.

The **price**: on a bad morning, payroll waits 40 minutes. And while the login is down, open sessions run on the last known answer, so an account that was blocked a minute ago may still be inside. I'd ask the head of finance to accept this before the project, not after it.

## Step 5: The first 90 days

First the effort. A web app takes about one day. A program that talks to its server takes three. A strange one takes ten: fixed addresses, own encryption, a vendor who has disappeared.

| Kind | Apps | Days each | Days |
| --- | --- | --- | --- |
| Web | 22 | 1 | 22 |
| Own program, known ports | 12 | 3 | 36 |
| Strange | 6 | 10 | 60 |
| **All** | **40** | | **118** |

Two engineers at three days a week have 78 days in 13 weeks, and the basics need about 20. That leaves 58, which is exactly the first two lines. **The six strange apps are 15% of the apps and half of the work.** They don't fit, and I say so on day one.

| When | Work | Done when |
| --- | --- | --- |
| **Close**, weeks 1 and 2 | Passkey for the VPN. Technicians out of the shared account. Login on the four open services. Guest network for meeting rooms | A cable in a meeting room leads to the internet and nowhere else |
| **Build**, weeks 3 to 8 | Gateway, connectors at three sites. All 60 technicians first. Then the 22 web apps, most used first | Technicians have no VPN any more |
| **Prove**, weeks 9 to 13 | 12 programs. **Close the direct way** for each app that has moved. Repeat the test with the cable | 34 of 40 apps only through the gateway |

Two rules for each app. Before the move, let the gateway **only watch** for a week: who uses it, from which devices? You'll find 30 people whom no group list contains. After the move, the server's own firewall accepts only the connector, plus the two emergency computers in the case of shipping. Without this last step, you have a nicer front door and an open back door.

The VPN stays for the six apps and about 90 people, narrowed to exactly these servers, with an end date.

> [!SENIOR]
> Zero trust for people is the visible half. The other half is servers among themselves: if the wiki server is taken over, may it talk to the payroll database? Give the direction: "Next year, services prove who they are with short-lived certificates, and each server accepts only the callers on its list. Until then, the server network gets four zones." Naming the open half is better than hoping that nobody asks.

## Step 6: What goes wrong, and who notices

| What fails | How it looks | How you notice |
| --- | --- | --- |
| The old way is still open | The gateway works, the direct address too | Scan from the office network each week, compare with the six exceptions |
| Exceptions grow | "Private laptop, only for the audit" | Exceptions have an end date, the count goes to the head of IT |
| Groups grow, nobody shrinks them | 400 people may open payroll | Apps with members who never used it in 90 days |
| A session is stolen after the login | A clean login, then another address | Session changes its device or country: end it |
| The gateway itself has a hole | News on a Friday | Supplier's notices to a phone, a plan for closing level 2 and 3 |
| Somebody adds an app without a gate | Works at once, everybody is happy | New servers appear in the scan, not in the register |

The fifth line deserves honesty. The gateway is a new single door, and doors on the internet get attacked. In exchange for 1,900 targets, we have one that is watched and updated by its maker. That's much better, and it isn't zero, so the servers behind it keep their own logins and updates.

**Accepted for now:** six apps on the VPN until autumn, no protection against somebody who photographs a drawing on the screen, and servers in four coarse zones. The plant manager and the head of finance sign.

The tester comes back in week 13. This is the note we want:

```text
machines that answer                     0
34 apps                                  only through the gateway
6 strange apps                           only through the narrow VPN
```

## Pitfalls and interview traps

> [!TRAP]
> **"We bought zero trust."** A product in front of apps that still answer on their old address changes nothing for an attacker inside. The project is finished when the direct way is closed, app by app.

> [!TRAP]
> **Trust moved from the network to the laptop.** "It's a managed device, so let it in" is the old mistake in a new place. Device, person, app and time count together, and malware runs on managed laptops too.

> [!TRAP]
> **A prompt for every click.** People who confirm nine logins a day confirm the tenth one, which isn't theirs. Let the device prove itself without a question, and ask the person only at a level change or for a dangerous action.

> [!TRAP]
> **Forgetting the plant.** A kiln or a machine must not wait for a login service on the internet. Production gets its own local way, separated from the office network, with physical access rules.

> [!TRAP]
> **Starting with the hardest app.** It takes a quarter, everybody loses patience, and nothing has improved. Start with suppliers and simple web apps, and show the shrinking VPN.

## Interview questions

### Q1. Explain zero trust in two minutes to a manager.

Today our network works like an office building with one guard at the front door. Whoever gets past him can try every room. A stolen password for the VPN is enough to get past him.

With zero trust, each room has its own lock, and the lock asks four things each time: who are you, how did you prove it, is this one of our computers, and do you need this room for your job?

For most people it gets easier. One login in the morning, the same at home and in the office, no VPN to start.

For the company, one stolen password opens almost nothing, and we see in one list who opened what.

It's not a product and it's never completely finished. We move app by app, start with outside technicians, and after 90 days most apps are behind the new door. The costs are about 100 a person and year plus the work of two engineers.

### Q2. What is the difference between a VPN and zero trust access?

A VPN connects a device to a network. After the login, the person can reach whatever the network rules allow, often hundreds of machines, and with many set-ups nobody looks at the decision again until they disconnect.

Zero trust access connects a person to one app. For each app and each session, a policy looks at the person, the login method, the device and the need. The rest of the network stays invisible.

The effect shows with a stolen login. On a broad VPN, the attacker can scan and try every machine. With app access, the password alone opens nothing: they'd need a passkey, for payroll or prices a healthy company laptop too, and even then they'd reach about nine apps.

In fairness, a VPN with a passkey, device check and narrow groups gets close to it. And the VPN has one advantage: it carries any protocol. That's why it often survives for a handful of old apps, with an end date.

### Q3. How do you handle an old application that knows nothing about single sign-on?

First I ask if we still need it. One in ten of such apps has three users and a successor.

If it's a web app, the gateway stands in front of it, does the login and passes the name on. If the app can't use that, people see its old password page behind the gate. That's ugly, but the page isn't visible any more to anybody without a passkey and a company device.

If it has its own program, the gateway's client on the laptop forwards only the connection to this one server and port.

For the really strange ones, I'd publish a remote session: the program runs on a server beside it, and people see only the picture. It costs some comfort.

In all cases the server's firewall accepts only the gateway's connector afterwards. And the app gets a line in the risk list with an owner and a date for its replacement.

### Q4. How often should people have to sign in again?

As seldom as possible for normal things, and freshly for dangerous ones.

I'd use three levels. For the wiki and similar apps, every three days. For payroll or prices, once a working day. For things that can break production, within the last hour, plus an approval.

Between those moments, the device proves itself without asking: a key in its hardware, an up-to-date system, managed by us. If one of these facts changes or the account is disabled, the session ends early.

Frequent prompts feel safe and aren't. People get used to confirming, and then they confirm the attacker's request too.

So I'd rather invest in ending sessions quickly than in short ones for everything. The number that I'd watch is prompts per person and day. If it's above two or three, something in the design is wrong.

### Q5. What happens when the identity provider is down, and everything depends on it?

I decide this before the project starts, per app, together with the owners.

If only the login is down, open sessions continue until they'd end anyway. So most people work on through a short failure, and new logins wait. If the gateway itself is down, nobody gets through, so I look at its availability just as closely. I don't let the gate open without a check, because an attacker could then profit from disturbing the login service.

For the few things that can't wait, such as shipping, there's a local procedure: two named computers at each site that may reach the server directly, and a sealed account, used by two people, with an alarm on use. Production machines never depend on the internet login.

And there are at least two emergency accounts for repairing the login itself, with security keys in different safes, tested every 90 days.

I'd bring a number: 99.9% means 43 minutes a month. If the business can't live with that, we pay for more, or we accept a longer session time for that app.

### Q6. What is wrong with this zero trust design?

```text
Gateway     in front of all web apps, single sign-on with SMS codes
Apps        read the user's name from the header X-User
Servers     same network as before, reachable from every office
Policy      company laptop: allowed. Other device: refused
VPN         stays for everybody, "as a backup"
```

The servers are still reachable directly. So the gateway is optional, also for an attacker in the office or on the VPN. And whoever reaches an app directly can send `X-User: director` and is the director. The header must be signed and checked, and the server must accept only the gateway.

The VPN as a backup for everybody keeps the old hole completely open.

The policy looks only at the device. A clerk with a company laptop may open payroll. It needs the person's group, the level of the app and the age of the login.

Codes by SMS can be relayed through a false login page. With one login for everything, that login deserves a passkey.

First I'd close the direct way and the header, then the VPN, then the login method, then the policy.

### Q7. In which order do you move 40 apps with two engineers?

I sort by risk removed per day.

Suppliers' technicians go first. There are only 60, they use a few machines, and their laptops are the ones that we control least. After four weeks they have no VPN, and that's a visible success.

Then the web apps, most used first. Each takes about a day, so 22 are done in a few weeks, and people notice that work at home has become simpler.

Then the programs with known ports, about three days each. The really strange apps come last or not at all in the first quarter: they may be 15% of the apps and half of the work.

Before each move the gateway only watches for a week, so I learn who really uses the app. After each move, the direct way is closed. An app with an open back door isn't moved.

### Q8. How do you prove to the board that it was worth the money?

With the same measurement before and after.

Before: a laptop at a socket in a meeting room reached 1,900 machines and four services without a login. Afterwards it reaches none. I'd have an outside tester do both, so the proof isn't mine.

Second, one curve: the number of people with broad VPN access. It starts at 1,260 and should fall to under 100.

Third, something for daily life: calls about VPN problems per month, and how long a new technician waits for access.

I'd also show what's still open: six apps, with dates.

I wouldn't claim a percentage of prevented attacks, because nobody can know it. A better sentence is: "In spring, one stolen password reached everything. Today it reaches nothing. Without a passkey nobody gets in, and payroll and prices also need one of our laptops."

### Q9. A supplier needs access to one machine at night. How do you design it?

Each technician has their own identity, either in our directory as a guest or from their company's login, with a passkey. No shared supplier account.

The policy allows one app: the remote view of this one machine. It's closed by default. When the technician calls or raises a ticket, somebody on our side opens it for two hours. For a machine that needs help every night, a fixed window replaces the call.

The technician's laptop isn't ours, so I can't ask for our device check. Therefore they get a picture of a session in the browser, with no direct connection. Malware on the laptop then has no network path to the machine.

The session is recorded, and the log says who, when and what for.

In the contract: they tell us within a day when a technician leaves or when they've been hacked. And once a quarter the supplier confirms the list of names.

### Q10. Does zero trust stop ransomware?

It makes the usual way much harder. It doesn't stop everything.

Ransomware groups often enter with a stolen login or through a hole in a VPN box, and then move from machine to machine. If a login opens only a few apps and the network is invisible, the first step is worth little and the second one is blocked.

What stays: malware on a company laptop that uses the person's open sessions. It reaches their nine apps and shared files. An administrator's laptop is worse, so level 3 needs an approval and a fresh login. And servers among themselves are still open until they get their own rules.

So I'd never use it as a reason to save on backups. Copies that no administrator can delete, sensors on machines and a tested restore belong to the same plan. Zero trust reduces how often and how far, and the backup decides how long.

### Q11. What do you do about the 100 laptops that aren't managed?

First find out whose they are. Usually it's a mix: a company that was bought, developers who wanted freedom, some private machines, and thirty that don't exist any more.

Then a date, not a ban overnight. Until that date they reach level 1 apps, and people see a clear message at the others: "this device needs to be enrolled, it takes 20 minutes".

For developers, I ask what management would break. Often it's local administrator rights. They can have those for an hour on request, and the rest of the rules still apply.

For the bought company, it's a small project of its own, with someone from there in the team.

What I don't do is a permanent exception group. It would grow, and it would contain exactly the people with the most rights. If someone really can't be managed, they get a virtual desktop.

### Q12. Two years later, how do you see whether the design is still intact?

I look for the ways around it.

A weekly scan from a normal office socket should find no server. If one answers, it was added without the gate or somebody opened a rule.

Then I compare lists: apps in the register against servers that run, people in groups against people who used the app in the last 90 days. Groups only ever grow by themselves.

I count exceptions with their dates, and logins that still use something weaker than a passkey.

I'd replay the first attack: a tester with a cable, and a second one with a stolen session of a clerk. The result goes to the board next to the old one.

And I ask a few people how they get at their files when they're in a hurry. If the honest answer is a private mail account, then the design has a hole that no scan shows.

## Problem solving

### Problem 1: The day after

On the first Monday, 34 apps are behind the gateway. At 8:10, 300 people in the main office can't open the order system. At home it works. The gateway's log shows refusals with the reason "sign in with a passkey". The head of sales wants the old way back at once. What do you do?

#### Solution

**Read the reason, don't guess.** The gateway is alive and decides. It refuses since these logins weren't made with a passkey.

**What's different in the office?** Probably shared computers at the counters. People sign in there with a name and password, and their passkey lives in their own laptop or phone. In the test week, most users came from home, so nobody saw it. Check it in two minutes: do the refused devices belong to one group, "counter PCs"?

**Quick relief without giving up the gate.** For this app and this group of devices, allow password plus code for five days, only from these managed computers. An end date is in the rule. Don't open the direct way: then 34 apps would have a back door again, and closing it a second time will need another fight.

**Tell people** within ten minutes what works now and until when.

**The real solution this week:** a security key on a lanyard for each person who works at counters. Suppose 300 people and 40 each: 12,000.

**What was wrong in the plan:** the week of watching counted people but not **places and device kinds**. The next check before a move has one more line: "which devices have used it from which site?"

### Problem 2: Judge the offer

A vendor writes: "Our zero trust box replaces your firewall. All traffic between offices is encrypted and inspected by AI. Employees keep their passwords. Done in one weekend." Which questions do you ask?

#### Solution

1. **What does it decide with?** If passwords stay, then a stolen password passes. Can it demand a passkey and a healthy device from our own login?
2. **Per app or per network?** "Encrypted between offices" still connects everybody with everything. Can a clerk reach the payroll server, yes or no?
3. **What does a laptop see that is plugged in at a meeting room?** That's our test. We'd like to see it in a trial.
4. **What happens if the box fails at 6:00?** And if your cloud fails?
5. **How do the servers behave when somebody goes around the box?**
6. **Who reads the log, and can we export it?**
7. **How quickly did you publish and fix your last serious hole?** It's a box on the internet, and those are favourite targets.

"One weekend" is the most honest warning. Connecting a box takes a weekend. Finding out who needs which of 40 apps takes weeks, and that's the project.

Encryption between offices may still be useful. It's then a network product with a fashionable name, and should cost as much as one.

## Recap

- Being on the network proves nothing. Each request is decided from person, login, device, app and time.
- The VPN question is "what can one stolen login reach?" Here: 1,900 machines before, nothing with the password alone after, and about nine apps for a person with a passkey.
- Connectors dial out, so apps have no open port. Apps check the signed name and accept only the gateway.
- Three levels of apps, a policy that fits on a screen, and tests that change one fact at a time.
- Refusals say what to do next. Prompts stay rare, sessions can be ended fast.
- Decide per app what happens when the login is down. Never fail open.
- Suppliers first, then simple web apps, then programs. Six strange apps are half of the work.
- An app has moved when its direct way is closed. A cable in a meeting room is the test.
