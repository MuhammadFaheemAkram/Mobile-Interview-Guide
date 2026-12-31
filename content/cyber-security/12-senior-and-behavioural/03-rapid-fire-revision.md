---
title: Rapid-Fire Revision
summary: "120 short questions with answers you can say in ten seconds, in the order of the track, plus the numbers, sums and look-alike words to have ready before a cyber security interview."
level: core
tags: [cyber-security, revision, flashcards, detection, incident-response]
checked: 2026-12-30
---

## Overview

A quick round near the end of the interview. Three questions, three answers, each in two seconds:

```text
SPF, DKIM and DMARC all pass?      "Then the mail is genuine."
The search found zero bad hosts?   "Then we're clean."
The update is installed?           "Then the hole is closed."
```

All three sound right, and all three go one step further than the evidence. The mail came from that domain, perhaps from a stolen mailbox. The search saw nothing in one log, for the days that the log covers. The new file is on the disk, and the old one may still run in memory.

The candidate could have explained each of these in a long answer. Under time pressure, the short version lost its second half.

This page is for the evening before. It doesn't teach. The groups follow the track, so a weak group tells you which section to open again. Give the direct answer, then its limit, and stop.

## Numbers to know

Nobody expects all of them. These come up often, or decide a design.

| Fact | Value |
| --- | --- |
| Median dwell time, Mandiant's cases of 2025 | 14 days, espionage 122 |
| CIS Controls 8.1 | 18 controls, 56 safeguards in group 1 |
| GDPR, report to the authority | 72 hours after becoming aware |
| NIS2, serious incident | 24 hours, 72 hours, one month |
| Kerberos TGT | 10 hours by default |
| Windows LAPS | 14 characters, new every 30 days |
| CloudTrail's free history | 90 days, management events |
| Entra sign-in logs | 7 days free, 30 days paid |
| Nmap without options | 1,000 common ports of 65,535 |
| CISA's KEV, 29 December 2026 | 1,874 entries |

Sums that turn "looks fine" into an answer:

| Situation | Result |
| --- | --- |
| 10 million events a day, 0.01% wrongly reported | 1,000 false alerts a day |
| Four analysts, about four hours each for alerts, ten minutes an alert | Around 100 alerts a day |
| 41 GB a day at $3 for each GB | $3,690 a month |
| 180 TB over 1 Gbit/s at 70% | 24 days, only for copying |
| Exclusion `192.` where `192.168.0.0/16` was meant | 16.8 million addresses, not 65,536 |

## Pitfalls and interview traps

> [!TRAP]
> **"No evidence" without its second half.** Did you look in the right log and find nothing, or is there no log? Say which of the two.

> [!TRAP]
> **A product as an answer.** "We have an EDR for that." The next question is who reads it on Sunday at 3 am, and what that person may switch off.

> [!TRAP]
> **The deadline without its start.** 72 hours, 4 hours, 4 business days: each clock begins with a different event. If you aren't sure, say that legal keeps the list and you deliver the times.

> [!TRAP]
> **A number without its source.** "Most attacks begin with phishing" depends on who counted. Name the report and the year, or leave the number out.

> [!TRAP]
> **Deciding what isn't yours.** Paying, telling the press, reading a colleague's mail. In a quick round, "management or legal decides, I bring the facts" is a complete answer.

## Interview questions

### Words and foundations

### Q1. When does an alert become an incident?

When it harms us, or probably will, and we act by plan. An event is only something written down. An alert is something worth a look. One named person decides when the line is crossed.

### Q2. EDR or MDR: what do you get for the higher price?

People. EDR is software that watches devices and reports. With MDR, somebody reads those alerts day and night and reacts.

### Q3. "Two hosts contained." Is the attack over?

No. Those two machines can't spread it any further. Removing the attacker and every way back comes next, then recovery. Say which of the three you mean.

### Q4. Tactic, technique, procedure: which question does each one answer?

Why, how, and how exactly. The tactic is the goal of a step, the technique is the method, and the procedure is what one group really did.

### Q5. How many tactics does ATT&CK have in version 20?

Fifteen. In April 2026, Defense Evasion was split into Stealth and Defense Impairment. Rules that carry the old name need a new mapping.

