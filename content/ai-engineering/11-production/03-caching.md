---
title: Caching
summary: "Three caches for AI features: the provider's prompt cache, your own cache for exact answers, and the risky one for similar questions. Rules, savings, invalidation and privacy."
level: advanced
tags: [ai, caching, cost, latency, redis]
checked: 2026-12-23
---

## Overview

An online garden shop has an assistant. Its instructions are 6,000 tokens long: delivery rules, return rules, plant care, tone of voice. Every question sends those 6,000 tokens again. And every day, 200 people ask the same thing: "Do you deliver on Saturday?"

That is work done twice. A **cache** stores a result so you don't do the work again. AI features have two very different kinds:

- **Reuse the reading.** The provider remembers its work on the beginning of your prompt. The answer is still written fresh.
- **Reuse the answer.** You store the finished text, and the model isn't called at all.

The first kind is nearly free of risk. The second saves more and can go badly wrong: a cached answer can be old, or meant for somebody else. Interviewers want to hear that you know the difference, and that you can say what goes into the cache key.

## How it works under the hood

### Three layers

| Cache | Saves | Main risk |
| --- | --- | --- |
| **Prompt cache** (provider) | Input cost, some time to first token | It silently stops working |
| **Exact answer cache** (yours) | The whole call | Old or private answers |
| **Semantic cache** (yours) | The whole call, for similar questions | The wrong answer |

There is a fourth, small one: store **embeddings** by a hash of the text, so unchanged text is never embedded twice. The Embeddings Explained topic shows it.

### Prompt caching: reuse the reading

When a model reads a prompt, it computes internal values for each token. The values of a token depend only on the tokens **before** it. So if the next request begins with exactly the same tokens, the provider can load the stored values and start after them.

Two rules follow directly:

1. **Only a prefix counts.** A **prefix** is the beginning of the text. The first different token ends the reuse, and everything after it is read again at full price.
2. **Same means the same characters.** Not the same meaning. One extra space is a new prompt.

```mermaid
flowchart TD
  A["Tools and instructions: same for everybody"] --> B["Shop rules: same for everybody"]
  B --> C["Chat so far: same as last turn plus one"]
  C --> D["Date, customer name, new question"]
```

So sort the prompt by how often a part changes. What never changes stands at the top. Output is never discounted: it's always written new.

### The rules of the three providers

As of December 2026, for current models:

| | OpenAI | Claude | Gemini 4 |
| --- | --- | --- | --- |
| Switched on | Automatically | With a marker, `cache_control` | Automatically |
| Shortest prefix | 1,024 tokens | 512 on the newest models, up to 4,096 | 4,096 tokens |
| Reading costs | 0.1x or 0.05x | 0.1x or less | 0.05x |
| Writing costs | 1.25x | 1.25x | See below |
| Lives for | 30 minutes | 5 minutes, renewed by each read | See below |

"0.1x" means a tenth of the normal input price. Longer lifetimes cost more to write: 2.5x for 12 hours at OpenAI, 2x for one hour at Claude.

Gemini 4 changes on a fixed date. Until 11 January 2027, writing costs nothing extra and no lifetime is promised. From 12 January 2027, writing costs 1.25x, and an entry lives for at least five minutes. You can switch writing off per request.

A prompt below the minimum isn't cached, and you get **no error**. The numbers change often, so look them up before you calculate.

### When does it pay off?

Writing at 1.25x costs a quarter more than normal. Reading at 0.1x saves nine tenths. Two requests in time: 1.25 + 0.1 = 1.35 instead of 2. So it pays off from the **second** request.

If the second request comes too late, you only paid the extra quarter. That is why the time between requests matters more than their number. A busy chat wins. A tool used once an hour can lose money.

### How to lose the cache without noticing

Nothing fails when the cache stops working. The answers stay good and the bill goes up. The usual reasons:

- The current time or date at the top of the prompt.
- The user's name or id in the first lines.
- A list from a `set`, or JSON whose keys change their order.
- Tools that differ per user, or are sent in a different order.
- A changed model, effort setting or output schema.
- Editing or shortening old messages in the chat.

