---
title: Workflow Patterns
summary: "The five standard ways to combine model calls (chaining, routing, parallel work, orchestrator-workers, evaluator-optimiser), each with short async Python and its typical failures."
level: advanced
tags: [ai, workflows, patterns, asyncio, architecture]
checked: 2026-12-23
---

## Overview

A repair shop doesn't give one person the whole job. Someone receives the car, someone finds the fault, two people work at the same time on brakes and lights, and someone checks the result before the customer gets the key.

A **workflow** does the same with model calls. Your code decides the order, and each call has one small job. A small job is easier to describe, easier to test and easier to repair than one large prompt that must do everything.

Five patterns cover most systems. The names became common after an article by Anthropic from December 2024, and interviewers expect you to know them:

| Pattern | In one line |
| --- | --- |
| **Prompt chaining** | Step 1, check, step 2, check |
| **Routing** | Decide the type, then take one path |
| **Parallelisation** | Split the work, or ask several times |
| **Orchestrator-workers** | A model makes the task list, others do it |
| **Evaluator-optimiser** | Write, criticise, write again |

The interview question behind the names is: "One prompt doesn't work well enough. What do you do?" Naming a pattern is the easy half. The other half is what can go wrong in it, and what it costs. (When to use an agent instead is covered in the Workflows or Agents topic.)

## How it works under the hood

### Start with one call

Every pattern adds calls, waiting time and places to fail. So first try one good prompt, and measure it on 20 to 50 real examples. Add a pattern only for a problem you can name: "it forgets the third rule", "it takes 20 seconds", "it can't handle both refunds and bookings".

### Prompt chaining

The output of one call is the input of the next. Between them, your code puts a **gate**: a check that stops a bad result early.

- **Fits when** a task has clear stages, such as extract, write, translate.
- **Fails when** an early mistake looks fine and passes the gate. Later steps then build on it with full confidence.
- **Costs** the sum of all waiting times.

Pass typed data between the steps, not prose. A gate can check a field. It can't easily check a paragraph.

### Routing

One small call or a classic classifier decides the type of the input. Then a specialised path runs, with its own prompt, tools and model.

- **Fits when** the types are really different and one shared prompt makes them disturb each other.
- **Fails when** the router is wrong, because even a perfect path can't repair that. Each path needs an exit for "this isn't mine".

Labels, thresholds and fallbacks are covered in the Classification and Routing topic.

### Parallelisation: two different ideas

**Sectioning** splits a job into independent parts that run at the same time: four checks on one text, or ten chapters of one report. The aim is speed and focus.

**Voting** runs the same job several times and combines the answers. The aim is more certainty.

- **Fits when** the parts don't need each other's results.
- **Fails when** one part is silently lost, or when the parts contradict each other and nobody notices.
- **Costs** as many tokens as one after another, but you wait only for the slowest part.

### Orchestrator-workers

With sectioning, you know the parts when you write the code. Sometimes you don't: "find out why sales dropped" may need two investigations or six. Here a first call, the **orchestrator**, makes the list of subtasks at run time. **Workers** do them, and a last call joins the results.

```mermaid
flowchart TD
  A["Question"] --> B["Orchestrator: make a task list"]
  B --> C["Code: check and limit the list"]
  C --> D["Worker 1"]
  C --> E["Worker 2"]
  D --> F["Join: one answer"]
  E --> F
```

It's still a workflow, because there is one planning step and then a fixed path. If the orchestrator could look at the results and add new tasks again and again, it would be an agent. The Multi-Agent Systems topic continues there.

- **Fails when** the plan is wrong, has 30 tasks, or gives two workers the same job.

### Evaluator-optimiser

One call writes, another call judges against clear criteria, and the first one improves. This repeats until the judge is satisfied or a limit is reached.

```mermaid
flowchart LR
  A["Write"] --> B{"Good enough?"}
  B -->|no, with reasons| A
  B -->|yes, or limit reached| C["Return the best"]
```

- **Fits when** you can say what "good" means and feedback really helps a second try.
- **Fails when** the criteria are vague. Then the text changes each time without getting better, or the judge is never happy.

