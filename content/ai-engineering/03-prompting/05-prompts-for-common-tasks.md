---
title: Prompts for Common Tasks
summary: "Template shapes for classification, extraction, summarising, rewriting, translation, question answering and chat, each with its output contract, typical failures and a way to grade it."
level: core
tags: [ai, prompting, summarisation, classification, translation]
checked: 2026-12-23
---

## Overview

Most AI features in ordinary businesses are one of seven jobs. A repair shop sorts its messages. A clinic turns a letter into fields. A school shortens a long policy for parents. Behind many different screens you find the same few tasks again and again.

It helps to know the shape of each one. A **shape** is not a magic sentence. It is four decisions:

1. **What the prompt must say** for this kind of task.
2. **The output contract:** exactly what your code receives, such as "one of five labels" or "three bullet points".
3. **How it usually fails.**
4. **How you grade it:** what you check to know that it works.

Interviewers use these tasks because they are small enough to discuss fully. "Summarise support calls" sounds easy. A strong candidate asks: for whom, how long, what must never be lost, and how will we know it is good?

## How it works under the hood

### Two families of tasks

| Family | Tasks | Main risk | Grading |
| --- | --- | --- | --- |
| Closed: few correct answers | Classification, extraction | Unclear definitions | Compare with a known answer, in code |
| Open: many good answers | Summary, rewrite, translation, Q&A, chat | Fluent but wrong or incomplete | Checks in code, plus a person or a judge model |

The model does the same thing in both: it predicts the next piece of text. The difference is how much freedom you leave. In a closed task you remove freedom with labels and fields. In an open task you can't, so you state what must be kept and what must not be added.

### Parts that every template shares

- **The job and the reader.** "A person at the front desk will act on the label" tells the model more than "You are an expert".
- **The input inside tags**, such as `<message>...</message>`, so data and instructions don't mix.
- **A way out.** What should it answer when the input is empty, off topic or unclear?
- **The contract.** Length, format, language.

If your code reads the answer, use structured output, covered in the next section of this track. The words "reply with JSON only" are a request. A schema is a rule.

> [!NOTE]
> **Coming from mobile or backend:** treat each task as a function with a signature. `classify(message) -> Label`, `summarise(call) -> CallSummary`. The prompt is the body, the contract is the return type, and the graded examples are the tests. Then you can change the body without touching the callers.

### Task 1: Classification

Choose one label from a fixed list. Example: a phone repair shop.

```text
You sort incoming messages for a phone repair shop. The label decides which
person answers.

booking: wants to bring in a device, or to change an appointment
status: asks about a device that we already have
price: asks what a repair costs and has not decided yet
complaint: unhappy with a finished repair or with our service
other: none of these, or not possible to tell

If two labels fit, use the first match in this order:
complaint, status, booking, price.

<message>
{message}
</message>
```

- **Contract:** one value of an enum. Nothing else.
- **Fails when:** labels overlap, there is no rule for two matches, or "other" is missing, so strange messages are forced into a wrong label.
- **Grade:** compare with labels from a person, and look at each label separately. If 80% of messages are bookings, always answering "booking" scores 80%.

The definitions do the work. "price" alone is a guess. "Asks what a repair costs and has not decided yet" is a decision.

### Task 2: Extraction

Copy facts from text into fields. Example: a clinic receives a referral letter.

```text
Extract the fields from the letter below for the appointment desk.

- Copy values from the letter. Do not guess and do not calculate.
- If a value is not in the letter, use null.
- If the letter gives two different values, use null and explain in "problem".
- "urgent" is true only if the letter says so in words.

<letter>
{letter}
</letter>
```

- **Contract:** a schema with nullable fields.
- **Fails when:** a missing value is filled with something likely, a date changes order (03/04), or a value comes from the example in the prompt.
- **Grade:** per field, not per document. Count wrong values and missed values separately, because a wrong date is usually worse than an empty one.

### Task 3: Summarising

