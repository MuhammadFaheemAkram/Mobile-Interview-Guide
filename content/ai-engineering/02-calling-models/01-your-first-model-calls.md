---
title: Your First Model Calls
summary: "What happens when your code calls a language model: keys, the same request with OpenAI, Claude and Gemini, reading the answer, stop reasons, usage and spending caps."
level: core
tags: [ai, api, openai, claude, gemini, api-keys]
checked: 2026-12-23
---

## Overview

A **language model** is a program that reads text and writes text. The big ones run on the servers of a company, called the **provider**. OpenAI, Anthropic (Claude) and Google (Gemini) are three providers. You use their models as you use a payment or maps service: you send an HTTP request with a secret key, and you get JSON back.

Here is an everyday case. A clinic receives this message:

> Hi, I have an appointment Tuesday 3pm but my son is ill, can we do Thursday instead? Same doctor please. Sara

You send the message to a model with one instruction: "Summarise this for the reception desk in one short line." A typical answer is "Sara wants to move Tuesday 15:00 to Thursday, same doctor."

That is the whole idea. Everything else in this track, such as chatbots, search over documents and agents, is built from this one call.

Interviewers ask about it because the first call is easy and the details are not. They want to hear that you:

- keep the key on the server,
- check **why** the model stopped before you trust the text,
- know what the call costs,
- have a limit on spending before the feature is public.

## How it works under the hood

### The path of one call

```mermaid
sequenceDiagram
  participant App
  participant API as Your backend
  participant Model as Model provider
  App->>API: Message, with the user session
  API->>API: Check user, length and quota
  API->>Model: Model name, instructions, input, key
  Model-->>API: Text, stop reason, usage
  API->>API: Check, log and save
  API-->>App: Clean answer
```

The app never talks to the provider. Your backend does, because it holds the key and the rules.

The call is slow compared with a database query. A short answer can take about a second, and a long or difficult one can take minutes. The model writes its answer in small pieces called **tokens**. A token is a piece of text, often a short word or part of a word. More tokens means more time and more money.

### The parts of a request

Every provider wants the same few things, with different names:

| Part | OpenAI | Claude | Gemini |
| --- | --- | --- | --- |
| Method | `responses.create` | `messages.create` | `interactions.create` |
| Which model | `model` | `model` | `model` |
| Your rules | `instructions` | `system` | `system_instruction` |
| The input | `input` | `messages` | `input` |
| Longest answer | `max_output_tokens` | `max_tokens`, required | `max_output_tokens` |

- **Rules** are what you, the developer, always want: the job, the tone, the limits. Many people call this text the **system prompt**.
- **Input** is what changes with each call: the customer's message.
- **Prompt** is the general word for all the text you send.

The Gemini output limit goes inside `generation_config`. Google also has an older method, `generate_content`. It still works, and much existing code uses it.

### The parts of a response

```mermaid
flowchart LR
  R["Response"] --> T["Text: may be empty"]
  R --> S["Stop reason: finished or cut"]
  R --> U["Usage: tokens you pay for"]
  R --> I["Request id: for support"]
```

New developers read only the text. A production system reads all four:

- **Text.** It can be empty, and it can stop in the middle of a sentence.
- **Stop reason.** This says why the model stopped writing. "It was finished" is only one of the reasons.
- **Usage.** The number of tokens in and out. This is your bill.
- **Request id.** The provider's support team asks for it. Log it.

Where to find them:

| Part | OpenAI | Claude | Gemini |
| --- | --- | --- | --- |
| Text | `output_text` | `content` blocks | `output_text` |
| Finished | `status` is `completed` | `stop_reason` is `end_turn` | `status` is `completed` |
| Cut by limit | `incomplete` | `max_tokens` | `incomplete` |
| Tokens in | `usage.input_tokens` | `usage.input_tokens` | `usage.total_input_tokens` |

A model can also **refuse** a request. Claude then has the stop reason `refusal`, and OpenAI returns a refusal part in place of text. In both cases the HTTP status is still 200.

### The output limit

