---
title: Human Approval and Durable Execution
summary: "How an agent run can pause for two days, survive a deployment, wake up after a tap on a phone, and still book the trip only once."
level: senior
tags: [ai, agents, approval, durable-execution, postgres, idempotency]
checked: 2026-12-23
---

## Overview

A travel agency has an assistant that prepares company trips. It searches flights and hotels, makes an offer, and then a manager must say yes, because the trip costs 4,800 euros. The manager answers on Thursday. Today is Tuesday.

What happens to the program in between? It can't sit in memory for two days. The server will be restarted, a new version will be deployed, maybe the machine dies. On Thursday the run must continue at the right place, with all the results it had, and book the trip **once**.

Two ideas solve this:

- A **human approval gate** is a point where the run stops until a person decides.
- **Durable execution** means that a run saves its progress after each step, so any worker can continue it later.

Interviewers like this topic because it separates demos from products. Most of it isn't about AI at all: it's state, queues and side effects.

## How it works under the hood

### A run is a row, not a process

A **run**, the work for one task, isn't a function that is executing somewhere. It is a row in Postgres with a status. Workers pick up rows, do some work, save, and let go.

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> running: worker takes it
  running --> waiting: needs a person
  waiting --> queued: decision or expiry
  running --> queued: worker died
  running --> done
  running --> failed
```

While a run waits, it costs nothing: no process, no open connection, no memory.

### The journal: remember every finished step

How does a worker continue in the middle of a function? The common answer is simple and a little surprising: it **starts the function again from the top**.

But each step first looks into a **journal**, a table with the results of finished steps. If the step is there, the saved result comes back at once. If not, the step really runs and its result is saved. So the function rushes through the old part and starts working where it stopped.

This is called **replay**, and it needs one rule: everything that can differ the second time must be inside a step. A model call, the current time, a random number, a database read. Otherwise the replay takes another path than the original.

> [!NOTE]
> **Coming from mobile or backend:** Android can kill your app and later rebuild the screen from saved state. The user shouldn't notice. Durable execution is the same contract for a server process, and the journal is the saved state.

### The gap that can't be closed

Look at one step: "book the trip, then save the result". If the worker dies between the two, the trip is booked, but the journal doesn't know. The next worker books again.

You can change the order, but then a crash leaves a saved result for something that never happened. There is no order that closes this gap when two systems are involved. So **a step runs at least once**, not exactly once.

The way out is an **idempotency key**, a fixed name for this action, such as `run-7:book`. The second request carries the same key, and the booking system returns the first booking. At least once, plus "the same key has no second effect", gives you **effectively once**.

If the effect is a write in your **own** Postgres, it's easier: put the write and the journal entry in one transaction.

### What gets approved

An approval isn't a yes to "continue". It's a yes to one exact action. So the gate stores:

- **the payload**: what will happen, with real values, prepared by code
- **a digest**: a short fingerprint of the payload, so nobody approves an old version
- **who** may decide, and later who did, and when
- **an expiry time**, and what happens then

The Running Tools in Production topic shows this for a single tool call in a chat. Here the difference is time. Prices change in two days, so check the facts again **after** the approval and before the action. If the price went up, ask again.

### From the server to the phone and back

```mermaid
sequenceDiagram
  participant W as Worker
  participant DB as Postgres
  participant P as Push service
  participant M as Manager app
  W->>DB: save approval, run waits
  W->>P: "Something needs your decision"
  P->>M: notification with an id
  M->>DB: load the card through the API
  M->>DB: approve, with digest
  Note over DB: run goes back to queued
  W->>DB: any worker continues
