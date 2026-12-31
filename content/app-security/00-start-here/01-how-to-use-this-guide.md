---
title: How to Use This Guide
summary: "What application and product security engineers do, how security rounds run, which sections fit which job, plans for 1 day, 1, 4 and 8 weeks with legal practice at home, and one formula for any answer."
level: core
tags: [application-security, product-security, interview, study-plan, career]
checked: 2026-12-27
---

## Overview

The invitation for a security job, as it might land in your inbox:

```text
Round 1  Phone: web security basics               45 min
Round 2  Secure code review, about 120 lines      60 min
Round 3  Threat model of a system we'll draw      60 min
Round 4  Design: login for a new app              60 min
Round 5  Behavioural, with a product director     45 min
```

The candidate has solved sixty attack labs and feels ready. In round 3, the interviewer looks at the board and says: "Good, that's five weaknesses. You get two engineers for one week. What do you fix, and what do you leave open?" None of the sixty labs had asked that.

Labs teach you to find one hole that somebody has put there. The job is to look at a system that works, say what could go wrong, choose what matters, and make the repair stay. Only part of these five rounds is about attacks. All of them are about judgement.

**Application security** means that software keeps its promises even when somebody tries to break them. You can start here without any security job behind you. You need to be able to read code and to have built an app or an API. Every term is explained when it first appears.

This track is also for engineers who don't want to change jobs. Senior backend and mobile interviews often contain a security part, and most of it is on these pages.

### Your first hour

1. Read this page up to "The interviews", and the part about the law.
2. Read Security for App and API Engineers. It takes one small feature apart.
3. Skim Security Words in Plain English, so that you know where to look.

## Who does what

| Role | Main question | Typical day |
| --- | --- | --- |
| Application security engineer | Is the code we write safe? | Reviews, threat models, scanners, advice |
| Product security engineer | Is what customers use safe? | The same, plus design, reports from outside, urgent fixes |
| Penetration tester | How would somebody get in? | Tests with permission, reports |
| Senior engineer in a product team | Is my feature safe? | Builds it, and asks the questions first |

The first two titles are often used for the same work. Read the duties in the advert, not the title.

Penetration testers find holes, usually for a few days, and then move to the next customer. Application security engineers stay. They see the same hole come back in another service and have to ask why.

What do adverts ask for? A UK job site counted 409 permanent posts that name application security, in the six months to 26 December 2026. A year before it was 186. Some of the skills in them:

| Skill | Share |
| --- | --- |
| AWS | 37% |
| CI/CD | 33% |
| Cloud security | 32% |
| Security testing | 23% |
| Mentoring | 23% |
| CISSP certificate | 22% |

It's one country and one site. Still, the cloud and the pipeline stand above testing, so an engineer who has shipped software brings something. And mentoring appears as often as testing: much of this work goes through other people.

> [!NOTE]
> Few of these jobs are for beginners in the trade. In a vendor's study of about 5,200 posts from one job board (October 2025 to May 2026), 1.9% were junior. Years as a developer count as experience here, if you can show the security side of them.

## The interviews

Few companies publish their process. Amazon does, for security engineers: one or two phone calls of an hour, then five interviews of an hour each. The subjects are secure code review, scripting, threat modelling, security testing, web weaknesses and cryptography. Each interviewer also asks two or three behavioural questions (read in December 2026).

For other companies there are only single reports by candidates. Treat this table as a pattern and ask the recruiter about your case.

| Round | What they check | A senior answer |
| --- | --- | --- |
| Web and API questions | Do you know how it works, one level down? | Mechanism, the right repair, how to test it |
| Secure code review | Can you find what is missing, not only what is wrong? | Reads for data flow and rights, ranks findings |
| Threat model | Can you think about a system you met ten minutes ago? | Asks first, draws, picks three risks out of twenty |
| Secure design | Can you build it so that mistakes stay small? | Trade-offs, failure, recovery, users |
| Mobile, for app roles | What does the phone protect, what doesn't it? | Knows what only the server can decide |
| Coding or scripting | Can you automate a check? | Works first, then odd input |
| Behavioural | Would developers want to work with you? | True events, no blame |

Four questions for the recruiter:

