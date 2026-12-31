---
title: How Attacks Unfold
summary: "The phases between the first login and the damage, the kill chain and MITRE ATT&CK in plain words, what attackers want, and how to turn the map into a list of gaps you can close."
level: core
tags: [cyber-security, mitre-attack, kill-chain, dwell-time, detection]
checked: 2026-12-30
---

## Overview

A payroll bureau is proud of its detection rules: 214 of them. After an intrusion, somebody sorts them by the part of an attack that each one looks at.

```text
getting in             151
running a program       44
stealing logins          4
looking around           3
moving to a machine      0
taking data              0
doing damage            12
```

The intruder had come in through the VPN with a real password, bought from somebody else. No virus, no broken server. All 151 rules at the entrance had nothing to say. Further in, a single alert fired, at night, into a mailbox that nobody read. The company learned about it 13 days later from the intruder's own letter.

An attack on a company is rarely one event. It is a chain of small steps: get in, stay in, look around, get stronger rights, move to better machines, take something, break something. Most steps leave a trace, and each one is a chance to stop the rest. **MITRE ATT&CK** is the shared map of those steps, built from real cases.

Interviewers ask you to walk through an attack from start to end. Then they ask what you would see at each step, and what you would do with that map on Monday. They want a story with evidence, not fifteen names in order.

## The path from entry to damage

### Who attacks, and what they want

The motive decides how loud an attacker is and how long they stay.

| Attacker | Wants | How it feels to you |
| --- | --- | --- |
| Criminal groups | Money, fast | Data copied, systems encrypted, a letter |
| Access sellers | To sell a way in | A small alert, then silence |
| States | Secrets, a long stay | Quiet, patient, months |
| Insiders | Money, revenge, or no intent | Valid account, normal tools |
| Activists | Attention | Site down, documents published |

Criminal groups work like a trade. One person steals passwords, a second sells access to companies, a third runs the extortion. That matters to a defender: the "small" infection on Tuesday may be handed over to a much more dangerous group. In Mandiant's cases from 2025, the median time for such a hand-over was 22 seconds.

For most companies, the realistic opponent is a criminal who picks whoever is easy. So being harder to enter than average, and noticing early, really changes the result.

### The steps, in plain words

1. **Prepare.** Collect names, rent servers, buy passwords. Almost invisible to you.
2. **Get in.** Use a hole in a machine that faces the internet, a stolen login, a phone call to the help desk, a mail, or a supplier.
3. **Stay.** Add a second way back: a new account, a scheduled task, an extra key.
4. **Look around.** Who are the administrators? Where are the file servers and the backups?
5. **Get stronger.** Find a password or a session of somebody with more rights.
6. **Move.** Log in from that machine to the next one. This is **lateral movement**.
7. **Take.** Collect data, pack it, send it out. Sending it out is **exfiltration**.
8. **Harm.** Encrypt, delete, publish, demand money.

The order isn't fixed. Steps 4 to 6 repeat until the attacker has what they want. In a cloud or an office suite, one stolen session can jump from step 2 to step 7 in minutes.

```mermaid
flowchart TD
  A["Get in"] --> B["Stay"]
  B --> C["Look around"]
  C --> D["Get stronger rights"]
  D --> E["Move to next machine"]
  E -->|repeat| C
  E --> F["Take data"]
  F --> G["Harm, or demand money"]
```

The defender's advantage lives in the loop. An intruder doesn't know your network. They have to ask, list, try and log in, and each of these can be recorded. Your people know what normal looks like, if they have ever looked.

### The kill chain: a good story, an old shape

The **Cyber Kill Chain** from Lockheed Martin has seven steps: reconnaissance, weaponisation, delivery, exploitation, installation, command and control, actions on objectives. **Command and control**, often written C2, is the hidden channel through which the attacker steers a machine inside.

Its lasting idea is in the name: break one link and the attack stops. A blocked mail attachment ends it at delivery. A blocked outgoing connection ends it at command and control.

