---
title: "SQL Problems: Hard"
summary: "Ten harder SQL problems: retention, sessions, percentiles, double bookings, funnels, matching payments, balances, streaks, friends of friends and versions, solved in steps with real output."
level: advanced
tags: [sql, postgres, puzzles, interview-practice, retention, gaps-and-islands]
checked: 2026-12-30
---

## Overview

Monday, 28 December. The team of an app for learning the guitar looks at its retention chart: of the people who signed up in a week, how many came back in the week after?

```text
    week    | users | back | pct
------------+-------+------+-----
 2026-11-30 |     4 |    2 |  50
 2026-12-07 |     2 |    1 |  50
 2026-12-14 |     4 |    1 |  25
```

"It halved. That's the new welcome screen." The query behind the chart has no mistake in its syntax, and each number is counted correctly.

But somebody who signed up on 18 December has until 31 December to come back in "the week after", and it's the 28th. The last row compares finished weeks with an unfinished one. It would look bad with any welcome screen, on every Monday.

Hard SQL questions are rarely hard because of the syntax. They're hard because a word like "came back", "visit" or "match" needs an exact rule first. Then the query needs two or three steps, each with its own grain (what one row stands for).

These ten problems are shapes that candidates often report: retention, sessions, percentiles, overlaps, funnels, matching, running balances, streaks, graph questions and comparisons between versions. Take 15 to 20 minutes for each before you open the solution.

## How to work

### Three questions before the first line

```mermaid
flowchart TD
  A["What is the rule, in one sentence?"] --> B["Which grain has each step?"]
  B --> C["One CTE for each step, look at its rows"]
  C --> D["Which row breaks the rule?"]
  D --> E["Cost: how many rows meet how many?"]
```

A CTE is a named step, `with name as (...)`. Give each a name that says its grain: `per_user`, `per_day`. When the final number is wrong, run the steps one after the other, and you see where it turns.

### Which tool for which question

| The question compares | Tool |
| --- | --- |
| a row with its neighbour | `lag`, `lead` |
| a row with all before it | running `sum` or `max` |
| each row with "the next one that ..." | `lateral` join |
| any two rows of a table | self join |

The tables are made with `create table ... as values`, so you can paste them into an empty Postgres 18. It's a form for practice: no keys, no constraints. `(null)` in the output marks a null.

## Problem solving

### Problem 1: Who came back

The guitar app. Today is 28 December 2026. "What's our week-1 retention, by week of sign-up?"

```sql
create table signups (user_id, signed_on) as values
  (1, date '2026-11-30'), (2, '2026-12-01'),
  (3, '2026-12-03'),      (4, '2026-12-06'),
  (5, '2026-12-08'),      (6, '2026-12-11'),
  (7, '2026-12-14'),      (8, '2026-12-16'),
  (9, '2026-12-18'),      (10, '2026-12-20');

create table practice (user_id, played_on) as values
  (1, date '2026-11-30'), (1, '2026-12-08'),
  (1, '2026-12-09'),      (2, '2026-12-02'),
  (4, '2026-12-19'),      (5, '2026-12-08'),
  (5, '2026-12-16'),      (6, '2026-12-12'),
  (7, '2026-12-22'),      (9, '2026-12-19');
```

#### Solution

**Ask first:** back on day 7 exactly, or on any of days 7 to 13? I take 7 to 13, with the sign-up as day 0. The first days don't count as coming back.

Step 1, one row per user, with a yes or no:

```sql
create view per_user as
select
  s.user_id,
  date_trunc('week', s.signed_on)::date as week,
  exists (
    select 1
    from practice p
    where p.user_id = s.user_id
      and p.played_on between s.signed_on + 7
                          and s.signed_on + 13
  ) as came_back
from signups s;
```

I use a view here only to look at the step. Step 2 groups by week and gives the chart from the start of this page. Step 3 keeps only finished weeks. The last person of a week signs up on day 6 of it and then needs 13 more days:

```sql
select
  week,
  count(*) as users,
  count(*) filter (where came_back) as back,
  round(100.0 * count(*) filter (where came_back)
    / count(*)) as pct
from per_user
where week + 6 + 13 < date '2026-12-28'
group by week
order by week;
```

```text
    week    | users | back | pct
------------+-------+------+-----
 2026-11-30 |     4 |    2 |  50
 2026-12-07 |     2 |    1 |  50
```

