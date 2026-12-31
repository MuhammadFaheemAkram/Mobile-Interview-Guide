---
title: Designing Schemas for Models
summary: "How to design fields that a model fills in correctly: names and descriptions as prompts, unknown values, evidence, unions, ids, dates, money, provider limits and versioning."
level: advanced
tags: [ai, structured-output, schema, pydantic, data-quality]
checked: 2026-12-23
---

## Overview

Think of a paper form at a clinic. The field "Date" gets the date of birth from one patient, today's date from another and the date of the accident from a third. Nobody made an error. The form was unclear. "Date of accident (leave empty if you don't remember)" fixes it.

A model filling in a schema behaves like those patients. It sees field names, descriptions and allowed values, and it does its best with them. It can't ask you what you meant. So **a schema for a model is a prompt with types**, and schema design is prompt design.

This is different from designing an API for programs. A program puts the right value in a badly named field, because a developer read the documentation. A model has only the schema and the prompt.

Interviewers like to give you a messy text and ask for a schema. They watch for a few things: what happens when a value is missing, whether you separate "none" from "unknown", how you handle dates and money, and whether anyone can check the result later.

The previous topic, Structured Output with Pydantic, explains how the schema is enforced. This one is about what to put in it.

## How it works under the hood

### Everything in the schema is read by the model

| Weak | Better | Why |
| --- | --- | --- |
| `date` | `departure_date` | Says which date |
| `type: str` | `kind: Literal["flight", "bus"]` | No free words |
| `flag2` | `needs_visa_help` | A name with meaning |
| `amount` | `total_including_tax` | Removes a guess |
| `status` | `customer_decision` | Whose status? |

A **description** is for what the name can't say: the unit, the border case, what to do when it is missing. Keep it to one or two sentences. A description that repeats the name ("the departure date") only costs tokens.

### Field order is thinking order

Models write from left to right, and each value influences what follows. If `approved` comes first, the decision is made before any facts are written down. If the facts come first, the decision can use them.

So put fields in this order: **evidence, facts, judgement**. This matters most for small models and low effort. Reasoning models think before they write, so the effect is weaker there.

### Missing, empty, unknown, other

These are four different situations, and one `None` can't express them all.

| Situation | Example | How to model it |
| --- | --- | --- |
| Not mentioned | No word about children | `children: int \| None`, null |
| Stated as none | "We have no children" | `children: 0` |
| Mentioned but unclear | "Two or three of us" | null, plus a note in `unclear` |
| Outside your list | "By ship, please" | Enum value `other`, plus a text field |

Add only the distinctions that your code uses. If the travel agent asks the customer in the first and the third case, then one null is enough.

For enums, two escape values have different meanings. `other` says: "I understood it, and your list doesn't have it." `unknown` says: "I can't tell." Many `other` values mean that your list is incomplete. Many `unknown` values mean that the input is poor.

### Optional is not the same as null

In Pydantic, `note: str | None = None` means two things: it may be null, and it may be left out. Providers handle this differently. OpenAI's strict mode needs every field present, so its SDK makes it required and null is the only way to say "missing". Claude's helper leaves a field with a default out of the required list, so the model may skip it.

The clear choice for models is **required but nullable**: `note: str | None` without a default. Then the model has to decide about each field, and forgetting one is not possible.

### Flat or nested

Prefer flat. `customer.contact.address.city` gives four chances to misplace a value, and deep schemas are more likely to be rejected as too complex. Use nesting for two reasons only:

- **Lists of things**, such as the lines of an invoice.
- **Groups that are present or missing as a whole**, such as a return flight.

If a schema has more than about 20 fields, ask whether it is really two tasks. Two calls with 10 fields each are often more accurate, and easier to test. This is a rule of thumb: check it on your data.

### Two models, not one

```mermaid
flowchart TD
  A["Message"] --> B["LLM schema: text, evidence, unclear"]
  B --> C["Your code: parse, look up, check"]
  C --> D["Domain model: ids, Decimal, date"]
  D --> E["Database row"]
```

The schema for the model describes **what can be read in the text**. The domain model describes **what your business needs**. The customer id, the price from your list and the creation time are never fields for a model. Your code knows them.

