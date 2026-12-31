---
title: Design Logging and Metrics at Scale
summary: "60,000 log lines a second, two million series, and one rule: the system that explains an outage must not fail during it. Buffers, limits, what to index, what to drop, and the bill."
level: senior
tags: [observability, system-design, logging, metrics, cost]
checked: 2026-12-27
---

## Overview

Checkout is failing, and six people look at the same log search. They see nothing unusual. Then one of them reads the clock:

```text
now                          14:31
newest log line in search    14:06
incident started             13:51
```

They're debugging the past. When the errors began, every service retried and wrote stack traces. The log volume went from 60,000 to 240,000 lines a second. The pipeline can take 90,000. So in 40 minutes it has worked through the first 15, and each minute it falls further behind.

The graphs are fine, by the way. They come through another path.

That's the core of this case. A logging system is easy to size for a normal day. But nobody needs it on a normal day. It's needed at the moment when its load is four times higher and the network is sick.

> "Design logging and metrics for 300 services on 120 machines. Engineers need to find out what happened, and be told when something is wrong."

**Logs** are lines about single events. **Metrics** are numbers over time, such as requests per second. **Traces** follow one request through all services. A good answer treats the three differently, because they break in different ways: logs through volume, metrics through the number of different series, traces through a volume that nobody can keep.

Interviewers push on five points: what happens when the store is down, what happens at four times the volume, what one bad label does, who may read what, and why it costs so much.

## Step 1: Requirements

| You ask | They answer | What it changes |
| --- | --- | --- |
| How fresh must logs be? | Within 30 seconds, in an incident too | Size for the bad day, or give important logs their own lane |
| May we lose lines? | Debug lines yes, payment events never | Two classes with different rules |
| How long do we keep them? | 30 days. Audit logs a year | Cheap object storage, and a separate path for audit |
| How do people search? | By service and time, then by words or a request id | We may not need a full-text index |
| Must alerts work if the central part is down? | Yes | Alerts are decided near the source |
| Is there personal data in it? | "There shouldn't be" | There is. Clean it on the way, limit who reads |

**What it does:** collects logs, metrics and traces from all pods, keeps them searchable, sends alerts.

**How well:** new lines are visible in 30 seconds at the peak, no loss when the store is away for two hours, an alert fires within two minutes, and one team can't fill the system for the others.

**Out of scope:** business reports, security analysis (it gets a copy), front-end analytics.

> [!NOTE]
> An audit log ("who changed this account?") isn't an application log. It needs completeness, a long life and protection against changes. Give it its own path from the first day, with its own storage that nobody can edit.

## Step 2: Numbers

Suppose 12,000 requests a second on average, 18,000 at the evening peak, and five log lines for each request.

| Number | How | What it decides |
| --- | --- | --- |
| 60,000 lines a second, 90,000 at the peak | 12,000 x 5 | The normal load. The design must take 240,000 |
| 1.5 TB of logs a day | 60,000 x 290 bytes | Every line has a price |
| 190 GB a day compressed | Divided by 8 | 30 days are 5.6 TB. Storage isn't the problem |
| 2 million active series | 2,000 pods x 800, plus nodes and the cluster | About 67,000 samples a second at a 30 s interval |
| 9 GB of metrics a day | 1.5 bytes a sample | Tiny in bytes. The danger is the number of series |
| 13 TB of traces a day | 12,000 x 25 spans x 500 bytes | Nobody keeps that. We must sample |

The 290 bytes and the 8 are measured. I generated 300,000 typical JSON lines with a timestamp, service, pod, request id, route, status and time: 287 bytes each, and `gzip` made the file 8.1 times smaller. Real logs vary, so take a sample of your own and compress it. It takes a minute and replaces an hour of discussion.

Look at the table once more. Before compression, logs are 170 times larger than metrics. Yet metrics tell you **that** something is wrong, and mostly where. So alerts come from metrics, and logs explain.

## Step 3: The drawing

