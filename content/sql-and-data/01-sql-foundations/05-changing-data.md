---
title: Changing Data
summary: "Insert, update, delete, upsert and merge on real rows: what each statement returns, where two users race, why a retry can do damage, and how to work safely on production."
level: core
tags: [sql, insert, update, upsert, merge, returning, idempotency, postgres]
checked: 2026-12-30
---

## Overview

All prices go up by 10%. The connection drops while the statement runs:

```text
shop=> update products
shop->   set price_cents = round(price_cents * 1.1);
server closed the connection unexpectedly
        This probably means the server terminated abnormally
        before or while processing the request.
The connection to the server was lost. Attempting reset: Succeeded.
```

So it failed. The client has connected again, so arrow up, enter: `UPDATE 6`. The rain jacket cost 129.00 euros before. Now it costs 156.09, which is 21% more.

The first run had worked. The server received the statement, changed six rows and saved them, and only the **answer** got lost. After an error like this you can't know whether the change happened. You have to look, or write the statement so that running it twice does no harm.

Four statements change rows: `insert`, `update`, `delete` and `merge`. Behind `session.add()` and `session.commit()` an ORM writes the first three for you, mostly one row at a time by its id. Written by hand, one statement can change a million rows, and there is no undo after the commit.

Interviewers ask about the **upsert** ("insert, or update if it exists") and the race that it solves. Senior candidates get the operational side: how do you change 50 million rows, and what do you do before you press enter on production?

## How it works under the hood

### insert, and what comes back

The examples run on Postgres 18 and use a small extra table with the number of pieces on the shelf:

```sql
create table stock (
  product_id bigint primary key references products (id),
  on_hand int not null check (on_hand >= 0),
  updated_at timestamptz not null default now()
);

insert into stock (product_id, on_hand)
values (1, 12), (2, 40), (4, 7)
returning product_id, on_hand;
```

```text
 product_id | on_hand
------------+---------
          1 |      12
          2 |      40
          4 |       7
```

Name the columns, always. Without the list, the values go in by position, and the next added column breaks the statement or, worse, shifts values.

`returning` gives back rows of the change itself: generated ids, defaults, calculated values. It saves a second query and can't see somebody else's row by mistake. The values can also come from a query: `insert into ... select ...`.

A number from a sequence is used up even if the insert fails or is rolled back. Gaps in ids are normal and don't mean that a row was deleted.

### update reads old values, writes new ones

Everything on the right side of `set` sees the row as it was **before** the statement. So `set a = b, b = a` swaps two columns. Since version 18 `returning` can show both sides:

```sql
begin;
update products
set price_cents = round(price_cents * 1.1)
where category = 'clothing'
returning id, old.price_cents as before,
  new.price_cents as after;
rollback;
```

```text
 id | before | after
----+--------+-------
  1 |  12900 | 14190
  2 |   1500 |  1650
```

To take the new value from another table, add `from`. This is a join, so ask the question from the Joins topic: can one row match twice? Here a supplier's list has the gas stove two times:

```sql
create table new_prices (product_id bigint, cents int);
insert into new_prices values (4, 5200), (4, 5900), (5, 3600);

begin;
update products p
set price_cents = n.cents
from new_prices n
where n.product_id = p.id
returning p.id, new.price_cents as after;
rollback;
```

```text
 id | after
----+-------
  4 |  5200
  5 |  3600
```

The stove got one of the two prices. There was no error and no warning, and which one it is isn't defined. Check the source for repeats first, or use `merge`, which refuses.

### delete, and what holds a row back

`delete from orders where ...` removes rows. `using` joins another table for the condition, like `from` in an update. A foreign key stops you if something still points to the row:

```sql
delete from products
where id = 5;
```

```text
ERROR:  update or delete on table "products" violates foreign key
  constraint "order_items_product_id_fkey" on table "order_items"
DETAIL:  Key (id)=(5) is still referenced from table "order_items".
```

