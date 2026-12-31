---
title: "Logs, Metrics and Traces"
summary: "What each signal can and can't answer, why one label can sink a metrics server, which fields a log line needs, and how to keep the bill in hand."
level: core
tags: [observability, logs, metrics, tracing, cardinality]
checked: 2026-12-27
---

## Overview

Support says that nobody can pay in the app. The dashboard disagrees: 40,000 payment requests in the last hour, 99.4% successful, no alert. Then someone counts the log lines by app version. The columns are version, requests and failures:

```text
$ jq -rs -f by_version.jq payments.log
7.9.0   2673    0
8.1.3   8412    2
8.1.4   28667   8
8.2.0   248     248
```

Version 8.2.0 came out this morning, and every payment from it fails. Few people have it yet, so the average still looks fine. The metric was correct. It just had no way to say **who** was failing.

**Observability** means that a system records enough about itself for you to answer a question that nobody planned for. The records come in three main kinds, called **signals**:

- **Metrics**: numbers over time, such as requests per second.
- **Logs**: one record per event, with details.
- **Traces**: the path of one request through all services, with times.

Interviewers rarely want the three definitions. They ask which signal you'd open first, what breaks when you add a user id to a metric, and how you'd halve the bill without going blind. The answers come from one fact: each signal throws away something different.

## How it works under the hood

### Each signal forgets something

| Signal | Keeps | Forgets | Cost grows with |
| --- | --- | --- | --- |
| Metric | A running total per group | Single requests | Number of groups |
| Log | Details of each event | Order across services, unless you add an id | Traffic |
| Trace | Steps and times of one request | Most requests, because of sampling | Traffic and steps |

A metric adds every request to a number and drops the request. So it's cheap, it counts every request and not a sample, and it's good for alerts and for "compared with last week". But you can only split it by the groups you chose in advance.

A log line keeps the details, so you can split by anything you wrote down. You pay for each line, and a question over a month of lines is slow.

A trace shows where the time went in one request. Because full traces are large, most teams keep only a share of them. Counting traces is therefore a poor way to count errors.

The usual path in an incident: a metric tells you **that**, a trace shows **where**, a log line explains **why**. The opening shows the exception: sometimes the metric can't even see that something is wrong for one group.

The step from metric to trace needs a link. An **exemplar** is one: a trace id stored next to a histogram bucket, so that a click on the slow part of a graph opens a real slow request.

> [!NOTE]
> There is also a fourth signal, **profiles**, which show which function used the CPU or memory. In OpenTelemetry they were still alpha in December 2026.

### Cardinality: why one label can sink the server

A metric has a name and **labels**, which are key and value pairs. Each different combination of label values is its own **series**: a separate row of numbers that the server keeps in memory. The number of series is the **cardinality**.

You calculate it by multiplying. Take a duration histogram (a metric that counts requests in time buckets) with 12 buckets. It costs 15 series for each combination: the 12, one for "everything", a sum and a count.

```text
20 routes x 4 status classes x 15 series x 30 copies  =   36,000
the same, with app_version (25 live versions)         =  900,000
the same, with customer_id (100,000 customers)        = 3.6 billion
```

Traffic isn't in this sum. A quiet service with a bad label costs more than a busy one with good labels.

Here is a small measurement on Prometheus 3.17, one simple counter with a `customer_id` label:

| Series in memory | Memory of the server |
| --- | --- |
| 700 | 97 MB |
| 100,700 | 279 MB |
| 300,700 | 727 MB |

That's about 2 KB for each series. When the app stopped sending all 300,000, the memory stayed at 749 MB. Recent series stay in memory until the server writes its next block to disk, up to a few hours later. So a bad label hurts for a while after you roll it back, and constantly **changing** values (a pod name, a build id) hurt more than the number you see at one moment suggests. This is called **churn**.

> [!NOTE]
> Hosted services count the same thing under another name: "active series" or "custom metrics". There the bad label doesn't crash a server. It arrives as a bill.

### Bounded, but still expensive

`app_version` is a small set, and it would have caught the opening problem. Yet it multiplied the histogram by 25. The way out is a **second, small metric** with only the labels that this question needs:

```text
payments_total{app_version="8.2.0", outcome="failed"}
25 versions x 2 outcomes x 30 copies = 1,500 series
```

