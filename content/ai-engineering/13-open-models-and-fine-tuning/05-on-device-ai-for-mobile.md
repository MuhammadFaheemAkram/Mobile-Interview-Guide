---
title: On-Device AI for Mobile Apps
summary: "Running models on the phone: Apple's Foundation Models, Gemini Nano through ML Kit, your own model with LiteRT-LM or Core AI, Flutter bridges, and how to split work between device and cloud."
level: senior
tags: [ai, on-device, ios, android, flutter, hybrid, privacy]
checked: 2026-12-23
---

## Overview

A driver of a delivery company stands in an underground car park and wants to turn a spoken note into a clean report: which parcel, what happened, who signed. There is no network. A cloud model can't help. A small model on the phone can.

**On-device AI** means that the model runs on the user's phone. The text doesn't leave the device, no server answers, and there is no price per request.

There is a simple comparison. A cloud model is a specialist whom you call: very capable, but you need a line and you pay per call. An on-device model is an assistant in your pocket: at hand without a line, free of charge, and good for small clear jobs.

This topic is a chance in interviews for somebody with a mobile background. Few AI engineers know what happens with memory, battery and app size. Interviewers want to hear:

- which tasks fit on a phone and which don't
- what you do on devices **without** a model
- how you keep quality under control when Apple or Google changes the model
- how you decide between device and cloud, also for privacy

Platform facts here were checked in the official documentation in **December 2026**. This area changes with every system release, so check again before you build.

## How it works under the hood

### Three ways to run a model on a phone

| Way | Who brings the model | Fits |
| --- | --- | --- |
| System model | Apple or Google, part of the system | Short text tasks, first choice |
| Your own language model | You, as a download | The same model on many devices, special tasks |
| Small classic model | You, a few MB | One job: scan, classify, detect |

The third row is old and still excellent. Text recognition, barcodes or a small classifier need no language model. Core ML on Apple devices, and LiteRT or ready ML Kit functions on Android, run them. They are faster, smaller and easier to test.

### Apple: the Foundation Models framework

Since iOS 26, an app can call the language model of Apple Intelligence through a Swift API. You don't download anything and you pay nothing. The main parts are:

- `SystemLanguageModel`: the model on the device. You ask it whether it's available.
- `LanguageModelSession`: a conversation with instructions and history.
- `@Generable`: a macro that turns a Swift type into a schema. The answer arrives as your type. It's structured output, as you know it from cloud models.
- Tools, so that the model can call your Swift functions.

With iOS 27 there are two models behind the same name. Your app can't choose.

| | AFM 3 Core | AFM 3 Core Advanced |
| --- | --- | --- |
| Parameters | 3 billion | 20 billion |
| Context | 4K tokens, 8K from iOS 27.2 | 8K tokens |
| iPhones | 15 Pro, all 16, 17, 17e | 17 Pro, 18 Pro, Air, Duo |

Older iPhones have no model at all. The sizes are from Apple's documentation in December 2026, for iPhones. They have changed with a system update before, so read `contextSize` in code.

Apple also offers `PrivateCloudComputeLanguageModel`: a larger model on Apple's servers with 32,000 tokens of context. There are no keys and no bill for the developer, but conditions: membership in the App Store Small Business Program, fewer than 2 million first downloads, a special permission from Apple, and a daily limit per user.

Since iOS 27, other models can work behind the same session API too, through the `LanguageModel` protocol.

### Android: Gemini Nano and ML Kit

On Android, a system service called **AICore** holds the model **Gemini Nano** and shares it between apps. You reach it through the **ML Kit GenAI** libraries:

- ready tasks: summarise, proofread, rewrite, describe an image
- the **Prompt API** for your own prompts (`com.google.mlkit:genai-prompt`, from Android 8, API level 26)

Things to plan for:

- Only certain devices have it, mostly newer ones of the upper class. Different devices have different Nano versions, and answers differ.
- Input and output together must fit, typically about 4,000 tokens. Ask with `getTokenLimit()`.
- The model may first need a download. The status is one of four: unavailable, downloadable, downloading, available.
- Each app has a quota. `BUSY` means wait and try later. There is also a battery limit per app.
- Most calls work only while your app is in the foreground.

