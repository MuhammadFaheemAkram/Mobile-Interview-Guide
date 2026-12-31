---
title: Design a Ride-Hailing App with Live Tracking
summary: The rider and driver apps on Android end to end, with a location foreground service for drivers, fused location cadence against battery, an OkHttp WebSocket with latest-wins positions and marker interpolation in Compose, a versioned trip state machine, idempotent booking on poor networks, FCM and Live Updates while the rider app is in the background, and Doze, OEM and Play policy constraints.
level: senior
tags: [android, kotlin, system-design, ride-hailing, location, foreground-service, websocket, fcm, maps, compose]
checked: 2026-12-23
---

## Overview

> "Design the Android apps for a ride-hailing service. A rider sets pickup and destination, sees prices, requests a ride, watches the driver approach on a map, rides and pays. A driver goes online, receives offers, navigates to the rider and completes the trip. The service runs in many markets, including ones with cheap phones and slow, unreliable networks. Walk me through the client architecture, and spend time on what is specific to Android."

The **driver app** deserves as much time as the rider app, because it is where Android pushes back hardest: a location stream that must run for a ten-hour shift with the screen off or a navigation app in front, inside the rules for foreground services, while-in-use location, Doze, standby buckets, OEM battery managers and Play policy. In many markets the driver fleet is almost entirely on Android, often on low-end phones. The rider app tests other skills: a Compose map that animates a sampled stream smoothly, a state machine shared by two phones and a server, booking exactly once over networks that time out after the server acted, and a background experience built from FCM and Live Updates rather than a running process.

The organising idea to say early: **the server owns ride state, matching and price. The rider app is a resilient, versioned view of that state plus a source of intents. The driver app is a sensor that must keep reporting under Android's background rules, buffering locally so that gaps cost latency, not data.** Every client component is built so that duplicated, delayed or missing messages cannot put it in a wrong state.

## Clarifying questions and requirements

### Questions that change the design

| Question | Why it matters | Assumption for this answer |
| --- | --- | --- |
| Rider app, driver app, or both? | The driver app owns the hardest Android constraints | Both; rider first, then driver in depth |
| Fixed price or metered? | Hold amount, what the trip screen shows | Upfront quote with an expiry |
| Payment methods? | Google Pay, cards with 3-D Secure, cash | Provider SDK; cash in some markets |
| Which devices and markets? | Low RAM, old Android versions, data cost, OEM battery managers | Global; minSdk 26, targetSdk 36; many Android Go and 2 to 3 GB RAM devices |
| Status while the rider is in another app? | FCM, notifications, Live Updates on 16+ | Yes: an ongoing trip notification |
| Map provider? | SDK size, cost, Compose support | Maps Compose behind an interface |
| Resume driver tracking after a reboot, untouched? | Needs background location and a Play declaration | No; the driver goes online again |

### Functional requirements

- **Rider**: pickup from location or pin, destination search with saved places; options with price, ETA and quote expiry; request, searching, cancel; assigned driver, car, plate and live position; trip with route, share and safety; pay, tip, rate; an ongoing status notification with alerts for key moments while in another app.
- **Driver**: go online and offline, reporting location continuously with the screen off or another app in front; offers with a deadline; navigation to pickup and destination; start and end trips, cash, earnings.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Booking correctness | Never two rides for one tap; never a ride the rider did not ask for |
| Driver position freshness on the rider's map | Under 5 s behind real time while the tracking screen is open |
| Smoothness | No jumps except after real gaps; no dropped frames on the map |
| Driver reporting reliability | No silent gaps longer than the server's offline timeout while the driver is online |
| Cold start to map | Under 2 s on a mid-range phone; an active trip shown from cache in under 1 s |
| Poor networks | Booking completes or reports a clear outcome within 60 s on a 3G-class link with packet loss |
| Stability | Crash and ANR rates well under Play's bad-behaviour thresholds (1.09 and 0.47 percent) |

### Back-of-envelope numbers

- **Driver location updates** en route and on trip: every 3 to 5 s, about 100 bytes each in compact JSON (5-decimal coordinates are about 1 m precision, plus heading, speed, accuracy, timestamp, sequence).
- **Driver shift**: 10 hours at one sample every 4 s busy and every 15 to 30 s idle is roughly 5,000 to 9,000 samples, under 1 MB. Bandwidth is not the problem; **keeping the process alive and the radio quiet** is. Each upload wakes the cellular radio, which stays in a high-power state for seconds afterwards, so batching three samples per upload saves far more battery than the bytes suggest.
- **Rider tracking session**: 30 minutes at one frame every 3 s is about 600 frames, about 60 KB. The work is smoothness and reconnects.
- **Booking**: under 1 KB, but on a 3G link with 400 ms RTT and 2 percent loss it can time out **after** the server committed. Idempotency is not optional.
- **FCM**: a data payload is limited to 4 KB, so a ride update carries a compact snapshot, never a route polyline.

### Out of scope

Matching, pricing, routing, map tiles, fraud models and driver onboarding: backend boxes whose contracts I define only as far as the apps need.

## High-level architecture

```mermaid
flowchart TD
  subgraph RIDER["Rider app"]
    RUI["Compose screens and map host"] --> RVM["ViewModels exposing StateFlow"]
    RVM --> RRepo["RideRepository: versioned reducer"]
    RVM --> Booker["RideBooker: idempotent booking"]
    RRepo --> RT["RealtimeClient: OkHttp WebSocket"]
    RRepo --> RDB["Room: active ride, pending request"]
    Booker --> RDB
    RVM --> RLoc["LocationSource over FusedLocationProviderClient"]
    FCMR["FirebaseMessagingService"] --> RRepo
    FCMR --> NOTIF["TripNotifier: ongoing and Live Update"]
  end
  subgraph DRIVER["Driver app"]
    DSvc["OnlineService: location foreground service"] --> DLoc["Fused location flow"]
    DSvc --> DBuf["Room: location sample buffer"]
    DBuf --> Up["SampleUploader: socket or HTTP batch"]
    DUI["Compose screens"] --> DVM["ViewModels"]
    DVM --> Offers["OfferRepository"]
    FCMD["FirebaseMessagingService"] --> Offers
  end
  subgraph BACKEND["Backend"]
    GW["API gateway"] --> RS["Ride service: owns state machine"]
    GW --> QS["Quotes and pricing"]
    GW --> PS["Payments"]
    GW --> PL["Places proxy"]
    LI["Location ingest"] --> DISP["Dispatch"]
    RS --> DISP
    RS --> RTG["Realtime gateway"]
    LI --> RTG
    RS --> PUSH["Push service to FCM"]
  end
  Booker --> GW
  RRepo --> GW
  RT --> RTG
  Up --> LI
  Up --> RTG
  DVM --> GW
  PUSH --> FCMR
  PUSH --> FCMD
```

What to say while drawing:

- **Ride service** owns the state machine and a per-ride `version`; clients send intents and receive snapshots.
- **Realtime gateway** holds one WebSocket per foregrounded rider and per online driver: throttled positions and snapshots out, driver samples and accepts in.
- **Push service** sends FCM data messages: trip notification updates for riders, offers for drivers when the socket is down.
- **Room is the client's memory**: the rider's active ride and pending booking, the driver's sample buffer.

### Module breakdown

Both apps live in one repository. The domain, network and realtime code are shared; the screens are not.

| Gradle module | Owns | Used by |
| --- | --- | --- |
| `:core:model` | `RideSnapshot`, `TripState`, `DriverPosition`, `Quote` (pure Kotlin) | Both apps, tests |
| `:core:network`, `:core:realtime` | OkHttp, Retrofit, idempotency interceptor, `RealtimeClient` | Both |
| `:core:database`, `:core:location` | Room, DAOs, migrations; `LocationSource` over the fused provider | Both |
| `:lib:maps-api`, `:lib:maps-google` | `MapHost` contract and the Maps Compose implementation | Both |
| `:feature:booking`, `:feature:tracking`, `:feature:trip-notification` | Quotes, `RideBooker`, trip screen, `TripNotifier` and FCM | Rider |
| `:feature:online`, `:feature:offers` | `OnlineService`, cadence, `SampleUploader`; offer screen and countdown | Driver |

Feature modules depend on `:core` and `:lib` interfaces, never on each other, and Hilt binds implementations per app.

