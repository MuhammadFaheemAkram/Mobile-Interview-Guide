---
title: When a Pipeline Fails
summary: "Late, half, twice or old data under a green job: alerts for freshness and volume tested on 180 days with their false alarms, and how to handle a wrong number that people have already used."
level: senior
tags: [data-observability, freshness, alerts, incidents, sla]
checked: 2026-12-30
---

## Overview

```text
orders_2026-06-05.csv   48,211 rows   ok
orders_2026-06-06.csv   48,211 rows   ok
```

Two nights, two green loads. On Sunday morning a colleague from purchasing asks: "Did we really sell exactly the same on Saturday as on Friday?"

They hadn't. The shop's export had failed on Saturday night, and the upload script sent the file that was still lying there: Friday's, under a new name. The pipeline did everything right with it. It loaded all rows, tested them, and built the report.

That's the difference between a broken app and broken data. An app that fails shows an error. A pipeline that fails often shows a **number**, and people use it. They order stock with it, or they put it on a slide.

So this page has two halves. First: how to notice that data is late, half, doubled or old, without an alarm on every Monday. Then: what to do when a wrong number is out. The Incidents and Postmortems topic in the DevOps track has the general way: declare early, one person leads, limit the damage before you look for the cause. Here I add what's special about data.

Interviewers like "The CEO says that the revenue on the dashboard is wrong. Go." They listen for the first five minutes, and for the message that you'd write.

## How it works under the hood

### Green means that the job ran

A scheduler knows if a task ended without an error. It knows nothing about the result. These all end green:

| What happened | What the report shows |
| --- | --- |
| The source sent an empty file | Zero, or a gap |
| An API stopped after half of the pages | About half |
| A retry loaded the day twice | Double |
| The file is yesterday's | A believable number |
| One app version sends nothing | A few percent less |

The further down, the harder it is to see. A zero gets noticed at breakfast. "A few percent less" can take a month.

So you watch the data as well as the jobs. That's called **data observability**, and most of it is five questions: is it fresh, is it about as much as usual, does it have the same columns, do the values look alike, and what depends on it? This page takes the first two, because they find the most.

### Freshness has two clocks

**Freshness** is the age of the newest data. But which time do you take?

- **Load time:** when did the last row arrive here?
- **Event time:** when did the newest thing in it happen?

In the opening the load was two hours old on Sunday at 06:00. The newest order was 30 hours old. An alert on load time stays quiet, one on event time fires.

Watch both. Load time tells you that the pipeline has stopped. Event time tells you that the content is old. For tables where nothing may happen for hours, such as refunds, event time alone gives false alarms.

### What is a normal amount?

**Volume** checks compare today's number of rows with what's usual. The question is what "usual" means. A shop sells more on Saturday, so a comparison with yesterday is wrong twice a week.

Better: compare with the **same weekday** of the last four weeks, and take the **median**, the value in the middle. The median matters. If last Tuesday was broken, an average carries that mistake into the next four Tuesdays. The median ignores one strange value.

Then split by what can fail alone: country, platform, payment method, source system. If the Android app stops sending, the total may fall by 14%. That's a normal Tuesday. The Android line falls by 40%, and that isn't.

A doubled number is as wrong as a missing one, so check both directions. In November 2025, Cloudflare had a large outage that began with a query. After a change of rights it saw a second database and returned rows twice. The file made from it became bigger than the software allowed, and that software stood in front of customers' websites. A check "about as many rows as yesterday, and no duplicates" before publishing could have stopped it.

### Alert before the promise breaks

When should "it's late" wake somebody? Not when it's later than usual. Ask from the end:

- The report must be right at **07:00**.
- A normal repair with a second run takes **90 minutes**.
- So the alert comes at **05:30**.

An alert at 07:00 tells you that you've failed. An alert at 04:20, because it's usually done by 04:10, gets muted in a week.

### A promise with a number

