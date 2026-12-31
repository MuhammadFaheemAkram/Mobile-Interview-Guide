---
title: Change Data Capture
summary: "Read every insert, update and delete from the database's own log: how slots and logical decoding work, how to apply changes in the right order, and how a forgotten reader fills the disk."
level: senior
tags: [cdc, debezium, logical-replication, postgres, wal, outbox]
checked: 2026-12-30
---

## Overview

The disk of the shop's database is 91 percent full. The tables haven't grown. The large folder is `pg_wal`, where Postgres keeps its log, and one query shows why it is never cleaned:

```text
 slot_name | active | wal_status | kept
-----------+--------+------------+--------
 crm_pilot | f      | extended   | 212 GB
```

Three weeks ago somebody tried a connector that copies changes into another system. The trial ended, the connector was switched off, and its bookmark stayed in the database. Postgres is keeping every change since that day for a reader who won't come back. In a few hours, the shop stops taking orders because of a test that nobody remembers.

**Change data capture** (CDC) means: read the changes of a database as a stream, from its own log, in place of asking the tables "what is new?". Every insert, update and delete arrives, usually within seconds, in the order of the commits. **Debezium** is the best-known open tool for it, and many managed connectors do the same behind a button.

It ties a data pipeline to the shop's most important machine. So interviewers ask two things: how does it work, and what happens to the source when your side is down?

## How it works under the hood

### Asking the table or reading the log

| | Query by `updated_at` | Read the log |
| --- | --- | --- |
| Deletes | Not seen | Seen |
| States between two runs | Only the last one | All of them |
| Late commits | Can be missed | Arrive after the commit |
| Load on the source | A query per run | Small, steady |
| Risk for the source | A slow query | A full disk |
| To run | A SQL file | A service, watched all day |

The left column is enough for many tables, with an overlap and a daily comparison. The topic on ingestion shows how. Take the right column when you need deletes, every state, or freshness in seconds.

### The log, decoding and the slot

Postgres writes each change to the **write-ahead log** (WAL) before it changes the table on disk. It is made for crash recovery and says things like "bytes in page 7". **Logical decoding** turns it back into rows: "in table orders, row 111 got status paid". A position in the log is an **LSN**, a number that only grows.

A **replication slot** is a bookmark with a name. It remembers how far one reader has confirmed, and Postgres keeps all log after that point. This is what makes CDC safe for the reader: it can be down for an hour and miss nothing. It is also what fills the disk.

```mermaid
flowchart TD
  A["Commit in the shop"] --> W["Write-ahead log"]
  W --> S["Slot: what was confirmed"]
  S --> D["Reader, such as Debezium"]
  D --> K["Kafka or a queue"]
  K --> T["Copy in the warehouse"]
```

Logical decoding must be switched on. Up to Postgres 18, that is `wal_level = logical` and a **restart**, which is worth knowing before you promise a date. Since 19, the default level is enough, and the server raises it when the first logical slot is created.

A second object, the **publication**, lists the tables that are sent. Name them one by one. A publication for all tables sends the password hashes too.

### The first copy, then the stream

A slot knows only changes from its creation on. The million orders from before must be copied once: the **snapshot**. The order of the steps avoids a gap:

1. Create the slot. From now on nothing gets lost.
2. Read the tables as they were at that moment.
3. Read the stream from the slot's position.

For a large table, step 2 can take many hours, and the slot holds the log all that time. Debezium can also take the copy in small pieces beside the running stream, called an incremental snapshot. It is the way to add one table later without stopping the others.

### Applying changes: order, repeats, deletes

The reader confirms its position from time to time. If it dies between sending and confirming, it sends some changes again. So delivery is **at least once**, and the target must stand a repeat.

Order needs a decision too. With Kafka between the two, order holds only inside a partition. Use the row's primary key as the message key, and all changes of one order stay in line. Changes of different rows can overtake each other: an order can arrive before its customer.

A safe target keeps the position of the last change **per row** and ignores anything that isn't newer. A delete needs special care. If you remove the row, an old "insert" that is repeated later brings it back. Mark it as deleted and keep its position.

