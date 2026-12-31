---
title: "OpenTelemetry and Tracing"
summary: "Reading a trace for what is missing, how context crosses services and queues, what the Collector is for, and why tail sampling breaks with two copies."
level: advanced
tags: [opentelemetry, tracing, collector, sampling, spans]
checked: 2026-12-27
---

## Overview

Creating an order normally takes 0.3 seconds. With ten orders at once, some take 1.5. Here is the trace of the slowest one:

```text
orders POST /orders             1536 ms |============================
  orders INSERT                    0 ms |                      =
  orders POST                    307 ms |                      ======
    payments POST /charges       301 ms |                      =====
```

The database step is fast. The payment takes its usual 0.3 seconds. The interesting part is the empty space on the left: for 1.2 seconds, the service did something that no line describes. It waited for a free database connection. The pool has two, and each order keeps one while it calls the payment service.

A **trace** is the recorded path of one request. Each line is a **span**: a named step with a start, an end and a parent. **OpenTelemetry** (short: OTel) is the open standard for creating such data, and logs and metrics too, and for sending it to any tool. Nearly every vendor accepts it, so you can change the tool and keep the code.

Interviewers like tracing because it shows whether you understand a distributed system. They ask how the id gets from one service to the next, why a trace breaks in the middle, what you'd sample, and why there is a separate program called the Collector.

## How it works under the hood

### Reading a trace

Read it in this order:

1. **The longest path.** Follow the child that ends last, from the root down. Only steps on this path make the request slow.
2. **The gaps.** Time inside a span that no child covers. It's your own code, or waiting: for a connection, a lock, a thread, garbage collection.
3. **The staircase.** Many short spans, one after another, such as 60 queries of 4 ms. They could be one query, or run at the same time.
4. **The retries.** The same call two or three times, each ending at the same timeout.

A gap means that a span is missing. Automatic instrumentation knows web frameworks, HTTP clients and database drivers. It doesn't know your pool, so you add that span yourself:

```python
with tracer.start_as_current_span("db.pool.acquire"):
    pool.acquire()
```

The same load again, now with a name on the waiting time:

```text
orders POST /orders             1528 ms |============================
  orders db.pool.acquire        1222 ms |======================
  orders INSERT                    1 ms |                      =
  orders POST                    303 ms |                      ======
    payments POST /charges       301 ms |                      ======
```

A larger pool only moves the limit. The fix is to give the connection back before calling the payment service.

### What a span holds

- **Trace id**: 32 hex characters, the same for all spans of the request.
- **Span id** and **parent id**: 16 characters each. The tree is built from these.
- **Kind**: server, client, producer, consumer or internal.
- **Status**: unset, ok or error.
- **Attributes**: keys and values, such as `http.route` or `order.id`.

**Resource** attributes describe the sender: `service.name`, the version, the pod. `service.name` is the one that you must set. Without it, your spans appear under a name like `unknown_service`.

The attribute names are standardised, and this standard is called the **semantic conventions**. `http.response.status_code` means the same in Go and in Java, so one dashboard works for all services. Old and new names still exist side by side. Python's HTTP instrumentation, for example, sends the old `http.status_code` by default (version 0.67, December 2026) until you set `OTEL_SEMCONV_STABILITY_OPT_IN=http`.

### How context crosses a border

Inside a process, the current span lives in a context that follows the request. At the border it travels in an HTTP header, the W3C standard `traceparent`:

```text
traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01
             |  trace id                         parent span id   flags
             version                             flags 01 = sampled
```

The receiver creates its span with the same trace id and uses the given span id as the parent. That's the whole trick: **no service knows the full trace.** Each one sends its own spans, and the trace store puts them together.

```mermaid
sequenceDiagram
  participant O as Orders
  participant P as Payments
  participant S as Store
  O->>P: traceparent header
  P-->>O: 200
  O->>S: own spans
  P->>S: own spans
```

For a queue, put the same value into the message headers. The consumer can continue the trace or start a new one with a **link** to the old one. Use a link when one worker handles 100 messages in one batch: a span can have only one parent, but many links.

A second header, `baggage`, carries your own keys through all services, such as a tenant name. It goes to every service that you call, including third parties, unless you strip it. So never put anything private into it.

