---
title: Running a SOC
summary: "How many alerts four people can really read, why the queue breaks before they're fully busy, which numbers help and which do harm, and what AI does there according to the evidence."
level: senior
tags: [soc, alert-fatigue, metrics, playbooks, automation, ai]
checked: 2026-12-30
---

## Overview

A monthly report shows a curve that everybody likes. The average time to close an alert fell from 27 minutes in September to 7 in November, with the same team. Then somebody groups the same tickets by rule:

```text
rule                        closed  mid_min  notes  real
Login from a new country      1140      0.8      1     0
Mail reported by staff         190     17.4    184    14
Login after many failures       75     27.2     74     2
Malware found on a laptop       62     32.3     61     3
Admin role given                24     25.5     24     1
```

`mid_min` is the median time in minutes, `notes` counts different closing notes. The first rule arrived in October. It was closed 1,140 times in one month, usually in under a minute, always with the same sentence: "expected behaviour, no action needed". Without it, the average in November is 28 minutes. Nobody got faster. The team learned to click, and the number went down.

A **SOC**, security operations centre, is the team that watches a company's systems for attacks and reacts first. It can be a room with 40 people, four colleagues, or a service that you buy. Its scarce resource isn't data or tools. It's **the attention of a few people**, and nearly every good or bad decision there is about how it's spent.

Interviewers ask: "How many people do you need for day and night?", "The team is drowning in alerts, what do you do?", "Which metrics would you show?", "Will AI replace the analysts?".

## How it works under the hood

### Who does what

- **Triage:** look at an alert and decide in minutes: harmless, or a case?
- **Investigation:** follow a case across machines and accounts, and contain it.
- **Detection engineering:** write rules, repair them, delete them.
- **Platform:** keep the logs flowing. A source that stops makes no noise by itself.

Many teams order this in tiers: tier 1 does triage, tier 2 investigates, tier 3 hunts and writes rules. It gives beginners a clear start. It also has a known weakness: those who suffer from a bad rule aren't allowed to change it, and those who may change it never see its alerts.

Smaller teams often drop the tiers. Everybody does triage some of the time, and **everybody may fix a rule**. That fits even better when machines take over part of the first look.

### The arithmetic of attention

Count before you discuss. This is a team of four with one day shift:

```python
people, away = 4, 0.8          # on average one of five days is leave, course, sick
focus = 0.6                    # the rest: meetings, breaks, rules, handover
minutes = people * away * 8 * 60 * focus

mix = [("quick look", 0.70, 4), ("needs a check", 0.25, 15), ("small case", 0.05, 60)]
mean = sum(share * mins for _, share, mins in mix)
print(f"{minutes:.0f} minutes a day / {mean:.2f} per alert = {minutes / mean:.0f} alerts")
```

```text
922 minutes a day / 9.55 per alert = 97 alerts
```

The shares and minutes are assumptions, so measure your own. The order of size is the point: **about a hundred a day for four people**, not a thousand. Every rule that you switch on spends from this budget.

### The queue breaks before 100%

97 is the edge. It's not a good place to work, because alerts don't arrive evenly and some take an hour. The four people above are worth about two who do nothing else, 960 minutes a day. A small simulation shows how long an alert waits, counted in working time. It's one run over 60 days, so near 100% another run gives quite different minutes, but the same shape:

```text
 60 a day: load  60%, median wait   0 min, slowest 5% over   35
 80 a day: load  80%, median wait   9 min, slowest 5% over   82
 90 a day: load  90%, median wait  24 min, slowest 5% over  134
100 a day: load  99%, median wait 125 min, slowest 5% over 1005
110 a day: load 109%, median wait 919 min, slowest 5% over 3134
```

From 80 to 100 alerts is 25% more work and a wait that is more than ten times as long. At 110 the queue never gets empty and grows each day. It's the same curve as a server under load.

Plan for 70 to 80%. The rest isn't waste. It's where rules get repaired, and it's the reserve for the day on which something real happens.

### Day and night

Somebody on duty all the time needs more people than most managers guess. A year has 8,760 hours. A full-time person is there for about 1,700 of them after leave, holidays, courses and illness, and shifts overlap for a handover. That gives **about 5.5 people for one chair** and 11 for two.

One person alone at night is a weak design too: no second opinion, no break. So companies below a certain size choose something else:

- day shift, plus on-call at night for **a few** alerts of the highest kind,
- a provider for nights and weekends,
- colleagues in other time zones ("follow the sun").

Can it wait until morning? In Mandiant's cases of 2025 where one intruder passed the access on to another group, the median time until then was 22 seconds. In 2022 it was over eight hours. So a "small" malware alert on Friday evening needs at least an automatic answer.

