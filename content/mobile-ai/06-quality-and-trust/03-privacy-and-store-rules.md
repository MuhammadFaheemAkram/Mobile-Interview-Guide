---
title: Privacy and Store Rules
summary: "Where text leaves the phone although the model runs on it, how one data flow becomes a label, a form and a question, and what to answer when a store says no."
level: senior
tags: [mobile-ai, privacy, app-store, google-play, compliance]
checked: 2026-12-31
---

## Overview

A headache diary sorts entries with a model on the phone. The network log is clean, and the store page says "Your entries stay on your device". Then a developer opens the crash reports:

```text
JsonDecodingException: ...
JSON input: {"side":"left","note":"again, after the wine at Marta's
```

The answer of the model was cut off in the middle, so the parser failed. Its error message contains the text it couldn't read. The crash tool sent that message to a server of another company, with a device id next to it.

The library does this on purpose. In December 2026, `kotlinx.serialization` still puts the input into its messages by default, and its documentation recommends switching that off in production. Nobody had decided to send health data. Nobody had decided not to, either.

This is what privacy means for AI in apps: **the model is one box in a drawing with many arrows.** The topic Privacy and Data Handling in the AI Engineering track covers your servers, providers and deletion. This page covers the phone and the two stores. Interviewers ask:

- The model runs on the device. What can still leave it?
- What do you declare to Apple and to Google?
- Your update was rejected for sharing data with an AI service. What do you do?

This is an engineer's view, not legal advice.

## How it works under the hood

### Draw every way out

```mermaid
flowchart TD
  T["What the person types"] --> K["Keyboard app"]
  T --> M["Model, phone or cloud"]
  M --> R["Result"]
  R --> E["Errors and crash tool"]
  R --> A["Analytics"]
  R --> S["Sync and backup"]
```

Each arrow needs an answer to three questions: what goes along, to whom, how long is it kept? These are the ones that teams miss:

- **Errors.** Parsers, network libraries and your own `"failed for: $text"` put content into messages.
- **Derived facts.** An event `trigger = wine` contains no sentence, but in a headache diary it's health data. Apple says it directly: data processed only on the device isn't "collected", but if you derive something from it and send that, it counts by itself.
- **The keyboard.** The person may use a keyboard from another company. On Android, the flag `IME_FLAG_NO_PERSONALIZED_LEARNING` asks it not to learn from this field. It's a request, not a lock.
- **System helpers.** On Apple devices, Writing Tools can work on the text in your field. The modifier `writingToolsBehavior(.disabled)` switches them off for a view.
- **Backups and sync.** Drafts, chat history and a cache of prompts are files. Is this folder part of the cloud backup? Apple's guideline 5.1.3 forbids storing personal health information in iCloud.
- **Your own tools.** A trace from Apple's Foundation Models instrument stores all prompts unencrypted. It doesn't belong in a ticket.

### Two stores, two definitions

Both stores want a declaration of the data that your app collects, code of other companies included. The word "collect" doesn't mean the same.

| | Apple's privacy label | Google's Data safety form |
| --- | --- | --- |
| Only on the phone | Not collected | Not collected |
| Sent, used for the answer, not kept | Not collected | In the form, as "ephemeral" |
| Sent and kept longer | Collected | Collected |
| Shown to users | The label | The section, without ephemeral data |

For Apple, "collect" means sending data off the device **and** having access to it for longer than the request needs. For Google, sending it off the device is enough, unless it's encrypted so that only sender and receiver can read it. "Ephemeral" means only in memory and only for this request. One answer in Google's help says that it can be left out, another part says that it must be in the form. Declaring it is the safe reading. (Both pages were read on 31 December 2026.)

Now the detail that decides most AI features. Providers of cloud models usually keep requests for some weeks to find misuse. The topic Privacy and Data Handling has the numbers. So "we don't store anything" may be true for **your** server, and the text is still kept by somebody who works for you. A careful team declares it, unless a contract says that nothing is kept.

### Permission before sharing

Apple's guideline 5.1.2(i) says that you must clearly disclose where personal data is shared with third parties, "including with third-party AI", and get explicit permission first. The words about AI were added on 13 November 2025 (guidelines read on 31 December 2026). Sending data to your **own** server needs permission too, under 5.1.1(ii) and 5.1.2(i).

