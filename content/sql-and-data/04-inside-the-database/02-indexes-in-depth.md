---
title: Indexes in Depth
summary: "What a B-tree really stores, why the order of two columns can mean 23 pages or 3,850, when an index only scan isn't one, partial, expression, GIN and BRIN indexes, and what every index costs on writes."
level: senior
tags: [postgres, indexes, b-tree, covering-index, gin, brin]
checked: 2026-12-30
---

## Overview

The task in the interview is one query on a table with 2 million orders: all orders of customer 4242 from this year. Two candidates create an index on the same two columns. Both plans use the index, and both show the full condition in the `Index Cond` line. Only the last line is different.

```text
A:  create index on orders (placed_at, customer_id);
    Buffers: shared hit=3850

B:  create index on orders (customer_id, placed_at);
    Buffers: shared hit=23
```

The result is the same 20 rows. Index A makes Postgres walk through a whole year of all customers and pick out one. Index B goes straight to the customer. "It uses the index" is true for both, and it says nothing about how well.

An **index** is a second structure beside the table, kept up to date with every write. It lets Postgres find rows without reading the whole table. The usual kind, the **B-tree**, is a sorted list with a small tree on top of it. Nearly every rule about indexes follows from the word "sorted".

The Python track's topic on indexes and query performance covers the basics from the ORM's side. This page goes further down: what lies in an index page, when an "index only" scan visits the table anyway, why your partial index is ignored, and what the sixth index costs.

Interviewers like this subject because the first answer is easy and the follow-up isn't. "Which index?" is followed by "why this order?", "what if they filter only by date?", and "what does it do to the inserts?".

All output is from Postgres 18, in a small container with parallel workers off. Compare pages, not milliseconds.

## How it works under the hood

### Inside a B-tree

The primary key index of 2 million orders is 43 MB and only three levels high:

| Level | Pages | What's in a page |
| --- | --- | --- |
| Root | 1 | 19 pointers |
| Middle | 19 | about 290 pointers each |
| Leaves | about 5,500 | 366 entries each |

A leaf entry is the value plus the address of the row in the table (page and position). The leaves are linked, so Postgres can walk from one to the next. Finding one order reads 4 pages: three in the index, one in the table.

A table 100 times bigger needs one more level. That's why looking up a key stays fast as the table grows. The slow part is what comes after: how many leaf entries you walk through, and how many table pages you visit.

When many rows have the same value, the value is stored once with a list of addresses. Postgres calls this **deduplication**. All three indexes below hold 2 million addresses:

| Index | Size |
| --- | --- |
| `(id)`, all different | 43 MB |
| `(customer_id)`, many repeats | 17 MB |
| `(customer_id, placed_at)` | 60 MB |

### Column order: where the walk starts and ends

An index on two columns is sorted by the first, and by the second inside equal values of the first.

```text
(placed_at, customer_id)     (customer_id, placed_at)

...                          ...
2026-03-04 11:54 30988       4242   2025-12-21
2026-03-04 11:54  4242  <    4242   2026-01-05  <
2026-03-04 11:55  3628       4242   2026-03-04  <
...                          ...    (18 more)   <
2026-05-01 08:08  4242  <    4243   2025-01-05
```

On the right, the wanted entries are neighbours: one start, one end. On the left, they are scattered over the whole year. Postgres must walk through a million entries, and it can only compare `customer_id` on the way.

The rule that comes out of this: **columns compared with `=` first, then the one column with a range or the sort.** Columns after a range normally only filter. They don't make the walk shorter.

You will hear another rule: "the most selective column first". For two columns that are both compared with `=`, the order makes nearly no difference for that query. What decides then is which **other** queries can use the same index from its left side.

The sort counts too. `(customer_id, placed_at)` can be read forwards or backwards, so "newest first for one customer" needs no sort step. But one direction per column is fixed: for `order by customer_id, placed_at desc` across customers you need `(customer_id, placed_at desc)`.

### Skip scan: the first column is missing

"An index on `(a, b)` is useless when you filter only by `b`" was the standard answer for decades. Since Postgres 18 it depends. If the first column has few different values, Postgres can jump: it looks up `b` inside the first value, then inside the second, and so on.

