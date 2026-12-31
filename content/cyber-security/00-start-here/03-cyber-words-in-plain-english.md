---
title: Cyber Words in Plain English
summary: "About 120 words from security teams, vendors and incident calls in one or two plain sentences each, grouped by theme, and 14 questions about terms that interviewers ask you to tell apart."
level: core
tags: [cyber-security, glossary, vocabulary, soc, communication]
checked: 2026-12-30
---

## Overview

A company with 120 laptops and servers asks for protection and gets two offers from the same supplier:

```text
Offer A   EDR for 120 devices     3.90 euros a month per device
Offer B   MDR for 120 devices    11.50 euros a month per device
```

"It's the same product with a different letter", says the summary for the managing director. They take A. Some weeks later, the console shows this:

```text
Sunday  03:20   HIGH   SRV-02   Attempt to read stored logins
Monday  08:05   opened by: office@
```

Nothing was broken. EDR is a program that watches a device and raises alerts. MDR is a service: **people** who read these alerts day and night and act on them. The letter was the difference between a message and somebody who gets up. In this case it was worth 28 hours and 45 minutes.

Security is full of such words. Many come from vendors, who like three letters. This page gives each one or two plain sentences and says where the track explains it. Skim it once, and come back when a word stops you.

Interviewers rarely ask for a definition. They ask for the **difference** between two words that sound alike, and what follows from it. The questions at the end practise that.

Words about web attacks, login protocols, rights and cryptography are in Security Words in Plain English, in the App & API Security track. So are CVE, CVSS, EPSS, KEV and zero-day, the words for known weaknesses.

## One message, taken apart

This is what an incident channel can look like:

> "IOC sweep is clean, but EDR sees a second beacon. Two hosts contained. Dwell time about nine days, and we can't rule out exfil."

```mermaid
flowchart TD
  A["Attacker's server (C2)"] -->|"orders"| B["Infected laptop"]
  B -->|"beacon, every few minutes"| A
  B -->|"lateral movement"| C["File server"]
  C -->|"exfiltration"| D["Storage of the attacker"]
```

- **IOC sweep:** we searched all machines for known traces, such as a file or an address.
- **Clean:** nothing found. That means these traces aren't there. Others may be.
- **Beacon:** an infected machine that calls its controller again and again: "Any orders?"
- **Contained:** the two machines can only talk to our own security tool.
- **Dwell time:** how long they were inside before we noticed.
- **Can't rule out exfil:** we have no proof that data was copied, and no log that would show the opposite.

In plain words: "We've found a second infected machine that our first search missed. Both are cut off. Somebody was inside for about nine days. We don't know yet if they took data."

## The words, by theme

The last column names the topic of this track that says more, in a short form.

### How attacks unfold

| Word | Plain meaning | Subject |
| --- | --- | --- |
| Threat actor | The person or group behind an attack | How attacks unfold |
| APT | A patient, well-equipped group, often working for a state | How attacks unfold |
| Kill chain | An attack described as a series of steps, each of which can be stopped | How attacks unfold |
| MITRE ATT&CK | A public catalogue of what attackers do, with numbers for each method | How attacks unfold |
| Tactic, technique | The aim of a step (stay inside) and the way to do it (a new task that starts daily) | How attacks unfold |
| TTP | Tactics, techniques and procedures: how a group usually works | Threat hunting |
| Initial access | The first way in | How attacks unfold |
| Persistence | What makes sure that they can come back after a restart or a new password | How attacks unfold |
| Lateral movement | From one machine or account to the next | How attacks unfold |
| Command and control (C2) | The attacker's server from which infected machines get orders | How attacks unfold |
| Beacon | The regular call of an infected machine to that server | Reading network traffic |
| Exfiltration | Getting data out | How attacks unfold |
| Dwell time | Time between the break-in and the moment when it's noticed | How attacks unfold |
| Living off the land | Using tools that are already on the machine, so that no strange file appears | Malware and endpoints |

### Malware

