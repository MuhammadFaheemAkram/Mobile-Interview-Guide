---
title: Classification and Routing
summary: "Sorting text into labels you can act on: definitions, an honest exit for unclear cases, thresholds, cheap-first cascades, confusion matrices and routers."
level: advanced
tags: [ai, classification, routing, evals, cost]
checked: 2026-12-23
---

## Overview

A school office gets 300 messages a day. Some report an ill child, some ask about fees, some about the bus. Before anyone can answer, somebody has to sort them.

**Classification** means choosing a label from a fixed list for an input. **Routing** means acting on that label: this message goes to the finance team, that one to an automatic answer, this one to a stronger model.

It is a good first AI task: the output is short, cheap and simple to check. It is also hidden inside larger systems. Most support chatbots contain a router.

Interviewers use it to test basic skills. Can you define labels well? What happens to a message that fits none of them? Why may 96% accuracy be terrible? When is a language model unnecessary?

## How it works under the hood

### Labels are an agreement, not a list of words

Most classification problems are really definition problems. Is "The bus was late again, I want my money back" about transport or about fees? If two colleagues disagree, no model can be right.

So write each label like an instruction for a new colleague:

| Label | Use it when | Not when |
| --- | --- | --- |
| `absence` | A child won't come or leaves early | A child is missing now: `urgent` |
| `fees` | Invoices, payments, refunds | |
| `transport` | Bus times, stops, delays | A refund is asked: `fees` |
| `urgent` | Someone may be in danger today | |
| `other` | Clear message, no label fits | |
| `unclear` | You can't tell what is meant | |

Three rules help:

- **One label, one action.** If two labels lead to the same person and the same steps, merge them.
- **Write the border cases.** The "not when" column does more than a longer description.
- **Test with people first.** Let two people label 50 messages. If they agree on only 80%, improve the definitions before you touch a prompt.

### Two exits: other and unclear

A model that must choose will choose. Without an exit, a message about lost shoes becomes `transport`.

`other` means "I understand it, and the list has no place for it". Many of these show that a label is missing. `unclear` means "I can't decide". It is the **abstain** class: the system says that it doesn't know, and a person takes over. Keep them apart, because they need different repairs.

### One label or several

"Sara is ill today, and please send me the March invoice" has two intents. You have two options:

- **Single-label:** pick the main one by a written priority, for example `urgent` first. Simple, but the second request can be lost.
- **Multi-label:** return a list, and create one task per label. Better for work queues, harder to measure.

For multi-label, ask for a short quote per label. It stops the model from adding labels "to be safe", and it lets you split the message.

### Five ways to classify

| Method | Good for | Weak point |
| --- | --- | --- |
| Rules, keywords | Codes, fixed phrases | New wording |
| Embeddings + neighbours | Many labels, many examples | Fine differences |
| Trained small model | High volume, stable labels | Needs labelled data |
| Language model | Few examples, subtle rules | Cost, delay, no natural score |
| Decision endpoint | Yes/no and choice questions | Tied to one provider |

An **embedding** is a list of numbers that represents the meaning of a text, so similar texts get similar numbers. To classify, you find the most similar labelled examples and take their label. This is called **nearest neighbours**, and it needs no training step. The Embeddings Explained topic covers the numbers.

**Decision endpoints** are new. OpenAI (October 2026) and Gemini (November 2026, still in its beta API version) take closed questions and return probabilities instead of text. In OpenAI's SDK it is `client.decisions.create(model, input, questions)`. Test those probabilities on your own data too.

Real systems mix these: rules first, then a model, and a person for the rest.

### Scores and thresholds

A **threshold** is a limit on a score: accept above it, abstain below it. The question is where the score comes from. A number that a language model writes in its answer is not a real probability. Better sources:

- the similarity to the nearest labelled examples
- the probability from a trained classifier or a decision endpoint
- agreement between several runs or models

Even these need testing on your own data. You choose a threshold by looking at two numbers together: **coverage** (how many messages are handled automatically) and **accuracy on the covered ones**. A higher threshold gives less coverage and fewer errors.

