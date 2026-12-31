---
title: Background Jobs and Batch Processing
summary: "When not to let the user wait, how to run long AI work that survives crashes without paying twice, provider batch APIs at half price, progress in a mobile app, and jobs on a schedule."
level: advanced
tags: [ai, background-jobs, batch, queues, postgres]
checked: 2026-12-23
---

## Overview

A technician of a repair shop finishes a visit. In the app, she taps "Write report". The system reads her notes, looks at 14 photos, writes a text for the customer and translates it. That takes two minutes. Meanwhile she drives to the next customer, her phone locks and the network is gone.

If this work lives inside one HTTP request, it is lost. If it lives in a **background job**, nothing happens to it. The server says "accepted", does the work in its own time, and tells her when it's ready.

There is also a second kind of background work: thousands of small tasks that nobody waits for, such as sorting 5,000 old repair notes. For those, providers offer **batch processing** at half the price.

Interviewers like this topic because it joins classic backend skills with something new. A step costs money and gives a different result each time, so "just run the job again" isn't harmless. The Background Jobs and Workers topic in the Python track covers queues in general. Here we look at what models change.

## How it works under the hood

### When not to wait

Move work out of the request when one of these is true:

- It takes more than about 30 seconds, or you can't say how long.
- It has several steps that cost money.
- It must be finished even if the user leaves.
- Nobody waits for it, or it runs on a schedule.

Keep it in the request when a person reads the text while it's written. A queue adds states, screens and errors. Don't pay for that without a reason.

### The life of a job

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> running: worker takes it
  running --> done: all steps finished
  running --> queued: temporary error or crash
  running --> dead: too many tries
  queued --> cancelled: user stops it
  running --> cancelled: user stops it
```

1. The app sends the request. The API stores a row with a unique key for this piece of work, and answers **202 Accepted** with the job id.
2. A **worker**, a separate process, takes the job and works.
3. The app asks for the progress, or gets a push message.
4. The result is stored in the database, so any device can load it later.

### What is different with models

| Normal job | Job with model calls |
| --- | --- |
| A second run costs a little CPU | A second run costs money again |
| The same input gives the same result | The second text is different |
| Takes seconds | Takes minutes, sometimes much longer |
| Fails with an error | Can also fail with a bad answer |

Two rules come from this table:

- **Save after every step.** If step 4 fails, steps 1 to 3 must not run again. This saved state is often called a **checkpoint**.
- **Never let two workers do the same job.** It would cost twice, and the two texts would mix.

### Leases for slow work

When a worker takes a job, it gets a **lease**: "this job is mine for the next five minutes". If the worker dies, the lease ends and another one takes over.

With models, a step can take longer than planned. So renew the lease after each step. And before you save, check that the job is **still yours**: perhaps you were so slow that somebody else took it. The code below uses the attempt number for that check.

### Failures: four different answers

| What happened | What to do |
| --- | --- |
| Timeout, 429 for speed, 5xx | Try again later, with a growing pause |
| No credit, wrong key | Pause the whole queue, alert a person |
| Bad input, prompt too long | Don't retry, mark as dead |
| Answer fails your check | One more try with the error, then a person |

A **dead letter** is a job that you gave up on. It stays in the table with its error. Somebody must look at this list, or it's only a place where problems hide.

### Provider batch APIs

You send a file or list with many requests. The provider works through them when it has free capacity, and you fetch the results later. As of December 2026:

| | OpenAI | Claude | Gemini |
| --- | --- | --- | --- |
| Price | Half | Half | Half |
| Size | 50,000 requests, 200 MB | 100,000 requests, 256 MB | 20 MB direct, 2 GB as a file |
| Time | Within 24 hours | Most within 1 hour, 24 at most | Target 24 hours, expires after 48 |

What is the same everywhere:

- Results come in **any order**. You match them by the id that you gave each request.
- Each request can succeed or fail on its own. "Batch finished" doesn't mean "everything worked".
- There is no conversation inside. A loop with your own tools doesn't fit.
- 24 hours is a limit, not a promise of speed. Don't plan a batch at 23:00 for a report at 7:00 without a fallback.

There is also something in between: a **single** long request that the provider runs in the background (`background=True` at OpenAI and Gemini). You store its id and ask later. It replaces your open connection, not your job table.

> [!NOTE]
> **Coming from mobile or backend:** a job is like a background upload with URLSession or WorkManager. You hand the work to something that outlives the screen, you keep an id, and the UI only shows the state it finds.

### Telling the app

- **Polling**: the app asks every few seconds while the screen is open. Simple and good enough for most products.
- **Push message**: when the app is closed. The push only says "Your report is ready". It carries no private content, and it can get lost, so the app always reads the real state from the API.
- **A live stream** (SSE): only if progress changes many times per second.

Show **real** progress: "Photo 6 of 14". A bar that runs by time and waits at 99% makes people distrust everything else.

## Code examples

### The job table

```python
import os
from datetime import datetime, timedelta

