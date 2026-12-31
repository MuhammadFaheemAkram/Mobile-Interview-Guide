---
title: LangGraph in Practice
summary: "Build a claims process as a graph: state and reducers, routing, saved state, approval pauses, parallel work, limits, create_agent with middleware, and tests."
level: advanced
tags: [ai, agents, langgraph, langchain, state-machine]
checked: 2026-12-23
---

## Overview

**LangGraph** is a Python library for processes that have several steps, where some steps call a model and some wait for a person. You draw the process as a **graph**: boxes for the steps, arrows for what comes next. The library runs it and saves the state after each step.

Take a delivery company. A customer reports a damaged parcel. Somebody checks the photos, small claims are paid at once, large ones need a manager, and the manager may answer tomorrow. In plain code, the "answer tomorrow" part is hard: the process must stop, remember everything and continue later, perhaps after a deployment. That is what LangGraph is good at.

Interviewers ask about it because its typical bugs are instructive: a step that runs twice, a list that is overwritten, an agent that never stops. You can explain all three only if you understand how it works.

> [!NOTE]
> **Coming from mobile or backend:** it's a state machine with a reducer, as in BLoC, Redux or TCA. Nodes don't change the state directly. They return an update, and a reducer merges it. The new part is that the state is saved after each step, so a machine can sleep for days.

## How it works under the hood

### Four words

- **State**: a typed dictionary that all steps share, for example the parcel, its value and a log.
- **Node**: a function. It gets the state and returns only the keys it wants to change.
- **Edge**: an arrow to the next node. A **conditional edge** is a function that chooses the arrow.
- **Checkpointer**: the storage that saves the state after each step.

Here is the graph that we will build:

```mermaid
flowchart TD
  A["inspect"] --> B{"decide"}
  B -->|"not damaged"| C["reject"]
  B -->|"up to $200"| D["pay"]
  B -->|"over $200"| E["manager"]
  E -->|yes| D
  E -->|no| C
```

A node can contain anything: a model call, a database query, plain Python. A graph without any model is fine too.

### Execution in steps

LangGraph works in rounds, called **super-steps**. In one round, all nodes that are ready run, in parallel if there are several. Then their updates are merged into the state, the state is saved, and the next round begins.

Two consequences explain most of the behaviour:

1. Nodes of the same round don't see each other's updates.
2. If something crashes, work continues from the last finished round, not from the middle of a node.

### Reducers

A **reducer** says how a new value joins the old one. Without a reducer, the new value **replaces** the old one. With `Annotated[list[str], operator.add]`, new items are **appended**.

Two parallel nodes that write the same key without a reducer cause an `InvalidUpdateError`. That is good: a silent loss of one result would be worse.

### Threads and checkpoints

Each run of a process has a **thread id**, a text you choose, such as `claim-1042`. (It has nothing to do with operating system threads.) All checkpoints of the process are stored under it.

| Checkpointer | Use |
| --- | --- |
| `InMemorySaver` | Tests. Lost when the process ends |
| `SqliteSaver` | Local tools, one machine |
| `PostgresSaver`, `AsyncPostgresSaver` | Production, in the package `langgraph-checkpoint-postgres` |

A checkpointer remembers **one** thread. Facts that should live across threads, such as a customer's language, go into a separate `store` or, simpler, into your own tables.

### How a pause works

A node calls `interrupt(question)`. The run stops, the state is saved, and the caller gets the question. Later you call the graph again with `Command(resume=answer)` and the same thread id.

Now the detail that interviewers like to ask about: on resume, the node runs **again from its first line**. This time `interrupt` returns the answer instead of stopping. So code above the `interrupt` runs twice.

## Code examples

### Step 1: State, nodes and routing

```python
import operator
from typing import Annotated, Literal, TypedDict
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, interrupt

class Claim(TypedDict, total=False):
    report: str
    value: int
    damaged: bool
    decision: str
    log: Annotated[list[str], operator.add]      # append, don't replace

def inspect(state: Claim) -> dict:
    damaged = "broken" in state["report"]        # a model call in real life
    return {"damaged": damaged, "log": ["inspected"]}

def decide(state: Claim) -> Literal["pay", "manager", "reject"]:
    if not state["damaged"]:
        return "reject"
    return "manager" if state["value"] > 200 else "pay"

def pay(state: Claim) -> dict:
    return {"decision": "paid", "log": ["paid"]}

def reject(state: Claim) -> dict:
    return {"decision": "rejected", "log": ["rejected"]}
```