**The traps:** joining `practice` directly counts user 1 twice, for two days in the same week. An inner join also loses everybody who never came back, and then the retention is always 100 %. And whose midnight is it? Store the day in the user's own time zone, or evening players move to the next day.

**Cost:** an index on `practice (user_id, played_on)`. With billions of events, keep a table with one row per user and day. Every retention question reads that.

**Follow-up: "Show the whole curve, week 0, 1, 2 and so on."** Join, compute `(played_on - signed_on) / 7` as week number, and take `count(distinct user_id)` per cohort and number. Exclude days before the sign-up: whole-number division turns -3 / 7 into 0.

### Problem 2: Visits from taps

A museum has an audio guide. Each tap is one row. "Split the taps into visits, and tell me how long each one was."

```sql
create table taps (user_id, at) as values
  (1, timestamp '2026-12-05 23:40'),
  (1, '2026-12-05 23:55'), (1, '2026-12-05 23:55'),
  (1, '2026-12-06 00:10'), (1, '2026-12-06 00:40'),
  (1, '2026-12-06 01:20'),
  (2, '2026-12-06 10:00');
```

#### Solution

**Ask first:** when does a visit end? We agree: after **more than** 30 minutes without a tap. So a pause of exactly 30 still belongs to the visit.

Step 1: does this tap start a new visit? Step 2: a running sum of those marks gives each visit a number. Step 3: group.

```sql
with marked as (
  select
    user_id,
    at,
    case
      when at - lag(at) over w <= interval '30 minutes'
      then 0
      else 1
    end as is_start
  from taps
  window w as (partition by user_id order by at)
),
numbered as (
  select
    user_id,
    at,
    sum(is_start) over (
      partition by user_id order by at
    ) as visit
  from marked
)
select
  user_id,
  visit,
  to_char(min(at), 'DD HH24:MI') as started,
  max(at) - min(at) as length,
  count(*) as taps
from numbered
group by user_id, visit
order by user_id, visit;
```

```text
 user_id | visit | started  |  length  | taps
---------+-------+----------+----------+------
       1 |     1 | 05 23:40 | 01:00:00 |    5
       1 |     2 | 06 01:20 | 00:00:00 |    1
       2 |     1 | 06 10:00 | 00:00:00 |    1
```

The first tap of a user has no row before it, so `lag` is null, the comparison is null, and `else` makes it a start. That's why the condition is written this way round. The running sum adds rows with equal times together. Here that's harmless, because they belong to the same visit.

**The traps:** grouping by user and day cuts the first visit at midnight. A visit with one tap has length 0, because nobody knows when the person left. If you average the lengths, say how many zeros are in it. The double tap at 23:55 does no harm to the visits, but it does to the count of taps.

**Cost:** one sort by user and time. An index on `(user_id, at)` can deliver that order.

**Follow-up: "New taps arrive every hour. Do you compute everything again?"** No. For each user with new taps, I go back to the start of their last visit and compute from there. A visit may continue over the border between two runs, so its end can still change for 30 minutes.

### Problem 3: The typical wait

A clinic with two houses. "What's a typical waiting time, and how bad is it for the worst ten percent?"

```sql
create table waits (house, minutes) as values
  ('North', 5), ('North', 6), ('North', 7),
  ('North', 8), ('North', 94), ('North', null),
  ('South', 10), ('South', 12),
  ('South', 14), ('South', 20);
```

#### Solution

**Ask first:** what does null mean? The patient left before being seen. The functions skip nulls, so I show their number next to the result.

"Typical" is the **median**, the value in the middle. "Worst ten percent" begins at the 90th percentile.

```sql
select
  house,
  round(avg(minutes), 1) as mean,
  percentile_cont(0.5) within group (
    order by minutes) as p50,
  round(percentile_cont(0.9) within group (
    order by minutes)::numeric, 1) as p90,
  count(*) - count(minutes) as gave_up
from waits
group by house
order by house;
```

```text
 house | mean | p50 | p90  | gave_up
-------+------+-----+------+---------
 North | 24.0 |   7 | 59.6 |       1
 South | 14.0 |  13 | 18.2 |       0
```

One patient waited 94 minutes. The mean of North says 24, which happened to nobody. The median says 7.