Use code for every criterion that code can check: length, required fields, forbidden words. It's free, fast and never moody. Keep the model judge for the rest.

> [!NOTE]
> **Coming from mobile or backend:** these are old friends with new names. Chaining is a pipeline with validation, routing is a `switch` on an enum, sectioning is `async let` or `Future.wait`, and evaluator-optimiser is a code review. What's new is that every step can return something well-formed and wrong.

## Code examples

### One type for every model

All patterns below need only one thing: an async function that takes instructions and input and returns text. So the examples run with a small fake, and later with any provider.

```python
import asyncio
import json
import re
from collections.abc import Awaitable, Callable

Ask = Callable[[str, str], Awaitable[str]]     # (instructions, input) -> answer

class FakeModel:
    """Chooses an answer by the first word of the instructions."""
    def __init__(self, **answers):
        self.answers, self.calls = answers, 0

    async def __call__(self, instructions: str, text: str) -> str:
        self.calls += 1
        await asyncio.sleep(0.01)              # pretend to be slow
        answer = self.answers[instructions.split()[0].lower()]
        return answer(text) if callable(answer) else answer
```

### Chaining with gates

A travel agency turns an email into a short offer. The first gate looks for missing facts. The second one looks for numbers that nobody gave.

```python
async def make_offer(ask: Ask, email: str) -> str:
    raw = await ask("Extract city, nights and price as JSON.", email)
    facts = json.loads(raw)                    # use structured output in real code
    missing = [k for k in ("city", "nights", "price") if not facts.get(k)]
    if missing:
        return f"STOP, ask the customer for: {', '.join(missing)}"

    text = await ask("Write a short offer from these facts only.", raw)
    allowed = {str(facts["nights"]), str(facts["price"])}
    invented = set(re.findall(r"\d+", text)) - allowed
    return f"STOP, invented: {sorted(invented)}" if invented else text

FULL = '{"city": "Porto", "nights": 4, "price": 380}'
runs = {
    "good": FakeModel(extract=FULL, write="Porto, 4 nights for 380 euros."),
    "missing": FakeModel(extract='{"city": "Porto", "nights": null}', write=""),
    "invented": FakeModel(extract=FULL, write="Porto, 4 nights, 380 euros, 20% off!"),
}
for name, model in runs.items():
    print(f"{name}: {asyncio.run(make_offer(model, 'the email'))} ({model.calls} calls)")
```

```text
good: Porto, 4 nights for 380 euros. (2 calls)
missing: STOP, ask the customer for: nights, price (1 calls)
invented: STOP, invented: ['20'] (2 calls)
```

The "missing" case stopped after one call. A gate saves money as well as mistakes.

### Sectioning: independent checks at once

Four checks on a repair quote before it goes to the customer. One of them breaks.

```python
CHECKS = {
    "price": "Price: does the total match the lines? Answer ok or a problem.",
    "tone": "Tone: is it polite? Answer ok or a problem.",
    "promise": "Promise: does it guarantee a date? Answer ok or a problem.",
    "parts": "Parts: is every part named? Answer ok or a problem.",
}

async def review(ask: Ask, quote: str) -> dict[str, str]:
    async def one(name: str, instructions: str) -> tuple[str, str]:
        try:
            async with asyncio.timeout(0.5):
                return name, await ask(instructions, quote)
        except (TimeoutError, ConnectionError):
            return name, "NOT CHECKED"
    return dict(await asyncio.gather(*(one(*c) for c in CHECKS.items())))

def broken(_):
    raise ConnectionError

model = FakeModel(**{"price:": "ok", "tone:": "ok", "parts:": broken,
                     "promise:": "problem: says 'ready on Friday for sure'"})
result = asyncio.run(review(model, "the quote"))
for name, answer in result.items():
    print(f"{name}: {answer}")
print("send" if set(result.values()) == {"ok"} else "to a person")
```

```text
price: ok
tone: ok
promise: problem: says 'ready on Friday for sure'
parts: NOT CHECKED
to a person
```

