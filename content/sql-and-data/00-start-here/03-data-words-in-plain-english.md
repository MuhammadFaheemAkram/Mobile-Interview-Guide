---
title: Data Words in Plain English
summary: "About 110 words from databases, warehouses and pipelines in one or two plain sentences each, seven words that mean different things in the same team, and 14 questions about terms that interviewers ask you to tell apart."
level: core
tags: [sql, data-engineering, glossary, vocabulary, communication]
checked: 2026-12-30
---

## Overview

A ticket with one line, and three estimates below it:

```text
DATA-218   Please partition the orders by customer.

Nadia      Ten minutes, I'll add it to the query.
Oskar      Two days, and we need a maintenance window.
Ines       Three weeks. Every consumer has to move.
```

Nobody is slow, and nobody is wrong. Nadia writes reports. For her, `partition by customer_id` is a part of a window function: calculate something for each customer. Oskar runs the database and thinks of cutting one large table into smaller ones. Ines looks after Kafka, where the partition decides which events stay in order and who reads them.

The person who wrote the ticket wanted a running total per customer. Ten minutes.

Data work brings together people from databases, warehouses, streaming and business reports. Each group had its words before the others came, and some words are the same. This page explains each in one or two plain sentences and says where the track goes deeper. Skim it once, and come back when a word stops you.

Interviewers seldom ask "what is a fact table?". They ask for the **difference** between two words that sit close together, and what you'd do because of it. The questions at the end practise that.

## One word, several meanings

These cause real misunderstandings. When one of them comes up, ask "which kind?".

| Word | It can mean |
| --- | --- |
| Partition | A group of rows in a window function. A piece of a table. A folder of files for one day. A lane in a Kafka topic. A piece of a Spark job |
| Schema | The structure of the data. Also a named drawer inside a database that holds tables |
| Key | What identifies a row. What points to another table. What decides the Kafka partition. What a table is sorted or spread by |
| Model | A Python class for a table. A design of tables. An SQL file in dbt. A trained AI model |
| Snapshot | A view of the data at one moment for a transaction. A version of an Iceberg table. A copy of a disk. The history that dbt keeps |
| Cluster | Several servers that work together. In Postgres also one server with its databases. As a verb: put similar rows next to each other |
| Replication | Copies of a database that follow the original. Also: copying tables into a warehouse |

A sentence such as "the schema has changed" costs nothing to repair in a chat: "Do you mean a column, or did the tables move?"

## The path of one order, with the words on it

```mermaid
flowchart TD
  A["Shop database (source, OLTP)"] -->|"CDC or nightly load"| B["Raw files (lake)"]
  B -->|"load"| C["Staging tables (warehouse)"]
  C -->|"dbt, with tests"| D["Facts and dimensions"]
  D -->|"metric"| E["Dashboard"]
```

An **orchestrator** starts these steps in the right order. **Lineage** is the drawing itself: which table comes from which. **Freshness** is how long ago the last order came through to the end.

## The words, by theme

The last column names the subject in this track where the idea is explained, in a short form. A page may use another word for it.

### Tables and rows

| Word | Plain meaning | Subject |
| --- | --- | --- |
| Grain | What one row stands for: one order, or one product within an order | Joins, star schema |
| Primary key | The column or columns that identify a row, unique and never empty | Entities and keys |
| Foreign key | A column whose value must exist in another table | Entities and keys |
| Natural key | An identifier from the real world, such as an ISBN | Entities and keys |
| Surrogate key | An identifier we make up, such as a number | Entities and keys |
| Constraint | A rule that the database enforces: not empty, unique, above zero | Constraints and types |
| Null | "Not known" or "doesn't apply". Not zero, and not an empty text | Filters and null |
| Normalisation | Keeping each fact in one place | Normalisation |
| Denormalisation | Repeating a fact on purpose, for faster reading | Normalisation |
| Soft delete | Marking a row as deleted instead of removing it | History and time |
| DDL, DML | Statements that change tables, and statements that change rows | Safe schema changes |