- Which language is the code in the review round?
- Do I review on paper, or can I run it?
- Is the design round about our kind of product or a general one?
- May I use documentation or an AI assistant? Never guess this one.

> [!SENIOR]
> In a review or a threat model, say the order of your findings before the details: "I see four things. The second one is serious, the others can wait." It shows in one sentence that you can choose.

## Only test what you may test

In most countries, entering a computer system without permission is a crime. The law often doesn't ask if you broke something. In England and Wales, for example, the basic offence in the Computer Misuse Act needs no damage. Trying to get access that you know isn't authorised is enough, and the maximum is two years in prison. (In May 2026 the government announced a reform of this act, so look up the current text.) "I only wanted to help" describes your motive. It isn't permission.

**Permission** is one of these three:

- The system is yours: your code, on your machine or your own server.
- The owner agreed **in writing**: which systems, which kinds of test, which dates, whom to call when something breaks.
- A public programme invites tests, and you stay inside its rules. A bug bounty page lists what is in scope. Everything else is out.

Three things that people get wrong:

- **Your employer's system isn't yours.** Ask the person who is responsible for it, and get the answer in writing.
- **Your account isn't your system.** You may use the shop's app. That doesn't allow you to try other people's order numbers.
- **Your server stands in somebody else's house.** Cloud and hosting companies have rules for tests, above all for load. Read them first.

> [!WARNING]
> Practice systems have holes on purpose. Run them so that only your own computer can reach them: bind the port to `127.0.0.1`. An open port on a café network, or on a cloud server, invites others into the same holes.

This page isn't legal advice. If money, a customer or another country is involved, ask somebody who is qualified to give it.

## Which sections for which job

The track has 12 sections and 49 topics, about 25 hours of reading, so half an hour for a typical topic. Practice and speaking aloud take at least as long again.

| Section | What you learn | Hours |
| --- | --- | --- |
| 00 Start Here | This page, one feature under attack, the words | 1.5 |
| 01 Thinking About Threats | Threat models, principles, lists, risk | 2 |
| 02 Web Attacks and Defences | Injection, scripts, cookies, files, SSRF | 2 |
| 03 Login and Identity | Passwords, passkeys, sessions, OAuth | 3 |
| 04 Authorisation | Who may do what, to whose data | 1.5 |
| 05 API Security | Limits, keys, webhooks, errors | 2 |
| 06 Mobile Security | Storage, network, login, tampering | 3 |
| 07 Cryptography | Which tool for which job, TLS, keys | 1.5 |
| 08 Secure Delivery | Reviews, packages, scanners, leaks | 2.5 |
| 09 Secure Design Cases | A method and four systems | 3 |
| 10 Problem Solving | Find the hole, model the system | 1.5 |
| 11 Senior and Behavioural | Judgement, people, revision | 1.5 |

| The job says | Read first | Then |
| --- | --- | --- |
| Application security engineer | 01, 02, 04, 08 | 03, 05, 10 |
| Product security engineer | 01, 04, 09 | 03, 08, 11 |
| Mobile engineer with a security round | 06, 03 | 07, Find the Vulnerability: Mobile |
| Backend engineer with a security round | 04, 02, 05 | 03, Find the Vulnerability: Server |
| Architect or tech lead | 01, 09 | 04, 07, Senior Security Questions |

If you have time for only one section, take **04 Authorisation**. It's about the question "may this user touch this object?". Broken access control is number one in the OWASP Top 10 of 2025. Its most common form in APIs, the missing owner check, is number one in the API list of 2023. And scanners rarely find it.

```mermaid
flowchart TD
  A["01 Threats"] --> B["02 Web attacks"]
  A --> C["03 Login"]
  C --> D["04 Authorisation"]
  B --> E["05 APIs"]
  D --> E
  C --> F["06 Mobile"]
  E --> G["08 Delivery"]
  F --> G
  G --> H["09 Design, 10 Problems"]
```

Section 07 stands beside the others. Read it when "hash", "sign" and "encrypt" begin to sound alike.

### How to read a topic

Read the Overview and the mechanism once, slowly. Then look for the same thing in code that you know well. "Do we do this?" is the best exercise that exists, and you'll remember the answer.