`percentile_cont` calculates between two values: South has four, and 13 is the middle of 12 and 14. `percentile_disc` returns a value that exists, here 12.

**The trap:** percentiles can't be combined. The median of the clinic isn't the average of 7 and 13. Compute it from the single values.

**Cost:** all values of a group have to be sorted. An average needs only a sum and a count, a median needs everything. For billions of rows, warehouses offer approximate functions with a small error.

**Follow-up: "Without `percentile_cont`."** MySQL 8.4 doesn't have it, and SQL Server has it only as a window function. Number the rows and take the middle one or two:

```sql
select house, avg(minutes)::float as p50
from (
  select
    house,
    minutes,
    row_number() over (
      partition by house order by minutes) as rn,
    count(*) over (partition by house) as n
  from waits
  where minutes is not null
) t
where rn in ((n + 1) / 2, (n + 2) / 2)
group by house
order by house;
```

```text
 house | p50
-------+-----
 North |   7
 South |  13
```

With 5 rows, both expressions give 3. With 4 rows, they give 2 and 3. The nulls must go first, or they're counted in `n`.

This is the Postgres spelling, and it needs whole-number division. In MySQL, `/` gives 2.5 and the lower middle row is lost, so write `div` there and leave out `::float`. In SQL Server, the average of whole numbers is cut to a whole number, so write `avg(1.0 * minutes)`.

### Problem 4: Two tents on one pitch

A campsite. "Find the double bookings."

```sql
create table stays (id, pitch, from_day, to_day)
as values
  (1, 1, date '2026-07-01', date '2026-07-05'),
  (2, 1, '2026-07-05', '2026-07-08'),
  (3, 1, '2026-07-07', '2026-07-09'),
  (4, 2, '2026-07-01', '2026-07-30'),
  (5, 2, '2026-07-03', '2026-07-04'),
  (6, 2, '2026-07-10', '2026-07-12');
```

#### Solution

**Ask first:** one leaves on the 5th and the next arrives on the 5th. A conflict? No, `to_day` is the day of departure. The range is half-open: the last day isn't included.

Two ranges overlap when each one starts before the other ends. That single sentence covers all cases, also one stay inside another:

```sql
select
  a.pitch,
  a.id as first_id,
  b.id as second_id
from stays a
join stays b
  on b.pitch = a.pitch
  and b.id > a.id
  and a.from_day < b.to_day
  and b.from_day < a.to_day
order by a.pitch, a.id, b.id;
```

```text
 pitch | first_id | second_id
-------+----------+-----------
     1 |        2 |         3
     2 |        4 |         5
     2 |        4 |         6
```

`b.id > a.id` shows each pair once and stops a stay from meeting itself.

**The trap:** "Sort by start and compare with the previous row" using `lag`. For stay 6, the row before is stay 5, which ended on the 4th, so 6 looks fine. But stay 4 is still there. Compare with the **latest end so far**:

```sql
select id, pitch
from (
  select
    s.*,
    max(to_day) over (
      partition by pitch
      order by from_day, id
      rows between unbounded preceding
        and 1 preceding
    ) as busy_until
  from stays s
) t
where from_day < busy_until
order by id;
```

```text
 id | pitch
----+-------
  3 |     1
  5 |     2
  6 |     2
```

**Cost:** the self join compares all pairs of a pitch: 1,000 stays make about 500,000 pairs. The second query needs one sort. It lists each stay that collides with an earlier one, but not with which. So stays 2 and 4 don't appear.

**Follow-up: "Make it impossible."** A check in the app loses when two requests arrive together. Let the database refuse it. On our table it finds the old conflicts at once:

```sql
create extension if not exists btree_gist;

alter table stays
add constraint one_tent
exclude using gist (
  pitch with =,
  daterange(from_day, to_day) with &&
);
```

```text
ERROR:  could not create exclusion constraint "one_tent"
...
```

Clean up first, then add it. A null in `to_day` would mean "no end" here, while the self join above doesn't see such a stay.

### Problem 5: From the seat map to the ticket

A theatre sells tickets. "How many people who open a show go on to pick a seat, and how many of those pay?"