> [!NOTE]
> **Coming from mobile or backend:** it is the DTO and domain model split you already use. The DTO matches the outside world, with strings and nullable fields. The mapper converts and checks. The outside world is now a model reading a text, so the DTO also carries evidence, and its field names are instructions.

## Code examples

### A travel request, designed for a model

```python
from typing import Literal
from pydantic import BaseModel, Field

class TripRequest(BaseModel):
    destination_quote: str | None = Field(
        description="Exact words from the message that name the destination.")
    city: str | None = Field(
        description="City in English. null if only a country or region is named.")
    departure_text: str | None = Field(
        description="Travel date as the customer wrote it, e.g. 'next Friday'.")
    travellers: int | None = Field(
        description="Number of people, including the writer if they travel. "
        "null if not stated or if a range is given.")
    transport_quote: str | None = Field(
        description="Their exact words about how to travel.")
    transport: Literal["flight", "train", "bus", "other", "not_stated"]
    unclear: list[str] = Field(
        description="Short questions an agent must ask. Empty if none.")
```

For the message "Hi! 2 or 3 of us want to go to Lisboa next Friday, no planes please", a good answer has `city: "Lisbon"`, `travellers: null`, `transport_quote: "no planes please"`, `transport: "not_stated"`, and questions about the number of people and about train or bus.

Look at the design decisions. There is no `customer_id`, because the code knows who wrote. The date stays as text, because the next example turns it into a date. And `unclear` gives the model a place for its doubts, so that it doesn't have to hide them.

### Look at what the model receives

Print the schema at least once. Surprises are common.

```python
schema = TripRequest.model_json_schema()
for name, field in schema["properties"].items():
    kind = field.get("type") or [o["type"] for o in field.get("anyOf", [])]
    print(f"{name}: {field.get('enum') or kind}")
print(len(schema["required"]), "of", len(schema["properties"]), "required")
```

```text
destination_quote: ['string', 'null']
city: ['string', 'null']
departure_text: ['string', 'null']
travellers: ['integer', 'null']
transport_quote: ['string', 'null']
transport: ['flight', 'train', 'bus', 'other', 'not_stated']
unclear: array
7 of 7 required
```

### Dates: the model reads, code calculates

Models are weak at calendar arithmetic, and they don't know today's date. Let the model copy the words, and give it the date of the message if it must convert something. For common phrases, plain code is exact:

```python
from datetime import date, timedelta

DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday",
        "saturday", "sunday"]

def resolve(text: str, sent: date) -> date | None:
    words = text.lower().split()
    if words == ["today"]:            # not "the day after tomorrow"
        return sent
    if words == ["tomorrow"]:
        return sent + timedelta(days=1)
    if len(words) == 2 and words[0] in ("this", "next") and words[1] in DAYS:
        ahead = (DAYS.index(words[1]) - sent.weekday()) % 7 or 7
        return sent + timedelta(days=ahead)
    return None                       # a person or a second step decides

sent = date(2027, 1, 20)              # a Wednesday
print(resolve("next Friday", sent))   # -> 2027-01-22
print(resolve("end of March", sent))  # -> None
```

This code also shows a business question. On a Wednesday, does "next Friday" mean in 2 days or in 9? People disagree, so the agency should confirm the date with the customer. No schema solves that.

When the text has a full date, ask for `YYYY-MM-DD` and use the `date` type. State the local order for texts such as 03/04/2027. If it isn't known, let the model return the raw text.

### Money: text, currency and `Decimal`

JSON numbers become floating point in many languages, and small errors in money are still errors. Even with `Decimal`, a JSON number can lose something on the way, here the last digit:

```python
from decimal import Decimal
from typing import Literal
from pydantic import BaseModel, Field

class Price(BaseModel):
    amount: Decimal

print(Price.model_validate_json('{"amount": 120.10}').amount)    # -> 120.1
print(Price.model_validate_json('{"amount": "120.10"}').amount)  # -> 120.10
```

The bigger danger is reading: "1.250" is more than a thousand in Berlin and a bit more than one in London. So ask for the text as written, plus a normalised string, and compare the digits:

```python
class InvoiceTotal(BaseModel):
    as_written: str = Field(description="Total exactly as printed, e.g. '1.250,50 €'")
    amount: str = Field(pattern=r"^-?\d+(\.\d+)?$",
                        description="Same total with a dot for decimals: '1250.50'")
    currency: Literal["EUR", "USD", "GBP", "other", "not_stated"]

def to_decimal(total: InvoiceTotal) -> Decimal | None:
    digits = lambda s: "".join(c for c in s if c.isdigit())
    if digits(total.as_written) != digits(total.amount):
        return None                      # the two readings disagree: review
    return Decimal(total.amount)

for text, amount in [("1.250,50 €", "1250.50"), ("1.250,50 €", "1520.50")]:
    print(to_decimal(InvoiceTotal(as_written=text, amount=amount, currency="EUR")))
```

```text
1250.50
None
```

It is a cheap check for swapped digits. It can't catch a wrong decimal point, so also check that the invoice lines add up to the total.

### Evidence that code can check

An evidence field is more than a help for the model. Your code can test it:

```python
import re

def quote_exists(quote: str | None, source: str) -> bool:
    clean = lambda s: re.sub(r"\s+", " ", s).strip().casefold()
    wanted = clean(quote or "")          # an empty quote proves nothing
    return bool(wanted) and wanted in clean(source)

message = "Hi! 2 or 3 of us want to go to\nLisboa next Friday"
print(quote_exists("go to Lisboa", message))        # -> True
print(quote_exists("go to Lisbon", message))        # -> False
```

A quote that isn't in the source is a strong sign that the value was invented. A quote that exists doesn't prove that the value is right, but a person can now check it in two seconds.

### Unions: one of several shapes

Sometimes the message decides which fields make sense. A **discriminated union** is a choice between models, where one field (the **discriminator**) names the choice. In Swift it would be an enum with associated values.

```python
from typing import Annotated, Literal
from pydantic import BaseModel, Field

class ChangeDate(BaseModel):
    kind: Literal["change_date"]
    new_date_text: str

class Cancel(BaseModel):
    kind: Literal["cancel"]
    reason: str | None

class NeedsPerson(BaseModel):
    kind: Literal["needs_person"]
    why: str = Field(description="One sentence for the colleague.")

class Request(BaseModel):            # the root must be an object, not a union
    action: Annotated[ChangeDate | Cancel | NeedsPerson,
                      Field(discriminator="kind")]

answer = '{"action": {"kind": "cancel", "reason": null}}'
match Request.model_validate_json(answer).action:
    case Cancel(reason=reason):
        print("cancel, reason:", reason)      # -> cancel, reason: None
    case ChangeDate() | NeedsPerson():
        print("something else")
```

This is better than one flat model with ten nullable fields, where `reason` and `new_date_text` could both be filled. Keep it to a few clearly different variants, and always include one for "none of these".

### What providers accept

The Pydantic class is the same, but each provider supports a different part of JSON Schema (December 2026):

| Feature | OpenAI and Claude | Gemini |
| --- | --- | --- |
| Minimum, maximum | OpenAI: sent. Claude: moved to the description | Supported |
| Text length | OpenAI: sent. Claude: moved to the description | Ignored |
| Recursive types | OpenAI: yes. Claude: no | Yes |
| Discriminated union | Both SDKs convert it | Send the raw JSON Schema and test it |

Three details cost people hours:

- **`dict[str, float]`** fails quietly with Claude's helper: the schema gets an object without keys, and you receive `{}`. Use a list of `{name, value}` objects. It works everywhere.
- **Gemini's older `response_schema=` parameter** raises an error for a Pydantic discriminated union. Pass `model_json_schema()` to the Interactions API, or to `response_json_schema=`.
- **Very large or deep schemas** are rejected with a 400 error. The exact limits change, so check the provider's guide.

A range such as `ge=1, le=9` is still worth writing. Pydantic checks it in your code, whatever the provider did.

## Pitfalls and interview traps

> [!TRAP]
> **`confidence: float`.** The model writes a number that looks scientific, but nothing was measured. Q11 shows what to use instead.

> [!TRAP]
> **Letting the model produce an id.** It will write an id with the right look that belongs to somebody else. Ask for the name or number as written and look it up, or let it choose from a short list you supply.

> [!TRAP]
> **Asking for calculated values.** "Total", "age", "number of days". Ask for the parts and calculate in code. If the total is printed on the page, extract it too, and compare.

