---
title: Structured Output with Pydantic
summary: "How to get typed data from a model: JSON mode versus schema-constrained output, the parse helpers of three SDKs, refusals, cut-off answers, and why valid data can still be wrong."
level: core
tags: [ai, structured-output, pydantic, json, validation]
checked: 2026-12-23
---

## Overview

A customer says that nobody signed for her parcel. The delivery company's database says that somebody did. The driver's note was: "Box for number 12 a bit crushed, lady took it, around 3 I think." A language model had turned it into this:

```json
{
  "parcel": "P-12",
  "condition": "damaged",
  "signed": true,
  "delivered_on": "2027-01-19"
}
```

Every field has the right name and the right type, so the program saved it. But the note mentions no signature and no date. Both fields were required, with no way to say "not stated", so the model had to write something, and it wrote something likely.

A language model normally answers with free text. A person understands the driver's note, a database doesn't. **Structured output** gives the model a form to fill in, so that your code receives named fields with known types.

The form is described by a **JSON Schema**: a standard way to say "an object with a text field `parcel`, a field `condition` that is one of a few fixed words, and so on". In Python you rarely write it by hand. You write a **Pydantic** model, and the library produces the schema and later checks the answer. Pydantic itself is covered in the Python track.

This is the bridge between AI and normal software. Without it, every feature ends in fragile text parsing. Interviewers ask about it for a second reason: many people believe that once the output matches the schema, it is correct. What you do about the difference is the interesting part.

## How it works under the hood

### Three levels of strictness

| Level | What you do | What you can rely on |
| --- | --- | --- |
| Ask in words | "Reply only with JSON" | Nothing. Often fine, sometimes has extra text |
| JSON mode | Switch on a setting | Valid JSON, but any fields |
| Schema-constrained | Send the schema with the request | Your fields and types, if the answer finishes normally |

Use the third level when the provider has it. OpenAI, Claude and Gemini all do. JSON mode is an older step. You still meet it in existing code and in some open models.

### How constrained decoding works

A model writes one **token** (a piece of a word) at a time. At each step it gives every possible next token a score, and one is picked. **Constrained decoding** adds a filter before the pick:

1. The provider turns your schema into a set of rules, similar to a state machine: "after `{` comes the name of the first field, then a colon, then..."
2. At each step, the rules say which tokens are allowed here.
3. All others get a probability of zero. The model picks from the rest.

This small example shows one step, with whole words as tokens to keep it short. The model is about to write the value of `condition`:

```python
import math

scores = {'"intact"': 1.0, '"damaged"': 2.5, '"crushed"': 3.0, "The": 3.5}
allowed = {'"intact"', '"damaged"', '"missing"'}     # from the schema

def probabilities(scores: dict[str, float]) -> dict[str, float]:
    total = sum(math.exp(s) for s in scores.values())
    return {t: round(math.exp(s) / total, 2) for t, s in scores.items()}

print(probabilities(scores))
print(probabilities({t: s for t, s in scores.items() if t in allowed}))
```

```text
{'"intact"': 0.04, '"damaged"': 0.18, '"crushed"': 0.29, 'The': 0.49}
{'"intact"': 0.18, '"damaged"': 0.82}
```

Without the filter, the model would probably start a sentence with "The", or write "crushed", which is not in your list. With the filter, only listed words can appear.

Now look at what the filter does **not** do. It doesn't make the model smarter. If the text says nothing about the condition, the model still has to pick one of the allowed words. The schema controls the **shape**. The model still supplies the **content**.

Two practical results:

- The first request with a new schema is slower, because the rules must be prepared. After that they are cached for some time. Don't generate a slightly different schema for each request.
- The filter works on the final answer. A reasoning model can still think freely before it, so a strict format costs less quality than people fear.

### Three layers of "correct"

```mermaid
flowchart TD
  A["Model output"] --> B{"Shape: right fields and types?"}
  B -->|no| X["Retry or fail"]
  B -->|yes| C{"Rules: possible values?"}
  C -->|no| Y["Retry with the error"]
  C -->|yes| D{"Truth: does it match the source?"}
  D -->|unsure| Z["Person checks"]
  D -->|yes| E["Save"]
```

