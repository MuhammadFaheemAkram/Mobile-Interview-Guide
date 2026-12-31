---
title: Structural Patterns
summary: Adapter, Facade, Decorator, Proxy, Composite, Bridge and Flyweight with realistic Flutter examples, from wrapping analytics and map SDKs to const widget canonicalisation.
level: advanced
tags: [architecture, design-patterns, structural, adapter, facade, decorator, proxy, flyweight]
checked: 2026-12-23
---

## Overview

**Structural patterns** describe how to combine objects into larger structures while keeping the pieces loosely coupled. In a mobile codebase they solve very concrete problems: isolating a third-party SDK you may replace next year, presenting one simple API over four services, adding caching or logging without editing a repository, and sharing instances to save memory.

Flutter interviews like these patterns because the framework itself is built from them. The widget tree is a **Composite**. Wrapping a widget in `Padding` or `Opacity` is **Decorator** by composition. `const` widgets are a **Flyweight** the compiler gives you. Being able to point at the framework and say "this is the pattern, and this is why it was chosen" is a strong signal.

## How it works under the hood

### The patterns side by side

Several structural patterns look the same in code: an object that holds another object and forwards calls. The difference is **intent**.

| Pattern | Wraps | Interface exposed | Intent | Flutter example |
| --- | --- | --- | --- | --- |
| Adapter | One incompatible object | A different interface the client expects | Make it fit | `AnalyticsTracker` over Firebase or Mixpanel SDK |
| Facade | Several objects | A new, simpler interface | Make it easy | `CheckoutFacade` over payments, promos, fraud |
| Decorator | One object | The same interface | Add behaviour | `CachedRideRepository` around `RemoteRideRepository` |
| Proxy | One object | The same interface | Control access | Lazy SDK loading, permission gate |
| Composite | Many children | The same interface as a leaf | Treat a tree uniformly | The widget, element and render trees |
| Bridge | An implementation hierarchy | An abstraction hierarchy | Vary both independently | Logger abstraction over log sinks |
| Flyweight | Shared immutable instances | The same object reused | Save memory and work | `const` widgets, `ImageCache`, `TextStyle` reuse |

> [!TIP]
> When asked "what is the difference between Decorator and Proxy?", answer with intent: a decorator **adds** responsibilities and is usually stacked by the client; a proxy **controls access** to the real subject (lazily, remotely, or with permission checks) and usually hides the real subject from the client entirely.

### Why Flutter's tree is a Composite

Every `Widget` has the same contract regardless of whether it has zero children (`Text`), one (`Padding`) or many (`Row`). The framework recursively walks the tree to build elements, lay out render objects and paint, without ever asking "is this a leaf?". `RenderObject` subclasses mirror this with mixins such as `RenderObjectWithChildMixin` and `ContainerRenderObjectMixin`.

```mermaid
flowchart TD
  A["Scaffold"] --> B["Column"]
  B --> C["Padding"]
  B --> D["Row"]
  C --> E["Text leaf"]
  D --> F["Icon leaf"]
  D --> G["Text leaf"]
```

### Why const widgets are a Flyweight

The Dart compiler **canonicalises** constant expressions: two `const` expressions with the same type and identical constant arguments evaluate to the **same instance** (`identical(const EdgeInsets.all(8), const EdgeInsets.all(8))` is `true`). For widgets there is a catch: in debug builds and tests, Flutter's widget creation tracking adds the source location to each widget constant, so `identical(const Text('Pay'), const Text('Pay'))` is `false` there and `true` in profile and release. One `const` expression that runs again always gives the same instance. The framework exploits this. When `Element.updateChild` sees the new widget is the same object as the old one (`Widget.operator ==` is identity and cannot be overridden), it skips rebuilding that child entirely. So `const` gives you shared memory **and** a free rebuild short-circuit.

## Code examples

### Adapter: wrapping a third-party analytics SDK

