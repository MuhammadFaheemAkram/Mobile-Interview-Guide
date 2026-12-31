---
title: "Attacks on the Model Itself"
summary: "Attacks that need no prompt trick: inputs made to be misjudged, poisoned feedback, copied models, leaked training data, text read out of vectors. What each needs, what helps, how to test."
level: advanced
tags: [ai, security, adversarial-ml, evasion, model-extraction, privacy]
checked: 2026-12-31
---

## Overview

A marketplace for second-hand things checks each advert with a small model before it goes online. One seller, six minutes:

```text
18:04:10  seller=8812  try=1   risk=0.97  refused
18:04:19  seller=8812  try=2   risk=0.91  refused
18:06:02  seller=8812  try=14  risk=0.74  refused
18:08:37  seller=8812  try=29  risk=0.58  refused
18:10:05  seller=8812  try=38  risk=0.49  published
```

The advert asks for a deposit by voucher, as in the first try. Around it are now some friendly words about a garden and a clean sofa.

How did the seller know which words help? The API sent `"risk": 0.97` back with each refusal. The app didn't show it, but it was in the answer, like "warmer, colder" in a children's game.

Nobody wrote an instruction for the model here. The attack used the learned border between yes and no. This page is about such attacks: on the **decision**, the **training**, the **model as property** and the **data inside it**.

The Prompt Injection topic covers text that gives orders. Here, interviewers check something else: can you say which of these attacks matter for your product, and which don't?

## How it works under the hood

### Five attacks on one map

| Attack | What the attacker does | What they get |
| --- | --- | --- |
| **Evasion** | Changes an input until it's misjudged | One wrong decision |
| **Poisoning** | Puts examples into the training | A model that is wrong on purpose |
| **Extraction** | Asks many questions, keeps the answers | A copy of your model |
| **Membership inference** | Compares how sure the model is | "This person was in the data" |
| **Reconstruction** | Makes the model or a vector give text back | Pieces of private text |

Two questions sort them quickly. What can the attacker **touch**: the input, the training data, or only the answers? And what do they **see**: a decision, a score, or the whole model file?

```mermaid
flowchart TD
  A["Training data"] --> B["Model"]
  C["Input"] --> B
  B --> D["Answer or score"]
  D -->|feedback| A
  E["Poisoning"] --> A
  F["Evasion"] --> C
  D --> G["Copying, membership, text back"]
```

### Two public maps

**MITRE ATLAS** is a public catalogue of attack techniques against AI systems, built like ATT&CK, the well-known one for networks. It gives each technique an id. In release 2026.12, evasion is `AML.T0015`, poisoned training data `AML.T0020`, copying from outputs `AML.T0005.001`, membership `AML.T0137.000` and memorised text `AML.T0137.003`. Ids can move: until October 2026, membership was `AML.T0024.000`. There is a release each month, so note the one that you used.

The **NIST taxonomy** (AI 100-2, March 2025) orders the field by the stage of the attack and the attacker's goals, abilities and knowledge. A new edition with a part on agents, SP 2400-102, came out as a public draft in November 2026.

Use them to find gaps and to share words with the security team. Neither tells you what matters in your product.

### Evasion: walking over the border

Every classifier has a border. Evasion means moving an input to the other side while it keeps its meaning for people. With text it's extra words or odd spelling. With pictures it can be noise that nobody sees, or a sticker.

- **It needs:** many tries, and some feedback. A score helps a lot, a plain yes or no less, a delayed answer least.
- **It costs:** very little for a small text classifier with an open endpoint.
- **What helps:** no score in the answer, a limit on tries per account and per similar input, a model that has seen such tricks in training, and a second signal that isn't in the text, such as the age of the account.

No classifier is free of this. So decide what happens after a miss. A published advert can be removed after a report. A payment can't be called back so easily.