The output limit is a hard cut, not a wish. The model doesn't see it as "please be short". It writes normally, and the provider stops it at the limit. To get a short answer, ask for one in the instructions. Use the limit as a safety net against a long, expensive answer.

There is one surprise. Many current models **think** before they answer: they write hidden working notes. On all three providers these notes count towards the output limit, and you pay for them as output. Gemini reports them separately, in `usage.total_thought_tokens`. With a limit of 100 tokens, the model can spend all 100 on thinking and return no text. The Reasoning Models and Thinking topic covers this in depth.

> [!WARNING]
> Don't start with a tiny limit such as 50. Start with room, for example 1,000 to 2,000 tokens for a short task, look at the real usage, and then lower it.

### The key is money

An **API key** is a long secret string that proves who pays. Anyone who holds it can spend your money, from any computer. So:

- Read it from an environment variable. Never write it in code, a notebook or a screenshot.
- Put `.env` in `.gitignore` before the first commit. A key that was pushed once is lost: revoke it, because the git history keeps it.
- Use one key per project and per environment, so that you can switch one off without breaking the others.
- **Never put it in a mobile app or a web page.**

> [!NOTE]
> **Coming from mobile or backend:** an app package can be opened by anyone. A key inside an IPA or APK can be read with free tools, and hiding it in several strings only costs the attacker minutes. TLS doesn't help either, because the owner of the phone can inspect the app's traffic. And when it leaks, you can't change it without a new release. Treat a model key like a payment provider's secret key: server only.

### Two kinds of spending limit

Set a limit on the first day, while the bill is still zero.

| Kind | What it does | Enough? |
| --- | --- | --- |
| Alert | Sends an email, traffic goes on | No |
| Hard limit | Blocks calls when the amount is reached | Yes, as a last wall |

In December 2026 all three providers let you set a monthly limit yourself. OpenAI has it for the organisation, a project or a single key. Claude has it for the organisation or a workspace, and Gemini for a project. New accounts usually also have a cap from the provider, and prepaid credit is a natural limit too.

These limits are not exact. Google says that its billing data can be about 10 minutes late, and OpenAI also says that enforcement is not instant. A fast loop can pass the limit before the wall closes. So your own backend needs its own limit per user. The Tokens, Cost and Budgets topic shows how.

## Code examples

### Set up once

```bash
python -m venv .venv && source .venv/bin/activate
pip install openai anthropic google-genai
export OPENAI_API_KEY="..."      # from your secret store or .env
export ANTHROPIC_API_KEY="..."
export GEMINI_API_KEY="..."
```

You need only one provider to begin. The three clients read these variables by themselves.

### It is only HTTP

An **SDK** is the provider's library. Below it is a plain POST request:

```bash
curl https://api.openai.com/v1/responses \
  -H "Authorization: Bearer $OPENAI_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-6-luna",
    "instructions": "Summarise for the reception desk in one line.",
    "input": "Can we move Tuesday 3pm to Thursday? Sara"
  }'
```

The SDK adds types, retries, timeouts and streaming. Use it, but remember this picture when you debug.

### The same request, three providers

First the shared part:

```python
RULES = "Summarise the message for a clinic's reception desk in one short line."
MESSAGE = """Hi, I have an appointment Tuesday 3pm but my son is ill,
can we do Thursday instead? Same doctor please. Sara"""
```

OpenAI, with the Responses API:

```python
from openai import OpenAI

openai_client = OpenAI()  # reads OPENAI_API_KEY
r = openai_client.responses.create(
    model="gpt-6-luna",
    instructions=RULES,
    input=MESSAGE,
    max_output_tokens=2000,
)
print(r.output_text)
print(r.status, r.usage.input_tokens, r.usage.output_tokens)
```

Claude, with the Messages API. The answer is a **list of blocks**, because one answer can hold thinking, text and tool requests:

```python
import anthropic

claude_client = anthropic.Anthropic()  # reads ANTHROPIC_API_KEY
r = claude_client.messages.create(
    model="claude-haiku-5-5",
    max_tokens=2000,  # required
    system=RULES,
    messages=[{"role": "user", "content": MESSAGE}],
)
print("".join(b.text for b in r.content if b.type == "text"))
print(r.stop_reason, r.usage.input_tokens, r.usage.output_tokens)
```

