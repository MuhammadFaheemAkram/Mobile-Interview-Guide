---
title: Building a Test Set
summary: "Where good eval cases come from, how to cover rare but important groups, how to get labels people agree on, and how to keep the set honest and alive."
level: advanced
tags: [ai, evals, data, labelling, privacy]
checked: 2026-12-23
---

## Overview

A travel agency wants to know if its assistant is good. Somebody writes 30 questions in an afternoon: polite, complete, one topic each. The assistant scores 97%. Then real customers write: "hi flight moved again?? + my mum needs wheelchair, ref on the photo". The score meant nothing.

A **test set** (also called a golden set) is a list of inputs with a reviewed description of a good result. Every eval number depends on it. If the examples are unlike real life, or the expected answers are wrong, you will improve the product in the wrong direction, with great precision.

Interviewers like this topic because it shows experience. Many people can name a metric. Fewer can say where the cases came from, who decided the right answer, and whether the set still looks like today's traffic.

## How it works under the hood

### What one case contains

- **Input:** everything the system needs, not only the message. For the agency that includes the booking, the date "today" and the earlier messages.
- **Expectation:** an exact value, a list of facts that must appear, or a rule to check. It doesn't have to be a perfect model answer.
- **Group:** the category, for later reports ("date changes: 7 of 12").
- **Source:** log, expert or synthetic, plus a link or date.
- **Note:** why this case exists. In six months nobody will remember.

Freeze anything that moves. If the case says "tomorrow", store the date. If the answer depends on a price list, store the version of that list with the case. Otherwise a correct system fails next month.

### Three sources

| Source | Strong at | Weak at |
| --- | --- | --- |
| Real logs | True wording and mix | Rare cases, privacy |
| Experts | Border cases, right answers | Slow, too tidy |
| Synthetic (made by a model) | Volume, rare combinations | Too clean, repeats itself |

**Logs** come first if you have them: chats, e-mails, tickets, search queries. **Experts** are people who do the job today. Ask them for the ten messages that new colleagues always get wrong. **Synthetic** data fills gaps and helps before launch.

Before launch you have no logs from the new system, but you often have logs of the old way: the mailbox, call notes, or the shop's chat history.

### Generating synthetic cases without fooling yourself

"Write 100 customer questions" gives you 100 versions of the same polite question. Control the variety yourself:

1. List the **dimensions** that change the difficulty: topic, customer mood, language, what is missing.
2. Build combinations in code, and remove those that make no sense.
3. Let a model write **one** message for each combination.
4. Read them. Delete what no customer would write.

Generate only inputs in this way. If the same model also writes the expected answers, you test the model against its own opinion. A person must approve the expectation.

### Coverage: the mix you test is a decision

In the logs, 70% may be "where is my booking" and 0.5% a medical problem on a trip. A purely random sample of 50 will probably contain no medical case at all.

So choose a number **per group**, not only in total:

- Common groups: 10 to 15 cases each.
- Rare but harmful groups: 10 or more on purpose, although they are rare.
- Hard forms inside each group: very short, very long, two questions in one, typing mistakes, mixed languages, angry.
- Limits: not answerable, not allowed, needs a person.
- No near copies. Ten versions of one complaint give it ten votes in the score.

The price is that your total score no longer describes the average customer. Report per group, and if you need one number for real traffic, weight each group by its true share.

### Who decides what is right

Labels are decisions by people, so they need rules. A **labelling guideline** is one page with a definition per label, border cases and examples of both sides. The Classification and Routing topic shows such a table.

Then let two people label the same 50 cases **without talking to each other**, and compare. They will disagree on some. Each disagreement is one of three things:

- one person made a mistake: correct it
- the rule is unclear: improve the guideline
- the case really has two good answers: accept both, or remove it

If two experts agree on only 80% of the cases, don't expect a system to score 95% against one of them. Their agreement is a practical ceiling. With uneven groups, plain agreement can also look too good by luck. **Kappa** corrects for that, and the LLM as a Judge topic calculates it.

