---
title: Anti-Patterns
summary: "Fifteen common mistakes in AI projects, each with the sign that gives it away, the harm it does and the fix, plus how to raise them in a review without a fight."
level: senior
tags: [ai, architecture, code-review, reliability, cost]
checked: 2026-12-23
---

## Overview

An **anti-pattern** is a solution that looks sensible, is used by many teams, and makes things worse later. It isn't a typing mistake. Somebody chose it for a reason that sounded good.

A school wants a tool that answers parents' questions about the timetable and the canteen. The team builds an agent with a framework, a vector database for eleven pages of text, and a chat window. The demo is great. Three months later the answers are sometimes wrong, the bill is a surprise, and nobody can say whether last week's prompt change helped.

Every single decision had an argument. Together they made a system that is hard to understand and impossible to measure.

Interviewers use this topic in reviews: "Here is our design. What worries you?" They want three things from you: the **name** of the problem, the **harm** in this case, and a **fix that is smaller** than a rewrite.

## The fifteen

### The list

| Group | Anti-patterns |
| --- | --- |
| Wrong shape | 1. Agent for everything, 2. Framework first, 3. RAG for ten pages, 4. Chat instead of a form |
| Prompt and code | 5. The giant prompt, 6. Parsing free text, 7. Rules in the prompt |
| Quality | 8. No evals, 9. Release by feeling |
| Running it | 10. Unlimited loops, 11. Hidden cost, 12. Silent fallback, 13. Retry storm |
| Safety | 14. The model decides permissions, 15. Personal data in the logs |

### 1. An agent for everything

**Sign:** the steps are always the same, but a model decides them again on each run.

**Harm:** more calls, more waiting, and different behaviour from run to run. A daily reminder job sometimes forgets a person, and nobody can explain why.

**Fix:** if you can draw the flow, write the flow. Use the model inside single steps. Keep an agent for tasks where the next step really depends on the last result. The Workflows or Agents topic has the four questions.

### 2. Framework first

**Sign:** the first commit adds a large framework. When something fails, the team reads the framework's source to find out what was sent to the model.

**Harm:** you learn the framework's words before you understand the problem. Its hidden prompts, retries and defaults become your behaviour.

**Fix:** build the first version with the provider's SDK and about 100 lines. Then you know which part hurts: saved state, streaming, approvals. Choose a framework for **that** part.

**Fine when** the team already knows the tool well and can show the exact request it sends.

### 3. RAG for ten pages

**RAG** means searching your documents and giving the best pieces to the model.

**Sign:** a vector database, code that cuts text into chunks, and an index, all for a text that fits into one prompt.

**Harm:** search can miss the right piece. If the complete text is in the prompt, nothing can be missed by search. You also have a pipeline to update, monitor and debug.

**Fix:** put the whole text into the prompt, at the beginning, so the provider can cache it. Measure cost and quality. Move to search when the text becomes much longer, or when different users may see different parts.

```python
pages, tokens_per_page, questions = 11, 600, 3_000          # per month
tokens = pages * tokens_per_page
for name, price in (("no cache", 1.0), ("all cached at a tenth", 0.1)):
    print(f"{name}: ${tokens * questions * price / 1e6:.2f} per month")
```

```text
no cache: $19.80 per month
all cached at a tenth: $1.98 per month
```

At an example price of $1 per million input tokens, the reason to build a search system isn't there.

### 4. Chat instead of a form

**Sign:** the assistant asks for name, then date, then time, one question per turn.

**Harm:** seven messages for something that a form does in twenty seconds. Typing on a phone is slow, and users can't see what is still missing.

**Fix:** use controls for structured input. A model can **fill** the form from one sentence ("Tuesday after four for Ella") and the user checks it. That is often the best of both.

**Fine when** the user doesn't know what to ask for, or can't use a screen at that moment.

### 5. The giant prompt

**Sign:** one prompt of 5,000 words with rules for every feature, and sentences like "IMPORTANT: also remember that". Each bug adds a line. Nobody removes one.

**Harm:** rules contradict each other. A fix for refunds changes the answers about opening hours. Every request pays for all rules.

