---
title: Policies, Audits and Evidence
summary: "How a sentence in a policy becomes a control, how an auditor tests it, why a screenshot rarely convinces, and a script that turns raw exports into an answer you can defend."
level: advanced
tags: [audit, soc2, iso27001, evidence, policy, grc]
checked: 2026-12-30
---

## Overview

The auditor writes: "Your policy says that a second person reviews every change before it goes to production. Please show me." The team sends a screenshot of the repository settings: *Require a pull request, 1 approval*. The switch is on.

The next mail is short: "Thank you. Please send the list of all deployments from July to September."

That list has 212 rows. For five of them, the policy's sentence isn't true:

```text
  2  approval doesn't cover the released code
  2  no approval by a second person
  1  no pull request, no review
```

Nobody lied. The screenshot shows a setting, on one day, in one repository. The policy makes a promise about every change, for three months. Between the two are an administrator who may bypass the rule, a push after the approval, and a hotfix at night.

**Governance** means that a company decides what it wants, says who is responsible, and checks if it happens. A **policy** is the decision in writing. A **control** is the thing that makes it happen. **Evidence** is what proves it. An **audit** is somebody independent comparing the three.

Engineers meet this when a large customer asks for a SOC 2 report or an ISO 27001 certificate. Interviewers ask: "How would you prove this control?", "What do you do with an exception?" and "How do you write a policy that people follow?"

## How it works under the hood

### From a sentence to a proof

```mermaid
flowchart TD
  A["Risk: bad code reaches customers"] --> B["Policy: a second person reviews"]
  B --> C["Control: protected branch, pipeline"]
  C --> D["Evidence: deployments and approvals"]
  D --> E{"True for every one?"}
  E -->|yes| F["Control works"]
  E -->|no| G["Exception: explain, repair"]
```

Read it from both ends. From above: is there a control behind every sentence? From below: is there a reason behind every control? A control without a risk is ceremony, and you may stop it.

Four kinds of documents often get mixed up:

| Document | Answers | Changes |
| --- | --- | --- |
| Policy | What do we want, and why? | Rarely, by management |
| Standard | What exactly? Lengths, times, tools | When technology changes |
| Procedure | Who does which steps? | When the work changes |
| Record | What happened that day? | Never |

"Passwords have at least 15 characters" belongs in a standard. If you write it into the policy, the board has to vote each time you change a number.

### A policy that people read

Most policies are written for auditors: 34 pages, "personnel shall endeavour to". People sign without reading, and in the incident it turns out that nobody knew.

A usable one has five parts, on one or two pages:

1. **Whom it's for,** in the first line.
2. **Five to ten rules** as short sentences with a verb.
3. **Why,** one sentence for each rule that annoys.
4. **How to get an exception,** and from whom.
5. **Owner and next review date.**

Then ask three questions about each sentence. Can people follow it with the tools they have? Would we notice if they didn't? What happens then? If the answers are no, no and nothing, repair the sentence or delete it.

A rule that you don't follow is worse than no rule. An auditor tests you against **your own words**. "We review access monthly" fails with ten reviews a year. "Quarterly" would have passed with four.

### Two kinds of audit

| | SOC 2 | ISO/IEC 27001 |
| --- | --- | --- |
| Result | A report with an auditor's opinion | A certificate |
| About | Your controls against the Trust Services Criteria | Your management system for security |
| Time | Type 1: one day. Type 2: a period | Three years, with a yearly check |
| Reader | Customers, under an NDA | Anybody |

**SOC 2** is common for software companies with US customers. An accounting firm examines. A **Type 1** report says that the controls are designed well on one date. A **Type 2** report says that they also worked over a period, often six or twelve months. It contains the tests and every deviation that the auditor found, so a reader sees them. In October 2026 new criteria were proposed. If they're approved, they apply to engagements that begin at the end of December 2027 or later.