### Starting at the phone

If the app starts the trace, you see the network time too, which servers can't measure. The app creates the ids, sends `traceparent`, and later uploads its own span. OpenTelemetry has libraries for Swift and Android, and some crash tools do the same.

Three rules for phones:

- Send the header only to your **own** domains.
- Don't trust the "sampled" flag from outside. A stranger could set it on each request and fill your store. Decide again at your border.
- Phone clocks are wrong. A span from the phone may seem to end before the server started. Trust durations, not the order between devices.

### Why a Collector stands in the middle

The **Collector** is a separate program that receives telemetry, changes it and sends it on. Your services could send straight to the vendor. Teams put a Collector between for four reasons:

- The services hand over their data quickly and don't wait for a slow vendor.
- Keys for the vendor live in one place, not in 40 services.
- Private data is removed in one place.
- Changing or adding a tool is a change of configuration.

A usual shape is an **agent** on every node, close to the applications, and a small group of **gateway** Collectors behind them for sampling and export.

### Head or tail: when do you decide?

Keeping every trace is expensive. There are two moments to choose.

| | Head sampling | Tail sampling |
| --- | --- | --- |
| Decides | At the first span | When the trace is complete |
| Knows | Nothing about the result | Errors and duration |
| Costs | Almost nothing | Memory for all open traces |
| Where | In the SDK | In the Collector |

With head sampling at 5%, you lose 95% of the failures too. Tail sampling keeps all of them. Its price: every span has to be created, sent and held in memory, for example for 10 seconds.

It also has one hard condition: **all spans of a trace must reach the same Collector.** A test shows what happens otherwise. A thousand traces, ten with an error in the payment service, rule "keep errors, slow ones and 5% of the rest":

| Setup | Error traces kept | Of these complete |
| --- | --- | --- |
| One Collector | 10 | 10 |
| Two, each gets one service's spans | 10 | 1 |
| Two, with a layer that routes by trace id | 10 | 10 |

In the second case, one Collector saw an error and kept its half. The other saw two healthy spans and threw them away. In the tool you get a payment error without the order that caused it.

## In practice

### Instrument without changing code

For Java, Python, Node.js and .NET there are agents that add spans at start. The program in the overview has no OTel code for its HTTP and database spans. It was started like this:

```bash
export OTEL_SERVICE_NAME=orders
export OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
export OTEL_RESOURCE_ATTRIBUTES=service.version=4.3.0
opentelemetry-instrument python shop.py
```

**OTLP** is OpenTelemetry's own protocol. Port 4317 is for gRPC and 4318 for HTTP. Mixing them up is the most common reason why nothing arrives.

Start with the automatic spans, then add a few of your own at the places that only you know: waiting for a pool, a price calculation, a call through an unusual library. Ten good spans tell more than 300 tiny ones.

### Send one span by hand

OTLP is just data, so you can test the path with `curl`, without any SDK. This is useful when someone says "tracing doesn't work" and nobody knows which part:

```bash
NOW=$(date +%s)
curl -s http://localhost:4318/v1/traces \
  -H 'Content-Type: application/json' -d @- <<EOF
{"resourceSpans": [{
  "resource": {"attributes": [
    {"key": "service.name", "value": {"stringValue": "test"}}]},
  "scopeSpans": [{"spans": [{
    "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
    "spanId": "00f067aa0ba902b7", "name": "hello", "kind": 1,
    "startTimeUnixNano": "${NOW}000000000",
    "endTimeUnixNano": "${NOW}412000000"}]}]}]}
EOF
```

The answer `{"partialSuccess":{}}` means that the Collector took it. If this span shows up in your tool and your service's spans don't, the problem is in the service.

### A Collector that samples

A configuration has receivers, processors and exporters, and `service` connects them. This one keeps errors, slow traces and 5% of the rest:

```yaml
receivers:
  otlp:
    protocols:
      grpc:
        endpoint: 0.0.0.0:4317
processors:
  memory_limiter:
    check_interval: 1s
    limit_percentage: 75
    spike_limit_percentage: 15
  tail_sampling:
    decision_wait: 10s
    policies:
      - name: errors
        type: status_code
        status_code: {status_codes: [ERROR]}
      - name: slow
        type: latency
        latency: {threshold_ms: 1000}
      - name: some-of-the-rest
        type: probabilistic
        probabilistic: {sampling_percentage: 5}
```

