---
title: Tokens, Cost and Budgets
summary: "How to calculate what an AI feature costs per request, per user and per month, why chats get more expensive as they grow, and how to stop a surprise bill."
level: core
tags: [ai, cost, tokens, budgets]
checked: 2026-12-23
---

## Overview

A normal backend has a nearly fixed bill: the server costs the same for ten requests or ten thousand. An AI feature is different. **Every request costs money**, like a taxi with a running meter. A long question costs more than a short one, and a friendly user who chats all evening costs more than a hundred quiet ones.

The amounts are tiny, often a fraction of a cent. So people ignore them, until a loop, a popular launch or one abusive user multiplies them by a million.

Interviewers ask you to estimate costs live: "A clinic has 300 chats per day. What does that cost per month?" They want to see a clear formula, sensible assumptions and the parts that others forget: growing history, hidden thinking and retries. If you do freelance work, the same calculation decides whether a project earns money.

## How it works under the hood

### The formula

A **token** is a small piece of text. In English, 1,000 tokens are roughly 750 words. Other languages often need more tokens for the same content. Providers charge per million tokens, with separate prices for input (what you send) and output (what the model writes).

```text
cost = input tokens  x input price
     + output tokens x output price        (all divided by 1,000,000)
```

This topic uses round example prices: **$1 per million input tokens and $5 per million output tokens**. Real prices are in the Choosing a Model topic. The ratio is realistic: output usually costs about five times more than input.

One message with 1,000 input and 300 output tokens then costs $0.001 + $0.0015 = **$0.0025**. A quarter of a cent.

### What counts as input and output

People forget half of this list:

| Input | Output |
| --- | --- |
| System prompt, in **every** request | The visible answer |
| The whole chat history, every time | Hidden thinking tokens |
| Tool definitions | Tool calls written by the model |
| Retrieved documents, tool results | JSON field names and brackets |
| Images and PDF pages | Answers that were cut off or thrown away |

Extra services are billed separately: web search per call, audio per minute, embeddings per token, file storage per day.

### Discounts that change the sum

| Situation | Effect |
| --- | --- |
| The beginning of the prompt repeats | Cached input costs a tenth or less of the input price |
| Writing that cache | Some providers charge 1.25 times the input price or more |
| The result can wait up to a day | Batch processing: half price |
| The prompt is extremely long | A higher rate for the whole request on some models |

Caching has its own topic. For an estimate, calculate **without** the discount first. Then the plan still works on the day the cache fails.

### Why chats get more expensive

Model APIs are stateless: the model remembers nothing between calls. So every request sends the complete conversation again. Turn 1 sends one message, turn 20 sends all twenty plus the answers.

```mermaid
flowchart TD
  A["Turn 1: system + question 1"] --> B["Turn 2: system + question 1 + answer 1 + question 2"]
  B --> C["Turn 3: everything before + question 3"]
  C --> D["Input grows with every turn, you pay for all of it again"]
```

The growth is **quadratic**: if a long conversation gets twice as long, the total input gets almost four times as large.

```python
SYSTEM, QUESTION, ANSWER = 600, 80, 250       # tokens

def conversation(turns: int) -> tuple[int, int]:
    total_input = 0
    history = SYSTEM
    for _ in range(turns):
        history += QUESTION
        total_input += history                # the whole history is sent
        history += ANSWER
    return total_input, turns * ANSWER

for turns in (5, 10, 20, 40):
    tokens_in, tokens_out = conversation(turns)
    dollars = tokens_in * 1 / 1e6 + tokens_out * 5 / 1e6
    print(f"{turns:>2} turns: {tokens_in:>7,} in, {tokens_out:>6,} out, ${dollars:.3f}")
```

```text
 5 turns:   6,700 in,  1,250 out, $0.013
10 turns:  21,650 in,  2,500 out, $0.034
20 turns:  76,300 in,  5,000 out, $0.101
40 turns: 284,600 in, 10,000 out, $0.335
```

At 5 turns, input and output cost about the same. At 40 turns, input is 85% of the cost, and nearly all of it is history sent again. Keeping the chat on the provider's server doesn't change this: the old messages are still billed as input. The cures are caching, trimming old turns, and summaries.