An **SLO**, a service level objective, is a goal that you measure: "yesterday's orders are complete by 07:00 on 99% of days". That allows three or four bad days a year. An **SLA** is a promise to somebody with a consequence, often in a contract.

Such a goal settles arguments in advance: does somebody have to be on call at night, and when does the team stop building features and repair the pipeline?

Not every table needs one. Three levels are enough: numbers that make decisions the same day, numbers for the week, and everything else, where "best effort" is an honest word.

### An incident with data

The order is like any other incident, with one step more: the wrong number has travelled.

```mermaid
flowchart TD
  A["Is it wrong? One example"] --> B["Mark the report, stop what uses it"]
  B --> C["Which days, which tables, who used it?"]
  C --> D["Back to the last good version"]
  D --> E["Repair the source, load again"]
  E --> F["Compare with the source"]
  F --> G["Tell people: old number, new number"]
```

**Stop what uses it.** People can read a warning. Machines can't. An automatic order to a supplier or a mail to 40,000 customers has to be paused by hand, and that's often more urgent than the report.

**Go back.** If you keep the previous version of the table, the report can show the old state with its date. That's the rollback of the data world.

**Don't delete the evidence.** Keep the wrong file and the wrong rows somewhere before you load again. Otherwise you'll never know what happened.

## In practice

### The check that would have found it

One line for each file, with both clocks and a mark for the content:

```sql
select
  file_day,
  count(*) as rows,
  strftime(max(loaded_at), '%d %b %H:%M') as loaded,
  strftime(max(placed_at), '%d %b %H:%M') as newest_order,
  sum(hash(order_id)) % 10000 as mark
from loads_orders
group by file_day
order by file_day;
```

```text
file_day    rows   loaded        newest_order  mark
2026-06-04  46874  05 Jun 03:59  04 Jun 23:59  5401
2026-06-05  48211  06 Jun 03:58  05 Jun 23:59  2174
2026-06-06  48211  07 Jun 03:57  05 Jun 23:59  2174
```

The load times look perfect. The newest order in Saturday's file is from Friday. And the mark is the same: `hash` makes a number from each order id, and the sum doesn't depend on the order of the rows. The same mark means almost certainly the same order ids. I cut it to four digits for this page: store the whole number. (This is DuckDB. In Postgres, `hashtextextended(order_id::text, 0)` does the job. Compare only marks from the same function and version.)

The rule for the load: the newest order must be from the day in the file's name. Otherwise stop, and keep the table of yesterday.

### Testing an alert on the past

People choose limits by feeling, and that's why alerts are noisy. Instead, take history, let each rule run over it, and count.

I made up 180 days for a shop with about 1,000 orders a day, more at the weekend. Four days are broken: one empty, one with half of the pages, one with yesterday's file, one loaded twice. For ten days in November, the Android app loses 40% of its orders. And five days are strange but **true**: two holidays and three sales.

The rule with the median, in DuckDB. Postgres has no `median`, there it's `percentile_cont(0.5) within group (order by p.orders)`:

```sql
with expected as (
  select
    d.day,
    d.orders,
    median(p.orders) as usual
  from history d
  join history p
    on p.day in (
      d.day - 7, d.day - 14, d.day - 21, d.day - 28)
  group by d.day, d.orders
  having count(*) = 4
)
select
  day,
  orders,
  usual::int as usual,
  round(100.0 * orders / usual)::int as percent
from expected
where orders not between 0.7 * usual and 1.3 * usual
order by day;
```

```text
day         orders  usual  percent
2026-06-30       0    990        0
2026-07-22     565   1077       52
2026-08-15     843   1449       58
2026-09-12    3108   1554      200
2026-09-26    1080   1629       66
2026-10-03     880   1629       54
2026-10-20    2180   1192      183
2026-11-11    2605   1256      207
...
```

`having count(*) = 4` leaves out the first four weeks, so 152 days remain. A day without a row in `history` would be missing here too. In real life, start from a calendar of days, so that "nothing arrived" is a row with zero.