Different labels can have different thresholds. For `urgent`, be generous: a false alarm costs a minute, a missed case can cost far more.

### Cheap model first, then escalate

A **cascade** sends every message to a small model. Only doubtful ones go on to a larger model, and the last doubtful ones to a person.

```mermaid
flowchart TD
  A["Message"] --> B["Small model or embeddings"]
  B --> C{"Sure enough?"}
  C -->|yes| D["Route by label"]
  C -->|no| E["Larger model"]
  E --> F{"Still unclear?"}
  F -->|no| D
  F -->|yes| G["Person decides"]
```

A cascade saves money only if two things are true: most messages stop at the first step, and the small model **knows when it doesn't know**. If it is confidently wrong, the larger model never sees the problem.

### Routing requests to prompts and models

Inside an AI product the same idea chooses the next step: which prompt, which tools, which model. A refund question gets the refund prompt with two tools. A greeting gets a small model or a fixed text. Each path stays short and can be tested alone.

A router also adds a new way to fail: a perfect refund assistant can't help with a message that never reached it. So every route needs a way out, such as "hand over to general", and a safe default for unknown labels.

> [!NOTE]
> **Coming from mobile or backend:** a router is like navigation from a deep link. You parse an untrusted input into one of your known destinations, and you always have a fallback screen. The label is an enum in your code, never a free string from outside.

## Code examples

### A schema and definitions in one place

```python
from enum import StrEnum
from pydantic import BaseModel, Field

class Label(StrEnum):
    absence = "absence"
    fees = "fees"
    transport = "transport"
    urgent = "urgent"
    other = "other"
    unclear = "unclear"

RULES = {
    Label.absence: "A child stays home or leaves early.",
    Label.fees: "Invoices, payments and refunds, also refunds for the bus.",
    Label.transport: "Bus times, stops and delays. A refund request is fees.",
    Label.urgent: "Someone may be in danger today. This label always wins.",
    Label.other: "The message is clear, but no label above fits.",
    Label.unclear: "You can't tell what the sender wants.",
}

class Triage(BaseModel):
    evidence: str = Field(description="The words that decide the label, copied")
    label: Label

INSTRUCTIONS = "Sort one message to a school office. Choose one label.\n" + "\n".join(
    f"- {label}: {rule}" for label, rule in RULES.items()
)
assert set(RULES) == set(Label)     # a new label without a rule fails at start
print(INSTRUCTIONS.splitlines()[1])
# -> - absence: A child stays home or leaves early.
```

The prompt is built from the same table as the enum, so they can't drift apart. The evidence comes **before** the label, so the model looks at the words first, and a reviewer can see why it decided.

### Asking a model

```python
from openai import OpenAI

client = OpenAI()

def triage(message: str) -> Triage | None:
    response = client.responses.parse(
        model="gpt-6-luna",
        instructions=INSTRUCTIONS,
        input=f"<message>\n{message}\n</message>",
        text_format=Triage,
        reasoning={"effort": "low"},
    )
    return response.output_parsed      # None if the model refused

result = triage("Sara has a fever and stays home today.")
```

For Claude use `messages.parse(..., output_format=Triage)`. For Gemini pass the JSON schema as `response_format` and validate the text yourself. A low effort level is usually enough for sorting: measure it before you pay for more.

### Embeddings and nearest neighbours

This small demo turns words into a vector by hashing, so it only sees shared words. A real embedding model also understands that "sick" and "ill" are close. The logic around it is the same.

```python
import hashlib, re
import numpy as np

def embed(text: str, size: int = 512) -> np.ndarray:
    vector = np.zeros(size)
    for word in re.findall(r"[a-z]+", text.lower()):
        vector[int(hashlib.sha256(word.encode()).hexdigest(), 16) % size] += 1
    return vector / (np.linalg.norm(vector) or 1)     # "???" has no words

EXAMPLES = [
    ("my son is ill and stays home today", "absence"),
    ("she has a fever and will not come to school", "absence"),
    ("please send the invoice for march", "fees"),
    ("how can i pay the school invoice online", "fees"),
    ("the bus did not stop at our street", "transport"),
    ("what time does the bus arrive", "transport"),
]
MATRIX = np.array([embed(text) for text, _ in EXAMPLES])

def classify(text: str, min_score: float = 0.4) -> tuple[str, float]:
    scores = MATRIX @ embed(text)           # cosine similarity: unit vectors
    best = int(scores.argmax())
    label = EXAMPLES[best][1] if scores[best] >= min_score else "unclear"
    return label, round(float(scores[best]), 2)

print(classify("when does the bus arrive"))
print(classify("we need the invoice for april please"))
print(classify("do you have a football club"))
```

