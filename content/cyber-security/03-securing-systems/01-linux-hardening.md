---
title: Linux Hardening
summary: "How to close what a Linux server doesn't need, prove it with the settings that are really in force, and notice when somebody opens it again."
level: core
tags: [linux, ssh, sudo, hardening, auditd]
checked: 2026-12-30
---

## Overview

A pull request turns off password logins on all web servers. Two people approve it. The file on the server is right, and the syntax check is happy:

```text
$ tail -2 /etc/ssh/sshd_config
PasswordAuthentication no
PermitRootLogin no
$ sudo sshd -t && echo fine
fine
$ sudo sshd -T | grep -E '^(passwordauth|permitroot)'
permitrootlogin no
passwordauthentication yes
```

A password still opens the door. When the server was created, somebody's template said `ssh_pwauth: true`. So cloud-init, the program that sets up a new cloud server, wrote a small file of its own, `/etc/ssh/sshd_config.d/50-cloud-init.conf`, with `PasswordAuthentication yes`. SSH reads that folder first, and for most settings **the first value wins**. The careful line at the end came too late.

**Hardening** means removing what a machine doesn't need: open ports, ways to log in, rights, old software. What's left is smaller, so there is less to attack and less to watch. The second half of the job is the one that people skip: checking what's really in force, today and in three months.

Interviewers ask "you get a new server on the internet, what do you do?" to see if you have an order. Then they dig: how a small sudo rule becomes root, what SELinux adds to normal permissions, and how you keep 300 servers the same.

## How it works under the hood

### Think in four doors

| Question | Closed by |
| --- | --- |
| Who can reach it? | Firewall, no unneeded services, SSH only from inside |
| Who can log in? | Keys, no passwords, a named group of people |
| What can they do then? | Narrow sudo, file owners, limits for each service |
| Would we see it? | Logs that leave the machine, audit rules, a regular check |

An attacker rarely starts as root. Often it's a hole in a web app that gives the rights of the user `www-data`, or a stolen SSH key. Hardening decides how far the next step goes.

```mermaid
flowchart TD
  A["Stolen key or hole in the app"] --> B["A normal user on the server"]
  B -->|"loose sudo rule"| R["root"]
  B -->|"root runs a file this user can change"| R
  B -->|"old kernel"| R
  R --> C["Passwords, other servers, logs"]
```

### SSH: what is asked, and what is in force

The server program is `sshd`. In the version of December 2026, the plain defaults allow passwords and allow root with a key. Distributions change some of them, so don't argue from memory. Ask the program:

- `sshd -t` checks the syntax only.
- `sshd -T` prints the settings that result from all files together.
- `sshd -T -C user=export,host=x,addr=192.0.2.1` does it for one user. You need that when `Match` blocks give some users other settings.

Password login has **two** switches: `PasswordAuthentication` and `KbdInteractiveAuthentication`. The second is a question-and-answer method that often ends in the same password check. Turn off both.

Since OpenSSH 9.8, `sshd` also makes life slower for guessers: an address that fails gets a penalty time in which it's refused. Tools such as fail2ban, which read the log and block addresses, are less needed for SSH than they were.

### sudo: a right to one program can be a right to all

`sudo` runs a command as another user, usually root, and logs it. A rule names who, as whom, and which program. The question for each rule is: **can this program start another one, or write where it wants?**

Editors, pagers such as `less`, package managers, `tar`, `find` and script languages can. A rule for one of those is a rule for everything. The same goes for a script that the user can change, or a script in a folder that the user can change.

A `*` in the arguments is another classic hole, because in the original sudo it also matches spaces and `../`. Ubuntu 26.04 ships a rewrite, **sudo-rs**, as the default, and it refuses such rules:

```text
/etc/sudoers.d/deploy:2:29: wildcards are not allowed in command arguments
deploy ALL=(root) NOPASSWD: /usr/bin/less /var/log/shop/*
                            ^~~~~~~~~~~~~~~~~~~~~~~~~~~~~
```

With the version in Ubuntu 26.04, the refused rule is skipped and the others still work. So one step of a deploy job suddenly fails. Run the new `visudo -c` on your files before you upgrade the fleet: it ends with an error.

### Files that root runs

This is the quietest way to root. A timer or cron job of root starts a script. The script belongs to the user `deploy`, because that was handy for releases. Whoever becomes `deploy` writes one line into it and waits five minutes.

