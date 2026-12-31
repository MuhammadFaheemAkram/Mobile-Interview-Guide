---
title: Design Logging and Detection
summary: "2,000 people, 311 GB of logs a day and two analysts: start from the questions, keep everything cheap and only 12% searchable at once, never lose late lines, and spend human minutes as carefully as money."
level: senior
tags: [security, architecture, logging, detection, siem]
checked: 2026-12-30
---

## Overview

```text
CHG-2291   Reduce log volume before the contract is full on the 31st
Done       source "directory sign-ins" switched off (noisy)
Saved      1.8 GB a day
Not done   firewall "permitted" lines, 129.6 GB a day (network team objects)
```

Two people approved the ticket. It saved 0.6% of the volume.

Six weeks later, an account in the claims department downloads 40,000 files in a night. The first question in the call is simple: from where did this account sign in, and since when? There is no answer, because those lines were the 1.8 GB.

Meanwhile, 432 million lines a day report that the firewall let something pass. In two years, nobody has searched them once.

Logs are often chosen by who shouts, what is easy to connect, and what the bill says. This case is about choosing them by **which question they answer**.

> "Design logging and detection for an insurance company with 2,000 people."

A **SIEM** (security information and event management) is the usual product for this: it collects logs from many systems, makes them searchable and runs rules that raise alerts. Buying one takes a month. Deciding what goes in, who reads the alerts, and how you'd know that it went blind is the design.

Interviewers push on five points: what you connect first, why not everything, who is awake at 3:00, what an attacker with administrator rights does to your logs, and how you'd notice that a source has stopped.

The six steps come from the topic The Security Architecture Framework. The topic Design Logging and Metrics at Scale in the DevOps & Cloud track is about logs for engineers. The two may share collectors. They shouldn't share the store or the rights to delete.

## Step 1: Ask first

| You ask | They answer | What it changes |
| --- | --- | --- |
| What would hurt most? | Claims files with health data get out, or everything is encrypted | Two stories to detect, not forty |
| What exists? | A SIEM contract, almost half of it for firewall lines | We redesign what flows, not only the tool |
| Who reads alerts? | Two analysts, office hours | Nights must be bought, and alerts are limited |
| Where do things run? | 2,200 laptops, 300 servers, Active Directory, 12 cloud accounts | Four families of logs |
| How far back must we see? | "The auditor says one year" | 400 days, cheap |
| May we watch employees? | The works council wants to be asked | Rules on who may search for a person |

**Active Directory** is the Windows directory of a company's accounts and computers. The servers that run it are the **domain controllers**, and most logins to Windows machines and file shares are checked by them.

The last line isn't a formality. A log of every web page that a person opened is personal data, and in many countries staff representatives have a say. Ask in week one. If you ask in week ten, they'll stop you, and they'll be right.

**Out of scope:** performance monitoring, business reports, cameras.

## Step 2: What matters, and who attacks

### Start from questions

For the two stories, write down what you'd want to know in the first hour. These seven questions choose the sources:

| Question in the first hour | Answered by |
| --- | --- |
| Who signed in, from where, with which proof? | Company login, domain controllers |
| Who got more rights, or a new key? | Directory changes, cloud control log |
| What ran on this machine, and what started it? | Sensor on the machine (EDR) |
| Where did it connect to? | DNS questions, firewall |
| Which files were read? | Read logs of the file store |
| What did they change to come back? | Directory, cloud, servers |
| Who touched the logs themselves? | The log system's own log |

If a source answers none of them, it needs a very good reason. If a question has no source, you've found a gap, and you know it before the incident.

### Who attacks

| Attacker | Already has | Does to your logs |
| --- | --- | --- |
| Holder of a stolen session | One normal account | Nothing. Looks like a colleague |
| Ransomware group | Administrator rights after some days | Clears logs, stops sensors, deletes copies |
| Insider | Real rights and a reason to be there | Nothing. Every line is a success |

MITRE's ATT&CK list has a whole tactic for the second line since April 2026: **Defense Impairment**, breaking the tools and logs so that defenders can't see or trust them. So the log system is a target, and it gets its own protection.

The third line explains why "alert on errors" fails. For most of these stories, the interesting lines are successes at an odd time, in an odd amount.

