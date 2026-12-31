---
title: Cost Control
summary: "Find out where the model money goes, cut it in the right order without hurting quality, and build the budgets and switches that stop a bad day from becoming a big bill."
level: senior
tags: [ai, cost, budgets, optimisation, production]
checked: 2026-12-23
---

## Overview

A delivery company has three AI features: a customer chat, a sorter for incoming emails, and nightly summaries of driver reports. After four months, the bill is $1,800 per month and rising. The manager asks: "Can we halve it?"

The bad answer is "we'll take a cheaper model". Perhaps the model is the right one, and the money goes into something nobody looks at, such as the same 4,000 tokens of rules sent 10,000 times a day.

The Tokens, Cost and Budgets topic explains how to calculate a price. This topic is about a system that already runs: **measure, cut in the right order, prove that quality holds, and limit the damage of a bad day**. Interviewers ask this as a story: "The bill doubled. What do you do?"

## How it works under the hood

### First find the money

A total number doesn't help. You need the cost split by four things:

- **Feature**: chat, sorter, summaries.
- **Kind of token**: fresh input, cached input, output, thinking.
- **User or customer**: is it everyone, or a few?
- **Result**: how much went into answers that failed, were repeated or cancelled?

This is possible only if every model call is stored with these fields. Provider dashboards show models and keys, not your features. A cheap first step is one key or project per feature.

Usually the result is uneven. One feature makes most of the cost, and inside it, one kind of token. Work there and ignore the rest.

### The number that matters: cost per successful task

**Cost per successful task** is all model money divided by the tasks that really worked.

Suppose model A costs $0.010 per attempt and solves 95%. Model B costs $0.006 and solves 60%. Per solved task, that is $0.0105 against $0.0100. Nearly the same, and B leaves 40% of the customers without an answer. If a person then handles each failed case for $2, B is far more expensive.

So cheaper calls can make a more expensive product.

### The levers, in order

Sort them by risk for quality, not by size. The first ones don't change what the model sees or writes.

| Lever | Typical place | Risk for quality |
| --- | --- | --- |
| 1. Stop waste: retries, unused calls | Everywhere | None |
| 2. Prompt cache | Long fixed instructions | None |
| 3. Batch, half price | Work that can wait | None, only slower |
| 4. Trim the context | Tool results, history | Small, test it |
| 5. Shorter output | Chat, summaries | Small, test it |
| 6. Lower effort | Simple tasks | Real, test it |
| 7. Smaller model, or a cascade | Simple or checkable tasks | Real, test it |

```mermaid
flowchart TD
  A["Split the bill by feature and token kind"] --> B["Take the largest part"]
  B --> C["Apply one lever"]
  C --> D{"Test set still good?"}
  D -->|yes| E["Release to 10 percent, compare"]
  D -->|no| F["Undo it"]
  E --> A
  F --> A
```

One lever at a time. If you change three things at once and quality falls, you don't know why.

### Trim what goes in

The largest waste is often a **tool result**. The model asks for the status of one parcel, and the backend returns the full record: 80 fields, internal codes, the complete history. The model needs six of them. And in a chat, this result is sent again on every later turn.

Other places to look: tools that this feature never uses, ten retrieved documents where three are enough, examples in the prompt that no longer help.

Trimming can also make things **worse**. If the model has to ask again for the missing field, you pay for one more call. So measure the whole task, not one request.

### Shorten what comes out

Output costs about five times more per token than input. A **shape** works best: "One sentence with the answer. Then the next step, if there is one."

The output limit is a safety net, not a way to save. The model doesn't know it. When the limit is hit, the answer is cut, and you paid for something you can't use.

### Routing and cascades

- **Routing**: decide first, then call one model. Easy requests go to a small model.
- **Cascade**: always call the small model first. If a check fails, call the large one.

A cascade needs a check that really notices bad answers: a schema, a calculation, a lookup in the database. Without it, you only add mistakes. The Classification and Routing topic builds both.

### Budgets and switches

