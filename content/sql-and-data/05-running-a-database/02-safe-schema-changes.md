---
title: Safe Schema Changes
summary: "Change a big live table without a pause: which statements only touch the catalogue, which scan or rewrite everything, why a 2 ms change can still stop the site, and the order of steps that avoids it."
level: senior
tags: [postgres, migrations, locks, ddl, zero-downtime]
checked: 2026-12-30
---

## Overview

A migration adds two columns to `orders`. The reviewer reads both, sees two columns with a default, and approves:

```sql
alter table orders
add column channel text not null
  default 'web';

alter table orders
add column public_id uuid not null
  default gen_random_uuid();
```

On two million rows, the first statement takes 2 ms. The second takes 4.9 seconds, and for 4.8 of them **no request can even read an order**. With a hundred times the rows, think of minutes.

They look the same, and they do completely different work. `'web'` is one value for all old rows, so Postgres writes it once, into its own catalogue. A random id must be different in each row, so Postgres copies the whole table into a new file, with all its indexes, behind a closed door.

A schema change on a live system has three questions. **What does it lock? For how long? Does the code that runs right now still work afterwards?** This page answers them for the changes that you'll really make.

Interviewers like this topic because it separates people who have changed a big table from people who have only written migrations. Expect "add a required column to 200 million rows, without downtime", and "why did a 2 ms change take the site down?".

The tool side, with revisions, autogenerate and `env.py`, is in the Migrations with Alembic topic of the Python track. Here we stay with the SQL and what the database does with it.

## How it works under the hood

### Catalogue, scan or rewrite

Every table change falls into one of three groups:

- **Catalogue only.** Postgres changes a few rows in its own tables. Milliseconds, at any size.
- **Scan.** It must read every row to check that a rule is true.
- **Rewrite.** It must write every row again, and all indexes.

I ran each change on two million orders, while one client read and another wrote a single row every 10 ms. "Wait" is the longest time that one of them was stuck:

| Change | Took | Read wait | Write wait |
| --- | --- | --- | --- |
| Add column, constant default | 2 ms | 1 ms | 2 ms |
| Add column, random default | 4,852 ms | 4,775 ms | 4,785 ms |
| `set not null` | 349 ms | 346 ms | 345 ms |
| Add `check` | 186 ms | 184 ms | 183 ms |
| Add `check ... not valid` | 2 ms | 5 ms | 9 ms |
| `validate constraint` | 189 ms | 6 ms | 6 ms |
| `create index` | 858 ms | 4 ms | 853 ms |
| `create index concurrently` | 1,248 ms | 7 ms | 51 ms |

Read the pairs. `check` and `not valid` plus `validate` do the same work. One closes the table for all of it, the other for a moment. The concurrent index takes longer, and nobody has to wait for it.

The rule for foreign keys is the same. Adding one directly blocked writes for 1.5 seconds, on **both** tables. As `not valid`, then `validate`, the longest wait was 14 ms.

### Which changes rewrite the table

| Rewrite | No rewrite |
| --- | --- |
| Default with a new value for each row | Constant default, or `now()` |
| `int` to `bigint` | `varchar(20)` to `varchar(40)` |
| `text` to `varchar(20)` | `varchar` to `text` |
| Stored generated column | Virtual generated column (since 18) |

`now()` is in the right column because it's evaluated once: all old rows get the same time. That's fast. It may also be wrong, if someone later reads it as the date of the order.

One surprise from my own test: `varchar(20)` to `varchar(40)` took 1 ms on a plain column and 150 ms on a column with a `check`. There was no rewrite, but the check was tested again for every row, under the strongest lock. So don't trust a list. Try the exact change on a copy with real size.

### A short change can wait for a long time

A lock is held for milliseconds, but first you have to get it. Every `alter table` that needs the strongest lock must wait until all transactions that use the table are finished, also those that only read. And everybody who comes later stands behind it:

```text
0.1 s  report has its answer, transaction stays open
1.0 s  alter table starts
2.0 s  shop reads one order
         migration  waits for  report
         shop       waits for  migration
8.1 s  report closes its transaction
8.1 s  alter table done
8.1 s  shop has its row
```