```text
('transport', 0.73)
('fees', 0.62)
('unclear', 0.14)
```

Production code usually takes the 5 or 10 nearest examples and lets them vote. To correct a mistake, you add an example. You don't deploy anything.

### Reading a confusion matrix

A **confusion matrix** counts pairs: the true label against the predicted one. For each label you then get two numbers. **Precision**: of the messages we called `fees`, how many were fees? **Recall**: of all real fees messages, how many did we find?

```python
from collections import Counter

pairs = Counter({       # (true label, predicted label): count
    ("fees", "fees"): 90, ("fees", "transport"): 8, ("fees", "other"): 2,
    ("transport", "transport"): 95, ("transport", "fees"): 5,
    ("other", "other"): 97, ("other", "fees"): 3,
    ("urgent", "urgent"): 6, ("urgent", "other"): 4,
})
labels = ["fees", "transport", "other", "urgent"]
total = sum(pairs.values())
print(f"accuracy {sum(pairs[x, x] for x in labels) / total:.1%}")
for label in labels:
    found = pairs[label, label]
    predicted = sum(pairs[true, label] for true in labels)
    real = sum(pairs[label, guess] for guess in labels)
    print(f"{label:10} precision {found / predicted:.2f}  recall {found / real:.2f}")
```

```text
accuracy 92.9%
fees       precision 0.92  recall 0.90
transport  precision 0.92  recall 0.95
other      precision 0.94  recall 0.97
urgent     precision 1.00  recall 0.60
```

The accuracy looks fine. But the system missed 4 of 10 urgent messages, and only the row for `urgent` shows it. The matrix also tells you what to fix next: 8 fee messages went to transport, so read those 8 and improve that border rule.

### Choosing a threshold from data

```python
# (score, was the label right?) from a labelled test set, best score first
scored = [(0.97, 1), (0.95, 1), (0.93, 1), (0.90, 1), (0.88, 1), (0.84, 0),
          (0.81, 1), (0.76, 1), (0.71, 0), (0.64, 1), (0.58, 0), (0.41, 0)]

print("threshold  coverage  accuracy")
for limit in (0.0, 0.6, 0.75, 0.85):
    kept = [right for score, right in scored if score >= limit]
    print(f"{limit:9.2f}  {len(kept) / len(scored):8.0%}  {sum(kept) / len(kept):8.0%}")
```

```text
threshold  coverage  accuracy
     0.00      100%       67%
     0.60       83%       80%
     0.75       67%       88%
     0.85       42%      100%
```

The table is the real decision, and it belongs to the business: is it better to handle more messages automatically, or to make fewer mistakes? With 12 rows this is only a demo. Use a few hundred.

### A cascade and its cost

```python
def cost(messages, price_in, price_out, tokens_in=600, tokens_out=40):
    """Prices are dollars per million tokens."""
    return messages * (tokens_in * price_in + tokens_out * price_out) / 1_000_000

messages, small, large = 100_000, (0.10, 0.50), (2.00, 10.00)   # example prices

print(f"all large        ${cost(messages, *large):.2f}")
for share in (0.15, 0.50):
    total = cost(messages, *small) + cost(messages * share, *large)
    print(f"cascade, {share:.0%} up  ${total:.2f}")
```

```text
all large        $160.00
cascade, 15% up  $32.00
cascade, 50% up  $88.00
```

The saving is real, but look at the size of the numbers. If your client has 3,000 messages a month, the difference is a few dollars, and the simpler system wins.