### Queries

| Word | Plain meaning | Subject |
| --- | --- | --- |
| Predicate | A condition that is true, false or unknown for a row | Filters and null |
| Aggregate | Many rows in, one value out: `sum`, `count` | Grouping |
| Anti join | Rows that have no partner: customers without an order | Joins |
| Fan-out | A join that repeats rows, so that sums get too large | Big queries |
| Subquery | A query inside another one | Subqueries and CTEs |
| CTE | A named step at the top of a query, after `with` | Subqueries and CTEs |
| Window function | Looks at neighbouring rows and keeps each row | Window functions |
| Running total | A sum that grows row by row | Window functions |
| Upsert | Insert, or update if the key is already there | Changing data |
| Cohort | A group with the same start, such as "joined in March" | Gaps and sessions |
| Retention | How many of a cohort come back later | Gaps and sessions |
| Funnel | How many people reach each step on the way to a goal | Gaps and sessions |
| Dialect | The SQL of one product. The basics agree, dates and details don't | Warehouse engines |

### Inside a database

| Word | Plain meaning | Subject |
| --- | --- | --- |
| Query plan | The steps the database has chosen for a query | Reading explain |
| Planner, optimiser | The part that chooses them, from estimates | How a query runs |
| Statistics | What the planner knows about the data: how many rows, which values are common | How a query runs |
| Index | A sorted extra structure that leads to rows quickly and slows down writes a little | Indexes |
| B-tree | The usual index: sorted, good for equal, between and order | Indexes |
| Covering index | Holds all columns a query needs, so the table is hardly touched | Indexes |
| Selective | A condition that keeps few rows | Indexes |
| Page | The block in which a database reads and writes, 8 kB in Postgres | How a query runs |
| Buffer cache | Pages that are kept in memory | How a query runs |
| Sequential scan | Reading the whole table. Often right for many rows | Reading explain |
| MVCC | Several versions of a row, so that readers and writers don't wait for each other | Row versions and vacuum |
| Vacuum | Frees the space of row versions that nobody needs | Row versions and vacuum |
| Bloat | Space that old versions take up | Row versions and vacuum |
| WAL | The log into which each change is written first | Replication and backups |

### Several people at once

| Word | Plain meaning | Subject |
| --- | --- | --- |
| Transaction | Several changes that happen together or not at all | Transactions |
| ACID | Four promises: all or nothing, rules hold, no mixing, not lost | Transactions |
| Isolation level | How much two transactions may see of each other | Transactions |
| Lost update | Two people change the same value, and one change disappears | Transactions |
| Write skew | Two changes that are fine alone and wrong together | Transactions |
| Lock | "I'm changing this, please wait" | Locks |
| Deadlock | Two wait for each other. The database ends one of them | Locks |
| Connection pool | Open connections that are lent out and given back | Python track |

### Running it

| Word | Plain meaning | Subject |
| --- | --- | --- |
| Migration | A versioned change of the tables. Also: moving to another system | Safe schema changes |
| Expand and contract | Add the new, move over, remove the old, in separate steps | Safe schema changes |
| Backfill | Filling in old rows or old days afterwards | Safe changes, loads |
| Primary, replica | The server that takes writes, and its copies | Replication and backups |
| Replication lag | How far a copy is behind | Replication and backups |
| Failover | A copy takes over | Replication and backups |
| PITR | Restoring to a chosen moment, such as 10:41 | Replication and backups |
| RPO, RTO | How much data you may lose, and how long you may be down | Replication and backups |
| Sharding | Spreading one table over several servers | Partitioning, sharding |
| Hot spot | One piece gets most of the work | Partitioning, sharding |
| Row-level security | The database decides per row who may see it | Roles and access |

### Warehouses and lakes

