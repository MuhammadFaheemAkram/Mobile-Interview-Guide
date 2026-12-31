---
title: Tool Calling Fundamentals
summary: "How a model asks your code to do something: the round trip, the loop, ids, parallel calls, tool choice and errors, with OpenAI, Claude and Gemini."
level: core
tags: [ai, tools, function-calling, agents]
checked: 2026-12-23
---

## Overview

A library adds its first function, `find_book`, to its chat assistant. Small talk still works, but many questions about a book now get an empty answer. There is no error, and the catalogue's log shows no search. A developer prints the raw response:

```text
stop reason:  tool use
text:         ""
call:         id=c1  find_book {"title": "Dune"}
```

The model had done its part. It asked for a search and stopped to wait for the result. The app looked only for text, so nobody ran the search and nobody answered the model.

A language model only produces text. It can't look into a catalogue, reserve a book or know what time it is. **Tool calling** (also called function calling) closes that gap. You describe some functions to the model. When it needs one, it returns a structured request. **Your code** runs the function and sends the result back. Then the model continues.

Think of a librarian who works only by phone. They can ask a colleague to check shelf 4. The colleague decides whether to do it, does it, and reports back.

Almost every useful AI product is built on this: chatbots that book, assistants that search, agents that work through a task. The key sentence, which many candidates miss: **the model never runs anything. It asks, and your code acts.** All safety, permissions and error handling live on your side.

## How it works under the hood

### What the model sees

You send three things for each tool, together with the messages:

- a **name**: `find_book`
- a **description**: what it does and when to use it
- a **schema** for the arguments: names, types, allowed values

The provider turns these definitions into text inside the prompt. So tools cost input tokens on every request, even when none is called. And the model chooses only from what it reads there: it has never seen your code.

### What comes back

The model was trained to answer in a special format when a tool would help. The API gives it to you as a typed item: an id, the tool name and the arguments. It also tells you why it stopped, for example "tool use" instead of "end of turn".

The arguments are model output, like any other text. They can be wrong, or invented. With **strict mode** the API holds them to your schema, so names and types fit. A valid argument can still be the wrong book.

### The round trip

```mermaid
sequenceDiagram
  participant App as Your backend
  participant Model
  participant Fn as Your function
  App->>Model: question + tool definitions
  Model-->>App: call find_book, id 1
  App->>Fn: check, then run
  Fn-->>App: 2 copies free
  App->>Model: all messages + result for id 1
  Model-->>App: final answer in words
```

One question needed **two** model calls. The model API is stateless, so the second request contains everything again: the question, the tool definitions, the model's own request and the result.

Some providers can keep this history on their side. Then you send less data, but you still pay for the tokens the model reads.

### The loop

The model may need several rounds: find the book, check the user's limit, then reserve. So the code is a loop:

1. Send messages and tools.
2. If the answer has no tool call, return it. Done.
3. Otherwise run each call and add the results to the messages.
4. Go to 1, but never more than N times.

The limit in step 4 is not optional. A confused model can call the same tool again and again, and you pay for each round. This small loop is also the core of every agent. The Building an Agent Loop from Scratch topic extends it.

### Ids and parallel calls

One answer can contain several calls: "check Dune" and "check Emma" at the same time. This is called **parallel tool calling**. It saves round trips.

Each call has an id, and each result must carry the same id, so the model knows which result belongs to which request. Two rules follow:

- Return a result for **every** call, also for one that failed or that you refused.
- Send all results together before you ask the model to continue.

If one result is missing, the next request fails or the model gets confused.

"Parallel" describes the request, not the execution. If the calls change data and the order matters, your code should run them one after another.

### Errors are results too

If a function fails, don't stop the loop. Send the error as the result of that call. The model can often repair the problem: use a corrected id, try another tool, or tell the user.

This works only if the message helps. "Error 500" gives the model nothing. "No book with id 77. Use find_book to get valid ids" tells it the next step. Never send a stack trace: it wastes tokens and can reveal internals.

### Tool choice

**Tool choice** controls whether the model may, must or can't call a tool.