> [!SENIOR]
> Don't use one global "highest LSN" to skip old changes. The stream comes in the order of the commits, and the single changes carry the position where they were written. A slow transaction that commits last arrives last with **lower** row positions, as the example below shows. Compare per key, or use the position of the commit.

### Replica identity and large values

For an update or delete, the log must say **which** row it was. By default that is the primary key. So a delete arrives with the id and nothing else: no status, no customer. If you need the old values, set `replica identity full` for the table, at the price of a larger log.

A table without a primary key is a trap. As soon as it is in a publication that sends updates and deletes, Postgres refuses them, and the error appears in the **shop**, not in your pipeline.

Large values are the second surprise. Postgres stores long texts outside of the row, and if such a value didn't change, the stream says only "unchanged". Debezium puts a placeholder text there. A target that writes the placeholder as data destroys the column.

### The slot and the disk

By default, the log kept for a slot has **no limit**. There are two settings against it:

- `max_slot_wal_keep_size` sets a maximum. Beyond it the slot becomes invalid. The shop lives, and your pipeline needs a new snapshot. Postgres checks it at checkpoints, so the log can pass the limit for a while: leave a margin.
- `idle_replication_slot_timeout`, since Postgres 18, invalidates slots that nobody has used for that long. It doesn't catch a reader that is connected and slow.

Choose the limit by hours, not by feeling. If the shop writes 5 GB of log an hour and you want to survive a night of 12 hours, that is 60 GB, and the disk must have it free.

A quiet database has its own version of the problem. The log belongs to the whole server. If your slot reads a database where nothing changes while another one on the same server is busy, some readers have nothing to confirm, and the log grows. The cure is a heartbeat: a small regular write to one captured table in the quiet database, so that the reader has something to confirm.

A slot also holds back the clean-up of dead rows in the system catalogs, which hurts databases that create many temporary tables.

### Tables are private, events are a contract

CDC on tables publishes your internal design. If the shop splits `orders` in two, every reader breaks, although the shop did nothing wrong.

For analytics that is often acceptable, with a clean-up layer behind it. For other services, use the **outbox**: the shop writes an event such as `OrderShipped` into a table in the same transaction, and CDC carries only that table. The tables stay private, and the event is the contract. The topic Messaging, Events and the Outbox in the Python track builds one with a polling relay, and CDC is the other way to empty it.

### When the schema changes

New column: the stream carries it from the first change that has it. Old rows in the target have null until they change, so a backfill may be needed. Renamed column: for the target, an old column stops and a new one begins. Dropped column: readers that need it fail.

The DDL command itself isn't in Postgres' logical stream. The reader notices the new shape with the next row. So agree on an order: add in the target first, then in the source. When removing, do it the other way round.

### And MySQL?

The idea is the same with another log, the **binlog**. One difference matters at night. MySQL deletes old binlogs after a time, 30 days by default, whether you have read them or not. A dead reader doesn't fill the disk there. It comes back to a gap and needs a new snapshot.

## Code examples

All of this ran on Postgres 18 with `wal_level = logical`. The tables are those of Tarn, a small outdoor shop. The reader is `test_decoding`, which ships with Postgres and prints changes as text.

### What the stream looks like

```sql
select pg_create_logical_replication_slot(
  'demo', 'test_decoding');

begin;
insert into orders values
  (111, 2, 'new', '2026-05-02 09:00+00');
insert into order_items values (111, 2, 2, 1500);
commit;
update orders set status = 'paid' where id = 111;
delete from order_items where order_id = 111;

select data
from pg_logical_slot_peek_changes('demo', null, null);
```

```text
BEGIN 778
orders: INSERT: id:111 customer_id:2 status:'new' ...
order_items: INSERT: order_id:111 product_id:2 ...
COMMIT 778
BEGIN 779
orders: UPDATE: id:111 customer_id:2 status:'paid' ...
COMMIT 779
BEGIN 780
order_items: DELETE: order_id:111 product_id:2
COMMIT 780
```

