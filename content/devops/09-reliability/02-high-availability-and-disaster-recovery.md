---
title: High Availability and Disaster Recovery
summary: "What another nine really costs, why three copies don't replace a backup, how to choose between four recovery plans, and the failover steps that break the first time you try them."
level: senior
tags: [reliability, high-availability, disaster-recovery, backup, rto-rpo, failover]
checked: 2026-12-27
---

## Overview

Once a year, a team plays the loss of a whole region. The plan is ready, reviewed and signed. This is the log of the exercise:

```text
10:00  main region declared lost
10:04  database copy in the second region promoted
10:06  terraform apply, 40 servers
10:07  Error: VcpuLimitExceeded: You have requested more vCPU
       capacity than your current vCPU limit of 32 allows ...
10:09  quota increase requested, status: pending
```

The hard part, the data, was ready after four minutes. The rest stopped at a number in an account setting. Limits belong to one region. The main region had been raised for years, and nobody had ever needed more than 32 virtual CPUs in the other one.

Two different promises are on this page:

- **High availability** (HA): small failures happen all the time, and users don't notice. A server or a data centre stops, and another one goes on.
- **Disaster recovery** (DR): something big is gone, or the data is wrong. Users do notice. You come back in a known time, with a known loss.

Interviewers often ask "how would you make this highly available?" and wait for two things. Do you ask what an hour of downtime costs? And do you notice that five copies of a database are no help after a wrong `DELETE`?

## How it works under the hood

### What the nines mean

**Availability** is the share of time, or of requests, in which the service works.

| Availability | Down in 30 days | Down in a year |
| --- | --- | --- |
| 99% | 7.2 hours | 3.7 days |
| 99.9% | 43 minutes | 8.8 hours |
| 99.95% | 22 minutes | 4.4 hours |
| 99.99% | 4.3 minutes | 53 minutes |

Look at the last row. A person needs five minutes to wake up, open the laptop and read the alert. So with 99.99%, **no human can be part of the repair**. The system has to do it alone.

If a request needs several parts, one after the other, you multiply. Load balancer 99.99%, app 99.9%, database 99.95%, login service 99.9%:

```text
0.9999 x 0.999 x 0.9995 x 0.999 = 0.9974    112 minutes in 30 days
```

The chain is weaker than its weakest part. Each new hard dependency costs you minutes.

Copies work the other way. If one server is up 99% of the time, then two that fail **independently** are both down for 0.01 x 0.01, which gives 99.99%. That word does all the work. Two servers with the same bad release, the same expired certificate or the same database don't fail independently. In real life, shared causes decide the result, and the formula is only the upper limit.

### An SLA isn't your availability

In December 2026, AWS promises 99.99% for EC2 when you use at least two zones, and 99.5% for a single server. If it misses the first number, but not badly, you get 10% of that EC2 bill as a credit. That's a discount. It isn't your lost orders, and it says nothing about your own bugs.

### Zones: the cheap and useful step

A **region** has several **availability zones**: separate data centres, close enough to copy data between them without a wait that users feel. Most systems that need HA need exactly this, and no second region.

Three things make it real:

1. **Copies in every zone**, and a load balancer that leaves out the dead one.
2. **State in two zones.** The database writes each change to a second zone before it says "saved". Then a zone can go and no confirmed data is lost. The standby takes over, which on Amazon RDS typically takes 60 to 120 seconds for the classic setup.
3. **Enough capacity that is already running.** Suppose you need 12 servers at the peak:

| Zones | Servers for each zone | Total | After losing one zone |
| --- | --- | --- | --- |
| 2 | 12 | 24 | 12 |
| 3 | 6 | 18 | 12 |

Three zones are cheaper than two for the same safety. That's the reason behind the usual "three zones".

Why not run 12 and let autoscaling replace the lost ones? Because you'd ask for new servers at the same moment as everybody else in that region. In the AWS outage of October 2025, starting new servers in Virginia didn't work normally for most of a day. Most servers that already ran kept running. A design that survives without starting anything is called **statically stable**.

