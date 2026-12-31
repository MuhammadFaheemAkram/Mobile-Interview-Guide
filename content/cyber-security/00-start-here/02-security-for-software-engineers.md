---
title: Security for Software Engineers
summary: "One attack on a company with 60 people, from the first mail to the ransom note, told by what the defenders could have seen, with the part of the track that owns each step and the first ten things any company should do."
level: core
tags: [cyber-security, ransomware, defence-in-depth, detection, concept-map]
checked: 2026-12-30
---

## Overview

A printing company, 60 people. These six lines come from six different places, and each of them is correct:

```text
Tue  3 Nov 09:26  antivirus console  1 file quarantined on FIN-07
Fri  6 Nov 22:51  VPN log            login ok, m.keller, new address
Fri  6 Nov 23:20  mail to it@        14 accounts locked
Thu 12 Nov 02:40  firewall graph     212 GB sent out by FILES-01
Fri 13 Nov 23:05  mail to backup@    job "all-servers" deleted
Sat 14 Nov 06:10  every screen       "Your files have been encrypted"
```

The company had bought protection. It had an antivirus product, a firewall and backups, and all three did their work. For eleven days they said that something was wrong. But the console was opened once a month, nobody looked at the graph, and the two mailboxes belonged to a colleague on holiday.

This page follows the attack from the first line to the last, from the side of the people who should have seen it. The company is invented. The steps are common ones. At each step you'll see what was visible, what would have stopped it, and which part of the track explains it.

**One line is noise. Three lines from different places, in the right order, are an attack.** Much of security work in a company is making sure that somebody sees the three together, and that the attacker needs many steps instead of one.

Interviewers like this story as a question: "Walk me through an attack on a small company. Where would you have stopped it?" They want to hear a chain, and several places where it breaks.

## Eleven days, step by step

```mermaid
flowchart TD
  A["Tuesday: a mail, a pasted command"] --> B["Friday: login by VPN"]
  B --> C["Friday night: look around, guess"]
  C --> D["Saturday: the domain is theirs"]
  D --> E["Thursday: the data leaves"]
  E --> F["Friday: the backups go"]
  F --> G["Saturday: everything is encrypted"]
```

### 1: A mail, and a page that asks for help

On Tuesday morning, somebody in accounting gets a mail about an unpaid invoice. The link opens a page that says "Prove that you're human" and explains how: press these keys, paste, press Enter. She has now started a command herself.

The command loads a small program that takes the passwords saved in the browser, and the session cookies. It needs about a minute. A second file arrives, and the antivirus product removes it. That's the line in the console. Everybody was right to be glad about it, and it came one file too late.

- **Visible:** a browser, then a command window, then a connection to an unknown address, on the laptop of an accountant.
- **What stops it:** normal users can't start such tools. Mail protection. A colleague who dares to call and say "I did something strange".
- **Read:** the topics on phishing, on malware and endpoint protection, and on email security.

> [!NOTE]
> A program that steals saved logins is called an **infostealer**. The stolen lists are sold. The person who comes back on Friday is often not the one who sent the mail.

### 2: The password finds a door

One of the saved passwords was for the VPN, the encrypted way into the company network from home. It asked for a name and a password, nothing else.

- **Visible:** a login at 22:51, from an address that this account had never used, fifteen hours after the usual login.
- **What stops it:** a second factor that can't be passed on, such as a passkey. A rule that lets only company devices in.
- **Read:** firewalls and remote access, company identity, attacks on identity.

### 3: Looking around

Inside, the network was flat: each laptop could reach each server. The stranger asked the central directory for a list of all users and machines. Any employee's account may do that, because that's what a directory is for.

Then came guesses: a few likely passwords for many accounts. This is called **password spraying**. Fourteen accounts were locked, and that sent a mail to `it@`. One guess worked: `helpdesk`, with the company name and the year.

- **Visible:** one machine that talks to forty others. Failed logins for many accounts from one source.
- **What stops it:** walls between groups of machines. Long, random passwords for accounts that belong to no person.
- **Read:** networks for defenders, Windows and Active Directory, writing detections.

### 4: One administrator is enough

The `helpdesk` account was local administrator on every machine, because that made repairs easy. On the file server, the IT manager had been logged in since Tuesday with an account that rules the whole Windows domain. Whoever is administrator on a machine can take over the logins of the people who are logged in there.

At 01:43 on Saturday, the account `svc-print` became a member of Domain Admins. It was made for a printer in 2017. Now it was a spare key.

- **Visible:** an entry in the domain controller's log, "a member was added to a global group". In a company of this size it happens a few times a year.
- **What stops it:** powerful accounts are used only on a few protected machines. Each machine has its own local administrator password.
- **Read:** Windows and Active Directory, privileged access.