Its weakness: it was drawn around malware entering a network, and everything done inside is one last box. An attacker who logs in to a cloud service with a real password skips most of the chain. Use it to explain the idea to a manager. Use ATT&CK to work.

### ATT&CK: why, how, and exactly how

ATT&CK has three levels, and interviews ask for the difference.

- A **tactic** is the goal of a step, the *why*: "get other people's credentials".
- A **technique** is the *how*: "read passwords from the memory of the system". It has an id such as T1003, and often sub-techniques such as T1003.001.
- A **procedure** is what one group really did, with which tool, on which day.

Version 20 for companies (called Enterprise, October 2026) has 15 tactics:

| Part of the story | Tactics |
| --- | --- |
| Before | Reconnaissance, Resource Development |
| Way in | Initial Access, Execution |
| Settling | Persistence, Privilege Escalation, Stealth, Defense Impairment |
| Spreading | Credential Access, Discovery, Lateral Movement |
| Goal | Collection, Command and Control, Exfiltration, Impact |

Older material has 14. In April 2026 "Defense Evasion" was split. **Stealth** means looking normal, for example by using a valid account. **Defense Impairment** means breaking your eyes: stopping the endpoint agent, clearing a log. The second deserves a very loud alarm, because honest people rarely do it without a ticket.

One technique can serve several tactics. A scheduled task (T1053.005) is Execution, Persistence and Privilege Escalation at once. So don't ask "which box is it in?". Ask what the attacker gained from it in this case.

> [!NOTE]
> **Coming from mobile or backend:** tactic, technique and procedure are close to goal, design pattern and the actual commit. "Remember the user's choice" is a goal, "write-through cache" is a pattern, and the code of one release is the procedure.

### Dwell time: how long they were inside

**Dwell time** is the time between the first step of an intruder and the moment somebody notices. In Mandiant's cases of 2025, the median was 14 days, up from 11 the year before. About half of those companies, 52%, found it themselves.

Read such a number with its source. It counts the cases that one firm was called to. It is a median, so half were longer. For espionage and for North Korean workers hired under false names, the median was 122 days. And a shorter time isn't always better defence. A ransom note ends the dwell time too.

The same report shows how attackers got in: a hole in exposed software 32%, a voice call 11%, an earlier break-in by somebody else 10%, a mail 6%. Verizon's report of 2026, with other cases and another way of counting, also puts exploited holes first with 31%. "It nearly always starts with a phishing mail" is out of date.

Three times are worth measuring in your own company:

- **Time to see:** first step until the first useful alert.
- **Time to act:** alert until the account or machine is cut off.
- **Log age:** how far back you can look. A log kept 30 days can't tell the start of a story that began in spring.

### From the map to a gap you can close

A coloured ATT&CK matrix on the wall is a picture. The work starts with a smaller question: **which ten steps would an attacker need here, and what happens today when somebody takes each of them?**

There are four honest answers:

1. **Prevented:** it didn't work.
2. **Alerted:** it worked, and a person was told.
3. **Only logged:** it worked, and a record exists that nobody reads.
4. **Not seen:** no trace at all.

"Only logged" is the cheapest to improve: the data is there, and a rule is missing. "Not seen" needs a new log source first. You find the answers by testing on your own machines with permission.

Where do you start? Look for steps that many attack paths share, called **choke points**. Whatever the way in, most intruders need stronger rights, need to move, and need to send data out. A company with good walls and almost nothing in the middle has exactly the problem of the payroll bureau.

> [!SENIOR]
> Covering a technique isn't a yes or a no. A rule for remote desktop, T1021.001, may see logins from outside and miss those between two servers. Next to each "covered", write the date of the last test and the share of machines where the log source is really on.

## In practice

### Put a real timeline on the map

This is the payroll bureau after the investigation. The second line was rebuilt from traces on the server's disk. The others were found in logs. The last column says whether an alert fired on that day.

