---
title: Logging, Metrics and Tracing
summary: "How to see what a running service does: structured logs with structlog, metrics and percentiles, OpenTelemetry traces, SLOs with error budgets, useful alerts and calm incident work."
level: senior
tags: [observability, structlog, opentelemetry, prometheus, slo, incidents]
checked: 2026-12-23
---

## Overview

You can't attach a debugger to a server that is handling 500 users. You can only read what it wrote down. **Observability** means that it writes down enough to answer a question you didn't plan for.

Three kinds of data do this, and each one answers a different question:

| Signal | What it is | It answers |
| --- | --- | --- |
| Metrics | Numbers over time | Is something wrong? |
| Traces | The path of one request | Where is it slow or broken? |
| Logs | Events with details | Why did it happen? |

In an incident you normally use them in this order: an alert from a metric, a trace of one slow request, then the logs of that request.

Interviewers ask about this because it shows who has really run a service. The weak answer is a list of tools. The strong answer is a story: what the alert said, what you looked at next, and how you knew it was fixed.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** a crash tool such as Crashlytics shows one device and one stack trace. On a server the process usually survives an error, and hundreds of requests are mixed in the same output. So each line must say which request it belongs to. A trace is like the timeline in Instruments, but across several machines.

## How it works under the hood

### A log line is data, not a sentence

Compare two ways to write the same event:

```text
Order 42 created by user 7 in 31 ms
{"event": "order_created", "order_id": 42, "user_id": 7, "duration_ms": 31}
```

People can read both. But only the second can be searched with `user_id = 7`, or counted by `event`. This is **structured logging**: a fixed event name, plus fields. The text never changes, only the fields do.

Levels say who should care:

| Level | Meaning |
| --- | --- |
| `DEBUG` | For a developer, off in production |
| `INFO` | A normal event: an order was created |
| `WARNING` | Strange, but handled: a retry worked |
| `ERROR` | A request or job failed, and someone should look |

A wrong password is `INFO`, not `ERROR`. If normal user mistakes are errors, nobody looks at errors any more.

### Three types of metric

- **Counter**: only goes up. Requests served, orders paid. You look at how fast it grows.
- **Gauge**: goes up and down. Connections in use, jobs waiting.
- **Histogram**: counts values in **buckets**, such as "under 100 ms" and "under 300 ms". Use it for durations and sizes.

Metrics are cheap because the server keeps one number for each **series**, not one row for each event. A series is one combination of labels, such as `route="/orders/{order_id}"` with `status="200"`.

This is also their limit. If you add `user_id` as a label, a million users make a million series, and the metrics system falls over. The number of combinations is called **cardinality**. So labels hold small fixed sets. Ids go into logs and traces.

### Averages hide the pain

A **percentile** says how many requests were at least this fast. A p99 of 2 seconds means that 99 of 100 requests took 2 seconds or less, and one was slower.

```python
from statistics import mean, quantiles

times_ms = [40] * 980 + [3000] * 20  # 2 in 100 requests are very slow

cuts = quantiles(times_ms, n=100)
print(round(mean(times_ms)))   # -> 99
print(cuts[49], cuts[98])      # -> 40.0 3000.0
```

The average looks fine at 99 ms, but no request took 99 ms. And a screen that makes 20 calls has about one chance in three of meeting a slow one. So people talk about p50, p95 and p99.

### Which numbers to watch: RED and USE

- **RED** is for a service: **R**ate (requests per second), **E**rrors, **D**uration.
- **USE** is for a resource, such as a CPU or a connection pool: **U**tilisation, **S**aturation (how much is waiting), **E**rrors.

RED tells you that users suffer. USE tells you which resource is the reason. For a Python API the most useful USE numbers are the database pool, the thread pool, the event loop delay and the queue length.

### How a trace crosses services

A **trace** is one request from start to end. It is made of **spans**: named steps with a start, an end and a parent. All spans of one request share a **trace id**.

The id travels between services in an HTTP header called `traceparent`, which is a W3C standard:

```mermaid
sequenceDiagram
  participant App
  participant API as Orders API
  participant Pay as Payments API
  participant Tool as Trace store
  App->>API: POST orders
  API->>API: Start span, new trace id
  API->>Pay: Request with traceparent header
  Pay->>Pay: Start child span, same trace id
  Pay-->>API: Response
  API-->>App: Response
  API->>Tool: Spans, sent in batches
  Pay->>Tool: Spans, sent in batches
```

**OpenTelemetry** (OTel) is the open standard for creating and sending this data. Your code uses its API once. Where the data goes, such as Grafana, Datadog or Sentry, is configuration.

### SLI, SLO and error budget

- **SLI** (indicator): what you measure. "The share of requests that succeed in under 500 ms."
- **SLO** (objective): your target. "99.9% over 30 days."
- **SLA** (agreement): a promise to customers with a penalty. It is looser than the SLO.

The **error budget** is what the target leaves over. With 99.9%, one request in 1,000 may fail. As full downtime, that is 43 minutes in 30 days.

The budget turns an argument into a number. Budget left: ship features. Budget gone: work on stability first.

## Code examples

### Step 1: JSON logs with structlog

structlog passes each event, a dict, through a list of small functions called **processors**. The last one writes the line:

```python
import logging

import structlog
from structlog.tracebacks import ExceptionDictTransformer

HIDDEN = {"password", "token", "authorization", "email"}


def redact(logger, method_name, event):
    return {k: "[hidden]" if k in HIDDEN else v for k, v in event.items()}


structlog.configure(
    processors=[
        structlog.contextvars.merge_contextvars,  # adds the request id
        structlog.processors.add_log_level,
        structlog.processors.ExceptionRenderer(
            ExceptionDictTransformer(show_locals=False)
        ),
        redact,
        structlog.processors.JSONRenderer(sort_keys=True),
    ],
    wrapper_class=structlog.make_filtering_bound_logger(logging.INFO),
)
log = structlog.get_logger()
log.info("user_signed_up", user_id=7, email="a@example.com")
log.debug("not shown")
```

```text
{"email": "[hidden]", "event": "user_signed_up", "level": "info", "user_id": 7}
```

In production, add `structlog.processors.TimeStamper(fmt="iso", utc=True)`. It is left out here so that the output stays the same.

> [!WARNING]
> `show_locals=False` is important. The ready-made `dict_tracebacks` processor also writes the **local variables** of each function in the traceback. That is helpful on your laptop. In production it can put a password or a whole request body into the logs, and `redact` checks only the top-level names.

### Step 2: one context for each request

A context variable holds the request id, so that every line gets it without passing it around. The Errors, Middleware and Lifespan topic builds that part by hand. structlog has it built in:

```python
import re
import time
import uuid

SAFE_ID = re.compile(r"[A-Za-z0-9-]{8,64}")


class RequestLog:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        sent = dict(scope["headers"]).get(b"x-request-id", b"").decode("latin-1")
        rid = sent if SAFE_ID.fullmatch(sent) else uuid.uuid4().hex
        structlog.contextvars.clear_contextvars()
        structlog.contextvars.bind_contextvars(request_id=rid)
        status, started = 500, time.perf_counter()

        async def watch(message):
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        try:
            await self.app(scope, receive, watch)
        finally:
            route = getattr(scope.get("route"), "path", "unknown")
            ms = round((time.perf_counter() - started) * 1000, 1)
            log.info(
                "request", method=scope["method"], route=route,
                status=status, duration_ms=ms,
            )
```

`route` is the **template**, `/orders/{order_id}`, not the real path. So you can group by it, and no id or token from the URL gets into this line.

```python
from fastapi import FastAPI
from fastapi.testclient import TestClient

app = FastAPI()
app.add_middleware(RequestLog)


@app.post("/orders/{order_id}/pay")
async def pay(order_id: int):
    log.info("payment_started", order_id=order_id)
    return {"ok": True}


client = TestClient(app, headers={"X-Request-Id": "demo-0001"})
client.post("/orders/42/pay")
```

A real run wrote these two lines (one field per row here, to fit the screen):