The important line is `"NOT CHECKED"`. A failed check is not a passed check.

One prompt with all four questions would be cheaper. Split it only if your tests show that a single prompt misses problems.

### Voting: choose the rule by the risk

Should a shop hide an offensive review? Suppose one call finds 80% of the bad reviews and wrongly flags 10% of the good ones. What do three calls change?

```python
from math import comb

def at_least(needed: int, votes: int, p: float) -> float:
    return sum(comb(votes, k) * p**k * (1 - p)**(votes - k)
               for k in range(needed, votes + 1))

for name, needed, votes in [("one call", 1, 1), ("any of 3", 1, 3), ("2 of 3", 2, 3)]:
    caught, false_alarm = at_least(needed, votes, 0.8), at_least(needed, votes, 0.1)
    print(f"{name}: catches {caught:.0%}, false alarms {false_alarm:.0%}")
```

```text
one call: catches 80%, false alarms 10%
any of 3: catches 99%, false alarms 27%
2 of 3: catches 90%, false alarms 3%
```

"Any" misses almost nothing, but annoys more people. "Majority" is better in both, for three times the price. The calculation assumes independent votes. Calls to the same model with the same prompt often make the **same** mistake, so the real gain is smaller. Different prompts or different models vote more independently.

### Orchestrator-workers

A library asks which books it should buy. The plan comes from a model, so code checks it like any other input.

```python
from typing import Literal
from pydantic import BaseModel

class Task(BaseModel):
    area: Literal["loans", "wishes", "losses"]     # only data we really have
    question: str

class Plan(BaseModel):
    tasks: list[Task]

async def research(ask: Ask, question: str, max_tasks: int = 4) -> str:
    plan = Plan.model_validate_json(await ask("Plan the research as JSON.", question))
    tasks = list({t.area: t for t in plan.tasks}.values())[:max_tasks]
    gate = asyncio.Semaphore(3)

    async def work(task: Task) -> str:
        async with gate:
            finding = await ask("Answer in one line with numbers.", task.model_dump_json())
            return f"{task.area}: {finding}"

    findings = await asyncio.gather(*(work(t) for t in tasks))
    return await ask("Join the findings into one answer.", "\n".join(findings))

plan = Plan(tasks=[Task(area="loans", question="Most borrowed subjects?"),
                   Task(area="wishes", question="Most requested titles?"),
                   Task(area="wishes", question="Requested titles again?")])
model = FakeModel(plan=plan.model_dump_json(), join=lambda text: text,
                  answer=lambda text: f"found for {json.loads(text)['question']}")
print(asyncio.run(research(model, "What should we buy?")), model.calls, sep="\n")
```

```text
loans: found for Most borrowed subjects?
wishes: found for Requested titles again?
4
```

Three protections are in the code, not in the prompt: the allowed areas, no second worker for the same area, and at most four tasks. A real worker would also run a database query or a search, and not answer from memory.

### Evaluator-optimiser

A school wants short notices for parents. Two criteria are checked by code, and one by a model. The loop keeps the **best** version, because the last one isn't always the best.

```python
async def write_notice(ask: Ask, facts: str, date: str, rounds: int = 3):
    best, best_problems, feedback = "", None, ""
    for attempt in range(1, rounds + 1):
        text = await ask("Draft a notice for parents.", facts + feedback)
        problems = []
        if len(text.split()) > 12:
            problems.append("more than 12 words")
        if date not in text:
            problems.append(f"the date {date} is missing")
        if not problems:                       # the judge costs money: ask it last
            verdict = await ask("Judge: is it clear? Answer ok or a reason.", text)
            problems = [] if verdict == "ok" else [verdict]
        print(attempt, problems or "good")
        if best_problems is None or len(problems) < len(best_problems):
            best, best_problems = text, problems
        if not problems:
            break
        feedback = f"\nLast version: {text}\nProblems: {'; '.join(problems)}"
    return best, best_problems

drafts = iter(["We are happy to tell all of our dear parents that a school trip is planned.",
               "Trip on 14 May. Bring the thing.", "Trip on 14 May. Bring lunch."])
model = FakeModel(draft=lambda _: next(drafts), **{
    "judge:": lambda text: "say what to bring" if "thing" in text else "ok"})
print(asyncio.run(write_notice(model, "Trip, 14 May, lunch", "14 May")))
```

