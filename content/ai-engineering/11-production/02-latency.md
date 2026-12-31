---
title: Latency
summary: "Why model answers are slow, how to measure the first token and the last one, which levers to pull in which order, and how to plan time budgets for chat and voice."
level: advanced
tags: [ai, latency, performance, streaming, voice]
checked: 2026-12-23
---

## Overview

A school has an assistant in its parent app. A mother asks: "Is there school on Friday?" The answer is correct, but it comes after 11 seconds. By then she has closed the app and called the office.

**Latency** is the time between a request and its answer. Normal API calls take milliseconds. Model calls take seconds, because the text is produced one small piece after another. You can't make that disappear, but you can often cut it by half or more, and you can change how the waiting feels.

Interviewers like this topic because it separates guessing from measuring. "Use a faster model" is a guess. "Seventy percent of our time is output tokens, so I'd shorten the answer first" is engineering. You need one formula, four measurements and an order for the levers.

## How it works under the hood

### Where the time goes

```mermaid
flowchart LR
  A["Your code: search, tools"] --> B["Provider reads the prompt"]
  B --> C["Model thinks"]
  C --> D["Model writes"]
```

- **Your code** first: loading data, search, other services.
- **Reading the prompt** is fast, because the model processes many input tokens in parallel.
- **Thinking** is slow. Hidden thinking tokens are produced one by one, like normal output.
- **Writing** is slow for the same reason. (A token is a piece of text, about three quarters of an English word.)

So the most important sentence of this topic is: **output takes time, input takes little**. An answer with half the tokens takes about half the writing time. A prompt with half the tokens often saves only a small part of a second.

### Four numbers to measure

| Number | Meaning |
| --- | --- |
| **TTFT**, time to first token | From sending until anything arrives |
| **Time to first visible text** | Until the user can read a word. Thinking comes before it |
| **Tokens per second** | Writing speed after the first token |
| **Total time** | Until the answer is complete |

Many people say TTFT when they mean the first **visible** text. With a thinking model, the two can be many seconds apart. Say which one you mean.

### The formula

```text
total = your code + calls x TTFT + output tokens / tokens per second
```

An example: 0.4 seconds to the first token, 50 tokens per second, 500 tokens of output. That is 0.4 + 10 = **10.4 seconds**, and 96% of it is writing.

An agent that makes six calls pays the TTFT six times, plus the output of every step, plus the tools between them. That is why agents feel slow even with a fast model.

### The levers, in order

Start with the ones that also save money.

| Lever | What gets shorter | Price you pay |
| --- | --- | --- |
| 1. Write less | Writing | Answers may miss details |
| 2. Think less (lower effort) | Thinking | Weaker on hard cases |
| 3. Fewer calls | TTFT per step | Bigger prompts, less control |
| 4. Run calls in parallel | Waiting in line | More load at once |
| 5. Smaller model | All model time | Quality must be tested |
| 6. Cache the prompt's beginning | Reading | Rules for the prompt's order |
| 7. Prefetch | Your code | Sometimes useless work |
| 8. Buy speed | Queue and writing | A higher price |

Some notes:

- **Write less** by asking for a shape, not for "short": "Answer in one sentence, then at most three bullet points." A hard output limit alone only cuts the text in the middle.
- **Fewer calls** means: don't ask the model for something your code already knows. If the app knows the child's class, load the timetable before the first call. Then the model doesn't need a tool call for it.
- **Prompt caching** helps the first token of long prompts. For a prompt of 1,000 tokens, you may not see a difference.
- **Buying speed:** OpenAI sells a fast mode at twice the normal price, and Gemini a priority tier at 75 to 100% more (December 2026).

Each lever can change the answers, so check quality after each step with your test set.

### Change how the wait feels

Some measures don't shorten the total time at all. They still help:

- **Streaming**: show text while it is written. 10 seconds with words after 0.6 seconds feels fine. 10 seconds of a spinner doesn't.
- **Real status**: "Reading the school calendar", then "Writing the answer". Only show steps that really happen.
- **Useful things first**: show the calendar entry from your database at once, and let the text follow.

> [!NOTE]
> **Coming from mobile or backend:** it is the same idea as a skeleton screen or an optimistic update. The total time is the same, but the user sees progress and stays. The first frame counts here too.

### Percentiles, because averages lie

**p50** is the median: half of the requests are faster. **p95** is the time that 95% stay under, so one user in twenty waits longer. The API Latency and Throughput topic in the Python track explains them. With models, the gap between the two is unusually wide, because:

- Output length varies from 20 to 2,000 tokens.
- Thinking takes longer for hard questions.
- Provider load changes during the day.
- A silent SDK retry doubles or triples a single request.

The median and the slow tail need different cures. Shorter answers move the median. For the tail, look first at **why** those requests were slow: long output, a retry, or a slow tool?

### A budget for chat and one for voice

A **latency budget** divides a target into parts, so each part has a limit and an owner. For a chat, suppose the target is "first visible text within 1.5 seconds at p95":

| Part | Budget |
| --- | --- |
| Network and API | 150 ms |
| Load data, search | 350 ms |
| Model until first visible text | 900 ms |
| Reserve | 100 ms |

In this budget there is no room for a second model call before the text, and not much for thinking. You see that **before** you build it.

Voice is harder. A gap that is fine on a screen feels broken on the phone. Suppose the school's phone line for sick notes should start speaking 1 second after the parent stops:

| Part | Budget |
| --- | --- |
| Notice that the person has finished | 300 ms |
| Finish the speech to text | 150 ms |
| Model until the first sentence | 400 ms |
| First sound from text to speech | 150 ms |

That works only with a small model, almost no thinking, short sentences, and speech that starts with the **first sentence**, not with the full answer. When a slow tool is needed, the assistant says so: "One moment, I'll look that up." The Voice and Realtime Assistants topic continues here.

## Code examples

### A calculator for decisions

Before you change anything, put your measured numbers into the formula:

```python
def seconds(output, thinking=0, calls=1, ttft=0.4, speed=50, own=0.3):
    """output and thinking are tokens per call, speed is tokens per second"""
    return own + calls * (ttft + (output + thinking) / speed)

options = {
    "today": seconds(400, thinking=300),
    "half the prompt": seconds(400, thinking=300, ttft=0.3),
    "low effort": seconds(400, thinking=50),
    "shorter answer": seconds(120, thinking=300),
    "both": seconds(120, thinking=50),
}
for name, value in options.items():
    print(f"{name:<16}{value:5.1f} s")
```

```text
today            14.7 s
half the prompt  14.6 s
low effort        9.7 s
shorter answer    9.1 s
both              4.1 s
```

Halving the prompt is work and changes nothing that a user can feel. Shorter answers and less thinking together bring almost 15 seconds down to 4.

### A stopwatch for any stream

This wrapper passes the pieces through and measures them. The clock is a parameter, so a test needs no real waiting.

```python
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass


@dataclass
class Timing:
    first_any: float | None = None        # first event, thinking included
    first_text: float | None = None       # first word the user can read
    total: float = 0.0
    completed: bool = False


async def timed(
    pieces: AsyncIterator[tuple[str, str]], timing: Timing, now=time.monotonic
) -> AsyncIterator[str]:
    start = now()
    try:
        async for kind, text in pieces:   # kind: "thinking" or "text"
            if timing.first_any is None:
                timing.first_any = now() - start
            if kind == "text":
                if timing.first_text is None:
                    timing.first_text = now() - start
                yield text
        timing.completed = True
    finally:
        timing.total = now() - start      # also when the user leaves
```

`completed` is important. A user who leaves after two seconds looks like a very fast answer in your statistics if you don't mark it.

```python
import asyncio

clock = 0.0


async def fake_stream():
    global clock
    script = [(0.4, "thinking", ""), (2.0, "thinking", ""),
              (0.1, "text", "Yes, "), (0.1, "text", "until noon.")]
    for wait, kind, text in script:
        clock += wait
        yield kind, text


async def main():
    timing = Timing()
    words = [w async for w in timed(fake_stream(), timing, now=lambda: clock)]
    print("".join(words))
    print(f"any {timing.first_any:.1f}, text {timing.first_text:.1f}, "
          f"total {timing.total:.1f}")


asyncio.run(main())
```

```text
Yes, until noon.
any 0.4, text 2.5, total 2.6
```

The first token came after 0.4 seconds, and the user still saw nothing for 2.5. A dashboard with only TTFT would call this fast.

### The same stopwatch with a real provider

With Gemini, text arrives in `step.delta` events:

```python
from google import genai

client = genai.Client()


async def gemini_pieces(question: str):
    stream = await client.aio.interactions.create(
        model="gemini-helium", input=question, stream=True,
        generation_config={"thinking_level": "low", "max_output_tokens": 2048},
    )
    async for event in stream:
        if event.event_type == "step.delta":
            is_text = event.delta.type == "text"
            yield ("text", event.delta.text) if is_text else ("thinking", "")


async def ask():
    timing = Timing()
    async for word in timed(gemini_pieces("Is there school on Friday?"), timing):
        print(word, end="")
    print(timing)


asyncio.run(ask())
```

