---
title: Design a Highly Available Web Platform
summary: "A web shop on AWS that survives the loss of a zone: capacity for the bad day, what all zones secretly share, a database switch that clients notice, deploys, a restore, and a bill of about 6,000 dollars."
level: senior
tags: [system-design, aws, high-availability, disaster-recovery, cost]
checked: 2026-12-27
---

## Overview

> "Design the infrastructure on AWS for an online shop that sells bicycles and parts. It must not go down."

Suppose a team has built it with three zones, a standby database and twelve servers. One Tuesday they cut off a zone on purpose. The notes of such a test could look like this. It's an example, not a measurement:

```text
10:00:00  test: zone a is cut off
10:00:40  load balancer: 4 of 12 servers unhealthy, removed
10:01:35  database: standby in zone b is the new primary
10:02:10  GET /bikes/roadster       200 in 90 ms
10:02:10  POST /orders              504
10:02:10  log, zones b and c: payment provider, connect timed out
```

Servers, database and load balancer did what the drawing promised. Yet nobody could buy anything. The private servers in all three zones reached the payment provider through **one NAT gateway**, and it stood in zone a. Somebody had saved 66 dollars a month.

That is the real subject of this case. "Three zones" is quickly drawn. The work is to find what the zones share, to have enough capacity on the bad day, and to know what each switch feels like for a customer.

Interviewers use it because it touches everything: network, compute, data, release and cost. Expect "zone a is gone, go on", "the database fails over, what do users see?", and "now with half the money".

The steps are those of the Infrastructure Design Framework topic.

## Step 1: Requirements

"It must not go down" isn't a requirement yet. Turn it into numbers that somebody agrees to.

| You ask | They answer | What it changes |
| --- | --- | --- |
| What costs money when it's down? | Checkout, about $4,000 of margin an hour in the evening | Checkout gets the strict target, the blog doesn't |
| May we lose an order after "thank you"? | Never | The database confirms only after two zones have it |
| What if the whole region is gone? | A few hours are acceptable | Restore elsewhere, no second running copy |
| Who runs it? | Six developers, on call in turns | Managed services |
| Special days? | Two sales a year, three times the evening | Capacity by plan |
| How often do you deploy? | About ten times a day | Deploys must be harmless |

**Targets:** checkout works 99.95% of the time, measured per month. In 30 days that leaves 21.6 minutes. For the loss of a zone: at most 2 minutes, no lost order. For the loss of a region or a deleted table: at most 5 minutes of data, and back in 4 hours.

**Out of scope:** the payment provider itself, the warehouse system, the design of the app.

> [!TIP]
> Say what 21.6 minutes means: "One database switch of two minutes is fine. One bad deploy that takes 25 minutes to notice and undo is not. So most of my budget will be spent on deploys, not on zones."

## Step 2: Numbers

A million visits a day, each with about 20 page and API requests and 20 pictures.

| Number | How | What it decides |
| --- | --- | --- |
| 230 page requests a second on average | 20 million / 86,400 | Small |
| 1,000 in the evening, 3,000 in a sale | Average x 4, then x 3 | We plan for the evening, and for a date |
| 400 and 1,200 reach our servers | The CDN answers 60% | The cache is a part of the capacity |
| 7 and 20 tasks needed | One task handles 60 a second in a load test | The compute is cheap |
| 3,000 orders a day, less than one a second even in a sale | Given | The writes are tiny. One database |

A **task** is one running copy of our container, here with 1 vCPU and 2 GB.

Now the bad day. If one zone of three is gone, the other two must carry the peak:

```python
from math import ceil

def tasks(rps, per_task, zones):
    """Tasks to run so that the peak still fits after losing one zone."""
    in_one_zone = ceil(ceil(rps / per_task) / (zones - 1))
    return in_one_zone * zones

for rps in (400, 1200):
    print(rps, {z: tasks(rps, 60, z) for z in (2, 3)})
# -> 400 {2: 14, 3: 12}
# -> 1200 {2: 40, 3: 30}
```

So **12 tasks** on a normal evening, and **30** before a sale starts. With two zones it would be 14 and 40.

