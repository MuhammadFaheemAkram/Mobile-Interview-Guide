---
title: "Replication, Backups and Failover"
summary: "Run a copy of Postgres and know how far behind it is, survive the loss of the primary without two of them, and bring back a dropped table with a clock running."
level: senior
tags: [postgres, replication, backups, point-in-time-recovery, failover]
checked: 2026-12-30
---

## Overview

The alert says `replica lag: 47 min (limit 5 min)`, and it's the middle of the night. The person on call opens the primary and asks how far the replica is behind:

```text
 application_name |   state   | bytes_behind
------------------+-----------+--------------
 walreceiver      | streaming |            0
```

Zero bytes. Nothing is missing. The alert is built on this well-known line:

```sql
select now() - pg_last_xact_replay_timestamp() as lag;
```

It measures the age of the last transaction that arrived. For 47 minutes, nobody had bought anything. The alert didn't measure lag. It measured **silence**.

You can set up a copy of a database in one minute. Knowing what it's good for, what it can't do, and what you'd lose tonight takes longer.

Three different jobs are easily mixed up:

- A **replica** follows the primary. It serves reads, and it can take over.
- A **backup**, with the log of changes, lets you go back in time.
- A **failover** makes a replica the new primary.

Interviewers ask: "How do you measure lag?", "Someone dropped a table, what now?", "What do you lose when the primary dies?". They like a number that you measured.

I ran the examples in small containers on Postgres 18, and cut the output to the lines that matter. The wider plan, with zones, regions and the nines, is in the High Availability and Disaster Recovery topic of the DevOps track.

## How it works under the hood

### One log, three uses

Before Postgres changes a table, it writes the change into its log, the **WAL** (write-ahead log). Every position in it has a number, the **LSN**. Send this log to another server, and you have a replica. Store it in a safe place, and you have the second half of a backup.

```mermaid
flowchart TD
  P["Primary writes WAL"] -->|stream| R["Replica replays it"]
  P -->|finished files of 16 MB| A["Archive"]
  B["Base backup"] --> N["New server, any moment"]
  A --> N
```

### Physical and logical

| | Physical | Logical |
| --- | --- | --- |
| What is sent | Changed bytes of pages | Changed rows |
| Copies | The whole server | Chosen tables |
| Other major version | No | Yes |
| Target writable | No | Yes |
| Typical use | Failover, reads | Upgrades, pipelines |

Logical replication is flexible and has gaps. I hit three of them within minutes:

- **Schema changes aren't copied.** After `add column` on the source, the copy stopped with `is missing replicated column: "lang"`, until I added it there too. Add columns on the target first.
- **Sequences aren't copied.** After the switch, the first insert on the target failed with `duplicate key`. Set them by hand. Since version 19, a command can do it.
- **A published table needs a primary key**, or another replica identity. Without it, `delete` fails on the **source**: `it does not have a replica identity and publishes deletes`. So publishing a table can break the shop.

The Change Data Capture topic has more. From here on, it's physical replication.

### How far behind is it, really?

Many teams repair the alert from the opening like this: if everything that was received has been replayed, the lag is zero.

```sql
select case
  when pg_last_wal_receive_lsn()
     = pg_last_wal_replay_lsn()
  then interval '0'
  else now() - pg_last_xact_replay_timestamp()
end as lag;
```

It's quiet at night now. It's also quiet when it shouldn't be. I cut the replica off the network and went on writing on the primary:

```text
this query, on the replica       00:00:00
real age of the newest data      00:00:44
```

The replica had replayed all that it had **received**. It can't know what it didn't get. So measure in two ways that don't depend on the replica's own view:

1. **Bytes, on the primary**, from `pg_stat_replication`. No row for a replica is an alert of its own.
2. **A heartbeat.** A job writes the time into a small table every few seconds, and you look at its age on the replica. It covers silence, a cut line and a slow replay with one number, in the unit that users feel.

```sql
select application_name, state,
  pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn)
    as bytes_behind
from pg_stat_replication;
```

### Reading from a replica