```text
time              host       what                                 technique  alert
2026-03-03 11:20  vpn-gw     login a.weber from hosting provider  T1078.002  no
2026-03-03 11:34  HR-APP-02  lists members of Domain Admins       T1069.002  no
2026-03-05 02:13  HR-APP-02  LSASS memory read, unknown program   T1003.001  yes
2026-03-05 02:58  PAY-DB-01  remote desktop login svc-report      T1021.001  no
2026-03-06 01:10  PAY-DB-01  new scheduled task runs every hour   T1053.005  no
2026-03-08 23:47  PAY-DB-01  payroll export packed into archives  T1560.001  no
2026-03-09 00:20  PAY-DB-01  rclone sends 61 GB to cloud storage  T1567.002  no
2026-03-16 09:05  mailbox    letter: pay or we publish            T1657      yes
```

A few words first. **Domain Admins** is the group whose members control every Windows machine of the company. **LSASS** is the Windows process that handles logins, so its memory can hold credentials of the people who logged in there. `rclone` is a normal copy tool that administrators use too.

Now read it as links in a chain:

- The VPN accepted a password without a second factor.
- a.weber was still a local administrator on an HR server because of an old project. That made the memory readable.
- The reporting account `svc-report` had logged in on that server, so its credentials were there to take.
- That account could open a desktop on the payroll database server, though it only ever needed to run a query.
- The database server could send 61 GB to any address on the internet.

Five decisions, each harmless on the day it was made. Changing any one would have ended or slowed this attack.

### Measure it

With the table saved as `events.csv` (columns `time,host,what,technique,alert`), a few lines give the numbers for the report:

```python
import csv
from datetime import datetime

with open("events.csv", newline="") as f:
    rows = list(csv.DictReader(f))
for r in rows:
    r["time"] = datetime.strptime(r["time"], "%Y-%m-%d %H:%M")
rows.sort(key=lambda r: r["time"])

def first(test):
    return next((r["time"] for r in rows if test(r)), None)

start = rows[0]["time"]
marks = {
    "first alert": first(lambda r: r["alert"] == "yes"),
    "data leaves": first(lambda r: r["technique"].startswith("T1567")),
    "we found out": first(lambda r: r["technique"] == "T1657"),
}
for name, when in marks.items():
    print(f"{name:13} {'never' if when is None else when - start}")
```

```text
first alert   1 day, 14:53:00
data leaves   5 days, 13:00:00
we found out  12 days, 21:45:00
```

The interesting line is the first. An alert existed almost four days before the data left. It fired at 02:13, went to a shared mailbox, and was read as "some tool on a server". So the finding isn't "we need more rules". It is "nobody is told at night, and nobody knows that LSASS is serious".

`start` is only the first step you have found so far. If you later find a login in February, every number moves.

### Turn it into a list of gaps

After the incident, the team repeats the steps on test machines and writes down what happened. Two small tables are enough: the techniques they care about, and the test results.

```sql
SELECT t.id, t.name,
       CASE WHEN x.technique IS NULL THEN '1 never tested'
            WHEN x.prevented = 1 THEN '5 prevented'
            WHEN x.alerted = 1   THEN '4 alerted'
            WHEN x.logged = 1    THEN '3 only logged'
            ELSE '2 not seen' END AS result
FROM technique t LEFT JOIN test x ON x.technique = t.id
ORDER BY result, t.id;
```

```text
T1486      Data Encrypted for Impact      1 never tested
T1069.002  Domain Groups                  2 not seen
T1021.001  Remote Desktop Protocol        3 only logged
T1078.002  Domain Accounts                3 only logged
T1567.002  Exfiltration to Cloud Storage  3 only logged
T1003.001  LSASS Memory                   4 alerted
T1053.005  Scheduled Task                 5 prevented
```

The `LEFT JOIN` matters. With a plain `JOIN`, the technique that nobody tested would disappear, and the report would look better than the truth.

The order of work follows: write three rules for data that already exists, switch on one missing log, plan one test.

MITRE also publishes ATT&CK as a data file. For each technique it lists **mitigations**, such as network segmentation and multi-factor login for remote desktop, and a **detection strategy**: what to record and which behaviour to look for.