**ISO 27001** looks at how you manage security: do you find risks, decide, measure, correct? The first audit has two stages, first the documents, then the practice. A smaller surveillance audit follows each year, and after three years a new full one. The **Statement of Applicability** lists the 93 controls of Annex A, and says for each if you use it and why.

A deviation is called an **exception** in SOC 2 and a **nonconformity** in ISO. One exception doesn't mean that you failed. The auditor asks: how many, how bad, did something else catch it? In SOC 2 a serious gap leads to a **qualified opinion**, which says "yes, except for this part". If the gaps are everywhere, the opinion is **adverse**: "no". In ISO, a major nonconformity has to be corrected before you get the certificate.

### What makes evidence good

An auditor is a friendly person with one question: **how do I know that this is all, and that it's true?**

- **Complete.** The list must be the whole **population**: all deployments, not those that went through the nice process. So it comes from the system that can't avoid knowing, here the deployment tool.
- **Accurate.** It's exported by a query that you can show, not typed by hand.
- **From the period.** A setting of today says nothing about July.
- **Traceable.** Who took it, when, from which system, with which filter.
- **Unchanged.** Stored where the owner of the control can't edit it.

From the population the auditor picks a **sample**, perhaps a few dozen. You don't pick. If you offer five good examples, you've proved that five good examples exist.

The strongest test starts from the other side. Not "show me the reviews for your releases" but "here's a commit that runs in production, show me how it got there".

### Exceptions are part of the system

Real life breaks rules: a night-time fix, an old machine that can't be patched, a supplier without single sign-on. You want these cases written down, not hidden. An exception needs:

- what doesn't comply, and why
- the risk in one sentence, and what reduces it meanwhile
- an owner who **carries the risk**, so the head of that business area and not the engineer
- an end date, after which it closes or somebody decides again

The end date is the part that fails. Look at the register once a month. If one entry was extended four times, it's no longer an exception. Pay for the repair, or change the rule honestly.

### Evidence that collects itself

A team that searches for screenshots two weeks a year hates audits. The better way is to let systems write evidence all year:

- Policy as code: a rule in the pipeline refuses a public bucket, and its log is the evidence. The topic Access Control and Pod Security in the DevOps track shows this for a cluster.
- A scheduled job runs the check each week and opens a ticket for a deviation. You find it in July, and not the auditor in January.
- Exports go to a storage area with versions and a retention lock.

Compliance tools such as Vanta, Drata or open-source scanners collect many of these through APIs. They're good at "is the setting on". They can't tell you if an access review was done with thought, and they cover only the systems that you connected. A green dashboard proves the same as the screenshot: something about the setting.

> [!NOTE]
> **Coming from mobile or backend:** a control is a test case for the company. The policy is the requirement, the population is the input, the exception is a red test. And as in code, a test that never fails may simply not be running.

## In practice

### Turning exports into an answer

Three files come from three systems: `deploys.csv` from the deployment tool, `pulls.json` from the code host, `emergency.csv` from the ticket system. The data is invented, the output is real.

First, which files, and are they complete?

```python
import csv, hashlib, json, sys
from collections import Counter
from datetime import datetime
from pathlib import Path

START, END = "2026-07-01", "2026-10-01"          # END is not included
files = [Path(p) for p in ("deploys.csv", "pulls.json", "emergency.csv")]

for f in files:                                   # which exact files?
    print(hashlib.sha256(f.read_bytes()).hexdigest()[:16], f.name)

rows = list(csv.DictReader(files[0].open(newline="")))
ids = sorted(int(r["id"]) for r in rows)
if not ids:
    sys.exit("empty export: this proves nothing")
if len(ids) != len(set(ids)):
    sys.exit("the same deployment is listed twice")
gaps = sorted(set(range(ids[0], ids[-1] + 1)) - set(ids))
print("ids", ids[0], "to", ids[-1], "| missing:", gaps or "none")

deploys = [r for r in rows if START <= r["at"][:10] < END]
pulls = {p["merge_commit"]: p for p in json.loads(files[1].read_text())}
urgent = {e["commit"]: e for e in csv.DictReader(files[2].open(newline=""))}
```