from sqlalchemy import DateTime, Text, create_engine, func, select, update
from sqlalchemy.dialects.postgresql import JSONB, insert
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

LEASE, MAX_ATTEMPTS = timedelta(minutes=5), 3


class Base(DeclarativeBase):
    pass


class Job(Base):
    __tablename__ = "ai_jobs"
    id: Mapped[int] = mapped_column(primary_key=True)
    key: Mapped[str] = mapped_column(unique=True)      # one per piece of work
    user_id: Mapped[int]
    payload: Mapped[dict] = mapped_column(JSONB)
    status: Mapped[str] = mapped_column(server_default="queued")
    steps: Mapped[dict] = mapped_column(JSONB, server_default="{}")
    attempt: Mapped[int] = mapped_column(server_default="0")
    run_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now())
    error: Mapped[str | None] = mapped_column(Text)
```

`steps` holds the result of each finished step under its name. It is the checkpoint and the progress at the same time.

### Accept and claim

```python
def enqueue(db: Session, user_id: int, key: str, payload: dict) -> int:
    db.execute(insert(Job).values(user_id=user_id, key=key, payload=payload)
               .on_conflict_do_nothing(index_elements=["key"]))
    return db.scalars(select(Job.id).where(
        Job.key == key, Job.user_id == user_id)).one()


def claim(db: Session) -> Job | None:
    job = db.scalar(
        select(Job)
        .where(Job.status.in_(["queued", "running"]), Job.run_at <= func.now())
        .order_by(Job.run_at).limit(1).with_for_update(skip_locked=True))
    if job is None:
        return None
    if job.attempt >= MAX_ATTEMPTS:
        job.status = "dead"
        return None                          # the next call takes the next job
    job.status, job.attempt = "running", job.attempt + 1
    job.run_at = func.now() + LEASE          # nobody else takes it before this
    return job
```

If the technician taps twice, or the app repeats the request after a lost connection, the key is the same and there is still one job. A `running` job whose lease is over is taken again: its worker probably died.

### Run each step once

```python
class LostJob(Exception):
    """The job was cancelled, or another worker has it now."""


def step(engine, job: Job, name: str, action) -> str:
    if name in job.steps:
        return job.steps[name]               # done in an earlier attempt
    result = action()                        # the slow and paid part
    mine = (Job.id == job.id, Job.attempt == job.attempt, Job.status == "running")
    with Session(engine) as db, db.begin():
        saved = db.scalar(
            update(Job).where(*mine)
            .values(steps=Job.steps + {name: result}, run_at=func.now() + LEASE)
            .returning(Job.steps)
            .execution_options(synchronize_session=False))
    if saved is None:
        raise LostJob
    job.steps = saved
    return result
```

Three things happen in one small `UPDATE`: the result is saved, the lease is renewed, and we check that the job is still ours. If the user cancelled in the meantime, no row matches and the worker stops before the next paid step.

### The worker

```python
class Temporary(Exception):
    pass


def finish(engine, job: Job, **values) -> None:
    with Session(engine) as db, db.begin():
        db.execute(update(Job).where(
            Job.id == job.id, Job.attempt == job.attempt, Job.status == "running"
        ).values(**values))