The shop waited six seconds for a statement that needs two milliseconds. In real life, the report is a forgotten session in someone's database tool, and it's open since lunch.

Here is the same run after `set lock_timeout = '2s'` in the migration:

```text
1.0 s  alter table starts
2.0 s  shop reads one order
3.0 s  alter table: canceling statement
       due to lock timeout
3.0 s  shop has its row
```

The migration failed, and that's the good result. Nothing changed, and it can try again. The Locks and Deadlocks topic explains the queue itself.

### Old code and new schema live together

During a rollout, old and new servers use one database. For a mobile backend, the old **API** stays as well, for app versions that people never update. So each step must work with the code before it and after it. That's **expand and contract**:

```mermaid
flowchart TD
  A["Expand: add the new thing, optional"] --> B["Code writes both"]
  B --> C["Backfill the old rows"]
  C --> D["Make it required, code reads it"]
  D --> E["Code stops using the old thing"]
  E --> F["Contract: remove the old thing"]
```

Until the last step, you can go back by deploying the old code. After it, you can't. So wait some days before you contract, and never put it into the same release as the step before.

## In practice

### A runner that gives up and tries again

```bash
#!/bin/bash
# usage: migrate.sh file.sql
# one transaction, at most 10 tries
for try in $(seq 1 10); do
  if psql "$DATABASE_URL" -q -v ON_ERROR_STOP=1 \
    -v VERBOSITY=verbose --single-transaction \
    -c "set lock_timeout = '2s'" -f "$1" 2>err.txt
  then echo "try $try: done"; exit 0; fi
  # 55P03: lock timeout. Anything else is a real error
  grep -q 55P03 err.txt || { cat err.txt; exit 1; }
  echo "try $try: table is busy"
  sleep $((RANDOM % 10 + 5))
done
exit 1
```

With somebody's transaction open for 14 seconds:

```text
try 1: table is busy
try 2: done
```

Each try can stop the site for at most two seconds, then the queue drains during the pause. Choose the limit from what your users can bear. If ten tries fail, look for the long transaction. Don't raise the limit.

Put only one kind of thing into a file. If a fast `alter` and a long backfill share a transaction, the lock of the first is held until the second is done.

### A required column on a full table

If the value is the same for all old rows, you're done with one fast statement: `not null default 'web'`. All the rest is for values that must be calculated.

Say that each order needs a pickup point. The column is added as optional, the new code writes it, and the old rows are filled. Then, since Postgres 18:

```sql
alter table orders
add constraint orders_pickup_nn
  not null pickup_point not valid;   -- 2 ms

alter table orders
validate constraint orders_pickup_nn;  -- 496 ms
```

Run them as two transactions. The first takes the strong lock for a moment, and new rows are checked from now on. The second reads the whole table, while reads and writes go on. On version 17 and older, you get there with a `check (pickup_point is not null)`, as in the Alembic topic.

The order matters more than it seems. I added the constraint **before** the backfill, and then changed the status of an old order:

```text
update orders set status = 'paid' where id = 5;
ERROR:  null value in column "pickup_point" of relation
        "orders" violates not-null constraint
```

`not valid` means that old rows aren't checked **now**. The moment somebody updates one, for any reason, the whole new version of the row is checked. So a "harmless" constraint makes every old order unchangeable. Fill first, then constrain.

### The backfill

One `update` for two million rows is easy to write. Look at the last column, the longest time that a customer's small update had to wait:

| Method | Time | Table size | Longest wait |
| --- | --- | --- | --- |
| One `update` | 25 s | 131 to 278 MB | 23.6 s |
| Batches of 5,000 | 27 s | 131 to 277 MB | 0.26 s |
| Same, vacuum every 40 batches | 45 s | 131 to 160 MB | 0.04 s |

The single `update` locks each row that it has touched until the end. In batches, a lock lasts for one small transaction. And an update writes a new version of the row, so the table doubles, unless `vacuum` frees the old versions in time for the next batches to use the space.

