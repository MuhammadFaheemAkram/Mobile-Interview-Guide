---
title: One Interface, Several Providers
summary: "A small Python Protocol with adapters for OpenAI, Claude and Gemini, a fallback that works, what no wrapper can hide, and when to skip the wrapper."
level: advanced
tags: [ai, adapters, gateway, fallback, testing]
checked: 2026-12-23
---

## Overview

A clinic runs an assistant that answers questions about opening hours and appointments. One Monday the model provider has an outage. The team has a second provider's key, but the first SDK is called from fourteen files. Switching takes two days. The outage lasts three hours.

The design that avoids that Monday: **your code talks to one small interface that you own, and a thin adapter per provider translates.** An **adapter** is a class that makes one API look like another.

You already know this pattern from payments, maps or analytics SDKs. What is new with AI models:

- The three big APIs look similar, but they differ in details that matter: caching, thinking, tools, errors.
- Even with a perfect adapter, the **behaviour** changes. The same prompt gives different answers on another model.
- There are ready-made products for this job, called **gateways**.

Interviewers use it to see whether you can judge an abstraction. "I would wrap it" is a start. "Here is what my wrapper hides, what it can't hide, and when I wouldn't build it" is a senior answer.

## How it works under the hood

### The shape

```mermaid
flowchart TD
  A["Feature code"] --> B["ChatModel interface"]
  B --> C["OpenAI adapter"]
  B --> D["Claude adapter"]
  B --> E["Gemini adapter"]
  B --> F["Fake for tests"]
```

Feature code imports only the interface. Each adapter does four translations:

1. Your request to the provider's request.
2. The provider's answer to your result, including token counts.
3. The provider's stop reason to **your** small set of reasons.
4. The provider's errors to **your** errors.

Beginners do the first two. Numbers 3 and 4 decide whether fallback works: feature code must know if an answer is complete, refused or cut, without knowing three SDKs.

> [!NOTE]
> **Coming from mobile or backend:** this is the repository pattern with a `protocol` in Swift or an abstract class in Dart. The fake plays the role of your in-memory repository in widget tests. The difference is that two databases return the same rows, while two models never return the same text.

### What translates well, and what doesn't

| Topic | OpenAI, Claude, Gemini | Can you hide it? |
| --- | --- | --- |
| System text and messages | Different names, same idea | Yes |
| Output limit | Required on Claude, optional elsewhere | Yes |
| Token counts | Different field names | Yes |
| Structured output | Same idea, different schema limits | Mostly |
| Tools | Different shapes, ids and loops | Partly |
| Thinking depth | Named levels, different scales | Only the common levels |
| Prompt caching | Different rules, prices and markers | No |
| Built-in tools, server-side state | Different products | No |

Some details behind the lower half, as of December 2026:

- **Caching** (a discount when the beginning of a prompt repeats). Claude needs a `cache_control` marker. OpenAI and Gemini cache automatically, from a prefix of 1,024 and 4,096 tokens. A wrapper that ignores this quietly loses the discount on Claude.
- **Thinking.** All three accept `low`, `medium` and `high`, but "medium" is not the same amount of work. Some models can't switch thinking off.
- **Tool loops.** Each provider wants its own hidden thinking data sent back unchanged between tool calls. If your neutral message type keeps only the text, the loop fails or gets weaker.

### Build, borrow or buy

| Option | What it is | Fits |
| --- | --- | --- |
| Call one SDK in one module | A function, no interface | A first product, one provider |
| Your own adapters | About 40 lines per provider | Two providers, a few simple calls |
| A library (LiteLLM and similar) | One call shape for many providers | Many models, experiments |
| A gateway | A service between your apps and the providers | Several teams or apps |

A **gateway** gives you one place for keys, budgets, rate limits, logs and fallback. You can host one yourself, such as the LiteLLM proxy, or rent one. Cloud platforms also offer several model families behind one account.

A gateway also has a price. It adds a network hop, it can go down, and it holds **every** key and sees **every** prompt. It becomes one of your most sensitive services.

> [!WARNING]
> A real lesson from 2026: on 24 March, two versions of the LiteLLM package (1.82.7 and 1.82.8) on PyPI were malicious and stole keys and passwords from machines that installed them. They were live for about 40 minutes. Lock versions with hashes, wait a few days before you take a new release, and keep a way to change every key quickly.

