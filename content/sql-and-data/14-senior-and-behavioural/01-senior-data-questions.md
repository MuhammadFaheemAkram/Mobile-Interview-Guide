---
title: Senior Data Questions
summary: "Judgement for people who lead data work: real time or Monday morning, a wrong number that has already travelled, a bill that doubled, tables nobody owns, AI that writes SQL for managers, a migration and a small team with forty wishes."
level: senior
tags: [data-engineering, leadership, trade-offs, cost, governance]
checked: 2026-12-30
---

## Overview

Finance asks for revenue in real time. The data team has an estimate: a streaming pipeline, two months of work. Before anybody starts, one engineer looks at the log of today's dashboard. Who opened it in November, and when?

```sql
select
  to_char(opened_at, 'Dy') as day,
  extract(hour from opened_at) as hour,
  count(*) as opened,
  count(distinct viewer) as people
from dashboard_views
where opened_at >= '2026-11-01'
  and opened_at < '2026-12-01'
group by day, hour
order by opened desc;
```

```text
 day | hour | opened | people 
-----+------+--------+--------
 Mon |    8 |     13 |      4
(1 row)
```

One row. Four people, on Mondays, between eight and nine. In the talk that follows, it turns out that the number was wrong on two Mondays in autumn, because the weekend's load had failed. "Real time" was the word they had for "I want to be able to rely on it at eight".

Senior questions in data are of this kind. The technical part has several good answers. What counts is whether you find out which decision hangs on the number, what a mistake costs, and who may say what the number means.

> [!NOTE]
> The answers are in the first person so that you can say them aloud. All companies, situations and amounts are invented unless a source is named. Put your own true cases in their place.

## How to think about these questions

### Start from the decision

Ask three things before you talk about tools:

1. **What do you do when the number changes?** If the answer is "nothing until Monday", you know how fresh it has to be.
2. **What happens if it's late, and what if it's wrong?** Most reports survive being late. Few survive being wrong three times.
3. **Who decides what it means?** Without a name, you'll build it twice.

Then price the choices. A small sum is enough, with an engineer's hour at 80 and the thirteen looks a month from above:

```python
LOOKS = 13 * 12      # how often somebody opens it in a year
HOUR = 80            # one hour of an engineer

for name, running, upkeep_hours in [
    ("once a day", 60, 2),
    ("every hour", 140, 3),
    ("streaming", 1_900, 20),
]:
    year = 12 * (running + upkeep_hours * HOUR)
    print(f"{name:11} {year:7,} a year {year / LOOKS:7.2f} per look")
```

```text
once a day    2,640 a year   16.92 per look
every hour    4,560 a year   29.23 per look
streaming    42,000 a year  269.23 per look
```

The inputs are guesses, and building it isn't even included. It still changes the talk. With 269 for each look, nobody asks for streaming "to be on the safe side". And if the number stops fraud every minute, the same 42,000 may be cheap.

### Late, or wrong?

At 06:10 a check fails on last night's sales. The report goes out at 07:00. What should happen? Decide it per table, in advance:

```mermaid
flowchart TD
  A["Check fails before the report"] --> B{"Is money paid from it?"}
  B -->|yes| C["Hold it, call the owner"]
  B -->|no| D{"Is the error small and known?"}
  D -->|yes| E["Publish with a note"]
  D -->|no| F["Show yesterday, with its date"]
```

A default for the case that nobody has thought of: show the last good state and say how old it is.

### Whose decision is it?

| Decision | Who |
| --- | --- |
| What "revenue" or "active customer" means | A named person in the business |
| Whether a table is good enough to publish | The data team, by rules agreed before |
| When a source may change its columns | The team that owns the source, with notice |
| Who may see personal data | The data's owner, advised by the data protection officer |
| What isn't built this quarter | Whoever pays, with your list of costs |

The data team often answers the first and the last alone, because nobody else does. That's how it ends up with three definitions and no friends.

> [!SENIOR]
> Give your answer a fact that would turn it round. "Hourly, until somebody acts on this number within the hour. Then I'd look at streaming again." It shows that you hold a view for a reason.

## In practice

### A definition on half a page

