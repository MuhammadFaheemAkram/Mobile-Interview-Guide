---
title: Windows and Active Directory
summary: "For engineers who never ran Windows: what a domain is, how its tickets work, why one laptop can end in the whole company, and what stops it."
level: core
tags: [windows, active-directory, kerberos, identity, tiering]
checked: 2026-12-30
---

## Overview

The printer in the finance office is stuck. Marta from the help desk connects to the laptop, fixes it in six minutes and logs off. The security log of the laptop has nothing red in it:

```text
14:22:07  FIN-114  4624  logon worked      da-marta  type 10  from 10.20.7.31
14:22:07  FIN-114  4672  special rights    da-marta
14:28:15  FIN-114  4634  logged off        da-marta
```

Type 10 means remote desktop. `da-marta` is her **domain admin** account, the kind that rules every computer in the company. And an intruder has been sitting on FIN-114 since Tuesday, with admin rights on that one laptop.

For those six minutes, a login that opens the whole company was within the intruder's reach. No bug was used, and every line looks like normal work.

That is the centre of Windows security in companies. A few thousand computers trust one central directory, called **Active Directory**. Whoever controls the directory controls all of them. So "is this machine patched?" is only half of the question. The other half is **"whose login can be picked up here, and what does it open?"**

Interviewers ask what Kerberos does, why a domain admin must not touch a normal laptop, what Kerberoasting is, and which events you'd watch.

## From zero: what a domain is

A single Windows computer has its own users, like your laptop. A company with 800 computers doesn't want 800 lists of users. So it makes a **domain**: one list of people, computers and rules, and each computer agrees to trust it.

| Word | In plain words |
| --- | --- |
| Active Directory (AD) | The database of users, groups and computers |
| Domain controller (DC) | A server that holds this database and checks logins. A company should have two or more |
| Domain Admins | The group with full rights over the domain, and by default over each computer in it |
| Group Policy (GPO) | A set of settings that DCs hand out, such as "lock after 10 minutes" or "run this script" |
| Service account | A user that belongs to a program, not to a person |

```mermaid
flowchart TD
  DC["Domain controller: users, groups, rules"]
  DC -->|"settings, login answers"| L["Laptops of the staff"]
  DC -->|"settings, login answers"| S["File server, database, printer server"]
  A["Admin workstation"] -->|"changes the directory"| DC
```

When Ilse from finance logs in to any laptop, the laptop asks a DC. Group Policy arrives at start and then about every 90 minutes. That's why attackers want the directory: one new policy with a script in it, and every computer runs that script.

Many companies have run the same domain for 20 years, with old servers, old groups, and a service password from 2014 that nobody dares to change.

## How it works under the hood

### Kerberos: three steps with tickets

**Kerberos** is the main way to prove who you are inside a domain. Think of a festival: you show your ID once at the entrance, get a wristband, and use it to pick up a ticket for each stage.

```mermaid
sequenceDiagram
  participant U as Ilse
  participant D as DC
  participant F as Files
  U->>D: proof of my password
  D-->>U: TGT (4768)
  U->>D: TGT, I want Files
  D-->>U: ticket for Files (4769)
  U->>F: ticket for Files
  F-->>U: welcome (4624)
```

The numbers are the events that Windows writes at each step.

- The **TGT**, the ticket-granting ticket, is the wristband. It's sealed with the secret of a special account named `krbtgt`, so only DCs can make one.
- The **service ticket** is sealed with the password of the account that runs the service. So the service can open it without asking the DC.
- The DC doesn't check if Ilse may use the file server. It only says who she is and which groups she has. The file server decides.

Her password never travels to the file server. The two seals are the weak part.

### NTLM: the old way

**NTLM** is older. The server sends a random number, the client answers with a value computed from it and the **hash** of the password, and the server asks a DC if the answer is right.

The hash is as good as the password: who has it can log in without knowing the word. That's called **pass the hash**. And if messages aren't signed, an attacker in the middle can pass a login on to another server, which is called **relaying**.