For the others, only the source function changes. OpenAI sends `response.output_text.delta` for text. Claude's `messages.stream` gives a `text_stream`, or raw `content_block_delta` events when you also want to see the thinking. The Streaming Responses topic compares all three.

### Do independent work at the same time

The assistant needs three things before it can answer. They don't depend on each other:

```python
import asyncio
import time


async def load(name: str, seconds: float) -> str:   # stands for a query or a call
    await asyncio.sleep(seconds)
    return name


async def main():
    start = time.monotonic()
    for name, wait in (("timetable", 0.1), ("events", 0.2), ("rules", 0.3)):
        await load(name, wait)
    print(f"one after another: {time.monotonic() - start:.1f} s")

    start = time.monotonic()
    async with asyncio.TaskGroup() as group:
        group.create_task(load("timetable", 0.1))
        group.create_task(load("events", 0.2))
        group.create_task(load("rules", 0.3))
    print(f"together: {time.monotonic() - start:.1f} s")


asyncio.run(main())
```

```text
one after another: 0.6 s
together: 0.3 s
```

Together, the slowest part decides. The same works for model calls: a long report with five independent sections can be written by five calls at once. Two things to watch: parallel calls use up your rate limit faster, and calls that start together can't read each other's prompt cache, because it isn't written yet.

### Compare two versions honestly

A single stopwatch run proves nothing. Compare percentiles over the same questions:

```python
import random
from statistics import mean, quantiles

rng = random.Random(4)


def simulate(typical_tokens: int, retry_share: float) -> list[float]:
    times = []
    for _ in range(400):
        tokens = rng.lognormvariate(0, 0.6) * typical_tokens
        retry = 8.0 if rng.random() < retry_share else 0.0
        times.append(0.4 + tokens / 50 + retry)
    return times


def show(name: str, times: list[float]) -> None:
    cuts = quantiles(times, n=100)
    print(f"{name:<14} mean {mean(times):4.1f}  p50 {cuts[49]:4.1f}  "
          f"p95 {cuts[94]:4.1f}")


show("before", simulate(200, retry_share=0.08))
show("shorter text", simulate(100, retry_share=0.08))
show("no retries", simulate(200, retry_share=0.0))
```

```text
before         mean  5.8  p50  4.6  p95 14.0
shorter text   mean  3.5  p50  2.6  p95 10.0
no retries     mean  5.2  p50  4.4  p95 10.4
```

The numbers are simulated, but the pattern is common. Look only at p95, and the two changes seem equal: both bring it down to about 10 seconds. The median tells them apart. Shorter text makes the feature faster for everybody. Removing the retries helps only the unlucky users.

## Pitfalls and interview traps

> [!TRAP]
> **"We stream, so we are fast."** Streaming doesn't shorten the total time. If another program waits for the complete JSON, streaming brings nothing at all.

> [!TRAP]
> **Measuring in the office.** Your laptop, a warm cache, a short question, no load. Measure in production, from the server and from the phone, and separate new chats from long ones.

> [!TRAP]
> **Cutting the prompt first.** It feels natural, but input is the cheap part in time. Look at the output tokens before you delete useful context.

> [!TRAP]
> **Adding a small model in front.** A router or a safety check before the main call adds its full time to every request. Run a safety check in parallel with the main call, and route with plain code where you can.

> [!TRAP]
> **Lowering the timeout to improve p95.** It turns slow answers into errors, or into retries that make the tail longer. First find out why the answers are slow.

## Interview questions

### Q1. Why are language models slow compared to normal APIs?

Because the output is produced one token at a time, and each token needs a pass through the whole model. The next token can't start before the last one is known.

Reading the prompt is different. All input tokens are processed together, so 2,000 extra input tokens cost little time, while 2,000 extra output tokens at 50 per second cost 40 seconds.

Reasoning models add hidden thinking tokens before the visible answer, and those are produced in the same slow way. So when somebody says "the model is slow", I first ask how many tokens it writes, including the ones we don't see.

### Q2. What is time to first token, and why does it matter?

It is the time from sending the request until the first piece arrives. For a person who reads a streamed answer, it decides if the product feels alive.

