---
title: How to Use This Guide
summary: "How a senior Python interview loop works, what each section of this track is for, three study plans (six weeks, two weeks, three days) and one formula for answering any question."
level: core
tags: [interview, study-plan, roadmap, python, backend, senior]
checked: 2026-12-23
---

## Overview

This track prepares you for senior Python and backend interviews. It starts from the first line of Python and ends with system design. You don't need to know Python yet, but you should already be an experienced programmer.

The whole track is close to 80 hours of reading. Nobody reads all of that before an interview, and you shouldn't try. This page helps you choose: how the interviews work, which section helps in which round, and which topics to read in the time you have.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** read the Python for Swift, Kotlin and Dart Engineers topic right after this page. It maps what you know to Python and to server code, so every later topic goes faster.

## How a senior Python loop works

Most loops have four to six conversations. Small companies join some of them, and larger ones add a second design or coding round.

| Round | What they check | A senior answer |
| --- | --- | --- |
| Screen, 30 min | Fit, level, basic Python | A clear two-minute story, short correct answers |
| Coding, 45 to 60 min | Clean Python under time pressure | Questions first, a simple version, then tests and cost |
| Framework and database, 60 min | FastAPI or Django, SQLAlchemy, Postgres, asyncio | What happens inside, and what breaks under load |
| System design, 45 to 60 min | Structure, estimates, trade-offs | Few boxes, each with a reason, and two deep parts |
| Behavioural, 45 min | Ownership, conflict, leading people | True stories with your own actions and a result |

```mermaid
flowchart TD
  A["Screen"] --> B["Coding"]
  B --> C["Framework and database"]
  C --> D["System design"]
  D --> E["Behavioural"]
  E --> F["Decision and level"]
```

Three things vary, so ask the recruiter about them:

- **Take-home or live coding.** A take-home is often a small API with a database. The talk about it afterwards is the real interview: why this structure, what is missing, what breaks first.
- **The coding style.** Some companies ask algorithm problems. Others ask you to build or fix a small piece of a service.
- **The rules for tools.** Some rounds allow documentation or an AI assistant, others forbid both. Ask before the day.

### What changes at senior level

At mid level the question is "can you build this correctly?". At senior level it becomes "can we trust your judgement?". Four signals matter most.

1. **Depth on demand.** You say "use `selectinload`", and you can also explain which queries it sends and when a join is better.
2. **Trade-offs.** You say when a tool fits, what it costs, and what would change your mind.
3. **Failure.** You talk about timeouts, retries, two requests at the same moment and a bad deploy, without being asked.
4. **Scope.** Your examples include other people: a team, a migration, an incident, an old client that you can't break.

> [!SENIOR]
> The level is often decided in the design and behavioural rounds. If you know the language already, spend at least a third of your time there. Many strong programmers prepare only for coding, and get an offer one level lower.

## How the track is organised

There are 17 sections, numbered 00 to 16. The hours are reading time only. Practice comes on top.

| Section | What you learn | Hours |
| --- | --- | --- |
| 00 Start Here | This page, and the map from mobile to Python | 1 |
| 01 The Python Language | Names, collections, functions, classes, errors, imports | 7.5 |
| 02 Advanced Python | Generators, decorators, context managers, standard library | 5 |
| 03 Type Hints | Annotations, generics, type checkers | 2 |
| 04 Runtime Internals | Bytecode, memory, the GIL, how dicts work | 2.5 |
| 05 Concurrency and asyncio | Threads, processes, the event loop, tasks | 7.5 |
| 06 Tooling and Packaging | uv, project layout, Ruff | 2 |
| 07 Web APIs and FastAPI | HTTP, FastAPI, Pydantic, authentication, pagination | 8 |
| 08 Databases with SQLAlchemy | Modelling, sessions, queries, locks, indexes, migrations | 8 |
| 09 Caching, Queues and Integration | Redis, workers, events, calling other services | 3 |
| 10 Architecture and Design Patterns | SOLID, patterns, layers, splitting systems | 5 |
| 11 Testing | pytest, fakes, API and database tests | 4 |
| 12 Performance | Profiling, faster code, API latency, NumPy and pandas | 2.5 |
| 13 Delivery and Operations | Docker, CI/CD, servers, security, observability | 5 |
| 14 Backend System Design | A framework and eight case studies | 8 |
| 15 Problem Solving | Coding patterns, puzzles, live exercises | 5.5 |
| 16 Senior and Behavioural | Judgement questions, STAR stories, fast revision | 1.5 |