```mermaid
flowchart TD
  P["Pods and nodes"] --> A["Agent on each node"]
  P --> M["Prometheus, one per cluster"]
  A --> G["Gateway"]
  M --> AL["Alerts"]
  M --> LT["History"]
  G --> K["Queue, keeps 24 hours"]
  K --> L["Log store"]
  K --> T["Trace store"]
```

Two paths leave the pods, and they share as little as possible.

**The metrics path is short on purpose.** Prometheus in each cluster asks the pods for their numbers, keeps two weeks and decides about alerts by itself. A copy goes to a central store for long history and for graphs across clusters. If the central part, the queue or the link is down, alerts still work.

**The log path is long, and each part has one job:**

- The **agent** runs once on each machine, reads the files that containers write, adds the pod's name and team, and remembers its position in each file.
- The **gateway** applies limits for each team, removes secrets and personal data, and decides which traces to keep.
- The **queue** (Kafka or a similar log) takes everything at the speed at which it arrives, and lets the stores read at their own speed.
- The **stores** write compressed blocks to object storage. Only a small index stays on fast disks.

Trace one line aloud: "Checkout writes a JSON line to standard output. The container runtime puts it into a file on the machine. The agent reads it, adds `team=payments`, and sends a batch. The gateway replaces an e-mail address with stars. The queue confirms the batch on three machines, and only now does the agent move its position. Seconds later, the log store has it."

"Only now" is the most important phrase in it. It's what makes loss unlikely and duplicates possible.

> [!TIP]
> Draw the monitoring of the monitoring as well. One small check outside this account sends an alert when it **stops** hearing from Prometheus. It's called a dead man's switch. Otherwise a broken alert path looks like a quiet night.

## Step 4: Break it

| You take away | By itself | A person | Engineers see |
| --- | --- | --- | --- |
| The log store, for an hour | The queue holds the data | Repairs it, no hurry | Old logs, a banner that says so |
| The queue | Agents and gateway keep data on disk | Has about an hour in a bad case | Logs stop, metrics go on |
| One machine | Its last seconds of logs are gone | Nothing | A gap for these pods |
| The link to the central part | Alerts still fire in the cluster | Reads metrics directly there | No central view |
| Prometheus in one cluster | The second copy goes on | Restarts it | Nothing |
| A team that logs 50 times more | Its limit cuts it off | Talks to the team | Only this team loses lines |

Check the second line with a number. The agents may keep 2 GB on each of 120 machines. On a normal day a machine produces 145 KB a second, so that lasts almost four hours. In the incident it's 580 KB, so **57 minutes**. That's a real answer to "how long do we have?"

The third line is honest. Lines that were written in the last second before a machine dies are lost in this design. Is that fine for payments? No. So a payment event isn't a log line. It's a row in a database.

## Step 5: Deep dives

Offer three: how nothing gets lost or late, how the search works without a large index, and how one label can break the metrics.

### Not lost: positions, disk, and one tested claim

"The agent has a buffer" isn't enough. The usual default is a buffer in memory. It's gone when the agent restarts, and after some minutes of failed attempts the data is dropped.

These lines of an OpenTelemetry Collector configuration change that:

```yaml
extensions:
  file_storage: { directory: /var/lib/otelcol }
receivers:
  file_log:
    include: [/var/log/app/*.log]
    start_at: beginning
    storage: file_storage          # remembers the position in each file
# processors and the service section are left out
exporters:
  otlp_http:
    endpoint: http://loki:3100/otlp
    retry_on_failure: { max_elapsed_time: 0s }   # never give up
    sending_queue:
      storage: file_storage        # the queue lives on disk
      sizer: bytes
      queue_size: 2000000000       # 2 GB
      block_on_overflow: true      # full: stop reading, drop nothing
      batch: { sizer: bytes, max_size: 4000000, flush_timeout: 2s }
```

`block_on_overflow` is off by default, and this is easy to miss. I filled a small queue with 50,000 lines while the store was down. With the default, only 6,900 arrived later: the agent read on and threw the rest away. With `true`, all 50,000 arrived, because the agent waited and the lines stayed in the file.

