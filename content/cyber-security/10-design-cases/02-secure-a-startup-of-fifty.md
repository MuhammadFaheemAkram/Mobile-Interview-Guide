---
title: Secure a Startup of Fifty
summary: "Fifty people, thirty-five tools, no security team and a customer who asks for proof: one login, company laptops for the things that matter, a narrow road to production, about 64 dollars a person and month."
level: senior
tags: [security, architecture, startup, identity, devices]
checked: 2026-12-30
---

## Overview

```text
Mon 09:04  lena@example.com  office            second factor: passkey             ok
Wed 03:12  lena@example.com  hosting provider  second factor: satisfied earlier   ok
           app: cloud console
```

No wrong password, no second attempt, no warning. Lena, the head of operations, is asleep. Her company laptop is clean, and the people who check it for two days find nothing.

The answer is in another room. On Sunday she had signed in on her private computer, to approve one invoice. Her son uses it too, and he had installed an add-on for a game. It copied the browser's cookies, among them the one that says "this browser has already passed the login".

The passkey did its job. It protects the moment of the login, not what the browser holds afterwards. And no rule said **which computer** may open the console in which every customer's data lives.

> "We're a startup with fifty people. We have no security team. Secure us."

It sounds small, and it's one of the hardest versions of this round, because you can't hide behind departments. Every hour that you ask for is an hour of somebody who builds the product.

Interviewers push on four points: what you do in the first week, what you refuse to buy, how you treat private phones and laptops, and what happens when a large customer asks for proof.

The six steps come from the topic The Security Architecture Framework.

## Step 1: Ask first

| You ask | They answer | What it changes |
| --- | --- | --- |
| What do you sell, and what do you hold? | Appointment software for 900 physiotherapy practices | Health data of strangers. That's the top line |
| What must work tomorrow at 8:00? | The product. The office can wait | Production before office network |
| Who looks after IT? | An engineer, "when there's time" | We need half a person, officially |
| Which computers do people use? | 40 company laptops, 10 private ones, private phones | The private ones are the open door |
| How many tools? | "Maybe fifteen" | The card statements say 35 |
| Does anybody demand proof? | A chain of 80 practices, by summer | A date and a budget |

The fifth line happens nearly everywhere. Ask the people for a number, then ask the finance person for the card statements. The difference is the list of tools that nobody closes when somebody leaves.

**Out of scope:** weaknesses in the product's own code (the App & API Security track covers them), and the building.

## Step 2: What matters, and who attacks

In order:

1. **Production:** the practices' appointments and patients' data.
2. **The road to production:** source code, build pipeline, cloud console.
3. **Money:** the bank account and the payroll.
4. Everything else, including the wiki.

| Attacker | Already has | How it starts |
| --- | --- | --- |
| Seller of stolen sessions | Cookies and passwords from an infected private computer | The night above |
| Caller with a story | Names and roles from the web site | "I'm new, I can't get in" |
| Fraudster | A real supplier's invoice | "Our bank details have changed" |
| Bots on the internet | Every published hole | An old test server that nobody remembers |
| Former colleague | An account in a forgotten tool | Curiosity, seldom more |

Notice what's missing: somebody who breaks into the office Wi-Fi. For a company whose systems are all on the internet, the office is just a room with good coffee. **Identity and laptops are the wall**, because everything important sits behind a login.

### The sums

**Leavers.** Suppose 12 of the 35 tools hang on the company login, and nine people leave in a year. That's 9 x 23 = 207 accounts to close by hand. If one in twenty is forgotten, about ten live accounts of former colleagues are left at the end of the year. *So we count doors before we buy anything.*

**Hours.** Money can be found. The scarce thing is time. Half an engineer has about 80 hours a month, and 35 tools can eat them all. *So each control must run without daily care.*

**Prices.** Suppose these monthly prices, for 50 people and 56 laptops (six are spares). **EDR** is the sensor on each computer that reports what programs do and can cut the machine off:

```python
people, laptops = 50, 56
monthly = {                      # suppose these prices, in dollars
    "office suite, extra for device rules": people * 10,
    "device management":                    laptops * 6,
    "EDR, watched day and night":           laptops * 15,
    "password manager":                     people * 6,
    "single sign-on surcharge, 5 tools":    people * 5 * 4,
    "copy of mail, files and code":         people * 4,
}
for name, cost in monthly.items():
    print(f"{name:38}{cost:>7,}{cost * 12:>9,}")
```