> [!TRAP]
> **An enum without a way out.** Three allowed values and a fourth situation give a wrong value with full confidence. Constrained output makes this worse, since the model can't escape.

> [!TRAP]
> **Using the SQLAlchemy or API model as the schema.** It shows the model internal fields, asks it for things it can't know, and connects your prompt to your table. A column rename then changes the model's behaviour.

## Interview questions

### Q1. Why do you say that a schema is a prompt?

Because the model reads it. Field names, descriptions, enum values and their order are part of the input and influence the answer, just like instructions. `date` and `departure_date` give different results on the same text.

So I treat the schema as I treat a prompt. I choose names that say exactly what is meant, I write descriptions for borders and units, and I test a change on examples before release. A rename that looks harmless in a pull request can move the accuracy.

It also means that I don't repeat the schema in the prompt text. The prompt has the general rules, such as "copy, don't guess", and the descriptions explain the fields. If both explain the same thing, they will disagree one day.

### Q2. How do you handle values that may be missing?

I make the field required but nullable, so the model must decide about it, and I say in the description when null is right. In the prompt I add that null is a good answer and a guess is not.

Then I ask which cases my code must separate. "No allergies" and "allergies not mentioned" look similar and are completely different in a clinic. There I use an enum: `none_stated`, `listed`, `not_mentioned`.

I also test for it. My examples include texts where values are missing, and I count invented values separately from missed ones. If all my test texts are complete, I will never see the most common failure of extraction.

### Q3. What is the difference between `other` and `unknown` in an enum?

`other` means that the model understood the text, and my list has no matching value. `unknown` means that the text doesn't give enough information.

They need different reactions. For `other` I add a short text field with the real value, and I look at those texts each week. If 30 customers write "ferry", then ferry becomes a value. For `unknown` I ask the customer or send it to a person.

If I offer only one of them, the two situations mix and I lose that signal. If I offer none, the model must choose a wrong label, and constrained output guarantees that it will. The cost of two more enum values is almost zero.

### Q4. Where do you put a reasoning or evidence field, and why?

Before the decision. The model writes fields in order, so an explanation after the decision can only defend it. Before the decision, it collects the facts that the decision is based on.

I prefer evidence to free reasoning. "Exact words from the message that show the reason" is short, and my code can check that the quote exists. A long `reasoning` text costs output tokens and can't be checked automatically.

With a reasoning model at normal effort, I often drop the reasoning field, since the thinking has happened already. I keep the quote, because it helps the person who reviews.

### Q5. What is wrong with this schema?

```python
class Invoice(BaseModel):
    id: int
    customer_id: int
    date: str
    total: float
    paid: bool
    items: dict[str, float]
    confidence: float
```

`id` and `customer_id` are database values. They are not on the paper, so the model will invent them. `date` could be the invoice date or the due date, and as a plain string it can have any format. `total` has no currency, and `float` is wrong for money. `paid` is probably not on the invoice either, and there is no way to say "not stated".

`items` as a dictionary loses quantity, breaks when two lines have the same name, and comes back empty with one provider's helper. `confidence` is an invented number.

I'd use `supplier_name_as_written`, `invoice_number`, `invoice_date`, `due_date` as nullable, the total as text plus a currency enum, and a list of line objects. My code finds the supplier, checks the sum and sets the ids.

### Q6. Flat or nested: how do you choose?

Flat by default. Each level adds text, adds a chance to put a value in the wrong place, and brings the schema closer to the provider's limits. It is also easier to compare and to grade field by field.

I nest for lists, such as invoice lines, and for a group that exists or doesn't exist as a whole. `return_trip: ReturnTrip | None` is clearer than four nullable `return_...` fields, because "no return trip" is one decision.

If a schema becomes large, I look for two tasks inside it. For a long contract I'd make one call for the parties and dates and another for the payment terms, each with only its part of the text. They can run in parallel, and a change in one can't disturb the other.

### Q7. How do you make sure that the model returns a valid product id?

I don't ask it to know ids. There are three ways, depending on the size of the catalogue.

With up to perhaps a few dozen products, I put the list in the prompt, with short keys such as `P1` to `P40`, and the answer must be one of them or "none". Short keys are better than long UUIDs, because a copied UUID can have one wrong character.

