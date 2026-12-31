---
title: Connecting Old Company Systems
summary: "How an agent works with an order system from 2004, a nightly file or a mainframe: one service in between that knows the unwritten rules, reads before it writes, and never believes a success message without looking."
level: senior
tags: [ai, agents, integration, legacy, idempotency, reconciliation]
checked: 2026-12-31
---

## Overview

A wholesaler for work clothes lets an agent place refill orders in its old order system. The first evening looks perfect:

```text
19:02:11  tool    create_order  ref=agent-1  item=gloves  qty=200
19:02:12  result  type=S  message="Order created"  number=4711
19:02:14  agent   "Done. The order number is 4711."
```

In the morning there is no order 4711. The log doesn't lie, and the model did nothing wrong. In this system, creating an order and **saving** it are two calls. Everybody who worked with it in 2009 knew that. Nobody wrote it into the tool description.

Most companies run on such systems: an **ERP** (the program for orders, stock and accounts), a web service with XML, a file that arrives at two in the morning, a mainframe. They hold the data that makes an agent useful. They were built for trained people and a few well-known programs, not for a caller that is fast, tireless and new every time.

Interviewers ask about this because it is where agent projects get slow. They want to hear three things: which door you use, what you put in front of it, and how you know that a write really happened.

## How it works under the hood

### Choose the door

Almost every old system has more than one way in. For a write, start at the top of this list:

| Door | Good for | Watch out for |
| --- | --- | --- |
| Documented API or web service | Reading and writing | Limits, versions, licence terms |
| Its own functions or import job | Writes that keep its rules | Separate save, strange errors |
| Files, in and out | Many rows, once a night | The answer comes tomorrow |
| A read copy of the database | Lists, search, reports | Values without their meaning |
| The screen | When nothing else exists | Slow and fragile |

**Never write into the tables directly.** The old program checks credit limits, books stock and writes a history when somebody saves an order. An `INSERT` does none of that. The row looks right, and three weeks later the stock is wrong.

For reading, a copy is often the best door of all. It can be filled every night, or within seconds by reading the database's own log, which the Change Data Capture topic in the data track explains. The agent can then ask a hundred questions, and the old system feels nothing.

### One service in between

Don't give the model the old system's functions. Put a small service of your own in front, with a few tools in the words of the business: `find_order`, `stock_of`, `propose_order`.

```mermaid
flowchart TD
  A["Agent"] -->|business words| S["Your service"]
  S -->|read| C["Read copy"]
  S -->|write| Q["Table of requests"]
  Q --> O["Old system"]
  O -->|read back| S
```

Architects call this an **anti-corruption layer**: the strange ideas of the old system stop there and don't spread into the new code. For an agent it has a second job. It holds everything that would otherwise end up as a paragraph in a prompt: call `save` afterwards, never send more than 99 lines, customer numbers have ten digits with zeros in front.

A rule in a prompt is followed most of the time. A rule in the service is followed every time, by the next agent too.

### One language for the fields

Old data is full of meaning that isn't written down. `X` means yes. Unit `KAR` is a box. The date `00000000` means "none", and `99991231` means "for ever". A customer with the name `DO NOT USE` is a note from a colleague.

Files from a mainframe add one more layer. Fields sit at fixed positions, and the number of decimal places stands only in a separate description of the record. `0001250` may be 12.50 or 1,250. Ask for that document first.

Translate at the border, once. The service returns `"unit": "box"` and `"blocked": true`, with the currency, and every time with its time zone. The model never sees the codes, so it can't guess what they mean.

The important case is the code you don't know. **Stop with an error, don't pass it on.** A model that receives `unit: PAL` will make something plausible out of it, and nobody will notice.

### Read first, write later

Go in four stages, and let numbers decide when the next one starts:

1. **Read.** The agent answers questions. A mistake costs a wrong sentence.
2. **Dry run.** It prepares each write, but only stores it. You compare with what the clerks entered for the same cases.
3. **Propose.** The row waits in a **staging table**, a table for data that hasn't been accepted yet. A person releases it, and the old system's own import takes it from there.
4. **Write alone**, for the kinds of case that were right in the dry run, with a limit per order and per day.

The dry run is the cheapest teacher you'll get. Suppose 40 of 400 orders differ from the clerk's version. Usually a handful of rules is behind them, and each is a rule that somebody knew and nobody mentioned.

### A write without a second chance

