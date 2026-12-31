---
title: Cloud Security Basics
summary: "What the provider secures and what stays yours, the five mistakes to look for first, how to find what is public in your own account, and the guardrails that stop it from coming back."
level: core
tags: [cloud, aws, guardrails, cspm, public-access]
checked: 2026-12-30
---

## Overview

The security dashboard is green. All 41 buckets are private, and public access is blocked for the whole account. Then somebody asks for the sharing settings of one database snapshot with an odd name:

```text
$ aws rds describe-db-snapshot-attributes \
    --db-snapshot-identifier tickets-for-agency
...
            "AttributeName": "restore",
            "AttributeValues": [
                "all"
            ]
```

`all` means every AWS account in the world. Anybody with an account of their own can restore this copy and read the customers. Two years ago an agency needed the data for one afternoon, and "all" was quicker than asking for its account number.

No firewall was open. No password leaked. In the cloud, a copy of your database can become public through **one setting**, changed by one person with the right to change it.

**Cloud security** is the work of keeping those settings right, for thousands of things that change every day. It has three parts:

- know which half of the work is yours and which is the provider's,
- find what is open today,
- set limits so that it can't open again.

Interviewers begin with "explain the shared responsibility model". The next question is the real one: "you get access to an account that nobody has looked after for years, what do you check first?" They want an order and reasons.

The examples use AWS.

## How it works under the hood

### Your half and the provider's half

**Shared responsibility** means that the provider protects the building, the hardware and the services themselves, and you protect what you put in and how you set it up. The line moves with the kind of service:

| You use | Provider does | Still yours |
| --- | --- | --- |
| A virtual server | Hardware, hypervisor | System updates, firewall, app, data |
| A managed database | Also system and engine patches | Users, network access, copies, data |
| A function | Also the runtime | Code, libraries, its role |
| A finished app (SaaS) | Nearly all of it | Who gets in, what is shared |

**Access and data never move to the other side.** A managed service lowers the work and doesn't end it.

### The door is an API

In a data centre, an attacker first had to reach a machine. In the cloud, creating servers, copying disks and changing firewalls are all calls to a public API. This layer is called the **control plane**. It doesn't care where you are. It asks who you are and what you may do.

So two of the old questions change:

- "Which ports are open?" matters less than **"who can call the API, with what?"**
- "Is the server patched?" is joined by **"who can copy the server's disk?"**

One stolen key can be worth more than a hole in ten servers.

> [!NOTE]
> **Coming from mobile or backend:** think of the cloud account as one big REST API with admin endpoints, open to the internet, where a single header decides everything. You'd never review only the load balancer in front of it. You'd review the tokens and the roles.

### Five mistakes to look for first

1. **Keys that never expire.** An access key in a repository, a laptop or a build server works until somebody switches it off.
2. **Something public by accident.** A bucket, a disk copy, a database copy, a search cluster with an open address.
3. **Rights that are far too wide.** `*` in a policy, or a small role that can turn itself into a big one. The topic Cloud Identity and Privilege Paths in this section is about that.
4. **Admin doors open to the internet.** SSH, remote desktop, a Kubernetes API, a dashboard without a login.
5. **Nobody would notice.** No central log, a detector in one Region only, findings that go to a mailbox of a person who left.

Four are doors. The fifth decides whether you hear about it from your own alert or from a stranger.

### Public has more than one door

People check the buckets and stop. A thing can be opened in several other places:

| Thing | Public when | Block for the account |
| --- | --- | --- |
| S3 bucket | Policy or access list allows everybody | Block Public Access |
| Disk snapshot (EBS) | Shared with group `all` | Block public access for snapshots |
| Machine image (AMI) | Shared with `all` | Block public access for images |
| Database snapshot (RDS) | Attribute `restore` is `all` | Encryption (see below) |
| Queue, topic, function, key | Its own policy names `*` | RCP, if it covers the service |
| Server, load balancer | Public address and open rule | VPC block, few public subnets |