### Bring your own model

When you need the same model on every device, or one that you tuned, you ship it yourself:

- **LiteRT-LM** (Google): Android, iOS, desktop and more. Kotlin is stable, Swift was an early preview in December 2026.
- **Core AI** and **MLX** (Apple): run converted open models. From iOS 27 they fit behind the same session API.
- **llama.cpp**: runs GGUF files nearly everywhere.

Then size becomes your problem. Published numbers for Gemma 4 E2B with LiteRT-LM: a file of about 2.6 GB. On an iPhone 17 Pro with GPU it reads about 2,900 tokens per second and writes about 56. On the CPU it's 532 and 25. This is a top device. Most phones are slower.

Never put such a file into the app package. Download it later, only when the user wants the feature, over Wi-Fi, with progress and a way to delete it. An Apple engineer's advice at WWDC26 was to aim for language models under 1 billion parameters when you ship them yourself.

### Flutter

Flutter has no official API for the system models. You have two choices:

- **A platform channel**: a thin Swift and Kotlin layer that you own. For one or two functions this is little code.
- **A community plugin.** It covers more, and you depend on its author.

A real example of that risk: the well-known package `flutter_gemma` was marked as discontinued in 2026 and continues under the name `flutter_edge_ai`. It isn't a disaster, but it shows why your app code should talk to your own small interface and not to the plugin.

### When the device beats the cloud

| Question | Device | Cloud |
| --- | --- | --- |
| Works offline? | Yes | No |
| Very private text? | Strong point | Needs contract and consent |
| World knowledge, long documents, hard logic? | Weak | Strong |
| Same quality for all users? | No | Yes |
| Cost per request | None | Yes |
| Change the model or the rules today? | Partly | Yes |

Apple's documentation says it openly: the on-device model is good at summarising, extracting, sorting and rewriting. It isn't suitable for calculations, code or logical puzzles.

Good tasks have **short input, short output and a clear form**. "Give this note a category and a title" is perfect. "Answer questions about our 200-page handbook" is not.

### Hybrid: a router with rules

Most real products use both. The interesting part is the rule that decides.

```mermaid
flowchart TD
  A["Request"] --> B{"Private only or offline?"}
  B -->|yes| C{"Model there and text fits?"}
  C -->|yes| D["On device"]
  C -->|no| E["Manual form"]
  B -->|no| F{"Small task, model there, text fits?"}
  F -->|yes| D
  F -->|no| G["Cloud through your backend"]
```

The most important line is the one that **doesn't** exist: from the "private only" side to the cloud. If your app says "stays on your phone", a silent fallback to a server breaks that promise. Then the honest fallback is a normal form.

On Android, Firebase AI Logic has such a switch built in, with modes such as `PREFER_ON_DEVICE` and `ONLY_ON_DEVICE`. The answer tells you where it was created. In December 2026 this part was still marked experimental.

### Battery, heat and memory

- Running a language model is one of the hardest jobs for a phone. A short answer is fine. A long job makes the phone warm, and a warm phone slows down.
- Your own model of 2 GB can cause the system to close other apps, or yours. A system model is managed by the system.
- Load the model shortly before it is needed, not at app start, and release it afterwards.
- Long work, such as indexing 5,000 notes, belongs in the background while charging, where the platform allows it.

> [!NOTE]
> **Coming from mobile or backend:** treat an on-device model like the camera. It may be missing, busy or not permitted, it needs warm-up, and it differs between devices. You already build such features: check first, show a state for every case, and have a way without it.

> [!SENIOR]
> The model changes under your app without a release. Apple replaced it with iOS 26.4 and again with iOS 27, and it can't be pinned. So keep a small test set, run it on every new system version during the beta, and log the system version and device type with each result. From iOS 27, `SystemLanguageModel.default.variant` names the model, so log that too. Without this you learn about a change from reviews in the store.

## Code examples

