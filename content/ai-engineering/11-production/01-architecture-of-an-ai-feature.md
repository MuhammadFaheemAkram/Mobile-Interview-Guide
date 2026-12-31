---
title: Architecture of an AI Feature
summary: "Follow one request from the app to the model and back: where the call lives, how it can be sync, streamed or in the background, what to store, and what happens when the model is not there."
level: senior
tags: [ai, architecture, reliability, fastapi, postgres]
checked: 2026-12-23
---

## Overview

In a travel agency's app, a customer types: "Can I change my flight to Lisbon, and what does it cost?" Asked to draw what happens next, a candidate needs ten seconds:

```text
App  ->  model  ->  answer
```

Two questions follow. "This customer has asked 900 questions since lunch. Which box says no?" And: "The model writes 40 euros. The fare rules say 75. Which box notices?" Neither box is in the drawing.

The model call itself is one line of code, and it works in a demo after an hour. The **architecture** is the parts around that call, and what each part is responsible for. In a finished feature, the model call is a very small part of the code.

And there are more questions. Where do the fare rules come from? What does the user see during 12 seconds of waiting? What if the provider is down on Saturday morning?

Interviewers ask because the answers show whether you have run such a feature or only tried one. This topic gives you a picture you can draw in two minutes and defend for twenty.

## How it works under the hood

### One picture

```mermaid
flowchart TD
  A["App"] --> B["API: sign-in, limits, validation"]
  B --> C["AI service layer: collect context, check input"]
  C --> D["Model client: timeout, retry, fallback"]
  D --> E["Check the output"]
  E --> F["Save the run, answer the app"]
  C --> G["Postgres: data, documents, chats"]
  F --> G
  D --> H["Model provider"]
```

Read it as three rings:

1. **Your normal backend** outside: identity, permissions, limits, database.
2. **The AI layer** inside it: build the prompt, call the model, check the result.
3. **The provider** at the very centre: somebody else's computer, slow, paid and sometimes away.

The rule behind the picture: **the model proposes, your code decides**. The model never touches the database, never decides permissions, and nothing it writes reaches a user or another system without passing your code.

### Follow one request

Example times for the travel question. They are made up but realistic. Measure your own.

| Step | What happens | Time |
| --- | --- | --- |
| 1. API | Check the token, the daily limit, the length | 10 ms |
| 2. Save | Store the question, open a run | 10 ms |
| 3. Context | Load the booking, search the fare rules | 150 ms |
| 4. Model | Send the prompt, wait for the text | 4,000 ms |
| 5. Check | Is each price in the sources? | 2 ms |
| 6. Finish | Store answer, tokens and cost | 10 ms |

Two things stand out. The model takes over 95% of the time, so it decides how the feature feels. And the steps around it are cheap, so there is no reason to skip a check "for speed".

### Three shapes: wait, stream or job

How the answer travels back is the first real decision.

| Shape | Use it when | Example |
| --- | --- | --- |
| **Synchronous**: one request, one answer | Ready in about 2 seconds, or a machine reads it | Sort a message, fill a form field |
| **Streamed**: text arrives in pieces | A person reads while it is written | Chat, long explanation |
| **Background job**: accept now, deliver later | Over 30 seconds, many steps, or nobody waits | Trip report, 5,000 documents |

A useful question to choose: *what does the user lose if the phone locks now?* If the answer is "one sentence", stream. If it is "three minutes of work", make it a job. The Streaming Responses topic and the Background Jobs and Batch Processing topic cover the details.

### Where the model call lives

**Never in the app.** A key inside an app can be extracted in minutes, and then strangers spend your money. Prompts in an app also can't be fixed without a store release.

In the backend, start simple:

- **One module in your existing backend.** Right for most products. Feature code calls `trip_answers.answer(...)` and doesn't know which model is used.
- **A separate AI service.** Worth it when it needs other scaling, another language, or several products share it. The price is one more thing to deploy and monitor.
- **A gateway** between your services and the providers: keys, budgets and logs in one place. It helps when several teams call models.