An index on `(status, placed_at)`, four statuses, and a query for one hour of all orders:

```text
Index Scan using orders_status_placed_idx on orders
  Index Cond: ((placed_at >= '2026-06-01 10:00...') AND ...)
  Index Searches: 9
  Buffers: shared hit=34
```

`Index Searches: 9` is the sign. A simple lookup shows 1. 34 pages is fine for a query that isn't frequent, and it saves an index.

With `(customer_id, placed_at)` and one day of orders, the planner ignored the index and read the whole table: skipping through nearly 200,000 customers would be worse. So skip scan rescues some queries.

It also softens the rule about ranges. I tried an index on `(day, customer_id)`, where `day` is a plain date. The query for one customer in 2026 jumped once per day: 366 searches, 1,124 pages. That's better than walking through the year, and still far from 23.

### Covering indexes, and an "index only" scan that isn't

If the index has all columns that the query needs, the table isn't needed at all. `include` adds a column as luggage: stored in the leaves, not part of the sort.

```sql
create index orders_customer_cover
on orders (customer_id, placed_at)
include (status);
```

A query for date and status of 101 customers, 5,423 rows:

| Situation | Pages |
| --- | --- |
| Without `include`: index, then table | 4,604 |
| Index only scan | 31 |
| Same plan, after 2% of all orders were updated | 5,542 |
| Same plan, after `vacuum` | 31 |

The third line is the one to remember. The plan still says `Index Only Scan`, and it became worse than no covering index at all.

The reason: an index entry doesn't say whether the row is visible to **you**. Another transaction may have deleted it. Postgres would have to look at the table for each entry. To avoid that, it keeps a small map with one bit per table page: "everything on this page is visible to everybody". This is the **visibility map**.

One update on a page clears its bit. 2% of the rows, spread evenly, sat on nearly all of the pages. The plan tells you:

```text
Index Only Scan using orders_customer_cover on orders
  Heap Fetches: 5515
  Buffers: shared hit=5542
```

`Heap Fetches` should be near zero. Vacuum sets the bits again. By default it starts only when about 20% of the table has changed, so for a covering index on a busy table, make autovacuum come earlier on that table.

### Partial indexes: only the rows somebody looks for

A worker asks for the oldest new orders. Only 0.5% of the orders are new.

```sql
create index orders_new_idx
on orders (placed_at)
where status = 'new';
```

```text
Limit  (... rows=10.00 loops=1)
  Buffers: shared hit=10
  ->  Index Scan using orders_new_idx on orders
```

It is 240 kB. A normal index on `(status, placed_at)` does the same job with 62 MB. And an order that is shipped is no longer in it, so most of the table never costs anything here.

The planner uses it only if the query's condition **implies** the index's condition. `status = 'new'` does. `status in ('new', 'paid')` doesn't.

> [!WARNING]
> The planner must see the value. An ORM sends `where status = $1`. While Postgres plans with the real value, the index is used. If it switches the prepared statement to a **generic plan**, made without looking at values, `$1` could be anything, and the partial index is out. I forced a generic plan for this query: it went to a sequential scan. Write such a fixed condition as a literal in the query.

### Expressions: the index holds results

`where lower(email) = ...` needs an index on `lower(email)`. That's well known. What stops people is the next step:

```sql
create index on orders (date_trunc('day', placed_at));
```

```text
ERROR:  functions in index expression must be marked IMMUTABLE
```

**Immutable** means: same input, same result, for ever. The "day" of a `timestamptz` depends on the time zone of the session, so it isn't. Name the zone, `(placed_at at time zone 'UTC')`, and the index can be built. Better still, don't index the expression. Write a range on the plain column, from the start of the day to the start of the next.

An expression index has a second gift: `ANALYZE` collects statistics for the expression, so the planner stops guessing.

### When it isn't a B-tree

```mermaid
flowchart TD
  A{"What do you search for?"} -->|a value, a range, an order| B["B-tree"]
  A -->|something inside a value| C["GIN"]
  A -->|overlap, distance| D["GiST"]
  B --> E{"Huge table, stored in this order?"}
  E -->|yes, and wide ranges| F["Consider BRIN"]
```