### RTO and RPO

Two numbers describe a recovery plan, and the business has to choose them.

```mermaid
flowchart TD
  A["Last good copy of the data"] -->|lost data, RPO| B["Disaster"]
  B -->|time without service, RTO| C["Users can work again"]
```

- **RPO**, recovery point objective: how much data may be lost, measured in time. A backup each night means up to a day.
- **RTO**, recovery time objective: how long the service may be away.

Be honest when you calculate them. Your real RPO counts from the last backup that **works**, not from the last one that was planned. If last night's failed and nobody looked, it's two days.

The RTO starts when the service stops, not when you begin to type. Noticing, deciding, restoring, checking and switching users all count. Restoring 4 TB at 200 MB a second takes 5.6 hours, before anybody has checked a single row. If the promise is one hour, no backup tool can keep it. You need a second database that is already running.

### Four plans, from cheap to expensive

| Plan | In the second place | You come back in about |
| --- | --- | --- |
| Backup and restore | Only copies of the data | Hours to a day |
| Pilot light | Live data, no servers | Tens of minutes |
| Warm standby | Everything, but small | Minutes |
| Active-active | Everything, in full use | Seconds to minutes |

The times are orders of magnitude, not promises. The cost grows in the same direction.

The line between the two in the middle is simple. A pilot light can't answer a request until you start something. A warm standby can answer now, with less capacity.

**Active-active** sounds best, and it's the hardest. Two places accept writes, so two people can change the same thing at once, and somebody must decide who wins. Many teams choose a softer version: each customer has a home region, and only moves in an emergency.

Choose for each system, not for the company. Payments may need minutes. The monthly report can wait until tomorrow.

### Where failovers break

The database was promoted, and still nobody can work. These are the usual reasons:

- **Limits** in the second region, as in the opening. Also the kind of machine that you use may not be available there.
- **Things that exist only in one place**: container images, secrets, encryption keys, certificates, the DNS zone's control, the pipeline itself.
- **Old addresses.** DNS now points to the new place, but apps keep the old answer, or an open connection. Connections need a maximum age, and a short DNS cache time only helps clients that respect it.
- **An empty cache.** The new database gets all reads at once.
- **Repair tools that need the lost region.** Prefer steps that work without a control plane, meaning the part of the cloud that creates and changes things. Changing traffic with switches prepared before is safer than creating anything on the day.

And one danger is worse than being down: **split brain**. The old database wasn't dead, only cut off. Now both accept writes, and no tool can merge the two histories for you. So before the new one takes writes, the old one must be stopped for certain. That's called **fencing**: take away its network, its storage or its role.

> [!SENIOR]
> A multi-zone setup doesn't cover a whole region. From March 2026, drone strikes damaged AWS sites in the Gulf. According to press reports quoting AWS, Bahrain and one of the zones in the Emirates couldn't be restored, and data that was stored only there was lost. So even if you decide against a second region for running the service, keep a copy of the backups in one. That's cheap, and it answers the worst question.

### Copies are not backups

A replica repeats everything within milliseconds. Your mistakes too.

A **backup** is a copy that an error of today can't change. You need both: replicas for a dead machine, backups for a wrong `DELETE`, a bad migration, or an attacker.

Attackers know this, so they look for the backups first. Three properties make a copy survive them:

- **Another account**, with other people who can log in. If the admin of production can delete the backups, so can someone who stole that login.
- **A lock against deleting.** AWS Backup has a vault lock. In compliance mode, after a waiting time of at least three days, nobody can delete a copy before its time is over, including the root user and AWS. Object storage has the same idea, called object lock.
- **Old enough versions.** Attackers may wait for weeks. If you keep seven days, all seven may be bad.

## In practice

### A replica obeys, a backup remembers

