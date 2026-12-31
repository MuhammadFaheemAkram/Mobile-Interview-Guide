---
title: "Design a Ride-Hailing App: Passenger and Driver"
summary: Booking flow, live driver location, background tracking on iOS and Android, the ride state machine, idempotent requests, payments, poor connectivity, driver offers, safety, Add-to-App modularisation and incident handling.
level: senior
tags: [system-design, ride-hailing, location, realtime, websocket, state-machine, add-to-app]
checked: 2026-12-23
---

## Overview

> "Design the mobile apps for a ride-hailing service. A passenger opens the app, picks a destination, sees a price, requests a ride, watches the driver approach on a map, rides, and pays. A driver goes online, receives ride offers, accepts one, navigates to the pickup and the destination, and gets paid. Both apps are built in Flutter. Walk me through the client design."

This prompt is popular because it touches almost everything that is hard on mobile at once: continuous location in the background, low-latency realtime updates, a multi-party state machine that must stay consistent between two phones and a server, money, safety, and very unreliable networks (drivers spend their day moving through tunnels, underground car parks and weak cells). The two apps share a lot of infrastructure but have very different priorities: the passenger app optimises for conversion and trust, the driver app for reliability over an 8 to 10 hour shift and battery.

A strong answer designs both apps around one idea: **the server is the authority on ride state and matching; each app is a well-behaved, resilient view and sensor of that state**. The phones contribute location and user intents, and render what the server decides.

## Clarifying questions and requirements

### Questions that change the design

| Question | Why it matters | Assumption for this answer |
| --- | --- | --- |
| Fixed pricing or passenger-proposed price with driver counter-offers? | Bidding adds a realtime offer list on the passenger side and a negotiation screen for drivers | Fixed quote by default; I will show how bidding changes the design |
| Do we design both apps? | Driver app has background location, offers, navigation | Yes, both, sharing core packages |
| Payment methods? | Cash is still dominant in many markets; cards need tokenisation and 3DS | Cash, card, Apple Pay and Google Pay, wallet balance |
| Which markets and devices? | Low-end Android and 2G or 3G edges change payload and image choices | Global, including low-end Android with 2 to 3 GB RAM |
| Is any part native already? | Add-to-App changes engine lifecycle and module boundaries | Existing native shells, new features in Flutter via Add-to-App |
| Is scheduled booking in scope? | Adds reminders and server-side dispatch at a time | Out of scope |
| Do we own maps and routing? | Cost and SDK choice | Third-party maps SDK behind an abstraction, routing and ETA server side |

### Functional requirements

Passenger app:

1. Set pickup (current location or pin) and destination (search with autocomplete, recent places).
2. See ride options with price and pickup ETA.
3. Request a ride, see searching state, cancel.
4. See the assigned driver, car, plate, rating, live position and ETA.
5. Contact the driver through masked call or in-app chat.
6. Ride in progress with live route; share trip with a contact; emergency button.
7. Pay (cash, card, wallet), rate, tip, receipt.

Driver app:

1. Go online and offline; see demand hints.
2. Receive ride offers with pickup distance, estimated fare and an accept timeout.
3. Accept or decline; see "offer taken" if another driver won.
4. Navigate to pickup (in-app or handoff to an external navigation app), mark arrived, verify passenger (PIN), start trip, end trip.
5. Collect cash or see card payment result; earnings summary.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Offer delivery to driver | p95 under 2 s from dispatch decision to offer visible on screen when online |
| Driver position freshness on passenger map | under 5 s behind real time while tracking |
| Ride state consistency | Both apps converge on the server state within seconds of reconnecting; no duplicate rides |
| Driver battery | Measured per online hour on reference devices; budget agreed with product, for example single-digit percent per hour with screen off |
| Cold start passenger app | under 2 s to interactive map on a mid-range Android |
| Crash-free sessions | 99.9 percent or better; ANR rate under Play's bad-behaviour threshold |
| Data use | Driver location upload in the low hundreds of KB per hour |
| Availability | App remains usable during partial backend outages (degraded map, cached places) |

### Back-of-envelope numbers

Assumptions, to be adjusted with the interviewer:

- 2 million trips per day globally, peak around 60 trips started per second; at about 27 minutes from assignment to drop-off that is roughly 100 thousand live trips.
- 300 thousand drivers online at peak; about 100 thousand on a trip or en route, 200 thousand available.
- Location update cadence: **3 to 5 s while en route or on trip**, **5 to 15 s while available** depending on speed, **15 to 30 s when stationary**, nothing when offline.
- One location update in compact JSON is about 80 to 120 bytes (timestamp, latitude and longitude with 5 decimal places, which is about 1 m precision, heading, speed, accuracy). In protobuf it is about 30 to 40 bytes.
- Per driver on trip: 900 updates per hour at 4 s, so about 100 KB of payload per hour; with framing and TLS overhead roughly 150 to 250 KB per hour. Bandwidth is not the constraint; GPS, radio wake-ups and the screen are.
- Server ingest at peak: 100k drivers at 4 s plus 200k at 10 s is roughly 45 thousand location updates per second. That shapes the backend, but the client lesson is: send small, send adaptively, batch when offline.
- Passenger tracking: one inbound update every 3 to 5 s while the tracking screen is open; zero when backgrounded (push takes over for milestones).

### Out of scope

Matching and dispatch algorithms, pricing models, driver onboarding and document verification, map tile serving, fraud models. I will name them as backend boxes and define what the apps need from them.

## High-level architecture

```mermaid
flowchart TD
  subgraph PAX["Passenger app"]
    PB["feature_booking"]
    PT["feature_trip_tracking"]
    PP["feature_payments"]
    PS["feature_safety"]
  end
  subgraph DRV["Driver app"]
    DO["feature_offers"]
    DN["feature_navigation"]
    DE["feature_earnings"]
  end
  subgraph CORE["Shared core packages"]
    CR["core_realtime"]
    CL["core_location native plugin"]
    CM["core_maps abstraction"]
    CN["core_network"]
    CS["core_storage drift"]
    CA["core_analytics"]
    CD["core_design_system"]
  end
  PAX --> CORE
  DRV --> CORE
  CN --> GW["API gateway"]
  CR --> RTG["Realtime gateway"]
  CL --> LI["Location ingest"]
  GW --> RS["Ride service"]
  GW --> QS["Quote and pricing"]
  GW --> PAY["Payments"]
  RS --> DIS["Dispatch and matching"]
  LI --> DIS
  RS --> RTG
  RS --> PUSH["Push service to APNs and FCM"]
  CM --> MAPS["Maps SDK and tiles"]
```

Key points to say while drawing:

- **Ride service** owns the ride state machine. Both apps only send intents (request, cancel, accept, arrived, start, end) and render snapshots.
- **Realtime gateway** keeps one WebSocket per foreground app session and fans out ride events and driver positions for the rides a user is subscribed to.
- **Location ingest** accepts driver positions, from the WebSocket or batched HTTP, and feeds dispatch and the realtime gateway. Only the latest position is fanned out to the passenger.
- **Push service** sends milestone notifications when the app is not in the foreground, and high-priority offer notifications to drivers as a backup channel.
- **core_location** is a native plugin (Kotlin foreground service, Swift `CLLocationManager`) because it must keep working when the Flutter UI is not on screen.
- In an Add-to-App setup the native shell owns process-level services (location, push token, auth session) and Flutter features consume them through typed interfaces.

## How it works under the hood

### The booking flow

