---
title: Senior Security Questions
summary: "Judgement questions for security roles: a release with an open hole, risk that somebody signs for, 2,400 old findings, one security person for sixty developers, exceptions for the boss, and a no that makes things worse."
level: senior
tags: [application-security, leadership, risk, trade-offs, career]
checked: 2026-12-27
---

## Overview

A landlord portal wants a new function: tenants upload a photo of their ID card. The security review says no.

```text
3 March    Request: upload of ID documents in the portal
5 March    Security: "Rejected. Sensitive data, no concept."
26 March   Shared mailbox contracts@example.com: 340 photos
           of ID cards, 11 people with access, no end date
```

Nobody ignored the decision. The portal has no upload. But the contracts still needed a check of identity, so somebody wrote "please send it by e-mail". The review protected the portal and made the company less safe.

Most senior questions in security are about this gap: a technically correct answer, and people who still have to get their work done. The interviewer describes a situation. A release tomorrow with an open hole. A director who doesn't want a second factor. 2,400 findings in a list that nobody opens. There's rarely one right answer. They want to hear what you'd ask, what you'd do by default, who decides, and what would change your mind.

The Python track shows the general shape of such answers in Senior Engineering Questions. This page is about the ones where risk, trust and other people's deadlines meet.

> [!NOTE]
> The answers are in the first person so that you can say them aloud. All situations and numbers are invented. Put your own true cases in their place, and don't present one from here as your experience.

## How judgement questions work in security

### A no needs a yes next to it

The need behind a request doesn't disappear with your answer. So first find out what has to be achieved, then offer a way that you can support.

For the landlord: "Does somebody have to keep the ID, or only see it once?" If seeing is enough, an employee can check it at the appointment and tick a box. No picture exists. That's safer than the best upload, and cheaper.

| Request | Weak answer | Useful answer |
| --- | --- | --- |
| Upload of ID cards | "Not allowed" | "Do you need the picture or only the check?" |
| Admin rights for a contractor | "No" | "Which three actions? For how many days?" |
| Release with an open finding | "Blocked" | "Yes, with this function switched off" |

### Who decides?

You own the assessment. The person who is responsible for the product owns the risk. If you take that decision, you become the person that everybody goes around. If you hide the risk, they decide blind.

```mermaid
flowchart TD
  A["A finding or a request"] --> B{"Can we remove the need?"}
  B -->|yes| C["Do that"]
  B -->|no| D{"Can we fix it in time?"}
  D -->|yes| E["Fix it, add a test"]
  D -->|no| F{"Could others be hurt badly, or a law broken?"}
  F -->|yes| G["Stop, go one level up"]
  F -->|no| H["Reduce it now, owner signs, end date"]
```

The last question matters. Some risks don't belong to a product owner alone, because the damage hits people who were never asked, such as patients or tenants.

### Say what would change your mind

Interviewers push against every answer. Make it easy for both of you: say what you'd do, and name the two facts that would turn it round.

> "I'd release with the export switched off. I'd stop everything if the hole can be used without a login, or if we see signs that somebody already uses it."

The next question will probably be one of these two. Good: you've chosen where the talk continues.

> [!NOTE]
> **Coming from mobile or backend:** you know this from accessibility or performance. If somebody checks it once at the end, it's always too late and always in the way. If it's in the components, nobody talks about it. Security is the same work with higher stakes.

## In practice

### A risk on half a page

People can only sign for something that they understand. This fits on a phone screen:

```text
What can happen   A tenant can open the contract of another tenant
                  by changing a number in the address
Who can do it     Anybody with an account, about 9,000 people
Since when        Version 4.2, 11 February. No signs of use so far
Until it's fixed  Contract download is off. Support sends it on request
What it costs     About 30 requests a day for support
Fixed by          Thursday, owner: portal team
Decided by        Head of product, 14 February, until 21 February
```

The last line has a name and an end. Without an end, "accepted for now" becomes "forgotten". When the date passes, the question comes back by itself, in the calendar and not in somebody's memory.

### Is this scanner worth its noise?

A new code scanner reports something in 480 pull requests a month. Somebody has to look at each report. The arithmetic takes five lines:

```python
def month(reports, share_true, minutes=25):     # minutes to judge one report
    real = reports * share_true
    hours = reports * minutes / 60
    return (f"{reports} reports, {real:.0f} real, "
            f"{hours:.0f} hours, {hours / real:.1f} each")

print("all rules:", month(480, 0.05))
print("12 rules: ", month(40, 0.50))
```