```text
1 ['more than 12 words', 'the date 14 May is missing']
2 ['say what to bring']
3 good
('Trip on 14 May. Bring lunch.', [])
```

The function returns the open problems together with the text. If the limit is reached, the caller can send the notice to a person instead of pretending that it's fine.

### The same patterns with a real model

Only `ask` changes. With Gemini:

```python
import asyncio
from google import genai

client = genai.Client()

async def ask(instructions: str, text: str) -> str:
    response = await client.aio.interactions.create(
        model="gemini-helium", system_instruction=instructions, input=text)
    if response.status != "completed":
        raise RuntimeError(f"stopped early: {response.status}")
    return response.output_text

print(asyncio.run(ask("Judge: is it clear? Answer ok or a reason.", "Trip on 14 May.")))
```

| | Async client | Call |
| --- | --- | --- |
| OpenAI | `AsyncOpenAI()` | `responses.create(instructions=, input=)` |
| Claude | `AsyncAnthropic()` | `messages.create(system=, messages=, max_tokens=)` |

Use structured output for plans and verdicts, and add a retry policy in this one place. The patterns stay as they are.

## Pitfalls and interview traps

> [!TRAP]
> **Patterns as decoration.** Five calls where one good prompt is enough: more cost, more delay, more bugs. Always say which measured problem the extra call solves.

> [!TRAP]
> **Lost branches.** `gather(return_exceptions=True)` and then a filter for the good results. The report looks complete, but the check for allergies never ran. Missing parts must be visible in the output.

> [!TRAP]
> **An endless critic.** A model that is asked for problems will nearly always find one. Without a limit and exact criteria, the loop never ends, and the text gets longer and more careful, not better.

> [!WARNING]
> Untrusted text travels through the chain. An instruction hidden in an email can survive the summary step and reach the step that has tools. Keep tools away from steps that read outside text, and pass on typed fields instead of free text.

> [!SENIOR]
> In parallel work, the slowest branch decides. If each branch is slow in 5% of its calls, then with six branches about 26% of the requests are slow. So set a timeout per branch, decide which branches are optional, and watch the 95th percentile, not the mean.

## Interview questions

### Q1. Which workflow patterns do you know?

Five. Prompt chaining: fixed steps with checks between them. Routing: classify first, then run a specialised path. Parallelisation: either split a job into independent parts, or run the same job several times and vote. Orchestrator-workers: a model makes the task list at run time, and workers do the tasks. Evaluator-optimiser: one call writes, another criticises, and it repeats up to a limit.

In all five, my code keeps control of the flow. That's the difference from an agent, where the model picks each next step.

I'd add that I start with a single call. A pattern is a repair for a problem that I've measured, and each one has its own way to fail.

### Q2. When do you split one prompt into a chain?

When the prompt has separate stages, and I can see in the failures that they disturb each other. For example, one prompt extracts data, applies rules and writes a friendly letter. If the letter is good but the data is often wrong, I split extraction out.

I gain three things: each step can be tested alone, I can put a check between them, and I can use a small model for the easy step.

The price is waiting time and lost context, because step two sees only what step one passed on. So I don't split work that needs the whole picture at once. And if a newer model does it well in one call, I join the steps again.

### Q3. What belongs in a gate between two steps?

First the form: does it parse, are all fields there? Structured output handles most of that. Then the facts that code can verify: the customer exists, the date is in the future, the total equals the sum, every number in the text is in the source data.

After a failure, there are three options. Retry the step with the exact error, stop and ask the user, or hand over to a person. I decide this for each gate, because silently continuing is the worst option.

I use a model as a gate only if code can't decide, for example "is this polite?". Such a gate makes mistakes too, so I measure it like any other classifier.

### Q4. Sectioning or voting: what is the difference?

