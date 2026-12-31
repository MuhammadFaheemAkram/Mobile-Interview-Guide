---
title: The Broken Server
summary: "Twelve troubleshooting rounds on one Linux server, played as in an interview: the symptom, what you type, what comes back, the cause, the fix, and how it stays fixed."
level: core
tags: [linux, troubleshooting, incidents, networking, interview-practice]
checked: 2026-12-27
---

## Overview

"The label service hangs. Parcels are waiting. Here is a shell." The candidate needs twenty seconds:

```text
$ sudo systemctl restart labels
$ curl -s -m 3 127.0.0.1:8000/health
ok
```

It works again. The interviewer nods and says: "Good. It hangs again tomorrow at the same time. What do you know now that you didn't know before?" Nothing. The process, its open connections and the line of code where it stood are gone.

This round exists in most DevOps and SRE interviews. You get a sick machine, or a person who plays one, and 20 to 45 minutes. The interviewer isn't waiting for a magic command. They want to see an order in your steps, hear what you expect before you press Enter, and notice whether you can tell a repair from a restart.

Below are twelve rounds. Each begins with the symptom as you'd hear it. Try it first: say what you'd type, then open the answer. I broke a test server with Ubuntu 26.04 in each of these ways, so the output is real. I only shortened it and changed names and addresses.

The Linux section of this track explains the basics: processes, disks, load, memory. Those pages have the classic cases, such as a full disk or an OOM kill. Here are the others.

## How to play a round

### Four questions before the first command

1. **Who sees it, and since when?** One user, one server or everybody. "Since the deploy" and "since midnight" are half of the answer.
2. **What changed?** A release, a config, a package update, a certificate, a colleague.
3. **Are users hurt right now?** Then take the server out of traffic or roll back first.
4. **What may I touch?** In an interview, ask it aloud. In production, know it.

### Then a loop, spoken aloud

```mermaid
flowchart TD
  A["Say what you expect"] --> B["Run one command that reads"]
  B --> C{"As expected?"}
  C -->|yes| D["Go one layer deeper"]
  C -->|no| E["That is the lead, follow it"]
  D --> A
  E --> F["Save evidence, fix, prove it"]
```

The first sentence is the one people forget. "I expect one process on port 8080" makes the next output useful, whatever it says. Without it, you scroll.

### The words of the error choose the tool

| You hear | Look at first |
| --- | --- |
| "Connection refused" | `ss -ltnp`: does anybody listen? |
| "It hangs", "timed out" | `ss -ltn` queues, then `strace -p` |
| "No such file", but it's there | The path from the process's view |
| "It worked by hand" | The environment that is different |
| "It's slow", always by the same time | A timeout, usually DNS |
| "CPU or memory is gone" | Sums per service, not per process |

> [!NOTE]
> **Coming from mobile or backend:** it's a crash report without a stack trace. You'd never "fix" that by restarting the app. You'd ask which version, which device, what was the last thing on the screen. The habit is the same, only the tools have shorter names.

## Interview questions

### Q1. The deploy was green, but the site still answers with the old version. Why?

*Interviewer: "We deployed 2.7.0 ten minutes ago. The script printed no error. `curl` still says 2.6.3."*

#### Answer

I expect one process behind port 8080, started ten minutes ago. I check both halves of that sentence.

```text
$ systemctl is-active shop
failed
$ journalctl -u shop | tail -20
...
OSError: [Errno 98] Address already in use
shop.service: Start request repeated too quickly.
$ sudo ss -ltnp 'sport = :8080'
LISTEN 0  5  0.0.0.0:8080  0.0.0.0:*  users:(("python3",pid=176,fd=3))
```

The service is dead, and somebody else answers. Who?

```text
$ ps -o user,pid,ppid,lstart,args -p 176
deploy   176     1 Sun Dec 27 06:35:49 2026 python3 /opt/shop.py
$ systemctl status 176
session-12.scope - Session 12 of User deploy
     Active: active (abandoned) since ...
```

Parent 1, and it belongs to no service, only to an old SSH session that is closed ("abandoned"). So a person started it by hand with `nohup`, probably during an old incident. It holds the port, so every new version crashes at start.

