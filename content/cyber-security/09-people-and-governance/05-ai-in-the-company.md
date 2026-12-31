---
title: AI in the Company
summary: "Blocking the chat site moved the traffic to the guest Wi-Fi: where company data really goes, which AI tools nobody listed, agents that act with somebody's rights, attackers with the same tools, and a policy of one page."
level: advanced
tags: [shadow-ai, ai-governance, data-protection, agents, security-policy]
checked: 2026-12-30
---

## Overview

An insurance broker with 300 employees blocks a free AI chat on Monday morning. On Friday the numbers look like a success:

```text
requests to the chat site, per day   before     after
company proxy                         3,900         6
guest Wi-Fi (name lookups)               40     2,900
```

The second line was noticed by chance. People still have the same letters to write and the same tables to sort. They now photograph the screen with their own phone and paste the text into a private account. Before Monday, the company could at least see it.

Using AI tools that the company doesn't know about is called **shadow AI**. It's rarely bad will. In Verizon's breach report for 2026, the share of employees who regularly use AI on their work devices rose from 15% to 45% within a year. Security firms that summarised the report add that two thirds do it with accounts that don't belong to the company.

This page is about the company's side of AI: what leaves the company in a prompt, tools that got AI without asking you, agents with real rights, attackers who use the same models, and rules that fit on one page. How a text can take over a model, called prompt injection, is in the AI Engineering track, together with the technical protection of agents.

Interviewers ask "how would you handle ChatGPT in our company?". Neither "block it" nor "allow everything" gets you far.

## How it works under the hood

### Five different problems with one name

"AI risk" is too big to work on. Split it:

| Problem | Example | First step |
| --- | --- | --- |
| **Data goes out** | A contract pasted into a private account | Offer a good approved tool |
| **Tools you didn't list** | A meeting bot, a browser extension | Find them, name owners |
| **Software that acts** | An agent with mailbox and calendar | Own identity, small rights |
| **Wrong results** | An invented clause in an offer | A person answers for it |
| **Attackers with AI** | A perfect mail, a quick exploit | Faster patches, payment rules |

Each has another owner. Data protection cares about the first, the business about the fourth, your vulnerability team about the fifth.

### What happens to a prompt

A prompt is a file sent to another company. The question isn't "is the model safe?" but "which contract covers this account?":

| Account | Who has a contract | Typical state |
| --- | --- | --- |
| Private, free or paid | The employee | May be used for training unless switched off; history on private devices |
| Business plan | The company | Usually no training by default, admin controls, often single sign-on |
| API or cloud platform | The company | No training by default with the large providers, your own logs |

OpenAI, for example, says in December 2026 that it doesn't train on data from its business plans and its API unless the customer agrees, and that it does use data from its services for individuals. Read the terms of your provider and of your exact plan, because the same logo stands on all of them.

Training isn't even the most likely harm. These are:

- The history stays in a private account after the person leaves the company.
- A shared chat link can be opened by anybody who has it.
- The private account may have a weak password and no second factor, and it holds a year of company texts.
- Nobody can answer a customer who asks where their data went.

### Why a ban doesn't work alone

A ban removes the tool and leaves the need. You saw the result in the opening: the same use, now invisible.

What works better is three things in this order. **Give people something good:** an approved assistant with a company login, quick to get. **Say clearly what may go in,** with examples from their own work. **Then block** what is dangerous, and let the block page name the approved tool.

Some places need a real ban: a lab with export-controlled drawings, a network without internet. There a ban goes with the reason and a technical wall.

### The AI you already have

The chat site is the visible part. More arrives through other doors:

- **A tool you bought years ago** gets an AI button with an update. Does it send your tickets to a new sub-supplier?
- **Meeting bots.** One guest's assistant joins, records and mails the summary to all. In many countries people must agree to a recording.
- **Browser extensions** that "improve your writing" can read every page, including the customer system.
- **Connected apps.** An employee clicks "Allow", and an AI tool may read the mailbox or all files.

An AI tool was the start of a public case. In April 2026, Vercel, a hosting platform, reported a break-in. Attackers had compromised Context.ai, an AI tool from another company that one employee used. Through it they took over the employee's Google account, went on into internal systems, and read environment variables of customers that weren't marked as sensitive. The tool was a supplier with a key.

One strong control for this has nothing to do with AI: people can't connect new apps to mail and files by themselves, an admin approves them, and there's a quick way to ask. Entra and Google Workspace both have settings for it.

### Agents: whose hands are these?

An **agent** is software in which a model decides which action comes next: read this mail, open that ticket, send a refund. For security, one question matters more than the model: **with whose rights does it act?**

