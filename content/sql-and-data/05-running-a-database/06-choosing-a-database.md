---
title: Choosing a Database
summary: "Which kind of database fits which question, what one Postgres can carry when you measure it, what a second store really costs, and how to defend a boring choice."
level: senior
tags: [architecture, postgres, mysql, sqlite, nosql, trade-offs]
checked: 2026-12-30
---

## Overview

A proposal for the new order service of a shop says: "We need a document database, because of the scale. We expect three million orders a year." The diagram is nice, and people nod. Then someone divides:

```text
3,000,000 orders / 31,536,000 seconds = 0.1 per second
one evening, 50 times the average     = 5 per second
```

One order every ten seconds. So she tries it: Postgres 18 in a container with 512 MB of memory, three million orders already in it, and eight clients that each write an order with two items, one transaction after the other. All eight together do about **6,300 a second**.

That doesn't prove that Postgres is right for them. It proves that the word "scale" was doing the work of a number.

Choosing a database means matching three things: the questions your application asks, the promises it needs about its data, and the people who'll run it at night. There are about nine kinds of database, and each is built to be very good at one sort of question. The price is always something else that it does badly.

Interviewers ask "SQL or NoSQL?", "why not MongoDB?", "when does Postgres stop being enough?". They listen for numbers, for what you give up, and for whether you'd live with the choice.

## How it works under the hood

### Four questions before any product

1. **What are the five most frequent reads and writes?** Write them as sentences: "the 20 newest orders of one customer". A store that can't do these cheaply is out.
2. **How much, really?** Rows a day, writes a second at the peak, size after three years. Multiply the average by a peak factor, and then by ten for growth.
3. **What must be true together?** "The stock goes down and the order exists, or neither." If changes to several things belong together, you want transactions over all of them.
4. **Who runs it?** Backups, upgrades, a full disk on Sunday. A store that nobody in the team can repair is a risk with a date.

The second question ends many debates. The third one ends most of the rest.

### What one Postgres can do

| Need | In Postgres | Look elsewhere when |
| --- | --- | --- |
| Flexible documents | `jsonb` with an index | Nearly all data is like that |
| Text search | `tsvector`, `pg_trgm` | Typing errors, facets, ranking matter |
| Queue | `for update skip locked` | Many readers, replay of old messages |
| Similar meaning | Extension `pgvector` | A measured limit remains |
| Time series | Partitions, BRIN index | Very high write rates, rollups |
| Trees and paths | Recursive query | Paths of unknown length are the product |

A test on half a million profiles in `jsonb`: one GIN index, a search for a sport and a tag, 100 rows found with 139 pages read, in under a millisecond. "Postgres can't do JSON" is no reason, then. The argument for a specialised store has to come from the third column.