A cheap middle way: many servers copy the OpenAI request format, so the OpenAI SDK with another `base_url` can talk to them. Local model servers do this, and Gemini has such an endpoint in beta. Basic chat works, special features may not.

### Fallback between providers

Fallback means: if the first model can't answer, ask another. The key question is **whose fault the failure is**.

```mermaid
flowchart TD
  A["Call model A"] --> B{"Result?"}
  B -->|good answer| C["Return it"]
  B -->|bad request| D["Raise, another model gets it wrong too"]
  B -->|timeout, limit, outage| E["Call model B with its own prompt"]
  E --> F["Return it and log the switch"]
```

- **The provider's side:** timeouts, connection errors, 429, 5xx, an expired key, no credit. Another provider can help.
- **The request's side:** an invalid schema, a prompt that is too long. Another provider will probably fail too, and hiding the bug makes it worse.

A refusal or a poor answer is neither. Don't send a refused request around the providers until one accepts it. That is shopping for a yes, and it can break the terms of use.

### Prompts don't move for free

Your prompt was tuned, on purpose or by accident, for one model. On another model you may see longer answers, a different date format, more refusals or more tool calls. Token counts change as well, because each provider cuts text differently.

So a fallback is only real if:

1. The backup has its own tested version of the prompt.
2. Your eval set (a list of real inputs with checks) runs against the backup too.
3. The backup gets a little live traffic, for example 1%, so you know that the key, the limits and the billing work.

An untested fallback is a plan to discover problems during an outage.

## Code examples

### The interface

Keep it as small as your features. This one covers plain chat and nothing else.

```python
from dataclasses import dataclass
from enum import StrEnum
from typing import Literal, Protocol

class Stop(StrEnum):
    DONE = "done"
    CUT_OFF = "cut_off"          # hit the output limit
    REFUSED = "refused"

@dataclass(frozen=True)
class Message:
    role: Literal["user", "assistant"]
    text: str

@dataclass(frozen=True)
class ChatRequest:
    system: str
    messages: tuple[Message, ...]
    max_output_tokens: int = 4000
    depth: Literal["low", "medium", "high"] = "low"
```

`CUT_OFF` is there because a cut answer looks like a normal answer. If the adapter drops the stop reason, nobody will ever know.

```python
@dataclass(frozen=True)
class ChatResult:
    text: str
    stop: Stop
    input_tokens: int
    output_tokens: int
    model: str

class ModelError(Exception):
    def __init__(self, message: str, bad_request: bool = False):
        super().__init__(message)
        self.bad_request = bad_request   # True: another model won't help

class ChatModel(Protocol):
    name: str
    async def complete(self, request: ChatRequest) -> ChatResult: ...
```

`Protocol` means that any class with this shape fits, with no inheritance.

### A fake, before any real adapter

The fake answers from a script. An item can also be an error.

```python
class FakeModel:
    def __init__(self, name: str, script: list[str | Exception]):
        self.name, self.script, self.seen = name, list(script), []

    async def complete(self, request: ChatRequest) -> ChatResult:
        self.seen.append(request)
        step = self.script.pop(0)
        if isinstance(step, Exception):
            raise step
        return ChatResult(step, Stop.DONE, 10, 5, self.name)
```

Writing it first is a design test. If the fake is hard to write, the interface is too big.

### The OpenAI adapter

One helper sorts errors for all three SDKs. Connection errors carry no status code, so they count as the provider's side.

```python
import openai

def translate(name: str, exc: Exception) -> ModelError:
    status = getattr(exc, "status_code", None)
    return ModelError(f"{name}: {type(exc).__name__}", status in (400, 413, 422))

class OpenAIChat:
    def __init__(self, client: openai.AsyncOpenAI, model: str):
        self.client, self.name = client, model

    async def complete(self, request: ChatRequest) -> ChatResult:
        try:
            r = await self.client.responses.create(
                model=self.name, instructions=request.system, store=False,
                input=[{"role": m.role, "content": m.text} for m in request.messages],
                max_output_tokens=request.max_output_tokens,
                reasoning={"effort": request.depth},
            )
        except openai.APIError as exc:
            raise translate(self.name, exc) from exc
        if r.status == "failed":
            raise ModelError(f"{self.name}: failed")
        refused = any(p.type == "refusal" for item in r.output
                      if item.type == "message" for p in item.content)
        why = r.incomplete_details.reason if r.incomplete_details else None
        refused = refused or why == "content_filter"
        stop = (Stop.REFUSED if refused else
                Stop.CUT_OFF if r.status == "incomplete" else Stop.DONE)
        return ChatResult(r.output_text, stop, r.usage.input_tokens,
                          r.usage.output_tokens, self.name)
```

