---
title: Triaging an Alert
summary: "What to do in the first five minutes of an alert, which questions to ask in which order, how to decide and hand over, with one real case followed line by line."
level: core
tags: [triage, soc, investigation, escalation, incident-response]
checked: 2026-12-30
---

## Overview

An alert, and the comment that closed it:

```text
15:36:09  MEDIUM  One address fails on many SSH accounts
          host web-1   source 203.0.113.24
          accounts 8   failures 8   successes 0
15:41     closed: guessing from the internet, nothing got in
```

Each word on the card was true. The rule fired at the eighth failure, and up to that second nothing had got in. The guess that worked came **31 seconds later**. When the analyst opened the card, it was four minutes old, and it still said `successes 0`.

An alert is a photograph of the moment when the rule became true. Triage means looking at what happened before and after it.

**Triage** comes from medicine: sort quickly, so that the worst cases get help first. In a security team, it's the first look at an alert, by an **analyst** in the **SOC** (security operations centre, the people who watch and react). It takes 5 to 30 minutes and ends with a decision: close it, go deeper, or wake somebody.

For an analyst job this is often the whole interview: "here is an alert, talk me through it". The interviewer doesn't expect you to know the answer. They listen for an order in your questions, for "what would prove me wrong?", and for the moment when you stop looking and act.

## How it works under the hood

### Four possible answers

| Verdict | Means | Then |
| --- | --- | --- |
| True positive | The bad thing is happening | Contain, escalate |
| Benign positive | It happened as reported, but it was allowed | Close, maybe add a narrow exception |
| False positive | The rule or its data was wrong | Close, fix the rule |
| Undetermined | The data can't tell | Say so, name what is missing |

The second and third are often thrown together, and that hides work. A penetration test that you ordered is a **benign positive**: the rule did its job. A rule that reads the wrong field is a **false positive**: somebody must repair it. Microsoft Sentinel asks for this distinction when you close a case. The Defender portal, where Sentinel is moving, calls the second kind "informational, expected activity".

"Undetermined" is an honest answer. A guess that looks like a fact is worse, because the next person builds on it.

### Six questions, in this order

```mermaid
flowchart TD
  A["1 What exactly fired?"] --> B["2 Who and what is it about?"]
  B --> C["3 Did it work?"]
  C --> D["4 Is it normal here?"]
  D --> E["5 What came before and after?"]
  E --> F["6 Where else?"]
  F --> G{"Enough to decide?"}
  G -->|yes| H["Close or escalate, with notes"]
  G -->|no, time is up| I["Hand over what is known"]
```

1. **What exactly fired?** Open the raw event, not only the title. What does the rule check, and what doesn't it?
2. **Who and what?** An intern's laptop or the payroll server? An ordinary account or an administrator? This decides how fast you go.
3. **Did it work?** An attempt is weather. A success is an incident. This question comes before the interesting details.
4. **Is it normal here?** Has this person, machine or program done it before? Is there a change ticket?
5. **What came before and after?** Take at least an hour on both sides, up to **now**.
6. **Where else?** Search for the same address, account, file or message in the whole company.

The third question changes the speed. If something worked on an important system, don't finish the list alone. Call somebody, and continue together.

### Two kinds of searching

**Follow the thing in the alert**, here the address. That gives you the attacker's other targets.

**Follow the thing that was touched**, here the account or the machine. That gives you the consequences. Beginners stop after the first kind. But an attacker who has a password will use it from another address, and a search for the first address never shows it. This step from one value to the next is called a **pivot**.

And try to prove your theory wrong. If you think it's the backup job, ask what you'd see if it weren't, and look for that. "It's probably the backup job" has closed many real attacks.

### Which alert first?

The queue has 30 alerts. The severity in the rule is a start, but the rule doesn't know the target. Sort by three things:

- **How far has it got?** Something that ran or logged in comes before something that was blocked.
- **What can be reached from there?** Domain controllers, administrator accounts, backups, payment systems and customer data come first.
- **How fast does it get worse?** Encryption or a running export is a matter of minutes. A forbidden browser extension is not.

Small alerts deserve respect. In Mandiant's cases of 2025, where one group got in and passed the access to another, the median time to that hand-over was 22 seconds. So "just a small piece of malware, removed" can be the start of something large. Look at what it did before it was removed.

### Act now, or ask first?

**Containment** means stopping the damage from growing: cut a laptop from the network, end sessions, lock an account. It should be agreed **before** the night when you need it:

| Usually the analyst's own decision | Usually needs a call |
| --- | --- |
| Isolate one ordinary laptop | Isolate a production server |
| End one person's sessions | Lock a service account |
| Block one address | Cut a site or a partner |
| Remove a phishing mail from mailboxes | Shut down a business system |

If the right person doesn't answer, there must be a second name and a rule: after 15 minutes, you may do it. An analyst who isn't allowed to act at 3 am only watches.

Containing also has an order. Collect what disappears first, such as running processes and open connections, if it takes a minute or two. Don't switch the machine off, because memory is lost. The exception is running encryption on a machine that you can't cut from the network. And don't warn the attacker with a half measure: a blocked address with a working password tells them to hurry.

### Four sentences for the person you wake

They have slept until now. Say what happened, how you know, what you did, and what you need:

> "Somebody logged in to web-1 as lena with a guessed password at 15:36, and again from another address at 15:38. They added their own SSH key, I see it in the login log and in the file. I've cut web-1 from the network except for our access. I need your yes to lock her account everywhere, and the owner of web-1."

Facts first, then guesses marked as guesses. Not the story of how you found it.

## In practice

### The case, step 1: did it work?

The events are from a lab: an SSH server, two foreign addresses and three colleagues. The fields come from the raw log lines, as the Logs and SIEM topic shows. The first query is about the address in the alert:

```sql
SELECT outcome, count(*) AS n, count(DISTINCT "user") AS users,
       min(time)::time AS first, max(time)::time AS last
FROM ev
WHERE src_ip = '203.0.113.24' AND action = 'login'
GROUP BY outcome;
```

```text
outcome  n   users  first     last
failure  39  10     15:35:47  15:38:07
success  1   1      15:36:40  15:36:40
```

39 failures and one success. The card had shown 8 failures. Note the last column: the guessing went on for a minute and a half **after** the success, because a script simply works through its list. Anybody who looks at the end of the log sees only failures.

This single row changes the case. It's no longer noise from the internet.

### Step 2: follow the account

Which account was it, and where has it been used since?

```sql
SELECT time::time AS time, src_ip, method
FROM ev
WHERE "user" = 'lena' AND outcome = 'success' ORDER BY time;
```

```text
time      src_ip        method
15:36:40  203.0.113.24  password
15:38:35  192.0.2.61    password
15:39:16  192.0.2.61    publickey
```

A second address. A block on the first one wouldn't have changed anything. And the third line has another **method**: after two logins with a password, somebody comes with a key. Does Lena have a key on this server?

### Step 3: what changed on the machine?

The raw line shows the fingerprint of the key, a short name calculated from it:

```text
15:39:16 Accepted publickey for lena from 192.0.2.61 port 51489 ssh2:
  ED25519 SHA256:j1mDZH/FBNQQPbzDr9EfyHLPcyDUUYLhsWiO6EMt+Qs
```

On the server, two commands show which key may log in as `lena`, and since when:

```bash
stat -c '%y %U' /home/lena/.ssh/authorized_keys
ssh-keygen -lf /home/lena/.ssh/authorized_keys
```

```text
2026-12-30 15:38:35.967775211 +0000 lena
256 SHA256:j1mDZH/FBNQQPbzDr9EfyHLPcyDUUYLhsWiO6EMt+Qs backup@web (ED25519)
```

The file was written in the same second as the login from the second address, and the fingerprints match. The name `backup@web` means nothing: it's a comment, and whoever makes the key types it.

Now you know something that changes the plan. **A new password for Lena doesn't help**, because the key works without it.

File times can be changed by somebody with enough rights. Here, the login log confirms the time from a second source. That's why both are in the notes.

### Step 4: decide and contain

It's a true positive, with access to a server. So call the on-call person now, and in parallel, as far as you're allowed:

1. Record who is logged in, the processes and the connections, and copy the key file.
2. Cut the server from the network, except for the investigators. Here, web-1 is on the list of servers that the analyst may cut alone.
3. Lock the account and end its sessions. On most Linux systems `usermod -L -e 1 lena` does the first part. `-L` alone locks only the password, and `-e 1` makes the whole account expired. In a test with an expired account, the key was refused, but a session that was already open went on. So end that too.
4. Remove the foreign key, after it's recorded. Look for other ways back in: keys of other users, new accounts, scheduled jobs.
5. Search for the two addresses and the fingerprint on **all** servers, and for Lena's account in every other system. People reuse passwords.

Do steps 2 and 3 together. If you only lock the account, an open session goes on. If you only cut this server, the same password still works elsewhere.

What you still don't know: what was done during the two sessions. The SSH log says when somebody came and went, and not what they typed. For that you need process events or an audit log from the machine. Say it in the hand-over.

