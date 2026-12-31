---
title: Gaps, Islands and Sessions
summary: "How SQL finds what belongs together in time: streaks, sessions from events, missing days, status periods, retention and funnels, all from one idea: mark the start, then count the marks."
level: advanced
tags: [sql, postgres, window-functions, sessions, retention, funnel]
checked: 2026-12-30
---

## Overview

On 4 May, a customer writes to support: "I have walked four days in a row and your app says 2. On Sunday I even went twice."

The app has a hiking log and shows a streak, the number of days in a row. This is the core of its query:

```sql
walked_at::date
  - row_number() over (order by walked_at)::int as grp
```

This trick works as long as there is one row per day. The second walk on Sunday gave the same date a new row number. From there on, the calculation believes that a day is missing. The customer who did more lost the streak.

In a sorted list, an **island** is a run of rows that belong together: days in a row, clicks of one visit, hours above a temperature. A **gap** is the hole between two islands. SQL has no loop with a variable "are we still in the same run?", so you need a way to give all rows of an island the same number.

This page shows that one idea in several forms: streaks, app sessions from raw events, days without sales, periods of a status. Retention and funnels come at the end.

Interviewers like this family because it can't be answered by remembering a function. They want to see the steps. Then they ask about duplicates, ties and the row that has nothing before it.

## Mark the start, count the marks

### Three small steps

The walks of one customer, reduced to one row per day:

```text
    day     | gap  | starts | island
------------+------+--------+--------
 2026-05-01 | null |      1 |      1
 2026-05-02 |    1 |      0 |      1
 2026-05-03 |    1 |      0 |      1
 2026-05-04 |    1 |      0 |      1
 2026-05-07 |    3 |      1 |      2
 2026-05-08 |    1 |      0 |      2
```

1. **Look back.** `lag(day)` gives the day before, and the difference is the gap.
2. **Mark the start.** If the gap isn't 1, a new island begins here. The first row has no gap (null), and it is a start too.
3. **Count the marks so far.** A running sum of the marks stays the same inside an island and goes up at each start. That number is the island's name.

```sql
with days as (
  select distinct customer_id, walked_at::date as day
  from hikes
),
marked as (
  select
    *,
    case
      when day - lag(day) over (
        partition by customer_id order by day
      ) = 1 then 0
      else 1
    end as starts
  from days
),
numbered as (
  select
    *,
    sum(starts) over (
      partition by customer_id order by day
    ) as island
  from marked
)
select
  customer_id as cust,
  min(day) as from_day,
  max(day) as to_day,
  count(*) as days
from numbered
group by customer_id, island
order by customer_id, from_day;
```

```text
 cust |  from_day  |   to_day   | days
------+------------+------------+------
    1 | 2026-05-01 | 2026-05-04 |    4
    1 | 2026-05-07 | 2026-05-08 |    2
    2 | 2026-05-02 | 2026-05-02 |    1
```

Two details carry the weight. `distinct` makes one row per day before anything is compared. And the `case` is written so that null falls into `else`: the first row of each customer starts an island.

### The subtraction trick

For things that go up by exactly 1, like days or ticket numbers, there is a shorter way. Number the rows and subtract:

```text
    day     | rn | day - rn
------------+----+------------
 2026-05-01 |  1 | 2026-04-30
 2026-05-02 |  2 | 2026-04-30
 2026-05-03 |  3 | 2026-04-30
 2026-05-04 |  4 | 2026-04-30
 2026-05-07 |  5 | 2026-05-02
 2026-05-08 |  6 | 2026-05-02
```

While the days go up by one, both columns grow at the same speed, and the difference stays the same. After a gap, the difference jumps. The date in the last column is only a label to group by. The `::int` in the query is needed because `row_number` returns a `bigint`, and Postgres has no `date - bigint`.

Now the bug from the opening, with the second walk on 3 May still in the data:

```text
    day     | rn | day - rn
------------+----+------------
 2026-05-01 |  1 | 2026-04-30
 2026-05-02 |  2 | 2026-04-30
 2026-05-03 |  3 | 2026-04-30
 2026-05-03 |  4 | 2026-04-29   <- same day, new number
 2026-05-04 |  5 | 2026-04-29
```