Optimising lowers the normal bill. Limits stop the abnormal one. Think of the fuses in a house: you don't save electricity with them, but the house doesn't burn.

| Fuse | Reacts to |
| --- | --- |
| Limit per task: calls and dollars | An agent in a loop |
| Limit per user and day | A script, a heavy user |
| Saver mode per feature | A month that runs over its plan |
| Off switch per feature | A bug, an attack |
| Spending limit at the provider | Everything you forgot |

**Saver mode** is a cheaper version that still works: a smaller model, shorter answers, fewer documents. It's better than switching off, and it must be tested in advance.

### Free tiers attract abuse

If your product gives away free AI answers, somebody will take them in bulk: with many accounts, with a script, or by using your support bot to write their homework. What helps:

- Require an account, and give new accounts a small allowance that grows with trust.
- Limit the input length and the output length. A support question doesn't need 20,000 tokens.
- Set one **total** budget for all free users together. This is the only limit that many fake accounts can't escape.
- On mobile, check that requests come from your real app: App Attest on iOS, Play Integrity on Android.
- Keep the assistant on its topic. It then has little value as a free general chatbot.

> [!NOTE]
> **Coming from mobile or backend:** it is the SMS bill problem. Anyone who has seen a login form send 50,000 paid text messages at night knows why per-user limits, a total limit and an off switch belong into version one.

## Code examples

### Where does the money go?

A small table with one row per model call. The test data has one very active user and some failed tasks.

```python
import os
from sqlalchemy import create_engine, text

engine = create_engine(os.environ["DATABASE_URL_SYNC"])
with engine.begin() as db:
    db.execute(text("drop table if exists ai_calls"))
    db.execute(text("""create table ai_calls (
        id bigint generated always as identity, task_id int, user_id int,
        feature text, tokens_in int, tokens_out int, ok boolean)"""))
    db.execute(text("""insert into ai_calls
        (task_id, user_id, feature, tokens_in, tokens_out, ok)
        select n, case when n % 5 < 2 then 1 else n end, 'chat',
               6000, 400, n % 10 <> 0 from generate_series(1, 1000) n
        union all
        select 1000 + n, n, 'sorter', 700, 90, true
        from generate_series(1, 3000) n"""))

COST = "(tokens_in * 1.0 + tokens_out * 5.0) / 1000000"
```

Now two questions: what does a **solved** task cost per feature, and how much goes to the largest user?

```python
PER_FEATURE = text(f"""
    select feature, round(sum({COST}), 2) as total,
           round(sum({COST}) / count(distinct task_id) filter (where ok), 5) as solved,
           round(100 * sum(tokens_in) / 1e6 / sum({COST})) as input_share
    from ai_calls group by feature order by total desc""")
TOP_USER = text(f"""
    select user_id, round(100 * sum({COST})
           / (select sum({COST}) from ai_calls)) as share
    from ai_calls group by user_id order by share desc limit 1""")

with engine.connect() as db:
    for row in db.execute(PER_FEATURE):
        print(f"{row.feature:<7} ${row.total}  per solved task ${row.solved}  "
              f"input {row.input_share}%")
    print("largest user:", db.execute(TOP_USER).one())
```

```text
chat    $8.00  per solved task $0.00889  input 75%
sorter  $3.45  per solved task $0.00115  input 61%
largest user: (1, Decimal('28'))
```

Three facts from ten lines of SQL: the chat is the problem, its cost is mostly **input**, and one user causes more than a quarter of the bill. Each fact leads to another action: trim and cache the chat, and look at that user.

### Send less from a tool

```python
import json

record = {
    "id": "P-4411", "status": "out_for_delivery", "eta": "14:00-16:00",
    "city": "Leeds", "driver_id": 812, "warehouse_code": "LDS-02-B",
    "scans": [{"t": f"2026-12-14T0{h}:00:00Z", "node": f"N{h}", "op": "SCAN",
               "device": "HH-7781"} for h in range(8)],
}


def for_model(parcel: dict) -> dict:
    keep = ("id", "status", "eta", "city")
    return {k: parcel[k] for k in keep} | {"scans": len(parcel["scans"])}


before, after = json.dumps(record), json.dumps(for_model(record))
print(len(before) // 4, "->", len(after) // 4, "tokens, roughly")
```

