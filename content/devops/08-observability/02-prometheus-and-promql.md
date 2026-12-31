---
title: "Prometheus and PromQL"
summary: "How scraping works, what rate and histogram_quantile really calculate, how joins match, and why a query that returns nothing is the most dangerous result."
level: advanced
tags: [prometheus, promql, metrics, alerting, histograms]
checked: 2026-12-27
---

## Overview

The parcel service was down for 40 minutes: every copy crashed at start. The alert for "more than 5% errors" never fired. Its rule wasn't broken either:

```text
$ curl -s localhost:9090/api/v1/rules | jq -c '.data.groups[].rules[]
    | {name, state, health}'
{"name":"ParcelsErrorRate","state":"inactive","health":"ok"}
```

Run the alert's query by hand during the outage, and you get an empty list. A dead process sends no numbers. So there were no errors to divide, no requests to divide by, and nothing to compare with 5%. **In Prometheus, missing data gives an empty result: no zero, no error, only silence.**

**Prometheus** is the most common open-source system for metrics. It visits each program every few seconds, reads its current numbers, stores them with a time, and answers questions in its own language, **PromQL**. It also evaluates alert rules.

Interviewers use it to see who has written alerts and who has only looked at dashboards. They ask what `rate` does, why you sum after `rate` and not before, how a percentile comes out of buckets, and what happens to an alert when the data stops.

## How it works under the hood

### Prometheus comes to you

Your program opens an HTTP page, normally `/metrics`, with one line per series:

```text
# TYPE http_requests_total counter
http_requests_total{route="/parcels",method="POST",code="200"} 273
http_requests_total{route="/parcels/{id}",method="GET",code="404"} 21
```

Prometheus requests that page at a fixed interval, often 15 or 30 seconds. This is called a **scrape**, and the thing it visits is a **target**. The way round matters: it **pulls**, your program doesn't push.

- Prometheus knows who should be there. If a target doesn't answer, it writes `up{instance="..."} 0` itself.
- It finds targets through **service discovery**, for example by asking the Kubernetes API for pods.
- Each target gets two labels: `job` (which service) and `instance` (which copy).
- A slow Prometheus can't be flooded by its clients.

```mermaid
flowchart TD
  A["Your services: /metrics"] -->|scraped every 15 s| B["Prometheus: storage and rules"]
  B -->|alerts| C["Alertmanager"]
  C --> D["Phone, chat, ticket"]
  B -->|PromQL| E["Grafana dashboards"]
```

The weak point is short work. A job that runs for five seconds may never be scraped. For those there is the Pushgateway, a small server that holds the last numbers, or a push with OpenTelemetry.

### Counters, gauges, histograms

| Type | Example | Ask it |
| --- | --- | --- |
| Counter: only grows | `http_requests_total` | `rate(...)` |
| Gauge: up and down | `parcels_waiting` | The value, `max`, `avg_over_time` |
| Histogram: counts in buckets | `http_request_duration_seconds` | `histogram_quantile(...)` |

The raw value of a counter is nearly useless, since it depends on when the process started. You always want its speed.

### What rate really does

`rate(x[5m])` takes the samples of the last five minutes, works out how much the counter grew, and divides by the seconds. The result is "per second". Three details come up in interviews.

**Restarts.** A counter falls to zero when the process restarts. `rate` sees that the value went down, treats it as a restart, and counts on from zero. So it must look at **one** series at a time. That's why the order is fixed:

```text
sum(rate(x[2m]))        1.9 per second   correct
rate(sum(x)[2m:15s])   11.8 per second   wrong after one restart
```

Two copies, each with one request a second, and one of them restarted: a test with these series gave these numbers. The true rate is 2. When you sum first, the restart of one copy looks like a restart of everything.

**At least two samples.** With a scrape every minute, `rate(x[1m])` finds one sample in the window and returns nothing. Use a window of at least four scrape intervals, so that one failed scrape does no harm.

**Estimates at the edges.** The samples never lie exactly at the window's ends, so Prometheus extends the line a little. A single event can show as `increase(...) = 1.22`. This surprises people who count orders with it. For exact business numbers, ask the database.

### Percentiles from buckets

A histogram counts how many requests were under each limit. The label is `le`, "less than or equal". `histogram_quantile` finds the bucket in which the 95th percentile falls and assumes that values are spread evenly inside it.