I separate it from the first **visible** text. With a thinking model, the first token may come after 0.4 seconds and the first readable word after 5. The user only feels the second number.

It matters less when nobody watches. For a background job or a JSON answer that another program needs, only the total time counts.

### Q3. How do you make a slow AI feature faster?

I measure first: our own code, time to first text, output tokens including thinking, and number of calls. Then I work on the largest part.

Usually that is output. So I ask for a shorter shape and lower the effort. Next, I remove calls: load known data before the first call, and combine steps. Independent work runs in parallel. Then I test a smaller model.

Prompt caching helps with long prompts. Streaming and an honest status improve the feeling. Paying for a faster tier comes last.

After each step I run the test set, because nearly every lever can also change the answers.

### Q4. Input or output: where do you save tokens to reduce latency?

Output, almost always. Suppose 0.4 seconds to the first token and 50 tokens per second. Cutting the answer from 400 to 200 tokens saves 4 seconds. Cutting the prompt from 4,000 to 2,000 tokens saves a small part of the 0.4.

There are exceptions. With a very long prompt, such as a 300-page document, reading takes noticeable time, and caching or retrieval helps. In an agent, the prompt is read again on every step, so it adds up.

For **cost** the picture is different. There, a long prompt can be the largest part of the bill. So I say clearly which of the two I'm optimising.

### Q5. What is wrong with this function?

```python
async def reply(question: str) -> str:
    topic = await ask_model(f"Which topic is this? {question}")
    safe = await ask_model(f"Is this harmful? {question}")
    data = await search(question)
    draft = await ask_model(f"{data}\n{question}")
    return await ask_model(f"Make this shorter: {draft}")
```

Four model calls and a search, all one after another. The user sees nothing until the last one is finished.

The first three steps are independent, so they can run together. The topic is never even used. The last call exists only because the prompt before it didn't ask for a short answer: we pay for a long text and then for a second text. I'd ask for the right length in the main prompt.

That leaves the search and the safety check in parallel, then one streamed call. If the check fails, I discard the rest. From about five waits in a row to two.

### Q6. How do you measure latency in production?

On the server, I record for each model call: start, first event, first visible text, end, output tokens, thinking tokens, retries and how it ended. These go into the trace, so I can see search and tools next to the model.

In the app, I measure what the user feels: from the tap to the first word on the screen. The difference between the two is network and rendering.

I look at p50 and p95 per feature, model and version, never only at the average. Cancelled answers get their own label, or they make the numbers look better. And I compare versions on the same day, because the provider's speed changes with its load.

### Q7. p50 is fine at 2 seconds, but p95 is 19 seconds. What do you do?

I take 30 of the slow requests and look at their traces. The typical causes are easy to tell apart.

If they have many output tokens, a few questions trigger very long answers or long thinking. Then I set a better shape or lower the effort for them. If they contain a retry, it is a rate limit or a provider problem: 19 can be a 15-second timeout plus a good second try. If a tool is slow, the model isn't the problem.

For pure bad luck at the provider there is **hedging**: if nothing has arrived after the p95 time, send a second request and use the faster one. It costs a few percent more. I use it only for calls without side effects.

### Q8. A smaller model has twice the tokens per second. Is the feature twice as fast?

Not automatically. The total is time to first token plus tokens divided by speed. If the smaller model writes longer answers or thinks more, it can lose its advantage. If it makes more mistakes in an agent loop, it needs extra steps, and each step costs time.

And if half of our time is search and other code, a model that is twice as fast saves only a quarter of the total.

So I compare the time per **finished task** on real examples, together with quality. Often a small model with a well-made prompt wins clearly for simple tasks. But I want to see it, not assume it.

### Q9. How would you plan the time for a voice assistant?

I start from the target and divide it. If the reply should begin about one second after the person stops, I need time to detect the end of speech, finish the text, get the first sentence from the model and start the audio. The model gets less than half of it.

So: a small model close to the user's region, very low effort, short sentences. Everything is streamed, and speech starts with the first sentence. Data that is probably needed is loaded when the call begins.

If a tool takes longer, the assistant says a short true sentence first. The other option is a speech-to-speech model, which removes steps but gives less control. I'd test both with real calls.

### Q10. (Senior) The team wants to buy the provider's fast tier. How do you decide?

I ask what the time is made of first. A fast tier speeds up the model's part only. If 40% of our time is a slow search, it can't help there.

Then I compare it with the free levers. Fewer output tokens make the answer faster **and** cheaper. A fast tier at twice the price does the opposite. So shorter answers and lower effort come first.

