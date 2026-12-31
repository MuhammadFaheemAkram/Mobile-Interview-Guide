---
title: "Getting Things Done by Voice"
summary: "From a messy conversation to one correct change: a form that code owns, corrections that hit the right field, numbers that notice a mishearing, an honest answer when a tool fails, and a check of the caller that a copied voice can't pass."
level: senior
tags: [ai, voice, agents, tools, verification, conversation]
checked: 2026-12-31
---

## Overview

A ferry company lets a voice agent take bookings. Every line of this call was heard correctly:

```text
caller  Out on Tuesday the third, back on Thursday the fifth.
agent   Out on the third, back on the fifth. Is that right?
caller  No, the fourth.
agent   Okay, the fourth. Shall I book it?
caller  Yes, please.
tool    book(out="04", back="05")  ok
```

On the third, the caller stood at the harbour with a car and no ticket. She had meant the way back.

No word was wrong, the caller said yes, and the tool returned "ok". But "the fourth" fitted two fields. The agent picked one, and its last question hid which one.

That is the topic of this page: a conversation that ends with the **right change** in a system. The case Design a Voice Booking Agent shows the last step, a yes to exact details. Here we look at everything before and after it: collecting values by ear, corrections, failures in the middle, and knowing who is calling.

Interviewers ask what happens when the caller says "no, wait", or when the tool doesn't answer.

## How it works under the hood

### Free talk outside, fixed steps inside

Think of a call as two people filling in one form. The talk may jump around. The form may not.

| Free, by the model | Fixed, by code |
| --- | --- |
| Understanding the wish | Which fields are needed |
| The order of questions | Whether a value is valid |
| Friendly words, side questions | What has been confirmed |
| Suggesting a change to a field | Saving, and what may be said about it |

The form is called a **draft**, and it lives in your code, not only in the conversation text. After each turn the model proposes small edits: `back = the fourth`, or `unclear`. Code checks the edit, writes the draft, and tells the model what is still missing.

```mermaid
stateDiagram-v2
  [*] --> Collecting
  Collecting --> ReadBack: all fields valid
  ReadBack --> Collecting: any change
  ReadBack --> Saving: clear yes
  Saving --> Done: saved
  Saving --> Collecting: refused
  Saving --> Unknown: no answer
  Unknown --> Done: found later
  Unknown --> Collecting: surely not saved
```

So the caller may say everything in one sentence, or change the subject and come back.

### Corrections: which field?

"No, the fourth" has two parts: something is wrong, and here is a value. The field is missing. People leave it out because it seems obvious to them.

Three rules solve most of it:

1. A correction belongs to what the agent has **just said**. So code remembers which fields were in its last sentence.
2. If exactly one of those fields can take the value, change it. If two can, ask: "The way out or the way back?"
3. After a change, say the field **with** its name: "Back on Wednesday the fourth." Never only "Okay, the fourth."

### Read back once, at the right place

Repeating every value is tiring, never repeating is wrong. Use two forms:

- **On the way, inside the next question.** "Back on Wednesday the fourth. With a car?" The caller can object, and no turn is lost.
- **At the end, once, in full.** All values that will be saved, in one or two sentences, then a clear question. Only a yes to this counts.

If anything changes after the full read-back, the old yes is worth nothing. A version number on the draft makes that a simple comparison in code.

One exception: confirm a long order number on the spot, because everything else depends on it.

### Values that don't survive the ear

| Value | What goes wrong | What helps |
| --- | --- | --- |
| Long number | One digit wrong or missing | Keypad, groups of three, a check digit |
| Date | "Next Friday", thirteenth or thirtieth | Weekday **and** date, compared by code |
| Name | Many spellings | Search among known customers, save as "heard" |
| Email address | Dots, hyphens, B and D | Don't take it by ear, send a link |

The best value is one you don't have to ask for: "Is it the trip on the third?"

For **numbers**, the strongest help lies in the number itself. If a third of all possible order numbers are in use, then every third mishearing leads to somebody else's order, and the lookup says "found". A **check digit** is an extra last digit, calculated from the others. With a good method, a number with one wrong digit is never valid. The code below shows the difference.

For **dates**, people give you a free check. In "Tuesday the fifth", the weekday and the number must fit. If the fifth is a Thursday, one of the two is wrong. Ask, and don't let the model repair it silently.

For **names**, matching the voice to a list works better than spelling. If you must save a new name, mark it as heard and not checked. The person can correct it later in the text message.