```sql
create table steps (visitor, step, at) as values
  ('v1', 'show', timestamp '2026-12-01 10:00'),
  ('v1', 'seat', '2026-12-01 10:02'),
  ('v1', 'pay',  '2026-12-01 10:06'),
  ('v2', 'pay',  '2026-12-01 11:00'),
  ('v3', 'show', '2026-12-01 12:00'),
  ('v3', 'seat', '2026-12-01 12:04'),
  ('v4', 'seat', '2026-12-01 13:00'),
  ('v4', 'show', '2026-12-01 13:05'),
  ('v4', 'seat', '2026-12-01 13:06'),
  ('v4', 'pay',  '2026-12-01 13:10'),
  ('v5', 'show', '2026-12-01 14:00'),
  ('v5', 'seat', '2026-12-01 14:03'),
  ('v5', 'pay',  '2026-12-05 09:00');
```

#### Solution

**Ask first:** must the steps come in this order, and within what time? We agree: in order, and each step within one day of the one before.

The quick answer counts people per step:

```sql
select
  count(distinct visitor)
    filter (where step = 'show') as shows,
  count(distinct visitor)
    filter (where step = 'seat') as seats,
  count(distinct visitor)
    filter (where step = 'pay') as pays
from steps;
```

```text
 shows | seats | pays
-------+-------+------
     4 |     4 |    4
```

It says that all who chose a seat paid. But v2 came by a payment link, v3 didn't pay at all, and v5 paid four days later. So for each visitor, look for the next step **after** the one before. That's a `lateral` join: a subquery that may use the row on its left.

```sql
with opened as (
  select visitor, min(at) as at
  from steps
  where step = 'show'
  group by visitor
)
select
  count(o.at) as shows,
  count(s.at) as seats,
  count(p.at) as pays
from opened o
left join lateral (
  select min(at) as at
  from steps
  where visitor = o.visitor
    and step = 'seat'
    and at > o.at
    and at <= o.at + interval '1 day'
) s on true
left join lateral (
  select min(at) as at
  from steps
  where visitor = o.visitor
    and step = 'pay'
    and at > s.at
    and at <= s.at + interval '1 day'
) p on true;
```

```text
 shows | seats | pays
-------+-------+------
     4 |     4 |    2
```

**The trap:** taking the first `show`, the first `seat` and the first `pay` of each visitor and comparing the three times. Visitor v4 came to the seat map from an old bookmark, then went the normal way and paid. Their first `seat` is before their first `show`, so they'd fall out.

What my version still ignores: somebody who looks on Monday without buying and comes back on Friday. I count from the first visit only, and from the first seat after it. Somebody who picks a new seat the next day and then pays can be missed too. If each visit should count, I'd build visits first and make the funnel per visit.

**Cost:** two small lookups per visitor, with an index on `(visitor, step, at)`. In a warehouse without indexes, window functions over one sort are usually the better form.

**Follow-up: "How long do they take to pay?"** `percentile_cont(0.5) within group (order by p.at - s.at)` in the same query. It works on intervals too, and the people without a payment are skipped.

### Problem 6: Match the money

A rowing club. Members owe fees, and the bank sends a list of transfers. "Match them, and show me what's left on both sides."

```sql
create table dues (id, member, cents, due_on) as values
  (1, 17, 2500, date '2026-01-01'),
  (2, 17, 2500, '2026-02-01'),
  (3, 21, 2500, '2026-01-01'),
  (4, 30, 4000, '2026-01-01');

create table transfers (id, member, cents, paid_on)
as values
  (101, 17, 2500, date '2026-01-03'),
  (102, 17, 2500, '2026-02-02'),
  (103, 21, 2500, '2026-01-05'),
  (104, 21, 2500, '2026-01-06'),
  (105, 30, 3950, '2026-01-04');
```

#### Solution

**Ask first:** must the amounts be equal? For the first pass, yes. Near misses go to a person.

A join on member and amount looks right, but member 17 has two equal fees and two equal transfers. That makes four pairs. The rule must be "each fee and each transfer is used **once**".

So give both sides a number: the first fee of 2500 of member 17 takes the first transfer of 2500, the second takes the second. The number becomes part of the join:

```sql
with d as (
  select
    dues.*,
    row_number() over (
      partition by member, cents
      order by due_on, id) as n
  from dues
),
t as (
  select
    transfers.*,
    row_number() over (
      partition by member, cents
      order by paid_on, id) as n
  from transfers
)
select
  d.id as due,
  t.id as transfer,
  coalesce(d.member, t.member) as member,
  case
    when t.id is null then 'not paid'
    when d.id is null then 'no fee for it'
    else 'matched'
  end as state
from d
full join t
  on t.member = d.member
  and t.cents = d.cents
  and t.n = d.n
order by member, transfer nulls last;
```

