---
title: Pydantic AI in Practice
summary: "Typed agents in Python: dependencies, tools, validated output, retries, limits, approvals, streaming through FastAPI, and tests that never call a model."
level: advanced
tags: [ai, agents, pydantic-ai, fastapi, testing]
checked: 2026-12-23
---

## Overview

**Pydantic AI** is a Python library for building agents, made by the team behind Pydantic. If you know FastAPI, much of it looks familiar: type hints, decorators, dependencies, validated data.

The job it does: you describe an **agent** (a model, instructions, tools, and the type of the answer), and the library runs the loop. It sends the messages, runs the tools that the model asks for, checks the final answer against your type, and asks the model again if the answer doesn't fit.

Our example is the front desk of a small clinic. Patients ask for free appointments and book one. It is a good agent task: small, but it needs private data, a rule or two, and a confirmation.

Interviewers use this library to see how you **engineer** around a model. Can you test it without a network? What stops a runaway loop? Who approves a booking? Those questions stay the same in every framework.

This topic uses version 2 (2.84 in December 2026). Version 1 code from older articles needs small changes. All examples run without an API key.

> [!NOTE]
> **Coming from mobile or backend:** an `Agent` is like a FastAPI `APIRouter`: one object at module level, created once, with no user data inside. What belongs to one request arrives through `deps`, like values from `Depends`.

## How it works under the hood

### What happens in one run

```mermaid
flowchart TD
  A["Your prompt and deps"] --> B["Model request"]
  B --> C{"What came back?"}
  C -->|"tool call"| D["Validate arguments, run tool"]
  D --> B
  C -->|"final answer"| E["Validate output type"]
  E -->|invalid| B
  E -->|valid| F["result.output"]
```

Each arrow back to "Model request" is one more paid call. So a run with two tool calls and one correction makes four requests.

### The parts

| Part | Meaning |
| --- | --- |
| `Agent(model, ...)` | The reusable definition |
| `instructions` | The system prompt, as text or a function |
| `deps_type`, `deps` | Your objects for one run: user id, database, clients |
| `@agent.tool` | A function the model may call, which gets `ctx.deps` |
| `output_type` | A type for the answer: `str`, a Pydantic model, or a choice |
| `ModelRetry` | An exception that means "tell the model and let it try again" |
| `result` | The output, all messages and the usage |

### How typed output works

A model produces text, so how does `result.output` become a Pydantic object? By default the library adds one more tool, called `final_result`, whose arguments are your schema. The model "calls" it to finish, and Pydantic validates the arguments. If they are wrong, the error goes back to the model.

You can also choose `NativeOutput(Answer)`, which uses the provider's own structured output feature. The Structured Output with Pydantic topic explains the difference.

### Deps are not visible to the model

This is the most important line in the design. The model sees tool names, descriptions and parameters. It never sees `ctx.deps`. So the patient's id goes in `deps`, set by your code after sign-in, and the model can't change it.

## Code examples

### Step 1: An agent with a tool

```python
from dataclasses import dataclass, field
from datetime import date
from pydantic_ai import Agent, ModelRetry, RunContext, models

models.ALLOW_MODEL_REQUESTS = False      # tests can never reach a provider

@dataclass
class Desk:
    patient_id: int                      # from the signed-in session
    free: dict[str, list[str]]           # a repository in a real app
    booked: list[tuple] = field(default_factory=list)

agent = Agent("openai:gpt-6-luna", deps_type=Desk, defer_model_check=True,
              instructions="You are the front desk of a clinic. No medical advice.")

@agent.instructions
def today(ctx: RunContext[Desk]) -> str:
    return "Today is 2026-12-23."        # date.today() in a real app

@agent.tool(retries=2)
def free_slots(ctx: RunContext[Desk], day: date) -> list[str]:
    """Free appointment times on one day."""
    slots = ctx.deps.free.get(day.isoformat())
    if not slots:
        raise ModelRetry(f"Nothing free. Days with places: {', '.join(ctx.deps.free)}")
    return slots
```

`defer_model_check=True` means that the library doesn't look for the API key until the first real call. To use another provider, change the string to `anthropic:claude-haiku-5-5` or `google:gemini-helium`.

Models don't know today's date. That is why it's in the instructions, as a function that runs for every request.

