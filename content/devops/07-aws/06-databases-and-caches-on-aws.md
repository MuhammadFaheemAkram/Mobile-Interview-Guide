---
title: Databases and Caches on AWS
summary: "RDS, Aurora, DynamoDB and ElastiCache: what a standby is good for, what your app must do in a failover, how DynamoDB keys and bills work, and how to choose."
level: core
tags: [aws, rds, aurora, dynamodb, elasticache, failover]
checked: 2026-12-27
---

## Overview

The server under the main database dies. RDS notices, promotes the standby, and reports "Multi-AZ instance failover completed" after 70 seconds. Most of the API is back. Two of the eight API servers are not. They stay stuck, for about a quarter of an hour, and then recover without help.

The database wasn't the problem any more. Those servers held open connections to a machine that had vanished without a goodbye. Their queries went to a dead address, and Linux sent the same bytes again and again before it gave up. I repeated it with containers and a firewall that drops everything:

```text
psql, default settings       query hangs for 15 min 39 s
psql, tcp_user_timeout=10 s  query fails after 10 seconds
```

A managed database takes away the installation, the patches, the backups and the failover. It doesn't take away what your app does in those 70 seconds, how the data is modelled, or what it costs.

AWS has more than ten database services. Interviews are about four: **RDS** (ordinary Postgres or MySQL, run by AWS), **Aurora** (AWS's own storage under the same Postgres or MySQL), **DynamoDB** (key-value, without servers) and **ElastiCache** (memory). Expect "Multi-AZ or read replica?", "what happens in a failover?", "why DynamoDB?" and "why is it throttled when we pay for on-demand?".

## How it works under the hood

### Standby and replica are two different things

RDS gives you a server with a disk, and a DNS name such as `clinic.abc123.eu-west-1.rds.amazonaws.com`. You connect to the name. You never log in to the machine.

```mermaid
flowchart TD
  APP["App"] -->|reads and writes| P["Primary, zone a"]
  P -->|each write, waits| S["Standby, zone b"]
  P -->|a bit later| R["Read replica"]
  APP -->|some reads| R
```

| | Multi-AZ standby | Read replica |
| --- | --- | --- |
| Copy is made | Before the commit returns | After it |
| Can you read from it? | No | Yes, slightly old data |
| When the primary dies | Takes over by itself | You must promote it |
| Reason to pay for it | Staying alive | More reads, reports |

So the standby that costs as much as the primary does no visible work. That's by design. And a replica isn't a safe failover target: the last writes may not have arrived.

There's a third form, the **Multi-AZ cluster**, with two standbys that you can read. A commit waits for one of them. It's for Postgres and MySQL.

The general theory of replicas and lag is in the Scaling Postgres topic in the Python track.

### What a failover is, second by second

1. RDS decides that the primary is gone. A dead host, a lost network, a broken disk, or you pressed "reboot with failover".
2. The standby replays what is left in its log and becomes the primary.
3. AWS changes the DNS record. The name stays, the address is new.

AWS says 60 to 120 seconds is typical for one standby, and under 35 seconds for the cluster form. A long recovery of big transactions makes it longer.

Your app has three duties in this time:

- **Ask DNS again.** Some runtimes keep an address for a long time. AWS advises at most 60 seconds for the JVM.
- **Give up on dead connections quickly.** That's the opening. `connect_timeout` helps only for new connections. An open one needs a limit for bytes that nobody confirms.
- **Retry what is safe to repeat.** If the connection breaks during a commit, you don't know if it was saved.

A pool that tests a connection before use helps when the server closed it properly. When the server vanished, the test itself hangs, unless it has a time limit too.

### Aurora: the same SQL, other storage

In RDS, each server has its own disk. **Aurora** puts all servers of a cluster on one shared storage layer. It keeps six copies of the data in three zones. It can lose two copies and still write, and three and still read.

That changes three things:

- A replica doesn't need its own copy of the data. You can have 15, and they're usually some tens of milliseconds behind.
- A replica can become the primary quickly, because the data is already there. AWS says usually under 60 seconds, often under 30. Without any replica, the old server has to come back first, which can take up to about 10 minutes.
- The disk grows by itself, up to 256 TiB.

It isn't free. In Virginia in December 2026, a `db.r8g.large` with Postgres costs $0.239 an hour on RDS and $0.276 on Aurora. On top, Aurora charges $0.20 for a million disk operations, or a higher fixed price in the I/O-Optimized mode. A badly indexed query is then not only slow. It's on the bill.

**Aurora Serverless v2** changes the size of the server while it runs, and can pause at zero. It's good for uneven load and test systems. A steady load is cheaper on a fixed size.

### Connections are the first limit

Each Postgres connection is a process with its own memory. Twenty containers with a pool of 20 want 400 of them. With Lambda it's worse: each parallel run has its own connection.

**RDS Proxy** sits between. It keeps a small pool to the database and gives a connection to a client only for one transaction. It also hides much of a failover, because clients stay connected to the proxy.

Sharing works only if a session leaves nothing behind. After a `SET`, a temporary table or a session lock, the proxy ties the client to one connection. That's called **pinning**. If all clients are pinned, you pay for a proxy that shares nothing. Watch `DatabaseConnectionsCurrentlySessionPinned`.

### Backups, and what a restore gives you

RDS takes a snapshot every day and saves the log every few minutes. So you can go back to any second of the last days: up to 35, you choose. The newest point is usually about 5 minutes ago.

Three facts surprise people:

- A restore always makes a **new** instance with a new address. It takes minutes to hours, and somebody must point the app to it.
- Deleting an instance deletes its automatic backups by default. Manual snapshots stay.
- Backups in the same account die with the account. For the worst day, copy them to another account, and to another Region if the business needs that.

### DynamoDB: you design for the questions

DynamoDB stores **items** of up to 400 KB in a table. Each item has a **partition key**, which decides where it lives, and often a **sort key**, which orders the items with the same partition key.

There are no joins, and only two cheap ways to read: get one item by its full key, or **query** the items of one partition key in sort order. Everything else is a **scan**: read all, pay for all.

So you start with a list of the questions that the app asks. For a library:

| Question | Partition key | Sort key |
| --- | --- | --- |
| Profile of member 7 | `MEMBER#7` | `PROFILE` |
| Loans of member 7 | `MEMBER#7` | `LOAN#...` |
| Copies of a book | `BOOK#dune` | `STOCK` |
| Overdue in the north branch | index: `north` | index: due date |

The last row needs a **global secondary index** (GSI): a second copy of the items with other keys, which AWS keeps up to date a moment later. You can't read a GSI with strong consistency. And each write to the table is also paid as a write to the index.

### Capacity, and the hot key

A write of up to 1 KB is one unit, a strong read of up to 4 KB is one unit, and a normal ("eventually consistent") read costs half. Sizes round up. A 1.5 KB item costs 2 units to write.

**On-demand** bills each unit. **Provisioned** bills a reserved rate per hour, used or not.

Behind the table are **partitions**, and each one can do 1,000 write units and 3,000 read units a second. All items with one key start on one partition. DynamoDB can split a busy key by its sort key after a while, but not when every write goes to the end, as with a time. So if you write every order of the day under `ORDERS#2026-12-27`, you get about 1,000 writes a second, while the table's graph shows plenty of room. On-demand doesn't change that.

A new on-demand table also starts with a limit: 4,000 writes and 12,000 reads a second. After that, it takes up to double its earlier peak at once. For a launch, you can order "warm throughput" beforehand.

### ElastiCache: fast, and allowed to forget

ElastiCache runs **Valkey** (the open continuation of Redis), older Redis versions and Memcached. For something new, take Valkey. Redis on ElastiCache stops at version 7.1, and Valkey costs 20 percent less for the same node.

Copies to the replica are made after the answer. So a failover can lose the last writes. That's fine for a cache and for most counters. It isn't fine for the only copy of an order.

Two rules keep you out of trouble. Everything has an expiry time. And the database can survive an empty cache, or you have a plan to fill it slowly.

## In practice

### An RDS instance that can be lost safely

```hcl
resource "aws_db_instance" "clinic" {
  identifier     = "clinic"
  engine         = "postgres"
  engine_version = "18"
  instance_class = "db.m8g.large"

  allocated_storage     = 100
  max_allocated_storage = 300 # may grow by itself up to here
  storage_type          = "gp3"
  storage_encrypted     = true

  multi_az                = true
  backup_retention_period = 14 # days, 35 is the maximum
  copy_tags_to_snapshot   = true

  username                    = "clinic_admin"
  manage_master_user_password = true # kept in Secrets Manager

  deletion_protection       = true
  skip_final_snapshot       = false
  final_snapshot_identifier = "clinic-final"
}
```

`multi_az = true` doubles the price of server and disk: from $123 to $245 a month for this class, and from $11.50 to $23 for the disk. For a clinic it's an easy yes. For a test system, no.

A disk can't be made smaller in place. So don't start with 2 TB "to be safe". Let it grow.

### Connection settings that survive a failover

These are standard Postgres client settings, read by `psql` and psycopg. In a service file, a comment needs its own line, or the value is refused:

```ini
# a new connection must stand after 3 s
connect_timeout=3
# sent bytes unconfirmed for 10 s (in ms): give up
tcp_user_timeout=10000
# quiet for 30 s: ask if you're still there
keepalives_idle=30
keepalives_interval=10
keepalives_count=3
```

I cut the network in the middle, twice:

```text
query sent to the dead server      error after 10 s
waiting for the answer of a query  error after about 40 s
new connection                     error after 3 s
```

The second case is why you need the keepalive too. Nothing was being sent, so only a regular question finds out. Asyncpg has its own `timeout` and `command_timeout` for this.

### DynamoDB: lend the last copy

Two members want the last copy in the same second. Don't read, check and write. Send the condition with the write:

```python
from botocore.exceptions import ClientError

def lend(table, book):
    try:
        table.update_item(
            Key={"pk": f"BOOK#{book}", "sk": "STOCK"},
            UpdateExpression="SET copies = copies - :one",
            ConditionExpression="copies > :zero",
            ExpressionAttributeValues={":one": 1, ":zero": 0},
        )
        return "lent"
    except ClientError as error:
        if error.response["Error"]["Code"] == "ConditionalCheckFailedException":
            return "no copy left"
        raise
```

The second call answers `no copy left`. DynamoDB checks and writes in one step, so there's no gap.

### A query and a scan that look alike

```python
from boto3.dynamodb.conditions import Attr, Key

loans = table.query(
    KeyConditionExpression=Key("pk").eq("MEMBER#7") & Key("sk").begins_with("LOAN#"))

emma = table.scan(FilterExpression=Attr("book").eq("Emma"))
print(emma["ScannedCount"], "read,", emma["Count"], "returned")
```

```text
4 read, 1 returned
```

The filter runs **after** the read. You pay for 4. In a table of 1 GB, one such scan costs 131,072 read units, about 1.6 cents. That sounds small. Behind a button that is pressed a million times a month, it's $16,384.

There's also a bug waiting. One answer holds at most 1 MB of data that was read. With a filter you can get zero items **and** a `LastEvaluatedKey`, which means "ask again, there's more".

### On-demand or provisioned?

Compare the price of a million writes (Virginia, December 2026):

- On-demand: $0.625.
- Provisioned: $0.00065 an hour for one unit, which can write 3,600 times in that hour. Used completely, that is $0.18 for a million.

$0.18 is 29 percent of $0.625. So provisioned is cheaper only if you use more than about **29 percent** of what you reserve, day and night. Reads give the same number. Start with on-demand, look at a month of graphs, and then decide.

## Pitfalls and interview traps

> [!TRAP]
> **"We have Multi-AZ, so we can read from the standby."** In the normal form it has no address and takes no queries. And "we have a replica, so we're highly available" is the same mistake the other way round.

> [!TRAP]
> **Multi-AZ as a backup.** A wrong `DELETE` is on the standby before the commit returns. Only a backup from before the mistake helps.

> [!TRAP]
> **"DynamoDB scales without limit."** A table does. One key doesn't. Name the 1,000 writes a second for one partition and say how you spread the load.

> [!TRAP]
> **DynamoDB because it's modern.** If the questions change every week, or people need reports with joins, you'll rebuild SQL by hand. Choose it for known questions at high volume.

> [!TRAP]
> **Never trying the failover.** "Reboot with failover" is one button. Until you press it in a test system with load, you don't know what your connection pool does.

## Interview questions

### Q1. What is the difference between Multi-AZ and a read replica in RDS?

Multi-AZ is for staying alive. RDS keeps a standby in another zone, and each commit waits until the standby has the data. If the primary fails, the standby takes over by itself behind the same DNS name. In the classic form I can't read from it.

A read replica is for more read capacity. It gets the changes a little later, so it can show old data. I can send reports and lists to it. If the primary dies, I'd have to promote it myself, and I might lose the last writes.

For production I normally start with Multi-AZ and add a replica only when reads are really the problem. There's also a Multi-AZ cluster with two readable standbys, which does some of both for Postgres and MySQL.

### Q2. The primary database fails at night. What happens, and what does the application see?

RDS notices it, promotes the standby and changes the DNS record. For one standby that's typically one to two minutes. Nothing that was committed is lost, because the copy is synchronous.

The application sees errors: open connections break and new ones fail for a while. What matters is how it comes back. It must resolve the name again, throw away dead connections, and retry only what is safe to repeat.

The nasty case is a host that disappears without closing its connections. Then a query can hang for many minutes, because the operating system keeps sending. So I set a TCP user timeout or a command timeout in the database driver.

I'd test this on purpose, with "reboot with failover" under load, and measure how long users really see errors.

### Q3. When do you pay more for Aurora instead of RDS?

I look for one of its advantages that we need. Many read replicas with little lag. A failover that is usually faster. Storage that grows by itself to very large sizes. A copy in another Region that is about a second behind.

If we have one Postgres of 200 GB with moderate load, RDS is simpler to predict and often cheaper. Aurora's server hour costs more, and in the standard mode each million disk operations is billed too.

I'd compare with our real numbers: the I/O count is in CloudWatch. AWS's own rule is to consider the I/O-Optimized mode when I/O is more than a quarter of the Aurora bill.

I also keep in mind that Aurora exists only at AWS, although the SQL side stays compatible.

### Q4. Lambda functions exhaust the connections of your Postgres. What do you do?

Each parallel run of a function opens its own connection. With 500 parallel runs, that's 500 connections, and the database stops accepting new ones.

First I limit the number of parallel runs, so that the database can't be flooded. Then I open the connection outside the handler, so that the next run in the same environment uses it again.

If that isn't enough, I put RDS Proxy in between. It shares a few database connections between many clients, one transaction at a time. I check that our code doesn't pin sessions, for example with `SET` commands, because then the proxy can't share.

I'd also ask why so many run at once. If they process a queue, a lower concurrency is free and makes the work slower but safe.

### Q5. How do you choose the keys of a DynamoDB table?

I write down the questions first: "orders of one customer, newest first", "one order by its id". Then I choose keys so that each frequent question is one get or one query.

The partition key should have many different values, and the load should spread over them. A customer id is usually good. A date or a status is bad, because all traffic meets at one value.

The sort key gives order and grouping: with `ORDER#2026-12-27#81`, I can ask for a range of dates.

For another view, I add a global secondary index. It costs extra writes and is slightly behind. If I need five indexes for questions that nobody planned, that tells me the data wants a relational database.

### Q6. Your on-demand DynamoDB table is throttled, though the traffic is far under the table limit. Why?

Most likely a hot key. The limits apply for each partition: 1,000 write units and 3,000 read units a second. If many requests go to one partition key, that partition is full while the rest are idle.

I'd confirm it with Contributor Insights for DynamoDB, which shows the most used keys.

Then I spread the load. For a counter or a popular item, I add a suffix, such as `VOTES#42#0` to `VOTES#42#9`, write to a random one and add them when reading. For popular reads, I put a cache in front.

Other causes: a new table that got far more than its starting capacity, or traffic that more than doubled within half an hour. Those are solved with warm throughput. A slow index is possible as well, because a throttled GSI slows writes to the table.

### Q7. What is wrong with this DynamoDB code?

```python
item = table.get_item(Key={"pk": "BOOK#dune", "sk": "STOCK"})["Item"]
if item["copies"] > 0:
    item["copies"] -= 1
    table.put_item(Item=item)
    create_loan(member, "dune")
```

Two requests can read `copies = 1` at the same time. Both write 0, and both create a loan. One book is lent twice. The read is also eventually consistent by default, so it may be old even without a race.

`put_item` replaces the whole item. If somebody changed the shelf number in between, that change is lost.

I'd use `update_item` with `copies - 1` and the condition `copies > 0`. And because the loan and the stock belong together, I'd write both in one `TransactWriteItems` call. A transaction costs double the write units, which is fine here.

### Q8. Someone deleted data by mistake an hour ago. How do you get it back from RDS?

I note the time and stop whatever is still deleting. Then I restore to a point in time just before the mistake. RDS builds a **new** instance from the last snapshot and the log. The production database stays as it is.

From the copy, I export the lost rows and insert them into production, after checking what changed since then. I replace the whole database only if nearly everything is damaged, because that would throw away an hour of good data.

How long it takes depends on the size, so I want to know it before the bad day. A restore exercise every few months gives a real number.

I'd also check our protection: enough retention days, deletion protection on, and a copy of the backups in another account.

### Q9. You put a cache in front of the database. What can go wrong?

The first problem is old data. I decide for each kind of data how old it may be, set an expiry, and delete the entry when the data changes.

The second is what happens without the cache. If ElastiCache fails or is emptied, all reads hit the database at once. If the database only survives because of the cache, the cache has become a critical system. So I run it with a replica in another zone, limit the parallel reads for the same key, and test with a cold cache.

The third is using it as storage. Replication is asynchronous, and memory fills up. When it's full, entries are thrown out by the eviction policy. A session may live there, an order may not.

I watch the hit rate, evictions and memory. A hit rate that falls after a deploy often means that a key changed.

### Q10. You need a major version upgrade of a production Postgres on RDS. How do you do it?

I'd use a blue/green deployment. RDS builds a second, "green" environment, keeps it in sync, and I upgrade that one. I run tests and important queries against it while production goes on.

The switch then takes a few seconds, typically five or less. During it, writes stop and connections break, so the app needs the same reconnect behaviour as in a failover.

Before that I check the extensions, the parameters and the limits of logical replication, such as tables without a primary key. After it, I watch the query plans, because a new version can choose differently, and I run `ANALYZE`.

Going back is the weak point. The old environment stays, but it doesn't get the new writes. So I decide within the first minutes whether we stay, and we agree on the signs beforehand.

### Q11. How would you choose a database for a new service?

I start with Postgres on RDS and look for a reason not to. It handles most products for years, everybody can query it, and it doesn't force me to know all questions in advance.

I'd choose DynamoDB if the access is simple and known, the volume is large or very uneven, and nobody wants to run anything. Typical examples: sessions, shopping carts, device states, events by user.

Aurora comes in when Postgres needs more readers or a faster failover than RDS gives. A cache comes when I can show a hot read that a good index doesn't solve.

Then I check three practical things: does the team know it, what does it cost at ten times the load, and how would we get the data out again.

> [!SENIOR]
> Give the number that would change your mind: "above about 5,000 writes a second, or when the database takes more than half of an engineer's time, I'd look again". A choice with an exit condition sounds very different from a favourite.

### Q12. The database costs 40 percent of the AWS bill. Where do you look?

First at what is there: test databases that run all night, old snapshots, a second standby for something unimportant. That's quick money without risk.

Then the size. If the CPU is at 10 percent and the memory isn't under pressure, a smaller class is enough. Moving to the Graviton classes usually gives a better price for the same work. For Aurora, I look at the I/O line. One missing index can be the largest item there.

Only after the size is right do I commit to it. For servers of a fixed size, a Database Savings Plan gives up to 20 percent for one year (up to 35 for serverless). A reserved instance gives about a third, but ties me to one instance family. If I buy first, I lock in the waste.

I wouldn't save on Multi-AZ or backups for production. I'd rather show the product owner what an hour of downtime costs and let them decide with the number.

> [!SENIOR]
> Also ask what the data is for. Three years of events in the main database may cost ten times more than the same data in S3, and they slow down every backup. Moving them away is often the largest saving.

### Q13. Could you run your own Postgres on EC2 to save money?

Yes, and the hourly price would be lower. But then replication, failover, backups, patches and monitoring are ours. A failover that we built and rarely test is a risk that isn't on the invoice.

I'd do it in special cases: an extension that RDS doesn't allow, a need for full control, or so many databases that a team of specialists pays off.

I'd put the comparison on one page: the price difference for a month, the hours to build and to maintain, and what an outage costs us. For one or two databases, RDS nearly always wins. For a company with 300 databases, the answer can be different, and then I'd also look at an operator on Kubernetes.

## Problem solving

### Problem 1: Will it fit, and what does it cost?

A delivery app stores the position of 6,000 couriers every 5 seconds, 12 hours a day. An item has 300 bytes. The app shows the **latest** position of one courier, and keeps the trail of a day for 30 days. Design the DynamoDB keys, check the limits, and calculate the cost of writes for a month of 30 days. On-demand writes cost $0.625 a million.

#### Solution

**Keys.** Partition key `COURIER#17#2026-12-27`, sort key the time. "Latest" is a query in reverse order with a limit of 1. The trail is a query of one partition.

**Limits.** 6,000 / 5 = 1,200 writes a second. One unit each, because 300 bytes round up to 1 KB. Each courier writes 0.2 a second to their own key, so nothing is hot. With the date alone as the partition key, all 1,200 would meet at the end of one key, over the limit of 1,000.

**Cost.** 1,200 x 43,200 seconds x 30 days = 1,555 million writes. x $0.625 = **$972 a month**.

**Better.** Most of each unit is wasted: 300 bytes in a unit of 1 KB. Let the phone send three positions in one item of 900 bytes, every 15 seconds. That's a third of the writes, $324. The price is a map that is up to 15 seconds old, so ask the product owner. Or keep only the latest position in a cache and write the trail in batches.

Deleting is free with **TTL**: give each item an expiry time, and DynamoDB removes it later, usually within a few days.

### Problem 2: The restore that nobody could use

A team restores production to 14:05, one minute before a bad script. After 50 minutes the new instance is "available". The app still shows the damaged data, and connections to the new instance time out. What did they miss?

#### Solution

Two separate things.

The app still shows old data because a restore makes a **new instance with a new DNS name**. Nothing points to it. Either change the app's setting, or rename the instances: first the damaged one, then the new one to the old name.

The connections time out, and don't get "refused". So packets are dropped on the way. A restored instance gets the VPC's default security group if you don't name one, and that one doesn't allow the app. Attach the right group.

The deeper mistake: both would have shown in a rehearsal. Write the restore as a script or a runbook, with security group, parameter group, Multi-AZ and names. Run it every quarter and write down the time. Then "50 minutes plus searching" becomes a number that you can promise.

## Recap

- A Multi-AZ standby keeps you alive. A read replica gives you more reads. Neither is a backup.
- A failover takes one to two minutes on RDS, and your driver's timeouts decide what users see.
- Aurora shares one storage with six copies. It's faster to fail over, and you pay for I/O.
- RDS Proxy shares connections, unless sessions are pinned.
- A restore is a new instance with a new name. Practise it.
- DynamoDB: list the questions, then choose keys. A filter doesn't make a scan cheaper.
- One partition does 1,000 writes and 3,000 reads a second, also with on-demand.
- Provisioned capacity pays off above about 29 percent use.
- A cache may lose data and must be allowed to be empty.
