---
title: The Data Design Framework
summary: "Six steps with a clock for the data design round: questions, sums, what one row is, a drawing with three paths, decisions with a price, and what happens on the morning when the number is wrong."
level: senior
tags: [data-engineering, system-design, interview, framework, modelling]
checked: 2026-12-30
---

## Overview

A cinema chain wants to know how many visitors it had on Saturday, 12 December. Three teams each write a query. All three are free of bugs.

```sql
select
  count(*) filter (where sold_at::date = d)
    as sold_that_day,
  count(*) filter (where show_day = d)
    as for_shows_of_that_day,
  count(*) filter (where came and show_at::date = d)
    as scanned_that_day
from tickets,
  (select date '2026-12-12' as d)
```

```text
sold_that_day  for_shows_of_that_day  scanned_that_day
        48057                  57134             53145
```

The first counts sales, also for next week. The second counts seats sold for Saturday's shows. The third counts people at the door, and gives the show at 0:15 to Sunday. The managing director sees three numbers on three slides, and from then on she believes none of them.

No tool would have helped. **Nobody had said what one row is, which day it belongs to and what the number is for.**

A **data design round** gives you one sentence, such as "every morning we want to know how yesterday went, design the data platform", and about 45 minutes. A warehouse is a database built for reading many rows at once, and most candidates draw one within five minutes. The interviewer is waiting for the part before it and the part after it.

This page gives you six steps with a clock, and the cinema chain runs through all of them. The four cases after it use the same steps. Interviewers push in four places: "what is one row in this table?", "the file arrives twice", "last month was wrong, now what?", and "why do you need all of this?"

## The six steps

### The clock

| Step | Clock | You finish with |
| --- | --- | --- |
| 1. Ask first | 0 to 7 | Who decides what with the number, by when, how wrong it may be |
| 2. Sums | 7 to 12 | Rows, gigabytes, money, each with a decision |
| 3. Grain | 12 to 19 | "One row is ..." for three or four tables |
| 4. The drawing | 19 to 26 | One picture with three paths |
| 5. Decisions | 26 to 36 | Three choices, each with the option you refused |
| 6. When it's wrong | 36 to 45 | A failure, who notices, the repair, what you gave up |

```mermaid
flowchart TD
  A["Ask, then sums: 12 min"] --> B["What is one row: 7 min"]
  B --> C["Drawing with three paths: 7 min"]
  C -->|no table for a question| B
  C --> D["Three decisions: 10 min"]
  D --> E["When it is wrong: 9 min"]
```

If you know the method from the System Design track, step 3 stands where the contract between app and server stood. In a data platform, **the table is the contract**. Other people build on it, and they won't tell you.

> [!TIP]
> Say the plan first: "I'll ask who uses the numbers, do a few sums, and then say what one row is in each table before I draw anything. I keep the last nine minutes for the day when a number is wrong." It explains why you aren't drawing Kafka yet.

### Step 1: Ask first

Ask only what would change the design. Six questions nearly always do.

| You ask | They answer for the cinemas | What it changes |
| --- | --- | --- |
| Who decides what with it? | Planners move films to bigger rooms. Finance pays the film distributors | Two uses with different care |
| By when? | 8:00 for yesterday, Monday noon for the payment | A job at night. No streaming |
| How wrong may it be? | Planners: 2%. Payment: to the cent | The second one is compared with the source |
| What does "yesterday" mean? | A show that starts before 4:00 belongs to the evening before | A column `business_day`, set in one place |
| Where is the data, and who can change it? | A bought ticket system, a file per cinema from the tills, the app's events | Three ways in, and one of them isn't ours |
| Who runs this? | Two people, in office hours | Few parts. Nobody repairs it at 3:00 |

The third question is the one that candidates skip. "As exact as possible" isn't an answer. A distributor gets a share of each ticket, so a missing cinema is money. For planning, a missing cinema is a footnote.

Ask one more thing in passing: **what must we not keep?** Loyalty card data has names in it. If nobody needs the name to count visitors, it shouldn't travel.

Then say what is out: forecasts, the ticket system itself, the app's own screens.

### Step 2: Sums that decide something

You know how many rows a day exist, or you can guess it in the room. Bytes and money follow. This script takes suppositions, and I say them aloud:

