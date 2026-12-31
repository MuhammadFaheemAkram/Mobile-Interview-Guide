---
title: Senior DevOps Questions
summary: "Judgement questions for infrastructure roles: build, buy or run it yourself, unfinished migrations, risk in words a manager can use, change freezes, one-person knowledge, AI agents with production rights, and trust without a long on-call history."
level: senior
tags: [devops, leadership, trade-offs, migration, risk, career]
checked: 2026-12-27
---

## Overview

A proposal lands in the team's folder, with a table that everybody likes:

```text
Run our own message broker

Managed service today          2,900 $ a month
Three servers of our own         610 $ a month
Saving                        27,480 $ a year
```

The numbers are right. A line is missing: who upgrades it, who is woken when a disk is full, who tests the restore? With 24 hours of work a month at 90 dollars, 130 of the 2,290 dollars are left. One bad month eats the year.

Most senior questions in this field have such a missing line. The technical part is correct, and the decision is still wrong, because somebody has to live with it at night, for years.

In this round there's no terminal. The interviewer describes a situation: a stuck migration, a manager who wants "never again", a colleague who holds all the knowledge. They want to hear what you'd ask, what you'd do by default, and what would change your mind. The Python track has the general shape of such answers in Senior Engineering Questions. Here it's about running things.

> [!NOTE]
> The answers are written in the first person so that you can say them aloud. The situations and numbers are invented. Put your own true cases in their place, and don't present one from this page as your experience.

## How judgement questions work here

### Four bills for every decision

Before you choose, say what each option costs in four currencies:

| Bill | The question |
| --- | --- |
| Money | What does it cost each month, now and at three times the size? |
| Hours | Who works on it in a normal month? |
| Night | What breaks at 3 am, and who can repair it? |
| Exit | How long does it take to get rid of it? |

Most proposals fill in the first line only. If you do the other three in the interview, aloud, you have already given most of a senior answer.

### Default first, then the limits

"It depends" is true and useless. Give the default, then the two facts that would change it:

> "I'd buy it. I'd run it myself if the price grows faster than our income, or if the data isn't allowed to leave our network."

Now the interviewer can push on one of the two. That's what the round is for.

### From a wish to a decision

```mermaid
flowchart TD
  A["Somebody wants a new tool or a big change"] --> B{"Which pain goes away?"}
  B -->|nobody knows| X["Find that out first"]
  B -->|clear| C["Fill in the four bills"]
  C --> D{"Can we undo it in a week?"}
  D -->|yes| E["Try it small, with an end date"]
  D -->|no| F["Write it down, ask those who will run it"]
  F --> G["Decide, and name what would reopen it"]
```

The question in the middle decides how much time the decision deserves. A linter can be thrown away tomorrow. A network plan, an identity provider or a database engine stays for years.

> [!NOTE]
> **Coming from mobile or backend:** you have done this with an SDK. It was free, it took a day to add, and two years later it was in 60 files. Infrastructure is the same with one difference: it also has to be awake when nobody uses it.

## In practice

### The missing line, calculated

```python
HOUR = 90                                   # cost of one engineer hour, dollars

def compare(managed, servers, hours, setup_hours):
    saving = managed - servers - hours * HOUR
    if saving <= 0:
        return f"{saving:,} a month: never pays back"
    return f"{saving:,} a month, pays back in {setup_hours * HOUR / saving:.1f} months"

# upgrades 9, alerts and disks 8, restore tests 3, capacity 4 = 24 hours
print("today:", compare(2_900, 610, 24, setup_hours=120))
print("ten times:", compare(29_000, 6_100, 45, setup_hours=300))
print("bad months:", compare(2_900, 610, 24 + 16, setup_hours=120))
```

```text
today: 130 a month, pays back in 83.1 months
ten times: 18,850 a month, pays back in 1.4 months
bad months: -1,310 a month: never pays back
```

The same proposal is wrong today and right at ten times the size. So the useful answer isn't "no". It's "not below about 10,000 dollars a month, and then we look again".

The hours are the weakest number. Say so, and say how you'd check them: ask a team that runs the thing, or count your own hours for the last system you run.