## How it works under the hood

### Data model

| Model | Fields | Where it lives |
| --- | --- | --- |
| `PendingRideRequest` | `clientRequestId`, `quoteId`, `productId`, `paymentMethodId`, `quoteExpiresAt` | Room, written before the first network call |
| `RideSnapshot` | `rideId`, `requestedAt`, `version`, `status`, `driver`, `etaSeconds`, `fare`, `paymentStatus`, `cancelReason` | Room `active_ride` (one row) |
| `DriverPosition` | `rideId`, `seq`, `lat`, `lng`, `heading`, `speed`, `accuracy`, `recordedAt` | Memory only; latest wins |
| `LocationSample` (driver) | local `seq`, coordinates, heading, speed, accuracy, `elapsedRealtimeNanos`, `rideId?` | Room ring buffer, deleted once acknowledged |
| `Offer` (driver) | `offerId`, `rideId`, pickup summary, fare estimate, `expiresAtServer` | Memory and a notification |

Positions carry both a fix time and a sequence number, because clocks lie on cheap phones; money is integer minor units with a currency code, never `Double`.

### API contract

| Purpose | Call | Notes |
| --- | --- | --- |
| Quote | `POST /quotes {pickup, dropoff}` | Options and `expiresAt`; place search goes through a debounced proxy |
| Request | `POST /rides` with `Idempotency-Key` | Snapshot in `searching`; a conflict returns the existing active ride |
| Active ride | `GET /rides/active`, `GET /rides/{id}` | Launch, foreground, reconnect, unknown booking outcome |
| Cancel, tip, accept offer | `POST` with their own idempotency keys | Server validates transitions; first valid accept wins |
| FCM token | `PUT /devices/{installationId}` | On every `onNewToken` and on login |
| Driver samples | Socket frame or `POST /drivers/me/samples` (gzip batch) | Idempotent by `(deviceId, seq)` |
| Realtime | `wss://rt.example.com/v1`, then `subscribe` with `rideId` and `lastVersion` | Frames: `ride_snapshot`, `driver_position`, `offer`, `pong` |

A rider FCM message is data only, so the app decides what to show:

```json
{
  "message": {
    "token": "<fcm token>",
    "android": { "priority": "high", "ttl": "60s", "collapse_key": "ride_r_1" },
    "data": { "type": "ride_snapshot", "rideId": "r_1", "requestedAt": "1797674400000", "version": "9", "status": "on_trip", "etaSeconds": "780", "driverName": "Sam", "plate": "LEA-1234" }
  }
}
```

`collapse_key` keeps only the newest pending message per ride for an offline device, and a short TTL stops a stale "2 minutes away" arriving ten minutes later. State changes such as "driver arrived" get a longer TTL than ETA updates, because they stay true. FCM data values are strings.

### The trip state machine

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Requesting
  Requesting --> Searching
  Requesting --> Idle
  Searching --> DriverAssigned
  Searching --> NoDrivers
  Searching --> Cancelled
  DriverAssigned --> DriverArrived
  DriverAssigned --> Cancelled
  DriverArrived --> OnTrip
  DriverArrived --> Cancelled
  OnTrip --> Completed
  Completed --> Paid
  NoDrivers --> Idle
  Cancelled --> Idle
  Paid --> Idle
