---
title: Agent Frameworks Compared
summary: "What an agent framework gives you, how Pydantic AI, LangGraph, the provider SDKs and others differ, and how to choose one or none without getting locked in."
level: advanced
tags: [ai, agents, frameworks, architecture]
checked: 2026-12-23
---

## Overview

An **agent** is a program in which a model decides the next step: it asks for a tool, your code runs it, the model reads the result, and so on until the task is done. The Building an Agent Loop from Scratch topic writes that loop by hand, in well under 100 lines.

An **agent framework** is a library that gives you the loop ready-made, plus the parts around it: typed output, retries, limits, saved state, approvals, tracing.

Think of a kitchen. You can cook with one pan and a knife. A fully equipped kitchen is faster for a restaurant, but you must learn where everything is, and you can't easily move it to another house. For one omelette, the pan is better.

Interviewers ask "which framework would you use?" to see whether you choose by need or by fashion. A weak answer names a product. A strong answer names the **problem** first: "I need to pause for approval and continue tomorrow, so I want saved state".

> [!NOTE]
> **Coming from mobile or backend:** it's the same debate as state management in Flutter. `setState` is fine for a small screen, BLoC or Riverpod pays off with a team and many states, and a bad choice hurts most when it leaks into every file.

## How it works under the hood

### What is really in the box

| Part | What it means | Hard to write yourself? |
| --- | --- | --- |
| Tool loop | Call, run tool, call again | No |
| Tool schemas | Python function to JSON Schema | No, with Pydantic |
| Typed output with retry | Invalid answer goes back to the model | Medium |
| Provider adapters | One interface for several APIs | Medium, and tedious |
| Durable state | Save after each step, continue later | Yes |
| Human approval | Pause, ask, resume | Yes |
| Streaming with tools | Text and tool events in one stream | Yes |
| Tracing | See each step, tokens and time | Medium |

Read the last column as a buying guide. If you need only the "No" rows, you don't need a framework. If you need two or three "Yes" rows, a framework saves weeks.

### Two shapes

Most libraries follow one of two ideas.

- **Agent as an object.** You describe the model, instructions, tools and output type. The library runs the loop. Pydantic AI, the OpenAI Agents SDK and LangChain's `create_agent` work like this. Little code, less control over the order of steps.
- **Agent as a graph.** You define steps (nodes) and the paths between them (edges), and some steps call a model. LangGraph works like this, and Google ADK 2 and Microsoft Agent Framework have a graph or workflow engine too. More code, more control, and a natural place to save state.

```mermaid
flowchart TD
  A{"Does code know the steps?"} -->|yes| B["Plain Python, model calls inside"]
  A -->|no| C{"Pause for hours or resume after a crash?"}
  C -->|no| D["Bare loop or agent object"]
  C -->|yes| E["Graph with saved state, or a workflow engine"]
```

A **workflow engine**, such as Temporal, is a third way: it makes normal code durable, and the agent runs inside it. The Human Approval and Durable Execution topic covers that.

### The main options in December 2026

| Framework | Main idea | Choose it when |
| --- | --- | --- |
| **No framework** | Provider SDK plus your loop | One agent, few tools, one provider |
| **Pydantic AI** | Typed agents, FastAPI-like style | Typed Python services, easy tests, several providers |
| **LangGraph** | Graph with state, checkpoints, pauses | Long or branching processes with approvals |
| **LangChain** | `create_agent` plus middleware, on LangGraph | A standard loop with ready-made extras |
| **OpenAI Agents SDK** | Few parts: agents, handoffs, guardrails | OpenAI-first apps |
| **Google ADK** | Agents on a workflow engine, many languages | Google Cloud and Gemini teams |
| **Claude Agent SDK** | Claude Code as a library | Agents that work with files and a shell |
| **CrewAI** | Agents with roles, inside flows | Role-based prototypes, teams that like that model |
| **LlamaIndex** | Data connectors, indexes, query engines | Document-heavy apps |
| **Microsoft Agent Framework** | Joins Semantic Kernel and AutoGen | .NET and Azure teams |

