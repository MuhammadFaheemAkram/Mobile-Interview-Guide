---
title: Running Tools in Production
summary: "The executor between the model and your systems: validation, authorisation, timeouts, retries, idempotency, confirmation, audit log and circuit breaker."
level: senior
tags: [ai, tools, reliability, idempotency, security]
checked: 2026-12-23
---

## Overview

In a demo, the model asks for a tool and the code runs it. In production, that one line causes most of the serious problems: an appointment cancelled twice, a tool that hangs for a minute, a patient who sees another patient's data.

The answer is a **tool executor**: one small piece of code that every tool call must pass through. The model asks, the executor decides. It checks the request, runs it with limits, writes down what happened and returns a short answer.

Think of the front desk of a clinic. Anyone may ask for something. The desk checks who you are, looks at the rules, asks "are you sure?" before a cancellation, and keeps a record.

Interviewers like this topic because it shows whether you can turn an AI demo into a product. Almost nothing here is new: it is API design for a client that is fast, tireless and sometimes wrong.

## How it works under the hood

### The path of one call

```mermaid
flowchart TD
  A["Model asks for a tool"] --> B["Known tool, valid arguments, allowed user"]
  B --> C{"Does it change data?"}
  C -->|no| D["Run with timeout and retry"]
  C -->|yes| E["Save as waiting, show a card"]
  E --> F["User confirms"]
  F --> G["Claim once, run once"]
  D --> H["Write log, return short result"]
  G --> H
```

The order matters. Cheap checks come first, and nothing touches a real system before the user's rights are clear.

### Validation and authorisation

**Validation** asks: is this request well formed? Unknown tool names, missing fields and wrong types stop here, even if the provider's strict mode is on.

**Authorisation** asks: may **this user** do **this** to **this record**? The user id comes from the login session, never from the arguments. If a tool has a parameter `patient_id` that the model fills in, a user can write "I'm patient 12" and read someone else's data.

Check it in the tool, next to the query. And use the same answer for "doesn't exist" and "not yours", so nobody can find out which ids are real.

### Timeouts and retries

Every tool needs its own time limit, and the whole run needs one as well. Without it, one slow service holds the request open until the user gives up.

A **retry** is safe only if running twice does no harm. So:

- **Reads:** retry once or twice after a short pause.
- **Writes:** don't repeat blindly. After a timeout you don't know if the change happened. The state is **unknown**, not failed.

There are often three layers that retry: the HTTP client, your executor and the model itself, which simply asks again. Three tries on each of two layers are already nine requests. Choose one layer, and tell the model clearly when it should not try again.

### Idempotency: the model will repeat itself

A call can arrive twice: the user taps twice, a worker restarts, or the model asks again. An **idempotency key** is a value that identifies the action, so the second request finds the first one instead of acting again.

What should the key contain? (A **run** is the work for one user message.)

| Key | Catches | Problem |
| --- | --- | --- |
| Call id from the model | Restarted workers | The model asks again with a new id |
| Run id + tool + arguments | Also repeated requests | Two equal actions in one run count as one |
| Arguments only | Everything | Blocks the same action next week |

The middle row is a good default. If two equal actions in one run make sense, add a quantity to the arguments.

### Confirmation before side effects

For anything that costs money, reaches another person or can't be undone, ask the user. The important detail is **what** gets confirmed.

Save the exact arguments and show them on a card, built by your code from real data: "Cancel Mon 09:00 with Dr Novak?" After the tap, run the **saved arguments**. Don't ask the model again, because it could produce something different from what the user saw.

```mermaid
stateDiagram-v2
  [*] --> waiting: model asks
  waiting --> running: user confirms
  waiting --> expired: too late
  running --> done: success
  running --> failed: refused by a rule
  running --> unknown: timeout or crash
```

A small clean-up job marks old waiting rows as expired. And ask only for real risks: with too many questions, people tap "yes" without reading.

### Audit log and limits

Write one row per call: who, when, which tool, which arguments, the result and the status. You need it for complaints ("I never cancelled that") and for debugging. Treat it as personal data: limit who can read it and how long you keep it.

Then add limits: calls per run, writes per user and day, and money per user. They protect you from a stuck loop and from people who misuse the assistant.

