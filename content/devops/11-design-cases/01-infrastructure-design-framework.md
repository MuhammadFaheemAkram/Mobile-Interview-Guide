---
title: The Infrastructure Design Framework
summary: "Six steps with a clock for the infrastructure round: requirements, numbers, a drawing with three paths, breaking it on purpose, two deep dives, and who runs it at what cost."
level: senior
tags: [system-design, interview, reliability, cost, framework]
checked: 2026-12-27
---

## Overview

An interviewer fills in this sheet while a candidate draws. The question was "design the infrastructure for a portal that parents and schools use".

```text
Drawing            correct: 3 zones, load balancer, cluster, database
Time on subnets    14 minutes
Numbers            "a lot of users in the morning"
A zone fails       "it's multi-AZ, so it's fine"
A bad deploy       not mentioned
Who gets the page  not mentioned
Cost               "depends"
```

Nothing in the drawing is wrong, and the result is still a no. The boxes could have been copied from any cloud diagram. The empty lines are the job: what happens on a bad day, who notices, what it costs, and who runs it with how many people.

An **infrastructure design round** gives you one sentence and about 45 minutes. You don't design features. You design what the features stand on: networks, machines, data stores, the way a change gets out, and the way back when something breaks.

This page gives you six steps with a clock. The school portal runs through all of them, and the cases after this page use the same steps.

Interviewers push in four places: "a zone is gone, go on", "traffic is ten times higher", "the budget is half", and "you have five people, not fifty".

## The six steps

### The clock

If you know the method from the System Design track, only the middle is new. There, the contract between app and server gets eight minutes. Here, that time goes into breaking the drawing.

| Step | Clock | You finish with |
| --- | --- | --- |
| 1. Requirements | 0 to 7 | Targets, limits, who will run it |
| 2. Numbers | 7 to 11 | Three or four numbers, each with a decision |
| 3. Drawing | 11 to 20 | Three paths: request, change, person |
| 4. Break it | 20 to 27 | What fails, who notices, what happens by itself |
| 5. Deep dives | 27 to 38 | Two hard parts solved |
| 6. Run it | 38 to 45 | Security, cost, daily work, what you gave up |

```mermaid
flowchart TD
  A["Requirements and numbers: 11 min"] --> B["Drawing with three paths: 9 min"]
  B --> C["Break it: 7 min"]
  C -->|a hole| B
  C --> D["Two deep dives: 11 min"]
  D --> E["Run it: 7 min"]
```

> [!TIP]
> Say the plan first: "I'll get the targets and a few numbers, draw it, and then break my own drawing before we go deep. I'll keep some minutes for cost and operations at the end. Is that fine?" Many candidates never reach cost, so announcing it is already a signal.

### Step 1: Requirements that move a box

Ask only what would change the drawing. In an infrastructure round, six questions almost always do.

| You ask | They answer for the portal | What it changes |
| --- | --- | --- |
| What does an hour of downtime cost? | Mornings: chaos in schools. At night: nothing | High availability from 7 to 17, simple at night |
| How much data may we lose? | A sick note must never disappear | Copy to a second zone before we say "saved" |
| Who runs it, and are they on call? | Five engineers, no night shift | Managed services, few moving parts |
| Where must the data stay? | In the EU | One region, backups in a second EU region |
| What exists already? | An AWS account, Terraform, GitHub | We don't introduce a second cloud |
| How often will it change? | Several deploys a day | Deploys in the morning peak must be safe or blocked |

Two terms belong here. The **RPO** (recovery point objective) is how much data you may lose, measured in time. The **RTO** (recovery time objective) is how long you may be down. Get both for each kind of failure, because "a zone fails" and "somebody deletes the table" need different answers.

Then write down what is out: the app's features, the e-mail provider, the phone apps.

> [!NOTE]
> The question about people is the one that candidates forget. The same traffic with five engineers or with fifty gives two different right answers.

### Step 2: Numbers, each with a decision

A number that decides nothing is decoration. For the portal:

- **Peak.** 600 schools with 500 families are 300,000 families. Suppose half of them open the portal between 7:20 and 8:00, with 8 requests each: 1.2 million requests in 40 minutes, 500 a second. Right after 7:30 it may be three times that, **1,500 a second**. *During the day it's 20. So we scale by the clock, not by CPU.*
- **Copies.** One copy of the service handles 100 requests a second in a load test. We need 15 at the peak. *If a zone can fail, we need more. See below.*
- **Data.** 300,000 families with 200 short messages of 1 KB a year are about 60 GB. *One Postgres database is enough. No sharding, no discussion.*
- **Downtime.** 99.9% in a month of 30 days is 43 minutes. *A restore from backup takes longer than that, so a second database copy must be ready.*

The number that most people get wrong is spare capacity. If one of three zones dies, two must carry everything. So each zone must hold half of the peak, not a third.

```python
from math import ceil

def copies(needed, zones):
    """Copies to run so that `needed` are left when one zone is gone."""
    return ceil(needed / (zones - 1)) * zones

for zones in (2, 3, 4):
    total = copies(15, zones)
    print(f"{zones} zones: {total} copies, {total / 15:.0%} of the need")
# -> 2 zones: 30 copies, 200% of the need
# -> 3 zones: 24 copies, 160% of the need
# -> 4 zones: 20 copies, 133% of the need
```

Without rounding, three zones cost 150%. That is the usual reason to draw three zones and not two.

### Step 3: One drawing, three paths

Most candidates draw how a user's request travels. Draw two more paths, because most outages and most break-ins come through them.

1. **The request path:** user, load balancer, service, database.
2. **The change path:** commit, pipeline, registry, running service. Also for the infrastructure itself.
3. **The person path:** how does an engineer get in, and what do they see?

```mermaid
flowchart TD
  U["Users"] -->|1| LB["Load balancer"]
  CI["Pipeline"] -->|2| APP["Service, 3 zones"]
  LB --> APP
  APP --> DB["Database"]
  APP --> Q["Queue"]
  APP --> OBS["Logs, alerts"]
  OBS -->|3| ENG["Engineer"]
```

Give each arrow three short facts while you draw it: which port or protocol, **which identity**, and what happens on a timeout. "The service reaches the database on 5432, only from its own security group, with a login from the secret manager, and gives up after two seconds." That one sentence covers network, security and failure.

Then trace one request aloud, from the phone to the disk and back. The queue, for example, feeds the worker that sends mails, so nobody waits for a mail server. If a box plays no part in any of the three paths, delete it.

Don't lose time on address ranges. One sentence is enough: "One `/16`, three public and three private subnets, from a range that the company hasn't used yet." If they want more, they'll ask.

### Step 4: Break it yourself

Walk along the drawing and take away one thing at a time. For each, answer four questions: who notices, what happens by itself, what must a person do, and what does the user see?

| You take away | By itself | A person | The user |
| --- | --- | --- | --- |
| One copy | Load balancer stops using it in seconds | Nothing | Perhaps one retry |
| One zone | Traffic moves, database switches to the standby | Watches, stops deploys | A minute or two of errors on save |
| The mail provider | Queue grows, worker retries | Informs schools after an hour | Mail comes late |
| A good version (bad deploy) | Canary check stops it | Reads the report | A few percent see errors |
| A table (deleted by a person) | Nothing | Restores to one minute before | Portal is read-only for an hour or more |

The last two lines carry the most weight. Zones fail rarely. Deploys and people fail every week, and **a standby copies a mistake as faithfully as it copies data**. So high availability and backup are two different boxes on your drawing.

Also ask what the parts have in common. Three zones that share one NAT gateway, one DNS provider or one expiring certificate fail together.

A chain is weaker than each of its parts. If a request needs three things that are up 99.9%, 99.95% and 99.99% of the time, and they fail independently, you get 99.84%. That's 69 minutes a month, not 43. So either take a part out of the chain, or make the service work without it for a while.

> [!SENIOR]
> Say which failure you decided not to survive. "If the whole region is gone, we restore in another region within a day, because this portal isn't worth a second running copy. I'd have that decision signed by the product owner." A design that claims to survive everything sounds like nobody priced it.

