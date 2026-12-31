---
title: Dates, Text and JSON
summary: "Months that lose their last day, days that depend on a time zone, text that looks equal and isn't, and JSONB read with SQL: the three column types where correct-looking queries go wrong."
level: core
tags: [sql, dates, time-zones, intervals, text-search, jsonb, postgres]
checked: 2026-12-30
---

## Overview

The accountant wants all orders of March. The query reads like the request:

```sql
select id, placed_at
from orders
where placed_at between '2026-03-01' and '2026-03-31'
order by id;
```

```text
 id  |       placed_at
-----+------------------------
 101 | 2026-03-02 08:15:00+00
 102 | 2026-03-02 19:47:00+00
 103 | 2026-03-05 11:20:00+00
 104 | 2026-03-18 20:05:00+00
```

Order 105 is missing. It was placed on 31 March at 22:30, and with 299 euros it was the largest of the month. `between` includes both ends, but `'2026-03-31'` compared with a timestamp means 31 March at **00:00**. The whole last day is outside.

Somebody repairs it with `< '2026-04-01'`, and now the office in Berlin objects. On their clock, order 105 came in at half past midnight on 1 April. Both are right. A month has no fixed beginning until you say whose clock you use.

Dates, text and JSON have this in common: the query runs, the result looks fine, and a few rows are wrong. They're also the columns where application code and SQL meet, so rules such as "start of the week" or "same name" exist twice.

Interviewers rarely ask for function names. They ask for the orders of last month, a count per day for users in several countries, a search that finds "Zoë", and when JSON in a table is a good idea.

## How it works under the hood

### A moment and a clock on the wall

Postgres has two timestamp types that look alike, and a plain date:

| Type | Holds | Example |
| --- | --- | --- |
| `timestamptz` | A moment, the same for everybody | An order was placed |
| `timestamp` | A date and time without a place | "14 May, 09:00, on the local clock" |
| `date` | A calendar day | A birthday |

`timestamptz` doesn't store a zone, although its name says so. It stores the moment in UTC, and shows it in the zone of the **session**. The same row looks different to two people.

`at time zone` translates between the two, and it works in both directions:

```sql
select id, placed_at,
  placed_at at time zone 'Europe/Berlin' as berlin_clock
from orders
where id in (101, 105);
```

```text
 id  |       placed_at        |    berlin_clock
-----+------------------------+---------------------
 101 | 2026-03-02 08:15:00+00 | 2026-03-02 09:15:00
 105 | 2026-03-31 22:30:00+00 | 2026-04-01 00:30:00
```

```mermaid
flowchart TD
  M["Moment: 31 March, 22:30 UTC"] --> L["Lisbon: 31 March, 23:30"]
  M --> B["Berlin: 1 April, 00:30"]
  L --> X["Counts in March"]
  B --> Y["Counts in April"]
```

- From a moment, it gives the clock on the wall of that place.
- From a wall clock, `timestamp '2026-04-01 00:00' at time zone 'Europe/Berlin'` gives the moment when the clock there shows it.

Always use names such as `Europe/Berlin`. A fixed offset is wrong for half of the year where clocks change. In Postgres `at time zone '+01'` is even read the other way round, as one hour **behind** UTC.

### Half-open ranges: from, up to but not including

The safe form for every period has the same shape: start included, end excluded.

```sql
select id
from orders
where placed_at >= timestamp '2026-03-01' at time zone 'Europe/Berlin'
  and placed_at < timestamp '2026-04-01' at time zone 'Europe/Berlin'
order by id;
```

```text
 id
-----
 101
 102
 103
 104
```

That is March in Berlin, so 105 belongs to April. For March in UTC, use `'UTC'` and 105 is back.

It has three advantages. There is no "last moment of the month" to get wrong: `23:59:59` loses the final second. The end of one period is the start of the next, so nothing is counted twice or lost. And the column stands alone on its side, so an index on `placed_at` can be used.

The tempting version `where placed_at::date = '2026-03-31'` has none of that. The cast hides the column from the index, and it uses the time zone of whoever is connected: your terminal and the server may disagree about the day.

### Counting per day or month

`date_trunc` cuts a timestamp down to the start of its month, week, day or hour. Translate to the local clock first, then cut:

```sql
select date_trunc('month',
    placed_at at time zone 'Europe/Berlin')::date as month,
  count(*) as orders
from orders
group by month
order by month;
```

```text
   month    | orders
------------+--------
 2026-03-01 |      4
 2026-04-01 |      5
 2026-05-01 |      1
```

Without the translation the numbers would be 5, 4 and 1. A dashboard for one country should use that country's zone. A global one needs a decision, usually UTC, written under the chart.

A month without orders gives no row. `generate_series` makes the full list, and the data is joined to it:

```sql
select d::date as day, count(o.id) as orders
from generate_series(
  timestamp '2026-03-02', '2026-03-05', interval '1 day') d
left join orders o
  on o.placed_at >= d at time zone 'UTC'
  and o.placed_at < (d + interval '1 day') at time zone 'UTC'
group by d
order by d;
```

```text
    day     | orders
------------+--------
 2026-03-02 |      2
 2026-03-03 |      0
 2026-03-04 |      0
 2026-03-05 |      1
```

### A month isn't a number of days

An interval keeps months, days and seconds apart, because they aren't convertible. Adding a month to the end of January has to give something:

```sql
select
  (date '2026-01-31' + interval '1 month')::date as plus_1,
  (date '2026-01-31' + interval '1 month'
    + interval '1 month')::date as twice_1,
  (date '2026-01-31' + interval '2 months')::date as plus_2;
```

```text
   plus_1   |  twice_1   |   plus_2
------------+------------+------------
 2026-02-28 | 2026-03-28 | 2026-03-31
```

February has no 31st, so it becomes the 28th, and the next step continues from there. A subscription that renews by adding a month to the **last renewal** drifts from the 31st to the 28th for ever. Calculate each date from the original start.

A day isn't always 24 hours either. In the night of 29 March 2026 the clocks in Berlin go forward:

```sql
set timezone = 'Europe/Berlin';
select
  timestamptz '2026-03-28 12:00' + interval '1 day' as day_later,
  timestamptz '2026-03-28 12:00' + interval '24 hours'
    as hours_later;
```

```text
       day_later        |      hours_later
------------------------+------------------------
 2026-03-29 12:00:00+02 | 2026-03-29 13:00:00+02
```

"Remind me tomorrow at noon" is `1 day`. "The token expires in 24 hours" is `24 hours`.

> [!SENIOR]
> A **future** local event needs more than a moment. For "dentist, 14 May 2027, 09:00 in Lisbon", store the local time and the zone name, and calculate the moment from them. Governments change clock rules, sometimes with a few weeks' notice, and a stored UTC time would then be an hour off. For things that already happened, the moment is enough.

### Text: equal, similar, found

Two texts are equal when their characters are equal. `'Ana' = 'ana'` is false. `'Zoë' = 'Zoe'` is false. A space at the end makes a difference. And `é` can be stored as one character or as `e` plus an accent: both look the same on the screen and don't match. `normalize(name)` brings them into one form. If a search for `zoe` should find Zoë, the `unaccent` extension removes the marks on both sides.

For e-mail addresses, decide once: compare `lower(email)`, and put a unique index on `lower(email)`, so the rule is in the database and not only in one of the apps.

The **collation** says how text is sorted. With an English collation `'a' < 'B'` is true, with the collation `C`, which compares bytes, it's false. The same query can list names in another order on another server.

Searching has three levels:

| Need | Tool | Index |
| --- | --- | --- |
| Begins with "ten" | `like 'ten%'` | B-tree, with `text_pattern_ops` or collation C |
| Contains "ent", small typos | `ilike '%ent%'`, `%` of `pg_trgm` | GIN with trigrams |
| Words, any form | Full-text search | GIN on a `tsvector` |

Full-text search breaks text into words and reduces them to a stem. A search for "tents" finds "tent", and small words such as "for" are ignored:

```sql
select name, to_tsvector('english', name) as words
from products
where to_tsvector('english', name)
  @@ websearch_to_tsquery('english', 'tents or socks');
```

```text
     name     |       words
--------------+-------------------
 Wool socks   | 'sock':2 'wool':1
 Tent for two | 'tent':1 'two':3
```

It knows no meaning: "sleeping place" won't find a tent. For that you need synonyms or vector search.