1. **Shape.** The schema handles this.
2. **Rules.** "Delivery can't be in the future", "the parcel exists in our database". Your Pydantic validators and your code handle this.
3. **Truth.** The note says parcel 12 and the model wrote 21. Both are valid parcels. No schema can see it. You need comparison with the source, sampling, or a person.

### When the answer is not a normal answer

Even with a schema, a call can end in four ways:

| Ending | What happened | What to do |
| --- | --- | --- |
| Finished | Normal case | Validate, then use |
| Cut off | Output limit reached, JSON is incomplete | Raise the limit once, or make the task smaller |
| Refused | The model declined for safety reasons | Don't retry in a loop. Show a message or hand over |
| Schema not met | Some current Claude models report `schema_enforcement_failed` | Discard. Retry once, then check prompt and schema |

Hidden thinking uses the same output limit on many models. So an answer can be cut off, or be completely empty, although your JSON is short.

> [!NOTE]
> **Coming from mobile or backend:** the Pydantic model is your `Codable` struct, `json_serializable` class or kotlinx `@Serializable` class. One thing is new. With a normal API, a decoding error means that somebody broke the contract. Here the server is a model that fills in the contract by itself, so a value can decode perfectly and still be invented. Decoding is the start of the checks, not the end.

## Code examples

### The model

```python
from datetime import date
from typing import Literal
from pydantic import BaseModel, Field, field_validator

TODAY = date(2027, 1, 20)          # fixed here, so that the example is stable

class DeliveryNote(BaseModel):
    parcel: str = Field(description="Parcel number as written, e.g. P-1042")
    condition: Literal["intact", "damaged", "missing", "not_stated"]
    signed: bool | None = Field(description="null if the note does not say")
    delivered_on: date | None = Field(description="null if there is no date")

    @field_validator("delivered_on")
    @classmethod
    def not_in_future(cls, value: date | None) -> date | None:
        if value and value > TODAY:
            raise ValueError(f"{value} is after today ({TODAY})")
        return value

note = DeliveryNote.model_validate_json(
    '{"parcel": "P-12", "condition": "damaged", "signed": true,'
    ' "delivered_on": "2027-01-19"}')
print(note.condition, note.delivered_on.strftime("%A"))   # -> damaged Tuesday
```

The descriptions are part of the prompt: the model reads them. The validator is **not** sent to the model. It runs only in your code. The next topic, Designing Schemas for Models, is about choosing good fields.

### The same call in three SDKs

OpenAI, with the Responses API:

```python
from typing import Literal
from openai import OpenAI
from pydantic import BaseModel

class DeliveryNote(BaseModel):
    parcel: str
    condition: Literal["intact", "damaged", "missing", "not_stated"]

response = OpenAI().responses.parse(
    model="gpt-6-luna",
    instructions="Extract the delivery note. Do not guess.",
    input="Box for P-12 was crushed, lady signed anyway.",
    text_format=DeliveryNote,
)
print(response.output_parsed)      # a DeliveryNote, or None
```

Claude. The output limit `max_tokens` is required:

```python
import anthropic
from pydantic import BaseModel

class DeliveryNote(BaseModel):
    parcel: str
    damaged: bool

message = anthropic.Anthropic().messages.parse(
    model="claude-haiku-5-5",
    max_tokens=2_000,
    system="Extract the delivery note. Do not guess.",
    messages=[{"role": "user", "content": "Box for P-12 was crushed."}],
    output_format=DeliveryNote,
)
print(message.stop_reason, message.parsed_output)
```

Gemini. The Interactions API returns text, and you parse it:

```python
from google import genai
from pydantic import BaseModel

class DeliveryNote(BaseModel):
    parcel: str
    damaged: bool

client = genai.Client()
reply = client.interactions.create(
    model="gemini-helium",
    system_instruction="Extract the delivery note. Do not guess.",
    input="Box for P-12 was crushed.",
    response_format={"type": "text", "mime_type": "application/json",
                     "schema": DeliveryNote.model_json_schema()},
)
print(DeliveryNote.model_validate_json(reply.output_text))
```

