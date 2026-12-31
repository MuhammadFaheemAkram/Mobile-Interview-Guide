---
title: "Apple's Foundation Models in Depth"
summary: "A session is a document that grows until it no longer fits: how to budget it, stream typed values into SwiftUI, treat each error the right way, and test the part around the model."
level: advanced
tags: [ai, on-device, ios, swift, foundation-models]
checked: 2026-12-31
---

## Overview

An app plans a week of meals for a holiday flat. In the second message the user writes: "There's no oven here." The conversation goes well until question nine, then the request fails on an iPhone 15 Pro: the context is full.

The team finds a short fix. When the error comes, start a new session with the first and the last entry of the old one, and ask again. No crash, no error in the log. And then:

```text
Day 6, dinner
Baked potatoes with herb butter
50 minutes at 200 degrees, top and bottom heat
```

The oven was in neither the first entry nor the last. The model can't know that something is missing. It takes what it sees as everything there is.

The Foundation Models framework makes the first request easy. This page is about the ninth: a **session** is a document that grows, has a fixed maximum size, and is read again for each answer. Nearly all hard questions about the framework follow from that.

Interviewers ask what happens when the context is full, how you show an answer while it's still being written, which errors deserve a second try, and how you test any of it. The topic On-Device AI for Mobile Apps has the first steps: checking availability and a first typed answer.

## How it works under the hood

### A session is a document

`LanguageModelSession` holds a **transcript**: your instructions, the definitions of your tools, every prompt, every tool call with its result, and every answer. The model has no other memory. For each request it gets the whole document and writes the next piece.

All of that counts in **tokens**, pieces of words. In English, one token is about three to four characters. In Chinese, Japanese or Korean it's about one.

The maximum depends on phone and system version (December 2026):

| iPhone | iOS 27.0 and 27.1 | From iOS 27.2 |
| --- | --- | --- |
| 15 Pro, all 16, 17, 17e | 4K | 8K |
| 17 Pro, 18 Pro, Air, Duo | 8K | 8K |

So the same conversation ends at question nine for one user and at question seventeen for another. Never write 4,096 into your code. Read `contextSize`, and measure your own parts with `tokenCount(for:)`. The first works from iOS 26.0, the second from iOS 26.4.

Measuring brings surprises: the schema of a typed answer is sent to the model and costs tokens, so do the descriptions of tools, and in a chat the model's own answers are often the biggest part.

### Instructions and prompt aren't equal

**Instructions** come from you and are set when the session starts. The **prompt** is one request. The model is trained to follow instructions more strongly than prompts.

That gives you a simple safety rule: text from users, mails or web pages never goes into the instructions. If it does, a stranger's sentence gets your authority.

Where does "no oven" belong, then? It's a fact from the user, so it goes into the prompt, in front of the actual question. Better still, make it a switch in the app. Then your code knows it too, and no transcript has to remember it.

### Typed answers have the right form, not the right content

With `@Generable`, the framework limits at each step which tokens the model may write. A broken structure is impossible, so there's no text to parse and repair.

It says nothing about truth. A field `minutes: Int` always holds a number. It may be the wrong one.

Three habits make typed answers better:

- **Guides for hard limits.** `.range(5...90)`, `.maximumCount(6)` or `.anyOf([...])` are enforced. A description is only advice.
- **A way out.** An optional field or a case `unknown`. Without it, the model must invent something, because the form demands a value.
- **Order.** Properties are written in the order in which you declare them. Put `reason` before `verdict`, and the verdict can build on the reason. The other way round, the reason only defends what's already written.

### Streaming sends snapshots

Cloud APIs mostly send small pieces that you join. `streamResponse` gives you **the whole answer so far**, again and again. You replace the old value and never append.

For a type `DayPlan`, each snapshot is a `DayPlan.PartiallyGenerated`. The macro creates it: the same properties, all optional. Fields fill up from top to bottom, in the declared order, so declare the title first if the screen shows it first.

A snapshot is for the eyes only. Don't save it, don't send it and don't enable the "Order" button as soon as `ingredients` is no longer nil. The list may still grow. Work with the final value from `collect()`.

### When the document is full

The request throws `contextSizeExceeded`, and the session stops answering. There are four ways to live with that:

| Way | Good for | What it costs |
| --- | --- | --- |
| New session per task | Forms, titles, sorting | Nothing, if tasks are independent |
| Rules, pinned facts, last turns | Guided conversations | Your code must know what matters |
| Summary, then a new session | Free conversations | One more call, details get lost |
| A larger model | Long documents | Network, conditions, another model to test |

The first row solves most features. If the user doesn't refer to earlier answers, don't keep them.

Plan the cut **before** the error. When the next prompt and a normal answer no longer fit, condense while the user is reading. And do it once, thoroughly. Small cuts after each turn change the beginning of the document each time, so the phone must read everything again. (From iOS 27, a dynamic profile can trim the history before each request with `historyTransform`. The question of what to keep stays yours.)

The cut with a summary, and what it loses:

```play
small-context-window
```

```mermaid
flowchart TD
  A["Next question"] --> B{"Fits, with room for an answer?"}
  B -->|yes| C["Ask in the same session"]
  B -->|no| D{"Do earlier turns matter?"}
  D -->|no| E["New session"]
  D -->|yes| F["Rules, pinned facts, last turns"]
  E --> G["Prewarm, then ask"]
  F --> G
```

### One error table for the whole team

Since iOS 27 the errors are split by where the problem lies: the model (`LanguageModelError`), the system's model files (`SystemLanguageModel.Error`), and your own code (`LanguageModelSession.Error`). An error thrown by a tool arrives as `ToolCallError`. On iOS 26 there's one older type, `GenerationError`, with slightly different names.

What matters is the reaction:

| Error | Try again? | Do |
| --- | --- | --- |
| `contextSizeExceeded` | Yes, shorter | Condense or split |
| `rateLimited` | Later | Wait until `resetDate`, if it has one |
| `timeout` | Once | Then offer the way without AI |
| `guardrailViolation` | No | Friendly text, let the user change the input |
| `refusal` | No | Show the explanation or a normal form |
| `unsupportedLanguageOrLocale` | No | Say so, and hide the feature |
| `assetsUnavailable` | Later | Check availability again |
| `concurrentRequests` | No | A bug in your code |
| other `unsupported...` cases | No | Also a bug: guide, content or capability |

Retrying a guardrail or a refusal with the same text wastes battery and usually ends the same way. Retrying `concurrentRequests` hides a missing disabled button.

For iOS 26, Apple's documentation says that `rateLimited` only happens when the app runs in the background. So long jobs over 500 notes need pauses and a saved position.

### A refusal has two faces

With a typed answer, a refusal arrives as an **error**. The error can even give you the model's explanation.

With a plain string, it arrives as a **normal answer**: "Sorry, I can't help with that." No error at all. An app that asks for a note title as a string will one day save a note called "Sorry, I can't help with that".

That's a good reason to ask for a type, even with only one field. It isn't a guarantee: on macOS 27.2, the sentence sometimes landed in the text field all the same. So check a title before you save it.

A **guardrail violation** is different. There, a separate safety check stopped the input or the output. If your feature transforms the user's own sensitive text, such as a diary, there's the option `permissiveContentTransformations`. It works only for plain strings, and the model may still refuse.

### Waiting, and how to hide it

A session answers one request at a time. `isResponding` is observable, so bind the button to it. For two independent jobs, use two sessions.

The first answer is slow, because the model must be loaded and your instructions must be read. `prewarm()` does both ahead of time. Apple says to call it at least one second before the request. Do it when the user starts typing, not at app start: most people may never open the feature.

The phone keeps what it has already read, as long as the beginning stays the same. So put stable text first and changing text last. From iOS 27, instructions can change between turns. Then a timestamp in the first line would make every turn slow.

### Language

One model speaks all supported languages. `supportsLocale()` tells you whether the user's language is among them. Check it next to availability.

For users outside the US, Apple documents one fixed English sentence for the instructions: "The person's locale is de_DE." And if the output must be in one language, say so, because mixed input easily gives mixed output.

> [!SENIOR]
> A strong design answers three questions per error: does the user keep their input, can they finish without AI, and do we see the case in our numbers? Most teams only answer "do we show an alert".

## Code examples

The Swift parts follow Apple's documentation of December 2026. They were compiled with Xcode 27.2 and run on a Mac with Apple's model.

### Stream a typed plan into SwiftUI

