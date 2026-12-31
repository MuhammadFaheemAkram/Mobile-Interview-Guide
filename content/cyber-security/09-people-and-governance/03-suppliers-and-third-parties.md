---
title: Suppliers and Third Parties
summary: "Who has your data, who can log in, who can stop you: sorting suppliers by the damage they can do, asking for facts in place of yes and no, and the first hour after a supplier says that it was hacked."
level: senior
tags: [third-party-risk, suppliers, oauth, contracts, incident-response]
checked: 2026-12-30
---

## Overview

A shop for hiking gear gets a mail from the company that runs its product reviews:

```text
Subject: Security notice

On 21 December an unauthorised party had access to part of our
systems. Integration tokens of some customers may be affected.
We have no evidence that your data was misused. We take the
security of your data very seriously.
```

The first useful question is short: **which token did we give them?** It takes four hours to answer. Marketing signed the contract, an agency built the connection, and the person who clicked "Allow" has left. In the end there are two tokens. One reads all customers. The other comes from a pilot in February, has full rights, belongs to nobody, and still works.

Nothing in the shop's own systems was attacked, and still it's now the shop's incident. Its customers don't have a contract with the review company.

**Third-party risk** is the harm that can reach you through companies you depend on: software services, agencies, hosting, payroll, the firm that looks after the lifts. In Verizon's breach report for 2026, a third party was involved in 48% of the breaches.

Many companies answer this with a questionnaire of 200 questions. Interviewers ask what you'd do instead: how you sort suppliers, what you believe, what goes into the contract, and what you do in the first hour when one of them is hacked.

## How it works under the hood

### Three ways a supplier can hurt you

| Way | Example | What limits it |
| --- | --- | --- |
| **They hold your data** | Payroll, mail sending, support tool | Give them less, delete earlier |
| **They can get in** | Remote support, OAuth token, plug-in, update | Small rights, own accounts, an end date |
| **You stop when they stop** | Payment, hosting, login service | A manual way, an exit plan |

People think of the first and forget the other two. A cleaning company for the server room has no data and holds a key. In July 2024, a faulty update from the security vendor CrowdStrike stopped millions of Windows computers, without any attacker.

So ask three short questions about each supplier: what do they have, what can they reach, and what stops without them?

### Sort first, then look closely

A company with 200 people easily has 150 suppliers. Nobody can examine all of them, and the one that prints the business cards doesn't need it. Three groups are enough:

| Tier | Who is in it | What you do |
| --- | --- | --- |
| **1** | Sensitive data, admin access, or you stop within a day | Look at evidence, talk to them, review each year |
| **2** | Some personal data or a limited connection | Short check, standard contract, look again every two years |
| **3** | Nothing of the above | Order normally |

The amount of money says little about the tier. The free browser extension that can read every page is tier 1. The new coffee machines for 90,000 euros are tier 3, unless they go on the network.

**The tier follows the use and can change.** The review tool was tier 3 when it showed stars. It became tier 1 on the day somebody connected it to the customer database. Tie the check to these moments: new contract, new connection, new kind of data, new owner of the company.

### A questionnaire asks for opinions

Long forms have a simple problem. The supplier wants the contract, a sales person fills in the form, and everybody who wants to sell answers "yes".

In June 2026, it became known that attackers had got into Klue, a tool that collects information about competitors. Snyk, one of the affected customers, described the way in: an old credential, made for the prototype of an integration that was later given up. Nobody had switched it off. From there the attackers collected the OAuth tokens of customers and read data out of their Salesforce systems. "Do you remove credentials that are no longer used?" is a standard question in such forms, and a "yes" to it proves nothing.

Ask fewer questions, and ask in a way that needs a fact:

| Weak question | Better question |
| --- | --- |
| Do you use multi-factor login? | Which of your systems can an employee open without it? |
| Do you encrypt data? | Who in your company can read our data in plain text? |
| Do you patch in time? | When did you close the last critical hole, and how long did it take? |
| Do you have an incident plan? | When did you last practise it, and what went wrong? |
| Do you delete data? | Show us how the data of one ended customer disappeared |

Ten such questions in a call with one of their engineers tell you more than 200 ticks. An honest "that takes us three weeks and we're working on it" is a good sign.

### How to read a report without being an auditor

Tier 1 suppliers often send a **SOC 2** report. It's the opinion of an auditor, not a certificate. Type 1 describes the design on one day. Type 2 looks at how the controls worked over months, so ask for that one. Look at the opinion first. **"Qualified" is bad news here:** it means "yes, except for" something important. Then four places are worth your half hour:

1. **Scope.** Is the product you buy in it, or only the older one? Is their hosting company left out?
2. **Period.** When did it end? A report that ended 14 months ago says little about today.
3. **Exceptions.** The auditor lists what didn't work, and the company comments.
4. **Your part.** A section with controls that the *customer* must do, such as "the customer removes leavers". If you don't, the promise doesn't hold.

An **ISO 27001** certificate has a scope too, in one sentence. "The headquarters in Leeds" doesn't cover the data centre. Both papers show that somebody works in an orderly way. Neither shows that no hole is open today.

> [!NOTE]
> **Coming from mobile or backend:** you've done this for libraries. "Many stars" and "last release three years ago" are facts, "we take security seriously" in the readme isn't. SDKs and packages are covered in the Dependencies and Supply Chain topic of the App and API Security track. Here the supplier runs the code, and you don't even see the version.

### What belongs in the contract

After the signature you have little to bargain with until the renewal. Before it, the sales person wants to help you. For tier 1 and 2, ask for these in plain words:

- **Tell us quickly.** "Within 24 hours of a confirmed incident, also if you don't know everything yet", to an address that is read at night.
- **Help us.** Logs of our account, a technical contact, and answers during the incident.
- **Our data.** Where it is, what it may be used for (training of AI models included), and how it's deleted at the end, with a confirmation.
- **Your suppliers.** A list, and a warning before a new one gets our data.
- **Proof.** A current report each year, and the right to check them, above all after an incident.
- **The end.** Export in a usable format, and a time during which the service goes on.

The law asks for a part of it. Under the GDPR, a company that processes personal data for you needs a contract that also lets you audit it, and it must tell you about a breach without undue delay. If you have to report to the authority, your own 72 hours start when **you** become aware. NIS2 makes the security of the supply chain a duty for many companies in the EU, so small suppliers outside its reach get the questions anyway. Banks and insurers under DORA must keep a register of all their technology contracts, with a tested plan for leaving the important ones. DORA also says that the financial company stays fully responsible. That sentence is right for everybody else too: **you can give away the work, but not the responsibility.**

A small customer can't change the contract of a large cloud company. Then the lever is different: which data goes in, which settings you use, and whether you could leave.

### Give access as if they'll be hacked

You can't check how careful a supplier is on an ordinary Tuesday. You can decide how much a stolen token of theirs is worth:

- **One account per supplier and purpose.** Then you can switch off exactly one, and the log says who it was.
- **Small rights.** The review tool needs the order number and an address for the mail. It doesn't need `read-all`.
- **Doors that close by themselves.** Remote support is switched on for the visit and ends after two hours.
- **A second factor, or fixed sender addresses,** for connections between machines.
- **An owner with a name on your side,** and a date when the access ends.
- **A log that you hold,** not they.

And look at what lies in the data you hand over. When tokens of the Salesloft Drift integration were stolen in August 2025, the attackers searched the copied support cases for more keys: AWS keys, passwords, access to Snowflake. Customers had written them into tickets. One supplier's hole became a way into other systems.

## In practice

### A register that fits on one screen

The review company's entry after the clean-up, with one token left and an owner for it:

```yaml
supplier: Review widget Ltd
what_for: product reviews and review mails
owner: Head of marketing
tier: 1
has: [name, email, order history]
can_reach: customer system, read, through one OAuth app
we_stop_without_them: no, stars disappear
credentials: [crm-sync]
switch_off: Disable the app "Reviews" in the customer system
their_security_contact: security@reviews.example, tested 2026-10-02
their_suppliers_seen: 2026-10-02
contract_until: 2027-02-28
```

`switch_off` is the line that saves the four hours from the opening. Test it once on a quiet morning: what breaks if this supplier is off? Without that knowledge nobody will dare to do it at 2 am.

### Find the doors that nobody closed

Export the credentials of all suppliers from your systems into one list. A few checks sort it:

```python
TODAY = date(2026, 12, 30)
BROAD = {"full", "admin", "read-all"}

def problems(row):
    if not row["owner"]:
        yield "nobody owns it"
    if row["contract_end"] and date.fromisoformat(row["contract_end"]) < TODAY:
        yield "contract is over"
    if not row["last_used"]:
        yield "never used"
    elif (TODAY - date.fromisoformat(row["last_used"])).days > 90:
        yield "not used for 90 days"
    if row["rights"] in BROAD:
        yield f"rights: {row['rights']}"
```

For five invented entries, the shop before the clean-up:

```text
Review widget  oauth crm-sync     nobody owns it; rights: read-all
Review widget  oauth crm-test     nobody owns it; not used for 90 days; rights: full
Old payroll    sftp user pay01    contract is over
Lift service   vpn user lift      never used; rights: admin
```

