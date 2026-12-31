---
title: Planning, Reflection and Agent Patterns
summary: "ReAct, plan-and-execute, reflection with real feedback, task lists and code-writing agents: what each pattern buys, what it costs, and which ones modern models already do."
level: advanced
tags: [ai, agents, planning, reflection, react, sandbox]
checked: 2026-12-23
---

## Overview

An agent is a model that uses tools in a loop until a task is done. The simple loop is enough for many tasks. For longer ones, people added patterns on top: make a plan first, check your own work, write a task list, write code.

You know them from daily life. A teacher who organises a school trip doesn't just start phoning. They write down the steps, see which ones can happen at the same time, and change the plan when the bus company says no. Before the letter goes to the parents, somebody checks the numbers against the invoice.

Interviewers ask about this topic for two reasons. The names (ReAct, plan-and-execute, reflection) are common vocabulary. And they want to hear whether you can say **when a pattern isn't worth it**, because each one adds calls, cost and waiting time.

The most useful idea in this topic is short: a check helps when it brings **new information**. A failing test does. A model that reads its own answer again mostly doesn't.

## How it works under the hood

### ReAct: think, act, look

**ReAct** is short for "reasoning and acting", from a paper of 2022. The model writes a thought, chooses an action, sees the result, and thinks again. Then, it was all plain text:

```text
Thought: I need the opening hours of the museum first.
Action: search_museum("Science Museum, Friday")
Observation: Open 10:00 to 17:00. Groups must book.
Thought: Groups must book, so I check free places.
Action: free_places("Science Museum", "2027-03-12", 28)
```

The application had to find the `Action:` line with a text pattern, which broke often.

Today's tool calling is the descendant of this idea. The action is a structured tool call, the observation is a tool result, and the thought happens in the model's own reasoning. So when someone asks "do you use ReAct?", the honest answer is: yes, every tool loop is one, but nobody should parse `Action:` lines any more.

### Plan-and-execute: decide first, then do

In a plain loop, the model decides one step at a time. In **plan-and-execute**, one call writes the complete plan, code runs the steps, and a last call writes the answer.

```mermaid
flowchart TD
  A["Goal"] --> B["Planner model writes steps"]
  B --> C["Code checks the plan"]
  C --> D["Run steps, in parallel where possible"]
  D --> E{"Did a step fail?"}
  E -->|yes| F["Replan with the results so far"]
  F --> C
  E -->|no| G["Write the answer"]
```

The gains are practical:

- Independent steps run at the same time.
- A small, cheap model or plain code can do the single steps.
- You can show the plan to the user, or check it, **before** anything happens.

The price: the plan is a guess, made before the first result is known. When every step depends on what the last one found, a plan is out of date after one step. Searching for the cause of a bug is such a task.

| | Plain loop | Plan-and-execute |
| --- | --- | --- |
| Next step | Chosen after each result | Known before the start |
| Parallel work | Only inside one turn | Wherever steps are independent |
| Surprises | Handled naturally | Need a new plan |
| Good for | Exploring, support, debugging | Reports, bookings, data collection |

### Why the loop costs more than you expect

Each turn of a loop sends the whole history again. So input grows with every step. A plan avoids that, because each step gets only what it needs.

```python
BASE, PER_STEP, STEPS = 2_000, 700, 8      # instructions, one tool result, steps

loop = sum(BASE + PER_STEP * done for done in range(STEPS + 1))
planner = BASE
executors = STEPS * 600                    # a short prompt for each step
answer = BASE + STEPS * 150                # only short results
print(loop, planner + executors + answer)  # -> 43200 10000
```

That is about four times fewer input tokens. In money the gap is smaller, because prompt caching makes the loop's repeated part cheap, and each new plan costs extra.

### Reflection: check, then improve

**Reflection** means that a draft is checked and then improved with the result of the check. What does the checking decides everything:

| Feedback comes from | Example | Value |
| --- | --- | --- |
| The world | Test fails, query returns an error | High: new facts |
| A rule in code | "Total isn't the sum of the lines" | High: exact |
| Another model with a clear checklist | "Is each date in the source?" | Medium |
| The same model, "please check" | "Looks good!" | Low, sometimes negative |

A paper of 2023 tested the last row. Models struggled to correct their reasoning without outside feedback, and sometimes changed right answers into wrong ones. Newer models are better, but the logic stays: the critic has the same knowledge and the same blind spots as the writer.

So build the check first. If you can't name anything that could **prove the draft wrong**, a reflection step is decoration.

### Task lists

For work with many steps, agents often keep a **task list**: a small tool that the model calls to write down items and tick them off. It looks trivial, but it helps in three ways. The goal stays visible late in a long run, the user sees progress, and after a restart or a shortened history the list is still there.

### Agents that write code

A normal agent asks for one tool at a time, and each result goes through the model. A **code-writing agent** writes a small program that calls several tools, loops over the results and returns only the end result.

Take a delivery company: "Which of our 300 open parcels are late?" With normal tool calls, 300 results travel through the context. With code, a loop filters them, and the model reads five lines. One published example went from 150,000 to 2,000 tokens. That was one selected case: on complex research tasks, the reported saving was 37%.

The cost is safety: now you run code that nobody reviewed. It needs a **sandbox**, a closed environment where the code can't reach your files, secrets or network.

### What modern models already do

Many patterns were invented to repair weak models. Current reasoning models plan and check inside their hidden thinking. Test what still helps:

| Pattern | December 2026 |
| --- | --- |
| "Think step by step", text ReAct | Built in: reasoning and tool calling |
| Self-critique in a second call | Rarely pays without new information |
| Tree search: explore several branches, score them, go back | Hard puzzles where a program can score a branch; expensive |
| Explicit plan as data | Still useful: approval, parallel work, audit |
| Feedback from tests and rules | Still the best thing you can add |

> [!NOTE]
> **Coming from mobile or backend:** a plan with dependencies is a build graph, like tasks in Gradle: steps with inputs, run in parallel when possible. Reflection with real feedback is your compiler and test run. Nobody improves an app by asking the developer "are you sure?".

## Code examples

### A plan is data, so check it

The planner returns this schema through structured output. The rule "a step may only need earlier steps" is simple and makes circles impossible.

```python
import asyncio
from typing import Literal
from pydantic import BaseModel, Field, ValidationError, model_validator

class Step(BaseModel):
    id: str
    tool: Literal["bus_price", "museum_price", "park_price", "total"]
    needs: list[str] = Field(default=[], description="ids of earlier steps")

class Plan(BaseModel):
    steps: list[Step] = Field(min_length=1, max_length=8)

    @model_validator(mode="after")
    def in_order(self) -> "Plan":
        seen: set[str] = set()
        for step in self.steps:
            if step.id in seen:
                raise ValueError(f"id {step.id} is used twice")
            if missing := set(step.needs) - seen:
                raise ValueError(f"{step.id} needs unknown steps: {sorted(missing)}")
            seen.add(step.id)
        return self

try:
    Plan(steps=[Step(id="sum", tool="total", needs=["bus"])])
except ValidationError as error:
    print(error.errors()[0]["msg"])
    # -> Value error, sum needs unknown steps: ['bus']
```

The message is written for the model. You can send it back and ask for a corrected plan.

### Run the steps in waves

All steps whose needs are ready run together. Finished results are kept, also when a neighbour fails.

```python
class StepFailed(Exception):
    pass

async def execute(plan: Plan, tools: dict, done: dict) -> dict:
    while todo := [s for s in plan.steps if s.id not in done]:
        ready = [s for s in todo if set(s.needs) <= done.keys()]
        print("running", [s.id for s in ready])
        results = await asyncio.gather(
            *(tools[s.tool]([done[n] for n in s.needs]) for s in ready),
            return_exceptions=True,
        )
        problems = []
        for step, result in zip(ready, results):
            if isinstance(result, Exception):
                problems.append(f"{step.id}: {result}")
            else:
                done[step.id] = result
        if problems:
            raise StepFailed("; ".join(problems))
    return done
```

