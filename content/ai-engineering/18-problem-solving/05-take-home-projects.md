---
title: Take-Home Projects
summary: "Six realistic briefs for AI roles, how to cut them to a few hours, what the README, evals and cost section must say, a reviewer's checklist and one project worked in outline."
level: senior
tags: [ai, take-home, portfolio, evals, readme, interview-practice]
checked: 2026-12-23
---

## Overview

A **take-home** is a small project that you build alone and hand in: "Here are 40 documents. Build something that answers questions about them. Spend about four hours." After that comes a call in which you explain and defend it.

Think of a trial day for a cook. Nobody expects a new restaurant menu. They look at one dish, a clean workplace, and whether the cook tastes the food before it goes out. In an AI project, tasting is the **eval**: a list of examples, a run and a score.

For AI roles this step is common, because it shows what a quick talk can't. Can you cut a vague task to size? Do you know how good your result is? Can you say what you left out? The code is only part of it.

In published job ads, the expected time is often two to three hours, while candidates report anything from one to seven days (a public collection of 2026 interview data). So the first skill is **scope**: decide what you will not build.

## How it works: what reviewers look at

A reviewer has 15 to 30 minutes for your project, often between two meetings. They usually go in this order:

```mermaid
flowchart TD
  A["README, first screen"] --> B["Does it start with one command?"]
  B --> C["Eval section: how good is it?"]
  C --> D["Prompts and the main path in code"]
  D --> E["Tests, errors, limits"]
  E --> F["Questions for the call"]
```

So the README gets the most attention per line, and a clever detail in the fifth folder gets none.

### What earns points

| Strong | Weak |
| --- | --- |
| One feature, finished | Five features, half working |
| "24 of 30 right, here are the 6" | "Works well in my tests" |
| Runs without a key, with a fake | Needs three accounts |
| Known problems, listed | Problems found by the reviewer |
| Reasons: "I chose X because" | A list of tools |

### The three sections that most people forget

1. **Quality.** What did you measure, on how many examples, and what fails?
2. **Cost and speed.** What does one request cost, and how long does it take?
3. **What I left out.** A short list with the reason and the next step.

> [!SENIOR]
> A weak result, honestly measured, beats a strong claim without numbers. "19 of 30, and most misses come from two scanned files, which need text recognition first" shows exactly the skill they want to hire.

## Six briefs to practise

Read each brief and write down your own cut before you read the notes. A good cut fits in four hours.

### Brief 1: Questions over a handbook

> "Attached are 25 pages of rules of a sailing club. Build a small service that answers members' questions."

- **It tests:** answers that come only from the text, sources, and saying "I don't know".
- **The hidden trap:** 25 pages are maybe 15,000 tokens. They fit into the prompt. A vector database isn't needed, and saying so is a plus.
- **A good cut:** one endpoint, the whole handbook as context, each answer with a quoted sentence that your code checks. 20 questions, five of them without an answer in the text.

### Brief 2: Papers into a table

> "Here are 60 scanned delivery notes. We need supplier, date and items as rows."

- **It tests:** typed output, checks, and what happens to doubtful cases.
- **The hidden trap:** a few files are bad scans, copies of each other, or not delivery notes at all.
- **A good cut:** type 15 notes by hand first, because they are your test set. Report accuracy per field. Send doubtful rows to a review list and don't guess.

### Brief 3: Sort the inbox

> "Our office for rented flats gets 200 messages a day. Sort them and draft a reply."

- **It tests:** clear categories, a rule for emergencies, drafts without invented promises.
- **The hidden trap:** nobody labelled the messages, and two people would sort them differently.
- **A good cut:** five categories, written definitions, 30 hand-labelled messages. This one is worked out below.

### Brief 4: An assistant that books

> "Build an agent that books driving lessons. It may look at the calendar, book and cancel."

- **It tests:** the tool loop, limits, permissions, confirmation.
- **The hidden trap:** "cancel" for a lesson of another student, and booking twice after a retry.
- **A good cut:** three tools over a small SQLite file. The student's id comes from the session. The eval checks the **database** after each conversation, not the text.