That is protection, not an obstacle. With `on delete cascade` the children go too, however many there are.

`truncate` empties a whole table at once and is much faster, since it doesn't touch single rows. It locks out even readers until the transaction ends.

### The race between looking and writing

"If the product has a stock row, add to it, otherwise create it." In application code that's a `select` and then an `insert` or an `update`. Two requests at the same moment:

```mermaid
sequenceDiagram
  participant A as Request A
  participant D as Database
  participant B as Request B
  A->>D: select row 5
  D-->>A: nothing
  B->>D: select row 5
  D-->>B: nothing
  A->>D: insert row 5
  D-->>A: ok
  B->>D: insert row 5
  D-->>B: duplicate key error
```

Putting both steps into one statement, `insert ... select ... where not exists (...)`, doesn't close the gap. In a test with two sessions, the second one waited for the first to commit and then failed with `duplicate key value violates unique constraint "stock_pkey"`. Under the default isolation level, the check can't see a row that isn't committed yet.

And the error is the lucky case. Without a unique constraint there are two rows, and nobody is told.

### on conflict: the atomic upsert

```sql
insert into stock (product_id, on_hand)
values (4, 5), (5, 20)
on conflict (product_id) do update
set on_hand = stock.on_hand + excluded.on_hand,
  updated_at = now()
returning product_id, old.on_hand as before,
  new.on_hand as after;
```

```text
 product_id | before | after
------------+--------+-------
          4 |      7 |    12
          5 | (null) |    20
```

`excluded` is the row that couldn't be inserted. `stock.on_hand` is the one in the table. A null in `before` says that the row is new.

The unique index does the work. It makes the second request wait for the first, and then update what is there. That is why `on conflict (product_id)` needs a unique constraint or index on exactly these columns.

Three details that come up in interviews:

- `do nothing returning id` returns **no row** when there was a conflict. To get the existing id you need a second `select`. Since version 19 there is `on conflict (...) do select returning ...` for this.
- With `do update`, the same key twice **in one statement** is an error. Reduce the input to one row per key first.
- An upsert can write old news over new. If messages may arrive in the wrong order, add `where excluded.updated_at > stock.updated_at`.

### merge: one statement, several cases

`merge` compares a target with a source and says what to do for each case. It's part of the SQL standard, came to Postgres in version 15, and also exists in SQL Server, Oracle and most warehouses:

```sql
begin;
merge into stock s
using (values (1, 10), (2, 0), (3, 4)) as c (product_id, n)
on s.product_id = c.product_id
when matched and c.n = 0 then
  delete
when matched then
  update set on_hand = c.n, updated_at = now()
when not matched then
  insert (product_id, on_hand) values (c.product_id, c.n)
returning merge_action(), c.product_id, c.n;
rollback;
```

```text
 merge_action | product_id | n
--------------+------------+----
 UPDATE       |          1 | 10
 DELETE       |          2 |  0
 INSERT       |          3 |  4
```

Under concurrency, `merge` gives **less** than `on conflict`. Two sessions that both see "not matched" both insert, and one gets a unique violation. So: `on conflict` for single rows from many requests, `merge` for a batch job that is the only writer.

## Code examples

### Make the retry harmless

Back to the price rise. `price * 1.1` depends on what is there, so each run changes the result. Two ways to make it safe:

```sql
create table price_change (
  product_id bigint primary key,
  new_cents int not null
);

insert into price_change
select id, round(price_cents * 1.1)
from products;

update products p
set price_cents = c.new_cents
from price_change c
where c.product_id = p.id
  and p.price_cents is distinct from c.new_cents;
```

```text
CREATE TABLE
INSERT 0 6
UPDATE 6
```

The targets are calculated once and stored, and the update writes **absolute** values. A second run changes 0 rows. As a bonus you can review the table before you apply it.

The other way is a key for the operation. For money, a payment gets an id from the client, the column is unique, and the repeated insert runs into `on conflict do nothing`. A statement or request that may run twice with the same result is called **idempotent**.

