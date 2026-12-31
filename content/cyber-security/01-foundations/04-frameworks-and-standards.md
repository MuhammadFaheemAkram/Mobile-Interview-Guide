---
title: Frameworks and Standards
summary: "NIST CSF 2.0, CIS Controls, ISO 27001, SOC 2, NIS2 and DORA in plain words: which is a language, a list, a certificate, a report or a law, who needs which, and what an auditor really looks at."
level: core
tags: [cyber-security, nist-csf, iso-27001, soc-2, nis2, compliance]
checked: 2026-12-30
---

## Overview

A big customer sends a security form, due on Friday. A helpful sales colleague at a small software company in Toronto fills it in:

```text
Q14  ISO 27001 certified?       [x] yes  (our cloud provider is)
Q15  SOC 2 certified?           [x] yes  (Type 1, March 2024)
Q16  NIST CSF 2.0 certified?    [x] yes
Q17  Does NIS2 concern you?     [x] no   (we are not in the EU)
```

Not one of the four can stand. The provider's certificate covers the provider. SOC 2 is a report by an auditor and no certificate, and a Type 1 from 2024 says how things were designed on one day long ago. Nobody is certified for the NIST framework, because no such certificate exists. And the customer is an energy company in Germany: NIS2 obliges it to look after the security of its supply chain, so the questions come to Toronto by contract.

The names sound alike, and they are different kinds of things.

Interviewers rarely want clause numbers. They ask: "Which one would you choose for us, and why?" and "Does being compliant mean being secure?" In governance roles, they also ask what an auditor will want to see.

## Five kinds of things with similar names

| Name | Kind | Who asks for it |
| --- | --- | --- |
| NIST CSF 2.0 | A common language, voluntary | Boards, partners |
| CIS Controls | A list of work in order | Your own team |
| ISO/IEC 27001 | A certifiable standard | Customers, often in Europe and Asia |
| SOC 2 | An auditor's report | Customers of software firms, above all in the US |
| NIS2, DORA | EU law | Authorities, and your customers |

They overlap a lot. All of them want you to know your systems, control access, keep backups, watch for attacks and learn from incidents. The difference is who checks, how strictly, and what you hold in your hand at the end.

### NIST CSF 2.0: six words for a whole programme

The **Cybersecurity Framework** comes from NIST, the US standards institute. Version 2.0 from February 2024 is current, and it's meant for every organisation. It has six functions:

- **Govern:** set direction, roles and risk limits. New in 2.0.
- **Identify:** know what you have and what threatens it.
- **Protect:** put safeguards in place.
- **Detect:** find attacks.
- **Respond:** act on them.
- **Recover:** get back to work.

Below them are categories and outcomes such as PR.DS-11, "Backups of data are created, protected, maintained, and tested". It says *what* should be true and leaves the *how* to you.

You use it with two **profiles**: how it is today, and how it should be. The gap between them is the plan. There are also four **tiers**, from Partial to Adaptive, which describe how seriously risk is managed. They aren't a school grade, and tier 4 isn't the goal for everyone.

Its strength is the conversation. A board understands six words. Its limit: a team of two still doesn't know what to do on Monday.

### CIS Controls: what to do on Monday

The **CIS Controls**, version 8.1, are a list of 18 controls with 153 concrete actions, called safeguards. They are written by practitioners at the Center for Internet Security.

The useful idea is the **implementation group**. Group 1 has 56 safeguards that every company should have: an inventory of devices and software, access that is granted and removed by a process, multi-factor login for remote and admin access, automatic updates, logs, backups with an isolated copy. Group 2 adds 74, for companies with their own IT staff and sensitive data. Group 3 is all 153.

If a small company asks "where do we start?", group 1 is the usual good answer. The list is free, concrete and doable. There is no certificate from it that a customer would ask for.

### ISO/IEC 27001: a certificate for a way of working

ISO 27001 describes an **information security management system**, ISMS for short. That isn't software. It is the way a company decides about security: scope, risks, decisions, checks, improvement. The current edition is from 2022, and certificates for the 2013 edition ended in October 2025.