```

Rules:

- **`Requesting` is the only local state**, between the tap and the first answer; everything after comes from server snapshots.
- **One reducer for every channel.** HTTP, socket and FCM snapshots go through `apply`, which accepts one only if its `version` is higher, or if it belongs to a more recently requested ride, so duplicates, reordering and the same change on two channels are harmless.
- **Intents, not writes.** "Cancel" is a request; the server may answer that the trip already started.
- **A sealed interface** gives each state only valid data and exhaustive `when`s; an `Unknown` state covers statuses added after this version shipped.
- **Recovery**: a cold start renders the cached `active_ride` row, then calls `GET /rides/active`. If that returns nothing while the cached ride is unfinished, it ended while the app was away, and `GET /rides/{id}` gives the final snapshot.

### Booking reliability: idempotency on poor networks

1. The tap creates a `clientRequestId` (a UUID), writes `PendingRideRequest` to Room, and only then sends. The UI shows "Requesting".
2. The request carries `Idempotency-Key`. Timeouts, connection errors and 5xx retry with exponential backoff and full jitter, **same key**, for about 45 s. A second tap joins the in-flight attempt.
3. The server returns the same ride for a repeated key and enforces **one active ride per rider**; a conflict carries the existing ride, which the client adopts.
4. If the deadline passes with no answer, the outcome is **unknown**, not failed: the pending row stays, the UI says "Checking your request", and the app reads `GET /rides/active`.
5. After process death, the next launch finds the pending row, checks the active ride, and resends with the same key only if there is none and the quote is still valid. An expired quote is a specific error; the client re-quotes and shows the new price.

**Where it runs matters on Android.** The attempt runs in an injected **application scope** (`SupervisorJob() + Dispatchers.Default`), so rotation or leaving the screen does not cancel it. It does not run in WorkManager, which may defer under Doze, standby buckets and quotas; a ride requested minutes later, after the rider has walked off to a taxi, is worse than a clear failure. Background work may only **resolve** an unknown outcome, never create a ride.

> [!SENIOR]
> The senior distinction is **failed versus unknown**. After a timeout the server may have created the ride, so "Request failed, try again" is how two cars arrive. An explicit unknown path resolves by reading server state, and the idempotency key makes any resend safe.

### Live driver location: transport, throttling and smoothness

| Option | Latency | Verdict |
| --- | --- | --- |
| Polling every 3 to 5 s | One interval plus RTT; a radio wake per poll | Fallback when the socket keeps failing |
| WebSocket (OkHttp, `pingInterval` to detect dead sockets) | Sub-second, one connection | Default while the trip screen is visible |
| Server-sent events | Sub-second, one direction | Reasonable for tracking only |
| FCM per position | Seconds, best effort; silent high-priority messages get deprioritised | Never |

**Latest wins at every hop.** The driver samples every 3 to 5 s, the gateway forwards only the newest position per ride at most every 2 to 3 s, and the rider's position flow is `conflate()`d, so a busy main thread drops stale fixes instead of replaying a burst.

**Socket lifecycle follows visibility.** The trip screen collects with `collectAsStateWithLifecycle`; the `RealtimeClient` shares one connection with `shareIn(scope, SharingStarted.WhileSubscribed(5_000))`, so rotation does not reconnect, and five seconds after the last collector stops the socket closes. Once the rider leaves, the process is cached and, on recent versions, frozen, so a background socket would stop being read anyway.

**Interpolation** makes a sampled stream look continuous: animate from the displayed position to the new fix over the time between fixes clamped to 0.5 to 6 s with linear easing; rotate along the shortest arc (350 to 10 degrees is +20); drop duplicates by `seq`; teleport after a gap over 15 s or a jump over 500 m; allow one interval of dead reckoning, then show the position's age. Snap to road happens on the server.

**Compose specifics.** With Maps Compose, the car is a `Marker` whose `MarkerState.position` is snapshot state, animated by an `Animatable<LatLng, AnimationVector2D>` and read only inside the marker composable, so each frame recomposes the marker, not the trip screen. Keep **one long-lived `GoogleMap`** under the booking sheet, searching, tracking and trip states, because a new map costs tens of megabytes and hundreds of milliseconds on low-end devices. The camera refits only when the car leaves an inner region, and any gesture stops auto-fit and shows "Recentre".

### Location in the rider app: accuracy against battery

- **Permissions**: fine and coarse requested together on the pickup screen. Since Android 12 the user can grant **approximate** only, which puts pickup up to kilometres off: detect it, explain, let the rider drag the pin, never block booking.
- **One fix, not a stream**: `lastLocation` for an instant pin, then `getCurrentLocation(CurrentLocationRequest, CancellationToken)` with high accuracy and a time limit (`setDurationMillis`), awaited through `kotlinx-coroutines-play-services`; if the fix is worse than about 20 m, ask the rider to check the pin. No background location for riders.
- **No Play services** on some devices: a `LocationManager` implementation behind the same `LocationSource` interface.

### The rider app in the background: FCM, notifications and Live Updates

| App state | What runs | How the rider stays informed |
| --- | --- | --- |
| Foreground, trip screen | Socket, map animation | Live map |
| Backgrounded, cached or killed | Nothing, except FCM briefly starting the process | Ongoing trip notification updated from FCM |
| Force-stopped by the user | Nothing; FCM is not delivered until the app is opened | Server SMS fallback for critical moments if required |
| Back to foreground | `GET /rides/active`, reconnect with `lastVersion` | Live map again |

- **Data-only, high-priority FCM** for state changes and ETA changes of a minute or more, with `collapse_key` per ride and a short TTL. `onMessageReceived` runs the payload through the same reducer and rebuilds the notification from the stored ride with the same ID, even when the socket delivered that version first; it does local work only, because the handler gets a short window.
- **High priority must lead to a visible change.** High-priority messages that show nothing are a misuse and get the app's messages deprioritised. Silent updates use normal priority.
- **Live Updates on Android 16+**: a ride is the case they were built for. Declare `POST_PROMOTED_NOTIFICATIONS` (a manifest permission, no prompt), build an ongoing notification with `Notification.ProgressStyle` (segments to pickup and to destination, a point at pickup, a car tracker icon), request promotion with `EXTRA_REQUEST_PROMOTED_ONGOING`, and give the status bar chip short critical text such as "3 min". If `canPostPromotedNotifications()` is false it still posts as a normal ongoing notification; older versions use `NotificationCompat`.
- **Local countdown**: `setWhen(pickupAt)` with a count-down chronometer, so the server pushes only when the estimate changes. A separate high-importance channel carries "Driver arrived".

> [!WARNING]
> **A rider foreground service is the wrong tool.** No FGS type honestly describes "show a trip status", Play reviews type declarations, and the platform's intended path is FCM plus notifications. Only the driver has a real reason to run a `location` service.

### Payment handoff

- **No Play Billing**: rides are a physical service, paid through a provider with Google Pay, tokenised cards (card numbers never reach app code, keeping PCI scope small) or cash.
- **Hold, then capture**: the payment token travels inside the idempotent booking request, so a retry cannot place two holds; the server captures at completion, and tips use the provider's merchant-initiated flows. Capture failures become a balance, not a blocked rider.
- **3-D Secure and process death**: the challenge runs in the provider SDK, in a Custom Tab or the bank's app, and on a 2 GB phone the rider's process can be **killed meanwhile**. The booking is in Room, the screen inputs in `SavedStateHandle`, and the result returns through an App Link to a screen that reads server state.

### Poor networks and low-end devices

- **Fewer, smaller round trips**: compact payloads, one bootstrap call (active ride, saved places, city config), one shared `OkHttpClient` for HTTP/2 reuse; Cronet (QUIC, connection migration) is worth measuring in high-loss markets.
- **Realistic timeouts**: short with retries for idempotent calls, `callTimeout` to cap a whole call, a longer budget plus the unknown state for booking.
- **Honest connectivity**: `NET_CAPABILITY_VALIDATED` rather than "connected", backed by the app's own health check, because captive portals lie. Respect Data Saver (`getRestrictBackgroundStatus()`).
- **Offline enough**: city config, products and places cached in Room or DataStore so home renders without a network.
- **Cheap devices**: App Bundle with R8, heavy SDKs (maps, payments, analytics) initialised lazily, a Baseline Profile for launch and the map, and testing on the cheapest supported phone.

### Concurrency model and data flow

`RideRepository` writes every accepted snapshot to Room and exposes `StateFlow<TripState>` from the DAO; `TripViewModel` combines it with banner state ("Reconnecting" after 3 to 5 s of silence) and camera mode into one `TripUiState`. **Positions bypass screen state**: the marker composable collects them. Content switches on `TripState`, so no imperative navigation can race a snapshot.

| Component | Where it runs | Notes |
| --- | --- | --- |
| Compose UI, ViewModels, notifications | Main thread | `stateIn(viewModelScope, WhileSubscribed(5_000), initial)` |
| Reducer | A `Mutex` around read version, compare, write Room | The same snapshot from socket and FCM must not both pass |
| `RideBooker` | Application scope, one in-flight `Deferred` | A second tap awaits the first |
| `RealtimeClient` | OkHttp threads, bridged by `callbackFlow`, parsing on `Dispatchers.Default` | `shareIn` with `WhileSubscribed` |
| Driver location and uploader | Service `lifecycleScope`; uploader woken by a conflated `Channel` | Deletes the acknowledged `seq` range |
| Dispatchers | Injected with qualifiers | `StandardTestDispatcher` in tests |

### Failure modes and edge cases

| Scenario | Behaviour |
| --- | --- |
| Booking times out after the server created the ride | Unknown state, read active ride, resend with the same key only if none |
| Quote expired between screen and tap | Specific error code; re-quote and show the new price |
| Driver cancels, or rider cancels as the trip starts | Server decides; client shows whichever snapshot has the higher version |
| Socket silently dead behind a NAT | OkHttp ping fails, reconnect with jitter, resubscribe with `lastVersion`, fetch active ride |
| Positions stop in a tunnel | One interval of dead reckoning, then an age label; teleport when fixes resume |
| Approximate location only | Pin-based pickup with an explanation |
| `POST_NOTIFICATIONS` denied, Live Updates off, or app force-stopped | In-app status, plain ongoing notification, or server SMS fallback for key moments |
| Process killed (rotation is harmless, ViewModel survives) | Room holds the ride and pending booking, `SavedStateHandle` the confirm screen inputs |
| Unknown status from a newer server | `Unknown` state, generic screen, refresh |

### The driver app: staying online for a shift

The driver app's core job is a location stream that survives the screen turning off, another app (navigation, a phone call, a messaging app) taking the foreground, and hours of runtime. On Android that means a **foreground service of type `location`**, started at the right moment, with the right permissions, inside Play policy.

```mermaid
sequenceDiagram
  participant D as Driver
  participant UI as OnlineScreen
  participant S as OnlineService
  participant FLP as FusedLocation
  participant DB as Room
  participant UP as Uploader
  participant API as Backend
  D->>UI: Taps Go online
  UI->>UI: Checks fine location and notification permission
  UI->>S: startForegroundService
  S->>S: startForeground with type location
  S->>API: POST online
  S->>FLP: requestLocationUpdates
  loop every sample
    FLP-->>S: Location
    S->>DB: insert sample with seq
    S->>UP: signal new data
    UP->>API: batch of samples
    API-->>UP: ack for that seq range
    UP->>DB: delete acked samples
  end
  D->>UI: Taps Go offline
  UI->>S: stop action
  S->>UP: flush remaining samples
  S->>API: POST offline
  S->>S: stopSelf with the start ID