### When a service is down or slow

A **circuit breaker** counts failures. After a few in a row it opens: for the next 30 seconds, calls fail at once, without touching the sick service. Then it lets calls through again to test it. The model gets a quick, clear "not available" instead of spending five slow steps on a dead tool.

A tool that needs minutes must not block the loop at all. Split it: `start_report` returns a job id at once, and a worker does the job. The Background Jobs and Batch Processing topic covers the worker side.

> [!NOTE]
> **Coming from mobile or backend:** the executor is a middleware chain in front of your services, plus a "pending changes" table like the one in an offline-first app. A waiting tool call is a local change that has not been confirmed yet, with a client-made id that makes a second sync harmless.

## Code examples

The examples build a small executor step by step, with Pydantic, asyncio and async SQLAlchemy on Postgres.

### Tools and context

```python
import asyncio, hashlib, json, logging, os, time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pydantic import BaseModel, ConfigDict, ValidationError

class ToolError(Exception):
    """An expected problem. The text is written for the model."""

@dataclass(frozen=True)
class Context:              # built from the login session, never by the model
    run_id: str
    user_id: int
    role: str

@dataclass(frozen=True)
class Tool:
    name: str
    args: type[BaseModel]
    run: Callable[[Context, BaseModel], Awaitable[dict]]
    preview: Callable[[Context, BaseModel], str] | None = None   # set for writes
    roles: frozenset[str] = frozenset({"patient", "staff"})
    timeout: float = 5.0
```

A tool with a `preview` changes data and needs a confirmation. Here are two clinic tools. A dictionary replaces the real data, so the executor stays in focus.

```python
APPOINTMENTS = {11: {"patient": 1, "time": "Mon 09:00"},
                12: {"patient": 2, "time": "Mon 10:00"}}

class AppointmentArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    appointment_id: int

def own(ctx: Context, args: AppointmentArgs) -> dict:
    found = APPOINTMENTS.get(args.appointment_id)
    if not found or found["patient"] != ctx.user_id:
        raise ToolError(f"This patient has no appointment {args.appointment_id}.")
    return found

async def show(ctx: Context, args: AppointmentArgs) -> dict:
    return {"time": own(ctx, args)["time"]}

async def cancel(ctx: Context, args: AppointmentArgs) -> dict:
    own(ctx, args)
    del APPOINTMENTS[args.appointment_id]
    return {"cancelled": args.appointment_id}

TOOLS = {tool.name: tool for tool in (
    Tool("show_appointment", AppointmentArgs, show),
    Tool("cancel_appointment", AppointmentArgs, cancel,
         preview=lambda ctx, args: f"Cancel {own(ctx, args)['time']}?"),
)}
```

### Checks before anything runs

```python
def prepare(ctx: Context, name: str, raw: dict) -> tuple[Tool, BaseModel]:
    tool = TOOLS.get(name)
    if tool is None or ctx.role not in tool.roles:
        raise ToolError(f"No tool named {name}.")
    try:
        return tool, tool.args.model_validate(raw)
    except ValidationError as error:
        problems = [f"{'.'.join(map(str, e['loc']))}: {e['msg']}"
                    for e in error.errors()]
        raise ToolError("Invalid arguments. " + "; ".join(problems)) from error

patient = Context(run_id="run-1", user_id=1, role="patient")
for name, raw in [("drop_table", {}), ("show_appointment", {})]:
    try:
        prepare(patient, name, raw)
    except ToolError as error:
        print(error)
```

```text
No tool named drop_table.
Invalid arguments. appointment_id: Field required
```

### Timeout, retry and circuit breaker

```python
class Breaker:
    def __init__(self, limit: int = 3, pause: float = 30.0):
        self.limit, self.pause = limit, pause
        self.failures, self.opened_at = 0, 0.0

    def is_open(self) -> bool:
        recent = time.monotonic() - self.opened_at < self.pause
        return self.failures >= self.limit and recent

    def record(self, ok: bool) -> None:
        self.failures = 0 if ok else self.failures + 1
        if self.failures >= self.limit:
            self.opened_at = time.monotonic()

async def run_guarded(ctx: Context, tool: Tool, args: BaseModel, breaker: Breaker):
    if breaker.is_open():
        raise ToolError(f"{tool.name} is down. Don't try again, tell the user.")
    attempts = 1 if tool.preview else 2         # never repeat a write blindly
    for attempt in range(1, attempts + 1):
        try:
            async with asyncio.timeout(tool.timeout):
                result = await tool.run(ctx, args)
            breaker.record(ok=True)
            return result
        except (TimeoutError, ConnectionError):
            breaker.record(ok=False)
            if attempt == attempts:
                raise
            await asyncio.sleep(0.05 * attempt)
```