**Fix:** split by task: first find out what the user wants, then use a small prompt for it. Move facts to tools and checks to code. Before you delete a line, look which **eval case** it protects, meaning a saved example with its expected result. If there is none, that is your answer.

### 6. Parsing free text

**Sign:** `if "yes" in answer.lower()`, or a regular expression that looks for a number in a sentence.

**Harm:** it works in the demo. Then the model writes "Yes, but only on Mondays" or uses another language, and a wrong value goes into the database without an error.

**Fix:** ask for a **schema**, a fixed structure with types. All large providers can enforce one. With Claude:

```python
from typing import Literal
import anthropic
from pydantic import BaseModel

class Absence(BaseModel):
    pupil: str
    reason: Literal["ill", "appointment", "other", "not_stated"]

client = anthropic.Anthropic()
message = client.messages.parse(
    model="claude-haiku-5-5", max_tokens=2000,
    system="Extract the absence from a parent's message.",
    messages=[{"role": "user", "content": "Ella has a fever, she stays home."}],
    output_format=Absence)
if message.stop_reason != "end_turn" or message.parsed_output is None:
    raise RuntimeError(f"no usable answer: {message.stop_reason}")
print(message.parsed_output.reason)
```

A schema guarantees the form, not the truth. `not_stated` gives the model an honest way out.

### 7. Rules in the prompt

**Sign:** "Give 10% discount to families with more than two children, but not in December."

**Harm:** the model follows the rule *most* of the time. For prices, deadlines and rights, most of the time isn't enough. You also can't write a unit test for it.

**Fix:** the model finds the facts in the message. What your system already knows, such as the number of children or the date, comes from there. Code applies the rule. The model may then explain the result in friendly words.

### 8. No evals

**Sign:** you ask "how good is it?" and get a story instead of a number.

**Harm:** nobody dares to change anything, or everybody changes everything. Each new model version is a gamble.

**Fix:** an **eval** is a test for quality. Start today with 20 real inputs and the expected results in a file. Read the failures. The Why Evals and How to Start topic shows it in 40 lines.

### 9. Release by feeling

**Sign:** "I tried five questions and it feels better." It goes live on Friday, for everyone.

**Harm:** five tries can't show a drop from 95% to 85%. A small calculation below proves it. The people who tried it also wrote it, so they ask questions that work.

**Fix:** compare old and new on the same cases, read every case that changed, then release to a small group with a way back.

### 10. Unlimited loops

**Sign:** `while True:` around a model call, or a framework with its default limit. LangGraph's default was 10,007 steps in December 2026.

**Harm:** two tools give an unclear answer, and the agent asks them in turn all night. Each round is more expensive, because the history grows.

**Fix:** a limit for steps, time **and** money, checked before each call. When it is reached, the agent makes one last call without tools and says what it knows.

### 11. Hidden cost

**Sign:** the only number is the provider's invoice at the end of the month.

**Harm:** you can't say which feature, user or change caused it. A price for the customer was agreed without knowing the cost per task.

**Fix:** store tokens, model, feature and version for each call from the first day. Report the **cost per successful task**. Set limits at every level, as the Tokens, Cost and Budgets topic describes.

### 12. Silent fallback

**Sign:** `except Exception: return "Sorry, please try again"`, or a switch to a weaker model that writes no log line.

**Harm:** the system looks healthy while it is broken. A backup model can serve all users for weeks before somebody notices the lower quality.

**Fix:** a fallback is a **result with a label**. The caller knows, the log knows, and an alert fires when the share is unusual.

```python
from collections import Counter

def answer(question: str, main, backup) -> dict:
    try:
        return {"text": main(question), "source": "main"}
    except ConnectionError as error:
        return {"text": backup(question), "source": "backup", "why": str(error)}

def broken(question: str) -> str:
    raise ConnectionError("503")

results = [answer("Lunch today?", broken, lambda q: "Pasta.") for _ in range(20)]
sources = Counter(r["source"] for r in results)
share = sources["backup"] / len(results)
print(f"backup share {share:.0%}", "ALERT" if share > 0.05 else "ok")
# -> backup share 100% ALERT
```

### 13. Retry storm

**Sign:** retries in the app, in the API, in your client class **and** in the SDK.

