---
title: Platform Engineering and Team Health
summary: "An internal platform is a product whose users can say no. Golden paths, self-service, Backstage, toil, team shapes, and DORA's five metrics with the ways people misuse them."
level: senior
tags: [platform-engineering, dora, golden-path, backstage, toil]
checked: 2026-12-27
---

## Overview

One ticket, from start to end:

```text
Tue 10:12  opened: Postgres for the new refunds service
Wed 15:30  network team asks: which subnet?
Thu 09:05  answered
Fri 16:40  security asks: who owns the data?
Tue 11:20  answered, moved to the database team
Thu 14:02  created, password sent in chat
```

Nine days. The work itself took about 35 minutes. Everything else was waiting, and nobody in this list was slow or careless. Each of them had thirty other tickets.

The usual reaction is "we need more people in operations". It helps for a quarter. The better question is why a person has to be in this list at all.

**Platform engineering** is the answer that many companies chose. A team builds an internal product: a set of tools, templates and services with which other teams get what they need by themselves, in minutes, with the company's rules already built in. The product is called an **internal developer platform**.

Interviewers for senior and platform roles ask how you'd start one, how you'd know that it works, and what you do when teams don't use it. They also ask about **DORA metrics**, and they listen carefully to hear if you'd use them to understand a system or to judge people.

## How it works under the hood

### What a platform is, and what it isn't

It isn't a portal, a Kubernetes cluster or a new name for the operations team. The test is simple: can a team go from "we have an idea for a service" to "it runs in production with logs, alerts and a database" without waiting for a person?

A platform has layers, and only the top one is visible:

| Layer | Examples | Who sees it |
| --- | --- | --- |
| Interface | A file in the repository, a CLI, a portal | Every developer |
| Golden paths | Templates for a service, a job, a website | Teams that start something |
| Capabilities | Deploy, database, secrets, monitoring | Used through the interface |
| Foundation | Cloud accounts, clusters, network | The platform team |

The mistake is to start at the top or at the bottom. A portal over manual processes is a prettier ticket form. A perfect cluster that nobody can use without a course helps nobody.

### Golden paths

A **golden path** is the recommended way to do a common job, with everything included: a template, a pipeline, dashboards, alerts and a page of documentation. A team that follows it makes about five decisions, not fifty.

Two properties make it work:

- **It's optional.** If a team has a good reason, it may leave the path. It then carries the work itself: updates, security, being on call.
- **It's the easiest way.** People take it because it saves a week, not because of a rule.

Compare this with a **golden cage**: one way, required, and every exception needs a meeting. Teams then build things outside, in accounts that nobody watches.

A few things aren't optional: identity, audit logs, encryption, a backup. Put those into the foundation, where nobody has to choose them.

### An interface that hides the right things

This is what a team might write. It's an invented format, as many companies have one:

```yaml
# service.yaml, in the repository of the service
name: refunds
owner: team-payments
kind: http
size: small            # the platform decides what small means today
expose: internal
database:
  engine: postgres
  size: small
  data_class: personal # sets encryption, backups and who may read it
alerts:
  availability: 99.9
```

```mermaid
flowchart TD
  A["service.yaml in the team's repository"] --> B{"Checks pass?"}
  B -->|no| A
  B -->|yes| C["Platform builds the parts"]
  C --> D["Deployment and dashboard"]
  C --> E["Database, password in the vault"]
```

No person is in this picture, and the team never sees 400 lines of YAML.

Every such interface hides something that somebody will need one day. So plan the way out before the first user: they can see what is generated, they can override a value, and in the end they can take the generated files and leave. An abstraction without a way out becomes a queue of feature requests to the platform team, and that's the ticket queue again.

### The platform is a product

The users are colleagues, but everything else is as with an external product. You talk to them before you build. You have one owner who decides what comes next. You write release notes. You have a support channel and look at which questions repeat. You remove old things slowly, with help.

