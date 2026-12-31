---
title: How to Use This Guide
summary: What a senior React Native interview loop looks like, how the React Native track is organised, a 2-week ground-up plan for native and Flutter engineers, 4-week and 1-week plans, and a repeatable way to answer any question.
level: core
tags: [interview, study-plan, roadmap, react-native, typescript, senior]
checked: 2026-12-23
---

## Overview

A senior React Native interview is not a test of whether you remember the props of `FlatList`. It is four to six conversations, each checking something different: can you write correct TypeScript and React under time pressure, do you understand what happens between a state update and pixels on the screen, between a JavaScript call and the Swift or Kotlin code it reaches, between `await` and the next line on a single-threaded engine; can you design an app that survives flaky networks, over-the-air updates, two app stores and a team of twenty; and can you lead people without hiding behind "we". Most candidates prepare for the first conversation and lose the level in the others.

React Native loops have one more twist: they test three layers at once. The interviewer expects you to be fluent in **JavaScript and TypeScript** (closures, the event loop, promises), in **React** (rendering, hooks, reconciliation, memoization) and in **React Native itself** (the New Architecture, JSI, Fabric, TurboModules, Hermes, native modules in Swift and Kotlin, Expo, release and OTA). A strong native engineer can still fail a React Native loop on a stale closure in a `useEffect`, and a strong React web engineer can fail it on threading or release mechanics. This track covers all three layers.

This page explains how the loop works, how the track is organised, three study plans (including a ground-up plan for a native or Flutter engineer who has not shipped React Native), a structure for answering any technical question, and the "meta" questions that open and close most rounds.

## How a senior React Native interview loop works

Loops differ by company size. Startups compress everything into two or three calls, often with a take-home app. Large product companies run every round below. Companies with a big web React codebase often add a deeper JavaScript round; companies with heavy native integration (payments, media, maps) add a native modules round.

| Round | Length | What they test | What a senior answer looks like |
| --- | --- | --- | --- |
| Recruiter or hiring manager screen | 30 min | Fit, level, motivation, salary band | A two-minute story with scope, impact and why this role |
| JavaScript and React deep dive | 45 to 60 min | Closures, `this`, the event loop, promises, rendering, hooks, reconciliation | Mechanism first, then trade-offs, then a production example |
| React Native deep dive | 45 to 60 min | Threads, JSI, Fabric, TurboModules, Hermes, lists, navigation, animations, native modules | One level below the API, with what changed in the New Architecture |
| Live coding | 45 to 60 min | A JavaScript problem, a custom hook, or a small screen with an API, a list and loading states | Clarify, plan, write typed code, handle loading, empty and error states, test |
| Mobile system design | 45 to 60 min | Designing an app or feature end to end | Requirements, API, state, offline, threading, native boundaries, OTA, rollout |
| Behavioral and leadership | 45 to 60 min | Ownership, conflict, influence, mentoring, delivery | STAR stories with your own actions and measurable results |

```mermaid
flowchart LR
  A["Screen"] --> B["JS and React deep dive"]
  B --> C["React Native deep dive"]
  C --> D["Live coding"]
  D --> E["Mobile system design"]
  E --> F["Behavioral and leadership"]
  F --> G["Debrief and level decision"]
```

> [!NOTE]
> Take-home exercises are common in React Native hiring: usually a searchable, paginated list and a detail screen against a public API, sometimes with offline caching. The review call that follows is an architecture round. Expect to defend your folder structure, state choices (why TanStack Query and not Redux for server data), list performance, error handling, tests, and what you would change with more time.

### What changes at senior and lead level

At mid level the bar is "can build screens correctly with React Native". At senior and above the bar moves to **judgement**: choosing between options, explaining what breaks at scale, and making a team faster. Interviewers listen for four signals.

1. **Depth on demand.** You can go one level below the API. If you say "use `useCallback` to avoid re-renders", you can explain that it only helps when the child is memoized or the function is an effect dependency, that the React Compiler now inserts most of this memoization automatically, and that the real cost of a re-render in React Native is the JavaScript work plus any props that change on native views during commit.
2. **Trade-offs, not favourites.** You never say "Zustand is the best" or "Expo is only for prototypes". You say when each pays off, what it costs, and what you would pick for a given team and product.
3. **Scope.** Your examples involve modules, teams, releases, crash rates, OTA rollouts, incidents and migrations, not only screens.
4. **Both sides of the boundary.** A React Native lead is expected to be comfortable in Xcode and Android Studio: reading a native crash, writing a Turbo Native Module, fixing a Gradle or signing problem, judging when a feature should be native. This is where native and Flutter engineers have a real advantage; use it.

Lead and staff loops add **direction**: how the codebase should evolve, for example how to keep up with a React Native minor release every two months without stopping feature work, how to move a large app from bare React Native to Expo's Continuous Native Generation, or how to split a monolith into workspace packages. You will be asked how you got others to agree.

