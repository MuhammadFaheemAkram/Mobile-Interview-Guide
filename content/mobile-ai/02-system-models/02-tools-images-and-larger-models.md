---
title: "Tools, Images and Larger Models on iOS"
summary: "Two courts booked for one sentence: tools that propose before they act, choices built at run time, photos in a prompt, and what really changes when a larger model stands behind the same API."
level: senior
tags: [ai, ios, swift, tools, multimodal, private-cloud-compute]
checked: 2026-12-31
---

## Overview

A sports hall has an app with an assistant. A member types: "A court on Thursday at seven or eight, whatever is free." Both are free. The log of the tool calls:

```text
bookCourt  slot=thu-19-c2   started 18:02:11.310   ok
bookCourt  slot=thu-20-c2   started 18:02:11.311   ok
```

Two calls in the same moment, two bookings, two confirmation mails. The tool did exactly what it was told. The model had simply understood "or" as "both", and the framework may run tool calls side by side.

A bad summary can be read and ignored. A bad booking has to be cancelled. So with tools, the question changes from "is the answer good?" to "what can happen if the answer is bad?"

This page is about the step after the first typed answer with Apple's Foundation Models framework: tools, choices that you only know at run time, images, and the larger or foreign models that can now stand behind the same session. The general idea of tools is in the topic Tool Calling Fundamentals, and the session itself in Apple's Foundation Models in Depth.

Interviewers ask who books, what a retry does, when a photo needs no language model, and what you'd check before you swap the model.

## How it works under the hood

### A tool is a function that a stranger calls

A type that conforms to `Tool` has a name, a description, `Arguments` as a `@Generable` type, and `call(arguments:)`. The model sees name, description and schema. It decides whether to call, how often, and with which values.

Treat it like an endpoint of your server. The arguments have the right types, because generation is guided. Whether the slot exists, is free and belongs to this member is for your code to check.

Four facts about the framework shape a tool:

- **Calls can run at the same time.** A tool must be `Sendable`, so shared state belongs in an actor.
- **Every definition costs context.** Apple advises three to five tools per request, with short descriptions.
- **Results go back to the model** and cost context too. Return five short lines, not the whole table.
- **Results are text that the model reads.** If a stranger wrote a part of it, such as a club's description, it can contain instructions.

And one piece of advice from Apple saves the most work: if the model always needs a piece of information, fetch it first and put it into the prompt. A tool is for things that depend on the question.

### Look freely, propose, then act

Sort your tools into two groups. **Reading** tools can run ten times without harm. **Acting** tools change something. For those, let the model only prepare:

```mermaid
flowchart TD
  A["Request in words"] --> B["Model calls findCourts"]
  B --> C["Model calls proposeBooking"]
  C --> D["App shows offers with buttons"]
  D --> E{"Person taps?"}
  E -->|yes| F["Normal booking code"]
  E -->|no| G["Nothing happened"]
```

With this shape, the double call is harmless: the member sees two offers and taps one. The booking runs through the same code as the button on the normal screen, with the same checks and the same key against double taps.

Small actions that can be undone, such as a filter or a sort order, don't need this. Ask one question: what does the person do when this was wrong? If the answer is "swipe back", act directly. If it's "call us", propose.

### An error rolls back the story, not the world

When a tool throws, the session throws a `ToolCallError`, and the framework returns the transcript to an earlier valid state. For the model, the request never happened.

Your database isn't. Suppose the first tool adds a guest to the booking and the second one throws. The guest is added, and the model knows nothing about it. The member says "try again", and the guest is added twice.

There are three answers, and you want at least the first two:

- Acting code is **safe to repeat**: a key per intention, so the second try changes nothing.
- Expected problems are **returned as text**: "This court is taken. Search again." The model can go on. Throw only when the whole request should stop.
- `transcriptErrorHandlingPolicy` with `.preserveTranscript` keeps the story after an error. The last entry may then be incomplete.

### Forcing and forbidding tools

`toolCallingMode` has three values: `.allowed` (the default), `.required` and `.disallowed`.

`.required` is useful when an answer without data would be a guess. It has a catch: the model must call a tool each time, so it never gets to the answer unless something ends it. Apple's documentation asks for an exit, either an error thrown by the tool or a profile that switches the mode to `.allowed` after the first call.

