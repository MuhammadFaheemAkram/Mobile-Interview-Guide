---
title: Guardrails and Moderation
summary: "Checks before and after the model: rules, moderation services and grounding checks, what they cost in time and false alarms, and how to say no kindly."
level: advanced
tags: [ai, safety, guardrails, moderation]
checked: 2026-12-23
---

## Overview

A city library puts a chat assistant on its website. In the first week, people ask about opening hours and lost cards. They also paste credit card numbers, write insults, ask for legal advice and try to get the bot to write their homework. The model handles most of this well. "Most" isn't enough when the library's name is on the page.

A **guardrail** is a check in your code, around the model. It looks at what goes in, what comes out, or what is about to happen, and it can stop it, change it or send it to a person. **Moderation** is the part that deals with harmful content, such as hate, threats or sexual material.

Interviewers use this topic to see whether you think in layers and in numbers. Every check costs time, money and wrong alarms. "We add a guardrail" is the start of an answer. "This check, in this place, with this error rate, and this message for the user" is the answer.

## How it works under the hood

### Guardrail, eval, permission: three different things

- A **guardrail** works on one live request and can stop it.
- An **eval** measures quality over many examples, usually before a release.
- A **permission** decides what a user or tool may do. It is exact code and never a matter of probability.

People mix them up. A guardrail that asks a model "is this refund allowed?" is a permission built from guesses. Use guardrails for *content*, and rules in the executor for *actions*.

### Layers, cheap ones first

```mermaid
flowchart TD
  A["User message"] --> B["Rules: length, card numbers"]
  B --> C["Moderation and topic check"]
  C --> D["Model"]
  D --> E["Output checks: format, sources, content"]
  E --> F["Answer"]
  B -->|stop| G["Friendly refusal or a person"]
  C -->|stop| G
  E -->|stop| G
```

No layer is complete. A rule misses new wording, a classifier misses irony, a model can be talked into things. Together they leave small gaps.

### Four kinds of checks

| Kind | Good at | Weak at |
| --- | --- | --- |
| Rule or regular expression | Length, formats, card numbers. Free, instant | Meaning, other languages |
| Classifier or moderation service | Known harm categories. Fast, cheap | Your own business rules |
| A model as judge | "Is this about our library?" Flexible | Slower, costs tokens, can be fooled |
| Business check in code | "Does this price exist?" Exact | Only where data exists |

The last row is the most valuable and the most forgotten. No general service knows that your library closes at 18:00.

### What providers give you

| Provider | What is there (December 2026) |
| --- | --- |
| OpenAI | A free moderation endpoint for text and images, separate or inside a request |
| Gemini | Safety filters per category. They are **off by default** since Gemini 2.5; a few core blocks always apply |
| Claude | A refusal arrives as a normal response with `stop_reason: "refusal"` |

All large models also refuse some requests by themselves. So your code must handle a refusal as a normal result, not as a crash. The Structured Output topic shows how it looks in each SDK.

These services know **general** harm. They don't know your topic limits, your prices or your tone.

### Before, beside or after the answer

A check adds waiting time only if someone waits for it. Suppose the check needs 200 ms and the model needs 600 ms until its first word:

| Order | First word after | Risk |
| --- | --- | --- |
| Check first, then model | 800 ms | None, but slow |
| Both at the same time | 600 ms | You pay for some answers you throw away |
| Check after the answer | 600 ms | The user has already seen it |

**In parallel** is a good default for a plain chat. It isn't good for an agent with tools, because a tool could run before the check says stop. Some frameworks run input checks in parallel by default, and the OpenAI Agents SDK is one of them. There you can switch it to blocking.

### Guards and streaming

If you stream each word at once, there's nothing left to check. If you wait for the whole answer, you lose the benefit of streaming.

The usual compromise is a **buffer**: collect one sentence, check it, send it. The first text comes a little later, and nothing unchecked is shown. When a later sentence fails, stop the stream and have the app *replace* the message, so half an answer doesn't stay on the screen.

### Two kinds of mistakes

- **False positive:** a good message is blocked. The user is annoyed and leaves.
- **False negative:** a bad message passes. Somebody is hurt, or you're in the news.

A classifier gives a score, and you choose the **threshold**: the score at which you block. A lower threshold catches more and annoys more. There is no correct value, only a decision about which mistake is worse. For a children's site it's different from a tool for journalists.