Microsoft is taking NTLM out step by step. The first version is gone from Windows 11 24H2 and Server 2025. Since November 2026, clients offer signing on every NTLM connection, and servers are to require it from May 2027. Version 2 still works and is still on by default in December 2026. You'll meet it for years.

### From one laptop to the whole domain

The attacker's path is usually a chain of ordinary steps. This is what a defender should have in mind:

| Step | Why it works | What stops it |
| --- | --- | --- |
| Admin on one laptop | Staff are local admins, or an old bug | No local admin rights, updates |
| Next laptop | The same local admin password everywhere | LAPS: another password on each machine |
| A stronger login | An admin logged in here, and traces stay in memory | Admins log in only on their own level |
| A service password | Anybody may ask for service tickets and guess offline | Managed service accounts |
| The directory | One of these logins may change it | Few such accounts, on separate machines |

The traces need a word. After an interactive or remote desktop logon, Windows keeps material in memory so that you don't have to type the password for each file share. It's there as long as the session is, and a remote session that was closed but not logged off can live for days. Someone with admin rights on the machine may be able to take it, or simply act inside the open session. A **network logon** (type 3, for example opening a file share) normally doesn't leave this behind on the target.

### Kerberoasting and golden tickets, seen by a defender

**Kerberoasting.** A service is registered under a name, its **SPN** (service principal name). Any user may ask a DC for a ticket to any such name. The ticket is sealed with the service account's password. So the attacker takes it home and guesses in peace, with no failed login anywhere. A password that a person chose in 2014 falls. A random one of 30 or more characters doesn't.

You see it as one user who asks for tickets to many services in a short time: event 4769 in bulk. An old cipher in the ticket (RC4, shown as `0x17`) used to be the classic sign. During 2026, updates made DCs use AES by default for accounts with no setting of their own. So `0x17` is now a strong signal.

**Golden ticket.** If somebody has stolen the secret of `krbtgt`, they can make a TGT for any user, also an admin, and it looks right. They got it by owning a DC first. So it's a way to **stay**, not a way in. The cure is to change that secret twice, because the DC still accepts the previous one, and to wait in between for longer than a ticket lives (10 hours by default). Do it while you throw the intruder out. Days before, they simply take the new one.

### Levels: never log in downwards

The rule that breaks the chain: **an account that can control a high level never logs in on a lower one.**

- **Control plane**: the directory and everything that can change it. DCs, the servers that sync to the cloud, the tool that installs software everywhere, the server that issues login certificates (AD CS), the backup of the DCs, and the virtualisation hosts if DCs run there. People still say "Tier 0".
- **Management and servers**: business servers and their admins.
- **User devices**: laptops, and the help desk accounts for them.

So one admin person has several accounts, and a separate machine for the top level. It's annoying and costs money, and few other steps help as much. It usually fails on a Friday evening, when the right laptop is at home and the wrong one works too. So enforce it. A Group Policy can deny Domain Admins the right to log on to normal machines: locally, through remote desktop, over the network, as a service and as a batch job.

### Entra ID next to it

**Entra ID** is Microsoft's directory in the cloud, the one behind Microsoft 365. The name used to be Azure AD, but it isn't an AD in the cloud.

| | Active Directory | Entra ID |
| --- | --- | --- |
| Where | Your own servers | A service of Microsoft |
| Login | Kerberos, NTLM | OpenID Connect, SAML, OAuth tokens |
| Rules for devices | Group Policy | Device management such as Intune |
| Rules for logins | Few | Conditional Access: person, device, risk |

Many larger companies have both, with a sync between them. The link works in both directions for an attacker: a synced account that is admin in the cloud can be taken over from the old network. So cloud admins are **cloud-only** accounts, and the sync server belongs to the control plane.

## In practice

### The printer, done right

What should Marta have used? Each laptop has a local administrator, and **Windows LAPS** gives it a random password that changes by itself. LAPS is built into Windows, but it does nothing until you choose where the passwords are stored: in AD or in Entra ID. Then the defaults are 14 characters and a new password every 30 days, and also 24 hours after somebody used it.