| Word | Plain meaning | Subject |
| --- | --- | --- |
| Malware | Any software made to do harm | Malware and endpoints |
| Virus, worm | A virus needs a file or program that somebody starts. A worm spreads by itself | Malware and endpoints |
| Trojan | Looks useful, does something else | Malware and endpoints |
| Loader | A small program that only brings in the next one | Malware and endpoints |
| Infostealer | Copies saved passwords and session cookies, then often disappears | Malware and endpoints |
| Ransomware | Encrypts data and asks for money | Ransomware |
| Double extortion | They also copy the data and threaten to publish it | Ransomware |
| Wiper | Destroys data. There's nothing to pay for | Malware and endpoints |
| Rootkit | Hides itself and others deep in the system | Malware and endpoints |
| Botnet | Many infected devices under one control | Network attacks and DDoS |

### People as the way in

| Word | Plain meaning | Subject |
| --- | --- | --- |
| Social engineering | Getting somebody to do what helps the attacker | Social engineering |
| Phishing, spear phishing | Fake messages to many people, or to one chosen person | Social engineering |
| Vishing, smishing | The same by phone, or by text message | Social engineering |
| BEC | Business email compromise: a real or imitated mailbox is used to redirect a payment | Account and email compromise |
| Pretext | The invented reason for the contact: "I'm new in IT" | Social engineering |
| Deepfake | A generated voice or face that imitates a real person | Social engineering |
| Adversary in the middle | A page between you and the real login that passes on everything, the code included | Attacks on identity |
| Password spraying | A few likely passwords, tried on many accounts | Attacks on identity |
| Consent phishing | Getting somebody to allow a harmful app into their account | Attacks on identity |
| Insider threat | Harm by somebody with legitimate access, on purpose or not | Joiners, movers, leavers |

### Networks

| Word | Plain meaning | Subject |
| --- | --- | --- |
| Perimeter | The border between inside and outside. It has many holes today | Firewalls and segmentation |
| DMZ | A zone of its own for servers that the internet may reach | Firewalls and segmentation |
| Segmentation | Walls inside the network | Firewalls and segmentation |
| East-west, north-south | Traffic between internal machines, and traffic in and out | Networks for defenders |
| Egress filtering | Rules for what may go out | Firewalls and segmentation |
| IDS, IPS | A system that reports suspicious traffic, and one that also blocks it | Networks for defenders |
| NDR | Watches network traffic for unusual behaviour | Networks for defenders |
| Flow log | Who talked to whom, when and how much. Not what was said | Networks for defenders |
| Protective DNS | A name server that refuses to answer for known bad names | DNS and email security |
| SPF, DKIM, DMARC | Three checks against mail with a false sender, each with an entry in DNS | DNS and email security |
| DDoS | Overload from many sources at once | Network attacks and DDoS |
| ZTNA | Access to one application after a check of person and device, instead of a whole network | Firewalls and segmentation |

### Machines

| Word | Plain meaning | Subject |
| --- | --- | --- |
| Endpoint | A device on which people or programs work: laptop, phone, server | Malware and endpoints |
| EDR, XDR | Software that records and judges behaviour on endpoints. XDR adds mail, accounts, cloud | Malware and endpoints |
| MDR | People who watch these alerts for you | Running a SOC |
| Hardening | Switching off and limiting what isn't needed | Linux hardening |
| Baseline | The agreed safe settings. Also: what's normal | Linux hardening |
| Allow list | Only named programs may run, everything else may not | Malware and endpoints |
| MDM | Management of phones and laptops from one place, including remote wipe | Devices, patching, backups |
| Active Directory, domain | Microsoft's central directory of users and machines. A domain is the group that shares one | Windows and Active Directory |
| Domain controller | The server that keeps this directory and checks logins | Windows and Active Directory |
| Group policy (GPO) | Settings that a domain sends to its machines | Windows and Active Directory |
| LAPS | Gives each Windows machine its own changing administrator password | Windows and Active Directory |
| Immutable backup | A copy that nobody can change or delete before a date | Devices, patching, backups |

### Accounts

