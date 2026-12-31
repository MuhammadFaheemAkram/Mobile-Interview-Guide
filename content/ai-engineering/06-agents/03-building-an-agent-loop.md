---
title: Building an Agent Loop from Scratch
summary: "A complete small agent in plain Python, built in steps with a scripted fake model: tools, limits for steps, time and money, errors, stuck detection, tracing, then a real SDK."
level: advanced
tags: [ai, agents, tools, python, testing]
checked: 2026-12-23
---

## Overview

"Write a small agent without a framework," says the interviewer. Ten minutes later the candidate has a loop that works:

```python
while True:
    reply = model(history)
    if not reply.calls:
        return reply.text
    history += [reply, *run_tools(reply.calls)]
```

Then the interviewer changes one thing: the school's timetable tool now returns an empty list for every question. "When does this function return?" The candidate says: "When the model gives up." So the model decides how long you pay. The next question is about line 3. A reply that was cut off in the middle of a sentence has no calls either, and half an answer goes out as a finished one.

An **agent loop** is the program that lets a language model work step by step. The model asks for a **tool** (one of your functions), your code runs it and adds the result to the history, and the model decides again. A school secretary works like this when a teacher is ill: look up the lessons, see who is free, and ask the head if nobody is.

The Tool Calling Fundamentals topic shows the basic loop in about 25 lines. This topic adds everything around it: what if the model never stops, a tool hangs, the same call comes back ten times, or the bill grows?

Writing this loop is a popular interview task, because it's short and shows quickly who has run an agent for real. The happy path is easy. The points are in the **ways to stop**.

## How it works under the hood

### One turn of the loop

```mermaid
flowchart TD
  A["Task"] --> B{"Budget left?"}
  B -->|no| F["Last call without tools"]
  B -->|yes| C["Call the model"]
  C -->|answer| G["Done"]
  C -->|tool calls| D["Run tools, add results"]
  D --> E{"Going in circles?"}
  E -->|no| B
  E -->|yes| F
```

The model is only one box. The rest is ordinary code, and you can test all of it without a model.

Here is one whole run, from the task to the answer:

```play
agent-loop
```

### Six ways a run can end

| Status | Meaning | What the app does |
| --- | --- | --- |
| `done` | The model gave an answer | Show it |
| `limit` | Steps, time or money used up | Show a partial answer, say so |
| `stuck` | Same call, same result, again | Partial answer or a person |
| `cut_off` | The output was too long and ended early | Don't run any call in it |
| `refused` | The model declined | Clear message or a person |
| `timeout` | The model call itself hung | Offer to try again |

A loop that returns only a string hides these differences. Then the app shows a half-finished answer as if it were complete. So the function returns a **status** beside the text.

### Three limits, because each one misses something

- **Steps** stop an endless conversation. But 10 steps can be cheap or very expensive.
- **Time** protects the user, who is waiting. But a fast loop can spend a lot in 30 seconds.
- **Money** protects you. But it says nothing about a tool that hangs.

Check them **before** each model call. A check after the call notices the problem when the money is gone.

### Going in circles

A model that gets an unhelpful result sometimes asks the same thing again. The step limit would stop it in the end, but you pay for all the steps until then.

The simple detector counts equal pairs of **call and result**. The result belongs in the pair, because the same question with a new answer is progress. On the second time, add a hint to the result: "You already asked this." Often that's enough. On the third time, stop.

### What goes into the history

The history is the agent's whole memory. Two rules:

1. The model's reply goes back **unchanged**, with all its parts. Providers put more into it than text: ids and hidden thinking that the next call needs. So the loop keeps the raw reply and doesn't rebuild it.
2. Each call gets exactly one result, also when it failed.

The history grows with every step, and so does the price of the next call. How to shorten it is covered in the Context Engineering topic.

> [!NOTE]
> **Coming from mobile or backend:** this is a unidirectional loop like BLoC or Redux. The model proposes an action, your code is the reducer with side effects, and the history is the state. The difference: the component that sends the actions is unreliable, so the reducer must defend itself.

## Code examples

### Step 1: Types and a scripted model

The loop shouldn't know any provider. It speaks in three small types.

