---
title: How to Use This Guide
summary: What a senior Android interview loop looks like, how the 19 sections of the Android track are organised, a 4-week and a 1-week study plan, a repeatable answer structure, and the meta questions that open and close most rounds.
level: core
tags: [android, kotlin, interview, study-plan, roadmap, senior]
checked: 2026-12-23
---

## Overview

A senior Android interview does not check whether you remember the order of `onStart` and `onResume`. It is a series of four to six conversations, each testing something different. Can you write correct, idiomatic Kotlin under time pressure? Do you understand what happens between a `suspend` call and the next line, between a state write and a recomposition, between the user swiping the app away and the process being killed? Can you design an app that survives flaky networks, Doze, process death and a team of twenty? Can you lead people without hiding behind "we"? Most candidates prepare for the first conversation and lose the level in the others.

This guide is built for that loop. It covers Kotlin and the runtime at the depth a senior or lead engineer is expected to know, the Java that interviewers still ask, then Android fundamentals, coroutines and Flow, the View system, Jetpack Compose, the Jetpack libraries, data, dependency injection, architecture, the build, performance, testing and delivery, and finally system design and the leadership rounds. Topics follow the same layout, so revision is predictable, and every interview answer is written to be said out loud.

This page explains how the loop works, how the Android track is organised, two study plans, a structure for answering any technical question (worked on a real coroutine question), and the meta questions that start and finish most rounds.

## How the senior Android loop works

Loops differ by company size. Startups compress everything into two or three calls, often with a take-home instead of live coding. Large product companies run every round below, sometimes in one day. Platform, SDK and infrastructure teams add a deeper round on the runtime, the build or performance.

| Round | Length | What they test | What a senior answer looks like |
| --- | --- | --- | --- |
| Recruiter or hiring manager screen | 30 min | Fit, level, motivation, salary band | A two-minute story with scope, impact and why this role |
| Kotlin and Android deep dive | 45 to 60 min | Null safety, generics, inline and reified, coroutines, Flow, lifecycle, process death, Compose internals | Mechanism first, then trade-offs, then a production example |
| Live coding | 45 to 60 min | An algorithm in Kotlin, or a small Compose screen with a ViewModel and a fake API | Clarify, plan, write clean Kotlin, test, discuss complexity, threading and lifecycle |
| Mobile system design | 45 to 60 min | Designing an app or feature end to end | Requirements, API, data, offline, sync, background limits, scale, rollout |
| Architecture or code review | 45 to 60 min | Reading a pull request: leaks, races, misuse of scopes, unstable Compose state | Prioritised findings with reasons, not a list of style nits |
| Behavioral and leadership | 45 to 60 min | Ownership, conflict, influence, mentoring, delivery | STAR stories with your own actions and measurable results |

```mermaid
flowchart LR
  A["Screen"] --> B["Kotlin and Android deep dive"]
  B --> C["Live coding"]
  C --> D["Mobile system design"]
  D --> E["Code review or architecture"]
  E --> F["Behavioral and leadership"]
  F --> G["Debrief and level decision"]
```

> [!NOTE]
> Some companies replace live coding with a take-home app, usually a list and detail screen backed by a public API. The review call that follows is really an architecture round: expect to defend your layering, how state survives rotation and process death, your coroutine scopes, error handling, tests and what you would change with more time.

### What a live-coding round on Android really checks

Android live coding has two flavours. The first is a general algorithm problem where the language happens to be Kotlin: the interviewer watches whether you write idiomatic Kotlin (`buildList`, `groupingBy`, `ArrayDeque`, `when`, data classes) or Java with Kotlin syntax. The second is a small feature: a search screen with debounce, a paginated list with retry, a countdown that survives rotation. There the interviewer is checking structure more than pixels: where state lives, which scope launches the work, how cancellation works when the query changes, and whether the screen is testable with a fake repository. Section 17 has both kinds, with reference solutions.

### What changes at senior and lead level

At mid level the bar is "builds features correctly in Compose or Views". At senior and above the bar moves to **judgement**: choosing between options, explaining what breaks at scale, and making a team faster. Interviewers listen for three signals in every round.

1. **Depth on demand.** You can go one level below the API when asked. If you say "coroutines are cheap", you can explain why: a suspended coroutine is a continuation object on the heap, not a parked thread, and the compiler turns the `suspend` function into a state machine that saves its locals in fields of that object. If you say "Compose skips unchanged composables", you can explain what stable means and what strong skipping changed.
2. **Trade-offs, not favourites.** You never say "MVI is the best architecture" or "Views are dead". You say when each pays off, what it costs, and what you would choose for a given team, minimum SDK and product.
3. **Scope.** Your examples involve modules, teams, releases, crash and ANR rates, incidents and migrations, not only screens.