For an **email address**, send a link to the caller's phone, where the address can be typed. If there is no way around the ear, spell it back with words ("M as in Mike") and let the first email contain a confirmation link. Never send private data to an address that only an ear has checked.

### When the tool is slow or fails

After the yes, the agent says "I'm booking it now", and code calls the system. There are three possible endings, not two:

- **Booked.** The system said so. Only now may the word "booked" be spoken.
- **Not booked.** The system refused, or a look-up finds nothing when the first request can no longer finish. Say it, and offer the next step.
- **Unknown.** The time ran out. Perhaps it was saved, perhaps not.

Without the third answer, the model says something kind and false. To get out of "unknown", every attempt carries a **reference** made by code, such as the call id and the draft version. You can look for that reference, and a system that accepts each reference only once can't create a second booking. The Connecting Old Company Systems topic goes deeper.

If you still don't know after a few seconds, don't keep the caller on the line. Say what is certain, promise a text message by a time, and let a job in the background clear it up.

### The caller changes their mind

Before the yes, a change is only an edit of the draft. After it, a change is a **new action** on a real booking, with its own rules, perhaps a fee, and its own yes.

Order matters. If the caller moves a trip, first get the new one, then release the old one. In the other direction, a failure in the middle leaves them with nothing. If the system can only cancel first, tell the caller about that risk before you do it.

What if the line goes dead right after the yes? The yes was to the full details, so finish the work and send the text message. Without a yes, do nothing, and let reserved places run out.

### Two languages in one call

Callers switch in the middle: a Spanish sentence, an English street name, "okay" in between.

- **Follow whole sentences, not single words.** "Okay" and "ciao" are no change of language. After one full sentence in the other language, answer in it. If in doubt, ask.
- **Save values without a language:** a date as `2027-08-03`, never as "Dienstag".
- **Fixed sentences exist once per language.** The read-back and the emergency text are translated and checked by a person. The list of words for "yes" and "no" too.
- **Test numbers in each language.** German says 54 as "four and fifty", so a mixed system easily hears 45.

### Who is calling?

A familiar voice is no longer proof. In March 2024, OpenAI described a system that copies a voice from a 15-second sample, and advised against voice as the login for bank accounts. The guideline for logins to US government services, NIST SP 800-63B-4 from 2025, says that voice comparison must not be used. NIST doesn't accept security questions as a login either. Amazon closed its caller recognition by voice, Voice ID, in May 2026.

So ask what the caller wants to **do**, and choose the check by the damage:

| Action | Check |
| --- | --- |
| Opening hours, a new booking | None |
| "Is my order ready?" | Number matches, plus one harmless detail |
| Address read out, booking cancelled | Code by text to the number **already saved** |
| New phone number, new bank details | Confirm in the app while signed in, or a person |

Three traps hide around the third row. First, a text can reach the wrong phone. In a **SIM swap**, a fraudster persuades the phone company to move the number to their own SIM card. That's why the last row doesn't rely on a text. Second, a code proves that somebody **has** the phone, not that they understand what is happening. A fraudster can keep the customer on another line and ask for the code. So the message names the action: "Code 4821 to cancel your trip on 3 August. If you didn't call us, don't share it." Third, a new phone number must never be checked with a code to the new number.

The result of the check is a field in your session, written by code. The tool looks at it. "The caller has confirmed that she is Ms Novak" in the conversation text means nothing.

### Give up well

Two failed attempts for the same field are enough. Then change the way, not the wording: keypad, link by text message, choice between two, person.

A good end without success says three things: what is done, what isn't, and what happens next. "Your old trip is still booked. I couldn't change it. A colleague calls you before six." The draft goes along, so the colleague starts where the agent stopped.

### The summary comes from the records

After the call you need two texts: a message for the caller and a note for the staff. A model could write both from the transcript, but a transcript is full of things that were said and then changed.

So build the facts from the draft and the tool results. Let a model write only the free part, such as the wish in one sentence, and mark it as machine-written. The message to the caller comes from a template and is sent when the **booking** exists, not when the call ends.

## Code examples

### A draft that knows what was heard

```python
from dataclasses import dataclass, field

ASK = {"out": "the way out", "back": "the way back"}

@dataclass
class Draft:
    values: dict[str, str] = field(default_factory=dict)
    version: int = 0
    read_back: int = -1             # the version that the caller heard in full

    def put(self, name: str, value: str) -> None:
        if self.values.get(name) != value:
            self.values[name], self.version = value, self.version + 1

    def correct(self, value: str, fits: set[str], just_said: list[str]) -> str:
        """The caller says 'no, ...'. Only fields we have just spoken count."""
        possible = [name for name in just_said if name in fits]
        if len(possible) != 1:
            return "ask: " + " or ".join(ASK[n] for n in possible or sorted(fits))
        self.put(possible[0], value)
        return "changed " + ASK[possible[0]]

    def may_book(self, yes: bool) -> bool:
        return yes and self.read_back == self.version
```