> [!SENIOR]
> The level decision is usually made in system design and behavioral rounds. A candidate who answers hooks trivia perfectly but gives feature-level answers in design is often levelled down. Spend at least a third of your preparation on sections 16 and 18.

## How the React Native track is organised

The track has nineteen sections, numbered 00 to 18. They build on each other: the language first, then React, then how React Native turns React into native views, then the UI, data and integration layers, then the engineering around them.

| No. | Section | What it covers | Typical round |
| --- | --- | --- | --- |
| 00 | Start Here | The loop, study plans, a concept map from SwiftUI and Flutter to React Native | All |
| 01 | JavaScript & TypeScript | Types and coercion, closures and `this`, prototypes, the event loop, promises, async/await, modules, TypeScript basics and advanced types | JS deep dive, coding |
| 02 | React Fundamentals & Hooks | Components, state and the render cycle, reconciliation and Fiber, effects, refs, context, memoization and the React Compiler, custom hooks, concurrent React and React 19, component patterns | React deep dive, coding |
| 03 | React Native Architecture | Threads, the legacy bridge and the New Architecture, JSI, Hermes, Fabric, Yoga, TurboModules, Codegen, bridgeless mode, Metro | RN deep dive, design |
| 04 | Core Components, Styling & Lists | Core components, Flexbox, platform-specific code, FlatList, SectionList and FlashList, forms and keyboard, images and media | RN deep dive, live coding |
| 05 | Navigation | React Navigation, Expo Router, typed routes, deep links, auth flows | RN deep dive, design |
| 06 | State Management | Context and `useReducer`, Redux Toolkit, Zustand, Jotai, MobX, TanStack Query, choosing and migrating | React deep dive, architecture |
| 07 | Networking, Storage & Offline | API layers, WebSockets and GraphQL, AsyncStorage, MMKV, secure storage, SQLite, offline-first sync | Design, deep dive |
| 08 | Native Modules & Integration | Turbo Native Modules and Fabric components in Swift and Kotlin, Expo Modules API, Nitro, brownfield apps, app lifecycle | RN deep dive, design |
| 09 | Expo & Tooling | Expo vs bare, Continuous Native Generation, config plugins, development builds, monorepos | RN deep dive, architecture |
| 10 | Animations & Gestures | Animated and the native driver, Reanimated and worklets, Gesture Handler, Skia | RN deep dive, live coding |
| 11 | Concurrency & Threading | JS, UI and background threads, async patterns, races and cancellation, offloading work, puzzles | RN deep dive, code review |
| 12 | Architecture & Design Patterns | SOLID and patterns in TypeScript, MVVM and clean architecture, DI, modularisation, design systems | Architecture, design |
| 13 | Performance & Debugging | Re-renders, startup, bundle size, memory, React Native DevTools and native profilers | RN deep dive, design |
| 14 | Testing | Jest, React Native Testing Library, Detox and Maestro, test strategy and CI | Deep dive, architecture |
| 15 | Release, CI/CD, Security & Accessibility | Environments and signing, CI/CD with EAS, fastlane and GitHub Actions, OTA updates, security, accessibility, localisation, observability | Deep dive, design |
| 16 | Mobile System Design | A design framework plus full senior case studies | System design |
| 17 | Problem Solving & Live Coding | JavaScript problems, output prediction, hooks problems, timed React Native exercises | Live coding |
| 18 | Senior, Leadership & Behavioral | Senior engineering questions, STAR stories, AI in interviews, rapid-fire revision | Behavioral, all |

If you interview for a cross-platform lead role, read the Flutter track's Platform Integration section and the iOS track's Concurrency section alongside sections 03, 08 and 11 here. Questions about bridging, threading and embedding sit on the boundary between the tracks, and comparing the three models clearly is a strong senior signal.

### How the sections depend on each other

```mermaid
flowchart TD
  JS["01 JavaScript and TypeScript"] --> R["02 React fundamentals"]
  R --> ARCH["03 RN architecture"]
  ARCH --> UI["04 Core UI and lists"]
  ARCH --> NAT["08 Native modules"]
  UI --> NAV["05 Navigation"]
  R --> STATE["06 State management"]
  STATE --> DATA["07 Networking and offline"]
  ARCH --> ANIM["10 Animations"]
  ARCH --> CONC["11 Concurrency"]
  NAT --> EXPO["09 Expo and tooling"]
  DATA --> DESIGN["16 System design"]
  CONC --> DESIGN
  EXPO --> REL["15 Release and OTA"]
  REL --> DESIGN
```

Sections 01 and 02 are the foundation. If you skip them because the syntax looks familiar from Swift or Dart, you will lose points on closures, reference equality and effect dependencies, which are exactly the places where native intuition is wrong.

## How each topic is structured

Every topic page uses the same parts in the same order. Knowing the order lets you skim fast on revision days.