The Swift, Kotlin and Dart parts follow the official documentation of December 2026. The Swift and Dart parts were run together in the Simulator with Apple's model. The Kotlin part was compiled with `genai-prompt` 1.0.0. An emulator has no model, so only the check for a missing one was run.

### Swift: check, then ask for a typed answer

First, every state gets its own path. `modelNotReady` is common after an update, while the system downloads the model.

```swift
import FoundationModels

enum NoteHelper { case ready, later, unsupported }

func helperState() -> NoteHelper {
    switch SystemLanguageModel.default.availability {
    case .available:
        return .ready
    case .unavailable(.modelNotReady):
        return .later          // still downloading: say "try again soon"
    case .unavailable(_):
        return .unsupported    // show the normal form
    }
}
```

On iOS 26 there is one more reason, `appleIntelligenceNotEnabled`. There you can ask the user to switch it on in Settings. According to Apple, it is always on from iOS 27.

Then the request itself. The result is a Swift value, so there is no text to parse.

```swift
@Generable
struct DeliveryNote {
    @Guide(description: "Parcel number, empty if not mentioned")
    var parcel: String
    var outcome: Outcome
    @Guide(description: "One sentence for the office")
    var summary: String
}

@Generable
enum Outcome { case delivered, refused, damaged, notHome, unclear }

func structure(_ spoken: String) async throws -> DeliveryNote {
    let session = LanguageModelSession(
        instructions: "Fill in the note. Never invent missing details."
    )
    let answer = try await session.respond(
        to: spoken, generating: DeliveryNote.self)
    return answer.content
}
```

`unclear` and "empty if not mentioned" give the model an honest way out. A small model needs that even more than a large one. A session remembers earlier requests and handles only one at a time, so a new note gets a new session.

### Kotlin: the four states

```kotlin
val model = Generation.getClient()

suspend fun summarise(note: String): String? =
    when (model.checkStatus()) {
        FeatureStatus.AVAILABLE -> {
            val response = model.generateContent(
                generateContentRequest(
                    TextPart("Summarise in one sentence:\n$note")
                ) {
                    temperature = 0.2f
                    topK = 10
                }
            )
            response.candidates[0].text
        }
        // offer the download in the UI, then collect model.download()
        FeatureStatus.DOWNLOADABLE, FeatureStatus.DOWNLOADING -> null
        else -> null            // not on this device: normal form
    }
```

Real code also catches the quota errors and returns the same "not now" result. Calling `warmup()` when the screen opens makes the first answer faster.

### Dart: one small interface

The app sees only this class. Behind it can be a channel, a plugin or your backend.

```dart
enum Availability { ready, later, unsupported }

abstract interface class NoteAssistant {
  Future<Availability> availability();
  Future<Map<String, Object?>> structure(String spoken);
}

class DeviceNoteAssistant implements NoteAssistant {
  static const _channel = MethodChannel('example.com/note_assistant');

  @override
  Future<Availability> availability() async {
    final name = await _channel.invokeMethod<String>('availability');
    return Availability.values.asNameMap()[name] ?? Availability.unsupported;
  }

  @override
  Future<Map<String, Object?>> structure(String spoken) async {
    final result = await _channel
        .invokeMapMethod<String, Object?>('structure', {'text': spoken});
    return result ?? const {};
  }
}
```

An unknown state becomes `unsupported`. So a new case in a future system version leads to the normal form and not to a crash. The Pigeon package can create the channel code for you, with types on both sides.

### How long will the user wait?

You can estimate the time from two speeds: reading the prompt and writing the answer. The speeds here are the published LiteRT-LM numbers for an iPhone 17 Pro.

```python
SPEEDS = {                      # tokens per second: read, write
    "E2B on GPU": (2878, 56),
    "E2B on CPU": (532, 25),
    "E4B on GPU": (1189, 25),
}

def seconds(prompt, answer, read, write):
    return round(prompt / read + answer / write, 1)

for name, (read, write) in SPEEDS.items():
    print(name, "| short note:", seconds(500, 60, read, write),
          "| long report:", seconds(3000, 400, read, write))
```

