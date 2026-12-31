---
title: Examples and Step-by-Step Reasoning
summary: "How to teach with examples, choose and order them, pick them per request, and when asking a model to reason in steps helps, does nothing or hurts."
level: core
tags: [ai, prompting, few-shot, reasoning]
checked: 2026-12-23
---

## Overview

You want to teach a new employee in an electronics shop to sort customer messages. You have two tools. You can **show** three sorted messages, or you can ask them to **think aloud** before they decide.

The same two tools exist for language models:

- **Examples in the prompt.** With no examples it is called **zero-shot**. With a few, it is **few-shot**. A "shot" is just one example.
- **Step-by-step reasoning.** The model writes intermediate steps before the final answer. The known name is **chain of thought**.

Both were famous tricks in 2022. Both still matter, but their roles have changed. Current models follow plain instructions well, and many of them already reason in hidden steps before they answer.

Interviewers ask about this topic to see if your knowledge is up to date. "I always add 'think step by step'" is an answer from the past. A good answer says when examples are worth their cost, who does the reasoning now, and how you would measure both.

## How it works under the hood

### Why examples work

A model continues the text in front of it. If the text shows three pairs of message and label, the most likely continuation of the fourth message is a label in the same style.

The model is **not** being trained. Nothing in it changes, and the next request starts from zero. The examples are only text that you pay for on every call. The effect is called **in-context learning**.

Examples are strong at showing things that are hard to describe:

| Good use | Why words are not enough |
| --- | --- |
| Tone and level of detail | "Friendly but brief" means something else to everyone |
| Borderline cases | A rule says what is normal, an example shows the edge |
| An unusual output style | One sample is clearer than a paragraph |

They are weak at facts and large rule sets. Don't use twenty examples to teach a price list.

> [!NOTE]
> **Coming from mobile or backend:** examples in a prompt are like the example payloads in API documentation. Developers read the sample first and the field description second. Models behave in a similar way, including the bad side: if the sample is wrong, people copy the mistake.

### Models copy more than you intended

From a set of examples, a model picks up everything they have in common: length, punctuation, language, even the topic. If all your sample messages are angry, a calm message looks unusual.

A 2021 study of GPT-3 described three clear effects:

- **Majority:** a label that appears more often in the examples is chosen more often.
- **Recency:** a label near the end is chosen more often.
- **Common words:** familiar label names are preferred to rare ones.

Another study from the same year found that only changing the **order** of the same examples could move results from very good to almost random. Today's models are far more stable, but the direction of these effects is still worth testing.

### How to choose examples

1. **Start with none.** Write a clear instruction, run your test set, and look at the failures.
2. **Add examples for the failures**, mainly the borderline cases. An easy example teaches nothing new.
3. **Cover each label**, in roughly equal numbers.
4. **Vary the rest:** length, tone, language, spelling mistakes.
5. **Mix the order**, so that the same labels don't sit together.
6. **Stop early.** Anthropic's guide suggests three to five. After that, each new one usually adds less.

The examples must also agree with the rules. If the rules say "one sentence" and a sample shows three, expect three.

### Static or dynamic

**Static** examples are the same in every request. They are simple, easy to review, and they sit at the start of the prompt, where caching makes them cheap.

**Dynamic** examples are picked per request: search a pool of solved cases for the ones most similar to the new input. This helps when you have hundreds of good cases and very different inputs.

```mermaid
flowchart LR
  A["New message"] --> B["Find similar solved cases"]
  P["Pool of checked examples"] --> B
  B --> C["Build prompt"]
  C --> D["Model"]
  D --> E["Label"]
```

Dynamic selection has a price: a search step, a pool that somebody must keep correct, and less caching, because the prompt changes on every request.

### Chain of thought, then and now

A model writes one token after another. A **token** is a small piece of text. If it must give the final number first, it has no room to work. If it writes the steps first, each step becomes input for the next one.