Some notes that matter in an interview:

- **LangChain and LangGraph** come from the same company. LangGraph is the low-level engine and works alone. LangChain 1.x is the higher layer on top. Much older code uses "chains", which moved to a package called `langchain-classic`.
- **AutoGen** is history for new projects. Microsoft asks its users, and those of Semantic Kernel, to move to Agent Framework.
- **The Claude Agent SDK** brings a full coding agent with file, shell and web tools. That is powerful for developer tools, and far too much for an FAQ bot.
- **DSPy** is often in the same list, but it solves another problem: it improves prompts automatically against your metric.

### Defaults are decisions

Each library has an opinion about when a runaway agent stops. The difference is large:

| Library | Default stop |
| --- | --- |
| Your own loop | None, unless you write one |
| OpenAI Agents SDK | 10 turns |
| Pydantic AI | 50 model requests |
| LangGraph | 10,007 steps |
| LangChain `create_agent` | 9,999 steps |

In older LangGraph versions the default was 25, and many articles still say so. The lesson is general: **set your own limit** and test it. Never rely on a default that you haven't read.

### What you pay for a framework

- **Hidden prompts.** Some libraries add their own text to your instructions. You pay for those tokens, and they can cause behaviour that you can't explain.
- **Hidden calls.** Retries, summaries and planning steps are extra model calls. One user question can become six.
- **Fast change.** These libraries are young. Pydantic AI and Google ADK both released a breaking version 2 in 2026, and the OpenAI Agents SDK is still at 0.x.
- **A bigger attack surface.** More packages see your keys and data. In 2026 LangGraph had a security fix for unsafe loading of saved state. A framework needs the same updates as a web server.
- **Lock-in.** This is less about prompts and more about **saved state** and tracing formats. A paused run saved by one library can't be continued by another.

### Visual tools

**n8n**, Zapier and Make let you build automations by connecting boxes, and they have AI steps too. For "when an email arrives, extract the invoice and add a row", they are often the right answer, and a client can read the flow.

They become hard when you need tests, code review, complex branches or careful error handling. The Automations and Integrations topic compares both ways.

## Code examples

A travel agency wants an assistant that answers baggage questions with one tool. Here is the same agent three times. All of them run with a scripted fake model, so you can compare the code without a key.

### The tool is plain Python

```python
LIMITS = {"SkyLine": 23, "AirNova": 15}

def baggage_limit(airline: str) -> str:
    """Checked baggage limit of an airline, in kg."""
    if airline not in LIMITS:
        return f"Unknown airline. Known: {', '.join(LIMITS)}"
    return f"{LIMITS[airline]} kg"

print(baggage_limit("AirNova"))      # -> 15 kg
```

It has no decorator and no framework import. Remember this: it's the main defence against lock-in.

### Version 1: no framework

```python
from typing import Callable

def run_agent(model: Callable, tools: dict[str, Callable], question: str,
              max_steps: int = 5) -> str:
    messages = [{"role": "user", "content": question}]
    for _ in range(max_steps):
        reply = model(messages)
        messages.append(reply)
        if "tool" not in reply:
            return reply["content"]
        result = tools[reply["tool"]](**reply["args"])
        messages.append({"role": "tool", "content": result})
    raise RuntimeError(f"No answer after {max_steps} steps")

def fake_model(messages: list[dict]) -> dict:
    if messages[-1]["role"] == "tool":
        return {"content": f"You may bring {messages[-1]['content']}."}
    return {"tool": "baggage_limit", "args": {"airline": "AirNova"}}

print(run_agent(fake_model, {"baggage_limit": baggage_limit}, "Bag limit on AirNova?"))
# -> You may bring 15 kg.
```

Everything is visible: the messages, the limit, the order. What's missing is also clear: argument validation, tool errors, streaming, a real provider adapter and saved state. If the list of missing things that you **need** grows, that is the moment to look at a library.

### Version 2: Pydantic AI