**Fix:** `sudo kill 176`, then `systemctl reset-failed shop` and `systemctl start shop`. I check the version, not only the status.

**So it stays fixed:** the deploy script trusted `systemctl start`, which returned 0, because the program did start and died a moment later. The script must ask the running service for its version and compare. And hand-started processes belong in `systemd-run`, where they have a name.

### Q2. A start script exists and is executable, but Linux says "No such file or directory". What's going on?

*Interviewer: "A colleague changed one line in the script. Now the service doesn't start. The file is there, look."*

```text
$ ls -l start.sh
-rwxr-xr-x 1 root root 36 Dec 27 06:36 start.sh
$ sudo systemctl start labels
(start.sh)[299]: Failed at step EXEC spawning /opt/start.sh:
  No such file or directory
```

#### Answer

The kernel reads the first line of a script to find its interpreter. "No such file" can mean the **interpreter**, not the script. So I look at that line with a tool that shows invisible characters:

```text
$ head -1 start.sh | od -c
0000000   #   !   /   b   i   n   /   b   a   s   h  \r  \n
```

There's a `\r` before the line end. The colleague edited it on Windows. Linux looks for a program with the name `/bin/bash\r`, and that doesn't exist. Bash itself says it more clearly: `/bin/bash^M: bad interpreter`.

**Fix:** `sed -i 's/\r$//' start.sh`.

I would not "fix" it with `bash start.sh`. That starts, and hides something worse:

```text
$ bash start.sh
start.sh: line 2: set: -: invalid option
starting
```

`set -e` became `set -e\r`, so the script runs on without its safety switch.

**So it stays fixed:** a `.gitattributes` with `*.sh text eol=lf`, and ShellCheck in the pipeline, which reports these characters.

The same message for a **binary** means that its loader is missing: a program built for glibc on an Alpine image, for example. `file` shows which one it wants.

### Q3. The CI server can't log in by SSH any more. The key hasn't changed. Where do you look?

*Interviewer: "Yesterday it worked. Nobody touched the key or the SSH configuration."*

```text
$ ssh deploy@web-1
deploy@web-1: Permission denied (publickey,password).
```

#### Answer

The client can't tell me why, on purpose: a server doesn't explain refusals to strangers. `ssh -v` shows only that the right key was offered and not accepted. The reason is in the log of the **server**:

```text
$ sudo journalctl -u 'ssh*' -n 20 | grep -i refused
sshd-session[478]: Authentication refused:
  bad ownership or modes for directory /home/deploy
```

SSH ignores `authorized_keys` if other people could have changed it. That includes the folders above. `namei -l` prints the chain:

```text
$ namei -l /home/deploy/.ssh/authorized_keys
drwxr-xr-x root   root     /
drwxr-xr-x root   root     home
drwxrwxr-x deploy www-data deploy
drwx------ deploy deploy   .ssh
-rw------- deploy deploy   authorized_keys
```

Somebody gave the home folder to the group `www-data` with write access, so that the web server could reach the release. Every member of that group could now replace `.ssh`.

**Fix:** `chmod g-w /home/deploy`. The login works at once, without a restart.

**So it stays fixed:** the release moves out of the home folder to `/srv/shop`, where the web group may read. I leave `StrictModes` on. Switching it off makes the message go away and keeps the hole.

I'd keep a second session open while I change anything about SSH, so that I can't lock myself out.

### Q4. You changed a value in the unit file, reloaded and restarted. The service still uses the old value. Why?

*Interviewer: "The database moved to `db-new`. The file is right, I checked it three times."*

#### Answer

I stop reading the file and ask systemd what it uses:

```text
$ systemctl show shop -p Environment
Environment=RELEASE=2.7.0-hotfix DB_HOST=db-old.example.com
$ systemctl show shop -p FragmentPath -p DropInPaths
FragmentPath=/etc/systemd/system/shop.service
DropInPaths=/etc/systemd/system/shop.service.d/override.conf
```

There's a second file. A **drop-in** is read after the unit and wins. `systemctl edit shop` creates it, and people forget it because it's in another folder. `systemctl cat` prints all parts in order:

```text
$ systemctl cat shop
# /etc/systemd/system/shop.service
...
Environment=DB_HOST=db-new.example.com
...
# /etc/systemd/system/shop.service.d/override.conf
[Service]
Environment=RELEASE=2.7.0-hotfix
Environment=DB_HOST=db-old.example.com
```

It's from a hotfix, at night, months ago.

**Fix:** move what is still needed into the real unit, remove the drop-in, `daemon-reload`, restart, and look at `systemctl show` again.

**So it stays fixed:** the tool that manages the servers owns the complete folder `shop.service.d` and removes what it doesn't know. `systemd-delta --type=extended` lists such overrides on a machine, which makes a good weekly check.

A second suspect is `EnvironmentFile=`: values from that file win over `Environment=`, and `show -p Environment` doesn't print them. `systemctl show shop -p EnvironmentFiles` names the file.

If both were empty, I'd compare with the running process: `sudo cat /proc/PID/environ | tr '\0' '\n'`. A program keeps the environment from its start.

### Q5. A backup line works in the terminal and never produces a file from cron. What is different?

*Interviewer: "I copied it from my shell history. Cron runs, I can see it in the log."*

```text
15 3 * * * root tar -czf /backups/site-$(date +%F).tgz /srv/shop && echo done
```

#### Answer

My first idea is the environment, such as a short `PATH`. But I look at what cron really executed before I guess:

```text
$ journalctl -u cron | tail
...
CRON[526]: (root) CMD (tar -czf /backups/site-$(date +)
CRON[524]: (CRON) info (No MTA installed, discarding output)
```

The command ends at `date +`. In a crontab, a **percent sign** has a special meaning: the first one ends the command, and the rest is given to it as input. So the shell received half a line. If I give bash that half by hand, it says this:

```text
bash: -c: line 2: unexpected EOF while looking for matching `)'
```

The second log line explains the silence. Cron wanted to mail the error, and this server has no mail program.

**Fix:** write `\%` in the crontab. And send the output somewhere:

```text
15 3 * * * root tar -czf /backups/site-$(date +\%F).tgz /srv/shop 2>&1 | logger -t site
```

Now `journalctl -t site` shows what `tar` had to say.

**So it stays fixed:** the crontab calls a script and contains no logic. Then I can run exactly the same thing by hand. Better still, a systemd timer. And something must complain when no new backup has arrived for a day.

### Q6. The application says a template doesn't exist. You can open the file. Who is right?

*Interviewer: "Receipts fail since the last deploy. The template is there, I just printed it."*

```text
FileNotFoundError(2, 'No such file or directory')
$ cat /srv/shop/templates/receipt.txt
Dear {name}
```

#### Answer

Both are right, so they look at different places. The code opens `templates/receipt.txt`, a **relative** path. It starts at the working folder of the process, so I ask the process:

```text
$ PID=$(systemctl show -P MainPID mailer)
$ sudo strace -f -e trace=openat -p $PID
openat(AT_FDCWD, "templates/receipt.txt", O_RDONLY|O_CLOEXEC)
  = -1 ENOENT (No such file or directory)
