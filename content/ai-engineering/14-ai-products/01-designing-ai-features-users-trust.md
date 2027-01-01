---
title: Designing AI Features Users Trust
summary: "How an AI feature should look and behave when it is slow, unsure or wrong: the states to design, drafts and undo, honest expectations, useful feedback, accessibility, and how to see if people really use it."
level: core
tags: [ai, ux, product, trust, accessibility, metrics]
checked: 2026-12-23
---

## Overview

A school app gets a new button: "Write to parents". The teacher types "trip moved to Friday, bring rain clothes", and a model writes a friendly letter. The model is good. After four weeks, almost nobody uses the button.

You ask three teachers. One says: "Once it wrote Thursday. I didn't see it, and 24 parents came on the wrong day." One says: "I never know if it's working or stuck." The third didn't know that the button exists.

None of these is a model problem. They are **design** problems, and a better model doesn't solve them.

The goal is not "users trust the AI". It is that users trust it **exactly as much as it deserves**. There are two ways to miss:

- **Too much trust**: people send, sign or pay without reading.
- **Too little trust**: people check everything twice, or stop using it.

Interviewers ask about this because it separates a demo from a product. For a mobile engineer it is also home ground: you already design loading, empty, error and offline states. An AI feature adds a few new ones.

## How it works under the hood

### Four facts that change the interface

| Fact about models | What the interface must do |
| --- | --- |
| Slow, and the time varies | Show progress, allow stop |
| The answer can be wrong and sound sure | Make checking cheap |
| The same request gives different answers | Keep the old version, allow undo |
| Users don't know what it can do | Show examples and limits |

If you remember one sentence for the interview, take the second row. **The cost of checking decides if a feature is useful.** If checking takes as long as doing the work, the feature saves nothing.

### First question: does this need a chat?

Many teams start with a chat box, because it is quick to build. But a chat asks the user to know what to ask, to type on a phone, and to read a long answer. Often there is something better:

| Form | Good for | Example in the school app |
| --- | --- | --- |
| Button with a fixed job | One clear task | "Write to parents" |
| Filled-in form | Free text or a photo becomes data | Letter photo to calendar entry |
| Suggestion in place | Small help while working | Three reply ideas under a message |
| Quiet work in the background | Sorting, tagging | Messages sorted by topic |
| Chat | Open questions, many topics | "What are the rules for sick notes?" |

Use chat when the user's question can't be known before. If you can write the five most frequent questions on five buttons, use buttons, with a chat behind them for the rest.

### The states you must design

A normal screen has loading, data, empty and error. An AI answer has more:

```mermaid
stateDiagram-v2
  [*] --> Waiting: user sends
  Waiting --> Writing: first text
  Waiting --> Failed: error or timeout
  Writing --> Complete: end event
  Writing --> Stopped: user taps stop
  Writing --> Failed: connection lost
  Complete --> Accepted: user keeps it
  Complete --> Corrected: user edits it
```

| State | What the user sees |
| --- | --- |
| Waiting | A true step, such as "Reading your notes", and a Stop button |
| Writing | Text that appears calmly, still stoppable |
| Complete | The result, its sources, and actions: use, edit, try again |
| Unsure | The result with the doubtful parts marked |
| Can't answer | What was searched, and the next step |
| Stopped | The partial text, marked as incomplete |
| Failed | The user's input, still there, and "Try again" |

Three mistakes are frequent. The user's own text is lost after an error. A failed answer looks like a finished one. And "Unsure" isn't designed at all, so every answer looks equally certain.

### How to show doubt

Don't show "87% sure". A model's own number is usually not a real probability, and people can't act on it. The Extraction Pipelines topic explains why.

Show doubt as **something to do**:

- Mark the field: "Date: please check". Two marked fields are read. Ten marked fields are ignored.
- Put the original next to the result: the photo of the letter above the calendar entry.
- Say what is missing: "The letter doesn't say when the bus returns."
- Let the user choose: "Friday 9 or Friday 16 October?"

Where do the marks come from? Best from checks in your code: the value isn't in the source text, the date is in the past, a required field is empty. These are facts, not feelings of a model.

### Drafts, editing and undo

The safest pattern for text is the **draft**: the model proposes, a person sends. It works only when editing is easy.

- Put the text into a **normal editor**, not into a chat bubble that has to be copied.
- Never write over the user's text without a way back. Keep the previous version, and make undo one tap.
- When the model changes an existing text, show **what** changed.
- "Try again" keeps the first version. The second one is often worse.
- Offer small corrections as buttons: "Shorter", "More formal". That is easier than a new prompt on a phone.