### Which sections help in which round

| Round | Read first | Then |
| --- | --- | --- |
| Screen | 01, Rapid-Fire Revision | 04, 05 |
| Coding | 01, 15 | 02, 12 |
| Framework and database | 07, 08 | 05, 09, 11 |
| System design | 14, 09 | 08, 13 |
| Behavioural | 16 | 10, for design decisions you can defend |

### How the sections depend on each other

You don't have to read in order, but some sections stand on others:

```mermaid
flowchart TD
  L["01 Language"] --> A["02 Advanced Python"]
  L --> T["03 Type Hints"]
  A --> C["05 Concurrency"]
  T --> W["07 FastAPI"]
  W --> D["08 Databases"]
  C --> I["09 Queues and Redis"]
  D --> I
  I --> S["14 System Design"]
```

## How to read a topic

Most topics have the same parts in the same order.

| Part | How to use it |
| --- | --- |
| Overview | Read it once: what the thing is and why it is asked |
| How it works | Read it slowly, then explain it aloud without looking |
| Code examples | Type the important ones and change something |
| Pitfalls and traps | Read again on the day before |
| Interview questions | Answer aloud in Practice mode |
| Problem solving | Try first, then open the solution |
| Recap | Your revision notes |

The coloured boxes hold the most useful lines. **TRAP** is a common wrong answer with the right one. **SENIOR** is what lifts a correct answer to a senior one. **WARNING** is something that breaks in production.

### Practice mode

**Practice mode** hides the answers, so each question becomes a card.

1. Read the question and answer **aloud**, in full sentences, in about a minute.
2. Reveal the answer. What was missing: the direct answer, the reason, or the trade-off?
3. Write down the weak ones, and repeat them two or three days later.

Reading feels like learning, but interviews test speaking. Mark a topic as done when you can answer its questions aloud, not when you have read it.

## Study plans

Choose by the time you have and by where you start.

| Plan | For whom | Time |
| --- | --- | --- |
| Six weeks | Experienced engineer, new to Python | 90 min on weekdays, 3 hours at the weekend |
| Two weeks | You write Python, the interview is booked | 2 hours a day |
| Three days | The interview is this week | 4 hours a day |

A normal topic takes 35 to 55 minutes to read. So the plans leave many good topics out. Come back to those when a job description mentions them.

### The six-week plan

On weekdays, read one topic and use the second half of the session for its questions and code. At the weekend, read two more topics and finish that week's build. That is about 60 hours in total: half reading, half practice.

You build **one small API** over the six weeks. Any subject is fine, for example a library that lends books. It gives every topic a place to land. Start each build on a weekday and keep it small: it is practice, not a product.

**Week 1: the language**

| Day | Topic |
| --- | --- |
| 1 | Python for Swift, Kotlin and Dart Engineers |
| 2 | Syntax, Numbers and Strings |
| 3 | Names, Objects and Mutability |
| 4 | Lists, Tuples, Dicts and Sets |
| 5 | Functions, Arguments and Closures |
| Weekend | Control Flow, Comprehensions and Pattern Matching. Exceptions and Error Handling |

*Build:* a script that reads a CSV of books and prints a report, with the standard library only.

**Week 2: writing Python like a Python developer**

| Day | Topic |
| --- | --- |
| 1 | Classes, Inheritance and the MRO |
| 2 | Dataclasses, Enums and Value Types |
| 3 | Type Hints Fundamentals |
| 4 | Iterators and Generators |
| 5 | Decorators |
| Weekend | Context Managers. Environments, Dependencies and uv |

*Build:* turn the script into a typed project with uv. From this week on, also solve two or three problems a week from Arrays, Strings and Hash Maps.

**Week 3: an API**

