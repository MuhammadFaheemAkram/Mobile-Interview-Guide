---
title: Cost and Capacity Exercises
summary: "Fifteen estimation problems with worked sums: monthly bills, growing chats, caches, cascades, embeddings, rate limits, slow calls, GPUs, eval budgets and an offer for a client."
level: advanced
tags: [ai, cost, capacity, estimation, interview-practice]
checked: 2026-12-23
---

## Overview

"What would this cost per month?" comes in almost every AI interview, and in every first meeting with a client. Nobody expects the exact number. They want to see that you name your assumptions, get the size right, and notice **which part** makes the bill.

These exercises train that. Each one is a small story with numbers. Do the sum on paper first, then open the solution. The Python code only checks the arithmetic.

Two rules for all exercises:

- Example prices are **$1 per million input tokens and $5 per million output tokens**, unless the text says something else.
- Real prices, limits and token counts are marked "December 2026". They change often, so look them up before you use them.

The formulas themselves are explained in the Tokens, Cost and Budgets, Caching and Latency topics.

## How to estimate aloud

### Five steps

1. **Ask or assume** the volume: users, tasks per user, days per month.
2. **Break one task down**: how many calls, how many tokens in and out, thinking included.
3. **Multiply**, with round numbers.
4. **Say what dominates**: "80% of this is the repeated history."
5. **Test the assumption** that worries you: double it and look again.

```mermaid
flowchart LR
  A["Volume"] --> B["One task in tokens"]
  B --> C["Multiply"]
  C --> D["What dominates?"]
  D --> E["Double the weak guess"]
```

Step 4 is where the points are. A number without a conclusion is only arithmetic.

### Numbers worth knowing

| Quantity | Rough value |
| --- | --- |
| 1,000 tokens of English | 750 words, about 1.5 pages |
| 1,000 calls with 1,000 input tokens, at $1 per million | $1 |
| One request per second | 86,400 per day, 2.6 million per month |
| One vector with 1,536 dimensions | 6 KB |
| Hours in a month | 730 |

> [!TIP]
> Round early and say so: "75,000 emails, I'll take 80,000." A clean estimate that is 10% off beats an exact one that you get lost in.

> [!NOTE]
> **Coming from mobile or backend:** this is the same exercise as sizing a database or an image cache. The new unit is the token, and there are two surprises. The cost per request isn't constant, because history grows. And a slow request occupies something for seconds, not milliseconds.

All solutions use this helper:

```python
def dollars(tokens_in: float, tokens_out: float, p_in=1.0, p_out=5.0) -> float:
    return (tokens_in * p_in + tokens_out * p_out) / 1_000_000
```

## Interview questions

### Q1. The email sorter

A travel agency gets 2,500 emails per day, every day. A model gives each one a label. One call has 900 input tokens and 30 output tokens. What does a month cost? Then a developer switches thinking on, and each call writes 600 thinking tokens as well. What now?

#### Solution

```python
emails = 2_500 * 30
print(f"{emails:,} emails")
print(f"plain:    ${emails * dollars(900, 30):.0f}")
print(f"thinking: ${emails * dollars(900, 630):.0f}")
```

```text
75,000 emails
plain:    $79
thinking: $304
```

One setting makes the feature almost four times as expensive. The answer is still one word, so nobody sees the reason in the output.

What to say: "The label is only 30 tokens, so input dominates. With thinking on, output dominates. I'd test on 200 emails whether thinking improves the labels at all. For most sorting tasks a low effort is enough."

### Q2. The long chat

A language school's practice chat has 30 turns. The system prompt has 700 tokens, a question 100, an answer 250. What does one chat cost if you send the full history? What if you send only the last 6 exchanges?

#### Solution

Turn number `n` sends the system prompt, all earlier exchanges and the new question.

```python
def chat(turns: int, keep: int | None = None) -> tuple[int, float]:
    total_in = 0
    for n in range(turns):                       # n exchanges came before
        old = n if keep is None else min(n, keep)
        total_in += 700 + old * (100 + 250) + 100
    return total_in, dollars(total_in, turns * 250)

for name, keep in (("full history", None), ("last 6", 6)):
    tokens, cost = chat(30, keep)
    print(f"{name:<13}{tokens:>8,} input tokens  ${cost:.3f}")
```