Here is a Postgres 18 database with a live copy next to it, and an archive of its **WAL**, the log of all changes. A nightly base copy is in place. A booking table has 5,300 rows. Then somebody runs a `DELETE` with a condition that is true for every row:

```text
bookings=# delete from bookings where id > 0;
DELETE 5300

primary   0 rows
replica   0 rows
```

The replica did its job perfectly. It needed under a second to delete everything.

Now the backup. **Point-in-time recovery** takes the last base copy and replays the log, but stops just before the accident. On a new server, with the base copy in place, these lines are enough:

```ini
# postgresql.auto.conf of the NEW server
restore_command = 'cp /archive/%f %p'
recovery_target_time = '2026-12-27 06:40:24+00'
recovery_target_action = 'promote'
archive_mode = off
```

An empty file named `recovery.signal` in the data folder tells Postgres to do it. Then start it and read the log:

```text
LOG:  starting point-in-time recovery to 2026-12-27 06:40:24+00
LOG:  restored log file "000000010000000000000003" from archive
...
LOG:  recovery stopping before commit of transaction 755,
      time 2026-12-27 06:40:26.158603+00
LOG:  archive recovery complete

restored  5300 rows
```

Transaction 755 is the `DELETE`. All 5,300 rows are back, including the 300 that came after the base copy.

Two details matter in real life. Restore to a **new** server and leave the damaged one alone: it holds the good bookings that came after the accident, and you must copy those over. And look at how often the log is archived. A quiet Postgres sends a log file only when its 16 MB are full, unless you set `archive_timeout`. Without it, the last hours of a small database may exist nowhere else.

Managed databases do the same behind a button. Amazon RDS uploads the logs every five minutes, so that's roughly your RPO.

### A restore test that means something

"The backup job is green" proves that a job ended. This proves a backup:

```text
1  take last night's copy, in a separate account
2  restore it on a new server          start the clock
3  start the app against it
4  check with questions, not with "it's up":
   newest order is from last night? row counts in the usual range?
   one known customer complete, with files?
5  stop the clock, write the time down  this is your real RTO
6  delete the server
```

Run it by a schedule, let a script do it, and alert when it did **not** run. Put the measured time into a graph. Data grows, and one day the restore no longer fits into the promise.

## Pitfalls and interview traps

> [!TRAP]
> **"We have Multi-AZ and two read replicas, so we have backups."** All of them delete the same rows within a second. A backup is a copy that today's mistake can't reach.

> [!TRAP]
> **"Two servers with 99% give 99.99%."** Only if they fail independently. The same release, the same certificate, the same database, the same person with the same command: these take both. Say the formula and the word "independent" together.

> [!TRAP]
> **A plan that begins with "create".** On the day, everybody creates. Limits, missing capacity and a cloud control plane under stress are likely. What already runs is worth more than what the plan would start.

> [!TRAP]
> **Automatic failover between regions on one health check.** A short network problem moves the whole company, loses the last seconds of data, and now you have to move back. Between zones, let it be automatic. Between regions, let the machine prepare and a person decide, unless you've practised it often.

> [!TRAP]
> **Forgetting the way back.** After a failover, the old region has old data. Going home is a second, planned migration: copy back, wait until it's in sync, switch at a quiet hour. Nobody writes this part of the plan.

## Interview questions

### Q1. What is the difference between high availability and disaster recovery?

High availability means that normal failures don't become outages. A server, a disk or a zone stops, and another copy takes over in seconds to a minute or two, without a person. It protects against broken hardware and small network problems.

Disaster recovery is for what HA can't cover: a lost region, deleted data, ransomware, a bad migration. There we accept a visible interruption and maybe some loss, but both have a limit that we agreed on, and there's a tested way back.

The best example for the difference is a wrong `DELETE`. A highly available database copies it to all standbys at once, and stays perfectly available while being empty. Only a backup helps.

So I plan both. Zones for availability, backups in another account and region for disasters. A second running region comes only if an hour of downtime costs more than the region does.

### Q2. Explain RTO and RPO with an example.

