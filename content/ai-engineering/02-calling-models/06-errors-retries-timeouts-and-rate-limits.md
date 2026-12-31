---
title: Errors, Retries, Timeouts and Rate Limits
summary: "Which model errors to retry and which never, the two kinds of 429, backoff with jitter, SDK defaults, deadlines, token limits, fallbacks and side effects that must happen once."
level: advanced
tags: [ai, reliability, retries, rate-limits, asyncio]
checked: 2026-12-23
---

## Overview

A delivery company uses a model to sort customer messages: "Where is my parcel?", "Wrong address", "It arrived broken". On a normal day everything works. On the Monday before a holiday, the number of messages is five times higher, and calls begin to fail. Now it matters what your code does with a failure.

Expect failures from model APIs. They are slow, they run on scarce hardware, and they limit how much you may use per minute.

There are four tools, and this topic explains each one:

- **Retry**: try again after a pause, if trying again can help.
- **Timeout**: stop waiting at some point.
- **Limit**: send no faster than you are allowed to.
- **Fallback**: do something simpler when the first way doesn't work.

The Python track covers the general side in Calling External Services Reliably. Here we look at what is special about models. Interviewers like the topic because a wrong retry can turn a small problem into a big one, with a bill.

## How it works under the hood

### Families of errors

First ask one question: **can the same request succeed later?**

| Status | Meaning | Same request again? |
| --- | --- | --- |
| No answer, 408, 504 | Network or timeout | Yes, a few times |
| 429 | Too fast, **or** no money left | Depends, see below |
| 500, 503, 529 | Provider has a problem or is full | Yes, slowly |
| 400, 413 | Request is wrong or too long | No, fix it |
| 401, 403 | Key or permission | No, alert somebody |
| 402 | Payment problem | No, alert somebody |
| 404 | Unknown or retired model | No, fix it |

529 is Claude's own code for "overloaded". OpenAI uses 503 with the code `server_is_overloaded`.

There is also a family with **no error at all**. The status is 200, but the text is cut, empty or a refusal. Your retry code never sees these, so check the stop reason too. The Your First Model Calls topic shows how.

### Two kinds of 429

429 means "too many requests", but providers use it for two different situations:

| | Wait, then retry | Retrying never helps |
| --- | --- | --- |
| OpenAI | `rate_limit_exceeded`, `slow_down` | `credit_balance_exhausted`, spend limit codes |
| Claude | `rate_limit_error` | The same type with code `enforced_spend_limit_reached` |
| Gemini | `rate_limit_exceeded` | `quota_exceeded`, until the daily reset |

(December 2026.) The status number is not enough. You must read the **error code**.

Two neighbours to know. If you set your own monthly limit at Claude and reach it, you get a 400, not a 429. If your prepaid Gemini credit is empty, you get a 402.

```mermaid
flowchart TD
  A["Call failed"] --> B{"Can it succeed later?"}
  B -->|no| C["Stop and alert"]
  B -->|yes| D{"Time and tries left?"}
  D -->|yes| E["Wait, then retry"]
  D -->|no| F["Fallback or clear message"]
```

### Backoff with jitter

If you retry at once, you add load to a system that is already too busy. So wait longer after each failure: 0.5, 1, 2, 4 seconds. This is **exponential backoff**.

One more thing is needed. If 1,000 calls fail together and all wait exactly one second, they come back together and fail again. **Jitter** means a random part in the wait, so the calls spread out.

If the server sends a `Retry-After` header, use that number. It knows more than your formula.

### Your SDK already retries

This surprises many people:

| SDK (December 2026) | Tries in total | Timeout |
| --- | --- | --- |
| OpenAI | 3 | 10 minutes |
| Claude | 3 | 10 minutes |
| Gemini, `interactions` | Up to 5 | Set it yourself |
| Gemini, `generate_content` | 1, no retry | Set it yourself |

These retries use the status code and the headers. They cover connection errors, 408, 409, 429 and 5xx.

If you add your own loop with three tries around an SDK with three tries, one user action becomes up to nine calls. Choose **one** layer that retries, and switch the other off with `max_retries=0`.

### Timeouts for something that is slow by nature

Normal APIs answer in milliseconds, so a 5-second timeout is generous. A model may need 40 seconds and be perfectly healthy. Think of three clocks:

