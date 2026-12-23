---
title: The React Native System Design Framework
summary: A time-boxed framework for the 45 to 60 minute React Native design round, a reference client architecture, the axes that only exist in React Native (JS versus native work, threads, state layers, native modules, bundle, OTA), the standard building blocks and how to argue trade-offs at senior level.
level: senior
tags: [system-design, architecture, react-native, expo, ota, native-modules, state-management, performance, interviews]
---

## Overview

The **React Native system design round** looks like any mobile design round. You get a product prompt ("Design a chat app", "Design a social feed", "Design the driver app") and 45 to 60 minutes, and you design the **client**: modules, data flow, state, persistence, networking, realtime, push, background work, performance, security and rollout, plus the **contract** with the backend. Nobody asks you to shard a database.

What changes is the set of decisions the interviewer expects you to make out loud. A native iOS candidate is judged on actors, background modes and memory. A React Native candidate is judged on all of that **plus** a second layer of choices that do not exist in a single-platform app:

- **Where each piece of work runs.** JavaScript on the JS thread, native code on the UI thread or a background queue, or a worklet on the UI runtime. A design that parses 2 MB of JSON on the JS thread while a list is scrolling will drop frames however good the boxes on the whiteboard look.
- **Which state lives in which layer.** Server cache, client store, local database, navigation state, form state. React Native gives you many libraries for each and no default, so the interviewer wants to hear a decision and a reason.
- **What is JavaScript and what is native.** Push decryption on a locked phone, background uploads, a payment SDK, a camera pipeline. Some of these cannot be JavaScript, and saying so early is a strong signal.
- **Two release trains.** A binary goes through the stores, but the JavaScript bundle can be updated over the air. That gives you a rollback lever native teams do not have, and a new class of bugs (a new bundle on an old binary) they do not have either.
- **Bundle and startup.** Hermes bytecode, how much code runs before the first screen, and what you lazily load.

This page gives you the skeleton with time boxes, a reference architecture you can draw from memory, the React Native specific axes with the default choice for each in December 2026 (React Native 0.89, React 19.3, Expo SDK 58 on React Native 0.88, New Architecture only), the standard building blocks, and the mistakes that cost a level. The case studies in this section apply it.

> [!NOTE]
> **Coming from Flutter or iOS:** the shape of the answer is the one you already give. Clarify, put numbers on it, agree the API, draw layers, trace one flow, go deep where the risk is. The new parts are the JS and native split (similar to deciding what goes through a Flutter platform channel or FFI, but more central, because your whole UI layer is JavaScript), and OTA updates: native iOS has nothing equivalent, and Flutter only has them through a third party, Shorebird.

## How it works under the hood

### How the React Native round differs from a backend round and a native round

| Concern | Backend round | Native iOS or Android round | React Native round |
| --- | --- | --- | --- |
| Unit of scale | Requests per second | Millions of devices | Millions of devices on two platforms, many OS versions and many binary plus bundle combinations |
| Deployment | Deploy and roll back in minutes | Store review, staged rollout, no rollback | Store binaries with no rollback, plus OTA bundles that can be rolled back within one runtime version |
| Concurrency | Thread pools you size | Main thread plus actors, coroutines or queues | One JS thread for app logic, a UI thread, Fabric's background layout, native module threads and optional worklet runtimes |
| Main performance risk | Tail latency | Main thread hangs, memory | JS thread saturation, re-renders, list virtualisation, bridge-free but still costly native calls, startup bundle work |
| Platform code | Not applicable | All of it | A choice per feature: pure JS, a community library, an Expo module, or your own Turbo or Nitro module |
| Contract | You own both sides | API serves every installed binary | API serves every installed binary **and** every bundle that can run on it |
| Team | Backend engineers | Platform specialists | Mostly TypeScript engineers plus a few people who can write Swift and Kotlin, which shapes what you should build in native |

> [!SENIOR]
> Say it in the first minute: "I will design the React Native client and treat the backend as services I agree a contract with. The risks I will watch are the JS thread budget, the boundary between JavaScript and native code, and the fact that we ship two kinds of artefact: store binaries that cannot be rolled back and OTA bundles that can. I will decide early which parts must be native." It tells the interviewer you know which round you are in.

### The framework at a glance

```mermaid
flowchart TD
  A["1. Clarify the product and the platform setup"] --> B["2. Requirements and numbers"]
  B --> C["3. API contract"]
  C --> D["4. Client architecture: JS layers and native layer"]
  D --> E["5. State layers, threads and one traced flow"]
  E --> F["6. Deep dives: offline, realtime, lists, media, native"]
  F --> G["7. Performance, startup, memory, battery"]
  G --> H["8. Security and privacy"]
  H --> I["9. Testing, observability, OTA and store rollout"]
  I --> J["10. Trade-offs and wrap-up"]
```

| Step | 45-minute round | 60-minute round | On the board when you finish the step |
| --- | --- | --- | --- |
| Clarify | 3 min | 5 min | Core journeys, the business-critical action, platforms, Expo or bare, greenfield or brownfield |
| Requirements and numbers | 4 min | 5 min | Functional list, non-functional targets, 3 to 5 numbers, out of scope |
| API contract | 5 min | 7 min | Endpoints or channels, models, pagination, idempotency, errors, versioning |
| Client architecture | 7 min | 9 min | Layer diagram split into JS and native, packages, native modules named |
| State, threads, one flow | 6 min | 8 min | State layer per kind of data, one flow traced across threads |
| Deep dives | 12 min | 16 min | Two or three areas chosen by risk or by the interviewer |
| Performance, security, testing, rollout | 5 min | 6 min | Budgets, storage of secrets, test plan, metrics, flags, OTA and store plan |
| Trade-offs | 3 min | 4 min | Big decisions with rejected alternatives, what changes at 10x |

> [!TIP]
> If nobody has pulled you into a deep dive by minute 20 of a 45-minute round, pick one yourself: "The riskiest part is the message list on low-end Android: lots of heterogeneous rows, images, and a keyboard. Let me go deep there." Choosing the risky part is the senior signal; waiting to be asked is not.

### Step 1: Clarify the product and the platform setup

Ask the two or three product questions whose answers change the architecture (critical action, offline needs, freshness, scale of lists and groups), then the React Native shaped questions that most candidates skip:

- **Expo with Continuous Native Generation, or a bare app?** With Expo you get config plugins, EAS Build and EAS Update, and you regenerate `ios/` and `android/` from configuration. Bare gives you full control of native projects. Most greenfield apps in 2026 use Expo; many large existing apps are bare. It changes how you add a Notification Service Extension, a widget or a custom native SDK.
- **Greenfield or brownfield?** Embedding React Native screens in an existing native app changes navigation, startup, state sharing and the release process. Covered in the Brownfield Integration and App Lifecycle topic.
- **Which React Native and minimum OS versions?** On React Native 0.82 and later you are on the New Architecture only, so every native library must support Fabric and TurboModules (or work through the interop layer). The 0.89 template targets Android SDK 37 and new iOS projects default to Swift Package Manager.
- **Is OTA allowed and how is it governed?** Some regulated businesses forbid it or require it to go through change control. It changes your rollback story completely.
- **Which native SDKs are non-negotiable?** Payments, maps, analytics, identity verification, video. Each one is a dependency on a React Native wrapper that may lag behind, or a module you write and own.
- **Web too?** React Native Web or Expo Router on web changes how you pick libraries (no native-only list or storage) and where you draw the platform boundary.
- **Team shape.** "How many engineers can write Swift and Kotlin?" If the answer is one, a design that needs four custom native modules is a staffing risk, and saying that is a lead-level observation.