The app should not care whether events go to Firebase, Amplitude or an in-house pipeline. Define the interface **you** want, then adapt each vendor to it.

```dart
// The app's own contract: small, typed, vendor-neutral.
abstract interface class AnalyticsTracker {
  Future<void> track(AnalyticsEvent event);
  Future<void> identify(String userId, {Map<String, Object> traits = const {}});
}

sealed class AnalyticsEvent {
  const AnalyticsEvent();
  String get name;
  Map<String, Object> get params;
}

final class RideRequested extends AnalyticsEvent {
  const RideRequested({required this.product, required this.fareMinor});
  final String product;
  final int fareMinor;

  @override
  String get name => 'ride_requested';
  @override
  Map<String, Object> get params => {'product': product, 'fare_minor': fareMinor};
}

// Adapter over the Firebase SDK.
final class FirebaseAnalyticsAdapter implements AnalyticsTracker {
  FirebaseAnalyticsAdapter(this._fa);
  final FirebaseAnalytics _fa;

  @override
  Future<void> track(AnalyticsEvent event) =>
      _fa.logEvent(name: event.name, parameters: event.params);

  @override
  Future<void> identify(String userId, {Map<String, Object> traits = const {}}) async {
    await _fa.setUserId(id: userId);
    for (final MapEntry(:key, :value) in traits.entries) {
      await _fa.setUserProperty(name: key, value: '$value'); // Firebase wants strings
    }
  }
}

// Fan-out to several vendors behind the same interface (a Composite of adapters).
final class MultiTracker implements AnalyticsTracker {
  MultiTracker(this._trackers);
  final List<AnalyticsTracker> _trackers;

  @override
  Future<void> track(AnalyticsEvent e) => Future.wait(_trackers.map((t) => t.track(e)));

  @override
  Future<void> identify(String id, {Map<String, Object> traits = const {}}) =>
      Future.wait(_trackers.map((t) => t.identify(id, traits: traits)));
}
```

Benefits: vendor types never leak past the adapter, the event schema is typed and reviewable, tests use a `RecordingTracker`, and switching vendors is one class plus one registration line.

### Adapter: map SDK

The same idea for maps. Ride-hailing apps often switch between Google Maps, Mapbox or a regional provider by market. The domain uses its own `GeoPoint`, never the SDK's `LatLng`.

```dart
abstract interface class MapController {
  Future<void> moveTo(GeoPoint point, {double zoom});
  Future<void> fitBounds(List<GeoPoint> points, {EdgeInsets padding});
}

final class GoogleMapControllerAdapter implements MapController {
  GoogleMapControllerAdapter(this._controller);
  final GoogleMapController _controller;

  @override
  Future<void> moveTo(GeoPoint p, {double zoom = 16}) => _controller.animateCamera(
        CameraUpdate.newLatLngZoom(LatLng(p.lat, p.lng), zoom),
      );

  @override
  Future<void> fitBounds(List<GeoPoint> points, {EdgeInsets padding = const EdgeInsets.all(48)}) async {
    if (points.isEmpty) return; // reduce throws on an empty list
    final lats = points.map((p) => p.lat);
    final lngs = points.map((p) => p.lng);
    final bounds = LatLngBounds(
      southwest: LatLng(lats.reduce(min), lngs.reduce(min)),
      northeast: LatLng(lats.reduce(max), lngs.reduce(max)),
    );
    // Google's API takes a single padding value, so use the largest side.
    final inset = max(max(padding.left, padding.right), max(padding.top, padding.bottom));
    await _controller.animateCamera(CameraUpdate.newLatLngBounds(bounds, inset));
  }
}
```

When **not** to adapt: wrapping a stable, idiomatic Dart package you will never replace (for example `intl`) adds indirection with no payoff. Adapt vendor SDKs, platform channels and anything with a licence or contract that might change.

### Facade: one entry point for checkout

A checkout needs the promo service, fraud signals, the payment provider, receipt storage and analytics. The view model should call one method.