New APIs accept an idempotency key, a fixed name for one action, so that a repeated request has no second effect. The Running Tools in Production topic explains it. Old systems rarely have that. You build it yourself from three parts:

- **A reference of your own.** Nearly every order form has a free field, such as "your reference". Put your request key there. Check its length, and check that you can search by it.
- **A record before the call.** Your table says "agent-3 is being sent" before anything leaves.
- **A look before each send.** Search for the reference first. If it's there, take the number and don't send.

The difficult moment comes after a timeout. You look, and find nothing. That is **not** proof: the old system may still be working on the first request and save it a minute later. So the state is "unknown", and a new attempt is allowed only when the first one can no longer finish. The longest time a job may run in the old system is a number to ask for on day one.

### Slow, fragile and closed at night

A clerk opens perhaps 30 orders an hour. An agent can open 30 in a second, and ten agents work at the same time. A system that ran quietly for fifteen years can fall over on the first morning.

- **A limit for everybody together.** It belongs in the service, not in each agent: for example four calls at once, and a queue behind them.
- **Short work.** Some old systems lock an order while it is open. If a run opens a record and then thinks for a minute, a person in the office sees "locked by AGENT01". Read, close, think, then write.
- **Closing times.** At night there are backups and accounting jobs. The service knows the calendar and answers "closed until 05:30", and the write waits in its table.
- **Say how old the data is.** Each answer from a copy carries `as_of`. "120 in stock at 02:00" is true. "120 in stock" may not be.

### Compare both sides every night

Each single step can be right and the total still wrong. A person changes an order by hand, a file is loaded twice, a save fails quietly. So a job compares your table of requests with the old system, by reference, and lists the differences. This is **reconciliation**, and bookkeepers have done it for centuries.

It only helps if each difference has an owner by the next morning. A list of 300 open differences is a list that nobody reads.

### The people, and two examples of today's rules

The most valuable part of the old system is a person. Find the colleague who is called when something breaks, sit beside them for a day, and write down each "ah, but in that case we...". Put this time into the plan, with a name and a week.

Also read the contract. Some makers now say in writing how an AI agent may come in. Two examples, as of December 2026:

- **SAP.** Its API policy of April 2026 doesn't allow AI systems that plan and run chains of API calls on their own, except through routes that SAP endorses, such as its own gateways for agents and MCP. A login that works technically is no permission.
- **IBM mainframes.** z/OS Connect puts an HTTP API in front of programs on the mainframe, and recent versions can also show those operations as MCP tools.

Such rules change within months. The habit to keep: ask the maker's current terms and your own legal colleague before the pilot, not after it.

## Code examples

### "Created" isn't "saved"

This small copy of an old system behaves like the one in the opening. The number is real, and the order disappears with the session:

```python
class OldSystem:
    """A stand-in for an old order system. Creating and saving are two calls."""

    def __init__(self):
        self.saved = [(4710, "web-88", "gloves", 10)]
        self.open_work = []             # only this session can see it

    def create_order(self, ref: str, item: str, qty: int) -> dict:
        number = self.saved[-1][0] + len(self.open_work) + 1
        self.open_work.append((number, ref, item, qty))
        return {"type": "S", "message": "Order created", "number": number}

    def save(self) -> None:
        self.saved += self.open_work
        self.open_work = []

    def close_session(self) -> None:
        self.open_work = []             # what was not saved is gone

    def find(self, ref: str) -> list[int]:      # reads as a new session does
        return [order[0] for order in self.saved if order[1] == ref]

old = OldSystem()
print(old.create_order("agent-1", "gloves", 200))
old.close_session()
print("orders with this reference:", old.find("agent-1"))
```

```text
{'type': 'S', 'message': 'Order created', 'number': 4711}
orders with this reference: []
```

SAP developers know this pattern well: most of its business functions (**BAPIs**) don't save by themselves. The caller has to send a second call, `BAPI_TRANSACTION_COMMIT`.

### A connection that gives up too early

Next comes the network. When `slow` is set, our side stops waiting, and the old system finishes later without telling us:

```python
class SlowDoor:
    """The call to the old system. It can give up before the old system does."""

    def __init__(self, old: OldSystem):
        self.old, self.late, self.slow = old, [], False

    def order(self, ref: str, item: str, qty: int) -> None:
        if self.slow:
            self.late.append((ref, item, qty))
            raise TimeoutError
        self.old.create_order(ref, item, qty)
        self.old.save()                 # the unwritten rule lives here

    def old_system_finishes(self) -> None:
        self.slow = False
        while self.late:
            self.order(*self.late.pop())
```