New buckets have been private for years, so the public ones you find are old, or opened on purpose. The block for disk snapshots works per Region, so switching it on in Ireland says nothing about Ohio.

RDS has a useful side effect: **an encrypted snapshot can't be made public.** One encrypted with your own key can still be shared with a named account, but that account needs the key too. So "all databases are encrypted with our own keys" also closes this door.

### Guardrails: make the mistake impossible

A review finds today's mistakes. A **guardrail** stops tomorrow's. Four kinds in AWS get mixed up:

| Guardrail | Question it answers |
| --- | --- |
| SCP | What can **our people and roles** do at most? |
| RCP | What can **anyone** do to **our resources** at most? |
| Declarative policy | How is this **service set up**, whatever happens? |
| Detective rule | Is something wrong **now**? |

The topic Accounts and Other Clouds in the DevOps & Cloud track shows SCPs in detail. The other two are newer:

An **RCP**, resource control policy, is the answer to strangers. An SCP can't limit someone from another company, because they aren't your principal. An RCP hangs on your side of the door: "nobody outside our organisation reads our buckets, whatever a bucket policy says". It began in 2024 with a few services and covers over 80 in December 2026.

A **declarative policy** fixes a setting. You don't list the API calls that would change it, you state the result: "disk snapshots are never public". It keeps holding when AWS adds a new call that would do the same thing.

```mermaid
flowchart TD
  A["Someone shares a snapshot"] --> B{"Is it blocked by a guardrail?"}
  B -->|yes| C["Refused, with a message"]
  B -->|no| D["It is public"]
  D --> E["Detective rule sees it"]
  E --> F["Alert, or closed by a script"]
```

Prevent what is never right. Detect what is sometimes right. A public snapshot is never right for most companies, so block it. A public load balancer is often right, so watch it.

### Accounts are the strongest wall

A mistake in one account stays there, unless you built a bridge. Three separations matter most. **Production** is apart from everything else. **Logs** go to an account where nearly nobody can log in. **Backups** go to an account that production can't delete from. An attacker with full rights in production then still can't remove the traces or the way back.

### Posture tools, and what they can't tell you

A **CSPM**, cloud security posture management, reads the settings of all accounts through the API and compares them with rules: "port 22 open to the world", "log switched off". AWS Security Hub CSPM, Microsoft Defender for Cloud and Prowler, which is open source, are examples of the kind.

**CNAPP** is the market's word for a bundle: CSPM, a scan of machines and images, and an analysis of permissions.

The first run on an old account gives thousands of findings. The useful products join facts: this server is reachable from the internet **and** has a known hole **and** its role can read the customer bucket. That's one path, and it's worth more than 900 single lines sorted by colour.

What no scanner knows:

- whether a public bucket is a mistake or your website,
- which data matters,
- whether the role that looks unused is needed once a year,
- who should fix it. If your resources carry no owner, you'll spend the time asking around.

A score in percent counts ticked boxes. A public snapshot of all customers can sit in an account with 97%.

> [!SENIOR]
> Say what you would leave open. "Unencrypted disk in the sandbox" can wait for a year, and I'd write that down with a name and a date. A list of 4,000 findings with no order is a way of not deciding. I'd take ten, close the cause of each with a guardrail or a template, and show the number of **new** findings a week. If that number doesn't fall, we're only cleaning up behind the same mistakes.

### The same in three clouds

| Idea | Azure | Google Cloud |
| --- | --- | --- |
| Account | Subscription | Project |
| SCP and the like | Azure Policy, management groups | Organisation policy, IAM deny |
| Only our network | Private endpoints, network rules | VPC Service Controls |
| Control plane log | Activity log | Admin Activity log |
| Posture and threats | Defender for Cloud | Security Command Center |

Age matters as much as the cloud. Google organisations created since May 2024 start with several strict rules, for example no downloadable service account keys, and no automatic Editor role for the default service accounts. An organisation from 2019 doesn't have them until you switch them on.

