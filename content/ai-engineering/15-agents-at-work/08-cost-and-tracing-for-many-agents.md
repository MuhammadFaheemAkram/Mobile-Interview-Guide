---
title: Cost and Tracing for Many Agents
summary: "When agents call agents: one task followed through queues and tools, tokens counted once, the bill split by who asked, cost per finished task with people included, and traces that keep the bad runs."
level: senior
tags: [ai, agents, cost, tracing, opentelemetry, observability]
checked: 2026-12-31
---

## Overview

At an insurer, three agents share one model budget. The bill arrives, split by key, and each agent has its own key:

```text
document-reader   $5,200   78%
claims-agent      $1,200   18%
sales-agent         $300    4%
```

The documents team gets a message: "Your agent uses three quarters of the budget. Cut its cost by half." But they process only 500 documents of their own a month. Somebody adds one field to the report, the team whose task it was:

```text
claims            $5,600   84%
sales               $900   13%
documents           $200    3%
```

It's the same money. The claims agent sends every file to the document reader, all pages, for each claim. The first table says **where** the money was spent. The second says **why**, and only the second can start the right conversation.

With one agent, the Cost Control and Observability topics give you what you need. With forty, work crosses agents, queues, tools and teams, and the reason gets lost at each border. This page is about carrying it along. Interviewers ask: "One task cost $38 last night and touched four agents. How do you find out what happened?"

## How it works under the hood

### Three ids, three questions

People say "the id" and mean different things. Keep them apart:

| Id | What it names | Lives for | Question |
| --- | --- | --- | --- |
| Task id | The business case, such as claim C-2291 | Days or weeks | What did this case cost? |
| Run id | One attempt by one agent | Minutes to hours | Which attempt failed? |
| Trace id | One connected timing picture | Seconds to minutes | Where did the time go? |

A task has many runs, and a run can have several traces. The task id is the one that teams forget, because no library creates it. It must come from the business: the claim, the order, the ticket.

Three facts travel with it: the **team that asked first**, the environment, and whether it's a test. Set them once, where the work enters. No agent on the way may change them.

```mermaid
flowchart TD
  A["App: task C-2291, team claims"] --> B["claims-agent"]
  B -->|message in a queue| C["document-reader"]
  C -->|MCP call| D["archive server"]
  B --> E["Ledger: one row per paid call"]
  C --> E
  D --> E
```

### How the facts cross a border

A **trace** is a tree of timed steps, and each step is a **span**. The W3C standard sends the position in the tree as a short text, `traceparent`, normally in an HTTP header. A second header, `baggage`, carries your own small facts.

| Border | What you do |
| --- | --- |
| Direct call, answer in seconds | Same trace, the library sends the headers |
| Queue, retry, work hours later | Put the headers into the message, start a **new** trace, link it to the old one |
| MCP tool | Trace context goes into `params._meta`, so it also works without HTTP |
| Another company | Send a reference of your own, no baggage |

Why a new trace behind a queue? A span is normally sent when it ends. So in a job of two days, the top span is missing for two days, and a rule that decides which traces to keep has decided long before. A **link** says "this was caused by that", without pretending that both are one request.

Baggage needs care. It's sent on automatically, also to services you don't own, and it has no protection against changes. OpenTelemetry's own documentation says to keep secrets out of it and never to use it for access decisions. So: ids only, no customer names, and remove it before a call leaves the company.

MCP is easy to forget here. In December 2026, the official Python client writes trace context **and** baggage into `_meta` for every server it calls, a stranger's too, and the baggage even when tracing isn't set up. The TypeScript one does it once you switch tracing on. Clear the baggage around such calls, and look at one real message.

### Count each token once

Two mistakes are common in such reports.

**The same tokens on two levels.** Some libraries write token counts on the span of the model call *and* a total on the agent's span above it. Whoever adds up all spans pays twice on paper. With a supervisor and a sub-agent, the lowest call is counted three times. Add up model calls only (and other paid operations, such as embeddings).

**The same word with two meanings.** In OpenTelemetry's AI names, `gen_ai.usage.input_tokens` includes the tokens read from the cache. In the Claude API, `usage.input_tokens` doesn't. Mix both in one column, and the cached part is either missing or charged at full price.

These AI names are still marked "Development" in December 2026, and libraries differ. Keep the translation in one place.

### Two stores: a ledger and traces

- The **ledger** is a table with one row per paid call: task, run, team that asked, agent, version, model, tokens by kind, price, result. It's complete, small and kept for a year. All money numbers come from here.
- **Traces** are large and explain single cases. You keep a selection for some weeks.