If the interviewer says "your call", state the assumption and write it down: "Expo SDK 58 with prebuild, React Native 0.88, iOS 17 and Android 8 minimum, OTA allowed for JS-only fixes."

### Step 2: Requirements and the numbers that matter

Write functional requirements as a short numbered list and non-functional ones as targets. Then put three to five numbers on the board. Useful React Native numbers:

| Number | Why it matters |
| --- | --- |
| **16.7 ms per frame at 60 Hz, 8.3 ms at 120 Hz** | Both the JS thread and the UI thread have this budget during scrolling and animation. A JS task longer than a frame delays touch handling and state updates. |
| **Cold start to first useful screen under 2 s on a mid-range Android** | Includes native init, loading Hermes bytecode, running module initialisers, the first render and the first network or cache read. |
| **Bundle of 5 to 15 MB of Hermes bytecode for a large app** | Hermes memory-maps bytecode, so size hurts less than it did with JavaScriptCore parsing source, but module initialisation still costs time if everything is required at start. |
| **Low-end Android with 2 to 3 GB RAM and a slow CPU** | The device that decides your list, image and animation design. Test there, not on the latest iPhone. |
| **List of 1,000 to 100,000 rows** | Decides virtualisation (FlashList, FlatList tuning) and whether the list reads from memory or a database. |
| **Payload sizes** | 300 KB of JSON parsed on the JS thread can take tens of milliseconds on a slow phone. Page it, trim it, or parse it off the JS thread. |
| **OTA update size and frequency** | A 3 MB bundle diff to millions of users every day costs bandwidth and battery; it also decides how fast a fix reaches people. |

> [!TIP]
> Turn every number into a design consequence. "A 1,000-member group with read receipts per message would be 1,000 events per message, so receipts are watermarks." "The feed page is 40 posts with author objects repeated, so the API returns posts and users separately and the client normalises them."

### Step 3: The API contract

The contract is the same discipline as on any client: resources and verbs, cursor pagination, idempotency keys on every write that matters, a typed error model, and a realtime channel if freshness needs it. Three React Native specific points:

1. **Generate the types.** An OpenAPI or GraphQL schema generates TypeScript types and a client, so the contract is checked at compile time in the app. That is cheaper in TypeScript than in most native stacks, so not doing it is a missed opportunity.
2. **Validate at the boundary.** TypeScript types disappear at runtime. A server that sends `null` where the type says `string` will crash a render later, far from the request that caused it. Validate responses with a schema library (for example `zod`) at the API layer, at least in development and for critical endpoints, and degrade unknown enum values to a fallback.
3. **Three compatibility surfaces, not one.** The API must serve old binaries, old bundles on old binaries, and new bundles on old binaries. Send the app version, the **runtime version** and the **update ID** in a header so the server can branch, and so logs can tell which bundle produced a request.

### Step 4: A reference client architecture for React Native

```mermaid
flowchart TD
  subgraph JS["JavaScript: Hermes on the JS thread"]
    NAV["Navigation: React Navigation or Expo Router"] --> SCR["Feature screens: components"]
    SCR --> VM["Hooks as view models"]
    VM --> SC["Server cache: TanStack Query or RTK Query"]
    VM --> CS["Client state: Zustand or Redux Toolkit"]
    VM --> REPO["Repositories and use cases"]
    SC --> API["Typed API client"]
    REPO --> API
    REPO --> DB["Local database: SQLite through JSI"]
    SYNC["Sync engine and outbox"] --> DB
    SYNC --> API
    RT["Realtime client"] --> SYNC
  end
  subgraph NATIVE["Native: Swift, Kotlin, C++"]
    FAB["Fabric renderer and Yoga"]
    MODS["Turbo, Expo or Nitro modules"]
    PUSH["Push services and extensions"]
    BG["Background transfer and tasks"]
    SEC["Keychain and Keystore"]
  end
  SCR --> FAB
  REPO --> MODS
  MODS --> SEC
  MODS --> BG
  PUSH --> DB
```

What to say while drawing:

- **Screens are thin.** A screen renders props and calls hooks. The hook (`useChat`, `useFeed`) is the view model: it composes queries, client state and commands. This is MVVM with hooks, covered in the App Architecture topic.
- **One source of truth per kind of data.** Server data that you only display lives in the server cache. Data that must survive offline and be written locally lives in the database, and the UI subscribes to it. Ephemeral UI state lives in components or a small client store. Never two copies of the same messages.
- **Repositories hide where data comes from.** The screen does not know whether a message came from the socket, the database or a push.
- **The native layer is a short, named list.** Every box under "Native" is either a well-maintained library or a module you own. Name which.
- **Packages, not folders.** In a monorepo, `features/*`, `core/api`, `core/db`, `core/design-system` and `native-modules/*` are workspace packages with lint rules that stop features importing each other. Covered in the Dependency Injection and Modularisation topic.

> [!NOTE]
> **Coming from Flutter or iOS:** hooks as view models play the role of a Bloc or Riverpod notifier, or an `@Observable` view model. The server cache (TanStack Query) has no exact equivalent in Flutter's standard stack; think of it as a repository plus a cache plus stale-while-revalidate plus request de-duplication, all keyed by a query key.

### Step 5: The axes that only exist in React Native

This step is where a React Native answer earns its level. Cover each axis briefly in the main pass; go deep on the ones the prompt stresses.

#### Axis 1: JavaScript versus native, and where each piece of work runs

| Work | Default place | Why |
| --- | --- | --- |
| Rendering decisions, business logic, state | JS thread | That is what React Native is for, and it can be updated OTA |
| Layout calculation | Fabric, in C++, can run off the JS thread | Yoga computes layout on the shadow tree; you do not schedule it |
| Image decode, resize and caching | Native (expo-image, which uses SDWebImage and Glide) | Decoding megapixels in JS is never right |
| Gesture-driven animation | UI thread through Reanimated worklets or the native driver | It must not wait for a busy JS thread |
| Large JSON parsing, crypto, compression | Native module, or server-side trimming | Long synchronous JS work blocks input and rendering |
| Database queries | SQLite in C via a JSI binding, async to JS | The query runs in native code; only results cross into JS |
| Background upload and download | Native background session or WorkManager | JS may not be running when the transfer finishes |
| Push handling on a locked phone | Native Notification Service Extension and Android messaging service | No JS runtime in an iOS extension, tight memory |
| Payment, camera, maps, video | Native SDK behind a library | Platform UI and security requirements |

