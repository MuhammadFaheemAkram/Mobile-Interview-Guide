---
title: The iOS System Design Framework
summary: A time-boxed framework for the 45 to 60 minute iOS design round, a reference client architecture, the standard building blocks, the numbers that matter on a phone, and how to argue trade-offs at senior level.
level: senior
tags: [system-design, architecture, ios, concurrency, networking, persistence, background-tasks, interviews]
checked: 2026-12-23
---

## Overview

Fifteen minutes into "Design a chat app", the diagram looks complete: a chat screen, a view model, a repository, a WebSocket to the server. New messages arrive over the socket and appear at once. The interviewer agrees, then asks: "The user locks the phone. A minute later a friend writes. Which of your boxes is still running?"

None of them. iOS has suspended the app and the socket is dead. The message has to arrive as a push, be readable on the lock screen, and be in the database when the app opens again. **Step 7** below shows which mechanism covers which moment.

The **iOS system design round** gives you a product prompt like that one and 45 to 60 minutes. You design the **client**: modules, data flow, persistence, networking, realtime, push, background work, concurrency, performance, security and rollout, plus the **contract** with the backend. You are not asked to shard databases, but to show that you can own a large iOS surface end to end and explain what each decision costs.

The prompt changes but the skeleton does not. Every good answer clarifies the product, puts numbers on the constraints, agrees an API, draws a layered client with protocols at the seams, traces one flow, and then goes deep where the risk is. On iOS, the risk usually sits in four places: the app can be **suspended or killed at any moment**, **background execution is rationed by the system**, **memory pressure ends in a jetsam kill without a crash log in your reporter**, and **a shipped binary cannot be rolled back**.

This page gives you that skeleton with time boxes, a reference architecture you can draw from memory, the building blocks with their real APIs, and the mistakes that cost a level. The case studies in this section apply it.

## How it works under the hood

### How the iOS round differs from a backend round

| Concern | Backend round | iOS round |
| --- | --- | --- |
| Unit of scale | Requests per second, data volume | Millions of devices, each with its own state, iOS version, storage and network |
| Process lifetime | Servers run until you stop them | Foreground, background, suspended, terminated; the system decides, and suspended apps get no CPU |
| Deployment | Deploy and roll back in minutes | App Review, phased release over 7 days, old versions in the wild for months, no rollback |
| Failure model | Node failure, partitions | Flaky radio, Low Data Mode, process death, jetsam, background time expiring, user denying a permission |
| Concurrency | Threads and pools you size | Main thread owns UI; Swift concurrency's cooperative pool sized to the cores; actors for shared state |
| Performance | Latency percentiles | Launch time, hangs over 250 ms, dropped frames at 60 or 120 Hz, memory footprint, battery, download size |
| Security | Trusted environment | The device and network are hostile; Keychain and data protection classes are your vault |
| Contract | You own both sides | The API must serve every app version still installed |

> [!SENIOR]
> Say it in the first minute: "I will design the iOS client and treat the backend as a set of services I negotiate a contract with. The hard parts will be lifecycle, background limits, memory and the fact that I cannot roll back a binary, so I will build in flags and server-driven safety valves." It tells the interviewer you know which round you are in, and it frames everything that follows.

### The framework at a glance

```mermaid
flowchart TD
  A["1. Clarify the product"] --> B["2. Requirements and numbers"]
  B --> C["3. Protocols and API contract"]
  C --> D["4. Client architecture and modules"]
  D --> E["5. Data flow, state and concurrency"]
  E --> F["6. Deep dives: offline, realtime, media, background"]
  F --> G["7. Performance, memory, battery"]
  G --> H["8. Security and privacy"]
  H --> I["9. Testing, observability, rollout"]
  I --> J["10. Trade-offs and wrap-up"]
```

| Step | 45-minute round | 60-minute round | What is on the board when you finish the step |
| --- | --- | --- | --- |
| Clarify the product | 3 min | 5 min | Core journeys, the business-critical action, devices, minimum iOS version |
| Requirements and numbers | 4 min | 5 min | Functional list, non-functional targets, 3 to 5 numbers, out of scope |
| Protocols and API contract | 6 min | 8 min | Repository protocols, endpoints or channels, models, pagination, idempotency, errors |
| Client architecture | 7 min | 9 min | Layer diagram with modules, extensions and platform services |
| Data flow, state, concurrency | 5 min | 7 min | One flow traced end to end, source of truth named, actor boundaries drawn |
| Deep dives | 12 min | 16 min | Two or three areas, chosen by risk or by the interviewer |
| Performance, security, testing, rollout | 5 min | 6 min | Budgets, Keychain and protection classes, test plan, metrics, flags, phased release |
| Trade-offs and wrap-up | 3 min | 4 min | The big decisions with rejected alternatives, what changes at 10x |

> [!TIP]
> Put a clock where you can see it. If nobody has pulled you into a deep dive by minute 20 of a 45-minute round, choose one: "The riskiest part of this design is the offline send pipeline. Let me go deep there." Choosing the risky part yourself is a senior signal.

### Step 1: Clarify the product

Ask the two or three questions whose answers change the architecture. Generic scale questions are fine but weak on their own. iOS-shaped questions carry more signal:

- **Which journeys matter most, and what is the business-critical action?** Sending a message, booking a ride, completing a purchase. That action gets idempotency, retries, the strongest tests and its own dashboard.
- **What is the minimum iOS version?** It decides whether you can use Observation (`@Observable`, iOS 17), SwiftData (iOS 17, with `#Index` and `#Unique` from iOS 18), `CLLocationUpdate.liveUpdates()` (iOS 17), `Mutex` and `Atomic` (iOS 18) or `BGContinuedProcessingTask` (iOS 26). Many teams still support iOS 17 or 18 as a floor.
- **Which surfaces?** iPhone only, iPad with multiple windows, Mac Catalyst, Apple Watch, widgets, Live Activities, App Clips, a Share Extension. Each extension is a separate process with its own memory limit and needs shared code and an App Group.
- **New app or existing codebase?** A large UIKit app with Objective-C islands changes how you introduce SwiftUI and Swift concurrency. Say how you would migrate, not only what you would build from scratch.
- **Offline: required or nice to have?** "Show the last screen" and "work for three days in a mine" are different architectures.
- **How fresh must data be?** Seconds (chat, live location), minutes (feed), hours (catalogue).
- **Constraints:** payments (Apple Pay, card SDKs, and the rule that physical goods and services do not use In-App Purchase), health data, children, data residency, accessibility, right-to-left languages.

> [!TIP]
> Start with protocols. Once requirements are clear, say "I will define the boundaries as Swift protocols first, so each layer depends on an abstraction and I can swap implementations and fakes." Interviewers who ask for "abstraction first" are checking exactly this.

If the interviewer says "your call", state an assumption and write it on the board. Deciding is part of the test.

### Step 2: Requirements and the numbers that matter on a phone