$ sudo ls -l /proc/$PID/cwd
lrwxrwxrwx 1 root root 0 Dec 27 06:36 /proc/328/cwd -> /srv/shop (deleted)
```

`(deleted)` is the answer. The deploy removed the folder `/srv/shop` and put a new one with the same name there. A folder is an inode, not a name. The old process still stands in the old one, which is empty now. `ls -di` shows two different inode numbers for "the same" path.

**Fix:** restart the service. This time that's the real repair, and I can say why.

**So it stays fixed:** the deploy must restart the service whenever it replaces the folder, and check one receipt afterwards. New releases go into their own folder, and a link points to the current one. The code builds absolute paths from a setting or from its own location.

The same idea explains a config file that is bind-mounted into a container: an editor that saves by renaming makes a new inode, and the container keeps the old one.

### Q7. DNS returns the right address, but the application connects to the old one. How can that be?

*Interviewer: "The payment provider moved last week. `dig` is right on this server. All other servers are fine."*

#### Answer

`dig` asks a DNS server directly. Applications don't do that. They ask the C library, which follows `/etc/nsswitch.conf`. So I use a tool that asks the same way:

```text
$ dig +short payments.example.com
198.51.100.20
$ getent hosts payments.example.com
203.0.113.17    payments.example.com
$ grep hosts: /etc/nsswitch.conf
hosts:          files dns
```

`files` comes before `dns`, and `files` is `/etc/hosts`:

```text
$ grep -n payments /etc/hosts
3:203.0.113.17 payments.example.com   # test, remove after migration
```

Somebody pinned a test address during the migration and never removed the line.

**Fix:** delete the line. The next lookup is right. A program that resolved the name once at start needs a restart. Old JVM settings and connection pools do this.

To prove the new address before I touch the file, I'd use `curl --resolve payments.example.com:443:198.51.100.20 https://payments.example.com/`. It tests one address for one call and leaves nothing behind. That's also the better way to test a migration.

**So it stays fixed:** `/etc/hosts` is written by the configuration tool, so a manual line disappears at the next run.

One trap: where `/etc/resolv.conf` points to 127.0.0.53, `dig` asks systemd-resolved, and that reads `/etc/hosts` too. Then `dig` shows the pinned address as well. Ask a real DNS server to see the difference: `dig @10.30.0.2 payments.example.com`.

If `getent` had been right too, I'd look for a proxy variable, or a cache inside the application.

### Q8. Every outgoing call from one server takes exactly five seconds longer. Where do the seconds go?

*Interviewer: "The stock API answers in milliseconds from everywhere else. Here it takes five seconds. Always."*

#### Answer

"Always five" isn't load. It's somebody's timeout. I let `curl` split the time:

```text
$ curl -s -o /dev/null -w 'dns %{time_namelookup} connect %{time_connect}
  total %{time_total}\n' http://stock.example.com:8080/
dns 5.004826 connect 5.004944
  total 5.005964
```

Everything is in the name lookup. Then the list of DNS servers, each asked alone. (If the file shows only 127.0.0.53, `resolvectl status` has the real list.)

```text
$ cat /etc/resolv.conf
nameserver 10.30.0.2
nameserver 10.30.0.3
$ dig +short +time=2 +tries=1 @10.30.0.2 stock.example.com
;; communications error to 10.30.0.2#53: timed out
$ dig +short @10.30.0.3 stock.example.com
10.30.0.40
```

The first server is dead. The C library asks the first one, waits 5 seconds, then asks the second. It keeps no memory of that, so **every** lookup pays again. In `strace` it's one line: `poll(..., 5000) = 0 (Timeout)`.

**Fix:** put the living server first. In the test, the lookup went from 5.0 to 0.0004 seconds. If I can't remove the dead one yet, `options timeout:1` reduces the damage to one second.

I change it where the file is generated: DHCP, netplan or systemd-resolved. An edit in the file itself is often overwritten.

**So it stays fixed:** monitor each DNS server on its own. A lookup that works "in the end" hides the dead one. A small cache on the machine also helps, because it remembers answers and which server is alive.

### Q9. The process runs and the port is open, but every request hangs. What do you do before you restart it?

*Interviewer: "The label service. `systemctl` says active. Even the health check times out."*

#### Answer

A restart will probably help, so I first take what it would destroy. That costs a minute. If parcels are waiting, a second server takes the traffic meanwhile.

```text
$ ss -ltn 'sport = :8000'
State  Recv-Q Send-Q Local Address:Port
LISTEN 6      5            0.0.0.0:8000
```

For a listening socket, `Recv-Q` is the number of connections that wait to be accepted, and `Send-Q` is the size of that queue. It's full. The kernel completes connections, and the program doesn't collect them. So what is it doing?

```text
$ ps -o pid,stat,pcpu,wchan:14,args -p 575
  575 Ss    0.5 wait_woken     /usr/bin/python3 /opt/labels.py
$ sudo timeout 3 strace -p 575
recvfrom(5,
$ sudo ss -tnp | grep 'pid=575,fd=5'
ESTAB 0 0 10.30.0.12:38452  10.30.0.31:9100  users:(("python3",pid=575,fd=5))
```