The second half sends the result on:

```yaml
exporters:
  otlp_grpc:
    endpoint: traces.example.com:4317
    sending_queue:
      batch:
        flush_timeout: 1s
service:
  pipelines:
    traces:
      receivers: [otlp]
      processors: [memory_limiter, tail_sampling]
      exporters: [otlp_grpc]
```

`memory_limiter` comes first: it refuses new data before the process is killed. Batching sits in the exporter's queue. Older examples use a `batch` processor, which has been deprecated since November 2026. They also call this exporter `otlp`, and the next one `loadbalancing`. In December 2026 those names still work, with a warning in the log. An older Collector may know only the old ones.

### Two layers for more than one Collector

Put a second, simple Collector in front. It holds no state and sends each trace id always to the same gateway:

```yaml
exporters:
  load_balancing:
    routing_key: traceID
    protocol:
      otlp:
        tls:
          insecure: true          # only inside a trusted network
    resolver:
      dns:
        hostname: otel-gateway-headless.observability
```

A normal load balancer can't do this, since it knows nothing about trace ids. In Kubernetes, the name must belong to a **headless** service, which returns the address of every pod.

### Remove what must not leave

```yaml
processors:
  filter/health:
    error_mode: ignore
    traces:
      span:
        - 'attributes["url.path"] == "/healthz"'
  attributes/private:
    actions:
      - key: user.email
        action: delete
```

Add both names to the pipeline's `processors`, or they do nothing. And check which names your services really send: a Python service with the old conventions sends `http.target`, so this filter would let its health checks through.

This is the safety net. The first rule is still not to record it. SQL text is a common leak: the statement should contain placeholders, not the customer's name.

## Pitfalls and interview traps

> [!TRAP]
> **Looking only at the longest bar.** The time may be in a gap, where nothing is recorded. A gap means waiting or own code, and it needs a span of its own.

> [!TRAP]
> **Tail sampling behind a normal load balancer.** Each Collector sees a part of the trace and decides alone. You get error traces without their beginning.

> [!TRAP]
> **Counting from sampled traces.** Request rates and error rates made from traces after sampling are wrong. Calculate them before the sampling step, or from metrics.

> [!TRAP]
> **Trace context sent to everybody.** `traceparent` and `baggage` go to third parties if you instrument the HTTP client for all hosts. Limit it to your own services.

> [!TRAP]
> **A span for every function.** Hundreds of spans per request cost money and hide the three that matter. Loops need one span with a count.

## Interview questions

### Q1. What is a trace, and how is it built from spans?

A trace is the path of one request through all services. It consists of spans. A span is one step with a name, a start, an end and attributes, for example "POST /orders" or one database query.

Every span has the trace id, its own id, and the id of its parent. The first span has no parent and is called the root. Each service sends only its own spans to the store, at its own time. The store sorts them by trace id and builds the tree from the parent ids.

So no service ever knows the whole trace. That's why a missing service gives a hole and not an error, and why spans can arrive late or in the wrong order.

I use traces to find where the time goes in one request, which neither a metric nor a single log line can tell me.

### Q2. How does a trace continue from one service to the next?

Through a header. When service A calls B, the instrumented HTTP client adds `traceparent`, a W3C standard. It has the trace id, the id of A's current span, and a flag that says if the trace is being recorded. B reads it, creates its own span with the same trace id, and uses A's span as the parent.

Inside a service, the current span is in a context that follows the request: a context variable in Python, a parameter in Go, thread-local storage in Java.

If the trace breaks, I look at the borders: an HTTP client without instrumentation, a proxy that removes unknown headers, work handed to another thread without the context, or a queue. In a queue I put the same value into the message headers and read it in the consumer.

### Q3. What is the OpenTelemetry Collector, and why not send data directly to the vendor?

It's a separate program that receives traces, metrics and logs, processes them and sends them on.

