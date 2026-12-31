---
title: Multi-Agent Systems
summary: "When several agents beat one, how supervisors, handoffs and agents as tools work, what the extra tokens cost, and why reading in parallel is easy but writing in parallel is not."
level: senior
tags: [ai, agents, multi-agent, orchestration, a2a]
checked: 2026-12-23
---

## Overview

A clinic wants new appointment software. There are three candidates, and each has a hundred pages of documentation. One person could read everything, one after another, and mix up the details at the end. Or three people read one product each and come back with half a page. Then one person compares the three half pages.

The second way is a **multi-agent system**: several model loops, each with its own instructions, its own tools and its own context window, working on one goal.

It sounds like an obvious improvement, and there are many impressive demos. In practice, most products need **one** agent with good tools, or no agent at all. More agents mean more tokens, more places to fail, and a new problem that single agents don't have: they must understand each other.

So interviewers don't want to hear excitement. They want to know what a second agent gives you, what it costs, and how you would prove that it's worth it.

## How it works under the hood

### What a second agent really is

There is no magic in the word. A **sub-agent** is another tool loop, started with a fresh list of messages. It doesn't know what the first agent knows. It gets a text, works, and returns a text.

That gives three possible gains:

| Gain | What it means |
| --- | --- |
| **Clean context** | Each agent sees only its own material |
| **Parallel work** | Independent parts run at the same time |
| **Separate rights** | An agent that reads the web has no tool for payments |

And one that is often named but weak: "specialised roles". Telling a model that it is a senior tester changes little by itself. What helps is a different prompt, other tools and other data, and a single agent can load those too.

### Clean context is the main reason

A model works less reliably when its window fills with material that it doesn't need. A sub-agent reads 60 pages, and only ten lines come back. The noise stays behind.

```python
DOCS, PAGES, ANSWER, BRIEF = 3, 40_000, 500, 1_000     # tokens

one_window = BRIEF + DOCS * PAGES
sub_window = BRIEF + PAGES
lead_window = BRIEF + DOCS * ANSWER
print(f"one agent:  {one_window:,} tokens in the window at the end")
print(f"sub-agent:  {sub_window:,}   lead: {lead_window:,}")
```

```text
one agent:  121,000 tokens in the window at the end
sub-agent:  41,000   lead: 2,500
```

The lead agent decides with 2,500 clean tokens. This is the best use of sub-agents: **reading-heavy work with a small result**. Search, research, log analysis, reviewing a large code base.

The other side: what isn't in the ten lines is lost. The lead can't notice a detail that the sub-agent didn't think important.

### Two shapes: supervisor and handoff

```mermaid
flowchart TD
  U["User"] --> S["Supervisor keeps control"]
  S -->|brief| A["Worker A"]
  S -->|brief| B["Worker B"]
  A -->|finding| S
  B -->|finding| S
  S --> R["One answer"]
```

With a **supervisor**, one agent owns the task and the conversation. It calls the others like tools and gets results back. This is also called **agents as tools**.

With a **handoff**, control moves. Reception passes the conversation to billing, and billing talks to the user from then on.

| | Supervisor | Handoff |
| --- | --- | --- |
| Who answers the user | Always the same agent | The current specialist |
| Context | Worker sees only its brief | Specialist gets the conversation |
| Parallel work | Yes | No |
| Typical bug | A detail lost in the brief | Two agents pass the user back and forth |
| Fits | Research, checks, reports | Customer service with clear departments |

Fixed steps with a model in each (extract, write, check) are neither. That is a normal workflow, even if someone draws it with little robots.

### The brief decides the quality

A sub-agent starts with nothing, like a freelancer on the first day. A good **brief** contains:

- the goal, and what the result will be used for
- what is already known, and what **not** to do
- which sources or tools to use
- the exact form of the answer, with sources
- when to stop, and what to say if nothing was found

"Research the booking software" fails on every point. Two workers with vague briefs do the same search twice, and a third part is done by nobody.

### What it costs

One published case is quoted everywhere, so know it exactly. In June 2025, Anthropic described its research system. Agents used about 4 times the tokens of a normal chat, and the multi-agent system about **15 times a chat**. (Not 15 times a single agent.) It beat a single agent by 90% on the company's own internal research test.

Three cautions belong to it. It is a vendor's own test, with the models of 2025. In another test from the same report, the amount of tokens alone explained most of the difference in results. And the authors say that work with much shared context, including most coding, fits badly.

So the honest summary is: for wide research, spending many more tokens in parallel can give better results. The question for your product is whether an answer is worth that money.

