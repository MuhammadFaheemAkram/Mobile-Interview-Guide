---
title: "AI in Android Interviews"
summary: "What a senior Android interview asks about AI today: working with coding agents and proving their Kotlin is right, Gemini Nano through ML Kit, and a ViewModel that streams an answer."
level: senior
tags: [android, ai, coding-agents, gemini-nano, viewmodel, streaming, senior]
checked: 2026-12-27
---

## Overview

Monday morning. The new "smart summary" screen is live for one percent of users, and every summary is empty. In the debug build it works. All tests are green.

A coding agent wrote the network layer on Friday. It used Gson and a plain data class, with no keep rule and no `@SerializedName`. In the release build, R8 renamed the fields. The JSON says `summary`, the class now has a field called `a`, and Gson quietly leaves it `null`.

The agent did what it was asked: "make the tests pass". Nobody asked it to check the build that users get.

This is what Android interviewers want to hear you think about. Expect two kinds of question:

- **How you work with coding agents.** What do you give them, and how do you know the result is right?
- **How you would build an AI feature.** What runs on the phone, what runs on your server, and what happens to a half-written answer when Android rotates or kills your screen?

You don't need to be an AI engineer for this. You need to connect AI to things you already know: lifecycle, Flow, Gradle and R8. The AI Engineering track has the detail.

## Working with a coding agent on Android

An agent is only as good as the checks it can run by itself. Give it fast ones for every step and slow ones for the end.

| Check | What it catches |
| --- | --- |
| Compile and unit tests of one module | Wrong types, broken behaviour, in a short loop |
| Android Lint | API level mistakes, missing permissions |
| Compose preview or screenshot test | Broken layout, dark theme, large font |
| Test on a minified build | What R8 removes or renames |

Name the module in the task: `./gradlew :feature:chat:testDebugUnitTest`. If the agent runs the whole project each time, it wastes your afternoon. Google's Android CLI helps too. With it, agents can build and run the app, read the UI tree of a device and render Compose previews without Android Studio. The CLI also installs official "skills", which are short guides for current practice.

**What agents typically get wrong here:**

- **Older patterns.** The public code of many years is full of `LiveData`, XML and kapt. So you may get kapt in a module that already uses KSP.
- **Lost lifecycle.** `collectAsState()` instead of `collectAsStateWithLifecycle()`, or a scope of its own that nobody cancels. Both look fine in a demo.
- **Gradle from another year.** A version written directly into a module although you use a version catalog, or the separate Kotlin plugin although AGP 9 has Kotlin built in.
- **Edited output.** Files under `build/generated` belong to KSP and Hilt. A change there is gone after the next build.

**What I would never hand over:** the upload key and its passwords, the Play service account, and the button that raises a rollout. I also read every new permission in the **merged** manifest myself, because a new library can bring one.

> [!TIP]
> Prepare one real example of your own: what the agent got wrong, which check found it, and what you added so that it doesn't happen again. One honest story is worth more than a list of tools.

## An AI feature in the app

First decide where the model runs.

| Task | Where | Why |
| --- | --- | --- |
| Shorten or rewrite a message | On the phone | Short, private, no price per request |
| The same on a phone without Gemini Nano | Your server, or no AI | Many devices don't have it |
| Chat with your company's data | Your server | Access checks, limits, logs |

"Your server" is meant literally. The app calls your backend, and the backend calls the model provider. A provider key inside an APK can be extracted by anyone.

Now the classic exercise: show an answer while it is being written. Three things matter. The reading stops when the user leaves, the screen doesn't recompose for every token, and an error keeps the text that has arrived.

```kotlin
data class Answer(
    val text: String = "", val done: Boolean = false, val failed: Boolean = false,
)

class AnswerViewModel(private val answers: AnswerRepository) : ViewModel() {
    private val _state = MutableStateFlow(Answer())
    val state = _state.asStateFlow()
    private var reading: Job? = null

    fun ask(question: String) {
        reading?.cancel()
        _state.value = Answer()
        reading = viewModelScope.launch {
            var failed = false
            answers.stream(question)                    // your server
                .runningFold("") { all, piece -> all + piece }
                .catch { failed = true }                // keep what arrived
                .conflate()                             // only the newest text
                .collect { text ->
                    _state.value = Answer(text)
                    delay(60)
                }
            _state.update { it.copy(done = true, failed = failed) }
        }
    }
}
```