So the answer is an estimate. Here are the real rates of one route:

| Bucket | Requests/s up to this limit |
| --- | --- |
| `le="0.25"` | 7.70 |
| `le="0.5"` | 10.95 |
| `le="1.0"` | 11.67 |
| `le="+Inf"` | 11.72 |

95% of 11.72 is 11.13, which lies between 0.5 and 1.0. The query says 0.627 s. The truth may be 0.51 or 0.95: Prometheus only knows that it's in that bucket.

The better question for a target is often a share, and that one is **exact** if a bucket has the limit you care about: "93.4% of requests were under 500 ms". So place a bucket edge at your target.

> [!NOTE]
> **Native histograms** are the newer kind: one series with many fine buckets that adjust themselves, no `le` label and no limits to choose. They have been stable since version 3.8, but in December 2026 you still switch them on yourself with `scrape_native_histograms: true`.

### Labels decide which series meet

When you divide two metrics, Prometheus pairs series whose labels are **all** equal. Everything without a partner disappears silently. Look at this natural-looking error ratio:

```text
rate(http_requests_total{code="404"}[1m]) / rate(http_requests_total[1m])

{code="404", instance="app:8000", route="/parcels/{id}", ...}  1
```

The answer is 1, so 100% errors. The series with `code="404"` on the left meets the same series on the right and is divided by itself. The real share was 1.4%. Remove the label first, by summing on both sides:

```text
sum(rate(http_requests_total{code=~"4.."}[5m]))
  /
sum(rate(http_requests_total[5m]))
```

To keep a split, write the same `by` on both sides: `sum by (route) (...) / sum by (route) (...)`.

### When a series is missing

An error counter with a `code` label often doesn't exist until the first error. After a stop, a series ends. In both cases expressions return nothing.

| You want | Write |
| --- | --- |
| Zero in place of nothing, for a total | `sum(...) or vector(0)` |
| An alert when a target is down | `up{job="parcels"} == 0` |
| An alert when no copy is up at all | `absent(up{job="parcels"} == 1)` |

The last two differ. If the deployment is deleted, service discovery removes the targets, and `up` itself is gone. `up == 0` is then silent too. `absent` fires when its input is empty.

## In practice

### Rules in a file, tested before they ship

Here is the alert from the overview with its missing partner. `for` means: only fire when it's true for this long.

```yaml
groups:
  - name: parcels
    rules:
      - alert: ParcelsErrorRate
        expr: |
          sum(rate(http_requests_total{job="parcels", code=~"5.."}[5m]))
            /
          sum(rate(http_requests_total{job="parcels"}[5m])) > 0.05
        for: 2m
      - alert: ParcelsNoCopyAnswers
        expr: absent(up{job="parcels"} == 1)
        for: 2m
        labels:
          severity: page
```

Alert rules are code that runs only on your worst day, so test them. `promtool` comes with Prometheus and plays invented data against the rules:

```yaml
rule_files: [parcels.yml]
evaluation_interval: 1m
tests:
  - name: the whole service disappears
    interval: 1m
    input_series:
      - series: 'http_requests_total{job="parcels", code="200"}'
        values: "0+600x20 stale"
      - series: 'up{job="parcels", instance="a"}'
        values: "1x20 0x20"
    alert_rule_test:
      - alertname: ParcelsErrorRate
        eval_time: 30m
        exp_alerts: []                 # the silence we saw
      - alertname: ParcelsNoCopyAnswers
        eval_time: 30m
        exp_alerts:
          - exp_labels: {severity: page}
```

`0+600x20` means "start at 0, add 600, 20 times". `stale` marks the end of a series.

```bash
promtool check rules parcels.yml
promtool test rules parcels_test.yml
```

Run both in the pipeline. This test takes a second and would have found the problem months before the outage.

### The five queries you'll write most

```text
# Requests per second, for each route
sum by (route) (rate(http_requests_total[5m]))

# 95th percentile for each route: keep le
histogram_quantile(0.95,
  sum by (le, route) (rate(http_request_duration_seconds_bucket[5m])))

# Share of requests under 500 ms
sum(rate(http_request_duration_seconds_bucket{le="0.5"}[5m]))
  / sum(rate(http_request_duration_seconds_count[5m]))

# The three busiest routes
topk(3, sum by (route) (rate(http_requests_total[5m])))

# Traffic compared with the same time last week
sum(rate(http_requests_total[5m]))
  / sum(rate(http_requests_total[5m] offset 1w))
```