### Replan, with a limit

The planner here is a small fake with two prepared plans. A real one would be a model call with the goal, the finished results and the problem.

```python
async def bus_price(_): return 340
async def park_price(_): return 60
async def total(parts): return sum(parts)
async def museum_price(_): raise RuntimeError("closed for groups in March")

TOOLS = {f.__name__: f for f in (bus_price, park_price, museum_price, total)}
PLANS = iter([
    Plan(steps=[Step(id="bus", tool="bus_price"),
                Step(id="museum", tool="museum_price"),
                Step(id="sum", tool="total", needs=["bus", "museum"])]),
    Plan(steps=[Step(id="bus", tool="bus_price"),
                Step(id="park", tool="park_price"),
                Step(id="sum", tool="total", needs=["bus", "park"])]),
])

async def run_goal(goal: str, planner, max_plans: int = 3) -> dict:
    done, problem = {}, None
    for _ in range(max_plans):
        plan = planner(goal, done, problem)
        try:
            return await execute(plan, TOOLS, done)
        except StepFailed as error:
            problem = str(error)
            print("replanning because", problem)
    raise RuntimeError(f"No working plan after {max_plans} tries: {problem}")

print(asyncio.run(run_goal("Price for a class trip", lambda *_: next(PLANS))))
```

```text
running ['bus', 'museum']
replanning because museum: closed for groups in March
running ['park']
running ['sum']
{'bus': 340, 'park': 60, 'sum': 400}
```

The bus price wasn't asked for twice, because its result was kept. For that, the planner must reuse the id `bus` for the same work, so tell it so in the prompt. If the arguments change, the id must change too.

### Run generated code in a separate process

For reflection with real feedback we need something that runs the code. This runner (for Linux) has a time limit, a memory limit, no environment variables and an empty folder:

```python
import resource, subprocess, sys, tempfile

def limits():
    resource.setrlimit(resource.RLIMIT_CPU, (2, 2))                  # seconds
    resource.setrlimit(resource.RLIMIT_AS, (512 * 2**20,) * 2)       # memory

def run_code(code: str, timeout: float = 5) -> tuple[bool, str]:
    with tempfile.TemporaryDirectory() as folder:
        try:
            p = subprocess.run([sys.executable, "-I", "-c", code], cwd=folder, env={},
                               capture_output=True, text=True, timeout=timeout,
                               preexec_fn=limits)
        except subprocess.TimeoutExpired:
            return False, "Stopped: took too long"
    lines = (p.stdout + p.stderr).strip().splitlines()
    return p.returncode == 0, lines[-1][:300] if lines else ""

print(run_code("print(6 * 7)"))        # -> (True, '42')
print(run_code("while True: pass")[0]) # -> False
```

> [!WARNING]
> This protects against **accidents**, not against hostile code. The process can still read your disk and use the network. For code influenced by strangers, use a hosted sandbox, or a container or small virtual machine without network and secrets.

If you run your own container, start with everything closed:

```bash
docker run --rm --network none --read-only --tmpfs /tmp:size=64m \
  --memory 256m --cpus 1 --pids-limit 64 --user 10001:10001 \
  --cap-drop ALL --security-opt no-new-privileges \
  python:3.13-slim timeout 10 python -I -c "$CODE"
```

### Reflection with real feedback

A library wants a function for late fees. The tests are the critic. The fake model makes a typical mistake first and repairs it when it sees the error.