```text
all rules: 480 reports, 24 real, 200 hours, 8.3 each
12 rules:  40 reports, 20 real, 17 hours, 0.8 each
```

With twelve well-chosen rules, the team misses 4 of the 24 real ones and saves 183 hours. It could spend twenty of these hours on a review of the riskiest change and probably find something that no rule can see.

Everything depends on the share of real reports. Get it by hand: take 50 reports, judge them with a developer, and count.

### Making something mandatory

You want every service to use the central permission check. If you make it a rule on Monday, half of the pipelines are red on Tuesday. This order works better:

```text
Week 1-2    Measure: 61 services, 22 use it. List by risk
Week 3-6    Easy: example, template, we open the first 10 changes
Week 7      Warn: the pipeline shows a note, nothing is blocked
Week 10     New services must use it
Week 16     All must. Exceptions have a name, a reason, an end date
```

Two things carry it. New services come first, so that the problem stops growing. And you hear about the hard cases during the warning weeks, not when they block a release.

## Pitfalls and interview traps

> [!TRAP]
> **The guard at the gate.** "Nothing goes out without my approval" sounds strong. The interviewer hears a queue, and a person who will be avoided.

> [!TRAP]
> **Fear as an argument.** "We'll be in the newspaper" works once. Bring who, how, how many people, and what the repair costs.

> [!TRAP]
> **Accepting a risk for others.** "The product owner accepted it" isn't enough if patient data is open. Some decisions belong higher up, and some aren't allowed at all.

> [!TRAP]
> **A number as the goal.** "Zero critical findings" is reached fastest by calling them something else. Choose numbers that get better only when the software does.

> [!TRAP]
> **The perfect programme.** A plan with forty measures shows that you've read a lot. Name the first two and what you'd leave out.

> [!SENIOR]
> Say what your proposal costs others. "It adds ten seconds to the login of 200 employees each morning, and I think that's worth it" is more convincing than "it's best practice". It shows that you've looked at it from the other side.

## Interview questions

### Q1. The release is tomorrow, and today you find that customers can open other customers' documents. What do you do?

I check first that it's true, with two test accounts. That takes minutes, and I don't want to stop a release because of a mistake of mine.

Then one question: is it only in the new version, or already live? If it's live, tomorrow's date isn't the topic any more. We close it today, and somebody looks at the logs.

If it's only new, I'd look for the smallest safe step. Can the document function be switched off, and everything else goes out? Usually yes. The repair itself is often small, because the owner is missing in a query. But I'd want a test for each route of this kind, and the evening before a release is a bad time to be fast.

So my proposal to the product owner: release tomorrow without documents, documents on Thursday with tests. I explain it in one sentence: "Every customer could read the contracts of the others."

If the function can't be switched off, I'd ask to move the release. This is a hole that anybody with an account can use, and the people hurt are our customers.

### Q2. A product owner says: "I accept the risk." What do you do with that?

I take it seriously, and I make sure that it's a real decision.

First I check whether they know what they accept. "The library is old" isn't a risk that anyone can judge. "Somebody without a login could stop the shop for a day" is.

Second, I ask if it's theirs to accept. The product owner can decide about the shop's own losses. If health data or other people's money is involved, it belongs to somebody higher, together with the data protection officer or legal. A legal duty can't be accepted away at all.

Third, I write three lines: what, who, until when. And I ask for something small that lowers it in the meantime: an alert, a limit, one function less.

Then I let go. If I return each week with the same point, I only show that I don't respect decisions. On the end date, I come back.

And I look at the pattern. One accepted risk is normal. If a team has accepted eleven, that's no longer eleven decisions. It's a team without time for repairs.

### Q3. You're the first security person in a company with 60 developers. What do you do in the first 90 days?

The first month, I listen and look for open doors. I talk to each team for an hour: "What would you break into if you wanted to hurt us?" They know it. At the same time I check a short list: who has admin rights, is there a second factor, what is reachable from the internet, are there keys in the repositories, do backups work, where do reports from outside arrive?

What I find there that's dangerous, we repair at once. These are usually small things.

The second month, I pick one kind of mistake that appears again and again and remove the cause. For example, a shared function for access checks. Developers should notice that I make something easier.

The third month, I set up what stays: a simple way to report, a rule about which changes need an early talk, three numbers that I show each month.