I shortened the lines: the real ones carry the schema and the type of each column. Look at three things. The transaction is visible, so an order and its items can be applied together. The update shows the whole new row and nothing of the old one. The delete has only the primary key.

A transaction that is rolled back doesn't appear at all. `peek` reads without moving the bookmark, and `pg_logical_slot_get_changes` moves it.

### A late commit

A slow session inserts order 112 and waits. Another one inserts 113 and commits. Then the slow one commits:

```text
lsn          change
0/25961EB0   orders: INSERT: id:113 ...
0/25961A20   orders: INSERT: id:112 ...
```

Order 112 arrives second, because it was committed second. A query with `updated_at > ...` would have lost it. Its position is lower than the one before, which is why a global "skip everything below" is wrong.

### A table without a key stops the shop

```sql
create table price_log (
  product_id bigint,
  price_cents int
);
insert into price_log values (1, 12900);
create publication shop_pub for table price_log;
update price_log set price_cents = 13900
where product_id = 1;
```

```text
ERROR:  cannot update table "price_log" because it
does not have a replica identity and publishes updates
HINT:  To enable updating the table, set REPLICA
IDENTITY using ALTER TABLE.
```

Inserts still work, so a short test may not find it. Look for such tables before you create the publication:

```sql
select c.relname
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where c.relkind = 'r'
  and n.nspname = 'public'
  and c.relreplident = 'd'
  and not exists (
    select 1
    from pg_index i
    where i.indrelid = c.oid
      and i.indisprimary
  );
```

The good repair is a primary key. `replica identity full` also works.

### A slot that nobody reads

I left the slot alone and wrote 2 million rows into a table in **another** database on the same server. `max_wal_size` was 128 MB, so the log should stay near that:

```sql
select
  slot_name,
  active,
  wal_status,
  pg_size_pretty(pg_wal_lsn_diff(
    pg_current_wal_lsn(), restart_lsn)) as kept
from pg_replication_slots;
```

```text
 slot_name | active | wal_status | kept
-----------+--------+------------+--------
 demo      | f      | extended   | 525 MB
```

`extended` means "more than normal, and still growing". Then I set `max_slot_wal_keep_size = '300MB'`, reloaded the configuration and wrote some more:

```text
LOG:  invalidating obsolete replication slot "demo"
DETAIL:  The slot's restart_lsn 0/1856A08 exceeds the
limit by 293246456 bytes.

 slot_name | wal_status | invalidation_reason
-----------+------------+---------------------
 demo      | lost       | wal_removed
```

The log fell back to 128 MB, and the slot can't be used any more. If you find a forgotten slot, `pg_drop_replication_slot` is the repair. Ask first whose it is: dropping it means a new snapshot for its owner.

### Apply changes so that repeats are harmless

The target keeps the position and a delete mark. The table `order_changes` holds one batch from the stream, with `op` as `c`, `u` or `d`:

```sql
insert into wh_orders as w (id, status, is_deleted, lsn)
select distinct on (id)
  id,
  status,
  op = 'd',
  lsn
from order_changes
order by id, lsn desc
on conflict (id) do update
set status = case
    when excluded.is_deleted then w.status
    else excluded.status
  end,
  is_deleted = excluded.is_deleted,
  lsn = excluded.lsn
where w.lsn < excluded.lsn;
```

`distinct on` keeps the newest change per order, since one statement can't touch a row twice. The last line lets only newer changes in. The batch creates and pays order 111, and creates and deletes order 112:

```text
first run        INSERT 0 2
same batch again INSERT 0 0
old insert of 112 arrives again: INSERT 0 0

 id  | status | is_deleted |    lsn
-----+--------+------------+-----------
 111 | paid   | f          | 0/1847230
 112 |        | t          | 0/18473C8
```

Reports read a view with `where not is_deleted`.

### A connector with the risky settings written out

A Debezium connector for the orders, with the settings that matter for safety. I haven't run this one, so compare it with the documentation of your version:

```json
{
  "connector.class":
    "io.debezium.connector.postgresql.PostgresConnector",
  "plugin.name": "pgoutput",
  "slot.name": "warehouse_orders",
  "publication.name": "warehouse_pub",
  "publication.autocreate.mode": "disabled",
  "table.include.list": "public.orders,public.cdc_heartbeat",
  "topic.prefix": "shop",
  "snapshot.mode": "initial",
  "heartbeat.interval.ms": "10000",
  "heartbeat.action.query":
    "update cdc_heartbeat set seen_at = now()"
}
```

Host, database, user and password are left out. The slot's name says who owns it. The publication is made by hand, because the default, `all_tables`, publishes everything. The heartbeat updates one row in a published table, so the bookmark moves on quiet days too. That table needs a primary key, its one row, and the right to update it for Debezium's user.

## Pitfalls and interview traps

> [!TRAP]
> **"If the consumer is down, we only get delayed data."** The source pays: its log grows until the disk is full, and then the shop can't write. When you propose CDC, name the limit, the alert and the owner of the slot too.

> [!TRAP]
> **"CDC is exactly once."** Expect repeats after every restart. Make the target idempotent with the key and the position.

> [!TRAP]
> **Deleting the row in the target.** A repeated old change can bring it back. Keep a delete mark with its position. For a privacy deletion, clear the personal columns and keep the empty shell.

> [!TRAP]
> **Testing with inserts only.** Tables without a key, deletes with only an id, and "unchanged" large values appear with updates and deletes. Test those three before production.

> [!TRAP]
> **Forgetting the slot at a failover.** Before Postgres 17, logical slots weren't copied to a standby, so after a failover they were gone. Since 17 slots can be synchronised to a standby, if you switch it on. Try it before you need it.

## Interview questions

### Q1. What is change data capture, and when is it worth its cost?

It reads the changes of a database from its transaction log and delivers them as a stream: every insert, update and delete, in the order of the commits.

It is worth it when I need deletes, every state between two loads, or data that is only seconds old. It also puts less query load on the source than frequent polling of a large table.

The cost is operation. I run a reader all day, I need a first copy, and my failure can hurt the source, because its log is kept for me. If a table is read once a night, a query on `updated_at` with an overlap and a daily comparison is simpler. So I ask how fresh the data must be before I propose it.

### Q2. How does log-based CDC work in Postgres?

Postgres writes each change to its write-ahead log first. Logical decoding translates it into row changes. The reader connects through a replication slot, which stores how far it has confirmed. A publication says which tables are included.

At the start the reader creates the slot, copies the existing rows as of that moment, and then follows the stream from there. So there is no gap between copy and stream.

Changes arrive after the commit, grouped by transaction. Rolled-back work never appears. An update brings the new row, and a delete brings the primary key only, unless the table has full replica identity. Up to version 18 I need `wal_level = logical`, which means a restart. Since 19 that is no longer needed.

### Q3. What is a replication slot, and why can it bring down the database?

It is a named bookmark in the log for one reader. Postgres keeps everything after it, so that the reader can be away and miss nothing.

There is no limit by default. If the reader is switched off and the slot stays, the log grows with every write, until the disk is full. Then the database can't write any more, and the application is down. It is often a trial that somebody ended without removing the slot.

I set `max_slot_wal_keep_size` to what the disk can bear and what an outage may last. I alert on the size that each slot holds, well before that limit. And I name slots after their owner, so that at night I know whom to call before I drop one.

### Q4. Is Debezium exactly once?

By itself it is at least once. It stores its position after sending, so after a crash it sends some changes again. There is an exactly-once mode for writing into Kafka with Kafka Connect, and its own documentation warns about open problems. And the guarantee ends at Kafka, because my warehouse isn't part of that transaction.

So I don't build on it. The target stores the position of the last change for each row and accepts only newer ones. Then a repeat does nothing, and an old change can't win over a newer one.

For events that add something, such as points, I keep the ids of the handled events in the same transaction. I test it by sending one batch twice and comparing the tables.

### Q5. What is wrong with this consumer?