**Harm:** they multiply, exactly when the provider is weakest:

```python
layers = {"app": 3, "your client": 3, "SDK": 3}       # attempts per layer
total = 1
for name, attempts in layers.items():
    total *= attempts
    print(f"with {name}: {total} requests for one tap")
```

```text
with app: 3 requests for one tap
with your client: 9 requests for one tap
with SDK: 27 requests for one tap
```

**Fix:** one layer retries, with a growing and random pause, a small number of attempts and one deadline. All others pass the error on. An empty account or a bad request is never retried.

### 14. The model decides permissions

**Sign:** "Only show data of this family" in the prompt, or a tool with a parameter `user_id` that the model fills.

**Harm:** a prompt is a request, not a lock. A clever message, or a hidden sentence in a document, can change what the model asks for. Then it reads another family's data, with your server's rights.

**Fix:** the user's identity comes from the session. Each tool checks rights in code, as if a stranger had called it. What the model must not reach, the tool can't return.

### 15. Personal data in the logs

**Sign:** the full prompt and answer in the application log, readable by every developer, kept forever.

**Harm:** messages contain names, illnesses and addresses. Now they are also in the log service, its backups and a developer's laptop. A deletion request can't be fulfilled.

**Fix:** log ids, versions, tokens, times and results by default. If you need full texts for debugging, put them in a separate store with access rules, a short lifetime and a way to delete by user.

## Which one first?

You will find several at once. Don't fix them in the order of the list. Sort by damage:

```mermaid
flowchart TD
  A["Problems found"] --> B{"Can it leak data or act wrongly?"}
  B -->|yes| C["Now: 14, 15, 7"]
  B -->|no| D{"Can it run without a limit?"}
  D -->|yes| E["This week: 10, 11, 13"]
  D -->|no| F{"Can we measure quality?"}
  F -->|no| G["Next: 8, 9, 12"]
  F -->|yes| H["Then the shape: 1 to 6"]
```

Quality measurement comes **before** changes to the shape. Otherwise you replace an agent by a workflow and can't show that it became better.

### Why five tries prove nothing

Suppose the old version is right in 95% of all cases and the new one only in 85%. You try five questions with the new one. How often do you see no problem at all?

```python
for tries in (5, 20, 50):
    print(f"{tries} tries: all fine in {0.85 ** tries:.1%} of the cases")
```

```text
5 tries: all fine in 44.4% of the cases
20 tries: all fine in 3.9% of the cases
50 tries: all fine in 0.0% of the cases
```

With five tries, a clearly worse version passes almost every second time.

> [!NOTE]
> **Coming from mobile or backend:** you know the relatives of these mistakes. The giant prompt is the `ViewController` with 3,000 lines. Release by feeling is "works on my phone". The silent fallback is an empty `catch`. Your instinct is right, trust it here too.

## Pitfalls and interview traps

> [!TRAP]
> **Listing all fifteen.** In a review round, naming everything sounds like a checklist. Pick the two or three with the largest damage *for this product* and explain the order.

> [!TRAP]
> **"This is an anti-pattern" as an argument.** A name is not a reason. Say what will happen: "If the provider is slow, one tap becomes 27 requests." Then the name isn't needed.

> [!TRAP]
> **Treating them as laws.** A prototype without evals for a meeting on Thursday is fine. A prototype that still has none when customers use it isn't. Say which phase you are talking about.

> [!TRAP]
> **Answering with a rewrite.** "I'd start again with a clean architecture" worries every hiring manager. Show the smallest step that removes the danger, and what you would leave as it is.

> [!SENIOR]
> Look for the reason behind a bad choice. The agent exists because the client asked for "an agent". The missing evals exist because nobody planned time for them. If you fix only the code, the same thing returns in the next project. Often the real fix is a line in the offer or a rule for releases.

## Interview questions

### Q1. What is the most common mistake you see in AI projects?

No way to measure quality. The team changes prompts and models and decides by feeling. It hurts more than any wrong technology, because without a number every other discussion is about opinions.

The sign is easy to hear. I ask "how good is it?", and someone tells me about a nice answer from yesterday.

