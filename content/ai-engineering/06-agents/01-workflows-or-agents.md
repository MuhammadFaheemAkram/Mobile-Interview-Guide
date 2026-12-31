---
title: Workflows or Agents
summary: "The difference between a fixed workflow and an agent, how to choose with four questions, and the reliability, cost and speed maths behind the choice."
level: core
tags: [ai, agents, workflows, architecture, cost]
checked: 2026-12-23
---

## Overview

A phone repair shop has 52 repairs ready on a busy Friday. Every evening, an AI agent writes to the customers: "Tell everyone whose phone is ready. Be friendly." On Saturday, 14 of them have heard nothing, and no alarm went off. The log says:

```text
run 318   status: limit   steps: 40   ready: 52   messages sent: 38
```

This agent makes one tool call per step: two to find the repairs, then one per message, until its limit of 40. But the steps were known in advance: read the list, let the model write a text, send it. A loop in ordinary code would have sent all 52.

That loop would be a **workflow**: your code fixes the steps, and a language model does the work inside some of them. In an **agent**, the model chooses the next step itself, in a loop, by asking for **tools** (functions of yours that it may request, see the Tool Calling Fundamentals topic).

Think of a driver. With a fixed route, every trip is the same and easy to check, but a closed road stops them. With a goal, "get this parcel to Mrs Novak today", they call the customer or try a neighbour. This handles surprises, but you don't know in advance how long it takes.

The test is one question: **who decides what happens next, your code or the model?**

Interviewers ask about this because "agent" is a fashionable word, and many teams build one where a workflow would be cheaper, faster and safer. A strong candidate can say no to an agent, with numbers. Clients ask for "an agent" too, and usually mean "please automate this".

## How it works under the hood

### The two shapes

```mermaid
flowchart TD
  A["Workflow: message arrives"] --> B["Model: read the order number"]
  B --> C["Code: load the parcel"]
  C --> D["Model: write the reply"]
  E["Agent: message arrives"] --> F{"Model: what next?"}
  F -->|tool| G["Code: run the tool"]
  G --> F
  F -->|done| H["Reply"]
```

The workflow has an end you can see. The agent has a **circle**, and only the model or a limit in your code can leave it.

Both can use the same model, the same tools and the same prompts. A workflow is not "less AI". It only keeps the control flow in your code.

### Levels of autonomy

It isn't a choice between two boxes. There is a ladder, and each level gives the model a little more freedom. There is no official standard for these levels, but this version is useful in a meeting:

| Level | Who decides | Example at a delivery company |
| --- | --- | --- |
| 0. Plain code | Rules | Send "out for delivery" text |
| 1. One model call | Code | Summarise a complaint |
| 2. Workflow | Code, model inside steps | Read message, load parcel, draft reply |
| 3. Router | Model picks one of your paths | Refund, tracking or complaint path |
| 4. Agent with approval | Model picks steps, a person confirms actions | Investigate a lost parcel, propose a refund |
| 5. Agent alone | Model picks and acts | Same, and it pays the refund |

**Start at the lowest level that solves the problem.** Go up only when you can show, on real examples, that the lower level fails. Going up is easy later. Taking freedom away from a system that users already depend on is hard.

### Four questions to decide

1. **Do you know the steps in advance?** If you can draw the flow on paper and it covers most cases, build that flow. If each case needs a different path, and the next step depends on what the last one found, that points to an agent.
2. **What does a mistake cost?** A wrong draft costs a minute. A wrong payment costs money and trust. A high cost means approval steps or a lower level.
3. **Is the task worth it?** Agents use many calls. That is fine for a two-hour investigation, and silly for "what are your opening hours?".
4. **Can you check the result?** Code has tests, a booking is in the database or it isn't. If nobody can tell good from bad, an agent will fail and you won't notice.

```mermaid
flowchart TD
  A{"Can plain code do it?"} -->|yes| B["Plain code"]
  A -->|no| C{"Are the steps known?"}
  C -->|yes| D["Workflow"]
  C -->|no| E{"Valuable and checkable?"}
  E -->|no| F["Narrow the task first"]
  E -->|yes| G["Agent, with limits and approval"]
```

"Narrow the task first" is the most common right answer. "Handle all customer emails" has unknown steps. "Answer where-is-my-parcel emails" has three.

### Why long chains fail

Suppose each step is right 95% of the time. That sounds good. But if **all** steps must be right, the chances multiply: `0.95 × 0.95 × 0.95` and so on. After 10 steps you are at about 60%.