### Step 5: Two deep dives

Offer two and let them choose. Good candidates come from the breaking step: the place where the damage is large and the answer isn't obvious.

For the portal I'd offer: "How we're ready at 7:20 and not at 7:40, or how a deploy with a database change goes out without a stop."

Take the first. A CPU-based autoscaler reacts to load that is already there. A new copy needs one to three minutes, and perhaps a new machine. The peak rises faster. So:

- **A schedule** raises the minimum from 6 to 24 copies at 7:00 on school days, and lowers it at 9:00.
- **The autoscaler stays on** above that, on requests per copy, for the day when it snows and everybody looks.
- **Protection** for the rest: the list of today's messages comes from a cache, and sending is put into a queue.
- **A check at 7:10:** if fewer than 24 copies are ready, page someone. There are still ten minutes to fix it.

That is a mechanism with times and numbers. "We use autoscaling" is a product name.

The schedule also pays for itself. Running 24 copies all month is 17,520 copy-hours. Six all day, plus 18 more for two hours on 21 school days, is 5,136. That's 71% less.

### Step 6: Run it

Seven minutes, four topics. Spend one or two sentences on each and let them pull on the one they like.

**Access.** People sign in with the company's identity, get a role for some hours, and production rights only when needed. Workloads get roles, not keys. The pipeline is the only thing that changes production.

**Cost.** Name the two or three largest lines and what makes them grow. "The database runs day and night and is the largest line. Then come the copies, then logs. If families double, only the copies grow."

**Daily work.** Who patches what, how often a restore is tested, which three alerts wake somebody. For five people: few alerts, all about what users feel.

**Price of the design.** "I chose one region and managed services. We pay more per hour and can lose a day if a region dies. I'd change my mind if schools used it for attendance by law."

## Decisions you'll be asked to defend

### The default, and what would change it

Have a boring default for every box, and one reason that would move you.

| Box | Default | Move when |
| --- | --- | --- |
| Compute | Containers on a managed service | GPUs, special kernels, very spiky or tiny load |
| Kubernetes | Not for one service and five people | Many teams, or it's already there |
| Database | Managed Postgres, standby in another zone | One key pattern at huge scale, or many regions |
| Between parts | A direct call with a timeout | The other side may be down: a queue |
| Regions | One, backups in a second | Law, distance to users, cost of a day's stop |

"We'd need Kubernetes for scaling" is a weak reason, since every container service scales. "Eleven teams need the same way to deploy, and we have three people who know it" is a strong one.

### Words that help in a trade-off

- "The part I'd make boring is the database, because it's the only one that can't be created again."
- "This saves money and costs us recovery time. How much is an hour worth here?"
- "I'd start with this, and here is the number that tells us to change it."

> [!NOTE]
> **Coming from mobile or backend:** your advantage is the request path. You know what a phone does when an answer is late, and that it retries. Use it: "after the switch, 300,000 phones reconnect, so they need a random wait" is a sentence that few infrastructure candidates say.

## What each level sounds like

Same portal, same question: "What happens when a zone fails?"

| Level | A typical answer |
| --- | --- |
| Mid-level | "We run in three zones, so the load balancer sends traffic to the others." |
| Senior | "Two zones must carry 1,500 a second, so I run 24 copies, not 15. The database switches in one to two minutes. In that time saving fails, so the app keeps the form and tries again. We practise it each quarter." |
| Staff | "Before that: does the business want to pay 60% more machines for mornings only? I'd make zone loss a standard test that every team's service passes, and publish who doesn't." |

The mid-level answer names a feature. The senior answer has numbers, times and what the user feels. The staff answer changes what other teams do.

## Pitfalls and interview traps

> [!TRAP]
> **Fourteen minutes of subnets.** Address planning is easy to check and easy to look up. Give it one sentence and use the time for failure and change.

> [!TRAP]
> **"It's multi-AZ."** This says where the copies are, not that the rest can carry the load. Name the capacity that's left, the time of the switch, and what else all zones share.