The cure is to watch one number: **cached tokens divided by all input tokens**. Put it on a dashboard and set an alert when it drops.

### The exact answer cache

For a public question with a stable answer, store the finished text in Redis. The hard part is the key. **Everything that can change the answer must be in the key:**

- the prompt version, model and settings,
- the version of the documents,
- the language,
- the shop or customer, if the answer depends on them,
- the question itself, normalised (lower case, single spaces).

If you forget one, somebody gets an answer that was right for another person or for last month.

It works well for FAQ buttons, product descriptions, translations and classification. It works badly for open chat, where people rarely type exactly the same words, and a question like "And on Sunday?" only makes sense with its history.

### The semantic cache

A **semantic cache** searches for a stored question with a similar **meaning**, using embeddings. If the similarity is above a threshold, it returns the stored answer.

The idea is attractive, and the problem is easy to see. "Can I return a plant?" and "Can I return a plant pot?" are very similar as text. For this shop, the answers are different.

There are more risks:

- Users can receive answers that belong to other users, if the search isn't limited to one customer.
- Somebody can create questions on purpose that hit stored answers. In one 2026 attack study, 86% of such attempts hit.
- A wrong hit looks like a normal answer. There is no error to count.

A safe default: exact cache first. Use a semantic cache only for public, non-personal content, with a threshold tested on real pairs. Often it's better to search for the matching **FAQ entry** and show the user which question was answered.

> [!NOTE]
> **Coming from mobile or backend:** the prompt cache is like the build cache of Gradle or Docker. Change an early layer, and everything after it is built again. So put the stable layers first.

## Code examples

### Is it worth it?

This calculates the cost of the prefix compared with no cache:

```python
from math import exp


def factor(hit_rate: float, write: float = 1.25, read: float = 0.1) -> float:
    """Cost of the cached part, where 1.0 means no cache at all."""
    return hit_rate * read + (1 - hit_rate) * write


for minutes in (1, 5, 10, 30):          # average time between two requests
    hit_rate = 1 - exp(-5 / minutes)    # cache lives 5 minutes, random arrivals
    print(f"every {minutes:>2} min: {hit_rate:4.0%} hits, "
          f"cost x{factor(hit_rate):.2f}")
```

```text
every  1 min:  99% hits, cost x0.11
every  5 min:  63% hits, cost x0.52
every 10 min:  39% hits, cost x0.80
every 30 min:  15% hits, cost x1.07
```

With a request every minute, the prefix costs about a tenth. With one every 30 minutes, the cache is a **loss**. The arrivals are assumed to be random, which is close enough for a first plan.

In money: suppose input costs $1 per million tokens, and the shop has 3,000 questions per day with a prefix of 6,000 tokens. That is $18 per day without a cache, and about $2 with 99% hits.

### Ask for it, then prove it

With Claude you mark the end of the stable part:

```python
import anthropic

client = anthropic.Anthropic()
RULES = "You help customers of a garden shop.\n" + "Rule text. " * 1500


def ask(question: str, today: str) -> anthropic.types.Message:
    return client.messages.create(
        model="claude-haiku-5-5",
        max_tokens=2000,
        system=[{"type": "text", "text": RULES,
                 "cache_control": {"type": "ephemeral"}}],
        messages=[{"role": "user",
                   "content": f"Today is {today}.\n\n{question}"}],
    )


for question in ("Do you deliver on Saturday?", "Can I return a rose?"):
    u = ask(question, "Tuesday, 15 December").usage
    print("read", u.cache_read_input_tokens, "written",
          u.cache_creation_input_tokens, "fresh", u.input_tokens)
```

The date stands **after** the marker, in the message. On a real account, the first call shows written tokens and the second shows read tokens. If the second one shows zero, something in the prefix changed or it is too short.

For OpenAI and Gemini you mark nothing. You keep the order right and read `usage.input_tokens_details.cached_tokens` or `usage.total_cached_tokens`.