> [!NOTE]
> **Coming from mobile or backend:** treat the model like a payment provider. It sits behind an interface, a fake replaces it in tests, the key stays on the server, and you plan for the day it doesn't answer.

### State: who remembers what

The model remembers nothing between calls. Everything that must survive has a home:

| State | Home |
| --- | --- |
| Chats and messages | Postgres |
| Runs, model calls, cost | Postgres |
| Business data, documents, vectors | Postgres |
| Limits, short cache, live progress | Redis |
| Prompts and settings | Git, released with the code |

A **run** is one piece of AI work, from question to answer. One run can contain several model calls: a rewrite of the question, the answer, a second try. Keep runs in their own table. The message is what the user sees. The run is how it was made.

### Checks before and after

Checks around the model are often called **guards**. Order them by price:

1. **Before**: length, rate limit, budget, allowed file type. No model needed.
2. **Before, if the risk justifies it**: a small classifier for forbidden topics.
3. **After**: is it complete, does it fit the schema, do the prices and links exist in the sources?

A failed output check needs a planned reaction: try once more, use a simpler answer, or give the case to a person. "Log it and send it anyway" is not a reaction. The Guardrails and Moderation topic goes deeper.

### Degraded modes

A **degraded mode** is a simpler version of the feature that still helps when the main way fails. Think of an escalator: if it breaks, it becomes stairs.

```mermaid
flowchart TD
  A["Main model"] -->|slow, down, bad answer| B["Second model"]
  B -->|also not available| C["Show the matching rules, no summary"]
  C -->|search is down too| D["Contact form, honest message"]
```

Design this list **with the product owner before launch**, because it is a product decision. Two rules:

- **One deadline for the whole list.** If each step may take 20 seconds, the third step comes after 40. Nobody is there any more.
- **Never silent.** Record which level answered. A fallback that nobody notices can run for months.

### What you deploy

One codebase, usually two kinds of process: the **API** for requests and streams, and a **worker** for jobs. Beside them, Postgres and Redis. For a small product that is one server. You can grow each part later without changing the picture.

## Code examples

The examples build the core of the travel feature with a fake model, so you can run everything without a key.

### Store runs and model calls

```python
import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import DateTime, ForeignKey, Numeric, func
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class Run(Base):
    __tablename__ = "ai_runs"
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[int] = mapped_column(index=True)
    feature: Mapped[str]
    version: Mapped[str]            # prompt + model + settings, one name
    status: Mapped[str] = mapped_column(default="running")
    level: Mapped[str | None]       # who answered: main, small, rules_only
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now())


class ModelCall(Base):
    __tablename__ = "ai_model_calls"
    id: Mapped[int] = mapped_column(primary_key=True)
    run_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("ai_runs.id", ondelete="CASCADE"), index=True)
    level: Mapped[str]
    outcome: Mapped[str]            # ok, timeout, down, rejected
    tokens_in: Mapped[int] = mapped_column(default=0)
    tokens_out: Mapped[int] = mapped_column(default=0)
    cost: Mapped[Decimal] = mapped_column(Numeric(12, 6), default=0)
    ms: Mapped[int]
```

`cost` is filled by a price table, as in the Tokens, Cost and Budgets topic. `version` is the most useful column on a bad day. When answers get worse, the first question is "since which version?".

Notice what is **not** here: the prompt and the answer. They contain personal data and need their own rules for access and deletion. The Observability topic discusses this.

### The pieces, as plain functions

```python
import asyncio
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass


@dataclass(frozen=True)
class Reply:
    text: str
    tokens_in: int
    tokens_out: int


class ModelDown(Exception):
    pass


type Model = Callable[[str], Awaitable[Reply]]
type Search = Callable[[str], Awaitable[list[str]]]


@dataclass(frozen=True)
class Level:
    name: str
    model: Model
    seconds: float


def build_prompt(question: str, rules: list[str]) -> str:
    listed = "\n".join(f"- {r}" for r in rules)
    return (f"Answer only from these fare rules.\n<rules>\n{listed}\n</rules>\n"
            f"<question>{question}</question>")


def prices(text: str) -> set[str]:
    return set(re.findall(r"\$\d+(?:,\d{3})*(?:\.\d\d)?", text))
```