Notice who decides. A model may look at the photo and fill in `damaged`. But the $200 rule is normal code in `decide`, so no clever text in a report can change it.

### Step 2: The pause

This node combines an update and the next step in one `Command`:

```python
def manager(state: Claim) -> Command[Literal["pay", "reject"]]:
    print("manager node starts")
    ok = interrupt({"question": f"Pay ${state['value']}?", "report": state["report"]})
    return Command(update={"log": [f"manager said {'yes' if ok else 'no'}"]},
                   goto="pay" if ok else "reject")

builder = StateGraph(Claim)
for node in (inspect, manager, pay, reject):
    builder.add_node(node)
builder.add_edge(START, "inspect")
builder.add_conditional_edges("inspect", decide)
builder.add_edge("pay", END)
builder.add_edge("reject", END)
graph = builder.compile(checkpointer=InMemorySaver())

small = graph.invoke({"report": "broken lamp", "value": 50},
                     {"configurable": {"thread_id": "claim-1"}})
print(small["decision"], small["log"])    # -> paid ['inspected', 'paid']
```

Now a large claim. The first call stops, and the second continues:

```python
config = {"configurable": {"thread_id": "claim-2"}}
paused = graph.invoke({"report": "broken TV", "value": 900}, config)
print(paused["__interrupt__"][0].value["question"])
print("waiting at", graph.get_state(config).next)

done = graph.invoke(Command(resume=True), config)      # maybe hours later
print(done["log"])
```

```text
manager node starts
Pay $900?
waiting at ('manager',)
manager node starts
['inspected', 'manager said yes', 'paid']
```

"manager node starts" appears twice. If that line were "send an email to the manager", they would get two emails. Put side effects **after** the `interrupt`, or in a node before it.

### Step 3: After a crash

Nodes fail: an SMS service is down, a model times out. Here `notify` fails the first time.

```python
import operator
from typing import Annotated, TypedDict
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import START, StateGraph

class State(TypedDict):
    log: Annotated[list[str], operator.add]

calls = []

def book_pickup(state: State) -> dict:
    calls.append("book")
    return {"log": ["pickup booked"]}

def notify(state: State) -> dict:
    calls.append("notify")
    if calls.count("notify") == 1:
        raise ConnectionError("SMS service is down")
    return {"log": ["customer informed"]}

builder = StateGraph(State).add_node(book_pickup).add_node(notify)
builder.add_edge(START, "book_pickup").add_edge("book_pickup", "notify")
graph = builder.compile(checkpointer=InMemorySaver())
config = {"configurable": {"thread_id": "p-7"}}
try:
    graph.invoke({"log": []}, config)
except ConnectionError as error:
    print("failed:", error, "| next:", graph.get_state(config).next)
print(graph.invoke(None, config)["log"])      # None means: continue
print(calls)
```

```text
failed: SMS service is down | next: ('notify',)
['pickup booked', 'customer informed']
['book', 'notify', 'notify']
```

The pickup was booked once, because that step was already saved. The input `None` means "no new input, continue this thread".

For short problems you don't need this. Give the node its own retry: `add_node(notify, retry_policy=RetryPolicy(max_attempts=3))`, with `RetryPolicy` from `langgraph.types`. Pass `retry_on` as well. By default some errors are never retried, and Python's own `TimeoutError` is one of them.

But be exact in an interview: this isn't "exactly once". If the process dies **inside** `book_pickup`, after the booking and before the save, the node runs again. So each node with a side effect still needs an idempotency key, for example the thread id plus the node name, and a counter if the node is in a loop.

### Step 4: Parallel work with `Send`

A claim has a variable number of photos. `Send` starts one copy of a node per item, each with its own small input.

```python
import operator
from typing import Annotated, TypedDict
from langgraph.graph import END, START, StateGraph
from langgraph.types import Send

class Batch(TypedDict):
    photos: list[str]
    findings: Annotated[list[str], operator.add]     # needed: parallel writers
    summary: str

def fan_out(state: Batch) -> list[Send]:
    return [Send("look", {"photo": photo}) for photo in state["photos"]]

def look(task: dict) -> dict:
    return {"findings": [f"{task['photo']}: scratch"]}      # a vision model call

def summarise(state: Batch) -> dict:
    return {"summary": f"{len(state['findings'])} photos, all with damage"}

builder = StateGraph(Batch).add_node(look).add_node(summarise)
builder.add_conditional_edges(START, fan_out, ["look"])
builder.add_edge("look", "summarise").add_edge("summarise", END)
photos = {"photos": ["front", "back", "label"], "findings": []}
result = builder.compile().invoke(photos, {"max_concurrency": 2})
print(result["findings"])    # -> ['front: scratch', 'back: scratch', 'label: scratch']
print(result["summary"])     # -> 3 photos, all with damage
```