```text
  due   | transfer | member |     state
--------+----------+--------+---------------
      1 |      101 |     17 | matched
      2 |      102 |     17 | matched
      3 |      103 |     21 | matched
 (null) |      104 |     21 | no fee for it
 (null) |      105 |     30 | no fee for it
      4 |   (null) |     30 | not paid
```

`full join` keeps the rest of both sides: member 21 paid twice, and member 30 paid 3950 instead of 4000.

**The trap:** an inner join shows only success. The purpose of matching is the list of what doesn't match.

**Cost:** a sort of each side, then a hash or merge join: about linear. MySQL 8.4 has no `full join`: write a `left join`, then `union all` with the transfers that found no fee.

**Follow-up: "What do you do with the 3950?"** Perhaps a bank took a fee. A second pass runs only over the leftovers: same member, difference below one euro. It **suggests**, and a person confirms. Matches go into their own table with a unique constraint on the fee and one on the transfer, so that no run can use money twice.

### Problem 7: Below zero

Prepaid cards for a canteen. "Which cards were ever below zero, and when for the first time?"

```sql
create table moves (id, card, at, cents) as values
  (1, 'A', timestamp '2026-12-01 09:00', 1000),
  (2, 'A', '2026-12-01 12:00', -700),
  (3, 'A', '2026-12-02 12:00', -400),
  (4, 'A', '2026-12-02 12:00', 500),
  (5, 'B', '2026-12-01 08:00', 600),
  (6, 'B', '2026-12-01 12:10', -550);
```

#### Solution

**Ask first:** two moves of card A have the same time. Which came first? We agree on the order of the ids.

A running sum gives the balance after each move. Here are two versions next to each other:

```sql
select
  id,
  cents,
  sum(cents) over (order by at) as by_time,
  sum(cents) over (
    order by at, id
    rows unbounded preceding
  ) as by_row
from moves
where card = 'A'
order by at, id;
```

```text
 id | cents | by_time | by_row
----+-------+---------+--------
  1 |  1000 |    1000 |   1000
  2 |  -700 |     300 |    300
  3 |  -400 |     400 |   -100
  4 |   500 |     400 |    400
```

**The trap** is in the column `by_time`. If you give no frame, SQL uses `range`: everything up to the current row **and all rows with the same time**. Both moves of 12:00 are added at once, and the dip to -100 is invisible. `rows` goes one row at a time. The complete order, with `id`, makes the result the same on every run.

```sql
with balances as (
  select
    m.*,
    sum(cents) over (
      partition by card
      order by at, id
      rows unbounded preceding
    ) as balance
  from moves m
)
select distinct on (card)
  card, at, balance
from balances
where balance < 0
order by card, at, id;
```

```text
 card |         at          | balance
------+---------------------+---------
 A    | 2026-12-02 12:00:00 |    -100
```

The filter needs the outer query, because `where` runs before window functions.

**Cost:** one sort by card and time, or an index on `(card, at, id)`. But the sum always starts at the first move ever. After some years, keep a closing balance per card and month and start from there.

**Follow-up: "Stop it from happening."** Not with this query. Keep the balance in a row of the card with `check (balance >= 0)`, and change it in the same transaction as the move. The row lock makes two purchases at the same moment wait for each other.

### Problem 8: Days in a row

A swimming club. "What's the longest streak of each member?"

```sql
create table swims (member, swum_on) as values
  ('Ida', date '2026-12-01'), ('Ida', '2026-12-02'),
  ('Ida', '2026-12-02'),      ('Ida', '2026-12-03'),
  ('Ida', '2026-12-05'),      ('Ida', '2026-12-06'),
  ('Jon', '2026-11-29'),      ('Jon', '2026-11-30'),
  ('Jon', '2026-12-01'),      ('Jon', '2026-12-02'),
  ('Kim', '2026-12-04');
```

#### Solution

**Ask first:** if a member has two streaks of the same length, which one? The newer.

The idea: number the days of a member. Inside a streak, the date and the number both grow by one, so their difference stays the same. After a gap, the date jumps and the difference changes. This shape is called **gaps and islands**.