What differs (December 2026):

| | Result | Rules such as minimum or maximum length |
| --- | --- | --- |
| OpenAI | `output_parsed` | The SDK leaves them in the schema it sends |
| Claude | `parsed_output` | The SDK moves them into the description, and checks them afterwards |
| Gemini | Text you parse. In `generate_content`: `.parsed` | Number and list limits work. Text length is ignored |

So never assume that a limit was enforced on the provider's side. Validate every answer with Pydantic again.

### Handle every ending

The parse helpers are short, but they fail in different ways. With OpenAI, a refusal gives `output_parsed = None`. A cut-off answer raises Pydantic's `ValidationError`, because the helper tries to parse half a JSON. A broken rule raises the same error type. With Claude, a refusal that contains a sentence of text also ends in that error, because a sentence isn't JSON. You can tell a broken rule from broken JSON:

```python
from pydantic import ValidationError

def why(raw: str) -> str:
    try:
        DeliveryNote.model_validate_json(raw)
        return "ok"
    except ValidationError as error:
        first = error.errors()[0]
        if first["type"] == "json_invalid":
            return "not complete JSON"
        return f"{first['loc'][0]}: {first['msg']}"

good = note.model_dump_json()
print(why(good[:40]))
print(why(good.replace("2027-01-19", "2027-02-19")))
print(why(good.replace('"damaged"', '"crushed"')))
```

```text
not complete JSON
delivered_on: Value error, 2027-02-19 is after today (2027-01-20)
condition: Input should be 'intact', 'damaged', 'missing' or 'not_stated'
```

In a real call, also read the status: `response.status == "incomplete"` for OpenAI, `stop_reason == "max_tokens"` for Claude. If you need it even when parsing fails, call the plain `create` method with the schema and parse the text yourself.

### Retry with the validation error

If a rule is broken, the error message is useful feedback. Send it back once. The model call is a parameter here, so a scripted fake can play the model:

```python
def ask_typed(ask, prompt: str, attempts: int = 2) -> DeliveryNote:
    messages = [{"role": "user", "content": prompt}]
    for attempt in range(1, attempts + 1):
        raw = ask(messages)
        try:
            return DeliveryNote.model_validate_json(raw)
        except ValidationError as error:
            if attempt == attempts:
                raise
            problems = "\n".join(
                f"- {'.'.join(map(str, e['loc'])) or 'answer'}: {e['msg']}"
                for e in error.errors())
            messages += [
                {"role": "assistant", "content": raw},
                {"role": "user", "content": f"Not valid:\n{problems}\n"
                 "Correct it from the note. Do not invent values."},
            ]

replies = iter([good.replace("2027-01-19", "2027-10-01"), good])
seen: list[list[dict]] = []

def fake_model(messages):
    seen.append(list(messages))
    return next(replies)

print(ask_typed(fake_model, "Note: P-12 crushed, 19 Jan").delivered_on)
print(seen[1][-1]["content"].splitlines()[1])
```

```text
2027-01-19
- delivered_on: Value error, 2027-10-01 is after today (2027-01-20)
```

Two rules keep this safe. Limit the attempts: one retry fixes most accidents, and a third try with the same information rarely helps. And never retry when the **value is missing in the source**. The model can only make the error go away by inventing something.

## Pitfalls and interview traps

> [!TRAP]
> **"It matches the schema, so it is correct."** The schema guarantees the shape. A wrong parcel number is still a perfectly valid string.

> [!TRAP]
> **A required field for something that may be missing.** The model must write something, so it writes something likely. Allow `null` or "not_stated".

> [!TRAP]
> **Finding JSON in text with a regular expression.** Searching for the first `{` breaks on nested objects, on code blocks and on a friendly sentence with braces. Use the provider's structured output.

> [!TRAP]
> **Ignoring the stop reason.** A cut-off list can look complete if your parser repairs broken JSON: 40 of 60 invoice lines, no error, wrong total.

