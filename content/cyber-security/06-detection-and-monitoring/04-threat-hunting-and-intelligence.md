---
title: Threat Hunting and Intelligence
summary: "How to look for an intruder that no alert has reported, why most of what you find is harmless, and how to use a list of bad addresses without fooling yourself."
level: advanced
tags: [threat-hunting, threat-intelligence, beaconing, duckdb, pyramid-of-pain]
checked: 2026-12-30
---

## Overview

A supplier sends a report about a group that attacks companies like yours. It ends with 38 addresses that the group used. Somebody searches the proxy log, finds nothing, writes "we are not affected" and closes the ticket. The query had two more columns that nobody read:

```text
┌───────┬────────────────┬────────────────┐
│ hits  │ our_first_line │ their_last_day │
├───────┼────────────────┼────────────────┤
│     0 │ 2026-11-30     │ 2026-08-18     │
└───────┴────────────────┴────────────────┘
```

The group used those addresses until August. The log begins on 30 November. The search compared two periods that don't touch, so zero was the only possible answer.

**Threat hunting** means that a person looks for signs of an intruder without waiting for an alert. **Threat intelligence** is what you know about attackers, prepared so that somebody can decide something with it. The two belong together: intelligence tells you what to look for, and a hunt tells you whether it's here.

The hard part is honesty. Most of what a hunt finds is harmless, "nothing found" often means "nothing visible", and a list of addresses is usually older than it looks.

Interviewers ask: "What is a hunt, and how is it different from an alert?", "How would you find a machine that calls an attacker's server?", "We got a list of 500 bad IP addresses, what do you do with it?".

## How it works under the hood

### Why hunt when you have alerts

An alert is a question that a machine asks every minute. It only covers questions somebody has already written down. Attackers also use normal tools and real accounts, and then often no single event looks wrong.

Mandiant's numbers for 2025 show the space for hunting: in the break-ins it investigated, attackers were inside for a median of 14 days before anybody noticed, and 52% of the companies found it themselves. The others were told from outside.

| | Alert | Hunt |
| --- | --- | --- |
| Who starts it | A rule | A person with a question |
| Runs | All the time | Hours or days, then ends |
| Wrong hits | Must be few | Many are fine, a person sorts them |
| Good result | A case | A case, a new rule, or a gap in the logs |

```mermaid
flowchart TD
  A["Question that can be wrong"] --> B{"Do we have the log?"}
  B -->|no| C["Result: a gap to close"]
  B -->|yes| D["Search, sort the harmless ones"]
  D --> E["Result: a case"]
  D --> F["Result: a new rule"]
```

**A hunt that finds no attacker can still pay for itself**, because it shows what you can't see.

### A hypothesis you can be wrong about

"Let's look for something strange" has no end. A hunt starts with a sentence that can turn out false:

> If somebody controls one of our laptops, it calls their server again and again. In the proxy log that is a destination which few machines visit, at regular intervals, and which is new.

Check four things before you write a query:

1. **Behaviour:** what would the attacker have to do? Here: fetch orders from outside.
2. **Data:** which log would show it, for which machines, how many days back?
3. **Harmless twins:** which normal programs do the same? This list is always longer than you think.
4. **End:** when do we stop, and what do we write down if we find nothing?

The repeated call is known as **beaconing**, and the server on the other side is called **command and control**, or C2. In MITRE ATT&CK, the public catalogue of attacker behaviour, calls over normal web traffic are T1071.001.

Ideas for hypotheses come from three places: a report about attackers in your sector, an incident you had, and your own architecture ("what would I do with our build server?"). A second kind, the **baseline hunt**, starts from the data instead. You describe what normal looks like and examine what falls outside.

### Indicators age, behaviour stays

An **indicator of compromise**, or IOC, is a trace such as a file hash, an address or a domain name. It's easy to search for. It's also easy for the attacker to change. David Bianco drew this in 2013 as the **pyramid of pain**: how much does it hurt an attacker if you can detect this?