### Find what broke the prefix

When the hit rate drops, compare two real requests from the log. The first difference is the culprit:

```python
import json


def first_difference(a: dict, b: dict, around: int = 24) -> str:
    x, y = (json.dumps(p, ensure_ascii=False) for p in (a, b))
    for i, (p, q) in enumerate(zip(x, y)):
        if p != q:
            start = max(0, i - around)
            return f"at {i} of {len(x)}: {x[start:i + 8]!r} / {y[start:i + 8]!r}"
    return "no difference in the shared part"


rules = "Delivery takes two days. " * 40
monday = {"tools": [{"name": "stock"}], "system": f"Time: 09:14\n{rules}"}
later = {"tools": [{"name": "stock"}], "system": f"Time: 09:31\n{rules}"}
print(first_difference(monday, later))
```

```text
at 51 of 1057: '}], "system": "Time: 09:14\\nDeli' / '}], "system": "Time: 09:31\\nDeli'
```

Position 51 of more than 1,000. Everything after the clock was paid in full, and the rules are the big part. The keys are **not** sorted here on purpose: a changed key order is one of the things you want to find.

### A cache for exact answers

First the key. A frozen dataclass makes it hard to forget a part.

```python
import hashlib
import json
from dataclasses import asdict, dataclass


@dataclass(frozen=True)
class AnswerKey:
    shop: str
    version: str            # prompt + model + settings
    documents: str          # changes when the shop rules change
    language: str
    question: str

    def redis(self) -> str:
        parts = asdict(self) | {"question": " ".join(self.question.lower().split())}
        raw = json.dumps(parts, sort_keys=True).encode()
        return f"answer:{self.shop}:{hashlib.sha256(raw).hexdigest()}"


a = AnswerKey("green", "faq-3", "rules-12", "en", "Do you deliver on Saturday?")
b = AnswerKey("green", "faq-3", "rules-12", "en", " do you deliver  on saturday?")
c = AnswerKey("green", "faq-3", "rules-13", "en", "Do you deliver on Saturday?")
print(a.redis() == b.redis(), a.redis() == c.redis())   # -> True False
```

The third key shows a simple way to **invalidate**. When the shop edits its rules, `rules-12` becomes `rules-13`. All old answers are never found again, and Redis removes them when their time is over. Nobody has to search and delete.

### One call for a hundred waiting users

A newsletter goes out, and 100 people press the same FAQ button in the same second. The cache is still empty, so all 100 requests call the model. This is a **stampede**. Let one request do the work while the others wait:

```python
import asyncio
import os
from redis.asyncio import Redis


async def cached_answer(r: Redis, key: str, make, ttl: int = 86_400):
    if (hit := await r.get(key)) is not None:
        return hit, "cache"
    lock = r.lock(f"{key}:lock", timeout=60, blocking_timeout=20, sleep=0.05)
    got_it = await lock.acquire()
    try:
        if (hit := await r.get(key)) is not None:     # somebody was faster
            return hit, "waited"
        text, good = await make()
        if good:                                      # never store a bad answer
            await r.set(key, text, ex=ttl)
        return text, "model"
    finally:
        if got_it and await lock.owned():
            await lock.release()
```

Two details are special for models. The lock must live **longer than the slowest call**, so 60 seconds and not 5. (Who has waited 20 seconds in vain calls the model anyway.) And `good` is the result of your checks: a cut or refused answer in a cache is served all day long.

```python
from collections import Counter


async def main():
    async def make():
        await asyncio.sleep(0.1)                      # stands for the model
        return "Yes, until 14:00.", True

    async with Redis.from_url(os.environ["REDIS_URL"], decode_responses=True) as r:
        await r.delete(a.redis())
        jobs = (cached_answer(r, a.redis(), make) for _ in range(100))
        answers = await asyncio.gather(*jobs)
        print(dict(Counter(source for _, source in answers)))
        print(await cached_answer(r, b.redis(), make))
        await r.delete(a.redis())


asyncio.run(main())
```