```

A push notification is a **hint**, not the delivery of the task. It can be lost, or the phone is off. So the app also has a list "Waiting for you" that reads from the API, and the server sends a reminder.

Don't put details into the push. Apple's documentation says not to include sensitive data, and the limit is 4 KB anyway. An id is enough:

```json
{
  "aps": {
    "alert": {"title": "Approval needed", "body": "Open the app to review"},
    "category": "APPROVAL"
  },
  "approval_id": "run-7:approve"
}
```

Buttons on the lock screen are fine for small things. For money, open the app, show the full card and ask for Face ID or a fingerprint.

### Workers and leases

Several workers look for work at the same time. Two mechanisms keep them apart:

- `FOR UPDATE SKIP LOCKED` lets each worker take a different row without waiting.
- A **lease** is a time limit: "this run is mine until 10:05". If the worker dies, the lease ends and another worker takes over. For long steps, the worker extends its lease regularly.

A slow worker may wake up after its lease has ended, while another one is already on the job. So each takeover gets a number, and a result is only accepted from the holder of the newest number.

### Build it or take an engine

| Option | What you get | What you pay |
| --- | --- | --- |
| Own tables in Postgres | Full control, about 150 lines | You own the bugs |
| LangGraph checkpointer | Saved graph state, interrupts | Workers and timers are yours |
| DBOS | Library with workflows and steps, state in Postgres | A framework in your code |
| Temporal | Workflow server: timers, retries, history, many languages | A service to run or buy, strict rules |

All of them share one rule: a step may run more than once. DBOS and Temporal also replay workflow code like the small version below. Pydantic AI has adapters for Temporal, DBOS and others, so an agent can run inside them.

## Code examples

We build a small engine on Postgres. It uses the sync SQLAlchemy session to stay short. The structure is the same with `AsyncSession`.

### Three tables

```python
import hashlib, json, os
from datetime import datetime, timedelta
from sqlalchemy import DateTime, create_engine, func, or_, select, update
from sqlalchemy.dialects.postgresql import JSONB, insert
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker

class Base(DeclarativeBase):
    type_annotation_map = {dict: JSONB, datetime: DateTime(timezone=True)}

class Run(Base):
    __tablename__ = "runs"
    id: Mapped[str] = mapped_column(primary_key=True)
    data: Mapped[dict]
    status: Mapped[str] = mapped_column(default="queued", index=True)
    attempt: Mapped[int] = mapped_column(default=0)
    lease_until: Mapped[datetime | None]
    result: Mapped[dict | None]

class StepDone(Base):                       # the journal
    __tablename__ = "steps"
    run_id: Mapped[str] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(primary_key=True)
    result: Mapped[dict]
    finished_at: Mapped[datetime] = mapped_column(server_default=func.now())

class Approval(Base):
    __tablename__ = "approvals"
    run_id: Mapped[str] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(primary_key=True)
    payload: Mapped[dict]
    digest: Mapped[str]
    approver: Mapped[str]
    status: Mapped[str] = mapped_column(default="pending")
    expires_at: Mapped[datetime]
    decided_at: Mapped[datetime | None]
```

### The context: steps and questions

This class is the heart. `step` runs something and remembers it. `ask` stops the run until a person has decided.

```python
class Waiting(Exception):
    """The run stops here and will be replayed later."""

def digest(payload: dict) -> str:
    text = json.dumps(payload, sort_keys=True)
    return hashlib.sha256(text.encode()).hexdigest()[:12]

class RunContext:
    def __init__(self, sessions, run_id: str):
        self.sessions, self.run_id = sessions, run_id

    def step(self, name: str, action) -> dict:
        with self.sessions() as db:
            if saved := db.get(StepDone, (self.run_id, name)):
                return saved.result
        result = action(f"{self.run_id}:{name}")          # may run twice!
        with self.sessions.begin() as db:                 # the first saved result wins
            db.execute(insert(StepDone).on_conflict_do_nothing()
                       .values(run_id=self.run_id, name=name, result=result))
            return db.get_one(StepDone, (self.run_id, name)).result

    def ask(self, name: str, payload: dict, approver: str, hours: int) -> str:
        with self.sessions.begin() as db:
            row = db.get(Approval, (self.run_id, name), with_for_update=True)
            if row and row.status != "pending":
                return row.status
            if row is None:
                db.add(Approval(run_id=self.run_id, name=name, payload=payload,
                                digest=digest(payload), approver=approver,
                                expires_at=func.now() + timedelta(hours=hours)))
            db.get_one(Run, self.run_id).status = "waiting"
        raise Waiting(name)
