---
title: Partitioning and Sharding
summary: "One big table cut by month so that old data leaves in milliseconds, what you give up for it, how to cut a live table, and when rows should move to several servers."
level: senior
tags: [postgres, partitioning, sharding, pruning, retention]
checked: 2026-12-30
---

## Overview

A shop stores each message of its payment provider. Providers send a message again when they get no answer, so the insert ends with `on conflict do nothing`, and a second copy disappears. On Tuesday the table was split into one part per month. Since then, the second copy stays:

```text
   id   |      received_at       | amount_cents
--------+------------------------+--------------
 evt_81 | 2026-04-30 21:58:40+00 |         3500
 evt_81 | 2026-04-30 22:03:41+00 |         3500
```

The insert didn't change. The primary key did. It was `(id)`, and Postgres refused that on the split table. So somebody made it `(id, received_at)`, and the migration passed. Two copies with different times are now two different keys. There's no conflict, and no error either.

**Partitioning** cuts one large table into smaller ones on the same server. Your queries still see one table. **Sharding** puts the rows on different servers. The first makes old data easy to remove and lets some queries skip most of the table. The second adds capacity for writes, and takes away joins and transactions over all rows.

Interviewers ask when you'd do either, how you choose the key, what breaks, and how you'd do it on a table that is in use. The Scaling Postgres topic in the Python track has the basics with SQLAlchemy models.

## How it works under the hood

### A parent without rows

The example is the `app_events` table of Tarn, a small outdoor shop, on Postgres 18:

```sql
create table app_events (
  id bigint generated always as identity,
  customer_id bigint not null,
  name text not null,
  occurred_at timestamptz not null,
  props jsonb not null default '{}',
  primary key (id, occurred_at)
) partition by range (occurred_at);

create table app_events_2026_05
  partition of app_events
  for values from ('2026-05-01 00:00+00')
  to ('2026-06-01 00:00+00');
```

The parent holds no rows. It's a name and a rule. Each partition is a real table with its own file, its own indexes and its own vacuum. The start of a range belongs to it, and the end doesn't. An insert into the parent is sent to the right one, and if you `update` a row's time to another month, Postgres moves it.

There are three ways to cut:

| Kind | Cut by | Typical use |
| --- | --- | --- |
| Range | From and to | Time: events, logs, messages |
| List | Named values | Country, a few large tenants |
| Hash | Remainder of a hash | Even pieces, no natural order |

Range by time is by far the most useful one, because data also gets old by time. Hash makes even pieces, but you can't drop one to remove old data.

### Pruning: the part that makes reads faster

I filled six months with 1.2 million events, on a small container. This query knows its month:

```sql
explain (costs off)
select count(*)
from app_events
where occurred_at >= '2026-05-01 00:00+00'
  and occurred_at < '2026-06-01 00:00+00';
```

```text
Finalize Aggregate
  ->  Gather
        Workers Planned: 1
        ->  Partial Aggregate
              ->  Parallel Seq Scan
                    on app_events_2026_05 app_events
                    Filter: ...
```

Five of six tables aren't in the plan. That is **partition pruning**: the planner compares your condition with the bounds of each partition and leaves out those that can't match.

It works on the plain column only. Write the same month as `date_trunc('month', occurred_at) = '2026-05-01'`, and all six partitions are read. The planner can't look through a function. A cast to `date` has the same effect.

Values that aren't known while planning, such as `now()` or a parameter, are handled a moment later. Then the plan says how many were left out:

```text
->  Parallel Append
      Subplans Removed: 4
      ->  Parallel Seq Scan on app_events_2026_05 ...
      ->  Parallel Seq Scan on app_events_2026_06 ...
```

### Queries without the key pay for every part

Now search for one event by its id. The id doesn't say which month it is in, so Postgres asks each index:

| Query | Pages read |
| --- | --- |
| `where id = 555555`, one table | 4 |
| The same, six partitions | 19 |

The number of parts is what hurts. I made tables with one empty partition per day and asked each twice for `tenant = 5`, without a day and with one. These are the second runs:

