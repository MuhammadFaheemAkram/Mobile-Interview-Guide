---
title: Writing Detections
summary: "From the behaviour you want to catch to a rule in Sigma, a test with recorded events, an exception that doesn't open a hole, and an honest picture of what you'd miss."
level: senior
tags: [detection-engineering, sigma, false-positives, detection-as-code, testing]
checked: 2026-12-30
---

## Overview

A rule reports every SSH login that comes from outside the company's network. It fires 40 times a day, always for the account `deploy`, because the build servers log in from another network. So a colleague adds an exception, and the review takes a minute:

```yaml
    filter_deploy:
        user: deploy
    condition: selection and not 1 of filter_*
```

The next day: no alerts at all, and a thank-you in the chat. I ran both versions on a sample day of 66 logins. The old rule matched 41 times, the new one 0 times. The 41st was this:

```text
23:41:12  deploy  203.0.113.24  publickey  success
```

Somebody used the build servers' key from an address that nobody knows. The exception was meant for a **place** and was written for a **name**, the one name an attacker would want.

A **detection** is a rule that looks at events and says "a person should see this". Writing one is easy. Knowing what it misses, keeping it quiet enough to be read, and proving next month that it still works is the job, and it has a name: **detection engineering**.

Interviewers give you a behaviour ("somebody creates a cloud key for another user") and ask for the rule. Then they ask for its false positives, and how you'd test it.

## How it works under the hood

### Start with what the attacker must do

You can detect a **fixed value**, such as a bad address or a file's hash. It's precise, and the attacker changes it in a minute. Or you detect a **behaviour**: something they need to do to reach their goal. It lives longer and makes more noise.

Before any syntax, write one sentence with four parts:

> When **who** does **what** on **which system**, and it's not **the normal case**, we want to know, because...

"When an address fails to log in to **many different accounts** within minutes, and it's not an office, we want to know, because one password is being tried on everybody." This is called **password spraying** (ATT&CK technique T1110.003). It avoids the lock that stops many guesses on one account.

```mermaid
flowchart TD
  A["Behaviour in one sentence"] --> B{"Do we log it?"}
  B -->|no| C["Get the log first"]
  B -->|yes| D["Rule and exceptions"]
  D --> E["Test: recorded attack, normal day"]
  E --> F["Look back 30 days: how many?"]
  F --> G["Live, with an owner and a first step"]
  G -->|too noisy or silent| D
```

The first question stops many ideas. If nobody records reads of the storage bucket, no rule can see them.

### A Sigma rule, line by line

**Sigma** is an open format for rules in YAML. A converter turns it into the query language of your SIEM. That helps in three ways: rules can be shared, they survive a change of product, and they're text files, so they fit into git. The public collection has more than 3,000. Take the twenty that fit your risks, not all of them.

```yaml
title: SSH login from outside the company
id: 1b0f6d1e-90d6-4b0e-8f0a-6f1d2a3c4b55
status: test
logsource:
    product: linux
    service: sshd
detection:
    selection:
        action: login
        outcome: success
    filter_office:
        src_ip|cidr: 198.51.100.0/24
    filter_build_servers:
        user: deploy
        src_ip|cidr: 192.0.2.0/28
    condition: selection and not 1 of filter_*
level: medium
```

- `logsource` says which events the rule wants. The converter maps it to an index or a table.
- Fields inside one block are joined with **and**. Values in a list are joined with **or**, unless you add `|all`.
- `|cidr`, `|contains`, `|endswith` and `|re` are **modifiers**: they change how a value is compared. Upper and lower case don't matter unless you add `|cased`.
- `condition` combines the blocks. `1 of filter_*` means any block with that beginning.

This is the repaired version of the opening. The exception needs the name **and** the build servers' network. On the same day it gives one alert, the right one.

It still has a hole: whoever controls a build server is inside the exception. Write that next to the rule, and watch the build servers with another one.

### Counting and order

One failed login means nothing. Twenty accounts from one address do. Sigma expresses this in a **correlation**, a second document that refers to simple rules by name:

