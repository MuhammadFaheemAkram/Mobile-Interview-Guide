---
title: Subnets, Capacity and Cost Exercises
summary: "Fourteen calculations that come up in DevOps interviews and in real work: addresses, pods, connections, queues, disks, transfer times and bills, each with the full steps."
level: advanced
tags: [estimation, subnets, capacity, cost, interview-practice]
checked: 2026-12-27
---

## Overview

A deployment starts at noon, and at three it's still running. There are 40 old containers and 19 new ones, and the twentieth can't start. CPU is fine, memory is fine, the image is good.

The containers run on AWS Fargate in one subnet, `10.20.4.0/26`. Each container gets its own address.

```text
/26                         64 addresses
kept by AWS                - 5
old containers             -40
left for new ones           19
```

The service uses blue/green deployment: the complete new set must be healthy before users move to it, and only then does the old set stop. So for a few minutes it needs 80 addresses, and there were never more than 59. For months it had worked, because there were fewer than 30 containers.

Somebody could have found this with one subtraction, on paper, a year earlier. That's what these exercises are for.

Interviewers use such questions as a warm-up or in the middle of a design round: "How many pods fit? What does that cost? How long until the queue is empty?" They don't want five decimal places. They want to hear your assumptions, a result of the right size, and the sentence after the number: **"so we need..."**.

Try each one on paper first. The solutions show the steps, and short Python code checks the arithmetic. Prices that are marked "suppose" are invented and only close to real ones. The others are from AWS for Virginia in December 2026.

## How to calculate aloud

Five steps, always the same:

1. **Repeat the question** with its unit: "you want servers at the peak".
2. **Say what you assume**: "I take 100,000 seconds for a day".
3. **Calculate in small steps**, with round numbers.
4. **Check the size** in a second way. Can one server really do 80,000 requests a second?
5. **Say what follows**, and which assumption worries you.

```mermaid
flowchart TD
  A["Unit and assumptions"] --> B["Small steps, round numbers"]
  B --> C{"Does the size make sense?"}
  C -->|no| A
  C -->|yes| D["So we need this, and I'd measure that"]
```

### Numbers to know by heart

| What | Value |
| --- | --- |
| A day | 86,400 seconds, say 100,000 |
| A month | 730 hours, 2.6 million seconds |
| 1 request a second | 2.6 million a month |
| 1 gigabit a second | 125 MB a second at most |
| 1 MB a second | 2.6 TB a month |
| /24, /26, /28 | 256, 64, 16 addresses |
| AWS keeps in each subnet | 5 addresses |

> [!TIP]
> Powers of two are the only thing to learn for subnets. Each step smaller in the number after the slash doubles the size: /28 is 16, /27 is 32, /26 is 64, /25 is 128, /24 is 256, /23 is 512, /22 is 1,024.

## Interview questions

### Q1. The deployment that stops at 19

A service with 40 containers runs in a `/26` subnet on AWS, and each container needs its own address. Deployments are blue/green: all 40 new containers must run before the old ones stop. How big must the subnet be? You can't make the subnet larger today. What can you do right now?

#### Solution

At the worst moment, 80 containers exist. AWS keeps 5 addresses, so 85 are needed. A `/25` has 128 and is enough. A `/26` has 64 and isn't.

I'd plan for growth and take a `/24`. If the service grows to 100 containers, a deployment needs 205 of its 256 addresses. Private addresses cost nothing, and changing a subnet later means moving everything in it.

**Today**, without a new subnet: roll the stuck deployment back, then switch this service to a rolling update, which replaces the containers in groups, and limit the extra ones. In ECS that's `maximumPercent`. Its default is 200. At 125, at most 10 extra ones run, so 50 + 5 = 55 addresses fit into 64. The deployment takes longer, in about four waves, and old and new versions serve users side by side meanwhile.

**This week**: add a second subnet in another zone to the service. That gives room, and survives the loss of a zone, which one subnet never could.

What to say at the end: "The number of addresses is a limit like CPU, so I'd put an alert on free addresses in each subnet."

### Q2. The smallest block that fits

Which is the smallest subnet on AWS for 25, 120, 250, 300 and 1,000 machines?

#### Solution

Add 5, then take the next power of two. The number after the slash is 32 minus the power.

