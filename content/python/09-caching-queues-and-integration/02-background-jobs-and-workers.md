---
title: Background Jobs and Workers
summary: "How work moves from a request to a worker, why every job can run twice, and how to retry, schedule, deploy and monitor jobs without losing any."
level: advanced
tags: [celery, taskiq, queues, idempotency, postgres]
checked: 2026-12-23
---

## Overview

A customer's yearly report never arrives. The queue is empty, and no task has failed. Only the worker's log has a trace, from the evening release:

```text
17:02:10 Task yearly_report[8c1f] received
17:02:41 worker: Warm shutdown (MainProcess)
17:03:15 celery@worker-2 ready.
```

The PDF needs two minutes. The old worker wanted to finish it, but the platform waits 30 seconds and then kills the process. By default Celery tells the queue "done" **before** it starts the work, so nobody knew that a job was lost. Telling it afterwards saves the job, and brings a new question: what if it then runs twice?

Some work is too slow or too risky for a request: sending a receipt, resizing a photo, creating a PDF, calling a partner's API. A **background job** moves it out. The API saves a small message that says "do this", answers the client at once, and another process does the work later.

That other process is a **worker**. The place where messages wait is the **queue**, and the server that holds it is the **broker**, usually Redis or RabbitMQ.

The happy path is three lines of code. Interviewers ask about the rest: a worker that dies in the middle, a job that runs twice, one bad message that blocks the others.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** think of WorkManager or `BGTaskScheduler`. You describe the work, it survives a restart, and it runs later. The difference: many workers on many servers compete for the same jobs, so "this ran exactly once" is something you must build yourself.

## How it works under the hood

### The path of one job

```mermaid
sequenceDiagram
  participant A as API
  participant B as Broker
  participant W as Worker
  participant P as Postgres
  A->>P: commit order 7
  A->>B: message send_receipt, 7
  A-->>A: answer the client
  B->>W: deliver message
  W->>P: load order 7, do the work
  W->>B: ack
```

The message is only data: a task name and arguments, normally as JSON. The function is not sent. The worker imports the **same code** and looks up the name. That is why API and worker are deployed together.

The **ack** (acknowledgement) tells the broker "finished, you can forget this message". Until then, the broker keeps it.

### Ack early or ack late

When the worker sends the ack decides what a crash does:

| Ack is sent | Crash in the middle | Name |
| --- | --- | --- |
| Before the work | Job is lost | At most once |
| After the work | Job runs again | At least once |

There is no third row called "exactly once". The worker can finish the work and die just before the ack. The broker can't see the difference between that and "not done", so it sends the job again.

What you can have is an exactly-once **effect**: at-least-once delivery, plus a job that does no harm the second time.

> [!WARNING]
> Celery acks **before** the work by default. For jobs that must not be lost, set `acks_late=True`, and make the job safe to repeat. One gap stays: if only the child process that runs the task is killed, for example out of memory, Celery still acks and marks it as failed. `reject_on_worker_lost=True` gives the job back, but a poison job can then loop. Celery 5.7 has a safer option, `retry_on_worker_lost=True`, which stops at `max_retries`.

### Idempotent jobs

A job is **idempotent** when running it twice gives the same result as running it once. Four ways to get there:

1. **Set, don't add.** `status = "sent"` is safe to repeat. `balance = balance + 10` is not.
2. **A unique constraint.** Insert a row with the order id as a unique key, in the same transaction as the change. The second run hits the constraint and stops.
3. **Check the state first**, with the row locked: if the invoice is already paid, return.
4. **An idempotency key** for an external API: send the same key each time, and the other side removes duplicates.

### Retries

Retry an error that may go away: a timeout, a `503`, a lost connection. Don't retry an error that will repeat: a `400`, a missing row, a bug.

Wait longer after each try (**exponential backoff**: 1, 2, 4, 8 seconds) and add a random part (**jitter**), so a thousand failed jobs don't come back in the same second. Always set a maximum.