## In practice

### Find what is shared with strangers

A small script answers the question from the beginning for one Region. The first argument is the Region, the rest are account numbers that belong to you:

```python
import sys
import boto3

region, ours = sys.argv[1], set(sys.argv[2:])
ec2 = boto3.client("ec2", region_name=region)
rds = boto3.client("rds", region_name=region)

def report(kind, name, shared_with):
    for who in shared_with:
        if who not in ours:
            level = "PUBLIC" if who == "all" else "outside"
            print(f"{level:8}{kind:15}{name}  {who}")

for page in ec2.get_paginator("describe_snapshots").paginate(
        OwnerIds=["self"]):
    for snap in page["Snapshots"]:
        answer = ec2.describe_snapshot_attribute(
            SnapshotId=snap["SnapshotId"],
            Attribute="createVolumePermission")
        report("disk copy", snap["SnapshotId"],
               [p.get("Group") or p["UserId"]
                for p in answer["CreateVolumePermissions"]])
```

The second half asks the same about database copies. Automatic snapshots can't be shared, so only the manual ones matter:

```python
for page in rds.get_paginator("describe_db_snapshots").paginate(
        SnapshotType="manual"):
    for snap in page["DBSnapshots"]:
        name = snap["DBSnapshotIdentifier"]
        answer = rds.describe_db_snapshot_attributes(DBSnapshotIdentifier=name)
        for a in answer["DBSnapshotAttributesResult"]["DBSnapshotAttributes"]:
            if a["AttributeName"] == "restore":
                report("database copy", name, a["AttributeValues"])
```

Against a local AWS stand-in with a few test copies:

```text
$ python public.py eu-west-1 123456789012
PUBLIC  disk copy      snap-123df72dbef8242c6  all
PUBLIC  database copy  tickets-for-agency  all
outside database copy  tickets-before-upgrade  210987654321
```

Look at the third line too. Whose account is `210987654321`? If nobody knows, note the number, remove the share and see who calls.

The script reads one Region of one account. Run it for each Region, also the ones you "don't use". Aurora clusters keep their snapshots behind separate calls (`describe_db_cluster_snapshots`), so add those if you have any.

For the daily watch, use **IAM Access Analyzer**. It lists what somebody outside your account or organisation can use: buckets, roles, keys, queues, functions, and these snapshots too. That part is free, and you create it once per Region. It doesn't look at machine images or at open ports, so those need their own check.

### Close the door for good

First a declarative policy on the organisation. It blocks public disk snapshots and images, and makes the safer metadata service (IMDSv2) the only one with which a server can start:

```json
{
  "ec2_attributes": {
    "snapshot_block_public_access": {
      "state": { "@@assign": "block_all_sharing" }
    },
    "image_block_public_access": {
      "state": { "@@assign": "block_new_sharing" }
    },
    "instance_metadata_defaults": {
      "http_tokens": { "@@assign": "required" },
      "http_tokens_enforced": { "@@assign": "enabled" }
    },
    "exception_message": {
      "@@assign": "Public copies are blocked. Ask #cloud-security."
    }
  }
}
```

The two values differ. `block_new_sharing` leaves old public things public. `block_all_sharing` hides the existing ones too, and it exists for snapshots only. The enforcement line stops **launches** that still allow the old metadata service, so check your images and templates first, or the next scale-out fails.

These blocks stop **public** sharing. Sharing with one named account still works, and a thief needs no more. So deny the sharing calls with an SCP for everybody except the role that makes backups.

