---
title: "Devices, Patching and Backups"
summary: "Knowing every machine you own, updating it before somebody uses the hole, and keeping one copy of the data that an attacker with admin rights can't delete."
level: core
tags: [inventory, mdm, patching, backup, ransomware]
checked: 2026-12-30
---

## Overview

The monthly slide for the management of a school group has one green number: **98.4% of laptops are patched**. Somebody asks how many laptops that is. Sixty-two. Then a second person opens the sign-in log of the same month and counts the devices in it:

```text
patched of managed     61 of 62 = 98.4%
patched of everything  61 of 85 = 71.8%
used, not managed      23
managed, not used      4
sign-ins with no name  1
```

Nobody lied. The tool that installs updates counted the machines that it knows. Twenty-three others log in to the mail and the school records, and no one knows if they're updated, encrypted or still in the schools' hands.

Three dull jobs decide how bad an attack gets:

- **Inventory and device management**: what do we have, and can we reach it?
- **Patching**: how long is a known hole open on our machines?
- **Backups**: can we come back if everything else fails, and somebody tries to stop us?

They lose against new projects, and they fall between teams: IT owns the laptops, the platform team owns the servers, and somebody in the laboratory owns "the machine by the window".

Interviewers ask how fast you patch, what you do with a system that can't be patched, and why your backup would survive a person who has your admin password.

## How it works under the hood

### An inventory needs a second witness

Each source of devices has a blind spot. The purchase list knows what was bought, not what's in use. Device management knows what was enrolled. The sign-in log knows what's active, also private machines. A network scan sees what's plugged in today.

So don't look for the one true list. Take two sources that come from different places, and look at the **difference**. A machine that appears in only one of them is work for somebody: enrol it, block it, or cross it off.

For each device you need little: an owner, what it's for, the system and its version, when it was last seen, and the date when its maker stops sending updates.

### Device management, for laptops and phones

**MDM**, mobile device management, is a service that a device agrees to obey. It started with phones and now covers laptops too. It can demand a screen lock and encryption, install programs and updates, and lock or erase a device from a distance.

| Whose device | Usual setup | The company can |
| --- | --- | --- |
| Company laptop or phone | Fully managed from the first start | Set everything, erase everything |
| Private phone with work apps | A separate work area | Manage and erase the work part only |
| Private laptop | Often no management | Limit it to a browser session, or block it |

The strongest use is together with the login: **no company data for a device that isn't managed and healthy**. That turns an inventory from a wish into a door. The Company Identity topic of this track covers such rules.

> [!NOTE]
> **Coming from mobile or backend:** your app may already have met this side, as managed app configuration on iOS or as a work profile on Android. When a customer's IT asks whether the app "supports MDM", they want to set the server address and block copying into private apps.

Two warnings. The management server can run programs on every device, so it's one of the most valuable machines you have. In January 2026, two holes in one such product, Ivanti EPMM, were used in attacks before a patch existed. And management methods change: with macOS 27 and iOS 27, the old commands for updates no longer work, only Apple's newer, "declarative" way. A company that missed this only believes that it controls updates.

### Disk encryption: for the lost laptop

BitLocker on Windows, FileVault on a Mac and LUKS on Linux encrypt the disk. Without that, anybody can take the disk out and read it. Phones do it from the start, if there's a passcode.

It helps when the machine is **off or locked**, and most of all when it's off. It does nothing against malware on a running machine, because for a logged-in user the files are open.

Two things go wrong. The recovery keys aren't stored centrally, and one day a repaired laptop asks for a key that nobody has. Or encryption is "on" in the policy and nobody checked the devices. For a lost laptop with customer data, that record often decides if it's a data breach that must be reported.

### Patching is a race with a clock

A **patch** is an update that closes a hole. When it's published, attackers can compare the old and the new version and see where the hole was. Often it's already in use: in Mandiant's cases of 2025, the first attack came on average **about seven days before** the patch.