The CDN line hides a risk. If its hit rate falls from 60% to 30%, for example after someone adds a tracking parameter to all addresses, our servers get 75% more requests without one new customer. So the hit rate gets a graph and an alert.

## Step 3: The drawing

```mermaid
flowchart TD
  U["Browser or app"] --> CDN["CloudFront with firewall"]
  CDN -->|pictures| S3["S3"]
  CDN -->|pages, API| ALB["Load balancer, zones a b c"]
  ALB --> T["Shop tasks, 4 in each zone"]
  T --> C["Cache"]
  T --> DB["Postgres"]
  T --> Q["Queue"]
  DB -.- SB["Standby"]
  Q --> W["Worker"]
```

### The network, briefly

One VPC with a `/16`. In each of three zones there's a small public subnet and a large private one. Only the load balancer and the NAT gateways are in the public subnets. Tasks and data are private, and each layer accepts connections only from the layer before it: the database from the shop's security group on 5432, and from nothing else. The load balancer accepts only CloudFront, or anybody could walk around the firewall.

The way out needs the same care as the way in. Each private subnet leaves through a NAT gateway **in its own zone**:

```hcl
resource "aws_nat_gateway" "zone" {
  for_each      = local.zones
  subnet_id     = aws_subnet.public[each.key].id
  allocation_id = aws_eip.nat[each.key].id
}

resource "aws_route_table" "app" {
  for_each = local.zones
  vpc_id   = aws_vpc.shop.id
  route {
    cidr_block     = "0.0.0.0/0"
    nat_gateway_id = aws_nat_gateway.zone[each.key].id
  }
}
```

The bug from the opening is one word: `aws_nat_gateway.zone["a"].id`. The plan is valid and everything works, for months. Since November 2025 there's another way: a **regional** NAT gateway, one object that covers all zones. It costs the same per active zone, and there's no wrong route to write.

Traffic to S3 doesn't need NAT at all. A gateway endpoint for S3 is free, and it takes picture uploads and container image layers off the NAT bill.

### Why these boxes

**Tasks on ECS with Fargate.** One product, six developers, nobody who wants to patch machines or upgrade a cluster. If the company already had a good Kubernetes platform, I'd use that. Lambda would also work for the traffic, but a steady evening load is cheaper on tasks, and the team knows containers.

**RDS for PostgreSQL, Multi-AZ.** A standby in another zone gets each write before the commit is confirmed. It isn't readable. It only waits. Where it stands compared with the alternatives:

| Option | Switch | Read from the copy | Choose it when |
| --- | --- | --- | --- |
| Multi-AZ instance | 60 to 120 s | No | Simple, enough here |
| Multi-AZ cluster | Under 35 s, typically | Yes, 2 copies | Two minutes are too long |
| Aurora with a replica | Under 60 s, often under 30 s | Yes, up to 15 copies | Many reads, growth, higher price is fine |

**A queue behind the order.** The customer needs to know that the order is saved. The mail and the message to the warehouse can wait. If the mail provider is down for an hour, the queue holds a few hundred mails and hardly anybody notices.

**A cache, but not as a crutch.** It holds product pages and prices for some seconds. The design rule: with an **empty** cache, the database must survive a normal evening, slower but alive.

### One order, from tap to disk

The app sends `POST /orders` with an id that it made itself. CloudFront passes it on without caching. The load balancer picks a task. The task checks stock and saves the order as "pending". Then it calls the payment provider, with the same id and a timeout of 5 seconds. Then it marks the order as paid and adds an outbox row, in one transaction. The database answers when both zones have it. The customer sees "thank you", and a worker sends the mail later.

If we die between the payment and the last write, the pending order is still there, and a small job asks the provider what happened to this id.

Because the phone made the id, it may repeat the whole call after a timeout, and nobody pays twice. The Safe Retries topic in the System Design track explains that half. Here it matters because **each failover below ends in a retry**.

## Step 4: Break it