| Word | Plain meaning | Subject |
| --- | --- | --- |
| Identity provider (IdP) | The service where everybody in the company logs in | Company identity |
| Conditional access | Rules at login: who, from which device, from where, to what | Company identity |
| Break-glass account | An emergency account for the day when the normal login fails | Company identity |
| Service account | An account for a program. Often old, strong and forgotten | Company identity |
| Privileged account | An account that can change systems or other accounts | Privileged access |
| PAM | A system that keeps administrator logins, lends them out and records their use | Privileged access |
| Just in time | Rights on request and for a short time, instead of for ever | Privileged access |
| Bastion, jump host | The one guarded machine through which administrators go | Privileged access |
| Joiner, mover, leaver | The three moments at which rights must change | Joiners, movers, leavers |
| Segregation of duties | One person can't both request and approve | Joiners, movers, leavers |

### Cloud

| Word | Plain meaning | Subject |
| --- | --- | --- |
| Shared responsibility | The provider protects the building and the service, you protect your settings and data | Cloud security basics |
| Misconfiguration | A setting that opens more than you meant | Cloud security basics |
| CSPM | A tool that compares your cloud settings with rules | Cloud security basics |
| CNAPP | A bundle of cloud tools: settings, rights, containers, code | Cloud security basics |
| Privilege path | A chain of small rights that ends at administrator | Cloud identity |
| Guardrail | A rule for a whole organisation that an account can't lift by itself | Cloud security basics |

### Seeing

| Word | Plain meaning | Subject |
| --- | --- | --- |
| SOC | The team that watches and reacts | Running a SOC |
| SIEM | Collects logs in one place, searches them, and raises alerts | Logs and SIEM |
| SOAR | Runs prepared steps when an alert comes, such as "lock the account" | Logs and SIEM |
| Detection rule | Describes which events should raise an alert | Writing detections |
| Sigma | An open format for such rules, independent of the product | Writing detections |
| Tuning | Changing a rule so that it raises fewer false alerts and still finds the real ones | Writing detections |
| False negative | A real attack without an alert | Triaging an alert |
| Triage | The quick decision: harmless, real, or look closer | Triaging an alert |
| Threat hunting | Searching without an alert, from an idea about what could be there | Threat hunting |
| IOC | A trace that points to a known attack: a file fingerprint, an address, a name | Threat hunting |
| Threat intelligence | Knowledge about attackers that changes what you do | Threat hunting |
| Honeypot, canary | Bait. Nobody has a good reason to touch it, so each touch is a signal | Design logging and detection |

### Reacting

| Word | Plain meaning | Subject |
| --- | --- | --- |
| Incident | Something that harms us or probably will, so that we act by plan | Incident response |
| Containment | Stopping it from spreading | Incident response |
| Eradication | Removing the attacker and every way back | Incident response |
| Playbook | The prepared steps for one kind of case | Running a SOC |
| Tabletop exercise | An incident played in a meeting room | Tabletop exercises |
| Forensics | Securing and reading traces so that others can rely on them | Forensics basics |
| Chain of custody | A record of who had a piece of evidence, when, and what they did with it | Forensics basics |
| Out-of-band | On a channel that the attacker can't read | Incident response |

### Rules and risk

| Word | Plain meaning | Subject |
| --- | --- | --- |
| CIA | Confidentiality, integrity, availability: secret, unchanged, there when needed | Controls and defence in depth |
| Zero trust | Being inside the network proves nothing. Each access is checked | Controls and defence in depth |
| Risk register | The list of risks with owner, decision and date | Risk management |
| Residual risk | What's left after the measures | Risk management |
| Risk appetite | How much of it the management is willing to carry | Risk management |
| Compensating control | A second-best measure where the right one isn't possible | Controls and defence in depth |
| Attack surface | Everything that an attacker could try as a way in | Scanning and attack surface |
| ISO 27001, SOC 2 | A standard with a certificate, and an auditor's report | Frameworks and standards |
| NIS2, DORA | EU laws about security for important sectors, and for finance | Frameworks and standards |
| DLP | Tools that try to stop data from leaving | Privacy and data protection |
| Shadow IT, shadow AI | Tools that people use without telling anybody | AI in the company |

