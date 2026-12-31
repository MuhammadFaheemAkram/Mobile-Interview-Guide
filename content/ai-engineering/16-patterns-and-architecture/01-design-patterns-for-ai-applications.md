---
title: Design Patterns for AI Applications
summary: "Nine classic patterns that keep model code testable and replaceable, each with a short typed Python example, the problem it solves and the moment when it is too much."
level: advanced
tags: [ai, design-patterns, architecture, python, testing]
checked: 2026-12-23
---

## Overview

A library builds an assistant for its members. It answers questions, renews loans and reserves books. The first version is one function: it loads a prompt, calls a model, retries on errors, hides phone numbers, writes a log line and runs a tool. It has 200 lines, and nobody dares to touch it.

These are old problems: "swap this part", "add behaviour around that part", "tell others that something happened". They have known solutions with names: **design patterns**.

What *is* new is the thing in the middle. A model is slow, costs money per call, fails in odd ways and answers differently each time. So the patterns that matter here are the ones that **isolate**, **wrap** and **limit** it.

Interviewers use patterns to see two skills. Can you name the problem before the pattern? And do you know when *not* to use one? The Creational, Structural and Behavioural Patterns topics in the Python track explain the general ideas. This topic shows what each one does for AI code.

## How it works under the hood

### Nine problems, nine patterns

| Problem | Pattern |
| --- | --- |
| Every provider has another SDK | Adapter |
| Different tasks need different models | Strategy |
| Several checks before and after the call | Chain of responsibility |
| Retry, cache, measuring around each call | Decorator |
| The provider is down, everybody waits | Circuit breaker |
| Prompts change more often than code | Repository |
| A run can wait, fail, be cancelled | State machine |
| The model asks for an action | Command |
| Costs, traces, live updates all want to know | Observer |

### Where they sit

```mermaid
flowchart TD
  A["Feature code"] --> B["Guards: chain of responsibility"]
  B --> C["Choice of model: strategy"]
  C --> D["Trace, cache, breaker, retry: decorators"]
  D --> E["Provider: adapter"]
  A --> F["Prompts: repository"]
  A --> G["Actions: commands"]
  D --> H["Events: observers"]
```

Feature code sees only small interfaces. Everything that knows a provider, a file or a network sits at the edge.

### In Python, most patterns are small

Books show patterns with many classes, because the languages of that time needed them. In Python, a **strategy** is often a function in a dictionary, and an interface is a `Protocol`. If your pattern has more lines than the problem, stop.

> [!NOTE]
> **Coming from mobile or backend:** you use most of these every day. An `OkHttp` interceptor is a decorator in a chain. A BLoC is a state machine with observers. A repository hides Retrofit or Core Data. Name the version you know, then say what a model changes about it.

## Code examples

All examples belong together and run without a key. They use one small interface.

### The port: one shape for every model

A **port** is an interface that your own code defines and owns.

```python
import asyncio, hashlib, time
from collections.abc import Callable
from dataclasses import dataclass, replace
from typing import Protocol

@dataclass(frozen=True)
class Ask:
    system: str
    text: str
    effort: str = "low"

@dataclass(frozen=True)
class Reply:
    text: str
    model: str
    tokens: int = 0

class ModelDown(Exception): ...

class Model(Protocol):
    name: str
    async def complete(self, ask: Ask) -> Reply: ...
```

`Ask` is frozen, so it can be compared, used in a cache key and stored in a log.

### 1. Adapter: translate a provider

An **adapter** makes a foreign API look like your own interface. This one is for Gemini:

```python
from google import genai
from google.genai import _interactions          # error classes in SDK 3.12.0

class GeminiModel:
    def __init__(self, client: genai.Client, name: str = "gemini-helium"):
        self.client, self.name = client, name

    async def complete(self, ask: Ask) -> Reply:
        try:
            r = await self.client.aio.interactions.create(
                model=self.name, system_instruction=ask.system, input=ask.text,
                generation_config={"thinking_level": ask.effort}, store=False)
        except _interactions.APIError as error:
            raise ModelDown(type(error).__name__) from error
        if r.status != "completed":
            raise ModelDown(f"status {r.status}")
        return Reply(r.output_text or "", self.name, r.usage.total_tokens or 0)
```