Two days later, answer the questions aloud in **Practice mode**, which hides the answers. Shortly before the interview, read only the traps and the recaps.

## A practice room at home

You need four things, and none of them costs money.

**1. Your own small app with two users.** A list of notes, a booking page, anything with a login. Log in as the first user, copy a request, and send it with the token of the second user. Reading about broken access takes half an hour. Trying it on your own code takes two minutes, and you don't forget the result.

**2. A web shop full of holes.** OWASP Juice Shop is made for learning. It's one container. This form keeps it on your own machine:

```bash
docker run --rm -p 127.0.0.1:3000:3000 bkimminich/juice-shop
```

Open `http://127.0.0.1:3000` in the browser. The shorter `-p 3000:3000` that you'll see in many guides usually opens the port on all network addresses of your computer. For an API with the same idea, there's OWASP crAPI.

**3. Small apps to take apart.** The OWASP mobile project publishes Android and iOS apps called **MAS Crackmes**. Each hides a secret, and you may look for it. Before that, unpack an app that you built yourself. What can you read in it?

**4. Guided labs.** The Web Security Academy by PortSwigger is free with an account. It has labs on nearly everything in sections 02 to 05.

After each lab, write three lines that no lab asks for:

```text
Missing line:   the query never compares the owner with the caller
Repair for all: one function that loads an invoice only for its owner
Test:           user B asks for A's invoice and must get 404
```

These three lines are what you'll say in the interview.

## Study plans

| Plan | For whom | Time |
| --- | --- | --- |
| 8 weeks | You want to move into security | 1 hour on weekdays, 2 at the weekend |
| 4 weeks | Experienced developer, security round ahead | 1 hour on weekdays, 3 at the weekend |
| 1 week | The interview is next week | 3 hours a day |
| 1 day | It's tomorrow | 5 hours with breaks |

### Four weeks

**Week 1: think, then look**

| Day | Topic |
| --- | --- |
| 1 | Security for App and API Engineers |
| 2 | Threat Modelling |
| 3 | Secure Design Principles |
| 4 | Object-Level Access |
| 5 | Injection |
| Weekend | XSS and Content Security Policy. Roles, Attributes and Relationships |

*Practice:* draw a system from your work on one page, without its real name. Mark where data comes from people you don't know. Then do the test with two users on your own small app.

**Week 2: who are you?**

| Day | Topic |
| --- | --- |
| 1 | Passwords and Passkeys |
| 2 | Sessions and Tokens |
| 3 | JWT in Depth |
| 4 | OAuth and OpenID Connect |
| 5 | Cookies, CSRF and the Same-Origin Policy |
| Weekend | Multi-Factor and Account Recovery. Rate Limits and Abuse |

*Practice:* add "log out everywhere" to your small app. Then try to stay logged in with an old token.

**Week 3: your own ground**

| Day | Mobile engineer | Backend engineer |
| --- | --- | --- |
| 1 | Storing Data on the Phone | SSRF, Files and Deserialisation |
| 2 | Network Security and Pinning | API Keys and Service-to-Service Calls |
| 3 | Login on Mobile | Multi-Tenant Isolation |
| 4 | WebViews, Deep Links and IPC | GraphQL, gRPC and Webhooks |
| 5 | Reverse Engineering and Tampering | Errors, Logs and Data Exposure |
| Weekend | Hashing, Encryption and Signatures. Testing a Mobile App | Hashing, Encryption and Signatures. Dependencies and Supply Chain |

*Practice, mobile:* unpack your own app and list everything that you'd rather not see there. *Backend:* solve three tasks in Juice Shop and write the three lines for each.

**Week 4: the interview**

| Day | Topic |
| --- | --- |
| 1 | Secure Code Review |
| 2 | Find the Vulnerability: Server, or Mobile |
| 3 | The Secure Design Framework |
| 4 | Design Login for a Banking App |
| 5 | Threat Model Exercises, two of them with a clock |
| Weekend | Senior Security Questions. Behavioural Questions with STAR. Rapid-Fire Revision |

*Practice:* one review and one threat model with another person who interrupts you.

### Eight weeks

All 49 topics, about six a week, in the order of the track.

