---
title: "Design a Ride-Hailing App with Live Tracking in React Native"
summary: The rider and driver apps in React Native end to end, with a clear line between what stays in JavaScript and what must be native, smooth driver markers without frame-rate work on the JS thread, background location as a native pipeline, a latest-wins socket stream, a versioned trip state machine, idempotent booking on poor networks, Live Activities and Android Live Updates, and OTA rules for an app people are riding in.
level: senior
tags: [system-design, ride-hailing, maps, location, websocket, background, turbomodules, fabric, state-machine, ota, react-native]
checked: 2026-12-23
---

## Overview

> "Design a ride-hailing product in React Native. A rider sets pickup and destination, sees prices, requests a ride, watches the driver approach on a map, rides and pays. Riders should see trip status while the app is in the background. Drivers go online for a whole shift and must keep reporting location while they use another navigation app. The service runs in many markets, including ones with slow networks and low-end Android phones. Tell me what you would build in JavaScript and what you would build natively."

The last sentence is the real question. Any competent candidate can draw a ride service, a realtime gateway and a map. What a React Native interviewer is listening for is whether you know **where the JavaScript runtime stops being the right tool**: work that must run when JavaScript is not running (background location, process restarts, pushes), work that runs at frame rate or sensor rate (marker animation, GPS sampling), and work that is tied to OS lifecycle rules JavaScript learns about too late (Android foreground service start restrictions, iOS background sessions).

The organising idea for the whole answer:

- **The server owns ride state, matching and price.** Both apps render versioned snapshots and send intents.
- **JavaScript owns product logic and screens**: booking flow, trip state reducer, quotes, payments orchestration, support, history. This is the code you want to share between rider and driver, iterate on weekly and hot-fix over the air.
- **Native owns anything continuous or lifecycle-critical**: the driver location pipeline, marker interpolation on the map, the Live Activity and the Android Live Update notification, and push handling that must work with the JavaScript runtime cold.
- **JavaScript is a consumer of native streams, never their engine.** If JavaScript crashes, reloads for an OTA update, or is not started because the system relaunched the process in the background, location still flows and the Lock Screen still updates.

> [!NOTE]
> **Coming from Flutter or iOS:** this is the same line you draw in Flutter when you keep background location in a platform plugin rather than in a Dart isolate that may not be alive, or on iOS when the widget extension renders the Live Activity while your app is suspended. React Native makes the line sharper because the JavaScript runtime is heavier to start than a Dart isolate and lives on one thread shared with all your React work.

## Clarifying questions and requirements

### Questions that change the design

| Question | Why it matters | Assumption for this answer |
| --- | --- | --- |
| One app for rider and driver, or two? | Bundle size, permissions, store review, release cadence | Two apps from one monorepo sharing domain, realtime and UI packages |
| Expo with Continuous Native Generation, or a bare project? | How native modules and extensions are added | Expo development builds with config plugins plus local native modules; bare is fine too |
| Is there a native team, or is this greenfield React Native? | Whether native modules are realistic to own | A small native group owns location, map and Live Activity modules |
| OTA updates allowed by the business? | Hot-fix path, runtime versioning | Yes, with strict rules about when updates apply |
| Map provider? | Licence cost, SDK size, offline tiles, styling | Google Maps on Android, Apple Maps or Google on iOS, chosen per market behind one component |
| Share of low-end Android devices? | Memory budget, animation tier, APK size | Large in emerging markets: 2 to 3 GB RAM devices are common |
| Lock Screen status required? | Native widget extension, Android Live Updates | Yes on both platforms |
| Payment methods? | Native payment sheets, cash flows | Cards and wallets through a provider SDK, cash in some markets |

### Functional requirements

Rider:

1. Pickup from current location or a dragged pin; destination search with recent and saved places.
2. Ride options with price, pickup ETA and quote expiry; choose payment method.
3. Request, search, cancel; see the assigned driver, car, plate and live position with ETA.
4. During the trip: live position, route, share trip, safety button.
5. Pay, tip, rate; receipt.
6. In the background: Live Activity on iOS, ongoing Live Update notification on Android, alert notifications for key moments.

Driver:

1. Go online and offline; keep reporting location for a whole shift, including while another navigation app is in front.
2. Receive offers with a deadline, accept or decline.
3. Navigate to pickup, start trip, end trip, collect cash where relevant.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Booking correctness | Never two rides for one tap, never a ride the rider did not ask for |
| Driver position freshness | Under 5 s behind real time on the rider's map |
| Smoothness | Marker moves continuously at display refresh even when the JS thread is busy |
| JS thread health | No JS task over 50 ms during tracking; marker motion does not depend on JS frames |
| Cold start to map | Under 2.5 s on a low-end Android device; an active trip visible from cache before network |
| Driver battery | Roughly 5 percent or less per online hour on a mid-range phone, excluding screen |
| Background reliability | Driver location gaps over 60 s in under 1 percent of online minutes |
| Stability | Crash-free sessions 99.9 percent; Android user-perceived ANR rate well under Play's 0.47 percent bad-behaviour threshold |
| App size | Download size small enough for prepaid data users; per-ABI delivery through Android App Bundles |

### Back-of-envelope numbers

- **Driver fixes**: one every 3 to 5 s while en route or on trip. A compact JSON fix is about 100 bytes; a 10-hour shift at one fix per 4 s is about 9,000 fixes, under 1 MB before compression. Bandwidth is irrelevant. Battery, wake-ups and survival in the background are what matter.
- **Rider tracking session**: 10 minutes waiting plus 20 minutes riding at one position frame every 2 to 3 s is around 700 frames. Parsing a 100-byte JSON frame in Hermes costs microseconds. The cost that hurts is **what you do after parsing**: re-rendering a screen, or driving an animation from JavaScript.
- **Animation work**: smooth movement needs a new marker position every frame, which is 60 to 120 updates per second. If those come from JavaScript, every frame needs a JS-to-native round trip plus a commit, and any JS task over 16 ms produces a visible stutter. If the native side interpolates, JavaScript sends **one target per fix**, about 0.3 updates per second.
- **Booking request**: under 1 KB, but on a 3G-class link with 400 ms RTT and some loss, TLS plus the request can take several seconds and sometimes time out after the server committed. Idempotency is mandatory.
- **Server fan-out** (backend, but it shapes the contract): hundreds of thousands of active rides at one position every 4 s is tens of thousands of messages per second. The gateway forwards only the newest position per ride.

### Out of scope

Dispatch and matching algorithms, pricing models, routing engines, fraud models, driver onboarding and documents. They appear as backend boxes; I define only what the apps need from them.

## High-level architecture

```mermaid
flowchart TD
  subgraph JS["JavaScript: React screens and domain"]
    SCR["Screens and sheets"] --> TS["Trip store: versioned reducer"]
    SCR --> SQ["Server cache: quotes, places, history"]
    SCR --> BK["Booking service: idempotent request"]
    TS --> RTJ["Realtime client"]
    BK --> KV["Persisted pending request"]
  end
  subgraph NATIVE["Native modules and components"]
    MAP["Tracking map component: native interpolation"]
    LOC["Driver location module: service and buffer"]
    LIVE["Live Activity and Live Update module"]
    PUSHN["Push handling: notification service"]
    PAY["Payment provider SDK"]
  end
  subgraph BACKEND["Backend"]
    GW["API gateway"] --> RS["Ride service: state machine"]
    GW --> QS["Quotes"]
    GW --> PL["Places proxy"]
    RS --> RTG["Realtime gateway"]
    LI["Location ingest"] --> RTG
    RS --> PS["Push service"]
  end
  SCR --> MAP
  TS --> MAP
  TS --> LIVE
  RTJ --> RTG
  BK --> GW
  SQ --> GW
  LOC --> LI
  PS --> PUSHN
  PUSHN --> LIVE
```

What to say while drawing:

- **Ride service** owns the trip state machine and a monotonically increasing `version` per ride. Clients send intents and receive snapshots.
- **Realtime gateway** fans out snapshots and the latest driver position per ride to foregrounded apps over one WebSocket.
- **Push service** sends APNs and FCM messages: alerts for key moments, Live Activity updates on iOS, and data messages on Android that a native service turns into the ongoing notification.
- **The JavaScript layer** never animates the marker and never samples GPS. It hands the map a target position and hands the location module a configuration.
- **The native layer** is small, owned, tested separately, and exposes typed TurboModule and Fabric component specs so JavaScript gets a typed contract.

### The JavaScript and native split

This table is the centrepiece of a React Native answer. Draw it or say it explicitly.

| Concern | Where | Why |
| --- | --- | --- |
| Screens, booking flow, trip reducer, quotes, payments orchestration, chat, history | JavaScript | Product logic that changes weekly, shared by both apps, OTA-fixable |
| Realtime socket for the rider | JavaScript (built-in `WebSocket`) | Frames are small and infrequent; the socket itself is already native under the hood |
| Marker interpolation and camera fitting | Native, inside a Fabric map component | Runs every frame; must not depend on the JS thread |
| Map rendering | Native SDK behind a component | It is native in every option anyway |
| Driver location sampling, buffering, upload | Native module with a foreground service on Android and a background activity session on iOS | Must work when JavaScript is not running, survive process restarts, and start within OS lifecycle rules |
| Live Activity UI and Android Live Update notification | Native (widget extension, notification builder) | Rendered by the system while the app is suspended or dead |
| Handling a push that updates status in the background | Native notification service | Starting a JavaScript runtime per push is slow and unreliable on low-end Android |
| Payment card entry and 3-D Secure | Provider's native SDK through its React Native bindings | PCI scope, bank redirects, native sheets |
| Secure token storage | Keychain and Keystore through a library | Never in plain key-value storage |

The rule I use: **put it in native if it must run without the JavaScript runtime, runs at frame or sensor rate, or must react to an OS lifecycle event before JavaScript could.** Everything else stays in JavaScript so it can be shared, tested in Jest and shipped over the air.

> [!SENIOR]
> Say the cost of the native side out loud. Every native module is code in two languages, a Codegen spec, a test suite per platform, an upgrade burden on every React Native minor, and something OTA cannot fix. So the native surface should be **narrow and stable**: a location module with `start`, `stop`, `configure` and a batch event; a map component with a handful of props. Product behaviour (when to go online, what cadence a mode uses) is decided in JavaScript and passed down as configuration, so most changes still ship over the air.