## Pitfalls and interview traps

> [!TRAP]
> **"We were hacked" after every alert.** An alert is a question, "hacked" is an answer. "Incident" starts a chain of calls, so agree beforehand what counts as one. When a case meets that line, say the word early.

> [!TRAP]
> **"No evidence of data theft."** It can mean that you looked in the right log and found nothing, or that there is no log. Say which of the two.

> [!TRAP]
> **The product name as the measure.** "We have zero trust from vendor X." Zero trust is a way to build access. A product can carry a part of it.

> [!TRAP]
> **Three letters in front of a director.** EDR, SIEM and SOAR in one sentence, and nobody asks who reads them at night. "Software that reports" and "people who react" gets a decision.

> [!SENIOR]
> When a word has two meanings in the room, stop and settle it. "Contained" is the best example: for some it means that the machine is cut off, for others that the whole attack is over. In an incident, that misunderstanding sends people home too early.

## Interview questions

### Q1. What is the difference between an event, an alert and an incident?

An event is anything that a system writes down: a login, a started program, a changed file. A company has millions a day, and nearly all are normal.

An alert is an event, or a group of them, that a rule considers worth a look. Somebody has to judge it, and many turn out to be harmless.

An incident is what we've judged to be real and harmful, or probably so. From there on there's a plan: a person who leads, a record, decisions, perhaps duties to inform others.

The border between the last two matters most. If I call something an incident too late, we lose hours. If I call everything an incident, nobody comes running any more. So I like a written threshold with examples, such as "a confirmed login by a stranger is always one".

### Q2. What is the difference between an IDS and an IPS?

Both look at network traffic for signs of an attack. An IDS, a detection system, gets a copy of the traffic and reports. An IPS, a prevention system, sits in the path and can drop the packet.

That one word, "in the path", decides everything else. If the IDS is wrong, somebody reads a useless alert. If the IPS is wrong, a customer can't pay. If the IDS fails, I'm blind. If the IPS fails, the traffic stops, or passes unchecked, depending on how it's set.

So I'd start new rules in reporting mode, look at two weeks of hits, and switch to blocking only for those that are almost never wrong.

Both have the same limit: most traffic is encrypted, so they see addresses, sizes and timing. That's why much of the detection has moved to the endpoints, where the text is readable.

### Q3. What is the difference between antivirus and EDR?

Classic antivirus asks: is this file bad? It compares files with known patterns, and it blocks. It's cheap, needs little attention, and is good against what's already known.

EDR asks: is this behaviour strange? It records what happens on the machine, for example which program started which, which connections were opened. It can raise an alert for a chain without any bad file. And afterwards I can ask questions: on which other machines did this happen last week? I can also cut a machine off from a distance.

Most products today contain both, so the border is one of functions, not of brands.

The price is attention. EDR produces alerts that need a person. A company that buys it and has nobody to read them has paid for a very good recording of its own break-in.

And both see only the devices on which they run. I'd ask for the share of covered machines before I ask for the brand.

### Q4. What is the difference between a SIEM and a SOAR?

A SIEM is about seeing. It collects logs from many systems, brings them into one form, lets me search, and raises alerts when a rule matches.

A SOAR is about doing. It takes an alert and runs prepared steps: look up the address, ask the directory who the person is, open a ticket, lock the account. It saves the ten minutes of clicking that come before each decision.

In today's products they're often sold together, but the order stays. Automation on top of bad alerts makes mistakes faster. I'd first get the rules to a level that the team trusts, and then automate the collecting of facts. That can't do much harm.

Steps that hurt, such as locking an account or cutting off a server, I'd automate only where a wrong decision is cheap and easy to undo. A laptop, yes. The order system, not without a person.

### Q5. What is the difference between a threat, a vulnerability and a risk? Explain it with a VPN device.

The threat is somebody with an aim: groups that break into companies through VPN devices and sell the access. The vulnerability is the weakness: our device has a known hole, and we haven't installed the update. The risk puts them together with our situation: how likely is it that they come to us, and what would it cost?