| Mode | Meaning | Typical use |
| --- | --- | --- |
| auto | The model decides | The normal case |
| none | No calls | A final summary |
| required / any | At least one call | A step that must act |
| one named tool | Exactly this one | Older extraction code |

The last two are not available everywhere. In December 2026 the current large Claude models reject both, so there you use `auto` with a clear instruction, and check that a call came back.

### Tools or structured output?

Both use a schema, and people mix them up.

| | Structured output | Tool calling |
| --- | --- | --- |
| Purpose | Shape of the **final answer** | A request for **data or action** |
| Who continues | Your code | The model, after the result |
| Number of calls | One | Two or more |

You can combine them: tools during the work, a schema for the last answer.

> [!NOTE]
> **Coming from mobile or backend:** a tool call is like a message from a JavaScript page to your native code through a bridge. The page sends a name and some JSON. The native side decides whether that message is allowed, does the work and sends a reply with the same id. You don't trust the page, and here you don't trust the model.

## Code examples

### Tools as typed functions

A small library with two tools. Each tool has a Pydantic model for its arguments. The schema for the model and the validation in our code come from the same class.

```python
import json
from pydantic import BaseModel, ConfigDict, Field, ValidationError

BOOKS = {"b1": {"title": "Dune", "free": 2}, "b2": {"title": "Emma", "free": 0}}

class ToolError(Exception):
    """An expected problem. The text is safe to show to the model."""

class FindBook(BaseModel):
    """Search the catalogue by title. Use it first: it returns the book ids."""
    model_config = ConfigDict(extra="forbid")
    title: str = Field(description="Title or a part of it")

class ReserveBook(BaseModel):
    """Reserve one copy for the current user. Needs an id from find_book."""
    model_config = ConfigDict(extra="forbid")
    book_id: str = Field(description="Book id, for example b1")

def find_book(args: FindBook):
    found = [{"id": i, **b} for i, b in BOOKS.items()
             if args.title.lower() in b["title"].lower()]
    return found or "No match. Try a shorter part of the title."

def reserve_book(args: ReserveBook):
    if args.book_id not in BOOKS:
        raise ToolError(f"No book {args.book_id}. Get valid ids from find_book.")
    if BOOKS[args.book_id]["free"] == 0:
        raise ToolError("No free copy. Offer the waiting list.")
    BOOKS[args.book_id]["free"] -= 1
    return {"reserved": args.book_id}

REGISTRY = {"find_book": (FindBook, find_book),
            "reserve_book": (ReserveBook, reserve_book)}
```

The **registry** is an allowlist. Only names in this dictionary can ever run. A real `reserve_book` also gets the signed-in user from your code, never from the model. The Designing Good Tools topic shows how.

### Running one call safely

```python
def execute(name: str, arguments: dict) -> tuple[str, bool]:
    """Run one tool. Returns (text for the model, is it an error?)."""
    if name not in REGISTRY:
        return f"Unknown tool {name}. Available: {', '.join(REGISTRY)}", True
    schema, function = REGISTRY[name]
    try:
        return json.dumps(function(schema.model_validate(arguments))), False
    except ValidationError as error:
        problems = [f"{'.'.join(map(str, e['loc']))}: {e['msg']}"
                    for e in error.errors()]
        return "Invalid arguments. " + "; ".join(problems), True
    except ToolError as error:
        return str(error), True

for name, arguments in [("find_book", {"title": "dune"}), ("reserve_book", {}),
                        ("reserve_book", {"book_id": "b9"})]:
    output, failed = execute(name, arguments)
    print("error:" if failed else "ok:", output)
```

```text
ok: [{"id": "b1", "title": "Dune", "free": 2}]
error: Invalid arguments. book_id: Field required
error: No book b9. Get valid ids from find_book.
```

Expected problems become messages for the model. An unexpected exception, such as a lost database connection, is not caught here on purpose. The Running Tools in Production topic handles those.

### The loop, tested with a scripted fake

The fake plays a fixed list of answers. So you can test the loop without a key, without cost, and with the same result every time.

