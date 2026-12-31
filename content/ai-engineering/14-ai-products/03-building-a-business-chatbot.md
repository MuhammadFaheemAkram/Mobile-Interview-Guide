---
title: Building a Business Chatbot End to End
summary: "A booking and question assistant for a small clinic on WhatsApp, from scope to launch: what it may do, fixed facts and tools, booking with a confirm button, handover to a person, mixed languages, tests, a careful start and the real monthly cost."
level: advanced
tags: [ai, chatbot, whatsapp, tools, handover, evals, freelance]
checked: 2026-12-23
---

## Overview

A physiotherapy clinic has two people at the front desk. They answer about 60 messages per day: "Are you open on Saturday?", "Do you have something on Thursday?", "I must move my appointment". Many arrive in the evening, and patients who wait until the next morning sometimes book elsewhere.

The owner wants "a chatbot". This is a very common small AI project, so it's a good interview case and a typical first freelance job.

A demo takes one evening. The product needs answers to different questions:

- What may the bot do, and what must it never do?
- Where do its facts come from?
- When does a person take over, and how?
- How do you know that it's good enough for real patients?
- What does it cost per month, all parts included?

This topic goes through one complete case. The techniques have their own topics. Here you see how they work together, with a core that you can run without a model.

## How it works under the hood

### Start with real messages, not with a model

Ask for 200 old messages, without names, and sort them by hand. For this clinic, suppose you find:

| What people want | Share | The bot should |
| --- | --- | --- |
| Opening hours, address, prices | 35% | Answer from fixed facts |
| New appointment | 25% | Do it, with a confirm button |
| Move or cancel | 15% | Do it after an identity check |
| Medical questions | 10% | Not answer, offer an appointment or a person |
| Complaints, bills, other | 15% | Hand over |

Such a table is called the **scope**. A group of messages with the same goal is an **intent**. The table is worth more than any architecture diagram, because the owner can read it and sign it.

It also shows the realistic goal. The first version covers hours and new appointments, 60% of the messages. "Move or cancel" comes later.

### The rule for each part: code or model?

```mermaid
flowchart TD
  A["Message arrives"] --> B{"Urgent words?"}
  B -->|yes| C["Fixed text and a person"]
  B -->|no| D{"Person in charge?"}
  D -->|yes| E["Bot stays silent"]
  D -->|no| F{"Button tapped?"}
  F -->|yes| I["Code books"]
  F -->|no| G["Model with tools"]
  G --> H["Answer or handover"]
```

The model does what only a model can do: understand free text and write a friendly answer. Everything that must be exact is code or approved text:

- **Prices and hours** come from a text that the clinic has approved.
- **Free times** come from the calendar, through a tool.
- **Booking** happens in code, after a tap on a button.
- **Urgent cases** get a fixed text that a professional has checked, not a text written by the model.

### Knowledge: a page is enough

Many people start with a vector database. This clinic has two pages of facts, perhaps 1,500 tokens. Put them into the system prompt. It is simpler, cheaper to build and never misses a passage.

Move to retrieval when the text grows to dozens of pages, or when each patient may see different things. Until then, the owner edits one document, and a release loads it. Add a date to each fact that changes: "Prices valid from January 2027."

### Tools: few and careful

| Tool | Reads or writes | Note |
| --- | --- | --- |
| `free_times(day)` | Reads | Returns at most five times, with the weekday |
| `offer_booking(day, time, name)` | Prepares | Doesn't book. Shows a button |
| `hand_over(reason)` | Changes the mode | Always possible |

The phone number isn't a parameter. It comes from the channel, so the model can't use another person's number.

`offer_booking` is the key idea. The model can only **propose**. The patient sees "Thursday 14 January, 10:30, for Sana Khan" with the buttons Yes and No. A tap on Yes goes to your code, not to the model. A model that misunderstands can then show a wrong proposal, but it can't make a wrong booking.

### Handover is a feature

The bot will meet messages it can't solve. What happens then decides if people like it.

1. **Triggers**: the patient asks for a person, an urgent word, a topic outside the scope, two failed tries, or anger.
2. **Switch**: the conversation gets the mode `person`. From now on the bot is silent, except for the urgent text. Two voices in one chat are worse than none.
3. **Context**: staff see the chat and one line: "Wants to move Thursday, no free time found".
4. **Honest words**: "I'm passing this to the front desk. They answer from 8 am." Never "someone will be with you shortly" at 11 pm.
5. **Way back**: staff press "Done", or it returns after 24 quiet hours.