The rule: a file that root runs, **and each folder above it**, belongs to root, and nobody else can write there. The folder counts because the right to replace a file comes from the folder. The Files, Permissions and Disks topic in the DevOps track explains why.

Search for **setuid files** too: programs that run with the rights of their owner, whoever starts them. A normal system has one or two dozen. One that belongs to no package needs an explanation.

### AppArmor and SELinux in plain words

Normal permissions ask "which user is this?". They can't say "nginx may read web pages, but not the SSH keys", if the user could read both.

**Mandatory access control** adds a second question: "which program is this, and what is on its list?" Both checks must say yes, and even root's processes can be limited. Two systems do it:

| | AppArmor | SELinux |
| --- | --- | --- |
| Default on | Ubuntu, Debian | Red Hat family |
| Works with | A profile per program, with paths | Labels on processes and files |
| Learn mode | complain | permissive |
| Usual trouble | A path that's missing in the profile | A file with the wrong label |

When it refuses something, the program sees a plain "Permission denied" although the modes look right. The reason is in the kernel or audit log. For AppArmor it has this shape:

```text
audit: type=1400 audit(1798618331.412:91): apparmor="DENIED" operation="open"
  class="file" profile="/usr/sbin/shop-pdf" name="/etc/shadow" pid=4120
  comm="shop-pdf" requested_mask="r" denied_mask="r" fsuid=0 ouid=0
```

The PDF program, running as root, tried to open the file with the password hashes. Don't add that to the profile. Ask why it happened.

### auditd: who really did it

The normal log says that a program did something. The kernel's **audit system** can record who opened, changed or ran what. The daemon `auditd` writes it to disk. Its most useful field is **`auid`**, the user who logged in. It stays the same after `su` and `sudo`, so "root changed the file" becomes "root, who came in as deploy".

## In practice

### Turn off passwords without locking yourself out

Put your rules in a file that sorts before the others. Then compare what was in force before and after:

```bash
sudo sshd -T | sort > ~/before.txt
sudo tee /etc/ssh/sshd_config.d/10-hardening.conf > /dev/null <<'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
AllowGroups ssh-users
MaxAuthTries 3
X11Forwarding no
AllowAgentForwarding no
AllowTcpForwarding no
LogLevel VERBOSE
EOF
sudo sshd -t && sudo sshd -T | sort | diff ~/before.txt -
```

On Ubuntu 26.04 with the cloud file from above, the lines that matter were:

```text
< allowtcpforwarding yes
> allowtcpforwarding no
< passwordauthentication yes
> passwordauthentication no
< permitrootlogin prohibit-password
> permitrootlogin no
```

`diff` has nothing to say about `KbdInteractiveAuthentication`: Ubuntu had already set it to `no`. Before you load this:

1. Is your own user in `ssh-users`? If not, `AllowGroups` locks you out too.
2. Is this a jump host? People who pass through it need `AllowTcpForwarding yes`.
3. Keep your session open, run `sudo systemctl reload ssh` (the service is called `sshd` on Red Hat systems), and log in from a **second** window.

Then ask from outside, which is the only proof that counts:

```text
$ ssh -o PreferredAuthentications=none mira@web-1
mira@web-1: Permission denied (publickey).
```

The brackets list what the server still offers. Before the change they said `(publickey,password)`.

The log line of each login names the key's fingerprint, and `VERBOSE` adds the file and line where the key was found. So keep a list of which key belongs to whom.

### Read somebody's sudo rights

`sudo -l` shows your own rights, and root can ask for others with `sudo -l -U deploy`:

```text
User deploy may run the following commands on web-1:
    (root) NOPASSWD: /usr/bin/systemctl reload shop
    (root) NOPASSWD: /opt/shop/bin/rotate.sh
    (root) NOPASSWD: /usr/bin/less /var/log/shop/app.log
```

Go line by line:

- `systemctl reload shop` is narrow, if `deploy` can't change the unit file of `shop`.
- `rotate.sh` depends on who owns it. `namei -l /opt/shop/bin/rotate.sh` said `deploy`, for the file and two folders above it. That's full root.
- `less` can start a shell from inside. The fix isn't a cleverer rule. Give `deploy` the group that may read these logs, and delete the line.

### A baseline you can run every night