| Level | Example | To change it costs them |
| --- | --- | --- |
| Hash of a file | SHA-256 of a program | Nothing, one byte is enough |
| IP address | A rented server | Minutes |
| Domain name | `cdn-metrics.example.com` | A little money and time |
| Traces on network or machine | A fixed file path, an odd user agent | Work on their tool |
| Tool | The program itself | Learning or building another |
| Behaviour (TTPs) | Reading passwords from memory | A new way of working |

TTP stands for tactics, techniques and procedures. The lower levels are still useful: they're cheap, precise and good for looking back. But a defence made of addresses is a list of yesterday's servers.

Addresses have a second problem. They get new tenants. A server that was bad in May can belong to a bakery in December. One address of a content delivery network serves thousands of sites.

### Three kinds of intelligence, three readers

| Kind | Answers | Reader |
| --- | --- | --- |
| Strategic | Who attacks companies like us, and why? | Management, budget |
| Operational | How does this group get in, step by step? | Hunters, rule writers |
| Technical | Which addresses, hashes, domains? | Machines |

Begin with **the decisions you have to make**, not with a feed. "Which of our 40 open holes is used by attackers this month?" is a good question, and the free KEV list of the US agency CISA (holes known to be exploited) answers part of it. "Subscribe to more feeds" isn't a question.

A **feed** is a stream of indicators, free or paid. Two standards carry it: **STIX 2.1** is the format, JSON objects for indicators, groups and tools. **TAXII 2.1** is the way to fetch them over HTTPS. MISP is a well-known open source platform for collecting and sharing them. Many countries and sectors also have sharing groups, often called ISACs, where a hospital hears from other hospitals.

```json
{
  "type": "indicator", "spec_version": "2.1",
  "id": "indicator--2001cf82-b6e9-4439-9e3c-8a57d3be4c2c",
  "created": "2026-12-30T15:40:29.942Z",
  "modified": "2026-12-30T15:40:29.942Z",
  "name": "Check-in host of the invoice campaign",
  "pattern": "[domain-name:value = 'cdn-metrics.example.com']",
  "pattern_type": "stix",
  "valid_from": "2026-12-08T00:00:00Z",
  "valid_until": "2027-03-08T00:00:00Z",
  "confidence": 70
}
```

`valid_from` is required, and `valid_until` is optional. If a feed never sets an end, set one yourself, for example 90 days for an address.

### Sharing: what the colours allow

Reports carry a label of the **Traffic Light Protocol**, version 2.0. It says how far you may pass them on:

- **TLP:RED**: only the people who received it, by name.
- **TLP:AMBER+STRICT**: only inside your organisation, for those who need it.
- **TLP:AMBER**: your organisation and the clients it protects, for those who need it.
- **TLP:GREEN**: your community, such as other companies in the sector. Not public.
- **TLP:CLEAR**: everyone.

It's an agreement between people, not a law or a technical lock. Breaking it once can be enough to get no more reports. Pasting an AMBER report into a public chat bot or an online file scanner breaks it too.

## In practice

### A hunt over 1.2 million log lines

The data below is generated: 12 days of proxy logs for a company with 150 laptops and three servers, in the format of the Squid proxy. One laptop has been given a "visitor" that calls home about every five minutes. The time varies by up to 20%, because many real tools do that to look less like a clock.

```text
1796716576.135    203 10.20.5.31 TCP_TUNNEL/200 1412 CONNECT cdn-metrics.example.com:443 ...
1796716874.516    128 10.20.5.31 TCP_TUNNEL/200 1236 CONNECT cdn-metrics.example.com:443 ...
1796717133.516     88 10.20.5.31 TCP_TUNNEL/200 1308 CONNECT cdn-metrics.example.com:443 ...
```

The content is encrypted, and we don't need it. Time, source, destination and size are enough. DuckDB, a database that runs inside one process, reads the file directly:

```sql
CREATE TABLE proxy AS
SELECT to_timestamp(f[1]::DOUBLE) AS ts, f[3] AS src,
       split_part(f[7], ':', 1) AS dest, f[5]::BIGINT AS bytes
FROM (SELECT regexp_split_to_array(trim(line), '\s+') AS f
      FROM read_csv('access.log', columns = {'line': 'VARCHAR'},
                    delim = '\0', header = false, quote = ''));
```