`summarise` runs once, after all copies are done. `max_concurrency` protects you from the provider's rate limit when a customer uploads 60 photos. If the list is empty, nothing is sent and `summarise` never runs, so handle that case in `fan_out`.

### Step 5: Limits

A graph may contain a loop, for example "write, check, write again". The library stops it after `recursion_limit` steps and raises `GraphRecursionError`. In current versions the default is **10,007**, so in practice there's no limit until you set one:

```python
graph.invoke(inputs, {"recursion_limit": 25, "configurable": {"thread_id": "claim-9"}})
```

An exception is an emergency brake. For normal control, count in the state and route to a good ending: after 3 tries, go to a "hand over to a person" node. Problem 2 builds exactly that.

### Step 6: The ready-made agent

For the standard loop, "model calls tools until it's done", you don't draw a graph. LangChain's `create_agent` builds one. **Middleware** adds behaviour around the model and tool calls, like middleware in a web framework.

```python
from langchain.agents import create_agent
from langchain.agents.middleware import (HumanInTheLoopMiddleware,
                                         ModelCallLimitMiddleware)
from langchain_core.language_models.fake_chat_models import GenericFakeChatModel
from langchain_core.messages import AIMessage
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.types import Command

class ScriptedModel(GenericFakeChatModel):       # fixed replies, no key
    def bind_tools(self, tools, **kwargs):
        return self

def refund(parcel: str, amount: int) -> str:
    """Refund the customer for a lost or damaged parcel."""
    return f"refunded ${amount} for {parcel}"

want = {"name": "refund", "args": {"parcel": "P-7", "amount": 40}, "id": "c1"}
model = ScriptedModel(messages=iter([AIMessage("", tool_calls=[want]),
                                     AIMessage("Your $40 is on its way.")]))
agent = create_agent(
    model,                                       # real use: "openai:gpt-6-luna"
    tools=[refund], system_prompt="You help customers of a delivery company.",
    middleware=[ModelCallLimitMiddleware(run_limit=6),
                HumanInTheLoopMiddleware(interrupt_on={"refund": True})],
    checkpointer=InMemorySaver())
```

A real `refund` also checks in code that the parcel belongs to this customer and that the amount is allowed. The approval works like the pause from Step 2, because it is the same mechanism:

```python
config = {"configurable": {"thread_id": "chat-5"}}
question = {"messages": [{"role": "user", "content": "Parcel P-7 arrived broken."}]}
out = agent.invoke(question, config)
print(out["__interrupt__"][0].value["action_requests"][0]["args"])

out = agent.invoke(Command(resume={"decisions": [{"type": "approve"}]}), config)
for message in out["messages"][-2:]:
    print(type(message).__name__, "|", message.content)
```

```text
{'parcel': 'P-7', 'amount': 40}
ToolMessage | refunded $40 for P-7
AIMessage | Your $40 is on its way.
```

For a "no", send `{"type": "reject", "message": "Too late"}`, and the model reads the reason. There is ready middleware for other needs too: summaries of long chats, personal data, tool retries, a fallback model. Read what each one adds to your prompt or your bill.

### Step 7: Production storage

The code stays the same, and only the checkpointer changes. This part needs an extra package:

```python
from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver

async with AsyncPostgresSaver.from_conn_string(DATABASE_URL) as saver:
    await saver.setup()                     # creates or updates its tables
    graph = builder.compile(checkpointer=saver)
    await graph.ainvoke({"report": text, "value": value},
                        {"configurable": {"thread_id": f"claim-{claim_id}"}})
```

In FastAPI, open the saver in the lifespan function and compile the graph once.

Keep your **business data** in your own tables as well. The checkpoint tables are the library's memory. Their format can change with a version, and you can't easily ask them "all open claims over $500".

### Step 8: Tests