```

`ask` saves the question and sets the run to `waiting` in **one transaction**. If these were two, a very fast manager could decide in between, and the run would then fall asleep with nobody left to wake it.

If a slow worker and its successor both finish the same step, only the first result is saved, and both continue with it.

No database transaction is open while an action runs. A model call can take a minute, and an open transaction would hold a connection the whole time.

### The workflow is normal code

```python
CALLS: list[str] = []
BOOKINGS: dict[str, str] = {}               # the outside world: key -> booking
crash_after_booking = True

def find_offer(key: str) -> dict:           # searches and a model call in real life
    CALLS.append("find_offer")
    return {"hotel": "Hotel Lindau", "people": 12, "total": 4800}

def book(offer: dict, key: str) -> dict:
    global crash_after_booking
    CALLS.append("book")
    BOOKINGS.setdefault(key, f"B-{len(BOOKINGS) + 1}")    # same key, same booking
    if crash_after_booking:
        crash_after_booking = False
        raise SystemExit("server restarted")
    return {"booking": BOOKINGS[key]}

def trip(ctx: RunContext, data: dict) -> dict:
    offer = ctx.step("offer", find_offer)
    answer = ctx.ask("approve", offer, approver=data["manager"], hours=48)
    if answer != "approved":
        return {"status": answer}
    booking = ctx.step("book", lambda key: book(offer, key))
    return {"status": "booked", **booking}
```

Nothing in it says that two days pass between two lines. (A real version would check the price again, in its own step, before `book`.) The fake booking service crashes the worker once, at the worst moment: after the booking and before the journal entry.

### The worker

```python
def claim(db) -> Run | None:
    free = (select(Run.id)
            .where(or_(Run.status == "queued",
                       (Run.status == "running") & (Run.lease_until < func.now())))
            .order_by(Run.id).limit(1).with_for_update(skip_locked=True))
    return db.scalar(
        update(Run).where(Run.id == free.scalar_subquery())
        .values(status="running", attempt=Run.attempt + 1,
                lease_until=func.now() + timedelta(seconds=60))
        .returning(Run))

def work_once(sessions, workflow) -> str:
    with sessions.begin() as db:
        run = claim(db)
    if run is None:
        return "nothing to do"
    try:
        status, result = "done", workflow(RunContext(sessions, run.id), run.data)
    except Waiting as question:
        return f"waiting for {question}"
    except Exception as error:
        status, result = "failed", {"error": repr(error)}
    with sessions.begin() as db:            # only the newest holder may finish
        db.execute(update(Run).where(Run.id == run.id, Run.attempt == run.attempt)
                   .values(status=status, result=result))
    return f"{status}: {result}"
```

A real worker adds three things. It extends the lease during long steps. After a temporary error, such as a timeout, it puts the run back into the queue instead of marking it as failed. And it stops after some number of attempts, so a bad run doesn't come back for ever.

### The decision

The API endpoint calls this function with the user from the session. The `UPDATE` checks everything at once, so a double tap or a late tap changes nothing.

```python
def decide(sessions, run_id: str, name: str, user: str, seen: str, yes: bool) -> str:
    with sessions.begin() as db:
        row = db.scalar(
            update(Approval)
            .where(Approval.run_id == run_id, Approval.name == name,
                   Approval.approver == user, Approval.digest == seen,
                   Approval.status == "pending", Approval.expires_at > func.now())
            .values(status="approved" if yes else "rejected", decided_at=func.now())
            .returning(Approval))
        if row is None:
            return "not possible: decided, expired, changed or not yours"
        db.execute(update(Run).where(Run.id == run_id, Run.status == "waiting")
                   .values(status="queued"))
        return row.status

def expire_old(sessions) -> int:            # run it every minute
    with sessions.begin() as db:
        ids = db.scalars(
            update(Approval)
            .where(Approval.status == "pending", Approval.expires_at <= func.now())
            .values(status="expired").returning(Approval.run_id)).all()
        db.execute(update(Run).where(Run.id.in_(ids), Run.status == "waiting")
                   .values(status="queued"))
        return len(ids)
