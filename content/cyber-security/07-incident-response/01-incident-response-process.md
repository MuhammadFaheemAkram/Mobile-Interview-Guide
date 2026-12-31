---
title: The Incident Response Process
summary: "What changes when the outage has an opponent: who decides, how far to look before you cut anything off, how to remove an attacker in one move, and how to prove that they're gone."
level: senior
tags: [incident-response, containment, nist, roles, decision-log]
checked: 2026-12-30
---

## Overview

A hotel group sees a strange login on Tuesday morning. The on-call engineer reacts within three minutes:

```text
10:12  firewall: block 203.0.113.61
10:15  deploy-bot: password changed, ticket closed
10:31  login ok   jon.p     203.0.113.118
10:33  new user   svc-monitor2, group admins
10:34  audit log export on server fs-02 stopped
```

Every step was correct, and together they were a mistake. The attacker had three doors. The team closed one of them, loudly. So the attacker knew that somebody had noticed, came back through the second door, built a fourth and switched off a log.

**Incident response** is the way a company goes from "something is wrong" to "they're out, we work again, and we know what they took". It uses the same calm teamwork as an outage: one leader, fixed levels, a timeline, regular updates. The Incidents and Postmortems topic in the DevOps track teaches those basics, so this page builds on them.

A security incident adds three things. The other side **reacts** to what you do. You need **evidence**, so the quick restart can cost you the answer. And **lawyers, insurers and authorities** have a say, some of them with a clock.

Interviewers rarely want the names of the phases. They give you a situation, "an admin account logged in from another country, go", and listen to when you cut things off, whom you call, and how you'd know that it's over.

## How it works under the hood

### Event, alert, incident

Three words that sound alike and cost different amounts of sleep:

| Word | Means | Example |
| --- | --- | --- |
| Event | Something happened and was written down | A login |
| Alert | A rule thinks somebody should look | A login from a new country |
| Incident | Someone does harm, or is about to | It wasn't the employee |

The step from the second to the third is a decision, and one named person makes it. In a company with a security team, an **analyst** in the **SOC** (security operations centre, the people who watch the alerts) checks the alert. If it's real, they hand it to an **incident lead**. In a company of forty, both are the same tired engineer.

Declare early, as in an outage. In a security incident, declaring also starts the notes and brings in the lawyer. Some legal clocks begin when the company becomes aware. When exactly that is, is a legal question.

### What an opponent changes

| | Outage | Attack |
| --- | --- | --- |
| Cause | Usually a change | A person with a goal |
| First reflex | Undo, restart | Look, save, then cut |
| Where you talk | Open channel | Small group, separate tool |
| After your step | The system behaves | They try something else |
| End | The graph is green | You have proof that they're out |

The third line surprises engineers. Whoever has a mailbox or a chat account can read along. In July 2025, the FBI, CISA and partner agencies warned about one group whose members joined the victims' own incident calls to hear what was planned.

So the response team needs a place to talk that doesn't depend on the attacked company: phones, and a chat with separate accounts. Set it up on a quiet day, and check who is in the call.

### The process, old words and new words

Most people learned four phases from the American standards institute NIST: preparation; detection and analysis; containment, eradication and recovery; post-incident activity. That was revision 2 of the guide SP 800-61. It was replaced in April 2025.

**Revision 3** follows the six functions of the NIST Cybersecurity Framework 2.0. Govern, Identify and Protect are the preparation. **Detect, Respond and Recover** are the response. Lessons flow back all the time, not only at the end, because a company with an incident every week can't wait for "the end".

```mermaid
flowchart TD
  P["Prepare: Govern, Identify, Protect"] --> D["Detect: is it real?"]
  D --> S["Scope: how far?"]
  S --> C["Contain: stop the harm"]
  C --> S
  C --> E["Evict: close every door"]
  E --> R["Recover, watch closely"]
  R --> P
```

Use the old words if you like, since everybody knows them. Then add one sentence about the new model. What matters more is the loop between **scope** and **contain**: each thing you find can show you another machine or account.