In 2022 one added sentence, "Let's think step by step", raised a GPT-3 model from 17.7% to 78.7% on a test of school maths problems. That made the trick famous.

Then the providers moved the idea into the model. A **reasoning model** is trained to produce its own steps, usually hidden, before the visible answer. You control the amount with a setting called effort or thinking level. The topic Reasoning Models and Thinking covers it.

What that changes in your prompt:

| Situation | What to do |
| --- | --- |
| Reasoning model, hard task | Describe the goal and limits. Raise the effort |
| Reasoning model, simple task | Lower the effort. Don't ask for steps |
| Small model, or thinking switched off | Asking for short steps can still help |
| You need the reasons for a reviewer | Ask for a brief explanation as a field |

OpenAI's guide says that "think step by step" is unnecessary with reasoning models and can sometimes hurt. A Wharton study from 2025 measured little or no gain on such models, with clearly more time and tokens.

You can still guide **what** to consider: "Check the date rule before the amount." That is domain knowledge. The model doesn't have it.

### The explanation is not proof

When a model explains its answer, the explanation is also generated text. It is often helpful and often right. But research shows that the written steps don't always reflect what really led to the answer. Use an explanation to find problems, never as evidence that the answer is correct. For evidence, ask for a quote you can check, or recompute the result.

### Self-consistency: ask several times, then vote

Run the same question several times and take the most common answer. The paper that introduced this in 2022 reported a gain of 17.9 points on one maths test.

It works when wrong answers are **spread out** and the right one repeats. It fails when the model makes the same mistake each time. It also costs k times as much for k runs. Today, a higher effort level is usually the first thing to try. Voting still has one good side effect: disagreement tells you that a case is difficult, so you can send it to a person.

### Decomposition: smaller questions

**Decomposition** means splitting one big task into steps that you control: first extract the facts, then decide, then write the reply.

You gain a check between the steps, and you can use a cheap model for the easy ones. You lose time, because the calls run one after the other, and an early mistake travels to the end. Split when a middle result can be **checked**. The Workflow Patterns topic goes deeper.

## Code examples

### Building a few-shot prompt

Keep examples as data, not as text glued into a prompt. Then you can test, count and reorder them.

```python
EXAMPLES = [
    ("Where is my order? It should be here by now", "delivery"),
    ("Charger gets very hot, is that normal?", "repair"),
    ("Changed my mind, never opened it", "return"),
    ("Do you sell gift cards?", "other"),
]

RULES = """Sort a customer message of an electronics shop into one label.
delivery: anything about a parcel on its way or missing
return: the customer wants to give a product back
repair: a product doesn't work as it should
other: everything else
If a faulty product should go back, use repair: the workshop decides first."""

def build(message: str, examples: list[tuple[str, str]]) -> str:
    shown = "\n".join(
        f"<example>\n<message>{text}</message>\n<label>{label}</label>\n</example>"
        for text, label in examples)
    return f"<examples>\n{shown}\n</examples>\n\n<message>{message}</message>"

print(build("My tablet won't charge", EXAMPLES[:1]))
```

```text
<examples>
<example>
<message>Where is my order? It should be here by now</message>
<label>delivery</label>
</example>
</examples>

<message>My tablet won't charge</message>
```

The tags show clearly where an example ends. The alternative is to write the examples as a fake conversation, with user and assistant turns. Both work. Tags are easier to log and review, and nobody mistakes them for real history.

### Calling the model (Gemini)

The label is a closed list, so the schema carries it. The rules and the examples explain what the labels mean.

```python
from typing import Literal
from google import genai
from pydantic import BaseModel

class Sorted(BaseModel):
    label: Literal["delivery", "return", "repair", "other"]

client = genai.Client()

def sort_message(message: str, examples=EXAMPLES) -> str:
    result = client.interactions.create(
        model="gemini-helium",
        store=False,
        system_instruction=RULES,
        input=build(message, examples),
        generation_config={"thinking_level": "low", "max_output_tokens": 2000},
        response_format={"type": "text", "mime_type": "application/json",
                         "schema": Sorted.model_json_schema()},
    )
    return Sorted.model_validate_json(result.output_text).label

print(sort_message("The box arrived, but the lamp inside is broken"))
```