If you forget `le` in the second one, Prometheus answers with an empty result and a warning: `bucket label "le" is missing`. Dashboards don't always show the warning.

### A join: which version serves how much?

The version is a separate metric whose value is always 1. Multiply by it to borrow its label:

```text
sum by (version) (
  rate(http_requests_total[5m])
    * on (instance) group_left (version)
  app_build_info
)
```

```text
{version="4.2.0"}  44
{version="4.3.0"}  22
```

`on (instance)` says which label must match. `group_left (version)` says that many series on the left may share one on the right, and that they take over its `version`. Without it you get an error: `many-to-one matching must be explicit`. This is how you compare a canary with the old version without a version label on each metric.

### Recording rules

A **recording rule** calculates a query at each interval and saves the result as a new series. Use it for expensive queries that many dashboards or alerts repeat:

```yaml
groups:
  - name: http
    interval: 30s
    rules:
      - record: job_route:http_requests:rate5m
        expr: sum by (job, route) (rate(http_requests_total[5m]))
```

The name follows a habit: labels that are left, then the metric, then the operation. A rule only works from the moment you add it, so it has no history.

### When one server is no longer enough

A single Prometheus is one program with a local disk, and it keeps 15 days by default. It has no cluster mode. Teams grow in steps:

1. **Two identical servers** scrape the same targets. If one dies, the other still alerts. Both send alerts, and Alertmanager removes the duplicates.
2. **Split by team or by cluster**, each with its own server.
3. **Remote write**: each server sends its samples to a central store such as Mimir or Thanos, for long history and questions over all clusters.

Keep the alert rules close to the data, on the local server. An alert that needs three networks and a central store fails together with them.

## Pitfalls and interview traps

> [!TRAP]
> **An alert that can't see an outage.** Each ratio is empty when the service is gone. Pair it with `absent(...)` or `up`, and with a check from outside.

> [!TRAP]
> **`rate(sum(...))`.** Sum hides the restart of a single copy, and the result jumps. Rate first, then sum.

> [!TRAP]
> **A window as short as the scrape interval.** `rate(x[1m])` with a scrape each minute returns nothing in Prometheus 3. Four intervals is a safe start.

> [!TRAP]
> **Averaging percentiles.** `avg` over the p95 of ten copies has no meaning. Sum the buckets by `le`, then calculate once.

> [!TRAP]
> **Dividing series with different labels.** Pairs that don't match disappear without a message, or a series is divided by itself. Sum both sides to the same labels.

> [!TRAP]
> **`rate` on a gauge.** Each fall looks like a restart, so you get a positive number that means nothing. For a gauge use `deriv` or `delta`.

## Interview questions

### Q1. Why does Prometheus pull metrics instead of having applications push them?

Because then Prometheus knows what should exist. It has a list of targets from service discovery, and when one doesn't answer, it records `up` as 0. With push, silence could mean "down", "idle" or "wrong address".

It also keeps the application simple. The program only opens a page with its current numbers and doesn't need to know where the monitoring is. I can open that page with curl to debug it. And if Prometheus is overloaded, it scrapes later, while the applications can't flood it.

The weak side is work that is too short to be scraped, and networks where Prometheus can't reach the target, such as phones or customer sites. For a batch job I use the Pushgateway or push with OpenTelemetry. Prometheus can also receive OpenTelemetry data if I turn that on.

### Q2. What does rate() do, and what happens when a process restarts?

`rate(http_requests_total[5m])` takes the samples of the last five minutes of each series and gives the average growth per second.

When a process restarts, its counter goes back to zero. A counter never falls otherwise, so `rate` treats each fall as a restart and adds the new value on top. I may lose the few events between the last scrape and the crash, but the graph stays right.

This only works for each series separately. So I always write `sum(rate(...))`. If I sum first, one restarted copy makes the total fall a bit, `rate` thinks that the whole total restarted, and I get a huge false peak.

It also explains why I can't use `rate` on a gauge: a queue that gets shorter would look like a restart.

### Q3. An alert on error rate stayed quiet while the service was completely down. Why?