Ida swam twice on 2 December, so the days must be made unique first. The step in the middle, for Ida:

```sql
select
  swum_on,
  row_number() over (order by swum_on) as n,
  swum_on - row_number() over (
    order by swum_on)::int as island
from (
  select distinct swum_on
  from swims
  where member = 'Ida'
) days
order by swum_on;
```

```text
  swum_on   | n |   island
------------+---+------------
 2026-12-01 | 1 | 2026-11-30
 2026-12-02 | 2 | 2026-11-30
 2026-12-03 | 3 | 2026-11-30
 2026-12-05 | 4 | 2026-12-01
 2026-12-06 | 5 | 2026-12-01
```

`island` isn't a meaningful date. It's only a label. The whole query:

```sql
with islands as (
  select
    member,
    swum_on,
    swum_on - row_number() over (
      partition by member
      order by swum_on)::int as island
  from (
    select distinct member, swum_on
    from swims
  ) days
)
select distinct on (member)
  member,
  min(swum_on) as first_day,
  max(swum_on) as last_day,
  count(*) as days
from islands
group by member, island
order by member, days desc, last_day desc;
```

```text
 member | first_day  |  last_day  | days
--------+------------+------------+------
 Ida    | 2026-12-01 | 2026-12-03 |    3
 Jon    | 2026-11-29 | 2026-12-02 |    4
 Kim    | 2026-12-04 | 2026-12-04 |    1
```

**The trap:** without `distinct`, the double day moves the number but not the date. Then two islands get the same label by accident, and Ida has "4 days" from the 1st to the 6th, over a gap. Jon is the test for the end of a month, which date arithmetic gets right by itself.

**Cost:** one pass to remove duplicates, then a sort. With one row per member and day in its own table, the first part disappears.

**Follow-up: "And the current streak?"** It's the island whose last day is today or yesterday. Yesterday must count, or everybody's streak is gone at midnight until they swim. If a member travels, "today" is in the member's time zone, not the server's.

### Problem 9: People you may know

A hiking app stores a friendship once, as one row with two names. "Suggest new friends for Ana, best ones first."

```sql
create table friends (a, b) as values
  ('Ana', 'Ben'), ('Ana', 'Cem'),
  ('Dia', 'Ben'), ('Cem', 'Dia'),
  ('Cem', 'Eli'), ('Ben', 'Cem');
```

#### Solution

**Ask first:** what is "best"? The number of friends in common.

A friendship works in both directions, but the row has only one. So the first step makes both. Then: my friends, their friends, without me and without the friends I have.

```sql
with links as (
  select a as me, b as friend from friends
  union
  select b, a from friends
)
select
  f2.friend as suggestion,
  count(*) as in_common,
  string_agg(f1.friend, ', ' order by f1.friend) as via
from links f1
join links f2 on f2.me = f1.friend
where f1.me = 'Ana'
  and f2.friend <> 'Ana'
  and not exists (
    select 1
    from links own
    where own.me = 'Ana'
      and own.friend = f2.friend
  )
group by f2.friend
order by in_common desc, suggestion;
```

```text
 suggestion | in_common |   via
------------+-----------+----------
 Dia        |         2 | Ben, Cem
 Eli        |         1 | Cem
```

**The traps:** without the second half of `links`, Dia is found only through Cem, because the row says Dia, Ben and not Ben, Dia. `union` instead of `union all` protects the count if someone stored a pair in both directions. Without `not exists`, the app suggests Ben and Cem, whom she already has.

**Cost:** friends times their friends. With 200 each, that's 40,000 rows for one person, which is fine. One hiking guide with 50,000 friends changes that. For a real table I'd store both directions with a primary key on `(me, friend)`, and leave very large accounts out as a bridge.

**Follow-up: "Everybody within four steps."** A recursive query that remembers whom it has seen, with a limit on the depth. The number grows fast with each step, so I'd ask what the screen really needs.

### Problem 10: Did the new version get worse

An app team counts sessions and crashes. "Show the crash rate of each version, and the change against the version before."

```sql
create table app_days (version, day, sessions, crashes)
as values
  ('2.8.0',  date '2026-11-02', 5000, 10),
  ('2.8.0',  '2026-11-03', 5000, 15),
  ('2.9.0',  '2026-11-16', 8000, 40),
  ('2.10.0', '2026-12-01', 7000, 14),
  ('2.10.0', '2026-12-02', 9000, 18),
  ('2.11.0', '2026-12-14', 50, 1);
```