Does the rest hold? I tried it with one Collector and one Loki, and did the worst things in the wrong order:

1. Write 1,000 lines. They arrive.
2. Stop Loki. Write 50,000 lines. The queue on disk grows to 12 MB.
3. Kill the Collector with `docker kill`, so it can't clean up. Write 9,000 more lines.
4. Start the Collector, then Loki. Wait a minute and count.

```text
sum(count_over_time({service_name="shop"}[1h]))   60000
```

All 60,000. This time there wasn't even a duplicate, but don't promise that. If an answer gets lost after the store has saved the batch, the agent sends it again. The guarantee is **at least once**.

> [!NOTE]
> **Coming from mobile or backend:** you know this problem from the outbox of an app. A phone keeps an event on disk until the server has confirmed it, and sends it again when in doubt. The agent on a machine does the same with log lines.

One gap is left, and few candidates know it. Kubernetes rotates container logs. By default a file may grow to 10 MiB, and five files are kept. A pod that writes 1 MB a second fills all of them in about 50 seconds. If the agent is stopped for longer, the oldest lines are deleted before anybody read them. So for loud services raise these limits on the machines, and alert on how far the agent is behind.

### Not late: size for the bad day, or make two lanes

Back to the opening. After 40 minutes, 360 million lines are waiting. When the incident ends, the load falls back to 60,000 and the pipeline has 30,000 a second to spare. It needs **3 hours and 20 minutes** to catch up. The meeting about the incident starts before the logs are complete.

There are three ways out, and I'd use all of them.

**Enough capacity.** Since the queue takes the data at once, only the readers need to be fast. They are stateless, so scale them on the **lag**, which is the time between now and the message that they are reading. CPU is the wrong signal here.

**Two lanes.** Errors, warnings and the tier 1 services go to one queue, everything else to another. The first is small and always fresh. If the second is an hour late, nobody is hurt.

**Fewer lines in the first place.** A stack trace for each of 10,000 identical errors a second explains nothing more than the first ten. Let the logging library or the gateway keep some of each kind per second, and count the rest. The count is a metric.

> [!SENIOR]
> Show the lag to the people who search. A line above the results that says "data until 14:06" would have saved the six people in the opening 20 minutes. An observability system that is silently late is worse than one that is down.

### What to index

A search needs either an index made before, or power at the moment of the question. This choice decides most of the cost.

| Approach | How it finds a line | Good | Bad |
| --- | --- | --- | --- |
| Full-text index (OpenSearch, Elasticsearch) | Every word is indexed | Fast search for any word | Much CPU at writing, large disks |
| Labels only (Loki) | Finds the blocks by a few labels, then reads them all | Cheap to write, object storage | Slow without a good label filter |
| Columns (ClickHouse) | Reads only the needed columns, compressed | Very good at counting and grouping | You design tables and run a database |

Our requirement said: "by service and time, then by words or a request id". So labels are enough. One hour of one service is about 200 lines a second x 3,600 x 290 bytes = **209 MB**. Reading that takes a second or a few. One hour of the whole company is 63 GB, and that query should be refused with a friendly hint.

What may be a label? Only something with few values: cluster, namespace, service, level. Each combination of values makes its own stream of small files. A request id as a label makes a new stream for each request and ruins the system. Put it into the line or into **structured metadata**, a place for fields next to the line that isn't indexed:

```text
{service_name="shop"} | trace_id="t45000"
```

In the small test above, Loki read all 60,000 lines to find this one. That's normal, and it shows the deal: cheap to write, and you pay when you search. For "find this request id anywhere in 30 days" it's the wrong tool. A trace store is built for it.

### One label, and the metrics are gone

A **series** is one metric with one exact set of label values. Prometheus keeps all active series in memory. So the question isn't how many metrics you have. It's how many combinations.

