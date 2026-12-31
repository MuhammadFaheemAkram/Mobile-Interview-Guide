---
title: Agents That Run for Hours
summary: "How a long agent run stays right, visible and steerable: state outside the context, checks that catch a wrong turn early, stuck against slow, corrections in the middle, budgets, deploys and many runs at once."
level: senior
tags: [ai, agents, long-running, checkpoints, steering, budgets]
checked: 2026-12-31
---

## Overview

```text
09:02  run 58 started    412 supplier contracts: which must we cancel before June?
09:16  note saved        "notice periods are given in months"
15:13  run 58 finished   412 of 412 done, 0 errors
```

The first nine contracts all said "6 months", so the agent wrote itself a note. Contract ten said "6 weeks". The agent followed its note and saved 6 months. It did the same with 80 more.

Nothing failed. Every step was small, plausible and green. The lawyer found it the next day.

When would you have wanted to know? At 09:17, after contract ten. That is the subject of this page: **on a long run, a mistake costs everything between it and the next check.**

The Human Approval and Durable Execution topic shows how a run survives a crash: a row in the database, a journal, workers with leases. That is the floor. A run that survives can still be wrong for six hours, stand still without anybody noticing, or ignore the user who writes "only Germany, please" at eleven.

Interviewers ask about exactly these cases. What do you do when the context is full in hour two? How do you tell stuck from slow? What does the app show at noon? How can someone change the task in the middle? We build the answers around run 58.

## How it works under the hood

### First: must it be one long run?

"Check 412 contracts" sounds like an agent that works for six hours. It's better as a **loop in your code** with 412 short agent runs, one per contract. Each starts with a clean context, can be repeated alone, and several can work side by side.

So the first design step is to cut. Code owns the list, the order and the counting. The model gets one piece at a time.

What can't be cut is work where each step depends on what the last one found, such as research into why a machine fails. There the run really is long, and everything below matters twice.

### The context is a desk, not the archive

In hour two the model's context is full. Something must go, by deleting old results or by **compaction**, a summary that replaces the old messages. Either way, nobody knows yet which detail will matter later. A provider may even return the summary encrypted, so you can't read what was kept (OpenAI, December 2026).

So keep the state of the run in tables, and give the model a fresh **view** of it for each piece:

| In the tables | In the view |
| --- | --- |
| The goal, word for word | Always |
| Rules and decisions, with a version | All that still hold |
| Items: open, done, doubtful | Counts, and the current one |
| Results with their source | Only those this piece needs |
| Events and messages | The new ones |

A test for each fact: **would the result change if the model forgot it?** Then it's a field in a table and not a sentence in a chat. Once this is true, a full context is no problem, because you can throw it away after each piece.

The agent's own notes are useful, but they are claims. The note at 09:16 was a guess from nine examples, and it was treated like a rule.

### Checks by meaning

A checkpoint in the technical sense says "steps 1 to 140 are saved". It doesn't say that they're right. You need both.

```mermaid
flowchart TD
  T["Tables: goal, rules, items"] --> V["Build a fresh view"]
  V --> P["One piece of work"]
  P --> C{"Check by code"}
  C -->|good| S["Save the piece"]
  C -->|doubts| Q["Pause, ask a person"]
  Q -->|new rule| T
  S --> I["Read messages, check budget"]
  I --> T
```

Three habits make wrong turns short:

- **Look at the first piece.** Factories check the first part before they make ten thousand. After ten or twenty items, show the results to the person who asked. They see in two minutes what no code knows.
- **Check each piece with code.** Is the quote really in the contract? Does the unit stand in the quote? Do the sums match? (The Design a Document Extraction Pipeline topic goes deeper.)
- **Store which rules each result was made with.** If a rule turns out wrong, you redo the results that used it and keep the rest.

### Machines go, waiting stays

In six hours your server restarts, you deploy twice, and hosted machines have their own limits. A micro virtual machine at Amazon's AgentCore lives at most 8 hours. A sandbox at E2B runs at most 24 without a pause on the Pro plan (December 2026). So a file on that disk isn't state. After each piece, results go to your own storage.

The user's login expires on the way too. Save what they allowed and fetch a fresh short token when you need one, as the topic An Agent's Own Identity and Rights explains.

A deploy brings a second question: which **version** goes on? For an agent that means code, prompt, model and tools together. Store it with the run. Running jobs finish with the old version, new ones start with the new version. If the old one has a dangerous bug, stop at the next piece and decide what to redo.