### Playbooks, and how far a machine may go

A **playbook** says what to do for one kind of alert: what to look at, who decides, how to contain it. Automation (a tool for it is called **SOAR**) can run parts of it. Decide for each step by two questions: can it be undone, and what does a wrong one cost?

| Step | Example | Who |
| --- | --- | --- |
| Collect | Owner, past logins, file reputation | Machine, always |
| Ask | "Was this you?" by chat | Machine, for low risk |
| Contain, easy to undo | Cut one laptop off, end sessions | Machine, with a limit |
| Contain, costly | Server, director's account, factory | A person |

Start with collecting. It saves minutes on every alert and can break almost nothing. And don't trust "yes, that was me" alone: if the account was stolen, the chat answer may come from the attacker.

### What AI does there, with evidence

In a survey by the SANS Institute in 2026 (444 people in security operations), 79% used AI tools, and 36% had built them into a defined workflow. What do they bring?

- **Mail reports:** in a trial by Microsoft with 167 analysts, an agent that sorted reported mails lifted the analysts' F1 score, which counts misses and false hits together, from 0.53 to 0.93. The total time saved was 11% and not statistically significant. The author works at Microsoft, and in this test the agent made no mistakes.
- **Cloud alerts:** in AWS's own benchmark with 794 cases, the agent recognised 97.1% of the real ones and cleared 73.4% of the false alarms.
- **The danger:** in an independent lab benchmark in October 2026, five simple methods dismissed 40% to 70% of real attacks. When a search came back empty, they closed the alert. A design that had to prove "harmless" missed 3.1%.

So it's good at collecting, summarising, sorting mail and drafting queries. Keep a person for closing serious alerts and for cutting off accounts or servers. And remember that attackers write part of the log: a user agent or a file name can contain text meant for your AI.

## In practice

### Find the rule that eats the day

The table from the beginning comes from one query over the ticket export:

```sql
SELECT rule, count(*) AS closed, round(median(minutes), 1) AS mid_min,
       count(DISTINCT note) AS notes,
       count(*) FILTER (result = 'incident') AS real
FROM tickets
WHERE month(opened) = 11
GROUP BY rule ORDER BY closed DESC;
```

Many closings, few different notes, nothing real: that's a rule nobody reads any more. Don't delete it blindly. "Login from a new country" can be useful when it's joined with a second fact, such as a new device or a new mail rule within an hour.

### A playbook with limits

This isn't the format of a product. It shows what has to be decided before a tool runs it:

```yaml
name: malware-on-laptop
trigger: Endpoint agent reports malware that ran (not only "blocked")
collect: [owner, role, last_logins, same_file_on_other_machines, open_cases]
automatic:
  - action: isolate_laptop
    only_if: "device_type == 'laptop' and not tag('never-isolate')"
    limit: 5 per hour, then stop and call the lead
    undo: one button, by anybody on duty
person_decides:
  - end sessions and change logins of every account used there
  - close as harmless (needs the reason and the proof)
call_at_night: "same file on 3 or more machines, or an admin account"
owner: Mara, detection team
last_exercise: 2026-11-18
```

The **limit** is what saves you on the day the rule itself is wrong. Without it, one bad signature update isolates 400 laptops in ten minutes, and your own defence is the outage.

### How much a sample finds

An agent closes alerts on its own, and you check some of them. How many do you need to check? Suppose 2,000 alerts a month, 20 of them real, and an agent that closes 73.4% of the harmless ones:

```python
from math import comb

false_closed = round(1980 * 0.734)          # harmless alerts that the agent closes
for missed in (1, 2, 8):                    # real attacks among what it closed
    closed = false_closed + missed
    p = [1 - comb(closed - missed, n) / comb(closed, n) for n in (50, 100, 300)]
    print(f"{missed} missed in {closed}: " + ", ".join(f"{x:.0%}" for x in p))
```

```text
1 missed in 1454: 3%, 7%, 21%
2 missed in 1455: 7%, 13%, 37%
8 missed in 1461: 24%, 43%, 84%
```

The columns are the chance to find at least one mistake with 50, 100 and 300 checks. With 100 checks and two missed attacks, you see nothing in 87% of the months. **A clean sample is weak proof.**

So add a second test: plant alerts whose answer you know, from purple team tests or old real cases, and count how many the agent closes. The same works for people.

### Numbers that help, numbers that harm