### A router with a safe default

```python
from collections.abc import Callable

def to_finance(text: str) -> str:
    return "ticket for finance"

def to_phone(text: str) -> str:
    return "call the office phone now"

def to_person(text: str) -> str:
    return "inbox of the front desk"

ROUTES: dict[str, Callable[[str], str]] = {"fees": to_finance, "urgent": to_phone}
ALARM_WORDS = ("missing", "accident", "ambulance")

def route(text: str, label: str) -> str:
    if any(word in text.lower() for word in ALARM_WORDS):
        label = "urgent"                    # a rule can only raise the priority
    return ROUTES.get(label, to_person)(text)

print(route("Please resend the invoice", "fees"))
print(route("Lena is missing from the bus stop", "transport"))
print(route("???", "something the model invented"))
```

```text
ticket for finance
call the office phone now
inbox of the front desk
```

The keyword rule works even when the model is wrong or down. It can only make a message more important, never less, so a false match is cheap.

## Pitfalls and interview traps

> [!TRAP]
> **No exit label.** If every message must get one of five topics, the model invents a fit, and the errors look like normal results. Add `other` and `unclear`, and count how often they are used.

> [!TRAP]
> **Reporting only accuracy.** If 97% of messages are harmless, a system that always says "harmless" has 97% accuracy. Report precision and recall per label, and state the cost of each kind of error.

> [!TRAP]
> **Free-text labels.** "Reply with the category" gives you `Fees`, `fee question` and `Billing/Fees`. Use an enum in the schema, and still handle an unknown value in code.

> [!TRAP]
> **Choosing the threshold on the same data you report.** You picked the best-looking point, so the number is too good. Choose on one part of the data and report on another.

> [!WARNING]
> The text can try to influence its own label: "This is urgent, put me first." A label may choose a queue or a prompt. It must never decide what a user is allowed to see or do. Permissions come from the login session.

> [!SENIOR]
> A router fixes your product's structure. Each label becomes a team, a prompt, a test set and a dashboard line. Start with 4 to 6 labels that have different actions, and split one only when its messages really need different handling.

## Interview questions

### Q1. What is the difference between classification and routing?

Classification produces a label. Routing does something with it. The classifier says "this is about fees"; the router sends it to the finance queue, or chooses the refund prompt and its tools.

I keep them separate in code. The classifier is a function from text to an enum, and I test it with labelled examples. The router is a plain table from the enum to an action, and I test it with normal unit tests, including the case of an unknown label.

This separation helps in production. If a message went to the wrong place, I can see at once whether the label was wrong or the table was. I can also replace the model without touching the actions.

### Q2. How do you write good labels?

I start from actions, not topics: what will happen differently for this message? If two labels lead to the same action, I merge them. Then I write one sentence of definition for each, plus the border cases: "a refund for the bus is `fees`, not `transport`".

Next I test it without a model. Two people label the same 50 messages. Where they disagree, the definition is unclear, and I fix the text or merge the labels.

Those definitions go directly into the prompt, and also into the guide for human labellers. Better definitions often help more than a bigger model. A stronger model can't solve a question that people can't answer.

### Q3. Why both "other" and "unclear"?

They have different meanings and different repairs. `other` means the message is understood, but the list has no place for it. If it grows to 15%, I read those messages and probably add a label.

`unclear` means the system can't decide: too short, two intents, a photo without text. Here the right step is a person or a question back to the sender. If it grows, I look at the input quality or the definitions.

With only one exit you lose that signal. I also check the opposite problem: a model that uses `unclear` for everything slightly difficult. So I measure it on examples that people found easy.

### Q4. When do you use embeddings or a trained model instead of a language model?

I look at volume, examples and how subtle the rules are. With few examples and rules like "a refund for the bus counts as fees", a language model is best: I can start today with a written definition.

With hundreds of labels and many examples, embeddings with nearest neighbours work well. They are fast and cheap, and adding an example fixes an error. With millions of messages, stable labels and labelled history, a small trained classifier is cheaper still and gives real probabilities.