```python
import asyncio, json, logging, time
from collections import Counter
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

@dataclass(frozen=True)
class Call:
    id: str
    name: str
    args: dict

@dataclass(frozen=True)
class Result:
    call_id: str
    text: str
    failed: bool = False

@dataclass(frozen=True)
class Reply:
    text: str = ""
    calls: tuple[Call, ...] = ()
    stop: str = "done"                     # done, tools, cut_off or refused
    tokens: tuple[int, int] = (1_000, 100)     # input, output
    raw: Any = None                        # the provider's own items, untouched
```

The fake model plays a fixed list of replies. If the loop asks more often than planned, the list is empty and the test fails, which is exactly what we want.

```python
class Scripted:
    def __init__(self, *replies: Reply):
        self.replies, self.allowed = list(replies), []

    async def __call__(self, history, tools, allow_tools=True) -> Reply:
        self.allowed.append(allow_tools)
        return self.replies.pop(0)

def use(tool: str, /, **args) -> Reply:        # shortcut: a reply with one call
    return Reply(calls=(Call("c", tool, args),), stop="tools")
```

### Step 2: Tools

```python
from pydantic import BaseModel, ConfigDict, Field, ValidationError

class ToolError(Exception):
    """An expected problem. The text is written for the model."""

@dataclass(frozen=True)
class Tool:
    args: type[BaseModel]
    run: Callable[[Any], Awaitable[str]]

class Teacher(BaseModel):
    """List the lessons of one teacher today. Use it first."""
    model_config = ConfigDict(extra="forbid")
    name: str = Field(description="Family name, for example Lind")

class Hour(BaseModel):
    """List teachers who are free in one hour today, with their subjects."""
    model_config = ConfigDict(extra="forbid")
    hour: int = Field(description="Lesson number, 1 to 8")

async def lessons(args: Teacher) -> str:
    if args.name != "Lind":
        raise ToolError(f"No teacher {args.name}. Use the family name only.")
    return "hour 2: maths 7b; hour 5: maths 8a"

async def free_teachers(args: Hour) -> str:
    return {2: "Okafor (maths), Berg (art)", 5: "Berg (art)"}.get(args.hour, "nobody")

TOOLS = {"lessons": Tool(Teacher, lessons), "free_teachers": Tool(Hour, free_teachers)}
```

### Step 3: Run one call and never crash

Whatever happens in a tool, the model gets a result it can use.

```python
async def run_tool(tools: dict[str, Tool], call: Call,
                   timeout: float = 5.0, max_chars: int = 2_000) -> Result:
    def failed(text: str) -> Result:
        return Result(call.id, text, failed=True)

    if call.name not in tools:
        return failed(f"Unknown tool. Available: {', '.join(tools)}.")
    tool = tools[call.name]
    try:
        args = tool.args.model_validate(call.args)
        async with asyncio.timeout(timeout):
            text = await tool.run(args)
    except ValidationError as error:
        return failed("; ".join(f"{e['loc']}: {e['msg']}" for e in error.errors()))
    except ToolError as error:
        return failed(str(error))
    except Exception:                      # includes the timeout
        logging.exception("tool %s failed", call.name)
        return failed(f"{call.name} is not available. Continue without it.")
    if len(text) > max_chars:
        text = text[:max_chars] + " [cut here, ask for less]"
    return Result(call.id, text)
```

The model never sees a stack trace, and a huge result can't fill the history. If the user cancels the request, `CancelledError` still passes through, because it isn't a subclass of `Exception`.

### Step 4: The budget

```python
@dataclass
class Budget:
    max_steps: int = 10
    max_seconds: float = 60.0
    max_dollars: float = 0.05
    steps: int = 0
    dollars: float = 0.0
    started: float = field(default_factory=time.monotonic)

    def add(self, reply: Reply) -> None:
        tokens_in, tokens_out = reply.tokens
        self.steps += 1                    # example prices: $1 in, $5 out per million
        self.dollars += (tokens_in * 1 + tokens_out * 5) / 1_000_000

    def seconds_left(self) -> float:
        return self.max_seconds - (time.monotonic() - self.started)

    def problem(self) -> str | None:
        if self.steps >= self.max_steps:
            return "step limit"
        if self.dollars >= self.max_dollars:
            return "cost limit"
        return "time limit" if self.seconds_left() <= 0 else None
```