```text
Net sales                                    owner: Head of Finance
One number per day and country, in euros
Counts       orders with a payment, at the time of the payment
Day          Europe/Berlin, 00:00 to 24:00
Minus        refunds, on the day of the refund (not of the order)
Without      shipping, VAT, gift cards sold, test accounts
Known gap    marketplace sales arrive two days later
Table        finance.net_sales_daily     checked against the bank file
Changed      2026-10-01: refunds on their own day (before: order day)
```

Every line has been a fight somewhere. The last one is the most useful: it explains why the old report shows another September.

### A decision that can be found again

```text
Decision   Sales every hour, not streaming         2026-12-08
Why        13 looks in November, all Monday 08:00 to 09:00
           Real wish: right on Monday. So first: checks on Saturday
           and Sunday loads, and a call to the person on duty
Cost       4,560 a year, two weeks to build
Turned     Somebody acts on it within the hour, or fraud rules
round by   need it
Look again March 2027                 agreed with: finance, data
```

## Pitfalls and interview traps

> [!TRAP]
> **The platform as an answer.** The question is about two departments that don't agree, and you talk about a lakehouse. Say first who has to agree with whom.

> [!TRAP]
> **"It depends", and then silence.** Name the two facts on which it depends, and what you'd do in each case.

> [!TRAP]
> **Only the licence in the cost.** Upkeep, on-call and the wait of other people belong in the sum. So does the cost of moving away again.

> [!TRAP]
> **Blaming the source.** "The backend team broke it." They didn't know that you read their table. Say what you'd agree with them, so that next time they do.

> [!TRAP]
> **Hiding a wrong number.** You repair it quietly and hope. Somebody compares two printouts in March, and from then on they check everything you publish.

## Interview questions

### Q1. The management wants its dashboards in real time. How do you respond?

I ask what somebody does when a number moves. In many cases, the honest answer is that they look at it in the morning. Then I check the log of the existing dashboard: how often is it opened, and when?

Often "real time" stands for another wish: it's wrong too often, it isn't ready at eight, or it takes a minute to open. Those have cheaper cures.

If there's a decision within minutes, for example stopping a campaign that burns money or blocking a card, I take it seriously and build it for that number only. Not for all forty charts.

I'd come back with three prices: daily, hourly, by the second, each with the work after it's built. I'd expect hourly to win for most of them, and I'd let them choose.

And I'd write the decision down with the fact that would change it.

### Q2. A number that your team delivers has been wrong for three months, and it was in the board's report. What do you do?

I tell my manager and the owner of the report today, before I know everything. "Our sales by country are too high since September, by at most 4%. I'll have the exact numbers by tomorrow at noon. Please don't use them until then."

Then I find the start and the size. Which day did it begin, which reports were touched, which decisions were taken on it? The last question is the one that people forget. If a budget was moved because of it, somebody has to look at that again.

I publish a corrected table next to the old numbers, so that everybody can see the difference. Quietly overwritten history destroys trust.

After that, the review. Not who wrote the join, but why three months passed. Usually nothing compared our total with an outside one, like the bank file. That check gets built this week.

I'd present it to the board myself if they want it, in three sentences. It's unpleasant for a morning. Being found out is unpleasant for a year.

### Q3. The warehouse bill has doubled within four months. How do you go about it?

I find out where it goes before I limit anything. Every large warehouse keeps a log of queries with their cost. I group it by user, job and table. Often a few lines make up more than half.

Then I sort them. Some are waste: a dashboard that refreshes every minute through the night, a job that reads three years to add one day, a warehouse that never goes to sleep. Those I repair in days, and nobody notices.

Some are growth: more customers, a new team. That's fine, and I'd show it as a price per order.

Some are choices. The marketing model costs 3,000 a month. Is it worth it to them? I bring the number, they decide. For that, each cost needs a name on it.

At the end come limits: a budget with an alert per team, a maximum for a single query, and a time after which idle machines stop.

What I wouldn't do first is negotiate or change the product. I'd carry the same waste to the next one.

### Q4. What is wrong with this proposal?