One batch looks like this. The result is the starting point for the next call, and null means finished:

```sql
with batch as (
  select id
  from orders
  where id > $1
  order by id
  limit 5000
), done as (
  update orders as o
  set currency = 'EUR'
  from batch as b
  where o.id = b.id
    and o.currency is null
)
select max(id)
from batch;
```

(One value for all is only for this test. A constant wouldn't need a backfill.)

`currency is null` makes it safe to repeat, and it keeps you from overwriting what the new code has written in the meantime. Commit after each batch. Between batches, check the replica's lag and pause if it grows: in this test, the change wrote 650 to 840 MB of log for a table of 131 MB. A script that runs beside the deploy is the right place, not the migration.

### An index without stopping writes

`create index concurrently` reads the table twice and lets everybody work. It has to wait too, but the others don't stand behind it. In a test with a `lock_timeout` of 4 seconds, two kinds of old transactions stopped it:

| Open transaction | The build says |
| --- | --- |
| Has written to `orders` | `waiting for writers before build` |
| `repeatable read`, any table | `waiting for old snapshots` |

You see this phase in `pg_stat_progress_create_index`. After a timeout, the index is still there. This is what the second case left:

```text
      index       | valid | ready | size
------------------+-------+-------+-------
 orders_status_ix | f     | t     | 13 MB
```

Not valid: no query uses it. Ready: every insert writes to it. That's the worst of both. (Stopped in the first wait, it's empty and not ready either.) Running the same command again with `if not exists` reported success and left it invalid. This finds such leftovers:

```sql
select indexrelid::regclass as broken
from pg_index
where not indisvalid;
```

Drop it and build again, or `reindex index concurrently`, which repaired mine. For the build itself, switch `lock_timeout` off, since its waiting doesn't stop reads or writes, and watch for long transactions instead. It can't run inside a transaction, so the script above isn't for it.

### Changes that hit open connections

Your API keeps connections and prepared statements for hours. If a column's type changes, or if a prepared `select *` suddenly has one more column, the next call fails:

```text
ERROR:  cached plan must not change result type
```

My own load script died with it when I changed the type of `status`. Some drivers catch this error and prepare again, but inside a transaction they can't. List your columns by name, and after a type change expect a few errors or restart the servers one by one.

> [!SENIOR]
> A good plan names the point of no return and what you'd measure before it. For example: "Until step 5 we go back by redeploying. Before step 6, I check that nothing has read the old column for a week, reports included."

## Pitfalls and interview traps

> [!TRAP]
> **"It took 5 ms in staging."** Nobody was using staging. The duration depends on rows, and the waiting depends on other people's transactions. Neither exists there.

> [!TRAP]
> **`not valid` before the backfill.** It accepts the old rows only as long as nobody touches them. The next update of an old row fails.

> [!TRAP]
> **`add constraint ... not valid` and `validate` in one transaction.** The strong lock of the first is kept during the long scan of the second. You've written more lines for the same outage.

> [!TRAP]
> **`create index concurrently if not exists` in a retry.** A failed build leaves an invalid index with that name. The retry sees it and says that all is well. Look for invalid indexes first.

> [!TRAP]
> **A rename in one step.** It takes a millisecond, and in that millisecond every running server is wrong about the column's name. So is each report outside your repository.

## Interview questions

### Q1. Why can one ADD COLUMN take 2 ms and another one take minutes on the same table?

It depends on what must happen to the old rows.

Without a default, or with a constant one, Postgres stores the column and its default in the catalogue. Old rows aren't touched. When someone reads one, the missing value is added on the way. That's the same few milliseconds for a thousand rows or a billion.

With a default that's different for each row, such as `gen_random_uuid()`, it has to write a value into every row. That's a full rewrite of the table and its indexes, under a lock that blocks reads as well.

`now()` is fast because it's one value for the whole statement.

So for a random id, I add the column without a default, set the default for new rows as a second step, fill the old ones in batches, and make it required at the end.

### Q2. How do you add a required column to a table with 200 million rows without downtime?