So "we patch every month" is an answer to a different question. Sort by three things: can a stranger reach it from the internet, is it being used in attacks now, and what does it give? CISA, the US agency for cyber security, keeps a public list of holes that are really used, called **KEV**.

Some rules that you may hear, as of December 2026:

| Who | How fast |
| --- | --- |
| US federal agencies (BOD 26-04) | 3 days for the worst, 14 days for most entries of the KEV list, 60 days or the next upgrade below that |
| Cyber Essentials (UK) | 14 days for critical and high |
| Essential Eight (Australia, being replaced) | 48 hours for critical or used holes on systems facing the internet |

Reality is slower. Verizon's report of 2026 gives a median of 43 days to fix an entry of the KEV list.

Updates also break things. The answer is **waves**: a small group first, then more, then all, with a stop button. The first wave must contain real users from each department, not only IT.

### Backups against a person, not only against an accident

A disk that dies doesn't look for your backups. An attacker does, and early, because a company that can restore has less reason to pay. The usual rule of thumb is **3-2-1-1-0**:

- **3** copies of the data, on **2** kinds of storage, **1** in another place,
- **1** copy that nobody can change or delete for a fixed time (immutable), or that is offline,
- **0** errors in the last restore test.

The first three are old common sense. The last two come from a backup vendor, and they're the ones that matter against ransomware.

```mermaid
flowchart TD
  P["Servers and data"] -->|"may add"| B["Backup store, own login"]
  B -->|"copy, locked 30 days"| L["Other account or place"]
  X["Stolen admin login"] --> P
  X -.->|"must not work"| B
  L --> R["Test restore, every month"]
```

Ask of each arrow: which login does it use, and what else can this login do? If the backup server is a member of the same Windows domain as everything else, then one stolen domain admin can delete the data **and** the copies.

Check what kind of lock it is, too. Amazon's storage, for example, has a "governance" mode that a strong enough admin can lift, and a "compliance" mode that nobody can shorten.

A lock has three limits. Immutable isn't clean: the attacker may already be inside the copy. It isn't secret either: stolen data is still stolen. And a lock is only as long as its time, while an attacker may have been there for weeks.

## In practice

### Count against a second source

The numbers from the beginning come from two exports, one from device management and one from the sign-in log:

```python
import csv

with open("managed.csv", newline="") as file:
    managed = {row["device"]: row["patched"] == "yes" for row in csv.DictReader(file)}
with open("signins.csv", newline="") as file:
    rows = list(csv.DictReader(file))

seen = {row["device"] for row in rows if row["device"]}
nameless = sum(1 for row in rows if not row["device"])
everything = seen | managed.keys()
patched = {device for device, done in managed.items() if done}

print(f"patched of managed     {len(patched)} of {len(managed)}"
      f" = {len(patched) / len(managed):.1%}")
print(f"patched of everything  {len(patched)} of {len(everything)}"
      f" = {len(patched) / len(everything):.1%}")
print(f"used, not managed      {len(seen - managed.keys())}")
print(f"managed, not used      {len(managed.keys() - seen)}")
print(f"sign-ins with no name  {nameless}")
```

The last line is there on purpose. Private browsers and old programs often send no device name, and dropping them quietly tells a nicer story than the truth. In real data, compare a device id, not a name, because names are changed and used twice.

### A store that can't delete

The example uses **restic**, a free backup tool, and its small server. The server runs with `--append-only`: a client may add and read, not delete. In a real setup it also has TLS and a login for each machine. Two normal nights:

```text
$ restic backup /srv/library
Files:          41 new,     0 changed,     0 unmodified
Added to the repository: 38.570 MiB (38.278 MiB stored)
...
Files:           0 new,     1 changed,    40 unmodified
Added to the repository: 418.361 KiB (124.836 KiB stored)
```

Then a bad day, played safely: a script overwrites all 40 scans with random bytes. That's what encrypted files look like from outside. The backup runs as always:

```text
Files:           0 new,    40 changed,     1 unmodified
Added to the repository: 38.163 MiB (38.156 MiB stored)
```