```yaml
title: One address fails on many SSH accounts
id: 7d1f7f56-0f3e-4d0a-8a7b-9b8f1c2d3e33
status: test
tags:
    - attack.credential-access
    - attack.t1110.003
correlation:
    type: value_count
    rules:
        - ssh_failed
    group-by:
        - src_ip
    timespan: 10m
    condition:
        field: user
        gte: 8
falsepositives:
    - Shared office address after a forced password change
level: medium
```

`ssh_failed` is a small rule with that `name:` which selects failed logins. The types you'll use most:

| Type | Asks |
| --- | --- |
| `event_count` | More than N events? |
| `value_count` | More than N **different** values of a field? |
| `temporal_ordered` | A, then B, within the time? |

Every correlation has three choices with a price: **what you group by**, **how long** the window is, and **the number**. Each one is also a way past the rule. Somebody who tries one account every 15 minutes never has two in one window. Somebody with 200 addresses never has 8 on one.

The server can also stop the count. Since version 9.8, OpenSSH refuses an address for a while after a few failures. I tried 20 names in one second against version 10.3: the log had 4 failures, so this rule stayed quiet. The server's own line with `srclimit_penalise` and the address is then the better signal.

So add a slower, wider rule beside it, for example the number of different accounts with failures in a day compared with a normal day.

### Why good rules still drown people

Suppose a system writes 10 million events a day, and 10 of them belong to an attack. Your rule finds 90% of the bad ones and is wrong for only 1 in 10,000 of the harmless ones:

```text
true alerts:   10 x 0.9            =     9
false alerts:  9,999,990 x 0.0001  = 1,000
share of alerts that are real      = 0.9%
```

This is the **base rate** problem. Attacks are so rare that a tiny error rate on normal events wins. A rule needs to be extremely precise, or look at far fewer events.

Ways to lower the noise, best first:

1. **Ask a narrower question.** "PowerShell started" is hopeless. "PowerShell started by Word" is rare.
2. **Fix the source of the noise.** The backup job that logs in with a wrong password 300 times a night is a fault.
3. **Add context.** The same event on a test machine is a note, on the payroll server an alert.
4. **Narrow exceptions**, on two or three fields, with a reason, an owner and an end date.
5. **Collect weak signals** per user or machine, and alert when several come together. This is often called risk-based alerting.

> [!TIP]
> Not every rule must create an alert. "Rare but often harmless" can go on a list that somebody reads during a hunt, or raise the score of an account.

### Detection as code

Treat rules like software, because they break like software:

- One file per rule in git. A change is a pull request, reviewed by somebody who asks what it now misses.
- Each rule brings its **tests**: a recorded attack that must fire, and normal events that must not.
- The pipeline checks the format, runs the tests, converts the rules and deploys them. Nobody edits the live SIEM by hand.
- Each rule has an owner, a reason, known false positives, and the **first step** for the person who gets the alert.

A rule without a first step isn't finished. If you can't say what the analyst should do, they'll close it.

### Coverage without fooling yourself

Teams colour a map of MITRE ATT&CK, the public catalogue of attack techniques, green where they have a rule. It's useful for finding large gaps. It also lies easily, because one rule for one variant turns a whole technique green.

Give each technique a level instead: we have the log, we have a rule, the rule has been tested with a real event **in our own systems this quarter**. Only the last level is worth the colour. And pick techniques from attacks that fit your company. Nobody needs all of them.

## In practice

### Run a rule on recorded events

`sigma-cli` can match rules against a file, without any SIEM. The events are SSH logins from a lab: one address tries ten names with four passwords, among normal logins.

```bash
sigma match --product linux --service sshd \
  -e events.jsonl rules/ssh_many_accounts.yml
```

```text
2026-12-30T15:36:09+00:00 [medium] One address fails on many SSH accounts
  group: src_ip=203.0.113.24
  events: 8
...
| SSH login failed                       | informational |      40 |
| One address fails on many SSH accounts |     medium    |      32 |
```