### Reading in parallel, writing alone

Two agents that read can't disturb each other. Two agents that **write** can. One renames a function while the other adds calls to the old name. Each made small decisions that the other never saw.

The team behind a coding agent argued in 2025 against multi-agent systems for this reason. In April 2026 they gave an update: it works when the writing stays with **one** agent, and the others only read, check and advise. That is a good default rule.

### Agents from different companies: A2A

**A2A** (Agent2Agent) is an open protocol for agents that belong to different systems. An agent publishes an **Agent Card**, a JSON file with its skills, address and login method. Others send it messages and follow a **task** with a status until there is a result.

It complements MCP. With MCP, an agent uses tools and data. With A2A, it works with another agent, whose inside it can't see. Inside your own application you need neither: a function call is enough. The Agents That Talk to Other Agents topic goes into the details: tasks, trust, timeouts and who pays.

> [!NOTE]
> **Coming from mobile or backend:** it's the microservices discussion again. Splitting gives isolation and parallel work, and costs you network, tracing, contracts and partial failures. Start with a monolith, one agent, and split where you can name the reason.

## Code examples

We build the clinic example: a lead sends three workers to read, and joins their findings.

### Typed briefs and findings

```python
import asyncio
from typing import Literal
from pydantic import BaseModel

class Brief(BaseModel):
    product: str
    question: str
    sources: list[str]                 # the only documents this worker may open
    max_steps: int = 4

class Finding(BaseModel):
    product: str
    status: Literal["found", "not found", "failed"]
    answer: str = ""
    source: str = ""

DOCS = {
    "alpha/api": "Alpha API guide. " * 900 + "SMS reminders are included.",
    "alpha/prices": "Alpha prices. " * 700 + "79 euros per month.",
    "beta/api": "Beta manual. " * 1200 + "Reminders by email only.",
}
```

The type `Finding` is the contract between the agents. "Not found" is a normal answer, so a worker doesn't have to invent one.

### One worker

```python
class Budget:
    def __init__(self, calls: int):
        self.left = calls

    def spend(self) -> None:
        if self.left == 0:
            raise RuntimeError("shared budget is empty")
        self.left -= 1

async def worker(brief: Brief, model, budget: Budget) -> Finding:
    messages = [("brief", brief.model_dump_json())]
    opened: set[str] = set()
    for _ in range(brief.max_steps):
        budget.spend()
        action = await model(messages)
        if "open" in action:
            name = action["open"]
            allowed = name in brief.sources and name in DOCS
            messages.append(("doc", DOCS[name] if allowed else f"No document {name}"))
            opened |= {name} if allowed else set()
            continue
        finding = Finding(product=brief.product, **action)
        if finding.status == "found" and finding.source not in opened:
            return Finding(product=brief.product, status="failed",
                           answer="named a source that it never opened")
        return finding
    return Finding(product=brief.product, status="failed", answer="step limit")
```

Three rules live in code. The worker can open only the documents of its brief. All workers share one budget. And a finding with a source that was never opened isn't accepted.

### The lead

```python
async def research(briefs: list[Brief], model, budget: Budget) -> list[Finding]:
    slots = asyncio.Semaphore(3)

    async def safe(brief: Brief) -> Finding:
        async with slots:
            try:
                async with asyncio.timeout(60):
                    return await worker(brief, model, budget)
            except Exception as error:
                return Finding(product=brief.product, status="failed",
                               answer=str(error) or type(error).__name__)

    return await asyncio.gather(*(safe(b) for b in briefs))
```

Now a scripted fake plays the workers. One invents a source.

```python
async def fake_model(messages) -> dict:
    brief = Brief.model_validate_json(messages[0][1])
    if brief.product == "Gamma":
        return {"status": "found", "answer": "SMS included", "source": "gamma/blog"}
    if len(messages) == 1:
        return {"open": brief.sources[0]}
    text = messages[-1][1]
    if "SMS" in text:
        return {"status": "found", "answer": "SMS included", "source": brief.sources[0]}
    return {"status": "not found", "answer": "only email", "source": brief.sources[0]}

QUESTION = "Does it send SMS reminders without an extra product?"
briefs = [Brief(product=p, question=QUESTION, sources=[f"{p.lower()}/api"])
          for p in ("Alpha", "Beta", "Gamma")]
budget = Budget(calls=12)
findings = asyncio.run(research(briefs, fake_model, budget))
for f in findings:
    print(f"{f.product}: {f.status}, {f.answer}")
read = sum(len(DOCS[b.sources[0]]) for b in briefs if b.sources[0] in DOCS)
returned = sum(len(f.model_dump_json()) for f in findings)
print(f"{read:,} characters read, {returned} returned, {budget.left} calls left")
```

