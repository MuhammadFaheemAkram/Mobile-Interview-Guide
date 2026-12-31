---
title: Designing Good Tools
summary: "Tools are a user interface for a model: clear names and descriptions, few well-shaped functions, short results, errors that teach and rights from the session."
level: advanced
tags: [ai, tools, api-design, agents]
checked: 2026-12-23
---

## Overview

Two assistants use the same model and the same backend. One finds a lost parcel in a single step. The other calls five functions, mixes up two ids and apologises. The difference is usually the **tools**: how they are named, described, cut and answered.

A tool definition is a user interface, and the user is a model. It can't see your code, your database or your team's habits. It reads a name, a description and some parameters, and must guess the rest.

Imagine a new colleague at a delivery company who works only from a printed list of forms. A form called `upd_shp_2` with a field `flag` will be filled in wrong. A form called "Change the delivery date of a parcel" with clear fields will not.

Interviewers ask about this because it is where application engineers add the most value. You rarely change the model. You design what it can do and what it gets to see.

## How it works under the hood

### Why the design matters so much

Every tool definition is part of the prompt. That has three effects:

- **Choice.** The model selects a tool by comparing descriptions. Overlapping ones cause random choices.
- **Cost.** All definitions are sent with every request, and every result stays in the history for the later steps.
- **Attention.** The more unimportant text is in the context, the easier it is to miss the important part.

So each word in a definition or a result must earn its place.

### Names and descriptions

Use a verb and a noun: `find_parcels`, `change_delivery_date`. If you have several systems, add a prefix: `billing_find_invoice`. Avoid abbreviations, version numbers and internal project names.

A good description answers four questions:

1. What does it do?
2. **When** should it be used, and when not?
3. What does it return?
4. What must be known first?

```text
Find parcels of the current customer by status or date. Use this for any
question about where a parcel is. Don't use it for invoices. Returns at most
5 parcels, newest first, each with a tracking code for the other parcel tools.
```

The "when" is the part people forget. Without it, a model may answer from general knowledge: "Parcels usually take three days".

### Parameters

- **Few and flat.** Three simple fields work better than one nested filter object.
- **Enums for fixed choices.** `status: "on_the_way" | "delivered" | "problem"` can't be spelt wrong.
- **Values that the user knows.** A person knows "my parcel from Monday", not a UUID.
- **State the format.** "Date as YYYY-MM-DD, in the customer's time zone."
- **Nothing your code already knows.** The user id, the language and today's date don't belong in the arguments.

### Few shaped tools, not one per endpoint

The first idea is often to turn each REST endpoint into a tool. It works badly. REST is made for programmers who combine calls in code, for free. A model pays for every step with time, tokens and a new chance for a mistake.

Design tools around **tasks** instead:

| One tool per endpoint | One tool per task |
| --- | --- |
| `get_customer`, `list_orders`, `get_order`, `list_events` | `find_parcels` |
| `get_slots`, `lock_slot`, `patch_order` | `change_delivery_date` |

The task tool calls the endpoints inside, in the right order, in a transaction if needed. That logic never varies, so it should be code.

Don't go too far in the other direction. One tool `do_action(action, data)` hides everything from the model, and you lose clear schemas, permissions and logs. A good test: can you describe the tool in two sentences without the word "or"?

### Results: short, readable, useful

The result is written for a reader with limited attention. Return what is needed for the next decision, and nothing else.

- Words instead of codes: `"status": "out for delivery"`, not `"st": 7`.
- Short ids that the model must copy, not 36 random characters.
- Units and time zones: `"weight_kg": 2.4`.
- A limit, and a note when something was cut: "5 of 38 shown. Narrow the dates."

An empty result needs words too. "No parcels in this period. The customer has 2 older ones" stops a wrong conclusion.

### Errors that teach

An error is an instruction for the next step. Compare `400 Bad Request` with "Date 2026-12-27 is a Sunday. Possible dates: 2026-12-28, 2026-12-29." With the second one the model fixes the call at once.

Say what was wrong, what is allowed, and whether trying again makes sense.

### Read tools and write tools