### Look, record, send, read back

```python
LONGEST_JOB = 900           # seconds: after this, the old system has given up too

class OrderService:
    def __init__(self, door: SlowDoor):
        self.door = door
        self.requests: dict[str, dict] = {}         # a real one is a table

    def place(self, ref: str, item: str, qty: int, now: int) -> dict:
        order = (item, qty)
        row = self.requests.setdefault(ref, {"order": order, "sent": None})
        if row["order"] != order:
            return {"error": "This reference belongs to another order."}
        found = self.door.old.find(ref)
        if len(found) > 1:
            return {"state": "needs a person", "numbers": found}
        if found:
            return {"state": "done", "number": found[0]}
        if row["sent"] is not None and now - row["sent"] < LONGEST_JOB:
            return {"state": "unknown", "next": "Look again later. Don't resend."}
        row["sent"] = now                           # written before the call
        try:
            self.door.order(ref, item, qty)
        except TimeoutError:
            return {"state": "unknown", "next": "Look again later. Don't resend."}
        return self.place(ref, item, qty, now)      # read it back
```

"Done" is said in exactly one place: after the order was found in the old system. The return value of the call isn't used at all. If somebody removed the `save` line, the answer would be "unknown", never a false "done". A real version also compares item and quantity, and needs a lock per reference, so that two workers can't send at the same time.

**Read back in a new session.** Inside the session that created the order, a system can show you your own unsaved work. The check would find 4711, say "done", and be wrong in the same way as the opening.

```python
door = SlowDoor(old)
service = OrderService(door)
print(service.place("agent-2", "masks", 50, now=0))
door.slow = True
print(service.place("agent-3", "gloves", 200, now=10))
print(service.place("agent-3", "gloves", 200, now=40))
door.old_system_finishes()
print(service.place("agent-3", "gloves", 200, now=130))
print(service.place("agent-3", "gloves", 900, now=140))
print("orders for agent-3:", len(old.find("agent-3")))
```

```text
{'state': 'done', 'number': 4711}
{'state': 'unknown', 'next': "Look again later. Don't resend."}
{'state': 'unknown', 'next': "Look again later. Don't resend."}
{'state': 'done', 'number': 4712}
{'error': 'This reference belongs to another order.'}
orders for agent-3: 1
```

The third line matters most. Thirty seconds after the send, the order isn't there, and a simple "search, then send again" would have ordered 400 gloves.

## Pitfalls and interview traps

> [!TRAP]
> **"The call returned success, so it's done."** Old systems report that they accepted the call, not that the order exists. Read it back in a new session, by your own reference, before anyone hears "done".

> [!TRAP]
> **Search, find nothing, send again.** Right after a timeout, an empty search only means "not yet". Wait until the first request can no longer finish.

> [!TRAP]
> **One tool per old function.** Three hundred functions with names like `ZMM_ORD_CHG2` become three hundred tools. The model picks a wrong one, and the business rules live nowhere. Build five tools for tasks.

> [!TRAP]
> **Retrying every HTTP 500 of a SOAP service.** With SOAP 1.1, the older XML style of web service, an error in the request, such as a refused order, also comes back as 500, with the reason in the `Fault` part of the body. Read that first. "Customer is blocked" won't get better on the third try.

> [!SENIOR]
> Put the service under the name of a team, not of the agent project. After a year, three agents, an app and a report use it. If it still belongs to a finished pilot, nobody adds the next unwritten rule, and each new agent starts to talk to the old system directly.

## Interview questions

### Q1. How do you connect an agent to a system that has no modern API?

First I look for all the doors. There is often an import job, a function interface or a nightly export that nobody mentioned. The screen is my last choice.

Then I build a small service in front. The agent gets a few tools in business words, and the service translates, limits the load and knows the special rules. For reads I prefer a copy, because the agent can't hurt it.

I start with reading only. Writes come later, first as proposals that a person releases.

The most useful hour is the one with the colleague who has looked after that system for years. The technical connection is usually the smaller part of the work.

### Q2. Why not give the agent a read-only SQL login to the old database?

Read-only prevents damage to the data, but not to the system. One bad join over ten years of orders can slow down the whole office. So at least it should be a copy.