What I leave out openly: certificates, a large tool, a policy of forty pages. If a customer demands a certificate for a contract, that changes the order, and I'd ask about it in the first week.

### Q4. What is wrong with this security policy?

```text
1. All vulnerabilities must be fixed within 7 days.
2. Every pull request needs approval by the security team (1 person).
3. The build fails on every finding of the scanner.
4. Exceptions are not possible.
5. All developers complete a two-hour online training once a year.
```

Each line sounds strict. Together they produce a lot of quiet rule-breaking.

"All within 7 days" treats a hole in the public login like one in a test tool. The dangerous one should be closed in hours, and the other one can wait for the next update. Without that difference, teams either ignore the rule or do the easy ones first.

One person can't approve each change of the whole company. They'll wave things through, or they become the slowest part.

If the build fails on every finding, false alarms included, developers learn to switch rules off.

"No exceptions" means that exceptions happen and nobody writes them down. I'd make exceptions easy to ask for, each with an owner and an end date.

The training doesn't hurt, but it changes little. An hour on a real finding from our own code works better.

I'd rewrite it as: deadlines by reachability and harm, review for named types of change, a small set of blocking rules, exceptions with a date.

### Q5. You inherit a list of 2,400 open findings. How do you start?

Not at the top. First I want to know what the list is. Often one outdated base image appears in 80 services, and that's 80 lines with one repair. I group by cause, and 2,400 becomes maybe 150.

Then I sort with three questions. Can it be reached from outside? Is it known to be used by attackers, for example listed in CISA's public KEV catalogue? What lies behind it: customer data, money, or a test page? The first group is what's true for all three. That's usually a few dozen, and those get an owner and a date this week.

The second step is to stop the growth. New findings of the serious kind don't get merged. Otherwise I'm emptying a bath while the tap is open.

For the large rest, I'd be honest. Most of it disappears with regular updates, so I'd invest in making these updates automatic. Findings that are old, unreachable and harmless I'd close with a written reason. A list that nobody can finish is a list that nobody reads.

I'd tell management at the start that the number may go up before it falls, because we'll look more closely.

### Q6. How do you measure whether security is getting better?

I avoid counting findings. If we look harder, the number rises, and it falls when we look away.

I'd take a few numbers that are difficult to fake. The time from "we know about it" to "it's fixed in production", for things that can be reached from outside, and I look at the slow ones, not at the average. The share of services that use the safe standard components for login, permissions and secrets. And repeats: how often does a kind of mistake come back that we thought we'd dealt with?

Then I add something that tests us. An exercise twice a year: a key has leaked, go. How long until it's changed? That gives a number too, and it finds things that no dashboard shows.

I'd also ask who found our serious problems: ourselves, a tester whom we paid, or a stranger. If the share that we find ourselves grows, we're improving.

For the board, I pick three and explain them in one sentence each. And I say what we can't measure: the attack that nobody has noticed.

### Q7. The same kind of hole has appeared for the third time this year. What do you do?

After the third time I stop talking about attention. Different good people made the same mistake, so the system invites it.

I put the three cases next to each other. Let's say it's always a missing customer check in an export. Then I ask what the author would have had to know. If the answer is "that you must call this function by hand each time", I've found the cause.

Then I choose the strongest repair that we can afford. Best is that it can't be done wrongly: the data layer always adds the customer, or the database hides foreign rows. Next best is that the pipeline notices: a test that calls every route as a stranger. A rule for the scanner comes third. A page in the wiki is the weakest.

And I search for the fourth case now. If it happened three times, it's probably somewhere else too.

I'd present it without names: "We've paid for this mistake three times, about nine days of work. The change costs six." That's easy to approve.

### Q8. Should we build our own login or buy one?

Buy, or take a well-known open source product. A login looks like two text fields. Then come recovery, second factors, passkeys, company customers with their own identity system, blocked accounts, attacks with stolen passwords. That's a product, and it's never finished.

The honest price of buying is dependence. If the provider is down, nobody can log in. Prices often grow with the number of users, and moving away is hard. So I'd clarify three things before I sign: can we export the users with their password hashes, can we use our own domain, so that addresses and passkeys stay ours, and what does it cost with ten times the users?

I'd build it myself if login is part of what we sell, or if a rule says that this data can't leave our systems, and then I'd run an existing product instead of writing one.

What stays with us in every case is authorisation. The provider knows that it's Ana. Only we know which invoices she may see. Many teams buy the first part and believe that they have the second.