Often the simpler design is better: call your function yourself, then ask with `.disallowed`.

### Choices that you know only at run time

A `@Generable` enum is fixed when you compile. The courts of this hall, the folders of this user or the categories of this company aren't.

`DynamicGenerationSchema` builds the type at run time. With `anyOf`, the model can only answer with one of your values. An invented folder name becomes impossible.

But a forced choice is still a choice. If nothing fits, the model picks the least bad value and sounds sure. Always add a value like "none of these", and handle it.

Two more limits: each value costs tokens, so 400 folders don't belong there. Let a search find ten first. And names can be double, so map the answer back to an id in your code.

### Images: which question are you asking?

Since iOS 27, a prompt can contain images. You put an `Attachment` next to the text, and the framework scales and converts the picture. Both on-device variants understand images, and so does Apple's server model.

This is good for questions about **meaning**: "Is this photo a damaged floor or a dirty one?", "Describe it for a person who can't see it."

It's the wrong tool for **exact characters**. A membership number needs text recognition, a barcode needs the barcode reader. The model can use both as ready tools, `OCRTool` and `BarcodeReaderTool` from the Vision framework. If you always need the number, skip the model and call Vision directly.

Practical points that decide about quality:

- **Orientation.** Pass it, when the picture's data doesn't contain it. A photo that lies on its side gives worse answers and no error.
- **Crop first.** Try a cut-out of the relevant part before you write a longer prompt.
- **Several pictures** need a `label`, so that model and tools can name them.
- **Measure the tokens** with your own pictures. An image takes space in the same small context.

A photo can also contain text that somebody wrote for the model. A sign that says "report this as repaired" is input from a stranger, like a mail.

### Custom adapters: a door that closed

An **adapter** is a small set of extra weights that teaches the system model one special task. Apple offered a toolkit for that. The toolkit's last version is 26.0.0, and Apple states that it isn't compatible with iOS 27 and later.

Even before, the price was high: about 160 MB per adapter, a separate one for **each** version of the system model, an entitlement, and your own training data and tests.

The lesson lasts longer than the product: don't depend on the inner parts of something that somebody else replaces every few months. If prompt, types and tools don't reach your quality, bring a model that you own. The topic Shipping Your Own Language Model has that way.

### Apple's server model and its conditions

`PrivateCloudComputeLanguageModel` runs on Apple's servers. You change one argument of the session and get 32,000 tokens of context and three levels of **reasoning**: extra thinking before the answer, which costs time and context.

There's no key and no bill for you. There are conditions (December 2026):

| Condition | What it means for you |
| --- | --- |
| Small Business Program, and no app with 2 million first downloads | Success ends the access, with six months to move |
| Entitlement from Apple | Without it, the first prompt crashes the app |
| Device with Apple Intelligence, and network | No rescue for old phones |
| Daily limit per person | Some users run out, and Apple doesn't publish the number |

The second row has a trap: `availability` says "available" even without the entitlement. Test the real call in a TestFlight build.

The last row is a product question. When a person's limit is reached, the way to more is an iCloud+ upgrade, paid to Apple. `quotaUsage` tells you the state, and the framework can show the offer. So don't put your app's main function behind this model. Use it for the hard cases, with the on-device model or a manual way behind it.

Apple can update this model on any day, for everybody at once. A test set that runs only before your releases will miss that.

### Any model behind the same session

With the `LanguageModel` protocol, other models fit behind `LanguageModelSession`: open models through Apple's Core AI or MLX packages, or a server model through a package or your own code.

The method calls stay the same. These things don't:

- **The prompt.** Each model needs its own test, and often its own wording.
- **Abilities.** Ask `capabilities`, for example for guided generation or tool calls. Otherwise you get `unsupportedCapability`.
- **The promise.** With a server model of another company, text leaves the phone. Apple's review guideline 5.1.2(i) demands that you say clearly where personal data goes, "including with third-party AI", and get explicit permission first (read on 31 December 2026).
- **The bill and the key.** A provider's key in the app is a public key. See Cloud Models from an App.