```

The rules that shape it:

- **Start from a user action while the app is visible.** The Go Online tap gives the service **while-in-use** location capability, which keeps location flowing with the screen off **without `ACCESS_BACKGROUND_LOCATION`**, a permission Play allows only for a declared, reviewed core use case.
- **Declare what Android 14+ checks**: the `location` service type, `FOREGROUND_SERVICE` and `FOREGROUND_SERVICE_LOCATION`, and fine location granted **before** `startForeground` (the system needs at least coarse; this app insists on fine), or it throws `SecurityException`. The type is also declared in Play Console.
- **Promote immediately and unconditionally** after `startForegroundService`, even if about to stop, or the app gets an ANR or crash.
- **`START_NOT_STICKY`, with recovery through the server.** A sticky restart happens from the background with **no while-in-use capability**, so it would look online while receiving no location. Heartbeats are separate from fixes, because a parked driver may not move past the minimum distance for a long time. Instead of a restart, the server marks the driver offline after missed heartbeats (say 90 s) and sends a notification inviting them back; the tap is a visible start with full access.
- **No resume on boot.** Android 15 blocks several FGS types from `BOOT_COMPLETED`, and a boot-started service has no while-in-use access anyway; resuming after reboot would need background location, so the requirement was ruled out with product.
- **The notification is a feature**: "Online, waiting for trips" or the current trip, a Go offline action, `FOREGROUND_SERVICE_IMMEDIATE` so it shows at once.

### Doze, standby buckets, battery saver and OEM battery managers

| Mechanism | What it does | Effect on an online driver | Mitigation |
| --- | --- | --- | --- |
| Doze (deep and light) | Defers jobs, alarms and syncs; cuts network for background apps | A process running an FGS keeps network and location; deep Doze rarely triggers on a moving, charging phone | Keep the FGS for the whole online period; no reliance on alarms |
| App Standby buckets | Limits jobs and alarms (and, before Android 13, high-priority FCM) for rarely used apps | A daily-used driver app stays in an active bucket | Do not depend on job timing for live reporting |
| Android 16 job quotas | Jobs started while visible, or running beside an FGS, count against runtime quota | A "sync worker" running alongside the location FGS can be stopped | Uploads happen inside the service's own coroutine, not as jobs |
| Battery Saver | May limit location with the screen off depending on `PowerManager.getLocationPowerSaveMode()` | Location can stop arriving | Detect and show a clear warning in the app and the notification |
| User "Restricted" battery setting | `ActivityManager.isBackgroundRestricted()` is true; background work and FGS starts from background are blocked | Recovery paths fail | Detect at Go Online, explain, link to the app's battery settings |
| OEM battery managers | Some vendors kill apps, even with an FGS, after the screen is off for a while | Silent gaps; server marks the driver offline | Per-OEM onboarding screens, exit reason telemetry, server heartbeat alerts |
| Android 17 memory limits | Strict per-device app memory limits; exceeding them kills the app (`ApplicationExitInfo` shows `REASON_OTHER` with a "MemoryLimiter" description, or `REASON_MEMORY_LIMITER` from API 37.2) | A slow leak over a 10-hour shift becomes a kill | Bounded buffers and caches; leak tests over simulated long shifts |

Two policy traps. **`ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`** is restricted by Play policy to apps whose core function breaks without it; a location FGS is normally enough, so open the battery settings list with an explanation only on devices where telemetry shows kills. **Wake locks**: the fused provider needs none from the app. Play's excessive partial wake lock metric flags a session with over 2 hours of non-exempt wake locks in 24 hours, and an app is over the bad-behaviour threshold when 5 percent of sessions in 28 days are excessive; since 1 March 2026 such apps can lose Play visibility and show a battery warning. A shift-long `PARTIAL_WAKE_LOCK` lands a driver app there.

> [!SENIOR]
> Saying "use a foreground service" is the junior answer. The senior answer explains **where the while-in-use capability comes from**, why that makes `START_NOT_STICKY` plus server-driven recovery correct, why boot-time resumption needs background location and a Play declaration, and how you would detect OEM kills (`getHistoricalProcessExitReasons` on API 30+, heartbeat gaps by device model) instead of guessing.

### Adaptive cadence: accuracy against battery

The `LocationRequest` changes with the driver's mode; every number is remote config, tuned per market from telemetry.

| Driver mode | Priority | Interval | Min distance | Max update delay (batching) |
| --- | --- | --- | --- | --- |
| Online, stationary | `PRIORITY_BALANCED_POWER_ACCURACY` | 30 s | 25 m | 60 s |
| Online, moving, no trip | `PRIORITY_HIGH_ACCURACY` | 10 s | 15 m | 20 s |
| En route to pickup or on trip | `PRIORITY_HIGH_ACCURACY` | 4 s (min 2 s) | 5 m | 0 (deliver at once) |
| Battery under 15 percent off charger, or thermal status severe | Same priority, doubled intervals | | | |

- **`setMaxUpdateDelayMillis` batches** fixes so the device sleeps between deliveries: right when idle, wrong on a trip.
- **Mode switches** (offer accepted, trip started, speed) re-request in one place, `DriverLocationTracker`, so two requests never overlap.
- **Thermal and battery**: `PowerManager.currentThermalStatus` (API 29) and battery state; a hot phone in a windscreen mount running GPS, screen and navigation is normal in hot markets.
- **Mock locations**: `Location.isMock()` (API 31) fixes are reported to the server as fraud signals, not blocked on the client.

### Upload pipeline: never lose a sample, never send stale data first

- Every fix goes into a Room ring buffer (say the newest 2,000 rows, about two hours at trip cadence) with an autoincrement `seq` before anything else.
- One uploader coroutine in the service, woken by a conflated `Channel<Unit>`, sends rows in `seq` order over the socket or `POST` and, on acknowledgement, deletes exactly the acknowledged range (`WHERE seq BETWEEN first AND last`). Uploads are idempotent by `(deviceId, seq)`, where the device ID is created with the database, so a reinstall that restarts `seq` does not look like duplicates.
- **Newest first after a gap**: with a large backlog, the newest sample goes alone first so dispatch sees the real position, then history backfills for distance and fare. This is why the delete uses the acknowledged range: `WHERE seq <= ackedSeq` after the newest row would erase the whole backlog. Dispatch ignores backfilled points older than the position it has.
- On Go Offline, a short flush, then a one-time `CoroutineWorker` with a network constraint takes the rest: deferrable, guaranteed, not user-facing, exactly WorkManager's job.

### Offers: deadlines, notifications and the trampoline rule

- **Countdown** from a **server clock offset** applied to `SystemClock.elapsedRealtime()`, never the wall clock, which drivers change.
- **Two channels**: the socket (the location FGS keeps the process alive) and a high-priority FCM data message that posts a heads-up notification on a high-importance "Ride offers" channel with Accept and Decline actions and `setTimeoutAfter` matching the deadline. The offer ID de-duplicates.
- **Accept action** goes to a non-exported `BroadcastReceiver` that calls the idempotent accept API inside `goAsync()` with a timeout of a few seconds, because a receiver has a deadline too. It never starts an activity from the receiver: Android 12+ blocks notification trampolines; an action that should open the app targets the activity directly.
- **No full-screen intents**: since Android 14, Play grants `USE_FULL_SCREEN_INTENT` by default only to calling and alarm apps. Some driver apps use an overlay with the user-granted `SYSTEM_ALERT_WINDOW` permission, at the cost of another special permission.
- **Navigation**: handing off to a navigation app by intent (declared in `<queries>`) is cheap and familiar but leaves the driver app in the background, so offers rely on the notification; an in-app navigation SDK keeps everything in front at a licence, size and memory cost.
- **First valid accept wins** on the server.

### Performance, security and privacy

- **Startup and map**: render home from cache before any request; one `GoogleMap` for the journey; marker bitmaps cached as `BitmapDescriptor`s; server-simplified polylines; Macrobenchmark `FrameTimingMetric` on a low-end phone while positions stream.
- **Driver memory**: every buffer and cache in the service is bounded; a heap dump after a simulated 10-hour shift should match one after 10 minutes.
- **Permissions and Play**: location in context (fine and coarse together), FGS type declared in Play Console, background location only if ever truly needed, accurate Data safety answers.
- **Lock screen**: the trip notification is `VISIBILITY_PRIVATE` with a public version showing status and ETA; first name, car and plate are fine there, the rider's home address is not.
- **Secrets and abuse**: tokens in DataStore encrypted with a Keystore key (security-crypto is deprecated), payment data only in the provider SDK, Play Integrity on booking and driver login, mock fixes (`Location.isMock()`) reported to the server, masked phone numbers, expiring share-trip links, non-exported receivers and `FLAG_IMMUTABLE` `PendingIntent`s.

### Testing and observability

- **JVM tests**: reducer sequences (duplicates, lower versions, unknown statuses), marker maths, and booking against a fake API that times out after committing; process death simulated by a new `RideBooker` over the same in-memory Room database, with `runTest` virtual time for the retry window. Turbine for reconnect and conflation.
- **Device tests**: emulator route playback or the fused provider's mock mode; `adb shell dumpsys deviceidle force-idle`, `am set-standby-bucket`, `am kill` and `dumpsys activity services`; real FCM messages in foreground, background, killed and force-stopped states; field tests on the top OEMs per market, because emulators do not kill like vendor battery managers.

| Metric | Why |
| --- | --- |
| Booking funnel and outcomes (unknown resolved to success or none, duplicates prevented) | Business health, idempotency working |
| Position freshness: rider display time minus driver `recordedAt`, both converted to server time | Realtime health end to end |
| FCM delivery latency to `onMessageReceived` | Background experience, deprioritisation risk |
| Driver online gaps over 60 s and `ApplicationExitInfo` reasons, by device model | OEM kills, memory limits |
| FGS start failures, battery drain per online hour, Play vitals for wake locks, crashes, ANRs | Policy, battery, stability |

### Rollout and feature flags

Remote config per market for the map provider, Live Updates, cadence tables and payment methods; a capability header so the server sends new statuses only to versions that know them; kill switches to fall back to polling, lower the position rate or disable animation on low-RAM devices; staged Play rollouts watching the booking funnel and driver gaps; driver releases outside peak hours, because a bad driver build costs supply.

### Trade-offs

| Decision | Chosen | Alternative | Why |
| --- | --- | --- | --- |
| Rider position stream | WebSocket while the trip screen is visible | Polling | Lower latency and cost; polling kept as fallback |
| Rider background status | FCM data messages plus ongoing notification, Live Update on 16+ | A rider foreground service | No honest FGS type; FCM plus notifications is what the platform intends |
| State sync | Versioned full snapshots | Event deltas | Immune to loss and reordering; small enough to send whole |
| Booking | Persisted idempotency key, unknown state, application scope | WorkManager or simple retry | Must not be deferred; timeouts after commit are common |
| Driver tracking | `location` FGS from a user action, `START_NOT_STICKY` | Background location with boot restart | No background permission or Play declaration needed; blind restarts avoided |
| Driver uploads | Room ring buffer plus in-service uploader, newest first on backlog | WorkManager per batch | Android 16 quotas and deferral; latency matters while online |
| Payment | Hold at request, capture at completion | Charge at completion | Fewer unpaid trips; provider handles 3-D Secure |

### What a senior answer adds

- Separates **failed from unknown** in booking and places the code in a scope that survives the screen but is not deferrable.
- Explains **while-in-use capability** and why it decides `START_NOT_STICKY`, boot behaviour and the background location question.
- Names the background landscape (Doze, buckets, Android 16 job quotas, battery saver, background restriction, OEM killers, Android 17 memory limits, the wake lock metric) and the telemetry to see it.
- Throttles latest-wins at every hop and keeps per-frame position reads out of screen-level Compose state.
- Uses FCM correctly: data messages, high priority only with a visible notification, `collapse_key`, TTL, Live Updates.
- Designs for cheap devices, data cost, captive portals and missing Play services, and tests on the phones drivers own.

## Code examples

### Trip state as a sealed interface with a versioned reducer

```kotlin
@Serializable
data class DriverInfo(val name: String, val plate: String, val vehicle: String)

