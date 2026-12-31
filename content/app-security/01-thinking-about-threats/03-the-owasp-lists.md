---
title: The OWASP Lists
summary: "Top 10 2025, API Top 10 2023, Mobile Top 10 2024, ASVS 5 and MASVS: which one to open for which question, what changed, and why a list of ten can't be a test plan."
level: core
tags: [security, owasp, asvs, masvs, standards]
checked: 2026-12-27
---

## Overview

A slide for the management shows a success. Findings in category A05 fell from 14 to 3 between two tests. The team thanks everybody who cleaned up the configuration.

```text
        spring 2025   autumn 2026
A02          2            13
A05         14             3
```

Nobody had cleaned up much. In spring the testers used the 2021 list, where A05 is Security Misconfiguration. In autumn they used the 2025 list, where A05 is **Injection** and misconfiguration has moved to A02. The export had cut `A05:2021` and `A05:2025` down to `A05`. The two problems were a missing year, and three injection bugs that everybody was celebrating.

OWASP is a non-profit community that publishes free security documents. Its lists are the shared vocabulary of the field: testers, customers and interviewers all say "A01" or "BOLA". There are two kinds, and mixing them up causes most of the trouble:

- **Top 10 lists** name the most important kinds of risk. They exist to raise awareness.
- **Verification standards** (ASVS for web and APIs, MASVS for mobile apps) say what must be true, in sentences you can check.

Interviewers rarely want ten names in order. They ask which risk you'd look at first in a given API, what changed in the latest edition, or "are we OWASP compliant?", to see whether you know that the question itself is a trap.

## Which document answers which question

| Question | Open this | Edition in December 2026 |
| --- | --- | --- |
| What should every web developer know? | Top 10 | 2025 |
| What goes wrong in APIs? | API Security Top 10 | 2023 |
| What goes wrong in mobile apps? | Mobile Top 10 | 2024 |
| What must our backend fulfil? | ASVS | 5.0.0 |
| What must our app fulfil? | MASVS | 2.1.0 |
| How do I test the app for it? | MASTG | 2.0.0 |
| How do I test a web application? | WSTG | 4.2, with 5.0 in progress |
| How do I build this one thing? | Cheat Sheet Series | No editions |

ASVS stands for Application Security Verification Standard, MASVS for the mobile version of it, and MASTG for the testing guide that goes with it. WSTG is the Web Security Testing Guide. The lists for language models and agents have their own topic in the AI Engineering track.

Always write the year with a code: `A05:2025`, `API1:2023`, `M1:2024`. The numbers are ranks, and ranks move.

## The lists in plain words

### The Top 10 of 2025, and what moved

| Code | Name | In plain words |
| --- | --- | --- |
| A01 | Broken Access Control | I can do or see what isn't mine |
| A02 | Security Misconfiguration | Debug on, open storage, open CORS |
| A03 | Software Supply Chain Failures | Harm comes in with a package or a build |
| A04 | Cryptographic Failures | Weak, missing or misused encryption |
| A05 | Injection | Data runs as code: SQL, shell, script |
| A06 | Insecure Design | Built correctly, but the idea is unsafe |
| A07 | Authentication Failures | Weak login, sessions or recovery |
| A08 | Software or Data Integrity Failures | Code or data used without checking its origin |
| A09 | Security Logging and Alerting Failures | Nobody notices |
| A10 | Mishandling of Exceptional Conditions | An error opens the door or tells too much |

Four changes since 2021 are worth knowing, because each one says something about the field:

- **Misconfiguration went from 5 to 2.** More behaviour now lives in settings, cloud consoles and frameworks, and less in code.
- **Supply chain (A03) replaced "Vulnerable and Outdated Components".** The old name covered old libraries. The new one includes a hacked build, a stolen publishing account and a malicious package.
- **A10 is new.** Its 24 weakness types include failing open: the check breaks, and the action goes ahead.
- **SSRF lost its own place and is now inside A01.** SSRF, server-side request forgery, means that your server can be made to call an address that an attacker chose. Many people still say "SSRF is A10". In 2021 it was.

