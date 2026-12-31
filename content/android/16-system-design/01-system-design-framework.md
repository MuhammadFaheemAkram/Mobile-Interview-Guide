---
title: Mobile System Design Framework
summary: A time-boxed framework for the 45 to 60 minute Android design round, the requirement questions and estimates that matter on Android, a reference client architecture with Hilt and Gradle modules, data and sync, background limits, team scaling, a worked short example and the rubric interviewers use.
level: senior
tags: [android, kotlin, system-design, architecture, workmanager, fcm, room, modularization, interviews]
checked: 2026-12-23
---

## Overview

Twenty minutes into a design round, the diagram of the video app looks complete. The interviewer points at the upload arrow: "The user swipes your app away at 40 percent. What happens to the other 60?"

The candidate says that the upload runs in `viewModelScope`, then falls silent, because that scope ends with the screen. An application-wide scope? That ends with the process. WorkManager keeps the request and runs it again later, but from which byte? If the server only accepts a whole file, the answer is byte zero. One swipe has reached the lifecycle, background work and the API contract, and it was predictable. A good structure brings you to it before the interviewer does.

The **Android system design round** gives you a product prompt ("Design a chat app", "Design the driver app for ride-hailing") and 45 to 60 minutes. You design the **client**: modules, data flow, persistence, networking, realtime, push, background work, concurrency, performance, security and rollout, plus the **contract** with the backend. Nobody expects you to shard a database.

The prompt changes; the skeleton does not. A strong answer clarifies the product, puts numbers on the constraints, agrees an API, draws a layered client, traces one flow, then goes deep where the risk is. On Android the risk sits here: **the process can be killed at any time and restored without your in-memory state**, **background execution is rationed by Doze, App Standby buckets and foreground service rules**, **thousands of device models and OEM battery managers behave differently**, **Google Play services may not exist on the device**, and **a shipped APK cannot be rolled back**, only replaced by a higher version code.

This page gives you that skeleton with time boxes, a reference architecture you can draw from memory, the building blocks with their real APIs and limits, the estimates that matter on a phone, how to argue trade-offs and scale a team, and the mistakes that cost a level. The case studies in this section apply it.

## How it works under the hood

### How the Android round differs from a backend round

| Concern | Backend round | Android round |
| --- | --- | --- |
| Unit of scale | Requests per second, data volume | Millions of devices across API levels, OEMs, RAM sizes and networks, each with its own local state |
| Process lifetime | Servers run until you stop them | Foreground, background, cached, frozen, killed by the low memory killer, recreated from saved state |
| Background work | Cron jobs and queues you own | Doze, App Standby buckets, job quotas, foreground service types and time limits, OEM task killers |
| Deployment | Deploy and roll back in minutes | Play review, staged rollout you can halt, no downgrade; old versions live for months |
| Failure model | Node failure, partitions | Flaky radio, Data Saver, process death, ANRs, permission denial, missing Play services |
| Concurrency | Threads and pools you size | Main thread owns UI; coroutines on Main, Default and IO; structured scopes tied to lifecycles |
| Performance | Latency percentiles | Startup, jank at 60 to 120 Hz, ANRs (5 s input timeout), memory limits, battery, APK size |
| Contract | You own both sides | The API must serve every app version still installed, on every supported API level |

> [!SENIOR]
> Say it in the first minute: "I will design the Android client and treat the backend as services I negotiate a contract with. The hard parts will be process death, background limits, device fragmentation and the fact that I cannot roll back an APK, so I will build in flags, staged rollout and server-side safety valves." It shows you know which round you are in and frames everything after it.

### The framework at a glance

```mermaid
flowchart TD
  A["1. Clarify the product"] --> B["2. Requirements and numbers"]
  B --> C["3. Interfaces and API contract"]
  C --> D["4. Client architecture and modules"]
  D --> E["5. Data flow, state and concurrency"]
  E --> F["6. Deep dives: offline, realtime, media, background"]
  F --> G["7. Performance, memory, battery"]
  G --> H["8. Security and privacy"]
  H --> I["9. Testing, observability, rollout"]
  I --> J["10. Trade-offs and wrap-up"]
```

| Step | 45-minute round | 60-minute round | On the board when the step ends |
| --- | --- | --- | --- |
| Clarify the product | 3 min | 5 min | Core journeys, the business-critical action, form factors, minSdk, Play services assumption |
| Requirements and numbers | 4 min | 5 min | Functional list, non-functional targets, 3 to 5 numbers, out of scope |
| Interfaces and API contract | 6 min | 8 min | Repository interfaces, endpoints or channels, models, pagination, idempotency, errors |
| Client architecture | 7 min | 9 min | Layer diagram with Gradle modules, Hilt graph, platform services |
| Data flow, state, concurrency | 5 min | 7 min | One flow traced end to end, source of truth named, dispatchers and scopes stated |
| Deep dives | 12 min | 16 min | Two or three areas chosen by risk or by the interviewer |
| Performance, security, testing, rollout | 5 min | 6 min | Budgets, Keystore, test plan, metrics, flags, staged rollout |
| Trade-offs and wrap-up | 3 min | 4 min | Big decisions with rejected alternatives, what changes at 10x |

> [!TIP]
> Keep a clock in view. If nobody has pulled you into a deep dive by minute 20 of a 45-minute round, pick one yourself: "The riskiest part is the offline send pipeline under Doze. Let me go deep there." Choosing the risky part is a senior signal; waiting to be asked is not.

### Step 1: Clarify the product

Ask the two or three questions whose answers change the architecture. Generic scale questions are fine but weak. Android-shaped questions carry more signal:

- **Which journeys matter most, and what is the business-critical action?** Sending a message, accepting a ride, paying. That action gets idempotency, an outbox, the strongest tests and its own dashboard.
- **What is the minSdk and the target?** Play requires new apps and updates to target API 36 since 31 August 2026, so behaviour changes up to Android 16 apply to you whatever minSdk you pick. minSdk decides which platform APIs need compat paths (photo picker back-ports through Play services, notification permission only from API 33, user-initiated data transfer jobs only from API 34).
- **Which form factors?** Phone only, or tablets, foldables and Chromebooks too. Apps targeting API 37 cannot lock orientation or resizability on large screens (smallest width 600 dp or more), so adaptive layout is no longer optional there. Wear OS, Android Auto and TV each add a module and a UI.
- **Can we rely on Google Play services?** FCM, the Play Integrity API, fused location, Sign in with Google and in-app updates all need it. Devices sold in some markets ship without it; if they matter, push, location and attestation need a second implementation behind the same interface.
- **New app or existing codebase?** A large app with Views, Fragments, RxJava and kapt changes the plan. Say how you would migrate (Compose screen by screen through interop, Rx to Flow at repository boundaries), not only what you would build from scratch.
- **Offline: required or nice to have?** "Show the last screen" and "work for three days on a construction site" are different architectures.
- **How fresh must data be?** Seconds (chat, live location), minutes (feed), hours (catalogue).
- **Constraints:** payments (Play Billing for digital goods, card SDKs for physical goods and services), health data, children, data residency, accessibility, right-to-left languages, low-end devices with 2 to 3 GB of RAM.

If the interviewer says "your call", state an assumption and write it down. Deciding is part of the test.

> [!TIP]
> Start with interfaces. Once requirements are clear, say "I will define the boundaries as Kotlin interfaces first, so each layer depends on an abstraction, Hilt binds the implementation, and tests use fakes." Interviewers who ask for "abstraction first" are checking exactly this.

### Step 2: Requirements and the numbers that matter on Android

Split into **functional**, **non-functional** and **out of scope**, then put numbers on the constraints that drive design. Mobile numbers are per device. You need rough figures and the reasoning, not precision.