### Take the last one only if it's there

Two people press Buy at the same moment. The check for enough stock belongs in the same statement as the change:

```sql
update stock
set on_hand = on_hand - 1
where product_id = 5
  and on_hand >= 1
returning on_hand;
```

```text
 on_hand
---------
      19
```

One row back means that you got it. No row means that it was sold out. In a test with two sessions and one piece left, the second session waited for the first, looked at the row again and changed nothing.

### Move rows in one step

A `with` clause may contain changes. This moves old events to an archive without a moment in which they are in both tables or in none:

```sql
create table events_archive (like events);

with moved as (
  delete from events
  where occurred_at < '2026-04-28 18:00+00'
  returning *
)
insert into events_archive
select * from moved;
```

```text
CREATE TABLE
INSERT 0 4
```

All parts of such a statement see the data as it was at the start. A second part can't see what the first one changed in the table, only what it hands over with `returning`.

### Many rows: small bites

One `delete` of 50 million rows holds its locks until the end, writes all changes to the log, keeps replicas busy, and if it fails after an hour, everything was for nothing. Do it in pieces, each in its own transaction, and repeat until it says 0:

```sql
with batch as (
  select id
  from events
  where occurred_at < '2026-05-01'
  order by id
  limit 3
)
delete from events e
using batch b
where e.id = b.id;
```

```text
DELETE 3
```

In real life the limit is a few thousand, with a short pause between the rounds. The condition needs an index, or each round searches the table again.

> [!SENIOR]
> Say what tells you to slow down: check the delay of the replicas between two batches, and pause when it grows. And if you delete old data every month, partitions are the better design, since dropping one is almost free.

For **loading** many rows, `copy` beats any `insert`. With `insert`, send many rows per statement. A single statement can carry at most 65,535 bound parameters.

### Before you press enter on production

```sql
begin;
set local statement_timeout = '30s';
set local lock_timeout = '2s';

update orders
set status = 'cancelled'
where status = 'new'
  and placed_at < '2026-05-15'
returning id, old.status as before, new.status as after;

-- expected 1 row: commit. Anything else: rollback.
commit;
```

```text
BEGIN
SET
SET
 id  | before |   after
-----+--------+-----------
 110 | new    | cancelled

UPDATE 1
COMMIT
```

The order of work:

1. Write the `where` as a `select` first, and note the count.
2. Open a transaction, set timeouts, run the change.
3. Compare the number in the answer with the note.
4. Commit or roll back at once. An open transaction holds locks while you think.
5. Save the old values, with `returning` or a copy of the rows, before a change that you couldn't calculate back.

## Pitfalls and interview traps

> [!TRAP]
> **"The connection broke, so it didn't happen."** The commit may have worked and only the answer got lost. Check, or make the statement safe to repeat.

> [!TRAP]
> **`update ... from` with two matches.** One of the two values is written, without an error. Make the source unique per key.

> [!TRAP]
> **Select first, insert if missing.** Two requests pass the check together. Only a unique constraint decides, and `on conflict` uses it.

> [!TRAP]
> **An upsert that adds isn't repeatable.** `on_hand + excluded.on_hand` counts a repeated message twice. Setting a value is safe to repeat, adding needs a key for the message.

> [!TRAP]
> **`when not matched by source then delete`.** With this branch of `merge` (since Postgres 17), everything that is missing in the source gets deleted. If the file is half empty today, so is your table tomorrow. Check the row count of the source first.

## Interview questions

### Q1. What is an upsert, and why isn't "select, then insert or update" enough?

An upsert inserts a row or, if one with that key exists, updates it, as one atomic statement. In Postgres it's `insert ... on conflict (key) do update`.

With two steps there's a gap between looking and writing. Two requests both find nothing and both insert. With a unique constraint one gets an error, without it there are two rows.