It has two parts. Clauses 4 to 10 are duties: understand your context, lead, assess risks, act, check, improve. **Annex A** is a catalogue of 93 controls in four themes: organisational, people, physical, technological. You compare your own risk treatment with it and write a **statement of applicability**: which controls you use, which you don't, and why.

ISO 27001 is what you are certified against. ISO 27002 explains the controls and gives advice.

A certification body, an independent company, comes in stages. Stage 1 reads the documents. Stage 2 checks whether you live them. The certificate is valid for three years, with a smaller audit each year.

One line on every certificate matters more than the logo: the **scope**. "Operation of the data centre in Leeds" says nothing about the app you are buying.

### SOC 2: a report you have to read

SOC 2 comes from the AICPA, the American institute of accountants. An audit firm examines a service company and writes a report with an opinion. The measure is the **Trust Services Criteria** in five categories: security, which is always included, and, if chosen, availability, processing integrity, confidentiality and privacy.

- **Type 1:** the controls are suitably designed, on one date.
- **Type 2:** they also worked during a period, often six to twelve months.

There are no fixed controls. The company describes its own, and the auditor tests them against the criteria. So two reports can look very different.

Read four places: the auditor's **opinion**, the **system description** (is your product in it?), the table of tests with **exceptions**, and the controls that *you* as a customer must run yourself. If you don't remove your leavers from the tool, their report can't help you.

A new version of the criteria was proposed in October 2026. Until it is approved, the current ones stay: from 2017, with explanations revised in 2022.

### NIS2 and DORA: law, with managers on the hook

**NIS2** is an EU directive for medium and large organisations in listed sectors, such as energy, transport, health, water, digital services and parts of industry. That starts at 50 people, or when turnover and balance sheet are both above 10 million euros. A few kinds of company are covered at any size. A directive has to be turned into national law, so dates and details differ by country. At the end of 2026 some countries still weren't done.

It asks for ten kinds of measures: risk analysis, incident handling, backups and crisis plans, supplier security, secure development, checks of effectiveness, basic hygiene and training, encryption, access control and assets, multi-factor login. Serious incidents are reported in steps: a warning within 24 hours, a notification within 72 hours, a final report about a month later. Managers must approve the measures and can be held liable. For the "essential" group, the maximum fine must be at least 10 million euros or 2% of world turnover, whichever is higher.

**DORA** is an EU regulation for the financial sector: banks, insurers, payment and crypto firms. A regulation applies directly, here since January 2025. It covers IT risk, incident reports, tests of resilience and, in detail, IT suppliers: what the contract must say, and a register of all of them. Some institutions need a realistic attack test at least every three years. Very large IT providers can be placed under direct European oversight.

If you sell to such a company, you'll meet the law as a contract: the right to audit you, hours for reporting an incident, a plan for leaving you.

> [!NOTE]
> **Coming from mobile or backend:** compare it with app stores. A style guide is a language (CSF). A release checklist is a list of work (CIS). The store's review gives you a stamp (ISO). A long test report from an outside firm is SOC 2. The accessibility law applies whether or not you've heard of it (NIS2, DORA).

### Which one for whom

```mermaid
flowchart TD
  A{"Does a law name us?"} -->|yes| L["Law sets the minimum"]
  A -->|no| B{"Do customers ask for proof?"}
  L --> B
  B -->|"US, software"| S["SOC 2 Type 2"]
  B -->|"Europe, Asia"| I["ISO 27001"]
  B -->|no| C["CIS group 1 first"]
  S --> C
  I --> C
```

Every path ends at the box at the bottom. Whatever paper you need, the basic work is the same, and it comes first. An audit file without an inventory and a process for leavers is fiction.

## In practice

### Do the work once, map it many times

Companies with three frameworks often keep three lists, three owners and three sets of screenshots. Keep one list of your own controls and note where each one counts:

```yaml
- id: ACC-04
  what: Leavers lose all access within one day of their last day
  owner: IT operations
  evidence: weekly comparison of HR list and directory
  evidence_age_days: 5
  max_age_days: 7
  maps_to: {csf: PR.AA-05, cis: "6.2", iso: A.5.18, soc2: CC6.2, nis2: 21-2-i}
- id: BCK-02
  what: A full restore of the order system works, measured in hours
  owner: Platform team
  evidence: restore report with start and end time
  evidence_age_days: 212
  max_age_days: 92
  maps_to: {csf: PR.DS-11, cis: "11.5", iso: A.8.13, soc2: A1.3, nis2: 21-2-c}
```

A few lines of Python then answer the question of the week, for any framework:

```python
import sys, yaml

with open("controls.yaml") as f:
    controls = yaml.safe_load(f)
framework = sys.argv[1]
for c in controls:
    clause = c["maps_to"].get(framework, "NOT MAPPED")
    stale = c["evidence_age_days"] > c["max_age_days"]
    state = "EVIDENCE TOO OLD" if stale else "ok"
    print(f"{clause:10} {c['id']}  {c['owner']:14} {state}")
```

```text
$ python crosswalk.py soc2
CC6.2      ACC-04  IT operations  ok
A1.3       BCK-02  Platform team  EVIDENCE TOO OLD
```

The restore test is seven months old, though the company promised one each quarter. The auditor would find that. More important, nobody knows whether the restore still works.

A mapping says "related". It doesn't say "equal". The clauses differ in detail, so read each text once before you claim that a control covers it.

### What an auditor does with "leavers lose access within a day"

An auditor doesn't stop at "we have a process". They take the full list of people who left in the period, called the **population**, pick a **sample**, and follow each case to the end. You can do the same test tonight. HR's list on one side, the account directory on the other:

```sql
SELECT h.person, h.last_day,
       CASE WHEN d.person IS NULL      THEN 'no account found: ask why'
            WHEN d.disabled_at IS NULL THEN 'STILL ACTIVE'
            WHEN julianday(d.disabled_at) - julianday(h.last_day) > 1
                 THEN 'late by ' || CAST(julianday(d.disabled_at)
                      - julianday(h.last_day) - 1 AS INT) || ' days'
            ELSE 'ok' END AS result
FROM hr h LEFT JOIN directory d ON d.person = h.person
WHERE h.last_day < date('now')
ORDER BY h.last_day;
```

Run in SQLite on five invented leavers:

```text
b.osei     2026-07-31  ok
c.lind     2026-08-14  late by 2 days
d.rahman   2026-09-30  ok
e.costa    2026-10-09  STILL ACTIVE
f.novak    2026-11-27  no account found: ask why
```

One was slow, probably over a weekend. One was forgotten. And one never had an account under that name, so the lists don't match, which means the check can miss people. Note the direction too: the list starts with HR. If you start from the directory, you never see who is missing.

> [!SENIOR]
> Run your own audit tests every week and show the auditor the history, mistakes included. "We found 3 late cases in 41, fixed them in a day, and changed the process in June" is strong evidence that a control works. A perfect folder of screenshots from the week before the audit is weak.

### What compliance can't tell you

An audit checks what is in scope, by sample, against what you promised. All three words are limits. An attacker chooses the system outside the scope, the case outside the sample, and the hole that nobody promised to close.

It still has value: it forces owners and dates, and brings money for boring work. Use it as the floor, and go on from your own risks and tests.

## Pitfalls and interview traps

> [!TRAP]
> **"We are NIST certified."** For the Cybersecurity Framework there is no certificate. You can say that you use it, or that someone assessed you against it. An interviewer will notice this one at once.

> [!TRAP]
> **Calling SOC 2 a certificate and stopping there.** It is a report with an opinion, a scope, a period and exceptions. A Type 1 shows design on one date. Ask for the Type 2 and read the tests.

> [!TRAP]
> **Borrowing the provider's certificate.** A cloud provider's ISO 27001 covers its data centres and services. Your accounts, your code and your staff are outside it.

> [!TRAP]
> **Treating NIS2 as one date and one text.** It is a directive, so each country has its own law and its own timing. DORA is a regulation and applies directly. Mixing up the two words shows quickly.