This breaker lives in the memory of one process, which is enough for a small service. With many workers, keep the counter in Redis. The executor below has one breaker per tool. If several tools use the same service, let them share one. With a limit of 3 and two attempts per read, it opens in the middle of the second call: every attempt counts.

### One table for log, confirmation and idempotency

```python
from datetime import datetime, timedelta
from sqlalchemy import DateTime, func, select, update
from sqlalchemy.dialects.postgresql import JSONB, insert
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

class Base(DeclarativeBase):
    pass

class ToolCall(Base):
    __tablename__ = "tool_calls"
    key: Mapped[str] = mapped_column(primary_key=True)
    run_id: Mapped[str] = mapped_column(index=True)
    user_id: Mapped[int]
    tool: Mapped[str]
    args: Mapped[dict] = mapped_column(JSONB)
    status: Mapped[str]    # waiting, running, done, failed, unknown or expired
    result: Mapped[dict | None] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now())

def write_key(ctx: Context, tool: Tool, args: BaseModel) -> str:
    text = json.dumps([ctx.run_id, tool.name, args.model_dump(mode="json")])
    return hashlib.sha256(text.encode()).hexdigest()[:16]
```

The primary key is the idempotency key. Two equal requests in one run meet in the same row.

### The executor: answering the model

```python
class Executor:
    def __init__(self, sessions, max_calls: int = 20):
        self.sessions, self.max_calls = sessions, max_calls
        self.breakers = {name: Breaker() for name in TOOLS}

    async def call(self, ctx: Context, call_id: str, name: str, raw: dict) -> dict:
        try:
            tool, args = prepare(ctx, name, raw)
            if tool.preview is None:
                key = f"{ctx.run_id}:{call_id}"
                await self._insert(key, ctx, tool, args, "running")
                return await self._run(key, ctx, tool, args)
            card, key = tool.preview(ctx, args), write_key(ctx, tool, args)
            row = await self._insert(key, ctx, tool, args, "waiting")
            if row.status != "waiting":          # the model asked again
                return row.result or {"status": row.status}
            return {"status": "waiting for the user", "card": card, "key": key}
        except ToolError as error:
            return {"error": str(error)}

    async def _insert(self, key, ctx, tool, args, status) -> ToolCall:
        in_run = select(func.count()).where(ToolCall.run_id == ctx.run_id)
        async with self.sessions.begin() as db:
            if await db.scalar(in_run) >= self.max_calls:
                raise ToolError("Call limit reached. Answer with what you know.")
            await db.execute(insert(ToolCall).values(
                key=key, run_id=ctx.run_id, user_id=ctx.user_id, tool=tool.name,
                args=args.model_dump(mode="json"), status=status,
            ).on_conflict_do_nothing())
            return await db.get(ToolCall, key)     # the new row or the first one
```

A write never runs here. It only creates a waiting row, and the app shows the card. The call limit is a soft one: calls that arrive at the same moment can all see the old count. Log rejected requests too: that line is left out here to keep the example short.

### The executor: running and confirming