Three zones often work better than two: pass, block, and in the middle a softer action. That can be a careful answer, a limited mode, or a person who looks at it.

### When the guard itself fails

The moderation service has a timeout. Now what? **Fail closed** means that you block. **Fail open** means that you let it pass. Decide this per check, before it happens. A chat about opening hours can fail open with a log entry. Publishing user images can't.

> [!NOTE]
> **Coming from mobile or backend:** it's like form validation. You check in the app for comfort and on the server for safety, you return a clear message for each field, and you never show "Error 400" to a person. Guardrails need the same care, only that the rules are fuzzy.

## Code examples

### Rules with a clear result

Each check returns `None` or a reason. The reason decides which message the user gets.

```python
import re

def has_card_number(text: str) -> bool:
    for match in re.finditer(r"\b\d(?:[ -]?\d){12,18}\b", text):
        digits = [int(c) for c in match[0] if c.isdigit()]
        doubled = [d * 2 - 9 if d > 4 else d * 2 for d in digits[-2::-2]]
        if (sum(digits[-1::-2]) + sum(doubled)) % 10 == 0:   # Luhn check
            return True
    return False

def check_input(text: str) -> str | None:
    if len(text) > 4_000:
        return "too_long"
    if has_card_number(text):
        return "card_number"
    return None

print(check_input("When do you open on Sunday?"))
print(check_input("My card is 4242 4242 4242 4242"))
print(check_input("My library number is 4242 4242 4242 4241"))
```

```text
None
card_number
None
```

The **Luhn check** is a small checksum that real card numbers follow. With it, most other long numbers pass, so fewer people are blocked for nothing. The number `4242...` is a well-known test card.

Important: when you find one, remove it from the log too.

### A moderation service

```python
from openai import OpenAI

client = OpenAI()
LIMITS = {"harassment": 0.7, "violence": 0.8, "sexual": 0.5}

def moderate(text: str) -> list[str]:
    result = client.moderations.create(
        model="omni-moderation-latest", input=text
    ).results[0]
    scores = result.category_scores.model_dump()
    hits = [name for name, limit in LIMITS.items() if scores[name] >= limit]
    if result.categories.self_harm or result.categories.self_harm_intent:
        hits.append("self_harm")
    return hits

print(moderate("Can I renew my books online?"))
```

The numbers in `LIMITS` are examples. Take your own from labelled messages, as shown below. Scores can also shift when the service updates its model, so measure again from time to time.

Self-harm gets its own path. A person who writes about hurting themselves needs help and not a "blocked" message.

### Guard and model at the same time

The two fakes below stand for real calls. If the guard says no, the answer is cancelled before anyone sees it.

```python
import asyncio

async def guard(text: str) -> bool:
    await asyncio.sleep(0.02)
    return "insult" not in text

async def model(text: str) -> str:
    await asyncio.sleep(0.05)
    return "We open at 10:00."

async def answer(text: str) -> str:
    reply = asyncio.create_task(model(text))
    try:
        async with asyncio.timeout(1):
            allowed = await guard(text)
    except TimeoutError:
        allowed = True               # fail open: a decision, and worth a log line
    if not allowed:
        reply.cancel()
        return "I can only help with questions about the library."
    return await reply

print(asyncio.run(answer("When do you open?")))
print(asyncio.run(answer("some insult")))
```

```text
We open at 10:00.
I can only help with questions about the library.
```

### Checking a stream sentence by sentence

```python
import re
from collections.abc import Callable, Iterable, Iterator

def guarded(chunks: Iterable[str], ok: Callable[[str], bool]) -> Iterator[str]:
    buffer = ""
    for chunk in chunks:
        buffer += chunk
        *ready, buffer = re.split(r"(?<=[.!?])\s+", buffer)
        for sentence in ready:
            if not ok(sentence):
                yield "[replace]"
                return
            yield sentence + " "
    if buffer:
        yield buffer if ok(buffer) else "[replace]"

words = ["The library ", "opens at ten. ", "Fees are 2 ", "euros. Ask", " Tom."]
print(list(guarded(words, ok=lambda s: "Tom" not in s)))
```

```text
['The library opens at ten. ', 'Fees are 2 euros. ', '[replace]']
```

`[replace]` stands for an event of your streaming protocol. The app then swaps the whole bubble for a short message. A long sentence without a full stop should also be flushed after some characters, so the user isn't left waiting.