For **actions** (send, book, delete), undo isn't always possible. Then show the exact action before it happens, with name, date and amount. The Running Tools in Production topic covers the server side.

> [!NOTE]
> **Coming from mobile or backend:** think of the model's result as an optimistic update from a server that is sometimes wrong. You keep the old state, you show the new one as "not confirmed yet", and you can roll back.

### Expectations before the first use

People decide in the first minute. Tell them three things in few words:

1. **What it does**, with an example from their own data: "Try: which forms are still open for class 4b?"
2. **What it can't do**: "I don't see grades."
3. **That it is an AI**. In the EU, Article 50 of the AI Act has applied since August 2026: people must be told at the latest at the first contact, unless it is obvious.

Skip the five-page tour. An empty screen with three real examples that can be tapped teaches more. And don't promise "always right, 24 hours a day". Each wrong answer then counts double.

If personal data goes to a model provider, there is also a consent step. The Privacy and Data Handling topic shows one.

### Feedback you can use

A thumbs up and down is easy to build, and few people tap it. Those who do are mostly very happy or very angry. So collect two kinds:

- **What people say** (explicit): thumbs, and after "down" three or four reasons to tap: wrong fact, wrong tone, too long, didn't do what I asked.
- **What people do** (implicit): sent without change, changed a little, rewrote everything, deleted, asked again, called the office.

The second kind is there for every use, not only for a few. Save both with the id of the run, so that you can find the prompt version, the model and the sources. Feedback without this id is only a mood.

### Accessibility

AI features break accessibility in new ways:

- **Streaming and screen readers.** If each small piece is announced, VoiceOver or TalkBack talks without end. Announce "Answer is being written" once, and then "Answer ready". Let the user read the text in their own time.
- **Movement.** Text that jumps while it grows is hard to read. Don't force scrolling when the user has scrolled up. Respect "Reduce Motion", and show the text in blocks.
- **Colour.** A yellow field isn't enough. Add an icon and words, such as "Please check".
- **Text size.** Test chat bubbles, tables and source numbers at the largest font size.
- **Simple language.** Models like long sentences. Ask for short ones, and offer "Explain more simply".
- **Reaching Stop.** It must be a real button with a label, and stay in the same place.

### Is it adopted?

"4,000 answers last month" says little. Look at a **funnel** (how many people get to each step), and at the end result:

| Step | Question |
| --- | --- |
| Saw it | Can people find it? |
| Tried it | Do they understand it? |
| Accepted a result | Was it good enough? |
| Came back next week | Did it help? |

Add one number for the real goal, for example "minutes per letter", and one for harm, for example "corrections sent to parents afterwards". The first can improve while the second gets worse.

## Code examples

### One type for all states

In Dart, a sealed class makes the compiler check that you've handled every state. The mobile samples in this topic are shortened. The Swift one was run in the Simulator, the Dart one in a widget test.

```dart
sealed class DraftState {
  const DraftState(this.notes);
  final String notes; // the teacher's own words, never lost
}

class Waiting extends DraftState {
  const Waiting(super.notes, this.step);
  final String step; // "Reading your notes"
}

class Writing extends DraftState {
  const Writing(super.notes, this.text);
  final String text;
}

class Ready extends DraftState {
  const Ready(super.notes, this.text, {this.toCheck = const [], this.cut = false});
  final String text;
  final List<String> toCheck; // from the server's checks
  final bool cut; // stopped or too long
}

class Failed extends DraftState {
  const Failed(super.notes, this.partial);
  final String partial;
}
```

Every state carries `notes`. So no error can delete what the teacher typed.

### Decide which fields need a look

A parent photographs a school letter, and the app fills a calendar entry. The model also returns the words it used as **evidence**. Plain code decides which fields get a mark:

```python
from dataclasses import dataclass
from datetime import date


@dataclass
class Field:
    name: str
    value: str | None
    evidence: str = ""


def reasons_to_check(field: Field, source: str, today: date) -> list[str]:
    if field.value is None:
        return ["not in the letter"]
    reasons = []
    clean = " ".join(source.lower().split())
    if " ".join(field.evidence.lower().split()) not in clean or not field.evidence:
        reasons.append("no matching words in the letter")
    if field.name == "date" and date.fromisoformat(field.value) < today:
        reasons.append("date is in the past")
    return reasons
```

```python
letter = """The trip of class 4b is on Friday, 9 October.
We meet at 8.15 at the main gate. Please bring rain clothes."""

fields = [
    Field("date", "2026-10-09", "Friday, 9 October"),
    Field("start", "08:15", "8.15 at the main gate"),
    Field("place", "sports hall", "at the sports hall"),
    Field("end", None),
]
for field in fields:
    problems = reasons_to_check(field, letter, today=date(2026, 9, 28))
    print(f"{field.name:<6}{field.value or '-':<12}{', '.join(problems) or 'ok'}")
```