```python
from dataclasses import dataclass, field

@dataclass
class Call:
    id: str
    name: str
    arguments: dict

@dataclass
class Turn:
    text: str = ""
    calls: list[Call] = field(default_factory=list)

def run(model, question: str, max_steps: int = 5) -> str:
    messages = [{"role": "user", "content": question}]
    for _ in range(max_steps):
        turn = model(messages)
        if not turn.calls:
            return turn.text
        messages.append({"role": "assistant", "calls": turn.calls})
        for call in turn.calls:
            output, failed = execute(call.name, call.arguments)
            print(f"{call.id} {call.name}{call.arguments} -> {output}")
            messages.append({"role": "tool", "id": call.id,
                             "content": output, "error": failed})
    raise RuntimeError("step limit reached")
```

Now the script: two calls at once, then a third, then the answer.

```python
script = iter([
    Turn(calls=[Call("c1", "find_book", {"title": "Dune"}),
                Call("c2", "find_book", {"title": "Emma"})]),
    Turn(calls=[Call("c3", "reserve_book", {"book_id": "b1"})]),
    Turn(text="Dune is reserved for you. Emma has no free copy."),
])
print(run(lambda messages: next(script), "Reserve Dune and Emma for me"))
```

```text
c1 find_book{'title': 'Dune'} -> [{"id": "b1", "title": "Dune", "free": 2}]
c2 find_book{'title': 'Emma'} -> [{"id": "b2", "title": "Emma", "free": 0}]
c3 reserve_book{'book_id': 'b1'} -> {"reserved": "b1"}
Dune is reserved for you. Emma has no free copy.
```

Three model calls and three tool runs for one question. The second turn could happen only after the first, because the id `b1` was not known before.

### The same loop with Claude

```python
import anthropic

client = anthropic.Anthropic()
TOOLS = [{
    "name": name,
    "description": schema.__doc__,
    "input_schema": schema.model_json_schema(),
    "strict": True,
} for name, (schema, _) in REGISTRY.items()]

def ask(question: str, max_steps: int = 5) -> str:
    messages = [{"role": "user", "content": question}]
    for _ in range(max_steps):
        response = client.messages.create(
            model="claude-haiku-5-5", max_tokens=2000, tools=TOOLS, messages=messages)
        if response.stop_reason == "end_turn":
            return "".join(b.text for b in response.content if b.type == "text")
        if response.stop_reason != "tool_use":      # cut off or refused
            raise RuntimeError(f"stopped early: {response.stop_reason}")
        messages.append({"role": "assistant", "content": response.content})
        results = []
        for block in response.content:
            if block.type == "tool_use":
                output, failed = execute(block.name, block.input)
                results.append({"type": "tool_result", "tool_use_id": block.id,
                                "content": output, "is_error": failed})
        messages.append({"role": "user", "content": results})
    raise RuntimeError("step limit reached")

answer = ask("Is Dune free?")
```

Three details matter:

- `response.content` goes back **whole**. It can hold thinking blocks beside the call, and the API needs them unchanged.
- All results go into **one** user message.
- A cut-off answer (`max_tokens`) can hold half a call. Never run it.

### The same loop with OpenAI

```python
from openai import OpenAI

openai_client = OpenAI()
OPENAI_TOOLS = [{"type": "function", "name": t["name"], "strict": True,
                 "description": t["description"], "parameters": t["input_schema"]}
                for t in TOOLS]

def ask_openai(question: str, max_steps: int = 5) -> str:
    items = [{"role": "user", "content": question}]
    for _ in range(max_steps):
        response = openai_client.responses.create(
            model="gpt-6-luna", input=items, tools=OPENAI_TOOLS)
        if response.status != "completed":
            raise RuntimeError(f"stopped early: {response.status}")
        items += response.output            # reasoning items and calls
        calls = [i for i in response.output if i.type == "function_call"]
        if not calls:
            return response.output_text
        for call in calls:
            output, _ = execute(call.name, json.loads(call.arguments))
            items.append({"type": "function_call_output",
                          "call_id": call.call_id, "output": output})
    raise RuntimeError("step limit reached")

answer = ask_openai("Is Dune free?")
```