```dart
final class CheckoutFacade {
  CheckoutFacade({
    required PromoService promos,
    required FraudSignals fraud,
    required PaymentProvider payments,
    required ReceiptStore receipts,
    required AnalyticsTracker analytics,
  })  : _promos = promos,
        _fraud = fraud,
        _payments = payments,
        _receipts = receipts,
        _analytics = analytics;

  final PromoService _promos;
  final FraudSignals _fraud;
  final PaymentProvider _payments;
  final ReceiptStore _receipts;
  final AnalyticsTracker _analytics;

  /// The only method the UI needs. The order of steps and the outcome live here.
  ///
  /// [attemptId] is saved before the first call and reused for every retry of
  /// the same attempt. Create a new one only after a definite decline.
  Future<Result<Receipt>> payForTrip(
    TripId trip,
    Money fare, {
    required String attemptId,
    String? promoCode,
  }) async {
    final total = promoCode == null ? fare : await _promos.apply(promoCode, fare);
    final signals = await _fraud.collect();
    final charge = await _payments.charge(
      total,
      idempotencyKey: attemptId, // retries must not double-charge
      signals: signals,
    );
    switch (charge) {
      case PaymentSucceeded(:final reference):
        final receipt = Receipt(trip: trip, total: total, reference: reference);
        try {
          await _receipts.save(receipt);
        } on Exception catch (e) {
          // The money is taken, so a failed local save is not a failed payment.
          debugPrint('receipt not saved locally: $e');
        }
        // Analytics must not delay or fail a paid trip.
        _analytics.track(PaymentCompleted(amountMinor: total.minor)).ignore();
        return Result.ok(receipt);
      case PaymentPending():
        // Timeout or 5xx: the outcome is unknown. Check its status, never say "failed".
        return Result.error(PaymentPendingException(attemptId));
      case PaymentFailed(:final reason):
        return Result.error(PaymentException(reason));
    }
  }
}
```

The facade does not hide the subsystems from code that genuinely needs them; it simply gives the common path a one-call API. This is also what a "repository" or a "use case" often is in practice.

> [!WARNING]
> Facades tend to grow into **god objects**. If `CheckoutFacade` starts gaining `refund`, `listCards`, `exportInvoices` and `changeCurrency`, split it by use case. A facade should cover one workflow, not one department.

### Decorator: caching and logging repositories

A decorator implements the same interface as the object it wraps and adds behaviour before or after delegating. Because they share the interface, decorators **stack**.

```dart
abstract interface class PlacesRepository {
  Future<List<Place>> search(String query, {required GeoPoint near});
}

// Real implementation: network only.
final class RemotePlacesRepository implements PlacesRepository {
  RemotePlacesRepository(this._api);
  final PlacesApi _api;

  @override
  Future<List<Place>> search(String query, {required GeoPoint near}) => _api.search(query, near);
}

// Decorator 1: small in-memory cache with a TTL.
final class CachedPlacesRepository implements PlacesRepository {
  CachedPlacesRepository(this._inner, {this.ttl = const Duration(minutes: 5)});
  final PlacesRepository _inner;
  final Duration ttl;
  final _cache = <String, (DateTime, List<Place>)>{};

  @override
  Future<List<Place>> search(String query, {required GeoPoint near}) async {
    final key = '${query.trim().toLowerCase()}@${near.geohash(6)}';
    if (_cache[key] case (final at, final places)) {
      final age = DateTime.now().difference(at);
      if (!age.isNegative && age < ttl) return places; // negative: the clock moved back
    }
    final fresh = List<Place>.unmodifiable(await _inner.search(query, near: near));
    _cache.remove(key); // re-insert at the end, so the first key is the oldest
    if (_cache.length >= 50) _cache.remove(_cache.keys.first);
    _cache[key] = (DateTime.now(), fresh);
    return fresh;
  }
}

// Decorator 2: timing and error logging.
final class LoggingPlacesRepository implements PlacesRepository {
  LoggingPlacesRepository(this._inner, this._log);
  final PlacesRepository _inner;
  final Logger _log;

  @override
  Future<List<Place>> search(String query, {required GeoPoint near}) async {
    final sw = Stopwatch()..start();
    try {
      return await _inner.search(query, near: near);
    } catch (e, st) {
      _log.error('places.search failed', e, st);
      rethrow;
    } finally {
      _log.debug('places.search ${sw.elapsedMilliseconds}ms');
    }
  }
}

// Composition root decides the stack. Order matters: logging outside the cache
// measures cache hits too; inside it measures only network calls.
final PlacesRepository places = LoggingPlacesRepository(
  CachedPlacesRepository(RemotePlacesRepository(api)),
  logger,
);
```

