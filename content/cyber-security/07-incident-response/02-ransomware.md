---
title: Ransomware
summary: "What to do in the first hour, how to find a backup that is really clean, what to bring back first and how long it takes, and what the numbers and the law say about paying."
level: senior
tags: [ransomware, backups, recovery, extortion, incident-response]
checked: 2026-12-30
---

## Overview

A furniture maker finds its files locked on Monday morning. "No problem," says IT, "we have backups." They restore the copy of 28 December. It takes the whole night, the job ends with "success", and the documents still don't open. So somebody finally looks at all the copies side by side:

```text
backup      files  changed  random-looking
2026-12-24    400        7               0
2026-12-25    400       13               0
2026-12-26    400       44              37
2026-12-27    400      400             400
2026-12-28    400        7             393
```

The backup worked perfectly every night. It copied encrypted files perfectly too. The last good copy is from the 25th, and the 26th is the dangerous one: 44 changed files look like a busy day, and 37 of them are already ruined.

**Ransomware** is an attack in which criminals make your data unreadable and ask for money. Today they usually copy it first, and threaten to publish it as well. So you have two problems. One is getting your systems back. The other is that your data is out, and no backup helps with that.

In interviews you'll get a role play ("files end in .locked, go"), a question about backups, and "would you pay?". The good answers are about order, evidence and who decides.

## How it works under the hood

### The note is the last step

The locked screen feels like the start. For the attackers it's the end of days or weeks of work, usually done by hand by people who rent the encryption program from others (**ransomware as a service**).

| Step | What a defender could see |
| --- | --- |
| Get in | VPN login from a new place, exploited firewall, a "help desk" call |
| Get power | New admin, one account on many machines |
| Copy data | Large upload at night, sync tools nobody installed |
| Break defences | Endpoint protection off, snapshots deleted |
| Lock files | Thousands of changed files a minute, or many virtual machines stop at once |

Every line above the last is a chance to stop it. In the cloud it can happen with no malicious program at all: with stolen admin rights, attackers download the storage, delete snapshots and encrypt the rest with normal commands. Microsoft described such a case in August 2025, and the demand arrived as a chat message in Teams.

So an alert like "snapshots deleted on the file server" is worth waking somebody up. Between it and the note may lie an hour.

### The first hour

A widely used reference is the #StopRansomware Guide of the American agency CISA. This order is close to it:

1. **Cut the affected machines off from the network.** If many are hit, cut whole parts at the switch or the firewall. In a cloud, take snapshots of the disks.
2. **Leave them running** if you can cut them off. The memory may hold the program, addresses, sometimes even a key. Switch off only what you can't disconnect, since then stopping the spread matters more.
3. **Protect the backups.** Take their system off the network until you know how far the attackers got.
4. **Talk by phone.** They may be reading your mail and chat.
5. **Block the accounts** that were used, above all administrators.
6. **Save a sample:** disk image and memory of a few typical machines, not of all 300.
7. **Call for help:** response firm, lawyer, insurer, police.

The insurer comes early because many policies want to be told before you hire anyone.

Look at what isn't in the list: restoring. Whoever restores in the first hour puts clean data next to an active attacker.

### What to keep, even when it seems useless

- The ransom note and one or two locked files, best together with the original from an old mail or backup. They help to identify the family.
- Logs from firewall, VPN, login system and endpoint protection, copied to a place outside. Attackers often delete them, and short storage times do the rest.
- **The encrypted data itself.** Police operations and researchers sometimes publish keys later. The project No More Ransom, run by Europol and partners, lists roughly 210 free tools in December 2026, mostly for older families. Look there before you decide anything.

### Which copy is clean?

"Clean" means two things, and many teams check only the first:

1. **Not encrypted.** The files open.
2. **Not infected.** The attackers' accounts, jobs and tools aren't in it.

If they came in on the 9th and locked the files on the 26th, a full server image from the 20th opens nicely and brings them back in. So take **data** from the newest good copy, and build **systems** new from clean installation images. If you must use an old server image, bring it up in a closed network and search it first.

You need the date of entry for this. That's why the investigation can't wait until after the recovery.

### What comes back first

Business wants the shop. But the shop needs a login, the login needs the directory, and the directory needs name resolution. So there's a technical order beneath the business order:

```mermaid
flowchart TD
  A["Clean network, separate from the old one"] --> B["Login system and admin accounts"]
  B --> C["Endpoint protection and logs"]
  C --> D["Backup system"]
  D --> E["Systems by business order"]
  E --> F["Laptops, in groups"]
```