A user may not see what they saved a moment ago. The Scaling Postgres topic in the Python track shows the usual cures: read from the primary for a few seconds, or compare LSNs. Since version 19, Postgres has the waiting built in. On the replica, `WAIT FOR LSN '0/40004A0' WITH (TIMEOUT '500ms')` returns when that position has been replayed, or fails after half a second.

The second surprise is a cancelled report:

```text
ERROR:  canceling statement due to conflict with recovery
DETAIL:  User query might have needed to see row versions
         that must be removed.
```

The report still needed old row versions. Vacuum had removed them on the primary, and the replica must repeat this. It waits up to 30 seconds (`max_standby_streaming_delay`) and then cancels the report. In my test it died after 32 seconds, and during that time the replica fell behind for everybody.

| Choice | Price |
| --- | --- |
| Longer delay on the replica | Its data gets older |
| `hot_standby_feedback = on` | Dead rows stay longer on the primary |
| A second replica only for reports | Money |

For a real reporting load, I take the third. The failover candidate should have nothing else to do.

### A slot keeps the log, for ever if you let it

When a replica is away for an hour, the primary must keep the log for it. A **replication slot** makes sure of that. By default it has no limit. I stopped the replica and went on writing:

```text
 slot_name | active | wal_status |  kept
-----------+--------+------------+--------
 replica_1 | f      | reserved   | 135 MB
 replica_1 | f      | reserved   | 270 MB
 replica_1 | f      | reserved   | 404 MB
```

A forgotten replica fills the **primary's** disk, and the shop stops. With `max_slot_wal_keep_size = '256MB'`, the slot was given up at the next checkpoint: `wal_status` became `lost`, and the disk was safe.

The replica then can't go on from the slot. Mine caught up from the **archive** instead, after I had set `restore_command` and made a new slot. Without an archive, you copy the whole server again. Set a limit that fits the disk, and alert on inactive slots long before it.

### What does a commit wait for?

By default, replication is **asynchronous**: the primary confirms as soon as the log is on its own disk. If it dies in the next moment, a confirmed order can be missing on the replica.

**Synchronous** replication waits until a replica has stored the log too. I tried it with one replica, and stopped that replica:

```text
insert into customers ...        hangs
pg_stat_activity                 wait_event: SyncRep
after a cancel:
WARNING:  canceling wait for synchronous replication ...
DETAIL:  The transaction has already committed locally,
         but might not have been replicated ...
```

So with a single synchronous replica, you've made writes depend on **two** machines. Use at least two candidates and wait for one: `synchronous_standby_names = 'ANY 1 (a, b)'`. And look at the last line: a timeout in the app doesn't mean that the row isn't there.

`synchronous_commit` can be set for each transaction. Payments may wait and app events may not.

## In practice

### A replica in one command

On the new, empty server:

```bash
pg_basebackup -h primary.example.com -U replicator \
  -D "$PGDATA" -R -C -S replica_1 -P
```

`-R` writes the connection settings and the file `standby.signal`, which tells Postgres to follow and not to lead. `-C -S` creates the slot. Then start the server. The role needs the `REPLICATION` right and a line for `replication` in the primary's `pg_hba.conf`. A terabyte takes hours.

### A failover, and the order that's missing

I cut the line to the replica, inserted a customer, and killed the primary. Then I promoted the replica:

```text
primary   insert id 22          INSERT 0 1
primary   killed
replica   select pg_promote();  t
replica   ids: 20, 21
```

Customer 22 got a confirmation and doesn't exist. The size of this loss is the lag at the moment of the crash.

Then I started the old primary again, as an automatic restart would do:

```text
old primary   insert id 24      INSERT 0 1
old primary   ids: 20, 21, 22, 24
new primary   ids: 20, 21, 23
```

Two servers accept writes, and each has rows that the other doesn't know. This is **split brain**, and it took one `docker start`. Postgres has nothing built in against it. Tools such as Patroni, or a managed service, hold a lock with a time limit in a separate system, and only its owner may be primary. If you do it by hand, the first step is to make sure that the old one stays off.

To use the old server as a replica again, `pg_rewind` takes it back to the point where the two histories split:

```text
pg_rewind: servers diverged at WAL location 0/59AC16E0
pg_rewind: rewinding from last common checkpoint ...
pg_rewind: Done!
```

After that it had 20, 21 and 23. Rows 22 and 24 are gone for good, so export them **before** you rewind. My first try also failed: it needed log files that the old server had already removed. With the archive (`pg_rewind -c`) it worked. It also needs data checksums, which new servers have by default since version 18, or `wal_log_hints = on`.

Logical slots are another loss. After my failover the list of slots was empty, and a pipeline would have lost its place. Since version 17, a slot can be created with `failover` on. If the replica has `sync_replication_slots` and `hot_standby_feedback` on, it keeps a copy: mine was still there after the promotion.

### Bring back a dropped table

A database of 246 MB, a base backup, then 200,000 more orders. Then somebody runs `drop table order_items` in the wrong window. The replica has dropped it as well, of course.

**First: when exactly?** With `log_statement = 'ddl'`, the log knows:

```text
17:26:16.569 UTC  LOG:  statement: drop table order_items
```

**Second: a new server**, never the old one. The shop still runs and takes orders. Copy the base backup into an empty data folder, add an empty file `recovery.signal`, and these lines:

```ini
restore_command = 'cp /archive/%f %p'
recovery_target_time = '2026-12-30 17:26:16+00'
recovery_target_action = 'promote'
archive_mode = off
```

```text
LOG:  starting point-in-time recovery
      to 2026-12-30 17:26:16+00
LOG:  restored log file
      "000000010000000000000046" from archive
...
LOG:  recovery stopping before commit of transaction 832,
      time 2026-12-30 17:26:16.574119+00
LOG:  archive recovery complete
```

`archive_mode = off` keeps this server's own log out of production's archive.

**Third: copy only that table back.** The other tables on production are newer than the backup: don't replace them.

```bash
pg_dump -h restore.example.com -d tarn \
  -t order_items -f order_items.sql \
&& psql -h primary.example.com -d tarn \
  --single-transaction -v ON_ERROR_STOP=1 \
  -f order_items.sql
```

| Step | Time |
| --- | --- |
| Base backup and replay | 1.8 s |
| Copy the table back, 1.7 million rows | 4.6 s |

Copying back took longer than restoring, because the primary key and the foreign keys are built and checked again.

**Fourth: what's still missing?** 200 orders arrived after the drop. They have no items, in no backup. Look for those in the app's logs, at the payment provider, in the confirmation mails.

> [!WARNING]
> Without `recovery_target_action = 'promote'`, the server pauses at the target, so that you can look first. I looked, and `select count(*) from order_items` **hung**. The replay had already taken the lock of the `drop table`, and was paused just before its commit. `select pg_wal_replay_resume()` ends the recovery and frees the table.

If you aren't sure about the time, let it pause at an early target. From there you can set a later one, restart, and it goes on. After a target that was too late, or after a promotion, you begin again from the base backup. So keep it.

### Is the archive alive?

```sql
select archived_count, failed_count,
  last_failed_wal, last_archived_time
from pg_stat_archiver;
```

I set a wrong folder on purpose. The shop worked perfectly, and this said 0 archived, 9 failed. Quietly, two things go wrong: you can't restore to today, and the primary keeps every file that it couldn't send, until the disk is full. Alert on the age of `last_archived_time`. On a quiet database set `archive_timeout`, for example to 60 seconds, or a half-filled file waits for hours.

The `cp` is only for understanding. In production use a tool that checks, compresses, encrypts and deletes old copies, such as pgBackRest, Barman or WAL-G, or the backups of your managed service. And ask who maintains it: in April 2026, pgBackRest's author stopped the project, and three weeks later sponsors had saved it.

## Pitfalls and interview traps

> [!TRAP]
> **"Lag is `now() - pg_last_xact_replay_timestamp()`."** It grows when nobody writes. The popular repair shows zero when the line is cut. Use bytes from the primary, and a heartbeat.

> [!TRAP]
> **"We have a replica, so a dropped table is no problem."** The replica dropped it a few milliseconds later. Only a backup with the log goes back in time.