```text
date  2026-10-09  ok
start 08:15       ok
place sports hall no matching words in the letter
end   -           not in the letter
```

The parent sees two marked fields and not four. "ok" doesn't mean "surely correct": the words exist, but the model may have understood them wrongly. That is why the photo stays visible.

### Measure what people do with a draft

How much did the teacher change? `difflib` from the standard library compares two texts:

```python
from difflib import SequenceMatcher


def outcome(draft: str, final: str | None) -> str:
    if final is None:
        return "thrown away"
    same = SequenceMatcher(None, draft.split(), final.split()).ratio()
    if same == 1:
        return "sent as it was"
    return "small edits" if same >= 0.8 else "rewritten"


draft = "Dear parents, our trip is now on Thursday. Please pack rain clothes."
print(outcome(draft, draft))                                    # -> sent as it was
print(outcome(draft, draft.replace("Thursday", "Friday")))      # -> small edits
print(outcome(draft, "Trip moved, see the board in the hall."))  # -> rewritten
print(outcome(draft, None))                                     # -> thrown away
```

Look at the second line. A small edit was a **serious** mistake: the wrong day. The number shows where to look, but a person must read a sample of the edits.

### A funnel from events

```python
from collections import defaultdict

STEPS = ["seen", "tried", "accepted", "returned"]
events = (
    [(t, "seen") for t in range(40)]
    + [(t, "tried") for t in range(22)]
    + [(t, "accepted") for t in range(9)]
    + [(t, "returned") for t in range(7)]
)

people = defaultdict(set)
for teacher, step in events:
    people[step].add(teacher)

previous = None
for step in STEPS:
    count = len(people[step])
    share = f"{count / previous:.0%} of the step before" if previous else ""
    print(f"{step:<10}{count:>3}  {share}")
    previous = count
```

```text
seen       40  
tried      22  55% of the step before
accepted    9  41% of the step before
returned    7  78% of the step before
```

People who accept a result come back. The weak step is between "tried" and "accepted", so the answers need work, not the button. Count people, not clicks: one enthusiastic teacher can produce half of all clicks.

### Tell the screen reader once

```swift
struct DraftStatus: View {
    let phase: Phase            // .writing, .ready or .failed
    let text: String

    var body: some View {
        VStack(alignment: .leading) {
            Text(text)
                .accessibilityHidden(phase == .writing)
            if phase == .writing {
                ProgressView("Writing the letter")
            }
        }
        .onChange(of: phase, initial: true) { _, new in
            let message = switch new {
            case .writing: "Writing the letter"
            case .ready: "Letter ready. Please check it."
            case .failed: "The letter is not complete. You can try again."
            }
            AccessibilityNotification.Announcement(message).post()
        }
    }
}
```

In Flutter, put the short status text into `Semantics(liveRegion: true, ...)`, and wrap the growing text in `ExcludeSemantics` until it is complete.

## Pitfalls and interview traps

> [!TRAP]
> **"A small line says that AI can make mistakes, so we're covered."** Everybody ignores that line after the first day. It doesn't make checking easier. Mark the two doubtful fields instead, and show the source.

> [!TRAP]
> **Asking for confirmation every time.** After the tenth "Are you sure?" people tap without reading. Ask only before actions that cost money, reach other people or can't be undone.

> [!TRAP]
> **Hiding errors behind a friendly sentence.** "Sorry, I didn't understand" for a server timeout sends the user to write the question again, five times. Separate "I don't know" from "Something is broken".

> [!TRAP]
> **Reading thumbs as quality.** If 3% of people vote, you see the loudest 3%. Use the comments to find problems, and use behaviour and a test set to measure quality.

> [!TRAP]
> **Making it sound human to seem friendly.** A name and jokes raise expectations that the system can't meet, and the first silly mistake feels worse. Friendly and clear is enough.

## Interview questions

### Q1. What makes users trust an AI feature?

That it behaves predictably, and that they can check it cheaply. Being right most of the time isn't enough, because one wrong answer that looked certain destroys a lot of trust.

So I show where a result comes from, I mark the parts that need a look, and I let people edit and undo. If the system doesn't know, it says so and offers a next step.

And I aim for the right amount of trust, not for the maximum. If users accept 100% of the drafts without a change, I become nervous: maybe nobody reads them any more.

### Q2. When is a chat the wrong interface?