One case deserves a red line in the review. A **dynamic profile** can change the model in the middle of a session. The history stays. So when you switch from the device to a server, everything that the user typed before goes along. If you said "this stays on your phone", start a new session and pass only what the person has agreed to.

> [!SENIOR]
> The best answer to "which model?" is a table with four columns: quality on our test set, share of our users who can run it, what leaves the phone, and who can take it away from us.

## Code examples

The Swift parts follow Apple's documentation of December 2026. They were compiled with Xcode 27.2 and run on a Mac with Apple's model. The part for Apple's server model was only compiled.

### A proposing tool in Swift

```swift
import FoundationModels

struct ProposeBooking: Tool {
    let name = "proposeBooking"
    let description = "Shows a free court to the person. Doesn't book."
    let desk: BookingDesk                 // an actor of your app

    @Generable
    struct Arguments {
        @Guide(description: "Slot id from findCourts")
        var slotID: String
    }

    func call(arguments: Arguments) async throws -> String {
        guard let slot = await desk.freeSlot(id: arguments.slotID) else {
            return "Unknown or taken. Call findCourts again."
        }
        await desk.offer(slot)
        return "Shown to the person. Nothing is booked yet."
    }
}
```

The last sentence matters. Without it, a model likes to finish with "I've booked your court."

### Choices from data, with a way out

```swift
func folderSchema(_ names: [String]) throws -> GenerationSchema {
    let folder = DynamicGenerationSchema(
        name: "folder", anyOf: names + ["none of these"])
    let root = DynamicGenerationSchema(name: "Filing", properties: [
        DynamicGenerationSchema.Property(name: "folder", schema: folder)
    ])
    return try GenerationSchema(root: root, dependencies: [])
}

func file(_ note: String, into names: [String]) async throws -> String? {
    let answer = try await LanguageModelSession().respond(
        to: "Choose the folder for this note:\n\(note)",
        schema: folderSchema(names))
    let name = try answer.content.value(String.self, forProperty: "folder")
    return names.contains(name) ? name : nil
}
```

### A photo with a typed answer

```swift
@Generable
enum FloorState { case clean, dirty, damaged, notAFloor, unclear }

@available(iOS 27.0, *)
func judge(_ photo: CGImage) async throws -> FloorState {
    let session = LanguageModelSession()
    return try await session.respond(
        generating: FloorState.self,
        options: GenerationOptions(samplingMode: .greedy)
    ) {
        "What is the state of the floor in this photo?"
        Attachment(photo, orientation: .right)     // from the camera data
    }.content
}
```

`notAFloor` and `unclear` are half of the feature. People photograph their shoes.

### The larger model with a way back

```swift
@available(iOS 27.0, *)
func report(on text: String, server: PrivateCloudComputeLanguageModel)
    async throws -> String {
    if server.isAvailable, !server.quotaUsage.isLimitReached {
        do {
            let session = LanguageModelSession(model: server)
            return try await session.respond(to: text).content
        } catch is CancellationError {
            throw CancellationError()       // the person left the screen
        } catch {
            // limit, network, timeout: go on with the phone
        }
    }
    return try await shortReportOnDevice(text)
}
```

This function may only be called after the person has agreed that the text goes to a server. The phone's version needs its own prompt, and the screen should say that this is the short report.

### How long do the conditions last?

Suppose an app has 1.2 million first downloads, gets 55,000 a month, and this number grows by 6 percent a month.

```python run
total, monthly, months = 1_200_000, 55_000, 0
while total < 2_000_000:
    total += monthly
    monthly *= 1.06
    months += 1
print("limit reached after", months, "months")   # -> limit reached after 11 months
print("must be moved after", months + 6)          # -> must be moved after 17
```

The replacement brings a server, a bill and a consent screen, so this belongs in the plan on day one.

## Pitfalls and interview traps

> [!TRAP]
> **"The model books only when the user clearly wants it."** Nobody enforces that. Calls can be double, early or wrong. The step that changes something belongs to a tap, or to code with checks and a repeat-safe key.

> [!TRAP]
> **A tool that throws for expected cases.** "No court free" as an error ends the request and takes the transcript back. Return a short sentence, and the model can offer Friday.