The same depth setting is `reasoning={"effort": "low"}` in the OpenAI Responses API and `output_config={"effort": "low"}` for Claude. For an easy task like this one, compare the lowest level with no examples, the lowest level with examples, and one level higher. The cheapest one that passes your test set wins.

### A quick check for lopsided examples

```python
from collections import Counter

def warnings(examples, labels=("delivery", "return", "repair", "other")):
    counts = Counter(label for _, label in examples)
    found = [f"no example for {name}" for name in labels if not counts[name]]
    if counts and max(counts.values()) > 2 * min(counts.values()):
        found.append(f"unbalanced: {dict(counts)}")
    tail = [label for _, label in examples[-3:]]
    if len(tail) == 3 and len(set(tail)) == 1:
        found.append(f"last three are all {tail[0]}")
    return found

print("ours:", warnings(EXAMPLES))
lopsided = [("Lost parcel", "delivery")] + [("Broken", "repair")] * 4
for line in warnings(lopsided):
    print(line)
```

```text
ours: []
no example for return
no example for other
unbalanced: {'delivery': 1, 'repair': 4}
last three are all repair
```

Put a check like this in your unit tests. People add examples for months, and nobody counts.

### Picking examples per request

An **embedding** is a list of numbers that represents a text, so that similar texts get similar numbers. This demo counts shared words. A real embedding model also understands meaning, so "refund" and "money back" would be close.

```python
import hashlib, re
import numpy as np

POOL = [
    ("The parcel says delivered but nothing is here", "delivery"),
    ("My order is two days late, where is it", "delivery"),
    ("I want to send the headphones back, wrong colour", "return"),
    ("Can I get my money back without the box", "return"),
    ("The screen flickers since this morning", "repair"),
    ("Kettle stopped working after a week", "repair"),
    ("Do you open on public holidays", "other"),
]

def embed(text: str, size: int = 512) -> np.ndarray:
    vector = np.zeros(size)
    for word in re.findall(r"[a-z]+", text.lower()):
        digest = hashlib.sha256(word.encode()).digest()
        vector[int.from_bytes(digest[:4]) % size] += 1
    return vector / (np.linalg.norm(vector) or 1)

MATRIX = np.stack([embed(text) for text, _ in POOL])
```

The selection takes the most similar cases, but at most one per label. Without that limit, all examples could show the same label, and the model would simply copy it.

```python
def pick(message: str, k: int = 3) -> list[tuple[str, str]]:
    scores = MATRIX @ embed(message)
    chosen, labels = [], set()
    for i in np.argsort(-scores, kind="stable"):
        text, label = POOL[i]
        if label not in labels:
            chosen.append((text, label))
            labels.add(label)
        if len(chosen) == k:
            break
    return chosen[::-1]              # the most similar one goes last

for text, label in pick("Can I send the kettle back, it stopped working"):
    print(f"{label}: {text}")
```

```text
delivery: The parcel says delivered but nothing is here
repair: Kettle stopped working after a week
return: I want to send the headphones back, wrong colour
```

This is a good set for a difficult message: it shows both candidate labels side by side.

> [!WARNING]
> Keep your test cases out of the example pool. If the test message itself is in the pool, the model sees the answer, and your score looks wonderful. This is **leakage**, and it happens easily, because both lists come from the same logs.

### Voting, and what it can't repair

If each run is right with probability `p`, and the runs are independent, this is the chance that the majority is right:

```python
from math import comb

def majority(p: float, runs: int) -> float:
    need = runs // 2 + 1
    return sum(comb(runs, w) * p**w * (1 - p)**(runs - w)
               for w in range(need, runs + 1))

for p in (0.8, 0.6, 0.4):
    print(p, [round(majority(p, runs), 2) for runs in (1, 3, 5, 9)])
```