Marta looks up the password for FIN-114, which can be logged, and connects with it. An intruder on that laptop gains an account that opens exactly this laptop, which they already have.

When a domain account is needed on a doubtful machine, remote desktop has a mode that sends no login data to it: `mstsc.exe /RestrictedAdmin`. The target must allow it, and you must be an administrator there. Microsoft recommends it for help desks.

**Credential Guard** helps from the other side. It keeps the hashes and tickets in a small separate area that even a local admin can't read. It's on by default on domain-joined Windows 11 Enterprise and Education and on Server 2025, if the hardware fits, but not on DCs. It doesn't stop a keylogger, and it doesn't stop somebody from using the session while it's open.

### Find logins on the wrong level

Put the logon events (4624) of all machines into one table, plus two short lists: the admin accounts, and the computers of the control plane.

```sql
SELECT l.time, l.computer, l.account, l.logon_type
FROM logon AS l
JOIN admin_account AS a ON lower(a.name) = lower(l.account)
LEFT JOIN control_plane AS c ON lower(c.computer) = lower(l.computer)
WHERE c.computer IS NULL
  AND l.logon_type IN (2, 4, 5, 8, 10, 11)
ORDER BY l.time;
```

The types are 2 at the keyboard, 4 batch job, 5 service, 8 password sent in clear, 10 remote desktop and 11 login without a DC. On seven sample events it found three:

```text
2026-11-17 14:22:07 | FIN-114 | da-marta | 10
2026-11-17 22:00:00 | BACKUP-01 | DA-Piotr | 5
2026-11-17 22:10:00 | file-02 | da-marta | 10
```

The first is the printer. The second is worse. Type 5 is a service: the backup program runs with Piotr's domain admin password, stored on that server, day and night.

Windows writes 4624 **on the machine that was reached**. If you collect only the DCs' logs, you never see any of these three lines.

### Read the state of your own domain

Three questions, with the AD module of PowerShell. They only read. A normal user may ask most of it, so an attacker can too.

```text
# Who is really in the top group, also through other groups?
Get-ADGroupMember "Domain Admins" -Recursive

# User accounts that run services, and the age of their passwords
Get-ADUser -Filter 'ServicePrincipalName -like "*"' `
  -Properties ServicePrincipalName, PasswordLastSet, MemberOf

