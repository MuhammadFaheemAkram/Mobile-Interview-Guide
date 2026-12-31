---
title: Logs and SIEM
summary: "Which logs to collect first, how to give them one shape and one clock, how long to keep them, what a SIEM costs, and how to notice that a source went silent."
level: core
tags: [logging, siem, data-lake, retention, monitoring]
checked: 2026-12-30
---

## Overview

An analyst puts two sources into one timeline, to see how somebody got to the finance folder:

```text
09:17:22  file server  omar opens share finance
10:14:07  vpn gateway  omar connected from 203.0.113.24
```

The file was opened 57 minutes before the VPN login. So the VPN can't have been the way in, the analyst writes, and the search moves on to people inside the building.

The VPN device writes **local time without saying so**, in a country one hour ahead of UTC. Its login was really at 09:14:07, three minutes **before** the file was opened. Both lines were collected, both were correct, and together they told the wrong story.

Security monitoring starts with that kind of work: get the right records, in one shape, on one clock, and keep them long enough. The system that does it is called a **SIEM** (security information and event management): it collects logs from many systems, makes them comparable, runs rules on them and lets people search.

In interviews you'll hear "which logs would you collect first?", "how long do you keep them?" and "the SIEM bill doubled, what now?". A list of log types is the junior answer. The senior answer starts with the attack you want to see, and says what you'll leave out.

## How it works under the hood

### From a line to an alert

```mermaid
flowchart TD
  A["Sources: sign-in, laptops, cloud, network"] --> B["Collect and buffer"]
  B --> C["Parse, one shape, UTC"]
  C --> D["Add context: owner, critical or not"]
  D --> E["SIEM: rules and fast search"]
  D --> F["Data lake: everything, cheap"]
  E --> G["Alert for a person"]
```

- **Collect:** an agent on the machine, a push from a device (syslog), or a pull from an API, for cloud services.
- **Parse and normalise:** cut the text into fields and give the fields the same names for every source.
- **Enrich:** add what the log doesn't know, such as "this is a payroll server" or "this account belongs to an administrator".
- **Detect:** rules run on new events. **Search:** people ask new questions.

A log store for developers does the first two steps as well. The differences are the rules that join sources, the longer memory, and the reader: somebody who assumes that a person may have tried to hide.

The SIEM is usually run by the security team, but nearly every source belongs to somebody else. Much of the real work is asking the network team for one more field.

### Which logs first

Start from questions, not from what is easy to connect. In almost every company, an attack touches accounts, machines and cloud controls. So these come first:

| Source | Question it answers |
| --- | --- |
| Sign-in logs of the company login | Who came in, from where, with which factor? |
| Endpoint events (EDR) | What ran on this laptop or server? |
| Cloud control log | Who changed rights, keys or logging? |
| Remote access and firewall | Which way in, which way out? |
| Mail system | Who got this message, who set a forwarding rule? |
| Directory servers | Who joined an admin group? |
| DNS queries | Which machine looked for this bad name? |

**EDR** (endpoint detection and response) is the agent on laptops and servers that records what programs do. The Malware and Endpoint Protection topic explains it.

Security agencies of several countries published an order in May 2025: EDR first, then network devices, then domain controllers and Active Directory, with cloud platforms further down. They say themselves that the order is loose and must fit the organisation. A company without its own data centre would put sign-in and cloud logs at the top.

> [!NOTE]
> The same agencies "strongly discourage" using the SIEM as the central place for **all** logs. Each source should have a purpose that somebody can name.

Then your own applications: login, refused access, changed rights, exports. No product knows that 4,000 invoices in one download is strange. The Errors, Logs and Data Exposure topic in the App & API Security track says what such a line needs.

### One shape for every source

The same fact, "who tried to log in from where", has another name in each system:

| Source | User | Address |
| --- | --- | --- |
| Linux SSH | in the text after `for` | in the text after `from` |
| Windows 4624, 4625 | `TargetUserName` | `IpAddress` |
| AWS CloudTrail | inside `userIdentity` | `sourceIPAddress` |
| Kubernetes audit | `user.username` | `sourceIPs`, a list |

Without **normalising**, each rule must be written four times, and the question "where else was this address?" is four searches. So the pipeline maps all of them to one schema. Two known ones are Elastic's ECS and the vendor-neutral **OCSF**. Which one matters less than having one.

Three rules keep it honest:

- **UTC everywhere, with the zone written down.** Classic syslog lines have no zone and no year, so the collector must know the zone of each device. Keep two times: when it happened and when it arrived.
- **Keep the raw line** next to the fields, or at least in the archive. A parser has bugs, and in a legal case the original counts.
- **Count what didn't parse.** An update changes one word, the lines still arrive, and the field `user` is empty from that day on. Nothing turns red.

> [!NOTE]
> **Coming from mobile or backend:** it's the problem of analytics events from three app versions. The event arrives, but `user_id` became `userId` in version 8, and the chart is quietly wrong.

### How long to keep them

Think of two numbers: how late you find out, and how far back you must look then.

Mandiant's report on its investigations of 2025 gives a **median dwell time of 14 days**: half of the intruders had been inside longer than that before anybody noticed. For espionage cases it was 122 days. So 30 days of logs are too short for the cases that hurt most.

A common shape is 30 to 90 days for fast search and a year in cheap storage. Rules may decide for you: the card standard PCI DSS asks for 12 months, with the latest three months immediately available.

Check what each platform keeps by itself, because it's often less than people think. Microsoft Entra ID keeps sign-ins for 7 days on the free tier and 30 days on the paid ones (December 2026). Buying the bigger plan after an incident doesn't bring old records back.

Logs are also personal data. Who worked at 23:00 and from where is in there. So keep them for a stated reason, with an end date and few readers. In several countries, the workers' council has a say.

### The bill, and why there are two stores

Suppose a company with 300 people and 350 machines, and a SIEM that costs $3 for each GB taken in:

| Source | Events a day | GB a day |
| --- | --- | --- |
| Sign-in | 60,000 | 0.12 |
| Cloud control log | 2 million | 3 |
| Endpoint events | 5.25 million | 5.25 |
| DNS queries | 2.1 million | 0.63 |
| Firewall connections | 20 million | 8 |
| Web access logs | 40 million | 24 |

```text
everything into the SIEM:  41 GB/day = 1,230 GB/month = $3,690
the first four only:        9 GB/day =   270 GB/month =   $810
```

The web logs are 59% of the bill, and few rules read them. But after a break-in you'll want them.

So many teams now split. The **SIEM** gets what rules need today. A **data lake** gets everything: compressed files in object storage, searched with SQL when needed. If the files shrink to a tenth and storage costs $0.023 a GB each month, a full year of all six sources is about 1,476 GB, or $34 a month.

The lake isn't free. Searches are slower, some cost money per run, and somebody must keep the tables in order. It's a bad place for a rule that should wake a person within minutes.

### SOAR and XDR in two paragraphs

**SOAR** (security orchestration, automation and response) runs steps after an alert: look up the owner, ask an address list, open a ticket, and perhaps lock an account. Today it's often a part of the SIEM. Automate the gathering first. An action that can stop the business needs a person or a very sure rule.

**XDR** is a vendor's bundle: endpoint, mail, identity and cloud signals of mostly one maker, already joined. It works sooner than a SIEM that you fill yourself. It sees little of what isn't in the bundle, such as your own application.

## In practice

### Turning text into events

These are real lines from an SSH server (OpenSSH 10.3) in a lab:

```text
Dec 30 15:35:35 web-1 sshd-session[64]: Failed password for omar
  from 198.51.100.9 port 36053 ssh2
Dec 30 15:35:47 web-1 sshd-session[82]: Failed password for invalid user
  admin from 203.0.113.24 port 41505 ssh2
```