Sectioning gives **different** jobs to each call: one checks the price, one the tone, one the legal promises. I use it for speed and because a narrow task gets the model's full attention.

Voting gives the **same** job to several calls and combines the answers. I use it when one answer isn't certain enough, and the decision matters.

For voting, the rule is a business decision. For safety I use "any vote raises a flag", which catches more and has more false alarms. For an expensive action I want a majority or even all votes. And I say honestly that votes from the same model aren't independent, so three calls help less than the simple formula promises.

### Q5. How is orchestrator-workers different from an agent?

In orchestrator-workers, the model plans **once**. It returns a list, my code checks it, workers run, and a last call joins the results. The number of phases is fixed, so I know the maximum cost.

An agent plans again after each result. It can go deeper, change direction or run many more steps.

So the pattern sits between a fixed workflow and an agent, and it's a good first choice for research-like tasks. If I see that the first plan is often wrong because important facts appear only during the work, I allow one round of replanning. If one round isn't enough, it's time for a real agent loop with limits.

### Q6. When does an evaluator-optimiser loop help, and when not?

It helps if two things are true. A person could say clearly what is wrong with a draft, and the writer gets better with that feedback. Translation with a term list is a good example, or code that must pass tests.

It doesn't help if the judge has no better information than the writer. "Is this fact correct?" asked to the same model, without a source, mostly gives confidence, not truth. Then I need a search or a database, not a second opinion.

In practice most of the gain comes in the first one or two rounds. So I limit it to two or three, keep the best version, and log how often each round really improved the result. If round three never helps, I remove it.

### Q7. What is wrong with this code?

```python
async def check_all(ask, text):
    results = await asyncio.gather(
        *(ask(c, text) for c in CHECKS.values()), return_exceptions=True)
    good = [r for r in results if not isinstance(r, Exception)]
    return all(r == "ok" for r in good)
```

If a check fails with an error, it's thrown away. With three timeouts and one "ok", the function returns `True`. Even worse, if **all** checks fail, `all([])` is `True` as well. So the text is approved exactly when the provider is down.

There's no timeout per check, no limit on parallel calls, and no log that tells me which check failed. `r == "ok"` is also fragile, because a model may answer "OK."

I'd return a result per check with three states: ok, problem and not checked. Only "all ok" passes. The verdict comes as structured output with an enum. And I'd write one test in which every call raises an error.

### Q8. Your workflow takes 18 seconds. How do you make it faster?

I draw the steps with their times and look for the **critical path**: the longest chain of steps that wait for each other. Only changes on that path help.

Then I ask which waits are real. If step three doesn't use the result of step two, they can run together. Some steps can move after the answer: logging, a summary, a quality check that only informs us. Small steps can use a smaller model or lower effort, and two tiny steps can often be one call.

For the user, I stream the last step and show progress before. And I look at slow outliers: with many parallel branches, one of them is slow quite often, so I set a timeout and mark a missing optional part.

### Q9. How do you test a workflow?

On three levels. First, the code between the calls: gates, routing, merging, limits. I pass in a fake model that returns fixed answers, also bad ones: broken JSON, an unknown label, an exception. These are normal fast unit tests, and they find most of the bugs.

Second, each step alone with a real model on its own small set of examples: extraction has field accuracy, the router has a confusion matrix. So I know which step to improve.

Third, the whole chain on real cases, judged by the final result. This is needed because good steps can still combine badly. When the total gets worse and no single step did, the interface between two steps is usually the cause.

### Q10. How do you handle a failure in step four of six?

I save the result of each step with a run id. Then a retry starts at step four and doesn't pay again for the first three. For short flows, a row with a JSONB column per step is enough. For long ones I'd use a workflow engine.

The kind of failure matters. A timeout gets a retry with a pause. A bad result gets one more try with the error message. A refused request or missing data goes to a person or back to the user.

Steps with side effects need an idempotency key, because "retry step four" must not send a second email. I put these steps at the end, after all checks, so that most failures happen before anything was done.

### Q11. Would you combine patterns? Give an example.