> [!TRAP]
> **"Compliant means secure."** It means that a set of promises was checked, in a scope, by sample. And the reverse, "compliance is only paper", is lazy too: a good programme produces the evidence as a side effect of real work.

## Interview questions

### Q1. What are the six functions of NIST CSF 2.0, and what is each for?

Govern, Identify, Protect, Detect, Respond and Recover. Govern was added in version 2.0. It covers strategy, roles, policies, risk limits and suppliers, and it influences the other five. Identify means we know our systems, data and risks. Protect is the safeguards, such as access control and backups. Detect finds possible attacks. Respond is what we do then, and Recover brings operations back.

They aren't steps in a row. All of them run at the same time.

I use it to describe a whole security programme to people who aren't specialists. With a current profile and a target profile I can show in one table where we are and where we want to be. For example: Protect is good, Detect only covers laptops, and Recover was never tested. For the concrete work I add something more detailed, such as the CIS Controls, because the framework names outcomes and leaves the way to me.

### Q2. ISO 27001 or SOC 2: how do you choose?

I look at who asks. If our customers are mainly American companies that buy software, they'll ask for SOC 2. In Europe and Asia, ISO 27001 is more common, and public tenders often name it. If both ask, we start with the one that blocks deals now and reuse the work.

They differ in form. ISO 27001 ends in a certificate, valid for three years with a yearly check. It judges whether we manage security as a system, with risk assessment and improvement. SOC 2 ends in a detailed report by an audit firm about our own controls. Type 2 covers a period, and customers expect a new one each year.

A large part of the work is the same: access, change management, suppliers, incidents, backups. So I'd build one set of controls and map it to both.

### Q3. A five-person start-up asks you which security standard to follow. What do you answer?

None as a project, at first. I'd take group 1 of the CIS Controls as a list of ideas and pick the ten items that matter for five people in the cloud: phishing-resistant login everywhere, a list of accounts and devices, automatic updates, encrypted laptops, no shared passwords, separate admin accounts, backups that somebody has restored, removal of leavers on the day, logs for sign-in and cloud, and a phone number for emergencies.

That's perhaps two weeks of work in total, and it stops most common attacks.

Then I'd ask what they sell and to whom. If the first big customers will want SOC 2 or ISO 27001 in a year, I'd set things up so that proof appears by itself: changes through pull requests, access through one directory, tickets for incidents. That costs nothing now and saves months later.

I'd also ask about law: health data, payments, or customers in regulated sectors can bring duties from day one.

### Q4. What is the difference between SOC 2 Type 1 and Type 2, and what do you read first in a report?

Type 1 says that the controls were suitably designed and in place on one date. Type 2 also says that they worked over a period, for example twelve months, and the auditor tested them with samples. For a supplier that holds our data I want a Type 2.

I read four places. The opinion: is it unqualified, or does the auditor name a problem? The system description: is the product we buy in the scope, and which period is covered? A report that ended ten months ago leaves a gap I have to ask about. Then the tests with exceptions: "3 of 25 leavers kept their access" interests me more than fifty clean lines, and I read what the management says about it. Last, the controls that customers must run themselves, because those are my homework.

A report with a few exceptions and good explanations can be better than one that looks perfect with a very small scope.

### Q5. What is wrong with this answer in a customer's security questionnaire?

```text
Are you ISO 27001 certified?
Yes. We are hosted on a major cloud provider,
which holds ISO 27001, SOC 2 and PCI DSS.
```

The question was about us, and the answer is about somebody else. The provider's certificate covers its buildings, its hardware and its services. It says nothing about how we give access to our staff, how we change our code, who can read customer data, or whether we'd notice an attack. All of that is on our side of the line.

It's also risky. The answer may become part of the contract, and after an incident it looks like a false statement.

I'd write: "No, we are not certified. Our hosting provider is; its report is available from them. Our own controls are described in the attached document, including multi-factor login for all staff, yearly penetration tests and restore tests. We plan a SOC 2 Type 2 for autumn 2027." I'd only name a plan that has a budget. An honest "no" with facts usually keeps the deal alive.

### Q6. Does a company outside the EU have to care about NIS2 or DORA?