| Word | Plain meaning | Subject |
| --- | --- | --- |
| OLTP | Many small reads and writes: the shop | Rows and columns |
| OLAP | Few large questions over many rows: the report | Rows and columns |
| Columnar | Values of one column lie together, so a query reads only the columns it needs | Rows and columns |
| Data warehouse | A database for analysis, with modelled tables | Warehouse engines |
| Data lake | Files of all kinds in cheap object storage | Files and Parquet |
| Lakehouse | Files in a lake that behave like tables, with transactions | Open table formats |
| Parquet | A columnar file format with sizes and ranges inside | Files and Parquet |
| Avro | A row file format that carries its schema, common in streaming | Files and Parquet |
| Iceberg, Delta | Rules that turn a folder of files into a table with versions | Open table formats |
| Catalog | The list of tables and where their current version is | Open table formats |
| Compaction | Many small files become a few large ones | Open table formats |
| Time travel | Reading a table as it was before | Open table formats |
| Pruning | Skipping files or partitions that can't contain a match | Cost and performance |
| Materialised view | A stored query result that has to be refreshed | Cost and performance |

### Models for analysis

| Word | Plain meaning | Subject |
| --- | --- | --- |
| Fact table | What happened, with numbers: one row per sale | Star schema |
| Dimension | Who, what, where, when: customers, products, days | Star schema |
| Star schema | One fact table with its dimensions around it | Star schema |
| Slowly changing dimension | How to keep what a customer was like at the time | Changing dimensions |
| Metric | A number with an agreed definition | Metrics |
| Additive | A number you may add up over all groups. Sales yes, unique customers no | Metrics |
| Semantic layer | One place where metrics are defined for all tools | Metrics |
| Data mart | The part of a warehouse made for one team | Star schema |
| dbt | A tool that builds tables from SQL files, in order and with tests | dbt |
| Staging model | The first tidy version of a raw table: names, types, nothing else | dbt |

### Pipelines

| Word | Plain meaning | Subject |
| --- | --- | --- |
| Source, sink | Where data comes from, where it goes | Ingestion |
| ETL, ELT | Change it before loading, or load it first and change it there | Ingestion |
| Full, incremental load | Everything again, or only what's new | Ingestion |
| Watermark | "I've read up to here." In streaming: "nothing older should come now" | Ingestion, event time |
| Late data | It happened on Monday and arrives on Wednesday | Loads, event time |
| Idempotent | Running it twice gives the same result as once | Loads |
| Orchestrator | Starts jobs in the right order, repeats them, and reports failures | Orchestration |
| DAG | Steps with arrows and no way back to the start | Orchestration |
| CDC | Change data capture: reading each change from the database's log | Change capture |
| Outbox | A table for events, written in the same transaction as the change | Change capture |
| Reverse ETL | From the warehouse back into tools such as the CRM | Only here |

### Spark and streaming

| Word | Plain meaning | Subject |
| --- | --- | --- |
| Driver, executor | The process that plans, and the ones that work | How Spark works |
| Shuffle | Moving rows between machines so that equal keys meet | Shuffles and skew |
| Skew | One key has far more rows than the others, and its task takes much longer | Shuffles and skew |
| Broadcast join | The small table is sent to every machine | Shuffles and skew |
| Spill | Memory is full, so the rest goes to disk | Shuffles and skew |
| Topic, offset | A named log of events, and a position in one of its partitions | Kafka |
| Consumer group | Readers that share the work | Kafka |
| Consumer lag | How many events a group still has to read | Kafka |
| Event time | When it happened, not when it arrived | Event time |
| Tumbling window | Fixed pieces of time without overlap | Event time |
| Exactly once | The result looks as if each event counted once. It can still be sent twice | Delivery guarantees |

### Trust

