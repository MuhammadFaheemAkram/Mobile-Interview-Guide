---
title: Design a Move to the Cloud
summary: "From 22 rented servers to AWS with minutes of downtime: what moves first, what can't be split, a database cutover with a way back, and the forgotten things that delay the end."
level: senior
tags: [migration, aws, postgres, system-design, rollback]
checked: 2026-12-27
---

## Overview

The copy of the database in AWS is complete. Row counts are equal, checksums are equal, the delay is zero. So the traffic moves, in the middle of the night. Pages load, people can log in, prices are right. Then the first order comes in:

```text
ERROR:  duplicate key value violates unique constraint "orders_pkey"
DETAIL:  Key (id)=(1) already exists.
```

Every new order fails. The rows were copied, all 1.5 million of them. The **sequence**, the counter that gives out the next number, wasn't. On the new side it starts at 1.

It's a small thing, and it takes one minute to fix when you know it. That's the nature of a migration. The large parts are planned for months, and then a counter, a cron job or a forgotten address decides about the night.

> "We have 22 servers in a rented data centre. Design our move to AWS. The shop can't be down for more than 15 minutes, and the contract there ends in seven months."

Interviewers use this case to see how you handle risk. The drawing of the new system is the easy third. They push on the order of the steps, on the database, on the moment after which there is no way back, and on what you do when month six comes and four servers are still running.

## Step 1: Requirements

| You ask | They answer | What it changes |
| --- | --- | --- |
| Why are we moving? | The contract ends, and hardware takes ten weeks to get | The date is fixed. Reduce scope, not safety |
| How long may it stop? | 15 minutes at night, once | No "copy everything, then start". We need continuous replication |
| How much data may be lost? | No order | Writes stop on one side before they start on the other |
| What runs there? | They have a list from 2023 | The list is wrong. We measure it |
| Who does it? | Four engineers, who also run the shop | No rebuild at the same time |
| Must anything stay? | A label printer in the warehouse | A VPN stays, or that part gets its own answer |

**What it does:** the shop, its database, its files and its jobs run in AWS, and the old servers can be switched off.

**How well:** at most 15 minutes without orders, no lost order, a way back at each step until we say otherwise, finished two months before the contract ends.

**Out of scope:** splitting the application into services, a new database engine, several regions. All of these are good ideas for next year.

> [!SENIOR]
> Ask for the reason before anything else. "The contract ends" leads to a fast, plain move. "We want to release faster" may need no move at all. "It'll be cheaper" is often wrong when servers are copied one to one. The reason decides what you may leave out when time gets short.

## Step 2: Numbers

| Number | How | What it decides |
| --- | --- | --- |
| Database: 1.8 TB, 7 hours to copy | 1 Gbit/s line, 60% for us, so 75 MB/s | Far more than 15 minutes. Copy while the shop runs |
| Changes: 6 GB an hour | 13 Mbit/s | The line can follow easily |
| Files: 12 TB, 44 hours | Same line, 75 MB/s | Start weeks before, then only differences |
| 18 ms to the region and back | Measured with `ping` | App and database must move together |
| Peak: 400 requests a second | From the access log | A handful of containers. No scaling problem |

The fourth line decides the plan, so do it aloud. A product page makes 90 database queries, one after the other. Inside one data centre, each needs well under a millisecond on the way. Between the old place and AWS it's 18 ms: 90 x 18 = **1.6 seconds** more for each page.

So the tempting plan "first the app servers, next month the database" doesn't work. What talks a lot must move in the same night.

The first line has a second meaning. A copy that takes seven hours at full speed collects seven hours of changes meanwhile. The old database must keep these changes on its disk until the new side has read them: at least 42 GB. Check that the space exists before you start, since a full disk stops the shop.

## Step 3: The drawing

This is the picture **during** the move, and it's the one that they want to see.

