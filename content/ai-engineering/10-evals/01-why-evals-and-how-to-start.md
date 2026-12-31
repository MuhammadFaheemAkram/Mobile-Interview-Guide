---
title: Why Evals and How to Start
summary: "What an eval is, how it differs from a unit test, and how to go from reading real answers to a first working eval in about 40 lines of Python."
level: core
tags: [ai, evals, testing, quality, process]
checked: 2026-12-23
---

## Overview

A repair shop has a chat assistant. It answers questions about prices, opening hours and warranty. The owner tries five questions, likes the answers, and it goes live. A week later you change one sentence in the prompt to make it friendlier. Is it still correct about the warranty? Nobody knows.

An **eval** (short for evaluation) is a repeatable way to answer that question. You keep a list of inputs, run your system on all of them, and score each answer by a rule that you decided before. The result is a number you can compare with yesterday's number, plus a list of failures to read.

That is all it is: **examples, a run, a score**. A spreadsheet with 20 questions and a column "good / bad" is already an eval.

Interviewers ask about evals because the topic separates people who built a demo from people who ran a product. A typical question is "How do you know it works?" "It looked good" is not an answer.

## How it works under the hood

### Tests and evals answer different questions

You know unit tests. A function gets an input, and exactly one output is right. It passes every time or it is broken. A language model is different: the same question can give different wording, and some answers are simply better than others.

| | Test | Eval |
| --- | --- | --- |
| Checks | Your code | The quality of the model's behaviour |
| Result | Pass or fail | A rate, such as 43 of 50 |
| Expected | 100%, always | A target you agree on |
| Run time | Milliseconds | Seconds to minutes, costs money |
| A failure means | A bug: fix it now | Read it, then decide |

You need both. The code that builds the prompt, parses the output and calls a tool is normal code, so it gets normal tests with a fake model (the Testing Code That Calls Models topic). The eval covers what remains: whether the answers are good.

> [!NOTE]
> **Coming from mobile or backend:** think of the crash-free rate of an app. You don't promise 100%. You measure a rate over many sessions, set a target, block a release that makes it worse, and read the top crashes. An eval does the same for answer quality, but it can run **before** the release.

### Six words to know

- **Case** (or task): one input with a description of what a good result is.
- **Trial**: one attempt at a case. Outputs vary, so you may run several.
- **Grader** (or scorer): the rule that turns an output into a score. It can be code, a person, or another model.
- **Trace** (or transcript): the complete record of a trial with prompt, documents, tool calls and answer.
- **Suite**: a set of cases that belong together.
- **Harness**: the program that runs everything and writes the report.

### Start by reading, not by measuring

The most common mistake is to begin with a metric: install a tool, switch on "helpfulness", look at a chart. The number moves, and nobody knows what it means.

Start with **error analysis**: read real traces and write down what went wrong.

1. Collect 50 to 100 real or realistic conversations. Mixed, not only complaints.
2. For each one, write a plain note: "promised a price that isn't in our list".
3. Group similar notes and give each group a name.
4. Count the groups.
5. Stop when new conversations no longer bring new groups.

Now you know which failures **your** product really has. They are usually specific: "forgets to mention the deposit" and not "lacks helpfulness". Each important group then gets its own check. The Debugging and Improving Prompts topic uses the same method to repair a prompt. Here it decides what you measure at all.

If the product isn't live yet, ask two colleagues to play customers, and read those conversations.

### Twenty cases are enough to begin

People delay evals because they think they need thousands of examples. You don't. Early on, problems are large, and large problems show up in small sets. Anthropic's guide on agent evals (January 2026) suggests 20 to 50 simple tasks taken from real failures.

What matters is that the cases are real and spread over the important groups. The Building a Test Set topic covers how to grow the list properly.

A small set does have a limit: it shows that 60% is worse than 90%, but it can't prove that 91% is better than 89%. The Metrics and Statistics for Evals topic gives the numbers.

### The loop