**GIN** turns the row inside out. For each word, array element or JSON key it stores the list of rows that contain it. With the `pg_trgm` extension the "words" are pieces of three letters, so even `like '%4242%'` can use it. On 200,000 e-mail addresses that was 46 pages instead of about 1,700. The price is paid on writes: one new row can mean dozens of entries.

**BRIN** stores almost nothing: for each block of 128 pages, the smallest and the largest value. For `placed_at` on our orders:

| | B-tree | BRIN |
| --- | --- | --- |
| Size | 43 MB | 24 kB |
| Pages for one day | 33 | 133 |

It finds the right neighbourhood and reads all of it. That works only if the rows lie in the order of the column. On `customer_id`, where they don't, a BRIN index made Postgres read the entire table for one customer.

**GiST** handles overlap and distance: booked time ranges, map positions. It's also what stands behind "no two bookings may overlap".

### What an index costs

I copied 1 million orders twice, once without any index and once with five, and inserted 100,000 more into each:

| | No index | Five indexes |
| --- | --- | --- |
| Pages touched | 106,000 | 1,258,000 |
| WAL written | 9 MB | 125 MB |
| Time, relative | 1 | 13 |

WAL is the log that every change goes to first. It is what your replicas receive and your backups store, so index number five also costs network and disk there. (I started just after a checkpoint, when Postgres logs whole pages. That makes the gap larger than on an average minute.)

Where the new values land matters as well. An ever-growing key goes to the last leaf page, which is in memory. A random key goes anywhere. A million random UUIDs (version 4) gave a 38 MB index with leaves 71% full. The same number of `uuidv7()` values, which start with the time, gave 30 MB and 90%.

And updates: Postgres can skip all indexes when no indexed column changes and the new row version fits on the same page. This is a **HOT** update. In a test with 20,000 status changes and spare room on each page, all 20,000 were HOT. With an index on `status`, 1,204 were: exactly the rows that already had the new status. So an index on a column that changes often has a price that isn't visible in the index's own line.

## In practice

### Choose, build, prove

Start with the query and its pages, not with the index. Then build it without stopping the writers, and look again:

```sql
create index concurrently orders_customer_placed_idx
on orders (customer_id, placed_at);

explain (analyze, costs off)
select id, placed_at
from orders
where customer_id = 4242
order by placed_at desc
limit 5;
```

```text
Limit (actual time=0.008..0.011 rows=5.00 loops=1)
  Buffers: shared hit=8
  ->  Index Scan Backward using orders_customer_...
        Index Cond: (customer_id = 4242)
        Index Searches: 1
        Buffers: shared hit=8
```

Eight pages for five rows, and no `Sort` step. It can't get much better: five of them are the rows themselves.

If a concurrent build fails, it leaves an **invalid** index behind. No query uses it and every write still pays for it. This finds them:

```sql
select indexrelid::regclass
from pg_index
where not indisvalid;
```

### Find indexes that nobody uses

```sql
select
  s.indexrelname as index,
  s.idx_scan as scans,
  pg_size_pretty(pg_relation_size(s.indexrelid)) as size
from pg_stat_user_indexes s
join pg_index i on i.indexrelid = s.indexrelid
where not i.indisunique
order by s.idx_scan, pg_relation_size(s.indexrelid) desc
limit 10;
```

Unique indexes are left out on purpose. They enforce a rule on every insert, even if no query ever scans them.

Before you drop one, check three things. Since when do the counters run? (`stats_reset` in `pg_stat_database`.) Is the index used on a **replica**? Each server counts for itself. And does a monthly job need it? Then `drop index concurrently`, and keep the `create` statement in the ticket.

## Pitfalls and interview traps

> [!TRAP]
> **"The plan says Index Scan, so it's fine."** Compare the pages with the rows returned. 3,850 pages for 20 rows is a bad index, even though both columns stand in `Index Cond`.

> [!TRAP]
> **"Index Only Scan never touches the table."** It does, for every page that changed since the last vacuum. Read `Heap Fetches`.