```text
E2B on GPU | short note: 1.2 | long report: 8.2
E2B on CPU | short note: 3.3 | long report: 21.6
E4B on GPU | short note: 2.8 | long report: 18.5
```

The short note is pleasant in every row. The long report isn't, and these are numbers of one of the fastest phones, without heat and without loading time. This little table explains better than any slogan which tasks belong on the device.

### The routing rule as a testable function

Keep the decision free of platform code. Then you can test every case. Here in Python, but the same function fits in Dart, Swift or Kotlin.

```python
from dataclasses import dataclass

@dataclass(frozen=True)
class Situation:
    private_only: bool          # we promised that it stays on the phone
    device_ready: bool
    online: bool
    prompt_tokens: int
    device_limit: int = 4_000   # read from the platform at run time
    answer_tokens: int = 400

def route(s: Situation) -> str:
    fits = s.prompt_tokens + s.answer_tokens <= s.device_limit
    if s.device_ready and fits:
        return "device"
    if s.private_only or not s.online:
        return "manual form"
    return "cloud"
```

```python
cases = {
    "short, private": Situation(True, True, True, 300),
    "short, private, old phone": Situation(True, False, True, 300),
    "long document": Situation(False, True, True, 9_000),
    "long document, offline": Situation(False, True, False, 9_000),
    "old phone, normal text": Situation(False, False, True, 300),
}
for name, situation in cases.items():
    print(f"{name}: {route(situation)}")
```

```text
short, private: device
short, private, old phone: manual form
long document: cloud
long document, offline: manual form
old phone, normal text: cloud
```

Write a test for the second case first. It protects your promise to the user, and it's the one that breaks when somebody adds "a quick fallback" later.

## Pitfalls and interview traps

> [!TRAP]
> **Building the feature for your own phone.** You develop on the newest device. Many users have none of these models. Look at the device statistics of the app before you promise the feature, and design the version without AI first.

> [!TRAP]
> **"On-device, so privacy is solved."** The model runs locally, but your app may still write the text to analytics, crash reports or a synced database. Follow the text through the whole app.

> [!TRAP]
> **Copying the cloud prompt.** A prompt with 3,000 tokens of rules doesn't fit, and a small model gets lost in it. Write a new, short prompt with one task, and split large tasks into steps.

> [!TRAP]
> **Trusting facts from a small model.** It knows little about the world and guesses with confidence. Give it the text that it should work on. Don't ask it about opening hours, medicine or law.

> [!TRAP]
> **Treating every "unavailable" the same.** "Your phone doesn't support this" and "the model is still loading" need different texts. The first is final, the second usually solves itself.

## Interview questions

### Q1. When would you run a model on the device?

When the task is small and one of these points matters: it must work offline, the text is very private, or it happens so often that a price per request would hurt. Suggesting a title for a note, sorting a message, cleaning up dictated text: these fit well.

I wouldn't do it for long documents, questions about the world, hard logic, or when all users must get the same quality. An old phone doesn't have the model at all.

So my normal design is hybrid. The device does small frequent tasks, the cloud does the hard ones, and there is always a way without AI. I decide with a test set on real devices, not with a demo on my own phone.

### Q2. How does the Foundation Models framework on iOS work?

It gives an app access to Apple's language model on the device. I check `availability`, create a `LanguageModelSession` with instructions, and send a prompt. With `@Generable` I get a Swift type back, because the framework limits what the model can write. Tools let the model call my functions.

Three limits shape the design. Only devices with Apple Intelligence have it. The context is small, 4,000 or 8,000 tokens depending on chip and system version. And the model changes with system updates.

Since iOS 27, the same session API can also use Apple's server model or models from others. So I can change the model without rewriting the feature. The prompt still needs new tests.

### Q3. And on Android?

There the model is Gemini Nano. A system service, AICore, manages it, and I use it through ML Kit: ready functions for summaries or rewriting, or the Prompt API for my own prompts.

The status check has four results, and I need a screen for each: available, can be downloaded, is downloading, not available. The variety of devices is greater than on iOS. Versions of Nano differ between phones, so the same prompt gives different answers.