The difference from a normal operations team is the direction of work. A ticket team does the task. A platform team makes the task unnecessary.

DORA describes a **J-curve** here: at first things often get better, then worse while the new layer adds complexity, and better again when it matures. If you promised only a rise, the second part looks like failure, and the project gets stopped at the worst moment.

### Toil

**Toil** is work that is manual, repeated, could be automated, brings no lasting value, and grows with the number of services. Restarting a stuck job each Monday is toil. Writing a design isn't, and neither is an annoying meeting.

Google's SRE teams set themselves a limit of half of their time. The exact number matters less than the fact that it's measured. A team that spends 80% on toil can't build the thing that would remove it, so it stays at 80%.

A simple way to see it: for two weeks, everybody notes each interruption with a category and the minutes. The top three categories are the roadmap.

### Team shapes

The words come from the book Team Topologies, and interviewers use them:

- **Stream-aligned team:** owns a product or a part of it, from idea to production.
- **Platform team:** offers services that these teams use by themselves.
- **Enabling team:** experts who teach for some weeks and then leave.
- **Complicated-subsystem team:** owns something that needs rare knowledge, like a video codec.

The shape to avoid is a "DevOps team" between developers and operations. It takes the deploys from both sides, and now there are two walls where there was one.

> [!NOTE]
> **Coming from mobile or backend:** you may have built a platform already. A design system, a shared networking module or the release setup with signing that all app teams use has the same life: it wins when it saves people time, and dies when they fork it.

## DORA's five metrics

### What they are

DORA is a long-running research programme on software delivery, now part of Google Cloud. It uses five metrics:

| Metric | Question | Group |
| --- | --- | --- |
| Change lead time | How long from commit to production? | Throughput |
| Deployment frequency | How often do we deploy? | Throughput |
| Failed deployment recovery time | How long until users are fine after a bad deploy? | Throughput |
| Change fail rate | What share of deploys needs immediate repair? | Instability |
| Deployment rework rate | What share is unplanned work after an incident? | Instability |

Many articles still list four, with MTTR, the mean time to restore. DORA renamed and narrowed that one in 2023, to failures caused by a change. A broken data centre is an incident, but it says little about how you deliver. Rework rate came in 2024.

The most useful finding is old and still surprises managers: speed and stability aren't opposites. Teams that are good at one tend to be good at the other, because small changes help both.

### Calculate them once by hand

You need no product for the first look. A deployment log is enough. Here are two weeks of one service:

```python
from datetime import datetime
from statistics import median

# first commit, deployed, outcome, users fine again
LOG = """\
11-30 09:10|11-30 15:40|ok|
12-01 10:00|12-02 11:30|ok|
12-01 16:20|12-03 10:05|failed|12-03 10:47
12-03 10:30|12-03 12:15|rework|
12-04 09:00|12-07 14:00|ok|
12-07 11:10|12-08 09:45|ok|
12-08 13:00|12-09 16:30|failed|12-09 19:12
12-09 17:00|12-10 09:30|rework|
12-10 09:20|12-10 17:50|ok|
12-11 08:40|12-11 13:10|ok|"""


def at(text: str) -> datetime:
    return datetime.strptime(f"2026-{text}", "%Y-%m-%d %H:%M")


def minutes(start: str, end: str) -> float:
    return (at(end) - at(start)).total_seconds() / 60
```

The rest is counting:

```python
rows = [line.split("|") for line in LOG.splitlines()]
lead = [minutes(first, live) / 60 for first, live, _, _ in rows]
failed = [row for row in rows if row[2] == "failed"]
rework = [row for row in rows if row[2] == "rework"]

print(f"deployments a week: {len(rows) / 2:.0f}")
print(f"lead time: median {median(lead):.1f} h, slowest {max(lead):.0f} h")
print("recovery, minutes:", [minutes(r[1], r[3]) for r in failed])
print(f"change fail rate: {len(failed) / len(rows):.0%}")
print(f"rework rate: {len(rework) / len(rows):.0%}")
```