Make text shorter without losing what the reader needs. The weak version is "Summarise this call". The stronger version names the reader and the decision:

```text
Summarise this support call for the technician who takes over tomorrow.
The technician has 20 seconds and will not hear the call.

Include, in this order:
1. The problem, in one sentence.
2. What was already tried, and the result.
3. What we promised, with dates.

At most 80 words. Keep model names, dates and amounts exactly as spoken.
If something was not discussed, write "not discussed". Do not add advice.

<call>
{transcript}
</call>
```

- **Contract:** fixed parts and a maximum length.
- **Fails when:** it adds a cause nobody mentioned, loses a "not", or turns "maybe Friday" into "Friday".
- **Grade:** two questions. Is every statement supported by the source? Are the must-have facts present? List those facts for 30 real calls and count.

### Task 4: Rewriting in a tone

Change the style, keep the facts. Words like "friendly" mean different things to different people, so show an example of your voice.

```text
Rewrite the draft for a customer of a small library.

Voice: short sentences, warm, no exclamation marks, no excuses.
Example of our voice: "Your book is ready. You can collect it until Friday."

Keep every fact, date, amount and condition. Do not add promises or offers.
If the draft is already fine, return it unchanged.

<draft>
{draft}
</draft>
```

- **Contract:** only the new text, with no introduction such as "Here is".
- **Fails when:** a polite version becomes a promise ("we'll refund you right away"), or a condition disappears.
- **Grade:** check numbers and dates in code, and compare two versions side by side for tone.

### Task 5: Translation

Models translate common languages well. The problems are at the edges: your own terms, formality and placeholders.

```text
Translate the app text from English to Spanish (Spain).
Address the user as "tú".

Glossary: "booking" -> "reserva", "pickup point" -> "punto de recogida"
Do not translate: ParcelGo
Keep placeholders such as {name} and %d exactly as they are.
Maximum length: 30 characters. This is a button.

<text>
{text}
</text>
```

- **Contract:** one string, same placeholders, maximum length checked in code.
- **Fails when:** a placeholder is translated, the same term gets two translations on two screens, or a short string has no context. "Book" can be a verb or a thing.
- **Grade:** placeholders, glossary and length in code. A native speaker reads a sample.

### Task 6: Question answering over a given text

```text
Answer the customer's question using only the policy below.

If the policy does not contain the answer, say that you can't find it and
offer to connect the customer with a colleague. A partly fitting rule is not
an answer: say what is covered and what is not.
Name the section you used.

<policy>
{policy}
</policy>

<question>
{question}
</question>
```

- **Contract:** answer, source section, and a flag for "not found".
- **Fails when:** it answers from general knowledge, or accepts a false idea inside the question ("Since repairs are free, how long...").
- **Grade:** test questions **with** an answer and questions **without** one. A bot that always answers looks perfect if you only test the first group.

The RAG section of this track shows how to find the right text first.

### Task 7: Chat assistants

A chat prompt describes behaviour over many turns, not one output. It needs: scope (what it helps with), tools and when to use them, limits (what it must not promise), and when to hand over to a person. Tone comes last.

- **Contract:** loose text for the user, strict tool calls for actions.
- **Fails when:** it follows the user out of scope, forgets an early detail, or says "done" when nothing was saved.
- **Grade:** whole conversations, not single replies. Did the booking exist at the end?

The System Prompts and Templates topic has a complete example.

## Code examples

### One function per task

Keep each prompt behind a typed function. This one uses the Gemini SDK:

```python
from typing import Literal
from google import genai
from pydantic import BaseModel, ValidationError

class Sorted(BaseModel):
    label: Literal["booking", "status", "price", "complaint", "other"]

PROMPT = """You sort incoming messages for a phone repair shop.
(the definitions from Task 1 go here)
<message>
{message}
</message>"""

client = genai.Client()

def classify(message: str) -> str:
    reply = client.interactions.create(
        model="gemini-helium",
        input=PROMPT.replace("{message}", message),
        response_format={"type": "text", "mime_type": "application/json",
                         "schema": Sorted.model_json_schema()},
    )
    try:
        return Sorted.model_validate_json(reply.output_text or "").label
    except ValidationError:
        return "other"          # a person will read it

print(classify("My screen is still black after your repair!"))
```