A **baseline** is the agreed state of a server, written so that a machine can check it. This script only reads. First the three small functions:

```bash
#!/usr/bin/env bash
# baseline.sh: only reads. Exit 0 = as agreed, 1 = something differs.
set -uo pipefail
(( EUID == 0 )) || { echo "run me as root" >&2; exit 2; }
fails=0

check() {                       # check NAME WANTED ACTUAL
  if [[ $3 == "$2" ]]; then
    printf 'ok    %s\n' "$1"
  else
    printf 'FAIL  %s: want "%s", got "%s"\n' "$1" "$2" "$3"
    fails=$((fails + 1))
  fi
}
ssh_is() {                      # what the server really uses
  check "ssh $1" "$2" "$(sshd -T | awk -v key="$1" '$1 == key {print $2}')"
}
only_root() {                   # root owns the file and each folder above it
  local path bad=""
  path=$(realpath -e "$1") || { check "only root writes $1" "" "missing"; return; }
  while :; do
    [[ -n $(find "$path" -maxdepth 0 -uid 0 ! -perm /022) ]] || bad+="$path "
    [[ $path == / ]] && break
    path=$(dirname "$path")
  done
  check "only root writes $1" "" "$bad"
}
```

Then the agreement itself, for one kind of server:

```bash
ssh_is passwordauthentication no
ssh_is kbdinteractiveauthentication no
ssh_is permitrootlogin no
check "accounts with uid 0" "root" "$(awk -F: '$3 == 0 {print $1}' /etc/passwd | xargs)"
check "open ports" "0.0.0.0:22" \
  "$(ss -Hltn | awk '$4 !~ /^(127\.|\[::1\])/ {print $4}' | sort -u | xargs)"
check "automatic updates" 'APT::Periodic::Unattended-Upgrade "1";' \
  "$(apt-config dump APT::Periodic::Unattended-Upgrade)"
check "waiting for a reboot" "no" "$([[ -e /run/reboot-required ]] && echo yes || echo no)"
only_root /etc/cron.d/shop
only_root /opt/shop/bin/rotate.sh
strangers=$(find / -xdev -type f -perm /6000 -print0 | while IFS= read -r -d '' file; do
  dpkg -S "$file" >/dev/null 2>&1 || printf '%s ' "$file"
done)
check "setuid/setgid without a package" "" "$strangers"

(( fails == 0 )) || { echo "$fails checks failed"; exit 1; }
```

On a server that had grown for a while (prepared for this page), without the lines that said `ok`:

```text
FAIL  ssh passwordauthentication: want "no", got "yes"
FAIL  ssh permitrootlogin: want "no", got "prohibit-password"
FAIL  open ports: want "0.0.0.0:22", got "0.0.0.0:22 0.0.0.0:9000"
FAIL  only root writes /opt/shop/bin/rotate.sh: want "",
      got "/opt/shop/bin/rotate.sh /opt/shop/bin /opt/shop "
FAIL  setuid/setgid without a package: want "", got "/usr/local/bin/oldtool "
5 checks failed
```

The long lines are wrapped here. After the clean-up it printed ten lines of `ok`. Set the wanted ports to your own truth: with IPv6 there's also a `[::]:22`.

Limits: `ss -lt` sees TCP only, `-xdev` stays on the root disk, `only_root` follows a link without asking who may change the link, and an attacker with root can lie to any program on the machine. So send the result to another system, and raise an alarm when a server **stops reporting**.

For real fleets, start from a published baseline such as the **CIS Benchmarks**, with a scanner such as OpenSCAP to check it. Your own script then covers what no benchmark knows, such as `rotate.sh`.

### Give a service less

A unit file can take away most of what a service never uses:

```ini
[Service]
User=shop
EnvironmentFile=/etc/shop/env
ExecStart=/opt/shop/bin/server
NoNewPrivileges=yes
CapabilityBoundingSet=
ProtectSystem=strict
StateDirectory=shop
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
SystemCallFilter=@system-service
```

`ProtectSystem=strict` makes nearly the whole disk read-only for it. `StateDirectory` gives back one folder, `/var/lib/shop`. The secrets file can stay at mode `600` for root, because systemd reads it before it starts the program as `shop`.

`systemd-analyze security --offline=true ./shop.service` rates a unit without starting it, and lower is better. With only the first three lines this one got 9.0, "UNSAFE". With all of them it got 3.5, "OK". The number counts settings, it doesn't prove safety. Add the lines in a test environment and use every function, because a filter that's too tight shows only when that code runs.

