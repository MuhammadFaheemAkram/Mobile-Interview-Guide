---
title: "Design a Ride-Hailing App with Live Tracking on iOS"
summary: The rider app end to end on iOS, with live driver location on a map, Core Location accuracy against battery, a throttled WebSocket stream with interpolation, the trip state machine, background behaviour, Live Activities and the Dynamic Island, payment handoff, idempotent booking on poor networks, and how the driver app differs.
level: senior
tags: [system-design, ride-hailing, core-location, mapkit, websocket, activitykit, live-activities, apple-pay, ios]
checked: 2026-12-23
---

## Overview

> "Design the iOS rider app for a ride-hailing service. A rider sets pickup and destination, sees prices, requests a ride, watches the driver approach on a map, rides, and pays. While the app is in the background, the rider should still see trip status on the Lock Screen and in the Dynamic Island. The service runs in many markets, including ones with slow and unreliable networks. Then tell me what changes for the driver app."

This prompt stresses every part of an iOS app at once: Core Location and its permission model, MapKit or a map SDK under constant updates, a realtime stream that must look smooth even though it is sampled, a state machine shared by two phones and a server, ActivityKit for the Lock Screen, Apple Pay and card authentication, and booking requests that must happen exactly once on networks that time out after the server has already acted.

The organising idea: **the server owns ride state, matching and price; the rider app is a resilient, versioned view of that state plus a source of intents, and the driver app is a sensor that must keep working in the background.** Everything on the client is built so that duplicated, delayed or missing messages cannot put it in a wrong state.

## Clarifying questions and requirements

### Questions that change the design

| Question | Why it matters | Assumption for this answer |
| --- | --- | --- |
| Fixed upfront price or metered? | Payment authorisation amount, what the client displays during the trip | Upfront quote with an expiry; final fare can differ on route changes |
| Payment methods? | Apple Pay, cards with 3-D Secure, cash, wallet | Apple Pay, saved cards, cash in some markets |
| Which markets and devices? | Payload size, retries, older iPhones, data cost | Global, including markets with 3G and high latency; iOS 17 minimum |
| Lock Screen status required? | ActivityKit, push-to-update, widget extension | Yes: Live Activity with Dynamic Island |
| Map provider? | MapKit is free on iOS; third-party SDKs cost money and size | MapKit behind a protocol; a third-party SDK possible per market |
| Scheduled rides, multi-stop, ride for someone else? | Extra states and notifications | Out of scope; mention where they plug in |
| Is the driver app also iOS? | Background location, offers, navigation | Yes, discussed at the end as differences |

### Functional requirements (rider)

1. Set pickup from current location or a pin, and a destination through search with recent and saved places.
2. See ride options with price, pickup ETA and quote expiry.
3. Choose a payment method; request a ride; see a searching state; cancel.
4. See the assigned driver, car, plate and live position with ETA.
5. During the trip: live position, route, share trip, safety button.
6. Pay, tip and rate; get a receipt.
7. While the app is in the background: Live Activity on the Lock Screen and in the Dynamic Island, plus notifications for key moments.

### Non-functional requirements

| Requirement | Target (assumption) |
| --- | --- |
| Booking correctness | Never two rides for one tap; never a ride the rider did not ask for |
| Driver position freshness | Under 5 s behind real time while the tracking screen is open |
| Smoothness | Car moves continuously; no jumps except after real gaps |
| Status in background | Live Activity reflects state changes within seconds of the server |
| Cold start to map | Under 2 s on a mid-range iPhone; under 1 s to show an active trip from cache |
| Poor networks | Booking completes or fails clearly within 60 s on a 3G-class connection with packet loss |
| Battery | Rider app uses location only in the foreground and only as accurate as needed |
| Crash-free sessions | 99.9 percent or better |

### Back-of-envelope numbers

- **Driver location updates** on the way to pickup and during the trip: every 3 to 5 s. One update in compact JSON is about 160 bytes (coordinates to 5 decimals, about 1 m, plus heading, speed, accuracy, timestamp); 40 bytes in protobuf.
- **Rider tracking session**: 10 minutes waiting plus 20 minutes riding at one update every 4 s is about 450 updates, **about 70 KB**. Bandwidth is irrelevant; what matters is keeping the socket healthy and the map smooth.
- **Live Activity pushes per trip**: state changes (assigned, arriving, arrived, on trip, completed) plus ETA changes of a minute or more, so roughly **10 to 25 pushes per trip**. That is well within budget if routine ETA updates use low priority.
- **Booking request** payload under 1 KB, but on a 3G link with 400 ms RTT and 2 percent loss, TLS setup plus a request can take 2 to 4 s and occasionally time out **after** the server committed. Idempotency is not optional.
- **Server fan-out** (backend concern, but shapes the contract): hundreds of thousands of active trips each producing a position every 4 s is tens of thousands of messages per second; the gateway sends only the **latest** position per ride, dropping intermediate ones under load.
- **Location in the rider app**: a few fixes to set pickup, then off. The driver app is the one with continuous GPS.

### Out of scope

Matching and dispatch, pricing models, maps tiles and routing engines, fraud models, driver onboarding. They appear as backend boxes; I define what the app needs from each.

## High-level architecture

```mermaid
flowchart TD
  subgraph RIDER["Rider app"]
    UI["SwiftUI screens and map host"] --> VM["MainActor view models"]
    VM --> RR["RideRepository actor: versioned reducer"]
    VM --> REQ["RideRequester actor: idempotent booking"]
    RR --> RT["RealtimeConnection actor"]
    RR --> STORE["Active ride cache on disk"]
    VM --> LOC["LocationProvider protocol over Core Location"]
    VM --> MAP["MapProvider protocol: MapKit or SDK"]
    LA["TripLiveActivityController"] --> AK["ActivityKit"]
    PAY["PaymentCoordinator: Apple Pay and provider SDK"]
  end
  subgraph EXT["Widget extension"]
    LAV["Live Activity views: Lock Screen and Dynamic Island"]
  end
  subgraph BACKEND["Backend"]
    GW["API gateway"] --> RS["Ride service: owns state machine"]
    GW --> QS["Quotes and pricing"]
    GW --> PS["Payments"]
    GW --> PL["Places proxy: search and geocoding"]
    RS --> DISP["Dispatch"]
    LI["Location ingest"] --> DISP
    RS --> RTG["Realtime gateway"]
    LI --> RTG
    RS --> PUSH["Push service"]
  end
  REQ --> GW
  RR --> GW
  RT --> RTG
  PUSH --> APNS["APNs: alerts and liveactivity pushes"]
  APNS --> LAV
  AK --> LAV
  DRIVER["Driver app"] --> LI
  DRIVER --> GW
```

What to say while drawing:

- **Ride service** owns the trip state machine and a monotonically increasing `version` per ride. Clients send intents (request, cancel, tip) and receive snapshots.
- **Realtime gateway** holds one WebSocket per foregrounded app and fans out two things for a subscribed ride: ride snapshots and the latest driver position, throttled.
- **Push service** sends alert pushes for key moments and `liveactivity` pushes with the new content state to the token the app registered for that ride's Live Activity.
- **Places proxy** keeps third-party API keys off the device and lets the backend cache popular places and switch providers.
- **The widget extension** renders the Live Activity. It shares the `ActivityAttributes` type with the app through a small Swift package.

### Module breakdown

| Module | Owns | Notes |
| --- | --- | --- |
| `RideDomain` | `TripState`, `RideSnapshot`, `Quote`, repository protocols | Shared by rider app, widget extension, tests |
| `Booking` | Places search, quotes, `RideRequester`, pending request store | The business-critical path |
| `TripTracking` | `RideRepository`, map screen, marker animation | Consumes realtime and location |
| `Realtime` | `RealtimeConnection`, frame decoding, resume | Also used by chat with the driver |
| `LocationKit` | `LocationProvider` over `CLLocationUpdate` and `CLServiceSession` | One place for permissions and accuracy |
| `MapKitAdapter`, `ThirdPartyMapAdapter` | Implementations of `MapProvider` | Chosen per market by remote config |
| `Payments` | Apple Pay sheet, provider SDK for cards and 3-D Secure, receipts | Card data never touches app code |
| `TripActivity` | `TripActivityAttributes`, controller, push token registration | Linked by app and widget extension |
| `Safety` | Share trip, emergency, PIN check | Works on poor networks |