`replace` is used instead of `str.format`, because other braces in the prompt, such as a JSON example, would break `format`. The `except` branch matters too: your code decides what happens when the answer is unusable.

With OpenAI you would use `responses.parse(text_format=...)`, and with Claude `messages.parse(output_format=...)`. The prompt text stays the same, but test it again: the same words can behave differently.

### Long documents: map-reduce

A long text can be too big, or simply too crowded for a good summary. **Map-reduce** cuts it into parts, summarises each part (map), then combines the small summaries (reduce).

```mermaid
flowchart TD
  A["Long document"] --> B["Split at headings"]
  B --> C["Summarise part 1"]
  B --> D["Summarise part 2"]
  B --> E["Summarise part 3"]
  C --> F["Combine and remove repeats"]
  D --> F
  E --> F
```

First, group paragraphs into parts without cutting one in the middle:

```python
def split(text: str, limit: int) -> list[str]:
    parts, current = [], ""
    for paragraph in text.split("\n\n"):
        if current and len(current) + len(paragraph) > limit:
            parts.append(current)
            current = ""
        current = f"{current}\n\n{paragraph}".strip()
    return parts + [current] if current else parts
```

Then run the parts at the same time, with a limit, and combine the results in order. The model call is a parameter, so the test can use a fake that keeps only lines with "Decision".

```python
import asyncio

async def summarise_long(text, call, limit=120, at_once=5):
    gate = asyncio.Semaphore(at_once)
    parts = split(text, limit)

    async def one(number: int, part: str) -> str:
        async with gate:
            return await call(f"Part {number} of {len(parts)}. List the "
                              f"decisions and open questions only.\n\n{part}")

    notes = await asyncio.gather(*(one(i, p) for i, p in enumerate(parts, 1)))
    joined = "\n".join(n for n in notes if n)
    if len(parts) <= 1:
        return joined
    return await call("Combine these notes. Remove repeats. If two notes "
                      f"disagree, keep both and say so.\n\n{joined}")

async def fake_call(prompt: str) -> str:
    lines = [x for x in prompt.splitlines() if x.startswith("Decision")]
    return "\n".join(dict.fromkeys(lines))

minutes = "\n\n".join([
    "Decision: the library opens on Sundays from May.",
    "There was a long talk about chairs. " * 3,
    "Decision: the library opens on Sundays from May.",
    "Decision: late fees end in June.",
])
print(len(split(minutes, 120)))
print(asyncio.run(summarise_long(minutes, fake_call)))
```

```text
3
Decision: the library opens on Sundays from May.
Decision: late fees end in June.
```

Map-reduce is weak when the parts depend on each other. "This was cancelled later" in part 9 changes part 2, and the worker on part 2 can't know. Then **refine** can be better: go through the parts in order and update one running summary. It is slower, because nothing runs in parallel. If the text fits comfortably in the window, try one single call first and compare.

### Checks that need no model

Many failures in open tasks are visible to plain code. These checks cost nothing and run on every answer in production.

```python
import re
from collections import Counter

PLACEHOLDER = r"\{\w+\}|%(?:\d+\$)?[\d.]*l*[sdf@]"    # {name}, %d, %1$s, %.2f

def new_numbers(source: str, output: str) -> set[str]:
    find = lambda text: set(re.findall(r"\d+(?:[.,:]\d+)*", text))
    return find(output) - find(source)

def placeholders_ok(source: str, output: str) -> bool:
    find = lambda text: Counter(re.findall(PLACEHOLDER, text))
    return find(source) == find(output)

call = "Repair is 120 EUR. Maybe ready on 14 March, we will confirm."
print(new_numbers(call, "Costs 120 EUR, ready on 15 March."))
print(placeholders_ok("Hi {name}, %d parcels", "Hola {nombre}, %d paquetes"))
```