### Poison messages

A **poison message** fails every time, or even kills the worker each time (for example a photo that needs 10 GB of memory). Without a limit it goes round forever.

After the last try, move it to a **dead-letter queue** or a `failed` table, keep the error text, and send an alert. A person fixes the cause and then puts the job back.

### The common libraries

| Library | Good for | Know this |
| --- | --- | --- |
| Celery | Large feature set, Django, RabbitMQ | Acks early by default, tasks are sync |
| Dramatiq | Simple, safe defaults | Acks late, 20 retries by default |
| Taskiq | Async code, FastAPI | Younger, brokers in extra packages |
| arq | Small async apps on Redis | Maintenance-only mode |
| Procrastinate | Queue inside Postgres | No extra server |

Two details surprise people. In **arq**, an ordinary exception is **not** retried: you must raise `Retry`. In **Celery**, nothing is retried either, until you add `autoretry_for` or call `self.retry()`.

### Postgres as a queue

A table can be a queue. The trick is `FOR UPDATE SKIP LOCKED`: each worker locks one waiting row and skips rows that others have locked, so they don't wait for each other.

The big advantage: the job is inserted in the **same transaction** as the order. Both are saved or neither is. With Redis you have two systems, and the process can die between the commit and the send. The Messaging, Events and the Outbox topic is about that gap.

It handles hundreds of jobs per second without trouble. Far above that, the constant updates create many dead rows, and a real broker is better.

### Scheduling

A **scheduler** process sends messages at fixed times, like cron: `celery beat`, or `taskiq scheduler`. It does no work itself. Run exactly **one** of it. Two schedulers mean every job twice. And decide what happens when a run is missed or when it takes longer than the interval.

### What to monitor

- **Age of the oldest waiting job**, per queue. This is what users feel.
- **Duration and failure rate**, per task name.
- **Number of dead jobs.** It should be zero, so any growth is an alert.
- **Last success** of each scheduled job. A job that never starts gives no error.

## Code examples

### A Celery task with retries

```python
from celery import Celery

app = Celery("shop", broker="redis://localhost:6379/0")
app.conf.update(
    task_acks_late=True,           # ack after the work
    worker_prefetch_multiplier=1,  # don't reserve many jobs in advance
    task_soft_time_limit=50,       # raises an exception inside the task
    task_time_limit=60,            # kills the process
    task_ignore_result=True,       # we don't read return values
)


class SmsProviderDown(Exception):
    pass


attempts: list[int] = []


@app.task(
    bind=True,  # gives us self
    autoretry_for=(SmsProviderDown,),
    retry_backoff=True,  # 1, 2, 4, 8 s ..., with jitter by default
    max_retries=5,
)
def send_sms(self, order_id: int) -> str:
    attempts.append(self.request.retries)
    if self.request.retries < 2:  # pretend the provider is down twice
        raise SmsProviderDown("503")
    return f"sent for order {order_id}"
```

In the API you would call `send_sms.delay(7)`, which only writes the message. For a test, `apply()` runs the task right here, with no broker and without the waiting time between tries:

```python
result = send_sms.apply(args=[7])
print(result.get(), attempts)  # -> sent for order 7 [0, 1, 2]
```

Start the worker as its own process, and the scheduler as another one:

```bash
celery -A app.worker worker --concurrency 4 --queues default,emails
celery -A app.worker beat
```

### An async task with Taskiq

If your code is async (async SQLAlchemy, `httpx.AsyncClient`), an async library lets you reuse it. This example uses the in-memory broker. In production you would use a Redis or RabbitMQ one:

```python
import asyncio
import logging

from taskiq import InMemoryBroker, SmartRetryMiddleware

logging.disable()  # hide the tracebacks of the failed tries
broker = InMemoryBroker().with_middlewares(
    SmartRetryMiddleware(default_retry_count=3, default_delay=0.05)
)
tries = 0


@broker.task(retry_on_error=True)
async def resize(photo_id: int) -> str:
    global tries
    tries += 1
    if tries < 3:
        raise ConnectionError("storage is down")
    return f"photo {photo_id} ready after {tries} tries"


async def main() -> None:
    await broker.startup()
    task = await resize.kiq(7)  # kiq sends the message
    result = await task.wait_result(timeout=5)
    print(result.return_value)  # -> photo 7 ready after 3 tries
    await broker.shutdown()


asyncio.run(main())
```

### A job that is safe to run twice

An order gives loyalty points. The job adds to a balance, so a second run would give the points twice. A ledger table with one row per order protects us:

```python
import os

from sqlalchemy import create_engine, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

engine = create_engine(os.environ["DATABASE_URL_SYNC"])


class Base(DeclarativeBase):
    pass


class Customer(Base):
    __tablename__ = "customers"
    id: Mapped[int] = mapped_column(primary_key=True)
    points: Mapped[int] = mapped_column(default=0)


class PointsEntry(Base):
    __tablename__ = "points_entries"
    order_id: Mapped[int] = mapped_column(primary_key=True)  # one per order
    customer_id: Mapped[int]
    points: Mapped[int]
```

`on_conflict_do_nothing` inserts the row, or does nothing if the order is already there. `returning` tells us which one happened:

```python
def add_points(order_id: int, customer_id: int, points: int) -> str:
    with Session(engine) as session, session.begin():
        entry = (
            insert(PointsEntry)
            .values(order_id=order_id, customer_id=customer_id, points=points)
            .on_conflict_do_nothing(index_elements=[PointsEntry.order_id])
            .returning(PointsEntry.order_id)
        )
        if session.scalar(entry) is None:
            return "already done"
        session.execute(
            update(Customer)
            .where(Customer.id == customer_id)
            .values(points=Customer.points + points)
        )
        return "added"


Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)
with Session(engine) as session, session.begin():
    session.add(Customer(id=1))
print(add_points(7, 1, 50))  # -> added
print(add_points(7, 1, 50))  # -> already done
with Session(engine) as session:
    print(session.get_one(Customer, 1).points)  # -> 50
```

The ledger row and the balance are in one transaction. If the worker dies between them, both roll back, and the retry does the full work.

### A small queue in Postgres

Each job has a time when it becomes visible, `run_at`. A worker that takes a job moves this time five minutes into the future. This is a **lease**: if the worker dies, the job shows up again by itself.

```python
import os
from datetime import datetime, timedelta

from sqlalchemy import DateTime, create_engine, func, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

engine = create_engine(os.environ["DATABASE_URL_SYNC"])
LEASE = timedelta(minutes=5)
MAX_ATTEMPTS = 3


class Base(DeclarativeBase):
    pass


class Job(Base):
    __tablename__ = "jobs"
    id: Mapped[int] = mapped_column(primary_key=True)
    kind: Mapped[str]
    payload: Mapped[dict] = mapped_column(JSONB)
    status: Mapped[str] = mapped_column(default="waiting")
    attempts: Mapped[int] = mapped_column(default=0)
    run_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
```

Taking a job is one short transaction. The attempt is counted **before** the work, so a job that kills its worker is counted too:

```python
def claim(session: Session) -> Job | None:
    job = session.scalar(
        select(Job)
        .where(Job.status == "waiting", Job.run_at <= func.now())
        .order_by(Job.run_at, Job.id)
        .limit(1)
        .with_for_update(skip_locked=True)
    )
    if job is not None:
        if job.attempts >= MAX_ATTEMPTS:
            job.status = "dead"  # poison: keep it for a person
            return None
        job.attempts += 1
        job.run_at = func.now() + LEASE
    return job
```

Two workers ask at the same time. The second doesn't wait for the first, it gets the next job:

```python
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)
with Session(engine) as s, s.begin():
    s.add_all(Job(kind="receipt", payload={"order_id": n}) for n in (7, 8))

with Session(engine) as worker_1, Session(engine) as worker_2:
    a = claim(worker_1)  # its transaction is still open here
    b = claim(worker_2)
    print(a.payload, b.payload)  # -> {'order_id': 7} {'order_id': 8}
    worker_1.commit()
    worker_2.commit()

with Session(engine) as worker_3:
    print(claim(worker_3))  # -> None
```

After the work, the worker sets `status = "done"`. On an error it sets `run_at` to a short time from now, for the next try. The lease must be longer than the longest job, or a second worker starts it too. In a real table, add a partial index on `run_at` for the waiting rows, and delete old finished jobs.

### Sending after the commit

The worker is often faster than your transaction. Send the message only after the commit, and send the **id**, not the object:

```python
@router.post("/orders", status_code=201)
def create_order(body: OrderIn, session: SessionDep) -> OrderCreated:
    order = Order(**body.model_dump())
    session.add(order)
    session.commit()              # first: the order exists for everyone
    send_receipt.delay(order.id)  # then: a small message
    return OrderCreated(id=order.id)
```

If the process dies between these two lines, the receipt is never sent. Either accept that and repair it with a scheduled check, or use an outbox table.

## Pitfalls and interview traps

> [!TRAP]
> **"We use a queue, so each job runs once."** At-least-once means sometimes twice. Say "I assume every job can run twice" before the interviewer asks.

> [!TRAP]
> **Celery with Redis and long jobs.** Celery builds the ack itself on Redis: it gives an unfinished message out again after the **visibility timeout**, one hour by default. With `acks_late`, a job of 90 minutes starts a second time while the first still runs. The same happens to a job with a `countdown` of more than one hour. Raise `visibility_timeout`, or split the job.

> [!TRAP]
> **Whole objects as arguments.** The data is old when the job runs, and a pickled object breaks after a deploy. Send ids and load fresh data.

> [!TRAP]
> **Slow and fast jobs in one queue.** Two hundred video jobs of ten minutes each block the password-reset emails behind them. Use separate queues with their own workers.

> [!TRAP]
> **No time limit.** One HTTP call without a timeout can hold a worker for hours. After a few of these, all workers look busy and nothing moves. Set timeouts in the client **and** a limit on the task.

## Interview questions

### Q1. When do you move work out of the request?

When the client doesn't need the result in the response, and the work is slow, can fail, or uses a lot of CPU. Emails, push notifications, PDF files, image processing and calls to slow partners are typical.

The user gets a fast answer. A problem at the email provider no longer fails the order. And I can scale and limit the work separately: for example, only five parallel calls to a partner that allows five.

It isn't free. There is a broker and a worker to run, the result comes later, and errors are no longer visible to the user. I also need a way to show progress.

So if something takes 50 ms and must be true when we answer, like reducing the stock, I keep it in the request.

### Q2. What happens between calling delay and the job being done?

`send_receipt.delay(7)` builds a message with the task name, a unique id and the arguments, serialises it to JSON, and sends it to the broker. It returns immediately. No task code has run.

A worker process is connected to the broker and takes the message. It looks up the task name in its own registry, and calls the function with the arguments. So the worker must have the same code, and if I rename a task, old messages in the queue can't find it.

When the function returns, the worker acks the message, and the broker deletes it. If I need the return value, it goes to a result backend. With early ack, which is the Celery default, the ack comes just before the function starts.

### Q3. FastAPI has BackgroundTasks. Why add Celery or Taskiq?

`BackgroundTasks` runs the function in the same process, after the response. There is no broker, no retry and no record. If we deploy or the process crashes, the task is gone and nobody knows. It also uses the CPU and threads of the API.

I use it for small things that may be lost, like writing an analytics event.

For everything a customer would miss, I want a queue. The message is stored outside the process, another worker can pick it up, retries are built in, and I can see how many jobs wait.