Lead and staff loops add a fourth signal: **direction**. You are expected to have opinions on how a codebase should evolve, for example how to move a large View-based app to Compose without a feature freeze, how to drop kapt for KSP across eighty modules, or how to split a monolith `app` module so builds get faster. You will be asked how you got other people to agree.

> [!SENIOR]
> The level decision is usually made in the system design and behavioral rounds. A candidate who is excellent on coroutine trivia but gives feature-level answers in design is often levelled down. Spend at least a third of your preparation on sections 16 and 18.

## How the Android track is organised

The Android track has nineteen sections, numbered 00 to 18. They build on each other: the language and the runtime first, then the platform, then concurrency, then the two UI toolkits, then the engineering around them, and finally design and leadership.

| No. | Section | What it covers | Typical round |
| --- | --- | --- | --- |
| 00 | Start Here | The loop, study plans, the answer structure, meta questions | All |
| 01 | Kotlin Language | Null safety, classes, data, sealed and value classes, lambdas, `inline` and `reified`, extensions, scope functions, DSLs, generics and variance, delegation, collections and sequences, errors and `Result`, Kotlin 2.x and K2, Kotlin Multiplatform | Deep dive, coding |
| 02 | Java for Android Engineers | Reading legacy Java, interop annotations, collections and `equals`/`hashCode`, generics and erasure, threads, executors, the Java Memory Model, modern Java and desugaring | Deep dive, code review |
| 03 | Runtime, ART & Memory | DEX, D8 and R8, ART's interpreter, JIT and AOT, profiles, garbage collection, reference types, memory limits, leaks and LeakCanary | Deep dive |
| 04 | Android Fundamentals | Process model, activity lifecycle, tasks and back stack, fragments, configuration changes and process death, intents and links, services, receivers, providers, permissions, startup, notifications and push | Deep dive, design |
| 05 | Concurrency & Coroutines | Looper and Handler, coroutine internals, structured concurrency, dispatchers, cancellation, exceptions, Flow, StateFlow and SharedFlow, channels, `Mutex`, coroutines on Android, RxJava interop, puzzles | Deep dive, coding, code review |
| 06 | The View System | Measure, layout and draw, the rendering pipeline, custom views, RecyclerView and DiffUtil, touch dispatch, animations and window insets | Deep dive, code review |
| 07 | Jetpack Compose | The runtime and slot table, recomposition and stability, state and snapshots, side effects, layout and modifiers, lazy lists, navigation, animation, theming, interop, performance, adaptive layouts | Deep dive, live coding |
| 08 | Jetpack Libraries | ViewModel and `SavedStateHandle`, Lifecycle and LiveData, Room, DataStore, WorkManager, Paging 3 | Deep dive, design |
| 09 | Networking & Data | Retrofit and OkHttp, Ktor and kotlinx.serialization, API layer design, errors and caching, offline-first sync, image and media loading | Design, deep dive |
| 10 | Dependency Injection | DI principles and manual DI, Dagger and Hilt, Koin and the newer compile-time options, choosing a framework | Deep dive, architecture |
| 11 | Architecture & Design Patterns | SOLID, creational, structural and behavioural patterns with Android examples, MVC, MVP, MVVM, MVI and UDF, Clean Architecture and Google's recommended architecture | Architecture, design |
| 12 | Build, Gradle & Modularization | Gradle and KTS, version catalogs, AGP 9, variants and flavours, convention plugins, modularisation strategies, R8 and app size | Deep dive, architecture |
| 13 | Performance | Startup and Baseline Profiles, jank and ANRs, memory, battery and network, Macrobenchmark, Perfetto and production monitoring | Deep dive, design |
| 14 | Testing | Test strategy, JUnit and MockK, coroutine and Flow tests with Turbine, Robolectric, Compose UI tests and Espresso, screenshot tests and test infrastructure | Deep dive, architecture |
| 15 | Release, CI/CD & Security | Signing and App Bundles, Play delivery, CI/CD pipelines, staged rollouts, security, accessibility and localisation, observability and Android vitals | Deep dive, design |
| 16 | Mobile System Design | A design framework for Android plus full case studies: chat, feed, ride-hailing, offline notes, video, payments, an image loader, a super-app platform | System design |
| 17 | Problem Solving & Live Coding | Kotlin algorithm problems, output-prediction puzzles in Kotlin and Java, timed Android live-coding exercises | Live coding |
| 18 | Senior, Leadership & Behavioral | Senior engineering questions, STAR stories, AI in interviews, a rapid-fire revision sheet | Behavioral, all |

