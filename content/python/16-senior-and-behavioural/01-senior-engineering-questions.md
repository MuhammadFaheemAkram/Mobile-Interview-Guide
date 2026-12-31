---
title: Senior Engineering Questions
summary: "How to answer judgement questions on frameworks, async, refactoring, estimates, incidents and mentoring, and how to talk honestly about a move from mobile to backend."
level: senior
tags: [python, leadership, architecture, mentoring, career]
checked: 2026-12-23
---

## Overview

At senior level, one round is not about code. It is about **judgement**: how you choose between two reasonable options, how you handle a bad day in production, and how you make other people better.

The questions sound open: "FastAPI or Django?", "When do you refactor?", "How do you estimate?". There is no single correct answer. But there are weak ones: only an opinion, only a process, or only a tool name.

If you come from mobile, this round is good news. Most of what it tests is **not** about Python. You have already led decisions, releases and people. You need backend examples and an honest story about the move.

> [!NOTE]
> The answers below show structure and reasoning in the first person, so you can say them out loud. The scenarios are invented. Replace them with your own true examples, and never claim one of these as your experience.

## How judgement questions work

### The shape of a good answer

Five short steps work for almost every question on this page:

1. **It depends on X.** Name the one or two facts that decide it.
2. **My default.** Say what you would do in the normal case.
3. **Why.** Give the reason in terms of users, team or cost.
4. **When I would change my mind.** This is the part most people forget.
5. **Example.** One short, real case with a result.

"It depends" alone is a weak answer. "It depends on whether we have an admin back office, and here is how" is a strong one.

### What the interviewer writes down

| They look for | Strong sign | Weak sign |
| --- | --- | --- |
| Judgement | Options, criteria, a clear choice | "We always use X" |
| Cost thinking | Talks about running and maintaining it | Only about building it |
| Risk | Small steps, a way back | One big switch |
| People | Makes others able to decide | Everything goes through you |
| Honesty | "I don't know, I would check" | Bluffing on details |

### Reversible or not

Not every decision needs a meeting. Ask how expensive it is to undo:

```mermaid
flowchart TD
  A["A decision to make"] --> B{"Cheap to undo?"}
  B -->|yes| C["Owner decides in the pull request"]
  B -->|no| D{"Affects other teams?"}
  D -->|no| E["Short written proposal in the team"]
  D -->|yes| F["Proposal, comments, one decision owner"]
  E --> G["Record it in an ADR"]
  F --> G
```

A helper library is cheap to undo. A database, a public API format or an event schema is not, because data and other people depend on it. Spend your care there.

## Code examples

You may be asked "show me how you work". Three small tools are worth knowing by heart.

### A decision record

An **ADR** (Architecture Decision Record) is one page about one decision. It lives in the repository, next to the code:

```text
ADR 012: Run report exports in a background worker

Status:   accepted, 2026-12-08. Review in June 2027.
Context:  Exports take 20 to 90 seconds. Requests time out at 30.
          Three engineers. We already run Postgres and Redis.
Options:  1. Longer timeouts. Blocks API workers.
          2. FastAPI BackgroundTasks. Lost on every deploy.
          3. A worker with a Redis queue. One more process to run.
Decision: Option 3.
Result:   Easier: retries, progress, no timeouts.
          Harder: a second process to deploy and monitor.
          We would change it if exports need several steps
          that wait for people.
```

The most useful lines are the rejected options and the last sentence. In a year, someone will ask "why didn't they just...?", and the answer is there.

### An estimate as a range

People often add the **most likely** time of each task. But tasks can be a little faster or a lot slower, so the sum is too low. A small simulation makes this visible:

```python
import random

random.seed(7)
# best case, most likely, worst case, in days
TASKS = {
    "model and migration": (1, 2, 4),
    "endpoints and rules": (2, 3, 6),
    "payment provider": (2, 5, 15),
    "tests and rollout": (2, 3, 6),
}

totals = sorted(
    sum(random.triangular(low, high, mode) for low, mode, high in TASKS.values())
    for _ in range(20_000)
)
likely = sum(mode for _, mode, _ in TASKS.values())
print("sum of most likely:", likely, "days")
print("chance to make it:", f"{sum(t <= likely for t in totals) / 20_000:.0%}")
print("50% chance:", round(totals[10_000]), "days")
print("85% chance:", round(totals[17_000]), "days")
```

```text
sum of most likely: 13 days
chance to make it: 9%
50% chance: 17 days
85% chance: 20 days
```

You don't need to run this for each ticket. The lesson is what matters: say "17 to 20 working days, and the payment provider is the main risk", not "13 days".

### A gradual rollout

A senior answer about risk usually contains the words "for 5% of users first". This needs a stable choice for each user, so nobody flips between the old and new version:

```python
import hashlib


def in_rollout(user_id: int, flag: str, percent: int) -> bool:
    digest = hashlib.sha256(f"{flag}:{user_id}".encode()).digest()
    return int.from_bytes(digest[:4]) % 100 < percent


small = {u for u in range(10_000) if in_rollout(u, "new-pricing", 5)}
wide = {u for u in range(10_000) if in_rollout(u, "new-pricing", 25)}
print(len(small), len(wide), small <= wide)  # -> 500 2517 True
```

Everyone in the 5% group is also in the 25% group. The flag name is part of the hash, so the same people are not the test group for every feature. Python's own `hash()` is wrong here, because for strings it changes with each process.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** this is a staged rollout like in the app stores, but faster. On a server you can go back in seconds, because no old version stays on people's phones. That changes how much risk one release may carry.

## Pitfalls and interview traps

> [!TRAP]
> **A tool as the answer.** "We need Kafka and Kubernetes" before you know the load or the team size. Start with the need, then the smallest thing that covers it.

> [!TRAP]
> **The hero story.** "I worked all weekend and saved it" tells the interviewer that the team depends on you. Say what you changed so that no weekend was needed next time.

> [!TRAP]
> **Pretending to be a backend veteran.** Two follow-up questions are enough to find out. Then they doubt everything else you said. Say plainly what you have run in production and what you have only practised.

> [!TRAP]
> **Making yourself small.** The opposite mistake: "I only did mobile". You have designed systems, shipped to many users and led people. Present the move as adding a layer, not as starting from zero.

> [!TRAP]
> **Numbers you can't explain.** "We improved latency by 40%" leads to "measured how, at which percentile?". Use only numbers whose source you remember.

## Interview questions

### Q1. How do you make a technical decision and get a team behind it?

First I check how expensive it is to undo. If it is cheap, the person who owns the code decides, and we move on.

If it is expensive, such as a database or a public API format, I write one or two pages: the problem, the limits, two or three real options and my recommendation. People comment for a few days. We meet only about the open points, and one named person decides.

Then I record it as an ADR with a review date. That stops us from having the same discussion in every pull request.

I also try to prove the risky part early. Two days with the least known piece give better arguments than two weeks of opinions.

### Q2. FastAPI or Django for a new product?

It depends mostly on what surrounds the API.

If the company needs an admin back office, user management and many standard screens in the first months, I choose Django. It brings the admin, authentication and migrations, all working together.

If the product is an API for mobile apps and other services, and it waits a lot for other systems, I choose FastAPI. I get validation and documentation from the type hints, and async fits streaming and slow calls.

Then the team counts more than the benchmark. Five people who know Django well will deliver faster with Django. In most products the database decides the speed, not the framework.

I would change my mind if we needed both. An API in FastAPI and an admin in Django on the same database can work, but then one of them must own the migrations.

### Q3. Your team wants to make everything async. What do you say?

I ask which problem they have. Async helps when a process waits for many slow things at the same time: streams, WebSockets, calls to other services. It doesn't make one request or one query faster.

It also has a price. One blocking call in an `async def` stops all users of that process. Every library must support it, and lazy loading in the ORM no longer works by itself.

So my default is: a new service with much waiting starts async. A working sync service stays sync, and we fix the real limit, which is often a slow query or a small pool. In FastAPI both can live side by side, because `def` endpoints run in threads.

If the team still wants it, we convert one endpoint, load test both versions, and decide with the numbers.

### Q4. When do you refactor, and when do you rewrite?

I refactor when the design is roughly right but hard to change. I do it in small steps, inside the work we already do in that area, with tests around the behaviour first.

I rarely rewrite. The old code contains years of small rules that nobody remembers, and during the rewrite the business gets nothing. If a part must be replaced, I do it piece by piece: put a clear interface in front, move one use case, compare the results, delete the old path, and repeat.

A full rewrite can be right when the system is small, or when its platform is dead and can't be patched.

Code that is ugly but stable and never touched stays as it is. The best place to refactor is code that is both complex **and** changed every week. The Git history shows where that is.

### Q5. How do you find time for technical debt?

I translate it into cost. "The code is messy" convinces nobody. "Every change to pricing takes three days instead of one, and we make two a month" is something a product manager can compare with a feature.

Then I use three ways. Small debt is fixed as part of a feature in the same place. A steady share of the time, around 15 to 20%, is planned for medium items. A big item becomes a real project with a goal, such as "deploy time from 25 minutes to 8".

I avoid a "refactoring month". It is hard to defend, and it often ends without a visible result.

I also say no to some debt work. If a module is stable and nobody touches it, paying it back brings nothing.

### Q6. How do you plan a Python or framework upgrade across several services?

I treat upgrades as regular maintenance, not as a rescue project. Python has a release every October, and each version gets five years of support. Staying one version behind the newest is a comfortable place.