> [!TRAP]
> **One synchronous replica for safety.** If it stops, every write waits. You've added a second machine that can stop the shop.

> [!TRAP]
> **Restoring over the damaged production.** All tables go back, also the good orders of the last hour. Restore beside it, and copy what's missing.

## Interview questions

### Q1. What is the difference between a replica and a backup?

A replica is a second server that repeats every change of the first one within a moment. It protects against a dead machine, and it can take some of the reads.

A backup is a copy that later changes can't reach. Together with the archived log, it lets me go back to any second, for example to one second before a wrong `drop table`.

The replica repeats that `drop` faithfully. So it's no help against mistakes, bugs or attackers. The backup on the other side is slow to start from: restoring a terabyte takes hours, so it's a poor answer to a dead server.

That's why I want both. And I check both: how far behind is the replica, and when did we last restore the backup?

### Q2. How do you measure replication lag properly?

In two ways. On the primary, I compare the current log position with what the replica has replayed, in bytes, from `pg_stat_replication`. If the replica isn't in that view at all, that's the first alert.

For time, I use a heartbeat: a job writes the current time into a small table every few seconds, and I read its age on the replica.

The query that people know, `now() - pg_last_xact_replay_timestamp()`, is the age of the last transaction. At night it grows although nothing is missing. If I set it to zero whenever received equals replayed, it becomes blind: a replica that is cut off has replayed all that it received, and reports zero while it gets older every second.

Bytes tell me how much work is waiting. The heartbeat tells me how old the data is that a user sees. I alert on the second.

### Q3. Someone dropped a table in production ten minutes ago. What do you do?

I stop the harm first: does something still write wrong data because the table is missing? I pause that part, tell the team, and note the time.

I find the exact moment in the log. Then I restore the last base backup on a **new** server and replay the log until just before the `drop`. I don't touch production, because the other tables have received good orders since then.

I check its row count and newest row. Then I copy only this table back with `pg_dump -t` into production. Rebuilding its indexes and keys can take longer than the restore.

Finally, the gap: rows that should have been written in those ten minutes exist nowhere. I look for them in logs, queues or at the payment provider.

Afterwards I'd ask why a person's login could drop a table.

### Q4. Your primary dies. Which data do you lose?

With asynchronous replication, the default, I lose the transactions that were confirmed but hadn't reached the replica. That's the lag at that moment: usually milliseconds, but after a large batch job it can be minutes. Customers may have a confirmation for an order that doesn't exist.

With synchronous replication, a commit waits until a replica has the log on disk. Then a failover to **that** replica loses nothing that was confirmed.

There's a third group: requests that were on the way. The connection broke during the commit, and the app doesn't know whether it was saved. That needs an idempotency key and a retry, whatever the database does.

Logical slots for pipelines may be gone too, unless they're set up for failover.

### Q5. When do you use synchronous replication, and what is the catch?

When losing a confirmed write is worse than a slower or a refused one. Payments and medical records are examples. An app's event stream isn't.

The price is a network round trip on each commit. In one region that's about a millisecond or less, between continents it's far too much.

The catch is availability. With one synchronous replica, its failure stops all writes on a healthy primary. I'd have two and wait for either of them.

Two details are often missed. If the client gives up while it waits, the row is already committed on the primary. And by default the replica has only **stored** the change, so a read there can still show the old value. For that there's `synchronous_commit = remote_apply`.

I can choose for each transaction, so only the important ones pay.

### Q6. What is wrong with this plan for a failover?

```text
Health check: from one server, every 5 s
If 2 checks fail:
  1. pg_promote() on the replica
  2. change DNS to the replica
Old primary: restarts automatically (systemd)
```

It will produce two primaries. The check comes from one place. If only that server loses its network, the primary is healthy and full of customers, and we promote a second one.

Nothing stops the old primary. When it comes back, it accepts writes from every app server that still has the old address. Then two histories have the same ids for different orders, and no tool can merge them.

Two failed checks in ten seconds is also too few. A short load peak is enough.

I'd let several observers vote, with the lock in a separate system that expires, as Patroni does, and fence the old server before the promotion. An old primary must start as a replica or not at all. And the promotion checks how far behind the replica is.