| Part | What it gives you | How to use it |
| --- | --- | --- |
| Overview | What the topic is and why interviewers ask | Read once |
| How it works under the hood | The engine, React or framework mechanism behind the API | Read carefully, then explain it out loud without looking |
| Code examples | Typed, realistic TypeScript for React 19 and React Native 0.89, with Swift and Kotlin where the topic crosses the boundary | Type the important ones yourself in a sample app |
| Pitfalls and interview traps | The answers that sound right but are wrong | Re-read the day before |
| Interview questions | Usually 16 to 22 questions, fundamentals first, senior last | Practise in Practice mode |
| Problem solving | Exercises with collapsed solutions | Attempt before opening |
| Recap | 5 to 10 bullets | Final revision |

Callouts carry the highest-value lines on each page:

| Callout | Meaning |
| --- | --- |
| NOTE | Extra context, including the "Coming from Flutter or iOS" comparisons |
| TIP | A practical habit |
| WARNING | Something that breaks in production |
| TRAP | A classic wrong answer and the correct one |
| SENIOR | What turns a correct answer into a senior answer |

> [!NOTE]
> **Coming from Flutter or iOS:** many topics include a short comparison with concepts you already know: React re-render versus Flutter `build` and SwiftUI `body`, `useEffect` versus `initState` and `dispose` or SwiftUI `.task`, JSI versus Flutter FFI and platform channels, Fabric versus Flutter's three trees. Use them to anchor new ideas, but do not stop at the analogy. Interviewers ask about the places where the analogy breaks, and the topic text explains those.

### Practice mode and progress tracking

**Practice mode** hides every answer on a page, so each question becomes a card you reveal one at a time. Use it like flashcards:

1. Turn Practice mode on before you reach the questions.
2. Answer each question out loud, in full sentences, as if the interviewer is listening. Aim for 60 to 90 seconds per answer.
3. Reveal the answer and compare. Note what you missed: the direct answer, the mechanism, the trade-off or the example.
4. Mark weak questions and come back to them in two or three days.

Solutions in problem sections start collapsed whether or not Practice mode is on, so you can always attempt a problem first.

Mark a topic as finished only when you can answer its questions in Practice mode without hesitating, not when you have read it once.

> [!TIP]
> Keep two things open while you study: a Node REPL (or the browser console) for JavaScript puzzles, and a small Expo app on a real device for React Native behaviour. Every "what does this print" question takes ten seconds to verify in the REPL, and seeing a stale closure or a double-fired effect yourself (wrap the app in `<StrictMode>`) sticks far better than reading about it. Run `npx create-expo-app@latest` once on day one so the sandbox is ready.

## Study roadmap

There are three plans. Pick by where you start, not by how much time you wish you had.

| Plan | For | Time |
| --- | --- | --- |
| 2-week ground-up plan | Strong native iOS, Android or Flutter engineers who have not shipped React Native | About 2 hours a day for 14 days, then continue with weeks 3 and 4 of the 4-week plan |
| 4-week plan | Engineers who already ship React Native and want senior or lead depth | About 90 minutes on weekdays, 3 hours on one weekend day |
| 1-week plan | Anyone with an interview already booked | 4 hours a day |

### The 2-week ground-up plan for native and Flutter engineers

This plan assumes you know mobile engineering deeply (lifecycles, threading, lists, navigation, release) but not JavaScript, React or React Native. It front-loads the language and React mental model, because that is where your existing intuition misleads you, and it builds one small app in parallel so the concepts are attached to code you wrote.

**Week 1: the language and React**

| Day | Focus | Build in the sandbox app | Output |
| --- | --- | --- | --- |
| 1 | Read this page and the concept map topic for iOS and Flutter engineers. Values, references, equality and coercion | Create the Expo app, run it on a device | A list of the five mappings that surprised you most |
| 2 | Scope, closures, `this`; prototypes and classes at reading level | A counter with `useState` | Explain a closure capturing a variable versus a Swift capture list |
| 3 | The event loop, microtasks, timers, promises, async/await, `AbortController` | Fetch a list from a public API with loading and error states | Solve ten print-order puzzles without running them |
| 4 | Modules and modern syntax; TypeScript essentials: structural typing, unions, narrowing, generics | Type the API response with a discriminated union for loading state | Explain structural vs nominal typing with a Swift protocol example |
| 5 | Components, JSX, props, state and the render cycle; reconciliation and keys | Render the list with `FlatList` and stable keys | Explain "render is a function call, commit is the native update" |
| 6 | `useEffect`, cleanup, dependencies, Strict Mode; refs; context | Add search with a debounced effect that cancels stale requests | Explain why an object literal in a dependency array re-runs the effect |
| 7 | Memoization and the React Compiler; custom hooks and the rules of hooks; React 19 features | Extract `useDebounce` and `useProducts` hooks | Mock: 30 minutes of output puzzles and two hooks problems from section 17 |

