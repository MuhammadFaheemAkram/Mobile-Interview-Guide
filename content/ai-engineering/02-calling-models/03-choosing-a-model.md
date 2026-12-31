---
title: Choosing a Model
summary: "How to pick a model with evidence: hard limits first, then a small test on your own cases, with a dated price table for OpenAI, Claude and Gemini."
level: core
tags: [ai, models, pricing, evaluation]
checked: 2026-12-23
---

## Overview

A property manager cuts the bill for a language model from $100 to $5 a month, and the office has more work than before. The model sorts 10,000 messages from tenants. The switch to a smaller one was tested with five messages, and both models got all five right. After a month:

```text
         model bill   in the wrong folder
before   $100         300 of 10,000
after    $5           1,000 of 10,000
```

Somebody must move 700 more messages. At one minute each, that is nearly 12 hours a month, to save $95. The team had compared the price of a call, and never the price of a mistake.

Each provider sells a small, a middle and a large model, and prices differ by up to a factor of 80 between the smallest and the largest in December 2026. The largest is usually the most capable, but for sorting messages you may pay for power you don't use. It is like choosing between a bicycle, a van and a truck: first ask how heavy the parcels are.

Interviewers ask "how would you choose a model?" because the answer shows how you work. A weak answer names a favourite. A strong answer goes: **requirements, a shortlist, a test on our own data, a decision that is written down, and a date to check it again.**

## How it works under the hood

### Hard limits first, wishes second

Some requirements remove a model from the list, whatever its quality. Check these first, because it takes minutes:

- **Data rules:** may this data leave the company or the country? Is the provider's retention time acceptable?
- **Input type:** do you need images, PDFs or audio?
- **Size:** does the largest input fit in the context window?
- **Features:** structured output, tool calling, batch.
- **Speed:** a voice assistant can't wait eight seconds.
- **Availability:** is the provider offered in your users' region?

Only the models that survive compete on quality, cost and speed.

```mermaid
flowchart TD
  A["Write requirements"] --> B["Remove models that break a hard limit"]
  B --> C["Shortlist 2 to 4 models"]
  C --> D["Test them on your own cases"]
  D --> E["Choose the cheapest that is good enough"]
  E --> F["Write it down with a review date"]
  F -->|new model or price| C
```

### The tiers

Names change every few months. The tiers stay:

| Tier | Good at | Typical use |
| --- | --- | --- |
| Small | Short, clear, checkable tasks | Sorting, extracting, routing, short replies |
| Middle | Most product work | Chat with documents, tool calling, drafting |
| Large | Many steps, unclear problems, code | Agents, planning, difficult analysis |
| Open-weight | Running on your own machines | Strict privacy, special cases, very high volume |

"Reasoning model" used to be a tier of its own. Now most models can think before they answer, and you set how much. So you really choose a **pair**: model and effort level. A middle model with low effort and a small model with high effort are both candidates.

### What pulls against what

You can't maximise everything:

- **Quality against cost and speed.** Larger models and more thinking cost more and take longer.
- **Price per token against price per result.** A cheap model that fails one time in five costs staff time, retries and trust.
- **Privacy against effort.** Running your own model keeps the data at home, but you now operate a GPU service.
- **Context size against price and attention.** A window of a million tokens is allowed, not free, and accuracy may drop in very long inputs.

> [!NOTE]
> **Coming from mobile or backend:** this is like choosing a cloud instance. You don't take the largest machine. You measure your load, choose the smallest that holds it with some reserve, and check again when traffic or prices change.

### Why public benchmarks aren't enough

A **benchmark** is a public set of test questions. Provider pages are full of them. They are useful for a shortlist, but they have known problems:

- **The questions aren't yours.** Graduate physics says little about your return policy.
- **Contamination:** the questions are public, so they may be in the training data.
- **Mistakes in the test.** In February 2026 OpenAI stopped reporting a popular coding benchmark, SWE-bench Verified. In an audit of 138 of its hard problems, 59.4% had flawed tests or descriptions.
- **Saturation:** when all top models score close to the maximum, the difference is noise.
- **Different set-ups.** Agent scores depend on the tools and the effort level around the model, not only on the model.