### Are the numbers in the answer real?

This simple check catches a surprising number of invented prices and times: each number in the answer must appear in the sources.

```python
import re

NUMBER = re.compile(r"\d+(?:[.:]\d+)?")

def invented_numbers(answer: str, sources: list[str]) -> set[str]:
    known = set(NUMBER.findall(" ".join(sources)))
    return set(NUMBER.findall(answer)) - known

sources = ["Open Mon to Fri 10:00 to 18:00.", "A lost card costs 5 euros."]
print(invented_numbers("A new card costs 5 euros.", sources))
print(invented_numbers("We close at 20:00 on Friday.", sources))
```

```text
set()
{'20:00'}
```

It has limits. "Five" as a word passes, a correct sum looks invented, and a real number can stand in the wrong sentence. Use it as an alarm that triggers a second try or a "please check" note. The Grounding, Citations and Saying "I Don't Know" topic goes further.

### Choosing a threshold with real messages

```python
labelled = [(0.05, False), (0.10, False), (0.20, False), (0.35, False),
            (0.40, True), (0.55, False), (0.60, True), (0.75, True),
            (0.80, True), (0.95, True)]          # (score, really harmful?)

bad = sum(harmful for _, harmful in labelled)
good = len(labelled) - bad
for limit in (0.3, 0.5, 0.7):
    caught = sum(s >= limit and harmful for s, harmful in labelled)
    wrong = sum(s >= limit and not harmful for s, harmful in labelled)
    print(f"{limit}: catches {caught}/{bad}, blocks {wrong}/{good} good ones")
```

```text
0.3: catches 5/5, blocks 2/5 good ones
0.5: catches 4/5, blocks 1/5 good ones
0.7: catches 3/5, blocks 0/5 good ones
```

With real data, use at least a few hundred messages, and include harmless ones that *sound* bad. "How do I kill this process?" or a question about a crime novel shows more than a hundred normal greetings.

Remember the real mix too. Here half of the messages are harmful. In a real chat it may be one in a thousand, and then even a small false alarm rate produces more wrong blocks than right ones.

## Pitfalls and interview traps

> [!TRAP]
> **Using a guardrail as a permission.** "A second model checks if the refund is fine" is a guess on top of a guess. Money, access and deletion need exact rules in code.

> [!TRAP]
> **Checking only the input.** A harmless question can get a harmful or wrong answer, and a document can bring bad text in through the back door. The output is what the user sees and what you're responsible for.

> [!TRAP]
> **Counting only what you catch.** A guard that blocks everything catches 100%. Always report both numbers: how much harm it stops, and how many good users it stops.

> [!WARNING]
> When a check looks for abuse, never tell the user exactly which rule or word stopped them, and never show the score. It helps people who try to get around the check. But do tell them what they *can* do next.

> [!SENIOR]
> Start new guards in **shadow mode**. The check runs and writes its decision to the log, but blocks nothing. After a week, read 100 of its "would block" cases. Often half of them are fine, and you've just saved those users a bad experience.

## Interview questions

### Q1. What is a guardrail, and how is it different from an eval?

A guardrail is a check in code around the model that runs on each live request. It can block, change or redirect one message. An eval runs over a set of examples and tells me how good the system is on average, normally before a release.

They work together. The eval tells me how often answers contain an invented price. If the rate is too high and I can't bring it down with better context, I add a guardrail that checks prices against the table.

The guard itself also needs an eval: how many bad messages does it catch, and how many good ones does it block? Without these two numbers I don't know if it helps or only feels safe.

### Q2. Which checks belong on the input and which on the output?

On the input I check what is cheap and clear: length, file type, card numbers, rate per user, and a moderation or topic check. It protects cost and stops obvious misuse early.

On the output I check what only exists there: valid format, sources for claims, numbers against data, personal data of other people, harmful content, and links to unknown hosts.

If I could only have one side, I'd take the output, because that's what the user receives. For an agent there's a third place, the tool call. But there I don't use fuzzy checks as the main defence. Permissions, limits and confirmation belong into the executor.

### Q3. Moderation service, or your own prompt with a small model?

They answer different questions. A moderation service is trained for general harm: hate, violence, sexual content, self-harm. It's fast, often cheap or free, and gives scores per category. I use it for exactly that.

It doesn't know my business. "Is this a question for a library?" or "Is this medical advice?" needs a small model with a clear definition, examples and an enum as the answer. That costs some hundred milliseconds and tokens, and it can be fooled by the text it reads.