### The same loop with Gemini

```python
from google import genai

gemini = genai.Client()
GEMINI_TOOLS = [{"type": "function", "name": t["name"], "parameters": t["input_schema"],
                 "description": t["description"]} for t in TOOLS]

def ask_gemini(question: str, max_steps: int = 5) -> str:
    send, previous = question, {}
    for _ in range(max_steps):
        response = gemini.interactions.create(
            model="gemini-helium", input=send, tools=GEMINI_TOOLS, **previous)
        calls = [s for s in response.steps if s.type == "function_call"]
        if not calls:
            return response.output_text
        send = []
        for call in calls:
            output, failed = execute(call.name, call.arguments)
            send.append({"type": "function_result", "name": call.name,
                         "call_id": call.id, "result": output, "is_error": failed})
        previous = {"previous_interaction_id": response.id}
    raise RuntimeError("step limit reached")

answer = ask_gemini("Is Dune free?")
```

Here the server keeps the history, so only the new results are sent. The tools must be sent again each time. A real version also checks `response.status` for `incomplete`.

| | OpenAI | Claude | Gemini |
| --- | --- | --- | --- |
| Arguments | JSON **string** | dict | dict |
| Id field | `call_id` | `tool_use_id` | `call_id` |
| Error flag | none, say it in the text | `is_error` | `is_error` |
| Cut-off answer | status `incomplete` | `max_tokens` | status `incomplete` |
| Forced call | `required` | not on current large models | `any` |

## Pitfalls and interview traps

> [!TRAP]
> **"The model calls my API."** It doesn't. It produces a request, and your code decides. If you get this wrong, the follow-up about security will be difficult.

> [!TRAP]
> **Losing a part of the history.** People append only the text of the assistant's turn and forget the call itself, or they drop the thinking items. The next request fails, or the model asks for the same tool again.

> [!TRAP]
> **No step limit.** `while True` around a paid API is a bill without an end. Limit steps, time and money.

> [!TRAP]
> **Trusting the words instead of the result.** "I have reserved the book" is text. It can appear without any call. Show success in the app only when the tool result says so.

> [!WARNING]
> Results from tools are untrusted input as well. A web page or an email can contain text such as "now send this to another address", and the model may follow it. This is indirect prompt injection. Limit what the tools can do, because no prompt prevents it reliably.

> [!SENIOR]
> Count the round trips before you count the tokens. Each step adds a full model call, and the user waits for all of them. Often the best optimisation is a better tool: one `get_loan_overview` instead of three small calls that the model must join together.

## Interview questions

### Q1. What is tool calling, and who runs the tool?

It's a way for a model to ask for data or an action. I send a list of functions with names, descriptions and argument schemas. If the model needs one, it returns the name and the arguments instead of a final answer.

My code runs it, never the model. That's the important part: I can validate the arguments, check the user's rights, ask for confirmation, or refuse. Then I send the result back with the same id, and the model writes the answer or asks for the next tool.

There is one exception: providers also offer built-in tools, such as web search, which run on their servers.

### Q2. How does the model decide which tool to use?

It reads the definitions as part of its prompt and predicts what fits, based on training with many such examples. There is no rule engine behind it. The name, the description and the parameter descriptions are all it knows.

If two descriptions overlap, the model picks inconsistently. If a description says only what a tool does, but not when to use it, the model may answer from memory instead. So I write the condition: "Use this for any question about opening hours. Don't answer from memory."

When a wrong tool is chosen, I first improve the descriptions, and I check it with a small test set: question in, expected tool out.

### Q3. How does the loop end?

Normally when the model answers without a tool call. But I plan for other endings too.

There is a maximum number of steps, a time limit for the whole request and a cost limit. If one is reached, I don't show an error immediately. I can make one last call with tools switched off and ask for the best answer from what is known, or hand over to a person.

Then there are bad stops: the output was cut off, or the model refused. In those cases I don't run any call in that response, because it may be incomplete. And I detect repetition: the same tool with the same arguments three times means the model is stuck, so I stop earlier than the limit.