| Weeks | Sections | Build or try |
| --- | --- | --- |
| 1 and 2 | 00, 01, 02 | Threat model of your app, first labs |
| 3 and 4 | 03, 04 | Login, sessions and roles in your app, a test for each right |
| 5 and 6 | 05, 06, 07 | Limits and a webhook. Unpack your app |
| 7 | 08, 09 | A scanner in your pipeline, with a few rules that you chose |
| 8 | 10, 11 | Mock rounds, a README of what you found |

At the end you have one small project with a threat model, tests for access, and a page "What I found in my own code".

### One week

| Day | First half | Second half |
| --- | --- | --- |
| 1 | Rapid-Fire Revision, aloud | Mark five subjects from the advert |
| 2 | Object-Level Access. Injection | Their questions, aloud |
| 3 | Sessions and Tokens | OAuth and OpenID Connect |
| 4 | Threat Modelling | Three Threat Model Exercises, ten minutes each |
| 5 | Secure Code Review | Find the Vulnerability, six snippets |
| 6 | The Secure Design Framework, one case | Three true stories from your work |
| 7 | Recaps of your five subjects | Stop early |

### One day

1. Rapid-Fire Revision, once through. Write down what you missed (75 minutes).
2. Object-Level Access and Sessions and Tokens (60 minutes).
3. One subject from the advert that you missed (30 minutes).
4. Two Threat Model Exercises on paper: ten minutes each, then compare (45 minutes).
5. Two true stories and the formula below, spoken aloud (45 minutes).

> [!TIP]
> If you fall behind, drop topics and keep the practice. "I tried it on my own app, and it was open" is a sentence that people remember.

## One formula for any answer

Four steps fit almost every question in this field:

1. **At stake.** What does somebody lose if this fails?
2. **How it goes wrong.** The mechanism in one or two sentences.
3. **What stops it.** The repair at the right place, then a second layer.
4. **How I'd know.** The test that fails without the repair, and the signal in production.

Then stop talking. Step 4 is the one that most people leave out.

An example: *"What is broken object-level authorisation?"*

- **At stake:** "One user can read or change another user's data."
- **How:** "The API checks that I'm logged in and then loads invoice 1042 because I asked for it. Nobody compares the owner with me. I change the number and get a stranger's invoice."
- **What stops it:** "The query itself asks for the invoice of this customer. Random ids make guessing harder, but they aren't the repair."
- **How I'd know:** "A test in which user B asks for A's invoice and must get a 404, for every route with an id. In production, one account that gets many 404s."

For a design, turn it round: start with what must never happen, then draw. The Secure Design Framework explains it.

| Question | Weak | Senior |
| --- | --- | --- |
| How do you stop SQL injection? | "Validate the input" | "Parameters. Validation is a second layer, because `O'Brien` is a valid name" |
| Is JWT secure? | "Yes, it's signed" | "Signed isn't secret. And how do we end one early?" |
| Do you pin certificates? | "Always" | "Rarely. Here's what it costs when a key changes" |
| We found 900 issues | "Fix the critical ones" | "Which can be reached from outside, and by whom?" |

## Pitfalls and interview traps

> [!TRAP]
> **Naming attacks and not repairs.** "That's an IDOR" is half an answer. Say which line is missing, where it belongs, and which test keeps it there.

> [!TRAP]
> **Practice on real sites.** A story about a hole that you found by trying numbers on a stranger's site tells the interviewer that you act without permission. They'd give you access to everything they own.

> [!TRAP]
> **Reciting the OWASP list.** They know it. They want one entry in their product: where it would appear and what you'd do.

> [!TRAP]
> **Making everything critical.** If each finding is urgent, nobody can plan with you. Say what you'd leave open, for how long, and why that's acceptable.

> [!TRAP]
> **The clever attack first.** Candidates talk about timing attacks while the snippet has no permission check at all. Look for what's missing before you look for what's subtle.

## Interview questions

These open and close interviews. The technical ones are in the other topics.

### Q1. What does an application security engineer do?

I help the teams that build software to make it safe, and I try to do that early, when a change is cheap.

