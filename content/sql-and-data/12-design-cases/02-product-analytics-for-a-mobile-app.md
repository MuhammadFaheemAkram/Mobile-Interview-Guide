---
title: Product Analytics for a Mobile App
summary: "From an event on a phone to a chart that people trust: events that arrive a week late, a nightly rebuild of eight days, one small table that saves most of the bill, and a renamed event that emptied a chart."
level: senior
tags: [data-engineering, analytics, events, mobile, system-design]
checked: 2026-12-30
---

## Overview

Lessons finished per day in a language app, in thousands. The chart is opened on the morning of 15 December:

```text
event_date   lessons
2026-12-09     19937
2026-12-10     19798
2026-12-11     19658
2026-12-12     19624
2026-12-13     18893
2026-12-14     17633
```

On the 14th, version 8.6 went out. The product manager writes "minus twelve percent since the release" and asks for a rollback.

A week later, the same query for the same six days says 20040, 20005, 19969, 20117, 19816, 19980. Nothing had happened. Phones had been in flight mode, in a drawer or closed, and sent their events later. **The last point of this chart drops every single morning.** On the 7th, before the release, it had dropped by the same amount.

So here is the round:

> "Our language app has four million users a day. Design the analytics, from the event in the app to the dashboards of the product team."

It sounds like a question about volume. It's mainly a question about time: a day isn't finished when it's over. Interviewers push on late and double events, on what a chart costs, on events that change their name with a release, and on "who was active?" when the same person has two phones.

The app's side, meaning the queue on the phone, event ids and wrong clocks, is the case Analytics SDK in the System Design track. This page starts where that one ends: at the log on the server. The six steps come from The Data Design Framework.

## Step 1: Ask first

| You ask | They answer | What it changes |
| --- | --- | --- |
| Who decides what with it? | Six product teams: keep, change or drop a feature. Weekly | Daily tables, made for questions that nobody knows yet |
| By when? | 8:00 for yesterday. On release days, sooner | A nightly job, plus one small fast path |
| How wrong may it be? | 1% is fine, if it's equally wrong each day | No comparison to the cent, but comparisons must be fair |
| What is an "active user"? | "Somebody who opened the app?" | They want "finished a card". One definition, written down |
| How late can events be? | The SDK drops events older than 7 days | A day is final after 8 days |
| What may we collect? | Only after consent. Users can ask for deletion | No free text in events. Raw data with a short life |

The third answer is worth repeating to the interviewer. Product analytics always loses some events. A steady loss does little harm. A loss that changes with a release or a country does, because it looks like behaviour.

**Out of scope:** revenue (it comes from the server that took the payment, never from app events), crash reports, and running experiments.

## Step 2: Sums that decide something

How large is an event? I generated a million of them with a name, ids, version, country, device, time and four properties, and wrote them in three formats: 353 bytes each as JSON, 86 as gzipped JSON, 44 as Parquet, a file format that stores each column together. Real events differ, so measure one real day.

```python
users, per_user = 4_000_000, 60                # a day
events = users * per_user
print(f"{events / 1e6:.0f} million a day, {events / 86400:,.0f} a second on average")
print(f"raw, gzip: {events * 86 / 1e9:.0f} GB a day, "
      f"clean, Parquet: {events * 44 / 1e9:.1f} GB a day")
kept = 30 * events * 86 + 395 * events * 44    # 30 days raw, 13 months clean
print(f"kept: {kept / 1e12:.1f} TB, {kept / 1e12 * 23:.0f} dollars a month")

per_byte = 6 / 2**40              # suppose 6 dollars per TiB read, uncompressed
big = 90 * events * (8 + 14 + 8) * per_byte    # day, name, user id
small = 90 * users * (8 + 8) * per_byte        # one row per user and day
print(f"one chart over 90 days: {big:.2f} from events, {small:.3f} from user days")
print(f"300 views a day: {big * 9000:,.0f} or {small * 9000:,.0f} a month")
night = 9 * events * 353 * per_byte            # nine days of raw JSON
print(f"rebuild each night: {night:.2f}, {night * 30:.0f} a month")
```

```text
240 million a day, 2,778 a second on average
raw, gzip: 21 GB a day, clean, Parquet: 10.6 GB a day
kept: 4.8 TB, 110 dollars a month
one chart over 90 days: 3.54 from events, 0.031 from user days
300 views a day: 31,825 or 283 a month
rebuild each night: 4.16, 125 a month
```

