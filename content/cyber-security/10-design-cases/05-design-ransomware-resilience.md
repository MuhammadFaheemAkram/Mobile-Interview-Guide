---
title: Design Ransomware Resilience
summary: "A hospital whose backups survived and still needs 24 days: how to divide terabytes by bandwidth, choose a restore order, keep copies that no admin can delete, and let the wards work for three days without computers."
level: senior
tags: [security, architecture, ransomware, backup, resilience]
checked: 2026-12-30
---

## Overview

Sunday, 11:00, a hospital with 400 beds. Since four in the morning, 180 of 220 servers show the same text file. The backup system in the cellar is gone too. Then the first good news of the day comes from the second site: the copies there are intact, all of them.

People clap in the meeting room. The medical director asks when the wards will have the patient records back. Somebody takes a pen:

```text
180 TB x 8 bits / (1 Gbit/s x 70%)  =  2,057,143 seconds  =  23.8 days
```

The backup did everything that its contract promised. Each night a green mail said "142 of 142 jobs successful". Nobody had ever asked the other question: **how long until the first ward can work?**

> "Design a hospital's protection against ransomware."

**Ransomware** is an attack that encrypts a company's systems and demands money for the key. Most groups also copy data before that and threaten to publish it. **Resilience** means that the attack costs you days of trouble and not months, even if it succeeds.

Many candidates use the whole round for keeping the attacker out. That's half of the task. This case assumes that some day it fails, and asks what the hospital does in hour 1, on day 3 and in week 2.

Interviewers push on five points: who can delete the backups, how long a restore really takes, what comes first, how doctors work meanwhile, and whether you'd pay.

The six steps come from the topic The Security Architecture Framework. The hours of the incident itself are in the ransomware topic of the Incident Response section.

## Step 1: Ask first

The interviewer's hospital has the same size and hasn't been attacked yet. Its second copy is weaker than the one above, as you'll hear.

| You ask | They answer | What it changes |
| --- | --- | --- |
| What must work in the next hour? | Emergency, intensive care, operating rooms, laboratory | These four before any office |
| How long can they work on paper? | "A day. After that it gets dangerous" | The most important number of the case |
| How much data, and of what kind? | 180 TB, and 149 of these are X-ray images | One small part is urgent, one large part isn't |
| Where are the copies, who can delete them? | Cellar and second site, "the server admins" | One stolen account deletes both |
| Who's there on a weekend? | One person on call. 14 in the IT team | The first hour belongs to one person |
| What can't be patched? | 600 medical devices, some with old Windows | They get their own network |

Ask doctors and nurses, not only the IT head. An IT head says that the patient record comes first. A nurse says: "The label printer in the laboratory. Without labels, no blood sample is safe."

**Law, in one line:** a hospital of this size in the EU normally falls under NIS2, through its own country's law, so an early warning goes out within 24 hours a fuller report within 72, and a final one a month later. Personal data brings the GDPR's 72 hours as well. Both clocks run while you restore, so somebody other than the restore team does this.

**Out of scope:** building new hospital software, and the medical decision about where ambulances go.

## Step 2: What matters, and who attacks

In order: patients are treated safely tonight, the record with allergies and medicines comes back, the time until normal work is short, and patients' data stays inside.

### How such an attack usually runs, from the defender's side

| Stage | What you could see | What makes it worse |
| --- | --- | --- |
| Entry through an unpatched VPN box or a call to the help desk | A new device, a password reset, a new second factor | A box that nobody owns |
| Looking around, days or weeks | One account asks many servers | One flat network |
| Administrator rights | A new member in a powerful group | Admins use one account for mail and servers |
| Copying data out | Large traffic to a new address, at night | No limit for servers towards the internet |
| Deleting copies, then encrypting | Backup jobs deleted, all disks busy | Backup login is the normal admin login |

The last stage often comes at night or on a weekend. It attacks the few machines that hold all others: the **hypervisor hosts**, on which the 220 servers run as virtual machines, and the backup server. Mandiant's report of 2026 therefore advises treating both like the login system itself, and keeping backups outside the Windows domain.