### How the ranking is made tells you what it can't see

Eight of the ten categories come from data. It combines two things: how many tested applications had a weakness of this kind, and how easy to use and how harmful such weaknesses are on average, taken from public CVE records. The other two were voted in by people who work in the field, because some problems hardly appear in data. Logging and alerting is one of them. A scanner can't send a request and see that nobody was woken up.

So the order is **an average over many tested applications, limited to what existing tests can find, plus a vote**. It says nothing about which one is worst in your system. For a payment API with hand-written permission rules, A01 is the right start. For a static site with 900 packages, A03 is.

The project calls itself an awareness document. Remember that when somebody wants to turn it into a certificate.

### The API list of 2023: three of the top five are about permission

The first list is about web applications in general. The API list looks at services that apps and other programs call. The topic API Security in the Python track shows each risk in code. Here it is grouped by the work that a team has to do:

| Group | Risks | Who must act |
| --- | --- | --- |
| Permission | API1 object, API3 property, API5 function | Every endpoint author |
| Login | API2 Broken Authentication | Whoever owns identity |
| Too much use | API4 resources, API6 business flows | Product and backend |
| Calls to others | API7 SSRF, API10 Unsafe Consumption of APIs | Integration authors |
| Operation | API8 misconfiguration, API9 inventory | Platform team |

The three permission risks differ in what is reached:

- **API1, object level (BOLA):** I read order 1008, and it isn't mine. IDOR is the older name for nearly the same thing.
- **API3, property level:** the order is mine, but I also see the internal margin, or I set `"paid": true`.
- **API5, function level:** I call `POST /admin/refunds` as a normal customer.

API6 is the unusual one. Nothing is broken in the code. A bot buys all the tickets through a correct endpoint. That is a decision about the business, and a rate limit alone doesn't answer it.

The API list is older than the web list, and still the current one. According to its own release notes, the public call for data brought no contributions, so the order rests on the judgement of experts.

### The mobile list of 2024 and what it changes for an app developer

M1 Improper Credential Usage, M2 Inadequate Supply Chain Security, M3 Insecure Authentication/Authorization, M4 Insufficient Input/Output Validation, M5 Insecure Communication, M6 Inadequate Privacy Controls, M7 Insufficient Binary Protections, M8 Security Misconfiguration, M9 Insecure Data Storage, M10 Insufficient Cryptography.

Read it as three messages. Secrets inside the app file are first, because an app file can be opened by anybody. The SDKs you add are second: they run with your app's rights. And data stored on the phone, which people expect at the top, is ninth.

M3 looks like a mobile problem and is mostly solved on the server. If the app hides the admin button and the API doesn't check, the fix isn't in the app.

### ASVS 5: sentences that can be checked

A Top 10 gives you a name. ASVS gives you a requirement with an answer of yes or no. Version 5.0.0 came out in May 2025. It has 17 chapters and 345 requirements in three levels:

| Level | New requirements | You must fulfil | Meant for |
| --- | --- | --- | --- |
| L1 | 70 | 70 | The first layer against common attacks |
| L2 | 183 | 253 | Most applications |
| L3 | 92 | 345 | The highest need, such as banking |

Two requirements from the authorisation chapter show the style, shortened here. V8.2.2: access to specific data is limited to users with permission for that data. V8.3.1: the rules are enforced on the server, and not by something the user can change. Each can become a test.

Two things surprise people who know version 4. All numbers changed, so "V2.1.1" from an old contract points to something else. And some requirements ask for a **written decision**: which rate limits, which file types, how long a session lives. The standard can't know your answer. It asks that you have one and that the code matches it.

### MASVS: the same idea for the app itself

MASVS 2.1.0 has 24 controls in eight groups: storage, crypto, auth, network, platform, code, resilience and privacy. They are short, for example "The app uses WebViews securely". The testing guide MASTG says how to check it on Android and iOS. Between them sits MASWE, a list of 78 typical weaknesses (first stable release in August 2026).

