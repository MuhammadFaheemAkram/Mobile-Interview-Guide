---
title: How to Use This Guide
summary: What a senior iOS interview loop looks like, how the iOS track is organised, a 4-week and a 1-week study plan, and a repeatable way to answer any question.
level: core
tags: [interview, study-plan, roadmap, ios, swift, senior]
checked: 2026-12-23
---

## Overview

A senior iOS interview is not a test of whether you remember UIKit delegate method names. It is a set of four to six conversations, each checking something different: can you write correct, idiomatic Swift under time pressure, do you understand what happens between `await` and the next line, between `body` and pixels, between `retain` and `dealloc`, can you design an app that survives flaky networks, background termination and a team of twenty, and can you lead people without hiding behind "we". Most candidates prepare for the first conversation and lose the level in the others.

This guide is built for that loop. It covers Swift and the runtime at the depth a senior or lead engineer is expected to know, then UIKit, SwiftUI, concurrency, reactive frameworks, data, architecture, performance, testing and delivery, and finally system design and the leadership rounds. Every topic follows the same layout, so revision is predictable, and every interview answer is written so you can say it out loud.

This page explains how the loop works, how the iOS track is organised, two study plans, a structure for answering any technical question, and the "meta" questions that open and close most rounds.

## How a senior iOS interview loop works

Loops differ by company size. Startups compress everything into two or three calls, often with a take-home instead of live coding. Large product companies run every round below, sometimes in one day. Platform and infrastructure teams add a deeper language or performance round.

| Round | Length | What they test | What a senior answer looks like |
| --- | --- | --- | --- |
| Recruiter or hiring manager screen | 30 min | Fit, level, motivation, salary band | A two-minute story with scope, impact and why this role |
| Swift and iOS deep dive | 45 to 60 min | Value semantics, ARC, dispatch, concurrency, UIKit and SwiftUI internals | Mechanism first, then trade-offs, then a production example |
| Live coding | 45 to 60 min | An algorithm in Swift, or a small UIKit or SwiftUI feature with networking | Clarify, plan, write clean Swift, test, discuss complexity and threading |
| Mobile system design | 45 to 60 min | Designing an app or feature end to end | Requirements, API, data, offline, sync, background, scale, rollout |
| Architecture or code review | 45 to 60 min | Reading a pull request, spotting retain cycles, races and smells | Prioritised findings with reasons, not a list of style nits |
| Behavioral and leadership | 45 to 60 min | Ownership, conflict, influence, mentoring, delivery | STAR stories with your own actions and measurable results |

```mermaid
flowchart LR
  A["Screen"] --> B["Swift and iOS deep dive"]
  B --> C["Live coding"]
  C --> D["Mobile system design"]
  D --> E["Code review or architecture"]
  E --> F["Behavioral and leadership"]
  F --> G["Debrief and level decision"]
```

> [!NOTE]
> Some companies replace live coding with a take-home app (usually a list and detail screen backed by a public API). The review call that follows is really an architecture round: expect to defend your layering, threading, error handling, tests and what you would change with more time.

### What changes at senior and lead level

At mid level the bar is "can build features correctly in UIKit or SwiftUI". At senior and above the bar moves to **judgement**: choosing between options, explaining what breaks at scale, and making a team faster. Interviewers listen for three signals in every round.

1. **Depth on demand.** You can go one level below the API when asked. If you say "structs are cheap to copy", you can explain when they are not: a large struct inside an existential is boxed on the heap, a struct captured and mutated by an escaping closure is boxed, and `Array` only looks cheap because of copy-on-write on a heap buffer.
2. **Trade-offs, not favourites.** You never say "TCA is the best" or "SwiftUI is the future, UIKit is dead". You say when each pays off, what it costs, and what you would pick for a given team, minimum iOS version and product.
3. **Scope.** Your examples involve modules, teams, releases, crash rates, incidents and migrations, not only screens.