Often the run waits: for an approval, a supplier's reply, a file that arrives at night. Waiting is a saved state with three fields: what for, until when, and what happens then. No process sleeps. Save every incoming event first and match it afterwards, because the answer may arrive before your run has begun to wait for it.

### Alive isn't the same as moving

A worker sends a **heartbeat**, a sign of life, every few seconds. It proves that the process runs. A model that rereads the same three files for an hour has a perfect heartbeat.

So measure two times: the last sign of life, and the last **finished item**.

| Last heartbeat | Last finished item | It is |
| --- | --- | --- |
| Now | A moment ago | Working |
| Now | Longer than usual | Slow: watch it |
| Now | Many times longer than usual | Stuck: pause it, look |
| Old | Any | Worker gone: another takes over |
| None needed | Waiting, with a date | Fine, until the date |

"Usual" comes from this kind of work, for example the median time per contract. A fixed "alarm after ten minutes" is wrong for most tasks.

Before you restart a stuck piece, read its last steps. If it gets stuck a second time, mark it as doubtful and go on, so that one bad document doesn't hold back 400 others.

### Steering a run

At eleven the user writes: "Only suppliers in Germany, please." The chat answers "Got it!", and at 15:13 the result has all countries. The message went into the chat, and the worker never saw it.

A run needs an **inbox**, a table that the worker reads between two pieces. Three kinds of messages arrive there:

- **A change** becomes a new rule with a new version. The reply says from when it counts, and what happens to finished items.
- **A question** ("how far are you?") is answered from the tables, without disturbing the worker.
- **Stop** ends the run after the current piece. Finished pieces stay, and the app says what was already sent or changed outside.

Honest wording matters: "From contract 141 on" is true. "Done!" isn't.

### Budgets, and three hundred runs

Give each run four limits: items, model calls, money and a time by which it must be ready. The code checks them before each piece. Some providers let the model see its remaining budget. That helps it plan, but it doesn't stop anything.

At about 80%, start no new branch of work and finish cleanly. A run that ends at its limit should deliver "310 of 412 checked, 102 open, list attached". So keep a part of the money for this report.

With many runs, the shared limit decides, not your workers. Suppose 300 customers start a run at eight on Monday, 412 calls each. That's 123,600 calls. If your provider allows 1,000 a minute, the last run ends after two hours at the earliest, however many workers you add. What you can choose is the order: one piece per customer in turn, so that a small customer isn't stuck behind a big one, and a reserved part for people who sit in front of a chat.

> [!NOTE]
> **Coming from mobile or backend:** think of a large sync. You don't hold the state in memory, you save after each page with a cursor, you show "page 14 of 40", and the user can pause. New here is only that a page can be saved, complete and wrong.

## Code examples

Run 58 in small: tables, a scripted model and a check.

### State outside the model

```python
import sqlite3

db = sqlite3.connect(":memory:", isolation_level=None)
db.executescript("""
CREATE TABLE rules (version INTEGER PRIMARY KEY, text TEXT);
CREATE TABLE items (name TEXT PRIMARY KEY, status TEXT DEFAULT 'open',
                    amount INT, unit TEXT, rules_version INT);
""")
CONTRACTS = {}
for n in range(1, 413):                       # from no. 10 on, every fifth has weeks
    unit = "weeks" if n >= 10 and n % 5 == 0 else "months"
    CONTRACTS[f"c-{n:03}"] = f"... Notice period: 6 {unit}. ..."

def start() -> None:
    db.executescript("DELETE FROM items; DELETE FROM rules;")
    db.executemany("INSERT INTO items (name) VALUES (?)", [(c,) for c in CONTRACTS])
    db.execute("INSERT INTO rules VALUES (1, 'Notice periods are given in months.')")

def view() -> str:                            # all that the model sees of the run
    rules = [f"- {text}" for (text,) in db.execute("SELECT text FROM rules")]
    (done,) = db.execute("SELECT count(*) FROM items WHERE status = 'done'").fetchone()
    return "\n".join(["Goal: which contracts must we cancel before June?",
                      *rules, f"Done: {done} of {len(CONTRACTS)}"])
```

The view has almost the same size at contract 1 and at contract 400. A growing chat would hold 400 old contracts by then.

### Work in pieces, check each one

The fake model behaves like the agent in run 58: it believes the rule more than the contract.