```text
0.8 [0.8, 0.9, 0.94, 0.98]
0.6 [0.6, 0.65, 0.68, 0.73]
0.4 [0.4, 0.35, 0.32, 0.27]
```

The last line is the lesson. If the model is usually wrong on a question, voting makes it wrong **more reliably**. And real runs aren't independent: the same prompt leads to the same misunderstanding. So real gains are smaller than this table.

### Split, and let code do the arithmetic

A library asks for the fine on late books. The model reads the message. Python applies the rule. The model here is scripted, so that you can see the flow:

```python
import json

def fake_model(prompt: str) -> str:
    return '{"books": 3, "days_late": 5}'

def fine(message: str, ask=fake_model) -> float:
    facts = json.loads(ask(f"Extract books and days_late as JSON.\n{message}"))
    if not (0 < facts["books"] <= 20 and 0 <= facts["days_late"] <= 365):
        raise ValueError(f"unlikely facts: {facts}")
    billable = max(0, facts["days_late"] - 2)        # the first two days are free
    return round(facts["books"] * billable * 0.20, 2)

print(fine("I have three books, they were due five days ago"))  # -> 1.8
```

A reasoning model can probably calculate this. But the code is free, always the same, and easy to test when the rule changes. Leave language to the model and rules to code.

## Pitfalls and interview traps

> [!TRAP]
> **"I always add 'think step by step'."** With reasoning models it is unnecessary, and it may only add cost. Say which model you mean, and mention the effort setting.

> [!TRAP]
> **Only easy examples.** Four obvious messages teach what the model already knows. The value lies in the borderline case and the reason behind its label.

> [!TRAP]
> **Asking for the answer first and the reason second.** Without hidden thinking, the model decides at the first word and then writes a defence of it. If you want visible reasoning to help, the reasoning field must come **before** the answer field.

> [!TRAP]
> **Real customer data in examples.** Names and phone numbers in an example are sent with every request, for every user, and can appear in answers to strangers. Rewrite examples with invented details.

> [!SENIOR]
> Examples age. The return policy changes in March, the rules in the prompt are updated, and three old examples still show the old policy. The model may follow the examples. Give each example an owner and a reason, and re-run the test set when a policy changes.

## Interview questions

### Q1. What are zero-shot and few-shot prompting?

Zero-shot means that I give only the instruction. Few-shot means that I add some solved examples to the prompt, usually three to five.

Nothing is trained. The examples are text in the context window, so they work for that request only, and I pay for them on every call.

With current models I start with zero-shot and a clear instruction, because it is often good enough and it is cheaper. I add examples when the test set shows a pattern that words don't fix, usually tone, an unusual format or borderline cases.

If I needed hundreds of examples to reach the quality, I would look at dynamic selection, a small classic classifier or fine-tuning.

### Q2. How do you choose examples?

From failures. I run the prompt without examples, group the errors, and pick cases that show the right decision at the point where the model went wrong.

I cover each class, keep the numbers balanced, and vary length and style so the model doesn't learn an accidental pattern. I remove personal data, and I check that every example follows the written rules.

Then I measure. If an example doesn't improve the score, it goes out, because it costs tokens on every request.

And I keep these cases out of the test set. Otherwise the model has already seen the answers, and my number means nothing.

### Q3. Does the order of examples matter?

It can. Early studies on GPT-3 showed large effects: the same examples in another order could give very different accuracy, and labels near the end were chosen more often.

Modern models are much less sensitive, but I don't assume that the effect is zero. I mix the labels, avoid putting several of the same kind at the end, and with dynamic selection I place the most similar example last.

Then I test two or three random orders. If the score moves a lot, the prompt is fragile, and the task needs clearer definitions. If it stays stable, I choose one order and keep it fixed, which also helps prompt caching.

### Q4. When do examples hurt?