Lead and staff loops add a fourth signal: **direction**. You are expected to have opinions on how a codebase should evolve, for example how to migrate a large UIKit app to Swift 6 strict concurrency without stopping feature work, or how to split a monolith target into modules so build times drop. You will be asked how you got others to agree.

> [!SENIOR]
> The level decision is usually made in system design and behavioral rounds. A candidate who is excellent on Swift trivia but gives feature-level answers in design is often levelled down. Spend at least a third of your preparation on sections 14 and 16.

## How the iOS track is organised

The iOS track has seventeen sections, numbered 00 to 16. They build on each other: the language and memory model first, then concurrency, then the UI frameworks, then the engineering around them.

| No. | Section | What it covers | Typical round |
| --- | --- | --- | --- |
| 00 | Start Here | The loop, study plans, answer structure | All |
| 01 | Swift Language | Value and reference types, optionals, closures, protocols, generics, `some` and `any`, dispatch, errors, property wrappers, macros, ownership | Deep dive, coding |
| 02 | Memory & ARC | Reference counting, side tables, `weak` and `unowned`, retain cycles, autorelease pools, leak hunting | Deep dive, code review |
| 03 | Objective-C & Interop | Messaging, the runtime, categories, swizzling, bridging, mixed codebases | Deep dive |
| 04 | Concurrency | GCD, operation queues, locks, async/await, actors, `Sendable`, Swift 6 data-race safety, approachable concurrency | Deep dive, coding, code review |
| 05 | UIKit | View and controller lifecycle, Auto Layout, the render loop, collection views, diffable data sources | Deep dive, live coding |
| 06 | SwiftUI | View identity and lifetime, the attribute graph, state, Observation, layout, navigation, performance, UIKit interop, accessibility | Deep dive, live coding |
| 07 | Combine & RxSwift | Publishers, operators, schedulers, back pressure, RxSwift, migration to `AsyncSequence` | Deep dive, code review |
| 08 | Networking, Data & Persistence | `URLSession`, caching, Codable, Core Data, SwiftData, sync, offline | Design, deep dive |
| 09 | App Lifecycle & Platform | Scenes, background execution, push, extensions, widgets, deep links, permissions | Deep dive, design |
| 10 | Architecture & Design Patterns | SOLID, design patterns in Swift, MVC, MVVM, VIPER, TCA, coordinators, DI, modularisation | Architecture, design |
| 11 | Performance & Instruments | Launch time, scrolling, memory, energy, app size, Instruments workflows | Deep dive, design |
| 12 | Testing | Swift Testing, XCTest, test doubles, UI tests, snapshot tests, test strategy | Deep dive, architecture |
| 13 | Build, Release, Security & CI/CD | Build settings, SPM, signing, TestFlight, phased release, Keychain, privacy, pipelines | Deep dive, design |
| 14 | Mobile System Design | A design framework plus full case studies | System design |
| 15 | Problem Solving & Live Coding | Swift algorithm problems, output puzzles, UIKit and SwiftUI live-coding tasks | Live coding |
| 16 | Senior, Leadership & Behavioral | Leadership questions, STAR stories, AI in interviews, rapid-fire revision | Behavioral, all |

If you interview for a cross-platform lead role, read the Flutter track's Platform Integration section alongside sections 03 and 09 here, because embedding and native-interop questions sit on the boundary between tracks.

## How each topic is structured

Every topic page uses the same parts in the same order. Knowing the order lets you skim fast on revision days.

| Part | What it gives you | How to use it |
| --- | --- | --- |
| Overview | What the topic is and why interviewers ask | Read once |
| How it works under the hood | The compiler, runtime or framework mechanism behind the API | Read carefully, then explain it out loud without looking |
| Code examples | Compiling, idiomatic Swift 6 code, with older APIs where interviewers still expect them | Type the important ones yourself in a playground or test target |
| Pitfalls and interview traps | The answers that sound right but are wrong | Re-read the day before |
| Interview questions | Usually 14 to 16 questions, fundamentals first, senior last | Practise in Practice mode |
| Problem solving | Exercises with collapsed solutions | Attempt before opening |
| Recap | 6 to 10 bullets | Final revision |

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
4. Mark weak questions and come back to them in two or three days.