```text
{'15'}
False
```

The first check found an invented date. The second found a translated placeholder, which could crash the app or show `{nombre}` to a customer. Note what the first check **can't** see: "Maybe ready on 14 March" can become "Ready on 14 March", and all numbers still match. That needs a person or a judge model.

## Pitfalls and interview traps

> [!TRAP]
> **"Summarise this" without a reader.** The model picks what seems important in general. A lawyer, a nurse and a technician need three different summaries of the same page.

> [!TRAP]
> **One prompt that classifies, extracts, summarises and answers.** Each rule makes the others weaker, and you can't tell which part failed. Two small calls are often cheaper to maintain than one clever one.

> [!TRAP]
> **No way out.** Without "other", `null` or "not in the text", the model must invent something to obey you. Most invented values in extraction are caused by the contract.

> [!TRAP]
> **Asking for an exact word count.** Models see tokens, not words, and count badly. Ask for "at most three sentences", check the length in code, and cut or retry.

> [!TRAP]
> **Testing Q&A only with questions that have an answer.** The dangerous case is the missing answer. Make about a quarter of the test questions unanswerable.

## Interview questions

### Q1. How do you write a good classification prompt?

I start with the definitions, not with the wording. For each label I write one sentence that says when it applies, and for labels that people mix up, I write the difference. I add an "other" label and a rule for messages that fit two labels.

Then I say what the label is used for, put the message in tags, and restrict the output to an enum with structured output. I add a few examples only for the difficult borders, not for the obvious cases.

Before all that I ask two people to label 50 messages. If they disagree on many, the prompt can't fix it: the labels are unclear, and I go back to the business to agree on them.

### Q2. Extraction or summarising: what is the difference in practice?

Extraction copies facts into fields that my code will use. There is one right answer for each field, so I can grade it automatically, and null is a good answer when the value is missing.

A summary chooses and rewords. There are many good summaries, so I grade it with a list of must-have facts and a check that nothing was added.

The mistake is using a summary where extraction is needed. If the system must know the delivery date, I don't want it inside a nice paragraph. I often do both in one feature: fields for the database, and a short text for the person. I may use two calls, so that each can be tested alone.

### Q3. How would you summarise a 300 page document?

First I'd ask who reads it and what they decide with it. Then I'd check whether it fits in the window. If it does, I'd try one call as a baseline, because it sees everything at once.

If it doesn't fit, or details from the middle get lost, I'd use map-reduce: split at chapters, take notes from each part in parallel, then combine. The map step should collect facts for the final purpose, not write nice prose. I keep page numbers in the notes, so that every statement in the result can be traced.

The risk is information that crosses parts. For a story-like text I'd use a running summary instead. I'd compare the options on five documents with a list of facts that must appear.

### Q4. How do you stop a summary from adding things?

I can lower the risk but not remove it. In the prompt I say "only what is in the text", I ask for "not discussed" when something is missing, and I ask it to keep uncertain words such as "maybe". I also avoid asking for things the source doesn't have: if I demand a "root cause" for every call, I will get an invented one.

Then I check. Numbers, dates and names in the output must exist in the source, and that is plain code. For the rest, a judge model or a person looks at each statement and asks whether the source supports it, on a sample. In a clinic or a legal setting, a person confirms every summary, and the screen links each line to its source.

### Q5. What is wrong with this prompt?

```text
You are a world-class expert. Read the customer email and tell me the
category, the order number, and a summary, and also write a polite reply.
Be accurate. Respond in JSON.
Email: {email}
```

It has four jobs in one call, and no definition for any of them. "Category" has no list, so I'd get a new category every day. There is no rule for a missing order number, so one may be invented. The summary has no reader and no length. "Be accurate" and "world-class expert" give no information.

The email is not separated from the instructions, and JSON is only asked for, not enforced.