### Q6. Dwell time went down. Good news?

Not by itself. A ransom note also ends the dwell time. Ask who noticed: we, or the attacker?

### Q7. Name a preventive, a detective and a corrective control against ransomware.

Preventive: no login from outside without a second factor. Detective: an alarm when snapshots are deleted. Corrective: a tested restore from a copy that no admin can delete.

### Q8. What is a compensating control?

A replacement when the right control isn't possible. An old laboratory machine can't be patched, so only two computers may talk to it. It must reduce the same risk, and it needs an end date.

### Q9. Five security products. When are they one layer?

When one event removes several of them, usually one administrator login. Give backups and logs a separate login first.

### Q10. Zero trust in one sentence?

Being on the network proves nothing: each request is decided by person, device and application. It's a way to build access. You can't buy it as one product.

### Q11. Why is "likelihood times impact" dangerous with labels from 1 to 5?

A weekly nuisance and a rare disaster can both score 5. Use it for a first sorting, and look at the worst cases separately, with ranges in money.

### Q12. Which four answers to a risk are there?

Avoid, reduce, share, accept. Accepting needs the name of the person who'd carry the harm, a reason and a date to look again. Avoiding is often the cheapest.

### Q13. Can a company be certified for NIST CSF 2.0?

No, there's no such certificate. It's a common language with six functions: Govern, Identify, Protect, Detect, Respond, Recover. You can say that you use it.

### Q14. SOC 2 Type 1 or Type 2: which one do you ask a supplier for?

Type 2. Type 1 describes the design on one day. Type 2 tests whether the controls worked over a period, often 6 or 12 months, and lists the exceptions.

### Q15. A supplier writes "we have ISO 27001". What do you read first?

The scope: which product, places and teams are covered. A cloud provider's certificate covers the provider and not its customers. ISO 27001 ends in a certificate, SOC 2 in a report.

### Q16. NIS2 and DORA are both EU law. What is the difference in form?

NIS2 is a directive, so each country writes its own law. DORA is a regulation and applies directly, to finance. Suppliers elsewhere often meet both through contracts.

### Networks and mail

### Q17. Why does the internet firewall stay quiet while an attacker moves around inside?

Movement between internal machines, called east-west, never passes it. It sees only north-south, the traffic in and out.

### Q18. IDS or IPS: what does a mistake cost?

A wrong report from an IDS costs somebody's time. A wrong block by an IPS stops real work. So let new rules warn first.

### Q19. Which three things are missing in a flow record?

The content, the user and the program. It has the addresses, ports, time and volume. It's small, and it still works when everything is encrypted.

### Q20. Somebody reports your public address. What do you need to find the laptop behind it?

The exact time and the source port, then the translation log of the router, then the DHCP log. Without the source port, many laptops fit.

### Q21. Port 445 from one laptop to another. Normal?

Rarely. It's for Windows file shares, so it should go to a file server. Between laptops, or to the internet, it's a typical trace of worms and ransomware.

### Q22. You block an attacker's address, and the counter of the rule stays at 0. Why?

The connection already exists, and the rule for established connections comes first. Put the block above it or clear the sessions, then look at the counter again.

### Q23. "We have VLANs, so we're segmented." What do you ask?

To see the rules between them. A router that forwards everything makes it one flat network. Then I'd test one connection that shouldn't work.

### Q24. Why limit what servers may send out?

An attacker needs a way out for tools, orders and data. A server has few honest destinations, so a dropped connection to a new one is an excellent alarm.

### Q25. Which sender does SPF check?

The envelope sender, which people don't see. So somebody can pass SPF with a domain of their own and write your director's name into the visible `From`.

### Q26. What does DMARC add to SPF and DKIM?

The link to the visible `From`. One of the two must pass for a domain that belongs to it. DMARC also says what to do on failure, and sends you reports.

### Q27. What does `p=none` protect?

Nothing. It asks receivers only for reports. It's the start, and the way leads to `quarantine` or `reject`.

### Q28. Which false mails still arrive with `p=reject`?

Those from look-alike domains, from hacked real mailboxes, and with only a false display name. DMARC protects your exact domain.

### Q29. An SPF record has 14 `include:` entries. What happens?

