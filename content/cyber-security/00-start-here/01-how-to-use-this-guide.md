---
title: How to Use This Guide
summary: "Seven jobs in cyber security and how their interviews differ, which sections fit which job, a home lab that is legal, plans for 1 day, 1, 4 and 8 weeks, and one formula for an answer."
level: core
tags: [cyber-security, soc, interview, study-plan, career]
checked: 2026-12-30
---

## Overview

A practical round, twenty minutes in. The interviewer reads out an alert: an employee's mailbox has a new rule that forwards everything to an outside address.

```text
Candidate    I'd open the sign-in log and look for a strange address.
Interviewer  It's kept for 7 days. The rule is nine days old.
Candidate    Then the endpoint log of the laptop.
Interviewer  It's a private laptop. We have nothing from it.
Candidate    ...
```

The candidate knew which logs exist. The interviewer wanted to see what happens when they're missing. (A next step would have been the mailbox itself: its own audit records, and which other mailboxes send to the same address.)

Security work in a company is often like this. You have half of the facts, somebody is waiting, and each step costs something. The interviews copy it: they give you a case, and then they take things away.

**Cyber security** in this track means protecting a whole organisation: its networks, machines, accounts, people and cloud. It includes noticing an attack early and working calmly when it's real. You don't need a security job behind you. You need what a senior engineer has: you can read logs, you know how systems talk to each other, and you've been there when something broke. Every term is explained when it first appears.

If you build apps or APIs and want to know about weaknesses in **code**, start with the App & API Security track. This one takes the view of the company that runs the code.

### Your first hour

1. Read this page up to "The interviews", and the part about the law.
2. Read Security for Software Engineers. It follows one attack from the first mail to the ransom note.
3. Skim Cyber Words in Plain English, so that you know where to look.

## The jobs

| Role | Main question | Typical day |
| --- | --- | --- |
| Security engineer | How do we make the safe way the normal way? | Login, laptops, network rules, automation |
| SOC analyst | Is this alert real? | Triage, notes, escalation, often in shifts |
| Detection engineer | How would we notice it? | Writes and tests rules, brings in logs |
| Incident responder | What happened, and how do we stop it? | Timelines, containment, reports |
| Cloud security engineer | Who can reach what in our accounts? | Roles, guardrails, cloud logs |
| GRC specialist | Which risks do we take, and can we prove what we do? | Risk register, audits, suppliers |
| Security architect | How should this be built so that a break-in stays small? | Designs, reviews, standards |

A **SOC** (security operations centre) is the team that watches the alerts of a company, sometimes around the clock. **GRC** stands for governance, risk and compliance: rules, risks and proof.

In a small company, one person does five of these jobs. In a bank, each one is a department. So ask about the size of the team first.

### An honest look at the market

- UK, permanent adverts in the six months to 30 December 2026: 7,435 with "cyber security", 7% more than a year before. For SOC analysts there were 145, up from 42.
- US, January to September 2026: 26% fewer security adverts than a year before. Adverts for penetration testers fell by 46%, "AI security engineer" more than tripled.
- In the ISC2 study of December 2026, 63% said that their team is short of people, and 95% that it lacks a skill. 25% had seen security staff laid off.

"Millions of open jobs" is therefore not a good reason to start. There's demand for people who bring something, and you do: cloud, automation, and knowing how software is really run. In UK adverts for security engineers, cloud security (24%), Azure (18%), AWS (15%) and Python (13%) are named often.

The sources are a UK job site, a staffing company, and an organisation that sells certificates. They show a direction, no more.

## The interviews

Few companies publish their process. The table is a pattern from reports by candidates and recruiters. Ask the recruiter about your case.

| Role | Typical rounds | What a senior answer adds |
| --- | --- | --- |
| Security engineer | Fundamentals, scripting, a system to secure | What it costs the people who use it |
| SOC analyst | An alert, live; logs to read | The harmless explanation, and how to rule it out |
| Detection engineer | Parse logs, SQL over log tables, a rule you wrote | How you tested it, and what it misses |
| Incident responder | A case that grows while you talk | Who decides, what is written down, what can wait |
| Cloud security | Roles and policies, a leaked key | The path from one small right to admin |
| GRC | A risk, a supplier, an audit question | Facts from systems instead of a filled-in form |
| Architect | 45 minutes with a drawing | What you'd do first, and what you'd leave out |