The attack is found 22 seconds after its first attempt. But look at the last number: **32 matches for one attack**, because each further failure fulfils the condition again. In production, set the SIEM to group by address and stay quiet for an hour after the first alert, or one attacker fills the queue.

### Convert it and read the result

With the SQLite plugin (`sigma plugin install sqlite`):

```bash
sigma convert -t sqlite rules/ssh_from_outside.yml
```

For the first rule of this page, before any exception for `deploy`, this comes out (line breaks added):

```sql
SELECT * FROM logs
WHERE (`action`='login' AND outcome='success')
  AND (NOT COALESCE((src_ip LIKE '198.51.100.%' ESCAPE '\'), 0))
```

Always read the converted query. The `COALESCE` is there for a reason. I added one login without an address to the 66 events and compared this query with a version that has a plain `NOT src_ip LIKE ...`. The first found 42 rows, the second 41.

In SQL, `NOT (NULL LIKE ...)` is neither true nor false, so the row disappears. A login whose address wasn't parsed is exactly one that you want to see. If you write detections by hand in SQL, test the empty field.

### A test that starts from the raw line

```python
RULE = "rules/ssh_many_accounts.yml"

def alerting_addresses(log_file, tmp_path):
    events = tmp_path / "events.jsonl"
    with open(log_file) as raw, open(events, "w") as out:
        subprocess.run([sys.executable, "parse.py", "2026"],
                       stdin=raw, stdout=out, check=True)
    run = subprocess.run(
        ["sigma", "match", "-q", "-F", "json", "--product", "linux",
         "--service", "sshd", "-e", str(events), RULE],
        capture_output=True, text=True, check=True)
    return {m["group_values"]["src_ip"] for m in json.loads(run.stdout)
            if "group_values" in m}

def test_fires_on_recorded_guessing(tmp_path):
    found = alerting_addresses("samples/attack.log", tmp_path)
    assert found == {"203.0.113.24"}

def test_quiet_on_a_normal_day(tmp_path):
    assert alerting_addresses("samples/normal.log", tmp_path) == set()
```

Both pass. Now break the parser, the script that turns log lines into fields, so that it knows only the old program name `sshd` and not the newer `sshd-session`:

```text
FAILED tests/test_ssh_rules.py::test_fires_on_recorded_guessing
1 failed, 1 passed in 1.21s
```

The rule didn't change, but it's dead. Had the test started from ready-made events, it would still be green. And look at the one that **passed**: a "stays quiet" test is happy with a rule that can never fire. You need both.

### Choose the number with your own past

Before the rule goes live, ask the last month how often it would have fired. In a sample month of failed logins, with one office address shared by 120 people:

| Different accounts in 10 minutes | Days with an alert |
| --- | --- |
| 4 or more | 22 |
| 5 or more | 17 |
| 6 or more | 9 |
| 8 or more | 2 |
| 10 or more | 0 |

At 4 it fires every working day, and people learn to ignore it. At 8, one of the two days was the morning after a forced password change, and the other just reached the limit. Two in a month is a fair start. At 10 it's silent, but it also gives an attacker two more accounts for free. The right number depends on how many people share an address.

## Pitfalls and interview traps

> [!TRAP]
> **An exception on one field.** "Ignore the user `deploy`", "ignore this server", "ignore this folder". Each one is a door with a sign. Tie it to a second and third field, and let it end on a date.

> [!TRAP]
> **Testing only that a rule stays quiet.** A broken rule passes that test for ever. The proof is a recorded or harmless real event that makes it fire, repeated after each change of the log source.

> [!TRAP]
> **"No alerts, so nothing happened."** A field may have a new name after an update, or an agent may have stopped. A rule that has been silent for 90 days needs a test, not a compliment.

> [!TRAP]
> **A tool that skips your rule without a word.** I wrote a correlation that builds on another correlation. `sigma match` in version 4.2.0 simply never reported it, while the SQLite query from the same file found the attack. Only a test that **expects** an alert shows this.