Take a request counter with 20 pods, 40 routes and 5 status codes: 4,000 series. Somebody adds the customer id, to help support. With 50,000 customers, the limit is now 200 million.

I measured a small version: the same 20 pods, one route, three codes, without and with 5,000 customers.

```text
                      without     with "customer"
series from the app        60             300,000
Prometheus memory       98 MB              605 MB
```

About 1.7 KB for each series, with short labels, without queries, and after 100 seconds. In production I'd plan with several times that. For two million series it means tens of gigabytes, for each of the two copies.

The protection is a limit on each scrape:

```yaml
scrape_configs:
  - job_name: shop
    sample_limit: 20000
```

And this is what happens when it's reached:

```text
shop   down   sample limit exceeded
```

The **whole** target counts as down. Not only the bad metric: all of them, including the ones for your alerts. It's the right protection for the others, and a hard one for the team. So warn at 70%, and block the most frequent mistakes earlier: a check in the pull request, and a rule that drops labels called `user_id`, `email` or `request_id` when metrics are read.

Where does the customer id go, then? Into logs and traces. "How is customer 4711 doing?" is a question about events. "How is checkout doing?" is one about a metric.

### Which traces to keep

13 TB a day are too much, and most of them show a request that worked in 80 ms, like the million before it.

**Head sampling** decides at the start of the request: keep 1%. It's simple and cheap, and it throws away 99% of the errors. **Tail sampling** waits until the trace is complete, and then keeps all errors, all slow ones, and 1% of the rest.

The price of the second one is memory and routing. The gateway must hold every trace for some seconds, and all parts of one trace must reach the same gateway process. So a first layer distributes them by trace id. I'd start with the head decision and move to the tail when people miss failed requests.

## Step 6: Run it

### Cost: which lever does something

One month is 45 TB of raw logs. Two ways to pay for it:

| | Managed, per GB | Own system |
| --- | --- | --- |
| Taking the data in | 45,000 GB x $0.50 = $22,500 | Machines, suppose $6,000 |
| Storage | Small | 5.6 TB, about $130 |
| People | A few hours | 1.5 engineers, suppose $18,000 |
| Sum | about $22,500 | about $24,000 |

$0.50 is the price of CloudWatch Logs for each GB taken in, in Virginia in December 2026. Its class for rarely read logs costs half.

So the two are equal at this size. That's a useful result, and it goes against the usual feeling that "own is cheaper". The own system wins when the volume grows, because people don't grow with it. The managed one wins when you're smaller, or when nobody wants to run Kafka at night.

But look at what is common to both: **every line that you don't write saves money in both columns.** In my order:

1. Remove access logs of health checks. 2,000 pods that are asked every 10 seconds by two probes make 400 lines a second, and nobody has ever read one. At this size it's only 10 GB a day, but it costs one line of configuration.
2. Turn debug lines off in production, with a switch to turn them on for one service for an hour.
3. Keep all errors and 10% of the successful requests, for services with a lot of traffic.
4. Put a budget on each team: so many GB a day, visible, with their own name on the graph.

Metrics have another lever: series that no dashboard and no alert uses. In most companies that's a large share. List them, drop them.

### Security and privacy

Logs are the place where secrets land by accident: a header, a full request, a connection string in an error. So:

- The gateway replaces known patterns, such as tokens, card numbers and e-mail addresses. It catches the common cases and not all, so logging whole requests stays forbidden.
- A team reads its own logs. Some groups, such as payments, are closed to others.
- Reading is logged for these groups.
- Deleting after 30 days is a rule in the storage, and not a task for a person.

### Running it

The system has its own targets, like a product: lag under 30 seconds, alerts evaluated each minute, fewer than one in a million lines lost. Three alerts wake somebody: the alert path is silent, the fast lane is more than five minutes behind, or the disks for the queue will be full in four hours.

Teams get a library and a standard: JSON, one line for each event, fixed names for time, level, service and trace id. Without the same names everywhere, each search begins with "what is it called here?"

### Rollout