> [!TRAP]
> **Validators that call the database.** A Pydantic validator should be fast and pure. "Does this parcel exist?" is a check in your service after parsing, where you can handle it properly.

## Interview questions

### Q1. What is structured output, and why use it?

It means that the model's answer follows a schema I define, so my code receives fields with types instead of free text. I send a JSON Schema, normally produced from a Pydantic model, and the provider makes sure that the answer has that shape.

I use it whenever code reads the answer: extraction, classification, routing, or filling a form. It removes a whole class of bugs, such as extra text around JSON, missing brackets, or a new label each day.

For text that a person reads, I don't need it. Then a schema can even hurt, because streaming a long text inside a JSON field is more work for the client. And I always say that it guarantees the shape only. Whether the values are right is a separate check.

### Q2. What is the difference between JSON mode and schema-constrained output?

JSON mode promises that the text is valid JSON. It says nothing about the fields. I can get `{"result": {...}}` today and `{"data": {...}}` tomorrow, so I must describe the format in the prompt and check everything.

With schema-constrained output I send the schema, and the provider blocks tokens that don't fit it. Field names, types and enum values are enforced while the model writes. If the answer finishes normally, it matches.

I use the schema version in new code. JSON mode is something I meet in older code, or with an open model on a server that supports nothing better. In both cases I validate with Pydantic at the border, since cut-off answers and refusals exist in each of them.

### Q3. How does constrained decoding work?

The model produces one token at a time from a list of probabilities. The provider turns the schema into rules that know, at each position, which tokens may come next. Tokens that would break the schema get probability zero, and the model chooses among the rest.

So it isn't "generate, check, try again". An invalid field name simply can't be written. That is why it is reliable, and why the first call with a new schema is a bit slower: the rules are prepared and then cached.

The side effect is important. The model must always choose something allowed. If my enum has no "unknown", it will pick a wrong value with full confidence. The better the enforcement, the more carefully I must design the schema.

### Q4. What can go wrong even with a schema?

First, the answer may not finish: it hits the output limit and the JSON is cut. Second, the model may refuse, and then there is no object at all. Third, network and rate limit errors, as with any call.

Then the quiet ones. A value can be invented because the field was required and the source had nothing. Two values can be swapped. A number can be read wrongly from a photo. All of these are valid.

So in code I check the status first, parse second, apply business rules third. For fields that matter, I ask for the exact quote from the source and check in code that the quote really exists there. In production I measure accuracy per field on a sample.

### Q5. What is wrong with this code?

```python
def get_note(text: str) -> DeliveryNote:
    while True:
        r = client.responses.create(
            model="gpt-6-luna",
            input=f"Return JSON for: {text}. Never leave a field empty.",
        )
        try:
            return DeliveryNote(**json.loads(r.output_text))
        except Exception:
            continue
```

It asks for JSON in words only, although the API supports a schema. "Never leave a field empty" tells the model to invent values.

`while True` with `except Exception` is an endless and expensive loop. If the model refuses, the text is always unusable, and the code sends the same request forever, without telling the model what was wrong. It also hides my own bugs, such as a typing error in the code.

I'd use `responses.parse` with the Pydantic model, allow null, check the status and the refusal, and retry at most once with the validation error. After that I raise a clear error or send the note to a person. And I'd count how often that happens.

### Q6. When do you retry, and when not?

I retry when a second try can succeed. A validation error on a rule, such as a date in the future, is a good case: I send the error back once. A cut-off answer can be retried with a higher limit.

I don't retry when the information isn't there. If the parcel number is missing in the note, a retry only pressures the model to invent one. I also don't retry a refusal in a loop.

Technical errors like 429 or 503 are a different layer. The SDK already retries those, so I don't add another loop around it.

I always log the first failure, even when the retry works. If 10% of requests need a second try, I pay more and wait longer, and it usually means that a description in the schema is unclear.

### Q7. Structured output or tool calling: which one?

They use the same technique. In both cases the model fills in a schema. The meaning differs.