| Day | Topic |
| --- | --- |
| 1 | HTTP and REST API Design |
| 2 | FastAPI Fundamentals |
| 3 | Pydantic: Validation and Serialisation |
| 4 | Dependency Injection in FastAPI |
| 5 | Errors, Middleware and Lifespan |
| Weekend | pytest Fundamentals. Authentication and Authorisation |

*Build:* the lending API with books in memory, login, one error format and tests.

**Week 4: the database**

| Day | Topic |
| --- | --- |
| 1 | Relational Modelling and Postgres Types |
| 2 | Engine, Models and Mappings |
| 3 | The Session and Unit of Work |
| 4 | Relationships and Loading Strategies |
| 5 | Queries with select() |
| Weekend | Transactions, Isolation and Locking. Migrations with Alembic |

*Build:* move the API to Postgres. Make sure that two people can't borrow the last copy, and prove it with a test.

**Week 5: concurrency and production**

| Day | Topic |
| --- | --- |
| 1 | Choosing a Concurrency Model |
| 2 | The Event Loop and Coroutines |
| 3 | Tasks, TaskGroups and Cancellation |
| 4 | The GIL and Free-Threaded Python |
| 5 | Indexes and Query Performance |
| Weekend | Redis and Caching. Docker for Python Services |

*Build:* put the API in a container, and add one index that you can justify with `EXPLAIN ANALYZE`.

**Week 6: the interview**

| Day | Topic |
| --- | --- |
| 1 | The System Design Framework |
| 2 | Design a URL Shortener |
| 3 | Background Jobs and Workers |
| 4 | Design a Ticket Booking System |
| 5 | Senior Engineering Questions |
| Weekend | Behavioural Questions with STAR. Rapid-Fire Revision |

*Practise:* one full mock round with another person, and ten puzzles from Output Prediction Puzzles.

> [!TIP]
> If you fall behind, cut topics, not practice. Four topics that you can explain are worth more than seven that you have only read.

### The two-week plan

You already use Python, so don't read topics from top to bottom. Open one in Practice mode, answer the questions, and read only the parts you missed.

| Day | Focus | Topics |
| --- | --- | --- |
| 1 | Find the gaps | Rapid-Fire Revision, all of it. List what you missed |
| 2 | Language | Names, Objects and Mutability. Functions, Arguments and Closures |
| 3 | Idioms | Decorators. Iterators and Generators |
| 4 | Runtime | The GIL and Free-Threaded Python. Memory, Reference Counting and Garbage Collection |
| 5 | asyncio | The Event Loop and Coroutines. Tasks, TaskGroups and Cancellation |
| 6 | FastAPI | FastAPI Fundamentals. Dependency Injection in FastAPI |
| 7 | Mock | A timed exercise from Python Live Coding Exercises |
| 8 | ORM | The Session and Unit of Work. Relationships and Loading Strategies |
| 9 | Correct data | Transactions, Isolation and Locking. Indexes and Query Performance |
| 10 | Production | Redis and Caching. Background Jobs and Workers |
| 11 | Design | The System Design Framework. One case study, drawn on paper |
| 12 | Design | Two more case studies, 40 minutes each |
| 13 | People | Senior Engineering Questions. Behavioural Questions with STAR |
| 14 | Rest | The questions you missed on day 1, and nothing new |

Change the days to fit the job. A Django team? Take Django, DRF and Flask Compared on day 6. A data-heavy product? Add NumPy and pandas for Backend Engineers.

### The three-day plan

There is no time to learn new areas. Make what you know easy to say.

| Day | First two hours | Last two hours |
| --- | --- | --- |
| 1 | Rapid-Fire Revision aloud, up to the FastAPI group | Ten problems or puzzles, timed |
| 2 | The rest of Rapid-Fire Revision, then the Recap of each topic in sections 07 and 08 | The System Design Framework and one case study |
| 3 | Five true stories in STAR form, spoken with a timer | Your weak questions again, then stop early |

> [!WARNING]
> Don't start a new library or a new theory in the last three days. It adds little, and it makes you doubt what you know well.

## How to answer any question

Use the same four steps for almost every technical question.