Direct sending works, and for a small system I'd start with it. The Collector pays off with more services. They hand over their data to something close and fast, so a slow vendor doesn't fill their memory. The vendor's key is in one place. Removing private data and sampling happen in one place. And I can send to two tools during a migration without touching any service.

The price is one more system to run. It needs memory limits, more than one copy, and its own monitoring: how much it receives, sends and drops. If it's down, we lose telemetry, but the services must continue as usual. I'd test exactly that.

### Q4. What is the difference between head and tail sampling?

Head sampling decides at the start of a request, usually at random, and the decision travels with the header. So all services agree. It's cheap: the other spans are never created. But at that moment nobody knows if the request will fail, so at 5% I lose 95% of the errors.

Tail sampling waits until the trace is complete and then decides by the result: keep all errors, all slow ones and a few percent of the rest. It costs more, because every span is created, sent, and held in memory for some seconds. And all spans of a trace must arrive at the same Collector.

I start with head sampling at a rate we can pay. I move to tail sampling when we miss traces that we needed in an incident. At very high traffic I combine them: head keeps 20%, and tail chooses from those.

### Q5. In the tool, one request appears as two separate traces. How do you find the cause?

The trace id was lost at a border, so I look at the first span of the second trace. Its service received a request without a usable `traceparent`, or it ignored it.

I log the incoming headers of one test request, or call the service directly with `curl` and a header that I made up. If my trace id appears, the receiver is fine and the sender is the problem.

Typical causes on the sender's side: a client library that isn't instrumented, a call made in a background thread without the context, or a queue. Between them: a proxy or gateway that starts its own trace or drops the header. Or both use different formats, for example old B3 headers on one side and W3C on the other. The SDKs can read and write several formats during a move.

Then I add a test that sends one request through all services and checks that there is one trace id.

### Q6. A request took 1.5 seconds, but all child spans together take 0.3. Where is the rest?

In something that has no span. The parent span covers it, so the time was spent inside this service: its own code, or waiting.

I look at where the gap is. Before the first database span, I suspect the wait for a connection from the pool. Between two calls, it's calculation or converting large data. If all requests at that time have gaps, it may be the CPU limit of the container, a garbage collection, or a blocked event loop.

Then I check the metrics of that minute: connections in use and waiting, throttled CPU, pauses. The position in the trace plus one of these usually settles it.

I add a span around the suspicious step, so that the next person sees it at once. Waiting for a pool is worth a span in every service.

### Q7. What is wrong with this Collector setup?

```text
Services -> load balancer (round robin) -> 3 Collectors
each Collector: tail_sampling, keep errors and 5% of the rest
```

The spans of one trace are spread over three Collectors. Each one decides with the part that it has. The one that sees the failing span keeps its part. The other two see only healthy spans and drop theirs in most cases. So the traces that I care about most are incomplete, often without the root span.

I need two layers. The first receives everything, holds no state, and forwards by trace id, so that all spans of a trace reach the same second-layer Collector. That one samples.

When the number of second-layer Collectors changes, some traces are split for a short time, because the assignment changes. So I don't autoscale that layer aggressively. I also watch its memory: it holds all traffic of the waiting time, not only what we keep.

### Q8. How would you trace work that goes through a message queue?

The producer writes the trace context into the message headers when it sends. The consumer reads it.

Then there are two choices. If one message is one unit of work and it's handled soon, the consumer's span becomes a child of the producer's span. I see one trace from the tap to the receipt.

If a consumer takes 100 messages at once, or a message waits for hours, I start a new trace and add **links** to the original ones. A trace that is open for six hours is hard to read and breaks tail sampling, which waits only some seconds.

I also record the age of the message when it's picked up. In a queue the waiting is often the longest part, and it's in no span.

For a process over days I rely on the order id in the attributes, not on the trace id.

### Q9. How do you introduce tracing in 40 services without stopping feature work?

I don't ask 40 teams to add code. I start with automatic instrumentation, switched on by the platform: an agent for each language, the settings as environment variables, and a Collector that we run.

I take one important path first, such as checkout, with its five or six services. When the first incident is solved faster because of it, the other teams ask for it.

I fix three things centrally from the start: service names, `traceparent` as the only header, and the sampling rate. Changing names later breaks all dashboards.