Solutions in problem sections start collapsed whether or not Practice mode is on, so you can always attempt a problem first.

Mark a topic as finished only when you can answer its questions in Practice mode without hesitating, not when you have read it once.

> [!TIP]
> Keep an Xcode playground or a small Swift package open while you study. Every "what does this print" question in the guide takes ten seconds to verify, and seeing the compiler error for a `Sendable` violation yourself sticks far better than reading about it.

## Study roadmap

Both plans assume you already ship iOS apps in production. They prioritise what interviews ask most and what experienced engineers most often get wrong: value semantics and copy-on-write, ARC and capture lists, Swift concurrency and actor reentrancy, SwiftUI identity, and system design.

### The 4-week plan

Plan for about 90 minutes on weekdays and 3 hours on one weekend day. Each week ends with a mock round.

**Week 1: Swift, memory and the runtime**

| Day | Focus | Output |
| --- | --- | --- |
| 1 | Read this page. Value and reference types, copy-on-write | List of 5 weak spots |
| 2 | Optionals, enums, pattern matching, closures and capture lists | Explain capture by reference vs capture list out loud |
| 3 | Protocols, generics, `some` vs `any`, method dispatch | Draw static, vtable and witness-table dispatch from memory |
| 4 | Errors, typed throws, property wrappers, result builders, macros | Write one property wrapper and one freestanding macro usage |
| 5 | ARC, `weak` vs `unowned`, retain cycles, autorelease pools | Find a cycle with the Memory Graph Debugger in your app |
| 6 | Objective-C runtime, messaging, swizzling, bridging | Explain `objc_msgSend` and when Swift uses it |
| 7 | Mock: 45 minutes of Swift problems and output puzzles from section 15 | Note time per problem |

**Week 2: Concurrency and UI frameworks**

| Day | Focus | Output |
| --- | --- | --- |
| 8 | GCD, queues, QoS, dispatch groups, barriers, locks | Explain serial vs concurrent and sync vs async with a 2x2 table |
| 9 | async/await, tasks, task groups, cancellation, continuations | Wrap a delegate API with a checked continuation |
| 10 | Actors, reentrancy, `Sendable`, Swift 6 mode, approachable concurrency | Migrate one module to Swift 6 language mode in a branch |
| 11 | UIKit lifecycle, Auto Layout, the render loop, collection views | Explain one frame from touch to commit to the render server |
| 12 | SwiftUI identity, lifetime, state, Observation | Explain why a view lost its `@State` and how to fix it |
| 13 | SwiftUI layout, navigation, performance; Combine and RxSwift basics | Rewrite one Combine pipeline with `AsyncSequence` |
| 14 | Mock: deep-dive round, 20 questions in Practice mode | Score yourself honestly |

**Week 3: Engineering at scale**

| Day | Focus | Output |
| --- | --- | --- |
| 15 | Networking, caching, Codable, persistence, Core Data vs SwiftData | Design a retry, caching and pagination policy |
| 16 | App lifecycle, background tasks, push, extensions, deep links | Explain what happens to your app 30 seconds after backgrounding |
| 17 | Architecture: MVVM, TCA, coordinators, DI, modularisation with SPM | Sketch the module graph of your current app |
| 18 | Performance: launch, scrolling, memory, Instruments | Profile one real scroll hitch with the Animation Hitches template and Time Profiler |
| 19 | Testing: Swift Testing, XCTest, doubles, snapshot and UI tests | Write a test pyramid for a 20-person iOS team |
| 20 | Build, signing, CI/CD, release, security and privacy manifests | Draw your release pipeline from merge to phased release |
| 21 | Mock: SwiftUI or UIKit live-coding task from section 15, timed | Review against "what the interviewer looks for" |