First metrics and alerts for the ten most important services, since they shorten incidents at once. Then the agent everywhere, next to the old log system for two weeks, comparing counts. Then limits, first only as warnings. Traces last.

**What I gave up:** fast search for any word across the company, and the last second of a dying machine. I'd change the first one if the security team needed it, and then for their logs only.

## What each level covers

| | Mid-level | Senior | Staff |
| --- | --- | --- | --- |
| Shape | Agent, store, dashboards | A queue between, alerts on their own short path | Logs, metrics and traces as three different problems |
| Bad day | "It scales" | Lag as a number, two lanes, disk buffer with minutes | Decides which data may be late or lost, with the owners |
| Metrics | Names the four golden signals | Series count, limits, what a limit breaks | Budgets for each team, and removal of what nobody uses |
| Search | "We use Elasticsearch" | Index against reading, with GB per query | Chooses from how people really search |
| Cost | "Logs are expensive" | GB a day, and the largest lever | Own or managed, people included, and when to change |

## Pitfalls and interview traps

> [!TRAP]
> **Sizing for the average.** Log volume rises exactly when things break. If the design has no answer for four times the normal load, it fails in each incident that matters.

> [!TRAP]
> **Alerts that depend on the central system.** Alerts from a log search arrive late or never when the pipeline is full. Decide alerts on metrics, close to the source, and watch the alert path from outside.

> [!TRAP]
> **"We add a user id label, so support can filter."** Each value is a new series in memory. High-cardinality values go into logs and traces.

> [!TRAP]
> **A retry without a disk.** A buffer in memory survives a short network problem. It doesn't survive a restart, and restarts happen in incidents.

> [!TRAP]
> **Keeping everything, because storage is cheap.** Storage is cheap: $130 in our example. Taking the data in, indexing it and the people are what you pay for.

> [!TRAP]
> **One system for audit and debugging.** A sampling rule or a 30-day deletion that is right for debug logs destroys evidence.

## Interview questions

### Q1. How do you start designing a logging system for 300 services?

With four questions. How do people search? How fresh must the data be during an incident? What may be lost? How long must it be kept? Then the volume: requests a second, lines for each request, bytes for each line.

Suppose 12,000 requests a second, five lines each and 290 bytes a line. That's 60,000 lines a second and 1.5 TB a day. Compressed it's about 190 GB. So storage isn't the hard part. The hard part is taking it in at four times the normal speed when everything is on fire.

Then I draw agent, gateway, queue and store, and next to it a short, separate path for metrics and alerts.

### Q2. Why put a queue between the agents and the log store?

It separates two speeds. Services write in bursts, and a store works best at a steady rate with large batches. The queue takes everything at once and the store reads as fast as it can.

It also gives time. If the store is down or being upgraded for an hour, nothing is lost, and nobody has to hurry. Several readers can use the same data: the log store, the security team, an archive.

The price is another system to run, and it's a serious one. For a small company I'd leave it out. An agent with a queue on its own disk covers an outage of an hour or two, and that's enough for a few hundred GB a day.

### Q3. How do you make sure that no log lines are lost?

First I ask which lines. For payment or audit events, a log is the wrong place, and they go into a database or a stream of their own.

For the rest I build a chain where each part keeps the data until the next one has confirmed it. The agent stores its position in the file on disk, and moves it only after a confirmation. Its queue is on disk too, so a restart loses nothing. Retries have no time limit. The central queue keeps copies on three machines.

What remains: the last second on a machine that dies, and log rotation. If the agent stops and a loud pod fills its five files, old lines are deleted unread. And since we send again when in doubt, there can be duplicates.

### Q4. What is cardinality, and why is it a problem?

It's the number of different series that a metric has: all combinations of its label values. 20 pods, 40 routes and 5 status codes are 4,000 series.

Prometheus keeps each active series in memory. In a small test, 300,000 extra series cost about 500 MB, and that was without queries. A label such as user id multiplies the number by the number of users, and the server runs out of memory. When it restarts, it reads its log, and gets killed again.