```

An expired approval also wakes the run. The workflow then decides what "no answer" means: cancel, remind, or ask a second manager.

### From Tuesday to Thursday

```python
engine = create_engine(os.environ["DATABASE_URL_SYNC"])
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)
sessions = sessionmaker(engine, expire_on_commit=False)
with sessions.begin() as db:
    db.add(Run(id="run-7", data={"manager": "mira"}))

print("Tue:", work_once(sessions, trip))
print("Wed:", work_once(sessions, trip))
with sessions() as db:
    card = db.get_one(Approval, ("run-7", "approve"))
print("Thu:", decide(sessions, "run-7", "approve", "tom", card.digest, yes=True))
print("Thu:", decide(sessions, "run-7", "approve", "mira", card.digest, yes=True))
try:
    work_once(sessions, trip)
except SystemExit as error:
    print("Thu:", error)
with sessions.begin() as db:                # pretend that 60 seconds have passed
    db.execute(update(Run).values(lease_until=func.now() - timedelta(seconds=1)))
print("Thu:", work_once(sessions, trip))
print(CALLS, BOOKINGS)
```

```text
Tue: waiting for approve
Wed: nothing to do
Thu: not possible: decided, expired, changed or not yours
Thu: approved
Thu: server restarted
Thu: done: {'status': 'booked', 'booking': 'B-1'}
['find_offer', 'book', 'book'] {'run-7:book': 'B-1'}
```

The last line is the whole topic. The offer was created once, although the function started three times. The booking request was sent **twice**, and there is **one** booking, because both requests had the same key.

### An agent loop on the same engine

The number of steps in an agent isn't known, but that's no problem: number them. Each model reply and each tool result becomes a step.

```python
def agent(ctx: RunContext, data: dict, model, tools: dict, risky: set[str]) -> dict:
    messages = [{"role": "user", "content": data["task"]}]
    for n in range(10):
        reply = ctx.step(f"model-{n}", lambda key: model(messages))
        if "tool" not in reply:
            return reply
        answer = "approved"
        if reply["tool"] in risky:
            answer = ctx.ask(f"ok-{n}", reply, approver=data["manager"], hours=24)
        if answer == "approved":
            result = ctx.step(f"tool-{n}", lambda key: tools[reply["tool"]](reply, key))
        else:
            result = {"error": f"The manager's answer: {answer}. Don't try again."}
        messages += [{"role": "assistant", "content": json.dumps(reply)},
                     {"role": "user", "content": json.dumps(result)}]
    return {"error": "step limit"}
