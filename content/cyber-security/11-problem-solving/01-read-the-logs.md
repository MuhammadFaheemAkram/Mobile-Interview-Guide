---
title: Read the Logs
summary: "Twelve short extracts from SSH, web, DNS, CloudTrail, Windows, mail, proxy, sudo, VPN, Kubernetes, sign-ins and backups. For each: what happened, how sure you can be, and the next two steps."
level: core
tags: [logs, detection, triage, puzzles, interview-practice]
checked: 2026-12-30
---

## Overview

At 03:20 an analyst blocks an address on the firewall. This line is the reason:

```text
Dec 29 03:12:41 web01 sshd-session[116]: Accepted publickey for deploy
from 198.51.100.20 port 55422 ssh2: ED25519 SHA256:/7eNWyccFqRwXxhwTmKs6KCui...
```

A login in the middle of the night, from an address nobody had seen before. In the morning, no team can deploy. The address belonged to the new build runner, which had started work that night.

The answer was at the end of the same line. `SHA256:...` is the fingerprint of the key, and it was the pipeline's own key. That alone doesn't prove innocence, because keys get stolen. But it changes the first step from "block it" to "ask who moved the runner".

The log round in an interview works like this. You get 5 to 15 lines and the question "what do you see?". It's a very common practical test for analysts, incident responders and security engineers, and it needs no lab.

Interviewers listen for four things: what the lines **say**, what you **conclude** from them, how **sure** you are, and what you'd do **next**. Many candidates know the format and still fail, because they call everything an attack. At least three of the twelve extracts below are harmless.

Decide on your answer before you open mine.

## How to read an extract

### Five questions, in this order

```mermaid
flowchart TD
  A["Who acts, on what, from where?"] --> B["Which lines succeeded?"]
  B --> C["Which line does not fit the others?"]
  C --> D["What harmless story explains all of it?"]
  D --> E["Which one fact would decide it?"]
```

The second question saves the most time. A thousand refused attempts are weather. One success after them is an incident.

The fourth one separates seniors from beginners. If you can't think of a harmless story, you haven't understood the system yet. If you have one, say what would prove or disprove it.

### An answer in four parts

1. **What happened**, in one or two sentences, using only what the lines show.
2. **How sure**, with the reason. "Certain", "very likely", "can't tell from this".
3. **The innocent explanation**, even if you don't believe it.
4. **The next two steps**: the one that limits damage or decides the question, then the one that finds the extent.

> [!SENIOR]
> Separate the fact from the conclusion out loud. "The key was used from a second address" is a fact. "The key was stolen" is a conclusion. When you're wrong later, and sometimes you will be, everybody can see which part to correct.

### What each source can't tell you

| Source | It shows | It doesn't show |
| --- | --- | --- |
| SSH, VPN, sign-ins | The account and the address | The person |
| Web and proxy | Request, status, size | What was in the encrypted part |
| DNS | Which name was asked for | Which program asked |
| CloudTrail | Changes and other management calls | Object reads, unless switched on |

Check the clock before you compare two sources. CloudTrail writes UTC. A Linux text log often uses the server's own zone. Squid, a web proxy, writes seconds since 1970. Many wrong timelines come from one hour of difference.

> [!NOTE]
> **Coming from mobile or backend:** you already do this with crash reports. The top line is rarely the cause, one odd line explains the rest, and "works as designed" is a valid result. The new part is that somebody may have wanted you to read it wrongly.

The extracts are shortened. `...` marks a cut, long lines are broken, and dates and host names are left out where they're all the same. Addresses are documentation addresses, so don't look for their owners.

## Interview questions

### Q1. This is the SSH log of a server that is reachable from the internet. Is this the usual background noise?