```text
Goal       Modern data platform for 60 people, 80 GB of data
Tools      Kafka, Spark, Iceberg, Airflow, dbt, a catalog,
           a semantic layer, a data quality product
Team       2 data engineers
Timeline   6 months until the first dashboard
Benefit    Scalable, future-proof, no vendor lock-in
```

It's a list of tools without a question. Which decision will be better after six months? Nobody has written it down, so nobody can say when it's done.

The size doesn't fit. 80 GB fit into one Postgres or on a laptop with DuckDB. Kafka and Spark solve problems of volume and speed that aren't there.

Eight systems for two people means that they'll run software and not build data. When one is on holiday, the other one runs all of it alone.

And six months without a result is too long. By then the sponsor may have left.

My version: a managed warehouse or a separate Postgres, a nightly load, dbt with tests, a scheduler that we already have. The first number that somebody uses comes in three weeks. I'd keep two doors open for later: raw data in an open format, and the business rules in SQL in Git. That's the part of "future-proof" which costs almost nothing.

### Q5. Backend teams keep breaking your pipelines by renaming columns. What do you do?

First I look at it from their side. They changed their own table, their tests were green, and nobody had told them that anybody else reads it. That's our omission as much as theirs.

I'd start small. For the three tables that hurt most, we agree on what we read: these columns, this meaning. The list goes into their repository, and a check in their build fails if a change breaks it. The message names us and says what to do. Now they hear it before the merge, and not from me at nine in the morning.

For planned changes, we use the way that they know from their own API: add the new column, fill both, we move over, remove the old one.

In the longer run, I'd prefer that they publish something made for us, a view or events, so that they're free to change the inside.

I'd avoid a rule from above such as "all changes need the data team's approval". It makes us a queue, and people find ways around queues.

### Q6. You have 1,400 tables and 300 dashboards, and nobody knows which ones matter. Where do you start?

With use. The query log tells me who has read which table in the last 90 days. I'd expect that a large part hasn't been read by a person at all. A quarter's end or a yearly report can hide, so I'd check 13 months where the log goes back that far.

I make three heaps. Read often: these get an owner, a description and tests. Read by nobody: they're marked, moved to an archive schema after two weeks, and deleted after three months. In between: I ask the last three readers.

I'd do it with dashboards as well. For each topic, one gets a mark of quality, with a name on it. The others get a line at the top: "There's a checked version here."

Then I'd stop new growth. A table without an owner and a purpose isn't merged.

What I'd tell the management: this saves some money. The larger gain is that people find the right table, and that we're no longer repairing things that nobody reads.

### Q7. Should managers be able to ask the data in plain language, with an AI that writes the SQL?

Yes, within limits, and I'd be clear about where it goes wrong. The SQL it writes usually runs. Whether it answers the question is another matter, because the meaning isn't in the column names.

Good tables help a lot. In a small test by dbt Labs from April 2026, two current models got about 65% of the questions right on raw tables, and 84% and 90% after three modelled tables were added. The company sells such tools, and it was eleven questions. But the direction fits what I'd expect.

So I'd open it on a few checked tables with written definitions, with an account that can only read, that sees no personal data, and that has a cost limit. The answer shows the definition and the SQL. If a question is outside, it should say so instead of guessing.

I'd test it like software: fifty real questions with known answers, again after each change.

And I'd say to managers: for "how was last week", use it. For a number that goes to the bank, ask us.

### Q8. Your team of three gets forty requests a week. What do you change?

I'd read four weeks of requests before I change anything. Usually they fall into a few kinds, and one of them is "the number looks wrong". That kind I'd attack at the cause, because each takes half a day.

Many of the others are the same question with another filter. One good table and an hour with the five people who ask most replaces twenty requests.

For the rest there's one entrance and one meeting a week with the people who send them. Each request names the decision behind it. It's surprising how many are withdrawn at that line. They decide the order. I don't.

And I'd keep a share free, say a third of the week, for repairs and for things that reduce requests. If I let it be eaten up, next quarter there are fifty.

I'd show two numbers after three months: how long a request waits, and how many came because something was wrong. If only the first one gets better, we've just become faster at the wrong work.