What I take from it:

- **Storing is cheap, reading is not.** *One popular chart on the `events` table costs more than everything else together. So charts never read events.*
- **3,000 a second on average**, perhaps 10,000 in the evening. *That's fine for a log such as Kafka or a managed queue. The nightly part doesn't care about peaks.*
- **Building nine days again each night costs 4 dollars.** *So I can afford the simple way to handle late events, and don't need a clever one.*

> [!NOTE]
> In my test files, one column took almost half of the Parquet space: the random event id, 21 of 44 bytes. Random values hardly compress, while the event name took nearly nothing. The id is needed for as long as doubles can arrive. After that, no chart needs it. For old months, you could drop it.

## Step 3: What is one row?

| Table | One row is | The day it counts for |
| --- | --- | --- |
| `raw_events` | One event as received. The same event can be there twice | `received_date`, the day of arrival |
| `events` | One event, once | `event_date`, the day it happened, in UTC |
| `user_days` | One user on one day on which they were active | `event_date` |
| `daily_counts` | One event name, platform, version and country on one day | `event_date` |

The two dates are the heart of this design. Raw is split by the day of **arrival**, because then a finished day of raw never changes again. Clean is split by the day it **happened**, because that's what people ask. Splitting a table by day, so that a query reads only the days it needs, is called partitioning.

`user_days` is the workhorse. Active users per day, week and month, and how many come back after seven days: all of these need only "who was active when". The table has 4 million rows a day instead of 240 million. It can't be made smaller by adding up, because the same person is active on many days. In my small sample, the seven daily counts of a week add up to 88,481, and the week had 19,985 different users.

**Who is a user?** Before the login, only the install has an id. After it, there's an account. I store both in each event and use the account if there is one, otherwise the install. When a person logs in on their second day, day one belongs to the install. I can link the two for days that are still open. For older days I leave it, because nobody wants last quarter's numbers to move each night.

Which day is it, UTC or the user's own? For company charts I take UTC, so every country is cut at the same moment. For "a streak of 30 days", the user's own day is the right one, and the app sends its time zone with each event.

## Step 4: The drawing

```mermaid
flowchart TD
  P["Phones"] --> I["Intake and log"]
  I -->|1| R["Raw files"]
  I -->|fast| F["Fast counts"]
  R -->|1 and 2| E["Events, by day"]
  X["Deletions"] -->|3| E
  E -->|1| U["User days, counts"]
  U --> D["Dashboards"]
```

1. **Daily.** The intake writes batches to the log and answers. A loader writes files every few minutes, into the folder of the day of arrival. After midnight UTC, one job builds the last eight days of `events` again, then the small tables from it.
2. **Repair.** The same job, with other days as a parameter.
3. **Forget.** A deletion request goes into a list. The nightly job leaves these users out of the eight days, and once a week a second job removes them from older days. Raw files aren't touched, because they're deleted after 30 days anyway. So whatever is in raw today is gone in 30 days. A lawyer should confirm that this is fast enough.

**The fast path** is small on purpose. On release days, a counter for ten event names per version is updated every five minutes. It doesn't remove doubles, it isn't stored for long, and the page says so. It answers one question: does anything in the new version look dead?

**Trace one event.** At 22:50 on Monday, Rosa finishes a lesson in a train. Her phone has no network until Wednesday, 7:10. The event arrives with its age, and the server computes Monday 22:50. It's stored under Wednesday in raw. In the night to Thursday, the job builds the eight days from Wednesday to Wednesday, and Monday gets one more lesson.

## Step 5: Decisions with a price

### Rebuild eight days, every night

| On the card | |
| --- | --- |
| Choice | Delete the last eight event days and build them from raw |
| Refused | Append what arrived yesterday. Doubles from different days stay in, and a second run doubles everything |
| Refused | Wait eight days and then build once. Correct, and nobody will wait |
| Price | About 4 dollars a night, and the numbers of a week move |
| I'd change my mind | If raw grows tenfold. Then a merge that touches only new ids |

```sql
insert into events
with once as (
  select event_id, name, user_id, event_at, received_at
  from raw_events
  where received_date between $first::date - 1 and $day
  qualify row_number() over (
    partition by event_id order by received_at) = 1
)
select event_at::date, event_id, name, user_id,
  event_at, received_at
from once
where event_at::date between $first and $day
```