```

The messages are simplified. With a real SDK you save the complete reply blocks. The saved model reply is essential: without it, the replay would ask the model again, and it might choose another action than the one the manager approved.

## Pitfalls and interview traps

> [!TRAP]
> **Asking the model again after the approval.** The manager approved one exact action. If the resumed run lets the model write the arguments a second time, something else may be executed. Run the saved payload.

> [!TRAP]
> **"Our workflow engine guarantees exactly-once."** It guarantees that a finished step isn't repeated. A step that crashed halfway runs again. For emails, payments and bookings you still need a key or a check on the other side.

> [!TRAP]
> **Renaming a step while runs are waiting.** The journal is keyed by name. After the rename, the old result isn't found and the step runs again, for example the payment. Step names are a contract, like column names.

> [!WARNING]
> Side effects outside a step are repeated on every replay, also "harmless" ones such as a push notification. If it leaves the process, it belongs in a step.

> [!SENIOR]
> Design the "no" and the silence first. Every gate has four exits: yes, no, changed, no answer. Teams usually build the first, and the other three become support tickets. Ask the client: who decides when the manager is on holiday, and what happens to the reserved seats at midnight?

## Interview questions

### Q1. What is durable execution?

It means that a long process survives crashes, deployments and long pauses, because its progress is stored after each step. If the worker disappears, another one continues from the last finished step.

Most engines do it with replay. The workflow function starts again from the top, finished steps return their saved results, and the first unfinished step really runs.

For agents this matters because runs are long, expensive and often wait for people. Without it, a restart at step 19 of 20 throws away the money and the time for all of them. For a chat answer that takes five seconds, I don't need it.

### Q2. An approval takes two days. What does your system do in the meantime?

Nothing, and that's the goal. The run is a row with the status `waiting`, and the question is saved with its exact payload. No process sleeps and no connection is open. We can deploy ten times.

When the manager taps, the API checks that they are allowed, that the approval is still open and that they saw the current version. Then one transaction saves the decision and puts the run back into the queue. Any worker replays the finished steps from the journal and goes on.

Because two days have passed, the workflow checks price and availability again before it books, and asks again if something changed.

### Q3. Can you guarantee that an action happens exactly once?

Not across two systems. If my worker calls a booking service and dies before saving the answer, nobody on my side can know if it worked. I can only choose between "maybe never" and "maybe twice".

So I choose at least once and make the repeat harmless. The request carries a key made from run and step. The other side returns the first result for the same key.

If the service doesn't support keys, I first look up whether the booking exists, for example with my reference in a comment field. If that's not possible either, the step stops in an "unknown" state for a person. For writes in my own database, the effect and the journal entry share one transaction, and then it really is once.

### Q4. Why do you save the model's replies in the journal? You could just call it again.

Three reasons. First, correctness: the second answer may be different. The saved results of later steps would then belong to a decision that no longer exists, and the approved action may not be the one that runs.

Second, money and time. A run with twenty calls that restarts at the end would pay for all of them again.

Third, evidence. When somebody asks why the assistant offered this hotel, I have the exact reply.

The replies can contain personal data, so the journal needs access rules and a deletion time.

### Q5. How do you make sure that two workers don't process the same run?

Taking a run is one SQL statement: an `UPDATE` with a subquery that uses `FOR UPDATE SKIP LOCKED`. Each worker gets a different row, and nobody waits.

The row gets a lease, say 60 seconds, which the worker extends while it works. If it crashes, the lease ends and the run is free again.

One case remains: a worker is frozen for two minutes, loses the run, and then wakes up. So I count the takeovers and accept a final result only from the newest one. Its outside effects are covered by the idempotency keys. The lease prevents most double work, and the keys make the rest harmless.

### Q6. What is wrong with this code?

```python
async def run_trip(offer, manager):
    await send_push(manager, f"Approve {offer.hotel} for {offer.total} EUR?")
    while not await is_approved(offer.id):
        await asyncio.sleep(5)
    booking = await book(offer)
    await send_email(manager, booking)