def work_once(engine, handler) -> bool:
    with Session(engine, expire_on_commit=False) as db, db.begin():
        job = claim(db)
    if job is None:
        return False
    try:
        handler(engine, job)
        finish(engine, job, status="done")
    except LostJob:
        pass
    except Temporary as error:
        pause = timedelta(seconds=30 * 2 ** job.attempt)
        finish(engine, job, status="queued", error=str(error),
               run_at=func.now() + pause)
    except Exception as error:               # a bug or bad input: don't repeat
        finish(engine, job, status="dead", error=repr(error))
    return True
```

Now a report with three steps. The translation fails the first time:

```python
paid, failures = [], [Temporary("503 overloaded")]


def fake_model(task: str) -> str:
    if task == "translate" and failures:
        raise failures.pop()
    paid.append(task)
    return f"text of {task}"


def report(engine, job: Job) -> None:
    step(engine, job, "photos", lambda: fake_model("photos"))
    step(engine, job, "draft", lambda: fake_model("draft"))
    step(engine, job, "translate", lambda: fake_model("translate"))


engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)
with Session(engine) as db, db.begin():
    print([enqueue(db, 7, "visit-881-report", {"visit": 881}) for _ in range(2)])

for _ in range(2):
    work_once(engine, report)
    with Session(engine) as db, db.begin():
        job = db.scalars(select(Job)).one()
        print(job.status, list(job.steps), job.error)
        job.run_at = func.now()              # don't wait for the pause in a demo
print("paid calls:", paid)
```

```text
[1, 1]
queued ['draft', 'photos'] 503 overloaded
done ['draft', 'photos', 'translate'] 503 overloaded
paid calls: ['photos', 'draft', 'translate']
```

Two taps made one job. The second attempt started at the translation, and each model call was paid once. (`draft` stands before `photos` because JSONB doesn't keep the order of keys.) In real life, also clear `error` when a job is done.

There is one gap left. If the worker dies **after** the model answered and **before** the save, this step is paid twice. For a text, that costs a cent. For a step with an effect outside, such as an email, you also need an idempotency key at the receiver.

### The API for the app

```python
@app.post("/visits/{visit_id}/report", status_code=202)
def start_report(visit_id: int, user: CurrentUser, db: DbSession) -> JobView:
    require_visit(db, user, visit_id)        # is it the user's own visit?
    key = f"visit-{visit_id}-report"
    return JobView(id=enqueue(db, user.id, key, {"visit": visit_id}))


@app.get("/jobs/{job_id}")
def job_state(job_id: int, user: CurrentUser, db: DbSession) -> JobView:
    job = db.scalar(select(Job).where(Job.id == job_id, Job.user_id == user.id))
    if job is None:
        raise HTTPException(404)
    return JobView(id=job.id, status=job.status, done=len(job.steps), total=3)
```

The text of `error` is for you, not for the user. The app gets a simple status and shows "We'll try again" or "Please contact us".

### A provider batch, with Claude

This part needs a real account, so it isn't run here:

```python
import anthropic

client = anthropic.Anthropic()


def send(notes: dict[int, str]) -> str:
    batch = client.messages.batches.create(requests=[
        {"custom_id": f"note-{note_id}",
         "params": {"model": "claude-haiku-5-5", "max_tokens": 2000,
                    "system": "Give the repair type in one or two words.",
                    "messages": [{"role": "user", "content": text}]}}
        for note_id, text in notes.items()])
    return batch.id                          # store this in your database!


def collect(batch_id: str):
    if client.messages.batches.retrieve(batch_id).processing_status != "ended":
        return None                          # look again in some minutes
    return client.messages.batches.results(batch_id)
```

Save the batch id **at once**. If you lose it, the work is paid and you don't know where it is. And don't keep a process sleeping for hours: let a scheduled job look every few minutes.

OpenAI and Gemini work in the same way with other names: upload a file with one request per line, create the batch, ask for its status, download the results.

### Put the results where they belong

```python
from types import SimpleNamespace as NS

notes = {1: "pump leaks", 2: "drum is loud", 3: "door stuck", 4: "no heat"}