`on conflict` lets the unique index decide. The second request waits until the first has committed, then runs its update on the row that's there now. A unique constraint or index on exactly those columns is required, because that is what detects the conflict.

MySQL has `on duplicate key update`, which reacts to **any** unique key of the table, so with two unique columns it can update a row that I didn't mean. In Postgres I name the key.

### Q2. A script failed with a network error in the middle of an update. Do you run it again?

Not before I know what it does the second time. The error tells me that I got no answer. It doesn't tell me whether the server committed.

If the statement sets a fixed value, such as `status = 'closed'`, I can repeat it. If it changes a value relative to itself, such as `price * 1.1` or `balance - 50`, a second run doubles the effect. Then I look at the data first: a few rows I know, or an `updated_at`.

For scripts I plan for it. I calculate the target values into a table and then set them, or I record finished batches in the same transaction as the change. For API calls that move money, the client sends a unique key, and a repeated request finds the earlier result.

The same thinking covers job queues, since most of them deliver a message at least once.

### Q3. What is wrong with this statement?

```sql
update employees e
set office_id = m.office_id
from moves m
where m.employee_id = e.id;
```

The table `moves` holds every office move of every employee.

An employee with three moves matches three rows. Postgres updates the employee once, with one of the three offices, and doesn't say which. There's no error. In a test where everybody moved once, it works.

I'd reduce the source to one row per employee first: `from (select distinct on (employee_id) employee_id, office_id from moves order by employee_id, moved_at desc, id desc) m`. Now it's the newest move, by a rule that I can read.

`merge` would have refused with an error when a row matches twice, which is one reason to like it for batch updates.

I'd also add `and e.office_id is distinct from m.office_id`. Rows that don't change aren't written again, and the number of changed rows then means something.

### Q4. on conflict or merge: when do you use which?

`insert ... on conflict` is for "this row should exist with these values", from many requests at the same time. Postgres guarantees that each row is either inserted or updated, also when two sessions compete for the same key.

`merge` is for comparing two sets: a file or staging table against a target, with different actions, for example update if changed, insert if new, delete if a flag says so. It's in the SQL standard and works in SQL Server, Oracle and the big warehouses with small differences.

The point many people miss is concurrency. In Postgres two `merge` statements can both decide "not matched" and both insert, and one fails with a unique violation. So for web traffic I use `on conflict`, and for a nightly job with one writer I use `merge`.

Both `do update` and `merge` fail if the source has the same key twice, so removing duplicates from the input comes first in either case.

### Q5. What does returning give you, and where is it useful?

It returns columns of the rows that were just inserted, updated, deleted or merged. So one round trip does the change and tells me the result.

I use it for generated ids and defaults after an insert. For "take the next job" I use `update ... returning`, so that finding and claiming is one step. For deletes it gives me the old rows, which I can put into an archive in the same statement.

Since Postgres 18 it can show `old` and `new` values next to each other. That's handy for audit logs, and in an upsert `old.id is null` tells me that the row was inserted.

One trap: `on conflict do nothing returning id` returns nothing when the row was already there. Code that reads the first row then crashes on the second call. In Postgres 19 `do select` returns the existing row. Before that, I select it in a second statement.

### Q6. Two customers buy the last item at the same time. How do you prevent a negative stock?

I put the check and the change in one statement: `update stock set on_hand = on_hand - 1 where product_id = 5 and on_hand >= 1`. If it changes one row, the item is theirs. If it changes none, it's sold out.

It works because the first update locks the row. The second waits, then looks at the condition again with the new value, 0, and matches nothing. That's the behaviour at read committed, the default in Postgres.

What fails is reading the number into the app, checking it there and writing back `on_hand = 0`. Both requests read 1.

As a second line of defence I add `check (on_hand >= 0)`, so no other code path can break the rule. If an order has several products, I update them in one transaction, always in the order of the product id, otherwise two orders can lock each other.

### Q7. You have to delete 200 million old rows from a busy table. How?