```swift
import FoundationModels

@Generable
struct DayPlan {
    var title: String
    @Guide(description: "One sentence: how this fits the kitchen")
    var fitsBecause: String
    @Guide(.maximumCount(8))
    var ingredients: [String]
    @Guide(description: "Minutes of work", .range(5...90))
    var minutes: Int
}

@MainActor @Observable
final class Planner {
    private(set) var draft: DayPlan.PartiallyGenerated?   // for the eyes
    private(set) var plan: DayPlan?                       // for the app
    let session = LanguageModelSession(
        instructions: "Suggest one simple dinner. Respect the kitchen facts.")

    func suggest(_ wish: String, facts: [String]) async throws {
        plan = nil
        let prompt = """
            Kitchen facts: \(facts.joined(separator: ", "))
            Wish: \(wish)
            """
        let stream = session.streamResponse(
            to: prompt, generating: DayPlan.self)
        for try await snapshot in stream {
            draft = snapshot.content          // replace, never append
        }
        plan = try await stream.collect().content
    }
}
```

The facts go into every prompt, so no cut of the history can remove them. `fitsBecause` stands before the ingredients on purpose.

The view shows `draft` and shows nothing for fields that are still nil. The button "Add to shopping list" is disabled until `plan` has a value.

If the view disappears, cancel the task that runs `suggest`. Otherwise the phone keeps writing for nobody. Handle `CancellationError` before the function below: it isn't a failure.

### Turn errors into four reactions

```swift
enum Reaction { case shorten, later(Date?), explain(String), bug }

@available(iOS 27.0, *)
func reaction(to error: any Error) -> Reaction {
    switch error {
    case LanguageModelError.contextSizeExceeded:
        return .shorten
    case LanguageModelError.rateLimited(let info):
        return .later(info.resetDate)
    case LanguageModelError.timeout, is SystemLanguageModel.Error:
        return .later(nil)
    case LanguageModelError.guardrailViolation, LanguageModelError.refusal:
        return .explain("I can't help with this text. Please fill in the form.")
    case LanguageModelError.unsupportedLanguageOrLocale:
        return .explain("This feature doesn't support your language yet.")
    default:
        return .bug            // log the type, show the normal form
    }
}
```

Log the case and the token numbers, never the prompt. `contextSizeExceeded` carries `tokenCount` and `contextSize`, which is exactly what you need later.

### How many questions fit?

Suppose the rules take 180 tokens, and each turn takes 480: 50 for the question, 430 for the answer.

```python run=turns
def first_failure(context, rules, per_turn, prompt):
    used, turn = rules, 0
    while used + per_turn <= context:
        used, turn = used + per_turn, turn + 1
    return turn + 1, used

for name, context in {"4K": 4_096, "8K": 8_192}.items():
    turn, used = first_failure(context, rules=180, per_turn=480, prompt=50)
    print(f"{name}: turn {turn} doesn't fit, {used} tokens used before it")
```

```text output
4K: turn 9 doesn't fit, 4020 tokens used before it
8K: turn 17 doesn't fit, 7860 tokens used before it
```

### Condense with pinned facts

The logic is pure, so it can be tested without a phone. Rules and facts always stay, then as many of the newest turns as fit, with room for the next answer.

```python run=condense
from dataclasses import dataclass

@dataclass
class Entry:
    text: str
    tokens: int

def condense(rules, facts, turns, limit, answer=430):
    room = limit - answer - rules.tokens - sum(f.tokens for f in facts)
    kept = []
    for turn in reversed(turns):
        if turn.tokens > room:
            break
        kept.insert(0, turn)
        room -= turn.tokens
    return [rules, *facts, *kept]

rules = Entry("rules", 180)
facts = [Entry("no oven in the flat", 8), Entry("2 adults, 1 child", 8)]
turns = [Entry(f"turn {n}", 480) for n in range(1, 9)]
print([e.text for e in condense(rules, facts, turns, limit=2_048)])
```

```text output
['rules', 'no oven in the flat', '2 adults, 1 child', 'turn 7', 'turn 8']
```

The limit here is half of the real context, so there's space for the next turns.

### Hooks for tests

Hide the session behind a small protocol of your own, with your feature's words:

```swift
protocol DinnerSuggesting {
    func suggest(_ wish: String, facts: [String]) async throws -> DayPlan
}
```