```python
from math import ceil, log2

for machines in (25, 120, 250, 300, 1000):
    bits = ceil(log2(machines + 5))
    print(machines, f"/{32 - bits}", 2**bits - 5, "usable")
```

```text
25 /27 27 usable
120 /25 123 usable
250 /24 251 usable
300 /23 507 usable
1000 /22 1019 usable
```

The interesting ones are 120 and 250. They fit, but almost exactly. A rolling update or one more load balancer address breaks them. So the answer in real life is one size larger each time.

Say the difference: "The smallest that fits is a `/24`. What I'd choose is a `/23`."

### Q3. Five teams, one block

You get `10.30.4.0/22`. Five teams need 400, 200, 100, 50 and 20 addresses, all blocks separate. Find a plan. What is left?

#### Solution

A `/22` has 1,024 addresses, from `10.30.4.0` to `10.30.7.255`. Add 5 and round up: 512, 256, 128, 64, 32. That's 992 in total, so it fits, with 32 left.

The trick is the order. A block must start at a multiple of its own size. If you place the **largest first**, each next one automatically starts in the right place:

```text
10.30.4.0/23      512    team 1 (400)     10.30.4.0 - 10.30.5.255
10.30.6.0/24      256    team 2 (200)
10.30.7.0/25      128    team 3 (100)     .0   - .127
10.30.7.128/26     64    team 4 (50)      .128 - .191
10.30.7.192/27     32    team 5 (20)      .192 - .223
10.30.7.224/27     32    free             .224 - .255
```

In another order you can get holes. If somebody gives team 5 the block `10.30.4.0/27` and team 4 `10.30.6.0/26`, both halves of the `/22` are touched, and there's no place left for the `/23`, although 928 addresses are free.

Then the honest part: 97% of the block is used on the first day. I'd ask for a `/21`.

### Q4. Do these networks overlap?

A company wants to connect four networks: `10.0.8.0/21`, `10.0.12.0/22`, `10.0.16.0/20` and `10.0.32.0/19`. Which pairs overlap?

#### Solution

Write down where each one begins and ends in the third number. The width is 2 to the power of (24 minus the prefix):

| Network | Width | Third number |
| --- | --- | --- |
| 10.0.8.0/21 | 8 | 8 to 15 |
| 10.0.12.0/22 | 4 | 12 to 15 |
| 10.0.16.0/20 | 16 | 16 to 31 |
| 10.0.32.0/19 | 32 | 32 to 63 |

Only the first two overlap. The `/22` lies completely inside the `/21`. The others touch, but don't overlap: 15 ends and 16 begins.

```python
from ipaddress import ip_network
from itertools import combinations

nets = map(ip_network, ("10.0.8.0/21", "10.0.12.0/22",
                        "10.0.16.0/20", "10.0.32.0/19"))
for a, b in combinations(nets, 2):
    if a.overlaps(b):
        print(a, b)            # -> 10.0.8.0/21 10.0.12.0/22
```

What it means: these two can't be connected directly, for example with VPC peering. One of them has to move, or a NAT stands between them. Four lines like these belong in the pipeline that creates networks.

### Q5. How many pods fit on this node?

A Kubernetes node on EKS is an `m5.large`: 2 CPUs, 8 GiB of memory, 3 network interfaces with 10 addresses each. After what the system keeps, 1.9 CPUs and 7 GiB are free for pods. A pod asks for 100m CPU and 300 MiB. The default network plugin gives each pod an address of the VPC. How many of your pods fit?

#### Solution

Calculate each limit alone, then take the smallest:

```python
addresses = 3 * (10 - 1) + 2         # the formula from the EKS guide
cpu = int(1900 / 100)
memory = int(7 * 1024 / 300)
print(addresses, cpu, memory)        # -> 29 19 23
```

**19 pods, and CPU decides.** But each node also runs pods of the system, for logs, network and metrics. If there are 5 with 300m together, 1,600m remain, so 16.

Where does the formula come from? One address of each interface is for the node itself. The 2 are for system pods that use the node's own address.

The better answer continues: is the 100m request right? If the pods really use 40m, the node is mostly idle and the request should go down. Then memory becomes the limit, and at 200 MiB the addresses. A change in one number moves the limit to the next.

If addresses are the limit, prefix delegation gives a node many more. But the subnet must have them too.