### Library choices and why

| Need | Options | Choice for this design |
| --- | --- | --- |
| Map | `react-native-maps` (Fabric supported in current versions), `@rnmapbox/maps`, `expo-maps` (Apple Maps on iOS, Google Maps on Android), or a custom Fabric component over the Google Maps SDK and MapKit | Start with `react-native-maps`; for the tracking screen, a thin custom Fabric component (or a fork) that owns marker interpolation natively |
| Driver background location | `expo-location` with `expo-task-manager`, `react-native-background-geolocation` (mature, commercial licence for Android release builds), or a custom TurboModule | Custom TurboModule at this scale; the commercial library is a strong choice for a smaller team |
| Rider foreground location | `expo-location` | A few fixes for pickup, foreground only |
| Realtime | Built-in `WebSocket`, `socket.io-client`, or a native socket module | Built-in `WebSocket` with our own protocol, reconnect and heartbeat |
| Server state | TanStack Query | Quotes, places, history, receipts: caching, retries, refetch on focus and reconnect |
| Trip state | Zustand vanilla store with a versioned reducer | Small, testable outside React, readable from non-React code such as push handlers |
| Booking flow | A reducer or XState machine | Explicit local states: idle, requesting, unknown, failed |
| Persistence | MMKV for the pending request and trip cache, SQLite for history if needed | Synchronous writes before the network call |
| Navigation | React Navigation 7 or Expo Router (built on it) | A single persistent map under a sheet navigator, explained below |
| Sheets and gestures | `@gorhom/bottom-sheet` or native sheets, Reanimated 4, Gesture Handler | Gesture-driven sheets animate on the UI thread |
| Push | `@react-native-firebase/messaging` or `expo-notifications` for JavaScript-visible pushes, plus native services for silent status updates | Two paths on purpose |
| Live Activity | A small native module plus a widget extension target added by a config plugin; `expo-widgets` (still young) or `expo-live-activity` for teams that want less native code | Own module: the trip activity is business-critical |
| Payments | Provider SDK, for example `@stripe/stripe-react-native` | Native sheets, 3-D Secure handled by the SDK |
| OTA | EAS Update or a self-hosted alternative | Runtime version by fingerprint, explicit apply policy |

> [!TIP]
> When asked "why not just use library X", answer with the failure mode. For example: `expo-location` background tasks run your **JavaScript** for each batch, which means the system must start a JS runtime in the background on Android after a process death. That is fine for a fitness app that tolerates gaps; for a driver whose earnings depend on dispatch seeing them, you want sampling, buffering and upload to work with no JavaScript at all.

### Package layout

| Package | Contents | Used by |
| --- | --- | --- |
| `@ride/domain` | Types, versioned reducer, state machine, fare formatting, pure TypeScript | Rider, driver, backend tests, web |
| `@ride/realtime` | WebSocket client, protocol, heartbeat, backoff, latest-wins channels | Rider, driver |
| `@ride/booking` | Idempotent requester, pending store, quote handling | Rider |
| `@ride/tracking-map` | Fabric component spec, native iOS and Android code, JS wrapper | Rider, driver |
| `@ride/native-location` | TurboModule spec, Kotlin service, Swift session, JS hooks | Driver |
| `@ride/live-status` | Live Activity module and widget extension, Android Live Update builder | Rider |
| `@ride/ui` | Design system, sheets, buttons, typography | Both |

Lint rules (for example ESLint import boundaries) stop screens from importing native packages directly; they go through hooks in the feature packages, which also gives one place to mock in tests.

## How it works under the hood

### Data model

```typescript
// @ride/domain: shared by both apps and by contract tests against the backend.

export type RideStatus =
  | 'searching'
  | 'driver_assigned'
  | 'driver_arrived'
  | 'on_trip'
  | 'completed'
  | 'paid'
  | 'cancelled'
  | 'no_drivers';

export interface RideSnapshot {
  rideId: string;
  version: number; // monotonically increasing per ride, assigned by the server
  status: RideStatus | (string & {}); // tolerate statuses added after this build
  driver?: { name: string; plate: string; vehicle: string; photoUrl?: string };
  pickup: LatLng;
  dropoff: LatLng;
  etaSeconds?: number;
  fare?: { amountMinor: number; currency: string; final: boolean };
  cancelReason?: string;
}

export interface DriverPosition {
  rideId: string;
  seq: number; // per-driver sequence for dropping duplicates and reordering
  lat: number;
  lng: number;
  heading: number; // degrees, 0 to 360
  speed: number; // metres per second
  accuracy: number; // metres
  recordedAt: number; // epoch ms on the driver's device, corrected by server offset
}

export interface LatLng {
  lat: number;
  lng: number;
}
```

| Model | Lives where | Notes |
| --- | --- | --- |
| `Quote` | Server cache (TanStack Query) | `quoteId`, options, `expiresAt`; refetched when stale |
| `PendingRideRequest` | MMKV, written before the first network call | `clientRequestId`, `quoteId`, `paymentMethodId`, `createdAt` |
| `RideSnapshot` | Trip store, persisted to MMKV | Full state, applied only if `version` is newer |
| `DriverPosition` | **Not in React state.** Latest value goes to the native map component | Latest wins, never replayed |
| Live Activity content | Native, mirrored from the trip store | Small: status, ETA, driver first name, plate |

### API contract

| Purpose | Call | Notes |
| --- | --- | --- |
| Place search | `GET /places/autocomplete?q=&session=` | Debounced about 300 ms, aborted when the query changes |
| Quote | `POST /quotes {pickup, dropoff}` | Options and `expiresAt` |
| Request | `POST /rides` with `Idempotency-Key` | Conflict returns the existing active ride |
| Active ride | `GET /rides/active` | On launch, on foreground, after reconnect, after an unknown booking outcome |
| Cancel | `POST /rides/{id}/cancel` with its own idempotency key | Server validates the transition |
| Live status token | `PUT /rides/{id}/live-status {platform, token}` | Live Activity push token on iOS |
| Realtime | `wss://rt.example.com/v2` then `{"type":"subscribe","rideId":"r_1","lastVersion":7}` | Frames: `ride_snapshot`, `driver_position`, `pong` |
| Driver locations | `POST /driver/locations` batch, or over the driver socket | Batches of up to a few hundred fixes |
| Offer response | `POST /offers/{id}/accept` with idempotency key | First valid accept wins on the server |

Every request carries a capability header with the **binary version and the OTA update ID**, for example `X-Client: rider-android/7.42.0 (update 3f9c...)`. The server uses it to avoid sending statuses or fields that the running JavaScript cannot handle, and observability uses it to attribute errors to the exact JavaScript bundle, not only the store version.

### The trip state machine

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> requesting: tap request
  requesting --> searching: server ack
  requesting --> unknown: timeout after send
  unknown --> searching: active ride found
  unknown --> requesting: none, same key
  requesting --> idle: definite failure
  searching --> driver_assigned
  searching --> no_drivers
  searching --> cancelled
  driver_assigned --> driver_arrived
  driver_assigned --> cancelled
  driver_arrived --> on_trip
  driver_arrived --> cancelled
  on_trip --> completed
  completed --> paid