```mermaid
sequenceDiagram
  participant P as Passenger app
  participant G as API gateway
  participant Q as Quote service
  participant R as Ride service
  participant D as Dispatch
  participant DA as Driver app
  P->>G: POST quotes with pickup and destination
  G->>Q: price and ETA
  Q-->>P: quoteId, options, prices, expiresAt
  P->>G: POST rides with quoteId and clientRequestId
  G->>R: create ride if clientRequestId is new
  R-->>P: ride in searching state, version 1
  R->>D: find driver
  D->>DA: offer via socket and high priority push
  DA->>G: accept offer
  G->>R: assign driver if offer still open
  R-->>P: driver assigned, version 2, via socket or push
  R-->>DA: assignment confirmed
```

Details that matter:

1. **Quotes are server objects with an expiry** (for example 2 to 5 minutes). The ride request references `quoteId`, so the price the passenger saw is the price they are charged unless the trip itself changes, and the server can reject a stale quote with a specific error code that makes the client re-quote.
2. **The request carries a client-generated `clientRequestId`** (UUID v7), created when the user taps Request and persisted before the first network call. Retries reuse it. The server enforces uniqueness per passenger.
3. **A local "Requesting" state is shown at once**, as soon as the request is persisted, but the ride only exists once the server acknowledges it. If the server rejects the request, the UI goes back to the quote screen with an explanation. If the retries run out without an answer, the outcome is **unknown, not failed**: the UI says "Checking your request" and reads the active ride.
4. **The server enforces "one active ride per passenger"**. A second request with a different key while a ride is active returns a conflict with the existing ride, which the client adopts.

> [!NOTE]
> In a **bidding model** (passenger proposes a price, drivers counter), the searching screen becomes a live list of counter-offers, each with its own expiry. The passenger app subscribes to an offers channel for the ride, renders offers sorted by price and ETA, and accepting one is another idempotent intent. Offers can disappear (driver withdrew or took another ride), so the list is a server-driven set keyed by offer ID, not an append-only log.

### The ride state machine

The ride lifecycle is a finite state machine owned by the server:

```mermaid
flowchart LR
  S["searching"] --> A["driver_assigned"]
  S --> C["cancelled"]
  S --> N["no_drivers"]
  A --> R["driver_arrived"]
  A --> C
  A --> S
  R --> T["on_trip"]
  R --> C
  T --> F["completed"]
  F --> PD["paid"]
```

Rules for the clients:

- **Server-authoritative, snapshot-based sync.** Every ride has a monotonically increasing `version`. Every message about the ride (socket event, push payload, HTTP response) carries the full relevant snapshot or at least `status` and `version`. The client applies a snapshot only if its version is greater than the one it holds for the same ride, and drops a late snapshot of an earlier ride. This makes the client immune to duplicated, reordered or missed events.
- **Intents, not state writes.** The driver app sends "I have arrived", not "set status to arrived". The server validates the transition (you cannot start a trip that was cancelled a second ago) and returns the new snapshot or a conflict with the current one.
- **Sealed classes on the client.** The Dart model uses a sealed class per state with exactly the data valid in that state. `switch` exhaustiveness then guarantees every screen handles every state, including `unknown` for statuses added later.
- **Recovery on launch.** On cold start, both apps render the ride snapshot cached on disk, then call `GET /rides/active`. If the app was killed mid-trip, the user lands back in the trip. If the server returns no active ride while the cached one is unfinished, `GET /rides/{id}` gives its final state.

### Live driver location: choosing the transport

| Option | Latency | Battery and data | Complexity | Verdict |
| --- | --- | --- | --- | --- |
| HTTP polling by passenger every 3 to 5 s | Up to one interval plus request time | A request and possibly a radio wake-up per poll; wasted when nothing changed | Lowest | Fallback only |
| WebSocket | Sub-second push | One connection; small frames; heartbeats every 20 to 30 s | Reconnect, resume, auth refresh, load balancing long-lived connections | Default for foreground |
| SSE | Sub-second server to client | Similar to WebSocket for downstream | Upstream still needs HTTP | Reasonable for passenger tracking only |
| MQTT over TCP or WebSocket | Sub-second | Very small headers, QoS levels, designed for flaky networks | Needs a broker, topic ACLs, separate auth model | Strong for driver uploads at very large scale |
| gRPC bidirectional streaming | Sub-second | Efficient protobuf | Needs HTTP/2 end to end, more tooling | Good if the company already runs gRPC to mobile |

My choice: one **WebSocket per foreground session** in both apps for ride events and passenger-side positions; driver positions go over the same socket when it is up and fall back to **batched HTTP uploads** when it is not. MQTT is a perfectly good answer if the company already operates a broker; the important part is the semantics: latest-value-wins for location (QoS 0 is fine because the next update supersedes a lost one), at-least-once with de-duplication for state changes.

**Adaptive frequency on the driver side** (assumptions, all controlled by remote config):

| Driver mode | Interval | Distance filter | Accuracy |
| --- | --- | --- | --- |
| Offline | none | none | none |
| Available, moving | 5 to 10 s | 20 to 30 m | High accuracy |
| Available, stationary | 15 to 30 s | 50 m | Balanced |
| En route to pickup | 3 to 5 s | 10 m | High accuracy |
| On trip | 3 to 5 s | 10 m | High accuracy, navigation activity type |
| Battery saver or below 15 percent | interval doubled | larger | Balanced while available; unchanged en route and on trip |

A parked driver may not move past the distance filter for minutes, so "still online" is a separate heartbeat, not the arrival of fixes.

**Batching when offline**: the native location module keeps a ring buffer (for example the last 10 minutes of points) in a small on-disk store. When the connection returns it uploads them in one batch and deletes only what the server acknowledged; the server drops points it already has, because a batch that timed out is sent again. The server uses the batch for trip distance and fare calculation and only fans out the newest point to the passenger. This avoids the passenger's marker replaying ten minutes of history.

### Interpolation and marker animation on the passenger map

Updates every 4 s make a marker jump. Users read a jumping car as "the app is broken". The client smooths it:

1. **Animate from the currently displayed position to the new one** over roughly the expected interval (the gap between the two fixes' `recordedAt` device timestamps, clamped to 0.5 to 6 s). The car is then always slightly behind reality, which is fine and much better than jumping.
2. **Interpolate heading along the shortest arc** so a car turning from 350 to 10 degrees rotates 20 degrees, not 340.
3. **Drop out-of-order points** by the sequence number the server adds per ride. The driver's clock is good only for spacing: it can jump, and a re-dispatched ride has a new driver with another clock.
4. **Teleport on large gaps**: if the gap is above about 15 s or the distance above about 500 m, jump instead of animating a car through buildings.
5. **Snap to road server side** (map matching) rather than on the device: the server has the road graph and can smooth GPS noise for everyone.
6. **Short dead reckoning**: if the next update is late, continue along the current heading and speed for at most one interval, then stop. Never extrapolate far.
7. **Throttle rendering**: with `google_maps_flutter`, each marker update crosses into the native map through the platform view's channel. Updating it at 60 Hz for several markers is wasteful. Ten to fifteen updates per second looks smooth for a car on a city-scale map. Alternatives are a native-side animation (some SDKs animate marker positions natively) or drawing the car as a Flutter overlay positioned from the map's projection, which gives full frame-rate control but must stay in sync with map gestures.

> [!WARNING]
> Platform-view maps are expensive. Keep **one long-lived map widget** across the passenger journey and change its contents, rather than pushing new routes that each create their own map. Recreating the map on every screen costs hundreds of milliseconds and memory each time, and on Android it can cause visible flicker.

### Background location on iOS and Android

This is where many designs are wrong. State the two platforms separately.

**iOS (driver app):**

- Request **When In Use** first; request **Always** only if a feature truly needs location when the app was not started by the user (for example relaunch after termination while online). Many driver apps can work with When In Use plus the location background mode, because location updates started in the foreground continue in the background with the system location indicator.
- Enable the `location` background mode (`UIBackgroundModes`), set `allowsBackgroundLocationUpdates = true` while online, `pausesLocationUpdatesAutomatically = false` while online, `activityType = .automotiveNavigation`, and show the background location indicator so drivers know they are being tracked. Core Location has a distance filter but no interval setting, so the native module applies the intervals of the table itself.
- iOS 17 added `CLLocationUpdate.liveUpdates()` and `CLBackgroundActivitySession`, a more modern way to keep receiving updates in the background; the classic `CLLocationManager` delegate still works.
- **Significant-change location service** (roughly 500 m granularity) is low power and can relaunch a terminated app in the background; useful to restore an online driver session, useless for live tracking.
- If the app is terminated while the driver is online, the server must notice through missing heartbeats and set the driver offline after a timeout (for example 60 to 120 s), and the passenger sees a "connection with driver lost" state rather than a frozen car.

**Android (driver app):**

- While online, run a **foreground service** with `android:foregroundServiceType="location"`, the `FOREGROUND_SERVICE` and (Android 14+) `FOREGROUND_SERVICE_LOCATION` permissions, and an ongoing notification ("You are online").
- Start the service **while the app is visible** (the Go Online tap). Since Android 12 apps generally cannot start foreground services from the background, and a location foreground service started from the foreground does not need `ACCESS_BACKGROUND_LOCATION`. Asking for background location triggers a separate settings flow on Android 11+ and a Play Console declaration, so avoid it unless needed.
- Return `START_NOT_STICKY`. A sticky restart happens from the background, where the service gets no location without background location permission, so the driver would look online and report nothing. Let the server notice the missing heartbeats and invite the driver back with a notification.
- On Android 13+, request `POST_NOTIFICATIONS`; without it the service still runs but its notification is hidden from the drawer, and offer notifications will not show.
- Use the Fused Location Provider with `Priority.PRIORITY_HIGH_ACCURACY`, an interval and a minimum update distance from the policy table.
- Doze and app standby do not stop a foreground service, but some manufacturers add aggressive battery managers. Detect it (location gaps while the service is supposedly running), guide drivers to exempt the app, and measure gaps per manufacturer.

**Flutter-specific decision**: the location pipeline (subscribe, buffer, upload) lives in **native code**, with Dart controlling it through a typed interface (Pigeon, or direct FFIgen and JNIgen bindings). The reasons: it must survive the Flutter UI being detached (the driver swipes the app away while the service keeps running), iOS may relaunch the app in the background for a location event, and uploading from native avoids spinning up a Flutter engine just to post a coordinate. Dart receives the stream for display and decides policy (mode changes, intervals from remote config).

> [!SENIOR]
> Saying "we use the geolocator package with a background flag" is a junior answer for a driver app. The senior answer separates **policy** (in Dart, remotely configurable, testable) from **mechanism** (in native code, tied to OS lifecycle), explains why, and describes how you detect when the OS or the manufacturer silently stopped the mechanism.

**Passenger app**: no background location. It needs location in the foreground for pickup and for trip sharing; while backgrounded, milestones come by push and, on iOS, a **Live Activity** on the lock screen updated through ActivityKit push notifications. On Android, an ongoing notification serves the same purpose, and Android 16 adds progress-centric notification styles suited to trip progress.

### Maps SDK abstraction

Define a small Dart interface the features depend on, and implement it per provider:

- `MapView` widget factory, `moveCamera`, `fitBounds`, `setMarkers`, `setPolyline`, `screenToLatLng` and reverse, and a stream of camera movements.
- Implementations: Google Maps, Mapbox, and a regional provider where Google is unavailable or expensive (for example Huawei devices without Google services). Selection by remote config and device capability.
- Geocoding, autocomplete, routing and ETA are **server-side proxies**, not direct SDK calls from the app. This keeps API keys off the device, lets you cache popular places, switch providers without a release, and apply quotas.
- Cost control: place autocomplete is billed per session in most providers, so debounce input (250 to 300 ms), use session tokens where the provider supports them, and show recent and saved places first.

### ETA and fare

- The **quote** returns options (economy, comfort, XL), each with price or price range, pickup ETA and the quote expiry.
- The **pickup ETA** after assignment comes from the server with each driver position update or every 15 to 30 s; the client counts down between updates and shows "about 3 min" rather than seconds to avoid jumpy numbers.
- **Fare on trip** is computed server side from the location trace; the client shows the quoted price or a running estimate if the product uses metered pricing. Never compute the final fare on the device.

### Push notifications versus in-app realtime

| Event | App in foreground | App in background or killed |
| --- | --- | --- |
| Driver position | Socket, every 3 to 5 s | Not sent; Live Activity or ongoing notification shows ETA |
| Driver assigned, arrived, trip started, completed | Socket event, in-app UI | Push notification, then fetch active ride on open |
| Offer to driver | Socket event with sound | High-priority push as backup; offer screen on tap |
| Chat message | Socket | Push |
| Receipt | In-app | Push and email |

Rules: every push and socket event carries an **event ID and the ride version**, so the client de-duplicates when the same event arrives by both channels. A push never contains the only copy of anything important; it is a hint to fetch. Payloads stay well under the 4 KB limits of APNs and FCM.

### Payments

- **Card data never touches our servers or our Dart code** in raw form. Use the payment provider's SDK sheet or hosted fields to tokenise, which keeps the app out of most PCI scope. Support 3-D Secure challenges, which the SDK presents.
- **Apple Pay and Google Pay** through the provider for one-tap checkout.
- **Authorisation at request, capture at completion**: the server places a hold for the quoted amount when the ride is requested or assigned, and captures the final amount at the end. Failures after the trip (card declined at capture) become a debt on the account settled at the next ride, not a blocking error during the trip.
- **Cash**: the driver confirms the cash amount; the server reconciles commissions.
- **Payment state is server-driven** like ride state; the client shows "payment pending", "paid", "action required" from snapshots.
- Tips and payment-method changes after the trip are idempotent intents with their own keys.

### Poor connectivity and reconnection

The connection layer is a small state machine: `connecting`, `connected`, `waitingToRetry`, `closed`.

- **Backoff with full jitter**: wait a random time between 0 and `min(cap, base * 2^attempt)`, with base 1 s and cap 30 s. Jitter prevents a reconnect storm when a gateway restarts and a million clients reconnect at once.
- **Heartbeats**: application-level ping every 20 to 25 s, reconnect if no frame for about 45 s. Mobile networks and NATs silently drop idle connections, and TCP will not tell you for minutes.
- **Resume**: the client sends the last sequence number it processed; the gateway replays missed ride events if it still has them, or tells the client to fetch a snapshot. For location there is nothing to replay; the next update is the truth.
- **Snapshot on reconnect**: after any reconnect, fetch `GET /rides/active`. Snapshots plus versions make the result correct regardless of what was missed.
- **Network change**: listen for connectivity changes and reconnect immediately on a transition (Wi-Fi to cellular), rather than waiting for the heartbeat to fail.
- **Foreground only**: close the socket a few seconds after the app goes to the background on the passenger side; push takes over. The driver app keeps its native upload path running in the foreground service.
- **UI**: a thin "Reconnecting" banner after 3 to 5 s of disconnection, not instantly, to avoid flicker. Last known driver position is shown with an age indicator.

### Idempotent ride requests

The full pattern:

1. User taps Request. The app creates `clientRequestId`, writes a `PendingRideRequest` row (quote ID, options, key, createdAt) to the local DB, and shows "Requesting". A second tap joins the attempt in progress.
2. The request is sent with the key. On timeout or 5xx, it retries with backoff, same key, for up to about 30 to 60 s. After that the outcome is unknown: the row stays, the UI says "Checking your request", and step 4 settles it.
3. The server stores the key with the created ride. A retry with the same key returns the same ride, not a new one.
4. If the app is killed in between, on next launch (and on every return to the foreground) it finds the pending row, calls `GET /rides/active` first, and only resends if no active ride exists. The key makes the resend safe either way.
5. Pending rows older than the quote expiry are discarded and the user is told the request did not go through.

### Driver app specifics

- **Offer delivery**: offers arrive on the socket when the app is foregrounded and as a high-priority FCM data message or APNs alert as backup, de-duplicated by offer ID. The offer screen shows pickup distance, estimated fare and a countdown.
- **Accept timeout** (for example 10 to 20 s) is **server-authoritative**. The client displays the countdown using a server-time offset computed from response timestamps, not the device clock, which drivers sometimes set wrong. When the timer ends, the client stops accepting taps, but the server is the one that decides whether an accept arrived in time.
- **Accept is a race**: in broadcast dispatch several drivers can see the same offer. The server applies first-valid-accept-wins. The losing driver sees "Ride taken by another driver" within a second.
- **Navigation handoff**: two options. In-app turn-by-turn with a navigation SDK keeps the driver in the app (better offer handling, more control, higher cost and app size). Handoff to an external app via deep links (Google Maps navigation intent, Waze URL, Apple Maps URL) is cheaper and familiar to drivers, but the driver app is then in the background: the foreground service and its notification keep location flowing, and the next offer must be delivered by notification. On Android some apps add a floating "return to app" bubble, which needs the overlay permission and careful UX.
- **Long shifts**: avoid memory growth over hours (bounded caches, no accumulating listeners), keep the screen-on wake lock only while on the trip screen, and support dark mode for night driving.

### Safety features

- **Share trip**: a server-generated link with live status for a trusted contact; expires after the trip.
- **Emergency button**: calls the local emergency number through the dialer and simultaneously sends ride ID, location and driver details to the safety team. It must work with poor connectivity, so it sends via HTTP with retries and via SMS fallback where supported.
- **PIN verification** at pickup to prevent riders entering the wrong car.
- **Masked phone numbers** through a proxy service; in-app chat as alternative.
- **Route deviation and long stop detection** server side, triggering an in-app check ("Is everything OK?").
- **Driver identity checks** (periodic selfie verification) on the driver side.
- **Audio recording** only where legal, with explicit consent, encrypted locally and uploaded only when a report is filed.

### Modularisation and Add-to-App

With native shells and Flutter features:

- **Engine strategy**: one pre-warmed, cached `FlutterEngine` started early (after first native frame) so opening a Flutter screen costs no engine boot. If several Flutter surfaces must exist at once, a `FlutterEngineGroup` lets additional engines share resources and start faster than standalone engines. Each engine has its own isolate, so state is not shared between them automatically.
- **Who owns what**: the native shell owns process-level services (auth session, push token, location service, analytics session) and exposes them to Flutter via typed interfaces. Flutter features own their UI and feature state. Never duplicate auth refresh logic in both worlds; one side owns it and the other asks.
- **Navigation across the boundary**: define a route contract (string route plus typed arguments) for native-to-Flutter and Flutter-to-native navigation; `go_router` handles routes inside Flutter.
- **Contract versioning**: Pigeon or FFIgen and JNIgen generated interfaces live in a shared package with a version; native and Flutter changes to the contract ship in the same release train.
- **Package layout**: feature packages (`feature_booking`, `feature_offers`) depend on core packages (`core_realtime`, `core_maps`), never on each other. Shared contracts go through a thin `*_api` package. A pub workspace or Melos manages the monorepo.

### Observability and incident handling

Metrics, all segmented by app version, OS version, device class, country and network type:

| Area | Metric |
| --- | --- |
| Funnel | Quote shown, request sent, request acknowledged, driver assigned, pickup, completed |
| Realtime | Socket connect success rate, reconnects per session hour, time disconnected per session |
| Offers | Server dispatch to client displayed latency (offer carries server timestamp, client reports display time), accept latency, timeouts |
| Location | Upload lag (device timestamp to ingest), gaps longer than 30 s while online, accuracy distribution, per-manufacturer gap rate |
| Battery | Battery drop per online hour from sampled devices |
| Stability | Crash-free sessions, ANR rate, OOM kills on long shifts |
| Payments | Authorisation failures, 3DS abandonment, capture failures |

Incident handling patterns:

- **Kill switches** in remote config: disable marker animation, lower location frequency, switch map provider, disable a new feature.
- **Reconnect storm** after a gateway outage: jittered backoff on clients, connection rate limiting and `Retry-After` on the gateway, and the ability to raise the backoff cap remotely.
- **Bad release**: halt the staged rollout, flip the feature flag, and if the binary itself is broken, use the minimum supported version mechanism for that version only.
- Client logs for a specific ride (state transitions, socket events, location gaps) are uploaded on demand when a support ticket is opened, with consent and PII scrubbing.

### Testing and rollout

- **State machine tests**: table-driven tests for every snapshot sequence, including duplicates and out-of-order versions.
- **Location replay**: a fake location source that replays recorded GPX or JSON tracks at real or accelerated speed, used in unit tests of policy, in integration tests, and in internal builds for field demos.
- **Network chaos**: an interceptor that injects latency, drops and disconnects in debug builds; test reconnect and resume.
- **Permissions and notifications**: Patrol integration tests for granting location and notification permissions and tapping an offer notification.
- **Field tests** in each new market on popular low-end devices; dogfood driver builds with internal fleets.
- **Rollout**: flags per country, staged store rollout, and server-side gates (for example new dispatch protocol only for clients that declare the capability).

## Code examples

### Ride state as sealed classes with versioned snapshots

```dart
// Server snapshot as received from HTTP, socket or push.
final class RideSnapshot {
  const RideSnapshot({
    required this.rideId,
    required this.requestedAt,
    required this.version,
    required this.status,
    this.driver,
    this.etaSeconds,
    this.fareMinor,
    this.currency,
    this.cancelReason,
  });

  final String rideId;
  final DateTime requestedAt; // server time; tells an earlier ride from a later one
  final int version; // strictly increasing per ride, assigned by the server
  final String status; // wire value, may be unknown to this app version
  final DriverInfo? driver;
  final int? etaSeconds;
  final int? fareMinor; // minor units of [currency], never a double
  final String? currency; // for example 'PKR'
  final String? cancelReason;
}

final class DriverInfo {
  const DriverInfo({required this.name, required this.plate, required this.car});
  final String name;
  final String plate;
  final String car;
}

// Each state carries only the data that is valid in that state.
sealed class RideState {
  const RideState();
  String? get rideId;
}

final class NoActiveRide extends RideState {
  const NoActiveRide();
  @override
  String? get rideId => null;
}

final class Searching extends RideState {
  const Searching(this.rideId);
  @override
  final String rideId;
}

final class NoDrivers extends RideState {
  const NoDrivers(this.rideId);
  @override
  final String rideId;
}

final class DriverAssigned extends RideState {
  const DriverAssigned(this.rideId, this.driver, this.etaSeconds);
  @override
  final String rideId;
  final DriverInfo driver;
  final int? etaSeconds; // null while the server has no estimate
}

final class DriverArrived extends RideState {
  const DriverArrived(this.rideId, this.driver);
  @override
  final String rideId;
  final DriverInfo driver;
}

final class OnTrip extends RideState {
  const OnTrip(this.rideId, this.driver);
  @override
  final String rideId;
  final DriverInfo driver;
}

final class Completed extends RideState {
  const Completed(this.rideId, this.fareMinor, this.currency);
  @override
  final String rideId;
  final int? fareMinor; // null until the server has calculated the final fare
  final String? currency;
}

final class Cancelled extends RideState {
  const Cancelled(this.rideId, this.reason);
  @override
  final String rideId;
  final String reason;
}

// Unknown status from a newer server: render a safe generic screen.
final class UnknownRideState extends RideState {
  const UnknownRideState(this.rideId);
  @override
  final String rideId;
}

RideState toRideState(RideSnapshot s) => switch (s.status) {
      'searching' => Searching(s.rideId),
      'no_drivers' => NoDrivers(s.rideId),
      'driver_assigned' when s.driver != null =>
        DriverAssigned(s.rideId, s.driver!, s.etaSeconds),
      'driver_arrived' when s.driver != null => DriverArrived(s.rideId, s.driver!),
      'on_trip' when s.driver != null => OnTrip(s.rideId, s.driver!),
      'completed' || 'paid' => Completed(s.rideId, s.fareMinor, s.currency),
      'cancelled' => Cancelled(s.rideId, s.cancelReason ?? 'unknown'),
      _ => UnknownRideState(s.rideId),
    };

/// Keeps the newer snapshot. Duplicates and reordered deliveries from
/// socket, push and HTTP become harmless. Versions are per ride, so two
/// different rides are compared by when they were requested: a new ride
/// replaces a finished one, and late news about the old ride is dropped.
RideSnapshot reduce(RideSnapshot? current, RideSnapshot incoming) {
  if (current == null) return incoming;
  final isNewer = current.rideId == incoming.rideId
      ? incoming.version > current.version
      : incoming.requestedAt.isAfter(current.requestedAt);
  return isNewer ? incoming : current;
}
```

### Exposing the active ride with Riverpod

```dart
import 'package:flutter_riverpod/flutter_riverpod.dart';

abstract interface class RideRepository {
  /// The last snapshot saved on disk, so a cold start shows the trip at once.
  Future<RideSnapshot?> cachedRide();

  /// Merges HTTP snapshot on start, socket events and push hints,
  /// and emits every snapshot it sees, in arrival order.
  Stream<RideSnapshot> watchActiveRide();
  Future<void> cancel(String rideId, {required String idempotencyKey});
}

final rideRepositoryProvider = Provider<RideRepository>(
  (ref) => throw UnimplementedError('overridden in main and in tests'),
);

// The reducer turns an unreliable event stream into a consistent state.
final activeRideProvider = StreamProvider<RideState>((ref) async* {
  final repo = ref.watch(rideRepositoryProvider);
  var current = await repo.cachedRide();
  yield current == null ? const NoActiveRide() : toRideState(current);
  await for (final snapshot in repo.watchActiveRide()) {
    final next = reduce(current, snapshot);
    if (!identical(next, current)) {
      current = next;
      yield toRideState(next);
    }
  }
});
```

Screens then switch exhaustively:

```dart
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

class TripScreen extends ConsumerWidget {
  const TripScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final ride = ref.watch(activeRideProvider);
    return ride.when(
      loading: () => const Center(child: CircularProgressIndicator()),
      error: (e, _) => const Center(child: Text('Could not load your ride')),
      data: (state) => switch (state) {
        NoActiveRide() => const Text('Where to?'),
        Searching() => const Text('Finding you a driver'),
        NoDrivers() => const Text('No drivers nearby. Try again?'),
        DriverAssigned(:final driver, etaSeconds: final eta?) =>
          Text('${driver.name} arrives in about ${(eta / 60).ceil()} min'),
        DriverAssigned(:final driver) => Text('${driver.name} is on the way'),
        DriverArrived(:final driver) => Text('${driver.name} has arrived'),
        OnTrip() => const Text('On your way'),
        // The fare goes through a formatter that knows the currency's digits.
        Completed() => const Text('Trip complete'),
        Cancelled(:final reason) => Text('Ride cancelled: $reason'),
        UnknownRideState() => const Text('Updating your ride'),
      },
    );
  }
}
```

### Idempotent ride request that survives process death

```dart
import 'dart:async';
import 'dart:math';

import 'package:uuid/uuid.dart';

final class PendingRideRequest {
  const PendingRideRequest({
    required this.clientRequestId,
    required this.quoteId,
    required this.createdAt,
    required this.quoteExpiresAt,
  });

  final String clientRequestId;
  final String quoteId;
  final DateTime createdAt;
  final DateTime quoteExpiresAt;
}

abstract interface class PendingRequestStore {
  Future<void> save(PendingRideRequest request); // durable, e.g. a drift table
  Future<PendingRideRequest?> load();
  Future<void> clear();
}

abstract interface class RidesApi {
  /// Throws [TransientError] for no connection, timeouts, 408, 429 and 5xx,
  /// [ConflictError] when another ride is active (carrying that ride), and
  /// [RejectedError] for a final answer such as an expired quote.
  Future<RideSnapshot> createRide({
    required String quoteId,
    required String clientRequestId,
  });
  Future<RideSnapshot?> fetchActiveRide();
}

final class TransientError implements Exception {}

final class ConflictError implements Exception {
  ConflictError(this.activeRide);
  final RideSnapshot activeRide;
}

final class RejectedError implements Exception {
  RejectedError(this.code);
  final String code;
}

class RideRequester {
  RideRequester(this._api, this._store);

  final RidesApi _api;
  final PendingRequestStore _store;
  final _random = Random();

  Future<RideSnapshot?>? _inFlight;

  /// A second tap joins the attempt in progress instead of creating a new key.
  Future<RideSnapshot> request(String quoteId, DateTime quoteExpiresAt) async {
    while (true) {
      final ride = await _joinOrStart(() async {
        // Settle an earlier unknown outcome first: never a second key beside it.
        final earlier = await _resolveLeftover();
        if (earlier != null) return earlier;
        // Persist intent BEFORE the network call, so a crash cannot lose the key.
        final pending = PendingRideRequest(
          clientRequestId: const Uuid().v7(),
          quoteId: quoteId,
          createdAt: DateTime.now(),
          quoteExpiresAt: quoteExpiresAt,
        );
        await _store.save(pending);
        return _send(pending);
      });
      if (ride != null) return ride; // null: it joined a check that found nothing
    }
  }

  /// Called on cold start and on every return to the foreground: finish or
  /// discard a request left by a killed process or an unknown outcome.
  Future<RideSnapshot?> resumePending() => _joinOrStart(_resolveLeftover);

  Future<RideSnapshot?> _joinOrStart(Future<RideSnapshot?> Function() attempt) =>
      _inFlight ??= attempt().whenComplete(() {
        _inFlight = null;
      });

  Future<RideSnapshot?> _resolveLeftover() async {
    final pending = await _store.load();
    if (pending == null) return null;
    final active = await _api.fetchActiveRide();
    if (active != null) {
      await _store.clear();
      return active; // the earlier attempt reached the server
    }
    if (DateTime.now().isAfter(pending.quoteExpiresAt)) {
      await _store.clear();
      return null; // tell the user the request did not go through
    }
    return _send(pending); // same key: safe even if the first attempt landed
  }

  Future<RideSnapshot> _send(PendingRideRequest pending) async {
    final deadline = DateTime.now().add(const Duration(seconds: 45));
    var attempt = 0;
    while (true) {
      try {
        final ride = await _api.createRide(
          quoteId: pending.quoteId,
          clientRequestId: pending.clientRequestId,
        );
        await _store.clear();
        return ride;
      } on ConflictError catch (e) {
        await _store.clear();
        return e.activeRide; // adopt the ride that already exists
      } on RejectedError {
        await _store.clear(); // no ride was created: re-quote or show why
        rethrow;
      } on TransientError {
        attempt++;
        // Full jitter: random delay up to an exponential cap of 8 s.
        final capMs = 500 * pow(2, min(attempt, 4)).toInt();
        await Future<void>.delayed(
          Duration(milliseconds: _random.nextInt(capMs) + 1),
        );
        // Past the deadline the outcome is UNKNOWN, not failed: the row stays for
        // resumePending() and the UI says "Checking your request". Checked after the
        // delay, so a phone that slept does not send a stale request on waking.
        if (DateTime.now().isAfter(deadline)) rethrow;
      }
    }
  }
}
```

### Realtime client with heartbeat, backoff and resume

```dart
import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:web_socket_channel/io.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

enum ConnectionStatus { connecting, connected, waitingToRetry, closed }

class RealtimeClient {
  RealtimeClient({required this.endpoint, required this.accessToken});

  final Uri endpoint;
  final Future<String> Function() accessToken; // refreshes if expired

  final _events = StreamController<Map<String, Object?>>.broadcast();
  final _status = StreamController<ConnectionStatus>.broadcast();
  final _random = Random();

  WebSocketChannel? _channel;
  StreamSubscription<dynamic>? _subscription;
  Timer? _heartbeat;
  Timer? _retry;
  int _attempt = 0;
  int _lastSeq = 0; // last server sequence number we processed
  bool _wanted = false;
  int _generation = 0; // a newer connect, reconnect or stop outdates older ones
  DateTime _lastFrame = DateTime.now();

  Stream<Map<String, Object?>> get events => _events.stream;
  Stream<ConnectionStatus> get status => _status.stream;

  void start() {
    if (_wanted) return;
    _wanted = true;
    _connect();
  }

  Future<void> stop() async {
    _wanted = false;
    _generation++;
    _retry?.cancel();
    _status.add(ConnectionStatus.closed);
    await _teardown();
  }

  Future<void> dispose() async {
    await stop();
    await _events.close();
    await _status.close();
  }

  /// Call on connectivity changes to skip the backoff wait.
  void reconnectNow() {
    if (!_wanted) return;
    _retry?.cancel();
    _attempt = 0;
    final generation = ++_generation;
    _teardown().then((_) {
      if (generation == _generation) _connect();
    });
  }

  void send(Map<String, Object?> message) =>
      _channel?.sink.add(jsonEncode(message));

  Future<void> _connect() async {
    final generation = ++_generation;
    _status.add(ConnectionStatus.connecting);
    try {
      final token = await accessToken();
      if (generation != _generation) return; // stopped or replaced while waiting
      final channel = IOWebSocketChannel.connect(
        endpoint,
        headers: {'Authorization': 'Bearer $token'}, // not in the URL: URLs get logged
        connectTimeout: const Duration(seconds: 10),
      );
      await channel.ready; // throws if the handshake fails
      if (generation != _generation) {
        await channel.sink.close(); // never leave a second socket open
        return;
      }
      _channel = channel;
      _lastFrame = DateTime.now();
      _status.add(ConnectionStatus.connected);
      // Ask the gateway to replay anything after the last event we saw.
      send({'type': 'resume', 'lastSeq': _lastSeq});
      _subscription = channel.stream.listen(
        _onFrame,
        onError: (_) => _onDisconnected(),
        onDone: _onDisconnected,
      );
      _heartbeat = Timer.periodic(const Duration(seconds: 20), (_) {
        if (DateTime.now().difference(_lastFrame) > const Duration(seconds: 45)) {
          _onDisconnected(); // silent NAT drop: TCP did not tell us
        } else {
          send({'type': 'ping'});
        }
      });
    } catch (_) {
      if (generation == _generation) _reconnectLater();
    }
  }

  void _onFrame(dynamic frame) {
    _lastFrame = DateTime.now();
    // Reset only now: a gateway that accepts and then drops us must not cause a tight loop.
    _attempt = 0;
    final Map<String, Object?> message;
    try {
      message = jsonDecode(frame as String) as Map<String, Object?>;
    } catch (_) {
      return; // log it; one bad frame must not break the ones after it
    }
    final seq = (message['seq'] as num?)?.toInt();
    if (seq != null) {
      if (seq <= _lastSeq) return; // duplicate after resume
      _lastSeq = seq;
    }
    if (message['type'] == 'resync_required') {
      // Gateway no longer has the gap: repositories fetch snapshots.
      _lastSeq = 0;
    }
    if (message['type'] != 'pong') _events.add(message);
  }

  void _onDisconnected() {
    if (_channel == null) return; // already handled
    _reconnectLater();
  }

  void _reconnectLater() {
    final generation = ++_generation;
    _teardown().then((_) {
      if (generation == _generation) _scheduleRetry();
    });
  }

  void _scheduleRetry() {
    _status.add(ConnectionStatus.waitingToRetry);
    _attempt++;
    // The inner min matters: 1000 * 2^54 overflows to a negative number, and
    // nextInt would throw after some 13 minutes offline.
    final capMs = min(30000, 1000 * pow(2, min(_attempt, 5)).toInt());
    final delay = Duration(milliseconds: _random.nextInt(capMs) + 1);
    _retry = Timer(delay, _connect);
  }

  Future<void> _teardown() async {
    _heartbeat?.cancel();
    _heartbeat = null;
    final subscription = _subscription;
    final channel = _channel;
    _subscription = null;
    _channel = null;
    await subscription?.cancel();
    await channel?.sink.close();
  }
}
```

### Adaptive location policy (Dart side, sent to the native module)

```dart
enum DriverMode { offline, available, enRouteToPickup, onTrip }

final class LocationPolicy {
  const LocationPolicy({
    required this.interval,
    required this.minDistanceMeters,
    required this.highAccuracy,
  });

  static const off = LocationPolicy(
    interval: Duration.zero,
    minDistanceMeters: 0,
    highAccuracy: false,
  );

  final Duration interval;
  final double minDistanceMeters;
  final bool highAccuracy;
}

LocationPolicy policyFor({
  required DriverMode mode,
  required bool stationary, // from activity recognition or speed
  required bool batterySaver,
  required int onTripIntervalMs, // remote config, e.g. 4000
}) {
  final base = switch (mode) {
    DriverMode.offline => LocationPolicy.off,
    DriverMode.available when stationary => const LocationPolicy(
        interval: Duration(seconds: 20), minDistanceMeters: 50, highAccuracy: false),
    DriverMode.available => const LocationPolicy(
        interval: Duration(seconds: 8), minDistanceMeters: 25, highAccuracy: true),
    DriverMode.enRouteToPickup || DriverMode.onTrip => LocationPolicy(
        interval: Duration(milliseconds: onTripIntervalMs),
        minDistanceMeters: 10,
        highAccuracy: true),
  };
  if (!batterySaver || mode == DriverMode.offline) return base;
  return LocationPolicy(
    interval: base.interval * 2,
    minDistanceMeters: base.minDistanceMeters * 2,
    // Keep accuracy while a passenger is waiting or on board.
    highAccuracy: base.highAccuracy && mode != DriverMode.available,
  );
}
```

### Smooth marker movement

```dart
import 'dart:math';

final class GeoPoint {
  const GeoPoint(this.lat, this.lng);
  final double lat;
  final double lng;
}

final class DriverFix {
  const DriverFix(this.seq, this.position, this.bearing, this.recordedAt);
  final int seq; // set by the server, increasing per ride
  final GeoPoint position;
  final double bearing; // degrees 0..360
  final DateTime recordedAt; // driver's device time, used only for spacing
}

double distanceMeters(GeoPoint a, GeoPoint b) {
  const earthRadius = 6371000.0;
  double rad(double d) => d * pi / 180;
  final dLat = rad(b.lat - a.lat);
  final dLng = rad(b.lng - a.lng);
  final h = sin(dLat / 2) * sin(dLat / 2) +
      cos(rad(a.lat)) * cos(rad(b.lat)) * sin(dLng / 2) * sin(dLng / 2);
  return 2 * earthRadius * asin(sqrt(h));
}

/// Shortest-arc interpolation: 350 -> 10 turns 20 degrees, not 340.
double lerpBearing(double from, double to, double t) {
  final delta = ((to - from + 540) % 360) - 180;
  return (from + delta * t) % 360;
}

final class MarkerSegment {
  const MarkerSegment(this.from, this.to, this.fromBearing, this.toBearing, this.duration);
  final GeoPoint from;
  final GeoPoint to;
  final double fromBearing;
  final double toBearing;
  final Duration duration; // Duration.zero means jump

  ({GeoPoint position, double bearing}) at(double t) {
    if (duration == Duration.zero) return (position: to, bearing: toBearing);
    return (
      position: GeoPoint(
        from.lat + (to.lat - from.lat) * t,
        from.lng + (to.lng - from.lng) * t, // fine at city scale
      ),
      bearing: lerpBearing(fromBearing, toBearing, t),
    );
  }
}

class MarkerTrack {
  DriverFix? _last;
  MarkerSegment? _segment;

  /// Returns the animation segment for a new fix, or null to ignore it.
  /// [progress] is the running animation's value, so a fix that arrives early
  /// starts from where the car is drawn, not from where it was heading.
  MarkerSegment? onFix(DriverFix fix, {required double progress}) {
    final last = _last;
    if (last != null && fix.seq <= last.seq) return null; // out of order or duplicate
    _last = fix;
    final shown = _segment?.at(progress);
    final from = shown?.position ?? fix.position;
    final gap =
        last == null ? Duration.zero : fix.recordedAt.difference(last.recordedAt);
    final far = distanceMeters(from, fix.position) > 500;
    // Zero or negative: first fix, or the driver's clock jumped back.
    final unusable = gap <= Duration.zero || gap > const Duration(seconds: 15);
    final duration = (far || unusable)
        ? Duration.zero // teleport instead of driving through buildings
        : Duration(milliseconds: gap.inMilliseconds.clamp(500, 6000));
    return _segment = MarkerSegment(
        from, fix.position, shown?.bearing ?? fix.bearing, fix.bearing, duration);
  }
}
```

A widget drives `MarkerSegment.at(t)` from an `AnimationController` whose duration is the segment duration, passes the controller's value to `onFix` as `progress`, and pushes the result to the map at about 10 to 15 updates per second.

### Server-synchronised countdown for driver offers

```dart
class ServerClock {
  DateTime? _serverAtSample;
  final _sinceSample = Stopwatch(); // monotonic, so changing the phone's clock has no effect

  /// Update from any response that carries the server time. Sample again when
  /// the app resumes, because a stopwatch may not count time spent asleep.
  void sample({required DateTime serverTime, required Duration roundTrip}) {
    _serverAtSample = serverTime.add(roundTrip ~/ 2);
    _sinceSample
      ..reset()
      ..start();
  }

  DateTime now() => _serverAtSample?.add(_sinceSample.elapsed) ?? DateTime.now();
}

Duration remainingForOffer(DateTime offerExpiresAtServer, ServerClock clock) {
  final left = offerExpiresAtServer.difference(clock.now());
  return left.isNegative ? Duration.zero : left;
}
```

## Pitfalls and interview traps

> [!TRAP]
> **"The driver app streams location over a WebSocket in the background."** On iOS, a suspended app's sockets stop; the app keeps running in the background only because of the location background mode, and on Android only because of the foreground service. The location mechanism must be tied to those, with a native upload path and offline buffering, and the socket is a foreground optimisation.

> [!TRAP]
> **Client-side state transitions.** If the driver app sets the ride to `on_trip` locally and syncs it later, two phones and a server will disagree the moment a cancellation crosses with it. Clients send intents; the server validates transitions and returns versioned snapshots.

> [!TRAP]
> **Trusting the device clock for the offer timer.** Drivers' clocks can be minutes off. Use a server-time offset for display and let the server decide whether the accept arrived in time.

> [!TRAP]
> **Generating the idempotency key per HTTP attempt.** If the key is created inside the retry loop or the HTTP interceptor, a retry after the app restarts creates a second ride. The key belongs to the user action and is persisted before the first attempt.

> [!WARNING]
> **Strict parsing of ride statuses.** The day the server adds `driver_waiting_paid`, every client that throws on unknown statuses crashes on the trip screen. Map unknown statuses to a safe generic state and keep polling the snapshot.

Other common misses:

- Animating every GPS jitter at full frame rate across a platform channel.
- Forgetting the passenger app on resume: re-fetch the active ride, do not trust the last in-memory state.
- One giant `RideBloc` shared by booking, tracking and payment, which becomes impossible to test.
- No plan for manufacturers that kill foreground services.
- Putting maps and geocoding API keys directly in the app with unrestricted quotas.

## Interview questions

### Q1. How would you send live driver location to the passenger, and how often?

While the passenger has the tracking screen open, over a WebSocket from the realtime gateway, which fans out only the latest position of the assigned driver. The driver sends every 3 to 5 s on the way to pickup and on trip, 5 to 15 s while available, less when stationary, all driven by remote config. Each update is about 100 bytes in compact JSON or 30 to 40 in protobuf, so bandwidth is irrelevant; GPS and radio wake-ups are the cost. When the passenger app is backgrounded the socket closes and milestones come by push and a Live Activity or ongoing notification. Polling every 5 s is the fallback when the socket repeatedly fails.

### Q2. WebSocket, MQTT or polling for driver location uploads?

Polling is wrong for uploads; the choice is between a persistent channel and batched HTTP. A WebSocket I already maintain for ride events is the simplest persistent channel. MQTT is excellent at very large scale on flaky networks: tiny headers, QoS 0 for latest-value data, persistent sessions, and brokers built for millions of connections, but it means operating a broker and a separate auth model. Whatever the transport, the semantics are what I would insist on: latest-value-wins for location, so dropped points are fine, plus an offline buffer that uploads in batches for trip distance and fare. On the driver side the upload runs in native code tied to the foreground service, so it does not depend on the Flutter UI.

### Q3. How do you keep tracking the driver in the background on iOS and Android?

On iOS: location background mode, updates started while the app is in the foreground with `allowsBackgroundLocationUpdates` true, automatic pausing off while online, the automotive navigation activity type, and the visible background location indicator. When In Use authorisation is enough for that pattern; Always is only needed for relaunch-style features like significant-change monitoring. On Android: a foreground service of type location started from the Go Online tap, with the notification, the location foreground service permission on Android 14+, and notification permission on 13+. I avoid background location permission unless a feature needs it, because of the separate settings flow and Play policy declaration. Then I monitor gaps per manufacturer because some OEM battery managers still kill services.

### Q4. Why put the location pipeline in native code in a Flutter app?

Because its lifecycle is the OS's lifecycle, not the Flutter UI's. An Android foreground service usually keeps running after the driver swipes the app away and its Flutter engine is gone, iOS may relaunch the app in the background for a location event, and in an Add-to-App setup the Flutter engine might not even be running. Native code can subscribe, buffer to disk and upload without booting Dart. Dart still owns policy: mode, intervals and accuracy from remote config, sent to the native side through a typed interface generated with Pigeon or FFIgen and JNIgen. That split keeps the risky mechanism small and the business logic testable in Dart.

### Q5. How do you make the car move smoothly on the passenger's map?

Animate from the displayed position to each new fix over roughly the time between fixes, clamped to a sensible range, interpolate heading along the shortest arc, drop out-of-order points by the server's sequence number, and teleport instead of animating when the gap is long or the jump is far. Road snapping is done server side with map matching. Short dead reckoning covers a late update for one interval at most. I throttle marker updates to 10 to 15 per second because each update crosses into the native map view, or draw the car as a Flutter overlay positioned from the map projection when I need frame-perfect control.

### Q6. How do you model ride state on the client?

As a sealed class hierarchy mirroring the server state machine, each state carrying only the data valid in it, plus an `unknown` state for statuses added later. The server is authoritative and every snapshot has a monotonically increasing version; the client applies a snapshot only if its version is higher for the same ride, or if it belongs to a more recently requested ride. Socket events, push payloads and HTTP responses all feed the same reducer, so duplicates and reordering are harmless. Clients send intents, never state writes. Exhaustive `switch` on the sealed type ensures every screen handles every state.

### Q7. A passenger taps Request, the network times out, and they tap again. What happens?

Nothing bad. The first tap created a `clientRequestId`, stored it locally with the quote, and sent it. The second tap joins the request already in progress, and the automatic retry reuses the same key. If the first attempt actually reached the server, the retry returns the same ride. If the retries run out, the outcome is unknown rather than failed, so the app says "Checking your request" and reads the active ride instead of inviting a new request. If the app is killed and relaunched, it calls the active-ride endpoint first and only resends with the same key if no ride exists. The server also enforces one active ride per passenger and returns the existing ride on conflict.

### Q8. How does the driver app handle the accept timeout and competing drivers?

The server owns the deadline and sends it with the offer as a server timestamp. The client computes a server-time offset from response headers and shows a countdown based on it, not on the device clock. The accept is an idempotent intent with the offer ID; the server applies first-valid-accept-wins and tells the losers "taken" within a second. Late accepts are rejected with a specific code the UI can explain. Offers arrive by socket and by high-priority push as backup, de-duplicated by offer ID, so a backgrounded driver still sees them.

### Q9. How do you handle a driver who goes through a tunnel for two minutes?

The native location module keeps running and writes whatever fixes it still gets to its buffer; in the tunnel itself there may be none, because satellites are out of view, so the server bridges the gap with the road graph. The socket heartbeat fails, the client enters backoff and reconnects as soon as connectivity returns, or immediately on a connectivity change event. It then uploads the buffered points as a batch for distance and fare, and the server fans out only the newest to the passenger. On the passenger side, the marker stops after one interval of dead reckoning and an age label appears; after reconnect the next fix teleports if the gap is large. The server tolerates gaps up to a threshold before marking the driver as lost.

### Q10. In-app navigation or handoff to Google Maps or Waze?

It is a business and cost decision. In-app turn-by-turn keeps the driver in our app, so offers, ride state and safety prompts are always visible, and we control the route the fare is based on; but navigation SDKs cost money and add size and complexity. Handoff is cheap and drivers often prefer their usual navigation app, but our app is backgrounded: location keeps flowing through the foreground service, offers must come through notifications, and we need a fast way back into the app. Many companies start with handoff, measure missed offers and route deviations, and move to an in-app SDK in key markets.

### Q11. How would you structure the apps if parts are native and new features are Flutter?

Add-to-App with a pre-warmed cached engine, or an engine group if several Flutter surfaces must exist at once. The native shell owns process-level services: auth session and token refresh, push token, location service and analytics session, and exposes them to Flutter through generated typed interfaces. Flutter features own their UI and state. Navigation across the boundary goes through a small route contract. The interface package is versioned and changes ship in one release train. Feature packages depend only on core packages, which keeps teams independent and the dependency graph acyclic.

### Q12. What would you monitor after launching a new realtime protocol?

Socket connect success rate and reconnects per session hour, time spent disconnected, offer dispatch-to-display latency measured with server timestamps, offer timeouts and accept latency, location upload lag and gaps over 30 s, crash-free and ANR rates, battery drop per online hour from sampled devices, and the funnel from request to driver assigned. All segmented by app version, OS, manufacturer, country and network type, compared against a control group with the old protocol behind a flag. Alerts on reconnect spikes and offer latency, with a kill switch back to the old protocol.

### Q13. How do you keep the passenger informed when the app is in the background?

Push notifications for milestones (driver assigned, arriving, arrived, trip completed), each carrying the ride ID, version and an event ID so the app can de-duplicate when it also receives the socket event. On iOS a Live Activity shows the driver's ETA and status on the lock screen and Dynamic Island, updated through ActivityKit push notifications from the server at a modest frequency. On Android an ongoing notification serves the same purpose. When the user opens the app, it fetches the active ride snapshot and reconnects the socket; the push is never the only source of truth.

### Q14. A release causes a spike in reconnects and gateway CPU. What do you do?

First stop the bleeding: halt the staged rollout and, if the new behaviour is behind a flag, flip it off; raise the remote backoff cap and heartbeat interval if needed. Confirm with dashboards segmented by app version that the new version is the cause. Typical root causes are missing jitter, a heartbeat that is too aggressive, reconnecting on every connectivity event without debouncing, or a bug that opens two sockets. After the fix, add a test that simulates gateway restarts with many clients, add an alert on reconnects per session hour per version, and write the incident up so the reconnect policy becomes part of the realtime client's contract.

## Recap

- Server owns ride state and matching; apps send intents and render versioned snapshots through one reducer.
- Sealed classes for ride state, with an `unknown` case for forward compatibility.
- Quotes have IDs and expiries; ride requests carry a persisted `clientRequestId`; one active ride per passenger.
- Location cadence: 3 to 5 s on trip, 5 to 15 s available, 15 to 30 s stationary; about 100 bytes per update; GPS and radio are the real cost.
- WebSocket in the foreground, push in the background, polling as fallback; MQTT is a strong alternative for uploads at scale.
- Background location: iOS background mode with updates started in the foreground; Android foreground service of type location started from the Go Online tap.
- Location mechanism in native code, policy in Dart.
- Smooth markers: interpolate, shortest-arc heading, drop stale points, teleport on gaps, throttle updates to the map.
- Reconnect with full jitter, heartbeats, resume by sequence number, snapshot after reconnect.
- Measure offer latency, location gaps, reconnects and battery per online hour, segmented by version and manufacturer, with kill switches ready.