> [!TRAP]
> **A cast on the column's side.** `where id = 42.0` made Postgres turn every `id` into a `numeric` and read the whole table. It happens quietly when a driver sends another type than the column has. Look for `(id)::numeric` in the `Filter` line.

> [!TRAP]
> **`like 'abc%'` and a plain B-tree.** In a database with a language collation such as `en_US`, the normal index doesn't support it. Create the index with `text_pattern_ops`, or use the `"C"` collation for that column.

> [!TRAP]
> **Five single-column indexes "for flexibility".** Postgres can combine two of them with a bitmap, but it has to read both parts. In a test, that took 315 pages where the two-column index took 103.

## Interview questions

### Q1. How does a B-tree index find a row among 100 million?

It's a tree of 8 kB pages. Each upper page holds hundreds of pointers, so three or four levels are enough. From the root, the database compares the value, follows one pointer down per level, and reaches a leaf page. The leaf has the value and the address of the row, and one more read gets the row from the table.

So it's about five page reads, and the upper levels are practically always in memory.

The leaves are sorted and linked. That's why the same index can also answer ranges, prefixes in the right collation, `min` and `max`, and an `ORDER BY` with a `LIMIT`.

The lookup itself is almost never the problem. When an index scan is slow, it walks through many leaf entries or visits many table pages. Then I look at the column order and at how the rows are spread in the table.

### Q2. How do you decide the column order in a multi-column index?

I think of the index as a sorted list and ask where the walk starts and ends. Columns that are compared with `=` come first, because they pin the start to one place. Then comes one column with a range or the sort. After a range, later columns normally only filter.

For "this customer's orders since January, newest first" it is `(customer_id, placed_at)`. In a test with 2 million orders that touched 23 pages. The other way round it was 3,850, because it walked through every customer's orders of the year.

"Most selective first" isn't the rule. When both columns use `=`, the order hardly matters for this query. I put first the column that other queries filter by alone, so one index serves more of them.

### Q3. Can Postgres use an index on (a, b) for a query that filters only by b?

Since version 18, sometimes. It's called a skip scan. For each distinct value of `a` it jumps to the matching `b` entries. With 4 values of `a` that's a handful of jumps. With 200,000 values, it's worse than reading the table, and the planner won't do it.

In the plan I see it as `Index Searches` with a number above 1.

Before 18, Postgres could only read the whole index and filter, which it did rarely.

I treat it as luck for occasional queries. If a frequent query filters by `b`, it gets an index that starts with `b`. It does change one thing in reviews: a small extra index for a rare report on the second column may no longer be needed, and I'd test that before I create it.

### Q4. What is a covering index, and why might it not help on a busy table?

It contains every column the query reads, so the table isn't visited. Columns that aren't needed for searching go into `INCLUDE`. For lists that read many rows it can be a hundred times fewer pages.

It depends on vacuum. An index entry doesn't say if the row version is visible. Postgres checks a map with one bit per table page, and any change on a page clears the bit. Then the scan must visit that page. In a test, after an update of 2% of the rows, spread over the table, the index only scan touched more pages than a normal one.

So I look at `Heap Fetches` in the plan. If it's high, I make autovacuum run earlier for this table. And I keep it for a few hot queries: a wide index is large, and an update of an included column can no longer be a HOT update.

### Q5. What is wrong with this set of indexes on an orders table?

```sql
create index on orders (customer_id);
create index on orders (customer_id, placed_at);
create index on orders (status);
create index on orders (placed_at, customer_id);
```

The first is contained in the second: whatever searches by customer can use the longer one. I'd drop it unless a very hot query profits from the smaller size: on 2 million orders, 17 MB against 60 MB.

The index on `status` is mostly useless if 90% of the orders are shipped. For shipped orders the planner reads the table anyway. The rare states are what people search for, so I'd replace it with a partial index, for example on `placed_at where status = 'new'`.

The fourth is only good for its first column. If the query is "orders of one day", `(placed_at)` alone does that and is smaller.

So four indexes become two or three, and each insert gets cheaper. Before dropping, I check `idx_scan` on the primary and on the replicas.

### Q6. When do you use a partial index, and what can stop the planner from using it?