The old "MASVS L1 and L2" are gone from the standard. They live on as testing profiles: MAS-L1, MAS-L2, MAS-R for resistance against reverse engineering, and MAS-P for privacy. R comes on top of L1 or L2, never alone. Whoever asks for "MASVS L2" means the profile.

> [!NOTE]
> **Coming from mobile or backend:** the app and its API need both standards. MASVS covers the file on the phone and says itself that the server should be checked with ASVS. An app can pass every MASVS control while its API hands out everybody's orders.

## In practice

### Pick the right document in a real week

```mermaid
flowchart TD
  Q{"What do you need?"} -->|talk| T["Top 10 list"]
  Q -->|requirement| S["ASVS or MASVS"]
  Q -->|how to| H["Cheat sheet, MASTG"]
  T --> R["Your own threat model"]
  S --> R
  R --> V["Tests in your pipeline"]
```

The threat model stays in the middle. A list can remind you of something that your drawing missed. Only the drawing knows that your support tool can export every customer.

### Compare years by CWE

A **CWE** number names one precise type of weakness and doesn't change with the ranking: CWE-918 is SSRF, CWE-639 is access through an id that the user can change. Store it with each finding, and the slide from the start can't happen.

```sql
-- SQLite 3.44 or newer
SELECT cwe,
       group_concat(category, ' then ' ORDER BY tested) AS filed_as,
       count(*) AS times_found
FROM finding GROUP BY cwe;
```

```text
cwe   filed_as                times_found
79    A05:2025                1
918   A10:2021 then A01:2025  2
942   A05:2021 then A02:2025  2
1004  A05:2021 then A02:2025  2
```

Three findings came back under a new code. They were never fixed. With the short codes, they looked like three solved problems and three new ones.

### Use ASVS as a list of questions with proof

ASVS is also published as JSON in its GitHub repository, so you can choose your part instead of reading 345 lines. The authorisation chapter, levels 1 and 2:

```bash
# asvs.json: the ..._5.0.0_en.flat.json file from the folder 5.0/docs_en
jq -r '.requirements[] | select(.chapter_id=="V8" and .L!="3")
  | "\(.req_id) L\(.L) \(.req_description[0:78])"' asvs.json
```

```text
V8.1.1 L1 Verify that authorization documentation defines rules for restricting function
V8.1.2 L2 Verify that authorization documentation defines rules for field-level access r
V8.2.1 L1 Verify that the application ensures that function-level access is restricted t
V8.2.2 L1 Verify that the application ensures that data-specific access is restricted to
...
```

Then answer each line in a file of your own. An answer is a test, a ticket or a reason:

```yaml
V8.2.1:
  answer: done
  proof: tests/test_routes.py::test_every_route_has_a_rule
V8.2.2:
  answer: done
  proof: tests/test_objects.py::test_second_user_gets_404
V8.2.3:
  answer: open
  ticket: SEC-41
V8.4.1:
  answer: not_applicable
  why: one company per installation, no shared database
```

A short script joins both files. The most useful lines are the ones without an answer:

```text
V8.1.1 L1 NOT LOOKED AT
V8.1.2 L2 NOT LOOKED AT
V8.2.1 L1 proved by test_every_route_has_a_rule
V8.2.2 L1 proved by test_second_user_gets_404
V8.2.3 L2 open, SEC-41
V8.3.1 L1 NOT LOOKED AT
V8.4.1 L2 not needed: one company per installation, no shared database
```

This is the difference between using a standard and ticking boxes. A tick says "somebody said yes". A proof can turn red next week, when somebody breaks it.

> [!SENIOR]
> Start with one or two chapters that match your worst risk, not with all 253 lines of level 2. Authorisation for a multi-user API, file handling for an upload service. Finish them with tests, then take the next chapter. A complete sheet full of unproved "yes" is worth less than one chapter that you can defend.

## Pitfalls and interview traps

> [!TRAP]
> **"SSRF is A10 of the OWASP Top 10."** That was 2021. In the 2025 list SSRF is part of A01, and A10 is Mishandling of Exceptional Conditions. API7:2023 is still SSRF. Say the list and the year.