#### Solution

**Ask first:** does "before" mean the lower number or the earlier date? With a hotfix for an old version, they differ. We take the number.

Step 1: one row per version. Step 2: `lag` in the order of the versions. As text, `2.10.0` comes before `2.8.0`, since `1` is smaller than `8`. So I split the text and compare whole numbers. Postgres compares arrays part by part:

```sql
with per_version as (
  select
    version,
    string_to_array(version, '.')::int[] as v,
    sum(sessions) as sessions,
    round(100.0 * sum(crashes) / sum(sessions), 2)
      as pct
  from app_days
  group by version
)
select
  version,
  sessions,
  pct,
  pct - lag(pct) over (order by v) as change
from per_version
order by v;
```

```text
 version | sessions | pct  | change
---------+----------+------+--------
 2.8.0   |    10000 | 0.25 | (null)
 2.9.0   |     8000 | 0.50 |   0.25
 2.10.0  |    16000 | 0.20 |  -0.30
 2.11.0  |       50 | 2.00 |   1.80
```

**The traps:** with `order by version`, 2.10.0 has no predecessor, and 2.8.0 is compared with 2.11.0. A version such as `2.12.0-beta` makes the cast fail, so split it off with `split_part(version, '-', 1)` and decide whether test versions belong in the chart. And don't average the daily rates: a day with 50 sessions would weigh as much as one with 9,000.

**Look at the last row.** 2 % is ten times the rate before, from **one** crash in 50 sessions. I'd show the sessions next to the rate and mark everything under, for example, 1,000 sessions as "too early".

**Follow-up: "Is 2.10.0 really better than 2.9.0?"** Not proved. Different people use them. Those who update on the first day often have newer phones. A fair comparison takes the same days and the same kind of devices, or a staged rollout in which chance decides who gets the update.

## Pitfalls and interview traps

> [!TRAP]
> **Comparing an unfinished period with finished ones.** The last week, the last cohort, today. Leave it out or mark it, in every chart with time on it.

> [!TRAP]
> **A running sum without `rows`.** The default frame adds all rows with the same sort value at once. It shows only when two times are equal, so it passes the small test.

> [!TRAP]
> **Comparing only with the row before.** For overlaps, the neighbour isn't enough, because an earlier range may be longer. Take the running maximum of the ends.

> [!TRAP]
> **Joining on values that aren't unique on both sides.** Equal amounts, equal names, equal minutes. Number both sides, or the pairs multiply.

> [!SENIOR]
> Give the rule a name and a place. "A visit ends after more than 30 minutes without a tap" will be asked by five teams. If the rule lives in five queries, there will be five numbers. Put it into one view or one model that everybody reads.

## Interview questions

### Q1. How do you approach an SQL question that you can't solve at once in an interview?

I make the words exact first. "Retention" becomes "came back on any of days 7 to 13 after the sign-up". Half of the difficulty is gone when the rule is one sentence.

Then I think backwards from the answer. One row per week, so before that I need one row per user with a yes or no, and before that the events. That gives me three steps with three grains, and I write each as a CTE with a name.

I run each step and look at the rows. If I'm stuck on one step, I take one user and do it by hand on paper, and say what I do. "I look at the time before" means `lag`.

If time gets short, I explain the missing step in words.

### Q2. What is wrong with this query? It shows the monthly 95th percentile of the response time.

```sql
select
  date_trunc('month', day) as month,
  avg(p95_ms) as p95_ms
from daily_latency
group by 1;
```

It averages percentiles, and the result isn't a percentile of anything. Suppose a quiet Sunday has 100 requests and a slow p95 of 900 ms, and a busy Monday has a million requests at 200 ms. The average says 550, although about 95 % of all requests took 200 or less.

A percentile needs the single values, or something that can be merged. So either I compute it from the raw requests of the month, or I store more than one number per day: a histogram with counts per range of milliseconds. Counts can be added, and the percentile can be read from the sum, with an error as large as one range. Many warehouses have compact types for this, called sketches.

The same thinking holds for averages and distinct users. Store sums and counts. Distinct users per day can't be added up to a month either.

### Q3. When do you use a window function, when a self join, and when a lateral join?