1. **Connect timeout**: seconds. If you can't connect in 5 seconds, something is wrong.
2. **Read timeout**: the longest *silence*. Without streaming, the whole generation is one silence. With streaming, the gaps are short, so the value can be small.
3. **Deadline**: the total time for everything, retries included. This is what the user feels.

The third one is usually missing. A 30-second timeout with three tries is 90 seconds plus the pauses. Put one deadline around it all.

> [!NOTE]
> **Coming from mobile or backend:** `timeoutIntervalForRequest` in URLSession is the silence clock, and `timeoutIntervalForResource` is the deadline. The same pair exists here, but you build the second one with `asyncio.timeout`.

### Rate limits count tokens, not only calls

Providers limit several things at once, per minute:

- **RPM**: requests per minute.
- **TPM**: tokens per minute. Claude counts input and output separately.
- Some also have a limit per day.

You hit whichever comes first. A small classifier hits RPM. A summary of long documents hits TPM with only a few calls. Limits belong to the organisation or project, not to one server or one key, so all your workers share them.

Two details differ. At OpenAI, a much too high `max_output_tokens` can trigger the limit early, because it is counted in advance. At Claude, only the tokens that are really written count. A sudden jump in traffic can also bring a 429 below the limit, so raise the load in steps.

## Code examples

### Decide by code, not by status

This function sorts OpenAI's exceptions into three groups. Subclasses go first, as always with `except` and `isinstance`.

```python
import openai

NO_MONEY = {"credit_balance_exhausted", "organization_usage_limit_exceeded"}


def kind(error: openai.APIError) -> str:
    """'retry': may work later. 'stop': alert a person. 'fix': our bug."""
    if isinstance(error, openai.APIConnectionError):  # timeouts too
        return "retry"
    if isinstance(error, openai.RateLimitError):
        code = error.code or ""
        no_money = code in NO_MONEY or code.endswith("spend_limit_exceeded")
        return "stop" if no_money else "retry"
    if isinstance(error, openai.InternalServerError):  # every 5xx
        return "retry"
    if getattr(error, "status_code", None) in (408, 409):  # timeout, conflict
        return "retry"
    if isinstance(error, openai.AuthenticationError | openai.PermissionDeniedError):
        return "stop"
    return "fix"
```

You can test this without a network. The SDK accepts a client with a fake transport. SDK version 3 uses the package `httpx2`, not `httpx`:

```python
import httpx2

calls = 0


def failing_client(status: int, code: str, **options) -> openai.OpenAI:
    def answer(request):
        global calls
        calls += 1
        body = {"error": {"message": "no", "code": code}}
        return httpx2.Response(status, json=body, headers={"retry-after-ms": "1"})

    http = httpx2.Client(transport=httpx2.MockTransport(answer))
    return openai.OpenAI(api_key="test", http_client=http, **options)


def try_once(client):
    try:
        client.responses.create(model="gpt-6-luna", input="Where is my parcel?")
    except openai.APIError as error:
        return kind(error)


for status, code in [
    (429, "rate_limit_exceeded"), (429, "credit_balance_exhausted"),
    (503, "server_is_overloaded"), (400, "invalid_value"),
]:
    print(status, code, "->", try_once(failing_client(status, code, max_retries=0)))
```

```text
429 rate_limit_exceeded -> retry
429 credit_balance_exhausted -> stop
503 server_is_overloaded -> retry
400 invalid_value -> fix
```

### See the multiplication

The same fake server counts the calls. First the SDK alone, then the SDK inside your own loop, then an account with no credit:

```python
def count(action) -> int:
    global calls
    calls = 0
    action()
    return calls


busy = failing_client(429, "rate_limit_exceeded")
print("SDK alone:   ", count(lambda: try_once(busy)))
print("own loop x3: ", count(lambda: [try_once(busy) for _ in range(3)]))

broke = failing_client(429, "credit_balance_exhausted")
print("no credit:   ", count(lambda: try_once(broke)))
```

```text
SDK alone:    3
own loop x3:  9
no credit:    3
```

The last line is interesting. This fake server sends no hint in the headers, so the SDK retries even when the account is empty. It looks at the status, not at your bank balance.

### One retry layer with a deadline

Here is a retry function that you control. The clock and the pause are parameters, so that tests need no waiting.