**Week 4: Design and leadership**

| Day | Focus | Output |
| --- | --- | --- |
| 22 | System design framework | Practise the first 10 minutes: requirements and scope |
| 23 | Two design case studies | Draw both on paper in 40 minutes each |
| 24 | Two more design case studies | Add offline, background and rollout to each |
| 25 | Senior engineering questions | Answer 10 out loud |
| 26 | Behavioral: prepare the 9 core STAR stories | One page per story with numbers |
| 27 | Full mock loop with a friend or a recorded session | List the three weakest answers |
| 28 | Rapid-fire revision, rest | Sleep well |

### The compressed 1-week plan

Use this when the interview is already booked. Skip anything you use daily and go straight to the questions in Practice mode.

| Day | Morning (2 h) | Evening (2 h) |
| --- | --- | --- |
| 1 | Value types, copy-on-write, closures, protocols, dispatch | ARC, capture lists, retain cycles, 15 output puzzles |
| 2 | GCD, async/await, actors, `Sendable`, Swift 6 and approachable concurrency | Concurrency questions in Practice mode |
| 3 | UIKit lifecycle and render loop, SwiftUI identity and state, Observation | Two Swift problems and one UI live-coding task, timed |
| 4 | Architecture, DI, modularisation, networking and persistence | Testing strategy, CI/CD, release and security |
| 5 | System design framework and two case studies | One more case study, drawn under time |
| 6 | Senior engineering questions and the 9 core STAR stories | Mock behavioral round, recorded |
| 7 | Rapid-fire revision sheet, all TRAP callouts | Rest. No new material |

> [!WARNING]
> Do not try to learn TCA, RxSwift and SwiftData from zero in the week of the interview. Go deep on the stack you have shipped, and know the others well enough to compare them fairly. Interviewers respect depth and honest trade-offs over a list of frameworks.

## How to answer a technical question

Use the same four steps for almost every question. It keeps answers short, complete and easy to follow.

1. **Direct answer.** One or two sentences that answer exactly what was asked.
2. **Mechanism.** How it works one level down: the compiler, the runtime, the queue, the render server, the protocol.
3. **Trade-off.** When it is the right choice, what it costs, and what you would use instead.
4. **Real example.** A short story from production: what happened, what you did, what changed.

Here is the structure applied to a question that comes up in almost every loop.

**Question:** What is the difference between `Task { }` and `DispatchQueue.global().async { }`?

- **Direct answer:** `DispatchQueue.global().async` submits a closure to a GCD queue that runs on a thread from the dispatch thread pool. `Task { }` creates an unstructured Swift task that inherits the current actor isolation (inside an `actor`, only if the body uses `self`), priority and task-local values, and runs on the Swift concurrency runtime, not on a dispatch queue you chose.
- **Mechanism:** GCD can create more threads when work blocks, which leads to thread explosion if many blocks wait on locks or I/O. The Swift cooperative pool is limited to roughly one thread per CPU core. A task runs until an `await` actually has to wait; there it suspends and frees the thread instead of blocking it. If you start `Task { }` inside a `@MainActor` method, the task body is main-actor isolated, so it runs on the main thread between suspension points. Use `Task.detached` or a `@concurrent` function when you need to leave the actor.
- **Trade-off:** `Task` gives you cancellation, priority propagation, compile-time data-race checking and `await` instead of nested callbacks. It also makes it easy to run heavy synchronous work on the main actor by accident, because the task inherits isolation. GCD is still the right tool for some low-level work and for code bridging to C APIs, but blocking inside a Swift task (a semaphore, a synchronous network call) starves the cooperative pool and can deadlock.
- **Example:** "We replaced a `DispatchQueue.global().async` image decoding path with `Task { }` inside a view model and scrolling got worse. The view model was `@MainActor`, so the decode now ran on the main thread. We moved decoding into a `@concurrent` function, kept only the state update on the main actor, and hitches dropped back below our threshold."