```mermaid
flowchart TD
  U["Users"] --> LB["AWS load balancer"]
  LB -->|today| OA["Old app servers"]
  LB -->|after| NA["New app, containers"]
  OA --> OD["Old Postgres 16"]
  NA --> ND["RDS Postgres 18"]
  OD -->|every change| ND
```

The first move is the door. Weeks before the database, users already go to a load balancer in AWS, which sends them through a VPN to the **old** servers. That adds some milliseconds and changes nothing else.

Why do it first? Because the big night then has no DNS change in it. Some clients keep an old address for hours, as the topic DNS and Certificates in Operation explains. Behind your own load balancer, the switch takes seconds in both directions.

### What happens to each thing

There are several ways to move a system. Use the cheapest one that lets you leave the old place.

| Way | Means | Here |
| --- | --- | --- |
| Retire | Switch it off | 5 of 22 servers. Always look for these first |
| Rehost | Copy the server as it is | An old invoice program that nobody can build again |
| Replatform | Same program, managed base | The app in containers, Postgres to RDS, files to S3 |
| Replace | Buy a service | The mail server |
| Rebuild | Write it anew | Nothing, this year |
| Keep | It stays | The label printer, behind the VPN |

For the rehost line, AWS has a tool that copies whole disks continuously and starts the copy as a virtual machine. It was called Application Migration Service, and is AWS Transform MGN since June 2026. It's good for programs that you can't touch. It moves the old problems along with them.

## Step 4: Break it

The question for this case is a little different: at each stage, what goes wrong, and how do we get back?

| Stage | What can go wrong | The way back |
| --- | --- | --- |
| Door in front | Higher latency, wrong client address in the logs | DNS back to the old address, TTL 60 |
| Files in S3 | Some are missing | The app reads the old server when S3 has nothing |
| Database copy runs | It fills the old disk | Drop the replication slot. The shop isn't touched |
| New app, no users | Wrong settings, missing rights | Nothing to undo |
| The night | Errors after the switch | Load balancer to old, database flows backwards |
| A week later | A monthly job was forgotten | Run it by hand in the new place |
| Old servers wiped | Anything | **None** |

The last line is the point of no return. Choose it on purpose, with a date, and not by accident. Many teams pass it without noticing: on the morning after the switch, when the new side has orders that the old side doesn't know. If you go back then, these orders are lost. The deep dive below moves that point from minutes to weeks.

What do the two sides have in common during the move? The VPN. If it breaks before the night, the shop is down, because the door is already in AWS. So it gets two tunnels on two routers, an alert, and a test in which you cut one.

## Step 5: Deep dives

### Find out what really runs there

The list from 2023 has 22 names. Reality has connections. For two weeks, collect who talks to whom:

```bash
# on each server, every 5 minutes: who has a connection to whom
ss -Htn state established \
  | awk '{print $3, "->", $4}' | sort -u >> /var/log/who-talks.txt
```

Together with the DNS queries and all crontabs, this gives the true picture. Four finds are typical:

- **An address in the code.** `10.0.4.17` in a settings file, and nobody knows what it was.
- **Work that runs once a month.** Two weeks of watching don't show the invoice run on the first. Ask the finance team, and read the crontabs.
- **Partners with a fixed list.** A payment company accepts calls only from your old address. Changing it takes them three weeks. Write that mail in month one.
- **A server without an owner.** Don't guess. Block its traffic for an hour in the daytime, with a colleague ready, and see who calls. If nobody does for a month, it's in the "retire" row.

The result is a table of groups that must move together, because they talk a lot. In our case there are four: the shop with its database, the files, the jobs, and the warehouse.

### The database: copy while it runs

We go from Postgres to Postgres, so its own **logical replication** does the work. The old side publishes each change as "this row was inserted", and the new side applies it. Unlike a copy of the disk, it works between versions, so 16 to 18 happens on the way.