A fake can then return a plan, wait ten seconds or throw each error from the table. That covers the app around the model.

For the model itself, use a fixed set of inputs on real devices, one per model variant. `GenerationOptions(samplingMode: .greedy)` makes the model always choose the most likely token, so runs are easier to compare on the same model version. In Xcode, the scheme options and the Foundation Models instrument help with availability states, tokens and time to first token.

## Pitfalls and interview traps

> [!TRAP]
> **"When the context is full, I keep the first and the last entry."** This removes the error and also the facts in between. Pin what must survive in your own data, and send it with each prompt.

> [!TRAP]
> **A plain string where a type would do.** A refusal in a string looks like a normal answer and gets saved. With a type it's an error that you can handle.

> [!TRAP]
> **Using the partial answer.** Snapshots are optional, unfinished and still changing. Saving, sending and enabling buttons wait for the final value.

> [!TRAP]
> **`maximumResponseTokens` as a way to get short answers.** It cuts, it doesn't summarise. You can get half a sentence. Ask for one sentence, or set `maximumCount` on the list, and keep the token limit as an emergency brake.

## Interview questions

### Q1. What is a LanguageModelSession in Apple's Foundation Models framework?

It's one conversation with a language model. It holds a transcript: my instructions, the tool definitions, all prompts, tool results and answers. For each request, the model works on this whole document, and it has no other memory.

A follow-up question like "make it shorter" works, because the earlier answer is in the document. But the document grows with each turn, up to a fixed size.

So I choose the lifetime by feature. For titles or forms, I create a new session for each item. For a guided conversation, I keep one and plan how to condense it. A session answers only one request at a time, so two parallel jobs get two sessions.

### Q2. What happens when the context window of an on-device model is full, and what do you do?

In Apple's framework, the request throws `contextSizeExceeded`, and the session can't continue. I need a new one, and the question is what I take along.

My order is: first ask whether history is needed at all. Often it isn't, and a new session per task solves it. If it is, I keep the rules, the facts that must survive and the last few turns. For free conversations I let the model write a summary, and I accept that details get lost.

I don't wait for the error. I count tokens, and when the next turn won't fit, I condense in a quiet moment.

The dangerous part is silent forgetting. If the user said "no oven" in turn two, that belongs in my app's data and in each prompt, not only in the transcript.

### Q3. Does guided generation guarantee a correct answer?

It guarantees the form. The framework only allows tokens that fit my type, so I always get a complete value with the right fields, and hard limits such as a range or a maximum count are kept.

The content can still be wrong. An `Int` for minutes is always a number, and maybe not the right one. So I check values that matter with normal code: does the sum fit, does this parcel number exist, is the date in the future?

I also design the type for honesty. There's an `unknown` case or an optional field, or the model has to invent something. And I declare a reason before the verdict, because properties are written in order.

### Q4. How do you stream a structured answer into SwiftUI?

I call `streamResponse` with my type. The stream gives snapshots, and each one is the whole answer so far, in a version of my type where every property is optional. I assign the snapshot to an observable property, and SwiftUI draws what's there. I replace, I don't append.

I keep two properties: a draft for the screen and the final value for the app. Buttons that save or send depend on the final value only. When the screen closes, I cancel the task.

If the stream breaks in the middle, I mark what's there as incomplete, offer a retry and store nothing.

### Q5. What is the difference between a refusal and a guardrail violation?

A guardrail is a separate safety check around the model. It looks at the input and the output, and if one fails, I get `guardrailViolation`.

A refusal comes from the model itself: it decided not to answer. With a typed answer I get a `refusal` error, and it can provide an explanation. With a plain string, there's no error. The text just says "Sorry, I can't help with that", and careless code stores it as a title.

I retry neither with the same text. The user keeps their input, sees a friendly sentence and can go on by hand. If my own fixed prompt causes it, I rephrase the prompt. I count both cases without storing the text, because a rise after a system update tells me that the model has changed.

### Q6. What is wrong with this code?

```swift
let session = LanguageModelSession(
    instructions: "Summarise mails. Today is \(Date()). Mail: \(mail.body)")
Button("Summarise") {
    Task { text = try! await session.respond(to: "Go").content }
}
```

Four things. The mail text is in the instructions, and the model obeys those more than a prompt. A stranger who writes the mail can steer the summary. The text belongs in the prompt, marked as material.

