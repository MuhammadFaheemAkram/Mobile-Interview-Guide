---
title: Write the Detection
summary: "Six exercises from a short story to a working rule in Sigma or SQL. Each comes with events that must match, events that must not, and the version that looks right and isn't."
level: advanced
tags: [detection-engineering, sigma, sql, puzzles, interview-practice]
checked: 2026-12-30
---

## Overview

A rule reports logins from outside the office. It's too loud, because the office itself is in it. The office network is `192.168.0.0/16`, so somebody adds an exclusion:

```yaml
detection:
  login:
    event: accepted
  office:
    src_ip|startswith: '192.'
  condition: login and not office
```

Silence. Everybody is pleased. Then I gave it three logins: one from the office, one from `203.0.113.77` and one from `192.0.2.44`, which is an address on the internet. It should report two. It reported one.

`192.` covers 16.8 million addresses, and the office owns 65,536 of them. The correct line is `src_ip|cidr: '192.168.0.0/16'`. With it, the rule reported both.

Nothing in the review showed this. The rule was valid and the noise was gone. What was missing is a third event in a test file.

A detection is a small program that decides whether a log line deserves a person's attention. The round "write the detection" gives you a short story about an attack. You write the rule, in Sigma, in SQL or in words. Sigma is a common text format for such rules. A tool translates it into the language of the log system that a company uses.

Interviewers rarely check your syntax. They ask: which log shows it, what separates it from normal work, what will this rule miss, and how do you know that it works?

## How to work

### From the story to the rule

```mermaid
flowchart TD
  A["Which step leaves a trace?"] --> B["Which log has it? Is it on?"]
  B --> C["What is true in every variant?"]
  C --> D["Who does the same thing for a good reason?"]
  D --> E["Write events that match and events that do not"]
  E --> F["Write the rule"]
```

The rule comes last. If you begin with it, you test what you wrote. If you begin with the events, you test what you meant.

The third box decides how long the rule will live. A file name or an address changes with the next attack. "A text editor starts a command shell" doesn't change so easily.

### A test bench on your laptop

`sigma match` runs a rule against recorded events, without any log system. That's enough for all exercises here.

```bash
pipx install sigma-cli
sigma match -f jsonl --product aws --service cloudtrail \
  --timestamp-field eventTime -e events.jsonl rule.yml
```

The events are in a file with one JSON object per line. I add a field `case` to each, such as `"no: own key"`, so that a result explains itself. The tool prints the matches and a count. By default it shows only the fields that the rule uses. `-F jsonl` prints the whole event, `case` included.

```text
6 events processed, 2 matches of 1 rule.
```

To see what a real system would run, translate the rule. With the plugin for SQLite, a small database in a file, I ran the generated query on the same events:

```bash
sigma plugin install sqlite
sigma convert -t sqlite --without-pipeline rule.yml
```

> [!NOTE]
> **Coming from mobile or backend:** this is test-driven development. The matching events are your tests. The events that must **not** match are more important, because a rule with too many false alarms gets switched off by tired people.

The rules below are shortened. A real one also has an `id`, an author, a date and the ids of the ATT&CK techniques. ATT&CK is a public catalogue of attack methods.

## Problem solving

### Problem 1: The account nobody should use

An AWS account has a root user. It can do everything, and daily work never needs it. The team wants to know each time it's used. Write the rule for CloudTrail, the log of all management calls.

A first version, `userIdentity.type: Root`, reports a use on a night when nobody was awake:

```json
{"eventName": "CreateGrant", "eventType": "AwsApiCall",
 "userIdentity": {"type": "Root", "invokedBy": "rds.amazonaws.com"}}
```

What is this event, and how do you keep it out without losing real ones?

#### Solution

An AWS service did something on behalf of the account. The field `invokedBy` exists only in that case. If a person started it, for example by creating a database as root, that call has its own event without the field, and the rule still sees it. A second group are events that AWS itself creates, with `eventType: AwsServiceEvent`.

```yaml
title: AWS root user used
status: experimental
logsource:
  product: aws
  service: cloudtrail
detection:
  root:
    userIdentity.type: Root
  by_aws_service:
    userIdentity.invokedBy|exists: true
  service_event:
    eventType: AwsServiceEvent
  condition: root and not (by_aws_service or service_event)
level: high
```