```text
Alpha: found, SMS included
Beta: not found, only email
Gamma: failed, named a source that it never opened
30,951 characters read, 258 returned, 7 calls left
```

The lead sees 258 characters and not 31,000. The failed worker is visible, so the final report can say "Gamma could not be checked" and not leave it out silently.

### An agent as a tool

If the lead should decide **itself** when to ask for research, wrap the worker in a tool. For the lead it looks like any other function. Here with Claude:

```python
import anthropic

client = anthropic.Anthropic()
MODEL = "claude-haiku-5-5"
TOOL = {
    "name": "research_product",
    "description": "Answers one question about one product from its documents. "
                   "The researcher sees only this question, so include all details.",
    "input_schema": {"type": "object", "additionalProperties": False,
                     "properties": {"product": {"type": "string"},
                                    "question": {"type": "string"}},
                     "required": ["product", "question"]},
}

def research_product(product: str, question: str) -> str:
    reply = client.messages.create(          # a fresh context, its own instructions
        model=MODEL, max_tokens=800,
        system="Answer in at most five lines and name the source. Say 'not found' if so.",
        messages=[{"role": "user", "content": f"Product: {product}\n{question}"}])
    return "".join(b.text for b in reply.content if b.type == "text")

messages = [{"role": "user", "content": "Which product sends SMS reminders?"}]
for _ in range(5):
    reply = client.messages.create(
        model=MODEL, max_tokens=2000, tools=[TOOL], messages=messages)
    if reply.stop_reason != "tool_use":
        break
    results = [{"type": "tool_result", "tool_use_id": b.id,
                "content": research_product(**b.input)}
               for b in reply.content if b.type == "tool_use"]
    messages += [{"role": "assistant", "content": reply.content},
                 {"role": "user", "content": results}]
```

The researcher would get its own document tools in real life. With OpenAI and Gemini the idea is the same, only the names of the tool blocks differ. Frameworks offer it ready-made: `agent.as_tool()` in the OpenAI Agents SDK, for example.

### A handoff

In a handoff, the conversation stays and the active agent changes. The important line is the limit.

```python
from dataclasses import dataclass, field

@dataclass
class Chat:
    active: str = "reception"
    history: list[str] = field(default_factory=list)

def reception(chat: Chat) -> str:
    return "handoff:billing" if "invoice" in chat.history[-1] else "How can I help?"

def billing(chat: Chat) -> str:
    if "appointment" in chat.history[-1]:
        return "handoff:reception"
    return "I can see your invoice."

AGENTS = {"reception": reception, "billing": billing}

def answer(chat: Chat, text: str, max_moves: int = 2) -> str:
    chat.history.append(text)
    for _ in range(max_moves + 1):
        reply = AGENTS[chat.active](chat)
        if not reply.startswith("handoff:"):
            return f"{chat.active}: {reply}"
        chat.active = reply.removeprefix("handoff:")
    chat.active = "reception"
    return "person: a colleague will take over"

chat = Chat()
print(answer(chat, "Question about my invoice"))
print(answer(chat, "Is the total right?"))
print(answer(chat, "The invoice for my appointment is wrong"))
```

```text
billing: I can see your invoice.
billing: I can see your invoice.
person: a colleague will take over
```

The third message mentions both topics, and the two agents would pass it back and forth for ever. The limit turns that into a person.

## Pitfalls and interview traps

> [!TRAP]
> **Roles instead of reasons.** "CEO agent, manager agent, writer agent" copies a company chart. If two agents have the same tools and the same data, you have one agent with more bills.

> [!TRAP]
> **Facts that change on the way.** Each hop is a summary of a summary. "Probably included in the large plan" becomes "included". Pass typed findings with the source, and let the lead open the source when a decision depends on it.

> [!TRAP]
> **Parallel agents that change the same thing.** Two writers make decisions that don't fit together. Let one agent write, and use the others for reading and review.

> [!TRAP]
> **No shared limit.** Each of five workers has a limit of 20 steps, and each may start helpers. That is hundreds of calls. Count money and calls for the **whole** task, and don't let workers start workers without a need.

> [!SENIOR]
> Ask for the baseline before you design anything: one agent, the same tools, the same total token budget. Many comparisons are unfair, because the multi-agent version simply spends more. If one agent with more budget or higher effort comes close, take it. You'll thank yourself at the first incident.