### Step 5: the note

```text
VERDICT   true positive, password guessed, access to web-1
KNOWN     15:35:47 to 15:38:07 UTC 203.0.113.24, 39 failures, 10 names
          15:36:40 success, user lena, password
          15:38:35 lena from 192.0.2.61, key added in the same second
          15:39:16 login with that key, disconnected 15:39:25
NOT KNOWN what ran in the sessions; whether lena is used elsewhere
DONE      15:49 web-1 isolated (Ana), 15:52 lena locked on web-1 (Ana)
NEXT      process events web-1; both addresses on all servers
HANDED TO Tom, on call, 15:55, phone
```

Someone who wasn't there can continue from this. Times are in UTC, each fact has a source, and guesses don't look like facts.

## Pitfalls and interview traps

> [!TRAP]
> **Reading only the alert card.** It shows the moment when the rule fired. Search again from an hour before until now, before you close anything.

> [!TRAP]
> **"Blocked the address, closed."** Addresses are cheap. If a password or a session was taken, the block costs the attacker a minute.

> [!TRAP]
> **An empty search is not an all-clear.** Perhaps the source is missing, the field has another name, or you searched in the wrong time zone. Check with something that you know must be there.

> [!TRAP]
> **Asking the user in the channel that may be taken over.** If the mailbox or the chat account is in question, use the phone, with a number from the company directory. And don't ask "was that you?" as your only check. People say yes to be polite.

> [!TRAP]
> **Closing because it was closed last time.** The same rule gave ten harmless alerts, so the eleventh gets the same comment. Check the one thing that made the others harmless.

> [!TRAP]
> **Being thorough while something is running.** If a success on an important system is confirmed, call first and complete the picture afterwards.

## Interview questions

### Q1. You get an alert. Walk me through the first five minutes.

First I read what really fired: the raw event and the rule's condition, not only the title. Then I look at who and what is affected, because an administrator or a payment server changes my speed.

The next question is whether it worked. A blocked attempt and a successful login need a completely different pace.

If it's not clearly harmless, I check whether it's normal: has this account or machine done it before, is there a change ticket? Then I widen the time, an hour before and everything until now, since the alert only shows the moment it fired. Last, I search for the same address, account or file elsewhere.

After five minutes I have a first opinion: close with a reason, continue, or call. If something succeeded on an important system, I call at once and go on in parallel.

I write notes from the first minute, with times. It takes seconds, and later nobody can reconstruct them.

### Q2. What is the difference between a false positive and a benign positive?

In a false positive the alert is wrong. The rule says "login from abroad", but the address database had an old entry, and the person sat in the office. The rule or its data must be repaired.

In a benign positive the alert is right, but the action was allowed. Somebody added a user to the administrators' group, and there's a ticket for it. The rule did what it should.

The difference matters for what happens next. If I treat a benign positive as a false one, somebody "fixes" a good rule and makes it blind. For benign cases I ask whether we can add a narrow exception, or whether we want to see each of them. For an admin group I want each one, even if 95% are fine.

And there's the false negative, the attack with no alert. It never appears in the queue, so I only learn about it from hunting, tests or an incident.

### Q3. An alert says there were 200 failed logins on one account. What do you do?

I ask first whether one succeeded, during the failures or after them. I search for the account from all addresses, not only for the source in the alert.

Then I look at the pattern. Failures every 30 seconds, day and night, from one of our own servers are usually a service with an old password. Failures from the internet with different client names are guessing. Failures on many accounts from one address are spraying, and then this alert is only a part of the picture.

If nothing worked, I check the protection: is there a second factor, is the account locked, does the service need to be reachable from the internet at all? Then I close it with that finding. If it's a service, its owner gets a ticket, because the noise hides real attacks.

If one worked from an address that doesn't fit the person, it's an incident. I block the account, end its sessions, and look at what was done after the success: new keys, new login methods, mail rules. I remove those first. Only then the person gets a new password.

### Q4. Severity says "medium". Do you believe it?

It's a start. The severity was set by the person who wrote the rule, for an average case. The rule doesn't know that this laptop belongs to the person who approves payments.

I change it with what I see. Up, if something succeeded, if an administrator, a backup system or customer data is involved, or if several alerts belong to the same machine. Down, if it was blocked, or if it's a test system without a way to the rest.

An example: "malware removed on a laptop" is often low. But if the file ran for ten minutes before it was removed, and the user is a system administrator, I treat it as high until I know what it did.

If I keep raising the severity for the same rule, the rule needs a change. It should look up the importance of the machine by itself. I'd bring that to the people who write the rules, and not correct it by hand each night.

