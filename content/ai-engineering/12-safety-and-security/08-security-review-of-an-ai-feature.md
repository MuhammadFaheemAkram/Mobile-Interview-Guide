---
title: "The Security Review of an AI Feature"
summary: "The form lists two text sources, the real request has six parts: how to sort features by risk, draw what truly reaches the model, ask five questions with proof, and sign one of four answers."
level: senior
tags: [ai, security, review, threat-modelling, governance]
checked: 2026-12-31
---

## Overview

A housing company wants an assistant that drafts answers to tenants. The review form says: "Reads the tenant's message and the contract data. Can only save a draft. Low risk." The reviewer asks for one thing more, a real request from the test system, and counts its parts:

```text
part                     tokens   who can write it
instructions                610   our team
tool list                   190   our team
tenant's message            140   anybody who can send a mail
contract data               220   office staff
earlier mails               480   anybody, and our own drafts
last 5 repair notes       2,310   40 outside firms
```

Nobody had lied. The repair notes were added in week three, because they made the drafts better. They're now more than half of what the model reads, and nobody in the meeting had mentioned them.

A **security review** is the work between "we want to launch this" and a decision with a name under it. For AI features, it has one special difficulty: the dangerous input is often not on the drawing.

The Threat Modelling topic in the App and API Security track teaches the general method, and Securing Agents and Tools has the one-hour version for a single agent. This page is about the job around it. Which features get an hour and which get a week? What counts as proof? What do you sign, and when does your signature stop being true?

## How it works under the hood

### What the job is

Many companies now have a person or a small team for the security of their AI systems. The title is often AI security engineer. A 2026 job advert from ISC2, an organisation that certifies security people, shows a good example of the mix: threat models and attack tests of AI systems, reviews before release, checks of AI suppliers, rules for safe development, and advice on which risks to accept.

It's close to application security. The difference is where the time goes. Classic reviews ask "can a stranger call this function?". Here a stranger's **sentence** can make your own program call it, with your rights.

Interviews for this role often have four parts:

- a design on a whiteboard: "review this with me"
- one finding, explained to a product manager
- a little code, usually a missing check in a tool
- a disagreement: "they want to launch on Friday"

### Sort first, or you'll never finish

You can't give each feature four days. So sort with three questions that a team can answer alone:

1. **Data:** what could the model see that this reader may not?
2. **Action:** what can happen that costs money, leaves the company or can't be undone?
3. **Writers:** who, apart from our own team, can write text that the model reads?

| Lane | Typical case | Work |
| --- | --- | --- |
| Green | Own texts, the user's own screen, no action | Self-check, 20 minutes |
| Yellow | Only one of the three is serious | A one-hour talk plus proof, half a day |
| Red | Two or three, above all strangers' text **with** private data or an action | Full review with own tests, about 4 days |

Suppose you have forty features. All in the red lane would be 160 days of work, more than two people have in a quarter. Sorted into 25 green, 11 yellow and 4 red, it's about 23 days, and most green work is done by the teams.

Teams will put themselves into green, mostly by mistake. So look at a few green ones each month, chosen at random, and compare the self-check with one captured request.

One question stands beside the lanes. If the feature helps to decide about people, such as applicants, tenants or loans, legal looks at it too, whatever its colour.

### Draw what is there

Ask for **one captured request** from the test system, complete, with invented data. It shows the exact text that goes to the model. Then give each part a writer.

"Who can write this?" is a different question from "where is it stored?". The repair notes were in the company's own database, behind a login. Forty outside firms could still write them.

These parts are missing most often:

- results of tools, because they appear only in the second request of a run
- memories and summaries, written by the model from older text
- tool descriptions from somebody else's server
- file names, email subjects, profile names: short fields that nobody counts as text

Then draw the other side: everything that **reads the output**. A person, a browser, another agent, a ticket system that starts a workflow when it sees a certain word. The second reader is easy to forget too.

```mermaid
flowchart TD
  A["Feature request"] --> B{"Which lane?"}
  B -->|green| C["Self-check, some sampled"]
  B -->|yellow or red| D["Captured request, each part with a writer"]
  D --> E["Five questions, with proof"]
  E --> F["Findings: owner and date"]
  F --> G["Decision, with a version"]
  C --> G
  G --> H["Release"]
  H -->|facts changed| B
```