For a small team there is a step in between: a jobs table in Postgres and one worker process. That gives safety with no new server.

### Q4. Explain at-most-once, at-least-once and exactly-once.

It is about what happens when something fails between the worker and the broker.

At most once: the worker acks first, then works. If it crashes, the job is lost. That is fine for a metric.

At least once: it works first, then acks. If it crashes before the ack, the job is delivered again. Nothing is lost, but it can run twice. I use this for most business jobs.

Exactly-once **delivery** isn't possible in general, because the worker can die between finishing and telling. Exactly-once **effect** is possible: at-least-once delivery with an idempotent job. If the effect is in my own database, I record the job id in the same transaction as the change.

When a product says "exactly once", I ask where the border is. Usually it holds inside that product, and not for my email provider.

### Q5. What is wrong with this code?

```python
@router.post("/orders/{order_id}/pay")
def pay(order_id: int, session: SessionDep):
    order = session.get(Order, order_id)
    order.status = "paying"
    charge_card.delay(order)
    session.commit()

@app.task(autoretry_for=(Exception,), max_retries=10)
def charge_card(order):
    payments.charge(order.card_token, order.total)
```

The job is sent before the commit. A fast worker can load an old status, and if the commit fails, we charge for an order that was not saved.

It sends an ORM object. JSON can't serialise it, and the data would be old anyway. It should be `order_id`.

The dangerous part is the retry. If `charge` times out, the payment may have succeeded. Then the retry charges again, up to ten more times. I would send an idempotency key, like `order-7-payment`, so the provider removes duplicates.

It retries every exception, also "card declined", which will not change. And there is no backoff.

Last, two quick requests both start a payment. I'd lock the row and check the status first.

### Q6. How do you make a job idempotent when it calls an external API?

If the API supports idempotency keys, I create the key from business data, such as the order id and the action, and save it before the first try. Each retry sends the same key. A new random key per try would be useless.

If it doesn't, I save my state in steps. Before the call, I mark the row as "sending". After it, I store the provider's id. If a retry finds "sending" with no id, the result is unknown. Then I ask the API first: "is there a message with my reference?"

If I can't ask, I have to choose. For an email, sending twice is better than never. For a bank transfer, I stop and let a person decide.

I bring this choice to the product team, because it is a business decision.

### Q7. What does this print?

```python
from celery import Celery

app = Celery("demo")
runs = 0


@app.task(autoretry_for=(ConnectionError,), max_retries=3)
def sync_stock():
    global runs
    runs += 1
    raise TimeoutError("supplier did not answer")


result = sync_stock.apply()
print(result.state, runs)  # -> FAILURE 1
```

It prints `FAILURE 1`. The task ran once and was not retried.

`autoretry_for` is checked like an `except` clause. In Python, `TimeoutError` and `ConnectionError` are both children of `OSError`, but neither is a child of the other. So the timeout, the most common temporary error, is not covered.

The fix is to list both. HTTP libraries make it harder, because they have their own exception classes. I like to translate errors in the client code into two classes of my own, `TemporaryError` and `PermanentError`, and retry only the first.

### Q8. Describe your retry policy, and what happens after the last retry.

First I separate the errors. Temporary ones, like timeouts, `429` and `503`, are retried. Permanent ones, like validation errors, fail at once.

For temporary errors I use exponential backoff with jitter and a maximum. The total time should fit the problem: an outage of a provider often lasts 30 minutes, so five tries within one minute don't help. If the provider sends `Retry-After`, I follow it.

After the last try, the job goes to a dead-letter queue or gets the status `dead`, with the error and the arguments. We get an alert when that number grows. There is a command to put jobs back after a fix, and because the jobs are idempotent, that is safe.

Some jobs also have an end of life. A login code that is ten minutes late should be dropped, not sent.

### Q9. Which library would you choose for a new project?