`runningFold` turns pieces into "the whole text so far". That is why `conflate()` is safe: a skipped value loses nothing, because the next one contains it. The collector takes the newest text, waits 60 milliseconds and takes the newest again.

Leaving the screen for good clears the ViewModel, and `viewModelScope` is cancelled. The repository's flow must then close the HTTP call, for example in `awaitClose`. A rotation doesn't clear the ViewModel, so the answer simply goes on.

In Compose, collect the state with `collectAsStateWithLifecycle()`, and read it only in the last bubble.

## Pitfalls and interview traps

> [!TRAP]
> **"The tests are green."** Local unit tests never run the code that R8 produced. A new library, reflection or JSON class needs one check on a minified build.

> [!TRAP]
> **`sample(60)` for fewer updates.** It looks like the right operator. But when the flow ends inside a time window, the last value is dropped, and the answer loses its final words. Use `conflate()` with a short `delay` in the collector.

> [!TRAP]
> **`stateIn` with `WhileSubscribed(5_000)` around the request.** It's a good default for data that you can load again. Here, a user who looks at another app for ten seconds comes back and starts the paid request a second time. Start the answer in `viewModelScope` from the event.

## Interview questions

### Q1. How do you use AI coding tools in your work, and how do you check what they write?

I use an agent for work with a clear finish line: a test suite, moving a module from kapt to KSP, a first version of a screen. I write down the goal, the limits and the Gradle task that proves it. Architecture and anything near money or login I decide myself.

The agent must compile, test and lint its module before it shows me anything. Then I read the diff like a colleague's pull request. On Android I look first at lifecycle: which scope, who cancels it, what happens on rotation? Then at Gradle files, new dependencies and permissions. If it touched JSON or reflection, I test a minified build, because debug hides those errors.

It gets no signing key and doesn't release. And I don't merge code that I can't explain, because my name is on it.

### Q2. How would you use Gemini Nano in an Android app, and what happens on phones without it?

Gemini Nano is Google's small language model on the device. A system service, AICore, holds it, and I call it through the ML Kit GenAI libraries: ready functions such as summarise or rewrite, or the Prompt API for my own prompt. Text stays on the phone, and there is no price per request.

I start with the status, because it has four values: available, downloadable, downloading, unavailable. Each needs its own state on the screen. Many phones don't have it, so I design the version without AI first. Depending on the privacy promise, those users get my server or simply the normal form.

Then the limits: about 4,000 tokens for input and output together, a quota per app, and calls only while my app is in the foreground. Different phones have different versions, so I test on several.

### Q3. An AI answer is streaming when the user rotates the phone. Later Android kills the app in the background. What does the user see?

These are two different cases, and my design needs both.

On rotation, the activity is recreated but the ViewModel stays. The reading runs in `viewModelScope`, so the new screen collects the same `StateFlow` and shows the text so far. If I had started it in the composable, it would be cancelled and asked again.

When the process is killed, the ViewModel is gone too. So the answer can't live only in the app. My server creates an id for it, finishes writing and saves the text. In the app I keep only that id in `SavedStateHandle`, not the text, because saved state should stay small.

When the user comes back, the ViewModel finds the id and loads the finished answer, or continues after the last event it knows. I'd test it by killing the process during an answer.

## Read next

- [The AI-Assisted Coding Round](/ai-engineering/working-with-coding-agents/the-ai-assisted-coding-round): "Solve this task with an agent while we watch."
- [What the Agent Reads](/ai-engineering/working-with-coding-agents/instruction-files-skills-and-hooks): "How does an agent learn your project's rules?"
- [Checks That Correct the Agent](/ai-engineering/working-with-coding-agents/checks-that-correct-the-agent): "How does it notice its own mistakes?"
- [On-Device AI for Mobile Apps](/ai-engineering/open-models-and-fine-tuning/on-device-ai-for-mobile): "Device or cloud, and what about quotas?"
- [Chat in Mobile Apps](/ai-engineering/ai-products/chat-in-mobile-apps): "How does a stream continue after the connection was lost?"

## Recap

- Expect two subjects: how you work with coding agents, and how you would build an AI feature.
- Give the agent one module and one Gradle task. Test a minified build before you trust it.
- Look at scopes, Gradle files and the merged manifest first. That is where quiet mistakes hide.
- The upload key, the Play service account and the rollout stay with you.
- Gemini Nano has four states and a quota. Design the version without it first.
- For a streamed answer: `viewModelScope`, the whole text so far, `conflate()`, and an id on the server for process death.