## Interview questions

### Q1. How do you write a new detection, from idea to production?

I start with the behaviour, in one sentence: who does what, on which system, and what the normal case looks like. For example "somebody creates an access key for another user, outside our deployment pipeline".

Then I check the data. Is the event logged, on all systems, with the fields I need? If not, that's the first task.

I write the rule with narrow exceptions and make the event happen myself, in a test account. That gives me a real sample, not one I imagined. It becomes the test that must fire. A normal day becomes the test that must stay quiet.

Next, I run the rule over the last 30 days. If it gives 50 results a day, I'm not finished.

It goes live with an owner, a severity and a first step for the analyst. After two weeks I look at how the alerts were closed, and I improve or remove it.

### Q2. What is Sigma, and why not write in the query language of our SIEM?

Sigma is an open YAML format for detection rules. A converter turns one rule into the query language of a product, such as SPL for Splunk or KQL for Microsoft Sentinel.

The advantages are practical. The rules are text files, so I can use git, reviews and tests. They can be shared, and the public collection has thousands. And if the company changes its SIEM, the logic survives.

It has limits. A converted query isn't always efficient. Field names must be mapped to our data. And the strongest features of a product, such as its machine learning functions or complex joins, don't exist in Sigma.

So I'd use Sigma for most rules, and native queries for the few that need more, in the same repository, with the same tests. I always read the converted query before I trust it.

### Q3. What is the difference between an indicator and a behaviour in a detection?

An indicator is a fixed value: an address, a domain, a hash of a file. If it matches, I know quite precisely what I'm looking at. But the attacker changes an address in minutes and a hash with one byte. So such rules age fast. I use them automatically, with an end date, and for looking back: did we ever talk to this address?

A behaviour is something the attacker needs to do, such as trying one password on many accounts, or deleting backups before encrypting files. That's hard to avoid, so the rule lives for years. The price is noise, because administrators do similar things.

I want both, but I spend my time on behaviour. A good example is a new login method being added to an account right after a password reset. It's rare enough to look at each case.

### Q4. A rule has a 99.99% correct rate on normal events. Is that good?

It depends on how many events it sees. With 10 million events a day, 0.01% is 1,000 false alerts. If 10 of the events are part of an attack and I catch 9, then under 1% of my alerts are real. People will stop reading them.

That's the base rate problem: attacks are very rare, so even a small error on normal events dominates.

There are two ways out. The first is to look at fewer events by asking a narrower question: not every PowerShell start, but PowerShell started by a mail program. The second is to combine weak signals: one odd login is a note, but an odd login, a new forwarding rule and a large download by the same person within an hour is an alert.

So I judge a rule by alerts per day and by the share that was worth a look, not by its accuracy.

### Q5. What is wrong with this rule?

```yaml
detection:
    selection:
        eventName: CreateAccessKey
    filter_admins:
        userIdentity.userName|contains: admin
    condition: selection and not filter_admins
level: low
```

The filter removes the people the rule is about. An attacker with an administrator's account creates keys, and that's now invisible. Also, `contains: admin` matches any name with these letters, so somebody who may create users can call one `sysadmin2` and is never seen.

Then the content. Creating a key for **yourself** is common. The interesting case is creating one for somebody else, a classic way to stay in an account. The rule doesn't distinguish them.

It has no exact source: I'd set the log source to AWS CloudTrail and also check `eventSource`, which is `iam.amazonaws.com`.

I'd exclude only our deployment role, by its full identifier. I'd compare the acting user with the user name in the response, because the request may leave it out when people make a key for themselves. "For another user" becomes medium or high. A role has no user name, so I test that case too. And I'd add the first step: ask that person, and look at what the new key did.

### Q6. How do you handle a rule that produces 200 false alerts a day?

First I protect the people: if nobody can handle 200, the rule isn't detecting anything. I take it out of the alert queue today and let it write to a list.

Then I group the 200 by user, machine and program. Usually two or three causes make up most of them. For each cause I ask whether it's a fault we can fix, like a job with an old password, or normal work.