Nodes and routing functions are plain functions, so test them directly. Then test one path per arrow through the whole graph.

```python
import pytest

@pytest.mark.parametrize("damaged, value, expected", [
    (False, 900, "reject"), (True, 200, "pay"), (True, 201, "manager")])
def test_routing(damaged, value, expected):
    assert decide({"damaged": damaged, "value": value}) == expected

def test_manager_says_no():
    app = builder.compile(checkpointer=InMemorySaver())
    config = {"configurable": {"thread_id": "t"}}
    app.invoke({"report": "broken TV", "value": 900}, config)
    end = app.invoke(Command(resume=False), config)
    assert end["decision"] == "rejected"

test_manager_says_no()
```

Look at the limits in the first test: 200 and 201. Most routing bugs live exactly there.

## Pitfalls and interview traps

> [!TRAP]
> **Side effects before `interrupt`.** The node restarts from the top on resume, so an email or a charge above the line happens twice.

> [!TRAP]
> **A broad `except Exception` around `interrupt`.** The pause works by raising a special exception. If you catch it, the graph runs on, and nobody is asked.

> [!TRAP]
> **Returning the whole state from a node.** With an appending reducer, `return state` adds the old list to itself, so the log doubles. Return only what's new.

> [!TRAP]
> **Reusing a thread id.** A new input on a finished thread doesn't start fresh: the old log and values are still there. One process, one id.

> [!TRAP]
> **"The recursion limit is 25."** That was true for years. Now it's 10,007 by default, and `create_agent` sets 9,999. Always pass your own.

> [!WARNING]
> Checkpoints are loaded back into Python objects, so whoever can write to that table may be able to attack your process. In 2026 LangGraph fixed a security problem of this kind (CVE-2026-28277, fixed in 1.0.10). Keep the library updated and give the database role access only to what it needs.

## Interview questions

### Q1. What is LangGraph, and when do you use it?

It's a library that runs a process as a graph with shared, saved state. Nodes are functions, edges say what comes next, and a checkpointer stores the state after each step.

I use it when at least one of these is true: the process waits for people, it must survive a restart, or it mixes fixed steps with steps where a model decides. An insurance claim or a refund with approval is a good example.

I don't use it for a single model call or a short chain of three functions. Plain Python is easier to read and debug there. For the usual tool loop I'd use a ready agent, `create_agent` or another library, and I'd draw my own graph only when the flow is special.

### Q2. What is a reducer, and what happens without one?

A reducer is the function that merges a node's update into the state. Without one, the new value replaces the old one. That's right for something like `decision`, where only the last value counts.

For a list that several nodes add to, I need a reducer such as `operator.add`, or `add_messages` for chat messages, which also replaces a message with the same id. Otherwise the second node deletes the work of the first.

If two nodes run in the same step and write the same key without a reducer, LangGraph raises an error, since it can't know the right order. I like that behaviour. It's the same idea as in Redux or BLoC: the merge rule is explicit and in one place.

### Q3. What does the checkpointer do?

It saves the state after each step under a thread id. That gives me four things: a pause for a person, continuing after a crash, a conversation that remembers earlier messages, and a history that I can inspect when a customer complains.

In tests I use the in-memory one, and in production the Postgres one. There is a durability setting per call: save at the end, while the next step runs, or before the next step. The last is the safest and the slowest. I'd choose it for steps with money.

What it doesn't do: it isn't long-term memory across threads, and it doesn't replace my own tables. My claims table stays the source of truth for the business.

### Q4. What is wrong with this node?

```python
def approve(state: Claim) -> dict:
    ticket = create_ticket(state["report"])
    send_email(MANAGER, f"Please decide on ticket {ticket}")
    ok = interrupt({"ticket": ticket})
    return {"decision": "paid" if ok else "rejected"}
```

When the manager answers, the node starts again from its first line. So a second ticket is created and a second email is sent, and the email points to a different ticket. In a demo nobody notices, because everything still finishes.

I'd split it. A node `open_ticket` creates the ticket and sends the email, and stores the ticket number in the state. After it, a node `wait_for_manager` contains only the `interrupt`. The first node is saved before the pause, so it doesn't run again on resume.

It can still run twice if the process dies in the middle. So `create_ticket` gets an idempotency key made from the thread id.

### Q5. Does LangGraph give you exactly-once execution?