If all model calls pass through a gateway, write the ledger there, because an agent can't forget it. The Design an LLM Gateway topic builds one. Add what isn't a model call: paid searches, sandbox time, messages. Save the price that was valid at the time of the call, or last year's report changes with every price list.

Then compare the ledger with the provider's bill once a day. Such reports show keys, projects and models, and never your customer or your task. They also arrive late: Claude's can lag by up to 24 hours, and OpenAI's cost report has one-day steps. So they are a check on your numbers, and never a brake.

### Who pays for a shared agent?

| Rule | Effect |
| --- | --- |
| The owner of the agent pays | Good agents get punished for being useful |
| The team that asked pays | The cost lands where the decision was made |
| Nobody pays, central budget | Fine for the first months, then nobody cares |

The second rule is usually right, with one addition: the owner is responsible for the **price per call**, the asking team for the **number of calls**. Then both have a lever. The document team makes a page cheaper, and the claims team stops sending 60 pages when 4 would do.

Start by only showing the numbers. Charge teams for real later, when they have stopped finding errors in the report. Keep a visible line "unknown" and make it shrink.

### Limits that go down the chain

A limit per agent doesn't protect a task that passes through five agents. So the task gets an **allowance**, and each agent passes a part of it on. The document reader learns: "this request may cost at most $1.50". It returns what it has when the money ends, and says so. Take the part away from the giver at the moment of sharing, or two parallel agents spend the same dollar. And give it an end time, so the part of a crashed agent comes back.

The number in the message is information for the agent. The one in the gateway is the limit.

Retries need the same thinking. Suppose three layers each try three times: the claims agent, the document reader and the model client. In the worst case, one request becomes 3 x 3 x 3 = 27 model calls. Let one layer retry, normally the lowest one, and let the others report the error.

### Keep the bad runs, all of them

You can't keep everything, so you decide **after** a trace is finished: errors, very slow and very expensive ones stay. This is tail sampling, and the Observability topic explains the idea. With many agents it gets three complications:

- **All spans of a trace must meet in one place.** With more than one copy of OpenTelemetry's Collector, a first layer sends each trace to one copy, and a second layer decides.
- **Someone has to wait.** The default in that component is 30 seconds from the first span. An agent's run of ten minutes needs more memory and a longer wait, or shorter traces.
- **A task has several traces.** Each is judged alone. The document reader's trace looks fine and is thrown away, and an hour later the claim fails.

For the last one, no setting helps completely. Choose the normal sample by the **task id**, so all its traces share one fate. The Collector's percentage rule works with the trace id, so calculate the choice where the task enters, and carry it along as a mark on every span. And keep the steps of each run in your own database, so a failed task can be read without a trace.

> [!NOTE]
> **Coming from mobile or backend:** think of a parcel with one tracking number, handled by four companies. The customer only cares whether the number is still on the box after each handover.

## Code examples

### Facts that survive a queue

This uses the real OpenTelemetry library. The queue is a list. First the part that copies known facts onto every span:

```python
from opentelemetry import baggage, context, propagate, trace
from opentelemetry.sdk.trace import SpanProcessor, TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import (
    InMemorySpanExporter)

CARRY = ("acme.task.id", "acme.origin.team")

class CopyFacts(SpanProcessor):
    def on_start(self, span, parent_context=None):
        for key in CARRY:                        # only the keys we know
            if value := baggage.get_baggage(key, parent_context):
                span.set_attribute(key, value)

memory = InMemorySpanExporter()
provider = TracerProvider()
provider.add_span_processor(CopyFacts())
provider.add_span_processor(SimpleSpanProcessor(memory))
tracer = provider.get_tracer("fleet")
queue = []
```

Now the sender. It sets the facts once and puts them into the message:

```python
def claims_agent(task_id: str) -> None:
    ctx = baggage.set_baggage("acme.task.id", task_id)
    ctx = baggage.set_baggage("acme.origin.team", "claims", ctx)
    token = context.attach(ctx)
    try:
        with tracer.start_as_current_span("invoke_agent claims-agent"):
            headers = {}
            propagate.inject(headers)            # traceparent and baggage
            queue.append({"headers": headers, "body": "read the claim file"})
    finally:
        context.detach(token)

claims_agent("C-2291")
print(sorted(queue[0]["headers"]))               # -> ['baggage', 'traceparent']
```

The worker takes the facts, starts its own trace, and links it to the cause:

```python
def document_worker(message: dict) -> None:
    sent = propagate.extract(message["headers"])
    cause = trace.get_current_span(sent).get_span_context()
    fresh = trace.set_span_in_context(trace.INVALID_SPAN, sent)
    token = context.attach(fresh)                # keeps the facts, drops the parent
    try:
        with tracer.start_as_current_span("invoke_agent document-reader",
                                          links=[trace.Link(cause)]):
            with tracer.start_as_current_span("chat small-model"):
                pass                             # the model call
    finally:
        context.detach(token)

document_worker(queue.pop())
number = {}
for s in sorted(memory.get_finished_spans(), key=lambda s: s.start_time):
    n = number.setdefault(s.context.trace_id, len(number) + 1)
    cause = [number[link.context.trace_id] for link in s.links]
    print(f"trace {n}  {s.name:<29} {s.attributes['acme.task.id']}  "
          f"{s.attributes['acme.origin.team']}", *[f"caused by {c}" for c in cause])
```

```text
trace 1  invoke_agent claims-agent     C-2291  claims
trace 2  invoke_agent document-reader  C-2291  claims caused by 1
trace 2  chat small-model              C-2291  claims
```

Two traces, one task. The model call at the bottom knows that it works for the claims team, although no function passed that on by hand. `acme.` stands for your own prefix: the standard has no names for team, task or price that I would rely on today.

### Cost per finished task, with people

The number that decides whether an agent is worth it has three parts: the money for all agents, the money for tasks that failed, and the time of the people who check and repair. Here is a small ledger with the month from the opening. A finished task needs two minutes of checking. A failed one takes a person twelve.

```python
import sqlite3

db = sqlite3.connect(":memory:")
db.executescript("""
create table tasks (id integer primary key, team text, finished int, minutes int);
create table calls (task_id int, agent text, usd real);""")
MONTH = [   # team, tasks, share finished, cost per task for each agent
    ("claims", 4000, 0.85, {"claims-agent": 0.30, "document-reader": 1.10}),
    ("sales", 1500, 0.90, {"sales-agent": 0.20, "document-reader": 0.40}),
    ("documents", 500, 0.98, {"document-reader": 0.40})]
task = 0
for team, count, share, agents in MONTH:
    for i in range(count):
        task += 1
        ok = i < count * share
        db.execute("insert into tasks values (?, ?, ?, ?)",
                   (task, team, ok, 2 if ok else 12))
        db.executemany("insert into calls values (?, ?, ?)",
                       [(task, agent, usd) for agent, usd in agents.items()])
```

Suppose an hour of work costs $40:

```python
print("team        agents only   with people")
for team, plain, full in db.execute("""
        with spent as (select task_id, sum(usd) as usd from calls group by 1)
        select team, sum(usd) / count(*),
               (sum(usd) + sum(minutes) * 40.0 / 60) / sum(finished)
        from tasks join spent on task_id = id group by 1 order by 3 desc"""):
    print(f"{team:<14} ${plain:.2f}        ${full:.2f}")
```

```text
team        agents only   with people
claims         $1.40        $4.39
sales          $0.60        $2.89
documents      $0.40        $1.90
```

In the claims team, people cost more than all models together. Now look again at the message to the documents team. Halving the cost of its agent saves $2,600. If the cheaper agent makes 400 more claims fail, that's 4,000 more minutes of work, about $2,670. The model bill looks better, and the insurer has lost money.

## What to look at each week

### Versions, or you can't explain a change

Your agent can get worse without a release of its own, because the agent behind it had one. So each row in the ledger and each run's top span carries the agent's version, and a version means everything together: prompt, model, tools, settings. Record the version of the agent that **answered** too, as it reports it. OpenTelemetry has the name `gen_ai.agent.version` for that. In December 2026 its list for a call to a remote agent contains it, and the list for an agent in your own process doesn't, so add it there yourself. Then "since when?" and "after whose change?" are one query each.

### Alerts on behaviour

An agent can waste money without a single error. These signals show it:

| Signal | Often means |
| --- | --- |
| Calls per task, 95th percentile, doubled | A tool answers less clearly, the agent tries again |
| Same tool, same arguments, third time in a run | A loop |
| One task id with more than six agents or runs | Agents pass work around |
| Share of finished tasks falls after a release | Go back, then search |
| An agent is called half as often as last Tuesday | The caller broke, and nobody complains |

Compare each agent with its own past.

### Thirty minutes a week

One person per team, always the same order: the three tasks that cost most, the three agents whose cost per finished task changed most, the "unknown" line, and five random traces of normal runs. End with at most two decisions and a name behind each. Agents that nobody called for a month get switched off.

## Pitfalls and interview traps

> [!TRAP]
> **"We have one key per agent, so we know who spends."** You know which agent spent. For a shared agent, the reason lies with the caller. Carry the task and the asking team along, or the wrong team gets the savings target.