### Q9. Would you move from your current warehouse to another one that promises to be 40% cheaper?

Not for the promise. I'd want to know why we pay what we pay. If half of it is waste, I clean up first. It's the cheapest migration there is.

Then I'd make an honest sum. Moving 400 models, checking that each number is the same, running both for months, teaching thirty people. That's perhaps two people for a year. With 40% of 150,000 saved, we'd be even after four or five years, and by then the prices have changed.

I'd do it for other reasons: the vendor can't do something that we need, the contract gets worse, or the rest of the company moves to that cloud anyway.

If we go, then in slices. One subject area, both systems in parallel, automatic comparison of the results, and then we switch the old one off, really. The most expensive state is 80% done.

To be less tied next time, I'd keep raw data in an open format and business rules in plain SQL. That's worth doing even if we stay.

### Q10. Who should own data quality: the data team or the teams that produce the data?

Both, for different parts, and that has to be written down.

The producer knows whether an order can have no customer. They own what's true at the source: the meaning of the columns, and that they're filled correctly. The data team owns what happens afterwards: that nothing gets lost or doubled on the way, and that the joins are right. And a person in the business owns the definition.

If the data team owns everything, it repairs the same fault every morning behind the source. It looks helpful, and it hides the problem from the only people who can solve it.

So when a check fails, the message goes to whoever can repair it. For that they need a reason to care. I'd show them what their fault caused: "600 parcels had no weight, and the invoice from the carrier couldn't be checked."

In practice I begin with one table and one willing team. An organisation chart with "data owners" for 300 tables looks complete and changes nothing.

### Q11. A manager wants a number by five o'clock. You know that the data behind it is shaky. What do you do?

I give them something they can use, with its limits in the same sentence.

"Between 38,000 and 42,000 customers. I can't say it more exactly today, because returns from two countries are missing." A range is honest, and for many decisions it's enough. I ask what it's for. If they need to know "more or less than 30,000?", we're done.

What I don't do is send 40,137 and put the doubt into a footnote. The footnote gets lost at the first copy, and the number gets a life of its own.

If they insist on one number, I write "about 40,000, preliminary" into the cell itself and not below it. And I say when the good one comes.

If it's for something that can't be taken back, like a statement to investors, I'd say no to today and explain why, and I'd tell my manager. That's rare. If I say it every week, nobody believes me on the one day when it matters.

### Q12. Is it a problem if analysts run their queries on the production database?

It works for a while, and that's why it's so common. A few careful queries at noon hurt nobody.

The trouble comes in three ways. A large query takes memory and disk from the customers' requests. A query that runs for an hour keeps the database from cleaning up old row versions, so that tables grow. And the analysts see personal data that they don't need.

The first step is cheap: a replica for reading, separate logins with a time limit, and views without private fields. That's a week and holds for a year or two. Long reports on a replica have a price too: Postgres may cancel them, or has to keep old rows on the primary. So the time limit stays.

A warehouse comes when they need data from several systems, or history that the shop overwrites, or when queries take minutes.

I wouldn't just forbid it. They'd export files to their laptops, which is worse in every respect. I'd offer the better place first and close the old one a month later.

### Q13. How do you decide which pipelines wake somebody at night?

By what's worse at eight in the morning. For most tables, the answer is: nothing is. The job tries again, and somebody repairs it at nine.

A call at night needs two things. Harm that grows by the hour, such as money that's paid out or customers who see something wrong, and something that the person can do in the dark. If the source is down and all I can do is wait, I shouldn't be woken.

So I'd give each important table a time by which it must be ready, agreed with its users. The alarm goes off when that time is in danger, not when a single step fails. One alarm for the table and not nine for the steps before it.

I'd count the calls every month. If one was for nothing, the rule gets changed in the same week.

And there's a fair exchange: teams that want night duty for their table share the cost of it. Most of them then find that nine o'clock is all right.

### Q14. How do you find out whether your data team is doing good work?

Not by the number of pipelines or dashboards. More of them may be a bad sign.

I'd look at three things. Trust: how often did users find an error before we did? That number should go down, and I'd publish it. Use: which of our tables are read by people who decide something? And time: how long does it take from a reasonable question to a reliable answer?