The third line is the interesting one. The contract with the old payroll company ended a year ago, and its account was used on 1 December. Either somebody forgot to move something, or somebody else is using it. Ask today.

The fifth entry has an owner and small rights, so it doesn't appear. Run this each month and send every owner their own lines.

### The first hour after "we were hacked"

```mermaid
flowchart TD
  A["Notice from the supplier"] --> B["Which data, which access?"]
  B --> C["Switch off tokens and logins"]
  C --> D["Search your own logs"]
  D --> E{"Used from strange places?"}
  E -->|yes| F["Full incident on your side"]
  E -->|no| G["Rotate, wait for facts"]
```

1. **Open an incident with one leader,** even if it may turn out small. Write down when you learned of it, because legal deadlines count from there.
2. **Use the register:** data, credentials, owner, switch.
3. **Cut the connection.** Disable the app or the token on **your** side. Don't wait for the supplier to do it. Check in the log that the calls really stop. Don't delete the entry, or its history may go too.
4. **Save your logs** for this account, from well before the date in the mail.
5. **Look at what the account did.** New addresses, unusual hours, large exports, odd program names. Take the supplier's list of signs if there is one.
6. **Search what they could read** for secrets: tickets, notes, file names. Rotate each key you find.
7. **Ask your questions in writing,** and bring in the data protection officer and the lawyer.

"We have no evidence of misuse" is a sentence about their search. Your log can answer the question for your side, and it often can before they do.

### What to ask them

```text
1. Since when did the attacker have access? How do you know the start?
2. Was our account, our data or our token touched? Yes, no, or unknown?
3. Which fields? Please send the list for our customer number.
4. Are they out? What did you do to be sure?
5. Which addresses and program names should we search for in our logs?
6. Have you replaced the keys that you use to reach us?
7. When do we hear from you next, and who is the technical contact?
```

"Unknown" is an allowed answer to number two, and an important one. Treat it as "yes" until there's something better. Before you switch the connection on again, get new credentials, smaller rights than before, and an answer to number four that you believe.

## Pitfalls and interview traps

> [!TRAP]
> **"They have ISO 27001, so we're fine."** Read the scope. The certificate says that a management system exists for certain places. It says nothing about the token that you gave them, and that's your part.

> [!TRAP]
> **Sending the same 200 questions to everybody.** The print shop gives up, the important supplier sends a standard PDF, and your team files paper. Sort by damage first, then ask few suppliers hard questions.

> [!TRAP]
> **Waiting for the supplier's final report.** It may take weeks. The access is yours, and so is the log. Switch off, search and rotate in the first hour.

> [!SENIOR]
> Buy fewer things. Every supplier removed takes away a contract, a token, a review and a possible bad morning. When a team asks for a new tool, look first at whether one that you already checked can do it. And tell the business the price of concentration too: one supplier for login, mail and files is simple to protect, and one bad day there stops everything.

## Interview questions

### Q1. What is third-party risk, and why does it matter so much?

It's harm that reaches us through companies we depend on. There are three ways. They hold our data and lose it. They have access to our systems, and somebody uses it. Or they stop working, and we stop too.

It matters because the number of connections has grown. A normal company has a hundred or more software services, many joined by tokens that work without a login screen. In Verizon's report for 2026, a third party was involved in 48% of the breaches.

It's also hard to control. I can't patch their servers or see their logs. What I can decide is how much I give them, how small the rights are, how fast I can switch them off, and what the contract says.

And the responsibility stays with us. Our customers gave their data to us, and they won't care whose server it was.

### Q2. You have 150 suppliers and one person for this work. How do you start?

I sort by possible damage, not by invoice. Three questions for each: do they have sensitive data, can they get into our systems, do we stop within a day without them? One "yes" with weight puts a supplier in the top group. That's usually 10 to 20 out of 150.

For the list itself I ask finance for all payments and look in our login system for all connected apps. The second list always has names that the first doesn't.

Then I spend my time on the top group. I look at the access first, because that I can change this week: owners, rights, unused tokens. After that comes the evidence: a call with an engineer, a report, the contract at the next renewal.

The middle group gets a short standard check. The rest gets nothing except good default contract terms.

And I'd build one gate for new ones: no payment and no connection without a named owner and the three answers.

### Q3. What is wrong with this process?

```text
1. The team picks a tool and signs the contract.
2. Security sends a questionnaire with 214 questions.
3. The supplier's sales team fills it in.
4. If more than 80% of the answers are "yes": approved.
5. The next check is in three years.
```