> [!TRAP]
> **A standby sold as a backup.** A deleted table is deleted on the standby within milliseconds. You need a restore to a point in time, and a date when it was last tested.

> [!TRAP]
> **Only the request path.** A drawing without the pipeline and without the engineer's way in hides the two paths that cause most incidents.

> [!TRAP]
> **Designing for a company that isn't in the room.** Several regions, a service mesh and five clusters for 300,000 families and five engineers show that you didn't listen to the answer about people.

## Interview questions

### Q1. How do you spend the 45 minutes of an infrastructure design round?

Seven minutes for requirements, mainly the cost of downtime, how much data may be lost, and who runs the system. Four minutes for a few numbers, and I say what each one decides.

Then nine minutes for one drawing with three paths: the user's request, a change on its way to production, and an engineer who needs to look inside.

After that I break my own drawing for seven minutes: a copy, a zone, a bad deploy, a deleted table. That usually shows the two parts worth going deep into, and they get eleven minutes.

The last seven are for access, cost, daily work and trade-offs. I announce this plan at the start. If time runs short, I shorten the drawing, because the failures and the cost tell more about me than another box.

### Q2. How is an infrastructure round different from an application design round?

In an application round, the centre is the behaviour of the product: calls, data model, order of events. In an infrastructure round, the product is given in one sentence, and the centre is what it stands on: network, capacity, release, recovery, access and money.

The questions change too. Instead of "how do two users edit the same item?", I get "a zone is gone", "the certificate expires tonight" or "the bill doubled".

The method is similar. I still ask only what changes the design, connect each number with a decision, and name the price of a choice. I just spend the time that would go into the API contract on breaking the drawing.

### Q3. Which requirement questions matter most for infrastructure?

Six. What does an hour of downtime cost, and does it depend on the time of day? How much data may be lost? Who runs it, and is anybody on call at night? Where must the data stay? What exists already? How often does it change?

The third one changes the design more than traffic does. For a team of five without a night shift, I'd use managed services and accept a higher price per hour. A team of fifty can run its own clusters.

I ask for downtime and data loss separately for each kind of failure. Losing a zone should cost seconds of data or none. A person who deletes a table needs a restore, and there an hour may be fine.

### Q4. How do you estimate capacity when nobody can give you numbers?

I state assumptions and calculate from people. How many users, how many are active in the busiest hour, how many requests does each cause? Then I multiply the average by two to five for the peak, or more when a clock drives the load, like a school morning or a ticket sale.

For the servers, I need one measured value: what a single copy can do before it gets slow. Without a test I assume something careful, say so, and make the load test the first task.

Then I add room for a failure. With three zones, each must carry half of the peak, so I run about 150% of what the peak needs.

I round hard. If the result is 14 or 17 copies doesn't matter. If it's 15 or 1,500 changes everything.

### Q5. A colleague says "we're in three zones, so we're highly available". What do you check?

First capacity: if one zone is gone, can two carry the peak without starting new machines? At that moment, everybody in the region asks for machines.

Second, what the zones share. One NAT gateway, one cache node, a single database without a standby, one certificate. Any of these takes all three down.

Third, the switch. How long does the database need, do the clients reconnect, and do they retry in a wave?

Fourth, the proof. When did they last turn a zone off on purpose, and what broke?

Then I'd add what zones don't cover: a bad deploy, a deleted table, a region-wide problem. Those need a canary, a tested restore and a copy in another region. Most outages I'd expect are in that list, not in the zone list.

### Q6. What is wrong with this design?

```text
2 zones, 4 servers each, 65% CPU at the peak
1 database, with a read replica in the other zone
Deploy: script on an engineer's laptop, all servers at once
Backup: the read replica
Alerts: CPU over 80%, sent by e-mail
```

If a zone fails, four servers get twice the work: 130%. They can't carry it. For two zones, each must stay below 50%, or better, use three zones.

The read replica isn't a standby that takes over by itself. Somebody has to promote it, and it may be some seconds behind. It's also no backup, since a deleted row is deleted there too.