The login system is the hardest part. If the attackers controlled the Windows domain, every account in it is suspect, including the built-in one that protects all login tickets (`krbtgt`). The domain also accepts its previous password, so it's changed twice, with a waiting time between. Building a clean directory is work for people who have done it before.

The business order is a list from a quiet day: the five systems without which the company doesn't live, each with its owner and what it depends on. During the crisis, every department says it's the most important one.

### Pay or not?

An engineer doesn't decide this, and an interviewer may test if you know it. Management decides, with the lawyer, the insurer and usually the police. You bring the facts:

- **Can we recover without them?** Which data, how many days, how sure?
- **What would we buy?** A tool that may be slow and leave files broken, and a promise from criminals to delete a copy. You can't check the promise.
- **May we?** In the US, paying a group on the sanctions list can be punished even if you didn't know who it was. Some US states forbid public bodies to pay. Australia wants larger companies to report a payment within 72 hours. The UK announced a ban for the public sector and critical services, and in December 2026 it isn't law yet. **Ask your lawyers**.

What do others do? Each count measures something different:

| Number | Who was counted |
| --- | --- |
| 19% paid | Cases of one response firm (Coveware), Q2 2026 |
| 28% paid | Payments seen on the blockchain against victims claimed by the groups (Chainalysis, 2025) |
| 69% didn't pay | Victims in Verizon's report of 2026 |

So most don't pay. Say it with the source, because "everybody pays in the end" is a common belief.

### The other half: the stolen copy

If data left the company, backups change nothing about it. The questions become: which data, about whom, and who has to be told? That has legal clocks, and the Law, Communication and Lessons topic in this section covers them.

Paying for silence is a weak deal: you can't check that a copy was deleted, or that it wasn't sold last week. Plan as if the data will be published. Warn the people who could be harmed, and change the secrets that were in the files.

## In practice

### Find the last good copy with a small script

Encrypted data looks random, and random data can't be compressed. That's a cheap test. It counts two things for each backup: how many files differ from the day before, and how many no longer shrink.

```python
import sys
import zlib
from pathlib import Path

def looks_random(data):
    return len(data) >= 512 and len(zlib.compress(data)) > 0.95 * len(data)

before = {}
print("backup      files  changed  random-looking")
for folder in sorted(Path(sys.argv[1]).glob("20*")):
    now = {p.name: p.read_bytes() for p in folder.iterdir() if p.is_file()}
    changed = [n for n, data in now.items() if before and before.get(n) != data]
    odd = [n for n, data in now.items() if looks_random(data)]
    print(f"{folder.name}  {len(now):5}  {len(changed):7}  {len(odd):14}")
    before = now
```

The table in the Overview is the end of its output, on seven test folders with 400 text files, where some were replaced with random bytes to imitate the damage. The script reads one folder per day, without subfolders, and keeps two days in memory. For a real share, walk the tree and compare hashes.

It's a first look, not a verdict. Photos, videos, ZIP files and many PDFs are compressed already, so they look random when they're healthy. For those, compare the first bytes with what the type should have. Some programs encrypt only parts of a file to be faster, and then the file may still shrink. So open a sample by hand, from each department.

Better: let the backup system watch this number every night. A jump from 0 random-looking files to 37 should wake somebody on the 26th, not surprise you on the 29th.

### How long will it take? Do the sum before the crisis

```text
40 TB over a 1 Gbit/s line:   40 x 8,000 Gbit / 1 = 320,000 s = 89 hours
40 TB over 10 Gbit/s:         8.9 hours, if the disks can keep up
```

That's only the copying, at full speed, without a pause. Real restores are slower, and then come checks and repairs. So "we have backups" isn't an answer to "when can we open?". The answer is a number that somebody measured with a real restore.

### The first three days

| Time | What happens |
| --- | --- |
| Hour 0 to 1 | Cut off, protect backups, phones, lead and scribe |
| Hour 1 to 4 | Response firm, lawyer, insurer, police. How far did it go? |
| Hour 4 to 12 | Samples saved. Entry point found or narrowed. First message to staff and customers |
| Day 1 | Early legal reports. Clean network started. Paper process in the shops |
| Day 2 | New login system. Last good copy confirmed |
| Day 3 | First business system back, watched closely |

Three days for the first system is good. Full recovery often takes weeks. Plan shifts, hotel rooms and food as seriously as servers.

### A public case worth reading

The British Library in London was hit in October 2023 and published an honest review in March 2024. Four details stay with you:

- Two nights before the attack, monitoring blocked a suspicious account at 00:21. The team checked, found nothing obvious, reset the password and unblocked the account the same day.
- The first known access was on a remote access server without a second login factor. The exception had been accepted years earlier.
- About 600 GB were copied, partly by searching for file names with words like "passport" and "confidential".
- The copies of the digital collections were safe, but the attackers had destroyed servers, so for a while there was nothing to restore **to**. Many old programs couldn't be brought back at all.

The library didn't pay. Its catalogue was searchable again in January 2024, and the rebuild was planned to take many months more. The first lesson for engineers isn't about malware at all: old systems that nobody can reinstall are the longest part of a recovery.

> [!NOTE]
> **Coming from mobile or backend:** if your servers are described in code and your database restores in an automated test every week, you own most of a recovery plan already. What's missing is usually the last piece: could an attacker with your cloud admin role delete the code, the state and the backups in the same afternoon?

## Pitfalls and interview traps

> [!TRAP]
> **"I'd switch everything off."** You lose the memory, and with it perhaps the program and the attackers' addresses. Disconnect first. Power off is for machines that you can't cut off.

> [!TRAP]
> **"We restore last night's backup."** Last night's copy may be encrypted, and the week before may contain the attackers. Say how you'd find the last good copy, and that systems are built new.

> [!TRAP]
> **"We have backups, so it can't hurt us."** Backups don't bring back a stolen copy, and the attackers look for the backups first. One copy must be out of reach for an administrator of the normal environment.

> [!TRAP]
> **"I would never pay" or "just pay, it's cheaper".** Both decide something that isn't yours. Give the facts, the law in outline, and name who decides.

> [!SENIOR]
> Bring time into the discussion. How long can each department work on paper? How long does a restore really take, measured? The gap between those two numbers is the real risk, and it's what a board understands. It's also the best argument for the budget of a clean recovery environment.

## Interview questions

### Q1. Files on a shared drive are being encrypted right now. What do you do in the first fifteen minutes?

I stop the spread. The server with the share goes off the network, and I find the computer that is writing the files: the share knows which user and address have them open. That machine is cut off as well, and it stays switched on, because its memory is evidence.

At the same moment I take the backups out of reach, by cutting their system off or changing its access.

I call a second person and declare the highest level. We talk by phone, since mail and chat may be read by others. The user account is blocked, and we look for other machines with the same signs.

If new machines keep appearing, I cut whole network segments, even if that stops the business. I want that right agreed in advance.

After fifteen minutes I'm not repairing anything. I have a stopped spread, safe backups, a leader, someone who writes times, and the call to the response firm and legal under way.

### Q2. Should you power off a computer that has ransomware on it?

If I can disconnect it from the network, I leave it on. The memory may hold the running program, network connections, passwords of the attackers' tools, in rare cases even a key. After a power cut that's gone.

If I can't disconnect it, for example a machine at another site with nobody there, I switch it off. Stopping the spread is worth more than the evidence.

There's a middle case: encryption is running on a machine with important data and I'm standing in front of it. Pulling the network cable doesn't stop the local encryption. For a unique local data set, I'd cut the power and accept the loss of memory. With virtual machines it's easier: I can suspend it, which keeps memory and stops the work.

So it isn't one rule for all. I say what I give up in each case and note the time.

### Q3. How do you find out which backup you can use?

I look for the last copy that is neither encrypted nor infected.

For the first part, I compare the copies day by day: how many files changed, how many suddenly can't be compressed or have the wrong first bytes. A normal day has a stable number, and the first bad day stands out. Then people from the departments open samples.

For the second part, I need the date when the attackers came in, from the investigation. Everything in a system image after that date may contain their accounts, jobs and tools.

In practice I split it: data from the newest copy that opens, systems new from clean images and code. I restore into a closed network and check there before anything touches production.

And I'd test this in quiet times. A backup that nobody has restored is a hope, and the job's green tick only says that bytes were copied.

### Q4. What makes a backup survive ransomware?

The attackers have administrator rights by the time they look for it. So the question is: can the most powerful account in our environment delete it?

At least one copy must be out of its reach. Either it's offline, or it's immutable, which means that nobody can change or delete it before a fixed date, including us. It lives in another account or system, with its own logins that aren't in the company directory, and with a second factor.

I also keep it long enough. If they were inside for weeks, seven days of copies may all be infected.

Then restore tests with a measured time, and an alarm when a backup is deleted, a retention time gets shorter or the number of changed files jumps.

Synchronised folders don't count as a backup, because they copy the damage within seconds.

It still doesn't protect against the stolen copy. For that I need to keep less data and to notice large uploads.

### Q5. In which order would you bring systems back?