```python
cinemas, screens, shows, seats, full = 38, 8, 5, 180, 0.12
tickets = cinemas * screens * shows * seats * full
rows = {                          # rows a day, bytes a row as sent
    "tickets": (tickets, 300),
    "till lines": (tickets * 0.8, 250),
    "app events": (250_000 * 40, 500),
}
for name, (n, size) in rows.items():
    print(f"{name:11}{n:>12,.0f} a day{n * size / 1e9:>7.2f} GB a day")

tb_year = sum(n * s for n, s in rows.values()) * 365 / 1e12
print(f"a year, as sent: {tb_year:.1f} TB, stored at a tenth: {tb_year / 10:.2f} TB")
storage = tb_year / 10 * 3 * 23   # three years, suppose 23 dollars a TB and month
compute = 30 * (1.5 + 3) * 3      # suppose 3 dollars an hour: jobs plus readers
print(f"a month: storage {storage:.0f}, compute {compute:.0f} dollars")
```

```text
tickets          32,832 a day   0.01 GB a day
till lines       26,266 a day   0.01 GB a day
app events   10,000,000 a day   5.00 GB a day
a year, as sent: 1.8 TB, stored at a tenth: 0.18 TB
a month: storage 13, compute 405 dollars
```

Now read it like an engineer:

- **All the money is in the small tables.** Tickets and tills are about 6 GB a year. *They get the tests, the comparison with the source and most of my minutes.*
- **The events are more than 99% of the bytes** and none of the money. *They get their own schedule, and a late event never delays the ticket report.*
- **Storage costs almost nothing.** *So we keep everything as it arrived. That buys the way back in step 6.*
- **Computing costs 30 times as much as storing.** *What we control is how often jobs and people read everything.*

"Stored at a tenth" is a guess for JSON turned into compressed columns. Say that you'd measure it with one real day.

> [!NOTE]
> Never pretend to know a price list. "Suppose 3 dollars for an hour of a small warehouse" is good. What matters is what the bill grows with: hours that a machine runs, or bytes that a query reads. Those two billing models lead to different designs.

### Step 3: What is one row?

The **grain** of a table is the answer to "one row is one what?" Say it before you list columns, and write it down:

| Table | One row is | The day it counts for |
| --- | --- | --- |
| `ticket_lines` | One ticket sold, or one ticket given back | Business day of the show, and the day of the sale |
| `till_lines` | One line of one receipt | Business day of the till |
| `shows` | One film in one room at one time | Business day of the start |
| `cinema_days` | One cinema on one business day | That day |

Three checks make this step worth its seven minutes:

1. **Can the question be answered?** "How full was the 20:00 show?" needs tickets per show and the seats of the room. Both are there.
2. **What makes a row unique?** For a till line: cinema, till, receipt number, line number. If you can't name the key, you can't load twice without doubling.
3. **Which day?** Often there are two. The distributor is paid for the show. The cash desk is checked by the sale. Keep both dates in the row, with names that can't be confused.

Then define the one number that everybody quotes, in a full sentence: "A visitor is a ticket for a show of that business day that wasn't given back by the start of the show." Now the three numbers from the opening have three names, and all of them may exist.

> [!SENIOR]
> Start with the finest grain that the source has, and build the summaries from it. From one row per ticket you can still answer the question of next year. From "visitors per cinema and day" you can't get back to the film, the hour or the kind of ticket. With 12 million tickets a year, there's no reason to throw that away.

### Step 4: One drawing, three paths

Most candidates draw how data gets in. Draw two more paths, because the bad days happen there.

1. **Daily:** from the source to a person's screen.
2. **Repair:** choose some days and build them again.
3. **Forget:** a person's data is deleted everywhere.

```mermaid
flowchart TD
  S["Tickets, tills, app"] -->|1| R["Raw, as it arrived"]
  R -->|1| C["Clean tables"]
  C -->|1| M["Tables for people"]
  R -->|2| J["Repair job, chosen days"]
  J -->|2| C
  F["Deletion list"] -->|3| R
  F -->|3| C
```

**Raw** is what arrived, with the time of arrival. Nothing changes it except path 3. **Clean** has right types, one row per thing, one meaning per column. **Tables for people** answer questions and carry the names from step 3. Many teams call the layers bronze, silver and gold. The names don't matter, the rule does: a layer can always be rebuilt from the one before it.

Give each arrow three facts: when it runs, what happens if it runs twice, and how you know that it's complete. "At 5:00 we load each cinema's file. A second file for the same day replaces the first. At 6:00 we expect 38 cinemas, and the report prints how many it has."

That sentence in code, for DuckDB. `land` keeps everything, `build` replaces one day. Both tables have a cinema, a business day, a line number and an amount, and the raw one also has the number of the load:

```python
def land(load_id, rows):                       # what arrived, never changed
    db.executemany("insert into raw_till values (?, ?, ?, ?, ?)",
                   [(load_id, *row) for row in rows])

def build(day):                                # may run as often as you like
    db.execute("begin")
    db.execute("delete from till_lines where business_day = ?", [day])
    db.execute("""
        insert into till_lines
        select cinema_id, business_day, line_id, cents
        from raw_till
        where business_day = ?
        qualify load_id = max(load_id) over (partition by cinema_id)
    """, [day])
    db.execute("commit")
    return db.execute("""
        select count(distinct cinema_id), count(*), sum(cents) / 100
        from till_lines where business_day = ?
    """, [day]).fetchone()
```

```python
day = "2026-12-12"
land(1, [(1, day, 1, 950), (1, day, 2, 420), (2, day, 1, 700)])
print(build(day))
print(build(day), "same input, run again")
land(2, [(1, day, 1, 950), (1, day, 2, 420), (1, day, 3, 610)])   # cinema 1 sends again
print(build(day), "corrected file")
```

```text
(2, 3, 20.7)
(2, 3, 20.7) same input, run again
(2, 4, 26.8) corrected file
```

A job that gives the same result however often it runs is called **idempotent**. `qualify` filters on a window function. DuckDB and the large warehouses have it, Postgres needs a subquery. One case is still open: a corrected file with no lines at all leaves no trace in `raw_till`. So real loads also write one row per file into a list of loads, with the number of lines.

### Step 5: Decisions with a price

Take three. Each gets the same card:

| On the card | Example: how fresh? |
| --- | --- |
| Choice | One run each night, ready at 7:00 |
| Refused | Streaming all day. Nobody moves a film at 15:00, and it needs somebody awake |
| Refused | Dashboards directly on the ticket system. It belongs to a supplier, and a heavy query slows the ticket desk |
| Price | A mistake at noon is seen the next morning |
| I'd change my mind | If prices should follow demand within the day. Then only the tickets run every 15 minutes |

The two "refused" lines are the reason for the card. A choice without an alternative sounds like the only thing you know.

The other two for the cinemas. **Where to store it:** one managed warehouse. A second Postgres would hold the tickets easily, and I'd accept it if the app's events stayed out. **How to get it out of the ticket system:** a bought connector or an own script. With two people I'd buy for the supplier's system, since its tables change without asking us, and write the till import ourselves, because no product knows that file.

### Step 6: The morning when it's wrong

This is the step that separates people who have run a pipeline from people who have drawn one. Take four failures and answer who notices:

| What happens | What the report shows | Who notices |
| --- | --- | --- |
| Cinema 12 sends no file | 2.6% fewer visitors, looks like weather | A check: 37 of 38 arrived. The page says so in red |
| The supplier renames a status | Refunds count as sales | A test on allowed values stops the job before the page |
| The job runs twice | Nothing, by design | Nobody has to |
| Our own rule was wrong for weeks | Everything looks normal | The comparison with the ticket system's own total |

The first line is the one to remember: **data that is missing looks like a bad day, not like an error.** So every table for people carries "complete up to" and "38 of 38".

Then the repair. Suppose shows after midnight were given to the wrong day since 1 September. This is a **backfill**: building old days again with new code. Five moves, in this order:

1. **Keep what was reported.** Copy the old monthly totals. Distributors were paid from them.
2. **Build beside, not over.** The new version goes into a second table, day by day, from raw.
3. **Compare.** A list of days and differences, checked by the person who knows the business. Include 31 August, because the first night belongs to it. The total over all days should stay the same here, and only move between days.
4. **Swap** the tables in one step.
5. **Tell people** what changed, from which date, and what happens to payments that were already made.

> [!WARNING]
> A backfill runs with the same machines as the nightly job. A hundred days at once can delay this morning's report or, with a price per byte, cost a month's budget in an hour. Run it in small pieces with a limit, newest days first.

Finish with what you gave up: "No numbers for today. The app's events may be 1% short. And if the ticket supplier is down for the night, the report comes late, not wrong."

## Defaults, and what moves you

| Question | Default | Move when |
| --- | --- | --- |
| Batch or streaming? | A nightly or hourly batch | A person or a machine acts within minutes |
| One database or a warehouse? | Postgres, while reports are small | Reports slow down the shop, or there are several sources |
| Copy all, or only changes? | Copy all | It takes longer than the time you have |
| Spark? | No, SQL in the warehouse | One job doesn't fit on one machine or in SQL |
| Keep the raw data? | Yes, with an end date | It holds personal data that nobody needs |
| Exact or approximate? | Exact for money | A dashboard of unique visitors on billions of rows |