The larger problem is meaning. The table says `STAT = 4` and `LOEVM = X`. A person who knows the system reads "shipped, but deleted later". The model reads something plausible and sounds sure.

There are rights, too. The old program hides salaries or other branches on the screen. In the table, everything is visible.

I'd offer a few views or endpoints with clear names, translated codes and row rules. For free questions by analysts, a copy in the warehouse with documented tables is the better place.

### Q3. The old system answers "Order 4711 created". When may the agent tell the user that it's done?

When we've found the order again, in a new session, with our reference and the right quantity.

There are several ways in which the message is true and the order still missing. Creating and saving can be two calls. The order can be parked for a credit check. Or a job at night rejects it.

So the service has three results: done, refused, unknown. Only the look-up can produce "done". If the old system processes in batches, the honest sentence is: "The order was handed over at 16:10 and will be confirmed tomorrow morning."

This costs one more read per write. Compared with a customer who waits for a delivery that doesn't exist, that's nothing.

### Q4. The old system knows no idempotency keys. How do you avoid double orders?

I bring my own key. It goes into a free text field of the order, such as "your reference", and into a table on my side, before I send.

Before each send I search for the reference. If it's there, I take over the number. If my last attempt ended in a timeout, I don't send again at once, because the old system may still be working. I wait longer than its longest job, look again, and only then allow a second try.

If there is no free field, I search for a combination: customer, item, quantity, day. That can find a real second order by mistake, so this case goes to a person.

At night a comparison finds what slipped through. Without it I'd only be hoping.

### Q5. What is wrong with this tool?

```python
@tool
def erp_call(function: str, params: dict) -> dict:
    """Calls any ERP function. Always call COMMIT afterwards!
    Dates are YYYYMMDD. Don't use Z_ORD_DEL."""
    return erp.call(function, **params)
```

It hands the whole system to the model and protects it with a comment. "Don't use the delete function" is a wish. One confused run or one hostile text in an order note, and it's called.

The commit is left to the model as well. It will forget it now and then, and the result is an order number without an order.

Nothing can be tested or approved, because every action has the same name. A log line "erp_call" says nothing either.

I'd replace it with four or five tools for tasks. Commit, date format, reference and read-back move into the code behind them. Deleting isn't among them, and the technical user has no right to delete.

### Q6. A partner only sends a CSV file at night. How do you make this safe?

I treat the file like an untrusted request that comes once a day.

It must be complete. The partner writes it under a temporary name and renames it when it's finished, or sends a last line with row count and total. I check both. A file with 212 rows on a day that normally has 9,000 stops the load.

It must be new. I store the hash, so yesterday's file sent again is recognised.

Then it goes into a staging table, where I check types, unknown codes and duplicates. Only a clean load replaces the data the agent reads, in one transaction, together with the time the file was made.

And a missing file is an alarm. By 04:00 somebody should know, not by the first wrong answer.

### Q7. How do you protect a fragile old system from your agents?

I assume that it was sized for a few dozen people. So I ask for numbers: how many sessions, how many calls a minute, which jobs run at night.

The limit sits in the service, for all agents together. If ten agents each allow themselves four calls, the old system sees forty. Behind the limit is a queue, and people in the office get priority over the agents.

Reads go to a copy or a short cache. Writes are small and never keep a record open while a model is thinking.

I also need a brake: after a few slow answers in a row, the service stops calling for a while. And the operator of the old system gets a switch that turns us off without asking me. That switch is often what makes them say yes to the project.

### Q8. How do you move from reading to writing?

Through a dry run and then a person, not through a good feeling.

In the dry run, the agent prepares every order as if it were real, and we store it. The clerks do their normal work. Each week we compare. A difference is either a model mistake, a missing rule or a clerk's mistake, and all three are interesting.

Next, the agent's orders wait in a table, and a person releases them. I measure how many are released without a change, per kind of order.

A kind with, for example, 300 cases and no serious difference may run alone, below a certain amount. The rest stays with people. So "the agent writes" is never one switch. It's a growing list of cases, and an entry can also be taken off again.

### Q9. You find a status code that nobody in the company can explain. What do you do?

I don't guess, and I don't let the model guess. The service refuses records with this code and counts them.

Then I look at the data: since when does it appear, how many rows, which user or job wrote it, what do these orders have in common? Often it belongs to a branch that was closed or to an old import. Next I ask the person whose name stands in the old change notes, or the maker.

If 12 of two million rows have it, a person can handle those cases, and we go on. If it's on 5% of the open orders, it blocks the pilot, and I say that openly.