RPO says how much data we may lose, as time. RTO says how long we may be away.

Take a clinic's booking system. If we copy the database every night at two and it dies at noon, ten hours of bookings are gone. The RPO that we really have is up to 24 hours. If restoring takes five hours and we need one hour to notice and decide, the RTO that we really have is six.

Now I ask the clinic. Perhaps they say: at most five minutes of bookings, and back within an hour. Five minutes means that we ship the database log all the time. One hour means that a standby must already exist, because the restore alone takes too long.

So these numbers choose the design, and not the other way round. And they have a price, so the business has to decide, not me.

### Q3. Your service calls four others for each request, and each has 99.9%. What is the best availability you can promise?

If all four are needed, I multiply: 0.999 to the power of four is about 99.6%, and that's before my own failures. In 30 days it's nearly three hours. So I can't promise 99.9%, even with perfect code.

There are three ways out. Make some calls unnecessary for the answer: a cached copy, a default value, or work that happens later through a queue. Then they don't count any more. Improve the one that is really worst. Or promise less, honestly.

In practice, I'd first count which of the four are hard dependencies. Usually it's one or two.

### Q4. Two servers, each up 99% of the time. Why don't you get 99.99%?

The calculation is right for independent failures: both are down for 1% of 1% of the time. But most real failures aren't independent.

Both get the same release at the same time. Both use the same database, the same DNS name, the same certificate that ends on Sunday. A traffic peak hits both. And one alone must be able to carry the full load. If each runs at 70%, losing one overloads the other, and then I had two servers but no redundancy.

Then there's the switch itself. The load balancer needs some seconds to notice, and requests fail in that time.

So I'd use the formula as the upper limit. To come closer to it, I remove what they share: other zones, releases in steps, and enough free capacity to lose one.

### Q5. We run a database with a standby in another zone and two read replicas. Do we still need backups?

Yes, without discussion. The standby and the replicas protect against a dead machine. They copy every change within a second or less, and a wrong `DELETE`, a broken migration or an attacker's change is a change like any other.

A backup is a copy that is frozen. With the change log archived too, I can restore to any second, for example to one minute before the accident.

I'd ask three questions about the backups. Are they in another account, so that a stolen production login can't delete them? How far back do they go, since some damage is found only after weeks? And when did somebody last restore one, and how long did it take?

If the last answer is "never", we don't have a backup yet. We have files.

### Q6. Name the usual disaster recovery strategies and when you'd choose each.

Backup and restore is the cheapest: only the data is in the second place, and we build the rest with infrastructure as code. It takes hours, and it's fine for internal tools.

Pilot light: the database is copied there all the time, but no servers run. We start them when needed, so it takes tens of minutes.

Warm standby: a small but complete copy runs and could answer now. We only scale it up. That fits a shop where an hour costs real money.

Active-active: both places serve users all the time. The recovery is almost nothing more than moving traffic, but writes in two places make conflicts, and the cost is about double or more.

I choose for each system from its RTO and RPO. And I prefer a simpler plan that we practise twice a year over a better one that exists only on paper.

### Q7. What is wrong with this recovery plan?

```yaml
rto: 1h
rpo: 15m
database: { size: 6 TB, backup: nightly, stored_in: same account }
steps:
  - restore the latest backup in region B      # about 250 MB/s
  - terraform apply (state bucket in region A)
  - push images from CI to region B
  - change DNS, TTL 24h
last_test: never
```

It can't meet its own numbers. A nightly backup loses up to a day, not 15 minutes. And 6 TB at 250 MB a second need about 6.7 hours, before anything else happens.

Then the steps depend on the lost region. The Terraform state is there. The images are created after the disaster, by a pipeline that may be gone too. The DNS answer is cached for a day, so many users keep going to the dead region.

The backup is in the same account, so one stolen login can delete both the database and its copy.

I'd run a live copy of the database in B, keep state and images in both regions, set a TTL of a minute, move backups to a separate account with a lock, and check the quotas in B. Then I'd test it.