> [!TIP]
> If you do not know an answer, say what you do know and how you would find out: "I have not used `Task.immediate` in production, but from how task isolation works I would expect it to start synchronously on the caller's actor until the first suspension. I would confirm it with a small test and the evolution proposal." That is a senior answer. Guessing with confidence is not.

## Pitfalls and interview traps

> [!TRAP]
> **Starting with history or context.** Interviewers often decide in the first 20 seconds whether you understood the question. Lead with the answer, then explain. "It depends" is only acceptable when you immediately say on what.

> [!TRAP]
> **Answering "which is best" with a favourite.** "We use VIPER, it is the cleanest" fails. A senior answer compares two or three options on testability, team size, boilerplate, onboarding and SwiftUI fit, then picks one for a stated context.

> [!TRAP]
> **Treating SwiftUI and UIKit as a religious choice.** Saying "SwiftUI is not production ready" in 2026 dates you. Saying "we rewrote everything in SwiftUI" without mentioning what you kept in UIKit and why sounds naive. The senior answer is about boundaries: which screens, which minimum iOS version, which interop points.

> [!TRAP]
> **Using "we" for everything.** In behavioral and design rounds, "we" hides your contribution. Say "the team decided" for context and "I" for what you did.

> [!TRAP]
> **Treating the system design round as a UIKit round.** The interviewer wants requirements, API contracts, data flow, persistence, offline behaviour, background execution, failure handling and rollout. View controllers and modifiers come last, if at all.

> [!WARNING]
> Outdated answers cost credibility. Know what is current in December 2026: Swift 6.4 ships in Xcode 27, alongside the iOS 27 SDK. Swift 6 language mode turns data races into compile-time errors, and Swift 6.2 added opt-in settings, on by default in new Xcode app projects: a module can default to `MainActor` isolation, and "approachable concurrency" makes nonisolated async functions run on the caller's actor (`nonisolated(nonsending)`), with `@concurrent` to opt into the concurrent pool. New code uses `@Observable` (iOS 17+) rather than `ObservableObject` and `@Published`, and new unit tests use Swift Testing (`@Test`, `#expect`) while UI and performance tests still use XCTest. Combine is supported but receives no new features. App Store submissions need a privacy manifest that declares any required-reason API use. If your answer still says "use `DispatchQueue.main.async` to update the UI" as the default, update it.

## Interview questions

These are the "meta" questions that open or close most rounds. They look easy and are often answered badly.

### Q1. Tell me about yourself.

Use a two-minute structure: **present, past, proof, purpose.** This is a template, not a script. Fill it with your own facts.

1. **Present (20 seconds):** current role, scope and what you own. "I lead mobile engineering for a consumer app used in N markets. I own the iOS architecture, the module structure and the release process for a team of N engineers."
2. **Past (30 seconds):** the arc that got you here, in one or two moves. "I started in Objective-C and UIKit, moved the team to Swift, and over the last few years led our adoption of SwiftUI and Swift concurrency."
3. **Proof (50 seconds):** two achievements with numbers. "I led the Swift 6 migration of N modules without a feature freeze; crash-free sessions went from X to Y percent because whole classes of races disappeared. I also cut cold launch by N percent by moving work out of `didFinishLaunching` and lazy-loading frameworks."
4. **Purpose (20 seconds):** why this role. "I want to work on a product where the iOS app is the core experience and where I can shape the platform for several teams."

> [!SENIOR]
> Tailor the proof to the job description. For a staff role, pick stories about cross-team influence and migrations. For a lead role, pick stories about growing people and delivery. For a pure IC senior role, pick the hardest technical problem you solved and go deep on it.

### Q2. Why native iOS?

Answer for the product first, then for the engineering, then admit the costs.

