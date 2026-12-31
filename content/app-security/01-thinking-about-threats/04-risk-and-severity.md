---
title: Risk and Severity
summary: "Why a 5.3 can be more urgent than a 9.3: CVSS 4 on one page, EPSS and KEV, an order for fixing that you can defend, and how to talk about it with a product owner."
level: advanced
tags: [security, risk, cvss, prioritisation, vulnerability-management]
checked: 2026-12-27
---

## Overview

A parcel delivery app has five open findings, sorted the way the tool exports them:

```text
9.3  Critical  image library can run code (used by the docs build)
7.1  High      a broken XML file from a partner stops the import
6.9  Medium    an error page shows table names
6.9  Medium    any support agent can export all addresses
5.3  Medium    GET /parcels/{id} shows the door code of any parcel
```

The team starts at the top, as the policy says. The critical one takes a week, because the new library version breaks the pictures in the manual. The last row waits. It lets anybody with a free account collect addresses together with the code that opens the front door.

Nobody typed a wrong number. The scores are a fair answer to one question, **how severe is this kind of weakness?** The team had a different question: **what should we fix first?**

**Severity** describes the weakness. **Risk** describes what it means for you: how likely somebody uses it against your system, and what happens then. This page is about getting from the first to the second, and about explaining the result to people who have a roadmap and a deadline.

Interviewers test it with a list like this one and ten minutes. They want an order, a reason for each place, and a calm answer when they say: "But the policy says critical first."

## From a score to a decision

### Risk is likelihood and impact, in your system

Ask two groups of simple questions. Write down the answers, not only a number.

**How likely?**

- Can an attacker reach it: from the internet, with a free account, or only from inside?
- How much skill and luck does it need? Can a script do it 100,000 times?
- What does somebody gain? Is it being attacked already?

**How bad?**

- Who is hurt: the company, or people who trusted it? How many?
- Can it be undone? A wrong price can be corrected. A published address can't.
- What does it open next? A readable config file with a database password is more than a readable file.

For the door codes: free account, easy to repeat with a script, every customer affected, can't be undone. For the library: the only input is the team's own pictures, and the broken function is never called.

### CVSS 4 on one page

**CVSS** (Common Vulnerability Scoring System) turns the technical facts of a weakness into a number from 0 to 10. Version 4.0 is current, and many advisories still print 3.1. You describe the weakness with short codes, and a calculator does the rest.

| Metric | Asks | Values |
| --- | --- | --- |
| AV | From where? | Network, Adjacent, Local, Physical |
| AC | Must a defence be beaten? | Low, High |
| AT | Must a special condition be true? | None, Present |
| PR | Which rights are needed? | None, Low, High |
| UI | Must a user do something? | None, Passive, Active |
| VC, VI, VA | Harm to this system | High, Low, None |
| SC, SI, SA | Harm to other systems behind it | High, Low, None |

C, I and A are confidentiality, integrity and availability: secrets, correctness, being there. The bands are Low up to 3.9, Medium up to 6.9, High up to 8.9, and Critical from 9.0.

These eleven are the **base metrics**, and the result is called CVSS-B. Two more groups adapt it:

- **Threat (CVSS-BT):** is there a public exploit, or are attacks known? If you say nothing, CVSS assumes "attacked". So this group can only keep the score or lower it.
- **Environment (CVSS-BE):** what is different in your setup? The full version is CVSS-BTE.

Most lists show only the B. FIRST, the organisation behind CVSS, writes that the base score shouldn't be used alone to assess risk. Remember that when a policy does exactly this.

### What the number can't see

The first tester gave the door codes `VC:L`, a low loss of confidentiality: "two small fields, not the whole database". That gives 5.3. A second reading fits better. Low is meant for a loss without direct, serious harm. High also covers the case where only some data leaks, but the harm from it is direct and serious. A code that opens a front door fits. That gives 7.1.

So one honest judgement moves a finding by a whole band. And even 7.1 is still below the unused library. The base score has no field for:

- how many people are affected,
- what the data means to them,
- whether a script can repeat it for every customer,
- whether you use the broken function at all.

> [!NOTE]
> **Coming from mobile or backend:** compare it with crash reports. A stack trace tells you what broke. You still look at the number of users and the screen before you decide whether to ship a hotfix tonight.

### EPSS and KEV: is somebody using it?

For known weaknesses in other people's software, which have a CVE number, there are two public signals about real attacks.

- **EPSS** estimates the chance, from 0 to 1, that exploitation activity will be seen somewhere in the next 30 days. Version 5 has been in use since June 2026. It says nothing about *your* server.
- **KEV** is a catalogue of Known Exploited Vulnerabilities, kept by the US agency CISA. Being in it means that attacks have happened.