### Q7. A report on the read replica is cancelled again and again, with "conflict with recovery". Explain it.

The report uses a snapshot, so it may still need old versions of rows. On the primary, nobody knows about this report. Vacuum removes old versions there, and this removal arrives at the replica through the log.

Now the replica has two duties that contradict each other. It waits up to 30 seconds by default, then cancels the report, because staying close to the primary is more important.

I have three options. Raise `max_standby_streaming_delay`, and accept that the replica gets old while a report runs. Switch on `hot_standby_feedback`, so that the primary keeps the old rows, and accept more dead rows there. It doesn't help against a replayed `alter table`, which needs the table for itself. Or give reports their own replica, with a long delay, and keep the failover candidate free of them.

I prefer the last one if reports matter. For a single heavy report, I'd ask if it belongs in a warehouse.

### Q8. The disk of the primary fills up, and it's the pg_wal folder. What are the likely reasons, and what do you do?

Two are common. A replication slot of a replica or a pipeline that is gone: the primary keeps all log for it. `pg_replication_slots` shows inactive slots and how much they hold. Or the archive command fails: files that aren't archived may not be removed. `pg_stat_archiver` shows the failures.

I never delete files from that folder by hand. The database may never start again.

For a slot, I ask who owns it. If the reader is really gone, I drop the slot, and the next checkpoint frees the space. For a pipeline, that means a new full copy later, so I'd first give the disk more room.

For the archive, I repair the target, and the files go out by themselves.

After that: `max_slot_wal_keep_size` as a limit, and alerts on inactive slots and on the age of the last archived file.

### Q9. How would you choose between physical and logical replication?

By what the copy is for.

For a standby that can take over, or for reads, I use physical. It copies everything, including indexes, roles and sequences, and there's little to forget. But it's all or nothing, read-only, and the major version must be the same.

Logical sends rows of chosen tables. I use it for a move to a new major version with a short pause, for joining or splitting databases, and for sending changes to a warehouse.

Its gaps need work. Schema changes aren't copied, and the stream stops when a column is missing on the target. Sequences aren't followed, before version 19 at all. Tables need a primary key, or updates and deletes fail at the source. And large objects aren't copied.

So I don't use logical for a failover.

### Q10. How do you find out your real RPO and RTO for the database?

I don't calculate them, I measure them.

For the RPO after a server loss, it's the replica's lag at its worst, not on average. I look at last month's maximum, usually during the nightly batch. If all servers are lost, it's the age of the last file in the archive. After a mistake on a healthy server the log is complete, so I lose only what should have been written since.

For the RTO, I do a restore with a clock, as a scheduled job. Take last night's backup, restore it on a new server, replay the log, check known rows, stop the clock. Then a second exercise for the harder case: bring one table back into a running production copy.

I add the human part: noticing, deciding, finding the password. If we promised one hour and it takes three, we need a standby or an honest new promise.

> [!SENIOR]
> Put the measured restore time on a graph next to the size of the database. It answers the question "when will we break our promise?" before it happens.

### Q11. It's 3 am. The primary doesn't answer, there's one replica, and no automatic failover. What do you do?

First I find out what "doesn't answer" means. From two different places: is the machine gone, is it the network, is the disk full, or are all connections taken? A failover for a full pool makes everything worse.

If the machine is really gone, I check the replica: how far did it get, and is it healthy? I write down its last position.

Then the most important step: the old primary must not come back. I turn it off, or take away its network. If I can't be sure of that, I don't promote.

I promote the replica, change the address, restart the pools if they hold dead connections, and check with a real write.

Now I have one server and no copy. So, still this night: a new replica, and a check that the archive works from the new primary.

In the morning we look for the lost seconds, on the old disk if it can be read.

### Q12. The team wants to save money: "The replica does nothing, let's drop it. We have backups." How do you answer?

I'd show two numbers.

One is our last measured restore. Say it's 400 GB and took 2 hours and 20 minutes. Without a replica, that's the minimum for a dead server, plus noticing and deciding. The other is the replica's price.

For an internal tool, a restore of some hours may be fine, if its owner says so in writing.