```text
196 -> 24 tokens, roughly
```

Four characters per token is only a rough estimate for English, but it's enough to see the difference. The driver's id also stays out of the prompt, which is good for privacy.

### Settings for a cheap, simple call

Sorting an email needs no long thinking and no long text. With OpenAI:

```python
from typing import Literal
from openai import OpenAI
from pydantic import BaseModel

client = OpenAI(timeout=20, max_retries=1)


class Label(BaseModel):
    label: Literal["where_is_it", "wrong_address", "damaged", "other"]


r = client.responses.parse(
    model="gpt-6-luna",
    instructions="Choose the label for a customer email to a delivery company.",
    input="The box arrived open and the lamp is broken.",
    text_format=Label,
    reasoning={"effort": "none"},       # test it: "low" may be worth the price
    max_output_tokens=200,              # safety net
)
print(r.output_parsed, r.usage.output_tokens)
```

The names differ, the idea is the same:

| | Thinking | Safety net |
| --- | --- | --- |
| OpenAI | `reasoning={"effort": ...}` | `max_output_tokens` |
| Claude | `output_config={"effort": ...}` | `max_tokens` |
| Gemini | `thinking_level` in the config | `max_output_tokens` |

> [!WARNING]
> All three count thinking against the limit. If a model thinks and the limit is tight, you can pay for thinking and receive an empty answer. Give more room when thinking is on.

### A fuse for one task

An agent decides itself how many steps it takes. So it needs a budget that your code enforces **before** each call:

```python
from decimal import Decimal as D


class BudgetReached(Exception):
    pass


class TaskBudget:
    def __init__(self, dollars: str, calls: int):
        self.left, self.calls = D(dollars), calls

    def before(self, worst_case: D) -> None:
        if self.calls <= 0 or worst_case > self.left:
            raise BudgetReached(f"{self.calls} calls, ${self.left} left")
        self.calls -= 1

    def after(self, actual: D) -> None:
        self.left -= actual


budget = TaskBudget("0.05", calls=8)
history = 3_000
for step in range(1, 100):                        # a loop that never ends
    try:
        budget.before(D(history + 800 * 5) / 1_000_000)
    except BudgetReached as stop:
        print("stopped before step", step, "-", stop)
        break
    budget.after(D(history + 300 * 5) / 1_000_000)
    history += 2_500                              # tool results pile up
```

```text
stopped before step 6 - 3 calls, $0.0025 left
```

The money ran out before the number of calls did, because each step sends a longer history. When a fuse blows, don't just show an error. Let the agent finish with one last call without tools ("answer with what you have"), and keep some budget for that.

### Saver mode by forecast

Waiting until the money is gone is too late. Compare the spending with the date:

```python
def mode(spent: float, budget: float, day: int, days: int = 30) -> str:
    forecast = spent / day * days
    if spent >= budget:
        return "off"
    if forecast > budget * 1.2 and spent > budget * 0.2:
        return "saver"
    return "normal"


for day, spent in [(2, 60), (10, 200), (12, 340), (24, 610)]:
    print(f"day {day:>2}: ${spent} -> {mode(spent, 600, day)}")
```

```text
day  2: $60 -> normal
day 10: $200 -> normal
day 12: $340 -> saver
day 24: $610 -> off
```

The condition on 20% stops the first days from raising a false alarm, because a forecast from two days is mostly noise. Read the mode from a shared place such as Redis on each request, so it changes within seconds and without a release.

### The $1,800 bill, step by step

Now the example from the start. Numbers are millions of tokens per month, at $1 for input and $5 for output:

```python
bill = {"chat": [900.0, 60.0, 1.0], "sorter": [200.0, 20.0, 1.0],
        "summaries": [150.0, 30.0, 1.0]}          # input, output, price factor


def total() -> float:
    return sum((i * 1 + o * 5) * f for i, o, f in bill.values())


def step(name: str) -> None:
    global last
    print(f"{name:<34}{last - total():>6.0f}{total():>8.0f}")
    last = total()


last = total()
print(f"{'dollars per month':<34}{'saved':>6}{'bill':>8}")
print(f"{'today':<34}{'':>6}{last:>8.0f}")
bill["chat"][0] -= 540 * (1 - (0.9 * 0.1 + 0.1 * 1.25))   # 60% is a fixed prefix
step("1. cache the chat's instructions")
bill["summaries"][2] = 0.5
step("2. summaries as a night batch")
bill["chat"][0] -= 120                                    # shorter tool results
step("3. trim the parcel record")
bill["chat"][1] = 42.0
step("4. a fixed shape for answers")
bill["sorter"][1] = 5.0
step("5. no thinking in the sorter")
```

```text
dollars per month                  saved    bill
today                                       1800
1. cache the chat's instructions     424    1376
2. summaries as a night batch        150    1226
3. trim the parcel record            120    1106
4. a fixed shape for answers          90    1016
5. no thinking in the sorter          75     941
```

The bill is almost halved, and no feature got a smaller model. The first two steps changed nothing about the answers, so they needed only a technical test. Steps 3 to 5 needed the test set.

What comes next? The chat is still the largest part, but the remaining savings are small compared with the work. **Stopping is part of cost control.**

## Pitfalls and interview traps

> [!TRAP]
> **Starting with a cheaper model.** It is the lever with the highest risk, and it changes everything at once. Waste, caching and batch come first and cost no quality.

> [!TRAP]
> **Using the output limit to save money.** Answers are cut, users ask again, and you pay twice. Ask for a shorter shape instead.

> [!TRAP]
> **Optimising the price per token.** The user pays for a solved problem, not for tokens. A cheap model that needs three attempts isn't cheap.

> [!TRAP]
> **Ignoring failures in the statistics.** Timeouts, retries, cancelled answers and evals cost money as well. If your table shows only successful calls, it won't match the invoice.

> [!TRAP]
> **One global budget only.** When one abusive user empties it, the feature is off for all paying customers. Limit the user first, the feature second.

## Interview questions

### Q1. The model bill doubled this month. What do you do?

I split it before I change anything: by feature, by token kind, by user and by day. A jump on one day points to a release. A slow rise points to growth. One user points to abuse.

Then I compare cost per task with last month. If the number of tasks doubled and each costs the same, the product is growing, and that is a business question. If the cost per task went up, I look for a longer prompt, a lost cache, a higher effort level, more agent steps or more retries.

If money is running out right now, I first set a limit or the saver mode, and then investigate. Afterwards I add an alert on cost per task, because the total comes too late.

### Q2. In which order do you reduce costs?

By risk for quality. First waste: calls whose result nobody uses, retries on top of retries, a test job that still runs. Then prompt caching, because the model sees the same text. Then batch processing for work that can wait, at half the price.

After that come the changes that need a quality test: shorter tool results and history, shorter answers, lower effort. A smaller model or a cascade comes last.

I take the largest part of the bill first and change one thing at a time. And I stop when the remaining saving is smaller than the cost of my time.

### Q3. What is cost per successful task, and why do you use it?

It is all money spent on a task type, including failed attempts and retries, divided by the number of tasks that really worked.

I use it because the price per call can mislead. A small model at half the price that solves 60% instead of 95% looks 50% cheaper per call, but only about 20% cheaper per solved task. And its failures cost money elsewhere: a person handles the case, or the customer leaves. One failure in three can cost more than the model saves.

The difficult part is the definition of "worked". For a sorter, it's the label that nobody corrected. For a chat, it's a conversation that didn't end with a person. I agree on it with the business, and then it's also the right number for the client's report.