**Week 2: React Native itself**

| Day | Focus | Build in the sandbox app | Output |
| --- | --- | --- | --- |
| 8 | How React Native works, the old bridge and the New Architecture, JSI and Hermes | Open React Native DevTools, read the Performance panel | Draw JS thread, UI thread, Fabric and native views from memory |
| 9 | Fabric, Yoga, TurboModules, Codegen, bridgeless mode, Metro | Read the generated native project after `npx expo prebuild` | Explain render, commit and mount and which thread runs each |
| 10 | Core components, Flexbox, platform-specific code, lists and FlashList | Switch the list to FlashList, add pull to refresh and infinite scroll | List the Flexbox defaults that differ from the web |
| 11 | Navigation with React Navigation or Expo Router; deep links; auth flows | Add a detail screen, typed params and a deep link | Explain native stack vs JS stack and what each renders |
| 12 | State: the landscape, Zustand, TanStack Query; storage with MMKV and secure storage | Move server data to TanStack Query and favourites to Zustand persisted in MMKV | Explain server state vs client state with your app as the example |
| 13 | Native modules: a Turbo Native Module or an Expo module in Swift and Kotlin; Expo, CNG and config plugins | Write a small Expo module that returns the battery level | Explain how a JS call reaches Swift with no bridge |
| 14 | Animations with Reanimated, threading and offloading work; OTA updates | Animate a favourite button with Reanimated | Mock: a full React Native deep-dive round in Practice mode |

After day 14, continue with week 3 and week 4 of the 4-week plan below. Your native background makes those weeks faster than for most React Native engineers, because release, performance and system design reasoning transfer almost directly.

> [!WARNING]
> Do not skip week 1 because the syntax looks familiar. TypeScript reads like Swift and Dart, but its runtime is JavaScript: objects compare by reference, closures capture variables from a specific render, there is no built-in cancellation, and numbers are 64-bit floats. Most native engineers fail React Native screens on exactly these points, not on React Native APIs.

### The 4-week plan

Plan for about 90 minutes on weekdays and 3 hours on one weekend day. Each week ends with a mock round.

**Week 1: JavaScript, TypeScript and React**

| Day | Focus | Output |
| --- | --- | --- |
| 1 | Read this page. Values, coercion, closures, `this` | List of 5 weak spots |
| 2 | Prototypes, the event loop, microtasks and timers | Solve ten print-order puzzles from section 17 |
| 3 | Promises, async/await, cancellation, concurrency limits | Implement a promise pool and retry with backoff |
| 4 | TypeScript essentials and advanced types for React | Type a reducer with a discriminated union and exhaustive `never` check |
| 5 | Render cycle, reconciliation, Fiber, keys | Explain why index keys break state, with an example |
| 6 | Effects, refs, context, memoization, React Compiler, React 19 | Explain `useEffectEvent` and when `useLayoutEffect` is right |
| 7 | Mock: 45 minutes of JavaScript problems and hooks problems | Note time per problem |

**Week 2: React Native internals and UI**

| Day | Focus | Output |
| --- | --- | --- |
| 8 | Threads, the legacy bridge, the New Architecture and its timeline | Explain why 0.82 removed the legacy architecture |
| 9 | JSI, Hermes, Fabric, Yoga, TurboModules, Codegen, bridgeless | Draw one frame from a tap to native views |
| 10 | Core components, styling, platform code, lists and FlashList | Tune a slow list and measure it in DevTools |
| 11 | Navigation and Expo Router, deep links, auth flows | Design the navigation tree of a real app with auth |
| 12 | Animations, Reanimated, gestures, the shared animation backend | Explain why an Animated layout animation drops frames and how 0.89 changes that |
| 13 | Concurrency: threads, races in effects, offloading work | Fix a stale-response race with `AbortController` |
| 14 | Mock: React Native deep-dive round, 20 questions in Practice mode | Score yourself honestly |

**Week 3: Engineering at scale**

| Day | Focus | Output |
| --- | --- | --- |
| 15 | State management landscape, Redux Toolkit, Zustand, TanStack Query | Choose state tools for a 15-engineer app and defend it |
| 16 | Networking, storage, offline-first sync | Design an outbox with retries and conflict rules |
| 17 | Native modules, Expo Modules API, Nitro, brownfield | Write a Turbo Native Module spec and its Swift and Kotlin sides |
| 18 | Architecture patterns, DI, modularisation, design systems | Sketch the package graph of a monorepo app |
| 19 | Performance: re-renders, startup, bundle size, memory, profiling tools | Profile one real slow screen with DevTools and a native profiler |
| 20 | Testing, CI/CD, signing, OTA updates and release strategy | Draw the pipeline from merge to staged store rollout plus OTA |
| 21 | Mock: a timed live-coding exercise from section 17 | Review against "what the interviewer looks for" |

**Week 4: Design and leadership**