In practice it's four kinds of work. Before the code: threat models and design advice. During: secure components, reviews of risky changes, checks in the pipeline. After: reports from testers and researchers, and urgent fixes. And always: teaching, because one person can't read everything that forty developers write.

What I don't want to be is a gate at the end that says no. If I find the same mistake for the third time, my job is to remove the reason for it, for example with a function that can't be used wrongly.

The success isn't the number of findings. It's that a type of mistake stops appearing.

### Q2. What is the difference between application security, penetration testing and security operations?

They look at different moments. Application security works with the people who write the software, before and while it's built. Penetration testing checks the result from outside for a limited time, with permission, and delivers a report. Security operations watches the running company: laptops, networks, accounts, alerts. It reacts when something happens.

They need each other. A penetration test shows whether our habits work. Operations sees what is really attacked, and that tells us what to build better.

An example is a leaked API key. Operations notices strange calls and stops them. A tester might have found the key in the app. Application security asks why a key was in the app at all, and moves the call behind the server.

### Q3. Tell me about yourself. (You come from app or backend development.)

Two minutes: now, before, next. A sample to adapt, with only what's true for you:

"I'm a senior engineer. I've built apps and the APIs behind them for years, so I know how features are really made, under a deadline and with old code around. In my last teams I became the person who asked 'who else can call this?' in reviews. I moved tokens out of plain storage, I put a missing owner check into an export, and I answered the questions of our penetration testers.

I liked that part most, so I went deeper: threat modelling, OAuth, and a small app of my own that I attack and repair.

Now I'm looking for a role in which that's the main work."

Then I stop. They'll pick up the point that interests them.

### Q4. You have never had a security title. Why should we hire you for this?

"Because most of the work happens in code and with developers, and that's where I come from. I can read a pull request and see what it does. I can propose a repair that fits into the sprint, and I know why the shortcut was taken.

What I don't have is the long list of incidents that somebody from a security team has seen. So I've closed part of it on my own: I've modelled and tested my own project, and I can show you what I found.

In the first months I'd want to review together with someone experienced and compare our results. I'd also ask to read your last ten reports."

I name the gap myself. If they have to dig for it, it looks bigger than it is.

### Q5. How much programming does a security engineer need?

Enough to read any code in the company's main languages, and to write tools and repairs in one of them.

Reading comes first. I have to follow a value from the request to the database in code that I didn't write. Writing matters for three things: small checks in the pipeline, tests that prove a hole, and shared components such as a safe upload or a permission check.

If I can only report, each finding is work for somebody else. If I can open a pull request with the repair and a test, the discussion is shorter. And people take advice about code more easily from somebody who writes some.

### Q6. How do you stay up to date without reading security news all day?

I separate what changes weekly from what changes slowly. The mechanisms change slowly: injection, missing checks, trust in the wrong place. I learned those properly once.

For the weekly part I need a filter. First the things that we use: alerts for our dependencies, the security pages of our three or four main frameworks. Then one good summary a week. When something big happens, I read the original advisory and not the headline, and I ask two questions: do we use it, and can it be reached?

About once a month I take one public incident and go through it with a team: "Could this happen here?" That keeps me current and is the best training for others that I know.

### Q7. You're in a code review round and you can't find anything. What do you do?

I say what I've checked, and I go through it in a fixed order, so that silence becomes work they can see.

"I've followed the input into the query, and it uses parameters. Next I look at who may call this." Then the order is: where does data come in, who is the caller, may this caller touch this object, where does the data go, what happens on an error.

The most common hole is something that isn't there. So I ask for the missing line: no owner check, no limit, no expiry, no check of the result.

I also ask about the surroundings: "Is there a filter in front that checks the role?" In a real review I'd look it up.

If I still find nothing, I say so, and name what I'd test instead. An invented finding is worse than none.

### Q8. What is wrong with this portfolio entry?

```text
Security audit of a local furniture shop (2026)
- Scanned the live site, found 3 XSS and an open admin page
- Logged in with admin/admin to confirm the impact
- Screenshots of customer orders below
- Contacted the owner, no reply yet
```

There's no sign of permission. A scan of a live site can already be a problem. Logging in to the admin page is access that nobody allowed, and it probably breaks the law. "To confirm the impact" doesn't help.