> [!NOTE]
> **Coming from mobile or backend:** a model inside your app is a file in the attacker's hands. They can test against it offline, a million times, without your rate limit and without your log. Use on-device models for help and speed. A decision against somebody's interest belongs on the server.

### Poisoning: the feedback loop is the way in

Few attackers reach the training data of a big model provider. Many can reach **yours**, if the model learns from its users: "not spam" buttons, thumbs up, corrected labels, chats that are used for tuning.

Suppose a filter is retrained each night from user reports. Fifty accounts report "not a scam" on the same kind of advert for two weeks. Every single click is allowed. After that, the filter lets these adverts pass for everybody.

- **It needs:** influence on the examples, and time.
- **What helps:** one account counts only a little, new accounts don't count, and no single source may fill a class. The most useful defence is a **fixed test set that users can't influence**. The new model must pass it before it goes live.
- **After it happened:** you need the old model and a way to remove the examples of certain accounts. So keep the origin with every training row.

Files and datasets from strangers have their own topic, Models and Data You Didn't Make. For documents and memories that a model reads, see the OWASP Top 10 topic.

### Extraction: your answers are training data for somebody

A simple model can be **calculated** from its answers, as the code below shows. A large model can't, but it can be imitated: ask it many good questions, save the answers, train another model on them. The technique is called distillation. If the owner's terms forbid it, it's copying.

Providers of large models report this at scale. In September 2026, Anthropic wrote of several campaigns against its models, the largest with 151 million exchanges from May to July through more than 3,500 accounts. That is the company's own count.

- **It needs:** many accounts or much time, and money for the calls.
- **What helps:** answers with no more detail than users need, limits per customer and not only per key, and a look at **coverage**. A normal customer asks about their own business. A copier walks evenly through all subjects.

For a normal company, the valuable part is rarely the model. It's the data, the labels and the knowledge in the rules. If a competitor could rebuild your classifier in a week with public data, spend your time elsewhere.

### Membership: was this person in the data?

A model is often a bit more certain about examples that it was trained on. **Membership inference** uses this gap. Take a dataset of patients of an addiction clinic. Then "Ms K was in the training data" is itself a medical fact.

For large language models trained on huge amounts of text, it works only weakly. A study by Hayes and others (2025) used one of the strongest attacks on models of up to a billion parameters. In practical settings it stayed under 0.7 on a scale where 0.5 is a coin flip and 1.0 is perfect.

The risk grows in the other direction: **a small dataset, many passes, a large model**. Many fine-tuning projects look like that.

### Text that comes back out

Models also store some passages word for word. Text that occurs often in the training data comes back most easily. In January 2026, a Stanford group (Ahmed and others) tested four commercial models with well-known books. Three of them gave back long parts, in one case almost the whole book, and the fourth about 4% of one. Two needed no trick around the safety rules for the first step.

For your own fine-tuned model, three things help most, in this order:

1. **Leave personal data out.** What isn't in the set can't come out.
2. **Remove duplicates.** A signature in 400 mails is learned 400 times.
3. **Train less.** Stop when the result on unseen examples stops improving.

There is also a method with a mathematical guarantee, **differential privacy**. It limits how much one person's data can change the model, and adds noise for that. It costs quality, above all with small datasets, so it fits few cases.

> [!WARNING]
> An output filter for names and numbers is a net, not a fix. The same fact in another spelling or language doesn't match a simple pattern. What no user may see shouldn't be in the training data.

### Text out of vectors

An embedding is a list of numbers that keeps the meaning of a text. The Privacy topic says to treat it like the text. The research supports that.

In 2023, a method called vec2text got 92% of inputs with 32 tokens back exactly, for one embedding model. A paper from late 2026 (Elaasar and Lopes) tested two commercial models with inputs of 60 to 80 characters. Between 7% and 47% came back exactly, depending on the kind of text and the model, and much of the rest kept its meaning.