Only 10 further DNS lookups are allowed. After that comes `permerror`, so the services late in the list fail, often the newest one. Remove services that you no longer use.

### Q30. DNSSEC or DNS over HTTPS?

DNSSEC signs answers, so a forged one is noticed. DNS over HTTPS encrypts the way to the resolver. Neither blocks bad names. A filtering resolver does that.

### Q31. Can your own firewall stop a DDoS that fills the line?

No, it stands behind the line. The provider or a DDoS service has to stop it earlier. The firewall can help with other kinds, such as a flood of half-open connections (SYN flood).

### Q32. What does an amplification attack need?

A false sender address over UDP, and open servers that give large answers to small questions. Your duty: don't run an open DNS resolver, NTP or memcached server.

### Q33. The ARP table shows two addresses with the same MAC, and one is the gateway. What do you suspect?

Somebody pretends to be the router and stands in the middle. DHCP snooping with dynamic ARP inspection on the switch stops it.

### Q34. `[S.]`, `[R.]` or silence after a `[S]`: what does each tell you?

`[S.]`: the port is open. `[R.]`: it's closed, or a firewall is set to reject. Silence: a drop, or nobody at that address.

### Q35. How do you recognise a beacon in encrypted traffic?

By similar gaps and nearly constant sizes, at night too. That only shows a timer, and most timers are harmless. Count how many machines do it, then find the program.

### Q36. What does a DNS tunnel look like in the log?

One machine asks for very many different, long names under one domain, often with type `TXT`. Normal names are short and repeat.

### Machines, malware and backups

### Q37. `sshd -t` or `sshd -T`?

`-t` checks the syntax. `-T` prints the settings that are really in force. For most settings the first value wins, so a careful line at the end may do nothing.

### Q38. Why did a rule for failed SSH logins go silent after an upgrade?

Since OpenSSH 9.8, those lines come from `sshd-session`. A rule that looks for `sshd[` finds nothing and shows no error.

### Q39. Root changed a file. Which field names the person?

`auid` in the audit log. It holds the user of the original login and survives `su` and `sudo`.

### Q40. What do AppArmor and SELinux ask that file permissions don't?

What this program may do, whoever runs it. So a hijacked web server can't read a file outside its policy, even when the normal permissions would allow it.

### Q41. Why must a domain admin never log in on a normal laptop?

The login can leave usable traces there. Whoever has admin rights on that laptop may pick them up, and they open every computer in the domain.

### Q42. What does somebody with the secret of `krbtgt` have?

They can make a valid ticket for any user, a golden ticket. Change the secret twice, with more than a ticket's life between, while you throw the intruder out.

### Q43. How does Kerberoasting show, and what stops it?

One user asks for tickets to many services in minutes, event 4769 on the domain controllers. The attacker then guesses the service passwords offline. Long random ones stop it.

### Q44. What is a stolen password hash worth where NTLM is allowed?

As much as the password. NTLM accepts proof made from the hash, so nobody has to crack it. Audit who still uses NTLM, then block it.

### Q45. Replication rights are used by a machine that isn't a domain controller. What is it?

Perhaps the server that syncs to the cloud, so check that first. Otherwise it's DCSync: somebody asks for the password data of all accounts. Escalate at once and assume that every password is known. The event is 4662, if auditing is on.

### Q46. Where does Windows write 4624, the successful login?

On the machine that was reached. If you collect only from domain controllers, you miss logins on laptops and servers. Type 10 is remote desktop.

### Q47. What is ClickFix?

A web page asks people to paste a command into Windows, "to prove that you're human". They start the malware themselves, so there may be no file for a scanner to find.

### Q48. An infostealer ran. Why isn't a new password enough?

It also copied session cookies, and those come after the second factor. End all sessions, then change passwords from a clean machine.

### Q49. What does "living off the land" mean for detection?

There is often no bad file, because the attacker uses tools of the system. Look at the context: which program started it, for whom, and where it connects.

### Q50. In 3-2-1-1-0, what are the last 1 and the 0?

One copy that nobody can change or delete for a fixed time, or that's offline. Zero errors in the last restore test. These two matter against ransomware.

### Q51. Why isn't a replica a backup?

It copies the damage too, within seconds. A deleted table or an encrypted file is then gone in both places.