### The Claude adapter

Look at the differences: the limit is required, the system text is a separate field, and the answer is a list of blocks where the first one may be thinking, not text.

```python
import anthropic

class ClaudeChat:
    STOPS = {"end_turn": Stop.DONE, "refusal": Stop.REFUSED}

    def __init__(self, client: anthropic.AsyncAnthropic, model: str):
        self.client, self.name = client, model

    async def complete(self, request: ChatRequest) -> ChatResult:
        try:
            r = await self.client.messages.create(
                model=self.name, system=request.system,
                messages=[{"role": m.role, "content": m.text}
                          for m in request.messages],
                max_tokens=request.max_output_tokens,
                output_config={"effort": request.depth},
            )
        except anthropic.APIError as exc:
            raise translate(self.name, exc) from exc
        text = "".join(b.text for b in r.content if b.type == "text")
        stop = self.STOPS.get(r.stop_reason, Stop.CUT_OFF)  # unknown: not complete
        return ChatResult(text, stop,
                          r.usage.input_tokens, r.usage.output_tokens, self.name)
```

One gap: Claude answers 400, not 429, when you reach a spend limit that you set yourself. `translate` calls that a bad request, so there is no fallback. Handle it here if you use such a limit.

### The Gemini adapter

History becomes a list of steps. Thinking tokens are reported in a separate field, so the adapter adds them: they are billed as output. A safety block arrives here as a 400 error, not as an answer.

```python
from google import genai
from google.genai import _interactions      # errors live here in 3.12.0

class GeminiChat:
    STEP = {"user": "user_input", "assistant": "model_output"}

    def __init__(self, client: genai.Client, model: str):
        self.client, self.name = client, model

    async def complete(self, request: ChatRequest) -> ChatResult:
        try:
            r = await self.client.aio.interactions.create(
                model=self.name, system_instruction=request.system, store=False,
                input=[{"type": self.STEP[m.role],
                        "content": [{"type": "text", "text": m.text}]}
                       for m in request.messages],
                generation_config={"thinking_level": request.depth,
                                   "max_output_tokens": request.max_output_tokens},
            )
        except _interactions.APIError as exc:
            raise translate(self.name, exc) from exc
        if r.status == "failed":
            raise ModelError(f"{self.name}: failed")
        used = r.usage
        output = (used.total_output_tokens or 0) + (used.total_thought_tokens or 0)
        stop = Stop.DONE if r.status == "completed" else Stop.CUT_OFF
        return ChatResult(r.output_text or "", stop, used.total_input_tokens,
                          output, self.name)
```

The import from a private module is ugly. In this SDK version, Interactions errors are not subclasses of the public `google.genai.errors.APIError`, so the obvious `except` misses them. This is exactly the kind of detail that should live in **one** file.

### Feature code and fallback

`Fallback` has the same shape as a model, so feature code can't see the difference.

```python
import asyncio

class Fallback:
    name = "fallback"

    def __init__(self, *models: ChatModel, seconds: float = 20):
        self.models, self.seconds = models, seconds

    async def complete(self, request: ChatRequest) -> ChatResult:
        failures = []
        for model in self.models:
            try:
                async with asyncio.timeout(self.seconds):
                    return await model.complete(request)
            except TimeoutError:
                failures.append(f"{model.name}: timeout")
            except ModelError as exc:
                if exc.bad_request:
                    raise
                failures.append(str(exc))
        raise ModelError("all models failed: " + "; ".join(failures))
```

Now the tests, with no key and no network:

```python
async def main():
    ask = ChatRequest("Answer briefly.", (Message("user", "Open on Friday?"),))

    a = FakeModel("a", [ModelError("a: RateLimitError")])
    b = FakeModel("b", ["Yes, until 18:00."])
    result = await Fallback(a, b).complete(ask)
    print(result.model, "|", result.text)

    a = FakeModel("a", [ModelError("a: BadRequestError", bad_request=True)])
    b = FakeModel("b", ["never used"])
    try:
        await Fallback(a, b).complete(ask)
    except ModelError as exc:
        print(exc, "| calls to b:", len(b.seen))

asyncio.run(main())
```

```text
b | Yes, until 18:00.
a: BadRequestError | calls to b: 0
```

The result carries the model name. Log it. Otherwise you can't tell that the backup has served all traffic for a week.

> [!SENIOR]
> Count your retries across layers. The OpenAI and Claude SDKs retry twice by default, and Gemini Interactions makes up to five attempts. With a 20 second limit per model, a user can wait 40 seconds before both fail. When you have a fallback, reduce SDK retries on the first model and set one deadline for the whole request.

### The same idea with LiteLLM

The library ships the adapters and the router. `mock_response` lets you test the routing without a key:

```python
import os
os.environ["LITELLM_LOCAL_MODEL_COST_MAP"] = "True"   # no download at import
from litellm import Router

def entry(name, model, reply):
    return {"model_name": name, "litellm_params": {
        "model": model, "api_key": "test", "mock_response": reply}}

router = Router(
    model_list=[
        entry("chat", "openai/gpt-6-luna", "litellm.RateLimitError"),
        entry("backup", "anthropic/claude-haiku-5-5", "Yes, until 18:00."),
    ],
    fallbacks=[{"chat": ["backup"]}],
    num_retries=0,
)
reply = router.completion(
    model="chat", messages=[{"role": "user", "content": "Open on Friday?"}])
print(reply.choices[0].message.content)  # -> Yes, until 18:00.
```

You trade about 120 lines of your own code for a dependency that supports far more providers, and that must follow every provider's changes.

## Pitfalls and interview traps

> [!TRAP]
> **"With an adapter we can switch providers in one line."** You can switch the *call* in one line. The prompt, the output limits, the cost and the quality need testing again. Say "one line plus an eval run".

> [!TRAP]
> **The lowest common denominator.** An interface that offers only what all three share removes caching, citations and built-in tools. You pay for a strong model and leave much of it unused. Leave a door open: provider options inside the adapter, or direct SDK use for one special feature.

> [!TRAP]
> **`genai.Client().interactions.create(...)` in one line.** In SDK 3.12.0 the temporary client can be cleaned up before the request goes out, and you get "client has been closed". Create the client once, keep it, and pass it to the adapter.

> [!TRAP]
> **Falling back in the middle of a stream.** When half an answer is already on the screen, a second model can't continue the sentence. Fall back only before the first token. After that, show an error with a retry button.

## Interview questions

### Q1. How would you support more than one model provider?

I define a small interface that my feature code uses, for example one `complete` method with my own request and result types. Each provider gets an adapter that translates four things: the request, the answer with token counts, the stop reason and the errors.

SDK types never leave the adapter. That gives me tests with a fake, a place to add logging, and the option to switch.

I keep the interface as small as the features need. And I say clearly what it doesn't give me: the same behaviour. Each model still needs its own tested prompt and an eval run. The code is the easy half of supporting two providers.

### Q2. What is an LLM gateway?

It is a service that stands between my applications and the model providers. Apps call the gateway with one request shape and one internal key. The gateway holds the real keys and forwards the call.

Because all traffic passes there, it can enforce budgets and rate limits, record cost per team, retry, and switch to another provider.

The price is one more service that must stay up. It is also a sensitive one, because it sees every prompt. For one small app I wouldn't start with it.

### Q3. When is this abstraction a mistake?

When I have one provider, one or two calls and no real plan to change. Then I put the SDK call in one module with my own function signature, and stop there. That already gives me most of the value, because moving later means changing one file.

It is also a mistake when the product depends on a special feature, such as a realtime voice API or provider citations. A neutral interface would hide the reason I chose that provider.