## Pitfalls and interview traps

> [!TRAP]
> **Reciting the tactics as a fixed order.** ATT&CK is a set of goals and not a timeline. Real attackers skip some, repeat others, and use one technique for three goals. Tell the story of one attack and name the tactics as they appear.

> [!TRAP]
> **Saying "14 tactics, including Defense Evasion".** Since April 2026 there are 15: it was split into Stealth and Defense Impairment. Rules and dashboards tagged with the old name need a new mapping.

> [!TRAP]
> **Aiming for a full matrix.** Version 20 has more than 200 techniques, and many don't fit your systems or can't be told from normal work. A tested alert on ten steps that attackers need here beats a green wall that nobody has tried.

> [!TRAP]
> **Treating a blocked virus as the end.** "Removed automatically" says that one file is gone. It doesn't say how it came, what ran before it, or which passwords were in the browser. Ask those three questions before the ticket is closed.

## Interview questions

### Q1. Walk me through a typical attack on a company, from the first step to the damage.

I'll take a common one: extortion by a criminal group. Somebody gets in, for example with a stolen VPN password or through a hole in a machine that faces the internet. They make sure they can come back, perhaps with a new account or a scheduled task.

Then they look around: who are the administrators, where are the file servers and backups? They search the first machine for stronger credentials and use them to log in to the next. This repeats until they reach something valuable. They copy data out, often delete or lock the backups, and finally encrypt systems or simply threaten to publish.

At each step I'd say what a defender could see: a login from an odd place, a query for all administrators, a server that logs in to servers it never talked to, 60 GB going out at night. The middle is where a company still has time, so that's where I look for missing detection first.

### Q2. What is the difference between a tactic, a technique and a procedure?

They're three levels of detail in MITRE ATT&CK. A tactic is the goal of a step, the why. Credential Access is a tactic: the attacker wants other people's logins. A technique is the how, for example reading credentials from memory. Many have sub-techniques, such as reading the memory of the Windows login process, LSASS, which is T1003.001. A procedure is what one attacker really did, with a certain tool and certain settings.

The difference is practical. A rule written for a procedure, such as one file name, is easy to write and stops working when the attacker renames the file. A rule for a technique, such as "an unusual program opens the memory of LSASS", lives longer but needs tuning, because some security tools do it too. Tactics help me see whether a whole part of the attack is dark, like having nothing for data leaving the company.

### Q3. How do the Cyber Kill Chain and MITRE ATT&CK differ, and when would you use each?

The kill chain from Lockheed Martin is a line of seven steps, from reconnaissance to actions on objectives. Its message is that breaking one link stops the attack. It's short and easy to explain, so I'd use it with managers. Its weakness is that it was built around malware entering a network. Most of the steps describe the way in, and all the work inside is one last box. A stolen password at a cloud service hardly fits.

ATT&CK is a catalogue of real behaviour: 15 goals and more than 200 techniques, with what helps against each and how to detect it. It has no fixed order. I'd use it to compare our detection with what attackers do, to describe an incident in words that other teams understand, and to plan tests.

### Q4. What is dwell time, and is a low number always good?

Dwell time is how long an intruder was inside before somebody noticed. Mandiant's report for its cases of 2025 gives a median of 14 days. It matters because time inside is what the attacker uses to find administrators, backups and data.

A low number isn't always a success. If the attacker encrypts everything on day two, the dwell time is two days, because the ransom note told us. So I always look at who noticed: our own people, a partner, the police, or the attacker. I also look at the spread. One case of a year can hide behind a good median.

In our own company I'd split it: time until the first useful alert, and time from that alert until the account or machine was cut off. The first is about data and rules. The second is about people, rights and night duty. They need different money.

### Q5. An endpoint tool reports that it removed a password stealer from a receptionist's laptop. The ticket says "cleaned, no action". What do you do?

I reopen it, because the file is gone and the question is what happened before. A password stealer does its work in seconds: it reads saved browser passwords and session cookies and sends them away.