| Event | Expected |
| --- | --- |
| Root logs in to the console | match |
| Root creates an access key | match |
| A service with `invokedBy` | no |
| `AwsServiceEvent` | no |
| A normal user with the name `root` | no |

The last line is a good test to mention. The rule looks at the **type** of the identity, not at a name that anybody can choose.

**False alarms that stay:** the yearly test of the emergency login. Don't exclude it. The team announces it, the alert comes, and that proves that the rule still works.

**What it misses:** accounts whose log doesn't arrive in one place. The query is the easy part. The hard part is one trail for the whole organisation.

### Problem 2: A key for somebody else

An attacker holds a stolen login in AWS and wants to stay. So they create an access key for a second user, one that nobody watches. Users who create a key for **themselves** are normal in this company, and an onboarding role creates keys for new colleagues.

Your colleague suggests this SQL:

```sql
SELECT * FROM events
WHERE event_name = 'CreateAccessKey'
  AND actor_user <> target_user;
```

Which attacker walks past it?

#### Solution

The one who works with a **role**. A server or a function in AWS has no user name, so `actor_user` is NULL. In SQL, `NULL <> 'backup-admin'` isn't true, it's unknown, and the row disappears. I tried it: the query found the user who made a key for another user, and lost the role. A stolen web server role is exactly the case that hurts.

In SQLite, `actor_user IS NOT target_user` finds both. In Postgres it's `IS DISTINCT FROM`. In Sigma:

```yaml
title: Access key created for another user
status: experimental
logsource:
  product: aws
  service: cloudtrail
detection:
  created:
    eventSource: iam.amazonaws.com
    eventName: CreateAccessKey
    responseElements.accessKey.userName|exists: true
  own_key:
    responseElements.accessKey.userName|fieldref: userIdentity.userName
  onboarding:
    userIdentity.sessionContext.sessionIssuer.arn: >-
      arn:aws:iam::123456789012:role/onboarding
  condition: created and not own_key and not onboarding
falsepositives:
  - An administrator who helps a colleague; ask for the ticket
level: high
```

`fieldref` compares two fields of the same event. Two choices are worth explaining:

- I take the name from the **response**, not from the request. A user who creates a key for themselves may leave the name out of the request. The response has it.
- The response exists only when the call worked, so refused attempts don't match. Many refusals are a signal too, but that's another rule with another level.

Six events, two matches: user for user, and role for user.

**The holes that stay:**

- A second key for the **same** user. It looks like normal key rotation. For users that belong to pipelines, I'd write a second rule: any new key at all is an alert.
- The onboarding role. Whoever controls it is invisible here. It should only create keys for users that are a few minutes old, and that check needs a query, not this rule.
- Another way to stay, such as a console password for that user (`CreateLoginProfile`). It's a different event, so it needs its own rule.

> [!WARNING]
> How a missing field behaves depends on the translation. The SQLite plugin wraps such parts in `COALESCE(..., 0)`, which treats unknown as false. Another system may not. So a test event with the field missing belongs in every set.

### Problem 3: Word opens a shell

A mail brings a document. Somebody opens it, and a macro starts a command shell that loads the next stage. The laptops record each new process with its parent. Write the rule. One thing is known: the planning team has an Excel add-in that starts `cmd.exe` each morning to refresh its data.

#### Solution

What's true in every variant: a program for documents becomes the **parent** of a program that runs scripts.

```yaml
title: Office program starts a script host
status: experimental
logsource:
  product: windows
  category: process_creation
detection:
  office:
    ParentImage|endswith:
      - '\winword.exe'
      - '\excel.exe'
      - '\powerpnt.exe'
      - '\outlook.exe'
  script_host:
    - Image|endswith:
        - '\powershell.exe'
        - '\cmd.exe'
        - '\wscript.exe'
        - '\mshta.exe'
    - OriginalFileName:
        - 'PowerShell.EXE'
        - 'Cmd.Exe'
        - 'wscript.exe'
        - 'MSHTA.EXE'
  planning_addin:
    ParentImage|endswith: '\excel.exe'
    CommandLine: 'cmd.exe /c "C:\Program Files\PlanTool\refresh.cmd"'
  condition: office and script_host and not planning_addin
level: high
```

Three details carry the rule:

- **The backslash** in `'\cmd.exe'`. Without it, `mycmd.exe` matches too.
- **`OriginalFileName`** comes from inside the file. If someone copies PowerShell to `update.exe`, the path is new and this field is still the old one. The two blocks under `script_host` are a list, and a list means OR.
- **The exception is a complete command line.** If I had written `CommandLine|contains: 'PlanTool'`, an attacker who adds that word anywhere would be invisible.

I tested the last point with `cmd.exe /c a.cmd & "C:\Program Files\PlanTool\refresh.cmd"`, started by Excel. It matches, as it should. The normal add-in doesn't, and neither does Word opening a browser.

**Who fires it by honest work:** another add-in or a self-made macro that calls a script. Run the rule over the last 30 days before it wakes anybody.

**What it misses:** every program that isn't in the lists. I tried four: OneNote as the parent, and `pwsh.exe` (PowerShell 7), `cscript.exe` and `rundll32.exe` as the child. None matched. The real lists are longer, and somebody has to maintain them. It also misses a macro that uses a detour, so that another Windows service becomes the parent, and any laptop that doesn't record processes. `OriginalFileName` is in Sysmon's events, but not in the built-in Windows event 4688, so check your source.

**Better than detecting:** block it. Windows can stop Office from starting child processes. This rule then watches the machines with an exception.

### Problem 4: One password, many names

Password spraying: the attacker tries one common password on many accounts, so no account gets locked. A failed Windows logon is event 4625, with the fields `TargetUserName` and `IpAddress`.

You have a morning of events with four sources:

| Source | What happens |
| --- | --- |
| `10.20.7.31` | 12 names, one each, in 8 minutes |
| `10.20.7.40` | Tomasz fails 30 times in 8 minutes |
| `10.20.7.55` | 12 names in one hour |
| `-` | 12 names, no address in the event |

First guess: "10 failures from one address in 10 minutes". What does it report?

#### Solution

It gives 27 alerts, and 21 of them are Tomasz, who forgot his password after a holiday. Three more are for the address `-`, which isn't an address.

Spraying isn't about the number of failures. It's about the number of **different names**. In Sigma this is a correlation: one rule finds the single events, a second one counts over them.

```yaml
title: Failed Windows logon
name: failed_logon
status: experimental
logsource:
  product: windows
  service: security
detection:
  selection:
    EventID: 4625
  no_address:
    IpAddress: ['-', '127.0.0.1', '::1']
  condition: selection and not no_address
level: informational
```

```yaml
title: Password spraying from one address
status: experimental
correlation:
  type: value_count
  rules:
    - failed_logon
  group-by:
    - IpAddress
  timespan: 10m
  condition:
    field: TargetUserName
    gte: 10
level: high
```

Both documents go into one file, with `---` between them. Now there are 3 alerts, all for `10.20.7.31`: at the tenth, eleventh and twelfth name. The log system should group them into one case. (The levels differ on purpose: a single failed logon is only `informational`.)

**What it misses:** the third source, 12 names in an hour. A longer window finds it and also finds every shared address on a Monday morning. I'd run a second rule with a day, a higher number and a lower level.

**What else it misses:** an attacker who uses a new address for each attempt. Then turn the question round: how many accounts failed with the **same error** in the whole company, compared with a normal hour?

**And the other login protocol.** With Kerberos, a wrong password is event 4771 on the domain controller, not 4625. A spray that uses only Kerberos never reaches this rule. It needs a twin.

**The events without an address** aren't lost for good. They need their own rule, for example by computer name. An exclusion that you never look at again is a hole.

### Problem 5: The failure that worked

Refused SSH logins are noise. A success **after** many failures from the same address is an incident. The table is:

```sql
CREATE TABLE ssh (
  ts TEXT, host TEXT, src_ip TEXT, username TEXT,
  result TEXT,   -- 'failed' or 'accepted'
  method TEXT);  -- 'password' or 'publickey'
```

Write the query, here for SQLite. It must find an address that failed on `web01` and `web03` and got in on `web02`. It must not report Mira, who mistypes twice and then succeeds.

#### Solution

Join each success with the failures before it:

```sql
SELECT a.ts, a.host, a.src_ip, a.username,
       COUNT(*)                   AS failures,
       COUNT(DISTINCT f.username) AS names
FROM ssh a
JOIN ssh f
  ON  f.src_ip = a.src_ip
  AND f.result = 'failed'
  AND f.ts <= a.ts
  AND f.ts >= datetime(a.ts, '-10 minutes')
WHERE a.result = 'accepted'
GROUP BY a.rowid
HAVING COUNT(*) >= 5
ORDER BY a.ts;
```