```json
{"event": "payment_started", "level": "info",
 "order_id": 42, "request_id": "demo-0001"}
{"event": "request", "level": "info", "method": "POST",
 "route": "/orders/{order_id}/pay", "status": 200,
 "duration_ms": 1.0, "request_id": "demo-0001"}
```

One line per request with everything important is called a **canonical log line**. It answers most questions alone. Then turn off uvicorn's own access log (`--no-access-log`), or you pay for each request twice.

### Step 3: the libraries too

SQLAlchemy, httpx and uvicorn use the standard `logging` module. Without more work, their lines are plain text among your JSON. `ProcessorFormatter` sends both kinds through the same steps:

```python
import logging
import logging.config

import structlog

shared = [
    structlog.contextvars.merge_contextvars,
    structlog.stdlib.add_log_level,
    structlog.stdlib.add_logger_name,
]
formatter = {
    "()": structlog.stdlib.ProcessorFormatter,
    "foreign_pre_chain": shared,  # for lines from other libraries
    "processors": [
        structlog.stdlib.ProcessorFormatter.remove_processors_meta,
        structlog.processors.JSONRenderer(sort_keys=True),
    ],
}
handler = {
    "class": "logging.StreamHandler",
    "stream": "ext://sys.stdout",
    "formatter": "json",
}
logging.config.dictConfig({
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {"json": formatter},
    "handlers": {"out": handler},
    "root": {"level": "INFO", "handlers": ["out"]},
})
structlog.contextvars.bind_contextvars(request_id="demo-0002")
logging.getLogger("httpx").warning("slow call: %s ms", 900)
```

```text
{"event": "slow call: 900 ms", "level": "warning", "logger": "httpx", "request_id": "demo-0002"}
```

Configure structlog with `structlog.stdlib.LoggerFactory()` and `wrap_for_formatter` as its last processor, and your own lines take the same way out.

The service writes to **standard output**. Docker, systemd or an agent collects the lines and sends them on.

### Metrics with `prometheus_client`

**Prometheus** is a metrics store that visits each server every few seconds and reads a `/metrics` page. This is what the page holds:

```python
from prometheus_client import CollectorRegistry, Histogram, generate_latest

registry = CollectorRegistry()
duration = Histogram(
    "http_request_seconds",
    "Request time",
    labelnames=["route"],
    buckets=[0.1, 0.3, 1.0],
    registry=registry,
)

for seconds in [0.05, 0.08, 0.2, 0.25, 2.0]:
    duration.labels(route="/orders/{order_id}").observe(seconds)

for line in generate_latest(registry).decode().splitlines():
    if "_bucket" in line or "_count" in line:
        print(line.replace('route="/orders/{order_id}"', "route=..."))
```

```text
http_request_seconds_bucket{le="0.1",route=...} 2.0
http_request_seconds_bucket{le="0.3",route=...} 4.0
http_request_seconds_bucket{le="1.0",route=...} 4.0
http_request_seconds_bucket{le="+Inf",route=...} 5.0
http_request_seconds_count{route=...} 5.0
```

`le` means "less than or equal". Each bucket includes the smaller ones. The store estimates a percentile from these counts, so the result is only as exact as the buckets. Put a bucket edge exactly at your SLO limit.

> [!TIP]
> With several worker processes, each one has its own numbers, and Prometheus reads whichever worker answers. Set `PROMETHEUS_MULTIPROC_DIR` and use the library's multiprocess collector, run one worker per container, or send metrics with OpenTelemetry.

### Traces with FastAPI and OpenTelemetry

Since version 0.142, FastAPI creates spans and request metrics by itself when an OpenTelemetry provider is set. You add spans only for your own important steps:

```python
from fastapi import FastAPI
from fastapi.testclient import TestClient
from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import (
    InMemorySpanExporter,
)

memory = InMemorySpanExporter()  # for the demo: keeps spans in a list
provider = TracerProvider()
provider.add_span_processor(SimpleSpanProcessor(memory))
trace.set_tracer_provider(provider)

tracer = trace.get_tracer("shop")
app = FastAPI()


@app.get("/orders/{order_id}")
def read_order(order_id: int):
    with tracer.start_as_current_span("price_order") as span:
        span.set_attribute("order.id", order_id)
        return {"id": order_id}
```