```

Rules:

- **`requesting` and `unknown` are the only local states.** They belong to the booking flow. Everything from `searching` onwards is a server snapshot.
- **One reducer, many channels.** HTTP responses, socket snapshots and push payloads all go through `applySnapshot`, which accepts a snapshot only if its `version` is higher than what the store holds for that ride. Duplicates and reordering become harmless.
- **Intents, not writes.** Cancel is a request. The server may answer with a snapshot showing the trip already started, and the client renders that.
- **Exhaustive handling in TypeScript.** A discriminated union with a `never` check in the switch makes the compiler flag every screen that does not handle a new status. Because the status type also accepts unknown strings, an older bundle shows "Updating your trip" for a status it does not know and keeps polling `GET /rides/active`.
- **Navigation derives from state.** The root layout picks the screen from the trip status. A socket message never calls `navigation.navigate`; it updates the store, and the layout re-renders. This removes a whole class of bugs where two events race to navigate, and it makes cold start, deep links from notifications and OTA reloads land in the right place for free.

> [!TRAP]
> **Navigating imperatively from socket events.** "When I receive `driver_assigned`, I navigate to the tracking screen" breaks as soon as the same event arrives twice, arrives before the request screen finished mounting, or arrives while the app is cold-starting from a notification. Derive the current screen from the trip state, the way you would gate routes on auth state.

### State layers

| Layer | Example | Tool | Why |
| --- | --- | --- | --- |
| Server cache | Quotes, places, history, receipts | TanStack Query | Staleness, retries, refetch on focus and reconnect, request deduplication |
| Trip state | Current `RideSnapshot` per ride | Zustand vanilla store with a reducer, persisted to MMKV | Readable from push handlers, socket code and tests without React |
| Booking flow | `idle`, `requesting`, `unknown`, `failed` | Reducer or XState | Explicit transitions for the riskiest flow |
| High-frequency data | Driver position | Native map component props, never React state of a big screen | A 1 Hz update should touch one native view, not re-render the screen |
| Gesture and animation | Sheet position | Reanimated shared values on the UI thread | Never round-trips through JavaScript |
| Ephemeral UI | Search text, selected option | `useState` | Local |

Components subscribe to the trip store with **narrow selectors** (`useTrip((s) => s.ride?.etaSeconds)`), so an ETA change re-renders the ETA label, not the sheet, the map wrapper and the payment row.

### Booking reliability: idempotency on poor networks

The sequence that must never produce two rides:

1. The rider taps Request. The booking service creates a `clientRequestId`, writes the pending request **synchronously** to MMKV, and only then calls `fetch`. MMKV writes are synchronous and cheap, which matters: an async write that has not finished when the process dies leaves no record.
2. The request goes out with `Idempotency-Key: clientRequestId`. React Native's `fetch` has **no default timeout**, so each attempt gets one through an `AbortController`. On a timeout, network error, 429 or 5xx, it retries with exponential backoff and full jitter, the same key, inside an overall budget of about 45 s. A second tap joins the in-flight promise instead of starting another.
3. The server stores the key with the created ride and returns the same ride for a repeat. It also enforces **one active ride per rider**: a different key while a ride is active returns a conflict carrying the existing ride, which the client adopts.
4. If the budget runs out with no answer, the outcome is **unknown**, not failed. The flow shows "Checking your request" and calls `GET /rides/active`.
5. On every cold start (including after an OTA reload or a crash), the app reads the pending record before rendering the home screen, checks the active ride, and resends with the same key only if there is none. The server decides whether the quote has expired, not the phone's clock.
6. Quote expiry is a specific error code; the client re-quotes and shows the new price.

> [!SENIOR]
> The senior distinction is **failed versus unknown**. A timeout after the request left the device means the server may have created the ride. "Request failed, try again" is how riders get two cars. React Native adds a second edge: a JavaScript reload (OTA update applied, a crash, a developer menu reload in QA) wipes every in-memory promise, so the pending record must be on disk and the recovery must run at startup, not in a component that may never mount.

### Realtime: one socket, latest wins

The rider's tracking stream uses React Native's built-in `WebSocket`. It looks like the browser API, but the connection is native (OkHttp on Android, a native implementation on iOS) and each frame is delivered as an event on the JS thread. That is fine for a few frames per second.

The client:

- **Connects only while it matters**: an active ride exists and the app is in the foreground (`AppState` or, in React Native 0.89, the `useAppState()` hook). A short grace period on background avoids reconnect storms when the user glances at a notification.
- **Subscribes with `lastVersion`** so the server sends a fresh snapshot if anything changed while disconnected. After every reconnect, it also calls `GET /rides/active`: the socket is an optimisation, HTTP is the source of truth.
- **Heartbeats** every 20 to 25 s and treats two missed pongs as a dead connection. Mobile networks and NATs drop idle connections silently, and the `close` event may never fire.
- **Reconnects with exponential backoff and full jitter**, capped at about 30 s, reset on success, triggered early by NetInfo reporting connectivity again.
- **Routes frames by type**: snapshots go to the trip store's reducer; positions go to a **latest-wins channel** that drops anything older than what it holds (by `seq`, never by a clock that can jump back) and pushes at most one value per animation frame to the map.

**Throttling happens at every hop.** The driver app samples every 3 to 5 s. The gateway forwards only the newest position per ride. The rider's channel keeps only the newest value and coalesces to one update per frame. If the JS thread is busy for 300 ms, the map receives one position afterwards, not a burst of stale ones replayed in order.

| Option | When |
| --- | --- |
| WebSocket | Default while foregrounded |
| Polling `GET /rides/{id}/position` every 3 to 5 s | Fallback after repeated socket failures, for example behind hostile proxies |
| Push for positions | Never: APNs and FCM are not telemetry channels |
| Native socket module | When frames are frequent or binary and you want positions delivered straight to the native map, bypassing the JS thread; a reasonable step for the driver app's own map |

### The map and the moving marker

This is where React Native designs most often go wrong, so be concrete.

**What not to do:** keep `driverPosition` in screen state and animate it with `setInterval` or `requestAnimationFrame`, re-rendering a `<Marker coordinate={...}>` 60 times a second. Each frame becomes a React render, a Fabric commit and a native mount on the main thread. When the JS thread is busy (parsing history, rendering a list, a garbage collection), the car freezes and then jumps.

**What works**, in increasing order of control:

1. **`react-native-maps` with `MarkerAnimated` and an `AnimatedRegion`.** The library documents different paths per platform: on Android, a ref method `animateMarkerToCoordinate(coordinate, duration)`; on iOS, `coordinate.timing({...}).start()`. It also warns that because Android renders marker views as bitmaps, the animation APIs may not be compatible with custom marker views. This works for a prototype and for low marker counts, but you are now maintaining two code paths and the timing still starts from JavaScript.
2. **A thin Fabric component that owns interpolation natively.** JavaScript passes `targetPosition` (lat, lng, heading, `recordedAt`) as a prop once per fix. The native view animates the annotation or marker from its current displayed position to the target over the interval between fixes: `UIView.animate` on an `MKAnnotation` coordinate on iOS, a `ValueAnimator` updating `Marker.setPosition` and rotation on the Google Maps SDK on Android. Heading rotates along the shortest arc. Gaps over 15 s or jumps over 500 m teleport. Camera fitting lives here too. This is the design I would ship: JavaScript does about one prop update every 3 s and the motion is smooth even during a long JS task.
3. **Mapbox with GeoJSON sources and native layers.** Updating a source per fix is efficient and styling is powerful; interpolation still needs native work or per-frame source updates. Worth it when you need custom styling, offline tiles or vector-tile control across both platforms.

**One long-lived map.** With a stack navigator, each screen would mount its own map, which costs 50 to 150 MB per instance and seconds on a low-end device. Instead, the root layout renders **one map underneath** and a sheet-based navigator on top: home, ride options, searching, tracking and rating are sheets or overlay screens that change the map's contents (markers, route, camera mode) through props. The map is never unmounted during a journey.

**Camera rules**: fit rider and driver with padding during pickup, refit only when the car leaves an inner region, stop auto-fitting when the user pans, show a recentre button. On Android low-end devices, show a static lite map for non-interactive previews (`react-native-maps` exposes a `liteMode` prop on Android).

**Route**: the server returns an encoded polyline already simplified for the zoom level. Decode once in JavaScript (or natively) and pass coordinates as a prop when the route changes, not with every position.

> [!NOTE]
> **Coming from Flutter or iOS:** this is the equivalent of not calling `setState` per animation frame in Flutter and letting an `AnimationController` drive a `RenderObject`, or of animating an `MKAnnotation` with Core Animation instead of updating `@Published` state every frame in SwiftUI. In React Native the stakes are higher because React rendering, commits and your socket handling all share one JS thread.

### Rider location: accuracy against battery

- **Permission**: foreground only (`requestForegroundPermissionsAsync` in `expo-location`), asked in context on the pickup screen, never at launch.
- **Sampling**: `watchPositionAsync` with high accuracy until a fix under about 20 m arrives or a timeout passes, then remove the subscription. Pickup needs a few good fixes, not a stream.
- **Approximate location**: Android lets users grant coarse location only, and iOS has reduced accuracy. Pickup needs precision, so explain why and offer the pin; never block booking on GPS.
- **No background location for riders.** In the background, status comes from pushes rendered natively.

### Background behaviour of the rider app

| App state | iOS | Android |
| --- | --- | --- |
| Foreground, tracking | Socket, native marker animation, ETA countdown | Same |
| Just backgrounded | Socket closed after a grace period; in-flight cancel or tip finished | Same |
| Suspended or process killed | Live Activity updated by `liveactivity` APNs pushes; alerts for assigned and arrived | FCM data messages handled by a native `FirebaseMessagingService` that updates an ongoing notification; on Android 16 and later it can be promoted as a Live Update |
| Return to foreground | `GET /rides/active`, reconnect with `lastVersion`, reducer applies the newest snapshot | Same |

Why native handlers instead of JavaScript background handlers: `@react-native-firebase/messaging` can run a JavaScript handler for data messages when the app is in the background, which requires the system to start your JavaScript runtime. For a status update that must appear within seconds on a 2 GB phone, a few lines of Kotlin that update a notification are faster and more reliable. JavaScript still handles pushes that need product logic when the app opens.

**iOS Live Activity in React Native.** The widget extension is a native target written in SwiftUI (or produced by `expo-widgets`, which is still young, from `@expo/ui` components). It shares the `ActivityAttributes` type with a small Swift module the app calls. The JavaScript side calls the module to start the activity when the ride enters `searching`, and subscribes to a TurboModule event that reports each new push token, which it sends to `PUT /rides/{id}/live-status`. Tokens can change during the activity, so registration is a stream. The server sends `liveactivity` pushes: low priority for ETA changes, high priority with an alert for driver arrived. Countdowns render locally from a target time so the server pushes only when the estimate changes. Decode the content state tolerantly: if the server sends a status the installed extension does not know, the system drops the update silently.

**Android Live Update.** On Android 16 (API 36) and later, an ongoing notification can request promotion with `setRequestPromotedOngoing(true)` (the manifest declares `POST_PROMOTED_NOTIFICATIONS`) and use a supported style such as `ProgressStyle`, which shows pickup and trip progress. It appears at the top of the shade, on the lock screen and as a status bar chip. Android's own guidance lists active rideshare tracking as an appropriate use. Requirements to remember: ongoing, a content title, no custom `RemoteViews`, not colourised, and users can turn promotion off, so check `canPostPromotedNotifications()` and fall back to a normal ongoing notification on older versions.

| Event | Foreground | Background or killed |
| --- | --- | --- |
| Driver position | Socket every 2 to 3 s | Not sent; status and ETA only |
| Assigned, arrived, started, completed | Socket snapshot | Live Activity push or FCM data message, plus an alert for assigned and arrived |
| ETA change of a minute or more | Socket | Low-priority Live Activity push or data message |

Every push and socket event carries the ride `version`, so the app de-duplicates a change that arrives on both channels.

### Driver background location: a native pipeline

This is the heart of the driver app and the part a ride-hailing interviewer will push on.

```mermaid
sequenceDiagram
  participant UI as JS screen
  participant MOD as Location module
  participant OS as OS location
  participant BUF as Native buffer
  participant UP as Native uploader
  participant API as Location ingest
  UI->>MOD: start with mode en_route
  MOD->>OS: request updates, service in foreground
  OS-->>MOD: fix every 3 to 5 s
  MOD->>BUF: append fix
  UP->>BUF: read batch
  UP->>API: POST batch with shift token
  API-->>UP: 200 with last accepted seq
  UP->>BUF: trim up to seq
  MOD-->>UI: batch event when JS is running