The order is wrong. After the signature we have little to negotiate with, and the team already depends on the tool. The check has to come before.

The questions go to someone whose job is to sell, and yes-or-no questions reward "yes". I'd ask ten questions that need a fact, and talk to an engineer.

The score is dangerous. 80% can mean that everything is fine except multi-factor login and deleting data. Some answers must stop the purchase alone.

All suppliers get the same form, whether they print cards or have admin access.

And in three years nobody notices that the tool got connected to the customer database after two months. The next check should come with a change in use.

I also miss our own side: which rights do we give, who owns the connection, how do we switch it off?

### Q4. A SaaS supplier tells you at 9 am that attackers may have stolen customer tokens. What do you do before noon?

I open an incident, note the time, and name one person who leads.

Then I find out what they have of ours: which data, which tokens, which logins. If there's a register, it takes minutes. If not, I look in our main systems for connected apps with their name.

I disable the tokens on our side at once. The business owner hears what will stop working. For most tools a day without a sync is bearable.

I save the logs of these accounts and search them: which addresses, which hours, how many records, since when. I go back further than the date in the notice.

If the data they could read contains keys or passwords, for example in support tickets, we rotate those.

In parallel, legal and data protection look at our duties, and I send the supplier a list of precise questions.

By noon I want to tell management three things: what they had, what we see in our logs, and what we don't know yet.

### Q5. How do you read a SOC 2 report in half an hour?

I start with the auditor's opinion. "Unqualified" is the good one. "Qualified" means that something important didn't hold.

Then four places. First the type and the period. Type 2 tests controls over some months, Type 1 only describes them on one day. If the period ended long ago, I ask for a letter that covers the gap, and I know that this letter is only a statement by the company itself.

Second the scope: does it cover the product and the region we use, and which of their own suppliers are left out?

Third the exceptions: controls that failed in some tests, for example 2 of 25 leavers removed too late. A report with a few honest exceptions and good answers doesn't scare me.

Fourth the controls that the customer must do. If the report says that customers manage their own user accounts and second factor, then that's a task for us.

Then I say what it can't tell me: whether there's a hole today, and whether the token we gave them has too many rights. It's a reason to trust their order, not a replacement for limiting their access.

### Q6. Which security points do you want in a contract with an important supplier?

Notice of an incident within a fixed time, such as 24 hours after they confirm it, even if the picture isn't complete, and to an address that somebody reads at night.

Help during the incident: the logs about our account, and a technical contact.

Clear words on our data: where it's stored, what it's used for, no training of AI models without our consent, and deletion at the end with a confirmation.

A list of their own suppliers who get our data, and a warning before that changes.

A current audit report each year, and the right to audit. If they process personal data for us, the GDPR demands that right, so I don't trade it away. In practice I accept the report for a normal year and use the right after an incident.

And the end: an export format we can use, and some months of continued service.

With a large cloud provider I won't get changes. There I read the standard terms, choose region and settings, and put my effort into what I give them and how I could leave.

### Q7. A supplier needs remote access to a machine in your factory. How do you set it up?

I'd avoid a permanent tunnel from their network into ours. If they're hacked, the attacker arrives with it.

The access goes through our own gateway. Each technician has a personal account with a second factor, not one shared login for the whole firm. The account can reach that one machine and its service port, and nothing next to it.

It's off by default. When they need it, somebody in the factory switches it on for two hours, and it closes by itself. For the visit we write down who, why and what was changed, and the session is recorded if the works council and the contract allow it.

The machine is in its own network segment, so even a full takeover stays small.

One night there'll be an emergency, so the shift leader can open the access without me, and I see it in the morning.

### Q8. The business wants a supplier that failed your check. What do you do?

I say precisely what failed and what could happen, in their words. "They can't show who reads our payroll data, and 300 salaries are in it" is clearer than "high risk".

Then I look for a way to use them with less harm. Can we give them fewer fields, or test data? Can we limit the rights, or run it for one department until March? Can they fix the point, with a date in the contract and money held back until then?

I also say what it costs not to use them, because the business has a real need, and the alternative may be a spreadsheet by mail.

If the gap stays, the decision goes to the person who carries the harm, in writing, with an end date. For personal data there's a limit: if the law demands protection, nobody can sign that away, and the data protection officer has a say.

If I say "no" each time, teams will stop asking me. So I keep it for the few cases where there's no safe form.

### Q9. How do you deal with the suppliers of your suppliers?

I accept that I'll never see the whole chain, and I concentrate on three things.

First, the contract. A supplier that processes personal data for us has to name its own processors and tell us before a new one is added. I read that list for the tier 1 suppliers. It often shows two or three large hosting companies, a mail service and a support tool.