```text
02:35:40 sshd-session[61]: Failed password for root from 203.0.113.77 ...
02:35:50 sshd-session[64]: Invalid user admin from 203.0.113.77 port 49826
02:35:50 sshd-session[64]: Failed password for invalid user admin from 203.0.113.77 ...
02:35:59 sshd-session[66]: Failed password for mira from 203.0.113.77 ...
02:36:09 sshd-session[69]: Failed password for invalid user oracle from 203.0.113.77 ...
02:36:18 sshd-session[71]: Failed password for tomasz from 203.0.113.77 ...
02:36:26 sshd-session[74]: Accepted password for tomasz from 203.0.113.77 ...
02:36:26 sshd-session[74]: pam_unix(sshd:session): session opened for user tomasz...
02:36:26 sshd-session[87]: Disconnected from user tomasz 203.0.113.77 port 34884
```

#### Answer

**What happened:** one address tried five account names, and the second attempt for `tomasz` worked. The session ended in the same second. That looks like a program that tests a password and leaves. Somebody may come back later to use it.

**How sure:** very. A person who mistypes a password doesn't try `root`, `admin` and `oracle` first.

**The innocent explanation:** a password audit that somebody ordered, or a broken script with a list of accounts. I'd ask, but I wouldn't wait for the reply.

**Next:** first, lock the account for passwords and keys, end its sessions and look for any later login as `tomasz`, from any address, on any server. Then check what changed since 02:36: new SSH keys in `authorized_keys`, scheduled jobs, new users, use of `sudo`.

Two details show experience. The log says `invalid user` for `admin` and `oracle`, but not for `mira`, so I know which accounts exist. And the program is called `sshd-session` since OpenSSH 9.8. A search for `sshd[` finds none of these lines.

Afterwards: no passwords on this server, keys only.

### Q2. A scanner asked your web server for secrets and got 200 five times. How bad is it?

```text
203.0.113.77 ... "GET /.env HTTP/1.1" 200 1203 "-" "Mozilla/5.0 (X11; ..."
203.0.113.77 ... "GET /.git/config HTTP/1.1" 200 1203 "-" "Mozilla/5.0 (X11; ..."
203.0.113.77 ... "GET /wp-login.php HTTP/1.1" 200 1203 "-" "Mozilla/5.0 (X11; ..."
203.0.113.77 ... "GET /backup.zip HTTP/1.1" 200 1203 "-" "Mozilla/5.0 (X11; ..."
203.0.113.77 ... "GET /api/users HTTP/1.1" 401 180 "-" "Mozilla/5.0 (X11; ..."
203.0.113.77 ... "GET /admin HTTP/1.1" 200 1203 "-" "Mozilla/5.0 (X11; ..."
203.0.113.77 ... "POST /login.php HTTP/1.1" 405 158 "-" "Mozilla/5.0 (X11; ..."
```

#### Answer

**What happened:** most likely nothing was lost. Look at the number after the status. An environment file, a Git configuration and a zip archive all have exactly 1,203 bytes. That's one page, sent five times.

It's a single-page application. The server is told to answer every unknown path with `index.html`, so that links inside the app work:

```nginx
location / { try_files $uri /index.html; }
```

**How sure:** almost certain. One request proves it: fetch `/.env` myself and look at the content.

**What would change my mind:** one line with another size. If `/.env` had 412 bytes between all the 1,203s, I'd treat every secret in that file as stolen.

**Next:** make that one request, then check whether the same address did better somewhere else, for example on the API, where 401 is the right answer.

I'd also tell the team that this setup hides real leaks. A rule such as "alert on 200 for `/.env`" fires on every scan until nobody looks. It's better to answer 404 for paths that begin with a dot, and to compare sizes in the rule.

### Q3. A workstation sends these DNS queries, one every second, for an hour. What do you suspect?

