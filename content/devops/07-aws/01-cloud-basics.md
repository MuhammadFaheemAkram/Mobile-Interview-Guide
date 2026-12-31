---
title: Cloud Basics
summary: "Regions and zones, what AWS takes off your hands and what it never will, the 25 services that interviews use, their names in Google Cloud and Azure, and a first account that can't ruin you."
level: core
tags: [aws, regions, availability-zones, shared-responsibility, cloud]
checked: 2026-12-27
---

## Overview

The invoice has a line for one virtual server that ran all month. You open the console to switch it off. The list of servers is empty.

Nobody deleted it. The console was set to Ireland, and the server runs in Frankfurt. This small script asks every Region, and there it is:

```text
$ python find.py
eu-central-1 i-f211ad41bf046befd t3.large running
```

That's the first thing to understand about AWS. It isn't one big computer room with one list. It's about 40 separate systems that share a name, a login and a bill. Most things you create live in one of them, and the others don't know about it.

A **cloud provider** rents you computers, storage, networks and finished services such as databases. You ask for them with an API call, you pay for what exists or what you use, and you give them back with another call.

Interviewers use the basics to see how you think. What survives when a building burns? Who patches the operating system? Would you run your own Postgres? People who only know service names struggle there. This page gives you the few ideas that make the names fall into place.

## How it works under the hood

### Region, zone, data centre

- A **Region** is a place such as Ireland (`eu-west-1`) or Virginia (`us-east-1`). Regions are built to be independent of each other.
- An **Availability Zone** (AZ, or zone) is one or more data centres in that Region, with its own power and cooling. Every Region has at least three.
- Zones of a Region are close: AWS says up to about 100 km apart. So a database can copy each write to a second zone before it answers.

In December 2026 there are 40 Regions with 127 zones.

```mermaid
flowchart TD
  R["Region eu-west-1"] --> A["Zone a"]
  R --> B["Zone b"]
  R --> C["Zone c"]
  A --> D["Data centres"]
```

Distance decides everything. Between zones, you wait a millisecond or two. Between Regions, you wait tens or hundreds. That's why "copy to another zone" is a normal setting, and "copy to another Region" is a project.

> [!NOTE]
> Zone names can mislead. In accounts made before November 2025, `us-east-1a` may be a different building than `us-east-1a` in your colleague's account, at least in the oldest Regions. The **zone id**, such as `use1-az1`, always means the same place. Compare ids when two accounts must meet.

### Ask where a thing lives

For each service, one question tells you how it fails: is it zonal, regional or global?

| Scope | Examples | If one zone fails |
| --- | --- | --- |
| Zonal | EC2 server, subnet, normal EBS disk | It's gone until the zone returns |
| Regional | S3, SQS, DynamoDB, load balancer | AWS moves the work, you notice little |
| Global | IAM, Route 53, CloudFront | Not affected |

Zonal things are yours to double. Two servers in the same zone protect you from a broken server and from nothing else. A regional service has done that work for you, and it's a large part of what you pay for.

A few services let you choose. A managed Postgres (RDS) is zonal until you tick **Multi-AZ**. Then a copy waits in a second zone.

### Two halves of every service

Each service has a **control plane**, which creates and changes things, and a **data plane**, which does the daily work. Starting a server is control plane. The running server is data plane.

They fail separately, and the control plane is the more complicated half. In the outage of 19 and 20 October 2025 in `us-east-1`, servers that were already running mostly went on. Starting new ones failed for many hours.

> [!SENIOR]
> This leads to a design rule called **static stability**: survive a zone failure with what is already running. If your plan is "autoscaling will start replacements", you depend on the control plane in exactly the hour when everybody else does too. For a service that must stay up, keep enough servers in the remaining zones beforehand, and be ready to say what that costs.

### Who is responsible for what

AWS calls it the **shared responsibility model**. AWS protects the cloud itself: buildings, hardware, the layer that separates customers. You protect what you put in it. The line moves with the service:

| Task | EC2 server | RDS database | Lambda, S3 |
| --- | --- | --- | --- |
| Hardware, building | AWS | AWS | AWS |
| Operating system patches | You | AWS | AWS |
| Database or runtime patches | You | AWS, in your window | AWS |
| Backups that you can restore | You | AWS makes them, you test | You decide |
| Who may read the data | **You** | **You** | **You** |

Look at the last line. No service ever takes it over. Most cloud leaks aren't broken hardware or a clever attack on AWS. They are an open bucket, a key in a repository, a role that may do everything.

