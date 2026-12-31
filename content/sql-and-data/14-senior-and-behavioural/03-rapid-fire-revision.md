---
title: Rapid-Fire Revision
summary: "120 short questions with answers you can say in ten seconds, in the order of the track, plus the defaults, sums and one-line queries to have ready before a data interview."
level: core
tags: [sql, data-engineering, revision, flashcards, postgres]
checked: 2026-12-30
---

## Overview

Three lines on a shared screen, and no database to try them on. "What comes back?"

```sql
select 7 / 2;
select null = null;
select sum(amount_cents) from refunds where id > 1000;
```

No refund has such an id. "3.5, true and 0", says the candidate, without a pause. In Python, all three would be right. Postgres 18 returns 3, null and null.

An integer divided by an integer stays an integer. A comparison with null is unknown. And a sum over no rows is null, because there was nothing to add.

The candidate had written good queries for years. The quick question found the place where a habit from another language had never been checked.

This page is for the evening before. It doesn't teach: 120 questions, each with an answer of ten seconds, in the order of the track. A weak group tells you which section to open again. The one-line queries ran on Postgres 18, with the small shop from the first page of the track.

## Numbers to know

Nobody expects all of them. These come up often, or they decide a design. They are defaults unless the line says otherwise.

| Fact | Value |
| --- | --- |
| Postgres page | 8 kB |
| `shared_buffers`, Postgres's own cache | 128 MB, start with a quarter of the memory |
| `work_mem` | 4 MB for each sort or hash, in each process |
| Autovacuum starts | 50 dead rows plus 20% of the table, at most 100 million since 18 |
| Deadlock search | After 1 second of waiting |
| Transaction ids | Forced vacuum at 200 million, end at about 2.1 billion |
| Long query on a replica | Cancelled after up to 30 seconds of conflict |
| Parquet files, a good start | 128 to 512 MB, row groups about 128 MB |
| Snowflake, each start | At least 60 seconds are billed |
| Kafka keeps messages | 7 days |
| Kafka consumer thrown out | 45 seconds without a heartbeat, 5 minutes without a poll |
| Spark shuffle | 200 partitions |
| Spark broadcast join | One side estimated below 10 MB |
| Spark splits a skewed join | Above 256 MB and five times the median |

Sums that turn a feeling into an answer:

| Situation | Result |
| --- | --- |
| 3 million orders a year | 0.1 a second on average |
| 40 ms a query, 100 times a second | Four CPU cores busy |
| 0.016 ms a loop, 25,470 loops | About 400 ms |
| 256 MB `work_mem`, 100 connections, 3 steps each | Up to 75 GB |
| 1.2 million records, 100 a page, 5 calls a second | 40 minutes |

## Pitfalls and interview traps

> [!TRAP]
> **The rule without its engine.** "Repeatable read stops lost updates" holds in Postgres and not in MySQL. `7 / 2` is 3 in Postgres and 3.5 in DuckDB. Name the database in the same sentence.

> [!TRAP]
> **"It uses the index" as the end of the answer.** One index needed 3,850 pages for 20 rows, another 23. Say how many pages are read for how many rows.

> [!TRAP]
> **`distinct` for every double row.** It hides the join that made the copies, and it removes real rows that look alike. Say which key should be unique, and find the join.

> [!TRAP]
> **A product as an answer.** "I'd use Kafka" or "I'd use Spark" invites the question why. First say how much data there is, how old it may be, and who acts on it.

> [!TRAP]
> **"The job was green."** The code ran. Say what you compare with the source: distinct keys, a sum, and the time of the newest event.

## Interview questions

### Rows, joins and changes

### Q1. An alias from the `select` list works in `order by` and not in `where`. Why?

By meaning, `where` is evaluated before `select`, so the name doesn't exist yet. `order by` comes after it.

### Q2. A condition gives null. What do `where` and a `check` constraint do with the row?

`where` drops it, because it keeps only true. A `check` accepts it, because it refuses only false. So write "check and not null" together.

### Q3. What does `is distinct from` do that `<>` doesn't?

It treats null as a value. `category <> 'clothing'` misses products without a category, `category is distinct from 'clothing'` includes them.

### Q4. In Postgres, which row comes first with `order by shipped_at desc`?

A row without a date, if there is one: descending order puts nulls first. Add `nulls last`, and a unique last column so that ties stay in place.

### Q5. A left join keeps every row of the left table. How do you lose some anyway?

With a condition on the right table in `where`, or with an inner join behind it. Put conditions on the right table into `on`.