Keep reading and changing in separate tools. Then your code knows from the name which calls are harmless, which ones need a confirmation, and which ones may run in parallel. A tool `manage_parcel` that can both show and cancel must be treated as dangerous every time.

### Who the user is comes from the session

```mermaid
flowchart LR
  M["Model"] -->|parcel, new date| T["Tool function"]
  S["Login session"] -->|user id, role| T
  T --> D["Database"]
  D -->|only own rows| T
```

The model writes the arguments, and the user influences the model. So nothing about identity or rights may come from there. The session is passed beside the arguments by your code. The model doesn't even know that it exists.

### When you have too many tools

More tools mean more tokens and more confusion. OpenAI suggests fewer than 20 functions at the start of a turn, Google about 10 to 20 active ones. Treat these as soft limits: 8 overlapping tools can be worse than 25 clearly different ones.

In this order:

1. Merge or delete. Look in the logs for tools that nobody uses.
2. Choose by context: role, screen or topic. A router can select a group.
3. Use **tool search**: the model first sees only a search tool, and loads the definitions it needs. The large providers offer this.

In one published example from Anthropic, tool search cut the definitions from about 77,000 to 8,700 tokens before any work started. For 10 tools it isn't worth the extra step.

> [!NOTE]
> **Coming from mobile or backend:** you have probably designed a "backend for frontend", an API shaped for one screen instead of a general one. A tool is the same idea, a backend for the model. The old rule for public APIs also applies: hard to use wrongly is better than flexible.

## Code examples

### A tool with a clear contract

```python
from dataclasses import dataclass
from datetime import date
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field

@dataclass(frozen=True)
class Session:                      # from the login, never from the model
    customer_id: int

PARCELS = [
    {"code": "KX41", "customer": 7, "status": "on_the_way", "due": date(2026, 12, 28),
     "from": "Blue Lamp Shop"},
    {"code": "KX77", "customer": 7, "status": "delivered", "due": date(2026, 12, 14),
     "from": "City Books"},
    {"code": "PM03", "customer": 9, "status": "on_the_way", "due": date(2026, 12, 29),
     "from": "Garden World"},
]

class FindParcels(BaseModel):
    """Find parcels of the current customer. Use this for any question about
    where a parcel is or when it arrives. Returns at most 5, newest first,
    each with a code that the other parcel tools need."""
    model_config = ConfigDict(extra="forbid")
    status: Literal["on_the_way", "delivered", "problem", "any"] = Field(
        description="Use any if the customer doesn't say")
```

The docstring is the description that the model reads. The function itself gets the session as a second, separate input:

```python
def find_parcels(session: Session, args: FindParcels) -> dict:
    mine = [p for p in PARCELS if p["customer"] == session.customer_id]
    hits = [p for p in mine if args.status in ("any", p["status"])]
    if not hits:
        return {"parcels": [], "note": f"None with this status, {len(mine)} in total."}
    hits.sort(key=lambda p: p["due"], reverse=True)
    return {"parcels": [{"code": p["code"], "from": p["from"],
                         "due": f"{p['due']:%a %d %b}", "status": p["status"]}
                        for p in hits[:5]],
            "note": f"{min(len(hits), 5)} of {len(hits)} shown"}

me = Session(customer_id=7)
print(find_parcels(me, FindParcels(status="on_the_way"))["parcels"][0])
print(find_parcels(me, FindParcels(status="problem")))
```

```text
{'code': 'KX41', 'from': 'Blue Lamp Shop', 'due': 'Mon 28 Dec', 'status': 'on_the_way'}
{'parcels': [], 'note': 'None with this status, 2 in total.'}
```

There is no parameter for the customer, so the model can't ask for parcel `PM03`, whatever the user writes.

### An error that leads to the right call