When they disagree with the instructions, the model often follows the example. When they are too similar, it copies details such as length or topic. When they are unbalanced, it leans towards the frequent label.

They can also hurt a strong reasoning model by narrowing how it approaches the problem. And they always add tokens and one more thing to maintain.

So I treat examples like dependencies: useful, but each one needs a reason. In an evaluation I always include a version without any. Sometimes the simple version wins, and then I can delete a page of prompt.

### Q5. What is chain-of-thought prompting, and is it still useful?

It means asking the model to write intermediate steps before the answer. It helps because each written step becomes input for the next one. In 2022 it raised results on maths tests dramatically.

Today, reasoning models do this internally. They were trained for it, and I control the depth with an effort setting. The magic sentence adds little there, and it may cost time.

It is still useful for a small model, or one with thinking switched off, and when I want a visible explanation for a reviewer. I may also tell the model which checks matter in my domain, because that is information it doesn't have.

### Q6. Can you show users the model's reasoning as an explanation?

I can show an explanation, but I'm careful about what I claim. The text is generated. It isn't a log of what happened inside the model, and studies found cases where the stated reasons left out what really influenced the answer.

For users I prefer evidence: the sentence from the policy, the row from the database, the calculation done in code. They can check those.

Also, providers often hide the raw thinking or return only a summary, so a feature shouldn't depend on it.

In a regulated decision, such as credit or health, I wouldn't present generated reasons as the official explanation. The decision itself should come from rules that a person can audit.

### Q7. What is wrong with this prompt?

```text
Classify the review as positive or negative. Think step by step.

Review: Great shop! -> positive
Review: Love it! -> positive
Review: Best service ever! -> positive
Review: Awful. -> negative

Answer with one word only.
Review: {review}
```

It asks for steps and for one word only, so the instructions conflict. For this task steps aren't needed at all.

The examples are three to one in favour of positive, and all are extreme and short. Real reviews are mixed: "Good phone, but it took three weeks." The prompt doesn't say what to do with that.

I would add a `mixed` label or a clear rule for mixed reviews. I would use two borderline examples per label, put the review in tags, and use structured output with a fixed list of labels. Then I would check whether the examples are needed at all.

### Q8. What is self-consistency, and when would you pay for it?

I ask the same question several times and take the most common answer. If the errors are random, the majority is better than a single run.

It multiplies the cost, and it doesn't fix systematic mistakes. If the model misunderstands the question, it misunderstands it five times.

I would use it for rare and valuable decisions with a short, comparable answer, for example a contract type. I would first compare it with one run at higher effort, which is often cheaper for the same quality.

The part I like most is the disagreement signal. If no answer wins clearly, I don't pick one anyway. I send the case to a person.

### Q9. When would you split a task into several calls?

When a middle result can be checked, when the steps need different models or tools, or when one long prompt handles many cases badly.

For an insurance letter I might extract the facts, validate them against the database, and only then write the reply. If the extraction is wrong, I stop before the letter exists.

The cost is latency and more code, and errors add up. If each of four steps is right 95% of the time, all four are right in only about 81% of cases, unless checks catch the errors.

So I measure the single call first and split only for a reason.

### Q10. How would you run dynamic few-shot selection in production?

I keep a pool of a few hundred cases that a person has checked, each with a label, a reason and a date. When a message arrives, I embed it, find the nearest cases, and limit how many come from one label.

I log the ids of the chosen examples with each request. Without them I can't explain a bad answer.

New cases enter the pool from corrected mistakes, after review. A wrong label in the pool spreads to every similar message.

Then I compare it with static examples. Dynamic selection breaks part of the prompt cache and adds a search, so it must win clearly to stay.

### Q11. Your few-shot classifier drops from 94% to 88% after a model upgrade. What do you do?

First I check that the drop is real: same test set, several runs, and the same settings. Then I go back to the old model for live traffic, if it is still available.