```python
from pydantic_ai import Agent, UsageLimits
from pydantic_ai.messages import ModelResponse, TextPart, ToolCallPart
from pydantic_ai.models.function import FunctionModel

def script(messages, info) -> ModelResponse:
    if len(messages) == 1:
        call = ToolCallPart("baggage_limit", {"airline": "AirNova"})
        return ModelResponse(parts=[call])
    return ModelResponse(parts=[TextPart("You may bring 15 kg.")])

agent = Agent(FunctionModel(script),          # real use: "anthropic:claude-haiku-5-5"
              tools=[baggage_limit], instructions="You help travellers.")
limits = UsageLimits(request_limit=5)
result = agent.run_sync("Bag limit on AirNova?", usage_limits=limits)
print(result.output, result.usage.requests)   # -> You may bring 15 kg. 2
```

The same function is passed as a tool. The schema comes from its type hints. You also get validation, retries, usage numbers and streaming. The Pydantic AI in Practice topic goes on from here.

### Version 3: LangChain on LangGraph

```python
from langchain.agents import create_agent
from langchain_core.language_models.fake_chat_models import GenericFakeChatModel
from langchain_core.messages import AIMessage

class FakeChat(GenericFakeChatModel):
    def bind_tools(self, tools, **kwargs):
        return self

call = {"name": "baggage_limit", "args": {"airline": "AirNova"}, "id": "c1"}
model = FakeChat(messages=iter([AIMessage("", tool_calls=[call]),
                                AIMessage("You may bring 15 kg.")]))
graph = create_agent(model, tools=[baggage_limit], system_prompt="You help travellers.")
question = {"role": "user", "content": "Bag limit on AirNova?"}
state = graph.invoke({"messages": [question]}, {"recursion_limit": 10})
print([type(m).__name__ for m in state["messages"]])
print(state["messages"][-1].content)
```

```text
['HumanMessage', 'AIMessage', 'ToolMessage', 'AIMessage']
You may bring 15 kg.
```

The result is a **state** with all messages, not only the answer. With one more argument, a checkpointer, this state is saved after every step. That is the reason to choose this family. The LangGraph in Practice topic shows it.

### Look at what is really sent

Before you trust a framework, print the exact request. Every serious library has a way. In Pydantic AI, a fake model receives the same data as a real one:

```python
from pydantic_ai.models.function import AgentInfo

def spy(messages, info: AgentInfo) -> ModelResponse:
    print("instructions:", info.instructions)
    for tool in info.function_tools:
        print("tool:", tool.name, tool.parameters_json_schema["properties"])
    return ModelResponse(parts=[TextPart("done")])

with agent.override(model=FunctionModel(spy)):
    agent.run_sync("Hello")
```

```text
instructions: You help travellers.
tool: baggage_limit {'airline': {'type': 'string'}}
```

No extra text was added here. Do the same check for your framework, and again after each upgrade.

## Pitfalls and interview traps

> [!TRAP]
> **"I'd use LangChain" as the first sentence.** It answers a question nobody asked. Start with the needs: how many steps, who approves, how long it runs, which providers. The name comes last.

> [!TRAP]
> **Framework first, use case second.** A team spends a month on a multi-agent set-up for a task that needs one prompt and one database query. Build the simplest version first, and measure it. Then you know what is missing.

> [!TRAP]
> **Comparing by feature tables or GitHub stars.** Every library has "memory" and "multi-agent" in its list. Compare by building **your** hardest case, for example an approval that waits overnight, and by reading the messages each library sends.

> [!TRAP]
> **Copying old tutorials.** Code for LangChain 0.x, AutoGen or Pydantic AI 1 often fails or gives warnings today. Check the date of the article and the version in its install line.

> [!WARNING]
> Pin exact versions of agent libraries, and use a lock file with hashes. In March 2026 two versions of the popular LiteLLM package on PyPI contained malicious code that stole keys. They were online for about 40 minutes. A short waiting time before you take a new release protects you from that kind of attack.

## Interview questions

### Q1. What does an agent framework give you?

Mainly the loop and what's around it. The loop is simple: call the model, run the tool it asks for, send the result back, stop at some point. A framework adds schemas from Python functions, typed output with automatic retry, adapters for several providers, limits, streaming, tracing and test helpers.