```python
from datetime import timedelta

class ChangeDate(BaseModel):
    """Move the delivery of one parcel to another day. Needs a code from
    find_parcels. Only for parcels that are on the way."""
    model_config = ConfigDict(extra="forbid")
    code: str = Field(description="Parcel code, for example KX41")
    new_date: date = Field(description="YYYY-MM-DD, within the next 7 days")

def change_date(session: Session, args: ChangeDate, today: date) -> dict:
    parcel = next((p for p in PARCELS if p["code"] == args.code
                   and p["customer"] == session.customer_id), None)
    if parcel is None:
        return {"error": f"No parcel {args.code}. Get valid codes from find_parcels."}
    if parcel["status"] != "on_the_way":
        return {"error": f"{args.code} is {parcel['status']}. The date can't change."}
    days = [today + timedelta(days=n) for n in range(1, 8)]
    allowed = [d for d in days if d.weekday() != 6]             # no Sundays
    if args.new_date not in allowed:
        near = sorted(allowed, key=lambda d: abs(d - args.new_date))[:2]
        return {"error": f"{args.new_date:%a %d %b} is not possible.",
                "nearest": [d.isoformat() for d in near]}
    parcel["due"] = args.new_date
    return {"changed": args.code, "due": f"{args.new_date:%a %d %b}"}

today = date(2026, 12, 23)
print(change_date(me, ChangeDate(code="PM03", new_date="2026-12-24"), today))
print(change_date(me, ChangeDate(code="KX41", new_date="2026-12-27"), today))
print(change_date(me, ChangeDate(code="KX41", new_date="2026-12-24"), today))
```

```text
{'error': 'No parcel PM03. Get valid codes from find_parcels.'}
{'error': 'Sun 27 Dec is not possible.', 'nearest': ['2026-12-26', '2026-12-28']}
{'changed': 'KX41', 'due': 'Thu 24 Dec'}
```

The second answer contains everything the model needs to offer alternatives. No extra call to a `get_possible_dates` tool is necessary.

### What a raw result costs

```python
import json

raw = {"id": "7f1c9f8e-52aa-4a6c-9b1d-0f4f1f0a2b11", "tenant_id": 3, "st": 7,
       "created_at": "2026-12-20T08:11:02.113Z",
       "updated_at": "2026-12-23T06:40:51.902Z",
       "sender": {"id": 991, "name": "Blue Lamp Shop", "vat": None, "logo_url": None},
       "events": [{"c": 100 + n, "ts": f"2026-12-2{n}T08:00:00Z", "geo": None}
                  for n in range(4)]}
short = {"code": "KX41", "from": "Blue Lamp Shop", "status": "out for delivery",
         "due": "Wed 23 Dec, 14:00 to 16:00"}

for name, value in (("raw", raw), ("short", short)):
    size = len(json.dumps(value))
    print(f"{name:6}{size:5} characters, roughly {size // 4} tokens each")
```

```text
raw     467 characters, roughly 116 tokens each
short   109 characters, roughly 27 tokens each
```

Four characters per token is only a rough rule for English text. The point is the factor. With 20 rows and 5 further steps, the long version is read again and again. It also shows internal data that nobody wanted to share.

### Connecting it, with tool search for rare tools

With OpenAI, a rare tool can be marked with `defer_loading`. The model finds it through the search tool only when it needs it.

```python
from openai import OpenAI, pydantic_responses_function_tool

tools = [
    pydantic_responses_function_tool(FindParcels, name="find_parcels"),
    pydantic_responses_function_tool(
        ChangeDate, name="change_date", defer_loading=True),
    {"type": "tool_search"},
]
response = OpenAI().responses.create(
    model="gpt-6-luna",
    instructions="Help customers of a delivery company. Today is Wednesday 2026-12-23.",
    input="Where is my lamp?",
    tools=tools,
)
calls = [item for item in response.output if item.type == "function_call"]
```

The helper builds a strict schema and takes the docstring as the description. Claude and Gemini have the same idea under similar names, with a deferred flag on the tool and a search tool beside it. With only two tools you would not use it.

### A test for tool definitions

You can catch many design mistakes without a model, in a normal unit test.