## How it works under the hood

### Data model

| Model | Fields | Notes |
| --- | --- | --- |
| `Quote` | `quoteId`, options (product, price, currency, pickup ETA), `expiresAt` | Server object; the ride request references it so the rider pays what they saw |
| `PendingRideRequest` | `clientRequestId`, `quoteId`, `paymentMethodId`, `quoteExpiresAt`, `createdAt` | Persisted before the first network call |
| `RideSnapshot` | `rideId`, `version`, `status`, `driver`, `vehicle`, `pickup`, `dropoff`, `etaSeconds`, `fare`, `paymentStatus`, `cancelReason` | Full state; every channel carries it or enough of it to apply |
| `DriverPosition` | `rideId`, `lat`, `lng`, `heading`, `speed`, `accuracy`, `recordedAt` (driver device time), `seq` (set by the server, increasing per ride) | Latest-value-wins; never replayed |
| `TripActivityAttributes.ContentState` | `status`, `etaMinutes`, `pickupAt`, `driverName`, `plate` | Small: the whole push payload must stay under 4 KB |

### API contract

| Purpose | Call | Notes |
| --- | --- | --- |
| Place search | `GET /places/autocomplete?q=&session=` | Debounced 250 to 300 ms; session token for provider billing |
| Quote | `POST /quotes {pickup, dropoff}` | Returns options and `expiresAt` |
| Request | `POST /rides {quoteId, product, paymentMethodId}` with `Idempotency-Key: clientRequestId` | Returns a snapshot in `searching`; conflict returns the existing active ride |
| Active ride | `GET /rides/active` | On launch, on foreground, after reconnect. If it returns none while the cache still shows a trip, `GET /rides/{id}` fetches the final state |
| Cancel | `POST /rides/{id}/cancel` with its own idempotency key | Server validates the transition and fee rules. Before a ride ID is known, cancel by `clientRequestId`, and the server refuses a booking with that key that lands later |
| Live Activity token | `PUT /rides/{id}/live-activity {token}` | Called every time ActivityKit reports a new token |
| Tip and rating | `POST /rides/{id}/tip` with idempotency key | After completion |
| Realtime | `wss://rt.example.com/v1`, then `{"type":"subscribe","rideId":"r_1","lastVersion":7}` | Frames: `ride_snapshot`, `driver_position`, `pong` |

A position frame and a snapshot frame:

```json
{ "type": "driver_position", "rideId": "r_1", "seq": 412, "lat": 31.52044, "lng": 74.35874, "heading": 87.5, "speed": 9.4, "accuracy": 6, "recordedAt": "2026-12-19T09:14:22.300Z" }
{ "type": "ride_snapshot", "ride": { "rideId": "r_1", "version": 8, "status": "driver_arrived", "etaSeconds": 0, "driver": { "name": "Sam", "plate": "LEA-1234", "vehicle": "White Corolla" } } }
```

### The trip state machine

```mermaid
flowchart LR
  IDLE["idle"] --> REQ["requesting: local only"]
  REQ --> S["searching"]
  REQ --> IDLE
  S --> A["driver_assigned"]
  S --> N["no_drivers"]
  S --> C["cancelled"]
  A --> AR["driver_arrived"]
  A --> C
  A --> S
  AR --> T["on_trip"]
  AR --> C
  T --> F["completed"]
  F --> P["paid"]
```

Rules:

- **`requesting` is the only local state.** It exists between the tap and the first server answer. Everything after that comes from server snapshots.
- **Versioned snapshots**: the client applies a snapshot only if its `version` is greater than the one it holds for the same ride, and drops late snapshots of a ride that a newer one has replaced. Socket frames, push payloads and HTTP responses all go through one reducer, so duplicates and reordering are harmless.
- **Intents, not writes**: "cancel" is a request; the server may answer with a snapshot showing the driver already started the trip, and the client shows that.
- **Exhaustive Swift `switch`** over an enum with associated values means every screen handles every state; an `unknown` case catches statuses added after this version shipped, and its screen says "Updating your trip" while it keeps fetching.
- **Recovery**: on launch and on every foreground, `GET /rides/active` runs before deciding what the home screen shows, so a rider whose app was killed mid-trip lands back in the trip.

### Booking reliability: idempotency on poor networks

The sequence that must never produce two rides:

1. The rider taps Request. The `RideRequester` actor creates a `clientRequestId`, writes the pending request to disk, and only then sends it. The UI shows "Requesting".
2. The request goes out with `Idempotency-Key`. On a timeout or a 5xx, it retries with exponential backoff and full jitter, **same key**, for up to about 45 seconds, with a short timeout of about 10 s per attempt. A second tap joins the same in-flight task.
3. The server stores the key with the created ride. A repeat returns the same ride. It also enforces **one active ride per rider**: a different key while a ride is active returns a conflict that carries the existing ride, and the client adopts it.
4. If the deadline passes with no answer, the outcome is **unknown**, not failed. The client keeps the pending record, shows "Checking your request", and asks `GET /rides/active`.
5. If the app is killed at any point, the next launch finds the pending record, checks the active ride, and resends with the same key only if there is none and the quote has not expired.
6. Quote expiry is enforced by the server with a specific error code; the client re-quotes and shows the new price instead of silently charging more.

> [!SENIOR]
> The senior distinction is between **failed** and **unknown**. A timeout after the request left the device means the server may have created the ride. Telling the rider "Request failed, try again" is how you get two cars. The design has an explicit "unknown" path that resolves by reading server state, and the idempotency key makes any resend safe while that happens.

### Live driver location: transport, throttling and interpolation

| Option | Latency | Cost on iOS | Verdict |
| --- | --- | --- | --- |
| Polling `GET /rides/{id}/position` every 3 to 5 s | One interval plus RTT | A request per poll, wasted when nothing changed | Fallback when the socket keeps failing |
| WebSocket (`URLSessionWebSocketTask`) | Sub-second | One connection, heartbeat every 20 to 30 s, only while foregrounded | Default |
| Server-sent events | Sub-second, one direction | Plain HTTP streaming through `URLSession.bytes(for:)` | Reasonable for tracking only |
| Push for every position | Seconds, best effort, throttled | Not viable; APNs is not a telemetry channel | Never |

**Throttling happens in three places.** The driver app sends every 3 to 5 s. The gateway forwards to the rider only the latest position per ride, never more than one every 2 to 3 s (this matters when a batch arrives after a tunnel), and drops intermediate positions under load. The rider app consumes positions through an `AsyncStream` with the `.bufferingNewest(1)` policy, so if the main actor is busy (a sheet animation, a slow frame), stale positions are discarded instead of queued and replayed. Latest wins at every hop.

**Interpolation on the map** makes a sampled stream look continuous:

1. **Animate from the displayed position to the new one** over roughly the time between the two fixes' `recordedAt` timestamps, clamped to 0.5 to 6 s, with linear timing. The car is always slightly behind reality, which users never notice, and it never jumps.
2. **Rotate the heading along the shortest arc**: 350 to 10 degrees turns 20 degrees, not 340.
3. **Drop out-of-order and duplicate fixes** by `seq`. The driver's clock is only good for spacing: it can jump, and a re-dispatched ride has a new driver with another clock.
4. **Teleport on large gaps**: over 15 s since the last fix or over 500 m of movement, jump instead of driving the car through buildings.
5. **Snap to road on the server** with map matching; the server has the road graph and does it once for everyone.
6. **Short dead reckoning** if an update is late: continue along heading and speed for at most one interval, then stop and show the age of the position.