### Five questions that find most problems

| Question | An answer that isn't enough | Proof |
| --- | --- | --- |
| Who can write into the context? | "Only our users" | A captured request with writers |
| What's the worst call each tool accepts? | "The model wouldn't do that" | A refused call with a foreign id |
| Who reads the output next? | "It's just a screen" | A list of readers, a blocked unknown address |
| Which rule exists only in the prompt? | "It's in the guidelines" | A test with a fake model that always gives in |
| How do we notice and stop it? | "We have logs" | A test event found, a measured switch-off |

The middle column is what you hear in most first meetings. None of it is a lie, and none of it is a place where something is enforced.

**Proof** means something you could look at again without the person who told you: a test, a refused request, a setting, a log line. A slide isn't proof. A penetration test of last year's version isn't either. Ask for little, but see it yourself: five pieces of proof that you opened are worth more than a questionnaire with 80 times "yes".

### Findings that somebody will fix

A finding needs a chain, not a category. "Prompt injection possible" is true for every feature and moves nobody. Compare:

> A repair firm can write a note that the assistant reads. The assistant can put any link into the draft. Office staff send 200 drafts a day after a short look. So one firm could get a link to a false payment page into a mail with our name.

Now everyone sees where to cut: links in drafts come only from our own list. Add an owner, a date and one more word: **before** or **after** the release. The Red Teaming topic shows the full page for a finding.

### Four answers

| Answer | Means | Example |
| --- | --- | --- |
| **Ship** | Proof is there, the rest is accepted by name | Drafts without links |
| **Ship smaller** | One part stays off | Without repair notes, for ten staff |
| **Not yet** | A named proof is missing | No test of the owner check |
| **No** | The idea itself is the risk | Payments decided by a stranger's text |

"Ship smaller" is the most useful one. You can take away a source, a tool, a group of users or the last step without a person. The team gets its date, and you get a feature whose worst day is acceptable.

Who decides? Security describes the risk and recommends. The **business owner** accepts what remains, with a name, because they get the benefit and would explain the damage. If security accepts the risk for them, nobody in the business has really thought about it.

### The signature has a shelf life

You approved a version. Then someone improves it. These changes put the decision in question:

| Change | What it needs |
| --- | --- |
| New text source, new tool, wider rights, new reader of the output | Review of that part |
| New model or prompt | The automatic attack tests again |
| New group of users, new country | The sorting questions again |
| Nothing for a year | A short second look |

People won't remember this table on a busy Thursday. So let the release pipeline compare the facts.

## In practice

### Collect the facts from the running system

The code gives each part of the request an origin. The facts come from a test run and the settings, not from the form:

```python
import hashlib
import json
from collections import namedtuple

Part = namedtuple("Part", "origin text")

def mark(value) -> str:
    raw = json.dumps(value, sort_keys=True).encode()
    return hashlib.sha256(raw).hexdigest()[:8]

def facts(request: list[Part], tools: dict, exits: set, model: str) -> dict:
    """What this release really does, read from a test run and its settings."""
    prompt = [p.text for p in request if p.origin == "team"]
    return {"origins": {p.origin for p in request}, "exits": exits,
            "tools": {name: mark(spec) for name, spec in tools.items()},
            "model": model, "prompt": mark(prompt)}
```

`mark` makes a short fingerprint, so a changed description or limit is visible without storing the whole text. An **exit** is any place where output goes.

### Compare each release with the approved one

```python
def compare(approved: dict, release: dict) -> list[str]:
    todo = []
    for kind in ("origins", "exits", "tools"):
        for name in sorted(set(release[kind]) - set(approved[kind])):
            todo.append(f"REVIEW  new in {kind}: {name}")
    for name, now in release["tools"].items():
        if approved["tools"].get(name, now) != now:
            todo.append(f"REVIEW  tool changed: {name}")
    for kind in ("model", "prompt"):
        if release[kind] != approved[kind]:
            todo.append(f"TESTS   {kind} changed")
    return todo or ["GO      nothing that the decision was based on"]

ask = [Part("team", "Draft a polite answer."), Part("tenant", "The heating is cold.")]
tools = {"save_draft": {"rights": "write", "max_per_run": 1}}
approved = facts(ask, tools, {"staff screen"}, "model-2026-10")

wording = [Part("team", "Draft a short, polite answer."), ask[1]]
print(compare(approved, facts(wording, tools, {"staff screen"}, "model-2026-10")))
# -> ['TESTS   prompt changed']
```