1. **Answer.** One or two sentences that answer exactly what was asked.
2. **Mechanism.** Why it is so, one level below the API.
3. **Trade-off.** When it is right, what it costs, what you would use instead.
4. **Example.** Something you saw, built or fixed. Ten seconds, not two minutes.

Then stop talking. The interviewer chooses where to go deeper.

Here is the formula with a common question: *"Why shouldn't you call a blocking library inside `async def`?"*

- **Answer:** "Because it stops every other request in that worker until it returns."
- **Mechanism:** "All coroutines of a process share one event loop on one thread. The loop can switch only when a coroutine waits at an `await`. A blocking call never gives control back."
- **Trade-off:** "The simplest fix is a plain `def` endpoint, which FastAPI runs in a thread. That pool has 40 threads by default. For many slow calls I'd use an async client."
- **Example:** "In my practice API, one slow request froze the health check too. I saw it when I ran both at the same time."

### Weak and senior answers

| Question | Weak | Senior |
| --- | --- | --- |
| How do you speed up this endpoint? | "Add Redis" | "First I count queries and read the plan. Then I decide" |
| Is this thread-safe? | "Yes, because of the GIL" | "No. Two threads can both pass the check before one writes" |
| Which framework? | "FastAPI, it's the fastest" | "It depends on the admin needs and the team. My default is..." |
| What if the call fails? | "I catch the exception" | "It may have worked. I need a timeout and an idempotency key" |

The senior column isn't longer. It names the condition, the mechanism or the failure.

> [!TIP]
> If you don't know, say what you do know and how you would check it: "I haven't used subinterpreters. They have separate GILs, so I'd expect data to be copied between them. I'd confirm that in the documentation." That is a good answer.

## Code examples

### A place to try things

You need Python, a small project and, from week 4, a Postgres database. With uv this takes a few minutes:

```bash
uv init guide-lab
cd guide-lab
uv add "fastapi[standard]" sqlalchemy "psycopg[binary]" alembic
uv add --dev pytest ruff mypy
uv run python              # the interactive prompt
uv run fastapi dev main.py # an API with reload, when main.py has one
```

A local Postgres in Docker, for practice only:

```bash
docker run --name guide-db -e POSTGRES_PASSWORD=local \
  -p 127.0.0.1:5432:5432 -d postgres:19
```

### Check a claim in ten seconds

Don't believe an answer because it is written here. Most language questions can be tested at once. For example: "Is a default list created on each call?"

```python
def add_tag(tag: str, tags: list[str] = []) -> list[str]:
    tags.append(tag)
    return tags


print(add_tag("new"))
print(add_tag("sale"))
```

```text
['new']
['new', 'sale']
```

No: it is created once, when `def` runs, and both calls share it. Something you have seen yourself is much easier to explain than something you have read.

## Pitfalls and interview traps

> [!TRAP]
> **Reading everything in order.** You reach section 05 on the day of the interview and have never practised a design. Choose a plan, and start speaking aloud in the first week.

> [!TRAP]
> **Learning answers by heart.** The first follow-up question shows it. Learn the mechanism, then use your own words and your own example.

> [!TRAP]
> **Pretending that practice was production.** "In my practice project" is an honest and useful start of a sentence. An invented incident falls apart after two questions.

> [!TRAP]
> **Talking until someone stops you.** Long answers hide the good part. Give the four steps in about a minute, then wait.

> [!TRAP]
> **Writing Swift or Java in Python.** Getters, deep class trees and index loops look foreign. Use functions, dataclasses, comprehensions and `with`.

## Interview questions

These questions open, connect and close interviews. The technical ones are in the other topics.

### Q1. Tell me about yourself.

I keep it to two minutes, in three parts: now, before, next. Now: my role, the size of the product and team, and one result. Before: only what matters for this job. Next: why this role is the logical step.

For a move towards backend I say it directly: "I have led mobile apps for years, and I always worked closely with the API. In the last year I started to build that side myself with FastAPI and Postgres. I'm looking for a role where I can own a feature from the database to the screen." Then I stop, because the interviewer will pick what interests them.

### Q2. How good is your Python, from one to ten?