### Q52. RPO or RTO?

RPO: how much data we may lose, measured in time. RTO: how long until it works again. The first decides how often you copy, the second how you restore.

### Q53. "98% of laptops are patched." What do you ask?

98% of what? The tool counts machines that it knows. Compare with a second source, such as the sign-in log, and put that total below the percentage.

### Identity

### Q54. How many break-glass accounts, and how often do you test them?

At least two, each with a security key, outside the rules that could lock you out. Every use raises an alarm. Test them every 90 days and when somebody who knows them leaves.

### Q55. Two conditional access rules in Entra fit one login. Which one wins?

Both must be satisfied, and a block beats everything. There's no order from top to bottom as in a firewall. Try each new rule in report-only mode first.

### Q56. How do you count administrators honestly?

Count everybody who could become one: owners of strong applications, the device management team, backup, build jobs, the help desk. The role list shows only today's members.

### Q57. What does just-in-time access not stop?

A thief who sits in the person's open session and activates the role. So demand a fresh, strong proof at activation. Damage during the active hour stays possible too.

### Q58. What do SSH certificates change when somebody leaves?

Nobody edits 200 servers. The account is closed, so there's no new certificate, and the last one ends within hours. Open sessions still have to be ended by hand.

### Q59. Which step of joiner, mover, leaver fails most quietly?

Removing. Someone without access complains, someone with too much doesn't. Treat a move as a leave plus a join.

### Q60. Password spraying or credential stuffing?

Spraying tries a few likely passwords on many accounts. Stuffing tries pairs that leaked elsewhere. Lockout per account misses both, so count accounts per address and per client.

### Q61. A strange address gets "second factor required". Is that good?

Only half. In Entra, codes 50074 and 50076 mean that the password was right. Change it today, and look for a success after it.

### Q62. How can a passkey user lose the account on the real login page?

By typing a device code that an attacker sent. It approves the attacker's own login. Block that flow, except for named meeting rooms.

### Q63. What is consent phishing?

The victim allows a harmful app to read their mail. No password is stolen, and a password reset doesn't remove the app. Let an administrator approve new apps.

### Cloud

### Q64. AWS runs your database. What is still yours?

Who may reach it, how it's configured, and the data. AWS patches the engine. It doesn't stop you from sharing a snapshot with everybody.

### Q65. All buckets are private. What else can be public?

Database and disk snapshots, machine images, queues, functions, encryption keys. Check every Region. An encrypted database snapshot can't be made public.

### Q66. SCP or RCP?

An SCP limits what your own people and roles can do. An RCP limits what anyone can do to your resources, strangers included. Neither applies to the management account.

### Q67. A role may use `iam:PassRole` on everything. What can it become?

Anything that a passed role can do, if it may also create a function or a server. Limit which roles, and to which service. It never appears in the log under its own name.

### Q68. A trust policy names `123456789012:root`. Who is that?

The whole account, not the root user. Anybody there whose own policy allows `sts:AssumeRole` on this role can take it.

### Q69. Which files did the thief of an AWS key read?

You know only if data events were on for that bucket. They're off by default and cost money. An empty result from a log that was off proves nothing.

### Q70. How long does a copied pod token work?

Up to a year by default, 90 days on EKS, although the file is renewed each hour. It dies with its pod, so save the evidence, then delete the pod.

### Q71. Which verb does `kubectl exec` have in the audit log?

`get` with newer clients, because WebSockets begin with a GET. Match the subresource `pods/exec` and accept `get` and `create`.

### Q72. What does a signed container image prove?

Who released it, and that it's unchanged. It can still have a hole, and it says nothing about what happens while it runs.

### Seeing an attack

### Q73. SIEM or SOAR?

A SIEM collects logs, searches them and raises alerts. A SOAR runs steps after an alert. Automate the collecting of facts first, since it can break almost nothing.

### Q74. What goes into the SIEM, and what into a data lake?

The SIEM gets what a rule needs within minutes. The lake keeps the rest cheaply for investigations. A common shape is 90 days fast and a year cheap.

### Q75. A log source stopped a week ago. Why did nobody notice?

Silence raises no alert. Compare what arrives with a list of what should arrive. A query on the events alone can't show a source that's missing.