Gemini, with the Interactions API:

```python
from google import genai

gemini_client = genai.Client()  # reads GEMINI_API_KEY
r = gemini_client.interactions.create(
    model="gemini-helium",
    system_instruction=RULES,
    input=MESSAGE,
    generation_config={"max_output_tokens": 2000},
)
print(r.output_text)
print(r.status, r.usage.total_input_tokens, r.usage.total_output_tokens)
```

The three calls have the same shape. The answers will differ a little, also between two runs of the same code. That is normal: the What a Language Model Does topic explains why.

### Read the answer safely

Never pass raw text on without looking at the stop reason. This small function turns a Claude response into something the rest of your code can trust:

```python
from dataclasses import dataclass
from types import SimpleNamespace as Fake


@dataclass(frozen=True)
class Answer:
    text: str
    finished: bool
    reason: str


def read_claude(response) -> Answer:
    text = "".join(b.text for b in response.content if b.type == "text")
    finished = response.stop_reason == "end_turn" and bool(text.strip())
    return Answer(text, finished, response.stop_reason)
```

Test it with hand-made responses. You need no key for this:

```python
def fake(stop_reason, *texts):
    blocks = [Fake(type="thinking", thinking="")]
    blocks += [Fake(type="text", text=t) for t in texts]
    return Fake(content=blocks, stop_reason=stop_reason)


print(read_claude(fake("end_turn", "Move to Thursday.")))
print(read_claude(fake("max_tokens", "Sara wants to mo")))
print(read_claude(fake("max_tokens")))  # all tokens went into thinking
```

```text
Answer(text='Move to Thursday.', finished=True, reason='end_turn')
Answer(text='Sara wants to mo', finished=False, reason='max_tokens')
Answer(text='', finished=False, reason='max_tokens')
```

What to do when `finished` is false depends on the feature. For a summary, retry once with a higher limit. For a chat, show the text with a "Continue" button. For data that goes into a table, reject it.

### Put your backend in front

The app calls this endpoint, not the provider. The example uses FastAPI, covered in the Python track.

```python
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from openai import AsyncOpenAI
from pydantic import BaseModel, Field

app = FastAPI()
client = AsyncOpenAI(timeout=30)  # one client for the whole process


class Note(BaseModel):
    message: str = Field(min_length=1, max_length=4000)


@app.post("/summaries")
async def summarise(note: Note) -> dict[str, str]:
    r = await client.responses.create(
        model="gpt-6-luna",
        instructions="Summarise for the reception desk in one short line.",
        input=note.message,
        max_output_tokens=2000,
    )
    if r.status != "completed" or not r.output_text:
        raise HTTPException(502, "No complete summary, please try again")
    return {"summary": r.output_text}


print(TestClient(app).post("/summaries", json={"message": "Hi"}).json())
```

Four small decisions matter here. The client is created once, so connections are reused. The input has a maximum length. The app can't choose the model or the instructions, or a stranger would use your endpoint as a free general chatbot. And the user gets a clean error, never half a summary.

Real code adds the login check and a limit per user.

### What did it cost?

Suppose input costs $1 and output $5 per million tokens. Take one call with 420 tokens in and 60 out:

```python
from decimal import Decimal

PER_MILLION = Decimal(1_000_000)


def cost(tokens_in: int, tokens_out: int) -> Decimal:
    return (tokens_in * Decimal(1) + tokens_out * Decimal(5)) / PER_MILLION


one = cost(420, 60)
print(one)                # -> 0.00072
print(one * 200 * 30)     # -> 4.32000
```

One summary costs less than a tenth of a cent. A clinic with 200 messages a day pays about $4.32 a month at these example prices. Log `usage` with every call from the first day, and this sum always uses real numbers.

### First-day errors