### The sums

First the volume. All sizes are assumptions. Measure your own sources for a week before you sign anything.

```python
GB, DAY = 1e9, 86_400
sources = {   # name: (lines a day, bytes a line, goes to the search index)
    "sign-ins and directory":  (2_000 * 300, 3_000, True),
    "cloud control calls":     (1_500_000, 1_500, True),
    "EDR alerts":              (400, 5_000, True),
    "domain controllers":      (6 * 3_000_000, 1_200, True),
    "server logins, sudo":     (300 * 20_000, 400, True),
    "DNS questions":           (2_500 * 10_000, 250, True),
    "reads of customer files": (2_000_000, 1_000, True),
    "firewall, denied":        (400 * DAY, 300, False),
    "firewall, permitted":     (5_000 * DAY, 300, False),
    "web access log":          (800 * DAY, 500, False),
    "EDR raw events":          (2_500 * 80_000, 500, False),
}
```

```python
total = index = 0
for name, (lines, size, hot) in sources.items():
    gb = lines * size / GB
    total, index = total + gb, index + gb * hot
    print(f"{name:26}{lines / 1e6:>7.1f} M{gb:>7.1f} GB  {'index' if hot else ''}")

yearly = lambda gb: gb * 365 * 2.50              # suppose $2.50 per GB taken in
lake = total * 400 / 8 * 0.023 * 12              # 400 days, packed 8 to 1
print(f"in the index {index:.1f} of {total:.1f} GB, {index / total:.0%}")
print(f"everything in the index  ${yearly(total):>9,.0f} a year")
print(f"index for some, all kept ${yearly(index) + lake:>9,.0f} a year")
```

```text
sign-ins and directory        0.6 M    1.8 GB  index
cloud control calls           1.5 M    2.2 GB  index
EDR alerts                    0.0 M    0.0 GB  index
domain controllers           18.0 M   21.6 GB  index
server logins, sudo           6.0 M    2.4 GB  index
DNS questions                25.0 M    6.2 GB  index
reads of customer files       2.0 M    2.0 GB  index
firewall, denied             34.6 M   10.4 GB
firewall, permitted         432.0 M  129.6 GB
web access log               69.1 M   34.6 GB
EDR raw events              200.0 M  100.0 GB
in the index 36.3 of 310.8 GB, 12%
everything in the index  $  283,632 a year
index for some, all kept $   37,415 a year
```

Seven sources with 12% of the bytes answer nearly all of the first-hour questions. The second price holds only intake and storage. Searches in the raw store and the collectors cost extra. *So size is no measure of value, and the bill can fall while the design gets better.*

Now the scarcer thing, **human minutes**. One chair that is staffed day and night needs 8,760 hours a year. A person gives about 1,670: 44 weeks of 38 hours. That's 5.2 people, and with the overlap for handovers about **5.5 people for one chair**.

By day, two analysts with six hours of real work each and 15 minutes per alert handle **48 alerts**. One rule that is wrong for 1% of 2,000 people a day raises 20 and eats about 40% of that. *So a new rule needs a budget, like a new service.*

## Step 3: The drawing

```mermaid
flowchart TD
  S["Sources"] -->|1| C["Collectors with a disk buffer"]
  C -->|2| R["Raw store, locked, 400 days"]
  C --> I["Search index, 90 days"]
  I --> D["Rules, kept in Git"]
  D -->|3| T["Cases and people"]
  R -->|4| H["Search on demand"]
```

1. **Collect.** Each family has one way in. Agents and collectors keep lines on disk if the other side is away. Cloud logs are delivered by the provider to a bucket.
2. **Keep.** Every line goes to cheap object storage in a **separate cloud account**. Passwords and tokens are cut out before, at the collector. A lock forbids deletion for 400 days, also for administrators. In Amazon's S3 that's Object Lock in **compliance** mode. In governance mode, people with a special right can still delete. The security team can read it, the server team can't write to it by hand.
3. **Decide.** The index holds the seven sources for 90 days. Rules run there every five minutes and open cases. A case has an owner, a time and a result.
4. **Look back.** When a report says "this group used that address in August", you search the raw store. It takes minutes, not seconds, and that's fine for such a question.