Now send a request that already has a trace id, as another service would:

```python
trace_id = "0af7651916cd43dd8448eb211c80319c"
parent = f"00-{trace_id}-b7ad6b7169203331-01"
TestClient(app).get("/orders/42", headers={"traceparent": parent})

spans = memory.get_finished_spans()
names = {s.context.span_id: s.name for s in spans}
for span in sorted(spans, key=lambda s: s.start_time):
    print(span.name, "<-", names.get(span.parent.span_id, "the caller"))
print({format(s.context.trace_id, "032x") for s in spans} == {trace_id})
```

```text
GET /orders/{order_id} <- the caller
fastapi.dependencies <- GET /orders/{order_id}
fastapi.endpoint <- GET /orders/{order_id}
price_order <- fastapi.endpoint
fastapi.serialization <- GET /orders/{order_id}
True
```

Every span has the caller's trace id, so both services appear in one picture. Instrumentation packages for SQLAlchemy, httpx and Redis add a span for each query and call. That is how an N+1 problem becomes visible: 60 small database spans in a row.

In production use `BatchSpanProcessor` with an OTLP exporter. It sends spans in the background. `SimpleSpanProcessor` sends each one during the request, so it is only for tests.

### Connect logs to traces

This processor puts the current trace id into each log line. Then you can jump from a trace to its logs:

```python
def add_trace_id(logger, method_name, event):
    context = trace.get_current_span().get_span_context()
    if context.is_valid:
        event["trace_id"] = format(context.trace_id, "032x")
    return event


with tracer.start_as_current_span("job"):
    print(sorted(add_trace_id(None, "info", {"event": "x"})))
print(sorted(add_trace_id(None, "info", {"event": "x"})))
```

```text
['event', 'trace_id']
['event']
```

### Error tracking with Sentry

A log store keeps every error line. An **error tracker** groups the same exception into one issue, counts it, and shows which release it started in. The set-up is short:

```python
sentry_sdk.init(
    dsn=settings.sentry_dsn,
    environment=settings.environment,
    release=settings.git_sha,  # "this started with version X"
    traces_sample_rate=0.05,
    data_collection={
        "user_info": False,
        "http_bodies": [],
        "stack_frame_variables": False,  # no local variables
    },
)
```

Set `release`, or you lose the most useful feature. And decide what may leave your system: by default the SDK collects most kinds of data and hides only values with known sensitive names. The `data_collection` option controls this.

### An alert that is worth waking up for

A **burn rate** says how fast the error budget is being used. At 1, it lasts exactly the 30 days:

```python
SLO = 0.999


def burn_rate(failed: int, total: int) -> float:
    return (failed / total) / (1 - SLO) if total else 0.0


def should_page(last_hour: float, last_5_min: float) -> bool:
    return last_hour > 14.4 and last_5_min > 14.4


print(round(30 * 24 * 60 * (1 - SLO), 1))         # -> 43.2
print(round(burn_rate(failed=200, total=10_000), 1))  # -> 20.0
print(should_page(20.0, 21.0), should_page(20.0, 0.5))  # -> True False
```

A burn rate of 14.4 uses 2% of the month's budget in one hour. That number comes from Google's SRE books and is a good start.

The two windows work together. The long one ignores a short spike. The short one ends the alert quickly after the fix.

## Pitfalls and interview traps

> [!TRAP]
> **Ids as metric labels.** `user_id`, `order_id` or the raw URL path create a new series for each value. The store becomes slow and expensive, often weeks later. Use the route template.

> [!TRAP]
> **Averaging percentiles.** The average of the p99 of five servers is not the p99 of the service. Add the histogram buckets together first, then calculate.

> [!TRAP]
> **Logging and raising again.** If each layer logs the exception and passes it on, one failure gives four stack traces. Log it once, where it is handled.

> [!TRAP]
> **Alerts on causes.** "CPU over 80%" may hurt nobody. Alert on what users feel: errors and slow answers. Put CPU on the dashboard.