Take the same hole in two places. On the device that the internet can reach, with the whole company behind it, the risk is high, and I'd update tonight. On a spare device that lies switched off in a cupboard, it's the same vulnerability with nearly no risk.

I can do little about the threat. I can remove the vulnerability. And if I can't do that quickly, I can lower the risk in other ways, for example by allowing only certain addresses or switching the function off.

### Q6. What is the difference between an indicator of compromise and a behaviour?

An indicator is a concrete trace of a known attack: the fingerprint of a file, an address, a domain name. It's precise and easy to search for. It's also easy to change. The attacker compiles the file again, and my indicator finds nothing.

A behaviour is what they have to do in any case: read stored logins, create a new administrator, delete backups. To change that, they'd have to work differently, and that's expensive for them.

I use both, for different moments. When a warning about a current attack arrives, I search for its indicators at once, because it takes ten minutes. For lasting rules I describe behaviour.

The mistake is to be reassured by an empty search. "We've checked the list and found nothing" says that this list isn't here. In the conversation with management I'd add that half-sentence, or they'll hear "we're safe".

### Q7. What is the difference between containment, eradication and recovery?

Containment stops the spreading: the machine is cut off, the account is locked, the connection is blocked. The attacker may still be there, but can't go further.

Eradication removes them and every way back: the second account, the scheduled task, the forgotten login token, the hole through which they came.

Recovery brings the business back: restore, check, connect again in a sensible order, and watch closely for a while.

People like to jump from the first to the third, because everybody's waiting. Then the restored server has the same hole, and they can be back within a week.

In practice the phases overlap. We restore the shop while others still search for a second account. What I insist on is one question before each system goes live: how did they get here, and is that way closed? If nobody can answer it, the system comes back in a separate network first.

### Q8. What is the difference between phishing, spear phishing and business email compromise?

Phishing goes to many people with the same text: your parcel, your password expires. A few click, and that's enough.

Spear phishing is written for one person or team. It uses names, a real project, the right moment. It's much harder to recognise, and with AI it has become cheap to write.

Business email compromise is about money. The attacker has taken over a real mailbox or imitates one, and changes a payment: "Our bank details are new." There may be no link and no file at all, so a filter has nothing to find.

That decides the defence. Against stolen logins, one that can't be passed on helps most, such as a passkey, together with an easy way to report. It also protects our own mailboxes. But if the mail comes from a supplier's real mailbox, our technology sees little. A rule helps: new bank details are confirmed by a call to a number that we already had, and two people release large payments. It holds even when the imitation is perfect.

### Q9. False positive or false negative: which one is worse?

A false positive is an alert without an attack. A false negative is an attack without an alert. For a single case, the missed attack is worse, of course.

Over a year it isn't that simple. If a team gets 300 alerts a day and 295 are wrong, people start to close them after five seconds. Then the real one is closed as well. Too many false positives produce false negatives, in the heads of the people.

So I decide by what the rule protects and what a check costs. For a new domain administrator I accept ten wrong alerts a month, because a check takes two minutes and a miss is a disaster. For a failed login I accept almost none.

What I don't see are the misses, because nobody reports them. So I test: we do something harmless that should raise an alert, and look whether it does. I trust that more than any count of alerts.

### Q10. What is the difference between a penetration test, a red team and a purple team?

A penetration test looks for as many weaknesses as possible in a defined system, in a limited time. The defenders usually know about it. The result is a list.

A red team has an aim, such as "get to the payment system", and tries to reach it without being noticed. It tests whether we'd see it and how we react. Only a few people know. The result is a story with times: we were inside for six days, and this one alert was closed.

A purple team is a way of working: attackers and defenders in one room. One side does a step, the other looks if it was visible, and they repair the rule together.

I'd do them in the opposite order of how exciting they sound. A company that hasn't fixed its basics learns little from a red team, only that it's possible to get in. A penetration test and some purple days bring more for the money. The red team comes when we believe that we'd notice.

### Q11. What is the difference between a VPN and zero trust network access?