### 5: Quiet days

Five days followed in which nothing seemed to happen. The strangers looked for contracts, bank papers and passport copies, collected them on the file server and sent them out in one night.

- **Visible:** 212 GB from a server that normally sends almost nothing to the internet.
- **What stops it:** servers may only reach the few outside addresses that they need. An alert on the amount.
- **Read:** firewalls and remote access, reading network traffic, privacy and data protection.

They copy before they encrypt because it gives them a second threat: "Pay, or we publish". A backup doesn't help against that one.

### 6: No way back

The backup system used the company login. `svc-print` was a domain administrator, so the backup system trusted it. The jobs and their copies were deleted on Friday evening, a time when nobody would ask before Monday.

- **Visible:** a mail that says so.
- **What stops it:** a copy that can't be deleted for some weeks, with a login of its own. Two people for a deletion.
- **Read:** devices, patching and backups; ransomware.

### 7: Saturday, 06:10

The encryption ran on the hosts of the virtual machines. That was faster than server by server, and no protection product was installed there.

What helped the company in the end was an accident. An old copy at a hosting provider, three weeks behind, had a login that nobody had connected to the domain.

- **What matters now:** cut the connections, leave the machines on, talk on a channel that the strangers can't read, call for help, decide with a clear head.
- **Read:** the incident response process, ransomware, law and communication.

### Which one step would have changed the most?

| If this had been there | The attack would have ended |
| --- | --- |
| A passkey for the VPN | At this door, on Friday |
| Somebody who reads alerts at night | In the first night: 14 locked accounts, one new admin |
| Walls inside the network | Later and louder, on a few machines |
| A backup with its own login | In the same place, with days instead of weeks of repair |

No row says "never". A stranger who finds one door closed tries the next. That's the reason for several layers, and it's also why a perfect first layer isn't the goal.

> [!NOTE]
> This attack begins with a mail because that shows the most steps. In two large reports of 2026, the most common start was a weakness in a system that wasn't repaired yet: 31% of the breaches in Verizon's data, 32% of Mandiant's cases. Often it's a device that the internet can reach. So updates of VPN and firewall devices belong near the top of the list below.

## In practice: put the lines together

The company kept all of this in four files. They had never been in one table. Here's one line from each of three:

```text
vpn.csv       time_utc,account,source_ip,result
              2026-11-06 21:51:12,m.keller,203.0.113.77,ok
domain.csv    time_utc,event_id,account,computer
              2026-11-07 00:43:31,4728,svc-print,DC-01
firewall.csv  time_local,source_host,destination,gigabytes
              2026-11-12 02:40:00,FILES-01,192.0.2.180,212
```

The fourth, from the backup system, looks like the firewall's. Check the first column: two systems write UTC, two write local time. If you sort without noticing it, the order is wrong by an hour, and in an investigation the order is the story. DuckDB reads CSV files directly:

```sql
CREATE MACRO utc(t) AS (t AT TIME ZONE 'Europe/Vienna') AT TIME ZONE 'UTC';

SELECT time_utc AS utc, 'vpn' AS source, account AS who,
       'login from ' || source_ip AS what FROM 'vpn.csv'
UNION ALL
SELECT time_utc, 'domain', account,
       CASE event_id WHEN 4740 THEN 'account locked'
                     WHEN 4728 THEN 'added to a global group' END
FROM 'domain.csv'
UNION ALL
SELECT utc(time_local), 'firewall', source_host,
       gigabytes || ' GB to ' || destination FROM 'firewall.csv'
UNION ALL
SELECT utc(time_local), 'backup', account, action || ' ' || job
FROM 'backup.csv'
ORDER BY utc;
```

The result, without DuckDB's frame:

```text
2026-11-06 06:58:40  vpn       m.keller   login from 198.51.100.31
2026-11-06 21:51:12  vpn       m.keller   login from 203.0.113.77
2026-11-06 22:20:05  domain    j.brandt   account locked
2026-11-06 22:20:09  domain    s.osei     account locked
2026-11-07 00:43:31  domain    svc-print  added to a global group
2026-11-12 01:40:00  firewall  FILES-01   212 GB to 192.0.2.180
2026-11-13 22:05:18  backup    svc-print  delete all-servers
```

Now it reads like a sentence. `svc-print` appears twice, almost seven days apart, in two systems. A company does this with a product that collects logs all the time, a **SIEM**. The idea is the one above: same clock, same names, one place, and somebody who looks.

## What you know already, and what's new