@Serializable
data class RideSnapshot(
    val rideId: String,
    val requestedAt: Long,        // server time; tells an earlier ride from a later one
    val version: Long,            // strictly increasing per ride, set by the server
    val status: String,           // wire value; may be unknown to this app version
    val driver: DriverInfo? = null,
    val etaSeconds: Int? = null,
    val fareMinor: Long? = null,  // money in minor units, never Double
    val currency: String? = null,
    val cancelReason: String? = null,
)

sealed interface TripState {
    data object Idle : TripState
    data object Requesting : TripState                       // the only local-only state
    data class Searching(val rideId: String) : TripState
    data class DriverAssigned(val rideId: String, val driver: DriverInfo, val etaSeconds: Int) : TripState
    data class DriverArrived(val rideId: String, val driver: DriverInfo) : TripState
    data class OnTrip(val rideId: String, val driver: DriverInfo) : TripState
    data class Completed(val rideId: String, val fareMinor: Long?, val currency: String?) : TripState
    data class Cancelled(val rideId: String, val reason: String) : TripState
    data class NoDrivers(val rideId: String) : TripState
    data class Unknown(val rideId: String) : TripState      // status added after this version

    companion object {
        fun from(s: RideSnapshot): TripState = when {
            s.status == "searching" -> Searching(s.rideId)
            s.status == "driver_assigned" && s.driver != null ->
                DriverAssigned(s.rideId, s.driver, s.etaSeconds ?: 0)
            s.status == "driver_arrived" && s.driver != null -> DriverArrived(s.rideId, s.driver)
            s.status == "on_trip" && s.driver != null -> OnTrip(s.rideId, s.driver)
            s.status == "completed" || s.status == "paid" -> Completed(s.rideId, s.fareMinor, s.currency)
            s.status == "cancelled" -> Cancelled(s.rideId, s.cancelReason ?: "cancelled")
            s.status == "no_drivers" -> NoDrivers(s.rideId)
            else -> Unknown(s.rideId)                         // never crash on new statuses
        }
    }
}

/** Socket frames, FCM payloads and HTTP responses all go through [apply]. */
class RideReducer(private val dao: ActiveRideDao) {
    private val mutex = Mutex()          // check-then-write must be atomic across channels

    /** Returns true if the snapshot was newer and has been stored. */
    suspend fun apply(snapshot: RideSnapshot): Boolean = mutex.withLock {
        val current = dao.get()          // one-row table: the active ride
        val stale = current != null && if (current.rideId == snapshot.rideId) {
            snapshot.version <= current.version           // duplicate or out of order
        } else {
            snapshot.requestedAt <= current.requestedAt   // late news about an earlier ride
        }
        if (stale) return@withLock false
        dao.upsert(ActiveRideEntity.from(snapshot))
        true
    }
}
```

The UI never reads the reducer directly: `RideRepository` exposes `dao.observe().map { it?.let(TripState::from) ?: TripState.Idle }`, so the database is the single source of truth and a cold start shows the last state before any network call.

### Idempotent booking that survives timeouts, double taps and process death

```kotlin
sealed interface BookingError {
    data object QuoteExpired : BookingError
    data class Rejected(val code: String) : BookingError
}

class BookingException(val error: BookingError) : Exception(error.toString())