```

**Android:**

- **Foreground service of type `location`**, declared with `android:foregroundServiceType="location"` and the `FOREGROUND_SERVICE_LOCATION` permission (required from Android 14). It is started from the Go Online tap **while the app is in the foreground**: since Android 12, apps generally cannot start a foreground service from the background, so the start must be tied to the user action, not to a later JavaScript callback.
- A location foreground service started while the app is visible can receive updates with only while-in-use permission. Ask for `ACCESS_BACKGROUND_LOCATION` only if a feature truly needs to start tracking without the user opening the app; it brings a Play Console declaration and review.
- `FusedLocationProviderClient` with a `LocationRequest` whose priority and interval come from the current mode: high accuracy every 3 to 5 s en route and on trip, balanced every 10 to 20 s while available, longer when stationary.
- **After a kill, the service does not simply come back.** A restart from the background has no while-in-use location access, so it returns `START_NOT_STICKY`, and the server prompts the driver after missed heartbeats.
- Fixes go into a **native ring buffer** (SQLite or a small file-backed queue) bounded to about 10 minutes, and a native uploader sends batches over OkHttp. Upload acknowledgements carry the last accepted `seq` so retries are idempotent.
- **OEM battery managers** on some popular Android brands kill foreground services aggressively. Detect gaps from the server side (missed heartbeats), show drivers in-app guidance for their device's battery settings, and measure the problem by manufacturer. Play restricts directly requesting exemption from battery optimisation to specific use cases, so treat it as a policy question, not a quick fix.

**iOS:**

- The `location` background mode, updates started from the Go Online tap while the app is in the foreground, and a `CLBackgroundActivitySession` held while online (iOS 17), so updates continue in the background under When In Use with the system indicator. `CLLocationUpdate.liveUpdates(.automotiveNavigation)` feeds the buffer. With the classic API: `allowsBackgroundLocationUpdates`, no automatic pausing while online, `showsBackgroundLocationIndicator`.
- If the system terminates and relaunches the app for location events, the native module recreates the session and resumes the loop in `application(_:didFinishLaunchingWithOptions:)`, before or without React Native starting.

**Authentication for a native uploader.** The uploader needs a credential when JavaScript is not running. Do not copy the user's main refresh token into native code paths that might log it. Issue a **short-lived, scope-limited shift token** when the driver goes online, stored in the Keychain or an encrypted store, which the native uploader can refresh through a narrow endpoint. JavaScript passes it once through `configure`.

**JavaScript's role**: decide the mode (offline, available, en route, on trip) from product state and remote config, call `configure`, show the driver's own position and trip distance from batch events, and display health ("GPS weak", "uploading paused").

**Adaptive cadence** keeps battery reasonable over a 10-hour shift: lower frequency when stationary, when the thermal state is serious, or in power-saving modes; distance filters when parked. All thresholds come from remote config so ops can tune per market without a release.

> [!WARNING]
> **"We use a JavaScript background task for driver location."** With `expo-location`'s `startLocationUpdatesAsync`, each batch invokes a JavaScript task defined with `TaskManager.defineTask`. When Android has killed the process and creates a new one for a batch, it must first boot your JavaScript runtime. On a low-end phone that is seconds of CPU and memory per wake, and if your bundle has a startup error, location stops silently. It is a valid choice for small apps; for a driver fleet, the sampling, buffer and upload belong in native, with JavaScript as an optional consumer.

### Driver offers in the background

- **Foreground**: offers arrive on the driver's socket and show a full-screen sheet with a countdown.
- **Backgrounded during navigation**: the app process is alive (foreground service on Android, location background mode on iOS), but the UI is not visible. The offer also arrives as a high-priority FCM message rendered by a native notification with Accept and Decline actions, and on iOS as a time-sensitive notification that can break through Focus.
- **Full-screen intents**: since Android 14, the `USE_FULL_SCREEN_INTENT` permission is granted by default only to calling and alarm apps, so a ride-hailing app should not rely on full-screen takeovers; design the heads-up notification to be enough.
- **Deadline** is server-authoritative; the countdown uses a server clock offset measured on connect, never the raw device clock.
- **Accept** is an idempotent intent with the offer ID; the server applies first valid accept wins and the client renders whatever snapshot comes back.
- **Notification actions** call a native handler that posts the accept immediately and opens the app, so a tap does not wait for the JavaScript runtime to start.

### Threading model

| Thread or runtime | What runs there | What must never happen there |
| --- | --- | --- |
| JS thread (Hermes) | React rendering, trip reducer, socket frame handling, booking, TanStack Query | Per-frame animation, heavy JSON over large lists, synchronous loops over history |
| Main or UI thread | Native views, map rendering, mount of Fabric commits, gesture recognition, Reanimated worklets on the UI runtime | Long synchronous native module calls from JavaScript |
| No separate Fabric thread | Layout (Yoga) runs in the commit, normally on the JS thread; the shadow tree diff runs there on Android and on the UI thread on iOS | Not something you schedule directly |
| Native location thread or looper | Fix handling, buffering | Waiting on JavaScript |
| Network threads (OkHttp, URLSession) | Socket I/O, uploads | |
| Map SDK render thread | Tiles and drawing | |

What blocks what: a 300 ms JS task delays socket frame handling, ETA label updates and button handlers, but with native marker interpolation and UI-thread sheets the screen still **moves**. That is the outcome to aim for: the JS thread can be slow without the app looking frozen.

### Poor networks and low-end devices

- **Payloads**: compact JSON or protobuf for positions; images by URL; compression on.
- **Fewer round trips**: one aggregate home endpoint returning active ride, saved places and city config; HTTP/2 or HTTP/3 with connection reuse.
- **Timeouts that match reality**: explicit per-attempt timeouts with `AbortController`, longer budgets with the unknown state for booking, request cancellation when screens unmount.
- **Captive portals**: NetInfo can report connected while traffic is blocked; NetInfo's reachability check (or your own health endpoint) decides the offline banner.
- **Cache what does not change**: city config, product list, places, map style, persisted through the TanStack Query persister and MMKV.
- **Bundle and startup**: Hermes bytecode (default), inline requires for rarely used modules (payments setup, support, chat), no heavy libraries on the startup path, and a startup trace on the lowest supported device in CI.
- **Memory**: one map; bounded image caches; FlashList for history; avoid holding large arrays of fixes in JavaScript.
- **Device tiers**: remote config picks an animation tier (marker interpolation on, simplified camera, sheet animation reduced) based on RAM and measured frame drops.
- **App size**: Android App Bundles deliver per-ABI native libraries; audit native dependencies, because each map, payment and analytics SDK adds megabytes that matter on prepaid data.

### Client data flow

1. Cold start: read the pending request and the cached active ride from MMKV synchronously, hydrate the trip store, render the right layout immediately.
2. In parallel: `GET /rides/active` and the aggregate home call; snapshots go through the reducer.
3. Tracking: the socket feeds snapshots to the reducer and positions to the latest-wins channel, which sets the native map component's `targetPosition` prop at most once per frame.
4. The trip store change also updates the Live Activity or Live Update through the native module when the app is running; the server keeps it updated when it is not.
5. Intents (cancel, tip) are idempotent requests; their responses are snapshots that go through the same reducer.

### OTA updates for an app people are riding in

OTA is a big advantage for this product (fix a booking bug in hours, not days) and a big risk (reload the JavaScript in the middle of a ride or a shift).

**What can ship over the air**: screens, copy, reducer handling for new statuses, retry tuning, analytics, booking flow fixes, remote-config defaults.

**What cannot**: anything in native code or native configuration: the location module, the map component, permissions and manifest entries, Info.plist keys, the widget extension, SDK upgrades. The **runtime version** ties an update to a native fingerprint (EAS Update's `fingerprint` policy computes it from native inputs), so an update built against a newer native module never reaches a binary without it.

**Apply policy**:

- Turn off automatic apply on launch for the riskiest moments. Check and download in the background, then **reload only at a safe point**: when the app is idle on the home screen with no active ride, and for drivers only while offline. A downloaded update also starts on the next cold start.
- Never call `reloadAsync()` while a ride is active or a driver is online. A reload restarts JavaScript; the native location pipeline keeps running, which is exactly why it is native, but the rider would see the screen flash and the booking flow would lose in-memory state.
- **Staged rollout** per market and platform using update rollouts (for example `eas update --rollout-percentage=10`, then `eas update:edit` to widen), watching booking funnel, crash-free sessions and JS error rate per update ID.
- **Rollback** by republishing the previous update or rolling back to the embedded bundle (`eas update:rollback` offers both). `expo-updates` also refuses to relaunch an update that never launched successfully and falls back to an earlier one. (`isEmergencyLaunch` does not report that; it means `expo-updates` itself failed to start.)
- **Protocol compatibility**: the server must tolerate old bundles for weeks, because OTA adoption is never 100 percent. The capability header lets the server tailor what it sends.

> [!NOTE]
> Microsoft retired App Center, including its hosted CodePush service, on 31 March 2025. Teams that used CodePush moved to EAS Update, self-hosted Microsoft's open-source `code-push-server`, or adopted alternatives such as Hot Updater or Revopush. The design here does not depend on the vendor, only on runtime versioning, staged rollout and a safe apply policy.

### Failure modes and edge cases

| Scenario | Behaviour |
| --- | --- |
| Booking times out after the server created the ride | Unknown state, check active ride, resend with the same key only if none |
| Double tap on Request | Second tap joins the in-flight promise |
| JavaScript reload mid-booking (crash, OTA, QA reload) | Pending record on disk; startup recovery resolves it |
| JavaScript exception in the tracking sheet | Error boundary around the sheet content shows a fallback and a retry; the map and the trip store stay alive |
| Native crash in the map SDK | Crash reporting with native symbols; kill switch to a static map plus text ETA |
| Socket silently dropped | Heartbeat detects it, reconnect with jitter, subscribe with `lastVersion`, fetch active ride |
| JS thread busy for 300 ms | Marker keeps moving (native interpolation); one coalesced position afterwards |
| Driver process killed by an OEM battery manager | Server marks driver offline after missed heartbeats; app shows guidance next time; metric by manufacturer |
| Driver revokes location permission mid-shift | Native module reports an error event; JS shows a blocking banner; server goes offline after timeout |
| Positions stop (tunnel) | Native component dead-reckons for one interval, then shows position age; teleports when fixes resume |
| Live Activities disabled, or Live Update promotion off | Alert pushes and normal ongoing notification; server tolerates no token |
| Payment needs 3-D Secure while the rider is in the bank app | Booking state persisted; SDK returns through a deep link; server is the source of truth |
| Old bundle receives a new status | Tolerant type, generic screen, polling active ride |
| Device clock wrong | Server times, versions and a measured offset drive logic |

### Performance

- **Startup**: synchronous hydration from MMKV, map rendered with the cached camera before location, aggregate call in parallel, nothing heavy imported at module top level.
- **Re-render isolation**: narrow store selectors; positions never in screen state; React Compiler (1.0) or `memo` on sheet rows; FlashList for history.
- **Map**: one instance, few annotations, simplified polylines, marker images sized for density.
- **JS thread budget**: measure long tasks in the React Native DevTools Performance panel and in production with a lightweight long-task sampler; alert when tracking sessions exceed budget.
- **Battery**: rider location only while choosing pickup, socket only in the foreground, driver cadence adaptive, no JavaScript timers running in the background.

### Security and privacy

- Location purpose strings that say exactly why; riders foreground only; drivers informed of background use with the system indicators.
- Tokens in Keychain and Keystore; the native uploader uses a shift-scoped token, not the main session.
- Payment data only inside the provider SDK; no card data in JavaScript.
- Nothing secret in the JavaScript bundle: Hermes bytecode is not obfuscation. Place search keys stay on the server behind the places proxy.
- Share-trip links created by the server, expiring at trip end.
- Lock Screen surfaces show driver first name, car and plate, never the rider's home address.
- Phone numbers masked through a proxy.
- Device integrity signals (App Attest, Play Integrity) on booking and on going online, to slow down scripted abuse and GPS spoofing; the server also checks speed and jump plausibility.

### Testing

| Level | What | How |
| --- | --- | --- |
| Pure TypeScript | Reducer, state machine, fare formatting, latest-wins channel | Jest with table-driven sequences: duplicates, older versions, unknown statuses |
| Booking | Timeout after commit, conflicts, quote expiry, reload mid-request | Jest with fake timers and a fake `fetch` or MSW; simulate reload by recreating the service from the persisted record |
| Components | Sheets per trip state, banners | React Native Testing Library with the native modules mocked behind their hooks |
| Native modules | Buffer trimming, cadence switching, service restart | JUnit and XCTest in the module packages |
| End to end | Request, track, cancel, complete | Detox or Maestro with mocked location (`device.setLocation` in Detox, `setLocation` in Maestro) and a fake backend |
| Field | Real drives, tunnels, OEM devices | Device lab with the top Android manufacturers per market, GPX replays, network shaping |
| Pushes | Live Activity and Live Update rendering for every status | `xcrun simctl push` and test FCM messages, including statuses the build does not know |

### Observability

| Metric | Why |
| --- | --- |
| Booking funnel and outcomes (success, unknown resolved to a ride, unknown resolved to none) | Proves idempotency works |
| Position freshness: display time minus driver `recordedAt` | Realtime health end to end |
| Socket connects and reconnects per session hour, by market and network | Network quality |
| JS long tasks per tracking minute, dropped frames on the map screen | JS thread budget |
| Driver location gap rate, by manufacturer and OS version | Background reliability |
| Battery drain per online hour | Driver experience |
| JS error rate and crash-free sessions **per OTA update ID** | Rollout safety |
| Live Activity token registration, push-to-update latency, Live Update promotion rate | Background status |

Upload source maps for every OTA update and every binary so JavaScript stack traces are symbolicated against the exact bundle.

### Rollout and feature flags

- Flags per market for map provider, marker interpolation tier, Live Activities and Live Updates, realtime protocol version, payment methods.
- Kill switches: fall back to polling, lower position rate, disable marker animation, disable Live Activity starts, force static map.
- Phased store releases for binaries, staged OTA rollouts for JavaScript, both watched on the same dashboards.
- A minimum supported binary version for any release with a booking or payment bug that OTA cannot fix.

### Trade-offs

| Decision | Chosen | Alternative | Why |
| --- | --- | --- | --- |
| Marker animation | Native interpolation in a Fabric component | JS-driven animation | Smooth regardless of JS thread load; one prop update per fix |
| Driver location | Custom native pipeline | `expo-location` task or commercial library | Works without JavaScript, so no JS cold start for a batch; the commercial library is a good choice for smaller teams |
| Background status | Native push handling and system surfaces | JavaScript background handlers | No JS cold start per push on low-end devices |
| State sync | Versioned full snapshots | Event deltas | Immune to loss and reordering |
| Navigation | One map, sheets derived from trip state | Stack of screens each with a map | Memory, startup, no navigation races |
| OTA | Safe-point apply with staged rollout | Apply on next launch always | Never reload during a ride or a shift |
| Server state | TanStack Query | Everything in one global store | Caching and refetch semantics for free; trip state stays in its own reducer |

### What a senior answer adds

- Draws the JavaScript and native line explicitly and justifies each item by runtime availability, frequency or OS lifecycle.
- Keeps the native surface narrow, typed with Codegen specs, and configured from JavaScript so behaviour still ships over the air.
- Takes positions out of React state and explains what the JS thread can and cannot be trusted with.
- Treats OTA as an operational risk: runtime fingerprints, safe apply points, staged rollout and rollback by update ID.
- Knows Android specifics that decide driver reliability: foreground service type and start rules, OEM battery managers, Play policy for background location and battery optimisation.
- Separates failed from unknown in booking, and survives a JavaScript reload in the middle of it.

## Code examples

### Versioned trip store with a tolerant reducer

```typescript
// @ride/domain/tripStore.ts
// A vanilla Zustand store: usable from React (via useStore) and from plain modules
// such as the socket client and push handlers.
import { createStore } from 'zustand/vanilla';
import type { RideSnapshot, RideStatus } from './types';