It uses no CPU. It waits for an answer on file descriptor 5, and that's a connection to the label printer. The printer accepted and then said nothing. The code has no timeout, and the server handles one request at a time. So one silent printer stops everything, the health check included.

**Fix now:** restart, after saving these lines. **Real fix:** a timeout of two seconds on the printer call, and requests in parallel. With both changes, the health check answered in under a millisecond while a label request failed after two seconds.

> [!SENIOR]
> Name the class, not only the bug: a call without a timeout gives another machine the right to stop yours. I'd search the code for all calls without one, and alert on the accept queue or on waiting requests. "Process is up" was true during the entire outage.

### Q10. After some seconds of heavy load, calls fail with "Cannot assign requested address". What has run out?

*Interviewer: "The import job calls our stock service for each product. It always dies near product 28,000. A minute later it works again."*

#### Answer

Each outgoing connection needs a free local port. The combination of my address, my port, their address and their port must be unique. So towards **one** target I have only as many connections as I have local ports:

```text
$ sysctl net.ipv4.ip_local_port_range
net.ipv4.ip_local_port_range = 32768  60999
```

That's 28,232 ports. The test job died after exactly 28,232 requests in 14 seconds. Now where are they?

```text
$ ss -s | grep TCP:
TCP:   28514 (estab 0, closed 28514, orphaned 0, timewait 28232)
$ ss -tan state time-wait | awk 'NR>1 {print $4}' | sort | uniq -c
  28232 10.30.0.44:7000
```

No connection is in use. All are in `TIME-WAIT`: the side that closes first keeps the pair reserved for 60 seconds, so that late packets can't disturb a new connection. Calls to other targets still work, which fits. The job opens a new connection for every product.

**Fix:** reuse connections. One HTTP client with a pool for the complete job, not one per call. It's also faster, because the handshakes disappear. In a repeat of the test, the version with one connection made 40,000 calls without an error and left a single port in `TIME-WAIT`.

A wider port range gives you twice the time until the same failure. `net.ipv4.tcp_tw_reuse=1` lets new outgoing connections take over such a port after a second. I'd use either one only as first aid.

**So it stays fixed:** a graph of `TIME-WAIT` per target, and a load test that runs longer than a minute. This bug is invisible in a test with 1,000 products. It can also hide in a test against `localhost`, because Linux by default reuses such ports early for local connections.

> [!SENIOR]
> The same limit exists where many machines share one address: a NAT gateway or a proxy in front of one backend. Then no single server looks bad. The answer is again fewer connections, or more addresses on either side.

### Q11. The CPUs are almost 60% busy, but no process in top uses more than 5%. Who is it?

*Interviewer: "This server has been busier since yesterday. Nothing in `top` explains it."*

```text
%Cpu(s): 27.1 us, 31.2 sy,  0.0 ni, 41.7 id
    PID USER      %CPU  %MEM     TIME+ COMMAND
    237 root       5.0   0.0   0:00.49 queue-w+
      1 root       0.0   0.1   0:00.20 systemd
```

#### Answer

`top` shows processes that are alive when it looks. Work done by processes that live for some milliseconds is in the total and in no line. The high `sy` fits: starting processes is work for the kernel. I count births:

```text
$ grep ^processes /proc/stat; sleep 1; grep ^processes /proc/stat
processes 460321
processes 461552
```

About 1,200 new processes in one second. I need the parent. I take a hundred quick looks and count who has children. What shows up in all hundred is a normal, long-lived process, so I leave it out. The columns are: how often seen, PID of the parent, name of the child.

```text
$ for i in $(seq 100); do ps -eo ppid=,comm=; done | sort | uniq -c |
    sort -rn | awk '$1 < 95'
     82     237 queue-watch.sh
      2   14756 wc
      2   14756 grep
```

And systemd has known it all the time, because a cgroup also counts the dead children:

```text
$ systemctl status queue-watch
     Active: active (running) since ... 07:14:17 UTC; 11s ago
        CPU: 23.445s
```