The valuable parts are the ones that are hard to write well: saving state after each step, pausing for a person, resuming after a crash, and streaming text and tool events together.

It does not make the model better. Quality comes from the prompt, the tools, the context and the evals, and those are my work in every framework. So I choose a framework for engineering reasons and expect no change in answer quality from it.

### Q2. When would you use no framework?

When one agent with a few tools and one provider does the job, which covers many real projects. The loop is short, everybody on the team can read it, and debugging is easy because I see each message. I still use good libraries for the pieces: the provider's SDK, Pydantic for schemas, tenacity for retries.

I also start without one while I learn a problem. After a week I know what is really missing.

I'd change my mind when I notice that I'm writing a framework: my own checkpoint tables, my own approval state machine, a third provider adapter. At that point a library with tests and a community is cheaper than my version. The cost of moving is low if tools and business logic are plain functions.

### Q3. Compare Pydantic AI and LangGraph.

They have different centres. Pydantic AI is an agent object: a model, instructions, typed dependencies, tools and a typed output. The library runs the loop. It feels like FastAPI, and testing is very good, because I can replace the model with a function. It fits agents that live inside one request or one job.

LangGraph is a graph runtime. I define the state, the nodes and the edges, and a checkpointer saves the state after each step. It fits processes with fixed and free parts, with approvals that take hours, or with runs that must survive a restart. The price is more concepts, such as reducers, and more code for simple cases.

They aren't enemies: a LangGraph node can call a Pydantic AI agent. But I'd do that only if I really need both.

### Q4. What is the difference between LangChain and LangGraph?

LangGraph is the engine: graphs, state, checkpoints, pauses. It doesn't care how I call a model. LangChain is the library above it: model wrappers, tools, integrations and `create_agent`, which builds the standard tool loop as a LangGraph graph. Middleware adds things to that loop, such as approval, limits or summaries.

So for a normal tool-using agent I'd take `create_agent`, and for a special flow I'd write a graph myself. Both are at version 1.x since October 2025.

When I read older code, I check the version first. The old "chains" and retrievers live in `langchain-classic` now, and `create_react_agent` from LangGraph's prebuilt module is deprecated in favour of `create_agent`.

### Q5. What is wrong with this decision?

> "We choose CrewAI with five agents: Researcher, Planner, Writer, Critic and Manager. Our app answers questions about our 40-page product manual."

The design was chosen before the problem was understood. A 40-page manual is small. One model call with the right pages, or even the whole manual in the prompt with caching, probably answers most questions.

Five agents mean at least five model calls per question. That is slower and several times more expensive, and there are more places where information gets lost. It's also hard to evaluate, because an error may come from any of the five.

I'd build the one-call version in a day, collect 30 real questions with correct answers, and measure. If a group of questions fails, I look at why. Maybe retrieval misses tables. A second step for that reason is fine. My objection isn't to CrewAI: it's to complexity without evidence.

### Q6. How do you evaluate a framework before you commit?

I time-box it, for example to two days per candidate, and build the hardest slice of the real product, not the demo. For a travel agency that might be: change a booking, pause for approval, continue after a restart, stream progress to the app.

I check a fixed list. Can I see the exact prompt and messages? Can I test without a network? Can I set limits on steps and money? What happens when a tool fails, when the user cancels, when the process dies? How do I upgrade a run that is paused? How often did the last year bring breaking changes, and how good was the migration guide?

Then I run the same small eval on each version and compare success, latency and cost. The result goes into a one-page decision record with the date and the conditions under which we'd look again.

### Q7. How do you avoid lock-in?

I accept some and keep it in one place. Tools are plain functions that call my service layer. Prompts are files in my repository. The conversation and the business state live in my own Postgres tables, not only in the framework's store. My evals call one function, `answer(question) -> Result`, so they work with any implementation.

Then the framework code is a thin adapter, perhaps a few hundred lines, and I could replace it in a week or two.

What I don't do is write my own abstraction over three frameworks, "just in case". That costs more than a migration and hides the good features. The real lock-in is in paused runs, so I'd plan how to finish or cancel those before any switch.