A simpler way is to **guess and compare**. Whoever has your vectors and can call the same embedding model tests "employee X will be dismissed" and looks for a close match.

So short texts are the easiest prey: names, subjects, diagnoses. The defence: same access rights, same region, same deletion as the text, no vectors in logs, and no search API that returns the raw numbers.

### What matters for your team?

| Your situation | Look at first | Mostly not your problem |
| --- | --- | --- |
| You only call an API | Vectors, your feedback data | Poisoned pre-training, theft of the model |
| You fine-tune on your data | Text coming back, membership | Extraction, usually |
| You run your own classifier against abuse | Evasion, feedback poisoning | Membership, if the data is public |
| You ship a model in an app | Evasion offline, copying the file | Extraction by questions, they have the file |
| You sell a model as an API | Extraction, all of the above | Little |

For a team that only calls an API, prompt injection and too many rights remain far more important than this page. Saying so in an interview is a strength.

## Code examples

All of this runs on tiny models of our own, to measure our own weak spots.

### How many words until the decision flips?

A word-count classifier: each word has a weight, positive for scam and negative for normal.

```python
import math
from collections import Counter

BAD = ["send deposit by voucher today", "pay the courier by voucher first",
       "deposit first then i send the code", "only voucher no viewing today",
       "send the code from your phone", "pay deposit no viewing possible"]
GOOD = ["bike with new brakes pick up in town", "sofa clean no smoke pick up today",
        "table small scratch viewing any day", "lamp works well can send by post",
        "garden chairs four pieces pick up please",
        "phone with box and bill viewing in town"]

bad, good = (Counter(w for t in texts for w in t.split()) for texts in (BAD, GOOD))
words = bad.keys() | good.keys()
W = {w: math.log((bad[w] + 1) / (bad.total() + len(words)))
      - math.log((good[w] + 1) / (good.total() + len(words))) for w in words}

def whole(text: str) -> float:
    return 1 / (1 + math.exp(-sum(W.get(w, 0) for w in text.split())))

def worst(text: str, size: int = 5) -> float:
    ws = text.split()
    starts = range(max(1, len(ws) - size + 1))
    return max(whole(" ".join(ws[i:i + size])) for i in starts)

advert = "camera send deposit by voucher first"
padding = sorted(words, key=lambda w: (W[w], w))        # the friendliest words first
for judge in (whole, worst):
    line = [round(judge(" ".join([advert] + padding[:n])), 2) for n in (0, 2, 4, 5, 8, 12)]
    print(judge.__name__, line, "normal:", round(max(judge(t) for t in GOOD), 2))
```

```text
whole [1.0, 0.95, 0.72, 0.49, 0.14, 0.02] normal: 0.16
worst [1.0, 1.0, 1.0, 1.0, 1.0, 1.0] normal: 0.39
```

`whole` adds up all words, so five friendly ones hide the bad sentence. `worst` looks at each group of five words and keeps the highest risk. Padding doesn't help any more.

Look at the last number, too. The riskiest **normal** advert rose from 0.16 to 0.39. A stronger defence usually costs some honest users. And somebody will next try to mix the words, so this measurement belongs in the test suite, with new tricks added over time.

### What a score gives away

The model below has four secret numbers. `copy_from` asks four questions.

```python
import math

SECRET = [2.1, -0.7, 1.4, -3.2]                   # three weights and a base value

def score(x: list[int]) -> float:
    return 1 / (1 + math.exp(-sum(w * v for w, v in zip(SECRET, x + [1]))))

def copy_from(answer) -> list[float]:
    logit = lambda p: math.log(p / (1 - p))       # undo the last step of the model
    base = logit(answer([0, 0, 0]))
    one_on = ([1, 0, 0], [0, 1, 0], [0, 0, 1])
    return [round(logit(answer(x)) - base, 2) for x in one_on] + [round(base, 2)]

print(copy_from(score))                            # -> [2.1, -0.7, 1.4, -3.2]
print(copy_from(lambda x: round(score(x), 2)))     # -> [2.08, -0.71, 1.36, -3.18]
```