def result(note_id, kind, text=""):
    message = NS(stop_reason="end_turn", content=[NS(type="text", text=text)])
    return NS(custom_id=f"note-{note_id}", result=NS(type=kind, message=message))


answers = [result(3, "succeeded", "door"), result(1, "succeeded", "pump"),
           result(4, "expired"), result(2, "errored")]     # not in order

labels, again = {}, set(notes)
for item in answers:
    note_id = int(item.custom_id.removeprefix("note-"))
    if item.result.type != "succeeded":
        continue
    message = item.result.message
    if message.stop_reason == "end_turn":
        labels[note_id] = "".join(b.text for b in message.content if b.type == "text")
        again.discard(note_id)
print(labels, "again:", sorted(again))       # -> {3: 'door', 1: 'pump'} again: [2, 4]
```

The code starts with "everything must be done again" and removes what succeeded. So a missing result is found too, not only a reported error. Send the rest once more as a small batch. An "errored" item with a wrong request will fail again, so read its error first.

### Once per day, not once per server

Two servers with the same schedule both start the nightly job. A key with the date stops the second one:

```python
def nightly(day: str) -> str:
    with Session(engine) as db, db.begin():
        new = db.scalar(insert(Job).values(
            user_id=0, key=f"nightly:{day}", payload={"day": day}
        ).on_conflict_do_nothing(index_elements=["key"]).returning(Job.id))
    return "started" if new else "already there"


print(nightly("2026-12-14"), "/", nightly("2026-12-14"), "/", nightly("2026-12-15"))
```

```text
started / already there / started
```

The key also makes a repair easy. If the server was off at night, start `nightly` for the missing days by hand. The days that already ran do nothing.

## Pitfalls and interview traps

> [!TRAP]
> **`BackgroundTasks` or `asyncio.create_task` for long AI work.** It runs inside the web process. Each release and each crash kills it, and nothing remembers that it existed.

> [!TRAP]
> **One long try around everything.** Step 5 fails, the queue starts from step 1, and you pay for four finished steps again. Save after each step.

> [!TRAP]
> **Matching batch results by position.** It works in a test with three requests and mixes up customers in production. Always use your own id.

> [!TRAP]
> **Retrying the whole queue without credit.** 5,000 jobs fail three times in ten minutes and are all dead. "No credit" must pause the queue, not use up the attempts.

> [!TRAP]
> **The night job eats the morning.** It uses the same token limit as the live chat. If it's still running at 8:00, the chat gets 429 errors. Give background work a lower share.

## Interview questions

### Q1. When do you move AI work into a background job?

When it takes longer than a person wants to look at a screen, when it has several paid steps, or when it must finish even if the user leaves. As a rough number, I use 30 seconds.

On mobile, the last reason is strong. Phones lock and lose the network, so a two-minute request will often break.

The request then only stores a job and returns an id. A worker does the work, and the app reads the state or gets a push. In return, I must build states, retries, a list of failures and a screen for "still working". For a streamed chat answer of eight seconds that isn't worth it.

### Q2. How do you make a long agent run survive a crash?

I save the state after every step in the database: the result of each step or, for an agent, the messages and tool results so far. The run has an id, a status and an attempt number.

A worker holds the job with a lease that it renews. If it dies, the lease ends, another worker loads the saved state and goes on with the next step. Finished steps aren't repeated, which matters because they cost money.

Steps with effects outside need an idempotency key, because the crash can come between the effect and the save.

For many long flows with waiting times, I'd look at a durable execution system such as Temporal. For one or two flows, a table is enough.

### Q3. What are provider batch APIs, and when do you use them?

I send thousands of requests at once, the provider processes them within a day, and I pay half. All three big providers have one.

I use them when nobody waits: sorting an archive, product descriptions, nightly summaries, evals. Another advantage is that they have their own limits, or at least don't fight with live traffic as much.

The price is less control. I don't know when it's finished, results come in any order, single requests can fail or expire, and tool loops don't fit. So each item has its own id and status in my database, and a scheduled job collects the results.

### Q4. How do you show the progress of a job in a mobile app?

The app stores the job id and asks for the state every few seconds while the screen is open. The API returns a status and real numbers, such as "photo 6 of 14".

If the app goes into the background, polling stops. When the job is finished, the server sends a push, and a tap opens the result. The push contains no private details, because it can appear on a locked screen.

Push can fail or be switched off. So on each start, the app asks for the state of open jobs. The truth is always the server's job row. I also show a way to cancel, and after an error I show what the user can do next, not a technical message.

### Q5. What is wrong with this endpoint?

```python
@app.post("/reports")
async def create(visit_id: int, tasks: BackgroundTasks):
    tasks.add_task(write_report, visit_id)
    return {"status": "ok"}