> [!NOTE]
> **Coming from mobile or backend:** raw, clean and tables for people are what you know as response, model and view model. The app also keeps the server's meaning in one place, and doesn't parse JSON in a button. What's new is time: here, the history of all old responses is stored, and you'll build the screens of last March again.

## What each level sounds like

The same question: "How do you make sure that yesterday's number is right?"

| Level | A typical answer |
| --- | --- |
| Mid-level | "We add dbt tests for nulls and unique keys, and an alert if the job fails." |
| Senior | "The job can be green and the number wrong. I compare our total per cinema with the ticket system's own total, and the page shows 37 of 38 when a file is missing." |
| Staff | "The same, and I'd ask why three teams each count visitors. One team owns the definition, the others read it. The next question is whether the till supplier can sign what the file must contain." |

dbt is a tool that runs SQL files in the right order and tests the results. The first answer names it. The second names the failure. The third removes a cause.

## Pitfalls and interview traps

> [!TRAP]
> **Starting with tools.** "Kafka, then Spark, then Iceberg, then a dashboard" fits every question and answers none. If a box can't say which question of the first seven minutes it serves, delete it.

> [!TRAP]
> **Skipping the grain.** A table called `sales` can be one row per order, per line, per payment or per day. If the interviewer has to ask, you lose the moment. If you mix two grains in one table, sums are wrong later, and nobody sees an error.

> [!TRAP]
> **"Real time, of course."** Ask who acts on it before tomorrow. Streaming costs machines that never sleep, and people who get up for them. If nobody acts, the nightly run is the better design.

> [!TRAP]
> **A design that can only go forward.** Without raw data, or with a job that appends, a wrong rule from September can't be repaired. Say "run it twice" and "build last March again" before you're asked.

> [!TRAP]
> **Green means right.** A finished job tells you that code ran. It says nothing about a file that never came. Count what you expect, and compare with a number that you didn't make yourself.

## Interview questions

### Q1. How do you spend the 45 minutes of a data platform design round?

Seven minutes on questions: who decides what with the data, by when, how wrong it may be, what the words mean, where the data lives and who will run it.

Five on sums: rows a day, gigabytes a year, and a rough cost, each with a decision behind it.

Then seven minutes on the grain, so for three or four tables I say "one row is one ...", and which date counts. Only then I draw, with three paths: the daily run, the repair of old days, and the deletion of a person.

Ten minutes for three decisions, each with the option that I refused and its price.

The last nine are for the bad morning: what fails, who notices, how I rebuild old days, and what I gave up. If time gets short, I drop the third decision. I don't drop the grain, because everything after it depends on it.

### Q2. What do you ask first when someone says "we need a data platform"?

"Which decision will be different when you have it?" If the answer is a name and a decision, such as "Mara moves films to bigger rooms on Monday", I can design for it. If the answer is "we want to be data-driven", I ask for the last three questions that nobody could answer.

After that: by when, how wrong it may be, what the central words mean, where the data is now, who may change it, and who will run the thing.

These answers move boxes. A Monday decision needs no streaming. A payment to a partner needs a comparison to the cent. Two people in office hours means few parts and bought connectors.

I also ask what we must not keep. It's much easier to leave a name out on day one than to remove it from nine tables in the second year.

### Q3. What is the grain of a table, and why do you say it before the columns?

The grain says what one row stands for: one ticket, one receipt line, one cinema on one day.

I say it first because it decides three things. Which questions can be answered: from daily totals you can't get back to the hour. Which joins are safe: if I join one row per order with three rows per order, the order's amount is counted three times. And what the key is, so that a second load replaces and doesn't double.

A good test is to finish the sentence "one row is one ..." without the word "or". There are exceptions, such as "one ticket sold or given back" in a table of movements, but then all rows have the same meaning for the sum, one with plus and one with minus.

If two people in the room finish the sentence differently, we've found the bug before writing it.

### Q4. How do you estimate volume and cost in the interview without knowing prices?

I count things that people do. 38 cinemas, about 860 seats sold a day in each, so 33,000 tickets. An app with 250,000 daily users and 40 events each gives ten million events.

Then bytes: suppose 500 for an event as JSON, so 5 GB a day, and about a tenth of that as compressed columns. I say that I'd measure one real day.