The repair is one row per day first, with `distinct`. `dense_rank()` in place of `row_number()` also works, because equal days share a number, but then you must count `distinct` days at the end.

Which of the two should you use? The marks work for **any** rule: more than 30 minutes, another status, a value above a limit. The subtraction works only for steps of one. I'd learn the marks first.

### Sessions from events

A phone sends events, not visits. A **session** is a decision: events of one person belong together while the pause between them is at most, say, 30 minutes. It is the same three steps with another rule. Goran, customer 7, opened the app twice on 28 April:

```text
 id |     name     |  at   |   gap    | session
----+--------------+-------+----------+---------
  5 | app_open     | 18:00 | null     |       1
  6 | view_product | 18:01 | 00:01:00 |       1
  7 | app_open     | 21:15 | 03:14:00 |       2
  8 | view_product | 21:16 | 00:01:00 |       2
```

This version counts the starts directly, with a filter, and then makes one row per session:

```sql
with steps as (
  select
    *,
    occurred_at - lag(occurred_at) over (
      partition by customer_id order by occurred_at, id
    ) as gap
  from events
  where customer_id is not null
),
numbered as (
  select
    *,
    count(*) filter (
      where gap is null or gap > interval '30 minutes'
    ) over (
      partition by customer_id order by occurred_at, id
    ) as session_no
  from steps
)
select
  customer_id as cust,
  session_no as session,
  min(occurred_at)::time as started,
  count(*) as events,
  max(occurred_at) - min(occurred_at) as length,
  bool_or(name = 'checkout') as bought
from numbered
group by customer_id, session_no
order by customer_id, session_no;
```

```text
 cust | session | started  | events |  length  | bought
------+---------+----------+--------+----------+--------
    1 |       1 | 17:20:00 |      4 | 00:09:00 | t
    3 |       1 | 10:00:00 |      4 | 00:09:00 | t
    7 |       1 | 18:00:00 |      2 | 00:01:00 | f
    7 |       2 | 21:15:00 |      2 | 00:01:00 | f
```

Things to say about it:

- The length ends at the last **event**. Somebody who reads one page for ten minutes has a session of 0 seconds.
- Events without a customer are left out. All anonymous visitors in one partition would look like one very busy person. Use a device id for them.
- Several people or phones on one account mix their events. Partition by device if that matters.
- 30 minutes is a habit of web analytics. A navigation app may need another limit.

### Late events change old sessions

A phone without a network sends its events hours later. One late event can glue two sessions together:

```text
stored:  18:00  18:01              18:50    21:15  21:16
         [ session 1 ]             [ 2 ]    [  session 3 ]

late:    18:00  18:01     18:25    18:50    21:15  21:16
         [        session 1            ]    [  session 2 ]
```

The pause from 18:01 to 18:50 was 49 minutes. With an event at 18:25, both parts are below 30. So session numbers aren't stable, and they are a poor key to store. If other tables need to point to a session, build an id from the customer and the first event, and expect that some sessions disappear when late events arrive.

It also means that a nightly job can't look at one day alone. A visit from 23:50 to 00:10 becomes two sessions if you cut at midnight. Reload a few days each night, and read some hours more on both sides, so that no visit is cut.

### Periods of a status

Rows of a log often repeat the same status. Turn them into periods: keep the rows where the status **changed**, then read the end from the next row.

```sql
with changes as (
  select
    *,
    status is distinct from lag(status) over (
      partition by order_id order by at
    ) as changed
  from order_status_log
)
select
  status,
  at as since,
  lead(at) over (partition by order_id order by at) as until
from changes
where changed
order by order_id, at;
```

```text
 status  |         since          |         until
---------+------------------------+------------------------
 new     | 2026-04-10 07:45:00+00 | 2026-04-10 07:46:00+00
 paid    | 2026-04-10 07:46:00+00 | 2026-04-11 09:00:00+00
 shipped | 2026-04-11 09:00:00+00 | 2026-04-13 10:00:00+00
 paid    | 2026-04-13 10:00:00+00 | null
```

The log had two `paid` rows, at 07:46 and 07:50, and they became one period. The order went back to `paid` later, and that is a period of its own. `group by status` would have mixed the two.

`is distinct from` treats null as a value, so the first row counts as a change. With `<>` the comparison would be null, and the first period would be lost. The order of evaluation helps too: `lead` runs after `where changed`, so it sees only the changes.