With thousands, the model extracts the product name as written, and my code searches: first an exact match, then text or embedding search. If there are several good candidates, a second small call chooses among the five best.

In every case the code checks that the id exists and that this customer may order it. When the match is unclear, I show the options to the user. That is better than a silent wrong guess.

### Q8. How do you handle dates in extraction?

I separate reading from calculating. If the text has a full date, I ask for the ISO format and Pydantic checks that it is a real date: 30 February fails. If the text says "next Friday", I ask for the words and resolve them in code, using the date on which the message was sent.

I state which order is used for 03/04/2027, because the document's country decides that and the model may guess the American one. For times I need the time zone of the place, so I store the local time and the zone name.

After parsing I check that the date makes sense: a birth date is in the past, a delivery is not in 2207. And when a phrase is unclear for people, the right design is a question to the customer.

### Q9. How do you change a schema that is already in production?

I treat the schema, the prompt and the model as one version, and I save that version with each stored result. Then I can always say which rules produced a row.

Adding a nullable field is simple: old rows have null, and I decide if I want to run the old documents again. Renaming or splitting a field is a normal data migration for the domain model, plus a new version of the LLM schema. Since those two are separate models, a rename for the model's benefit doesn't touch the table.

Before release I run the test set with both versions and compare field by field, because a new field can change the others. For old data, I reprocess through the batch API if it is worth the money. I keep the original documents for exactly this reason.

> [!SENIOR]
> The expensive mistake is not storing the source. Without the original text or file, a better schema only helps future documents, and nobody can check an old value.

### Q10. A field is right in 97% of cases with one model and 88% with another. What do you check?

First I read the 12% that are wrong, because "wrong" can be several things: a different format, null where there is a value, or a really wrong value. A format difference is quickly fixed by a clearer description.

Then I look at how each SDK changed the schema. One may move limits into the description, another ignores text length, and an optional field may be allowed to disappear. I print the schema that is really sent.

Next I check whether my description was tuned to the first model. A sentence that helped one can mislead the other. Last I check effort and the output limit.

If the difference stays after that, it is real. Then it is a decision about cost: maybe the cheaper model is good enough for nine fields, and the difficult one goes to the stronger model or to a check.

### Q11. Would you ask the model for a confidence score?

Not as a number that I act on directly. A model's 0.9 is text that looks like a probability. It isn't calibrated, which means that values with 0.9 are not right 90% of the time. Teams build a threshold on it and feel safe.

I prefer signals from outside the model. Is the quote in the source? Do the lines add up? Is the customer in our database? Do two different models, or two runs, agree? Each of these can be tested.

If someone insists on a score, I calibrate it: I take some hundred labelled examples, group them by score, and look at the real accuracy in each group. If the score separates good from bad, I can choose a threshold from data. Often it doesn't.

> [!SENIOR]
> Name the decision behind the number. "Confidence" is needed only to decide who looks at a case. So measure that: of all wrong values, how many were sent to a person, and how many correct ones were sent for nothing?

### Q12. A client sends a spreadsheet with 85 columns and says "extract all of this from our PDFs". How do you start?

I ask what each column is used for. A list like that usually mixes three kinds: values that are printed on the document, values calculated from others, and values from another system. Only the first kind belongs in the schema.

Then I ask which ten fields cause real work today, and I start with those. I take 30 documents, fill in the ten fields by hand with someone from the client, and discover the unclear definitions early. "Delivery date" is often two different dates in two departments.

I show accuracy per field after the first version. Then we add groups of fields, one group per call, and only when they earn their place. The client gets something useful early, and we don't promise columns that nobody reads.

## Problem solving

### Problem 1: Redesign a clinic schema

A clinic sorts messages that patients send at night. The current schema often marks messages as not urgent when they are, and invents phone numbers. Redesign it, and explain each change.

```python
class Msg(BaseModel):
    urgent: bool
    summary: str
    phone: str
    pain_level: int
    category: str
```

#### Solution