#### Widget composition as decoration

Wrapping a widget in `Padding`, `DecoratedBox`, `Opacity`, `Semantics` or `RepaintBoundary` is the Decorator idea expressed through composition: the child is unchanged and the wrapper adds one concern. A reusable example:

```dart
/// Adds a "loading" overlay and blocks taps, without the child knowing.
/// Keyboard input to a focused field still gets through.
class BusyOverlay extends StatelessWidget {
  const BusyOverlay({super.key, required this.busy, required this.child});
  final bool busy;
  final Widget child;

  @override
  Widget build(BuildContext context) => Stack(
        fit: StackFit.passthrough, // the child keeps the constraints it had
        children: [
          AbsorbPointer(absorbing: busy, child: child),
          if (busy)
            Positioned.fill(
              child: ColoredBox(
                color: Theme.of(context).colorScheme.scrim.withValues(alpha: 0.3),
                child: const Center(child: CircularProgressIndicator()),
              ),
            ),
        ],
      );
}
```

> [!TRAP]
> In widget wrapping, **order changes behaviour**. `Padding(child: DecoratedBox(...))` puts the padding outside the coloured box; `DecoratedBox(child: Padding(...))` colours the padding. Same for `Opacity` around a `RepaintBoundary` vs inside it. Interviewers sometimes show two snippets and ask which one paints the background under the padding.

### Proxy: lazy loading and access control

A **virtual proxy** defers creating an expensive object until first use. In Dart, `late final` is a one-line virtual proxy, and **deferred imports** proxy a whole library.

```dart
// Virtual proxy: the heavy ML-based fraud SDK is only initialised if a payment happens.
final class LazyFraudSignals implements FraudSignals {
  LazyFraudSignals(this._create);
  final FraudSignals Function() _create;
  late final FraudSignals _real = _create(); // created on first access, once

  @override
  Future<Map<String, Object>> collect() => _real.collect();
}
```

```dart
// Deferred loading: the rarely used driver onboarding flow is split out on web,
// and the import acts as a proxy that must be loaded before use.
import 'package:driver_onboarding/driver_onboarding.dart' deferred as onboarding;

Future<void> openOnboarding(BuildContext context) async {
  await onboarding.loadLibrary(); // fetches the deferred part if not loaded yet
  if (!context.mounted) return;
  await Navigator.of(context).push(
    MaterialPageRoute<void>(builder: (_) => onboarding.OnboardingFlow()),
  );
}
```

On Android, deferred components (opt-in, with extra project setup) let Flutter split Dart code into dynamic feature modules delivered through Play; on web, deferred imports produce separate JS chunks. In a Wasm build they are split only with the `--enable-wasm-deferred-loading` flag, which is off by default. On iOS, deferred imports compile but everything ships in the main binary.

A **protection proxy** checks permissions before delegating:

```dart
final class PermissionedLocationSource implements LocationSource {
  PermissionedLocationSource(this._inner, this._permissions);
  final LocationSource _inner;
  final PermissionGate _permissions;

  @override
  Stream<GeoPoint> get location async* {
    if (!await _permissions.ensure(AppPermission.location)) {
      throw const LocationPermissionDenied();
    }
    yield* _inner.location;
  }
}
```