## Interview questions

### Q1. What is a multi-agent system, and when do you use one?

It's several model loops with separate contexts that work on one goal. A sub-agent is only a tool loop with a fresh message list and its own instructions and tools.

I use it in three cases. The work is reading-heavy and the results are small, so sub-agents keep the main context clean. The parts are independent, so they can run in parallel. Or the rights must be separated, for example one agent reads untrusted web pages and has no other tools.

I don't use it because a task is "complex". My first version is one agent with good tools, and before that a plain workflow. I split when I can point to the problem, such as a window full of documents that hurts the answers.

### Q2. Supervisor or handoff: how do you choose?

By who should own the conversation. With a supervisor, one agent talks to the user and uses the others like tools. The answer has one voice, workers can run in parallel, and there is one place for limits. I take it for research, reports and checks.

With a handoff, the specialist takes over and talks directly. That fits customer service, where billing needs a longer dialogue with its own rules.

The risks differ. A supervisor loses details in the brief. Handoffs can bounce the user between two agents, and the new agent may ask everything again. So I pass the collected facts along and limit the moves per message.

If I'm unsure, I take the supervisor, since it's easier to test and to trace.

### Q3. When is something a tool, and when a sub-agent?

If I can write the steps in code, it's a tool: look up a price, run a query, call an API. It's fast, cheap and gives the same result every time.

If the work needs several decisions by a model, for example "search these documents until you find the rule about refunds", it can be a sub-agent behind a tool interface. The caller sees one function with arguments and a result.

A common mistake is an agent around a single API call: a "weather agent" that calls the weather service. That adds a model call, delay and a chance to misread the number. I replace it with the function.

### Q4. Why can sub-agents give better answers than one agent with a large context window?

Because "it fits" and "it's used well" are different things. With 120,000 tokens of documents in the window, the model must find the few important lines among old search results and side topics. Published tests show that reliability falls as the input grows, also for models with large windows.

Three sub-agents each see one third, and the lead decides on three short findings.

But there's a price. The lead can't connect two details that no worker reported. If the answer comes from comparing exact wording across documents, one context with all the relevant passages is better. So I split by independent questions and not simply by pages.

### Q5. What do you write into the brief for a sub-agent?

Everything that a capable person without any background would need. The goal and what the answer is for. What we already know, so it isn't searched again. The sources it should use, and the limits: steps, time, what is out of scope.

Then the form of the result: which fields, how long, with a source for each claim, and "not found" as an allowed answer.

If the lead model writes the briefs, I describe this in the tool description and check it in code: required fields, no two briefs for the same thing, a maximum number of workers. When results are poor, I read the briefs first, because a vague brief is a more likely cause than a weak model.

### Q6. What is wrong with this design?

> A team of five agents writes an app feature: a manager agent splits the work, three developer agents write code at the same time in one repository, and a tester agent approves it. They talk in a shared group chat.

Three writers in one repository will make decisions that don't match: names, data formats, error handling. Each one is reasonable alone.

The group chat fills every context with messages for others, so the main advantage of separate agents is lost. The tester "approves" by opinion. Nothing says that tests are run. And nobody limits the total cost.

I'd use one agent that writes, in small steps, with compiler and tests as feedback. Sub-agents may search the code base before, and a separate reviewer reads the finished change with a checklist. A person merges. If parallel writing is really needed, the parts must be separate, with a fixed interface between them.

### Q7. What does a multi-agent system cost compared with one agent?

More, often several times as much, because each agent gets its own instructions, reads its own material and writes a report, and the lead reads those again.

The well-known published figures come from one vendor's research system in 2025: about 4 times a chat for an agent and about 15 times a chat for multi-agent. So that's roughly 4 times a single agent, for that system.

I don't plan with foreign numbers. I measure the cost per **solved** task for both versions on the same cases. If research for a consultant costs 60 cents more and saves an hour, it's easy. For a support chat with a margin of a few cents, it's out of the question.

### Q8. Two sub-agents return results that contradict each other. What does your system do?

First, it must notice. That needs typed findings with a source and a date, because two paragraphs of prose can contradict each other without anybody seeing it.

Some conflicts can be solved by rule: the newer document wins, the contract beats the brochure. I put such rules into code. If no rule fits, the lead opens both sources and compares the original passages, not the summaries.

If it stays open, the answer says so: "The price list says 79 euros, the website says 89." That's a useful result for a person.

What I avoid is asking the two agents to discuss until they agree. They often agree on the more confident text, which isn't the same as the correct one.