```text
deployments a week: 5
lead time: median 19.5 h, slowest 77 h
recovery, minutes: [42.0, 162.0]
change fail rate: 20%
rework rate: 20%
```

Now the interesting part begins, and it isn't the numbers. Why did one recovery take 162 minutes? Why did the change of 4 December wait 77 hours? That was a Friday, so the weekend is in it, and it's fine. Ten deployments are too few for a trend, so read them as ten short stories.

### How they get misused

- **As a target.** "Everybody deploys daily by June." A team splits one change into five empty ones, and the number is reached.
- **To compare teams.** A payment core and a marketing page have different risks. Compare a service with itself, last quarter against this one.
- **To judge people.** From that day on, nobody marks a deploy as failed.
- **One alone.** Frequency without fail rate rewards carelessness. Fail rate without frequency rewards fear.
- **As a project.** Six months of integration work for a dashboard that starts no conversation.

## In practice

### A software catalogue and a template

**Backstage** is the best-known open framework for a developer portal. Three parts matter: a **catalogue** of all software with its owner, **templates** that create a new service, and documentation next to the code. Each repository has a small file:

```yaml
apiVersion: backstage.io/v1alpha1
kind: Component
metadata:
  name: refunds
  description: Pays money back to customers
  annotations:
    backstage.io/techdocs-ref: dir:.
spec:
  type: service
  lifecycle: production
  owner: group:payments
  dependsOn: [resource:refunds-db]
```

It looks like paperwork until 3 am, when an unknown service fails and you need to know whose it is.

A template asks a few questions and runs steps: copy a folder, create the repository, register it. Here are the steps:

```yaml
steps:
  - id: fetchBase
    action: fetch:template
    input:
      url: ./template
      values: { name: "${{ parameters.name }}", owner: "${{ parameters.owner }}" }
  - id: publish
    action: publish:github
    input: { repoUrl: "${{ parameters.repoUrl }}", defaultBranch: main }
  - id: register
    action: catalog:register
    input:
      repoContentsUrl: ${{ steps.publish.output.repoContentsUrl }}
      catalogInfoPath: /catalog-info.yaml
```

Know the price before you suggest it. Backstage is a framework in TypeScript and React, not a finished product. You build, host and upgrade your own portal, and that's steady work for somebody. A table of services with owners in a repository is an honest first version.

> [!SENIOR]
> Templates solve day one. The harder problem is day 400: 90 services were created from the template, and now the template changes. Keep the logic in things that can be updated centrally (a shared pipeline, a chart, a base image), and keep the copied part as small as possible.

### Does it pay?

Do the calculation before the first line of code. Suppose 120 engineers, and interviews show that each loses about 2 hours a week to environments, tickets and broken pipelines.

| Step | Number |
| --- | --- |
| Time lost | 120 x 2 h = 240 h a week, about 6 people |
| Realistic saving in the first year | half of it, about 3 people |
| Platform team | 4 people |

On time alone, it doesn't pay in the first year. That's a useful result, and it's better that you say it than the finance team. The other reasons must carry it: fewer incidents, faster audits, new people who are productive in week one, or 200 engineers next year. With 25 engineers, there's rarely a case for a platform team at all. Then two people with a good shared pipeline and a managed container service are the platform.

### Is it working?

Use four kinds of signals, because each alone can lie:

| Signal | Example | How it lies |
| --- | --- | --- |
| Adoption | Share of new services on the golden path | It was forced |
| Speed | Time from new repository to production | Only simple cases are counted |
| Delivery | DORA metrics of teams that use it | Other things changed too |
| Satisfaction | Three questions each quarter | Only happy people answer |

The strongest one is **voluntary return**: a team that used the platform for one service chooses it for the second.

## Pitfalls and interview traps

> [!TRAP]
> **"We're doing platform engineering, we have a Backstage."** A portal shows things. If the button behind it opens a ticket, nothing got faster.