First I ask if one value fits all old rows. If so, `add column ... not null default 'x'` is one fast statement, and I only need a `lock_timeout`.

If the value must be calculated, it takes several releases. Add the column as optional. Deploy the code that writes it for every new and changed row. Fill the old rows in small batches, with a commit after each one and an eye on replication lag. Count what is still null.

Then the rule: on Postgres 18, `add constraint ... not null col not valid`, and `validate constraint` in a second transaction. On older versions, the same with a check constraint, and then `set not null`, which sees the valid check and skips its own scan.

After that the code may rely on it. I wouldn't add the constraint before the backfill, because then each update of an old row fails.

### Q3. A migration that needs 2 ms took the whole site down for five minutes. What happened, and what do you change?

It was waiting for its lock. `alter table` needs a lock that doesn't fit with anything, not even with reading. Some transaction had read the table and was still open, perhaps a report, or a database tool on someone's laptop. The `alter` waited for it, and every new query on that table waited behind the `alter`. The pool filled up, and then the endpoints that don't use this table failed too.

The first aid is to cancel the migration. The queue is gone in the same second.

The cure is `lock_timeout` for every migration, about two seconds, with a retry after a random pause. Then the worst case is a hiccup.

I'd also limit how long a transaction may be idle, with `idle_in_transaction_session_timeout`, and look for old transactions before I start.

### Q4. What does NOT VALID do, and what does it not do?

It adds a rule without checking the rows that exist. New and changed rows are checked from that moment. It works for checks, foreign keys, and since Postgres 18 for not-null.

The point is the lock. Checking a big table takes long, and adding a constraint normally holds a strong lock all that time. With `not valid`, the strong lock lasts milliseconds. Then `validate constraint` reads the table with a weaker lock, and everybody can work.

It doesn't mean that old rows are free for ever. If a row breaks a check or a not-null rule and I change another column of it, the new version is checked and the update fails. A foreign key is more patient: it's tested again only when its own column changes.

And the planner doesn't trust the rule until it's validated. If I forget the second step, I have a rule that's true for new data only, and nobody can say what the old data looks like.

### Q5. What is wrong with this migration?

```sql
begin;
alter table bookings add column clinic_id bigint;
update bookings b set clinic_id = r.clinic_id
from rooms r where r.id = b.room_id;
alter table bookings alter column clinic_id set not null;
create index on bookings (clinic_id);
commit;
```

Each line is correct, and together they close the table. The first `alter` takes the strongest lock, and in Postgres a lock is kept until `commit`. So during the update, the scan for `not null` and the index build, nobody can read a booking. On a big table that's many minutes.

There's a hole too: if a booking has no room, `clinic_id` stays null, `set not null` fails, and everything is rolled back after all that time.

And the old code, still running, inserts bookings without a clinic. After the commit, these fail.

I'd split it: add the column with a `lock_timeout`, deploy code that writes it, fill in batches, count the nulls and decide about them, add the constraint as `not valid`, validate it, and build the index concurrently.

### Q6. How does CREATE INDEX CONCURRENTLY work, and what can go wrong?

It takes a lock that allows reads and writes. First it registers the index, so that new writes know about it. Then it reads the table twice: once to build, and once to add what changed in the meantime. Between the phases it waits for older transactions.

So it takes longer, and it can wait for hours if someone has a transaction open that wrote to the table, or an old snapshot from a long report.

If it fails or is cancelled, an invalid index stays behind. Queries ignore it, but inserts may still have to maintain it. A unique one may even refuse duplicates. I check `pg_index` for `indisvalid = false`, then drop it or use `reindex index concurrently`.

It can't run in a transaction block, so in a migration tool it needs a file of its own. For the build I switch `lock_timeout` off, because its waiting doesn't block reads or writes.

### Q7. How do you backfill 500 million rows without hurting production?

In small batches by primary key, 5,000 or so, with a commit after each. The job remembers the last id, and only touches rows where the value is still missing, so I can stop and restart it.

One large update would lock every row that it has changed until the end. In a test with two million rows, a customer's update waited 23 seconds behind it. With batches it was a quarter of a second.