Version, platform and country are left out here to keep it short. A `delete` for the same days runs before it, in one transaction. `$day` is the day to finish, `$first` is seven days earlier. I ran it for 24 days with 480,000 invented events, of which 3% were sent twice. Each id ended up in the table once, and a second run of the last day changed nothing.

One detail is easy to miss: `$first::date - 1`. The server computes the event's time from its age, so two copies of one event can get different times. Usually it's milliseconds. If the phone restarted in between and its clock was corrected, it can be minutes.

Say the first copy is dated 23:58 and arrives at 23:59. The answer gets lost, and the second copy is dated 0:01 of the next day. If the job reads only its own eight days, it finds the second copy, while the first already sits in the day before, which is closed. Then the lesson counts twice. So read one more day of raw, remove doubles **first**, and filter the days afterwards.

> [!SENIOR]
> The window isn't a guess, it's a contract between two teams. The phone deletes events older than 7 days, so the job looks back 8. If the app team changes 7 to 14 "to lose fewer events", this job silently ignores the second week. Put the number in one shared setting, and let the job count events that arrive older than allowed.

### Make fresh days comparable

How much of a day has arrived? Measured on the sample:

| Read after | Share of the final number |
| --- | --- |
| The same night | 88.2% |
| One day later | 95.3% |
| Two days | 97.8% |
| Seven days | 100% |

There are three honest ways to show yesterday. Draw the last days in grey. Or divide by the usual share, which is quick and wrong as soon as a release changes how phones send. The best one for a decision is to **compare days at the same age**:

```sql
select event_date,
  count(*) filter (
    where received_at::date <= event_date) as by_midnight,
  count(*) as today
from events
where event_date in ('2026-12-07', '2026-12-14')
group by event_date
order by event_date
```

```text
event_date   by_midnight   today
2026-12-07         17604   19999
2026-12-14         17633   19980
```

Read the first number column. By midnight of the release day, 17,633 thousand lessons had arrived. A week earlier, at the same age, it was 17,604. The release changed nothing, and we know it on the first morning. This works because each row still has `received_at`. Without that column, the question can't be answered at all.

### Say no at the right place

An event that nobody described is a number that nobody can explain. So the teams keep a **tracking plan**: a file in the app's repository with each event, its properties, their types and an owner.

Where do you check it? **At build time:** the event functions are generated from the file, so a typo doesn't compile. **At the intake:** no. If the server refuses unknown events, one forgotten line in a file loses real data from phones that you can't update. **In the nightly job:** unknown names go into a quarantine table with a count, and the owner gets a message.

The price is a review for each new event. Teams complain in the first month. After that, they stop asking what `click_2` means.

## Step 6: When it's wrong

### The event that changed its name

In October, in version 8.4 on Android, somebody tidied up and renamed `lesson_done` to `lesson_completed`. All jobs are green. The dashboard shows Android lessons sinking over days, because users update slowly. It looks like people losing interest.

On the first day the total is only 4% below last week's, which looks like an ordinary Thursday. A comparison with last week finds it after two or three days, when enough phones have the new version. A comparison **inside each version** finds it on the first day:

```sql
select app_version,
  count(*) filter (where name = 'lesson_started') as started,
  count(*) filter (where name = 'lesson_done') as done
from events
where platform = 'android'
  and event_date = '2026-10-08'
group by app_version
order by app_version
```

```text
app_version  started   done
8.3.1           6393   4136
8.4.0            246      0
```

In 8.4, almost 250 lessons were started and none was finished. The check that runs every night: for each pair of events that belong together, compare the ratio of a new version with the version before. If it falls by more than 30%, somebody gets a message with the version in it.

### The repair

You can't fix the phones. Version 8.4 will send the new name for years. So the data platform learns that both names mean the same:

```sql
insert into event_names
  (raw_name, name, valid_from_version)
values ('lesson_completed', 'lesson_done', '8.4.0');
```

The clean step joins this small table by `raw_name`, and keeps the original in a column of that name. The version is only a note for people: compared as text, 8.10.0 comes before 8.4.0. Then the affected days are built again. In the sample, the three days from the release on went from 4136, 3737 and 3293 back to 4295, 4253 and 4251.