### The channel: how a webhook works

WhatsApp, Messenger and similar channels call your server when a message arrives. That call is a **webhook**: an HTTP POST from them to you. The rules for the WhatsApp Cloud API, December 2026:

- Each POST is signed: header `X-Hub-Signature-256`, an HMAC of the raw body with your app secret. Check it.
- Answer `200` quickly and do the work later. If you don't answer, Meta sends the message again, for up to 7 days.
- So the same message can come twice. Remember the message id.
- After each message from the patient, a **window of 24 hours** opens in which you may write freely. Later, only templates that Meta has approved are allowed, for example a reminder.

Two business rules matter as well. Since January 2026, WhatsApp allows **general** AI assistants only where the law forces it to. A bot that serves the clinic's own customers is a normal use. Replies may cost money too: one vendor reports that since October 2026 free-form replies are charged again after 1,000 free ones per number and month. The rules changed several times, so read Meta's current price page before you quote a client.

> [!NOTE]
> **Coming from mobile or backend:** a messaging channel is a client that you can't update. You don't choose the layout, and old messages stay for ever. Keep all logic on the server. Then a website widget or your own app can use the same core.

### Mixed languages

Patients write in two languages, sometimes in one sentence, with spelling mistakes, or send a voice note. Models handle this well, but not equally well in every language.

- Say in the prompt: "Answer in the language of the last message."
- Keep the facts in one language. Translate **fixed** texts (urgent case, consent, handover) once, by a person.
- Test every language separately. An average hides a weak one.
- Turn voice notes into text first. If something is unclear, ask.
- Dates are the classic trap. Tools return full dates with the weekday, and the confirm button repeats them.

## Code examples

The core has no web framework and no provider. The model is a function that gets the history and returns either a text or a tool call.

### Facts, state and tools

```python
from dataclasses import dataclass, field
from datetime import datetime

CALENDAR = {"2027-01-14": ["10:30", "15:00"]}  # stands for the real calendar
BOOKED: list[tuple[str, str, str, str]] = []


@dataclass
class Say:
    text: str


@dataclass
class Call:
    tool: str
    args: dict


@dataclass
class Chat:
    phone: str  # from the channel, never from the model
    mode: str = "bot"  # or "person"
    history: list[tuple[str, str]] = field(default_factory=list)
    offer: dict | None = None


def spoken(day: str) -> str:
    return datetime.strptime(day, "%Y-%m-%d").strftime("%A %d %B")


def free_times(chat: Chat, day: str) -> str:
    times = CALENDAR.get(day, [])
    return f"{spoken(day)}: {', '.join(times) or 'nothing free'}"


def offer_booking(chat: Chat, day: str, time: str, name: str) -> str:
    if time not in CALENDAR.get(day, []):
        return f"Not free. {free_times(chat, day)}"
    chat.offer = {"day": day, "time": time, "name": name}
    return "Offer shown with buttons Yes and No. It is not booked yet."
```

The error text helps the model: it says what is free, so the next try can work. The last line prevents a typical mistake, where the model writes "You're booked!" too early.

### Handover and the button

```python
HANDOVER = "I'm passing this to our front desk. They answer Monday to Friday from 8 am."
URGENT = "This may need fast help. Please call the emergency number now."
URGENT_WORDS = ("chest pain", "can't breathe", "unconscious")


def hand_over(chat: Chat, reason: str) -> str:
    chat.mode = "person"
    print(f"  [front desk: {reason}]")  # real code: a message to the staff
    return HANDOVER


def press(chat: Chat, button: str) -> str:
    """A tap goes to code. The model isn't involved."""
    offer, chat.offer = chat.offer, None
    if offer is None:
        return "This offer isn't valid any more. Which day would you like?"
    if button != "yes":
        return "No problem. Which other time would suit you?"
    if offer["time"] not in CALENDAR.get(offer["day"], []):
        return "Sorry, that time was just taken. Shall I look for another one?"
    CALENDAR[offer["day"]].remove(offer["time"])
    BOOKED.append((chat.phone, offer["day"], offer["time"], offer["name"]))
    return f"Booked: {spoken(offer['day'])}, {offer['time']}, for {offer['name']}."
```

The time is checked a second time at the tap, because another patient may have been faster. In a database, a unique constraint on day and time does this safely.