Two things come in nearly all of them. **Fundamentals:** what happens in DNS, TCP and TLS, because attacks are visible there. And **behaviour:** a mistake, a conflict, a bad night.

A question that is new in 2026: "The AI triage has closed this alert as harmless. Would you overrule it, and why?" The topics about triage and about running a SOC prepare you for it.

Four questions for the recruiter:

- Is this role about building, watching, or writing rules and reports?
- Are there shifts or on-call duty, and how often does somebody get woken?
- Which systems do you have: Windows domain, Entra ID, which cloud?
- Is there a live exercise, and may I use a search engine or an AI assistant?

### Certificates

| Certificate | Who asks for it |
| --- | --- |
| CompTIA Security+ | Entry level, public sector. The current exam is SY0-801 |
| CISSP | Senior and lead roles. Needs years of experience in the field |
| SC-200, SC-500 | Companies with Microsoft's security tools. AZ-500 ended in August 2026 |
| AWS Security Specialty | Cloud roles. The current exam is SCS-C03 |

They mostly help your CV through a filter. In the room, one alert that you worked through yourself counts for more. With years in software, a cloud certificate usually fits better than the entry level.

> [!SENIOR]
> Say early which kind of company you're thinking of. "In a company with fifty people I'd buy this, in a bank I'd build it" shows that you know that both exist.

## Only your own systems

You'll learn here how attacks look. Trying them on other people's systems is a crime in most countries, also when nothing breaks. Permission means that the system is yours, that its owner agreed in writing, or that a public programme invites tests. How to Use This Guide in the App & API Security track says more about that.

For defenders, four more points matter:

- **The company network isn't yours either.** A scan that you start out of interest can stop an old machine, and it looks like an attack to your colleagues. Ask the owner, and agree on a time.
- **Logs are about people.** Who came when, who read what, who wrote to whom. In many countries there are rules about what an employer may look at, and a works council may have a say. Look only at what the case needs, and write down why.
- **Don't go after the attacker.** Logging in to the server that the stolen data went to is access without permission as well. That's a job for the police.
- **Leave real malware alone.** The traces it leaves are published, and reading those is enough.

> [!WARNING]
> This page isn't legal advice. If another country, employee data or a customer is involved, ask somebody who is qualified.

## A home lab that is legal and small

Three small set-ups cover most of this track.

### 1. A server that gets attacked by you

Two containers in a network without a way out. The first is an SSH server with one real user. Save this as `server.sh`:

```bash
ssh-keygen -A
adduser -D ana && echo 'ana:correct-horse' | chpasswd
exec /usr/sbin/sshd -D -e
```

The second tries one wrong password for five names. Save it as `guess.sh` in the same folder:

```bash
printf '#!/bin/sh\necho summer2026\n' > /tmp/pw && chmod +x /tmp/pw
export SSH_ASKPASS=/tmp/pw SSH_ASKPASS_REQUIRE=force
for name in admin test backup oracle ana; do
  ssh -o StrictHostKeyChecking=no -o NumberOfPasswordPrompts=1 $name@server true
done
```

Now run both, in a network that Docker marks as internal:

```bash
docker network create --internal lab
docker run -d --name server --network lab -v "$PWD:/lab:ro" \
  nicolaka/netshoot sh /lab/server.sh
sleep 3
docker run --rm --network lab -v "$PWD:/lab:ro" \
  nicolaka/netshoot sh /lab/guess.sh
docker logs server
```

The end of the log, from a run with OpenSSH 10.3:

```text
...
Invalid user oracle from 172.19.0.3 port 33648
Could not get shadow information for NOUSER
Failed password for invalid user oracle from 172.19.0.3 port 33648 ssh2
Connection closed by invalid user oracle 172.19.0.3 port 33648 [preauth]
srclimit_penalise: 172.19.0.3/32: activating ipv4 penalty of 19.747 seconds ...
drop connection #0 from [172.19.0.3]:33652 on [172.19.0.2]:22 penalty: ...
```

The fifth name, `ana`, is the only one that exists, and it isn't in the log. After four failures, the server refused the address before a name was sent. If you count "attacked accounts" here, you get four and miss the one that matters.

Clean up with `docker rm -f server` and `docker network rm lab`.