### Q5. How do you decide when to escalate?

I escalate when one of three things is true. Something succeeded that shouldn't have, on a system or an account that matters. Or the next step needs rights or knowledge that I don't have. Or my time is up, for example 30 minutes, and I still can't say that it's harmless.

The third one is the most important to agree on. Without a limit, people keep digging for three hours, because calling feels like failing.

When I call, I give four things: what happened, how I know it, what I've already done, and what I need. I separate what I saw from what I assume.

If I'm wrong and it was harmless, that's fine. One unnecessary call a month costs less than one attack that waited until the morning. A good lead says this aloud, and thanks people for the wrong calls too.

### Q6. The search returns nothing. Can you close the alert?

Not yet. "No result" has several meanings: it didn't happen, we don't log it, the field has a different name, the data arrives late, or my time range is in the wrong zone.

So I check the search with something that must be there. If I look for logins of this user and find none today, I search for a login that I know, perhaps my own. If that's missing too, the search or the source is broken.

Then I ask which other source would have seen it. A machine without an agent still appears in the firewall and DNS logs.

If I still have nothing, I write "undetermined", with the missing source by name. That's better than "false positive", because it creates a task: connect that log.

An example is reads of files in cloud storage. By default they aren't in AWS CloudTrail. An empty result there says nothing about whether data was taken.

### Q7. What is wrong with this ticket?

```text
Alert: impossible travel, user omar, logins from Lisbon and Singapore
       within 20 minutes
Comment: asked omar in chat, he says he uses a VPN. Closed as
         false positive.
```

The check depends on the account that is in question. If somebody has Omar's session, they may be reading his chat and answering for him. I'd call him on a number from the directory.

The statement wasn't checked. If it was a VPN, I should see the address of a VPN provider, the same device as always, and earlier logins like this one. All of that is in the sign-in log.

Nothing is said about what happened after the login: new login methods, mail rules, downloads.

And the label is wrong. If it was really his VPN, the rule worked, so it's a benign positive. There's a follow-up too: is a private VPN allowed with company data?

I'd reopen it and look at the device and the login method first. Two different devices within 20 minutes would worry me much more than the distance.

### Q8. You find an active attacker on a production server. Do you isolate it immediately?

I'd rather lose the server for an hour than the company for a week. But I don't decide it alone, unless we've agreed that I may.

I think about three things. What is the attacker doing right now? If files are being encrypted or data is leaving, I isolate now and call at the same moment. What does the server do? If it's the order system, the owner must know what stops. And is it the only machine? If I cut one and they have five, they learn that they've been seen.

If there's no visible damage, I take a few minutes: record processes, connections and memory if we have the tool, search for the same signs on other machines, and then cut all known ones together.

Isolation is better than switching off, because the memory stays. With an EDR agent, the server loses the network but I can still examine it.

This should be decided before the night, in a table: which systems the analyst may cut alone, and whom to call for the others.

### Q9. How do you write notes, and for whom?

For someone who takes over at 6 am and has never seen the case, and for a lawyer in a year.

I write with times in UTC: what I saw, where I saw it, and what I did. I keep facts apart from ideas. "Login from 192.0.2.61 at 15:38:35, source: SSH log of web-1" is a fact. "Probably the same person as before" is an idea, and I mark it.

I include the query that I used, so that others can repeat it. I note what I looked for and didn't find, and what I couldn't check. And each action has a name and a time, because later we must tell apart what the attacker did and what we did.

I don't write opinions about people. "User was careless" helps nobody, and the text may be read out one day.

A short summary stands on top. The person on call reads five lines, not five pages.

### Q10. An AI assistant has closed the alert as harmless. Would you overrule it?

If its reason doesn't hold, yes. I read the evidence, not the verdict: which searches did it run, and what did it find?

I look at one weakness especially. When a search comes back empty, such tools tend to say "no sign of an attack". In a benchmark published in October 2026, five simple methods with language models dismissed between 40% and 70% of the real attacks, and empty results were a typical reason. It was lab data, but it matches how these mistakes look.

I'd let an assistant gather context, summarise and suggest. I'd let it close alone only where the cost of an error is small, such as reported mails that are clearly advertising, and I'd check a random part of what it closed every week.

Also, log lines contain text that strangers typed. A user name or a mail subject can hold an instruction for the model. So its access should be read-only.

### Q11. It's 03:10, you are alone, and three high alerts arrive within a minute. What do you do?

First I check whether they are one case. Three alerts in a minute often share a machine, an account or an address. Then it's one story, and a more serious one.