Next, the pause between two calls, for each laptop and destination. `spread` says how irregular the pauses are: the distance between the 10% shortest and the 10% longest, divided by the middle one. A clock has 0.

```sql
CREATE VIEW pairs AS
WITH gaps AS (
  SELECT src, dest, epoch(ts) - epoch(lag(ts) OVER (
           PARTITION BY src, dest, ts::DATE ORDER BY ts)) AS gap
  FROM proxy)
SELECT src, dest, count(gap) AS n, median(gap) AS mid,
       (quantile_cont(gap, 0.9) - quantile_cont(gap, 0.1))
         / nullif(median(gap), 0) AS spread
FROM gaps GROUP BY src, dest;
```

The partition by day keeps the night out of the pauses.

### First result: the attacker is in last place

There are 22,963 pairs of machine and destination. With at least 50 calls and a spread under 0.5, 462 are left. Sorted by regularity, the top looks like this:

```text
src          dest                          n   mid  spread
10.20.9.6    status.example.net        17269    60   0.003
10.20.4.98   scores.example.org          725   300   0.008
10.20.4.22   ink-levels.example.org      257   901   0.015
10.20.5.11   ink-levels.example.org      291   900   0.015
10.20.9.7    git.example.net            8627   120   0.016
...
10.20.5.31   cdn-metrics.example.com     370   299   0.323
```

A monitoring server, somebody's football scores, printers that report their ink. The visitor is number 462 of 462. If you learned "beacons are regular" and read the first page of this list, you find nothing.

The reason is simple: **harmless software has no reason to hide its rhythm**. 441 of the 462 rows are chat, the endpoint agent and the software updater, on nearly every laptop.

### Second result: ten names to look at

So the better question isn't "how regular?" but "who else talks to it, and since when?":

```sql
WITH d AS (
  SELECT dest, count(DISTINCT src) AS machines,
         min(ts)::DATE AS first_seen
  FROM proxy GROUP BY dest)
SELECT dest, machines, round(median(mid))::INT AS every_s,
       round(median(spread), 2) AS spread, first_seen
FROM pairs JOIN d USING (dest)
WHERE n >= 50 AND spread < 0.5 AND machines <= 5
GROUP BY ALL ORDER BY first_seen DESC, dest;
```

```text
dest                       machines  every_s  spread  first_seen
room-booking.example.org          4      180    0.05  2026-12-09
cdn-metrics.example.com           1      299    0.32  2026-12-08
focus-timer.example.org           1      237    0.15  2026-12-07
backup-photos.example.org         1      421    0.19  2026-11-30
git.example.net                   1      120    0.02  2026-11-30
ink-levels.example.org            3      901    0.02  2026-11-30
radio.example.org                 1       20    0.03  2026-11-30
scores.example.org                1      300    0.01  2026-11-30
signage.example.org               1       30    0.02  2026-11-30
status.example.net                1       60     0.0  2026-11-30
```

Ten destinations, three of them new, one of them bad. Nothing in this table proves which. The room booking app and the focus timer look just as guilty.

The proxy can't answer the next question, so change the source. On the laptop, **which program** opens the connection, who signed it, and how did it get there? For the timer, the answer may be an app from the store. If `cdn-metrics` turns out to be called by a program without a signature, written into a user's folder one minute after an invoice was opened, it's a case and goes to incident response.

Note the weak points too. The filter would miss a spread above 0.5, a tool that calls twice a day, and one that hides behind a service all laptops use. `first_seen` means "since our log begins", nothing more.

### What stays after the hunt

```yaml
hunt: H-014 Laptops that call home
question: Does a machine call a new, rare destination at regular times?
data: Proxy log, 30 Nov to 11 Dec 2026, 150 laptops, 3 servers
not_covered: "Phones, guests, traffic that doesn't use the proxy"
result: 10 destinations checked, 9 explained, 1 case (IR-2207)
new_rule: "Daily list: rare destination, first seen under 7 days, 50+ calls"
gap: "No program name in the proxy log. 11 laptops send no endpoint events."
repeat: Every quarter, or after a report about a new C2 tool
```