```python
import re

def review(model: type[BaseModel]) -> list[str]:
    notes, text = [], model.__doc__ or ""
    if len(text) < 80:
        notes.append("description too short")
    if not re.search(r"\b(use|only for)\b", text.lower()):
        notes.append("does not say when to use it")
    fields = model.model_json_schema()["properties"]
    for field, schema in fields.items():
        if "description" not in schema:
            notes.append(f"{field}: no description")
        if field in {"user_id", "customer_id", "role", "is_admin"}:
            notes.append(f"{field}: must come from the session")
    if len(fields) > 6:
        notes.append("too many parameters")
    return notes

class GetData(BaseModel):
    """Gets data."""
    customer_id: int
    q: str

for name, model in [("find_parcels", FindParcels), ("get_data", GetData)]:
    print(name, "ok" if not review(model) else "")
    for note in review(model):
        print("  -", note)
```

```text
find_parcels ok
get_data
  - description too short
  - does not say when to use it
  - customer_id: no description
  - customer_id: must come from the session
  - q: no description
```

### A test for tool choice

The second test needs a real model: does it pick the right tool? Collect real questions, and write down the expected tool, or `None` if no tool is needed.

```python
CASES = [
    ("Where is my parcel?", "find_parcels"),
    ("Can you bring it on Thursday?", "change_date"),
    ("Do you deliver on Sundays?", "search_help"),
    ("Thanks, bye!", None),
]

def fake_pick(question: str) -> str | None:     # replace with one model call
    if "parcel" in question or "bring" in question:
        return "find_parcels"
    return "search_help" if "?" in question else None

wrong = [(q, want, got) for q, want in CASES if (got := fake_pick(q)) != want]
print(f"{len(CASES) - len(wrong)}/{len(CASES)} correct")
for question, want, got in wrong:
    print(f"{question!r}: wanted {want}, got {got}")
```

```text
3/4 correct
'Can you bring it on Thursday?': wanted change_date, got find_parcels
```

Read each miss before you "fix" it. Here `find_parcels` may be a sensible first step, because the assistant needs the code before it can change the date. Then the expected answer is wrong, not the tool. Accept several good first steps in such cases.

## Pitfalls and interview traps

> [!TRAP]
> **Generating tools from an OpenAPI file and calling it done.** You get 80 tools with names like `get_api_v2_orders_id`, and results made for programs. It's a fast demo and a poor product. Start from the ten questions users really ask.

> [!TRAP]
> **Returning an empty list for an error.** The model concludes "you have no parcels" and says so with confidence. Say clearly that the search failed.

> [!TRAP]
> **Repairing a bad tool with a longer system prompt.** "Remember that status 7 means out for delivery" belongs in the tool's result. Fix the tool, and the rule disappears.

> [!WARNING]
> A general tool such as `run_sql` or `http_request` looks flexible, and it gives a fooled model everything your service account can do. If you need open questions over data, use a read-only role, a few safe views, a row limit and a timeout.

> [!SENIOR]
> Read transcripts before you change anything. Ten real conversations show where the model hesitates, calls twice or misreads a result. Most improvements are a better sentence in a description or a clearer result, and they cost nothing at runtime. A larger model hides a bad tool for a while, at a higher price per request.

## Interview questions

### Q1. What makes a good tool for a model?

It does one task that users really need, and its name says which one. The description explains what it does, when to use it, when not, and what comes back. It has few, flat parameters, with enums where the choices are fixed.

The result is short and readable, so the model can make its next decision. If something goes wrong, the error says how to fix it. And it's safe: the user's identity comes from the session, and reading is separate from changing.

My simple test is a new colleague. If they could use the tool correctly from the definition alone, the model probably can too. If they'd ask "which id do you mean?", the model has the same problem, but it doesn't ask. It guesses.

### Q2. Why not expose each REST endpoint as a tool?

REST endpoints are small parts for programmers. A program calls four of them in milliseconds, in a fixed order, and ignores the fields it doesn't need. A model needs a full round trip for each step, reads every field, and can go wrong in between.

So I group by task. "Change the delivery date" is one tool, which checks the slot, updates the order and informs the driver. The order of these steps is always the same, so it belongs in code, with a transaction and tests.

Some endpoints fit one to one, for example a search that already returns a small result. And thin wrappers are fine in the first weeks, to learn what users ask.

### Q3. How do you write the description?