```text
10.20.9.17:37572 ... "A IN www.example.com. udp 33 ..." NOERROR ...
10.20.9.17:50066 ... "TXT IN 0.54jniqeayhy2yy3rpagmehwfirrapnn2gphyzsn
                      hui5k7d.d.cdn-sync.example. udp 85 ..." NOERROR ...
10.20.9.17:45722 ... "TXT IN 1.ta2tgfhxoco5v5smjwscbhrieiesxv5ddtvngii
                      odmnjsv.d.cdn-sync.example. udp 85 ..." NOERROR ...
10.20.9.17:48618 ... "TXT IN 2.qbtlofx7qfkmymybhbr2upvmfjxtr2eico4lcs7
                      hlowc3b.d.cdn-sync.example. udp 85 ..." NOERROR ...
10.20.9.17:38098 ... "TXT IN 3.5jey7zuwl3k3x4tpyziq7if5zccjp4nkelm52qo
                      lzzwm5h.d.cdn-sync.example. udp 85 ..." NOERROR ...
```

#### Answer

**What happened:** it looks as if the machine puts data into the names it asks for. That's called a DNS tunnel. The company's resolver passes each query on to the server that is responsible for `cdn-sync.example`, and whoever runs that server reads the names. The workstation never connects to it directly, so a firewall rule for web traffic sees nothing.

Three signs together: a counter at the front, 46 random-looking characters, and the type `TXT`, whose answers can carry text back.

**How sure:** very likely, not certain. **The innocent explanation:** some security products look up file hashes through DNS, and some CDNs use long generated names. Those are known vendors, and usually many machines do it.

**How much could leave:** 46 characters in this alphabet are about 28 bytes. One query a second is about 100 KB in this hour, or 2.4 MB a day. That's enough for passwords and keys, and slow for a database.

**Next:** block the domain on the resolver and isolate the workstation from the network, but leave it switched on. Then find the process that asks, and search all DNS logs for this domain to see who else does.

### Q4. A CI user in AWS deploys several times a night. What happened between two deploys, and which line decides your first step?

```text
02:10:44  UpdateService       198.51.100.20   ok
03:27:09  GetCallerIdentity   203.0.113.77    ok
03:27:31  ListBuckets         203.0.113.77    ok
03:27:52  ListUsers           203.0.113.77    AccessDenied
03:28:10  DescribeInstances   203.0.113.77    Client.UnauthorizedOperation
03:28:47  ListSecrets         203.0.113.77    AccessDenied
03:29:30  CreateAccessKey     203.0.113.77    ok
03:31:02  DescribeServices    198.51.100.20   ok
```

These are CloudTrail events for one IAM user: time in UTC, `eventName`, `sourceIPAddress` and `errorCode`.

#### Answer

**What happened:** somebody has the user's access key. The first call, `GetCallerIdentity`, asks "who am I?". Some deploy tools ask that too, but this pipeline doesn't do it at its own address. Then comes a walk through the services to see which doors open.

The deciding line is **03:29:30**. `CreateAccessKey` succeeded, so there's now another key. Whoever only switches off the first one leaves the attacker inside. This table doesn't show whose key it is. The full event does, and it may be a different user.

**How sure:** very. **The innocent explanation:** an engineer who tests the pipeline's key from home. Even then the key is in the wrong hands, and the steps stay the same.

**Next:** set **all** keys of this user to inactive, also if deploys stop, and the new key wherever it belongs. Temporary sessions made with a key can outlive it, so I'd also attach a policy that denies every session issued before now. A role that the user took on needs the same. Then read every event of both keys, in all regions, since the first strange address.

**What this log doesn't show:** whether files were read. `ListBuckets` is in the log, but object reads are data events, and those are off by default. The honest sentence for the report is "we can't rule it out".

Long term: no permanent key for a pipeline. It gets short-lived credentials by federation.

### Q5. These Windows security events come from the file server FS01, within nine minutes. Read them as one story.

```text
02:11:04 4624 LogonType=3 TargetUserName=helpdesk-adm
              TargetLogonId=0x5C1A9E IpAddress=10.20.7.31
              AuthenticationPackageName=NTLM
02:11:04 4672 SubjectUserName=helpdesk-adm SubjectLogonId=0x5C1A9E
02:11:06 4697 SubjectUserName=helpdesk-adm SubjectLogonId=0x5C1A9E
              ServiceName=kQzWbT ServiceAccount=LocalSystem
              ServiceFileName=C:\Windows\kQzWbT.exe
02:19:40 1102 SubjectUserSid=S-1-5-18
```