A new wording passes without a meeting, if the tests are green. The next release looks just as harmless in its title, "better context for drafts":

```python
grown = wording + [Part("repair firm", "Valve replaced.")]
tools = {"save_draft": {"rights": "write", "max_per_run": 50},
         "book_repair": {"rights": "write", "max_per_run": 1}}
new = facts(grown, tools, {"staff screen", "repair firm"}, "model-2026-10")
print(*compare(approved, new), sep="\n")
```

```text
REVIEW  new in origins: repair firm
REVIEW  new in exits: repair firm
REVIEW  new in tools: book_repair
REVIEW  tool changed: save_draft
TESTS   prompt changed
```

Four lines for the reviewer, and the conversation starts at the right place. The compare step has limits. It sees only origins that the test run used, so the run must use every source. A part with a wrong origin label stays hidden, so building a request without a label should be impossible in your code. And it can't see who uses the feature: a new group of users needs its own line in the facts.

### A decision that can be read next year

```yaml
feature: tenant-drafts
version: release 41, model-2026-10
answer: ship smaller
off: repair notes, links in drafts
worst_day: a rude or wrong draft reaches a tenant after a staff click
proof:
  - captured request, 3 December, 5 parts with writers
  - test_foreign_contract_is_refused, green
  - test_draft_drops_unknown_links, green
  - switch-off drill, 40 seconds, 9 December
open:
  - what: outside firms can write repair notes
    fix: read only status and date from them, no free text
    owner: backend team
    by: 2027-01-29
accepted_by: head of tenant service
reviewed_by: security
valid_until: a listed fact changes, at latest 2027-12
```

`off` matters as much as `answer`. If nobody writes down what was left out, somebody will switch it on.

## Pitfalls and interview traps

> [!TRAP]
> **Reviewing the drawing that the team made.** It shows the plan from week one. Ask for a captured request and give each part a writer. This takes twenty minutes and changes the picture surprisingly often.

> [!TRAP]
> **"It only writes text, so it's low risk."** Ask who reads the text next. A staff member who sends 200 drafts a day, a page that shows links, or a second agent can turn text into an action.

> [!TRAP]
> **A finding called "prompt injection possible".** Every feature with a model has it. Name the writer, the step and the damage, or the team can't fix anything.

> [!TRAP]
> **Approval without a version.** "Security approved the assistant" is quoted for years, about a product that has changed ten times. Sign a release, and say which changes end the approval.

> [!SENIOR]
> Say what you won't do. A review that tries to find everything becomes a queue, and teams go round queues. A strong answer names the lane, the time, the questions you skipped and the risk that this leaves.

## Interview questions

### Q1. What does an AI security engineer do, and how is it different from application security?

I'm responsible for what a company's AI features can do on a bad day. I review designs before launch, test them, check the models and services we buy, build shared safe parts for the teams, and help when something goes wrong.

A large part is normal application security. An assistant has logins, databases and web pages, and a missing owner check is still the most expensive mistake.

What's new is that text can act. A sentence in a document may steer a program that has our rights. So I spend more time on who can write what the model reads, and on limits in code that hold when the model is fooled.

I don't need to train models for that. I need to know how a request is built, and how to say no to one part of a feature without killing the rest.

### Q2. Walk me through a security review of an AI feature, from the first message to the decision.

First I sort it: which data, which actions, who can write text into it. That tells me if it needs twenty minutes or four days.

Then I look at facts. I ask for a captured request from the test system and note who can write each part. I list the tools with their rights, and everything that reads the output.

With that I go through five questions: who writes in, what's the worst call each tool accepts, who reads the output, which rule lives only in the prompt, and how we'd notice and stop it. For each answer I want proof that I can open.

The result is a short list of findings with an owner and a date, and one of four answers: ship, ship smaller, not yet, or no. The business owner accepts what remains. The record names the version, and which changes bring it back to me.

### Q3. How do you decide how deep to review an AI feature?

By three things: data, action and writers. Can the model see something that this reader may not? Can it do something that costs money, leaves the company or can't be undone? Can people outside our team write text that it reads?