| Gone | Who notices | What the customer sees | What we do |
| --- | --- | --- | --- |
| One task | Health check, 30 s | Nothing, or one retry | Nothing |
| Zone a | Load balancer, RDS, our alarm | Browsing works. Checkout fails for 1 to 2 minutes | Stop deploys, watch |
| Cache | Latency alarm | Slower pages | Wait, warm up |
| Payment provider | Their error rate | "We've saved your cart" and a second provider, if there is one | Inform |
| Bad version | Canary | 5% of users for some minutes | Read the report |
| Orders table deleted | A person | Checkout closed | Restore, about an hour or more |
| Region | Everybody | Maintenance page | Restore in the second region |

Two of these lines deserve more than a table: the zone, and the deleted table. They are the deep dives.

## Step 5: Deep dives

### Zone a is gone, second by second

**0 to 40 seconds.** The load balancer still sends one of three new requests to zone a. They fail or hang. Then its health checks have failed often enough, and it stops. How long this takes is your setting: interval times number of failures. Below 20 seconds, a short pause of a healthy task starts to look like a death.

**0 to 2 minutes.** If the primary database was in zone a, RDS notices, promotes the standby and changes the DNS name to point to it. AWS gives 60 to 120 seconds as typical. A long recovery after a big transaction makes it longer.

**The part that teams forget: our own connections.** Each task holds a pool of open connections to a machine that has vanished. It didn't say goodbye, so no reset arrives. The task sends a query and waits for an answer that will never come.

Here is a small test: two clients ask once a second, and after 8 seconds the database is cut off the network.

```text
default settings        still waiting after 3 minutes
tcp_user_timeout=5000   ended 6 s after the cut:
  could not receive data from server: Connection timed out
```

With default settings Linux keeps sending the same packet for about 15 minutes. So the database is back after 90 seconds, and the shop stays down until someone restarts the tasks. That's why "we have a standby" isn't an answer.

```text
postgresql://shop@db.example.internal/shop
  ?connect_timeout=3&tcp_user_timeout=5000&keepalives_idle=10
```

(One line in reality. These names belong to `libpq`, the C library under `psql` and many drivers. Others, such as the Java driver, have their own `socketTimeout`.)

A `statement_timeout` doesn't help here. The **server** enforces it, and the server is gone. Also check that your runtime asks DNS again. An old Java setting can remember an address until the process restarts.

**After 2 minutes.** Two zones carry everything, with 8 of 12 tasks. That's enough for the evening because we planned it. Nothing had to start.

> [!SENIOR]
> Why not start 4 new tasks in zones b and c, and save the spare ones? Because on that day every customer in the region does it at the same minute. In October 2025, the first fault in us-east-1 was repaired after less than three hours, but launches of new EC2 instances kept failing for about eleven more. A design that keeps working with what is **already running** is called **statically stable**. Paying for 12 tasks where 7 are enough is the price of not depending on anybody's launch button.

### A zone that is only half broken

The clean cut is the easy exam. In real life a zone gets slow: 5% of packets lost, one disk system with high latency. Health checks pass, because each small check still gets through. The average error rate is 2%, and nobody knows why.

You need two things:

- **Metrics split by zone.** Error rate and latency per zone, on one graph. If one line leaves the other two, you have the answer in ten seconds.
- **A switch.** AWS has the **zonal shift**: you tell the load balancer to leave a zone, and it stops sending new traffic there. It's off by default and must be enabled for the load balancer beforehand. With **autoshift**, AWS does it when it sees a problem, and it practises each week for 30 minutes.

Leaving a zone is safe only with the spare capacity from step 2. So these two decisions belong together. If the primary database is in the bad zone, start its failover as well.

### Prove that zones are independent

Nobody finds a wrong route by reading. This script asks AWS for each private subnet: through which zone do you leave?

```python
import sys
import boto3

ec2 = boto3.client("ec2", region_name="eu-west-1")
only = [{"Name": "vpc-id", "Values": [sys.argv[1]]}]

subnets = ec2.describe_subnets(Filters=only)["Subnets"]
zone = {s["SubnetId"]: s["AvailabilityZone"] for s in subnets}
nats = ec2.describe_nat_gateways(Filters=only)["NatGateways"]
# a regional gateway has no subnet of its own
nat_zone = {n["NatGatewayId"]: zone.get(n.get("SubnetId"), "all zones")
            for n in nats}

for table in ec2.describe_route_tables(Filters=only)["RouteTables"]:
    ways_out = [r.get("NatGatewayId") for r in table["Routes"]]
    for link in table["Associations"]:
        home = zone.get(link.get("SubnetId"))
        for nat in filter(None, ways_out if home else []):
            ok = nat_zone[nat] in (home, "all zones")
            verdict = "ok" if ok else "DEPENDS ON " + nat_zone[nat]
            print(home, "leaves through", nat_zone[nat], verdict)
```