```text
full history  176,250 input tokens  $0.214
last 6         79,650 input tokens  $0.117
```

In your head: the average turn carries half of the final history. So 30 turns x 15 exchanges x 350 tokens is about 157,000, plus 24,000 for system prompt and questions. That is close enough.

A window almost halves the price, but the tutor forgets the pupil's name after six exchanges. A summary of 200 tokens in the prompt repairs most of that and costs about 6,000 input tokens for the whole chat.

Also mention the alternative. With prompt caching, the repeated history costs about a tenth of the input price on each new turn, and nothing is forgotten. A window that moves on every turn **breaks** that cache. So decide for one of the two, or cut rarely and in large steps.

### Q3. Which cache lifetime?

A prompt starts with 8,000 fixed tokens. Reading from the cache costs 0.1x. Writing costs 1.25x for a lifetime of 5 minutes, or 2x for one hour (Claude's rules in December 2026). Each read renews the lifetime. Requests arrive at random. Which option is best if the average gap is 2, 15, 45 or 180 minutes?

#### Solution

With random arrivals, the chance that the next request comes within the lifetime `T` is `1 - e^(-T / gap)`.

```python
from math import exp

def factor(gap: float, lifetime: float, write: float) -> float:
    hit = 1 - exp(-lifetime / gap)
    return hit * 0.1 + (1 - hit) * write         # 1.0 means: no cache

for gap in (2, 15, 45, 180):
    short, long = factor(gap, 5, 1.25), factor(gap, 60, 2.0)
    best = min((short, "5 minutes"), (long, "1 hour"), (1.0, "no cache"))
    print(f"every {gap:>3} min: {short:.2f} {long:.2f} -> {best[1]}")
```

```text
every   2 min: 0.19 0.10 -> 1 hour
every  15 min: 0.92 0.13 -> 1 hour
every  45 min: 1.13 0.60 -> 1 hour
every 180 min: 1.22 1.46 -> no cache
```

The long lifetime wins over a wide range, although writing costs more. The short one is a bad choice as soon as the gaps are longer than a few minutes.

The first line is a small surprise. Even at one request every two minutes, about 8% of the gaps are longer than five minutes, and each of them pays for a new write.

The weak assumption is "random". Real traffic comes in waves: many requests in the morning, none at night. Take the timestamps from your log and count the real gaps.

### Q4. Small model first

A task costs $0.002 with a small model and $0.020 with a large one. Of 100 tasks, the small model solves 82. An automatic check sends 25 tasks on to the large model: 15 of the 18 failures, and 10 good answers by mistake. The large model solves 96%. Compare the cascade with "always large".

#### Solution

```python
small, large = 0.002, 0.020
sent_on = 25
passed_good = 100 - sent_on - 3                  # 3 failures slip through
solved = passed_good + sent_on * 0.96

cascade = 100 * small + sent_on * large
print(f"cascade: {solved:.0f} solved, ${cascade / solved:.4f} per solved task")
print(f"large:   96 solved, ${100 * large / 96:.4f} per solved task")
print(f"break-even: {1 - small / large:.0%} sent on")
```

```text
cascade: 96 solved, $0.0073 per solved task
large:   96 solved, $0.0208 per solved task
break-even: 90% sent on
```

The same quality for about a third of the price. On cost alone, the cascade wins until 90% of the tasks go to the large model.

One assumption is hidden in the 96: that the large model is as good on these 25 tasks as on all tasks. They are the harder ones, so measure it on them.

Also look at the three failures that slip through. The quality of a cascade depends on the **check**, not on the small model. If the check caught only 5 of the 18 failures, quality would fall far below the large model.

And 25% of the users wait for two calls. If speed matters, that may decide against it.

### Q5. How many steps does ten cents buy?

An agent has 4,000 tokens of instructions and tools. Each step writes a tool call of 150 tokens and gets a result of 2,000 tokens, and both stay in the history. No cache. You want to spend at most $0.10 per task. Which step limit follows? What if results have only 600 tokens?

#### Solution

```python
def steps_for(budget: float, result: int) -> tuple[int, float]:
    history, spent, steps = 4_000, 0.0, 0
    while spent + (cost := dollars(history, 150)) <= budget:
        spent, steps = spent + cost, steps + 1
        history += 150 + result
    return steps, spent

for result in (2_000, 600):
    steps, spent = steps_for(0.10, result)
    print(f"results of {result:>5} tokens: {steps} steps for ${spent:.3f}")
```

```text
results of  2000 tokens: 8 steps for $0.098
results of   600 tokens: 11 steps for $0.093
```

Eight steps, not the twenty that a linear estimate suggests. Step 1 costs half a cent. Step 9 would cost more than two cents, because it sends everything again.

Two conclusions. A step limit alone isn't a budget, so check money before each call. And the cheapest improvement is a shorter tool result: three more steps for the same money. The agent also needs a last call to write its answer, so keep a reserve for it.

### Q6. One more document

A lawyer's tool puts whole files into one prompt. With OpenAI's GPT-6 models (December 2026), a prompt above 272,000 input tokens is billed at 2x the input price and 1.5x the output price, **for the whole request**. Compare a prompt of 270,000 tokens with one of 280,000, each with 2,000 output tokens, at our example prices.

#### Solution

```python
def request(tokens_in: int, tokens_out: int) -> float:
    if tokens_in > 272_000:
        return dollars(tokens_in, tokens_out, p_in=2.0, p_out=7.5)
    return dollars(tokens_in, tokens_out)

for tokens in (270_000, 280_000):
    print(f"{tokens:,}: ${request(tokens, 2_000):.3f}")
print(f"two calls of 140,000: ${2 * request(140_000, 2_000):.3f}")
```

```text
270,000: $0.280
280,000: $0.575
two calls of 140,000: $0.300
```

4% more text doubles the price. It's a **step**, not a slope.

If the documents can be read separately, two calls cost about half. If they must be read together, trimming 8,000 tokens saves 29 cents per request.

The general lesson: before you use a very large context, look for such a step in the price list, and put a check into your code that warns before you cross it. Other providers have other rules or none.

### Q7. Sharp or cheap pages

A company reads 30,000 invoices per year, 3 pages each. One page as a picture costs 280, 560 or 1,120 tokens at low, medium or high resolution (PDF pages with Gemini 3 and 4, December 2026). Add 400 tokens of instructions and 250 of output per invoice. In your test, 6%, 2% and 1% of the invoices needed a correction by hand. A correction takes 3 minutes at $20 per hour. Which resolution is cheapest?

#### Solution

```python
invoices, correction = 30_000, 20 * 3 / 60
for name, page, wrong in (("low", 280, .06), ("medium", 560, .02), ("high", 1120, .01)):
    model = invoices * dollars(400 + 3 * page, 250)
    people = invoices * wrong * correction
    print(f"{name:<7} model ${model:>4.0f}  people ${people:>5.0f}  "
          f"total ${model + people:>5.0f}")
```

```text
low     model $  75  people $ 1800  total $ 1875
medium  model $ 100  people $  600  total $  700
high    model $ 150  people $  300  total $  450
```

The most expensive setting is the cheapest solution. The model costs between $75 and $150 **per year**. The people cost up to $1,800.

When a person corrects mistakes, quality is worth more than tokens. The next step isn't a cheaper model. It is to look at the 300 invoices that are still wrong.

The weak point is the test. With 200 test invoices, 2% and 1% are four mistakes against two, which can be luck. Telling them apart safely needs a few thousand.

### Q8. Two million pieces of text

A publisher wants to search its archive: 2 million chunks with 400 tokens each. The embedding costs $0.02 per million tokens (`text-embedding-3-small`, December 2026). You may send 1 million tokens per minute. How much money, time and memory do you need? Assume 8 KB per vector for an HNSW index with 1,536 dimensions, and a third of that with 512.

#### Solution

```python
chunks, tokens = 2_000_000, 400
total = chunks * tokens
print(f"money: ${total * 0.02 / 1e6:.0f}")
print(f"time:  {total / 1_000_000 / 60:.1f} hours at the full limit")
for dims, index_kb in ((1536, 8), (512, 8 / 3)):
    raw = chunks * (dims * 4 + 8) / 1e9
    print(f"{dims:>4} dims: vectors {raw:.1f} GB, index {chunks * index_kb / 1e6:.1f} GB")
```

```text
money: $16
time:  13.3 hours at the full limit
1536 dims: vectors 12.3 GB, index 16.0 GB
 512 dims: vectors 4.1 GB, index 5.3 GB
```

Many people expect the embedding to be the expensive part. It costs $16, **once**. The memory costs money every month: an index of 16 GB wants a database server with more than that in RAM.

So the useful question is about the dimensions. If 512 find nearly the same documents on your test questions, you need a much smaller server.

Thirteen hours also means: the job must be able to continue after a crash, and changing the embedding model later takes another night. Save the hash of each text, so you don't pay twice for unchanged ones.

### Q9. Which limit breaks first?

Your provider account allows 5,000 requests and 2 million tokens per minute. A chat message uses 6,500 input and 500 output tokens. An active user sends a message every 40 seconds. How many active users can you serve?

#### Solution

```python
by_requests = 5_000
by_tokens = 2_000_000 / (6_500 + 500)
messages = min(by_requests, by_tokens)
per_user = 60 / 40
print(f"messages per minute: {by_requests} by requests, {by_tokens:.0f} by tokens")
print(f"active users: {messages / per_user:.0f}, planned at 70%: "
      f"{0.7 * messages / per_user:.0f}")
```

```text
messages per minute: 5000 by requests, 286 by tokens
active users: 190, planned at 70%: 133
```

The token limit is reached at 6% of the request limit. That is normal for chats with long prompts.

"Active" means writing at this moment. If 2% of your daily users are active in the busiest minute, 133 active users are about 6,600 daily users.

Does prompt caching help? Look it up per provider. At OpenAI, cached tokens **still count** towards the tokens per minute (December 2026), so caching lowers the bill, not the limit. What helps: a shorter prompt, a smaller model for easy messages, a queue for work that can wait, or a higher tier.

### Q10. The slow tail

One model call takes 2 seconds at the median and 6 seconds at p95 (95% are faster). A feature makes three calls, one after the other. Is the p95 of the feature 18 seconds? Another feature makes five calls in parallel and waits for all. How often is it slower than 6 seconds?

#### Solution

Percentiles can't be added. All three calls being slow at once is rare. A simulation with a typical shape (a log-normal distribution, which has a long tail to the right) shows it:

```python
import numpy as np

rng = np.random.default_rng(7)
sigma = np.log(6 / 2) / 1.645                    # fits p50 = 2 and p95 = 6
calls = rng.lognormal(np.log(2), sigma, size=(200_000, 5))

chain = calls[:, :3].sum(axis=1)
parallel = calls.max(axis=1)
print(f"three in a row: p50 {np.median(chain):.0f} s, p95 {np.quantile(chain, .95):.0f} s")
print(f"five parallel, over 6 s: {np.mean(parallel > 6):.0%}")
```

```text
three in a row: p50 7 s, p95 14 s
five parallel, over 6 s: 23%
```

The chain has a p95 of about 14 seconds, not 18. The sum of the medians is wrong too, in the other direction: 6 seconds, but the real median is 7, because the long tail pulls it up.

For the parallel feature, you don't need a simulation: `1 - 0.95^5` is 23%. Each call is slow in only 1 of 20 cases, but the user waits for the slowest of five. So almost every fourth request is slow.

What to do: give each call a time limit and answer with the parts that arrived, start a second copy of a late call if it is safe and worth the money, or make fewer calls.

The simulation assumes independent calls. When the provider is busy, all calls are slow together, and reality is worse.

### Q11. Rent a GPU or call an API?

A GPU server costs $2.50 per hour, all day. In your test it serves an open model with 2,500 tokens per second at full load. Three quarters of your tokens are input. From which volume is it cheaper than an API at $1 and $5 per million? And than a small API model at $0.10 and $0.50?

#### Solution

```python
gpu_month, capacity = 2.50 * 730, 2_500
for name, p_in, p_out in (("$1 / $5", 1.0, 5.0), ("$0.10 / $0.50", 0.10, 0.50)):
    per_million = 0.75 * p_in + 0.25 * p_out
    millions = gpu_month / per_million
    per_second = millions * 1e6 / (730 * 3600)
    print(f"{name}: {millions:,.0f} million tokens per month, "
          f"{per_second / capacity:.0%} of the GPU")
```

```text
$1 / $5: 912 million tokens per month, 14% of the GPU
$0.10 / $0.50: 9,125 million tokens per month, 139% of the GPU
```

Against the dearer API, the server pays off when it is busy 14% of the time, day and night. Against the small model it **never** does: you would need 139% of what the GPU can do.

So the first question isn't "how much volume", but "which API model is as good as this open model?". Compare with that price.

Then add what the sum leaves out: a second server for the day the first one fails, working hours for updates and monitoring, and the fact that traffic sleeps at night while the rent doesn't. Good reasons to host yourself are often others: data that may not leave, or a model you have trained.

### Q12. How many chats fit on one GPU?

A model has 8 billion weights: 16 GB in 16-bit form, 4.9 GB in a 4-bit form. It has 32 layers, 8 key-value heads and 128 numbers per head, stored with 2 bytes each. Each chat holds 6,000 tokens. The GPU has 24 GB, and you use 90% of it. How many chats at the same time?

#### Solution

Besides the weights, each running chat needs a **KV cache**: the stored intermediate results for all its tokens. Per token that is 2 (key and value) x layers x heads x numbers x bytes.

```python
per_token = 2 * 32 * 8 * 128 * 2
per_chat = per_token * 6_000 / 1e9
print(f"{per_token / 1024:.0f} KB per token, {per_chat:.2f} GB per chat")
for name, weights in (("16-bit", 16.0), ("4-bit", 4.9)):
    print(f"{name}: {int((24 * 0.9 - weights) / per_chat)} chats")
```

```text
128 KB per token, 0.79 GB per chat
16-bit: 7 chats
4-bit: 21 chats
```

The common mistake is to stop at "16 GB fits into 24 GB". It fits, but then there is room for only seven chats.

Storing the weights with 4 bits makes room for three times as many. Shorter contexts help in the same way: with 3,000 tokens per chat, the number doubles. The price of 4-bit weights is some quality, so run your evals on exactly that version.

Serving software manages this memory in small pages and shares equal beginnings between chats, so real numbers are better than this sum. It is a lower limit for planning.

### Q13. The price of being careful

Your eval set has 150 cases. A case needs 3,000 input and 400 output tokens, plus a judge model with 1,200 input and 150 output tokens at $2 and $10 per million. Each case runs 3 times. It should run every night and on 100 pull requests per month. What does it cost? How do you make it cheaper without losing the information?

#### Solution

```python
def eval_run(cases: int, repeats: int) -> float:
    return cases * repeats * (dollars(3_000, 400) + dollars(1_200, 150, 2.0, 10.0))

full, quick = eval_run(150, 3), eval_run(40, 1)
print(f"full run ${full:.2f}, quick run ${quick:.2f}")
print(f"full everywhere:       ${full * (30 + 100):.0f} per month")
print(f"quick on pull request: ${full * 30 + quick * 100:.0f} per month")
```

```text
full run $4.00, quick run $0.36
full everywhere:       $521 per month
quick on pull request: $156 per month
```

Pull requests get 40 chosen cases once. The night run gets everything. That saves 70%.

More levers: run only when a prompt, a model or the code around it changed. Store the results of unchanged cases. Use checks in code instead of a judge where possible, since the judge is almost 45% of each run here. Use the batch API at half price for the night.

Compare it with the alternative, too. $156 is about four hours of work at $40. One bad release that support has to repair costs more.

### Q14. After the outage

A shop's background job handles 40 product texts per minute. Your limit allows 100 per minute. The provider is down for 90 minutes. How long until everything is normal again? And what if these are chat messages from customers?

#### Solution

```python
arriving, allowed, outage = 40, 100, 90
waiting = arriving * outage
minutes = waiting / (allowed - arriving)
print(f"{waiting:,} waiting, empty after {minutes:.0f} minutes")
print(f"with a limit of 50: {waiting / (50 - arriving) / 60:.0f} hours")
```

```text
3,600 waiting, empty after 60 minutes
with a limit of 50: 6 hours
```

Only the **free** part of the capacity reduces the queue: 60 per minute, not 100. If you run close to your limit on normal days, a short outage hurts for half a day.

For product texts, waiting is fine. Start slowly after the outage, because a sudden jump can cause 429 errors again.

Chat messages are different. Nobody wants an answer to a question from an hour ago. Give each message an expiry time of a few minutes, tell the user honestly, and drop it. Fresh messages go first. So "drain the queue" is the right answer for jobs and the wrong one for people.

### Q15. An offer for a clinic

A clinic wants a voice assistant for its phone: 60 calls per day, 3 minutes each, 26 days per month. The speech model costs $0.05 per minute (OpenAI's `gpt-live-1.2`, active audio, December 2026). Assume $0.015 per minute for the phone line and 3 hours of your work per month at $40. You think about a fixed price of $600. Is that safe?

#### Solution

```python
def month(factor: float, extra: float = 0.0) -> tuple[float, float]:
    minutes = 60 * 3 * 26 * factor
    cost = minutes * (0.05 + 0.015) + 3 * 40
    income = 600 + max(0, minutes - 5_000) * extra
    return minutes, income - cost

for name, factor in (("normal", 1), ("busy", 1.5), ("flood of calls", 3)):
    minutes, fixed = month(factor)
    print(f"{name:<15}{minutes:>7,.0f} min  left ${fixed:>4.0f}, "
          f"with extra minutes ${month(factor, 0.12)[1]:>4.0f}")
```

```text
normal           4,680 min  left $ 176, with extra minutes $ 176
busy             7,020 min  left $  24, with extra minutes $ 266
flood of calls  14,040 min  left $-433, with extra minutes $ 652
```

With a flat price, a flu season takes your profit, and a flood of unwanted calls costs you money. The risk is yours, although you can't control the calls.

A safer offer: $600 with 5,000 minutes included, then $0.12 per extra minute, and a daily limit that both sides agree on. When the limit is reached, calls go to the reception as before.

Say aloud what the sum doesn't contain: building the system, checking recordings for quality, taxes, and the month in which the provider changes the model. And propose that the clinic holds the provider account itself. Then price changes and the contract about patient data are where they belong.

## Pitfalls and interview traps

> [!TRAP]
> **A number without a conclusion.** "$698 per month" is half an answer. Add what dominates it and what you would change first.

> [!TRAP]
> **Averages for things with a tail.** Cost per user, length of chats and response times all have a few very large values. Ask for the heaviest 5%, not only for the mean.

> [!TRAP]
> **Forgetting the people.** In Q7, corrections cost far more than tokens. In Q15, your own hours are more than a quarter of the running cost. A cheaper model that causes more corrections is the expensive choice.

> [!TRAP]
> **Exact numbers from guessed inputs.** If the volume is a guess, "$156.37" looks naive. Round it, and give a range for the guess that matters most.

> [!SENIOR]
> Finish an estimate with a plan to replace it: "These are assumptions. I'd measure 200 real requests in the first week, and I expect the output length to be the number I got wrong." That shows how you work, and it protects you when the estimate is off.

## Recap

- Volume, one task in tokens, multiply, say what dominates, double the weak guess.
- Thinking, history and tool results are the usual hidden parts.
- History grows, so step 8 costs more than step 1. Limit money, not only steps.
- Look for price steps and lifetimes: long prompts, cache writes.
- Token limits usually break before request limits.
- Percentiles don't add up, and parallel calls wait for the slowest.
- Embedding is cheap once, memory costs every month.
- For your own GPU, compare with the cheapest API model that is good enough.
- Corrections by people often cost more than any model.
- A fixed price needs a limit on the volume.