```text
{'model': 1, 'waited': 99}
('Yes, until 14:00.', 'cache')
```

The Redis and Caching topic in the Python track explains the lock itself, TTLs and what happens when Redis is down. In that case, call the model without the cache, but keep the limit on parallel calls.

The **prompt cache** has its own small stampede. If you start 50 calls with the same new prefix at once, none can read what the others are still writing. Send one, wait for its first token, then send the rest.

### Why similar is not the same

This test uses shared words as a stand-in for embeddings. A real model understands more, but it has the same weakness: small words can change everything.

```python
import math
from collections import Counter


def similarity(a: str, b: str) -> float:
    x, y = Counter(a.lower().split()), Counter(b.lower().split())
    dot = sum(x[w] * y[w] for w in x)
    return dot / math.sqrt(sum(v * v for v in x.values())
                           * sum(v * v for v in y.values()))


stored = "can I return a plant"
for question, same_answer in [
    ("can I return a plant please", True),
    ("can I return a plant pot", False),
    ("can I not return a plant", False),
    ("how do I send a flower back", True),
]:
    print(f"{similarity(stored, question):.2f} {same_answer!s:<6}{question}")
```

```text
0.91 True  can I return a plant please
0.91 False can I return a plant pot
0.91 False can I not return a plant
0.34 True  how do I send a flower back
```

No threshold separates the right hits from the wrong ones. Real embeddings give the last question a much better score, but "plant" and "plant pot" stay close. So test with **pairs that look alike and need different answers**, not only with paraphrases.

## Pitfalls and interview traps

> [!TRAP]
> **"Prompt caching returns the old answer."** No. It reuses the reading of the prompt. The answer is generated again and can differ each time.

> [!TRAP]
> **A cache key with only the question.** It works in the demo. After the next price change it gives old prices, and with two shops it gives one shop's rules to the other.

> [!TRAP]
> **Caching personal answers.** "Where is my order?" is the same question from everybody and has a different answer for each. If the answer used customer data, don't cache it, or put the customer in the key and keep it for minutes.

> [!TRAP]
> **Reporting only the discount.** "Cached tokens are 90% cheaper" doesn't mean the bill falls by 90%. Output and the changing part cost the same as before.

> [!TRAP]
> **Caching during an eval.** If your test runs hit the answer cache, you measure the old version. Switch the answer cache off in tests, or make sure the version is in the key.

## Interview questions

### Q1. What is prompt caching?

The provider stores the work it did for the beginning of a prompt. When another request starts with exactly the same tokens, it continues from there and charges much less for that part, often a tenth of the input price or below. It also saves some time before the first token.

It works only for an identical beginning, only above a minimum length, and only for minutes to hours. The answer isn't cached.

So the design rule is: stable parts first, changing parts last. Instructions, tools and documents at the top, then the conversation, then the date and the new question. And I check the cached tokens in the usage data, because nothing warns me when it stops working.

### Q2. How is that different from caching the response?

A response cache is mine, usually in Redis. It stores the finished text, and on a hit there is no model call: no cost, a few milliseconds.

The risk is different too. With prompt caching, the model still sees the current question and current data, so the answer is right or wrong as before. With a response cache, I decide that an old answer is still good for this user now. If the key misses something, such as the price list version, I serve a mistake very quickly to many people.

I use prompt caching nearly everywhere with long prompts. I use response caching for public, repeated and stable questions.

### Q3. Your prompt cache hit rate fell from 90% to 5% after a release. How do you find the reason?

I take two consecutive requests from the log, before any user text, and compare them as raw text. The first position where they differ shows the cause.

Typical findings: somebody added the current time to the system prompt, a user name moved to the top, tools are built from a `set` and change order, or JSON is written with a different key order. A new model or a new output schema also starts a new cache.

If the texts are identical, I look at time. Perhaps traffic is lower and requests come later than the cache lives. Or the prompt became shorter than the minimum.

Then I fix the order and add an alert on the hit rate, because this error makes no noise.