| Helps | Harms as a target |
| --- | --- |
| Share of real cases per rule | Alerts closed per person |
| Time from event to containment, for real cases | Average time to close all alerts |
| Sources that went silent, and for how long | Volume of logs collected |
| Which attack steps we would see, tested | Number of rules |
| Share of the week spent on improving rules | "Attacks blocked": 4 million |

The right column isn't false. It becomes harmful when people are judged by it, because each of these numbers can improve while the work gets worse. In the SANS survey, the most used metric was the number of incidents handled (70%). Shown alone, it says how much came in, not how well you did.

## Pitfalls and interview traps

> [!TRAP]
> **"We need more analysts."** Perhaps. First look at which rules produce the work. If one rule makes half of the alerts and has found nothing in 90 days, a new colleague is an expensive filter.

> [!TRAP]
> **Judging people by closed alerts.** You'll get closed alerts. The person who spends three hours on the one strange login looks worst in this statistic and may be your best.

> [!TRAP]
> **Buying a service and thinking that the job is gone.** A provider sees the alert. Who can switch off the shop's server at 3 am, and who knows whether the login of the finance director is normal? That stays with you, day and night.

> [!TRAP]
> **Automation without a limit.** Every automatic block needs an "at most", a list of machines it never touches, and an undo. Your own tool can stop the company faster than most attackers.

> [!SENIOR]
> Give the team a right to say no. A new rule comes with an owner, an expected number of alerts a week and a test. If it makes three times as many, it goes back to its author without a discussion. That agreement often does more against alert fatigue than another product, and the lead can decide it today.

## Interview questions

### Q1. What does a security operations centre do, and which roles does it have?

It watches the company's systems for signs of an attack, decides quickly what's real, and takes the first steps to stop it. It works all the time, unlike an incident response team that comes together for a serious case. In small companies they're the same people.

The work has four parts. Triage is the first look at an alert. Investigation follows a real case over several machines and accounts. Detection engineering writes and repairs the rules. And somebody runs the platform, because a log source that stops sending is a blind spot which doesn't report itself.

Large teams use tiers, from beginners to experts. It gives a clear path, but it can separate the people who suffer from a bad rule from those who can change it. In a small team I'd let everybody do both.

What it isn't: the place that patches servers or writes policies. It needs people in IT and in the product teams who act when it calls.

### Q2. Management wants monitoring around the clock with our own people. How many do you need, and what do you suggest?

For one chair, about 5.5 people. A year has 8,760 hours, and one person works around 1,700 after leave, holidays, training and sickness. Shifts must overlap for a handover. With two chairs, so that nobody is alone at night, it's eleven. Then somebody leaves, and it's ten.

For a company of a few hundred people I wouldn't build that. I'd suggest our own team during the day, because they know the business, and a provider for nights and weekends with a clear right to act: isolate a laptop, end sessions, call us for servers.

Parts can run without people. If malware runs on a laptop at 2 am, the tool cuts it off, and somebody looks at eight.

And I'd ask what we want to protect at night. If the answer is three systems, a few very good alerts with on-call may be enough. The number of 5.5 is useful, because it turns a wish into a price.

### Q3. Four people get 160 alerts a day and can handle about 100. What do you do this week and this quarter?

This week I make the overload visible and choose what we don't read. Otherwise chance chooses. I sort rules by risk: endpoint malware, admin rights and reported mails first. For the noisiest rule without a real case in 90 days, I switch the alert off, keep the data, and write down who decided it.

I'd count alerts per rule with the minutes they take. Usually two or three rules make half of the work.

This quarter I fix these: join two weak signals into one good one, exclude known scanners and admin tools with an end date, group repeats for one machine into one alert. Then I automate the collecting, so that an analyst starts with owner, history and device already in the ticket.

The target isn't 100. At full load the waiting time explodes, because alerts come in waves. I'd aim for 70 to 80.

If it's still too much after that, I have numbers that justify a person or a provider.

### Q4. What is alert fatigue, and how do you recognise it before something is missed?

It's what happens to people when most alerts are harmless: they stop reading and start closing. It isn't laziness. It's a normal reaction to a signal that's nearly always wrong.

I recognise it in the tickets. The same closing note again and again, times under a minute for something that needs five, one rule with hundreds of closings and no case. People also build their own mail filters, and new colleagues learn "that one you can ignore".

A direct test is to plant a harmless alert of a real kind and see what happens to it. I'd announce that we do this, so it's a test of the system and not a trap for a person.

The cure is fewer and better alerts: delete, combine, group, give context. Rotating people helps for a while. Telling them to be more careful doesn't help at all.

And I'd make it a rule that everybody can send a bad rule back to its owner.

### Q5. Which metrics would you use for a security operations team, and which would you avoid?