`10.20.7.31` is the computer at the reception desk.

#### Answer

**The words first.** 4624 is a successful logon, and type 3 means over the network. 4672 says that the session has administrator rights. 4697 is "a service was installed". 1102 is "the audit log was cleared".

**What happened:** somebody used a help desk admin account from the reception computer, logged on to the file server and installed a service with a random name. A service can run as `LocalSystem`, the most powerful account on the machine, so this is a way to start a program remotely. Eight minutes later the log was cleared by `S-1-5-18`, which is that same LocalSystem account.

The value `0x5C1A9E` ties the first three events to one session. Without it, I'd only know that they're close in time. `NTLM` is a weaker hint: inside a Windows domain, Kerberos is the usual way.

**How sure:** certain that this is serious. **The innocent explanation:** admin tools and software deployment install services in the same way. They have known names, and they don't clear the log. A penetration test that somebody ordered would look like this, so I'd ask while I act.

**Next:** isolate FS01 and the reception computer, disable the account. Then search all machines for this account, this address and this service name. These lines come from the central log store. On FS01 itself, the Security log before 02:19:40 is gone, which is why logs should leave a machine at once.

### Q6. The mail filter says that SPF, DKIM and DMARC all passed. Accounting wants to pay to the new bank account. What do you tell them?

```text
Authentication-Results: mx.clinic.example;
  spf=pass smtp.mailfrom=northrnill.example;
  dkim=pass header.d=northrnill.example header.s=s1;
  dmarc=pass header.from=northrnill.example
From: "Northmill Supplies" <billing@northrnill.example>
To: accounts@clinic.example
Subject: Re: Invoice 20417, our new bank account
In-Reply-To: <20261218.5e1c@northmill.example>
```

#### Answer

Don't pay. **What happened:** read the domain letter by letter. The supplier is `northmill`. This mail comes from `northrnill`, with an **r** and an **n** in place of the m.

All three checks are right. They prove that the mail really comes from the domain it names. They say nothing about whether that domain is a friend. Anyone can register a look-alike and set it up perfectly.

**How sure:** certain about the domain, and fraud is by far the best explanation. **The innocent one:** the supplier has a second domain. But few companies would choose one that differs only by `rn` for `m`.

**The detail that makes it worse:** `In-Reply-To` names a message of the real supplier. The sender can write anything there, so look for that id in our mail archive. If it exists, somebody has seen the conversation. They're probably reading a mailbox, ours or theirs.

**Next:** call the supplier on the number from our contract, not from this mail, and stop open payments to them. If money has already gone, call our bank at once. Then examine our side: sign-ins and forwarding rules of the mailboxes in that conversation, and all mail from this domain to anyone.

**What stays:** a rule for people, not a filter. A change of bank details is confirmed by a call to a known number, every time.

### Q7. A rule named "possible beacon" fires on the proxy log: the same small request every five minutes, day and night. Is it malware?

```text
1798538403.587    186 10.20.4.17 TCP_TUNNEL/200 8445 CONNECT metrics.agent-vendor...
1798538411.102    191 10.20.4.18 TCP_TUNNEL/200 8445 CONNECT metrics.agent-vendor...
1798538466.940    178 10.20.4.22 TCP_TUNNEL/200 8445 CONNECT metrics.agent-vendor...
1798538703.605    183 10.20.4.17 TCP_TUNNEL/200 8445 CONNECT metrics.agent-vendor...
1798538711.119    189 10.20.4.18 TCP_TUNNEL/200 8445 CONNECT metrics.agent-vendor...
1798538766.958    184 10.20.4.22 TCP_TUNNEL/200 8445 CONNECT metrics.agent-vendor...
```

All 210 servers do this. It began on the day the new monitoring agent was installed.