`time.monotonic()` is the right clock here, because it never jumps when the server corrects its time.

### Step 5: The loop

```python
@dataclass
class Run:
    status: str
    answer: str
    reason: str = ""

STOP_NOW = ("Stop working now. Answer with what you know. "
            "Say clearly what is missing.")

async def run_agent(model, tools, task: str, budget: Budget,
                    emit=lambda event, **data: None) -> Run:
    history: list = [task]
    seen: Counter = Counter()

    async def ask(allow_tools: bool = True) -> Reply:
        try:                               # the last call gets 5 seconds at least
            async with asyncio.timeout(max(budget.seconds_left(), 5)):
                reply = await model(history, tools, allow_tools)
        except TimeoutError:
            return Reply(stop="timeout")
        budget.add(reply)
        history.append(reply)
        emit("model", stop=reply.stop, calls=[c.name for c in reply.calls])
        return reply

    async def finish(status: str, reason: str) -> Run:
        history.append(STOP_NOW)
        return Run(status, (await ask(allow_tools=False)).text, reason)

    while True:
        if reason := budget.problem():
            return await finish("limit", reason)
        reply = await ask()
        if reply.stop != "tools":
            return Run(reply.stop, reply.text)
        results = await asyncio.gather(*(run_tool(tools, c) for c in reply.calls))
        for call, result in zip(reply.calls, results):
            key = (call.name, json.dumps(call.args, sort_keys=True), result.text)
            seen[key] += 1
            hint = " You already asked this. Try something else." * (seen[key] == 2)
            history.append(Result(call.id, result.text + hint, result.failed))
            emit("tool", name=call.name, args=call.args, text=result.text + hint)
        if max(seen.values()) >= 3:
            return await finish("stuck", f"repeated {seen.most_common(1)[0][0][0]}")
```

Look at `finish`. At a limit, the work so far isn't thrown away. One last call, with tools switched off, turns it into an honest partial answer. This call can go a little over the budget, so set the limits slightly lower than what you can really accept.

Tools run in parallel here, because both only read. Tools that change data belong in the executor from the Running Tools in Production topic, one after another.

### Step 6: Watch it work

`emit` is a hook. Here it prints. In production it writes a row per event or a tracing span.

```python
def show(event: str, **data) -> None:
    if event == "tool":
        print(f"   {data['name']}{data['args']} -> {data['text']}")
    else:
        print(f"model: {data['stop']} {data['calls']}")

model = Scripted(
    use("lessons", name="Ms Lind"),
    use("lessons", name="Lind"),
    Reply(stop="tools", calls=(Call("a", "free_teachers", {"hour": 2}),
                               Call("b", "free_teachers", {"hour": 5}))),
    Reply("Hour 2: Okafor. Hour 5: only Berg (art) is free, please decide."),
)
budget = Budget()
print(asyncio.run(run_agent(model, TOOLS, "Ms Lind is ill. Plan cover.", budget, show)))
print(budget.steps, f"${budget.dollars:.4f}")
```

```text
model: tools ['lessons']
   lessons{'name': 'Ms Lind'} -> No teacher Ms Lind. Use the family name only.
model: tools ['lessons']
   lessons{'name': 'Lind'} -> hour 2: maths 7b; hour 5: maths 8a
model: tools ['free_teachers', 'free_teachers']
   free_teachers{'hour': 2} -> Okafor (maths), Berg (art)
   free_teachers{'hour': 5} -> Berg (art)
model: done []
Run(status='done', answer='Hour 2: Okafor. Hour 5: only Berg (art) is free, please decide.', reason='')
4 $0.0060
```

The first call failed, the message explained why, and the second one was right. That repair is the strength of an agent.

### Step 7: A stuck agent

```python
model = Scripted(*[use("free_teachers", hour=9)] * 3,
                 Reply("I found nobody. The timetable for hour 9 is missing."))
print(asyncio.run(run_agent(model, TOOLS, "Who is free in hour 9?", Budget(), show)))
print(model.allowed)
```