| You know | Here it's called |
| --- | --- |
| Logs, metrics, on-call | Detection and triage |
| A failing test before the fix | A detection rule with recorded events |
| Rollback and restore | Containment and recovery |
| Least privilege in the cloud | The same, for people and laptops |
| Postmortem without blame | Lessons after an incident |
| Dependency updates | Vulnerability management |

Four things are different, and they surprise most engineers:

- **The cause thinks.** An outage doesn't mind being repaired. An attacker who notices you changes the plan, or starts the encryption early.
- **Evidence matters.** "Restart it and see" destroys what you need later. Look and copy first, where time allows.
- **Much of it isn't code.** A machine from 2009 that cuts paper and can't be updated. A manager who shares a password. You can't refactor these. You put a wall around them, or you talk.
- **Silence proves nothing.** No errors can mean that all is well, or that the log was switched off.

> [!NOTE]
> **Coming from mobile or backend:** you're used to asking "does it work?". Here the question is "what else does it allow?". A help desk account that can repair every laptop works perfectly, for everybody who has its password.

## The first ten things in any company

This order suits a company with 20 to 500 people. It isn't a law. If you see an open door, close that one first.

1. **A list.** Devices, servers, cloud accounts, important services, each with an owner. What isn't on the list doesn't get updated.
2. **A strong second factor**, best a passkey, for mail, remote access and every administrator. Then for everybody.
3. **Updates**, beginning with what the internet can reach: VPN, firewall, mail, web servers. In days, and for a weakness that's already in use, faster.
4. **Nothing for administrators on the open internet.** No remote desktop, no admin page.
5. **Few administrators**, with separate accounts for that work, and a different local password on each machine.
6. **Backups with one copy that a stolen admin account can't delete**, and a restore that somebody has tried with a clock.
7. **Protection on every laptop and server that raises alerts**, and a person or a service that reads them at night too.
8. **Logs in one place**, away from the systems that write them: logins, administrator actions, mail rules, cloud.
9. **Rules for people under pressure.** New bank details are confirmed by a call to a known number. The help desk doesn't reset a login because somebody sounds stressed. Accounts end on the day when people leave.
10. **One page on paper:** whom we call, who decides, how we talk when mail is down.

Most of these need work and few need a large product. If you want a longer list with the same spirit, the first group of the CIS Controls has 56 measures for small companies. Frameworks and Standards explains it.

> [!SENIOR]
> When you present such a list, say what each point costs others and which one hurts. Points 2 and 5 change how people work every day. Do these two with patience and a named contact, and do the invisible ones, 4, 6 and 8, at once.

## Pitfalls and interview traps

> [!TRAP]
> **"We're too small to be a target."** Nobody chose the printing company. A list of stolen logins was for sale, and it was on it.

> [!TRAP]
> **"The antivirus removed it, case closed."** Something was there to be removed. How did it get in, and what came before it? A small alert is often the only early one.

> [!TRAP]
> **One big wall.** A strong border and a flat inside means that the first mistake is the last one.

> [!TRAP]
> **"We have backups."** Who can delete them, and when did you last restore the whole system? Without these two answers it's a hope.

> [!TRAP]
> **Blaming the click.** If one click by an accountant can stop the company, the fault is in the construction. And the next person won't tell you about theirs.

## Interview questions

### Q1. Walk me through a typical ransomware attack on a small company.

It's a chain. First a way in: a stolen login, a weakness in a device that the internet can reach, or a person who runs something. Then the attackers look around and collect accounts until they have an administrator's. That can take hours or weeks.

After that they copy data, so that they can threaten to publish it. They delete the backups. Encryption comes last, usually at night or before a weekend, because then nobody is there.

For the defence, the order is good news. The loud part is at the end, and before it there are several chances: an unusual login, a machine that talks to many others, a new administrator, a large transfer.

If I could place only two things, I'd take phishing-resistant login for everything that can be reached from outside, and a backup copy that no company account can delete. The first makes the attack rarer, the second makes it survivable.

### Q2. Why isn't an antivirus product enough to protect a company?

Because much of an attack contains no harmful file. A stolen password, a login by VPN, the normal remote tools of Windows: each of these is something that administrators do every day. A product that compares files with a list of bad ones sees nothing unusual.

Modern endpoint products look at behaviour too, for example a text program that starts a command window. That's a real step forward. Still, they see only the machines on which they run. A private laptop, a firewall, a printer or the cloud login isn't covered.

And a product raises alerts. If they're read on Monday, an attack that begins on Friday evening has the weekend.

So I'd keep it, on every machine, and add three things: strong login, walls inside the network, and somebody who reads.