### Thinking is output

Reasoning models write a hidden draft before they answer. It is billed at the output price. A one-word answer can carry 300 or 3,000 thinking tokens, so an estimate from visible text can be wrong by a factor of ten. Measure real requests, and control the amount with the effort setting. The Reasoning Models and Thinking topic explains how.

### Budgets in layers

A budget is useful only if something enforces it. One limit isn't enough, because each catches a different accident:

| Layer | Example | Stops |
| --- | --- | --- |
| Per request | Output cap, maximum input length | One giant answer or pasted book |
| Per task | At most 8 model calls | An agent in a loop |
| Per user and day | $0.05 or 40 messages | Abuse, a script on your endpoint |
| Per feature and month | Alert at 50% and 80% | A slow surprise |
| At the provider | Prepaid credit or spend limit | Everything else, a stolen key too |

The last layer is a wall, not a control: when it is reached, **all** users are stopped. It is there for the disaster. The layers above it should act long before.

What you see when the wall is reached (December 2026):

| Provider | Limit | Error |
| --- | --- | --- |
| OpenAI | Prepaid credit, monthly cap by usage tier | 429 with a credit or spend code |
| Claude | Monthly cap of your usage tier | 429 with `enforced_spend_limit_reached` |
| Claude | Limit you set, organisation or workspace | 400 |
| Gemini | Monthly cap by tier, prepaid balance | 402 when the balance is empty |

> [!WARNING]
> A 429 usually means "too fast, try again soon". A 429 for an empty account means "never, until someone pays". If your code retries both, it waits for nothing and hides the real problem. Read the error code, and send an alert.

> [!NOTE]
> **Coming from mobile or backend:** a limit in the app isn't a limit. Anyone can call your endpoint without the app. Count and stop on the server, per signed-in user, as you would for a paid SMS service.

### Unit economics for a small product

**Unit economics** asks: does one customer bring more money than they cost? Three numbers are enough:

1. **Cost per successful task.** All model costs, including failures and retries, divided by tasks that really worked.
2. **Tasks per user and month.** Look at the average **and** the heaviest 5%. A few heavy users can cost many times the average.
3. **What remains of the price** after store or payment fees.

A flat price with unlimited use is risky, because your cost isn't flat. Safer forms: a monthly allowance, a fair-use limit that is written down, or a price per result.

> [!SENIOR]
> Compare the model bill with the other costs before you optimise. If the feature costs $30 per month, two days spent on halving it are a loss. If each request saves a person five minutes, a cent more per request for better quality is a bargain. Optimise when the bill is large, growing faster than revenue, or open to abuse.

## Code examples

### A cost calculator with `Decimal`

Use `Decimal` for money, not `float`: small rounding errors add up over millions of rows. The price table is data with a date, so an old invoice can be recalculated later.

```python
from dataclasses import dataclass
from decimal import Decimal as D

MILLION = D(1_000_000)

@dataclass(frozen=True)
class Price:                         # dollars per million tokens
    input: D
    cached: D
    output: D
    valid_from: str

@dataclass(frozen=True)
class Usage:
    fresh_input: int                 # not from the cache
    cached_input: int
    output: int                      # visible and thinking

PRICES = {"example-small": Price(D("1"), D("0.1"), D("5"), "2026-12-01")}

def cost(model: str, u: Usage, *, batch: bool = False) -> D:
    p = PRICES[model]                # an unknown model must fail loudly
    total = (u.fresh_input * p.input + u.cached_input * p.cached
             + u.output * p.output) / MILLION
    return total / 2 if batch else total

print(cost("example-small", Usage(1_000, 0, 300)))      # -> 0.0025
print(cost("example-small", Usage(200, 800, 300)))      # -> 0.00178
```

The calculator leaves out cache writes and long-prompt rates to stay short. Add them if your provider charges them (for cache writes OpenAI and Claude do, and Gemini 4 does from 12 January 2027), or the numbers won't match the invoice.

### Reading usage from three SDKs

This is where cost code usually goes wrong. The providers count cached tokens differently:

- **OpenAI and Gemini:** the input number **includes** cached tokens. You subtract.
- **Claude:** `input_tokens` is only the part that **wasn't** in the cache. You don't subtract.

```python
from types import SimpleNamespace as NS

def from_openai(u) -> Usage:
    cached = u.input_tokens_details.cached_tokens
    return Usage(u.input_tokens - cached, cached, u.output_tokens)

def from_claude(u) -> Usage:
    written = u.cache_creation_input_tokens or 0        # billed higher
    return Usage(u.input_tokens + written, u.cache_read_input_tokens or 0,
                 u.output_tokens)

openai_usage = NS(input_tokens=1000, output_tokens=300,
                  input_tokens_details=NS(cached_tokens=800))
claude_usage = NS(input_tokens=200, output_tokens=300,
                  cache_creation_input_tokens=0, cache_read_input_tokens=800)
print(from_openai(openai_usage) == from_claude(claude_usage))   # -> True
```

The same request, two reports, one normal form. Gemini reports thinking separately, so add it to the visible output: `total_thought_tokens` in Interactions, `thoughts_token_count` in `generate_content`.

A real call gives you these numbers in `usage`. With Gemini:

```python
from google import genai

client = genai.Client()                       # reads GEMINI_API_KEY
result = client.interactions.create(
    model="gemini-helium",
    input="Write one friendly sentence: your bike is ready.",
    generation_config={"thinking_level": "low", "max_output_tokens": 2048},
)
u = result.usage
print(u.total_input_tokens, u.total_cached_tokens,
      u.total_output_tokens, u.total_thought_tokens)
```

### Worked example 1: a clinic chatbot for a month

Say your assumptions aloud, then calculate. 300 chats per day, 6 turns each, a system prompt with clinic rules of 1,500 tokens, 60 tokens per question, 200 per answer plus 150 for thinking.

```python
def chat_cost(turns: int, system=1_500, question=60, answer=200, thinking=150) -> D:
    total, history = D(0), system
    for _ in range(turns):
        history += question
        total += cost("example-small", Usage(history, 0, answer + thinking))
        history += answer                       # thinking is not kept here
    return total

one = chat_cost(6)
month = one * 300 * 30
print(f"one chat ${one:.4f}, month ${month:.0f}")       # -> one chat $0.0238, month $214
print(f"with 30% reserve ${month * D('1.3'):.0f}")      # -> with 30% reserve $278
```

The reserve covers retries, long messages and testing. Two sentences make this answer strong: "The largest part is the repeated system prompt and history, so caching is the first lever. And I would replace my guesses with measured numbers after one week."

### Worked example 2: an extraction job

A library scans 40,000 old index cards. Each needs 900 input tokens (instructions and text) and 120 output tokens. Nobody waits for the result.

```python
card = Usage(900, 0, 120)
normal = 40_000 * cost("example-small", card)
batch = 40_000 * cost("example-small", card, batch=True)
second_pass = normal * D("0.05")                  # 5% need a retry
print(f"normal ${normal:.0f}, batch ${batch:.0f}, retries ${second_pass:.0f}")
```

```text
normal $60, batch $30, retries $3
```

The model isn't the expensive part here. If a person checks 5% of the cards for one minute each, that is 33 hours of work. An honest estimate for a client includes that.

### A daily budget per user in Postgres

Checking the budget and then calling the model has a race: ten parallel requests all see "still enough money" and all pass. So **reserve** the largest possible cost first, in one atomic statement, and correct it afterwards.

```python
import os
from decimal import Decimal as D
from sqlalchemy import create_engine, text

engine = create_engine(os.environ["DATABASE_URL_SYNC"])
LIMIT = D("0.0500")                              # dollars per user and day

with engine.begin() as db:
    db.execute(text("""create table if not exists ai_spend (
        user_id bigint, day date, spent numeric(12, 6) not null,
        primary key (user_id, day))"""))

RESERVE = text("""
    insert into ai_spend values (:user, current_date, :amount)
    on conflict (user_id, day) do update
        set spent = ai_spend.spent + excluded.spent
        where ai_spend.spent + excluded.spent <= :limit
    returning spent""")

def reserve(user: int, amount: D) -> bool:
    if amount > LIMIT:
        return False                             # the insert path has no check
    with engine.begin() as db:
        row = db.execute(RESERVE, {"user": user, "amount": amount, "limit": LIMIT})
        return row.first() is not None
```