For normal work I write a narrow exception: this account, from this server, running this program. With a reason and an end date.

If it's still noisy, the question is too broad. I narrow it, or use it only as one signal among several.

Before it goes back, I run it over the last 30 days, and I run the recorded attack against it. The exceptions may have removed what I was looking for. If I can't get it useful in a reasonable time, I delete it and write down that we don't cover this.

### Q7. How do you test detections?

At three levels.

In the pipeline: each rule has a recorded attack that must fire and normal events that must not. I start from the raw log lines, so that the parser is tested too. If a field is renamed, the test fails. It takes seconds, and it runs on every change.

In the real environment: a harmless version of the action, for example a login with a decoy account or a scheduled task that does nothing, on a real machine. This checks the whole chain: agent, transport, parser, rule, alert, ticket. I do it on a schedule and tell the team beforehand, or in an agreed exercise.

With people: a purple team day, where one side performs the steps and the other looks at what appears.

The first level alone isn't enough. The file in the repository doesn't notice that the agent on half of the servers stopped sending in March.

### Q8. Our map of ATT&CK techniques is 80% green. Are we safe?

I'd ask what green means. Often it means that one rule carries that technique's number. A technique has many variants, and one rule covers one of them. It may also be a rule that hasn't fired in a year and that nobody has tested.

So I'd use levels: we collect the log, we have a rule, we saw it fire in our own environment in the last three months. Then 80% often becomes 20, and that's a useful number.

I'd also ask which techniques matter to us. For a company in the cloud with laptops, stolen sessions, mail rules and cloud keys come first.

The map is good for one thing: finding holes that nobody noticed, such as nothing at all for deleting backups. I use it to choose the next five tests, and not as a grade for the management.

### Q9. How would you detect password spraying, and what would your rule miss?

Spraying means a few common passwords against many accounts, so no account gets locked. The sign is many different accounts with failures from one source in a short time.

I count different user names with failed logins per address in ten minutes, and I choose the number from our own history. An office with 100 people behind one address has some typing errors each morning. I give a much higher severity when a success from the same address follows.

It misses slow attempts, for example one account every half hour, and attempts from many addresses. For those I'd add a rule on the whole company: today's number of accounts with failures against a normal day. I'd also look at what the attempts share, such as an unusual client name or accounts that no longer exist.

And I'd say that detection is the second line here. Multi-factor login that can't be phished, and blocking old login methods, do more than any rule.

> [!SENIOR]
> Name the blind spot before you're asked, and say which other control covers it. "This misses slow attempts, and we accept that because every account needs a passkey" is a decision. "It catches spraying" is a hope.

### Q10. What does "detection as code" change for a team?

The rules live in git instead of being clicked together in a console. So each change has an author, a reason and a review. The tests run before it goes live, and I can go back to yesterday's version.

The largest gain is in the exceptions. In a console, somebody adds "ignore this server" at 2 am, and nobody sees it again. In a pull request, a colleague asks what the attacker could now do on that server.

It costs something. Analysts must learn git, and a very urgent rule needs a fast way: deploy now, review tomorrow. If the pipeline takes a day, people go around it.

I'd begin small: export what exists, test what has never fired and delete what can't be tested, and put the 20 most important rules in order first. Then nobody edits the live system by hand any more, and the pipeline overwrites changes that are made there.

### Q11. You may build ten detections in the first quarter. How do you choose?

I don't start with a list from the internet. I start with what would really hurt this company, and how that usually happens: ransomware through a stolen account, payment fraud through a mailbox, a customer export with a cloud key.

For each one I write the steps and mark where an attacker has to pass a narrow place. Those are good points for a rule: a new login method after a reset, a forwarding rule to an outside address, a user added to an admin group, logging switched off, backups deleted, a mass download.

Then I sort by three things: is the log there, how rare is the event normally, and is there still time to act when it fires? "Files are being encrypted" is precise but late.