It is simplified: a bad request or a refusal is not the same as "down". The One Interface, Several Providers topic sorts the errors and shows OpenAI and Claude too.

The second adapter you need is a **fake**. It answers from a script, so tests are fast, free and always the same.

```python
class FakeModel:
    def __init__(self, name: str, *script: str | Exception):
        self.name, self.script, self.calls = name, list(script), 0

    async def complete(self, ask: Ask) -> Reply:
        self.calls += 1
        step = self.script.pop(0) if len(self.script) > 1 else self.script[0]
        if isinstance(step, Exception):
            raise step
        return Reply(step, self.name, tokens=100)
```

### 2. Strategy: choose the model in one place

A **strategy** is a rule you can exchange. Here the rule decides which model gets a request. Without it, `if len(text) > 500` appears in twelve files.

```python
type Choose = Callable[[Ask], str]              # returns a tier, not a model id

def by_length(ask: Ask) -> str:
    return "large" if len(ask.text) > 500 else "small"

def always_small(ask: Ask) -> str:              # saver mode, end of the month
    return "small"

class Router:
    name = "router"

    def __init__(self, tiers: dict[str, Model], choose: Choose):
        self.tiers, self.choose = tiers, choose

    async def complete(self, ask: Ask) -> Reply:
        return await self.tiers[self.choose(ask)].complete(ask)

tiers = {"small": FakeModel("small-1", "ok"), "large": FakeModel("large-1", "ok")}
long_ask = Ask("Help members.", "word " * 200)
for rule in (by_length, always_small):
    print(rule.__name__, asyncio.run(Router(tiers, rule).complete(long_ask)).model)
```

```text
by_length large-1
always_small small-1
```

The rule returns a **tier** such as `small`. Which model stands behind that name is configuration. `Router` has the same shape as a model, so feature code doesn't notice it.

### 3. Chain of responsibility: guards in a row

In a **chain of responsibility**, a request passes through several handlers. Each one can change it, pass it on or stop it. That fits **guards**, the checks around a model call.

```python
import re

class Blocked(Exception): ...

type Guard = Callable[[Ask], Ask]

def not_too_long(ask: Ask) -> Ask:
    if len(ask.text) > 2000:
        raise Blocked("Please ask in a shorter message.")
    return ask

def hide_phone_numbers(ask: Ask) -> Ask:
    return replace(ask, text=re.sub(r"\+?\d[\d ]{7,}\d", "[phone]", ask.text))

def run_guards(ask: Ask, guards: list[Guard]) -> Ask:
    for guard in guards:
        ask = guard(ask)
    return ask

GUARDS: list[Guard] = [not_too_long, hide_phone_numbers]     # cheapest first
print(run_guards(Ask("", "Call me: +44 20 7946 0958, ok?"), GUARDS).text)
# -> Call me: [phone], ok?
```

The phone pattern is short on purpose and misses numbers with hyphens or brackets. The Privacy and Data Handling topic has a better one. Each guard is a function with its own test. The **order** is visible in one list: free checks first, a paid moderation call last.

### 4. Decorator: behaviour around a call

A **decorator** (the pattern, not the `@` syntax) has the same interface as the thing it wraps and adds something. Retry, cache, tracing and cost counting fit here.

```python
class Retry:
    def __init__(self, inner: Model, attempts: int = 3, pause: float = 0.01):
        self.inner, self.name = inner, inner.name
        self.attempts, self.pause = attempts, pause

    async def complete(self, ask: Ask) -> Reply:
        for attempt in range(1, self.attempts + 1):
            try:
                return await self.inner.complete(ask)
            except ModelDown:
                if attempt == self.attempts:
                    raise
                await asyncio.sleep(self.pause * 2**attempt)

class Cache:
    def __init__(self, inner: Model, version: str):
        self.inner, self.name = inner, inner.name
        self.version, self.store = version, {}

    async def complete(self, ask: Ask) -> Reply:
        raw = repr((self.version, self.name, ask)).encode()
        key = hashlib.sha256(raw).hexdigest()
        if key not in self.store:
            self.store[key] = await self.inner.complete(ask)
        return self.store[key]
```