**MapKit specifics.** With `MKMapView`, an annotation whose `coordinate` is `@objc dynamic` animates when changed inside `UIView.animate`, so a linear animation per fix gives smooth movement with almost no code. The SwiftUI `Map` (iOS 17 MapKit for SwiftUI with `Annotation`, `MapPolyline` and `MapCameraPosition`) is good for static content and camera control; for a constantly moving car many teams keep `MKMapView` behind `UIViewRepresentable` for precise animation control. Keep **one long-lived map** for the whole journey and change its contents; recreating maps on each screen costs memory and time.

**Camera**: during pickup, fit the rider and the car with padding, and update the fit only when the car leaves an inner region, so the camera does not drift every second. Stop auto-fitting as soon as the user pans; offer a "recentre" button.

### Location in the rider app: accuracy against battery

- **Authorisation**: When In Use only. On iOS 18+, a `CLServiceSession(authorization: .whenInUse)` held while the booking flow is on screen declares the need and handles the prompt; on iOS 17, `requestWhenInUseAuthorization()`.
- **Updates**: `CLLocationUpdate.liveUpdates()` (iOS 17) is an `AsyncSequence`; iterate it in the pickup screen's task and stop when a good fix arrives (accuracy under about 20 m) or after a timeout, then stop entirely. iOS 18 adds diagnostic properties on each update (for example whether authorisation was denied or location is unavailable) that drive the UI instead of guessing.
- **Approximate location**: since iOS 14 the user can grant approximate location only (`accuracyAuthorization == .reducedAccuracy`). Pickup needs precision, so ask for temporary full accuracy with `requestTemporaryFullAccuracyAuthorization(withPurposeKey:)` and a purpose string in `NSLocationTemporaryUsageDescriptionDictionary`. If refused, let the rider drag a pin; never block booking.
- **No background location for riders.** While backgrounded, status comes through the Live Activity and notifications, not through the app running.

### Background behaviour of the rider app

| App state | What runs | How the rider stays informed |
| --- | --- | --- |
| Foreground, tracking screen | Socket, map animation, ETA countdown | Live map |
| Just backgrounded | Socket closed after a short grace period; `beginBackgroundTask` to finish an in-flight cancel or tip | Live Activity, notifications |
| Suspended | Nothing | `liveactivity` pushes update the Lock Screen and Dynamic Island; alert pushes for key moments |
| Terminated by the system | Nothing | Same; tapping the Live Activity or a notification deep links into the trip |
| Return to foreground | `GET /rides/active`, socket reconnect with `lastVersion`, reducer applies the newest snapshot | Live map again |

**Push versus realtime**:

| Event | Foreground | Background or terminated |
| --- | --- | --- |
| Driver position | Socket every 3 to 5 s | Not sent; the Live Activity shows ETA and status |
| Driver assigned, arriving, arrived, trip started, completed | Socket snapshot | `liveactivity` push with new content state, with an `alert` in it for assigned and arrived; a normal alert push instead when no activity is running |
| ETA change of a minute or more | Socket | Low-priority `liveactivity` push |
| Receipt | In-app | Alert push and email |

Every push and socket event carries the ride `version` and an event ID, so the app de-duplicates when it receives the same change on both channels.

### Live Activities and the Dynamic Island

The trip is the textbook Live Activity: a bounded event the rider glances at.

- **Attributes and content state**: static attributes (ride ID, pickup name) are set at start; the `ContentState` (status, ETA, pickup time, driver name, plate) changes. Both live in a package shared by the app and the widget extension.
- **Starting**: when the ride enters `searching`, the app (in the foreground) calls `Activity.request(attributes:content:pushType: .token)`. From iOS 17.2, the server can also **push-to-start** an activity with a push-to-start token, which helps when the ride was booked from another device or the app was not in the foreground.
- **Push token**: the app iterates `activity.pushTokenUpdates` and sends each token to the server for that ride. Tokens can change during the activity, so registration is a stream, not a one-off. After a relaunch mid-trip, find the running activity in `Activity.activities` and observe it again instead of starting a second one.
- **Updating by push**: the server sends APNs requests with `apns-push-type: liveactivity` and topic `<bundle id>.push-type.liveactivity`. The payload's `aps` contains `timestamp` (the current time, so the system always shows the newest update), `event` (`update` or `end`), `content-state`, optionally `stale-date`, `dismissal-date` and an `alert` that lights up the screen for important moments. Routine ETA updates use priority 5; driver arrived uses priority 10 with an alert. High-priority updates are budgeted by the system; apps that need frequent updates add `NSSupportsLiveActivitiesFrequentUpdates`, and users can still turn that off.
- **Countdowns without pushes**: `Text(timerInterval:countsDown:)` in the view counts down to `pickupAt` on its own, so the server only pushes when the estimate actually changes.
- **Stale data**: each update sets a `staleDate`; the view shows a "Waiting for update" style when `context.isStale` is true, rather than an ETA that may be wrong.
- **Dynamic Island**: compact leading (car icon), compact trailing (minutes), minimal (icon), and an expanded view with driver, plate and status. Keep it legible at a glance; the plate is what the rider needs at pickup.
- **Ending**: on completion or cancellation, the server sends `event: end` with the final state and a dismissal date, and the app also calls `end(_:dismissalPolicy:)` when it is running. An activity can stay active for up to 8 hours and then remain on the Lock Screen for a while longer, which is plenty for a trip.
- **Users can disable Live Activities** per app; check `ActivityAuthorizationInfo().areActivitiesEnabled` and fall back to notifications.

> [!WARNING]
> The `content-state` in a `liveactivity` push is decoded into your `ContentState` type by the system. If the server sends a status value this app version does not know, decoding fails and the update is dropped silently. Decode enums in `ContentState` tolerantly, and keep the server from sending fields that older versions cannot decode. Be careful with `Date` fields too: the system decodes with default `Codable` behaviour, so the server must encode dates the way your type expects, or you use plain numbers (Unix seconds) and convert in the view.

### Payment handoff

- **Physical services do not use In-App Purchase.** Rides are paid with Apple Pay, cards or cash through a payment provider.
- **Apple Pay**: build a `PKPaymentRequest` with the merchant identifier, supported networks, `merchantCapabilities` including 3-D Secure, and summary items. Because the final fare is not known at request time, the summary items use the `.pending` type with the estimate; the sheet can then show the amount as pending, so show the estimate on your own screen too. The one-time token is exchanged with the provider for a `paymentMethodId` before booking (never persist the token itself); the booking request carries that ID, and the server asks the provider for an **authorisation hold**; the final amount is **captured** at completion. For charges after the trip (tips, adjustments), use what the provider supports for merchant-initiated payments; Apple Pay added recurring payment requests and merchant tokens in iOS 16, and deferred payment requests in iOS 16.4, for exactly this family of cases.
- **Cards**: tokenised by the provider's SDK sheet so card numbers never reach app code or your servers, which keeps PCI scope small. A 3-D Secure challenge is presented by the SDK (usually in an `ASWebAuthenticationSession` or an in-app web view) and returns through a universal link or callback; the booking flow waits in a "Verifying payment" state that survives the app being backgrounded while the bank app is open.
- **Ordering**: payment authorisation happens as part of the booking request on the server, keyed by the same idempotency key, so a retried booking cannot place two holds. If the bank wants a 3-D Secure challenge, the server answers with a specific code and creates no ride; after the challenge the app books again with a new key.
- **After the trip**: capture failures do not block the rider; they become an outstanding balance settled before the next ride. Payment status is server-driven like ride status.
- **Cash**: the driver confirms the amount; the rider app shows the fare and a receipt.

### Poor networks in emerging markets