> [!TRAP]
> **Adoption by order.** A mandate gives you 100% on the slide and no information. You'll never learn that the platform is bad, because nobody can leave.

> [!TRAP]
> **DORA has four metrics, and one is MTTR.** It has five, and MTTR was replaced. A small mistake, but it shows that the knowledge comes from an old article.

> [!TRAP]
> **Building for the most difficult team first.** Their needs are special, it takes a year, and the ten normal teams still wait. Begin with a common case.

> [!TRAP]
> **A platform team without on-call.** If their part breaks and somebody else is woken up, quality has no feedback. They're on call for the platform, and the product teams are on call for their services.

## Interview questions

### Q1. What is platform engineering, and how is it different from DevOps?

DevOps is a way of working: the people who build software also care about running it, with automation and fast feedback. It says little about how to organise that in a company with 50 teams.

In practice, "you build it, you run it" gave every team a big load. Each one had to learn cloud networking, Kubernetes, pipelines and security, and each solved it differently.

Platform engineering reduces that load. One team builds an internal product with self-service: a new service, a database, a deploy, monitoring, with good defaults. The product teams still own and run their services, but they no longer need to be experts in everything below.

So it's not a replacement. It's one way to make DevOps work at size. For three teams I wouldn't build one. A shared pipeline and a managed platform from the cloud provider are enough.

### Q2. What is a golden path? Should it be mandatory?

It's the supported, recommended way to do a common job, complete from template to alerts. For example, "a new HTTP service": one command, and you have a repository, a pipeline, a dashboard, a health check and an owner in the catalogue.

I'd keep it optional, and make it so good that most teams take it. If a team leaves it, for a real reason, that's allowed, and they carry the extra work of updates and security themselves. The teams that leave are also my best source of information.

Some rules can't be optional: single sign-on, audit logs, encryption, no public databases. I don't put those in the golden path. I put them one level lower, in the cloud accounts and in the policy of the cluster, so they hold for everyone, with or without the path.

### Q3. Name the DORA metrics and say what they are good for.

There are five. Three are about throughput: change lead time, deployment frequency, and failed deployment recovery time. Two are about instability: change fail rate, and deployment rework rate, which is the share of unplanned deployments after an incident.

Older texts list four and include MTTR. That was narrowed to recovery from failed deployments, because a general outage says little about the delivery process.

They're good for seeing how one service develops over time and for starting a conversation. If lead time is four days and the work takes two hours, we look for the waiting.

They're bad as targets and for ranking teams. Once a manager rewards deployment frequency, it goes up and means nothing. They also don't tell me if we built the right thing, or how people feel. So I put them next to a short survey and a business number.

### Q4. What is toil, and how do you reduce it?

Toil is manual, repeated work that a machine could do, that leaves nothing better behind, and that grows with the system. Creating accounts by hand is toil. Investigating a new kind of incident isn't, because we learn from it.

I start by measuring, since people are bad at guessing. For two weeks the team notes each interruption with a type and the minutes. Usually a few types make most of the time.

Then for each type I ask in this order. Can we stop doing it? Can the cause be removed, like the leak behind the weekly restart? Can the users do it themselves, safely? Only the last option is a script that we run faster.

I protect the time to do that. One person takes all interruptions for a week, and the others can work. If toil stays above half of our time, we say no to new services until it falls, and I'd bring the numbers to that discussion.

### Q5. What is wrong with this plan for an internal platform?

```text
Q1  Choose tools: Kubernetes, service mesh, Backstage
Q2  Build the clusters and the portal
Q3  Migrate all 60 services
Q4  Switch off the old way. Success = 100% migrated
```

No user appears in it. The tools are chosen before anyone has asked what costs the teams time. It may be the database tickets, and a service mesh won't help with that.

For half a year nobody gets anything, so the first feedback arrives when everything is built. Then 60 services move in one quarter, by order. That hits every team's own plans, and the hard cases come at the end, under pressure.