First I check when it started and when it was removed, and what else ran at that time. Then I treat the person's credentials as stolen: end all sessions, remove login methods they don't know, and change the passwords from a clean device. That includes every account saved in the browser, private ones too. I look at their logins since that moment for new places, new devices and new second factors. I also check how it arrived, because colleagues may have had the same mail or download.

The laptop gets isolated and usually reinstalled, since that's cheaper than proving it's clean. I'd do this the same day. Access of this kind is sold or passed on quickly, so "low severity" describes the file and not the situation.

### Q6. What is wrong with this statement in a security report?

```text
ATT&CK coverage: 82% (green)
Based on the vendor's mapping of enabled detections.
```

The number says what the product could detect in principle. It says nothing about our company. I'd ask four things.

On how many machines does the agent really run, and are the needed logs switched on? If a third of the servers have no agent, the percentage is wrong there. Was any of it tested? A rule can exist and stay silent because a field has another name in our logs. What happens after the alert: does a person see it at night? And which 18% is missing? If it's lateral movement and data leaving, that weighs more than the rest together.

I'd replace it with a short table of the steps that matter to us and four possible results: prevented, alerted, only logged, not seen. Each with the date of the last test. It looks less green, and it tells us what to do next week.

### Q7. You have no money for new tools. How do you use ATT&CK to improve detection this quarter?

I start from us and not from the matrix. With two or three people who know the systems, I pick our most valuable things and write down how an attacker would get there, in eight to ten steps. Reports about attacks on our industry help to keep it realistic.

Then I check each step: is it prevented, do we get an alert, do we only have a log, or nothing? I test on machines we own, with permission and with the admins informed. Usually several steps are only logged. That's the cheap work: write a rule, run it on last month's data, see how often normal work triggers it, tune it, and decide who gets the alert.

At the end of the quarter I'd repeat the same test. "Seven of ten steps now reach a person, before it was two" is a result that a manager understands, and it cost only our time.

### Q8. Which parts of an attack give a defender the best chance, and why?

The middle: looking around, getting stronger rights, and moving to other machines. Three reasons.

First, the way in has too many doors. A new hole, a phone call, a supplier, a stolen password: we'll never close them all. After the entry, the paths get narrower. Most attackers need better credentials and need to move, whatever door they used.

Second, the attacker doesn't know our network and has to try things. A receptionist's account that lists all administrators, or a print server that logs in to a database server, is strange. We can only see that if we know what's normal and record logins between machines, not only at the border.

Third, there's still time. Before data leaves or systems are encrypted, cutting off one account and one machine may be enough.

I wouldn't neglect the entrance. Patching exposed machines and strong login stop most attempts cheaply. I'd just not put all the money there.

### Q9. The board asks: "Could what happened to that other company happen to us?" How do you answer?

I'd ask for a few days and answer with evidence. I take the public report of that case and break it into steps: how they got in, how they got stronger rights, how they moved, what they took, how it was noticed.

For each step I check our own systems and write one line. For example: "They called the help desk and had a password reset. Ours would also reset it after two security questions." "They reached the backups with a normal admin account. Our backups need a separate login, tested in May."

Then I give the board one page: where we'd have stopped it, where we'd have seen it, and where we'd have been as blind as they were, with two or three actions, a cost and a date. I'd also say what I don't know, since public reports leave things out.

I wouldn't say "no, we have product X". That sentence gets quoted later.

### Q10. An incident timeline starts on 3 March. A colleague then finds a login from the same address on 11 February. What changes?

Almost everything that depends on the start. The time inside grows from about two weeks to more than a month. More important, we have to ask again what happened between the two dates: which machines were reached, which accounts were used, which data was opened.

It also affects the clean-up. If we planned to restore from a backup of 1 March, it may already contain the attacker's way back in. And the message to customers or authorities may need a correction, because we may have told them a shorter period.