### Two audit rules that pay

```text
-a always,exit -F arch=b64 -F path=/etc/ssh/sshd_config -F perm=wa -F key=ssh-config
-a always,exit -F arch=b64 -F dir=/etc/ssh/sshd_config.d -F perm=wa -F key=ssh-config
```

They go into a file in `/etc/audit/rules.d/`. `wa` means writes and attribute changes. The short form `-w FILE -p wa` in older guides is deprecated and slower.

One event is several records with the same number. `ausearch -k ssh-config -i` translates them. Shortened:

```text
type=PROCTITLE ... : proctitle=tee /etc/ssh/sshd_config.d/00-tmp.conf
type=PATH ... : name=/etc/ssh/sshd_config.d/00-tmp.conf mode=file,644 nametype=CREATE
type=SYSCALL ... : syscall=openat success=yes auid=deploy uid=root comm=tee
  exe=/usr/bin/tee key=ssh-config
```

Somebody who logged in as `deploy` created a file as root that sorts before your hardening file.

## Pitfalls and interview traps

> [!TRAP]
> **Trusting the file.** The file is a wish. `sshd -T` shows the result, and `ssh -o PreferredAuthentications=none` from another machine shows what the server really offers.

> [!TRAP]
> **Adding a line at the end of `sshd_config`.** If the file ends with a `Match User export` block, your new line belongs to that block and counts for one user only. In a test, `PasswordAuthentication no` after such a block changed nothing for everybody else. The syntax check still said yes.

> [!TRAP]
> **"It's only a local bug."** A hole in a web app, a stolen key or a build job is already local. In 2026, several Linux kernel bugs that turn a normal user into root were used in real attacks. Installing the package isn't enough either: the old kernel runs until a reboot or a live patch.

> [!TRAP]
> **Old log searches after an upgrade.** Since OpenSSH 9.8, login lines come from `sshd-session`, not `sshd`. A rule that looks for `sshd[` finds nothing and stays quiet. On Debian 13 the commands `last` and `lastb` are gone too, so check the notes you'd use in an incident.

## Interview questions

### Q1. You get a fresh Linux server with a public address. What do you do in the first hour?

I first ask if it needs a public address at all. Often a load balancer should be public and the server not.

Then I go in this order. Updates, with automatic security updates switched on. Login: my key works, then no passwords, no root, and only a named group may use SSH. Network: a firewall that lets in only what the service needs, and SSH only from the company network or a jump host. Then I look at what listens with `ss -ltnup` and remove what nobody needs.

After that, the logs go to another system, because logs on a hacked machine can be deleted. And I check the result from outside: which ports answer, which login methods SSH offers.

All of this belongs in an image or in configuration code.

### Q2. The file sshd_config says "PasswordAuthentication no", but password logins still work. How can that be?

Most likely another file was read first. On many systems `sshd_config` begins with an `Include` of the folder `sshd_config.d`. For most settings, sshd takes the first value it finds. So a file there that says `yes`, for example one that cloud-init wrote, beats a `no` further down.

I run `sudo sshd -T` and look at the value that's in force. Then `grep -rn PasswordAuthentication /etc/ssh/` shows me who sets it. My fix is a file such as `10-hardening.conf`, which sorts before the others.

Three other reasons are possible. sshd wasn't reloaded. The line stands below a `Match` block and counts for one user only. Or it's the other method, keyboard-interactive, which has its own switch and also asks for a password.

At the end I test from another machine and look at the methods that the server offers.

### Q3. Why are SSH keys better than passwords, and what is still weak about them?

A password can be guessed, reused and typed into the wrong page. With a key, the server only knows the public half, and the login is a signature. There's nothing to guess and nothing useful to steal from the server.

The weak point moves to the laptop. A key file without a passphrase is as good as a password in a file. Keys also have no end date. After three years, `authorized_keys` has lines that nobody can explain.

So I want a passphrase or a hardware key, one key per person and device, and a list of whose key is whose. Agent forwarding stays off, because an administrator of the server in the middle can use the forwarded agent while the session is open.

For many servers, I'd move to SSH certificates. A central service checks the person's normal company login and signs a key that's good for a few hours.

### Q4. Should you move SSH to another port, and do you still need fail2ban?