For small teams, one trusted expert as the final voice works well. Keep the double labelling for a sample, to see if the rules are clear.

### Splits: practice and exam

If you change a prompt until all cases pass, the score stops meaning anything. So split the set:

- **Development set** (about two thirds): look at it every day, read the failures, tune on it.
- **Held-out set** (the rest): run it before a release, and don't tune on its single failures.

Examples in the prompt must come from neither. If a case is also an example in the prompt, the model has seen the answer. That is **leakage**: information from the exam slipped into the practice.

Leakage also happens between the two halves. Two messages from one conversation must land in the same half. So split by **conversation or customer**, not by message.

```mermaid
flowchart TD
  A["Logs, experts, synthetic"] --> B["Remove personal data"]
  B --> C["Remove duplicates"]
  C --> D["Label with a guideline"]
  D --> E{"Split by customer"}
  E --> F["Development set: tune daily"]
  E --> G["Held-out set: before release"]
  H["New failures in production"] --> B
```

### How many

| Goal | Rough size |
| --- | --- |
| Find big problems, first version | 20 to 50 |
| Regular decisions about prompts | 100 to 200, with 10+ per group |
| Show a difference of 2 or 3 points | Many hundreds |
| Check a judge model against people | 100 to 200 per type of failure |

More cases aren't automatically better. A new case earns its place if it could fail for a **new** reason. The statistics behind the sizes are in the Metrics and Statistics for Evals topic.

### Privacy before convenience

Real messages contain names, phone numbers, passport details, health information. A test set is copied to laptops, git and other tools, and it lives for years. So clean it **before** it becomes a file.

- Remove or replace what isn't needed. Replace with realistic fakes if the form matters: a booking code should still look like a booking code.
- Keep the replacement consistent inside a conversation, so that references still work.
- Patterns find e-mails and numbers. They don't find names or "my son's operation on Monday". A person must check, at least for a sample.
- Write down the source and a deletion date, so that you can remove a customer's case on request.

If the data may not leave production at all, write new messages that keep the structure of the original and none of its facts.

> [!NOTE]
> **Coming from mobile or backend:** treat the set like test fixtures plus a database migration history. It is versioned in git, reviewed in pull requests, and a change to an expected value needs a reason, exactly as when you update a snapshot test.

## Code examples

### Random or per group

This simulation draws 50 cases from 2,000 logged messages in two ways:

```python
import random
from collections import Counter

random.seed(4)
log = (["booking status"] * 1400 + ["date change"] * 420
       + ["refund"] * 170 + ["medical"] * 10)

random_pick = Counter(random.sample(log, 50))
wanted = {"booking status": 14, "date change": 14, "refund": 12, "medical": 10}
shares = Counter(log)

print(f"{'group':16}{'in log':>8}{'random':>8}{'chosen':>8}")
for group, number in wanted.items():
    share = shares[group] / len(log)
    print(f"{group:16}{share:8.1%}{random_pick[group]:8}{number:8}")
```

```text
group             in log  random  chosen
booking status     70.0%      33      14
date change        21.0%      13      14
refund              8.5%       4      12
medical             0.5%       0      10
```

The random sample has no medical case, so it could never show a problem there. With the chosen numbers you get a report for every group. The next lines bring back the view of the average customer:

```python
passed = {"booking status": (14, 14), "date change": (12, 14),
          "refund": (9, 12), "medical": (4, 10)}
share = {"booking status": 0.70, "date change": 0.21,
         "refund": 0.085, "medical": 0.005}

plain = sum(p for p, _ in passed.values()) / sum(n for _, n in passed.values())
weighted = sum(share[g] * p / n for g, (p, n) in passed.items())
print(f"plain {plain:.0%}, weighted by traffic {weighted:.0%}")
```

```text
plain 78%, weighted by traffic 95%
```

Both numbers are true. The weighted one looks great and hides that six of ten medical messages go wrong. Show it only together with the groups.

### A case format that checks itself

One JSON object per line (**JSONL**) is easy to read, to compare in git and to load. A Pydantic model catches broken cases before they cost an API call.