They are strong for sorting 400 library findings. They are **silent about your own code**. The door code bug has no CVE number, so it will never have an EPSS value and never be in KEV. Teams that sort everything by these signals push their own bugs to the bottom.

Don't depend on one database for the details either. Since April 2026 the US database NVD adds its own detail to selected CVEs first and no longer scores all of them. A missing score means "not analysed". It doesn't mean "harmless".

### An order you can defend

A few yes-or-no questions beat a formula with decimals, because everybody can check the answers.

```mermaid
flowchart TD
  A{"Can they reach it?"} -->|no| N["Next upgrade"]
  A -->|yes| B{"Attacked now?"}
  B -->|yes| T["Today"]
  B -->|no| C{"Many people hurt?"}
  C -->|no| S["60 days"]
  C -->|yes| D{"Special rights needed?"}
  D -->|no| W["3 days"]
  D -->|yes| F["14 days"]
```

The deadlines are an example. Agree on yours with the people who do the work, before the first argument. Large organisations use questions too. A known method of this kind is SSVC (Stakeholder-Specific Vulnerability Categorization): a decision tree that ends in an action and not in a number. Since June 2026 a directive for US agencies sets the deadline by four factors: exposed to the public, listed in KEV (explained above), possible to automate, and total or partial control for the attacker.

Two things may change the order inside a group. **Effort:** a one-line fix goes first when two findings are close. **Chains:** two medium findings can add up to a critical one. An error page that prints an internal id and an endpoint that accepts any id belong in one ticket.

"Fix" can also happen in two steps. Hide the field or switch off the endpoint today, and do the clean solution next week.

> [!SENIOR]
> "Not reachable" needs proof, because everybody likes that answer. Show the call path, the network rule or a test, and write down what would make it reachable: "if the docs build ever accepts pictures from users". Then the finding comes back by itself when the situation changes.

### Accepting a risk is a decision with a name and an end

Sometimes the right answer is to live with it. The rules are short:

1. **The person who owns the harm decides.** For customer data that is a product or business owner. The developer explains and doesn't sign.
2. **They know what they sign.** One paragraph in plain words: what can happen, to whom, how likely, what a fix costs.
3. **It ends.** After six or twelve months, or when a named event happens, somebody looks again.
4. **Something watches it.** If you accept the hole, count the attempts to use it.

A risk nobody signed isn't accepted. It is ignored, and after an incident the difference will be easy to see.

One limit: a company can accept risks for itself. It can't quietly accept them for its customers. If the law or a contract demands protection for the data, no product owner can sign that away, and you need the legal team.

### Talking to a product owner

A product owner has a release, a budget and ten people asking for things. "It's a high" gives them nothing to compare. Bring four sentences:

- **What happens, to whom:** "Anyone with a free account can list addresses and door codes of all customers."
- **How easy:** "It takes a small script. I tried it on the test system with two accounts."
- **What it costs to fix:** "Two days. The search feature moves by two days."
- **What you recommend, and the alternative:** "Fix it this week. If that's impossible, we hide the code tonight, and couriers ask by phone until Monday."

Then stop talking. If they say no, ask what they would need to say yes, and write down the decision. You are the one who makes the risk clear. They are the one who weighs it against the other risks of the company. If you believe that people will be hurt, tell them openly that you'll take it to their manager too, and do it.

## In practice

### Calculate, and compare the variants

The `cvss` package from PyPI has the official formula. The two views of the door code finding, and the library step by step:

```python
from cvss import CVSS4

READ = "CVSS:4.0/AV:N/AC:L/AT:N/PR:L/UI:N/VC:{}/VI:N/VA:N/SC:N/SI:N/SA:N"
LIBRARY = "CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N"

for name, vector in [
    ("door codes, first try", READ.format("L")),
    ("door codes, read again", READ.format("H")),
    ("library, as published", LIBRARY),
    ("library, no attack known", LIBRARY + "/E:U"),
    ("library, never called here", LIBRARY + "/E:U/MVC:N/MVI:N/MVA:N"),
]:
    score = CVSS4(vector)
    print(f"{name:27} {score.base_score:4}  {score.severity}")
```

```text
door codes, first try        5.3  Medium
door codes, read again       7.1  High
library, as published        9.3  Critical
library, no attack known     8.1  High
library, never called here   0.0  None
```

`E:U` means that no exploit is known. The three `M` metrics say that in this product the weakness does no harm. The user guide from FIRST describes this case: if your product never calls the vulnerable code, the score for your product is 0. Without the last line you'd be fighting over a 9.3 that isn't there.