### Q3. How can the stolen password of an ordinary employee end with the whole company in somebody else's hands?

In small steps, each of which looks harmless. The account of an ordinary employee can log in to the network and can usually read the company directory: who is there, which machines, which groups.

With that, the attacker looks for a weak place: an account with a guessable password, an old server without updates, a file share with a script that contains a login. One of these gives administrator rights on one machine.

If a more powerful person is logged in on that machine, the attacker can take over that login too. Two or three repetitions, and it's an administrator of the domain.

So I don't try to make each password unstealable. I make the steps expensive: administrators log in only on protected machines, each machine has its own local password, and laptops can't reach each other. Then one stolen password is a bad day for one person.

### Q4. The antivirus console reports a quarantined file on a laptop in accounting. The ticket was closed as "blocked". Do you agree?

Not yet. "Blocked" is true for this file. I want to know how it got there.

I'd look at the minutes before it. Did a browser start a script? Did something connect to an address that we don't know? Was there an earlier file that wasn't recognised? On a finance laptop I'd ask the person as well, in a friendly way: "Did you see anything strange at half past nine?"

If the file came as an attachment and was removed on arrival, the ticket can be closed with that sentence in it.

If something ran before, I treat the laptop as lost: disconnect it, end the person's sessions, change the passwords that were saved in the browser, and look for logins with this account in the following days.

It takes twenty minutes in the harmless case. In Mandiant's report for 2026, an earlier compromise was the most common way into ransomware cases, at 30%. So a small alert deserves twenty minutes.

### Q5. What is wrong with this handover note?

```text
Admin login for all servers:  same as on the laptops, see sticky note
VPN:       username and password, works from anywhere
Backup:    runs every night, server BACKUP-01 is in the domain
Printer:   service account is domain admin, otherwise scans fail
Alerts:    go to it@, please delete them from time to time
```

Each line removes one wall. The same administrator password on servers and laptops means that one lost laptop opens everything. The VPN has no second factor, so a stolen password is enough from any place.

The backup server is in the domain. Whoever controls the domain can delete the copies. A printer account with the highest rights in the company is a gift: it's old, its password is probably weak, and nobody notices when it's used. And alerts that are deleted unread are the same as no alerts.

My order: a second factor on the VPN today. The printer account loses its rights this week, and gets exactly the right to write into the scan folder. Then a backup copy outside the domain. Then separate local passwords. The alerts go to a person with a deputy, and we switch off those that never mean anything.

I'd also thank the author. It's an honest note, and that's rare.

### Q6. Attackers use a valid account and only the normal tools of the system. How could you notice them?

By what doesn't fit, not by what's forbidden. Each action alone is allowed. The combination is new.

I'd look for firsts: the first time that this account logs in from this network, the first time that this machine talks to forty others, the first time that an accountant's laptop opens an administrator tool. For that I need to know what's normal, so I need logs from the last weeks.

I'd also use fixed rules where the normal number is nearly zero: a new member in the group of domain administrators, a cleared log, a deleted backup job. In a company with 60 people, each of these is worth a call.

And I can put out bait: an account that nobody uses, with a tempting name. Whoever tries it has no good reason.

It costs work. People travel, and administrators do unusual things. So each rule needs a quick way to ask "was that you?".

### Q7. "The attacker has to be right once, the defender has to be right every time." Do you agree?

Only for the first step. For that one it's roughly true: there are many doors and one open one is enough.

After that it turns round. Somebody who is inside has to find their way, get more rights, move, copy and stay unseen. They're in a house that we know better than they do. Each step can leave a trace, and we need to notice only one of them.

But that works only if I've built for it. In a flat network without logs, the sentence is true to the end.

So it changes where I spend money. If I believe the sentence, I put all of it into the outer wall. If I don't, I keep a part for the inside: segments, few administrators, alerts on rare events, and practice in reacting.

I'd also say it to management in this form, because "we must never fail" is a promise that nobody can keep.

### Q8. How should a company with 60 people begin if one person has one day a week for security?

With things that keep working when that person isn't there.

The first two weeks: a list of what can be reached from the internet and who is an administrator. That's a day's work and usually brings two surprises. Then a second factor for mail, VPN and administrators, because stolen logins are cheap to use.

The next month: automatic updates for laptops, a backup copy with its own login, and one restore as a test. Then a monitoring service that reads the alerts of the endpoint protection at night. One day a week can't do that.

After that, once a month, something from the list: old accounts, local passwords, the rule for new bank details.

I'd leave out a policy of forty pages, a tool that needs a full-time person, and a certificate, unless a customer asks for one. And I'd write down what stays open, and have the managing director read it. That's one page, and it protects both of us.