#### Answer

**What happened:** very probably a monitoring agent that reports to its vendor.

A beacon is the regular "I'm here, anything to do?" of malware to its owner. But regular only means that a program does it, not a person. Update services, clocks and monitoring look the same.

**What speaks for harmless:** all servers do it, not one, and the start fits a known change. The even rhythm and the equal size decide nothing, because malware can have both.

**How sure:** fairly. **The bad story:** somebody chose a name with `metrics` in it because we'd think exactly this, or the vendor's own update was tampered with. So I want one fact from another source: which program on `10.20.4.17` opens the connection, and does this name appear in the vendor's documentation?

**Next:** check that on one server, then make an exception as narrow as possible: this name, from these servers. Not "ignore everything regular".

**The trap in the format:** in Squid's standard log, `8445` is what was sent **to** the client. It doesn't show how much left the company. Anyone who says "only 8 KB, so nothing was stolen" has read it backwards.

> [!TIP]
> The real suspect looks different: one machine, a domain registered last week, small random gaps, and a start that fits no change.

### Q8. Somebody changed the SSH configuration as root at 22:14. Two people had a root shell. Who was it?

```text
22:09:31 sudo:     mira : TTY=pts/1 ; ... USER=root ; COMMAND=/bin/bash
22:11:02 sudo:   tomasz : TTY=pts/2 ; ... USER=root ; COMMAND=/bin/bash
type=SYSCALL msg=audit(1798582460.214:9127): arch=c000003e syscall=257
  success=yes ... auid=1002 uid=0 gid=0 euid=0 ... tty=pts2 ses=41
  comm="nano" exe="/usr/bin/nano" ... key="sshd_config"
type=PATH msg=audit(1798582460.214:9127): item=1
  name="/etc/ssh/sshd_config" ...
```

The user ids are 1001 for `mira` and 1002 for `tomasz`.

#### Answer

It was the login of `tomasz`.

**How the log says so:** the audit record comes from the kernel. `uid=0` is root, which we knew. **`auid`** is the audit user id: the account that logged in at the beginning. It's set once at login and stays the same through `sudo` and `su`. Here it's 1002. `tty=pts2` fits his `sudo` line too. The number `9127` ties the two records to one action.

The `sudo` log alone couldn't answer it. It has the start of the shell and nothing of what happened inside.

**How sure:** very sure about the account, not about the person. Root can overwrite `auid`, unless the audit system was told to lock it (`--loginuid-immutable`). And his key or his laptop may be in other hands.

**The innocent explanation:** planned work. Is there a ticket, or a change in the configuration repository for that evening?

**Next:** compare the file with its last known version. If it now allows passwords or root logins, I'd treat it as an attack until he explains it. Then ask him through a channel that isn't this server, and look up which address session 41 came from.

Better for next time: no shared root shells for daily work. Changes go through configuration management, and an edit by hand is an alert.

### Q9. One VPN certificate connects from two addresses in turn, about once a minute, for half an hour. Has Noor's certificate been stolen?

```text
18:41:32 ...198.51.100.64:48152 peer info: IV_PLAT=win
18:41:32 ...198.51.100.64:48152 [noor] Peer Connection Initiated ...
18:41:40 ...203.0.113.24:43453 peer info: IV_PLAT=android
18:41:40 ...203.0.113.24:43453 [noor] Peer Connection Initiated ...
18:41:40 MULTI: new connection by client 'noor' will cause previous
         active sessions by this client to be dropped. ...
18:42:33 ...198.51.100.64:59531 [noor] Peer Connection Initiated ...
18:43:30 ...203.0.113.24:50032 [noor] Peer Connection Initiated ...
```

It's OpenVPN. `198.51.100.64` is the address Noor uses from home every evening. `203.0.113.24` belongs to a mobile network.

#### Answer

**What happened:** probably nothing bad. Two devices use the same VPN profile. OpenVPN allows one connection per certificate name by default, so the second throws out the first. The first notices the silence after about a minute, connects again and throws out the second.