If we are still too slow, I'd test it on a share of traffic and measure two things: seconds saved at p50 and p95, and an effect on the product, for example fewer abandoned chats. Then I'd buy it only for the calls where a person waits, never for background work.

### Q11. (Senior) Product wants "answers under one second". How do you respond?

I ask which second: first word, or complete answer? And at which percentile? Then I show the formula. At 50 tokens per second, a complete answer in one second means about 30 tokens, which is one short sentence.

Then I offer what is possible. First words in about a second with a small model and streaming. Full answers in under a second for frequent questions from a cache. Instant results from our own database, with the text following.

I also ask what the goal behind it is. If people leave while they wait, showing the calendar entry at once may solve it without any change to the model. We agree on a number at p95 and put it on the dashboard.

### Q12. When is latency not worth optimising?

When nobody is waiting. A nightly job that sorts emails can take six hours. There I'd rather use the batch API at half price, which is the opposite trade: slower and cheaper.

It's also wrong when quality matters more. If a tax assistant needs 25 seconds of thinking to be right, I show progress and don't cut the thinking. People accept waiting for valuable work, if they see that something happens.

And I stop when the numbers are good enough. Going from 1.5 to 1.2 seconds may cost weeks, and no user notices it.

> [!SENIOR]
> Good candidates mention the conflict between three goals. Lower effort is faster and cheaper but can be worse. Hedging is faster but dearer. Batch is cheaper but slower. Say which one the feature needs most, and which one you give up.

## Problem solving

### Problem 1: Start speaking early

A voice assistant must not wait for the full answer. Write a generator that takes pieces of text from a stream and yields a sentence as soon as it is complete. "3.30" must not be split. The last sentence may have no full stop.

#### Solution

A sentence ends with `.`, `!` or `?` **followed by a space**. In a stream you don't know yet what follows, so you must wait for one more character.

```python
import re
from collections.abc import Iterable, Iterator

END = re.compile(r"(?<=[.!?])\s+")


def sentences(pieces: Iterable[str]) -> Iterator[str]:
    buffer = ""
    for piece in pieces:
        buffer += piece
        *done, buffer = END.split(buffer)
        yield from done
    if buffer.strip():
        yield buffer.strip()


stream = ["The club", " ends at 3", ".", "30. Pl", "ease bring", " a drink! ", "Bye"]
for sentence in sentences(stream):
    print(sentence)
```

```text
The club ends at 3.30.
Please bring a drink!
Bye
```

Points to say out loud:

- "3." at the end of a piece isn't sent, because no space follows yet. The next piece shows that it was a time.
- "Dr. Khan" would be split. For speech, that is a small pause and acceptable. A list of abbreviations fixes the common ones.
- If the first sentence is long, the caller still waits. So the prompt should ask for a short first sentence.

### Problem 2: Bring a report under 20 seconds

A tool writes a class report in five sections. Today one call writes 2,000 tokens at 50 per second, with 0.5 seconds to the first token. The sections don't depend on each other. What do you change, and what does it bring?

#### Solution

```python
ttft, speed, sections = 0.5, 50, 5

one_call = ttft + 2000 / speed
parallel = ttft + 2000 / sections / speed
shorter = ttft + 1200 / sections / speed
with_intro = shorter + ttft + 80 / speed      # a last call writes the summary

for name, value in [("one call", one_call), ("five in parallel", parallel),
                    ("and shorter", shorter), ("plus a summary", with_intro)]:
    print(f"{name:<18}{value:5.1f} s")
```

```text
one call           40.5 s
five in parallel    8.5 s
and shorter         5.3 s
plus a summary      7.4 s
```

Five parallel calls bring the largest gain, from 40 seconds to under 9. The price: the instructions are sent five times, and the sections can repeat each other. So give each call the list of all sections and tell it which one it writes.

The final summary needs the finished sections, so it can't run in parallel. Even with it, the report stays far below 20 seconds. In reality, the slowest of the five calls decides, so measure p95 with real texts.

## Recap

- Total time = your code + calls x TTFT + output tokens / speed.
- Output and thinking take time. Input takes little.
- Measure the first **visible** text, not only the first token.
- Pull the levers in order: write less, think less, fewer calls, parallel, smaller model, cache, prefetch, then pay for speed.
- Streaming changes the feeling, not the total.
- Look at p50 and p95. The median and the tail need different cures.
- Give each part of the path a budget before you build.
- Check quality after every change, and stop when it's fast enough.
