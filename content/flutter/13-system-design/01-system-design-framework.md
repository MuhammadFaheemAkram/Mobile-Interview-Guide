---
title: The Mobile System Design Framework
summary: How mobile design rounds differ from backend ones, a time-boxed framework for 45 to 60 minutes, what senior and staff candidates are scored on, and the API, versioning, flag and update decisions every answer needs.
level: senior
tags: [system-design, architecture, api-design, versioning, feature-flags, interviews]
checked: 2026-12-23
---

## Overview

Near the end of a ride-hailing design, the candidate says: "Then the app moves to `/v2/rides` and we delete the old endpoint." The interviewer nods and asks: "Six percent of our riders still open a version from last spring. What do they see tomorrow morning?"

They see an error when they ask for a ride. The old endpoint has to stay until very few people use it, because nobody can change an app that is already on a phone. A version header, tolerant parsing and a screen that asks for an update only help if they were in the version from last spring. That is why this page treats old versions as part of the design, long before the wrap-up.

A **mobile system design round** gives you a product prompt ("Design Instagram's feed", "Design offline notes") and 45 to 60 minutes. You design the **client**: its modules, data flow, local storage, networking, realtime, background work, performance and rollout, plus the **contract** with the backend. You are not expected to design sharded databases, but you must know enough about the backend to argue for the API you want.

Interviewers want to know: can this person own a large mobile surface end to end, decide with incomplete information, and explain the cost of each decision? Staff candidates are also expected to shape the problem and to anticipate organisational and operational issues.

Below you will find a repeatable framework, the decisions that come up in almost every prompt (API style, pagination, versioning, flags, forced updates), and a checklist to run in your head. The case studies in this section apply it.

## How it works under the hood

### How mobile rounds differ from backend rounds

The biggest mistake experienced backend-leaning candidates make is answering a mobile prompt with load balancers and databases. The mobile round has different first-class concerns.

| Concern | Backend round | Mobile round |
| --- | --- | --- |
| Unit of scale | Requests per second, data volume | Millions of devices, each with its own state, OS version and network |
| Deployment | You deploy when you want, roll back in minutes | Store review, staged rollout, users on old versions for months, no real rollback |
| Failure model | Node failure, partitions | Flaky network, process death, background limits, low memory, low battery |
| State | Server is the source of truth | Client keeps a local copy that must stay consistent with the server |
| Performance | Latency percentiles, throughput | Cold start, frame time (16.7 ms at 60 Hz, 8.3 ms at 120 Hz), memory, battery, app size |
| Security | Trusted environment | The device is hostile: binaries can be decompiled, traffic intercepted, storage read on rooted devices |
| Observability | Logs and traces you control | Sampled client telemetry, crash reports, delayed uploads, privacy limits |
| Contract | You own both sides | The API must serve every app version still in the wild |

> [!SENIOR]
> Say this difference out loud in the first minute: "I will focus on the client, and I will treat the server as something I negotiate a contract with. The hard parts on mobile are usually offline behaviour, background limits, battery and the fact that I cannot roll back a binary." It signals that you know which round you are in.

### The framework at a glance

```mermaid
flowchart TD
  A["1. Clarify the product"] --> B["2. Requirements and numbers"]
  B --> C["3. API and data contract"]
  C --> D["4. Client architecture"]
  D --> E["5. Data flow and state"]
  E --> F["6. Offline and caching"]
  F --> G["7. Realtime"]
  G --> H["8. Performance, battery, network"]
  H --> I["9. Security and privacy"]
  I --> J["10. Testing, observability, rollout"]
  J --> K["11. Trade-offs and wrap-up"]
```

Steps 6 to 9 are where the interviewer usually picks one or two areas to go deep. You do not cover all of them equally; you cover all of them briefly and the important ones thoroughly.

| Step | 45-minute round | 60-minute round | Output on the whiteboard |
| --- | --- | --- | --- |
| Clarify the product | 3 min | 4 min | Core user journeys, platforms, who the users are |
| Requirements and numbers | 4 min | 6 min | Functional list, non-functional list, 3 to 5 numbers, out of scope |
| API and data contract | 6 min | 8 min | Endpoints or channels, key models, pagination, error and idempotency rules |
| Client architecture | 7 min | 9 min | Box diagram: UI, state, domain, data, platform services, backend touchpoints |
| Data flow and state | 5 min | 6 min | One flow traced end to end, single source of truth named |
| Deep dives: offline, realtime, performance, security | 13 min | 18 min | Two or three deep dives, driven by the prompt and the interviewer |
| Testing, observability, rollout | 4 min | 5 min | Test pyramid, metrics, flags, staged rollout |
| Trade-offs and wrap-up | 3 min | 4 min | What you would change at 10x, what you skipped and why |