### A migration on half a page

Big moves fail at the end, not at the start. A plan that names the end looks like this:

```text
Move:        42 services from the old deploy server to the shared pipeline
Why:         the old server gets no security updates after June
Done means:  the old server is switched off, not "everybody could move"
Order:       2 friendly teams, then the 20 easy ones, then the hard ones
Stop if:     a move takes a team more than two days on average
Help:        we open the pull request, the team reviews and merges it
From 1 March no new services on the old server
From 1 May   old server read only, exceptions need a name and a date
Owner:       one person. Progress: one number, every Friday
```

Two lines carry it. "Done means" stops you from celebrating too early. The date for "no new services" stops the work from growing while you do it.

### A risk that a manager can weigh

Technical people often write "the cluster is outdated". A person with a budget can't do anything with that. The same thing as a choice:

```text
What can happen   A known hole in the old version is used, or an upgrade
                  under pressure stops the shop for some hours
How likely        No updates since October. More likely every month
What it costs     About 9,000 $ for each hour in which nobody can order
What we ask for   Two engineers for three weeks, before March
If not            We accept it until June. Then somebody signs for it again
```

The last line matters most. It isn't a threat. It makes the "no" a decision with an owner and an end, and not something that everybody forgets.

## Pitfalls and interview traps

> [!TRAP]
> **The tool as the answer.** "I'd introduce Vault, Argo CD and Backstage." The question was about a team that waits nine days for a database. Start with the wait, then maybe name a tool.

> [!TRAP]
> **Forgetting your own hours.** "Open source, so it's free" is the most expensive sentence in operations. Add the upgrades, the alerts and the person who has to learn it.

> [!TRAP]
> **The hero.** Stories in which you alone saved everything at night make an interviewer nervous. They ask themselves what happened before, and what happens when you're on holiday.

> [!TRAP]
> **No as a wall.** "Security doesn't allow that" ends the talk, and people build their own way round you. Say what you'd need to be able to say yes.

> [!TRAP]
> **Always choosing the safest option.** Zero risk means no releases. A senior person names the risk that they accept, for how long, and who agreed to it.

> [!SENIOR]
> Name the thing you would **stop**. Each new system needs hours that somebody spends on something else today. "I'd do it, and for that we stop maintaining our own runner images" shows that you have run a team with limits.

## Interview questions

### Q1. Build it, buy it, or run an open source tool yourselves: how do you decide?

My default is to buy or use a managed service for everything that isn't our product. My reason is attention, not comfort. Each system that we run ourselves needs upgrades, alerts and people who know it.

I compare the full cost: the invoice against servers **plus** hours, now and at three times the size. I also ask how we'd get out again. A service with a standard protocol, such as Postgres or Kafka, is easier to leave. One with its own language isn't.

I run open source myself if the price grows much faster than our business, if the rules for our data demand it, or if we already have people who know it well.

I build only when it makes us different from others, or when the need is so small that 200 lines solve it. And even then I write down who owns it in two years.

### Q2. A migration has been 80% done for a year. Both systems run. What do you do?

First I'd find out why it stopped. The last 20% are usually the hard cases, or services without an owner, or the team that did the work was moved to the next topic at 80%.

The price of today's state helps to get attention: two systems to patch, two sets of knowledge, double invoices, and each new colleague has to learn both.

Then I sort the rest into three groups. Some can simply be deleted, and that's often more than people think. Some move with a day of help from us. A few are really hard, and for these there are two honest options: pay for a proper solution, or keep the old system for them on purpose, small, with an owner and a date.

I'd stop new things on the old system today. And I'd set an end date with the person who pays for both.

If we decide that the new system was the wrong choice, going back is an option too. What I don't accept is a third year in the middle.

### Q3. You take over production. The only person who knew it left last Friday. There are no documents. What do you do in the first two weeks?

First I make sure we don't lose anything. Is there a backup, and does a restore work? Which accounts, keys, domains and certificates were in that person's name, and what expires soon? The payment card of the DNS provider is a classic.

Then I need eyes. A check from outside for the three things that customers use, and an alert that reaches somebody.