### Q9. Developers use AI agents, and the number of pull requests has doubled. The security team hasn't grown. What do you change?

Reading twice as much isn't the answer. I'd shift the effort from the change to the surroundings.

First, the safe way has to be the one that agents and people find by themselves: templates, ready components, and clear rules in the repository. An agent copies what's there. If the code around it checks the owner everywhere, the new code often does so too. If it doesn't, the mistake spreads quickly.

Second, more tests that don't care who wrote the code: access tests with two users for each route, a few precise scanner rules, a check for new packages, because an agent can suggest a package that is unknown or doesn't exist.

Third, people look where it matters. Changes to login, permissions, payments and the pipeline itself need a human who knows this part, and the author has to be able to explain the change.

I'd also limit the agents: their own accounts, few rights, no production secrets.

And I'd measure. If the share of serious findings per change rises, we slow down in that area. If not, I have no reason to complain about the speed.

### Q10. The CEO wants an exception from the second factor, because it's annoying. What do you say?

I'd ask what exactly is annoying. Often it's something that we can repair: a code six times a day, a phone that is in the car, an old app. With a passkey or a security key, the login is usually faster than with a password and a code. Then the exception isn't needed.

If it still is, I explain why this account in particular matters. A message from the CEO's mailbox, "please pay this today", is followed. The account opens many doors, and the name is on our website.

I'd bring the solution with me: two security keys, set up in ten minutes, one for the desk and one for the travel bag, and I'd do it personally.

If the answer remains no, I don't argue in the corridor. It's a risk for the company like any other, so it gets written down and goes to whoever oversees that, perhaps the board or the auditor. I say so openly and kindly.

It also has an effect on others. If the boss uses it, nobody else asks for an exception. That's the argument that usually works.

### Q11. Marketing wants to add an SDK to the app that "only counts installs". How do you decide?

I look at what it can do, not at what the brochure says. Code from an SDK runs with all the rights of our app. It can read what our app reads, including the screen with the invoices.

So I'd ask: which data does it collect, where does it go, what happens if its server is down, how often is it updated, who is behind it? Then I'd put it into a test build and watch the traffic for an hour. That often tells me more than a questionnaire, though the vendor may change the behaviour later from its server.

I also ask what they want to know. "How many installs come from which campaign" can often be answered with what the stores and our own server already have. Then we don't need it.

If we take it: only the parts we need, automatic collection off, started after consent, a fixed version, and an owner in marketing who confirms once a year that it's still used.

The legal side belongs to it: consent, the privacy details in the stores, a contract with the vendor. I'd mention that on the first day, because marketing often doesn't expect it.

### Q12. Sales has a large customer, and the questionnaire asks: "Is all customer data encrypted?" It isn't completely true. Sales wants to tick yes. What do you do?

I don't tick it, and I don't leave sales alone with the problem either.

First I look at what's true. Perhaps the database and the traffic are encrypted, and one old export folder isn't. Then we have a better sentence than yes or no: "Data is encrypted in transit and at rest in all production databases. One internal export store will follow by 30 June. Access to it is limited to four people."

Most customers who ask such questions can live with that. They have gaps themselves. What they can't live with is finding out later. The questionnaire often becomes part of the contract, and then a wrong tick is a serious legal problem for the company, and perhaps for the person who signed.

At the same time I'd see if we can close the gap before the signature. A large contract is the best reason for such work that I'll ever get.

If somebody insists on the wrong answer, I say clearly that I won't confirm it, and I bring in legal. That isn't a matter of style on which I'd give in.

### Q13. When is less security the right decision?

When the protection costs more than it saves, and I can say what I'm giving up.

An example is certificate pinning. In a simple news app, I'd leave it out. The gain is small, and a mistake with a key change can lock out every user until they install an update. That's my default for most apps. If a contract or a regulator demands pins, I'd use our own keys, a backup key and an expiry date.

Another one is a session that ends after ten minutes in a shopping app. People choose weak passwords because they type them all the time, or they leave. A longer session with a fresh check before a payment is safer in the end, and more pleasant.

And sometimes the right decision is not now. A start-up with three weeks of money doesn't need a permission engine. It needs a second factor, updates, backups and no keys in the code.

I check myself with two questions: who carries the damage if I'm wrong, and can we add it later? If the damage falls on users who can't choose, or if it can't be added afterwards, I don't save there.

### Q14. You find a serious hole in another team's service. They say it's not a problem. What do you do?