```text
model: tools ['free_teachers']
   free_teachers{'hour': 9} -> nobody
model: tools ['free_teachers']
   free_teachers{'hour': 9} -> nobody You already asked this. Try something else.
model: tools ['free_teachers']
   free_teachers{'hour': 9} -> nobody
model: done []
Run(status='stuck', answer='I found nobody. The timetable for hour 9 is missing.', reason='repeated free_teachers')
[True, True, True, False]
```

Three equal steps, then the final call with tools off. A step limit of 10 would have paid for seven more.

### Step 8: A real model

Only the model function changes. The adapter translates the history into the provider's format. This one is for OpenAI:

```python
from openai import AsyncOpenAI

class OpenAIModel:
    def __init__(self, instructions: str, model: str = "gpt-6-luna"):
        self.client, self.model = AsyncOpenAI(), model
        self.instructions = instructions

    async def __call__(self, history, tools, allow_tools=True) -> Reply:
        items = []
        for entry in history:
            match entry:
                case str():
                    items.append({"role": "user", "content": entry})
                case Reply():
                    items += entry.raw         # unchanged, with reasoning items
                case Result():
                    items.append({"type": "function_call_output",
                                  "call_id": entry.call_id, "output": entry.text})
        response = await self.client.responses.create(
            model=self.model, instructions=self.instructions, input=items,
            tools=[{"type": "function", "name": name, "strict": True,
                    "description": tool.args.__doc__,
                    "parameters": tool.args.model_json_schema()}
                   for name, tool in tools.items()],
            tool_choice="auto" if allow_tools else "none", max_output_tokens=4_000)
        return to_reply(response)
```

Reading the response is a separate function. A cut-off response may hold half a call, so its calls are ignored.

```python
def to_reply(response) -> Reply:
    usage = (response.usage.input_tokens, response.usage.output_tokens)
    if response.status != "completed":
        return Reply(response.output_text, (), "cut_off", usage, response.output)
    calls = tuple(Call(i.call_id, i.name, json.loads(i.arguments))
                  for i in response.output if i.type == "function_call")
    refused = any(part.type == "refusal" for i in response.output
                  if i.type == "message" for part in i.content)
    stop = "refused" if refused else "tools" if calls else "done"
    return Reply(response.output_text, calls, stop, usage, response.output)

model = OpenAIModel("You plan cover lessons. Never invent a teacher.")
run = asyncio.run(run_agent(model, TOOLS, "Ms Lind is ill. Plan cover.", Budget()))
```

One thing is still open: a provider error that remains after the SDK's own retries leaves `run_agent` as an exception. Catch it in the caller and give it its own status.

For the other providers, the same places change:

| | Reply goes back as | Results go back as | `tool_choice` off |
| --- | --- | --- | --- |
| Claude | `response.content`, whole | One user message with all results | `{"type": "none"}` |
| Gemini | `previous_interaction_id`, or all steps | `function_result` items | `generation_config={"tool_choice": "none"}` |

Notice that the final call still **sends** the tool definitions and only forbids their use. So the start of the prompt stays the same for the prompt cache, and the calls in the history still have their definitions beside them.

## Pitfalls and interview traps

> [!TRAP]
> **Only a step limit.** Ten steps can take minutes if a tool hangs, and can be expensive with a huge history. Name all three limits.

> [!TRAP]
> **Treating a cut-off reply as an answer.** The text looks fine, but ends early, or contains half a tool call. Check the stop reason before you use anything in it.

> [!TRAP]
> **An exception on the limit.** `raise RuntimeError("too many steps")` gives the user an error after 40 seconds of paid work. Return what you have, with a status.

> [!WARNING]
> The budget here counts one run. A user can start a hundred runs. You also need a limit per user and day, and a spending cap in the provider's console as the last wall.

> [!SENIOR]
> Treat the hit rate of your limits as a product metric. If 1% of the runs end with `limit`, that's normal protection. If it moves from 1% to 9% after a release, something is broken: a tool, a prompt or a model version. Alert on the change, not on single cases.

## Interview questions

### Q1. Describe an agent loop in one minute.

I start with a history that holds the task. Then I repeat: check the budget, call the model with the history and the tool definitions, and add its reply to the history unchanged. If there's no tool call, I'm done. Otherwise I validate and run each call, add one result per call, and go around again.