```text
office suite, extra for device rules      500    6,000
device management                         336    4,032
EDR, watched day and night                840   10,080
password manager                          300    3,600
single sign-on surcharge, 5 tools       1,000   12,000
copy of mail, files and code              200    2,400
```

That's 38,112 dollars a year, or **64 per person and month**. Some office suites already include device management or a password manager, so check before you pay twice.

Now add 600 once for about 20 security keys, 15,000 once for ten laptops, 12,000 for an outside test and half an engineer at 60,000. The first year costs about 126,000, and the person is almost half of it.

Compare with the other side. Suppose the chain of 80 practices pays 120 a month for each: that's 115,000 a year. *For a startup, security is often paid for by one contract. Say so, it's the sentence that the founders remember.*

## Step 3: The drawing

```mermaid
flowchart TD
  L["Company laptop"] -->|1| ID["One login"]
  F["Private phone"] -->|1| ID
  ID --> T["Mail, tools"]
  ID -->|2| C["Code, pipeline"]
  C --> PR["Production"]
  PR -->|3| B["Copies, second account"]
  PR -->|4| W["Watching service"]
```

1. **Staff.** One login with passkeys for everything that supports it. A company laptop opens all tools. A private phone opens mail, chat and calendar inside a managed work area, and nothing else.
2. **Power.** Changes reach production through the pipeline only. People who need to change something by hand take a role for an hour, from a company laptop.
3. **Copies.** The database backup goes to a second cloud account, with its own login and a lock against deletion. The rights of the first account count for nothing there.
4. **Eyes.** Alerts from laptops, from the login and from production go to a service that is awake at night. It may isolate a laptop without asking us.

Now replay the night of the stolen session. Lena's private computer opens nothing any more, so there would have been no session on it to steal. And if a cookie leaks from somewhere else, a visit from a hosting provider at 3:00 reaches people who are awake and may block the account and end its sessions. Before, the thief had the whole night.

> [!NOTE]
> **Coming from mobile or backend:** think of the company login as your API gateway. It's the one place where you can say who, from which device, and how fresh the proof must be. A tool with its own password is an endpoint that goes around the gateway.

## Step 4: Decisions with a price

### Which tools go behind the one login

Many tools offer single sign-on only in a more expensive plan. For all 23, that may double the software bill. So sort them:

| Group | Example | Rule |
| --- | --- | --- |
| Holds customer data, code or money | Code host, error tracker, support desk, payroll, cloud | Must be behind the login. We pay the surcharge |
| Holds internal things | Design tool, wiki, project board | Behind the login if it's free, else password manager |
| Holds nothing | Icon library, colour picker | Password manager. Nobody loses sleep |

Five tools of the first group cost 12,000 a year extra. **Refused:** paying for all of them, because 18 tools without important data don't justify it. **Also refused:** leaving payroll out "because only two people use it". Those two are exactly the ones whom a fraudster writes to.

**Stays open:** a "sign in with" button that people use on their own for new tools. The login's admin page shows these grants. We allow new apps only after a look, and look at the list each month.

**I'd change my mind** if a tool in the second group starts to hold customer data. Error trackers do that quietly, so they're in the first.

### Company laptops for what matters

Three options for the ten private laptops:

| Option | Cost | What it leaves open |
| --- | --- | --- |
| Allow them, ask people to be careful | 0 | The night above |
| Manage the private ones too | Little money, much anger | We could erase family photos. People will refuse |
| **Buy ten laptops** | Suppose 15,000 once | Private phones, handled below |

I'd buy. **Device management** then sets what we'd otherwise have to ask for: disk encryption, screen lock, updates within a deadline, and no local administrator rights in daily use. The login checks a mark from it, "this device is ours and healthy", before it opens code, cloud, support desk or payroll.

For phones, a full takeover isn't needed. Mail and chat run in a managed work area that we can erase without touching the rest. Whoever doesn't want that reads mail on the laptop. Offer the choice and explain what the company can see and what it can't. An honest half page prevents three months of rumours.

**What it doesn't solve:** malware on a company laptop can steal cookies there too. That's why there is EDR with somebody watching, why console sessions are short, and why the most dangerous actions ask for the passkey again.

### A narrow road to production

Suppose six people have administrator rights in the cloud today, "because it was quicker". Change three things:

- **Everyday role: read only.** Enough for most work, without any patient's data in it.
- **Change role: one hour, with a reason and a fresh passkey.** Without the passkey, a stolen session could ask for the role too. The request goes into a chat channel. A second person approves, except in an emergency, and then the message still appears.
- **The two emergency accounts** for the day when the login itself is down. Each has two security keys, in two places. Any use wakes somebody.

The pipeline gets a role through a short-lived identity, not a stored key. The Identity and Access Management topic in the DevOps & Cloud track shows how.

**Refused:** a separate product for privileged access. It's good, it costs a five-figure sum, and for six people the cloud's own roles do the job. Some clouds have the request and the approval built in. Elsewhere a small tool adds that step.

**The price:** an engineer waits two minutes for an approval at 15:00. If it regularly takes twenty, they'll build a way around it. So we measure the waiting time like any other number.

> [!SENIOR]
> A startup changes shape every six months. For each decision, name the size at which it breaks. "Approval in a chat channel works up to about 100 people. The half engineer becomes a full one when we sell to the first hospital. One cloud account per environment is worth doing now, since it's a week today and a project next year."

## Step 5: The first 90 days

The half engineer has about 20 hours a week.

| When | Work | Done when |
| --- | --- | --- |
| **Close**, weeks 1 and 2 | Passkeys for the six admins, then founders and finance. Lock the cloud's root login away. Stored keys listed. Call back before any new bank details | No admin without a second factor. Two people release a payment |
| | List of doors: people, tools, laptops, addresses on the internet | One sheet with an owner for each tool |
| **Build**, weeks 3 to 8 | Laptops managed and encrypted, ten replaced. EDR with the watching service. Five tools behind the login. Passkeys for everybody | Console opens only from company laptops |
| | Backup in a second account. Pipeline without stored keys. Roles for an hour | Nobody can delete both the data and its copy |
| **Prove**, weeks 9 to 13 | Restore the database into an empty account. A practice hour: "Lena's session is stolen." Outside test | Restore time is known. Session ended within 15 minutes |
| | One page each: rules for staff, what to do in an emergency, who decides | Customer's questions answered with facts |

Two rules for this table. **Start with the people who have the most power**, since six passkeys beat fifty in the first week. And tell everybody why, in ten minutes at the weekly meeting, with the story of the private computer. People accept a new laptop far better when they've heard what it prevents.

**What waits:** a log platform, a data loss product, network zones in the office, a certificate. If the customer wants a SOC 2 report, start collecting proof in week 9. SOC 2 is an auditor's report. The first type describes one day, the second a period of some months. So the time runs from the moment when your controls really work.

## Step 6: What goes wrong, and who notices

| What fails | How it looks | How you notice |
| --- | --- | --- |
| A leaver keeps an account | Nothing at all | Compare the staff list with each tool's list, monthly |
| A laptop drops out of management | It works fine for its owner | Laptops that logged in, minus laptops in the console |
| The exception stays | "Just for this week", in March | Each exception has an end date, and the rule returns by itself |
| Alerts reach a sleeping phone | Service calls, nobody answers | One test call a month, at an unfriendly hour |
| Backup can't be read | Green jobs | A restore each quarter, by another person |

The first line is a script of a few lines. One list comes from the people who pay salaries, the other is an export of the tools:

```python
import csv, io
from datetime import date

people = io.StringIO("""mail,last_day
lena@example.com,
omar@example.com,2026-11-30
ivy@example.com,2027-01-31
""")
accounts = io.StringIO("""tool,mail,last_used
code host,Omar@example.com,2026-12-18
design tool,omar@example.com,2026-11-27
error tracker,omar.k@example.net,2026-12-20
cloud console,lena@example.com,2026-12-29
error tracker,build-bot,
""")
today = date(2026, 12, 30)
```

```python
ends = {}
for row in csv.DictReader(people):
    ends[row["mail"].strip().lower()] = row["last_day"]

for row in csv.DictReader(accounts):
    mail = row["mail"].strip().lower()
    if mail not in ends:
        print(f"{row['tool']:14}{mail:20} nobody we know, find the owner")
    elif ends[mail] and date.fromisoformat(ends[mail]) < today:
        late = row["last_used"] > ends[mail]
        print(f"{row['tool']:14}{mail:20} left {ends[mail]}"
              + (", USED SINCE" if late else ""))
```

```text
code host     omar@example.com     left 2026-11-30, USED SINCE
design tool   omar@example.com     left 2026-11-30
error tracker omar.k@example.net   nobody we know, find the owner
error tracker build-bot            nobody we know, find the owner
```