23 seconds of CPU in 11 seconds: two complete cores of the four, so nearly all of the load. The script counts files with `ls | grep | wc` in a `while true` loop, and somebody forgot the `sleep`.

**Fix:** stop it, add the pause, or make it a timer that runs each 15 seconds.

**So it stays fixed:** graphs per service from the cgroup, not per process. `CPUQuota=10%` for all small helpers, so that a helper can never cost a complete core. If the bcc tools are installed, `execsnoop` prints each new process with its parent.

### Q12. Two gigabytes of memory have disappeared, and the sum of all processes doesn't show them. Where are they?

*Interviewer: "The server was upgraded to Debian 13 last week. Since then memory shrinks every day until something is killed."*

#### Answer

I compare the kernel's view with the sum of the processes:

```text
$ free -m
               total        used        free      shared  buff/cache   available
Mem:           16087        4158        2071        2108       12295       11928
$ ps -eo rss= | awk '{s+=$1} END {print s/1024 " MB"}'
2326.64 MB
```

The processes explain only a bit more than half of the 4,158 MB. And `shared` is 2,108 MB. It was 60 before. `shared` counts memory that belongs to no single process: shared memory segments and **tmpfs**, a filesystem that lives in memory.

```text
$ df -h -t tmpfs
Filesystem      Size  Used Avail Use% Mounted on
...
tmpfs           7.9G  2.0G  6.0G  25% /tmp
$ du -sh /tmp/*
2.0G    /tmp/pdf
```

`/tmp` is in memory. That is systemd's default, and Debian uses it since version 13, with up to half of the memory. The PDF service leaves its work files there. On the old disk nobody noticed. Now each file takes memory, and the kernel can't drop it like cache. It could only swap it out.

**Fix:** delete old files in `/tmp/pdf` after a look at who uses them. The memory comes back at once.

**So it stays fixed:** large work files go to a folder on disk. With `PrivateTmp=yes`, the service gets its own `/tmp`, which systemd removes when the service stops. A smaller limit with `systemctl edit tmp.mount` turns a memory problem into a clear "No space left". `systemctl mask tmp.mount` and a reboot bring the old behaviour back.

> [!SENIOR]
> The kill at the end hits an innocent process, because the guilty files have no process. If memory goes and no process grows, look at `Shmem` in `/proc/meminfo` before you hunt for a leak. And read the release notes of an upgrade for changed defaults: this one is in there.

## Pitfalls and interview traps

> [!TRAP]
> **Restarting first.** It ends the outage and the investigation. Take one minute for `ss`, `ps`, `strace` and the log, or say aloud that you give up the evidence because users wait.

> [!TRAP]
> **Reading the file and not the process.** What's on disk is what somebody wanted. `systemctl show`, `/proc/PID/environ`, `/proc/PID/cwd` and `ss` tell you what is running.

> [!TRAP]
> **Testing with a tool that takes another way.** `dig` doesn't read `/etc/hosts`, your shell isn't cron, and root passes checks that the service user doesn't. Test as the same user, with the same lookup.

> [!TRAP]
> **Going silent.** Three minutes without a word look like panic, also when you're right. One sentence before each command is enough: "I expect X, because Y."

> [!TRAP]
> **Stopping at the fix.** The last question of each round is "how do you make sure it doesn't come back?" Have a sentence ready: a check in the deploy, a limit, or an alert.

## Recap

- Ask who, since when and what changed. Then say what you expect before each command.
- "Address already in use" after a green deploy: an old process still answers. Compare the version.
- "No such file" for a file that exists: the interpreter, the working folder or the loader is missing.
- SSH refusals are explained only in the server's log. Folder rights above the key count too.
- Ask systemd and `/proc` what is really used. Drop-ins win over the unit file.
- In a crontab, `%` ends the command. Write `\%`, or call a script.
- `dig` isn't what applications use. `getent` is.
- A delay that is always the same is a timeout. Five seconds usually means DNS.
- An open port proves only that the kernel listens. A full `Recv-Q` means that the program doesn't.
- Load that belongs to no process: short-lived children for CPU, tmpfs for memory.