class RideBooker @Inject constructor(
    private val api: RidesApi,                       // Retrofit; adds the Idempotency-Key header
    private val pending: PendingRequestDao,          // Room
    private val reducer: RideReducer,
    @ApplicationScope private val appScope: CoroutineScope,
) {
    private val lock = Mutex()
    private var inFlight: Deferred<RideSnapshot?>? = null

    /** Safe to call twice: the second call awaits the first attempt. */
    suspend fun request(quote: Quote, productId: String, paymentMethodId: String): RideSnapshot {
        while (true) {                               // loops only if it joined a check that found nothing
            val ride = joinOrStart {
                // Settle an earlier unknown outcome first: never a second key beside it.
                resolveLeftover() ?: PendingRideRequest(
                    key = Uuid.random().toString(),
                    quoteId = quote.id, productId = productId,
                    paymentMethodId = paymentMethodId, quoteExpiresAt = quote.expiresAt,
                ).let { request ->
                    pending.insert(request)          // durable BEFORE the first network call
                    send(request)
                }
            }
            if (ride != null) return ride
        }
    }

    /** On launch and on every foreground: resolve a request from an earlier process or timeout. */
    suspend fun resolvePending(): RideSnapshot? = joinOrStart { resolveLeftover() }

    /** One attempt at a time, in the app scope: the caller may leave, the attempt continues. */
    private suspend fun joinOrStart(block: suspend () -> RideSnapshot?): RideSnapshot? = lock.withLock {
        inFlight?.takeIf { it.isActive } ?: appScope.async { block() }.also { inFlight = it }
    }.await()

    private suspend fun resolveLeftover(): RideSnapshot? {
        val request = pending.get() ?: return null
        api.activeRide()?.let { active ->            // the earlier attempt reached the server
            reducer.apply(active); pending.clear(); return active
        }
        // A wrong device clock does no harm: the server also rejects an expired quote.
        if (request.quoteExpiresAt <= Clock.System.now()) { pending.clear(); return null }
        return send(request)                         // same key: safe even if it already landed
    }

    private suspend fun send(request: PendingRideRequest): RideSnapshot {
        // elapsedRealtime counts deep sleep; TimeSource.Monotonic and nanoTime stop there on Android.
        val deadline = SystemClock.elapsedRealtime() + 45_000
        var attempt = 0
        while (true) {
            val result = runCatching { api.createRide(request.toBody(), idempotencyKey = request.key) }
            val ride = result.getOrNull()
            if (ride != null) { reducer.apply(ride); pending.clear(); return ride }
            when (val e = result.exceptionOrNull()) {
                is CancellationException -> throw e                   // never swallow cancellation
                is ActiveRideConflict -> { reducer.apply(e.ride); pending.clear(); return e.ride }
                is QuoteExpiredException -> { pending.clear(); throw BookingException(BookingError.QuoteExpired) }
                is RejectedException -> { pending.clear(); throw BookingException(BookingError.Rejected(e.code)) }
                else -> {                                             // IOException, timeout, 5xx
                    attempt++
                    val capMs = minOf(8_000L, 500L shl attempt.coerceAtMost(4))
                    delay(Random.nextLong(100L, capMs))              // full jitter
                    // Past the deadline the outcome is UNKNOWN: keep the pending row so
                    // resolvePending() can settle it. Checked after the delay, so a phone
                    // that slept for minutes does not send a stale request on waking.
                    if (SystemClock.elapsedRealtime() >= deadline) throw e!!
                }
            }
        }
    }
}
```

`appScope` is an injected `CoroutineScope(SupervisorJob() + Dispatchers.Default)` that lives as long as the process. The ViewModel calls `request` from `viewModelScope`; an exception that is not a `BookingException` means unknown, so it shows "Checking your request". If the user rotates or leaves, only the waiting is cancelled, not the attempt.

### Realtime connection as a shared, conflated flow

```kotlin
class RealtimeClient @Inject constructor(
    private val client: OkHttpClient,       // built with pingInterval(20, SECONDS)
    private val json: Json,
    @ApplicationScope scope: CoroutineScope,
) {
    private val frames: SharedFlow<Frame> = connectForever()
        .shareIn(scope, SharingStarted.WhileSubscribed(stopTimeoutMillis = 5_000), replay = 0)

    fun positions(rideId: String): Flow<DriverPosition> = frames
        .filterIsInstance<Frame.Position>()
        .map { it.position }
        .filter { it.rideId == rideId }
        .conflate()                          // latest wins if the collector is slow

    fun snapshots(): Flow<RideSnapshot> = frames.filterIsInstance<Frame.Snapshot>().map { it.ride }

    private fun connectForever(): Flow<Frame> = flow {
        var attempt = 0
        while (true) {
            try {
                emitAll(connectOnce().onEach { if (it is Frame.Connected) attempt = 0 })
                attempt++                    // the server closed the socket
            } catch (e: IOException) {
                attempt++
            }
            val capMs = minOf(30_000L, 1_000L shl attempt.coerceAtMost(5))
            delay(Random.nextLong(500L, capMs.coerceAtLeast(1_000L)))     // jittered backoff
        }
    }

    private fun connectOnce(): Flow<Frame> = callbackFlow {
        val socket = client.newWebSocket(
            Request.Builder().url("wss://rt.example.com/v1").build(),
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    trySend(Frame.Connected)          // the repository resubscribes with lastVersion
                }
                override fun onMessage(webSocket: WebSocket, text: String) {
                    runCatching { json.decodeFromString<Frame>(text) }.onSuccess { trySend(it) }
                }
                // onClosed comes only after both sides have closed, so answer the server here.
                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(1000, null)
                    close()
                }
                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    close(IOException("socket failed", t))            // includes missed pongs
                }
            },
        )
        awaitClose { socket.close(1000, null) }      // last collector gone for 5 s: close
    }.buffer(Channel.UNLIMITED)                     // trySend fails on a full buffer: never drop a snapshot
}
```

Only the position stream is conflated; snapshots are never dropped. On `Frame.Connected` the repository sends `subscribe` with its last applied version and also calls `GET /rides/active`, because a reconnect is exactly when a change may have been missed.

### Smooth marker movement in Compose

```kotlin
private val LatLngConverter = TwoWayConverter<LatLng, AnimationVector2D>(
    convertToVector = { AnimationVector2D(it.latitude.toFloat(), it.longitude.toFloat()) },
    convertFromVector = { LatLng(it.v1.toDouble(), it.v2.toDouble()) },
)
// Float resolves steps of about 1 to 2 m at these magnitudes, which is enough for a marker.

@Composable
fun DriverMarker(positions: Flow<DriverPosition>, icon: BitmapDescriptor) {
    // Keep the newest by seq, so a late fix neither moves the car nor cancels its animation.
    val newest = remember(positions) { positions.runningReduce { a, b -> if (b.seq > a.seq) b else a } }
    val latest by newest.collectAsStateWithLifecycle(initialValue = null)
    val fix = latest ?: return
    val animated = remember { Animatable(LatLng(fix.lat, fix.lng), LatLngConverter) }
    var heading by remember { mutableFloatStateOf(fix.heading) }
    var previous by remember { mutableStateOf<DriverPosition?>(null) }
    val rotation by animateFloatAsState(heading, label = "heading")

    LaunchedEffect(fix.seq) {
        val last = previous
        if (last != null && fix.seq <= last.seq) return@LaunchedEffect           // stale
        val target = LatLng(fix.lat, fix.lng)
        val gapMs = last?.let { fix.recordedAtMillis - it.recordedAtMillis } ?: Long.MAX_VALUE
        heading += shortestTurn(heading, fix.heading)
        previous = fix
        if (gapMs !in 1L..15_000L || distanceMeters(animated.value, target) > 500) {
            animated.snapTo(target)                                            // teleport
        } else {
            animated.animateTo(target, tween(gapMs.coerceIn(500L, 6_000L).toInt(), easing = LinearEasing))
        }
    }
    // Reading animated.value here recomposes only this small scope each frame.
    val markerState = rememberUpdatedMarkerState(position = animated.value)
    Marker(state = markerState, icon = icon, rotation = rotation, flat = true, anchor = Offset(0.5f, 0.5f))
}

/** 350 -> 10 is +20, not -340. */
fun shortestTurn(current: Float, target: Float): Float {
    var delta = (target - current) % 360f
    if (delta > 180f) delta -= 360f
    if (delta < -180f) delta += 360f
    return delta
}
```

A new fix restarts the `LaunchedEffect`, which cancels the running animation; `animateTo` starts from the current animated value, so the car never snaps back. `distanceMeters` is a haversine helper.

### Driver foreground service with adaptive location and a Room buffer

```kotlin
@AndroidEntryPoint
class OnlineService : LifecycleService() {
    @Inject lateinit var tracker: DriverLocationTracker   // FusedLocationProviderClient as Flow
    @Inject lateinit var samples: LocationSampleDao
    @Inject lateinit var uploader: SampleUploader
    @Inject lateinit var driverMode: DriverModeRepository // available, enRoute, onTrip (server-driven)

    private var job: Job? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        // Promote first and unconditionally, then decide what to do.
        ServiceCompat.startForeground(this, NOTIFICATION_ID, OnlineNotifications.online(this),
            ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
        when (intent?.action) {
            ACTION_GO_ONLINE -> goOnline()
            ACTION_GO_OFFLINE -> goOffline(startId)
            else -> goOffline(startId)   // null intent would mean a sticky restart; we never ask for one
        }
        return START_NOT_STICKY          // a background restart would have no while-in-use access
    }

    private fun goOnline() {
        if (job?.isActive == true) return
        job = lifecycleScope.launch {
            launch { uploader.run() }                          // drains Room, newest first on backlog
            driverMode.mode
                .map(::requestFor)                             // cadence table from remote config
                .distinctUntilChanged()
                .flatMapLatest { request ->                    // re-requests on mode change
                    tracker.updates(request)
                        // Permission revoked or a Play services error: warn the driver, do not crash.
                        .catch { OnlineNotifications.showLocationError(this@OnlineService) }
                }
                .collect { location ->
                    samples.insertAndTrim(LocationSampleEntity.from(location), keepNewest = 2_000)
                    uploader.signal()                          // conflated wake-up
                }
        }
    }

    private fun goOffline(startId: Int) {
        lifecycleScope.launch {
            job?.cancelAndJoin()
            withTimeoutOrNull(5_000) { uploader.flush() }      // best effort, then hand to WorkManager
            FlushSamplesWorker.enqueue(applicationContext)
            // Does nothing if the driver went online again during the flush. Stopping the
            // service also removes its foreground notification.
            stopSelf(startId)
        }
    }