const KNOWN_STATUSES = new Set<string>([
  'searching',
  'driver_assigned',
  'driver_arrived',
  'on_trip',
  'completed',
  'paid',
  'cancelled',
  'no_drivers',
] satisfies RideStatus[]);

function isKnownStatus(status: string): status is RideStatus {
  return KNOWN_STATUSES.has(status);
}

export type TripView =
  | { kind: 'none' }
  | { kind: 'known'; status: RideStatus; ride: RideSnapshot }
  | { kind: 'unknown_status'; ride: RideSnapshot }; // newer server, older bundle

interface TripState {
  ridesById: Record<string, RideSnapshot>;
  activeRideId: string | null;
  applySnapshot: (snapshot: RideSnapshot) => boolean;
  clearActive: () => void;
}

export const tripStore = createStore<TripState>()((set, get) => ({
  ridesById: {},
  activeRideId: null,

  // Returns true if the snapshot was applied. Every channel (HTTP, socket, push) calls this.
  applySnapshot: (snapshot) => {
    const current = get().ridesById[snapshot.rideId];
    if (current && current.version >= snapshot.version) {
      return false; // duplicate or out-of-order: ignore
    }
    set((state) => ({
      ridesById: { ...state.ridesById, [snapshot.rideId]: snapshot },
      activeRideId: nextActiveRide(state.activeRideId, snapshot),
    }));
    return true;
  },

  // The rating sheet calls this when the rider is done.
  clearActive: () => set({ activeRideId: null }),
}));

// A late update of the previous ride (its payment settling) must not replace or clear the current one.
function nextActiveRide(active: string | null, { rideId, status }: RideSnapshot): string | null {
  if (status === 'cancelled') return active === rideId ? null : active;
  if (status === 'paid') return active; // stays until the rider closes the rating sheet
  if (status === 'completed') return active ?? rideId;
  return rideId;
}

// Derived view used by the root layout to choose what to render.
export function selectTripView(state: TripState): TripView {
  const ride = state.activeRideId ? state.ridesById[state.activeRideId] : undefined;
  if (!ride) return { kind: 'none' };
  return isKnownStatus(ride.status)
    ? { kind: 'known', status: ride.status, ride }
    : { kind: 'unknown_status', ride };
}
```

```tsx
// apps/rider/src/RootLayout.tsx
// The screen is a function of trip state. No socket handler ever navigates.
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { View, StyleSheet } from 'react-native';
import { tripStore, selectTripView } from '@ride/domain';
import { TrackingMap } from '@ride/tracking-map';
import { HomeSheet, SearchingSheet, TrackingSheet, RatingSheet, UpdatingSheet } from './sheets';

export function RootLayout() {
  // useShallow keeps the selector result stable when nothing relevant changed.
  const view = useStore(tripStore, useShallow(selectTripView));

  return (
    <View style={styles.fill}>
      {/* One map for the whole journey. Sheets change its contents through props. */}
      <TrackingMap style={StyleSheet.absoluteFill} />
      {renderSheet(view)}
    </View>
  );
}