"100% migrated" measures obedience. It doesn't show that anything became faster or safer.

I'd turn it round. Two weeks of interviews and a look at the ticket queue. Choose the biggest pain and solve it for one team, with their engineer sitting with us, within about six weeks. Then a second and a third team. Move services when they gain something, and set the end date for the old way only when most have left it.

### Q6. Two teams refuse to use the platform. What do you do?

First I assume that they have a reason, and I go and ask. I'd sit with them while they deploy, not send a survey.

Often I find one of three things. The platform lacks something that they need, like GPUs or a long-running connection. Or it's slower than their own setup, and then they're right. Or an earlier internal tool that they relied on was abandoned, and they don't trust ours.

For the first, I decide if the need is common. If only one team has it, I'd rather support them in staying outside, with clear conditions: they patch, they're on call, they meet the security baseline. For the second, I fix our product. For the third, only time and small kept promises help.

I'd avoid an order from above. It works once, and after that every team hides its problems from us.

### Q7. How would you start a platform team in a company with 15 teams?

I'd start with a small group, three or four people, and one of them should think like a product owner. At least one should come from a product team, so that we know the daily pain.

In the first month we don't build. We talk to all teams, read the last hundred tickets, and measure one thing: how long from a new repository to production. That gives a list with numbers.

Then we choose the thing that hurts most teams and that we can finish in weeks. It's usually a shared pipeline or self-service databases. We build it with one friendly team, and we do their move with them.

From the first day we have a support channel, an owner on duty, and a page that says what we don't offer.

I'd also warn management that things may dip while teams move, because a new layer adds work before it removes it.

### Q8. Build Backstage yourselves, buy a portal, or neither?

It depends on what is missing. If the problem is "we don't know who owns what", a list in a repository with an automatic check solves most of it in a week. I'd try that first.

If we have 60 services, many new ones each quarter and good automation behind them, a portal helps people to find and start things. Backstage gives full control and a large set of plugins, and it costs real engineering time: it's a TypeScript application that we own, host and upgrade. I'd count at least one person for it all year.

A bought product is faster to start and has less freedom. The questions are the price for each user, how we get our data out, and whether it can call our own automation.

Whichever we take, the value sits in the actions behind the buttons. I'd build those as an API first. Then the portal is replaceable, and a command line or a pipeline can use the same thing.

### Q9. Management wants to rank teams by DORA metrics and link them to bonuses. What do you say?

I'd say that we'd lose the metrics on that day, and explain it with an example. The fail rate depends on people honestly marking a deploy as failed. If it costs money, they'll call it a "follow-up change". Frequency is even easier: split a change into four.

A ranking is also unfair. A team with a 15-year-old billing system and a team with a new website don't have the same starting point.

Then I'd ask what they want to know. Usually it's "are we getting better, and where should we invest?" That's a good question, and I can answer it. I'd show each service against its own past, the biggest waiting times across all teams, and what we plan to do about them.

If they need something for goals, I'd use a goal for the system: "a new service reaches production in one day". It's owned by all, and nobody wins by hiding a failure.

> [!SENIOR]
> Offer something in place of the thing you refuse. "No, because Goodhart's law" ends the discussion. "Not a ranking, but here's the page I'd show you each month" keeps your influence.

### Q10. You have a platform, and costs are questioned. How do you show its value without fooling yourself?

I'd show what would change if it disappeared. I start with facts that don't need belief: how many services run on it, how many databases were created without a ticket this quarter, and the time for that before and now.

Then the time saved, calculated carefully. I take the number of times a task was done, multiply it by the difference, and I count waiting time and working time separately. Nine days of waiting aren't nine days of salary, because people did something else. But they are nine days later in the market, so I name it as delay.

I add risk: how fast did we patch all services when the last critical library bug came? One central change against 60 pull requests is easy to understand.