Then I watch three things. Replication lag, because each changed row goes to the log. Dead rows, because each update leaves an old version, and the table can double if vacuum doesn't keep up. And the latency of the API. If one goes up, the job sleeps longer.

It's a script with a progress number, not a migration, since it may run for days.

Before all that I ask if we need it. Sometimes the code can calculate the value when it's missing, and we fill only the rows of the last year.

### Q8. A primary key of type int will run out in four months. What is your plan?

An `int` ends at 2,147,483,647. Changing the type directly rewrites the table and its indexes behind the strongest lock, so on a big table that's hours of downtime.

I'd do it beside the running table. Add a `bigint` column. A trigger copies the id into it for each new or changed row. Fill the old rows in batches. Make the column required with `not valid` and `validate`, and build a unique index concurrently. Then one short transaction swaps the names and makes the new index the primary key.

The same must happen to every column in other tables that refers to it, and that's usually the larger part.

I'd also check the clients. An app that reads the id as a 32-bit number breaks on the first large one, and old app versions stay for years.

Four months is comfortable for the database and short for the apps. So I'd start with those.

### Q9. How do you remove a column safely?

In two releases, with a pause between them. First the code stops using it, reading and writing. An ORM names every mapped column in its queries, so the attribute must leave the model, or the old servers fail the moment the column is gone.

If the column is required and has no default, I drop the `not null` before that release. If not, inserts from the new code fail.

Then I wait until no server runs the old version, and until I'm sure that I won't go back. Other readers matter as well: reports, exports, the pipeline to the warehouse. A search in our repository doesn't find them, so I ask, and I look at `pg_stat_statements` for queries that name the column.

`drop column` itself is fast. It only hides the column, and the space comes back slowly, when rows are rewritten. Before I drop something that can't be calculated again, I store a copy of it.

### Q10. Which settings would you give the role that runs migrations?

`lock_timeout` of about two seconds, so that a waiting change can't hold up the site. That's the most important one, and I'd set it for the role, not only in a script that someone can forget.

`statement_timeout` depends on the step. For fast changes a minute is generous, and it catches the surprise when a statement scans or rewrites. For a validation or a concurrent index I switch it off on purpose, in that file, so that a reviewer sees it.

I'd use a direct connection and not one through a pooler in transaction mode, because settings made with `set` would land on someone else's session.

It's also a separate role: it may change tables, and the application's role may not. Then a bug or an injection in the API can't drop a column. And the owner of all tables is one role, or the next migration fails because someone created a table by hand.

### Q11. It's the middle of a release. The migration is through, and the new code has a serious bug. What do you do?

I roll the code back and leave the schema. That works if we kept one rule: every migration must be compatible with the version before it. An extra optional column doesn't disturb the old code.

I wouldn't run the migration backwards. A downgrade that drops the new column also drops what users have written into it in the last ten minutes. And it takes another strong lock, in the middle of an incident.

If the migration wasn't compatible, say it renamed a column, then going back isn't possible with a redeploy. I'd make a quick forward fix: rename it back if nothing else depends on the new name, or add the old name again as a second column.

Afterwards I'd ask why it got through the review. A check in CI that runs the **old** version's tests against the new schema finds exactly this.

### Q12. How do you make safe schema changes a habit in a team with 30 developers?

Not with a wiki page. I'd put the rules where nobody can miss them.

A linter in CI, such as Squawk, reads the SQL of each migration and stops the known mistakes: an index without `concurrently`, `set not null` on an existing table, a type change, a rename. It must be possible to overrule it with a comment that gives the reason, because on a table with 200 rows all of these are fine.

The runner sets the timeouts and retries. Developers don't have to think of it.

Size matters more than the kind of statement, so the pull request shows how many rows and what activity each touched table has in production. For the ten biggest tables, a second person who knows them reviews.

And someone owns the end of each change. Half-finished ones are the real cost: three columns for one fact, and nobody knows which is right. So the ticket for removing the old column is created on the first day, with a date and a name.

## Problem solving

### Problem 1: From int to bigint, live