### Q6. An order has two items and two payments. You join both tables to it. How many rows?

Four, and both sums are doubled. Bring each side to one row per order first, then join.

### Q7. Why is `not exists` safer than `not in` with a subquery?

One null in the list makes `not in` return nothing. `not exists` doesn't have that problem, and Postgres can plan it well for large lists.

### Q8. A customer without orders shows "1 order" in a report with a left join. Which function is wrong?

`count(*)`, which counts the row full of nulls. Count a column of the right table that can't be null, such as `count(o.id)`.

### Q9. What can `union` do to two equal payments on the same day?

Melt them into one, so the total is too low. It removes repeats, also real ones. `union all` keeps every row and is the better default.

### Q10. A subquery names a column that its table doesn't have. Why is there no error?

SQL then looks in the outer query. If that has a column of this name, the condition is usually true for every row. Prefix each column with its alias.

### Q11. Does Postgres store the result of a CTE?

Used once, a plain CTE is merged into the query. Used several times, it's stored first, without an index. `materialized` and `not materialized` let you decide.

### Q12. `between '2026-03-01' and '2026-03-31'` on a timestamp: what is missing?

Nearly all of 31 March, because the end means midnight at its start. Write `>=` the first day and `<` the first day of the next month.

### Q13. `timestamp` or `timestamptz` for the moment of a payment?

`timestamptz`. It's a moment, shown in the zone of the session. Say the zone before you cut it to a day, or the day depends on a setting.

### Q14. The connection broke during an `update`. Did it happen?

You can't know, because perhaps only the answer got lost. Look first, or write the statement so that a second run does no harm: set a value, don't add to it.

### What comes back?

### Q15. What does `select true or true and false` return?

True. `and` binds tighter than `or`, so it reads `true or (true and false)`. A filter with both needs brackets, or a condition applies to only one half of it.

### Q16. Six products, one without a category. What does `select count(*), count(category) from products` return?

6 and 5. `count(*)` counts rows, `count(column)` counts values that aren't null.

### Q17. What does `select '99' > '100'` return?

True. Both are text, so they're compared character by character, and 9 comes after 1. It happens with values from `->>` too, so cast them to a number first.

### Q18. What does `select date '2026-01-31' + interval '1 month'` return in Postgres?

28 February, at midnight. Add another month to that and you get 28 March. So calculate each renewal from the original date.

### Q19. Is `'Ana' = 'ana'` true?

False in Postgres, true in MySQL with its usual settings. For addresses in Postgres, a unique index on `lower(email)` stops the second account.

### Q20. No row matches the filter. What does `count(*)` return with `group by`, and what without?

Without: one row with 0. With `group by`: no row at all. Client code has to handle both.

### Q21. What does `select to_char(date '2025-12-29', 'YYYY-IW')` return in Postgres?

`2025-01`, twelve months too early. That Monday is in ISO week 1 of 2026. `IYYY-IW` gives `2026-01`.

### Q22. What is `avg` of the values 10, null and 20?

15. Aggregates skip null, so it divides by two. If a missing value should count as zero, write `avg(coalesce(x, 0))`.

### Q23. Two rows of the same day hold 10 and 20. What does `sum(x) over (order by day)` show on each?

30 on both. The default frame takes all rows with the same sort value at once. Write `rows unbounded preceding` and add a unique column to the order.

### Windows and larger queries

### Q24. The points are 100, 90, 90 and 80. What do `row_number`, `rank` and `dense_rank` give the last row?

4, 4 and 3. `rank` leaves a gap after a tie, `dense_rank` doesn't. `row_number` numbers the two 90s in any order, unless you add a tie-breaker.

### Q25. When is `rows between 6 preceding and current row` really seven days?

Only if each day has exactly one row in its partition. It counts rows. So build one row per day first, with zeros.

### Q26. Where do you filter the result of a window function?

Outside, in a query around it, because windows run after `where` and `group by`. Snowflake, BigQuery and DuckDB have `qualify` for it, Postgres doesn't.

### Q27. What does `distinct on (customer_id)` keep in Postgres?

The first row of each customer, by the `order by`. That must begin with `customer_id`. Then sort by time, newest first, and end with a unique column.

### Q28. `max(paid_at)` and `max(method)` in one `group by`: do both belong to the same payment?

Not necessarily. Each finds its own largest value, so you can get a payment that never existed. Pick a whole row with `row_number` or `distinct on`.

### Q29. How do clicks become sessions in SQL?