Section 02 exists because Java still appears in Android loops even though new code is Kotlin. Interviewers use it to check that you can read and safely change the Java that remains in most large codebases, and that you understand the JVM concepts both languages share: the memory model, `equals` and `hashCode`, erasure and threads.

If you interview for a cross-platform lead role, read the Kotlin Multiplatform topic in section 01 together with the Flutter and iOS tracks, because questions about sharing code, embedding a cross-platform module in a native app, and native interop sit on the boundary between tracks.

## How each topic is structured

Almost every topic page uses the same parts in the same order, so you can skim fast on revision days. A few differ: most system design case studies add requirements and architecture parts, and the rapid-fire sheet has no exercises.

| Part | What it gives you | How to use it |
| --- | --- | --- |
| Overview | What the topic is and why interviewers ask | Read once |
| How it works under the hood | The compiler, runtime or framework mechanism behind the API | Read carefully, then explain it out loud without looking |
| Code examples | Compiling, idiomatic Kotlin with comments, and Java where the topic is about Java | Type the important ones yourself in a scratch project or a unit test |
| Pitfalls and interview traps | The answers that sound right but are wrong | Re-read the day before |
| Interview questions | Usually 14 to 20 questions, fundamentals first, senior last | Practise in Practice mode |
| Problem solving | Exercises with collapsed solutions | Attempt before opening |
| Recap | 8 to 10 bullets | Final revision |

Callouts carry the highest-value lines on each page:

| Callout | Meaning |
| --- | --- |
| NOTE | Extra context |
| TIP | A practical habit |
| WARNING | Something that breaks in production |
| TRAP | A classic wrong answer and the correct one |
| SENIOR | What turns a correct answer into a senior answer |

### Practice mode and progress tracking

**Practice mode** hides every answer on a page, so each question becomes a card you reveal one at a time. Use it like flashcards:

1. Turn Practice mode on before you reach the questions.
2. Answer each question out loud, in full sentences, as if the interviewer is listening. Aim for 60 to 90 seconds per answer.
3. Reveal the answer and compare. Note what you missed: the direct answer, the mechanism, the trade-off or the example.
4. Write down weak questions and come back to them in two or three days.

Solutions in problem sections start collapsed whether or not Practice mode is on, so you can always attempt a problem first.

Mark a topic as finished only when you can answer its questions in Practice mode without hesitating, not when you have read it once.

> [!TIP]
> Keep a scratch Android Studio project open while you study, with a plain Kotlin (JVM) module for `main` functions and unit tests. Most "what does this print" puzzles in the guide can be pasted into it and run as written, inside `runBlocking` where the puzzle uses it (`runTest` runs on virtual time, so timings differ), and seeing the order of `launch` and `async` output yourself sticks far better than reading about it.

## Study roadmap

Both plans assume you already ship Android or mobile apps in production. They prioritise what interviews ask most and what experienced engineers most often get wrong: coroutine scopes, cancellation and exceptions, Flow operators and hot flows, process death, Compose stability and state, and system design.

```mermaid
flowchart LR
  W1["Week 1: Kotlin, Java, runtime"] --> W2["Week 2: platform and coroutines"]
  W2 --> W3["Week 3: UI, Jetpack, data, architecture"]
  W3 --> W4["Week 4: build, quality, design, leadership"]
```

### The 4-week plan

Plan for about 90 minutes on weekdays and 3 hours on one weekend day. Each week ends with a mock round.

**Week 1: Kotlin, Java and the runtime**

| Day | Focus | Output |
| --- | --- | --- |
| 1 | Read this page. Kotlin fundamentals, null safety, classes, data, sealed and value classes | List of 5 weak spots |
| 2 | Functions, lambdas, `inline`, `crossinline`, `reified`, extensions and scope functions | Explain a non-local return and when `crossinline` is needed |
| 3 | Generics and variance, delegation, collections and sequences | Draw eager vs lazy evaluation order for a 3-step chain |
| 4 | Error handling, `Result`, contracts, Kotlin 2.x and K2, KMP basics | Explain the `runCatching` and `CancellationException` trap |
| 5 | Java essentials, interop annotations, `equals`/`hashCode`, threads and the memory model | Explain happens-before and why `volatile` does not make `count++` atomic |
| 6 | ART, DEX, R8, garbage collection, leaks and LeakCanary | Read one leak trace from your own app or a sample |
| 7 | Mock: 45 minutes of Kotlin problems and output puzzles from section 17 | Note time per problem |

**Week 2: Platform and concurrency**