Google's User Data policy also covers AI services of other companies, as a note of July 2026 made clear. If people wouldn't expect the transfer, you need a disclosure inside the app and an active yes before it. The policy text alone isn't enough.

In practice, the reviewer looks for three things on the screen, **before** the first request: which data, to whom by name, and a real choice. The privacy policy must say the same. A sentence in the policy alone isn't permission.

Then come the cases after the first screen, and they're your design work:

- **No** is an answer. The app keeps working without this feature, and doesn't ask again at each start.
- **New provider, or new kind of data:** ask again. Permission was given for a sentence, and the sentence has changed.
- **Taking it back** must be as easy to find as giving it.
- **Shared text.** When somebody lets the AI read a message from a friend, the friend agreed to nothing. Send only the part that's needed.

What about Apple's own servers? Private Cloud Compute is built so that Apple can't read the requests, and it isn't a third party in the usual sense. But the text leaves the phone. So don't write "stays on your device" if this model is one of your ways. The guidelines don't mention this case (read on 31 December 2026), so describe it honestly.

### Rules for what the model writes

| Rule | Who | What it asks |
| --- | --- | --- |
| Apple 1.2 | Apps in which people create or share content, AI content included | Filter, report, block users, contact |
| Google Play, AI-Generated Content | Apps with a chatbot at the centre, or AI images, voices, videos | Prevent forbidden content, reporting **inside** the app |
| EU AI Act, Article 50 | Apps used in the EU, since 2 August 2026 | Say that it's an AI, mark generated content |

Google names what isn't covered (read on 31 December 2026): apps that only summarise existing texts, and productivity apps where AI improves a function, such as a suggested mail draft. A report button is still a good idea there. It gives you the bad answers that you'd never hear about.

For Article 50, three points for app teams:

- A chat must say at the first contact that it's an AI. The exception for obvious cases is read narrowly.
- Whoever **provides** a system that generates text, images, sound or video must mark the output so that machines can recognise it. Systems from before August 2026 had until 2 December 2026. If you offer the feature under your own name, ask a lawyer whether that provider is you.
- Help with normal editing, such as correcting grammar, is an exception. The Commission's page says that its guidelines hold the examples, so look there before you count your feature in.

### Age

There are three different ages, and people mix them up. The **store's rating** depends on what the app can show, and a model can write more than you planned. The **model's terms** may exclude children: the Gemini API may not be used in apps that are directed at people under 18 or likely to be used by them. And **laws** have their own limits for children's data. So a homework helper for 12-year-olds fails at the second point before anybody writes a prompt.

> [!SENIOR]
> Keep one table of data flows in the repository, next to the code: name, data, receiver, how long, which sentence tells the user. The label, the form, the consent screen and the policy are four views of it. When somebody adds a flow, the review sees a changed line. Without it, four texts are written by four people in four different months, and one of them is wrong.

## In practice

The Kotlin and Swift parts follow the official documentation of December 2026. The Kotlin part was run with version 1.13 of the JSON library, the Swift part was only compiled. The Python parts were run.

### From a flow to its duties

This small function is a careful reading of both stores' definitions, not a legal tool. It assumes that each flow holds personal data. In the build, a new flow without its duties stops the release.

```python run=duties
from dataclasses import dataclass

@dataclass(frozen=True)
class Flow:
    name: str
    to: str                   # who receives it, "" if it stays on the phone
    kept: bool = False        # longer than needed to answer this request

def duties(f):
    if not f.to:
        return []
    out = ["Apple label"] if f.kept else []
    out.append("Play form")
    out.append("permission" if f.to == "us" else "ask and name them")
    return out

flows = [
    Flow("model on the phone", ""),
    Flow("summary by a provider", "AI provider", kept=True),
    Flow("same, nothing kept", "AI provider"),
    Flow("JSON error with input", "crash service", kept=True),
    Flow("synced entries", "us", kept=True),
]
for f in flows:
    print(f"{f.name:22}", ", ".join(duties(f)) or "nothing to declare")
```