### Brief 5: A chat for our app

> "Build a backend endpoint and a minimal client for a chat with streaming. Any client technology."

- **It tests:** streaming, cancelling, broken connections. This is the brief where a mobile background shines.
- **The hidden trap:** the happy path takes an hour. What the client shows when the stream breaks in the middle takes the rest.
- **A good cut:** one screen in the framework you know best, a stop button, a visible "incomplete" state, history on the server. No login system, only a fixed test user.

### Brief 6: Make this better

> "Here is our current prompt and 50 examples. It is right in about 60% of them. Improve it."

- **It tests:** method. Do you read the failures before you change something?
- **The hidden trap:** some of the 50 expected answers are wrong. If you don't notice, you optimise towards mistakes.
- **A good cut:** group the failures, correct the wrong labels and list them, put 15 examples aside, change one thing at a time and keep a small log of scores.

## How to cut it: a plan for four hours

| Time | Do |
| --- | --- |
| 0:00 to 0:30 | Read twice, write questions and assumptions |
| 0:30 to 1:00 | Collect and label 20 to 30 examples |
| 1:00 to 1:45 | Simplest version, end to end |
| 1:45 to 2:15 | Run the eval, read every failure |
| 2:15 to 3:00 | Fix the largest group of failures |
| 3:00 to 3:30 | Tests with a fake, errors, timeouts |
| 3:30 to 4:00 | README, a clean start on another folder |

The unusual part is that the examples come **before** the code. They force you to understand the task, and they give you a number after the first version.

A simple rule against growing scope: a new feature is only allowed if it improves a number in your eval, or if the brief asks for it by name.

> [!NOTE]
> **Coming from mobile or backend:** treat it like a first release with a fixed date. You already know how to cut a feature behind a flag and write honest release notes. The README is the release note.

## Code examples: Brief 3 worked in outline

### Questions and assumptions first

I send at most three questions, and I start without waiting for the answers:

```text
1. Is a wrong "not urgent" worse than a false alarm? I assume yes, much worse.
2. May a reply go out without a person? I assume no: the office approves drafts.
3. Which language do tenants write in? I assume English in the sample data.
If I don't hear from you, I will continue with these assumptions.
```

### The structure

```text
tenant-inbox/
  README.md            what, how to run, how good, cost, what is missing
  Makefile             make run, make test, make eval
  inbox/
    domain.py          Kind, Triage, Decision, the rules: no SDK in here
    prompt.md          definitions of the categories
    provider.py        the only file that imports an SDK
    app.py             POST /messages
  evals/
    cases.jsonl        30 labelled messages
    run.py             prints rates, misses and cost
    results.md         a short log: date, change, score
  tests/               fake model, no key needed
```

### Rules in code, language to the model

The model sorts and writes. Everything that must **always** hold stays in normal code.

```python
import re
from dataclasses import dataclass
from enum import StrEnum
from pydantic import BaseModel, Field, ValidationError


class Kind(StrEnum):
    REPAIR = "repair"
    BILLING = "billing"
    CONTRACT = "contract"
    NEIGHBOURS = "neighbours"
    OTHER = "other"


class Triage(BaseModel):
    quote: str = Field(description="Exact words of the tenant that decide the kind")
    kind: Kind
    urgent: bool = Field(description="Danger for people or growing damage")
    draft: str = Field(description="Reply without promises, dates or prices")


@dataclass(frozen=True)
class Decision:
    queue: str                      # "call now", "person" or a Kind
    reason: str
    draft: str = ""


class ModelUnavailable(Exception):
    """No answer in time, or an error from the provider."""
```

```python
DANGER = re.compile(r"\b(gas|smoke|fire|sparks|carbon monoxide)\b", re.I)


def decide(message: str, ask) -> Decision:
    """`ask` sends the message to a model and returns JSON text."""
    if found := DANGER.search(message):
        return Decision("call now", f"word: {found[0].lower()}")   # no model needed
    try:
        result = Triage.model_validate_json(ask(message))
    except (ValidationError, ModelUnavailable) as error:
        return Decision("person", type(error).__name__)
    if result.urgent:               # first: a false alarm is the cheaper mistake
        return Decision("call now", "the model says urgent", result.draft)
    quote = result.quote.strip().lower()
    if not quote or quote not in message.lower():
        return Decision("person", "quote is not in the message")
    return Decision(result.kind, result.quote, result.draft)
```