Always show the vector with the number. `7.1` can only be believed or not. A vector can be discussed: "Why `PR:L`? Because a free account is enough."

### Sort by questions, keep the score for information

The decision tree as code, so that all teams get the same answer:

```python
def fix_within(f: Finding) -> str:
    if not f.reachable:
        return "next upgrade"
    if f.attacked_now:
        return "today"
    if f.hurts == "many":
        return "14 days" if f.special_login else "3 days"
    return "60 days"
```

The five findings from the start, sorted by it:

```text
3 days         5.3  door code of any parcel
14 days        6.9  agents can export all addresses
60 days        7.1  broken XML stops the import
60 days        6.9  error page shows table names
next upgrade   9.3  image library, docs build
```

The list is almost upside down. The rule is simple enough to explain in a meeting and to change when it's wrong. Keep the CVSS column: customers and auditors ask for it.

### A risk acceptance that will still make sense in a year

```yaml
id: RISK-12
what: A stolen, unlocked phone can order to the saved address.
who_is_hurt: One customer at a time, up to 50 euros an order.
why_not_fixed: Asking for a PIN each time lost orders in the spring test.
instead: Orders above 50 euros need the PIN. Address changes always do.
watch: Alert at more than 20 disputed orders a week.
decided_by: Head of checkout
decided_on: 2026-12-10
look_again: 2027-06-10, or if we raise the 50 euro limit
```

Read it as a stranger would. What was decided, by whom, and what would change it are all there. "Accepted, low risk" in a ticket comment has none of this.

## Pitfalls and interview traps

> [!TRAP]
> **Calling CVSS a risk score.** The base score is the severity of the weakness under pessimistic assumptions. Risk needs your setup, your data and a likely attacker. Say this sentence early in the interview.

> [!TRAP]
> **Sorting your own bugs by EPSS or KEV.** Both cover only weaknesses with a CVE number. A missing owner check in your API will never appear there, and it may be the worst thing you have.

> [!TRAP]
> **"Medium means later."** A medium on every customer record can hurt more than a critical in a tool that nobody can reach. Look at reach, number of people, and whether it can be undone.

> [!TRAP]
> **A low EPSS value as "safe".** It is an estimate about the next 30 days, for the whole internet, and it can change overnight when an exploit is published. Use it to sort the queue and never to close a ticket.

> [!TRAP]
> **Arguing about 6.9 or 7.1 for an hour.** If the deadline depends on one decimal, the policy is the problem. Ask what somebody could do with it and to whom, and decide from that.

## Interview questions

### Q1. What is the difference between severity and risk?

Severity describes the weakness: what it allows in general, under pessimistic assumptions. Risk describes what it means for one system: how likely somebody uses it here, and what happens then.

A library with remote code execution has a severity of 9.3. If it sits in an internal tool that never calls the broken function, the risk for us is close to zero today. An endpoint that shows the door code of any customer may score 5.3, and for us it's the most urgent thing on the list, because a free account is enough and everybody is affected.

I use severity to get a first order when there are hundreds of findings. I use risk to decide. For that I ask: can they reach it, is it being attacked, how many people are hurt, and can it be undone? The two orders are often different, and I explain the difference in the ticket.

### Q2. What does a CVSS 4 base score contain, and what is missing from it?

It contains two things. The first is how hard the attack is: from where, which rights, whether a user must do something, and whether a special condition must be true. The second is the harm to confidentiality, integrity and availability, for the weak system and for systems behind it. The result is a number from 0 to 10 with a vector that explains it.

Missing is everything about my situation. It doesn't know how many customers are affected, what the data means, whether we use the broken function, or whether the endpoint is public. It also doesn't know whether attacks are happening. The base score alone then assumes the worst.

CVSS has extra groups for threat and environment, and a score that uses them is labelled BT, BE or BTE. In practice most lists show only the base score. So I ask which one it is, and I look at the vector before the number.

### Q3. You have a 9.3 in a build tool and a 5.3 in your public API. Which do you fix first?

Probably the 5.3, but I'd check four facts before I say it.

For the build tool: does untrusted input ever reach the broken function? If it only reads our own files, an attacker needs access to our repository first, and then has better options. If it builds pull requests from strangers, the answer changes completely.

For the API: what leaks, for how many people, and with which login? If a free account can read a private field of every customer, that's a bad day waiting to happen. It's easy to try and can't be undone.

If the facts confirm the picture, the API goes first, with a quick step today such as hiding the field, and the owner check with a test tomorrow. The build tool gets a normal upgrade ticket with one sentence on why it can wait and what would change that. I'd write this down, because an auditor will ask why a critical stayed open.