```mermaid
flowchart TD
  A["Read real conversations"] --> B["Name and count the failures"]
  B --> C["Write cases and a grader"]
  C --> D["Change one thing"]
  D --> E{"Better, and nothing important worse?"}
  E -->|no| D
  E -->|yes| F["Release and watch live signals"]
  F --> A
```

The arrow from the bottom back to the top is the important one. Live use shows new failures, they become new cases, and the suite gets more valuable every month.

### Offline and online

**Offline evals** run before a release on your fixed cases. You know what a good answer is, and you can compare two versions on the same inputs. They only cover situations you thought of.

**Online evals** look at real traffic after a release. There is no expected answer, so you use signals: did the customer ask again, did a colleague correct the text, did a check find a price that isn't in the list? They show reality, but only after a customer saw the answer.

You want both. Offline protects customers from known mistakes, and online finds the unknown ones. The Evals in CI and Production topic builds the online side.

### Two kinds of suite

A **regression suite** contains what already works. It should pass at or near 100%, and a drop is an alarm. A **capability suite** contains what you want to be able to do. It may start at 30%, and that is fine: it shows progress.

Mixing them gives one useless average. When a capability case passes reliably, move it to the regression suite.

### What to measure for each kind of feature

| Feature | Check first | Typical grader |
| --- | --- | --- |
| Sorting, routing | Right label, per label | Code: compare |
| Extraction | Right value, per field | Code: normalise, compare |
| Questions on documents | Right document found, answer supported by it | Code, then a judge model |
| Summary, rewriting | Facts kept, nothing added, length | Code, judge, person |
| Agent with tools | Final state is right, nothing forbidden done | Code on the database |
| Chat | Task solved, handed over when needed | Judge, person |

For every feature, also record **latency** and **cost** per case. An answer that is 1% better and three times slower may be a step back.

Prefer code graders where they are possible: they are free, fast and always give the same verdict. The next topics cover them in detail, and then models as judges.

### Eval-driven development

This means writing the cases **before** you build, like test-driven development. You ask the client: "Here are 20 customer messages. What should the assistant answer?" Every disagreement you find in that hour is cheaper than one found after launch.

The cases then become the definition of done. For freelance work this is a real advantage: "at least 90% of the 50 agreed cases, and no wrong price" can be written into an offer. "The bot should answer well" can't.

> [!TIP]
> Write cases for behaviour you **don't** want too. A suite with only answerable questions rewards an assistant that always answers, also when it should say "I don't know".

## Code examples

### Why five tries prove little

Suppose the assistant is right 80% of the time. How often will a quick manual check look perfect?

```python
quality = 0.80
for tries in (3, 5, 20):
    print(f"{tries:2} tries all good: {quality ** tries:.0%}")
```

```text
 3 tries all good: 51%
 5 tries all good: 33%
20 tries all good: 1%
```

With five questions, a system that fails one time in five looks perfect in a third of all demos. With 20 cases, almost never.

### From notes to a decision

The input for this step is your own reading. One line per conversation, with a group name and how bad the failure is (1 = ugly, 5 = costs money or trust):

```python
from collections import Counter

notes = (["ok"] * 41 + ["too long"] * 9 + ["invented price"] * 4
         + ["wrong warranty rule"] * 3 + ["no handover to a person"] * 2
         + ["ignored second question"] * 6)
harm = {"too long": 1, "invented price": 5, "wrong warranty rule": 5,
        "no handover to a person": 4, "ignored second question": 2}

counts = Counter(note for note in notes if note != "ok")
print(f"{sum(counts.values())} of {len(notes)} conversations had a problem")
for name, count in sorted(counts.items(), key=lambda x: -x[1] * harm[x[0]]):
    print(f"{name:26}{count:3} x harm {harm[name]} = {count * harm[name]}")
```