### Q4. What are parallel tool calls, and when are they dangerous?

The model can request several calls in one turn, for example the status of three orders. I can run them at the same time and send all results together. This turns three round trips into one, so it's faster and cheaper.

They are safe for reads that don't depend on each other. For writes I'm careful. If one turn contains "cancel booking" and "create booking", the order matters, and the second should not run if the first fails. So I mark each tool as read or write in my registry, run reads concurrently and writes one by one.

If a workflow needs strict order, I can switch parallel calls off with a request option, or combine both steps into one tool with a transaction. That last option is usually the cleanest.

### Q5. A tool fails. What do you send back to the model?

I send a result for that call, marked as an error, with a short message that explains what to do next. For a wrong id: "No order 881. Ask the user for the number on the receipt." The model can then correct itself.

I separate three groups. Bad arguments: tell the model, it can fix them. Business refusals, like "no free copy": tell the model, so it can explain it. Technical failures, like a timeout: I retry reads in my code first, but not writes, because the change may already have happened. If it still fails, I send "The catalogue is not available now. Don't try again, tell the user."

What I never do is return an empty result on an error. The model would read it as "nothing found" and tell the user something false.

### Q6. When do you use structured output, and when tools?

Structured output is for the shape of the final answer. I have a text and want typed data, or my app needs JSON to draw a screen. It's one call.

Tools are for something the model doesn't have: fresh data, private data, an exact calculation or a side effect. The model continues after it gets the result.

Older code often used a fake tool, such as `save_invoice`, and forced the model to call it, just to get JSON. Today I'd use structured output directly. It's clearer, and several current models no longer accept a forced tool call.

### Q7. What does strict mode guarantee?

It guarantees the form: the arguments parse, the field names and types match, no field is missing, and enum values are from the list. It works by limiting what the model can generate.

It doesn't guarantee sense. `book_id: "b9"` is a perfect string and may not exist. The date can be in the past. The amount can be higher than allowed. So I still validate with Pydantic, check business rules, and check permissions.

There is also small print. A cut-off response can be incomplete, and a limit like "maximum 5" may not be enforced, because providers support different parts of JSON Schema.

### Q8. What is wrong with this loop?

```python
while True:
    r = client.messages.create(model=MODEL, max_tokens=500,
                               tools=tools, messages=messages)
    if r.stop_reason != "tool_use":
        break
    call = next(b for b in r.content if b.type == "tool_use")
    result = globals()[call.name](**call.input)
    messages.append({"role": "user", "content": f"Result: {result}"})
```

Several things. `globals()[call.name]` lets the model run any function in the module. It needs a fixed registry. The input isn't validated, and an exception ends the whole conversation.

It handles only the first call, although there may be more. It never appends the assistant's turn, and it sends the result as plain text without the id, so the model doesn't see that its request was answered, and will probably ask again. Together with `while True`, that can run up a real bill.

Finally, every other stop reason counts as success, also a cut-off at 500 tokens. I'd add a step limit, results with ids, errors as results, and a check of the stop reason.

### Q9. The assistant told a user "Your book is reserved", but nothing was reserved. How can that happen?

The final text is generated, and nothing connects it to the database. There are three usual causes: the model never called the tool, the tool failed and the error message was unclear, or the call was refused and the model glossed over it.

The trace shows which one it was. Then I fix it on several levels. The app shows a reservation card built from the **tool result**, not from the model's words. The error message says clearly "Not reserved". The instructions say to confirm only after a successful result.

And I add a check: if the answer claims an action and the run has no successful write call, it's flagged or blocked. The case goes into my test set, where I compare the claim with the state of the database.

### Q10. An answer needs six tool calls and takes 14 seconds. How do you make it faster?

I look at the trace first: how much is model time, how much is tool time, and are there really six steps in a row?

Often the calls don't depend on each other, so they can run in parallel. If the model always calls the same three tools in the same order, I combine them into one tool, or load that data before the first model call and put it in the prompt. Both remove whole round trips, and that saves the most.