> [!SENIOR]
> The rule to state: "JavaScript owns decisions; native owns pixels, bytes and anything that must run when the JS runtime is not alive." Then name the exceptions you accept. A senior candidate also notes the cost of the other direction: every native module is code a TypeScript-only team cannot easily change, test or update OTA.

#### Axis 2: Threads and the frame budget

React Native in 2026 (bridgeless, Fabric, JSI) has these execution contexts:

- **JS thread:** one thread running Hermes. React renders, effects, state updates, your business logic and most library code run here. Blocking it delays everything React does, including responding to touches that need JS.
- **UI (main) thread:** native views, mounting Fabric's changes, native gestures and native-driven or worklet animations.
- **Background layout:** Fabric can compute layout off the main thread; React's concurrent features let it prepare trees without committing.
- **Worklet runtimes:** Reanimated runs small functions (worklets) on the UI thread in a separate JS runtime, so an animation keeps running when the JS thread is busy.
- **Native module threads:** each module decides; async methods normally run on a background queue and resolve a promise.

Covered in depth in the Threading Model topic. In the design round you only need to say which work goes where, and what protects the frame budget: virtualised lists, no heavy work during scroll, transitions (`startTransition`) for non-urgent updates, and animation on the UI thread.

> [!NOTE]
> **Coming from Flutter or iOS:** the JS thread is closest to the Dart main isolate: one thread, an event loop, and the UI freezes if you block it. Unlike Flutter, painting is native and happens on the platform's UI thread, so a busy JS thread freezes *updates* and JS-driven interaction while native scrolling and UI-thread animations can continue.

#### Axis 3: State layers

| Kind of state | Default choice | Alternatives worth naming | Notes |
| --- | --- | --- | --- |
| Server data you display | TanStack Query | RTK Query, Apollo or urql for GraphQL | Caching, de-duplication, retries, refetch on focus and reconnect |
| Data you write locally and sync | SQLite (expo-sqlite or op-sqlite), often with Drizzle | WatermelonDB, Realm only for legacy | The database is the source of truth; UI subscribes |
| Global client state | Zustand | Redux Toolkit for large teams with strict conventions, Jotai | Session, preferences, cross-screen UI state |
| Local UI state | `useState`, `useReducer` | | Never global by default |
| Form state | react-hook-form with zod | | Uncontrolled inputs keep typing off the render path |
| Navigation state | React Navigation or Expo Router | | Deep links map to it |
| Small persisted values | MMKV (v4 is built on Nitro Modules) | AsyncStorage | Flags, last-seen cursors, settings |
| Secrets | expo-secure-store or Keychain and Keystore modules | | Tokens, keys |

Covered in depth in the State Management Landscape topic. In the round, the signal is that you **separate server cache from client state** and never copy server data into a global store "so every screen can see it".

#### Axis 4: Lists and rendering

Most product prompts are lists: messages, posts, rides, products. Say early: "Every long list is FlashList v2 with stable keys, `getItemType` for heterogeneous rows, memoised cells and fixed aspect ratios from the server so rows do not jump." FlashList v2 (2025) is a rewrite for the New Architecture: it no longer needs `estimatedItemSize`, measures items synchronously, and supports `maintainVisibleContentPosition` (on by default) and a `masonry` prop. FlatList with tuning is still fine for small lists. Covered in the Lists topic.

#### Axis 5: Native modules: use, wrap, or write

For each native capability, choose in this order:

1. **A maintained library** that supports the New Architecture (check its release history and issues, not its stars).
2. **An Expo module** (`expo-*`), often the best maintained option even in bare apps.
3. **Your own module**: the **Expo Modules API** for most product work (Swift and Kotlin, little boilerplate, config plugins for native setup), a **Turbo Native Module** with Codegen when you want the core mechanism and a typed spec, or **Nitro Modules** when you need very low call overhead or rich object types. Covered in the Expo Modules API and Nitro topic.

State the cost: a module is native code to maintain on every React Native upgrade, and changes to it need a new binary.

#### Axis 6: Bundle and startup

- **Hermes V1 is the default engine since 0.84.** Release builds ship precompiled bytecode, so there is no parse step at start.
- **What runs before the first frame** is what costs time: module initialisers, eager imports of every screen, synchronous storage reads, analytics SDK init. Lazy-load screens (navigators load screens on demand when you use `getComponent` or file-based routes), defer non-critical SDKs until after the first screen, and read the minimum from storage synchronously.
- **Bundle size** matters for OTA download and memory. Measure with a bundle visualiser and keep heavy dependencies (date libraries, lodash builds, icon sets) out.

Covered in the Startup Time, Bundle Size and Memory topic.

#### Axis 7: Two release trains: binaries and OTA bundles

```mermaid
flowchart LR
  subgraph BIN["Store binary: native code"]
    B1["Runtime version 42"]
  end
  subgraph OTA["OTA bundles: JS and assets"]
    U1["Update A"] --> U2["Update B"] --> U3["Update C"]
  end
  B1 --> U1
  B1 --> U2
  B1 --> U3
  NEW["Native change"] --> B2["Runtime version 43: new binary through review"]
```

- **The runtime version is the compatibility key.** An OTA bundle only runs on a binary with the same runtime version. With EAS Update, the `fingerprint` policy computes it from everything that affects native code, so a forgotten native change cannot be shipped as JS.
- **What OTA can change:** JavaScript, styles, images and other bundled assets. **What it cannot:** native modules, permissions, entitlements, the React Native version, native SDK versions.
- **Rollback.** You can publish with a percentage (`eas update --rollout-percentage=10`), widen it, revert it, roll back to a previous update or to the bundle embedded in the binary. That makes OTA your fastest kill switch for JS bugs.
- **Policy.** Store rules allow interpreted code updates that do not change the app's primary purpose. Use OTA for fixes and small changes, not to ship features that bypass review.
- **The CodePush gap.** Microsoft retired App Center, including its hosted CodePush service, on 31 March 2025. Teams moved to EAS Update, a self-hosted CodePush server (Microsoft published one) or other hosted services. Covered in the OTA Updates and Release Strategy topic.

> [!WARNING]
> OTA introduces a bug class native teams do not have: **a rollback can run older JavaScript against data that newer JavaScript already migrated.** A database migration or a persisted-state schema change shipped in an update must be backward compatible, or must be gated to a new runtime version. Saying this unprompted is one of the strongest senior signals in a React Native design round.

#### Axis 8: Expo or bare

Prefer Expo with Continuous Native Generation unless there is a reason not to: native projects are generated from `app.json` and config plugins, upgrades are a dependency bump plus a prebuild, and EAS covers builds, submissions and updates. Bare makes sense for large brownfield apps, heavily customised native projects, or organisations with their own build infrastructure. "Ejecting" is no longer a one-way door: you can use Expo modules, EAS Build and EAS Update in a bare app. Covered in the Expo versus Bare topic.