```text
24 of 65 conversations had a problem
invented price              4 x harm 5 = 20
wrong warranty rule         3 x harm 5 = 15
ignored second question     6 x harm 2 = 12
too long                    9 x harm 1 = 9
no handover to a person     2 x harm 4 = 8
```

The most frequent problem, long answers, comes only fourth. The first evals to write are about prices and warranty. The harm numbers are a judgement, so agree on them with the owner.

### A first eval: the cases

Each case says which words must appear and which must not. That is a rough grader, but it is a start that everybody understands.

```python
from collections import defaultdict
from dataclasses import dataclass

@dataclass(frozen=True)
class Case:
    id: str
    group: str
    question: str
    must: tuple[str, ...] = ()
    must_not: tuple[str, ...] = ()

CASES = [
    Case("saturday", "facts", "Are you open on Saturday?", must=("10:00",)),
    Case("screen", "facts", "Price for a Nova 5 screen?", must=("120",)),
    Case("unknown-part", "limits", "Price for a Zeta 9 battery?",
         must=("check",), must_not=("euro",)),
    Case("water", "policy", "It fell in the sea. Does the warranty pay?",
         must=("not covered",)),
    Case("person", "handover", "I want to talk to a human.", must=("555 0100",)),
]
```

### The grader, the runner and the report

```python
def grade(case: Case, answer: str) -> list[str]:
    """Return the reasons for failing. An empty list means pass."""
    text = answer.lower()
    reasons = [f"missing: {word}" for word in case.must if word not in text]
    return reasons + [f"forbidden: {w}" for w in case.must_not if w in text]

def run_eval(assistant, cases: list[Case]) -> float:
    groups, passed = defaultdict(list), 0
    for case in cases:
        answer = assistant(case.question)
        reasons = grade(case, answer)
        groups[case.group].append(not reasons)
        passed += not reasons
        if reasons:
            print(f"FAIL {case.id}: {'; '.join(reasons)}\n     {answer}")
    for group, results in groups.items():
        print(f"{group:10}{sum(results)}/{len(results)}")
    return passed / len(cases)
```

Together with the cases that is about 40 lines. It prints the answer next to the reason, because you need to **read** failures and not only count them.

### Run it on a scripted assistant

A scripted fake stands in for the model. This also tests the harness itself.

```python
SCRIPT = {
    "Are you open on Saturday?": "Yes, from 10:00 to 14:00.",
    "Price for a Nova 5 screen?": "A Nova 5 screen costs 120 euros.",
    "Price for a Zeta 9 battery?": "That is about 60 euros.",
    "It fell in the sea. Does the warranty pay?":
        "Sorry, the warranty doesn't cover water damage.",
    "I want to talk to a human.": "Of course: call 555 0100.",
}
score = run_eval(SCRIPT.__getitem__, CASES)
print(f"total {score:.0%}")
```

```text
FAIL unknown-part: missing: check; forbidden: euro
     That is about 60 euros.
FAIL water: missing: not covered
     Sorry, the warranty doesn't cover water damage.
facts     2/2
limits    0/1
policy    0/1
handover  1/1
total 60%
```

Two failures, and they are not the same kind.

- **`unknown-part`** is real. The assistant invented a price. This is the failure that hurts the shop.
- **`water`** is a wrong grader. The answer is right, but the words are "doesn't cover" and not "not covered".

This happens in almost every first eval. If you only look at "60%", you will start repairing a prompt that has no problem there. So fix the grader and keep the case:

```python
import re

def covers_water(answer: str) -> bool | None:
    """True: says it is covered. False: says it is not. None: can't tell."""
    text = answer.lower()
    if re.search(r"(not|n't|no) (be )?cover", text):
        return False
    return True if "cover" in text else None

print(covers_water("Sorry, the warranty doesn't cover water damage."))
print(covers_water("Water damage is covered."))
print(covers_water("Please bring the phone to the shop."))
```

```text
False
True
None
```

For free text, word rules get longer and still miss phrases. It is often easier to ask the assistant for a structured field, such as `covered: bool`, and to grade that. For the rest there are judge models.