| What you see | Usual cause | Fix |
| --- | --- | --- |
| "Missing credentials", before any request | Variable not set in this shell | Export it, or load `.env` |
| 401 | Wrong, deleted or cut key | Copy it again, look for spaces |
| 404 | Typo in the model id, or a retired model | Check the provider's model list |
| 400 on `max_tokens` | Claude needs it | Add it |
| 400 on `temperature` | Current model rejects it | Remove it |
| 429 or 402 on the first call | No credit on the account | Add credit, don't retry |
| 200 with empty text | Limit used up by thinking | Raise the limit or lower the effort |

The 400 on `temperature` is common, because old tutorials set it in every example. **Temperature** is a setting for how random the choice of words is. Many current models no longer accept it.

## Pitfalls and interview traps

> [!TRAP]
> **The key in the app, "only for the first version".** People scan published apps and public repositories for keys automatically. The first version is also the one with no spending limit. Build the small backend endpoint first. It is 30 lines.

> [!TRAP]
> **"HTTP 200 means the answer is good."** A 200 says that the request worked. The text may be cut, empty, a refusal or simply wrong. Check the stop reason in code, and the quality with **evals**, which are tests of how good the answers are.

> [!TRAP]
> **Reading `response.content[0].text` with Claude, or `output[0]` with OpenAI.** The first item can be a thinking or tool block. The code works in the demo and crashes on a harder question. Pick the blocks by type, or use the SDK's text helper.

> [!TRAP]
> **Using the output limit to get short answers.** You get long answers that are cut in the middle. Ask for the length in the instructions, and keep the limit as protection.

> [!TRAP]
> **Copying code from an old article.** Model ids are retired, sometimes within months, and methods change. Check the date of the page, and check the id against the provider's current list.

## Interview questions

### Q1. What happens when your code calls a language model?

My backend sends an HTTP POST to the provider with a key, a model name, my instructions and the user's input. The provider turns the text into tokens, the model generates the answer token by token, and I get JSON back with the text, a stop reason and the number of tokens used.

It feels like any other third-party API, with three differences. It is slow, from about a second to minutes. It costs money per token, so a long input is a cost decision. And the output is not guaranteed: the same request can give different words, and a successful status doesn't mean a correct answer. So around the call I need timeouts, a spending limit, checks on the output, and tests of quality.

### Q2. Why should the API key never be in a mobile app?

Because everything in the app belongs to the person who holds the phone. The package can be unpacked and the traffic inspected, so the key will be found. Then anyone can run their own workload on my bill, and I can't replace the key without a store release.

So the app calls my backend with the user's session. The backend holds the key, checks the user, limits the length and the number of requests, and adds the instructions. That also lets me change the model or the prompt without an app update.

If a provider offers short-lived tokens for a direct connection, for example for live voice, my backend creates one per user session with a short lifetime. The main key still stays on the server.

### Q3. What do you check in the response before you use the text?

First the stop reason: did the model finish, or was it cut by the token limit, or did it refuse? Then that the text isn't empty. Only then do I use it.

I also store the usage numbers, the model name and the request id with the result. Usage gives me cost per feature, and the request id lets the provider's support find the call.

For anything that another program reads, I ask for structured output and validate it. Even then, valid is not the same as correct. The stop reason catches technical failures. Wrong facts need checks against real data, and evals.

### Q4. What does the output token limit do, and how do you choose it?

It is the maximum number of tokens the model may generate, and generation is cut there. It protects me from very long answers. It doesn't make the model write shorter, so I ask for the length in the prompt.

I choose it from data. I start generous, log real usage, and set the limit well above the 99th percentile. If the model thinks before it answers, those hidden tokens count too, so I leave room for them. Otherwise I get an empty or cut answer and still pay for it.

I also alert on the share of answers that hit the limit. If it goes from 0.1% to 3% after a prompt change, something is wrong.

### Q5. How do the OpenAI, Claude and Gemini APIs differ for a simple call?

The idea is the same and the names differ. OpenAI's Responses API takes `instructions` and `input` and gives `output_text`. Claude's Messages API takes `system` and a list of `messages`, requires `max_tokens`, and returns a list of content blocks. Gemini's Interactions API takes `system_instruction` and `input`, with the limits in `generation_config`.