```python
import asyncio
import random
import time


class Temporary(Exception):
    def __init__(self, retry_after: float | None = None):
        self.retry_after = retry_after


async def with_retry(
    call, *, deadline: float, tries: int = 4,
    now=time.monotonic, sleep=asyncio.sleep, rand=random.random,
):
    end = now() + deadline
    for attempt in range(tries):
        try:
            async with asyncio.timeout(end - now()):
                return await call()
        except Temporary as error:
            pause = 0.5 * 2**attempt * (0.5 + rand() / 2)  # 50 to 100 percent
            pause = max(pause, error.retry_after or 0)
            if attempt == tries - 1 or now() + pause >= end:
                raise  # no sense in waiting: it would be too late
        await sleep(pause)
```

The important line is the check `now() + pause >= end`. If the server says "come back in 60 seconds" and the user waits at most 20, give up now and use the fallback. Don't sleep first.

```python
async def demo():
    clock, slept = 0.0, []

    async def fake_sleep(seconds):
        nonlocal clock
        clock += seconds
        slept.append(seconds)

    answers = [Temporary(), Temporary(retry_after=3), "wrong address"]

    async def call():
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    options = dict(now=lambda: clock, sleep=fake_sleep, rand=lambda: 1.0)
    print(await with_retry(call, deadline=20, **options), slept)

    answers[:], slept[:] = [Temporary(retry_after=60)], []
    try:
        await with_retry(call, deadline=20, **options)
    except Temporary:
        print("gave up at once", slept)


asyncio.run(demo())
```

```text
wrong address [0.5, 3]
gave up at once []
```

In real code, `call` uses an SDK client with `max_retries=0`, and turns errors of kind "retry" into `Temporary`. If the deadline passes during a call, `TimeoutError` comes out, so the caller handles both. If the SDK's own policy is good enough, skip this function: keep the SDK's retries and put `asyncio.timeout` around the call.

### Set the SDK's values

```python
from openai import OpenAI

client = OpenAI(timeout=60, max_retries=2)  # for background work

fast = client.with_options(timeout=15, max_retries=1)  # a user is waiting
r = fast.responses.create(model="gpt-6-luna", input="Where is my parcel?")
print(r.output_text)
```

`with_options` makes a copy that shares the connections. Claude's SDK has the same two options.

> [!WARNING]
> In the Gemini SDK, the units are different. `HttpOptions(timeout=...)` is in **milliseconds**, and `interactions.create(timeout=...)` is in **seconds**. A `30` in the wrong place means 30 milliseconds, and every call fails. Also, errors from `interactions` are not subclasses of `google.genai.errors.APIError`, so that `except` doesn't catch them. Test your error handling for both.

### Limit how many calls run at once

A **semaphore** is a counter that lets only N tasks in at the same time. For a batch, it is the simplest protection against a flood:

```python
import asyncio

running = most = 0


async def classify(text: str) -> str:  # stands for the model call
    global running, most
    running += 1
    most = max(most, running)
    await asyncio.sleep(0.01)
    running -= 1
    if text == "message 13":
        raise ValueError("bad input")
    return "parcel"


async def main():
    gate = asyncio.Semaphore(5)

    async def one(text):
        async with gate:
            try:
                return await classify(text)
            except ValueError:
                return None  # one bad message must not stop the batch

    results = await asyncio.gather(*(one(f"message {i}") for i in range(40)))
    print("at most", most, "at once,", results.count(None), "failed")


asyncio.run(main())  # -> at most 5 at once, 1 failed
```

A semaphore limits calls *at the same time*, not calls *per minute*. Five fast calls in parallel can still be 600 per minute. For a real limit per minute, see Problem 2.

### Fallbacks

Prepare the answer to "what if the model is not there?" before it happens. From best to simplest:

1. A second model from the same provider. It may still have capacity, but it shares a full outage.
2. A model from another provider. This needs its own tested prompt.
3. An answer without a model: rules, a saved answer, a form, a person.

```python
class Unavailable(Exception):
    pass


def main_model(text):
    raise Unavailable


def rules(text):
    return "delivery_status" if "where" in text.lower() else "needs_human"


def classify(text: str) -> tuple[str, str]:
    for name, step in (("model", main_model), ("rules", rules)):
        try:
            return step(text), name
        except Unavailable:
            continue
    raise Unavailable


print(classify("Where is my parcel?"))  # -> ('delivery_status', 'rules')
print(classify("It arrived broken"))    # -> ('needs_human', 'rules')
```