The third line is the interesting one. Somebody invited Omar with his private address, so closing his company account did nothing there. A script that only looks for company addresses would never show it.

**When it's real.** A company of fifty needs one page for 3:00 at night: who can block a person and end all their sessions, in the cloud too, who can take production offline, the numbers of the watching service, the lawyer and the insurer, and a chat group outside the company's own systems. The Incident Response section has the details. The page must be on paper or on a phone, since the wiki may be what's broken.

**Accepted for now:** no watching of the office network, no protection against an engineer who copies data on purpose with their normal rights, and a day of lost data in the smaller tools. The founders sign that list.

## Pitfalls and interview traps

> [!TRAP]
> **Copying a bank.** A design with a security operations centre, network zones and 40 policies shows that you didn't hear "fifty people". Fewer controls that run by themselves beat many that need care.

> [!TRAP]
> **"MFA everywhere, so stolen passwords don't matter."** A second factor protects the login. A stolen session comes after it. Add the device check, short sessions for powerful tools, and a quick way to end them all.

> [!TRAP]
> **Forgetting tools that aren't behind the login.** The company account of a leaver is closed in a minute. The other 23 tools don't hear about it, and neither do API keys that this person created.

> [!TRAP]
> **Managing private phones completely.** It costs trust, may be illegal in some countries, and people find another way. A managed work area for mail and chat is enough for most companies.

> [!TRAP]
> **Buying the certificate first.** A report for customers describes controls that exist. If you start with the documents, you'll write down things that nobody does, and the first good auditor or customer will find it.

## Interview questions

### Q1. You're the first security person in a company of fifty. What do you do in the first week?

I make two lists and close three doors.

The lists: who works here and with which rights, and which tools and computers exist. The finance team's card statements show the tools that nobody mentions.

The doors: every administrator gets a passkey or a security key, starting with the cloud, the code host and the company login. Payment details change only after a call to a number that we already had. And I look at our own addresses from outside, to find an open test server or a database that shouldn't be there.

I also talk to people. What worries them, what broke last year, what would stop the company?

I don't buy anything in week one. I also don't write policies. At the end of the week I show the founders one page: what I closed, what I found, and what I'd do in the next 90 days with a price.

### Q2. A session cookie was stolen from an employee's private computer. Which controls would have stopped it?

The strongest one is a device rule at the login: important tools open only from a computer that the company manages. The cookie then belongs to a session that never got into the cloud console.

Second, short sessions for powerful tools, and a fresh passkey for dangerous actions such as creating a key. A copied cookie then dies soon or gets stuck.

Third, detection. A session that jumps from the office to a hosting provider at 3:00 should call somebody, and that person can block the account and end all its sessions.

What wouldn't have helped is a better password or a second factor at login, because both had been passed honestly.

I'd also say what remains: malware on a managed laptop steals cookies too. Some systems now bind a session to a key in the device, which makes a copy useless. Where it's offered, I switch it on, but I don't count on it for every tool.

### Q3. How do you decide which tools must be behind single sign-on when many charge extra for it?

I sort by what the tool holds. Customer data, source code or money: it must be behind the company login, and I pay the surcharge. Internal things such as a wiki: behind it if it's free, otherwise in the password manager. No data at all: password manager and no discussion.

For a company of fifty, that may be five tools at 4 dollars a person and month, so 12,000 a year. That's real money, and it buys one thing: when somebody leaves or an account is stolen, one switch closes the tools that matter.

There are two traps. An error tracker or a support desk looks harmless and is full of customer data. And payroll is often left out because only two people use it, although those two are the target of every fraudster.

For tools that stay outside, I keep a list with an owner, so leaving still has a checklist.

### Q4. Should employees be allowed to use private devices?

I decide by what the device opens.

For code, cloud, the support desk and payroll: no. A company laptop costs about 1,500, and a private computer is shared, full of unknown software and invisible to us. That's the cheapest risk I can remove.

For mail, chat and calendar on a phone: yes, inside a managed work area. The company can erase that area and sees nothing of the rest. If somebody refuses, they use the laptop.

I explain it openly: what we can see, what we can't, what happens when they leave.

I'd avoid managing private computers completely. It's unpopular, in some countries it's legally difficult, and a wrong click can erase somebody's photos. If the budget doesn't allow laptops for everybody, I start with those who can reach production and money.