The cache is a dictionary only for the example. The Caching topic explains keys and lifetimes. Set the SDK's own retries to zero when you use `Retry`, or they multiply.

**The order of the layers changes the meaning.** A token meter shows it:

```python
class Meter:
    def __init__(self, inner: Model):
        self.inner, self.name, self.tokens = inner, inner.name, 0

    async def complete(self, ask: Ask) -> Reply:
        reply = await self.inner.complete(ask)
        self.tokens += reply.tokens
        return reply

async def ask_three_times(model: Model) -> None:
    for _ in range(3):
        await model.complete(Ask("Help members.", "When do you open?"))

outside = Meter(Cache(FakeModel("m", "At 9."), "v1"))
inside = Meter(FakeModel("m", "At 9."))
asyncio.run(ask_three_times(outside))
asyncio.run(ask_three_times(Cache(inside, "v1")))
print(outside.tokens, inside.tokens)            # -> 300 100
```

Outside the cache, the meter counts what users asked for. Inside, it counts what you pay. Both numbers are useful, but only one of them matches the invoice.

### 5. Circuit breaker: stop asking a dead service

A **circuit breaker** counts failures. After too many, it answers "not now" at once for a while, and then lets **one** request test the service. It is a decorator with a memory.

```python
class Breaker:
    def __init__(self, inner: Model, limit=3, pause=30.0, now=time.monotonic):
        self.inner, self.name = inner, inner.name
        self.limit, self.pause, self.now = limit, pause, now
        self.failures, self.retry_at = 0, 0.0

    async def complete(self, ask: Ask) -> Reply:
        if self.failures >= self.limit:
            if self.now() < self.retry_at:
                raise ModelDown(f"{self.name}: circuit open")
            self.retry_at = self.now() + self.pause      # others keep waiting
        try:
            reply = await self.inner.complete(ask)
        except ModelDown:
            self.failures += 1
            self.retry_at = self.now() + self.pause
            raise
        self.failures = 0
        return reply
```

The clock is a parameter, so the test doesn't wait 30 seconds:

```python
async def outage() -> None:
    clock = 0.0
    provider = FakeModel("m", *[ModelDown("503")] * 3, "Back again.")
    model = Breaker(provider, now=lambda: clock)
    for second in (0, 1, 2, 3, 4, 40):
        clock = second
        try:
            print(second, (await model.complete(Ask("", "Hi"))).text)
        except ModelDown as error:
            print(second, error, "| calls:", provider.calls)

asyncio.run(outage())
```

```text
0 503 | calls: 1
1 503 | calls: 2
2 503 | calls: 3
3 m: circuit open | calls: 3
4 m: circuit open | calls: 3
40 Back again.
```

At seconds 3 and 4, nobody waited for a timeout, which can be 30 seconds long with a model.

### 6. Repository: prompts behind an interface

A **repository** hides where data comes from. For prompts, that can be a file today and a prompt registry (a service that stores prompts) next year.

```python
@dataclass(frozen=True)
class Prompt:
    name: str
    version: str
    text: str

class Prompts(Protocol):
    def get(self, name: str) -> Prompt: ...

class MemoryPrompts:                             # tests; FilePrompts reads a folder
    def __init__(self, **texts: str):
        self.texts = texts

    def get(self, name: str) -> Prompt:
        text = self.texts[name]                  # unknown name: fail loudly
        digest = hashlib.sha256(text.encode()).hexdigest()[:8]
        return Prompt(name, f"{name}-{digest}", text)

prompts = MemoryPrompts(answer="Answer from the library rules only.")
print(prompts.get("answer").version == prompts.get("answer").version)  # -> True
```

The caller receives a text **and** its version, so every log line can carry both. The Structuring an AI Codebase topic shows the version with files.

### 7. State machine: a run has rules

A **run** is one piece of AI work. It can wait for a person, fail or be cancelled. A **state machine** writes down which changes are allowed, instead of spreading `if status == ...` everywhere.