Three steps: `lag` for the time before, a mark where the gap is over 30 minutes, a running sum of the marks. A null from `lag` also counts as a start.

### Q30. In a parts list, a part contains itself through a circle. What stops the recursive query?

`cycle`, or a list of the ids already visited. Set a `statement_timeout` too. `union` doesn't help when a depth column changes in each round.

### Q31. After `rollup`, a null can mean "all" or "no category". How do you tell?

With `grouping(category)`: 1 for the subtotal, 0 for a normal row. `coalesce(category, 'Total')` mixes the two.

### Q32. A join doubled the amounts. Why isn't `sum(distinct amount)` the repair?

It removes equal values, not copies. Two real sales of 35 euros then count once. Bring the tables to the same grain before the join.

### Data modelling

### Q33. A table has an `id` as its primary key. Which second key does it need?

A unique constraint on what makes two rows the same thing in the real world. The `id` makes a row easy to point to and stops no duplicate.

### Q34. What is the advantage of UUIDv7 over UUIDv4 as a primary key?

It begins with a timestamp, so new keys land near the end of the index, not all over it. The price: it shows when the row was made. Postgres 18 has `uuidv7()` built in.

### Q35. A trigger adds up an order's lines after each insert. What can it miss?

A line from a parallel transaction that hasn't been committed yet. Add only the difference, or lock the order first and count in a new statement.

### Q36. Which type for money, and which never?

An integer of the smallest unit, or `numeric`, plus a currency. Never a float. `numeric(12, 2)` rounds 1.005 to 1.01 without an error.

### Q37. How many rows with an empty label does `unique (customer_id, label)` allow per customer in Postgres?

Any number, because two nulls don't count as equal. Since version 15, `unique nulls not distinct` allows one.

### Q38. Which constraint refuses overlapping bookings in Postgres?

An exclusion constraint, or `without overlaps` in a key since version 18. A check in the code fails when two requests look at the same moment.

### Q39. Virtual or stored: which generated column can you index in Postgres 18?

The stored one. Virtual is the default since 18: it's computed when read, and quick to add even to a large table.

### Q40. A price change is entered today and is valid from next month. Which two times are these?

System time, when the database learned it, and valid time, when it's true in the world. A history trigger only knows the first.

### Q41. A category table has a foreign key to itself. What does that key not prevent?

A circle. It checks that the parent exists, and nothing more. Guard the move of a category, with a lock against a second move.

### Q42. Why does `where tag = 'warm' and tag = 'light'` find no product?

One row of the link table holds one tag. Group by product and count two different tags, or use one `exists` for each tag.

### Inside the database

### Q43. The planner expects one row and gets 100,000. Which join method hurts most?

The nested loop, because it repeats the inner step for each row. After a large load, run `analyze`, so that the planner knows the new data.

### Q44. When is a sequential scan the right plan?

For a small table, or when the query needs most of the pages anyway. If nine of ten rows match, an index hardly ever helps.

### Q45. A query has `customer_id = 42` and a range of dates. Which column comes first in the index?

`customer_id`. Equality first, then one range or the sort. The other way round, Postgres walks through all customers of that period.

### Q46. An index on `(a, b)`, and a filter only on `b`. Useless?

Often, but not always. Since Postgres 18, a skip scan can jump from one value of `a` to the next. It pays when `a` has few different values.

### Q47. `Heap Fetches: 48000` in an Index Only Scan. What does it tell you?

That the scan still looked up 48,000 rows in the table, on pages that changed since the last vacuum. Let autovacuum run earlier on that table.

### Q48. GIN, BRIN or GiST: which one for what?

GIN for things inside a value, such as JSON keys or words. BRIN for huge tables stored in natural order, such as by time. GiST for overlap and distance.

### Q49. Does a foreign key create an index in Postgres?

No, not on the column that points. Without one, deleting a parent row reads the whole child table. Create it yourself.

### Q50. `Index Cond` or `Filter`: which line in a plan should worry you?

`Filter`, if `Rows Removed by Filter` is large. `Index Cond` finds the rows, `Filter` throws rows away after reading them.

### Q51. Can you run `explain analyze` on a `delete`?

It really deletes. Put it into a transaction and roll back, or use plain `explain`, which only shows the plan with its estimates.

### Q52. What does an `update` in Postgres leave behind?

The old version of the row, dead but still in the file. Vacuum makes that space free for new rows once no transaction can need it.

### Q53. `vacuum` or `vacuum full` in the middle of the day?