The job is **green** (outputs shortened). It has faithfully saved the damage. But look at the numbers: 40 files changed, not 1, and about 300 times more data stored than the night before. An alarm on "ten times more changed files than usual" is cheap, and a good early sign.

Now the attacker, who has the server and the backup password on it, tries to remove the old copies:

```text
$ restic forget --keep-last 1 --prune
...
Remove(<snapshot/0642ee78ff>) failed: unexpected HTTP response (403): 403 Forbidden
...
2 snapshots have been removed, running prune
...
Fatal: unexpected HTTP response (403): 403 Forbidden
$ restic snapshots --compact
0642ee78  2026-12-30 15:34:49  web-1          38.554 MiB
bb50399d  2026-12-30 15:34:51  web-1          38.554 MiB
5d36bf44  2026-12-30 15:35:03  web-1          38.554 MiB
```

The middle line says "have been removed". The list says all three are still there. Believe the list.

Old copies must go one day. Delete them from another machine with another login, and by age (`--keep-within 60d`), not by count. With "keep the last 7", an attacker makes seven new, useless copies and your own clean-up throws away the good ones. And look at the list before you run it: if the last good copy is older than 60 days, this rule deletes it too.

### Prove it with a restore

A backup is a hope until somebody has read it back. This test restores into an empty folder, compares each file with a list of checksums, and then asks a question about the **content**:

```bash
#!/usr/bin/env bash
# restore-test.sh SNAPSHOT: restores to an empty folder and proves the content
set -euo pipefail
snapshot=${1:?usage: restore-test.sh SNAPSHOT}
target=$(mktemp -d /var/tmp/restore-test.XXXXXX)
trap 'rm -rf -- "$target"' EXIT
start=$SECONDS

restic restore "$snapshot" --target "$target" --verify --quiet
cd "$target/srv/library"

sha256sum --check --quiet /root/library.sha256
expected=$(wc -l < /root/library.sha256)
found=$(find . -type f | wc -l)
(( found == expected )) || { echo "files: want $expected, got $found" >&2; exit 1; }

loans=$(tail -n +2 db/loans.csv | wc -l)
(( loans >= 20000 )) || { echo "only $loans loans" >&2; exit 1; }

echo "restore ok: snapshot $snapshot, $found files, $loans loans," \
  "$(du -sh . | cut -f1) in $(( SECONDS - start )) s"
```

Once with the good copy that the list belongs to, once with the last one:

```text
$ ./restore-test.sh bb50399d
Summary: Restored 45 files/dirs (38.554 MiB) in 0:00
restore ok: snapshot bb50399d, 41 files, 20001 loans, 39M in 1 s
$ ./restore-test.sh latest
...
./scans/card-040.dat: FAILED
sha256sum: WARNING: 40 computed checksums did NOT match
```

restic's own `--verify` was content both times, because the damaged files were restored exactly as they had been saved. Only the comparison with a list from **before** the damage noticed it. Make a new list with each backup, since good files change too, and keep the lists away from the server.

### How long will it take?

Do this sum before you need it. Suppose you have 40 TB, and the line to the backup store gives 800 Mbit/s in practice:

```text
40 TB = 320,000,000 Mbit
320,000,000 / 800 = 400,000 seconds = 111 hours = 4.6 days
```

That's copying alone, without finding clean machines, installing them and checking the data. If the company can live for two days without its systems, this design fails, although every backup is perfect. The fix is an order: which 2 TB come first?

## Pitfalls and interview traps

> [!TRAP]
> **A percentage with no "of what".** "98% patched" of the machines that the tool knows. Always ask for the total, where it comes from, and what's outside.

> [!TRAP]
> **"We patched the VPN box, so we're safe."** If the hole was used before, the attacker has sessions, passwords or a second way in. Patch, end all sessions, change the secrets on the box, and look for traces.