    private fun requestFor(mode: DriverMode): LocationRequest = when (mode) {
        DriverMode.EnRoute, DriverMode.OnTrip ->
            LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 4_000)
                .setMinUpdateIntervalMillis(2_000)
                .setMinUpdateDistanceMeters(5f)
                .build()
        DriverMode.Available ->
            LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 10_000)
                .setMinUpdateDistanceMeters(15f)
                .setMaxUpdateDelayMillis(20_000)              // batched delivery while idle
                .build()
    }

    companion object {
        const val ACTION_GO_ONLINE = "online.GO_ONLINE"
        const val ACTION_GO_OFFLINE = "online.GO_OFFLINE"
        private const val NOTIFICATION_ID = 7
    }
}
```

```kotlin
class DriverLocationTracker @Inject constructor(private val client: FusedLocationProviderClient) {
    @SuppressLint("MissingPermission")       // checked by the screen before starting the service
    fun updates(request: LocationRequest): Flow<Location> = callbackFlow {
        val callback = object : LocationCallback() {
            override fun onLocationResult(result: LocationResult) {
                result.locations.forEach { trySend(it) }          // batched results hold several
            }
        }
        client.requestLocationUpdates(request, callback, Looper.getMainLooper())
            .addOnFailureListener { close(it) }
        awaitClose { client.removeLocationUpdates(callback) }
    }.buffer(capacity = 64)                  // keep every sample; Room inserts are fast
}
```

The manifest declares the service with `android:foregroundServiceType="location"` and `exported="false"`, plus `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION`, both location permissions and `POST_NOTIFICATIONS`.

### Rider trip notification from FCM, promoted on Android 16+

```kotlin
@AndroidEntryPoint
class RideMessagingService : FirebaseMessagingService() {
    @Inject lateinit var reducer: RideReducer
    @Inject lateinit var rides: RideRepository
    @Inject lateinit var notifier: TripNotifier
    @Inject lateinit var tokens: PushTokenRepository

    override fun onNewToken(token: String) = tokens.registerAsync(token)   // enqueues a worker

    // Called on a background thread with a short budget: local work only, no network.
    override fun onMessageReceived(message: RemoteMessage) {
        val snapshot = message.data.toRideSnapshot() ?: return             // FCM values are strings
        runBlocking {
            reducer.apply(snapshot)
            // Render the stored ride even if this version came over the socket first.
            rides.activeSnapshot()?.let { notifier.show(TripState.from(it), it) }
        }
    }
}

fun tripNotification(context: Context, title: String, s: RideSnapshot): Notification =
    if (Build.VERSION.SDK_INT >= 36) {
        Notification.Builder(context, CHANNEL_TRIP)
            .setSmallIcon(R.drawable.ic_car)
            .setContentTitle(title)
            .setOngoing(true)
            .setOnlyAlertOnce(true)                            // updates do not buzz again
            .setStyle(journeyProgressStyle(s))                 // segments, pickup point, car icon
            .setShortCriticalText(s.etaSeconds?.let { "${(it + 59) / 60} min" })
            .setContentIntent(openTrip(context, s.rideId))
            .addExtras(Bundle().apply { putBoolean(Notification.EXTRA_REQUEST_PROMOTED_ONGOING, true) })
            .build()
    } else {
        NotificationCompat.Builder(context, CHANNEL_TRIP)
            .setSmallIcon(R.drawable.ic_car)
            .setContentTitle(title)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openTrip(context, s.rideId))
            .build()
    }
```

`TripNotifier.show` posts this with one fixed ID so each message updates the notification in place. Promotion is a request, not a guarantee; the notification is valid either way.

## Pitfalls and interview traps

> [!TRAP]
> **"The rider app keeps a socket open in the background."** Once the rider leaves the app, the process is cached and frozen, and nothing guarantees it keeps running. Background status comes from FCM data messages that update an ongoing notification (a Live Update on Android 16+); on return the app fetches the active ride and reconnects.

> [!TRAP]
> **"Start the driver's location service on boot with `START_STICKY` so it never stops."** A service started from `BOOT_COMPLETED` or restarted sticky from the background has no while-in-use capability, so it gets no location without `ACCESS_BACKGROUND_LOCATION` and a Play declaration. Start from the Go Online tap, return `START_NOT_STICKY`, and let the server detect missed heartbeats and invite the driver back.

> [!TRAP]
> **Treating a booking timeout as a failure.** The server may have created the ride. Show "Checking your request", read the active ride, and resend only with the same idempotency key. And do not move booking into WorkManager: a deferred ride request is worse than a clear failure.

> [!TRAP]
> **Holding a partial wake lock for the shift "to be safe".** The fused provider does not need it, and Play's excessive wake lock metric (over 2 hours of non-exempt wake locks in 24 hours, bad when 5 percent of sessions exceed it) can cost the app visibility and add a battery warning to its listing.

> [!WARNING]
> **High-priority FCM that shows nothing.** Sending high-priority data messages that do not result in a visible notification (silent ETA ticks, analytics pings) gets the app's messages deprioritised, and then the "driver arrived" message arrives late. Use normal priority for silent updates and keep high priority for messages that change a visible notification.

## Interview questions

### Q1. How does the rider see the car move smoothly when updates arrive every few seconds?

The trip screen collects positions from a WebSocket only while it is visible. The gateway sends the newest position per ride every 2 to 3 seconds and the client conflates the flow, so a busy main thread drops stale fixes instead of replaying them. Each new fix is animated from the displayed position with an `Animatable<LatLng>` over roughly the time between the two fixes' timestamps, clamped to 0.5 to 6 seconds, with linear easing and shortest-arc rotation. Out-of-order fixes are dropped by sequence number, large gaps teleport, and a late update gets at most one interval of dead reckoning. The animated value is read only inside the marker composable, so each frame recomposes the marker, not the screen.

### Q2. WebSocket, polling or FCM for driver positions?

WebSocket in the foreground: sub-second latency, one connection, tiny frames, and the gateway can apply latest-wins throttling. Polling is the fallback when the socket keeps failing behind a hostile network. FCM is not a telemetry channel: it is best effort, collapses and delays messages, and high-priority messages that show nothing get deprioritised. In the background the rider sees status and ETA through the notification, not the car's position.

### Q3. Walk me through the trip state machine on the client.

The server owns it: searching, driver assigned, arrived, on trip, completed, paid, plus cancelled and no drivers. The only local state is requesting, between the tap and the first answer. Every snapshot from HTTP, the socket or FCM carries a per-ride version, and one reducer stores it in Room only if the version is higher (or the ride is a later one), under a `Mutex` because the same snapshot can arrive on two channels at once. The UI observes Room, so a cold start shows the last state immediately. The Kotlin model is a sealed interface so each state carries only valid data, with an `Unknown` state for statuses added after this version shipped.

### Q4. How do you guarantee one tap creates exactly one ride?

The tap creates a client request ID, persists it in Room before sending, and uses it as the idempotency key on every attempt. Retries use backoff with full jitter and the same key, and a second tap awaits the same in-flight `Deferred`. The server returns the original ride for a repeated key and enforces one active ride per rider. If the retry window ends without an answer, the outcome is unknown, so the app reads the active ride before doing anything else, and on the next launch a leftover pending row is resolved the same way. The attempt runs in an application scope so leaving the screen does not cancel it, and never in WorkManager, because a deferred booking is dangerous.

### Q5. What runs when the rider app goes to the background, and how does the notification stay current?

Almost nothing runs. The socket closes five seconds after the last collector stops, and an in-flight cancel or tip finishes in the application scope. The server sends high-priority FCM data messages for state changes, with a collapse key per ride and a short TTL. `onMessageReceived` runs the payload through the same reducer and rebuilds the ongoing notification with the same ID; on Android 16+ it is a `ProgressStyle` notification that requests promotion to a Live Update. The countdown is local with a chronometer, so the server only pushes when the estimate changes. When the rider returns, the app fetches the active ride and resubscribes with its last version.

> [!SENIOR]
> Mention the edge cases: a force-stopped app receives no FCM until opened, `POST_NOTIFICATIONS` may be denied on Android 13+, and users can turn off promotion, so the server needs an SMS fallback for the moments that matter.

### Q6. How does the driver app keep reporting location with the screen off?

A foreground service of type `location`, started from the Go Online tap while the app is visible. That start gives it while-in-use location capability, so it keeps receiving fused location updates in the background without `ACCESS_BACKGROUND_LOCATION`. The manifest declares the type and the `FOREGROUND_SERVICE_LOCATION` permission, fine location is granted before `startForeground`, and the service promotes itself immediately. Location arrives as a `callbackFlow` collected in the service's `lifecycleScope`; each sample goes into a Room ring buffer and an uploader drains it. The process stays at foreground-service importance, which keeps network and location working through Doze.

### Q7. Why `START_NOT_STICKY` for the driver service?

Because a sticky restart happens from the background and the restarted service has no while-in-use capability, so it receives no location unless the app holds background location permission. The driver would look online to dispatch while reporting nothing. With `START_NOT_STICKY` the process death is visible: the server sees missed heartbeats, marks the driver offline and sends a notification inviting them back. Reopening the app is a visible start, so the new service has full access.

### Q8. Which Android background mechanisms can still stop a driver going offline, and how do you find out?

OEM battery managers that kill apps even with a foreground service, the user's "Restricted" battery setting, Battery Saver's location mode with the screen off, Android 17's per-device memory limits for a leaking shift, and plain process death under memory pressure. Doze and standby buckets matter less because a process with a running FGS keeps network and location. To find out, record `getHistoricalProcessExitReasons` on the next launch, check `isBackgroundRestricted()` and `getLocationPowerSaveMode()` at Go Online, and alert on server-side heartbeat gaps by device model and OS version. Then add targeted onboarding for the OEMs that need it, instead of asking everyone to disable battery optimisation.

### Q9. How do you balance location accuracy against battery for drivers?

The request depends on the driver's mode. On a trip or en route: high accuracy every 4 seconds with a 5 m minimum distance and immediate delivery, because the rider is watching. Online without a trip: longer intervals, a larger minimum distance and `setMaxUpdateDelayMillis` so the provider batches fixes and the device sleeps between deliveries; balanced power accuracy when stationary. Low battery or a severe thermal status doubles intervals. Uploads are batched to reduce radio wake-ups, and the app holds no wake lock of its own. Every threshold is remote config, tuned against battery drain per online hour.

### Q10. How do offers reach a driver who is in a navigation app?

The location service keeps the process alive, so the socket usually still delivers the offer, but the UI is not visible. The server therefore also sends a high-priority FCM data message, and the app posts a heads-up notification on a high-importance channel with Accept and Decline actions and a timeout matching the deadline; the offer ID de-duplicates the two channels. Accept goes to a non-exported receiver that calls the idempotent accept API, not an activity trampoline, which Android 12+ blocks. Full-screen intents are not available, because since Android 14 Play grants them by default only to calling and alarm apps. The countdown uses a server clock offset on `elapsedRealtime`, and the server applies first valid accept wins.

### Q11. Why not upload driver samples with WorkManager?

WorkManager is for deferrable, guaranteed work, and live reporting is neither deferrable nor optional to deliver quickly. Jobs are subject to Doze windows and standby quotas, and since Android 16 jobs running alongside a foreground service count against the runtime quota, so a sync worker next to the location service can be stopped. The uploader runs as a coroutine inside the service. WorkManager does have a role: when the driver goes offline with samples still buffered, a one-time worker with a network constraint flushes them later.

### Q12. How do you hand off payment, and what breaks on low-end Android phones?

Rides are a physical service, so Play Billing does not apply: a provider handles Google Pay, tokenised cards and cash. The token travels inside the idempotent booking request; the server holds at request and captures at completion. 3-D Secure runs in the provider SDK, often in the bank's app, and a 2 GB phone may kill the rider's process meanwhile, so the booking lives in Room, inputs in `SavedStateHandle`, and the result returns through an App Link to a screen that reads server state.

### Q13. What changes in markets with slow, unreliable networks and cheap devices?

Fewer and smaller round trips (compact payloads, one bootstrap call, one shared `OkHttpClient`, maybe Cronet for QUIC), short timeouts with retries for idempotent calls and the unknown state for booking, `NET_CAPABILITY_VALIDATED` plus a health check for the offline banner, cached config so the app opens offline, respect for Data Saver, a `LocationManager` fallback without Play services, and a small app with lazy SDK initialisation, measured on the cheapest supported phone.

### Q14. What would you monitor for these two apps?

Riders: the booking funnel and outcomes (how often unknown resolved to an existing ride), position freshness (display time minus the driver's recorded time, both converted to server time), socket reconnects and FCM delivery latency by market. Drivers: online gaps and `ApplicationExitInfo` reasons by device model, FGS start failures, battery drain per online hour and Play vitals for wake locks, crashes and ANRs. All by version and market, with kill switches for polling, position rate and animations.

## Problem solving

### Problem 1: Accept or reject an incoming position

Write a pure function that decides what the marker should do with a new fix: ignore it, animate to it over some duration, or teleport. Inputs: the last accepted fix (or none), the new fix, and the currently displayed position. Rules: drop duplicates and out-of-order fixes by sequence; teleport if there is no previous fix, the time gap exceeds 15 s or the jump exceeds 500 m; otherwise animate over the time gap clamped to 0.5 to 6 s.

#### Solution

```kotlin
sealed interface MarkerMove {
    data object Ignore : MarkerMove
    data class Teleport(val to: LatLng) : MarkerMove
    data class Animate(val to: LatLng, val durationMs: Long) : MarkerMove
}