Three decisions are visible here, and each one is a good topic for the call. Danger words skip the model. A broken or missing answer goes to a person. And the reply is always only a draft.

### Tests without a key

```python
import json


def fake(**answer):
    return lambda message: json.dumps(
        {"quote": "invoice", "kind": "billing", "urgent": False, "draft": "Hello"}
        | answer)


def down(message):
    raise ModelUnavailable


print(decide("I smell gas in the hall", down).queue)               # -> call now
print(decide("My invoice is wrong", fake()).queue)                 # -> billing
print(decide("My invoice is wrong", fake(kind="money")).reason)    # -> ValidationError
print(decide("My invoice is wrong", fake(quote="heating")).queue)  # -> person
print(decide("My invoice is wrong", down).reason)                  # -> ModelUnavailable
```

Now the reviewer can run `make test` on a train, without an account.

### The one file with an SDK

```python
from google import genai
from google.genai import _interactions       # error classes in SDK 3.12.0

client = genai.Client(http_options={"timeout": 20_000})     # milliseconds
RULES = """Sort one message from a tenant.
repair: something in the flat is broken. billing: money already asked or paid.
contract: moving in or out, second tenant, pets. neighbours: noise, shared rooms.
other: everything else. Choose the main topic if there are several.
Never promise a date, a price or a repair in the draft."""


def ask_gemini(message: str) -> str:
    try:
        reply = client.interactions.create(
            model="gemini-helium", system_instruction=RULES, input=message,
            generation_config={"max_output_tokens": 2_000},
            response_format={"type": "text", "mime_type": "application/json",
                             "schema": Triage.model_json_schema()})
    except _interactions.APIError as error:     # timeouts are included
        raise ModelUnavailable(str(error)) from error
    return reply.output_text or ""              # empty text fails the check


print(decide("The lift is broken again", ask_gemini).queue)
```

With OpenAI you would use `client.responses.parse(text_format=Triage)`, and with Claude `client.messages.parse(output_format=Triage)`. Say in the README why you chose yours. "I know it best, and the free tier is enough for test data" is a fine reason.

### An eval that shows the expensive mistake

Total accuracy hides the most important question: did we miss an emergency? So the report counts it on its own line. It also compares with a **baseline**, the simplest thing that could work. Here that is a handful of keywords.

```python
def baseline(message: str) -> str:
    words = {"invoice": "billing", "broken": "repair", "loud": "neighbours"}
    if DANGER.search(message):
        return "call now"
    return next((k for w, k in words.items() if w in message.lower()), "other")


def report(name: str, system, cases: list[tuple[str, str]]) -> None:
    got = [(text, want, system(text)) for text, want in cases]
    right = sum(want == queue for _, want, queue in got)
    missed = [t for t, want, q in got if want == "call now" != q]
    alarms = sum(q == "call now" != want for _, want, q in got)
    print(f"{name}: {right}/{len(got)} right, {len(missed)} emergencies missed, "
          f"{alarms} false alarms")
    for text in missed:
        print("  missed:", text)


CASES = [
    ("The shower is broken", "repair"),
    ("Water is running through my ceiling lamp", "call now"),
    ("Why is my invoice higher this year?", "billing"),
    ("Can my sister move in with me?", "contract"),
    ("Smoke comes from the socket", "call now"),
]
report("keywords", baseline, CASES)
```

```text
keywords: 3/5 right, 1 emergencies missed, 0 false alarms
  missed: Water is running through my ceiling lamp
```

The model version runs through the same `report`. If it doesn't beat the keywords clearly, that is an important finding, and you should write it down.

### Cost on one line

```python
messages = 200 * 30                     # per month
tokens_in, tokens_out = 700, 180        # measured average per message
cost = messages * (tokens_in * 1 + tokens_out * 5) / 1_000_000
print(f"${cost:.2f} per month")         # -> $9.60 per month
```