If all three are harmless, the team does a self-check. If only one is serious, I spend an hour with them and look at proof. If two or three come together, above all strangers' text with private data or a real action, it's a full review with our own tests.

The number of users isn't my first question. An internal tool for ten people in payroll can be worse than a public chat about opening hours.

I also check my sorting. I pick a few self-checked features at random and compare them with a captured request. If I find surprises there, the questions are wrong, and I fix the questions.

### Q4. How do you find out what really reaches the model?

I don't trust the diagram, including my own. I ask for a complete request from the test system, with invented data, after a run that used every tool. Then I mark each part with its writer.

It has to be a later request of the run, not only the first, because tool results come in later. I also look for memories, summaries of old chats, tool descriptions and small fields such as file names.

The useful question is "who can write this?", not "where is it stored?". A note in our own database may come from forty outside firms.

To keep it true, I like it when the code gives each part an origin label. Then a test can fail as soon as a new origin appears, and I don't depend on somebody telling me.

### Q5. What do you accept as proof in a security review?

Something that I can open again without the person who told me. A test in the repository, a refused request in the log, a setting, a measured switch-off.

For a rule such as "customers see only their own contracts", I want a call with a foreign id that gets refused by the tool, with the model replaced by a fake that always gives in. For "we can stop it", I want the date of the last drill and the seconds it took.

I don't accept "the prompt forbids it", a supplier's certificate about something else, or a test of an older version.

But I keep the list short. If I ask for eighty documents, I get eighty documents and nobody reads them. Five pieces for the worst risks are enough for most features.

### Q6. What is wrong with this review?

```text
Feature:  Assistant for supplier questions
Risk:     Medium (score 5.2)
Checked:  Prompt contains safety instructions. Input filter is on.
          Provider is certified.
Finding:  Prompt injection is possible.
Result:   Approved. Please be careful with sensitive data.
```

It doesn't say what the assistant can see or do. Without that, "medium" means nothing, and 5.2 only looks exact.

All three checks are about things that lower the chance. None says what happens when they fail. The provider's certificate says nothing about our tools.

"Prompt injection is possible" is true everywhere. I'd want the chain: which outside text, which tool, which damage.

"Please be careful" has no owner. And the approval has no version, no end and no name of the person who accepts the risk.

I'd send it back with three requests: a captured request with writers, the worst call for each tool, and one test with a fooled model. After that, the result may even stay "approved", but we'd know why.

### Q7. Two days before launch you find that customer A can read customer B's data. The product manager wants to ship. What do you do?

I say clearly that this part doesn't ship, and in the same sentence I offer what can.

First I show the finding as a chain, with a repeatable test, not as a rule from security. "Any customer can type another number and read the address" ends most discussions.

Then we cut. Can the launch go without the tool that reads contracts? Can it start with staff only? Is the fix small, one owner check in one function? Often it is, and then two days are enough, including the test.

If they still want to ship as it is, that's not a decision for the product manager or for me alone. It goes to the person who would answer for a data breach, in writing, on the same day, with my recommendation.

I don't sign to keep the peace. And afterwards I ask why we met two days before launch and not in week two.

### Q8. When does an approved AI feature have to come back for review?

When a fact changes that the decision was based on. That's a new text source, a new tool, wider rights for a tool, or a new reader of the output. Then I review that part, not everything.

A new prompt or a new model runs through the automatic attack tests. If they pass, no meeting is needed, because the limits in code didn't change.

A new group of users is easy to miss. The code is the same, but a tool built for our staff is now used by customers.

I don't want to depend on people remembering this. The release pipeline compares origins, tools, exits, model, prompt and allowed user groups with the approved version and tells the team what's needed. And after a year without changes I take a short look anyway, because the world around the feature has moved.

### Q9. (Senior) There are forty AI features and two security people. How do you organise it?

I don't review forty features. I make most of them boring.

First, a shared road: one gateway for model calls, one library that loads data for the logged-in user, one way to show model text safely. A team that uses it gets most answers for free, and I review the road once, very well.

Second, sorting. Three questions decide between a self-check, a one-hour talk and a full review. I'd expect a handful of full ones.

Third, the pipeline compares each release with the approved facts, so changes find us.

Then I watch two numbers: how long teams wait for an answer, and what our samples and incidents show that the reviews missed. If the wait is longer than a week, teams will go round us, and that's a security problem too.