Now the call from the beginning. A date fits both trips, so the code asks:

```python
DATES = {"out", "back"}
trip = Draft()
trip.put("out", "Tuesday the third")
trip.put("back", "Thursday the fifth")
trip.read_back = trip.version                       # both were read aloud

print(trip.correct("Wednesday the fourth", DATES, just_said=["out", "back"]))
print(trip.correct("Wednesday the fourth", DATES, just_said=["back"]))
print("yes, but to the old version:", trip.may_book(yes=True))
trip.read_back = trip.version                       # read aloud again
print("yes to this version:", trip.may_book(yes=True), trip.values)
```

```text
ask: the way out or the way back
changed the way back
yes, but to the old version: False
yes to this version: True {'out': 'Tuesday the third', 'back': 'Wednesday the fourth'}
```

`read_back` is set when the sound was really **played**, not when the sentence was created.

### What a check digit is worth

30,000 open orders, with random numbers of five digits. We make each possible mistake in one digit and count how often the wrong number belongs to another real order:

```python
import random

TABLE = ("0317598642", "7092154863", "4206871359", "1750983426", "6123045978",
         "3674209581", "5869720134", "8945362017", "9438617205", "2581436790")

def check_digit(number: str) -> str:            # the Damm algorithm
    row = 0
    for digit in number:
        row = int(TABLE[row][int(digit)])
    return str(row)

def misheard(number: str):
    for place, digit in enumerate(number):
        for other in "0123456789":
            if other != digit:
                yield number[:place] + other + number[place + 1:]

random.seed(7)
plain = {f"{n:05d}" for n in random.sample(range(100_000), 30_000)}
longer = {number + check_digit(number) for number in plain}

for name, orders in (("five digits", plain), ("plus a check digit", longer)):
    hits = [wrong in orders for number in orders for wrong in misheard(number)]
    print(f"{name}: {sum(hits) / len(hits):.1%} lead to a stranger's order")
```

```text
five digits: 30.0% lead to a stranger's order
plus a check digit: 0.0% lead to a stranger's order
```

The zero isn't luck: this method finds every single wrong digit, and every swap of two neighbours. Two errors in one number can still pass. You can't change old numbers, but the next series can have the extra digit.

### Three answers from a booking

The fake ferry system can fail before or after saving. In both cases your code sees the same timeout:

```python
import sqlite3

db = sqlite3.connect(":memory:")
db.execute("CREATE TABLE booking (ref TEXT PRIMARY KEY, out TEXT, back TEXT)")

def ferry_system(ref: str, out: str, back: str, fault: str) -> None:
    if fault == "before saving":
        raise TimeoutError
    db.execute("INSERT INTO booking VALUES (?, ?, ?)", (ref, out, back))
    if fault == "after saving":
        raise TimeoutError

def book(ref: str, out: str, back: str, fault: str, can_look: bool) -> str:
    try:
        ferry_system(ref, out, back, fault)
        return "booked"
    except TimeoutError:
        if not can_look:
            return "unknown"
        found = db.execute("SELECT 1 FROM booking WHERE ref = ?", (ref,)).fetchone()
        return "booked" if found else "not booked"

SAY = {"booked": "It's booked. The details come by text message.",
       "not booked": "That didn't work, nothing is booked. Shall I try again?",
       "unknown": "I can't see yet if it was saved. You'll get a text by six."}

for ref, fault, can_look in (("call1-v3", "before saving", True),
                             ("call2-v3", "after saving", True),
                             ("call3-v3", "after saving", False)):
    print(SAY[book(ref, "2027-08-03", "2027-08-04", fault, can_look)])
```

```text
That didn't work, nothing is booked. Shall I try again?
It's booked. The details come by text message.
I can't see yet if it was saved. You'll get a text by six.
```

The model gets one of three words and a fixed sentence. The reference contains the draft version, so a retry of the same draft hits the same row. Two cautions. With a slow system, "not found" may mean "not yet", so look again later before you say "nothing is booked". And while the answer is unknown, don't book a changed draft: its new reference could create a second trip.

## Pitfalls and interview traps

> [!TRAP]
> **"The caller said yes."** To what? A yes belongs to one version of the details that was played in full. Any edit after it makes it worthless.