Split into **functional**, **non-functional** and **out of scope**. Then put numbers on the constraints that drive design. Mobile numbers are per device, not per data centre. You need rough figures and the reasoning, not precision.

| Quantity | Typical figure (assumption) | Why it matters |
| --- | --- | --- |
| JSON list page | 20 items x 1 to 2 KB = 20 to 40 KB, 5 to 10 KB compressed | Page size, prefetch distance, whether to compress |
| Feed image over the wire | 50 to 200 KB at phone resolution (HEIC, AVIF or WebP) | Data budget, disk cache size |
| Decoded image in memory | width x height x 4 bytes: 1080 x 1350 is about 5.8 MB; a 12 MP photo is about 48 MB | Downsampling is mandatory; memory cache must be bounded by cost |
| Realtime frame | 100 to 300 bytes | Socket vs polling cost is about radio wake-ups, not bytes |
| Push payload | 4 KB for alert and background pushes, 5 KB for VoIP | What fits in a push versus a fetch |
| Background refresh | `BGAppRefreshTask` gets about 30 s, at times the system chooses | Background sync must be incremental and resumable |
| Background processing | `BGProcessingTask` can get minutes, usually while charging and idle | Where heavy maintenance (index rebuild, cleanup) goes |
| Launch | First frame in about 400 ms is Apple's guidance; the watchdog kills launches that block the main thread for many seconds | What you do before the first frame |
| Hang | 250 ms of unresponsive main thread is reported as a hang | What may never run on the main actor |
| Frame budget | 16.7 ms at 60 Hz, 8.3 ms at 120 Hz (ProMotion) | Cell configuration, layout and image decode cost |
| Extension memory | Far lower than the app: tens of MB for a Notification Service Extension or widget | No large caches or full database loads in extensions |
| Old versions | Often 5 to 15 percent of users more than three months behind | How long the API must stay compatible |

A good habit is one sentence that turns numbers into a decision: "Location every 4 seconds at 120 bytes is about 100 KB an hour, so bandwidth is irrelevant; GPS and keeping the radio awake are the cost, which is why cadence is adaptive." Interviewers remember sentences like that.

**Battery in one paragraph.** The cellular radio stays in a high-power state for several seconds after each transfer (the tail). Five small requests spread over a minute keep it awake far longer than the same five requests sent together, so batching and coalescing beat compression. GPS at best accuracy, the screen, and video decode are the other big costs. Background location, frequent pushes that wake the app and timers in the background are the usual culprits in battery complaints.

### Step 3: Protocols and the API contract

Choose the transport **per interaction**, using the iOS APIs you would actually call.