The date is fixed when the session is created. If the screen stays open overnight, the model works with yesterday's date.

The button stays active. A second tap during the answer gives `concurrentRequests`, and `try!` turns that into a crash. The same crash comes for a long mail or a refusal.

And the result is a plain string, so a refusal would be shown as the summary. I'd use a small type, disable the button with `isResponding`, and sort the errors by what should happen next.

### Q7. The same prompt works on your phone and fails for some users. How do you investigate?

I first look at facts, not at the prompt: device type, system version, model variant, context size, language and the error case. These are safe to log.

With Apple's model there are at least three usual reasons. The device has a smaller context, for example 4K on an iPhone 16 with iOS 27.1 and 8K on a newer system. It has the other model variant, 3 billion parameters instead of 20 billion. Or the user's language isn't supported or gives weaker results.

Then I reproduce it on that combination, with my own test texts. The fix is usually smaller input or a shorter prompt for the small variant, not a cleverer prompt for all.

### Q8. Would you use one long session or many short ones for a batch of 500 notes?

Many short ones, one session per note. The notes don't depend on each other. In one session, the document would be full after a few notes, each answer would get slower, and note 7 would influence the tags of note 8.

I run them one after another, save the position after each note, and stop when the user leaves or the phone gets warm. In the background, the system can limit the number of requests, so `rateLimited` is a normal case: I stop and continue later.

### Q9. (Senior) How do you design a chat feature on a model with 4,000 to 8,000 tokens of context?

I'd first try to make it smaller than a chat. A form with one good suggestion needs no history.

If it has to be a chat, I treat context as a budget. A fixed part for rules and tools, a fixed part for facts from the app's own data, a reserve for the answer, and the rest for the newest turns. The numbers come from `contextSize`, not from a constant.

What matters lives in my data: the user's settings, decisions, the current object. The transcript is only for tone and references like "the second one".

My tests include long conversations with a fact from turn two that must still hold in turn twelve. That case breaks first.

### Q10. (Senior) After a system update, refusals rise from 1 to 6 percent. What do you do?

I look at where. By model variant, system version, language and feature. If it's all on the new version, the model or its safety check has changed. Apple replaces the model with system updates, and an app can't pin the old one.

First I protect users. The feature has a remote switch per system version, so I turn it off there or go straight to the manual form. Nobody loses their input.

Then I run my test set on the new version and find the pattern. Often it's one phrase in my own prompt, and a neutral wording solves it. I keep a prompt per model version, because old systems stay in use for a long time.

Afterwards I ask why users told us. The test set should run on every beta, and this number needs an alarm.

## Problem solving

### Problem 1: A budget for one screen

A travel diary suggests a title and three tags for an entry. The smallest context you support is 4,096 tokens. The rules take 150 tokens, the schema 120, the answer at most 80. Entries can have up to 20,000 characters of English text. What do you do with long ones?

#### Solution

Count carefully, with three characters per token as the bad case, and keep a reserve.

```python run=budget
context, rules, schema, answer, reserve = 4_096, 150, 120, 80, 250
room = context - rules - schema - answer - reserve
print("tokens for the entry:", room)            # -> tokens for the entry: 3496
print("safe characters:", room * 3)             # -> safe characters: 10488
print("worst entry in tokens:", 20_000 // 3)    # -> worst entry in tokens: 6666
```

About 10,000 characters are safe, and the longest entry is twice that. For a title and tags, you don't need everything. Take the first 6,000 and the last 3,000 characters, cut at paragraph ends. That's one call, and it's fast.

In the app, use `tokenCount(for:)` before sending. The estimate with characters is wrong for Japanese, where a token is about one character.

## Recap

- A session is a document with rules, tools, prompts and answers. The model knows only what's in it.
- Context is 4K or 8K tokens, depending on phone and system version. Read `contextSize`.
- Strangers' text never goes into the instructions.
- Typed answers guarantee the form. Check the content with code, and give the model a way to say "unknown".
- Streams deliver the whole answer so far. Show the draft, act only on the final value.
- Condense before the error, once and thoroughly, with pinned facts from your own data.
- Sort errors by reaction: shorten, later, explain, bug. Don't retry refusals.
- A refusal in a plain string looks like a normal answer.
- Put the model behind your own protocol, and test the real one on each variant.