One more trap: the app version comes from a request header, so a stranger can send any text. Accept the versions you know, and count the rest as `other`. Every label value must come from a list that **you** control.

### The log line worth keeping

Write logs as JSON objects with a fixed event name and fields, called **structured logging**. Then write one complete line at the end of each request instead of five small ones. The fields that pay for themselves in incidents:

```json
{"time": "2026-12-27T09:14:03.512Z", "level": "error",
 "event": "request", "service": "payments", "version": "4.3.0",
 "route": "/payments", "status": 500, "duration_ms": 212,
 "error_code": "currency_missing", "customer_id": "c_1842",
 "app_version": "8.2.0", "platform": "android",
 "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736"}
```

- `version` is what **you** deployed. It answers "did this start with the release?"
- `route` is the template, not the real path. Otherwise you can't group by it.
- `error_code` is from a short list. Free text can't be counted.
- `customer_id` belongs here, not in a metric label. Names and email addresses belong in neither.

The Logging, Metrics and Tracing topic in the Python track builds such lines in code and shows how to hide secrets.

### Correlation ids: three ids, three questions

A **correlation id** is a value that several records share, so that you can put them side by side.

| Id | Lives as long as | Answers |
| --- | --- | --- |
| Trace id | One request, all services | What happened in this tap? |
| Session id | One visit to the app | What did this user do before? |
| Order or job id | The business process, maybe days | Where is order 42 now? |

The trace id has a standard header, `traceparent`, so use it instead of inventing your own request id. The business id matters more than many engineers think: a queue, a nightly job and a webhook three days later belong to other traces, but to the same order.

> [!NOTE]
> **Coming from mobile or backend:** let the app create the trace id and show a short form of it on its error screen. A support ticket with that id takes you straight to the server's log line. Without it, you search by "around nine, on Android".

### RED, USE and the golden signals

These are three short lists that stop you from drawing 60 graphs.

| Method | For | Measures |
| --- | --- | --- |
| RED | A service | Rate, errors, duration |
| USE | A resource: CPU, disk, pool | Utilisation, saturation, errors |
| Golden signals | A service, from Google's SRE book | Latency, traffic, errors, saturation |

**Saturation** means work that has to wait. It's the early warning: a connection pool can be 100% used and fine, but once requests queue for it, users feel it.

Use RED at every service border to find the slow part, then USE inside it to find what is full. Measure the duration of failed requests separately. A database that refuses connections fails in 2 ms, and those fast failures make the average look **better** in an outage.

## In practice

### Ask the logs a new question

The table in the overview came from this `jq` program. It groups by one field and counts failures:

```bash
cat > by_version.jq <<'EOF'
group_by(.app_version)[]
| [.[0].app_version, length,
   (map(select(.status >= 500)) | length)]
| @tsv
EOF
jq -rs -f by_version.jq payments.log
```

`-s` reads the whole file into memory. That's fine for 40,000 lines on a laptop, not for a day of production. A log store does the same query on its own servers. What matters is that `app_version` was in the line at all. If nobody wrote it down, no tool can group by it.

### Find the label that eats the memory

Prometheus answers this itself, on its page Status, then TSDB status, or over HTTP:

```bash
curl -s localhost:9090/api/v1/status/tsdb |
  jq -c '.data | .headStats.numSeries,
         .seriesCountByMetricName[0], .labelValueCountByLabelName[0]'
```

```text
300722
{"name":"parcel_requests_total","value":300000}
{"name":"customer_id","value":300000}
```

One metric and one label hold nearly everything. Remove the label in the code. Until that is deployed, drop the whole metric at the scrape. Dropping only the label doesn't help: 300,000 rows with the same name would be left, and they collide. Also set a limit, so that the next mistake can't do damage:

```yaml
scrape_configs:
  - job_name: parcels
    sample_limit: 20000
    metric_relabel_configs:
      - source_labels: [__name__]
        regex: parcel_requests_total
        action: drop
    static_configs:
      - targets: ["parcels:8000"]
```

`sample_limit` is a hard stop: when a target sends more, the **whole** scrape counts as failed and you lose all its metrics. That protects everybody else, so alert on it.

### How the lines reach the store