This simple model has two assumptions, and you should say them out loud:

- Steps are **independent**. In reality, one early mistake often causes the next ones.
- Nothing is **repaired**. In reality, an agent can see an error message and try again. That is its strength.

So the number is not a forecast. It shows where to invest: fewer steps, better steps, and **checks** that catch a mistake before the next step builds on it.

### Cost and speed

A workflow with three model calls has three short prompts. An agent sends its whole history again on every step, so step 8 pays for the results of steps 1 to 7. The steps also run one after another, and the user waits for all of them.

The spread matters as much as the average. A workflow costs nearly the same each time. An agent may need 4 steps for one customer and 25 for the next. So look at the slowest and most expensive 5% of runs, not only at the mean.

> [!NOTE]
> **Coming from mobile or backend:** a workflow is a coordinator with fixed navigation. An agent is as if the next screen were chosen at runtime by a component you can't step through in a debugger. You would accept that only with a list of allowed screens, a maximum depth and good logging. Agents need the same three things.

### What each one needs around it

| | Workflow | Agent |
| --- | --- | --- |
| Tests | Each step alone | Whole runs, many times |
| Limits | A timeout per step | Steps, time and money per run |
| Debugging | "Step 2 failed" | Read the full trace |
| Change | Edit one prompt | One edit can change every path |
| Surprise input | Fails or takes the default | May find a way |

The last line is the reason to accept all the others.

## Code examples

### The same task, both ways

A customer asks about a parcel. First the shared functions. In a real system, `read_number` would be a model call with structured output. Here a regular expression stands in for it.

```python
import re

PARCELS = {"P-20": {"status": "delayed", "depot": "North"},
           "P-21": {"status": "delivered", "signed_by": "neighbour, flat 4"}}

def read_number(text: str) -> str | None:       # stands in for a model call
    found = re.search(r"P-\d+", text)
    return found[0] if found else None

def track(parcel_id: str) -> dict:
    return PARCELS.get(parcel_id, {"status": "unknown"})

def workflow(message: str) -> str:
    number = read_number(message)
    if number is None:
        return "Please send us your parcel number."
    parcel = track(number)
    if parcel["status"] == "unknown":
        return "hand over to a person"
    return f"{number} is {parcel['status']}."    # a model would phrase this

print(workflow("Where is P-20?"))               # -> P-20 is delayed.
print(workflow("Where is my parcel?"))   # -> Please send us your parcel number.
```

You can test every branch of this. Now a harder message: "P-21 says delivered, but I have nothing!" The workflow answers "P-21 is delivered.", which is correct and useless.

### The agent version

The agent gets tools and decides alone. A **scripted fake** plays the model, so the example always runs the same way. A real model would choose these steps itself, or others.

```python
def depot_notes(parcel_id: str) -> str:
    return "Left with neighbour, flat 4. No card."

TOOLS = {"track": track, "depot_notes": depot_notes}

def agent(model, message: str, max_steps: int = 6) -> str:
    history = [message]
    for step in range(1, max_steps + 1):
        action = model(history)
        if "answer" in action:
            return action["answer"]
        result = TOOLS[action["tool"]](action["parcel_id"])
        print(f"step {step}: {action['tool']} -> {result}")
        history += [action, result]
    return "hand over to a person"

script = iter([
    {"tool": "track", "parcel_id": "P-21"},
    {"tool": "depot_notes", "parcel_id": "P-21"},
    {"answer": "It was left with your neighbour in flat 4. Sorry, there was no card."},
])
print(agent(lambda history: next(script), "P-21 says delivered, I have nothing!"))
```

```text
step 1: track -> {'status': 'delivered', 'signed_by': 'neighbour, flat 4'}
step 2: depot_notes -> Left with neighbour, flat 4. No card.
It was left with your neighbour in flat 4. Sorry, there was no card.
```

The second step depended on the first. That is what an agent is for. But if "delivered, not received" is the only hard case you ever see, one more branch in the workflow does the same job, with fewer calls and a path you can test.

### The reliability numbers

```python
def chain(step_success: float, steps: int) -> float:
    return step_success ** steps

for p in (0.90, 0.95, 0.99):
    row = "  ".join(f"{n:2} steps {chain(p, n):4.0%}" for n in (3, 10, 20))
    print(f"{p:.0%} per step: {row}")
```

```text
90% per step:  3 steps  73%  10 steps  35%  20 steps  12%
95% per step:  3 steps  86%  10 steps  60%  20 steps  36%
99% per step:  3 steps  97%  10 steps  90%  20 steps  82%
```