(Each is one line in the file.) The core of a parser is two patterns, one for the head and one for the login:

```python
LINE = re.compile(r"^(?P<ts>\w{3} +\d+ [\d:]{8}) (?P<host>\S+) "
                  r"sshd(?:-session)?\[(?P<pid>\d+)\]: (?P<msg>.*)$")
LOGIN = re.compile(r"^(?P<word>Accepted|Failed) (?P<method>\S+) for "
                   r"(?P<bad>invalid user )?(?P<user>.*) from (?P<ip>\S+) "
                   r"port \d+ ssh2(?:: \S+ (?P<key>\S+))?$")
```

Out comes an event in our own small schema (the raw line is left out here):

```json
{"time": "2026-12-30T15:35:47+00:00", "host": "web-1",
 "action": "login", "outcome": "failure", "method": "password",
 "user": "admin", "user_exists": false, "src_ip": "203.0.113.24"}
```

Look at the first pattern. Since OpenSSH 9.8, these lines come from `sshd-session`, not `sshd`. With the old pattern, 146 of the 147 lines in this file aren't parsed. That's why the script ends with a count, and why the count belongs on a dashboard:

```text
not parsed: 0
```

The text after `for` was typed by a stranger. Treat it as data in every later step: in the SQL, on the web page of the SIEM, and in the prompt of an AI assistant.

### What normalising does to the size

A million such logins, generated in the same format:

| Form | Size |
| --- | --- |
| Raw text | 108 MB |
| JSON with fields and the raw line | 303 MB |
| The same JSON, zstd | 28 MB |
| Parquet with the raw line | 24 MB |
| Parquet, fields only | 5 MB |

**Parquet** is a file format that stores column by column, so equal values sit together and compress well. Note the second row: if you pay for each GB taken in, ask whether it's counted before or after your fields are added.

### Which source went silent?

A broken source makes no error. It makes no alerts either, and that looks like a good week. So compare each source with a list of what **should** be there. This runs on DuckDB; other SQL engines need small changes:

```sql
WITH seen AS (
  SELECT source,
         max(time) AS last_seen,
         count(*) FILTER (WHERE time >= now_ts - INTERVAL 1 DAY) AS today,
         count(*) FILTER (WHERE time < now_ts - INTERVAL 1 DAY) / 7
           AS usual
  FROM events, (SELECT TIMESTAMP '2026-12-30 09:00:00' AS now_ts)
  WHERE time >= now_ts - INTERVAL 8 DAY
  GROUP BY source)
SELECT e.source, s.last_seen, s.today, round(s.usual) AS usual,
       CASE WHEN s.source IS NULL THEN 'not in 8 days'
            WHEN s.today = 0 THEN 'silent'
            WHEN s.today < 0.3 * s.usual THEN 'far too few'
            ELSE 'ok' END AS state
FROM expected_sources e LEFT JOIN seen s USING (source)
ORDER BY state = 'ok', e.source;
```

On sample data:

```text
source         last_seen            today  usual  state
backup-server  NULL                 NULL   NULL   not in 8 days
endpoint       2026-12-30 08:58:47  566    3062   far too few
vpn            2026-12-28 18:56:01  0      108    silent
cloud-audit    2026-12-30 08:59:50  922    930    ok
```

`backup-server` is found only because of `expected_sources`. A query on the events alone can't show what never arrived. The same label covers a source that stopped more than eight days ago, because the query looks no further back. And `endpoint` is the nasty one: its newest event is one minute old, but four of five are missing. Compare weekends with weekends, or this wakes people every Saturday.

## Pitfalls and interview traps

> [!TRAP]
> **"Collect everything, then we'll see."** You pay for it every day, searches get slower, and nobody owns the sources. Name the question first. What has no question goes to the lake, or nowhere.

> [!TRAP]
> **Trusting the order of a merged timeline.** Times without a zone, wrong clocks and late delivery all move events. Before you say "A came before B", check how each source writes its time.