Another port makes the log quieter, because simple robots only try 22. It stops nobody who scans all ports, so I don't count it as protection.

If passwords are off, guessing them is noise and not a danger. Newer OpenSSH versions also refuse an address for seconds up to minutes after failures. So for SSH I need fail2ban much less. For an old server that must keep passwords, it still helps.

What does help is not being reachable: SSH behind a VPN or an access proxy, or a cloud session service with no open port.

### Q5. How can a narrow sudo rule give somebody full root?

The rule names a program, and the program can do more than its name suggests.

Some can start a shell: editors, pagers such as `less`, `find`, package managers. Some can write any file: `tee`, `cp`, `tar`. If I can write any file as root, I can write a new sudo rule. Then there are scripts. If I may run `/opt/app/rotate.sh` as root and I can change the script or replace it in its folder, I have root. A `*` in the arguments is dangerous too, because in the original sudo it also matches spaces and `../`.

When I review a rule, I ask two questions: can this program start another one or write where the user wants, and who can change the file?

Often the best fix needs no sudo at all: group rights to read a log, or a small service that does one job. Where a rule stays, I give the full path and the exact arguments.

### Q6. What is wrong with this setup?

```text
/etc/cron.d/report:
  */10 * * * * root /srv/report/bin/collect.sh
$ namei -l /srv/report/bin/collect.sh
drwxr-xr-x root   root     /
drwxr-xr-x root   root     srv
drwxrwxr-x report www-data report
drwxr-xr-x root   root     bin
-rwxr-xr-x root   root     collect.sh
```

The script and its folder belong to root, so it looks fine. The problem is one level higher: `/srv/report` belongs to `report`, and the group `www-data` may write there.

Who can write in a folder can rename what's in it. So a hole in the web server is enough: move `bin` away, make a new `bin` with your own `collect.sh`, and wait ten minutes. Root runs it.

I'd fix it in two steps. The chain up to the script belongs to root and nobody else can write in it. And I ask why the job runs as root. A report usually needs its own user with read rights on the data.

To find others like it, I'd check each path in root's cron jobs, timers and unit files on all servers, including the folders above.

### Q7. What do AppArmor and SELinux add to normal file permissions?

Normal permissions look at the user, and root may do nearly everything.

AppArmor and SELinux add rules that the administrator sets for a **program**, and both checks have to pass. So nginx can be limited to its own files and ports, even if the user could reach more, and even if the process runs as root.

AppArmor works with a profile per program that lists paths. Ubuntu and Debian use it. SELinux puts a label on each process and file, and rules say which label may touch which. The Red Hat family uses it. It's finer and harder to learn.

The value shows after a break-in: the rules can stop a hacked web server process from reading keys or starting new programs. A refused try is usually a log line that I can alert on.

They don't help if the attacker only wants what the service may read anyway.

### Q8. An application fails on a Red Hat server, and a colleague fixes it with "setenforce 0". What do you say?

I say that we now know the cause, and that we should undo the fix. `setenforce 0` turns off the protection for all programs on this machine, and only until the next reboot.

Then I look at the denial: `ausearch -m AVC -ts recent`. It names the program, the file and both labels. Most often the file has the wrong label, for example because it was moved from a home folder. `restorecon` sets it back. If the app uses a new folder, I add a rule with `semanage fcontext` and then run `restorecon`. If it's a new port, there's `semanage port`.

If production is down and I need time, I make only this one program's domain permissive, for example with `semanage permissive -a httpd_t`. It then logs and doesn't block, and I have a ticket with a date.

Before I allow anything, I ask if the denial is right. Maybe the program shouldn't do that.

### Q9. What does auditd give you that normal logs don't, and what does it cost?

It records what the kernel saw: who opened, changed or ran something, whether the program wanted to log it or not. The best field is `auid`, the user of the original login. It survives `su` and `sudo`. So I can say which person was behind "root" at 08:12.

The cost is volume. A rule for each started program makes a lot of events on a busy server, and it takes CPU. When the disk is full, auditd stops recording or even stops the machine, depending on its settings.

I start small: changes to SSH and sudo files, to users and groups, to the audit rules themselves, and loading of kernel modules. Each rule gets a key, so that I can search for it.

And the events have to leave the server quickly. Someone with root can stop auditd. Then the last thing I have is the event of stopping it, if it was sent in time.