With the shortcut from the opening it prints:

```text
eu-west-1a leaves through eu-west-1a ok
eu-west-1b leaves through eu-west-1a DEPENDS ON eu-west-1a
eu-west-1c leaves through eu-west-1a DEPENDS ON eu-west-1a
```

A subnet without a route table of its own uses the main one, and this short version doesn't list it. A nightly run is a cheap guard. The real proof is still the test from the opening, each quarter, on a normal weekday morning. It isn't embarrassing that the first one failed. It would have been embarrassing in the sale.

### The deleted table

At 14:32 somebody runs a clean-up script against production, and 40,000 orders are gone. The standby deleted them at 14:32 too.

What we have: automated backups with a **point-in-time restore**. RDS keeps a daily snapshot and the log of all changes, and can build a **new** database as it was at 14:31. The latest moment you can choose is usually about five minutes ago.

The word "new" matters. The restore doesn't repair the old database. You get a second one, with another address, after half an hour or some hours, depending on size. Then there are two ways on:

1. **Everything is broken:** close checkout, let the shop point to the new database, and lose what came in after 14:31.
2. **Only one table is broken:** keep the shop running, copy the missing rows from the restored database, and keep the orders that arrived since.

The second one is usually better, and it needs a script that somebody has practised.

**For the region** we copy these backups automatically to a second region. Once a day, a snapshot also goes into a separate account, where the shop's own roles can't delete anything. The container images are copied as well, and the network and services are in Terraform. A restore there takes hours. That is exactly what was agreed in step 1.

> [!WARNING]
> A backup that was never restored is a hope. Once a month, a job restores the newest one, counts the orders of yesterday, writes down how long it took and deletes the copy. That number is your real recovery time.

### Deploy ten times a day without using up the budget

The pipeline builds one image and gets a short-lived role through OIDC. ECS then does a canary: 5% of the traffic goes to the new version for ten minutes, with alarms on its error rate and latency. If one fires, ECS goes back by itself.

What makes this harmless is the database rule: **the old version must be able to run on the new schema**. Add a column first, use it later, delete the old one weeks after. The Deployment Strategies topic has the details.

Two rules come from the zone problem. No deploy starts while a zone is missing, because a deploy needs spare capacity too. And check the connections: 30 tasks with a pool of 10 are 300, and during a deploy old and new run together, so up to 600.

## Step 6: Wrap-up

### What it costs

Rounded list prices for Virginia in December 2026, without discounts. The amounts for traffic, firewall, database disk and cache are assumptions to check in the calculator.

| Line, per month | Dollars | Grows with |
| --- | --- | --- |
| Pages and pictures to users, 30 TB | 2,430 | Picture size |
| CDN requests and firewall | 1,580 | Visits |
| Database, two copies and 500 GB | 815 | Almost nothing |
| Logs, 730 GB | 365 | Chatty developers |
| 12 tasks, on Arm | 350 | Peak |
| Cache, two nodes | 250 | Almost nothing |
| NAT in three zones | 165 | Calls to the outside |
| Load balancer | 90 | Requests |
| Backup copy in a second region | 60 | Data |
| **Total** | **about 6,100** | |

That's about 7 cents an order. Two things in this table surprise people.

**High availability is cheap here.** The spare tasks cost about $145, the standby $405 and two more NAT gateways $66. Together that's 10% of the bill, or about nine minutes of a lost evening.

**The largest line is pictures.** Smaller formats and longer cache times save more than any change to the servers. At this volume I'd also ask for a price based on a commitment, or look at CloudFront's flat plans.

### Is it finished?

**First release:** everything above, except autoshift and the second payment provider. **Watch:** successful orders per minute, compared with the same time last week. One alarm on that number finds more than fifty alarms on CPU.

