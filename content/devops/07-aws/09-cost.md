---
title: Cost
summary: "How an AWS bill is made, where the surprises hide (logs, NAT, traffic, idle things), how to tag, warn and commit, and one bill worked through line by line down to the cost of an order."
level: core
tags: [aws, cost, finops, nat-gateway, savings-plans, tagging]
checked: 2026-12-27
---

## Overview

Somebody turns on debug logging in an API to find a problem. The problem is found within the hour. The setting stays. A month later, these two lines are in the bill:

```text
AWS Fargate (6 tasks, runs the whole API)      216 USD
CloudWatch, USE1-DataProcessing-Bytes        3,110 USD
```

Writing down what the servers do cost fourteen times as much as the servers. Each request had written 6 KB of log, at 400 requests a second. That's 6,221 GB in 30 days, and CloudWatch takes $0.50 for each GB it receives.

No alarm fired, because nothing was broken. That's what is special about cloud cost: **a mistake works perfectly and sends an invoice later.**

In a data centre, somebody signs an order before money is spent. In the cloud, each engineer spends money with a pull request. **FinOps** is the name for the habits that deal with this: engineers see the cost of what they build, and decide with it.

Interviewers don't want a list of prices. They ask "the bill went up by 40 percent, what do you do?" or "make this cheaper, without making it worse". They look for a method, a feeling for the big numbers, and the courage to say that some savings aren't worth it.

All prices here are for Virginia (`us-east-1`) in December 2026, before discounts. Other Regions have other prices and the same pattern.

## How it works under the hood

### Four meters

Every line in the bill is a quantity multiplied by a price. Nearly all belong to one of four meters:

| Meter | Example | Price |
| --- | --- | --- |
| Time that something exists | 1 vCPU on Fargate | $0.0405 an hour |
| GB that you keep | S3 Standard | $0.023 a month |
| Requests | HTTP API | $1.00 a million |
| GB that you move | To the internet | $0.09 |

The first meter has a trap: it counts **existence**, not work. A database that nobody asks and a load balancer without servers cost the same as busy ones.

It helps to know a few monthly sums by heart. A month has 730 hours, so **1 cent an hour is $7.30 a month**. A NAT gateway at $0.045 is $33 for each zone. A public IPv4 address is $3.65.

### Traffic is a map with prices

Moving data is the part that nobody draws. Put prices on your architecture picture:

```mermaid
flowchart TD
  I["Internet"] -->|in: free| A["Zone a"]
  A -->|out: 0.09| I
  A -->|0.01 each way| B["Zone b"]
  A -->|0.045| N["NAT gateway"]
  N --> S["S3 or internet"]
  A -->|0.02| R["Other Region"]
```

The numbers are dollars for one GB.

- **To the internet**: $0.09 at first, and the first 100 GB a month are free. Coming in is free.
- **Between zones**: $0.01 on each side, so 2 cents for a GB that crosses. Inside one zone, over private addresses, it's free.
- **Through a NAT gateway**: $0.045 for each GB, in both directions, **on top of** the traffic price.
- **To S3 and DynamoDB in the same Region**: free, if you use a gateway endpoint. Without one, private servers go through the NAT and pay for it.

The last point is the most common find in any AWS account. The endpoint costs nothing and is a few lines of Terraform.

### The usual suspects

| Surprise | Why it happens | What to do |
| --- | --- | --- |
| Logs | Debug level, kept for ever | Levels, sampling, retention |
| NAT data | S3, images, updates go through it | Endpoints, a registry cache |
| Idle things | Test systems at night, old disks | Schedules, clean-up |
| Too big | Sized for a peak that never came | Look at real use, go down |
| Metrics | An id as a label, $0.30 each | Few values for each label |
| Old versions | Paid extra support for old databases and clusters | Upgrade in time |

CloudWatch Logs has two prices: $0.50 to take in a GB, and $0.03 a month to keep it. The default retention is **never expire**. People set the retention and are surprised that the bill hardly moves: the expensive part was the taking in.

### Who spent it? Tags

A bill for 40 teams is useless until each line has an owner. A **tag** is a small label on a resource, such as `team = checkout`. Three facts about tags:

- You must **activate** a tag for billing, once, in the management account. Until then it isn't in the cost reports.
- It isn't applied to the past. A resource without the tag in March stays without it in March's bill. You can switch a key on for up to 12 months back, but only for resources that already had it.
- Some costs can't be tagged, such as parts of the traffic. You share them by a rule.

So put tags in the infrastructure code, in one place:

```hcl
provider "aws" {
  default_tags {
    tags = {
      team    = "checkout"
      service = "orders-api"
      env     = "production"
    }
  }
}
```

A separate account for each team and environment is better than any tag, because every line has an account. The two work well together.

### Warnings, and what they can't do

**AWS Budgets** sends a message when the cost passes a limit, or when the forecast says that it will. **Cost Anomaly Detection** learns the normal pattern and reports a jump. Both are free in their basic form.

Both work with data that is hours old, up to about a day. And neither stops anything by itself. A budget action can attach a policy or stop servers, but on a production system you won't want that.

For fast mistakes, use a technical alarm. "Bytes into CloudWatch Logs in the last hour" reacts the same afternoon. The debug setting from the opening costs about $104 a day, so one day late is fine. A script that starts large GPU servers in a loop is another matter: that needs limits, called **service quotas**.

### Discounts are a bet on the future

| You promise | You get | Good for |
| --- | --- | --- |
| Nothing | Full price | Unknown or short load |
| An amount an hour for 1 or 3 years | Up to 66 or 72 percent off | The load that is always there |
| That AWS may take it back | Up to 90 percent off | Work that can restart |

The middle row is a **Savings Plan**. A Compute Savings Plan works across EC2, Fargate and Lambda and gives up to 66 percent. A plan for one EC2 family in one Region gives up to 72. Databases have their own plan for one year: up to 35 percent for serverless ones, up to 20 for servers of a fixed size. The high numbers are for three years, paid in advance. Expect clearly less for one year.

You promise **dollars an hour**, day and night, used or not. So a rule follows: a discount of 28 percent pays off only for a server that runs more than 72 percent of the time.

The last row is **Spot**: spare capacity. AWS can take it back with two minutes' notice. It's fine for build runners, batch jobs, and a part of a stateless service. On Fargate, the discount is up to 70 percent.

The order matters: **switch off, make smaller, then commit.** If you commit first, you've promised to pay for the waste.

### One number that management understands

"The bill rose by 30 percent" can be good or bad news. If orders rose by 60 percent, you did well. So divide: **cost for one order**, one active user, one delivered film.

If that number falls while you grow, the architecture scales. If it rises, something grows faster than the business, usually logs, traffic or a database that everybody asks.

## In practice

### Ask the bill, not your memory

Group by service **and** usage type. The service alone says "EC2 - Other", which hides NAT, disks and traffic.

```python
import boto3

def top_lines(start, end, limit=6):
    ce = boto3.client("ce", region_name="us-east-1")
    answer = ce.get_cost_and_usage(
        TimePeriod={"Start": start, "End": end},   # End is not included
        Granularity="MONTHLY",
        Metrics=["UnblendedCost"],
        GroupBy=[{"Type": "DIMENSION", "Key": "SERVICE"},
                 {"Type": "DIMENSION", "Key": "USAGE_TYPE"}],
    )
    rows = [(float(g["Metrics"]["UnblendedCost"]["Amount"]), *g["Keys"])
            for g in answer["ResultsByTime"][0]["Groups"]]
    for cost, service, usage in sorted(rows, reverse=True)[:limit]:
        print(f"{cost:9.2f}  {service[:18]:18}  {usage}")
```

With the example bill below as test data:

```text
   750.00  AmazonCloudWatch    USE1-DataProcessing-Bytes
   697.88  Amazon Relational   Multi-AZUsage:db.r8g.xl
   354.60  Amazon Elastic Con  USE1-Fargate-vCPU-Hours:perCPU
   351.00  AWS Data Transfer   DataTransfer-Out-Bytes
   270.00  EC2 - Other         NatGateway-Bytes
   180.00  AmazonCloudWatch    USE1-TimedStorage-ByteHrs
```

Each call of this API costs one cent. A dashboard that refreshes every ten seconds has a cost problem of its own.

### One bill, worked through

A shop has 600,000 orders a month. Here is its bill, and what a week of work did to it:

| Line | Before | After |
| --- | --- | --- |
| Containers | $432 | $231 |
| Database with disk | $813 | $464 |
| Logs, taking in | $750 | $150 |
| Logs, keeping | $180 | $9 |
| NAT, hours | $99 | $99 |
| NAT, data | $270 | $68 |
| Out to the internet | $351 | $351 |
| Between zones | $160 | $160 |
| ALB, addresses, S3 | $125 | $125 |
| **Total** | **$3,180** | **$1,657** |

What changed, in the order of effort:

1. **Logs.** 1,500 GB became 300: no health checks, no request bodies, debug only for one user at a time. Retention went from never to 30 days.
2. **NAT data.** 4,500 of 6,000 GB were pictures and backups on their way to S3. A gateway endpoint made them free.
3. **Database.** The CPU never passed 15 percent, and memory was fine. One size down halves the price of the server.
4. **Containers.** From 12 to 8, after a look at the real load, and from x86 to ARM, which costs 20 percent less on Fargate.

The cost of an order fell from 0.53 cents to 0.28 cents. Nobody noticed anything, except the person who reads the invoice.

And what they left alone: three NAT gateways, one in each zone, because a zone failure shouldn't stop the shop. The traffic between zones, for the same reason. Compared with a single zone, that costs $226 a month. It's a decision, and it's written down.

### What an hour of care is worth

Before you start, do this sum. A saving of $30 a month is $360 a year. If it takes two days of an engineer, it never pays. The same two days on logs brought $9,250 a year.

So sort by dollars, take the first three lines, and stop when the next line isn't worth an afternoon.

### Switch test systems off

A week has 168 hours. A test system that runs Monday to Friday, 08:00 to 19:00, runs for 55. That saves **67 percent**, more than any discount plan, without a promise.

It works for containers and servers. An RDS instance can be stopped too, but AWS starts it again after 7 days, so the schedule must stop it each time.

> [!SENIOR]
> Ask who loses when you save. Two zones in place of three, no replica, shorter retention: each saves money and takes a risk. Write the risk next to the saving, and let the person who owns the product sign it. An engineer who removes a standby to save $174 a month and doesn't tell anybody has made a business decision alone.

## Pitfalls and interview traps

> [!TRAP]
> **Buying a Savings Plan as the first step.** It feels productive and takes ten minutes. If you then halve the servers, you pay for the other half until the plan ends.

> [!TRAP]
> **"Serverless is cheaper."** With little or uneven traffic, yes. At a steady high load, a million requests on API Gateway and Lambda can cost much more than a container that is busy all day. Do the sum for your traffic.

> [!TRAP]
> **One NAT gateway to save $66.** Then servers in the other zones pay 2 cents a GB to reach it. And if its zone fails, nobody has internet. It's fine for test systems. In production, look at the data first: endpoints often save more.

> [!TRAP]
> **Only looking at the total.** A saving in one place hides a leak in another. Look at the biggest lines and at the lines that grew most.

> [!TRAP]
> **Cost as an annual clean-up.** It comes back within months. Put the number where engineers look: a weekly message to the team's channel with its own top five lines.

## Interview questions

### Q1. The AWS bill rose by 40 percent in a month. How do you find out why?

I compare the two months in Cost Explorer, grouped by service, and look at the difference and not at the total. Then I group the service that grew by usage type, because "EC2 - Other" can be NAT traffic, disks or snapshots.

Next I switch to daily numbers. A step on one day points to a deploy or a new resource. A slope points to growth: data that is never deleted, or more traffic.

I check whether the business grew too. If orders rose by 40 percent, the cost of an order didn't change, and there's less to worry about.

When I have the day, I look at what was merged and created then. CloudTrail shows who created what. At the end I fix the cause and add an alert that would have caught it on day two.

### Q2. What are the typical hidden costs in AWS?

The ones that nobody draws in the diagram. First **logs**: CloudWatch takes $0.50 for each GB it receives, so a debug setting can cost more than the servers.

Second **traffic**: about 9 cents a GB to the internet, 2 cents in total between zones, and 4.5 cents through a NAT gateway on top.

Third **things that only exist**: test databases at night, disks of deleted servers, old snapshots, unused load balancers and public addresses.

Fourth **custom metrics** with too many label values, at 30 cents for each combination.

I'd look for them in that order. They can be a large part of a bill, and most can go without any effect on users. After that, the work gets harder: sizes, architecture, and contracts.

### Q3. Your NAT gateway costs $2,000 a month. What do you do?

The hourly price of three gateways is about $100. So the rest is data, at 4.5 cents a GB: over 40,000 GB. The question is where it goes.

VPC flow logs answer that, grouped by destination. Usually it's one of our own services: S3, the container registry, CloudWatch, or another AWS API.

For S3 and DynamoDB, a gateway endpoint is free and takes that traffic away at once. For others, an interface endpoint costs about 1 cent an hour in each zone and 1 cent a GB, so it pays off with volume.

If it's real internet traffic, I look at what is downloaded. Build machines that load the same packages each time need a cache. Containers that need to be reached anyway could have public addresses, with strict security groups.