**Product:** native gets new platform features on day one: widgets, Live Activities, App Intents, new design languages such as Liquid Glass, accessibility behaviour and system integrations. Users get controls that behave exactly as the rest of the system does, which matters for apps where trust and polish drive retention.

**Engineering:** Swift compiles ahead of time to native code with no bridge or second runtime. You profile with Instruments against the real stack, you see your code and the system frameworks in one stack trace, and Swift 6 gives compile-time data-race safety that cross-platform runtimes do not have in the same form. Binary size and launch time are easier to keep low.

**Honest costs:** you need a second team or a shared-logic strategy for Android, features can drift between platforms, and hiring two specialised teams is expensive. A senior answer names the mitigation you have used: shared API contracts and design tokens, a shared Kotlin Multiplatform or Swift module for business logic, or a cross-platform framework for selected feature areas.

### Q3. Native vs Flutter vs React Native: how do you choose, as an iOS lead?

There is no universal winner. Choose by product needs, team and constraints, and be fair to the options you do not use.

| Criteria | Native (Swift, Kotlin) | Flutter | React Native |
| --- | --- | --- | --- |
| Rendering | UIKit and SwiftUI on Core Animation | Own engine (Impeller), own widgets | Native platform views driven from JavaScript |
| Language | Swift, Kotlin | Dart, AOT-compiled | TypeScript on Hermes |
| Platform API access | Immediate, including day-one features | Plugins, channels, FFI | Native modules, TurboModules, JSI |
| Look and feel | Exactly native | Consistent across platforms, native look must be built | Native controls, some gaps |
| Team | Two platform teams | One team, Dart skills | One team, React skills |
| Best fit | Deep OS integration, platform-first UX, performance-critical apps | Branded UI, many screens, one design system | Teams with strong React web, sharing code with web |

From an iOS lead's view, add three points. First, the hybrid option: keep a native shell and embed a cross-platform framework for selected flows, or keep the core cross-platform and write performance-critical or OS-heavy features natively. Second, the cost of the boundary: every cross-platform app still needs people who understand Xcode, signing, extensions and Instruments, so native skills do not disappear. Third, Swift itself is moving cross-platform: Swift 6.3 added an official Android SDK, so sharing Swift business logic with Android is now an option to evaluate, not a curiosity.

### Q4. What is the most complex thing you have built on iOS?

Pick one system, not a list. Structure: the problem and constraints, the design you chose and the alternatives you rejected, the hardest bug or trade-off, and the measurable outcome. Good candidates: an offline-first sync engine with conflict resolution, a real-time feature with WebSockets and background reconnection, a modularisation that cut build times, a Swift 6 migration, a custom collection view layout with smooth scrolling at large data sizes, a performance rescue.

Describe data flow, threading, failure handling and how the team kept it maintainable. Screens are the least interesting part.

### Q5. How do you keep your iOS knowledge current?

Name specific habits and one concrete change you adopted on purpose. For example: watching the WWDC sessions for the frameworks you depend on and reading the "What's new" pages each June, following Swift Evolution proposals and the Swift forums for language changes, reading release notes of each Xcode version for deprecations and new warnings, and testing new features in a side project before adopting them at work.

Then give the example: "When Observation shipped I tried it on one feature first, measured fewer view updates compared to `ObservableObject`, wrote a short migration guide for the team and moved the rest over the next two releases. When approachable concurrency arrived in Swift 6.2, I enabled default `MainActor` isolation on our UI modules first, because most of their code already ran on the main thread."

### Q6. UIKit or SwiftUI for a new app in 2026?

For most new apps with a minimum of iOS 17 or later, start with SwiftUI and Observation, and drop into UIKit where SwiftUI is still weaker. The default has shifted because SwiftUI now covers navigation, lists, rich text editing and web content (both from iOS 26) and the current design language, and `@Observable` removed most of the invalidation problems of `ObservableObject`.