I avoid a bare number, because everybody's scale is different. I say what I can do and where it ends: "I'm comfortable with the language, FastAPI and SQLAlchemy, and I can explain what the event loop and the session do. I have less experience with running Python at large scale, and none with writing C extensions."

If they insist on a number, I give one and connect it to those facts. The aim is that their next question lands where I'm strong, and that nothing I said turns out to be wrong ten minutes later.

### Q3. What are the strengths and weaknesses of Python?

The strengths are readable code, fast development and a huge set of libraries, for web services as well as data and machine learning. One team can use one language for all of that.

The weaknesses: pure Python loops are slow, threads don't run Python code in parallel in the default build because of the GIL, and types aren't enforced at run time. The usual answers are native libraries such as NumPy, several processes, and a type checker in CI with Pydantic at the borders.

For most services the first weakness matters little, because the time goes into waiting for the database and the network.

### Q4. When would you not use Python?

When the core of the product is computing in my own code with tight latency limits: a game server, a trading engine, video processing. When memory or start-up time is very limited, such as a small device or a tool that starts a hundred times a minute. And for a mobile app, where Swift, Kotlin or Dart fit the platform.

It's rarely all or nothing. A common solution is a Python service with one hot part in Rust or C, or one separate service in Go. I'd first measure whether that part is really the limit. The skills of the team count as well: a slower language that everybody knows often wins.

### Q5. A request reaches your FastAPI service. What happens until the response?

Nginx or a load balancer ends TLS and forwards the request to uvicorn. Uvicorn parses the HTTP and calls the app through ASGI. The middleware runs from the outside in, and the router finds the endpoint.

FastAPI then reads the body, solves the dependencies, such as the current user and the session, and validates the input with Pydantic. My function runs: on the event loop if it is `async def`, in a thread if it is `def`. SQLAlchemy takes a connection from the pool, sends the queries, and I commit.

The result goes through the response model, and back through the middleware to the client. By default, the exit code of `yield` dependencies runs after that. I like this question because I can go deeper at any step.

### Q6. Which Python version do you use, and why?

For a new service I'd take 3.14: it has had more than a year of fixes, and the libraries support it. 3.15 came out in October 2026. I'd test it in CI and move after a few patch releases, when our dependencies have wheels for it.

What I'd mention from the recent versions: free-threading is officially supported since 3.14, but it is a separate build. Annotations are evaluated lazily. 3.15 adds lazy imports and a sampling profiler. More important than the newest version is a habit: upgrade once a year, so it never becomes a big project. 3.10 reached its end of life in October 2026, so anything on it is a risk now.

### Q7. You forget the name of a method in a live coding round. What do you do?

I say it and continue: "There is a function in `itertools` that groups items into batches. I don't remember its exact signature, so I'll write a small helper." Or I ask if I may look at the documentation.

The interviewer is checking whether I can solve the problem and communicate. A forgotten name costs nothing. Two silent minutes do. In Python, `help(obj)` and `dir(obj)` in the prompt are also allowed in many rounds, so I ask at the start which tools I can use.

### Q8. How would you approach a take-home task?

I read the task twice and note the rules that must never break. Then I respect the time limit: a small, complete solution beats a large, half-finished one.

I'd submit a project that starts with one command, a few clear modules, migrations, and tests for the risky rules and not only for the simple path. The README explains my decisions, what I left out on purpose, and what I'd do next.

After that I prepare for the review. I expect questions such as "what happens with two requests at once?" and "what breaks with a million rows?". For each choice I want one reason and one alternative.

### Q9. Tell me about an API you have built.

I choose one and describe it like a small design: who uses it, the main data, one interesting problem, and what I would change today.

For example: "I built a practice API for lending books, with FastAPI, SQLAlchemy and Postgres. The interesting part was the last copy: two people could borrow it at the same time. My first version read the stock and then wrote it. A test with two parallel requests showed the bug, and I fixed it with a conditional `UPDATE`. Today I would also add an idempotency key, because phones repeat requests."

A small project is fine when I can explain every decision in it.

### Q10. What do you do when you can't answer a question?

I say so early, and then I think aloud from what I know. "I haven't used Kafka in production. From queues I know at-least-once delivery, so I'd expect duplicates and make the consumer idempotent. I'd have to look up how it assigns partitions."