### Q4. Explain On-Demand, Savings Plans and Spot.

On-Demand is the full price without a promise. I use it for new services and for peaks.

A Savings Plan is a promise to spend a certain amount for each hour, for one or three years. AWS gives a lower price for it, up to 66 percent with the flexible kind that covers EC2, Fargate and Lambda. I pay the amount also in hours when I use less.

Spot is spare capacity, up to 90 percent cheaper, and AWS can take it back with two minutes' notice. I use it for work that can be repeated, such as builds, batch jobs, and part of a stateless service with enough copies.

A normal mix: Savings Plans for the load that is there at 4 in the morning, On-Demand for the daily wave, Spot for batch work. The plan comes last, after I've removed waste.

### Q5. What is wrong with this savings proposal?

```text
1. Buy a 3-year Compute Savings Plan for 100% of today's use
2. Move to Graviton next quarter
3. Switch off test systems at night
4. Look for oversized instances
```

The order is upside down. It promises to pay for today's use for three years, and then steps 2 to 4 reduce that use. The savings of those steps would mostly be lost, because the promised amount is due anyway.

And 100 percent of today's use includes the daily peak. At night, a part of the promise buys nothing.

I'd do 4 and 3 first, since they need no contract. Then the move to Graviton, at least for the big services. Then I look at the lowest load of a normal month and commit to about that, for one year. We can add another plan later, but we can't give one back after the first days.

Three years only make sense for something that surely stays the same.

### Q6. How do you make teams responsible for their cost?

First they must see it. Each team has its own accounts, or tags that the infrastructure code sets by default. A resource without an owner is found by a check, and the pipeline refuses it.

Then the number goes to where they work. A weekly message with the team's five biggest lines and what changed is better than a dashboard that nobody opens.

Then they need a goal that isn't "spend less". I'd use the cost for one order or one user. A team may spend more when the product grows.

Shared costs, such as the cluster or the network, are divided by a simple rule that everybody knows. A rough rule that is accepted beats an exact one that is discussed for months. And I'd avoid blame: the first finding in each team is usually a missing default from the platform.

### Q7. Lambda or containers: which is cheaper?

It depends on how busy it is. Lambda bills for the time a request is running, and nothing in between. A container bills for each hour, also when it waits.

An example: a function with 1 GB of memory and 100 ms costs about $1.87 for a million requests, with $0.20 of that for the requests themselves. At one million a month, that's nothing, and the smallest pair of containers costs more. At 300 million a month, it's about $560. A few containers may carry that load for much less.

So I'd start with Lambda if the traffic is small or comes in bursts. When it's steady and high, I do the sum again.

The bill isn't everything. Lambda saves work on patches and scaling. A team of three should count its hours before it moves something to save $100.

### Q8. How do you find out if a server or a database is too big?

I look at two to four weeks of data, including the busiest day. For a server I need CPU and memory, and memory isn't in CloudWatch by default for EC2, so the agent must be there. For a database, also free memory, disk operations and connections.

If the CPU stays under 20 percent at the peak and memory isn't tight, I go one size down and measure again. AWS Compute Optimizer makes suggestions, and I use them as a list to check.

I'm careful with averages. An average of 10 percent can hide five minutes at 100 every hour.

And some systems are big on purpose: a database sized for a zone failure, or a service with a slow start. So I ask the owner before I touch it, do it in a quiet hour, and know how to go back.

### Q9. How would you keep a data-heavy product from paying too much for traffic?

I draw the path of a large file and write the price on each arrow. Often the same GB is paid several times: through a load balancer in another zone, through NAT, and then to the internet.

Big files should go straight from S3 through CloudFront to the user, not through our servers. Traffic from S3 to CloudFront is free, and CloudFront's price starts at $0.085 a GB in the United States and Europe, with the first terabyte a month free.

Then I make the files smaller: modern picture formats, compression, and a size that fits the screen. That's also faster for the user.

Inside the Region, I keep services that talk a lot in the same zone where the risk allows it. With large volume, I'd ask AWS for a private price, since list prices are only the start.

### Q10. The CFO wants 30 percent less by the end of the quarter. What is your plan?

I'd first split the goal into what is certain and what needs decisions.

Week one: the list of the twenty biggest lines, with owners. Waste goes first: idle systems, logs, old snapshots, NAT traffic to S3. Usually the first lines carry most of the money, so I'd check how far that gets us before I promise anything.