```python
for change in stream:
    if change.op == "d":
        db.execute("delete from orders_copy where id = %s", [change.id])
    else:
        db.execute("""insert into orders_copy values (%s, %s)
            on conflict (id) do update set status = excluded.status""",
            [change.id, change.status])
    db.commit()
    stream.confirm(change.position)
```

It works until something is repeated. The confirm comes after the commit, so nothing is lost, and that part is right. But after a crash, an older batch can come again. An old status then overwrites a newer one for a while, and an old insert brings back a deleted order. If the replay ends in the middle, it stays wrong until the stream has caught up.

I'd store the position per row and update only if the new one is higher. A delete becomes a mark with its position.

One commit per change is also slow. I'd apply batches of some thousand changes, reduce each batch to the newest change per key, and confirm once.

### Q6. How do you do the first load of a table with 500 million rows?

I create the slot first, so that no change is lost, then copy, then follow the stream. The difficulty is time: while the copy runs for hours, the slot holds the log, so I calculate how much log the shop writes in that time and check the free disk.

I prefer a snapshot in small pieces beside the stream. Debezium calls it incremental: it reads some thousand rows at a time by primary key, it can stop and continue, and the log keeps moving. If a row changes during its piece, the stream's version wins.

I read from the primary at a limited speed, or copy from a backup if the tool allows a known start position. In the target, rows from the copy must never replace newer ones from the stream. The position per row takes care of that.

### Q7. A colleague adds a table to the publication, and minutes later the shop shows errors. What happened?

The table probably has no primary key. In a publication that sends updates and deletes, Postgres must be able to say which row was meant. Without a key or another replica identity, it refuses every update and delete on that table. The error hits the application.

The fastest repair is to take the table out of the publication. Then I'd add a primary key, or set the replica identity to a unique index or to full, and add the table again.

To prevent it, I list tables without a key before each change of a publication, in the review or in CI. It also shows how to test: an insert works in this state, so the test needs an update and a delete.

### Q8. CDC on the tables or an outbox: how do you choose?

It depends on who reads. For our own warehouse, I take the tables. The data team wants everything, and it can adapt when a column changes, as long as somebody tells it.

For other services I use the outbox. The shop writes an event with a meaning, `OrderShipped`, in the same transaction as the change. The readers don't see our tables, so we can change them. It also says **why** something happened, which a changed status column doesn't.

The price of the outbox is code in the application for each event, and an event that nobody thought of doesn't exist. Both can use the same CDC tool: once it reads all tables that I list, once only the outbox. I wouldn't let five teams build on raw table changes, because then our schema can't move.

### Q9. The CDC pipeline was down for two days, and the slot is lost. How do you recover?

First I make sure that the source is healthy: free disk, no other slot in trouble. Then I accept that the changes of that time can't be read any more, so I need a new copy.

I create a new slot, take a snapshot, and apply it to the existing target by key. The snapshot brings the current state of all rows that exist. What it can't show are rows that were deleted meanwhile. So after the copy I compare the ids and mark those that are missing in the source.

What is lost for good are the states in between. If a report counts status changes, I note the gap for its readers.

Afterwards I ask why two days passed unnoticed. The alert should look at the age of the newest change in the target, not only at the connector's status.

### Q10. How do you handle deletes from CDC in the warehouse?

I mark the row as deleted, with the time and the position, and give reports a view without those rows. Then history can be explained, and a repeated old change doesn't bring the row back.

In Kafka there is a second message after a delete: the same key with an empty value, called a tombstone. It tells a compacted topic to forget the key. The consumer must be ready for a message without content.

Two special cases. A `truncate` is one event for the whole table, and Debezium skips it by default, so I decide what should happen. And a privacy request has to remove the personal data in the target, in the raw layer and in the topic's history. A mark isn't enough there. I plan short retention for raw changes for this reason.

### Q11. The shop's team wants to rename a column in a captured table. What do you propose?