The sign of a bad wrapper is that it copies every SDK parameter. Then I maintain a second SDK without documentation. I extract the interface when the second real use appears, not before.

### Q4. Your own adapters, a library or a gateway?

I look at the number of teams, not the number of models. For one app with simple calls, I write adapters: about forty lines each, and no new dependency.

A library helps when I want to try many models quickly, or when I need cost tables and routing without writing them.

A gateway makes sense when several apps or teams share keys and budgets.

I also check features before I choose. If the library or gateway doesn't pass through caching or new parameters, it can cost more than it saves.

### Q5. Which failures should trigger a fallback?

The ones where the request is fine and the provider isn't: timeouts, connection errors, rate limits, 5xx responses, and also billing or key problems, with a loud alert.

A 400 for an invalid schema or an oversized prompt shouldn't. It is my bug, and the second provider either fails the same way or hides the problem.

I don't fall back on refusals, because sending the request around until some model accepts it defeats the safety rules.

A schema validation failure is in between. I first retry the same model with the error message. If a small model often fails, moving up to a larger one is a planned **escalation**, with its own numbers, not an emergency fallback.

### Q6. Why don't prompts transfer between models?

A model's behaviour comes from its training, and each family was trained with different data and preferences. A sentence that makes one model brief can make another cut important facts. Some follow instructions very literally, others fill gaps. Default length, formatting, tool use and refusals all differ.

Also, a prompt often contains fixes for one model's old mistakes. On a new model those lines are noise, or they cause the opposite mistake.

So I store prompts per task and, where needed, per model family. When I move, I start from the clean task description, run the eval set, group the failures and fix those. I don't assume that the old prompt is a good start.

### Q7. How do you test code that uses this interface?

At three levels. Unit tests use a scripted fake: fixed answers, errors and slow replies. They check my logic, such as fallback order, limits and saving. They are fast and run on every commit.

Adapter tests check the translation. I run the real SDK against a mocked HTTP layer with recorded responses, including a cut answer, a refusal and a 429.

Then a few live calls run every night with a small budget, one per provider, to notice when an API changes. They check the shape, not the exact text.

Quality is a separate matter. Evals measure that, per model. A green unit test says nothing about whether the answers are good.

### Q8. What is wrong with this code?

```python
async def ask(prompt):
    for client in (openai_chat, claude_chat, gemini_chat):
        for attempt in range(3):
            try:
                return (await client.complete(prompt)).text
            except Exception:
                await asyncio.sleep(1)
    return "Sorry, something went wrong."
```

It catches everything, so a bug in my own code is retried nine times on three providers. The SDKs also retry, so one click can create dozens of paid requests.

There is no overall deadline, and with slow timeouts the user may wait minutes. A bad request is treated like an outage.

It returns only the text, so nobody sees a cut answer, a refusal or which model replied. And the final string looks like a normal answer. The caller will save it as one.

I would use typed errors, one deadline, fallback only for provider problems, one log line per switch, and an exception at the end.

### Q9. How do you handle features that only one provider has?

I separate the core from the extras. The core interface covers what every provider can do. For a special feature I have three options.

If it is an optimisation, like Claude's cache markers, it stays inside the adapter. The feature code sends "this part is stable", and the adapter decides what to do with it.

If it changes the result, like citations, I add an optional capability, and the code asks the model whether it supports it.

If the whole feature depends on it, like realtime voice, I use that SDK directly in one module and accept the dependency.

What I avoid is a fake version that pretends to work everywhere. It hides the difference until production.

### Q10. Your main provider has been down for ten minutes. What happens in your system?

Ideally, users notice little. The first calls time out, and a circuit breaker opens, so new requests skip the broken provider at once and don't wait. Traffic goes to the backup, with the prompt version that we tested there.

I then watch three things: the backup's rate limits, because we may exceed them within minutes, its cost, and its quality signals.

Features have priorities. The customer chat gets the backup's capacity. The nightly summaries wait in a queue. If the backup fails too, the app shows a clear message and a way to reach a person.

Afterwards I return slowly, starting with a small share of traffic. I also check that answers from both models are marked in our data.

### Q11. A client insists: "No vendor lock-in." How do you respond?

I ask what they are afraid of: price rises, outages, a contract, data rules? Each has a different answer.