I'd use few, and each with a decision behind it.

For quality: how many alerts of each rule were real. That tells me what to repair. For speed: time from the first event to containment, only for real cases, as a middle value and the slowest ones. For coverage: which steps of a typical attack we tested this quarter, and which of them we saw. For health: how long log sources were silent, and how much of the week went into improving rules.

I'd avoid alerts closed per person and the average time to close. Both get better if people stop thinking. "Blocked attacks" in the millions is mostly scanners on the internet and says nothing.

For management I'd show three sentences and two numbers, for example: "We'd see 9 of the 14 steps we tested, it was 6 in spring. Containment took 48 minutes in the middle case. The largest gap is cloud logins."

And I watch what people do when a number becomes a target.

### Q6. What is wrong with this automatic playbook?

```yaml
trigger: any alert with severity high
steps:
  - isolate_host: "{{ alert.host }}"
  - disable_user: "{{ alert.user }}"
  - reset_password: "{{ alert.user }}"
  - close_alert: "handled automatically"
```

It acts at once, on everything, without a limit, and then hides what it did.

"High" is a label that any rule author can set. One wrong rule could isolate every server and disable every administrator, including those who'd repair it. An attacker who understands it could even use it to lock people out.

It treats all hosts the same. For a laptop, isolation is cheap. For the database of the hospital it's an incident of its own.

The alert may name a service account, and disabling that one can stop an application.

A new password doesn't always end existing sessions, so the attacker may stay logged in. And closing the alert means that nobody asks how it happened or which other machines are affected.

I'd limit the trigger to one well-tested rule, isolate laptops only, at most five an hour, exclude listed machines and accounts, end sessions, and leave the ticket open for a person.

### Q7. What would you automate first, and what would you leave to a person?

First the collecting. For every alert somebody looks up the same things: who owns the machine, what's the person's job, where do they normally log in, has this file been seen elsewhere, is there an open case. That takes five minutes by hand, is boring, and a mistake does no damage. It also makes triage more even between people.

Second, actions that are cheap to undo: cut a laptop off the network, end sessions, move a mail from all inboxes into quarantine. They get a limit per hour and an undo.

I leave to a person what's expensive or hard to reverse: servers, production accounts, anything that customers notice. The same goes for closing a serious alert.

I'd run every automation for two weeks in a mode where it only writes what it would have done. Then we compare it with what people decided. If they differ in three of fifty cases, those three are the interesting part.

### Q8. A company with 300 employees has no security team. Should it build a SOC or buy one?

Buy the watching and keep the responsibility. With 300 people it can't staff nights, and one or two hired analysts would be alone with everything.

I'd look for a managed detection and response service, which watches the endpoints, the identities and the cloud, and may act. The words in the contract decide its worth. Do they only send mails, or may they isolate a laptop at 3 am? How fast? Do we see their notes and rules? Who owns the logs, and do we get them if we leave?

Inside I need one person who owns it: knows the systems, answers the provider's questions, and follows up what they find. And there must be a list of people who pick up the phone at night and may decide.

Then we test it twice a year with a harmless exercise and see when the call comes.

What I wouldn't do is buy a SIEM, the central log search, and hope. Without people to write rules and read alerts, it's a costly archive.

### Q9. Where does AI help in a security operations centre today, and where would you not rely on it?

It helps with reading and writing: collecting facts for an alert, summarising a long case, sorting mails that employees reported, drafting a query. There the evidence is decent. In one trial by Microsoft, the F1 score for sorting reported mails rose from 0.53 to 0.93, though the time saved wasn't significant, and it was their own product.

I don't rely on it for closing serious alerts by itself. A lab test in October 2026 found that simple set-ups dismissed 40% to 70% of real attacks, often because a search returned nothing and the model read that as "harmless". A design that had to bring proof missed about 3%.

So I'd demand a reason and evidence for each closing, and "no data" must lead to a person. I'd plant known cases to measure it, and keep the switch-off of accounts and servers with people, or within narrow limits.

One more point: attackers write part of the text in our logs. It's untrusted input for the model, and its rights should be small.

### Q10. An AI agent now closes 70% of your alerts by itself. How do you know that it doesn't close real attacks?

Checking a random sample is the obvious answer, and it's weaker than it looks. Suppose it closed about 1,450 alerts this month and two were real. If I check 100, I'd find one of them with a chance of only 13%. A clean sample would calm me for no reason.

So I use several ways. I plant known cases every week, from old incidents and from our own harmless tests, and count how many it closes. That gives a number quickly.

I don't draw the sample evenly. I take more from what would hurt: administrators, servers, closings with little evidence, and kinds of alerts it hasn't seen before.