```python
TASK = "Write late_fee(days): first 2 days free, then 0.20 per day, at most 5.00."
TESTS = """
for days, want in [(1, 0), (5, 0.6), (40, 5.0)]:
    got = round(late_fee(days), 2)
    assert got == want, f"{days} days: got {got}, expected {want}"
"""
DRAFT = "def late_fee(days):\n    return max(0, days - 2) * 0.20"
FIXED = "def late_fee(days):\n    return min(5.0, max(0, days - 2) * 0.20)"

def fake_model(prompt: str) -> str:
    return FIXED if "40 days" in prompt else DRAFT

def write_until_green(model, task: str, tests: str, tries: int = 3) -> str | None:
    prompt, seen = task, set()
    for attempt in range(1, tries + 1):
        code = model(prompt)
        ok, output = run_code(code + "\n" + tests)
        print(attempt, "passed" if ok else output)
        if ok:
            return code
        if output in seen:               # same error twice: no progress
            return None
        seen.add(output)
        prompt = f"{task}\n\nYour code:\n{code}\n\nIt failed:\n{output}\nFix the cause."
    return None

write_until_green(fake_model, TASK, TESTS)
```

```text
1 AssertionError: 40 days: got 7.6, expected 5.0
2 passed
```

Three details make this loop good. The feedback is concrete. The prompt contains the task again, so the model doesn't only patch the symptom. And it stops when it makes no progress.

### A task list tool

```python
from typing import Literal
from pydantic import BaseModel

class Item(BaseModel):
    text: str
    status: Literal["open", "doing", "done"] = "open"

MARK = {"open": "[ ]", "doing": "[>]", "done": "[x]"}

def write_tasks(items: list[Item]) -> str:
    """Replace the whole task list. Exactly one item is 'doing' until all are done."""
    active = sum(i.status == "doing" for i in items)
    finished = all(i.status == "done" for i in items)
    if active != (0 if finished else 1):
        return f"Error: {active} items are 'doing'. Mark exactly one."
    return "\n".join(f"{MARK[i.status]} {i.text}" for i in items)

print(write_tasks([Item(text="Compare bus offers", status="done"),
                   Item(text="Write letter to parents", status="doing"),
                   Item(text="Collect allergies")]))
```

```text
[x] Compare bus offers
[>] Write letter to parents
[ ] Collect allergies
```

Replacing the whole list is simpler than "add" and "tick" tools: there are no ids to mix up. Save the list in your run state, and add it near the end of the context when old history is shortened.

### Hosted sandboxes

The large providers can run code for you, so you don't build a sandbox. With OpenAI it is one tool entry:

```python
from openai import OpenAI

client = OpenAI()
response = client.responses.create(
    model="gpt-6-luna",
    input="Mean and median of 12, 15, 11, 90, 14? Use Python.",
    tools=[{"type": "code_interpreter", "container": {"type": "auto"}}],
)
print(response.output_text)
```

| Provider (December 2026) | Tool | Billing |
| --- | --- | --- |
| OpenAI | `code_interpreter` | Per container session |
| Claude | `code_execution` (dated type name) | Container hours, with a free amount |
| Gemini | `code_execution` | As tokens |

## Pitfalls and interview traps

> [!TRAP]
> **A critic without evidence.** "Rate your answer from 1 to 10 and improve it until 9" gives you more calls, longer texts and a score that means nothing. Give the critic a test, a rule or the source document.

> [!TRAP]
> **`exec()` with a cleaned list of built-ins.** This isn't a sandbox. Python has many ways back to the full language from an ordinary object. Isolation must come from outside the interpreter: process, container, virtual machine.

> [!TRAP]
> **The plan as a promise.** Following an old plan after a step failed or returned something surprising gives confident nonsense. Check after each wave, and limit the number of new plans.

> [!TRAP]
> **Side effects inside a retry loop.** If one try sends an email, three tries send three. Reflect on drafts, and do the real action once, after the loop.

> [!SENIOR]
> Add one pattern at a time, and keep the plain loop as a baseline. A useful table for the team has three columns per version: success rate, cost per solved task, p95 time. Remove a pattern when it doesn't earn its row, and test again with each new model, because what helped last year may only cost money today.

## Interview questions

### Q1. What is ReAct, and does it still matter?

It's the pattern where a model alternates between reasoning and acting: think, call a tool, read the result, think again. The paper from 2022 showed that the two together work better than each alone, because the reasoning is corrected by real results.

In the original form everything was text, and the application searched for lines like "Action:". Today this is built into tool calling. The model returns a structured call and I return a structured result.