### The sums

```python
def hours(tb, gbit, share=0.7):
    """Copy time. share: what is left of the line after overhead and other use."""
    return tb * 8e12 / (gbit * 1e9 * share) / 3600

for where, gbit in (("second site, 1 Gbit/s", 1), ("same house, 10 Gbit/s", 10)):
    print(f"180 TB, {where:24}{hours(180, gbit) / 24:5.1f} days")

waves = [  # name, TB, hours of checking and starting after the copy
    ("logins, DNS, network",      0.4, 16),
    ("patient record",            4.0, 8),
    ("laboratory, pharmacy",      2.0, 6),
    ("X-ray: last 90 days",       9.0, 4),
    ("mail, files, staff plan",  25.0, 6),
    ("X-ray: archive",          139.6, 4),
]
clock = 48                       # two days: stop it, look, build clean hosts
print(f"\n{'wave':26}{'TB':>6}{'copy h':>8}{'ready':>8}")
for name, tb, work in waves:
    copy = hours(tb, 10)
    clock += copy + work
    print(f"{name:26}{tb:>6}{copy:>8.1f}{'h ' + format(clock, '.0f'):>8}")
```

```text
180 TB, second site, 1 Gbit/s    23.8 days
180 TB, same house, 10 Gbit/s     2.4 days

wave                          TB  copy h   ready
logins, DNS, network         0.4     0.1    h 64
patient record               4.0     1.3    h 73
laboratory, pharmacy         2.0     0.6    h 80
X-ray: last 90 days          9.0     2.9    h 87
mail, files, staff plan     25.0     7.9   h 101
X-ray: archive             139.6    44.3   h 149
```

Four things follow from the table:

- **The order beats the bandwidth.** Everything that a patient needs is in the first four waves: 15.4 TB, less than a tenth.
- **A copy in the house decides between days and weeks.** So we need a copy that survives, close by.
- **The copy is short, the work is long.** For the patient record it's 1.3 hours of copying and eight hours of checking and starting. A faster line doesn't help there.
- **Hour 73 is optimistic, and it's three days.** They told us that paper is safe for one. *This gap of two days is the real design task.*

Say aloud that this is a plan on a good day. When Ireland's health service was hit in May 2021, about 80% of its IT was encrypted, and the recovery took four months, although a key had become available.

One more sum. 2,000 computers must be set up again. Six technicians who manage 40 a day each need **more than eight working days**. The first 150, for emergency, intensive care, operating rooms and laboratory, are done in about five hours. *So we make the list of these 150 today.*

## Step 3: The drawing

```mermaid
flowchart TD
  A["Admins, separate computers"] -->|2| M["Logins, hypervisors"]
  M --> S["Servers for the wards"]
  S --> B["Copy 1, in house"]
  B -->|3| V["Copy 2, locked, second site"]
  S -->|hourly| N["Emergency view"]
  S -->|4| L["Logs"]
```

1. **Staff** aren't drawn here. They reach the servers from the ward's computers, and never the administration systems or the copies.
2. **Power:** administrators use a second account and a second computer for logins, hypervisors and backup. Mail and browser don't exist there.
3. **Copies:** the second site **pulls** the data with its own account. The hospital's servers can't log in there. So whoever owns the hospital's network finds no way to that copy.
4. **Eyes:** alerts from logins, hypervisors and backup go to a service that is awake.

The **emergency view** is the unusual box. Every hour, the patient record exports a short, readable summary for each patient in the house: name, allergies, medicines, last laboratory values, plan for today. It lands on 40 laptops that stand on the wards, aren't members of the domain, and work without a network.

Test the drawing with your finger. Put it on an administrator's normal account at the moment when it's stolen. Can you reach the hypervisors? Copy 1? Copy 2? In the hospital as it is today: yes, yes, yes.

> [!NOTE]
> **Coming from mobile or backend:** the emergency view is an offline-first app with one-way sync. The questions are the same: how old may the data be, how does the user see the age, and what happens to entries made while offline? Here the answer to the last one is a paper form that is typed in later.

## Step 4: Decisions with a price