`prices` is the output check. Every price in the answer must also be in the rules. It costs nothing and catches the most expensive mistake of this feature. It can't catch everything: a real price with the wrong meaning passes.

### Try the levels in order

`Deps` holds everything the feature needs from outside. In tests, you pass fakes.

```python
import time

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker


@dataclass(frozen=True)
class Deps:
    sessions: async_sessionmaker[AsyncSession]
    search: Search
    levels: list[Level]
    deadline: float                 # seconds for all levels together


async def call_level(level: Level, prompt: str, allowed: set[str], seconds: float):
    try:
        async with asyncio.timeout(seconds):
            reply = await level.model(prompt)
    except TimeoutError:
        return None, "timeout"
    except ModelDown:
        return None, "down"
    return reply, "ok" if prices(reply.text) <= allowed else "rejected"
```

`<=` between two sets means "is a subset of": no price may appear that the rules don't contain.

```python
async def try_models(deps: Deps, run_id: uuid.UUID, question: str, rules, end):
    prompt, allowed = build_prompt(question, rules), prices(" ".join(rules))
    for level in deps.levels:
        start = time.monotonic()
        seconds = min(level.seconds, end - start)
        if seconds <= 0:
            break                   # the user has waited long enough
        reply, outcome = await call_level(level, prompt, allowed, seconds)
        used = reply or Reply("", 0, 0)
        async with deps.sessions.begin() as db:
            db.add(ModelCall(
                run_id=run_id, level=level.name, outcome=outcome,
                tokens_in=used.tokens_in, tokens_out=used.tokens_out,
                ms=round((time.monotonic() - start) * 1000)))
        if outcome == "ok":
            return level.name, reply.text
    if rules:
        return "rules_only", "These rules may help: " + " ".join(rules)
    return "contact", "I can't answer this now. Please contact us."
```

### One request from start to end

```python
async def answer(deps: Deps, user_id: int, question: str) -> tuple[str, str]:
    if not 3 <= len(question) <= 1000:            # the cheapest check first
        return "invalid", "Please ask in one short message."
    end = time.monotonic() + deps.deadline
    async with deps.sessions.begin() as db:       # short transaction
        run = Run(user_id=user_id, feature="trip", version="trip-7")
        db.add(run)
    rules = await deps.search(question)
    level, text = await try_models(deps, run.id, question, rules, end)
    async with deps.sessions.begin() as db:       # another short one
        saved = await db.get_one(Run, run.id)
        saved.status, saved.level = "done", level
    return level, text
```

The transactions are short, and **no database connection is held during the model call**. With a pool of 10 connections and answers of 10 seconds, one long transaction per request would block your whole API at the eleventh user.

Two things are left out to keep it short. The search needs a timeout too. And if the process dies in the middle, the run stays at `running`, so a small cleanup job should mark old ones as `failed`.

### Three bad days, tested with fakes

```python
import os

from sqlalchemy import select
from sqlalchemy.ext.asyncio import create_async_engine


def fake(text: str = "", delay: float = 0, down: bool = False) -> Model:
    async def model(prompt: str) -> Reply:
        await asyncio.sleep(delay)
        if down:
            raise ModelDown
        return Reply(text, tokens_in=400, tokens_out=30)
    return model


async def search(question: str) -> list[str]:
    return ["Light fare: a change costs $60.", "Flex fare: changes are free."]


good, wrong = fake("On a Light fare, a change costs $60."), fake("It costs $45.")
days = {
    "normal": (good, good),
    "main is slow": (fake("late", delay=5), good),
    "main invents a price": (wrong, good),
    "outage": (fake(down=True), fake(down=True)),
}
```