The prices are an example: $1 per million input tokens and $5 per million output tokens. In your README, use the real price of your model with the date.

### The README, with invented numbers

```text
# Tenant inbox
Finds emergencies, sorts the rest into five kinds, drafts a reply. A person sends every reply.

Run:   make run     (works without a key, with a fake model)
Test:  make test    Eval: make eval   (needs GEMINI_API_KEY, about $0.05)

How good is it?   30 messages, labelled by me before I wrote the prompt.
                     right    emergencies missed   false alarms
  keywords           17/30    2 of 6               2
  this version       26/30    0 of 6               2
The 4 misses: 2 are "contract or billing?". 2 are the false alarms: a gas bill
and an old smell of smoke, caught by my danger words.
30 is a small number: read it as "clearly better", not as "87%".

Cost and speed:   $9.60 per month for 200 messages a day, typical 1.4 s.

Decisions:   Danger words skip the model, because a miss is worse than an alarm.
             No vector search: nothing has to be looked up.

Not done:    Other languages. Attachments. Learning from the office's corrections:
             I would do that first, because it gives real labels for free.

Time spent:  about 4.5 hours.
```

It fits on one screen of a laptop, and it answers the questions that the reviewer was going to ask.

## Pitfalls and interview traps

> [!TRAP]
> **Everything at once.** Login, Docker, three agents, a dashboard. Each extra part can break, and each one is a question in the call. Build the core and name the rest under "not done".

> [!TRAP]
> **A demo video instead of a number.** Five good answers prove little. A reviewer types their own question first, and it's never one of your five.

> [!TRAP]
> **Secrets and private data in the repository.** Check the git **history**, not only the last commit. Don't publish the company's files or their brief unless they allow it.

> [!TRAP]
> **Code you can't explain.** The call will find it. Whether you copied it or an assistant wrote it makes no difference. Delete what you don't understand.

> [!TRAP]
> **Silent failures.** The model is unavailable and the page shows an empty answer. Reviewers like to remove the key and look at what happens. Show a clear message.

### The reviewer's checklist

Go through this before you send it:

1. A clean clone starts with one command, and the tests pass without a key.
2. The first screen of the README says what it does and how good it is.
3. The test examples are in the repository, with the date and who labelled them.
4. Misses are shown, not only counted.
5. Prompts are easy to find and have a version.
6. Every model call has a timeout and an output limit.
7. The cost of one request is written down with its assumptions.
8. "Not done" has reasons, in order of importance.
9. No keys, no personal data, no leftover files.

## Interview questions

### Q1. You get a take-home brief. What do you do in the first 30 minutes?

I read it twice and underline what they ask for by name. Then I write three lists: what I must build, what I assume, and what I will leave out.

Then I look at the data before any code. If there are messages or documents, I read twenty of them. Usually that changes the plan, because the difficult part isn't where the brief says it is.

I send up to three questions if the answers would change the result, and I say what I'll assume if nobody replies. At the end of the half hour I know which **one** thing the project should show. For an AI role that is nearly always the same: a small feature with an honest measurement of its quality.

### Q2. How do you show quality when the brief contains no correct answers?

I make them. I take 20 to 30 real examples, write a short rule for each category or answer, and label them by hand **before** I write the prompt. Otherwise I'd judge the model's answer by how nice it sounds.

I put in difficult cases on purpose: two topics in one message, a question without an answer, an empty input. Then I report the number, the group of misses and the limits of the set. "26 of 30, labelled by one person" is honest, and I add that a second person would disagree on some.

In a real project the next step would be to let the client label ten of them. Every disagreement between us shows a rule that nobody had written down.

### Q3. The brief says four hours. You could make it much better in twelve. What do you do?

I stay near the limit, and I write down the real time. Reviewers compare people, and a project with twelve hours of work that claims four is unfair and easy to notice. In the call I would have to defend three times as much code.

It's also a poor signal about the job. The brief tests what I do with limited time. A small thing with a clear "next I would do this" answers that better than a large one.

If four hours truly aren't enough for the core, I stop at a sensible point and say what is missing. I might add an hour for the README, because that is the part everybody reads. I'd mention that too.