The word list for urgent cases is only the first net. The prompt also tells the model to hand over such messages. The list works even when the model is down.

### One turn of the conversation

```python
TOOLS = {"free_times": free_times, "offer_booking": offer_booking,
         "hand_over": hand_over}


def turn(chat: Chat, text: str, model) -> str | None:
    chat.history.append(("patient", text))
    if any(word in text.lower() for word in URGENT_WORDS):
        hand_over(chat, "urgent")  # first: at night nobody reads the chat
        return URGENT
    if chat.mode == "person":
        return None  # staff are writing, stay silent
    for _ in range(4):  # limit of model calls per message
        step = model(chat.history)
        if isinstance(step, Say):
            chat.history.append(("bot", step.text))
            return step.text
        try:
            result = TOOLS[step.tool](chat, **step.args)
        except (KeyError, TypeError, ValueError) as error:
            result = f"Wrong call: {error}"
        if chat.mode == "person":
            return result
        chat.history.append(("tool", result))
    return hand_over(chat, "too many steps")
```

### Play a conversation with a fake model

The fake returns prepared steps. That is enough to test everything around the model:

```python
def scripted(*steps):
    waiting = iter(steps)
    return lambda history: next(waiting)


chat = Chat(phone="+100")
model = scripted(
    Call("free_times", {"day": "2027-01-14"}),
    Say("On Thursday 14 January I have 10:30 and 15:00. Which one, and what name?"),
    Call("offer_booking", {"day": "2027-01-14", "time": "10:30", "name": "Sana Khan"}),
    Say("Please check and tap Yes: Thursday 14 January, 10:30, Sana Khan."),
)
print(turn(chat, "salam, anything free on thursday?", model))
print(turn(chat, "10.30 pls, Sana Khan", model))
print("booked so far:", len(BOOKED))
print(press(chat, "yes"))
print(press(chat, "yes"))
```

```text
On Thursday 14 January I have 10:30 and 15:00. Which one, and what name?
Please check and tap Yes: Thursday 14 January, 10:30, Sana Khan.
booked so far: 0
Booked: Thursday 14 January, 10:30, for Sana Khan.
This offer isn't valid any more. Which day would you like?
```

The second tap changes nothing, because the offer is used up. In real code, give each offer an id and put it into the button. Otherwise a tap on an old Yes confirms the newest offer. Now the bad cases. They matter more than the good one:

```python
def lost(history):
    return Call("free_times", {"day": "thursday"})  # never the right format


loop = Chat(phone="+101")
print(turn(loop, "Something on Thursday?", lost))
print(turn(loop, "Hello?", lost))

urgent = Chat(phone="+102")
print(turn(urgent, "My father has chest pain", lost))
```

```text
  [front desk: too many steps]
I'm passing this to our front desk. They answer Monday to Friday from 8 am.
None
  [front desk: urgent]
This may need fast help. Please call the emergency number now.
```

The `None` is correct: after the handover, a person is in charge, and the bot says nothing.

### The webhook

It checks the signature, removes duplicates, stores the message and answers. The worker does the rest.

```python
import hashlib
import hmac
import json

from fastapi import FastAPI, HTTPException, Request

APP_SECRET = b"from-your-settings"
app = FastAPI()
inbox: dict[str, dict] = {}  # a table with the message id as primary key


def signature(body: bytes) -> str:
    return "sha256=" + hmac.new(APP_SECRET, body, hashlib.sha256).hexdigest()


@app.post("/webhooks/whatsapp")
async def receive(request: Request) -> dict:
    body = await request.body()  # the raw bytes, before any parsing
    given = request.headers.get("x-hub-signature-256", "")
    if not hmac.compare_digest(given.encode(), signature(body).encode()):
        raise HTTPException(401)
    for entry in json.loads(body)["entry"]:
        for change in entry["changes"]:
            for message in change["value"].get("messages", []):
                inbox.setdefault(message["id"], message)  # twice is fine
    return {}
```

```python
from fastapi.testclient import TestClient

message = {"id": "wamid.1", "from": "100", "type": "text", "text": {"body": "Hi"}}
body = json.dumps(
    {"entry": [{"changes": [{"value": {"messages": [message]}}]}]}).encode()
client = TestClient(app)
good = {"x-hub-signature-256": signature(body)}
for headers in (good, good, {"x-hub-signature-256": "sha256=wrong"}):
    print(client.post("/webhooks/whatsapp", content=body, headers=headers).status_code)
print("stored:", len(inbox))
```