### Six rules, 152 days

| Rule | Broken days found (4) | False alarms | Android days (10) |
| --- | --- | --- | --- |
| Fewer than 500 orders | 1 | 0 | 0 |
| 30% off yesterday | 3 | 34 | 3 |
| 30% off the same day last week | 4 | 10 | 1 |
| 30% off the median of 4 weeks | 4 | 5 | 0 |
| 10% off the median | 4 | 32 | 7 |
| Android only, 30% off its median | 4 | 5 | 9 |

It's an invented shop with mild weeks, so don't copy the limits. What you can take with you:

- **Yesterday** is a bad measure: 34 false alarms, one a week and more. It also missed the repeated file, because that one is exactly like yesterday.
- **Last week** found all four, but it paid twice: six of its false alarms came one week **after** a strange day.
- **The median** had five false alarms, and all five were the holidays and sales. A small table with known days takes them away.
- **A tighter limit** saw the Android problem on seven days, among 32 false alarms. Nobody would have believed it.
- **The split** found that on nine of ten days, from the first day on, with the same relaxed limit.

So: few alerts with wide limits, but split into the parts that can fail alone.

### Late, measured on 120 nights

The same with the time when the load ends. It's done at about 04:10. On the first of a month it takes an hour longer, and on Mondays a bit.

```text
rule                     alerts  of them past 07:00
after 04:47 (unusual)       8            2
after 05:30 (deadline)      4            2
```

"Unusual" means later than the average of the first four weeks plus two standard deviations. It rang on the first night of each month. The deadline rule rang four times: twice it became late, once the load finished at 06:35, and once it was a slow first of the month. Two of four calls were needed, and all of them came with 90 minutes to act.

Two late days out of 120 also give you the honest number for the promise: 98.3%, not 99.

dbt has a check for the age of a source. Point it at the event time and not at the load time:

```yaml
sources:
  - name: shop
    tables:
      - name: shop_orders
        config:
          loaded_at_field: placed_at
          freshness:
            warn_after: {count: 6, period: hour}
            error_after: {count: 12, period: hour}
```

Run it once, right after the night's load. At noon, these limits would call yesterday's orders old. For the file from the opening, `dbt source freshness` says `ERROR STALE` and ends with an error code. The name of the field, `loaded_at_field`, invites the mistake from the opening. And `dbt build` in 1.12 doesn't run it: it's a command of its own.

### Sunday morning, from the question to the message

The people and times are invented.

**09:10.** The question from purchasing. The data engineer on duty looks at one thing: the newest order in Saturday's data. It's from Friday. So it's wrong, and in two minutes there's proof.

**09:14.** Incident declared. One person leads and writes, one works. A line goes on top of the sales report: "Saturday 6 June is wrong, we're repairing it. All other days are right."

**09:17.** "What uses this number **without** a person?" The list from the lineage has a job that sends orders to suppliers at 10:00, calculated from sales. It's paused. This was the most important step of the morning.

**09:30.** How far does it go? All files of the last 60 days are compared by mark and by newest order. Only 6 June is affected.

**10:05.** The shop's team exports Saturday again: 61,940 orders. The wrong file is kept in a folder next to it.

**10:20.** The day is loaded again, in a way that replaces it. Tables that depend on it are built again, in order.

**10:40.** Compared with the shop: same number of orders, same sum. Saturday had been 22% too low. The supplier job starts, 40 minutes late.

**10:45.** The message:

```text
Sales for Saturday 6 June were wrong until 10:40 today.
Shown: 48,211 orders. Right: 61,940. Other days: not affected.
Why: we received Friday's file twice and didn't notice.
Please check anything you copied from the report this morning.
Supplier orders went out at 10:40 with the right numbers.
From tomorrow, a file with old orders stops the load.
Questions: #data-help
```

It has the old number, the new one, the time, and what the reader should do. It doesn't say "some data issues". People can live with a mistake. They can't work with not knowing which of their slides are wrong.