```sql
-- old side (needs wal_level = logical, which means one restart)
CREATE PUBLICATION move FOR ALL TABLES;

-- new side, after loading the empty tables with pg_dump --schema-only
CREATE SUBSCRIPTION move
  CONNECTION 'host=old-db.example.internal dbname=shop user=repl'
  PUBLICATION move;
```

The new side first copies everything and then follows. How far is it behind?

```text
 slot_name | active | behind  | wal_status
-----------+--------+---------+------------
 move      | t      | 0 bytes | reserved
```

Now the part that people learn at night. This is what logical replication does **not** bring along:

| Missing | What you see | Do this |
| --- | --- | --- |
| Sequences | `duplicate key` on the first insert | Set them during the switch |
| Schema changes | Replication stops: `missing replicated column: "note"` | Freeze schema changes, or make them on the new side first |
| Users and rights | `permission denied` | Create them with your usual scripts |
| Large objects (`lo_`) | They aren't there | Move them separately |

I ran each of the first two on real servers to see the messages. The second has a quiet danger. After somebody added a column on the old side, the copy stopped, the shop went on, and nothing looked wrong. Only the waiting changes grew on the old disk. So put an alert on "behind", not only on errors.

> [!WARNING]
> `FOR ALL TABLES` can break the **old** shop within a second. A table without a primary key refuses each `UPDATE` and `DELETE` from then on:
> `cannot delete from table "audit_log" because it does not have a replica identity and publishes deletes`.
> Look for such tables first. Give them a key, or set `REPLICA IDENTITY FULL` on them, on both sides.

Postgres 19, released in November 2026, can bring sequence values along, but both sides must run 19. For an old server that you're leaving, that doesn't help.

**What about AWS DMS**, the migration service? Use it when the engines differ, such as Oracle to Postgres. For the same engine, AWS's own documentation points to the native tools. DMS doesn't create secondary indexes and foreign keys for you, ignores updates on tables without a primary key, and makes no promise about the delay.

### The night: about one second, tested ten times

The switch is a script. Nobody types at two in the morning. First stop the writes and wait for the last change:

```bash
#!/usr/bin/env bash
set -euo pipefail
OLD="psql -qAtX -h p-old -U postgres shop"
NEW="psql -qAtX -h p-new -U postgres shop"
say() { printf '%s  %s\n' "$(date +%T.%1N)" "$*"; }

say "stop writes on the old side"
$OLD -c "alter role shop_app set default_transaction_read_only = on"
$OLD -c "select count(pg_terminate_backend(pid, 5000)) from pg_stat_activity
         where usename = 'shop_app'" >/dev/null

end=$($OLD -c "select pg_current_wal_lsn()")
say "wait until the new side has everything up to $end"
until [ "$($OLD -c "select confirmed_flush_lsn >= '$end'
                    from pg_replication_slots where slot_name = 'move'")" = t ]
do sleep 0.2; done
```

The app keeps running in read-only mode, so people can still look at products. Existing connections are closed, because the new setting only counts for new ones. The `5000` waits up to five seconds for each to be gone, so no late commit slips past the position that we read next. (An app that sets its own transaction mode could still write. If yours does, take away the write permission as well.)

Then the sequences, with a gap for safety, and a check that can stop everything:

```bash
say "copy the sequences, with a gap"
$OLD -c "select format('select setval(%L, %s);',
                quote_ident(schemaname) || '.' || quote_ident(sequencename),
                coalesce(last_value, 1) + 1000) from pg_sequences" | $NEW >/dev/null

say "compare"
q="select count(*), sum(total_cents) from orders"
[ "$($OLD -c "$q")" = "$($NEW -c "$q")" ] || { say "DIFFERENT, stop"; exit 1; }
```

A real script compares every table, and reads the password from a protected file.

And now the part that most plans don't have. Turn the replication round, **before** the first new order:

```bash
say "turn the replication round"
$NEW -c "drop subscription move" 2>/dev/null
$NEW -c "create publication back for all tables"
$OLD -c "create subscription back connection 'host=p-new dbname=shop
         user=postgres password=$PGPASSWORD' publication back
         with (copy_data = false, origin = none)" 2>/dev/null
say "ready: point the app at the new side"
```

On RDS, the new side can publish only with `rds.logical_replication = 1`, and that needs a restart. Set it weeks before, not in the night.

I tested the script with a client that placed about 18 orders a second the whole time:

```text
06:49:26.3  stop writes on the old side
06:49:26.3  wait until the new side has everything up to 0/16266920
06:49:26.6  copy the sequences, with a gap
06:49:26.6  compare
06:49:26.8  turn the replication round
06:49:26.9  ready: point the app at the new side
```

The client saw 15 refused orders and **one second** without a successful one. Afterwards both databases had the same 1,500,248 rows, including those written after the switch. On a real system, checks and people make it five or ten minutes. That fits into 15, and the time for a decision is yours, not the machine's.

From this moment, the old database follows the new one. If something is wrong on day three, run the same script in the other direction. No order is lost, and nobody has to be a hero.

Two rules keep this way back alive. No schema changes until it's closed. And only one side ever accepts writes from the app.

### Files and jobs: the quiet half

**Files.** Copy the 12 TB in the background, then repeat with only the differences, each night. In the last week, change the app: it writes new files to both places, and reads from S3 first, then from the old server. After a final comparison of names and sizes, the old one is read by nobody.

**Jobs.** A cron job that runs on both sides sends each invoice twice. One that runs on neither sends none, and you hear it from customers in a month. So make a list with three columns: job, where it runs today, who switched it. Move jobs one by one, and give each a check that reports when it did **not** run.

> [!NOTE]
> **Coming from mobile or backend:** phones make this harder. An old app version may hold a fixed address, a pinned certificate or a list of allowed hosts, and you can't update it tonight. Keep the name and the certificate chain that old versions accept, and test with last year's build.

> [!TIP]
> Everything that acts on the outside world needs a guard in the new system while it's being tested: mail, payments, label printing. A test copy with real data and real settings sends real mail.

## Step 6: Run it

### The plan, backwards from the end

| Month | What | Finished when |
| --- | --- | --- |
| 1 | Find out what runs. Accounts, network, VPN, monitoring, all in Terraform | A test container answers through the VPN |
| 2 | The door. One small internal tool moves completely | It has run for two weeks |
| 3 | Files. The new app runs without users, database copy starts | All automatic tests pass there |
| 4 | Three rehearsals, then the night | A week without a rollback |
| 5 | Jobs, mail, warehouse. Close the way back | Old servers get no traffic for two weeks |
| 6, 7 | Reserve. Wipe disks, end the contract | A signed list |

Two months of reserve look generous. They're the difference between "we're a bit late" and an expensive extension of a contract.

The small tool in month 2 matters more than it looks. It goes through every step once: network, rights, deploy, logs, backup, being on call. The mistakes are found on something that nobody misses.

### Cost

Suppose the old rack costs $7,500 a month. Copied one to one, 17 servers of the same size and the storage would be about $11,000 on AWS. That surprises managers, and it's normal: a rented server costs the same at 5% use and at 80%, so people buy large ones. In the cloud you pay for size.

So measure use before you choose sizes. Suppose the eight app servers run at 12% CPU. Three or four containers of moderate size replace them. With that, the estimate falls to about $6,000. After three stable months, a one-year commitment for the database and the base load lowers it again.

Add the time when both exist. Three months of double running are more than $20,000. Put it into the plan on the first day, or it becomes a reason to rush the last step.

### Security

Use the move to close old holes, but not all of them at once. Must be done on day one: no database in a public subnet, no permanent keys, backups in a second account, restore tested. Can wait, with a date: patching rules, finer rights between the services.

Before the old disks leave your hands, wipe them and get it in writing. They hold ten years of customers.