### 2. A rule, tested on recorded events

A **detection rule** says which events should raise an alert. **Sigma** is an open format for such rules, and `sigma-cli` can run them on a file, without any monitoring product. Install it with `pipx install sigma-cli`.

```yaml
title: Console login without a second factor
logsource:
  product: aws
  service: cloudtrail
detection:
  login:
    eventName: ConsoleLogin
    responseElements.ConsoleLogin: Success
    additionalEventData.MFAUsed: "No"
  condition: login
falsepositives:
  - Single sign-on, where the second factor is checked elsewhere
level: high
```

The file `events.jsonl` holds three events: a login with a second factor, a failed one without, and a successful one without.

```bash
sigma match -f jsonl --product aws --service cloudtrail \
  -e events.jsonl rules/
```

```text
2026-12-28T23:41:52+00:00 [high] Console login without a second factor (-)
  event: events.jsonl#3
...
3 events processed, 1 match of 1 rule.
```

Then change one thing: what if the field is missing in an event? A rule that you've seen failing is one that you can talk about.

### 3. Your own cloud account

Open a small account, put a budget alarm on it, and don't work as root. Then make a user, give it a key, delete both, and find these steps in the event history of CloudTrail. It's free and goes back 90 days. Set the console to the Region `us-east-1` first: calls to IAM, the service for users and rights, are recorded there, wherever you work.

For Windows, Microsoft offers evaluation copies of Windows Server and of Windows 11 Enterprise (90 days): one of each, in two virtual machines, makes a small domain. For a whole monitoring platform there's Security Onion, which is free. Its evaluation set-up wants 8 GB of memory and 200 GB of disk, a full single server 24 GB (December 2026).

After each exercise, write four lines:

```text
I did            five names, one wrong password, one address
I saw            four failed logins, then a dropped connection
I'd have missed  the fifth name: it never reaches the log
Next time        alert on dropped connections too
```

## Which sections for which job

The track has 13 sections and 53 topics. A topic takes about half an hour to read, so plan about 26 hours, and at least as long again for practice.

| Section | What you learn |
| --- | --- |
| 00 Start Here | This page, one attack, the words |
| 01 Foundations | How attacks unfold, controls, risk, standards |
| 02 Network Defence | Segments, mail, DNS, reading traffic |
| 03 Securing Systems | Linux, Windows domains, endpoints, backups |
| 04 Identity and Access | Company login, admin rights, attacks on accounts |
| 05 Cloud Security | Roles, paths to admin, cloud logs, containers |
| 06 Detection and Monitoring | Logs, rules, triage, hunting, a SOC |
| 07 Incident Response | Process, ransomware, mailboxes, evidence, law |
| 08 Vulnerability Management | What to fix first, scans, red teams |
| 09 People and Governance | Phishing, audits, suppliers, privacy, AI |
| 10 Security Architecture Cases | A method and four companies |
| 11 Problem Solving | Logs to read, rules to write, incidents to play |
| 12 Senior and Behavioural | Judgement, true events, revision |

| The job says | Read first | Then |
| --- | --- | --- |
| Security engineer | 01, 04, 03 | 02, 05, 10 |
| SOC analyst | 06, 11, 02 | 03, 04, 07 |
| Detection engineer | 06, 05, 11 | 03, 04, 08 |
| Incident responder | 07, 06, 03 | 04, 05, 11 |
| Cloud security engineer | 05, 04 | 06, 01, and AWS in DevOps & Cloud |
| GRC specialist | 01, 09 | 08, 07, 10 |
| Security architect | 10, 01, 04 | 02, 05, 07 |
| App or API engineer | App & API Security track | 01, 04, 07 of this one |

If you have time for only one section, take **04 Identity and Access**. In most companies, one login opens mail, files, code and cloud. Whoever has the right account doesn't need to break anything.

### How to read a topic

Read it once, slowly, and ask about a company that you know: "Would we have seen this?" Two days later, answer the questions aloud in **Practice mode**, which hides the answers. Before the interview, read only the traps and the recaps.

## Study plans

The 4 and 8 week plans count on an hour each weekday and two or three at the weekend. The plan for one week needs three hours a day, the one for a single day five hours with breaks.

### Four weeks

**Week 1: how attacks work, and accounts**