One line to remember: **benchmarks make the shortlist, your own cases make the decision.**

### Prices and models, 23 December 2026

These tables will age quickly. Read them to learn the **shape** of the market, and open the provider's price page before you calculate. All prices are US dollars per million tokens for normal requests. "Cached" is the price for a repeated beginning of the prompt.

**OpenAI** (context about 1 million tokens for all four)

| Model | Input / output | Cached | Typical role |
| --- | --- | --- | --- |
| `gpt-6-luna` | 0.10 / 0.50 | 0.01 | Small, high volume |
| `gpt-6.1-terra` | 1.00 / 5.00 | 0.05 | Images, computer use |
| `gpt-6.2-sol` | 2.00 / 10.00 | 0.10 | Recommended start |
| `gpt-6.3-astra` | 8.00 / 40.00 | 0.40 | Hard multi-step work |

**Claude** (context 1 million tokens)

| Model | Input / output | Cached | Typical role |
| --- | --- | --- | --- |
| `claude-haiku-5-5` | 0.10 / 0.50 | 0.01 | Small, high volume |
| `claude-sonnet-5-6` | 2.00 / 10.00 | 0.10 | Middle |
| `claude-opus-5-6` | 4.00 / 20.00 | 0.20 | Large |
| `claude-fable-5-2` | 8.00 / 40.00 | 0.20 | Hardest long tasks |

**Gemini** (context about 1 million tokens)

| Model | Input / output | Cached | Typical role |
| --- | --- | --- | --- |
| `gemini-3.5-flash-lite` | 0.30 / 2.50 | 0.03 | Cheapest and fastest |
| `gemini-3.8-flash`, to 31 Dec 2026 | 0.75 / 3.75 | 0.075 | Middle, older line |
| the same, from 1 Jan 2027 | 1.50 / 7.50 | 0.15 | |
| `gemini-helium` | 1.50 / 7.50 | 0.075 | High volume, images |
| `gemini-4-hydrogen` | 1.50 / 7.50 | 0.075 | Same price as Helium |
| `gemini-4-neon` | 3.00 / 15.00 | 0.15 | Complex coding |
| `gemini-4-carbon` | 4.00 / 20.00 | 0.20 | Hardest long tasks |

The small print can matter more than the table:

- **Long prompts cost extra at some providers.** With the OpenAI models, a prompt above 272,000 tokens makes the **whole** request 2 times (input) and 1.5 times (output) as expensive. With Claude Haiku 5.5, prompts above 100,000 tokens cost 0.50 / 2.50. The Gemini 4 models keep one price.
- **Prices have dates.** `gemini-3.8-flash` costs 0.75 / 3.75 until 31 December 2026 and exactly double from 1 January 2027. The code doesn't change, only the bill.
- **Writing to the cache can cost more** than normal input. The Caching topic has the rules.
- **Thinking tokens are billed as output** everywhere.
- **Batch jobs cost half** at all three, if you can wait up to a day.

> [!WARNING]
> You can't compare token prices of two providers directly. Each has its own way of cutting text into tokens, so the same page may be 1,000 tokens for one and 1,200 for another. Compare the cost of **your request**, taken from the usage numbers of real calls.

### Free tiers and what you pay with

| Provider | Free use | Your data |
| --- | --- | --- |
| Gemini API, free | Several models, limits per project | Used to improve products, people may read it |
| Gemini API, paid | No | Not used to improve products |
| OpenAI API | Small free level, no flagship models | Not used for training unless you agree |
| Claude API | See the current terms | Not used for training by default in commercial use |

The first row is the important one. The free Gemini tier is good for learning with invented data. The terms say not to send personal or confidential data. For users in the European Economic Area, the UK or Switzerland, an app must use the paid service.

"Not used for training" isn't the same as "not stored". OpenAI keeps logs for abuse checks for up to 30 days, and some of the newest Claude models require 30 days of storage. If a client needs zero retention, that is a hard limit to check **before** the test.

### Open-weight models as a candidate