- **Small payloads**: compact JSON or protobuf for positions; no images in API responses (URLs only); gzip or Brotli for everything else.
- **Fewer round trips**: an aggregate "home" endpoint returning active ride, saved places and city config in one call; HTTP/2 or HTTP/3 with connection reuse. HTTP/3 over QUIC copes better with loss and can migrate a connection when the phone moves between Wi-Fi and cellular.
- **Timeouts that match reality**: `waitsForConnectivity = true` for user reads so a request waits for a path instead of failing instantly; short `timeoutIntervalForRequest` with retries for idempotent calls; a longer overall budget for booking.
- **Captive portals and fake connectivity**: `NWPathMonitor` can report a satisfied path when hotel Wi-Fi blocks traffic. Treat the app's own health check as the truth for the "offline" banner.
- **Cache what does not change**: city configuration, product list, saved and recent places, map style. The home screen works from cache.
- **Old devices and storage**: keep the app small (asset catalogs, Background Assets or a CDN for rarely used assets), avoid heavy frameworks at launch, test on the oldest supported iPhone.
- **Data cost**: no autoplaying media, no prefetching beyond the quote screen, respect Low Data Mode.
- **Fallback channels**: in some markets the business keeps booking by phone or SMS for when data fails entirely; the app can surface it after repeated failures.

### Client data flow and state

- `RideRepository` (actor) merges HTTP snapshots, socket snapshots and push hints through the versioned reducer and exposes an `AsyncStream<TripState>`.
- `TripViewModel` (`@MainActor @Observable`) holds screen state: the current `TripState`, the displayed driver annotation, camera mode, banners such as "Reconnecting" (shown after 3 to 5 s, not instantly).
- Driver positions do not go through the view model's observable state; a dedicated marker animator receives the latest position stream and drives the annotation directly, so SwiftUI does not re-evaluate the screen for every fix.
- The active ride snapshot is cached on disk so a cold start shows the trip immediately, then confirms with `GET /rides/active`.

### Concurrency model

| Component | Isolation | Notes |
| --- | --- | --- |
| Views, view models, map host, marker animator, Live Activity controller | `@MainActor` | UIKit, MapKit and ActivityKit UI calls |
| `RideRepository` | Actor | Holds the latest version per ride; reentrancy-safe reducer |
| `RideRequester` | Actor | Single in-flight request; persisted key; retry loop |
| `RealtimeConnection` | Actor | Socket lifecycle; heartbeats and receive loop as child tasks |
| Position stream | `AsyncStream` with `.bufferingNewest(1)` | Latest-value-wins between the socket actor and the main actor |
| Location | `CLLocationUpdate.liveUpdates()` consumed in a task | Async sequence, no delegate juggling |
| Decoding frames | Small, done in the realtime actor | Large payloads would go to a `@concurrent` function |

### Failure modes and edge cases

| Scenario | Behaviour |
| --- | --- |
| Booking times out after the server created the ride | Unknown state, check active ride, resend with the same key if needed |
| Double tap on Request | Second tap joins the in-flight task |
| Quote expired between screen and tap | Server error code; client re-quotes and shows the new price |
| No drivers | `no_drivers` state with retry; authorisation hold released by the server |
| Driver cancels | Server re-dispatches, producing `searching` with a higher version, or ends the ride with `cancelled` and a reason |
| Rider cancels while the driver starts the trip | Server decides; client shows whichever snapshot wins |
| App killed mid-trip | Cold start shows cached trip, then `GET /rides/active` confirms |
| Socket silently dropped | Heartbeat detects silence, reconnect with jitter, subscribe with `lastVersion`, snapshot fetch |
| Positions stop (tunnel) | Dead reckoning for one interval, then an age label; teleport when fixes resume |
| Location permission denied or approximate | Pin-based pickup; temporary full accuracy prompt |
| Live Activities disabled or token missing | Alert pushes only; server tolerates no token |
| Payment needs 3-D Secure while rider switches to bank app | Booking state persisted; returns through universal link; server is the source of truth |
| Device clock wrong | Versions and server-side checks decide; local expiry checks are only hints, and countdowns use a server clock offset |
| Unknown status from a newer server | `unknown` state with a generic screen and polling |

### Performance

- **Launch**: render the home map from cache (city config, last camera position, recent places) before any request; do not block on location.
- **Map**: one map instance; annotations reused; route polyline simplified on the server; animation at display refresh through Core Animation, not by setting coordinates from a timer.
- **Search**: debounced autocomplete with a provider session token, recent and saved places shown first, no request until two or three characters.
- **Battery**: rider location only while choosing pickup; socket only while foregrounded; no timers in the background.
- **Memory**: map tiles are the biggest consumer; avoid multiple map views and large custom annotation images.

### Security and privacy

- Location purpose strings that say exactly why; When In Use only for riders.
- Share-trip links are server-generated, expire at trip end, and show only what the contact needs.
- Phone numbers masked through a proxy; in-app chat as an alternative.
- Tokens in the Keychain; payment data only inside the provider SDK; App Attest on booking to make scripted abuse harder.
- Live Activity content is visible on the Lock Screen: driver first name, car and plate are fine; the rider's home address is not.
- Privacy manifest and accurate privacy labels for location and payment data.

### Testing

- **State machine**: Swift Testing parameterized tests over snapshot sequences including duplicates, older versions and unknown statuses.
- **Booking**: a fake API that times out after committing, returns conflicts and expires quotes; assert exactly one ride and correct UI states, including after simulated process death (the pending store survives).
- **Marker animation**: unit tests for shortest-arc heading, teleport thresholds and out-of-order drops.
- **Location**: GPX files in Xcode and the simulator's location simulation to replay drives; field tests in target markets.
- **Network**: Network Link Conditioner profiles for 3G, high latency and loss; chaos interceptor that drops sockets.
- **Live Activity**: send real sandbox pushes to the activity's token, from the Push Notifications Console or `curl`, to a device or a simulator (Apple silicon or T2 Mac), and verify Lock Screen and Dynamic Island rendering, including stale and unknown states.
- **UI tests**: request, cancel, complete, tip.

### Observability

| Metric | Why |
| --- | --- |
| Funnel: quote shown, request sent, acknowledged, driver assigned, pickup, completed | Business health |
| Booking outcome: success, unknown resolved to success, unknown resolved to none, duplicates prevented | Idempotency working |
| Position freshness: rider display time minus driver `recordedAt` | Realtime health end to end |
| Socket connect success and reconnects per session hour | Network quality by market |
| Live Activity: start success, token registration, push-to-update latency | Background experience |
| Payment: authorisation failures, 3-D Secure abandonment | Conversion |
| Crash-free sessions, hangs, memory terminations on the map screen | Stability |

### Rollout and feature flags

- Flags per market for the map provider, Live Activities, the realtime protocol version and new payment methods.
- Capability header so the server sends new snapshot fields or statuses only to versions that understand them.
- Kill switches: disable marker animation, lower the position rate, fall back to polling, disable Live Activity starts.
- Phased release watching the booking funnel and duplicate-prevention metrics; a minimum supported version for a release with a booking bug.

### Driver app differences

| Concern | Rider app | Driver app |
| --- | --- | --- |
| Location | When In Use, foreground only, a few fixes | Continuous for the whole shift, including in the background |
| Background mode | None needed | Location background mode with a visible indicator |
| Realtime | Receives positions and snapshots | Sends positions; receives offers and snapshots |
| Critical interaction | Request a ride once | Accept an offer within a deadline |
| Notifications | Status, Live Activity | Offers as time-sensitive notifications when backgrounded |
| Session length | Minutes | 8 to 10 hours: battery, heat and memory growth matter |
| Navigation | Shows route | Turn-by-turn in app or handoff to a navigation app |

Driver specifics:

- **Background location**: the location background mode in `UIBackgroundModes`, updates started from the Go Online tap while the app is in the foreground, and a `CLBackgroundActivitySession` (iOS 17) held while online so updates continue in the background under When In Use with the system indicator shown. With the classic API: `allowsBackgroundLocationUpdates = true`, `pausesLocationUpdatesAutomatically = false` while online, `activityType = .automotiveNavigation`, `showsBackgroundLocationIndicator = true`. Ask for Always only if a feature truly needs to start location when the driver did not open the app.
- **Relaunch**: if the system terminates the app while the driver is online, the server notices missing heartbeats and marks the driver offline after a timeout (a longer one for a driver who reported being stationary). If the system relaunches the app for location events, recreate the background activity session and restart the update loop early in launch.
- **Adaptive cadence**: every 3 to 5 s with best accuracy en route and on trip; 10 to 20 s while available and moving; 30 s or distance-based when stationary (`CLLocationUpdate` reports it, then pauses, and the app may be suspended until the car moves, so send one "stationary" sample and let the server keep that driver available); lower when `ProcessInfo.thermalState` is serious or Low Power Mode is on. All values in remote config.
- **Upload pipeline**: samples go into a bounded on-disk ring buffer (for example 10 minutes); the uploader sends batches over the socket when connected or by HTTP otherwise; the server uses batches for distance and fare and fans out only the newest point to the rider. A batch that timed out is sent again, so the server drops samples it already has (same driver and `recordedAt`).
- **Offers**: on the socket in the foreground; when backgrounded (for example during navigation in another app) as alert pushes with the `time-sensitive` interruption level (needs the Time Sensitive Notifications capability) so they break through Focus. The accept deadline is server-authoritative; the countdown uses a server clock offset, not the device clock; accept is an idempotent intent and the first valid accept wins.
- **Navigation handoff**: in-app turn-by-turn with an SDK keeps offers and safety prompts visible but costs money and size; handoff to Apple Maps or another navigation app through its URL scheme is cheap and familiar, but the driver app is then in the background and offers must arrive by notification.
- **Long shifts**: bounded caches, no accumulating observers, idle timer disabled only on the trip screen, dark map style at night, and monitoring of battery drain per online hour.

### Trade-offs

| Decision | Chosen | Alternative | Why |
| --- | --- | --- | --- |
| Rider position stream | WebSocket in foreground | Polling | Lower latency and cost; polling kept as fallback |
| Background status | Live Activity with push updates | App running in background | Riders have no background mode; Live Activities are built for this |
| State sync | Versioned full snapshots | Event deltas | Immune to loss and reordering; small enough to send whole |
| Booking | Persisted idempotency key, unknown state | Simple retry | Timeouts after commit are common on slow networks |
| Map | `MKMapView` behind a protocol | SwiftUI `Map` everywhere | Animation control today; SwiftUI map for static screens |
| Payment | Hold at request, capture at completion | Charge at completion only | Reduces unpaid trips; provider handles 3-D Secure |
| Driver location | `CLLocationUpdate` with background activity session | Always authorisation | When In Use is enough when started in foreground; less friction |

### What a senior answer adds

- Separates failed from unknown in booking and designs the recovery path.
- Throttles at every hop with latest-value-wins semantics, including `AsyncStream` buffering on the device.
- Explains Live Activity tokens as a stream, push priorities and budgets, stale dates, and how to fall back when activities are disabled.
- States background behaviour per app state and per app (rider versus driver) with the exact Core Location configuration.
- Brings emerging-market realities into the design: latency, loss, captive portals, data cost, old devices.

## Code examples

### Trip state as an enum with a versioned reducer

```swift
import Foundation

struct DriverInfo: Decodable, Equatable, Sendable {
    let name: String
    let plate: String
    let vehicle: String
}

struct Money: Decodable, Equatable, Sendable {
    let amountMinor: Int     // cents or the smallest unit of the currency
    let currency: String
}

struct RideSnapshot: Decodable, Sendable {
    let rideId: String
    let version: Int         // strictly increasing per ride, set by the server
    let status: String       // wire value; may be unknown to this app version
    let driver: DriverInfo?
    let etaSeconds: Int?
    let fare: Money?
    let cancelReason: String?
}

enum TripState: Equatable, Sendable {
    case idle
    case requesting                                   // the only local-only state
    case searching(rideId: String)
    case driverAssigned(rideId: String, driver: DriverInfo, etaSeconds: Int)
    case driverArrived(rideId: String, driver: DriverInfo)
    case onTrip(rideId: String, driver: DriverInfo)
    case completed(rideId: String, fare: Money?)
    case cancelled(rideId: String, reason: String)
    case noDrivers(rideId: String)
    case unknown(rideId: String)                      // a status added after this version

    init(_ s: RideSnapshot) {
        switch (s.status, s.driver) {
        case ("searching", _): self = .searching(rideId: s.rideId)
        case ("driver_assigned", let driver?): self = .driverAssigned(rideId: s.rideId, driver: driver, etaSeconds: s.etaSeconds ?? 0)
        case ("driver_arrived", let driver?): self = .driverArrived(rideId: s.rideId, driver: driver)
        case ("on_trip", let driver?): self = .onTrip(rideId: s.rideId, driver: driver)
        case ("completed", _), ("paid", _): self = .completed(rideId: s.rideId, fare: s.fare)
        case ("cancelled", _): self = .cancelled(rideId: s.rideId, reason: s.cancelReason ?? "cancelled")
        case ("no_drivers", _): self = .noDrivers(rideId: s.rideId)
        default: self = .unknown(rideId: s.rideId)    // never crash on new statuses
        }
    }
}

/// Socket frames, push payloads and HTTP responses all go through `apply`.
struct TripMachine: Sendable {
    private(set) var state: TripState = .idle
    private(set) var rideId: String?
    private(set) var version = 0
    private var replaced: Set<String> = []            // older rides: late news about them is dropped

    /// Returns true if the snapshot changed the state.
    mutating func apply(_ snapshot: RideSnapshot) -> Bool {
        if snapshot.rideId == rideId {
            guard snapshot.version > version else { return false } // duplicate or out of order
        } else {
            guard !replaced.contains(snapshot.rideId) else { return false }
            forgetCurrentRide()
        }
        rideId = snapshot.rideId                      // a new ride starts again at version 1
        version = snapshot.version
        let next = TripState(snapshot)
        guard next != state else { return false }
        state = next
        return true
    }

    mutating func beginRequest() {
        forgetCurrentRide()
        state = .requesting
    }

    mutating func requestAbandoned() { if state == .requesting { state = .idle } }

    private mutating func forgetCurrentRide() {
        if let rideId { replaced.insert(rideId) }
        rideId = nil
        version = 0
    }
}
```

### Idempotent booking that survives timeouts and process death

```swift
import Foundation

enum RideRequestError: Error, Sendable {
    case transient                       // timeout, 5xx, no connectivity
    case quoteExpired                    // re-quote and show the new price
    case activeRideExists(RideSnapshot)  // adopt it
    case rejected(code: String)          // payment declined, area not served, ...
}

struct PendingRideRequest: Codable, Sendable {
    let key: UUID            // idempotency key; a UUID v7 generator gives time ordering
    let quoteId: String
    let paymentMethodId: String
    let quoteExpiresAt: Date
}

protocol PendingRequestStore: Sendable {   // a small file in Application Support
    func save(_ request: PendingRideRequest) async throws
    func load() async -> PendingRideRequest?
    func clear() async
}

protocol RidesAPI: Sendable {
    func createRide(quoteId: String, paymentMethodId: String,
                    idempotencyKey: UUID) async throws(RideRequestError) -> RideSnapshot
    func activeRide() async throws -> RideSnapshot?
}

actor RideRequester {
    private let api: any RidesAPI
    private let store: any PendingRequestStore
    private var inFlight: Task<RideSnapshot, any Error>?

    init(api: any RidesAPI, store: any PendingRequestStore) {
        self.api = api
        self.store = store
    }

    func request(quoteId: String, paymentMethodId: String, quoteExpiresAt: Date) async throws -> RideSnapshot {
        if let inFlight { return try await inFlight.value } // a second tap joins the first
        let task = Task {
            let pending = PendingRideRequest(key: UUID(), quoteId: quoteId,
                                             paymentMethodId: paymentMethodId,
                                             quoteExpiresAt: quoteExpiresAt)
            try await self.store.save(pending)   // durable BEFORE the first network call
            return try await self.send(pending)
        }
        inFlight = task                          // set before any await in this method
        defer { inFlight = nil }
        return try await task.value
    }

    /// On launch and on foreground: resolve a request from a previous process.
    func resumePendingIfNeeded() async throws -> RideSnapshot? {
        if let inFlight { return try await inFlight.value } // this process is still trying
        guard let pending = await store.load() else { return nil }
        if let active = try await api.activeRide() {
            await store.clear()
            return active                        // the earlier attempt reached the server
        }
        guard pending.quoteExpiresAt > .now else { // a hint: the server enforces the expiry
            await store.clear()
            return nil                           // tell the rider the request did not go through
        }
        return try await send(pending)           // same key: safe even if it already landed
    }

    private func send(_ pending: PendingRideRequest) async throws -> RideSnapshot {
        let clock = ContinuousClock()
        let deadline = clock.now + .seconds(45)
        var attempt = 0
        while true {
            do {
                let ride = try await api.createRide(quoteId: pending.quoteId,
                                                    paymentMethodId: pending.paymentMethodId,
                                                    idempotencyKey: pending.key)
                await store.clear()
                return ride
            } catch RideRequestError.activeRideExists(let ride) {
                await store.clear()
                return ride
            } catch RideRequestError.transient {
                // Past the deadline the outcome is UNKNOWN: keep the pending record
                // so the caller can resolve it with resumePendingIfNeeded().
                guard clock.now < deadline else { throw RideRequestError.transient }
                attempt += 1
                let cap = min(4.0, 0.5 * pow(2.0, Double(attempt)))
                try await Task.sleep(for: .seconds(Double.random(in: 0.1...cap))) // full jitter
            } catch {
                await store.clear()              // quote expired or rejected: a definite answer
                throw error
            }
        }
    }
}
```