### Q4. What are EPSS and KEV, and how do you use them?

Both help with known weaknesses in software that others wrote. EPSS gives a chance between 0 and 1 that exploitation activity will be seen in the next 30 days, somewhere on the internet. KEV is a public catalogue of weaknesses that have been exploited in reality, kept by the US agency CISA.

I use them to sort dependency findings. If something is in KEV and reachable in our product, it's today's work. A high EPSS value moves a finding up. A low value lets it wait for the normal upgrade, but I never close a finding because of it, since the value can change in a day.

The limit is important. Neither knows anything about our own code. A missing permission check in our API has no CVE number, so it has no value in either system. I keep our own findings in the same list and judge them with questions about reach and harm.

### Q5. What is wrong with this policy?

```text
CVSS 9.0 and higher:  fix in 7 days
CVSS 7.0 to 8.9:      fix in 30 days
CVSS below 7.0:       fix when possible
Source of the score:  NVD
```

It's easy to follow and it sorts by the wrong thing. The base score ignores whether we use the code, who can reach it and whether attacks happen. So the team spends its week on a critical that can't be reached, and a 5.3 that exposes every customer has no deadline at all. "When possible" means never.

The source is a problem too. NVD covers known weaknesses in public software. Our own bugs and the findings of a tester have no entry there. And since April 2026 NVD no longer adds its own score to every CVE, so some have no number.

I'd keep the score as information and set deadlines by a few questions: reachable, attacked now, how many people, which rights. Every class gets a deadline, even if it's the next normal upgrade. And I'd add an exception process with a name and an end date, because there will be cases that don't fit.

### Q6. When is it right to accept a risk, and who decides?

It's right when a fix costs more than the harm it prevents, or when it would break something that people need, and when the owner understands what could happen.

The decision belongs to the person who is responsible for the harm. For customer data or money, that's a business owner. An engineer who writes "won't fix, low risk" in a ticket has no mandate for that, even if the judgement is right.

I write half a page: what can happen, to whom, why we don't fix it, what we do instead, how we'd notice it, who decided, and when we look again. The end date matters most. A good decision in December can be wrong in June because the feature grew.

There are limits. We can't accept a risk that the law or a contract forbids. I'd also be careful when the harm falls on users who don't know about it. Then "the company accepts" is an odd sentence, because somebody else pays.

### Q7. A product owner refuses to delay a release for a security fix. How do you handle it?

First I check that I explained it well. I bring what can happen and to whom, how easy it is, what the fix costs in days, and what I recommend. If I can, I show it on the test system.

Then I look for a middle way. Often there's one: hide the field, switch off the endpoint, limit the feature to 1% of users, or release the rest and hold back one part.

If they still say no, and it is their decision to take, I ask them to write it down with a date for the fix. That isn't a threat. It makes sure that we both mean the same thing. If I believe that customers will be seriously hurt, I tell them openly that I'll raise it with their manager and the security lead, and I do it the same day.

And I accept that sometimes they are right. A delay can be the bigger risk for the company.

### Q8. A scanner reports 1,400 findings on the first run. What do you do?

I don't send 1,400 tickets to the teams, because after that nobody reads our messages.

First I group. Many findings share a cause: one old base image or one framework version may explain hundreds. Then I filter by questions. Is the system in use? Is it reachable from the internet? Is the weakness known to be exploited? That usually leaves a short list, and that list gets handled now, one owner per cause.

For the rest I set a baseline: these are known, and new ones stop the build only if they are serious and can be fixed. So the number can't grow while we work it down through normal upgrades.

I take a sample of what I filtered out and check it by hand, because my filter may be wrong. And I look at what the tool can't find. If our API has no tests for object access, two days there may be worth more than the next hundred scanner findings.

### Q9. How do you put a number on a risk without pretending to be exact?

I use ranges and say where they come from. Suppose the question is a login without protection against password guessing. I ask people who know: how often do we see such attempts, what did similar cases cost? We may say: a 5 to 20 percent chance in the next year of an incident that costs 30,000 to 200,000 euros in support, refunds and lost work.

Multiplying the ends gives about 1,500 to 40,000 euros a year. That's a wide range, and it is still useful. If the fix takes three days, the upper end clearly pays for it and the lower end nearly does. If the fix takes a year, it doesn't.

The value lies in the talk about the inputs. When two people say 5 and 50 percent, one of them knows something. I never show one exact figure such as 18,430 euros, because it hides how unsure we are. And harm to people, such as a leaked address, I describe in words beside the number.