async def write_report(visit_id: int):
    text = await run_agent(visit_id)      # about 3 minutes
    await save(visit_id, text)
    await send_email(visit_id, text)
```

The task lives in the web process. A deployment in these three minutes kills it, and no record says it was planned. The user got "ok" and waits forever.

There is no user check and no job id, so the app can't ask for the state. Two taps make two reports, two bills and two emails. An error is only a line in the log. And the text goes to a customer without anybody reading it.

I'd store a job with a unique key in the request, let a worker process it with saved steps, and make the email a separate step with its own key, after a person approved the text.

### Q6. A job fails in the middle. Which errors do you retry?

I sort them. Timeouts, overload and "too many requests" are temporary: again later, with a growing pause, three to five times.

A wrong request, a text that is too long or a missing record won't get better. The job goes to the dead list with its error.

No credit or an invalid key concerns all jobs, not this one. I pause the queue and alert a person, and the attempts aren't counted.

Special for models: the call worked, but the answer fails my check. There I allow one more try and include the reason in the prompt. After that a person takes over, because the same prompt often gives the same mistake.

### Q7. How do you make sure a job doesn't run twice at the same time?

The worker takes the job with a lock in the database, `FOR UPDATE SKIP LOCKED`, and writes a lease time. Others skip it until then. I renew the lease after each step.

This isn't a full guarantee. A worker can hang for six minutes, lose its lease, wake up and continue. So every save has a condition: only if the attempt number is still mine. If no row changes, the old worker stops.

In the worst case one step is paid twice, but the result of the old worker is never mixed into the new one. For effects outside, such as a payment, I rely on an idempotency key and not on the lease.

### Q8. How do you handle cancel?

Cancel sets the status in the database. The worker looks at it between steps, or as in my design, its next save simply finds no matching row and it stops.

A model call that is already running will usually be finished and paid. For long ones, I can close the connection or use the provider's cancel function, but the tokens so far are billed.

Then I decide what to do with finished parts. For a report, I may keep the draft. If an email has already gone out, cancel can't undo it. The app should say so honestly: "Stopped. The customer was already informed."

### Q9. What do you monitor for background AI work?

First the **age of the oldest waiting job**. The length of the queue says little, but "the oldest waits 25 minutes" is what users feel.

Then the share of dead jobs by reason, attempts per job, duration per step, and cost per job. A rising number of attempts shows a problem while the results still arrive.

For batches: batches that aren't finished after some hours, and items without a result.

For scheduled jobs, I alert when something did **not** happen. A nightly job that never started creates no error. So each run reports success, and the alarm rings if there is none by 6:00.

### Q10. (Senior) 200,000 documents must be processed. How do you plan it?

First quality: I take 200 documents, check the results with the client and fix the prompt. A mistake in the prompt at full size is the most expensive one.

Then I calculate tokens and price, normal and as a batch. Each document has a row with a status and the version of the prompt. I send batches of maybe 5,000, not one giant one, so I can stop after the first and look at it.

A scheduled job sends, collects and repeats failed items. The saving code can run twice without harm. Items that fail again go to a person.

I report progress by status counts and measure a random sample of each batch. If the share of errors jumps, the next batch isn't sent.

### Q11. (Senior) Your own workers with parallel calls, or the batch API?

I compare four things. **Time:** if the result is needed in one hour, I use my own workers. **Price:** batch is half. **Shape:** a chain of steps or tools per item needs workers, single calls fit a batch. **Limits:** my workers share the token limit with live traffic.

For 1,000 items the saving may be two dollars, and a simple loop with a semaphore is easier to build. For a million, half the price pays for the extra code quickly.

They also work together. I send a batch in the evening, and in the morning my workers process what expired or failed at the normal price. That gives the discount for most items and a reliable finish.

### Q12. (Senior) After a provider outage, 30,000 jobs are waiting. What happens when it comes back?

Without a plan, all workers start at full speed, hit the rate limit, use up attempts, and the live chat suffers as well.

I let the queue recover slowly: few parallel calls at first, then more while errors stay low. Live requests keep their own share of the limit. Failures from the outage shouldn't count as attempts, or thousands of good jobs are dead.

Then I ask whether all of it is still useful. A "summary for this morning" is worthless at 18:00. Jobs can have a **best before** time, and expired ones are closed, not processed. Newer and paid work goes first. And I tell the users how long it will take.

> [!SENIOR]
> Say who looks at the dead jobs, and how often. "The support lead checks the list every morning, most entries can be restarted with one button" shows more experience than any queue library.

## Problem solving

### Problem 1: Batch or live?

A shop has 40,000 products and needs descriptions. One request: 700 input and 300 output tokens. Example prices are $1 and $5 per million. Its limit allows 100,000 tokens per minute for this job. The batch costs half. Compare price and time. What do you recommend?

#### Solution

```python
items, tokens_in, tokens_out, per_minute = 40_000, 700, 300, 100_000