I don't change anything that works in the first days, unless it's a security hole. I read: processes, scheduled jobs, network rules, the bill. The bill is the most honest list of what exists.

I also call that person, if we parted well, and pay for a few hours if needed.

Each thing I find goes into a page, and each manual step becomes code when I touch it anyway. After two weeks I give a list to my manager: what we know, what we don't, the three biggest dangers and what they'd cost to fix.

### Q4. After an outage, the CEO says: "This must never happen again." How do you answer?

I don't promise it, and I don't lecture about 100% either. The wish behind it is fair: they had to call customers and felt helpless.

So I'd say: "For this exact cause, we've put in a limit, and I'll show you the test on Thursday. Something else will fail one day. What I can influence is how often, how long, and whether customers hear it from us first."

Then I show a choice with prices. For little money we can halve the time to recover: better alerts, a practised rollback. For much more, we can survive the loss of a whole zone or region. I say which one I'd take and what we'd do later because of it.

I'd also suggest one number that we look at together each month, for example the minutes in which customers couldn't order.

After that, the sentence changes from "never" to "how much is it worth to us", and that's a decision a CEO can make.

### Q5. Should we freeze all changes before the biggest sales week of the year?

A short freeze for risky changes, yes. A long freeze for everything, no.

The reason for it is real. Many outages begin with a change, and in that week an outage costs the most. But a freeze of a month makes the changes pile up, and the first release afterwards contains 200 of them. That one is the most dangerous of the year.

So I'd sort by risk. No database migrations, no network or cluster changes, no upgrades for about ten days. Small changes behind a flag, with a canary and a rollback that we have tested, can continue, with a second person watching. Urgent security fixes always go.

I also use the time before: a load test, a check of limits and certificates, a list of what we can switch off under load.

If the team says "we can only be safe with a freeze", I hear that our releases aren't safe enough. That's the thing to work on in January.

### Q6. All infrastructure work goes through one colleague, who is excellent and likes it that way. What do you do?

I see two problems: the company depends on one person, and this person can never have a quiet holiday. I'd start with the second one, because we can agree on it.

I'd talk to them alone. Often there's a reason: earlier, others broke things, or the knowledge is what they feel valued for. If my first sentence is "you're a risk", I've lost them.

Then I change how the work flows. A second person does each task, and the expert reviews. Changes go through pull requests and not through one laptop. We rotate on-call, with the expert as backup. And I plan two weeks in which they really aren't available, so that we see what is missing while they can still be reached.

I'd give them a new kind of credit: for what others can now do. Teaching must count in their review as much as repairs do.

If somebody blocks this on purpose, for months, then it's a talk about their role, together with their manager.

### Q7. What is wrong with this proposal?

```text
Title:    Replace our CI system
Reason:   The current one is slow and old. Everybody hates it.
Plan:     Two engineers build the new system in Q1.
          All 60 teams move in Q2. Old system off on 30 June.
Cost:     Licence 1,800 $ a month
Success:  All teams are on the new system
```

It has no problem that somebody could check. "Slow and old" could mean ten different things. If the time is lost in slow tests, the new system will be just as slow. I'd want a number: from push to result, and where the minutes go.

The cost has only the licence. 60 teams moving is the large part. With three days for each team, that's 180 days of work, and those teams don't know about it yet.

The plan has no pilot and no way back. All 60 teams move in one quarter, with one end date and no margin.

And success is defined as "we moved". Then we could reach it and be worse off. I'd write "median time to a result is under ten minutes, and the number of failed runs without a code error is halved".

What I like is the end date for the old system. I'd propose to measure for two weeks, fix the worst cause in the current system, and then try the new one with two teams.

### Q8. Would you let an AI agent change production?

Step by step, and by the kind of action, not by how good it sounds.

Reading is where I'd start: collect logs, compare the minute of the first error with the list of changes, write a summary for the person on call. That's useful, and a mistake costs little. It still needs its own read-only role, because logs can contain private data, and because text in a log can try to give it instructions.

Next, it may **propose** changes as a pull request, and it goes through the same checks as everybody.