When the task is known. If a parent wants to report a sick child, a form with two fields is faster than a conversation with five messages. It is also cheaper, works offline and can't misunderstand.

Chat fits when questions are open and we can't list them, or when the user must refine something step by step.

Often the best answer is a mix: buttons for the frequent tasks, a text field for the rest, and the chat can open the normal form with the fields already filled in. Then the user checks the data in a form that they know.

### Q3. Which states do you design for an AI answer?

Waiting, writing, complete, unsure, can't answer, stopped and failed. A normal screen has perhaps four, so designers often forget three.

"Unsure" needs its own look, or every answer seems equally certain. "Can't answer" is not an error: the system worked, and there is just no answer in the documents. "Stopped" keeps the partial text with a clear mark.

In code I model it as a sealed class or an enum with values, so the compiler finds a missing case. And every state keeps the user's input, because losing the typed text is what people forgive least.

### Q4. How do you show that the model isn't sure?

Not with a percentage. The number a model gives about itself is usually not reliable, and "82%" doesn't tell the user what to do.

I turn doubt into a small task: this field needs a look, here is the line in the letter it came from. The marks come from checks in code: the quote isn't in the source, the total doesn't match, the date is in the past.

I also watch how many marks we show. If half of the fields are yellow, people stop looking. Then either the checks are too strict, or the feature isn't ready.

### Q5. How would you design editing for generated text?

The result goes into a normal editor, because it is a draft that belongs to the user. Regenerating keeps the older versions, and undo is one tap.

If the model changes a text that the user wrote, I show the changes and let them accept or reject. For quick corrections I offer buttons such as "shorter". Typing a new instruction on a phone is slow.

On save I store the draft and the final text with the run id. The difference between them is the best quality signal I have, because it exists for every use and nobody has to tap a thumb.

### Q6. What is wrong with this design?

```text
Screen: "Ask our smart assistant anything!"
- While waiting: a spinner over the full screen
- Answer: plain text, then the line "AI can make mistakes"
- On error: "Oops! Please try again later." (the text field is cleared)
- Feedback: 5 stars
```

"Anything" is a promise that nobody can keep, and it gives no idea what to ask. I'd show three real example questions and say what it can't do.

The spinner blocks the app and has no stop. The answer has no source, so the user can't check it, and the warning line only moves the responsibility to them.

After an error the question is gone. That's the worst part. And five stars don't tell me what was wrong. A thumbs down with three reasons, linked to the run, gives me something to fix.

### Q7. How do you make a streamed answer accessible?

The main risk is a screen reader that reads every small piece, or restarts all the time. So I hide the growing text from it, announce once that the answer is being written, and announce again when it's ready.

Visually, I update in calm steps, not for each token. I don't move the scroll position if the user has scrolled up. With "Reduce Motion", I show whole paragraphs.

Marks for uncertain values use an icon and text, not only colour. And I test the largest font size and the Stop button with VoiceOver and TalkBack on a real phone. Automatic checks don't find these problems.

### Q8. How do you collect feedback that helps you improve?

I use behaviour first: sent unchanged, edited, rewritten, thrown away, asked again. It's there for every use. Then thumbs with a few reasons to tap, and one optional text field.

Each signal is stored with the run id. From there I reach the prompt version, the model, the sources and the input. A "wrong fact" that I can't connect to a run is useless.

Once per week, somebody reads 30 bad cases and sorts them by cause. The clear ones go into the test set, without personal data. I tell users what we fixed. Otherwise they stop giving feedback.

### Q9. How do you measure if an AI feature is a success?

I decide the goal before building, for example: a letter to parents takes 3 minutes and not 10. Then I look at three levels.

First the funnel: seen, tried, accepted, used again next week. It shows where we lose people. Second, the goal itself, compared with a group that doesn't have the feature. Third, harm: corrections sent afterwards, complaints, support calls.

I'm careful with the number of answers. It goes up when the feature is useful, and also when people have to ask three times. And I add the cost per accepted result, because a feature can be loved and still lose money.

### Q10. (Senior) Teachers accept 98% of the drafts without any change. Is that good?

I don't know yet. It can mean that the drafts are excellent, or that nobody reads them. People get used to a system that is mostly right and stop checking. This is called **automation bias**.

I'd measure it: take 100 accepted drafts and let a person compare them with the notes. If 1 is wrong, fine for a harmless text. If 5 contain a wrong date, we have a real problem, and the acceptance rate has hidden it.

Then I'd change the design, not write a warning. For example, date and place are shown as separate fields above the text, taken from the notes, and the teacher confirms those two. That needs five seconds and catches the expensive mistakes.

### Q11. (Senior) The product manager wants an assistant with a human name and photo, and no hint that it's an AI. What do you say?