**What I gave up.** A second running region: if ours is lost, we're away for hours. I'd change my mind if an hour cost ten times more, or if the shop sold in Asia too.

## Pitfalls and interview traps

> [!TRAP]
> **Three zones, one NAT gateway.** Private servers everywhere lose the way out when its zone fails. The product pages stay green, and checkout is dead. One per zone, or a regional one.

> [!TRAP]
> **"The autoscaler will replace the lost zone."** Everybody asks for machines at that minute, and it takes minutes even on a good day. Run the spare capacity all the time.

> [!TRAP]
> **Trusting the failover and not the client.** The database is back in 90 seconds, and the pool waits on dead connections for 15 minutes. Set TCP and connect timeouts in the client, and test it.

> [!TRAP]
> **A health check that asks the database.** During the switch, all tasks in all zones report unhealthy at once. An AWS load balancer then sends traffic to all of them anyway, but ECS starts to stop and replace healthy tasks. The check should test the task, not its dependencies.

> [!TRAP]
> **Calling the standby a backup.** It repeats a `DELETE` in the same moment. Only a restore to an earlier time brings rows back.

> [!TRAP]
> **Two active regions as an opening move.** It doubles cost and changes how the application writes data. Offer it when a requirement asks for it.

## What each level covers

### Mid-level

- **Requirements:** Asks for downtime and data loss.
- **Drawing:** Load balancer, tasks in several zones, private database with a standby.
- **Drawing:** Keeps the database out of public subnets and opens only the needed ports.
- **Failure:** Knows that health checks remove a broken task.
- **Deploy:** Rolling update without a stop.

### Senior

- **Numbers:** Calculates the tasks for the peak with one zone missing.
- **Failure:** Looks for what all zones share: NAT, cache, certificate, a dependency.
- **Deep dives:** Explains the database switch from the client's side, with timeouts and retries.
- **Deep dives:** Separates standby from backup and describes a restore in practice.
- **Cost:** Names the largest lines and the price of the high availability itself.
- **Operations:** Plans a regular test with a real zone cut off.

### Staff

- **Requirements:** Turns "must not go down" into a budget and says what it will be spent on.
- **Failure:** Designs so that nothing must be started on the bad day.
- **Deep dives:** Brings up the slow zone, and who may decide to leave it.
- **Organisation:** Makes the zone test and the restore test a standard for all teams.
- **Trade-off:** Says which failure isn't covered, what covering it would cost, and who accepted it.

## Interview questions

### Q1. Why three availability zones and not two?

Mainly because of the spare capacity. If one zone fails, the rest must carry the whole peak. With two zones, each has to be able to carry 100%, so I pay for 200%. With three, each carries half, so I pay for 150%.

There's a second reason. Systems that vote, such as etcd or some databases and queues, need a majority. With two places, losing one can mean losing the majority. With three, two are left.

And during planned work in one zone I still have two others.

A fourth zone reduces the spare capacity a bit more, to 133%, but it adds traffic between zones and more parts. Some regions offer only three. For a small system with low targets, two zones are fine, as long as I don't pretend that each can run at 70%.

### Q2. The primary database fails. What happens, and what do users see?

With a Multi-AZ instance on RDS, the standby in another zone has every confirmed write. AWS detects the failure, promotes the standby and changes the DNS record. That typically takes one to two minutes.

In that time, everything that writes fails. Pages from the CDN and the cache still work.

Then it depends on our code. Connections to the old machine are dead, but nobody tells us. Without a TCP timeout the pool can wait for many minutes. So I set short connect and TCP timeouts, let the pool drop broken connections, and use the DNS name with a fresh lookup.

The app keeps the cart, shows a short message, and repeats the order with the same id. So the customer waits and doesn't pay twice.

I'd test this with a forced failover on a quiet morning, with traffic running.

### Q3. Why not let autoscaling replace the capacity of a failed zone?

Because it needs exactly the thing that's under stress. When a zone fails, thousands of customers ask for new machines in the other zones in the same minutes. Launching may be slow or refused.

Even if it works, it's late: the metric must rise, the autoscaler must react, the task must start and warm up. That's minutes at the worst moment.

So I keep enough running that two zones can carry the peak. For three zones, that's 50% more. The system then survives without any action, which is called static stability.