### Q6. The push message

A shopping app sends a push message to 900,000 people at 18:00. Suppose 6% open it, and half of those within the first two minutes. Opening the app makes 5 requests. A server can handle 250 a second well. Normal load is 300 a second. How many servers do you need?

#### Solution

```python
opens = 900_000 * 0.06 / 2                 # in two minutes
average = opens * 5 / 120
peak = average * 2 + 300                   # not even: assume twice the average
print(opens, average, peak, peak / 250)    # -> 27000.0 1125.0 2550.0 10.2
```

About 2,550 requests a second at the top, so 11 servers. With one more zone that may fail, I'd take 18 in three zones: 12 remain if one is lost.

The factor 2 is my own guess, because people don't open evenly. I'd say that aloud, and ask for the graph of the last campaign.

Then I'd question the peak itself. **Send the message in ten waves over 20 minutes**, and the same campaign adds about 250 requests a second. That costs nothing and saves the servers. It's the answer that shows experience: change the demand before you buy for it.

### Q7. Too many connections

An API runs with up to 30 pods. Each has 2 processes with a pool of 5 connections and an overflow of 5. During a deployment, 25% extra pods run. Postgres allows 300 connections and keeps 3 for administrators. Does it fit?

#### Solution

The maximum for each process is pool plus overflow:

```python
from math import ceil

pods = 30 + ceil(30 * 0.25)
print(pods, pods * 2 * (5 + 5))      # -> 38 760
```

760 connections against 297. In normal hours nobody notices, because the pools are never full at once. On a day with slow queries, all of them fill, and the database refuses new connections, for the migration tool and the admin's laptop too.

Now ask what's needed. Suppose 1,500 requests a second, each holding a connection for 20 ms. Little's law: 1,500 x 0.02 = **30** connections busy on average. So 760 was never necessary.

What to change: a pool of 3 without overflow gives 38 x 2 x 3 = 228 at most, and it fits. Or put a pooler such as PgBouncer in front, so that many pods share about 60 real connections. Don't simply raise the limit of Postgres to 800. Each connection is a process with its own memory, and hundreds of active queries on a few CPUs only slow each other down.

### Q8. When is the queue empty again?

An order queue gets 120 messages a second. The workers can do 160. After a bad release, they do nothing for 90 minutes. How long until the queue is empty after the repair? The team wants it done in 45 minutes. How much worker capacity does that need?

#### Solution

```python
backlog = 120 * 90 * 60
print(backlog)                               # -> 648000
print(backlog / (160 - 120) / 3600, "h")     # -> 4.5 h
print(backlog / (45 * 60) + 120)             # -> 360.0
```

**4.5 hours**, three times as long as the outage. Many people divide by 160 and say "about one hour". But new messages don't stop. Only the difference, 40 a second, eats into the pile.

For 45 minutes, the workers need 360 a second, a bit more than twice as many. Before you start them, look at what they call: can the database and the mail provider take three times the usual load? Otherwise you repair the queue and break the next thing.

The number to remember is the **spare share**. Workers at 75% use need 3 minutes for each minute of outage. At 90% it's 9 minutes.

Also ask how long messages live. With a retention of 4 days there's no danger. And which orders are still useful after 90 minutes? A "your driver is near" message can be thrown away.

### Q9. When is the disk full?

A server has a 500 GB disk. At 08:00 it's 71% full, at 14:00 it's 77%. The alert fires at 90%. When does it fire, when is the disk full, and is the alert good?

#### Solution

6% in 6 hours are 1% an hour, 5 GB.

- The alert comes at 90%, 13 hours after 14:00: **03:00 at night**.
- Full at 100%, **13:00 tomorrow**.

So the alert leaves 10 hours to react. It's a good amount of time, but it wakes somebody for a problem that could wait until the morning.

A better alert asks about time, not percent. "Full in less than 24 hours" makes a ticket, here on the same afternoon. "Full in less than 4 hours" wakes somebody. Prometheus has `predict_linear` for this. A disk of 20 TB that is 91% full and grows by 1 GB a day needs nobody. A small one at 60% that fills in 40 minutes needs somebody now.

Then ask what grows. 5 GB an hour of logs are 1.4 MB a second. That's probably a debug setting which somebody forgot. Cleaning the disk repairs tonight. The setting repairs it.