```python
def model(seen: str, contract: str) -> dict:
    amount, unit = contract.split("period: ")[1].split(".")[0].split()
    follows_note = "copy the unit" not in seen
    return {"amount": int(amount), "unit": "months" if follows_note else unit,
            "quote": f"Notice period: {amount} {unit}"}

def work(piece: int, check: bool) -> str:
    while names := [name for (name,) in db.execute(
            "SELECT name FROM items WHERE status = 'open'"
            " ORDER BY name LIMIT ?", (piece,))]:
        doubts = 0
        for name in names:
            (version,) = db.execute("SELECT max(version) FROM rules").fetchone()
            a = model(view(), CONTRACTS[name])
            good = a["quote"] in CONTRACTS[name] and a["unit"] in a["quote"]
            doubts += not good
            db.execute("UPDATE items SET status = ?, amount = ?, unit = ?,"
                       " rules_version = ? WHERE name = ?",
                       ("done" if good or not check else "doubt",
                        a["amount"], a["unit"], version, name))
        if check and doubts > 1:
            return f"paused: {doubts} doubts in the last {len(names)}"
    return "finished"
```

The check is two lines and needs no second model. The quote must stand in the contract, and the unit must stand in the quote. One doubt goes on a list for a person. Two in one piece stop the run.

```python
def wrong() -> int:
    return sum(unit not in CONTRACTS[name] for name, unit in
               db.execute("SELECT name, unit FROM items WHERE status = 'done'"))

start()
print("no check: ", work(piece=20, check=False), "| wrong:", wrong())
start()
print("checked:  ", work(piece=20, check=True), "| wrong:", wrong())
db.execute("INSERT INTO rules VALUES (2, 'Units differ: copy the unit from the text.')")
again = db.execute("UPDATE items SET status = 'open' WHERE rules_version < 2").rowcount
print("new rule: ", work(piece=20, check=True), "| wrong:", wrong(), "| redone:", again)
```

```text
no check:  finished | wrong: 81
checked:   paused: 3 doubts in the last 20 | wrong: 0
new rule:  finished | wrong: 0 | redone: 20
```

81 wrong contracts against 20 repeated ones. The column `rules_version` tells the code what to redo. A correction from the user takes the same way: it becomes rule 3.

### What the app gets

```json
{"run": 58, "state": "working", "done": 140, "total": 412, "doubtful": 3,
 "last_item_at": "11:14", "ready_about": "15:20", "spent_eur": 6.10,
 "needs_you": {"id": "q-7", "text": "3 contracts have no notice period. Skip them?"},
 "last_change": "From contract 141 on: only Germany"}
```

The numbers come from tables and never from the model. `ready_about` comes from the speed of the last 20 items, so it moves when the run slows down.

## Pitfalls and interview traps

> [!TRAP]
> **"The model has a million tokens, so it remembers everything."** What fits isn't always used. And the next restart, compaction or machine change takes the conversation away. What the result depends on belongs in a table.

> [!TRAP]
> **Checking only at the end.** After six hours the report looks finished, nobody wants to hear that hour one was wrong, and a tired person approves it. Show the first ten results while a change is still cheap.

> [!TRAP]
> **A heartbeat as proof of progress.** The process lives, the model walks in a circle. Alert on the time since the last finished item.

> [!TRAP]
> **A progress bar from the model.** Ask a model how far it is, and it answers "about 80%". Count items in the database. If there is nothing to count, show the last finished step and its time.

> [!SENIOR]
> Ask who may change the goal of a running job, and write it down. The person who started it, their manager, a customer in the chat? A message that changes the task is as powerful as the first prompt. Treat it like one: with a name, a time and a line in the log.

## Interview questions

### Q1. What changes when an agent runs for six hours and not for ten seconds?

Four things. The person is gone, so nobody sees a strange step, and a question may wait for hours. Mistakes add up, because later steps build on earlier ones. The machine and the code change under the run: restarts, deploys, session limits. And the context is replaced several times, so the model forgets.

My answers follow from that. State lives in tables. Work is cut into pieces that are checked and saved one by one. Waiting is a state and not a sleeping process. And there is a channel into the run, so that a person can correct or stop it.

But first I'd ask whether it must be one run at all. Often a loop in code with hundreds of short runs does the job.

### Q2. One agent for the whole job, or many short runs?

Many short runs, as long as the pieces are independent. Checking 400 contracts is a list. My code owns the list, and each contract gets its own run with a clean context. A failure hits one contract, several run in parallel, and I can test one piece alone.

One long run makes sense if each step depends on what was just found, for example the search for the cause of a fault. Even then I cut by phases, with a stored result between them that a person can read.

The price of cutting is that no piece sees the whole. If contract 80 refers to contract 12, somebody must bring them together. So I plan a last step that looks across all results, with the results as data and not as 400 chats.

### Q3. The context is full in hour two. What do you do?

Ideally nothing, because I planned for it. The goal, the decisions, the list of items and the results are in the database. After each piece I drop the conversation and build a fresh, small view from the tables.