> [!TRAP]
> **Letting the model repair a contradiction.** "Tuesday the fifth" doesn't exist this month. A helpful model picks the Tuesday or the fifth and doesn't mention it. Code finds the conflict, and the agent asks.

> [!TRAP]
> **Checking a new phone number with a code to the new number.** That proves only that the caller owns the phone they are holding. Use the old number, the app, or a person, and send a notice to the old contact.

> [!TRAP]
> **"I'm sorry, there was a problem" after a timeout.** The caller calls again and books a second time. Say if it's done, not done, or not yet known.

> [!SENIOR]
> Decide with the client which actions the agent will never finish by voice. For a new bank account, the agent collects nothing and sends the person to the app. A short list of such actions removes most of the fraud risk, and it's easier to defend than a clever check.

## Interview questions

### Q1. In a voice agent that books or changes something, what does the model decide, and what does your code decide?

The model handles the language. It understands the wish, chooses the next question, and proposes edits to a form, such as "return day: the fourth".

Code owns the form. It knows which fields are needed, checks the values, remembers what was read back, and calls the booking system. It also decides which sentence about the result may be spoken.

I separate them because a clumsy question costs a few seconds, and a wrong state costs a booking. And I can test the second half with normal unit tests, without sound and without a model.

### Q2. The voice agent reads back a trip with two dates, and the caller says "No, the fourth." How do you handle that?

The caller has given a value without a field, and two fields can take it. So the agent must not choose.

Code remembers which fields were in the last sentence. If only one of them is a date, the correction is clear, and I change that one. Here there are two, so the agent asks a short question: "The way out or the way back?"

After the change, the agent says the field together with the value: "Back on Wednesday the fourth." If I got it wrong, the caller can hear it. "Okay, the fourth" would hide the mistake.

The form has a version number, and the change increases it. So an earlier yes doesn't count any more, and the full details are read back again before booking.

### Q3. How often should a voice agent repeat what it has understood?

In full only once, right before something is saved. On the way, I put the value into the next question: "Wednesday the fourth, with a car?" The caller can correct it, and it costs no extra turn.

I confirm a long number at once, because the next steps depend on it. And if the speech recognition is unsure, I ask about that value.

If I repeat after every word, people stop listening. Then they say yes to the final read-back without hearing it.

I measure it from both sides: the length of calls, and the bookings that are changed within a day.

### Q4. How would you take an email address and a person's name over the phone?

I try not to take the email address by ear. The agent sends a text message with a link, and the person types it. If that's impossible, the agent spells it back with words, and the first email contains only a confirmation link.

For the name, I first look at what I have. If the phone number belongs to two customers, I ask which one it is. The search uses similar sound and spelling, because "Meier" has several forms.

If the name is new, I save what was heard and mark it as not checked. For a table booking that is enough. For a contract or a flight ticket, it must match a document, so the person types it.

### Q5. What is wrong with this voice agent for orders?

```text
Tools: save_field(name, value)   writes directly into the order
       finish()                  marks the order as confirmed
Prompt: "Ask for order number, new date and address. Repeat every answer.
         Call finish() when the customer agrees. If a tool fails, apologise
         and tell them it will be fine."
After the call: a model writes the confirmation from the transcript.
```

`save_field` changes the real order during the talk. If the caller hangs up after the new date, the order is half changed. I want a draft, and one write at the end.

`finish()` trusts the model that the customer agreed, and nobody checks to what. Code must compare the yes with the version that was read back.

There's no check of the caller, although an address change is a classic fraud.

"It will be fine" is a lie. The agent has to say done, not done or not known.

And a confirmation from the transcript can contain a date that was corrected later. It has to come from the saved order.

### Q6. The caller has said yes, and the booking system doesn't answer. What does your voice agent say and do?

First a true sentence: "I'm booking it now." If no answer comes in a few seconds, I have three possible situations: saved, not saved, or not known.

Every attempt carries a reference that my code created from the call and the version of the details. I look for this reference. If it's there, it's booked. If not, the first request may only be slow, so I try again with the same reference. The system accepts each one only once, so there's no second booking.

If I can't look, the agent says so: "I can't see yet if it was saved. You'll get a text message by six." Then a job in the background finds out and sends it, and a person gets the case if the job fails.

I never allow "Sorry, please call again later", because then I may have two bookings.

### Q7. Would you recognise customers by their voice?

No. A voice can be copied from a short recording, and many people have recordings of themselves online. The 2025 NIST guideline for US government logins says that voice comparison must not be used. Amazon ended Voice ID, its service that recognised callers by voice, in May 2026.