### Which copies, and who can delete them

The rule of thumb is 3-2-1-1-0: three copies, two kinds of storage, one elsewhere, one that can't be changed, zero errors in a tested restore. It comes from a backup vendor and it's a good list. For the hospital:

| Copy | Purpose | Protection | Price, supposed |
| --- | --- | --- | --- |
| 1. In the house | Fast restore, 10 Gbit/s | Outside the domain, own logins, can't be changed for 35 days | 90,000 once |
| 2. Second site | Fire, and an attacker with all rights | Pulls, own accounts, lock that no admin can lift | 20 per TB and month |

The patient record also sends its changes to copy 1 every hour, and to the second site after that. So about an hour of entries is lost if the last states are clean, and more if they aren't.

How large is copy 2? 180 TB, plus 35 days with 0.9 TB of changes each, plus 12 monthly states with 6 TB each: 283.5 TB. That's about **68,000 a year**.

**Why 35 days and 12 months?** In Mandiant's cases of 2025, the median time between entry and discovery was 14 days. If you keep only two weeks, all copies may already contain the intruder.

**Refused:** only a cloud copy. It's safe and it's 24 days away. **Also refused:** snapshots on the same storage as the only fast copy. They're good against mistakes. An attacker with rights on the storage deletes them in a minute.

**Stays open:** copy 1 stands in the same building and may be destroyed by somebody who gets into its own login. Then it's the slow way for the first 15.4 TB: 49 hours over the line in place of five.

**What a lock doesn't solve:** it can hold a copy that is already infected, and it does nothing against data that was stolen. Locked means that it's there. It doesn't mean clean or secret.

### Restore to where?

People forget this one. You can't restore onto the servers that were attacked. They may be evidence, and nobody knows what is still on them.

| Option | Price | Effect |
| --- | --- | --- |
| Wipe the old hosts first | 0 | Days lost, evidence gone |
| Rent machines in the cloud | Little before, much during | Works, if network and licences were prepared |
| **Three clean hosts, switched off, in a separate network** | Suppose 45,000 once | Waves 1 to 3 start on them, while the experts look at the old ones |

I'd take the third. This **clean room** also holds what's always missing on the day: installation files, licence keys, the network plan, and the key of the backup's encryption, on paper in a safe. If the password of the backup is in the password manager, and the password manager is on the encrypted server, there's no backup.

Outside the emergency the three hosts have a job: the monthly restore test runs there.

### How do the wards work for three days?

| Need | Without computers | Prepared by |
| --- | --- | --- |
| Allergies, medicines | Emergency view, at most one hour old | Hourly export, tested weekly |
| New orders and notes | Paper forms with a patient label | A box on each ward, for 72 hours |
| Laboratory | Small printer beside the machine, runners | A list of the 20 most needed values |
| X-ray | Look at the screen of the device itself | Radiology knows it, practises it |
| Phone | Mobile phones from a cupboard | 60 phones, charged, numbers on paper |

**Price:** 40 laptops, 60 simple phones, forms, and two hours of practice for each ward a year. Suppose 60,000 in the first year. It's the only part that doctors notice, and it closes the gap between "one day" and "three days" more than any backup product.

The emergency view is also a risk. 40 laptops hold data of about 700 patients. So: encrypted disks, a sealed code per ward, only patients who are in the house or expected today, and old data is deleted.

> [!SENIOR]
> Decide before the day **who may pull the plug**. The person on call at 4:00 must be allowed to cut the servers off from the wards, from the internet and from the administration network without asking a director. Write it down, signed. "You may disconnect the server network at the first sign of mass encryption. If you're wrong, nobody will blame you." While somebody looks for permission, more servers are lost.

### What makes it rarer

Resilience doesn't replace the lock on the door. The four measures with the best value here: updates for the VPN box and everything else at the edge within days, passkeys and no password resets by phone for administrators, separate administrator accounts and computers, and a separate network for the 600 medical devices.

### Would you pay?

An engineer doesn't decide this. Management does, with a lawyer, the insurer and the police. But you can bring facts:

- Most victims don't pay. A firm that handles such cases counted 19% who paid in the second quarter of 2026.
- A key saves you from lost data, not from the work. You still need clean hosts, and decrypting is slow too. Ireland's four months were with a key.
- Payment for silence isn't kept reliably. The stolen data stays stolen.
- It may be illegal. A payment to a group under sanctions can be punished in the US even if you didn't know who it was. Some states there forbid public bodies to pay. The UK plans such a ban for the public sector, and it isn't law in December 2026.

The aim of the whole design is that management can say no without fear for the patients.

## Step 5: The first 90 days

| When | Work | Done when |
| --- | --- | --- |
| **Close**, weeks 1 and 2 | Take the backup out of the domain, new logins. Update the VPN box, passkey for it. Permission to pull the plug, signed | A normal admin account can't delete a copy |
| | Restore the patient record once, however ugly. Measure it | We have a number and not a hope |
| **Build**, weeks 3 to 8 | Second site pulls, with a lock. Clean hosts ordered in week 1 arrive. Separate admin accounts. Emergency view for two wards | Copy 2 survives an attempt to delete it with all our rights |
| | Night service for logins, hypervisors, backup | A test alert rings within 15 minutes |
| **Prove**, weeks 9 to 13 | Waves 1 and 2 restored in the clean room. One ward works on paper for two hours. Emergency view for all wards | Hours per wave are written down and signed by the medical director |

The restore in the second week looks early, and it's the best thing in the plan. It will fail, and it tells you what to buy.

**What waits:** network zones for each department, a new hypervisor version, replacing old devices. Those are the second quarter.

## Step 6: What goes wrong, and who notices

| What fails | How it looks | How you notice |
| --- | --- | --- |
| Restore needs something that's encrypted too | Green jobs for years | Restore in a room with no connection to the hospital |
| New system was never added to the backup | Nothing | List of servers against list of jobs, weekly |
| The attack shows first in the backup | Changed data per day jumps from 0.9 to 40 TB | Alert at five times the normal amount |
| Emergency view is old | A small date in the corner | The laptop turns its screen red after three hours. On a normal day that means: repair the export |
| The plug isn't pulled | A chat full of questions | Practice at night, with a clock |

The third line is useful twice. Encrypted files look new to a backup and can't be compressed, so the amount of changes jumps. It's a late signal, but it comes from a system that attackers rarely think of as a witness.

**Accepted for now:** an hour of entries is lost, or more if we must take an older state, and is typed again from notes, the X-ray archive is missing for a week, and research servers come last. The medical director signs, not the IT head.

### If it's a factory

Interviewers like to change the scene halfway. The method stays, and three answers change:

| | Hospital | Factory |
| --- | --- | --- |
| First thing | Patients treated safely | Machines stop safely, nobody gets hurt |
| Paper instead of computers | Possible for some days | Often impossible: recipes and controls are digital |
| Most urgent copy | Patient record | Settings of the machines, recipes, delivery papers |
| Money | Harder to count | Counted by the hour, so easier to get a budget |

In a factory, ask for copies of the **machine controllers' programs**. They're small, often exist only on a technician's laptop, and no line runs without them.

## Pitfalls and interview traps

> [!TRAP]
> **"We have backups."** It's the start of the question. Who can delete them, how many hours until the first system works, and when did somebody last do it?

> [!TRAP]
> **Restoring everything at once.** All 220 servers share one line and one team, so the canteen's menu competes with the laboratory. Waves by medical need, agreed in advance.

> [!TRAP]
> **Back to normal on the old login system.** If the attacker had administrator rights in the directory, a restored directory still trusts the attacker's accounts and keys. Wave 1 takes 16 hours in the plan because it must be cleaned and its secrets changed.

> [!TRAP]
> **A plan that is stored on the file server.** Phone numbers, network plan, order of the waves: on paper, in two places, with a date.

> [!TRAP]
> **Switching everything off in panic.** Cut the network instead. A machine without power loses its memory, which may hold traces of the attack, and medical devices may need their computer to keep running. The exception is a host that goes on encrypting after the cut: there, losing the memory is the smaller damage.