Return and log **who answered**. A silent fallback can run for weeks with lower quality, and nobody notices.

### Side effects must happen once

The model call itself changes nothing in your systems. If you repeat it, you pay again and get different words. The danger is what comes **after** it: send an SMS, book a courier, refund money.

A job that crashes after the SMS and starts again would send a second SMS, maybe with another text. Save the result of each step under a fixed key:

```python
import sqlite3

db = sqlite3.connect(":memory:")
db.execute("CREATE TABLE steps (key TEXT PRIMARY KEY, result TEXT)")


def once(key: str, action) -> str:
    row = db.execute("SELECT result FROM steps WHERE key = ?", (key,)).fetchone()
    if row:
        return row[0]
    result = action()
    with db:
        db.execute("INSERT INTO steps VALUES (?, ?)", (key, result))
    return result


drafts = iter(["Your parcel comes today.", "Good news! It comes today."])
for run in (1, 2):  # the job runs twice, for example after a crash
    text = once("msg-501:draft", lambda: next(drafts))
    print(run, text)
```

```text
1 Your parcel comes today.
2 Your parcel comes today.
```

The key comes from the **job** ("msg-501"), never from the model's text, because that text changes.

There is still a gap: a crash after the action and before the insert. For the draft, it only costs money. For the SMS or a refund, also send the same key to the outside service as its idempotency key. The Python track covers such keys in Pagination, Idempotency, Versioning and Rate Limits.

## Pitfalls and interview traps

> [!TRAP]
> **`except Exception: retry`.** It repeats a wrong request, a bad key and an empty account, and it hides real bugs. Sort errors first. Only "may work later" is repeated.

> [!TRAP]
> **"429? Then we wait and try again."** Ask which 429. With no credit left, every retry fails until a person acts. This case needs an alert, not a loop.

> [!TRAP]
> **Retrying because the answer was bad.** A wrong answer is not a temporary error. The same prompt often gives the same mistake. Retry with new information, for example the validation error, at most once or twice.

> [!TRAP]
> **Batch work and live users on the same limit.** A night job that still runs in the morning takes all the tokens, and the chat stops. Use a separate project or a lower share for the batch.

## Interview questions

### Q1. Which errors from a model API do you retry?

Those where the same request can succeed later: connection errors, timeouts, 429 for rate, and 5xx such as overloaded. I retry two or three times, with growing pauses and jitter, inside a total deadline.

I don't retry 400, 401, 403 or 404. The request, the key or the model name is wrong, and the tenth try is as wrong as the first. A 429 that means "no credit" or "spend limit" is in this group as well.

And I remember the failures with status 200: cut, empty or refused answers. A cut answer can be tried again with a higher limit. A refusal can't.

### Q2. What are backoff and jitter, and why do you need both?

Backoff means that each pause is longer than the last one, for example 0.5, 1, 2 and 4 seconds. It gives an overloaded service time to recover.

Jitter adds randomness. Without it, all clients that failed at the same moment also return at the same moment, and the service gets a second wave. With it, they are spread over time.

If the response has a `Retry-After` header, I wait at least that long. I also cap the pause and the number of tries. When a user is waiting, a third pause of 4 seconds is often worse than a clear message.

### Q3. How do you set timeouts for a call that can take 40 seconds?

I separate three things. The connect timeout is short, about 5 seconds. The read timeout is the longest silence I accept. With streaming, that can be 20 to 30 seconds even for long answers, because pieces arrive all the time. And there is one deadline for the whole operation with all retries.

The numbers come from data: I take the p99 duration of good calls and add some room. The SDK default of 10 minutes is fine for a night job and wrong for a screen.

If good calls are regularly longer than a user can wait, a timeout is not the solution. Then it's a background job with a status and a push notification.

### Q4. What is wrong with this code?

```python
async def label(text):
    for attempt in range(5):
        try:
            r = await client.responses.create(model="gpt-6-luna", input=text)
            return r.output_text
        except Exception:
            await asyncio.sleep(1)
    return "other"
```

It catches everything, so a wrong key or an empty account leads to five useless rounds. The SDK also retries inside, so this can be 15 calls for one text. The pause is fixed, without jitter and without `Retry-After`. There is no deadline: with the default timeout it can hang for a very long time.

The last line is the worst. A failure becomes the label "other", which looks like a real result. During an outage, thousands of messages get the wrong label and nobody sees an error.