Autoscaling stays on for growth and normal peaks. And if money is tight, I can choose: full reserve for checkout, less for the parts that may be slow for a while.

### Q4. How do you lay out the network for such a platform?

One VPC with an address range that the company hasn't used. In each of three zones, a public and a private subnet, the private ones much larger, because each task needs an address.

Public subnets hold only the load balancer and the NAT gateways. Everything else is private. Security groups form a chain: internet to load balancer on 443, load balancer to tasks on the app port, tasks to database on 5432. I refer to the groups by name, not to address ranges.

For the way out, each private subnet uses NAT in its own zone, or a regional NAT gateway. S3 gets a free gateway endpoint, so that traffic doesn't pay for NAT.

Engineers don't get in through an open SSH port. They use a session through the cloud's own service, with their company login.

### Q5. Containers on ECS, Kubernetes, plain EC2 or Lambda: which one for a web shop with six developers?

I'd start with ECS on Fargate. The team ships containers, gets health checks, canary deploys and scaling, and has no machines or cluster versions to look after.

Kubernetes gives more, and wants more: two or three upgrades a year, add-ons, somebody who knows it. For one product that isn't worth it. If the company already runs a good platform, I'd join that.

EC2 makes sense for special hardware or a very large steady load, where the lower price pays for the work.

Lambda is strong for rare or very uneven load and for small event handlers. For a shop with a steady evening, tasks are cheaper, and database connections are easier to control. I'd still use Lambda for small jobs, such as resizing pictures.

The decision isn't for ever. A container image and Terraform make the step from ECS to Kubernetes a project of weeks, not a rewrite.

### Q6. What is wrong with this setup?

```text
3 zones, desired tasks: 3, one per zone, CPU at the peak 70%
Health check: GET /health, queries database and payment provider
Deployment: minimum healthy 0%, maximum 100%
Database: Multi-AZ, automated backups kept for 1 day
```

If a zone fails, two tasks get the work of three. 70% becomes 105%, so they're overloaded.

The health check tests other systems. If the payment provider is slow, all tasks become unhealthy, and ECS stops and replaces them again and again. So even pages that need no payment fail.

"Minimum healthy 0%" lets a deploy stop all tasks before new ones are ready. Each deploy is a short outage.

One day of backups is too little. If somebody deletes data on Friday evening and it's noticed on Monday, there is nothing to restore.

I'd run more and smaller tasks, for example nine, so that six carry the peak. The health check answers only for the task itself. The deploy keeps 100% healthy and adds new tasks first. And backups go to 30 days, with a copy in another region and a tested restore.

### Q7. How do you deploy many times a day without downtime?

Three parts. The service, the data and the decision.

For the service: new tasks start next to the old ones, pass their check, get traffic, and only then do old ones stop. They get a stop signal, finish their requests and leave. I send 5% first and compare errors and latency for some minutes before more follows.

For the data: every change to the schema is made so that the old version still works. First add, then use, then remove weeks later. Large changes run in small batches outside the deploy.

For the decision: a machine compares the numbers and goes back by itself. People are too slow and too hopeful.

A deploy also needs room, since old and new run together. So I check the number of database connections, and I don't deploy while a zone is missing.

### Q8. One zone is slow but not down. How do you notice, and what do you do?

The health checks pass, so nothing happens by itself. In the total numbers I see perhaps 2% errors and a higher p99, which looks like a bug.

So I split the main metrics by zone: errors and latency at the load balancer, and calls from tasks to the database. If one zone stands out, it's a zone problem.

Then I leave it. On AWS I use a zonal shift for the load balancer, which I've enabled and practised before. If the primary database is there, I trigger a failover to the standby. I don't wait to understand why. The spare capacity is there for this.

Before that I check that the other zones really have the room. After the shift I watch the error rate, stop deploys, and return only when the numbers of that zone, with a little test traffic, have been good for a while.

### Q9. How do you prepare for a sale that brings three times the traffic at ten o'clock?

I treat it as a planned event with a date.

Weeks before, a load test with the real mix of pages and orders, up to the expected number plus a margin. It usually finds the database or an outside provider, not the tasks. I ask the payment provider for their limits and check our quotas at AWS.