First a clean network that is separate from the old one, so that nothing infected can reach it. Then the login system with new administrator accounts, because everything else depends on it. Then the protection and logging, so that we'd see the attackers come back. Then the backup system. After that, business systems.

For those I use an agreed list: which five does the company need to live, what do they depend on, and who tests them? A warehouse can perhaps work on paper for two days, a pharmacy's prescription system can't.

Laptops come in groups, freshly installed.

Each system gets a check before it opens: built from a clean source, passwords changed, updates installed, logs arriving, an owner who confirms the data.

The most common mistake is pressure. A department gets its server "just quickly" from an old image into the new network, and you start again. The lead has to say no to that.

### Q6. Your CEO asks: "Should we pay?" What do you answer?

I say that it's a decision for the management with our lawyer, the insurer and the police, and that I can give them what they need for it.

First, whether we can recover alone: these systems in four days, those in two weeks, this data is lost since the 25th. Second, what a payment really buys. The tool may be slow and may leave damage, and we rebuild everything anyway, because the attackers were inside. The promise to delete the stolen copy can't be checked.

Third, the law. If the group is under sanctions, paying can be punished even if we didn't know. Some public bodies aren't allowed to pay at all. Some countries want a report.

I can add that most victims don't pay by the counts I know, for example 69% in Verizon's report of 2026.

My recommendation as an engineer would be to plan the recovery as if we won't pay. That work is needed in both cases, and it makes the decision easier.

### Q7. What is double extortion, and what does it change in your response?

The attackers copy the data before they encrypt it. Then they ask for money twice: for the key, and for not publishing. Some skip the encryption and only steal, which is quieter.

It changes three things. Perfect backups solve only half. I need to find out early what left the company, from firewall and storage logs, from the attackers' tools and from the samples that they show as proof. That decides whom we must inform.

It brings the legal team in from the first hour, because personal data was taken and deadlines may be running.

And it changes prevention. I want to notice large or unusual uploads, to limit which servers can reach the internet at all, and to have less data lying around. Old exports with passport scans on a shared drive are what they search for.

I'd treat the data as published from the start, also if somebody pays. So passwords and keys inside those files get changed at once.

### Q8. What is wrong with this recovery plan?

```text
1. Restore all servers from the backup of the night before the attack
2. Reset the passwords of affected users
3. Reopen everything Monday 08:00
4. Then ask the security firm how they got in
```

The order is upside down. Without knowing how and when they came in, step 1 may bring them back: the night before the attack, they were probably already inside, with their accounts and tools in the server images.

Step 2 is too small. If they had admin rights, all administrator and service accounts are suspect, and so are keys stored on servers.

Step 3 opens everything at the same time, with nobody able to watch it. And step 4 asks the most important question last. The hole is then still open on Monday.

There's also no word about evidence, stolen data or legal.

I'd turn it round: preserve samples, find entry and date, close the entry, build a clean network with a new login system, restore data in business order, watch, open step by step. Reopening one system on Monday is realistic. Everything isn't.

### Q9. How would you notice a ransomware attack before the encryption starts?

I'd look for the preparation, since the encryption itself takes minutes to hours.

The strongest signs: endpoint protection stops reporting on several servers, snapshots or backups are deleted, retention is shortened, a new member in an administrator group. Each of these should reach a human at any hour.

Then movement: one account logs in to thirty machines within an hour, a remote support tool that we don't use, a login to the VPN from an unknown provider.

Then the copying: a server that never talks to the internet sends 80 GB at night.

I'd add traps, because they're cheap: a file share with attractive names that nobody has a reason to open, and an admin account that nobody uses. Any contact is an alert with almost no false ones.

The alert alone isn't enough. If "protection switched off on a server" waits in a queue until Monday, we've paid for a warning that nobody read. So these few get a fixed reaction, such as isolating the machine automatically.

### Q10. A small company has one IT person and 5,000 euros. What do you do first against ransomware?

I'd buy distance between an attacker and the backups first. A second copy in a separate account with a deletion lock, its own login and a second factor. That's cheap, and it can decide if the company survives. Then one restore test, with a stopwatch.

Next, the entrances. A second factor for mail, remote access and all administrators, best with passkeys. Updates for the firewall and VPN device within days, or replacing it if it's too old. No remote desktop open to the internet.

Third, daily work without administrator rights, and different local admin passwords on each computer, so that one infected laptop doesn't open all others.

Fourth, endpoint protection that somebody watches. For a small company, a managed service makes more sense than a tool that alerts an empty office.

And one printed page: who to call, in which order to cut the network, the insurer's number.

I'd skip a penetration test this year. The basic holes are known.