Acting alone I'd allow for a short list of steps that are safe and can be undone, such as restarting one copy or going back to the last version, with limits: one at a time, at most a few each hour, everything in the log. Those limits must be in the rights of its role and in the pipeline, not in the prompt.

Deleting data, changing rights and touching the network stay with people. And I'd measure it like a new colleague: how many proposals were right?

### Q9. How do you explain a technical risk to somebody who decides about money?

I translate it into three things: what can happen to the business, how likely it is, and what it costs to make it smaller. No version numbers.

Not "our Kubernetes version has no support", but: "If a security hole is found, we can't close it. We'd have to do three weeks of work in three days, probably with an outage of some hours. An hour costs us about 9,000 dollars."

I use ranges and say how sure I am. If I make everything red, nothing is red. So I bring the three biggest risks and say which one I'd accept.

And I offer a choice, not an alarm: "Two people for three weeks now, or we accept it until June and look again." If the answer is no, that's fine. I write down who decided and until when.

It helps to bring good news with the same numbers, for example that the last investment shortened outages. Then people trust the next request.

### Q10. An operating system image loses support in five months. 35 services in nine teams use it, and none of those teams reports to you. How do you get it done?

I make it small for them. My team builds the new image, moves two services of our own, and writes down what broke. Then we open the pull requests for the other teams. They only have to test and merge. That's worth more than any reminder.

I make it visible. One list with 35 lines, owner and state, updated by a script. I talk to each team lead once: "This is what it means for you, about half a day. Which two weeks suit you?" A date that people choose themselves is usually kept.

I get one sentence of support from above at the start: that this has a place in the plan of each team, because of security.

I begin with the easy ones to get speed, but I look at the hardest ones in the first month. The service with the old driver is the one that decides the end date.

For the last two or three, I agree on an exception with a date, an owner and extra protection around it.

### Q11. A vendor doubles the price, and the contract ends in 90 days. What do you do?

I open two tracks on the first day.

The first is to talk. I ask what caused the increase, and what we get for a longer term or a smaller package. I look at what we really use. Often a third of the seats or the data isn't needed. A vendor is more flexible if they see that we could leave, so the second track has to be real.

The second is the way out. I list what depends on it, and how we'd get our data out. Then I calculate the move: hours, risk, and what would wait because of it. 90 days are short for a system that every team uses. If a move takes six months, I say that openly and negotiate for one more year instead of two.

Then the comparison goes to the person with the budget, with my advice. Staying at the higher price can be right. If the move costs 200 days of work to save 30,000 dollars a year, I'd pay.

Afterwards, I'd put the end dates of all contracts in one calendar, with a reminder six months before.

### Q12. Half of your platform team leaves within a month. What do you stop doing?

I decide it in the first week, and I say it openly. If we try to do everything with half the people, we lose the rest of them too.

What stays: production runs, security fixes, backups, on-call. For on-call I check at once if the rota is still possible. With three people it isn't, so I need help from the product teams or a smaller promise at night.

What stops: new features of the platform, special wishes of single teams, big migrations that haven't started. Migrations that are nearly done I'd finish, because a half-finished one costs the most.

What gets simpler: a tool that we run ourselves could go to a managed service, even if the bill rises. Hours are what we lack now, not dollars.

Before the people go, I use their last weeks for handover by doing. The person who stays does the task, the one who leaves watches.

And I ask why they left. If it was the nights, hiring alone won't solve it.

### Q13. You have to run a system that you advised against. How do you deal with it?

I had my chance to argue, and I hope I used it well: with numbers, before the decision, in writing. After that it's our decision, and I work for its success. If I say "I told you so" at the first problem, nobody will ask for my view again.

I turn my doubts into something useful. If I feared that upgrades will hurt, I plan the first upgrade early. If I feared the cost, I put a budget alert on it. And I'd ask for one thing at the start: that we write down what would make us look at it again, for example more than two outages in a quarter or more than 5,000 dollars a month.

Then either I was wrong, which happens and teaches me something, or we have facts, and the second talk is short.

There's a limit. If it's unsafe for people's data or against the law, I don't "disagree and commit". I say clearly that I won't run it like that, and I take it to the person who is responsible for it.