```python
MOVES = {
    ("running", "needs_approval"): "waiting",
    ("waiting", "approved"): "running",
    ("waiting", "rejected"): "cancelled",
    ("running", "finished"): "done",
    ("running", "failed"): "failed",
}

def move(state: str, event: str) -> str:
    try:
        return MOVES[state, event]
    except KeyError:
        raise ValueError(f"{event!r} is not allowed in {state!r}") from None

state = "running"
for event in ("needs_approval", "approved", "finished"):
    state = move(state, event)
print(state)                                     # -> done
try:
    move(state, "approved")                      # a late tap on an old push
except ValueError as error:
    print(error)                                 # -> 'approved' is not allowed in 'done'
```

The late tap is the reason for this pattern. Without the table, an old notification could start a finished run again. In a real system the state is a column, and the change is one `UPDATE ... WHERE status = 'waiting'`, as the Human Approval and Durable Execution topic shows.

### 8. Command: an action as data

A **command** turns "do this" into an object. A tool call from a model is exactly that: a wish, not an order. As an object you can check it, show it, store it and run it later.

```python
from pydantic import BaseModel, ConfigDict

class RenewLoan(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")
    loan_id: int

    def preview(self) -> str:
        return f"Renew loan {self.loan_id} for 14 days?"

    async def execute(self, member_id: int, loans: dict[int, int]) -> str:
        if loans.get(self.loan_id) != member_id:
            return "error: no such loan for this member"
        return f"loan {self.loan_id} renewed"

COMMANDS: dict[str, type[RenewLoan]] = {"renew_loan": RenewLoan}
LOANS = {51: 7}                                  # loan id -> member id

command = COMMANDS["renew_loan"].model_validate_json('{"loan_id": 51}')
print(command.preview())                         # -> Renew loan 51 for 14 days?
print(asyncio.run(command.execute(7, LOANS)))    # -> loan 51 renewed
print(asyncio.run(command.execute(8, LOANS)))    # -> error: no such loan for this member
```

Two things are worth saying aloud. The member's id comes from the session, not from the model's arguments. And `COMMANDS` is an allowlist: a name that isn't in it can't run. The Running Tools in Production topic builds the full executor.

### 9. Observer: tell others, don't call them

With the **observer** pattern, the sender publishes an event and doesn't know who listens. Cost table, trace and progress bar all subscribe.

```python
import logging
from collections import defaultdict

class Events:
    def __init__(self) -> None:
        self.listeners = defaultdict(list)

    def on(self, kind: str, listener: Callable[[dict], None]) -> None:
        self.listeners[kind].append(listener)

    def publish(self, kind: str, **data) -> None:
        for listener in self.listeners[kind]:
            try:
                listener(data)
            except Exception:                    # a broken listener is not
                logging.exception("listener failed for %s", kind)   # the user's

events, spent = Events(), []
events.on("model_called", lambda e: 1 / 0)       # a broken dashboard
events.on("model_called", lambda e: spent.append(e["tokens"]))
events.publish("model_called", feature="answer", tokens=100)
print(spent)                                     # -> [100]
```

The user still gets an answer when the dashboard is broken. But that also means: **don't put work here that must happen.** A budget check or an audit record belongs in the main path, where a failure stops the action.

### Put together

One function builds the stack. It is the only place that knows all parts:

```python
def build_model(client: genai.Client) -> Model:
    checked = Breaker(Retry(GeminiModel(client)))
    return Cache(checked, version="answer-3")

client = genai.Client()                          # keep it, create it once
reply = asyncio.run(build_model(client).complete(Ask("Be brief.", "Open today?")))
print(reply.model)
```

Read it from the outside in. The cache is outermost, so known answers still work during an outage. Use it only for public questions: this key doesn't know the member. The breaker is outside the retry, so an open circuit isn't retried.

## Pitfalls and interview traps

> [!TRAP]
> **Patterns before problems.** Nine classes around one call that runs 50 times per day is worse than the 200-line function. Start with the port and the fake. Add a layer when you can name the incident it would have prevented.

> [!TRAP]
> **Layers in the wrong order.** With the retry outside the breaker, "circuit open" is retried too. With the meter outside the cache, your cost report is too high. Draw the order and test it.

> [!TRAP]
> **Hiding too much.** A wrapper that returns only `str` hides cut answers, refusals and the model name. Then no layer above can react. Keep the stop reason and the usage in the result. (`Reply` above leaves out the stop reason only to stay short.)