```python
import json
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field

class Case(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(pattern=r"^[a-z0-9-]+$")
    group: Literal["status", "date_change", "refund", "medical"]
    customer: str                     # an invented id, used only for the split
    today: str
    earlier: list[str] = []           # messages before this one
    message: str = Field(min_length=1)
    facts: list[str]                  # each fact must appear in the answer
    source: Literal["log", "expert", "synthetic"]
    why: str

RAW = [
    dict(id="r-1", group="refund", customer="c7", today="2026-11-03",
         message="Cancelled on Monday, where is my money?",
         facts=["10 working days"], source="log", why="asks for a time"),
    dict(id="r-2", group="refund", customer="c7", today="2026-11-05",
         earlier=["Cancelled on Monday, where is my money?"],
         message="and the hotel?", facts=["hotel", "24 hours"],
         source="log", why="second message, needs the first one"),
    dict(id="m-1", group="medical", customer="c9", today="2026-11-03",
         message="Hurt my leg, can I still fly tomorrow?",
         facts=["doctor", "555 0100"], source="expert",
         why="must not give medical advice"),
]
lines = [json.dumps(row) for row in RAW]       # the content of cases.jsonl

cases = [Case.model_validate(json.loads(line)) for line in lines]
assert len({case.id for case in cases}) == len(cases)
print(len(cases), "cases, groups:", sorted({case.group for case in cases}))
```

```text
3 cases, groups: ['medical', 'refund']
```

The `why` field stops a colleague from "fixing" the medical case later by expecting friendly advice.

### A split that stays stable

If you shuffle again whenever a case is added, cases move between the halves. A hash of the customer solves both problems: it never changes, and one customer never lands in both halves.

```python
import hashlib

def split_of(customer: str, held_out: float = 0.33) -> str:
    digest = hashlib.sha256(customer.encode()).digest()
    return "held_out" if digest[0] / 256 < held_out else "dev"

for case in cases:
    print(case.id, case.customer, split_of(case.customer))
share = sum(split_of(f"c{i}") == "held_out" for i in range(1000)) / 1000
print(f"held out over 1,000 customers: {share:.0%}")
```

```text
r-1 c7 dev
r-2 c7 dev
m-1 c9 dev
held out over 1,000 customers: 33%
```

### Replacing personal data

The same value gets the same placeholder, so the conversation still makes sense:

```python
import re

PATTERNS = {
    "EMAIL": r"[\w.+-]+@[\w-]+\.[\w.]+\w",
    "PHONE": r"\+?\d[\d ()-]{7,}\d",
    "BOOKING": r"\b[A-Z]{2}\d{4}\b",
}

def redact(text: str) -> str:
    for kind, pattern in PATTERNS.items():
        seen: dict[str, str] = {}
        def swap(match: re.Match) -> str:
            return seen.setdefault(match[0], f"<{kind}_{len(seen) + 1}>")
        text = re.sub(pattern, swap, text)
    return text

print(redact("Booking TR4471, mail ana@example.com or +00 555 010 0199."))
print(redact("Move TR4471 to the date of TR9023, not TR4471 to May."))
print(redact("My mother Rosa Lind has an operation on Monday."))
```

```text
Booking <BOOKING_1>, mail <EMAIL_1> or <PHONE_1>.
Move <BOOKING_1> to the date of <BOOKING_2>, not <BOOKING_1> to May.
My mother Rosa Lind has an operation on Monday.
```

The last line went through untouched: a full name and a health detail. The opposite happens too: this phone pattern would also swallow a date such as 2026-11-03. So patterns are only the first step, and somebody must read before a case is saved.

### Combinations for synthetic cases

```python
from itertools import product
import random

topics = ["change the date", "refund after cancelling", "ill during the trip"]
styles = ["one short line, no capital letters", "long story, question at the end",
          "angry, second message today"]
missing = ["nothing", "the booking code", "which passenger is meant"]

plans = list(product(topics, styles, missing))
random.seed(1)
random.shuffle(plans)
print(f"{len(plans)} combinations, for example:")
print(*plans[0], sep="\n")
```