### Latest-wins position stream and smooth marker movement with MapKit

```swift
import MapKit
import UIKit

struct DriverPosition: Decodable, Sendable {
    let seq: Int64          // set by the server, increasing per ride
    let lat: Double
    let lng: Double
    let heading: Double     // degrees, 0 to 360; negative when unknown (standing still)
    let recordedAt: Date    // driver device time, used only for spacing
}

enum PositionChannel {
    /// The realtime actor yields into `continuation`; the screen iterates `stream`.
    /// .bufferingNewest(1) drops stale positions if the main actor is busy.
    static func make() -> (stream: AsyncStream<DriverPosition>,
                           continuation: AsyncStream<DriverPosition>.Continuation) {
        AsyncStream.makeStream(of: DriverPosition.self, bufferingPolicy: .bufferingNewest(1))
    }
}

final class DriverAnnotation: NSObject, MKAnnotation {
    // KVO-observable, so MapKit animates changes made inside UIView.animate.
    @objc dynamic var coordinate: CLLocationCoordinate2D

    init(coordinate: CLLocationCoordinate2D) { self.coordinate = coordinate }
}

@MainActor
final class DriverMarkerAnimator {
    let annotation: DriverAnnotation
    weak var view: MKAnnotationView?           // set in mapView(_:viewFor:)
    private var last: DriverPosition?
    private var displayedHeading = 0.0         // unwrapped, may exceed 360

    init(start: CLLocationCoordinate2D) { annotation = DriverAnnotation(coordinate: start) }

    func run(_ positions: AsyncStream<DriverPosition>) async {   // called from the screen's task
        for await position in positions { apply(position) }
    }

    func apply(_ fix: DriverPosition) {
        if let last, fix.seq <= last.seq { return } // duplicate or out of order
        let target = CLLocationCoordinate2D(latitude: fix.lat, longitude: fix.lng)
        let gap = last.map { fix.recordedAt.timeIntervalSince($0.recordedAt) } ?? 0
        let from = CLLocation(latitude: annotation.coordinate.latitude, longitude: annotation.coordinate.longitude)
        let distance = from.distance(from: CLLocation(latitude: fix.lat, longitude: fix.lng))
        let teleport = last == nil || gap > 15 || distance > 500
        let duration = teleport ? 0 : min(max(gap, 0.5), 6)
        last = fix

        if fix.heading >= 0 { // otherwise keep the last heading
            displayedHeading += shortestTurn(from: displayedHeading, to: fix.heading)
        }
        // Correct for a north-up map; subtract the camera heading if the map can rotate.
        let rotation = CGAffineTransform(rotationAngle: displayedHeading * .pi / 180)
        UIView.animate(withDuration: duration, delay: 0,
                       options: [.curveLinear, .beginFromCurrentState, .allowUserInteraction]) {
            self.annotation.coordinate = target
            self.view?.transform = rotation
        }
    }
}

/// 350 -> 10 is +20, not -340.
func shortestTurn(from current: Double, to target: Double) -> Double {
    var delta = (target - current).truncatingRemainder(dividingBy: 360)
    if delta > 180 { delta -= 360 }
    if delta < -180 { delta += 360 }
    return delta
}
```

### Live Activity: shared attributes, starting, token registration

```swift
import ActivityKit
import Foundation

struct TripActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var status: Status
        var etaMinutes: Int?
        var pickupAtUnix: Double?   // plain number: no Date decoding surprises
        var driverName: String?     // nil while searching
        var plate: String?

        enum Status: String, Codable, Hashable {
            case searching, assigned, arriving, arrived, onTrip, completed, cancelled, unknown

            init(from decoder: any Decoder) throws { // tolerate statuses added later
                let raw = try decoder.singleValueContainer().decode(String.self)
                self = Status(rawValue: raw) ?? .unknown
            }
        }

        var headline: String {
            switch status {
            case .searching: "Finding your driver"
            case .assigned, .arriving: "\(driverName ?? "Your driver") is on the way"
            case .arrived: "\(driverName ?? "Your driver") has arrived"
            case .onTrip: "On your way"
            case .completed: "You have arrived"
            case .cancelled: "Trip cancelled"
            case .unknown: "Updating your trip"
            }
        }
    }

    var rideId: String        // static for the activity's lifetime
    var pickupTitle: String
}

@MainActor
final class TripLiveActivityController {
    private var activity: Activity<TripActivityAttributes>?
    private var tokenTask: Task<Void, Never>?
    private let registerToken: @Sendable (_ rideId: String, _ hexToken: String) async -> Void

    init(registerToken: @escaping @Sendable (String, String) async -> Void) {
        self.registerToken = registerToken
    }

    /// Called when a ride enters `searching`, and on launch when a ride is active.
    func start(rideId: String, pickupTitle: String, initial: TripActivityAttributes.ContentState) {
        guard ActivityAuthorizationInfo().areActivitiesEnabled,
              activity?.attributes.rideId != rideId else { return }
        // The activity outlives the app process: pick it up, do not start a second one.
        if let running = Activity<TripActivityAttributes>.activities.first(where: { $0.attributes.rideId == rideId }) {
            observe(running)
            return
        }
        do {
            observe(try Activity.request(
                attributes: TripActivityAttributes(rideId: rideId, pickupTitle: pickupTitle),
                content: ActivityContent(state: initial, staleDate: .now.addingTimeInterval(10 * 60)),
                pushType: .token))                                  // server updates it by APNs
        } catch {
            // Disabled by the user or too many activities: notifications still work.
        }
    }

    private func observe(_ activity: Activity<TripActivityAttributes>) {
        self.activity = activity
        tokenTask?.cancel()
        tokenTask = Task { [registerToken] in
            // Tokens can change during the activity: register every one.
            for await token in activity.pushTokenUpdates {
                let hex = token.map { String(format: "%02x", $0) }.joined()
                await registerToken(activity.attributes.rideId, hex)
            }
        }
    }

    func end(with final: TripActivityAttributes.ContentState) async {
        // Activity is not Sendable: end a fresh reference to it, not the stored one.
        for running in Activity<TripActivityAttributes>.activities where running.id == activity?.id {
            await running.end(ActivityContent(state: final, staleDate: nil),
                              dismissalPolicy: .after(.now.addingTimeInterval(15 * 60)))
        }
        tokenTask?.cancel()
        activity = nil
    }
}
```

The server then updates it with an APNs request using `apns-push-type: liveactivity` and the topic `<bundle id>.push-type.liveactivity`:

```json
{
  "aps": {
    "timestamp": 1797671662,
    "event": "update",
    "content-state": {
      "status": "arrived",
      "etaMinutes": 0,
      "driverName": "Sam",
      "plate": "LEA-1234"
    },
    "stale-date": 1797672262,
    "alert": { "title": "Your driver has arrived", "body": "White Corolla, LEA-1234" }
  }
}
```

### Live Activity views in the widget extension

```swift
import ActivityKit
import SwiftUI
import WidgetKit

struct TripLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: TripActivityAttributes.self) { context in
            // Lock Screen and banner.
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    Text(context.isStale ? "Waiting for an update" : context.state.headline)
                        .font(.headline)
                    if let name = context.state.driverName, let plate = context.state.plate {
                        Text("\(name), \(plate)").font(.subheadline)
                    }
                }
                Spacer()
                PickupCountdown(state: context.state)
            }
            .padding()
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) { Image(systemName: "car.fill") }
                DynamicIslandExpandedRegion(.trailing) { Text(context.state.plate ?? "").bold() }
                DynamicIslandExpandedRegion(.bottom) { Text(context.state.headline) }
            } compactLeading: {
                Image(systemName: "car.fill")
            } compactTrailing: {
                PickupCountdown(state: context.state)
            } minimal: {
                Image(systemName: "car.fill")
            }
        }
    }
}

struct PickupCountdown: View {
    let state: TripActivityAttributes.ContentState

    var body: some View {
        if let unix = state.pickupAtUnix {
            let pickup = Date(timeIntervalSince1970: unix)
            // Counts down on its own: the server pushes only when the estimate changes.
            Text(timerInterval: Date.now...max(pickup, Date.now), countsDown: true)
                .monospacedDigit()
                .frame(maxWidth: 56)
        } else if let minutes = state.etaMinutes {
            Text("\(minutes) min")
        }
    }
}
```

### Apple Pay request for a fare that is not final yet

```swift
import PassKit

func ridePaymentRequest(estimate: Decimal, currencyCode: String, countryCode: String) -> PKPaymentRequest {
    let request = PKPaymentRequest()
    request.merchantIdentifier = "merchant.com.example.rides"
    request.supportedNetworks = [.visa, .masterCard, .amex]
    request.merchantCapabilities = .threeDSecure
    request.countryCode = countryCode
    request.currencyCode = currencyCode
    // .pending tells the rider the final amount is not known yet.
    let amount = NSDecimalNumber(decimal: estimate)
    request.paymentSummaryItems = [
        PKPaymentSummaryItem(label: "Estimated fare", amount: amount, type: .pending),
        PKPaymentSummaryItem(label: "Example Rides", amount: amount, type: .pending)
    ]
    return request
}
// The payment token is exchanged with the provider for a paymentMethodId; the idempotent
// booking request carries that ID, and the server places a hold with the provider and captures at completion.
```

### Driver app: background location with adaptive cadence and batching

```swift
import CoreLocation

struct LocationSample: Codable, Sendable {
    let lat: Double, lng: Double, heading: Double, speed: Double, accuracy: Double
    let recordedAt: Date
}

protocol LocationUploader: Sendable {
    /// Socket when connected, HTTP batch otherwise. Throws if both fail.
    func upload(_ batch: [LocationSample]) async throws
}

enum DriverMode: Sendable { case available, enRoute, onTrip }

actor DriverLocationReporter {
    private let uploader: any LocationUploader
    private var backgroundSession: CLBackgroundActivitySession?
    private var loop: Task<Void, Never>?
    private var buffer: [LocationSample] = []        // also persisted to disk in production
    private var lastKept: Date?
    private var mode: DriverMode = .available
    private let maxBuffered = 150                    // about 10 minutes at one sample per 4 s

    init(uploader: any LocationUploader) { self.uploader = uploader }

    /// Must be called from the Go Online tap, while the app is in the foreground.
    func goOnline() {
        guard loop == nil else { return }
        backgroundSession = CLBackgroundActivitySession() // keeps updates flowing in background
        loop = Task { await self.consume() }
    }

    func goOffline() {
        loop?.cancel()
        loop = nil
        backgroundSession?.invalidate()
        backgroundSession = nil
    }

    func setMode(_ newMode: DriverMode) { mode = newMode }

    private func consume() async {
        do {
            for try await update in CLLocationUpdate.liveUpdates(.automotiveNavigation) {
                guard let location = update.location else { continue }
                await record(location)
            }
        } catch {
            // Updates ended; the UI shows the driver as having a location problem.
        }
    }

    private func record(_ location: CLLocation) async {
        let interval: TimeInterval = switch mode {
        case .enRoute, .onTrip: 4
        case .available: location.speed > 1 ? 10 : 30   // remote config in production
        }
        if let lastKept, location.timestamp.timeIntervalSince(lastKept) < interval { return }
        lastKept = location.timestamp
        buffer.append(LocationSample(lat: location.coordinate.latitude, lng: location.coordinate.longitude,
                                     heading: location.course, speed: location.speed,
                                     accuracy: location.horizontalAccuracy, recordedAt: location.timestamp))
        if buffer.count > maxBuffered { buffer.removeFirst(buffer.count - maxBuffered) } // ring buffer
        let batch = buffer // normally one sample; more after a failed upload
        do {
            try await uploader.upload(batch)
            // Drop only what was sent; see the note below about reentrancy.
            buffer.removeFirst(min(batch.count, buffer.count))
        } catch {
            // Keep the buffer; the next sample retries. The server fans out only the newest point.
        }
    }
}
```

> [!NOTE]
> `removeFirst(min(batch.count, buffer.count))` is correct here only because the consume loop awaits `record`, so no sample is appended or trimmed while the upload is in flight. The cost is that a slow upload delays processing of the next location. If you move the upload into its own task to avoid that, actor state can change across the `await`, so tag samples with a sequence number and remove by sequence. That is the safe pattern whenever an actor's state may change during a suspension.

## Pitfalls and interview traps

> [!TRAP]
> **"The rider app keeps tracking in the background with a socket."** The rider app has no background mode, so it is suspended and the socket dies. Background status is the Live Activity updated by `liveactivity` pushes plus alert pushes; on foreground the app fetches the active ride and reconnects.

> [!TRAP]
> **Treating a booking timeout as a failure.** The server may have created the ride. Show "Checking your request", read the active ride, and resend only with the same idempotency key. Telling the rider to try again is how two cars arrive.

> [!TRAP]
> **Updating the Live Activity with a high-priority push for every ETA tick.** High-priority updates are budgeted; once the budget is spent, updates are delayed. Use `Text(timerInterval:)` for countdowns, low priority for routine changes, and high priority with an alert only for moments that matter.

> [!TRAP]
> **Applying every position to SwiftUI state.** A `@Published` or observable coordinate updated every second re-evaluates the whole screen. Drive the annotation directly from a latest-wins stream and animate with Core Animation.

> [!WARNING]
> **Strict decoding in `ContentState`.** A new status on the server makes the system fail to decode the push, and the Live Activity freezes on the old state without any error in your app. Decode enums tolerantly and test pushes for every status against the oldest supported version.

Other misses:

- Asking riders for Always location.
- Ignoring approximate location, so pickup lands a kilometre away.
- Recreating the map on each screen of the journey.
- Using the device clock for the driver's offer countdown.
- No plan for 3-D Secure while the rider is in the bank app.

## Interview questions

### Q1. How does the rider see the driver move smoothly when updates arrive every few seconds?

Over a WebSocket while the tracking screen is open, the gateway forwards the driver's latest position every 3 to 5 seconds. The app consumes positions through an `AsyncStream` with `.bufferingNewest(1)`, so stale ones are dropped if the main actor is busy. Each new fix is animated from the displayed position over roughly the time between the fixes' timestamps, clamped to a sensible range, with linear timing and shortest-arc heading. Out-of-order fixes are dropped, large gaps teleport, and a late update gets at most one interval of dead reckoning. With `MKMapView`, changing a KVO-compliant annotation coordinate inside `UIView.animate` animates it.