```mermaid
flowchart TD
  A["App writes JSON to stdout"] --> B["Runtime writes a file on the node"]
  B --> C["Agent on each node adds pod and labels"]
  C --> D{"Store reachable?"}
  D -->|yes| E["Log store"]
  D -->|no| F["Agent buffer, then loss"]
```

The app writes to standard output and knows nothing about the store. An agent on each machine reads the files and forwards them.

Three places lose lines, and you should know them before the incident: the node dies before the agent has read the file, the file is rotated away because the agent is slow, or the agent's buffer is full. So logs are not a safe place for facts that must survive, such as payments or an audit trail. Those go into a database in the same transaction.

### The bill, on paper

Suppose 1,000 requests a second, 1 KB per log line and $0.50 for each GB taken in:

```text
1 line per request:  1 MB/s = 86.4 GB/day = 2,592 GB/month = $1,296
5 lines per request:                                         $6,480
Traces, 10 spans of 500 bytes: 5 MB/s = 432 GB/day
Traces, 5% kept:                        21.6 GB/day
```

Metrics for the same service stay at a few tens of thousands of series, whether it serves 10 requests a second or 10,000.

## Pitfalls and interview traps

> [!TRAP]
> **"Metrics show 99.4%, so users are fine."** An average over everybody hides a group that fails completely. Split by what you release and by where users come from: app version, platform, country, large customer.

> [!TRAP]
> **An id as a metric label.** User ids, order ids, raw paths, error messages and pod names of short-lived jobs all make series without end. Rolling back the code doesn't free the memory at once.

> [!TRAP]
> **A label filled from user input.** Even `method` or `app_version` can be any text that a client sends. Map unknown values to `other`.

> [!TRAP]
> **Counting errors from sampled traces or sampled logs.** With 5% kept, "3 errors" may have been 60. Count with a metric before the sampling step.

> [!TRAP]
> **Logs as the record of truth.** Log pipelines drop lines when they are overloaded, which is exactly when something interesting happens.

## Interview questions

### Q1. What is the difference between metrics, logs and traces?

They differ in what they throw away. A metric adds events to a running total for each group and forgets the single event. So it's cheap at any traffic, and it's what I alert on. But I can only split it by labels that I chose before.

A log line keeps the details of one event, so I can ask new questions later. I pay for each line.

A trace connects the steps of one request across services and shows where the time went. It's the largest per request, so we usually keep a sample.

In an incident I go from metric to trace to log: that something is wrong, where, and why. The three only work together if they share names and ids: the same service name everywhere, and the trace id in each log line.

### Q2. What is cardinality, and why do people worry about it?

Cardinality is the number of different label combinations of a metric. Each combination is a separate time series, and the server keeps recent series in memory.

It multiplies. Twenty routes, four status classes, fifteen series for a histogram and thirty copies are 36,000 series. If someone adds a label with 25 values, it's 900,000. If the label is a customer id, the server runs out of memory.

It doesn't depend on traffic, so it surprises people. A test service with no users can do it.

My rule is that a label value must come from a short list that we control. Ids go into logs and traces. And I set a limit per scrape target, so that one team's mistake doesn't take down monitoring for everybody.

### Q3. Would you put the app version in a metric label?

Yes, but on a small metric of its own. It's a useful split, because a bad mobile release fails completely for a few people and disappears in the average.

The cost is the multiplication. On my main duration histogram, 25 live versions would make 25 times more series. So I add a counter with only the version and the outcome. That's 50 series per copy of the service.

Two details matter. The value comes from a request header, so I accept only known versions and count the rest as `other`. And old versions disappear from the list over time, or it grows with each release.

Then I can alert on "the newest version fails more than the one before", which is also the check for a staged rollout.

### Q4. What is wrong with this log line, and how would you write it?

```text
2026-12-27 09:14 ERROR could not pay for anna@example.com, order 4711: timeout
```

I can read it, but a machine can't use it well. To count timeouts per payment provider, I'd need a regular expression, and it breaks when somebody changes the sentence.

It has personal data. Logs are copied to several systems and read by many people, and it's hard to delete one person from them.

And it lacks context: which service and version, which route, how long it waited, which trace. The time has no seconds and no time zone.