Trace one line aloud: "At 03:12, an account that signed in from a new country an hour ago reads its 500th claims file. The file store writes a line. It reaches the collector at 03:16 and goes to both stores. At 03:20 the rule 'far more claims files than usual' runs and adds the sign-in to the case. At 03:21 the night service's screen shows a case with the account, the address and the first three steps."

Nine minutes. If the interviewer asks where they go, you can say: four of them are the source, four are the interval of the rule.

**Who has power here?** The person who can edit the collectors can make you blind. So that role is taken for an hour with a second person's approval, and every use raises an alert that goes to somebody else.

> [!NOTE]
> **Coming from mobile or backend:** this is event streaming with two consumers, a lake and an index. What's different is the failure you design for: in your system, a consumer falls behind by accident. Here, somebody may want it to.

## Step 4: Decisions with a price

### What goes where

| Tier | What | Kept | Reason |
| --- | --- | --- | --- |
| Search index | Sources that rules read | 90 days | Fast, costly |
| Raw store | Everything | 400 days | Slow, cheap, locked |
| Nowhere | Lines that no question needs, such as health checks | 0 | Even cheap lines hide others |

Why 90 days in the index? Mandiant's cases of 2025 had a median of 14 days between entry and discovery, so 90 days in the fast store should cover most stories. For spying and for North Korean fake employees it was 122 days, so the long store matters too.

**Refused:** everything in the index. It costs more than seven times as much and slows each search. **Also refused:** the raw store only. Rules over raw files get slow and costly when they run 288 times a day.

**What about the firewall lines?** Permitted connections are useful for one thing: a strange connection from a server. So count them. A summary "server A talked to address B, 4,120 times, 80 MB, in this hour" is perhaps a hundredth of the size, and that goes into the index.

**The trap in "reads of customer files":** in many cloud stores, the log of single reads is off until you switch it on, and it costs extra. Without it, nobody can say later which files a thief opened, so you'd have to inform every customer. For these files, I switch it on.

### Who watches, and when

Suppose an analyst costs 80,000 a year.

| Option | Cost a year | What you get |
| --- | --- | --- |
| Office hours only | 160,000 | Two people. Nights and weekends are blind |
| Own chair day and night | About 440,000 | 5.5 people, and one person alone at 3:00 |
| **Own by day, bought at night** | 160,000 plus 180,000 | Night cover for 2,500 machines at 6 a month, sensor not included |

I'd take the third. The night service gets a short list of alerts and a short list of things that it may do: isolate a laptop, block a normal account and end its sessions. Servers with claims and the domain controllers are ours: they call the person on duty.

**Price:** outsiders don't know that the backup server always copies 2 TB on Sundays. Expect a month of wrong calls and somebody of ours who answers each with a reason.

**I'd change my mind** when we have 5,000 people, or when the service closes a real alert twice.

### Rules must not lose late lines

This is a deep decision that few candidates bring. A rule runs every five minutes and looks at the last five minutes. By which clock?

```python
import random
random.seed(7)

# 1,000 bad events in a day: (minute it happened, minute it reached the store)
def delay():
    return random.uniform(1, 5) if random.random() < 0.9 else random.uniform(5, 45)

events = []
for _ in range(1_000):
    happened = random.uniform(0, 1_440)
    events.append((happened, happened + delay()))

def seen_by(field, runs_every=5, looks_back=5):
    found = set()
    for now in range(0, 1_500, runs_every):
        for i, (happened, arrived) in enumerate(events):
            clock = happened if field == "happened" else arrived
            if arrived <= now and now - looks_back < clock <= now:
                found.add(i)
    return len(found)

print("by event time, 5 minutes back  ", seen_by("happened"))
print("by event time, 60 minutes back ", seen_by("happened", looks_back=60))
print("by arrival time, 5 minutes back", seen_by("arrived"))
```

```text
by event time, 5 minutes back   352
by event time, 60 minutes back  1000
by arrival time, 5 minutes back 1000
```

Nine of ten lines arrive within five minutes here, and still the first version misses **65% of the bad events**, and nothing turns red. The event is too old at the moment when it arrives.