### Q4. What belongs in the key of a response cache?

Everything that can change the answer. The question in a normalised form, the version of prompt, model and settings, the version of the documents, the language, and the tenant, which means the customer company.

If the answer depends on the user or on their permissions, those must be in the key as well. Then there are so few hits that I usually don't cache at all.

I put versions into the key instead of deleting entries. When a document changes, its version changes, and old entries are simply not found. I hash the parts, so no personal text stands in the key. A lifetime is still needed as a safety net.

### Q5. What is wrong with this code?

```python
SYSTEM = f"""You are the garden shop assistant.
Now: {datetime.now()}. Customer: {customer.name}.
{ALL_SHOP_RULES}"""

cache_key = f"faq:{question}"
```

Both caches are broken. The time and the customer name stand before the long rules. So every prompt is different from its second line on, and the provider can't reuse anything. With OpenAI and Claude we would even pay the extra charge for writing each time.

If this is a global variable, there is a worse bug: the time is the start of the process, and the customer is whoever came first.

The key contains only the question. Different shops, languages, prompt versions and customers share one entry. A question about "my order" would give one customer's answer to the next.

I'd move the time and the name into the last message and build the key from all parts.

### Q6. Would you use a semantic cache?

Only in a narrow case: public information, many questions that repeat in other words, and answers that don't depend on the user. Even then I first look at how many exact repeats we have after simple normalisation.

The problem is that similarity isn't equality. "Can I cancel?" and "Can I cancel after 24 hours?" are close and need different answers. A wrong hit looks perfect in every log.

If I use one, I collect pairs from real traffic, including pairs that look alike but differ, choose the threshold on them, and measure the share of wrong hits. I search only within one tenant and one document version. And I show the user the stored question, so they can see if it was theirs.

### Q7. How do you calculate if prompt caching saves money?

I need the size of the stable part, the prices for writing and reading, and the hit rate. The cost factor is hit rate times the read price plus the rest times the write price. With 1.25 and 0.1, the break-even is at about 22% hits.

The hit rate depends on the time between requests that share the prefix. With one request per minute and five minutes of life, nearly all are hits. With one per half hour, almost none, and I lose money.

Then I look at the whole bill, not only that part. If output is 70% of the cost, even a perfect cache saves less than a third. After switching it on, I compare the usage numbers with the plan.

### Q8. How does caching change the way you write a chat?

The conversation should only grow at the end. If I never touch old turns, each request begins with the whole previous one, and the cache covers nearly everything.

So I don't edit or trim on every turn. When the history gets too long, I summarise it once, in a big step, and accept one full-price request. Trimming one message per turn would change the beginning each time and destroy the cache, so it can cost more than it saves.

Changing facts such as the time or the cart go into the newest message. I also keep model, tools and effort fixed within one conversation.

### Q9. Data protection asks: what is in your caches, and can you delete it?

I list them. The prompt cache at the provider lives for minutes to hours, isn't shared with other organisations at OpenAI and Claude, and falls under our contract with them. I name that in our documentation.

The answer cache in Redis is mine. By design it holds only public answers: no customer data goes into the prompt for those questions. Keys are hashed. Entries have a lifetime, and there is a prefix per tenant, so I can delete everything of one tenant.

If a feature must cache something personal, the user is in the key, the lifetime is short, and the delete job of the user account includes it. Embeddings and logs are on the same list, because people forget them.

### Q10. (Senior) The bill is $4,000 per month. Someone says caching will halve it. How do you check the claim?

I split the bill first: fresh input, cached input, output, per feature. Caching can only touch input that repeats. If that part is $1,500, the most I can save is about $1,300, not $2,000.

Then I check whether it repeats **in time**. I take the request log, sort by time, and count how many requests come within the cache's lifetime after another one with the same beginning. That gives an honest hit rate before I write code.

For an answer cache, I count exact repeats after normalisation. In open chat that is often a few percent.

Then I present a range, change one feature, and compare a week before and after. If output dominates, I say that shorter answers will bring more.