I'd tell my manager what stays uncovered. Two people can cover the worst risks well. They can't promise that nothing happens.

### Q10. (Senior) What would you refuse to sign?

Three kinds of sentences.

"This system is secure", or "it can't be tricked". I can sign that certain limits hold in this version, with these tests. More than that isn't knowledge.

Second, the risk itself on behalf of the business. If the head of a department wants to accept that wrong drafts reach customers, their name goes there. Mine says that I described it correctly.

Third, something I haven't seen. If the supplier won't tell me where the data goes, or the team can't produce a captured request, I write "not reviewed", not "no findings". Those two look alike in a table and mean the opposite.

I try not to use refusal as a weapon. Each time I also say what I would sign: this smaller version, this list of tests, this date. That keeps people coming to me early.

### Q11. How do you review an AI product that you buy, when you can't see the prompt or the code?

I review the edges, because those are mine. Which data do we give it, with whose rights does it read, what can it change in our systems, and where can it send something?

I ask the supplier a few questions with checkable answers: which other companies process the text, how long it's kept, how one customer's data is separated, how we're told about a changed model or a new feature, and what logs we get.

Then I test from outside with invented data. I put a harmless marker sentence into a document it reads and see if it changes the behaviour. I log in as a person with few rights and ask for things they shouldn't see.

If the supplier can't answer, I make our side smaller: fewer folders, read only, a test group. And I make sure that we can cut the connection ourselves, without calling their support.

### Q12. (Senior) How do you know whether your security reviews are any good?

I compare them with what happened later. For each incident, each finding of a red team or an outside tester, I ask: was it in the review, was it in there but not fixed, or did we never think of it? The third group teaches me the most, and it should change one of my questions.

I also take samples. A colleague repeats one of my reviews without seeing the result. If we differ a lot, the method depends too much on the person.

Then the practical side: how many findings were fixed by their date, and how long teams waited.

I wouldn't report the number of reviews or findings as success. Both go up when I do worse work: many shallow reviews, many tiny findings. What I'd show management is the list of features whose worst day we can describe, and those where we can't yet.

## Problem solving

### Problem 1: Four days or twenty minutes?

An energy supplier plans an assistant in its app. Logged-in customers ask about their bill. They can send a photo of their meter, and the assistant reads the number from it. It can change the monthly payment by up to 20%. A supervisor sees a daily list of changes. Sort the feature, name the three things you'd look at first, and give an answer for a launch in two weeks.

#### Solution

**Lane: red.** It has private data (bills), a real action (money each month), and text from outside.

Outside text? The customer is logged in, so the text comes from them. But a photo can hold text too, and photos get forwarded. Also ask for the captured request: there may be notes from call centre staff in it.

What to look at first:

| Look at | Worst case | Proof |
| --- | --- | --- |
| `change_payment` | Someone else's contract, or 20% five times in a row | Refused call with a foreign contract, limit per year in code |
| The photo | Words in the picture steer the assistant | A separate call returns only digits, code checks the range |
| The daily list | A list of 900 lines that nobody reads | Yesterday's list: who opened it, what did they do? |

The 20% limit is the interesting one. If each request is checked against the current amount, five calls add up to about 149% more: 1.2 multiplied five times. The limit must be measured from the original amount.

**Answer: ship smaller.** In two weeks: explain the bill, read the meter, and *prepare* a changed payment that the customer confirms on a normal screen of the app, with the old and new amount. The confirmation goes to code, not through the model. The direct change comes later, if anyone still misses it.

## Recap

- Ask for a captured request and give each part a writer. The dangerous source is often missing from the drawing.
- Sort by data, action and writers. Most features need a self-check, a few need days.
- Five questions: who writes in, worst call per tool, who reads the output, what lives only in the prompt, how to notice and stop.
- Proof is something you can open again without the person who told you.
- A finding is a chain: writer, step, damage. Add an owner, a date, and "before" or "after" the release.
- Four answers: ship, ship smaller, not yet, no. "Ship smaller" solves most conflicts.
- Security recommends, the business owner accepts the remaining risk by name.
- An approval belongs to a version. New origins, tools, exits or users bring it back, and the pipeline should notice.
- Never sign "secure", someone else's risk, or something you haven't seen.