### Q5. What would you refuse to buy for a company of fifty, and why?

A log platform with a search team that doesn't exist. The login, the cloud and the laptops have their own alerts, and I send those to a watching service.

An expensive firewall for the office. Nothing important stands there, and people work from home half of the time.

A product against data loss. It needs weeks of rules, and it stops the honest ones. I'd rather limit who can export customer data and log each export.

A separate system for administrator access. The cloud's own roles for an hour, with a small approval step, do that for six people.

I don't say never. For each one I name the point at which I'd change my mind: servers of our own, 200 people, a customer in banking, or an incident that it would have shortened. Refusing with a reason and a date sounds very different from "too expensive".

### Q6. What is wrong with this set-up of a 50-person company?

```text
Login     company account with SMS codes, "optional for founders"
Cloud     6 people with admin, one shared root login in the password manager
Laptops   private or company, antivirus recommended
Backup    snapshots in the same cloud account
Leavers   the office manager closes the mail account
```

The founders' exception is the worst line. They have the most power, their names are public, and they get the best false calls. Codes by SMS can also be read out to a caller or relayed by a false page.

Six permanent administrators and a shared root login mean that one stolen session owns the company, and nobody can say later who it was.

Private laptops bring all of that onto computers which nobody sees.

The snapshots stand in the same account. Whoever gets the admin role deletes the data and the copies in one minute.

And closing the mail account leaves the other tools and the API keys alive.

I'd go in this order: passkeys for admins and founders today, root locked away, backups in a second account, then company laptops, then a leaver's list for all tools.

### Q7. A large customer sends 200 security questions and wants an answer in two weeks. How do you handle it?

I answer truthfully, also where the answer is no. A wrong yes becomes a false statement in a contract, and it comes back after an incident.

First I sort. Most of the 200 are the same 30 questions in other words. I write good answers for those once, with proof such as a screenshot or an export, and keep them for the next customer.

For each no, I add the plan and a date: "company laptops only, from March". Customers accept that more often than people think, as long as the date is kept.

Then I ask the customer which five answers matter most to them. Usually it's second factors, encryption, backups, who can see their data, and how soon we tell them about an incident.

If such letters come each month, a SOC 2 report or an ISO 27001 certificate starts to pay off. It replaces much of the typing, though not the controls.

### Q8. How do engineers get access to production without slowing everybody down?

By default they read. Logs and metrics without personal data answer most questions, and that needs no approval.

To change something, they take a role for an hour, with a fresh passkey and a reason that appears in a channel. A second person approves with one click. In an emergency they approve it themselves, the message is still there, and we talk about it the next day.

Normal changes don't need this at all, since they go through the pipeline.

Two numbers tell me if it works: how long people wait for an approval, and how often somebody takes the role. If the waiting time grows to 20 minutes, they'll keep the role open all day. If the role is taken daily for the same task, that task needs a button in a tool.

The goal is that power exists for an hour when it's needed. A stolen session on a normal evening then finds a reader.

### Q9. How do you make sure that nothing stays open when someone leaves?

I start from the list of the people who pay salaries, because it's nearly always correct by the end of the month.

When the date is reached, the company login is disabled and all sessions are ended. That closes everything behind it. For the tools outside, there's a checklist with an owner per tool.

Then the parts that people forget: API keys and tokens that the person made, shared passwords they knew, their phone number as a second factor on a shared account, and tools to which they were invited with a private address.

Once a month, a script compares the staff list with the user export of each important tool. It reports leavers, and also accounts that belong to nobody. The second list is usually longer.

If somebody is dismissed, the order changes: access ends during the conversation, not the next morning. I agree on that with the people team before it's needed.

### Q10. The founders say security slows down the company. How do you answer?

I ask where it hurts, because they may be right. If an approval takes half an hour or a laptop restarts in a customer meeting, that's a fault in my work and I fix it.

Then I talk about what they care about. "The chain with 80 practices asks for five things. We have three. The other two cost four weeks." That turns it into a sales topic.

I also bring one honest comparison: what a week without the product would cost, and what we'd have to tell 900 practices about their patients' data.

And I offer a trade. Some things get easier with this plan: one login in place of a dozen passwords, a new colleague ready in an hour, no more shared accounts.

If they still decide against something, that's their right. I write down the decision with the risk in one sentence and a date to look again. I don't fight every item.