## In practice

### Gaps: show what isn't there

To find missing numbers, look at the next one. Invoices 1, 2, 3, 6, 7 and 10 exist:

```sql
select no + 1 as gap_from, next_no - 1 as gap_to
from (
  select no, lead(no) over (order by no) as next_no
  from invoices
) t
where next_no > no + 1;
```

```text
 gap_from | gap_to
----------+--------
        4 |      5
        8 |      9
```

For days, a report should usually show the empty ones with a zero. The rows don't exist, so nothing in the table can produce them. Generate the calendar and left join to it:

```sql
with days as (
  select generate_series(
    date '2026-04-01', date '2026-04-04', interval '1 day'
  )::date as day
)
select d.day, count(o.id) as orders
from days d
left join orders o
  on o.placed_at >= d.day
  and o.placed_at < d.day + 1
group by d.day
order by d.day;
```

```text
    day     | orders
------------+--------
 2026-04-01 |      1
 2026-04-02 |      0
 2026-04-03 |      1
 2026-04-04 |      0
```

`count(o.id)` gives 0 for an empty day. `count(*)` would give 1, because the left join makes a row.

### Merging ranges that overlap

A mountain hut has closures, entered by different people. Which periods is it really closed?

```text
 id |   starts   |    ends    | end before | biggest so far
----+------------+------------+------------+----------------
  1 | 2026-06-01 | 2026-06-10 | null       | null
  2 | 2026-06-03 | 2026-06-05 | 2026-06-10 | 2026-06-10
  3 | 2026-06-08 | 2026-06-12 | 2026-06-05 | 2026-06-10
  4 | 2026-06-20 | 2026-06-22 | 2026-06-12 | 2026-06-12
```

Look at row 3. It starts after the end of row 2, so `lag(ends)` would open a new island. But closure 1 is still running. So compare with the **largest end so far**, not with the previous one:

```sql
with seen as (
  select
    *,
    max(ends) over (
      order by starts, id
      rows between unbounded preceding and 1 preceding
    ) as max_end
  from closures
),
numbered as (
  select
    *,
    count(*) filter (
      where max_end is null or starts > max_end
    ) over (order by starts, id) as island
  from seen
)
select min(starts) as closed_from, max(ends) as closed_to
from numbered
group by island
order by closed_from;
```

```text
 closed_from | closed_to
-------------+------------
 2026-06-01  | 2026-06-12
 2026-06-20  | 2026-06-22
```

Decide what "touching" means. If one closure ends on the 12th and the next starts on the 13th, is that one period? For whole days, probably yes: then the rule is `starts > max_end + 1`. Postgres can also do the whole job with `range_agg` over date ranges.

### Retention

**Retention** asks how many people come back. Put each customer in a **cohort**, the month of the first order. Then look at which later months they were active in.

```sql
with firsts as (
  select
    customer_id,
    date_trunc('month', min(placed_at) at time zone 'UTC')::date
      as cohort
  from orders
  where status <> 'cancelled'
  group by customer_id
),
activity as (
  select distinct
    customer_id,
    date_trunc('month', placed_at at time zone 'UTC')::date
      as month
  from orders
  where status <> 'cancelled'
)
select
  f.cohort,
  count(distinct f.customer_id) as size,
  count(*) filter (where a.month = f.cohort) as m0,
  count(*) filter (
    where a.month = f.cohort + interval '1 month') as m1,
  count(*) filter (
    where a.month = f.cohort + interval '2 months') as m2
from firsts f
join activity a using (customer_id)
group by f.cohort
order by f.cohort;
```

```text
   cohort   | size | m0 | m1 | m2
------------+------+----+----+----
 2026-03-01 |    4 |  4 |  2 |  1
 2026-04-01 |    1 |  1 |  0 |  0
```

Of four people from March, two came back in April and one in May. `activity` has one row per person and month, so nobody is counted twice. The `m0` column must equal `size`: a free check.

The zero under `m2` for April is a lie. That month is June, and the data ends on 1 May. A cohort that hasn't had the time yet must show **nothing**, not 0. May is only one day old, so April's `m1` and March's `m2` aren't final either. Leave out months that aren't complete.

### Funnel