> [!TRAP]
> **"We are OWASP Top 10 compliant."** The Top 10 has nothing to comply with: it names risks and sets no requirement you could pass. OWASP certifies nobody, for ASVS either. Ask what the customer needs to know, and offer an ASVS level with a report.

> [!TRAP]
> **Reading the rank as "most dangerous for us".** The rank is an average over many tested applications, and two places are decided by a survey. Your own drawing decides what comes first.

> [!TRAP]
> **"The scanner covers the Top 10."** Tools are good at old libraries, some injection and some settings. They don't know who may read order 1008, that a design is unsafe, or that nobody looks at the logs. Those are A01, A06 and A09.

> [!TRAP]
> **Quoting old ASVS or MASVS numbers.** Version 5 renumbered everything, and MASVS has no levels any more. When a contract says "V2.1.1" or "MASVS L2", ask which version it means.

## Interview questions

### Q1. What is the OWASP Top 10, and how do you use it?

It's a list of the ten most important groups of security risks in web applications, published by a non-profit community. The current edition is from 2025. Broken access control is first, then misconfiguration and supply chain failures.

I use it for awareness and as a shared language. New developers learn the typical mistakes, and in a review everybody understands "this is broken access control". It's also a quick check after a threat model: did we forget a whole group, for example logging or error handling?

I don't use it as a test plan. The categories are wide, and the order is an average over many other applications, which may differ from what would hurt us. When we need requirements that can be checked, I take ASVS and choose the chapters that fit. And I always write the year, because the numbers change between editions.

### Q2. What changed in the OWASP Top 10 between 2021 and 2025?

Broken access control stayed first. Security misconfiguration went up from fifth to second, which fits how much behaviour now sits in settings and cloud consoles.

The old category about outdated components became software supply chain failures at number three. It now covers the whole way that software reaches you: packages, build systems, publishing accounts. A10 is new and is called mishandling of exceptional conditions. It covers bad error handling and failing open, for example when a permission check times out and the request goes through.

SSRF had its own place in 2021 and is now part of broken access control. Injection went from third to fifth, and cryptographic failures from second to fourth. That doesn't make injection harmless. It is still among the most tested categories, and one SQL injection can cost a whole database.

The lesson I take is that teams should test their failure paths and their settings as seriously as their input handling.

### Q3. Which risks from the OWASP API Security Top 10 would you check first in a new API, and why?

I start with the three about permission, because they are common, easy to try and invisible to most scanners. Object level: can I read another customer's order by changing the id? Property level: does the answer contain fields I shouldn't see, or can I set a field like "paid"? Function level: can a normal user call an admin route? I test all three with two normal accounts and one admin.

Next comes authentication, mainly limits on login and recovery. Then resource use: page size, upload size, and anything that costs us money per call, such as SMS.

After that, I ask one question about the business. Which flow would hurt us if a bot used it 10,000 times correctly? That is API6, and only the product owner can answer it.

The rest depends on the design. If the API fetches addresses that users give it, SSRF moves to the front. If it is five years old, I look for forgotten versions first.

### Q4. What is the difference between the OWASP Top 10 and ASVS?

The Top 10 names what often goes wrong. ASVS says what must be true, in sentences that can be answered with yes or no.

Take access control. The Top 10 says that broken access control is the most serious risk and explains it. ASVS 5 has a chapter on authorisation with requirements such as: access to specific data is limited to users with permission for that data. I can write a test for that and show the result to a customer.

ASVS has three levels. Level 1 has 70 requirements, level 2 brings it to 253, which is the target for most applications, and level 3 has all 345.

So I use the Top 10 in training and conversation, and ASVS for requirements, for the scope of a penetration test and for answers to customers. For the mobile app itself there is MASVS, with a testing guide beside it. The backend of that app still needs ASVS.

### Q5. A customer asks: "Is your product OWASP compliant?" What do you answer?

I'd be friendly and precise. There is no such certificate. The Top 10 is an awareness document with nothing to pass, and OWASP doesn't certify products or companies.