I'd make one structured call for category and order number, with an enum and a nullable field. The order number is checked in the database. Then a second call writes the reply, using the real order status. Now the reply is based on facts, and I can grade each step.

### Q6. How do you keep a consistent tone of voice?

Adjectives alone don't work well: "friendly" is different for each reader. I describe the voice with rules that can be checked, such as short sentences, no exclamation marks, first name only. Then I add two or three real texts that the company likes.

The important limit is on meaning. The rewrite must keep every fact and condition and must not add promises. "We will look into it" must not become "We will fix it today".

To measure it, I show people pairs of texts and ask which one fits the brand better. People agree more often on a comparison than on a score from 1 to 10. Dates and amounts are compared in code.

### Q7. How would you use a model to translate a mobile app?

I'd send strings with context, not alone: the key, the screen, whether it is a button or a title, and the maximum length. "Open" on a shop page and "Open" on a file button are different words in many languages.

The prompt has a glossary, the form of address and the list of names that stay. I send related strings together, so the terms are consistent. Then code checks placeholders, plural forms and length, and failures go back once with the error message.

I'd do it in the build process, not at run time: the result is reviewed, versioned and free to serve. Only user content is translated live. A native speaker reviews important screens, above all payment, legal and medical texts.

> [!SENIOR]
> Asking "does this need to run live at all?" is a strong signal. A task done once at build time can use a larger model and a human review, and it adds no latency, no running cost and no new failure for users.

### Q8. How do you grade tasks that have no single right answer?

I split "good" into smaller questions that can be answered with yes or no. For a call summary: is the problem stated, are the promises included, is every statement supported, is it under 80 words? Some of these are code. The others can be answered by a person, or by a model used as a judge.

I don't trust the judge at once. I compare its answers with a person's answers on about 100 examples, and fix the judge's instructions where they differ.

What I avoid is one general score such as "quality 7.8". It moves, and nobody knows why. With separate checks I can say "support went from 90 to 96%, but promises are missing more often", and the team can decide.

### Q9. One big prompt or several calls: how do you decide?

I start with one call per job, and combine only when there is a reason. Separate calls are easier to test, can use different models, and one failure doesn't damage the rest. They also cost more input tokens and more time when they run one after another.

I combine when the parts share a long input and are simple, for example five fields and a category from the same letter. Sending a 10 page letter twice is a waste.

I split when the second step needs data from outside, as in a reply that needs the real order status, or when one job is hard and the other is easy. If one call does two jobs, I still grade them separately, so I notice when one gets worse.

### Q10. A client wants to summarise doctor-patient talks. What do you raise before building?

First the risk: a wrong dose or a lost "no" can hurt somebody. So this is a draft for the doctor, who edits and signs it. It is never written directly to the record as final.

Then the data. Health information has strict rules, so I need to know where it is processed, how long the provider keeps it, which contract covers it, and whether patients agreed. Specialist advice is needed there, not only mine.

Then quality. I'd ask for 30 real, anonymised conversations with summaries that doctors approve. I'd measure two things separately: statements without support, and important facts missing. I'd also track how much doctors change. If they rewrite half of it, the feature saves nothing.

> [!SENIOR]
> Offer a smaller first step. For example: extract only medicines and next appointments with a quote from the talk beside each one. It is easier to check, useful alone, and it shows the client what quality means before the big promise.

### Q11. When would you not use a language model for these tasks?

When something simpler is good enough. An order number with a fixed format is a regular expression. Two hundred fixed app strings need a translator once. Classifying a million short messages a day with stable labels and enough labelled data is a good job for a small trained classifier, which is fast and almost free to run.

I also avoid it when a mistake is expensive and can't be checked, such as deciding on a claim without a person.

A good use of the model is at the start: it handles the task from day one, and people correct its output. After some months, those corrections are training data for something smaller. I'd compare cost, speed and accuracy on the same test set and then decide.

### Q12. A summary feature gets a "too long" complaint and a "missing details" complaint in the same week. What do you do?