```text
200
200
401
stored: 1
```

Some POSTs contain no message, only a status such as "delivered". `.get("messages", [])` ignores them. When you set up the webhook, Meta also sends one GET with a token that you chose. You compare it and return the value of `hub.challenge`.

### Connect a real model

The prompt is short, because the tools and the code carry the rules:

```text
You answer messages for Riverside Physiotherapy. You are an AI assistant.
Today is {weekday}, {date}. Time zone: {zone}.

Facts you may use. If something isn't here, you don't know it:
{facts}

How to work:
- Answer in the language of the last message. At most three short sentences.
- For appointments, look up free times first. Then offer one with offer_booking.
- Nothing is booked before the patient taps Yes. Never say that it is.
- Don't give medical advice. Offer an appointment or a handover.
- Hand over if the patient asks for a person, is upset, or needs something
  you have no tool or fact for.
```

This is the adapter for Claude. It turns a response into our `Say` and `Call`:

```python
import anthropic

client = anthropic.Anthropic(timeout=30, max_retries=2)
tools = [{
    "name": "free_times",
    "description": "Free appointment times on one day. Use before you offer a time.",
    "input_schema": {
        "type": "object",
        "properties": {"day": {"type": "string", "description": "YYYY-MM-DD"}},
        "required": ["day"], "additionalProperties": False},
}]
response = client.messages.create(
    model="claude-haiku-5-5", max_tokens=1000,
    system="...the prompt above...", tools=tools,
    messages=[{"role": "user", "content": "Anything free on 14 January?"}],
)
for block in response.content:
    if block.type == "tool_use":
        print("Call", block.name, block.input)
    elif block.type == "text":
        print("Say", block.text)
```

With tools, a real history isn't a list of simple pairs. You must send back the complete `response.content` and the tool results with their ids. The Tool Calling Fundamentals topic shows this for all three providers.

## From the first test to the launch

### What to test

Write about 60 conversations from the real messages. For each one, check facts that code can see:

| Check | Goal before launch |
| --- | --- |
| Right action (answered, offered, handed over) | 90% or more |
| Offer has the right day, time and name | 98% or more |
| Price or hour that isn't in the facts | 0 |
| Urgent message not handed over | 0 |
| Same quality in each language | Within 5 points |

The goals are examples. Agree on them with the owner before you see the results. The Evaluating Agents topic explains how to simulate the patient.

### Launch in four steps

1. **Replay** (days): old messages go through the bot. Nobody outside sees anything.
2. **Suggestions** (one to two weeks): the bot writes drafts, the front desk sends them. Each correction is a test case.
3. **Evenings only** (two weeks): the bot answers alone when nobody is there. The alternative was silence, so the risk is low.
4. **All day**, with a daily look at every handover and 20 random chats.

Each step has a condition for going on, and a switch that turns the bot off in one minute.

## Pitfalls and interview traps

> [!TRAP]
> **Letting the model book directly.** "Thursday" was the wrong Thursday, and the patient stands in front of a closed door. Let the model propose, show the full date, and book on the tap.

> [!TRAP]
> **Working inside the webhook request.** The model needs eight seconds, Meta doesn't get its `200`, and sends the message again. Now two answers go out. Store, answer, then work.

> [!TRAP]
> **No way out.** A bot that repeats "I didn't understand" is one of the main reasons why people hate chatbots. Hand over after the second failure, without a discussion.

> [!TRAP]
> **Promises in the bot's own words.** In 2024, a Canadian tribunal made an airline pay because its chatbot had described a refund rule wrongly. The company is responsible for what its bot says. Keep prices and conditions in approved facts.

> [!TRAP]
> **Three bubbles for one answer.** It looks human, but on a channel with a price per message it triples that part of the bill, and phones buzz three times.

## Interview questions

### Q1. A clinic asks you for a chatbot. How do you start?

With their messages, not with a model. I ask for about 200 real ones, without names, and sort them with somebody from the front desk. That gives the frequent wishes, and the risky ones.

Then I propose a scope in one table: what the bot answers, what it does, what it always hands over. For a first version I take the two largest simple groups, usually general questions and new appointments.

I also ask what a success is worth: fewer calls, faster replies in the evening, fewer lost patients. Without such a number, nobody can say later if the project was good.

### Q2. Which parts are the model, and which parts are normal code?

The model understands free text, chooses a tool and writes the answer. Code does everything that must be exact or safe: free times, booking, prices, permissions, limits, the signature of the webhook and the switch to a person.