```text output
model on the phone     nothing to declare
summary by a provider  Apple label, Play form, ask and name them
same, nothing kept     Play form, ask and name them
JSON error with input  Apple label, Play form, ask and name them
synced entries         Apple label, Play form, permission
```

Row four is the diary from the beginning. The right repair isn't a longer consent screen. It's to stop sending the text.

### Close the leak at two places

First at the source. The option exists in current versions of the library and is marked experimental:

```kotlin
@OptIn(ExperimentalSerializationApi::class)
val json = Json {
    exceptionsWithDebugInfo = false   // drops "JSON input: ..." from messages
}
```

It isn't watertight: in version 1.13, the message still quotes an unknown enum value, an unknown key, or a text in a `Double` or `Boolean` field. So log the kind of the error, never its message.

Then at the exit, because the next library will do the same thing. Let through only what you know:

```python run=exit
ALLOWED = {"feature", "error", "ms", "tokens_in", "tokens_out",
           "device", "os", "model"}
ERRORS = {"bad_json", "context_full", "refused", "busy", "other"}

def report(event):
    """Keep known facts. Everything else stays on the phone."""
    out = {k: v for k, v in event.items() if k in ALLOWED}
    if out.get("error") not in ERRORS | {None}:
        out["error"] = "other"            # free text is never an error code
    return out

note = "again, after the wine at Marta's"
event = {
    "feature": "sort-entry", "ms": 2140, "tokens_in": 310,
    "error": f"Unexpected end. JSON input: {{'note': '{note}'}}",
    "prompt": note,
}
sent = report(event)
print(sent)
assert note not in str(sent)
```

```text output
{'feature': 'sort-entry', 'ms': 2140, 'tokens_in': 310, 'error': 'other'}
```

A list of **allowed** fields is safer than a search for forbidden ones. A filter for names and mail addresses would have let "the wine at Marta's" pass. Crashes that no code catches take another way out, so configure the crash tool as well: no message text for these error types, no screenshots, no copy of the last network requests.

### A test for the promise

Put a rare word into the feature and look for it at every exit:

```swift
@Test func diaryTextNeverLeaves() async throws {
    let exits = RecordingExits()              // fakes: network, logs, crash tool
    let diary = Diary(model: BrokenJSONModel(), exits: exits)

    await diary.add("quokka behind the left eye")

    #expect(!exits.everythingSent.contains("quokka"))
}
```

`BrokenJSONModel` is the important part. Privacy bugs live in the paths that go wrong, so run this test for each failure: broken answer, timeout, full context, no network.

### Answer a rejection

A typical message says that the app "appears to share the user's personal data with a third-party AI service" and doesn't explain what is sent and to whom. First find out which of two cases is yours.

**You do send it.** Change the app, then answer with places that the reviewer can open:

```text
Thank you. We changed this in build 412.
- Before the first use, the screen "Summaries" names the data (the text
  of the entry) and the receiver (Example AI Ltd) and asks for
  permission. Path: open any entry, tap "Summarise".
- "Not now" closes it. The app works without summaries.
- The choice can be changed under Settings > Privacy.
- The privacy policy, section 4, says the same.
A test account with sample entries is in the review notes.
```

**You don't.** Then say so, with a way to check it: "The model runs on the device. The feature works in flight mode, please try it." Put the same text into the review notes, so that the next reviewer doesn't have to ask.

Don't argue about wording, and don't resend the same build and hope for another reviewer. If you believe that the decision is wrong, there's a way to appeal.

## Pitfalls and interview traps

> [!TRAP]
> **"It's on the device, so we declare nothing."** True for the model, not for the app around it. Look at crash reports, analytics events, sync and the way that failed answers take.

> [!TRAP]
> **"We don't store anything."** Does the provider? If they keep requests for 30 days, then your user's text is kept for 30 days.

> [!TRAP]
> **A permission in the terms of use.** A line that people accept when they sign up isn't a clear question. Ask at the feature, before the first request.

> [!TRAP]
> **A cloud fallback behind an old promise.** The code changes in one line. The label, the form, the consent and the store text change with it, or the update is false on the day it ships.

> [!TRAP]
> **Quoting rules without a date.** Store rules change several times a year. Say when you read them, and open the page again before each submission.

## Interview questions

### Q1. An app uses only an on-device model. What user data can still leave the phone?