With an **open-weight** model you can download the model file and run it yourself, or rent it from many hosts. Well-known families in late 2026 are Qwen, DeepSeek, Mistral, Gemma and gpt-oss.

Consider one when data must not leave your network, when you need a version that nobody can retire, or when the volume is huge and steady. For a solo developer, a hosted small model is nearly always cheaper than a rented GPU that waits for requests at night. Check the licence too: open weights doesn't always mean free for every use. The Open-Weight Models topic has the details.

### Start big or start small?

Both have a logic:

- **Start with a strong model** when you don't know if the task is possible. If the strong model fails, the problem is your data or your prompt. When it works, step down until quality drops.
- **Start with a small model** when the task is known to be simple and the volume is high. Step up only for the cases that fail.

Either way, the test set comes first. Without it, "it still works with the cheaper model" is only a feeling.

> [!SENIOR]
> Plan the exit on the first day. Models retire, often within one or two years. One model from October 2026 was withdrawn after nine weeks, and its requests were sent to another model. Keep the model name in config, pin exact versions where they exist, subscribe to the deprecation page, and keep the test set ready. Then changing a model is a day of work, not a project.

## Code examples

### A small bake-off

A bake-off compares candidates on the same cases. You need three numbers for each: quality, cost and waiting time. Look at difficult cases separately, because easy ones hide the differences.

Three fakes with invented behaviour play the models here, so the code runs without a key:

```python
from collections.abc import Callable
from dataclasses import dataclass

@dataclass(frozen=True)
class Reply:
    text: str
    tokens_in: int
    tokens_out: int
    seconds: float

@dataclass(frozen=True)
class Candidate:
    name: str
    price_in: float          # dollars per million tokens
    price_out: float
    call: Callable[[dict], Reply]

CASES = [{"id": i, "expected": "refund", "hard": i % 5 == 0} for i in range(50)]

def fake(fails: Callable[[dict], bool], tokens_out: int, seconds: float):
    def call(case: dict) -> Reply:
        text = "other" if fails(case) else case["expected"]
        return Reply(text, 600, tokens_out, seconds + case["id"] % 7 * 0.1)
    return call
```

```python
CANDIDATES = [
    Candidate("small", 0.1, 0.5, fake(lambda c: c["hard"], 60, 0.6)),
    Candidate("middle", 2, 10, fake(lambda c: c["id"] in (5, 10), 90, 1.2)),
    Candidate("large", 8, 40, fake(lambda c: c["id"] == 5, 400, 4.0)),
]

def bake_off(candidate: Candidate) -> str:
    replies = [(case, candidate.call(case)) for case in CASES]
    right = [case for case, reply in replies if reply.text == case["expected"]]
    hard = sum(case["hard"] for case in CASES)
    cost = sum(r.tokens_in * candidate.price_in + r.tokens_out * candidate.price_out
               for _, r in replies) / 1_000_000
    slow = sorted(r.seconds for _, r in replies)[int(len(replies) * 0.95)]
    return (f"{candidate.name:<7} {len(right)}/{len(CASES)}  "
            f"hard {sum(c['hard'] for c in right)}/{hard}  "
            f"${cost / len(CASES) * 1000:>6.2f} per 1,000  p95 {slow:.1f} s")

for candidate in CANDIDATES:
    print(bake_off(candidate))
```

```text
small   40/50  hard 0/10  $  0.09 per 1,000  p95 1.2 s
middle  48/50  hard 8/10  $  2.10 per 1,000  p95 1.8 s
large   49/50  hard 9/10  $ 20.80 per 1,000  p95 4.6 s
```

p95 is the time that 95% of the requests stay under. How would you read this table?

- The small model is excellent, except for the hard cases, where it fails completely. The average (80%) hides that.
- The large model costs about ten times as much as the middle one and solves one more case out of 50. That difference can be luck.
- So the real choices are "middle" or "small for easy cases, middle for hard ones". The second is called **routing**.

### Plugging in real models

A real candidate is a function that calls an SDK and returns the four values of a `Reply`: text, input tokens, output tokens and seconds. Here is one for Claude. For OpenAI and Gemini only the call and the field names change.