Around that I need the protection: limits for steps, time and money, errors returned as results, detection of repeated calls, and a trace of each step.

The model only proposes. Every action goes through my code, so permissions and limits don't depend on the model's behaviour.

### Q2. Which stop conditions do you build in?

The normal one: the model answers without asking for a tool. Then three hard limits: number of steps, total time and total cost. I check them before each model call, because later is too late.

Then the early stops: the same call with the same result for the third time, a cut-off or refused reply, and cancellation by the user.

The result carries a status, so the app knows if the answer is complete. At a limit I make one last call without tools and ask for the best answer from what is known, including what is missing. So the paid work isn't lost.

### Q3. How do you choose the numbers for the limits?

From real runs. I first set generous limits in testing and record steps, time and cost of each successful run. Then I look at the distribution. If 99% of the successful runs need at most 8 steps, a limit of 10 or 12 is reasonable.

The time limit comes from the user's situation. In a chat, nobody waits two minutes. A background job may take ten. The cost limit comes from the value of the task: a run may cost cents if it replaces ten minutes of work.

After launch I watch how often limits are hit. Often the right fix isn't a higher limit but a better tool that saves three steps.

### Q4. The agent repeats the same search again and again. What do you do?

First I find out why, in the trace. Usually the result gives it nothing to work with: an empty list with no explanation, an error like "bad request", or a text that was cut in the middle.

So the first fix is the tool's message: "No match for 'Dune 2'. Search by author, or call list_series." That solves most cases.

Then the safety net. I count equal pairs of call and result: a hint the second time, a stop the third time. I log it too, because a tool that often ends in "stuck" needs a redesign.

### Q5. What is wrong with this loop?

```python
def agent(task):
    history = [task]
    for _ in range(100):
        reply = llm(history)
        if not reply.calls:
            return reply.text
        for call in reply.calls:
            try:
                history.append(str(TOOLS[call.name](**call.args)))
            except Exception as e:
                history.append(traceback.format_exc())
```

The model's own reply is never added to the history, so it doesn't see that it already asked. That alone can cause endless repetition. The results have no call id, so parallel results get mixed up.

A stack trace goes to the model: it costs tokens and shows internal paths, maybe secrets. Arguments aren't validated, and a tool can hang forever, because there's no timeout. A large result goes in at full size.

The limit of 100 steps has no time or cost limit beside it. And when it's reached, the function returns `None` without a word. I'd return a status in every case.

### Q6. How do you test an agent loop?

The loop itself is deterministic, so I test it with a scripted model. Each test is a small story: unknown tool, invalid arguments, a tool that hangs, three equal calls, a cut-off reply, a limit reached in the middle. I check the status, the history and how many model calls were made. These tests run in milliseconds, with no key.

Whether the agent is **good** is a different question. That needs a real model, 20 or more real tasks, several runs of each one, and a check of the final state, for example "are both lessons covered by a free teacher?".

I keep these apart: a failed unit test is a bug in my code, and a lower success rate is a quality change.

### Q7. How do you handle the user pressing "Cancel"?

The app sends a cancel request or closes the stream, and the server cancels the task of this run. In asyncio, that raises `CancelledError` at the next `await`, so a waiting model call stops. I must not swallow it in a broad `except`. `except Exception` is safe, a bare `except` isn't.

Reads can just stop. A write that already started is different: the booking may exist although nobody waits for the answer. So writes run to the end, protected from cancellation or in a worker, and the result is saved.

Then the run gets the status "cancelled" with its history. Tokens already used are still paid for, so I also count the cost of cancelled runs.

### Q8. What do you log for each run?

For the run: id, user, task, version of prompt and model, status, steps, time, cost. For each step: the stop reason, tokens in and out, the time of the model call. For each tool: name, arguments, duration, failed or not, size of the result.

With that I can answer: why was it slow, which tool fails, and what did the model see before it went wrong?

I use a hook, so the loop doesn't know where the events go: console, database or OpenTelemetry. Arguments and results can contain personal data. So I limit access, keep them for a short time, and mask fields like phone numbers.

### Q9. The process restarts in the middle of a run. What happens?