The deploy hits all servers at once, so each bug reaches everybody, and it depends on one person's laptop.

And the alert looks at a cause, not at users, and arrives in a mailbox at night.

I'd fix them in this order: a real backup with a tested restore, a deploy in steps from a pipeline, a standby with automatic switch, then capacity and alerts on errors and latency.

### Q7. When would you put Kubernetes into the design?

When it solves a problem of the organisation, not only of this service. Many teams that need one way to deploy, run jobs and set limits. A need to run in several clouds or in our own data centre. Or a platform team that already runs it well.

For one product with a few services and five engineers, I'd use a managed container service. It also gives rolling deploys, health checks and scaling, and nobody has to upgrade a cluster two or three times a year.

If the interviewer says "we already have clusters", I take them, because a second way to run things costs more than an imperfect first one.

I'd say what I give up: fewer ready-made tools, and moving to Kubernetes later is some work. Containers and Terraform keep that step small.

### Q8. How do you talk about cost without knowing the prices?

I talk about shape. Which lines run all the time, which grow with requests, which grow with data, and which grow by accident.

For a normal web system, the steady lines are the database and the minimum number of copies. Traffic to users, requests and logs grow with use. The accidents are NAT traffic, traffic between zones, logs that nobody reads and test environments at night.

Then I give one unit that the business understands, such as cost per order or per school, and ask if the sum is reasonable for them.

If I know a price, I use it as "roughly". What I don't do is say "it depends" and stop. I'd rather say "I expect the database to be the largest line, and I'd check it in the calculator before I promise it".

### Q9. How do you cover security in this round without reading out a list?

I put it on the arrows while I draw. For each arrow I say who is calling and with which identity, and which port is open. That covers network rules, roles and encryption without a separate chapter.

Then I look at the three ways in: users from the internet, the pipeline, and engineers. Users come through one door with a firewall for web requests. The pipeline has a role that only the main branch can use. Engineers use single sign-on and get production rights for a limited time, and it's logged.

Last, I ask what an attacker gets if one service is taken over. If the answer is "the whole database and all secrets", I split roles.

If the data is about children or health, I raise it at the beginning, since it may decide the region, the logs and who can read them.

### Q10. The interviewer says traffic will be ten times higher next year. What do you do with your design?

I go back to my numbers and look for the first part that breaks. For a web system it's rarely the stateless copies: those I multiply. It's usually the database, and there first the number of connections or the writes, not the size.

So I'd say it part by part. Load balancer: fine. Copies: from 24 to 240, and I check the quota and the free addresses in the subnets. Database: reads go to a cache and replicas, a pooler holds the connections, and writes get a bigger machine. Logs: ten times the bill, so we sample.

Then what stays: the three paths, the zones, the way to deploy.

And I'd ask when. If it's in a year, I prepare the one thing that is slow to change, such as the data model or the address range, and leave the rest until the numbers move.

### Q11. When do you design for more than one region?

When the cost of losing a region is higher than the cost of the second one, or when a law or the distance to users demands it.

I ask what a day without the system would cost. For many internal and medium systems, the honest answer is a region-wide restore from backups in a few hours, practised twice a year. That costs little.

The next step is a small copy: data replicated, almost nothing running. Then a complete copy in reduced size. The last step, both regions active, changes the application itself, because two places accept writes and must agree.

I always keep a backup in a second region, in a separate account. Regional events are rare, but they happen. In 2026, several AWS sites in the Gulf were damaged. According to press reports, AWS later said that data kept only in Bahrain, or only in one of the zones in the Emirates, couldn't be recovered.

And I'd say that a second region that was never tested is only a cost.

### Q12. You have designed something good, and the interviewer says "your budget is half of that". How do you react?

I don't cut every part by half. I look at what each part buys, and offer steps with their price.

First, what costs nothing to remove: test systems at night, logs that nobody reads, a cache that only hides a slow query. Next, commitments for the machines that always run. Then a schedule for the peak instead of full size all day.