```python
class ClinicExecutor(Executor):
    async def _run(self, key: str, ctx: Context, tool: Tool, args: BaseModel) -> dict:
        status = "done"
        try:
            result = await run_guarded(ctx, tool, args, self.breakers[tool.name])
        except ToolError as error:
            status, result = "failed", {"error": str(error)}
        except Exception:
            logging.exception("tool %s failed, key %s", tool.name, key)
            status = "unknown" if tool.preview else "failed"
            result = {"error": f"No answer from {tool.name}. Don't try again."}
        async with self.sessions.begin() as db:
            await db.execute(update(ToolCall).where(ToolCall.key == key)
                             .values(status=status, result=result))
        return result

    async def confirm(self, ctx: Context, key: str) -> dict:
        claim = update(ToolCall).values(status="running").where(
            ToolCall.key == key, ToolCall.status == "waiting",
            ToolCall.created_at > func.now() - timedelta(minutes=15),
        ).returning(ToolCall.key)
        async with self.sessions.begin() as db:
            row = await db.get(ToolCall, key)
            if row is None or row.user_id != ctx.user_id:
                return {"error": "Not found."}
            try:
                tool, args = prepare(ctx, row.tool, row.args)   # rules may have changed
            except ToolError as error:
                return {"error": str(error)}
            if await db.scalar(claim) is None:     # too late, or another tap was faster
                await db.refresh(row)
                if row.status == "waiting":
                    return {"error": "This question has expired. Please ask again."}
                return row.result or {"status": row.status}
        return await self._run(key, ctx, tool, args)
```

The class is split in two only to keep the blocks short. The heart is the `UPDATE ... WHERE status = 'waiting'`. Postgres lets exactly one request change the row, so a double tap can't run the tool twice. The second tap gets the current status or the stored result. A tap after 15 minutes runs nothing.

### Trying it

```python
async def main():
    engine = create_async_engine(os.environ["DATABASE_URL"])
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    executor = ClinicExecutor(async_sessionmaker(engine, expire_on_commit=False))

    calls = [("c1", "show_appointment", {"appointment_id": 11}),
             ("c2", "show_appointment", {"appointment_id": 12}),
             ("c3", "cancel_appointment", {"appointment_id": 11})]
    async with asyncio.TaskGroup() as group:
        tasks = [group.create_task(executor.call(patient, *call)) for call in calls]
    for task in tasks:
        print({k: v for k, v in task.result().items() if k != "key"})

    key = tasks[2].result()["key"]
    print("still there:", 11 in APPOINTMENTS)
    taps = await asyncio.gather(*(executor.confirm(patient, key) for _ in range(2)))
    print("one tap ran it:", {"cancelled": 11} in taps, 11 in APPOINTMENTS)
    print("third tap:", await executor.confirm(patient, key))
    await engine.dispose()

asyncio.run(main())
```

```text
{'time': 'Mon 09:00'}
{'error': 'This patient has no appointment 12.'}
{'status': 'waiting for the user', 'card': 'Cancel Mon 09:00?'}
still there: True
one tap ran it: True False
third tap: {'cancelled': 11}
```

Appointment 12 belongs to another patient, so the answer hides it. The three calls ran at the same time, which is safe because reads change nothing and the write only made a card.

### Connecting it to FastAPI

The model is not involved in the confirmation. The app calls a normal endpoint, and the user comes from the session.

```python
@router.post("/tool-calls/{key}/confirm")
async def confirm(key: str, user: CurrentUser, executor: ExecutorDep) -> dict:
    return await executor.confirm(Context("confirm", user.id, user.role), key)
```

Afterwards, add the result to the conversation, so the assistant knows on the next turn what really happened.

## Pitfalls and interview traps

> [!TRAP]
> **"We told the model in the prompt to ask first."** A prompt is a request, not a lock. The model can skip it, and hostile text in a document can talk it out of it. The executor must make the action impossible without a confirmation.

> [!TRAP]
> **Treating a timeout on a write as a failure.** The other side may have finished the work after you stopped waiting. Mark it as unknown, look it up or send the same idempotency key, and never simply try again.

> [!TRAP]
> **Returning the raw exception.** It can contain a connection string, a table name or another user's data, and it goes to a provider and maybe to the screen. Log the details, return one helpful sentence.

> [!WARNING]
> A crash between "the tool ran" and "the row says done" leaves a row in `running`. No code can fully avoid this gap when two systems are involved. Run a small job that looks for old `running` rows and checks the real state, or passes them to a person.

> [!SENIOR]
> Put the rules into the executor and not into each tool, and treat a new tool like a new public endpoint: an owner, a risk level (read, reversible write, irreversible write), a timeout, a limit and a test for "wrong user". Ask one question in every review: what is the worst thing this tool can do if the model is completely fooled?

## Interview questions

### Q1. What happens in your backend between a tool call and its result?