In the review, the first action was the check on the newest order. The second: the export script deletes the old file before it writes a new one, so that a failure leaves nothing to send. And the third: the supplier job asks for the state of the data before it starts.

## Pitfalls and interview traps

> [!TRAP]
> **"All tasks are green, so the data is fine."** Green says that the code ran. Ask how old the newest record is and how many there are.

> [!TRAP]
> **Freshness from `loaded_at`.** A pipeline that loads the same old file every night is always fresh by that clock. Use the time of the event too.

> [!TRAP]
> **"I find the bug first, then I tell people."** In that hour somebody presents the number. Mark the report as soon as you know that it's wrong, even without knowing why.

> [!TRAP]
> **Repairing silently.** If the number changes overnight without a word, the next person who compares two slides loses trust in all your reports. Say what changed.

> [!SENIOR]
> Give false alarms a budget. "Each alert gets a mark: needed or not. If less than half were needed in a month, we change the rule or delete it." With that, a team can add new checks without fearing the noise.

## Interview questions

### Q1. The CEO says that the revenue on the dashboard is wrong. What do you do?

First I ask for one concrete thing: which number, which day, and what do they compare it with? Often it's another definition, for example with and without tax. I check it with one example within minutes.

If it's wrong, I mark the report at once: "4 June is wrong, being repaired". Then I ask what else uses this number, first of all automatic jobs such as orders or mails, and pause those.

Then the size: since when, which days, which tables? I go back to the last good version if there is one.

Now I look for the cause, from the report back to the source, following one order. I repair it, load again, and compare with the source system before I say that it's right.

At the end the CEO and all readers get the old number, the right one, and what we change. If I don't know something yet, I say when I will.

### Q2. How can a pipeline be green and the data still wrong?

The scheduler only knows if the code ended without an error. If the source sends an empty file, the code loads zero rows successfully.

Typical cases: an API with pages stops early, and the rest is missing. A retry loads the same day a second time. The source sends an old file again. A join multiplies rows after a duplicate came in. A filter by time finds nothing, because the time zone is different.

The code is right in each case. The assumption about the input is wrong.

So I check results as well: age of the newest record, number of rows against the usual, unique keys, and a comparison with the source for the closed day. These run after the load and before the publishing, so a bad day doesn't reach readers.

And where zero is impossible, the job itself should fail on zero rows.

### Q3. How do you measure freshness?

With two times. When did the last row arrive, and when did the newest event in the data happen?

The first tells me if the pipeline works. The second tells me if the content is current. They differ when the source sends old data: the arrival is from two hours ago, and the newest order from the day before yesterday.

So the check on the event time is the more honest one. It has a weakness: for data where nothing may happen for a long time, it raises false alarms. There I use the arrival, or a small heartbeat record that the source writes every hour.

For the limit I begin at the reader. If the report must be right at seven and a repair takes 90 minutes, I want to know at half past five.

I also publish the age. "Data until yesterday, 23:59" on the dashboard answers many questions before they reach us.

### Q4. How would you set up alerts on data volume without many false alarms?

I compare each day with the same weekday in the last four weeks and use the median, because one broken day in the past doesn't move it. The limit is wide, maybe 30% in both directions, since double is as wrong as half.

Then I split by things that can fail alone, such as platform, country or source. A problem in one part disappears in the total.

Holidays and sales go into a small calendar table. They're the main cause of false alarms that are left.

Before I switch it on, I run the rule over the last half year. How often would it have rung, and would it have found the incidents that we know? That takes an hour and saves weeks of noise.

After that, each alert gets a note, needed or not. If fewer than half are needed, I change it. And small slow changes I look at once a week on a chart. An alert is the wrong tool for them.

### Q5. What is the difference between SLI, SLO and SLA for data?

The indicator, SLI, is what I measure: the share of days on which yesterday's orders were complete by seven.