### Prepare: what must exist before the call

In the first hour you use what's there. This is the short list:

- **People:** who leads, who replaces them, who may stop the shop at night. Phone numbers on paper.
- **Outside help:** an incident response firm under contract (a **retainer**), a lawyer, the insurer's emergency number. Finding a firm on Saturday night takes hours.
- **Rights:** responders can lock an account, isolate a laptop and read logs without asking for access first.
- **Logs:** kept long enough, in a place that an administrator of the attacked system can't empty.
- **Short playbooks:** one page each for a stolen account, ransomware, a leaked key, a lost laptop.
- **A second way in:** emergency accounts that don't depend on the normal login.

A **playbook** is a list of steps for one kind of incident, with names and decisions in it. Test it by playing: one person tells the story, the others say what they'd do. After an hour you know which number is wrong and which access is missing.

### Roles and levels

The commander, operations and communication roles from an outage stay. A security incident adds or changes these:

| Role | Does |
| --- | --- |
| Incident lead | Decides, keeps the picture, doesn't type |
| Investigator | Answers "what did they do, and since when?" |
| Operations | Locks, isolates, rebuilds |
| Scribe | Times, decisions, evidence list |
| Legal | Duties to report, wording, evidence |
| Business owner | Says what a stop costs, and accepts it |

Six roles don't need six people. The scribe is the one most often missing and most missed later.

For the level, "how many users notice it" isn't enough, because a data theft hurts nobody visibly. Ask three questions: Is somebody active **right now**? How powerful is what they have, a mailbox or the directory of all accounts? Could personal data or money be gone? One clear yes to the first with a powerful account is the highest level, also when every graph is green.

### Contain now, or look first?

This is the decision that the opening got wrong, and the heart of a senior answer. Cutting off early limits the damage. Cutting off one piece of a larger intrusion tells the attacker to hurry. And once they know that you've seen them, waiting gains you almost nothing.

| What you see | What to do |
| --- | --- |
| Files are being encrypted, data is leaving | Cut now, ask later |
| One account, one machine, just happened | Cut now, then look around |
| Signs of weeks, several accounts, admin rights | Save, scope for hours, cut all at once |
| You can't tell | Limit quietly, look fast, decide at a fixed time |

"Look first" is a loan with a high interest rate. NIST warns that delay is dangerous, because the attacker may gain more rights meanwhile. So it needs a named person who accepts the risk, a time limit in hours, and a line that triggers the cut at once: "if anything leaves the finance server, we pull it."

In between, there are quiet steps that protect without shouting: disconnect the backups, copy the logs away, take snapshots, watch the known accounts more closely.

### Evict in one move, then watch

**Eviction** means removing every way in during one short, planned window. All stolen accounts, sessions, keys, added users, scheduled jobs, remote tools, and the hole they first came through. Everything on the list, in the same hour. Then the infected machines are built new, not cleaned.

**Recovery** starts in the order the business needs, with an agreed sign for each system: who tested it, which logs were clean.

For the following weeks, watch harder than normal. Attackers who lost access often try again, with the same tools and what they learned. Put alerts on the old accounts, addresses and file names, and treat a hit as an incident from the first minute.

## In practice

### How far does it go? Follow the thread

You know one bad address. Which accounts did it use? Which other addresses used those accounts? And who else came from there? People do this by hand and stop too early. A database can repeat the step until nothing new appears. This runs in SQLite on a table of logins:

```sql
WITH RECURSIVE bad(kind, value) AS (
  VALUES ('address', '203.0.113.61')
  UNION
  SELECT CASE bad.kind WHEN 'address' THEN 'account' ELSE 'address' END,
         CASE bad.kind WHEN 'address' THEN l.account ELSE l.address END
  FROM bad
  JOIN logins l ON l.ok = 1
    AND l.address NOT IN ('198.51.100.10', '10.20.0.8')
    AND bad.value = CASE bad.kind WHEN 'address' THEN l.address
                                  ELSE l.account END
)
SELECT kind, value FROM bad ORDER BY kind, value;
```