### Q76. False positive or benign positive?

False: the rule or its data was wrong, so repair it. Benign: the rule was right and the action was allowed, such as an ordered pentest. That rule needs at most a narrow exception.

### Q77. A rule has been silent for 90 days. Good?

Unknown. A field may have a new name, or an agent has stopped. Trigger it with a harmless real event and wait for the alert.

### Q78. What is Sigma?

An open text format for detection rules. A converter turns a rule into the query language of your product. The rule then lives in Git with its tests.

### Q79. How do you write an exception that isn't a hole?

Tie it to two or three fields, such as account, source and time. Give it an owner and an end date. "Ignore the user `deploy`" helps whoever steals that key.

### Q80. A query runs every five minutes over the last five minutes. What does it miss?

Lines that arrive late, and nobody sees an error. Query by the time of arrival, or look back further and remove doubles.

### Q81. Why are hashes at the bottom of the pyramid of pain?

One changed byte gives a new hash, so it costs the attacker nothing. Addresses and domains cost a little. Behaviour at the top means learning a new way of working.

### Q82. "We searched for the 38 addresses and got zero hits." What is missing?

Which log, which days, which machines. If the group used the addresses until August and your log begins in November, zero was the only possible result.

### Q83. A report is marked TLP:AMBER. Who may read it?

People in your organisation and the clients it protects, if they need it. AMBER+STRICT stops at your organisation. Pasting it into a public AI chat breaks both.

### Q84. How many people does one chair around the clock need?

About 5.5, after leave, illness and handovers. So smaller companies buy the night and keep the decisions.

### Q85. Which number do you never make a target in a SOC?

Closed alerts, or average closing time. People then learn to click. Better: the share of real alerts, time to contain, tested coverage and silent sources.

### Q86. What is a typical mistake of an AI that triages alerts?

It takes an empty search as proof of "harmless". Make it prove harmlessness, plant known cases to test it, and let people close the serious alerts.

### When it is real

### Q87. What did revision 3 of NIST SP 800-61 change?

It dropped the four phases and follows the functions of CSF 2.0. Detect, Respond and Recover are the response, the others prepare it. Learning happens all the time.

### Q88. When do you wait before you cut an attacker off?

When they've been in for weeks with several accounts, and no big harm is likely soon. Waiting needs a responsible name, a limit in hours, and a trigger for cutting at once.

### Q89. Ransomware is running on a computer. Pull the plug?

Cut the network first and leave the power on, because memory holds traces. Power off only what you can't disconnect.

### Q90. Double extortion: what can't a backup solve?

The stolen copy. The criminals threaten to publish it, so legal, customers and authorities are part of the case even if the restore works.

### Q91. What do you restore first after ransomware?

A clean network, then the login system, then protection, logs and the backup system. Business systems follow in an agreed order. Data comes from the last good copy, systems are built new.

### Q92. A mailbox was taken over. In which order do you act?

Block the account, end the sessions, export settings and logs, remove what was added, set new password and login method, unblock, watch.

### Q93. What can survive a password reset?

Some open sessions, connected apps, added login methods and devices, app passwords, mail rules, forwarding and delegates. Check each one.

### Q94. 60,000 euros went to a false account this morning. First call?

The bank's fraud line: recall and freeze, with amount, account and time. Then the police. Hours decide.

### Q95. What do you save first on a hacked server?

What disappears first: memory, then temporary files, then the disk. At the same time, somebody exports logs that will expire soon.

### Q96. A script is dated 14 September. Did the attacker come then?

Unknown. Anybody can set the modify time with `touch`. Compare change time, birth time and an independent log.

### Q97. What does a hash of a disk image prove?

That the copy hasn't changed since the hash was noted. It doesn't prove that the machine told the truth before. Keep the hash away from the image.

### Q98. When do the clocks of DORA and the SEC start?

DORA: 4 hours after rating the incident as major, normally at most 24 after you knew of it. SEC: 4 business days after deciding that it's material.

### Q99. Files were encrypted and nothing was stolen. Can it be a data breach?

Yes. Lost access to personal data is a breach of availability. Whether it must be reported depends on the risk for people, and legal decides. It's recorded either way.

### Holes and tests