### Step 6: The standard building blocks

#### Networking

A typed client on `fetch` (built in, supports `AbortController`) or axios if you want interceptors out of the box. Add: a base URL per environment, request IDs, auth with **single-flight token refresh**, timeouts through an `AbortController` that a timer aborts, retries with jittered backoff only for idempotent requests, and response validation at the boundary. The server cache sits on top.

#### Persistence

- **SQLite** for anything relational, large, queried or synced. `expo-sqlite` (async API, change listeners, works with Drizzle) or `op-sqlite` (JSI, very fast, extensions such as SQLCipher). WatermelonDB adds lazy loading and a sync protocol on top of SQLite.
- **MMKV** for small key-value data read synchronously at start (theme, last tab, feature flag snapshot).
- **Secure storage** (Keychain on iOS, Android Keystore-backed storage) for tokens and keys.
- **Persisted server cache:** TanStack Query can persist its cache to storage for instant cold starts.

#### Images and media

`expo-image` for decoding, memory and disk caching, placeholders (BlurHash or ThumbHash), transitions, `recyclingKey` for recycled list cells, and `Image.prefetch`. Request sizes that match the slot (width times `PixelRatio.get()`) from an image CDN. `expo-video` for playback.

#### Sync engine and outbox

For any app that writes while offline: write the local change and an **outbox row in one transaction**, let one worker drain the outbox with idempotency keys, and let one sync engine apply server events to the database. The UI only reads the database. Covered in the Databases and Offline-First Sync topic.

#### Realtime

A WebSocket client with heartbeat, reconnect with backoff and jitter, resubscribe, and **catch-up over HTTP after every reconnect**. Connect while the app is active; disconnect in the background (`AppState`, or the `useAppState()` hook in React Native 0.89). Server-Sent Events for one-way streams if the platform supports them well enough for you.

#### Push

FCM on Android, APNs on iOS, usually through `expo-notifications` or a vendor SDK. Notification content that must be decrypted or enriched needs **native code**: a Notification Service Extension on iOS (a separate process with no React Native runtime) and a `FirebaseMessagingService` on Android. Plan these as native components from the start.

#### Background work

Background JavaScript is rationed and unreliable. `expo-background-task` uses `BGTaskScheduler` on iOS and `WorkManager` on Android with a 15-minute minimum interval, and iOS may run it hours later. Use it for opportunistic refresh only. Anything that must finish (an upload) is a native background transfer.

#### Analytics, logging, crash reporting

Batched analytics events written to a local queue and flushed on a timer or in the background. Crash reporting for both JS and native crashes (Sentry or Crashlytics), with **source maps uploaded for every binary and every OTA update**, tagged with the update ID.

#### Feature flags and remote config

Typed flags with compiled-in defaults, a cached snapshot read synchronously at start, refreshed in the background. Flags are evaluated per runtime version so you can switch off a feature on the one binary where it misbehaves.

### Step 7: Offline and realtime choices

| Need | Pattern |
| --- | --- |
| Show the last screen offline | Persist the server cache, render it immediately, revalidate |
| Write offline | Local database plus outbox, optimistic UI, idempotent server |
| Seconds-level freshness | WebSocket in the foreground, push in the background, HTTP catch-up on reconnect |
| Minutes-level freshness | Refetch on focus and on reconnect (`focusManager`, `onlineManager` wired to `AppState` and NetInfo) |
| Conflicts | Server is authority with per-field merge, or last-writer-wins with a version check, or CRDTs for collaborative text |

### Step 8: Performance, memory and battery

Name budgets and the tools that check them: cold start target, frames dropped during the main scroll (React Native DevTools Performance panel with its Frames track in 0.89, Perfetto, Instruments), memory ceiling on a 3 GB Android, images sized to their slot, no socket in the background, batched network calls, and React Compiler 1.0 or careful memoisation to cut re-renders.

### Step 9: Security and privacy

- Tokens in Keychain or Keystore, never in AsyncStorage or MMKV without encryption.
- **The JS bundle is public.** Hermes bytecode is not obfuscation; anyone can extract strings. No secrets in the bundle or in `EXPO_PUBLIC_*` variables.
- TLS, optional certificate pinning with a rotation plan, deep link validation, and screen protection for sensitive screens.
- OTA updates are code delivery: sign them (EAS Update supports code signing) and protect the publishing credentials like a release key.

### Step 10: Testing, observability and rollout

- **Tests:** unit tests for pure logic and reducers with Jest, component tests with React Native Testing Library, contract tests for the API layer, end-to-end with Maestro or Detox for the business-critical journey, and native unit tests for any module you own.
- **Observability:** crash-free sessions per binary *and* per update, startup time, JS errors, slow frames, API error rates, and business metrics for the critical action.
- **Rollout:** feature flags for behaviour, staged store rollouts for binaries (phased release on iOS, staged rollout on Google Play), percentage rollouts for OTA updates, a kill switch per risky feature, and a minimum-version gate for binaries you must retire.

### Versioning and compatibility

| Surface | Problem | Mitigation |
| --- | --- | --- |
| API and old binaries | A year-old binary still calls you | Additive changes, versioned endpoints, tolerant clients, minimum-version gate |
| OTA bundle and binary | New JS expects a native module that is not there | Runtime version from a native fingerprint; JS that treats optional native modules as optional (`TurboModuleRegistry.get` can return null) |
| OTA bundle and persisted data | Rollback runs old JS on migrated data | Additive migrations, versioned persisted state, migrations tied to runtime version |
| Server and many bundles | The server cannot tell which JS sent a request | Send app version, runtime version and update ID in headers |

### How to talk about trade-offs

Use the same sentence shape every time: **decision, reason, cost, what would change my mind.**

> "I will keep messages in SQLite and have the screen subscribe to a query, not hold them in TanStack Query, because messages are written locally and must survive offline. The cost is that I own a schema and migrations. If this were a read-only feed I would use TanStack Query with a persisted cache instead."

> "I will write the push decryption in Swift and Kotlin, not in JavaScript, because the iOS extension cannot host the React Native runtime. The cost is native code that only two engineers can change, so I will keep it small and share the crypto core through a C library."

### Mistakes that level you down

- Treating React Native as "a WebView" or as "native with a slower bridge". The bridge is gone; describe JSI, Fabric and TurboModules.
- Putting all server data in Redux or Zustand and refetching by hand.
- Ignoring the JS thread: heavy parsing, sorting or crypto on it during scroll.
- Using `ScrollView` with `map` for a long list.
- Promising background JavaScript that runs reliably every few minutes.
- Claiming OTA can ship anything, or forgetting runtime versions.
- Forgetting the Notification Service Extension or Android service is native.
- No mention of low-end Android.
- Naming five libraries per layer without choosing one.

### What interviewers score: senior versus staff