Behind the question is a fair wish: they want to know whether we take care of security and can prove it. So I ask what they need for their own process. Then I offer something that can be checked. For example: "We build and test against ASVS 5.0.0 level 2, except the chapters that don't apply. An outside company tested us in October. Here is the summary with the scope and the open points."

I'd never let sales simply write "yes" into the form. If there is an incident later, that sentence is in the contract file. If we haven't done the work yet, I say what exists today and give a date for the rest. Customers accept an honest gap with a plan more easily than a vague yes.

### Q6. What is wrong with this security test plan?

```text
1. Run the scanner with the "OWASP Top 10" profile
2. A01 to A10: no high findings
3. Result: application is secure against the OWASP Top 10
```

The scanner profile covers only what a tool can see from outside. Broken access control is first on the list, and the tool doesn't know who may see which order. It has one login, or none, so it can't compare two users. Insecure design can't be scanned at all. Logging and alerting can't either, because nobody checks whether an alarm went off.

So "no high findings" means "the tool found nothing", and the plan turns that into "secure". The year of the list is missing as well, and medium findings disappear without a word.

I'd keep the scanner, because it is cheap and finds old libraries and bad settings. I'd add tests with two users and an admin for each object type, a threat model for the important flows, and one exercise where we attack our own test system and see whether anybody gets an alert. The report should say what was tested, with which accounts, and what was left out.

### Q7. Explain BOLA, BOPLA and BFLA with one example system.

They are the three permission risks of the API list. Take a school app.

BOLA is broken object level authorisation. A parent opens `/reports/501`, changes the number to 502 and reads the report of another child. The login was fine, but nobody checked whose report it is. The fix is the owner in the query and a test with a second parent.

BOPLA is broken object property level authorisation. The parent opens the report of their own child, and the JSON also holds the teacher's private note. Or the parent updates the phone number and adds `"fees_paid": true`, and it is saved. The fix is a separate model for input and output, with only the allowed fields.

BFLA is broken function level authorisation. The parent finds `POST /admin/grades` and it works, because only the menu was hidden. The fix is to refuse every route that has no rule.

All three can exist on the same endpoint, so I check object, fields and function separately.

### Q8. How do you use ASVS in a team that has never used it, without creating a paper exercise?

I start small. We take the biggest risk from our threat model and one chapter that fits, for example authorisation with its seven requirements at levels 1 and 2. In an hour we go through them, and each gets one of three answers: yes with a test that proves it, no with a ticket, or not applicable with a reason.

The answers live in a file in the repository, and the tests run in the pipeline. So "yes" isn't an opinion. If somebody removes the check, the build turns red.

When the chapter is done, we take the next one. After some months we have covered the chapters that matter, and new services can copy the answers that are the same everywhere, such as password storage or TLS settings.

What I avoid is a spreadsheet with 253 lines that one person fills in before an audit. It takes weeks, it's outdated a month later, and nobody who writes code has read it.

### Q9. For a mobile app, which OWASP documents matter, and how do they fit together?

Four, and each has its own job. The Mobile Top 10 of 2024 tells me what often goes wrong: secrets in the app, risky SDKs, weak login. I use it to explain things to the team. MASVS says what the app must fulfil, in eight groups such as storage, network and privacy. MASTG explains how to test each point on Android and iOS. MASWE sits between the two and lists typical weaknesses.

I pick a profile first. A normal shop app needs the basic one. A banking app needs the stronger one, and perhaps the profile for resistance against tampering on top.

Then comes the part that people forget: the API. MASVS covers the app file on the phone. The server needs ASVS or at least the API list. If I had only one week for a new product, I'd spend most of it on the API, because one missing check there exposes everybody. A weakness in local storage usually needs one phone in the attacker's hand.

### Q10. Your management wants one chart: "OWASP findings per category, year over year". What do you say?

I'd explain in one minute why that chart lies, and bring a better one.

First, the categories changed. A05 was misconfiguration in 2021 and is injection in 2025, so the lines compare different things. This can be repaired by storing the CWE number of each finding.

The second problem can't be repaired. The number of findings depends on how hard we looked. A better tester finds more, and the chart then says that security got worse. A team that stops testing looks perfect.