```text
ts                   host   src_ip        username  failures  names
2026-12-29 02:38:26  web01  203.0.113.77  tomasz    6         6
2026-12-29 04:07:00  web02  203.0.113.91  backup    6         1
```

**The join is on the address only.** Adding `host` feels tidy, and it loses the second row, because no single server saw five failures before the success. Adding `username` loses the first one, where each name failed once.

**Both limits on the time are needed.** Without `f.ts <= a.ts`, failures that come after the success count too. Without the lower limit, the query grows every day and an old scan makes today's login look bad.

`names` isn't a filter. It helps the person who reads the alert: 6 names is spraying, 1 name is guessing at one account.

**The false alarm that stays:** a shared address. In my test, five people in one office mistyped once each within ten minutes. The next two colleagues who logged in with their keys were both reported. A known office address needs a higher limit, or the condition that the same name failed before.

**What it misses:** patience. An address that failed eight times at 03:10 and got in at 05:30 isn't in the result. It was in my test data, and I'd show it to the interviewer. The next step is a list of addresses that failed often this week, and an alert when one of them succeeds, no matter when.

**In production:** let it run every 5 minutes and look at the successes of the last 15, so that late log lines aren't lost between two runs. For each success it still looks back ten minutes. Then remove repeated alerts by address, host and time.

### Problem 6: The log that stopped

Attackers switch off logging. So do full disks and expired certificates. The team wants an alert when a source goes silent. The first query, for SQLite, looks fine:

```sql
SELECT source, MAX(event_time) AS last_seen
FROM logs
GROUP BY source
HAVING last_seen < datetime('now', '-60 minutes');
```

Name three sources that it treats wrongly.

#### Solution

1. **A source that never sent anything.** It has no rows, so it has no group. A new storage server whose agent was never configured stays invisible.
2. **A source with a wrong clock.** The clock of the domain controller in my data is twelve hours ahead. Its last event arrived at 11:10 and is stamped 23:10. So this query stays quiet about it until ten past midnight.
3. **A source with another rhythm.** The HR system writes once a day and is reported for 23 hours of it. A firewall that's quiet for 50 minutes isn't reported at all.

A retired server is a fourth: it's reported for ever.

The list of what **should** send can't come from the logs. It has to come from an inventory:

```sql
SELECT s.name, s.max_gap_min, MAX(l.received_at) AS last_seen
FROM sources s
LEFT JOIN logs l ON l.source = s.name
WHERE s.retired_on IS NULL
GROUP BY s.name
HAVING last_seen IS NULL
    OR last_seen < datetime('now', '-' || s.max_gap_min || ' minutes')
ORDER BY last_seen;
```

With the clock set to 12:00, it gives:

```text
name   max_gap_min  last_seen
nas02  60           (null)
fw01   5            2026-12-29 09:41:03
dc01   5            2026-12-29 11:10:01
```

`received_at` is the time when **our** system got the line. A wrong clock at the sender can't change it. When I put `event_time` back into this query, `dc01` disappeared from the result.

**What it misses:** a source that still sends, but less. If someone switches off one kind of event, the rest keeps the source alive. For the important ones, watch the volume per event type against the same hour last week.

**Who gets the alert?** Mostly it's a broken agent, so it goes to the platform team in office hours. For domain controllers and the cloud trail, it goes to the person on duty, at once.

## Pitfalls and interview traps

> [!TRAP]
> **Writing the rule first.** Say which log you'd use and what normal looks like, then write. An interviewer can't follow a rule whose purpose they have to guess.

> [!TRAP]
> **Exclusions that are wider than the noise.** `startswith: '192.'`, `contains: 'PlanTool'`, "ignore the backup account". Each one is a door for whoever finds it. Exclude the complete known case, and give each exclusion an owner and a date.

> [!TRAP]
> **A list where you meant AND.** In Sigma, several values under one field mean "one of them". For "all of them", write `contains|all`.

> [!TRAP]
> **"It has no false positives."** You haven't seen them yet. Name two people who'd trigger the rule by honest work. If you can't, ask the team that runs the system.

> [!TRAP]
> **Presenting a rule without its limits.** Say yourself what it misses. It's the sentence that interviewers wait for, and it shows that you'd know when to trust it.