If they're separate, I give each one a minute and ask only two questions: did something succeed, and what can be reached from there? I start with the one that is getting worse right now.

At the same time I call for help. Three high alerts are more than one person can do well, and the on-call person would rather hear it at 03:12 than at 04:30. I say what I take and what is waiting.

I contain early where I'm allowed to and it's cheap: isolating one laptop buys time to look at the other alert.

What I avoid is jumping between all three with half a result each. I write down for each one where I stopped.

Next day I'd ask whether the night shift needs a second person or better joined alerts. Luck isn't a plan.

> [!SENIOR]
> Say what you'd accept being wrong about. "I'd isolate a laptop on 60% certainty, because it costs one person an hour. For the payment server I want more, or a second person." A threshold that depends on the cost of the error is what separates a lead from a checklist.

### Q12. As a lead, how do you find out whether your team triages well?

Not by the time to close. If I reward speed, alerts get closed fast, and nobody sees what was missed.

I take a random sample every week, about ten closed alerts, and a second person works on them without knowing the first result. Where they disagree, we talk about the case, not about the person. That gives me an honest error rate and usually shows missing data or an unclear rule.

I also test the chain. A harmless known action, such as a login with a decoy account, should be found, judged correctly and escalated. I tell the team that such tests happen, but not when.

Then I look at patterns: rules where 98% are closed with the same comment need work, and "undetermined" cases name the logs we need.

I listen as well. If people say that they no longer read a certain alert, it's bad news and very useful. They'll only say it if it was safe to say it last time.

## Problem solving

### Problem 1: Four alerts, one analyst

You start your shift with these four. In which order do you take them, and what is your first question for each?

```text
A  HIGH    vulnerability scan from the internet against the web shop
B  LOW     malware file removed, laptop of a system administrator
C  MEDIUM  backup job deleted, by account svc-backup, at 04:12
D  HIGH    login from a new country, sales person, second factor ok
```

#### Solution

**C first.** Deleting backups is a typical step shortly before encryption, and it already happened. First question: did a planned change do this, from the usual server? If not, call now, and check the remaining backups and what else this account did.

**B second**, although it's "low". The machine belongs to someone with many rights. First question: did the file run before it was removed, and for how long? If yes, what did it start, and was the administrator's account used elsewhere since? Isolating the laptop is cheap.

**D third.** A sales person travels. First question: is it the known device? A known, managed laptop in a hotel is probably fine. A new device with a correct second factor can mean that a session was stolen through a fake login page, so look at what happened right after.

**A last.** The internet scans every public address all day. First question: did any request get an unusual answer? Then lower the severity of this rule.

If B and C are close in time, treat them as one case. An administrator's laptop with malware and a deleted backup are the beginning and the end of the same story.

### Problem 2: Wrong password, then a code

The sign-in log of Microsoft Entra ID shows this for one account. The address is in a country where nobody works. The user says: "I didn't do anything, and I got no message." What happened, and what do you do?

```text
06:02:11  50126  wrong password
06:02:40  50126  wrong password
06:03:05  50076  second factor needed
```

#### Solution

The third line is the important one. The first two mean that the password was wrong. `50076` means that a second factor is needed, and that question comes only **after** the correct password. So the attacker knows the password, and only the second factor stopped them.

It isn't a break-in, and it isn't harmless. "No success, closed" would be the mistake.

- Reset the password now. Ask the person, by phone, where else they use it.
- Look for a success in the same period in **all** sign-in logs of this account, also the non-interactive ones and logins with older methods that don't ask for a second factor.
- Check that nobody has added a login method in the last days.
- Search for the address and for the pattern "50126, then 50076" on other accounts. A right answer at the third try suggests a list of old passwords, and then others are affected too.
- Tell the person what to expect: if a question for approval appears on the phone, refuse it and call.

Afterwards, propose the rule: a correct password with a missing second factor, from a new address. It's rare, and it comes before the damage.

## Recap

- An alert shows the moment when the rule fired. Search from an hour before until now.
- The order: what fired, who and what, did it work, is it normal, before and after, where else.
- Follow the address to find the targets, and the account to find the consequences.
- Benign positive: the rule was right, the action was allowed. False positive: the rule or the data was wrong.
- An empty search needs a check of its own before it means anything.
- A new password doesn't remove a key, a session or a mail rule that the attacker added.
- Agree in advance what an analyst may isolate alone, and after how many minutes to escalate.
- Escalate with four things: what, how you know, what you did, what you need.
- Notes are for someone who wasn't there: UTC, source of each fact, unknowns, actions with names.