| Quantity | Typical figure | Why it matters |
| --- | --- | --- |
| JSON list page | 20 items of 1 to 2 KB: 20 to 40 KB, 5 to 10 KB gzipped (assumption) | Page size, prefetch distance |
| Feed image over the wire | 50 to 200 KB at phone resolution in WebP or AVIF (assumption) | Data budget, disk cache size |
| Decoded bitmap (ARGB_8888) | width x height x 4 bytes: 1080 x 1350 is about 5.8 MB; 12 MP is about 48 MB | Downsampling is mandatory; memory cache bounded in bytes |
| Per-app Java heap | Device dependent, `ActivityManager.memoryClass` often 192 to 512 MB | Large caches and full-resolution bitmaps end in `OutOfMemoryError` or a kill |
| FCM payload | 4 KB of data per message | What fits in a push versus a fetch |
| FCM pending messages | More than 100 pending for a device: stored messages are dropped and `onDeletedMessages()` runs | Push can never be the only path for data; full sync on that callback |
| `onMessageReceived` | A short window; FCM guidance is to hand anything taking more than a few seconds to WorkManager | Parse, notify, enqueue; never sync inline |
| Periodic work | `PeriodicWorkRequest` minimum interval 15 minutes, run when constraints and Doze allow | No "every minute" background polling |
| `dataSync` foreground service | 6 hours per 24 hours when targeting API 35 or higher | Long transfers need user-initiated data transfer jobs or chunked work |
| Frame budget | 16.7 ms at 60 Hz, 11.1 ms at 90 Hz, 8.3 ms at 120 Hz | Composition, layout and image decode cost per frame |
| ANR | Input not handled within 5 s | What may never run on the main thread |
| Play vitals bad behaviour | User-perceived crash rate 1.09%, user-perceived ANR rate 0.47% overall and 8% on any one device model | The quality bar that affects Play visibility |
| Slow startup in vitals | Cold start 5 s or more, warm 2 s or more, hot 1.5 s or more | What you do before the first frame |
| Excessive wake locks | Partial wake locks totalling 2 hours or more in 24 hours, in more than 5% of sessions over 28 days | Background work that holds the CPU is now a Play quality signal |

A good habit is one sentence that turns numbers into a decision: "Location every 4 seconds at 150 bytes is about 135 KB an hour, so bandwidth does not matter; GPS and keeping the radio awake are the cost, which is why cadence is adaptive and the driver app runs a `location` foreground service only while on a trip." Interviewers remember sentences like that.

**Battery in one paragraph.** The cellular radio stays in a high-power state for several seconds after each transfer, so five requests spread over a minute cost far more than the same five sent together: batching beats compression. When the screen is off and the device is still and unplugged, **Doze** cuts network access for apps, ignores wake locks and defers jobs and alarms to maintenance windows. **App Standby buckets** (active, working set, frequent, rare, restricted) ration how often your jobs run based on how recently the user opened the app. OEM battery managers add their own kills. Design so the app is correct if background work never runs, and use background time to make the next foreground faster.

### Step 3: Interfaces and the API contract

Choose the transport **per interaction**, using the Android mechanisms you would actually call.

| Interaction | Android mechanism | Notes |
| --- | --- | --- |
| Request and response | Retrofit 3 on OkHttp 5 (or Ktor for KMP), HTTP/2 | OkHttp cache honours `Cache-Control` and `ETag`; interceptors add headers; `Authenticator` refreshes tokens |
| Foreground bidirectional stream | OkHttp `WebSocket` with `pingInterval`, or SSE for server-to-client only | You own heartbeats, reconnect, resume cursor; the socket dies when the process is frozen or killed |
| Upload or sync that must finish | WorkManager with constraints and backoff | Survives process death and reboot; runs under Doze maintenance windows |
| Large user-started transfer | User-initiated data transfer job (`JobInfo.Builder.setUserInitiated(true)`, API 34+) or a long-running worker with a `dataSync` foreground service | Shows a notification; UIDT avoids the 6-hour `dataSync` budget |
| Reach the user when the app is not running | FCM data message at high priority, notification built in `onMessageReceived` | Best effort; high priority must lead to a visible notification or FCM deprioritises it |
| Quiet "something changed" hint | FCM normal priority data message, often with a `collapse_key` | Delivered at the next maintenance window; a hint, never the data itself |
| Continuous user-visible work | Foreground service with the right type (`location`, `mediaPlayback`, `phoneCall`, `connectedDevice`) | Type declared in the manifest and permission held; start restrictions from the background |
| Exact time-critical event | `AlarmManager.setExactAndAllowWhileIdle` with `SCHEDULE_EXACT_ALARM` or `USE_EXACT_ALARM` | Only for alarms, timers and calendars; everything else is inexact |

Then define the **key models** and the rules around them:

- **IDs**: server IDs plus **client-generated IDs** (a UUID v7 for time ordering, `Uuid.generateV7()` in the standard library is stable since Kotlin 2.5) for anything the user creates, so optimistic UI and retries work.
- **Idempotency**: every mutation that creates something or moves money carries an idempotency key, created once with the user action and stored in Room with it.
- **Errors**: a stable error code the client switches on, a message it may show, and a retry hint (`Retry-After`).
- **Time**: server timestamps for ordering; the device clock is display-only, and users do change it.
- **Pagination**: opaque cursors for anything that changes while the user scrolls.
- **Compatibility**: additive changes, tolerant decoding (`ignoreUnknownKeys`, unknown enum values mapped to `UNKNOWN`), version and capability headers.

| Pagination style | How it works | Use it for |
| --- | --- | --- |
| Offset | `?offset=40&limit=20` | Static lists only; inserts at the top cause duplicates and gaps |
| Opaque cursor | Server returns `next_cursor`, client sends it back | Feeds, notifications, search, anything ranked; maps directly onto a Paging `RemoteMediator` |
| Keyset or sequence | `?before_seq=18234&limit=50` | Chat history and other append-only logs with a natural order |

### Step 4: A reference client architecture for Android

Draw this from memory, then adapt the boxes to the prompt. It follows Google's recommended app architecture (UI, optional domain, data layers) with Gradle modules as the physical boundaries.

```mermaid
flowchart TD
  subgraph APP["app module: composition root"]
    ROOT["Application with HiltAndroidApp, MainActivity, NavDisplay"]
  end
  subgraph FEAT["feature modules: api and impl"]
    UI["Composable screens"] --> VM["HiltViewModel exposing StateFlow"]
    VM --> UC["Use cases, optional"]
  end
  subgraph DOMAIN["core domain module"]
    P["Repository interfaces and models"]
  end
  subgraph DATA["core data modules"]
    R["Repositories, main-safe"] --> DB["core database: Room"]
    R --> NET["core network: Retrofit and OkHttp"]
    R --> RT["Realtime client: OkHttp WebSocket"]
    R --> SYNC["Outbox and sync: WorkManager"]
    R --> DS["DataStore for preferences"]
  end
  subgraph PLAT["platform services behind interfaces"]
    PUSH["FCM service and notifications"]
    WM["WorkManager and JobScheduler"]
    LOC["Fused location"]
    KS["Keystore"]
    FL["Flags, analytics, crash reporting"]
  end
  ROOT --> FEAT
  UC --> P
  R -.-> P
  R --> PLAT
  NET --> BE["Backend APIs and CDN"]
  RT --> GW["Realtime gateway"]
  PUSH --> FCM["Firebase Cloud Messaging"]
```

What to say while drawing:

1. **Composables render state and send events up.** No networking, no database and no business rules in composables. A screen-level composable collects `uiState` with `collectAsStateWithLifecycle()` and passes plain values and lambdas down.
2. **ViewModels hold screen state** as a `StateFlow<UiState>` built with `stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), initial)`. They survive configuration changes, not process death, so anything the user typed or selected that must survive goes into `SavedStateHandle`.
3. **The domain module holds interfaces and plain models**: `MessageRepository`, `FeedRepository`, immutable data classes. It has no Android dependencies, which also makes it shareable with KMP later.
4. **Repositories implement the interfaces**, are **main-safe** (they move their own work to the right dispatcher), decide cache versus network and expose `Flow`s that come from Room. They are singletons in Hilt's `SingletonComponent`.
5. **Room is the single source of truth** for anything offline-capable: network results are written to it, the UI observes it, and a Room `Flow` re-emits after every write to the tables it reads.
6. **Platform services sit behind interfaces** so they can be faked: push token registration, work scheduling, location, Keystore, flags, analytics, the clock and connectivity.
7. **The app module is the composition root.** Hilt builds the graph; nothing deep in a feature reaches for a static singleton.