There are quotas for each app, a limit for battery use, and most calls need the app in the foreground. So I use it for things that a user starts, and I handle "busy" as a normal case with a pause and a second try.

### Q4. How do you handle devices that have no model?

I design that version first. The feature must be useful without AI: a normal form, manual sorting, a simple text field. Then AI fills in the form for those who have it.

For the others there are three options. A cloud model, if the data rules allow it and the user knows. My own small model as a download, if the task is important enough. Or simply the normal form.

I check the state when the screen opens, not once at the first start, because it can change after an update or a download. And I measure how many users have which state. If only 20 percent have the model, this changes the business decision.

### Q5. How do you bring this into a Flutter app?

I define a small Dart interface with two or three functions that belong to my feature, such as `structure(note)`, not `prompt(text)`. Behind it, a platform channel calls Swift and Kotlin code. The prompts and schemas are in the native part, because they use types of the platform, or I pass them over from one common file.

For streaming I use an event channel. The Pigeon package creates typed code for both sides.

There are community plugins that wrap both system models. I'd use one for a prototype. For a product, I look at its maintenance and keep my interface in front. One popular package changed its name this year, for example. With my interface, that's a change in one file.

### Q6. What is wrong with this design?

```text
Health diary app. Store text: "Your entries never leave your phone."
- summarise() calls the on-device model
- catch any error -> send the entry to our cloud endpoint, so the
  user always gets a summary
- log prompt and answer to analytics, to improve quality
```

It breaks its promise twice. If the on-device model is missing or busy, private health text goes to a server without a question. And the analytics event sends every entry away, even when the model works locally.

Beyond trust, this is a legal problem. Health data needs special care, and the store description is false.

I'd remove the cloud path, or offer it as a clear choice: "Create the summary on our server?", with explanation and default off. The normal fallback is no summary. For quality I log only facts without content: state, duration, system version, whether the user edited or deleted the summary.

### Q7. System model or your own model: how do you choose?

The system model first. It costs no download, the system manages memory, and it uses the special hardware of the device. For short text tasks it's nearly always right.

I'd ship my own when I need the same behaviour on iOS and Android, when I must control the version, when most of my users lack the system model but have enough memory, or when I have a tuned model for one narrow job.

The price is real: a download from hundreds of megabytes to gigabytes, memory pressure, updates, and tests on weak devices. Before that, I ask whether a small classic model solves it. For "is this photo blurry?" I don't need a language model.

### Q8. How do you test an on-device AI feature?

On three levels. The code around it with a fake: every availability state, errors, empty answers, slow answers. The routing rule gets its own unit tests, especially the case "private and no model".

The quality with a test set of 50 to 100 real inputs, run on real devices with each model version. Swift tests can do that on a device. I check fields by code and read a part by hand.

And performance on a mid-range phone, not on mine: time to first token, total time, memory, and behaviour after ten requests in a row, when the phone is warm. I repeat the quality part with each system beta, because the model may be a new one.

### Q9. A new system version makes your answers worse. What do you do?

First I confirm it with the test set on both versions, and look at which cases changed. If I log system version and device type, I can see from field data how many users are affected.

Then I adjust the prompt for the new model. I may need two versions of the prompt, chosen by system version, because old systems stay in use for a long time. If no prompt helps, I send this task to the cloud for these devices where that's allowed, or switch off the AI part with a remote flag.

The remote flag must exist before that day, since an app update takes review and time. And next time I want to know it in the beta phase in summer, not in September.

### Q10. (Senior) Product wants to move all AI from the cloud to the device to save money. What do you say?

I like the question, and I'd answer with data. First the bill: which features cost what? Often one feature with long documents makes 80 percent, and exactly that one doesn't fit on a phone.

Then coverage: which share of our active users has a device with a model? If it's 30 percent, we need the cloud path anyway. Then we have two systems to build and test, for a part of the saving.

Then quality on our test set, for both device models and the cloud model.

My proposal is usually one frequent small task as a start, for example titles or sorting. We measure saving, quality and support requests for two months. After that we have a rule for which tasks move, and not an ideology.