### Managed or run it yourself

"Managed" means that AWS runs the program and you use it. You give up control and pay more per hour. In return somebody else does the failover, the patches and the disk that fills up at night.

| | Postgres on EC2 | RDS |
| --- | --- | --- |
| Price per hour | Lower | Higher |
| Failover, backups | You build and test them | A setting |
| Superuser, any extension | Yes | No, a list |
| Who wakes up | You | Mostly AWS |

A fair comparison includes the hours of people. If running it yourself costs an engineer half a day a month, that is usually more than the difference on the bill.

> [!NOTE]
> **Coming from mobile or backend:** you know this trade from push notifications. You could keep a socket open from your own server to each phone. Nobody does it, because Apple and Google run that part better. A managed service is the same decision, with the same price: their rules and their limits.

### The services that matter

AWS has more than 200 services. Interviews use about 25. The names in the other two big clouds are next to them, because the ideas are the same.

**Run code**

| Need | AWS | Google Cloud | Azure |
| --- | --- | --- | --- |
| Virtual server | EC2 | Compute Engine | Virtual Machines |
| Kubernetes | EKS | GKE | AKS |
| Containers, no servers | ECS with Fargate | Cloud Run | Container Apps |
| Functions | Lambda | Cloud Run functions | Functions |

**Keep data**

| Need | AWS | Google Cloud | Azure |
| --- | --- | --- | --- |
| Files as objects | S3 | Cloud Storage | Blob Storage |
| Disk for a server | EBS | Hyperdisk | Managed Disks |
| Shared folder | EFS | Filestore | Files |
| Relational database | RDS, Aurora | Cloud SQL | SQL Database |
| Key-value | DynamoDB | Bigtable, Firestore | Cosmos DB |
| Cache | ElastiCache | Memorystore | Managed Redis |

**Connect and protect**

| Need | AWS | Google Cloud | Azure |
| --- | --- | --- | --- |
| Private network | VPC | VPC | Virtual Network |
| Load balancer | ALB, NLB | Cloud Load Balancing | Application Gateway, Load Balancer |
| DNS | Route 53 | Cloud DNS | Azure DNS |
| CDN | CloudFront | Cloud CDN | Front Door |
| Who may do what | IAM | IAM | Entra ID, RBAC |
| Secrets, keys | Secrets Manager, KMS | Secret Manager, KMS | Key Vault |

**Pass messages and watch**

| Need | AWS | Google Cloud | Azure |
| --- | --- | --- | --- |
| Queue, publish | SQS, SNS | Pub/Sub | Service Bus |
| Workflows | Step Functions | Workflows | Logic Apps |
| Metrics and logs | CloudWatch | Cloud Monitoring | Azure Monitor |
| Who did what | CloudTrail | Audit Logs | Activity logs |
| Describe it as code | CloudFormation | Terraform based | Bicep |

A name match isn't a perfect match. A network in Google Cloud spans all Regions. In AWS it belongs to one.

## In practice

### Find what you forgot

This is the script from the top. It only reads:

```python
import boto3

home = boto3.client("ec2", region_name="eu-west-1")
for region in home.describe_regions()["Regions"]:
    name = region["RegionName"]
    ec2 = boto3.client("ec2", region_name=name)
    for page in ec2.get_paginator("describe_instances").paginate():
        for group in page["Reservations"]:
            for i in group["Instances"]:
                print(name, i["InstanceId"], i["InstanceType"],
                      i["State"]["Name"])
```

It covers servers and nothing else. (The console has a list across Regions too, called Global View.) For everything, open Cost Explorer and group by Region, then by usage type. The bill is the one list that has no blind spot, though it's about a day late.

### A first account that is safe

A new account in December 2026 starts with 100 dollars of credit, and up to 100 more for trying some services. On the free plan it ends after six months, or when the credit is used. Do these things in the first half hour, in this order:

1. **Protect the root user.** That's the login with the e-mail address, and nothing can limit it in a single account. Turn on MFA, a second factor, with a passkey or an app. Never create an access key for it.
2. **Make a daily login** with MFA and without an access key. In the terminal, `aws login` turns the browser sign-in into short-lived credentials. A company uses IAM Identity Center for this. For access to accounts it needs an AWS organisation, and an account that joins one moves from the free to the paid plan.
3. **Set a budget alarm**, before you create anything else.
4. **Choose one Region** and stay in it.

The budget is two small files. The first is the amount:

```json
{
  "BudgetName": "month",
  "BudgetLimit": { "Amount": "20", "Unit": "USD" },
  "TimeUnit": "MONTHLY",
  "BudgetType": "COST",
  "CostTypes": { "IncludeCredit": false }
}
```

`IncludeCredit: false` matters while free credit pays the bill. Without it the budget counts the cost after the credit, so the alarm stays silent until the credit is gone.

The second says when to write to you. `FORECASTED` warns when the month is **on its way** to 80 percent of the amount:

```json
[{
  "Notification": {
    "NotificationType": "FORECASTED",
    "ComparisonOperator": "GREATER_THAN",
    "Threshold": 80,
    "ThresholdType": "PERCENTAGE"
  },
  "Subscribers": [
    { "SubscriptionType": "EMAIL", "Address": "ops@example.com" }
  ]
}]
```

```bash
aws sts get-caller-identity        # who am I, and in which account?
aws budgets create-budget --account-id 123456789012 \
  --budget file://budget.json \
  --notifications-with-subscribers file://notify.json
```

A forecast needs some weeks of history, so add a second notification of type `ACTUAL` for the first month.

> [!WARNING]
> A budget sends a message. By itself it doesn't stop anything: AWS goes on running, and charging, until you delete the resources. (Budget actions can take away rights or stop some servers, but you have to set them up.) Treat the e-mail like a pager.

### Read an ARN

Every resource has an **ARN**, its full name. You'll read hundreds of them in policies and error messages:

```text
arn:aws:rds:eu-west-1:123456789012:db:orders
        |   |         |            |
        |   Region    account      resource
        service
```

Global things leave the Region empty, for example `arn:aws:iam::123456789012:role/deploy`. S3 buckets leave out both: `arn:aws:s3:::menus`. In an error message, check account and Region first. Often the command is right, and it went to the wrong place.

## Pitfalls and interview traps

> [!TRAP]
> **"We are in the cloud, so we have backups."** S3 won't lose your file to a broken disk. It will delete it at once if your own script says so. Durability protects from hardware. Only a backup, best in another account, protects from people.

> [!TRAP]
> **"We run in three zones, so we are safe."** You're safe from the loss of a zone. A bad deploy, a deleted table or a problem of the whole Region hits all three at the same moment.

> [!TRAP]
> **Two servers in two zones, both 70 percent busy.** When one zone fails, the other gets 140 percent. Redundancy without spare capacity turns a small failure into a complete one.

> [!TRAP]
> **Naming services as an answer.** "I'd use EKS, Aurora, ElastiCache and Kinesis" says nothing. Start with the need, then the service, then its price or limit: "a queue, because the e-mail may be late. SQS, since nobody has to run it".

> [!TRAP]
> **Old free tier advice.** Many tutorials promise twelve free months of a small server. New accounts don't have that since July 2025. They have credits and a list of services that are always free up to a limit.

## Interview questions

### Q1. What is the difference between a Region and an Availability Zone?

A Region is a geographic place with a complete set of services, for example Ireland. Regions are independent, so what I create in one doesn't exist in another. An Availability Zone is one or more data centres inside the Region with separate power and cooling. Each Region has at least three.

Zones are close enough to copy every write between them, about a millisecond or two away. Regions are far apart, so copies between them are usually delayed.

In practice I spread each service over two or three zones, because it's cheap and handles the common failures. A second Region costs much more in work, mostly for the data. I'd add it when the business can't accept the loss of a whole Region, or when users are far away.

### Q2. Explain the shared responsibility model with two different services.

AWS secures the cloud, I secure what I run in it. Where the line is depends on the service.

With an EC2 server, AWS cares for the building, the hardware and the virtualisation. From the operating system upwards it's mine: patches, firewall rules, the database program, the backups.

With Lambda, AWS also patches the operating system and the language runtime. I still own my code and its libraries, the permissions of the function, and the data.

Two things are always mine, whatever service I choose: who has access, and what the data is allowed to be used for. That matters because most real leaks come from there. So when a team moves to managed services, I say clearly that patches disappear from our list, and access reviews don't.

### Q3. How do you choose a Region for a new product?

Four questions, in this order.

First the law and the contracts. If customers demand that data stays in the EU, most of the list is gone.

Then the users. A phone in Nairobi feels every round trip to Virginia, so I measure from where people are, not from my desk.

Then the services. New features and new machine types don't arrive everywhere at the same time. I check that what I need exists there.

Then the price. The same server costs different amounts in different Regions.