I start from the code we have. If the project is async, with FastAPI and async SQLAlchemy, I look at Taskiq first. Celery tasks are normal functions, so async code needs `asyncio.run` in each task, and then a connection pool can't be shared between tasks in the simple way.

If it's Django, or the team knows it, I take Celery. It has the most features, the most documentation, and it is easy to find people who know it. I change the defaults: late ack, prefetch of 1, time limits.

Dramatiq is a good middle way: smaller, with safer defaults. I wouldn't start with arq today, because it only gets maintenance fixes.

If we have a few thousand jobs a day, I'd ask if we need a broker at all. A jobs table in Postgres is transactional and has no new server.

### Q10. What are the pros and cons of using Postgres as a queue?

The main pro is the transaction. The order and its job are saved together, so I never have an order without its job. There is also nothing new to run or back up.

Workers take jobs with `FOR UPDATE SKIP LOCKED`, so they don't block each other. I claim in a short transaction, with a lease, and do the work outside of it. A transaction open for minutes would keep a connection busy and stop vacuum from cleaning up.

The cons come with volume. Every job is an insert and a few updates, which leave dead rows. Workers must ask regularly or use `LISTEN/NOTIFY`. And a job peak loads the same database that serves the users.

I start with it, and move when the numbers say so. Because the rest of the code only calls `enqueue`, the change is small.

### Q11. Five API servers each run the scheduler, and customers get five emails. How do you fix it?

The quick fix is to run the scheduler as its own service with one instance, not inside the API process.

But one instance isn't a guarantee. During a deploy, two can overlap for some seconds. So I also protect the job itself. Each run gets a name from its schedule, like `daily-report:2026-12-23`, and the job inserts it into a table with a unique constraint. The second one fails and stops.

Then I ask about the missed run. If the scheduler was down at 6:00, should the job run at 6:20 or be skipped? With a table of runs, a check every few minutes can see that today's run is missing and start it.

I also store schedules in UTC, or think about the clock change. A job at 02:30 local time can run twice or not at all on that day.

### Q12. How does a mobile app learn that its job is finished?

The API answers `202 Accepted` with a job id and a status URL. The state lives in our database, not only in the Celery result backend, because results expire and have no owner. The status endpoint must check that the job belongs to this user.

For something short, the app asks every few seconds, with growing pauses and a limit. That is simple and works everywhere.

If the user is watching the screen, server-sent events or a WebSocket give live progress. If it takes minutes, the user will leave the app. Then a push notification is right, and the app loads the state when it opens.

I treat the push only as a hint. It can arrive late or never, so the app always asks the server for the real state.

### Q13. How do you deploy new code without losing or breaking jobs?

Two things need care: running jobs and waiting messages.

For running jobs, the worker gets `SIGTERM`, stops taking new messages and finishes what it has. Celery calls this a warm shutdown. The platform must wait longer than the longest job before it kills the process: `TimeoutStopSec` in systemd, or the grace period in Kubernetes. Jobs of an hour don't fit, so I split them into small ones.

For waiting messages, old messages meet new code, and during the rollout also the opposite. So a task signature is like a public API. I only add parameters with a default value. To rename a task, I deploy the new one next to the old one, let the queue drain, and delete the old one in a later release.

> [!SENIOR]
> Mention delayed jobs. A message with a countdown of seven days will be read by the code of next week. For long delays, store a row with a due date, and let a scheduled job pick up what is due.

### Q14. The queue is growing and users complain about late emails. What do you do?

First I look at the age of the oldest message, not only the count. 10,000 waiting jobs can be fine if we do 1,000 per second.

Then I ask which side changed. Do more jobs arrive, for example from a campaign or a retry storm? Or is each job slower? If the email provider takes 10 seconds and not 0.2, more workers only send it more parallel calls. A shorter timeout or a pause is better.

If there are simply too few workers, I add some, after checking the limit behind them: database connections and the provider's rate limit.