## Interview questions

### Q1. How would you design ransomware protection for a hospital?

I assume that it happens some day, and I design backwards from the patients.

First I ask how long the wards can work safely on paper and what they need first. Then I calculate how long a restore really takes, per group of systems. The gap between the two is my task.

I close it from both sides. Faster: a copy in the house that no administrator can delete, a second copy elsewhere, clean servers to restore to, and an order of waves that the medical director has signed. Longer: an emergency view on laptops with allergies and medicines, paper forms, phones.

Then I make the attack rarer: quick updates at the edge, passkeys, separate administrator accounts, a network of their own for medical devices, and somebody who watches at night.

And I prove it within 90 days, with a real restore and a ward that works two hours without computers.

### Q2. How do you calculate how long a restore will take?

Data divided by speed gives the first number. 180 terabytes over a line of 1 gigabit per second, of which I count 70%, take almost 24 days. In the house at 10 gigabits it's about two and a half.

But that's rarely the real answer. I split by need. The patient record may be 4 terabytes, so its copy takes a bit more than an hour.

Then I add what isn't copying: two days for stopping the attack and building clean hosts, hours for the login system, checks on each system before users get in. Usually this part is longer than the copy.

And I add the computers of the staff: 2,000 machines at 240 a day are more than eight days.

The only number I trust is a measured one. So I restore one real system early and write down where the hours went. The first time is nearly always several times slower than the sum.

### Q3. How do you make sure that an attacker with administrator rights can't delete the backups?

I give the backup its own world. It isn't a member of the Windows domain, it has its own accounts with their own second factor, and people reach it only from a separate computer.

The second copy is pulled from outside. The machine at the second site logs in to the first one, and nobody in the hospital has a login there.

On top comes a lock on the storage: for 35 days nothing can be changed or deleted, not even by the backup's own administrators.

I also watch it: an alert when jobs are deleted, when the lock changes, or when much more data changes than usual.

Then I try it. With all the rights that our strongest account has, I attempt to delete a copy, in a planned test. If it works, the design isn't finished. A sentence in a contract doesn't count as a proof.

### Q4. In which order do you restore a hospital's systems?

First whatever all the others need: the login system, name service, network. Without these, nothing else starts. This part also needs the most care, since a login system that was taken over would let the attacker back in. Protection and logging start with it, so that we'd see them return.

Then the patient record, then laboratory and pharmacy, then the X-ray images of the last 90 days. Together that's less than a tenth of the data and nearly everything that a doctor needs today.

After that mail, files and the staff plan. The image archive comes last, although it's the largest part. It can run in the background when the rest works.

I write this order with doctors and nurses, before anything happens, because they know surprising things, such as the label printer.

And I check dependencies in a test: does the laboratory system start without the licence server? One forgotten small server can stop a whole wave.

### Q5. What is wrong with this backup design?

```text
Backup server   member of the Windows domain, admins = domain admins
Storage         snapshots every hour on the same storage system
Second copy     folder in the cloud, kept in sync every 15 minutes
Kept            14 days
Tested          "each job is green"
```

Whoever becomes administrator of the domain owns the backup server and deletes everything with one login.

The snapshots stand on the same storage. The same rights, the same fire.

The second copy is a sync. If files are encrypted, 15 minutes later they're encrypted in the cloud too. Perhaps the cloud keeps old versions, but nobody mentions it and nobody has locked them.

14 days are short. Intruders are often inside for two weeks or longer, so every state may contain them.

And a green job says that data was copied. It says nothing about whether a system starts from it, or how long that takes.

I'd take the server out of the domain first, today. Then a second copy that pulls and is locked, 35 days plus monthly states, and a restore of the most important system this month.

### Q6. Would you pay the ransom?

It's not my decision, and I'd say who decides: the management, with a lawyer, the insurer and the police.

What I bring is facts. How long will our own restore take, and which data is lost? If the answer is "three days and about an hour of entries", there's little reason to pay for a key.

A key isn't a quick way out in any case. Systems must be cleaned, and decrypting many terabytes takes long and sometimes fails.