For money I say "suppose" and name what the bill grows with. Some warehouses bill for the time that a machine runs, others for the bytes that a query reads. Storage is usually small beside both.

The important part is the sentence after each number. "The tickets and tills are 6 GB a year, so they need care and not power." A sum that leads to no decision is only decoration, and I'd rather skip it.

### Q5. When is streaming the right choice, and when is it a mistake?

It's right when somebody or something acts within minutes: a courier is late, a card payment looks strange, a machine gets hot. The action has to be worth more than the running cost.

It's a mistake when the reader looks once a day. Then I pay for machines that never stop, for harder tests, for state that must survive restarts, and for people who are called at night. And the numbers still move, because late events arrive in both worlds.

There's a middle. A small batch every 5 or 15 minutes covers many wishes for "real time", with ordinary SQL and a job that I can run again.

So I ask: "What would you do at 15:10 with a number from 15:09?" If there's a clear answer, we talk about streaming for exactly that number, and leave the rest in the nightly run.

### Q6. What is wrong with this design for a morning report?

```text
Source     the shop's production database, read by the dashboard
Load       insert into daily_sales select ... where day = yesterday
Schedule   06:00, retry 3 times on failure
History    daily_sales only, one row per shop and day
Check      alert if the job fails
```

Five things. The dashboard reads the production database, so a heavy question can slow down paying customers. A replica or a copy is better.

The load only inserts. If the first try fails after the insert, or somebody starts it by hand, the day is in the table twice. Delete and insert the day in one transaction.

"Yesterday" is taken from the clock. If Monday's run fails and somebody starts it again on Tuesday, it loads another day, and Monday's is missing. The day must be a parameter.

There is only one row per shop and day, so nobody can answer a question about hours or products, and a wrong rule can't be repaired.

And the check only sees a failed job. If one shop's data is missing, the job is green and the number is low. I'd count the shops and compare the total with the till system.

### Q7. How would you repair three months of wrong numbers in a report that people have already used?

First I find the size: since when, which numbers, and which decisions or payments were made from them. That decides how fast and how loud I am.

I keep a copy of what was reported. Then I fix the rule, and build the old days again from the raw data into a second table, in small pieces so the nightly run isn't disturbed.

Before I switch, I compare old and new per day and explain the differences with somebody from the business. A difference that nobody can explain means that I've probably made a second mistake.

Then I swap, and I write to the people who use it: what was wrong, from when, how large it was, and what we do about money that has moved. Closed months in finance usually don't change. There, the correction is booked in the current month.

Last, a check that would have caught it. If there's no raw data, I say honestly which months stay wrong.

### Q8. Do you need separate raw, clean and reporting layers for a small company?

I need the property, not three expensive systems. The property is: I can rebuild what people see from something that I never changed.

For a small shop, raw can be one schema with a nightly copy, clean can be views, and the reporting tables are five SQL files. All in one Postgres. That's a small project, and it can grow.

What I'd avoid is reading straight from the source into a report. The first time a column changes its meaning, there's nothing to go back to. And cleaning rules would end up in every chart.

I'd also avoid the opposite, seven layers because a diagram on the internet had them. Each layer needs a reason: it keeps history, it fixes types and doubles, or it answers questions. If I can't say which of those a layer does, it goes.

### Q9. The interviewer says: "The source sends a file twice, and the second one is different." What does your design do?

It keeps both. Each file lands in raw with a load number and the time of arrival, and nothing is overwritten there.

The next step builds the day again. For each shop, it takes the lines of the newest load for that day and replaces the day in the clean table, in one transaction. So the same file twice changes nothing, and a corrected file replaces the earlier one completely, including lines that no longer exist.

That only works if a file is a full picture of a day. If the source sends only changes, I need a key and a version per row, and the higher version wins.

I'd ask the owner which of the two it is, because guessing wrong either loses rows or doubles them. And I log the difference in the total. A second file that changes the day by 40% deserves a look before it's on a slide.

### Q10. How do you decide between buying a connector and writing the import yourself?

I look at who changes the source, and how often. For a bought system whose tables change without notice, or a well-known web service with pages and limits, I'd buy. Somebody else follows those changes for hundreds of customers.

For something only we have, such as a text file from our tills, no product helps. That's a small Python script with tests.

Then the price. Many connectors bill by rows that changed in a month. A table that touches every row each night, just to set a date, becomes expensive for no reason. I'd check that with one month of real numbers.

I also ask what happens when it stops: can we load the missing days again, do we see deletes, and where do the credentials and the personal data go? The worst case is a mixture that nobody owns, so one person keeps the list of all sources and how each comes in.