| Day | Topic |
| --- | --- |
| 1 | Security for Software Engineers |
| 2 | How Attacks Unfold |
| 3 | Controls and Defence in Depth |
| 4 | Company Identity |
| 5 | Attacks on Identity |
| Weekend | Risk Management. Privileged Access and Secrets |

*Practice:* lab 1. Then write down for your present company who can log in from outside, with what.

**Week 2: machines and networks**

| Day | Topic |
| --- | --- |
| 1 | Windows and Active Directory |
| 2 | Malware and Endpoint Protection |
| 3 | Networks for Defenders |
| 4 | DNS and Email Security |
| 5 | Linux Hardening |
| Weekend | Firewalls, Segmentation and Remote Access. Devices, Patching and Backups |

*Practice:* look up the SPF, DKIM and DMARC records of your own domain, and say aloud what they allow.

**Week 3: see it, stop it**

| Day | Topic |
| --- | --- |
| 1 | Logs and SIEM |
| 2 | Writing Detections |
| 3 | Triaging an Alert |
| 4 | The Incident Response Process |
| 5 | Ransomware |
| Weekend | Cloud Security Basics. Cloud Logging and Detection |

*Practice:* lab 2 with a rule of your own, and lab 3.

**Week 4: the interview**

| Day | Topic |
| --- | --- |
| 1 | Vulnerability Management |
| 2 | Social Engineering and Phishing |
| 3 | The Security Architecture Framework, and one case |
| 4 | Read the Logs |
| 5 | One tabletop exercise, with another person who reads the injects |
| Weekend | Senior questions. Behavioural questions. Rapid-Fire Revision |

### Eight weeks

All 53 topics, six to eight a week, in the order of the track.

| Weeks | Sections | Build or try |
| --- | --- | --- |
| 1 and 2 | 00, 01, 02 | Lab 1, a capture of your own traffic |
| 3 and 4 | 03, 04, 05 | Lab 3, and a small Windows domain or a hardened Linux server |
| 5 and 6 | 06, 07, 08 | Lab 2, five rules with tests, a timed restore of your own backup |
| 7 and 8 | 09, 10, 11, 12 | Two cases on paper, one tabletop, mock rounds |

The last two weeks are the fullest, with 16 topics. If you're late, take from section 09 only what the advert names.

### One week

| Day | First half | Second half |
| --- | --- | --- |
| 1 | Rapid-Fire Revision, aloud | Mark five subjects from the advert |
| 2 | How Attacks Unfold. Attacks on Identity | Their questions, aloud |
| 3 | Triaging an Alert | Read the Logs, six extracts |
| 4 | The Incident Response Process. Ransomware | One tabletop, with a clock |
| 5 | Two subjects from the advert | Their questions, aloud |
| 6 | The architecture framework, one case | Three true stories from your work |
| 7 | Recaps of your five subjects | Stop early |

### One day

1. Rapid-fire revision, once through. Write down what you missed (75 minutes).
2. Triaging an alert, and attacks on identity (60 minutes).
3. One subject from the advert that you missed (30 minutes).
4. Six log extracts: say aloud what happened and what you'd do next (60 minutes).
5. Two true stories and the formula below, spoken aloud (45 minutes).

> [!TIP]
> If you fall behind, drop topics and keep the labs. "I tried it, and the log didn't show what I expected" is a better sentence than a definition.

## One formula for any case

Most questions in this field are cases. Five steps fit nearly all of them:

1. **What do I know?** The fact and where it comes from. Not yet what it means.
2. **What could it be?** One harmless explanation and one bad one.
3. **What tells them apart?** The log, the query or the call that decides.
4. **What do I do now, and what does it cost?** Including who has to agree.
5. **What keeps it from coming back, and how would I see it?**

An example: *"A new server appears in our cloud account at night. What do you do?"*

- **Know:** "CloudTrail shows `RunInstances` at 02:14, by the role of our build system."
- **Could be:** "A late build that needs a test server, or somebody who has the role's credentials."
- **Check:** "Is there a build at 02:14? Does the call come from the address our builds use? Is it a Region that we use?"
- **Do:** "If there's no build, I put a deny on the role. It works on open sessions too, and it stops all releases, so I call the platform lead. I cut the server off from the network, take a snapshot and don't delete it."
- **Afterwards:** "Builds get short-lived credentials for one repository, and calls from an unknown network raise an alert."