A **funnel** counts how many people get to each step. The order matters: viewed, **then** added to the cart, **then** paid. So each step looks for the first event after the step before:

```sql
with viewed as (
  select customer_id, min(occurred_at) as at
  from events
  where name = 'view_product' and customer_id is not null
  group by customer_id
),
added as (
  select v.customer_id, min(e.occurred_at) as at
  from viewed v
  join events e
    on e.customer_id = v.customer_id
    and e.name = 'add_to_cart'
    and e.occurred_at > v.at
    and e.occurred_at < v.at + interval '1 day'
  group by v.customer_id
)
select
  (select count(*) from viewed) as viewed,
  (select count(*) from added) as added;
```

With a third CTE for `checkout` after `added`, the result for Tarn is 3, 2, 2.

The limit has a catch: the day is counted from the **first** view only. Somebody who looked on Monday, then looked again and bought on Friday, isn't counted. If that matters, run the funnel per session.

The short version takes `min(...)` of each event name per person and compares the three times. It fails for somebody who put a thing in the cart, went back to look at a product, and added another one. Their first `add_to_cart` is before their first `view_product`, so they drop out, although they did everything in order later.

> [!NOTE]
> **Coming from mobile or backend:** if you have sent `trackEvent` calls from an app, this is the other end of them. Missing user ids, wrong phone clocks and events sent twice all arrive here. Use the server's receive time to notice phones with a wrong clock.

## Pitfalls and interview traps

> [!TRAP]
> **Two rows for one day.** The trick "date minus row number" needs exactly one row per person and day. A second row splits the island. Reduce to distinct days first.

> [!TRAP]
> **The first row has no neighbour.** `lag` gives null, and `gap > 30 minutes` is then null, not true. Handle null in the condition, or the first session gets the number 0 or disappears.

> [!TRAP]
> **Forgetting `partition by` in one of the two windows.** Then a new customer continues the island of the one before. Both the `lag` and the running count need the same partition and order.

> [!TRAP]
> **`lag(end)` for overlapping ranges.** A short range inside a long one hides the long one. Compare with the largest end so far.

> [!TRAP]
> **Whose day is it?** A walk at 00:30 in Berlin is still yesterday in UTC. For a streak, convert to the user's time zone before you cut to a date, and store the zone that was used.

## Interview questions

### Q1. What is a gaps-and-islands problem?

It's any question about runs in ordered data. An island is a run of rows that belong together, for example days in a row with a login. A gap is the space between two runs.

Typical questions are: the longest streak of each user, sessions from click events, how long a machine was in one state, or which invoice numbers are missing.

The general solution has three steps. With `lag` I look at the previous row. I mark a row as a start if it doesn't belong to the one before. Then a running sum over the marks gives every row of an island the same number. After that it's a normal `group by` on that number, with `min`, `max` and `count`.

For gaps, I look at the next row with `lead` and keep the places where the distance is larger than expected.

### Q2. Find each user's longest streak of daily logins. How do you do it?

First I reduce the table to one row per user and day, with `select distinct user_id, login_at::date`. I ask which time zone defines the day.

Then I subtract the row number from the date: `day - row_number() over (partition by user_id order by day)::int`. For days in a row this value is constant, so I group by user and that value, and count the rows. That gives every streak with its start and end.

At the end I take the maximum per user. If they also want the dates of the longest streak, I use `row_number` over the streaks, ordered by length and then by the latest start.

I'd mention a common bug: without `distinct`, a user who logs in twice on one day loses the streak, because the row number moves and the date doesn't.

### Q3. How do you build sessions from raw events in SQL?

I sort the events of each user by time and take the difference to the previous event with `lag`. If the difference is null or above the limit, say 30 minutes, a session starts there. A running count of these starts is the session number. Then I group by user and session number to get start, end, number of events and whether the visit ended in a purchase.

The details I'd raise:

- The limit is a product decision, and it should be written down once.
- Ties in time need a second sort column, or the order of events isn't stable.
- Anonymous events need a device id, or they all fall into one partition.
- Late events can join two sessions, so I recompute the last days.
- The length is measured to the last event, so a visit with one event has length zero.

### Q4. What is wrong with this session query?

```sql
select
  user_id,
  occurred_at,
  sum(case when occurred_at - lag(occurred_at) over (
        partition by user_id order by occurred_at
      ) > interval '30 minutes' then 1 else 0 end)
    over (order by occurred_at) as session_no
from events;
```