What it does badly: scanning billions of rows for a report (that's the job of column stores, in the section on warehouses), and writing more than one machine can take. Then it's time for the Partitioning and Sharding topic in this section.

### The relational family isn't one database

The same SQL behaves differently. I ran these on Postgres 18.7 and MySQL 8.4 with default settings:

| | Postgres | MySQL |
| --- | --- | --- |
| `ana@...` and `Ana@...` in a unique column | Two rows | Duplicate |
| Get the new id back | `returning` | No `returning` |
| `create table` in a transaction, then `rollback` | Undone | Kept, and earlier rows too |
| `'a'` and `'b'` with two bars between | `ab` | `0` |
| Default isolation | Read committed | Repeatable read |

The third line matters most in daily work. In Postgres, a migration that fails halfway is undone as a whole. In MySQL, each schema change commits at once, together with everything before it.

MySQL also stores the rows inside the primary key's tree, so reads by primary key are very direct, and random keys hurt more. Both are excellent choices. If your team has run MySQL for ten years, that experience is worth more than any line in this table.

**SQL Server** and **Oracle** are strong commercial products, and you usually meet them because the company already has them. In SQL Server on your own machine, readers and writers block each other by default, until you switch on `READ_COMMITTED_SNAPSHOT`.

**SQLite** is a library, and the database is a file. No server, no network. It's right for apps, tools, tests and small services on one machine. Three defaults to know, all tried: a column `quantity int` accepted the text `'two'` (unless the table is `strict`), foreign keys aren't checked until you switch them on, and there's one writer at a time. A second one gets `database is locked`.

### Seven other kinds

**Key-value** (Redis, Valkey, DynamoDB). You give a key and get a value, very fast, at any size. Sessions, carts, counters, limits. You can't ask "which carts contain a tent?" without having built an index for it. Redis and Valkey keep data in memory, and a failover can lose the last writes. DynamoDB is durable and spreads over machines, if your keys spread.

**Document** (MongoDB, Firestore). One object with everything inside, read and written as a whole. Good when the object **is** the unit: a form, a product with 40 different attributes, a game state. Data that's shared between documents is copied into each, and then your code keeps the copies equal. The statement "MongoDB has no transactions" is old: it has had them over several documents since version 4.0.

**Wide-column** (Cassandra, ScyllaDB). Tables spread over many equal servers by a partition key, with no single leader. Writes go on when a server or a data centre is lost. You design one table per question. Copies can differ for a moment, and each query says how many of them must agree: more is safer and slower. It's built for constant heavy writing, such as messages or sensor data, and rarely right for less.

**Search engine** (Elasticsearch, OpenSearch). An index from words to documents, with ranking, typing errors and facets ("23 tents, 8 stoves"). It's a copy of your data and a poor place for the original. By default, a new document shows up in searches after about a second, not at once.

**Time series** (TimescaleDB as a Postgres extension, InfluxDB, Prometheus for metrics). Compressed by time, with old data rolled up or dropped by rule.

**Graph** (Neo4j). Follows relations of unknown length: "who is connected to this account within four steps?". For two or three fixed steps, joins do it. Postgres 19 doesn't have graph queries, although many articles about its beta say it does.

**Vector** stores find the nearest meaning. Whether you need one beside Postgres is in the vector database topic of the AI Engineering track.

### The second database costs more than its bill

```mermaid
flowchart TD
  A["App"] --> P["Postgres: the truth"]
  P -->|"outbox or change log"| W["Worker"]
  W --> S["Search index: a copy"]
  A -->|"search words"| S
```

Suppose you add a search engine. From that day:

- Each product exists twice, and the two disagree for seconds, or after a failed worker for days. Someone has to build the sync, the comparison and the rebuild.
- There are two backups, two upgrades, two sets of access rights, two things that wake people.
- A deleted customer has to be deleted twice.
- Each new colleague learns both.

It's often worth it. Compare honestly: better search, minus all of this. The Storage topic in the System Design track has the rule that keeps you safe: for every fact one owner, and all others are copies that can be rebuilt.

### Managed, compatible, and who owns it

"Postgres" in December 2026 can mean several things. **Plain and managed**: Amazon RDS, Google Cloud SQL. **Postgres on other storage**: Aurora, AlloyDB, Neon, with quick replicas or branches. **Speaks Postgres, is something else**: Aurora DSQL can run in several Regions at once, and a commit can fail with a conflict, so each write path needs retry code. It has other limits too: in December 2026, no temporary tables and at most 3,000 changed rows in a transaction. Ask which of the three it is, and test your migrations on it.

Look at the licence and the owner as well. MongoDB's SSPL allows normal use but isn't an open source licence. Redis changed away from open source in 2024 and added the AGPL in 2025, and the fork **Valkey** stayed with a BSD licence. Elasticsearch did the same in 2021 and 2024, and its fork is **OpenSearch**. Neon belongs to Databricks since 2025. None of that decides a choice alone. But a core store often stays for ten years, so know whom you depend on.

## In practice

### Measure before the meeting

The test in the opening takes twenty minutes. `pgbench` comes with Postgres and runs any script:

```sql
-- order.bench
\set c random(1, 200000)
begin;
insert into orders (customer_id)
values (:c)
returning id \gset
insert into order_items
values
  (:id, 1, 1, 12900),
  (:id, 2, 2, 1500);
commit;
```

```bash
pgbench -n -c 8 -j 2 -T 20 -f order.bench shop
```

```text
latency average = 1.272 ms
number of failed transactions: 0 (0.000%)
tps = 6289.836288 (without initial connection time)
```

Reading the newest 20 orders of a random customer gave 9,600 a second in the same container. The database had 580 MB with its three million orders.

Be honest about such numbers. This is a small machine that other jobs were using too, with simple rows, no other tables, and data that nearly fits in memory. Your real transactions touch more. So don't say "Postgres does 6,300". Say "we need 5, a toy setup does a thousand times that, so throughput isn't our question".

### Search without a search engine

For a few thousand products, this may be all you need. The `products` table here also has a `description`:

```sql
alter table products
  add column search tsvector
  generated always as (
    setweight(to_tsvector('english', name), 'A')
    || setweight(
      to_tsvector('english', description), 'B')
  ) stored;
create index on products using gin (search);

select id, name
from products,
  websearch_to_tsquery('english', 'hike') q
where search @@ q
order by ts_rank(search, q) desc, id;
```

```text
 id |    name
----+------------
  2 | Wool socks
  5 | Head torch
```

The word "hike" found "hiking boots" and "night hikes" in the descriptions. A name counts more than a description. For the typing error "jaket", this index finds nothing. The extension `pg_trgm` can compare by letters, and it put the rain jacket first. When people start to ask for synonyms, facets and tuned ranking, that's the measured reason for a search engine.

### A decision on one page

Write the choice down while everybody remembers why:

```text
Decision: orders in the existing Postgres
Numbers:  0.1 orders/s average, 5/s peak, 2 GB in 3 years
Needs:    order + stock + payment in one transaction
Rejected: document store. Fast enough, but reports
          and stock need joins, and nobody here runs one
Costs us: schema changes need care on a busy table
Again if: over 1,000 orders/s at peak, or p99 of
          checkout over 200 ms after tuning
Exit:     plain SQL, pg_dump, no special extensions
```

"Rejected", "Costs us" and "Again if" are the lines that make it honest. A decision without a disadvantage wasn't looked at from both sides.

## Pitfalls and interview traps

> [!TRAP]
> **"NoSQL because it scales."** Ask for the write rate. Then ask what is given up: joins, transactions over many rows, or questions that nobody planned.

> [!TRAP]
> **"No schema, so we're faster."** The schema moves into the code. After two years there are five shapes of a customer in the store, and every reader handles all five.

> [!TRAP]
> **The search index or cache as the only copy.** Both are built to be rebuilt. If you can't rebuild them, they've become a database without a backup.

> [!TRAP]
> **Choosing for the largest company you can think of.** Their stores solve problems of thousands of servers. Your problem is that five people must ship and sleep.

> [!TRAP]
> **"We can switch later, we use an ORM."** The ORM hides the syntax, not the behaviour: isolation, case, locking and migrations differ. The data itself has to be moved while people use it.

## Interview questions

### Q1. SQL or NoSQL for a new product?

I'd start with a relational database, usually Postgres, and need a reason to do something else.

A new product changes its questions every month. With tables I can ask new questions of old data, join it and add an index. In a key-value or document store, I have to know the questions first, because the keys are built for them.

It also gives me transactions and constraints, so the database refuses an order without a customer. And one server carries far more than a new product needs.

I'd choose differently if the access is simple, known and very large, such as device states by device id, or if each object is read and written as a whole. "NoSQL" is also not one thing. A key-value store, a document store and a search engine solve different problems, so I'd ask which one is meant.

### Q2. When does one Postgres server stop being enough?

I look at the resource that ends first, with numbers.

**Writes**: all writes go to one machine. When the largest reasonable server is at its limit after tuning, batching and removing unused indexes, I need to split the data. **Reads** end later, because replicas and caches help. **Reports** over billions of rows are the wrong shape for a row store, long before the server is full, and move to a column store. **Size** by itself isn't the limit, but at many terabytes a restore takes hours and maintenance gets slow.

Often it isn't the server at all but a missing index, too many connections or a table full of old events.

I don't give one magic number. I'd say: here is our peak, here is what a load test on our hardware gives, and here is the month in which the two lines meet.

### Q3. When would you choose MongoDB over Postgres?

When most of my data really is documents: each object is loaded and saved as a whole, the shapes differ a lot, and few questions go across objects. A form builder, or a catalogue in which every category has other attributes. It also has sharding built in, if I expect to need it, and developers who like working with objects can move fast.

I'd choose Postgres when objects refer to each other, when changes must be atomic over several of them, or when people will want reports with joins. For a flexible part inside such a system, a `jsonb` column with an index is usually enough.

What I wouldn't say is that MongoDB has no transactions, because it has had them for years, or that Postgres can't handle JSON. The question is which style is normal in this product and which is the exception.

One more check: the licence, SSPL, matters if we'd sell the database itself as a service.

### Q4. Why would you add a search engine such as Elasticsearch if Postgres has full-text search?

Because search as people know it is more than matching words. They expect typing errors to be forgiven, synonyms, suggestions while typing, counts per category, and a ranking that somebody can tune. Postgres does the simple part well: stems, weights and a fast index. The rest gets painful.

So for an internal list or a shop with some thousand products, I start with Postgres. When search is how customers find what they buy, and I can show failed searches in the logs, I add the engine.

Then I treat it as a copy. Postgres stays the owner, changes travel through an outbox and a worker, and I can rebuild the index at any time. The price and the stock shown on the results page may be a little old, so the product page and the checkout read from Postgres.

### Q5. What is wrong with this design?

```text
Food delivery, 2 cities, 400 orders a day, 4 developers
- MongoDB: menus and orders
- PostgreSQL: users and payments
- Redis: carts, sessions
- Elasticsearch: restaurant search
- Cassandra: courier positions
- Neo4j: recommendations
```

Six stores for 400 orders a day. That's one order every three or four minutes, and four people have to operate six systems.

Worse than the number are the borders. An order is in one database and its payment in another, so they can't change together. A crash in between leaves a paid order that doesn't exist, or the other way round.

I'd put everything into Postgres: menus with a `jsonb` column, orders and payments with a foreign key, restaurant search with its text search. Courier positions are the only frequent writes. If 50 couriers report every five seconds, that's ten writes a second, which is nothing. I'd keep only the latest position in the main table.

Redis I'd accept if there's a reason, for example rate limits. For the rest, I'd write down the number at which each one would be worth it.

### Q6. What are the differences between Postgres and MySQL that matter in practice?

In daily work, first the migrations. Postgres can run most schema changes in a transaction and undo them all. In MySQL each one commits by itself, so a failed migration can stop halfway.

Second, defaults. MySQL runs in repeatable read, Postgres in read committed. MySQL compares text without case by default, so `Ana` and `ana` are the same in a unique column.

Third, storage. MySQL keeps rows in the order of the primary key, which makes reads by that key quick and random keys costly. Postgres keeps rows in a heap and needs vacuum to clean up old versions.

Fourth, features: Postgres has more types and index kinds, `returning`, full joins, and extensions such as `pgvector` and PostGIS. MySQL has a long record of simple replication and very large sharded installations.

For a new project I'd take Postgres. I wouldn't move a healthy MySQL system for these reasons.

### Q7. Can SQLite be used on a server?

Yes, for the right shape of work. It's a library that reads and writes a file, so there's no network between code and data, and small reads are very fast. For an internal tool, a site that is mostly read, or one database file per customer, it's a serious choice.

The limits are clear. One writer at a time: in WAL mode readers go on, but a second writer waits or gets `database is locked`. So writes must be short, with a busy timeout, and I use `begin immediate` when I know that I'll write. And the file lives on one machine. Two API servers can't share it over a network drive safely, and if the disk dies, I need a copy that was streamed elsewhere.

I also switch on foreign keys and use `strict` tables, because the defaults are loose.

As soon as I need two servers for availability, I'd take Postgres.

### Q8. What do you check before you choose a "Postgres-compatible" database?

I ask what is really inside. Some are Postgres itself, managed. Some are Postgres with other storage below. Some only speak the protocol, and the engine is their own.

For the third kind, the details decide. Which extensions are there? Do foreign keys, sequences, temporary tables and `listen` work? Which isolation level? A system over several Regions may report a conflict at commit, and then my code must repeat the transaction. That's a change in every write path.

I'd run our real migrations and our test suite on it, and then the ten most frequent queries with our data. A list of supported features is no replacement for that.

Then the way out. If `pg_dump` and logical replication work, I can leave. If the price model has requests or I/O in it, I calculate it with our numbers, since one bad query would then show up on the bill.

### Q9. How do you keep a second store, such as a search index, in step with the main database?

First I don't write to both in the request. One of the two writes fails one day, and nobody notices.

The request writes to the main database only. In the same transaction it adds a row to an outbox table: "product 7 changed". A worker reads it and updates the index. If it fails, it tries again. The alternative is change data capture, which reads the database's own log.

The update must be safe to repeat and safe in the wrong order. So I send the current state with a version, and the index ignores an older version.

Then I plan for the day it's wrong anyway: a nightly comparison of counts and samples, a metric for the age of the oldest unsent change, and a full rebuild that I've tried. Deleting a customer goes the same way.

### Q10. A colleague says constraints and joins slow us down, so the application should check everything. What do you answer?

I'd ask what was measured. A foreign key check is a lookup by primary key, usually a small part of a write. If a bulk load suffers, I can deal with that load.

The application can't replace it, because it isn't alone. There's a second service, a script, an import, a person with a SQL console. And two requests at the same moment can both check "is this email free?" and both insert. Only a unique constraint in the database decides that correctly.

About joins: reading an order with its items by an index is a few page reads. The replacement is several round trips over the network, or copies that must be kept equal.

There are real cases for dropping them: data over several shards, or a very hot insert table with events. Then I'd do it for that table, write down why, and add a job that searches for broken references.

### Q11. (Senior) The team wants to move from Postgres to another database "to be ready for ten times the growth". How do you handle that?

I take the goal seriously and the solution as open. Ten times of what? I'd write down the write rate, the read rate and the size today, and multiply.

Then we test: a copy of production, ten times the load, on the largest server we'd pay for. We find what breaks first. My guess would be connections, two or three queries and one table that should have been partitioned. Those are weeks of work.

A migration is a year of work for a team, in which the product stands still, and all the behaviour we know changes. That only pays off if the test shows a wall that we can't move.

If it does, I'd move the part that hits the wall, not everything. Maybe the events go to another store, and the orders stay.

I'd bring the two plans to the table with costs and dates, so that it isn't a discussion about taste.

> [!SENIOR]
> Offer a trigger in place of a no: "when the peak passes 40 percent of what the load test showed, we start this project, and here's the graph". People accept "later, at this number" far more easily than "no".

### Q12. (Senior) You join a company and find seven kinds of databases. What do you do?

First nothing. I make a list: what is in each, who owns it, is it the original or a copy, when was the last restore tested, what does it cost, and who can repair it. That list is usually the first complete one.

Risk comes before beauty. An original without a tested backup, or a version that gets no security fixes, is this month's work.

Then I look for stores that hold little and are known by nobody, often a pilot of someone who left. Moving a small one into the main database is a good first project, because it shows the way, and one system fewer can wake somebody at night.

I'd leave the ones that earn their place. And I'd agree with the teams on a short rule: two or three standard stores that are supported, and for anything else a page with numbers and a named owner.

I'd call it done when every store has a reason, an owner and a tested restore.

## Problem solving

### Problem 1: Pick the store

For each case, name the store and the one fact that decided it.

1. Login sessions for 200,000 daily users. A lost session means logging in again.
2. A museum's catalogue: 80,000 objects, each kind with other attributes, search by artist and year.
3. 30,000 delivery vans that send a position every 2 seconds, kept for a year, read by van and hour.
4. A field app for inspectors who work without network for days.
5. Tickets for concerts with numbered seats. 20,000 people press "buy" at 10:00.

#### Solution

1. **Redis or Valkey**, because losing it is harmless and each entry has an expiry time. A Postgres table is also fine at this size, if you'd rather not run a second store.
2. **Postgres**, with normal columns for artist and year, and `jsonb` for the rest. The size decided it: 80,000 rows is small for anything.
3. 15,000 writes a second, all day, 1.3 billion rows a day. This is one of the few cases where a **time series or wide-column store** is a fair start. Before that, ask whether they need every point: with one position every 20 seconds, or 60 points in one row per two minutes, it becomes 1,500 or 250 writes a second, and Postgres with partitions is possible again.
4. **SQLite** on the device, because it must work without a server. On the server, Postgres. The hard part is the sync, not the store.
5. **Postgres**, because one seat must be sold once, and that's a unique constraint and a transaction. Put a waiting room or a queue in front, so the 20,000 don't arrive in one second.

### Problem 2: Answer the proposal

You get this text: "Move product data from Postgres to MongoDB. Reasons: products have different attributes, we have 60 columns that are mostly empty, and new attributes need a migration each time. 12,000 products." Write the answer you'd give.

#### Solution

The pain is real: sixty mostly empty columns are ugly, and a migration per attribute slows people down. The cause is the table's shape, not the database.

I'd propose to keep the columns that all products share and that others need: id, name, category, price, stock. The rest goes into one `jsonb` column `attributes`. New attributes then need no migration.

What we keep: order items still point at products with a foreign key, and price and stock change in one transaction with the order. With a second database, both would end.

What it costs: attribute names can drift (`colour`, `color`), so there's a list of allowed attributes per category, and the code checks it when a product is saved. Attributes that people filter by all the time can become a real column later.

Steps: add the column, copy the values, change the readers, drop the empty columns some weeks later. Each step can be undone except the last.

I'd look again if products needed to be edited offline in several places, or if the catalogue became its own product with its own team. 12,000 rows isn't a reason in either direction.

## Recap

- Divide first. Orders per year sound large and are often a few per second.
- Four questions: the frequent reads and writes, the real volume, what must be true together, who runs it.
- One Postgres covers documents, simple search, queues, vectors and small time series.
- Relational databases differ in defaults: isolation, case, and whether a failed migration is undone.
- Each other kind is very good at one question and gives up something. Name what it gives up.
- A second store means sync, two backups, two upgrades and deleting twice. It has to be worth that.
- One owner for each fact. Search indexes and caches are copies that you can rebuild.
- "Postgres-compatible" can mean three things. Run your migrations and tests on it.
- Write down what you rejected, what the choice costs, and the number at which you'd decide again.