| Word | Plain meaning | Subject |
| --- | --- | --- |
| Freshness | How old the newest data in a table is | When a pipeline fails |
| Reconciliation | Comparing counts and sums with the source | Quality tests |
| Quarantine | A place for rows that fail a check, so that the rest can go on | Quality tests |
| Data contract | An agreement between producer and users: columns, meaning, changes | Contracts and lineage |
| Schema evolution | Changing columns without breaking readers | Contracts and lineage |
| Lineage | Which table comes from which | Contracts and lineage |
| Data owner | The person who decides what a table means and gets the call | Contracts and lineage |
| PII | Data that points to a person | Privacy |
| Masking | Showing `a***@example.com` in place of the address | Privacy |
| Pseudonymised | Names replaced by codes. Whoever has the key can go back, so it's still personal | Privacy |

## Pitfalls and interview traps

> [!TRAP]
> **"Real time."** For a driver on a map it's two seconds. For finance it may be this morning. Ask how old the number may be, and what somebody does with it.

> [!TRAP]
> **"The pipeline is green."** That says that programs ended without an error. It doesn't say that the data is complete or right.

> [!TRAP]
> **"Exactly once" as a feature you switch on.** It covers one part of the way. Say what happens when your own job writes to another system and crashes in between.

> [!TRAP]
> **A definition with three new words.** If "a DAG is a directed acyclic graph" is your whole answer, the next question is "so what?". Say "steps with an order, and no circle".

> [!SENIOR]
> When a business word appears, ask for its rule before you ask for its table. "Active customer", "revenue" and "order date" have each caused more wrong reports than any technical term. Write the answer next to the query, with the name of the person who gave it.

## Interview questions

### Q1. What is the difference between a database, a data warehouse and a data lake?

They're made for different questions. A database behind an app answers "show order 105 and change its status", thousands of times a second, for a few rows each. A warehouse answers "sales by country and month for three years". It reads millions of rows and few columns, for a small number of people.

A data lake is storage and not a database: files of all kinds in cheap object storage, such as events, exports and pictures. Programs bring their own computing power.

A **lakehouse** is the attempt to get both: files in the lake, plus a table format such as Iceberg that adds transactions and versions.

For a company with a few gigabytes, I'd start with a copy of the Postgres database for reports. I'd move to a warehouse when reports get slow, when several sources must come together, or when people disturb the shop with their queries.

### Q2. What is the difference between ETL and ELT?

It's about where the data is changed. With ETL, a program takes it from the source, cleans and joins it, and loads the finished result. With ELT, it's loaded as it is, and the changes happen in the warehouse with SQL.

ELT has become common because storage is cheap and warehouses are fast. Its big advantage: the raw data is still there. If I find a mistake in my rule for refunds after three months, I change the SQL and calculate again. With ETL, the original may be gone.

ETL still has its place. If personal data must not enter the warehouse, I remove it before loading. The same goes for huge logs of which I need one percent.

Many real pipelines do both: a small step before, for types and private fields, and the business rules afterwards. I'd describe that rather than defend one of the names.

### Q3. What is the difference between row storage and column storage?

In a row store, all values of one order lie together. Fetching or changing one order touches one place. That fits an app.

In a column store, all amounts lie together, and all countries lie together. "Sum of the amounts by country" reads two columns and skips the other thirty. Values of the same kind also compress well, so there's less to read.

The price is paid for single rows. Reading one complete order means collecting its values from many places, and changing one means rewriting a block. So column stores like large loads and dislike many small updates.

That's why I wouldn't run a shop on a warehouse, and wouldn't scan three years of orders on the shop's database every hour. It isn't a question of better or worse. I ask how many rows and how many columns one query touches.

### Q4. What is the difference between a natural key and a surrogate key?

A natural key exists in the real world: a country code, an ISBN, an email address. A surrogate key is made up by us, such as a number or a UUID, and means nothing.

For most tables I take a surrogate key as the primary key and put a unique constraint on the natural one. Natural keys change, or turn out not to be unique. People change their email. If that is the primary key, the change has to go through every table that points to it.