price = items * (tokens_in * 1 + tokens_out * 5) / 1_000_000
hours = items * (tokens_in + tokens_out) / per_minute / 60
print(f"live:  ${price:.0f} in {hours:.1f} hours of full use")
print(f"batch: ${price / 2:.0f} within 24 hours")
```

```text
live:  $88 in 6.7 hours of full use
batch: $44 within 24 hours
```

The batch is cheaper **and** probably not slower, because the live version is held back by the token limit for almost seven hours.

I'd recommend three rounds: 100 products live, read by the shop owner. Then a batch of 2,000 as a test for the pipeline. Then the rest. The saving of $44 is small. The bigger gain is that the shop's live assistant keeps its full limit.

### Problem 2: The weekly customer email

Every Monday at 7:00, a repair shop wants to send 300 customers a short personal reminder. A model writes the texts. Design the job so that nobody gets two emails, a crash is harmless, and a bad text doesn't go out.

#### Solution

Split writing and sending, because they fail in different ways.

1. **Sunday 12:00, plan.** Create 300 rows with the key `reminder:2026-W51:customer-17`. A second start creates nothing new.
2. **Write.** Send the texts as a batch. Save each one with the status `written`.
3. **Check with code.** Right name, right device, right date, no other prices or links, at most 80 words. If it fails: one retry, then a **fixed template** without a model.
4. **Approve.** Sunday evening, the owner sees ten random texts and all with warnings. One button releases the week.
5. **Monday 7:00, send.** Take rows with `approved`, set `sending`, call the mail service with the row's key as idempotency key, then set `sent`.

If the crash comes between `sending` and `sent`, nobody knows whether the email went out. The idempotency key at the mail service answers that. If the service has no such feature, choose the smaller damage: here, one missing reminder is better than two.

If the batch isn't back by Sunday 20:00, the template is used for the open rows. And customers who asked for no more emails are removed at **sending** time, not at planning time, because they can say so on Sunday night.

## Recap

- Long, paid or unattended work goes into a job. Streamed answers stay in the request.
- Accept with 202 and an id, work in a separate process, store the result.
- Save after each step, because repeating a step costs money and changes the text.
- A lease plus the attempt number keeps two workers from mixing their results.
- Sort failures: later, pause everything, give up, or ask a person.
- Batch APIs cost half. Match results by your own id and look for missing ones.
- A key with the date makes scheduled jobs run once and lets you repeat missed days.
- Watch the age of the oldest job, and alert when a scheduled job did not run.