I'd write a JSON object: event `payment_failed`, `order_id`, `customer_id`, `provider`, `error_code: timeout`, `duration_ms`, `version`, `trace_id`, and the time in UTC. The event name never changes, only the fields do. If the caller handles the failure with a retry, I'd log it as a warning, not an error.

### Q5. What are RED and USE, and when do you use which?

RED is for services: request rate, error rate and duration. It's what a caller feels, so it's the same three graphs for each service, and anyone on call can read them.

USE is for resources: utilisation, saturation and errors, for a CPU, a disk, a connection pool or a queue. Saturation is the most useful: how much work is waiting.

I start with RED to find the service that is slow, and then use USE inside it to find what is full. If I only had USE, I'd see a busy CPU and not know whether anyone cares. If I only had RED, I'd know that users suffer but not what to fix.

Google's four golden signals are nearly the same as RED plus saturation.

### Q6. Average response time went down during an outage. How can that be?

Because failures were fast. When a database refuses connections, the request ends after 2 ms instead of 80, so the more requests fail, the better the average looks.

There are two other causes. The slow requests may have timed out at the proxy and never been counted by the application. Or the slow users gave up, so only cheap requests are left.

So I separate the duration by outcome: one graph for successful requests, one for failed ones. I look at percentiles, not at the average. And I always look at the rate next to them. If the traffic is half of what it was at the same time last week, a pretty latency graph tells me nothing.

I'd also measure at the load balancer, because it sees requests that never reached the application.

### Q7. How do you find everything that happened for one failed order?

It depends on ids that we recorded earlier. The order id takes me to all log lines about this order, over days: created, paid, the retry in the night, the webhook. Each line has a trace id, and that opens the exact request with its steps and times.

So we need both. A trace covers one request. An order also passes through a queue and a nightly job, and those are different traces unless we link them. The business id survives all of that.

In practice, each service puts the order id in its log context and on its spans. The mobile app shows the trace id on the error screen, so support can send it to us.

If these ids are missing, I fall back to time, user and route. That works for one case, and it's slow and uncertain.

### Q8. How do you decide what to sample?

I never sample metrics: they count everything and are cheap.

Traces I sample, because most of them are boring copies of each other. I keep all with errors, all slow ones, and a few percent of the normal ones for comparison.

For logs, I first remove what nobody reads: health checks, debug lines, five lines that could be one. After that I may keep 1 in 10 of the successful requests and all failures. I write the sample rate into the line, for example `sample_rate: 10`, so that a query can multiply back.

Two kinds are never sampled: security and audit events, and anything about money.

The danger is in later use. Someone counts errors in the sampled data and gets a wrong number. So numbers come from metrics, and samples are for examples.

### Q9. A team wants to log full request and response bodies "to make debugging easier". What do you say?

I say no to that as a permanent setting, and I ask what they couldn't debug last time. Usually it was one missing field.

There are three problems. Bodies contain passwords, tokens, addresses and health data, and then all of that is in a system many people can read. The size: at 1,000 requests a second, 5 KB of bodies is over 400 GB a day. And it slows the search for everybody.

Instead I offer three things. Log chosen fields, with a clear error code. For a validation failure, log the names of the wrong fields, not their values. And for a hard case, a switch that records one test account for an hour, with known secrets removed, and that turns itself off.

If a body must be kept for legal reasons, it belongs in a protected store with its own access rules and an end date.

### Q10. The Prometheus server keeps running out of memory since yesterday. How do you handle it?

First I get it running, because without it we're blind: more memory for a day if I can, so that it can replay its log and start.

Then I look at the TSDB status page. It lists the metrics with the most series and the labels with the most values. Usually one metric and one label stand out, and it matches a deployment from yesterday.

I drop that metric at the scrape with a relabel rule, which takes effect without waiting for the team's release. The memory doesn't fall at once, since recent series stay in memory for up to a few hours.

Then the team fixes the code. To prevent the next one, I set a sample limit per target, alert when a target comes close to it, and add a check of new labels to code review. If growth is real and not a mistake, I split the server by team or move to a system that scales out.

### Q11. The observability bill is 30% of the cloud bill. What do you do?

I find out what we pay for before I cut. I ask for volume per team and per source, because a few of them are normally most of it.