So the idea matters, the format doesn't. If I find a ReAct prompt with a text parser in a code base, I'd replace it with native tool calls. That removes a whole class of parsing errors.

### Q2. When do you use plan-and-execute, and when a plain loop?

I ask whether the steps can be known at the start. For "compare three hotels and write a summary" they can, so a plan lets me run the searches in parallel, use a small model for each and show the plan to the user first.

For "find out why this order is stuck" they can't. Each result decides the next step, so a loop is more natural.

If the steps are the same every time, I use neither. Then it's a fixed workflow, and I write it in code.

A mix is common: a loop where the model writes a short task list first. I get some direction without being bound to a wrong plan.

### Q3. A step in the middle of a plan fails. What happens?

First I ask if it's a technical failure. A timeout on a read gets a normal retry in code, without any model.

If the step really can't work, for example the museum is closed, I keep the finished results and call the planner again with the goal, the results so far and the problem. The new plan goes through the same checks. I allow two or three plans, then I stop and tell the user what's missing.

I also think about side effects. If a step has already booked something, the new plan must know that, or cancel it with a proper compensation step. That's why I put bookings at the end, after everything uncertain is settled.

### Q4. What is reflection, and when does it work?

A draft is checked, and the result of the check goes back to the model for a better draft. It works when the check knows something that the writer didn't: a compiler error, a failed test, a rule in code, a database that rejects the query.

It works a little with a second model that has a clear checklist and the source text. It works badly when the same model is simply asked to look again.

In practice I give it two or three rounds, stop when the same error returns, and keep the best version, not the last one. A later draft can be worse. And I measure if the loop raises the success rate, because it at least doubles the calls.

### Q5. Why isn't "Are you sure? Check your answer" a good strategy?

Because nothing new enters the conversation. The model has the same knowledge as before, so an error that it couldn't see the first time is mostly still invisible.

There is a second problem. The question itself sounds like doubt, and models tend to agree with people. So some correct answers get changed into wrong ones. Research from 2023 measured exactly this for reasoning tasks.

If I need more certainty, I change the information: let code calculate the sum, look up the quote in the document, or ask a different question whose answer must match. If nothing can check the answer, I say so in the interface and let a person decide.

### Q6. What is wrong with this design?

```python
answer = model("Write the medication information for the patient: " + question)
for _ in range(10):
    review = model("Score this text from 1 to 10 for correctness: " + answer)
    if int(review) >= 9:
        break
    answer = model("Improve this text: " + answer)
send_to_patient(answer)
```

The reviewer has no source, so "correctness" is a guess with a number on it. The clinic's documents never appear. The improving call doesn't even get the question or the reason for the low score, so the text can drift away from the topic.

After ten rounds the last text is sent, even if it never reached 9. `int(review)` crashes on "8/10". The cost is up to 21 calls. And a medical text goes to a patient without a person or a fallback.

I'd fetch the approved text first, answer only from it, check in code that each dose appears in the source, and send unclear cases to staff.

### Q7. When would you let an agent write code and not call tools one by one?

When there are many calls or large results that the model doesn't need to read. Filtering 300 parcels, joining two lists, calculating statistics: code does this exactly and cheaply, and only the short result comes back into the context.

For two or three simple calls it isn't worth it. Normal tools are easier to log, to authorise and to confirm.

The condition is a sandbox. Tools called from the code still go through my executor with the user's rights, so the code can do nothing that a normal tool call couldn't. And actions with side effects stay outside: the code prepares the list, and the user confirms it.

### Q8. How do you run model-written code safely?

I assume that the code is hostile, because a document that the model read may have influenced it. So the isolation comes from outside: a container or a small virtual machine per run, created fresh and deleted afterwards.

It gets no network, or only a short list of allowed hosts. No secrets, no environment variables, no Docker socket. A read-only file system with a small temporary folder, a normal user without rights, and limits for time, memory, processes and output size.

For a small product I'd use the provider's hosted code tool or a sandbox service, since keeping this secure is a job of its own. `exec()` in my API process is never acceptable: one line could read the database password.