function renderSheet(view: ReturnType<typeof selectTripView>) {
  if (view.kind === 'none') return <HomeSheet />;
  if (view.kind === 'unknown_status') return <UpdatingSheet rideId={view.ride.rideId} />;

  switch (view.status) {
    case 'searching':
    case 'no_drivers':
      return <SearchingSheet ride={view.ride} />;
    case 'driver_assigned':
    case 'driver_arrived':
    case 'on_trip':
      return <TrackingSheet rideId={view.ride.rideId} />;
    case 'completed':
    case 'paid':
      return <RatingSheet ride={view.ride} />;
    case 'cancelled':
      return <HomeSheet />; // the store clears a cancelled ride, so this is only for completeness
    default: {
      const unhandled: never = view.status; // a new status in RideStatus fails to compile here
      return unhandled;
    }
  }
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
```

### Idempotent booking that survives timeouts and JavaScript reloads

```typescript
// @ride/booking/rideRequester.ts
import { randomUUID } from 'expo-crypto';
import { tripStore, type RideSnapshot } from '@ride/domain';

// Synchronous key-value store, backed by MMKV in the app and by a Map in tests.
// (The exact MMKV factory call differs between react-native-mmkv major versions.)
export interface SyncKeyValueStore {
  getString(key: string): string | undefined;
  set(key: string, value: string): void;
  remove(key: string): void;
}

interface PendingRideRequest {
  clientRequestId: string;
  quoteId: string;
  productId: string;
  paymentMethodId: string;
  createdAt: number;
}

export type BookingOutcome =
  | { kind: 'booked'; ride: RideSnapshot }
  | { kind: 'unknown' } // we could not learn the result in time
  | { kind: 'quote_expired' }
  | { kind: 'rejected'; code: string };

const PENDING_KEY = 'booking.pending';
const ATTEMPT_TIMEOUT_MS = 10_000;
const TOTAL_BUDGET_MS = 45_000;

export class RideRequester {
  private inFlight: Promise<BookingOutcome> | null = null;

  constructor(
    private readonly kv: SyncKeyValueStore,
    private readonly baseUrl: string,
    private readonly authHeader: () => Promise<string>, // refreshes an expired token
  ) {}

  /** A second tap while a request is running joins the same promise. */
  request(input: Omit<PendingRideRequest, 'clientRequestId' | 'createdAt'>): Promise<BookingOutcome> {
    if (this.inFlight) return this.inFlight;

    // An earlier request whose result we never learned comes first: a new key could order a second car.
    const unresolved = this.readPending();
    if (unresolved) return this.run(() => this.resolve(unresolved));

    const pending: PendingRideRequest = {
      ...input,
      clientRequestId: randomUUID(), // created once per tap, reused for every attempt
      createdAt: Date.now(),
    };
    // Written synchronously BEFORE any network call: survives a crash or reload.
    this.kv.set(PENDING_KEY, JSON.stringify(pending));
    return this.run(() => this.send(pending));
  }

  /** Called at startup, before the home screen decides what to render, and again when the network returns. */
  async recoverOnLaunch(): Promise<BookingOutcome | null> {
    if (this.inFlight) return this.inFlight;
    const pending = this.readPending();
    return pending ? this.run(() => this.resolve(pending)) : null;
  }

  private run(task: () => Promise<BookingOutcome>): Promise<BookingOutcome> {
    this.inFlight = task().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private readPending(): PendingRideRequest | null {
    const raw = this.kv.getString(PENDING_KEY);
    return raw ? (JSON.parse(raw) as PendingRideRequest) : null;
  }

  private async resolve(pending: PendingRideRequest): Promise<BookingOutcome> {
    try {
      const active = await this.fetchActiveRide();
      if (active) {
        this.finish(active);
        return { kind: 'booked', ride: active };
      }
    } catch {
      return { kind: 'unknown' }; // offline: still unknown, the record stays on disk
    }
    // No active ride: resend with the SAME key. The server, not the phone's clock, decides
    // whether the quote has expired, and it replays the result if it did handle the request.
    return this.send(pending);
  }

  private async send(pending: PendingRideRequest): Promise<BookingOutcome> {
    const deadline = Date.now() + TOTAL_BUDGET_MS;
    let attempt = 0;

    while (Date.now() < deadline) {
      attempt += 1;
      try {
        const { status, body } = await this.http('/rides', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': pending.clientRequestId },
          body: JSON.stringify({
            quoteId: pending.quoteId,
            productId: pending.productId,
            paymentMethodId: pending.paymentMethodId,
          }),
        });
        if (body && ((status >= 200 && status < 300) || status === 409)) {
          // 409: one active ride per rider; the body carries the existing ride.
          const ride = body as RideSnapshot;
          this.finish(ride);
          return { kind: 'booked', ride };
        }
        if (status >= 400 && status < 500 && ![401, 408, 409, 429].includes(status)) {
          // A definite no: nothing was created, so the next tap may use a new key.
          this.kv.remove(PENDING_KEY);
          return body?.code === 'quote_expired'
            ? { kind: 'quote_expired' }
            : { kind: 'rejected', code: body?.code ?? `http_${status}` };
        }
        // 5xx, 429, 408 and an expired token fall through to retry.
      } catch {
        // Timeout or network error: the server MAY have committed. Retry with the same key.
      }
      await sleep(fullJitterBackoff(attempt));
    }

    // Budget spent without a definite answer. Do not report failure.
    const active = await this.fetchActiveRide().catch(() => null);
    if (active) {
      this.finish(active);
      return { kind: 'booked', ride: active };
    }
    return { kind: 'unknown' }; // UI shows "Checking your request"; record stays on disk
  }

  private async http(
    path: string,
    init: { method?: string; headers?: Record<string, string>; body?: string } = {},
  ): Promise<{ status: number; body: any }> {
    // fetch in React Native has no default timeout. This one also covers reading the body.
    const authorization = await this.authHeader();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ATTEMPT_TIMEOUT_MS);
    try {
      const res = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        signal: controller.signal,
        headers: { ...init.headers, Authorization: authorization },
      });
      const body = await res.json().catch((error) => {
        if (controller.signal.aborted) throw error;
        return null; // 204, or an error page that is not JSON
      });
      return { status: res.status, body };
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchActiveRide(): Promise<RideSnapshot | null> {
    const { status, body } = await this.http('/rides/active');
    if (status === 204) return null;
    if (status !== 200 || !body) throw new Error(`active ride: ${status}`);
    return body as RideSnapshot;
  }

  private finish(ride: RideSnapshot) {
    tripStore.getState().applySnapshot(ride); // same reducer as every other channel
    this.kv.remove(PENDING_KEY);
  }
}

function fullJitterBackoff(attempt: number): number {
  const cap = 8_000;
  const base = 500;
  return Math.random() * Math.min(cap, base * 2 ** attempt);
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}
```

> [!TIP]
> Any UUID source works (`expo-crypto` here, or a small UUID library in a bare app). What matters is that the key is created once per tap, persisted before sending, and reused for every attempt.

### Latest-wins position channel feeding a native map component

```typescript
// @ride/tracking-map/specs/TrackingMapNativeComponent.ts
// Fabric component spec. Codegen produces the native props and event plumbing from it.
import type { CodegenTypes, HostComponent, ViewProps } from 'react-native';
import { codegenNativeComponent } from 'react-native';

type TargetPosition = Readonly<{
  lat: CodegenTypes.Double;
  lng: CodegenTypes.Double;
  heading: CodegenTypes.Float;
  recordedAt: CodegenTypes.Double; // epoch ms; native interpolates between consecutive fixes
}>;

type CameraModeChangeEvent = Readonly<{ mode: string }>; // 'follow' | 'free'

export interface NativeProps extends ViewProps {
  driverTarget?: TargetPosition | null;
  pickup?: Readonly<{ lat: CodegenTypes.Double; lng: CodegenTypes.Double }> | null;
  routeEncoded?: string; // encoded polyline, decoded natively once per change
  followDriver?: boolean;
  onCameraModeChange?: CodegenTypes.DirectEventHandler<CameraModeChangeEvent> | null;
}

export default codegenNativeComponent<NativeProps>('RideTrackingMap') as HostComponent<NativeProps>;
```

```typescript
// @ride/realtime/latestChannel.ts
// Keeps only the newest value and delivers at most one value per animation frame.
import type { DriverPosition } from '@ride/domain';

export function createLatestPositionChannel(onFrame: (p: DriverPosition) => void) {
  let latest: DriverPosition | null = null;
  let delivered: DriverPosition | null = null;
  let scheduled = false;

  const flush = () => {
    scheduled = false;
    if (latest && latest !== delivered) {
      delivered = latest;
      onFrame(latest);
    }
  };

  return {
    push(next: DriverPosition) {
      // Drop duplicates and out-of-order fixes. By seq only: after a clock correction,
      // comparing recordedAt would drop every new fix and freeze the car.
      if (latest && next.seq <= latest.seq) return;
      latest = next;
      if (!scheduled) {
        scheduled = true;
        requestAnimationFrame(flush); // coalesce bursts after a busy JS period
      }
    },
    reset() {
      latest = null;
      delivered = null;
    },
  };
}
```

```tsx
// @ride/tracking-map/TrackingMap.tsx
// The only React state that changes per fix is this component's own target prop.
import { useEffect, useMemo, useState } from 'react';
import type { ViewProps } from 'react-native';
import { useStore } from 'zustand';
import { tripStore, type DriverPosition } from '@ride/domain';
import { realtime } from '@ride/realtime';
import { createLatestPositionChannel } from '@ride/realtime/latestChannel';
import RideTrackingMap from './specs/TrackingMapNativeComponent';

export function TrackingMap(props: ViewProps) {
  const rideId = useStore(tripStore, (s) => s.activeRideId);
  const pickup = useStore(tripStore, (s) => (rideId ? s.ridesById[rideId]?.pickup : undefined));
  const [target, setTarget] = useState<DriverPosition | null>(null);

  const channel = useMemo(() => createLatestPositionChannel(setTarget), []);

  useEffect(() => {
    if (!rideId) return;
    // The realtime client routes driver_position frames for this ride into the channel.
    const subscription = realtime.onDriverPosition(rideId, channel.push);
    return () => {
      subscription.remove();
      channel.reset();
      setTarget(null); // the ride ended or changed: take the car off the map
    };
  }, [rideId, channel]);

  return (
    <RideTrackingMap
      {...props}
      pickup={pickup ?? null}
      driverTarget={
        target
          ? { lat: target.lat, lng: target.lng, heading: target.heading, recordedAt: target.recordedAt }
          : null
      }
      followDriver
    />
  );
}
```

The native view keeps the currently displayed coordinate, and when `driverTarget` changes it starts an animation from the displayed position to the new target over the time between the two `recordedAt` values, clamped to 0.5 to 6 s. JavaScript never sees intermediate frames.

### Driver location TurboModule spec and its use

```typescript
// @ride/native-location/specs/NativeDriverLocation.ts
import type { TurboModule, CodegenTypes } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export type LocationMode = 'offline' | 'available' | 'en_route' | 'on_trip';

export type LocationConfig = {
  mode: string; // one of LocationMode; strings keep the native side tolerant
  intervalMs: CodegenTypes.Int32;
  distanceFilterMeters: CodegenTypes.Float;
  // Missing until the shift exists: the module only buffers, then uploads after configure().
  uploadUrl?: string;
  shiftToken?: string; // short-lived, scope-limited
  notificationTitle: string; // Android foreground service notification
  notificationBody: string;
};

export type LocationBatch = {
  fixes: ReadonlyArray<{
    lat: CodegenTypes.Double;
    lng: CodegenTypes.Double;
    heading: CodegenTypes.Float;
    speed: CodegenTypes.Float;
    accuracy: CodegenTypes.Float;
    recordedAt: CodegenTypes.Double;
    seq: CodegenTypes.Int32;
  }>;
  pendingUploadCount: CodegenTypes.Int32;
};

export type LocationHealth = {
  status: string; // 'ok' | 'permission_revoked' | 'gps_off' | 'service_stopped'
  lastFixAgeMs: CodegenTypes.Double;
};