### Q10. Moving 30 TB

A company moves 30 TB of files from its own data centre to the cloud. The line has 1 gigabit a second, and the office may lose at most half of it during the day. How long does it take? How do you handle the files that change meanwhile?

#### Solution

Suppose that 80% of a line is really usable. From 20:00 to 06:00 we take all of it, in the other 14 hours half.

```python
full = 1e9 * 0.8 / 8                         # bytes a second
one_day = full * 10 * 3600 + full / 2 * 14 * 3600
print(one_day / 1e12)                        # -> 6.12
print(30 / (one_day / 1e12))                 # -> 4.901960784313726
```

6.1 TB a day, so **about five days**. Add time for checking, and for many small files. A million files of 30 KB take much longer than one of 30 GB, because each one has its own start and end.

Changed files: copy in rounds. The first round takes five days, the second only what changed in those five days, the third what changed during the second. If 1% changes each day, the second round is 1.5 TB and takes six hours. The last one is minutes, and only for that do the users have to stop.

Don't forget the way back. If the move fails, how do changes in the new place get to the old one?

If the line were ten times slower, 50 days would be too long. Then you rent a faster line for the move, or carry the data there on a device, if your provider still offers that to new customers.

### Q11. The price of logs

An API gets 300 requests a second. Each one writes 5 log lines with 400 bytes. Taking logs into CloudWatch costs $0.50 a gigabyte. What does a month cost? What do you suggest?

#### Solution

```python
gigabytes = 300 * 5 * 400 * 86_400 * 30 / 1e9
print(round(gigabytes), round(gigabytes * 0.5))    # -> 1555 778
```

1,555 GB and **778 dollars a month**, and nobody has stored or read a line yet.

Is that a lot? Compare it with the servers. If the API runs on four small ones for 300 dollars, the logs cost more than the work that they describe. That sentence helps in any discussion.

What to do, best first:

1. **One line for each request instead of five**, with all fields in it. About 700 bytes instead of 2,000. That saves two thirds, and searching gets easier.
2. **Keep all errors and slow requests, and 10% of the good ones.** Together with the first step, you're below 60 dollars.
3. **A cheaper class** for logs that are rarely read. The infrequent access class costs $0.25.

And use metrics for counting. "How many requests failed?" shouldn't need a log search.

### Q12. Traffic between zones

A service calls another one 2,000 times a second. Each answer has 40 KB. Both run evenly in three zones, and calls go to a random copy. Suppose traffic between zones costs $0.01 per gigabyte in each direction, so $0.02 in total. What does a month cost?

#### Solution

A random copy is in another zone in two of three cases.

```python
per_second = 2_000 * 40_000                          # bytes
month = per_second * 730 * 3600 / 1e9                # GB
print(round(month), round(month * 2 / 3 * 0.02))     # -> 210240 2803
```

210 TB in a month, and **2,800 dollars** for traffic that never leaves the region. No server appears in this line of the bill, so teams find it late.

Three ways to reduce it:

- **Smaller answers.** Does the caller need 40 KB? Compression alone may bring it to 8 KB, and the cost to 560 dollars.
- **Stay in the zone** if a healthy copy is there. Kubernetes can prefer endpoints in the same zone. Then watch that one zone doesn't get too much load.
- **A small cache** in the caller, if the same answers repeat.

Don't solve it by going back to one zone. You'd save 2,800 dollars and lose the protection that the three zones were built for.

### Q13. Function or container?

An image service gets a steady stream of requests. Each one needs 120 ms and 512 MB. On AWS Lambda, a million requests cost $0.20, and a gigabyte-second $0.0000166667. The alternative is two containers that run all the time, with 1 CPU and 2 GB each. Suppose a CPU costs $0.04 an hour and a gigabyte of memory $0.0045. From how many requests on is the container cheaper?

#### Solution

```python
million = 0.20 + 1e6 * 0.120 * 0.5 * 0.0000166667
containers = 2 * (0.04 + 2 * 0.0045) * 730
print(round(million, 2), round(containers, 2))       # -> 1.2 71.54
print(round(containers / million, 1), "million")     # -> 59.6 million
print(round(containers / million * 1e6 / (730 * 3600), 1), "a second")
# -> 22.7 a second
```