The important differences are the defaults. OpenAI and Gemini store the request on their side unless you turn it off with `store=False`, which matters for privacy. Retry behaviour also differs. I read those defaults before going live, and I keep the provider code in one small module.

### Q6. What is wrong with this code?

```python
import anthropic

client = anthropic.Anthropic(api_key="my-real-secret-key")

def summarise(message):
    r = client.messages.create(
        model="claude-haiku-5-5",
        max_tokens=40,
        temperature=0,
        messages=[{"role": "user", "content": "Summarise: " + message}],
    )
    return r.content[0].text
```

Several things. The key is in the source, so it will end up in git. `temperature` is rejected by current Claude models with a 400. `max_tokens=40` is far too small when the model thinks first, so the text may be cut or missing.

`content[0]` may be a thinking block, which has no `text`. The stop reason is ignored, so a cut summary looks like a good one. And the rules are glued to the customer's text. They should be in `system`, so the two are separate.

I'd fix the key first, and revoke it, since it has already been exposed.

### Q7. A developer pushed a key to a public repository ten minutes ago. What do you do?

Revoke the key now, before anything else. Deleting the commit doesn't help, because bots copy keys within minutes and git keeps history. Then create a new key in the secret store and restart the services.

Next I check the damage: the provider's usage page by key and by hour, and whether stored files or conversations could be read with it. If there is strange usage, I contact the provider's support with the times.

After that, prevention. A secret scanner runs before each commit and in CI, each environment has its own key, and each project has a hard monthly limit. I write it up without blame. The question is why a plain key was on that laptop at all.

### Q8. How do you stop a new AI feature from producing a surprise bill?

With several walls, because each one has holes. At the provider: a separate project with a hard monthly limit, plus an alert at 50% so that I hear about it early.

In my backend: login required, a daily limit of calls or tokens per user, a maximum input length and an output limit. Loops, for example an agent that calls the model again and again, get a maximum number of steps. And there is a switch that turns the feature off without a deploy.

I also calculate the worst case before launch: users times limit times price. If the number frightens me, the limit is too high.

> [!SENIOR]
> Say that provider limits are the last wall, not the first. They act late, and when they act, they stop the feature for **everyone**. A limit per user stops only the user or bug that causes the cost.

### Q9. Would you use the SDK or plain HTTP?

The official SDK, in most cases. It gives me typed responses, streaming, retries with backoff and a sensible connection pool. Writing those again is work with no benefit.

I use plain HTTP when there is no SDK for the language, or in a tiny function where start-up time matters. It's also useful for debugging: if a curl command works and my code doesn't, the problem is on my side.

The risk with an SDK is hidden behaviour. For example, the OpenAI and Claude SDKs wait up to 10 minutes and retry twice by default. For a user looking at a screen, I set both values myself. I also pin the version, because these libraries change quickly.

### Q10. The endpoint works in tests, but 2% of real users get empty answers. How do you investigate?

I look at the logs for exactly those calls: the stop reason, the usage and the input length. My first guess is that the output limit was reached by hidden thinking. Then the stop reason says so, and output tokens are equal to the limit. Hard or long questions think more, which is why tests with short questions never showed it.

Other candidates are refusals, or code that reads only the first block.

The fix for the first case is a higher limit or a lower thinking effort. Then I add a check, so an empty answer is counted and becomes a clear error or one retry. If the logs don't have the stop reason, I add that first, because without it I'm guessing.

### Q11. A client says: "The model is just an API, so this feature is two days of work." What do you answer?

The call is an afternoon, and I'd say so. A demo in two days is realistic and a good idea.

A product needs the parts around it: a backend that protects the key, limits against abuse, handling of slow and failed calls, a privacy decision about what we send, and a way to measure whether answers are good. I'd show five real messages where the demo is wrong.

Then I offer steps. A small internal version for the reception staff, who can see and correct mistakes, goes first. We measure for two weeks how often they edit the summary, and decide with that number whether customers should see it directly.

> [!SENIOR]
> Agree on a number for "good enough" before you build, for example "staff change fewer than 1 in 10 summaries". Without it, the project has no end, because a model is never perfect.