The objective, SLO, is our goal for it, for example 99% over a year. Over a quarter, a single bad day already breaks 99%. It's an internal agreement and decides priorities. If we miss it, we work on reliability before new reports.

The agreement, SLA, is a promise to somebody with a consequence, such as a customer who pays for a data feed. It's normally weaker than the objective, so that we have some room.

For data I'd define "complete" exactly: all shops, checked against the source. Otherwise a load with half of the rows counts as on time.

And I'd start by measuring for two months before I promise anything. If we were late on 2 of the last 120 days, we're at 98.3%, and a promise of 99.9% would need another architecture.

### Q6. Only part of the data arrived. Do you publish it or keep yesterday's version?

It depends on what's worse for the reader, and I'd have asked before it happens.

For finance I keep yesterday's complete version, with its date on the report. An incomplete day looks like a bad day, and somebody will explain the drop with the weather.

For something that needs the current state, such as open deliveries, incomplete and new is better than complete and old. Then I publish with a clear note: "without Spain since 04:00".

If the missing part is a clear unit, there's a middle way. All countries except Spain are published, and Spain shows "not available" and not zero. A zero is a statement, an empty field isn't.

What I avoid is publishing in silence and filling it later. Then the same report shows two different numbers on one day, and nobody knows which one was right.

### Q7. What is wrong with this alert?

```sql
-- every hour, alert if a row comes back
select 'orders are late'
from orders
having max(loaded_at) < now() - interval '1 hour';
```

It looks at the load time. If the pipeline loads the same old file again and again, `loaded_at` is always new and the alert never fires. I'd add the time of the newest order.

On an empty table, `max` is null, the comparison is unknown, and no row comes back. So the worst case is silent. I'd treat null as late.

One hour is the same for day and night. If the load runs once a night, this fires for most of the day. If the shop is quiet at four in the morning, a check on the order time with one hour would be wrong too. The limit has to follow the schedule and the deadline of the report.

The text doesn't help either. It should say how old the data is, which reports use it, and the first step to take.

### Q8. A wrong number was used for three weeks before somebody noticed. What do you do?

Stopping the error is the easy part. The work is finding who used it.

I fix the logic and keep the old tables under another name, because I need both versions. Then I calculate, for each day, the old and the new number and the difference. Maybe it's 0.2% for most, and 15% for one product.

Then I find the users: the query log, the readers of the reports, exports, and automatic jobs. I ask the owners of important reports which decisions were based on it. Things that went outside, such as a report to the bank or to a partner, go to management and legal at once. They decide about a correction.

People get a message with a table of old and new values, not only "it's fixed".

In the review I ask why it took three weeks. Usually there was a hint, a question in a chat that nobody followed. A weekly comparison with the source would have found it in one.

### Q9. Which mistakes happen most often during the repair itself?

Loading the day again on top of the old rows, so it's double now. The load has to replace the day, and I check that before the first run, not after it.

Repairing one table and forgetting what's built from it. Then two reports disagree. I go through the lineage in order, or let the tool build everything after the repaired one.

Running a repair for 90 days at once. It takes all the capacity, and tonight's normal load is late. I do it in pieces, newest days first, because people need those.

Overwriting the evidence. I copy the wrong file or table first.

And triggering side effects: the repaired day sends 40,000 mails "your order has been shipped". Before a second run I look for steps that talk to the outside, and switch them off for the repair.

After it, I compare with the source before I announce anything. The second wrong number costs more trust than the first.

### Q10. How do you decide which data problems wake somebody at night?

I ask what happens if we find it at eight in the morning. If the answer is "a report is late", it waits. If it's "trucks leave without a plan at five", it doesn't.

So I look at uses, not at tables. Usually there are two or three flows with a real deadline in the night. They get an alert with a deadline that leaves time to repair, and a page that says what to do. Everything else makes a ticket for the morning.

For the person who's called, there must be something they can do: start it again, publish yesterday's version, switch the consumer to a safe mode. If the only step is "wait for the source", a call makes no sense. Then the consumer needs a plan for old data.

