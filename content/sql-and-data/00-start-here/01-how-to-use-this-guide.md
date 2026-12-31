---
title: How to Use This Guide
summary: "Four jobs around data and what their interviews ask, a small shop database to practise on, plans for 1 day, 1, 4 and 8 weeks, and one way to solve an SQL question aloud."
level: core
tags: [sql, data-engineering, interview, study-plan, career]
checked: 2026-12-30
---

## Overview

A shared editor, ten minutes into an SQL round. The task: "Show the last order of each customer." After two minutes the candidate says "done".

```sql
select customer_id, status, max(placed_at)::date as last_order
from orders
group by customer_id, status
order by customer_id, last_order;
```

```text
 customer_id |  status   | last_order 
-------------+-----------+------------
           1 | shipped   | 2026-03-18
           1 | paid      | 2026-04-28
           2 | shipped   | 2026-04-03
           3 | shipped   | 2026-03-05
...
(8 rows)
```

The interviewer asks one thing: "What is one row of your result?" Six customers have ordered, and there are eight rows. Customer 1 is there twice. The query answers another question: the last order of each customer **in each status**.

It ran, it looked fine, and it was wrong. That's what makes SQL different from most code you've written: a mistake seldom gives an error. It gives a number.

**This track** goes from the first `select` to a data platform. It's for engineers who write models with an ORM and have written little SQL by hand, and for those who want to move towards data. **Data engineering** means bringing data from where it's made to where people decide with it, every day, so that they can trust it. You don't need experience with a warehouse. Each term is explained when it first appears.

Interviewers in this field ask three things again and again: can you write the query, how do you know that it's right, and what happens when a day goes wrong?

### Your first hour

1. Read this page up to "The interviews", and the part about solving a question aloud.
2. Set up the small shop below. It takes ten minutes.
3. Read From Models to SQL. It starts from code that you know.

## The jobs

| Role | Main question | Typical day |
| --- | --- | --- |
| Backend engineer with an SQL round | Is this endpoint right and fast? | Models, queries, indexes, migrations |
| Data engineer | Does the data arrive, complete and once? | Pipelines, warehouse tables, failures |
| Analytics engineer | Does this number mean what people think? | SQL models, tests, definitions, dashboards |
| Data platform engineer | Can the others do this safely by themselves? | Orchestration, access, cost, clusters |

A **warehouse** is a database built for questions over many rows, such as "sales by country and month". A **pipeline** is a program that moves and changes data on a schedule or all the time.

Titles overlap. In a company with 60 people, one person has all of these jobs. A "data engineer" at one place writes SQL all day, at another they run Kafka. Read the duties in the advert and ignore the title.

### An honest look at the market