A day before, no more deploys except fixes. An hour before, I raise the tasks to the full number, including the reserve for a lost zone, and warm the caches. I don't rely on the autoscaler for the first minutes.

For the case that it's more than we planned: a waiting page in front of checkout, a flag that switches off recommendations and other expensive extras, and longer cache times.

During the sale, one person leads, and one screen shows orders per minute. Afterwards we go back down, and write down what was close to its limit.

### Q10. The region is gone. What is your plan, and how do you decide how much to prepare?

I decide by price. If the shop loses $4,000 an hour, a four-hour stop costs about $16,000. A small running copy in a second region may cost $1,000 a month, plus the work to keep it in step. If we expect to lose a region once in ten years, that's $120,000 against $16,000.

So I choose backup and restore. Database backups and images are copied to a second region, with a daily snapshot in a separate account. The infrastructure is code with the region as a variable. The runbook has an order: network, database restore, secrets, services, test order, then DNS.

We practise it twice a year and measure. If it takes nine hours and we agreed on four, I first improve that, before I think about a warm copy.

Two details matter. DNS changes must not depend on the lost region, so I prepare that part in advance. And I check quotas there, because a fresh region may allow far fewer machines than we need.

### Q11. Your design costs 6,000 dollars a month, and you're asked to halve it. What do you change?

I look at the largest lines first, not at the easiest ones. Here that's traffic to users and CDN requests, about two thirds of the bill.

Modern picture formats, right sizes for phones and longer cache times might halve the bytes. Then I'd compare a flat plan or a commitment with paying per gigabyte. That may already be a third of the total, and customers get faster pages.

Next: logs. Keep errors and a sample of the successful requests. Then a one-year commitment for database and tasks, since they run all the time anyway.

What I leave: spare tasks, standby and NAT per zone cost about 10% together. Removing them saves little and brings back a full outage when a zone fails.

If it still isn't half, I say so, and show which promise would have to go, with its price.

### Q12. How do you prove to management that the shop reaches 99.95%?

I measure what a customer feels: the share of order attempts and page requests that succeed within a time limit, seen at the edge and not on our servers. If the load balancer is unreachable, our servers have no errors at all.

99.95% over 30 days is 21.6 minutes, or 5 of 10,000 attempts. I prefer counting attempts, because a minute at eight in the evening weighs more than one at four in the morning.

I show it as a budget: how much is used, and on what. Often it's deploys and an outside provider, not hardware. That tells us where to work.

And I add the evidence for the rare cases: date and result of the last zone test, and the time of the last restore. A good number in a quiet quarter says little about the day that isn't quiet.

### Q13. The payment provider is down for two hours. What can the infrastructure do about it?

First, keep the damage small. Calls to the provider get a short timeout and a circuit breaker, so that tasks don't all wait for it. Otherwise the whole shop becomes slow because of one dependency, and even product pages fail.

Second, offer something. If the business agrees, we accept the order, reserve the goods and ask for the payment later by link. Or there's a second provider, switched on with a flag. That's a product decision with costs, so it must be prepared before.

Third, tell people. A clear message at checkout, a note for support, and a status page.

When the provider returns, all waiting orders shouldn't arrive in one second. The worker sends them slowly, each with its id, so that nothing is charged twice.

For the target, I'd count these hours openly. If the provider promises 99.9%, our checkout can't promise 99.95% with this provider alone.

## Recap

- Turn "must not go down" into minutes per month, lost data per failure, and who runs it.
- With three zones, run 150% of the peak all the time. Nothing should have to start on the bad day.
- Look for what the zones share: NAT, cache, certificates, one provider.
- One NAT gateway per zone or a regional one. S3 goes through a free endpoint.
- A Multi-AZ switch takes 60 to 120 seconds. Without TCP timeouts, your own pool can wait far longer.
- Health checks for the load balancer test the task, not its dependencies.
- Metrics per zone and a practised zonal shift handle the zone that is only slow.
- A standby isn't a backup. A restore makes a new database. Practise and time it.
- High availability was about 10% of this bill. Pictures were the largest line.
- Cut a zone off on purpose each quarter, on a normal weekday morning.