Not a rename, but the usual two-step change. They add the new column and write both. We add the column to the target, fill the old rows with a backfill, and change our models to the new one. When we no longer read the old column, they stop writing it and drop it later.

With a direct rename, the stream shows an old column that ends and a new one that begins. Depending on the tool, the load stops, or the old column silently stays at its last value. The second is worse.

So that this conversation happens every time, I'd put a check in the shop's build: a migration that changes a captured table needs our approval. In the long run I'd ask whether we should read an outbox or a view with a promise, so that they can change tables freely.

### Q12. Would you put CDC on the production database of a payment company?

Yes, with conditions, because the alternative is often worse: ten teams with their own polling queries.

The conditions protect the source. A hard limit for the log that a slot may keep, so that the database wins against the pipeline. An alert on kept log and on the age of changes, with a person on duty who knows what to do. The slot is synchronised to the standby, and the failover was tried with the reader running.

Then the content. Only listed tables and columns, no card data, and a separate user with rights for these tables. The stream itself is a copy of payment data, so it gets the same protection and a short retention.

I'd start with one unimportant table, and I'd write down who may drop the slot at three in the morning.

## Problem solving

### Problem 1: How large may the slot get?

A ticket shop writes 6 GB of log an hour on normal days and 20 GB an hour during a big sale of four hours. The database disk has 260 GB free. The data team works from Monday to Friday, and nobody is on call at weekends. A new snapshot takes nine hours. Choose the limit and the alerts.

#### Solution

A weekend without anybody is about 62 hours, from Friday 18:00 to Monday 08:00. At 6 GB an hour that is 372 GB, more than the free disk. So a dead reader on Friday evening **can't** be survived without the limit or a person.

I'd leave at least 100 GB for the shop's own growth and for safety. That gives a limit of about 150 GB: 25 normal hours, or a full sale (80 GB) plus 11 hours.

Alerts: a warning at 12 GB, which is two hours behind. A call at 60 GB, ten hours behind, with 15 hours left at normal speed. The call goes to the platform's on-call person, with one page that says how to restart the reader and that the slot may be lost at the limit.

Then the decision for the business: if the slot is lost on Saturday, Monday's reports are nine hours late, because of the snapshot. If that is too much, buy disk: 372 GB for the weekend plus the reserve. That is probably cheaper than people on call. A large sale is announced to the data team before it starts.

### Problem 2: What is in the table at the end?

A consumer applies these changes in the order in which they arrive. It keeps a position per row and marks deletes. What does the row of booking 7 look like at the end, and which changes were ignored?

```text
arrives  op  status      position
1        c   requested   100
2        u   confirmed   140
3        c   requested   100
4        d   -           180
5        u   confirmed   140
6        c   requested   230
```

#### Solution

- 1: new row, `requested`, position 100.
- 2: 140 is higher, so `confirmed`.
- 3: 100 isn't higher than 140. Ignored, it is a repeat.
- 4: 180 is higher. Marked as deleted.
- 5: 140 isn't higher than 180. Ignored. Without the mark, this change would have created the row again.
- 6: 230 is higher. The row exists again as `requested`, not deleted, position 230. Somebody made a new booking with the same id.

The consumer must take the delete mark away when a newer change comes, or the new booking is invisible in the reports. The statement in this topic does it, because `is_deleted` is set by every accepted change.

If ids are never used twice in this system, change 6 would be a sign of an error in the source, and I'd log it.

## Recap

- CDC reads the log and delivers every insert, update and delete in the order of the commits.
- The slot is a bookmark. Postgres keeps the log for it, without a limit by default.
- Set `max_slot_wal_keep_size`, alert on the kept size, and give each slot an owner.
- Slot first, then the copy, then the stream: so there is no gap.
- Delivery is at least once. Store a position per row and accept only newer changes.
- Mark deletes in place of removing rows, except where personal data must go.
- A published table without a key refuses updates and deletes, in the application.
- Large unchanged values arrive as "unchanged". Never write that as data.
- Tables are private. For other services, send events through an outbox.
- If the slot is lost, take a new snapshot and look for rows that were deleted meanwhile.