Second, I look for concentration. If eight of our ten important suppliers run in the same cloud region, one bad day there stops eight things. I can't change that for them, but I can choose differently for the two functions that must go on.

Third, data that never leaves us can't be lost by anybody. The support tool of our supplier doesn't need the birth dates of our customers.

I don't send questionnaires to fourth parties. They don't have to answer me. My supplier is responsible to me for the chain behind it, and I say that in the contract.

### Q10. How do you know if your supplier programme works?

I test it. I pick a tier 1 supplier and say: "They were hacked last night." Then I measure how long it takes until we know which data and which tokens they have, who the owner is, and how to switch it off. Under 30 minutes is good. If it takes four hours, I know what to fix.

A few numbers help. How many connected apps have no owner? How many supplier accounts weren't used for 90 days? How many are active although the contract is over? All three should fall.

I also look at how suppliers get in. If finance pays for ten tools that we've never seen, our gate is in the wrong place or it's too slow. I'd rather make it quick, two days for a normal tool, than strict and ignored.

The number of completed questionnaires isn't on my list. It says nothing about the damage a stolen token could do.

### Q11. Your most important supplier has a long outage. What should have been prepared?

First the knowledge of what stops, and after how long it hurts. A shop can live without reviews for a week and without payments for perhaps an hour.

For the few critical ones there's a manual way or a second provider. A second payment provider that is connected and gets a few percent of the traffic every day works in an emergency. One that is only in a contract doesn't.

Then a copy of our own data outside the supplier, in a format that others can read, and a restore that somebody has tried.

A text for customers that is ready, and a status page that doesn't run at the same supplier. People forget that, and the login for the chat as well.

A second provider costs money and work each month, so I'd do it only where an hour of standstill costs more. For the rest I'd write down that we wait, and have the business agree to that beforehand.

## Problem solving

### Problem 1: Put them in order

A clinic with 60 employees has these suppliers. Which two do you look at this week, and what do you do about each?

- **A.** The scheduling service for appointments, with names, phone numbers and reasons for the visit.
- **B.** A cleaning firm with a key to all rooms, the server cupboard included.
- **C.** The newsletter tool, 900 addresses, connected since 2022 with an administrator's account.
- **D.** The maker of the X-ray machine, with a permanent remote connection.
- **E.** The company that delivers printer paper.

#### Solution

**D first.** A permanent connection into a clinic's network is the quickest way to a standstill. This week: who uses it, where does it lead, can it be switched on only when needed? Put the machine in its own segment.

**A second.** Reasons for a visit are health data. Look at who in the clinic and at the supplier can read them, whether staff log in with a second factor, how old entries are deleted, and what the contract says about breaches.

**C is ten minutes of work,** so do it in between: replace the administrator's account with one that may only send. The address list looks harmless, and "patient of this clinic" isn't.

**B** needs a lock on the server cupboard and not a questionnaire.

**E** needs nothing.

### Problem 2: The calm mail

The review company's mail says: an unauthorised party had access to part of their systems on 21 December, tokens of some customers may be affected, no evidence that your data was misused, security is taken very seriously. The managing director wants a summary this afternoon. What in the mail is a fact, what isn't, and what is missing?

#### Solution

There's one hard fact: somebody was in their systems on 21 December. "Part of our systems" and "some customers" are open, and "may be affected" means that they don't know or don't want to say it yet.

"No evidence that your data was misused" doesn't say how they looked. A company without logs won't find evidence. "Very seriously" is decoration.

Missing: since when the attacker was inside, whether the shop is among the "some", which data, whether the access is closed, what the shop should do, and when the next message comes.

For the managing director: "The review company was broken into. They could read our customers' names, addresses and orders. We cut the connection at 1:40 pm. Our log shows no access from unknown places since 1 November, and we're still checking the second token. Our lawyer is looking at whether we must tell the authority. Next report at five."

Everything after the first sentence is something the shop knows itself, without the supplier's mail.

## Recap

- A supplier can lose your data, let somebody in, or stop you. Ask about all three.
- Sort by possible damage, not by money. Spend your time on the top 10 to 20.
- The tier follows the use. A new connection is a reason for a new check.
- Ask for facts: "which systems open without a second factor?" beats "do you use MFA?".
- In a SOC 2 report, read the opinion, scope, period, exceptions and your own duties.
- Notice within a fixed time, help, deletion and an exit go into the contract before the signature.
- Give every supplier its own account, small rights, an owner and an end date.
- When one is hacked: find the token, switch it off on your side, save and search your own logs, rotate what they could read.
- Practise it: how long until you know what a given supplier has?