The first part puts one address into the list. The second part turns each address into the accounts that logged in from it, and each account into its addresses. `UNION` drops what's already there, so it ends.

```text
kind    | value
account | amira.s
account | deploy-bot
account | jon.p
address | 192.0.2.200
address | 203.0.113.118
address | 203.0.113.61
```

One address became three accounts and three addresses. In the opening, the team stopped after the first.

The two excluded addresses are the office and the build server. Without that line, the same query returns all seven accounts of the company, because everybody shares the office address. So treat the result as a list of questions, not of guilty accounts. A mobile network or a VPN provider can connect innocent people in the same way.

It sees only successful logins, from the time the logs cover. A failed login from a bad address is worth a look too: it shows whom they wanted next.

### A decision log that helps later

The same morning, if the team hadn't touched the firewall and the attacker still felt safe:

```text
Tue 29 Dec, times in UTC
11:05  Declared, level 1. Lead: R. Osei. Scribe: M. Lind.
11:10  FACT      deploy-bot used from 203.0.113.61 since 26 Dec 03:40
                 (login log, export 01, hash noted)
11:20  GUESS     entry by jon.p's password. Not proven.
11:25  DECISION  don't lock anything before 13:00. Backups go offline
                 now. If data leaves fs-02, we cut at once.
                 By: R. Osei with S. Brandt (operations director)
                 Why: 3 accounts known, admin rights, more likely
12:50  DECISION  eviction at 13:00, list v3, 14 items, 4 people
13:22  DONE      14 of 14. Check: no login from the list since 13:09
```

Facts, guesses and decisions are marked. Each fact has a source. Each decision has a name and a reason, because in four months somebody will ask why you waited two hours, and "it seemed right" won't be enough.

Write nothing in it that you wouldn't want read aloud in a court: no jokes, no blame. In some countries the lawyer wants to lead this document. Ask before you need it.

### The eviction list

```text
Close together, 13:00 to 13:20
 [ ] block sign-in: jon.p, amira.s, deploy-bot
 [ ] end sessions and tokens of all three
 [ ] new keys for everything deploy-bot could read
 [ ] remove: scheduled job "sync" on fs-02
 [ ] isolate fs-02 and jon.p's laptop, leave them running
 [ ] block the three addresses
 [ ] VPN: second factor for all, no exceptions
Before an account opens again: unknown login methods, rules, apps
and devices removed, new password and method set
Check at 13:20, 14:00, 18:00: old accounts, addresses, new admins
```

Look at the address block. It's near the end, because it's the weakest item: a new address costs an attacker nothing. A block of one address as the only answer is what the opening showed.

> [!NOTE]
> **Coming from mobile or backend:** it's a bit like removing a bad actor from your own API. Banning one token helps for a minute. You need all sessions, the API keys they created, the second account they registered, and the bug that let them in, in one release.

## Pitfalls and interview traps

> [!TRAP]
> **"First I'd block the IP address."** It's fast and feels good. The attacker changes the address and knows that you're awake. Say what you'd check first, and what you'd block together with it.

> [!TRAP]
> **Reciting four phases as "the NIST process".** That model comes from revision 2, withdrawn in April 2025. The words still help. Add that revision 3 follows the framework functions and puts learning everywhere.

> [!TRAP]
> **Planning the response in the attacked chat.** If they hold a mailbox or an admin account, they read your plan. Move to phones and separate accounts first, and say why in one sentence.

> [!TRAP]
> **"Malware removed, case closed."** The program was one of their ways in. Accounts, tokens and jobs stay. Close a case with a list of doors and a check for each one.

> [!SENIOR]
> Say who decides. Stopping production, waiting with containment, calling the police, telling customers: none of these is an engineer's private decision. A strong candidate brings two options with their costs, a recommendation and a deadline, and then writes down who said yes.

## Interview questions

### Q1. What are the steps of incident response?