So I query by **arrival time**, and keep the event time for the story. The rule also remembers how far it has read, so that a failed run is made up by the next one. Where the tool only knows event time, the rule looks back an hour and drops what it has already reported. Rules that count or put things in order, such as "ten failures, then a success", need the wider window in any case, because the parts arrive in the wrong order.

### The first ten rules

Not 400 rules from a package on day one. Ten that belong to the two stories, each with an owner and a first step:

| Rule | Source | How often, if healthy |
| --- | --- | --- |
| Log deleted, sensor removed, cloud logging changed | All | Almost never |
| Emergency account used | Login | Only in tests |
| New member in an administrator group | Directory | A few a month |
| One address fails on many accounts | Login | Weekly |
| New second factor, then a sign-in from a new network | Login | Weekly |
| One account asks for login tickets to many services | Domain controllers | Rare |
| Person reads 20 times more claims files than usual | File store | A few a week |
| New access key made for somebody else | Cloud | A few a month |
| Backup deleted or its lock changed | Backup, cloud | Never |
| Decoy account or decoy file touched | Login, file store | Never, once the backup is excluded |

The last one is the cheapest detection that exists: a name that nobody has a reason to use. The topics on writing detections and on triage show how one of these is built, tested and answered.

## Step 5: The first 90 days

| When | Work | Done when |
| --- | --- | --- |
| **Close**, weeks 1 and 2 | Switch sign-ins back on. Raw store in its own account with a lock. Talk with the works council. Alert for "log stopped" | From now on, no line can be deleted for 400 days |
| **Build**, weeks 3 to 8 | Seven sources in this order: login, cloud control, sensors, domain controllers, servers, file reads, DNS. Rules in Git. Night service connected | A test with the emergency account rings a phone within 15 minutes |
| **Prove**, weeks 9 to 13 | Play both stories with harmless steps. Write down for each: prevented, alerted, only logged, or not seen. Remove two noisy rules | One page: ten rules, date of the last test, minutes until the call |

One source at a time, and each is finished only when a **test event** has gone all the way to a person. Teams that connect ten sources in a week and test none have a large bill and a good feeling.

> [!SENIOR]
> Put a sentence about the exit into the design. "Logs stay in our own storage in an open format, and rules are written in Sigma where possible. If the contract triples, we change the index and lose no history." Sigma is an open way to write detection rules, which can be translated into the language of many products. Interviewers who have lived through a price increase remember this sentence.

## Step 6: What goes wrong, and who notices

| What fails | How it looks | How you notice |
| --- | --- | --- |
| A source stops | Quiet, which looks like peace | A rule on silence, for each source |
| A field changes its name after an update | The rule runs and never matches | A test event per rule, each week |
| Alerts are closed unread | "Time to close" improves | Read 20 closed cases a month |
| A machine never had a sensor | Nothing from it | Compare purchases and logins with the console |
| Attacker clears logs on a server | Gap in the index | The copy left the machine seconds after it was written |

The first is the most common, so it gets code. Note the `LEFT JOIN`: a source that has **never** sent anything must appear too. `expected` has one row per source with its longest normal gap, written by people. `last_seen` has the minutes since the newest line of each source that ever wrote. In this run there are five sources: DNS stopped three hours ago, and the domain controllers were never connected.

```sql
SELECT e.source,
       coalesce(l.minutes_ago || ' min', 'never') AS last_line
FROM expected e LEFT JOIN last_seen l USING (source)
WHERE l.minutes_ago IS NULL OR l.minutes_ago > e.max_gap_min
ORDER BY e.source;
```

```text
DNS | 187 min
domain controllers | never
```

A query that starts from the logs can only find sources that have logged. For many machines of one kind, also compare counts: 294 of 300 servers is a problem that no "last line" shows.

Detection without action is the other failure. When Ireland's health service was hit by ransomware in May 2021, its antivirus had found the attackers' tool, Cobalt Strike, on six servers a week earlier. The official review says that those alerts weren't properly acted on. The system had seen it, and that wasn't enough.

**Accepted for now:** no full inspection of encrypted traffic, no rules yet for about 30 small internal tools, and up to 15 minutes until the first call. The head of IT and the data protection officer sign it.

## Pitfalls and interview traps

> [!TRAP]
> **"Collect everything, then see."** The bill explodes, the search slows down, and somebody will save money by cutting a source, probably the wrong one. Start with questions, and let each source name the question that it answers.

