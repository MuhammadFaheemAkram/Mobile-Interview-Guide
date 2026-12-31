---
title: Agents That Talk to Other Agents
summary: "Your agent needs an answer from another company's agent: what the A2A protocol settles, and the parts it leaves to you, from lost answers and circles to trust, contracts and the bill."
level: advanced
tags: [ai, agents, a2a, protocols, contracts, tracing]
checked: 2026-12-31
---

## Overview

On Saturday, one customer asks a shop's assistant where her parcel is. On Monday, three companies look at their logs:

```text
shop     asks carrier  "Where is parcel 8841?"               104 tasks  WORKING
carrier  asks depot    "Is parcel 8841 on your shelf?"       104 tasks  WORKING
depot    asks shop     "Which address is on parcel 8841?"    104 tasks  WORKING
```

The shop's agent had one rule for questions about parcels: ask the carrier. So when the depot asked the shop, the circle was closed. 312 tasks for one question: no error anywhere, and none of them finished. Each company saw only a partner that asked a lot that day.

Each agent did its job. What was missing was the part between them.

An open protocol called **A2A** (Agent2Agent) describes how one agent finds another, gives it work and follows that work. It says nothing about circles, about who pays, or about the person who asked first. Those you must agree on yourselves.

So treat a foreign agent like a **supplier**. You need an order number, a deadline, a check of what arrives and an agreement about the bill. Interviewers rarely ask you to recite the protocol. They ask what happens when the answer is lost, late, wrong or expensive.

## How it works under the hood

### First: does it have to be an agent?

Choose by who does the thinking.

| | Plain API | MCP | A2A |
| --- | --- | --- | --- |
| You call | A fixed function | A tool your model picks | Someone else's agent |
| Who plans | Your code | Your model | Their model, unseen |
| Takes | Milliseconds | Mostly seconds | Seconds to days |
| Asks back | No | Rarely | Yes, it's normal |

"Give me the status of parcel 8841" is a lookup. If the carrier has an API for it, take the API: it's cheaper, faster and gives the same answer twice.

A2A pays when another team's side has to **work something out**: a new delivery plan for twelve pallets, with a question back about the ramp at the shop. Within one application, a function call or a queue is enough, as the Multi-Agent Systems topic explains.

### The card is an advert

An agent publishes an **Agent Card**, a JSON file at `/.well-known/agent-card.json`. It contains the name, the skills, the addresses, the protocol version and the login method.

A card tells you what somebody **says** about their agent. It may carry a signature, which is optional. A valid signature shows who published the text and that nobody changed it. It doesn't show that the agent is good, or honest, or allowed to see your data.

One trap sits in the signature itself. Its header may point to the address of the key. A forger points to their own key, and the check passes. So accept only keys that you already have from another way, such as the contract.

In a company, people choose partners, not the model. The approved partners stand in a list with the address, the key and an owner on both sides. A model that picks strangers by their description is easy to fool: that text goes straight into its context.

### A task has a life

You send a **message**. The answer is either a message, for quick things, or a **task** with an id and a state. The results of a task are called **artifacts**.

```mermaid
stateDiagram-v2
  [*] --> SUBMITTED
  SUBMITTED --> WORKING
  SUBMITTED --> REJECTED
  WORKING --> INPUT_REQUIRED: asks you
  INPUT_REQUIRED --> WORKING: you answer
  WORKING --> COMPLETED
  WORKING --> FAILED
  WORKING --> CANCELED
```

On the wire, each name starts with `TASK_STATE_`. There is one more waiting state, `AUTH_REQUIRED`: the agent needs a right that it doesn't have. Grant it through a login flow and never by a password in a message, because agents in between can read that.

Three groups matter for your code:

- **It moves**: submitted, working. Look again later.
- **It waits for you**: input or authorisation required. Nothing will happen until you act.
- **It's over**: completed, failed, cancelled, rejected. A finished task takes no more messages. A follow-up is a new task that names the old one in `referenceTaskIds`.