### JSONB: a document in a column

`jsonb` stores a parsed JSON value. Two arrows read it, and the difference between them is the most common mistake:

- `props -> 'platform'` gives JSON.
- `props ->> 'platform'` gives **text**.

```sql
select id, props ->> 'platform' as platform,
  (props ->> 'product_id')::bigint as product_id
from events
where name = 'view_product'
  and props @> '{"platform": "android"}'
order by id;
```

```text
 id | platform | product_id
----+----------+------------
  6 | android  |          3
  8 | android  |          3
```

`->>` always gives text, so a number needs a cast before you compare or sum: as text, `'10' < '9'` is true. `@>` means "contains", and it's the condition that a GIN index on the column can answer. A missing key gives null and no error, so a typing mistake in a key name looks like missing data.

There are two kinds of nothing in JSON:

```sql
select
  jsonb '{"size": null}' -> 'size' is null as arrow,
  jsonb '{"size": null}' ->> 'size' is null as text_arrow,
  jsonb '{"size": null}' ? 'size' as has_key,
  jsonb '{}' ? 'size' as empty_has_key;
```

```text
 arrow | text_arrow | has_key | empty_has_key
-------+------------+---------+---------------
 f     | t          | t       | f
```

"The key is there and its value is null" and "there is no such key" are different facts. `->>` returns SQL null for both, so ask with `?` when it matters.

## Code examples

### From a JSON list to rows

A partner sends an order as one document. `json_table`, available since version 17, turns the list inside into rows:

```sql
create table inbox (body jsonb);
insert into inbox values ('{"ref": "W-77", "lines": [
  {"sku": "TENT2", "qty": 1},
  {"sku": "SOCK", "qty": "3"},
  {"sku": "MAP"}]}');
```

```sql
select i.body ->> 'ref' as ref, l.*
from inbox i
cross join json_table(
  i.body, '$.lines[*]'
  columns (
    line for ordinality,
    sku text path '$.sku',
    qty int path '$.qty' default 1 on empty
  )
) as l;
```

```text
 ref  | line |  sku  | qty
------+------+-------+-----
 W-77 |    1 | TENT2 |   1
 W-77 |    2 | SOCK  |   3
 W-77 |    3 | MAP   |   1
```

The second quantity came as the text `"3"`, the third was missing. The column definition settles both, and whether a missing quantity really means 1 is a question for the partner. A value that can't be converted becomes null without a warning, unless you add `error on error`. On older versions `jsonb_array_elements(body -> 'lines')` gives one JSON value per line, and you cast by hand. If the list is missing, a cross join drops the document, so use `left join ... on true` when you must see it.

### Changing one key

```sql
update events
set props = props || '{"app_version": "5.2"}'
where id = 1
returning props;
```

```text
                   props
-------------------------------------------
 {"platform": "ios", "app_version": "5.2"}
```

`||` puts the keys of the right side over the left, at the top level only. `props - 'key'` removes one. `jsonb_set(props, '{a,b}', '5')` changes a value deeper inside. Take care: if the new value is SQL null, `jsonb_set` returns null, and the update puts null in place of the whole document, or fails if the column is `not null`.

Each change writes the complete row again. A counter inside a large document, updated many times a second, is a bad fit.

### When a key becomes a column

If a report filters or groups by `platform` every day, give it a real column. A **generated column** keeps both in step:

```sql
alter table events
  add column platform text
  generated always as (props ->> 'platform') stored;

select platform, count(*) as events
from events
group by platform
order by events desc, platform;
```

```text
 platform | events
----------+--------
 web      |      5
 android  |      4
 ios      |      4
```

Now it has a type, statistics for the planner, and it can have an index. Write `stored`: since version 18 the default is `virtual`, calculated at reading time, and that kind can't be indexed. Adding a stored column rewrites the whole table under a lock. For a large table, a normal column filled in batches is safer: see the Safe Schema Changes topic.

### Weeks across the new year

```sql
select day,
  to_char(day, 'YYYY-IW') as wrong,
  to_char(day, 'IYYY-IW') as iso_week,
  date_trunc('week', day)::date as monday
from (values (date '2026-12-31'), (date '2027-01-01')) t (day);
```