I assume first that they know something that I don't. "Show me what I'm missing" is an honest question. Maybe there's a check in the gateway.

If I'm still sure, I replace opinions with a demonstration. With their permission, in the test environment, with test accounts: here's user A, here's A's document in the hands of user B. Five minutes, together at one screen. Most arguments end there, and nobody has lost face.

If they see it and still don't want to act, it's usually about time. Then I offer help: I write the test, or I open the change. And I ask for something quick, such as switching off the one route.

If it's serious and nothing moves, I go to the person who is responsible for both of us, and I tell the team before I do it. I bring the facts and not a complaint: what can happen, to how many people, what the repair costs.

I wouldn't go straight to the boss, and I wouldn't let it rest because I want to be liked. If it goes wrong later, "I mentioned it once in March" helps no customer.

## Problem solving

### Problem 1: Two engineers, one week

A clinic portal, 40,000 patients. You have two engineers for five days. The list:

1. Every logged-in patient can open other patients' lab results by changing a number.
2. The admin page is reachable from the internet, with password only. Nine people use it.
3. A library with CVSS 9.8 in a tool that runs only on the build server.
4. Passwords are stored as SHA-256 with a salt.
5. There's no `Content-Security-Policy` header. No XSS is known.
6. The error page shows the version of the web server.

What do you do, in which order, and what do you leave open?

#### Solution

**Item 1, now, and it isn't a normal ticket.** Health data of all patients is open to anybody with an account. Switch the lab results off today if the repair takes longer than hours. At the same time, two other things start: a look at the logs (which accounts opened many results?), and a call to the person responsible for data protection. It may have to be reported. In the EU, the 72 hours run from the moment when we're reasonably certain that personal data was exposed.

The repair is one condition. The work is in the test: every route with an id, called by a stranger. Plan two days for one engineer.

**Item 2, on the first day, by the other engineer.** Limit the page to the company network or put it behind the company login with a second factor. Half a day. Nine accounts with one stolen password could give away everything that item 1 gives, and more.

**Item 4, days two to four.** Move to argon2id. Nobody has to choose a new password: wrap the old hashes at once, so that the database holds only argon2id over SHA-256, and store a clean hash when somebody logs in. It matters if the database is ever stolen. Until then, nobody can use it.

**Item 3, planned, with a short check first.** Does the build server process anything from outside, such as pull requests from strangers? Who can reach it? If it's really closed, the update comes with the next normal round. A high score alone doesn't move it up.

**Item 5, start with reporting only.** Turn the header on in report mode on Friday. It breaks nothing and shows what would break. The full version is a job for next month.

**Item 6, leave it.** One line in the configuration if somebody is there anyway. It isn't worth a discussion.

**What to say aloud:** "After this week, strangers can't read results, and the admin page is closed. Still open: the build tool until its update, the script policy, the version number. I'd like a signature for that until the end of the month."

### Problem 2: "Are we secure?"

You're in a lift with a board member, or in a call where somebody has exactly 60 seconds for you. The question is: "So, are we secure?" Prepare a spoken answer.

#### Solution

"Nobody can answer that with yes. What I can tell you is where we stand.

The three things that would hurt us most are a leak of customer data, a stop of the shop, and somebody who pays out money in our name. For the first, we've closed the largest gap this spring. For the second, we've practised a restore, and it takes four hours. The third worries me most: two people can still change bank details without a second pair of eyes. The repair is planned for May.

If something happens, we'll notice most things within a day. I'd like to get to an hour, and that costs one more person.

I can send you a page with that."

**Why it works:** it begins with the business and not with technology. It names one success, one worry and one wish with a price. It ends with an offer and not with a request.

**What to leave out:** the number of blocked attacks. It sounds impressive, it's in the millions for everybody, and it says nothing.

Each sentence has to be true. If you've never practised a restore, the honest version is "I don't know how long it takes, and that's what we'll find out this month".

## Recap

- A no without another way moves the risk to a place where nobody looks.
- You own the assessment. The person responsible for the product owns the risk. Some risks belong higher up.
- An accepted risk has three lines: what, who, until when.
- Group findings by cause, then ask: reachable, used by attackers, what's behind it?
- After the third time, change the system and not the people.
- Count the time to repair, repeats and the use of safe components. Don't count findings.
- Work out what a tool costs in hours before you make it block.
- Make things mandatory in steps: measure, make it easy, warn, new services first, then all.
- Name what you'd leave open, and never tick a yes that isn't true.