### Q10. A kernel bug lets any local user become root. The team says "we have no untrusted users, it can wait for the normal window". How do you decide?

I'd ask who can already run something there. On a web server it's anyone who finds a hole in the app. On a build server it's anyone who can open a pull request. In a container host it's each container, because they share the kernel. So "local" is usually one step away.

Then I sort. First: machines that run other people's code, and machines where a container or app faces the internet. If the bug is known to be used in attacks, I want these done in a few days. A single-purpose database server in a closed network can wait for the next window.

The fix needs a reboot, or live patching where we have it. So I count machines that run the new kernel with `uname -r`, not those that have the package installed.

If something can't reboot soon, I look for a workaround from the vendor, such as switching off a kernel module. And I write down who accepted the wait, until when.

### Q11. You take over 300 Linux servers, all set up by hand over eight years. How do you get to a common baseline?

I don't start by enforcing anything. I start by looking.

First, a list of the servers, their owner and their job, and a read-only check on all of them. That gives me facts: 40 allow passwords, 12 have no updates, 7 have an open port that nobody knows. I fix the dangerous and easy things first, in small groups.

Then I set one baseline for new servers, as an image or as configuration code. Old ones are replaced when their operating system ends anyway, because a rebuild is often cheaper than a repair.

For the rest, I turn on one setting at a time: report, tell the owners, enforce in test, then everywhere. Exceptions have an owner, a reason and an end date.

I'd show the management one number: servers that match the baseline, out of all servers we know. It should rise each month.

### Q12. The nightly check reports one new setuid file on one server, /usr/local/bin/sysup. It's 3 am. What do you do?

It could be a colleague's shortcut or somebody's way to stay root. I treat it as serious until I know, but I don't delete it. It's evidence.

From the central logs, not from the machine: who logged in around the time the file appeared, from where, and what ran with sudo? Is there a change ticket? Then I collect: owner, times and hash of the file, running processes, open connections, new users, keys and cron jobs. I compare the hash with other servers.

If I find a login that nobody can explain, I open an incident and cut the server off from the network, but leave it running, because memory is lost at power-off. If it serves customers and there are other servers, I take it out of the load balancer.

If a colleague did it, we find a clean way and remove it in the morning.

Then I ask how somebody could write there. The file is the second step. Root was the first.

## Problem solving

### Problem 1: Review a backup rule

A team wants a backup robot that logs in to each server as `backup` and copies `/etc` and `/srv`. They propose this:

```text
# /etc/sudoers.d/backup
backup ALL=(ALL) NOPASSWD: /usr/bin/tar *, /usr/bin/rsync *
# /etc/ssh/sshd_config.d/60-backup.conf
PasswordAuthentication yes
```

What can go wrong, and what would you build?

#### Solution

What can go wrong:

- `tar` and `rsync` with free arguments, as any user, can read and write every file and start other programs. The user `backup` is root under another name.
- The robot's login opens **all** servers. Whoever steals it from the backup server has the whole fleet.
- The second file turns passwords on again for everybody, if nothing that sorts before 60 says no.

What I'd build: turn the direction round. Each server runs its own backup and **sends** the data. Its login at the backup store can only add, not delete, and not read other servers' data.

If pulling must stay, then with a key and not a password, only from the backup server's address, and with a fixed command in `authorized_keys`:

```text
from="10.20.0.15",restrict,command="sudo /usr/local/sbin/send-backup" ssh-ed25519 AAAA...
```

`send-backup` belongs to root, takes no arguments, and is the only thing in the sudo rule. A stolen key can then make a backup, and nothing else.

## Recap

- Hardening removes what isn't needed: reach, logins, rights, old software. Then it checks what is left.
- `sshd -t` checks syntax, `sshd -T` shows what is in force, a try from outside proves it. The first value wins.
- Passwords in SSH have two switches. Turn off both, keep a session open, test in a second window.
- A sudo rule for a program that can start others or write anywhere is a rule for root.
- What root runs belongs to root, with all folders above it.
- AppArmor and SELinux ask what the program may do. Read the denial before you switch anything off.
- `auid` in the audit log names the person behind root. Logs must leave the machine.
- "Only local" is one web hole away. A kernel fix counts after the reboot.
- A baseline is a script or a benchmark that runs often and reports to another system, with exceptions that have an owner and an end.