Yes, real systems nearly always do. Take the inbox of a clinic's front desk. A router separates appointment, invoice and medical question. Medical questions go straight to a person.

The invoice path is a chain: extract the number, load the invoice, write the answer. The appointment path has a gate that checks free slots in the database. Before sending, two checks run in parallel: no medical advice, and the right language.

I'd build one path first, end to end, with a person approving. Then the router, then the checks that real mistakes ask for. If you build all patterns at once, you can't tell which one helps.

### Q12. A colleague wants five specialist prompts instead of one. How do you decide?

By an experiment, not by taste. We take 50 real cases and compare one good prompt with the five specialists on the same model: quality, cost, time and how each fails.

A fair test means that both sides get the same care. Often the "single prompt" loses only because nobody has worked on it for weeks.

I also count what the numbers don't show: five prompts to maintain, five places for each policy change, and a merge step that must solve conflicts. If the specialists win by a little, I'd stay with one. If they win clearly on one type of case, I'd split only this type out.

## Problem solving

### Problem 1: Choose the patterns

A travel agency gets 400 emails a day in three languages. Staff want a ready draft for each one. Some emails are complaints, some ask for changes, some are advertising. Drafts with wrong prices have caused trouble. Design the workflow, and say what you would not build.

#### Solution

```text
1. Route (small model): change request, complaint, question, advertising, unclear
     advertising -> archive     unclear -> person, no draft
2. Extract (change request): booking number, wish, date   -> typed fields
     gate: booking exists and belongs to the sender?  no -> person
3. Code: load the booking, calculate the new price
4. Write the draft in the customer's language, from the fields only
     gate: every number and date in the draft is in the data
5. Person reads, edits, sends.  Save the edit as a test case.
```

The price is calculated by code and never by the model, so the known problem disappears at its root. The gate in step 4 catches the rest.

**Not built:** no translation step, because current models write in the customer's language directly. No critic loop, because a person reads each draft anyway. No agent, because the paths are known. For complaints, the decision about money stays with staff.

What I'd measure: the share of drafts sent without a change, per type. It tells me which path to improve next.

### Problem 2: Where does the time go?

A workflow has these steps: extract (2 s), then four parallel checks (1, 1.5, 2 and 5 s), then write (3 s). How long does the user wait? What do you change first? And if each check is slow in 5% of its calls, how often does a request meet at least one slow check?

#### Solution

```python
extract, checks, write = 2.0, [1.0, 1.5, 2.0, 5.0], 3.0
print("one by one:", extract + sum(checks) + write)
print("parallel:", extract + max(checks) + write)
print("without the slow check:", extract + max(checks[:3]) + write)
for branches in (1, 4, 10):
    print(f"{branches} branches: {1 - 0.95**branches:.0%} meet a slow one")
```

```text
one by one: 14.5
parallel: 10.0
without the slow check: 7.0
1 branches: 5% meet a slow one
4 branches: 19% meet a slow one
10 branches: 40% meet a slow one
```

Parallel work cut the time from 14.5 to 10 seconds. More parallel branches won't help now, because the 5 second check is on the critical path. So look at this one check first: a smaller model, a shorter input, or code instead of a model. If it's only informative, run it after the answer.

You could also start writing at the same time as the checks and throw the text away if a check fails. Here that saves 3 seconds and wastes money on the failed cases. It's a good trade if most texts pass.

The last lines show why wide fan-outs feel unreliable: with ten branches, two of five requests meet a slow one, although each branch looks fine in its own statistics.

## Recap

- Start with one good call. Add a pattern only for a problem you have measured.
- Chaining: typed data between the steps, and a gate that can stop.
- Routing: separate paths, with an exit for wrong and unknown inputs.
- Sectioning is for speed and focus, voting is for certainty. Votes of one model are not independent.
- Orchestrator-workers: a model makes the list, and code checks and limits it.
- Evaluator-optimiser: exact criteria, code checks first, two or three rounds, keep the best version.
- A failed branch is "not checked", never "ok".
- The critical path sets the waiting time, and the slowest branch decides in parallel work.