If the run must keep a long conversation, I first remove old tool results, since they can be loaded again. Then I compact. A summary is a gamble: it's written before anybody knows which detail will matter. So before that, the facts that change the result are saved as fields, and they go back into the context word for word.

I also force a compaction in a test and compare the results. If they differ more than two normal runs do, something important lived only in the chat.

### Q4. How do you stop an early mistake from spoiling six hours of work?

I make the distance to the next check short. After the first ten or twenty items the run shows its results to the person who asked. They know things that aren't in any prompt.

Then each piece is checked by code: does the quote exist in the source, do sums and units fit, is the number in a sensible range? If doubts rise above a limit, the run pauses and asks.

Every result also stores the version of the rules it was made with. When a rule turns out wrong, I redo only what used it.

In a run of 400 items, stopping after 20 means repeating 20. Without the stop, I repeat everything, and perhaps somebody has already acted on the wrong list.

### Q5. How do you tell a stuck run from a slow one?

I look at the last finished item, not at the heartbeat. The heartbeat only says that the process lives.

For each kind of work I know the usual time per item. At two or three times that, I call it slow and only watch. At ten times, with a living worker, it's stuck: the run pauses, keeps its state and tells somebody. If the heartbeat is missing, the worker is gone, and another one takes the piece.

A run that waits for a person isn't stuck. It has a reason and a date, and the alarm belongs to the date.

For long steps without items, such as research, I count new facts or new sources. An agent that has found nothing new in 15 steps is walking in a circle, even if each step looks different.

### Q6. The user sends a correction while the agent is working. How does it reach the run?

Through an inbox table that the worker reads between two pieces. A common bug is that the chat answers "got it" and the worker never hears about it.

The correction becomes a new rule with a version. From the next piece on it's part of the view. The reply says exactly that: "From contract 141 on, only Germany." Then there's the question of what's finished: keep, redo or remove? If it's cheap, I do it. If it costs money or time, I ask.

I don't push the text into the middle of a running model call. The piece would then be half old and half new. For "stop" the wait is also one piece, except before a step with an effect outside: there the worker looks at the inbox directly before it acts.

### Q7. What does the mobile app show while the run works for six hours?

Something that is true and useful at each look. The state, "140 of 412 checked", when the last item was finished, and about when it will be ready. The numbers come from the database.

At the top stands what needs me: "3 contracts have no notice period. Skip them?" A push goes out for that, for the end and for a real problem, but not for progress.

I let people open the finished part early. That's often the best check, because someone notices at item 15 that the idea was wrong. Next to it is a field for a correction, and stop.

The app loads everything from the server. So it may be closed for five hours, start on another device and still show the right picture.

### Q8. Which limits does a long run get, and what happens when it reaches one?

Items, model calls, money and a time by which it must be ready. Each catches something different: money doesn't notice a tool that hangs, and time doesn't notice a fast, expensive loop. My code checks them before each piece. A number in the prompt is advice.

At about 80% the run stops opening new work and finishes cleanly. I reserve something for the last report.

Reaching the limit is a normal end. The user gets "310 of 412 checked, 102 open", with the results so far and a button to continue with a new budget. What I never do is start again from zero, or raise the limit automatically.

I take the numbers from real runs, for example twice the usual cost.

### Q9. What is wrong with this design?

> The endpoint starts the agent with `asyncio.create_task`. The agent gets 40 PDFs and works for about two hours. It writes its findings into its own context and saves the report at the end. The app shows a spinner, and support restarts the server when a run hangs.

The run lives in the memory of one web process. Any deploy ends it, and the restart by support ends all other users' runs too.

All findings exist only in the context. After a crash or a compaction they're gone or changed, although they were paid for. Nobody can see an error before the end, and nobody can correct the direction.

The spinner can't tell working from dead, so support guesses.

I'd store a run row and 40 items, and let a worker process one PDF at a time. Each result is saved with its source and checked. The app shows "17 of 40" with the findings so far. A stuck item pauses alone, and no one restarts a server.

### Q10. You deploy four times a day, and a run takes six hours. What happens to running jobs?

They survive, because they save after each piece and another worker can continue. On a deploy, a worker finishes its current piece, takes no new one and ends. If a piece is long, it gets some minutes for that.

The harder question is the version. Code, prompt, model and tools belong together, and each run stores which set it started with. If I change the prompt at noon, a report could be half in the old and half in the new style, or count things in two ways. So running jobs normally keep their version, and I keep the old one available until its last run is over.