There are two problems. The first is that a window function can't be nested in another one: Postgres answers `window function calls cannot be nested`. The `lag` must be calculated in a CTE first.

The second would survive that repair. The outer window has no `partition by user_id`. The marks of all users are then counted together, so a new session of one user raises the number of everybody else in the middle of their visit. Their sessions break into pieces.

I'd use the same partition and order in both windows, and add the event id as a tie-breaker.

### Q5. A report must show sales for every day, including days without any. How?

`group by day` can only return days that have rows. The missing days must come from somewhere else.

I generate a list of days with `generate_series`, or use a calendar table, and left join the orders to it. Then I group by the calendar's day and wrap the sum in `coalesce(..., 0)`.

Two mistakes are common. `count(*)` gives 1 for an empty day, because the left join creates a row, so I count a column from the orders. And a filter such as `where o.status = 'paid'` removes the empty days again, because the status is null there. It belongs in the `on` condition.

For a report per day **and** country, I first cross join days with countries, so that every pair exists.

### Q6. How do you calculate cohort retention, and what makes the numbers misleading?

I find each user's first activity and cut it to a week or a month: that is the cohort. I reduce the activity to one row per user and period. Then I join both and count users per cohort and per distance from the start. Divided by the cohort's size, that is the retention.

What misleads people:

- **Young cohorts.** The last ones haven't had time to come back. Their zeros must be empty, or the chart seems to fall.
- **What counts as active.** Opening the app from a push message by accident isn't the same as using it.
- **Definition of day 7.** Exactly on day 7, or any time in days 7 to 13? Both are used, and they give very different numbers.
- **Small cohorts.** With 12 people, one person is 8 points.
- **A changing mix.** A campaign brings many casual users, and the total falls although each channel is stable.

> [!SENIOR]
> I ask what decision the number is for. If it's "did the new onboarding help?", cohorts before and after differ in many ways, and an experiment with two groups answers it better.

### Q7. How do you write a funnel in SQL so that the order of steps is respected?

For each user I find the time of step one. For step two I look for the first matching event **after** that time and within a limit, for example one day. Step three starts from the time of step two. Each step is a CTE that joins the previous step with the events. The counts of the CTEs are the funnel.

Counting users who have each event at some time ignores the order. Then somebody who bought first and looked later counts as converted by the look.

I also ask for the unit. Per user, per session or per product give different rates. A person who views ten products and buys one is 100% per user and 10% per product view.

### Q8. Sessions are recalculated every night. What can go wrong, and how do you design the job?

Three things: visits over midnight, late events and stable ids.

If the job reads one day only, a visit from 23:50 to 00:10 is cut in two. So I read some hours before and after the day, and assign each session to the day of its **first** event.

Late events arrive from phones that were offline. I measure how late they usually are, for example 99% within three days, and rebuild the last three days each night by replacing those partitions.

The session number changes when an earlier event arrives, so I don't use it as a key. An id made from the user and the time of the first event is better. It still changes when an event arrives before the first one. Tables that refer to sessions are rebuilt for the same days.

> [!SENIOR]
> I'd publish a note with the metric: "numbers of the last three days can still move". It costs one line on the dashboard.

### Q9. How does this pattern perform on a billion events?

The windows need each user's events together and in time order. That is a big sort, and in a distributed engine also a shuffle, which moves all rows of a user to one worker.

I reduce the work before the sort: only the days I rebuild, only the columns I need, no JSON properties. If the table is partitioned by day, the engine reads only those partitions.

Then there is **skew**. One user id with a hundred million rows, a test robot or the value for "not logged in", keeps one worker busy while the others wait. I filter such ids or handle them separately.

The two windows, `lag` and the running count, have the same partition and order, so the data is sorted once.

### Q10. In an interview you get "find users active on 3 consecutive days". Write it down fast. What is the shortest correct way?

With one row per user and day, I can look two rows back. If that row is exactly two days earlier, the three days are consecutive:

```sql
with days as (
  select distinct user_id, login_at::date as day
  from logins
),
checked as (
  select
    user_id,
    day,
    lag(day, 2) over (partition by user_id order by day) as two_back
  from days
)
select distinct user_id
from checked
where day - two_back = 2;
```