Paying so that stolen data stays secret is worse: we'd trust a criminal to delete a copy, and nobody can check it.

Then the law. In some places public bodies aren't allowed to pay, and a payment to a group under sanctions can be punished even if we didn't know.

Most victims don't pay today. I want the design to make that choice possible, because a hospital without a working restore has a much harder talk.

### Q7. It's 4:00 on a Sunday, and one person is on call. What must this person be able to do?

Recognise, disconnect, call. Nothing else.

Recognise: an alert that says "files on many servers are changing" or "backup jobs deleted", with a first step written next to it.

Disconnect: a prepared way to cut the servers off from the wards, the internet and the administration network. One command or one switch, labelled, tried in daylight. They have a signed permission to use it on suspicion. They don't switch machines off, because memory may hold traces, and some devices need to run.

Call: a list on paper with four numbers: head of IT, medical duty manager, outside response team, insurer. The call goes over a mobile phone, since the attacker may read chat and mail.

I wouldn't expect this person to find the cause or to begin a restore. And I'd practise it once at night. In the first exercise, people usually lose twenty minutes looking for the right switch.

### Q8. How do doctors know a patient's allergies when all systems are down?

From an emergency view that was prepared for this day.

Every hour, the patient record writes a short summary for each patient in the house or expected today: allergies, medicines, latest laboratory values, plan. It goes to laptops on the wards that aren't part of the domain and work without a network.

The screen shows the age of the data in large letters and turns red after three hours. During the failure, red means: this is the state from before, so read the paper notes as well.

New entries go on paper, with a patient label, and are typed in later. Somebody must own that work, as it takes days.

The laptops are a privacy risk, so they have encrypted disks and a sealed code, and old data is deleted.

I'd test it with nurses for two hours on a normal day. They'll find what's missing in the first ten minutes, and it's much better to hear it then.

### Q9. How do you know that a backup isn't already infected?

I can't know it from the backup alone, so I combine three things.

First the timeline. The investigation finds the earliest trace of the attacker, for example the 3rd of the month. States from before are better candidates. That's why I keep 35 days and some monthly states.

Second, I separate data from systems. I rebuild operating systems and programs from clean installation files and take only the data from the backup. A database file is less likely to bring a hidden way in than a whole machine. It isn't impossible, so stored procedures and scheduled jobs get a look.

Third, I start it in a closed network without internet and look: scan with current rules, unknown accounts, unknown services, connections to outside.

The price is time and lost data. An older state means more days to type in again. So the medical side and the IT side decide together which state it is, for each system.

### Q10. The budget covers either a faster second copy or practice for the wards. What do you choose?

I'd look at the gap. If wards can work safely for one day, and the restore needs three, then I compare what each option does to those two days.

A faster line to the second site helps only if the copy in the house is destroyed. And copying is a small part of the time for the first waves: the checks and the login system take longer. So it may save a day in the bad case and nothing in the likely one.

Practice, forms and an emergency view may move the safe time from one day to three. This helps in every case, also when a cable is cut or an update fails.

So here I'd choose the practice. I'd change my mind if the copy in the house weren't there or weren't protected.

And I'd let the medical director decide it with these two sentences, since it's a decision about patients and not about technology.

### Q11. How does the design change for a factory?

The first question changes: which machines must stop safely, and who can do that by hand?

Paper helps less. A nurse can write a note. A filling line can't run without its recipe. So the most urgent copies are small ones: programs and settings of the machine controllers, recipes, labels, delivery papers. They often exist only on a technician's laptop, so I'd collect them in the first week.

The network has to be split between office and production, and production must be able to run alone for some days: local logins, a local copy of the order list.

Updates are harder, because a line stops twice a year. So old machines get a wall and a watched way for the maker's technicians.

One thing gets easier: money. A factory knows what an hour of standing costs, so the price of clean servers can be compared with it directly.

### Q12. Management asks: "Are we safe from ransomware now?" What do you say?

I don't say yes. I say what would happen.

"If it happens tonight, the person on call cuts the network. The wards change to the emergency view and paper, and they've practised that. After about three days the patient record is back. We measured the restore in March: 71 hours. We lose about an hour of entries, or some days if the newest states can't be trusted. The image archive is missing for a week. We don't need to pay for a key."