The answer goes into the translation table, with date and source. Otherwise the next team asks the same question in two years.

### Q10. (Senior) On Monday the nightly comparison shows 40 orders that exist on your side only. What now?

I stop new writes first. The reads can go on. Then I need to know which kind of missing it is.

I sort the 40 by time. If they all lie between Sunday 01:00 and 01:20, a maintenance window is likely. If they're spread out, I look for what they share: item, amount, customer.

For each I check the state in our table. "Unknown" is expected after a timeout and may be sent again now. "Done" is worse, because that needs a read-back, so either it was saved and removed later, or our check is wrong.

Before I send anything, I ask whether the office has already typed some of them in by hand. Then I send one of the unknown ones again, check it, then a few, then the rest. The people who wait for goods hear about it before noon, with a list.

Afterwards the closing time goes into the service, and an alarm watches "unknown for longer than 30 minutes".

### Q11. (Senior) The client says: "Make all 300 functions of the ERP available to the agent, then it can do everything." What do you answer?

I'd ask what they want done next month. Usually it's three things, for example: answer "where is my order", prepare refill orders, change a delivery date. That's five or six tools.

Then I explain the cost of 300. The model chooses worse from a long list, every description costs tokens in every call, and somebody must decide for each function who may use it. Nobody will do that for 300, so in practice everyone gets everything.

There's also the contract. Some makers restrict what AI agents may call by themselves, so we check the terms before we open anything.

I offer a rhythm in place of a big bang: a tool is added when a real task needs it, with an owner, a test and a limit. After half a year they'll have perhaps twenty, and know why each one exists.

### Q12. (Senior) Should the company replace the old system first and add agents afterwards?

Normally I wouldn't wait. Replacing such a system takes years, and it often fails for the same reason that makes agents hard: nobody has a list of the rules.

The service in between helps with both. The agents talk to `propose_order`, not to the old system. If that system is replaced one day, the inside of the service changes and the agents don't notice. And each unwritten rule that we find now is written down and tested, so it's preparation for the replacement.

There are cases where I'd say stop. If the system is being switched off within a year, I'd only build reads. If its maker no longer repairs security holes, that comes first.

So the question for the sponsor is a date: how long will this system live? The answer decides how much I put into the connection.

## Problem solving

### Problem 1: "Is it in stock?"

An agent answers trade customers of a building supplier. Stock comes from a file that is written at 02:00. At 14:00 a customer asks whether 80 bags of cement are there for pick-up today. The file says 95. Design the answer and what happens after it.

#### Solution

The file isn't wrong, it's twelve hours old. So the question is what 95 is worth at 14:00.

```text
stock_of("cement 25 kg", "Harbour branch")
-> {"on_file": 95, "as_of": "2026-12-30T02:00+01:00", "sold_since": "unknown",
    "usual_sale_per_day": 60, "answer": "ask the branch"}
```

- **Let code decide, not the model.** A rule compares the wanted amount, the age of the file and a normal day's sale. 95 minus a usual day of 60 is less than 80, so the service says "ask the branch". For 5 bags it would say "yes, very likely".
- **Say the age.** "At two this morning there were 95. I'm asking the branch, you'll hear within 15 minutes."
- **Turn the promise into a task.** The branch gets a card with two buttons: reserved, not available. If nobody answers in ten minutes, it goes to a second person.
- **Don't reserve in your own table only.** The people at the counter can't see it and will sell the bags.

Then improve the source. Two or three products cause most of these questions. A live look-up for just those, limited to a few calls a minute, may be enough. Measure how often "very likely" was wrong. That number tells you whether the nightly file is good enough.

## Recap

- Look for all the doors: documented API, own functions, files, a read copy, and the screen last. Never write into the tables.
- One service in front holds the limits, the translation and the unwritten rules. The agent gets a few tools in business words.
- Translate codes at the border, and stop at a code you don't know.
- Go in stages: read, dry run, propose, write alone for proven cases.
- A success message isn't proof. Only finding the record again makes it "done".
- Without idempotency keys, use your own reference, a record before the call and a look before each send.
- After a timeout, an empty search means "not yet". Wait longer than the longest job.
- One limit for all agents together, no locks while a model thinks, closing times in the service, `as_of` on every copy.
- Compare both sides every night, and give each difference an owner.
- Check the maker's current terms for AI agents before the pilot.