```python
def settle(user: int, reserved: D, actual: D) -> None:
    with engine.begin() as db:
        db.execute(text("""update ai_spend set spent = spent + :diff
                           where user_id = :user and day = current_date"""),
                   {"user": user, "diff": actual - reserved})

WORST_CASE = D("0.0200")                         # full input, output cap reached
print([reserve(7, WORST_CASE) for _ in range(3)])   # -> [True, True, False]
settle(7, WORST_CASE, D("0.0031"))               # the first call was much cheaper
print(reserve(7, WORST_CASE))                    # -> True
```

The third request was refused while two were still running. After the first one reported its real cost, there was room again.

Two details for production. If the model call fails, settle with the real cost, which may be zero. And if a request runs past midnight, `settle` must use the day of the reservation, so store it with the request.

## Pitfalls and interview traps

> [!TRAP]
> **Multiplying one message by the number of messages.** Turn 20 costs far more than turn 1, because the history is sent again. Calculate per conversation.

> [!TRAP]
> **Estimating only visible output.** Thinking tokens can be larger than the answer. Take ten real requests and read `usage`.

> [!TRAP]
> **Trusting an alert to stop spending.** An email at 80% arrives, and you are asleep. Alerts inform, limits stop. You need both.

> [!TRAP]
> **Subtracting cached tokens from Claude's input number.** It is already without them. The result can even become negative. Test your cost code against one real invoice.

> [!TRAP]
> **Counting tokens with the wrong tool.** A tokenizer belongs to one model family. OpenAI's `tiktoken` gives wrong counts for Claude or Gemini. Use the provider's counting endpoint or the usage numbers.

## Interview questions

### Q1. How do you calculate the cost of an LLM request?

Input tokens times the input price plus output tokens times the output price, divided by a million. Input means everything I send: system prompt, tools, history, documents and the question. Output means the visible answer, thinking and tool calls.

Then I refine it. Repeated input may be cached at a tenth of the price or less, and batch jobs cost half. For a first estimate I count a word as about 1.3 tokens in English, and more for other languages. After the first day I replace the estimate with the usage numbers from real requests, because thinking tokens are hard to guess.

### Q2. Why is output more expensive than input?

The model can read the whole input in parallel, but it must write the output one token at a time, and each token needs its own pass through the model. So an output token occupies the hardware much longer, and providers typically charge about five times more for it.

For my design that means: ask for the short form. A category name instead of a sentence, field names instead of repeated text, a summary with a word limit. Shorter output also makes the answer faster. But I don't cut the thinking on hard tasks only to save money. A wrong answer that needs a repeat is more expensive.

### Q3. Why does a long chat cost more per message?

The API is stateless, so each request contains the whole conversation. Message 30 pays for the 29 before it. The total input grows with the square of the length: twice the turns, up to four times the input.

I handle it in steps. Prompt caching first, because it changes nothing in the behaviour. Then I keep the last few turns in full and replace older ones with a summary. Large tool results are shortened after they were used. And some products simply offer a new chat when the topic changes. I check with a test set that the assistant still remembers what matters, such as the appointment date.

### Q4. A clinic has 300 chats per day. Estimate the monthly cost.

I state my assumptions: 6 turns, a system prompt of 1,500 tokens, 60 tokens per question, 350 output tokens per answer including thinking, $1 and $5 per million.

Input per chat: six times the system prompt is 9,000. The questions and earlier answers add about 4,300. Together 13,300 tokens, so 1.3 cents. Output: six times 350 is 2,100 tokens, about 1 cent. That is 2.4 cents per chat, $7 per day and a little over $200 per month. I add 30% for retries and long chats.

Then I say what would change it: a model at a tenth of the price would cut it by ten, caching removes much of the input part, and longer documents in the prompt would raise it.

### Q5. What is wrong with this cost control?