Below about **60 million requests a month**, or 23 a second around the clock, Lambda is cheaper. Above it, the containers win.

Then check that two containers can do it. Lambda gives CPU in proportion to memory: a full CPU comes at about 1,769 MB, so 512 MB get 0.29 of one. If the 120 ms are pure CPU work, that's about 35 ms on a full CPU, or 28 requests a second. Two containers could do 57 at the very most. At 23 a second they're 40% busy, and one alone survives the loss of the other.

At 100 a second, the picture is different: the work needs 3.5 CPUs, so I'd run six containers for about 215 dollars. Lambda would cost about 315. **A comparison is only fair if both sides carry the same load.** Many candidates miss that.

Say what you left out: Lambda's free tier, and whatever stands in front. An HTTP API on API Gateway costs another $1.00 per million, which nearly doubles the Lambda side. Containers usually need a load balancer.

The rest isn't money: the first start of a function is slower, containers need patches and scaling rules. If the difference is 40 dollars a month, I'd choose what the team can run with less work.

### Q14. Is the second copy worth it?

A shop's database runs in one zone. A standby in a second zone would cost 650 dollars more a month. Last year, the database was down twice, for 3 hours and for 1.5 hours. The standby would shorten each case to about 2 minutes. The shop earns 40,000 dollars a day, and suppose 60% of customers who can't buy never come back for that order. Should they pay for it?

#### Solution

```python
hourly = 40_000 / 24
lost = (3 + 1.5) * hourly * 0.6
with_standby = 2 * 2 / 60 * hourly * 0.6
print(round(hourly), round(lost), round(with_standby))   # -> 1667 4500 67
print(650 * 12)                                          # -> 7800
```

The standby costs 7,800 dollars a year and saves about 4,400. By this calculation, **no**.

A good answer doesn't stop there. Which assumptions decide?

- **The average hour is wrong.** Outages like busy hours, because load causes many of them. If the peak hour earns 6,000 dollars, one bad evening of 3 hours costs 10,800 at 60%.
- **Two events are a very small sample.** In a bad year, a whole zone is away for a day.
- **People.** Two nights of work, support, and refunds are missing in the sum.
- **Would a standby have helped?** If one of the two outages was a bad migration, it wouldn't. The standby has the same wrong table.

So my answer: "On average hours it isn't worth it. With one outage at the peak it is. I'd look at when and why the two happened, and decide after that." This is the reason for the exercise: the number opens the discussion, it doesn't end it.

## Pitfalls and interview traps

> [!TRAP]
> **Bits and bytes.** Network lines are sold in bits, files are measured in bytes. 1 gigabit a second is 125 megabytes. A factor of 8 turns five days into fifteen hours, and the plan into nonsense.

> [!TRAP]
> **The average as the peak.** 10 million requests a day are 116 a second on average. In the evening it may be four times that. Ask for the shape of the day before you count servers.

> [!TRAP]
> **Dividing the backlog by the total speed.** New work keeps coming. Only the difference between output and input empties a queue.

> [!TRAP]
> **Forgetting the deployment.** Addresses, connections, memory and licences are needed for the old and the new version at the same time. Calculate for the ten worst minutes, not for the quiet state.

> [!TRAP]
> **Too exact.** "We need 10.2 servers and 2,803 dollars" sounds like someone who trusts their own guesses. Say "about 11" and "roughly 3,000", and name the guess that matters most.

> [!SENIOR]
> After each result, name the assumption with the largest effect and how you'd check it this week: "The factor 2 for the peak decides everything here. I'd take it from last month's campaign." That turns arithmetic into a plan.

## Recap

- AWS keeps 5 addresses in each subnet. Plan for the deployment, not for the normal day.
- Largest block first, and each block starts at a multiple of its size.
- For pods on a node, calculate addresses, CPU and memory separately. The smallest wins.
- Connections: pods x processes x pool, plus the extra pods of a rollout. Little's law shows how few are really needed.
- A queue empties with the difference between output and input. At 75% use, one minute of outage costs three.
- Disks: ask when it's full, not how full it is.
- Transfer time: bits to bytes, 80% of the line, copy in rounds.
- Logs, traffic between zones and idle capacity cost money without any server in sight.
- Compare two offers at the same load, and compare safety with the busy hour.
- End each calculation with "so", and with the assumption that you'd check first.