### Step 2: A scripted model

To test the loop, we need a model that says exactly what we want. `FunctionModel` wraps a Python function that receives the messages and returns the next reply.

```python
from pydantic_ai.messages import ModelResponse, TextPart, ToolCallPart
from pydantic_ai.models.function import FunctionModel

def call(tool: str, **args) -> ModelResponse:
    return ModelResponse(parts=[ToolCallPart(tool, args)])

def say(text: str) -> ModelResponse:
    return ModelResponse(parts=[TextPart(text)])

def script(*replies: ModelResponse) -> FunctionModel:
    queue = iter(replies)
    return FunctionModel(lambda messages, info: next(queue))

desk = Desk(patient_id=7, free={"2026-12-28": ["09:00", "11:30"]})
model = script(call("free_slots", day="tomorrow"),       # not a date
               call("free_slots", day="2026-12-24"),     # nothing free
               call("free_slots", day="2026-12-28"),
               say("On 28 December: 09:00 or 11:30."))

with agent.override(model=model):
    result = agent.run_sync("Anything free tomorrow?", deps=desk)
for message in result.all_messages()[2::2]:
    part = message.parts[0]
    print(part.outcome, "|", str(part.content)[:42])
print(result.output, result.usage.requests)
```

```text
retried | [{'type': 'date_from_datetime_parsing', 'l
retried | Nothing free. Days with places: 2026-12-28
success | ['09:00', '11:30']
On 28 December: 09:00 or 11:30. 4
```

Read this output slowly, because it's the core of the library. The first call had a bad type, so Pydantic's error went back to the model. The second had a valid date without places, and our `ModelRetry` text told the model where to look. The third worked.

The retry count matters: by default a tool may fail **once** in a row before the run stops with an error. Here we allowed two.

### Step 3: Typed output and a rule

The app needs more than text. It wants to know if a person at the clinic must take over.

```python
from pydantic import BaseModel, Field

class Reply(BaseModel):
    text: str = Field(max_length=300)
    needs_staff: bool = Field(description="True for medical or billing questions")

typed = Agent("openai:gpt-6-luna", output_type=Reply, defer_model_check=True,
              retries={"output": 2})

@typed.output_validator
def no_dosage(reply: Reply) -> Reply:
    if " mg" in reply.text:
        raise ModelRetry("Never mention a dose. Set needs_staff to true instead.")
    return reply

model = script(call("final_result", text="Take 500 mg.", needs_staff=False),
               call("final_result", text="A nurse will call you.", needs_staff=True))
result = typed.run_sync("How much should I take?", model=model)
print(result.output)              # -> text='A nurse will call you.' needs_staff=True
print(result.usage.requests)      # -> 2
```

The schema checks the **shape**. The validator checks a **rule** in code. This word check is only an example: real safety for medical text needs more layers, covered in the Guardrails and Moderation topic.

### Step 4: Limits

An agent that repeats itself costs money. The default limit is 50 model requests per run, which is far too many for a front desk.

```python
from pydantic_ai import UsageLimits
from pydantic_ai.exceptions import UsageLimitExceeded

forever = FunctionModel(lambda messages, info: call("free_slots", day="2026-12-28"))
limits = UsageLimits(request_limit=4, tool_calls_limit=8, total_tokens_limit=20_000)
try:
    agent.run_sync("Anything free?", deps=desk, model=forever, usage_limits=limits)
except UsageLimitExceeded as error:
    print(str(error).split(". ")[0])
# -> The next request would exceed the request_limit of 4
```

Catch this error at the edge of your service and give an honest answer, such as "I couldn't finish this. Please call the desk." Also log it, because a rising number is an early sign of a broken tool or prompt. The token limits are checked after a response arrives, so a run can go a little over them.

### Step 5: Approval before booking

A booking changes real data, so the patient should confirm it. Mark the tool with `requires_approval`. The run then **ends** with a list of open requests instead of running the tool.