```text
    day     |  wrong  | iso_week |   monday
------------+---------+----------+------------
 2026-12-31 | 2026-53 | 2026-53  | 2026-12-28
 2027-01-01 | 2027-53 | 2026-53  | 2026-12-28
```

By the ISO rule, 1 January 2027 still belongs to week 53 of 2026. `YYYY` with `IW` mixes the calendar year with the ISO week, and the week lands in a year where it doesn't exist. Grouping by the Monday avoids the whole question. If the business has weeks that start on Sunday, say so in SQL and don't rely on the default.

## Pitfalls and interview traps

> [!TRAP]
> **`between` for timestamps.** The end is midnight at the **start** of the last day, so that day is lost. Use `>=` and `<` with the first moment of the next period.

> [!TRAP]
> **`::date` without a zone.** The day depends on the session's setting. A job on a server in UTC and an analyst in Madrid count different days. Write `at time zone` first.

> [!TRAP]
> **`timestamp` for moments.** The value loses its meaning when a server or a client uses another zone. `timestamptz` for things that happened.

> [!TRAP]
> **Comparing JSON values as text.** `props ->> 'price' > '100'` compares characters, so `'99'` is larger. Cast both sides to a number.

> [!TRAP]
> **A search with `%` in front.** `ilike '%tent%'` can't use a normal index and reads every row. Fine for a thousand products, not for ten million messages.

## Interview questions

### Q1. How do you select all rows of last month?

With a half-open range: from the first moment of last month, up to but not including the first moment of this month.

In Postgres: `created_at >= date_trunc('month', now()) - interval '1 month' and created_at < date_trunc('month', now())`. That uses the session's time zone, so for a business in one country I'd use the form with a zone, `date_trunc('month', now(), 'Europe/Madrid')`, and subtract the month on the local clock.

I avoid `between`, because it includes the end, and with timestamps the end is usually wrong. I also avoid `extract(month from created_at) = 3`. It finds March of **every** year, and it can't use an index on the column.

The half-open form keeps the column alone on one side, works for days, weeks and quarters in the same way, and periods never overlap.

### Q2. What is the difference between timestamp and timestamptz in Postgres?

`timestamptz` is a moment. The input is converted to UTC, stored, and shown in the session's zone when it's read. It doesn't remember which zone it came from. `timestamp` is only a date and a time, with no information about where, so by itself it isn't a moment.

Both take 8 bytes, so space is no argument.

For things that happened, like an order or a login, I use `timestamptz`. For a rule such as "opens at 09:00", a plain time together with a zone name is right, because the rule follows the local clock through summer and winter.

If I also need the user's zone, for example to show "ordered at 22:30 their time", I store the zone name in its own column. The database won't keep it for me.

### Q3. Users in 30 countries. The product manager asks for "active users per day". What do you ask back?

Whose day. There are three possible answers. UTC days: one rule for everybody, easy to compare, but an evening in California falls on the next day. The day of the company's head office: good if the report is read as "our business day". Or each user's local day: right for questions about behaviour, such as "do people open the app in the morning", and it needs each user's zone.

For a company number I'd suggest one fixed zone, written next to the chart. For a streak or a daily goal in the app I'd use the user's zone, because the user judges it by their own midnight.

Then I'd store events as moments and derive the day in one place, a view or a table with the day as a column. If five dashboards each calculate the day, two will disagree by the end of the year.

### Q4. A report with one value per hour shows 23 values for a day in spring and 25 for a day in autumn. Is it a bug?

If the hours follow a local time zone with summer time, no. When the clocks go forward, that day has 23 hours, and in autumn one hour happens twice, so the day has 25.

It becomes a bug when the code assumes 24. Averages per hour divide by the wrong number, a comparison with yesterday compares different lengths, and a job scheduled at 02:30 local time may run twice or not at all.

I'd group by the moment, truncated to the hour in UTC, and translate only for display. Then no hours are merged. If I group by the local clock value, the two hours from 02:00 to 03:00 in autumn fall into one group, and that group looks like a peak.

For jobs I schedule in UTC, or outside the hours in which clocks change.

### Q5. What is wrong with this renewal job?

```sql
update subscriptions
set renews_on = renews_on + interval '1 month'
where renews_on = current_date;
```