`not_covered` and `gap` are the lines that people forget. In six months somebody will ask "did we check that?"

> [!NOTE]
> **Coming from mobile or backend:** it's like finding out why some users have a slow start: a suspicion, a query over noisy events, many innocent explanations. Here, though, somebody doesn't want to be found.

## Pitfalls and interview traps

> [!TRAP]
> **"Zero hits, so we're clean."** Zero means zero in this log, in this period, for these machines. Say all three in the same sentence. Otherwise you may only have shown where your data ends.

> [!TRAP]
> **Blocking a whole feed automatically.** Lists contain shared hosting, delivery networks and sometimes public DNS resolvers. Run a new list against your last 30 days of normal traffic first. Whatever matches many of your own machines needs a look before it's blocked.

> [!TRAP]
> **Looking only at the most regular traffic.** Clocks, monitors and updaters win that contest. Rare and new beats regular, and the program behind the connection beats both.

> [!TRAP]
> **Hunting without a result that stays.** If a hunt works, turn it into a rule or a daily list. If the same person runs the same query by hand every month, that's a missing alert.

> [!SENIOR]
> Judge a hunting programme by what changed: rules added, blind spots closed, cases found, and how long an intruder had been there when you found them. "We did 24 hunts this year" says nothing. And say plainly when it's too early: a company whose laptops send no events should buy visibility before it employs a hunter.

## Interview questions

### Q1. What is threat hunting, and how is it different from working on alerts?

In hunting a person starts from a question and searches the data for an intruder that no rule has reported. With alerts, the machine starts and a person reacts.

The rules for quality are different. An alert runs all day, so it must be right often enough that people still read it. A hunt runs for some hours, and I accept two hundred wrong hits, since I sort them once.

The two feed each other. A hunt that works should end as an alert or a daily report. And an alert that we had to delete because it was too noisy is a good subject for a hunt twice a year.

The results are also wider than "found" or "not found". I often learn that a group of servers sends no logs, or that an old account is used every night and nobody knows by whom. I'd write these down as results, because the next real attack could go through exactly such a gap.

### Q2. How do you build a hypothesis for a hunt? Give an example.

I take a behaviour that an attacker needs and say where it would show in our data. It has to be possible to prove it wrong.

Example: "If somebody has a stolen password of an employee, we'd see a login from a network we've never seen for this person, followed within an hour by a new mail forwarding rule." That names the behaviour, two logs and a time window.

Then I check whether we have the logs, for how many days, and for all accounts or only some. I list the harmless reasons: holidays, a new phone, a mobile network. And I set a limit, such as two days of work.

The subjects come from reports about our sector, from our last incidents and from our own weak points. I prefer the last one. If our build server can deploy to production, a hunt about odd logins there is worth more than one about a famous group that attacks banks in another country.

### Q3. Explain the pyramid of pain and what it means for daily work.

It sorts what we can detect by how much trouble it makes for the attacker when we do. At the bottom are file hashes: one changed byte gives a new hash. Then IP addresses and domain names, which take minutes or a little money. Higher up are traces that their tool leaves, then the tool itself, and at the top their behaviour, for example how they read passwords or move between machines.

For daily work it means that I use low indicators for what they're good at: quick checks, searching the past, connecting two incidents. I give them an expiry date and don't count them as protection.

The effort for good rules goes to the upper half. A rule for "an Office program starts a command shell" survives a new tool and a new server.

The price is more harmless hits, because administrators do some of the same things. So behaviour rules need more tuning for our company than a list of addresses.

### Q4. You receive a list of 500 malicious IP addresses. What do you do with it?

First I ask where it comes from, from when each address is, and what it was used for. Without dates I treat it as weak.

Second, I look back. I search our logs for the period in which the addresses were active, both directions, and I note how far back our logs go. If they start later than the campaign ended, the result says nothing.

Third, I test it against normal traffic. If one address has 80 of our laptops as visitors, it's probably a shared service and not an attack on 80 laptops.