### Q4. How does a cascade save money, and when does it not?

The small model answers first. If a check finds the answer good enough, we stop. If not, the large model answers.

The cost is the small call for everybody plus the large call for the share that escalates. If the small one costs a fifth of the large one, the cascade is cheaper as long as fewer than 80% escalate. In practice I want far less, because escalated requests are also slower.

It fails without a reliable check. "The model says it's sure" isn't one. A schema, a sum that must be right, or an id that must exist are good. If the task has no such check, I choose the model by type of request instead.

### Q5. What is wrong with this cost control?

```python
async def ask(user, question):
    if await month_total() > 500:
        await send_email("admin@example.com", "AI budget reached!")
    return await agent.run(question, max_output_tokens=300)
```

It informs and doesn't stop anything. After $500, every request sends another email and spends more money. At night, nobody reads it.

There is no limit per user, so one script can cause all of it. The agent has no limit for steps or cost per task: `max_output_tokens` limits one answer, not the loop. And 300 can cut answers, or leave nothing visible if the model thinks first.

I'd check a daily limit per user, give the task a maximum of calls and dollars, switch to a saver mode by forecast, and send the alert once per level: 50, 80 and 100%. A hard limit at the provider stays behind all that.

### Q6. How do you protect a free tier?

I assume it will be abused. Each account gets a small daily allowance, new accounts even less. Input and output lengths are limited to what the use case needs.

Because accounts are easy to create, the most important limit is the total for all free users per day. When it is reached, free users wait until tomorrow and paying users notice nothing. For that, both groups need separate budgets.

In a mobile app, I also check with App Attest or Play Integrity that the request comes from our real app. It isn't perfect, but it makes scripts expensive. I watch the number of accounts per device and address, and the share of questions that are off topic.

### Q7. When is batch processing the right lever?

When nobody waits for the result. Nightly summaries, sorting an archive, evals, product descriptions. The three big providers charge half the normal price, and the results come within 24 hours, often much sooner.

It has a price in design. Results arrive in any order, some can fail or expire, and the code needs a state for "sent, not finished". It doesn't fit a tool loop, because each step would wait for a batch.

I also ask whether the work is needed at all. A nightly summary that nobody opens is cheaper at zero. Many bills contain such a job.

### Q8. How do you keep quality while you cut costs?

With a test set that exists before the first change. About 50 to 200 real examples per feature, with a clear rule for good and bad. I run it on the current version, so I know the normal variation, then on the changed version.

If the difference is inside the variation, I release to 10% of users and compare real signals: handovers to a person, repeated questions, thumbs down, cost per task. Then I go to everybody.

I also check the difficult cases separately. An average can stay at 94% while the ten hardest cases go from good to wrong. If the feature has no test set yet, building it is the first step, and I say so.

### Q9. An agent sometimes costs $3 for one task. Normal is $0.05. What do you change?

I look at the traces of the expensive runs. Usually it's a loop: the same tool with the same arguments, or an error message that the agent can't solve. The history grows with each step, so the cost grows faster than the number of steps.

Short term, I add fuses: a maximum of calls and dollars per task, checked before each call, and a rule that stops after the same call twice. When a fuse blows, the agent gives an honest partial answer.

Then the real fix: better error messages from the tools, shorter results, or a fixed workflow for this type of task. I watch the 99th percentile of cost per task, because the average hides such runs.

### Q10. (Senior) The manager wants 50% less in two weeks. How do you answer?

I ask for one or two days to measure, and I don't promise a number before that. Then I come back with a list: each lever, the expected saving in dollars, the work in days and the risk for quality.

Typically caching and batch are quick and safe, and I can start at once. Trimming and shorter answers need the test set. A smaller model may bring more, but I'd present it as an experiment with a result, not as a plan.

I also show the other side. If the feature replaces 200 hours of phone calls per month, $1,800 may be a very good price. Then the better question is cost per solved customer request, and whether it's falling. The decision is easier with both numbers.