Structured output is for "the answer itself has this shape". One call, one object, finished. Tool calling is for "the model may ask my code to do something". It can choose between tools, call several, or call none, and then it continues with the result.

In older code you see a fake tool, `save_result`, used only to get JSON. That was a workaround. It also breaks on some current large Claude models, because they don't accept a forced tool choice. For extraction and classification I use structured output. When the model must look something up first, I use tools, and I can still ask for a structured final answer.

### Q8. Does a strict format make answers worse?

It can, if the format leaves no room to think. A schema with only `{"approved": bool}` forces a model without reasoning to decide in the first token. For a difficult decision that is bad.

There are two fixes. With a reasoning model, the thinking happens before the constrained answer, so the effect is small. With a small model, or low effort, I put a short field for evidence before the decision, so the model writes down the facts first.

I'd measure it and not argue about it: the same test cases, free text graded by hand against the structured version. In extraction I normally see no reason to avoid a schema. In creative writing I don't use one at all.

### Q9. How do you keep the schema and the code in step?

One Pydantic model is the source. The schema is generated from it, the answer is parsed into it, and the rest of the code uses it. I never copy a schema by hand into the prompt. That creates two versions, and Google's documentation says that repeating it can lower quality on Gemini.

I keep this model separate from my database model and from the public API model. The model's schema changes when I tune the prompt, and it has fields such as `evidence` that nobody else needs. A small function converts one into the other.

I also save a version number with each stored result, and I have a test that compares the generated schema with a saved copy. Then a library update that changes the schema shows up in review.

### Q10. A photo of a paper form gives valid data, but 8% of the amounts are wrong. What do you do?

The schema has done its job, so this is about truth. I take the wrong cases and group them. Maybe most are one problem: a comma read as a dot, handwriting, or the wrong line picked from a table.

Then I add checks that use the structure of the data. Line amounts must add up to the total. Tax must match a known rate. An amount far outside the customer's usual range is marked. These checks catch many errors without a model.

For the rest I add review: any form that fails a check goes to a person, who sees the photo beside the value. I also test a better image, or a larger model only for the difficult ones.

And I report two numbers: errors that were caught, and errors that reached the database. The second is the one the business pays for.

> [!SENIOR]
> Separate "error rate of the model" from "error rate after checks". A model with 8% wrong amounts can be fine if the sum check catches almost all of them, and a model with 2% can be a disaster if nothing does.

### Q11. How would you support several providers behind one interface?

I'd define one function in my own words, for example `extract(prompt, Model) -> Result[Model]`, with adapters for each SDK. The result has a clear ending: value, refused, cut off, or invalid. My business code sees only that.

The adapters hide real differences: the name of the parse method, how a refusal looks, and which schema features work. For example, dictionary fields come back empty from Claude's helper, and Gemini ignores text length limits. So I keep the shared schemas simple, and I validate with Pydantic in one place, after the adapter.

I'd also run the same small test set on each provider. The interface makes a switch possible. Only the test shows if it is acceptable.

### Q12. Your extraction service must be right "100% of the time", says the client. What do you answer?

I say that no system does this, and neither do people who type forms by hand. Then I make the question useful: which fields are critical, and what does an error cost?

For critical fields I offer a design where errors are caught before they do harm. The value must match a quote in the document, it must pass a check against the database, and anything uncertain goes to a person. So the promise is not "the model is always right". It is "wrong amounts are not paid without a check".

I propose to measure on 200 of their real documents, and to report per field: right, wrong, and sent to a person. We agree on limits for each. Then the client can compare it with today's manual process, which usually has an error rate nobody has measured.

> [!SENIOR]
> Move the talk from accuracy to consequences: what is the worst single wrong value, who would notice, and when? The answer decides where the human check goes and how much the project costs.

## Problem solving

### Problem 1: A typed call with clear endings

Write a wrapper for any Pydantic model that never raises for expected problems. It returns the value, or one of: refused, cut off, invalid. It retries once, but only when that can help. Test it without a real model.

#### Solution

First the types. `Reply` is what every provider adapter must return, and `Outcome` is what the business code sees:

```python
from dataclasses import dataclass
from typing import Callable, Literal
from pydantic import BaseModel, ValidationError

@dataclass
class Reply:
    text: str
    ending: Literal["done", "cut_off", "refused"]

@dataclass
class Outcome[T]:
    value: T | None
    problem: Literal["refused", "cut_off", "invalid"] | None = None
    calls: int = 1

Ask = Callable[[str, int], Reply]          # (prompt, output limit) -> Reply
```

Then the logic. Each ending has its own reaction:

```python
def typed_call[T: BaseModel](ask: Ask, prompt: str, model: type[T],
                             limit: int = 1_000) -> Outcome[T]:
    problem = "invalid"
    for call in (1, 2):
        reply = ask(prompt, limit)
        if reply.ending == "refused":
            return Outcome(None, "refused", call)      # a retry won't help
        if reply.ending == "cut_off":
            problem, limit = "cut_off", limit * 2      # more room, once
            continue
        try:
            return Outcome(model.model_validate_json(reply.text), None, call)
        except ValidationError as error:
            problem = "invalid"
            first = error.errors()[0]
            prompt += f"\n\nLast answer not valid: {first['loc']} {first['msg']}"
    return Outcome(None, problem, 2)
```

The tests use scripted replies, one list per case:

```python
class Bin(BaseModel):
    shelf: int

def scripted(*replies):
    items = iter(replies)
    return lambda prompt, limit: next(items)

done = Reply('{"shelf": 4}', "done")
for name, ask in {
    "good": scripted(done),
    "refused": scripted(Reply("", "refused")),
    "cut off, then good": scripted(Reply('{"she', "cut_off"), done),
    "invalid twice": scripted(Reply("{}", "done"), Reply("{}", "done")),
}.items():
    out = typed_call(ask, "Where is it?", Bin)
    print(f"{name}: {out.value} {out.problem} after {out.calls}")
```

```text
good: shelf=4 None after 1
refused: None refused after 1
cut off, then good: shelf=4 None after 2
invalid twice: None invalid after 2
```

Points to say out loud: the caller must handle `problem`, so nobody forgets it. Network errors still raise, because they are a different layer. And `calls` goes into the logs, so you can see the hidden cost of retries.

### Problem 2: What do retries cost?

A clinic processes 50,000 letters a month. One call costs $0.002. 6% of first answers are invalid. A retry sends the first answer and the error too, so it costs 1.5 times as much, and it succeeds in 70% of cases. What is left goes to a person, 2 minutes each. What does the retry save?

#### Solution

```python
letters, price, invalid, fixed = 50_000, 0.002, 0.06, 0.70

first = letters * price
retries = letters * invalid
retry_cost = retries * price * 1.5
without, with_retry = retries, retries * (1 - fixed)

print(f"calls ${first:.0f} + retries ${retry_cost:.0f}")
print(f"to a person: {without:.0f} -> {with_retry:.0f} letters")
print(f"saved: {(without - with_retry) * 2 / 60:.0f} hours")
```

```text
calls $100 + retries $9
to a person: 3000 -> 900 letters
saved: 70 hours
```

Nine dollars save about 70 hours, so the retry is clearly worth it. But the 900 remaining letters still need 30 hours. The next step is to read some of the 3,000 failures. If half of them come from one unclear field, a better description saves more than a second retry ever could.

One warning belongs in the answer. This counts only answers that were **detected** as invalid. Wrong but valid values are not in these numbers at all, so they must be measured on a sample.

## Recap

- Structured output gives the model a form. Your code gets named fields with types.
- JSON mode promises valid JSON. Schema-constrained output promises your shape, if the answer finishes.
- Constrained decoding blocks tokens that break the schema. It does not make values true.
- Check in order: ending, shape, business rules, truth.
- Handle refusal and cut-off answers separately. Hidden thinking can use up the output limit.
- Retry once with the error message, never for information that isn't in the source.
- Providers treat limits such as length and range differently, so always validate again in your code.
- One Pydantic model is the source of the schema, kept apart from database and API models.
- Measure wrong values per field, and count which of them your checks catch.