`vacuum`. The full one rewrites the table and locks out readers too. Plain vacuum rarely gives space back to the disk, it frees it for new rows of the table.

### Q54. How often does a transaction in Postgres get a new snapshot?

In read committed, the default, for each statement. In repeatable read and serializable once, at the first query. So two sums in one read committed transaction can differ.

### Q55. Your code gets error `40001` or `40P01`. What do you repeat?

The whole transaction, from its first read. `40001` is a serialisation conflict, `40P01` a deadlock. Keep mails and payments outside, or they happen twice.

### Q56. What does `skip locked` do, and where is it wrong?

It passes over rows that another session has locked. Right for a job queue, wrong for a report, because rows are left out without a word.

### Q57. An `alter table` waits for a lock. Why do plain reads hang now?

They queue behind it. It wants the strictest lock and waits for an old transaction, and everybody after it waits too. Set a short `lock_timeout` and retry.

### Running a database

### Q58. The slow query log is empty. Is the database fine?

You can't tell. A quick query that runs all the time never reaches it. Sort `pg_stat_statements` by total time, which is calls times mean.

### Q59. A query is quick with a value in `psql` and slow with `$1` in the application. Which plan do you suspect?

The generic plan of a prepared statement. For the first five runs, Postgres looks at the real value. After that, it may take one plan for all values.

### Q60. Why does page 5,000 of a list take so long with `offset`?

The database reads all rows before it and throws them away. Continue after the last row you showed: `where (placed_at, id) < (...)`, with an index on both.

### Q61. Which default makes `add column` rewrite the whole table in Postgres?

One that differs in each row, such as `gen_random_uuid()`. A constant such as `'web'` is stored once in the catalogue, so it's quick at any size.

### Q62. Why do `add constraint ... not valid` and `validate` belong in two transactions?

The first takes a strong lock for a moment, the second scans for a long time under a weak one. In one transaction, the strong lock stays until the end.

### Q63. `create index concurrently` failed. What is left?

An invalid index: no query uses it, and every write pays for it. Drop it before you try again. `if not exists` would see the name and do nothing.

### Q64. Nobody has written for 40 minutes. What does `now() - pg_last_xact_replay_timestamp()` say on the replica?

About 40 minutes, although nothing is missing. It measures silence. Use the bytes behind, seen from the primary, plus a heartbeat row.

### Q65. You have one synchronous replica, and it stops. What happens?

Every write waits. So take two candidates and wait for one of them: `ANY 1 (a, b)`.

### Q66. What does a forgotten replication slot do to Postgres?

It keeps the log for a reader who never comes, without a limit by default, until the disk is full. Set `max_slot_wal_keep_size` and alert on inactive slots.

### Q67. Someone dropped a table at noon. Where do you restore the backup?

On a new server beside production, to the moment before noon. Then copy back only what's missing, or you also lose the good orders since then.

### Q68. What is the best reason to partition a table?

Removing old data: a month goes as a file, not row by row. Queries gain only if they filter on the partition column itself.

### Q69. Why may the same `id` appear twice in a Postgres table partitioned by month?

A unique key on it must contain the partition column, so only the pair is unique. If the `id` alone must be, keep it in a small table without partitions.

### Q70. Whose queries does row-level security in Postgres not limit?

Superusers, roles with `bypassrls`, and by default the table's owner and whoever reads through the owner's plain view. So the application connects as a role that owns nothing.

### Warehouses and lakes

### Q71. You load the same row twice into a warehouse table with a primary key. What happens?

In Snowflake, BigQuery, Redshift and Databricks, normal tables take both rows, because the key isn't checked. In ClickHouse it's a sort order. Test uniqueness yourself.

### Q72. Why is `select *` a bad habit in a column store?

Each column is stored separately, so you read all of them and use four. Where bytes are billed, you pay for it too.

### Q73. A table has minimum and maximum per block, and a filter still reads everything. Why?

The rows aren't in the order of the filter, so every block could hold a match. Sort by the column you filter on most, and write the filter as a plain range.

### Q74. Twenty light queries wait in a queue. A bigger cluster or a second one?

A second one, or another schedule. A bigger one helps a heavy query. For light ones it mostly costs twice as much per hour.

### Q75. Which waste belongs to Snowflake's usual price model, and which to BigQuery's on demand?

Snowflake bills running time, so idle clusters. BigQuery bills bytes read, so queries that read too much. BigQuery can also be paid by reserved capacity.

### Q76. Why does a reader of a Parquet file start at the end?