I measure the overhead on one service under load before I roll out further, and I say the number. And I make sure that it can be turned off with one setting.

After that, teams add their own spans where they need them. I'd count success in incidents where a trace pointed at the right service, not in services instrumented.

### Q10. Which security and privacy problems can tracing cause?

Traces copy pieces of requests to another system, often to another company. URLs with tokens, SQL with real names, headers with keys and user emails can all be in attributes.

So I record chosen attributes, not whole headers or bodies. SQL is recorded with placeholders. The Collector deletes known keys as a second barrier.

Then there is what goes out. `baggage` and `traceparent` can travel to third parties. I send them only to our own hosts.

And there is what comes in. A caller from the internet can set the trace id and the sampled flag. At the public border I make my own sampling decision, so that nobody can fill our storage. I also don't use a trace id as proof of anything. It's an identifier, not a secret and not a permission.

Finally, access: traces are readable by many engineers, so they get an end date like logs.

### Q11. Why use OpenTelemetry rather than the vendor's own agent?

For the freedom to change. Instrumentation is spread over all services, so it's the most expensive part to replace. With OpenTelemetry, that part is a standard, and the vendor is a setting in the Collector. That also helps when the contract is renewed.

The second reason is shared names. Attributes mean the same in each language, and libraries can come with their own spans.

Vendor agents have advantages. They are often easier to install, and have features such as code profiling that may be further along than the open version. Support is one phone call.

So for a small team with one language and one tool, the vendor's agent is fine. For many teams and languages, I choose OpenTelemetry and a vendor that accepts its data without extra cost. I'd check that last point in the price list: some count OTel data as "custom" and charge more.

### Q12. Tracing is on, and the service's latency went up. What do you check?

First whether it's really tracing. I turn it off on one copy and compare the two under the same traffic.

Then I look at how spans are exported. If each span is sent during the request, users wait for it. The export must run in the background, in batches, with a queue that drops spans when it's full. Dropping telemetry is right; blocking a customer isn't.

Next, the number of spans. A loop that creates a span for each of 2,000 rows costs time and memory. I replace it with one span and a count.

Then the large attributes: whole SQL results or bodies that are turned into text for each request.

If the overhead is still too large, head sampling helps, because spans that aren't recorded are nearly free. I'd agree with the team on a budget, for example at most 1 or 2% more CPU, and measure it in the load test.

## Problem solving

### Problem 1: How much memory does tail sampling need?

You have 2,000 requests a second, 15 spans per trace and about 1 KB per span in memory. You want to wait 30 seconds before you decide, with four gateway Collectors. How much memory does each need, and what would you change first if it's too much?

#### Solution

The Collectors hold everything that arrives during the waiting time, whatever is kept later:

```text
2,000 traces/s x 15 spans x 1 KB = 30 MB/s
30 MB/s x 30 s                   = 900 MB in total
900 MB / 4 Collectors            = 225 MB each, for the spans only
```

Plan at least twice that. Objects need more memory than their raw size, and traffic has peaks. When one of four Collectors fails, the other three take over its share. So 1 GB for each is a sensible start, with the memory limiter below it.

Also check the number of traces: 2,000 x 30 / 4 = 15,000 per Collector. The processor's `num_traces` setting (50,000 by default) must be above this, or old traces are pushed out before a decision.

If it's too much, first shorten the wait. Most requests end within a second or two, so 10 seconds is often enough and costs a third. It must be longer than your slowest normal request, including timeouts and retries. Next, drop spans that nobody reads. Last, let head sampling halve the traffic.

## Recap

- A trace is a tree of spans, put together by the store. No service knows it all.
- Read the longest path, then the gaps, then staircases and retries.
- Context crosses services in `traceparent`, and queues in message headers.
- Automatic instrumentation first, then a few own spans, such as waiting for a pool.
- The Collector decouples services from the vendor and removes private data.
- Head sampling is cheap and blind. Tail sampling sees errors and needs memory.
- All spans of one trace must reach the same tail-sampling Collector: two layers.
- Count from metrics or before sampling, never after.
- Export in the background, and drop spans rather than slow down users.