If you miss a fact, say so in step 3 and name the next best source. That's the answer to the round at the top of this page.

For a design question, use the same thinking in another order: what must not happen, what stops it, what shows it, how do we recover.

## Pitfalls and interview traps

> [!TRAP]
> **Action before evidence.** "I block the account" as a first sentence. The interviewer adds that it's the finance director, in front of investors. Say first what you'd check, and how fast.

> [!TRAP]
> **A tool as an answer.** "We have an EDR for that." Say what it sees, what it doesn't, and who reads its alerts on Sunday.

> [!TRAP]
> **Attack stories without permission.** A scan of the school network, "to show them", costs you the job. They'd give you access to everything.

> [!TRAP]
> **Certainty.** "They didn't take any data." Usually you know only that you have no sign of it. Say which log would show it, and whether you have that log.

## Interview questions

These open and close interviews. The technical ones are in the other topics.

### Q1. What does a security team in a company do all day?

It does four kinds of work.

It prevents: login, updates, network rules, safe defaults. It watches: it collects logs, writes rules, and looks at alerts. It responds: when something is real, it stops it, finds out what was touched, and helps to restore. And it organises: which risks does the company take, what do suppliers get to see, what does an auditor want?

In a small company, that's one or two people plus a service provider. Most of their time goes into prevention and into talking with others, because IT owns the servers, HR knows who leaves, and finance approves payments.

### Q2. What is the difference between cyber security and application security?

Application security looks at the software that we write: is there a permission check in this API, is this library known to be weak? Its partners are developers.

Cyber security, in the wider sense, looks at the organisation. Laptops, mail, the company login, networks, suppliers, people. Much of that is bought and not written. Its partners are IT, HR, legal and management.

An attack doesn't respect the border. Somebody steals a developer's session from a private laptop, reads the source code, finds a key and uses it in the cloud. The first and the last step belong to the company side, the middle to the application side.

So I'd organise them as two teams with one common list of risks and one process for incidents. In a company with fewer than a hundred people, it's often one person.

### Q3. Tell me about yourself. (You come from software or operations.)

Two minutes: now, before, next. A sample to adapt, with only what's true for you:

"I'm a senior engineer. I've built and run backend systems for years, so I know what normal looks like: which service talks to which, what a deploy does to the logs, why something is noisy at three in the morning.

In my last team, I was the one who read the logs when things didn't fit. Twice it was a bug, and once it was a key that we'd leaked. I liked that work: a few facts, a clock, and people who need a clear sentence.

So I've gone deeper. I've written detection rules with tests, played through incidents, and I run a small lab. Now I'm looking for a team in which that's the job."

Then I stop.

### Q4. You have never worked in a security team. Why should we take you?

"Because a large part of the work is engineering, and I bring that. Your rules need tests and versions. Your logs need a pipeline that doesn't lose the important lines. Your cloud accounts need guardrails as code. I've done these things for other purposes.

I also know the people on the other side. When I ask an operations team for a change, I know what it costs them.

What I lack is the experience of many incidents. I've seen outages, not intruders, and an outage doesn't read your messages and change its plan. I've worked on that with exercises and public reports, and I'd like to go along with your responders in the first months.

I'd suggest a simple test: give me one of your old alerts with the raw data, and let me show you how I work."

### Q5. An alert says that a colleague has logged in from a country where we have no office. Talk me through the first five minutes.

I note what I know: account, time, address, and whether the login succeeded. "Succeeded" changes the speed.

Then two explanations. Harmless: a trip, a VPN on the phone, a wrong location in the address database. Bad: somebody has the password or a stolen session.

Checks that need no one else: did the second factor pass, and which one? Is it a device that we know? Was there a login from the usual place an hour before? What happened after it: a new mail rule, a new login method, a large download?

If two of these look bad, I lock the account and end its sessions, and I tell the person by phone, not by mail, because the mailbox may be read. If all look normal, I ask the colleague through a known channel.

I write down times and steps as I go. And I wouldn't wait for certainty: ending a session costs a person two minutes. If the account can move money or run production, I act on less.

### Q6. How much programming does a security engineer need?

Enough to automate what you'd otherwise do by hand twice a week, and to read what others have written.