I check the calls each month. If one kind came three times, we repair the cause and don't get used to it. And the people who are on call decide with me which alerts stay.

### Q11. You take over a data platform where users find most of the errors. What do you do in the first three months?

First I count. For four weeks I write down each wrong or late number: who found it, how long it had been wrong, what caused it. With that list I don't have to guess.

In the same weeks, the ten most used reports get their data date at the top and an owner. Users then see "from yesterday" or "old" by themselves.

Then I take the most common causes. I expect three: late or missing files, duplicates after a retry, and changes at the source. For these I add checks before publishing on the ten or so tables behind the main reports: fresh by event time, usual amount, unique key, sum equal to the source.

In the third month I agree on goals with the two most important teams, such as complete by seven on 98% of days, and show the result openly.

What I'd report to management is one number: the share of errors that we found before our users. From 20% to 70% is a good quarter.

## Problem solving

### Problem 1: Read the chart in words

A bike rental loads its trips every night. The last seven days in thousand trips: Mon 20, Tue 21, Wed 20, Thu 21, Fri 23, Sat 30, Sun 16. The same days in each of the last four weeks were about 20, 20, 21, 21, 24, 31, 30. Sunday was sunny. The job is green, and the newest trip in the data is from Sunday, 13:52. What do you think, what do you check, and what do you do before Monday's meeting at nine?

#### Solution

Sunday is at about half of the usual 30, and the newest trip is from 13:52. On a sunny Sunday the afternoon is missing, not the customers. The data stops in the middle of the day.

**Check:**

1. Trips per hour on Sunday. If it ends sharply at 13:52 for all cities, the export or the load was cut off. If only one city ends there, it's one source.
2. Trips are often written when the bike comes back. So also look at trips that began before 13:52 and ended later.
3. Ask the source for the number of trips on Sunday. That decides it.

**Before nine:** mark Sunday as incomplete in the report, or show the week without it. Load Sunday again from the source, replacing the day. Compare the counts. If it isn't ready at nine, the meeting gets "Monday to Saturday are right, Sunday follows at eleven".

**After that:** a check on the hour of the newest trip. A day whose newest record is from 13:52 isn't a day.

### Problem 2: Choose the alerts for a pharmacy chain

You have 60 tables, two people and no alerts. Three uses matter: (a) at 05:00 a list goes to the warehouse that says which pharmacy gets which medicine. (b) A sales report for managers at 09:00. (c) A monthly analysis. The nightly load ends at about 03:30. Which alerts do you build first?

#### Solution

**(a) needs a call at night.** Someone may not get their medicine. A repair takes about an hour, so the alert comes at 04:00 if the load isn't complete. Checks: every pharmacy has data from yesterday, counted per pharmacy and not in total. The number of rows is within a wide range of the same weekday. No key is double, or somebody gets twice the amount.

It also needs a plan without us: if the data isn't good at 04:50, the warehouse uses the list of the same day last week, and pharmacies can call. Agree on this with the warehouse.

**(b) makes a ticket at 06:30**, seen by the person who starts at seven. Checks: complete, unique, sum equal to the cash system.

**(c) needs no alert.** Test it when it's built.

So that's about eight checks on perhaps five tables, and the other 55 get none for now. Run each rule over the last three months before you switch it on. If the 04:00 check would have rung more than once or twice a month without need, change it first: two people can't be woken up every week.

## Recap

- Green says that the code ran, not that the number is right.
- Freshness has two clocks. A file from Friday can arrive on Sunday.
- Compare the amount with the median of the same weekday, in both directions, and split it by what can fail alone.
- Test each alert on past days, and count what it finds and how often it rings for nothing.
- The alert time is the deadline minus the time for a repair.
- In an incident: mark the report, pause the jobs that use it, find the extent, then the cause.
- Load again so that it replaces the day, keep the wrong file, compare with the source.
- Tell people the old number, the new number, and what to do. Never repair in silence.