**What I gave up:** a modern architecture on day one. The application moves nearly as it is. I accept that, because a move and a rebuild at the same time means that every bug has two possible causes.

## What each level covers

| | Mid-level | Senior | Staff |
| --- | --- | --- | --- |
| Plan | Draws the target in AWS | Draws the time between, with the door first | Starts with why, and cuts scope to keep the date |
| Database | "Use DMS" | Replication, what it doesn't copy, sequence of the switch | A tested way back for weeks, and when to give it up |
| Order | By server | By groups that talk a lot, from latency numbers | By risk and by what the team learns |
| Downtime | "At night" | Seconds of writes, minutes with checks, rehearsed | What the business sees and who decides to go back |
| End | "Then we're done" | Jobs, partners, fixed addresses, double cost | An end date for the old side that is really kept |

## Pitfalls and interview traps

> [!TRAP]
> **Drawing only the target.** The target is the easy picture. The question is about the weeks in which half of the system is here and half is there.

> [!TRAP]
> **"First the app, then the database."** 90 queries at 18 ms are 1.6 seconds a page. Measure the round trip and count the queries before you split anything.

> [!TRAP]
> **DNS as the switch on the big night.** Some clients keep the old address for hours and write to the old side. Put a load balancer or proxy in front weeks before, and switch behind it.

> [!TRAP]
> **"If it fails, we go back to the old database."** After the first new order, the old one is out of date. Going back loses data, unless changes flow back from the first second.

> [!TRAP]
> **Improving everything on the way.** A new version, a new design and a new place, all in one night. If a page is slow afterwards, you have three suspects.

> [!TRAP]
> **The last ten percent.** Four servers run "for a few more weeks" and cost a whole rack. Name an owner and a date for each of them in month one.

## Interview questions

### Q1. How do you start planning a move from a data centre to the cloud?

I ask why we move and until when, because this decides what can be left out. Then I find out what really runs. The official list is always wrong, so I collect network connections, DNS queries and scheduled jobs for a few weeks, and talk to the people who use the systems.

From that I get groups of things that talk a lot and must move together. For each group I choose the cheapest way that lets us leave: switch it off, copy it as it is, or move it to a managed service.

Then I plan backwards from the end date, with reserve, and move something small and unimportant first, to test the whole path.

### Q2. Why not move the app servers first and the database a month later?

Because of the distance. Inside one data centre, a query needs a fraction of a millisecond for the way. Between two places it may be 18 ms. If a page makes 90 queries one after the other, that's 1.6 seconds more for each page.

It works only for parts that talk little: a mail sender, a report that runs at night, static files.

If I had to split for some time, I'd first measure the number of queries for each page, reduce them, and add a read replica close to the app. Writes would still travel. Usually it's easier to move the two together in one night.

### Q3. How do you move a 2 TB database with only a few minutes of downtime?

Copy it while it runs. I load the empty schema on the new side, start logical replication, and let it copy all tables and then follow each change. That takes hours or days, and the shop doesn't notice.

The switch itself is short: stop writes on the old side, wait until the last change has arrived, set the sequences, compare counts and sums, let the app write to the new side. In a test with a small database it was about a second. With checks I plan ten minutes.

I'd rehearse it at least three times with real data. And I'd start replication in the other direction before the first new write, so that we can go back without losing orders.

### Q4. What does Postgres logical replication not copy?

Sequences, schema changes, users and rights, and large objects.

Sequences are the classic. All rows are there, but the counter on the new side is still at the beginning, so the first insert fails with a duplicate key. You set them during the switch, with a gap. Postgres 19 can bring them along, if both sides run 19.

Schema changes stop the replication: if somebody adds a column on the old side, the new one reports a missing column and waits. So I freeze schema changes during the move.

And tables without a primary key are a trap on the old side. As soon as they're published, updates and deletes on them fail.

### Q5. What is wrong with this cutover plan?