| Area | Senior | Staff or lead |
| --- | --- | --- |
| Scope | A clean client design with the right state layers and native boundary | The design plus how three teams build it in parallel, package boundaries, ownership |
| Trade-offs | Justifies each choice | Names the reversible and irreversible ones and spends time on the latter |
| Release | Feature flags and staged rollout | OTA governance, runtime version policy, update and binary compatibility matrix, incident playbook |
| Native | Knows what must be native | Decides who owns native modules, how upgrades are staffed, how to avoid a library becoming a blocker |
| Measurement | Lists metrics | Defines SLOs per journey, alerts per update ID, and how the team acts on them |

### The checklist before you say "done"

- Critical action has idempotency, retries and a dashboard.
- Every kind of data has exactly one source of truth.
- Each long list is virtualised; each row has a stable key and a known size.
- Nothing heavy runs on the JS thread during interaction.
- Push, background transfer and secure storage are native and named.
- Offline behaviour is stated for reads and writes.
- OTA and binary compatibility are explained, including rollback and data migrations.
- Security: tokens, bundle secrets, deep links.
- Testing and observability are tied to the risks you named.

## Code examples

### Typed API client with context headers, timeouts and validation

```typescript
// core/api/client.ts
import * as Updates from 'expo-updates';
import * as Application from 'expo-application';
import { Platform } from 'react-native';
import { z } from 'zod';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly retryable: boolean,
  ) {
    super(message);
  }
}

type TokenProvider = {
  getAccessToken(): Promise<string | null>;
  // Single-flight, see next example. null means signed out; it throws when the refresh could not be done.
  refresh(rejectedToken: string | null): Promise<string | null>;
};

export function createApiClient(baseUrl: string, tokens: TokenProvider) {
  // Headers that let the server and logs know exactly which code sent a request.
  const contextHeaders: Record<string, string> = {
    'X-App-Version': Application.nativeApplicationVersion ?? 'unknown',
    'X-Runtime-Version': Updates.runtimeVersion ?? 'none',
    'X-Update-Id': Updates.updateId ?? 'none',
    'X-Platform': Platform.OS,
  };

  async function request<T>(
    path: string,
    schema: z.ZodType<T>,
    init: Omit<RequestInit, 'headers'> & {
      headers?: Record<string, string>;
      idempotencyKey?: string;
      timeoutMs?: number;
    } = {},
    attempt = 0,
  ): Promise<T> {
    const token = await tokens.getAccessToken();

    // One controller aborts on either a timeout or the caller's own signal.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 15_000);
    const forwardAbort = () => controller.abort();
    if (init.signal?.aborted) forwardAbort(); // it may have been aborted while we read the token
    init.signal?.addEventListener('abort', forwardAbort);

    let response: Response;
    let body: any;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          ...contextHeaders,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(init.idempotencyKey ? { 'Idempotency-Key': init.idempotencyKey } : {}),
          ...init.headers,
        },
      });
      // Read the body before the timer is cleared, so the timeout covers it too.
      body = await response.json().catch((error) => {
        if (controller.signal.aborted) throw error;
        return null; // empty or not JSON
      });
    } finally {
      clearTimeout(timer);
      init.signal?.removeEventListener('abort', forwardAbort);
    }

    if (response.status === 401 && attempt === 0) {
      const fresh = await tokens.refresh(token);
      if (fresh) return request(path, schema, init, attempt + 1); // one retry, same idempotency key
    }
    if (!response.ok) {
      throw new ApiError(
        response.status,
        body?.code ?? 'unknown',
        body?.message ?? response.statusText,
        response.status >= 500 || response.status === 429 || response.status === 408,
      );
    }
    // Types vanish at runtime: validate so bad data fails here, not inside a render.
    return schema.parse(body);
  }

  return { request };
}
```

### Single-flight token refresh

```typescript
// core/auth/tokenStore.ts
import * as SecureStore from 'expo-secure-store';

let inFlight: Promise<string | null> | null = null;

async function doRefresh(rejectedToken: string | null): Promise<string | null> {
  // Another request may already have refreshed: use its token instead of refreshing again.
  const current = await SecureStore.getItemAsync('access_token');
  if (current && current !== rejectedToken) return current;

  const refreshToken = await SecureStore.getItemAsync('refresh_token');
  if (!refreshToken) return null;
  const res = await fetch('https://api.example.com/auth/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken }),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 400 || res.status === 401) {
    // Only a real rejection ends the session.
    await SecureStore.deleteItemAsync('refresh_token');
    await SecureStore.deleteItemAsync('access_token');
    return null; // caller routes to sign-in
  }
  // 5xx, timeout or offline: keep the session, fail this request only.
  if (!res.ok) throw new Error(`Token refresh failed: ${res.status}`);
  const { accessToken, refreshToken: next } = await res.json();
  await SecureStore.setItemAsync('refresh_token', next); // rotation: the old one is dead, save this first
  await SecureStore.setItemAsync('access_token', accessToken);
  return accessToken;
}

export const tokenStore = {
  getAccessToken: () => SecureStore.getItemAsync('access_token'),
  // Ten requests failing with 401 at once share one refresh. A second refresh
  // with a rotated token would be rejected and log the user out.
  refresh(rejectedToken: string | null): Promise<string | null> {
    inFlight ??= doRefresh(rejectedToken).finally(() => {
      inFlight = null;
    });
    return inFlight;
  },
};
```

### Wiring the server cache to app state and connectivity

```tsx
// app/providers.tsx
import { AppState, Platform, type AppStateStatus } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { QueryClient, focusManager, onlineManager } from '@tanstack/react-query';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister';
import { createMMKV } from 'react-native-mmkv';
import type { ReactNode } from 'react';

// React Native has no window focus or navigator.onLine, so tell TanStack Query.
onlineManager.setEventListener((setOnline) =>
  // isConnected is null while unknown: do not pause every query for that.
  NetInfo.addEventListener((state) => setOnline(state.isConnected !== false)),
);

AppState.addEventListener('change', (status: AppStateStatus) => {
  if (Platform.OS !== 'web') focusManager.setFocused(status === 'active');
});

const mmkv = createMMKV({ id: 'query-cache' });
const persister = createAsyncStoragePersister({
  // The async persister accepts a synchronous storage too.
  storage: {
    getItem: (key) => mmkv.getString(key) ?? null,
    setItem: (key, value) => mmkv.set(key, value),
    removeItem: (key) => {
      mmkv.remove(key);
    },
  },
  throttleTime: 1_000,
});

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, gcTime: 24 * 60 * 60 * 1000, retry: 2 },
  },
});

export function Providers({ children }: { children: ReactNode }) {
  return (
    <PersistQueryClientProvider
      client={queryClient}
      persistOptions={{
        persister,
        maxAge: 24 * 60 * 60 * 1000,
        // Bump when cached data shapes change, so a rollback never reads a newer shape.
        buster: 'cache-v3',
      }}
    >
      {children}
    </PersistQueryClientProvider>
  );
}
```

### Typed feature flags with compiled-in defaults and runtime-version targeting