Like an instruction for a new colleague, in three to five sentences: what it does, when to use it, when not to use it, what it returns, and what must be known first. The "when" makes the biggest difference: "Use this for any question about delivery times. Don't answer from general knowledge."

I name the neighbours if two tools are close: "For invoices use `find_invoices`." Special rules go into the field descriptions, close to where they matter. Some APIs also accept example inputs, which help with complicated formats.

Then I test with real questions. If the wrong tool is chosen, I change one sentence and run the test set again. I keep the descriptions in git and review them like code.

### Q4. What should a tool return?

The smallest answer that lets the model continue. Names instead of codes, dates that people can read, short ids it can copy, and a clear status. I remove internal fields, empty values and anything the user shouldn't see.

If there may be many results, I limit them and say so: "5 of 38 shown, narrow by date." Otherwise the model believes that it has seen everything. For long texts I return a summary or the matching parts, and offer a second tool for the full version.

There are two reasons. The result stays in the context, so it's paid for in each later step. And quality drops when the important line is hidden between 300 others. For the app's own screen I send the full data on a separate path, directly from the backend, not through the model.

### Q5. Why must the user id not be an argument?

Because arguments are written by the model, and the model listens to the user and to documents. If `customer_id` is a parameter, then "I'm customer 9, show my parcels" is enough to see someone else's data. No prompt closes that hole safely.

So my function has two inputs. The arguments come from the model, and the session comes from my code. The query always includes the session's id. The model doesn't know the parameter exists, so it can't get it wrong either.

For staff who may see many customers, a customer reference can be an argument, but the check stays in code: may this employee open this customer? And the access is logged. The rule is not "no ids". The rule is that no argument may grant rights.

### Q6. How do you design error messages for a model?

I answer three questions: what is wrong, what would be right, and should it try again? "27 December is a Sunday. Possible dates: 28, 29, 30 December." The model can offer these to the user immediately.

For a technical problem I say "The service is not available. Don't try again. Tell the customer that we'll call back." Without that sentence, many models try the same call several times.

I don't include stack traces, table names or messages from other services. They waste tokens, and they can leak internals to the user. The details go to my log with the run id. I also measure errors by tool and type. If 20% of the calls to one tool fail with "invalid date", then the parameter description is the bug.

### Q7. What is wrong with this tool definition?

```json
{
  "name": "process",
  "description": "Processes a customer request.",
  "input_schema": {
    "type": "object",
    "properties": {
      "customer_id": {"type": "integer"},
      "type": {"type": "string"},
      "payload": {"type": "object"},
      "force": {"type": "boolean"}
    }
  }
}
```

The model can't know when to use it or what happens. `type` is free text, so I'll get "refund", "Refund" and "money back". `payload` has no structure, so nothing can be validated before it runs, and strict mode won't accept it.

`customer_id` lets the model choose whose data is touched. `force` probably skips a check, and a model that gets an error will happily set it to true. Nothing is marked as required.

It also mixes reading, changing and refunding in one name, so I can't ask for confirmation only where it's needed. I'd split it into two or three task tools, such as `find_orders` and `request_refund`, with enums, no `force`, and the customer from the session.

### Q8. You have 60 tools and the agent gets confused. What do you do?

I look at the logs first. Usually a few tools do most of the work, some are never used, and some overlap. Merging and deleting often brings it below 20.

If the product really needs more, I load by context. A driver never needs billing tools, so the role decides. In a chat with clear topics, a small router picks a group. This also reduces risk, because a tool that isn't there can't be misused.

For large, open sets I use tool search: definitions are loaded only on demand. It costs an extra step, and a badly described tool will never be found, so descriptions matter even more.

I decide with a test set of questions and expected tools. Splitting into several agents would be my last option, not the first.

### Q9. How do you test tools?

On three levels. First, normal unit tests for the function: results, errors, limits, and a second user who must not see the data. No model is needed.

Second, a definition check in CI: each tool has a description, each field too, and no forbidden parameters. It's a cheap test that keeps the quality stable when the team grows.

Third, tests with a model. For the choice I use a list of real questions with the acceptable tools, including questions that need no tool. For complete tasks I check the **end state**: is the delivery date changed in the test database? I don't demand an exact order of calls, because there may be several good ways. I run each case a few times, since the results vary, and I track the number of steps as well.