> [!TRAP]
> **Sync and replicas as a backup.** A synced folder copies the encrypted version within seconds. So does a database replica. Versions in the same account help, until somebody deletes them with the admin login.

> [!SENIOR]
> Say what you give up. A lock of 30 days also means that you can't delete a wrong or illegal copy for 30 days, and you pay for it. Fast patching means that some morning an update breaks the cash desks. A senior names that price, says who agreed to it, and keeps the way back ready.

## Interview questions

### Q1. You start in a company and nobody can tell you how many computers it has. How do you find out?

I collect lists that exist already and compare them, because each one is blind somewhere. Purchases show what was bought. Device management shows what's enrolled. The sign-in log shows what's used, private machines too. The endpoint product, the DHCP server and the cloud accounts each add some.

The value is in the differences. A device that logs in to our mail but isn't managed is a risk today. A device that's managed but was last seen in spring may be lost.

Then I make the number stay true: new machines are enrolled at purchase, and company data opens only for managed devices. That rule finds the forgotten ones very quickly, so I announce it well and switch it on in groups.

### Q2. What can device management do, and how do you handle private phones?

It can set rules such as a screen lock and encryption, install apps and updates, report the state, and lock or erase the device from a distance. The device must have been enrolled.

For private phones, I'd use the separate work area that iOS and Android offer. The company sees and manages the work apps and can erase those. It doesn't see private photos, messages or apps. I say that plainly, because people who fear for their photos don't enrol.

If somebody doesn't want any of it, they can use the browser with limits, or get a company phone.

It isn't malware detection, and it can't help with a device that never comes online. And its server can run things on every device, so I protect it like the central directory.

### Q3. A colleague calls: their laptop was stolen on a train an hour ago. What do you do?

First I ask three things: was it locked or open, what was on it, and was a paper with a password in the bag?

Then, within minutes, I end all sessions of that person and change their password, and send the lock or erase command. The command only works if the laptop goes online, so I don't count on it. I revoke what was stored there: SSH keys, access tokens, certificates.

The decisive question is encryption. If the device record shows that the disk was encrypted and the laptop was off or locked, the data is safe from a normal thief. If it was open or not encrypted, I handle it as a data leak, and the privacy people have to know today, because legal deadlines may run.

I write down the time of each step, and I watch the logins of the account for the next days.

### Q4. How fast should a company install security updates?

It depends on who can reach the hole and if it's being used.

For a system that faces the internet with a hole that's used in attacks, I'd say hours to three days. If there's no patch yet, I take it off the internet. For most other serious holes, 14 days is a common line, for example in the British Cyber Essentials scheme. The rest goes with the normal monthly round.

For laptops and browsers I let updates install by themselves, in waves over some days. That handles most of the volume without meetings.

I measure two things: how long until half of the machines have it, and how long the last ones take. Those last ones are usually the same machines each month, and each has a reason that somebody should own.

### Q5. The maker of your VPN box reports a hole that's already being used. A patch is out. What do you do in the first 24 hours?

I assume that we may have been attacked before the patch, and I do two jobs next to each other.

The first is closing the door. Is our version affected? If I can't patch in the next hours, I take the box offline or limit who can reach it, and tell the staff how they work today. Before I patch, I save the logs, the settings and what the maker recommends for an investigation, because an update can wipe traces.

The second is looking for the intruder. The maker and national agencies usually publish signs. I look for logins from strange places, new accounts on the box, changed settings, and connections from the box into our network.

After the patch, I end all sessions, because a stolen one survives the update. I change the secrets that were on it: local admins, the account it uses to ask the directory, certificates.

And the week after, I ask if this box must face the whole internet with its admin page.

### Q6. A machine in the hospital's laboratory runs an old Windows that can't be updated. The maker says it's certified like that. What now?

I accept that I can't patch it, and make the hole hard to reach and its loss survivable.

It goes into its own network segment. It may talk to the one server that takes its results, on one port, and to nothing else. No internet, no mail, nobody browses there. If data comes by USB stick, there's one clean way for that. Its login is local and used nowhere else.