I'd say no to hiding it, and explain why in business terms. In the EU, telling people is the law. Elsewhere it's still a risk: when people discover it later, they feel tricked, and they doubt everything they were told before.

It also makes the product worse. If people think they're talking to a person, they write long stories, expect memory and feelings, and get angry in a different way.

I'd offer what the manager probably wants: a friendly tone, a clear name such as "School assistant", and a visible way to reach a real person. Then I'd test both versions for one number, solved requests, not for how nice they look.

### Q12. (Senior) The model takes 20 seconds, and it can't get faster this quarter. What do you do in the interface?

First I ask if anybody must wait. Perhaps the work can start earlier, when the user opens the screen, or it can run in the background with a notification.

If they have to wait, I show real steps: "Reading 4 documents", "Writing". I stream if a partial result is useful. I show what I have immediately, for example the original letter and the calendar entry from the database, and I let the user continue elsewhere in the app without losing the result.

I don't fake progress. A bar that stops at 99% costs more trust than an honest "about 20 seconds". And I'd measure how many people leave before the end, because that number gets us the time to fix the real cause.

### Q13. How do you introduce the feature to existing users?

At the moment they need it. When a teacher opens the normal letter form, a small button "Write a draft for me" is worth more than a tour after the update.

The first use has an example from their own data and one sentence about the limits. If data goes to a provider, the consent comes here, with a real "not now", and the normal way keeps working.

I start with a small group and read what they do before I open it for all. Old habits are strong, so I never remove the old way in the same release. If the feature is good, the numbers show it, and nobody feels forced.

> [!SENIOR]
> When you present an AI feature in an interview, describe the bad day without being asked: the wrong date, the lost connection, the question that isn't covered. Then say how the interface handles each one. Most candidates only show the good case.

## Problem solving

### Problem 1: Replace a chat

A library app has a chatbot. The logs of one month show: 45% "How long can I keep this book?", 25% "Is this book available?", 15% "Extend my loan", 15% everything else. Answers take 6 seconds. Propose something better.

#### Solution

The first three groups are known questions with known answers in the database. They don't need a model:

| Need | New design |
| --- | --- |
| Loan time | Return date shown on each borrowed book |
| Availability | Status on the book page, with "Notify me" |
| Extend a loan | One button, with undo |
| The rest | Text field "Ask the library", with three example questions |

85% of the requests become instant, cost nothing and are always right. The model works only on the 15% where it adds something.

How to prove it: compare the time until the task is done, the number of phone calls to the library, and the cost per month, before and after. Say it honestly in the interview: the best AI improvement here was to remove most of the AI.

### Problem 2: Read the numbers

"Write to parents" was used by 200 teachers. 1,000 drafts: 300 sent unchanged, 350 with small edits, 150 rewritten, 200 thrown away. Writing by hand takes 10 minutes. Reading and checking a draft takes 2 minutes, small edits add 1. After a rewrite or a throw-away, the full 10 minutes come on top of the 2. How much time does the feature save?

#### Solution

```python
by_hand = 10
minutes = {"unchanged": 2, "small edits": 3, "rewritten": 12, "thrown away": 12}
count = {"unchanged": 300, "small edits": 350, "rewritten": 150, "thrown away": 200}

total = sum(count[k] * minutes[k] for k in count)
print(total / 1000)                             # -> 5.85
print(f"{1 - total / (1000 * by_hand):.0%}")    # -> 42%

bad = (12 - 10) / ((12 - 10) + (10 - 2.5))
print(f"{1 - bad:.0%}")                         # -> 79%
```

The average falls from 10 minutes to about 6, so the feature saves 42% of the time. That is good, although 35% of the drafts failed.

The last line is a useful way of thinking: a good draft saves about 7.5 minutes, a bad one costs 2. So the feature stays positive until about 79% of all drafts are bad. Cheap checking makes a feature strong even with an average model.

But the sum hides the risk. One letter with a wrong day costs 24 families a morning. Time saved and harm are two numbers, and you need both.

## Recap

- Aim for the right amount of trust: neither blind nor none.
- The cost of checking decides if a feature is useful.
- Chat is for open questions. Known tasks get a button or a form.
- Design seven states, and never lose the user's input.
- Show doubt as something to do, based on checks in code, not as a percentage.
- Results are drafts: a normal editor, visible changes, old versions, undo.
- Say what it can do, what it can't, and that it is an AI.
- Behaviour tells you more than thumbs. Store it with the run id.
- Announce once to screen readers, not for every piece of text.
- Measure the funnel, the real goal, the harm and the cost per accepted result.