```python
import time
import anthropic

client = anthropic.Anthropic()          # reads ANTHROPIC_API_KEY

def haiku(case: dict) -> tuple[str, int, int, float]:
    start = time.perf_counter()
    r = client.messages.create(
        model="claude-haiku-5-5",
        max_tokens=1024,                # includes thinking tokens
        output_config={"effort": "low"},
        system="Answer with one word: refund, repair or other.",
        messages=[{"role": "user", "content": case["message"]}],
    )
    text = "".join(b.text for b in r.content if b.type == "text")
    seconds = time.perf_counter() - start
    return text.strip().lower(), r.usage.input_tokens, r.usage.output_tokens, seconds

print(haiku({"message": "I want my money back for order 118."}))
```

| | OpenAI | Gemini |
| --- | --- | --- |
| Call | `client.responses.create` | `client.interactions.create` |
| System text | `instructions` | `system_instruction` |
| Text | `r.output_text` | `r.output_text` |
| Input tokens | `r.usage.input_tokens` | `r.usage.total_input_tokens` |

Keep the bake-off fair:

1. **Same cases, same grader**, and hide the model name from human graders.
2. **Set the effort explicitly.** The defaults differ between models.
3. **Adapt the prompt a little for each model.** A prompt polished for one can put the others at a disadvantage.
4. **Repeat each case** three to five times, because answers vary.
5. **Use at least 50 cases**, better 200, with the hard and strange ones included.

### Write the decision down

A short record saves the same discussion in six months. An example for a language school:

```text
Decision: model for sorting parent emails                  Date: 2026-12-23
Limits:   no storage over 30 days, under 3 s at p95, under $20 per month
Tested:   120 real emails (names removed), 4 candidates, 3 runs each
Result:   small model, low effort: 96% correct, p95 1.4 s, about $4 per month
          middle model: 97% correct, about $70 per month
Choice:   small model. The 1 point difference is inside the noise.
Weak spot: emails that mix two topics (7 of 11 correct). These go to a person.
Fallback: small model of a second provider, same test: 94%.
Review:   when the provider announces a retirement, or on 2027-06-01.
```

## Pitfalls and interview traps

> [!TRAP]
> **"We use the best model."** Best at what? Say the task, the measurement and the limit on cost and time. A fixed favourite is the weakest possible answer.

> [!TRAP]
> **Choosing by price per token.** Thinking, retries, long prompts and human corrections change the order. Compare the cost of one correct result.

> [!TRAP]
> **Testing with five friendly examples.** Every model passes. Take real inputs, with typing errors, mixed languages, empty messages and questions outside the topic.

> [!TRAP]
> **Sending client data to a free tier "just for the test".** That may be a breach of contract, and with some providers the data improves their products. Use invented or cleaned data, or a paid account with the right terms.

> [!TRAP]
> **Using an alias like "latest" in production.** The model behind it can change overnight, with other behaviour and another price. Pin the exact id and move on purpose.

## Interview questions

### Q1. How do you choose a model for a new feature?

I start with the requirements, not the models: what goes in, what comes out, how a mistake hurts, how fast it must be, what it may cost and where the data may go. The hard limits remove some candidates at once.

Then I take two to four models from different tiers and run them on 50 to 200 real cases, with the same grader. I compare quality on easy and hard cases, cost per correct result and the slow end of the response time. I pick the cheapest model that is good enough, write the decision down with a fallback, and repeat the test when prices or models change.

### Q2. When is a small model the right choice?

When the task is short, clear and checkable: sorting, extracting fields, detecting a language, routing a request, a short reply from a given text. High volume and fast answers are further reasons.

In December 2026 a small model can cost 20 times less per token than the middle one of the same provider. So I ask the reverse question: what evidence do I have that the small one isn't enough? If it fails only for a recognisable group, such as very long messages, I send that group to a larger model. I avoid small models for long tool chains, since a small error rate per step adds up.

### Q3. What do you think of public benchmarks?

They are a filter. If a model is far behind on tool-calling benchmarks, I probably won't test it for an agent. But I never choose with them alone.