The footer is there: the schema, where each piece lies, and minimum and maximum per chunk. With it, the reader skips what can't match.

### Q77. Would you partition a data lake by customer id?

No. Each folder would hold a few kilobytes, and opening files would take longer than reading. Partition by day or month, and sort by customer inside.

### Q78. How does an Iceberg table switch to a new version in one step?

The catalog swaps one pointer to the new list of files, if nobody else was faster. The data files never change. So a reader sees the old version or the new one.

### Q79. You change one row in a lake table. With which method does the writer pay, and with which the reader?

With copy-on-write the writer, because it writes whole files again. With merge-on-read the reader, who combines files with delete marks until somebody compacts them.

### Analytics modelling

### Q80. Which sentence comes before the columns of a fact table?

"One row is one ...", the grain. Take the finest grain that the source gives. Two grains in one table make a plain sum wrong.

### Q81. Sales and refunds are two fact tables. How do they get into one report?

Add up each one to a shared level, such as country and month, then join the results. Joined row by row, they multiply each other.

### Q82. A sale points to a product that the dimension doesn't have. What should the load do?

Point it to an "unknown" row, so that it stays in the total, and raise an alert. An inner join would drop the sale without an error.

### Q83. Type 1 or type 2 for a customer's country?

Type 1 overwrites, so old sales move to the new country. Type 2 adds a version, so March stays as it was. It depends on which question the report answers.

### Q84. Why should a fact never look up its customer with `is_current`?

It's right only today. If you reload March in May, the orders get the May version. Look up the version by the date of the event.

### Q85. Turnover, stock, active users: which can you add up over days?

Only turnover. Stock adds up across products and not over time. Distinct users have to be counted again for each period, or merged from sketches.

### Q86. What is the difference between `dbt run` plus `dbt test` and `dbt build`?

The first publishes all tables and checks later. `dbt build` tests each model and stops what depends on a failed one. That one model has already been replaced.

### Q87. Why write `ref('stg_orders')` in dbt and not the table's name?

It tells dbt the order of the models, and it puts in the right schema for development or production. With a fixed name, your test run reads production.

### Pipelines

### Q88. What does the raw copy in ELT buy you?

You can build the past again. If a rule was wrong since March, you repair the SQL and run it. After a transformation on the way in, the original may be gone.

### Q89. A job loads `where updated_at > last_max`. Which two kinds of change does it miss?

Rows that commit late with an older time, and deletes. Load again with an overlap, write by key, and compare with the source each day.

### Q90. Append, merge by key, or replace the day: which one also removes rows that are gone from the source?

Replacing the day. A merge keeps one row per key and leaves the vanished ones. Append doubles everything on a second run.

### Q91. What is wrong with `current_date` in a nightly load?

A rerun next week loads another day. The period must be a parameter, so that the job for 10 April gives 10 April whenever it runs.

### Q92. Which period does a plain `@daily` run cover in Airflow 3?

None: start and end are the same moment. To get the day before, as in Airflow 2, ask for `CronDataIntervalTimetable`. A check on zero rows would find it.

### Q93. How large should one task in an orchestrator be?

As large as what you'd want to repeat after a failure. No transaction spans two tasks, so delete and insert belong in the same one.

### Q94. You start change data capture on a large table. What comes first: the copy or the replication slot?

The slot. It marks the position, then you copy, then you read the stream from that position. The other way round, changes made during the copy are lost.

### Q95. You add a table without a primary key to a Postgres publication. Where does the error appear?

In the application. Postgres refuses its updates and deletes, because the log couldn't say which row was meant. Check for keys before you add tables.

### Q96. Why did whole-number ids become floats after a left join in pandas?

A row had no match, and a normal integer column can't hold a missing value. Above 2 to the power of 53, the ids change. Use the type `Int64` before the join.

### Q97. A missing key in pandas: what do `groupby` and `merge` do with it?

`groupby` drops it by default, `merge` matches it with other missing keys. SQL does the opposite in both: it groups nulls together and never joins them.

### Spark

### Q98. Six lines of Spark take no time, and `count()` takes minutes. Is `count` slow?

No. Transformations only build a plan. An action runs all of it. Look at the stages in the Spark UI to find the slow step.

### Q99. Where does a stage end in Spark?

Where rows must move between machines, at a shuffle. The plan calls it `Exchange`. Within a stage, one task works on one partition.

### Q100. 199 tasks are done, one runs for half an hour. Do more partitions help?

No, if one key is the reason: all its rows still go to one task. Count rows per key. Keep nulls out of the join, and salt a hot key.