The empty case matters. A script that reads no rows and prints "0 exceptions" is the most dangerous evidence there is.

Then one function that contains the policy:

```python
def judge(dep):
    when = datetime.fromisoformat
    pull, late = pulls.get(dep["commit"]), urgent.get(dep["commit"])
    if pull:
        others = [a for a in pull["approvals"] if a["by"] != pull["author"]]
        if not others:
            return "EXCEPTION no approval by a second person"
        if not any(when(pull["last_push"]) <= when(a["at"]) <= when(dep["at"])
                   for a in others):
            return "EXCEPTION approval doesn't cover the released code"
        return "ok reviewed before release"
    if late and late["reviewed_by"] not in ("", dep["by"]):
        wait = when(late["reviewed_at"]) - when(dep["at"])
        if 0 <= wait.total_seconds() <= 2 * 86400:
            return "ok emergency, reviewed within 2 days"
    return "EXCEPTION no pull request, no review"
```

And the report:

```python
results = [(judge(r), r) for r in deploys]
print("deployments in the period:", len(results))
for text, n in sorted(Counter(t for t, _ in results).items()):
    print(f"{n:5}  {text}")
for text, r in results:
    if text.startswith("EXCEPTION"):
        print(r["id"], r["at"][:16], r["service"], r["commit"], text[10:])
```

```text
7e1d984c287b0226 deploys.csv
5739fc803c239b2c pulls.json
6ba4437ba81ec31d emergency.csv
ids 4001 to 4212 | missing: none
deployments in the period: 212
    2  EXCEPTION approval doesn't cover the released code
    2  EXCEPTION no approval by a second person
    1  EXCEPTION no pull request, no review
    1  ok emergency, reviewed within 2 days
  206  ok reviewed before release
4031 2026-07-14T01:00 booking-api 66d2287 no approval by a second person
4078 2026-08-02T23:00 booking-api 4265bb3 approval doesn't cover ...
...
```

What the script can't see is worth saying in the answer. If the export was cut off after id 4212, the list has no gap and is still short. So compare the last id with the deployment tool on screen. Somebody who copies files to a server by hand appears in no list. A colleague who pushed to the branch and then approved it counts as a second person. And an approval after three seconds counts like a careful one.

### The answer to the auditor

> **Population:** 212 deployments, 1 July to 30 September 2026, exported from the deployment tool on 2 October by the platform team. Query and checksums are attached.
>
> **Result:** 206 were reviewed before release. One was an emergency with a review within two days, as our procedure allows. **Five deviate:** list attached.
>
> **Cause:** administrators could bypass the rule (3), and a push after the approval kept it valid (2).
>
> **Checked since:** all five changes were reviewed on 5 October. Nothing harmful was found.
>
> **Changed:** bypass is limited to two emergency accounts with an alert, and a new push removes the approval. Active since 6 October. The check runs weekly.

Notice what it doesn't do. It doesn't argue that 97.6% is good, and it doesn't hide the five. An auditor who finds a sixth one alone will doubt everything else.

### A policy on one page

```text
CHANGES TO PRODUCTION             for everyone who ships code
1. A second person approves every change before release.
2. A push after the approval needs a new approval.
3. Emergency: ship first with an incident number.
   A second person reviews within 2 working days.
4. Nobody changes servers by hand. If you had to, open a
   ticket the same day.
Why: most of our outages began with a change.
Exceptions: head of platform, in writing, 90 days at most.
Owner: head of platform. Next review: June 2027.
```

Every line can be tested with data that already exists. Compare rule 3 with the script: the script allows 48 hours, the policy says working days. An emergency on Friday evening, reviewed on Monday, would be flagged although it's allowed. So would an emergency that had a pull request and a late approval. Such small differences between text and check cause long mail threads, so let one person write both.

## Pitfalls and interview traps