```python
async def main():
    engine = create_async_engine(os.environ["DATABASE_URL"])
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    for day, (main_model, small_model) in days.items():
        levels = [Level("main", main_model, 0.2), Level("small", small_model, 0.2)]
        deps = Deps(sessions, search, levels, deadline=1)
        level, text = await answer(deps, 7, "What does a change cost?")
        print(f"{day}: {level}: {text[:38]}")
    async with sessions() as db:
        calls = await db.execute(
            select(ModelCall.level, ModelCall.outcome).order_by(ModelCall.id))
        print(", ".join(f"{level} {outcome}" for level, outcome in calls))
    await engine.dispose()


asyncio.run(main())
```

```text
normal: main: On a Light fare, a change costs $60.
main is slow: small: On a Light fare, a change costs $60.
main invents a price: small: On a Light fare, a change costs $60.
outage: rules_only: These rules may help: Light fare: a ch
main ok, main timeout, small ok, main rejected, small ok, main down, small down
```

The last line is what you want in an incident: not "it was slow", but which level was called and how it ended.

### The real model behind the same shape

The rest of the code doesn't change when a real provider comes in. Here is OpenAI:

```python
import openai

client = openai.AsyncOpenAI(max_retries=1)       # one per process


async def small_model(prompt: str) -> Reply:
    try:
        r = await client.responses.create(
            model="gpt-6-luna", input=prompt, max_output_tokens=3000,
            reasoning={"effort": "low"}, store=False)
    except (openai.APIConnectionError, openai.RateLimitError,
            openai.InternalServerError) as error:
        raise ModelDown from error
    if r.status != "completed" or not r.output_text:
        raise ModelDown("cut off or empty")
    return Reply(r.output_text, r.usage.input_tokens, r.usage.output_tokens)


print(asyncio.run(small_model("What does a change cost?")).text)
```

For Claude, `max_tokens` is required and the end is in `stop_reason`. For Gemini, read `status` of the interaction. The One Interface, Several Providers topic has all three adapters.

> [!WARNING]
> A cut-off or empty answer arrives with HTTP status 200. If the adapter doesn't check it, half a sentence goes to the user as a success.

## Pitfalls and interview traps

> [!TRAP]
> **Drawing one box called "LLM".** An interviewer then asks where the user is checked, what is saved and what happens on an error. Draw the parts before and after the model first. They are the part you build.

> [!TRAP]
> **Holding a database transaction during the model call.** It works in every test with one user. Under load, the pool is empty and pages without any AI stop too.

> [!TRAP]
> **Letting the model's text act directly.** Model output that goes straight into SQL, a shell, an email or HTML is untrusted input from outside. Parse it, check it, then let your own code act.

## Interview questions

### Q1. Walk me through what happens when a user asks your assistant a question.

The app sends the question to our backend, never to the provider. The API checks the sign-in, the rate limit and the length. We store the question and open a run.

Then the AI layer collects context: the user's own data and the documents that match the question. It builds the prompt and calls the model through one client that knows timeouts, retries and fallbacks.

When text comes back, code checks it: is it complete, does it have the right shape, are facts such as prices in the sources? Then we save the answer with tokens, cost and version, and send it to the app. If the person is reading along, the text is streamed.

If the model fails, a simpler mode answers, and we record that it did.

### Q2. Why not call the model directly from the mobile app?

First, the key. Anything in an app can be extracted, and a stolen key spends our money. Second, control: limits, budgets and permissions must be checked on a server, because users can change what the app sends.

Third, speed of change. Prompts and models change weekly. In an app they would wait for a store release and for users to update.

There are short-lived tokens for realtime voice, where the app talks to the provider for a few minutes. Even then the backend creates the token and sets the limits. And small models that run on the device are a different case, because there is no key and no bill.

### Q3. When do you choose sync, streaming or a background job?

I look at two things: how long it takes and who is waiting. Under about two seconds, or if another program reads the result, a normal request is simplest. If a person reads text while it is written, I stream, because the first words count more than the last.

Above roughly 30 seconds, or with many steps, I make it a job. The request returns an id at once, a worker does the work, and the app gets progress or a push message. Mobile connections break, phones lock, and a job survives that.

The trade-off is complexity. A job needs a queue, states, retries and a way to deliver the result. I don't pay that for a four-second answer.