### Q9. You're a software engineer. Which of your habits help in an incident, and which are dangerous?

Three help. I form a theory and look for the fact that would refute it. I write down what I do and when. And I know how systems talk to each other, so an odd connection stands out.

Three are dangerous. The first is to repair at once. If I delete the strange file and restart the server, the outage is over and the evidence is gone, and so is the chance to learn how they came in.

The second is to work in the open. I'd normally post each step in the team chat. If the attackers read our chat, they know what we know. So I move to another channel first.

The third is to think that the cause is a single one. I find the stolen password, change it, and feel finished. By then there may be a second account, a new rule in a mailbox and a forgotten login token. In an incident I ask "what else?" until several searches come back empty.

### Q10. Your company has nightly backups. Why can ransomware still stop it for weeks?

For three reasons. The backups may be gone, because they were reachable with the same administrator account. They may be infected or incomplete: the attackers were inside for two weeks, and the copy from last night contains their way back. And restoring everything is slow, because nobody has ever done it at once.

Copying 40 terabytes takes long even on a fast line: at a steady 1 gigabit per second it's nearly four days. Then come the questions about order. The login system comes before the applications, and the plan for that is often on the encrypted file server.

So I'd ask three things about any backup. Who can delete it? How long do we keep it? How long did the last full test take?

And there's a part that no backup solves: if data was copied, the threat to publish it remains, and we may have to inform people.

### Q11. After an incident, management wants to buy a large detection platform. You think the money is better spent elsewhere. How do you handle it?

I agree with the feeling first. They want never to be surprised again, and that's reasonable.

Then I put our own incident on one page: seven steps, and for each one what we'd have needed to stop or see it. In a case like a stolen VPN password, a flat network and backups in the domain, a platform would have helped at two steps, if somebody had read it at night. A second factor, separate administrator accounts and a protected copy would have helped at three, whether or not anybody was awake, and they cost less.

So I'd offer an order and not a no. This quarter these three. At the same time we send the logs that we have to a monitoring service. In six months we look at what it misses, and then we know which platform we need.

If they still want it now, I'd name the condition: a product needs people. One and a half positions, or it becomes another console that nobody opens. That sentence usually decides it, one way or the other.

## Problem solving

### Problem 1: Four measures and 15,000 euros

A wholesaler for garden furniture, 90 people, one IT person. You have 15,000 euros this year and about one day a week. You may choose **four**. Say why, and what the other four mean for the coming year.

1. Second factor for mail and VPN (licences exist), about 6 days of work, 2,000 for keys
2. Monitoring service for the endpoint alerts, day and night, 9,000 a year
3. New firewall with many functions, 14,000
4. Backup copy at a provider with its own login, 2,400 a year
5. Training day for everyone, 6,000
6. Separate administrator accounts and local passwords, about 5 days, no cost
7. Penetration test, 12,000
8. Certificate for the company, 25,000 over two years

#### Solution

**1, 2, 4 and 6.** Together that's 13,400 euros and eleven days of work, plus some care each month.

Why these: 1 closes the cheapest way in. 6 makes sure that one stolen laptop doesn't open the rest. 4 decides how long the worst day lasts. 2 is the only one that works on Saturday at two in the morning.

They cover different moments: before, during and after. Four measures against the same step would be weaker.

**What about the others?** The firewall: keep the old one if it still gets updates, and spend an afternoon on its rules. If it no longer gets updates, it moves into the first group, and I'd ask for more money. Training: replace the day with 15 minutes for each department about two situations, new bank details and "I clicked on something". That's free. The test is worth its price when the four are done. Today it would find the things on this list. The certificate only if a customer demands it.

**What to tell the director:** "With this, a stolen password no longer opens our network by itself. If somebody still gets in, we're called at night. If the worst happens, we have a copy. What stays open: old machines in the warehouse and suppliers with access. I'll bring a proposal for both in autumn."

**The sum has 1,600 left.** Keep it for the thing that you find in the first week.

## Recap

- An attack on a company is a chain. It needs many steps, and each one leaves a trace or meets a wall.
- Single alerts look harmless. Put them on one clock, with the same names, in one place.
- Encryption is the last step. The chances are in the days before.
- A quarantined file is a question: what came before it?
- Ordinary accounts become administrators where passwords are shared and powerful people log in everywhere.
- A backup counts if a stolen admin account can't delete it and somebody has restored it.
- Your engineering helps. Unlearn three things: instant repair, open chat, one single cause.
- The first ten: list, second factor, updates, no open admin pages, few admins, protected backup, watched endpoints, central logs, rules for people, one page on paper.