| Day | Focus | Output |
| --- | --- | --- |
| 8 | Process model, activity lifecycle, tasks, fragments | Explain what happens to your app when the low memory killer runs |
| 9 | Configuration changes and process death, intents, links, services, permissions | Send your app to the background, run `adb shell am kill <package>`, reopen it from recents and check what state survives |
| 10 | Looper and Handler, coroutine internals, builders and structured concurrency | Sketch the state machine for a two-suspension-point function |
| 11 | Dispatchers, cancellation, exception handling and supervision | Answer the `launch(SupervisorJob())` question out loud |
| 12 | Flow operators, StateFlow, SharedFlow, `stateIn` and `WhileSubscribed` | Explain `WhileSubscribed(5000)` and the one-off events debate |
| 13 | Channels, `Mutex`, coroutines on Android, Rx interop | Wrap a callback API with `callbackFlow` and `awaitClose` |
| 14 | Mock: deep-dive round, 20 questions in Practice mode plus 10 coroutine puzzles | Score yourself honestly |

**Week 3: UI, Jetpack, data and architecture**

| Day | Focus | Output |
| --- | --- | --- |
| 15 | View system: measure, layout, draw, RecyclerView, touch dispatch | Explain `requestLayout` vs `invalidate` and the touch dispatch order |
| 16 | Compose runtime, recomposition, stability, state and snapshots | Explain why a composable recomposes when its input did not change |
| 17 | Compose effects, layout and modifiers, lazy lists, navigation, performance | Fix one unnecessary recomposition with Layout Inspector counts |
| 18 | ViewModel, `SavedStateHandle`, Room, DataStore, WorkManager, Paging | Explain which state belongs in each storage layer |
| 19 | Networking, API design, offline-first sync, image loading | Design a retry, caching and pagination policy for one screen |
| 20 | DI with Hilt and alternatives, design patterns, MVVM, MVI, Clean Architecture | Sketch the module and layer graph of your current app |
| 21 | Mock: Compose live-coding task from section 17, timed | Review against "what the interviewer looks for" |

**Week 4: Build, quality, design and leadership**

| Day | Focus | Output |
| --- | --- | --- |
| 22 | Gradle, version catalogs, AGP 9, convention plugins, modularisation, R8 | Explain `api` vs `implementation` and why it affects build time |
| 23 | Performance: startup, Baseline Profiles, jank, ANRs; testing strategy and tools | Write a test pyramid for a 20-person Android team |
| 24 | Signing, CI/CD, staged rollouts, security, accessibility, vitals | Draw your pipeline from merge to a 100 percent rollout |
| 25 | System design framework and two case studies | Draw both on paper in 40 minutes each |
| 26 | Two more case studies, including the image loading library | Add offline, background limits and rollout to each |
| 27 | Senior engineering questions and 8 STAR stories | One page per story with numbers |
| 28 | Full mock loop, then the rapid-fire revision sheet | List the three weakest answers, then rest |

### The compressed 1-week plan

Use this when the interview is already booked. Skip anything you use daily and go straight to the questions in Practice mode.

| Day | Morning (2 h) | Evening (2 h) |
| --- | --- | --- |
| 1 | Kotlin: null safety, data and sealed classes, `inline` and `reified`, scope functions, generics | Java interop, `equals`/`hashCode`, 15 output puzzles |
| 2 | Lifecycle, configuration changes, process death, services and background limits | Coroutines: scopes, dispatchers, cancellation, exceptions |
| 3 | Flow, StateFlow, SharedFlow, coroutines on Android | Compose: recomposition, stability, state, effects |
| 4 | Jetpack libraries, networking, offline-first, DI, architecture | Build, modularisation, performance, testing, release and security |
| 5 | System design framework and two case studies | One Kotlin problem and one Android live-coding task, timed |
| 6 | Senior engineering questions and 8 STAR stories | Mock behavioral round, recorded |
| 7 | Rapid-fire revision sheet, all TRAP callouts | Rest. No new material |

> [!WARNING]
> Do not try to learn RxJava, Koin, MVI frameworks and Navigation 3 from zero in the week of the interview. Go deep on the stack you have shipped, and know the others well enough to compare them fairly. Interviewers respect depth and honest trade-offs over a list of libraries.

## How to answer a technical question

Use the same four steps for almost every question. It keeps answers short, complete and easy to follow.

1. **Direct answer.** One or two sentences that answer exactly what was asked.
2. **Mechanism.** How it works one level down: the compiler, the runtime, the `Job` tree, the `Looper`, the snapshot system, the Gradle task graph.
3. **Trade-off.** When it is the right choice, what it costs, and what you would use instead.
4. **Real example.** A short story from production: what happened, what you did, what changed.

```mermaid
flowchart LR
  D["Direct answer"] --> M["Mechanism"]
  M --> T["Trade-off"]
  T --> E["Real example"]
```

### Worked example: three ways to launch a coroutine

**Question:** What is the difference between `viewModelScope.launch`, `lifecycleScope.launch` and `GlobalScope.launch`?