> [!TRAP]
> **Forgetting background work.** Queues and scheduled jobs have no caller who complains. Measure the age of the oldest job, and alert when a job that should run daily did **not** run.

## Interview questions

### Q1. What is the difference between logs, metrics and traces?

Metrics are numbers over time. They are cheap, so I keep them for all requests and build alerts on them. They tell me **that** something is wrong.

A trace follows one request through all services and shows how long each step took. It tells me **where**.

Logs are single events with details. They tell me **why**: which order, which error code.

The value comes from the connection. An alert opens a dashboard, a point on it leads to an example trace, and the trace id finds the log lines.

If I start with nothing, I begin with structured logs and an error tracker, then RED metrics, then tracing.

### Q2. What is structured logging, and why does it matter?

Each line is an object with a fixed event name and fields, usually JSON. `payment_failed` with `order_id`, `provider` and `code`, not a sentence with values inside it.

It matters when there are millions of lines. I can ask "all failed payments of provider X in the last hour, grouped by code" without writing a regular expression. If someone changes the wording of a message, no dashboard breaks.

In Python I use structlog, or the standard `logging` with a JSON formatter. The request id and the user id come from context variables, so nobody has to pass them.

My rule for the team: the event name is constant, and personal data stays out.

### Q3. What does this print?

```python
import structlog

log = structlog.get_logger()
structlog.configure(
    processors=[
        structlog.contextvars.merge_contextvars,
        structlog.processors.KeyValueRenderer(sort_keys=True),
    ]
)


def handle_job(job_id: int, user_id: int | None = None):
    structlog.contextvars.bind_contextvars(job_id=job_id)
    if user_id:
        structlog.contextvars.bind_contextvars(user_id=user_id)
    log.info("job_done")


handle_job(1, user_id=7)
handle_job(2)
```

```text
event='job_done' job_id=1 user_id=7
event='job_done' job_id=2 user_id=7
```

The second line is wrong. Job 2 has no user, but the log says user 7.

`bind_contextvars` adds to the current context, and nothing removes it. In a web server each request usually runs in its own task with its own context, so the problem is hidden. A worker that handles jobs in a loop has one context for all of them.

The fix is `clear_contextvars()` at the start of each job, or the `bound_contextvars(...)` context manager, which restores the old values at the end. A wrong field is worse than a missing one, because it sends the investigation to the wrong user.

### Q4. When do you use a counter, a gauge and a histogram?

A counter for things that happen: requests, errors, emails sent. It only grows, and I look at its rate. If the process restarts, it goes back to zero, and the metrics store handles that.

A gauge for a level at this moment: connections in use, queue length, memory.

A histogram for durations and sizes, because I need the distribution and not the average. It stores counts per bucket, so I can add up all servers and then estimate p95 or p99.

A common mistake is a gauge for the last request's duration. It keeps only the value at the moment of the scrape and loses everything between.

### Q5. What is wrong with this code?

```python
REQUESTS = Counter("requests_total", "Requests", ["path", "user_id", "status"])


@app.middleware("http")
async def count(request: Request, call_next):
    response = await call_next(request)
    user_id = getattr(request.state, "user_id", "none")
    REQUESTS.labels(request.url.path, user_id, response.status_code).inc()
    return response
```

The labels have no limit. `request.url.path` is `/orders/1`, `/orders/2` and so on, and `user_id` multiplies that. Each combination is a new series that stays in the process memory, so the service slowly grows and the metrics store suffers.

A scanner that tries random URLs makes it worse, because each `404` creates a series too.

There is a second bug. If the endpoint raises an exception, `call_next` raises, and the `500` is never counted. The most important requests are missing.

I use the route template and the status, drop the user id, use one value such as `unknown` for paths with no route, and count in a `finally` block.

### Q6. What must never be in a log, and how do you keep it out?

Passwords, tokens, cookies, card numbers and whole request bodies. I also keep personal data out, such as e-mail addresses and names. Many people can read logs, they are copied to other systems, and they are hard to delete when a user asks for it. I log the user id instead.