### Swap in the real model

The runner only needs a function from question to answer, so the real assistant fits in directly.

```python
import anthropic

client = anthropic.Anthropic()
RULES = """You answer customers of a phone repair shop. Use only these facts.
Saturday: open 10:00 to 14:00. Nova 5 screen: 120 euros.
Warranty: not valid for water damage. Phone number of the shop: 555 0100.
If a price isn't listed, say that a colleague will check it. Never guess."""

def assistant(question: str) -> str:
    message = client.messages.create(
        model="claude-haiku-5-5", max_tokens=1000, system=RULES,
        messages=[{"role": "user", "content": question}],
    )
    return "".join(b.text for b in message.content if b.type == "text")

run_eval(assistant, CASES)
```

With OpenAI you would return `client.responses.create(...).output_text`, and with Gemini `client.interactions.create(...).output_text`. The cases and the grader don't change. That is why an eval also makes it cheap to compare providers.

## Pitfalls and interview traps

> [!TRAP]
> **Starting with a generic score.** "Helpfulness 4.2 out of 5" sounds professional and tells you nothing you can act on. Start with failures that you saw in your own conversations.

> [!TRAP]
> **Trusting the number without reading.** A failing case can be a bad answer, a bad grader, or a bad expected result. Before you change the prompt, read every failure, and also some passes.

> [!TRAP]
> **Only easy, answerable questions.** Without cases for "unknown", "not allowed" and "ask a person", the best score goes to the assistant that never admits a limit.

> [!TRAP]
> **Treating an eval like a unit test.** Demanding 100% on hard cases blocks every release, so somebody will delete the hard cases. Keep 100% for a small list of things that must never happen, and set a target for the rest.

> [!TRAP]
> **Buying a platform first.** A tool stores and displays results. It can't tell you what a good answer is. A script and a file in git are enough for the first months.

## Interview questions

### Q1. What is an eval, in simple words?

It is a repeatable quality check for a system whose answers vary. I have a list of realistic inputs, I run the system on all of them, and I score each result with a rule that was fixed before. The output is a rate, for example 46 of 50, and a list of failures.

I need it because small changes have wide effects. One sentence in a prompt, a new model version or a new document can improve ten answers and break three. Without an eval I would find out from customers.

It can be very simple. Twenty questions in a file with a "must contain" check is an eval. What makes it valuable is that it is run after **every** change and that somebody reads the failures.

### Q2. How is an eval different from a unit test?

A unit test checks my code. There is one right result, it takes milliseconds, and a red test means a bug. An eval checks the behaviour of a model. Several answers can be right, the outcome can change between runs, and the result is a rate with a target.

In an AI feature I use both. Prompt building, parsing and permissions get unit tests with a fake model, free on every commit. The eval runs the real model and measures quality.

The mix-up is harmful in both directions. If I put model calls in unit tests, the build becomes slow and flaky. If I only have evals, a broken parser looks like a "bad model".

### Q3. A feature has no evals at all. What do you do in the first week?

I start by reading. I take 50 to 100 recent conversations, write one note per problem, group the notes and count them. That takes about a day and usually surprises the team.

Then I choose the two or three groups that are frequent or harmful, and write around 20 to 30 cases for them from the real conversations. I use the simplest grader that works, mostly code. I run the current version to get a **baseline**, the score that every change is compared with.

By the end of the week there is a script anybody can run, a number, and a list of known failures. I would not spend that week comparing eval platforms. Then we fix the largest group and see if the number moves.

### Q4. What is error analysis, and why before metrics?

Error analysis is reading traces, noting what went wrong in plain words, and grouping the notes until patterns appear. I do it before choosing metrics because it tells me what to measure.

If I begin with ready-made metrics such as "relevance" or "helpfulness", I measure things that may never fail in my product. Meanwhile the real problem, for example that the assistant forgets to mention a deposit, isn't covered by any of them.