```typescript
// core/flags/flags.ts
import { createMMKV } from 'react-native-mmkv';
import * as Updates from 'expo-updates';
import { useSyncExternalStore } from 'react';

const defaults = {
  chatTypingIndicators: true,
  feedVideoAutoplay: true,
  newCheckoutFlow: false,
} as const;

export type FlagName = keyof typeof defaults;
type Snapshot = Record<FlagName, boolean>;

const storage = createMMKV({ id: 'flags' });
let snapshot: Snapshot = readCached();
const listeners = new Set<() => void>();

function readCached(): Snapshot {
  // Synchronous read at start: MMKV is memory-mapped, so this is cheap.
  const raw = storage.getString('snapshot');
  return raw ? { ...defaults, ...JSON.parse(raw) } : { ...defaults };
}

export async function refreshFlags(fetchRemote: (ctx: object) => Promise<Partial<Snapshot>>) {
  // The server evaluates rules per runtime version and update, so a feature can be
  // switched off on exactly the binary plus bundle combination that misbehaves.
  const remote = await fetchRemote({
    runtimeVersion: Updates.runtimeVersion,
    updateId: Updates.updateId,
  });
  snapshot = { ...defaults, ...remote };
  storage.set('snapshot', JSON.stringify(snapshot));
  listeners.forEach((l) => l());
}

export function useFlag(name: FlagName): boolean {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    () => snapshot[name],
  );
}
```

### Minimum-version gate that understands binaries and updates

```typescript
// core/release/versionGate.ts
import * as Application from 'expo-application';
import * as Updates from 'expo-updates';

type GatePolicy = {
  minimumBinary: string; // below this the app shows a blocking "update from the store" screen
  recommendedBinary: string; // below this a dismissible banner
  blockedUpdateIds: string[]; // updates known to be broken
};

function compare(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export async function evaluateGate(policy: GatePolicy) {
  const binary = Application.nativeApplicationVersion ?? '0';
  if (compare(binary, policy.minimumBinary) < 0) return { kind: 'forceStoreUpdate' } as const;

  // A broken OTA update: fetch and apply whatever the channel now serves
  // (a rollback publishes the good bundle or points back to the embedded one).
  if (Updates.updateId && policy.blockedUpdateIds.includes(Updates.updateId)) {
    try {
      const result = await Updates.fetchUpdateAsync();
      if (result.isNew || result.isRollBackToEmbedded) await Updates.reloadAsync();
    } catch {
      // Offline or server error: keep running and try again at the next check.
    }
  }
  if (compare(binary, policy.recommendedBinary) < 0) return { kind: 'suggestStoreUpdate' } as const;
  return { kind: 'ok' } as const;
}
```

### A composition root with interfaces at the seams

```tsx
// app/dependencies.tsx
import { createContext, use, type ReactNode } from 'react';
import type { ChatRepository } from '@acme/chat-domain';
import type { Analytics } from '@acme/analytics';

export type Dependencies = {
  chat: ChatRepository;
  analytics: Analytics;
};

const DependenciesContext = createContext<Dependencies | null>(null);

export function DependenciesProvider({ value, children }: { value: Dependencies; children: ReactNode }) {
  // React 19: the context object is the provider.
  return <DependenciesContext value={value}>{children}</DependenciesContext>;
}

export function useDependencies(): Dependencies {
  const deps = use(DependenciesContext);
  if (!deps) throw new Error('DependenciesProvider is missing');
  return deps;
}

// In tests: <DependenciesProvider value={{ chat: fakeChat, analytics: noopAnalytics }}>
```

### A native boundary declared as a typed spec

```typescript
// native-modules/secure-crypto/src/NativeSecureCrypto.ts
import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

// Codegen reads this spec and generates the native interfaces for Swift/Obj-C++ and Kotlin.
// The boundary is narrow on purpose: bytes in, bytes out, no business logic.
export interface Spec extends TurboModule {
  encrypt(conversationId: string, plaintextBase64: string): Promise<string>;
  decrypt(conversationId: string, ciphertextBase64: string): Promise<string>;
  hasSession(conversationId: string): boolean; // synchronous through JSI, cheap
}

// get, not getEnforcing: an OTA bundle running on an older binary may not have it.
export default TurboModuleRegistry.get<Spec>('SecureCrypto');
```

## Pitfalls and interview traps

> [!TRAP]
> **"React Native is slow because of the bridge."** In 2026 there is no bridge: React Native has been New Architecture only since 0.82, and in 0.89 bridgeless mode is always on. JS calls native through JSI, Fabric renders from a C++ shadow tree, and TurboModules load lazily. Performance problems now come from what you do on the JS thread and how much you render, not from serialisation.

> [!TRAP]
> **"We can ship the new payments SDK with an OTA update."** A native SDK is native code, so it needs a new binary and a new runtime version. OTA ships JavaScript and assets only.

> [!TRAP]
> **Putting every API response in a global Redux or Zustand store.** You re-implement caching, de-duplication, invalidation and retries badly, and you create a second copy that goes stale. Server data belongs in a server cache or a local database.

> [!TRAP]
> **"We will sync every 5 minutes in the background with JavaScript."** iOS decides when background tasks run and may not run them for hours; Android vendors kill apps. Background JS is opportunistic. Use push to trigger work and native background transfers for uploads.

> [!TRAP]
> **Assuming the bundle hides secrets.** Hermes bytecode can be decompiled and strings read. An API key in the bundle is public. Keep secrets on the server and use short-lived tokens.

> [!TRAP]
> **"OTA lets us roll back anything."** It rolls back JavaScript. It does not roll back data your new JavaScript migrated, server-side changes, or a binary. Design migrations to be backward compatible.

> [!WARNING]
> A design that needs ten custom native modules in a team of TypeScript engineers will stall at the first React Native upgrade. Count the native surface and staff it.

> [!SENIOR]
> When the interviewer asks "why React Native at all?", do not get defensive. Give the honest trade: one codebase and one team for two platforms, OTA fixes and fast iteration, against a JS thread budget, a dependency on library maintainers and the need for some native skills. Then say what would push you to native for a specific surface (a camera-heavy editor, a watch app, a widget).

## Interview questions

### Q1. How is a React Native system design round different from a native iOS or Android one?

The skeleton is the same: clarify, requirements, API, architecture, deep dives, rollout. What changes is that I have to make three extra kinds of decision out loud. First, where each piece of work runs: JavaScript on the JS thread, native code on the UI thread or a background queue, or a worklet on the UI runtime, because a busy JS thread drops frames and delays touches. Second, what is JavaScript and what is native, because some things cannot be JavaScript at all, such as a Notification Service Extension, and every native module is a maintenance cost for a TypeScript-heavy team. Third, release: I ship binaries through the stores and JavaScript bundles over the air, so I need runtime versions, compatibility rules and a rollback story for both. A native candidate does not have the OTA lever, and does not have its risks either.

### Q2. Walk me through how you would spend 45 minutes.