Now add a check after each step. It finds some share of the mistakes, and the step runs once more.

```python
def with_check(p: float, finds: float) -> float:
    """Right at once, or wrong, found by the check, and right the second time."""
    return p + (1 - p) * finds * p

for finds in (0.0, 0.5, 0.9):
    better = with_check(0.95, finds)
    print(f"check finds {finds:.0%}: step {better:.1%}, 10 steps {chain(better, 10):.0%}")
```

```text
check finds 0%: step 95.0%, 10 steps 60%
check finds 50%: step 97.4%, 10 steps 77%
check finds 90%: step 99.3%, 10 steps 93%
```

This is the best argument for checks in the middle: a test, a schema, a lookup in the database. A good check turned 60% into 93% without a better model.

### The cost of one task

Suppose input costs $1 and output $5 per million tokens, and each model call takes about 2 seconds.

```python
def money(tokens_in: int, tokens_out: int) -> float:
    return (tokens_in * 1 + tokens_out * 5) / 1_000_000

def workflow_cost(calls=3, prompt=1_200, out=150):
    return money(calls * prompt, calls * out), calls * 2

def agent_cost(calls: int, start=2_500, per_step=600, out=150):
    tokens_in = sum(start + per_step * i for i in range(calls))
    return money(tokens_in, calls * out), calls * 2

rows = [("workflow", workflow_cost()), ("agent, 6 calls", agent_cost(6)),
        ("agent, 20 calls", agent_cost(20))]
for name, (dollars, seconds) in rows:
    print(f"{name:16} ${dollars * 1000:6.2f} per 1,000 tasks, {seconds:2} s")
```

```text
workflow         $  5.85 per 1,000 tasks,  6 s
agent, 6 calls   $ 28.50 per 1,000 tasks, 12 s
agent, 20 calls  $179.00 per 1,000 tasks, 40 s
```

The agent starts higher because its prompt holds all tool definitions. From 6 to 20 calls, the cost grew about 6 times, because the history is sent again on every step. Prompt caching lowers the price of the repeated part, but not the waiting.

## Pitfalls and interview traps

> [!TRAP]
> **Calling everything an agent.** One model call with a tool, inside a fixed flow, is a workflow step. In an interview, define the word before you use it. It shows that you know the difference.

> [!TRAP]
> **"Agents are the modern way, workflows are old."** Many good products are workflows, with an agent in one small place. The control flow is an engineering decision, not a generation of technology.

> [!TRAP]
> **Quoting the multiplication as a law.** 0.95 to the power of 10 assumes independent steps and no repair. Say that, then use it to argue for fewer steps and more checks.

> [!TRAP]
> **Autonomy by default.** An agent that can pay, send and delete from the first day will do it wrongly one day. Start with read-only tools and drafts. Add actions one by one, with approval.

> [!WARNING]
> An agent that reads outside text (emails, web pages, reviews) can be steered by that text. The more tools it has, the more damage is possible. A workflow limits this by design, because a hidden instruction can't add a step. The Prompt Injection topic explains it.

> [!SENIOR]
> Say what would change your mind. "I'd build the workflow, log every case that lands in the default branch, and look after four weeks. If those cases are many and all different, that is my evidence for an agent." This is a plan with data, not an opinion.

## Interview questions

### Q1. What is the difference between a workflow and an agent?

It's about who controls the next step. In a workflow, my code defines the order. The model does work inside a step, like classifying a message or writing a draft. In an agent, the model decides in a loop which tool to use next and when it's finished.

So a workflow is predictable, cheap and easy to test, but it handles only the paths I thought of. An agent can deal with new situations, but cost, time and behaviour vary from run to run.

They combine well. My usual design is a workflow with one step that is a small agent, for the part where I really can't predict the path.

### Q2. When would you choose an agent?

When four things are true. The steps can't be listed in advance, because each result changes what to do next. The task is valuable enough for many model calls. A result can be checked, by tests, by data or by a person. And a mistake can be found and undone.

Coding is the classic example: every bug needs a different path, and the test suite says if it worked. Investigating why a shipment got lost is another one.

If one of them is missing, I'd narrow the task or use a workflow. An unclear goal with no way to check the result is the worst case for an agent.

### Q3. Is a chatbot an agent?

Not automatically. A chatbot is a user interface, and behind it there can be any level.

If each message goes through search and then one model call, it's a workflow with a chat window. If the model can choose between tools and repeat until it's satisfied, it's an agent.