First you find out if it's real, then how far it goes. Then you stop the harm, remove every way in, bring the systems back, and learn from it. Before all of this comes preparation: people, contracts, logs and access.

In NIST's words, revision 2 had four phases: preparation, detection and analysis, containment with eradication and recovery, and post-incident activity. Revision 3, from April 2025, uses the framework functions. Govern, Identify and Protect prepare, and Detect, Respond and Recover are the response. Improvement runs all the time.

In reality it isn't a straight line. While I contain one laptop, I find a second account, so I go back to the question of how far it goes. I'd rather explain that loop than the names.

### Q2. How is a security incident different from an outage?

There's a person on the other side who reacts. If I restart a broken service, it doesn't try to hide. An attacker who sees one account locked uses another, or starts to destroy things.

Second, I need evidence. A rebuild is a fine repair for an outage, but here it can delete the only proof of what was taken. So I copy first, if the damage allows it.

Third, it isn't only a technical matter. Personal data may be involved, so legal must know, and some reporting deadlines are counted in hours.

Fourth, the end looks different. An outage is over when users are fine. An attack can be active while every graph is green, so I need checks for every way back in.

What stays the same: one leader, clear roles, notes with times and calm updates.

### Q3. An admin account logged in from a country where you have nobody. Walk me through the first thirty minutes.

I check if it's real. What did the account do, from which device, with which login method? I call the person on a known number and don't write to them, since the mailbox may be in the wrong hands.

If they say "not me", I declare. An active stranger with admin rights is the highest level. I get a second person, open a separate channel, and somebody writes down times.

Then I decide about cutting. With one account that has just begun, I lock it at once, end its sessions, and look at what it created: users, keys, rules, remote tools. If I already see weeks of activity and several accounts, I secure backups and logs quietly and prepare to close everything together, within hours.

In parallel, I search for the same address and device in all other logins. Before the thirty minutes are over, the manager and legal have a short message: what we know, what we don't, the next update.

### Q4. When would you not contain immediately?

When cutting one piece would warn an attacker who still has others, and when the next few hours aren't likely to bring big damage. The typical signs are weeks of activity, several accounts and admin rights. Then I want the full list of doors first and close them in one window.

I'd limit that in three ways. It's a matter of hours, not days. A person with authority accepts the risk, in writing. And there's a line that ends the waiting: if data starts to leave or files get encrypted, we cut what we have.

I don't sit still meanwhile. Backups go offline, logs are copied, snapshots taken.

If it's one laptop, one fresh stolen password or active encryption, I contain at once. Waiting is the exception that needs a reason, and "we want to learn more about them" isn't one.

### Q5. What is wrong with this response?

```text
09:40  alert: mail account of a buyer sends 300 mails
09:44  password reset
09:46  affected laptop wiped and reinstalled
09:50  posted in #all-company: "Lena was hacked, all fixed"
09:51  closed
```

The password reset alone doesn't end open sessions everywhere, and it doesn't touch mailbox rules, connected apps or a second login method that the attacker added. So the account may still be in their hands.

Wiping the laptop after six minutes removed the evidence. Now nobody can say if the password came from malware on it or from a phishing page, and the answer decides who else is affected.

Nobody asked what was read or sent. Three hundred recipients may have a dangerous mail right now, and someone has to warn them.

The message names a colleague in front of everybody, which teaches people not to report. And "all fixed" has no basis.

I'd reopen it: block the account, end sessions, remove unknown methods, rules, apps and devices, then set a new password and open it again. I'd also read the sign-in log and tell the recipients and legal.

### Q6. Who should be in the incident team, and what does each one do?

A lead who decides and doesn't type. An investigator who finds out what happened. Somebody from operations who can lock accounts, isolate machines and rebuild. A scribe for times, decisions and evidence. Someone for communication. And from the first hour, a contact in legal and the business owner of what's affected.

In a small company two or three people carry this. Then I'd name the lead and the scribe first, and bring in an outside response firm early, because good investigators are rare and we don't need one full-time.