Because there was no data. When all copies are down, nothing exposes the request counters. The numerator and the denominator are both empty, so the division returns an empty result, not zero and not an error. An alert fires for each series in the result, and there is none.

I add a second alert for absence. `up == 0` finds a target that doesn't answer. `absent(up{job="orders"} == 1)` also works when the targets have disappeared from service discovery, for example because someone deleted the deployment.

I'd also have a check from outside that makes a real request every minute, because Prometheus sits inside the same network and may not see a broken DNS record or load balancer.

And I test such rules with `promtool test rules`, with a series that stops in the middle.

### Q4. How does histogram_quantile calculate a p95, and how exact is it?

The application counts requests in buckets, for example under 100 ms, under 250, under 500. The function finds in which bucket the 95th percent falls, and then assumes that the requests are spread evenly inside that bucket.

So the error can be as large as the bucket. If the p95 is between 500 ms and 1 s, the answer may be 630 while the truth is 900. And if it falls above the last limit, I get that last limit, which hides how bad it really is.

I need three things: sum the bucket rates over all copies and keep the `le` label, choose bucket limits near my target, and look at the count, because a p99 of 20 requests is just one request.

For a target I prefer the exact form: the share of requests in the bucket "under 500 ms". Native histograms make the buckets much finer.

### Q5. What is wrong with this alert expression?

```text
rate(http_requests_total{code="500"}[1m])
  / rate(http_requests_total[1m]) > 0.05
```

It divides each series by itself. Prometheus pairs series whose labels are all equal, and `code` is one of the labels. The series with code 500 on the left finds only the series with code 500 on the right, so the result is always 1, and the alert fires as soon as one more error is counted.

There are more problems. It only looks at code 500, and not at 502 or 503. It works per route and per copy, so with little traffic one failure pages someone. The window of one minute is too short if the scrape interval is 30 or 60 seconds. And it's empty when the service is down.

I'd write `sum(rate(...{code=~"5.."}[5m])) / sum(rate(...[5m])) > 0.05`, add a `for` of some minutes, and a separate alert for missing data.

### Q6. What do on and group_left do in a query?

They control how two metrics are joined. By default two series match only if all their labels are equal. `on (instance)` says: compare only this label.

If many series on the left belong to one on the right, I must say so with `group_left`. In the brackets I can name labels that I want to copy from the right side.

The usual case is an information metric. `app_build_info` has the value 1 and a `version` label. If I multiply the request rate by it, `on (instance) group_left (version)`, the numbers don't change, but now I can sum by version. So I can compare the canary with the stable version, and I don't need a version label on every metric.

If the right side has two series for the same instance, the query fails with an error. A common cause is that two scrape jobs visit the same address. Then I add `job` to the `on` list.

### Q7. How do you choose the time window for rate()?

It has a lower and an upper limit. Below, I need at least two samples, and I want to survive one or two failed scrapes. So four times the scrape interval is my minimum: two minutes for a scrape every 30 seconds.

Above, a long window reacts slowly. With `[1h]`, a full outage needs minutes to show, and the graph still looks bad an hour after the fix.

For dashboards I use a window that grows with the zoom level; Grafana has the variable `$__rate_interval` for that. For alerts I pick fixed windows: 5 minutes for fast ones, and for SLO alerts a long and a short window together.

If two people see different peaks for the same service, the cause is often just a different window: a spike of ten seconds is nearly invisible in a five-minute average.

### Q8. When would you use a recording rule?

When the same expensive query runs again and again. A dashboard that is open on ten screens and sums 50,000 series every 30 seconds makes the server slow. A recording rule calculates it once per interval and saves one small series.

The second reason is alerts over long windows, such as an error ratio over six hours or three days. The third is to agree on one definition: everyone uses the same series for "orders success rate".

I watch two things. Labels that I sum away are gone, so I keep the ones that people need for the next question. And I never record a percentile and then average it over services. I record the bucket rates, and calculate the percentile at the end.

A rule starts at the moment I add it. For the past I have to use the original query or backfill the data with `promtool`.

### Q9. How do you make Prometheus highly available?

I run two identical servers that scrape the same targets and evaluate the same rules. They don't talk to each other. Both send their alerts to Alertmanager, which runs as a small cluster and removes duplicates.