```python
from pydantic_ai import DeferredToolRequests, DeferredToolResults
from pydantic_ai.messages import ModelMessagesTypeAdapter

booking = Agent("openai:gpt-6-luna", deps_type=Desk, defer_model_check=True,
                output_type=[str, DeferredToolRequests])

@booking.tool(requires_approval=True)
def book(ctx: RunContext[Desk], day: date, time: str) -> str:
    """Book an appointment for the signed-in patient."""
    if time not in ctx.deps.free.get(day.isoformat(), []):
        return "Not booked: this time is not free."
    ctx.deps.booked.append((ctx.deps.patient_id, day.isoformat(), time))
    return f"Booked {day} at {time}"

model = script(call("book", day="2026-12-28", time="09:00"))
first = booking.run_sync("Book 9 on Monday", deps=desk, model=model)
request = first.output.approvals[0]
print(request.tool_name, request.args, desk.booked)
saved = first.all_messages_json()        # store in Postgres, then stop here
```

```text
book {'day': '2026-12-28', 'time': '09:00'} []
```

Nothing is booked yet. The process can end now, and the patient may answer in ten minutes. Then a **second run** continues from the saved messages:

```python
history = ModelMessagesTypeAdapter.validate_json(saved)
decision = DeferredToolResults(approvals={request.tool_call_id: True})
second = booking.run_sync(message_history=history, deps=desk,
                          deferred_tool_results=decision,
                          model=script(say("Done. See you Monday at 9.")))
print(second.output)       # -> Done. See you Monday at 9.
print(desk.booked)         # -> [(7, '2026-12-28', '09:00')]
```

For a "no", pass `False`, or `ToolDenied("The patient wants a later time")` so the model knows the reason.

Two things are your job. If the patient presses the button twice, this code runs twice and **books twice**. The check for a free time doesn't stop two taps at the same moment. So mark the approval as used in the same transaction, or give the booking a unique key. And check that the person who approves is the one who asked.

### Step 6: Streaming through FastAPI

There are two streaming methods, and choosing the wrong one gives a famous bug. Look at a model that talks before it calls a tool:

```python
import asyncio
from pydantic_ai.models.function import DeltaToolCall

async def talk_then_call(messages, info):
    if len(messages) == 1:
        yield "Let me check. "
        yield {0: DeltaToolCall("free_slots", '{"day": "2026-12-28"}')}
    else:
        yield "Free at 09:00."

async def main():
    model = FunctionModel(stream_function=talk_then_call)
    async with agent.run_stream("Free Monday?", deps=desk, model=model) as run:
        print([text async for text in run.stream_text(delta=True)])
    async with agent.run_stream_events("Free Monday?", deps=desk, model=model) as events:
        names = [type(event).__name__ async for event in events]
    print("FunctionToolCallEvent" in names, events.result.output)

asyncio.run(main())
```

```text
['Let me check. ']
True Free at 09:00.
```

`run_stream` takes the **first** output that fits as the final one. The user got "Let me check." and nothing else. `run_stream_events` runs to the end and reports every step. Use it for any agent with tools.

Here it is as a server-sent events endpoint, with FastAPI's own SSE support:

```python
from fastapi import Depends, FastAPI
from fastapi.sse import EventSourceResponse, ServerSentEvent
from pydantic_ai.messages import (FunctionToolCallEvent, PartDeltaEvent,
                                  PartStartEvent, TextPartDelta)

app = FastAPI()

class Question(BaseModel):
    text: str = Field(max_length=2000)

def get_desk() -> Desk:                  # real app: user from the token, a repository
    return Desk(7, {"2026-12-28": ["09:00"]})

@app.post("/chat", response_class=EventSourceResponse)
async def chat(question: Question, desk: Desk = Depends(get_desk)):
    async with agent.run_stream_events(question.text, deps=desk,
                                       usage_limits=limits) as events:
        async for event in events:
            match event:
                case (PartStartEvent(part=TextPart(content=text))
                      | PartDeltaEvent(delta=TextPartDelta(content_delta=text))) if text:
                    yield ServerSentEvent(event="text", data=text)
                case FunctionToolCallEvent(part=part):
                    yield ServerSentEvent(event="tool", data=part.tool_name)
        yield ServerSentEvent(event="done", data=events.result.usage.requests)
```

And its test, with the fake from above:

```python
from fastapi.testclient import TestClient

with agent.override(model=FunctionModel(stream_function=talk_then_call)):
    reply = TestClient(app).post("/chat", json={"text": "Free Monday?"})
print(reply.text.replace("\n\n", "\n"))
```