### Composite: the widget tree and your own trees

Beyond the widget tree, Composite fits any domain tree you want to treat uniformly, for example a pricing breakdown where a line item and a group of line items both have a total.

```dart
sealed class FareComponent {
  const FareComponent(this.label);
  final String label;
  Money get total;
}

final class FareLine extends FareComponent {
  const FareLine(super.label, this.amount);
  final Money amount;
  @override
  Money get total => amount;
}

final class FareGroup extends FareComponent {
  const FareGroup(super.label, this.children);
  final List<FareComponent> children;
  @override
  Money get total => children.fold(Money.zero, (sum, c) => sum + c.total);
}

const breakdown = FareGroup('Trip', [
  FareLine('Base fare', Money(25000)),
  FareGroup('Time and distance', [FareLine('12.4 km', Money(31000)), FareLine('18 min', Money(9000))]),
  FareLine('Promo', Money(-5000)),
]);
```

The receipt widget recurses over `FareComponent` and renders groups as expandable sections, with no type checks beyond one `switch`.

### Bridge, briefly

**Bridge** splits an abstraction from its implementation so that both can vary independently. Without it you get a class explosion: `ConsoleDebugLogger`, `ConsoleReleaseLogger`, `CrashlyticsDebugLogger`, and so on.

```dart
// Implementation side: where log lines go.
abstract interface class LogSink {
  void write(LogLevel level, String message, [Object? error, StackTrace? st]);
}

// Abstraction side: how the app logs. Holds a sink, does not care which.
class AppLogger {
  AppLogger(this._sink, {this.minLevel = LogLevel.info});
  final LogSink _sink;
  final LogLevel minLevel;

  void info(String m) => _log(LogLevel.info, m);
  void error(String m, Object e, StackTrace st) => _log(LogLevel.error, m, e, st);

  void _log(LogLevel l, String m, [Object? e, StackTrace? st]) {
    if (l.index >= minLevel.index) _sink.write(l, m, e, st);
  }
}

// A refined abstraction (feature-scoped logger) still works with every sink.
class FeatureLogger extends AppLogger {
  FeatureLogger(super.sink, this.feature, {super.minLevel});
  final String feature;
  @override
  void info(String m) => super.info('[$feature] $m');
  @override
  void error(String m, Object e, StackTrace st) => super.error('[$feature] $m', e, st);
}
```

Flutter's engine is a Bridge at scale: the same framework (`dart:ui` abstraction) runs over Impeller (Metal, Vulkan or OpenGL ES) and over Skia (older Android devices, and CanvasKit or skwasm on web).

### Flyweight: const canonicalisation and shared resources

**Flyweight** shares intrinsic, immutable state across many uses. In Flutter you get it three ways:

1. **`const` widgets and values.** The compiler creates one instance per unique constant expression and the framework skips rebuilding identical widget instances.
2. **Caches keyed by value.** `ImageCache` keeps one decoded image per `ImageProvider` key (URL, scale and any resize), so 200 list rows showing the same driver avatar share one decoded bitmap.
3. **Shared style objects.** `TextStyle`, `BorderRadius`, `EdgeInsets` and `Duration` values defined once as `const` in a design system.

```dart
class RideListTile extends StatelessWidget {
  const RideListTile({super.key, required this.ride});
  final RideSummary ride;

  // One shared instance for every tile in the list.
  static const _padding = EdgeInsets.symmetric(horizontal: 16, vertical: 12);
  static const _chevron = Icon(Icons.chevron_right);

  @override
  Widget build(BuildContext context) => Padding(
        padding: _padding,
        child: Row(
          children: [
            Expanded(child: Text(ride.destination)), // depends on data: not const
            _chevron, // identical instance on every rebuild: subtree skipped
          ],
        ),
      );
}

void main() {
  assert(identical(const EdgeInsets.all(8), const EdgeInsets.all(8))); // true
}
```