**Modules.** Gradle modules are the boundaries: `core:model`, `core:domain`, `core:data`, `core:database`, `core:network`, `core:designsystem`, `core:testing`, and per feature `feature:chat:api` (navigation keys and the small interfaces other features may call) plus `feature:chat:impl` (screens, ViewModels, wiring). Features depend on core modules and on other features' `api` modules only, never on another `impl`. Convention plugins in an included `build-logic` build keep every module's Gradle file to a few lines. The payoff is parallel and incremental builds, clear ownership, and enforced encapsulation through `internal` and `implementation` dependencies. The build and modularization section covers the mechanics; in a design round, draw the graph and state the dependency rule.

> [!NOTE]
> With AGP 9, Kotlin support is built in, the new DSL is the default and it drops the legacy variant API (`android.newDsl=false` is an opt-out until AGP 10). If the prompt involves an existing large codebase, mention that a build-logic migration is part of the plan: old `applicationVariants` scripts and kapt processors are the usual blockers, and KSP versions of Room, Hilt and Moshi remove most kapt use.

### Step 5: Data flow, state and the concurrency model

Trace one important flow end to end with unidirectional data flow:

```mermaid
flowchart LR
  U["User taps Send"] --> VM["ViewModel event on Main"]
  VM --> REPO["Repository writes row and outbox in one Room transaction"]
  REPO --> DB["Room"]
  DB --> FLOW["DAO Flow re-emits"]
  FLOW --> UI["StateFlow to Compose"]
  REPO --> WM["Unique WorkManager job"]
  WM --> API["API call with idempotency key"]
  API --> ACK["Ack written to Room"]
  ACK --> DB
```

Name where each kind of state lives:

| State kind | Where it lives on Android | Survives |
| --- | --- | --- |
| UI element state | `remember`, `rememberSaveable`, `retain` (Compose 1.10) | `rememberSaveable`: rotation and process death (small values); `retain`: configuration changes only |
| Screen state | `StateFlow` in a `ViewModel` | Configuration changes |
| Screen input that must survive process death | `SavedStateHandle` | Process death, within the Bundle size limit |
| Domain data | Room, observed through repositories | Everything except uninstall and clear data |
| Preferences and small settings | DataStore (Preferences or typed) | Everything; async and transactional |
| Secrets and keys | Android Keystore keys wrapping encrypted data | Everything; keys never leave secure hardware where available |
| Shared in-memory caches | Singletons with a `Mutex` or a confined dispatcher | Process lifetime only |
| Server-only truth | Backend | Payment status, ranking, matching |

**Concurrency model: say it explicitly.** A senior answer contains a paragraph like this:

- **UI on `Dispatchers.Main`** (`Main.immediate` inside `viewModelScope` and `lifecycleScope`). ViewModels launch in `viewModelScope`, which is cancelled when the ViewModel is cleared.
- **Repositories are main-safe**: they wrap blocking or heavy work in `withContext(ioDispatcher)` or `withContext(defaultDispatcher)`, injected through Hilt qualifiers so tests can swap in a `StandardTestDispatcher`. Room and Retrofit suspend functions are already main-safe.
- **Streams are cold `Flow`s from Room**, turned into hot `StateFlow` at the ViewModel with `stateIn(WhileSubscribed(5_000))`: the 5 seconds keep the upstream alive across a rotation but stop it when the user leaves.
- **Shared mutable state is confined**: a `Mutex` for single-flight operations (token refresh, catch-up sync), `limitedParallelism(1)` on a dispatcher for a serial writer, or `MutableStateFlow.update {}` for atomic state changes. `synchronized` only around code that never suspends.
- **Work that must outlive a screen** but not the process goes into an injected `@ApplicationScope` `CoroutineScope` with a `SupervisorJob`. Work that must survive process death goes into **WorkManager**. Nothing uses `GlobalScope`.
- **Structured concurrency for fan-out**: `coroutineScope { async {} }` to load a screen's parallel parts so one failure cancels the rest; `supervisorScope` when partial results are acceptable.
- **Collection is lifecycle-aware**: `collectAsStateWithLifecycle()` in Compose, `repeatOnLifecycle(STARTED)` in Views, so nothing collects while the app is in the background.
- **Cancellation is respected**: never swallow `CancellationException` (the `runCatching` trap), use `ensureActive()` in long loops, and `withContext(NonCancellable)` only for short cleanup.

### Step 6: The standard building blocks

Almost every prompt reuses the same eight blocks. Know each well enough to draw its insides.

#### Networking

- Retrofit interfaces with `suspend` functions per backend service, on one shared `OkHttpClient` (one connection pool, one cache, one dispatcher). Create derived clients with `newBuilder()`, never a new client per call.
- Interceptors, in order: context headers (app version, API level, capabilities, request ID), auth header, idempotency key passed from the caller, logging in debug only.
- **Single-flight token refresh** in an OkHttp `Authenticator`: twenty requests that get a 401 at once trigger one refresh, and the rest reuse the new token.
- Retries only for idempotent requests or requests carrying an idempotency key; exponential backoff with jitter; honour `Retry-After`.
- `ConnectivityManager.registerDefaultNetworkCallback` to react to network changes, `NET_CAPABILITY_VALIDATED` before declaring "online", `NET_CAPABILITY_NOT_METERED` and the Data Saver status to decide whether to prefetch.

#### Persistence

| Option | Strengths | Costs | Pick it when |
| --- | --- | --- | --- |
| Room 2.8 or Room 3.0 (`androidx.room3`) | Compile-time checked SQL, `Flow` queries through the invalidation tracker, migrations with tests, Paging integration, FTS entities (FTS4, plus FTS5 in 3.0), KMP | Annotation processing with KSP; Room 3.0 is a package migration | The default for structured app data |
| SQLDelight | SQL first, generates Kotlin from `.sq` files, strong KMP story | You write all SQL; less Android-specific integration | KMP-first teams, SQL-heavy apps |
| DataStore | Async, transactional, `Flow` of preferences or a typed object | Whole-file rewrite; not for lists or queries | Settings, flags cache, small session data |
| Files | Simple | No queries | Media, downloads, exported data |

Room uses WAL journaling by default (except on low-RAM devices), so readers do not block the writer. State **eviction** for every cache: by size, by age, by user. Log out deletes the database, DataStore files, the image cache and Keystore aliases, and unregisters the FCM token.

#### Image pipeline

Coil 3 or Glide does this, but be able to draw the insides: one in-flight download per URL and size (Coil needs an opt-in for this, since 3.4); a disk cache of encoded bytes in `cacheDir` bounded in bytes; **downsampling at decode time** to the slot size (`ImageDecoder` target size or `inSampleSize`) off the main thread; a memory cache of decoded bitmaps bounded in bytes and trimmed in `onTrimMemory`; hardware bitmaps (API 26+), whose pixels live only in graphics memory instead of being copied there for drawing; and cancellation when the composable leaves composition. Never decode a 12 MP photo for a 48 dp avatar.

#### Sync engine and outbox

User writes go to Room and an **outbox** table in one transaction. A `CoroutineWorker` enqueued as **unique work** sends outbox rows FIFO per entity or conversation with stable idempotency keys, writes acknowledgements back to Room, and returns `Result.retry()` with exponential backoff on transient failure. It is enqueued after each local write, on network regain (`NetworkType.CONNECTED` constraint) and on app start. Reads use a **sync cursor** (`GET /changes?since=`) so catch-up is incremental. The offline-first topic in the networking section covers conflict policies in depth.

#### Push

`onNewToken` uploads the FCM token with app version, locale and API level, and the app sends it again on login, because tokens belong to the app instance, not the user. Prefer **data messages** and build notifications in `onMessageReceived`, so the client can localise, group with `MessagingStyle` and de-duplicate by event ID against the socket. **High priority** only for messages that produce a visible notification, **normal priority** for sync hints. `POST_NOTIFICATIONS` is a runtime permission from API 33, so design for "denied". Force-stopped apps receive nothing until opened, so correctness never depends on push.

#### Background work