What remains can go into detection, with an end date of perhaps 90 days. Blocking is fine for the ones that are clearly only bad. For the rest I'd alert with low priority.

I'd limit all this to an hour or two. If the same source sends lists every week, the process should be a script.

### Q5. How would you find a machine that regularly calls an attacker's server, if all traffic is encrypted?

I don't need the content. Proxy, firewall, DNS or flow logs give me who, where, when and how much.

For each pair of machine and destination I'd calculate the pauses between connections and how much they vary. Then I add the two facts that separate better: how many of our machines use this destination, and since when. A rare, new destination with a steady rhythm is worth a look.

I'd expect mostly harmless results. Chat programs, updaters, monitoring and printers are far more regular than an attacker, who adds random time on purpose. So sorting by regularity alone can put the bad one at the end of the list.

For the few that remain I go to the endpoint data: which program opens the connection, is it signed, when did it arrive, what started it? That usually decides it in minutes.

And I'd say what I can miss: tools that call once a day, and those that use a big cloud service which everybody uses.

### Q6. Your hunt took three days and found no attacker. Your manager asks what the company got for it. What do you say?

I'd show the three things we have now.

First, a statement with limits: for 150 laptops and 12 days there's no sign of this behaviour in the proxy log. That's less than "we're safe", and it's worth something, for example when a customer asks.

Second, the gaps. We found eleven laptops that send no endpoint events and a guest network that no log covers. I'd bring a ticket with an owner for each, since those are places where an attack would stay unseen.

Third, the query. It runs every morning now and gives a list of two or three names instead of three days of work.

If a hunt gives none of these, the manager is right to ask. Then the question was bad, or we didn't have the data.

### Q7. What is wrong with this conclusion: "We searched for all indicators from the report and got 0 hits, so the group has not been in our network"?

It takes a search result for a fact about the world. Three things have to be true before zero means much.

The time must fit. If the group used these servers until August and our logs begin in late November, there was nothing to find.

The coverage must fit. Did we search one proxy, or all ways out? Laptops at home, phones and cloud servers may not pass it.

And the indicators must fit. A group may use other servers for us than for the victim in the report. Then their addresses tell me nothing about my case.

I'd write: "No match in the proxy log from 30 November to 30 December. The report's activity ended on 18 August, so this can't confirm or exclude earlier contact." Then I'd look for traces that last longer than logs: accounts created in summer, scheduled jobs, new forwarding rules, keys. Those describe behaviour, and they're still there if somebody left them.

### Q8. A partner sends you a report marked TLP:AMBER. Your cloud provider's support asks for it, and a colleague wants to summarise it with a public AI service. What do you allow?

AMBER means our own organisation and the clients we protect, for people who need it. A provider is neither, so I don't send the report. I ask the partner whether I may share the parts that support needs, perhaps only two addresses. That usually takes one message.

The public AI service is a no as well. Pasting the text there gives it to another company. If we have an AI service under contract that counts as our own system, and our rules allow this kind of data, it may be fine. I'd check that and not guess. The same goes for online file scanners, where uploads can be visible to other users.

Inside the company I send it to those who can act on it, not to a channel with 300 people.

The label isn't a law. It's the condition under which people tell us things early. If something leaks, we'll hear about the next attack from the newspaper.

### Q9. During a hunt you find something that looks real: an unsigned program on a laptop calls a new domain every five minutes. What do you do next?

I stop hunting and start an incident. That's a change of rules, and I say so to the person in charge.

First I save what I have: the query, the results, the time and the log lines, because logs expire. I don't open the domain in a browser and don't upload the program to a public scanner, since both can tell the attacker that they've been seen.

Then I look at the size without touching anything. Which other machines talk to this domain or have the same file? Which accounts are used on this laptop? Is one of them an administrator?

The decision to isolate belongs to the incident lead, with these facts. If it's one laptop, we cut it off at once. If it's twelve and a domain administrator, we prepare one common action, because closing one door warns them about the others.

Later I return to the hunt. The behaviour becomes a rule, and the note says how it was found.