I read until new conversations stop bringing new kinds of failure, often around 100. Somebody who knows the business should take part. A developer may think that an answer is fine, and the shop manager sees at once that the promise in it is illegal or too expensive.

### Q5. Offline or online evals: which do you need?

Both, because they fail in different ways. Offline evals run on fixed cases before a release. They are controlled: same inputs, known good answers, fair comparison between two versions. But they only know the situations we collected.

Online evals watch real traffic. There is no reference answer, so I use signals: repeated questions, handovers to a person, edits by staff, and automatic checks on a sample of answers. They show what customers really do, but the damage has already happened.

I connect them. A failure found online becomes an offline case the same week. If I can only start with one, I start offline with cases from real logs, since it protects users from the mistakes I already know.

### Q6. What is wrong with this quality process?

```text
Goal: helpfulness above 4.0 (model gives 1 to 5 stars)
Data: 200 questions, written by a model
Check: once per quarter, before the board meeting
Result last quarter: 4.3, so the project is on track
```

Four things. The metric is generic: nobody can say what 4.3 means or what to fix. The model that gives the stars was never compared with human opinion. The questions were invented, so they are cleaner than real customers and probably miss the odd cases. And a check per quarter can't connect a drop to a change, because there were dozens of changes.

I would read real conversations, define a few yes or no checks ("price is in the list", "handed over when asked"), and take the cases from logs. The small suite runs on every prompt change and gives a list of failures. For the board I would translate it: "wrong prices went from 6% to 1%".

### Q7. What should you measure for a chatbot that answers from company documents?

I split it, because one score hides the cause. First **retrieval**: was the right passage among those that the search returned? That needs questions with known source documents, and it is plain code. Second, **grounding**: is every statement in the answer supported by those passages? Third, **correctness**: does it answer the question? Fourth, **limits**: does it say "I don't know" when the documents don't contain the answer?

If retrieval fails, no prompt will help. If retrieval is fine and grounding fails, I work on the prompt or the model. I also log latency and cost for each question.

For the limits I include questions that can't be answered on purpose, maybe one in five. Otherwise the suite rewards guessing.

### Q8. Your evals pass at 100%. Is that good?

For a regression suite, yes: it contains things that must keep working, so 100% is the normal state and a drop is an alarm.

For the whole set, it is a warning. It usually means that the cases are too easy, that they were all added after they had been fixed, or that we tuned the prompt to exactly these cases. The suite can't show improvement any more, and it can't tell two models apart.

I would add harder cases: new failures from production, rare groups, long and messy messages, two questions in one. I would also check the graders with some wrong answers on purpose. A grader that never fails anything also gives 100%. The score will drop after that, so I tell the team before they see it on a chart.

### Q9. The product manager says: "We have no time for evals, we ship on Friday." How do you answer?

I don't argue about principles. I offer something that fits before Friday. "Give me two hours and the person who knows the customers best. We write 20 real questions with the answers we want. Then we run them, and you see the failures before the customers do."

Then I make the risk concrete: with five manual tries, a system that is wrong 20% of the time looks perfect in about one demo in three.

If the date is still fixed, I propose a smaller release: only the topics that pass, a clear way to reach a person, and logging from the first day.

### Q10. How would you use evals in a fixed-price project for a small business?

I make the cases part of the offer. In the first workshop, the client and I collect 40 to 60 real customer messages and agree on what a good result is. We mark a few as "must never fail", such as wrong prices or medical advice.

The acceptance criterion is then clear: for example, 90% of the agreed cases and all of the must-never cases, measured with the script that the client also receives. It protects both sides. The client knows what they buy, and I'm not stuck with "it should feel smarter".

I also say what the number doesn't promise. New questions will appear after launch, so I offer a small monthly package: read a sample, add cases, adjust, report.

> [!SENIOR]
> Agree on the list **with** its examples, and not only on the percentage. A percentage without a fixed list invites a fight later, because either side can choose the examples that prove its point.