> [!TRAP]
> **No alerts means no attacks.** It may also mean that an agent died or a field is empty. Watch the age, the amount and the parse errors of each source.

> [!TRAP]
> **The only copy of a log is on the machine that was attacked.** Whoever has root there can delete it. Send events away within seconds, to an account or system where the administrators of the source can't delete.

> [!TRAP]
> **Reading the platform's default as your retention.** Event history, sign-in logs and firewall buffers end after days or weeks. Find out before you need day 31.

> [!TRAP]
> **Assuming that a log is switched on.** Reads of cloud storage objects, Windows command lines and Kubernetes audit events on many set-ups are off until somebody turns them on.

## Interview questions

### Q1. What is a SIEM, and how is it different from a normal log system?

A SIEM collects security-relevant events from many systems, gives them one shape, runs detection rules on them and lets analysts search and investigate.

A log system for developers collects and searches too. The difference is the use. Developers look at their own service, mostly at the last days. A security team joins sources that belong to different teams: a VPN login, then a file server, then a cloud key. It looks back months, and it must assume that somebody tried to hide or delete traces.

So a SIEM adds normalising, rules across sources, context such as the owner of a machine, and a case or ticket around an alert.

It isn't useful by itself. Without chosen sources, tested rules and people who react, it's an expensive archive. I'd ask first who reads the alerts, and only then which product.

### Q2. You start in a company with no central security logs. Which do you collect first?

I start with the sign-in logs of the company login, because most attacks use an account at some point, and one source covers every connected application. It's also little data.

Second, endpoint events from an EDR agent on laptops and servers. They show what ran. Third, the control log of the cloud account: new keys, changed rights, logging switched off. Fourth, remote access and the mail system.

I'd do these four well before I connect twenty sources. For each one I write down which three questions it must answer, who owns it, how long we keep it and what a normal day looks like.

If the company runs its own Active Directory, the domain controllers move up to second place.

Web access and firewall logs go to cheap storage from the start. They're large, and mostly useful after the fact.

### Q3. How long should security logs be kept?

Longer than it takes to notice an attack, plus the time you need to look back. Mandiant's cases of 2025 had a median of 14 days between entry and discovery, and 122 days for espionage. So with 30 days, the beginning of a serious case is often already gone.

My usual proposal is 90 days of fast search and one year in cheap, compressed storage. Card data has a fixed rule: 12 months, three of them immediately available.

There's a limit on the other side too. Logs contain personal data, so I need a reason and an end date. "Forever, just in case" isn't a reason.

I'd test it once a year: pick a day eleven months ago and try to answer a real question from the archive. An archive that nobody has ever read may be unreadable.

### Q4. What does normalising mean, and what goes wrong with it?

Different systems use different names for the same thing. Windows says `IpAddress`, CloudTrail says `sourceIPAddress`, and an SSH server writes the address in a sentence. Normalising maps them to one schema, so that one rule and one search work for all.

Three things go wrong. The parser breaks after an update: lines still arrive, but the fields are empty, so rules stop matching without an error. The mapping loses meaning: "blocked" and "failed" both become `failure`, although one never reached the login. And time: a device writes local time without a zone, and the merged timeline is an hour off.

So I keep the raw line, I store everything in UTC, and I count events that weren't parsed and fields that are suddenly empty. A small test feeds real sample lines from each source through the parser in the pipeline.

### Q5. Our SIEM bill doubled this year. How do you bring it down without going blind?

First I measure. I list GB per source, and next to it how many rules and how many searches used that source in the last 90 days. Usually one or two sources are more than half of the volume, often firewall or web logs, and few rules read them.

Then I work in order of risk. Remove duplicates and debug events. Drop fields nobody reads. Move the large, rarely used sources to a data lake with SQL on top. Keep in the SIEM what a rule needs within minutes.

Before I move a source, I check our last incidents: would this have hurt us? A search that takes five minutes instead of five seconds is fine in an investigation, but not in a rule.