> [!TRAP]
> **Sending a screenshot of the setting.** It proves one place at one moment. Offer the population for the period, and the setting as an extra.

> [!TRAP]
> **"We're SOC 2 certified."** There's no certificate. You have a report with an opinion and a list of tests. Whoever says "certified" may never have read it.

> [!TRAP]
> **Repairing the record.** Adding an approval now with an old date, or filling in last quarter's access review today, turns a small deviation into false evidence. Write down what's true: "not done in Q2, done on 5 October".

> [!TRAP]
> **"We passed, so we're secure."** The audit covers a chosen scope and tests samples. Ask what was outside: the old product, the office network, the company that you bought last year.

> [!SENIOR]
> Ask for each new requirement: which risk does it reduce, and which control do we already have for it? One good access review can serve SOC 2, ISO 27001 and a customer's questionnaire. Teams that build one process per framework spend the year feeding auditors.

## Interview questions

### Q1. What is the difference between a policy, a standard, a procedure and a control?

A policy says what we want and why, for example "only people who need it have access to customer data". Management approves it, and it changes rarely.

A standard makes it exact: which login method, which key length, how many days. A procedure lists the steps and who does them, such as how a new colleague gets access.

A control is what really makes it happen or detects that it didn't. It can be technical, like a protected branch, or a person doing a review each quarter. The first three are documents. The control is reality.

The test I use: if I deleted the document tomorrow, would the behaviour stay? With a technical control, yes. With only a document, probably not. So I spend my time on controls, and keep the documents short enough that they describe what we truly do.

### Q2. SOC 2 or ISO 27001: how do they differ, and which one would you choose first?

SOC 2 is a report by an accounting firm about our controls. Type 1 looks at the design on one day, Type 2 at how they worked over some months. Customers read the details, including the exceptions. ISO 27001 is a certificate for our management system: how we find risks, decide, measure and improve. It's valid for three years with a yearly check.

I'd choose by asking who wants it. US customers of a software company usually ask for SOC 2 Type 2, European and Asian ones more often for ISO 27001. So I look at the last twenty sales questionnaires.

Much of the work is shared: access reviews, change control, supplier checks, incident process. I build that once and map it to both.

I wouldn't start because it "looks good". It costs months of people's time and a yearly bill. If two contracts depend on it, the decision is easy.

### Q3. An auditor asks for proof that leavers lose their access within one working day. What do you give?

The full list of leavers in the period from HR, because HR is the system that has to know everybody who left. Not a list from IT of closed accounts, since a forgotten account is missing exactly there.

For each person I add the time when the account was disabled, from the directory's audit log, and calculate the difference. Contractors are a separate list, because HR often doesn't have them. That's where I expect trouble, so I look there first.

I add how the data was exported, by whom, and the number of rows. The auditor picks the sample.

If three people were late, I say so, with the cause, and whether those accounts were used after the last day. A late account without a login is a deviation. One with a login is an incident to investigate.

I also mention systems outside single sign-on, where disabling the main account doesn't end the access.

### Q4. What does "population" mean in an audit, and why do auditors care so much about it?

It's the complete set of things that the control should apply to: all changes, all leavers, all servers. The sample comes out of it.

They care because every later step depends on it. If the list is short, the missing items are never tested, and they're usually the bad ones. A list of "all pull requests" can't show a deployment without a pull request. So the list has to come from a source that sees every case, whether the process was followed or not.

I prove completeness with small checks: running numbers without gaps, a total that matches another system, the query with its filter, the date range at both ends.

When I prepare evidence, I spend more time on "is this everything?" than on the result, and I never accept an empty export as "no exceptions".

### Q5. What is wrong with this evidence?

```text
Control: access to production is reviewed every quarter
Evidence: review_Q2.xlsx, last changed 14 January
          sheet "Users", 41 rows, column "OK?": 41 x "yes"
          note: "exported and checked by Tim (platform admin)"
```