> [!TRAP]
> **One store, one administrator role.** The person who runs the servers can delete the logs of the servers, and so can whoever steals that account. A separate account and a lock on the storage cost little.

> [!TRAP]
> **Counting rules.** "We have 600 detections" says nothing. Ask how many were triggered by a test this quarter, and how many of last month's alerts led to an action.

> [!TRAP]
> **A rule by event time with a short window.** Lines that arrive late are never looked at, and no error appears. Query by arrival time, or look back far enough.

> [!TRAP]
> **Logs as a second leak.** Tokens, passwords in web addresses and health data end up in the store that most people can search. Clean at the collector, limit who may search, and log the searches.

## Interview questions

### Q1. You start logging for a company from zero. Which sources do you connect first?

The company login first. Nearly every attack uses an account at some point, and these logs are small: for 2,000 people perhaps 2 GB a day.

Second, the cloud's control log, which says who changed or created what. Third, the sensors on laptops and servers, since they show what ran and what started it. Fourth, the domain controllers if there is an Active Directory. Then logins on servers, reads of the most sensitive files, and DNS questions.

Firewall and web logs come later. They're large and answer fewer questions. I keep them cheaply for looking back.

I choose this order from questions such as "who signed in from where?" and "which files were read?". And I count a source as connected only after a test event has reached a person. A green tick in the product proves that lines arrive, not that anybody would notice.

### Q2. Why not simply send all logs to the SIEM?

Because it costs more and finds less.

A SIEM's search index usually charges by what goes in. In a company with 2,000 people, firewall lines and raw sensor events may be three quarters of the volume. If the total is 311 GB a day and a gigabyte costs 2.50, everything in the index is about 284,000 a year. With 12% in the index and everything in cheap storage, it's about 37,000.

It also slows searches, and it tempts people to write rules on data that nobody understands.

So I use two tiers: an index with the sources that rules read, for 90 days, and a locked raw store with everything, for 400 days. For the big sources, a summary per hour goes into the index.

The risk of this split is that a rule needs a source which lies in the slow tier. Then I move that source or its summary, and I can do that because the raw lines are there.

### Q3. How do you protect logs from an attacker who has administrator rights?

I assume that they'll try to delete them, since that's a normal step in a ransomware attack.

First, lines leave the machine within seconds. What was sent can't be cleared by clearing the local log.

Second, the store belongs to another cloud account or another domain, with its own few administrators. Nobody can delete there with the rights of the server team.

Third, a lock on the storage: write once, no deletion for 400 days, not even by its own administrators. Closing the whole account is the way round it, so that right belongs to somebody else.

Fourth, I watch the watching. An alert fires on a stopped sensor, changed cloud logging, a cleared log and any use of the power to change collectors. It goes to somebody other than the person who has that power.

What remains is the time before sending. An attacker who stops the agent first writes nothing. That's why silence itself raises an alert.

### Q4. How would you notice that a log source has silently stopped?

With a list of what I expect, not with a look at what arrives.

A table names each source and its longest normal gap: ten minutes for domain controllers, an hour for quiet servers. A query joins it with the time of the last line and reports what's too old or was never there. It starts from the expected list, because a source that never sent anything doesn't appear in the logs.

For many machines of one kind, I compare counts: 294 of 300 servers sent something today, so which six didn't?

That still misses one failure: lines arrive, but a field was renamed in an update and the rule no longer matches. For this, each important rule gets a harmless test event every week. If the alert doesn't come, the test fails and somebody looks.

And the check itself needs a watcher: a small job outside the system that complains when it hears nothing.

### Q5. A detection rule runs every five minutes over the last five minutes of events. What can go wrong?

It can miss most of what it's looking for, without any error.

Logs arrive late. If a line needs three minutes to reach the store, then the run right after the event doesn't see it yet, and the next run looks only at newer events. By event time, the line is already too old when it becomes visible. In a small simulation where nine of ten lines needed one to five minutes and the rest up to 45, this rule saw only 35% of the events.

There are two repairs. Query by the time when the line arrived, which every event passes exactly once. Or look back much further, say an hour, and remove what was already reported.