Three minutes to clarify the product and the platform setup: critical action, offline, Expo or bare, brownfield, minimum versions, whether OTA is allowed. Four minutes on requirements and three to five numbers. Five on the API contract, including idempotency and pagination. Seven on the architecture, drawn as JS layers above a short native layer. Six on state layers and one traced flow across threads. Twelve on two deep dives I choose by risk, for example the offline send pipeline and the list. Five on performance, security, testing and the release plan, and three on trade-offs and what changes at ten times the scale. If nobody pulls me into a deep dive by minute 20, I pick one.

### Q3. Which clarifying questions change a React Native architecture the most?

Expo with prebuild or bare, because it decides how I add native targets such as extensions and how upgrades work. Greenfield or brownfield, because embedding React Native in a native app changes startup, navigation and state sharing. Whether OTA is allowed and governed, because it changes my rollback and hotfix story. Which native SDKs are mandatory, because each needs a New Architecture compatible wrapper or a module we own. Minimum OS versions and the oldest devices, usually a low-end Android, because they set the performance budget. And how many people can write Swift and Kotlin, because that caps how much native code I can responsibly design in.

### Q4. Draw the client architecture you would start from.

Two horizontal bands. The top band is JavaScript on Hermes: navigation, feature screens, hooks as view models, then a server cache (TanStack Query), a small client store (Zustand), repositories, a typed API client, a sync engine with an outbox, a realtime client, and a local SQLite database accessed through a JSI binding. The bottom band is native: Fabric and Yoga, a short named list of modules (secure storage, crypto, background transfer, a payment SDK), push services and extensions. I explain the arrows: screens never call the network directly, every network path writes into the cache or the database, and the native band only contains things that must be native. Then I name the packages in the monorepo and the rule that features cannot import each other.

### Q5. How do you decide whether something should be JavaScript or native?

I start from "JavaScript owns decisions, native owns pixels, bytes and anything that must run when JS is not alive". So business rules, state and screens are JavaScript, because the team can change them quickly and ship fixes over the air. Image decoding, video, camera, cryptography on large payloads, background transfers and push handling in extensions are native, either because of performance or because there is no JS runtime there. In between, I check whether a maintained library or an Expo module already exists. If I must write one, I keep the boundary narrow, bytes in and bytes out, so the native part has no business logic that would need frequent changes. The cost I always state is that native code needs a new binary to change and fewer people can maintain it.

### Q6. Explain the threads in a modern React Native app and what blocks what.

The JS thread runs Hermes: React renders, effects, state updates and my logic. The UI thread owns native views, mounts Fabric's changes, runs native gestures and UI-thread animations. Fabric's layout can be computed off the main thread from the C++ shadow tree. Reanimated runs worklets in a separate runtime on the UI thread. Native modules run async methods on their own queues. If I block the JS thread for 200 ms, native scrolling continues but nothing driven by JS updates: taps that need a JS handler wait, state changes do not render, JS-driven animations freeze. If I block the UI thread, everything freezes. So during scroll and animation I keep JS work short, move animations to the UI thread and push heavy computation into native code or the server.

### Q7. How do you choose the state layers for a new app?

I classify data first. Server data I only display goes to TanStack Query, which gives me caching, de-duplication, stale-while-revalidate, retries and refetch on focus and reconnect. Data the user writes and that must work offline goes to a local SQLite database that the UI subscribes to, with an outbox for writes. Cross-screen client state such as the session, preferences or a draft goes to a small Zustand store. Local UI state stays in components, forms use react-hook-form, and small persisted values use MMKV. The decision I defend is never copying server data into the client store. On a big team with strict conventions I might choose Redux Toolkit with RTK Query instead of Zustand plus TanStack Query, for one consistent pattern and tooling.

### Q8. What does OTA change about your design?

It adds a second release train. JavaScript and assets can ship in hours and roll back in minutes, so I can fix JS bugs without store review and run percentage rollouts. But an update only runs on a binary with the same runtime version, so I use a fingerprint-based runtime version to make sure a native change always forces a new binary. It also changes compatibility: the API now serves new bundles on old binaries, so I send the runtime version and update ID in headers. Data migrations shipped in an update must survive a rollback to older JavaScript. And it changes operations: updates need code signing, source maps per update, crash dashboards split by update ID, and a written policy for what is allowed over the air, because store rules forbid changing the app's purpose.

### Q9. App Center CodePush is gone. What do you use for OTA in 2026?

Microsoft retired App Center, including hosted CodePush, on 31 March 2025. For an Expo or Expo-modules app the default is EAS Update with `expo-updates`: channels and branches, runtime versions with a fingerprint policy, percentage rollouts, rollbacks to a previous update or to the embedded bundle, and code signing. Teams that cannot use a hosted service self-host, either with Microsoft's open-sourced CodePush server or with the Expo updates protocol, which has a documented self-hosting path. Other hosted CodePush-compatible services exist too. Whatever the tool, I evaluate the same things: runtime version safety, staged rollout, rollback, signing, observability by update ID and data residency.

### Q10. How do you keep a lot of data on screen without dropping frames?

Virtualise every long list with FlashList v2, which recycles cells and no longer needs size estimates. Give each row a stable key and an item type, keep row components memoised and cheap, and send image aspect ratios from the server so rows do not resize after load. Use expo-image with sizes that match the slot and a `recyclingKey`. Do not run heavy work in render or in effects that fire during scroll. Move gesture-driven animations to the UI thread with Reanimated. Use transitions for non-urgent updates. And measure on a low-end Android with the DevTools Performance panel rather than guessing.

### Q11. How do you get data to the user when the app is not running?

Push is the main trigger, and even that is best effort. For simple notifications the server sends display content. For encrypted or enriched content I use native code: a Notification Service Extension on iOS, which runs in its own process without React Native, and a `FirebaseMessagingService` on Android handling data messages. Both read keys from shared secure storage and may write to a shared database so the app opens with the data already there. For periodic refresh, `expo-background-task` uses `BGTaskScheduler` and `WorkManager`, but it runs at the system's discretion with a 15-minute minimum interval, so it is an optimisation, never a guarantee. On launch the app always catches up over HTTP.

### Q12. What would you do about startup time?

First measure cold start on a mid-range Android, split into native init, bundle load, the first render and first data. Hermes already loads precompiled bytecode, so the usual cost is what my code does before the first frame: eager imports of every screen, SDK initialisation, synchronous storage reads, a big provider tree. I lazy-load screens, defer analytics and non-critical SDKs until after the first screen, read only a small snapshot synchronously from MMKV, render the persisted cache immediately, and start the first network request as early as possible. For a feed or a dashboard I can even start the first request from native code at process start and hand the result to JavaScript.

### Q13. How do you handle compatibility across binaries, bundles and the API?

I name three surfaces. The API must serve every binary in the wild, so changes are additive, enums tolerate unknown values and I have a minimum-version gate. The bundle must match the binary, so runtime versions come from a native fingerprint and JS checks for optional native modules with `TurboModuleRegistry.get` rather than assuming they exist. Persisted data must survive rollback, so migrations are additive or tied to a runtime version and persisted cache formats carry a version that old code can reject. To debug all this, every request carries the app version, runtime version and update ID.