> [!SENIOR]
> Give a number for the exit: "The adapter is 300 lines and the evals are independent, so I estimate two weeks to switch". It turns a vague fear into a cost that people can compare with the benefit.

### Q8. Would you choose a provider's own agent SDK?

It depends on how sure we are about the provider. The OpenAI Agents SDK, Google ADK and Claude Agent SDK each support their own platform's features first, such as hosted tools and tracing, and they have good documentation. If a company is fully on Google Cloud, ADK is a natural choice.

The risk is moving later. Some of them can call other models, but that path gets less attention. For a small product, where I may switch models for price twice a year, I prefer a neutral library or a thin layer of my own.

The Claude Agent SDK is a special case. It isn't mainly a loop library: it's a complete coding agent with file and shell access. I'd use it for developer tools in a sandbox, and not for a customer chat.

### Q9. Your agent works, but costs three times the estimate. The team blames the framework. What do you do?

I look at a trace before I blame anyone. For ten typical requests I list every model call: who started it, its input and output tokens, and why. That usually explains it within an hour.

Common findings are: retries because the output schema is too strict, a summary step that runs too early, tool results that are never shortened, a planning call that nobody asked for, or the full history sent to each sub-agent. Some of these are framework defaults, and most can be configured.

Then I fix the largest item, run the eval to check quality, and set limits on requests and cost per run, with an alert. If the framework makes calls that I can't switch off or even see, that's a good reason to replace it. But then I have figures and not only a feeling.

### Q10. The framework you use announces a breaking major version. How do you handle it?

Calmly, because our version is pinned. I read the migration guide and look for three things: security support for the old version, changes in behaviour and changes in the saved state format.

I make a branch, upgrade, and run the tests and the evals. The evals matter more here: code can compile while a changed default, such as a new retry rule or another prompt format, makes answers worse or more expensive. I compare tokens per task too.

For paused runs I either let them finish on the old version, with both versions running for some days, or cancel them and start again, if the business allows it. Then a gradual rollout with a flag. If this happens twice a year, it's a cost of that library, and I'd write it into our decision record.

### Q11. A client asks: "n8n or code?" What do you recommend?

I ask who will maintain it, how complex the logic is, and what an error costs. If the flow is "form arrives, a model sorts it, a message goes to the right person", n8n is quicker to build, the client can see it, and changing a text needs no developer.

I recommend code when there are many branches, when customers use it directly, when we need automated tests and review, or when it handles money or health data with strict rules.

A mix is often best: n8n for triggers and connections, and one small FastAPI service for the difficult step, with its own tests. The client keeps a flow that they understand, and the risky part is under version control. I also explain the running costs of both, hosting and licence included, since a visual tool isn't free either.

### Q12. You join a team with three agents in three different frameworks. What do you do?

First, nothing dramatic. If they work and nobody changes them, a rewrite brings risk and no value. I find out which ones are changing, which cause incidents, and who understands each.

Then I standardise around the framework, not the framework itself: one way to trace, one eval format, one place for provider keys and budgets, the same limits and the same approval rules. That gives most of the benefit, because now we can compare and operate them together.

For new work I'd propose one default, with a short record that explains why, and an exception rule. Old agents move when they need a large change anyway. After a year we'd probably have one and a half frameworks, without a big migration project.

> [!SENIOR]
> Interviewers listen for respect towards the existing system. "Standardise the operations first, the library later" shows that you know where incidents come from.

## Problem solving

### Problem 1: Pull the business logic out

This tool can only run inside one framework, and its test needs a fake runtime. Rework it so that a second framework, an MCP server or a REST endpoint could use the same logic.

```python
@agent.tool
async def rebook(ctx: RunContext[Deps], booking_id: str, new_date: str) -> str:
    booking = await ctx.deps.db.get(booking_id)
    if booking.user_id != ctx.deps.user_id:
        raise ModelRetry("Not your booking")
    if booking.fare == "basic":
        raise ModelRetry("Basic fares cannot be changed")
    booking.date = new_date
    await ctx.deps.db.save(booking)
    return "ok"
```