### Q10. A researcher scores a finding 9.1. Your developer says 4.0. How do you settle it?

I put the two vectors side by side, because the numbers can't be discussed and the vectors can. Usually one or two values differ.

Perhaps the researcher says that no login is needed and the developer says an account is. We test it: if anybody can register for free, the value is "low", not "none" and not "high". Perhaps they disagree about the harm. Then I look at the data that really comes back in our system.

Sometimes both are right about different things: the researcher scores the worst case, the developer the current setup. Then I note a base score and a separate decision for our environment.

The deadline shouldn't hang on the result anyway. I ask what somebody could do and to how many people, and set the date from that. With the researcher I stay open: I send our vector with reasons and thank them for the report. If they show that I missed something, I raise it.

### Q11. How do you know that your way of prioritising works?

I look backwards. For every incident and every serious finding from an outside tester I ask: did we know it, where was it in our list, and why? If a real problem sat at the bottom, the questions need a change.

I also check how long serious findings stay open, counted from the day we could have known. An average hides the bad cases, so I look at the oldest ones by name. I count how often a deadline was moved, and how many accepted risks are past their date. Many of both mean that the policy is a wish.

From the other side, I ask the teams how much urgent work turned out to be harmless. If they stopped a sprint three times for nothing, they won't stop the fourth time.

What I don't use as a goal is the total number of findings. It falls when we test less and rises with a better tool. A team shouldn't look worse because it looked harder.

## Problem solving

### Problem 1: Four findings, one developer, one week

An online school has 30,000 pupils. A developer has five days. Put the findings in order and plan the week.

- **A.** 9.8: a weakness in the web framework, in KEV since yesterday. The app runs the affected version on a public address. Upgrade: half a day.
- **B.** 6.5: a teacher can read the notes of any class by changing an id. Fix: one day.
- **C.** 7.5: a long search text makes one server slow for 20 seconds. Fix: two days, or a length limit in an hour.
- **D.** 8.8: weakness in a PDF library, only used by a report script that was switched off in May. Upgrade: three days.

#### Solution

1. **A, today.** Reachable and being attacked. Upgrade now, then look in the logs for signs since the first reports, because the attack may have been earlier than the fix. The score plays no role in this decision.
2. **C, one hour, also today.** The length limit removes most of the problem. The clean fix can wait.
3. **B, days two and three.** Notes about children are sensitive, and there are hundreds of teachers. Fix it, and add a test with two teachers. Then search for the same missing check in other endpoints. That is what the third day is for.
4. **D, delete it.** The script isn't used, so remove the script and the library. That is quicker than an upgrade, and the finding disappears for good.

The remaining time goes to the clean fix for C. If you sorted by score, D would take three of the five days and B would be left over for next week.

### Problem 2: Rewrite the ticket

This ticket has been open for four months. Rewrite it so that somebody acts on it.

```text
Title: IDOR (CWE-639) CVSS 6.5
Desc:  The endpoint is vulnerable to insecure direct object
       reference. Please implement proper authorization.
```

#### Solution

```text
Title: Any customer can read every other customer's invoices

What happens: GET /invoices/{id} checks the login and not the owner.
              With a free account I read a second test account's invoice.
Who is hurt:  All customers with invoices. Name, address, items bought.
How easy:     Ids count upwards, so a short script reads them all.
Fix:          Add the owner to the query. About half a day.
Done when:    A test with a second user gets 404 for GET, PDF and e-mail.
Until then:   Limit the route to 30 calls a minute per account.
Vector:       CVSS:4.0/AV:N/AC:L/AT:N/PR:L/UI:N/VC:H/VI:N/VA:N/SC:N/SI:N/SA:N
```

The title says what happens to people, so a product owner understands it in the backlog. "Done when" names the other ways to the same data. The rate limit is a small brake for one night and doesn't solve anything, which the ticket should say if somebody asks. Before closing it, look in the access logs: has anyone already read invoices in a row?

## Recap

- Severity is about the weakness. Risk is about your system, your data and a likely attacker.
- CVSS 4 base scores assume the worst. Show the vector, and say whether it is B, BT, BE or BTE.
- One fair judgement, such as `VC:L` or `VC:H`, can move a finding by a whole band.
- EPSS estimates attacks in the next 30 days, KEV lists attacks that happened. Both know nothing about your own bugs.
- Set the order with a few questions: reachable, attacked now, how many people, which rights.
- "Not reachable" needs proof and a note on what would change it.
- An accepted risk has an owner, a reason, something that watches it, and an end date.
- Tell a product owner what happens to whom, how easy it is, what the fix costs, and what you recommend.