### Q14. You have never been on call for a large production system. Why should we trust you with ours?

This is an invented sample. Keep only the parts that are true for you:

"You shouldn't trust me alone with it in the first weeks. Here's what I bring. I've been responsible for releases to a lot of phones, where I couldn't take a version back. So I'm careful with changes: small steps, a flag, a number to watch, a way back. I've led through bad releases, with support and management waiting for answers.

What I've learned on my own is the server side. I run a few small services with containers, a pipeline and alerts, and I've broken and restored them on purpose. That's practice, and I don't sell it as more.

What I haven't had is a large system with real traffic at 3 am. I'd close that gap this way: I go through your last ten postmortems, I shadow on-call from the second week, and I take my first shift with an experienced person behind me. When would you say that somebody is ready for that here?"

It names the gap before they have to dig for it, and it ends with a plan and a question.

## Problem solving

### Problem 1: Admin on day one

You start as the senior DevOps engineer of a company with 40 people. On your first morning you get full rights for everything. You notice:

1. The production database accepts connections from the whole internet. The password is long.
2. Nobody has tried a restore since the start of the company.
3. Five people who left are still administrators in the cloud account.
4. The pipeline takes 35 minutes.
5. The team lead asks you to "set up Kubernetes, so that we're modern".

In which order do you act, and what do you say to the team lead?

#### Solution

**Before anything else, a fresh backup.** Check that backups exist and take a snapshot now. It costs minutes, and everything after it is less dangerous.

**3 next, the same day, but not alone.** Ask for a list of who left, let somebody from the company confirm it, and block those accounts. Don't delete them yet. A key of such a person may run a nightly job. If something breaks, you can switch it on again.

**1 on the same day or the next.** But ask before you close it: who connects from outside? Look at the open connections for a day. Perhaps an accounting tool does. Then limit the access to the known addresses. Closing it blindly could be your first outage.

**2 in the first week.** A snapshot that nobody has restored is only a hope. Restore the last backup into a separate database, measure the time, count rows in two tables. If it doesn't work, this moves to the top of the list. Lost data is the one damage that you can't repair later.

**4 in the first month.** It's a daily pain for everybody. It's also a good way to win trust, because people feel the result.

**5 with a question.** "What should be better afterwards?" The answer may be "deploys fail" or "we want to hire people". Then say: "Let me first make sure that we can't lose our data. In four weeks I'll bring you a proposal with costs." That's a clear order and not a no.

And reduce your own rights as well: a normal account for daily work, and the full one only when it's needed.

### Problem 2: The 90-second answer

"We have twelve services on two servers with Docker Compose. It works. Our investor asks when we'll move to Kubernetes." Prepare a spoken answer: default, reason, limits, next step.

#### Solution

"I wouldn't move because of the question. Twelve services that work on two servers aren't a technical problem.

I'd look at what could hurt us today. If one of the two servers dies, how long are we down? Can we deploy at noon without anybody noticing? Can we rebuild a server from code? If those answers are bad, I'd fix them first, and a managed container service would solve most of it, with little to run.

Kubernetes becomes interesting with several teams that need to work independently, with needs such as special scheduling, or when customers want to install our product themselves. Someone must then have time for upgrades several times a year.

To the investor I'd say: 'We can lose a server without customers noticing from March on. We look at Kubernetes again when we have three teams.' That's what they really want to know: whether we can grow."

The investor's question was about growth, not about a tool. Finding the question behind the question is the senior part of this answer.

## Recap

- Each decision has four bills: money, hours, night and exit. Most proposals show only the first.
- Give a default, then the two facts that would change your mind.
- "Not at this size" is often better than "no". Name the size.
- A migration is done when the old system is off. Stop new things on it on the first day.
- Turn a risk into a choice: what can happen, how likely, what it costs, who accepts it and until when.
- Freeze the risky changes for a short time, not everything for a month.
- Share knowledge by letting the second person do the work.
- For other teams, do the work up to the pull request and let them choose the date.
- Give an AI agent rights like a new colleague: read, propose, then a few steps that can be undone.
- About your gaps: say them first, keep practice and production apart, bring a plan.