No. It gives me at-least-once per node: a node that finished and was saved doesn't run again, but one that was interrupted in the middle does. If my node charged a card and then the machine died before the save, the retry charges again.

So I combine it with idempotent side effects. The payment gets a key made from the claim id, and the provider ignores the second call. For my own database, I use a unique constraint.

Small nodes help too. If one node does one side effect, the window for a double run is small and the recovery is easy to understand. A node that calls three services and then fails is the difficult case.

> [!SENIOR]
> One sentence shows that you understand this: "Durable execution makes the **process** reliable. Idempotency makes the **effects** correct. You need both."

### Q6. How do you handle an approval that takes three days?

The run pauses with `interrupt`, so no process or connection waits. My API stores a row in an approvals table with the thread id, the question, who may decide and an expiry time. The manager sees it in the app or gets a push message.

When they decide, the endpoint checks the user, marks the row as used in one atomic update, and starts a background job that resumes the graph. The atomic update stops a double tap from resuming twice.

After three days the facts may have changed, so the next node checks them again: is the claim still open, has it been paid some other way? A scheduled job finds expired approvals and resumes them with "no answer", which goes to its own ending. Without that job, threads stay open forever.

### Q7. How do you deploy a new version while threads are paused?

Carefully, because the saved state belongs to the old graph. Adding an optional state key or a new node is usually fine. Renaming or removing the node where a thread waits is not. In version 1.3 the resume finds nothing to run and ends quietly, without an error, so the claim is simply lost.

So first I query how many threads are waiting, and where. My rules are: new keys have defaults, old nodes stay until no thread needs them, and a real redesign becomes a new graph with a version in the thread's record. New claims start on version 2, and old ones finish on version 1.

I add a test that loads a stored checkpoint of the previous version and resumes it on the new code. It's the same discipline as database migrations, or as reading an old app version's local data after an update.

### Q8. Your agent sometimes runs for minutes and costs $4 per request. What do you check?

I look at a trace of one bad run and count steps per node. Usually it's a loop: "write, critique, rewrite" with a critic that is never satisfied, or a tool that returns an empty result and is called again and again.

Then I check the limits. If nobody set them, the default of about 10,000 steps means there is no brake. As a first fix today I set a recursion limit near the normal maximum, plus a limit on model calls and a time limit for the whole run.

Then the real fix: the critic gets clear criteria and at most two rounds, counted in the state, and after that the graph goes to a person or returns the best draft. I also alert on steps per run, so the next loop is found in an hour and not on the invoice.

### Q9. `create_agent` or your own graph?

I start with `create_agent` if the flow is "the model uses tools until it's done". It's tested, it streams, and middleware covers the common needs: approval, limits, summaries, fallback.

I draw a graph when the business has an order that a model must not change. For example: identity check first, then the claim, then payment. In a graph that order is guaranteed by the edges. In a free agent it's only a sentence in the prompt.

Often it's a mix: a graph for the process, and inside one node a small agent that may use three read-only tools to collect facts. That gives freedom where it's useful and control where it matters. It also keeps the expensive part small.

### Q10. How do you test a LangGraph application?

At four levels. Routing functions and nodes are plain functions, so most tests are simple unit tests, with extra attention to the limit values. Model calls sit behind a function that I can replace with a fake.

Then whole-graph tests with the in-memory checkpointer: one test per path, and for each pause a yes, a no and an expiry. I also test a crash: a node fails once, I invoke with `None`, and I check that earlier side effects didn't run again.

Third, one or two tests with the real Postgres checkpointer: pause, start a new process, resume. Problems with connections, set-up and saved types appear only there.

Last, evals with the real model for the nodes that use one. I evaluate each node alone first, since a whole-graph score doesn't tell me where the error is.

### Q11. LangGraph or Temporal?

Both keep a long process alive. Temporal is a general workflow engine: strong guarantees, timers, retries, versioning, several languages, and it's proven for payments and orders. The price is another service to run or buy, and rules about what workflow code may do.

LangGraph is a library in my Python process with a table in my Postgres. It knows about AI things: message state, streaming tokens, tool approval. It's lighter, but timers, scheduling and workers are my job.

For a small product with approvals and a few steps, LangGraph with Postgres and a job queue is enough. If the company already uses Temporal, or the process moves serious money across many systems, I'd let Temporal own the process, and the agent becomes one activity in it.

### Q12. A team wants to rewrite a working 300-line Python workflow in LangGraph. Your opinion?