```text
02:00  Put up the maintenance page
02:05  Start copying the database (1.8 TB)
02:45  Start the new servers, run a test order
03:00  Change DNS to the new load balancer
03:10  Remove the maintenance page
If there are problems: change DNS back
```

The copy takes about seven hours on a 1 Gbit/s line, not 40 minutes. Somebody guessed.

DNS is the switch, so some clients go to the old address for hours, and the old database would still accept their orders. Now there are two databases with different truths.

And "change DNS back" isn't a way back. At 03:30 the new side has orders that the old one doesn't know.

I'd copy days before with replication, put a load balancer in front weeks before, make the old side read-only before the new one accepts writes, and let changes flow back.

### Q6. What is the point of no return in a migration, and how do you move it later?

It's the moment after which going back loses something. In a simple plan, it's the first new write on the new side, a few seconds after the switch. Most teams don't notice that they've passed it.

I move it with replication in the other direction. From the switch on, the old database receives every change that the new one makes. Then we can go back on day three as easily as in minute three.

It has a price: both sides run, and no schema change is allowed, because the old side couldn't follow. So I close it on a fixed date, for example after two weeks and one month-end run. The team decides on that with a list, and then we stop the replication.

### Q7. Lift and shift, or rebuild for the cloud?

For a fixed date, mostly lift and shift with a few swaps: the database to a managed service, files to object storage, the app into containers if it's easy. These bring real relief for operations with a small risk.

I wouldn't rebuild during the move. If something is slow afterwards, you can't tell whether it's the place or the new code. And a rebuild has no natural end, but the contract has.

The danger of a pure copy is the bill. Servers in a data centre are bought large, and the same size in the cloud costs more. So I measure real use and choose smaller sizes. The rebuild then follows in parts, where it pays.

### Q8. When would you use AWS DMS, and when the database's own tools?

DMS is for a change of engine, such as Oracle or SQL Server to Postgres, or when I need to filter and change data on the way. The schema needs a separate conversion then, and stored procedures are the real work.

For the same engine, I use its own replication. It's closer to the database, handles types exactly, and has fewer parts. AWS's documentation says the same for Postgres to Postgres.

If I use DMS, I remember its limits. It creates tables and primary keys, but not secondary indexes and foreign keys. Updates on tables without a primary key are ignored. There's no guarantee for the delay. So I turn on its data validation and compare by myself as well.

### Q9. How do you make sure that nothing is forgotten in the old data centre?

I use evidence, not lists. Each server records its connections, so I see who talks to whom. All crontabs and timers go into one table. DNS queries show names that somebody still asks for.

Then I look for rare things: what runs monthly, quarterly, at the end of the year? The network can't show that in two weeks, so I ask finance and the warehouse.

At the end comes a "scream test". I block the traffic of a server for an hour in the daytime, with everyone ready to undo it, then for a day, then for two weeks. Only then is it wiped. And one last backup of everything goes into cold storage for a year.

### Q10. It's ten minutes after the switch. Checkout works, but pages take twice as long. Do you roll back?

First I look at what I decided before the night, because at 02:20 nobody judges well. For example: go back if errors are over 1% for five minutes, or if the 95th percentile is over two seconds for ten.

Twice as slow with correct data is usually not a reason to go back at once. There are known causes: cold caches, missing statistics after the copy, a too small instance, or one service that still calls something at the old place. I'd run `ANALYZE` if it wasn't done, look at the slowest queries, and check for connections through the VPN.

I set a time, 20 minutes. If it isn't better and customers feel it, I go back. That's a calm step, because the old side has every order. We try again next week.

### Q11. Two months before the end of the contract, only half has moved. What do you do?

I'd stop and sort what's left into three groups: must move, can be switched off, can be copied as it is. Under time pressure, "copied as it is" is a good answer. A server image in the cloud isn't pretty, but it doesn't need the contract.

Then I'd ask at once what an extension of one or three months costs. It's better to know this in week one than to beg in week eight. Often it's cheaper than a rushed weekend with the database.