Everything around the model. Error messages can contain the model's answer, and the crash tool sends them. Analytics events can hold results, for example a category, and that can be sensitive by itself. Drafts and history may be synced or end up in a cloud backup.

Outside my code there's the keyboard, which can come from another company, and the system's own writing helpers.

So I draw all ways out and answer three questions for each: what, to whom, how long. Then I test the promise: I enter a rare word, let the model fail in every way I know, and search for that word in the network traffic, the logs and the crash reports.

### Q2. What does Apple ask for when an app sends personal data to an AI provider?

Guideline 5.1.2(i) asks for a clear disclosure where personal data is shared with third parties, including third-party AI, and for explicit permission before it happens. The words about AI came in November 2025.

I show a screen at the first use of the feature. It says which data goes, names the company, and offers a real "no". The app keeps working without the feature. The privacy policy says the same, and the choice can be changed later in the settings.

I also ask again when the sentence changes: another provider, or more data than before.

The privacy label is a separate duty. If the provider keeps the text for longer than the request needs, I declare it as collected. And I put a test account into the review notes, so the reviewer can see the screen.

### Q3. What is the difference between Apple's privacy label and Google's Data safety form for an AI feature?

They use the word "collect" differently. For Apple, data is collected when it leaves the device and somebody has access to it for longer than the request needs. For Google, leaving the device is enough.

So take a summary by a cloud model where nothing is kept. For Apple, that isn't collected data. For Google, it belongs in the form, marked as processed only for the moment, and it isn't shown to the users.

If the provider keeps requests for some weeks, it's collected on both sides. Text that never leaves the phone isn't collected on either.

I keep one table of data flows and fill in both from it. That's easier than comparing the two forms with each other, and it shows at once when a new library adds a flow.

### Q4. What is wrong with this code?

```kotlin
try {
    val answer = model.generateContent(prompt).candidates[0].text
    return json.decodeFromString<Entry>(answer)
} catch (e: Exception) {
    crashTool.log("Parse failed for: $prompt")
    crashTool.recordException(e)
    return null
}
```

It sends private text to another company, twice. The log line contains the complete prompt. And the exception itself can contain the model's answer, because the JSON library may put its input into the message.

If this app promises that the text stays on the phone, the promise breaks each time the model gives a bad answer. With small models that isn't rare.

I'd report only facts: feature, an error code from a fixed list, number of tokens, model version. I'd switch off the input in the library's messages, and add a filter that lets only known fields through.

There's a second problem: catching `Exception` also catches the cancellation of a coroutine. It has to be thrown again, or a closed screen looks like a parse error.

### Q5. Your update was rejected because the app "shares personal data with a third-party AI service". What do you do?

I first check whether it's true, with a network trace of the exact build, including libraries. People are sometimes surprised by their own app.

If it is true, I don't argue. I add a screen before the first request with the data, the name of the company and a real choice. I align the privacy policy and the label, and I answer with the path to that screen and a test account.

If it isn't, because the model runs on the device, I answer with something the reviewer can check: the feature works in flight mode. I add that to the review notes for the next time.

Afterwards I add a line to the template for pull requests: "Does this change where data goes?"

### Q6. Does a summary feature need a "report" button?

It depends on the store and on what the app is. Google's policy for AI-generated content demands reporting inside the app for apps like chatbots or image generators. It excludes apps that only summarise existing texts, and productivity functions such as suggested mail drafts. Apple's rule is aimed at apps in which people create or share content.

I'd build it anyway, small: a menu item "This is wrong" at the result. A summary can turn "not allergic" into "allergic", and I want to know that.

What it sends matters. The report should show the person the text that goes along, and let them remove it. Otherwise, a button for quality becomes a new way out for private data. Without the text, I still get the model version, the length and the kind of problem.

### Q7. What does the EU AI Act mean for an app with an AI chat?

For most apps, it's Article 50, which has applied since 2 August 2026. The app must tell people at the first contact that they're talking to an AI. I do that in the interface and not only in the terms, and also for screen readers.

The second part is about generated content. Providers of systems that create text, images, sound or video must mark the output so that machines can recognise it. Older systems had until 2 December 2026. There's an exception for help with normal editing, such as grammar.