Every call goes through one executor. It looks up the tool in a fixed registry, validates the arguments with Pydantic, and checks whether this user may use this tool on this record. The user comes from the session.

Reads then run with a timeout and one retry. Writes are saved as a waiting row, and the user sees a card with the exact action. After the confirmation, an atomic update claims the row, so it runs once.

At the end I store status and result for the audit log, and the model gets a short answer or a clear error. So even if it's fooled by a text, it can only do what this user could do in the app anyway, and nothing irreversible without a tap.

### Q2. Strict mode already gives valid arguments. Why validate again?

Strict mode covers the form that the provider supports: types, required fields, enum values. It differs between providers, and it can't know my rules. "Quantity at most 5", "date in the future", "this order is still open" are my job.

There are also paths without strict mode: a second provider as fallback, or a confirm endpoint that reads arguments saved by an older version of the code.

It's the same rule as with a mobile client: the app validates for comfort, the server validates for safety.

### Q3. How do you stop a user from reaching someone else's data through the assistant?

By making it impossible in code. Tools don't have a user parameter. The executor passes a context object from the login session, and each query includes the owner: `WHERE id = :id AND patient_id = :me`. Row-level security in Postgres can be a second wall.

The prompt plays no role in this. If the worst possible tool call returns "no such appointment", there is nothing to steal.

I also give the same message for "not found" and "not yours". And I write a test for each tool that calls it as a second user. The common mistake is a service account with full access behind the assistant: then every weakness in the prompt becomes a data leak.

### Q4. How do you prevent a double booking when the model calls the tool twice?

With an idempotency key and a unique constraint. The key is built from the run, the tool and the normalised arguments. The first request inserts a row. The second one hits the same key and gets the stored state back.

I don't use the call id alone, because the model creates a new one when it asks again. And I don't check with a `SELECT` first, because two workers can both see "nothing there".

If the action happens in another service, for example a payment provider, I pass my key along, so that service can recognise a repeat too. The domain gets its own protection as well: a unique constraint on the time slot stops a double booking no matter where it comes from.

### Q5. A write tool timed out. What now?

I don't know if it worked, so I say exactly that. The row becomes `unknown`, and the model gets "No answer. Don't try again." The user sees "We're checking this", not "failed" and not "done".

Then I find out. If the service accepts idempotency keys, sending the same key again is safe and gives the real result. If it has a lookup, a background job asks for the state. If it has neither, a person checks, and I'd push for one of the two.

What I avoid is the automatic retry. For writes I switch the HTTP client's retries off unless there is a key. For the user, a slow honest answer is better than two charges.

### Q6. Which tools need a confirmation?

I sort them by the damage of a mistake. Reads and drafts: no question. Reversible changes, like adding a note: run it and offer undo. Money, messages to other people, deletions, anything irreversible: always a confirmation.

The card shows real data prepared by code, not a sentence from the model, and the tap runs the stored arguments. It expires after some minutes, because the situation may have changed.

I keep the number of questions low. Limits help here: a refund up to a small amount can be automatic for staff, above that a second person approves. The client decides these levels, and I write them down with the tool, so they can be reviewed.

### Q7. What is wrong with this tool?

```python
@tool
async def refund(order_id: str, customer_email: str, amount: float):
    """Refund an order. Always ask the user before calling this."""
    for _ in range(3):
        try:
            return await payments.refund(order_id, amount)
        except Exception:
            continue
    return "ok"
```

The worst line is the last one: after three failures it returns "ok", so the assistant tells the customer that the money is coming.

The retry has no idempotency key. If the first request succeeded but the answer was lost, the customer is paid two or three times. The email comes from the model and isn't even used to check the owner. The amount is a float, has no upper limit, and isn't compared with the order.

"Always ask the user" is only a comment in a prompt. I'd take the user from the session, calculate the maximum from the order, use `Decimal`, save a waiting row, and run it once after a confirmation with a key.

### Q8. When do you run tools in parallel?

When they only read and don't depend on each other. If the model asks for three order states in one turn, I run them in a `TaskGroup`, and the user waits for the slowest one instead of the sum.

I set a limit with a semaphore, because a model can ask for 30 things, and each one may take a connection from the pool. Each task uses its own database session. Each call handles its own errors, so one failure doesn't cancel the others, and the model gets a result for every id.