I'd tell management the honest state, with a new plan and its risk. And I'd look for why we're late. Often the four people also run the shop. So something else has to stop for eight weeks, and that's a decision for the management.

### Q12. After the move, the bill is 40% higher than the old hosting. What do you tell the CFO, and what do you do?

First I split the number. A part is double running, and it ends when the old contract does. A part is size: we copied large servers. A part is new and wanted, such as a second database in another zone and tested backups, which we didn't have before.

Then I act in the order of effect. Match sizes to real use after a few weeks of data. Turn off test systems at night. Look at traffic, especially through NAT gateways, and at logs. After about three months, when the base is stable, buy a commitment for it.

And I give a date and a target for each step. I'd also say what doesn't show on the bill: no hardware orders with ten weeks of waiting. But I wouldn't use that as an excuse for waste.

### Q13. How do you run the night itself?

As a rehearsed show with roles. One person leads and speaks, one runs the script, one watches the numbers, one talks to the business. There's a written list of steps with an expected time for each, and the last rehearsal was in the same week.

Before we start, we agree on the conditions to go on and to go back, and on who decides. There are two gates: after the last change has arrived and the comparison is equal, and 20 minutes after the switch.

Changes are frozen from the day before. The important partners know the date. The next morning a rested second team takes over, because the first real peak comes at ten, and the people from the night should be asleep.

## Problem solving

### Problem 1: The copy that eats the disk

It's day four of the replication. The shop runs normally. An alert says that the disk of the old database, 3 TB, is 85% full. On Monday it was at 71%. You look:

```text
 slot_name | active |  behind
-----------+--------+----------
 move      | f      | 410 GB
```

The log on the new side repeats one line every few seconds:

```text
ERROR: logical replication target relation "public.orders" is missing
replicated column: "note"
```

What happened, what do you do in the next ten minutes, and what do you change?

#### Solution

**What happened.** Somebody shipped a schema change to the old database: a new column in `orders`. The new side doesn't know the column and can't apply the row. It restarts, tries again, and fails again. `active = f` means that nobody is reading. The old server must keep every change since then for this reader, and that's 410 GB.

**The next ten minutes.** The shop is what counts. How long until the disk is full? If there are hours, repair it: add the same column on the new side.

```sql
ALTER TABLE orders ADD COLUMN note text;
```

In my test, the subscription went on by itself some seconds later, and the missing row arrived. Then watch "behind" going down, and give the disk time. The old side frees the space only after the new one has confirmed.

If there are only minutes, drop the subscription, or the slot on the old side if the new one doesn't answer. The space is freed soon after, and the shop is safe. You pay with a new full copy, which is a night of work. A shop that stops because its disk is full costs more.

**What to change.** An alert on "behind" at 5 GB, long before the disk notices. A freeze for schema changes, enforced in the pipeline and not in a mail. If a change is urgent, there's an order: first on the new side, then on the old one.

There's also a setting, `max_slot_wal_keep_size`, that limits how much is kept for a slow reader. It protects the disk by giving up the copy. I'd set it on a server whose disk is small, and know what it means.

## Recap

- Ask why you're moving. A fixed date means less scope, not less safety.
- Draw the time in between, with the way back at each stage. The target is the easy picture.
- What talks a lot moves together. Round trip x number of queries tells you.
- Put your own load balancer in front weeks before. Then the big night has no DNS change.
- Logical replication copies rows. Sequences, schema changes, users and rights are your job.
- Publishing a table without a primary key breaks its updates and deletes on the old side.
- The switch is a rehearsed script: stop writes, wait, sequences, compare, turn round, go.
- Replication backwards keeps the way home open. Close it on a date, on purpose.
- Watch how far the copy is behind. It can fill the old disk while everything looks fine.
- Measure use before choosing sizes, plan for double running, and give the last servers an owner and a date.