### Q4. Which provider and which framework do you choose for a take-home?

The provider I know best, unless the brief names one. A new SDK costs an hour that nobody sees. All calls sit in one file, so changing it later is easy, and I can say so.

For the framework I start without one. Structured output or a tool loop is a few dozen lines, and the reviewer can read them. If the brief needs saved state and approvals, a framework can be right, and then I explain what it saves me.

The thing I care about more is that the project runs **without** a key, through a fake or recorded answers. The reviewer may not have an account with my provider. If their first experience is an error about a missing key, the rest of my work has a hard start.

### Q5. What is wrong with this README?

```text
# AI Support Agent
A production-ready multi-agent RAG system powered by state-of-the-art LLMs.
Tech: FastAPI, LangGraph, Redis, Postgres, pgvector, Docker, Kubernetes.
Features: intelligent answers, highly accurate, scalable, secure.
Setup: add your API keys to .env and run docker compose up.
```

It lists tools and adjectives, and it answers none of my questions. What does it do, and for whom? "Highly accurate" on which examples? What did it cost to run? What doesn't work?

"Production-ready" is a dangerous word for a few hours of work. A reviewer will look for the first thing that isn't ready, and will find it. And "multi-agent" invites the question why one call wasn't enough.

I'd replace it with one sentence about the user's problem, one command that works without a key, a small table with results, the known misses and the next step. It would be more modest, and much stronger.

### Q6. May I use an AI assistant for the project?

I ask, or I read the instructions again, because the answer differs. In December 2026 some companies forbid it in take-homes, others allow it openly and make the task harder.

If it's allowed, I use it as I would at work, and I say so in the README in one line: "Tests and the Makefile drafted with an assistant, prompts and eval by me." I read every line. The labels of my test set are always mine, because a set labelled by a model measures only agreement with that model.

If it's forbidden, I follow that. The call would show the difference anyway: "Why is there a lock here?" is a simple question for the person who wrote it.

### Q7. In the call they ask: "Why didn't you use a vector database?" How do you answer?

With the numbers of this case. "The handbook has 25 pages, about 15,000 tokens. It fits into the prompt, and then no search can miss the right page. With prompt caching the repeated text is cheap."

Then I say when I'd change my mind: "With some hundreds of pages, or when members may see different documents, I'd add search. First keyword and vector search in Postgres, because one ordinary database can do both."

This question often isn't criticism. They want to see if it was a decision or an oversight. If it **was** an oversight, I say that as well: "I didn't consider it. Let me think about what it would change." An invented reason falls apart at the next question.

### Q8. They ask: "What would you change for 100 times the traffic?"

I first ask what grows: more messages per day, or more documents, or more customers with their own rules? They lead to different answers.

For the inbox, 20,000 messages per day isn't much for a server. The model limits and the cost matter: about $960 per month with my example prices. So I'd put a queue in front, because nobody needs the draft in one second, use batch processing for messages that aren't urgent, and try a cheaper model on my test set.

What must change before any of that is the measurement. With 100 times the volume, 30 examples aren't enough. I'd collect the office's corrections as new cases. Then I'd name what stays: the emergency rule in code, and a person who sends the replies.

### Q9. (Senior) The reviewer finds an input where your project gives a dangerous answer. What do you do?

I thank them and I look at it, I don't defend it. I'd ask to see the full input, and think aloud: did the rule not fire, did the model misjudge, or did my code pass on something it should have stopped?

Then I sort it. Is this one strange case, or a group that I missed? "You wrote about water near a socket. My danger list has no such combination, and I have no example of it, so I couldn't have seen it." I'd add the case to the test set first, then fix it, and check that nothing else broke.

I also say what limits the damage today: a person reads every draft. That is why the first version has this step. The calm reaction matters more than the bug, since every AI system has such inputs.

### Q10. (Senior) A company asks for a project that would take three days and looks like their real product. What do you do?

I ask before I judge: how long should it take, who reads it, and what happens to the code? Often the answer is "four hours, please stop there", and the brief was just badly written.