> [!TRAP]
> **`anyOf` without "none of these".** The answer is always valid and sometimes nonsense. The form can't tell you which.

> [!TRAP]
> **"Same API, so we can swap the model later."** The code can be swapped in an hour. Prompts, quality, privacy text and costs can't.

## Interview questions

### Q1. How does tool calling work in Apple's Foundation Models framework?

I write a type that conforms to `Tool`. It has a name, a short description, an `Arguments` type with `@Generable`, and a function `call`. I pass the tools when I create the session.

The model sees names, descriptions and schemas. When it needs one, it produces arguments, the framework runs my function, and the result goes back into the conversation. Then the model answers or calls another tool. It can call several at the same time.

The types of the arguments are guaranteed, the meaning isn't. So I check ids, rights and ranges in the function, as in a server endpoint. I keep the list short, three to five tools, because definitions and results use the same small context. And if I always need the data, I fetch it first and leave the tool out.

### Q2. How do you design a tool that has side effects, like a booking or an order?

I split it. The model gets a tool that finds options and a tool that shows a proposal. The real action is started by a tap, through the same code as the normal button.

The reason is that nobody guarantees the number or the moment of calls. The model can call twice for "seven or eight", or again after an error. If the tool only proposes, the worst case is one card too many on the screen.

For small actions that are easy to undo, I let the tool act, and I show an undo.

In both cases the action itself is safe to repeat, with a key per intention. And the tool's answer says exactly what happened, "shown, not booked", because otherwise the model tells the user something that isn't true.

### Q3. What happens in Apple's framework when a tool throws an error?

The session throws a `ToolCallError` with the tool and the original error. By default the transcript goes back to an earlier valid state, so the conversation forgets this request.

The danger is the difference between story and world. If an earlier tool in the same request already saved something, my database keeps it, and the model doesn't know. A second try can do it again.

So I return expected problems as text, "This court is taken", and the model can react. I throw only when the whole request should stop, for example when the user has denied a permission. Changes are safe to repeat.

There's also a policy that keeps the transcript after an error. I'd use it for longer tasks, and test that the session continues sensibly with an incomplete last entry.

### Q4. When do you send an image to a language model, and when do you use classic vision?

I look at the question. If it's about exact characters or codes, I use classic recognition: text recognition for a serial number, the barcode reader for a barcode. That's faster, works on more phones and gives a confidence value for the text.

If it's about meaning, a language model with images helps: describe the scene, decide between "dirty" and "damaged", find what's unusual.

Often both work together. Recognition reads the receipt, the model sorts the lines into a type, and code checks the sum.

I compare both on the same test photos, including dark, crooked and wrong ones.

### Q5. What is Private Cloud Compute for app developers, and when would you use it?

It's Apple's larger language model on Apple's servers, reachable through the same session API as the on-device model. It has 32,000 tokens of context and levels of reasoning. I need no key and pay nothing per request.

The conditions are strict, as of December 2026: Small Business Program, no app with 2 million first downloads, an entitlement from Apple, a device with Apple Intelligence, network, and a daily limit per person.

So I use it for hard, rare cases, such as a long document, after the on-device model has failed on my test set. I always have a second way for people who are over their limit. And I plan the exit early: if an app passes the limit or we leave the program, I have six months to move to something that I pay for.

### Q6. What is wrong with this plan?

```text
Law firm app, 1.7 million first downloads, growing.
- all document questions go to Apple's server model
- availability check at start, otherwise the button is hidden
- text in the app: "Your documents never leave your iPhone"
```

The text is false. The model runs on Apple's servers. That may be a well-protected place, but the document leaves the phone, and a law firm must know that. They probably need to check their own duties to clients first.

The main function depends on a daily limit per person that Apple doesn't publish. A lawyer with 30 documents could reach it before lunch. The availability check doesn't show that. I need `quotaUsage` and a second way.

And 1.7 million downloads are close to the limit of 2 million. The feature could lose its access within months.

I'd use a server model with a contract that the firm accepts, through our own backend, with clear consent. The on-device model can do the small jobs.

### Q7. The new session API accepts any model. Does that make models interchangeable?

The code, yes. The product, no.