With a loop in memory, the run is lost. For a run of ten seconds that only reads, this is acceptable.

For long or important runs, I save the state after each step: the history, the budget used and the status. The raw reply must be stored whole, because the provider needs it back unchanged. A worker can then load the run and continue at the next step.

The dangerous moment is between running a tool and saving its result. After the restart, the tool may run again. So writes need an idempotency key made from the run id and the call. The Human Approval and Durable Execution topic goes through it in detail.

### Q10. On Monday you find a bill of $900 from one agent over the weekend. What do you do?

First stop the damage: switch the feature off with a flag, or lower the budget. Then I look at the cost per run and per user. Is it one run that went wild, one user with thousands of runs, or a normal number of runs that became expensive?

Typical causes are a retry around the whole agent, so each failure starts a new run, a tool that suddenly returns huge results, or a job that starts itself again.

Then I add the missing wall. A cost limit per run stops the first case, a limit per user and day the second, and a spending cap at the provider all of them. I also add an alert on cost per hour. In the report I write what the next incident of this kind can cost at most.

### Q11. Would you run the tools of one turn in parallel?

For reads, yes. If the model asks for four timetables in one turn, running them together saves waiting time, and the results go back in the same order with their ids.

For writes, no. The order can matter, and if the first one fails, the second may make no sense. So each tool is marked as read or write, and writes run one by one.

I also limit the parallelism, because a model can ask for 40 calls at once and my database has 10 connections. If one call fails, the others still return normally, because the failure is just another result.

### Q12. When do you replace your own loop with a framework?

When I'm about to build the hard parts myself: saving and resuming runs, pausing for approval for hours, or streaming text together with tool events. These take weeks to get right.

Before that point, my own loop has real advantages. I know each line, I can debug it, and no upgrade changes a default.

To keep the door open, my tools are plain functions without framework types, and the model sits behind a small interface. And I check the framework's defaults: some allow thousands of steps unless you set a limit.

## Problem solving

### Problem 1: Three tests for the loop

Write tests that prove: the cost limit stops the run and still gives an answer, a hanging tool doesn't hang the agent, and an unknown tool name doesn't crash it.

#### Solution

```python
import dataclasses

def go(replies, tools=TOOLS, **limits) -> tuple[Run, Scripted, list]:
    model, events = Scripted(*replies), []
    run = asyncio.run(run_agent(model, tools, "task", Budget(**limits),
                                lambda e, **data: events.append(data)))
    return run, model, events

def test_cost_limit():
    pricey = dataclasses.replace(use("lessons", name="Lind"), tokens=(40_000, 0))
    run, model, _ = go([pricey, pricey, Reply("partial")], max_dollars=0.05)
    assert (run.status, run.reason, run.answer) == ("limit", "cost limit", "partial")
    assert model.allowed == [True, True, False]     # tools off in the last call

def test_hanging_tool():
    async def hang(args):
        await asyncio.sleep(3600)
    call = Call("c", "slow", {"hour": 1})
    result = asyncio.run(run_tool({"slow": Tool(Hour, hang)}, call, timeout=0.05))
    assert result.failed and "not available" in result.text

def test_unknown_tool():
    run, _, events = go([use("delete_school"), Reply("I can't do that.")])
    assert run.status == "done" and "Available: lessons" in events[1]["text"]

logging.disable()
for test in (test_cost_limit, test_hanging_tool, test_unknown_tool):
    test()
    print(test.__name__, "ok")
```

```text
test_cost_limit ok
test_hanging_tool ok
test_unknown_tool ok
```

In a project these are normal pytest functions. The first test also checks **how** the run stopped: two steps, then one call without tools.

## Recap

- An agent loop is small. The engineering is in the ways it can stop.
- Return a status with every answer: done, limit, stuck, cut off, refused or timeout.
- Limit steps, time **and** money, and check them before each model call.
- At a limit, make one last call without tools and give an honest partial answer.
- Errors, timeouts and unknown tools become results for the model, never crashes.
- Count equal pairs of call and result: a hint on the second, a stop on the third.
- Keep the provider's reply unchanged in the history, and one result per call.
- Test the loop with a scripted model, and the quality with real tasks. These are two different things.