A classic VPN puts my laptop into the company network, as if I were in the office. The check happens at the start. After that, I can often reach much more than I need.

With zero trust access I reach one application. A broker checks who I am, whether the device is managed and healthy, and whether I may use this application, and it checks again during the work. The rest of the network stays invisible.

The gain is in the damage. A stolen VPN login opens a network. A stolen login here opens one application, if it even gets past the check of the device.

The price is work. Somebody has to know which people need which applications, and old programs that expect a network connection don't fit easily. So most companies run both for a while.

A VPN isn't bad in itself. With a strong second factor, managed devices and narrow rules inside, it's a decent solution. The worst case is one with a password only and a flat network behind it.

### Q12. What do SPF, DKIM and DMARC each do?

All three rest on entries in the DNS of a domain, and they help the receiver to judge a mail that claims to come from it.

SPF lists the servers that may send for the domain. It checks the technical sender, which the reader doesn't see. DKIM adds a signature to each mail. The receiver gets the key from DNS and sees that the signed parts were not changed on the way.

DMARC ties them to the address that people read. It asks: did at least one of the two pass, and does its domain match the visible sender? It also says what should happen otherwise, nothing, quarantine or reject, and where reports go.

So SPF or DKIM alone doesn't stop somebody from writing our name into the visible field. And DMARC stops only the use of our exact domain. A look-alike domain with one changed letter can pass all three, because it belongs to the attacker.

I'd start with the reports only, find the forgotten newsletter tool, and then move to quarantine. Reject suits domains that only machines use. Where people write to mailing lists, it can stop honest mail, so that's a decision to take knowingly.

### Q13. A customer asks: "Do you have ISO 27001 or SOC 2?" What is the difference?

ISO 27001 is an international standard for how a company manages security: risks, responsibilities, measures, improvement. An accredited body checks it, and we get a certificate for three years with a check each year. It says that the management of security works. It says little about a single system.

SOC 2 is a report by an auditor, common with US customers. The auditor describes our controls for chosen subjects, security always among them, and gives an opinion. A Type 1 report looks at one day, a Type 2 report at a period of several months. There's no certificate, so "SOC 2 certified" is the wrong word.

Which one we need depends on who buys from us. In Europe and Asia they often ask for ISO, in the US for SOC 2.

And I'd tell the customer what they get: the certificate with its scope, or the report under a confidentiality agreement. The scope is the interesting line. It can leave out exactly the product that they buy.

### Q14. What is wrong with this status update?

```text
To: management
We suffered a zero-day APT attack. EDR and SIEM worked as designed.
The incident is contained, no data was exfiltrated.
All IOCs were blocked. The threat is eliminated.
```

It claims a lot and lets nobody check it. "Zero-day" means a hole for which there was no repair yet, and "APT" a patient, strong group. Together they say that nobody could have prevented it. Is that known? Most cases are an old hole or a stolen password. If it comes out later, the whole message loses its value.

"Contained" and "eliminated" are two different things, and one of them is probably a hope. "No data was exfiltrated" is a strong statement. Usually we know that we haven't found signs of it. And for management it's the most important line, because legal duties depend on it.

What's missing: what happened to the business, since when, what isn't known, what's needed from the readers, when the next message comes.

A better version: "Since Tuesday, a stranger has used the account of a colleague. We locked it at 14:10. The account can open 40 customer files. We don't know yet if any were copied. Daily work isn't affected. Please have the data protection officer join at 17:00. Next message at 18:00."

## Recap

- EDR is software that reports. MDR is people who react. Ask of every product who reads it at night.
- Event, alert, incident: written down, worth a look, act by plan.
- IDS reports, IPS blocks, and a mistake costs differently.
- SIEM sees, SOAR does. Automate the collecting first.
- Indicators are easy to search for and easy to change. Behaviour is what they can't avoid.
- Contained isn't removed, and removed isn't recovered.
- "No evidence" needs a second half: did we have a log that would show it?
- DMARC protects your exact domain, not the look-alike.
- ISO 27001 is a certificate, SOC 2 is a report. Read the scope.