```text
event: text
data: "Let me check. "
event: tool
data: "free_slots"
event: text
data: "Free at 09:00."
event: done
data: 2
```

The `tool` event lets the app show "Checking the calendar..." instead of a silent wait. Send only the tool's name, not its arguments, because those may hold private data. Errors after the first byte can't change the status code any more, so add an `error` event. The Streaming Responses topic covers that.

### Step 7: Two test models

| Model | What it does | Use it for |
| --- | --- | --- |
| `TestModel` | Calls every tool with data made from the schema | A quick smoke test: do all tools run? |
| `FunctionModel` | Does what your function says | Exact paths: retries, denials, limits |

```python
from pydantic_ai.models.test import TestModel

january = Desk(7, free={"2024-01-01": ["10:00"]})      # the date TestModel invents
probe = TestModel()
result = agent.run_sync("hi", deps=january, model=probe)
tools = probe.last_model_request_parameters.function_tools
print([t.name for t in tools], list(tools[0].parameters_json_schema["properties"]))
# -> ['free_slots'] ['day']
```

The last line is a small contract test: the model sees the tool `free_slots` with one parameter, and no patient id. Neither model tells you anything about answer **quality**. That needs evals with a real model.

## Pitfalls and interview traps

> [!TRAP]
> **`run_stream` with tools.** It stops at the first text, as Step 6 showed. The demo works, because the test model never talks before a tool call. Then a real model does.

> [!TRAP]
> **Putting the user id in the prompt.** "You are talking to patient 7" lets a clever message change it, and then the tool gets another id. Identity goes in `deps`.

> [!TRAP]
> **`ModelRetry` for problems the model can't fix.** If the database is down, a retry only costs money. Raise a normal exception, or return a clear text such as "The calendar is unavailable".

> [!TRAP]
> **`result.usage()` with brackets.** It was a method in version 1. In version 2 it's a property, and the names are `input_tokens` and `output_tokens`. Articles with `mcp_servers=` or `request_tokens` are old as well.

> [!WARNING]
> `message_history` contains everything: user text, tool results, perhaps health data. When you store it for an approval or a chat, treat the column like the rest of the medical record: access per user, a deletion date, and no copies in logs.

## Interview questions

### Q1. What does Pydantic AI do for you that a provider SDK doesn't?

The provider's SDK sends one request and gives me the reply. Pydantic AI runs the whole loop: it turns my Python functions into tool schemas, validates the arguments, runs the tools, sends results back, and stops when a valid answer arrives.

It adds typed output with automatic correction, limits on requests and tokens, dependency injection, streaming events and approvals. The same code works with several providers. And it has very good test support, because I can replace the model with a function.

What it doesn't do is make answers better, or save me from designing good tools. For a single call without tools I'd still use the provider's SDK with its own parse helper, since there is no loop to manage.

### Q2. What are `deps`, and why are they important?

Deps are the objects one run needs: the signed-in user, a database session, an HTTP client. I pass them to `run`, and tools read them from `ctx.deps`. The agent itself stays a shared, stateless object.

There are three benefits. **Security**: the model never sees deps, so it can't choose another user's id. **Testing**: I pass a small fake with a dictionary inside, without patching anything. **Types**: `RunContext[Desk]` lets the type checker find mistakes in every tool.

I keep deps small. If a dataclass has fifteen fields, the agent probably has too many jobs. And I create it per request, in a FastAPI dependency, so a database session is never shared between two users.

### Q3. What happens when a model returns invalid data?

It depends on where. If tool arguments fail validation, the library sends Pydantic's error back as the tool's result, marked as retried, and the model gets another chance. The same happens if my tool raises `ModelRetry`, or if the final output fails its schema or my output validator.

Each of those has a budget, one retry by default. When it's used up, the run stops with an exception. I catch that at the service edge.

Each retry is a full model call with the whole history, so it costs time and money. If a tool needs a retry in more than a few percent of calls, I don't raise the limit. I improve the parameter: a clearer description, an enum, or an example in the docstring.

### Q4. What is wrong with this code?

```python
@app.post("/ask")
async def ask(q: Question):
    agent = Agent("openai:gpt-6-luna", instructions=f"User is {q.user_id}. Help.")

    @agent.tool_plain
    def invoices(user_id: int) -> list[dict]:
        return db.invoices(user_id)

    result = agent.run_sync(q.text)
    return result.output
```