export interface Spec extends TurboModule {
  /** Must be called from a user action while the app is in the foreground. */
  start(config: LocationConfig): Promise<void>;
  /** Changes cadence, upload URL or token without restarting the service. */
  configure(config: LocationConfig): void;
  stop(): Promise<void>;
  isRunning(): boolean;

  readonly onBatch: CodegenTypes.EventEmitter<LocationBatch>;
  readonly onHealth: CodegenTypes.EventEmitter<LocationHealth>;
}

export default TurboModuleRegistry.getEnforcing<Spec>('DriverLocation');
```

```tsx
// apps/driver/src/features/online/useGoOnline.ts
import { useCallback, useEffect, useState } from 'react';
import NativeDriverLocation, { type LocationHealth } from '@ride/native-location';
import { remoteConfig } from '../config';
import { api } from '../api';

export function useGoOnline() {
  const [health, setHealth] = useState<LocationHealth | null>(null);

  useEffect(() => {
    // JS is a consumer only: if it is not running, the native pipeline keeps going.
    const healthSub = NativeDriverLocation.onHealth(setHealth);
    return () => healthSub.remove();
  }, []);

  // Called directly from the Go Online button press handler, while the app is in front,
  // so Android allows the foreground service to start.
  const goOnline = useCallback(async () => {
    const cadence = remoteConfig.cadence('available');
    const config = {
      mode: 'available',
      intervalMs: cadence.intervalMs,
      distanceFilterMeters: cadence.distanceFilterMeters,
      notificationTitle: 'You are online',
      notificationBody: 'Sharing your location so riders can find you',
    };
    // The service first, the network second: during an await the driver may switch apps.
    await NativeDriverLocation.start(config);
    try {
      const { shiftToken, uploadUrl } = await api.startShift();
      NativeDriverLocation.configure({ ...config, uploadUrl, shiftToken });
    } catch (error) {
      await NativeDriverLocation.stop();
      throw error; // the button shows "Could not go online"
    }
  }, []);

  const goOffline = useCallback(async () => {
    await NativeDriverLocation.stop();
    await api.endShift();
  }, []);

  return { goOnline, goOffline, health };
}
```

```kotlin
// android/.../DriverLocationService.kt (sketch)
// A foreground service of type location. Started only from DriverLocationModule.start(),
// which runs because the user tapped Go Online while the app was visible.
class DriverLocationService : Service() {
  private lateinit var fused: FusedLocationProviderClient
  private lateinit var buffer: FixBuffer       // bounded, SQLite-backed ring buffer
  private lateinit var uploader: BatchUploader // OkHttp, idempotent by seq; waits for a token
  // fused, buffer and uploader are created in onCreate (left out)
  private val locationThread = HandlerThread("driver-location").apply { start() }