#### Solution

Put the rules in a plain function with its own errors. The adapter translates.

```python
from dataclasses import dataclass
from datetime import date

class RuleError(Exception):
    """A business rule said no. The message is safe to show."""

@dataclass
class Booking:
    id: str
    user_id: str
    fare: str
    day: date

def rebook(bookings: dict[str, Booking], user_id: str, booking_id: str,
           new_day: date, today: date) -> Booking:
    booking = bookings.get(booking_id)
    if booking is None or booking.user_id != user_id:
        raise RuleError("No such booking. Use find_bookings to list them.")
    if booking.fare == "basic":
        raise RuleError("Basic fares cannot be changed. Offer to cancel instead.")
    if new_day <= today:
        raise RuleError("The new date must be in the future.")
    booking.day = new_day
    return booking
```

Now the adapter for one framework is a few lines, and it's the only part that knows the framework:

```python
from pydantic_ai import Agent, RunContext
from pydantic_ai.models.test import TestModel

@dataclass
class Deps:
    bookings: dict[str, Booking]
    user_id: str

agent = Agent(TestModel(custom_output_text="done"), deps_type=Deps)

@agent.tool
def rebook_trip(ctx: RunContext[Deps], booking_id: str, new_day: date) -> str:
    """Move a booking of the signed-in customer to a new date."""
    try:
        moved = rebook(ctx.deps.bookings, ctx.deps.user_id, booking_id,
                       new_day, today=date(2026, 12, 23))    # date.today() in real use
    except RuleError as error:
        return f"Not changed. {error}"
    return f"{moved.id} is now on {moved.day}"

trips = {"T1": Booking("T1", "u1", "basic", date(2027, 1, 5))}
try:
    rebook(trips, "u1", "T1", date(2027, 2, 1), date(2026, 12, 23))
except RuleError as error:
    print(error)     # -> Basic fares cannot be changed. Offer to cancel instead.
```

The rules are now tested without a model, a framework or an event loop. The adapter returns a refusal as text, because `ModelRetry` is for mistakes that the model can correct, and a basic fare isn't one. Two mistakes also became visible in the move. "Not your booking" told a stranger that the booking exists. And the date was a string that nobody checked.

### Problem 2: Choose for three products

Pick an approach for each, with one reason and one thing that would change your mind.

1. A school wants a chat page that answers questions from its 25-page rule book.
2. An insurance office handles claims: read documents, check rules, ask a manager above $1,000, pay. A claim takes days.
3. A startup builds a tool that fixes failing tests in customers' repositories.

#### Solution

| Product | Choice | What would change my mind |
| --- | --- | --- |
| School chat | No framework, one call with the text in the prompt | Many schools with different books: add retrieval |
| Claims | LangGraph with a Postgres checkpointer, or Temporal | The steps turn out to be fixed: plain code and a job queue |
| Test fixer | Claude Agent SDK or a similar coding agent, in a sandbox | Customers need another model or a very small image |

The reasons: the first has one step and no tools. The second is a long process with pauses, and an audit needs its state. The third needs file and shell tools that would take months to build well.

In all three, the tests and the evals look the same, and they don't depend on the choice. That is the part to build first.

## Recap

- A framework gives you the loop plus schemas, retries, adapters, state, approvals and tracing. It doesn't improve the model.
- The loop is easy. Durable state, pause and resume, and streaming with tools are the hard parts worth buying.
- Two shapes: agent as an object (Pydantic AI, OpenAI Agents SDK, `create_agent`) and agent as a graph (LangGraph).
- Start without a framework, measure, and add one when you can name what's missing.
- Defaults differ a lot, for example 10 turns in one library and 10,007 steps in another. Set your own limits.
- Print the exact messages a library sends, and check again after each upgrade.
- Keep tools, rules, prompts, business state and evals outside the framework. Then switching costs weeks, not months.
- Pin versions, use a lock file, and expect breaking changes.
- Choose by building your hardest case in a time box, and write down the decision with its date.