I start with one small service that has good tests. I read the release notes, run the tests with warnings turned into errors, and check that our compiled dependencies offer wheels for the new version. That gives us a checklist and a base image for the rest.

Then the services follow one by one, each through staging and a small share of traffic, with the old image ready.

For the business I explain it as risk: after the end of support, a security problem has no fix. At the end of 2026 that is the case for Python 3.10. A bot that proposes small dependency updates each week makes the big step smaller.

### Q7. Would you build authentication yourself or buy it?

I ask two questions: is this what makes our product special, and what happens if we get it wrong? For authentication the answers are "no" and "very bad". So my default is a provider or a proven open-source server.

Buying is not free. I compare the price at ten times our users, how we would leave, where the data is stored, and what happens to our app when the provider is down. I put a thin adapter in front, and keep our own user table with our own ids.

I would build it when the need is simple, for example a small internal tool, and the framework already gives safe parts. Even then I use tested libraries for hashing and tokens.

It is the opposite for the core of the product. If pricing is why customers come to us, we build pricing.

### Q8. How do you estimate, and what do you do when you are late?

I split the work into pieces of two or three days. For each I ask "what could make this take three times longer?". Those answers are the risks, and I name them. Then I give a range: "three to four weeks, and the payment provider is the unknown part".

If there is a big unknown, I ask for one or two days to try it first, and estimate after that.

When I see that we will be late, I say it the same day, with options: ship a smaller version on the date, keep the scope and move the date, or stop something else. The product owner chooses, and I give my recommendation.

Afterwards I look for the reason. Often it is not slow coding but waiting: for access, for a review, for another team.

### Q9. Production is down. Walk me through what you do.

First I make it smaller, then I look for the cause. I say in the incident channel that I'm on it, and someone else takes over communication if possible.

My first question is "what changed?". If there was a deploy in the last hour, I roll it back, even before I'm sure. If not, I look at the graphs from outside to inside: error rate and latency, then the database, the pool, the queue and the outside services. I can also switch off a feature with a flag to protect the rest.

While I work, I write times and actions in the channel. This becomes the timeline later.

After it is stable, we write a review without blame: what happened, why the system allowed it, and what we change. Every action gets an owner and a date. Without that, it is only a story.

> [!SENIOR]
> Say what mobile taught you here, and where it is different. In an app you can't pull back a bad version, so you prepare flags and staged rollouts before you need them. On a server you can roll back in a minute, but the **data** may already be damaged. So the first question after a rollback is: did we write anything wrong?

### Q10. What do you look for in a Python code review?

I start with what can hurt users: permission checks, transactions, races, missing timeouts, and queries inside a loop. Then the behaviour in the error case, because that is where most bugs live.

Next I look at the shape: is the rule in the right layer, are names honest, is there a test that would fail if someone broke this?

There are some Python points: a mutable default argument, a bare `except`, a blocking call in `async def`, `float` for money.

I leave style to Ruff and types to the type checker. People should not spend time on commas.

I mark each comment as "must change" or "idea". I ask questions when I'm not sure. And I answer within a working day, because a waiting review costs more than an imperfect one.

### Q11. How do you mentor someone who is stuck at the same level?

I first find out what is really missing, and I ask the person, too. "Not senior enough" helps nobody. Often it is one thing: they solve the ticket but don't question it, or they stay silent when a plan slips.

Then we agree on one goal that can be seen from outside, such as "you own the export feature from the design to the first week in production". I give them real responsibility and stay close. In design talks I ask questions and don't hand over my solution.

We speak every week for a short time, with concrete feedback from that week. Praise is concrete as well.

I also make their work visible: they present the design, not me. If nothing changes after a few months, I say so clearly and kindly. Avoiding that talk is not kindness.

### Q12. You take over a Python service with no tests, no types and no documentation. What now?

I don't start by cleaning. First I need to see it run: how it is deployed, what the logs and errors say, which endpoints have real traffic, and what the business would lose if it stopped.

Then I build a safety net. I make deploys repeatable, add error tracking, and write a few tests from the outside for the most used paths. They record what the service does **today**, even where that looks strange.

After this I can change things. Ruff and a type checker start with loose rules, and only new or changed code must follow the strict ones. Each time we touch a module, it gets a bit better.

I write one page for the next person: how to run it, how to deploy it, what is dangerous.

> [!SENIOR]
> Ask early who owns it and whether it should live at all. Sometimes the best result is to move two endpoints to another service and switch this one off.

### Q13. The CTO wants to split the monolith into microservices. How do you respond?

I ask what hurts today. "Deploys block each other", "one part needs much more capacity" and "it is modern" lead to different answers.

Splitting solves problems of independent teams and different load. It brings new ones: network errors, no shared transaction, harder debugging, and more to operate. With eight engineers I would first build clear modules inside the monolith, with rules about which one may import which. Many teams find that this was the real problem.