```python
async def ask(user_id: int, question: str) -> str:
    spent = await get_spent_today(user_id)
    if spent >= DAILY_LIMIT:
        raise LimitReached()
    answer = await call_model(question)
    await add_spent(user_id, answer.cost)
    return answer.text
```

It is a race condition. If a script sends 200 requests at the same time, all of them read the old value, all pass and all call the model. The limit is checked, but not held.

Two more gaps. The length of `question` isn't limited, so one request can be very expensive. And if the client disconnects or `add_spent` fails, the money is spent but not recorded.

I would reserve the worst-case cost in one atomic database statement before the call, set an input length and an output cap, and correct the amount in a `finally` step. A limit on parallel requests per user helps too.

### Q6. Which limits do you set before a public launch?

From the inside out. Per request: a maximum input length and an output cap. Per task: a maximum number of model calls. Per user: a daily amount and a few parallel requests, counted on the server for a signed-in account. Anonymous users get a much smaller allowance per device and address, perhaps with a check against bots.

Per feature: alerts at 50% and 80% of the monthly plan, plus a switch that turns the feature off or moves it to a cheaper model. At the provider: a separate project and key for production with a hard spend limit. Then I test the behaviour when a limit is reached. The user should see a clear message, not an endless spinner.

### Q7. How do you find out why the bill doubled?

I need data per request: feature, user, model, prompt version, the token types and the cost. With that, I compare two weeks and split the change: more requests, more input per request, more output per request, or a higher price.

Each has typical causes. More requests: growth, a retry loop, abuse by one account. More input: a longer prompt, more retrieved documents, a cache that no longer hits. More output: a new effort default or a model change. If the logs don't have this, the provider's usage page, split by key and model, gives a first direction. That is why I use separate keys per environment and product.

### Q8. Do you count tokens before sending a request?

Only when I need a decision before the call: does this document fit, must I trim the history, what is the worst-case cost to reserve? Then I use the provider's counting endpoint, or a local estimate with a safety margin. Each model family has its own tokenizer, so a count from another one can be clearly off.

For billing and analytics I never use my own count. The `usage` object in the response is the truth, and it includes what I can't see, such as thinking tokens. If a stream breaks before the final event, I may miss the usage, so I record an estimate for that request and mark it as one.

### Q9. (Senior) How would you price an AI feature in a subscription app?

I start with the cost per active user, from real usage: average, median and the heaviest 5%. Then I look at what is left of the price after store fees and taxes, and decide what share the model may take, for example at most 20%.

With a flat subscription I need a cap for heavy users, because their cost has no natural end. I prefer an allowance that normal users never notice, for example 300 questions per month, with a clear counter. Beyond it, a slower or smaller model, or extra packs. I also keep the free trial cheap: a small model and few messages. And I recheck the numbers after each model change, since the cost per task can move in both directions.

### Q10. (Senior) One user caused 60% of last month's cost. What do you do?

First, find out who it is. It could be a script that uses our endpoint as a free model, a bug in the app that repeats requests, or a real customer who loves the product. The pattern tells me: constant intervals and topics outside our product suggest a script, identical requests suggest a bug.

I set a temporary limit for that account, so the cost stops while we look. For abuse, I block and add limits that should have been there: per user, per device, and a check that questions fit the product. For a bug, I fix it and look at how many others have it. For a good customer, I talk to them, because they may need a different plan. In every case the lesson is the same: we had no limit per user.

### Q11. (Senior) A client asks for a fixed price for an AI assistant. How do you handle the running costs?

I separate two things: my work and the use of the model. The build has a fixed price for a defined scope. The running costs depend on their customers, so the best solution is that the provider account belongs to the client and they pay it directly.

I give them a table: cost per conversation, and the monthly total for low, expected and high use, with the assumptions written down. I set the spend limit and the alerts with them, and explain what happens when the limit is reached. If they insist on one price, I include an allowance, for example 5,000 conversations per month, and a price for more. I never accept unlimited use for a fixed amount, since one successful campaign would turn the project into a loss.

### Q12. When is it wrong to optimise model costs?