I don't cut all sources by the same share, and I don't shorten everything to 14 days. That saves money on exactly the day we need the data.

I show the saving with numbers, for example from 41 GB to 9 GB a day.

### Q6. How do you notice that a log source has stopped?

Not from the alerts, because a dead source makes none. I need a list of the sources that should exist and a check against it.

For each source I watch three things: the age of the newest event, the number of events compared with the same weekday, and the share that didn't parse or has empty key fields. Age alone isn't enough. If 80% of the laptops stop sending, the newest event is still a minute old.

For important sources I add a heartbeat: a harmless known event, for example a test login every hour, and a rule that expects it. If it doesn't come through the whole chain, somebody gets a ticket.

And it's a detection too. An attacker may switch off an agent or a log on purpose. So for a critical server, sudden silence goes to the security team, not only to the platform team.

### Q7. What is wrong with this design?

```text
Each server writes to /var/log and keeps 30 days.
Server admins copy the files to the SIEM every night.
The SIEM stores the parsed fields and drops the raw line.
All 60 engineers can edit the SIEM's indexes.
```

The first problem is the night. For up to a day, the only copy is on the machine that may be attacked, and an attacker with root deletes it. Rules also run a day late. An agent should send events within seconds.

Second, the raw line is gone. If the parser had a bug, nothing can be repaired, and as evidence it's weak.

Third, everybody can change the records. Then we can't show that they're complete, and an attacker needs only one of 60 accounts. Writing belongs to the pipeline, deleting to nobody before the end date, and administrators of the sources shouldn't be administrators of the store.

I'd also ask about time zones, about what happens when the SIEM is down, and whether anybody checks that all servers really send.

### Q8. SIEM or data lake?

For most companies I'd use both, with different jobs.

The SIEM gets events that a rule must read within minutes: sign-ins, endpoint alerts, changes in the cloud. It has fast search, ready rules and case handling, and each GB is expensive.

The lake gets everything, compressed in object storage, for a year or more. An investigation needs firewall and web logs from four months ago, and there a search may take minutes. It's cheap per GB, but we pay in engineering: schemas, partitions, access rights, late data.

A small company without a data engineer should stay with a SIEM, or a managed service, and send few sources. A company with a strong data team can even run most detections on the lake.

My test is a real question: "show all connections to this address in the last six months". Who can answer it, how long does it take and what does it cost?

### Q9. How do you protect the logs themselves?

I assume that an attacker wants to delete or change them, or at least stop new ones.

So events leave the machine within seconds. The store is in a separate account or system, with its own few administrators. The senders may only add. For the archive I use storage that can't be deleted before the end date, even by an administrator.

Then I watch the logging itself: a trail stopped, an audit policy changed, a Windows log cleared (event 1102), an agent removed. Those are among the strongest signals, because there is rarely a good reason for them.

Reading matters too. The logs hold names, addresses and sometimes secrets by mistake. So reading is by role, and searches are recorded.

The honest limit: once somebody controls a machine, new events from it can be false. What was sent before that moment is still good.

### Q10. In an incident, two sources contradict each other in time. How do you handle it?

I don't pick the one that fits the theory. I find an event that both sources saw, and compare.

First I check how each source writes time: UTC or local, with a zone or without, the time of the event or of its arrival. An offset of exactly one or two hours is nearly always a zone. A few minutes is a wrong clock. Delays that change from line to line suggest that I'm looking at the arrival time.

If a VPN login and the firewall's connection record belong together, their difference is the offset, and I apply it to that source for this case. I write the correction into the notes, and I don't change the raw data.

In the report I give times in UTC and say how sure I am: "09:14, plus or minus one minute".

Afterwards I fix the cause: time synchronisation on the devices and the zone in the parser.

> [!SENIOR]
> Say what you'd conclude if the gap can't be explained: "the order of these two events isn't proven". A timeline with one marked doubt is worth more than a clean one that is wrong.