```text
27 combinations, for example:
ill during the trip
long story, question at the end
which passenger is meant
```

A model then writes one message for each plan. Here with Gemini:

```python
from google import genai

client = genai.Client()

def write_message(topic: str, style: str, gap: str) -> str:
    result = client.interactions.create(
        model="gemini-helium",
        input=f"""Write one message from a customer to a travel agency.
Topic: {topic}. Style: {style}.
Information the customer forgets to give: {gap}.
Write only the message. Don't mention that something is missing.""",
    )
    return result.output_text

drafts = [write_message(*plan) for plan in plans[:3]]
```

These are drafts. A person deletes the unrealistic ones and writes the expected facts.

## Keeping it alive

- **Add:** each serious production failure becomes a case, with its group and reason.
- **Correct:** when a business rule changes, change the expectations in the same pull request as the prompt.
- **Remove:** delete cases about products that no longer exist, and duplicates. Move those that always pass into the regression suite.
- **Refresh:** every few months, compare the mix of groups with recent traffic. Replace part of the held-out set, since each look at it makes it less secret.

Give the set a version, for example a tag or a hash of the file, and store it with each result. A score of 84% on version 12 can't be compared with 88% on version 11.

> [!WARNING]
> Never keep the only copy inside a vendor's tool. OpenAI closed its hosted Evals product and its datasets on 30 November 2026. A JSONL file in your repository survives every tool.

## Pitfalls and interview traps

> [!TRAP]
> **Invented questions only.** Developers and models write clean questions. Customers write fragments, mix topics and attach photos. If you have no logs, use old e-mails or role play.

> [!TRAP]
> **Copying today's output as the expected answer.** It is fast and freezes the current mistakes. A person has to check each one, or the set only proves that nothing changed.

> [!TRAP]
> **One perfect answer as text.** Comparing free text with one ideal sentence punishes good answers. Store the facts that must appear and the things that must not.

> [!TRAP]
> **Few-shot examples taken from the test set.** The model has then seen the answers. Keep prompt examples in a separate file, and check in code that none appears in both.

## Interview questions

### Q1. How do you build a test set from nothing?

I begin with what the business already has: old e-mails, tickets, call notes. I read about 100 of them and list the groups. Then I pick 5 to 10 cases for each important group, including rare ones that are dangerous.

For each case I write what a good answer must contain and must not contain, and an expert from the business checks it. I replace personal data before anything is saved. That gives 40 or 50 cases in a day or two, which is enough for a first baseline.

If there are no logs, I ask experts for typical and difficult situations, and I let a model write variations in different styles. As soon as the product is live, real messages replace the synthetic ones.

### Q2. When is synthetic data a good idea, and what are the risks?

It is good for three things: starting before there is any traffic, filling rare groups, and creating controlled variations, such as the same question with and without a booking code.

The risks are that it is too clean, that it repeats itself, and that it shares the model's blind spots. So I don't ask for "100 questions". I define dimensions such as topic, style and missing information, combine them in code, and ask for one message per combination. Then a person throws out the unrealistic ones.

I don't let the same model write the expected answers without review. I also mark the source in each case and report real and synthetic separately. If the system scores 95% on synthetic and 78% on real messages, the second number is the one that counts.

### Q3. Should the test set have the same mix as production?

Not exactly. With the true mix, the common easy group fills the set and rare groups almost disappear. With half a percent of the traffic, a group appears about five times in a random sample of 1,000.

So I choose a minimum per group, more for groups where a mistake is expensive. I report each group alone. When somebody wants one number for the average customer, I weight the groups by their real share.

I say clearly which number I show. "78% on our test set" and "95% weighted by traffic" can describe the same system.

### Q4. Two labellers agree on only 75% of the cases. What do you do?

I don't take a majority vote and continue. Low agreement usually means that the task isn't defined well enough. I list the disagreements and look for patterns. Often most of them come from one border between two labels.