### Q11. (Senior) Who should own the cost of AI features in a company?

The team that builds the feature, because only it can change prompts, context and models. A central team can provide the tools: a gateway or a shared library that records cost per feature, budgets, and a common dashboard.

Finance needs a forecast and an early warning, not details. Product needs cost per successful task, to compare it with the value.

I put cost into normal work: it's shown in the pull request when a prompt changes, together with the eval result. "This change adds 1.5 points of quality and 20% cost" is a decision somebody can make. If cost is discussed only when the invoice comes, it's too late by a month.

### Q12. When should you spend more on the model?

When a mistake is more expensive than the call. If a wrong address label costs $8 for a second delivery, paying one more cent for a better model is right as soon as it prevents one mistake in 800.

Also when a stronger model needs fewer steps. In an agent, it can solve in three calls what a small one does in nine, and cost less in total.

And during development. I start with a strong model to see if the task is possible at all. If it is, I move down and check how far quality holds. If I start with the smallest model and it fails, I don't know whether the idea or the model was the problem.

> [!SENIOR]
> Put money next to money: model cost, the time of people who handle failures, and your own hours. An engineer who spends a week to save $60 per month made a loss for more than a year.

## Problem solving

### Problem 1: The cheaper model

The sorter handles 60,000 emails per month. Model A costs $0.0012 per email and is wrong in 3% of cases. Model B costs $0.0003 and is wrong in 5%. A wrong label costs a colleague 90 seconds. An hour of work costs $20. Which one is cheaper? At which error rate would B win?

#### Solution

```python
emails, per_error = 60_000, 20 * 90 / 3600


def monthly(price: float, wrong: float) -> tuple[float, float]:
    return emails * price, emails * wrong * per_error


for name, price, wrong in [("A", 0.0012, 0.03), ("B", 0.0003, 0.05)]:
    model, people = monthly(price, wrong)
    print(f"{name}: model ${model:.0f} + people ${people:.0f} = ${model + people:.0f}")

limit = 0.03 + (0.0012 - 0.0003) / per_error
print(f"B wins below {limit:.2%} errors")
```

```text
A: model $72 + people $900 = $972
B: model $18 + people $1500 = $1518
B wins below 3.18% errors
```

Model B saves $54 on the invoice and costs $600 in work. It would win only if its error rate were nearly the same as A's.

Points to say out loud: the people cost is invisible on the model bill, so somebody has to bring it into the discussion. And a third option may beat both: B first, with A for the cases where a check fails.

### Problem 2: Design the fuses

A small shop puts an assistant with tools on its website. Visitors don't sign in. The budget is $150 per month. A normal conversation costs $0.01, and about 200 are expected per day. Which limits do you set?

#### Solution

The normal load is 200 x $0.01 x 30 = $60 per month, so there is room for a factor of 2.5.

- **Per task:** at most 6 model calls and $0.03. That is three times the normal cost.
- **Per message:** 1,000 characters of input. A shop question isn't longer.
- **Per visitor:** 20 messages per day, by a signed cookie and by network address. Both can be avoided, so they only stop simple cases.
- **For the whole site:** $8 per day. That is four times a normal day, and it limits a bad week to $56.
- **Mode by forecast:** saver mode with a small model, then only the FAQ search and a contact form.
- **At the provider:** a separate key or project for this site with a hard limit of $150.

The daily limit is the most important one here, because without a sign-in no limit per person is reliable. When it is reached, the shop owner gets **one** message, and visitors see the contact form, not an error.

## Recap

- Split the bill by feature, token kind, user and result before you change anything.
- Cost per successful task is the number that counts, with human work included.
- Cut in the order of risk: waste, cache, batch, trimming, shape, effort, model.
- Change one thing at a time and prove the quality with a test set.
- The output limit is a safety net, not a way to save.
- Fuses: per task, per user, per feature, at the provider. Check them before the call.
- For free tiers, set a total budget that fake accounts can't escape.
- Know when to stop, and when to spend more.