| Interaction | iOS mechanism | Notes |
| --- | --- | --- |
| Request and response, cacheable reads | `URLSession` with async/await over HTTP/2 or HTTP/3 | `URLCache` honours `Cache-Control` and `ETag`; `waitsForConnectivity` avoids instant failures |
| Foreground bidirectional stream | `URLSessionWebSocketTask`, or Network.framework (`NWConnection` with `NWProtocolWebSocket`) | You own heartbeats, reconnect, resume and auth refresh; suspended apps lose the socket |
| Large uploads and downloads that must survive suspension | Background `URLSession` (`URLSessionConfiguration.background(withIdentifier:)`) | Runs out of process in `nsurlsessiond`; uploads must come from a file; resumable uploads from iOS 17 when the server supports the protocol |
| Reach the user when the app is not running | APNs alert push; Notification Service Extension to modify or decrypt | Best effort, coalesced, 4 KB |
| Wake the app quietly | APNs background push (`content-available: 1`, priority 5) | Throttled and not guaranteed; never the only path for data |
| Lock screen status | ActivityKit Live Activity updated by `liveactivity` pushes | Budgeted updates; content state must be small |
| Incoming calls only | PushKit VoIP push plus CallKit | A VoIP push must report a call at once, or the system terminates the app and eventually stops delivering (from iOS 26.4 the push metadata's `mustReport` can say it is not required) |
| Deferred background work | `BGTaskScheduler` with `BGAppRefreshTask` and `BGProcessingTask` | System picks the time; register identifiers at launch |
| User-started long work that continues in background | `BGContinuedProcessingTask` (iOS 26) | System shows progress; must report progress or be cancelled |

Then define the **key models** and the rules around them:

- **IDs**: server IDs plus **client-generated IDs** (UUID v7 for time ordering) for anything the user creates, so optimistic UI and retries work.
- **Idempotency**: every mutation that creates something or moves money carries an idempotency key, created once with the user action and stored with it.
- **Errors**: a stable error code the client switches on, a message it may show, and a retry hint (`Retry-After`).
- **Time**: server timestamps for ordering; the device clock is display-only.
- **Pagination**: opaque cursors for anything that changes while the user scrolls.
- **Compatibility**: additive changes only, tolerant decoding, version and capability headers (covered below).

| Pagination style | How it works | Use it for |
| --- | --- | --- |
| Offset | `?offset=40&limit=20` | Static lists only; inserts at the top cause duplicates and gaps |
| Opaque cursor | Server returns `next_cursor`, client sends it back | Feeds, notifications, search results, anything ranked |
| Keyset or sequence | `?before_seq=18234&limit=50` | Chat history and other append-only logs with a natural order |

### Step 4: A reference client architecture for iOS

Draw this from memory, then adapt the boxes to the prompt.

```mermaid
flowchart TD
  subgraph APP["App target: composition root"]
    ROOT["AppEnvironment wires concrete types"]
  end
  subgraph FEAT["Feature modules: SPM packages"]
    V["SwiftUI views or UIKit view controllers"] --> VM["MainActor view models, Observable"]
    VM --> UC["Use cases"]
  end
  subgraph DOMAIN["Domain module"]
    P["Repository protocols and models"]
  end
  subgraph DATA["Data modules"]
    R["Repositories: actors"] --> DB["Persistence: Core Data, SwiftData or GRDB"]
    R --> NET["APIClient over URLSession"]
    R --> RT["Realtime client: WebSocket"]
    R --> SYNC["Outbox and sync engine"]
    R --> IMG["Image pipeline"]
  end
  subgraph PLAT["Platform services behind protocols"]
    PUSH["Push and NSE"]
    BG["BGTaskScheduler and background URLSession"]
    LOC["Core Location"]
    KC["Keychain"]
    FL["Feature flags and analytics"]
  end
  ROOT --> FEAT
  UC --> P
  R -.-> P
  R --> PLAT
  NET --> BE["Backend APIs and CDN"]
  RT --> GW["Realtime gateway"]
  PUSH --> APNS["APNs"]
```

What to say while drawing:

1. **Views render state and forward intents.** No networking, no persistence and no business rules in views. In UIKit, view controllers are views; navigation lives in coordinators or a router. In SwiftUI, a `NavigationStack` driven by a path the router owns.
2. **View models are `@MainActor` and `@Observable`** (iOS 17+), or `ObservableObject` with `@Published` for older floors. They hold screen state (loading, error, filters) and call use cases. In Swift 6.2 projects with default `MainActor` isolation, most UI code is main-actor isolated without annotations, and you mark background work explicitly.
3. **The domain module holds protocols and plain models**: `MessageRepository`, `FeedRepository`, value types that are `Sendable`. Features depend on it; nothing in it imports UIKit or a database.
4. **Repositories implement the protocols** and decide cache versus network. They are actors when they own mutable state (an in-memory cache, an in-flight request map) and they expose `AsyncStream`s or observation of the local store.
5. **The local store is the single source of truth** for anything offline-capable: network results are written to it, the UI observes it.
6. **Platform services sit behind protocols** so they can be faked: push registration, background tasks, location, Keychain, flags, analytics, clock.
7. **The app target is the composition root.** It creates concrete types once and injects them. No singletons reached from deep inside features.

**Modules.** Use local Swift packages: `Core` (logging, utilities), `Networking`, `Persistence`, `DesignSystem`, `Domain`, and one package per feature (`FeatureChat`, `FeatureFeed`). Features depend on core packages and `Domain`, never on each other; cross-feature navigation goes through a routing protocol. This gives parallel builds, faster incremental compiles, clear ownership per team, and lets extensions (Notification Service Extension, widgets, Share Extension) link only what they need. Extensions share data with the app through an **App Group** container and a shared Keychain access group.

> [!NOTE]
> Static versus dynamic linking matters at scale. Many small dynamic frameworks slow launch because dyld has to load and bind each one; static libraries merged into the app binary avoid that. Xcode 15 added mergeable libraries, which let you use dynamic frameworks in debug builds for fast iteration and merge them into the binary for release. Mention this if the prompt involves dozens of modules.

### Step 5: Data flow, state and the concurrency model

Trace one important flow end to end with unidirectional data flow:

```mermaid
flowchart LR
  U["User taps Send"] --> VM["View model intent on MainActor"]
  VM --> REPO["Repository actor writes to store and outbox"]
  REPO --> DB["Local store"]
  DB --> OBS["Observation or AsyncStream"]
  OBS --> UI["View re-renders"]
  REPO --> SYNC["Sync engine sends with idempotency key"]
  SYNC --> ACK["Server ack updates the row"]
  ACK --> DB
```

Name where each kind of state lives:

| State kind | Where it lives on iOS | Example |
| --- | --- | --- |
| Ephemeral view state | `@State`, `@FocusState`, a view controller property | Text field focus, sheet presented |
| Screen state | `@MainActor @Observable` view model | Loading, error, selected filter |
| Domain data | Local store observed through a repository | Messages, posts, trips |
| Shared mutable caches | Actors | Image memory cache, in-flight request map, token store |
| Session and secrets | Keychain with an access group | Access and refresh tokens, encryption keys |
| Small preferences | `UserDefaults` (App Group suite if extensions need it) | Theme, last-seen tab, flag cache |
| Server-only truth | Backend | Payment status, ranking, matching |

**Concurrency model: say it explicitly.** Interviewers at senior level expect a sentence like this:

- **UI on the main actor.** View models and anything touching UIKit or SwiftUI are `@MainActor`. In Swift 6.2 with default actor isolation set to `MainActor`, that is the default for the app module.
- **Actors for shared mutable state**: repositories with caches, the token store, the image pipeline, the outbox worker. Actors serialise access without locks, but they are **reentrant**: state can change across an `await`, so check invariants again after every suspension.
- **Value types crossing boundaries are `Sendable`**: DTOs, domain models, snapshots. Swift 6 language mode makes non-`Sendable` crossings compile errors.
- **CPU-heavy work off the main actor**: JSON decoding of large payloads, image decode and downsampling, encryption. In Swift 6.2, a `nonisolated` async function runs on the caller's actor by default when `NonisolatedNonsendingByDefault` is on, so mark heavy functions `@concurrent` to send them to the global pool.
- **Structured concurrency for fan-out**: `async let` or a task group to load a screen's parallel parts; cancellation propagates.
- **Lifetime-bound tasks**: SwiftUI's `.task` modifier cancels when the view disappears; in UIKit, store the `Task` and cancel it in `viewDidDisappear` or `deinit` (`deinit` only runs if the task does not hold `self` strongly). Unstructured `Task {}` scattered through code is a common source of leaks and races.
- **Locks where they fit**: `Mutex` from the Synchronization module (iOS 18+) or `OSAllocatedUnfairLock` (iOS 16+) for tiny synchronous critical sections that cannot be async, such as a counter read from a delegate callback.
- **Legacy and SDK callbacks**: bridge delegate and completion-handler APIs with `withCheckedThrowingContinuation` or `AsyncStream`, and note which queue the SDK calls back on.

### Step 6: The standard building blocks

Almost every prompt reuses the same eight blocks. Know each one well enough to draw its insides.

#### Networking

- An `APIClient` built on a `HTTPTransport` protocol, with typed `Endpoint<Response>` values.
- Request middleware: auth header, version and capability headers, idempotency key, request ID for tracing.
- **Single-flight token refresh**: an actor that holds one refresh `Task`, so twenty requests that get a 401 at the same time trigger one refresh, not twenty.
- Retries only for idempotent requests or requests with an idempotency key; exponential backoff with jitter; honour `Retry-After`.
- `URLSessionConfiguration`: `waitsForConnectivity = true` for reads that may wait, with a `timeoutIntervalForResource` you choose, because the wait is limited only by that value (default 7 days); a short `timeoutIntervalForRequest` (an idle timeout); `allowsConstrainedNetworkAccess = false` on prefetch requests so they stop in Low Data Mode; HTTP/3 where the server supports it.
- `NWPathMonitor` to react to path changes (`isExpensive`, `isConstrained`, interface switches) instead of guessing "reachability" before a request.

#### Persistence

| Option | Strengths | Costs | Pick it when |
| --- | --- | --- | --- |
| Core Data | Mature, faulting keeps memory low, `NSFetchedResultsController`, batch insert and delete, persistent history tracking, CloudKit sync | Verbose, managed object contexts are not `Sendable`, threading rules must be followed | Large object graphs, existing apps, iOS 16 or lower floor |
| SwiftData | Swift-native `@Model`, works with Observation, `@ModelActor` for background work, `#Index` and `#Unique` (iOS 18), model inheritance (iOS 26) | Younger, fewer escape hatches, performance tuning is harder at large row counts | iOS 17+ floor, moderate data sizes, SwiftUI-first apps |
| SQLite via GRDB | Full SQL, FTS5 search, predictable performance, value-type records, observation of queries | Third-party dependency, migrations by hand | Chat, search-heavy or very large local datasets |
| Files and `Codable` | Trivial | No queries, whole-file rewrite | Small caches, drafts, config |

State **eviction** for every cache: by size, by age, by user. Log out wipes everything, including App Group containers and Keychain items.

#### Image pipeline

Download, decode, downsample, cache, de-duplicate:

1. Request de-duplication: one in-flight download per URL, shared by every cell that asks.
2. Disk cache of the compressed bytes (in `Caches/`, which the system may purge; that is fine).
3. **Downsample at decode time** to the display size with `CGImageSourceCreateThumbnailAtIndex` and `kCGImageSourceThumbnailMaxPixelSize`, off the main actor. Never decode a 12 MP photo to show a 100-point avatar.
4. Memory cache of decoded images in an `NSCache` with a `totalCostLimit` in bytes; it also evicts under memory pressure.
5. Cancel on reuse: tie the load to the cell's lifetime, cancel when the cell is reused or the view disappears.

#### Sync engine and outbox

User writes go to the local store and an **outbox** table in one transaction. A worker sends outbox entries FIFO per entity or conversation with stable idempotency keys, applies server acknowledgements to the store, retries with backoff, and is kicked on app foreground, on connectivity regain, and from `BGAppRefreshTask`. Reads use a **sync cursor** (`GET /changes?since=`) so catch-up is incremental.

#### Push

- Register with `registerForRemoteNotifications()`, upload the token with the app version and locale, refresh it on every launch (tokens change).
- **Alert pushes** with `mutable-content: 1` let a **Notification Service Extension** fetch media, decrypt, or rewrite content within about 30 seconds before display; `serviceExtensionTimeWillExpire()` must deliver a fallback.
- **Background pushes** are hints, throttled by the system and dropped when the user force-quits the app. Never rely on them for correctness.
- Categories and actions for inline reply; `threadIdentifier` for grouping; communication notifications (`INSendMessageIntent`) to show sender avatars.
- Every push carries an event ID so the app de-duplicates against the same event arriving on the socket.

#### Background work

| Need | API | Limit |
| --- | --- | --- |
| Periodic catch-up | `BGAppRefreshTask` | About 30 s, scheduled by the system using usage patterns |
| Maintenance, index rebuild, cleanup | `BGProcessingTask` (`requiresExternalPower`, `requiresNetworkConnectivity`) | Minutes, usually overnight while charging |
| Finish a task after the user leaves | `UIApplication.beginBackgroundTask` | A short grace period; always end it |
| Transfers | Background `URLSession` | Runs while the app is suspended or terminated (not after force-quit) |
| User-started long job | `BGContinuedProcessingTask` (iOS 26) | Progress shown by the system; cancellable by the user |
| Continuous location | Location background mode, `CLBackgroundActivitySession` (iOS 17) | Visible indicator, battery cost, review scrutiny |

#### Analytics and logging

- A small `Analytics` protocol with typed events; batched uploads; a sampling switch.
- `Logger` from OSLog with privacy annotations (`\(value, privacy: .private)`), signposts for performance intervals.
- **MetricKit** (`MetricManager` in the iOS 27 SDK, `MXMetricManager` before) for launch time, hangs, memory, disk writes and battery in daily reports, plus crash and hang diagnostics from the field.

#### Feature flags and remote config

Typed flags with **compiled-in defaults**, fetched in the background, **activated at a safe point** (next launch or screen entry), with exposure logged when evaluated. Kill switches for every risky subsystem.

### Step 7: Offline and realtime choices

Pick an **offline level** out loud:

1. **Online only**: error state with retry.
2. **Read cache**: last known data with an age label (stale-while-revalidate).
3. **Queued writes**: an outbox that sends when the network returns.
4. **Offline-first**: the app works for days; sync is a protocol with conflict rules.

For realtime, decide by freshness and by app state:

| Situation | Mechanism |
| --- | --- |
| Screen open, data changes every few seconds | WebSocket while foregrounded; close a few seconds after backgrounding |
| Must reach the user when the app is not running | Alert push, content fetched or decrypted in the NSE, full sync on open |
| Ongoing event the user glances at | Live Activity updated through ActivityKit pushes |
| Changes rarely | Pull on foreground (`scenePhase` becomes `.active`) plus a background push hint |
| Socket keeps failing | Fall back to polling at a modest interval |

Every realtime client needs: authentication on connect, application-level heartbeats, reconnect with exponential backoff and **full jitter**, a **resume cursor or sequence number** to fill gaps, and a snapshot fetch after any reconnect.

### Step 8: Performance, memory and battery

- **Launch**: no synchronous disk or network work before the first frame; defer SDK initialisation; avoid many dynamic frameworks; render cached content first.
- **Scrolling**: `UICollectionView` with compositional layout and diffable data sources, or `LazyVStack` and `List` in SwiftUI; stable identity; cheap cell configuration; prefetching (`UICollectionViewDataSourcePrefetching`).
- **Images**: downsample off the main actor, cost-bounded memory cache, cancel on reuse.
- **SwiftUI invalidation**: Observation tracks only the properties a body reads, so split large models and avoid passing whole objects to leaf views. Use the SwiftUI instrument to find expensive bodies.
- **Memory**: respond to `UIApplication.didReceiveMemoryWarningNotification` by trimming caches; extensions have far smaller limits; jetsam kills show up in MetricKit and Organizer, not in your crash reporter.
- **Battery and network**: batch and coalesce requests, respect Low Data Mode, adapt location accuracy, avoid timers in the background.

### Step 9: Security and privacy

- Tokens and keys in the **Keychain** with the right accessibility: `kSecAttrAccessibleAfterFirstUnlock` when extensions or background tasks need them, `WhenUnlocked` otherwise; `ThisDeviceOnly` variants for keys that must not reach another device through a backup.
- **Data protection classes** on files and databases: `NSFileProtectionComplete` for sensitive data that background work never touches, `CompleteUntilFirstUserAuthentication` (the default) when it does.
- **App Transport Security** on; certificate pinning only if a rule demands it, with keys you control, a backup pin, an expiry and a remote kill switch.
- **App Attest** (`DCAppAttestService`) for high-value actions so the server can tell a genuine app instance from a script.
- Never ship secrets in the binary; proxy third-party API keys through your backend.
- **Privacy manifest** (`PrivacyInfo.xcprivacy`) with required-reason APIs declared, App Tracking Transparency before any cross-app tracking, accurate privacy labels, data minimisation, EXIF location stripped before upload where appropriate.

### Step 10: Testing, observability and rollout

- **Tests**: Swift Testing for unit tests of view models, repositories, sync logic and reducers, with fakes behind protocols; parameterized tests for state machines; XCTest UI tests for the critical journey; snapshot tests for design-system components; contract tests against API fixtures.
- **Observability**: crash-free sessions, hang rate, launch time, memory and jetsam terminations from MetricKit, API error rate by endpoint and app version, the business funnel, and feature health metrics (outbox depth, socket reconnects per hour, push-to-display latency).
- **Rollout**: everything risky behind a flag; TestFlight internal and external groups; **phased release** on the App Store over 7 days (1, 2, 5, 10, 20, 50 and 100 percent), which you can pause; server-side kill switches; a minimum-supported-version check for the worst case. Note that users can still update manually during a phased release, so it limits exposure, not access.

### Versioning and compatibility with old app versions

Every build you ever shipped may still be calling the API.

1. **Additive changes only** on existing endpoints.
2. **Tolerant decoding**: unknown enum values map to `.unknown`, missing optional fields get defaults, unknown fields are ignored (which `Codable` does by default).
3. **Send context headers** on every request: app version, build, platform, OS version, and a capability list.
4. **Breaking changes** get a new endpoint or version, and the old one is retired when traffic from old versions falls below an agreed threshold you track by version.
5. **Forced and soft update**: remote config returns `minimum_supported` and `recommended` versions. iOS has no in-app update API, so the blocking screen links to the App Store page. The API also returns an upgrade-required error (HTTP 426 with a code) so clients that skipped the check still stop safely.

> [!WARNING]
> A synthesised `Decodable` conformance on an enum throws `DecodingError.dataCorrupted` for any raw value it does not know. One new status on the server can then fail decoding of an entire response on every old client. Decode enums tolerantly at the edge of the app.

### How to talk about trade-offs

Interviewers score trade-offs more than choices. Use a fixed shape for every decision:

> "I choose **X** because of **requirement R**. The cost is **C**. The alternative was **Y**, which would be better if **condition Z** were true. I would revisit this when **metric M** crosses **threshold T**."

For example: "I choose GRDB over SwiftData for the chat store because I need FTS5 search and predictable performance at a few hundred thousand rows. The cost is a third-party dependency and hand-written migrations. SwiftData would be fine if history were capped at a few thousand messages. I would revisit if the team standardises on SwiftData elsewhere and its query performance on our data set is good enough."

Common trade-offs worth having a ready sentence for:

| Decision | Option A | Option B | What tips it |
| --- | --- | --- | --- |
| UI framework | SwiftUI | UIKit | Minimum iOS, complex lists and text, team skills, existing code |
| Persistence | SwiftData or Core Data | SQLite via GRDB | Data size, search, query control, floor version |
| Realtime | WebSocket | Polling or SSE | Frequency of change, bidirectionality, infra maturity |
| Sync | Full snapshot | Incremental change feed | Data size, change rate, conflict handling |
| Optimistic UI | Show immediately | Wait for server | Reversibility and cost of being wrong (likes vs payments) |
| Modules | Many small packages | Few large ones | Team count, build times, launch cost of dynamic linking |
| Third-party SDK | Adopt | Build | Size, launch cost, privacy manifest, ownership, lock-in |

### Mistakes that level you down

- **Drawing before asking.** Jumping to boxes in minute two, then redesigning at minute twenty.
- **No numbers.** Every decision then sounds like taste.
- **Designing the backend.** Fifteen minutes on Kafka in a mobile round is fifteen minutes on the part that is not scored.
- **"The socket stays open in the background."** A suspended app has no running code and its sockets die. Background delivery is push; catch-up happens on foreground.
- **Treating background pushes or background refresh as guaranteed.** They are hints the system throttles.
- **No source of truth.** View models caching network results in arrays, with no single store the UI observes, so screens disagree.
- **Concurrency hand-waving.** "We use GCD" or "we use async/await" without saying what runs on the main actor, what is an actor, and how cancellation works.
- **Unbounded caches and full-size image decode.** The app is jetsam-killed and nobody sees a crash.
- **Ignoring the extensions.** The Notification Service Extension cannot reach the database because there is no App Group, or the Keychain item is `WhenUnlocked` so the NSE fails on a locked phone.
- **Assuming rollback.** No flags, no phased release, no minimum-version path.
- **No observability.** Never saying how you would know the design works in production.

### What interviewers score: senior versus staff

| Dimension | Senior signal | Staff signal |
| --- | --- | --- |
| Framing | Good clarifying questions, explicit assumptions | Finds the business-critical path, challenges an expensive requirement with numbers |
| Architecture | Clean layers, protocols at seams, single source of truth | Module and ownership boundaries for several teams, evolution over years, migration path from the current codebase |
| Depth | Correct mechanics in one or two deep dives | Connects mechanics to cost, reliability, support load and team skills |
| iOS platform | Knows lifecycle, background limits, extensions, Keychain | Designs around them, anticipates OS and review policy changes, plans for them |
| Concurrency | Clear actor and main-actor boundaries | Migration plan to Swift 6 strict concurrency across modules, how to stop regressions |
| Operations | Crash reporting, logs, tests | SLOs, alerts, dashboards by app version, rollout and incident playbooks |
| Communication | Structured, checks in | Drives the session, manages time, adapts when pushed |

### The checklist to run before you say "done"

1. Business-critical action named, with idempotency.
2. Minimum iOS version and surfaces (extensions, widgets, Live Activities) stated.
3. Numbers: payload, frequency, image memory, storage, old-version share.
4. Protocols for each repository and platform service.
5. API per interaction, pagination, errors, compatibility.
6. Architecture drawn with modules, extensions and App Group.
7. Source of truth named; one flow traced.
8. Concurrency: main actor, actors, `Sendable`, cancellation.
9. Offline level, cache layers and eviction.
10. Realtime: connect, heartbeat, backoff with jitter, resume, fallback; push for background.
11. Background work with the real API and its limits.
12. Performance and memory budgets; image downsampling.
13. Keychain, protection classes, privacy manifest.
14. Tests, metrics, flags, phased release, minimum version.
15. Trade-offs, 10x, out of scope.

## Code examples

These are the pieces you might sketch when the interviewer says "show me how the client does that". Each is small on purpose and uses protocols at the seams.

### Protocol-first API client with context headers

```swift
import Foundation

struct Endpoint<Response: Decodable & Sendable>: Sendable {
    var method = "GET"
    var path: String
    var query: [URLQueryItem] = []
    var body: Data? = nil
    var idempotencyKey: String? = nil // created with the user action, not here
}

protocol HTTPTransport: Sendable {
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

enum APIError: Error, Sendable {
    case notHTTP
    case unauthorized
    case upgradeRequired // HTTP 426: show the blocking update screen
    case server(code: String, status: Int, retryAfter: TimeInterval?)
}

struct URLSessionTransport: HTTPTransport {
    let session: URLSession

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw APIError.notHTTP }
        return (data, http)
    }
}

struct ClientContext: Sendable {
    let appVersion: String
    let osVersion: String
    let capabilities: [String] // e.g. ["post_status_v2", "reactions"]
}

final class APIClient: Sendable {
    private let baseURL: URL
    private let transport: any HTTPTransport
    private let context: ClientContext
    private let tokens: TokenStore

    init(baseURL: URL, transport: any HTTPTransport, context: ClientContext, tokens: TokenStore) {
        self.baseURL = baseURL
        self.transport = transport
        self.context = context
        self.tokens = tokens
    }

    func send<R>(_ endpoint: Endpoint<R>) async throws -> R {
        var token = try await tokens.validToken()
        var (data, response) = try await transport.send(makeRequest(endpoint, token: token))
        if response.statusCode == 401 {
            // One refresh for every concurrent 401, then a single retry.
            await tokens.invalidate(token)
            token = try await tokens.validToken()
            (data, response) = try await transport.send(makeRequest(endpoint, token: token))
        }
        switch response.statusCode {
        case 200..<300:
            return try JSONDecoder().decode(R.self, from: data)
        case 401: // rejected even with a fresh token; a 5xx on the retry is not a log out
            throw APIError.unauthorized
        case 426:
            throw APIError.upgradeRequired
        default:
            let retryAfter = response.value(forHTTPHeaderField: "Retry-After").flatMap(TimeInterval.init)
            let code = (try? JSONDecoder().decode(ServerError.self, from: data))?.code ?? "unknown"
            throw APIError.server(code: code, status: response.statusCode, retryAfter: retryAfter)
        }
    }

    private func makeRequest<R>(_ endpoint: Endpoint<R>, token: String) -> URLRequest {
        var url = baseURL.appending(path: endpoint.path)
        if !endpoint.query.isEmpty { url.append(queryItems: endpoint.query) }
        var request = URLRequest(url: url)
        request.httpMethod = endpoint.method
        request.httpBody = endpoint.body
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue(context.appVersion, forHTTPHeaderField: "X-App-Version")
        request.setValue("ios/\(context.osVersion)", forHTTPHeaderField: "X-Platform")
        request.setValue(context.capabilities.joined(separator: ","), forHTTPHeaderField: "X-Capabilities")
        if let key = endpoint.idempotencyKey {
            request.setValue(key, forHTTPHeaderField: "Idempotency-Key")
        }
        return request
    }
}

private struct ServerError: Decodable { let code: String }
```

### Single-flight token refresh with an actor

```swift
actor TokenStore {
    private var accessToken: String?
    private var refreshTask: Task<String, any Error>?
    private let refresher: @Sendable () async throws -> String // calls the refresh endpoint

    init(initialToken: String?, refresher: @escaping @Sendable () async throws -> String) {
        self.accessToken = initialToken
        self.refresher = refresher
    }

    func validToken() async throws -> String {
        if let accessToken { return accessToken }
        // Reentrancy: while one caller awaits the refresh, others arrive here
        // and join the same task instead of starting their own.
        if let refreshTask { return try await refreshTask.value }
        let refresher = self.refresher
        let task = Task { try await refresher() }
        refreshTask = task
        defer { refreshTask = nil }
        let token = try await task.value
        accessToken = token
        return token
    }

    /// Only clears the token the failed request used, so a token that was
    /// already refreshed by another caller is not thrown away.
    func invalidate(_ token: String) {
        if accessToken == token { accessToken = nil }
    }
}
```

> [!NOTE]
> The actor is the right tool here because the shared state (the current token and the in-flight refresh) is touched from many concurrent requests, and the critical section contains an `await`. A lock cannot be held across an `await`; an actor plus a stored `Task` gives you single-flight behaviour with no lock at all.

### Tolerant decoding of an evolving enum

```swift
enum PostStatus: String, Sendable {
    case draft
    case published
    case underReview = "under_review"
    case removed
    case unknown // newer server values land here instead of failing the response
}

extension PostStatus: Decodable {
    init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = PostStatus(rawValue: raw) ?? .unknown
    }
}

struct PostDTO: Decodable, Sendable {
    let id: String
    let status: PostStatus
    let likeCount: Int?   // optional: older servers do not send it

    enum CodingKeys: String, CodingKey {
        case id, status
        case likeCount = "like_count"
    }
}
```

### Typed feature flags with compiled-in defaults

```swift
enum RemoteValue: Sendable {
    case bool(Bool), int(Int), string(String)
}

protocol FlagValue: Sendable {
    init?(remote: RemoteValue)
}

extension Bool: FlagValue {
    init?(remote: RemoteValue) {
        guard case .bool(let value) = remote else { return nil }
        self = value
    }
}

extension Int: FlagValue {
    init?(remote: RemoteValue) {
        guard case .int(let value) = remote else { return nil }
        self = value
    }
}

struct Flag<Value: FlagValue>: Sendable {
    let key: String
    let defaultValue: Value // used before the first fetch and on bad values
}

enum Flags {
    static let newComposer = Flag(key: "new_composer", defaultValue: false)
    static let feedPageSize = Flag(key: "feed_page_size", defaultValue: 20)
    static let socketEnabled = Flag(key: "realtime_socket_enabled", defaultValue: true) // kill switch
}

protocol FlagSource: Sendable {
    /// Values activated at the last safe point, never mid-flow.
    func activatedValue(for key: String) -> RemoteValue?
}

struct FeatureFlags: Sendable {
    let source: any FlagSource
    let logExposure: @Sendable (_ key: String) -> Void

    func value<V>(_ flag: Flag<V>) -> V {
        logExposure(flag.key) // log at evaluation time for clean experiments
        guard let remote = source.activatedValue(for: flag.key),
              let value = V(remote: remote) else { return flag.defaultValue }
        return value
    }
}
```

### Minimum and recommended version check

```swift
import Foundation

struct AppVersion: Comparable, Sendable {
    let parts: [Int]

    init?(_ string: String) {
        // "3.12.1" or "3.12.1-beta" -> [3, 12, 1]
        let core = string.split(separator: "-").first.map(String.init) ?? string
        let numbers = core.split(separator: ".").compactMap { Int($0) }
        guard !numbers.isEmpty else { return nil }
        parts = numbers + Array(repeating: 0, count: max(0, 3 - numbers.count))
    }

    static func < (lhs: AppVersion, rhs: AppVersion) -> Bool {
        lhs.parts.lexicographicallyPrecedes(rhs.parts)
    }
}

enum UpdateRequirement: Sendable { case none, recommended, required }

func updateRequirement(minimum: String, recommended: String, bundle: Bundle = .main) -> UpdateRequirement {
    guard let currentString = bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
          let current = AppVersion(currentString),
          let min = AppVersion(minimum),
          let rec = AppVersion(recommended) else { return .none } // fail open on bad config
    if current < min { return .required }   // blocking screen with an App Store link
    if current < rec { return .recommended } // dismissible banner
    return .none
}
```

### Cursor pager actor that de-duplicates concurrent loads

```swift
struct Page<Item: Identifiable & Sendable>: Sendable where Item.ID: Sendable {
    let items: [Item]
    let nextCursor: String? // nil means the end
}

actor Pager<Item: Identifiable & Sendable> where Item.ID: Sendable {
    private let fetch: @Sendable (_ cursor: String?) async throws -> Page<Item>
    private(set) var items: [Item] = []
    private var seen: Set<Item.ID> = []
    private var cursor: String?
    private var hasMore = true
    private var inFlight: Task<Void, any Error>?

    init(fetch: @escaping @Sendable (_ cursor: String?) async throws -> Page<Item>) {
        self.fetch = fetch
    }

    /// Called by every visible "load more" trigger; only one request runs.
    func loadMore() async throws {
        if let inFlight { return try await inFlight.value }
        guard hasMore else { return }
        let fetch = self.fetch
        let cursor = self.cursor
        let task = Task {
            let page = try await fetch(cursor)
            self.apply(page) // isolated to the actor: the closure captures self
        }
        inFlight = task
        defer { inFlight = nil }
        try await task.value
    }

    private func apply(_ page: Page<Item>) {
        // Ranked feeds can return an item twice; keep the first.
        for item in page.items where seen.insert(item.id).inserted {
            items.append(item)
        }
        cursor = page.nextCursor
        hasMore = page.nextCursor != nil
    }
}
```

### Composition root with protocols at the seams

```swift
import SwiftUI

protocol FeedRepository: Sendable {
    func refresh() async throws
}

protocol Clock: Sendable {
    func now() -> Date
}

struct SystemClock: Clock {
    func now() -> Date { Date() }
}

struct AppEnvironment: Sendable {
    let api: APIClient
    let feed: any FeedRepository
    let flags: FeatureFlags
    let clock: any Clock
}

extension EnvironmentValues {
    // @Entry (iOS 18 SDK) generates the key boilerplate.
    @Entry var appEnvironment: AppEnvironment? = nil
}

// In tests and previews, build an AppEnvironment from fakes instead.
```

## Pitfalls and interview traps

> [!TRAP]
> **"The app keeps the WebSocket open in the background so messages arrive instantly."** When the app is suspended, its code does not run and the socket dies within seconds. The only apps that keep running are those in a granted background mode (audio, location, VoIP calls in progress), and abusing those fails review. Realtime is a foreground concern; background delivery is APNs, and the app catches up on foreground.

> [!TRAP]
> **"We will sync in a background fetch every 15 minutes."** You cannot choose the interval. `BGAppRefreshTask` runs when the system decides, based on usage, battery and network, and may not run for a user who rarely opens the app. Design sync to be correct when it never runs in the background; background refresh only makes the next foreground faster.

> [!TRAP]
> **Using a silent push as the delivery channel.** Background pushes are throttled, coalesced and not delivered at all after the user force-quits the app. Use alert pushes with a Notification Service Extension for user-visible content, and treat silent pushes as hints.

> [!TRAP]
> **`@MainActor` on the repository "to be safe".** It makes every database and decode call compete with scrolling. Put UI state on the main actor, put shared data state in actors, and mark CPU-heavy functions `@concurrent` so they run on the global pool.

> [!TRAP]
> **Generating the idempotency key inside the HTTP layer.** That protects a transport retry only. If the app is killed and the outbox resends after relaunch, a new key creates a duplicate. The key is created with the user action and stored with it.

> [!WARNING]
> **Extensions without a plan.** A Notification Service Extension runs in its own process with a small memory limit. If it needs the database, the store must live in the App Group container with a protection class that allows reads after first unlock, and the extension must open it read-only or coordinate writes with the app. Forgetting this is a classic production bug: notifications show "New message" on a locked phone because decryption failed.

Other ways candidates lose points:

- Saying "MVVM" and stopping there, without layers, protocols or a source of truth.
- Forgetting process death: no restoration of in-flight work, no re-fetch of active state on launch.
- Forgetting the user can deny permissions (notifications, location, photos) and that the design must degrade gracefully.
- Forgetting log out, account switching and reinstall (Keychain items survive reinstall unless you clear them on first launch).
- Ignoring accessibility (Dynamic Type, VoiceOver labels) and localisation in a UI-heavy prompt.

## Interview questions

### Q1. How is an iOS system design interview different from a backend one?

It designs the client and its contract, not the server. Scale means millions of independent devices, each with its own state, iOS version and network, rather than requests per second. The constraints are lifecycle (the app can be suspended or killed at any moment), background execution rationed by the system, memory limits enforced by jetsam, battery, frame and launch budgets, and the fact that a shipped binary cannot be rolled back and keeps calling the API for months. So my answer centres on the local store and sync, realtime in the foreground and push in the background, concurrency boundaries, performance, extensions and safe rollout. I still draw backend services as boxes so I can argue for the API I need.

### Q2. Walk me through how you would spend 45 minutes.

About 3 minutes clarifying journeys, the business-critical action, devices and minimum iOS version. Four minutes on functional and non-functional requirements with a handful of numbers. Six minutes on repository protocols and the API: endpoints or channels, models, pagination, idempotency, errors. Seven minutes drawing the client architecture with modules, extensions and platform services. Five minutes tracing one flow and stating the concurrency model. Then about 12 minutes on two deep dives chosen by risk or by the interviewer, 5 minutes on performance, security, testing and rollout, and 3 minutes on trade-offs and what changes at 10x. If nobody steers me into a deep dive by minute 20, I choose the riskiest part myself.

### Q3. Which clarifying questions change an iOS architecture the most?

The business-critical action, because it gets idempotency and the strongest guarantees. The minimum iOS version, because it decides Observation, SwiftData, `CLLocationUpdate`, `Mutex` and newer background APIs. Which surfaces exist (iPad, widgets, Live Activities, Watch, extensions), because each adds a process with its own memory and data-sharing needs. Whether offline is required and for how long, and how fresh data must be. Whether there is an existing UIKit or Objective-C codebase to migrate. And constraints like payments, health data or children. If the interviewer says "your call", I write the assumption down.

### Q4. Draw the client architecture you would start from.

A composition root in the app target that wires concrete types. Feature modules as Swift packages with SwiftUI views or view controllers and `@MainActor` `@Observable` view models that call use cases. A domain module with repository protocols and `Sendable` models. Data modules with repository actors over a local store, an `APIClient` on `URLSession`, a realtime client, an outbox and sync engine, and an image pipeline. Platform services behind protocols: push and the Notification Service Extension, `BGTaskScheduler` and background `URLSession`, Core Location, Keychain, flags and analytics. Extensions share code through packages and data through an App Group. The local store is the single source of truth and the UI observes it.

### Q5. How do you describe your concurrency model in a design round?

UI and view models run on the main actor; with Swift 6.2 default isolation that is the module default. Shared mutable state lives in actors: repositories with caches, the token store, the image pipeline and the outbox worker. Everything that crosses an isolation boundary is a `Sendable` value type, which Swift 6 checks at compile time. CPU-heavy work, such as large JSON decoding, image downsampling and encryption, is `@concurrent` so it runs on the global pool rather than inheriting the caller's actor. Fan-out uses `async let` or task groups so cancellation propagates, and long-lived tasks are tied to view lifetime with `.task` or cancelled in `deinit`. I also note that actors are reentrant, so any invariant is rechecked after an `await`.

### Q6. Core Data, SwiftData or SQLite: how do you choose?

By data size, query needs and the minimum iOS version. Core Data is mature, keeps memory low through faulting, has batch operations, persistent history and CloudKit sync, but its contexts are not `Sendable` and the threading rules are strict. SwiftData is Swift-native and integrates with Observation, with `@ModelActor` for background work and indexes from iOS 18, but it needs iOS 17 and gives less control for very large data sets. SQLite through GRDB gives full SQL, FTS5 search, observation of queries and predictable performance, at the cost of a dependency and hand-written migrations. For a chat app with search over hundreds of thousands of messages I would pick GRDB; for a moderate SwiftUI-first app on iOS 17+ I would pick SwiftData; for an existing app with a Core Data model I would keep Core Data.

### Q7. How do you get data to the user when the app is not running?

With an APNs alert push. If the content needs work before display, such as downloading a thumbnail or decrypting an end-to-end encrypted message, the push sets `mutable-content` and a Notification Service Extension rewrites it within about 30 seconds, falling back to a generic text in `serviceExtensionTimeWillExpire`. Background pushes can wake the app to prefetch, but they are throttled and dropped after force-quit, so they are hints. For ongoing events I use a Live Activity updated by ActivityKit pushes. When the user opens the app, it runs a full incremental sync from its cursor, so correctness never depends on any push arriving.

### Q8. What background execution can an iOS app actually rely on?

Very little that runs on its own schedule. `BGAppRefreshTask` gives roughly 30 seconds when the system decides, based on how the user uses the app. `BGProcessingTask` gives minutes, usually overnight on power. `beginBackgroundTask` gives a short grace period to finish work when the user leaves. Background `URLSession` transfers run outside the process and relaunch the app when they finish, except after a force-quit. Continuous execution exists only for granted modes such as location, audio or a call. iOS 26 adds `BGContinuedProcessingTask` for work the user started, with system-shown progress. So I design for correctness on foreground and use background time to make the next foreground faster.

### Q9. How do you keep the API compatible with versions from a year ago?

Additive changes only on existing endpoints, tolerant decoding on the client (unknown enum values map to `.unknown`, optional fields default), and context headers on every request: app version, OS version and a capability list. New response shapes go only to clients that declare the capability. Breaking changes get a new endpoint, and the old one is retired when traffic from old versions drops below an agreed threshold, which we watch on a dashboard by version. For the rare unsafe version, a remote minimum-supported version and an HTTP 426 response trigger a blocking update screen that links to the App Store, because iOS has no in-app update API.

### Q10. Why does the idempotency key belong to the user action and not the request?

Because the dangerous retries are not transport retries. A request can time out after the server processed it, the app can be killed between send and acknowledgement, and the outbox can resend after relaunch. If the key is generated per HTTP attempt, each of those retries looks like a new action and creates a duplicate message, order or ride. So the key is created when the user taps, stored with the pending action in the local store in the same transaction, and sent on every attempt. The server keeps the result for that key for a window and returns it on a repeat.

### Q11. How do you use feature flags safely on iOS?

Every flag has a compiled-in default so the app works before the first fetch or when the flag service is down. Values are fetched in the background and activated at a safe point, such as the next launch or entering a screen, never in the middle of a flow. Exposure is logged when the flag is evaluated, not when it is fetched, so experiment analysis is clean. Experiments assign variants on the server by a stable user ID so reinstalling does not reshuffle users. Kill switches exist for each risky subsystem, like the realtime socket or a new player. Every flag has an owner and an expiry, because dead flags multiply test paths.

### Q12. What would you put in the observability section of your answer?

Stability: crash-free sessions and users, hangs, and terminations from memory pressure, which come from MetricKit and Organizer rather than the crash reporter. Performance: launch time, scroll hitches, memory footprint. Network: error rate and latency by endpoint, segmented by app version, OS version and network type. Feature health: outbox depth and age, socket reconnects per session hour, push-to-display latency, image cache hit rate. And the business funnel for the critical action. Alerts go on the funnel and on crash-free rate per version during a phased release, with the ability to pause the release and flip flags.

### Q13. How do you roll out a risky change when you cannot roll back the binary?

Ship it dark behind a remote flag with a compiled-in default of off. Test with internal TestFlight, then an external beta group. Release with App Store phased release over 7 days, which I can pause if crash-free rate or the funnel drops, while turning the feature on gradually by flag percentage and country. Watch dashboards segmented by app version. If something goes wrong, the flag turns it off in minutes; if the binary itself is broken, the next build goes out quickly and the minimum-supported version blocks only the bad version. Server-side kill switches cover the cases the client cannot.

### Q14. What mistakes make an interviewer score you lower?

Drawing before clarifying, no numbers, spending the time on backend storage, assuming sockets or timers keep running in the background, treating silent pushes and background refresh as guaranteed, having no single source of truth so screens disagree, hand-waving concurrency, decoding full-size images into unbounded caches, forgetting extensions and their App Group and Keychain needs, assuming rollback, and never saying how you would know the design works in production. Each of those signals that the candidate has not owned an app at scale.

### Q15. What separates a staff-level answer from a senior one?

A senior answer is a correct design with clear trade-offs and real depth in one or two areas. A staff answer also shapes the problem: it identifies the business-critical path, challenges a requirement whose cost is out of proportion, and plans for several teams and several years, including module ownership, the migration path from the current codebase, and how to adopt Swift 6 strict concurrency without stopping feature work. It quantifies trade-offs, defines SLOs with dashboards and alerts, describes rollout and incident handling, and anticipates platform and review policy changes. Staff candidates also run the session: they keep time, check alignment and adapt when pushed.

## Recap

- The iOS round designs the client and its contract; backend services are boxes you negotiate with.
- Time-box: clarify, requirements with numbers, protocols and API, architecture, data flow and concurrency, deep dives, quality and rollout, trade-offs.
- Ask about the business-critical action, the minimum iOS version and the extra surfaces first.
- Start with protocols: repositories and platform services behind abstractions, wired in a composition root.
- The local store is the single source of truth; UI observes it; writes go through an outbox with action-scoped idempotency keys.
- Concurrency: main actor for UI, actors for shared state, `Sendable` values across boundaries, `@concurrent` for heavy work, lifetime-bound tasks.
- Realtime in the foreground, alert push plus Notification Service Extension in the background; background refresh and silent push are hints only.
- Downsample images, bound every cache by cost, remember extensions have small memory limits.
- Keychain with the right accessibility, protection classes, App Group, privacy manifest.
- Flags with defaults, phased release, minimum version, and say how you would measure success.