### Q11. How would you handle security monitoring with nobody awake at night?

I'd buy it as part of the laptop protection. There are services that watch the alerts day and night and may act: isolate a laptop, block an account. For 56 laptops, suppose 15 dollars each a month, about 10,000 a year. One person of our own for a single night shift would cost several times that.

What I keep is the decision about production. The service may cut off a laptop by itself. For the product, they call our on-call engineer, who knows what a stop means for customers.

I feed them the few sources that matter: laptops, the company login, the cloud's control log.

Then I test it. Once a quarter I trigger a harmless known alert at a bad hour and measure the time until the phone rings. The usual weak point is on our side: an old phone number, or a person on holiday.

### Q12. At what size does this design stop working, and what changes?

I'd watch for four signs and not for one number.

Approvals in a chat channel stop working when people no longer know each other, somewhere around 100 to 150. Then rights should follow from the role in the staff system, and a tool grants them.

The half engineer is too little when questions from customers and leavers eat the whole time. For a company with health data, I'd want a full person before 100 people, and a second soon after.

One set of rules for everybody breaks when there are teams with very different work, such as support staff abroad. Then groups and separate rules appear.

And the alerts need a home of their own when an incident review shows twice that we lacked logs.

What should last is the shape: one login, managed devices, a narrow road to production, copies that admins can't delete. I'd rather build those well now than add them at 300 people.

## Problem solving

### Problem 1: The new office

The startup rents a second office. The landlord offers "enterprise security included": his firewall, his Wi-Fi with a password on the wall, and a server cupboard. The founders want to put a file server there "because the internet is slow". What do you say?

#### Solution

**The Wi-Fi is fine, as an internet connection.** We treat it like the one in a hotel. All tools need a login over TLS, laptops have their own firewall on, and nothing trusts "being in the office". If somebody wanted to grant rights by office address, I'd refuse.

**The file server is the real question.** It would be the first important thing outside the login and the watching service: an own operating system to patch, own accounts for leavers, a disk in a cupboard to which the landlord has a key, and a backup that nobody has planned. All that for a slow line.

So solve the slow line: measure it, and ask for a second connection. Suppose that costs 80 a month. The server costs more than that in the first week of somebody's time.

**If the server must exist** (large video files, for example): only a fast local copy, the original stays in the cloud. Then a stolen or encrypted server costs us an afternoon. Encrypted disk, managed like a laptop, reachable only with the company login.

### Problem 2: Plan the last three weeks

It's week 10. The chain of 80 practices signs in three weeks if you can show: company devices only for patient data, a tested restore, and a written plan for incidents. Your state: 31 of 50 laptops managed, backups in the second account but never restored, no plan. You have 20 hours a week. What's the order?

#### Solution

You have 60 hours.

**First the restore, this week.** It has the largest unknown. Suppose it works in four hours: fine. If it fails, you still have two weeks. Whoever leaves it for the last week finds the missing encryption key two days before the signature. Reserve 15 hours.

**Then narrow the laptop goal.** The promise is about patient data, not about all fifty. Who can reach it? Support, operations and some engineers, perhaps 22 people. Check which of these aren't managed yet, say eight. Eight laptops at two hours are 16 hours. Then switch the rule on: the support desk and production open only from managed devices. The rest of the company follows after the signature, and you say so openly.

**The plan for incidents: 10 hours.** Two pages: who decides, whom to call, how we tell customers and how fast. Then play it for an hour with the founders, with "Lena's session is stolen", and add what was missing.

That makes 41 hours. The other 19 are for what goes wrong and for writing down the proof: the date and length of the restore, a screenshot of the device rule, the notes of the practice hour.

**What you don't do** is tick "all devices managed" with 31 of 50. "All people with access to patient data, since the 14th" is true and answers their real worry.

## Recap

- For a company without servers, the login and the laptops are the wall. The office network hardly counts.
- A second factor protects the login. A stolen session comes after it, so ask which device is speaking.
- Count the tools from the card statements. Pay for single sign-on where customer data, code or money lives.
- Company laptops for what matters, a managed work area for mail on private phones.
- Production changes through the pipeline. People take power for an hour, with a reason.
- Backups in a second account that the first one's admins can't delete, and a restore as proof.
- Start with the six most powerful people, then everybody. Tools cost about 64 a person and month here, and the half engineer costs more.
- Compare the staff list with each tool's list every month. Accounts that belong to nobody are the interesting ones.