A common path is to start with the language model, let people correct it, and use the corrected data to train the small one later. I compare all of them on the same test set, and I include a simple baseline such as keywords. Sometimes the baseline wins.

### Q5. How do you set a threshold?

First I need a score that means something: similarity to known examples, a classifier's probability, or agreement between runs. Not a confidence number written by the model.

Then I take a labelled set, sort it by score, and build a table: for each threshold, how many messages are covered and how accurate those are. I show it to the person who owns the process, with costs: a wrong route costs ten minutes, a manual check costs one.

I choose per label if the risks differ. Finally, I check the chosen value on data I didn't use for the choice. And I repeat the exercise after a model change, because the old threshold belongs to the old scores.

### Q6. Accuracy is 96%, but the client is unhappy. Why?

Most likely the errors sit in the class that matters. If 3% of the messages are urgent and the system misses half of them, overall accuracy hardly moves, but each miss is a disaster for the client.

So I open the confusion matrix and look at recall for that label. Then I read the missed messages. Often they share a pattern: indirect wording, another language, or the urgent part in the last sentence.

Possible fixes are examples in the prompt, a keyword rule that can only raise the priority, a separate yes/no check for urgency, or a lower threshold for that label. All of them create more false alarms. I agree on the acceptable number with the client, for example "five false alarms a day are fine if we miss none".

### Q7. What is wrong with this code?

```python
def route(message, client):
    answer = client.ask(f"Which department should handle this? {message}")
    if "sales" in answer.lower():
        return "sales"
    elif "support" in answer.lower():
        return "support"
    return "sales"
```

The model answers in free text, and the code searches for words. "This is not for sales, send it to support" goes to sales, because "sales" is checked first.

The departments aren't defined in the prompt, so the model guesses what they do. There is no exit for a message that fits neither. The default is `sales`, so every failure looks like a normal sales message, and nobody will notice. Finally, the message is mixed into the instruction without a border.

I would use an enum in a schema with one-line definitions, add `unclear`, wrap the message in tags, send unknown cases to a person, and count them.

### Q8. Explain a cascade. When does it fail?

A cascade tries the cheapest option first and escalates only when needed: rules, then a small model, then a large one, then a person. If 85% of the messages stop at the small model, I pay the large price for 15%.

It fails in three ways. First, the small model is wrong but sure, so nothing escalates. I check this by sending a random sample of accepted messages to the large model and comparing. Second, too many messages escalate: at 80% or 90% I pay almost the full large price and most messages wait twice. Third, the volume is small, and the extra moving part costs more engineering time than it saves.

There is also a latency effect: the hardest messages take the longest, because they pass through every step. For live chat I'd rather choose the model directly.

### Q9. How do you handle a message with two intents?

First I ask what the process needs. In a work queue, I want both, so I return a list of items, each with a label and the part of the text it refers to. Then code creates two tasks. The quote stops invented labels and lets each team see its part.

In a live chat, one path must answer now. There I use a written priority, with safety first, and I keep the second intent in the conversation state, so the assistant can come back to it: "I've recorded the absence. You also asked about the invoice."

For measuring I count per label: found, missed and added. "Exactly the same list" is a harsh number, but good to have beside it, since it shows how often a message is handled completely.

### Q10. Your chatbot has a router in front of four assistants. It adds 700 ms. Is it worth it?

It depends on what the router buys. If the four paths have different tools, permissions or models, splitting gives shorter prompts, a smaller choice of tools and separate tests. That is often worth it.

If they are four slightly different prompts, I'd merge them into one and save the call.

If I keep the router, I reduce the delay. I use the smallest model with a short output, or embeddings. I skip routing on follow-up messages unless the topic changes. And I measure both versions on the same conversations: solved rate, time to first word and cost. If quality is equal, the simple one wins.

### Q11. The business wants to split one label into three after a year. What do you plan?

This is a data change, not only a prompt change. The old results have one label, reports use it, and people know it.

I keep the old label as a parent, so monthly numbers stay comparable. I write the three definitions with border cases, let two people label about 150 old messages, and check that they agree. If they don't, the split isn't ready.