### Q11. (Senior) How do you design the split between device and cloud for a personal assistant app?

I sort tasks by three properties: how private, how difficult, how urgent. Dictation, sorting, quick answers from local notes run on the device. Planning a trip with web search runs in the cloud. Anything in between gets a rule in the router.

The user sees and controls it: a small sign where the answer was created, and a setting "only on this device". If that is on, no path leads to the cloud, and a test proves it.

Data goes out reduced. If the cloud needs a note, only this note is sent, not the diary, and names are removed where possible. Both paths share one result format, so the UI doesn't care. And both have quality numbers of their own, because an average over both would hide a problem in one of them.

### Q12. (Senior) What does an on-device model mean for security?

The user has the device in their hands. So everything in the app package can be read: my prompts, the schema and a model file that I ship. I put no secrets there, and I don't treat a tuned model in the app as protected.

Results from the device are user input for my backend. If the app says "the model checked it, refund allowed", the server must check again.

Prompt injection exists here too: a received message can contain instructions for the model. If the model has tools, such as reading contacts or sending something, the same rules apply as in the cloud: few permissions, and a confirmation before any action. The attack is smaller because it stays on one device, but this one device contains a person's private life.

## Problem solving

### Problem 1: Which way for which feature?

Choose for each feature: system model, own model, classic model or cloud. One reason each.

1. Read the serial number from a photo of a machine.
2. Turn a dictated note into a form, offline, for a repair company that gives every technician the same phone from this year.
3. Answer questions about a 300-page safety manual.
4. Suggest a title for a private diary entry.

#### Solution

| Feature | Choice | Reason |
| --- | --- | --- |
| 1 | Classic text recognition, plus a check of the format | A solved problem, exact and fast |
| 2 | System model | One known device, short text, works offline |
| 3 | Cloud with search over the manual | Too long, and wrong answers are dangerous |
| 4 | System model, otherwise no suggestion | Private, small, nice to have |

Feature 2 is a special case: the company controls the devices, so the biggest problem of on-device AI, the variety, disappears. Test on exactly that phone, and agree on who tests each new system version.

For feature 3, ask one more question: must it work without network? If yes, the honest solution is a good offline text search that shows the original page.

### Problem 2: Split a long text

The device limit is 4,000 tokens for everything. A meeting text has 11,000 tokens. The instructions need 200 tokens, and each part summary may have up to 300. How many calls do you need, and what does the last one look like?

#### Solution

```python
import math

limit, text, rules, summary = 4_000, 11_000, 200, 300
reserve = 300                               # token counts are never exact
room = limit - rules - summary - reserve
parts = math.ceil(text / room)
final_prompt = rules + parts * summary
print("text per call:", room)               # -> text per call: 3200
print("parts:", parts)                      # -> parts: 4
print("last prompt:", final_prompt)         # -> last prompt: 1400
```

Four calls for the parts, each in a **new** session, and one call that combines the four summaries. The last prompt has 1,400 tokens, so there is plenty of space.

Cut at paragraphs or speakers, not in the middle of a sentence. Show progress ("part 2 of 4"), because five calls can take half a minute. And tell the user that details may be lost: each step of summarising removes something. If an exact record is needed, this is a task for the cloud, with the user's consent.

## Recap

- On-device AI works offline, keeps text on the phone and has no price per request. It's weaker, and not every device has it.
- Use the system model first: Foundation Models on Apple devices, Gemini Nano through ML Kit on Android.
- Availability has several states. Each needs its own screen, and the feature must work without AI.
- The context is small, 4,000 to 8,000 tokens. Read the limit at run time and split long texts.
- Your own model gives control, and costs a large download, memory and tests on weak phones.
- In Flutter, hide channel or plugin behind your own small interface.
- Write the routing rule as a pure function. Never send "private only" text to the cloud as a silent fallback.
- The model changes with system updates. Keep a test set and a remote switch.
- Classic models for scanning and detection are still the best choice for those jobs.
- The app can be opened and read by anyone. Results from the device are input that your server must check.