I try not to take `us-east-1` just because every example uses it. And I choose carefully once, because moving later means moving the data, and that's the hard part.

### Q4. A team wants to run its own Postgres on EC2 because it's cheaper than RDS. What do you say?

I'd ask what the comparison contains. The hourly price is lower, that's true. But on EC2 the team also builds failover, backups, a tested restore, patches, monitoring and encryption. And they do it again for each new version.

If that takes one engineer a day a month, it's normally more than the difference on the bill. And the first night when the failover doesn't work costs more than a year of savings.

I'd choose EC2 in special cases: an extension that RDS doesn't offer, a need for full superuser access, or a very large installation with people who do this for a living.

So my answer is RDS as the default, with a clear list of reasons that would change my mind.

### Q5. Which resources disappear when one zone fails, and how do you plan for it?

Everything that is zonal: servers, their normal disks, subnets, and a single-zone database. Regional services such as S3, SQS, DynamoDB and the load balancer itself continue, because AWS already runs them in several zones.

So I plan for the zonal ones. Servers or containers run in at least two zones behind a load balancer. The database has a standby in another zone. Nothing important lives only on the disk of one server.

Then I check the capacity. If I need six servers at peak and have three zones, I run three in each, nine in total. After a loss, six remain.

I also test it. Taking one zone out of the load balancer on a quiet morning shows quickly what was forgotten, for example a scheduled job that exists only once.

### Q6. What do you do first in a new AWS account?

I protect the root user with MFA, put its password away, and make sure that it has no access key. After that I don't use it.

People get in through IAM Identity Center with their company login and short-lived credentials. No IAM users with permanent keys.

Then I set a budget with an alarm on the forecast, and turn on CloudTrail to a bucket, so that every API call is recorded and stays longer than the default 90 days. I turn on the account-wide block for public S3 buckets.

In a company I'd also ask why the account is new. Separate accounts for production, testing and logs are the strongest wall that AWS offers. So the better answer is a template that creates each account with all of this inside.

### Q7. What is wrong with this design?

```text
Load balancer          zones a, b
Web servers            3 x EC2, all in zone a
Postgres               on the first web server
Nightly backup         pg_dump to /backup on the same server
Uploaded photos        /var/www/uploads
```

The load balancer is ready for two zones, but everything behind it sits in zone a. If zone a fails, the site is down.

The first web server is the real problem. It holds the database, the backup of the database and a part of the photos. When its disk dies, all three are gone at once. A backup next to the original isn't a backup.

The photos are on local disks. With three servers, a user sees a photo only when the request reaches the right one.

I'd fix it in the order of possible loss. Send the dump to S3 today. Move Postgres to RDS with Multi-AZ. Move the photos to S3. After that the web servers hold no data, and spreading them over zones is easy.

### Q8. You know AWS. This job uses Google Cloud. What carries over and what doesn't?

The ideas carry over: identities with short-lived credentials, private networks and firewall rules, load balancers with health checks, managed databases, queues, infrastructure as code, cost per use. If I know why I'd put a queue somewhere, the product name takes an afternoon.

What doesn't carry over are the borders and the defaults. A VPC in Google Cloud is global, in AWS it belongs to a Region. Permissions hang on a tree of organisation, folders and projects, and there's less of the account as a wall. Limits, timeouts and prices are all different.

So I'd say honestly what I've used and what I've only read. Then I'd build one small service with Terraform there, because the first three permission errors teach more than a table of names.

### Q9. What is the difference between the control plane and the data plane, and why should you care?

The control plane creates and changes resources: start a server, change a DNS record, update a role. The data plane does the daily work: the running server, the DNS answer, the permission check.

The control plane is more complex and fails more often. In the `us-east-1` outage of October 2025, running servers mostly continued, but starting new ones failed for about half a day.

I care because of recovery plans. If my plan for a zone failure is to start new servers, I need the part that may be broken, together with every other customer. A stronger plan needs no API call: enough capacity already runs in the other zones, and health checks move the traffic.

It costs more, so I'd do it for the services that earn the money, and accept slower recovery for the rest.

### Q10. us-east-1 has a large outage. Your product runs only in Ireland. Are you affected?

My own servers and database aren't. But I'd check four things.

Global services have their control plane in `us-east-1`. IAM permissions go on working, but I may not be able to change a role or a DNS record at that moment. Route 53 sells an option for faster recovery of DNS changes, and it has to be switched on before.

Then deployment. If the pipeline needs one of these changes, I can't release, and also can't roll back that way.