When queries care about a small, fixed part of the table: open jobs, unpaid invoices, rows that aren't deleted. The index holds only those rows, so it's tiny, and rows outside cost almost nothing. It can also enforce a rule for that part only, such as "one active subscription per customer", with `unique`.

The planner needs proof that the query wants only rows from the index. The query must repeat the condition, or a stricter one.

The hidden trap is parameters. With `status = $1` in a prepared statement, Postgres may switch to a generic plan that doesn't know the value, and then the partial index can't be used. I write the fixed condition as a constant in the SQL. In SQLAlchemy that's `literal_column` or `text`, never for user input.

### Q7. What does one more index cost?

On every insert, one more place to write. In a test, 100,000 inserts into a table with five indexes wrote about 14 times as much log as without any, and that log also goes to replicas and backups.

On updates, more than that. Postgres can skip the indexes if no indexed column changes, which is a HOT update. An index on a column that changes often, like `status` or `updated_at`, switches this off, and then an update writes to all indexes of the table.

Then memory: index pages compete with table pages for the cache. And time: more to vacuum, longer restores, more plans to consider.

I accept it when a named query needs it. I don't accept "might be useful". A table with fifteen indexes usually has five that nobody uses.

### Q8. B-tree, GIN, BRIN: how do you choose?

B-tree for values, ranges and order. That's nearly every case.

GIN when I search for something inside a value: a key in JSONB, a tag in an array, a word in a text, a substring with trigrams. It maps each piece to the rows that contain it. Reads are fast, writes are more expensive, so I'm careful on tables with many inserts.

BRIN for very large tables whose rows lie in the order of the column, such as logs by time. It stores only minimum and maximum per block of pages. In a test it was 24 kB instead of 43 MB, and it read about four times as many pages for one day. It's a good trade for a 2 TB table that people query by day. It is useless when the rows are in random order, or after many updates have moved them.

GiST is for overlap and distance.

### Q9. A colleague added an index, and the query still doesn't use it. How do you find out why?

First, can it? I look at the `Filter` line of the plan. A function or a cast around the column, a leading wildcard, or a condition on the second column only: then the shape is wrong.

Second, may it? It could be invalid after a failed concurrent build. And right after a build, an index can be off limits for a while: if the table had certain updates and an older writing transaction is still open, Postgres marks the index as not yet usable. It starts working when that transaction ends. It looks like magic if you don't know it.

Third, is it cheaper? I set `enable_seqscan = off` in my session and compare the pages of both plans. If the index plan touches fewer pages and is still rejected, I check the row estimates and `random_page_cost`. If it touches more, the planner was right.

### Q10. Why are random UUIDs often called bad primary keys, and what would you use?

A B-tree keeps its keys sorted. Random keys land on random leaf pages, so inserts touch pages all over the index. Once the index is bigger than memory, each insert may need a disk read, and full pages split in the middle and stay partly empty. In a test, a million random UUIDs gave an index about 27% larger than time-ordered ones.

`uuidv7()`, built in since Postgres 18, starts with a timestamp. New keys go to the right end, like a sequence, and clients can still create ids without asking the server. The drawback is that the id shows when the row was made.

If nobody outside needs the id, a `bigint` identity is half the size, and that repeats in every foreign key and index.

I wouldn't migrate a working system with 5 million rows for this. In an engine that stores the table itself in primary key order, such as MySQL's InnoDB, it matters more.

### Q11. You inherit a 300 GB table with 14 indexes. Inserts are slow. What is your plan?

I want facts before I drop anything. Size and `idx_scan` for each index, from the primary and every replica, over at least a full month, so that monthly jobs are in it.

Then three groups. Never used and not unique: candidates to drop. Prefix of another index: also candidates. Used a little: I look up the query and ask whether another index could serve it.

I drop them one at a time, with `DROP INDEX CONCURRENTLY`, the biggest useless one first. After each I watch the slow query list for a day. The statement to rebuild it is ready, but a rebuild on 300 GB can take hours, so that isn't a quick way back.

I'd also measure what I promised: insert time and WAL volume before and after. If the inserts are still slow, the cause was something else, such as foreign keys, triggers or a random key.

> [!SENIOR]
> Say what makes the drop risky: the way back is slow. That's why I go one by one and in a quiet week.

