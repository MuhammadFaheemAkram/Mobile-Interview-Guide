---
title: Observability for AI Systems
summary: "How to see what an AI feature did: traces of model calls, tools and searches, what to log and what to leave out, dashboards, quality drift, and finding the cause of one bad answer."
level: senior
tags: [ai, observability, opentelemetry, tracing, monitoring]
checked: 2026-12-23
---

## Overview

A delivery company has a chat assistant. A customer writes: "The assistant said that my parcel comes on Tuesday. It's Thursday." You open the server logs and see this:

```text
POST /chat 200 4210ms
```

Everything is green. The request worked, the model answered, nobody got an error. And still the answer was wrong. Did the assistant ask the tracking system? What did it get back? Which version of the prompt was active? The log can't tell you.

**Observability** means that you can answer such questions later, from data you already recorded, without adding code and waiting for the problem to come back.

Normal monitoring asks "is it up, and is it fast?". For AI features you need two more questions: **"what did it do, step by step?"** and **"was it any good?"**. Interviewers like this subject because it shows whether you have run an AI feature or only built one. The classic question is: "A user says the answer was wrong. What do you do?"

The Logging, Metrics and Tracing topic in the Python track covers the general ideas. Here we look at what is special when a model is involved.

## How it works under the hood

### A trace is the story of one request

A **trace** is the record of one request. It consists of **spans**. A span is one step with a name, a start, an end and some facts about it, called **attributes**. Spans lie inside each other like folders.

```mermaid
flowchart TD
  A["invoke_agent parcel_help, 4.2 s"] --> B["chat, chooses a tool, 1.1 s"]
  A --> C["execute_tool track_parcel, 0.2 s"]
  A --> D["retrieval rules, 0.1 s"]
  A --> E["chat, writes the answer, 2.7 s"]
```

With this picture, the parcel question is almost answered. If `track_parcel` returned "delayed, Thursday", the model misread it. If it returned an empty result, the model guessed. If the span isn't there at all, the model never asked.

Without the inner spans, all three look the same: `200, 4210ms`.

### What to record on each step

| Step | Facts worth recording |
| --- | --- |
| Whole run | Run id, conversation id, release id, outcome, total cost |
| Model call | Model asked for, model that answered, tokens, stop reason, time to first token |
| Tool | Name, success or error type, number of rows, duration |
| Search | Ids and scores of the chunks, number of results, index version |
| Guard | Which check, pass or block |

Three of these are forgotten most often, and missed most:

- **The release id**: one id for prompt, model and settings together. "Since when is it bad?" becomes one query.
- **The model in the response.** It can differ from the one you asked for, after an alias moved or a fallback ran.
- **"How many rows".** A tool that returns an empty list isn't an error, but it's the most common reason for an invented answer.

### OpenTelemetry and its names for AI

**OpenTelemetry** (OTel) is an open standard for traces, metrics and logs. Your code uses one library and can send the data to many tools. That's the main argument for it: you can change the tool without touching the code.

It also defines common names, so tools understand each other's data. For AI they begin with `gen_ai.`:

| Attribute | Meaning |
| --- | --- |
| `gen_ai.operation.name` | `chat`, `execute_tool`, `invoke_agent`, `retrieval`, ... |
| `gen_ai.provider.name` | `openai`, `anthropic`, ... |
| `gen_ai.request.model`, `gen_ai.response.model` | Asked for, and got |
| `gen_ai.usage.input_tokens`, `...output_tokens` | Tokens |
| `gen_ai.response.finish_reasons` | Why the model stopped |
| `gen_ai.conversation.id` | Links the runs of one chat |

> [!WARNING]
> These AI names are **not final**. In December 2026 their status is still "Development", and they moved to their own repository, with a first version (0.1.0) in November 2026 that renamed several of them. Libraries lag behind and may send older names. Look at what your version really sends before you build a dashboard on it.

### What must not be in a trace

Prompts and answers are the most useful thing for debugging, and the most dangerous thing to store. People write addresses, illnesses and passwords into chats. A tracing tool often belongs to another company, many colleagues can open it, and deletion requests forget it.