The file for the second quarter was changed in January, just before the audit. Maybe Tim only opened and saved it, but I can't tell what it said in June. It should lie in a place with versions, or as a closed ticket with a date.

I don't know where the 41 rows come from. All systems? Service accounts too? There's no query and no total to compare with.

All 41 are "yes". It's possible, and it's also what it looks like when somebody fills a column downwards. A real review normally finds one person who changed teams.

And Tim reviewed the access to a system that he administers himself, his own included. The team leads should confirm their people, and somebody else should confirm Tim.

I'd be honest with the auditor about Q2 and show how Q4 was done properly. I wouldn't produce a nicer file for Q2.

### Q6. You find a deviation yourself, two weeks before the audit. What do you do?

I treat it as what it is: we found our own mistake, which means that our checking works.

First I look at the damage. If five changes weren't reviewed, I have them reviewed now and check if something harmful is in there. I note the real dates.

Then the cause. Who could bypass the rule, and why? I repair it so that it can't happen quietly again, and I start the regular check.

I write it down: what, since when, how many, cause, repair, date. And I tell the auditor before they find it. My manager hears it first, so that nobody is surprised.

What I never do is create the missing record with an old date. That's false evidence. It would destroy trust in everything else, and it may be a legal problem for the person who did it.

A reported deviation with a repair usually costs one paragraph in the report. A hidden one costs the relationship.

### Q7. How do you write a security policy that people really follow?

I write it with those who have to live with it. For a rule on changes, I sit with two developers and ask what they'd do at 2 am. If the rule doesn't fit that night, it needs an emergency path, or they'll make their own.

It's one or two pages. Short sentences with a verb, a reason next to each rule that costs time, a way to ask for an exception, an owner and a date.

Then I make the right way the easy way. "Don't share passwords" fails if there's no shared vault. So the tool comes first and the rule second.

I check every sentence: can we measure it? If nobody would ever notice a violation, I rewrite it or remove it.

And I test it. After a month I ask three people what the policy says about their own work. If they can't answer, the text is the problem, not the people. A signature under 34 pages proves only that someone clicked.

### Q8. A team asks for an exception: their old system can't do multi-factor login. How do you decide?

I ask for four facts: what the system holds, who can reach it, what it would cost to fix, and until when they need the exception.

Then I look for something that reduces the risk now. Put it behind the VPN or an access proxy that does ask for the second factor. Limit the accounts to six people. Log every login and alert on new addresses.

The decision belongs to the person who owns that business area, because they carry the damage. I write the risk in one plain sentence: "If one of these six passwords is stolen, somebody can read all contracts." They sign with that sentence above their name. A technical lead can't accept it for them.

It ends on a date, say in 90 days, with a plan. If they come back for the third time, I take it to the management round with the costs of both options. By then it isn't an exception. It's a decision not to repair.

### Q9. How do you prepare a 60-person company for its first SOC 2 Type 2, without stopping the product work?

I start with the question of who needs it by when, and choose a small scope: the product that customers buy and the security criteria only.

Then I compare what we do with what's asked, in about two weeks. Usually engineering is fine: reviews, backups, monitoring exist. The gaps are access reviews, leavers, supplier checks, a tested incident plan and proof of any of it.

I close the gaps with things we need anyway: single sign-on everywhere, a leaver checklist tied to HR, a restore test. Each control gets one owner in the business, not all me.

I choose a first period of perhaps three months, because Type 2 needs time in which the controls really run. An exception in the first month can't be repaired later. So I run my own check before the period begins.

A compliance tool saves work if we have many cloud systems. It doesn't replace an owner. And I'd tell sales early what date is honest.

### Q10. The compliance dashboard is 100% green, and you still had a breach. How is that possible?

Several ways, and all are common.

The system that was attacked wasn't connected: an old server, a bought company, a tool that marketing pays by card. The dashboard shows 100% of what it knows.

The check looks at a setting and not at the effect. "Logging is on" is green while nobody reads the alerts. "MFA is required" is green while the help desk resets it for any caller.