Not in one statement. That would hold locks for hours, fill the transaction log, slow down the replicas, and leave 200 million dead rows for the clean-up process at once. If it's stopped near the end, all work is lost.

I delete in batches of a few thousand by primary key or date, commit after each, and pause when replicas fall behind. I make sure the condition has an index, and that tables pointing to this one have an index on their foreign key column. Otherwise each deleted row causes a scan over there.

If most of the table goes, the reverse is faster: copy the rows to keep into a new table and swap, with a plan for the writes in between.

And if this comes back each month, I'd partition by month. Then deleting is dropping a partition, which takes a moment and leaves nothing to clean up.

### Q8. A delete of one customer takes 40 seconds. The primary key is used. Why?

I'd suspect foreign keys. For each deleted customer, the database checks every table that refers to it. Postgres creates an index for the primary key, but **not** for the referring column. If `orders.customer_id` has no index, that check reads the whole orders table.

`explain (analyze)` on the delete shows it, inside a transaction that I roll back: the time isn't in the scan but in the lines `Trigger for constraint ...`.

The fix is an index on the referring column, built with `create index concurrently` on a live system.

Other suspects are a cascade that deletes thousands of children, a trigger that somebody added, or simply waiting for a lock that another transaction holds. Then the plan is fast and the clock is slow, and `pg_stat_activity` shows the wait.

### Q9. What do you do before running an update by hand on production?

First I ask whether it has to be by hand. A reviewed script or a migration leaves a trace.

If yes, I write the condition as a `select` and look at the rows and the count. I tell a colleague and let them read the statement. I open a transaction, set a `lock_timeout` and a `statement_timeout`, run the update and compare the number of rows with my note. Only then do I commit. If the number is wrong, I roll back, and nothing happened.

I keep the old values: `returning` with the output saved, or a copy of the affected rows in a table. A backup exists, but restoring it for 300 wrong rows is hours of work.

And I don't leave the transaction open to go and ask somebody. It holds row locks, and the application starts to queue behind it.

### Q10. What is the difference between delete, truncate and drop?

`delete` removes the rows that match a condition, one by one. It fires triggers, checks foreign keys and leaves dead rows that are cleaned up later. It can run next to other work.

`truncate` empties the whole table by giving it fresh storage. It's fast at any size, has no `where`, and takes a lock that blocks even readers. If another table refers to it, it refuses unless both are truncated in one command. In Postgres it can be rolled back. In MySQL and Oracle it can't.

`drop` removes the table itself with its indexes and permissions.

For a test database I use `truncate`. For a daily reload of a report table I'd rather write the new data next to the old and swap in one short transaction, or delete and insert in one transaction, so that readers never see an empty table. For one customer's data it's `delete`.

### Q11. Your upsert processes events from a queue. Sometimes an old value comes back. What happened?

The queue delivered messages out of order, or one was retried later. The upsert writes whatever arrives last, and that isn't always the newest.

Each event needs a version or a time from the source. Then the update gets a condition: `on conflict (id) do update set ... where excluded.version > t.version`. An older event finds the row, fails the condition and changes nothing.

A few points decide whether this is right. The time must come from the system that made the change, not from the moment of arrival. If two changes can have the same time, a counter is better. And a delete needs a trace: if the row is really gone, a late event creates it again. So I keep a "deleted" mark for some days.

With that condition the job can also be repeated safely, because it sets values and doesn't add to them. I'd count the skipped events, since a sudden rise means that something upstream is stuck.

### Q12. A nightly job loads 2 million rows with an ORM and takes three hours. What do you change?

I look at what it sends. Often it's one `insert` or `select` plus `update` per row: 2 million round trips. At 1 ms each that's more than half an hour of waiting on the network alone, and a commit per row makes it worse.

First step: batches of a few thousand rows per statement and a commit per batch. The better step for this size: `copy` the file into a staging table, then one `insert ... select ... on conflict do update` from staging into the target, with one row per key. The staging table has text columns and no constraints, so bad rows can be found and reported with a query.