```python
from typing import Literal
from pydantic import BaseModel, Field

class NightMessage(BaseModel):
    symptoms_quoted: list[str] = Field(
        description="Exact words about symptoms. Empty if there are none.")
    started: str | None = Field(
        description="When it started, in the patient's words.")
    pain_0_to_10: int | None = Field(
        ge=0, le=10, description="Only if the patient gives a number.")
    topic: Literal["symptoms", "medicine", "appointment", "bill", "other"]
    urgency: Literal["call_now", "today", "can_wait", "cannot_tell"] = Field(
        description="call_now: danger is possible, e.g. chest pain, trouble "
        "breathing, heavy bleeding. If in doubt between two, take the first.")
    callback_number: str | None = Field(
        description="Only a phone number written in the message.")

print(list(NightMessage.model_fields))
```

```text
['symptoms_quoted', 'started', 'pain_0_to_10', 'topic', 'urgency', 'callback_number']
```

The changes:

- **Order.** Symptoms come first and urgency later, so the judgement is based on what was found.
- **Urgency is not yes or no.** `cannot_tell` exists, and code treats it like `call_now`. A rule for doubt is written down, since missing an emergency is much worse than one unnecessary call.
- **Phone number is nullable.** The old schema forced an invention. The clinic's own number for this patient comes from the database.
- **Pain only if stated.** The old schema turned "it hurts a lot" into a random number.
- **`category` became an enum**, and `summary` is gone. The nurse sees quotes, which can't leave out a "not".

And one point that isn't in the schema: a word list in code (chest pain, breathing, unconscious) marks a message as urgent whatever the model says, and every message is read by a person in the morning.

### Problem 2: Choose from 3,000 products

A small shop gets orders by message: "two of the blue garden gloves, large". There are 3,000 products. Design the step from text to product, so that a wrong id can't be saved.

#### Solution

The model never sees 3,000 products and never writes a real id. Code finds candidates, the model chooses a short key, and code translates it back.

```python
from pydantic import BaseModel, Field

PRODUCTS = {
    "a81f": "garden gloves blue size L", "77c2": "garden gloves blue size M",
    "9d30": "garden gloves green size L", "e5b1": "kitchen gloves yellow",
    "04aa": "garden hose 20 m",
}

def candidates(wanted: str, top: int = 3) -> dict[str, str]:
    words = set(wanted.lower().replace("large", "l").split())
    score = lambda pid: len(words & set(PRODUCTS[pid].lower().split()))
    best = sorted((p for p in PRODUCTS if score(p)), key=score, reverse=True)
    return {f"C{i}": pid for i, pid in enumerate(best[:top], 1)}

class Choice(BaseModel):
    key: str = Field(description="One key from the list, or NONE.")

def pick(wanted: str, ask) -> str | None:
    options = candidates(wanted)
    listing = "\n".join(f"{k}: {PRODUCTS[p]}" for k, p in options.items())
    choice = ask(f"Customer wants: {wanted}\nWhich product?\n{listing}\nNONE")
    return options.get(choice.key)          # unknown key or NONE gives None

print(list(candidates("blue garden gloves large").items())[:2])
print(pick("blue garden gloves large", lambda prompt: Choice(key="C1")))
print(pick("blue garden gloves large", lambda prompt: Choice(key="C9")))
```

```text
[('C1', 'a81f'), ('C2', '77c2')]
a81f
None
```

Design points:

- **`key` is a plain string, not an enum.** An enum would be stricter, but the list changes with every order. A new schema each time means the slower first call each time. The check in `options.get` gives the same safety.
- **NONE is allowed**, and it leads to a question for the customer: "Do you mean size L or M?"
- **The search is the weak part here.** Shared words can't find "work gloves for the garden". Embeddings or hybrid search, covered later in this track, replace `candidates` without changing the rest.
- Measure two things: how often the right product is among the candidates, and how often the model picks it from there. They have different fixes.

## Recap

- The model reads the schema. Names, descriptions, enum values and order are part of the prompt.
- Order the fields: evidence, facts, judgement.
- Make fields required but nullable, and separate "none", "not mentioned" and "unclear" when your code needs it.
- Give each enum a way out: `other` for a gap in your list, `unknown` for poor input.
- The model reads, code calculates: relative dates, totals, ids and lookups belong in your code.
- Take money as text with a currency, and check it against the original and the sum.
- Ask for quotes that code can verify, not for a confidence number.
- Providers support different parts of JSON Schema, so keep schemas simple and validate again.
- Keep the LLM schema apart from the domain model, and save version and source with each result.