Practically, I search all logs for that address, that account and that device from 11 February on, and check first which logs reach that far. Some will have expired, and I save the rest at once. I'd write in the report "earliest known activity" and not "start of the attack", because the next find may move it again. Nobody should be blamed for the update.

### Q11. Why can an attacker with a valid account be harder to stop than one with malware?

Because most of what they do is allowed. Malware brings something foreign: a file, a strange process, a known bad address. A valid account brings nothing. The login succeeds, the file opens, the remote desktop works, and each log line says "success".

What's left is context. Is this person normally active at 2 am? Has this device been seen before? Why does someone from reception ask for the list of domain administrators? A single line proves nothing, and only a comparison with that person's normal behaviour helps. That creates false alarms, for example when people travel.

So I'd shift part of the work to prevention. Login that can't be passed on, such as passkeys, and a check that the device is ours. Fewer rights per account, so that a valid login reaches less. Fast ways to end all sessions of one person. And a few alerts for actions that this account should never do, because those are clear even when the login was right.

## Problem solving

### Problem 1: Put the steps in order and find the cheapest cut

A chain of opticians finds these traces, unsorted. Order them, name the goal of each step, and say where one cheap change would have helped most.

```text
a  Endpoint agent stopped on 9 of 40 servers
b  New account "helpdesk2" added to the administrators group
c  Exploit against the file transfer server on the internet
d  Backup jobs deleted
e  One server logs in to 31 others within ten minutes
f  Files encrypted
```

#### Solution

A likely order is c, b, e, a, d, f. The goals: Initial Access (c), Persistence (b), Lateral Movement (e), Defense Impairment (a), then Impact twice (d and f). Say "likely": b and e could be swapped, and only the times in the logs can prove it.

To log in to 31 servers, the attacker needed an account that works on all of them. No trace shows how they got it. That missing step, probably Credential Access, is a task for the investigation.

Cheap cuts, in order of value:

1. **One admin password that works on 31 servers.** Give each machine its own local administrator password, or stop using it over the network. Then e fails.
2. **An alert for new members of the administrators group.** It is rare in normal work, and the first trace inside the network.
3. **Backups under a separate login.** d fails, and f becomes a bad week in place of a catastrophe.

Patching the file transfer server faster is right as well. It would have closed this door, and the next intruder uses another one. So change something at the door and something in the middle.

### Problem 2: Two weeks, three people, ten steps

You are asked for a plan to improve detection in two weeks. You have the test table from this page: one technique never tested, one not seen, three only logged. What do you do, and what do you leave?

#### Solution

**Week 1: use what is already there.** Three techniques are only logged.

- **Remote desktop between servers.** List the pairs of the last 30 days, remove what nobody needs, and alert on a new pair.
- **VPN login from a hosting provider.** Few employees work from a data centre. Alert, and ask the person by phone.
- **Large upload from a server.** Alert far above its largest normal day. Better, block outgoing traffic from database servers, except to named addresses.

**Week 2: close the blind spot and test the whole path.** Switch on the record of queries against administrator groups on the domain controllers, the servers that know all accounts, and check how much volume that adds. Then repeat all steps on test machines, at night, and see whether a person is really reached.

**Left out on purpose:** the encryption test. It needs a separate, isolated machine and more care, so it gets a date next month. By the time files are encrypted, an alert helps least.

## Recap

- An attack is a chain of steps. Most of them leave a trace, and stopping one early saves the rest.
- The middle, where intruders look around, gain rights and move, is where many companies see nothing.
- Tactic is why, technique is how, procedure is what one group really did.
- ATT&CK v20 has 15 tactics. Defense Evasion was split into Stealth and Defense Impairment.
- The kill chain tells a short story. ATT&CK is for daily work. Neither is a fixed timeline.
- Exploited holes in exposed systems lead the 2026 reports. Mail is one door among several.
- Dwell time needs a second question: who noticed, us or the attacker?
- For each step that matters here, know the answer: prevented, alerted, only logged, or not seen.
- "Only logged" is the cheapest gap to close.
- A removed virus is the start of three questions: how did it come, what ran before, which passwords were there?