I protect this in layers. The first is a habit: we log chosen fields, never a whole object. The second is a processor that hides known names such as `token`. It is only a safety net, because it doesn't see a secret inside a sentence or a URL.

The third is the libraries. Tracebacks with local variables are off in production, for the logs and for the error tracker. SQLAlchemy's `hide_parameters=True` keeps the values of a query out of its errors and logs.

If a secret still gets in, I treat it as leaked: change it first, then clean the logs. And logs get an end date, for example 30 days.

### Q7. How does one trace continue across services and through a queue?

Between services by a header. The first service creates a trace id. When it calls the next one, the instrumented HTTP client adds `traceparent` with the trace id and the current span id. The next service reads it and creates child spans.

Inside one Python process, the current span lives in a context variable. It follows `await` and new tasks. It does not follow into a plain thread pool with `run_in_executor`, unless I copy the context. `asyncio.to_thread` does this for me.

A queue has no automatic header in every library, so I put the context into the message and restore it in the worker.

If the trace breaks in the middle, the cause is usually a client that isn't instrumented, or a proxy that removes the header.

### Q8. Tracing every request is expensive. How do you sample?

There are two ways.

**Head sampling** decides at the start, for example 5% of traces. It is simple and cheap, and the decision travels in the header, so all services agree. The weakness is that it drops 95% of the errors too.

**Tail sampling** decides at the end, when the whole trace is known: keep all errors, everything slower than one second, and 1% of the rest. This is what I want in an incident. It needs a collector that holds the spans in memory for some seconds, and all spans of one trace must reach the same collector.

I would start with head sampling and add tail sampling when we miss traces we needed. Metrics always count all requests, so the dashboards stay exact.

### Q9. What are an SLO and an error budget, and how do they change decisions?

An SLO is a target for something users notice, such as "99.9% of order requests succeed in under 500 ms, over 30 days". The error budget is the rest: 0.1%, or about 43 minutes of full downtime.

It changes the discussion. Without it, one side always wants features and the other side wants stability. With it, we look at the number. Plenty left: we can take risks and deploy often. Used up: the next sprint goes to reliability.

I choose the target with the product owner, for two or three important journeys and not for each endpoint. Each extra nine costs much more. For a mobile app, the user's own network is often worse than 99.9% anyway.

> [!SENIOR]
> Say what happens when the budget is gone, agreed **before** it happens and supported by management. An SLO without a consequence is only a dashboard.

### Q10. The team gets 60 alerts a week and ignores most of them. What do you do?

This is dangerous, because the real one will be ignored too.

First I list the alerts of the last month and ask of each one: did someone have to act, and at once? Those that say no are deleted or become a dashboard or a ticket. Usually a few noisy alerts make most of the noise.

Then I move from causes to symptoms. Instead of CPU, memory and disk alerts on each machine, I have a few on error rate and latency, based on the burn rate of the SLO.

Each remaining page needs three things: an owner, a link to a dashboard, and a short runbook with the first steps.

After each on-call week we review the pages. A goal such as "at most two a shift" keeps the list honest.

### Q11. It is 03:00 and you get a page: the error rate of the API is 20%. Walk me through it.

I confirm that it is real and how big it is: which routes, all users or some, since when. I write one line in the incident channel that I am on it.

Then I ask what changed. A deploy, a feature flag or a migration in the last hour is the most common cause. If the times match, I roll back first and understand later. **Stopping the damage comes before finding the cause.**

If nothing changed, I follow the signals. One failing trace shows where it breaks: our code, the database or a partner. The pool and database metrics show whether something is full. If a partner is down, I turn that feature off and keep the rest alive.

I post an update every 20 to 30 minutes, even if there is nothing new. If I am stuck after half an hour, I call someone. When it is stable, I note the times and go to sleep. The deep work happens in daylight.

> [!SENIOR]
> In a big incident, separate the roles: one person leads and decides, one or two investigate, and one writes to the outside. The leader should not be deep in the code.

### Q12. How do you run a useful postmortem?

Within a few days, while people remember, and **without blame**. We assume that everybody acted sensibly with what they knew. If people fear punishment, they hide details, and we learn nothing.