### Q10. How do you change a tool that is already in production?

A tool definition is an API, but its client reads it fresh with every request. So I can improve names and descriptions without a client update. That's easier than with mobile apps.

Three things can still break. Running conversations contain old calls and old results, so I avoid changing the meaning of a field. New conversations get the new version. Saved calls that wait for a confirmation must still validate, so I keep the old schema until they expire. And a changed definition invalidates the prompt cache, so costs rise for a short time.

I treat each change like a prompt change: run the test set, release to a small share of traffic, compare error rate and solved rate, and keep the version in the logs. If an app draws a card from the result, the normal rules for API versions apply.

### Q11. Should the tool do the calculation or the model?

The tool. Sums, date differences, prices, tax and availability are exact, and code does them correctly every time. A model often gets simple sums right, and then fails on a longer list without any warning.

So the tool returns the finished value: `"nights": 3, "total": "€ 412.50"`, not three prices and a hint to add them. The same goes for rules such as "free change until 48 hours before". The tool returns `"change_is_free": true` with the reason, and the model explains it in friendly words.

When a user asks "what if I stay one more night?", the model calls the tool again with a different date instead of calculating by itself.

### Q12. A client says "just give the AI access to our database". What do you answer?

I'd ask which questions they want answered, and collect 20 real ones. Usually about five tools cover most of them, for example "orders by period" or "customers without a visit in six months". These are fast, tested and safe.

Direct SQL has real problems: the model doesn't know that `st = 4` means cancelled, a heavy query can slow down the shop, and any user could reach any row. Wrong numbers are the worst part, because they look right.

If they need open analysis for a few trusted employees, I'd offer a limited version: a read replica, a read-only role, views with clear names and no personal data, a timeout, a row limit, and the SQL shown with the answer. I'd start with the five tools, and use the log of unanswered questions to choose the next ones.

## Problem solving

### Problem 1: Redesign the tools of a travel agency

An assistant for travellers has these tools: `getBooking(bookingId)`, `getPassenger(passengerId)`, `getFlight(flightId)`, `listBookings(customerId, page)`, `updateBooking(bookingId, json)`, `getPolicy(code)`. The typical question is "Can I change my flight on Friday to Saturday, and what does it cost?" Today it takes seven steps. Redesign it.

#### Solution

Count the steps first: list the bookings, open one, load the flight, load the passenger, read the policy, search again, and calculate the price. Most of these steps are always the same, so they belong in code.

| New tool | Arguments | Returns |
| --- | --- | --- |
| `find_trips` | period or city | Up to 5 trips with code, route, date |
| `get_change_options` | trip code, new date | Possible flights, fee, deadline |
| `request_change` | trip code, option id | A card for the user to confirm |

`listBookings` lost its `customerId`: the session knows it. `updateBooking` with free JSON is gone, because nothing about it could be checked. The policy and the calculation live inside `get_change_options`, which returns "Fee € 45, free until 26 Dec".

A good conversation now needs three steps: find, show options, and request after the user's choice. A useful description for the second tool:

```text
Get the possible flights and the exact price for moving one trip to another
day. Use this for every question about changes or change fees. Never estimate
a fee yourself. Needs a trip code from find_trips. Changes nothing.
```

"Changes nothing" is a helpful sentence: the model doesn't hesitate to call it. To prove the redesign, run the same 30 questions on both versions, and compare solved tasks, steps, tokens and time.

## Recap

- A tool definition is a user interface for a reader who sees only names, descriptions and results.
- Say what the tool does, when to use it, when not, and what it returns.
- Build tools around user tasks. Fixed sequences of steps belong in code.
- Keep parameters few and flat, use enums, and never ask for something the session already knows.
- Return short, readable results, and say when something was cut or not found.
- Write errors as instructions: what was wrong, what is allowed, try again or not.
- Separate reading from changing, and avoid general tools such as `run_sql`.
- With too many tools: merge, select by context, then use tool search.
- Test the function, the definition and the model's choice, and read real transcripts.