The standard knows this. Content is **opt-in**: by default an instrumentation should not record it. But libraries decide for themselves. When you turn on tracing in Pydantic AI, for example, content is recorded until you switch it off.

A setup that works for most teams:

1. **Production traces hold facts, not text.** Ids, numbers, names of steps.
2. **The text stays in one place**, the conversation table in your own database, with access control and a retention time.
3. **The trace holds the id** of that conversation. Whoever may see the text can jump there.
4. **Content for quality work** is a small masked sample with a short life.

The Privacy and Data Handling topic explains the reasons and the law behind this.

### Three levels of dashboard

| Level | Question | Examples |
| --- | --- | --- |
| **System** | Is it up? | Errors, p95 time, 429 answers, time to first token |
| **Money** | Is it affordable? | Cost per run, per user, per release, cache share |
| **Quality** | Is it good? | "I don't know" rate, handover to a person, thumbs, judged samples |

A normal service has only the first. In AI features, the expensive problems are often in the second, and the painful ones in the third.

**Quality drift** is a slow change that nobody released. Users ask new questions, documents get old, a provider changes something behind the same model name. No single request looks broken. You see it only when you compare this week with a normal week.

> [!NOTE]
> **Coming from mobile or backend:** think of a crash report with breadcrumbs. The breadcrumbs tell you which screens the user opened before the crash. A trace is that list of breadcrumbs for a request, only here the "crash" is a polite, well-written, wrong sentence.

### Which tool?

| Tool | In one line (December 2026) |
| --- | --- |
| Langfuse | Open core (MIT), traces, prompts and scores, can be self-hosted |
| Phoenix | Self-hosted traces and evals on OpenTelemetry, Elastic License 2.0 |
| Logfire | Built on OpenTelemetry, SDK open, platform commercial |
| LangSmith, Braintrust | Commercial platforms for traces and evals |
| What you already have | Any OpenTelemetry backend, or a table in Postgres |

For a solo project, a `runs` table and a `steps` table in Postgres are a respectable start. You need a tool when more than one person reads traces every week.

## Code examples

The example uses the real OpenTelemetry library and a scripted fake instead of a model. The spans stay in memory, so we can look at them.

### Step 1: set it up

```python
from contextlib import contextmanager
from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import (
    InMemorySpanExporter)

memory = InMemorySpanExporter()
provider = TracerProvider()
provider.add_span_processor(SimpleSpanProcessor(memory))
tracer = provider.get_tracer("parcel-help")
```

In production, use a `BatchSpanProcessor` with an OTLP exporter instead. It sends the spans to your tool in the background.

### Step 2: two small helpers

All spans go through one place. It has an **allow-list**: if a key isn't on it, its value never leaves the process. Only the name of the key is noted, so you see the mistake.

```python
SAFE = {
    "gen_ai.operation.name", "gen_ai.provider.name", "gen_ai.agent.name",
    "gen_ai.request.model", "gen_ai.response.model", "gen_ai.tool.name",
    "gen_ai.usage.input_tokens", "gen_ai.usage.output_tokens",
    "gen_ai.response.finish_reasons", "gen_ai.conversation.id",
    "app.release", "app.rows", "app.chunk_ids", "app.outcome", "error.type",
}

def put(span, **facts):
    for key, value in facts.items():
        key = key.replace("__", ".")           # app__rows becomes app.rows
        span.set_attribute(key if key in SAFE else "app.dropped_key",
                           value if key in SAFE else key)

@contextmanager
def step(operation: str, name: str, **facts):
    with tracer.start_as_current_span(
        f"{operation} {name}", record_exception=False,
        set_status_on_exception=False,
    ) as span:
        put(span, gen_ai__operation__name=operation, **facts)
        try:
            yield span
        except Exception as error:
            put(span, error__type=type(error).__name__)     # the type, not the text
            span.set_status(trace.StatusCode.ERROR)
            raise
```

Why `record_exception=False`? By default the span stores the error message and the stack trace. A validation message often contains the value that was wrong, so a customer's phone number would travel to the tracing tool inside an exception.

### Step 3: a request with four steps