### Q8. How do you test backups?

By restoring them, with a clock, on a schedule. A script takes last night's copy, restores it on a new server in a separate account, starts the app against it, and asks questions: is the newest order from last night, are the row counts in the usual range, can one known customer be read completely, with files?

Then it stores the time and deletes the server. That time is our real RTO. I put it on a graph, because data grows.

I alert when the test hasn't run, not only when it failed. A job that silently stopped months ago is the classic case.

Once or twice a year, people do it by hand without the script's author. That shows whether the instructions work, who has the rights, and whether the key to decrypt the backup is stored somewhere else than in the system that we just lost.

### Q9. What is split brain, and how do you avoid it?

Two databases both believe that they are the leader, and both accept writes. It happens when the old leader is cut off from the network but still alive, and the others promote a new one. For some minutes customers write to both. Afterwards two histories exist, with the same order number for different orders, and no tool can merge that correctly.

I avoid it in two ways. First, a majority decides. With three voters in three zones, the side with only one voter must stop accepting writes. That's why clusters have odd numbers.

Second, fencing: before a new leader starts, the old one is made harmless. Turn it off, take its storage, or block it in the network. Hoping that it's dead isn't enough.

If I can't be sure, I stay down a bit longer. A few more minutes of downtime are cheaper than repairing two histories by hand.

### Q10. Should a failover to another region be automatic?

Between zones, yes. The data is in both places, moving is cheap, and a person would be too slow.

Between regions, usually not. The copy runs behind by some seconds, so moving loses confirmed data. Coming back is a project of its own. And the check can be wrong: a network problem near the monitoring looks exactly like a dead region.

So I automate everything except the decision. One command or button that does all steps, in order, and a page that shows the replication lag, the health seen from several places, and what we'd lose now. A named person on call may press it. They don't have to find a director first.

I'd also set a rule before the day: for example, "if it's not better after 20 minutes and there's no clear sign of repair, we move". Otherwise people wait for two hours, because it might come back at any moment.

### Q11. After a big cloud outage, the CEO wants the product to run in two regions. How do you answer?

I'd take it seriously and turn it into a choice with prices.

First: what did the outage cost? Say eight hours, and a number from sales. How often does something like that happen? Then what would have helped. In many region outages, the servers that already run keep working, and what fails is starting new ones or one managed service. More spare capacity and fewer hard dependencies might cover most of it for a small part of the money.

Then I show three options. Backups and code ready in a second region: a few days of work, back in hours. A warm standby: months, a much larger database and hosting bill, back in minutes. Active-active: changes in the product itself, because two places write data.

I'd recommend the smallest step that covers the real risk, usually a copy of the data in a second region plus a practised plan, for the few systems that matter. I'd also say what we'd stop doing to have time for it. If the CEO still wants more after seeing the numbers, that's a fair business decision.

> [!SENIOR]
> Point out the hidden cost: two regions must be kept equal every day. A standby that is six weeks behind in releases and settings fails on the day it's needed. Regular traffic to it, even 5%, is the best test.

### Q12. How do you make sure that ransomware can't take the backups as well?

I assume that the attacker has the login of our most powerful admin. What can that login delete?

So the backups go to a separate account. Production may write into it, but nobody there can delete or change. Different people manage it, with their own strong login. The copies are locked for a fixed time. In AWS Backup's compliance mode, even the root user can't remove them early.

I keep at least one line of older copies, for example monthly ones for a year, since attackers may sit in a system for weeks. The keys for decryption are also not only in the attacked account.

The restore is different too. I don't restore into the same environment, because the attacker may still be in it. We build a clean account from code, restore there, look for changes that the attacker left in the data, and only then connect users.

And I measure how long that takes for our real amount of data. Many companies have good backups and learn that they need two weeks to put them back.

### Q13. The main region is down. There's a recovery plan, but nobody has ever tried it. Do you use it?