I ask this early in a project, because the word hides very different budgets. An FAQ bot for a school needs search, a good prompt and a handover to the office. A bot that changes timetables needs tools, permissions, confirmations and an audit log. Both are called "chatbot" in the first email.

### Q4. A single step is 95% reliable. What about ten steps?

With the simple model, 0.95 to the power of 10, about 60%. So four in ten runs contain a mistake.

Then I'd add the limits of that model. Steps aren't independent, and an agent can notice an error and correct it. So real numbers can be better or worse, and I'd measure whole runs instead of multiplying.

But the direction is right, and it tells me what to do: remove steps by building better tools, and check results in the middle. If a check finds 90% of the mistakes and the step runs again, ten steps go from about 60% to about 93%. That usually helps more than a slightly better model.

### Q5. A client says "I want an AI agent". What do you do?

I ask about the work, not the technology. Who does this task today? How often? Can I see 20 real examples? What happens when it goes wrong?

Then I sort the examples. Usually most of them follow two or three fixed paths, and a small rest is messy. I explain it simply: "I'll automate the common paths with fixed steps. That is cheaper, and I can promise you how it behaves. The rest goes to your team, with a prepared summary."

I still use the client's word in the proposal, because they'll look for it. But I write down exactly what the system may do alone, what needs a click, and what it never does. After a month we look at the leftover cases and decide if a real agent is worth it.

### Q6. How do cost and latency differ?

A workflow has a fixed number of calls with short prompts, so I can state cost and time per task. Independent steps can run in parallel.

An agent repeats its history on each step, so input tokens grow faster than the number of steps. Its steps are mostly sequential, because each depends on the last. Ten steps of two seconds are twenty seconds of waiting.

The important difference is the spread. I'd report the median and the 95th percentile for agents, and set a hard limit per run. For a mobile user, more than a few seconds needs progress messages, and more than about a minute should become a background job with a push notification.

### Q7. What is wrong with this design?

```text
Goal: a clinic wants appointment reminders with a personal tone.
Design: an agent with the tools query_database(sql), send_sms(number, text)
and get_weather(city). It runs every evening with the prompt
"Remind all patients who have an appointment tomorrow. Be friendly."
```

The steps are completely known: select tomorrow's appointments, fill in a text, send. That's a scheduled job with one SQL query, not an agent. The agent can forget a patient, send twice, or stop at its step limit in the middle of the list, and nobody would notice.

The tools are dangerous too. Free SQL reaches every record in a clinic, and `send_sms` can send any text to any number. Health data goes to a model for no benefit.

I'd write a loop in plain code with a template and a "sent" flag per appointment. If they really want variety, a model can write five templates once, and a person approves them.

### Q8. Can you mix workflows and agents?

Yes, and most good systems do. There are two directions.

**A workflow with an agent inside:** the code receives a claim, checks the customer and loads the contract. Then one step, "find out what happened", is an agent with four read-only tools and a limit of ten steps. Its result must fit a schema. After that, code continues with rules and approval.

**An agent with workflows as tools:** the agent chooses `reschedule_delivery`, and behind this one tool is a fixed, tested process with a transaction.

Both follow one idea: give freedom only where it's needed, and keep the critical parts in code. The schema at the border is important, because it turns the agent's free result into something normal code can check.

### Q9. How do you move from a workflow to an agent without a big risk?

In steps, with evidence. First I collect the cases where the workflow fails, because they become my test set. If they're few or all alike, I add a branch and stop there.

If they're really varied, I build the agent and run it in **shadow mode**: it works on real cases, but its answers go only to a log. I compare them with what people did.

Next it writes drafts that a person approves. The share of drafts sent without changes is my trust number. Only when it's stable, and only for low-risk actions, I remove the approval. A flag allows going back to the workflow at any time, and the old path stays as the fallback when the agent hits a limit.

### Q10. Your agent handles 80% of cases well. The product owner wants to launch without approval. What do you say?

I'd ask what the other 20% look like. "Doesn't know and hands over" is fine. "Confidently does the wrong thing" is not. So I split the number: correct, handed over, wrong and noticed, wrong and not noticed.

Then I put a price on it. If a wrong refund costs 40 euros and it happens in 3% of 2,000 cases a month, that is 2,400 euros, plus angry customers. Now we can compare it with the cost of approval clicks.

Usually there's a middle way: automatic below a small amount, approval above it, and never automatic for irreversible actions. I'd launch the safe part this week and let the data decide about the rest.