Which source does the repair read? Raw goes back 30 days. For older days the repair starts from `events`, and that works only because `raw_name` was kept. For a mistake in how time was computed, 30 days would be the end of what can be repaired. Say this limit aloud: a short life for raw data is good for privacy and bad for repairs.

After a backfill, write a line on the chart itself: "8 to 10 October corrected on the 18th". Somebody has a screenshot of the old numbers.

### Other failures

| What fails | What people see | Who notices |
| --- | --- | --- |
| A release sends each event twice with two ids | "Engagement doubled" | Events per active user and version |
| The loader stops at 14:00 | Yesterday is far too low | Files per hour, checked before the job |
| A bot opens 80,000 installs | New users up, return after a week down | New installs with one event, per country |
| Consent dialog changes | All numbers fall by a tenth | Share of users who agreed, as a chart of its own |

**What I gave up.** No live numbers except ten counters. The last week moves a little. Users who refuse are invisible, so this counts behaviour and not people. For the number of paying customers, ask the shop's own database.

> [!NOTE]
> **Coming from mobile or backend:** you've written the other end of this. A flaky network taught you to give each request an id and to retry. Here you see those retries in bulk: doubles, a tail of a week, and a server that has to be as patient as your phone was.

## Pitfalls and interview traps

> [!TRAP]
> **Splitting raw data by the time of the event.** Then late events change old folders for a week, no folder is ever finished, and a repair must guess what changed. Raw goes by arrival, clean by event time.

> [!TRAP]
> **Adding up daily users.** Seven days of 4 million aren't 28 million weekly users. Distinct counts can't be added, so keep one row per user and day and count again for each period.

> [!TRAP]
> **Judging a release by yesterday's point.** The newest day is incomplete every day. Compare days at the same age, or compare the new version with the old one on the same day.

> [!TRAP]
> **Letting dashboards read the events table.** It works with a thousand users. Later, a page that refreshes itself on a screen in the kitchen becomes the largest line of the bill.

> [!TRAP]
> **Refusing unknown events at the door.** The phone treats a refused event as finished and deletes it. A small mistake in a config file becomes data that nobody can bring back. Accept, set aside, tell the owner.

## Interview questions

### Q1. Design product analytics for an app with four million daily users. Give me the overview in two minutes.

First I'd ask what the teams decide with it and how wrong it may be. Suppose weekly product decisions, and 1% is fine if it's steady.

Four million users with 60 events are 240 million a day, about 3,000 a second. The intake writes them to a log. A loader stores files by day of arrival, unchanged, for 30 days.

Each night a job builds the last eight event days again: remove doubles by event id, sort by the day it happened, translate old names. Eight days, because the phones drop events older than seven.

From that I make one small table with one row per user and active day, and daily counts per event and version. Dashboards read only these.

The parts I'd discuss further are the fair comparison of fresh days, events that change with a release, and deletion. For release days there's a small live counter for ten events. Everything else can wait for the morning.

### Q2. Why does the last day in an app analytics chart always look lower, and what do you do about it?

Because phones send late. Some are offline, some are closed before the batch goes out, and a few send days later. If a day is read on the next morning, perhaps 88% of its events have arrived.

I'd measure that share from the data: for finished days, how much had arrived after zero, one, two days? That needs the time of arrival on every row.

In the chart, the open days are grey. For decisions I compare days at the same age: yesterday as it stood at midnight with the same weekday of last week as it stood at midnight. That's fair on the first morning.

I could also divide by the usual share. It's fine for a rough view. But if the new version sends less often, the share itself changes, and then the correction hides exactly the thing I'm looking for.

### Q3. Events can arrive twice and up to seven days late. How do you load them?

Raw is stored by the day of arrival and never changed. The clean table is split by the day it happened.

Each night I take the last nine arrival days, keep the first copy per event id, and then keep only the events of the last eight days. I delete those eight days from the clean table and insert the new ones, in one transaction. So the job can run again at any time.

Why nine and not eight? Two copies of an event can get slightly different times, because the server works the time out from the event's age. Around midnight, they may fall into two days. If I remove doubles before I filter by day, and read one extra day, the event still counts once.

If this ever gets too expensive, I'd switch to a merge that only touches ids from yesterday's arrivals. It's cheaper and has more ways to go wrong.

### Q4. How do you count daily, weekly and monthly active users without reading billions of events?