- **Direct answer:** All three start a coroutine, but they differ in who owns it and therefore when it is cancelled. `viewModelScope` coroutines are cancelled when the ViewModel is cleared, so they survive rotation. `lifecycleScope` coroutines are cancelled when the Activity or Fragment lifecycle reaches `DESTROYED`, which includes every recreation. `GlobalScope` coroutines have no owner at all and live until they finish or the process dies.
- **Mechanism:** A scope is only a `CoroutineContext` holder, and the important element is its `Job`. `viewModelScope` is built from `SupervisorJob() + Dispatchers.Main.immediate` and is closed when the ViewModel is cleared (its owner, such as an Activity that is finishing or a navigation entry popped off the back stack, clears its `ViewModelStore`), which cancels the job and with it every child. `lifecycleScope` uses the same context but its job is cancelled by a lifecycle observer on `ON_DESTROY`. `GlobalScope` has an empty context: no `Job`, so the coroutine is a root with no parent to cancel it or wait for it, and no dispatcher, so it runs on `Dispatchers.Default`. That is why it needs the `@DelicateCoroutinesApi` opt-in.
- **Trade-off:** `viewModelScope` is the default for screen work such as loading data, because the result is still wanted after a rotation. `lifecycleScope` is right for work that is tied to the UI instance, such as collecting a flow to update views, and only inside `repeatOnLifecycle(Lifecycle.State.STARTED)` so collection stops in the background (in a Fragment, use `viewLifecycleOwner.lifecycleScope`). For work that must outlive the screen, such as a write that must finish, neither is right and nor is `GlobalScope`: inject an application-scoped `CoroutineScope` so tests can replace it, or hand durable work to WorkManager.
- **Example:** "We had a location screen that collected updates with `lifecycleScope.launch { flow.collect { ... } }`. Collection kept running while the app was in the background, so GPS stayed on and the screen received updates it could not show. Moving collection inside `repeatOnLifecycle(STARTED)` and exposing the flow with `stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), ...)` stopped the upstream five seconds after the app went to the background, and the battery complaints stopped."

The same answer in code, which is worth being able to write from memory:

```kotlin
@HiltViewModel
class TrackingViewModel @Inject constructor(
    private val repository: LocationRepository,
    @ApplicationScope private val appScope: CoroutineScope, // injected, replaceable in tests
) : ViewModel() {

    // Survives rotation; upstream stops 5 s after the last collector leaves.
    val location: StateFlow<LocationUi> = repository.locations()
        .map(::toUi)
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), LocationUi.Loading)

    fun refresh() {
        // Screen work: cancelled when the ViewModel is cleared, not on rotation.
        // The repository reports failures as state; an exception thrown here would crash the app.
        viewModelScope.launch { repository.refresh() }
    }

    fun saveTrip(trip: Trip) {
        // Must finish even if the user leaves the screen: owned by the application scope.
        // It still dies with the process; use WorkManager if it must survive that.
        appScope.launch { repository.save(trip) }
    }
}

class TrackingFragment : Fragment(R.layout.fragment_tracking) {
    private val viewModel: TrackingViewModel by viewModels()

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)
        // UI work: tied to the view lifecycle, collection paused below STARTED.
        viewLifecycleOwner.lifecycleScope.launch {
            viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                viewModel.location.collect(::render)
            }
        }
    }

    private fun render(state: LocationUi) { /* update views */ }
}
```

In Compose the collection side becomes `val state by viewModel.location.collectAsStateWithLifecycle()`, which does the `repeatOnLifecycle` work for you.

> [!TIP]
> If you do not know an answer, say what you do know and how you would find out: "I have not used Navigation 3 scenes in production, but since the back stack is a plain list of keys that I own, I would expect a two-pane scene to be a strategy that looks at the top entries and decides how to lay them out. I would confirm it with the sample in the androidx repository." That is a senior answer. Guessing with confidence is not.

## Pitfalls and interview traps

> [!TRAP]
> **Starting with history or context.** Interviewers often decide in the first 20 seconds whether you understood the question. Lead with the answer, then explain. "It depends" is only acceptable when you immediately say on what.

> [!TRAP]
> **Answering "which is best" with a favourite.** "We use MVI, it is the cleanest" fails. A senior answer compares two or three options on testability, boilerplate, team size, onboarding and Compose fit, then picks one for a stated context.

> [!TRAP]
> **Treating Compose and Views as a religious choice.** Saying "Compose is not ready for production" in 2026 dates you; Android has been Compose first since Google I/O 2026 and the View toolkit is in maintenance mode. Saying "we rewrote everything in Compose" without mentioning what stayed in Views and why sounds naive. The senior answer is about boundaries: which screens, which interop points, and what is measured.

