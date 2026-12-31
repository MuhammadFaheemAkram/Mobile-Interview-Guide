---
title: Forensics Basics
summary: "What to copy before it's gone, how a hash protects your copy, why file dates lie and how a timeline finds it out, what dies with a container, and when an engineer should stop and call somebody."
level: senior
tags: [forensics, evidence, timeline, containers, chain-of-custody]
checked: 2026-12-30
---

## Overview

A web server runs a script that nobody knows. `ls` gives its date, and the draft of the report is written in a minute:

```text
$ ls -l --time-style=long-iso /usr/local/bin/logrotate-helper
-rw------- 1 root root 30 2026-09-14 08:12 /usr/local/bin/logrotate-helper
```

"The attacker has been here since 14 September." That's 107 days, so perhaps every customer has to be told. Then a colleague asks for all the dates of the same file:

```text
$ stat /usr/local/bin/logrotate-helper
...
Modify: 2026-09-14 08:12:00.000000000 +0000
Change: 2026-12-30 15:32:49.428202543 +0000
 Birth: 2026-12-30 15:32:49.428158260 +0000
```

This file was put here today. Anybody can set the first date with one command. The other two come from the system itself. When the attacker arrived is still open, but the 107 days have nothing behind them.

**Digital forensics** is the careful work of finding out what happened from what's left behind: files, memory, logs, network records. It's careful in two ways. You don't destroy the traces while looking, and you can show later that nobody changed them.

Interviewers want to know if a strong engineer **ruins the evidence** in the first ten minutes, by restarting, cleaning, or deleting the pod. They also ask what you'd save first and how you'd build a timeline.

## How it works under the hood

### Begin with a question, and touch little

You can't look at everything, so write down what you must answer: how did they get in, since when, what did they reach, are they still here? Each piece of evidence should serve one of them.

Then three habits:

1. **Change as little as possible.** Every login, every command and every file you open leaves marks of your own.
2. **Copy first, look at the copy.** The original stays untouched.
3. **Write down what you did,** with the time. Then your own marks can be told from theirs.

And one warning: on a machine that somebody else controls, its programs may lie. `ps` can be replaced by one that hides a process. So use tools that you brought along, or look at the disk from outside.

### What disappears first

Evidence has different lifetimes. The old internet document RFC 3227 from 2002 gives the rule, and it still holds: collect what disappears first.

| Evidence | Lives until |
| --- | --- |
| Memory: processes, connections, keys | Power off or restart |
| Temporary files, `/tmp` in memory | Restart |
| Files in a container | The container is deleted |
| Disk | Overwritten |
| Logs in another system | Their storage time ends |

RFC 3227 puts logs on other systems after the disk, and it knows no containers. Today a log with short storage can be more urgent than a disk. A disk that's cut off can wait. If sign-in logs are kept for seven days, those of day one are deleted on day eight, whatever you do.

So while one person saves the machine, another **exports the logs**.

### An image and its hash

An **image** is a complete copy of a disk, bit for bit, with the empty areas too. A normal file copy takes only the files that you can see. In the empty areas lie parts of deleted files, and those are often the interesting ones.

A **hash** is a fingerprint of the whole copy. If one bit changes, the fingerprint is different. You calculate it while making the copy, write it down somewhere else, and check it again before each use.

What it proves: this copy is the same as on the day you wrote down the hash. What it doesn't prove: that the machine told the truth before, or that you copied the right disk. And if the hash lies next to the image in the same folder, someone who changes the image can change the hash, too. So it belongs in the case notes, best signed or mailed to the lawyer on the same day.

### Three dates and one truth

A Linux file has several times:

| Name | Changes when | Can be set by hand? |
| --- | --- | --- |
| Modify (mtime) | The content changes | Yes, with `touch` |
| Change (ctime) | Content, name, owner or rights change | Not directly |
| Access (atime) | The file is read, not always recorded | Yes |
| Birth | The file was created on this disk | Not directly |

"Not directly" doesn't mean impossible. An administrator can change the clock of the machine or write to the disk below the file system. That leaves other gaps, though. So a file whose content is older than its change time by months is a question. A software package also looks like that: the content was made in March, the installation was today.