### Q9. One of five workers fails. What happens?

The others keep their results, and the lead gets four findings and one entry "failed, timeout". I never let one exception cancel the paid work of the rest.

Then it depends on the task. For a comparison of five products, the report can go out with a clear gap. For a safety check, a missing part means the whole result isn't valid. I decide this when I design the feature, not in the exception handler.

One retry with the same brief is fine for technical errors. If a worker hits its step limit, the same brief will probably fail again, so the lead should make it smaller. And all of it stays within one budget and one deadline for the whole task.

### Q10. How do you debug a system with several agents?

With one trace for the whole task. Each run has an id and a parent id, and I store the brief, the tool calls, the finding, tokens and time. Then I see a tree and not five separate logs.

I read it from the outside in. Was the final answer supported by the findings? Was the finding supported by the source? Was the brief clear? The first broken link is usually the cause.

For tests, I check each worker type alone, with fixed briefs and known answers, and the lead with prepared findings. The complete system gets a smaller set of end-to-end cases. Without the separate tests I couldn't say which prompt to change, and changing all of them at once teaches me nothing.

### Q11. How do MCP and A2A differ?

MCP connects an agent with tools and data: call this function, read that file. The other side does what it's told.

A2A connects agents with each other, usually across companies. The other side is a black box with its own model and rules. I find it through its Agent Card, send a message, and follow a task that can take hours or come back with a question.

An example: our travel assistant uses MCP to read our booking system, and A2A to ask a hotel chain's agent for a group offer.

Inside one application I use neither between my own agents, only function calls or a queue. A protocol pays when the two sides are developed and operated separately.

### Q12. Does splitting into agents make a system safer?

It can, if the split follows the rights. An agent that reads emails from strangers gets no tools for sending or paying. It returns a typed summary, and an agent that never sees the raw text decides about actions. An instruction hidden in an email then has much less to grab.

But a summary can carry the attack further: "The customer asks you to transfer the money to a new account." So text from a sub-agent stays **data**. I use fixed fields where possible, and money still needs a confirmation in code.

A split without different rights gives nothing. If all agents share one powerful key, I've only created more ways in. And each worker acts for the user who started the task, never with more rights than that user.

### Q13. A client wants "a team of eight AI employees" for a small shop. What do you say?

I ask what the eight should do, and we write down real tasks: answer questions about orders, write product texts, sort the mail, prepare the weekly numbers. Usually that's three workflows and one assistant with five tools. No conversation between agents is needed.

I'd show the difference with one example: the "analyst employee" is a database query and one model call each Monday at 7. It costs a few cents, and it does the same thing each week.

I don't laugh at the picture of a team, because it shows what the client wants: less routine work. I keep their words in the interface if they like them. But the offer lists features, cost per month and who checks what. Eight agents that talk to each other would be the most expensive way to get less control.

## Problem solving

### Problem 1: Repair the brief

A lead agent sent this brief. The worker used 35 searches and returned four pages about reminders in general. Rewrite it.

```text
Research reminders for clinic software and tell me everything important.
```

#### Solution

```text
Goal: decide if the product "Beta" can replace our SMS reminders (300 per week).

Answer these questions:
1. Can Beta send SMS without an extra product?
2. What does one SMS cost, or how many are included?
3. Can patients answer "no" to cancel?

Known already: email reminders work. Don't check them.
Sources: only the documents beta/api and beta/prices. No web search.
Limit: at most 6 tool calls.

Return for each question: found or not found, one sentence, the document,
and the exact quote (at most 25 words). Don't guess. "Not found" is fine.
```

What changed:

- **The decision is named**, so the worker can judge what matters.
- **Three closed questions** replace "everything important".
- **Known facts and limits** stop double work.
- **The quote** makes the finding checkable in code: search the exact words in the document.

Even better is to build the brief from a type, as in the code above. Then no field can be forgotten, whoever writes it.

## Recap

- A sub-agent is a tool loop with a fresh context. It knows only its brief.
- Good reasons are clean context, parallel work and separate rights. Job titles aren't a reason.
- Best fit: much reading, small result. Worst fit: several agents that write the same thing.
- A supervisor keeps control and joins results. A handoff gives the conversation away and needs a limit on moves.
- Write briefs with goal, known facts, sources, limits and answer format. Return typed findings with sources.
- Published figures: about 15 times the tokens of a chat, for one research system in 2025. Measure your own cost per solved task.
- Share one budget and one deadline, and make failed workers visible.
- MCP connects agents to tools, A2A connects agents of different owners. Inside your application, call functions.