### Q101. A broadcast hint worked for a year, and now the Spark job runs out of memory. Why?

The small table has grown. Each executor holds a full copy, and in memory it can be several times its size on disk. It also passes through the driver.

### Q102. `mode("overwrite")` with `partitionBy("day")`, and one day of data. What happens to the other days?

By default Spark deletes them. Set the overwrite mode to `dynamic` or name the partition. Some platforms and table formats behave differently.

### Q103. 200 Spark tasks write 30 days, partitioned by day. How many files can that give?

6,000, because each task writes one file for each day that it holds. Arrange the rows by the partition column before the write, so that each day sits in few tasks.

### Streaming

### Q104. In which scope does Kafka keep the order?

Within one partition. The same key goes to the same partition as long as all clients use the same hash and nobody changes the number of partitions.

### Q105. A Kafka topic has six partitions, a consumer group has eight consumers. What do two of them do?

Nothing. A partition has one reader per group, so the number of partitions is the limit.

### Q106. What makes `acks=all` in Kafka really safe?

Three copies and `min.insync.replicas=2`. Both defaults are 1, and then "all" can be a single broker.

### Q107. Retention or compaction: what does each delete in Kafka?

Retention deletes by age or size. Compaction keeps the last value of each key, and a message with a null value removes the key.

### Q108. A stream gets no new events. What does its watermark do?

It stops, because it follows the newest event time, not the clock. So the last window stays open. One event from the future does the opposite and closes windows too early.

### Q109. A service reads from Kafka and writes to Postgres. Does Kafka's "exactly once" cover the write?

No, that promise ends at Kafka. Give each event a unique id and store it in the same transaction as the effect, so a repeat changes nothing.

### Q110. Should a Kafka consumer commit its offset before the work or after it?

After it. A crash in between then means a repeat, which you can make harmless. Before it, a crash means that messages are lost.

### Quality and privacy

### Q111. Which tests does an empty table pass?

Those that search for bad rows: `unique`, `not_null`, `accepted_values`. Add "has about as many rows as usual".

### Q112. Source and target both have 48,211 rows. Is the load complete?

Not proven. One row twice and one missing give the same count. Compare distinct keys and a sum too.

### Q113. A pipeline loads last week's file every night. What does a freshness check on `loaded_at` say?

"Fresh". It only knows when you loaded. Check the time of the newest event as well.

### Q114. When is a data contract more than a document?

When a build turns red if somebody breaks it. It names columns, meaning, allowed values, freshness and an owner, and it's checked before the change is merged.

### Q115. Why doesn't a hash make an email address anonymous?

The same address always gives the same hash. Anybody with a list of addresses can hash them and compare. It's pseudonymous.

### Q116. You deleted a customer from the marts, and on Tuesday she's back. How?

A rebuild read the raw files, and she was still there. Delete at the source, then raw, then what's built from it. A list of deleted ids guards the entrance.

### Design and judgement

### Q117. "We need the dashboard in real time." What is your first question?

Who does what with the number, and how fast? If nobody acts within minutes, a nightly run or a small batch every few minutes is the better design.

### Q118. A refund in November belongs to an order from September, and September is closed. Which month gets smaller?

November, in the books. Keep both days on the row: the booking day for finance, the order day for whoever asks how September's orders turned out.

### Q119. A wrong number is on the board's slide. What comes before the search for the cause?

Marking the report as wrong, and telling the people who use it. Then pause the jobs behind it, find out since when, and repair. Publish the old and the new number.

### Q120. A ranking model is brilliant in the test and weak live. What do you check in its training table?

Whether a column knew the future. "Bookings of the last 90 days", counted from today, contains the result. Join each old event with the values of that day.

## Recap

- Take one group at a time. Say the answer aloud before you open it, because reading feels like knowing.
- Type the one-line queries of "What comes back?" once, and guess before you press enter.
- Write down what you missed, and repeat only that. What you miss twice needs its topic: Overview, Traps and Recap.
- Name the engine with every rule: Postgres 18, MySQL, "most cloud warehouses".
- Practise the pairs: `not in` and `not exists`, `rank` and `dense_rank`, type 1 and type 2, retention and compaction.
- If the numbers are too many, keep the sums. A default can be looked up. Dividing orders a year by the seconds of a year has to happen in your head.
- Have one true story ready: a number that was wrong, how you noticed, and how you proved the right one.
- Stop an hour before bed. Tomorrow, repeat the missed ones once and close the page.