I watch the segment. The machine does the same every day, so a new connection is a very clean alarm.

I keep an image of its disk and test that it starts.

Then the paper: a written exception with an owner, the reason, the measures, and a date. The purchase of the next machine gets a line in the contract about updates for its whole life.

### Q7. Explain the 3-2-1-1-0 rule.

Three copies of the data, on two different kinds of storage, one of them in another place. That's the old part, and it covers a dead disk, a fire and a mistake.

The newer part is about attackers. One copy can't be changed or deleted for a fixed time, or it isn't connected at all. And zero errors in the last restore test.

If the admin who runs production can also delete all copies, then a thief with that login can too. So this copy has its own login, best in another account with other people, and a lock that even an administrator can't shorten.

It's a rule of thumb, not a standard, and it says nothing about time. A copy that needs six days to come back can fulfil all five numbers and still be too slow. So I add two questions: how much data may we lose, measured in time (the recovery point, RPO), and how long may it take to come back (the recovery time, RTO)?

### Q8. We have database replicas, daily snapshots and a synced file share. Why do you still want backups?

Because those three share the fate of the original.

A replica repeats each change within moments, also a wrong delete or encrypted rows. A synced share does the same with files. They protect against a dead machine.

Snapshots hold an older state, but they usually lie in the same account or on the same storage system. Whoever has the admin login can delete them with one command, and attackers do that before they encrypt.

A backup is a copy that a mistake or a thief of today can't reach: another login, another place, a lock on deletion, and old enough versions.

I also ask what isn't covered at all. Often it's the directory with all users, the settings of firewalls, the build system, the data in cloud services that "somebody else" runs, and the keys for the encrypted backups.

### Q9. What is wrong with this backup design?

```text
02:00  each server copies its data to \\BACKUP01\daily (a network share)
       login: svc_backup, member of Domain Admins
03:00  BACKUP01 copies \daily to a bucket in the same cloud account
       keep: last 7 copies
Report: mail "backup finished" to it@example.com
Restore: "done in 2023, worked"
```

One login opens everything. `svc_backup` is a domain admin on each server, so any hacked server may give away the whole domain. And every server can write to the share, so ransomware on one of them encrypts the backups of all.

The second copy is in the same account. Whoever takes that account deletes both. Seven copies are one week, and an attacker can wait longer than that.

The report says that the job ended, not that the data is right. And if the mail stops coming, nobody notices.

I'd change it like this. The servers get a login that can only add their own data. The second copy goes to a separate account, locked for 30 days, with a few monthly copies kept longer. An alarm fires when no good message arrives and when the amount of changed data jumps. Each month one system is restored by a script, and once a year we practise the whole order.

### Q10. How do you prove that your backups work?

By restoring, regularly and by script. A green backup job only says that something was written.

A useful test has four parts. Restore into an empty, separate place. Compare the files with checksums that were made at the time of the backup. Start the thing: open the database and ask a question whose answer I know, such as "how many orders from yesterday?". And measure the time.

I do small automatic tests each week or month with changing systems, so that each important one has its turn. Once a year we do it for real: a new network, no help from the old one, and somebody who didn't build it follows the instructions. That finds what's missing: a licence server, or a password that was stored on the machine we're restoring.

The result goes into the report as "last proven restore: date, size, hours".

### Q11. Ransomware has hit most of your servers. The backups look good. In which order do you restore, and what do you avoid?

I don't start by restoring. If I put clean data into a network where the attacker still has a way in, they encrypt it again. So first: isolate, find out how and since when they were in, and choose a copy from before that, or clean it.

Then I build a small, separate, clean network. First comes what everything else needs: the directory for logins, DNS, time, and the management tools, on new machines, with new admin passwords. Then the systems in the order that the business agreed before: in a hospital the patient records, in a shop the orders.

Each system is checked before it's connected: new installation, updates, endpoint agent, known way of the attacker closed.