The unique constraint is the part that people forget. Without it, the same customer can be created twice with two different numbers, and each table is formally right.

Where a natural key is short, public and stable, I use it directly. A table of countries with `DE` as the key saves a join in many queries.

### Q5. What is the difference between a fact table and a dimension?

A fact table holds what happened. One row per sale, per click, per payment, with numbers that can be added up, and with keys that say who, what and when. It's long and grows every day.

A dimension describes: the customers, the products, the days. It's short and wide, with texts to filter and group by.

A quick test: if I want to put it behind "by" in a sentence, it's a dimension. "Sales **by** country **by** month."

The most important decision comes before both: what's one row of the fact table? If it's one order, I can't answer which products were sold. If it's one line of an order, I can, but the shipping cost of the order then needs a place of its own, or it gets counted for each line. I'd write the answer to that question above the table.

### Q6. What is the difference between a view, a materialised view and a table?

A view is a stored query. Each time somebody reads it, the query runs, so the result is always current and as slow as the query.

A materialised view stores the result. Reading is fast, and the data is as old as the last refresh. In Postgres I refresh it myself. Some warehouses keep it up to date on their own and have rules about which queries are allowed.

With a table that a job fills, I'm in charge of everything: when, how much, which rows. That's more work, and the only way when I want to update just yesterday's part.

I start with a view, because nothing can go stale. If it's too slow or too expensive, I store the result. Then I always show the time of the last refresh next to the numbers. Otherwise somebody will compare two reports with different ages and look for a mistake that isn't there.

### Q7. What is the difference between partitioning, sharding and clustering?

Partitioning cuts one table into pieces inside one database, for example a piece for each month. A query for March reads one piece, and dropping January is quick.

Sharding spreads the pieces over several servers. Each has its own part of the customers. It's the way when one server can't take the writes any more, and it costs a lot: questions over all customers and transactions between two shards get difficult.

Clustering, as warehouses use the word, sorts the data so that similar rows lie together. The table stays one, and the engine can skip blocks.

I'd use them in the order of their price. First a good index or a sort order, then partitions for tables that grow with time and get old data removed, and sharding last. And in a conversation I'd say "partition of what?", because Kafka and Spark use the same word for something else.

### Q8. What is the difference between event time and processing time?

Event time is when something happened: the tap on "buy" at 14:03 on the phone. Processing time is when our system handled it. If the phone was on a train without network, that may be hours later.

Which one I count by decides what a chart says. By processing time, the evening looks busy because phones were back on Wi-Fi. By event time, the chart is right, but it changes afterwards, because late events belong to an hour that I've already shown.

So I store both. I report by event time, and I decide how long I wait for late ones: perhaps an hour for the live view, three days for the final number. The processing time helps me when I look for a fault, since it shows what arrived when.

One more doubt: the event time comes from the phone's clock, and that can be wrong. I'd keep the time of arrival at the server to notice events from the future.

### Q9. What is the difference between batch and streaming?

A batch job handles a finished piece: all orders of yesterday. It starts, works and ends. A streaming job never ends. It handles events as they come and keeps a memory of what it has seen.

Batch is easier in almost every respect. If it fails, I run it again for the same day. I can test it with a file. It costs only while it runs.

Streaming gives fresher results, and I pay for it: late and repeated events, state that has to survive a restart, somebody who gets woken when it stops.

In between there's a lot. A job that runs every five minutes is a batch job, and it's fresh enough for most dashboards.

I'd ask what somebody does in the minute in which the number changes. Blocking a stolen card: streaming. Looking at sales: every hour is plenty.

### Q10. What is the difference between a replica and a backup?

A replica is a running copy that follows the original within moments. It helps when a server dies, and it can take over some reads. A backup is an old state that I can go back to.

The difference shows on the day somebody runs a `delete` without a `where`. The replica carries it out as faithfully as everything else, a moment later. Only the backup still has the rows. With the log of all changes since then, I can restore to the minute before.