If it's the shop, I compare two hours of lost sales with a year of the replica. Then I'd look for savings that don't remove safety: let it serve reports, or commit to it for a year for a lower price.

What I'd never accept is the opposite trade: keeping the replica and dropping the backups.

## Problem solving

### Problem 1: How much is lost, and how long does it take?

A clinic group has a 600 GB database. The base backup runs at 02:00. Log files are archived when they're full or after 5 minutes. There's one asynchronous replica, usually 1 second behind, 4 minutes during the invoice run from 20:00 to 21:00. A restore copies 250 MB a second. One hour of log takes 10 minutes to replay. The backup is on fast storage, and deciding takes 15 minutes. Give the loss and the time for: (a) the primary's disk dies at 14:00, (b) it dies at 20:30, (c) somebody deletes the `appointments` table at 14:00.

#### Solution

(a) Fail over to the replica. About **1 second** of data is lost. The time is deciding plus promoting: about **15 to 20 minutes**. The machine's part is about a minute.

(b) The same way, but up to **4 minutes** of confirmed work can be lost. Tell the clinic this number. Move the invoice run to small batches, or make the important transactions synchronous.

(c) The replica has lost the table too. So it's a restore:

```python
copy = 600e9 / 250e6 / 60        # minutes
replay = 12 * 10                 # 02:00 to 14:00
print(round(copy), replay)       # -> 40 120
print(round((15 + copy + replay) / 60, 1))  # -> 2.9
```

Nearly **three hours**, before the table is copied back. Nothing from before the mistake is lost, as long as the log of the last minutes is still on the primary: force it out with `select pg_switch_wal()` before you start.

Replaying is two thirds of it. A second base backup at noon cuts it to about 20 minutes. Another idea is a **delayed replica**, which stays an hour behind on purpose (`recovery_min_apply_delay`). If you notice within that hour, pause its replay at once, set `recovery_target_time` to just before the mistake, remove the delay and restart it. Then copy the table from there.

### Problem 2: Read the evidence

Monday morning. The replica of a ticket shop shows Friday's data. This is what you see. What happened, in which order, and what do you do?

```text
primary, pg_replication_slots
 slot_name | active | wal_status | invalidation_reason
 replica_1 | f      | lost       | wal_removed

replica, log
FATAL:  could not start WAL streaming: ERROR:  can no
longer access replication slot "replica_1"

dashboard on the replica: "lag 0 s", green all weekend
```

#### Solution

1. On Friday, the connection between the two broke, or the replica was stopped for a while.
2. The slot kept the log. The primary went on writing until `max_slot_wal_keep_size` was reached. At a checkpoint, it gave up the slot. That saved the shop.
3. When the replica came back, its place in the log was gone. It can't go on.
4. The dashboard compared received with replayed. Both stood still, so it said zero.

First, send reads to the primary, since users see Friday's tickets. If it's too small for that, switch off the least important readers.

If the archive has all files since Friday, set `restore_command` on the replica, and it catches up. Drop the lost slot and create a new one with the same name, so that it can stream afterwards. Without the archive, take a new `pg_basebackup`.

Then change the alert. An inactive slot, a missing row in `pg_stat_replication` and an old heartbeat would each have rung on Friday.

## Recap

- A replica answers a dead machine. A backup with the log answers a mistake. You need both.
- Measure lag as bytes on the primary and as a heartbeat's age on the replica. The replica's own view can't see a cut line.
- Asynchronous replication can lose confirmed writes: as many as the lag at that moment. Synchronous needs two candidates.
- Slots keep log without limit by default. Set `max_slot_wal_keep_size`, and alert on inactive ones. An archive lets a replica catch up.
- Before you promote, make sure that the old primary can't come back. Two primaries are worse than none.
- Point-in-time recovery goes to a new server. Then copy back only what's missing, and look for the rows that came later.
- A paused recovery just before a `drop table` still holds its lock.
- Logical replication doesn't copy schema changes, and before version 19 no sequences.
- Watch `pg_stat_archiver`. A failing archive is silent, and it fills the disk.
- Measure your restore, and the way back into production, with a clock.