Then it publishes personal data of customers and, in effect, instructions for a hole that may still be open.

As an interviewer I'd worry about judgement, and that weighs more than the skill. This person would have access to our systems.

The same skill can be shown safely. I'd take my own app or a practice application on my own machine, show one hole, the repair and the test. If I want real targets, I'd choose a public programme and stay inside its scope.

And this page should go offline today.

### Q9. Do you need a certificate for a security job?

It depends on the market more than on the work. In UK adverts for application security in late 2026, about one in five named CISSP. So most didn't. Consultancies and public bodies ask for one more often, because their customers do.

CISSP is broad and about managing security. Practical exams, such as OSWE or the Burp Suite one, show that you can find weaknesses in web applications. Neither shows that you can work with a product team.

If I had 100 hours, I'd first build something I can show: a small app with a threat model, tests for access and a short write-up. If the jobs that I want filter by certificate, I'd get that one afterwards.

### Q10. By chance you notice a security hole on a website that you use. What do you do?

I stop at the moment when I notice it. I don't try how far it goes, I don't look at other people's data, and I don't download anything as proof.

I write down what I did and when, in a few lines. Then I look for the right address: a `security.txt` file under `/.well-known/`, a page about reporting problems, a bug bounty programme. If there's nothing, I use the general contact and ask for the right person, without the details in the first mail.

I describe it so that they can repeat it, offer to answer questions, and ask for nothing in return. Asking for money for silence turns a favour into a threat.

I don't post it. If nobody answers, a national computer emergency team can often help to reach them.

If I've already seen personal data by accident, I say that honestly in the report and delete what's on my side.

### Q11. Who is responsible for security, the security team or the developers?

The team that builds a feature owns its risk, just as it owns its bugs. The security team makes that possible: it gives them safe parts, clear rules, checks that don't waste their time, and help with the hard cases.

If security owns everything, developers stop thinking about it, and the security team becomes a queue. If "everybody" owns it and nobody helps, nothing happens until the first incident.

So I split it by decision. Can the team decide this alone, for example the length of a session within our rules? Then it should. Does it affect other teams or customers beyond this product? Then security decides with them. Does somebody want to accept a serious risk? Then a person with the budget and the responsibility for the product signs, with an end date.

I test it with one question: when a report comes in on Friday, does the product team know what to do before I call?

### Q12. A company has one security engineer for 80 developers. How should that person spend a week?

Not on reading pull requests one by one. With 80 developers there may be a hundred or more each week, and the one that matters is easy to miss.

I'd give about half of the time to things that work for everybody: a shared login, a permission check that is hard to forget, defaults in the project template, a few pipeline rules that are nearly always right.

About a quarter goes to the riskiest changes, chosen by rule and not by luck: login, payments, permissions, files from users, new data about people. Teams tell me about these before they build, and we spend an hour on a drawing.

The rest is for what comes in: reports, questions, urgent updates. And I'd find one interested developer in each team and invest in them, because that's how one person becomes ten.

What I'd give up openly is a review of everything. I'd say so to management, so that nobody believes it happens.

### Q13. Do you have any questions for us?

Yes, and for a security role these three tell me the most:

- "When did security last stop or change a release, and how did that go?" If the answer is never, nobody asks. If it's every week, people are tired of it.
- "Who can accept a risk here, and can you show me what that looks like?" I want to hear a name and a date.
- "What happened with the last report from outside, from the first mail to the fix?" That's the whole process in one true example.

If there's time: "What did you try that didn't work?" and "Which part of the system would you like me to look at first?"

## Recap

- Labs teach finding. Interviews also ask for choosing, repairing and explaining.
- Read the duties, not the title. Expect code review, a threat model, web and API questions, and people questions.
- Test only what is yours, what the owner allowed in writing, or what a public programme lists as in scope.
- Keep practice systems on `127.0.0.1`.
- If you read one section, read Authorisation. Test your own app with two users.
- After each lab, write three lines: the missing line, the repair for all, the test.
- One formula: what's at stake, how it goes wrong, what stops it, how I'd know.
- In a review, look for what's missing. Say what you've checked, and rank what you found.
- Say your gap yourself, with a plan for it.