### Q12. What do you log for each model call, and what not?

I log the time, feature, user or tenant id, model name, prompt version, input and output tokens, stop reason, duration, request id and the calculated cost. With these I can answer "why was the bill higher?" and "which version was slow?".

I'm careful with the text itself. Prompts and answers often hold personal data. A clinic's messages contain health information, so I don't put them in the general log. If we need examples to improve quality, they go to a separate store with limited access, a short retention time and names removed.

The key and full request headers never go to a log.

## Problem solving

### Problem 1: Retry once when the answer was cut

Write `ask(call, limit)`. `call(limit)` returns an object with `text` and `reason`. If the answer was cut by the limit, try **once** more with four times the limit, but never above 8,000. If it is still not complete, raise an error. Test it without a model.

#### Solution

```python
from collections.abc import Callable
from typing import NamedTuple


class Reply(NamedTuple):
    text: str
    reason: str  # "end_turn", "max_tokens" or "refusal"


class IncompleteAnswer(Exception):
    pass


def ask(call: Callable[[int], Reply], limit: int, ceiling: int = 8000) -> str:
    reply = call(limit)
    if reply.reason == "max_tokens" and limit < ceiling:
        reply = call(min(limit * 4, ceiling))
    if reply.reason != "end_turn" or not reply.text.strip():
        raise IncompleteAnswer(reply.reason)
    return reply.text


def model(limit: int) -> Reply:  # needs 900 tokens for this question
    print("called with", limit)
    return Reply("Thursday", "end_turn") if limit >= 900 else Reply("", "max_tokens")


print(ask(model, 500))
try:
    ask(lambda limit: Reply("", "refusal"), 500)
except IncompleteAnswer as error:
    print("failed:", error)
```

```text
called with 500
called with 2000
Thursday
failed: refusal
```

Points to say out loud:

- The retry is only for the cut case. A refusal with a higher limit is the same refusal, paid twice.
- One retry and a ceiling keep the worst case small and known.
- You pay for the first attempt as well. If the retry happens often, raise the first limit.

### Problem 2: The worst case of a public endpoint

A travel agency puts a trip assistant on its website without login. One call uses up to 3,000 input and 1,000 output tokens. Prices are $1 and $5 per million. Normal use is 500 calls a day. A script can send 20 calls per second. What does a normal month cost, and what does one night (10 hours) of abuse cost? What do you change?

#### Solution

```python
def dollars(calls: int, tokens_in: int = 3000, tokens_out: int = 1000) -> float:
    return calls * (tokens_in * 1 + tokens_out * 5) / 1_000_000


print("one call:  ", dollars(1))
print("month:     ", dollars(500 * 30))
print("one night: ", dollars(20 * 3600 * 10))
print("with limit:", dollars(3000))
```

```text
one call:   0.008
month:      120.0
one night:  5760.0
with limit: 24.0
```

Less than a cent per call looks harmless. But one night of abuse costs as much as four years of normal use.

Changes, in this order:

1. A total limit in the backend: at most 3,000 calls a day for the public feature. The worst day is now $24. Afterwards the page shows a contact form.
2. A limit per visitor (IP address plus a signed cookie), so one visitor can't use up everybody's share.
3. A hard monthly limit at the provider for this project, for example $200.
4. Shorter input, and a cheaper model if the quality holds.

The total limit comes first, because a clever script can't walk around it, and it acts on the same day.

## Recap

- A model call is an HTTP POST with a key, a model, your rules and the user's input. The answer has text, a stop reason, usage and an id.
- The key stays on your server. Never in an app, a page or git. If it leaks, revoke it first.
- OpenAI, Claude and Gemini share one idea with different names. Claude requires `max_tokens` and returns blocks.
- HTTP 200 is not success. Check the stop reason and that the text isn't empty.
- The output limit cuts, it doesn't shorten. Hidden thinking counts towards it.
- Ask for the length in the instructions, and set the limit from real usage.
- Log tokens, model, prompt version, stop reason, duration and request id from the first day.
- Set a hard limit at the provider, and a limit per user in your backend. An alert is not a limit.