Then an RCP for the buckets. It denies everybody who isn't part of the organisation:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Sid": "OnlyOurOrganisation",
    "Effect": "Deny",
    "Principal": "*",
    "Action": "s3:*",
    "Resource": "*",
    "Condition": {
      "StringNotEqualsIfExists": { "aws:PrincipalOrgID": "o-exampleorgid" },
      "BoolIfExists": { "aws:PrincipalIsAWSService": "false" }
    }
  }]
}
```

The second condition lets AWS services do their work, such as writing logs or serving a website through CloudFront. A partner company that reads a bucket today stops at once, and so does a bucket that is a public website by itself. So search the access logs for callers from other accounts, attach the rule to a test account, then widen it.

## Pitfalls and interview traps

> [!TRAP]
> **"It's managed, so AWS secures it."** AWS patches the database engine. It doesn't stop you from sharing a snapshot with everybody or from giving all services the same admin password. Name both halves in the answer.

> [!TRAP]
> **An SCP against outsiders.** A service control policy limits principals of your own accounts. If a bucket policy lets a stranger in, the stranger isn't bound by your SCP. That needs an RCP or the public access block.

> [!TRAP]
> **One Region is checked.** Many settings and detectors are regional. Attackers like the Regions that you never open in the console, because a server there is often noticed only on the bill.

> [!TRAP]
> **Turning on a guardrail for the whole company in one go.** A rule that is right in principle can stop a partner, a backup or a launch template that nobody knew about. Watch what it would have hit, start small, publish the message people will see.

## Interview questions

### Q1. Explain the shared responsibility model with an example.

The provider secures the cloud itself: buildings, hardware, the network between them, and the software of its services. I secure what I put in and how I configure it.

Take a Postgres database. If I run it on a virtual server, I patch the system and the database, I set the firewall and I make backups. If I use the managed service, the provider patches the system and the engine. I still decide who can log in, which network reaches it, whether it's encrypted, and who can share its snapshots.

So the line moves with the service, but access and data are always mine.

In practice I use the model to find gaps. For each service I write down who patches, who backs up and who reads the logs. Trouble starts where each side thinks that the other does it.

### Q2. What do you check first in a cloud account that nobody has looked after for years?

I start with identity, because one key opens more than one port. Does the root user have a second factor? Which access keys exist, how old are they, when were they last used? Who is an administrator?

Second, visibility. Is there a trail that covers all Regions, and does it end in a place that the account's own admins can't delete? If not, I switch that on the same day, because I may need the record soon.

Third, what is public: buckets, disk and database snapshots, images, open admin ports, services with a public address.

Then I look at who would get an alert.

I don't start with the full posture report. It gives thousands of lines, and I'd lose the first week in it. These four questions fit in one or two days and show the things that could go wrong tonight.

### Q3. How can data in AWS become public although every bucket is private?

Through copies and through other services. A disk snapshot or a database snapshot can be shared with all accounts, and anybody can then restore it in their own account. A machine image can be shared the same way, and it may contain keys in a config file. A queue, a function or an encryption key has its own policy that can name everybody. A search or database cluster can have a public address and a weak login.

There's also the app: a bucket stays private, and a badly checked API hands out links to it.

IAM Access Analyzer finds the shared policies and snapshots. For images and network addresses I'd add a check of my own. Then I'd close it at the level of the organisation: block public snapshots and images, and encrypt databases with our own keys, because an encrypted database snapshot can't be made public.

### Q4. What is the difference between an SCP and an RCP?

Both are ceilings in AWS Organizations. Neither gives a permission. They look from two sides.

A service control policy limits our own principals: no role in this account, not even an administrator, can stop the audit log. It can't limit a stranger, since a stranger isn't in our accounts.

A resource control policy limits what can be done to our resources, by anybody. For example, a bucket in our organisation can only be used by identities of our organisation. If a developer writes a bucket policy that opens it to the world, the outside call is still refused.

Neither applies to the management account, so I keep that account empty. And an RCP covers a list of services and not all of them, so I check that the one I care about is on it.

### Q5. What is wrong with this bucket policy?

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Sid": "TemporaryPartnerAccess",
    "Effect": "Allow",
    "Principal": "*",
    "Action": ["s3:GetObject", "s3:ListBucket"],
    "Resource": ["arn:aws:s3:::exam-results",
                 "arn:aws:s3:::exam-results/*"]
  }]
}
```