So labels only get values from a short, known list. For single users or requests I use logs or traces. And I set a limit for each target, because someone will forget the rule.

### Q5. What is wrong with this alerting design?

```text
App logs -> agent -> Kafka -> indexer -> search cluster
Alert: every 5 minutes, count "ERROR" in the search cluster,
       page if there are more than 100
```

It depends on five systems, and the load on all of them rises in an incident. When the pipeline is 25 minutes behind, the alert counts the errors from 25 minutes ago. If the pipeline is dead, it counts zero, which looks healthy.

The rule is also weak. 100 errors mean nothing without the number of requests, and a changed text in the log breaks the alert.

I'd let each service count requests and failures as metrics, have Prometheus in the same cluster evaluate the error **rate** each minute, and page on that. Then I'd add a check from outside that reports when Prometheus itself is silent.

### Q6. Loki, Elasticsearch or ClickHouse? How do you choose?

By how people search. Elasticsearch and OpenSearch index every word. Any search is fast, and you pay with CPU and disk when writing. That suits security teams who look for a word across everything.

Loki indexes only a few labels, and reads the compressed lines when you search. It's cheap and uses object storage. It works when people start with a service and a time, and that's how most debugging begins.

ClickHouse stores fields as columns. It's very good for "count by route and status over a week". You need fixed fields and somebody who can run a database.

For application logs at 1.5 TB a day I'd start with Loki. I'd check it with the twenty most frequent searches that people really do.

### Q7. How do you keep one team from filling the logging system?

With a limit for each team at the gateway: lines or bytes a second, with a small allowance for bursts. Above it, the extra lines are refused or sampled, for this team only. For metrics there's a limit of series for each target and for each team.

Then make it visible. Each team sees its volume, its share and its limit, and gets a warning at 70%, long before anything is cut.

I'd let errors pass longer than info lines, since the moment when a team exceeds its limit is often its own incident. And the limit is a talk, not a punishment. Often the reason is one loop that logs each item, and the fix is one line.

### Q8. We write 45 TB of logs a month, and storing them compressed costs only about $130. Why is logging still so expensive?

Because you pay for the work around the bytes. A managed service charges for each GB that comes in, and at $0.50 the 45 TB are $22,500 a month. In your own system you pay for the machines that parse, compress and index, for traffic between zones, and mostly for people.

So shortening the retention from 30 to 15 days saves almost nothing. Writing half as many lines saves almost half.

I'd look at the ten loudest message types. Usually debug lines and "request finished" for successful requests are most of it. Those can go, or be sampled, without anybody missing them.

### Q9. Head sampling or tail sampling for traces?

Head sampling decides at the start: keep 1% of all requests. It's cheap, needs no extra system, and the services agree on it by passing the decision along. But it doesn't know which request will fail, so 99% of the failures are gone.

Tail sampling collects all parts of a trace, waits some seconds, and decides with full knowledge: keep errors, slow requests, and 1% of the rest. It costs memory, and all spans of one trace must arrive at the same process, so you need a layer that routes by trace id.

I start with head sampling. When engineers say "the failed request isn't there", and they will, I add the tail part for the important services.

### Q10. During an incident, logs are 25 minutes behind. What do you do now, and what do you change later?

Now: say it loudly in the incident channel, because people are drawing conclusions from old data. Point them to metrics and traces, or to the live output of single pods. Then make room: raise the number of readers if the store can take it, and cut the loudest source, often one service that writes a stack trace on each retry. If there's a setting to skip old info lines, I use it and note the gap.

Later: two lanes, so that errors and tier 1 services are always fresh. Readers that scale on lag. A cap for identical messages. And a line in the search page that shows until when the data is complete.

Then a test: once a quarter, four times the load on the pipeline, on purpose.

### Q11. How do you monitor the monitoring system?

With something that shares nothing with it. The basis is a dead man's switch: Prometheus sends an alert that is always on to a service outside our account. If it stops arriving, that service calls the person on duty. It covers a dead server, a broken network and an expired token.