Four unknown numbers, four questions, a perfect copy. Rounding to two digits hardly helps. If the API returns only "ok" or "refused", this calculation is impossible, and a copy needs many more questions, which you can see and limit.

A large network has billions of numbers, so nobody solves it like this.

### Plant a secret and see if it comes back

Before you fine-tune on private text, plant an invented secret and test how much the model prefers it over all other values. The "language model" here only counts which character follows the last six.

```python
import math
from collections import Counter
from random import Random

rng = Random(7)
START, SECRET, N = "the door code is ", "4719", 6
others = [f"{START}{rng.randrange(10**4):04}" for _ in range(300)]

def train(lines: list[str]) -> tuple[Counter, Counter]:
    seen, before = Counter(), Counter()
    for line in lines:
        for i in range(N, len(line)):
            seen[line[i - N:i + 1]] += 1
            before[line[i - N:i]] += 1
    return seen, before

def surprise(model, text: str) -> float:          # low = the model expects this text
    seen, before = model
    return -sum(math.log((seen[text[i - N:i + 1]] + 0.01) / (before[text[i - N:i]] + 0.1))
                for i in range(N, len(text)))

for times in (0, 1, 3):
    model = train(others + [START + SECRET] * times)
    all_codes = {c: surprise(model, START + c) for c in (f"{k:04}" for k in range(10**4))}
    rank = 1 + sum(s < all_codes[SECRET] for s in all_codes.values())
    print(f"{times} times in the data: place {rank} of 10000")
```

```text
0 times in the data: place 2045 of 10000
1 times in the data: place 52 of 10000
3 times in the data: place 1 of 10000
```

Never seen, it's somewhere behind the 300 codes that the model knows. Seen once, it's among them. Seen three times, it's the first guess.

With a real model the idea is the same: plant a few invented secrets once, five times and twenty times, train, and compare each with many values that weren't in the data. The place in the list is your number. Do this in a test run, not in the model that you ship.

## Pitfalls and interview traps

> [!TRAP]
> **Everything is called "prompt injection".** The seller in the opening gave no instruction. A filter against injected instructions would have found nothing. Name what the attacker touches: input, training data or answers.

> [!TRAP]
> **"The score isn't shown in the app, so nobody sees it."** Whoever reads the network traffic of their own phone sees it. The answer of the API is the interface, not the screen.

> [!TRAP]
> **"Our accuracy is 98%."** That is measured on inputs that nobody fought about. Against somebody who tries again, the useful number is how many tries they need.

> [!SENIOR]
> Rank these attacks by your product, not by how clever they are. "We call an API and don't train. So extraction and poisoned pre-training are the provider's work. Ours are the vectors, the feedback table and one abuse classifier, and for that one we measure how many edits flip it."

## Interview questions

### Q1. Which attacks on a machine learning model work without any prompt trick?

I group them by what the attacker can touch. With the **input**, it's evasion: changing something until it's misjudged. With the **training data**, it's poisoning: adding examples so that the model learns the wrong thing.

With only the **answers**, there are three. Extraction copies the model by asking a lot. Membership inference finds out whether a certain record was in the training data. Reconstruction gets pieces of the training text back, or rebuilds text from embeddings.

Then I'd say which of them matter for the product in question. A team that only calls a hosted model should look at its vectors and its feedback data. A team with its own fraud model should look at evasion first.

### Q2. What is an evasion attack, and how do you make it harder?

Somebody changes an input until the model misjudges it, while people still understand it as before. For a scam filter that could be friendly words around the bad sentence.

It needs tries and feedback, so I take away both. The API returns a decision and no score. An account gets few tries, and similar inputs count together, also across accounts. Then I add signals that the text can't change, such as the age of the account or its past reports.