`"Principal": "*"` lets everybody read and list the bucket, without any login. "Temporary" stands in a label that does nothing. There's no condition and no end date.

So I'd check Block Public Access first. If it's on in full, S3 refuses to save such a policy, and it ignores strangers that an older one lets in. If it's off, the bucket is public now.

The repair is to name the partner's role as the principal, allow only the folder they need, and drop the listing if they know the file names. If the need is short, a presigned link per file or a copy into a bucket for exchange is better.

Then I'd treat it as an incident until I know more. Was it public, since when, and do we have object-level logs that show who read it?

### Q6. What are CSPM and CNAPP, and what can't they do for you?

A CSPM reads the settings of all cloud accounts and compares them with rules. It finds an open port, a missing log, an unencrypted disk. A CNAPP is a bundle around it: scans of machines and images, analysis of permissions, sometimes a link back to the code.

No person checks 60 accounts every day, so the breadth helps. The better ones join findings into a path from the internet to data.

They don't know my business. They can't say that this public bucket is our website and that one is an accident, or which table holds the health records. They also don't fix the cause. If the template creates open ports, the finding is back tomorrow.

So before I'd buy one I'd ask who will work on the findings. Without owners on the resources and time in the teams, the product becomes an expensive list.

### Q7. When do you prevent, and when do you only detect?

I prevent what is never right in our company, and I detect what depends on the case.

Nobody ever needs to stop the audit trail or share a disk with the whole world. Those get a guardrail, and the attempt gets an alert, because it's either a mistake or an attack. A public load balancer, a new Region or a wide security group can have a good reason. There I'd alert the owner and expect a short answer.

The cost of preventing is a blocked team at a bad moment, so each block needs a clear message, a contact and a way to get an exception. The cost of detecting is that the thing is open for a while, and that somebody must read the alert.

Between the two is repair by script: a port 22 open to the world is closed after five minutes, and the owner gets a message. I'd do that only where closing can't break a customer.

### Q8. Your posture tool shows 6,000 findings and a score of 61%. The director wants 90% by summer. What do you do?

I'd accept the wish and change the measure. A score counts all boxes alike, so the fastest way to 90% is to fix the easy ones, and the dangerous path can stay.

First I'd sort by exposure and data: what is reachable from outside, or by a stolen key, and leads to something we'd have to report? That may leave 50 of the 6,000. They get owners and dates this month.

Then I look at causes. A thousand findings often come from five templates. Fixing the template and blocking the old way removes them for good.

Then I accept some in writing, with a reason and an end date.

For the director I'd report three numbers: open paths to important data, new findings per week, and the age of the oldest serious one. The score will rise as a side effect. I'd show it, but I wouldn't promise it.

### Q9. How would you keep company data from being copied to a stranger's cloud account?

That's exfiltration inside the provider's own network, so my firewall doesn't see it. I'd build it in three layers.

On the resources: an RCP that lets only our organisation use our buckets and keys. That stops a stranger who found a policy hole.

On the identities: an SCP that denies our roles from writing to resources outside our organisation, with exceptions for known partners. That stops a stolen role from copying to the attacker's bucket.

On the network: endpoints for S3 with a policy, so that servers in our network reach only our buckets.

People call this a data perimeter. The work is in the exceptions: software vendors, public package buckets of the provider, analytics partners. So I'd start with the few accounts that hold sensitive data, watch what would be refused, and only then block. And I'd alert on snapshot sharing in any case, because it's a copy that never passes a network.

### Q10. A colleague says: "We're safe, our servers have no public addresses." What do you answer?

It's a good step, and it closes one kind of door. The servers can't be reached directly, so scans and unpatched services are less of a worry.

But the control plane has a public address by nature. If somebody has a key of an administrator, they don't need to reach the server. They copy its disk, start the copy in their own network and read it there. Or they use the provider's session service to open a shell, without an open port.