A **timeline** puts all sources into one list, sorted by time. One log rarely explains anything. The web log says "upload", the disk says "new file twenty seconds later", the login log says nothing at all, and together that's a sentence.

Use **UTC** for everything, and compare the clock of each machine with a correct one before you copy.

### Who had it, and when

**Chain of custody** is the list that shows where a piece of evidence was at every moment: who took it, when, how, the hash, where it's stored, who got it next.

You need it if the case may end in a court, a dismissal or an insurance dispute. You don't know that on day one, so start at once. It costs a minute for each item.

```text
E-03  disk image web-02, 40 GB, sha256 9c41d0ae...
      taken   30 Dec 15:41 UTC  M. Lind, snapshot, read-only
      stored  evidence account, bucket case-14, nobody can delete
      given   31 Dec 09:10 UTC  copy to response firm (name), hash ok
```

### Containers and the cloud

In a cluster, the platform works against you. A strange container fails its health check, and a fresh one from the clean image takes its place. Everything works, and the evidence is gone.

```mermaid
flowchart TD
  A["Suspicious container"] --> B["Take it out of the traffic"]
  B --> C["Cut its network, keep it running"]
  C --> D["Save processes, files, logs"]
  D --> E["Snapshot the node disk"]
  E --> F["Then delete it"]
```

In Kubernetes there's a neat trick for the first box: change the pod's label that the Service and the ReplicaSet look for. The Service stops sending traffic to it, the ReplicaSet no longer counts it and starts a fresh one, and the strange pod keeps running for you.

Check its liveness probe, though. If that fails, the container is still restarted, and its processes and changed files are gone.

For a cloud server the steps are similar: protect it against deletion, take it out of the automatic scaling group, save memory if you can, take a snapshot of the disks, put a tag with the case number on it, move it to a closed network group. Two traps on AWS: a changed security group may not cut connections that are already open, and stopping an instance deletes its local instance store.

### When to call somebody

An engineer can save logs, snapshots and a container. Stop and call professionals when a court or the police may be involved, when a colleague is suspected, when it's a phone or an encrypted laptop, when you need to read memory, or when the machine is one of a kind.

A suspected colleague is a special case. Looking through a person's mailbox or laptop is restricted by privacy and labour law in many countries, even on company devices. Ask your lawyers before you open anything.

## In practice

The following is a real run: a web server in a container that accepts uploads by mistake. All "attack" files are harmless.

### Look from outside, with your own tools

A second container shares the process view of the first one. It brings its own `find` and `sha256sum`, and nothing gets installed on the suspect:

```bash
docker run --rm --pid=container:web --network none \
  --cap-add SYS_PTRACE debian:13 \
  sh -c 'for p in /proc/[0-9]*; do
    echo "${p#/proc/} $(readlink $p/exe)"; done'
```

```text
1 /usr/sbin/nginx
35 /usr/sbin/nginx
...
61 /tmp/.upd (deleted)
```

Process 61 runs from a file that no longer exists. Its owner deleted it after the start, so no search on the disk finds it. The program is still in memory, and as long as it runs you can copy it out from `/proc/61/exe`:

```text
$ sha256sum /proc/61/exe
0637e6d47579929cb72efa46f361861b319d62c62fe8a9d10731fd7655eb5936
```

In Kubernetes, `kubectl debug` with `--target` gives you a similar view from an extra container. Under strict pod security rules, it may not be allowed to read the processes of another user.

### Build the timeline

First collect the files that changed since a given minute, with both dates. `/proc/1/root` is the file system of the suspect, and `$1` is the start minute:

```bash
find /proc/1/root/etc /proc/1/root/usr /proc/1/root/tmp -xdev -newerct "$1" \
  -printf '%C@\t%T@\t%y\t%p\n' | sed 's|/proc/1/root||'
```

Then mix them with the web log. The script turns every time into UTC, and marks files that claim to be older than their change time:

```python
import re
import sys
from datetime import UTC, datetime

LINE = re.compile(r'(\S+) \S+ \S+ \[([^]]+)] "([^"]*)" (\d+)')
events = []

for row in open(sys.argv[1]):
    changed, modified, kind, path = row.rstrip("\n").split("\t", 3)
    when = datetime.fromtimestamp(float(changed), UTC)
    note = "folder" if kind == "d" else "file"
    if float(changed) - float(modified) > 60:
        old = datetime.fromtimestamp(float(modified), UTC)
        note += f", but says {old:%Y-%m-%d}"
    events.append((when, "disk", f"{path} ({note})"))

for row in open(sys.argv[2]):
    if m := LINE.match(row):
        when = datetime.strptime(m[2], "%d/%b/%Y:%H:%M:%S %z")
        events.append((when.astimezone(UTC), "web", f"{m[1]} {m[3]} {m[4]}"))
    else:
        print("not read:", row.rstrip(), file=sys.stderr)

for when, source, text in sorted(events):
    print(f"{when:%H:%M:%S}Z  {source:4}  {text}")
```

```text
15:32:21Z  web   172.20.0.4 GET /media/ HTTP/1.1 403
15:32:28Z  web   172.20.0.4 PUT /media/banner.sh HTTP/1.1 201
15:32:49Z  disk  /usr/local/bin/logrotate-helper (file, but says 2026-09-14)
15:33:02Z  disk  /etc/cron.d/logrotate-helper (file)
15:33:12Z  disk  /tmp (folder)
15:33:12Z  disk  /usr/share/nginx/html/media (folder)
...
```

Now it reads like a sentence. Somebody looked at `/media/` and uploaded a script. 21 seconds later, a file with a false date lay in a folder where it looks harmless, and then came a scheduled job. How an upload turned into rights to write there isn't in the list. That's the next question.

At 15:33:12 the folders `/tmp` and `/media` changed, and no new file is there. So something was probably **deleted** in both. The timeline points to files that no longer exist.

Lines that the program can't read go to the error output. In an investigation, silently dropped lines are dangerous.

### What is left when the container is gone

`docker diff` shows changed files while the container exists. In this run it listed the script and the scheduled job, but neither the upload nor the deleted program. After `docker rm -f`:

```text
$ docker logs web
Error response from daemon: No such container: web
```

| Trace | Stopped | Deleted |
| --- | --- | --- |
| Processes, `/proc/61/exe` | Gone | Gone |
| Changed files | There | Gone |
| Output (`docker logs`) | There | Gone |
| Logs sent elsewhere | There | There |

A saved archive isn't perfect either. `docker export` and `docker cp` keep only the modify date. In the archive, the helper script is from 14 September again, and the best clue is lost. So write the full list of dates **before** you export.

### Make an image and prove it

A small disk image as a stand-in for a real disk. Somebody deleted a note on it before we came:

```text
$ dd if=disk.img of=evidence-01.img bs=1M conv=fsync
$ sha256sum disk.img evidence-01.img
e26217f732fa...  disk.img
e26217f732fa...  evidence-01.img

$ grep -a -o "Send the 8,400[^,]*" work.img
Send the 8,400 to the new account before noon
```

The two fingerprints are equal, so the copy is complete. The deleted note is still in the empty area. `work.img` is a copy of the evidence: searching happens there. A copy of the visible files would have given only the guest list. On an SSD, deleted parts may be wiped by the drive itself soon after, so don't count on it.

Then one byte of a test copy is changed, one in almost 17 million:

```text
$ echo "e26217f7...  t.img" | sha256sum -c
t.img: FAILED
sha256sum: WARNING: 1 computed checksum did NOT match
```

> [!NOTE]
> **Coming from mobile or backend:** you do this with crash reports already. The report must be taken at the moment of the crash, matched to the exact build by its id, and read in the right time zone. Forensics adds one demand: somebody who doesn't trust you must be able to check it.

## Pitfalls and interview traps

> [!TRAP]
> **"I'd restart it and see if it comes back."** For a normal fault that's fine. Here it deletes memory, processes and temporary files, and the platform may delete the rest.

> [!TRAP]
> **Reading one date and drawing a conclusion.** The modify time can be set by anybody. Compare it with change time, birth time and an independent log.