That shows the interviewer three things: I'm honest, I can reason, and I know what I'd check. Senior work is full of unknowns, so this is a real test. The bad options are a confident guess and a long silence.

### Q11. How do you stay up to date with Python?

I name habits and one example. I read the "What's New" page of each October release, and the release notes of the libraries we depend on when we upgrade them. I let a tool open upgrade requests every week, so changes come in small steps.

Then the example: "SQLAlchemy 2.1 changed the meaning of `postgresql://` to psycopg 3. I saw it in the migration notes, so I set the driver by name in the URL before the upgrade." One concrete change shows more than a list of newsletters.

### Q12. What is the difference between a mid-level and a senior engineer?

A mid-level engineer gets a clear problem and solves it well. A senior engineer often gets an unclear one, and finds out what the problem is, what can go wrong, and what is not worth building.

The other difference is the effect on people. A senior engineer makes the team better: useful reviews, clear documents, and decisions that others can follow and question. And they stay responsible after the merge: they watch the release, and fix the cause of an incident and not only the symptom.

I'd add one example from my own work, because everybody can say these sentences.

### Q13. Do you have any questions for us?

Always yes, and two or three are enough. I choose questions whose answers would change my decision:

- "Which part of the system causes the most trouble today?"
- "What happens between a merged pull request and production, and how long does it take?"
- "Who is on call, and what was the last incident?"
- "What should the person in this role have achieved after six months?"

The answer to the second one tells me a lot about daily work. I listen, and I ask one follow-up question. The Behavioural Questions with STAR topic has a longer list.

## Problem solving

### Problem 1: Lift a flat answer

An interviewer asks: "What is a database index?" A candidate says: "It makes queries faster. You put it on the columns you search." Improve the answer with the four steps. Keep it under a minute.

#### Solution

- **Answer:** "An index is a separate, sorted copy of one or more columns, so the database can find rows without reading the whole table."
- **Mechanism:** "In Postgres it is normally a B-tree. A lookup goes down a few levels and then to the row. Because it's sorted, it also helps with ranges and with `ORDER BY`."
- **Trade-off:** "Every index makes writes slower and takes space. And it doesn't help when a large part of the table matches, because then reading the whole table is cheaper."
- **Example:** "In my lending API the overdue list filtered by status and sorted by date. An index on both columns, status first, removed the sort from the plan."

The first version wasn't wrong. It had no mechanism, no cost and no proof that the person has used one.

### Problem 2: Make your own plan

Your interview is in three weeks. You know Python basics and FastAPI, you have never used Postgres seriously, and the job description says "event-driven services". You have 90 minutes a day. What do you choose?

#### Solution

Three weeks at 90 minutes are about 30 hours. That is enough for roughly 18 topics with practice, so the plan must be narrow.

1. **Day 1:** Rapid-Fire Revision to find the gaps. The guess "I know the basics" needs a check.
2. **Days 2 to 9:** the database, because it's the largest gap and every round touches it: modelling, session, loading, queries, transactions, indexes.
3. **Days 10 to 14:** what the job description names: Background Jobs and Workers, Messaging, Events and the Outbox, Calling External Services Reliably, and one asyncio topic.
4. **Days 15 to 18:** The System Design Framework and two case studies. Design a Notification Service fits an event-driven team.
5. **Days 19 to 21:** stories, senior questions, and the weak list again.

What stays out: metaclasses, packaging, NumPy, Kubernetes. If one comes up, an honest "I know what it is for, I haven't used it" is enough.

## Recap

- A senior loop tests coding, frameworks and databases, design, and people. Design and behaviour often decide the level.
- The track is close to 80 hours of reading, so choose a plan and leave topics out on purpose.
- New to Python: six weeks and one small API that grows. Interview booked: two weeks or three days, mostly in Practice mode.
- Spend half of your time speaking and building, not reading.
- Answer in four steps: answer, mechanism, trade-off, example. Then stop.
- Senior answers name the condition, the failure and the cost.
- Say honestly what was practice and what was production.
- Test claims yourself. Ten seconds in the interactive prompt beats an hour of believing.