Or the control works and the attack went through something that isn't in the framework, like a hijacked supplier.

So I'd say to management: the dashboard answers "do we do what we promised?" It doesn't answer "can somebody get in?" For that we need tests against reality: a penetration test, an exercise, a restore.

I'd add one number that hurts: how many of our systems are connected to it at all, compared with the list from finance of what we pay for.

### Q11. An engineer says: "All this audit work is theatre." What do you answer?

I'd agree with part of it. If we take screenshots of settings for two weeks and nobody looks at the result, it is theatre.

Then I'd ask which control they find useless, and take it seriously. Sometimes they're right, and we drop it or automate it. An auditor doesn't demand most of the things that people believe. They test what we wrote ourselves.

I'd also show one case where it helped. Say we check all deployments and not only the setting, and find five without a proper review. No tool had told us. That isn't theatre, it's a bug in our process.

And the business side: a large customer can't look into our systems. The report is the way they decide to trust us, and some contracts depend on it.

What I'd offer: evidence comes out of the pipeline by itself, and engineers are asked for at most a few hours a year. If I can't keep that promise, their criticism is fair.

## Problem solving

### Problem 1: Which list?

For each promise, name the system from which you'd take the population, and one way in which the obvious list would be too short.

1. "All laptops have an encrypted disk."
2. "All suppliers with customer data have been checked."
3. "All security incidents are recorded and reviewed."
4. "Backups are tested every quarter."

#### Solution

1. **Purchase or asset records from finance,** compared with the device management tool. The obvious list, the management tool itself, shows only laptops that are enrolled. The unencrypted one is probably the one that never was.
2. **Payments from accounting,** plus the list of apps connected to single sign-on. The obvious list is the supplier register, which holds those that somebody registered. A tool on a company credit card is in neither, so look at card statements too.
3. **The alert system, the help desk tickets and the on-call log,** from which you take a sample and ask: should this have been an incident? The incident register can't show what was never recorded.
4. **The list of systems with important data,** from the owners. The backup tool lists what has a backup. A database without one isn't there. For evidence, a record of the restore: which backup, when, how long it took, who checked the content.

The pattern is the same each time: take the list from a system that has no interest in your control and still has to know.

### Problem 2: Repair the control

A company's rule: "Security approves every firewall change." 340 changes a year, one security engineer. In the audit, 338 have an approval, and the median time between request and approval is 40 seconds. What do you tell the auditor, and what do you change?

#### Solution

**To the auditor:** the numbers, including the 40 seconds. Formally there are two exceptions. In substance the approval is a click, and it's better that we say so. It isn't false evidence, since each approval took place. It's a control with little effect.

**What to change:** one person can't think about 340 changes. Most of them are probably the same few kinds.

1. Put the rules into code with a pull request, so that the network team's second person reviews all of them.
2. Let the pipeline check the simple things: no "any to any", nothing from the internet to admin ports, an owner and an end date for each rule.
3. Security approves only what matters: a new way in from the internet, access to payment systems, an exception from the check. That may be 25 a year, with real time for each.
4. Change the sentence in the policy to match: "Every change is reviewed by a second person. Security approves changes of type A, B and C."

**How you'd see that it works:** some requests are refused or changed. A control that approves 100% hasn't decided anything.

## Recap

- A policy is a promise, a control keeps it, evidence proves it. Auditors test you against your own words.
- Write short rules that people can follow and that you can measure. Delete the rest.
- SOC 2 gives a report with an opinion, ISO 27001 a certificate for three years with yearly checks.
- Start with the population, from a system that has to know every case. An empty export proves nothing.
- A screenshot shows a setting at one moment. Show the whole period.
- Tell the auditor about deviations first, with cause and repair. Never write a record with an old date.
- An exception has an owner who carries the risk, something that reduces it, and an end date.
- Let systems produce evidence all year, and run the auditor's check yourself every week.
- A green dashboard covers only what's connected.