I also don't replace it with "what's your date of birth?". Such facts are known to relatives and are in leaked data.

I'd choose the check by the action. A new booking needs none. For reading private data or cancelling, I send a code to the number that is already saved, with the action in the text. For a new phone number or bank account, a text isn't enough, because a number can be stolen with a SIM swap. The customer confirms in the app or talks to a person.

And a stored voice profile is biometric data, so it brings legal duties too.

### Q8. Callers switch between two languages within one call. What do you have to design for?

Recognition first. Not every speech service handles two languages in one stream, and street names or brands often come from the other one. I test this with real sentences, because a demo in each language alone doesn't show it.

Then the behaviour. The agent changes language after a full sentence, not after "okay". If it isn't sure, it asks which one the caller prefers.

Then the state. Dates, amounts and choices are stored in a neutral form, so a switch in the middle loses nothing.

And the sentences that count, such as the read-back and emergency text, are fixed for each language and checked by somebody who speaks it. The words for yes and no belong to that.

I report the success rate per language.

### Q9. After each call, a model summarises the transcript for the staff and the customer. What is the risk, and what do you do?

The transcript contains everything that was said, also what was wrong. A caller says the fifth, then the fourth, then asks about a dog. The summary may pick the fifth, or write "dog booked" because someone talked about it.

I split it. Facts come from the saved booking and the tool results: day, price, reference, what failed. A template turns them into the message for the customer.

The model writes only what isn't in the system, such as "worried about seasickness, asked for a cabin near the middle". It's marked as a machine note, and a colleague can listen or read the lines behind it.

As a test, code compares each date and amount in the summary with the database, for every call.

### Q10. In 8% of calls, the voice agent talks about the wrong order. Speech recognition is already good. What do you do? (Senior)

I look at the path from the ear to the record. Often one digit is wrong, and the wrong number exists, so the lookup succeeds. The error isn't noticed by any part of the system.

Quick fixes first. The agent checks if the order belongs to the calling number. If not, it says something harmless from the order, like the day, and asks. It must not read out a stranger's name. For long numbers, the keypad is offered at once.

Then I avoid the question: "You have one open order from Monday. Is it about that?"

The lasting fix is a check digit in new order numbers, so a wrong digit is recognised before the lookup. It helps human colleagues too.

I'd measure the share of calls with a wrong order before and after.

### Q11. When should a voice agent give up, and how do you know that your rule is right? (Senior)

After two failed attempts at the same thing, at the first clear wish for a person, or when a tool fails twice. Before that, it changes the method: keypad, a link, a choice between two options.

Giving up is a designed ending. The caller hears what is done, what isn't, and what happens next. The form goes to the colleague with everything that was already collected.

To check the rule, I look at both sides. I listen to calls that were given up: how many would have worked with one more try? And at long calls that finished: how many people were annoyed, called again, or had their booking changed the next day?

## Problem solving

### Problem 1: Move a delivery and change the number

A caller wants a sofa delivered on another day. She adds: "And I have a new phone number, please use that one." Design the steps.

#### Solution

These are two actions with different risks, so don't put them behind one yes.

1. **Find the order** by the calling number, or by order number with the keypad.
2. **Check the caller** with a code to the saved number. She says that this phone is gone, so the code can't work. The agent doesn't look for a weaker check.
3. **Move the day?** A thief gains little from another day, but the customer could miss the delivery. With the order number and the postcode, the shop may allow it. This is the shop's decision, and it's written down.
4. **The number isn't changed by voice.** She does it in the app, or a colleague calls back after another check. The driver gets a note: "new number given on the phone, not checked".
5. **Read back** only what will happen: "Delivery on Thursday the fifth, between eight and twelve. Your phone number is not changed yet."
6. **Notice** to the old number and the saved email address. If somebody else has called, the real customer finds out today.

## Recap

- The conversation may jump. The form behind it belongs to code: fields, checks, version, what was confirmed.
- "No, the fourth" has no field. If two fields fit, ask, and always repeat the value together with its field.
- Small confirmations live inside the next question. The full read-back comes once, and any later change makes the yes invalid.
- A check digit turns a misheard number from "found, but a stranger's" into "please say it again".
- Weekday and date check each other. Code finds the conflict, not the model.
- A booking has three results: done, not done, not known. The agent says the true one.
- To move something, get the new one first, then release the old one.
- A voice proves nothing. Choose the check by the action, use contacts that were saved before, and name the action in the code message.
- After two failures, change the method or hand over, with the form.
- Facts in the summary come from the records, never from the transcript.