> [!TRAP]
> **Forgetting process death.** Many answers about state stop at "the ViewModel survives rotation". The follow-up is always "and when the process is killed in the background?" Know which state goes in `SavedStateHandle`, which goes in the database, and how to test it.

> [!TRAP]
> **Using "we" for everything.** In behavioral and design rounds, "we" hides your contribution. Say "the team decided" for context and "I" for what you did.

> [!TRAP]
> **Treating the system design round as a UI round.** The interviewer wants requirements, API contracts, data flow, persistence, offline behaviour, background work under Android's limits, failure handling and rollout. Composables come last, if at all.

> [!WARNING]
> Outdated answers cost credibility. Know what is current in December 2026. Kotlin 2.5.0 is the latest release and K2 is the only compiler. kotlinx.coroutines 1.11 is the current line. Android 17 (API 37) is stable, and Google Play has required new apps and updates to target API 36 since 31 August 2026. Android UI is Compose first: Compose 1.13 and Material 3 1.5 are current, Navigation 3 is stable and Navigation Compose is in maintenance mode. AGP 9 has built-in Kotlin and removed the legacy variant API, KSP has replaced kapt for new code, Room 3.0 is stable, and EncryptedSharedPreferences is deprecated. If your answer still recommends `AsyncTask`, Kotlin synthetics, `launchWhenStarted` or kapt for a new project, update it.

## Interview questions

These are the meta questions that open or close most rounds. They look easy and are often answered badly.

### Q1. Tell me about yourself.

Use a two-minute structure: **present, past, proof, purpose.** This is a template, not a script. Fill it with your own facts.

1. **Present (20 seconds):** current role, scope and what you own. "I lead Android engineering for a consumer app used in N markets. I own the app architecture, the module structure and the release process for a team of N engineers."
2. **Past (30 seconds):** the arc that got you here, in one or two moves. "I started with Java and Views, moved the team to Kotlin and coroutines, and over the last few years led our move to Compose and a modular build."
3. **Proof (50 seconds):** two achievements with numbers. "I led the migration from kapt to KSP across N modules, which cut clean build time by N percent. I also took our user-perceived ANR rate from X to Y percent by moving disk and network work off the main thread and fixing two broadcast receivers."
4. **Purpose (20 seconds):** why this role. "I want to work on a product where the Android app is the core experience and where I can shape the platform for several teams."

> [!SENIOR]
> Tailor the proof to the job description. For a staff role, pick stories about cross-team influence and migrations. For a lead role, pick stories about growing people and delivery. For a senior IC role, pick the hardest technical problem you solved and be ready to go deep on it.

### Q2. Why native Android?

Answer for the product first, then for the engineering, then admit the costs.

**Product:** native gets new platform features on day one: predictive back, widgets built with Glance, Credential Manager and passkeys, adaptive layouts for foldables and tablets, the latest Material components and every system integration. Android is also more varied than any other platform (screen sizes, OEM skins, memory classes, API levels), and native gives you the most direct control over that variety.

**Engineering:** Kotlin on ART with profile-guided compilation and Baseline Profiles, no bridge or second runtime, the full Jetpack stack, and direct access to the tools that matter at scale: Perfetto, Macrobenchmark, Android vitals and LeakCanary. You debug into the framework you call, and the platform's background rules (Doze, App Standby buckets, foreground service types) are first-class in your code rather than hidden behind a plugin.

**Honest costs:** you need a second team or a shared-logic strategy for iOS, features can drift between platforms, and hiring two specialised teams is expensive. A senior answer names the mitigation used: shared API contracts and design tokens, Kotlin Multiplatform for business logic, or a cross-platform framework for selected feature areas.

### Q3. Native vs Flutter vs React Native vs Kotlin Multiplatform: how do you choose?

There is no universal winner. Choose by product needs, team and constraints, and be fair to the options you do not use.

| Criteria | Native (Kotlin, Swift) | Kotlin Multiplatform | Flutter | React Native |
| --- | --- | --- | --- | --- |
| What is shared | Nothing but contracts and design | Business logic, optionally UI with Compose Multiplatform | UI and logic | UI and logic |
| Rendering | Compose and Views on Android, SwiftUI and UIKit on iOS | Native UI per platform, or Compose Multiplatform | Own engine and widgets | Native platform views driven from JavaScript |
| Language | Kotlin, Swift | Kotlin everywhere, Swift for iOS UI | Dart | TypeScript on Hermes |
| Platform API access | Immediate | Immediate on each platform through `expect`/`actual` | Plugins, platform channels, FFI | Native modules, TurboModules, JSI |
| Best fit | Platform-heavy products, large teams | A strong Android team that wants native UI and shared logic | One team, brand-driven UI, many screens | Teams with strong React and web skills |