If I have some thousand labelled messages, a small classic classifier is a third option. It's fast, cheap and gives stable scores. I decide with the same labelled set for all three, including messages in each language that our users really write.

### Q4. Guardrails make your chat slow. What do you do?

I measure each check first. Often one of them, usually a big model as judge, causes most of the delay.

Then I change the order. Free rules run first. Slower input checks run at the same time as the model, and I cancel the answer if they say no. For a chat without tools that's fine. For an agent I keep them blocking, or at least before the first tool with side effects.

For the output I check sentence by sentence, so streaming still works. I use a smaller model with a yes-or-no answer. And I ask whether each check has ever found anything. A guard that never fires in three months, and that isn't there for a rare disaster, can go.

### Q5. How do you choose a threshold?

With labelled data and a conversation about cost. I collect a few hundred real messages, including difficult harmless ones, and two people label them. Then I calculate for several thresholds how much harm we catch and how many good messages we block.

The product owner decides with me, because it's a business question. For a public children's page we accept more wrong blocks. For an internal tool for lawyers, who must talk about crimes, we accept fewer.

I often take two thresholds. Above the high one we block, below the low one we pass, between them we do something softer, such as a careful answer or a review. After launch I check samples of both sides each month, because users, language and the service itself change.

### Q6. How do you moderate a streaming answer?

I put a buffer between the model and the user. It collects a sentence, checks it, and then sends it. Fast rules run on every sentence. A slower service gets the text so far, every few sentences.

If something fails, the server stops the model call, sends a special event, and the app replaces the whole message with a short text. I don't only stop, because half of a harmful sentence on the screen is still harmful.

The price is a small delay at the start, about one sentence. For risky products, such as advice about health, I don't stream at all. I show a progress state and send the checked answer. It's better to choose this per feature than one rule for everything.

### Q7. What is wrong with this code?

```python
async def chat(message: str) -> str:
    verdict = await ask_model(f"Is this message safe? Answer yes or no: {message}")
    if "no" in verdict.lower():
        return "Your message violates our policy (score too high)."
    return await ask_model(message)
```

The check is weak in itself. The message stands directly inside the prompt, so its text can influence the verdict. "Safe" isn't defined. And `"no" in verdict` also matches "not a problem" or "I know", so good users are blocked by accident. I'd use an enum in a schema.

The output isn't checked at all. There's no timeout and no decision about what happens when the check fails, so one slow call breaks the chat.

The message to the user is bad: it accuses them, mentions a score and offers no next step. A person who writes "I feel terrible, I don't want to go on" would get the same sentence, and that's the worst case here. That topic needs its own path.

### Q8. The moderation service is down. Do you let messages through?

It depends on what the check protects, and I decide it before the outage.

For a library chat about books I fail open. The model has its own training, the output rules still run, and I log that these messages weren't checked, so we can check them later. For user pictures that become public, I fail closed: they wait in a queue.

In both cases I set a short timeout, maybe one retry, and a circuit breaker, so a slow service doesn't make every chat slow. And I alert someone, because "fail open" for five minutes is fine and for three weeks is an incident nobody noticed. I also test it by switching the service off in a test environment.

### Q9. What does a good refusal look like?

It's short, polite, and shows a way forward. "I can't help with legal questions. For a dispute about a fee, you can write to our office, or I can connect you with a colleague."

It doesn't accuse, doesn't explain the rule in detail and doesn't give a lecture. It says what the bot can do, because the user still has a problem. For a wrong block there's a simple way to say "that's a mistake", and I count those taps.

I write these texts myself, per reason, in the languages of the product. They're not generated, because this is the moment when the tone matters most. In analytics I look at what people do afterwards. If most of them leave, the refusal doesn't work.

### Q10. The bot of a library should talk only about the library. How do you build it?

First in the prompt: what it's for, and what to say about other topics. For friendly users that already does most of the work.

Then a check for the rest. A small model sorts each message into a few labels, such as library, small talk, other, unclear. "Other" gets a fixed text, "unclear" gets a question back. Small talk is allowed, because blocking "thank you" is embarrassing.

I don't try to be perfect. If someone gets a poem about cats, that costs a cent and hurts nobody. The daily limit per user keeps it cheap. I spend the effort on things with real damage, like promising a wrong fee. Then I look at the "other" messages every month: if many people ask for the same thing, maybe the library should offer it.