To help users now, I move urgent mail to its own queue, and drop messages that are no longer useful.

Afterwards I'd add an alert on the age per queue, with a target: password reset within 30 seconds, newsletter within an hour.

> [!SENIOR]
> Do the arithmetic aloud. If 50 jobs per second arrive and each takes 2 seconds, you need at least 100 running at once, plus spare capacity to work off a backlog.

## Problem solving

### Problem 1: Bill 200,000 customers

On the first of each month, a job creates an invoice for every active customer. Today it is one task with one big loop. It takes three hours. Last month the worker was restarted after two hours, and nobody knew who had been billed. Redesign it.

#### Solution

Split it into two kinds of jobs. A **planner** walks through the ids and sends one job per group of customers. A **group job** creates the invoices, and is safe to repeat. A unique constraint on customer and month is the protection:

```python
import os

from sqlalchemy import UniqueConstraint, create_engine, literal, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

engine = create_engine(os.environ["DATABASE_URL_SYNC"])


class Base(DeclarativeBase):
    pass


class Subscriber(Base):
    __tablename__ = "subscribers"
    id: Mapped[int] = mapped_column(primary_key=True)
    fee: Mapped[int]


class Invoice(Base):
    __tablename__ = "invoices"
    __table_args__ = (UniqueConstraint("subscriber_id", "month"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    subscriber_id: Mapped[int]
    month: Mapped[str]
    amount: Mapped[int]
```

The planner uses the last id as a cursor, so it never loads all customers. The group job lets Postgres copy the rows and skip those that exist:

```python
def plan(month: str, size: int):
    last = 0
    with Session(engine) as s:
        while ids := s.scalars(
            select(Subscriber.id)
            .where(Subscriber.id > last)
            .order_by(Subscriber.id)
            .limit(size)
        ).all():
            yield month, ids[0], ids[-1]  # real code: bill_group.delay(...)
            last = ids[-1]


def bill_group(month: str, first: int, last: int) -> int:
    source = select(Subscriber.id, literal(month), Subscriber.fee).where(
        Subscriber.id.between(first, last)
    )
    stmt = (
        insert(Invoice)
        .from_select(["subscriber_id", "month", "amount"], source)
        .on_conflict_do_nothing()
        .returning(Invoice.id)
    )
    with Session(engine) as s, s.begin():
        return len(s.scalars(stmt).all())
```

Now a normal run, then the whole thing again, as after a crash:

```python
Base.metadata.drop_all(engine)
Base.metadata.create_all(engine)
with Session(engine) as s, s.begin():
    s.add_all(Subscriber(id=n, fee=10) for n in range(1, 11))

print([bill_group(*job) for job in plan("2026-12", 4)])  # -> [4, 4, 2]
print([bill_group(*job) for job in plan("2026-12", 4)])  # -> [0, 0, 0]
```

What we gained:

- A restart costs one group, not three hours, and running everything again is harmless.
- Groups run in parallel on several workers.
- Progress is a query: how many invoices exist for this month?

Sending the invoice emails is a separate job per invoice, with its own `sent_at` column. A slow email provider then can't stop the billing.

## Recap

- A job is a small message: task name and ids. The worker has the code and loads fresh data.
- Ack before the work can lose jobs. Ack after the work can repeat them. Choose at least once for business work.
- Assume every job runs twice. Use a unique constraint in the same transaction, or an idempotency key.
- Retry only temporary errors, with backoff, jitter and a maximum. Then keep the job as dead and send an alert.
- Celery needs late ack, prefetch 1 and time limits set by hand. With Redis, watch the visibility timeout.
- Send the message after the commit. A Postgres queue with `SKIP LOCKED` puts both in one transaction.
- Run one scheduler, and give each run a unique name.
- Separate queues for urgent and slow work, and alert on the age of the oldest job.
- Task signatures are a contract between old and new code. Split long jobs into small, repeatable ones.