| Day | Focus | Output |
| --- | --- | --- |
| 22 | System design framework | Practise the first 10 minutes: requirements and scope |
| 23 | Two design case studies | Draw both on paper in 40 minutes each |
| 24 | Two more design case studies | Add offline, native boundaries, OTA and rollout to each |
| 25 | Senior engineering questions | Answer 10 out loud |
| 26 | Behavioral: prepare 8 to 10 core STAR stories | One page per story with numbers |
| 27 | Full mock loop with a friend or a recorded session | List the three weakest answers |
| 28 | Rapid-fire revision, rest | Sleep well |

### The compressed 1-week plan

Use this when the interview is already booked. Skip anything you use daily and go straight to the questions in Practice mode.

| Day | Morning (2 h) | Evening (2 h) |
| --- | --- | --- |
| 1 | Closures, `this`, equality, event loop, promises | 15 output puzzles and 3 JavaScript problems, timed |
| 2 | Render cycle, reconciliation, effects, memoization, React Compiler, React 19 | Hooks questions in Practice mode, two hooks problems |
| 3 | Architecture: threads, JSI, Hermes, Fabric, TurboModules, bridgeless | Lists, navigation, animations, native modules |
| 4 | State management, networking, storage, offline | Testing, CI/CD, OTA, security, performance |
| 5 | System design framework and two case studies | One more case study, drawn under time |
| 6 | Senior engineering questions and STAR stories | Mock behavioral round, recorded |
| 7 | Rapid-fire revision sheet, all TRAP callouts | Rest. No new material |

> [!WARNING]
> Do not try to learn Redux Toolkit, MobX, Jotai and Zustand from zero in the week of the interview. Know one global store and TanStack Query deeply, and know the others well enough to compare them fairly. Interviewers respect depth and honest trade-offs over a list of libraries.

## How to answer a technical question

Use the same four steps for almost every question. It keeps answers short, complete and easy to follow.

1. **Direct answer.** One or two sentences that answer exactly what was asked.
2. **Mechanism.** How it works one level down: the engine, React's scheduler, the renderer, the thread, the native side.
3. **Trade-off.** When it is the right choice, what it costs, and what you would use instead.
4. **Real example.** A short story from production: what happened, what you did, what changed. If your production story is from Flutter or native, use it and say so; the reasoning transfers.

Here is the structure applied to a question that comes up in almost every loop.

**Question:** What happens between calling a state setter in React Native and the pixels changing on screen?

- **Direct answer:** The setter schedules a re-render; React runs the affected components to compute a new element tree, diffs it against the previous one, and Fabric turns the differences into a new immutable shadow tree, lays it out with Yoga and mounts the changes on the native views on the UI thread.
- **Mechanism:** The update is queued with a priority (a lane). Updates in the same event are batched, so three setters cause one render. In the render phase React calls your component functions on the JavaScript thread and, through JSI, creates or clones the matching nodes of the C++ shadow tree; no native view is touched. In the commit phase Fabric runs Yoga layout on the new shadow tree and makes it the current one, by default still on the JavaScript thread. In the mount phase the renderer applies the minimal set of view mutations (create, update props, insert, remove) on the UI thread, and the platform draws the next frame. Effects run after commit; layout effects run before the frame is painted, which is why `useLayoutEffect` can measure and adjust without a flicker in the New Architecture.
- **Trade-off:** Re-rendering is cheap only while component functions are cheap. A state update high in the tree re-runs every descendant that is not memoized, so placement of state and memoization (now mostly automated by the React Compiler) decide performance. Work that must run every frame, such as gesture-driven animation, should not go through React state at all; it belongs on the UI thread with Reanimated or the native driver.
- **Example:** "On a ride-tracking screen we updated the driver's position in a top-level `useState` every second, which re-rendered the whole map screen and its bottom sheet. We moved the position into a store with a selector so only the marker component subscribed, and moved the marker animation to Reanimated shared values. JavaScript frame drops on mid-range Android went from frequent to rare in the DevTools Performance panel."

> [!NOTE]
> **Coming from Flutter or iOS:** this is the same shape as Flutter's `setState` marking an element dirty, `build` producing new widgets, and the render tree doing layout and paint; or SwiftUI invalidating a view through the attribute graph and re-evaluating `body`. The difference is the last step: React Native does not paint anything itself. It drives real `UIView` and Android `View` objects, like UIKit, while Flutter paints every pixel with its own engine.

> [!TIP]
> If you do not know an answer, say what you do know and how you would find out: "I have not used Nitro Modules in production, but from how JSI host objects work I would expect calls to be synchronous and avoid serialisation. I would confirm the threading model in its docs and with a small benchmark." That is a senior answer. Guessing with confidence is not.

## Pitfalls and interview traps