The worst problem is identity. `user_id` comes from the request body, goes through the prompt, and the model passes it to the tool. Anyone can read anyone's invoices. The id must come from the session and go into `deps`.

Next, `run_sync` inside an async endpoint. It fails or blocks, because an event loop is already running. It should be `await agent.run(...)`. The database call is blocking too.

The agent is built for every request, which is wasteful and makes it hard to override in tests. It belongs at module level. The tool has no docstring, so the model has to guess. And there are no usage limits and no limit on the number of rows.

### Q5. How do you test an agent?

I separate three things. The tools are normal functions, so I test their rules directly.

The **wiring** I test with fake models. `FunctionModel` plays an exact script: the model asks for a wrong day, gets a retry, then succeeds. I check the output, the messages and the side effects. Other scripts cover a denied approval and a run that never stops. `TestModel` is a quick check that every tool can run. A line in `conftest.py` sets `ALLOW_MODEL_REQUESTS = False`, so no test can reach a provider by accident. All this takes a few seconds in CI.

The **quality** I measure with evals: 30 or more real questions against the real model, with graders. That is slower and costs money, so it runs when a prompt, tool or model changes, and every night.

### Q6. How does human approval work?

I mark the tool with `requires_approval=True` and add `DeferredToolRequests` to the output types. When the model wants that tool, the run ends and returns the request: tool name, arguments and call id. Nothing was executed.

I save the message history and the request in Postgres, and show the user a card built from the **arguments**, not from the model's text. When the user decides, a second run gets the history plus the decision. If it's yes, the tool runs now. If it's no, the model gets the reason and can offer something else.

So waiting costs nothing: no open connection and no process. What I add myself is an expiry time, a check that the right person approves, and a unique key, because a double tap would otherwise run the tool twice.

> [!SENIOR]
> Mention time. Between the question and the "yes", the world changes: the 09:00 slot may be gone. So the tool checks all rules again when it runs. The approval is permission to try, not a guarantee.

### Q7. How do you keep a conversation going over many messages?

A run is stateless, so I pass `message_history`. After each run I store `result.new_messages_json()`, one row per run, with the user and conversation id. For the next message I load them in order and pass them in.

The problem is growth. Every turn sends the full history again, and tool results are often the biggest part. So I keep the newest turns whole, shorten or drop old tool results, and replace older turns with a summary. I must cut at a safe place, because a tool call without its result is an invalid history, and providers reject it.

I store the messages with the library's version. The format is JSON that the library validates when loading, so after a major upgrade I test old conversations first.

### Q8. `UsageLimitExceeded` appears more often this week. What do you do?

First the effect on users: do they get a useful message, and can they reach a person? Then I look at traces of the failed runs and group them. Usually one pattern explains most of them, for example the same tool called with the same arguments again and again.

Typical causes are a tool whose error text doesn't help, an upstream service that returns empty results, a prompt change, or a change in the model behind the same name. I compare the start time with our deployments.

Raising the limit is the last option. If a normal task truly needs seven requests and the limit is five, I raise it and note the cost. If the loop is the problem, a higher limit only makes each failure more expensive. After the fix, one of those cases becomes a regression test with a scripted model.

### Q9. Which streaming method do you use, and why?

For an agent with tools, `run_stream_events`. It runs the agent to the end and gives me everything as events: text pieces, tool calls, tool results, the final result. I translate those into my own small set for the app: text, tool, done, error. Then the app doesn't depend on the library.

`run_stream` is simpler, but it treats the first matching output as final. If the model says "Let me check" before a tool call, the stream ends there. I only use it for agents without tools.

With typed output there is one more point: partial data. Half an object isn't validated, so I show partial text at most, and I act only on the final, validated result.

### Q10. How would you structure a service with several agents?

One package per agent, with its prompt file, output models, deps and tools, and tests next to them. The tools are thin and call the same service layer as the REST endpoints. A small factory reads the model name and limits from settings, so I can change a model without a code change.

Agents don't import each other. If one needs another, it gets it as a tool. I pass on `usage=ctx.usage`, so the cost is counted together, and also `usage_limits`, because the inner run doesn't inherit them and would fall back to 50 requests.