I compare two risks, and I keep both ways open.

In the first minutes, one person looks at the provider's status and at our own numbers: what exactly is broken? If running servers still answer and only starting new ones fails, I freeze deployments and scaling, and we wait. Moving would make it worse.

At the same time a second person starts the plan's harmless steps: check that the copy is healthy and how far it's behind, check limits, start servers in the second region, test them without users. Nothing there is lost if we stop.

The one step that can't be taken back is promoting the database. Before it I ask the business owner with clear numbers: "We lose about 40 seconds of orders, and we expect to be back in 30 minutes. If we wait, we don't know."

I'd rather start with something small: read-only mode, or one product. And I'd write down each problem as we go, because this is the exercise that we should have done in spring.

## Problem solving

### Problem 1: Choose plans for three systems

A library network has three systems. The loan desk: 200 GB, staff can write on paper for about two hours, no loan may be lost. The public catalogue: 50 GB, changes once a night, should be back in 15 minutes. The statistics: 3 TB, used monthly. The budget allows one expensive solution. What do you choose?

#### Solution

| System | Needs | Plan |
| --- | --- | --- |
| Loan desk | RPO near 0, RTO 2 h | Two zones, log archive, copy in region B |
| Catalogue | RPO a day, RTO 15 min | Two small copies, one in region B |
| Statistics | Days are fine | Nightly backup to another account |

The loan desk gets the money, but not for a warm standby. With two hours on paper, a restore in a second region fits: 200 GB at 200 MB a second take 17 minutes. What it needs is the data. A synchronous copy in a second zone covers a lost zone, and a log that is copied to region B all the time covers a lost region, with a loss of seconds to minutes. I'd say this gap openly: "no loan may be lost" isn't true if the whole region goes at once. The paper slips from the last minutes close it.

The catalogue looks demanding, but it's easy, because it only changes at night. Export it as files or a read-only database, and put it in two places behind a CDN. That's nearly active-active for very little money, since nobody writes.

The statistics can be calculated again from the other two. 3 TB in cheap storage with a lock is enough.

### Problem 2: How long until we are back?

Backup every night at 01:00, 2.4 TB. The change log is archived every 5 minutes. A restore runs at 300 MB a second. Replaying the log takes 1 hour for 6 hours of changes. The database is lost at 19:00. It takes 15 minutes to decide, and 20 minutes to check and switch. Calculate the loss and the time, then make it shorter.

#### Solution

```python
decide, check = 15, 20                         # minutes
copy = 2.4e12 / 300e6 / 60                     # bytes / bytes a second
replay = 18 / 6 * 60                           # 01:00 to 19:00
print(round(copy), round(replay))              # -> 133 180
print(round((decide + copy + replay + check) / 60, 1), "hours")  # -> 5.8 hours
```

At most 5 minutes of data are lost, and the service is back at about 00:50.

The surprise is that replaying takes longer than copying. So the first improvement is a base copy every 6 hours: at most 60 minutes of replay, and 3.8 hours in total.

Below that, no backup helps, because copying alone takes over two hours. A standby that follows the live database brings it down to the 35 minutes of deciding and checking. And then the largest part is people, so the next step is a prepared command and a clear rule for who decides.

## Recap

- HA hides small failures. DR brings you back from big ones, with an agreed time and loss.
- 99.99% is 4.3 minutes in 30 days: no person can be part of that repair.
- Parts in a row multiply. Copies help only as far as they fail independently.
- Three zones with half of the peak in each are cheaper than two with all of it. Don't count on starting servers during an outage.
- RPO is the lost data, RTO the time away. Both count from what works, not from what is planned.
- Backup and restore, pilot light, warm standby, active-active: choose for each system.
- Failovers break on limits, missing images and keys, old DNS answers and tools that live in the lost region.
- Replicas copy mistakes. Backups belong in another account, locked, and old enough.
- A restore test with a clock is the only proof. Alert when it hasn't run.