Human resources joins if an employee may be involved. In that case the group gets smaller, and we don't investigate a colleague on our own authority. The rules for that are legal ones.

A big case takes days, so somebody also plans food, sleep and shifts. Tired people delete the wrong thing.

### Q7. How do you know that the attacker is really gone?

I can't know it with certainty, but I can get strong evidence.

I start from a list of every way in that we found: accounts, sessions, keys, added users, jobs, remote tools, app permissions, the original hole. Each one has a check, not only a tick for "done". For a key, that's a log without a successful call since the change. For the hole, a test from outside.

Then I look for what we may have missed. Which admin rights, keys, forwarding rules and scheduled jobs were created since the first known day? Somebody has to recognise each one.

I rebuild what was infected, because cleaning leaves doubts.

And for some weeks I watch the old signs closely: their addresses, file names, the locked accounts. A login attempt with a locked account is good news, since it shows that they're outside and trying. If the first entry stays unknown, I say so and keep the case open.

### Q8. Why should an incident team use a separate communication channel?

Because the normal one may be part of the incident. Whoever controls a mailbox, a chat account or the login system can read our plan, see which accounts we know about, and answer in the name of a colleague. It has happened that attackers listened in on incident calls.

The second reason is simpler: in ransomware, mail and chat may just be gone.

So before anything happens, I want a chat group with accounts outside of the company's login, phone numbers on paper and a conference number. Whoever joins is called back on a known number, because a name, a voice and even a face can be copied.

It has a price: records spread over private phones. So the scribe copies decisions into the log, and we agree with legal which tool is acceptable. Everyday work stays in the normal tools, since sudden silence would tell the attacker something too.

### Q9. What does a good playbook look like?

One or two pages for one kind of incident, readable by somebody who was asleep five minutes ago.

It starts with signs and with the level. Then the first steps with the exact place to click or command to run, what to save before each destructive step, and what may be done without asking. The decisions are in there with a name: who may lock a director's account, who may take the shop offline. Then whom to call and by when, and what has to be true before we close.

It doesn't explain theory, and it doesn't try to cover every case.

I test it twice a year with a person who didn't write it. The usual findings are a missing access right, a link to a system that wouldn't work during the incident, and a phone number of someone who has left. I'd rather have five tested pages than fifty nice ones.

### Q10. You're the only engineer with security knowledge in a company of sixty people. What do you prepare this quarter?

I'd start with what can't be bought during an incident. A lawyer and a response firm that will answer, the insurer's emergency contact and what the policy asks of us. One page with phone numbers, printed.

Then the ability to see and to act. Sign-in, admin and cloud logs go to a separate account, and we keep them for some months. I check that I can lock an account, end its sessions and isolate a laptop, and that a colleague can do it when I'm on holiday.

Then backups that an administrator of the normal environment can't delete, with one real restore.

Three playbooks: stolen account, ransomware, leaked key.

At the end of the quarter, we play one incident for ninety minutes with the managing director in the room. That shows the gaps better than my list, and it settles in advance who may stop the business at two in the morning.

### Q11. The head of sales refuses to have a customer system taken offline. You think an attacker is in it. What do you do?

I don't win this by raising my voice, and I don't pull the plug secretly. I give the person who can decide a short comparison.

What we know: an unknown login with admin rights, active twenty minutes ago. What can happen if we wait: export of all customer data, and possibly encryption. What the stop costs: no orders for about two hours. What lies in between: read-only mode, access only from the office, or blocking the export function now.

Often one of the middle ways is enough and can be done in minutes.

If my rules already give me the right to stop in this case, I use it and inform them at the same time. That's why I want this right in writing before an incident. If not, I escalate to the agreed person with a deadline: "we need a decision by 14:10, and my recommendation is to cut."

The decision, the name and the reason go into the log, whatever it is.

### Q12. An outside firm wants 40 hours to find the root cause. Management wants to reopen today. How do you handle it?

I split the question. For reopening, we don't need the full story. We need enough confidence that the same attacker can't return the same way.