FastAPI endpoints only build deps, start the run and translate events. Runs that take more than about 30 seconds go to a worker with a stored status. I'd start with one agent and split it when its tools no longer fit one clear job, not because several agents look tidier.

### Q11. The bill doubled after you moved an agent to a new model. The price per token is the same. Why?

The number of tokens changed, so I compare usage per run before and after: requests, input, output. There are a few usual suspects.

The new model may think more, and thinking counts as output. It may call more tools, and each step sends the whole history again. It may fail our output schema more often, and every retry is a full extra call. Or prompt caching stopped working, because the prefix is no longer stable or the rules are different for this model.

`result.usage` shows which one it is. Then the fix is specific: a lower effort level, a clearer schema, shorter tool results, or a corrected prompt order. The lesson for the team is to compare **cost per solved task** in the eval before a switch, and not the price list.

> [!SENIOR]
> Put requests per run on the dashboard next to cost. Cost tells you that something changed. Requests per run usually tells you what.

### Q12. When would you not choose Pydantic AI?

When the main problem isn't the agent loop. If a process has many fixed steps, waits for days and must survive restarts, the state machine is the hard part. I'd look at LangGraph or a workflow engine, and perhaps use an agent inside one step. Pydantic AI does have integrations for durable execution, but then I'm choosing the engine anyway.

When one structured call solves it, I use the provider's SDK. And when the team works in TypeScript or Kotlin, a Python library isn't a good reason to add a new language.

I'd also think twice if we need a provider's newest feature on its first day. A neutral library supports it a little later, or behind provider-specific settings.

## Problem solving

### Problem 1: Make the approval safe

Step 5 books twice when the patient taps "Confirm" twice, and anyone with the id could confirm. Write the function that handles a decision so that it can run only once, only for the right patient, and only in time.

#### Solution

Let the database decide who wins. One `UPDATE` checks every condition and marks the row as used. Only one of two parallel requests can get a row back.

```python
import os
import psycopg

URL = os.environ["DATABASE_URL_SYNC"].replace("+psycopg", "")
TABLE = """create table approvals (
    id int primary key, patient_id int not null, history jsonb not null,
    status text not null default 'open', expires_at timestamptz not null)"""
CLAIM = """update approvals set status = %(status)s
    where id = %(id)s and patient_id = %(patient)s
      and status = 'open' and expires_at > now()
    returning history"""

def claim(db: psycopg.Connection, approval_id: int, patient: int, ok: bool):
    status = "approved" if ok else "denied"
    row = db.execute(CLAIM, {"id": approval_id, "patient": patient,
                             "status": status}).fetchone()
    db.commit()
    return row[0] if row else None       # None: used, expired or not yours

with psycopg.connect(URL) as db:
    db.execute(TABLE)
    db.execute("""insert into approvals (id, patient_id, history, expires_at) values
        (1, 7, '[]', now() + interval '1 hour'),
        (2, 7, '[]', now() - interval '1 hour')""")
    print(claim(db, 1, patient=8, ok=True))    # -> None
    print(claim(db, 1, patient=7, ok=True))    # -> []
    print(claim(db, 1, patient=7, ok=True))    # -> None
    print(claim(db, 2, patient=7, ok=True))    # -> None
```

Start the second run only when the result `is not None`. An empty history would also count as false in a plain `if`.

One gap is left: the process may crash after the claim and before the booking. Then the approval is used, but nothing is booked. So let a worker look for rows that are "approved" without a result, and run them again. That is safe only if the booking itself is idempotent, for example with a unique constraint on `approval_id` in the bookings table.

## Recap

- An `Agent` is a shared definition: model, instructions, tools, output type. Data for one run goes in `deps`.
- The model never sees `deps`, so identity and permissions belong there.
- Wrong arguments, `ModelRetry` and invalid output go back to the model. The default budget is one retry, and each costs a full call.
- Set `UsageLimits` yourself. The default is 50 requests.
- `requires_approval=True` ends the run with a request. Save the messages, and continue in a second run after the decision.
- Make approvals single-use, limited in time and tied to the user, and make the action idempotent.
- Use `run_stream_events` for agents with tools. `run_stream` stops at the first text.
- `FunctionModel` tests exact paths, `TestModel` is a smoke test, and evals measure quality.
- Watch requests per run: it explains most surprises in cost and latency.