I'd ask which problem it solves. If the answer is "it's the standard" or "the diagram looks nice", I'd say no. The code works, people understand it, and a rewrite brings new bugs and a new dependency.

I'd say yes if they have pain that the library removes: lost work after restarts, home-made pause tables with bugs, or a flow that changes every week and that nobody can draw any more.

Then I'd do it in one place first. Move the approval part, run it for two weeks, and compare failures and the time to make a change. The functions stay as they are, since nodes are only functions. If the trial shows no gain, we've lost two weeks and not a quarter.

> [!SENIOR]
> Name what stays the same after the rewrite: prompts, tools, evals and answer quality. It sets the right expectation for a client who hopes that a new framework will make the answers better.

## Problem solving

### Problem 1: The list that disappears

A reviewer adds two checks that run in parallel. The graph crashes with `InvalidUpdateError`. A colleague "fixes" it by running the checks one after the other. Now the crash is gone, but the result shows only one finding. Explain both, and fix it.

```python
class Review(TypedDict):
    findings: list[str]

def check_address(state): return {"findings": ["address ok"]}
def check_weight(state): return {"findings": ["weight differs"]}
```

#### Solution

`findings` has no reducer. In parallel, two nodes write one key in the same step, and the library refuses. In sequence, each write is legal, so the second **replaces** the first. The crash was the better behaviour, because the sequential version loses data silently.

One annotation fixes both:

```python
import operator
from typing import Annotated, TypedDict
from langgraph.graph import START, StateGraph

class Review(TypedDict):
    findings: Annotated[list[str], operator.add]

def check_address(state): return {"findings": ["address ok"]}
def check_weight(state): return {"findings": ["weight differs"]}

builder = StateGraph(Review).add_node(check_address).add_node(check_weight)
builder.add_edge(START, "check_address").add_edge(START, "check_weight")
print(builder.compile().invoke({"findings": []}))
# -> {'findings': ['address ok', 'weight differs']}
```

Now the checks can run in parallel again. In a review, look at every state key and ask: "Can more than one node write this?" If yes, it needs a reducer.

### Problem 2: Three tries, then a person

A graph writes a reply to an angry customer, and a checker accepts or refuses it. Today it can loop forever. Change it so that it stops after three tries and goes to a person, without an exception.

#### Solution

Count in the state, and let a routing function choose the ending.

```python
from typing import Literal, TypedDict
from langgraph.graph import END, START, StateGraph

class Mail(TypedDict, total=False):
    tries: int
    draft: str
    accepted: bool
    result: str

def write(state: Mail) -> dict:
    tries = state.get("tries", 0) + 1
    return {"tries": tries, "draft": f"draft {tries}"}        # a model call

def check(state: Mail) -> dict:
    return {"accepted": "sorry" in state["draft"]}            # never true here

def after_check(state: Mail) -> Literal["write", "handover", "__end__"]:
    if state["accepted"]:
        return END
    return "write" if state["tries"] < 3 else "handover"

def handover(state: Mail) -> dict:
    return {"result": f"person needed, last text: {state['draft']}"}

builder = StateGraph(Mail).add_node(write).add_node(check).add_node(handover)
builder.add_edge(START, "write").add_edge("write", "check")
builder.add_conditional_edges("check", after_check).add_edge("handover", END)
state = builder.compile().invoke({}, {"recursion_limit": 20})
print(state["tries"], "|", state["result"])
# -> 3 | person needed, last text: draft 3
```

The recursion limit stays as an emergency brake. The person gets the last draft, so the work isn't lost. One improvement for real use: pass the checker's **reason** back to `write`, because without it the model writes a similar draft three times.

## Recap

- LangGraph runs a process as nodes and edges over a shared state, and saves the state after each step.
- Use it for pauses, restarts and mixed flows. Plain Python is better for short, fixed steps.
- A key without a reducer is replaced. Parallel writers need a reducer.
- `interrupt` pauses, `Command(resume=...)` continues, and the node starts again from its top.
- A finished node doesn't run again after a crash, but an unfinished one does. Side effects must be idempotent.
- Set your own `recursion_limit`, and count tries in the state for a good ending.
- `create_agent` with middleware covers the standard tool loop. Draw a graph when the order must be guaranteed.
- One thread id per process. Business data stays in your own tables.
- Paused threads belong to old code, so change nodes and state as carefully as a database schema.