| Partitions | Planning, no day | Locks held | Planning, with day |
| --- | --- | --- | --- |
| 12 | 0.2 ms | 28 | 0.1 ms |
| 365 | 14 ms | 734 | 0.1 ms |
| 2,000 | 98 ms | 4,004 | 0.1 ms |

The plan alone took 98 ms, for empty tables. Each partition and each of its indexes also needs a lock, and the space for locks is limited. What counts is how many are left after pruning. The documentation says that a few thousand work, if typical queries prune nearly all of them.

### Unique means unique inside a partition

There is no index over all partitions. Each partition checks its own rows. That's why Postgres refuses a key without the partition column:

```text
ERROR:  unique constraint on partitioned table
        must include all partitioning columns
```

`(id, received_at)` satisfies the rule and loses the promise. If something must be unique over all time, keep it in a small table that isn't partitioned:

```sql
create table seen_messages (
  id text primary key,
  first_seen timestamptz not null default now()
);

with fresh as (
  insert into seen_messages (id)
  values ('evt_81')
  on conflict do nothing
  returning id
)
insert into provider_messages
  (id, received_at, order_id, amount_cents)
select id, '2026-04-30 22:03:41+00', 109, 3500
from fresh;
```

The second copy now ends with `INSERT 0 0`. Both inserts are one statement, so they succeed or fail together. The small table needs its own clean-up, later than the longest time after which the provider may repeat a message.

Foreign keys have the same limit. A table that points at `app_events` needs both columns, `event_id` and `event_at`.

### Old data leaves as a file

Tarn keeps events for five months, so January has to go. I did it both ways, on two tables with the same rows:

| | `delete` | Detach and drop |
| --- | --- | --- |
| Rows touched | 206,031 | 0 |
| Written to the log | 11 MB | 16 kB |
| File size afterwards | Unchanged | One partition less |

A `delete` marks each row as dead. Vacuum must clean up later, and replicas repeat all of it. Dropping a partition removes files. That's the best reason to have partitions.

### Sharding: when one server isn't enough

Partitions share one CPU, one memory and one log. If **writes** are at the limit of the largest machine you can sensibly buy, only more servers help.

```mermaid
flowchart TD
  A["API: tenant 812"] --> M["Map: tenant to shard"]
  M --> S1["Shard 1"]
  M --> S2["Shard 2"]
```

Each shard is a complete Postgres with its own backups and replicas. A row lives on exactly one. The **shard key** decides which one. The Storage topic in the System Design track lists three tests for a key: nearly every query knows it, the pieces are similar in size, and it never changes for a row. For business software that's usually the **tenant**: the customer company.

Four things change on the day you shard:

- **Queries without the key go everywhere.** The slowest shard decides the answer time. If each shard is slow once in 100 requests, a question to 20 shards meets a slow one in 18 percent of cases, and with 50 shards in about 40.
- **Transactions stop at the border.** Two shards can't commit together without a special protocol, so work inside one tenant stays simple and work between tenants becomes a workflow.
- **Ids must be unique everywhere.** A sequence per shard gives the same number twice. Use UUIDs, best `uuidv7()`, or give each shard its own number range.
- **Small shared tables are copied.** Countries and plans exist on every shard, and each migration runs on each shard, one after the other.

**Citus** is an extension that spreads Postgres tables over several servers. **Vitess** does it for MySQL. Databases such as CockroachDB and Spanner were made for many servers from the start, and speak SQL. Newer sharding projects for Postgres, such as Multigres and Neki, weren't ready for production in December 2026.

## In practice

### Next month's partition, gently

`create table ... partition of` takes the strictest lock on the parent, `ACCESS EXCLUSIVE`, so it stops all reads and writes for a moment. If a long query is running, it waits, with everyone else behind it. Attaching a finished table needs less:

```sql
create table app_events_2026_08 (
  like app_events
  including defaults
  including constraints
);
alter table app_events_2026_08
  add constraint in_month check (
    occurred_at >= '2026-08-01 00:00+00'
    and occurred_at < '2026-09-01 00:00+00'
  );
alter table app_events
  attach partition app_events_2026_08
  for values from ('2026-08-01 00:00+00')
  to ('2026-09-01 00:00+00');
alter table app_events_2026_08
  drop constraint in_month;
```