With one table in between: one row per user and day on which the user was active. For four million daily users that's four million rows a day, not 240 million.

A day is a count of rows. A week is a distinct count of users over seven days, and a month the same over 30. I can't add the days, since most people appear on several.

Before that, "active" needs a definition. Opening the app is easy to count and easy to inflate, because a tap on a notification counts too. For a language app I'd take "answered at least one card". It has one place in the code.

If the monthly number over years becomes slow, there are approximate counts with small sketches that can be merged, with an error of around one or two percent. I'd use them for a trend, and exact counts for a number that goes to investors.

### Q5. What is wrong with this nightly job for app events?

```sql
insert into events
select distinct *
from raw_events
where event_at::date = current_date - 1;
```

Four things. It takes only events that happened yesterday, so an event from Monday that arrives on Wednesday is never loaded. If 88% of a day has arrived by the next morning, the other 12% are lost.

`distinct *` removes only rows that are equal in every column. Two copies of one event have different times of arrival, so both stay. It must be one row per event id.

It only inserts. A second run doubles the day.

And the day comes from the clock of the database, in its own time zone. A repair of last week isn't possible without changing the code, and a run just after midnight in another zone takes the wrong day.

My version has the day as a parameter, deletes and rebuilds the last eight event days, and picks the first copy per id from the arrivals of nine days.

### Q6. A developer renamed an analytics event in the last release. How do you notice, and how do you repair the data?

I notice by comparing versions with each other on the same day. If hundreds of lessons are started in the new version and none is finished, the event is broken or renamed. A comparison with last week would need days, because users update slowly.

Then I look at names that are new. In a quarantine table for unknown events, the new name has appeared on the same day.

The repair is on our side, since old versions stay on phones for years. A small mapping table says that the new name means the old one. The clean step uses it and keeps the original name in its own column. Then I build the affected days again and mark the chart.

To prevent it, the event functions in the app are generated from one tracking plan. A rename is then a visible change in a file that the data team reviews.

### Q7. Would you check the format of events at the intake or later?

Mostly later. At the intake I check only what protects the system: a valid key, the size of the batch, and that it can be parsed. Everything else is accepted and stored.

The reason is that a refused event is gone. The phone deletes it, and I can't ask for it again. If the tracking plan is missing one line, I'd lose real data because of my own mistake.

In the nightly job, I compare with the plan. Known events go on. Unknown names or wrong types go into a quarantine table with a counter, and the owner gets a message. When the plan is corrected, I take the rows back.

The strict check belongs in the build of the app: generated functions, types, a test. There, a refusal costs a developer a minute. At the intake, the same refusal costs a week of data.

### Q8. How do you keep the warehouse bill for product analytics under control?

I look at what is read, not what is stored. For 240 million events a day, 13 months of storage might be 110 dollars a month. One chart that reads 90 days of events, opened 300 times a day, could be 30,000 a month with a price per byte read.

So dashboards read small tables: one row per user and day, and daily counts. The events table is for analysts, always with a filter on the day. Some engines can refuse a query without such a filter, and I'd switch that on.

Then limits: a maximum of bytes for each query and a budget per team, with a weekly list of the ten most expensive queries and their owners. Often it's a few queries that repeat, not many people.

And I ask about dashboards that nobody opened for 60 days. They still refresh, and each costs money every night.

### Q9. How would you support release checks within the first hour?

With a separate, small path. For about ten event names that show if the app works, such as start, lesson started, lesson finished, purchase begun, I count per version and platform every five minutes from the log.

I don't show totals, because the new version has few users in the first hour. I show ratios: lessons finished per lesson started, in the new version and in the one before, side by side.

This path doesn't remove doubles and doesn't wait for late phones. For a ratio that's fine, since both versions suffer in a similar way. One trap: people who update in the first hour aren't typical, so I look for something broken and not for a small gain.

Crashes come from the crash tool, which is faster and has the stack trace. I'd rather have two clear signals than a full live copy of the whole analytics that costs ten times as much.

### Q10. How do you delete one user's data from an event platform?

The request comes from our server with the account id, and I look up all install ids that belong to it. Both go into a deletion list with the date.

The nightly job leaves these ids out when it builds the last eight days. That also catches events that arrive later from a phone that was offline. Once a week, a job deletes them from older days of events and user days. Daily counts have no person in them, so they stay, unless a group is so small that it points to one.