So I ask the firm for the facts that decide this: the first entry, or the two or three likely ones, the list of accounts and machines, and whether there are signs of activity since the eviction. That's often a day, not a week.

Then I reopen in steps. Clean, newly built systems with the likely entries all closed go first, with the most important function, under closer watch. What's still unclear stays off.

I tell management what we accept: "we close all three possible entries, and we don't yet know which it was." They decide with that sentence in front of them.

The deeper investigation continues on copies. The authority, the insurer and customers will probably ask for it.

## Problem solving

### Problem 1: Write the first ten entries of the log

At 08:05 a warehouse worker calls: "My screen moves by itself." At 08:10 you see an unknown remote support program on that computer, installed yesterday at 17:32. The worker's account may read the stock system and shared drives. A colleague says "I'll uninstall it". What do you do, and what do you write down?

#### Solution

Stop the colleague kindly: uninstalling can remove the settings and the log of the remote tool, and those may say who connected.

```text
08:05  REPORT    worker (name) sees mouse move. Thanked. Told:
                 don't touch, don't switch off
08:10  FACT      remote tool installed 28 Dec 17:32 (program list)
08:11  DECISION  isolate the computer: cable out, Wi-Fi off, stays on
08:13  DONE      isolated. Photo of the screen taken
08:14  DECLARED  level 2, lead: me, scribe: (name)
08:17  DECISION  block the worker's account, end sessions
08:20  QUESTION  who asked for the tool? Worker: "IT called me"
08:22  FACT      no such call from our IT (asked by phone)
08:25  TASK      which other computers have this program?
08:30  UPDATE    manager and legal: possible access to shared
                 drives since 17:32. Next update 09:15
```

Here, cutting at once is right. It's one machine, somebody is active, and it's recent. The question at 08:25 is what turns a small case into a properly scoped one. If the answer is "eleven computers", the level changes and so does the plan.

The call "from IT" is the entry. So the last action of the day is a message to all staff, without the worker's name: what the caller says, and the number to report it to.

### Problem 2: Cut now or wait until evening?

It's 11:00. You know: a service account with rights on 40 servers has been used by an outsider for 16 days, mostly between 22:00 and 02:00. You've found two of their tools. No sign of large data transfers. The backups are reachable with the same service account. The team can prepare a full eviction by 17:00. What do you recommend?

#### Solution

Protect first what would hurt the most: take the backups out of reach **now**. Change the login of the backup system or disconnect it. Do it in a way that looks like normal maintenance, if you can.

Then use the hours until 17:00. The attacker has worked at night for 16 days, so there's a fair chance that nothing happens before evening. It's a chance, not a promise. So:

1. Management accepts the wait in writing, until 17:00 at the latest.
2. Someone watches the account live. The trigger: a login outside the known pattern, a large transfer, any contact with the backups. Then we cut at once with the list as it is.
3. The others scope: where was the account used, what was created in 16 days, where do the tools report to?
4. Prepare the replacement for the service account, because 40 servers will stop working without it. This is the usual reason why an eviction fails halfway.
5. Evict at 17:00, before their usual working time, and staff the night.

"Wait for more nights to learn about them" would be a wrong answer. So would "lock the account at 11:01", with no replacement ready and two known tools still running.

## Recap

- An attack is an incident with an opponent: they react, you need evidence, and the law has clocks.
- Declare early. One named person decides that an alert is an incident.
- Revision 3 of NIST SP 800-61 follows Detect, Respond and Recover. Preparation is Govern, Identify and Protect.
- Find out how far it goes. Follow account, address and machine until nothing new appears.
- Active harm or one fresh account: cut now. Long and wide intrusion: protect backups, scope for hours, close all doors together.
- Waiting needs a name, a time limit and a trigger that ends it.
- Talk outside the attacked systems and check who listens.
- Log facts, guesses and decisions separately, with source, name and reason.
- It's over when each door has a check, the machines are rebuilt, and the old signs are watched for weeks.