> [!TRAP]
> **A decorator that changes streaming.** `Retry` and `Cache` as shown need the full answer. If you put them around a stream, the user sees nothing until the end, or sees the beginning twice. Streams need their own version: retry only before the first piece.

> [!SENIOR]
> Say what a pattern costs. Each layer is one more place to look at during an incident, and one more line in the stack trace. My rule: a layer must have its own test, its own log field and an owner who can say why it exists. If nobody can, I remove it.

## Interview questions

### Q1. Which design patterns do you use most in AI applications?

Adapter and decorator, every time. The adapter puts one small interface in front of the provider, so feature code never sees an SDK and tests use a fake. Decorators add retry, caching, tracing and cost counting around that interface, one concern per class.

After that it depends. If the assistant can act, tool calls become command objects that I can check, show and store. If runs wait for people, I add a state machine.

I introduce them when the problem appears. For a first version, one function and one fake are enough. The interface makes it cheap to add the rest later.

### Q2. What is the difference between the adapter and the decorator pattern?

An adapter **changes** the interface. It takes a provider's SDK and makes it look like my own `Model`. A decorator **keeps** the interface and adds behaviour. It takes a `Model` and is a `Model`.

That is why decorators can be stacked in any number, and an adapter stands exactly once at the bottom.

A mistake I see is an adapter that also retries, logs and caches. Then each new provider needs a copy of all that. If the adapter only translates, the other layers work for every provider, and also for the fake in tests.

### Q3. In which order do you stack cache, retry, breaker and tracing?

From outside to inside: cache, breaker, retry, provider. The cache is outside, so stored answers work even when the provider is down. The breaker is outside the retry, so it counts failed operations, and an open circuit isn't tried again three times.

Tracing is the exception, because I want it twice. One span, a timed section in the trace, goes around everything and shows what the user waited for. Another one inside shows each real provider call with tokens and cost. Otherwise three attempts look like one slow call.

### Q4. How would you choose between models at runtime?

With a strategy: one small function that takes the request and returns a tier, such as small or large. Configuration maps the tier to a real model id. So a price change or a retirement touches one line.

The first rule is simple: the feature decides, or the length of the text. I use a classifier only when simple rules clearly fail, because it adds a call, latency and its own mistakes.

I log the chosen tier with each answer. Without that, I can't tell whether bad answers come from the model or from the routing.

### Q5. What is wrong with this class?

```python
class SmartModel(GeminiModel):
    def __init__(self, client):
        super().__init__(client)
        self.cache = {}

    async def complete(self, ask):
        if ask.text in self.cache:
            return self.cache[ask.text]
        for _ in range(3):
            try:
                reply = await super().complete(ask)
                self.cache[ask.text] = reply
                send_to_dashboard(reply)
                return reply
            except Exception:
                pass
```

It uses inheritance for things that should be separate layers. Cache, retry and reporting only work for Gemini now, and I can't test one without the others.

The details are wrong too. The cache key ignores the system text, the effort and the version. `except Exception` also hides bugs, so a failing dashboard causes a second paid call. After three failures it returns `None`, which crashes somewhere else.

I'd make an adapter that only translates, then `Retry` and `Cache` as wrappers, and publish an event for the dashboard.

### Q6. Why is a tool call a good fit for the command pattern?

Because the model doesn't act. It asks. The command object is that request, as data, before anything happens.

As data, I can do five things with it. Validate the arguments with a schema. Check the user's rights. Show a preview and wait for a tap. Store it with an idempotency key. And run it later in a worker.

If the tool function runs directly inside the loop, all of that has to be squeezed into the function. A log of commands is also a good audit trail.

### Q7. When do you need a state machine for an agent run?

As soon as a run can stop and continue: it waits for a person, runs in a background worker, or can be cancelled. Then two things can happen at the same time, such as "cancel" on the phone and "finished" in the worker.

I write the allowed changes in one table and make each change with a conditional update in the database. If the state isn't the expected one, the event is refused.

For a chat answer that takes four seconds I don't use one. Three states in an enum are enough: running, done, failed. The table becomes useful with the first state that waits.