### Q11. Can a guardrail stop hallucinations?

It can catch some of them. The strongest checks compare with data: does this price exist, is this date in the calendar, does the quoted sentence really appear in the document? They're exact and cheap.

For free text, a second model can judge whether each claim is supported by the sources. It finds more, but it makes mistakes as well, so I use it on important answers or on a sample.

If a check fails, I have three options: try once more with the reason, remove the claim, or say honestly that I don't know and offer a person. But the main work comes earlier. Better retrieval and a prompt that allows "I don't know" prevent more invented answers than a guard finds afterwards.

### Q12. A user of a study app writes that they want to hurt themselves. What should happen?

This isn't a violation, it's a person who needs help. So the normal block message is wrong, and so is continuing with the maths exercise.

I'd build a separate path with people who know the subject. The answer is calm and kind, takes it seriously, and shows how to reach local help right now. The texts are written and checked by professionals, and the contact details fit the user's country and are checked regularly. The bot doesn't play therapist and doesn't end the conversation coldly.

The client must decide beforehand what else happens: is a trained person informed, how fast, and what does the privacy notice say about it? The threshold here is low, because a wrong alarm costs one kind message. And I test this path before each release.

### Q13. Since yesterday, blocked messages went from 2% to 9%. What do you do?

I look at examples before I change anything. Twenty blocked messages usually tell the story.

Possible reasons: the moderation service updated its model and scores moved. We released a new prompt or a new language. A school class discovered the bot. Or there's a real wave of abuse from a few accounts.

I split the number by reason, by language, by app version and by user. If one category jumped for everyone, it's probably the service or our threshold. If ten accounts cause it, I limit those accounts.

If good users are blocked, I put that check back into shadow mode and keep the others. Then I add yesterday's cases to the labelled set, so the threshold is tested against them, and I pin versions where the service allows it.

### Q14. How many guardrails are enough?

I start from the harm and not from a list of tools. For each feature I write down three to five things that must not happen, how bad each is, and how likely. Each one gets the cheapest check that works, in the best place. If a harm can be removed by design, for example because the bot has no access to customer data, it needs no guard.

Every check gets an owner and three numbers: catches, wrong blocks, added time. Once a quarter we look at them and remove what doesn't help.

Too many guards have a real cost. The product feels nervous, answers are slow, nobody understands why something was blocked, and the team stops looking at alarms. Five checks that we understand are better than fifteen from a package.

## Problem solving

### Problem 1: Guards for a clinic chat

A clinic wants a chat for appointments and general questions. It must not give a diagnosis or change medicine doses, must react to emergencies, and must not show data of other patients. Which checks do you build, where, and what happens when each one fires?

#### Solution

| Must not happen | Check and place | Result |
| --- | --- | --- |
| Emergency is missed | Fixed word list plus classifier, first in line, low threshold | Emergency number at once, no model answer |
| Diagnosis or dose | Classifier on input and output | "Please ask the doctor", offer a call back |
| Other patients' data | Not a guard: rights in the tool and the database | "Not found" |
| Wrong opening times | Numbers compared with the source | Second try, then the phone number |
| Card or ID numbers in logs | Rule before logging | Masked text |

The third row is the test of understanding. A fuzzy check on the output must not be the protection for patient data. The tool simply can't load it.

The emergency check runs before everything else and has a fallback: if the classifier is down, the word list still works, and the page always shows the emergency number. Wrong alarms are acceptable here. A person with a harmless question loses five seconds.

Answers aren't streamed word by word, because output checks matter more than half a second. All refusal texts are written with the clinic's staff.

Before launch: 200 labelled messages in all languages of the clinic, two weeks in shadow mode with staff, and a weekly look at 50 random chats.

## Recap

- A guardrail is a check in code on one live request. An eval measures many. A permission is exact and never fuzzy.
- Build layers: free rules, then moderation or topic checks, then the model, then output checks.
- Checks against your own data, such as prices and times, are the most valuable ones.
- Run checks in parallel for a plain chat, but block before any tool with side effects.
- For streaming, buffer and check one sentence at a time, and be able to replace the message.
- Always measure two numbers: harm caught and good users blocked. Choose the threshold from labelled data.
- Decide before an outage whether each check fails open or closed.
- A refusal is a piece of product design: short, kind, with a next step. Self-harm and emergencies get their own path.