I'd sort the errors, use one retry layer with a deadline, and return a clear "not classified" status that is processed again later.

### Q5. Requests are far below the limit, but you still get 429. Why?

Most likely I hit the other limit. Requests per minute are low, but tokens per minute are full, because the prompts are long. The rate limit headers show both, so I log them.

Other reasons: another service or a batch job in the same project shares the limit. Or the traffic jumped suddenly, and providers also react to a steep rise. Or short bursts: 60 per minute can be enforced as one per second. At OpenAI, a very high output limit also counts early.

And it may not be a rate problem at all but an empty balance. So the first thing I look at is the error code.

### Q6. How would you process 100,000 texts without breaking the limits?

First I ask whether it is urgent. If it can wait until tomorrow, I use the provider's batch API. It is about half the price at all three big providers, and it doesn't compete with live traffic.

If it must run now, I calculate the time from the token limit. Then I build a queue with a few workers, a shared limiter for tokens, and a semaphore. Each text has a status in the database, so a restart continues and doesn't start again.

Failed items go to a separate list after a few tries. I start with 100 texts, check quality and cost, then run the rest. The most expensive error here is a wrong prompt on all 100,000.

### Q7. How do you share one rate limit between several workers?

A limiter in the memory of each process is wrong: four workers would send four times the limit. The counter must live outside, usually in Redis. Before a call, a worker reserves the estimated tokens in a token bucket with an atomic script. If there aren't enough, it waits. After the call, it corrects the estimate with the real usage.

A simpler way for a small system is to divide: four workers, each with a quarter of the limit. It wastes some capacity, but there is nothing to operate.

I aim for about 80% of the official limit. The estimate is never exact, and live traffic needs a reserve. The provider's 429 stays as the last safety net, so the backoff code is still needed.

### Q8. What do you do when the provider is down for an hour?

The feature must have a planned weaker mode. For message sorting, simple rules handle the clear cases, and the rest waits in a queue for later. For a chat, the user sees an honest message and a contact form.

A second provider is possible for important features. But the prompt must be tested there before the outage, with the same evals (tests of answer quality), or I replace an outage by bad answers.

Technically, a **circuit breaker** helps: after many failures, stop calling for 30 seconds and go directly to the fallback. Users don't wait for timeouts, and the provider can recover. When it comes back, I drain the queue slowly.

> [!SENIOR]
> Discuss what the outage costs before you design for it. An hour of manual sorting may be fine for a small company. Then a second provider with a second prompt to maintain is not worth it.

### Q9. A model-driven job sent the same refund twice. How can that happen, and how do you prevent it?

The job called the refund service, then crashed or timed out before it saved the result. The queue started it again. On the second run, the model may even write slightly different arguments, so a check for "same request" by content doesn't find the double.

I prevent it with a key that belongs to the job and the step, for example the ticket number plus "refund". I store it before the action and send it to the payment service as the idempotency key. A second attempt gets the first result back.

In addition, a business rule in the database says at most one refund per order. Such a rule protects me from every kind of repeat, also from a model that asks twice.

### Q10. Should the SDK retry, or your own code?

One of them. I start with the SDK, because its policy is good: it handles network errors, 429 and 5xx, respects `Retry-After` and uses jitter. I set the number of tries and a timeout, and put one deadline around it.

I write my own layer when I need more: different treatment by error code, a fallback after the first failure, a shared retry budget, or metrics for each try. Then I set `max_retries=0` in the SDK.

I check this for each provider. In December 2026, Gemini's older `generate_content` doesn't retry at all by default, and the newer `interactions` tries up to five times.

### Q11. What do you measure and alert on?

The success rate and the duration per feature, model and provider. Errors are counted by **kind**, not as one number: rate limited, overloaded, timeout, bad request, no credit. I also count retries, because a rising number is an early sign while users still see success.

Alerts: "no credit" or 401 goes to a person immediately, because it doesn't heal itself. A high share of fallback answers for ten minutes is an alert too. I also watch the remaining tokens in the rate limit headers and warn at 80%.

Each failed call is logged with the provider's request id, so support can find it.

### Q12. Tell me how a retry policy can make an outage worse.

Suppose the provider becomes slow. My calls time out after 30 seconds, and each is tried three times. Now each user action holds a connection for 90 seconds, and the provider gets three times the traffic at its worst moment. Users press the button again, which adds more.