Raw files are not rewritten. They live for 30 days and then disappear, so I can name a date by which everything is gone.

Two more places: exports that somebody made for a partner, and the warehouse's own history. A deleted row can be brought back for some days, depending on the product. I'd set that period short for these tables and test the whole path with an invented user.

### Q11. An experiment shows plus 3% lessons per user, but the total number of lessons hasn't changed. What could it be?

First I'd check who was counted. If the new variant loses events for weak users, for example because it crashes before sending, the remaining users look better. So compare the number of users per variant with the planned split. If 50 to 50 became 50.8 to 49.2 with a million users, that isn't chance, and I don't trust any result.

Second, the groups may differ in how fast they send. If one variant has more people in a country with late events, the last days are incomplete in a different way. I'd wait until all days are final.

Third, it can simply be true and small: the experiment runs on 10% of the users, so 3% there is 0.3% in total, and that disappears in the normal weekly movement.

I'd check in this order: split, completeness, then the size of the group. And only then talk about the feature.

### Q12. When would you buy a product analytics tool instead of building this?

At the start, nearly always. A bought tool gives an SDK, funnels and retention in a week. With 50,000 users a day, building it would be a hobby.

I'd think again when one of three things happens. The bill grows with events and passes the cost of people who could run it ourselves. The important questions need data that the tool doesn't have, such as payments or course contents. Or there are rules about where the data may be stored.

Often the answer is both. Our own log receives the events and stores them in our warehouse. From there, a copy goes to the tool that product managers like. Then we keep the history when we change the tool.

What I'd build myself in any case is the tracking plan. Bad event names are just as useless in an expensive product.

## Problem solving

### Problem 1: The country that improved

A chart shows lessons per day for India, read each morning for the day before. From one week to the next it rises by 6%, on all days. No release, no campaign. The final numbers of finished weeks are flat. What happened, and how do you prove it?

#### Solution

The number is read when a day is incomplete, so it's the product of two things: what people did, and **how much of it had arrived**. If the final number is flat, the second one changed.

**Proof.** For each day, compute the share that had arrived by midnight, per country:

```sql
select event_date,
  round(100.0 * count(*) filter (
    where received_at::date <= event_date)
    / count(*), 1) as pct_by_midnight
from events
where country = 'IN'
  and event_date < current_date - 8
group by event_date
order by event_date;
```

If the share went from, say, 80 to 85, that's the whole 6%. (The table needs a `country` column. The last eight days are left out, because their total isn't final.)

**Causes to look for:** a mobile network that got better, the SDK setting "send after 60 seconds" that somebody changed on the server, or people who now practise in the morning, since those events have the whole day to arrive.

**Lesson:** store this share per country and day as a number of its own. It's the health of the pipeline, and when it moves, all fresh charts move with it.

### Problem 2: Log every scroll

A team wants to log each scroll movement, "to understand reading". It would add 200 events per user and day. What do you answer?

#### Solution

**The sum:** 60 becomes 260 events, so the volume grows more than four times. Storage goes from 110 to roughly 480 dollars a month and the nightly rebuild from 125 to about 540, with the suppositions above. That's not a disaster. On the phone, it's worse: more disk, more radio, more battery, and a full queue drops older and more valuable events.

**The question behind it:** "How far do people read, and where do they stop?" For that, one event at the end of the visit is enough, with the deepest position in percent and the seconds on the page. The phone adds up, and we send one row.

**If they need the details once,** then for 1% of the installs, for two weeks, with an end date in the settings. Choose installs and not events, so the path of one person stays complete.

The general rule: send what a person did, not what a finger did.

## Recap

- A day of app events isn't finished at midnight. Measure how much arrives when.
- Raw is stored by the day of arrival, clean events by the day they happened. Keep both times on each row.
- Build the last eight days again each night. The number eight comes from the SDK's limit of seven days.
- Remove doubles first and filter days afterwards, with one extra day of raw.
- Compare fresh days at the same age, and new versions with old versions on the same day.
- One row per user and active day answers most questions for a small part of the price.
- Distinct users can't be added up over days.
- Accept unknown events, set them aside and tell the owner. Be strict in the app's build.
- A renamed event is repaired with a mapping table and a rebuild, because old versions stay on phones.
- Short-lived raw data helps privacy and limits repairs. Say how far back you can go.