There's also the way out. A private server can still call the internet through a NAT gateway, so malware on it can talk to its owner.

So I'd ask next: who can call the API and with which login, who can share or copy disks, what can the servers' roles do, and what leaves the network?

### Q11. An attacker had a key with write access to a storage bucket. What decides whether you can get the data back?

What was set up before. With write access they can overwrite each object, and deleting is only a question of one more right.

If versioning is on, the overwrite makes a new version, and the old one is still there. But a role that can delete versions, or change the lifecycle rules, can remove them after a few days. Object Lock closes that: for the set time nobody can delete a version, in compliance mode not even root.

The other way is a copy in a separate backup account that production identities can't write to or delete from.

In a case reported in January 2025, attackers rewrote objects with an encryption key that only they had. AWS has since switched that feature off by default for new buckets. The lesson stays: short-lived keys, versioning plus a lock, and alerts on changes of lifecycle and encryption settings.

## Problem solving

### Problem 1: Sort these findings

You have one afternoon and one colleague. The tool shows these seven, all "high". In which order do you work?

1. A disk without encryption in the sandbox.
2. An access key of the user `reports`, 1,100 days old, last used yesterday from an address nobody recognises.
3. Port 22 open to the world on a server with a role that can read the order bucket.
4. A public bucket named `www-assets-prod`.
5. No second factor on the root user of the production account.
6. A disk snapshot shared with an unknown account.
7. A log bucket without access logging.

#### Solution

**2 first.** It may be happening now. Find out in ten minutes whether the address belongs to a supplier or a colleague. If nobody knows, make the key inactive and treat it as an incident.

**6 next.** Data may have left already. Remove the share, note the time and the account number, look in the log for who shared it and when. Whoever copied the snapshot keeps the copy, so this becomes a question of what was in it.

**5 in parallel.** In an organisation, remove the root password and keys of member accounts from the centre, and there is nothing left to steal. A single account needs the person who has the root mailbox.

**3:** close the port, then ask who used it. The role behind it makes it more than a normal open port.

**4:** probably the website. Check that only assets are in it, note it as accepted, and serve it through the content network later.

**1 and 7** can wait. Write down why.

Two questions give the order: is somebody perhaps using it now, and what lies behind it?

### Problem 2: The guardrail that broke the evening

You attached the RCP from this page to all accounts at 17:00. At 17:20 the accounting partner can't fetch the daily files, and the public price list on `prices.example.com` shows an error. The internal systems are fine. What happened, and what do you do now and tomorrow?

#### Solution

The rule denies every caller that isn't in the organisation and isn't an AWS service. The partner uses a role in its own account, so it's refused. The price list is served directly from a bucket to anonymous visitors, who have no organisation either.

**Now:** detach the rule from the accounts that hold these two buckets, not from all. The internal protection can stay for the others. Tell the partner.

**Tomorrow:** two repairs. For the partner, add its account to the condition as an exception, or give it a role in your organisation that it assumes. For the price list, put CloudFront in front of the bucket, with origin access control. Then the caller is an AWS service, and the bucket needs no public access.

**Before the next try:** list all callers from outside from the bucket logs or data events of the last months. Then go account by account, with days between.

## Recap

- The provider secures its services. Access, configuration and data stay yours, with every kind of service.
- The control plane is a public API. A stolen key can matter more than an open port.
- Look first for: keys that don't expire, public things, wide rights, open admin doors, nobody watching.
- Buckets aren't the only public door. Check snapshots, images, queues, functions and keys, in all Regions.
- An encrypted database snapshot can't be made public.
- SCP limits your people, RCP limits access to your resources by anyone, a declarative policy fixes a setting.
- Prevent what is never right, detect what depends on the case.
- Separate accounts for production, logs and backups are the cheapest strong wall.
- Posture tools give breadth. Order, owners and causes are your work.
- Roll out a guardrail like a deploy: measure, test, widen.