### Q2. WebSocket, polling or push for driver positions?

WebSocket in the foreground: sub-second latency, one connection, tiny frames, and the gateway can apply latest-wins throttling. Polling every few seconds is the fallback when the socket keeps failing, for example behind a hostile proxy. Push is not a telemetry channel: APNs is best effort, throttled and coalesced, and the rider app is not running in the background anyway. In the background, the rider sees status and ETA through the Live Activity, not the car's position.

### Q3. Walk me through the trip state machine on the client.

The server owns it: searching, driver assigned, arrived, on trip, completed, paid, plus cancelled and no drivers. The client's only local state is "requesting", between the tap and the first answer. Every snapshot from HTTP, the socket or a push carries a per-ride version, and one reducer applies it only if the version is higher, so duplicates and reordering are harmless. The Swift model is an enum with associated values so each state carries only valid data, and an `unknown` case handles statuses added later. Clients send intents like cancel, and the server answers with the resulting snapshot.

### Q4. How do you make sure one tap creates exactly one ride?

The tap creates a client request ID that is persisted before the request is sent and used as the idempotency key on every attempt. Retries use backoff with jitter and the same key; a second tap joins the in-flight task. The server returns the original ride for a repeated key and enforces one active ride per rider, returning the existing ride on conflict. If the retry window ends without an answer, the outcome is unknown, so the app reads the active ride before doing anything else. On relaunch, a leftover pending record is resolved the same way.

### Q5. What runs when the rider app goes to the background?

Almost nothing. The socket closes after a short grace period, `beginBackgroundTask` covers an in-flight cancel or tip, and then the app is suspended. The Live Activity, updated by `liveactivity` pushes from the server, shows status and ETA on the Lock Screen and in the Dynamic Island, and alert pushes cover key moments like driver arrived. When the rider returns, the app fetches the active ride, reconnects and subscribes with its last version, and the reducer applies the newest snapshot.

### Q6. How do you build the Live Activity for a trip?

The attributes and a small `ContentState` (status, ETA, pickup time, driver name, plate) live in a package shared by the app and the widget extension. When the ride enters searching, the app starts the activity with `pushType: .token`, iterates `pushTokenUpdates` and registers every token with the server, because tokens can change. The server sends `liveactivity` pushes with the new content state: low priority for ETA changes, high priority with an alert for driver arrived. The view uses `Text(timerInterval:)` for the countdown so it ticks without pushes, sets stale dates, and shows a waiting style when stale. The server ends it with an `end` event, and the app also ends it if running. Push-to-start (iOS 17.2) covers rides booked elsewhere.

### Q7. What can go wrong with Live Activity updates?

The content state can fail to decode if the server sends a status the installed version does not know, which silently freezes the activity, so enums decode tolerantly. High-priority updates are budgeted, so sending one per ETA tick gets updates delayed; countdowns should be local and routine updates low priority. Tokens change, so registration must be a stream. Users can disable Live Activities, so the server must tolerate no token and rely on alerts. Payloads must stay under the 4 KB limit, and the Lock Screen is public, so the content must not reveal private data like the rider's home address.

### Q8. How do you handle location in the rider app?

When In Use only, requested in context on the pickup screen; on iOS 18+ through a `CLServiceSession`. I read `CLLocationUpdate.liveUpdates()` as an async sequence until a fix is accurate enough or a timeout passes, then stop. If the user granted only approximate location, I ask for temporary full accuracy with a purpose key, and if they refuse I let them place a pin. The rider app never uses background location; it does not need it, and asking would cost trust and review scrutiny.

### Q9. How does the driver app keep reporting location in the background?

The location background mode is declared, and updates start from the Go Online tap while the app is in the foreground. On iOS 17+, a `CLBackgroundActivitySession` is held while online and `CLLocationUpdate.liveUpdates(.automotiveNavigation)` feeds an actor; with the older API, `allowsBackgroundLocationUpdates`, no automatic pausing and the automotive activity type. The system shows the background location indicator. Cadence adapts to the driver's mode, speed, thermal state and Low Power Mode, all from remote config. Samples go into a bounded buffer and are uploaded in batches over the socket or HTTP, so tunnels cost nothing but latency. If the system kills the app, the server marks the driver offline after missed heartbeats.

### Q10. How do you hand off payment in this flow?

Rides are a physical service, so no In-App Purchase. Apple Pay builds a payment request whose summary items use the pending type with the estimated fare, and the token is exchanged with the provider for a payment method ID that the idempotent booking request carries. The server places an authorisation hold through the payment provider and captures the final amount at completion; later charges like tips use the provider's merchant-initiated payments. Cards are tokenised by the provider's SDK, which also runs 3-D Secure; the booking state survives the rider switching to the bank app and returns through a universal link. Capture failures after the trip become a balance, not a blocked rider.

### Q11. What changes in markets with slow, unreliable networks?

Everything that costs a round trip or a byte gets scrutiny. Compact payloads, an aggregate endpoint for the home screen, HTTP/2 or HTTP/3 with connection reuse, and QUIC for better behaviour under loss and network changes. `waitsForConnectivity` for reads, short request timeouts with retries for idempotent calls, and a longer budget with an explicit unknown state for booking. An app-level health check instead of trusting the path monitor behind captive portals. Cached city config and places so the app works offline enough to show something. Small binary, testing on the oldest supported iPhone, Network Link Conditioner in development, and sometimes a phone or SMS fallback for booking.

### Q12. How does the driver app handle offers when it is backgrounded during navigation?

Offers arrive on the socket when the app is in the foreground. When the driver is in a navigation app, our app keeps running because of the location background mode, but the UI is not visible, so the offer also arrives as an alert push with the time-sensitive interruption level, which breaks through Focus when the user allows it. The deadline is set by the server and the countdown uses a server clock offset. Accepting is an idempotent intent with the offer ID, and the server applies first valid accept wins, telling other drivers the offer was taken.

### Q13. MapKit or a third-party map SDK?

I put the map behind a protocol and choose per market. MapKit is free, small and well integrated, including the SwiftUI `Map` for static screens and `MKMapView` for animated annotations. A third-party SDK may have better coverage, traffic or styling in some regions and the same SDK on Android, at the cost of money, binary size and launch time. Geocoding, autocomplete and routing go through a server proxy either way, so keys stay off the device and providers can change without a release.

### Q14. What would you monitor for this app?

The booking funnel from quote to completed, booking outcomes including how often unknown resolved to an existing ride (proof idempotency is doing its job), position freshness as display time minus the driver's recorded time, socket success and reconnects by market and network type, Live Activity starts, token registrations and push-to-update latency, payment authorisation and 3-D Secure abandonment, and crash-free sessions, hangs and memory terminations on the map screen. All by app version and market, with kill switches to fall back to polling, lower the position rate or disable Live Activity starts.

## Recap

- The server owns ride state, price and matching; the rider app renders versioned snapshots through one reducer and sends intents.
- `requesting` is the only local state; `unknown` handles statuses added later.
- Booking: persisted idempotency key, retries with jitter, one active ride per rider, and an explicit unknown outcome resolved by reading server state.
- Positions are latest-wins at every hop, including `AsyncStream` with `.bufferingNewest(1)` on the device.
- Interpolate over the fix interval, shortest-arc heading, drop stale fixes, teleport on gaps, animate with Core Animation on one long-lived map.
- Rider location: When In Use, temporary full accuracy for pickup, no background location.
- Background: Live Activity with push token stream, priorities, stale dates and tolerant decoding; alert pushes for key moments.
- Payment: Apple Pay with pending items, hold at request, capture at completion, 3-D Secure through the provider SDK.
- Poor networks: compact payloads, fewer round trips, HTTP/3, realistic timeouts, cached config, captive portal awareness.
- Driver app: location background mode with `CLBackgroundActivitySession`, adaptive cadence, buffered batch uploads, time-sensitive offer notifications.