The fix is small. I collect 20 to 50 real inputs, write down what a good result is, and run them before each change. In the first week this usually finds problems that nobody had seen, because people had only tested the questions they expected.

### Q2. How do you recognise that an agent was the wrong choice?

I look at the traces of real runs. If 90% of them use the same tools in the same order, the agent is a slow and expensive way to write a fixed flow.

Other signs: the prompt contains the order of steps ("first call A, then B"), and most of the work goes into making it obey.

I'd write that main path as code, with model calls inside the steps, and keep the agent for the remaining 10%, or send those cases to a person. Then I compare both versions on the same cases: result, cost, time. In most cases the flow wins on all three.

### Q3. When is a framework a good choice?

When it solves a problem I have already met. For example: runs that wait for approval over days, complicated state with branches, or a team that needs one common way to build many agents.

I check three things first. Can I see the exact request that goes to the model? Can I set the limits, retries and timeouts myself? And can I leave again, meaning that my prompts, tools and rules are plain Python and only the wiring belongs to the framework?

As a first step in a new field, it hides exactly what I need to learn. So my first version is usually small and direct.

### Q4. Why is a business rule in the prompt a problem?

Because the model follows it with a probability, and a business rule needs certainty. Even at 99%, one in a hundred customers gets a wrong price. I also can't test it, can't show an auditor where it is, and a new model may read it differently.

I split the work. The model turns the message into facts with a schema, such as the type of ticket and the month of the trip. The number of children comes from our own records, not from a claim in the message. Code calculates the price. Then the model can explain the result in friendly words.

What belongs in the prompt is judgement: tone, what counts as a complaint, how to summarise. Those things have no exact rule.

### Q5. What is wrong with this code?

```python
async def ask_school_bot(question: str, family_id: int) -> str:
    history = [f"Family {family_id}. Never show data of other families."]
    while True:
        reply = await model(history + [question], tools=[run_sql, send_mail])
        logger.info("prompt=%s reply=%s", history + [question], reply)
        if reply.text:
            return reply.text
        for call in reply.calls:
            try:
                history.append(str(await call.run()))
            except Exception:
                history.append("ok")
```

The worst part is access. The rule about other families is only a sentence, while `run_sql` can read everything and `send_mail` can send it anywhere. I'd replace both with narrow tools that use the family id from the login.

Next, `while True` has no limit for steps, time or money. And the complete conversation goes into the normal log, with children's data in it.

The most dangerous small line is `history.append("ok")`. A failed tool is reported as a success, so the bot tells a parent that an email was sent when it wasn't. The model must see a clear error.

### Q6. What is a silent fallback, and what do you do instead?

It's an error path that produces a normal-looking result. A default text, an empty list, a weaker model. Nobody sees a problem, so nobody fixes it.

I still want fallbacks. But each one is labelled. The result carries its source, the interface can say "short answer, the assistant is limited at the moment", and a counter goes to the dashboard. If the share rises above a few percent, someone gets an alert.

For some features the right fallback is no answer. If a clinic's bot can't read the schedule, "please call us" is better than a guess.

### Q7. How do retries become a problem?

They multiply across layers, and all clients do it at the same moment. If the app, my API and the SDK each try three times, one tap becomes up to 27 requests. A provider with a short problem then gets much more traffic than normal and stays down longer. I also pay for calls whose answers nobody waits for any more.

I choose one layer for retries, usually the one that knows whether the action is safe to repeat. It uses exponential backoff with jitter, which means growing pauses with a random part, two or three attempts and one total deadline. With a longer outage, a circuit breaker stops trying completely.

### Q8. Is a long prompt always bad?

No. Length isn't the problem, mixing is. A long prompt with one clear job, for example the full price list of a shop, works well, and the provider can cache it.

It becomes the giant prompt when it holds rules for many different jobs. Then rules influence each other, nobody knows what a line is for, and every request pays for all of it.

My test is simple: can I say for each paragraph which eval case fails if I remove it? If not, I remove it and look. Often a third of the text can go, and the answers become better.

### Q9. Your bot stores full conversations in the application log. Why does that matter, and how do you change it?

Users write things they wouldn't put into a form: illness, money, family. The application log is usually open to many people, is copied to other services and kept long. So a harmless debugging habit becomes the largest collection of personal data in the company.