### Q11. (Senior) A cached wrong answer told customers for two days that returns are free. What now?

First stop it: change the version in the key, which empties the cache in effect, and check that the new answer is right. Then find out who saw it. Our logs show cache hits with the entry and the time, so I can give the shop a list. The business decides whether to honour the answer. That isn't my decision, but I bring the numbers.

Then the cause. Was the answer wrong when it was created, or did the rules change later? The first case needs a check before storing. The second needs the document version in the key.

Last, I shorten the lifetime for answers about money, and add these questions to a small test that runs against the live system every day.

### Q12. When do you not cache at all?

When each request is different, for example with uploaded documents. There is no shared beginning, and with a write charge I would only pay more.

When variety is the point: ideas, stories, suggestions. The same text for everybody feels broken.

When the answer depends on fresh or personal data, such as stock, order status or health. The risk is higher than the few cents.

And when the feature is small. A cache is state that can be wrong. For 50 requests a day, I leave it out and accept a bill of a few dollars. I add it when a number shows that I need it.

> [!SENIOR]
> A good order to propose: fix the prompt order (free), watch the hit rate, then cache exact answers for the top 20 public questions. Say why you stop there: the semantic cache is the only step where a hit can be silently wrong.

## Problem solving

### Problem 1: What may be cached?

For each request to a library's assistant, choose: answer cache, prompt cache only, or none. Name what must be in the key.

1. "What are the opening hours?"
2. "When do I have to return my books?"
3. Summary of a book description, shown on the book's page.
4. A reader uploads a photo of a page and asks for a translation.
5. "Recommend me something like my last three books."

#### Solution

| Request | Choice | Reason |
| --- | --- | --- |
| 1. Opening hours | Answer cache | Key: branch, language, version, date of the special hours |
| 2. My books | Prompt cache only | Personal, and it changes with each loan |
| 3. Summary | Store it in the database | Key: book, version of the text, prompt version |
| 4. Photo | None | Everything is unique and may be private |
| 5. Recommendation | Prompt cache only | Personal, and people expect variety |

Number 1 has a trap: "Are you open **today**?" must not live longer than the day. Put the date in the key, or don't cache questions with "today" and "tomorrow".

Number 3 isn't really a cache. The summary is content: create it once in a batch job, let someone check it, and save it as a normal column.

### Problem 2: Plan the savings

The garden shop: 3,000 questions per day, prefix 6,000 tokens, 500 other input tokens, 250 output tokens. Prices: $1 input and $5 output per million, write 1.25x, read 0.1x. 95% of requests hit the prompt cache. In addition, 15% of all questions can come from an answer cache. What is the monthly bill in each step?

#### Solution

```python
def month(questions, hit_rate=None):
    x = 1.0 if hit_rate is None else hit_rate * 0.1 + (1 - hit_rate) * 1.25
    prefix, rest, output = 6000 * x * 1, 500 * 1, 250 * 5
    return questions * 30 * (prefix + rest + output) / 1_000_000


print(f"no cache:      ${month(3000):.0f}")
print(f"prompt cache:  ${month(3000, 0.95):.0f}")
print(f"plus answers:  ${month(3000 * 0.85, 0.95):.0f}")
```

```text
no cache:      $698
prompt cache:  $243
plus answers:  $206
```

The prompt cache does most of the work, and it is a change in the **order of the prompt**. The answer cache then saves 15% of the rest, about $37, and brings new risks. For this shop, it's worth it only if speed for the FAQ buttons matters too.

## Recap

- The prompt cache reuses the reading. An answer cache reuses the result.
- Only an identical beginning counts, so stable parts go first.
- It pays off from the second request within the lifetime. Rare requests lose money.
- Losing the cache makes no noise. Watch the share of cached tokens.
- An answer key contains everything that can change the answer: versions, language, tenant, question.
- Change the version instead of deleting entries.
- Store only complete and checked answers, and let one request do the work for all.
- Similar isn't the same. Use a semantic cache only for public content, with tested pairs.