> [!TIP]
> Keep a visible clock. If the interviewer has not pulled you into a deep dive by minute 20 of a 45-minute round, pick one yourself: "The riskiest part of this design is the offline send pipeline, let me go deep there."

### Step 1: Clarify the product

You are trying to find the two or three questions whose answers change the architecture. Generic questions ("how many users?") are fine but weak on their own. Strong questions are product-shaped:

- Which user journeys matter most? For a chat app: send and receive text first; media, groups, calls later?
- Which platforms? iOS and Android with one Flutter codebase, tablets, web? Is any part native already (Add-to-App)?
- Is offline a requirement or a nice-to-have? "Must work for days offline" is a different architecture from "show a cached screen".
- How fresh must data be? Seconds (live location, chat), minutes (feed), hours (catalogue)?
- What is the business-critical action? Booking a ride, sending a payment, completing a work order. That action gets idempotency, retries and the strongest observability.
- Are there regulatory or privacy constraints? Health, payments, children, data residency.

Write the answers down as assumptions if the interviewer says "you decide". Deciding is part of the test.

### Step 2: Requirements and back-of-envelope numbers

Split into **functional** (what the user can do), **non-functional** (how well), and **out of scope**. Then put numbers on the constraints that drive design. Mobile numbers are per device, not per data centre.

| Quantity | Typical figure (assumption, adjust to the prompt) | Why it matters |
| --- | --- | --- |
| Cold start budget | under 2 s to first useful frame on a mid-range Android | Decides what you load eagerly and what you defer |
| Frame budget | 16.7 ms at 60 Hz, 8.3 ms at 120 Hz | Decides what runs in isolates and how lists are built |
| Payload per list page | 20 items x 1 to 2 KB JSON = 20 to 40 KB, about 5 to 10 KB gzipped | Page size and prefetch distance |
| Image per feed item | 50 to 150 KB at phone resolution | Memory and data budget |
| Realtime message | 100 to 300 bytes per update | Socket vs polling cost |
| Local storage | Tens to hundreds of MB before users notice | Cache eviction policy |
| Users on old app versions | often 5 to 15 percent more than 3 months behind | How long the API must stay compatible |
| Push payload limit | 4 KB for both APNs and FCM | What fits in a push vs needs a fetch |

You do not need precise numbers; you need to show that you reason with them. "Location every 4 seconds at 120 bytes is 30 bytes per second, about 100 KB per hour of trip before protocol overhead, so bandwidth is not the problem, radio wake-ups and GPS are" is the kind of sentence interviewers remember.

### Step 3: API and data contract

From the client's perspective, choose the transport per interaction, not one transport for everything.

| Option | Good for | Costs and limits on mobile |
| --- | --- | --- |
| REST over HTTP/2 or HTTP/3 | CRUD, cacheable reads, simple tooling | Over- and under-fetching; many round trips on slow networks unless you design aggregate endpoints |
| GraphQL | Many screens with different shapes, fast product iteration, one round trip per screen | Caching is harder (POST, normalised cache needed), query cost control on the server, persisted queries recommended |
| gRPC | Typed contracts, streaming, efficient protobuf payloads, internal service-to-app APIs | Needs HTTP/2, proxies and browsers need gRPC-Web, debugging is harder, protobuf schema discipline required |
| WebSocket | Bidirectional low-latency streams: chat, live location, presence | Long-lived connection costs battery; you own reconnect, heartbeats, auth refresh and resume |
| Server-Sent Events | Server-to-client streams over plain HTTP | One direction only; client-to-server goes through normal requests |
| MQTT | Very small frames, QoS levels, many devices on flaky networks | Needs a broker; topic design and auth are their own project |
| Push notifications (APNs, FCM) | Reaching the app when it is not running | Best effort, no ordering, throttled, 4 KB payload, user can disable |
| Polling | Simple, works everywhere | Wastes radio and battery when nothing changes; good as fallback |

Then define the **key models** and the rules around them:

- IDs: server IDs plus **client-generated IDs** (UUID v7 or ULID) for anything the user creates offline, so retries and optimistic UI work.
- **Idempotency**: every mutation that costs money or creates a resource carries an idempotency key; the server returns the original result on a retry.
- **Errors**: a stable error code enum the client can switch on, a human message the client may show, and a retry hint (`Retry-After`).
- **Timestamps**: server time in UTC; never trust device clocks for ordering.