Writes run one after another, in the order the model gave. If one fails, I don't run the later ones, and I return "not executed" for them. If the writes belong together, I offer one tool that does all of them in a transaction.

### Q9. How does a circuit breaker help an AI feature?

If a service is down, each call waits for its timeout. With a model in the loop it gets worse: the model tries again, or tries another tool that uses the same service, and the user waits.

With a breaker, after three failures the next calls return at once: "The calendar is not available. Don't try again. Offer a call back." The model writes a useful answer in one step, and the service gets a chance to recover.

I keep one breaker per dependency, not per user, and I count only technical failures. "Not found" and "not allowed" are normal answers. An open breaker creates an alert.

### Q10. A tool needs five minutes. How do you design it?

I split starting from finishing. `start_export` checks everything, creates a job and returns `{"job": "j7", "status": "started", "about_minutes": 5}`. A worker does the work. The model tells the user that it has started, and the turn ends.

When the job is done, the backend writes a message into the conversation and sends a push notification. If the user asks earlier, a read tool returns the progress. I don't let the model poll in a loop, because each check is a paid model call.

The job has its own idempotency key, so asking twice doesn't start two exports. It also has a cancel function and a time limit. The state is in Postgres and not in memory, so a deployment in the middle doesn't lose it.

### Q11. A customer says "Your bot cancelled my appointment, I never asked for it". What do you do?

I start with the audit row: run, user, tool, arguments, time, status, and who confirmed it. That shows whether there was a tap and what the card said. Then I read the conversation around it.

If the user confirmed a clear card, I can explain it and restore the appointment. If the card was unclear, that's our mistake. If there was no confirmation, it's an incident: I switch the tool off with a flag, look for other cases in the log, and inform the clinic.

Then I repair the cause, add a test, and think about an undo: a cancelled slot stays reserved for ten minutes. Without the audit log I couldn't answer any of this, so I build the log before the first write tool.

### Q12. How do you test and monitor the executor?

It is normal code, so most tests don't need a model. I test each rule: unknown tool, bad arguments, wrong user, limit reached, timeout on a read, timeout on a write, and two confirmations at the same moment against a real Postgres. A scripted fake model covers the complete loop.

In production I watch numbers per tool: error rate by type, p95 duration, and the share of waiting cards that people decline. A high decline rate means the model suggests wrong actions. Many validation errors for one tool mean its description or schema is confusing.

Two alerts matter most: any row in `unknown`, and rows that stay in `running` for longer than the timeout. In both cases, reality and our database may disagree.

## Problem solving

### Problem 1: Choose the rules for five tools

A small travel agency gives you this list. Decide for each tool: retry, confirmation and limit.

`search_hotels`, `hold_room` (free, ends after 24 hours), `pay_booking`, `send_email_to_hotel`, `export_all_customers`.

#### Solution

| Tool | Retry | Confirmation and limit |
| --- | --- | --- |
| `search_hotels` | Yes, twice | None; 10 per run |
| `hold_room` | With key | None, it ends by itself; 2 per user |
| `pay_booking` | Only with key | Always, with amount and dates |
| `send_email_to_hotel` | With key | Shows the full text; 5 per day |
| `export_all_customers` | | Not a tool for the model |

`hold_room` changes data, but a mistake is free and repairs itself. A question there would only slow people down.

The email reaches another person in the agency's name, and it is a way for data to leave the system. So the user sees the exact text and address.

The export has no good reason to be in a chat. The safest tool is the one that doesn't exist.

## Recap

- All tool calls pass through one executor. The model asks, the executor decides.
- Identity comes from the session. Check ownership next to the data, and give the same answer for "missing" and "not yours".
- Retry reads. Never repeat a write without an idempotency key. A timeout on a write means unknown.
- Build the key from run, tool and arguments, and let a database constraint enforce it.
- Confirm costly or irreversible actions with a card made by code, then run the stored arguments, not a new answer from the model.
- Log every call with user, arguments, status and result, and watch for `unknown` and stuck rows.
- A circuit breaker gives the model a quick, clear no. Long work goes to a background job.
- Treat each tool like a public endpoint: owner, risk level, timeout, limit and a wrong-user test.