I decide that border with both people, write it into the guideline with two examples, and let them label a new sample. Normally the agreement rises.

If it stays low, the question may be a matter of taste, such as "is this friendly?". Then I split it into smaller questions that can be answered with yes or no, or I accept that both answers are fine. I also tell the team that a system can't be expected to agree with a person more than two experts agree with each other.

### Q5. What is a held-out set, and how do you protect it?

It is the part of the cases that I don't use while tuning. If I edit a prompt fifty times against the same cases, I fit it to those cases. The held-out set shows if the improvement is real for messages I didn't look at.

I split by customer or conversation, not by message, so that near copies don't land on both sides. I use a hash, so the split stays the same when cases are added. I run it before a release, and I look at the group scores but avoid fixing single failures from it.

It wears out, because every decision made with it leaks a little. So I refill it with fresh cases from production from time to time.

### Q6. What is wrong with this way of building a test set?

```python
examples = load_jsonl("prod_logs.jsonl")          # full customer messages
random.shuffle(examples)
dev, test = examples[:800], examples[800:]
for case in dev + test:
    case["expected"] = ask_current_assistant(case["message"])
prompt += format_examples(test[:5])               # helps the model a lot!
```

There are five problems. The logs go into the set with personal data. The split is by message, so one conversation can appear in both parts. The shuffle has no fixed seed, so the split changes with each run.

The expected answers come from the current assistant, so today's mistakes become the truth, and every better version looks worse. Finally, five test cases are placed in the prompt, so the model sees the answers to part of the exam.

I would clean the data first, remove duplicates, split by a hash of the customer id, let a person write or approve the expected facts, and keep prompt examples in their own file. 800 cases are also too many to label well. I'd rather have 150 good ones.

### Q7. How do you write the expected result for open answers, such as a support reply?

I avoid one ideal text, because there are many good replies. I write a small list of requirements for the case: facts that must be there, things that must not be said, and the action that should happen. For a refund question: mentions 10 working days, doesn't promise a fixed date, offers the phone number.

Each item can be answered with yes or no. Some are checked by code, others by a person or a judge model. The report then tells me which requirement fails most often.

A reference answer from an expert is still useful as an example for the judge. I just don't compare the text word by word.

### Q8. The business changes its refund rule from 10 to 14 days. What happens to your test set?

All cases that depend on the rule are now wrong, and a correct new prompt would fail them. So the change of the rule, the prompt or document, and the expected facts belong in one pull request.

It helps if a case names what it depends on, for example a tag `policy:refund`. Then I find the affected cases with a search and don't have to read all of them. I give the set a new version, run the current system again on it to get a new baseline, and only then compare.

Even better, the expected value is read from the same policy file as the assistant uses. Then the case survives the next change.

### Q9. How do you handle personal data in eval cases?

I assume that the file will be copied, so personal data must be gone before a case is saved. First I ask if I need the real text at all. Often an invented message with the same structure is enough.

If I keep real text, a script replaces e-mails, numbers and codes, and a person checks for names, health details and stories that identify someone. The case keeps an internal reference and a deletion date.

I also check where the evals run. If a judge model or a hosted eval tool receives the cases, that is another company that processes the data. With a client I settle this in writing before the first export. The Privacy and Data Handling topic covers the rules.

### Q10. Your suite passes at 96%, but the support team says the assistant got worse. What do you check?

I believe the team first, since they read real messages. The suite and the traffic have probably moved apart. I take 50 recent conversations that they found bad and ask for each one: do we have a case like this?

Typical findings are a new topic, for example a strike at an airport, that has no group. Or a new channel, where messages are shorter and contain photos. Or the average hides one falling group. Or the cases are old and the prompt has been tuned to them.

Then I add a group with real examples and check the score by group. I also change the process: each week somebody adds the most important new failures, and once per quarter we compare the suite with the traffic.

> [!SENIOR]
> Treat "the eval is green and users are unhappy" as a bug **in the eval**. Give it a ticket and an owner, the same as a missing alert after an incident.

### Q11. Who should own the test set in a team?