Two things. The date drifts. A subscription from 31 January renews on 28 February, then 28 March, and stays on the 28th. The customer paid for the end of the month. Each date should be calculated from the start: `started_on + n * interval '1 month'`, where n is the number of the period.

The second is `=`. If the job doesn't run for a day, all subscriptions of that day are skipped for ever. With `renews_on <= current_date` the next run catches up. After a longer pause, it needs one run per missed month or a decision about what to charge.

I'd also ask about `current_date`: it's the day in the session's time zone. And charging money should record each period with a unique key on subscription and period, so a repeated run can't charge twice.

### Q6. How would you build a search over product names?

I start with what people type. For "begins with", `like 'abc%'` with a suitable B-tree index is enough. For "contains" and typing mistakes, the `pg_trgm` extension: it cuts text into groups of three characters, so "jaket" and "jacket" are similar, and a GIN index makes the comparison fast. How similar is similar enough is a setting to test: with the default, "jaket" doesn't find "Rain jacket", because the whole texts are compared. `word_similarity` compares with the best part. For words in longer descriptions, full-text search, which knows that "tents" and "tent" are the same word, ranks results and has its own index.

In a shop with some ten thousand products, Postgres does all of this well. I'd combine the last two and measure with real search terms, especially the ones that returned nothing.

I'd move to a search engine when the needs grow: facets with counts, many languages, tuning of the ranking by a team, or a load that disturbs the main database. The price is a second system that must be kept in step with the first one.

### Q7. Two rows show the same name, but a join on the name finds nothing. What could it be?

Characters that you don't see. A space at the end, a non-breaking space from a web page, upper and lower case, or two ways of writing the same letter: `é` as one character or as `e` plus an accent.

I look at the bytes, not at the screen: `length(name)`, `octet_length(name)`, or `encode(convert_to(name, 'UTF8'), 'hex')`. If the lengths differ, I know where to look.

To repair it, I clean when the data comes in: `normalize`, trim, and a decision about case. `trim` alone removes only normal spaces, while `normalize(name, NFKC)` turns a non-breaking one into a normal one. Cleaning in every query would work too, but each query would have to do it in the same way, and the index wouldn't fit.

The larger lesson is that a name is a bad key. Two people share a name and one person changes theirs. I'd join on an id, and use names only for suggestions that a person confirms.

### Q8. When do you store JSON in a relational table?

When the shape isn't mine or really differs per row: the original body of a webhook, settings of plug-ins, attributes that a tent has and a sock doesn't. Keeping the raw document of an import is also useful, because I can read it again later when I notice that I need another field.

I don't use it to avoid a decision about the model. Inside the document the database checks no types, no `not null` and no foreign keys, and a misspelled key gives null and no error.

My rule: what I filter, join or sum by gets a column. The rest may stay in one `jsonb` column next to it. A generated column is a good bridge.

There's a cost for updates too. Changing one key rewrites the whole value, and large documents are stored outside the row, so `select *` gets slow without anybody seeing why.

### Q9. How do you index a jsonb column?

It depends on the question. For "documents that contain this key with this value", a GIN index on the column supports `@>` and `?`. With the option `jsonb_path_ops` it's smaller and often faster, but then it supports `@>` and not `?`.

For one key that's used all the time, a B-tree index on the expression is better: `create index on events ((props ->> 'platform'))`. It's small, and it can also sort and do ranges. The query must use the same expression. For numbers the cast has to be part of the index expression as well.

The usual surprise: `props ->> 'platform' = 'ios'` doesn't use the GIN index, although it means the same as `props @> '{"platform": "ios"}'`. The planner doesn't translate one into the other.

GIN indexes are costly to update. On a table with heavy inserts I measure the write speed before and after.

### Q10. Events arrive from phones with the phone's clock. How do you store and use the times?

I store two: `occurred_at` from the phone, as a moment, and `received_at` from the server. A phone can be offline for days, and its clock can be wrong by minutes or by years.

For the order of actions inside one session I use the phone's time or, better, a counter per session. For "how many events came in today" and for loading data step by step I use the server's time, because no phone can change it. Each load starts a little before the end of the last one, since a row can be committed late.