Then I go in order of low risk. Remove what nobody reads: debug logs, health checks, duplicate lines from a proxy and an application. Merge many lines into one per request. Shorten the time that logs stay searchable, for example to 14 days, and move the rest to object storage. Find metrics that no dashboard and no alert uses. Sample traces, but keep errors.

I'd show each team its own cost every month. That changes habits more than one clean-up does.

What I don't do is cut everything by the same share. A day-long incident without data can cost more than a year of logs. So I ask, for each cut, which of our last ten incidents would have been harder.

> [!SENIOR]
> Offer a target and a trade-off, not only savings: "we go from 30% to about 12%, and in exchange searches older than two weeks take minutes instead of seconds". Then let the people who answer the pages agree to it.

### Q12. You join a company with 15 services and only plain text logs. What do you build first?

I start where users feel failures. In the first week: a check from outside that does the most important action, such as a login, and request rate, errors and duration measured at the load balancer. This needs no code change and covers all 15 services.

Next, a small shared library or a platform default: JSON logs with service, version, route, status and trace id, sent to one place. I'd do it with two teams first, then the rest.

Then tracing with automatic instrumentation, starting with the services on the payment path.

I'd avoid buying three tools at once, or asking each team to invent its own field names. Agreeing on names early is the cheap part that becomes very expensive later.

I'd judge it by one number: how long it takes from "a user has a problem" to "we know which service". If that doesn't fall, the dashboards are decoration.

## Problem solving

### Problem 1: Will this metric fit?

A service has 40 routes and runs as 60 copies. The team wants one histogram with 10 buckets and the labels `route`, `method` (3 used per route at most, 2 on average), `status` (about 6 different codes per route) and `tenant` (400 business customers). The Prometheus server has room for about 2 million more series. Does it fit, and what do you suggest?

#### Solution

Each combination costs 10 buckets, one for "everything", a sum and a count: 13 series.

```text
40 routes x 2 methods x 6 codes x 13 x 60 copies  =    374,400
with tenant (x 400)                               = 149,760,000
```

The first line fits. The second is about 75 times more than the room we have.

The real number is lower, because not every tenant uses every route on every copy. But it's a ceiling that a busy day can approach, so don't argue with "in practice it's less".

Suggestions:

- Keep the histogram without `tenant`, and reduce `status` to a class (`2xx`, `4xx`, `5xx`). About half the series disappear.
- Add a counter `tenant_requests_total` with `tenant` and `outcome` only: 400 x 2 x 60 = 48,000 series.
- For latency per tenant, put the tenant id into the log line and calculate it there when a customer asks. Or keep a histogram for the 10 largest tenants and `other` for the rest.

The number of copies is the factor that people forget. If autoscaling goes from 60 to 200 copies, everything here is multiplied by more than three.

### Problem 2: The missing lines

During yesterday's incident, one server ran out of memory and was replaced. The logs of its last two minutes don't exist, and exactly those would explain the problem. What do you change?

#### Solution

The lines were written to the server's own disk, and the agent had not sent them yet when the server died. You can't make this perfect, but you can make the gap small and the gap less painful.

- Lower the agent's flush interval to a few seconds, and give the agent its own reserved memory. Otherwise it's starved, or killed, in the same moment as the application.
- Watch the agent itself: lines read, lines sent, lines dropped, and how old the newest sent line is.
- Take the most important facts by another way. Metrics were collected every few seconds from outside and are still there. The memory curve and the last deployment may be enough.
- Record the reason of death elsewhere: the cluster's events and the kernel's out-of-memory message, sent as events to the central store.

And ask why the application's memory grew without an alert. The missing lines are the smaller problem.

## Recap

- A metric forgets single requests, a trace store forgets most requests, and a log keeps details at a price per line.
- Averages hide a small group that fails completely. Split by app version, platform and large customer.
- Cardinality multiplies: routes x codes x buckets x copies. Traffic doesn't matter.
- Label values come from a short list that you control. Ids belong in logs and traces.
- One JSON line per request, with version, route template, error code and trace id.
- Trace id for one request, business id for the whole process.
- RED at the service border, USE inside. Measure failed requests separately.
- Count before you sample. Never sample audit and money events.
- Log pipelines lose lines under stress, so important facts go into a database.