Then what can still go wrong: stolen data can't be brought back, and a second hit during the restore would add days.

Then one number for the next quarter, with a price: "71 hours to 48 costs 40,000. I'd rather spend it on the third ward's practice."

I give this report every quarter in the same form. It's honest, people can compare it, and it makes clear that this is a state which we keep up, not a project that ended.

## Problem solving

### Problem 1: The copy in the cellar is destroyed

It's Monday. The copy in the house is lost. The second site, 40 km away, has everything, behind 1 Gbit/s. Your colleague wants to start the copy of all 180 TB at once "so that no time is lost". You can buy disks of 20 TB that read and write 250 MB per second. What's your plan?

#### Solution

**Don't start all.** With 180 TB on the line, the 4 TB of the patient record get only a share and arrive after days.

**The line for the urgent part.** Waves 1 to 3 are 6.4 TB. At 700 Mbit/s that's **20 hours**. In this time the clean hosts are being built, so nothing is lost. The recent X-ray images (9 TB) follow, another 29 hours. After 49 hours, all that a doctor needs is there.

**The car for the rest.** 164.6 TB remain, or almost 22 days on the line. One disk of 20 TB takes 22 hours to write. Nine disks at once, if the second site has enough connections and the storage there can read 2.2 GB per second. One day for writing, an hour in the car, another day for reading. That's **about two days in place of 22.** It works only if the disks are connected directly to the new storage in the hospital, since a 10 Gbit/s network would be the next narrow place.

**Conditions.** The disks are encrypted and two people carry them, since they hold all patients' data. A list of checksums travels separately. Copy 2 stays locked and is only read. It's the last one we have.

**Before anything else:** is the second site clean, and does nobody from the hospital's network have a connection to it? Check that first, then open one connection, in one direction.

**For later:** the emergency plan gets a page called "copy in the cellar lost", with nine disks in a cupboard. Suppose 400 each: 3,600.

### Problem 2: Read the test report

The first restore test of the patient record was planned for 9 hours and took 31. Copying wasn't the problem. Where do you start?

| Part | Hours |
| --- | --- |
| Finding the key of the backup's encryption | 6.0 |
| Copying 4 TB | 1.3 |
| Waiting for the login system, which the database needs | 9.0 |
| Waiting for the maker: licence bound to the old server | 11.0 |
| Checks with two nurses | 3.7 |

#### Solution

The parts add up to **31.0 hours**. 26 of these, 84%, are **waiting for something that isn't data**. More bandwidth or a better backup product would save an hour at most.

1. **The licence, 11 hours.** On a Sunday it might be 40. Ask the maker for an emergency licence that runs anywhere for 30 days, in writing. Put it into the clean room.
2. **The login system, 9 hours.** Two ways: restore it first, always, which the order of waves already says. And a local emergency account in the database, sealed, so that the record can start without the directory.
3. **The key, 6 hours.** On paper in two safes, and in the hands of two people. Check it each quarter by using it, not by looking at the envelope.
4. **The checks, 3.7 hours.** Keep them. They're the reason why somebody can rely on the data. Perhaps a list of 20 test patients makes them quicker.

After these three changes, the next test may take about five to nine hours. Do it soon, with **other people** than the first time: if only one person can do it, you've tested that person and not the plan.

And tell management the honest number until then: 31 hours for this system, not 9.

## Recap

- A backup that survives is half of the job. Ask how many hours until the first ward can work.
- Divide data by bandwidth, then split by need: less than a tenth of the data carries the medical work.
- Copying is short, checking and waiting are long. Only a measured restore gives a number that you can promise.
- The backup lives outside the domain. The second copy pulls, and a lock stops every administrator.
- Restore to clean hosts. Keep keys, licences, plans and phone numbers on paper.
- Close the gap from both sides: faster restore, and wards that can work for three days with an emergency view and forms.
- One person at 4:00 may cut the network without asking.
- Paying is a decision for management. A good design lets them say no.