A task that waits for you looks like success to careless code: HTTP 200, a status, some friendly text. And `COMPLETED` only says that the other agent **thinks** it's finished.

### Wait, ask, listen or be called

Does `SendMessage` wait for the result? The 1.0 text contradicts itself. One part says that the call returns at once. The part about the field `returnImmediately` says that by default it waits until the task is over or needs you.

So servers may differ. For long work, always set `returnImmediately` to true, because nobody wants a connection open for ten minutes. Give the call a short timeout too, and follow the task in one of three ways:

| Way | Good for | Weak spot |
| --- | --- | --- |
| Ask (`GetTask`) | The simple default | Slow news, many requests |
| Stream | A person watches the screen | Breaks with the network, then subscribe again |
| Push to your address | Hours and days | Doubles, losses, a public endpoint |

Push is tried at least once, so the same event can arrive twice. The sender may also give up after some failures. So a push is a reason to look, and a slow poll, say every 15 minutes, runs beside it.

Your push endpoint is open to the internet. It checks the credentials, checks that the task id is one of yours, answers quickly and does the work afterwards.

### Questions go back up

The circle at the start has a cause in the design. The depot needed an address and opened a **new** task at the shop. It should have asked in the task it already had.

```mermaid
sequenceDiagram
  participant S as Shop
  participant C as Carrier
  participant D as Depot
  S->>C: 1. where is it?
  C->>D: 2. with you?
  D-->>C: 2. address?
  C-->>S: 1. address?
  S->>C: 1. here it is
  C->>D: 2. here it is
```

The number is the task. `INPUT_REQUIRED` carries the question up the chain until someone knows the answer, and no new task is born.

You can't force partners to work like this, so you also need a guard. A2A 1.0 has no hop count and no loop limit. Messages have a free field `metadata`, and there the partners agree on two values:

- a **root id**, made once by whoever started everything, and passed on unchanged
- a **depth**, one more at each hop

Suppose I'm waiting for somebody's answer under a root id, and now a request with the same root id comes in. That's almost certainly a circle. I refuse with `REJECTED` and a reason ("ask back in the task you came from"), without knowing the path in between. At the shop, that would have been the third task, not the 312th.

A partner may forget these fields or send wrong ones. So the last guard is your own limit: tasks and money per partner, per hour.

### What the protocol leaves to you

