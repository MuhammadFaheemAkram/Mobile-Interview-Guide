---
title: "AI in iOS Interviews"
summary: "What a senior iOS interview asks about AI today: working with coding agents and proving their Swift is right, Apple's on-device model, and a SwiftUI screen model for a streamed answer."
level: senior
tags: [ai, coding-agents, foundation-models, swiftui, streaming, senior]
checked: 2026-12-27
---

## Overview

The interviewer shares a pull request. "A coding agent wrote this last night. The build is green and the tests pass. Would you merge it?"

You scroll. A cache class with a mutable dictionary, used from two tasks. Yesterday the Swift 6 compiler refused it. Today it compiles, because the agent added two words: `@unchecked Sendable`.

The data race is still there. Only the warning light is gone.

That small scene holds most of what an iOS interview wants to know about AI. Expect two kinds of question:

- **How you work with coding agents.** What do you give them, and how do you know the result is right?
- **How you would build an AI feature.** What runs on the iPhone, what runs on your server, and what does the screen do while an answer is being written?

You don't need to be an AI engineer for this. You need to connect AI to things you already know: isolation, view lifetime, redraws and signing. The AI Engineering track has the detail.

## Working with a coding agent on iOS

An agent is only as good as the checks it can run by itself. If it can build, test and look at the screen, it can correct many of its own mistakes before you see them.

| Check | What it catches |
| --- | --- |
| Build in Swift 6 language mode | Wrong isolation, old signatures, invented APIs |
| Unit tests for the changed module | Broken behaviour |
| Preview or simulator screenshot | Broken layout, Dark Mode, large text |
| UI test on one main flow | A screen that compiles and does nothing |

`xcodebuild test` works from any agent in a terminal. Xcode also has its own MCP server, `xcrun mcpbridge`. With it, an outside agent can use Xcode's tools while the project is open there. According to the Xcode 27 release notes, agents can render previews, start simulators, tap and take screenshots.

**What agents typically get wrong here:**

- **Silenced isolation.** `@unchecked Sendable` or `nonisolated(unsafe)` makes an error disappear. Ask which lock or actor makes it true. No answer means no merge.
- **Older patterns.** There are many years of public code with `ObservableObject` and completion handlers. So a new screen may arrive in that style, inside a project that uses `@Observable`.
- **Lost lifetime.** `Task { }` in `onAppear` instead of `.task`. It works in the demo, and nothing cancels it when the view goes away.
- **Hand-edited `project.pbxproj`.** A wrong line there breaks the project or leaves a file out of the target. With Xcode's buildable folders, a new file needs no edit at all.

**What I would never hand over:** signing certificates and private keys, App Store Connect API keys, and the release button. I also read every change to entitlements and to the privacy texts in `Info.plist` myself. No test tells you that a permission wasn't needed.

> [!TIP]
> Prepare one real example of your own: what the agent got wrong, which check found it, and what you added so that it doesn't happen again. One honest story is worth more than a list of tools.

## An AI feature in the app

First decide where the model runs.

| Task | Where | Why |
| --- | --- | --- |
| Title or tags for a private note | On the iPhone | Short, private, works offline |
| Questions about a long contract | Your server | Too long for the small context |
| Chat with your company's data | Your server | Access checks, limits, logs |

"Your server" is meant literally. The app calls your backend, and the backend calls the model provider. A provider key inside the app can be extracted by anyone.

Now the classic exercise: show an answer while it is being written. Three things matter. The reading stops when the user leaves, the screen doesn't redraw for every token, and an error keeps the text that has arrived.

```swift
import Observation

@MainActor @Observable
final class AnswerModel {
    private(set) var text = ""
    private(set) var failed = false
    private var finished: String?
    private let stream: (String) -> AsyncThrowingStream<String, Error>
    init(stream: @escaping (String) -> AsyncThrowingStream<String, Error>) {
        self.stream = stream          // calls your server, never the provider
    }

    func ask(_ question: String) async {
        guard question != finished else { return }   // already on the screen
        text = ""; failed = false; finished = nil
        var waiting = "", lastPaint = ContinuousClock.now
        do {
            for try await piece in stream(question) {
                try Task.checkCancellation()
                waiting += piece
                guard .now - lastPaint > .milliseconds(60) else { continue }
                text += waiting; waiting = ""; lastPaint = .now
            }
            try Task.checkCancellation()   // a cancelled stream just ends
            text += waiting; finished = question
        } catch where !Task.isCancelled {
            text += waiting; failed = true
        } catch {}                         // the user left: nothing to show
    }
}
```