Often yes, in one of two ways. Directly, if it offers covered services inside the EU. Certain digital providers, such as cloud services, are covered even without an office there and then need a representative. A lawyer should check that, because it depends on the sector, the size and the country.

Indirectly, much more often: the customer is covered, and the law obliges the customer to manage the risk from its suppliers. Then the duties arrive in the contract. We may have to report incidents within hours, show our measures, allow audits, name our own suppliers and have an exit plan. For banks and insurers under DORA, such contract terms are quite detailed.

As an engineer, I'd ask early what we'd have to deliver. Reporting within 24 hours needs logs, a contact person and somebody on duty. It's cheaper to build that before the contract is signed than in the first incident.

### Q7. How do you handle three frameworks without doing the work three times?

One list of our own controls, written in our words, with one owner each. For every control I note which clauses it supports: "leavers lose access within a day" counts for ISO, SOC 2, CIS and NIS2 together. The evidence is collected once and used in all audits.

Where frameworks differ, I take the strictest version if it's cheap, for example the shorter deadline. If it's expensive, I limit it to the systems that need it. Having card data in one small environment is the classic case.

I let the proof come from systems: a weekly comparison of the HR list and the directory, the settings of the repository, the report of a restore. Screenshots by hand don't survive a busy month.

And I'm careful with ready-made mapping tables. They say that two clauses are related, not that they're the same. For each important control I read the original text once, because a detail such as "tested yearly" may be in only one of them.

### Q8. Your company passed its ISO 27001 audit in May and was encrypted by criminals in July. How is that possible, and what do you tell the board?

It's possible without anybody having cheated. The audit looks at a scope, by sample, and asks whether we manage security in an orderly way. It isn't an attack test. The way in may have been a system outside the scope, a hole that appeared in June, or an accepted risk that turned out bigger than we thought.

To the board I'd say: "The certificate was correct, and it answers another question. It shows that we have a process. It didn't show that this process missed the old remote access server."

Then I'd use the incident. Was the server in our inventory? Was the risk known, and who accepted it? Did our internal audit ever look there? Each "no" is a weakness of the management system itself, and the standard expects us to correct such weaknesses.

I'd propose two changes: widen the scope to where the damage happened, and add realistic tests next to the audits. I wouldn't propose to drop the certificate, since customers need it.

### Q9. What does an auditor want to see for "access is reviewed every quarter"?

Proof that it happened, for each quarter, for the right systems, and that something followed. First they ask for the population: which systems and accounts were in the review, and how do we know the list is complete? Then they take samples: for this system in the second quarter, who reviewed it, on which day, what did they decide, and was the account that should be removed really removed?

A weak answer is a policy with "quarterly" in it and a screenshot of a table without a date. A good one is an export from the directory, a ticket with the names of the managers, 14 removals, and the log lines showing that the accounts were disabled.

They like to see findings. A review that never changes anything looks as if somebody clicked "approve all".

If we missed a quarter, I say so, with the reason and what we changed. Producing evidence afterwards with an old date would be fraud, and it destroys the trust that the whole report rests on.

### Q10. As a security lead, how do you use NIST CSF in the first 90 days at a new company?

As a frame for my questions and for one picture at the end. In the first weeks I talk to people and look at systems, and I sort what I learn under the six functions. Who decides about risk? Do we have an inventory? How do people log in? Who sees an alert at night? When was the last restore?

I rate only what I've seen proof for, with a sentence of evidence: "Recover: backups run daily, no full restore in two years." That's the current profile. I don't rate all of the more than one hundred outcomes. Around 25 that matter to this company are enough.

Then I write the target for the next year together with the management, based on the biggest risks. The gap gives about six projects with cost and owner.

I show it on one page and repeat it after six months with the same rows. What I avoid is an average such as "we're at 2.7". A strong Protect can't make up for a Recover that nobody has tried.

### Q11. Your CEO wants to drop the security team's own plans and "just do what the auditor asks". How do you respond?

I'd say what is right about it: the audit brings money and discipline, and it closes deals. I don't want two programmes either.