> [!TRAP]
> **Describing the old bridge as current.** "React Native sends JSON messages over an asynchronous bridge" was true for the legacy architecture. Since React Native 0.82 the New Architecture is the only architecture: JavaScript talks to native through JSI, rendering goes through Fabric, and native modules are TurboModules. Describe the bridge as history, and explain why it was replaced.

> [!TRAP]
> **Treating React Native as a WebView.** React Native renders real platform views. It is not Cordova or Ionic. Saying "it is basically a web app" fails an architecture round immediately.

> [!TRAP]
> **"Expo is only for prototypes."** That was a common view around 2019. With development builds, config plugins, Continuous Native Generation and the Expo Modules API, Expo is the default recommended way to start a React Native app, and large production apps run on it. The senior answer explains what you still might drop to bare React Native for, and why that list is short.

> [!TRAP]
> **Starting with history or context.** Interviewers often decide in the first 20 seconds whether you understood the question. Lead with the answer, then explain. "It depends" is only acceptable when you immediately say on what.

> [!TRAP]
> **Answering "which is best" with a favourite.** "Redux is outdated, use Zustand" fails. A senior answer compares two or three options on team size, server versus client state, tooling, boilerplate and testability, then picks one for a stated context.

> [!TRAP]
> **Using "we" for everything.** In behavioral and design rounds, "we" hides your contribution. Say "the team decided" for context and "I" for what you did.

> [!TRAP]
> **Treating the system design round as a component round.** The interviewer wants requirements, API contracts, data flow, state ownership, offline behaviour, what runs on which thread, what is native, how you ship fixes over the air, and how you roll back. Components and styles come last, if at all.

> [!WARNING]
> Outdated answers cost credibility. Know what is current in December 2026: React Native 0.89 is the latest stable, with 0.88 and 0.87 still supported and a new minor roughly every two months. React Native 0.89 ships React 19.3. The New Architecture is the only architecture since 0.82, and bridgeless mode is always on. Hermes V1 is the default engine since 0.84. Expo SDK 58 is stable on React Native 0.88 and SDK 59 is in beta on 0.89. React Navigation 7 is the stable major, with 8 in pre-release. Reanimated 4 is New Architecture only and moved worklets into `react-native-worklets`. The React Compiler reached 1.0 in October 2025. Microsoft App Center, and the CodePush service hosted on it, was retired on 31 March 2025, so OTA updates mean EAS Update, a self-hosted CodePush server or another provider. If your answer still says "enable the New Architecture with a flag" or "use CodePush from App Center", update it.

## Interview questions

These are the "meta" questions that open or close most rounds. They look easy and are often answered badly, especially by experienced engineers moving into React Native from another stack.

### Q1. Tell me about yourself.

Use a two-minute structure: **present, past, proof, purpose.** This is a template, not a script. Fill it with your own facts.

1. **Present (20 seconds):** current role, scope and what you own. "I lead mobile engineering for a consumer app used in N markets. I own the client architecture, the module structure and the release process for a team of N engineers across iOS and Android."
2. **Past (30 seconds):** the arc that got you here. "I started in native iOS with UIKit and Swift, then led a cross-platform team, and for the last few years I have owned architecture for a large cross-platform app."
3. **Proof (50 seconds):** two achievements with numbers. "I led a modularisation that cut CI time from N to M minutes. I designed the offline and sync layer that took crash-free sessions from X to Y percent in low-connectivity markets."
4. **Purpose (20 seconds):** why this role, and why React Native now. "I want to apply that architecture and release experience to a React Native platform used by several teams, where the boundary between JavaScript and native is a big part of the job."

> [!SENIOR]
> If React Native is new to you, do not hide it and do not apologise for it. Put it in the purpose: name what transfers (architecture, threading, native modules, release, system design), what you have already done to close the gap (the concept map, a sample app, a native module you wrote), and one React Native specific insight that shows you went deep, for example how Fabric's render, commit and mount phases compare to the Flutter pipeline you know.

### Q2. Why React Native?

Answer for the product first, then for the engineering, then admit the costs.

**Product:** one codebase for iOS and Android with real native controls, so the app behaves like the platform (navigation transitions, text input, accessibility) without building those behaviours twice. Over-the-air updates let you fix JavaScript bugs without waiting for store review, within store rules. If the company has a React web product, people, design tokens, business logic and tooling can be shared.

**Engineering:** TypeScript and the React model are known by a very large pool of engineers, and Fast Refresh gives a fast inner loop. Since the New Architecture, JavaScript can call native code synchronously through JSI, Fabric supports concurrent React and synchronous layout, and you can drop to Swift, Kotlin or C++ where a feature needs it. Expo provides managed native project generation, builds and updates, which removes most of the historical pain of upgrades.

**Honest costs:** every non-trivial app still needs people who are comfortable in Xcode and Gradle, native dependencies drive the upgrade schedule, a single JavaScript thread means heavy work must be moved deliberately, and very custom, animation-heavy or graphics-heavy UIs need extra libraries (Reanimated, Skia) or native code. A senior answer names how you would mitigate each.