If one part has a good reason, for example heavy media processing, I take out that one. We learn from it: deployment, tracing, who gets called at night.

I don't say "no" to the CTO. I offer steps, with a point where we look at the result before the next one.

### Q14. You led mobile teams. Why should we hire you for backend or full stack work?

I would say it in three parts: what carries over, what is new, and why it is useful for you. A sample to adapt, with only the parts that are true for you:

"What carries over is most of the senior work: designing systems, concurrency, testing, releases without breaking users, leading people. I have also been the consumer of APIs for years, so I know what a bad contract costs a client team.

What is new for me is running the server side: databases under load, on-call work, capacity. I have been learning it by building and deploying APIs with FastAPI, SQLAlchemy and Postgres. That is practice, not years of production, and I don't want to sell it as more.

For you, it means one person who can take a feature from the table to the screen, and who sees early where the two sides will not fit."

Then I stop. A long defence sounds like doubt.

### Q15. What are your gaps on the backend, and what are you doing about them?

I name real ones, and I choose them carefully: true, relevant, and with a plan. A sample answer:

"I haven't operated a large Postgres database in production. I understand transactions, indexes and query plans, and I practise them on my own projects. But I haven't lived through a night with a full disk or a failed migration on a huge table. In a new team I would pair with whoever knows this best, and I would ask to join the on-call rotation early, first as the second person."

This works because it separates **knowing** from **having done**. It also shows how the gap closes.

What I avoid is a fake weakness, or a gap in the centre of the role. If the job is mainly database operations, then I'm not the right person for it, and it's better to say so.

### Q16. How would your first three months look?

In the first weeks I want to be useful in small ways and learn. I set up the project, fix something small, and get it to production. That shows me the whole path, and I improve the setup guide where I got stuck. I talk to each person in the team, and to the people who use our API.

In the second month I take a middle-sized feature from design to rollout. I also join on-call as a shadow, because incidents teach how a system really works.

In the third month I should have a view. I would pick one problem that hurts the team often, propose a fix, and do it with them.

I don't propose big changes in week two. First I need to know why things are the way they are. Usually there was a reason.

## Problem solving

### Problem 1: Monday morning, five problems

You are the lead of a team of four. Put these in order and say what you do with each:

1. A customer reports seeing another customer's invoice, once.
2. The nightly export failed for the second time this week.
3. The product manager wants an estimate for a new feature today.
4. A pull request from a junior has waited for three days.
5. CI takes 24 minutes, and everybody complains.

#### Solution

**1 comes first, now.** One report of foreign data can mean many cases. Treat it as a security incident: find the request in the logs, check who else is affected, and switch off the endpoint if you can't rule out more. Tell the person responsible for privacy, because legal deadlines may start today.

**2 is next, and you delegate it.** Ask who is waiting for the export and whether a manual run helps today. The second failure means "find the cause", not "restart again".

**4 takes 20 minutes** and unblocks a person. Do it before lunch, or ask someone who is free.

**3 gets an honest answer today:** a rough range with the largest unknown, and a date for a better one. A precise number made during an incident is worthless.

**5 is important but not urgent.** Put it into the plan with its cost: 24 minutes, times the runs per day. Give it an owner this week, or it stays forever.

The order is less important than the reasons: harm to people first, then blocked work, then everything that can wait with a date.

### Problem 2: Answer in 90 seconds

"Our API is slow. Should we move from Python to Go?" Prepare a spoken answer in the five-step shape.

#### Solution

"It depends on where the time goes. In most APIs, a request waits for the database and other services, and a new language doesn't change that.

So my default is to measure first: take the slowest endpoints, trace them, and fix the queries, the missing indexes and the calls in a loop.

The reason is cost. A move means two languages, new tooling, and months in which we build no features.

I would change my mind if the profile shows that real CPU work in Python is the limit, and we can't move it to a library or to a small extension. Then I would move **that one part**, not the whole API.

For example, suppose 80% of the time is one report query. An index brings it from two seconds to 50 milliseconds. No language change could have done that."

It names the deciding fact, gives a default, a reason and a limit, and ends with an example. Practise it with a timer. Most people need two minutes the first time.

## Recap

- Shape: it depends on X, my default, why, when I would change my mind, a real example.
- Match the effort to the cost of undoing the decision. Record expensive ones in an ADR.
- Give estimates as ranges, name the biggest risk, and report a delay the day you see it.
- Refactor in small steps where code is complex and often changed. Replace piece by piece.
- Async, microservices and new languages answer specific problems. Ask for the problem first.
- In an incident: make it smaller, ask what changed, roll back, then find the cause.
- Mentoring means one visible goal, real responsibility and honest feedback.
- About the move from mobile: what carries over, what is new, why it helps them. Keep practice and production experience apart.
- Use only true examples and numbers you can explain.