#### Pagination

| Style | How it works | Pros | Cons |
| --- | --- | --- | --- |
| Offset or page number | `?offset=40&limit=20` | Trivial, can jump to page N | Duplicates or gaps when items are inserted or removed between requests; slow at deep offsets |
| Cursor (opaque) | Server returns `nextCursor`; client sends it back | Stable under inserts, server can change the encoding, works with ranked feeds | No random access; cursors may expire |
| Keyset | `?before=2026-12-01T10:00Z&beforeId=123` | Stable, index-friendly | Client must know the sort key; awkward for ranked feeds |

For anything that changes while the user scrolls (feeds, chats, notifications), use **opaque cursors**. Ask the server to put the sort key and a snapshot or ranking version inside the cursor so it can return a consistent next page.

### Step 4: Client architecture and how to draw it

Draw layers left to right or top to bottom, and keep platform services separate from domain logic. A diagram that works for almost every prompt:

```mermaid
flowchart TD
  subgraph UI["Presentation"]
    S["Screens and widgets"] --> VM["State holders: Notifier, Bloc, ViewModel"]
  end
  subgraph DOMAIN["Domain"]
    UC["Use cases and domain models"]
  end
  subgraph DATA["Data"]
    R["Repositories"] --> DB["Local DB: drift or SQLite"]
    R --> API["API client: REST or GraphQL"]
    R --> RT["Realtime client: WebSocket"]
    R --> OB["Outbox and sync worker"]
  end
  subgraph PLATFORM["Platform services"]
    P1["Push"]
    P2["Location"]
    P3["Background tasks"]
    P4["Secure storage"]
  end
  VM --> UC --> R
  R --> PLATFORM
  API --> BE["Backend APIs"]
  RT --> GW["Realtime gateway"]
  P1 --> PN["APNs and FCM"]
```

What to say while drawing:

1. **Presentation** only renders state and forwards intents. No networking in widgets.
2. **State holders** (Riverpod Notifiers, Blocs, or ViewModels in the Flutter team's MVVM guide) expose immutable state and commands.
3. **Repositories** own the data for one domain and decide cache vs network. They expose streams from the local database.
4. **Local database is the single source of truth** for anything offline-capable. Network results are written into it; the UI observes it.
5. **Platform services** sit behind interfaces so they can be faked in tests and swapped per platform (FFIgen or JNIgen bindings, Pigeon, or plugins).
6. **Modules**: name the feature packages (for example `feature_booking`, `feature_chat`, `core_network`, `core_design_system`) if the prompt involves several teams.

### Step 5: Data flow and state

Trace one important flow end to end. A good default is **unidirectional data flow**:

```mermaid
flowchart LR
  U["User taps Send"] --> I["Intent to state holder"]
  I --> W["Write to local DB and outbox"]
  W --> UI["UI updates from DB stream"]
  W --> SY["Sync worker sends to server"]
  SY --> ACK["Server ack updates DB row"]
  ACK --> UI
```

Name where each piece of state lives:

| State kind | Where it lives | Example |
| --- | --- | --- |
| Ephemeral UI state | Widget state | Text field focus, animation progress |
| Screen state | State holder | Loading, error, filters |
| Domain data | Local DB, observed through repositories | Messages, rides, posts |
| Session and settings | Secure storage and preferences | Tokens, theme, feature flag cache |
| Server-only truth | Backend | Payment status, matching decisions |

### Step 6: Offline and caching

Decide the **offline level** explicitly:

1. **Online only**: show an error state, retry button.
2. **Read cache**: last known data with a "last updated" stamp (stale-while-revalidate).
3. **Queued writes**: user actions are stored in an outbox and sent later.
4. **Offline-first**: the app works for days; sync is a protocol with conflict resolution.

Cache layers to mention: HTTP cache (ETag, `Cache-Control`), in-memory cache (LRU, bounded), local DB, image cache on disk, and prefetch. Always state eviction: by size, by age, by user (log out clears everything).

### Step 7: Realtime

Ask how fresh data must be and how often it changes, then choose:

- Changes rarely, freshness of minutes: pull on resume, plus a silent push to hint "something changed".
- Changes often while a screen is open: WebSocket or SSE while foregrounded, closed in background.
- Must reach the user when the app is closed: push notification, with the content fetched when opened.

Every realtime design needs: authentication on connect, heartbeats, reconnect with exponential backoff and jitter, a **resume token or sequence number** to fill gaps, and a fallback (polling) when the socket keeps failing.

### Step 8: Performance, battery and network

- **Startup**: defer non-critical initialisation, avoid synchronous disk reads before first frame, warm the Flutter engine early in Add-to-App setups.
- **Rendering**: lazy lists, fixed item extents where possible, `RepaintBoundary` around expensive animations, images decoded at display size.
- **Heavy work**: JSON parsing of large payloads, image processing, hashing and encryption run in isolates (`Isolate.run`).
- **Network**: batch requests, compress, use HTTP/2 multiplexing (Dart's own `HttpClient` speaks only HTTP/1.1, so this needs `cronet_http`, `cupertino_http` or similar), avoid chatty polling, adapt to connection type and Data Saver.
- **Battery**: radio wake-ups are expensive; one burst of five requests costs less than five requests spread over a minute. GPS and wake locks are the other big costs.

### Step 9: Security and privacy

- Tokens in Keychain or Keystore (through `flutter_secure_storage` or native code), short-lived access tokens, refresh tokens rotated.
- TLS everywhere; certificate pinning only if a rule demands it, with a rotation plan (public keys you control plus a backup, an expiry and a remote kill switch).
- Encrypt local databases holding sensitive data (SQLCipher), protect files with iOS data protection classes.
- Never ship secrets in the binary; assume it will be decompiled.
- Minimise data collection, strip EXIF location before upload where appropriate, follow App Store privacy labels and Google Play data safety rules.
- Abuse: rate limits server side, device integrity checks (App Attest, Play Integrity) for high-value actions.

### Step 10: Testing, observability and rollout

- **Tests**: unit tests on domain and repositories with fakes, widget tests on screens, golden tests on design-system components, integration tests on the critical journey, Patrol where native dialogs (permissions, notifications) are involved.
- **Observability**: crash-free sessions, ANR rate on Android, cold start time, slow and frozen frames, API error rate by endpoint and app version, business funnels (for example request ride to driver assigned), and feature-specific health metrics (outbox depth, socket reconnects per hour).
- **Rollout**: everything risky behind a remote flag, staged store rollout (Play staged rollout percentages, App Store phased release over 7 days), server-side kill switches, and a forced-update path for the worst case.

### Step 11: Trade-offs and wrap-up

End with a short list: the two or three biggest decisions, the alternative you rejected for each and why, what you would change at 10x scale, and what you deliberately left out. Interviewers often score this part heavily because it shows judgement.

### Versioning and backward compatibility with old app versions

On the web you deploy once and everyone has the new client. On mobile, every version you ever shipped can still be calling your API. Rules that keep you safe:

1. **Additive changes only** on existing endpoints: add optional fields, never rename or change the meaning of existing ones.
2. **Tolerant reader** on the client: ignore unknown fields, map unknown enum values to an `unknown` case instead of throwing, treat missing optional fields as defaults.
3. **Version the contract explicitly**: send `X-App-Version`, `X-Platform` and an API or schema version header on every request. The server can then branch behaviour, and you can measure who is still on old versions.
4. **Breaking changes** get a new endpoint or a new version (`/v2/rides`), and the old one stays until the usage of old app versions falls below an agreed threshold.
5. **Capability negotiation**: the client declares features it supports (`supports: ["fare_breakdown_v2", "tip_after_trip"]`), the server only sends new shapes to clients that can render them.
6. **Server-driven UI** for fast-changing surfaces needs its own versioned component catalogue with a fallback for unknown components.

> [!WARNING]
> A single strict `fromJson` that throws on an unknown enum value can crash every old client the day the backend adds a new ride status. This is one of the most common real-world mobile incidents. Parse defensively at the edge.

### Feature flags

Feature flags decouple **deploy** (binary in the store) from **release** (feature visible). Kinds of flags:

| Flag type | Lifetime | Example |
| --- | --- | --- |
| Release toggle | Weeks | New checkout behind `checkout_v2` |
| Experiment | Weeks | A/B test of two feed layouts |
| Ops or kill switch | Permanent | Disable live map animations under load |
| Permission or entitlement | Permanent | Feature only for enterprise tenant |

Client concerns:

- **Defaults compiled in**: the app must work if the flag service is unreachable on first launch.
- **Fetch and activate timing**: fetch in background, activate at a safe point (next cold start or screen entry), never flip a flag mid-flow.
- **Stickiness**: experiments assign users server side by a stable ID, so reinstalling does not change the variant.
- **Evaluation logging**: log exposure when the flag is evaluated for something the user actually sees, not when it is fetched, to avoid diluting experiment results.
- **Cleanup**: every flag has an owner and an expiry date; stale flags are technical debt that multiplies test paths.

### Forced and soft updates

You need a way to stop old versions when they are broken or insecure.

- Server or remote config returns `minimumSupportedVersion` and `recommendedVersion` per platform.
- On launch and on resume, the app compares its version. Below minimum: blocking screen with a store link. Below recommended: dismissible banner.
- On Android, the Play in-app updates API offers immediate (blocking) and flexible (background download) flows. iOS has no equivalent API; you deep link to the App Store page.
- Also handle it reactively: the API can return a specific error code (for example HTTP 426 Upgrade Required with a body code) so even a client that skipped the config check gets blocked.
- Use it rarely. Forced updates cost conversions, especially in markets with expensive data.

### What interviewers score: senior vs staff

| Dimension | Senior signal | Staff signal |
| --- | --- | --- |
| Problem framing | Asks good clarifying questions, states assumptions | Reframes the problem, finds the business-critical path, challenges a requirement with data |
| Architecture | Clean layers, clear module boundaries, single source of truth | Designs for several teams, ownership boundaries, evolution over years |
| Depth | Goes deep on one or two hard parts with correct mechanics | Goes deep and connects the detail to cost, reliability and team impact |
| Trade-offs | Names alternatives and picks one with reasons | Quantifies trade-offs, knows when the answer changes (scale, market, team) |
| Operations | Mentions logging, crash reporting, tests | Defines SLOs, alerts, dashboards, rollout and rollback strategy, incident playbooks |
| Platform awareness | Knows iOS and Android background limits | Designs around them, knows policy and store constraints, plans for OS changes |
| Communication | Structured, checks in with interviewer | Drives the session, manages time, adapts when the interviewer pushes |

### The reusable checklist

Run through this list silently before you say you are done:

1. Core journeys and the one business-critical action identified.
2. Numbers: payload size, frequency, storage, number of items, old-version share.
3. API per interaction: request-response, stream, push; pagination; idempotency; error codes.
4. Client architecture drawn with modules and platform services.
5. Single source of truth named; one flow traced end to end.
6. Offline level chosen; cache layers and eviction stated.
7. Realtime: connect, heartbeat, reconnect with backoff, resume, fallback.
8. Background behaviour on iOS and Android stated separately.
9. Performance: startup, lists, images, isolates; battery cost of radio and sensors.
10. Security: token storage, local encryption, pinning plan, privacy.
11. Testing strategy and fakes for platform services.
12. Metrics, alerts, flags, staged rollout, forced update.
13. Trade-offs, what changes at 10x, what is out of scope.

## Code examples

These snippets are the kind of code you might sketch when the interviewer asks "show me how the client handles that". They are small on purpose.

### Tolerant parsing of an evolving enum

```dart
// Server may add statuses at any time. Old clients must not crash.
enum RideStatus {
  requested,
  driverAssigned,
  driverArriving,
  onTrip,
  completed,
  cancelled,
  unknown; // catch-all for values this app version does not know

  static RideStatus fromWire(String? value) => switch (value) {
        'requested' => requested,
        'driver_assigned' => driverAssigned,
        'driver_arriving' => driverArriving,
        'on_trip' => onTrip,
        'completed' => completed,
        'cancelled' => cancelled,
        _ => unknown, // never throw on unknown input
      };
}

final class RideDto {
  const RideDto({required this.id, required this.status, this.fareCents});

  final String id;
  final RideStatus status;
  final int? fareCents; // optional: older servers may not send it

  factory RideDto.fromJson(Map<String, Object?> json) => RideDto(
        id: json['id']! as String,
        status: RideStatus.fromWire(json['status'] as String?),
        fareCents: (json['fare_cents'] as num?)?.toInt(),
      );
}
```

### Version and idempotency headers on every request

```dart
import 'package:dio/dio.dart';
import 'package:uuid/uuid.dart';

class ClientContextInterceptor extends Interceptor {
  ClientContextInterceptor({
    required this.appVersion,
    required this.platform,
    required this.capabilities,
  });

  final String appVersion; // e.g. read once from package_info_plus at startup
  final String platform; // 'ios' or 'android'
  final List<String> capabilities;

  @override
  void onRequest(RequestOptions options, RequestInterceptorHandler handler) {
    options.headers['X-App-Version'] = appVersion;
    options.headers['X-Platform'] = platform;
    options.headers['X-Capabilities'] = capabilities.join(',');

    // Mutations get an idempotency key unless the caller supplied one,
    // so a retry after a timeout cannot create a second resource.
    final isMutation = options.method != 'GET' && options.method != 'HEAD';
    if (isMutation && !options.headers.containsKey('Idempotency-Key')) {
      options.headers['Idempotency-Key'] = const Uuid().v7();
    }
    handler.next(options);
  }
}
```

> [!NOTE]
> Generating the idempotency key inside the interceptor protects transport-level retries only. For user-level retries (the user taps again, or the app restarts and resends from an outbox) the key must be created once when the action is created and stored with it. The case studies show that pattern.

### Cursor pagination in a repository

```dart
final class Page<T> {
  const Page({required this.items, required this.nextCursor});
  final List<T> items;
  final String? nextCursor; // null means no more pages
}

abstract interface class FeedApi {
  Future<Page<FeedItemDto>> fetch({String? cursor, int limit});
}

class FeedPager {
  FeedPager(this._api);

  final FeedApi _api;
  final List<FeedItemDto> _items = [];
  String? _cursor;
  bool _hasMore = true;
  Future<void>? _inFlight; // de-duplicates concurrent loadMore calls

  List<FeedItemDto> get items => List.unmodifiable(_items);
  bool get hasMore => _hasMore;

  Future<void> loadMore() {
    if (!_hasMore) return Future.value();
    return _inFlight ??= _load().whenComplete(() => _inFlight = null);
  }

  Future<void> _load() async {
    final page = await _api.fetch(cursor: _cursor, limit: 20);
    // Cursor pagination can still return an item twice if the server
    // re-ranks; de-duplicate by id before appending.
    final known = _items.map((e) => e.id).toSet();
    _items.addAll(page.items.where((e) => !known.contains(e.id)));
    _cursor = page.nextCursor;
    _hasMore = page.nextCursor != null;
  }
}

class FeedItemDto {
  const FeedItemDto(this.id);
  final String id;
}
```

### Typed feature flags with compiled-in defaults

```dart
sealed class Flag<T> {
  const Flag(this.key, this.defaultValue);
  final String key;
  final T defaultValue; // used when remote config has never been fetched
}

final class BoolFlag extends Flag<bool> {
  const BoolFlag(super.key, super.defaultValue);
}

final class IntFlag extends Flag<int> {
  const IntFlag(super.key, super.defaultValue);
}

abstract final class Flags {
  static const liveMapAnimation = BoolFlag('live_map_animation', true);
  static const locationIntervalOnTripMs =
      IntFlag('location_interval_on_trip_ms', 4000);
}

abstract interface class FlagSource {
  Object? rawValue(String key); // backed by remote config, a vendor SDK, etc.
}

class FeatureFlags {
  FeatureFlags(this._source, this._onEvaluated);

  final FlagSource _source;
  final void Function(String key, Object value) _onEvaluated; // exposure log

  T value<T>(Flag<T> flag) {
    final raw = _source.rawValue(flag.key);
    final resolved = raw is T ? raw : flag.defaultValue;
    _onEvaluated(flag.key, resolved as Object); // exposure at use time; the log de-duplicates
    return resolved;
  }
}
```

### Forced and soft update check

```dart
final class AppVersion implements Comparable<AppVersion> {
  const AppVersion(this.major, this.minor, this.patch);

  final int major;
  final int minor;
  final int patch;

  static AppVersion parse(String value) {
    // Accepts '3.12.1' and ignores build metadata like '3.12.1+452'.
    final core = value.split('+').first.split('-').first;
    // A malformed remote value counts as 0, so it can never lock users out.
    final parts = core.split('.').map((p) => int.tryParse(p) ?? 0).toList();
    while (parts.length < 3) {
      parts.add(0);
    }
    return AppVersion(parts[0], parts[1], parts[2]);
  }

  @override
  int compareTo(AppVersion other) {
    if (major != other.major) return major.compareTo(other.major);
    if (minor != other.minor) return minor.compareTo(other.minor);
    return patch.compareTo(other.patch);
  }
}

enum UpdateRequirement { none, recommended, required }

UpdateRequirement checkUpdate({
  required String current,
  required String minimumSupported,
  required String recommended,
}) {
  final now = AppVersion.parse(current);
  if (now.compareTo(AppVersion.parse(minimumSupported)) < 0) {
    return UpdateRequirement.required; // show blocking screen
  }
  if (now.compareTo(AppVersion.parse(recommended)) < 0) {
    return UpdateRequirement.recommended; // show dismissible banner
  }
  return UpdateRequirement.none;
}
```

## Pitfalls and interview traps

> [!TRAP]
> **Designing the backend instead of the app.** If you spend 15 minutes on database sharding in a mobile round, you have used a third of the time on the part that is not scored. Name the backend services as boxes, agree on the contract, and spend your time on the client.

> [!TRAP]
> **"We will just use WebSockets for everything."** iOS suspends the app within seconds of it leaving the foreground and the socket dies with it; on Android a socket kept open in the background costs battery and is cut off in Doze. Realtime is a foreground concern; background delivery is push, and catch-up happens on resume.

> [!TRAP]
> **Assuming you can roll back.** You can roll back the server and remote config. You cannot roll back a binary on users' phones. The right answer is flags, staged rollout, server-side kill switches, and a forced-update path as last resort.

> [!TRAP]
> **Offset pagination on a live feed.** Inserting new items at the top shifts every offset, so the next page repeats items or skips them. Use opaque cursors and de-duplicate by ID on the client anyway.

> [!WARNING]
> **Unbounded caches.** "We cache everything locally" without an eviction policy turns into a 2 GB app that users delete. Always give a size cap and a policy (LRU by size, by age, by conversation).

Other common mistakes:

- Jumping to a diagram before agreeing on requirements, then redesigning halfway.
- No numbers at all, so every decision sounds like taste.
- Treating iOS and Android background behaviour as the same.
- Forgetting the user is logged out, switches accounts, or reinstalls.
- Forgetting accessibility, localisation and right-to-left layouts when the prompt is UI heavy.
- Never mentioning how you would know the design is working in production.

## Interview questions

### Q1. How is a mobile system design interview different from a backend one?

The mobile round designs the client and its contract with the server. The scale problem is not requests per second but millions of independent devices with their own state, OS version and network. The hard constraints are offline behaviour, process death, background execution limits, battery, memory, frame time and app size, and the fact that a shipped binary cannot be rolled back and will keep calling your API for months. So the answer centres on local data and sync, realtime and push, performance, platform differences, and safe rollout. I still sketch the backend as boxes so I can argue for the API I need, but I do not design its storage layer unless asked.

### Q2. Walk me through how you structure a 45-minute design round.

About 3 minutes clarifying the product and the business-critical action, 4 minutes on functional and non-functional requirements with a few numbers, 6 minutes on the API and data models, 7 minutes drawing the client architecture, 5 minutes tracing one flow and naming the single source of truth, then about 13 minutes on two deep dives chosen by risk or by the interviewer, 4 minutes on testing, observability and rollout, and 3 minutes on trade-offs and what changes at 10x. I keep the clock visible and if nobody steers me into a deep dive by the midpoint, I pick the riskiest part myself.

### Q3. Which clarifying questions do you always ask?

The ones that change the architecture: which journeys matter most and which action is business-critical, which platforms and whether any part is native, how fresh data must be, whether offline is required and for how long, whether there are regulatory constraints like payments or health data, and the rough scale per user (items per screen, messages per day, media sizes). If the interviewer says "your call", I state an assumption and write it down so we can revisit it.

### Q4. How do you choose between REST, GraphQL, gRPC and WebSockets for a mobile app?

I choose per interaction. Cacheable reads and simple CRUD fit REST, especially with aggregate endpoints to avoid many round trips on slow networks. GraphQL fits products with many screens of different shapes and fast iteration, as long as we use persisted queries and a normalised client cache. gRPC fits typed contracts and streaming when the infrastructure supports HTTP/2 end to end. For low-latency bidirectional updates while a screen is open, such as chat or live location, I use a WebSocket, and for one-way server streams SSE is simpler. When the app is not in the foreground, none of these work reliably, so push notifications carry a signal and the app fetches on open. Most real apps mix two or three of these.

### Q5. Why do mobile APIs need cursor pagination rather than offset?

Because mobile lists are long-lived and the underlying data changes while the user scrolls. With offsets, inserting one item at the top shifts every subsequent page, so the user sees duplicates or misses items. An opaque cursor encodes the position in the sort order, and optionally a ranking snapshot, so the next page is stable. Cursors also let the server change its storage or ranking without a client release. The cost is no random page access, which feeds and chats never need. I still de-duplicate by ID on the client because re-ranking can produce overlaps.

### Q6. How do you keep the API compatible with app versions that are a year old?

Additive changes only on existing endpoints, a tolerant reader on the client that ignores unknown fields and maps unknown enum values to an `unknown` case, and explicit version headers so the server knows what each client can handle. Breaking changes go to a new endpoint or version, and the old one is retired only when traffic from old versions drops below an agreed threshold, which I track on a dashboard by app version. For new response shapes I prefer capability negotiation, where the client declares what it supports, over version number comparisons. And a forced-update mechanism exists for the rare case where an old version is unsafe.

### Q7. What is idempotency and why does it matter more on mobile?

An idempotent operation produces the same result however many times it is applied. On mobile, requests time out after the server has already processed them, apps are killed mid-request, and users tap twice, so retries are normal rather than exceptional. For any mutation that creates something or moves money, the client generates an idempotency key when the user action is created, stores it with the pending action, and sends it on every attempt. The server stores the result keyed by it for some window and returns the stored result on a retry. Without it you get duplicate rides, duplicate payments or duplicate messages.

### Q8. How do you draw the client architecture so the interviewer can follow it?

Layered boxes: presentation (screens and state holders), domain (use cases and models), data (repositories over a local database, an API client, a realtime client and an outbox or sync worker), and platform services (push, location, background tasks, secure storage) behind interfaces. Then the backend touchpoints as boxes on the edge: REST or GraphQL gateway, realtime gateway, push providers, CDN. I name the single source of truth, usually the local database for offline-capable data, and then trace one user action through the diagram. If several teams are involved, I group boxes into feature packages and core packages to show ownership.

### Q9. How do feature flags fit into a mobile design, and what goes wrong with them?

They separate shipping the binary from releasing the feature, which matters because binaries cannot be rolled back. I use release toggles, experiments, kill switches and entitlement flags, each with an owner and expiry. On the client, every flag needs a compiled-in default so the app works before the first fetch, values are activated at a safe point rather than mid-flow, and exposure is logged when the variant is actually used on screen, not when flags are fetched, so experiment data is clean. What goes wrong: flags that never get removed multiply test paths, flags flipping mid-session produce inconsistent UI, and experiments assigned on the device change when users reinstall.

### Q10. How do you design forced updates?

Remote config or a version endpoint returns a minimum supported and a recommended version per platform. The app checks on launch and on resume: below minimum shows a blocking screen with a store link, below recommended shows a dismissible prompt. On Android I can use the Play in-app updates API for immediate or flexible updates; on iOS I link to the App Store. The server also returns a specific upgrade-required error code so clients that skipped the check still get blocked. I treat it as a last resort because it costs users, especially where data is expensive, and I prefer kill switches and server-side fixes when they are enough.

### Q11. What do you include in the testing and rollout part of your answer?

Unit tests on repositories, sync logic and state holders with fakes for the network and platform services; widget tests for screens and error states; golden tests for design-system components; integration tests for the critical journey, using Patrol when permission dialogs or notifications are involved; and contract tests or schema checks between client models and the API. For rollout: the feature behind a remote flag, internal and beta tracks first, staged rollout in the stores, dashboards segmented by app version, alerts on crash-free rate and the business funnel, and a kill switch I can flip in minutes.

### Q12. What separates a staff-level answer from a senior one?

A senior answer is a correct, well-reasoned design with clear trade-offs and good depth in one or two areas. A staff answer also shapes the problem: it identifies the business-critical path, questions a requirement when the cost is out of proportion, and plans for evolution over years and across teams. It quantifies trade-offs, defines SLOs and the dashboards and alerts that protect them, describes how the design rolls out and how an incident would be handled, and considers ownership boundaries, platform policy changes and team skills. Staff candidates also manage the session itself: they keep time, check alignment, and adapt when the interviewer changes direction.

### Q13. The interviewer says "assume infinite backend capacity". What changes in your design?

Very little on the client, and saying so is the point. Backend capacity does not fix radio cost, battery, background limits, flaky networks, old app versions or frame budgets. I might poll a bit more aggressively or request bigger pages, but I would still batch, cache, use cursors, keep idempotency, and treat the device as the scarce resource. It is a useful moment to show you know where mobile constraints actually come from.

## Recap

- The mobile round designs the client and its contract; the backend is boxes you negotiate with.
- Use a time-boxed framework: clarify, requirements with numbers, API, architecture, data flow, deep dives, testing and rollout, trade-offs.
- Choose transport per interaction: REST or GraphQL for reads, WebSocket or SSE for foreground realtime, push for background delivery.
- Cursor pagination for anything live; de-duplicate by ID anyway.
- Client-generated IDs and idempotency keys for every important mutation.
- The local database is the single source of truth for offline-capable data.
- Old app versions live for months: additive changes, tolerant readers, version headers, capability negotiation.
- Flags with compiled-in defaults, staged rollout, kill switches, forced update as last resort.
- Always state iOS and Android background behaviour separately.
- Finish with trade-offs, what changes at 10x, and what you left out.