Use the cheapest mechanism that gives the guarantee you need, and say the limit with it:

- **Screen-bound work**: `viewModelScope`, cancelled with the screen. **Process-bound work**: an injected application scope, lost if the process dies.
- **Guaranteed, deferrable work**: WorkManager with constraints and backoff, persisted and run when Doze and the standby bucket allow. Expedited requests for urgent short work, with `OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST` because expedited work is quota-limited.
- **Periodic catch-up**: `PeriodicWorkRequest`, 15-minute minimum, far less often in the rare and restricted buckets.
- **User-visible long work**: a user-initiated data transfer job (API 34+, `RUN_USER_INITIATED_JOBS`) for transfers, or a foreground service with a declared type (`location`, `mediaPlayback`, `dataSync` with its 6 hours per 24 hours) for continuous work. Both show a notification; Play vitals count foreground service wake locks toward the excessive wake lock metric, user-initiated jobs are exempt.

#### Analytics and logging

A small `Analytics` interface with typed events, batched uploads through WorkManager and a consent gate; structured logs with no personal data; crash and ANR reporting with mapping files uploaded per build; and `ApplicationExitInfo` read on the next start to learn why the process died (low memory, ANR, the Android 17 memory limiter).

#### Feature flags and remote config

Typed flags with **compiled-in defaults**, fetched in the background, **activated at a safe point** (next app start or screen entry), exposure logged when evaluated. Kill switches for every risky subsystem.

### Step 7: Offline and realtime choices

Pick an **offline level** out loud:

1. **Online only**: error state with retry.
2. **Read cache**: last known data with an age label (stale-while-revalidate).
3. **Queued writes**: an outbox that sends when the network returns.
4. **Offline-first**: the app works for days; sync is a protocol with conflict rules.

For realtime, decide by freshness and app state:

| Situation | Mechanism |
| --- | --- |
| Screen open, data changes every few seconds | WebSocket while the process is in the foreground (`ProcessLifecycleOwner` started); close a few seconds after it stops |
| Must reach the user when the app is not running | FCM high priority data message, notification built locally, full sync on open |
| Ongoing event the user glances at | A progress-style or ongoing notification, updated by pushes or by a foreground service if the app is already doing the work |
| Changes rarely | Pull on app start and on `ON_START`, plus a normal priority push hint |
| Socket keeps failing behind a proxy | Fall back to polling at a modest interval while in the foreground |