So I'd show things that we control. How long do serious findings stay open? How many come back after they were fixed? Which share of our services has tests for access control? How many findings did we catch ourselves before the outside tester did?

If they still want categories, I'd show them as a picture of one year. It helps to choose the topic of the next training. It isn't a score.

### Q11. The next edition of the Top 10 appears tomorrow. What do you do, and what don't you do?

I don't change our priorities because a number moved. Our threat models and open findings are the same as yesterday.

I read the changes and ask of each new or bigger category: do we have this problem, and would we notice it? The 2025 edition is a good example. The new category about mishandled errors was a reason to search our code for permission checks that let people through when something times out. That search takes an afternoon and pays off with or without a list.

Then there's housekeeping. Findings keep their old code with the year. Training slides and report templates get the new names. If a customer contract says "current OWASP Top 10", I check what we promised.

I also tell the teams in a few sentences what changed and what it means for them, because they'll hear about it anyway. A new edition is a free occasion to talk about security with people who normally don't ask.

## Problem solving

### Problem 1: Sort five findings

A tester's report for a parcel app has five findings without codes. Give each one the best category from the API list of 2023, and say which you'd look at first.

1. `GET /parcels/8841` shows a parcel of another customer.
2. `/v1/login` still works without the limit that `/v2/login` has.
3. The answer of `GET /me` includes the hash of the password.
4. A courier partner's API sends an HTML text that our web page shows unescaped.
5. One phone number can ask for 3,000 SMS codes a day.

#### Solution

1. **API1:2023**, object level. Any logged-in user can read all parcels.
2. **API9:2023**, improper inventory: an old version is still running. The effect is a login without limits, so API2 is a fair answer too. Fixing only the limit leaves the rest of `/v1` as it is.
3. **API3:2023**, property level: a field that must never leave the server.
4. **API10:2023**, unsafe consumption: data from a partner was trusted. In the web list it is `A05:2025`, because the result is a script on your page.
5. **API4:2023**, resource consumption, since each SMS costs money.

Start with number 1: it exposes everybody, needs only a normal account, and is quick to fix. Number 3 follows, because it is one line. A finding may fit two categories. Choose the one that points to the cause, since the cause tells you what to fix.

### Problem 2: Choose the part of ASVS

A team builds a service that companies use to exchange invoices as PDF files. It has a JSON API, no web page, and login through the customer's own identity provider (OpenID Connect). They have two weeks for security work before the first customer. Which ASVS chapters do they take, and which do they leave out?

#### Solution

Take first: **V8 Authorization**, because one company must never see another's invoices, and V8.4.1 asks for exactly this. **V5 File Handling**, since every user uploads files. **V10 OAuth and OIDC** together with **V9 Self-contained Tokens**, because login depends on a token from outside.

Take level 1 from **V1 Encoding and Sanitization**, because injection needs no web page, and from **V4 API and Web Service**, **V12 Secure Communication** and **V13 Configuration**, which are short and mostly settings.

Leave out with a written reason: V3 Web Frontend (no web page) and V17 WebRTC. Most of V6 on passwords belongs to the customer's identity provider. Check that no local admin login with a password exists, or that part comes back.

Later: V11 Cryptography and V16 Logging and Error Handling at level 2. A list with "done, open, not applicable" is an honest answer to the first customer's questions.

## Recap

- Top 10 lists raise awareness. ASVS and MASVS set requirements that you can check.
- Always write the year: `A05:2021` is misconfiguration, `A05:2025` is injection.
- New in 2025: supply chain at A03, exceptional conditions at A10, SSRF inside A01.
- In the API list of 2023, three of the first five are about permission: object, property, function.
- The rank is an average over many tested applications. Your threat model says what matters for you.
- ASVS 5.0.0 has 345 requirements: 70 at level 1, 253 up to level 2. Old numbers don't match.
- MASVS covers the app, ASVS covers its server. An app needs both.
- Compare findings over the years by CWE number.
- For each requirement keep a test, a ticket or a reason. A tick without proof is worth little.