If it runs with an employee's login, it can do everything this person can, thousands of times faster, and the log says the person did it. So treat it like a new colleague from an agency:

- its own identity in the directory, not a borrowed one
- an owner with a name, who gets a mail when something goes wrong
- the few rights for its task, reading before writing
- a person's yes for anything that costs money, leaves the company or can't be undone
- a log, limits per hour, and a switch that somebody on duty can find

Directories have begun to support this. Microsoft's Entra, for example, now has separate identities for agents, with a named sponsor and a rule for the day when that person leaves.

And everything an agent reads may contain instructions from strangers. A mail with hidden text can try to give it orders. Assume that this will work one day, and limit what it could do then. The Securing Agents and Tools topic in the AI Engineering track shows how.

### Attackers have the same tools

What has changed by the end of 2026:

- **Language is no longer a sign.** Mails without mistakes, in every language, with details from the victim's website. Voices and faces can be copied. The defence is a process that doesn't trust a voice: call back on a known number, two people for a new bank account.
- **Speed.** In November 2026 Google described an attacker's system that compared the code before and after a patch, wrote an attack and ran it without a person in between. The time between "patch is out" and "somebody uses it" shrinks. That makes less surface and faster patching at the edge more valuable.
- **Your AI account is worth money.** Stolen keys for model services are resold. Google reports cases with charges above 100,000 dollars in one day. Set a spending limit, and treat these keys like the ones for your cloud.
- **Settings files of coding assistants** can start programs. An attacker changed such a file in repositories, so that the next start of the assistant loaded malware. Review these files like code.

What hasn't changed: stolen passwords, open holes and missing backups still do most of the damage.

> [!NOTE]
> **Coming from mobile or backend:** compare it with SDKs in an app. Each one has a purpose, a supplier, data it can see and a way to switch it off. An AI tool in the company needs the same four entries, and the same bad feeling when nobody can fill them in.

## In practice

### Look before you write rules

Start with a week of numbers. The proxy knows names of sites, not the texts, and that's enough. This query runs on invented data with a short list of AI sites:

```sql
SELECT a.tool, a.approved, p.department,
       count(DISTINCT p.person) AS people,
       round(sum(p.sent_bytes) / 1e6, 1) AS mb_sent
FROM proxy p JOIN ai_hosts a ON a.host = p.host
WHERE p.day BETWEEN '2026-12-14' AND '2026-12-20'
GROUP BY a.tool, a.approved, p.department
HAVING count(DISTINCT p.person) >= 5
ORDER BY a.approved, people DESC;
```

```text
Free Chat               | 0 | billing | 19 | 11.8
Notes Bot               | 0 | sales   |  9 | 252.0
Free Chat               | 0 | sales   |  6 | 0.7
Assistant, company plan | 1 | sales   | 22 | 1.8
Assistant, company plan | 1 | it      | 15 | 2.7
```

Read it as questions. Nineteen people in billing need something the approved tool doesn't give them, or they don't know that it exists. Go and ask. Nine people in sales sent 252 MB to a notes bot. That much is probably audio: customer calls, perhaps without the customers' knowledge. That's this week's work.

The line with `HAVING` is there on purpose. It shows groups of five or more, so the report is about needs and not about persons. Tell people and, where there is one, the works council before you count. And remember its limits: it sees neither private phones nor AI inside tools you already allow.

The second list comes from the login system: all connected apps with their permissions. The third comes from the expense reports.

### Say what may go in, with examples

Abstract classes such as "confidential" help nobody at 4 pm. Take real sentences from each department:

| Kind of text | Approved tool | Private account |
| --- | --- | --- |
| Public: our website, a product text | Yes | Yes |
| Internal: a meeting plan, a draft mail | Yes | No |
| Customer data: a claim letter, a list | Only in the tool named for it | Never |
| Secrets: passwords, keys, unannounced deals | Never | Never |

The third line is the one people ask about, because that's where the work is. Find a tool with the right contract for the most common case first.

### The policy on one page

```text
AI at work, valid from 1 February 2027

1. Use the company assistant. You get it by logging in, today.
2. Private accounts are fine for public text. For nothing else.
3. Customer data goes only into the tools listed on the AI page.
4. Never enter passwords, keys or unannounced deals.
5. You answer for what you send, sign or publish. Check facts,
   numbers and names.
6. Connect no AI tool to mail, files or calendar by yourself.
   Ask on the AI page. You get an answer in two working days.
7. No recording or meeting bot without asking everyone first.
8. No AI decision about people (hiring, pay, warnings) without
   Legal.
9. Pasted something by mistake? Tell us at once. No blame.
   We can often have it deleted.

Questions: ai-help@example.com. Owner: Head of IT.
Next review: 1 August 2027.
```