I'd first limit who can read it and how long it's kept. Then change the code: normal logs get ids, version, tokens, duration and result. Full texts go to a separate store, with a reason to look, a lifetime of some weeks and deletion by user id.

Old logs need a decision too. I'd involve the person responsible for data protection and not just delete quietly.

### Q10. (Senior) You join a team and find eight of these at once. How do you start?

With limits and access, because these can hurt someone this week. Permissions in the prompt, unlimited loops, no spending limit. Each fix is small and needs no discussion about architecture.

Second, a measurement: 50 real cases and one number. I show it to the team before I propose anything. A shared number changes the mood, because it isn't my opinion.

Only then do I touch the shape, one feature at a time, together with work that is planned anyway. I'd also ask why things are as they are. Some choices had a reason that I can't see. And I'd leave some of them alone. An ugly part that works and is measured can wait.

### Q11. (Senior) The client insists on a chat, but you think a form is better. What do you do?

I ask what they expect from the chat. Often the answer is "it should be easy" or "our competitors have one". Easy is a goal I can test.

Then I make both small. Five real users do the same booking with a chat and with a form that the model fills from one sentence. I count time, corrections and people who gave up. That takes two days and costs less than a long discussion.

If the client still wants the chat, it's their decision, and I build it well: buttons for dates, a visible summary, a way to a person. I note what we measured, and we look at the real numbers after a month.

### Q12. (Senior) How do you prevent these mistakes in a team instead of repairing them?

I make the right way the easy way. A project template that already has limits, one retry layer, labelled fallbacks, a clean log format and an empty file for eval cases. Then nobody has to remember fifteen rules.

A short review checklist covers what a template can't: does it need an agent, where do rights get checked, how do we know that it's better?

And one release rule: no change to a prompt or model without a score in the pull request. I'd rather have three rules that everyone follows than a long guideline. After an incident, we ask which default would have prevented it, and we change the default.

## Problem solving

### Problem 1: Review this proposal

A freelancer sends this plan to a library that wants to answer members' emails. Find the most important problems, decide the order and suggest a smaller plan.

```text
- Multi-agent system: a reader, a researcher, a writer and a critic agent
- The library's rules (12 pages) go into a vector database
- The agents may use the member database with full read and write access
- "The system prompt forbids the agents to share data of other members"
- Quality: we test it together for one afternoon before the launch
- Emails are answered automatically from day one
- Price: fixed, running costs included, unlimited emails
```

#### Solution

**First, what can hurt people.** Full access to the member database is protected only by a sentence. An email comes from outside, so anybody can write text that tries to steer the agents. Together with automatic replies, data can leave the building.

**Second, no brake.** Fully automatic from day one, one afternoon of testing, and a fixed price with unlimited emails. The freelancer carries the cost risk without a limit.

**Third, the shape.** Four agents for "read, look up, answer" and a vector database for 12 pages. This is expensive, but not dangerous, so it comes last.

A smaller plan:

1. Classify the email with a schema: opening hours, renewal, lost book, other.
2. Code loads only the data of the member whose **registered address** sent the email. A sender address can be faked, so the answer contains no personal details beyond what is needed, and it goes only to the registered address.
3. One model call writes a draft. The 12 pages stand completely in the prompt.
4. A person sends it with one click. The system stores the draft and the final text.
5. After four weeks, compare drafts and sent texts. If opening hours were almost never corrected, automate **that** class first.
6. Price: a monthly fee with a number of emails, and running costs shown separately.

Step 4 gives you the eval set for free: every correction by the staff is a labelled example.

## Recap

- An anti-pattern has a good excuse. Look for the reason, not only for the mistake.
- For each one, know the sign, the harm and the smallest fix.
- Fix in this order: data and rights, limits, measurement, then shape.
- If you can draw the flow, write the flow. If the text fits into the prompt, start there.
- Schemas instead of parsing, code instead of rules in the prompt.
- Five tries prove nothing. Compare on the same cases, then release slowly.
- One layer retries. Every fallback has a label.
- Rights come from the session. Logs hold ids, not conversations.
- A good template and one release rule prevent more than a long guideline.