Concretely: one scripting language, mostly Python, for parsing logs and calling APIs. SQL or a similar query language, because many investigations are joins: this login with that download. And enough of the infrastructure code to check a firewall rule in a pull request.

Detection roles need more. There, rules live in Git, have tests with recorded events, and go through a pipeline. An analyst can start with less and will feel the limit soon.

Reading unknown data matters more than algorithms. The typical task is "here are two million lines, and one of them matters".

### Q7. What is wrong with this home lab?

```text
Server      rented, public address, no firewall
Purpose     "honeypot, to collect attacks"
Login       root / root, SSH and remote desktop open
Logs        on the same server
Plan        download what the attackers drop, run it, watch
```

A honeypot is a system that's meant to be attacked so that you can watch. This one harms others. Within hours or days, somebody will take it over and use it to attack, to send spam or to store stolen things. The address belongs to me, so the complaints do too, and it very likely breaks the hosting company's rules.

The logs are on the machine that the attacker controls, so they can be changed or deleted.

And running unknown malware on a machine with internet access helps it to spread.

If I want to watch attackers, I'd use known honeypot software that only imitates a login, block outgoing traffic, send the logs elsewhere at once, and read the provider's rules first. To learn the log lines, two containers in a closed network are enough.

### Q8. How do you stay up to date without drowning in security news?

I ask of each item: is it used by attackers now, do we have it, and can they reach it? Most headlines fail at the second question.

Weekly, I look at CISA's list of exploited weaknesses and at the advisories for the products at our edge: VPN, firewall, mail, device management. These are few, and they've been a common way in.

Monthly, I read one incident report from a source that was there: the company itself, a responder or an authority. I skip the summary articles. Then I take one step from it and check whether our logs would show it.

Yearly, I read two or three of the large reports, and I read what they count. Mandiant counts its own cases, others count the victims that criminals name on their sites. When two reports disagree, that's often the reason.

### Q9. You don't know the answer to a technical question in the interview. What do you say?

I say it in one sentence, and then I show how I'd find out.

"I haven't worked with Kerberos delegation. I know that a ticket proves who I am to a service. From the name I'd guess that a service may then act for me towards another one, and I'd worry about what happens if that service is taken over. I'd check it in Microsoft's documentation before I touch a setting."

That gives them something to work with, and they can say "right" or "nearly".

What I don't do is fill the silence with words that I can't explain. The next question is always one level deeper, and in this job a confident wrong statement is dangerous. Somebody acts on it at night.

### Q10. Your company can afford either one more security engineer or a monitoring service around the clock. Which one do you recommend?

It depends on what happens with an alert tonight. If nobody looks at it until Monday, I'd take the service first. A single engineer can't watch 168 hours a week, and attackers like Friday evening.

But a service only sees what we send it, and it calls somebody. So I'd check three things before I sign: do they cover the company login and the cloud, not only laptops? May they cut off a machine by themselves? And who here picks up the phone at 03:00?

If those basics aren't there, because half of the laptops aren't managed and old accounts are still open, then the engineer comes first. Watching a house with open doors is expensive.

For a company with 150 people and a normal office, my usual order is: basics with the people we have, then the service, then the engineer. What would change it: we build our own product in the cloud. Then I'd want the engineer sooner, because a service won't repair our roles.

### Q11. Do you have any questions for us?

Yes. These tell me the most:

- "Tell me about the last alert that turned out to be real. Who noticed it, and how long did it take?" I hear whether they look at all.
- "What may the person on duty do at night without asking anybody?" If the answer is unclear, incidents will be slow.
- "When did you last restore something large from a backup?"
- "Which part of security do you think is worse than it should be?" An honest answer is a good sign. "Nothing" isn't.

If there's time: "What happened to the last person who clicked on something and reported it?" It decides whether anybody will report the next one.

## Recap

- The interviews are cases with missing facts. Name the next best source instead of going quiet.
- Read the duties, not the title. In a small company one person does five of the jobs.
- Your engineering counts: automation, cloud, logs, and knowing what normal looks like.
- Only your own systems, or written permission. The company network and its logs aren't yours to play with.
- A lab can be two containers and a file of events. Write down what you'd have missed.
- If you read one section, read Identity and Access.
- One formula: what I know, what it could be, what decides, what I do and what it costs, what keeps it away.
- For weaknesses in code, use the App & API Security track.