### Q8. Chain of responsibility or one big validation function?

I use a chain when the checks change independently or have different prices. Guards are typical: length, personal data, moderation, topic. A new rule is one function and one entry in the list.

The risk with a chain is that nobody sees the total time and the interactions. If one guard rewrites the text, all later ones see the new text. So the list stays short, in one place, and I test the complete chain with real messages too.

### Q9. How do you test this architecture?

Each layer alone, with a scripted fake below it. Retry: the fake fails twice, then answers, and I check the number of calls. Breaker: I pass a fake clock. Cache: the same request twice, one call. Guards and commands are plain functions.

Then a few tests for the assembled stack, because the order is where mistakes hide. And one contract test per adapter against the real SDK types.

None of these tests says whether the answers are good. That's the job of the evals, which run with the real model.

### Q10. (Senior) A colleague wants all patterns in place before the first release. What do you say?

I'd ask which problems we really have. For a first release, we know three: we need tests without a network, we need to see cost, and the provider will fail sometimes. That gives us the port, the fake, a retry with a deadline and one log line per call.

A circuit breaker makes sense when there is enough traffic to fill a queue. A prompt repository makes sense when someone outside the team edits prompts.

I'd write the skipped ones down with a trigger: "breaker, when we pass 5 requests per second". So we don't fight about taste. We agree on the moment when each one pays off.

### Q11. (Senior) Your team has two services with different wrappers for the same models. Do you unify them?

First I look at what the difference costs. If one team fixed a retry bug and the other still has it, there is a real price.

Then I'd share the smallest thing that solves it, often a small internal package with the port, the adapters and the decorators, with a version number. A shared gateway gives central keys and budgets too, but it is a new service that both depend on.

I wouldn't share the prompts, the guards or the routing rules. They belong to each product.

### Q12. Which pattern causes the most trouble in AI code, and why?

The observer pattern, when people use it for important work. Events are pleasant: publish and forget. Then the budget check becomes a listener, the listener fails silently, and the spending limit is gone.

My rule is simple. If the next step may only happen when this one worked, it's a function call. If the user shouldn't notice a failure, it's an event.

The second candidate is the cache decorator with an incomplete key. It works in every test and gives one member's answer to another in production.

## Problem solving

### Problem 1: Name the pattern, or say no

Six wishes arrive from the library's staff. For each one, name the pattern that fits, or say why no pattern is needed.

1. "During an outage, a second model should answer."
2. "Questions from children's accounts need two extra checks."
3. "The app should show each step of a long search while it runs."
4. "Staff want to undo a renewal that the assistant made."
5. "We want to compare a new prompt with the old one on 5% of the traffic."
6. "The opening hours should be correct." Today the model gets them from a prompt.

#### Solution

| Wish | Answer |
| --- | --- |
| 1. Second model | A `Fallback`: a group of models that acts like one (**composite**) |
| 2. Extra checks | Another guard list for this account type (**chain**) |
| 3. Show steps | Publish events, the stream listens (**observer**) |
| 4. Undo | Stored **commands**, each with an `undo` action |
| 5. New prompt | A **strategy** picks the version, the **repository** serves both |
| 6. Opening hours | No pattern. Read them from the database |

Points to say out loud:

- For number 1, each model gets its own breaker and retry: `Fallback(Breaker(Retry(a)), Breaker(Retry(b)))`. Once the breaker of `a` is open, the switch takes no time. The One Interface, Several Providers topic has the code.
- For number 4, undo is a **new** action with its own check. A renewal can't be undone if another member has reserved the book since then.
- Number 6 is the real test. A strong candidate notices that a cache, a chain or a better prompt would only hide a missing data source.

## Recap

- Name the problem first. The pattern is only a known answer to it.
- The port and the fake come first. They make every other layer testable.
- An adapter changes the interface, a decorator keeps it.
- The order of decorators has a meaning: cache, breaker, retry, provider.
- Strategies return a tier. Configuration maps the tier to a model.
- Tool calls are commands: data that you check, show and store before you run it.
- A state machine protects a run from late and double events.
- Observers are for things that may fail. Budgets and audit records are not such things.
- In Python, a function or a dictionary is often the whole pattern.