Weeks two to six: sizes and schedules, together with the teams. Then a one-year plan for the load that remains.

If that's not enough, the rest is a product decision: shorter retention, fewer environments, a feature that costs more than it earns. I'd bring those to the CFO with the price and the risk of each.

I'd say clearly what I wouldn't cut without a written decision: backups, the second zone, security logs. One outage can cost more than the saving.

> [!SENIOR]
> Add what stops it from coming back: a budget for each team, defaults in the modules (retention, endpoints, sizes), and a cost line in the design review. A saving without a new habit doesn't last.

### Q11. How do you estimate the cost of a system before it exists?

I start with the numbers of the product: users, requests a day, GB for each user. Then I go through the four meters: hours, stored GB, requests, moved GB.

I calculate the two or three largest parts carefully and guess the rest. For a normal web product, that's the database, the containers, and traffic or logs. I add 20 to 30 percent for what I forgot, and I say so.

Then I do it again for ten times the load. This shows which part grows faster than the users. A cost that grows with the square of something is a design problem that I want to find on paper.

I give a range, not one number, and the assumptions next to it. After the first real month, I compare. The difference teaches more than the estimate did.

### Q12. When do you decide not to save money?

When the saving is smaller than the work, when it adds a risk that nobody accepted, or when it slows the team down.

For example, running our own Postgres could save $200 a month against RDS. It would cost an engineer some hours each month and a worse night when it fails. That isn't a saving.

The same with exotic setups: a clever mix of Spot capacity that only one person understands is cheap until that person is on holiday.

I'd compare in hours. If an hour of an engineer costs $80, then $100 a month is worth about 15 hours in a year, including maintenance. That makes many ideas disappear quickly, and leaves time for the three that count.

## Problem solving

### Problem 1: How much should we promise?

A service costs $6 an hour at full price during the day (12 hours) and $2 at night (12 hours). A one-year plan gives, let's say, 28 percent off. How much of the load should the plan cover: $2, $4 or $6 of full-price use?

#### Solution

Without a plan, the average is (6 + 2) / 2 = **$4.00** an hour.

The plan costs 72 percent of what it covers, in every hour. What it doesn't cover is paid in full.

| Covers | Day | Night | Average |
| --- | --- | --- | --- |
| $2 | 1.44 + 4 = 5.44 | 1.44 | **$3.44** |
| $4 | 2.88 + 2 = 4.88 | 2.88 | $3.88 |
| $6 | 4.32 | 4.32 | $4.32 |

Covering the night load saves 14 percent. Covering half of the difference saves only 3. Covering the peak makes it **8 percent more expensive** than no plan.

The rule: each slice of the load must be in use for more than 72 percent of the hours. The first $2 are used 100 percent of the time. The rest is used 50 percent.

There's a better question, too: why does the service still cost $2 at night? If it could be $1, make that change first, then buy.

### Problem 2: Two designs for a report

Each night, a job reads 500 GB from S3 and writes a report. Version A runs in a private subnet with a NAT gateway and no endpoint. Version B has a gateway endpoint for S3. The job needs 4 vCPU and 16 GB for 2 hours on Fargate (x86, $0.04048 for a vCPU and $0.004445 for a GB, an hour). What does each cost in 30 days?

#### Solution

**The computing** is the same: 2 hours x (4 x 0.04048 + 16 x 0.004445) = $0.466 a night, about **$14 a month**.

**The traffic in A**: 500 GB x $0.045 = $22.50 a night, **$675 a month**. S3 itself charges nothing for traffic inside the Region. All of it is the NAT.

**The traffic in B**: $0.

So the way to the data costs 48 times as much as the work. Anyone who only optimises the job, with a faster language or a smaller container, works on 2 percent of the cost.

Then go one step further: does the job need 500 GB each night? If the files are sorted by date and in a columnar format such as Parquet, it reads only yesterday's data and only the needed columns. That saves time as well.

## Recap

- Four meters: hours, stored GB, requests, moved GB. One cent an hour is $7.30 a month.
- Existing costs money, even without work.
- Logs cost $0.50 a GB on the way in. Shorter retention doesn't fix that.
- S3 through a NAT gateway is money for nothing. The gateway endpoint is free.
- Group the bill by usage type, look at what changed, find the day.
- Tags and accounts give each line an owner. Tags don't work backwards.
- Budgets warn hours later and stop nothing.
- Switch off, make smaller, then commit. Promise only the load that is always there.
- Watch the cost of one order, not only the total.
- Not every saving is worth an engineer's time, and some are a risk that others must accept.