I look backwards. For each real incident found in another way, I ask whether there was an alert that the agent had closed.

And I limit what it may close. Low-risk kinds, yes. Everything about admin accounts goes to a person. If the planted cases show more than a miss or two, its rights shrink until it's repaired.

### Q11. You take over a SOC: three of eight analysts resigned this year, 300 alerts a day, morale is low. What do you do in the first 90 days?

I listen first. I sit next to people for a week and do triage myself. It shows me more than any report, and they see that somebody cares.

In the first month I take work away. I look at alerts by rule, switch off or repair the worst ones, and I sign for that risk myself, with a list for my manager. Going from 300 to 150 is often possible, because a few rules make most of the noise. I also stop the ranking by closed alerts, if there's one.

In the second month I change the job. Everybody gets a fixed day a week for something else: rules, a hunt, a tool, a course. Nights go to a provider or are shared more fairly.

In the third month we make it last. New rules need an owner and an expected volume. We run one exercise with the IT teams, because analysts also leave when nobody acts on what they find.

I'd measure people leaving, share of real alerts and time to contain. And I'd ask the three who left why.

## Problem solving

### Problem 1: Sort these five rules

A team can work about 77 hours a week on alerts. This is what five rules cost. What do you change, in which order, and how many hours do you win?

| Rule | A week | Minutes each | Real in 90 days |
| --- | --- | --- | --- |
| Login from a new country | 285 | 4 | 0 |
| PowerShell with encoded text | 40 | 15 | 2 |
| Malware blocked by the agent | 120 | 3 | 1 |
| Member added to an admin group | 6 | 20 | 1 |
| DNS query for a new domain | 210 | 5 | 0 |

#### Solution

Hours a week, in order: 19, 10, 6, 2 and 17.5. Together that's 54.5, about 70% of the time, for four real cases in three months.

1. **DNS for a new domain** isn't an alert. New domains are normal. Make it a daily list, joined with "few machines, regular calls". Ten minutes a day, so under an hour a week.
2. **New country:** alert only with a second fact: also a new device, or a change to login methods or mail rules within an hour. Suppose 20 a week are left: about 1.3 hours.
3. **PowerShell with encoded text:** it has found two real cases, so it stays. Management tools use the same trick. Exclude them by exact signed script and by machine, with an end date. Suppose 15 a week: 3.75 hours.
4. **Blocked malware:** group by laptop. One blocked file is a note. A second one within a day, or one on a server, is an alert, because something keeps bringing them. Suppose 30 a week: 1.5 hours.
5. **Admin group:** don't touch the number. Add the ticket number to the alert, so it takes less time.

The result is about 9.5 hours instead of 54.5. Then test each changed rule with a harmless event before you're proud of it, and look at the two real PowerShell cases: would the new version have found both?

### Problem 2: The handover that lost a case

At 21:40 an analyst sees a strange login of a payroll clerk and writes in the chat: "Weird login payroll, looking into it." At 22:00 the shift changes. At 09:00 the clerk calls: her salary went to a different account. What was missing, and what does a better handover look like?

#### Solution

Nobody owned the case after 22:00. The chat line has no name, no open question and no next step, and the night shift had no reason to read it as work.

A case isn't handed over by a message. It's handed over when the next person says "I have it".

```text
CASE 5121  open  owner: Tom (accepted 21:58)
What:   login of j.weber (payroll) at 21:31, new device, network never seen before
Known:  second factor was approved. No reply from her, phone off
Done:   21:50 account locked, sessions ended, payroll lead told
Not known: did she do it herself? Any change after 21:31?
Next:   check login methods, mail rules and bank details in payroll, now.
        Unlock only after a call to the number on file
```

Two rules follow. A case about money, administrators or health data doesn't wait for an answer from the person: the account is locked first, since a clerk who can't log in for a night costs little. And the shift ends with five minutes together over all open cases, in which each one gets a name.

## Recap

- The scarce resource is attention. Four people read about a hundred alerts a day, not a thousand.
- Plan for 70 to 80% load. Near 100% the waiting time explodes.
- One chair around the clock needs about 5.5 people.
- Many closings, one note, nothing real: that rule is no longer read. Repair or remove it.
- Automate collecting first, then what's easy to undo, always with a limit per hour.
- Don't make closed alerts or average closing time a target. Use share of real alerts, time to contain, tested coverage and silent sources.
- A provider watches. Deciding, knowing the business and picking up the phone stay with you.
- AI collects and sorts well. "No data" must never count as "harmless", and planted cases show more than a sample.
- A handover is done when the next person says that they have it.