For rules about order, such as failures followed by a success, I need the longer window anyway, because the lines may arrive in the wrong order.

And I'd measure the delay per source, and alert when it grows.

### Q6. How many analysts do you need for a watch around the clock?

More than people think. A year has 8,760 hours. One person gives perhaps 1,700 after holidays, illness and training, and shifts overlap for the handover. So one chair needs about 5.5 people, and with two chairs, so that nobody is alone, it's eleven.

At 80,000 each, one chair costs about 440,000 a year. For a company of 2,000 people that's seldom the best use of the money.

I'd propose our own people by day and a bought service for nights and weekends. They get a short list of alerts and may isolate a laptop or block a normal user and end the sessions. For the important servers, they call us.

The outsiders lack knowledge of the company. So someone of ours reviews their cases each week, and we test them with a harmless event at 4:00.

I'd build an own night shift when a law or the size of the company demands it.

### Q7. What is wrong with this detection design?

```text
Sources   firewall, antivirus, web proxy
Store     SIEM, admins: the server team
Kept      30 days
Rules     all 400 from the vendor's package, switched on
Alerts    to security@ by mail
Tested    "the vendor tests them"
```

The sources miss the most important question: who signed in, from where. There's no login log, no cloud, nothing that shows which files were read.

The server team can delete the store, so whoever steals one of their accounts can too.

30 days are too few. Attacks are often found after weeks, and a report from outside may speak about last summer.

400 rules at once will raise hundreds of alerts a day. Mail has no owner, no state and no night. After two weeks, somebody makes a filter that moves them to a folder.

And the vendor can test a rule, but not whether my source sends the field that the rule reads.

I'd start with the login and the cloud, ten rules, a case tool, a locked store with a year, and one test event per rule.

### Q8. How do you keep the number of alerts at a level that people can handle?

I treat minutes as a budget. Two analysts with six real hours each and 15 minutes per alert can handle about 48 a day. That number is on the wall.

Each new rule says how many alerts it's expected to raise. It runs silently for two weeks first, so we see the real number. A rule that is wrong for 1% of 2,000 people a day costs 20 alerts, almost half of the budget.

Then I improve in this order: add knowledge to the rule, such as the list of admin workstations. Join two weak signals into one stronger. Lower the severity, so that it shows up in a report and not on a phone. And delete rules that never led to an action in six months.

What I avoid is measuring how fast alerts are closed. That number improves when people stop reading.

### Q9. How long do you keep security logs, and how do you defend the cost?

In the fast index about 90 days, in cheap storage about 400.

The 90 days come from how attacks run. In the cases that Mandiant worked on in 2025, the median time until discovery was 14 days. So I expect most investigations to fit into 90. For spying cases it was 122 days, and reports from outside often describe something from last year. 400 days also let me compare with the same week a year ago.

The cost is small if I pack the lines and use object storage. For 311 GB a day and 400 days, packed eight to one, that's about 16 TB, a few thousand dollars a year.

There's a limit in the other direction. These logs show what people did at work, so privacy law asks for a reason and an end. I write down the purpose for each source and delete after that time, automatically. A locked store makes no exceptions, so what we mustn't keep has to be removed before it goes in.

### Q10. How do you detect an insider who copies customer data with their normal rights?

Every single action is allowed, so I look at amount, time and fit.

I need a log of reads for the customer files, with the person and the case. Then I compare a person with their own past and with colleagues in the same job. Somebody who opens 20 times more files than usual, or files of customers who aren't assigned to them, gets a second look.

I add a few decoys: a customer that doesn't exist, whom nobody has a reason to open.

The answer to such an alert is careful. There may be a good reason, such as a colleague's holiday. So the first step is a question to the manager, together with the people team, and not a blocked account. The works council should know the rules beforehand.

And I'd say that prevention helps more here: export only for a few, with a reason, and a limit per day.

### Q11. How do you know that your detection works at all?

I attack it on purpose, with harmless steps, and write down the result.

For each of our two or three feared stories I list the steps: sign-in from a new network, new second factor, many files read, backup lock changed. On a test account and a test machine we perform each one, with permission and an announced window.

Per step there are four results: prevented, alerted, only logged, not seen. "Only logged" is the list of rules to write. "Not seen" is the list of sources to connect.