The questions differ from ours, some leaked into training data, and several well-known tests contain wrong or broken items. When top models are all near the maximum, one or two points mean nothing. Agent benchmarks also depend on the tools and settings around the model. So a leaderboard gives me three names, and our own 100 cases give me the answer. That set is also something competitors don't have.

### Q4. What do you check about data before you send anything to a provider?

Four things. Is the data used for training or product improvement? How long is it stored, and can it be reduced? Where is it processed? And do we have a contract, normally a data processing agreement, that covers personal data?

The free tiers need extra care. With the Gemini API, unpaid use allows Google to use the content and have people read it, while paid use doesn't. I also reduce what we send: a model that sorts complaints doesn't need the customer's name. Then I note the answers in the decision record, because the client's lawyer will ask later.

### Q5. Should you start with a large or a small model?

If I don't know whether the task is possible, I start large. A failure of the strongest model tells me that my prompt or data is the problem, not the size. Once it works and I have a test set, I step down one tier at a time until quality drops, and stay one step above.

If the task is clearly simple, such as sorting messages into five groups, I start small, because the volume makes the price important. What matters more than the direction is that a test set exists before the first step. Otherwise nobody can say what the cheaper model lost.

### Q6. What is wrong with this comparison?

```text
We tested three models with our production prompt (tuned for model A for 4 months).
20 questions, one run each, default settings.
A: 18 correct   B: 17 correct   C: 15 correct
Conclusion: A is the best model. We keep it.
```

The prompt favours A, because it was tuned for A. B and C deserve a few hours of adaptation. The default settings differ, so one model may have thought much more than another, and the table hides cost and time. With 20 questions and one run, 18 against 17 says nothing, and even 15 can be bad luck.

I would use 100 or more cases, several runs, explicit effort levels, and report cost and p95 next to quality. If B turned out equal at a fifth of the price, "we keep A" would be an expensive conclusion.

### Q7. A provider announces that your model will shut down in 60 days. What do you do?

First I list where it is used, including batch jobs, tests and old app versions that send a model name. Then I run our test set on the suggested replacement and on one alternative. I expect differences: other defaults, parameters that are rejected, another tone, more tokens for the same text.

I adapt prompts where the tests fail, then release to a small share of traffic, compare quality, cost and errors, and increase step by step. The old model stays as the way back until its last week. If this takes more than a few days, I improve the preparation: names in config, one wrapper around the SDK, and a test set that anyone can run.

### Q8. How does the context window influence the choice?

First as a hard limit: the largest real input plus the answer and the thinking must fit. Most current models of the big providers offer about a million tokens, so this removes fewer models than it used to.

Then as a cost question. Filling the window is expensive, and some providers charge a higher rate above a limit, for the whole request. Quality can also drop when the important sentence hides in 500 pages. So a large window isn't a reason to send everything. If I need 5 pages out of 500, I search for them first. I choose a model for its window only when one document really must be read as a whole.

### Q9. (Senior) When would you recommend self-hosting an open-weight model to a client?

When there is a reason that money or effort doesn't solve otherwise: data that legally can't go to a third party, a site without internet, a need to keep one exact version for years, or a steady volume large enough to keep GPUs busy.

Then I calculate the full cost: machines, a second one for failures, updates, monitoring and somebody on call. Against that I put a hosted small model, whose price is often hard to beat. A good middle way is an open-weight model at a hosting company in the right region. The client avoids running GPUs and can still move the same model elsewhere. For a small business without technical staff, I nearly always advise against running their own.

### Q10. (Senior) How do you design for the fact that models and prices change every few months?

I treat the model as a dependency that will be replaced. The id, effort and output cap live in config for each feature. Calls go through one thin internal interface, so a change touches one file. Every request logs model, tokens, cost and prompt version.

The key asset is the test set with real cases. When a new model appears, a script runs it and prints quality, cost and time beside the current one. We look at this once per quarter, or when a retirement is announced, not for every press release. And I don't build features on a trick that only one version can do, unless the gain is large and we accept the risk in writing.

### Q11. (Senior) The product owner wants the largest model because "quality is our brand". The budget says no. How do you solve it?