### Q11. Recovery will take two weeks. What do you tell staff and customers on day one?

Staff first, by phone tree or a text message, because mail may be down or read by others. What happened in one sentence, what they shouldn't touch, how work goes on today, who answers questions, when they'll hear more. And a request not to discuss it on social media, with the reason.

Customers get what matters for them: which services don't work, what still does, how to reach us, and whether their data may be affected. If we don't know yet, I write that we're checking and when we'll report. I don't write "no data was affected" on day one, because that's the sentence that most often has to be taken back.

I leave out technical details and the name of the group.

Everything goes past the lawyer and one person who is responsible for communication. The updates come at fixed times.

For the two weeks, I'd rather promise less: "single services from Thursday, everything not before the middle of the month".

### Q12. After an attack, the board asks what to invest in so that it doesn't happen again. What do you propose?

I'd first correct the goal politely. We can make it less likely, and we can get the most important systems back in days instead of weeks. The second is easier to measure.

Then I use our own timeline. Where did they get in, which signs did we have, what took longest in the recovery? Three to five investments come out of that. Typical ones: login that can't be phished, for everyone from outside. Separate admin accounts and machines. A locked backup copy in another account. Somebody who watches alerts at night. Retiring the old systems that nobody could reinstall.

Each one gets a cost, an owner, a date and a number that the board can follow, such as "restore of the order system, tested quarterly: 9 hours, target 4".

I'd also show what we don't propose and which risk remains. A board that hears "now we're safe" will ask hard questions the next time, and it would be right.

## Problem solving

### Problem 1: Read the table

A small architecture office sends you this. The backup runs each night at 23:00 and keeps ten days. Users noticed locked files on 18 December at 09:00.

```text
backup      files  changed  random-looking
2026-12-14   9100       62            2210
2026-12-15   9104       58            2212
2026-12-16   9110      391            2540
2026-12-17   9110     9110            9110
```

What do you conclude, which copy do you use, and what do you do in the next ten minutes?

#### Solution

About 2,210 files are random-looking on a healthy day. They're photos, ZIP files and PDFs, which are compressed. So the number alone isn't a sign. The **jump** is: 328 more on the 16th, with 391 changed files instead of about 60.

So the encryption began before 23:00 on the 16th, more than a day before anyone noticed. The last good copy is the 15th. The files changed on the 16th may be partly good: about 63 of the 391 fit a normal working day, and they can be picked out by hand.

**In the next ten minutes:** cut the affected machines off the network, stop the backup job and lock the copies. It keeps only ten days, so on the 25th the last good copy would be deleted automatically. This is the detail that turns a bad week into a disaster.

Then answer the open question: when did they come in? If it was before the 15th, the documents from that copy are fine, but no server should be restored from it.

### Problem 2: The restore that is too slow

A regional chain of pharmacies has 12 TB in its main system. The restore runs at 150 MB a second. The pharmacies can work with paper for one day. The plan says "restore from backup". Find the gap, and suggest three ways to close it that don't start with "buy a faster line".

#### Solution

12 TB is 12,000,000 MB. At 150 MB a second that's 80,000 seconds, about 22 hours, only for the copy. Before it come cutting off, finding the good copy and a clean server. After it come checks. So two to three days are realistic, against one day on paper. The gap is one to two days, in a business that hands out medicine.

Three ways:

1. **Restore less first.** Current prescriptions, stock and customers of the last 90 days are perhaps 300 GB: 2,000 seconds, about 33 minutes. The archive follows at night. The software must be able to start without it, so test that.
2. **Don't restore at all for the first day.** A read-only copy of the most important lists, exported each night to a separate, locked place and usable from a clean tablet.
3. **Keep a clean room ready:** the servers described in code, tested each quarter in a separate account, so that the clock starts with the copy and not with an installation DVD.

Then play it once with one pharmacy and a stopwatch. The number that comes out belongs in the plan instead of the word "backup".

## Recap

- The ransom note is the last step. Deleted snapshots, protection switched off and night uploads come before it.
- Cut off, keep running, protect backups, talk by phone, block accounts, save samples, call for help. Don't restore in the first hour.
- Power off only what you can't disconnect.
- A clean copy is neither encrypted nor infected. Data from the last good copy, systems built new.
- Stop the automatic deletion of old backups at once.
- Order: clean network, login system, protection and logs, backup system, then business systems.
- Measure the restore time in quiet weeks. Compare it with how long the business can live on paper.
- Paying is a decision for management with lawyer, insurer and police. Most victims don't pay.
- Stolen data stays stolen. Plan as if it will be published.