  private val callback = object : LocationCallback() {
    override fun onLocationResult(result: LocationResult) {
      result.locations.forEach { buffer.append(it.toFix()) }
      uploader.scheduleFlush()               // native upload: no JavaScript needed
      DriverLocationModule.emitBatchIfJsAlive(buffer.recent())
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val config = ConfigStore.read(this)      // persisted by the module, survives restarts
    ServiceCompat.startForeground(
      this,
      NOTIFICATION_ID,
      buildOngoingNotification(config),
      ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION, // manifest declares foregroundServiceType="location"
    )
    requestUpdates(config)
    // A restart from the background would have no while-in-use location access, so do not ask for one:
    // the server notices the missed heartbeats and prompts the driver to open the app.
    return START_NOT_STICKY
  }

  @SuppressLint("MissingPermission")         // permission checked in the module before start
  private fun requestUpdates(config: DriverConfig) {
    val request = LocationRequest.Builder(config.priority, config.intervalMs)
      .setMinUpdateDistanceMeters(config.distanceFilterMeters)
      .build()
    fused.requestLocationUpdates(request, callback, locationThread.looper) // disk writes stay off the main thread
  }

  override fun onDestroy() {
    fused.removeLocationUpdates(callback)
    locationThread.quitSafely()
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null
}
```

### Applying OTA updates only at safe points

```typescript
// apps/rider/src/updates/safeUpdates.ts
// app config: updates.checkAutomatically = 'NEVER', so nothing applies behind our back.
import * as Updates from 'expo-updates';
import { tripStore } from '@ride/domain';

let downloaded = false;

/** Run on foreground with a cooldown: check and download, never reload here. */
export async function checkAndDownload(): Promise<void> {
  if (!Updates.isEnabled) return;
  try {
    const result = await Updates.checkForUpdateAsync();
    // A rollback to the embedded bundle is not "available": it has its own flag.
    if (!result.isAvailable && !result.isRollBackToEmbedded) return;
    const fetched = await Updates.fetchUpdateAsync();
    if (fetched.isNew || fetched.isRollBackToEmbedded) downloaded = true;
  } catch {
    // Network or server error: try again later. Never block the user on this.
  }
}

/** Call when the app reaches the idle home screen. */
export async function applyIfSafe(): Promise<void> {
  const noActiveRide = tripStore.getState().activeRideId === null;
  if (downloaded && noActiveRide) {
    await Updates.reloadAsync(); // restarts the JS runtime with the new bundle
  }
}
```

The driver app uses the same idea with "offline and no active trip" as the safe point. Either way, an update downloaded during a ride applies on the next cold start or idle moment, never by reloading the running app mid-journey.

## Pitfalls and interview traps

> [!TRAP]
> **Animating the driver marker from JavaScript.** Updating marker state every frame makes smoothness depend on the busiest thread in the app. Send one target per fix and interpolate natively, or at least use the map library's native animation paths and accept their platform differences.

> [!TRAP]
> **"React Native can't do background location."** It can, through native code. The trap is the opposite: running the whole location pipeline as a JavaScript background task. Sampling, buffering and upload should work with JavaScript dead; JavaScript configures and displays.

> [!TRAP]
> **Starting the Android foreground service from an async callback.** If `start` runs after an awaited network call that returns while the user has already switched apps, Android 12+ can refuse to start the service from the background. Start the service directly from the user's tap while the app is visible, then do the network work.

> [!TRAP]
> **Treating a booking timeout as a failure,** and keeping the only record of the request in memory. A JavaScript reload loses it. Persist synchronously before sending and recover at startup.

> [!TRAP]
> **Reloading for an OTA update during a ride.** The default "apply on next launch" is fine for most apps; for a live-ops app, choose safe points explicitly.

> [!WARNING]
> **One map per screen.** Each stack screen with its own map multiplies memory and startup cost, and on low-end Android it ends in out-of-memory kills. Keep one map under a sheet navigator for the whole journey.

> [!WARNING]
> **Strict decoding of Live Activity content.** A new status from the server makes the system drop the push for older extensions, freezing the Lock Screen. Decode tolerantly and test pushes for every status against the oldest supported build.

Other misses:

- No timeout on `fetch`, so a booking hangs forever on a dead connection.
- Navigating from socket handlers instead of deriving screens from state.
- Copying the main refresh token into a native uploader.
- Ignoring OEM battery managers and only testing on Pixel devices.
- Using the device clock for offer countdowns.
- Putting place search API keys in the JavaScript bundle.

## Interview questions

### Q1. What would you build in JavaScript and what would you build natively for this product, and why?

I draw the line with three tests. Does it have to run when the JavaScript runtime is not running, for example after the system relaunches the process in the background? Does it run at frame rate or sensor rate? Does it have to react to an OS lifecycle event before JavaScript would get the chance? If any answer is yes, it is native. So the driver location pipeline (sampling, buffering, uploading), marker interpolation and camera fitting inside the map component, the Live Activity extension and the Android Live Update notification, and push handlers that update status in the background are native. Everything else stays in JavaScript: screens, the booking flow, the trip reducer, quotes, payments orchestration, chat and history. That is the code I want shared between both apps, tested in Jest and fixable over the air. I also keep the native surface narrow and configured from JavaScript, so a change in cadence or behaviour is a config change shipped OTA, not a native release.

### Q2. How does the rider see the driver move smoothly when positions arrive every few seconds?

The gateway sends the newest position for the ride every 2 to 3 seconds over a WebSocket while the tracking screen is visible. In JavaScript, a latest-wins channel drops duplicates and out-of-order fixes by sequence number and delivers at most one position per animation frame, so a busy JS thread produces one update afterwards instead of a burst. That position becomes a single prop on a native map component. The native side animates the marker from where it is displayed to the new target over the time between the two fixes, rotating heading along the shortest arc, teleporting on large gaps and dead-reckoning briefly if a fix is late. Because the per-frame work is native, the car keeps moving smoothly even when JavaScript is doing something expensive like rendering ride history.

### Q3. Why not animate the marker with Reanimated or with state updates in JavaScript?

State updates per frame mean a React render, a Fabric commit and a native mount 60 times a second on a thread that also handles the socket, the booking flow and every button. Any task over a frame shows up as a stutter. Reanimated is excellent for animating view styles on the UI thread, but a map marker's coordinate is not a view style; it is a property inside the map SDK's own object model, so Reanimated cannot drive it without the map library exposing that. `react-native-maps` has native animation paths for markers, but they differ per platform and the library warns about compatibility with custom marker views on Android. For a product whose core experience is the moving car, I prefer a small Fabric component that owns interpolation natively and takes one target per fix.

### Q4. Walk me through the trip state machine on the client.

The server owns it: searching, driver assigned, arrived, on trip, completed, paid, plus cancelled and no drivers. The client owns only the booking flow's local states: requesting between the tap and the first answer, and unknown when a request timed out and we do not yet know whether the server created a ride. Every snapshot carries a per-ride version, and one reducer applies it only if the version is newer, whether it came from HTTP, the socket or a push. In TypeScript the statuses are a union with an exhaustive switch, but the stored type also accepts unknown strings, so an older bundle that meets a new status shows a generic "Updating your trip" screen and polls. The root layout derives the screen from the trip state, so nothing navigates imperatively from a socket event.

### Q5. How do you make sure one tap creates exactly one ride?

The tap creates a client request ID and writes the pending request to MMKV synchronously before any network call. Every attempt sends that ID as the idempotency key, with an explicit per-attempt timeout through `AbortController` because React Native's `fetch` has none, and retries with exponential backoff and full jitter inside an overall budget. A second tap joins the in-flight promise. The server returns the original ride for a repeated key and enforces one active ride per rider, returning the existing ride on conflict. If the budget runs out without an answer, the outcome is unknown, so the app reads the active ride before doing anything else. On every cold start, which includes a crash or an OTA reload, a leftover pending record is resolved the same way, and only if no ride exists does it resend, always with the same key; the server then decides whether the quote is still valid.

### Q6. How does the driver app keep reporting location in the background?

With a native pipeline that does not need JavaScript. On Android, the Go Online tap starts a foreground service of type location while the app is visible, which Android 12 and later require; the manifest declares the type and Android 14 needs the `FOREGROUND_SERVICE_LOCATION` permission. The service uses the fused location provider with an interval chosen by mode, writes fixes to a bounded native buffer and uploads batches with OkHttp, using a shift-scoped token. It is not sticky: a service that Android restarts from the background has no while-in-use location access, so after a kill the server notices the missed heartbeats and asks the driver to open the app. On iOS, the location background mode and a `CLBackgroundActivitySession` started from the same tap keep updates flowing under When In Use, with the system indicator shown. JavaScript configures the mode and displays batches and health events when it is running. The server marks drivers offline after missed heartbeats, which is the safety net for kills we cannot prevent.

### Q7. Why not use `expo-location` with a background task for drivers?

It works, and for many apps it is the right choice. The issue is what runs for each batch: `startLocationUpdatesAsync` delivers locations to a JavaScript task defined with `TaskManager.defineTask`. When Android has killed the process and creates a new one for a batch, delivering it means booting the JavaScript runtime in the background. On a low-end phone that costs seconds and memory per wake, and if anything in the bundle's startup path throws, location stops quietly. For a driver fleet where gaps cost earnings and dispatch quality, I want sampling, buffering and upload to have no JavaScript dependency at all. The commercial `react-native-background-geolocation` library is a good middle ground because it does that work natively, at the cost of a licence for Android release builds and less control.

### Q8. What runs when the rider app goes to the background?

Very little. The socket closes after a short grace period and any in-flight intent finishes. On iOS the app is then suspended, and the Live Activity is updated by `liveactivity` pushes from the server, with alert pushes for driver assigned and arrived. On Android, FCM data messages are handled by a native messaging service that updates an ongoing notification, promoted as a Live Update on Android 16 and later when the user allows it. I deliberately avoid JavaScript background handlers for these status pushes, because each one would require starting the JS runtime. When the rider returns, the app fetches the active ride, reconnects with its last version, and the reducer applies the newest snapshot.

### Q9. How do you build the Live Activity in a React Native app?

The Live Activity is rendered by a widget extension, which is native SwiftUI, so React Native does not render it. I add the extension target with a config plugin, share the `ActivityAttributes` type with a small Swift module the app uses, and expose that module to JavaScript through a TurboModule with methods to start, update and end the activity and an event that reports push tokens. When the ride enters searching, JavaScript starts the activity and sends every token it receives to the server, because tokens can change. The server sends low-priority pushes for ETA changes and high-priority pushes with an alert for key moments; countdowns render locally from a target time. If a team wants less Swift, `expo-widgets` lets you describe the UI with `@expo/ui` components, but it is a young library, so for a business-critical surface I own the native code.

### Q10. How would you structure navigation for this app?

One map under everything, and sheets on top that are chosen from trip state. A stack navigator where each screen owns a map would create several map instances, which on low-end Android means hundreds of megabytes and slow transitions. So the root layout renders the map once and a sheet or overlay navigator for home, options, searching, tracking and rating. The current sheet is derived from the trip store, the same way auth gates routes, so deep links from notifications, cold starts and OTA reloads land correctly without any event-driven navigation. Secondary flows like payment methods, settings and support can be normal stack screens presented modally over the map.

### Q11. How do you split state in this app?

By kind. Server state such as quotes, places, history and receipts lives in TanStack Query, which gives caching, deduplication and refetch on focus and reconnect. The trip itself is a versioned reducer in a vanilla Zustand store, persisted to MMKV, because socket handlers, push handlers and startup recovery need to read and write it without React. The booking flow is a small reducer or state machine with explicit local states. High-frequency data like the driver position never goes into the state of a large screen; it goes into one prop of the native map. Gesture-driven sheet positions are Reanimated shared values on the UI thread. Components subscribe with narrow selectors so an ETA change re-renders one label.

### Q12. How do OTA updates fit a ride-hailing app, and what can go wrong?

They are valuable because JavaScript holds the product logic, so a booking or copy bug can be fixed in hours. The risks are shipping JavaScript that expects native code the binary does not have, and reloading in the middle of a ride. The first is handled by runtime versions derived from a fingerprint of native inputs, so an update only reaches compatible binaries. The second by an explicit apply policy: check and download in the background, but reload only at a safe point, such as an idle home screen with no active ride, and for drivers only while offline. Rollouts are staged per market with update-level percentages, and dashboards break down errors and crash-free sessions by update ID. Rollback is republishing the previous update or rolling back to the embedded bundle. The server keeps compatibility with older bundles for weeks because adoption is never complete.

### Q13. What changes for markets with slow networks and low-end Android phones?

Network-wise: compact payloads, an aggregate home endpoint, connection reuse, explicit timeouts with `AbortController`, longer budgets plus an unknown state for booking, and a reachability check rather than trusting that the device has a network. Device-wise: one map, Hermes bytecode, inline requires for rarely used features, FlashList for lists, bounded image caches, and a device tier from remote config that reduces animation work on weak phones. Size matters because users pay for data, so I audit native SDKs and rely on App Bundles for per-ABI delivery. And I test on the actual devices that dominate each market, including the manufacturers whose battery managers kill background services, because that is where driver reliability is won or lost.

### Q14. The JS thread is blocked for 300 ms. What does the rider see?

With this design, the map keeps rendering and the marker keeps moving because interpolation is native, and the bottom sheet still follows the finger because its gesture and animation run on the UI thread with Reanimated. What pauses is anything that needs JavaScript: socket frames wait in the queue, the ETA label does not update, and a button press responds late. When the thread frees up, the latest-wins channel delivers one position, not a backlog. If the marker were animated from JavaScript, the car would freeze for 300 ms and then jump, which is the visible symptom interviewers want you to anticipate.

### Q15. How do offers reach a driver who is using another navigation app?

The driver app is alive in the background because of the location foreground service on Android or the location background mode on iOS, but its UI is not visible. Offers arrive on the socket and also as a high-priority FCM message or a time-sensitive APNs notification. On Android a native messaging service shows a heads-up notification with Accept and Decline actions; I do not rely on full-screen intents because since Android 14 that permission is granted by default only to calling and alarm apps. The Accept action is handled natively and posts an idempotent accept with the offer ID immediately, then opens the app. The deadline is enforced by the server, and the countdown uses a server clock offset. The server applies first valid accept wins and the client renders the snapshot it gets back.

### Q16. How do you authenticate native uploads when JavaScript is not running?

I do not hand the user's main refresh token to the native uploader. When the driver goes online, the backend issues a short-lived token scoped to location upload for that shift. JavaScript passes it to the native module, which stores it in the Keychain or an encrypted store, and the native side can refresh it through a narrow endpoint without JavaScript. If it cannot refresh, the module emits a health event and the server sees the driver go stale. This keeps the high-privilege session in one place and limits what a leaked upload token can do.

### Q17. MapKit, Google Maps, Mapbox or `expo-maps`?

I put the map behind our own component and choose per market and need. `react-native-maps` gives Apple Maps or Google Maps with Fabric support in current versions and is the quickest start. `expo-maps` uses Apple Maps on iOS and Google Maps on Android with a modern API, which is attractive in an Expo app, though I would check its maturity for a core surface. Mapbox brings powerful styling, vector tiles and offline packs across both platforms, at a licence cost and more SDK size. Whatever the choice, marker interpolation and camera behaviour live in our native component, and geocoding, autocomplete and routing go through a server proxy so keys stay off the device and providers can change without an app release.

### Q18. What would you monitor, and how would you know a release is bad?

The booking funnel and booking outcomes, including how often unknown resolved to an existing ride, which proves idempotency is working. Position freshness as display time minus the driver's recorded time. Socket connects and reconnects by market and network type. JS long tasks per tracking minute and dropped frames on the map screen. Driver location gap rate and battery per online hour, broken down by manufacturer and OS version. Live Activity token registration and push latency. And crucially, JavaScript error rate and crash-free sessions per OTA update ID as well as per binary version, with source maps uploaded for each. A bad OTA update shows up as a spike for one update ID, and I can stop its rollout or roll back within minutes; a bad binary needs a halted phased release and possibly a minimum supported version.

### Q19. A team proposes rewriting the tracking screen in a separate native screen instead of React Native. How do you decide?

I would ask what problem it solves. If the problem is marker smoothness or map memory, a native map component inside React Native solves it with far less cost: the screen's product logic stays shared and OTA-fixable. A full native screen makes sense if the screen is dominated by native SDK features that do not compose well as components, such as in-app turn-by-turn navigation, or if we already have a mature native implementation in a brownfield app. The cost is two implementations of trip UI, duplicated state wiring through a native bridge, slower iteration and no OTA fixes for that screen. I would prototype the native component approach first, measure frame drops and memory on the lowest tier devices, and only escalate to a native screen with evidence.

## Recap

- The server owns ride state; both apps apply versioned snapshots through one reducer and send idempotent intents.
- Draw the JavaScript and native line: native for anything that must run without JavaScript, at frame or sensor rate, or under OS lifecycle rules; JavaScript for product logic.
- Driver location is a native pipeline: Android foreground service of type location started from the tap, iOS background activity session, native buffer and uploader, shift-scoped token; JavaScript configures and displays.
- Marker motion is native interpolation driven by one target prop per fix; positions never live in a big screen's state.
- One persistent map under sheets derived from trip state; no navigation from socket handlers.
- Booking: synchronous persisted idempotency key, explicit fetch timeouts, jittered retries, an unknown outcome, recovery at startup that survives JavaScript reloads.
- Background status: Live Activity pushes on iOS, native FCM handling and Live Updates on Android 16 and later, no JS cold start per push.
- OTA: fingerprint runtime versions, staged rollouts, rollback by update, and reload only at safe points, never mid-ride or while online.
- Emerging markets: compact payloads, explicit timeouts, device tiers, App Bundles, testing on the real OEM devices.