Missing indexes are created by the attach. The `check` matters when the table already has rows: it proves the range, so Postgres doesn't scan the table while it's locked.

Run this from a job that works three months ahead, or let the extension `pg_partman` do it. By default that also creates a default partition, and you'll see below why you may not want one. Alert when fewer than two future partitions exist.

### Write the zone into the bounds

A colleague in New York runs the same script without `+00`:

```text
app_events_2026_07  FROM ('2026-07-01 00:00:00+00')
                    TO   ('2026-08-01 00:00:00+00')
app_events_2026_08  FROM ('2026-08-01 04:00:00+00')
                    TO   ('2026-09-01 04:00:00+00')
```

Postgres read the bare date in the time zone of the session. Between midnight and 04:00 UTC on 1 August there's now a hole, and an event at 01:30 fails with `no partition of relation "app_events" found for row`. A script from Berlin gets an overlap error, which is the lucky case.

### Remove January without stopping the shop

```sql
alter table app_events
  detach partition app_events_2026_01 concurrently;
-- copy it to cheap storage here if somebody needs it
drop table app_events_2026_01;
```

I tried it while another session had an open transaction that had read the table. With `concurrently`, the detach waited, and other readers went on. Without it, the detach waited too, but it had asked for the strictest lock, so the next reader queued behind it and died on its `lock_timeout` of two seconds.

`concurrently` has two conditions. It can't run inside a transaction block, so a migration tool needs its autocommit mode. And it refuses if a default partition exists. If it's interrupted while it waits, `\d+` shows the partition as `DETACH PENDING`: queries no longer see its rows, and no other partition can be detached this way. Finish it with `detach partition app_events_2026_01 finalize`.

### The default partition is a drawer

A **default** partition takes rows that fit nowhere. It sounds safe. Suppose nobody created July, and the first July events land in it:

```text
ERROR:  updated partition constraint for default partition
        "app_events_default" would be violated by some row
```

That's the answer when you now try to create July. You have to detach the default, create the month and move the rows, on a live table. I prefer no default and an alert. If you can't lose an insert, have one and alert as soon as it holds a row.

### An index on a live partitioned table

`create index concurrently` isn't allowed on the parent. Build it in pieces:

```sql
create index app_events_name_idx
  on only app_events (name);
create index concurrently app_events_2026_05_name_idx
  on app_events_2026_05 (name);
alter index app_events_name_idx
  attach partition app_events_2026_05_name_idx;
```

The first line makes an empty, invalid index on the parent. Repeat the other two for each partition. After the last one, the parent's index is valid, and future partitions get theirs by themselves.

### Cutting a table that already exists

You can't turn a table into a partitioned one in place. But the old table can become the **first partition** of a new parent, without copying a row. `visits` has a million rows, all before July. First the slow work, while the table is in use:

```sql
create unique index concurrently visits_id_time
  on visits (id, occurred_at);
alter table visits
  add constraint visits_before_july
  check (occurred_at < '2026-07-01 00:00+00') not valid;
alter table visits
  validate constraint visits_before_july;
```

Then the swap, in one transaction:

```sql
begin;
set local lock_timeout = '2s';
alter table visits rename to visits_old;
alter table visits_old
  alter column id drop identity,
  drop constraint visits_pkey,
  add constraint visits_old_pkey
    primary key using index visits_id_time;
create table visits (
  id bigint generated by default as identity,
  customer_id bigint not null,
  occurred_at timestamptz not null,
  primary key (id, occurred_at)
) partition by range (occurred_at);
alter table visits attach partition visits_old
  for values from (minvalue)
  to ('2026-07-01 00:00+00');
create table visits_2026_07 partition of visits
  for values from ('2026-07-01 00:00+00')
  to ('2026-08-01 00:00+00');
select setval(
  pg_get_serial_sequence('visits', 'id'),
  (select max(id) from visits_old)
);
commit;
```