Rule 6 has a promise in it: if the answer takes six weeks, nobody will ask. Rule 8 is there because the EU's AI Act puts strict duties on systems that choose applicants or rate employees, from December 2027. The Responsible AI and Regulation topic of the AI Engineering track has the details.

### A form with six questions for a new tool

```mermaid
flowchart TD
  A["Request for an AI tool"] --> B{"Do we have one that does it?"}
  B -->|yes| C["Use that one"]
  B -->|no| D{"Customer data or mailbox?"}
  D -->|no| E["Approve in two days"]
  D -->|yes| F["Check contract, rights, exit"]
  F --> G["Trial with an end date"]
```

What is it for? Which data goes in? Which account and contract? May the provider train on it? What may it read or change by itself? How do we switch it off, and who owns it?

### A record for each agent

```yaml
agent: refund-helper
owner: Head of customer service
acts_as: agent-refund-helper        # own identity, no person's login
may_read: orders, tickets of the shop
may_do: suggest a refund, send it up to 30 euros
needs_a_person: above 30 euros, a new bank account, second refund
limits: 40 refunds and 600 euros an hour
reads_text_from_strangers: yes, customer mails
worst_day: 600 euros an hour until somebody stops it
stop: disable agent-refund-helper in the directory
last_stop_test: 2026-12-03
```

`worst_day` is the line to discuss with the owner. If they accept it, you have a decision with a name. If not, lower the limits. An agent for which nobody can fill in this line isn't ready.

## Pitfalls and interview traps

> [!TRAP]
> **"We blocked it, so it's solved."** You blocked what you could see. Check the guest network, private phones and AI inside approved tools, and offer something better before you block.

> [!TRAP]
> **"The provider doesn't train on our data, so we may enter everything."** Training is one question of many. Storage time, sub-suppliers, access by the provider's staff, the place of processing and your own contracts with customers remain.

> [!TRAP]
> **Letting an agent use an employee's account.** It works in the demo. Later nobody can tell who did what, and the agent keeps running with the rights of someone who has changed departments.

> [!TRAP]
> **Buying a tool that promises to spot all AI texts or deep fakes.** Such detectors make mistakes in both directions. A rule such as "new bank details are confirmed by a call to the known number" works even when the imitation is perfect.

> [!SENIOR]
> Offer the business a trade: quick approval in return for visibility. "Two days for a normal tool, and you name an owner and use the company login." The numbers to show management are the share of AI use that runs through company accounts, the number of connected apps without an owner, and the median time to approve. If the third is bad, the first two will be too.

## Interview questions

### Q1. What is shadow AI, and how would you deal with it?

It's the use of AI tools that the company doesn't know about or hasn't approved, usually with private accounts. The motive is normally good: people want to finish their work.

The risks are concrete. Customer data leaves under the employee's contract and not ours. The history stays with them when they go. And we can't answer a customer who asks where their data was processed.

I'd first look: a week of proxy data by department, the list of connected apps, the expense reports. Then I'd talk to the departments that use it most, because they know which work it helps with.

Next I'd give them an approved tool with a company login, and a page with simple examples of what may go in. Only after that would I block the risky sites, with a block page that points to the approved one.

I'd measure success by the share of use that goes through company accounts, not by the number of blocked requests.

### Q2. The managing director asks: "Should we ban ChatGPT?" What do you answer?

I'd say: ban private accounts for company data, and offer a company account in the same week.

A ban alone moves the use to private phones. We'd lose sight of it and keep the risk. It also costs us something, because competitors use these tools for real work.

With a business plan we get a contract, no training on our data by default, single sign-on, and an account that we can close when someone leaves. That covers most of what worries us.

Then I'd name what stays forbidden in any tool: passwords and keys, and customer data except in tools that we've checked for it.

I'd tell the director the cost too: licences, a few days for the setup, and one person who answers questions. And I'd ask for one decision that only management can take: who is responsible for the results? My proposal is that the person who sends or signs a text is responsible, no matter who or what wrote it.

### Q3. What is the difference between a private and a business account of the same AI service?

The model may be the same. The contract isn't.

With a private account, the employee is the customer. The provider may use the texts to improve its models, depending on the settings, and the company has no say. When the person leaves, the history leaves with them. We can't enforce a second factor or close the account.

With a business account, the company is the customer. The large providers don't train on this data by default. We have a data processing agreement, single sign-on, central settings for storage time and sharing, and we can see who has access.