The mechanism behind the choice: SwiftUI views are value descriptions diffed by the framework, so you write less state-synchronisation code and get accessibility, Dynamic Type and dark mode largely for free. UIKit gives you direct control of the view hierarchy and lifecycle, which still matters for very complex scrolling, custom text layout, camera and media UIs, and precise animation choreography.

The senior part is the boundary. Decide the minimum iOS version first, because it decides which SwiftUI features you can use. Use `UIViewRepresentable` and `UIHostingController` deliberately, keep navigation in one system per flow, and keep business logic out of both frameworks so you can move a screen later. For an existing large UIKit app, do not rewrite; add new screens in SwiftUI behind hosting controllers and migrate when you touch a screen anyway.

### Q7. When would you not use SwiftUI?

This question tests honesty. Good answers:

- When the minimum deployment target is old enough that the APIs you need are missing, and back-porting them costs more than UIKit.
- Screens with very complex, heavily customised scrolling: large, constantly updating grids with custom layout and prefetching, where `UICollectionView` with compositional layout and diffable data sources gives more control and better profiling.
- Advanced text input and layout, such as a code editor or a custom text engine built on TextKit.
- Camera, video editing or drawing tools that are mostly custom rendering with Metal or AVFoundation, where SwiftUI adds little.
- A team with deep UIKit expertise and a deadline, where the risk of learning SwiftUI's identity and update model on the critical path is not worth it.

Then add nuance: the choice is per screen, not per app. Hosting in both directions makes a mixed app normal, and most large apps in 2026 are mixed.

### Q8. Why are you leaving your current role?

Stay forward-looking and short. Talk about what you want next, not what you dislike now. "I took the iOS platform from X to Y. I want a larger scope: a product where I can lead mobile architecture across several teams." Never criticise a previous employer or colleague. If the move is about compensation or relocation, you can say so plainly in one sentence and move on.

### Q9. How do you approach a question you cannot answer?

Say so early and reason from first principles. "I have not used that API. Based on how the runloop and Core Animation transactions work, here is what I expect, and here is how I would check it." Then offer the verification: a small test, a playground, the Swift Evolution proposal, the open-source Swift compiler or Foundation code, or a quick Instruments trace. Interviewers are testing how you behave when uncertain, because that is most of senior work. Bluffing about an API that the interviewer wrote at a previous job ends interviews quickly.

### Q10. Do you have any questions for us?

Always ask two or three. Prepare questions that show seniority and help you decide:

- "What does the iOS architecture look like today, and what is the biggest technical constraint you want this role to fix?"
- "What is your minimum iOS version, how much is SwiftUI versus UIKit, and where are you on the Swift 6 migration?"
- "How do you release: cadence, feature flags, phased release, how fast can you contain and fix a bad build?"
- "How do iOS, Android, backend and design make decisions together? Who owns API contracts?"
- "What would success look like for this role after six months?"

The behavioral page in section 16 has a longer list grouped by interviewer type.

## Recap

- The senior iOS loop has six kinds of round; the level decision is mostly made in system design and behavioral.
- Senior signals are depth on demand, trade-offs instead of favourites, team-level scope, and for leads, direction.
- The iOS track has 17 sections, from Swift and memory through concurrency, UIKit, SwiftUI, data, architecture, performance, testing and delivery to system design and leadership.
- Every topic follows the same structure: overview, mechanism, code, traps, questions, problems, recap.
- Use Practice mode as flashcards: answer out loud first, then reveal, and verify puzzles in a playground.
- The 4-week plan goes language and memory, concurrency and UI, engineering at scale, then design and leadership. The 1-week plan keeps the same order, compressed.
- Answer every technical question with: direct answer, mechanism, trade-off, real example.
- Stay current: Swift 6.4, iOS 27, approachable concurrency, `@Observable`, Swift Testing.
- Know when not to use SwiftUI and when not to go native. Honest trade-offs score higher than enthusiasm.