Then I'd show the gap with one example from our own company. "The auditor will check that we have backups and look at a restore record. They won't tell us that our backup server uses the same administrator account as everything else. That's what decides whether we survive an attack." An auditor compares us with our own promises. If the promises are weak, a clean report is easy.

So I'd suggest one plan with two inputs: audit duties and our top five risks. Many tasks serve both, and I'd mark them. If we have to choose, the CEO sees which risk stays open, and decides.

I'd also offer fewer interruptions for the teams, because we'd collect the evidence automatically. "Less trouble" is usually the wish behind that sentence.

## Problem solving

### Problem 1: Which papers, in which order?

A company in Lyon with 80 people makes scheduling software for hospitals. 60% of its customers are French hospitals, 20% are German, and a first American clinic group is interested. It has no certificate. The founder asks for "ISO, SOC 2 and NIS2, all this year". What do you recommend?

#### Solution

**First, the law.** Hospitals are in a NIS2 sector, so they will ask their suppliers. With 80 people, the company may be covered itself, depending on the kind of service. Get a lawyer's written answer. The French law was adopted in December 2026, and details follow. Health data brings its own rules too. In France, whoever hosts patient data for a hospital needs a special certificate, called HDS. So choose a certified host, and ask the lawyer whether running the service makes the company a host as well.

**Second, the basic work, three months.** CIS group 1 as the list: inventory, strong login, leavers, patches, logs, a restore test. It's needed for everything that follows.

**Third, ISO 27001.** 80% of the customers are European hospitals, and tenders name it. Scope: the product, its development, operation and support, and not only "the hosting". Realistic: about a year until the certificate, since the management system must run for a while before it can be audited.

**SOC 2 later.** One interested American customer isn't a reason to run a second audit now. Ask whether ISO 27001 plus answers and a penetration test report is enough for the first contract. If the American business grows, map the existing controls and start the period for a Type 2.

Tell the founder the price of "all this year": the same few people would write documents and stop fixing things.

### Problem 2: Read the certificate and the report

You want to buy a payroll service for 900 employees. The supplier sends two files. What do you ask?

```text
ISO/IEC 27001:2022   valid until 2028-02
Scope: provision of data centre services, site Dublin

SOC 2 Type 2   security, availability
Period: 2025-07-01 to 2025-12-31   opinion: unqualified
Exception: 4 of 25 sampled changes had no approval
System: "Payroll Classic". Received by you: December 2026
```

#### Solution

1. **The certificate doesn't cover what you buy.** Its scope is a data centre. Ask whether development, operation and support of the payroll product are certified anywhere.
2. **The report may be about another product.** You are offered "Payroll Next", and the report describes "Payroll Classic". Ask for a report on the one you'll use, or a clear statement on what they share.
3. **The period ended a year ago.** Ask for the report on 2026, or when it comes, and for a signed statement about changes since then.
4. **Confidentiality isn't included.** For salaries and bank details, that is the category you care about. It isn't a reason to say no, but ask how that data is protected and who can read it.
5. **4 of 25 changes without approval is a lot** for a system that calculates salaries. What did the management answer, and how do they prevent it now? An unapproved change here can mean wrong payments for 900 people.
6. **Your own duties:** which controls do they expect from you? Probably removing leavers and checking who may export.

None of it is a "no". It's a list of questions with a deadline before the contract.

## Recap

- CSF is a language, CIS a list of work, ISO 27001 a certificate, SOC 2 a report, NIS2 and DORA are law.
- CSF 2.0: Govern, Identify, Protect, Detect, Respond, Recover. No certificate exists.
- CIS implementation group 1, 56 safeguards, is a good first list for a small company.
- ISO 27001 certifies a way of managing security. Read the scope first.
- SOC 2 Type 1 is design on a date, Type 2 is operation over a period. Read scope, period and exceptions.
- NIS2 is a directive with national laws. DORA is a regulation and applies directly to finance.
- A supplier outside the EU often meets both through its customers' contracts.
- Keep one list of your own controls and map it to all frameworks.
- An auditor takes the full list, picks samples and follows them. Do it yourself every week.
- Compliance is the floor. Scope, samples and promises are its limits.