Next I look at the differences case by case. Often one pattern explains most of them. For example, the new model follows an old example too literally, or it refuses a type of message.

I test three variants on the new model: no examples, the current ones, and fresh ones chosen from the new failures. Examples are often tuned to the old model's weaknesses, so removing them is a serious option.

I also compare effort levels. When the score is back, I switch traffic in steps.

### Q12. Few-shot, a classic classifier, or fine-tuning for sorting two million messages a month?

I start with the volume, since at this scale the price per message decides. I use the language model with a few examples to build the first version and to help label data. Humans check a sample.

With a few thousand good labels, I train a small classic classifier on embeddings. It costs almost nothing per message and answers in milliseconds. It handles the clear cases, and unclear ones go to the language model.

Fine-tuning a language model comes last, when neither reaches the quality and the labels are stable. It means a training process, hosting and repeating the work when the base model retires.

I would show the client the cost per thousand messages and the error rate for each option, side by side.

## Problem solving

### Problem 1: Repair the example set

A travel agency sorts requests into `change`, `cancel` and `question`. The model labels too many messages as `cancel`. These are the examples:

```text
"Please cancel my trip" -> cancel
"I want to cancel" -> cancel
"Cancel booking 55" -> cancel
"How do I change my date?" -> change
"We can't travel on Friday" -> cancel
```

What is wrong, and what would you write?

#### Solution

Four of five labels are `cancel`, and the last one is too. There is no `question`. The fourth example is unclear: is it a question or a change? The fifth is the worst. "We can't travel on Friday" may well be a wish for another date, and the example teaches the model to cancel a holiday.

```text
cancel: the customer clearly wants to end the booking
change: the customer still wants to travel, but differently
question: the customer asks for information and requests no action
If it isn't clear whether to change or cancel, use question. A wrong
cancellation costs the customer money, and a question costs one message.

"Please cancel booking 55" -> cancel
"What does it cost if we cancel?" -> question
"We can't travel on Friday" -> question
"Can we fly on Saturday instead?" -> change
"Our plans fell through, please refund us" -> cancel
"Add a second bag for my son" -> change
```

Now each label has two examples, and the word "cancel" appears in an example that isn't a cancellation. The rule for unclear cases follows the cost of a mistake. That is a business decision, so confirm it with the client.

### Problem 2: Vote, and notice disagreement

Write a function that asks `runs` times, returns the majority label, and returns `None` when fewer than 60% agree. Test it without a real model.

#### Solution

```python
from collections import Counter
from collections.abc import Callable

def vote(ask: Callable[[], str], runs: int = 5, need: float = 0.6) -> str | None:
    counts = Counter(ask().strip().lower() for _ in range(runs))
    label, votes = counts.most_common(1)[0]
    return label if votes / runs >= need else None

def scripted(*answers: str) -> Callable[[], str]:
    it = iter(answers)
    return lambda: next(it)

print(vote(scripted("lease", "Lease", "loan", "lease ", "lease")))  # -> lease
print(vote(scripted("lease", "loan", "other", "loan", "lease")))    # -> None
```

`None` means "a person should look". In production, start three calls at the same time. If all three agree, the result is decided, because 3 of 5 is 60%. Only otherwise run the other two. That saves 40% of the calls on easy cases.

## Recap

- Zero-shot is an instruction only. Few-shot adds solved examples. Nothing is trained, and you pay for them on every call.
- Start without examples. Add them for observed failures and borderline cases.
- Balance the labels, mix the order, remove personal data, and check examples against the rules.
- Pick examples per request when you have a large checked pool. Limit examples per label and log their ids.
- Reasoning models think in steps by themselves. Control depth with effort, and add domain knowledge, not magic sentences.
- A written explanation is generated text, not proof. Ask for evidence you can check.
- Voting reduces random errors, not systematic ones. Disagreement is a useful signal for human review.
- Split a task when the middle result can be checked. Let code do the arithmetic.
- Keep examples and test cases apart, or your score is fiction.