Then I look at the target: each index costs work on every row, and triggers run for every row. I update only rows that really changed, with an `is distinct from` condition.

I'd make it restartable, with a batch id and a record of what's done. A job of ten minutes that can be repeated is better than a job of five that can't.

## Problem solving

### Problem 1: A stock count arrives as a file

The warehouse counts everything on Sunday and sends a file. Bring the numbers into `stock`: new products are added, changed numbers updated, unchanged rows left alone. A product that isn't in the file keeps its row. The file has a product twice, with two times of counting. The later count is right.

```sql
create table count_file (
  product_id bigint, counted int, counted_at timestamptz
);
insert into count_file values
  (1, 12, '2026-05-03 09:00+00'),
  (2, 38, '2026-05-03 09:05+00'),
  (2, 36, '2026-05-03 11:40+00'),
  (6, 90, '2026-05-03 09:20+00');
```

#### Solution

First try it with the raw file, to see what the database says:

```sql
insert into stock (product_id, on_hand)
select product_id, counted
from count_file
on conflict (product_id) do update
set on_hand = excluded.on_hand;
```

```text
ERROR:  ON CONFLICT DO UPDATE command cannot affect row a second time
HINT:  Ensure that no rows proposed for insertion within the same
  command have duplicate constrained values.
```

Good: it refuses to guess. Keep the newest line per product, and skip rows that wouldn't change:

```sql
insert into stock (product_id, on_hand, updated_at)
select distinct on (product_id)
  product_id, counted, counted_at
from count_file
order by product_id, counted_at desc
on conflict (product_id) do update
set on_hand = excluded.on_hand,
  updated_at = excluded.updated_at
where stock.on_hand is distinct from excluded.on_hand
returning product_id, old.on_hand as before,
  new.on_hand as after;
```

```text
 product_id | before | after
------------+--------+-------
          2 |     40 |    36
          6 | (null) |    90
```

Product 1 had 12 before and after, so it isn't in the list. A second run returns no rows at all.

Ask one question back: goods were sold between the count at 11:40 and the load in the evening. Setting the counted number would bring them back. Real systems store the count as a movement with its time, or stop sales for the count.

### Problem 2: Give each new customer a welcome voucher once

A job runs every five minutes and may run twice at the same time. Each customer must get exactly one voucher.

#### Solution

Let the table hold the rule, then the job can be simple:

```sql
create table vouchers (
  customer_id bigint not null references customers (id),
  kind text not null,
  created_at timestamptz not null default now(),
  primary key (customer_id, kind)
);

insert into vouchers (customer_id, kind)
select c.id, 'welcome'
from customers c
where c.created_at >= '2026-04-01'
on conflict (customer_id, kind) do nothing
returning customer_id;
```

```text
 customer_id
-------------
           7
           8
```

Whoever inserts the row gets it back in `returning`, and only that run sends the mail. A second run at the same moment waits, finds the conflict and gets no row.

One hole is left. If the job stops between the commit and the mail, the voucher exists and no mail went out. So store the sending as a state as well: a column `mailed_at` that is null at first, and a second step that sends for all rows where it's null. Two runs of that step can overlap too, so each claims its rows with `for update skip locked`. If a crash happens there, a mail may go out twice, which is better than never.

## Recap

- After a lost connection you don't know whether the change happened. Write absolute values, or use a key per operation.
- `returning` gives back the changed rows. Since Postgres 18 with `old` and `new`.
- `update ... from` is a join. Two matches write one of the values, silently.
- Select-then-insert has a race. A unique constraint plus `on conflict` closes it.
- `on conflict` for concurrent requests, `merge` for batches with one writer.
- Put the check in the same statement as the change: `where on_hand >= 1`.
- Large changes go in small batches with a commit each. `copy` for loading.
- On production: select first, transaction, timeouts, compare the count, commit at once, keep the old values.