A window function when the row needs its neighbours in one order: the value before, the running total, the rank. It sorts once and keeps all rows, so it's usually the cheapest.

A self join when any two rows may belong together, such as two bookings that overlap. The price is the number of pairs. I always join on a column that keeps the groups small, like the room.

A lateral join when I need, for each row on the left, a small ordered search on the right: the first payment after this order, the three newest messages of this chat. With an index, it's a short lookup per row. That's good for 1,000 rows on the left and bad for 100 million.

If several are right, I name two and say why I take one for this amount of data.

### Q4. You have the start and end time of every phone call. How do you find the highest number of calls at the same moment?

I turn each call into two events: plus one at the start, minus one at the end, joined with `union all`. Then a running sum in the order of time gives the number of open calls after each event, and the maximum is the answer.

The detail is the tie. If one call ends at 10:00 and another begins at 10:00, are they at the same time? Normally not. So for equal times, the minus must come first: `order by at, delta`, with `rows unbounded preceding`, so that each event counts alone.

A call that's still running has no end. It gets only its plus one.

It costs one sort of twice the rows. The other way, a series of all minutes joined with the calls, is easier to read, but it does more work and misses peaks between two minutes.

### Q5. How do you check an SQL result when nobody can tell you the right number?

I look for other ways to the same number. First a total: do the parts add up to what a very simple query on the source gives? The sum over all visits must have as many taps as the table.

Then the number of rows after each join. If one row per order went in, one row per order must come out. A larger number means that the join multiplies.

Next I take one real customer and follow them by hand from the raw events to the result. I choose a strange one: many events, two currencies, a refund.

Then I check the edges of the time range, since most errors live in the first and last day.

Finally I ask someone who knows the business if the size is plausible. For an important number, these checks run as tests with each load.

### Q6. A daily query that builds sessions from two billion events takes 40 minutes and gets slower each week. What do you do?

I look at what it reads. If it starts from the first event ever, that's the reason for "slower each week". Yesterday's sessions don't change the ones from last year.

So I make it incremental. The table is partitioned by day. The job replaces the sessions of the last two days, and it reads a little further back, because a session can cross midnight. It must be safe to run twice, so it deletes and inserts in one transaction or overwrites the partition.

Events that arrive late are the hard part. I'd measure how late: if almost all come within three days, I recompute three days each time and accept the rest, or repair monthly.

Then I look at the plan for a sort that goes to disk, and read only the columns I need. If it's still slow, the work belongs in a column store.

### Q7. Marketing says retention is 42 %, the product team says 31 %. Both have a query. What do you do?

I don't start with who is right. I put both rules next to each other: which users, which event counts as a return, which days, which time zone, which cohorts.

Usually the difference is a definition. One counts every app start, the other a finished lesson. One takes day 7 exactly, the other days 7 to 13. One includes a cohort that isn't finished yet.

To prove it, I change one rule at a time in one query until 42 becomes 31. Then I can say: "8 points come from the event, 3 from the unfinished week."

Then the two teams choose one definition, or two with different names. It goes into one shared model with an owner. I'd also write it under the chart.

### Q8. When do you stop writing SQL and do the work in Python or another language?

SQL stays my first choice when the data is in the database and the work is filtering, joining, counting or ordering. The data doesn't move, and the engine uses its indexes and all its cores.

I change when the rule needs a state that isn't a sum or a neighbour. For example, a bank reconciliation in which one transfer may pay any combination of open bills. Or a session rule that depends on what happened in the session so far.

Other reasons are calls to other services, a library for statistics, or logic that already exists and has tests.

Often it's both: SQL reduces ten million rows to the 5,000 that matter, and Python does the difficult part on those. What I avoid is loading everything into the app to count it there.

## Recap

- Turn the word into a rule with borders: "days 7 to 13", "more than 30 minutes", "each transfer once".
- Give each step a grain and a name, and look at its rows.
- Retention: one yes or no per user, then group, only finished cohorts.
- Sessions: `lag`, a mark for each start, a running sum, then group.
- Overlap: each starts before the other ends. In a sorted list, compare with the latest end so far.
- Funnel: each step after the one before, with a time limit.
- Matching: `row_number` on both sides, `full join`, and care about the rest.
- Running balance: `rows unbounded preceding` and a complete order.
- Streaks: unique days, then date minus row number.
- Percentiles, rates and distinct counts can't be averaged or added later.