Whether we're the "provider" depends on whose name is on the system, so I'd get a legal answer for that. My part as an engineer is to know what we generate, and to make sure that our image pipeline doesn't remove a mark that's already there.

### Q8. You ship a keyboard with AI suggestions. What is special about it?

A keyboard sees everything: messages, searches, notes in other apps. Trust is the product.

On iOS, the guidelines say that a keyboard must work without full network access and may collect user activity only to improve the keyboard itself on the device (4.4.1). So the main path has to be a model on the phone, and memory is tight, since extensions get far less than an app. A small model for the next words fits. A large language model hardly does.

If there's a function that needs a server, such as rewriting a paragraph, it starts with a tap, for this text only, after permission that names the receiver.

Nothing goes into logs. I count accepted suggestions, not words. And I respect fields that ask for no learning, which on Android is a flag of the text field.

### Q9. (Senior) How do you make sure that store declarations stay true while ten teams add AI features?

I make the data flow a file in the repository. Each entry has the data, the receiver, the storage time, the sentence shown to the user and an owner. Labels, forms and the policy are written from this file.

Then I make changes visible. The network layer allows only hosts from the list, so an unknown one fails in tests. New libraries need a look at their own privacy statement. A captured run of the main flows before each release shows what really goes out, and the difference to the last release is read by a person.

For AI features I add one test per feature: a rare word goes in, every failure is played, and the word may not appear at any exit.

Teams will still add "just one field" to an event. So there's one shared function for events, with a list of allowed fields, and changing that list needs a review.

### Q10. (Senior) Marketing wants "100% private AI" on the store page. What do you say?

I'd like to give them a strong sentence that is also true. "100 percent" and "private" can both be proven wrong by one crash report.

So I check what we can promise. If the model runs only on the phone, there's no fallback, sync is encrypted or off, and our logs carry no content, then "Your notes are read by a model on your phone. They're never sent to an AI company" is clear and stronger than a percentage.

If one function uses a server, the sentence names it: "Summaries are made on your phone. Long documents can be sent to our service if you allow it."

Then I tie the sentence to a test and to a list of releases: whoever changes the flow has to change the text. A false claim about privacy is a legal risk and a reason for rejection.

## Problem solving

### Problem 1: One release, five changes

A parenting app with notes about a child's sleep adds the following. What changes in the label, the form, the consent and the store text, which today says "Notes stay on your phone"?

1. Titles for notes, from the system model on the phone.
2. Weekly summaries from a cloud provider that keeps requests for 30 days.
3. An event `sleep_problem = yes`, found by the model, for the analytics tool.
4. A crash tool of another company, standard settings.
5. A chat for parents: "Ask about sleep".

#### Solution

| Change | Declare | Ask | Better idea |
| --- | --- | --- | --- |
| 1 | Nothing | No | |
| 2 | Label and form | Yes, with the provider's name | Try the phone model for one week's notes first |
| 3 | Label and form, as health data | Yes | Leave it out. Count the use of the feature |
| 4 | Label and form for diagnostics | Yes: Apple's 5.1.1(ii) covers usage data too | Allowed fields only, test with a rare word |
| 5 | Like 2 | Yes, and say that it's an AI | Report button, clear limits for medical questions |

The store text is false after change 2, so it has to change in the same release: "Notes stay on your phone, unless you turn on weekly summaries."

Changes 3 and 5 are the ones to discuss with the product team. Number 3 creates data about a child's health to answer a question that nobody asked yet. Number 5 needs a decision about what the chat does when a parent describes an emergency.

## Recap

- Draw every way out of the phone: errors, analytics, keyboard, backup and sync, not only the model call.
- Error messages can contain the model's text. Close the leak in the library and at the exit, with a list of allowed fields.
- A fact derived from private text is private data too.
- Apple counts data as collected when it's kept beyond the request. Google counts it when it leaves the device.
- Ask before the first request: which data, to whom, with a real no. Ask again when the sentence changes.
- Generated content brings duties: reporting inside the app, "this is an AI", machine-readable marks in the EU.
- Answer a rejection with a path that the reviewer can open, or with flight mode.
- Keep one table of flows in the repository, and test the promise with a rare word and a broken answer.