Then I ask. Twice a year, four people from the business, the same question: "Tell me about a decision in the last months in which our data helped, and one in which it didn't." The second half is the useful one.

I'd be careful with money. "We generated two million in value" can't be proven, and everybody knows it. A concrete case is better: with the return rate per product, purchasing dropped eleven products, and returns went down.

If nobody can name a decision, we've built a museum. Then I'd rather stop something than build more.

## Problem solving

### Problem 1: Two numbers for October

Finance reports 1,240,000 for October. The sales dashboard shows 1,312,400. Both departments are sure of their number, and the management meets tomorrow at ten. You have an afternoon. What do you do, and what do you bring to the meeting?

#### Solution

**Don't ask who's right.** Ask what each of them counts. Get both queries or rules, not only the results.

**Explain the difference piece by piece.** 72,400 lie between them. Take the rules that differ and calculate each effect on the same October data:

| Difference | Amount |
| --- | --- |
| Refunds: finance takes them off, the dashboard doesn't | 41,900 |
| Cancelled orders that were never paid | 18,300 |
| First and last hours of the month: UTC against local time | 9,700 |
| Not explained | 2,500 |
| Sum | 72,400 |

The order of the steps matters a little, because an order can be both late in the month and refunded. So calculate them one after the other, each on what's left, and say so.

**Stop at the small rest.** 2,500 are 0.2%. Say it, give it a date, and don't spend the night on it.

**Bring one page.** The table above, and a proposal: "For results, we use finance's number. The dashboard gets a second line with the same rule, named 'net sales'. The old one is called 'orders placed' from now on, because that's what it is and what marketing needs." So nobody loses, and two different things get two names.

**Ask for one decision:** who owns the definition of net sales from today on? Without that name, you'll meet again in January.

**Afterwards:** a daily check that compares the new line with finance's total and speaks up when they differ by more than half a percent.

### Problem 2: Three wishes, two people, one quarter

You lead two engineers. There are thirteen weeks and three requests:

1. Marketing wants a model that predicts which customers will leave (10 weeks). The campaign it's for isn't planned yet.
2. Finance needs six days for the month's closing, because orders and payments are matched by hand. An automatic match would make it two (7 weeks).
3. Deleting a customer's data on request works in the shop, but not in the warehouse. Requests are open, the legal deadline is running (4 weeks).

And about six person-weeks go into keeping things running. What do you do?

#### Solution

**The sum:** two people for 13 weeks are 26 person-weeks. Six for running things leave 20. If the estimates are weeks for one person, the wishes add up to 21. It looks like it nearly fits. It doesn't: no estimate has a reserve, and people get ill. Plan with 16.

**First number 3.** It isn't a wish but a duty, and it's the smallest. Until it's built, delete the open requests by hand this week, with a list of all the places where the data is.

**Then number 2.** The value is clear and comes every month: four days earlier, and fewer mistakes in numbers that everybody uses. That makes 11 of the 16.

**Number 1 not this quarter, but not simply "no".** Ask marketing what the campaign would do with the list. With the five weeks that are left at best, offer something small in two: a list of customers who used to buy every two months and haven't for four. It's one SQL query with a window function. If they really write to these people and it works, they have a reason for a model, and you have something to compare it with.

**How to say it:** "We'll finish deletion by the end of January and the match for finance by the end of March. You get a simple list in February. If it's used, we'll talk about the model in April." Put the three dates into one message to all three, so that nobody hears a different version.

**What would change the plan:** if a campaign with a date and a budget exists, the simple list moves forward, before number 2.

## Recap

- Ask which decision hangs on the number, what late and wrong would cost, and who defines it.
- Look into the usage log before you believe "real time".
- A wrong number that has travelled: say it today, show old and new, check against something outside.
- A bill or a pile of tables: start with who uses what.
- 80 GB and two people don't need eight systems.
- Give producers a check in their own build, not a rule from above.
- AI may write SQL on a few checked tables, read-only, with a cost limit and a test set.
- A range with a reason beats an exact number with a footnote.
- Every decision has a price, an owner, and a fact that would turn it round.