```

It works until the first restart. The waiting lives in memory, so a deployment on Wednesday ends the run, and nobody notices. Each waiting run also makes a database query every five seconds, for days.

There is no way to say no and no expiry, so a rejected trip waits for ever. The booking has no key: if the process dies after `book`, a restart books twice. The price isn't checked again. And the push shows business details on a lock screen.

I'd save the question, end the process, and let the decision put the run back into a queue. Booking and email become steps with keys.

### Q7. Design the approval flow in the mobile app.

The push contains only an id and a neutral text. The app opens the card through the API, so the user must be logged in and sees fresh data: what, how much, for whom, until when.

The tap sends the decision with the digest of what was on the screen. For larger amounts, I ask for Face ID first. The server answers with the final state, and the app shows it, also when somebody else was faster.

If the network fails, the app may send the same decision again without harm. It doesn't show "approved" before the server has confirmed it, because here optimistic UI would be a false statement.

A list of open approvals exists independently of push. After some hours comes a reminder, then a deputy.

### Q8. You deploy a new version while 300 runs are waiting. What can go wrong?

The runs were started by old code and will be continued by new code. If I added a step in the middle, removed one or changed a name, the replay doesn't fit the journal any more. In the best case it fails, in the worst it repeats a payment.

My rules: step names never change their meaning. Each run stores the version of its workflow. Small additions are fine if old runs can live without them. For a real change I keep the old function as `trip_v1` until its last run has finished, and new runs use `trip_v2`.

Before the release I replay some saved journals from production against the new code in a test, with fake actions. A mismatch shows up there and not on Thursday.

### Q9. Own tables, DBOS or Temporal: how do you decide?

By the number of long processes and by who will operate it. For one approval flow in a small product, a few tables and a worker are enough, and every backend developer can read them. I'd stay there until I start building timers, retries with rules and a dashboard myself.

DBOS is the middle way: a library that keeps its state in Postgres, so there is no new server. Temporal makes sense with many processes, several languages, or serious money across several systems. It brings timers, history and tools for operations. The price is a service to run or buy, and strict rules: workflow code must be deterministic. For a freelance client, the best engine is one that somebody there can restart after the handover.

### Q10. Managers approve everything within two seconds. What do you do?

Then the gate gives a false feeling of safety, and that is worse than no gate, because everybody relies on it. I look at the data: approval rate, time to decide, number per person and day.

Usually there are too many questions. I remove the harmless ones: small amounts within a budget run automatically and appear in a daily summary. The rest gets a better card, with the difference on top: "900 euros more than the last trip". The risky detail must be visible without scrolling.

For very large amounts, two people decide. I also test the gate now and then with a prepared bad case that management knows about.

### Q11. Monday morning: 40 runs are stuck in "running". How do you react?

I first ask if they're really stuck: is the lease in the past? If yes, workers aren't taking them, so I look at the workers: crash loop, full connection pool, a wrong deployment. If leases are being extended, a step is hanging, probably a call without a timeout.

Then I check the danger. Which step are they in? Runs before a search can continue without risk. For runs in a booking step I compare with the booking system before I let them go.

If one bad run kills each worker, an attempt limit should park it as `failed`. If that limit was missing, I add it now. Afterwards I want an alert on the oldest lease and on the age of the queue.

### Q12. A user cancels while the run is working. How do you handle it?

Cancel is a wish, not a kill. The API sets a flag on the run. The worker looks at it between steps and stops there, so no step is torn apart. For a waiting run it's simple: close the open approval and mark the run as cancelled in one transaction.

If a step is already booking, I let it finish. Then the workflow runs the opposite action, such as cancelling the booking, if that's still free.

The interface must be honest: "We're stopping" first, and then "Stopped, nothing was booked" or "The booking was already made. Cancel it for 30 euros?" A fast "Cancelled!" that isn't true costs more trust than a slow answer.

## Problem solving

### Problem 1: Flight booked, hotel failed

After the approval, the run books a flight, then a hotel, then sends an email. The flight works. The hotel is full. Design what happens now.

#### Solution

You can't roll back two companies with one database transaction. Instead, each step that changes the world gets a **compensation**, an action that undoes it. This pattern is called a **saga**.

```text
1. book flight   -> ok          undo: cancel flight
2. book hotel    -> no rooms    nothing to undo
3. run the undo list backwards: cancel flight
4. tell the manager what happened, with a new offer
```

Each booking and each undo is a step with its own key, because the worker can also die while it cleans up. An undo can fail too, so after some tries a person must take over.

Then improve the design, so that compensation is rare:

- **Reserve first, pay later.** Hold flight and hotel for free, and buy only when both holds exist.
- **Do the step that fails most often, or that can be undone for free, first.** Here, that is the hotel.
- **Ask before the cancellation costs money.** Another hotel may be better than losing the flight. That is a new approval, not a decision for the model.

## Recap

- A run is a row with a status. While it waits for a person, no process runs.
- Durable execution replays the function and takes finished steps from a journal. Model calls, time and random values belong in steps.
- A step runs at least once. Only an idempotency key, or one shared transaction, makes the effect happen once.
- Approve an exact payload with a digest, an approver and an expiry. After a long wait, check the facts again.
- Save the question and set the run to waiting in one transaction, or a fast answer gets lost.
- A push is a hint with an id. The app loads the card, and the server makes the decision final.
- `SKIP LOCKED` and leases keep workers apart. A takeover number stops a late one.
- Step names are a contract. Keep old workflow versions until their runs are finished.
- Start with a few tables. Move to an engine when you catch yourself building timers and dashboards.