Then other companies. Payment, login, e-mail, the container registry, the feature flag service: some of them run in Virginia. Their outage is mine, unless I have a timeout and a fallback.

And customers may need support systems that are down.

So during such a day I'd freeze risky changes and watch the dependencies. Afterwards I'd write down which ones surprised us.

### Q11. Two zones or three? Compare the cost for a service that needs 12 servers at peak.

The rule is that peak load must fit when one zone is gone.

With two zones, each must carry all 12, so I run 24. Half of what I pay is reserve. With three zones, any two must carry 12, so each has 6 and I run 18. The reserve falls from 100 percent to 50.

So three zones are cheaper for the same safety, if I count only servers. Some things grow with the number of zones: traffic between zones, which costs about a cent per gigabyte in each direction, a NAT gateway per zone, and small services that need three copies where two would do.

For a large service I'd take three. For a small internal tool, two copies in two zones are fine. If the tool may be away for ten minutes, one copy with automatic restart is honest too.

> [!SENIOR]
> Add the time dimension. Peak may be two hours a day. With autoscaling, the reserve only has to cover the current load, so the average cost is far lower than these numbers. The risk moves to the evening when the zone fails during the rise to peak.

### Q12. Your manager compares the AWS bill with a rented server that costs a tenth. How do you answer?

I wouldn't defend the bill first. For raw CPU and disk, a rented server really is much cheaper, and I'd say so.

Then I'd ask what we use beyond that. A database with a standby in another building, backups that restore to any minute, ten test environments on a Tuesday, permissions and audit logs for a customer's security review. On a rented server that's possible too, but we'd build and run it. The honest comparison is server price plus people.

Next I'd look at how much of the bill is waste, because there's always some: idle environments, old disks, machines twice the size that they need.

If the load is steady, the team knows Linux well and nobody needs the managed parts, moving a piece out can be right. Heavy, predictable computing is the usual candidate. I'd suggest one such piece with numbers, and leave the database where it is.

## Problem solving

### Problem 1: Survive a zone, count the servers

An order service handles 900 requests a second at peak. One server handles 100 a second safely. The service must survive the loss of one zone at peak without starting anything. How many servers do you run in two zones, and in three? One server costs, suppose, 60 dollars a month.

#### Solution

At peak you need 900 / 100 = 9 servers **after** the failure.

```text
two zones     each zone must carry 9        2 x 9 = 18    1,080 dollars
three zones   two zones must carry 9        9 / 2 = 4.5, so 5 each
                                            3 x 5 = 15      900 dollars
```

Round up, never down: with 4 in each zone, 8 remain and handle only 800.

Then check the word "safely". If 100 a second was measured at 60 percent CPU, the servers have some room, and you might accept 4 per zone for the short time of a zone failure. That's a decision for the owner of the service, not a detail to hide in a calculation.

### Problem 2: Whose job is it?

A clinic runs a booking system: an API on EC2, Postgres on RDS, documents in S3. Name the owner of each task, AWS or the clinic:

a) a security hole in the Linux kernel of the API server, b) a security hole in Postgres, c) a broken disk under S3, d) a former employee who can still log in, e) proof that the backup can be restored, f) a library with a hole in the API's image.

#### Solution

- **a) The clinic.** EC2 is theirs from the operating system upwards.
- **b) AWS provides and installs the patch**, in a maintenance window that the clinic chooses. If somebody turned off automatic minor upgrades, it waits for the clinic.
- **c) AWS.** The clinic won't even hear of it.
- **d) The clinic.** Always. Company login through Identity Center makes it one switch.
- **e) The clinic.** AWS makes the backup. Whether it contains what you need, and how long a restore takes, only a test shows.
- **f) The clinic.** It would be the same on Fargate or Lambda.

The pattern: moving the API from EC2 to Fargate would take a) off the list. It wouldn't change d), e) or f).

## Recap

- A Region is a place, a zone is separate buildings inside it. Regions don't share resources.
- Ask of each service: zonal, regional or global? That tells you what a zone failure does.
- The control plane fails more often than the data plane. Don't build a recovery that needs it.
- AWS takes over hardware, and patches where the service is managed. Access and data are always yours.
- Compare managed and self-run services with people's hours in the sum.
- Three zones need less reserve than two: 50 percent instead of 100.
- New account: MFA for root, no permanent keys, a budget alarm, one Region.
- A budget warns, and by itself stops nothing. The bill, grouped by Region, finds what the console hides.
- Learn needs first and names second. Then a second cloud is a dictionary, not a new language.