> [!NOTE]
> The `prefer_const_constructors` and `prefer_const_literals_to_create_immutables` lints exist to make this Flyweight a habit. `flutter_lints` dropped both in version 5.0, so enable them yourself in `analysis_options.yaml` if you want them. In a large list, `const` on static subtrees is one of the cheapest rebuild optimisations available.

## Pitfalls and interview traps

> [!TRAP]
> "`const` makes a widget never rebuild" is wrong. A `const` widget instance is skipped when its **parent** rebuilds, because the element sees an identical widget. It still rebuilds if it depends on an `InheritedWidget` that changes (for example `Theme.of(context)` inside it) or if it has its own state that calls `setState`.

> [!TRAP]
> A caching decorator that caches **errors** or never evicts is a production incident waiting to happen. Common bugs: caching an empty list from a failed request, unbounded maps that grow for the whole session, and cache keys that ignore the user id so a second account sees the first account's data after logout. Bound the cache, key it by everything that changes the result, and clear session caches on sign-out.

> [!WARNING]
> Adapters that leak vendor types defeat the purpose. If `AnalyticsTracker.track` takes a Firebase `AnalyticsEventItem` or the map adapter returns a `google_maps_flutter` `Marker`, every caller now depends on the vendor. Map to your own types at the adapter boundary.

## Interview questions

### Q1. Adapter vs Facade: what is the difference?

An **Adapter** converts one existing interface into another interface that a client already expects; it usually wraps one object and its purpose is compatibility. A **Facade** defines a new, simpler interface over several objects; its purpose is convenience. `FirebaseAnalyticsAdapter implements AnalyticsTracker` is an adapter. `CheckoutFacade.payForTrip` coordinating promos, fraud, payments and receipts is a facade. In practice a facade often uses adapters underneath.

### Q2. How would you isolate a third-party SDK so you can replace it later?

Define an interface in your own terms (your types, your naming, only the operations you use) in a core or feature package. Implement it in an adapter that is the only file importing the SDK, ideally in its own package such as `analytics_firebase`. Register the adapter at the composition root. Map all inputs and outputs to your own types, and translate SDK exceptions into your own error types. Add contract tests that run the same test suite against the fake and the adapter. Replacing the vendor then means writing one new adapter that passes the same contract tests.

### Q3. Decorator vs inheritance for adding caching to a repository?

Decorator. A `CachedRideRepository extends RemoteRideRepository` ties caching to one implementation, cannot be combined with logging or retry without more subclasses, and breaks if the parent's internals change. A decorator implements the same interface, wraps any implementation, and stacks with others at the composition root: `Logging(Retry(Cached(Remote())))`. Each decorator is a small class with a focused test. The cost is a bit more wiring, which lives in one place.

### Q4. Decorator vs Proxy?

Same structure, different intent. A decorator **adds behaviour** and is chosen and stacked by whoever composes the object graph. A proxy **controls access** to a subject: it may create it lazily (virtual proxy), check permissions (protection proxy), or stand in for a remote object (remote proxy). A proxy often manages the subject's lifecycle, while a decorator is always given an existing object.

### Q5. Why is the Flutter widget tree an example of Composite?

Because leaves and containers share one interface, `Widget`, and the framework processes them recursively without distinguishing them. `Text`, `Padding` and `Column` are all just widgets; their elements all implement `mount`, `update` and `visitChildren`; the render objects below them all share the same layout and paint protocol. That uniformity is what lets you nest anything inside anything and lets the framework implement build, layout, paint and hit testing as generic tree walks.

### Q6. How do const widgets relate to the Flyweight pattern?

Constant expressions are canonicalised: in a release build, every `const Icon(Icons.chevron_right)` in the program is the same instance (debug builds keep one per source location). That is Flyweight: shared, immutable, intrinsic state. Flutter adds a performance benefit on top. When a parent rebuilds and `Element.updateChild` receives a widget that is identical to the current one, it returns early without rebuilding that subtree. So `const` saves allocations and saves build work. It does not stop rebuilds triggered by inherited dependencies or by the widget's own state.