I don't change the prompt yet. These may be two groups of readers. I look at the reported examples and ask who wrote each complaint and what they were trying to do. A manager who scans 40 calls and a technician who continues one call need different things.

If that is the case, I make two contracts: one line for the list, and a structured version for the detail page. The user interface decides, not a compromise prompt.

If it is one group, I look for the pattern: maybe short calls get long summaries because the template forces all sections. Then "skip empty sections" fixes both. I add the reported cases to the test set first, so that fixing one complaint doesn't bring back the other.

## Problem solving

### Problem 1: Absence messages at a school

Parents write messages such as "Hi, Emma won't come today, she has a fever, back on Monday I think". The office types them into a system by hand. Write the prompt and the contract. Say what your code checks.

#### Solution

```text
The school office records absences from parents' messages.
The message was sent on {sent_date} ({weekday}).

- kind: "absence", "late", "early_leave", or "other" if it is about
  something else or not clear.
- child: the name as written, or null.
- first_day, last_day: dates as YYYY-MM-DD. Use the sent date to
  understand "today" and "Monday". last_day is the last day away,
  not the day of return. null if not stated.
- last_day_certain: false for words like "I think" or "maybe".
- reason_group: "illness", "family", "appointment", "other", "not_given".
  Do not copy medical details.

<message>
{message}
</message>
```

For the example, a good answer is: absence, Emma, `last_day_certain: false`, illness. If today is a Thursday, `last_day` is Friday or Sunday, depending on what the office wants. That is a question for the client, not for the model.

What the code checks:

- `child` matches exactly one child of the parent who sent the message. The parent comes from the phone number or login, never from the text.
- `first_day` is not after `last_day`, and both are near the sent date.
- Any `other`, `null` child or uncertain date goes to a person, with the original message beside it.

Two details show experience: the date of the message is in the prompt, since the model doesn't know today's date, and the medical detail is left out on purpose, because the office doesn't need it.

### Problem 2: One call or map-reduce?

A company report has 300,000 tokens. Suppose input costs $1 and output $5 per million tokens. Compare one call (1,000 tokens of output) with map-reduce: 30 parts, 300 tokens of instructions per call, 400 tokens of notes per part, and the same final output. The model writes 50 tokens per second.

#### Solution

```python
IN, OUT, SPEED = 1 / 1e6, 5 / 1e6, 50
doc, parts, rules, note, final = 300_000, 30, 300, 400, 1_000

one = (doc + rules) * IN + final * OUT
map_in, map_out = doc + parts * rules, parts * note
reduce_in = map_out + rules
split = (map_in + reduce_in) * IN + (map_out + final) * OUT

print(f"one call   ${one:.3f}  writing time {final / SPEED:.0f} s")
print(f"map-reduce ${split:.3f}  writing time {(note + final) / SPEED:.0f} s")
```

```text
one call   $0.305  writing time 20 s
map-reduce $0.386  writing time 28 s
```

The time assumes that all 30 parts run at once, and it ignores the time to read the input. So map-reduce costs about a quarter more here, and it is not faster at writing. The reason to choose it is quality on long input, or a document that doesn't fit.

There are three more points for the interview. A cheaper model can do the map step, which may turn the cost around. The notes can be stored, so a changed chapter needs one new map call and one reduce call. And if the report will be asked about many times, search over its parts may be a better design than any summary.

## Recap

- Seven tasks cover most features: classify, extract, summarise, rewrite, translate, answer, chat.
- For each one, decide the prompt, the output contract, the likely failures and the grading together.
- Closed tasks need clear definitions and an "other". Open tasks need "keep this, add nothing".
- Always give a way out: `null`, "other", "not in the text".
- A summary needs a reader, a purpose and a list of facts that must survive.
- For long text, try one call first, then map-reduce for independent parts or refine for connected ones.
- Check numbers, placeholders, length and labels in plain code on every answer.
- Split jobs that fail for different reasons, and grade each one alone.
- Ask whether the task must run live, and whether it needs a language model at all.