Each step took a few milliseconds, because the index and the check were ready. My first try failed: `table "visits_old" being attached contains an identity column "id"`. Hence `drop identity`, and hence `setval`, or the new numbers would start at 1 again.

Two warnings. Swap **before** 1 July, since the check refuses July rows as soon as it exists. And look for grants, triggers and foreign keys on the old table: they don't move to the new parent by themselves.

## Pitfalls and interview traps

> [!TRAP]
> **Adding the time to the key because Postgres asked for it.** The error goes away, and so does the protection against duplicates. Ask what the old key guaranteed, and keep that guarantee in a table without partitions.

> [!TRAP]
> **"Partitioning makes queries faster."** It helps a query that reads a large share of one month. For finding a few rows, an index on one table is as good or better. Without the key in the filter, partitions make it slower.

> [!TRAP]
> **A plain `detach` or `partition of` at noon.** The command is short, but it waits behind the longest open query, and everybody waits behind it. Set a `lock_timeout`, and use `attach` and `detach ... concurrently`.

## Interview questions

### Q1. What is table partitioning, and what do you gain from it?

It splits one logical table into several physical ones on the same server, usually one per month. The application still reads and writes one table.

I gain two things. Old data leaves by dropping a partition, which takes milliseconds and leaves no dead rows. And queries that filter by the key read only the partitions that can match, which is called pruning. Vacuum and index builds also work on smaller pieces.

It doesn't add capacity, and it has a price. Unique constraints must contain the partition key, queries without the key look into every partition, and somebody must create the next partition in time. So I'd do it for large tables with a time limit on the data, such as events or logs, and rarely for the core tables.

### Q2. Why must a unique key on a partitioned Postgres table contain the partition key?

Because each partition has its own index, and there's no index across them. When I insert a row, Postgres checks only the partition it goes to. If the key contains the partition column, two equal keys always land in the same partition, so the local check is enough. Without the column, a duplicate could sit in another partition, unseen.

The trap is to add the timestamp to the key and move on. `(id, created_at)` is unique, but `id` alone isn't guaranteed any more. A repeated webhook with a new timestamp is stored twice.

If I need uniqueness over all time, I keep a small unpartitioned table with only the ids and insert into it first, in the same transaction. Or I choose a partition column that comes from the message itself and is the same in each copy, for example the time at which the provider created it.

### Q3. A query filters by date, but the plan reads every partition. What do you check?

First the form of the condition. Pruning needs the partition column itself, compared with a value. `date_trunc('month', created_at) = ...` or a cast to `date` hides it. I rewrite it as a half-open range: from the first of the month, and before the first of the next.

Second, whether the filter is on the right column: `created_at` and `updated_at` are easily mixed up.

Third, whether they're really read. With a value from a subquery, all partitions stand in the plan, but those that were skipped say `never executed` in `explain analyze`. And with a parameter I look for `Subplans Removed`. So I judge by the pages read.

### Q4. How do you delete data older than 90 days from a table that gets 50 million rows a day?

With a `delete` that would be 50 million dead rows a day. Vacuum has to clean them, replicas have to repeat it, and indexes keep the holes.

So I partition by day, since I keep 90 of them. That's about 95 partitions with some prepared ahead, which is fine if queries carry a date. A nightly job detaches the oldest one with `concurrently` and drops it. If the business wants to keep the data, the job exports it to object storage first and compares the row counts before it drops. If we promised users 90 days, that copy breaks the promise too.

I'd alert on three things: the job didn't run, fewer than two future partitions exist, and the oldest partition is older than it should be.

### Q5. What is wrong with this table design?

```sql
create table payments (
  id bigint generated always as identity,
  provider_ref text not null,
  amount_cents int not null,
  created_at timestamptz not null default now(),
  primary key (id, created_at),
  unique (provider_ref, created_at)
) partition by range (created_at);
create table payments_2026
  partition of payments
  for values from ('2026-01-01') to ('2027-01-01');
create table payments_rest
  partition of payments default;
```

The unique rule looks like protection against double payments and isn't one. `created_at` is set by us at each insert, so the same `provider_ref` can come in twice.