Every realtime client needs: authentication on connect, heartbeats (OkHttp's `pingInterval` sends protocol pings and fails a dead connection), reconnect with exponential backoff and **full jitter**, a **resume cursor or sequence number** to fill gaps, and an HTTP catch-up after every reconnect.

### Step 8: Performance, memory and battery

- **Startup**: keep `Application.onCreate` lean, initialise SDKs lazily or through App Startup, render cached content from Room before any network call, ship **Baseline Profiles** generated with Macrobenchmark, call `reportFullyDrawn()` when the first useful content is on screen.
- **Scrolling**: `LazyColumn` with stable `key`s and `contentType`, immutable item models so composables skip, image requests sized to the slot, prefetch tuned with a `cacheWindow` for tall media items.
- **Main thread**: no disk or network on Main (StrictMode in debug), no large JSON parsing on Main; ANRs come from input not handled within 5 seconds, often caused by a lock held by a background thread.
- **Memory**: bounded caches, downsampled bitmaps, `onTrimMemory` handling, and on Android 17 strict per-device memory limits that kill a process exceeding them (visible in `ApplicationExitInfo` as `REASON_OTHER` with "MemoryLimiter" in the description).
- **Battery and network**: batch and coalesce requests, respect metered networks and Data Saver, no wake locks held across network calls, adaptive location intervals, no polling in the background.

### Step 9: Security and privacy

- Tokens and keys protected by the **Android Keystore**: a hardware-backed AES key wraps the data you store (Tink or your own AES-GCM over DataStore); `EncryptedSharedPreferences` is deprecated. Keys used by background work must not require an unlocked device.
- **Network Security Config**: no cleartext, debug-only user CAs, pinning only if a rule demands it, with keys you control, a backup pin, an expiry and a rotation plan. Apps targeting API 37 get Certificate Transparency checks by default.
- **Play Integrity API** on high-value actions so the server can tell a genuine app on a genuine device from a script; treat it as a risk signal, not a lock.
- No secrets in the APK: anything in it can be extracted after R8. Proxy third-party keys through your backend.
- Exported components locked down (`android:exported`, signature permissions), `PendingIntent` immutable unless it must be mutable, `FLAG_SECURE` on sensitive screens, backup rules (`dataExtractionRules`) excluding tokens and databases that hold secrets.
- Privacy: runtime permissions asked in context with a degraded path, the photo picker instead of storage permissions, accurate Data safety answers, data minimisation.

### Step 10: Testing, observability and rollout

- **Tests**: JUnit with fakes behind interfaces for ViewModels, repositories and sync logic; `runTest` with injected test dispatchers and Turbine for flows; Room tests with an in-memory database and `MigrationTestHelper`; WorkManager test helpers for workers; Compose UI tests for the critical journey; screenshot tests (Roborazzi or Paparazzi) for design-system components; MockWebServer contract tests against recorded API fixtures; Macrobenchmark for startup and scroll.
- **Observability**: crash-free users and ANR rate per version (Play vitals and your crash reporter), startup time, slow and frozen frames (JankStats), `ApplicationExitInfo` reasons, API error rate and latency by endpoint, app version and network type, feature health metrics (outbox depth and age, socket reconnects per hour, push-to-notification latency), and the business funnel for the critical action.
- **Rollout**: everything risky behind a flag; internal testing and closed tracks; **staged rollout** in production at percentages you choose, which you can halt (but not roll back: a fix ships as a higher version code); server-side kill switches; a minimum supported version enforced with the Play **in-app updates** API (immediate flow) plus a server check for devices without Play.

### Versioning, fragmentation and old app versions

An Android client has two compatibility axes: **old app versions** calling a new API, and **old OS versions and odd devices** running a new app.

- **Old app versions**: additive API changes only, tolerant decoding, and context headers on every request (`X-App-Version`, `X-Platform: android/36`, `X-Capabilities`). New response shapes go only to clients that declare the capability. Breaking changes get a new endpoint, retired when traffic from old versions falls below an agreed threshold on a dashboard by version.
- **Forcing upgrades**: Android has an official path iOS lacks. The Play **in-app updates** API offers a flexible flow (download in the background, install when convenient) and an immediate flow (blocking full-screen update). Combine it with a server-provided minimum version, because devices without Play, sideloaded builds and enterprise stores need the server check and a link instead.
- **OS fragmentation**: minSdk sets the floor, but behaviour changes arrive with your `targetSdk`, so raising it is a project with its own checklist (foreground service types, exact alarms, edge-to-edge, predictive back, the Android 17 large-screen and configuration change rules).
- **OEM behaviour and missing Play services**: aggressive battery managers and different WebView and camera stacks mean watching metrics per manufacturer; where Play services are absent, push, location, integrity and updates need a second implementation behind the same interface.

### Scaling the team

At senior and lead level the interviewer often adds "and 40 engineers in 6 teams will work on this". The architecture must then also be an organisation.

| Concern | Mechanism |
| --- | --- |
| Ownership | One team owns each feature's `api` and `impl` modules; a `CODEOWNERS` file enforces review |
| Coupling | Features talk through `api` modules (navigation keys, small interfaces); a dependency rule checked in CI forbids `impl` to `impl` |
| Build time | Many small modules for parallelism, `implementation` over `api`, KSP over kapt, configuration cache and remote build cache, build scans tracked per week |
| Consistency | Convention plugins in `build-logic`, a version catalog, a shared design system module with screenshot tests, lint and detekt rules published as a module |
| Shared infrastructure | A platform team owns networking, database setup, analytics, flags, the design system and the CI pipeline |
| Releases | A weekly or fortnightly release train with a branch cut, regression window, staged rollout and an on-call release captain; unfinished work ships dark behind flags |
| Decisions | Architecture decision records for choices that are expensive to reverse (state management, navigation, DI, KMP) |

> [!SENIOR]
> The staff-level addition is the migration story. "We have a monolith with 300 screens in Fragments and RxJava" is a common follow-up. Answer with sequencing: extract `core` modules first, put new features in new modules, wrap Rx at repository boundaries with `asFlow()`, move screens to Compose through `ComposeView` interop as they are touched, and measure build time and crash-free rate throughout, so the migration never stops feature work.

### How to talk about trade-offs

Every decision has a rejected alternative and a reason tied to a requirement or a number. Use this sentence shape: "I chose X over Y because of requirement Z; it costs C, which I mitigate with M."

| Decision | Option A | Option B | What decides |
| --- | --- | --- | --- |
| Local store | Room | SQLDelight or DataStore | Query needs, KMP plans, data shape |
| Realtime | WebSocket in foreground | Polling or SSE | Freshness, direction of traffic, proxy friendliness |
| Background delivery | FCM high priority data message | Periodic WorkManager sync | Latency need versus battery, Play services availability |
| Long transfer | User-initiated data transfer job | Foreground service with `dataSync` | API level floor, time budget, notification UX |
| Navigation | Navigation 3 | Navigation Compose (Nav2) | New code versus existing graph; Nav2 is in maintenance mode |
| Optimistic UI | Show immediately | Wait for server | Reversibility and cost of being wrong (likes versus payments) |
| Third-party SDK | Adopt | Build | APK size, startup cost, privacy, ownership, lock-in |

### Mistakes that level you down

- **Drawing before asking.** Boxes in minute two, redesign in minute twenty.
- **No numbers.** Every decision then sounds like taste.
- **Designing the backend.** Fifteen minutes on Kafka in a mobile round is fifteen minutes on the part that is not scored.
- **Forgetting process death.** No `SavedStateHandle`, no restore of navigation and in-flight work, so the app comes back blank after a phone call.
- **Concurrency hand-waving.** "We use coroutines" without saying which dispatcher, which scope, what is main-safe and how cancellation works.
- **Unbounded caches and full-size bitmap decode.** Out of memory on a 3 GB device, or a silent kill by the low memory killer.
- **Treating FCM as guaranteed.** Force-stopped apps, more than 100 pending messages and OEM killers all lose pushes.
- **Assuming rollback.** No flags, no staged rollout, no minimum-version path.
- **Ignoring the platform's users.** Denied permissions, large screens on a target of API 37, font scaling to 200%, log out and Auto Backup restoring data you did not mean to restore.
- **No observability.** Never saying how you would know the design works.

### What interviewers score: senior versus staff

| Dimension | Senior signal | Staff signal |
| --- | --- | --- |
| Framing | Good clarifying questions, explicit assumptions | Finds the business-critical path, challenges an expensive requirement with numbers |
| Architecture | Clean layers, interfaces at seams, Room as source of truth, module graph | Ownership boundaries for several teams, evolution over years, migration from today's codebase |
| Depth | Correct mechanics in one or two deep dives | Connects mechanics to cost, reliability, support load and team skills |
| Android platform | Knows process death, Doze, FGS types, FCM priorities, WorkManager limits | Designs around them, anticipates target SDK changes and Play policy, plans for OEM variance |
| Concurrency | Clear dispatchers, scopes, main-safety, cancellation | Rules that stop regressions across modules: lint checks, test dispatchers, no `GlobalScope` |
| Operations | Crash reporting, logs, tests | SLOs, vitals targets per version, dashboards, rollout and incident playbooks |
| Communication | Structured, checks in | Drives the session, manages time, adapts when pushed |

### The checklist to run before you say "done"

1. Business-critical action named, with idempotency and an outbox.
2. minSdk, target SDK, form factors and Play services assumption stated.
3. Numbers: payload, frequency, bitmap memory, storage, old-version share.
4. Interfaces for each repository and platform service, bound with Hilt.
5. API per interaction, pagination, errors, compatibility headers.
6. Architecture drawn with Gradle modules and the dependency rule.
7. Room as source of truth; one flow traced; process death handled.
8. Concurrency: dispatchers, scopes, main-safety, single-flight, cancellation.
9. Offline level, cache layers and eviction.
10. Realtime: connect, heartbeat, backoff with jitter, resume, catch-up; FCM for background.
11. Background work with the real API and its limits (WorkManager, expedited, UIDT, FGS types).
12. Performance budgets: startup, jank, memory, battery.
13. Keystore, network security config, Integrity, privacy.
14. Tests, metrics, flags, staged rollout, in-app updates and minimum version.
15. Trade-offs, 10x, out of scope.

## Code examples

These are the pieces you might sketch when the interviewer says "show me how the client does that". Each is small on purpose and uses interfaces at the seams.

### Single-flight token refresh in an Authenticator

```kotlin
import okhttp3.Authenticator
import okhttp3.Request
import okhttp3.Response
import okhttp3.Route

interface TokenStore {
    fun accessToken(): String?
    fun refreshToken(): String?
    fun save(access: String, refresh: String)
    fun clear()
}

/** Calls the refresh endpoint with a client that does NOT use this authenticator. */
fun interface RefreshCall {
    /** (access, refresh), or null only if the server rejected the refresh token.
     *  Offline, timeout and 5xx throw IOException: the call fails, the user stays signed in. */
    fun refresh(refreshToken: String): Pair<String, String>?
}

class TokenAuthenticator(
    private val tokens: TokenStore,
    private val refreshCall: RefreshCall,
) : Authenticator {

    // OkHttp calls authenticate() on its own worker threads and expects a blocking answer,
    // so a plain lock is correct here: the critical section never suspends.
    private val lock = Any()

    override fun authenticate(route: Route?, response: Response): Request? {
        // OkHttp drops the header on a redirect to another host: never send our token there.
        val failedToken = response.request.header("Authorization")?.removePrefix("Bearer ") ?: return null

        // Count earlier 401s only: priorResponse also links redirects.
        val alreadyRetried = generateSequence(response.priorResponse) { it.priorResponse }.any { it.code == 401 }
        if (alreadyRetried) return null

        val fresh = synchronized(lock) {
            val current = tokens.accessToken()
            if (current != null && current != failedToken) {
                current // another request refreshed while we waited: reuse it
            } else {
                val refresh = tokens.refreshToken() ?: return null
                val result = refreshCall.refresh(refresh)
                if (result == null) {
                    tokens.clear() // refresh token rejected: the app shows sign-in
                    return null
                }
                tokens.save(result.first, result.second)
                result.first
            }
        }
        return response.request.newBuilder()
            .header("Authorization", "Bearer $fresh")
            .build()
    }
}
```

> [!NOTE]
> Twenty concurrent 401s queue on the lock; the first refreshes, the other nineteen see a token different from the one that failed and reuse it. In coroutine code the same idea uses a `Mutex` plus a stored `Deferred`, because a `synchronized` block cannot contain a suspension point.

### Offline-first repository with single-flight refresh

```kotlin
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import javax.inject.Inject
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.minutes

interface Clock { fun nowMillis(): Long }

class SystemWallClock @Inject constructor() : Clock {
    override fun nowMillis() = System.currentTimeMillis()
}

interface ArticleRepository {
    fun observeArticles(): Flow<List<Article>>
    suspend fun refresh(force: Boolean = false): RefreshResult
}

sealed interface RefreshResult {
    data object Fresh : RefreshResult
    data object Updated : RefreshResult
    data class Failed(val cause: Throwable) : RefreshResult
}

class OfflineFirstArticleRepository @Inject constructor(
    private val dao: ArticleDao,
    private val api: ArticleApi,
    private val clock: Clock,
    @IoDispatcher private val io: CoroutineDispatcher,
) : ArticleRepository {

    private val refreshMutex = Mutex()

    // The UI only ever reads Room. The network writes into Room.
    override fun observeArticles(): Flow<List<Article>> =
        dao.observeAll().map { rows -> rows.map(ArticleEntity::toDomain) }

    override suspend fun refresh(force: Boolean): RefreshResult = withContext(io) {
        // Concurrent callers (pull-to-refresh, app start, a push) wait here;
        // an unforced second one usually finds the data fresh and returns immediately.
        refreshMutex.withLock {
            val age = (clock.nowMillis() - dao.lastSyncedAtMillis()).milliseconds
            // A negative age means the user moved the clock back: treat the data as stale.
            if (!force && age >= Duration.ZERO && age < 5.minutes) return@withLock RefreshResult.Fresh
            try {
                val page = api.latest()
                dao.replaceLatest(page.map(ArticleDto::toEntity), syncedAtMillis = clock.nowMillis())
                RefreshResult.Updated
            } catch (e: CancellationException) {
                throw e // never swallow cancellation
            } catch (e: Exception) {
                RefreshResult.Failed(e) // the UI keeps showing cached rows with an age label
            }
        }
    }
}
```

### Outbox worker as unique work

```kotlin
import android.content.Context
import androidx.hilt.work.HiltWorker
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import dagger.assisted.Assisted
import dagger.assisted.AssistedInject
import java.util.concurrent.TimeUnit

@HiltWorker
class OutboxWorker @AssistedInject constructor(
    @Assisted appContext: Context,
    @Assisted params: WorkerParameters,
    private val outbox: OutboxDao,
    private val api: ActionsApi,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        // Drain until empty so rows added while we run are not stranded.
        while (true) {
            val next = outbox.oldestPending() ?: return Result.success()
            // send() maps IOException and 5xx to Transient, 4xx to Rejected; it never throws them.
            val outcome = api.send(next.payload, idempotencyKey = next.actionId)
            when (outcome) {
                is SendOutcome.Accepted -> outbox.markAcked(next.actionId, outcome.serverId)
                is SendOutcome.Rejected -> outbox.markFailed(next.actionId, outcome.code) // permanent
                SendOutcome.Transient -> return Result.retry() // backoff policy applies
            }
        }
    }

    companion object {
        private const val NAME = "outbox"

        fun kick(workManager: WorkManager) {
            val request = OneTimeWorkRequestBuilder<OutboxWorker>()
                .setConstraints(Constraints(requiredNetworkType = NetworkType.CONNECTED))
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 10, TimeUnit.SECONDS)
                .build()
            // APPEND_OR_REPLACE: if a run is in progress, queue one more run after it,
            // so a row inserted just as the current run finished is still sent.
            workManager.enqueueUniqueWork(NAME, ExistingWorkPolicy.APPEND_OR_REPLACE, request)
        }
    }
}
```

> [!TIP]
> `ExistingWorkPolicy.KEEP` looks right ("one sender at a time") but has a race: the running worker reads an empty outbox and is about to return while the user inserts a row and the new request is dropped because work is still running. `APPEND_OR_REPLACE` chains one more run, and the drain loop makes extra runs cheap.

### Composition root with Hilt

```kotlin
import dagger.Binds
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import javax.inject.Qualifier
import javax.inject.Singleton

@Qualifier @Retention(AnnotationRetention.BINARY) annotation class IoDispatcher
@Qualifier @Retention(AnnotationRetention.BINARY) annotation class DefaultDispatcher
@Qualifier @Retention(AnnotationRetention.BINARY) annotation class ApplicationScope

@Module
@InstallIn(SingletonComponent::class)
object CoroutinesModule {
    @Provides @IoDispatcher fun io(): CoroutineDispatcher = Dispatchers.IO
    @Provides @DefaultDispatcher fun default(): CoroutineDispatcher = Dispatchers.Default

    // For work that should outlive a screen but not the process.
    @Provides @Singleton @ApplicationScope
    fun applicationScope(@DefaultDispatcher dispatcher: CoroutineDispatcher): CoroutineScope =
        CoroutineScope(SupervisorJob() + dispatcher)
}

@Module
@InstallIn(SingletonComponent::class)
abstract class DataModule {
    // Singleton, or every injection gets its own refreshMutex and single-flight is lost.
    @Binds @Singleton abstract fun articles(impl: OfflineFirstArticleRepository): ArticleRepository
    @Binds abstract fun clock(impl: SystemWallClock): Clock
}

// Tests replace these modules with @TestInstallIn and bind fakes instead.
```

### Realtime that follows the app's foreground state

```kotlin
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.time.Duration.Companion.seconds

interface RealtimeConnection {
    fun connect()      // idempotent; runs HTTP catch-up after the socket opens
    fun disconnect()
}

@Singleton
class RealtimeLifecycle @Inject constructor(
    private val connection: RealtimeConnection,
    @ApplicationScope private val scope: CoroutineScope,
) : DefaultLifecycleObserver {

    private var closeJob: Job? = null

    fun install() = ProcessLifecycleOwner.get().lifecycle.addObserver(this)

    // ProcessLifecycleOwner's ON_START: the first activity became visible.
    override fun onStart(owner: LifecycleOwner) {
        closeJob?.cancel()
        connection.connect()
    }

    // ON_STOP is dispatched with a short delay after the last activity stops,
    // so a rotation does not bounce the socket. Keep a little grace on top.
    override fun onStop(owner: LifecycleOwner) {
        // On Main like onStart, so a late disconnect cannot run after a new connect.
        closeJob = scope.launch(Dispatchers.Main) {
            delay(5.seconds)
            connection.disconnect() // FCM covers the background from here
        }
    }
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"A background service keeps the WebSocket open so messages arrive instantly."** Background services are stopped soon after the app leaves the foreground (since Android 8), cached processes are frozen on recent versions, and a foreground service needs a type that matches what the user sees; "keeping a socket for chat" is not one of them. Realtime is a foreground concern; background delivery is an FCM high priority data message, and the app catches up on start.

> [!TRAP]
> **"WorkManager syncs every 5 minutes."** The minimum periodic interval is 15 minutes, and Doze, the standby bucket and constraints decide when it actually runs; an app in the rare bucket may run a few times a day. Design sync to be correct when it never runs in the background.

> [!TRAP]
> **Sending silent high priority pushes to trigger syncs.** FCM watches whether high priority messages lead to visible notifications and deprioritises the app instance's messages if they do not. Use normal priority for sync hints and high priority only for messages the user will see.

> [!TRAP]
> **"The ViewModel caches the list, so we do not need a database."** A ViewModel survives rotation, not process death, and two screens with two ViewModels disagree. Room is the source of truth; the ViewModel maps it to screen state.

> [!TRAP]
> **Generating the idempotency key in an interceptor.** That protects one transport retry. If the process dies and WorkManager retries after restart, a new key creates a duplicate order. The key is created with the user action and stored in the outbox row.

> [!WARNING]
> **Keystore keys created with `setUnlockedDeviceRequired(true)` or per-use authentication, then used by background work.** The FCM handler or a worker runs while the phone is locked, cannot use the key, and fails every time. Decide per key whether background code needs it, and test with the screen locked.

## Interview questions

### Q1. How is an Android system design interview different from a backend one?

It designs the client and its contract, not the server. Scale means millions of independent devices across API levels, OEMs and RAM sizes rather than requests per second. The constraints are process death and recreation, background work rationed by Doze, standby buckets and foreground service rules, memory limits, battery, the 5-second ANR timeout and frame budgets, plus the fact that an APK cannot be rolled back and old versions call the API for months. So my answer centres on Room as the source of truth, an outbox with WorkManager, realtime in the foreground and FCM in the background, coroutine scopes and dispatchers, performance and safe rollout. I still draw backend services as boxes so I can argue for the API I need.

### Q2. Walk me through how you would spend 45 minutes.

About 3 minutes clarifying journeys, the business-critical action, form factors, minSdk and whether Play services can be assumed. Four minutes on functional and non-functional requirements with a handful of numbers. Six on repository interfaces and the API: endpoints or channels, models, pagination, idempotency, errors. Seven drawing the client: Gradle modules, Hilt graph, Room, WorkManager, FCM. Five tracing one flow and stating the concurrency model. Then about 12 minutes on two deep dives chosen by risk or by the interviewer, 5 on performance, security, testing and rollout, and 3 on trade-offs and what changes at 10x. If nobody steers me into a deep dive by minute 20, I pick the riskiest part myself.

### Q3. Which clarifying questions change an Android architecture the most?

The business-critical action, because it gets an outbox, idempotency and the strongest guarantees. Whether Google Play services can be assumed, because FCM, fused location, Play Integrity and in-app updates depend on it. minSdk and form factors: phones only, or tablets and foldables, where a target of API 37 means no orientation locks on large screens. Whether offline matters and for how long, how fresh data must be, and whether there is an existing codebase in Views, Fragments and RxJava that I must migrate rather than replace. Then constraints such as payments, health data or children. If the interviewer says "your call", I write the assumption on the board.

### Q4. Draw the client architecture you would start from.

An `app` module as the composition root with `@HiltAndroidApp` and the navigation host. Feature modules split into `api` (navigation keys, small interfaces) and `impl` (composables and `@HiltViewModel`s exposing `StateFlow<UiState>`). A `core:domain` module with repository interfaces and immutable models, and `core:data`, `core:database` (Room), `core:network` (Retrofit on OkHttp) and `core:designsystem`. Platform services behind interfaces: FCM and notifications, WorkManager, location, Keystore, flags and analytics. Room is the single source of truth, repositories are main-safe and expose `Flow`s from Room, the outbox is drained by a unique `CoroutineWorker`. Features may depend on another feature's `api` module, never its `impl`.

### Q5. How do you describe your concurrency model in a design round?

UI and ViewModels run on `Dispatchers.Main` in `viewModelScope`. Repositories are main-safe: they switch to an injected IO or Default dispatcher themselves, so callers never think about threads. Data streams are cold Room `Flow`s that the ViewModel turns into `StateFlow` with `stateIn(WhileSubscribed(5_000))`, collected with `collectAsStateWithLifecycle()` so nothing runs while the app is in the background. Shared mutable state is confined: a `Mutex` for single-flight refresh, `limitedParallelism(1)` for a serial writer, `MutableStateFlow.update` for atomic state. Work that must outlive the screen uses an injected application scope, and work that must survive process death goes to WorkManager. Fan-out uses `coroutineScope` and `async`, and nobody swallows `CancellationException`.

> [!SENIOR]
> Add how you keep it true in a 40-engineer codebase: dispatchers injected everywhere (a lint or detekt rule against hard-coded `Dispatchers.IO` in repositories), `GlobalScope` banned, `runTest` with `StandardTestDispatcher` as the test default, and code review checklists that ask "what cancels this?".

### Q6. Room, SQLDelight or DataStore: how do you choose?

By data shape and platform plans. Room is the default for structured data on Android: compile-time checked SQL, `Flow` queries through the invalidation tracker, tested migrations, Paging integration and full-text search. Room 3.0 moves to `androidx.room3`, KSP only and coroutine-only APIs with KMP first, so for a new project I would start there, and for an existing one plan the package migration. SQLDelight suits teams that want SQL-first code generation and a mature KMP story. DataStore is for preferences and small typed objects: it is asynchronous and transactional but rewrites the whole file, so it is not a database. Large binary data goes into files with metadata in Room.

### Q7. How do you get data to the user when the app is not running?

With an FCM data message at high priority, and the notification built locally in `onMessageReceived`. Data messages let me localise, group with `MessagingStyle`, de-duplicate against what is already read, and pick the channel. The handler has a short window, so it shows what the payload allows and enqueues an expedited worker for anything longer. High priority is reserved for messages that produce a visible notification, otherwise FCM deprioritises them. When the app next starts, it runs an incremental sync from its cursor, because force-stopped apps get nothing, more than 100 pending messages are dropped with `onDeletedMessages()`, and some OEMs delay delivery.

### Q8. What background execution can an Android app actually rely on?

Guaranteed execution, eventually: WorkManager persists requests in its own database, survives reboots and runs them when constraints, Doze maintenance windows and the standby bucket allow. Expedited work runs soon but is quota-limited, so it needs a fallback policy. Periodic work has a 15-minute minimum and in rare buckets runs far less often. Long user-started transfers use user-initiated data transfer jobs on API 34+, or a long-running worker with a `dataSync` foreground service limited to 6 hours per day. Continuous work the user sees uses a typed foreground service. Nothing else runs reliably in the background, so the design is correct on foreground and uses background time to make the next start faster.

### Q9. How do you handle process death in a design?

I assume it will happen whenever the app is in the background. Durable data and pending writes live in Room and the outbox, so nothing the user did is lost. Screen input that matters, such as a half-typed message or selected filters, goes into `SavedStateHandle` or a draft table, and navigation is restored by the navigation library from saved state. Work in flight that must finish is in WorkManager, not a coroutine. On restart the ViewModel rebuilds its state from Room and `SavedStateHandle`, then refreshes. I test it by killing the process with `adb shell am kill` while the app is in the background, then reopening it from recents ("Don't keep activities" only tests activity recreation, because the process and its singletons survive).

### Q10. How do you keep the API compatible with versions from a year ago?

Additive changes on existing endpoints, tolerant decoding on the client (`ignoreUnknownKeys`, unknown enum values mapped to `UNKNOWN`, defaults for missing fields) and context headers on every request: app version, API level and a capability list. New shapes go only to clients that declare the capability. Breaking changes get a new endpoint, retired when traffic from old versions drops below a threshold on a dashboard by version. For a version that must not run, the server returns a minimum version, and the client uses the Play in-app updates immediate flow, with a store link fallback for devices without Play.

### Q11. Why does the idempotency key belong to the user action and not the request?

Because the dangerous retries are not transport retries. A request can time out after the server committed it, the process can be killed between send and acknowledgement, and WorkManager re-runs the worker after a reboot. If the key is generated per HTTP attempt, each of those retries looks like a new action and creates a duplicate message, order or ride. So the key is created when the user taps, stored in the outbox row in the same Room transaction as the optimistic data, and sent on every attempt. The server stores the result per key for a window and returns it on a repeat.

### Q12. How do you use feature flags safely on Android?

Every flag has a compiled-in default, so the app works before the first fetch or when the flag service is down. Values are fetched in the background and activated at a safe point, such as the next app start, never in the middle of a flow. Exposure is logged when the flag is evaluated, not when it is fetched. Experiments assign variants on the server by a stable user ID, so reinstalling does not reshuffle users. Every risky subsystem has a kill switch. Every flag has an owner and an expiry, because dead flags multiply test paths, and a lint or CI check lists flags past their date.

### Q13. What would you put in the observability section of your answer?

Stability: crash-free users and the user-perceived ANR rate per version and per device model, against the Play vitals bad-behaviour thresholds of 1.09% and 0.47%. Exit reasons from `ApplicationExitInfo`, including low memory and the Android 17 memory limiter. Performance: cold start time, slow and frozen frames from JankStats, and excessive wake lock sessions. Network: error rate and latency by endpoint, segmented by app version, API level, manufacturer and network type. Feature health: outbox depth and age, socket reconnects per session hour, push-to-notification latency, image cache hit rate. And the business funnel for the critical action, with alerts during staged rollouts.

### Q14. How do you roll out a risky change when you cannot roll back the APK?

Ship it dark behind a flag with a compiled-in default of off. Test on the internal track, then a closed track with employees and beta users. Release to production with a staged rollout, for example 1%, 5%, 20%, 50% and 100%, watching crash-free users, ANR rate and the funnel at each step, and halt the rollout if they move. Turn the feature on by flag percentage separately from the binary rollout. If it misbehaves, the flag turns it off in minutes. If the binary itself is broken, a fix ships with a higher version code, and a minimum version plus the in-app updates immediate flow moves users off the bad build.

### Q15. How would you design the module structure for six teams?

By feature, with an `api` and `impl` split per feature, and shared `core` modules owned by a platform team: model, domain, data, database, network, design system, analytics, testing. Features depend on `core` and on other features' `api` modules only, enforced by a dependency check in CI. Navigation between features goes through keys defined in `api` modules and resolved in the app module. Convention plugins keep build files short and consistent, and a version catalog pins dependencies. `CODEOWNERS` maps modules to teams. I measure build time with build scans and keep `api` dependencies rare, because a change in an `api` module recompiles every dependant.

### Q16. What separates a staff-level answer from a senior one?

A senior answer is a correct design with clear trade-offs and real depth in one or two areas. A staff answer also shapes the problem: it identifies the business-critical path, challenges a requirement whose cost is out of proportion, and plans for several teams and several years, including module ownership, the migration path from today's codebase (Views to Compose, Rx to coroutines, kapt to KSP, AGP 9), and how target SDK changes are absorbed every year. It quantifies trade-offs, defines vitals targets and dashboards, describes rollout and incident handling, and runs the session: keeps time, checks alignment and adapts when pushed.

## Problem solving

### Problem 1: A worked short example, "save articles for offline reading" in 15 minutes

The interviewer gives a news app and says: "Users want to save articles and read them on the underground. Design the feature in 15 minutes."

#### Solution

**Clarify (1 minute).** Articles are text plus up to 10 images. Saved articles must be readable with no network for weeks. Up to 200 saved articles per user. Saved state syncs across the user's devices. Play services available; minSdk 26.

**Numbers (1 minute).** Article body 20 to 60 KB of HTML or structured blocks, images 100 to 300 KB each downsampled for the reading width: about 1 to 3 MB per article, so 200 articles is up to 600 MB in the worst case. That needs a visible storage setting and a Wi-Fi-only default for images.

**API (2 minutes).**

| Call | Purpose |
| --- | --- |
| `PUT /saved/{articleId}` with an action ID header | Save; idempotent by nature |
| `DELETE /saved/{articleId}` | Unsave |
| `GET /saved?since=cursor` | Saved-state changes from other devices |
| `GET /articles/{id}/offline` | Body plus image URLs sized for the device width |

**Architecture (4 minutes).** `feature:saved` with a list screen and the save button's ViewModel; `core:database` gains `saved_article(articleId, savedAt, state, bytes)`, `article_body` and `article_asset(articleId, url, localPath, state)`; a `SavedRepository` exposes `Flow`s from Room.

```mermaid
flowchart LR
  TAP["Tap Save"] --> TX["Room: saved_article state PENDING and outbox row"]
  TX --> UI["Button shows Saved instantly"]
  TX --> W1["OutboxWorker: PUT saved"]
  TX --> W2["DownloadWorker, unique per article"]
  W2 --> BODY["Fetch body, write article_body"]
  BODY --> IMG["Fetch images through the image loader into files"]
  IMG --> DONE["saved_article state READY"]
```

**Background (3 minutes).** The download is a `CoroutineWorker` enqueued as unique work per article (`KEEP`, since a second tap adds nothing; unsaving cancels the unique work, so saving again starts a fresh run), with `NetworkType.CONNECTED` for text and a second worker with `NetworkType.UNMETERED` for images when the user chose Wi-Fi only. It is not expedited: saving is not urgent and expedited quota is better spent elsewhere. A daily periodic worker reconciles saved state from `GET /saved?since=` and retries incomplete downloads. A normal priority FCM hint from the server ("saved list changed") enqueues the same reconcile work.

**Failure modes (2 minutes).** Storage full: mark the article `FAILED_STORAGE`, show it in the storage screen. Article taken down by the publisher: the server returns 410 and the client keeps the local copy with a banner or deletes it, depending on licensing (ask). Unsave while downloading: cancel the unique work and delete partial files; the worker also checks the state before it writes `READY`. Log out: delete files and rows.

**Wrap up (2 minutes).** Trade-offs: storing rendered HTML is simpler but ties offline content to one layout; structured blocks render natively in Compose and adapt to large screens, at the cost of a richer contract. Metrics: save-to-ready time, offline opens, failure reasons, storage used per user.

### Problem 2: Turn numbers into decisions for a photo feed

A photo feed shows full-width images (1080 px wide, 4:5 aspect) on mid-range phones with a 256 MB heap class. Users scroll about 150 posts per session. Decide the memory cache size, the disk cache size and whether to prefetch on mobile data.

#### Solution

- One decoded image at 1080 x 1350 in ARGB_8888 is 1080 x 1350 x 4, about **5.8 MB**. A memory cache of 25% of a 256 MB heap is 64 MB, about **11 full-width images**: enough for what is on screen plus a few ahead and behind, not for the whole session. That is the right size; a bigger cache pushes the app toward out-of-memory and low memory kills. Thumbnails at 270 px wide are 16 times smaller, so the grid view can cache many more.
- On disk, encoded images are about 150 KB each. A session of 150 posts is about **22 MB**; a 250 MB disk cache holds more than ten sessions of scrolling and makes scrolling back free.
- Prefetching the next 10 posts on mobile data costs about 1.5 MB per screenful scrolled ahead, much of which the user never sees. Prefetch 3 to 5 items ahead on metered networks, 10 on unmetered, and none when Data Saver restricts background data.
- RGB_565 halves memory but loses quality on gradients; hardware bitmaps (API 26+) keep the pixels only in graphics memory, which saves the second copy made for drawing (since Android 8 no bitmap keeps its pixels in the Java heap, but they still count towards the process memory). Keep ARGB_8888 with hardware bitmaps for full-width photos and downsample everything to its slot size.

The sentence for the interviewer: "Each full-width image costs about 6 MB decoded, so the memory cache holds about ten of them and everything is decoded at slot size; disk is cheap, so the disk cache is generous; mobile data is not, so prefetch distance depends on the network."

### Problem 3: Choose the background mechanism for five jobs

For each job, pick the Android mechanism and justify it: (a) upload a 2 GB video the user just recorded, (b) refresh the home feed so it is fresh when the user opens the app tomorrow morning, (c) send a "like" tapped while offline, (d) navigation for a delivery driver during a shift, (e) clear caches older than 30 days.

#### Solution

| Job | Mechanism | Why |
| --- | --- | --- |
| 2 GB video upload | User-initiated data transfer job on API 34+ with resumable chunked upload; long-running worker with a `dataSync` foreground service below 34 | User started it and expects it to finish; UIDT shows a notification, is exempt from the excessive wake lock metric and avoids the 6-hour `dataSync` budget |
| Morning feed refresh | `PeriodicWorkRequest` (for example every 12 hours, unmetered network, battery not low) plus a normal priority push hint | Nice to have, not guaranteed; Doze and buckets decide timing, and the app refreshes on start anyway |
| Offline like | Outbox row plus unique `OneTimeWorkRequest` with a connected network constraint | Must eventually happen, survives process death, retries with backoff; not urgent enough for expedited quota |
| Driver navigation | Foreground service of type `location` started from a visible activity, with while-in-use location permission | Continuous, user-visible, must not be killed; the notification shows the trip |
| Cache cleanup | `PeriodicWorkRequest` daily with `requiresDeviceIdle` and `requiresCharging` | Pure maintenance; best run when the user is not using the phone |

The pattern behind the table: the more the user expects the work to happen now and visibly, the more the API costs in permissions and notifications; everything deferrable goes to WorkManager with constraints.

## Recap

- The Android round designs the client and its contract; backend services are boxes you negotiate with.
- Time-box: clarify, requirements with numbers, interfaces and API, architecture, data flow and concurrency, deep dives, quality and rollout, trade-offs.
- Ask about the business-critical action, minSdk and form factors, and whether Play services can be assumed.
- Room is the single source of truth; writes go through an outbox drained by unique WorkManager work with action-scoped idempotency keys.
- Concurrency: Main for UI, main-safe repositories with injected dispatchers, Room `Flow` to `StateFlow` with `WhileSubscribed(5_000)`, `Mutex` for single-flight, WorkManager for work that must survive the process.
- Realtime in the foreground tied to `ProcessLifecycleOwner`; FCM high priority data messages only for visible notifications; push is never the only path for data.
- Background work: WorkManager with constraints, expedited with a fallback, 15-minute periodic minimum, UIDT or typed foreground services for user-visible work.
- Numbers to quote: 4 KB FCM payload, 100 pending messages, 5 s ANR, 1.09% crash and 0.47% ANR vitals thresholds, about 5.8 MB per full-width bitmap.
- Modules by feature with `api` and `impl`, convention plugins, ownership and a release train once several teams share the app.
- Keystore-wrapped secrets, network security config, Play Integrity, flags with defaults, staged rollout, in-app updates and a minimum version.