I also measure time: from the action to the line, to the alert, to a person who does something. The last part is usually the longest.

I repeat it after big changes and at least each quarter. The number that I show the management is small: of 14 steps, 11 raise an alert, and the phone rings after 12 minutes.

### Q12. The vendor offers an AI agent that closes 90% of the alerts. Do you use it?

For some alerts, and with checks.

These agents are good at collecting facts, summarising a case and sorting reported mails. Where a wrong decision is cheap, I'd let it close things: a newsletter that was reported as phishing, for example.

For alerts on accounts, servers and the cloud, it may prepare the case, and a person closes it. In a lab test published in October 2026, five simple set-ups dismissed 40 to 70% of real attacks. When a search came back empty, they closed the alert.

I'd run it next to the people for a month and compare. Afterwards I'd read a sample of what it closed each week, and count the misses and not the closed ones.

There's one more point: attackers write part of the log text. A file name can contain a sentence aimed at the agent. So it gets no right to block or to delete by itself.

## Problem solving

### Problem 1: The bill is doubled

The SIEM contract ends in two months, and the vendor asks for twice the price. The finance head wants to cut the volume by half. Volume today: firewall permitted 130 GB, sensor raw events 100, web access 35, domain controllers 22, firewall denied 10, DNS 6, the rest 8. What do you propose?

#### Solution

Together that's **311 GB**, so half means 155 GB must go.

**Don't cut by size alone or by who complains.** Ask for each source: which rule reads it, and which question of an investigation needs it?

**Move, don't delete.** Permitted firewall lines (130) and raw sensor events (100) leave the index and go to our own locked storage. That's already 230 GB, 74% of the volume. The sensor vendor usually keeps raw events for a while and lets you search them there, so check that first.

**Keep a summary.** For the firewall, one line per pair of addresses and hour. Perhaps 1 or 2 GB a day.

**Before switching off, prove it.** List the rules that read those sources. Suppose three do. Rewrite them on the summary or on DNS, and run old and new next to each other for two weeks.

**What to tell the finance head:** "We cut 74% of the index, more than you asked. We lose speed when we look at single firewall lines: minutes, not seconds. We don't touch sign-ins, cloud and domain controllers. Together they're under 10%, and we'd be blind without them."

**And for the contract:** with 80 GB in place of 311 and the history in our own storage, we can change the vendor. That changes the talk about the price.

### Problem 2: Nine quiet days

On the 14th, somebody notices that the log of customer file reads has stopped on the 5th. The rest is normal. What do you do in the first hour, and what do you change later?

#### Solution

**First hour.** Treat it as a possible attack until you know better, since breaking logs is a known step.

1. Who changed what on the 5th? The cloud's control log answers it: was the setting switched off, by whom, from where, or did a deploy or a full disk do it?
2. Is the data really gone or only not delivered? Look at the source and at the collector's buffer. Perhaps nine days are waiting on a disk that will soon be overwritten. Save it now.
3. If a person or key did it: is that person at work, and was it a planned change? Call them. If they know nothing, it's an incident.
4. Switch it back on and send a test read.

**Then the gap.** Which other sources can speak for these nine days? Sign-ins, network sums, the billing data for requests and traffic. "The outgoing traffic of the store is flat for all nine days" isn't proof, but it's worth a lot when the lawyer asks.

**Later.**
- A rule on silence for this source. It would have rung after an hour.
- The right to change this setting belongs to a role that somebody must take, with an alert.
- The setting is defined in code and a daily job compares it.
- Write down honestly: "for nine days we can't say who read which files". If something turns up in those days, this sentence decides whom we have to inform.

## Recap

- Choose logs by the questions of the first hour. A source that answers none needs a very good reason.
- Seven small sources, 12% of the volume here, carry most of the detection. Everything else goes to cheap, locked storage.
- Human minutes are the real budget: one chair day and night needs about 5.5 people, two analysts handle about 48 alerts a day.
- The raw store lives in another account with a lock. Attackers with administrator rights go for the logs.
- Query by arrival time, or late lines vanish without an error.
- Watch for silence from a list of what you expect, not from what arrived.
- Ten rules with an owner and a test beat 400 from a package.
- An alert that nobody owns is only a line in the later report.