## Interview questions

### Q1. An interviewer tells you a two-sentence story of an attack and asks for a detection. How do you begin?

I repeat the story as steps and ask which of them leaves a trace. Then I choose one step, usually the one that the attacker can't easily avoid and that normal users rarely do.

Next I ask about the data: which log has this, do we collect it from all machines, and which fields does it have? A perfect rule on a log that nobody switched on is worth nothing.

Then I name the honest people who do the same thing. For "a new admin account", that's the service desk, and maybe an automatic onboarding.

Only now do I write: the selection, the exclusion, the time window. I finish with two events that must match, two that mustn't, and one sentence on what the rule misses. That's about ten minutes, and most of it happens before the first line of the rule.

### Q2. What is wrong with this rule? It should find PowerShell that runs hidden and downloads something, and it has never fired.

```yaml
detection:
  selection:
    Image: 'powershell.exe'
    CommandLine|contains:
      - 'hidden'
      - 'http'
  condition: selection
```

Two bugs, and one hides the other. `Image` holds the full path, `C:\Windows\System32\...\powershell.exe`. The rule compares the whole value, so it can never be equal. It needs `Image|endswith: '\powershell.exe'`.

If you fix only that, the second bug wakes up. A list means OR, so every PowerShell with `http` in its command line matches, for example a harmless check of an internal update server. The author wanted both words: `CommandLine|contains|all`.

I ran the three versions on three events. The original found nothing. The half fix found two, one of them wrong. The full fix found exactly one.

The lesson is the missing test. One recorded event that must match would have failed on the first day. "Never fired" was a result, and nobody read it as one.

### Q3. When do you write a detection in Sigma, and when directly in the query language of your log system?

Sigma for simple facts about single events, and for simple counts: this process, this API call, ten names in ten minutes. The rule is readable, it lives in Git, thousands of public ones exist as a start, and it survives a change of product.

The native language when I need more: joins with an inventory, a comparison with last week, or functions that only this product has. A rule about silent log sources needs a list of expected sources, and I'd write that as a plain query.

The cost of Sigma is the translation. Field names must be mapped to those of your system, and a missing field may behave differently. So I test the translated query too, not only the Sigma file.

In a team I'd use both, in the same repository, with the same review and the same test events. The format matters less than that.

### Q4. A good detection rule produces false alarms from one backup account. How do you fix that without making a blind spot?

First I look at what the false alarms have in common, beyond the account. A backup job has a program, a machine, a time and a target. I exclude that combination: this account, from this server, with this command. If the same account appears from a laptop, the alert still comes.

"Ignore the backup account" is the tempting version. Attackers like such accounts, because they can read everything and nobody watches them.

Then I make the exclusion visible. It gets a reason, an owner and a date for review, in the same file as the rule. I add two test events: the backup job, which mustn't match, and the same account from another machine, which must.

If the exclusion grows to ten lines, the rule asks the wrong question. Then I'd look for another trait of the attack rather than add line eleven.

### Q5. A detection rule has had no hits for 90 days. Is that good news?

I can't tell from that number. There are three explanations: nobody did it, the rule is broken, or the log doesn't arrive any more. They all look the same on a dashboard.

So I test it. I do the harmless version of the behaviour on a test machine, for example create and delete a local user, and see if the alert arrives where a person would read it. That checks the whole chain: source, transport, parsing, rule, notification.

I'd do this regularly for the important rules, automatically if possible, and alert when the test alert is missing. Changes that nobody connects with detection break rules all the time: a system upgrade renames a program in the log, or a field gets a new name.

Then the quiet rule is good news, because I can say when it last proved that it works.

### Q6. How do you choose a threshold, such as ten different user names in ten minutes?

From our own data. I run the counting query over the last 30 days without a limit and look at the distribution: how many names per address and window are normal? If the busiest honest address reaches six, ten is a reasonable start. If a shared address of a branch office reaches forty, one number for everybody doesn't work.

Then I think about the attacker. Our lockout policy is public knowledge inside the company, so a patient attacker stays below it. A short window with a low number finds the fast one. A long window with a higher number finds the slow one, with a lower level.

I'd write the reason next to the number in the rule. In half a year, somebody will want to raise it because of noise, and they should know what they give up.

And I'd say what no threshold solves: attempts from a new address each time. That needs a count over the whole company.