### Q4. What do you store for every AI request?

A run with the user, the feature, the status, the time and the **version** of prompt, model and settings together. For each model call: model, input and output tokens, cached tokens, cost, duration, how it ended, and the provider's request id.

With that I can answer "what did this feature cost yesterday", "since when is it slow" and "which version gave this answer".

Prompts and answers are a separate decision. They help with debugging, but they contain personal data. I store them with limited access and an expiry date, and I can delete them per user. The numbers can stay for longer, because they don't say what the person wrote.

### Q5. What is wrong with this endpoint?

```python
@app.post("/ask")
async def ask(question: str, db: SessionDep):
    async with db.begin():
        docs = await search(db, question)
        r = await client.responses.create(model="gpt-6-luna",
                                          input=f"{docs}\n{question}")
        db.add(Message(role="assistant", content=r.output_text))
    return {"answer": r.output_text}
```

The transaction stays open during the model call, so each waiting user holds a connection. With a small pool, the whole API stops under light load.

There is no user, so no limit, no permission filter on the search, and no way to know who spent the money. There is no timeout, so the SDK's ten minutes apply. The question isn't stored before the call: if it fails, it is lost. And the status isn't checked, so a cut answer is saved as a good one.

I'd use two short transactions, add the user everywhere, set a deadline, and return a clear error or a simpler answer.

### Q6. Do you put the AI code into your existing backend or into a separate service?

Into the existing backend first, as a module with a small interface. It needs the same users, permissions and data, and a function call is easier to run than a network call.

I'd split it later for a concrete reason. For example: the AI part needs Python and the rest is Kotlin. Or it is released ten times a day and the core once a week. Or its long requests need other scaling than the normal API.

The cost of a split is real: another deployment, versions between two services and a new way to fail. If the module has clean borders, the split is a small project when it's needed.

### Q7. How do you design for the day the provider is down?

I write down the levels with the product owner. For a question box, the list could be: main model, second model, search results without a summary, contact form.

Then I add one deadline for the whole list, so the user isn't sent through four timeouts. A **circuit breaker**, a switch that stops calling a service after many failures, makes the later requests go to the fallback at once.

Each answer records its level, and an alert fires when the share of fallback answers is high. The second model needs its own tested prompt.

I also ask if a second provider is worth it. For an internal tool, "please try again in an hour" is often fine.

### Q8. Where do you put checks on the model's input and output?

Cheap and certain checks first. Before the call: length, limit, budget, file type. They need no model and stop most abuse.

After the call: is it complete, does it match the schema, are the prices, links and ids in the sources? These are plain code as well. Only then come checks that use a model, such as a classifier for harmful content, and only where the risk justifies the extra time.

Every check needs a plan for "no". Try again once, give a simpler answer, or hand over to a person. For streamed answers there is a conflict, because text is shown before it is finished. There I check in blocks, or I stream only features with low risk.

### Q9. (Senior) What breaks first when traffic grows by ten times?

Usually not my CPU, because the servers only wait. The first limit is the provider's tokens per minute. I'd look at the current share of the limit and ask for more **before** the campaign.

The second is anything held during the wait: database connections, worker slots, open streams through the proxy. Ten seconds times 100 requests per second is 1,000 requests in progress.

The third is the bill, which grows by ten as well, or by more if heavy users come.

So I'd check that no connection is held during calls, set a maximum of parallel AI requests, and move work that nobody waits for into a queue. Then I'd run a load test with a fake model that sleeps like the real one.

### Q10. (Senior) How do you stop one AI feature from taking the rest of the app down?

By giving it a **bulkhead**, a wall between parts of a system, as in a ship. The AI feature gets its own limit of parallel requests, its own timeout and, if it uses the database heavily, its own small connection pool. If it is full, it answers "busy" at once, and the rest doesn't notice.

Long work goes to a separate worker process, so a memory problem in PDF parsing can't kill the API.

And there is a switch. A flag in the configuration turns the feature off within seconds, and the app hides it or shows the simple version. I test the switch before launch. In an incident, "off" is the fastest repair, and it buys time to find the cause.