From an Android lead's view, add three points. First, KMP is the option closest to native for an Android team, because it reuses Kotlin skills and lets each platform keep its own UI; the cost is the iOS interop boundary and a Kotlin build inside the iOS pipeline. Second, every cross-platform app still needs people who understand Gradle, signing, foreground services, permissions and Perfetto, so native skills do not disappear. Third, the hybrid option is real: a native shell with an embedded cross-platform module for selected flows, or the reverse.

> [!SENIOR]
> Say what you would measure after six months to know the choice worked: feature lead time on both platforms, crash and ANR rates, app size, startup time and how often platform work leaks into the shared layer.

### Q4. Compose or Views for a new app in 2026?

Compose, without much hesitation. Android has been Compose first since Google I/O 2026, the View toolkit (including Fragments and RecyclerView) only receives critical fixes, and new platform features such as adaptive layouts with Navigation 3 scenes, Material 3 Expressive and predictive back animations land in Compose first.

The mechanism behind the choice: Compose describes UI as a function of state, and the runtime tracks which state each composable read, so it re-runs only what changed. You write far less synchronisation code than with Views, where you mutate a tree by hand and keep it consistent with the data yourself. Theming, previews, animation and testing through the semantics tree come with it.

The senior part is what you still need from the View world. Some libraries and SDKs only ship Views (maps, ads, video players, camera previews in older apps), and you embed them with `AndroidView`. Most large apps are mixed, so you need clear interop rules: one navigation system per flow, a shared theme bridge, and business logic that does not care which toolkit renders it.

### Q5. When would you not use Compose?

This question tests honesty. Good answers:

- Inside a large, stable View-based screen that nobody is changing. Rewriting it costs effort and risk with no user benefit; migrate when the screen is next substantially changed.
- When a dependency only exists as a View, such as some map, ad or player SDKs, the surrounding screen can be Compose but that piece stays an `AndroidView`.
- Highly custom rendering such as a drawing canvas, a camera overlay with a `SurfaceView` or `TextureView`, or a game surface, where Compose adds little over a custom View or a surface.
- An app with a very tight size or startup budget on low-end devices where every dependency is measured. Compose adds code that needs Baseline Profiles to start fast; that is solvable, but it must be measured, not assumed.
- A team with deep View expertise and a hard deadline, where learning Compose's state and stability model on the critical path is the larger risk.

Then add nuance: the choice is per screen, not per app. `ComposeView` and `AndroidView` make a mixed app normal.

### Q6. What is the most complex thing you have built on Android?

Pick one system, not a list. Structure it as: the problem and constraints, the design you chose and the alternatives you rejected, the hardest bug or trade-off, and the measurable outcome. Strong candidates: an offline-first sync engine with an outbox and conflict resolution, a real-time feature over WebSockets that reconnects under Doze, a driver app with a location foreground service, a modularisation that cut build times, a Compose migration of a large screen with measured scroll performance, an ANR rescue.

Describe data flow, threading, lifecycle and process death, failure handling and how the team kept it maintainable. Screens are the least interesting part.

### Q7. How do you keep your Android knowledge current?

Name specific habits and one concrete change you adopted on purpose. For example: reading the Android behaviour changes page for each new target SDK before raising `targetSdk`, following the Android Developers Blog and Google I/O sessions for the libraries you depend on, reading the Kotlin "What's new" page for each release, reading AndroidX release notes before bumping a BOM, and trying new APIs in a side project or a sample before adopting them.

Then give the example: "When strong skipping became the default, I ran the Compose compiler reports on our main feature modules, removed a stability configuration we no longer needed and fixed the few places where we relied on unstable lambdas being re-created. When Android 17 stopped restarting activities for keyboard and colour-mode changes, I checked which screens relied on recreation to pick up resources before raising our target."

### Q8. Do you still write Java, and how do you handle Java in a Kotlin codebase?

Answer honestly and show you can work with it. "New code is Kotlin. Most of the Java I touch is in older modules and in libraries, so I read it daily and change it carefully." Then show the mechanism you watch for: platform types, where Kotlin cannot know whether a Java value is null, so you add nullability annotations to the Java side or check at the boundary; `@JvmStatic`, `@JvmOverloads` and `@JvmField` when Java callers need a natural API; and SAM conversion differences.

The senior part is the migration policy: convert a Java file when you substantially change it, annotate public Java APIs with nullability first so Kotlin callers get real types, and never convert files mechanically without reviewing the generated `!!` and `lateinit`. Section 02 covers interop in depth.

### Q9. Why are you leaving your current role?