Second, a synthetic check. A small job writes one special log line each minute and searches for it. The time until it's found is the true lag, measured as a user feels it.

Third, a small website check from outside that tests the product itself, so that we'd hear about an outage even with everything of ours dark.

I keep these few and simple. A fourth system that nobody understands doesn't help.

### Q12. Finance wants the observability bill cut by half. How do you do it without making the next incident worse?

I start with use. Which logs were searched in the last 90 days, and which metrics are in a dashboard or an alert? The rest is the first candidate.

Then the largest producers. In most systems, a few services and message types make most of the volume. I'd go to these teams with a concrete change: drop health checks, turn off debug, keep 10% of successful requests. All errors stay.

I'd protect three things: the metrics behind alerts, error logs, and audit data. Then I'd test it. Take the last three incidents and ask for each: would we have found the cause with the reduced data?

If half isn't reachable that way, I say what the last part costs in longer incidents, and let the business decide with that number.

### Q13. Would you build this yourself or buy it?

I compare full cost, with people. For 45 TB a month, a managed service at $0.50 a GB costs about $22,500. Your own system costs maybe $6,000 for machines and one and a half engineers, so about the same.

Then the direction matters. If the volume doubles, the bill of the service doubles, and mine grows by a few thousand. If we're three operations people, one and a half for logs is half of the team, and the answer is to buy.

In both cases I'd keep the way out open: OpenTelemetry for collecting, so that agents and code don't belong to a vendor, and our own copy in object storage. Moving is then a change at the gateway, and not in 300 services.

## Problem solving

### Problem 1: 1.5 TB a day, and two weeks to save 40%

You get this list of a normal day. No incident may become harder to solve. What do you change, and does it reach 40%?

| Source | GB a day | Detail |
| --- | --- | --- |
| Access logs of the gateway | 420 | One line for each request |
| "request finished" in the services | 380 | The same request again, status 200 for 99% |
| Debug lines, 14 services | 260 | Left on after an incident in spring |
| Health checks | 10 | Two probes for each pod |
| Errors and warnings | 90 | |
| Everything else | 340 | |

#### Solution

The goal is 600 of 1,500 GB.

1. **Debug lines: 260 GB.** Turn them off. Add a switch that turns debug on for one service and ends by itself after an hour, or they'll be back by summer.
2. **Health checks: 10 GB.** A small part, but free. Drop them at the source, or at the agent by path. Keep failed ones.
3. **"request finished": 380 GB.** The gateway already has a line for the request that came from outside. Keep every line with an error or a slow time, and 10% of the rest. About 1% are errors, so 11% stays: 42 GB. Saved: about **338 GB**.

Sum: 260 + 10 + 338 = **608 GB, or 41%**. The gateway's access log stays complete, so for each request from a customer there's still one line with status, time and trace id.

**What I'd check first.** Does anybody count from these lines? A dashboard that counts "request finished" would drop by nine tenths and look like an outage. Search all dashboards and alerts for it, and give them a metric.

**The order.** Debug first, since it's the largest gain for the smallest risk, then health checks. Sampling last and one service at a time, with the owning team. After each step, look at the last incident again: would these logs have been enough?

**So that it stays.** A graph of GB a day for each team, and a warning when a service doubles within a week.

## Recap

- Size the system for the incident. Log volume rises when everything else breaks.
- Metrics and alerts take a short path of their own, decided inside the cluster and watched from outside.
- Each part keeps the data until the next one confirms it. Position and queue belong on disk.
- Lag is the most important number of the log path. Show it to the people who search.
- Two lanes: errors and tier 1 stay fresh, the rest may wait.
- Logs are limited by volume, metrics by the number of series. Customer ids belong in logs and traces.
- A scrape limit protects the server and takes the whole target down, so warn before it.
- Choose the store by how people search: index every word, or read a small part quickly.
- Writing fewer lines saves money in every design. Shorter retention mostly doesn't.
- Audit data has its own path, and sampling never touches it.