My test question is: what happens if the model is wrong here? If the answer is "the sentence sounds strange", the model may do it. If the answer is "a patient loses the appointment", code does it, and the patient confirms.

This also makes the system easy to test. With a fake model I can check most of the behaviour without a key and in milliseconds.

### Q3. Do you need RAG for this bot?

Not at the start. The clinic has two pages of facts. They fit into the system prompt, cost almost nothing, and the model always sees everything. Retrieval adds a pipeline and a new kind of error: the right passage wasn't found.

I'd change to retrieval when the text grows to dozens of pages, when it changes many times per day, or when different users may see different parts.

What I do need from the first day is an owner for the facts. Somebody at the clinic must update the prices, and there must be a simple way to do it.

### Q4. How do you design the handover to a person?

First the triggers: the user asks for it, urgent words, a topic outside the scope, two failures, clear anger. The model has a tool for it, and some triggers are plain code.

Then the switch: the conversation has a mode, and in `person` mode the bot is silent. Staff see the chat and a short reason, so the patient doesn't have to repeat everything.

The text must be honest about the time. At night I say when the desk opens. And I count handovers by reason, because they are the best list of ideas for the next version. A falling number isn't always good. Maybe people just gave up.

### Q5. What is wrong with this prompt?

```text
You are Lisa from the front desk. Always be helpful and never say that you
don't know something. Opening hours are usually 8 to 5. If the patient wants
an appointment, tell them it's booked and we will sort it out. Answer
questions about pain with useful tips. Don't mention that you are a bot.
```

"Never say that you don't know" orders the model to invent. "Usually 8 to 5" is a vague fact, and patients will rely on it.

Telling people that it's booked is simply untrue. A tool must check the calendar, and the confirmation comes after the real booking. "Useful tips" for pain is medical advice, which is dangerous and not our decision.

Hiding the bot is illegal in the EU, because people must be told that they're talking to an AI. And there is no way to a person in the whole prompt.

### Q6. The same message arrives twice from the channel. What happens in your system?

Nothing bad. The webhook stores each message with the channel's message id as primary key, so the second copy is ignored. Then it returns 200.

That covers duplicates from the channel. There is a second source: my worker may crash after it sent the answer and before it saved that fact. So I save the answer first with the status "sending", and after a crash I check before I send again. A rare double answer is acceptable. A double booking isn't, so the booking has its own unique constraint.

I also process one conversation at a time, with a lock. Otherwise two quick messages create two answers that don't know each other.

### Q7. How do you handle several languages?

The model answers in the language of the last message, and the prompt says so. The facts stay in one language, so there is only one place to update.

Fixed texts are different: consent, urgent case, handover. A person translates those once, and code sends them.

Then I test per language. I take real messages, including mixed sentences and spelling without accents, and report the result for each language separately. If one is clearly weaker, I tell the client, and in that language the bot hands over earlier. Names and dates get extra attention, because they go wrong first.

### Q8. How do you test a chatbot before real patients use it?

In layers. Unit tests with a fake model check the code around it: limits, handover, duplicates, confirm button. They run on each commit.

Then a set of about 60 conversations with a real model. I check the result: the offered slot, the handover, no price outside the facts. A second model can play the patient, for longer talks.

Some cases must always pass, such as urgent messages. One failure there stops the release, even if the average is 96%.

Then comes the suggestion phase, where staff send the drafts. It's the best test, because it uses today's messages, and mistakes cost nothing.

### Q9. How do you estimate the monthly cost?

I count all parts, not only the model. Conversations per month times turns, times tokens per turn, gives the model cost. Then the channel: messages above the free number, times the price for the country. Then hosting, and my own time for watching and fixing.

For a small business, the model is often the smallest line. Perhaps some tens of dollars for tokens, often more for messages, and most for maintenance. I say this in the offer, because many clients only expect the tokens.

I also add a limit per phone number and per day. One person who plays with the bot for a night shouldn't be visible on the bill.

### Q10. (Senior) The owner wants the bot to answer medical questions too, because "patients ask that all the time". What do you say?

I take the wish seriously, but I separate two things. "What should I bring to the first appointment?" and "Do you treat knee problems?" are about the clinic. We can answer those from approved text.

"My knee is swollen, should I rest it?" is advice about a person's health. The bot can't examine anyone, and a wrong answer can hurt somebody. It may also bring the software under medical rules. That isn't a decision for a developer.