If that's not enough, I cut a promise, and I say which. "With one database copy we save a lot, and a failure costs us an hour from the backup, not two minutes." That's a decision for the business, and I'd bring both numbers.

What I'd keep to the end: backups, the ability to roll back, and access control. They're cheap, and without them the first bad day costs more than the saving.

### Q13. What separates a senior from a staff answer in this round?

The senior designs this system well. They give numbers, name failures before being asked, choose the deep parts and know the price of each decision.

A staff answer also looks sideways and forward. Which part of this should all teams share, and who would own it? Which decision is hard to reverse in two years, and which can wait? What do we stop doing to make room for it?

In practice that's a few sentences at the right moment. While drawing: "This is the third service that needs it, so I'd make it a module." At the end: "The cheapest gain isn't in this design. It's a test of zone loss that every team runs."

It only works on top of a design that is already right. Strategy on top of a missing backup makes things worse.

## Problem solving

### Problem 1: Score this mock answer

A candidate gets: "Design the infrastructure for a company that rents out 2,000 electric bikes in one city." Here is a summary of the answer:

> "I'd use two AWS regions, active in both, with Kubernetes in each and a service mesh. Bikes send their position every 10 seconds. That goes to Kafka, then into a time-series database. We have Prometheus and Grafana. For CI/CD we use Argo CD. It scales to millions of bikes."

What is good, what is missing, and what would you say instead?

#### Solution

**Good:** The candidate thinks of the bikes as a source of data, separates receiving from storing, and mentions monitoring and delivery.

**No numbers.** 2,000 bikes every 10 seconds are **200 messages a second**. That's small: one Postgres and a simple queue carry it. The number removes Kafka, the time-series database and one region.

**No question about people or money.** One city and 2,000 bikes means a small company. Two regions with Kubernetes and a mesh need a team that probably doesn't exist.

**No failure.** What does a rider see when the server can't be reached? That's the question of this system: the bike must lock, and the rental must end, without network. It needs a buffer in the bike and an endpoint that accepts late and repeated messages.

**Better opening:** "200 messages a second and one city. I'd run one region with three zones, managed containers and one managed Postgres with a standby. Positions go through a queue, so a deploy or a database switch loses nothing. The two parts I'd go deep into are ending a rental when the bike is offline, and getting a new version onto the bikes safely, because that's a deploy we can't roll back by hand."

### Problem 2: Find what they share

A team shows this design for a clinic's booking system: three zones, 4 copies in each, a database with a standby, and a cache. The peak needs 8 copies. They say that it survives the loss of any zone. You may ask five questions. Which ones?

#### Solution

Capacity is fine: two zones have 8 copies left. So I'd look for shared parts and for the switch.

1. **"Through what do private servers reach the internet?"** If all three zones use one NAT gateway, losing its zone cuts calls to the reminder service and the login provider everywhere.
2. **"How many cache nodes, and what happens with an empty cache?"** One node is in one zone. If the database can't carry the load without the cache, the cache is a hidden single point.
3. **"What do the copies do while the database switches?"** They need short timeouts, new connections by name and not by a remembered address, and a limit on retries.
4. **"What does the health check test?"** If `/health` asks the database, all 12 copies become unhealthy during the switch. Many platforms then stop and replace all of them at once.
5. **"When did you last try it?"** If the answer is "never", the first four are guesses.

Each of these is a line in the "break it" step. None of them is visible in a drawing with three neat zones.

## Recap

- Six steps: requirements 7 minutes, numbers 4, drawing 9, break it 7, deep dives 11, run it 7.
- Ask what downtime costs, how much data may be lost, and who runs it.
- Each number ends in a decision. With three zones, each must hold half of the peak.
- Draw three paths: the request, the change, the person.
- On each arrow: port, identity, timeout.
- Take parts away yourself. Deploys and people fail more often than zones.
- A standby copies mistakes. A backup is a separate box with a tested restore.
- A deep dive is a mechanism with times and numbers, not a product name.
- Name the failure you decided not to survive, and who agreed to it.
- End with the largest cost, what makes it grow, and what would change your mind.