I'd take the ones that are rare by nature, because they need no tuning. And I'd use the last two weeks of the quarter to test all ten in the real environment, instead of building an eleventh.

### Q12. An attacker was inside for three weeks, and none of our 300 rules fired. What do you do?

I don't write 20 new rules that night. I take the timeline of the incident and ask at each step: did we have the log, did we have a rule, did it fire, and did anybody look?

The answers are different problems. No log means a source is missing. A log without a rule is a gap to fill. A rule that didn't fire is broken or too narrow, and I want to know since when. An alert that was closed as harmless is about noise, training or missing context.

Then I replay the recorded events of the incident against all rules.

I choose two or three places in the chain where one good rule would have shortened the three weeks most, and I test the whole family of rules around them.

I report it without blame, and with a number: with these changes, the same attack would have been seen on day two.

## Problem solving

### Problem 1: From a sentence to a rule

A finance manager's mailbox was taken over. The attacker created a rule that moved all mails with "invoice" into an old folder and forwarded copies to an outside address. The mail system logs `action: create_inbox_rule`, with `user`, `src_ip`, `forward_to`, `move_to_folder` and `conditions`. Write the detection, its exceptions, and what it misses. The company's own domain is `example.com`.

#### Solution

There are two behaviours, so write two rules. The first is copying mail to the outside:

```yaml
title: Inbox rule forwards mail outside the company
logsource:
    product: mail
    service: audit
detection:
    selection:
        action: create_inbox_rule
        forward_to|exists: true
    filter_own_domain:
        forward_to|endswith: '@example.com'
    condition: selection and not filter_own_domain
level: high
```

It's high because few people need it. If the policy forbids it, block it in the mail system too. The `@` matters: without it, `forward_to: me@notexample.com` would be treated as our own.

Then test the field with two addresses, one outside and one inside. I tried it as a list, and as one text that ends with the inside address. The rule stayed quiet both times, because the inside address satisfies the filter. So one colleague among the recipients hides the outsider. Let the parser put outside recipients into a field of their own, `forward_external`, and fire when that field exists.

The second rule is for hiding: a rule that moves mails about money into a folder that people don't open, such as archive or RSS. It's medium, because people do sort their invoices.

What both miss: forwarding set for the whole mailbox instead of a rule, rules changed instead of created, rules made before you had this log, and an attacker who simply reads. So also list all existing rules once, and keep an alert on logins from unknown devices.

First step for the analyst: ask the person by phone, not by mail. The attacker reads that mailbox.

### Problem 2: The rule that found too much

This rule should find a login that worked after guessing: a failed login, then a success from the same address within an hour, level `high`. On the lab day it fired for the attacker. It also fired for Omar, who mistyped his password once. How do you keep the first and lose the second?

#### Solution

"One failure, then a success" describes every person with a keyboard. The difference is in what came before: one failure on one account, or failures on many accounts.

So require the stronger first step: an address that failed on eight different accounts, **and then** a success from it. In the lab, that version left only the attacker's login.

In Sigma it's a correlation that refers to another correlation. Check that your converter and your test tool support it. If they don't, write it as a native query, or let the first rule put the address on a short-lived list that the second rule reads.

Then look at what you gave up. Somebody who guesses on **one** account gets past it. Add a sibling: 20 or more failures on the same account, then a success.

And the person who used the password may come from **another** address than the one that guessed it. In the lab, that happened two minutes later. No rule grouped by address can see that. So the first step in the alert must say: search for this account from everywhere, not only for this address.

## Recap

- One sentence first: who does what, where, and what is normal. Then check that it's logged.
- Fixed values are precise and short-lived. Behaviour lasts and needs more care with noise.
- Tie an exception to two or three fields, with a reason, an owner and an end date.
- A counting rule has three choices: group, window and number. Each one is also a way past it.
- With rare attacks, a tiny error rate on normal events fills the queue. Ask narrower questions.
- Test from the raw line: a recorded attack must fire, and a normal day must not.
- A rule that has been silent for months needs a test.
- Choose the number from your own last month, and say what the rule misses.