A delivery company stores each scan of a parcel in `scans`. The id is an `int`, at 1.9 billion now, with 2 million new rows a day. How many days are left? Write the steps for the move, so that writes stop for less than a second.

#### Solution

2,147,483,647 minus 1.9 billion is about 247 million. At 2 million a day, that's roughly **four months**.

First, a second column that fills itself for new rows:

```sql
alter table scans add column id_new bigint;

create function scans_copy_id() returns trigger
language plpgsql as $$
begin
  new.id_new := new.id;
  return new;
end $$;

create trigger scans_copy_id
before insert or update on scans
for each row execute function scans_copy_id();
```

Then the old rows in batches, as shown above. Once no null is left, each of these in its own transaction:

```sql
alter table scans
add constraint scans_id_new_nn
  not null id_new not valid;

alter table scans
validate constraint scans_id_new_nn;

create unique index concurrently scans_id_new_key
on scans (id_new);
```

And the swap, in one transaction:

```sql
begin;
set local lock_timeout = '2s';
lock table scans in access exclusive mode;
drop trigger scans_copy_id on scans;
alter table scans drop constraint scans_pkey;
alter table scans alter column id drop identity;
alter table scans rename column id to id_old;
alter table scans rename column id_new to id;
alter table scans alter column id_old drop not null;
alter table scans add constraint scans_pkey
  primary key using index scans_id_new_key;
alter table scans alter column id
  add generated always as identity;
select setval(pg_get_serial_sequence('scans', 'id'),
  (select max(id) from scans));
commit;
```

On a test table with 500,000 rows, no statement in the swap took more than 5 ms. It works because everything slow happened before: the index exists, and the column is known to be not null.

The new type has a price for open connections: a prepared query on `id` failed after my swap with `cached plan must not change result type`. Restart the servers one by one. And if `id` is a `serial`, you drop its default in place of the identity.

What the exercise leaves out: columns in other tables that refer to `scans.id` need the same treatment **before** the swap, and foreign keys to the old primary key must be dropped and added again as `not valid`. Remove `id_old` and the trigger's function some weeks later. And check the couriers' app: an id above 2,147,483,647 doesn't fit in a Kotlin `Int`.

### Problem 2: Put the release in order

A school app stores a parent's name in `full_name`. You need `first_name` and `last_name`, both required. There are 3 million parents, old app versions still send `full_name`, and some names have one word or four. Which steps, in which order, and where can you still turn back?

#### Solution

| Step | What | Way back |
| --- | --- | --- |
| 1 | Add both columns, optional | Redeploy |
| 2 | Code writes all three, API accepts both forms | Redeploy |
| 3 | Backfill in batches, list the unclear names | Redeploy |
| 4 | Constraints, `not valid`, then validate | Drop them |
| 5 | Code reads the new columns | Redeploy |
| 6 | Old API form ends, months later | Hard |
| 7 | Drop `full_name` | Backup only |

The real difficulty isn't the lock. Splitting a name is a guess, and "both required" is wrong for people with one name. I'd bring this back to the product team before step 1, and suggest that `last_name` stays optional.

If the rule stays, step 3 needs a person: names with one word or more than two go to a list, and are filled by asking the parent at the next login.

Step 2 must translate in both directions, as long as old apps read `full_name`. That's why the last two steps wait for app versions and not for servers.

## Recap

- Ask three things about each change: which lock, for how long, and does the running code survive it.
- Catalogue-only changes are fast at any size. Scans and rewrites grow with the table. A constant default is fast, a random one rewrites.
- A fast statement can wait for a lock, and everybody waits behind it. Set `lock_timeout`, retry after a pause.
- Constraints on big tables: `not valid`, then `validate`, in two transactions. Fill the data first, since updates of old rows are checked.
- Backfill in small batches with a commit each, only where the value is missing, and watch lag and table size.
- Concurrent indexes wait for old transactions and can leave an invalid index. `if not exists` hides it.
- Type changes can break prepared statements in open connections.
- Expand, then contract, in different releases. Roll back code, not data.
- Try the exact change on a copy with real size.