fun decideMove(last: DriverPosition?, next: DriverPosition, displayed: LatLng): MarkerMove {
    val target = LatLng(next.lat, next.lng)
    if (last == null) return MarkerMove.Teleport(target)
    if (next.seq <= last.seq) return MarkerMove.Ignore              // duplicate or reordered
    val gapMs = next.recordedAtMillis - last.recordedAtMillis
    if (gapMs <= 0 || gapMs > 15_000) return MarkerMove.Teleport(target) // bad clock or real gap
    if (distanceMeters(displayed, target) > 500) return MarkerMove.Teleport(target)
    return MarkerMove.Animate(target, gapMs.coerceIn(500L, 6_000L))
}
```

Ordering uses the sequence, not timestamps, because the driver's clock can jump; a non-positive gap with a higher sequence means the clock went backwards, so the fix teleports instead of being dropped. The function is O(1) and pure, so every rule gets a JVM test and the composable only executes the decision.

### Problem 2: An offer countdown that ignores the device clock

The server sends `expiresAt` in its own time. Drivers sometimes set their phone clock wrong, and it can change during the countdown. Show the remaining seconds correctly.

#### Solution

```kotlin
class ServerClock(private val elapsed: () -> Long = SystemClock::elapsedRealtime) {
    private var offsetMs: Long? = null    // serverTime - elapsedRealtime at sync

    /** Call with the server's timestamp from a response or a pong, and the request's RTT. */
    fun sync(serverTimeMs: Long, roundTripMs: Long) {
        offsetMs = serverTimeMs + roundTripMs / 2 - elapsed()
    }

    fun nowMs(): Long? = offsetMs?.let { it + elapsed() }
}

fun remainingSeconds(expiresAtServerMs: Long, clock: ServerClock): Int? =
    clock.nowMs()?.let { ((expiresAtServerMs - it).coerceAtLeast(0) / 1_000).toInt() }
```

`elapsedRealtime` is monotonic since boot and ignores user clock changes, so the offset stays valid; half the round trip approximates one-way latency, and each pong resyncs. Without a sync yet, count the offer's relative TTL from receipt. The server stays authoritative: a late accept gets "offer expired".

## Recap

- The server owns ride state, price and matching; both apps apply versioned snapshots through one reducer stored in Room and send intents.
- Booking: idempotency key persisted before sending, jittered retries, one active ride per rider, an explicit unknown outcome, application scope rather than WorkManager.
- Positions are latest-wins at every hop; animate with `Animatable<LatLng>` in the marker composable on one long-lived map.
- Rider background: FCM data messages with collapse key and TTL update an ongoing notification, a `ProgressStyle` Live Update on Android 16+; no rider foreground service.
- Driver: `location` FGS started from Go Online for while-in-use access, `START_NOT_STICKY`, server heartbeats and an invitation back after process death.
- Know Doze, buckets, Android 16 job quotas, battery saver, OEM killers, Android 17 memory limits and the wake lock metric.
- Adaptive cadence with batching while idle, a Room ring buffer, newest sample first after a gap, no wake locks.
- Offers: socket plus FCM heads-up, receiver actions instead of trampolines, server clock offset, first valid accept wins.
- Measure exit reasons, heartbeat gaps and FCM latency by device model.