### Q7. Your detection query runs every five minutes over the last five minutes of logs. What can go wrong?

Late lines fall through. A log line has the time when it happened and the time when it arrived. If a laptop was offline or a queue was full, the line arrives after the run that should have seen it, and the next run looks at a later window. An attacker doesn't even need to plan this.

I'd let the windows overlap, or select by arrival time instead of event time. The first gives the same alert twice, so I need a stable key to remove duplicates, for example rule, account, address and hour.

A second problem is a sequence that crosses the border: four failures in one window, the success in the next. The query must look back further than it moves forward.

And clocks. A machine whose clock is an hour ahead writes events into the future. I keep both times in the log system, so I can measure the difference and alert on it.

### Q8. As the new lead you find 400 detection rules, 300 alerts a day and three analysts. What do you do in the first month?

I measure before I delete. For each rule: how many alerts, how many led to any action, when was it last tested, who owns it? Usually a few rules make most of the noise.

In week one I take the ten loudest. Each gets a better condition, a lower level that only feeds a dashboard, or an end. I agree with the analysts, because they know which ones they close without reading.

Then I look from the other side: which five attacks would hurt this company most, and would we see them? I test that with harmless actions, step by step. There will be gaps in the middle of 400 rules.

From then on, a rule needs an owner, test events, a short text on what to do, and a review date. I'd rather have 60 rules that someone trusts.

I'd tell my manager about the risk openly: we switch things off on purpose, here is the list, and here is what we'd no longer see.

### Q9. The most dangerous step of a known attack leaves no trace in any log you have. What do you tell the team?

That we can't detect this step today, in those words. An invented rule that never fires is worse than a gap on a list, because people rely on it.

Then I look at the steps before and after. An attack is a chain. If copying a password database is invisible, the login to that server and the use of the stolen accounts may not be.

Next is the price of seeing it: a log setting, a sensor, a decoy account that nobody should ever use. Some are free and need only a decision. Others cost storage or a product, so I bring a number and the scenario it covers.

And I ask whether we can prevent it. If only two people and one machine can reach that server, the missing log matters less.

The gap goes on the risk list with an owner. After the next incident, nobody should have to find out that somebody knew.

### Q10. An AI assistant wrote 30 Sigma rules in an afternoon, and all of them are valid. Do you merge them?

Not as they are. Valid means that the format is right. It doesn't say that the fields exist in our logs, that the behaviour is an attack, or that nobody here does it for a living.

I'd treat them like code from a new colleague who works fast. Each rule needs events that match and events that don't. The events should come from a recording, not from the same assistant, because otherwise a wrong idea of the log is tested with the same wrong idea.

Then each rule runs over the last 30 days of our data, without sending alerts. A rule with 2,000 hits needs work. A rule with zero needs a test that shows it can fire.

I'd merge the few that cover a gap on our list. Thirty rules mean thirty things that wake people up and need an owner. Writing was never the expensive part.

Where such a tool does help me: explaining a strange command line, a first draft, and the question "which variants does this rule miss?".

### Q11. How do you decide whether a detection is low, medium or high?

By what a person should do when it fires, and how fast. High means that somebody stops their work now, also at night. Medium means today. Low isn't an alert for a person at all: it's kept as a hint for other investigations.

Two things go into it. How bad is it if it's true? And how often is it true? A cleared audit log on a domain controller is rare and bad, so it's high. A single failed login is common and usually nothing, so it's a hint.

Context can raise the level. The same event on a test laptop and on the payment server deserves different answers, and that comes from the asset list, not from the rule.

I check it against reality after a month. If analysts closed 95 of 100 high alerts without any action, it isn't high, whatever I thought when I wrote it. If a medium alert turned out to be the first sign of a real incident, I raise it.

## Recap

- Choose the step that leaves a trace, and check that the log is switched on everywhere.
- Write the events first: some that must match, and more that must not.
- Look for what stays the same in every variant, such as parent and child process.
- An exclusion covers one complete known case. A prefix or a single word is a hole.
- In SQL, a comparison with NULL is unknown and the row disappears. Test with a missing field.
- For spraying, count different names. For a break-in, look for the success after the failures.
- Silence needs an inventory: a source that never sent anything isn't in the logs.
- Use the time of arrival where the sender's clock can't be trusted.
- Say what the rule misses before somebody asks.