# When was the krbtgt secret last changed?
Get-ADUser krbtgt -Properties PasswordLastSet
```

A service account with a password from 2014 that is also a member of Domain Admins is the shortest path in the company. A **group managed service account** fixes this kind: the domain makes a long random password and changes it, and no person knows it.

### Events that are worth collecting first

| Event | Means | Look for |
| --- | --- | --- |
| 4624, 4625 | Logon worked, failed | Type 10 or 5 with admin accounts |
| 4771, 4776 | Kerberos login failed, NTLM login checked (on DCs) | One address, many accounts: a few common passwords tried on everybody (spraying) |
| 4768, 4769 | TGT, service ticket (on DCs) | One user, many services. Service tickets with no TGT before |
| 4662 | Work on a directory object | Copy rights ("replication") used by something that isn't a DC (DCSync) |
| 4728, 4732, 4756 | Added to a group | Domain Admins and other strong groups |
| 7045, 4697 | New service | Remote tools, on servers where nobody deployed |
| 4688 | Program started | Command lines, but only if you switch that on |
| 1102 | Security log cleared | Nearly always worth a call |

Start with the DCs, then a small set from every server and laptop. Some need work before they help. 4688 has two settings, one for the event and one for the command line, and both are off by default. 4697 is off too, while 7045 in the System log is there anyway. 4662 needs auditing on the directory objects. `auditpol /get /category:*` shows what a machine really records.

## Pitfalls and interview traps

> [!TRAP]
> **"We've no Domain Admins on laptops, so we're safe."** Count who can **become** one: whoever can reset their passwords, edit a policy for the DCs, run the software deployment tool, restore a DC from backup, or manage the virtual machines.

> [!TRAP]
> **"No RC4 tickets, so no Kerberoasting."** With AES the attack is slower, not gone. A weak service password can still be guessed. Watch the number of different services per user.

> [!TRAP]
> **Putting everybody important into the group Protected Users in one go.** It's a good group: no NTLM, no old ciphers, tickets of at most four hours. But members can't log in offline, and an account that depends on NTLM stops working, and so does one whose login a server passes on to the next server (delegation). Service accounts don't belong there at all. Test with two people first, and keep an emergency account outside.

> [!SENIOR]
> AD isn't fixed by a list of 60 settings. A senior answer names the order: who can control the directory today, how a normal laptop leads there, which three links of that chain we cut this quarter, and how we'd notice if somebody opens the gap again for convenience.

## Interview questions

### Q1. What is an Active Directory domain, and what does a domain controller do?

A domain is a group of computers and users that trust one central directory. That directory is Active Directory.

A domain controller is a server that holds a copy of this database. It checks logins, gives out Kerberos tickets, and hands out Group Policies, which are settings for the computers. There should be at least two, and they copy changes to each other.

So a person can log in at any computer with the same account, and an administrator can change a setting on a thousand machines at once.

That's also the risk. Who controls the directory can log in as anybody and run anything on each member. So I treat domain controllers, and everything that can change them, as the most protected systems of the company, with their own admin accounts and machines.

### Q2. Explain Kerberos in one minute.

It's a login with tickets, so that my password doesn't travel to every server.

First I prove to the domain controller that I know my password. I get a ticket-granting ticket, short TGT, which is good for about ten hours. When I want to open a file server, I show the TGT to the domain controller and ask for a ticket for that server. Then I show this second ticket to the file server.

The file server can check it alone, because it's encrypted with its own secret. It reads who I am and my groups, and then decides what I may do. The domain controller doesn't make that decision.

Two consequences matter for security. The TGT is protected by the secret of the krbtgt account, so a thief of that secret can make tickets for anybody. And a service ticket is protected by the service's password, so a weak service password can be guessed offline.

### Q3. What is NTLM, and why do companies want to get rid of it?

It's the older login method of Windows. The server sends a random challenge, and the client answers with something computed from the password's hash.

It has two weaknesses. The hash is enough to log in, so stealing it from memory is as good as knowing the password. Without signing, an attacker in the middle can forward a login to another server.

Getting rid of it is slow, because it's used when Kerberos can't be: old devices, scanners, programs that connect by IP address, accounts that are local to one machine. In December 2026, version 2 is still on by default.

I'd first turn on auditing to see who uses it. Then I fix the callers, forbid it for admin accounts, then for groups of servers. Blocking it everywhere on day one would stop things that nobody has on a list.

### Q4. Why should a domain admin never log in to a normal laptop?

Because the laptop then holds something that opens the whole company.

After a remote desktop or local logon, Windows keeps login material in memory while the session exists, so that the user can reach other servers without typing again. If somebody already has admin rights on that laptop, they may take it, record the keys, or use the open session. One infected laptop turns into every computer in the domain.

Credential Guard hides hashes and tickets from a local admin. But it doesn't stop a keylogger or misuse during the session, so I don't build on it alone.

The clean way: separate accounts per level, a separate machine for domain administration, a policy that denies domain admins the logon elsewhere, and an alert when it happens anyway. For help on a laptop, the help desk uses that laptop's own local admin password from LAPS.

### Q5. What is Kerberoasting, how do you see it, and how do you stop it?

Any user in the domain can ask for a ticket to a service. That ticket is encrypted with the password of the account that runs the service. So an attacker with one normal account collects such tickets and guesses the passwords offline. No login fails, so no account gets locked.

I see it on the domain controllers in event 4769: one user who asks for tickets to many different services within minutes. Tickets with the old RC4 cipher are suspicious, since the default is AES now. A decoy service account that nobody should ask for gives a very clean alert.

Stopping it is about the password. Managed service accounts have long random ones that change by themselves. Where that's not possible, I use at least 30 random characters. And I take rights away: a service account that's a domain admin makes this attack worth it.

### Q6. What does LAPS solve?

Many companies install all laptops from one image, so the local administrator has the same password on each. Take it from one, and you can log in to all the others.

LAPS gives each machine its own random password for that account, changes it on a schedule, and stores it in the directory. Only some people may read it, and reading can be logged. When the help desk used it, it changes again.

It's part of Windows now, but it's off until you say where to store the passwords. So I check that it's really working: which machines have a stored password, and how old is it?

And I split who may read what: the help desk sees laptops only, not servers. If domain admins still log in on laptops, LAPS doesn't help with that.

### Q7. What is wrong with this service account?

```text
Name             : svc_scan
Services         : HTTP/scan01.corp.example.com
PasswordLastSet  : 12 March 2014
PasswordNeverExpires : True
MemberOf         : Domain Admins, Remote Desktop Users
LastLogon        : today, on PRINT-02, FIN-114, HR-020
```

It has a registered service, so any user can ask for a ticket and guess its password offline. The password is from 2014, so a person probably chose it. And it's a domain admin. Together that's a path from any account to the whole domain.

It also logs in on laptops and a print server, so it leaves traces of a domain admin on weak machines. A scanner needs none of that.

I'd find out what it does before I change it: which machines use it, what it writes, and where. Then I make a managed service account with write rights to one folder, move the scanner over, and watch. The old one loses Domain Admins first, then I disable it, and delete it some weeks later.

If the move takes long, I set a long random password now, on the account and at the same moment wherever the scanner stores it. And I look at past ticket requests, since the old one may already be known.

### Q8. Why is Group Policy interesting to an attacker, and how do you protect it?

Because it's a remote control for all computers. A policy can start a script, install a program, make somebody a local admin or switch off a protection. Computers fetch changes by themselves, about every 90 minutes. Ransomware groups like that: they put their program in a policy and wait.

So the right to edit policies is nearly as strong as domain admin. I check who has it, for each policy and also for where it applies.

Changes should be rare and expected. I log them, compare each one with a ticket, and keep a copy of all policies, so that I can see the difference and go back. That includes their files, which lie in a shared folder on the domain controllers.

They're worth reading once for old secrets: everybody in the domain can read a password in a policy script.

### Q9. How is Entra ID different from Active Directory?

They share the idea of a directory, and little else.

Active Directory runs on my servers and uses Kerberos and NTLM inside the network. Computers join it and get Group Policies. Entra ID is a cloud service. Apps log people in with OpenID Connect or SAML, over the internet. Its main control is Conditional Access: rules that look at the person, the device and the risk of this login.

The attacks differ too. In AD it's hashes, tickets and admins on the wrong machine. In the cloud it's stolen session tokens, consent to a bad app, and roles that are too strong.

Many companies run both with a sync, and I care about the bridge. Cloud admins are cloud-only accounts with phishing-resistant login. The sync server is protected like a domain controller.

### Q10. You join a company with 1,500 people and find 23 domain admins. What do you do in the first 90 days?

First I learn why. I list the 23: people, services, old accounts. For each one I look at the last logons, and where. Usually some are unused, and most need one thing, such as reading logs or resetting passwords.

Days 1 to 30: remove the unused ones, get domain admin logons off laptops, turn on LAPS, and collect the logs of the domain controllers. I also check that a backup of the domain controllers exists outside the domain.

Days 30 to 60: separate admin accounts and a few dedicated workstations for the rest. The service accounts with strong rights are replaced, one at a time, beginning with old passwords.

Days 60 to 90: a policy denies domain admins the logon elsewhere, first tested on a few machines. Then an alert for each exception.

I'd aim for fewer than five people, plus two emergency accounts. And I help the service desk with the change: if their new way is slow, the old accounts come back.

### Q11. At 3 am you get an alert: replication rights were used from a computer that isn't a domain controller. What does it mean, and what do you do?

Domain controllers copy the database to each other, with a special right. If another computer uses that right (event 4662 on the domain controller), somebody may be asking for the password data of all accounts. The attack is called DCSync, and few alerts are worse.

Before I wake everybody, one quick check: the server that syncs to the cloud does this normally, and so do some monitoring products. Are the source and the account on that list, and did they do the same yesterday? If yes, it's a tuning task for the day.

If not, I call an incident at once. I take the source machine off the network, but leave it on. I disable the account that was used and look at where it logged in before.

Then I have to assume that every password in the domain is known, krbtgt too. The big reset comes later, in a planned order, after we know how they came in. If we do it while they still have a way in, they simply take the new ones. Until then we talk over a channel outside this network.

## Problem solving

### Problem 1: Cut the chain

A clinic has 300 laptops, 25 servers, two domain controllers and three IT people. The test report describes this path in five steps:

1. A receptionist opens a file. She is a local admin on her laptop.
2. The local administrator password is the same on all laptops.
3. On a laptop in radiology, the account `it-jonas` is logged in. It's a domain admin.
4. With it, the testers changed a Group Policy.
5. The backup server is a member of the domain. They could delete the backups.

There's money for about ten days of work. What do you do, in which order?

#### Solution

I look for the link that's cheap to cut and that many paths need.

| Order | Work | Cuts | Rough effort |
| --- | --- | --- | --- |
| 1 | `it-jonas` gets a normal account, a server admin account and a domain admin account. The last is only used on one separate machine | Step 3 | 2 days, and a habit |
| 2 | LAPS on all laptops | Step 2 | 1 day |
| 3 | A second copy of the backups that domain accounts can't delete | Step 5 | 2 to 3 days |
| 4 | A policy that denies domain admins the logon on laptops and servers | Step 3, for good | 1 day with tests |
| 5 | Take local admin rights from staff, with a way to ask for exceptions | Step 1 | 3 days or more |

Number 3 stands that high because it decides if the clinic survives an attack that works. Number 5 is right but slow: some medical programs refuse to run without admin rights, and each one needs a talk with the vendor.

How I'd prove it: ask the testers to repeat exactly these five steps, and check that our log shows the first try.

### Problem 2: Three lines from a domain controller

What do you think of each line, and what do you check next?

```text
09:14  4769  user=lena      services asked for: 41 different, in 3 minutes
09:20  4769  user=backup$   services asked for: 12 different, every night
09:31  4728  member=lena    group=Domain Admins   changed by=da-piotr
```

#### Solution

**Line 1** looks like Kerberoasting. No person needs 41 services in three minutes. I check which computer it came from, and what ran there.

**Line 2** has a `$` at the end of the name, so it's a computer account. A backup server visits all others each night, so that's normal. It goes on a list of known sources, with its address and not only its name.

**Line 3** gives the first one its meaning. Seventeen minutes later, `lena` becomes a domain admin, and `da-piotr` did it. Either Piotr knows about this, or somebody has his account. I call him on the phone, not by mail, because his mailbox may be read.

If he didn't do it: disable both accounts, end their sessions, remove `lena` from the group, isolate the computer from line 1, and look at everything that `da-piotr` did in the last days. Then I list the 41 services and change the weak passwords, because one of them was probably guessed.

## Recap

- A domain is one directory that all computers trust. Who controls it controls them.
- Kerberos: prove yourself once, get a TGT, swap it for tickets to services. The service decides what you may do.
- With NTLM, the hash is as good as the password. Audit who uses it, then block.
- Logins leave traces on the machine they reach. An account of a high level never logs in on a lower one.
- The control plane includes sync servers, deployment tools, DC backups and virtualisation hosts.
- LAPS gives each machine its own admin password. It's off until you choose a store.
- Kerberoasting: many service tickets for one user. Long random service passwords stop it.
- After a full compromise, change `krbtgt` twice, with a wait, as part of the eviction.
- 4624 is written on the machine that was reached, so collect from laptops and servers too.
- Entra ID is a different system. Keep cloud admins cloud-only.