### Q7. Give a real use of a Proxy in a Flutter app.

Three I have used. A **virtual proxy** with `late final` to delay initialising a heavy SDK (fraud detection, a video SDK) until the feature that needs it is opened, which cuts cold-start time. **Deferred imports** with `loadLibrary()` to split a rarely used flow into a separate JS chunk on web or a Play dynamic feature module on Android. A **protection proxy** around location or camera access that requests permission and maps denial to a typed error before delegating to the real source.

### Q8. When is a Facade the wrong choice?

When it becomes the only way to reach a subsystem and starts absorbing unrelated workflows, it turns into a god object with too many reasons to change. It is also wrong when callers need fine-grained control the facade hides, so they start adding "escape hatch" parameters. And it is unnecessary when the subsystem is already simple. I keep facades scoped to one workflow, such as "pay for a trip", and let advanced callers use the underlying services directly.

### Q9. What is the Bridge pattern and where does Flutter use it?

Bridge separates an abstraction from its implementation so each can be extended independently, avoiding a combinatorial class explosion. A logger abstraction with feature-specific refinements over interchangeable sinks (console, file, crash reporter) is a small example. At large scale, the Flutter framework talks to the engine through `dart:ui`, and the engine provides different rendering back ends (Impeller on Metal or Vulkan with an OpenGL ES fallback, CanvasKit or skwasm on web) behind it. Framework code does not change per back end.

### Q10. Design the data access for a place-search box that must feel instant, work offline and be observable in production.

I would stack decorators over one `PlacesRepository` interface: a `RemotePlacesRepository` for the API; a `CachedPlacesRepository` with a bounded LRU keyed by normalised query, geohash and locale; a `PersistentPlacesRepository` that falls back to recent searches in local storage when offline; a `LoggingPlacesRepository` that records latency and failure rate; and a debounce plus cancellation in the view model, not in the repository, because debounce is a UI concern. The composition root decides the order. Each decorator has a focused unit test, and the UI never knows any of this exists.

> [!SENIOR]
> The senior point about structural patterns is that they are how you **contain volatility**. List what in your app is most likely to change (vendors, back-end contracts, platform APIs, business rules) and put a structural boundary exactly there: an adapter at each vendor, a facade at each multi-service workflow, decorators for cross-cutting concerns. Do not wrap what is stable. That turns "we are switching map providers in two markets" from a quarter-long project into a two-sprint one.

### Q11. A caching decorator returned another user's data after logout. How do you prevent this class of bug?

Make cache lifetime match **session** lifetime, not process lifetime. Register session-scoped caches in a DI scope that is created on sign-in and disposed on sign-out (a get_it scope or providers that watch the auth state). Include the user id in every persistent cache key and in database file names. Add a sign-out integration test that signs in as user A, loads data, signs out, signs in as user B and asserts no A data is visible. Finally, treat it as a privacy incident class in reviews: any new cache must state its scope.

## Recap

- Structural patterns share a shape (wrap and forward) but differ in intent: fit (Adapter), simplify (Facade), add (Decorator), control (Proxy).
- Adapt every vendor SDK behind your own interface and types; never let vendor types leak.
- Facades should cover one workflow; growing facades become god objects.
- Decorators implement the same interface and stack at the composition root; order matters.
- `late final` is a virtual proxy; deferred imports proxy whole libraries; permission gates are protection proxies.
- The widget, element and render trees are Composites; use the same idea for domain trees like fare breakdowns.
- Bridge separates abstraction from implementation; the engine's renderer back ends are a large-scale example.
- `const` canonicalisation is a compiler-provided Flyweight and gives a rebuild short-circuit through identical widget instances.
- Scope caches to the user session to avoid cross-account data leaks.