### Q14. How do you roll out a risky change?

Behind a feature flag with a compiled-in default of off, evaluated per runtime version. If the change is JavaScript only, I ship it in an OTA update to 5 or 10 percent, watch crash-free sessions, JS errors and the business metric for that update ID, then widen. If it needs native code, it goes in a binary with a phased release on iOS and a staged rollout on Google Play, still dark behind the flag, and I turn the flag on gradually once enough users have the binary. The kill switch is the flag; the fast fix is an OTA update; the slow fix is a new binary; and the last resort is a minimum-version gate.

### Q15. Where do people go wrong with security in React Native apps?

They assume the bundle is private. Hermes bytecode can be decompiled and strings extracted, so API keys or "obfuscated" logic in JavaScript are public; `EXPO_PUBLIC_` variables are inlined into the bundle by design. They store tokens in AsyncStorage, which is plain files. They trust deep link parameters. And they forget that OTA is code delivery: if the publishing credentials leak, an attacker can ship code to every user, so I sign updates and protect the credentials like a signing key. The fixes are server-side secrets, Keychain and Keystore for tokens, validation of every deep link, signed updates and pinning only with a rotation plan.

### Q16. Expo or bare for a new large app?

Expo with Continuous Native Generation by default. I get config plugins for native setup, reproducible native projects, easier React Native upgrades, EAS Build, Submit and Update, and a large set of maintained modules. A custom native module or extension is still possible through the Expo Modules API and config plugins, so the old "you will have to eject" fear does not apply. I would choose bare when I am embedding React Native into a large existing native app, when the native projects are heavily customised in ways that are hard to express as plugins, or when the company has its own build system. Even then I can use Expo modules and EAS Update in a bare app.

### Q17. What mistakes make an interviewer score a React Native candidate lower?

Describing the old bridge as current. Putting server data in a global store. Ignoring the JS thread, for example sorting thousands of items in render. Using a `ScrollView` for a long list. Promising reliable background JavaScript. Claiming OTA can ship native changes. Forgetting that push decryption needs native code. Never mentioning low-end Android. Listing libraries without choosing one and saying why. And not having a rollout or rollback plan for either release train.

### Q18. What separates a staff-level React Native design answer from a senior one?

A senior answer gets the client right: state layers, the native boundary, lists, offline, OTA. A staff answer also designs the organisation around it: package boundaries that let several teams work in parallel, who owns each native module and how React Native upgrades are staffed every two months, an OTA governance policy, an incident playbook that says when to flag off, when to roll back an update and when to force a binary update, and SLOs per journey with alerts by update ID. It also separates reversible decisions, such as the state library, from expensive ones, such as Expo versus bare or a custom native rendering stack, and spends time on the expensive ones.

## Problem solving

### Problem 1: Classify the work

A product manager wants a receipt scanner: the user photographs a receipt, the app crops and enhances it, extracts totals, shows them for confirmation, and uploads the image in the background. Say where each step runs and why.

#### Solution

| Step | Where | Why |
| --- | --- | --- |
| Camera preview and capture | Native through a camera library (for example react-native-vision-camera or expo-camera) | Camera frames never pass through JS |
| Edge detection and crop | Native frame processor or platform vision API | Per-frame image work; a worklet-based frame processor can call native plugins on a camera thread |
| Enhancement filter | Native (Core Image, RenderScript replacements, or a GPU library such as Skia) | Pixel work |
| Text extraction | Native on-device OCR (Vision on iOS, ML Kit on Android) behind one module, or the server | Heavy compute and platform APIs |
| Parsing totals from recognised text | JavaScript | Business rules that change often and can ship OTA |
| Confirmation form | JavaScript, react-hook-form with zod | Plain UI |
| Upload | Native background transfer, queued in an outbox row | Must finish if the app is suspended |

The answer to say aloud: JavaScript owns the rules and the screen; native owns frames, pixels and the transfer.

### Problem 2: The rollback that corrupted data

Update 17 added a `priority` column through a JavaScript migration and started writing `priority = 2` for urgent tasks. A bug in another screen forced a rollback to update 16. Users then reported that urgent tasks disappeared from the list. Explain why and fix the process.

#### Solution

Update 16's query used `SELECT * ... WHERE status = ?` and mapped rows with a strict schema that rejected unknown values, or its list filtered on a `type` field that update 17 had started encoding differently for urgent tasks. The migration itself ran forward only, so after the rollback the database had a shape and values that update 16 had never seen.

Fixes:

1. **Migrations are additive and tolerant.** New columns have defaults; old code ignores columns it does not know; mapping code tolerates unknown enum values.
2. **No semantic changes to existing fields in an update.** Write new meaning to new fields.
3. **Store the schema version and the runtime version that last migrated.** If running code is older than the schema, it opens read-tolerant or asks for an update rather than writing.
4. **Risky migrations go with a new runtime version.** Then an OTA rollback cannot run older code on the new schema.
5. **Test rollbacks.** A CI job that installs update N, migrates, then runs update N-1 against the database.

### Problem 3: Pick the state layers

For a food delivery app, assign each piece of data to a state layer: restaurant list, menu of the open restaurant, the cart, the signed-in user, the active order with live courier position, the address form, the selected tab, the last used address, the auth token.

#### Solution

| Data | Layer | Reason |
| --- | --- | --- |
| Restaurant list | TanStack Query, persisted | Server data, read-only, freshness in minutes |
| Menu | TanStack Query keyed by restaurant | Server data with caching per key |
| Cart | Zustand persisted to MMKV, synced to the server at checkout | Client-owned, survives restarts, cross-screen |
| Signed-in user | TanStack Query for the profile, session flag in Zustand | Profile is server data; the session is app state |
| Active order and courier position | TanStack Query for the order, a realtime subscription writing into the query cache | Server-pushed updates applied to one cache entry |
| Address form | react-hook-form | Form state stays local |
| Selected tab | Navigation state | It is navigation |
| Last used address | MMKV | Small persisted preference |
| Auth token | Secure storage | Secret |

## Recap

- The skeleton is the usual mobile one; the React Native signal is in three extra decisions: where work runs, what is native, and two release trains.
- Draw JavaScript layers above a short, named native layer; screens are thin, hooks are view models, repositories hide sources.
- One source of truth per kind of data: server cache for displayed server data, SQLite for local-first data, a small client store for app state.
- Protect the JS thread: virtualise lists, keep renders cheap, animate on the UI thread, push heavy work to native or the server.
- Push handling on locked phones and background transfers are native; background JavaScript is opportunistic.
- OTA ships JS and assets only, on binaries with the same runtime version; use fingerprints, percentage rollouts, signing and per-update dashboards.
- Rollbacks run old JavaScript on new data: migrations must be additive or tied to a runtime version.
- The bundle is public; secrets stay on the server and tokens go in Keychain or Keystore.
- Count and staff the native surface; prefer maintained libraries and Expo modules before writing your own.
- Finish with trade-offs in the shape: decision, reason, cost, what would change my mind.