- **The person behind the request.** The login tells the carrier that the shop's agent is calling. It doesn't say for which customer. If the answer depends on that, the token must name both. The topic An Agent's Own Identity and Rights shows how.
- **The bill.** Their model costs money, and so does yours. Agree on a price per finished task and on what a rejected or failed one costs.
- **The trace.** You see your half, and the other company won't open its logs. Send your own reference and store their task id.
- **The meaning.** The version in the `A2A-Version` header covers the protocol. No version covers what "delivered" means to a carrier. (Send this header each time: if it's missing, the server must assume the old version 0.3.)

> [!NOTE]
> **Coming from mobile or backend:** you know this relation from payment providers. You keep your own order number, you never trust a client-side "success", you expect each webhook twice, and at the end of the month somebody compares two lists. An agent adds one thing: the answer is written by a model, so it can be fluent and wrong.

## Code examples

We play both sides with small fakes. The field names are those of A2A 1.0.

### The request

```json
{"jsonrpc": "2.0", "id": 1, "method": "SendMessage", "params": {
  "message": {
    "messageId": "shop-8841-a",
    "role": "ROLE_USER",
    "parts": [{"data": {"parcel": "8841", "question": "arrival_date"}}],
    "metadata": {"rootId": "shop-q-5512", "depth": 1, "ourRef": "8841-a"}},
  "configuration": {"returnImmediately": true}}}
```

Look at what isn't there: the customer's name, her phone number, the chat. The carrier knows the parcel. The names inside `metadata` are our own agreement and not part of the standard.

### Decide the next move

Every result goes through one function. It knows both shapes, all states and a deadline.

```python
WAITS_FOR_US = {"INPUT_REQUIRED": "answer their question",
                "AUTH_REQUIRED": "get a right, or give up"}

def next_move(result: dict, waited: int, deadline: int) -> str:
    if "message" in result:
        return "check the answer"               # quick answer, no task to follow
    task = result["task"]
    state = task["status"]["state"].removeprefix("TASK_STATE_")
    if state == "COMPLETED":
        return "check the answer" if task.get("artifacts") else "done, but empty"
    if state in ("FAILED", "REJECTED", "CANCELED"):
        return "plan B"
    if waited >= deadline:
        return "cancel, then plan B"
    return WAITS_FOR_US.get(state, "look again later")

def task(state, **more):
    return {"task": {"id": "t-1", "status": {"state": f"TASK_STATE_{state}"}, **more}}

for result, waited in [(task("WORKING"), 5), (task("INPUT_REQUIRED"), 5),
                       (task("COMPLETED"), 9), (task("REJECTED"), 1),
                       (task("WORKING"), 30), ({"message": {"parts": []}}, 0)]:
    print(next_move(result, waited, deadline=30))
```

```text
look again later
answer their question
done, but empty
plan B
cancel, then plan B
check the answer
```

A state that the code doesn't know counts as "look again", and the deadline ends it. "Plan B" is a product decision made before launch: the last known date, a link to the carrier's page, or a person.

### Check what arrives

The carrier's agent says `COMPLETED`. Does the answer fit the question?

```python
from datetime import date

def accept(answer: dict, parcel: str, today: date) -> str:
    if answer.get("parcel") != parcel:
        return "refused: answer is about another parcel"
    try:
        day = date.fromisoformat(answer["arrival_date"])
    except (KeyError, TypeError, ValueError):
        return "refused: no usable date"
    if not 0 <= (day - today).days <= 30:
        return f"refused: {day} can't be right"
    return f"ok: {day}"

TODAY = date(2027, 1, 11)
for answer in [{"parcel": "8841", "arrival_date": "2027-01-13"},
               {"parcel": "8814", "arrival_date": "2027-01-13"},
               {"parcel": "8841", "arrival_date": "2026-01-13"},
               {"parcel": "8841", "arrival_date": "Wednesday, I think"}]:
    print(accept(answer, "8841", TODAY))
```

```text
ok: 2027-01-13
refused: answer is about another parcel
refused: 2026-01-13 can't be right
refused: no usable date
```

Ask for a `data` part with fixed fields and not for prose. Free text from a partner may be shown to a person as a quote. It should never decide which tool your agent calls next.

### The answer that got lost

You order a pickup, the network breaks, and no answer comes. Was the order placed? The protocol lets the server drop a second message with the same `messageId`, but it doesn't have to.

```python
class Partner:
    def __init__(self, drops_doubles: bool):
        self.tasks, self.drops_doubles = [], drops_doubles

    def send(self, message: dict, lose_answer: bool = False) -> dict:
        for old in self.tasks:
            if self.drops_doubles and old["messageId"] == message["messageId"]:
                return old
        self.tasks.append({"id": f"t-{len(self.tasks) + 1}", **message})
        if lose_answer:
            raise TimeoutError
        return self.tasks[-1]

def order(partner: Partner, look_first: bool) -> int:
    message = {"messageId": "pickup-77", "ourRef": "pickup-77"}
    try:
        partner.send(message, lose_answer=True)
    except TimeoutError:
        known = [t for t in partner.tasks if t["ourRef"] == message["ourRef"]]
        if not (look_first and known):
            partner.send(message)                # same id as the first time
    return len(partner.tasks)

print("blind retry, partner keeps doubles:", order(Partner(False), look_first=False))
print("blind retry, partner drops doubles:", order(Partner(True), look_first=False))
print("look first, partner keeps doubles: ", order(Partner(False), look_first=True))
```

```text
blind retry, partner keeps doubles: 2
blind retry, partner drops doubles: 1
look first, partner keeps doubles:  1
```

Two trucks arrive in the first case. In real life, `partner.tasks` is a call to `ListTasks`. It can't search by your message id. So the contract must say that the partner gives your reference back in the task's metadata.

## Pitfalls and interview traps

> [!TRAP]
> **HTTP 200 means it worked.** The request was understood, no more. The task may be rejected, or it waits for an answer from you. Read the state, and give every task a deadline of your own.

> [!TRAP]
> **"The card is signed, so we can trust the agent."** The signature proves the author of the text. Take the key from your contract and not from an address inside the card. Trust in the work comes from tests and from checking each answer.

> [!TRAP]
> **Sending the whole conversation "for context".** The other agent belongs to another company, with its own logs and its own model provider. Send the fields it needs. A chat history contains addresses, complaints and other people's names.

> [!SENIOR]
> Write down who loses money when the answer is wrong. Two agents agree on a delivery on Sunday, and Sunday costs 90 euros extra. Neither company's staff saw it. A senior answer names the limit up to which an agent may agree alone, and the person who confirms everything above it.

## Interview questions

### Q1. What does A2A give you that a normal HTTP API doesn't?

A shared shape for work that takes time and may need a conversation. I find the other agent through its card, send a message and get back a task with an id. Then I can ask for its state, stream it, cancel it or answer a question in the middle. All partners do this in the same way, so I write that code once.

What it doesn't give me is quality or trust. If the answer is wrong, late or expensive, that's a matter of my checks, my deadlines and our contract. And for a simple lookup, a normal API stays the better choice.

### Q2. Another team offers you an API, an MCP server and an A2A agent. Which one do you take?

I look at who should do the thinking. If my code knows exactly what it needs, for example a price for an article number, I take the API. It's fast, cheap and testable.

If my model should decide during a conversation which of their functions it needs, MCP fits. The functions are described for a model, and my agent keeps the plan.

I take the A2A agent when the work itself is theirs: it needs their knowledge, takes minutes or days, and may come back with a question. I give up control over how it's done.

In doubt I start with the API, because it has the fewest ways to fail.

### Q3. What is in an Agent Card, and how far do you trust it?

The card is a JSON file at a known address. It names the agent, its skills, the addresses with protocol and version, the login method and the formats it accepts.

I trust it as much as a company's brochure. It's a claim. If it's signed, I know who wrote it, as long as I check with a key that I got from the partner directly. The card may point to a key itself, and a forger would point to their own.

In production, the model doesn't choose partners by reading cards. We keep a list of approved ones, compare the current card with the version we tested, and look at changes. The description is also untrusted text, so I keep it away from an agent with powerful tools.

### Q4. Which states can a task have, and what does your client do in each?

I think in three groups. Submitted and working mean that it moves, so I look again later. Input required and authorisation required mean that it waits for me: nothing happens until somebody on my side acts. Completed, failed, cancelled and rejected are the end.

Clients fail in the middle group. If I only wait for "completed", a task that needs an answer hangs for ever.

Completed isn't the end of my work either. I check that a result exists and fits the question. And every task has a deadline on my side, because "working" can last for days. After it, I send a cancel, which is only a request, and use the fallback.

### Q5. Your request to the partner's agent timed out. Do you send it again?

For a question, yes. For something with an effect, such as ordering a truck, not blindly, because the first request may have arrived.

I send the retry with the same message id. The protocol allows the partner to recognise doubles by it, but doesn't promise it. So I ask for that in the contract and test it: send the same message twice, expect one task.

If the partner can't do it, I look before I repeat. I list my recent tasks there and search for my own reference number. When it's there, I continue with that task. If nothing is there, I wait a little and look again before I send, since the first message may still be on its way. If I can't find out, a person calls the partner. That's cheaper than two trucks.

### Q6. The partner's work takes about four hours. How do you get the result?

I set `returnImmediately`, so that the call comes back with a task and doesn't wait for the end. I don't rely on the default, because the 1.0 text is unclear there. I store the task id with my own order number, and no process of mine sits there waiting.

Then I register a push address, so their server calls mine when something changes. A push can arrive twice or never. So my endpoint checks credentials and task id, answers, and a worker then loads the real state of the task. A job also asks for all open tasks every 15 minutes.

Streaming I'd use only while a person watches the screen. And I set a time, say six hours, after which someone on our side learns that the answer is missing.

### Q7. How do you stop agents of different companies from asking each other in circles?

By design first: a question goes back up the task it belongs to. If the depot needs an address, it sets its task to "input required" and doesn't open a new task with someone else.

Then a guard. The one who starts makes a root id, and everybody passes it on with a depth that grows by one. If a request comes in under a root id for which I'm myself waiting on somebody, I reject it and say why. I also reject above a depth of, say, four.

The protocol has no such field, so partners must agree on it, and one of them will forget. So the last guard is mine alone: a limit of tasks and money per partner and hour, with an alert. It doesn't prevent a circle, but it makes it a cheap one.

### Q8. What is wrong with this client?

```python
async def arrival(parcel, customer):
    card = await get_json("https://carrier.example/.well-known/agent-card.json")
    result = await send(card, f"When does {parcel} arrive? Customer: {customer}")
    task = result["task"]
    while task["status"]["state"] != "TASK_STATE_COMPLETED":
        await asyncio.sleep(1)
        task = await get_task(card, task["id"])
    return task["artifacts"][0]["parts"][0]["text"]
```

It can run for ever. Failed, rejected and cancelled are never "completed", and a question from the carrier is ignored. There's no deadline, and it asks every second.

The answer may also be a plain message without a task, and then `result["task"]` crashes.

It sends the whole customer record to another company for a question about one parcel. It loads the card on each call and goes to whatever address stands in it today. And the text of a foreign model is returned as a fact, unchecked.

I'd pin the partner's address, send only the parcel, handle all states with a time limit, and ask for fields that I can check.

### Q9. How does the partner know for which customer your agent is asking?

From the protocol alone, it doesn't. The login proves that the caller is our agent. Which person stands behind it isn't part of A2A.

Often that's fine. The carrier answers for every parcel of our account, and we check that this customer may see this parcel **before** we ask.

If the partner must decide per person, for example an insurer with a patient, a customer number in the text isn't enough, because a model or an attacker could write any number there. Then we need a token that names the person and our agent, issued for this partner, with a small scope and a short life. Both companies must agree on who issues it, so I raise this in the first meeting.

### Q10. What may your agent send to a foreign agent, and how do you treat what comes back?

Out goes the smallest set of fields for the task, built by code and not written freely by the model. No chat history, no internal notes. Each partner has a list of allowed fields.

What comes back is text from outside. It may be wrong, and it may contain an instruction, because their agent reads emails and web pages too. So I ask for structured data, check it against the question, and never let their text trigger a tool with an effect.

If the answer should start something, such as a refund, our own rule decides, with the partner's answer as one input. And I log what we sent, in case a customer asks.

### Q11. (Senior) The partner improves its agent on a Friday. On Monday your success rate is lower, but the protocol version hasn't changed. How do you prevent that?

The protocol version covers the envelope. The behaviour behind it is a prompt and a model, and it can change every day.

So I want three things. In the contract: the agent's own version in the card, a notice before larger changes, and a test address with the new version. On our side: perhaps 40 fixed questions with expected fields, run each night and before each of their releases. And in production: numbers per partner, such as the share of answers that our check refuses, and questions back per task.

On Monday I'd see the refusals rise and could compare with the version in the card. Then I can switch to plan B for this skill and send the partner ten concrete cases.

### Q12. (Senior) Who pays when agents work for each other, and how do you keep the cost under control?

At first, both sides pay their own model calls. So a chatty partner costs me money even when its service is free, because each question back is another turn on my side.

I'd agree on a price per **finished** task, because a price per message rewards long talks. The contract also says what failed, rejected and cancelled tasks cost.

I count per partner and per root id: tasks, turns, my own tokens, their fee. One customer request has one budget. If a question worth two cents can cause two euros of work, somebody must say yes first.

At the end of the month, we compare my list of task ids with their invoice. Without stored ids, I can only pay and hope.

### Q13. (Senior) Customers got wrong delivery dates through your partner's agent. The partner says that all its tasks completed normally. How do you investigate?

Both can be true, since completed doesn't mean correct. I can't see inside their system, so I need evidence at the border.

For each call I've stored their task id, the version in their card, what we sent, what came back, and the times, all under our own run id. I take ten wrong cases and compare three things: the raw answer, what our check made of it, and what our agent told the customer. Often the fault is on my side, for example a date without a time zone, or a "planned" date that my agent presented as fixed.

If the raw answer was wrong, I send the partner the task ids and times. They can look those up in their logs.

Meanwhile I show the date as "not confirmed". Afterwards the missing check and these ten cases go into the nightly test.

## Problem solving

### Problem 1: One page for the contract

A furniture shop and a carrier want to connect their agents: ask for dates, move a delivery, order a return. The protocol is A2A 1.0. Write the points that the two teams must agree on, beyond the protocol.

#### Solution

| Point | Agreed text |
| --- | --- |
| Skills | `date`, `move`, `return`, each with input and output fields |
| Meaning | "Planned" and "confirmed" are two different fields |
| Doubles | Same `messageId`: same task, for 7 days |
| Reference | Our number comes back in the task's metadata |
| Time | `date` in 1 minute, `move` in 2 hours, then an alarm |
| Circles | Root id and depth passed on, refused above 4 |
| Limits | 600 tasks an hour, moves above 90 euros need a person |
| Data | Parcel number and postcode, no names, logs kept 30 days |
| Change | 14 days' notice, new version on a test address |
| Money | Per finished task, failed and rejected ones are free |
| People | A name and a phone number on each side, weekends too |

The numbers are examples. What matters is that each line has a **test**: send a message twice, send depth 5, ask for a parcel that isn't yours, let a task wait for two hours.

Teams forget the last line: two people must be able to talk.

### Problem 2: Agree on Thursday

Your agent and a workshop's agent look for an appointment. After 40 messages they still "confirm" to each other, each in slightly different words. Neither is broken. What do you change?

#### Solution

No moment closes the matter, and each polite message gets an answer. Move the end from the words into the data:

```text
1. propose   {"slot": "2027-02-04T10:00+01:00", "offer": "w-31", "valid_until": ...}
2. accept    {"offer": "w-31"}
3. the workshop's CODE books it and completes the task with a booking number
```

- "Thursday sounds good" isn't an acceptance, `accept w-31` is.
- Code makes the booking and completes the task. A finished task takes no more messages, so there's no place left for a thank you.
- After six turns without a booking, a person gets the offers and picks one.

The same shape works for prices and quantities. The models may talk about wishes. The agreement itself is a record with an id.

## Recap

- A foreign agent is a supplier: order number, deadline, check on arrival, agreed bill.
- Use an API for a lookup, MCP when your model picks functions, A2A when another team's agent does the work and may ask back.
- A card is a claim. A signature shows who wrote it, if you check it with a key from your contract.
- Read the task state. Some states wait for you, and `COMPLETED` doesn't mean correct.
- Don't rely on the default of `SendMessage`. For long work, set `returnImmediately`, take pushes as hints and poll slowly.
- The protocol doesn't promise to drop doubles. Use the same message id, your own reference, and look before you repeat.
- Questions go back up the task. A root id and a depth stop circles, and your own limit per partner catches the rest.
- The person behind the request, the bill, the trace and the meaning of the words are yours to agree on.
- Store their task id and card version with every answer. That's your evidence at the border.