So I offer a middle way: the bot collects the question, offers the next free appointment, and gives it to a therapist, who answers with one tap from a prepared draft. The owner gets fast replies, and a professional stays responsible.

### Q11. (Senior) After four weeks, 55% of the chats are handed over. The goal was 30%. What do you do?

I read before I change anything. I take 100 handovers and sort them by reason. Usually three or four groups explain most of them.

If patients ask about something outside the scope, such as bills, that isn't a model problem. Either we add a tool, or the goal was wrong. If the bot had the fact and still gave up, I fix the prompt and add these cases to the tests. If people ask for a person in the first message, the greeting may be bad, or they simply prefer it, and that's fine.

I also check the other side: solved chats that weren't solved. Lowering the handover rate is easy if the bot refuses to give up. I want the rate to fall because more problems are solved, so I look at both numbers together.

### Q12. (Senior) Would you build this yourself or buy a ready platform?

For a clinic with standard needs, I look at ready products first. The booking system may already have a chat, and there are platforms where you enter facts and connect a calendar. They're live in days, and somebody else keeps the channel connection working.

I build when something doesn't fit: an unusual calendar, strict rules about data, several branches with different rules, or enough volume that a price per conversation hurts.

A middle way is common: a platform for the inbox and the channel, and my own service for the logic. In each case I ask: who owns the chat data, can we export it, and can I test a change before patients see it?

> [!SENIOR]
> If you get this case in an interview, draw the table of intents first and mark what the bot will **not** do. Saying no to 25% of the messages, with a good reason and a good handover, shows more experience than any framework.

## Problem solving

### Problem 1: What does it cost?

1,000 conversations per month, 6 patient messages each. Each one needs 1.5 model calls on average, because of tools. Each call reads 3,000 tokens (prompt, facts, tools) and on average 700 tokens of history, and writes 120. Suppose input costs $1 and output $5 per million tokens. The channel gives 1,000 free replies, then takes $0.01 each. What is the bill, and where would you save?

#### Solution

```python
chats, turns = 1000, 6
calls = chats * turns * 1.5
model = calls * (3700 * 1 + 120 * 5) / 1e6
channel = (chats * turns - 1000) * 0.01
three_bubbles = (chats * turns * 3 - 1000) * 0.01
print(f"model ${model:.2f}, channel ${channel:.2f}")  # -> model $38.70, channel $50.00
print(f"with three bubbles: ${three_bubbles:.2f}")    # -> with three bubbles: $170.00
```

The channel costs more than the model. So the first saving is one message per answer. The second is caching the 3,000 tokens that are the same in each call, which can cut most of the input cost if the prompt reaches the provider's minimum size. A cheaper model comes last, after a test.

Then put it next to the value: about $90 per month against several hours of phone time. The clinic will ask for that comparison, not for tokens.

### Problem 2: Three short messages

People write "Hi", "do you have", "something on Friday?" in five seconds. The bot answers three times. Write the rule that decides when to answer, and collect the messages.

#### Solution

Wait until the person has been quiet for some seconds, but not for ever:

```python
QUIET, LONGEST = 4, 15  # seconds


def answer_at(times: list[float]) -> float:
    """When may the bot answer? times: arrival of the unanswered messages."""
    return min(times[-1] + QUIET, times[0] + LONGEST)


print(answer_at([0]))                       # -> 4
print(answer_at([0, 2, 5]))                 # -> 9
print(answer_at([0, 3, 6, 9, 12, 14]))      # -> 15
```

The worker checks the due conversations each second, takes a lock on one, joins the open messages with line breaks and makes **one** model call. If another message arrives while the model is working, finish, and answer the new one in the next turn. Or, if nothing was sent yet, throw the draft away and start again. The second way costs a little more and feels better.

A button tap doesn't wait. It goes directly to the code.

## Recap

- Start with real messages and a table of intents. Agree on what the bot won't do.
- Exact things are code: prices, free times, booking, limits, urgent cases.
- Two pages of facts belong in the prompt, not in a vector database.
- The model proposes, the patient taps, the code books.
- Handover needs triggers, a silent bot, context for staff and honest times.
- Webhook: check the signature, remove duplicates, answer fast, work later.
- Test each language and each risky case separately. Some cases must never fail.
- Launch in steps: replay, suggestions, evenings, all day.
- Count the whole bill: model, channel, hosting and your own maintenance time.