> [!TRAP]
> **Working on the original "only to look".** Mounting a disk normally can already change it, and opening files can change dates. Mount only a copy, and read-only. On ext4 add `noload`, since even a read-only mount may write the journal back.

> [!SENIOR]
> Weigh evidence against damage, and say so. If a machine is sending customer data right now, cut it off even if that costs a trace. If the shop needs the server back in an hour, take a snapshot and rebuild. Write down what you gave up and who agreed.

## Interview questions

### Q1. A server has probably been broken into. What do you save, and in which order?

I collect first what disappears first. That's memory: running programs, open connections, logged-in users. If I have a tool ready, I take a full memory copy. If not, I save at least the process list with paths, the connections and the scheduled jobs, using my own tools.

Then temporary files, then the disk as an image or a cloud snapshot.

At the same time a second person exports logs from other systems, mainly those with a short storage time: login system, cloud, firewall. Some are kept for only a week.

Before all this, I decide about the network. If data is leaving or other machines are in danger, I cut it off first. The machine stays switched on.

Each item gets a hash, a time, my name and a storage place where nobody can delete it. I note my own commands too, so that my marks can be told from the attacker's.

### Q2. What's the difference between copying files and taking a disk image?

A file copy takes what the file system shows: the current files, often with new dates. An image copies every block of the disk, including empty areas and the file system's own tables.

The empty areas matter, since deleting a file usually removes only its entry. The content stays until something overwrites it. On an SSD it may be cleared soon by the drive, so it isn't guaranteed.

An image also keeps all dates, which I need for a timeline. And with one hash I can show that it's the same as the original.

The price is size and time. For a cloud server I take a snapshot, which comes close to an image, and for a fast first look I collect the important files, dates and logs. If a court may be involved, a specialist takes the full image.

### Q3. Why isn't the modify date of a file enough to say when an attacker arrived?

Because anybody who may write the file can set it to any value, with a single command. Attackers do that so that their file looks as old as its neighbours. It also has harmless causes: unpacking an archive or installing a package keeps the date from the build.

On Linux I compare it with the change time, which the system sets when content, name or rights change. If the content claims to be from September and the change time is this afternoon, the file came or was changed this afternoon. The birth time helps as well, where the file system stores it.

Then I look for an independent source: a web log with an upload, a login, a new process at that minute. One source can be false. Three that fit together are hard to fake.

Even the change time isn't absolute. An administrator can move the clock, so I check for jumps in the logs.

### Q4. What does a hash prove about a piece of evidence, and what doesn't it prove?

It proves that the data is the same as at the moment when the hash was calculated. One changed bit gives a completely different value. So I can hand a copy to someone else, and both of us can check that we have the same thing.

It doesn't prove who made the copy, when, or from which machine. It doesn't prove that the machine was honest before. A log that the attacker edited gets a perfect hash, too.

And it only helps if the hash itself is safe. If it lies in the same folder, whoever changes the image changes the hash as well. I write it into the case notes in another place, or let somebody outside sign it.

I'd use SHA-256. For old methods like MD5, people can build two different files with the same value.

### Q5. A pod in your cluster behaves strangely. The on-call person wants to delete it, since a new one will start. What do you say?

I'd say "not yet, two minutes". Deleting it removes the processes, the changed files and the container's own output. We'd have a clean pod, and no idea how the last one was infected, so the next one may be infected in the same way.

I change the label that the service and the controller look for. The service stops sending traffic to the pod, the controller starts a new one, users are fine, and the strange one stays. Then a network rule cuts it off, if our network plugin enforces such rules, also for open connections. Otherwise I isolate the node.

Then I save the process list with paths, the list of changed files with all dates, the logs, the exact image digest, and which secrets and service account it had. After that it can go.

If it's attacking others or sending data right now, I cut first, even if I lose something. And its credentials are changed in every case.

### Q6. How do you build a timeline of an incident?

I start with one fixed point that I trust, such as the alert, and collect every source around it: logins, web and proxy logs, new processes, changed files, cloud calls, tickets, chat.