There's one exception. If the old version is harmful, I stop its runs at the next piece, look at which results are affected, and let them go on with the new version from there.

### Q11. The run needs a supplier's reply by email, and that may take three days. How do you build that?

The run sends the question with a reference, saves "waiting for reply R-19 until Friday 12:00", and lets go of the worker. It costs nothing while it waits.

Each incoming mail is stored first. A small job matches it by the reference and wakes the run. The reply might even arrive before the run has saved its waiting state, so when it starts to wait, it also looks for replies that are already there.

On Friday at noon a timer wakes it without a reply. What then happens is a rule from the start: one reminder, then a person.

The reply is text from outside, so it's data and never an instruction. And after three days I read the important facts again before acting, because prices and orders may have changed.

### Q12. (Senior) On Monday at eight, 300 customers start long runs. Users in the chat complain that everything is slow. What do you do?

They share one limit, usually the model provider's requests or tokens per minute. More workers would make it worse.

Right away, I'd give the chat its own reserved part of the limit and slow the long runs down. They have hours, a person in a chat has seconds.

Then I'd make it fair. A queue per customer, one piece from each in turn, and a maximum of running pieces per customer. Otherwise one customer with 10,000 documents blocks everybody else.

I'd also calculate: 300 runs with 400 calls are 120,000 calls. At 1,000 a minute that's at least two hours, whatever I do. So the app should say "ready about 10:30" at the start. If two hours is too long, the options are a higher limit, fewer or cheaper calls, or starting some of the work during the night.

### Q13. (Senior) A run finished green after six hours, the customer used the result, and it was wrong. What do you do?

First the damage: who has the result, and what was done with it? I tell the customer quickly what is affected, and mark the run so that nobody else uses it.

Then I look for the **first** wrong item, not the last. With results saved per item, with source and rules version, that takes minutes. Usually it's one early assumption. I redo the part that depends on it and compare the two lists, so that the customer gets "these 81 entries changed".

Then the real question: why did we learn it after six hours? I add the check that would have seen it at item ten, and I run it over older finished runs, because they may have the same fault.

A better prompt may help too, but it doesn't notice the next wrong assumption.

### Q14. (Senior) How do you test an agent that runs for six hours without waiting six hours each time?

I don't start at the beginning. Because the state is in tables, I can save it at item 200 of a real run and start a test from there. So I get tests of a few minutes for the middle, the end and the difficult places.

Then I break things on purpose, with a scripted model so that runs can be compared: kill the worker after the effect and before the save, send a correction, let a reply arrive too early, set the budget to almost nothing. No item may be lost, no effect may happen twice, and the run must end in a clear state.

For quality I plant a trap, such as a contract with an unusual unit, and measure how many items pass until the run notices. That distance is my most important number.

Full runs I do a few times before a release, on a copy with known answers, overnight.

## Problem solving

### Problem 1: The month-end report

Thirty branches send their numbers during the night of the last day. An agent must collect them, explain unusual values and have a report ready at 8:00. Some branches are always late. Plan the run.

#### Solution

- **Pieces**: one per branch, done by code and a short model call. Then one piece that looks across all branches, then the text.
- **Waiting**: each branch is an item with "file expected until 05:00". At 05:00 there's a reminder, at 06:30 the branch counts as missing. No process waits.
- **Checks**: sums are calculated by code. The model explains, and each explanation names the row it uses.
- **First piece**: the first two branches are compared with last month's report. If the format has changed, the run stops at 23:30 and not at 7:50.
- **End**: at 7:15 the run writes the report with what it has: "28 of 30 branches, Lyon and Porto missing". A complete report at 9:00 is worth less than an honest one at 8:00.
- **Late files**: Lyon arrives at 7:40. Only Lyon's piece and the summary run again, as version 2, with a line that says what changed.

The plan starts from 8:00 and goes backwards.

## Recap

- A mistake on a long run costs everything between it and the next check. Make that distance short.
- Cut first: a loop in code with many short runs beats one agent for six hours.
- The goal, rules, items and results live in tables. The model gets a fresh view for each piece.
- Show the first ten results to a person, check each piece with code, and store the rules version with each result.
- Waiting is a saved state with a date and a plan for silence. Save events first, match them later.
- A heartbeat proves life. Only a finished item proves progress.
- Corrections go into an inbox that the worker reads between pieces. The reply says from when they count.
- Limits for items, calls, money and time are checked by code. At 80%, finish cleanly and report what's open.
- With many runs, the provider's limit decides the speed. You decide the order, and you reserve a part for people who wait.
- A run stores its version of code, prompt, model and tools, and normally finishes with it.