### Q10. A managing director reads about a ransomware group in the news and asks: "Are we safe from them?" You have until tomorrow. What do you do?

I don't answer yes or no. I turn the question into three that I can check in a day.

How do they get in? Good public reports describe it, for example a hole in a VPN product, or calls to the help desk. Do we have that product, and is it patched? What does our help desk do when somebody asks for a new login?

Have we seen them? I search the known traces in our logs, with the period that we can cover.

Would we notice, and could we recover? I go through their typical steps and mark for each whether we'd stop it, get an alert, only log it, or see nothing. And I ask when the last restore test was.

The answer fits on half a page: "Their usual entry is closed here since October. No traces in the last 90 days, which is as far as our logs go. Two of their eight steps would go unseen today. Closing those takes three weeks." That's something they can decide on.

### Q11. A company with 400 employees has a security team of three. They want to hire a threat hunter. What do you advise?

I'd ask what the hunter would look at. If half of the laptops send no events and logs are kept for 14 days, the best hunter has nothing to work with. Then I'd put the money into coverage and storage first.

I'd also ask who handles the results. A hunter finds more work, and with three people the queue may be full already.

If the basics are in place, I'd start without a new person: each of the three gets half a day in two weeks, one question at a time, chosen from our own risks. After half a year we know whether it brings something.

An outside service is another way. It sees many customers and can look for a new behaviour everywhere at once. But somebody here has to tell it which of our strange things are normal.

A full position makes sense later, and then I'd combine it with writing rules.

## Problem solving

### Problem 1: Rare pairs

You asked for all pairs of parent and child programs that ran on at most two of 150 Windows laptops in 30 days. 185,693 process starts became this list. `m122` works in accounts, and the proxy hunt of the same week had found a new, rare destination on that laptop. Which row do you open first, and what do you need to decide?

```text
parent        child              runs  hosts  host  last_day
acrobat.exe   acrord_update.exe     1      1  m140  2026-11-26
wmiprvse.exe  powershell.exe        2      1  m122  2026-12-10
excel.exe     powershell.exe        4      1  m031  2026-12-01
java.exe      cmd.exe              19      1  m090  2026-12-09
explorer.exe  labelprinter.exe     37      1  m055  2026-12-10
code.exe      python.exe          612      1  m090  2026-12-11
setup.exe     msiexec.exe           3      2  m077  2026-12-09
teams.exe     msedge.exe            5      2  m014  2026-12-11
```

#### Solution

**Row 2, on `m122`.** `wmiprvse.exe` is the Windows service that runs commands for WMI, a management interface which can also be used from another machine. Management tools do this, but then I'd expect it on many laptops and not on one. Together with the strange destination on the same laptop it's the strongest lead.

I need the command line of both starts, the account, the exact time, and whether another machine logged on to `m122` over the network just before.

**Row 3 comes second.** Excel starting PowerShell is a classic sign of a harmful document, so it looks worse than row 2 at first sight. Here it ran four times in 30 days, the last time on 1 December. That may be a macro for a monthly report. One call to the person and a look at the command line settles it. If it's real work, write it down and help them to a better way.

The rest: `m090` is a developer (Java, Python), `labelprinter.exe` belongs to a label printer, and the others are an updater, an installer and a link opened from a chat. None of these is proof, since names can be faked. The path and the signature should be checked in the same query.

So: eight rare pairs, one suspicious, one to ask about, six probably harmless. That's a normal hunt.

## Recap

- A hunt starts with a question that can be wrong, a log that would show it, and a list of harmless twins.
- "No hits" needs three limits: which log, which days, which machines.
- Compare the dates of the indicators with the dates of your logs before you search.
- Hashes, addresses and domains are cheap to change. Behaviour isn't. Give every indicator an end date.
- Regular traffic is mostly harmless. Rare and new sorts better, and the program behind it decides.
- Run a new list against your normal traffic before you block with it.
- TLP labels are promises. AMBER is for your organisation and its clients.
- A good hunt ends in a rule, a closed gap or a case, and always in a note with what wasn't covered.
- First visibility, then hunting.