What stays the same: the text goes to another company, and it's stored for some time. So a business account isn't a permit for everything. I'd still check the exact plan, where the data is processed, who else gets it, and whether our contracts with our own customers allow it.

### Q4. An employee pasted a customer list into a free AI chat and tells you about it. What do you do?

First I thank them, and I mean it. If the first person who reports a mistake gets into trouble, there won't be a second.

Then the facts: which data, how many people, which service, which account, was training switched on, was the chat shared by a link?

The employee deletes the chat and the shared link and switches off the training setting. We write to the provider if that's possible. I note what we did and when.

The data protection officer decides whether it's a breach that we must report, because the clock of 72 hours may be running. A list of names and phone numbers is different from diagnoses.

After that I look at the cause. Why did they need this tool? If sorting customer lists is part of their daily work, we have to give them a way to do it. And I'd use the case, without a name, in the next short training. It says more than a slide.

### Q5. What is wrong with this setup of an internal agent?

```yaml
agent: inbox-assistant
runs_as: maria.keller@example.com
permissions: [mail.read, mail.send, files.read_all, payments.create]
reads: all incoming mail
approval: none
log: none
```

It runs as Maria. The log of every system will say that Maria did it, and the agent has every right she has. If she leaves, it stops or, worse, somebody keeps her account alive for it. It needs its own identity and an owner.

It has far more rights than sorting mail needs. Reading all files and creating payments have to go.

The dangerous part is the combination. It reads mail from strangers, it can see private files, and it can send. One prepared mail could try to make it send files to the outside. I'd remove at least one of the three: no sending without a click, or no access to files.

Payments without approval are a loss waiting to happen. And without a log we'd never know what it did.

I'd start with "reads one mailbox, suggests a label and a draft", with a log and a stop switch, and add rights when somebody shows why.

### Q6. How has AI changed what attackers do, and what do you change in defence?

Three things have changed in practice. Mails and calls are better: no spelling mistakes, the right language, and a voice can be imitated. Attacks come sooner after a patch, because models help to compare versions and write code. And AI accounts are a target themselves, since stolen keys can be resold.

So I change three things. Training no longer says "look for mistakes in the text". It says "an unusual request gets a call back to a number you already know". For money there's a rule with two people that doesn't depend on anyone's ear.

For machines at the edge I want fewer of them and patches in days.

For model keys I set spending limits, short lifetimes and an alarm on sudden use.

I'd also say what hasn't changed: known holes, stolen logins and missing backups. I'd be careful with a budget that buys "AI defence" while the file server from 2016 is still running.

### Q7. How do you find out which AI tools are used in your company, without spying on people?

I decide first what I need to know: which tools, which departments, roughly how much. I don't need who asked what.

The sources are the proxy or DNS logs by department, the list of apps connected to our accounts, the inventory of browser extensions on managed devices, and expense reports. I count people per group, hide groups smaller than five, and don't look at contents.

Before I start, I tell the employees, and the works council if there is one, what is counted and why. That's a legal duty in some countries. It's also the reason why people talk to me afterwards.

Then I ask. A short, friendly survey with "what do you use and what for?" finds the things that no log shows, such as private phones.

The result is a list with three columns: approve, replace, stop. If everything ends up in "stop", nobody will answer the next survey honestly.

### Q8. A tool you've used for years gets an AI feature with the next update. What do you check?

I treat it as a new use of an existing supplier. The old approval doesn't cover it.

Is it on by default, and can an admin switch it off for all? Which data does it read: the open document, or everything the user can see? Where does it go: to the supplier's own servers or to a new company behind it? Is that company on the list of processors in our contract? May they train on it?

Then the rights. A search assistant that respects each user's access also makes old mistakes visible. The salary folder that everybody could open was hidden because nobody looked. Now one question finds it. So I check the permissions of sensitive folders before I switch it on.

I'd try it with one team for a month, with a date for the decision. If the supplier doesn't let us switch the feature off, that's a point for the next contract, and until then I limit what is stored there.

### Q9. How would you write an AI policy that people follow?

Short, with examples, and with a quick way to get a yes.

I'd sit with three departments and collect twenty real cases: a claim letter, a job advert, a table with customers, a piece of code. The policy must answer those. If it can't, it's too abstract.

It fits on one page. What you can use today. What may go into it. What never goes into anything. You're responsible for what you send. How to ask for a new tool, with a promised time. What to do after a mistake, without blame.

The technical controls support it: the approved tool opens with the company login, new app connections need an approval, and the block page explains.