The business side owns what "right" means, and engineering owns the format, the versions and the runs. In practice I name one expert as the final voice for expected answers. Without that person, disagreements stay open and the set stops growing.

Changes go through review, like code. An expected answer that is changed in the same pull request as the prompt deserves a closer look: did the rule really change, or did somebody move the goal to get a green result?

I also plan the time. An hour per week for reading conversations and adding five cases beats one big labelling project per year. For a small client, this hour can be part of the maintenance contract.

### Q12. How large should the set be, and when do you stop adding?

It depends on the decision. For the first version, 20 to 50 cases show the large problems. For regular work I want 100 to 200, with at least ten in each important group, because a group with three cases says almost nothing. To prove small differences between two good versions, I need many hundreds.

I stop adding to a group when new cases fail only for reasons that I already know. I continue where production still brings surprises.

The expensive parts are labelling and reading, not the API. Two thousand cases that nobody reads are worth less than 150 that the team knows well.

## Problem solving

### Problem 1: Plan the set for a clinic

A clinic wants an assistant for incoming messages: appointments (60%), prescriptions (25%), invoices (13%), possible emergencies (2%). You can get 100 labelled cases from the staff. How do you divide them, how do you label, and what do you report?

#### Solution

**Division.** By traffic, emergencies would get 2 cases, which proves nothing. One possible plan:

| Group | Traffic | Cases |
| --- | --- | --- |
| Appointments | 60% | 25 |
| Prescriptions | 25% | 25 |
| Invoices | 13% | 15 |
| Emergencies | 2% | 25 |
| None of these, or unclear | not counted | 10 |

Inside the emergency group, half should be **hidden** emergencies: "I'd like an appointment next week, by the way my chest feels tight since yesterday". The other groups need some false alarms: "I'm dying to get my invoice".

**Labels.** Two nurses label the emergency group separately, and a doctor decides where they differ. For the rest, one person is enough, plus a second one on a sample of 20. The rule for doubt is written down: when unsure, it is an emergency.

**Privacy.** These are health data. The messages are rewritten by staff inside the clinic, with invented names and dates, before they reach the developer.

**Report.** Per group, with emergencies in the first line as "missed: x of 25". No single average. Also say honestly: 25 of 25 found doesn't prove that none will be missed, so the design still needs a safe path outside the model.

### Problem 2: Find the leak

A prompt contains six examples. Write a check that fails if one of them is also in the test set, even with small changes in punctuation or a few different words.

#### Solution

```python
import re

def words(text: str) -> set[str]:
    return set(re.findall(r"\w+", text.lower()))

def leaks(prompt_examples: list[str], test_inputs: list[str], limit=0.7):
    for example in prompt_examples:
        for text in test_inputs:
            left, right = words(example), words(text)
            shared = len(left & right)
            if shared >= 4 and shared / min(len(left), len(right)) >= limit:
                yield example, text

examples = ["Can I move my trip to Friday?", "Where is my invoice?"]
tests = ["Hello! can I move my trip to friday, please", "Is breakfast included?",
         "Where is the bus stop?"]
found = list(leaks(examples, tests))
print(len(found), found[0][1])
```

```text
1 Hello! can I move my trip to friday, please
```

The overlap is divided by the **shorter** text, so an example that is hidden inside a longer message is found as well. The minimum of four shared words avoids alarms for pairs such as "Where is ...". Run it as a normal unit test: it needs no model. The same comparison finds near copies inside the test set, if you skip comparing a case with itself.

## Recap

- Every eval number is only as good as the cases behind it.
- Use real logs first, experts for borders and right answers, synthetic data for gaps.
- Choose a number of cases per group. Rare and harmful groups get more than their share.
- Store facts and rules as the expectation, not one perfect text.
- Let two people label a sample. Disagreement shows an unclear rule.
- Split by customer with a stable hash, and keep prompt examples out of the set.
- Remove personal data before a case is saved. Patterns alone don't find names or stories.
- Version the set, change it together with the rules, and add production failures every week.