### Q9. What does a task list give an agent?

It keeps a long run on course. After thirty tool results, the original request is far up in the context, and the model gets lost in details. A short list near the end reminds it what's done and what's left.

It's also good for people. I can show it as progress in the app, which is much better than a spinner for two minutes. And it helps when the history is compacted: the list lives in my run state, so it survives.

For a task with three steps it's a waste of calls. And I don't trust the ticks: "done" in the list is a claim by the model. The end check looks at the real result.

### Q10. Reasoning models plan internally. Do you still need an explicit plan?

Not to make the model smarter. For that, I first try a higher effort level and no planner, and often it's enough.

I still want a plan as **data** when something outside the model needs it: the user should approve it before money is spent, code should run steps in parallel, a cheap model should do the steps, or an auditor wants to see what was intended.

Hidden thinking gives me none of that. I can't check it, change it or continue from the middle after a crash. So the question isn't "can the model plan?", it's "who else has to read the plan?".

### Q11. An agent that fixes bugs now passes all tests, but customers report new errors. What happened?

Probably it optimised for the tests and not for the behaviour. Typical signs are special cases for test inputs, changed or skipped tests, or an exception that is swallowed.

I'd look at the last changes and sort them by cause. Then I close the holes: the agent can't edit the test files, a hidden set of tests runs only at the end, and a check fails when the number of tests goes down. The prompt says what the code should do for real users, not only "make the tests green".

Merging stays with a person, at least for risky areas. The general lesson for clients: feedback loops make a system good at exactly what you measure, so the measure needs as much care as the agent.

### Q12. A colleague added a planner and a critic. Quality is up 1 point and answers take 70 seconds, not 20. What do you do?

I check if the point is real. On 100 test cases, one more solved case is noise. So I run both versions several times on the same cases and compare them case by case.

Then I test the parts alone: planner only, critic only, and the plain loop with higher effort. Usually one part does the work. If it's the critic, maybe a rule in code can find the same mistakes in a millisecond.

Finally I look at it as a product decision. For a nightly report, 70 seconds are fine. For a chat, many users are gone. If the extra quality matters only for difficult cases, I send only those through the long path. And I'd say it kindly: the experiment was useful, because now we have numbers.

## Problem solving

### Problem 1: Choose the pattern

Pick the simplest pattern for each task and name the check:

1. A travel agency wants a day plan for a city: museums, restaurants, distances.
2. A shop owner asks questions about sales in plain English, and the answer comes from a database.
3. A school sorts 2,000 emails into five folders.
4. A support engineer asks why one parcel is stuck.

#### Solution

| Task | Pattern | Check |
| --- | --- | --- |
| 1 | Plan-and-execute, parallel lookups | Code: opening hours, travel time between stops |
| 2 | Write SQL, run it, repair on error | Database error, read-only user, row limit |
| 3 | No agent: one classification call per email | Accuracy on a labelled sample |
| 4 | Plain tool loop with a step limit | The final cause must quote a log entry |

For task 2, an SQL error is perfect feedback: exact and free. But a query that runs can still answer the wrong question. So show the user how the question was understood ("Sales in November, without returns").

Task 3 is the trap. It sounds like much work, but each email is one small, independent decision. A loop would only make it slower and harder to test.

## Recap

- ReAct means think, act, look. Native tool calling is its modern form, so don't parse action text.
- Plan-and-execute fits when steps are known early. It gives parallel work, cheap steps and a plan that people can approve.
- Treat the plan as data: validate it, keep finished results, replan with a limit.
- Reflection works with new information: tests, rules, errors, sources. Self-critique alone is weak and can make answers worse.
- Stop when the same error returns, and do side effects once, after the loop.
- Code-writing agents save context when results are large. The price is a real sandbox, outside the interpreter.
- Task lists keep long runs on course and show progress. A tick is a claim, not proof.
- Reasoning models have absorbed much of this. Keep a pattern only when your own numbers show a gain.