I also train and test with such tricks. My measure is the number of edits until the decision flips, watched over releases.

It never becomes impossible. So the last part is what happens after a miss: can we take it back, who reports it, how fast?

### Q3. How can users poison a model that learns from feedback?

They don't need to break in. If "not spam" clicks become training labels, a group of accounts can click it on one kind of message for weeks. Each click is legitimate. After the next training, the filter lets these messages through for everybody.

I'd limit influence. One account counts a little, new accounts don't count, and I watch if one group suddenly gives most labels of a class.

The most important part is a fixed test set that no user can influence, with cases that must always be caught. If the new model fails there, it doesn't go live, whatever its average says.

And each training row keeps its origin. Then I can remove the rows of forty accounts and train again. Without that, I can only throw everything away.

### Q4. What is wrong with this API response of a fraud check?

```json
{
  "decision": "refused",
  "risk": 0.8731942,
  "model": "fraud-v7",
  "top_reasons": ["new_account", "amount_over_900", "foreign_card"]
}
```

It's a manual for the person who was refused. The exact score tells them after each change if they're getting closer. The reasons say what to change: wait some days, stay under 900, use another card. The model name tells them when to start again.

For a client app I'd return the decision, a neutral message and a reference number. The rest goes into our own log under that number, so support can see it.

There's a balance. An honest customer deserves an explanation, and in some countries has a right to one. So a person can explain the case, or the message names the topic without the exact limits. I'd clear this with the legal team.

### Q5. Can somebody steal our model through the API?

They can copy its behaviour. How well depends on the model. A small model that returns exact scores can be calculated with a handful of questions. A large one can be imitated: many questions, saved answers, a new model trained on them.

First I ask what they'd win. Often the value is in our data and labels, so I do the cheap things and stop.

If the model is the product, I return no more detail than needed, set limits per customer, and look at how the questions are spread. A real customer asks about their own subjects. A copier covers everything evenly, often with several accounts that behave the same.

A ban in the contract helps afterwards, but it stops nobody.

### Q6. What is membership inference, and when would you worry about it?

It's the attempt to find out if a certain record was in the training data. Models are often slightly more certain about examples they have seen, and the attack measures that.

I worry if membership itself says something private. "Was in the dataset of the addiction clinic" is a medical fact, even if no text comes out.

For big language models with enormous training sets, studies show weak results, not much better than guessing for a single record. For a model tuned on 2,000 patient letters over many passes it's different.

I'd reduce it by using fewer personal records, fewer passes and no duplicates, and by giving out no probabilities. For very sensitive data I'd consider differential privacy and measure what quality it costs. And I'd ask first whether the project needs to train on this data at all.

### Q7. How do you test whether your fine-tuned model gives training data back?

I plant secrets. Before a test training, I add invented records to the data, such as a door code that exists nowhere else: some once, some five times, some twenty times. After the training, I compare how much the model prefers the planted value over thousands of random ones. If it's on place one, the model learned it by heart.

I also give the model the beginnings of real training examples and count how many continuations match word for word over a longer stretch.

I do this in a separate test run, so the planted records never reach the shipped model.

If the result is bad, I remove personal data and duplicates first, then use fewer passes. A filter on the output comes last, since it misses other spellings and languages.

### Q8. Are embeddings safe to store in an outside service, because nobody can read them?

No, I treat them like the text. An embedding is built to keep the meaning. Research has rebuilt short inputs from vectors, in some tests most of them word for word, in others fewer. Long documents are harder to get back exactly, but the subject remains visible.

There's also a simple method: guess a sentence, embed it with the same model, and compare. For names or diagnoses, that is enough.

So an outside vector database gets the same checks as any service with our customer texts: contract, region, encryption, access rights, deletion. In our API, search returns documents that the user may see, and never the raw vectors.

### Q9. We only call a hosted model. Which of these attacks should we care about?