### Q11. (Senior) A client wants to launch in three weeks. What do you leave out?

I keep what protects people and money: key on the server, sign-in, limits, a hard spending limit at the provider, the output check for the riskiest mistake, stored runs, and a contact form as fallback. I also keep a small test set of about 30 real questions, because without it we can't say whether it is good.

I leave out the second provider, a gateway, a separate service, a vector database and long-term memory. They solve problems that we don't have yet.

I tell the client both lists. Then I start with 5% of users or with staff only. Three weeks are enough for a narrow feature that is honest about its limits, not for "ask me anything".

### Q12. Why is the version stored as one name and not only the model id?

Because behaviour comes from the combination. The same model with a changed prompt, another effort level or a new tool description acts differently. If I store only the model id, I can't explain why answers changed on Tuesday.

So one name, for example `trip-7`, points to a prompt file, a model id, settings and the output schema in git. Each run stores the name. I can compare versions in the dashboard, roll back by changing one value, and run the test set for exactly the version that is live.

The Releasing and Changing Models topic builds on this.

> [!SENIOR]
> A strong architecture answer names what you did **not** build and when you would. "No gateway yet: one team, one provider. I'd add it when the second team starts." It shows that the picture follows the problem.

## Problem solving

### Problem 1: Choose the shape

A school wants four AI features. For each one, choose sync, streamed or job, and name the degraded mode.

1. Parents ask questions about dates and rules in the app.
2. Each incoming email gets a label: absence, payment, other.
3. Teachers get a first draft of 28 report texts from their notes.
4. While a teacher types a message, a button makes it friendlier.

#### Solution

| Feature | Shape | Why | Degraded mode |
| --- | --- | --- | --- |
| 1. Questions | Streamed | A person reads along | Show the matching page of the handbook |
| 2. Email label | Job | Nobody watches, bursts on Monday | Label "other", a person sorts |
| 3. Report drafts | Job with progress | 28 calls, minutes of work | Finished drafts stay, the rest later |
| 4. Friendlier text | Sync, under 2 s | Short text, one result | Keep the original text |

Points to say out loud:

- Feature 3 must save each draft when it is ready. If number 20 fails, the first 19 are safe.
- Feature 2 looks synchronous, but a slow provider must never delay the mail server.
- Features 2 and 3 contain data about children. Settle the contract with the provider, the retention and who may read logs **before** any code.

### Problem 2: How many requests are in progress?

The travel feature is planned for a sale: 12 questions per second, 8 seconds on average until an answer is finished. The API has 4 processes with 10 database connections each. Suppose each request needs a connection for 0.03 seconds in total. What is needed with short transactions, and what with one long transaction?

#### Solution

Little's law: requests in progress = arrivals per second times the time each one stays.

```python
per_second, answer_seconds, db_seconds = 12, 8, 0.03
pool = 4 * 10

print("open requests:", per_second * answer_seconds)             # -> open requests: 96
print("connections, short:", round(per_second * db_seconds, 2))  # -> connections, short: 0.36
print("connections, long:", per_second * answer_seconds)         # -> connections, long: 96
print("limit when long:", pool / answer_seconds, "per second")   # -> limit when long: 5.0 per second
```

With short transactions, less than one connection is busy on average. With one long transaction, 96 are needed and only 40 exist, so the API stops at 5 questions per second, although its CPU is idle.

The 96 open requests are no problem for an async server. But check the provider's limit too: 12 requests per second with 3,000 tokens each are over 2 million tokens per minute.

## Recap

- The model call is one line. The architecture is what stands before and after it.
- The model proposes, your code decides. Its text is untrusted input.
- Sync for short answers, streams for readers, jobs for long or unattended work.
- The key, the prompt and the limits stay on the server.
- Store runs and model calls with version, tokens, cost and outcome.
- Never hold a database connection while a model thinks.
- Plan degraded modes with the product owner, under one deadline, and record which level answered.
- Start as a module in your backend. Split only for a problem you can name.