> [!TRAP]
> **Adding up tokens over all spans.** Agent spans may already contain the totals of the calls below them. Count model calls only, and compare the sum with the provider's bill once before you show it to anyone.

> [!TRAP]
> **Putting customer data into baggage.** It's sent with every outgoing call, also to a partner's API. Use ids that mean nothing outside.

> [!SENIOR]
> A daily cost report can't stop anything: it arrives when the money is gone. Say clearly which part **explains** (report, traces, review) and which part **stops** (allowance per task, limit in the gateway, off switch).

## Interview questions

### Q1. Task id, run id, trace id: why do you need all three?

They live for different times. The task id is the business case and can live for weeks. A run is one attempt by one agent. A trace is a technical timing picture, usually for minutes.

An example: a claim is processed, fails, is retried in the evening and needs an approval the next day. That's one task, three runs and perhaps five traces.

I use the task id for money and for support, the run id for retries and idempotency, and the trace id for "where did the time go". I put the first two on every span as attributes, so any trace leads to its siblings.

### Q2. An agent puts work into a queue. How do you keep the trace connected?

I write the trace context into the message headers, together with the task id and the team. The worker reads it.

Then I decide by time. If the worker answers in seconds and somebody is waiting, it can continue the same trace. If the work may start hours later, or is retried, I start a new trace and add a link to the old one. Very long traces are hard to use: the waiting time hides everything else, unfinished spans aren't visible yet, and a sampling rule at the end won't wait for hours.

The link is for people who read traces. Reports join by task id in the ledger, which works even if half of the traces weren't kept.

### Q3. How does a trace continue inside an MCP server?

MCP messages don't always travel over HTTP. A local server talks over standard input and output, and there are no headers. So the trace context goes into the message itself: the client puts `traceparent` into `params._meta`, and the server uses it as the parent of its own span.

Libraries differ: at the end of 2026, the official Python client does it by itself, and the TypeScript one when it's switched on. So I look at a real message. I also look for baggage, because it travels in the same place without being asked for. Then I ask who owns the server. Our own servers get the connected picture. A server from another company gets at most a reference that means nothing to outsiders, and no baggage.

On the server I never use incoming values for access decisions. They're labels for reading, and the caller could have written anything.

### Q4. Your cost dashboard shows twice as much as the provider's invoice. What is your first suspicion?

Double counting. Many libraries write tokens on the model call and a total on the agent's span above it. If the query adds up all spans, the same tokens appear twice, and with nested agents three times. I filter for model calls and look again.

If it's still wrong, I check the cache. In OpenTelemetry's names, input tokens include cached ones. In Claude's own API they don't. One wrong assumption prices cheap cached tokens like new ones.

Then I look at the edges: time zones of the day, test traffic, an old price table, batch work at half price.

Afterwards the comparison stays as a daily job. A difference of more than a few percent is a bug in our counting, or a key that somebody uses outside our system.

### Q5. Ten teams use one shared agent. Who should pay for it?

The team that asked, in most cases. If the owner pays, a useful agent becomes a problem for the team that built it, and they'll start to refuse requests. If a central budget pays, nobody thinks about the number of calls.

I split the responsibility. The owner is measured on the price and quality per request. The asking team decides how many requests it sends and how large they are.

I start with showing numbers and don't charge anyone for a quarter. Costs without a known origin stay visible as their own line.

### Q6. How do you calculate the cost of a task that three agents worked on?

I add up everything that carries its task id: model calls of all three agents, paid tools, sandbox time, and the attempts that failed. Then the time of people who checked or repaired the result, at a normal hourly price. I divide the sum over all tasks by the number of tasks that were really finished.

The last word is important. Each agent can report 95% success. If the three depend on each other and fail independently, about 86% of the tasks come through. So I measure "finished" at the end of the business process, for example a claim that nobody had to reopen within a week.

Usually the people's part is the largest. That changes the advice: a more expensive model that saves one check in five can be the cheaper choice.

### Q7. What is wrong with this code?

```python
def call_partner(claim):
    ctx = baggage.set_baggage("customer.email", claim.email)
    ctx = baggage.set_baggage("claim.amount", str(claim.amount), ctx)
    headers = {}
    propagate.inject(headers, context=ctx)
    return http.post("https://api.partner.example/check", headers=headers)

monthly_cost = sum(t.cost for t in kept_traces) * 20      # we keep 5 percent
```

The first part sends a customer's email address and the claim amount to another company. For an outside call I'd send a random reference that I can look up later.