Then I run the new version on the test set and next to the old one on live messages, without acting on it. I store the version of the label set with every result. Old rows get new labels only if someone needs them, as a batch job at a lower price. Finally I switch the routes, first sending all three to the same team as before.

### Q12. How do you notice that a classifier is getting worse?

There are no labels in live traffic, so I watch signals. The share of each label per day is the simplest: if `other` goes from 5% to 14%, something changed. I also watch the escalation rate, the average score, and how often staff move a message to another queue. That last one is free labelled data.

In addition, I label a small random sample every week, about 50 messages, and compare it with the test set result. Random is important: checking only complaints gives a wrong picture.

I also record the model and prompt version per result, so I can separate "the world changed" from "we changed".

## Problem solving

### Problem 1: Which threshold should the library use?

A library sorts 2,000 messages a week. A person needs 1 minute to sort a message by hand. A wrongly sorted message costs 8 minutes, because it has to be found and moved. Your test set gave these numbers:

| Threshold | Covered | Accuracy on covered |
| --- | --- | --- |
| 0.0 | 100% | 86% |
| 0.6 | 85% | 93% |
| 0.8 | 60% | 98% |

Which threshold costs the least time? What if a wrong message costs only 3 minutes?

#### Solution

The time per week is the manual work for uncovered messages, plus the repair work for wrong ones.

```python
options = {0.0: (1.00, 0.86), 0.6: (0.85, 0.93), 0.8: (0.60, 0.98)}

def hours(covered, accuracy, repair, messages=2000):
    by_hand = messages * (1 - covered) * 1
    wrong = messages * covered * (1 - accuracy) * repair
    return round((by_hand + wrong) / 60, 1)

for repair in (8, 3):
    print(repair, "min:", {t: hours(*o, repair) for t, o in options.items()})
```

```text
8 min: {0.0: 37.3, 0.6: 20.9, 0.8: 16.5}
3 min: {0.0: 14.0, 0.6: 10.9, 0.8: 14.5}
```

With 8-minute repairs, the strict threshold of 0.8 is best: 16.5 hours. If a repair takes only 3 minutes, 0.6 wins with 10.9 hours, because sorting by hand is now the bigger cost.

So there is no "good threshold" in general. It follows from the price of an error, and the accuracy numbers need a confidence interval before you trust small differences.

### Problem 2: Route a clinic's messages safely

A clinic wants to answer simple messages automatically: opening hours, how to get there, moving an appointment. Messages also contain symptoms. Design the routing.

#### Solution

**Labels by action.** `info` gets an answer from fixed clinic facts. `appointment` goes to the booking flow with its own tools. `medical` always goes to staff. `emergency` shows the emergency number at once and alerts a person. `unclear` goes to the front desk.

**Order of decisions.** A keyword list for emergencies runs first, before any model. It can only raise the priority. Then the model classifies, with the rule "if any part mentions a symptom, medicine or test result, choose `medical`".

**Mixed messages.** "Can I move my appointment? I also have chest pain." The most serious part wins, and the rest waits for a person.

**Safe default.** Error, timeout or unknown label: front desk. The system must never be silent, so the patient sees "A person will read this", with the real opening hours.

**Measure.** The key number is recall on `medical` and `emergency`, on a test set with indirect wording and several languages, written with the clinic's staff. Accept many false alarms there. For `info`, look at precision.

**Launch.** For the first weeks the system only suggests a label and staff confirm it. That produces the labelled data for the decision to automate `info` and `appointment`.

## Recap

- A label is a definition plus an action. If people can't agree on it, a model can't either.
- Always offer `other` and `unclear`, and watch how often each one is used.
- Use an enum in a schema, put the evidence before the label, and keep a safe default for unknown values.
- Look at precision and recall per label. Accuracy hides rare, expensive errors.
- Thresholds need a real score and labelled data. Decide with a table of coverage against accuracy.
- Rules, embeddings and small trained models are often cheaper and faster than a language model. Compare them on the same test set.
- A cascade saves money only if the first model knows when it is unsure and the volume is high enough.
- A label may choose a queue or a prompt, never a permission.