The view keeps the model in `@State` and starts it with `.task(id: question) { await model.ask(question) }`. When the view goes away, SwiftUI cancels the task. The stream ends, and with it the request, if the stream cancels its `URLSession` task on termination.

Look at `finished`. `.task` runs again each time the view appears. Without that check, coming back from a pushed screen asks the same question again, and you pay again.

This simple version loses an unfinished answer when the user leaves. If answers are long, let the server finish them and let the app resume. The Chat in Mobile Apps topic builds that version, and also closes the stream when `scenePhase` becomes `.background`.

## Pitfalls and interview traps

> [!TRAP]
> **"It compiles in Swift 6, so it is safe."** Only if nobody switched the check off. Search the diff for `@unchecked`, `nonisolated(unsafe)` and `@preconcurrency` first.

> [!TRAP]
> **Waiting for a `CancellationError`.** When the reading task is cancelled, an `AsyncThrowingStream` usually just ends, and a cancelled `URLSession` call throws `URLError.cancelled`. Code that only catches `CancellationError` shows an error, or marks half an answer as complete. Check `Task.isCancelled`.

> [!TRAP]
> **Planning around your own iPhone.** Older iPhones have no system model, and on newer ones it may still be downloading. A feature without a normal way to do the job isn't finished.

## Interview questions

### Q1. How do you use AI coding tools in your work, and how do you check what they write?

I use an agent for work with a clear finish line: a test suite, a migration that repeats, a first version of a screen. I write down the goal, the limits and how to check the result. Architecture and anything near money or login I decide myself.

The agent must build in Swift 6 mode and run the tests before it shows me anything. Then I read the diff like a colleague's pull request. On iOS I look first at isolation: did it fix the data race, or just add `@unchecked Sendable`? Then at task lifetime, retain cycles and changes in the project file. For a screen, I run it with Dark Mode and large text.

It gets no signing keys and doesn't release. And I don't merge code that I can't explain, because my name is on it.

### Q2. What can Apple's on-device model do for an iOS app, and when would you not use it?

The Foundation Models framework, since iOS 26, gives my app the language model of Apple Intelligence. It works offline, the text stays on the phone, and there is no price per request. With `@Generable` I get a Swift type back instead of text that I have to parse. It fits short jobs: a title, tags, a summary, filling in a form.

I wouldn't use it for long documents, calculations or facts about the world. The context is small, around 4,000 to 8,000 tokens, so I read the limit in code.

Before every use I check availability. Older iPhones don't have the model, and on others it may still be downloading. So the screen must work without AI. And because the model changes with system updates, I keep a small test set and run it on each beta.

### Q3. An AI answer streams into your SwiftUI chat, and scrolling stutters on an older iPhone. What do you change?

First I profile it with the SwiftUI instrument, on that older phone. It needs iOS 26 there. I expect one of two causes: too many updates, or too much work in each.

Tokens can arrive far faster than anyone reads. So I collect them and change the observed text about 15 times per second. At the end I always write the rest, so the last words aren't lost.

Then I make each update small. With `@Observable`, a view depends on what its body reads. If the whole list reads the growing text, the whole list is evaluated again. So only the last bubble reads it, and finished messages are plain values with stable ids.

If the bubble shows Markdown, I parse only that one, and only at this slower rate. I also follow the bottom only while the user is already there. Then I measure again on the same phone.

## Read next

- [The AI-Assisted Coding Round](/ai-engineering/working-with-coding-agents/the-ai-assisted-coding-round): "Solve this task with an agent while we watch."
- [What the Agent Reads](/ai-engineering/working-with-coding-agents/instruction-files-skills-and-hooks): "How does an agent learn your project's rules?"
- [Checks That Correct the Agent](/ai-engineering/working-with-coding-agents/checks-that-correct-the-agent): "How does it notice its own mistakes?"
- [On-Device AI for Mobile Apps](/ai-engineering/open-models-and-fine-tuning/on-device-ai-for-mobile): "Device or cloud, and what about old phones?"
- [Chat in Mobile Apps](/ai-engineering/ai-products/chat-in-mobile-apps): "What happens to the answer when the app goes to the background?"

## Recap

- Expect two subjects: how you work with coding agents, and how you would build an AI feature.
- Let the agent build in Swift 6 mode, test and look at a preview by itself. You still read the diff.
- Search for silenced isolation first. A quiet compiler isn't proof.
- Signing keys, App Store Connect keys and the release button stay with you.
- Use Apple's on-device model for short private jobs, your server for the rest. The provider key never goes into the app.
- For a streamed answer: `.task` for the lifetime, about 15 updates per second, one bubble that reads the text.