To correct the clock, the app sends its current time with the batch. The difference to the server's time, minus the network delay, gives the offset for the events in it, as long as nobody changed the clock in between.

Then I set limits: an event from the future or older than, say, 30 days goes into a separate table to look at, not into the daily numbers. Without that, one phone with its clock in 2031 becomes the "latest event" of every report.

### Q11. An old report changed its numbers for last year although no data changed. What could have caused it?

Something outside the rows. My list: the time zone of the session or the server, because a move to a new host changed it from local time to UTC, and every group by day shifted. The start of the week or the mix of year and ISO week. A new collation version after an upgrade of the operating system, which changes sorting and can even damage indexes on text.

Or a value that's calculated at reading time: `now()` in the query, a view with a changed definition, or a join to a table that holds only the current state, such as the customer's present country.

To find it I'd run the old and the new version for one day and compare row by row, and look at the times near midnight first.

For the future: the zone is written in the query, not taken from the session, and closed months are stored as results that aren't calculated again.

## Problem solving

### Problem 1: Signups and orders per local month

Marketing in Berlin wants one row per month from January to April 2026: new customers and orders. Months follow the Berlin clock, and a month with nothing shows 0.

#### Solution

Make the list of months, then count each table on its own, so they can't multiply each other:

```sql
with months as (
  select m as local_start,
    m at time zone 'Europe/Berlin' as from_ts,
    (m + interval '1 month')
      at time zone 'Europe/Berlin' as to_ts
  from generate_series(timestamp '2026-01-01',
    '2026-04-01', interval '1 month') m
)
select to_char(local_start, 'YYYY-MM') as month,
  (select count(*) from customers c
   where c.created_at >= from_ts
     and c.created_at < to_ts) as signups,
  (select count(*) from orders o
   where o.placed_at >= from_ts
     and o.placed_at < to_ts) as orders
from months
order by local_start;
```

```text
  month  | signups | orders
---------+---------+--------
 2026-01 |       2 |      0
 2026-02 |       2 |      0
 2026-03 |       2 |      4
 2026-04 |       1 |      5
```

The series runs over local timestamps **without** a zone, and only the borders are turned into moments. If you generate moments and add a month in the session's zone, the borders move by an hour when the clocks change.

With four months, two small lookups per row are fine, and each can use an index on its time column.

### Problem 2: Which events have a product that doesn't exist?

The events table has a `product_id` inside `props`. Nothing checks it. Write a query that finds bad values: not a number, or a number without a product. It must not fail on the bad ones.

#### Solution

A plain cast would stop at the first `"abc"` with an error. Since version 16, `pg_input_is_valid` asks first, and `case` makes sure that the cast comes second. For the test, two events were added: 14 with `"product_id": "abc"` and 15 with `77`:

```sql
with v as (
  select id, props ->> 'product_id' as raw,
    case when pg_input_is_valid(
        props ->> 'product_id', 'bigint')
      then (props ->> 'product_id')::bigint
    end as product_id
  from events
  where props ? 'product_id'
)
select v.id, v.raw,
  case when v.product_id is null then 'not a number'
    else 'unknown product' end as problem
from v
where not exists (
  select 1 from products p where p.id = v.product_id
)
order by v.id;
```

```text
 id | raw |     problem
----+-----+-----------------
 14 | abc | not a number
 15 | 77  | unknown product
```

For `"abc"` the number is null, so no product matches and the row is reported too. As a lasting repair, check the value when it arrives, or give the product its own column with a foreign key if events must always point to a real one. For events from phones, I'd accept the bad ones into a separate table: refusing them loses the trace of the bug in the app.

## Recap

- Ranges of time are half-open: `>=` the start, `<` the start of the next period.
- `timestamptz` is a moment shown in the session's zone. Say the zone before you cut to a day or month.
- Months and days aren't fixed lengths. Calculate each renewal from the original date.
- For future local events, store the local time and the zone name.
- Text that looks equal may not be. Normalise when it comes in, and enforce it with a unique index.
- "Begins with", "contains" and "has these words" are three tools with three kinds of index.
- `->` gives JSON, `->>` gives text. Cast before you compare numbers.
- What you filter or sum by should be a column. A generated column is the bridge.
- Group weeks by their Monday, or use the ISO year together with the ISO week.