`IV_PLAT` is what the client says about its system: a Windows computer and an Android phone. Noor copied the profile to the phone.

**How sure:** likely, not proven. A stolen profile would produce **the same pattern**, and the client can write anything into `IV_PLAT`. The home address and the mobile network are what make me calm, not the log line.

**Next:** one question to Noor by phone or chat: "Did you set up the VPN on your phone today?" If yes, issue a new certificate for each device and revoke the old one, because the laptop and the phone share it. If no, revoke it now and see what the second address reached inside.

I wouldn't lock the account before the call, because it takes two minutes. If nobody answers at night and the VPN opens the way to important systems, I'd revoke first and apologise later. The rule is "one certificate per device", and the reason is that otherwise nobody can tell these two stories apart.

### Q10. A service account of a reporting job appears in the Kubernetes audit log from an internet address, with kubectl. What did it get, and what survives if you only delete its role?

```text
03:44:54  create  selfsubjectrulesreviews   -             201
03:45:20  list    secrets                   -             200
03:46:02  list    nodes                     -             403
03:46:55  get     secrets                   shop          200
03:48:10  create  serviceaccounts/token     kube-system   201
03:49:31  create  clusterrolebindings       -             403
```

Columns: time, verb, resource, namespace, HTTP status. The user is `system:serviceaccount:shop:reports` in every line.

#### Answer

**What happened:** somebody outside the cluster uses the job's token. A service account is an identity for a program inside the cluster. It doesn't use kubectl from the internet. The first call asks "what am I allowed to do?".

**What it got:** the second line is the worst: `list secrets` over all namespaces. Many people think that `list` gives only names. The API can return every secret **with its value**. The default table of kubectl doesn't show them, but this log doesn't say what was asked for. So I assume that all of them are known.

**What survives:** at 03:48 it created a token for another account, in `kube-system`. That token keeps working when the `reports` role is gone. A token made this way can't be withdrawn on its own. It lives until it expires or until its service account is deleted.

**How sure:** very. **The innocent explanation:** a developer who debugs with the job's token. Creating a token for `kube-system` doesn't fit that.

**Next:** remove the role binding, then delete and recreate both service accounts so that their tokens die. Programs that use these accounts need a restart afterwards. Close the API server to the internet. Then change **every** secret in the cluster and search the audit log for the second account.

The cause is one line of setup: a report job had the cluster-wide role `edit`.

### Q11. This is the sign-in log of a cloud directory. Nobody got in. Can you close the alert?

```text
06:41:02  anna@school.example    203.0.113.77    50126
06:41:09  ben@school.example     203.0.113.77    50126
06:41:15  carla@school.example   203.0.113.77    50034
06:41:22  dana@school.example    203.0.113.77    50076
06:41:30  emil@school.example    203.0.113.77    50126
08:05:41  dana@school.example    198.51.100.140  0
```

In Microsoft Entra, 50126 means wrong name or password, 50034 no such user, 50076 multi-factor authentication needed, and 0 success. `198.51.100.140` is the school's own address.

#### Answer

No. **What happened:** one address tried several people, each once. That looks like password spraying: one common password against many accounts, with so few tries for each that nobody is locked out. It could also be credential stuffing: pairs of name and password from another site's leak. The name that doesn't exist fits that. The log can't decide it, and the next steps are the same.

Then look at Dana. 50126 means that the password was wrong. **50076 comes after the password was right.** The second factor stopped the login. So the attacker knows Dana's password.

**How sure:** certain that it was one attempt in a series, very likely that the password is known. **The innocent explanation:** Dana's own logins can produce a 50076 before the phone is confirmed. But then a success from the same address follows, and four other names don't come from there.

The success at 08:05 comes from the school. I see no reason to doubt it.

**Next:** Dana gets a new password today, and we ask where else the old one is used, above all on systems without a second factor, such as an old VPN or a mail account. Then search for **every** result 0 and 50076 from this address, also in the table of non-interactive sign-ins, over the last weeks.