### Q11. How would you show management that the logging money is well spent?

Not with the number of events collected. That grows with the bill and says nothing.

I take five to eight attacks that would really hurt this company: a stolen admin account, encrypted file servers, a customer export. For each one I show which log would reveal which step, whether it's connected, and whether we've tested it. That's a small table with green and empty cells, and a manager understands it.

Then two or three measures: the share of machines and cloud accounts that send data, the days we can look back, and how long it took to answer the main question in the last case or exercise.

And I show what we chose not to collect, with the reason and the saving. It makes the rest believable. If a cell is empty and the risk is large, that's my next request for money, with a price.

## Problem solving

### Problem 1: One week, 20 GB a day

A clinic group has 600 staff, one cloud account, its own Active Directory, and no central logs. You get a SIEM with a limit of 20 GB a day. The estimates: sign-ins 0.3, domain controllers 4, endpoint events 11, cloud control log 1, mail 0.7, DNS 1.5, firewall 14, patient portal access log 6. What do you connect, in which order, and what happens to the rest?

#### Solution

The total is 38.5 GB a day, so about half must stay out.

```text
sign-ins 0.3 + domain controllers 4 + cloud 1 + mail 0.7 =  6.0
endpoint events 11                                       = 17.0
DNS 1.5                                                  = 18.5
```

The order: sign-ins, domain controllers, cloud and mail in the first days, because they're small and cover accounts. Endpoint events next. They're the largest, so check which event types the agent can leave out. DNS last. That leaves 1.5 GB for bad days.

Firewall (14) and the portal's access log (6) go to object storage with a year of retention, and a tested query.

But the portal holds patient data. "Who opened this record?" isn't answered by an access log that has only paths. Ask the team for a small audit event: who, which record, which action. It's a few MB a day, and it goes into the SIEM.

Then check the time zones, build the list of expected sources, and set an alert at 19 GB, just above a normal day. Find out what the product does at the limit: some stop taking data in, and an attacker who makes noise could cause that.

### Problem 2: Four events and one login

An investigation has these records about one account. Which order is right, and what would you check?

```text
A  sign-in log   2026-12-30T07:02:10Z       login ok, unknown device
B  mail server   30/12/2026 08:03:55        forwarding rule created
C  proxy         1767078300                 upload, 2 GB
D  help desk     30 Dec, "just before 9"    password reset by phone
```

#### Solution

Bring everything to UTC, and note what you assumed. A is UTC. B has no zone. If the server writes local time at UTC+1, it's 07:03:55, less than two minutes after A. That fits, but it's an assumption until the server's configuration confirms it.

C is a Unix timestamp, which is always UTC. `date -u -d @1767078300` prints 30 December **2025**, 07:05. So it's a year off. Either the upload belongs to another story, or the proxy's clock is wrong. Don't drop it and don't bend it: compare the proxy's newest record with the real time.

D comes from a person. "Just before 9" is local, so around 07:50 UTC, after the login. But if people remember a call as later than it was, the reset may have been the way in. The ticket or phone system has the exact time.

The likely order is A, B, D, with C open. Don't wait for certainty to act: block the account and end its sessions now. D decides where you look next. If the reset came first, a caller probably tricked the help desk. If not, the attacker already had the password or a session.

## Recap

- Start from questions: who came in, what ran, who changed rights, what left. Then choose the source.
- Sign-in, endpoint, cloud control log, remote access and mail come first in most companies.
- One schema, UTC with the zone written down, the raw line kept, and parse errors counted.
- Half of the intruders in Mandiant's 2025 cases were inside for more than 14 days. Keep about 90 days fast and a year cheap.
- The SIEM gets what a rule needs within minutes. A data lake keeps the rest for investigations.
- A silent source looks like a quiet week. Check each one against a list of expected sources.
- Logs leave the machine within seconds and can't be deleted by the administrators of the source.
- Logs are personal data: a reason, an end date, few readers.