I also show the costs, with the team and the cloud bill. And I'd say what I can't prove: delivery metrics improved, but the teams also changed.

### Q11. A central template is used by 90 services. You must change it, and the change breaks some of them. How do you roll it out?

I treat it as a public API with 90 customers.

First I'd find out who breaks. I run the new version against all 90 repositories in a dry run, and sort them into "fine", "needs a small change" and "special".

If they include the template by version, I release a new major version. The old one keeps working for a fixed time, such as three months. If everybody points at the newest one, a change hits all of them in the same hour, and I'd fix that first.

Then I roll out in groups: our own services, some volunteers, then the rest. For the "small change" group, we open the pull requests ourselves. That's cheaper than 30 teams reading a migration guide. For the special ones, a person sits with the team.

I'd publish a simple page that shows who has moved. Before the end date I talk to the last teams directly. A deadline that comes only by e-mail gets missed.

## Problem solving

### Problem 1: Read a team's numbers

A manager shows you this for one service, two quarters side by side, and says "the new pipeline was a success". Do you agree?

| Metric | Before | After |
| --- | --- | --- |
| Deployments a week | 3 | 14 |
| Median lead time | 3 days | 5 hours |
| Change fail rate | 10% | 12% |
| Recovery time, median | 50 min | 55 min |
| Rework rate | 5% | 21% |

#### Solution

Half of it is good. Changes arrive much faster, and the fail rate is nearly the same.

But count the absolute numbers. Before, 10% of 3 is about one failure in three weeks. Now 12% of 14 is about 1.7 a **week**. Users meet five times as many bad deploys, and each takes as long to repair as before. The rework rate says that every fifth deploy is unplanned repair.

What to ask next: do several repairs follow the same failure, because the first fix was rushed? Did the smaller changes lose a test stage? Is rollback used, or does the team always fix forward? A median of 55 minutes suggests that it always fixes forward.

A good answer to the manager: "The pipeline did its job. Now recovery is the bottleneck. If a rollback took 5 minutes, the same number of failures would hurt much less." Then suggest an automatic rollback and look again in a month.

### Problem 2: Design the first self-service

The queue has 40 tickets a month. 14 ask for a database, 9 for a new repository with a pipeline, 8 for access to logs, 5 for a DNS name, 4 are different each time. A database ticket needs 35 minutes of work and waits 6 days. The others wait 2 days on average. Two engineers have six weeks. What do you build?

#### Solution

**The database.** It has the most tickets, and by far the most waiting: 14 x 6 = 84 days a month, against 18 for repositories, 16 for logs and 10 for DNS.

Log access is probably a quick win before that: 8 tickets for the same right, which should come with being in the team. Give it through the group in the login system, in a few days.

For the database, a first version is small on purpose:

1. A Terraform module with three sizes and one engine. Encryption, backups and private network are fixed.
2. The team adds six lines to a file in its repository. A pipeline checks and applies it.
3. The three questions from the old tickets become required fields: owner, data class, size.
4. The password goes straight to the secret manager, and nobody sees it.
5. Anything bigger than "medium" still asks a person, because of the cost.

Leave out: restore by button, other engines, a portal. Success is easy to state: 10 of the next 14 requests without a human, within 15 minutes.

## Recap

- Most of the time in delivery is waiting. A platform removes the person from the common case.
- Treat it as a product: users, an owner, support, release notes, and people who may say no.
- A golden path is optional and the easiest way. Security basics sit below it and hold for everyone.
- Every abstraction needs a way out, or it turns into a ticket queue again.
- Toil is manual, repeated and grows with the system. Measure it for two weeks, then remove the causes.
- DORA has five metrics: lead time, frequency, recovery time, fail rate and rework rate.
- Compare a service with its own past. Never rank teams or people with these numbers.
- Start with one real pain and one friendly team, within weeks.
- With few teams, a shared pipeline and managed services are enough.
- The best sign of success is a team that comes back by choice.