### Q100. A hole isn't in KEV. Can it wait?

You can't tell from that. KEV holds what CISA has confirmed. Ask if the system is reachable, if an attack can be automated, and how much control it gives.

### Q101. The fixed library is installed. Why is the server still vulnerable?

The running process has the old file in memory. Restart it, then check from the attacker's side. For a kernel, that means a reboot or a live patch.

### Q102. You patched a VPN gateway whose hole was already in use. Done?

No. The attacker may have been faster. Read the logs that you saved before the update, end all sessions, change the secrets on the device, and look for new accounts and programs.

### Q103. What does a scan with a login see that a network scan doesn't?

Every installed package, so also what an intruder would use next. The network scan shows what a stranger can touch. You need both.

### Q104. A scanner says that a Debian package is too old. Why may it be wrong?

Distributions repair the old version and keep its main number. Compare the full package version with Debian's security information.

### Q105. How can strangers learn the name of your internal test system?

From Certificate Transparency logs. Public certificates are listed there, with their names. Use a wildcard or a private certificate authority for names that must stay private.

### Q106. Pentest, red team, purple team: which question does each answer?

Pentest: what can be broken in this system? Red team: would we notice and stop it? Purple team: which steps do we see, and which not?

### People, rules and suppliers

### Q107. A supplier's mail with a new bank account passes every check. What stops the payment?

A call to a number that you already had, and a second person who releases it. The rule holds for everyone, also when the director is in a hurry.

### Q108. Click rate or time to first report?

Time to first report. The click rate mostly measures how mean the test mail was. One quick report lets you remove the mail from all other mailboxes.

### Q109. Policy, control, evidence?

The policy is the promise, the control keeps it, the evidence proves it. An auditor tests you against your own words, so promise only what you do.

### Q110. Why does an auditor ask for the population first?

The population is every case in the period. From it they pick the sample themselves, not you. A screenshot shows one setting at one moment.

### Q111. By what do you sort suppliers?

By the harm they can do: lose your data, let somebody in, or stop you. A free browser extension that reads every page can come before the biggest invoice.

### Q112. A supplier was hacked. What is your first step?

Find out which token or account they have with you, and switch it off on your side. Then search your own logs and rotate what they could read.

### Q113. You replace mail addresses by their hash. Anonymous?

No, pseudonymous at best. Anybody with a list of addresses can hash them and compare.

### Q114. A company blocks a free AI chat. What often happens next?

People move to private phones and guest Wi-Fi, where nobody sees it. Offer a good tool with a company contract first, then block.

### Q115. Whose account should an AI agent use?

Its own, with an owner, small rights, limits, a log and a stop switch. With an employee's account, nobody can tell later who did what.

### Design and judgement

### Q116. What do you ask first when you're to secure a whole company?

What must work tonight, and who can reach it? Then: what does a lost day cost, and who will do the work? Products come much later.

### Q117. The login service is down. Do you let everybody in for an hour?

No. An attacker would wish for exactly that hour. Open sessions run to their end, new ones wait, and a few critical systems have a prepared emergency way.

### Q118. Which parts of an emergency plan belong on paper?

Phone numbers, the network plan, the restore order, keys and licences. The file share and the wiki may be down, or need the login that's gone.

### Q119. May a night analyst cut off a production server?

Only if it was decided in daylight: which systems, by whom, after how many minutes without an answer. Then thank them for a false alarm too.

### Q120. Who decides about paying a ransom?

Management, with lawyer, insurer and police. You bring facts: can we restore, how long does it take, what was stolen. Paying a group under sanctions can be illegal.

## Recap

- Take one group at a time. Say the answer aloud before you open it, because reading feels like knowing.
- Write down the ones you missed, and repeat only those. What you miss twice needs its topic: Overview, Traps and Recap.
- Give each answer its second half: what it proves, and what it doesn't.
- Practise look-alike words in pairs: EDR and MDR, SCP and RCP, contained and removed, false and benign.
- With every deadline, say what starts the clock. With every statistic, say whose it is.
- Direct answer, its limit, stop. Ten seconds are enough.
- Prepare one true story: something you noticed, missed or repaired, and what you still don't know about it.
- Stop an hour before bed. Tomorrow, repeat the missed ones once and close the page.