Then I look every six months at what people asked and what they did anyway. A rule that good people break each day needs a change. If Legal needs a longer document behind it, that's fine.

### Q10. A department wants an AI system that ranks job applications. What do you say as the security lead?

I'd say early that this isn't a normal tool request, so that nobody signs a contract first.

It decides about people. In the EU, systems for choosing applicants belong to the high-risk class of the AI Act, with strict duties from December 2027, and data protection law already has rules for automated decisions today. So Legal, data protection and HR sit at the table, and the works council where it exists. That isn't my decision alone.

My own part is concrete. Where do the CVs go, how long are they stored, who can read them? CVs contain health information, photos and home addresses. Can an applicant write hidden text into a CV that influences the ranking? That's easy to try, so nobody should trust the score blindly.

I'd offer something smaller that helps too: a tool that checks whether an application is complete, or a draft for the reply, with a person reading each one.

If they go on, I want an owner, a test for unequal results between groups, and a record of each decision.

### Q11. Management gives you a budget for "AI security". How do you spend it?

I'd first ask which worry is behind it, because the term covers five different things: data in prompts, unknown tools, agents with rights, wrong results, and attackers with AI.

For most companies I'd spend it in this order. An approved assistant with company login, because that removes the largest leak in a month. Then control over connected apps: approval by an admin, and a clean-up of what's already connected. Then rules for agents: own identities, limits, logs, a stop switch.

Against attackers with AI, I'd put money into boring things: login that can't be phished, faster patches at the edge, payment rules with two people, tested backups. They work no matter who or what wrote the mail.

After six months I'd report the share of AI use through company accounts and the number of agents without an owner.

## Problem solving

### Problem 1: Monday's list

You're the only security person in a company of 250. This is what the first look found. What do you do this week, what this month, and what can stay?

1. 41 people use a free chat with private accounts, most of them in customer service.
2. A meeting bot has access to the calendars of six managers and joins each call.
3. A developer's model key is in a public repository since Friday.
4. Marketing pays for an image generator with a private credit card.
5. An "AI writing" extension runs in 70 browsers and may read all pages.

#### Solution

**Today: number 3.** Revoke the key, look at the use and the bill since Friday, create a new one with a spending limit, and keep it in the secret store. It's the only one that somebody may be using at this moment.

**This week: 5 and 2.** The extension reads the customer system of 70 people. Find out who makes it. If nobody can say, remove it through the browser's central settings, and tell the 70 why and what to use. For the bot: who connected it, where are the recordings, do the guests know? Remove its access until that's clear.

**This month: number 1.** Talk to customer service first and find out what they use it for. Then roll out the approved assistant for them as the first group, with examples for their letters. Block the free one afterwards.

**Number 4 can wait.** It needs a company account and a look at the terms for commercial use. No customer data goes in.

Then write the policy. Now you know which cases it has to answer.

### Problem 2: The voice of the managing director

Accounting gets a call. It's the managing director's voice, correct tone, with a detail from yesterday's meeting: "Please send 38,000 euros to a new supplier today, I'm just boarding." The clerk asks you afterwards how they could have recognised it. What do you tell them, and what do you change?

#### Solution

Tell them that they probably couldn't have, and that it isn't their job to detect a copied voice. The company should make the voice unimportant.

1. **New payee or new bank account:** always a call back to the number in the company directory, never to the number of the caller.
2. **Two people** for each payment above a set sum, without exceptions for managers. The managing director says this in front of everyone.
3. **A polite sentence** that everybody may use: "I'll call you right back, that's our rule."
4. **Time pressure is the sign.** "Today", "secret" and "only you" lead to the rule, not around it.

If the money is already gone, call the bank at once and ask for a recall, then the police. The first hours matter.

Then ask how the caller knew the detail from the meeting. Perhaps a notes bot, a forwarded calendar entry or a mailbox that somebody else reads. That part may be the larger incident.

## Recap

- Split "AI risk" into data going out, unknown tools, agents with rights, wrong results and attackers with AI.
- A ban without an alternative moves the use to private phones. Offer a good tool first.
- The contract behind the account decides what happens to a prompt. Private and business accounts of one service differ.
- AI also arrives through old tools, meeting bots, browser extensions and connected apps. Let an admin approve new connections.
- An agent gets its own identity, an owner, small rights, limits, a log and a stop switch.
- Better mails and copied voices are answered with processes: call back on a known number, two people for payments.
- Faster attacks make a small surface and quick patches at the edge more valuable. Model keys need spending limits.
- One page of rules with examples and a promise of a quick answer beats a long document.
- Measure the share of use through company accounts, not blocked requests.