Everything goes into one table: time in UTC, source, machine, account, what happened, where the raw line is. I check each machine's clock against a correct one, because a few minutes of difference put cause and effect in the wrong order.

Then I sort it and read it like a text. I look for gaps, for things that happen within the same seconds in different sources, and for the earliest sign.

Facts and guesses get different marks. "File created 15:32:49" is a fact. "By the uploaded script" is a guess until something supports it.

### Q7. What is wrong with these first steps on a hacked server?

```bash
ssh root@web-02
apt install -y rkhunter
rm -rf /tmp/.x
kill -9 4211
grep -r "evil" /var/log > /var/log/result.txt
reboot
```

Nearly every line destroys something. Logging in as root puts my own marks beside the attacker's, and my key or password into a machine that they control. Installing a package changes hundreds of files and dates, and may overwrite empty areas where deleted files lie.

The third line deletes the attacker's folder before anybody has looked at it. The fourth ends the process, and with it the program in memory and its connections. The fifth writes the result onto the evidence disk. And the reboot removes the rest of the memory and `/tmp`, if it lives there.

It also gives a false feeling: if they have a scheduled job, everything returns after the start.

Better: cut the network, keep it running, save memory and process details with tools from outside, take a snapshot, then investigate a copy.

### Q8. What do you do differently in the cloud than with a physical server?

A lot is easier. I can take a snapshot of a disk in minutes without touching the machine, and move the server behind a rule that blocks everything.

Other things are harder. Machines disappear by themselves: automatic scaling replaces an unhealthy one. So I first take it out of the group and protect it against deletion. Memory has to be collected from inside or with the provider's tools.

And the machine is often the smaller half. The important traces are in the control log: which role did the server have, which calls were made with it, from where? I export that early, because the standard history ends after some time, for example 90 days in AWS.

I keep evidence in a separate account with its own access, since the attacker may have rights in the normal one. And I revoke the server's role sessions, since stolen credentials keep working even when the machine is isolated.

### Q9. What is chain of custody, and when does an engineer need it?

It's a record that shows where a piece of evidence was at every moment: what it is, who took it, when and how, its hash, where it's stored, and each person who received it.

The aim is that a stranger can trust it. If the case goes to court, or a person loses their job because of it, the other side will ask: "How do we know that nobody changed this file in March?" A gap in the list makes the evidence weak.

As an engineer, I need it from the first item, because on the first day I can't know where the case ends. It takes a minute: a number, a sentence, a hash, my name, the time.

The evidence lies in a separate place where nobody can delete, and people work on copies. If it's already clear that police or a court are involved, I don't collect by myself. I secure the machine and wait for the specialists.

### Q10. HR asks you to look through an employee's laptop "quickly and quietly" because of a suspicion. What do you do?

I don't open it. I ask HR to bring in the lawyer, and I'm friendly about it, because it protects them too.

In many countries, privacy and labour law restrict what a company may look at, even on its own devices, and a works council or a data protection officer may have to agree. If I break that, the evidence may be useless, and the company has a second problem. And a quick look changes dates and makes it hard to prove later what was there before.

What I can do at once, if legal agrees: make sure that nothing gets lost. Keep logs that would expire, take the laptop when it's handed over in a normal way and lock it up without starting it, write down who had it.

The analysis is done by an outside specialist with a precise question, such as "were files from folder X copied to a USB stick in November?" It isn't a search through a private life.

### Q11. You need evidence, but the business needs the server back within an hour. How do you decide?

I look for the way that gives both. With a virtual server that's usually possible: memory if I have a tool ready, a snapshot in minutes, then a new server from a clean image next to it. The old one stays, cut off. The business gets a clean system, and I get the evidence.

If it's one physical machine without a spare, I ask what we need the evidence for. Is personal data possibly affected? Do we know the entry? Could it go to court or to the insurer? If yes, I save memory and processes, then the disk comes out and a new one goes in, since a disk is cheap.

If there's truly no time, I save what fits into ten minutes: processes, connections, changed files with dates, logs, scheduled jobs.

The decision belongs to the incident lead with the business owner. I say in one sentence what we'd lose: "without the disk, we won't be able to say which customers are affected."