The document has the impact in numbers, a timeline, what made it possible, what went well, and actions.

I don't stop at "someone ran the wrong command". Why could one command do that? Why did no test catch it? Why did it take 40 minutes to notice? There is usually not one root cause but several conditions together.

Actions are the point. Two or three, each with an owner and a date, in the normal backlog. "Be more careful" is not an action. "The migration tool refuses to run in business hours" is one. I check a month later whether they were done.

### Q13. The observability bill has doubled in six months. What do you do?

I look at where the money goes before cutting. In most systems it is log volume or metric series with too many labels, and a few sources make most of it.

For logs: one canonical line per request replaces five chatty ones. Health checks are not logged. Debug lines are off. I keep recent logs searchable for perhaps 14 days, and move the ones we must keep to cheap storage.

For metrics: find the series with the highest cardinality, usually an id or a raw path in a label, and remove it.

For traces: sample, but keep the errors and slow requests.

Then I give each team its own number, because nobody saves what they can't see. I would not simply cut everything by half. One long incident without data costs more than the bill.

## Problem solving

### Problem 1: Carry a trace through a queue

The API puts a job into a queue, and a worker sends the receipt. In the tracing tool the two parts are separate. Connect them.

#### Solution

A queue message is only data, so put the trace context into it. `inject` writes the headers for the current span into a dict, and `extract` reads them back:

```python
from opentelemetry import propagate, trace
from opentelemetry.sdk.trace import TracerProvider

trace.set_tracer_provider(TracerProvider())
tracer = trace.get_tracer("shop")
queue: list[dict] = []  # a stand-in for Redis or RabbitMQ


def create_order(order_id: int) -> None:
    with tracer.start_as_current_span("create_order"):
        headers: dict[str, str] = {}
        propagate.inject(headers)
        queue.append({"order_id": order_id, "headers": headers})


def work() -> tuple[int, int]:
    job = queue.pop(0)
    context = propagate.extract(job["headers"])
    with tracer.start_as_current_span("send_receipt", context=context) as span:
        return span.parent.trace_id, span.get_span_context().trace_id


create_order(42)
print(list(queue[0]["headers"]))
parent, own = work()
print(parent == own)
```

```text
['traceparent']
True
```

Keep the headers beside the job's own fields, not mixed with them.

If a job runs hours later, or one job handles 500 messages, a parent is misleading. Then start a new trace in the worker and add a **link** to the old one. For Celery, the OpenTelemetry package does all this for you.

### Problem 2: The dashboard is green, but users complain

Support has 40 tickets: "I can't pay". The API dashboard shows 0.1% errors and normal latency. How is that possible, and what do you change?

#### Solution

The dashboard measures the wrong thing. Possible reasons, and how to check each:

- **The request never arrives.** DNS, a certificate or the app itself fails. Compare the request rate with the same hour last week. A drop is also a signal.
- **The error has status `200`.** The body says `{"ok": false}`. Count the business result, not only the HTTP status.
- **It is hidden in the total.** Payments are 1% of all traffic, so half of them can fail while the total barely moves. Look at each route alone.
- **Only one group is affected**: one app version, one country, one card type. Group by app version, which has few values, so it is a safe label.
- **It fails later**, in the worker, after the API answered `202`.

What to change: a counter `payments_total` with the label `result`, and an alert on the share of successful payments. Also measure it in the app, because only the client sees requests that never arrived.

## Recap

- Metrics say that something is wrong, traces say where, logs say why. Connect them with a trace id.
- Log events with a fixed name and fields, as JSON on standard output, with one canonical line per request.
- Clear context variables for each job, and never log local variables in production.
- Counter for events, gauge for levels, histogram for durations. Labels hold small fixed sets, never ids.
- Look at p95 and p99. Add buckets, never average percentiles.
- RED for services, USE for resources.
- `traceparent` carries the trace between services. Put it into queue messages too.
- An SLO gives an error budget, and the budget decides between features and stability.
- Page a person only for what users feel. Every page needs an action.
- In an incident, stop the damage first. Afterwards, learn without blame.