Stay forward-looking and short. Talk about what you want next, not what you dislike now. "I took the Android platform from X to Y. I want a larger scope: a product where I can lead mobile architecture across several teams." Never criticise a previous employer or colleague. If the move is about compensation or relocation, say so plainly in one sentence and move on.

### Q10. How do you approach a question you cannot answer?

Say so early and reason from first principles. "I have not used that API. Based on how the Looper and the Choreographer work, here is what I expect, and here is how I would check it." Then offer the verification: a small unit test with `runTest`, a sample project, the AndroidX source (it is open and readable), the AOSP code search, or a Perfetto trace. Interviewers are testing how you behave when uncertain, because that is most of senior work. Bluffing about an API the interviewer helped build at a previous job ends interviews quickly.

### Q11. How do you approach the live-coding round?

Spend the first two or three minutes on questions and a plan, then code in small working steps. For an algorithm: restate the problem, confirm input sizes and edge cases, state the approach and its complexity, then write idiomatic Kotlin and test it with two or three cases out loud. For an Android feature: name the layers before writing them (a ViewModel exposing one `StateFlow` of UI state, a repository behind an interface, a fake for the test), get one path working end to end, then add loading, error and empty states, then cancellation.

Narrate decisions, not keystrokes: "I am using `flatMapLatest` so a new query cancels the previous search." If you get stuck, say what you are trying and ask a focused question. Leave time to say what you would add with more time: tests, process death, accessibility, pagination.

### Q12. What does a healthy Android codebase look like to you?

A strong answer is a short list of observable properties, not a framework name.

| Property | How you would see it |
| --- | --- |
| Clear layers and modules | Feature modules do not depend on each other; data and domain have no Android UI imports |
| One way to do common things | One DI approach, one navigation approach per flow, one networking stack, recorded in ADRs |
| Fast feedback | Incremental builds in seconds, pull request CI in minutes, configuration cache enabled |
| Tests where the logic is | ViewModels, reducers and repositories tested with fakes; a thin layer of UI and screenshot tests |
| Measured health | Crash and ANR rates, startup and jank tracked per release with alerts |
| Easy to change | A new engineer ships a small change in their first days |

Then name one thing you would check first in a new codebase, for example "how long a one-line change takes to build and reach a test device", because that number shapes everything else.

### Q13. What would your first 90 days look like as an Android lead here?

Listen, then fix the biggest constraint, then set direction. In the first month: meet every engineer and the product, design and backend partners one to one, read the architecture docs and ADRs, ship a small change through the whole pipeline yourself, and collect numbers: build times, CI duration, crash and ANR rates, release cadence. In the second month: agree the top two or three problems with your manager and the team, and deliver one visible improvement, such as a CI speed-up or an ANR fix. In the third month: write down the technical direction for the next two or three quarters (for example the Compose and modularisation plan) as a proposal the team can comment on.

> [!SENIOR]
> The mistake to avoid is arriving with a rewrite plan. Say explicitly that you would not change architecture in the first month, and that the plan will come from measurements and from the team.

### Q14. Do you have any questions for us?

Always ask two or three. Prepare questions that show seniority and help you decide:

- "What does the Android architecture look like today, and what is the biggest technical constraint you want this role to fix?"
- "How much of the app is Compose versus Views, and is there a migration plan? Where are you on KSP and AGP 9?"
- "What is your minimum SDK, and how do you decide when to raise it?"
- "How do you release: cadence, staged rollout percentages, feature flags, and how fast can you stop a bad build?"
- "What are your current crash and ANR rates, and who owns them?"
- "What would success look like for this role after six months?"

The behavioral page in section 18 has a longer list grouped by interviewer type.

## Recap

- The senior Android loop has six kinds of round; the level decision is mostly made in system design and behavioral.
- Senior signals are depth on demand, trade-offs instead of favourites, team-level scope and, for leads, direction.
- The Android track has 19 sections, from Kotlin, Java and the runtime through the platform, coroutines, Views, Compose, Jetpack, data, DI, architecture, build, performance, testing and delivery to system design and leadership.
- Almost every topic follows the same structure: overview, mechanism, code, traps, questions, problems, recap.
- Use Practice mode as flashcards: answer out loud first, then reveal, and run the output puzzles yourself.
- Answer every technical question with: direct answer, mechanism, trade-off, real example.
- Know who owns a coroutine: `viewModelScope` survives rotation, `lifecycleScope` does not, `GlobalScope` has no owner, work that must outlive the screen goes to an injected application scope, and work that must survive process death goes to WorkManager.
- Stay current: Kotlin 2.5 and K2, coroutines 1.11, Android 17 and target API 36, Compose first, Navigation 3, AGP 9, KSP, Room 3.
- Know when not to use Compose and when not to go native. Honest trade-offs score higher than enthusiasm.