### Q12. How would you prepare your systems so that an investigation is possible at all?

I'd ask for a normal server or service: if this were broken into last month, what could we still see? Then I'd close the gaps.

Logs leave the machine within seconds and go to a place where an administrator of that machine can't delete them. They cover logins, admin actions, new processes on important servers, outgoing connections and access to personal data. Storage time: longer than attackers usually stay unnoticed. Months, if we can afford it, and legal agrees.

All clocks are synchronised.

For containers, a prepared script that saves a pod before it's deleted. For cloud servers, a tested job that takes snapshots into an evidence account.

Then a small exercise: we put a harmless file on a test server, and a colleague has to tell us when, from where and with which account.

## Problem solving

### Problem 1: One of three clocks is wrong

You have three sources. The web server and the login system get their time from the network. The firewall's web page shows 14:05:00 when your phone says 14:01:00.

```text
firewall  10:12:40  outgoing connection web-02 to 203.0.113.24, 1.2 GB
web-02    10:08:55  GET /export?all=1 200, user amira
login     10:07:30  amira, login ok, 198.51.100.70, new device
```

Put them in the right order and write one sentence for the report. What don't you know?

#### Solution

The firewall runs four minutes **ahead**, so its 10:12:40 was really 10:08:40. The order is:

```text
10:07:30  login  amira from a new device, 198.51.100.70
10:08:40  firewall  web-02 to 203.0.113.24, 1.2 GB
10:08:55  web  export of everything as amira
```

Without the correction, the export looks like the cause of the transfer. With it, the firewall's line is 15 seconds **older** than the export. And a line that knows the amount is normally written when the connection ends. So the 1.2 GB are probably something else. Web servers often log a request at its end, too, so don't build on seconds.

**Report:** "At 10:07:30 UTC, the account amira was used from a new device, and at 10:08:55 it exported all data. The firewall recorded 1.2 GB from web-02 to an unknown address at about 10:08:40. We don't yet know if the two are connected."

**Not known:** was it Amira? When did the connection start? Has its clock been four minutes off all the time? And web-02 is now a suspect of its own: why does a web server open connections to the outside at all?

### Problem 2: The evidence that will be gone on Friday

It's Tuesday. An attacker may have used a service account since last Thursday. You have: container logs that are kept for 3 days, sign-in logs for 7 days, cloud management log for 90 days, one server that is still running with a strange process, and a disk snapshot from Sunday that is deleted after 5 days. You're two people. What do you do in the next hour?

#### Solution

Sort by when it disappears, not by what's most interesting.

1. **The container logs,** at once. Those of last Thursday and Friday are already gone, and Saturday's go today. Export everything that's there.
2. **The running process,** at the same moment, since it can end any time. The second person saves process details, the program from `/proc`, connections and, if there's a tool, memory. Then cut the server off and keep it running.
3. **The Sunday snapshot.** Make a copy or remove its automatic deletion. That's one command, and people forget it.
4. **The sign-in logs.** Last Thursday's are deleted on Thursday. Export today, not on Wednesday evening.
5. **The cloud log** has time. Export it this week into the evidence place, because the attacker may have rights to it.

Each export gets a hash, a time and a name.

And write the gap into the notes now: "No container logs exist for Thursday and Friday." If you discover that in week three, it looks as if somebody had deleted them. If the service account is still active, block it as soon as step 2 is done, or earlier if it moves.

## Recap

- Begin with the questions. Change little, copy first, write down what you did.
- Save what disappears first: memory, temporary files, container, disk. Export logs that expire at the same time.
- An image has deleted data and all dates. A file copy doesn't.
- A hash proves that a copy hasn't changed since you noted it. Keep the number somewhere else.
- Modify time can be set by anyone. Compare change time, birth time and an independent log.
- One timeline, in UTC, from several sources, with facts and guesses marked.
- Deleting a container deletes processes, files and its logs. Change the label, cut it off, save, then delete.
- Evidence list from item one: what, who, when, hash, where.
- Court, police, a suspected colleague: stop and call specialists and lawyers.