What I avoid: wiping machines before evidence is saved, restoring over the only encrypted copy, since something may be missing in the backup, and promising a time.

### Q12. You're responsible for updates on 2,000 laptops. Sales complains about restarts, and last month an update broke the printers. How do you run this?

I keep the speed and change the pain.

Waves by the calendar: about 5% on the first day, with people from every department and not only IT. If nothing bad shows after two days, 30%, and then all by day five. There's a stop button, and I know who may press it, also at the weekend. With somebody from the front office in it, the first wave would have found the printer problem.

For restarts, people get a choice within limits: "tonight, or pick a time within three days". After that it happens anyway. Sales gets a warning before it, and never in the middle of a presentation. Where updates without a restart exist, I use them.

For an urgent hole, the same waves run in hours. That's agreed before.

## Problem solving

### Problem 1: Design for a small accounting office

30 people, 30 laptops, one cloud office suite, one accounting program on a server in the office with 600 GB. One part-time IT person. "Can we have good backups for little money and little work?"

#### Solution

What must not be lost is the accounting data, the files and mail in the cloud suite, and the ability to log in.

- **Accounting server**: a nightly backup with a login that can only add, sent to a storage account at a provider, with a lock of 30 days, plus one copy a month that stays for a year. The first copy of 600 GB at 50 Mbit/s takes about 27 hours, so start it on a Friday evening. After that only changes travel.
- **A fast copy in the office** on a small storage box, for the normal accident.
- **Cloud suite**: the provider protects its machines, not against a deleted mailbox or a stolen admin login after the recycle bin is empty. A separate backup service with its own login covers that.
- **Laptops**: no backup. All files live in the cloud suite, and a broken laptop is replaced. Encryption and automatic updates are on.
- **Keys and the emergency list** (who to call, account numbers, the backup password) on paper in a safe outside the office.
- **Proof**: once a month a script restores yesterday's accounting database on a spare machine and counts the bookings. Once a year a second person does it from the paper, with a stopwatch.

One open point: if the office burns down, the accounting program needs a new server. Is there an installer and a licence, and how long would that take?

### Problem 2: Three holes, one evening

It's Thursday, 17:00. You have two people and can do about one thing tonight. Which first, and what happens with the others?

1. A web shop library: rated 9.8, no known use, only reachable inside the build system.
2. The firewall's admin page: rated 7.2, on the KEV list since today, reachable from the internet.
3. All laptops: browser update, rated 8.8, used in attacks. Browsers update themselves at the next start.

#### Solution

**Tonight: number 2.** The rating is the lowest, but it's reachable for everybody and used now. The first step takes minutes and isn't even the patch: close the admin page to the internet. Then save the logs, install the update, end sessions, and look for logins that aren't ours. If there are any, it's an incident and not a patch.

**Number 3 at the same time, with little work.** Send the staff two sentences: "Please close your browser completely and open it again today." The device management can force the restart tomorrow at noon. Then count versions, not messages.

**Number 1 next week, in the normal way.** 9.8 is the worst case that somebody can imagine for this library. Here a stranger can't reach it. It still gets a date, because a build system is a good second step for somebody who's already inside.

## Recap

- Compare two sources of devices. The difference is the work, and the total belongs below every percentage.
- Device management turns the inventory into a door: no company data for unmanaged machines. Protect its server like the directory.
- Disk encryption saves a lost laptop that's off or locked, if you can prove it was on and hold the keys.
- Patch by reach and use: internet and in use within hours to days, most serious ones in 14 days, the rest monthly, in waves.
- After a hole that was used: patch, end sessions, change secrets, search for traces.
- What can't be patched gets its own network, one allowed path, an owner and an end date.
- 3-2-1-1-0: one copy that your own admin can't delete, and zero errors in the last restore.
- A green backup job can save encrypted files. Watch how much changes.
- Prove it by restoring: checksums, a question about the content, and the time it took.
- Login systems come back first, into a clean network, and not before you know how the attacker came in.