When the bill is small compared with the time spent on it, or when quality still isn't good enough. Before launch I care about finding out whether the feature works at all, and I may use a stronger model than I'll need later.

I also don't optimise blindly. A cheaper model that produces more errors moves the cost to the support team, where nobody sees it on the invoice. So I look at the cost per successful task, including human corrections. When optimising makes sense, I go in order: remove waste such as useless retries and long prompts, use caching and batch, then lower the effort, and change the model last, always against the same test set.

## Problem solving

### Problem 1: A subscription for language learners

You plan an app for language practice at $6 per month. The store keeps 15%. A normal user has 40 practice chats per month, a heavy user 600. One chat costs $0.012 on average. 5% of the users are heavy. Is the plan healthy? What happens with a cap of 150 chats?

#### Solution

```python
from decimal import Decimal as D

income = D("6") * D("0.85")
chat = D("0.012")

def margin(heavy_chats: int) -> None:
    average = D("0.95") * 40 * chat + D("0.05") * heavy_chats * chat
    heavy = heavy_chats * chat
    print(f"heavy user {heavy_chats} chats: costs ${heavy:.2f}, "
          f"average user costs ${average:.2f}, {average / income:.0%} of income")

print(f"income per user ${income:.2f}")
margin(600)
margin(150)
```

```text
income per user $5.10
heavy user 600 chats: costs $7.20, average user costs $0.82, 16% of income
heavy user 150 chats: costs $1.80, average user costs $0.55, 11% of income
```

On average the plan is healthy even without a cap: 16% of the income goes to the model. But each heavy user loses money, and the average depends on the guess of 5%. If a teacher recommends the app to serious students, the share may become 30%, and the model would eat almost half of the income.

With a cap of 150 chats (five per day), the worst user costs $1.80, and every user brings a profit. Most people never reach the cap. A good answer adds: measure the real distribution in the first month, and show the remaining chats before the user hits the wall.

### Problem 2: Estimate a tool-using assistant

A travel assistant answers a question with 4 model calls, because it uses tools three times. The fixed part (system prompt and tool definitions) is 3,000 tokens. Each tool result adds 1,500 tokens, each tool call 100 output tokens. The final answer has 400 tokens. Calculate the cost of one question at $1 and $5, then with the fixed part cached at a tenth of the price in all calls after the first.

#### Solution

```python
def question(cached_price: float) -> tuple[float, int]:
    dollars, history, total_input = 0.0, 50, 0            # 50 tokens of question
    for call in range(4):
        output = 400 if call == 3 else 100
        fixed_price = 1.0 if call == 0 else cached_price
        dollars += (3_000 * fixed_price + history * 1 + output * 5) / 1e6
        total_input += 3_000 + history
        history += output + 1_500                         # call and its result
    return dollars, total_input

for name, price in (("no cache", 1.0), ("cache", 0.1)):
    dollars, tokens = question(price)
    print(f"{name}: {tokens:,} input tokens, ${dollars:.4f}")
```

```text
no cache: 21,800 input tokens, $0.0253
cache: 21,800 input tokens, $0.0172
```

One question of 50 tokens became more than 20,000 input tokens. That is typical for agents: each step sends everything again.

Three ways to lower it: cache the fixed part, return shorter tool results (500 tokens instead of 1,500 would save $0.006, compared with $0.008 from the cache), and use fewer steps, for example one tool that returns flights and hotels together. Also set a limit on the number of calls, because a loop of 30 steps costs far more than seven times this one.

## Recap

- Cost = input tokens times input price plus output tokens times output price. Output costs about five times more.
- Input includes the system prompt, tools, documents and the whole history, in every request.
- Total input of a chat grows with the square of its length. Cache, trim or summarise.
- Thinking tokens are output. Read `usage` instead of guessing.
- Providers report cached tokens differently. Bring them into one form and compare with a real invoice.
- Use layered limits: request, task, user, feature, provider. Alerts inform, limits stop.
- Reserve the worst case atomically before the call, then settle with the real cost.
- Judge by cost per successful task, including human corrections.
- For clients: their own provider account, a table with low, expected and high use, and no unlimited use for a fixed price.