Their data is slightly different, because they scrape at different moments, and each has a gap where it was restarted. For alerts that doesn't matter. For dashboards, a layer such as Thanos or Mimir can merge both copies.

For long history I send the samples to such a store with remote write, because the local disk holds 15 days by default and dies with the machine.

And someone must watch the watcher. One rule always fires, and an outside service tells us when that signal stops. I'd say that this matters more than the second server.

> [!SENIOR]
> Put the pair in different zones and keep it independent of what it watches. A Prometheus that runs in the cluster, gets its disk from the cluster and sends alerts through the cluster's DNS is silent in exactly the outage you bought it for.

### Q10. Order counts in Grafana don't match the database. Who is right?

The database. `increase()` gives an estimate. It has samples every 15 or 30 seconds, not at the exact edges of the window, so it extends the line, and one order can show as 1.2. If a series starts at 1 and not at 0, the first order isn't counted at all. And events between the last scrape and a crash are lost.

For monitoring that's fine. I want to know that orders fell by half, not whether it was 5,012 or 5,015.

I improve what I can: create the counter with value 0 at start for each known label, so that the first event is visible. In recent versions there is also the `anchored` modifier, which avoids the extension at the edges.

But for a report, money or a contract, I query the database. I tell the business side that the dashboard shows the trend.

### Q11. Would you alert on `up == 0` for each pod in Kubernetes?

Not as a page. Pods come and go all the time: deployments, scaling, node replacement. One missing pod out of twenty is normal, and Kubernetes will start another one. An alert for it teaches people to ignore alerts.

I look at the share instead: fewer than, say, 80% of the wanted copies are ready for ten minutes. Or simply at the symptom: errors and latency as users see them.

I keep `up` for two uses. As a page when **no** copy of a service answers, with `absent`. And as a ticket when a target can't be scraped for an hour while it's running, because then my monitoring has a hole: a wrong port, a certificate, a network policy.

A database with a single primary is different. There, one instance down is already the symptom.

### Q12. A query over 30 days makes Prometheus slow for everybody. What do you do?

First I protect the server. It has limits for query time, for how many queries run at once, and for how many samples one query may load. The defaults are two minutes, 20 queries and 50 million samples. On a small server I lower them, because one browser tab shouldn't be able to stop alerting.

Then I look at the query. The cost is the number of series times the number of samples, so 30 days over 50,000 series is a lot. I ask whether it needs each copy and each route. Usually a recording rule with five or ten series answers the same question at once, but only from today on.

If people really need long history, it belongs in a store that is built for it, with lower resolution for old data. Then the local Prometheus keeps a few days and has one main job, which is alerting.

I also look at who runs it. If it's a dashboard that refreshes each 10 seconds on a wall screen, the fix takes a minute.

## Problem solving

### Problem 1: Which release is slower?

During a canary, 2 of 12 copies run version 4.3.0. You have the histogram `http_request_duration_seconds` without a version label, and `app_build_info{version=...}` for each instance. Write the query that compares the p95 of both versions. Then say what could make the answer misleading.

#### Solution

Join the bucket rates with the version first, sum by `le` and `version`, then calculate the percentile once:

```text
histogram_quantile(0.95,
  sum by (le, version) (
    rate(http_request_duration_seconds_bucket[10m])
      * on (instance) group_left (version) app_build_info
  )
)
```

What can mislead:

- **Cold start.** New copies have empty caches and new connections. Ignore the first minutes.
- **Different traffic.** If the canary gets another mix of routes, its p95 differs for that reason. Compare one important route, or add `route` to the `by`.
- **Few requests.** With two copies and little traffic, the p95 is only a handful of requests. Also show the count, and wait until it's in the thousands.
- **Missing answers.** A canary that crashes sends no slow requests at all, so its p95 looks great. Compare errors and restarts too.

## Recap

- Prometheus pulls: it knows its targets and writes `up` for each one.
- No data gives an empty result, not zero. An empty result fires no alert.
- `sum(rate(...))`, never `rate(sum(...))`.
- Use a window of at least four scrape intervals.
- `histogram_quantile` is an estimate inside one bucket. The share under a bucket limit is exact.
- Series pair only when labels match. Sum both sides to the same labels before you divide.
- `group_left` borrows a label, for example the version.
- Test rules with `promtool test rules`, with data that stops.
- High availability is two identical servers plus something outside that notices silence.