If it really is three days, I offer something else: a smaller version, a paid trial, or a detailed walk through a project I already have. I say it kindly: "I want to do this well, and I can offer four hours next to my job."

If they insist on unpaid product work, I decide with open eyes. Some people can afford it for a dream role. For me it would be a sign of how they plan other people's time. Either way, I don't start angry and hand in something half-hearted.

### Q11. (Senior) You are the hiring lead. How would you design a take-home for an AI engineer?

I'd take a small real problem with messy data, and a limit that I check myself: a colleague solves it in the given time. I'd say what we look at, whether assistants are allowed, and that a short honest solution is welcome.

The data would have two or three planted problems: a wrong label, a duplicate, a question without an answer. Noticing them tells me more than elegant code.

I'd score with a written rubric, the same for everyone: understanding of the problem, measurement, code, communication. Two people score without seeing each other's result. And I'd plan the call as the main part, because there I see who made the decisions. I'd also pay for it or keep it under three hours, or good people with families will drop out.

### Q12. How do you turn an old take-home into something useful?

First I check that I may. The brief and the data belong to the company, so I replace both with my own invented example.

Then I use it in two ways. As a **portfolio piece**: one page about the problem, the measurement and what I learned from the failures. And as a **test bench**: when a new model appears, I run my 30 cases through it, and in ten minutes I have an opinion based on my own data.

I also keep the feedback, when there was any. If two companies say that the error handling was thin, I know what to practise. Without feedback, I write down three things I'd do differently while I still remember them.

## Problem solving

### Problem 1: Cut it to four hours

The brief: "Build an assistant for our language school. It should answer questions about courses, enrol students, send reminders, support three languages and have an admin page." You have four hours. What do you build, and what do you write about the rest?

#### Solution

Look for the part that is hardest **because of AI**, and that shows judgement. Reminders and an admin page are normal software. They show nothing new.

| Part | Decision |
| --- | --- |
| Questions about courses | Build: 12 courses as a small file |
| Enrol | Build: one tool, after a confirmation |
| Three languages | Test only: 5 questions in each |
| Reminders | Leave out: a normal scheduled job |
| Admin page | Leave out: edit the file |

Enrolment stays in, because it changes data, and that brings the interesting questions: who confirms, what happens on a retry, who may enrol whom.

The languages cost no code, since the model can already do them. But you don't **know** how well, so 15 test questions are the right effort.

In the README: "I left out reminders and the admin page, because neither depends on the model. Both would need about a day, and I'd start with the reminders."

### Problem 2: Repair an eval section

A candidate writes: "I tested the bot with many questions and it answered nearly all of them correctly. Accuracy is around 95%." How would you rewrite it, and what must the candidate do first?

#### Solution

**First, some work.** "Many" and "nearly all" mean that nothing was written down. The candidate needs a file with, say, 30 questions, the expected result for each, and a script that runs them.

**Then the text** (with invented results):

> "30 questions: 20 from the FAQ in other words, 5 with no answer in the documents, 5 with a typing error or two topics. I wrote the expected facts before the prompt.
>
> 25 of 30 are right. FAQ: 19 of 20. No answer: 2 of 5, so the bot still guesses too often. Typing errors: 4 of 5.
>
> Next step: force a quote from the document for each answer, and let the code reject answers without one. I expect this to help the second group."

**Why it's better.** The total went down from 95% to 83%, and the section is more convincing. It shows where it fails, and that the failure matters: guessing is the most harmful one for a customer. With only five cases in that group, "2 of 5" is a warning and not a measurement, and the text could say that too.

## Recap

- A take-home tests scope, measurement and honesty at least as much as code.
- Label 20 to 30 examples before you write the prompt.
- Build one feature end to end, run the eval, fix the largest group of failures.
- Keep hard rules in code. Show the reviewer where the model is not trusted.
- It must start with one command and run without a key.
- The README says: what it does, how good, which misses, cost, decisions, what isn't done.
- Compare with a simple baseline. If the model doesn't win clearly, say so.
- Respect the time limit and write down the real hours.
- In the call, answer "why" with this project's numbers, and admit what you overlooked.