The fake model first asks for a tool and then writes a text. The tool finds nothing for one of the parcels.

```python
PARCELS = {"P-1": "out for delivery, Tuesday"}

def model(purpose: str, tokens_in: int, tokens_out: int, stop: str):
    with step("chat", "small-model", gen_ai__provider__name="example",
              gen_ai__request__model="small-model") as span:
        put(span, gen_ai__response__model="small-model-2026-11",
            gen_ai__usage__input_tokens=tokens_in,
            gen_ai__usage__output_tokens=tokens_out,
            gen_ai__response__finish_reasons=[stop])

def track(parcel: str) -> list[str]:
    with step("execute_tool", "track_parcel",
              gen_ai__tool__name="track_parcel") as span:
        rows = [PARCELS[parcel]] if parcel in PARCELS else []
        put(span, app__rows=len(rows))
        return rows

def answer(question: str, parcel: str, chat_id: str) -> str:
    with step("invoke_agent", "parcel_help", gen_ai__conversation__id=chat_id,
              app__release="r-41") as run:
        model("choose a tool", 620, 25, "tool_use")
        rows = track(parcel)
        model("write the answer", 700, 60, "end_turn")
        put(run, app__outcome="answered")
        return rows[0] if rows else "It should arrive on Tuesday."   # a guess!

answer("Where is my parcel P-1?", "P-1", chat_id="c-100")
print(answer("Where is P-7? Call me: 0176 555 01 01", "P-7", chat_id="c-101"))
```

```text
It should arrive on Tuesday.
```

### Step 4: read the bad request

Start from what the customer gives you, the conversation, and print its trace as a tree.

```python
def trace_of(chat_id: str) -> list:             # here: one run per chat
    spans = memory.get_finished_spans()
    root = next(s for s in spans
                if s.attributes.get("gen_ai.conversation.id") == chat_id)
    same = [s for s in spans if s.context.trace_id == root.context.trace_id]
    return sorted(same, key=lambda s: s.start_time)

def show(chat_id: str) -> None:
    for s in trace_of(chat_id):
        a = s.attributes
        facts = {"release": a.get("app.release"), "rows": a.get("app.rows"),
                 "in": a.get("gen_ai.usage.input_tokens"),
                 "stop": a.get("gen_ai.response.finish_reasons", [None])[0]}
        facts = " ".join(f"{k}={v}" for k, v in facts.items() if v is not None)
        print("  " * (s.parent is not None) + s.name, "|", facts)

show("c-101")
```

```text
invoke_agent parcel_help | release=r-41
  chat small-model | in=620 stop=tool_use
  execute_tool track_parcel | rows=0
  chat small-model | in=700 stop=end_turn
```

There it is: `rows=0`, and still a normal answer. The model filled the hole. The fix belongs in the tool, which should say clearly "no parcel with this number, ask the customer to check it", and in an eval case that expects this behaviour.

### Step 5: turn one case into a search

One customer complained. How many others got a guess? Because the facts are attributes, this is a query and not a week of reading.

```python
def empty_but_answered() -> list[str]:
    found = []
    for chat in ("c-100", "c-101"):
        spans = trace_of(chat)
        empty = any(s.attributes.get("app.rows") == 0 for s in spans)
        if empty and spans[0].attributes.get("app.outcome") == "answered":
            found.append(chat)
    return found

print(empty_but_answered())                          # -> ['c-101']

dump = " ".join(s.to_json() for s in memory.get_finished_spans())
print("0176" in dump, "Where is" in dump)            # -> False False
```

The last two lines are a privacy test. The customer's phone number was in the question, and it isn't in any span. Keep such a test in your suite, because one helpful colleague with `set_attribute("prompt", ...)` is enough to break the rule.

### Step 6: the same with a real SDK

Providers count tokens differently. The OpenTelemetry rule says that input tokens **include** cached ones. Claude reports cached tokens separately, so you add them:

```python
import anthropic

client = anthropic.Anthropic()
MODEL = "claude-haiku-5-5"

def ask(prompt: str) -> str:
    with step("chat", MODEL, gen_ai__provider__name="anthropic",
              gen_ai__request__model=MODEL) as span:
        r = client.messages.create(model=MODEL, max_tokens=500,
                                   messages=[{"role": "user", "content": prompt}])
        u = r.usage
        total = (u.input_tokens + (u.cache_read_input_tokens or 0)
                 + (u.cache_creation_input_tokens or 0))
        put(span, gen_ai__response__model=r.model,
            gen_ai__usage__input_tokens=total,
            gen_ai__usage__output_tokens=u.output_tokens,
            gen_ai__response__finish_reasons=[r.stop_reason])
        return "".join(b.text for b in r.content if b.type == "text")

print(ask("Say hello in one word."))
```

OpenAI's `usage.input_tokens` already includes the cached part. For cost you need the cached number in its own attribute too, because it's much cheaper. You often don't have to write this yourself: agent frameworks and instrumentation packages create such spans. Then your job is to check names, content settings and completeness.

### Step 7: an alert that knows what is normal

A fixed limit such as "more than 5% unanswered" is wrong for a feature where 12% is normal. Compare with the feature's own history, and ignore small numbers:

```python
from math import sqrt

def unusual(bad: int, total: int, normal: float, minimum: int = 50) -> bool:
    if total < minimum:
        return False                       # too few to say anything
    spread = sqrt(normal * (1 - normal) / total)
    return bad / total > normal + 3 * spread

normal = 0.12                              # "I don't know", last four weeks
print(unusual(3, 10, normal))              # -> False
print(unusual(38, 300, normal))            # -> False
print(unusual(66, 300, normal))            # -> True
```

30% of 10 is noise, 12.7% of 300 is normal, 22% of 300 is a change. The spread says how much a share jumps by pure chance, so three times the spread keeps the alert quiet on ordinary days. Look at the result per release, per language and per customer too. An average can hide that one group gets only bad answers.

## Pitfalls and interview traps

> [!TRAP]
> **Logging only the final answer.** The interesting part is in the middle: the search result, the tool arguments, the second model call. If the steps aren't recorded, a wrong answer can't be explained, only repeated and hoped for.

> [!TRAP]
> **Recording all prompts "because we may need them".** Now the tracing tool is a second customer database with weaker access rights. Check the default of your library, and write a test that sends a made-up phone number and looks for it in the exported spans.

> [!TRAP]
> **Trusting HTTP status codes.** A refusal, an answer cut in the middle and an invented date all arrive as 200. Count stop reasons, empty tool results and failed output checks as their own metrics.

> [!TRAP]
> **Sampling away the interesting cases.** Keeping a random 5% saves money and loses 95% of the complaints. Keep errors, thumbs-down and very expensive runs completely, and sample only the normal ones. This needs a decision at the end of the trace, when you know how it went. It's called **tail sampling**.

> [!SENIOR]
> Observability and evals are one loop. A trace shows a new kind of failure, the failure becomes a test case, and the test case guards the next release. A team that collects a million traces and never reads fifty of them has a storage bill, not observability.

## Interview questions

### Q1. How is observability for an AI feature different from a normal service?

In a normal service, a problem usually shows as an error or as slowness. An AI feature can be fast, return 200 and be completely wrong. So status codes and response times are only the first layer.

I need the steps in between: which documents were found, which tool ran with what result, which model answered, why it stopped. I also need money, because each request has a different price, and one loop can cost as much as a thousand normal chats.

And I need quality signals, such as the share of "I don't know", handovers to a person, and a judged sample of real conversations. They move slowly, so I compare weeks and releases, not minutes.

### Q2. A user says the assistant gave a wrong answer yesterday. Walk me through it.

I ask for the conversation, not for a description. From its id I open the trace.

Then I go through the steps in order and look for the first wrong one. Was the question understood? Did the search bring the right text? Did the tool return data, an error or nothing? Did the final model call see the right facts and still write something else?

The first wrong step gives me the owner of the fix: search, tool, prompt or data. I note the release id and check if other runs show the same pattern, because one complaint often stands for fifty silent ones.

Then I write a test case from it, with invented personal data, fix the cause, and watch the count of the pattern go down. The customer gets a correct answer before all of that.