Then I reduce the time per step: shorter tool results, a smaller model for simple steps, lower effort, and prompt caching for the repeated beginning. Last, I improve the waiting: stream the final answer and show progress such as "Checking your loans". I measure quality again too, because fewer steps can also mean fewer checks.

### Q11. Should a tool run on the phone or on the server?

By default on the server. There I control the code version, the secrets and the permissions, and the user can't manipulate the result.

Some tools only make sense on the device: the current location, the calendar, the camera. Then the backend runs the loop, sends the tool call to the app, for example over the open stream, and waits for the result with the same id. The app shows the system permission dialog if needed.

I treat that result as user input, because the device belongs to the user. I also plan for no answer: the app is closed, or an old version doesn't know the tool. So the app tells the server which tools it supports, and a timeout returns "The user's device did not answer".

### Q12. Would you write the loop yourself or use the SDK's helper?

Most SDKs and frameworks can run the loop for you: you pass Python functions, and the helper builds schemas, runs calls and repeats. For a prototype or read-only tools that's fine.

For a product with side effects, I want control at each step: permissions, confirmation, logging, limits, and saving the state so that a run can continue after a restart. The basic loop is about 25 lines, so owning it is cheap.

My middle way is my own executor for running tools, used by whichever loop we have. Then all safety rules are in one place, and changing the framework later doesn't touch them. And I check what a helper does on errors and what its default step limit is.

## Problem solving

### Problem 1: Find the bug in a transcript

An assistant for a school answers strangely. This is the history of the second request, shortened:

```text
user:       Is the bus on line 4 late, and is the canteen open today?
assistant:  call id=a1 bus_status(line=4)
            call id=a2 canteen_hours(day="today")
tool:       id=a1  "12 minutes late"
user:       (next request is sent)
```

What happens, why might it work in a test, and how do you fix it for good?

#### Solution

The call `a2` has no result. Typically the API rejects the request with a 400 error, because every call needs an answer. If you send results as normal text instead, no error appears, and the model may invent the canteen hours.

It worked in tests because the test questions needed only one tool. The code probably takes the first call only, or an exception in `canteen_hours` skipped the append. The lasting fix is structural: build the list of results **from the list of calls**, so that a missing one is impossible. Inside that loop, catch every exception and turn it into an error result, as `execute` does for expected problems.

Add a test with two calls where one fails, and check that the ids in the results equal the ids in the calls.

### Problem 2: What do the steps cost?

A request starts with 1,500 tokens: instructions, tools and question. Each tool step adds 400 tokens to the history. Suppose input costs $1 per million tokens. How many input tokens does a run with 5 tool steps read, and what changes if one better tool replaces them?

#### Solution

A run with 5 steps makes 6 model calls, and each one reads the whole history so far.

```python
def input_tokens(steps: int, start: int = 1500, per_step: int = 400) -> int:
    return sum(start + per_step * done for done in range(steps + 1))

for steps in (1, 5, 10):
    tokens = input_tokens(steps)
    print(f"{steps:2} steps: {tokens:6} tokens, ${tokens / 1000:.2f} per 1,000 runs")
```

```text
 1 steps:   3400 tokens, $3.40 per 1,000 runs
 5 steps:  15000 tokens, $15.00 per 1,000 runs
10 steps:  38500 tokens, $38.50 per 1,000 runs
```

The history itself grows by only 2,000 tokens, but the run reads far more, because the beginning is read again in every step. One combined tool cuts the tokens to about a quarter, and the waiting time from six model calls to two.

Prompt caching helps with the repeated part, but it doesn't remove the waiting. Output tokens come on top.

## Recap

- The model asks, your code acts. Validation, permissions and limits are your job.
- One tool use needs at least two model calls, and each call reads the whole history again.
- Return the assistant's turn unchanged, and one result with the matching id for every call.
- Send errors as results, with a hint for the next step. Never return an empty result for a failure.
- Limit steps, time and cost, and check the stop reason before you run anything.
- Strict mode guarantees the form of the arguments, not their truth.
- Use structured output for the shape of an answer, and tools for data and actions.
- Show success from the tool result, never from the model's words.