The bounds have no time zone. They depend on the session that ran the migration.

The default partition will silently collect everything from 2027 on, and then creating the 2027 partition fails because matching rows are already in it.

And I'd ask why it's partitioned at all. Payments are usually kept for years, so nothing gets dropped, and one partition per year hardly helps a read. For payments I'd rather have a plain table with a real unique constraint on `provider_ref`.

### Q6. When would you use hash or list partitions instead of range?

List fits when a column has few values that are also handled separately: a country with its own rules for how long data is kept, or a handful of very large tenants. Dropping one tenant is then as cheap as dropping a month.

Hash fits when I only want smaller pieces. The planner can go straight to one of them for `customer_id = 42`. Each piece can be vacuumed on its own, and a hot index is split into several. But I can't drop a hash partition to remove old data, and a range such as `customer_id between 40 and 45` reads all pieces. Changing the number of pieces later means moving rows.

Before I choose hash, I'd want to see a measured problem, such as a vacuum that never finishes.

### Q7. It's five minutes past midnight on the first of the month and every insert into the events table fails. What do you do?

The message is probably `no partition of relation found for row`: nobody created this month's partition.

I create it at once, with the zone in the bounds, and with a `lock_timeout`, because the command needs a strong lock on the parent. If a long report blocks it, I decide whether to cancel the report.

Then I find out what was lost. If the app writes through a queue, the messages are waiting. If the API failed directly, I check whether clients try again.

Later I look at the cause. The alert should count future partitions, not job errors, because a job that never starts reports no error.

### Q8. How do you partition a table with 800 million rows while it's in use?

There are two ways.

The quick one: the existing table becomes the first partition of a new parent. I build the new unique index concurrently, add a check constraint that proves the date range, validate it, and then swap the names in a short transaction. No row is copied. New rows go to monthly partitions, and the big old one is dropped when all of it has expired.

The thorough one: a new partitioned table beside the old one, a trigger that copies new changes, a backfill in batches, a comparison, then the swap. That gives clean months for the past too, and needs twice the disk.

I usually take the quick one. I'd rehearse it on a copy, since small things stop it, such as an identity column or a foreign key to the old primary key.

### Q9. How do you choose a shard key for a business application?

I write down the most frequent queries and transactions, and look for the value that is in nearly all of them. For software used by companies, it's the tenant. All rows of one company are on one shard, so joins and transactions inside a company still work.

Then I check the sizes, with a simple count of rows per tenant. If the largest one has 30 percent, ten shards won't give ten times the room. It needs a shard of its own, and I want a map that allows that. So I don't calculate the shard from the id directly. I keep a table that says which tenant lives where.

I also ask what gets worse. A login by email has no tenant yet, so I need a small global lookup. Internal reports over all tenants move to the warehouse.

Bad keys are time, because all new writes meet on one server, and anything that changes, such as a region that a customer can edit.

### Q10. (Senior) The team proposes sharding because the main database is at 80 percent CPU. How do you respond?

I'd ask what the CPU is doing. In many cases, a few queries use most of it, and fixing them takes days, not months. I'd look at the total time per query first.

Then I'd list what is cheaper: a larger machine, a pooler, moving reads that may be a little old to a replica, moving events and logs out of the main database, and giving one heavy module its own database.

If we've done these, I'd want a forecast: the write rate today, its growth, and the largest machine available. That gives a date. Sharding takes a small team many months, so it has to start early enough, but not two years early.

The cheap preparation starts now: the tenant id in every table, key and API path, and ids that are unique everywhere.

> [!SENIOR]
> Give the trigger as a number and a lead time: "at 60 percent of the write capacity of the largest instance we'd buy, with nine months of growth left".

### Q11. (Senior) One tenant makes 40 percent of the load on its shard. How do you move it without downtime?

I need a map from tenant to shard, and one place in the code that reads it. If that doesn't exist, it's the first project.

Then I copy while the tenant works. Logical replication can publish only this tenant's rows, with a row filter, since Postgres 15. The filter column must be part of the replica identity, so a primary key that includes the tenant id helps here. Without it, updates and deletes on that table fail for **every** tenant as soon as the publication exists.