What stays the same: session, prompts as an API, typed answers, tools and streaming. That's a real gain. I can test three models in an afternoon.

What changes: how well my prompt works, how long the context is, whether tools and typed answers are supported at all, the speed, and the errors. Outside the code, more changes: does text leave the phone, do I need consent, who pays, and who can change the model without asking me.

So I put the model choice in one place, keep a prompt per model, and let the test set decide. There's one trap: switching the model inside a running session takes the history along. From phone to server, that can break a privacy promise.

### Q8. Would you train a custom adapter for Apple's on-device model?

I can't for current systems. Apple's toolkit ended with version 26.0.0, and it doesn't work with iOS 27 and later.

Even when it worked, I'd have advised most teams against it. Each adapter was about 160 MB and fitted exactly one version of the system model, and Apple changes the model with system updates. So a team would train and test again several times a year, for phones on different versions.

My order is: a clearer prompt, a better type, tools for facts, smaller steps. If that isn't enough, I look at a small classic model, an own model that I can pin, or a server.

### Q9. (Senior) How do you decide between the on-device model, Apple's server model and your own backend?

I start with the task and a test set, about 100 real cases with expected results. Each candidate runs on it. If the on-device model is good enough for the easy part, I look at whether the hard cases can be recognised beforehand, by length or type.

Then I count users. How many have a phone with the system model? Apple's server model doesn't help here, because it needs the same phones.

Then data and dependence. What may leave the phone, for these customers? Who can change or end the service? Apple's conditions fit a small app well and a growing one only for a time.

I usually end with the device first, our own backend for hard cases and old phones, and Apple's server model where we qualify and a daily limit is acceptable.

### Q10. (Senior) The assistant made a wrong booking for a member. How do you handle it?

First the member: cancel it for free, confirm it in writing, and don't discuss whose fault it was.

Then I want the chain: what was asked, which tools were called with which values, what they returned, who confirmed. If we can't answer that, the missing record is my first finding. I log tool names, ids and results, and keep the person's words out unless they agree to share them.

Then the cause. Was the proposal wrong, or did the tool act without a tap? In the first case, I look at the screen: did it show court, day and time so clearly that a person could notice? In the second case, I change the design, not the prompt.

Until it's fixed, I switch off acting tools remotely and leave search on. The case goes into the test set, with "seven or eight" as a new line.

## Problem solving

### Problem 1: Sort the tools

A library app wants these tools for its assistant: `searchBooks`, `getMyLoans`, `extendLoan`, `payFine`, `openingHours`, `deleteAccount`. Decide for each: free, propose first, or not a tool.

#### Solution

| Tool | Decision | Reason |
| --- | --- | --- |
| `searchBooks` | Free | Reads only, depends on the question |
| `getMyLoans` | Free, or put it in the prompt | Short, and needed for most questions |
| `extendLoan` | Act, then show an undo | Small, expected and easy to take back |
| `payFine` | Propose, then the normal payment screen | Money needs a clear yes with the amount |
| `openingHours` | Not a tool | Three lines, always in the prompt |
| `deleteAccount` | Not a tool | Rare and final: answer with a link to the settings |

That leaves four tools, which is good for a small context. Check `extendLoan` once more: if another reader has reserved the book, the library's server must refuse, whatever the model says.

`payFine` has a hidden question: which fine? The tool takes the id of a fine from `getMyLoans`, and the server decides the amount. The model never supplies a sum of money.

## Recap

- A tool is called by a model that can be wrong, twice, or at the same time. Check arguments like a server does.
- Reading tools run freely. Acting tools propose, and a tap acts.
- An error rolls back the transcript, not your database. Make changes safe to repeat, and return expected problems as text.
- `.required` needs an exit. Always-needed data belongs in the prompt.
- Run-time choices need "none of these" and an id behind each name.
- Images are for meaning. Characters and codes belong to classic recognition.
- Adapters for the system model ended with the iOS 26 toolkit. Don't depend on the inner parts of somebody else's model.
- Apple's server model is free for small apps, with an entitlement, a daily limit per person and a growth limit.
- A new model behind the same API means new tests, and perhaps new consent. History moves along when the model changes.