### Q11. How do you explain to a team that you removed their agent?

With their own traces. I'd show that, for example, 90% of the runs took the same four steps in the same order. An agent that always takes the same path is an expensive workflow.

Then I'd show the comparison on the same test cases: quality, cost, time, and the worst run. If the workflow is equal or better, the decision is easy. If it's worse on some cases, those cases show us where a small agent step should stay.

I'd also be fair: the agent wasn't wasted. It discovered which path works. Building an agent first to learn, then freezing the common path into code, is a good way to work.

### Q12. Will better models make workflows unnecessary?

Some of them. Workflows that only exist because an older model couldn't follow three instructions at once can be merged into one call. I check that again with each new model, because every removed step is less cost and less code.

Other reasons don't go away. A payment must happen exactly once. An audit needs the same order each time. A user wants an answer in two seconds. Known steps are still cheaper in code than decided by a model again and again.

So I keep steps that exist for **control**, and I regularly test whether I can delete the steps that exist because of a **model weakness**. I'd note that reason beside each step, so the next developer knows which kind it is.

## Problem solving

### Problem 1: Sort six requests

Choose the lowest level that works for each one, and give the reason in one sentence.

1. A library wants overdue notices.
2. A repair shop wants photos and messages turned into draft repair orders.
3. A travel agency wants to rebook groups when a flight is cancelled.
4. A school wants to answer parents' questions from its handbook.
5. A shop wants a weekly report: "why did sales change?"
6. A clinic wants a bot that decides who needs an urgent appointment.

#### Solution

| Request | Level | Why |
| --- | --- | --- |
| 1. Overdue notices | Plain code | Dates and a template, no language problem |
| 2. Repair drafts | Workflow | Same steps each time: extract, check, save, review |
| 3. Rebooking groups | Agent with approval | Path depends on seats, prices and people |
| 4. Handbook questions | Workflow | Search, then one answer with a source |
| 5. Sales question | Workflow first, then maybe an agent | Fixed queries answer the usual causes |
| 6. Urgent or not | Not for the model to decide | An error can harm a patient |

For number 5, start with the ten queries an analyst always runs, and let a model explain the results. If people keep asking "and why that?", you have a case for an agent with read-only queries.

For number 6, the bot can collect symptoms in a form and show emergency advice by fixed rules. A trained person decides. This may also count as a medical device in some countries, so the client needs legal advice before any code.

### Problem 2: Is full automation worth it?

A delivery company gets 3,000 complaints a month. A person needs 6 minutes for each, at $15 per hour. An agent costs $0.05 per case and is right in 92% of the cases. A wrong case costs $12 to repair. Checking a draft takes a person 1 minute, and you can assume they find every mistake and then do the case by hand. Compare three plans: people only, agent alone, agent with a check.

#### Solution

```python
CASES, HOURLY = 3_000, 15.0
minute = HOURLY / 60

people = CASES * 6 * minute
alone = CASES * (0.05 + 0.08 * 12)
checked = CASES * (0.05 + 1 * minute + 0.08 * 6 * minute)
for name, cost in [("people", people), ("alone", alone), ("checked", checked)]:
    print(f"{name:8} ${cost:7,.0f}")

break_even = (1 * minute) / (12 - 6 * minute)
print(f"alone is cheaper only below {break_even:.1%} mistakes")
```

```text
people   $  4,500
alone    $  3,030
checked  $  1,260
alone is cheaper only below 2.4% mistakes
```

Look at what decides the result. It's not the model price, which is only $150 a month. It's the **cost of a mistake**.

The agent with a check wins clearly. Working alone becomes cheaper only if fewer than about 2.4% of the cases go wrong. So the next step is not "remove the person". It is to find the case types where the error rate is already that low, and automate only those.

In a real answer, add one doubt: people get tired of checking and start to click "approve". So don't assume that they find every mistake. Test it by mixing in some known wrong drafts.

## Recap

- Workflow: your code decides the next step. Agent: the model decides, in a loop.
- Autonomy is a ladder. Start low, and go up only with evidence from real cases.
- Four questions: are the steps known, what does a mistake cost, is it worth it, can you check it?
- Errors multiply over steps. Fewer steps and checks in the middle help more than a slightly better model.
- Agents cost more per step as the history grows, and the slowest runs matter more than the average.
- Mix both: a small agent inside a workflow, or tested workflows as the agent's tools.
- For clients, translate "I want an agent" into what may happen alone, with a click, or never.
- Keep steps that give control. Test regularly if steps that hide a model weakness can go.