- In the Practical Data survey of late 2025 (1,101 answers, one author's community), 42% expected their data team to grow and 7% expected it to shrink. 51% named "no clear owner" as a pain.
- In Stack Overflow's survey of 2026, 58% of developers use SQL, second only to JavaScript. PostgreSQL is the most used database.
- 82% in the first survey use AI tools daily for work. Only 13% use them for data modelling. Knowing what a table should mean is still asked of people.

Both are surveys of people who chose to answer. They show a direction and no more.

## The interviews

Few companies publish their process. This is a common pattern, so ask the recruiter about your case.

| Round | Who gets it | What they look at |
| --- | --- | --- |
| Live SQL, 30 to 60 minutes | All four roles | Joins, grouping, windows, nulls, and how you check |
| Python | Data and platform, often backend | Clean up a file, call an API, handle errors |
| Data modelling | Data and analytics engineers | From a business to tables, facts and dimensions |
| Pipeline or system design | Data and platform, senior backend | Late data, reruns, cost, failure |
| Database depth | Backend, platform | Indexes, plans, locks, safe changes |
| Behavioural | All | A wrong number, a conflict about a definition |

The live round can be fast. For one large company, candidates report five SQL and five Python tasks in 60 minutes. Speed comes from having typed the patterns before, not from thinking faster.

**May I use AI?** It differs. In a survey by Karat, a firm that runs interviews, 62% of 400 engineering leaders forbid it (January 2026). Others allow it with limits. Ask before the day, and train without it, because then both cases work.

Four questions for the recruiter:

- Which SQL dialect, and does the query really run in the editor?
- Is there a modelling or a design round, and for which level?
- Does the team build pipelines, dashboards, or the platform below them?
- May I use documentation or an AI assistant?

## One small shop for the whole track

Nearly all examples use **Tarn**, a small online shop for outdoor gear. You'll read faster once you know its tables:

```mermaid
flowchart TD
  C["customers"] -->|"place"| O["orders"]
  O -->|"contain"| I["order_items"]
  P["products"] -->|"appear in"| I
  O -->|"are paid by"| Y["payments"]
```

Later pages add two tables: `refunds` and `events` (what people do in the app). Prices are whole cents, so 12900 means 129.00.

Save the next three blocks in one file, `shop.sql`.

```sql
create table customers (
  id bigint primary key,
  email text not null unique,
  country text not null,
  created_at timestamptz not null
);
create table products (
  id bigint primary key,
  name text not null,
  category text,
  price_cents int not null
);
create table orders (
  id bigint primary key,
  customer_id bigint not null references customers (id),
  status text not null,
  placed_at timestamptz not null
);
```

```sql
create table order_items (
  order_id bigint not null references orders (id),
  product_id bigint not null references products (id),
  quantity int not null,
  unit_price_cents int not null,
  primary key (order_id, product_id)
);
create table payments (
  id bigint primary key,
  order_id bigint not null references orders (id),
  amount_cents int not null,
  method text not null,
  paid_at timestamptz not null
);
insert into customers values
  (1, 'ana@example.com', 'PT', '2026-01-04 09:12+00'),
  (2, 'ben@example.com', 'DE', '2026-01-11 18:40+00'),
  (3, 'chloe@example.com', 'FR', '2026-02-02 07:55+00'),
  (4, 'deniz@example.com', 'DE', '2026-02-14 21:03+00'),
  (5, 'emil@example.com', 'SE', '2026-03-01 12:30+00'),
  (6, 'farah@example.com', 'PT', '2026-03-09 16:21+00'),
  (7, 'goran@example.com', 'DE', '2026-04-20 10:00+00'),
  (8, 'hana@example.com', 'FR', '2026-05-05 08:08+00');
```

```sql
insert into products values
  (1, 'Rain jacket', 'clothing', 12900), (2, 'Wool socks', 'clothing', 1500),
  (3, 'Tent for two', 'camping', 24900), (4, 'Gas stove', 'camping', 4900),
  (5, 'Head torch', 'camping', 3500), (6, 'Map of the Alps', null, 1200);
insert into orders values
  (101, 1, 'shipped', '2026-03-02 08:15+00'), (102, 2, 'shipped', '2026-03-02 19:47+00'),
  (103, 3, 'shipped', '2026-03-05 11:20+00'), (104, 1, 'shipped', '2026-03-18 20:05+00'),
  (105, 4, 'paid', '2026-03-31 22:30+00'), (106, 5, 'cancelled', '2026-04-01 09:00+00'),
  (107, 2, 'shipped', '2026-04-03 13:10+00'), (108, 6, 'shipped', '2026-04-10 07:45+00'),
  (109, 1, 'paid', '2026-04-28 17:30+00'), (110, 3, 'new', '2026-05-01 10:10+00');
insert into order_items values
  (101, 1, 1, 12900), (101, 2, 2, 1500), (102, 3, 1, 24900), (103, 2, 3, 1500),
  (103, 6, 1, 1200), (104, 4, 1, 4900), (104, 5, 1, 3500), (105, 3, 1, 22900),
  (105, 5, 2, 3500), (106, 1, 1, 12900), (107, 2, 4, 1400), (108, 1, 1, 12900),
  (108, 6, 1, 1200), (109, 5, 1, 3500), (110, 3, 1, 24900);
insert into payments values
  (501, 101, 15900, 'card', '2026-03-02 08:16+00'),
  (502, 102, 24900, 'card', '2026-03-02 19:48+00'),
  (503, 103, 5700, 'paypal', '2026-03-05 11:21+00'),
  (504, 104, 8400, 'card', '2026-03-18 20:06+00'),
  (505, 105, 10000, 'gift card', '2026-03-31 22:31+00'),
  (506, 105, 19900, 'card', '2026-03-31 22:32+00'),
  (507, 107, 5600, 'paypal', '2026-04-03 13:12+00'),
  (508, 108, 14100, 'card', '2026-04-10 07:46+00'),
  (509, 109, 3500, 'card', '2026-04-28 17:31+00');
```

The data is small and full of traps on purpose: a customer who never ordered, a product without a category, a cancelled order, one order paid in two parts, one placed late in the evening on the last day of a month.

### Way one: Postgres in a container

The track runs on PostgreSQL 18. (Version 19 came out in November 2026. Pages mention it where it changes an answer.)

```bash
docker run -d --name shop -e POSTGRES_PASSWORD=learn postgres:18
until docker exec shop pg_isready -q -h 127.0.0.1; do sleep 1; done
docker exec -i shop psql -q -U postgres < shop.sql
docker exec -it shop psql -U postgres
```

The second line waits until the server is ready. The last one opens `psql`, the command line of Postgres. Four commands are enough at first: `\d` lists the tables, `\d orders` shows one, `\timing` measures each query, `\q` leaves. `docker rm -f shop` removes everything.

### Way two: DuckDB, without a server

**DuckDB** is an analytics database that runs inside your Python process, like SQLite does. The same file works there:

```python
import duckdb  # pip install duckdb

db = duckdb.connect()
db.execute(open("shop.sql").read())
print(db.sql("select country, count(*) from customers group by country"))
```

Use Postgres for transactions, locks and indexes. Use DuckDB for files, large tables and everything that smells like a warehouse.

## Solving an SQL question aloud

Five steps, in this order. Say each one.

1. **One row is what?** Of the result, before you type.
2. **What counts?** Cancelled orders, ties, nulls, which time zone, both ends of the period.
3. **Which tables, and where do rows multiply?** An order has many items.
4. **Build in named steps.** Run each one.
5. **Check one case by hand,** and say what you'd check on real data.

An example: *"Which customers ordered in March and came back in April?"*

- **One row:** "One customer who did both, with the number of orders in each month."
- **What counts:** "I leave out cancelled orders. I take months in UTC. For the Berlin office, an order of 31 March, 22:30 UTC, is already April. Is UTC fine?"
- **Tables:** "Only `orders`. The email is in `customers`, one per order, so that join doesn't multiply."
- **Build:** first one row per customer with two counts, then the filter.

```sql
with per_customer as (
  select
    customer_id,
    count(*) filter (where placed_at < '2026-04-01 00:00+00') as march,
    count(*) filter (where placed_at >= '2026-04-01 00:00+00') as april
  from orders
  where status <> 'cancelled'
    and placed_at >= '2026-03-01 00:00+00'
    and placed_at < '2026-05-01 00:00+00'
  group by customer_id
)
select c.email, p.march, p.april
from per_customer p
join customers c on c.id = p.customer_id
where p.march > 0
  and p.april > 0
order by c.email;
```

```text
      email      | march | april 
-----------------+-------+-------
 ana@example.com |     2 |     1
 ben@example.com |     1 |     1
```

- **Check:** "Ana has 101 and 104 in March and 109 in April. Right. Emil has only a cancelled order in April, so he must be missing. He is."

Don't worry if `filter` or `with` is new. The sections on SQL explain both. Look at the order of the steps.

> [!SENIOR]
> Ask your question about the time zone or the cancelled orders even if you're sure. Then say what you'll assume, and go on. You don't need an answer to start, but the others have to know what you've assumed.

## Which sections for which job

The track has 15 sections and 67 topics. A topic takes a little over half an hour to read, so plan about 38 hours, and at least as long again at the keyboard.

| Section | What you learn |
| --- | --- |
| 00 Start Here | This page, from models to SQL, the words |
| 01 SQL Foundations | Filters, joins, groups, subqueries, changing data |
| 02 Advanced SQL | Windows, latest row, sessions, trees, long queries |
| 03 Data Modelling | Keys, normal forms, constraints, history |
| 04 Inside the Database | Plans, indexes, row versions, isolation, locks |
| 05 Running a Database | Slow queries, safe changes, copies, access |
| 06 Warehouses and Lakes | Columns, engines, Parquet, Iceberg, cost |
| 07 Analytics Modelling | Star schema, history, metrics, dbt |
| 08 Pipelines | Loads, reruns, orchestration, change capture |
| 09 Spark, 10 Streaming | Many machines, and data that never ends |
| 11 Quality and Governance | Tests, contracts, privacy, wrong numbers |
| 12 Design Cases, 13 Problem Solving | A method, four cases, 24 SQL problems, bugs, exercises |
| 14 Senior and Behavioural | Judgement, true stories, revision |

| The job says | Read first | Then |
| --- | --- | --- |
| Backend with an SQL round | 01, 02, 04 | 03, 05 |
| Data engineer | 01, 02, 08 | 03, 06, 07, 11, 12 |
| Analytics engineer | 01, 02, 07 | 03, 06, 11 |
| Data platform | 01, 05, 08 | 02, 06, 09, 10, 11, 12 |

Everybody ends with 13 and 14.

If you have time for only one section, take **02 Advanced SQL**, after a quick pass through 01. Those patterns are named in nearly every report about SQL rounds.

### How to read a topic

Read it once with the shop open beside it. Before you look at an output, say how many rows you expect. That habit teaches more than the queries. Two days later, answer the questions aloud in **Practice mode**, which hides the answers.

## Study plans

The plans for 4 and 8 weeks count on an hour each weekday and four hours at the weekend.

### Four weeks

| Week | Backend with SQL round | Data engineer |
| --- | --- | --- |
| 1 | Section 01, Models to SQL | Section 01, window functions |
| 2 | Section 02, warm-up problems | Section 02, ingestion, reruns |
| 3 | How a query runs, indexes, explain, isolation, locks | Orchestration, change capture, star schema, history, dbt |
| 4 | Slow queries, safe changes, hard problems, find the bug | Columns, Parquet, quality tests, design method, one case |

Do two or three SQL problems every weekend from week 1 on, with a clock and without help. In the last weekend, read the recaps and answer the behavioural questions aloud.

### Eight weeks

All 67 topics in the order of the track: seven to nine a week at first, about eleven in the last two.

| Weeks | Sections | Build or try |
| --- | --- | --- |
| 1 and 2 | 00, 01, 02 | The shop in Postgres, one problem a day |
| 3 and 4 | 03, 04, 05 | Break something: a deadlock, a slow query, a restore |
| 5 and 6 | 06, 07, 08 | Shop to Parquet, a star schema in dbt with tests, daily loads |
| 7 and 8 | 09 to 14 | One design on paper a week, mock rounds |

If you're late, take Spark and streaming only if the advert names them.

### One week, three hours a day

| Day | First half | Second half |
| --- | --- | --- |
| 1 | Rapid-fire revision, aloud | Joins, grouping |
| 2 | Window functions, top N and latest row | Seven warm-up problems |
| 3 | Gaps, islands and sessions | Three hard problems with a clock |
| 4 | Two subjects from the advert | Their questions, aloud |
| 5 | Indexes and explain, or star schema and dbt | Find the bug in SQL |
| 6 | Design method, one case | Three true stories |
| 7 | Recaps of your weak subjects | Stop early |

### One day, five hours

1. Rapid-fire revision, once through. Write down what you missed (75 minutes).
2. Joins and window functions: traps, recap, type three queries yourself (75 minutes).
3. Six warm-up problems, aloud, with the five steps (75 minutes).
4. One subject from the advert (45 minutes).
5. Two true stories (30 minutes).

> [!TIP]
> If you fall behind, drop topics and keep the typing. Somebody who has written forty queries by hand is calmer than somebody who has read about four hundred.

## Pitfalls and interview traps

> [!TRAP]
> **Typing before asking.** You'd save thirty seconds and answer the wrong question. "One row per customer, right?" costs three seconds.

> [!TRAP]
> **"It runs, so it's right."** Say how many rows you expect before you run it, and compare. The query at the top of this page would have been caught by "I expect six".

> [!TRAP]
> **Silence.** For ten minutes, the interviewer sees only a cursor. A wrong idea said aloud can be corrected. A silent one can't.

> [!TRAP]
> **Tool names in place of ideas.** "I'd use Spark" for 2 GB. Say what the data needs: how much, how fresh, who reads it. Then name a tool.

## Interview questions

These open and close interviews. The technical ones are in the other topics.

### Q1. What is the difference between a data engineer, an analytics engineer and a data analyst?

They stand at different places of the same path. The data engineer brings data in: from the shop's database, from partners, from the app. They care about completeness, reruns, cost and failures at night.

The analytics engineer takes the raw tables in the warehouse and turns them into ones that people understand: one table of orders in which "revenue" means one agreed thing, with tests. Their tools are mostly SQL and version control.

The analyst answers questions with these tables and explains what follows from the answer.

In a small company it's one person. In a large one, the borders cause trouble, because a wrong number belongs to nobody. So I'd ask in an interview: who gets the message when a dashboard is wrong, and who may change the definition?

### Q2. You've used an ORM for years. How good is your SQL?

I'd be honest and precise. For example: "I read SQL well, because I check what our ORM sends. I've written joins, grouping and window functions by hand on a practice database for the last weeks. I'm not yet as fast as somebody who does it all day."

Then I'd say what carries over. I know why a list page sends 200 queries. I know transactions and indexes from running an API. What was new for me: thinking about whole sets of rows, and checking a result that has no error to warn me.

I'd offer to show it. "Give me a table and a question, and I'll talk while I write." It's a better proof than a number from one to ten. If I say eight, the next question is chosen for a nine.

### Q3. You get an SQL task and are asked to think aloud. What do you say in the first minute?

I repeat the task as one row: "So the result has one row per customer, with the date of the last order. Is that right?"

Then I ask about what could count differently. Do cancelled orders count? What if two orders have the same time? Should customers without an order appear? Which time zone is a day in? I pick the two that matter here, not all four.

Then the tables: "I need orders, and customers for the name. One customer per order, so the join keeps the number of rows."

Only then do I type, in steps that I can run one by one. That minute costs little, and it saves the case in which I've solved something else well.

### Q4. What is wrong with this query? It should show the last order of each customer.

```sql
select customer_id, status, max(placed_at) as last_order
from orders
group by customer_id, status;
```

It groups by customer and status, so there's one row for each pair. A customer with a shipped and a newer paid order appears twice. The status was probably added to `group by` because the database complained without it.

If I take the status out, I lose the column that they want. The problem is that I need a whole row and not a maximum. In Postgres I can write:

```sql
select distinct on (customer_id) customer_id, id, status, placed_at
from orders
order by customer_id, placed_at desc, id desc;
```

It keeps the first row for each customer in this order. The `id` at the end decides if two orders have the same time. In other databases I'd use `row_number()` and keep number 1.

As a check, the number of rows must equal `count(distinct customer_id)`.

### Q5. You're stuck in the middle of a live SQL round. What do you do?

I go back to something that runs. I take the last step that worked, show its rows, and say what the next step has to change: "Here I have one row per order. I need one per customer and month."

If I've forgotten the syntax, I say it: "I want the previous row's date for the same customer. The function is `lag`, and I'm not sure about the order of the parts." Most interviewers help with a word, because they don't test memory.

If the approach is wrong, I say that too, and why. "This join gives me each order twice, so I'll sum the items first." Changing the plan for a reason looks good.

What I avoid is changing things at random until the red text goes away. It's visible, and at the end I can't explain my own query.

### Q6. Your query works. "And how would it run on a billion rows?" What do you answer?

I ask where it runs, because the answer differs.

In Postgres behind an app, I'd ask how many of the billion this query needs. If it's one customer's orders, an index finds them, and the table size hardly matters. If it needs all rows, no index helps. I'd do that work once, at night, and store the result, or move it to a warehouse.

In a warehouse, I'd look at how much is read: only the columns I need, and a filter on the date by which the table is divided. Then the join: is one side small, or does all data have to move between machines?

In both I'd say what I'd measure: the plan and the rows read, before I change anything. And I'd ask how fast it has to be. For a report at six in the morning, two minutes are fine.

### Q7. How do you know that a number from your query is right?

I don't start from the query. I start from something else that should give the same number.

First, the count of rows. If one row is one order, `count(*)` and `count(distinct order_id)` have to be equal. Then a total from the source: the sum in my report against the plain sum of the payments table, without joins. Then one case by hand: I pick a customer, read their orders, and calculate it myself.

Then I look for what's missing. How many rows did the inner join lose? How many have no category?

Finally I show the number to somebody who knows the business. "Does 40,000 in a week sound right?" has caught mistakes that no test would have found, for example that test orders were in it. The checks that caught something become automatic tests.

### Q8. How much Python does a data engineer need?

Enough to write a small program that others can run at night. It reads from an API page by page, copes with a missing field, retries a failed call, writes to a place where a second run does no harm, and says clearly when it gives up. With tests.

I don't need clever algorithms often. More useful are dates and time zones, reading a large file in pieces, and knowing when to leave Python: summing up 50 million rows belongs in the database.

The library changes with the size. For a file that fits in memory, pandas or Polars. DuckDB also handles files larger than memory on one machine. Beyond that, the warehouse or Spark.

For an analytics engineer it's less, perhaps an hour a week. For a platform engineer more, because they write tools for the others.

### Q9. You have never worked with a warehouse. Why should we take you for a data role?

"Because half of the job is what I've done for years: code that runs every day without me, clear errors, tests, reviews, and being called when it breaks. I also come from the side where your data is made. I know why a backend team renames a column without telling anybody, and how to agree with them so that it doesn't happen.

What's new for me are the storage and the bills. I've read how a columnar table works, and I've built a small version of our kind of problem with open tools: a shop database, daily loads, a model with tests. I ran the same day twice, and the numbers stayed the same.

What I can't show you is experience with your volume. I'd want a colleague to look at my first large jobs, before they cost something."

### Q10. How do you use AI for SQL, and what do you not trust it with?

I let it write drafts, explain a long query that I've inherited, and translate between dialects. It's quick at that.

What it can't know is what our tables mean. That `status = 'paid'` includes orders that were refunded later. That test accounts have a country of their own. A query on wrong assumptions looks as tidy as a right one, and it gives no error.

So I check it like any other: what is one row, where could rows multiply, does the total match the source? If I can't explain a line, it doesn't go in.

In data, I'm also careful about where the question goes. Real rows with names don't belong in an outside tool unless the company has agreed to that.

### Q11. You're the first data person in a company with 50 people. What do you do in the first month?

I talk before I build. Who decides what with which number today, and which of these do they not trust? That gives me perhaps three questions that matter, for example "which products bring money after returns?"

Then I build one thin path for one of them, from the source to a table to a chart. A copy of the shop's database every night, a few SQL models with tests in Git, one dashboard. Boring tools that I can leave alone for a week.

In parallel I'd stop one risk: people who run heavy queries on the production database. They get a read copy.

What I'd leave out: streaming, a large platform, a tool for each layer. We have a few gigabytes.

At the end of the month I'd show one number that somebody uses, and a list of what isn't right yet. If they've never found an error in it, they probably don't look at it.

### Q12. Do you have any questions for us?

Yes. These tell me the most:

- "Tell me about the last wrong number that reached somebody important. How was it found?" I hear whether they have checks, and how they treat people.
- "Who defines what an active customer is?" If three people start talking, I know my first project.
- "What happens when last night's load has failed and it's eight in the morning?"
- "How do backend teams tell you that a table will change?"
- "What part of the data stack would you not build again?"

If there's time, I ask what the person before me spent most of their week on. It's the best description of the job.

## Recap

- SQL seldom fails loudly. Say what one row is, and how many rows you expect, before you run it.
- Read the duties, not the title. One person often has all four jobs.
- Install the small shop. It's full of traps on purpose.
- Five steps aloud: one row, what counts, where rows multiply, named steps, one case by hand.
- If you have time for one section after the basics, read Advanced SQL. If you do one thing, type.
- Practise without AI, and ask the recruiter if you may use it.
- "On a billion rows?" means: how many does this query need to read?
- A number is right when a second way gives the same one.