The last line is wrong in another way. If we keep all errors and expensive runs, the kept 5% are far from average, and multiplying gives a number that is much too high. Even a pure random sample is unstable when a few runs cost a hundred times the normal amount.

Money comes from a table with one row for every paid call.

### Q8. You must reduce trace storage by 90% and still explain every bad run. How?

I split the jobs. A small row for every run and every paid call stays complete: task, version, result, tokens, cost, reason for the end. That already answers most questions and costs little.

For traces I decide at the end. Errors, refused actions, the slowest and the most expensive percent stay. Normal ones are kept by a rule on the task id, so I have either all traces of a task or none. If every service makes its own random choice, I end up with pieces of many tasks and hardly a complete one.

One gap remains: the first agent's trace is thrown away as normal, and the task fails tomorrow. For that, each agent stores its steps in its own database for a few weeks. No sampling rule can see the future.

### Q9. How do you stop one task from spending far too much across several agents?

With an allowance that travels with the task. At the entrance I set, for example, two dollars. When the first agent calls the second, it passes on a part, and the second can't spend more. What's left goes back. The gateway knows the task id and refuses calls above the total, so an agent with a bug can't ignore it.

I also count how often work was passed on and stop at a small number. And only one layer retries. Three layers with three attempts each can turn one request into 27.

When the allowance is empty, the agent returns what it has and says that it's incomplete. The task goes to a person with that.

### Q10. (Senior) One task cost $38 last night. Normal is $1.40, and it touched four agents. Walk me through it.

I open the ledger with the task id and sort its rows by time. That shows in a minute whether it was one huge call or hundreds of small ones, and which agent made them.

Suppose it's 32 calls by the document reader, at about $1.10 each, for the same file. Now I open one trace, from the first repeated call. The reader returned "page 14 not readable", the claims agent treated it as temporary and asked again, each time with the whole file.

Then two questions. Why did nothing stop it? There was a limit per run, and each request was a new run, so I add the allowance per task. And how many others? I search for tasks with more than ten runs of the same agent.

The repair is in the contract between both agents: "not readable" must be a final answer. The test case is that file.

### Q11. (Senior) A company has forty agents and no idea what they cost. What do you do in the first month?

Week one: get truth without code. One key or project per agent and environment, so the provider's report shows a cost per agent. Anything on an old shared key becomes the "unknown" line.

Week two: agree on the task id and the asking team as two required fields, and add them to the three most expensive agents, not to all forty.

Week three: a ledger at the gateway, with a daily comparison to the invoice, and hard limits per agent that are generous but real.

Week four: the first review with the owners. I expect at least one agent that nobody uses and one that is called by a job nobody remembers.

Traces across all agents can wait for the second month.

## Problem solving

### Problem 1: Nobody released anything

The claims team's cost per task went from $1.40 to $2.30 within a week. They released nothing. You have this extract from the ledger. What happened, and who does what?

```text
week  agent            version  calls per task  usd per task
49    claims-agent     v12                 3.0          0.30
49    document-reader  v7                  1.0          1.10
50    claims-agent     v12                 3.9          0.39
50    document-reader  v8                  1.9          1.91
```

#### Solution

Check the sums first: 0.30 + 1.10 = 1.40, and 0.39 + 1.91 = 2.30. The table explains the whole change.

The document reader has a new version, v8. Its price per call is almost the same: 1.10 before and about 1.01 now. But it's called nearly twice per task. And the claims agent makes 0.9 more calls of its own, one for each additional question it asks. So the likely story: v8 gives shorter or less complete answers, and the claims agent asks again.

The documents team probably celebrated, since each of its calls became about 9% cheaper. So the owner's number should be the price of a **usable** answer.

**Now:** put the claims agent back on v7, if both versions can run side by side. **This week:** compare ten second questions with the first answers, to see what is missing. **Afterwards:** v9 is released only when the test cases of its largest callers pass, and callers get told about new versions.

## Recap

- Cost by agent shows where money went. Cost by the team that asked shows why.
- Carry a business task id and the asking team through every call, message and tool.
- Direct calls share a trace. Queued and late work starts a new one, linked to its cause.
- Baggage goes everywhere, so it holds ids only and never leaves the company.
- Add up model calls only, and know whether your input tokens include cached ones.
- A complete ledger for money, a selection of traces for explanations, the provider's bill as a check.
- Divide by finished tasks, and include failed attempts and people's time.
- Keep bad traces, choose the normal ones by task id, and store the steps yourself.
- A task has one allowance, one layer retries, and the gateway enforces it.
- Write versions everywhere: your cost can rise because another team released.