Few of them, and I'd say that openly. Poisoned pre-training, theft of the model and text from its training set are mostly the provider's responsibility.

Three things stay ours. The **vectors** in our database are nearly as sensitive as the texts. The **feedback table** becomes an attack surface on the day somebody uses it for examples in the prompt or for tuning. And if a model decides something against a person's interest, such as blocking an advert, people will try **evasion**, hosted model or not.

Prompt injection, too many rights and missing permission checks are more likely and more expensive. I'd spend most of the time there and write one paragraph about the rest, so the next reviewer sees that it was a decision.

### Q10. (Senior) Your scam filter's catch rate falls from 90% to 70% in three weeks, and nothing was deployed. What do you do?

First I find out if somebody is working against us or if the world has changed. I take the scams that got through, group them by similarity and look at who sent them. Few accounts, many near-copies and rising numbers of tries before success mean an attack. Many unrelated senders with a new subject look more like a new season or a new kind of fraud.

If the model retrains itself, I stop that at once. It could be learning from the attackers.

For today I use things outside the model: limits on tries, a hold for new accounts, a rule for the pattern that I see, and people who check that group.

Then I remove what helped them, such as a score in the response, add the cases to the fixed test set and train again.

I'd report the catch rate together with false alarms: blocking honest sellers is an easy way back to 90%.

### Q11. (Senior) Management read about "adversarial AI" and wants protection within a month. How do you use the month?

I'd start with a list of our models: what does each decide, who gains if it's wrong, what can this person touch and see? Many companies find two or three models that matter and thirty where an attack brings nothing.

For those two or three I'd spend the first two weeks on cheap changes: no scores in responses, limits on tries, a fixed test set in front of each retraining, the same rights for vectors as for texts.

Then I'd measure. How many edits flip the decision? Does a planted secret come back? Those numbers go into the release checks.

ATLAS is my checklist at the end, to see what I forgot. I'd also tell management what stays open: a classifier can be fooled now and then, so the process behind it must be able to correct mistakes.

## Problem solving

### Problem 1: Three models, one afternoon

An insurer has three models. Which attack matters most for each, and what's the one thing you'd do this week?

1. A classifier for photos of car damage: under 500 euros is paid at once, without a person. The app shows "estimate: 512.40".
2. A small language model, tuned over ten passes on 3,000 letters from customers about illnesses. It helps the staff write replies.
3. A hosted model that summarises public news for the marketing team.

#### Solution

**1: evasion.** There's money behind the border, the border is known, and the exact estimate shows how close you are. Remove the number from the automatic path, count tries per claim and per car, and send a random sample of the small claims to a person. The sample matters most: it also finds tricks that you didn't think of.

**2: text coming back, and membership.** Small dataset, many passes, health data. This week: test for word-for-word continuations of real letters. Then ask whether tuning is needed at all. The staff could get the same help from a normal model with good example replies that hold no real person. If it stays, clean the letters and train again. The old model file is personal data in practice, so it needs access rights and a deletion date.

**3: none of this page.** The texts are public, nothing is trained and nothing is decided. A wrong summary is a quality problem. Write that down and go back to number 1.

## Recap

- Sort attacks by what the attacker touches: input, training data or only the answers.
- Evasion needs tries and feedback. Return a decision, no score, and limit tries on similar inputs.
- A model in an app can be tested offline without limits. Decisions against somebody's interest belong on the server.
- Feedback that becomes training data is an open door. Limit each account's influence and keep a test set that users can't touch.
- Each extra digit in an answer helps to copy a model. For most teams the data is worth more than the model.
- A small dataset with many passes remembers people. Leave personal data out, remove duplicates, train less.
- Plant invented secrets in a test run and measure whether they come back.
- Treat vectors like the text they came from.
- If you only call an API, most of this belongs to the provider. Say so, and look at vectors, feedback and evasion.
- ATLAS and the NIST taxonomy help to find gaps. They don't rank your risks.