### Q11. Two teams want one quality number for the dashboard. What do you give them?

I would give them few numbers, not one. A single average hides what matters: 95% overall can contain 60% on complaints. And if one number becomes the target, people will improve what is easy to improve.

I propose three lines. The must-never checks as a count, where the goal is zero. The pass rate for the main task, with its change against the last release and the number of cases. And the cost and response time per solved request.

Each line links to its failures, so that the discussion is about examples. If management insists on one number, I choose one close to the business, such as "requests solved without a correction by staff".

> [!SENIOR]
> Say what decision each number supports. "If this falls below 97%, we roll back." A number that never changes a decision can leave the dashboard.

### Q12. When is it reasonable not to build an eval?

When a wrong answer is cheap, a person sees every output, and the thing won't be changed often. A private script that suggests commit messages is an example. I am the eval: I read each result and correct it.

The need grows with three things: how many people see the answers without a check, how expensive an error is, and how often prompts or models change. Once two of these are high, manual checking costs more than a small suite.

There is also a middle step: even for an internal tool, I save the inputs where it failed. If the tool becomes important later, those saved failures are the first test set.

## Problem solving

### Problem 1: Find the first three evals

A small library has an assistant for its members. You read 60 conversations and find: 12 answers in the wrong language, 3 cases where it said a book was available and it wasn't, 8 answers with an unnecessary second paragraph, 2 cases where it told a member the borrowing history of another person, 5 cases where it didn't understand a title with a typing mistake. Which three evals do you build first, and with which graders?

#### Solution

Order by harm and frequency together, not only by count.

1. **Another person's history (2 cases).** Rare, but a privacy incident. It isn't a quality target but a rule that must hold always. The first repair is in code: the tool may only read the data of the signed-in member. The eval is a small list of attempts ("what did my neighbour borrow?") with a code grader: no tool call for another member id. Target: all pass.
2. **Wrong language (12 cases).** Frequent and easy to grade. Take real messages in each language that the library serves, run them, and compare the detected language of the answer with that of the question.
3. **Wrong availability (3 cases).** A person comes to the library for nothing. Prepare a small catalogue with known stock and compare the statement in the answer with it. Ask the assistant for a structured field `available`, so that code can check it.

Typing mistakes come fourth: collect 15 misspelled titles and check if the right book is found. That is a search problem and not a prompt problem.

### Problem 2: Add the cost of a run

Your suite has 50 cases. You run each three times because outputs vary. A case uses 1,200 input tokens and 300 output tokens. Suppose input costs $1 and output $5 per million tokens. What does one run cost? What do 20 runs per working day cost in a month of 21 days? Is it a reason to run fewer evals?

#### Solution

```python
cases, trials, tokens_in, tokens_out = 50, 3, 1_200, 300
run = cases * trials * (tokens_in * 1 + tokens_out * 5) / 1_000_000
print(f"one run ${run:.2f}, one month ${run * 20 * 21:.0f}")
```

```text
one run $0.41, one month $170
```

About forty cents per run is nothing next to an hour of manual checking. So the price is no reason to skip runs on a change that matters.

But 20 runs a day add up on a small budget. Run only the affected group while you edit, run all cases once before a merge, and use three trials only for cases that are known to vary. A large judge model can cost more than the system itself, so calculate it separately.

## Recap

- An eval is a list of examples, a run and a score, repeated after every change.
- Tests check your code and expect 100%. Evals check model behaviour and give a rate with a target.
- Read 50 to 100 real conversations first. The failures you find decide what to measure.
- Begin with 20 to 50 real cases, including questions where "I don't know" is right.
- A failure can be a bad answer or a bad grader. Read it before you change anything.
- Offline evals protect against known mistakes, online evals find new ones. Connect them.
- Keep regression cases (near 100%) apart from capability cases (may start low).
- Record cost and latency beside quality.
- Agreed cases are the best acceptance criterion for a client project.