### Q12. Product wants a search box: any part of name, e-mail or phone, on 50 million customers. Would you use Postgres?

Probably yes, to begin with. A trigram GIN index supports "contains" searches on each of these columns, and there's no second system to keep in step.

I'd set limits first. At least three characters, because shorter terms give no trigram to look up. A result limit. A phone number normalised to digits, and most users really type its beginning or end, which a B-tree can serve on the number or on its reverse.

Then I'd test with real terms. A frequent piece such as "gmail" matches millions of rows, and no index makes that fast. And I'd measure what the index does to writes on the customer table.

I'd move to a search engine when they want ranking, spelling mistakes across languages and filters with counts. Then I pay for a pipeline, delay and rebuilds, and I say so before the decision.

> [!SENIOR]
> Personal data gets copied when you add a search engine. Deletion requests must reach that copy too.

## Problem solving

### Problem 1: Indexes for a library

`loans` has 1 million rows, and about 3% are open (`returned_on is null`). These run all day:

1. The open loans of one member, by due date.
2. Every morning: all open loans that are overdue.
3. The last ten loans of one book.
4. Deleting a member, who is referenced by `member_id`.

And one rule: a book can have only one open loan. Which indexes do you create?

#### Solution

```sql
create unique index loans_open_book
on loans (book_id)
where returned_on is null;

create index loans_open_due
on loans (due_on)
where returned_on is null;

create index loans_member
on loans (member_id, loaned_on);

create index loans_book
on loans (book_id, loaned_on);
```

- The first isn't for speed. It is the rule. A second open loan fails with `duplicate key value violates unique constraint "loans_open_book"`, even when two desks scan the same book at the same moment.
- The second serves query 2 and is 232 kB.
- The third serves query 4: a delete must find **all** loans of the member, open or not. It also serves query 1. A member had 53 loans, so Postgres read 59 pages and kept 2 rows. That's good enough, and it saves an index.
- The fourth gives the last ten loans in 13 pages, without a sort.

If query 1 becomes the hottest one, add `(member_id, due_on) where returned_on is null`. Say that you would wait for the need.

### Problem 2: The slow night after a good idea

To make the page "my last orders" faster, a team adds `include (status, total_cents, shipping_note, updated_at)` to the index on `(customer_id, placed_at)`. The page gets faster. The next night, the job that sets `updated_at` on 5 million orders takes four times as long, and the replica falls behind. Explain it, and suggest a better version.

#### Solution

`updated_at` is now part of an index, even as a luggage column. So none of these updates can be a HOT update any more. Before, a new row version on the same page was enough, if there was room. Now each update adds an entry to **every** index of the table. That's more pages, and more WAL, which the replica has to receive and replay.

The updates also clear the visibility map on nearly all pages, so in the morning the index only scan fetches from the table again, until vacuum has been there.

I measured it with 500,000 rows and spare room on each page. With the plain index, the update touched 1 million pages. With the wide one, it touched 6 million and wrote four times as much WAL.

The better version is the plain index on `(customer_id, placed_at)`. For a list of 20 rows it needs about 20 table pages plus three of the index. Build it with `concurrently`, then drop the wide one.

Including only `total_cents` would be a trap: if the list also shows the status, Postgres must visit the table anyway. If the numbers really demand an index only scan, include every column that the list shows, leave `updated_at` out, and accept that each status change costs more.

And ask why a job touches 5 million rows a night. Updating only rows that changed is the larger win.

## Recap

- A B-tree is a sorted list with a small tree on top. Three or four levels reach any row.
- `=` columns first, then one range or the sort. "Uses the index" can still mean 3,850 pages.
- Skip scan (since 18) helps when the first column has few values. Look for `Index Searches` above 1.
- An index only scan needs a fresh visibility map. Check `Heap Fetches`.
- A partial index is tiny and exact, but the planner must see the condition as a constant.
- Index expressions must be immutable. A range on the plain column is often the better answer.
- GIN for things inside a value, BRIN for huge tables in natural order, GiST for overlap and distance.
- Each index costs inserts, WAL, memory and HOT updates. Drop the unused ones, one at a time.