### Q3. What do you put on the span of a model call?

The provider, the model I asked for and the model in the response. Input and output tokens, with cached tokens separate. The stop reason, the duration and the time to first token for streams. The error type if it failed, and whether it was a retry or a fallback.

On the run around it I put the release id, the conversation id and the outcome.

I don't put the prompt or the answer there by default. The trace has an id that leads to the conversation table, where access is controlled.

For names I follow the OpenTelemetry conventions for generative AI. I know that they're not stable yet, so I keep them in one helper function and can rename them in one place.

### Q4. What is wrong with this code?

```python
with tracer.start_as_current_span("chat") as span:
    span.set_attribute("prompt", prompt)
    span.set_attribute("user_email", user.email)
    try:
        reply = await model.complete(prompt)
    except Exception:
        reply = "Sorry, something went wrong."
    span.set_attribute("answer", reply)
```

Two groups of problems. Privacy first: the full text and an email address go to the tracing tool. I'd store a conversation id and no personal data.

Then the error is swallowed. The span ends as a success, and the dashboard stays green while every user reads "Sorry". The span needs the error type and the error status.

Useful facts are missing: model, tokens, stop reason, release. So nobody can explain a slow or expensive call.

And the text about the failure is stored as an "answer", so it would even count in the quality numbers. I'd record an outcome such as `failed`, `answered` or `handed_over`.

### Q5. How do you notice that quality is getting worse?

I watch signals that cost nothing for every conversation: share of "I don't know", empty searches, handovers, repeated questions, answers cut by the limit, failed output checks. Each has a normal level, and the alert is a clear distance from it.

In addition, I grade a small random sample each day, with rules in code or a model as a judge, and read some of them myself. The random part is important, because only it gives an honest rate.

And a fixed set of questions runs every night against the live version. This one separates two cases. If the fixed questions got worse, our system or the provider changed. If they are stable and the live numbers fall, the users or their questions changed.

### Q6. What do you know about the OpenTelemetry conventions for generative AI?

They define common names for spans and attributes, for example `gen_ai.request.model` or `gen_ai.usage.input_tokens`, and operations such as `chat`, `execute_tool` and `invoke_agent`. The benefit is that my code and my tool speak the same language, and I can change the tool.

They're still in development, and names have changed more than once. The provider used to be `gen_ai.system` and is `gen_ai.provider.name` now. In November 2026 a first separate version renamed more. Libraries follow at their own speed.

So I keep the names in one place, check what my libraries really send, and pin their versions. I'd still take them over home-made names, because most tools understand them already.

### Q7. How do you handle personal data in traces?

I start from "no content" in production. The spans have ids, numbers and names from an allow-list. A forbidden key is dropped in the helper, and not left to the discipline of each developer.

Error messages are the hidden hole. Validation errors often contain the value, so I record the type and not the text.

If the team needs content, for example to improve prompts, there's a sample with masking, a short retention time and few readers. The client has to agree, and it must be in the privacy notice.

I also check the tool itself: where the data is stored, whether there's a processing agreement, and how I delete all traces of one user. An automatic test with an invented phone number runs in CI.

### Q8. Traces have become expensive. What do you do?

First I look at what is big. Usually it's content or large tool results in attributes, and not the number of spans. Removing them helps both the bill and the privacy.

Then I sample at the end of a trace. All errors, complaints, blocked answers and the most expensive one percent stay. From the normal ones I keep perhaps one in ten.

The numbers don't suffer, because I don't calculate them from sampled traces. Token counts, cost and outcomes also go into metrics or a small database table for *every* run. A row like that is a few hundred bytes.

Last, retention: full traces for two or three weeks, the summary rows for a year. Nobody opens a trace from last spring, but comparing the cost with last spring is useful.

### Q9. (Senior) What would be on your one-page dashboard for an AI assistant?

Six graphs. Number of runs and share with errors. p50 and p95 of the total time, and time to first token. Cost per run and per day against the budget. Share of outcomes: answered, "I don't know", handed over, failed. The pass rate of the daily random sample. And the share per release, so that a new version is visible as a line in all the others.