This isn't a break-in. It's a door where one of two locks is open, and tickets like this are often closed because the last column has no success.

### Q12. A backup server writes this access log. Backups run every night at 01:30 and have never failed. Why do you wake somebody up?

```text
10.20.4.31 ... 01:31:12 ... "POST /web01/snapshots/b023c9bd... HTTP/1.1" 200 0 ...
10.20.4.31 ... 01:31:12 ... "DELETE /web01/locks/ebc0be52... HTTP/1.1" 200 0 ...
10.20.4.31 ... 03:41:48 ... "GET /web01/snapshots/ HTTP/1.1" 200 1219 ...
10.20.4.31 ... 03:41:49 ... "DELETE /web01/snapshots/6c6bfaf8... HTTP/1.1" 200 0 ...
10.20.4.31 ... 03:41:49 ... "DELETE /web01/snapshots/8f4a0b7d... HTTP/1.1" 200 0 ...
10.20.4.31 ... 03:41:49 ... "DELETE /web01/snapshots/b023c9bd... HTTP/1.1" 200 0 ...
... (14 in total)
10.20.4.31 ... 03:41:50 ... "DELETE /web01/data/043b8cef... HTTP/1.1" 200 0 ...
```

`10.20.4.31` is `web01`, the server that is being backed up. It has 14 snapshots.

#### Answer

**What happened:** at 03:41, `web01` deleted all of its own backups, including the one from two hours before. Deleting backups is a typical step shortly before ransomware encrypts the systems. So this may be the last quiet hour.

**Read the DELETE lines carefully.** The first one is normal. The tool, restic, takes a lock during each backup and removes it at the end. "Alert on DELETE" would fire every night. The alarm is DELETE on `snapshots`.

**The innocent explanation:** a retention job, which removes old backups. But that keeps the newest ones and runs at its usual time. This one kept nothing. Or somebody is retiring `web01`, and then there's a ticket.

**How sure:** certain that the backups are gone, very likely that it's an attack.

**Next:** isolate `web01` without switching it off, and disconnect the backup storage from the network, before other servers lose theirs. Then find out whether a second copy exists somewhere that `web01` can't reach.

**The real mistake is older:** a machine shouldn't be able to delete its own backups. The backup server used here has an append-only mode. I tried it: the same command got `403`, and the snapshot stayed.

## Pitfalls and interview traps

> [!TRAP]
> **"I'd block the address."** It's the most common first answer, and it's rarely enough. In a real break-in the attacker has a password, a key or a token, and comes back from another address. Cut the access first. Then block, if it helps.

> [!TRAP]
> **Calling everything an attack.** Interviewers mix in harmless extracts on purpose. "This is a single-page app, here is how I'd prove it" is worth more than a dramatic wrong answer.

> [!TRAP]
> **Reading only the failures.** Long rows of red lines catch the eye. The success in the middle, or the one refusal with a different code, is what counts.

> [!TRAP]
> **"There's nothing in the log, so nothing happened."** Is the source switched on? How long is it kept? Would a success be logged at all? Say which log you'd need, and say it when it doesn't exist.

> [!TRAP]
> **Asking the user through the account that may be hacked.** The attacker reads the mail too and answers "yes, that was me". Use the phone or walk over.

## Recap

- Find who acts, on what and from where. Then look for the success, and for the line that doesn't fit.
- Answer in four parts: what happened, how sure, the innocent explanation, the next two steps.
- Keep facts and conclusions apart. A log shows an account and an address, not a person.
- Same size for different files means the same page. Regular means a program, not malware.
- A right password with a failed second factor is a finding: change the password today.
- When an attacker made a second key, token or account, removing the first one isn't enough.
- SPF, DKIM and DMARC prove the domain. They don't prove that you know it.
- `auid` in the Linux audit log tells you who logged in, also behind `sudo`.
- Deleted backups or a cleared log need a person now, not in the morning.