### Q3. You have strong native and Flutter experience but little React Native in production. Why should we hire you for this role?

This is the most important question for a candidate crossing stacks, so prepare it deliberately. Structure it as **transfer, evidence, gap plan**.

**Transfer.** "Most of what makes a senior React Native engineer valuable is not React Native syntax: it is architecture, state ownership, threading, performance, native integration, release and incident handling, and leading a team. I have done those at scale. React Native apps fail in production at the native boundary and in release mechanics more often than in components, and that is where I am strongest."

**Evidence.** "I have prepared seriously: I built a sample app with Expo, TanStack Query, Zustand and Reanimated, wrote a Turbo Native Module in Swift and Kotlin, and I can explain Fabric's render, commit and mount phases and how they compare to Flutter's pipeline. Concepts such as reconciliation and keys map closely to Flutter's element tree and keys, which I use daily."

**Gap plan.** "Where I am still building depth is the React ecosystem itself: idioms, library history, and the habits that come from years of hooks. In my first month I would pair on reviews with your strongest React engineers, take on a performance or native-integration task where I add value immediately, and keep a written list of team conventions."

Avoid claiming production experience you do not have. Interviewers check with one follow-up question, and honesty about the gap plus evidence of fast learning scores better than a stretched claim.

### Q4. Native vs Flutter vs React Native: how do you choose?

There is no universal winner. Choose by product needs, team and constraints, and be fair to the options you do not use.

| Criteria | Native (Swift, Kotlin) | Flutter | React Native |
| --- | --- | --- | --- |
| Rendering | UIKit, SwiftUI, Views, Compose | Own engine (Impeller) paints every pixel | Real platform views driven from JavaScript through Fabric |
| Language and runtime | Swift and Kotlin, compiled ahead of time | Dart, AOT-compiled in release | TypeScript compiled to Hermes bytecode |
| Native API access | Immediate, including day-one features | Plugins, platform channels, Pigeon, FFI | TurboModules, Fabric components, Expo Modules, JSI |
| Look and feel | Exactly native | Pixel-identical across platforms; native look must be built | Native controls; platform differences show through |
| Code updates without store review | No (except server-driven UI) | Limited, third-party solutions | Yes, JavaScript OTA via EAS Update and others |
| Team | Two platform teams | One team, Dart skills | One team, TypeScript and React skills, shared with web |
| Best fit | Deep OS integration, platform-first UX, performance-critical apps | Branded UI, custom design system, consistent pixels | Teams with React web, frequent iteration, native look with shared code |

Then add three senior points. First, the hybrid option: brownfield React Native inside a native app, or a React Native app with native modules and screens where needed. Second, the cost of the boundary: every cross-platform app still needs native expertise for builds, signing, extensions, widgets, crashes and performance. Third, the organisation: the best choice is often decided by who you can hire and what already exists (a React web team, a native platform team), not by benchmarks.

### Q5. Expo or bare React Native for a new app in 2026?

Expo, for almost every new app. The React Native team itself recommends starting with a framework, and Expo is the main one. With development builds you can use any native library, config plugins apply native configuration as code, and Continuous Native Generation means the `ios` and `android` folders are generated from config instead of being hand-maintained, which makes upgrades far cheaper. You also get Expo Router, the Expo Modules API, EAS Build, Submit and Update if you want them, though the hosted services are optional.

The mechanism behind the trade-off: bare React Native gives you full ownership of the native projects, which suits brownfield apps (React Native embedded in an existing native app), teams with heavy custom native build logic, or companies that cannot adopt the Expo toolchain for policy reasons. Even then you can use Expo modules in a bare app. The cost of bare is that every native change and every upgrade is manual diffing of native projects.

The senior part: separate the three meanings of "Expo" (the framework and SDK, the CNG workflow, the EAS cloud services) and decide each separately. Many large apps use the Expo SDK and CNG but build on their own CI.

### Q6. What is the most complex thing you have built?

Pick one system, not a list. Structure: the problem and constraints, the design you chose and the alternatives you rejected, the hardest bug or trade-off, and the measurable outcome. Good candidates for a React Native role: an offline-first sync engine, a real-time feature with WebSockets and reconnection, a native module for a performance-critical path, a migration to the New Architecture, a list rendering thousands of rich items smoothly, a modularisation into workspace packages, an OTA release process with staged rollouts and rollback.

If your best story is from Flutter or native, tell it and connect it explicitly: "The same design would map to React Native like this: the sync engine as a TypeScript module over SQLite, the heavy diffing in a native module or a worklet runtime, state exposed through TanStack Query." That shows transfer, which is what they are hiring for.

### Q7. How do you keep your React Native knowledge current?

Name specific habits and one concrete change you adopted on purpose. React Native moves fast: a minor release roughly every two months, with only the latest three minors supported.