Each graph can be split by release, language and customer.

Behind the page there are only a few alerts that wake somebody: many errors, cost far over plan, a sudden rise in blocked or unanswered questions. Everything else is for the weekly look.

If a number never led to a decision in three months, I remove it.

### Q10. (Senior) Cost per run rose by 60% in a week and no release happened. How do you find the reason?

I split the number into its parts: runs per user, model calls per run, tokens per call, price per token. The trace attributes give me all four per day.

More calls per run points to a loop or to retries. I look at a few long traces and usually see the same tool called again and again, because it returns an error that the model can't understand.

More input tokens per call means larger context: a document that grew, longer conversations, a tool that returns more. More output or thinking tokens without a change on our side points to other questions, or to a change at the provider.

The cache can hide a price effect. If something at the start of the prompt changes with each request, such as a time, the cached share falls to zero and the same tokens cost far more.

Then I check the distribution, because one customer or one bot can create the whole rise.

### Q11. (Senior) Would you build your own tracing or buy a tool?

It depends on who reads the traces. If I'm alone on a small project, two tables in Postgres and a simple page are enough: runs and steps, with a link to the conversation.

When a domain expert or a second developer wants to read, comment and grade, a tool pays off quickly, because building a comfortable view takes weeks.

My conditions are: data goes in through OpenTelemetry, so I can leave again. It can be self-hosted or has a proper agreement and region. I can export traces and scores. I can switch content off.

In 2026 several of these companies were bought. So test cases and scores also live in our repository. The tool is a window, not the archive.

### Q12. How do you trace an agent that works for twenty minutes in the background?

The run gets an id when the job is created, and each step is saved in the database when it's finished: name, state, tokens, cost. That's my source of truth, because a process can restart in the middle, and an open span would be lost.

For the trace I pass the trace context along with the job, so the worker continues the same trace. Or I start a new trace per attempt and link them through the run id. I prefer the second way for very long runs, because many tools show spans only when they end.

The most useful graphs for agents are steps per run, cost per run and repeated calls of the same tool. I also want a list of runs that are still open and older than expected. A stuck agent makes no noise.

## Problem solving

### Problem 1: Where is the first wrong step?

Here are three traces from an assistant of a delivery company. Each customer says "the answer was wrong". Name the likely cause and the first fix.

```text
A  chat stop=tool_use
   execute_tool track_parcel error.type=TimeoutError
   chat stop=end_turn  outcome=answered

B  retrieval rules rows=5 best_score=0.31   (normal: 0.60 to 0.80)
   chat stop=end_turn  outcome=answered

C  retrieval rules rows=5 best_score=0.78
   chat stop=max_tokens  outcome=answered
```

#### Solution

**A: the tool failed, and the assistant answered anyway.** The tool result must tell the model that the status is unknown, and the prompt must say what to do then. In code, a run with a failed required tool shouldn't be able to end as "answered". Then find out why the tracking system was too slow.

**B: the search found nothing suitable.** Five rows came back, because a vector search always returns something. The low score shows that they don't fit. Either the rule isn't in the documents, or it uses other words. Add a check for weak results, let the assistant say that it doesn't know, and read the question to see what is missing.

**C: the answer was cut off.** The search was fine. The text reached the output limit and was shown as if it were complete. Raise the limit or ask for a shorter answer, and treat `max_tokens` as its own outcome.

Three complaints with the same words, three different owners. This is why the steps matter.

## Recap

- A 200 response says nothing about the quality of an answer. Record the steps in between.
- A trace is a tree of spans: the run, model calls, tools, searches, guards.
- Always record the release id, the model that really answered, the stop reason and the number of rows.
- Use OpenTelemetry and its `gen_ai.` names, but keep them in one helper, because they aren't stable yet.
- Leave prompts, answers and error messages out of production traces. Store an id that leads to the text.
- Look at three levels: system, money, quality. Compare each number with its own normal level.
- Keep all bad cases and sample the good ones. Calculate costs from every run, not from the sample.
- To debug, find the *first* wrong step. Then search for the same pattern and turn it into a test case.