I compare counts and sums per table. For the switch, I refuse writes for this one tenant for some seconds, wait until the last change has arrived, take care of the sequences, change the map, and allow writes again. All other tenants notice nothing.

The old rows stay for a few days as a way to check, and reports over all shards must not count them twice. New writes don't go back there, so rolling back later means copying in the other direction.

### Q12. Your data is sharded by customer. The company wants a list of the 20 newest orders of everybody. How do you build it?

Each shard can answer for itself. So I ask every shard for its 20 newest orders, with an index on the time, and merge the lists in the application. Twenty from each is enough, because no order outside its shard's first 20 can be among the global 20.

Paging gets harder. With "page 50" each shard would have to send a thousand rows. So I page by the last time and id that the client saw.

The answer is as slow as the slowest shard, and one dead shard means an incomplete list. The product owner decides whether to show it with a note or to fail.

If this screen is used all day, I'd send each order as an event to one small table, and accept that it's some seconds behind.

## Problem solving

### Problem 1: Choose the cut

For each table, say: partition or not, by what, and what you'd lose.

1. Sensor readings of 3,000 fridges, one a minute each, kept for 30 days. The app shows one fridge over the last day.
2. Customers, 4 million rows, looked up by email and by id.
3. Chat messages, kept forever, always read by conversation, 3 billion rows.

#### Solution

1. **By day.** That's 4.3 million rows a day (3,000 times 1,440) and 30 to 35 partitions. Each query has a time range, so it touches one or two. An index on `(fridge_id, read_at)` in each partition does the rest. What is lost: uniqueness over all days, which nobody needs here.
2. **Not at all.** Four million rows are small, both lookups use an index, and the email must be unique across all rows. Partitioning would take exactly that away.
3. **Not by time.** A conversation spans years, so each read would visit many partitions. If the table is too large to maintain, hash by conversation keeps one conversation together. At this size, I'd also think about sharding by conversation, and I'd check the write rate first.

### Problem 2: Review the retention job

This runs every night. What can go wrong, and what do you change?

```sql
begin;
alter table app_events
  detach partition app_events_2026_01;
drop table app_events_2026_01;
create table app_events_2026_07
  partition of app_events
  for values from ('2026-07-01') to ('2026-08-01');
commit;
```

#### Solution

- **Locks.** Both the plain detach and `partition of` take `ACCESS EXCLUSIVE` on the parent, until the commit. If a report is running, the job waits, and all other queries queue behind it. Use `detach ... concurrently` outside a transaction, `attach`, and a `lock_timeout` with some tries.
- **One transaction for two jobs.** If the detach fails, for example because another table still refers to rows in it, the new month isn't created either. Creating next month is urgent, and dropping the old one isn't. Separate them, and create first.
- **Too late, and no zone.** Create three months ahead, with `+00` in the bounds.
- **Fixed names.** On the second night, January is gone and the job fails. It should ask the catalogue for each partition's real bounds:

```sql
select
  inhrelid::regclass as part,
  pg_get_expr(c.relpartbound, c.oid) as bounds
from pg_inherits
join pg_class c
  on c.oid = inhrelid
where inhparent = 'app_events'::regclass
order by 1;
```

## Recap

- Partitioning cuts a table on one server. Its best use is dropping old data as a file.
- Pruning needs the bare partition column in the filter. A function around it switches pruning off.
- Uniqueness holds inside one partition. Keep global uniqueness in a small table without partitions.
- Queries without the key pay for each partition, in planning time, locks and page reads.
- Create partitions months ahead with the zone in the bounds, and alert on how many are left.
- Use `attach` and `detach ... concurrently`, with a `lock_timeout`, on a live table.
- An existing table can become the first partition of a new parent, without a copy.
- Sharding adds write capacity and removes joins, transactions and unique keys across servers.
- A shard key is in nearly every query, gives similar pieces and never changes. Time is a bad one. Keep a map from key to shard.
- Name the full resource and a number before you name sharding.