I change the discussion from models to cases. We take 100 real conversations and grade them blind for the middle and the large model. Usually most look the same to the reader, and a few differ.

Then I offer options with numbers: the large model for all, the middle for all, or the middle by default and the large one for the kinds of request where it won. I add the monthly cost and the waiting time to each, since a slow answer is also a quality problem. The product owner decides, with facts. I also say what else improves quality for that money, for example cleaning the help articles, which often helps more than a bigger model.

### Q12. Do you use one model or several in a product?

I begin with one, because each extra model adds prompts, tests, limits and failure cases. I add a second when the data shows a clear reason: a cheap model for a high-volume step, a strong one for a small share of difficult requests, or a fallback at another provider.

Different tasks can have different models without trouble, for example a small one for titles and a middle one for the chat. Switching inside one conversation is harder. The prompt cache is lost, thinking data usually can't move between models, and the tone may change. So I decide per task or at the start of a conversation, not from message to message.

## Problem solving

### Problem 1: Which model is really cheaper?

A clinic sorts 20,000 messages per month. The small model costs $0.0002 per message and is right in 88% of cases. The large one costs $0.0120 and is right in 97%. A wrong result costs a member of staff one minute, which is $0.50. Which one is cheaper in total? What if the small model improves to 95% after better category descriptions?

#### Solution

```python
from decimal import Decimal as D

def monthly(price: str, right: str, messages=20_000, fix=D("0.50")):
    model_cost = messages * D(price)
    staff_cost = messages * (1 - D(right)) * fix
    return model_cost, staff_cost, model_cost + staff_cost

for name, price, right in [("small", "0.0002", "0.88"),
                           ("large", "0.0120", "0.97"),
                           ("small, better text", "0.0002", "0.95")]:
    model, staff, total = monthly(price, right)
    print(f"{name:<19} model ${model:>4.0f} + staff ${staff:>5.0f} = ${total:>5.0f}")
```

```text
small               model $   4 + staff $ 1200 = $ 1204
large               model $ 240 + staff $  300 = $  540
small, better text  model $   4 + staff $  500 = $  504
```

The large model costs 60 times more per message and is still cheaper, because corrections by people dominate. After the improvement, the small model wins, although it is still less accurate.

Two lessons for the interview. Put the cost of mistakes in the calculation. And try better descriptions before a bigger model: a few hours of work moved the result more than the price list. Also ask whether all mistakes cost the same. An urgent message in the wrong folder isn't a matter of $0.50.

### Problem 2: Shortlist for three features

A travel agency wants: (a) a public chat that answers from 40 pages of travel rules, (b) reading passport photos for bookings, (c) 200,000 short hotel descriptions translated once. Name the hard limits and a starting candidate for each.

#### Solution

| Feature | Hard limits | Start with |
| --- | --- | --- |
| Chat | First words within 2 s, paid terms, sources shown | Small and middle tier, low effort |
| Passports | Very sensitive data, retention, image input | Question the idea first |
| Translation | Good in the target languages, no time pressure | Small model, batch at half price |

**Chat:** 40 pages are perhaps 25,000 tokens. They fit in the prompt, and caching makes the repeated part cheap. Test with 100 questions, including some that the rules don't answer.

**Passports:** a general model isn't the obvious tool. A specialised document reader, perhaps on the phone, keeps the data local. If a model is used, retention terms and the client's legal advice decide, before any quality test.

**Translation:** compare 200 descriptions per language, graded by a speaker. The job runs once, so even a middle model may be affordable. Calculate the total for both before you argue about quality.

## Recap

- Requirements first. Hard limits such as data rules, input type and speed remove models before any test.
- Think in tiers. Names and prices change, the shape stays: small for simple volume, middle for most work, large for hard tasks.
- You choose a pair: model and effort level.
- Benchmarks make the shortlist. Your own 50 to 200 cases make the decision.
- Compare quality on hard cases, cost per correct result and p95 time.
- Read the small print: long-prompt rates, cache writes, thinking tokens, end dates of prices.
- Free tiers may use your data. Never send client data there.
- Keep model names in config, record the decision, name a fallback and set a review date.