On my side, open requests pile up, and parts of the API without any AI also get slow. This is a retry storm.

Several things stop it: a small number of tries, one retry layer, jitter, a total deadline, and a circuit breaker. A retry budget is also useful: retries may be at most 10% of normal traffic. And there is a separate limit on how many requests the AI feature can hold, so the login page keeps working.

> [!SENIOR]
> The strongest sentence here: "Retries fix random failures. They make overload worse." Then explain how your code tells the two apart: by the share of failed calls, not by one single error.

## Problem solving

### Problem 1: How long will it take?

A shop wants 30,000 product descriptions translated. One call uses 600 input and 400 output tokens and takes 6 seconds. The limits are 500 requests and 200,000 tokens per minute, input and output together. You want to use at most 80% of each limit. How long does it take, and how many calls run at the same time?

#### Solution

```python
import math

calls, tokens_per_call, seconds = 30_000, 600 + 400, 6

by_requests = 500 * 0.8
by_tokens = 200_000 * 0.8 / tokens_per_call
per_minute = min(by_requests, by_tokens)

print("per minute:", by_requests, by_tokens)
print("hours:     ", calls / per_minute / 60)
print("at once:   ", math.ceil(per_minute / 60 * seconds))
```

```text
per minute: 400.0 160.0
hours:      3.125
at once:    16
```

Tokens are the limit here, not requests. More workers don't help: 16 calls at once already use the full share.

To be faster, change the tokens. Put several short descriptions into one call, so the instructions are sent once. Shorten the instructions. Or ask for a higher limit. If tomorrow is early enough, use the batch API and skip the whole problem.

### Problem 2: A limiter for tokens per minute

Write a **token bucket**: it holds up to `per_minute` tokens and refills all the time. `reserve(n)` waits until `n` tokens are there. `settle` corrects the estimate after the call. Test it with a fake clock.

#### Solution

```python
import asyncio
import time


class TokenLimiter:
    def __init__(self, per_minute: int, now=time.monotonic, sleep=asyncio.sleep):
        self.size, self.rate = per_minute, per_minute / 60
        self.left, self.at = float(per_minute), now()
        self.now, self.sleep = now, sleep
        self.lock = asyncio.Lock()  # first come, first served

    def refill(self) -> None:
        time_now = self.now()
        self.left = min(self.size, self.left + (time_now - self.at) * self.rate)
        self.at = time_now

    async def reserve(self, tokens: int) -> None:
        if tokens > self.size:
            raise ValueError("one call is larger than the limit")
        async with self.lock:
            self.refill()
            while self.left < tokens:
                await self.sleep((tokens - self.left) / self.rate)
                self.refill()
            self.left -= tokens

    def settle(self, reserved: int, used: int) -> None:
        self.left += reserved - used  # can go below zero, that is fine


async def main():
    clock = 0.0

    async def fake_sleep(seconds):
        nonlocal clock
        clock += seconds

    limiter = TokenLimiter(6000, now=lambda: clock, sleep=fake_sleep)
    for used in (3000, 1000, 3000, 3000):
        await limiter.reserve(3000)
        print(f"start at {clock:.0f} s")
        limiter.settle(3000, used)


asyncio.run(main())
```

```text
start at 0 s
start at 0 s
start at 10 s
start at 40 s
```

Points to say out loud:

- The first two calls start at once, because the bucket is full. The later ones wait for the refill.
- The second call used less than reserved, so the third one starts earlier than it would otherwise.
- The check for a call larger than the bucket is important. Without it, the loop waits forever.
- A full bucket plus its refill can let almost twice the limit through in the first minute. If the provider is strict, use a smaller bucket.
- This works in one process. For several workers, move the numbers to Redis and make "refill and take" one atomic script.

## Recap

- Ask first: can the same request succeed later? Only then retry.
- 429 has two meanings: too fast, or no money left. Read the error code.
- Status 200 can still be a failure: cut, empty or refused.
- Back off with growing pauses and jitter, respect `Retry-After`, and stop at a deadline.
- The SDK already retries. Have one retry layer, not two.
- Set the timeout by hand: 10 minutes is too long for a person.
- Limits count tokens as well as requests, and all your workers share them.
- Plan the fallback before the outage, and log who answered.
- Side effects need a key that comes from the job, not from the model's text.