- Read the React Native release blog posts and the changelog for every minor, and the React blog for React releases.
- Follow the Expo changelog for each SDK, because Expo often packages new React Native capabilities first.
- Watch the React Native community discussions and proposals repository for upcoming changes, and React Conf and App.js talks.
- Use the React Native Upgrade Helper diff for every upgrade, and keep a test app to try a release candidate before the team does.

Then give the example: "When the React Compiler reached 1.0, I enabled it on one feature package first, measured renders with the Profiler before and after, removed manual `useMemo` and `useCallback` where the compiler covered them, and wrote a short guide on the patterns it cannot optimise."

### Q8. When would you not use React Native?

This question tests honesty. Good answers:

- Apps whose core experience is deep OS integration: widgets, watch apps, car and TV platforms beyond what the ecosystem supports, complex extensions, low-level Bluetooth or audio pipelines. You can still use React Native for the rest, but if most of the app is native, the cross-platform layer adds cost.
- Graphics-heavy or real-time rendering apps (games, video editors, AR) where most work happens in Metal, Vulkan, OpenGL or a game engine.
- A product that must adopt each new platform design language and API on day one across the whole UI.
- A company with strong, separate native teams and no React expertise, where moving to React Native means retraining everyone for a modest gain.
- Very small binary size or memory budgets, since the JavaScript engine and bundle add a baseline cost.

Then add nuance: the choice is often per feature, not per app. Brownfield React Native inside a native app, or native screens inside a React Native app, are both normal.

### Q9. Why are you leaving your current role?

Stay forward-looking and short. Talk about what you want next, not what you dislike now. "I have taken our mobile architecture from X to Y. I want a larger scope on a React Native platform shared by several teams." Never criticise a previous employer or colleague. If the move is about compensation or relocation, say so plainly in one sentence and move on.

### Q10. How do you approach a question you cannot answer?

Say so early and reason from first principles. "I have not used that API. Based on how Fabric commits shadow trees and how JSI calls work, here is what I expect, and here is how I would check it." Then offer the verification: a small reproduction in an Expo app, the React Native source (it is open source, including the C++ renderer), the RFC in the discussions and proposals repository, or a profile in React Native DevTools. Interviewers are testing how you behave when uncertain, because that is most of senior work. Bluffing about a library the interviewer maintains ends interviews quickly.

### Q11. How would you get productive on our React Native codebase in the first 30 days?

Give a plan with outputs, not a list of intentions.

1. **Week 1: run and map.** Build and run both platforms from a clean checkout and fix anything undocumented. Read the architecture docs and the last few incident reviews. Draw the package and navigation graph.
2. **Week 2: ship something small.** Take a bug or small feature that crosses JavaScript and native code, so you learn the build, the review process and the release pipeline end to end.
3. **Week 3: measure.** Profile startup, one heavy list and one animation on a mid-range Android device. Compare with whatever budgets exist.
4. **Week 4: propose.** Write a short document with three improvements ranked by impact and cost, for example an upgrade plan to the latest minor, a list migration to FlashList, or moving server data to TanStack Query.

The senior part: you learn the team before changing it. Ask why things are the way they are before proposing a change; many odd decisions have a reason in a past incident.

### Q12. Do you have any questions for us?

Always ask two or three. Prepare questions that show seniority and help you decide:

- "Which React Native version are you on, how far behind the latest minor are you, and how do you plan upgrades?"
- "Do you use Expo and Continuous Native Generation, or do you maintain the native projects by hand? Why?"
- "How much of the app is native code, and who owns it?"
- "How do you release: store cadence, OTA updates, staged rollouts, and how fast can you roll back a bad JavaScript bundle?"
- "What is the state management approach, and is there anything you would like to change about it?"
- "What would success look like for this role after six months?"

The behavioral topic in section 18 has a longer list grouped by interviewer type.

## Recap

- A senior React Native loop tests three layers: JavaScript and TypeScript, React, and React Native itself, plus system design and leadership, where the level is usually decided.
- Senior signals are depth on demand, trade-offs instead of favourites, team-level scope, comfort on both sides of the native boundary, and for leads, direction.
- The track has 19 sections, from the language and React through architecture, UI, state, data, native integration, Expo, animations, concurrency, patterns, performance, testing and release, to system design and leadership.
- Native and Flutter engineers should follow the 2-week ground-up plan first: the language and React week matters most, because closures, reference equality and effects are where native intuition misleads.
- Use Practice mode as flashcards: answer out loud first, then reveal, and verify puzzles in a REPL or a sandbox app.
- Answer every technical question with: direct answer, mechanism, trade-off, real example.
- Stay current: React Native 0.89, React 19.3, New Architecture only since 0.82, Hermes V1, Expo SDK 58 and 59, React Navigation 7, Reanimated 4, React Compiler 1.0, App Center retired.
- Know when not to use React Native and when Expo is not enough. Honest trade-offs score higher than enthusiasm.