The days are distinct and sorted. Between a day and the row two places before it there is exactly one other row, so a distance of 2 leaves no hole.

For a fixed small number, this is my first choice. If they ask for the length of the streak, I change to the islands solution: day minus row number, then group.

### Q11. Two teams report different numbers of sessions for the same day. How do you settle it?

I compare definitions before I compare SQL. For sessions there are at least five choices: the pause that ends a visit, user or device, whether background events count, which clock is used (phone or server), and which day a visit over midnight belongs to.

Then I take one user with many events and put both results side by side. A single example usually shows the rule that differs. Totals rarely do.

Next I check the data: does one team filter robots and test accounts, does one remove duplicate events, was one table loaded before the late events came in?

> [!SENIOR]
> The result shouldn't be a winner but one shared sessions table with a written definition and an owner. If marketing needs its own rule, it becomes a second metric with a **different name**.

## Problem solving

### Problem 1: Longest and current streak

From `hikes(customer_id, walked_at)`, return for each customer the longest streak and the current one on 8 May 2026. A streak is still alive if the last walk was yesterday.

#### Solution

Build the islands once and take two maximums from them:

```sql
with days as (
  select distinct customer_id, walked_at::date as day
  from hikes
),
marked as (
  select
    *,
    day - row_number() over (
      partition by customer_id order by day
    )::int as grp
  from days
),
streaks as (
  select customer_id, max(day) as to_day, count(*) as days
  from marked
  group by customer_id, grp
)
select
  customer_id,
  max(days) as longest,
  coalesce(
    max(days) filter (where to_day >= date '2026-05-08' - 1), 0
  ) as current
from streaks
group by customer_id
order by customer_id;
```

```text
 customer_id | longest | current
-------------+---------+---------
           1 |       4 |       2
           2 |       1 |       0
```

"Alive if yesterday" is a product rule: at 9 in the morning nobody has lost a streak yet. In production, `walked_at::date` would become `(walked_at at time zone c.time_zone)::date`, and "today" must use the same zone.

### Problem 2: The fridge that was too warm

A sensor in a clinic's fridge reports every 10 minutes. Medicine is at risk when the temperature is above 8 degrees for at least 20 minutes without a break. Return those periods with their highest value.

```text
  at   | celsius
-------+---------
 10:00 |       5
 10:10 |       9
 10:20 |     9.5
 10:30 |       6
 10:40 |     8.6
 10:50 |     8.9
 11:00 |     9.1
 11:10 |       7
```

#### Solution

The rule for a new island is "warm changed". Number all islands, warm and cold, and then keep the warm ones that are long enough:

```sql
with flagged as (
  select
    at,
    celsius,
    celsius > 8 as warm,
    (celsius > 8) is distinct from
      lag(celsius > 8) over (order by at) as changed
  from temps
),
numbered as (
  select
    *,
    count(*) filter (where changed) over (order by at) as island
  from flagged
)
select
  min(at)::time as from_time,
  max(at)::time as to_time,
  max(celsius) as peak
from numbered
where warm
group by island
having max(at) - min(at) >= interval '20 minutes';
```

```text
 from_time | to_time  | peak
-----------+----------+------
 10:40:00  | 11:00:00 |  9.1
```

The period at 10:10 has two readings and lasts 10 minutes by this measure. But is it 10? The fridge could have been warm from 10:01 to 10:29. For medicine I'd measure from the last cold reading to the next cold one, which gives 30 minutes, and let a person decide.

Also ask what a **missing** reading means. If the sensor was silent from 10:20 to 12:00, this query sees two neighbours and joins them. Add a second reason for a new island: a pause of more than 15 minutes. And silence itself should raise an alarm.

## Recap

- Islands: look back with `lag`, mark each start, and count the marks so far.
- `day - row_number()` is a shortcut for steps of one. It needs one row per day.
- The first row has no neighbour: treat null as a start.
- Both windows need the same partition and the same complete order.
- Sessions are islands with a time limit. Late events can join two of them, so rebuild the last days.
- For status periods, keep the changes and read the end with `lead`.
- Days without data must be generated. For overlapping ranges, compare with the largest end so far.
- Retention: one row per person and period, and leave young cohorts empty.
- Funnels: each step must come after the step before.