### Q11. How do you keep three teams from reporting three different revenue numbers?

First I make them say the definitions aloud. Usually nobody is wrong. One counts orders, one counts payments, and one takes off refunds and tax.

Then each number gets its own name and one place where it's computed: "ordered value", "paid value", "net revenue". The word "revenue" alone belongs to finance. The definition stands next to the number, in one sentence.

Technically, that's one table or one semantic layer, which means that the formula lives in the platform and not in each dashboard. Old copies are removed, or they'll live for years.

The harder part is ownership. One person decides about changes and announces them. And I add a small page that shows how the three numbers lead to each other for last month. When a manager can walk from 100 to 84 in three steps, the argument stops.

### Q12. What separates a senior from a staff answer in a data design round?

The senior answer is a platform that works on a bad day: clear grain, sums with decisions, loads that can run twice, a comparison with the source, a backfill, and an honest price.

The staff answer also asks why the problem exists. Why does the supplier change a status without telling us, and could a contract or a test on their side stop it? Why do three teams count visitors? Should this report exist, or would one mail on Monday do the same job?

It also plans for people. Who owns which table when there are ten teams, what may they change alone, and what does it cost per team and month?

It isn't about larger tools. If the base is missing, a talk about data mesh sounds like an escape. So I'd give the solid design first, and then add one or two of these questions.

## Problem solving

### Problem 1: Score this mock answer

The question was: "A chain of 60 laundries with 900 washing machines wants to know which machines to replace. Design the data platform." The answer in short:

> "Machines send events through MQTT to Kafka. Spark Streaming writes them to a lakehouse with bronze, silver and gold. We use Iceberg for time travel, Airflow for orchestration and a feature store for predictive maintenance. Dashboards refresh every ten seconds."

What is good, what is missing, and how would you open?

#### Solution

**Good:** it separates raw data from reports, and it thinks about where a prediction would get its data.

**No question.** "Which machines to replace" is decided perhaps four times a year. Nobody needs ten seconds. A nightly load is enough, and the whole streaming part can go.

**No sums.** 900 machines with 12 washes a day are about 11,000 washes. Even with 50 sensor values per wash, that's half a million small rows a day. One Postgres does this for years.

**No grain.** The useful table is one row per wash: machine, start, programme, end, reason for the stop, coins or card. The second is one row per repair, with cost. The question is answered by joining the two.

**No failure.** A machine that sends nothing is either idle, broken or offline. The design can't tell them apart, and exactly that machine is the interesting one. A daily "I'm alive" per machine solves it.

**A better opening:** "I'd like to know what a replacement costs, who decides and how often, and how repairs are recorded today. I guess that the repair notes are on paper. If so, that is the first thing I'd fix, before any sensor."

### Problem 2: Find the grain

A bicycle rental company has 4,000 bikes. For each request, say what one row should be, and which date counts:

1. "How long is an average trip on weekends?"
2. "How many bikes stood unused at each station at 8:00?"
3. "How much did we earn in March, for the tax office?"

#### Solution

1. **One row per trip**, with start, end and both stations. Decide what a trip over midnight on Sunday counts for: I'd use the start. Decide also about trips of 40 seconds, since a broken bike that's returned at once would pull the average down.
2. **One row per station per point in time**, for example every 15 minutes: a snapshot with the number of bikes. You can't add these rows over time. Eight bikes at 8:00 and eight at 8:15 are not sixteen bikes. Computing it from trips alone fails when the company's van moves bikes, so ask how those moves are recorded.
3. **One row per movement of money**: payment, refund, monthly pass, damage fee. The date is the one that the accountant uses, and for a pass over three months that may not be the day of payment. Ask, don't guess.

Three questions about the same bikes, and three grains. One table for all of them would be wrong for two.

## Recap

- Ask who decides what, by when, and how wrong it may be. "As exact as possible" isn't an answer.
- Each sum ends with a decision. Often the important data is the small data.
- Say "one row is one ..." for each table before you draw, with its key and the day that counts.
- Draw three paths: daily, repair, forget.
- Keep raw data as it arrived, and make every later layer rebuildable from it.
- A job takes the day as a parameter, replaces that day, and may run as often as you like.
- Each decision has a refused option, a price and a condition that changes your mind.
- Missing data looks like a bad day. Show how much has arrived, and compare with a number you didn't make.
- Backfill: keep what was reported, build beside, compare, swap, tell people.
- Nightly batch is the default. Streaming needs somebody who acts within minutes.