Then I explain where the lock-in really sits. The API call is the small part. The bigger parts are the prompts, the eval results, stored embeddings, and server-side state such as conversations kept at the provider.

So I offer what protects them at a fair price. SDK code stays in one module. Prompts and test sets live in their repository. Chats and documents stay in their own database. Once a quarter we run the eval set on a second provider, and write down the result.

Full support for three providers from day one costs real money every month. Most small clients don't need it once they see that list.

### Q12. How do gateways affect security and privacy?

A gateway sees all prompts, all answers and all keys. That is useful, because I can add redaction, budgets and logs in one place. It is also the most attractive target in the system.

So I treat it like a database with customer data. It sits in a private network, admin access is limited, and apps get their own keys with limits, never the provider's key. Logging of message content is off unless someone made a decision about it.

In 2026 one popular gateway had both a malicious package release and a serious injection bug in its key check. So I pin versions by hash and patch quickly. With a hosted gateway, I also need its data terms, because it is one more company that processes our users' data.

## Problem solving

### Problem 1: One tool definition, three shapes

Your code describes a tool once: a name, a description and a JSON schema. Write the translation to the three request shapes.

#### Solution

```python
def tool_for(provider: str, name: str, description: str, schema: dict) -> dict:
    if provider == "claude":
        return {"name": name, "description": description, "input_schema": schema}
    spec = {"type": "function", "name": name,
            "description": description, "parameters": schema}
    if provider == "openai":
        spec["strict"] = True
        spec["parameters"] = {**schema, "additionalProperties": False}
    return spec

schema = {"type": "object", "properties": {"day": {"type": "string"}},
          "required": ["day"]}
for provider in ("openai", "claude", "gemini"):
    print(provider, sorted(tool_for(provider, "opening_hours", "Hours", schema)))
```

```text
openai ['description', 'name', 'parameters', 'strict', 'type']
claude ['description', 'input_schema', 'name']
gemini ['description', 'name', 'parameters', 'type']
```

OpenAI's strict mode also wants every property listed in `required`, and the same two rules in nested objects. The definitions are the easy part. The **loop** differs more. The call's arguments arrive as a JSON string from OpenAI and as an object from the other two. The result must carry the id of the call: `call_id` for OpenAI and Gemini, `tool_use_id` for Claude. If you need tools on several providers, consider a tested library.

### Problem 2: A contract test for every adapter

Write one check that any `ChatModel` must pass, so a new adapter can't forget a rule.

#### Solution

```python
async def check_contract(model: ChatModel) -> list[str]:
    request = ChatRequest("Reply with one word.", (
        Message("user", "Hi"), Message("assistant", "Hello"),
        Message("user", "Name a colour"),
    ))
    r = await model.complete(request)
    rules = {
        "text is a string": isinstance(r.text, str),
        "no empty text when done": r.stop is not Stop.DONE or bool(r.text.strip()),
        "stop is ours": isinstance(r.stop, Stop),
        "tokens counted": r.input_tokens > 0 and r.output_tokens > 0,
        "model name set": bool(r.model),
    }
    return [rule for rule, ok in rules.items() if not ok]

async def contract():
    print(await check_contract(FakeModel("good", ["Blue"])))
    print(await check_contract(FakeModel("bad", ["  "])))

asyncio.run(contract())
```

```text
[]
['no empty text when done']
```

Run it against the fake on every commit, against recorded HTTP responses in CI, and against the live APIs once a night. The second rule is worth its place: a thinking model that spends the whole limit on hidden thinking returns an empty text, and an adapter must report that as cut off.

## Recap

- Feature code depends on a small interface that you own. SDK types stay inside adapters.
- An adapter translates the request, the answer, the stop reason and the errors. The last two make fallback possible.
- Caching, thinking data, tool loops and built-in tools don't translate cleanly. Leave room for provider features.
- Fall back when the provider fails, not when your request is bad, and not on refusals.
- Prompts don't move for free. A backup needs its own tested prompt, an eval run and a little live traffic.
- A gateway centralises keys, budgets and logs, and becomes a very sensitive service.
- For one provider and two calls, one module is enough. Extract the interface when a second use appears.
- Write the fake first. It proves that the interface is small, and it makes tests free.