The other way round, a backup is a poor help for a dead server if the restore takes five hours.

So I want both, and I want to know two numbers for them: how much data we may lose, and how long we may be down. A backup that nobody has ever restored is a hope. I'd restore one every few months and write down how long it took.

### Q11. What is the difference between an idempotent job and exactly-once processing?

Idempotent means that I can repeat it without harm. "Delete the 10th of April and write it again" gives the same table, however often I run it. "Add these rows" doesn't.

Exactly once is a statement about the result: it looks as if each event had counted once. Over a network, a sender that gets no answer has to send again, so events do arrive twice. Systems reach the effect by remembering what they've handled, or by writing result and position together.

That guarantee usually covers one system, for example from Kafka to Kafka. At the edge, where my job writes into a database or calls a payment service, it's up to me.

So I build the writing part to be idempotent, with a key for each event. Then I can live with "at least once" everywhere before it, which is simple and survives a restart. The key is the important part: it has to come from the source, not from my job.

### Q12. What is the difference between a data test, a data contract and monitoring?

They catch trouble at different places. A contract is an agreement before anything happens: the shop's team promises these columns with this meaning, and says how changes are announced. A check in their build stops a change that breaks it.

A test looks at the data in my pipeline: each order number once, no negative amounts, every order with a known customer. If it fails, I hold back the new data, or I put the bad rows aside.

Monitoring watches what nobody has written a rule for. The table hasn't been updated since midnight. Today there are 40% fewer rows than on other Tuesdays.

I'd start with a few tests on the tables that money depends on, and with freshness. Contracts are worth it where another team has broken us before. They need that team's agreement, and that takes longer than any tool.

### Q13. What is the difference between latency, freshness and throughput? Take a sales dashboard as the example.

Latency is how long one thing takes: the dashboard opens in two seconds. Freshness is how old the data is that it shows: until 06:00 this morning. Throughput is how much passes per time: the nightly job loads 40,000 rows a second.

They get mixed up in the sentence "the dashboard is slow". Does it take long to open, or does it show yesterday's sales? The first is repaired with a smaller table, the second with an earlier or more frequent load. Working on the wrong one costs weeks.

They also pull against each other. Larger batches give more throughput and older data. So I'd agree on freshness first, with the people who use the number, and take the cheapest design that keeps it. And I'd print "data until 06:00" on the dashboard. That one line saves many questions.

### Q14. What is wrong with this status update?

```text
To: sales, finance
The DAG is green again. The upstream had a skew issue on the
null partition and the sink had duplicates. We're backfilling
from the bronze layer. Dashboards are eventually consistent.
```

It answers none of the readers' questions. Which numbers were wrong, since when, may I use them now, and what about the report that I sent yesterday?

It also hides the important part. "The sink had duplicates" means that sales were shown too high. Finance would like to hear that in the first sentence.

"Eventually consistent" isn't right here. It means that copies become equal after a while. What they want to say is that some days are repaired and others aren't yet.

A better version: "Sales for 7 to 9 April were shown too high, by up to 12%. The 7th and 8th are correct now, the 9th will be by 15:00. Please don't use the weekly report from yesterday, we'll send a new one. Orders and payments weren't affected, only the reports. Next message at 15:00." The technical reason goes to the team channel.

## Recap

- Partition, schema, key, model, snapshot, cluster, replication: ask "which kind?".
- Grain is the most useful word on this page: what is one row?
- Warehouse for analysis, database for the app, lake for files.
- ELT keeps the raw data, so you can calculate again.
- Event time says when it happened, processing time when you noticed.
- A replica copies mistakes. A backup lets you go back.
- Idempotent is what you can build. Exactly once is what the result should look like.
- Freshness and speed are two complaints with the same words.
- To colleagues outside the team: which numbers, since when, may I use them, when is it repaired?
