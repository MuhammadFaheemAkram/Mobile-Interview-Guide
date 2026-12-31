---
title: Creational Patterns
summary: Singleton and its testability cost, service locator vs DI, Factory Method, Abstract Factory, Builder with Dart cascades, Prototype via copyWith and Object Pool, all in idiomatic Dart.
level: core
tags: [architecture, design-patterns, creational, singleton, factory, builder, dart]
checked: 2026-12-23
---

## Overview

**Creational patterns** control how objects are created so that the code using an object does not have to know its concrete type, its construction steps or how many instances exist. In Flutter interviews they come up in three forms: "how do you share a service across the app?" (Singleton, service locator, DI), "how do you support several payment or map providers?" (Factory Method, Abstract Factory) and "how do you update immutable state?" (Prototype through `copyWith`).

Dart changes the textbook versions of these patterns. **Factory constructors** are built into the language, **cascades** (`..`) give you a builder for free, named and optional parameters remove most telescoping-constructor problems, and top-level `final` variables are lazily initialised singletons by default. A senior candidate should show the idiomatic Dart form, not a Java translation.

## How it works under the hood

### Language features that shape creational patterns

| Dart feature | What it gives you | Pattern it replaces or simplifies |
| --- | --- | --- |
| `factory` constructor | A constructor that may return an existing instance or a subtype | Singleton, Factory Method, caching |
| Named and optional parameters with defaults | Readable construction with many options | Most Builder use cases |
| Cascades `..` and `?..` | Call several members on one object in one expression | Fluent builders |
| Top-level and `static final` fields | Lazily initialised on first access, thread-safe within an isolate | Hand-written lazy singletons |
| `late final` | Lazy initialisation of an instance field | Virtual proxy, lazy singleton |
| `const` constructors | Compile-time canonical instances | Flyweight, cheap shared instances |
| Records and `copyWith` | Value-style cloning | Prototype |

### Lazy initialisation and isolates

A top-level or static `final` variable with an initialiser is evaluated **the first time it is read**, not at program start. An isolate runs its Dart code on one thread at a time, so there is no double-checked locking problem inside an isolate. But each isolate has **its own copy of every static**, so a "singleton" is per isolate. An object you create in the main isolate does not exist in an `Isolate.run` worker; the worker gets a fresh, uninitialised static.

```mermaid
flowchart LR
  A["Main isolate"] --> B["AnalyticsClient.instance A"]
  C["Worker isolate"] --> D["AnalyticsClient.instance B"]
  B -.-> E["Statics are not shared"]
  D -.-> E
```

## Code examples

### Singleton

**Singleton** guarantees one instance and global access to it. In Dart the idiomatic form is a private constructor plus a `static final` field, optionally exposed through a `factory` constructor.

```dart
class FeatureFlags {
  FeatureFlags._(); // private: nobody else can construct one

  // Lazily created on first access, one per isolate.
  static final FeatureFlags instance = FeatureFlags._();

  // Optional: lets callers write FeatureFlags() and still get the same object.
  factory FeatureFlags() => instance;

  final Map<String, bool> _flags = {};

  bool isOn(String key) => _flags[key] ?? false;
  void apply(Map<String, bool> remote) => _flags..clear()..addAll(remote);
}
```

The Flutter framework itself uses singletons: `WidgetsBinding.instance`, `ServicesBinding.instance`, `PlatformDispatcher.instance`. Many plugins do too, such as `FirebaseAnalytics.instance`.

#### The testability problem

The problem is not "one instance". The problem is **hidden, global access**. A class that calls `FeatureFlags.instance` inside its methods:

- hides a dependency that does not appear in its constructor,
- cannot be given a fake in a test without mutating global state,
- leaks state between tests that run in the same isolate,
- couples to a concrete class, breaking dependency inversion.

```dart
// Hard to test: the dependency is invisible and global.
class SurgeBanner extends StatelessWidget {
  const SurgeBanner({super.key});

  @override
  Widget build(BuildContext context) =>
      FeatureFlags.instance.isOn('surge_banner') ? const _Banner() : const SizedBox.shrink();
}

// Testable: one instance can still exist, but it is passed in.
class SurgeBannerViewModel {
  SurgeBannerViewModel(this._flags);
  final FlagReader _flags; // a narrow interface, fakeable in tests

  bool get visible => _flags.isOn('surge_banner');
}
```

The fix is to separate **"there is one instance"** (a lifetime decision, made in the composition root) from **"everyone can reach it globally"** (an access decision, which you avoid).

#### Service locator vs dependency injection

| | Service locator (`get_it`) | Dependency injection (constructor) |
| --- | --- | --- |
| How a class gets a dependency | Pulls it: `getIt<RideRepository>()` | Receives it: `RideViewModel(this._rides)` |
| Dependencies visible in the signature | No | Yes |
| Missing registration detected | At runtime, on first lookup | At compile time: a constructor call without it does not compile (a Provider lookup still fails at runtime) |
| Works outside the widget tree | Yes | Yes |
| Typical Flutter tools | `get_it`, `injectable` | Plain constructors, Provider, Riverpod |

A pragmatic and common compromise: use a service locator **only in the composition root** (app start-up and route builders) and pass objects into constructors everywhere else. That keeps classes testable while still having one place that wires the graph.

```dart
final getIt = GetIt.instance;

void configure() {
  getIt
    ..registerLazySingleton<http.Client>(http.Client.new)
    ..registerLazySingleton<RideRepository>(() => RemoteRideRepository(getIt()))
    ..registerFactory<RideViewModel>(() => RideViewModel(rides: getIt()));
}

// Only the route builder touches the locator; RideViewModel never does.
GoRoute(
  path: '/ride',
  // Pass a factory: builder can run many times. The screen's State calls it
  // once in initState and disposes the view model in dispose.
  builder: (context, state) => RideScreen(createViewModel: () => getIt<RideViewModel>()),
);
```

> [!TRAP]
> "Singletons are an anti-pattern, never use them" is too strong and interviewers will push back. A single `http.Client`, database connection or analytics client is the correct lifetime. The anti-pattern is **global access from inside business logic**. Register one instance in the DI container and inject it.

### Factory Method

**Factory Method** lets a creator decide which concrete class to return while callers depend only on the abstract type. In Dart, the simplest form is a `factory` constructor on the abstract type.

Realistic case: a payment provider chosen by market and method.

```dart
abstract interface class PaymentProvider {
  Future<PaymentResult> charge(Money amount, {required String idempotencyKey});

  // Factory Method expressed as a factory constructor on the abstraction.
  factory PaymentProvider.forMarket(Market market, {required HttpClientAdapter http}) =>
      switch (market.country) {
        'PK' => JazzCashProvider(http),
        'BR' => PixProvider(http),
        _ => StripeProvider(http),
      };
}

final class StripeProvider implements PaymentProvider {
  StripeProvider(this._http);
  final HttpClientAdapter _http;

  @override
  Future<PaymentResult> charge(Money amount, {required String idempotencyKey}) async {
    // ... call the backend which talks to the payment processor
    return const PaymentResult.success();
  }
}
// JazzCashProvider and PixProvider follow the same shape.
```

A factory constructor on an `interface` class is allowed: the class cannot be extended outside its library, but its factory constructor can return any implementation. The caller writes `PaymentProvider.forMarket(market, http: client)` and never names a concrete type.

Another common Dart idiom is the **named factory for deserialisation**, `factory Ride.fromJson(Map<String, dynamic> json)`, which may return a subtype based on a discriminator field.

```dart
sealed class ChatEvent {
  const ChatEvent();

  factory ChatEvent.fromJson(Map<String, dynamic> json) => switch (json['type']) {
        'message' => MessageReceived(Message.fromJson(json['data'] as Map<String, dynamic>)),
        'typing' => TypingStarted(json['userId'] as String),
        'read' => ReadReceipt(json['messageId'] as String),
        final other => UnknownEvent(other.toString()), // forward compatible
      };
}
```

> [!TIP]
> Always include an "unknown" branch when a factory parses server-driven types. A new event type from the backend should not crash old app versions that are still in users' hands for months.

### Abstract Factory

**Abstract Factory** creates **families of related objects** without naming their concrete classes. The family is the important word: the objects must be used together and must not be mixed.

Classic Flutter case: platform-adaptive widgets, where a whole set of controls must match.

```dart
abstract interface class AdaptiveWidgetFactory {
  Widget button({required String label, required VoidCallback? onPressed});
  Widget switchTile({required String label, required bool value, required ValueChanged<bool> onChanged});
  Future<bool?> confirm(BuildContext context, {required String title, required String message});

  factory AdaptiveWidgetFactory.of(TargetPlatform platform) => switch (platform) {
        TargetPlatform.iOS || TargetPlatform.macOS => const CupertinoFactory(),
        _ => const MaterialFactory(),
      };
}

final class CupertinoFactory implements AdaptiveWidgetFactory {
  const CupertinoFactory();

  @override
  Widget button({required String label, required VoidCallback? onPressed}) =>
      CupertinoButton.filled(onPressed: onPressed, child: Text(label));

  @override
  Widget switchTile({required String label, required bool value, required ValueChanged<bool> onChanged}) =>
      CupertinoListTile(
        title: Text(label),
        trailing: CupertinoSwitch(value: value, onChanged: onChanged),
      );

  @override
  Future<bool?> confirm(BuildContext context, {required String title, required String message}) =>
      showCupertinoDialog<bool>(
        context: context,
        builder: (context) => CupertinoAlertDialog(
          title: Text(title),
          content: Text(message),
          actions: [
            CupertinoDialogAction(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
            CupertinoDialogAction(
              isDestructiveAction: true,
              onPressed: () => Navigator.pop(context, true),
              child: const Text('Confirm'),
            ),
          ],
        ),
      );
}

// MaterialFactory implements the same three methods with FilledButton,
// SwitchListTile and showDialog + AlertDialog.
```

A second realistic family: a **white-label payments kit** where each client brand needs a matching `PaymentSheet`, `ReceiptFormatter` and `FraudSignalsCollector`. Creating them from one factory per brand guarantees you never pair brand A's sheet with brand B's receipt.

```mermaid
flowchart TD
  F["AdaptiveWidgetFactory"] --> M["MaterialFactory"]
  F --> C["CupertinoFactory"]
  M --> MB["FilledButton"]
  M --> MS["SwitchListTile"]
  C --> CB["CupertinoButton"]
  C --> CS["CupertinoSwitch"]
```

When **not** to use it: if you only have one product (just a button), a Factory Method is enough. And for adaptive UI, many teams find `.adaptive` constructors (`Switch.adaptive`, `CircularProgressIndicator.adaptive`) or a single `defaultTargetPlatform == TargetPlatform.iOS` check in a design-system widget simpler than a factory hierarchy.

### Builder

**Builder** separates the step-by-step construction of a complex object from its final representation. In Java it solves telescoping constructors. In Dart, named parameters already solve that, so Builder is only worth it when construction is **incremental, conditional or validated**.

Realistic case: an HTTP request built across several interceptors or call sites.

```dart
final class ApiRequest {
  const ApiRequest._({
    required this.method,
    required this.uri,
    required this.headers,
    this.body,
    required this.timeout,
  });

  final String method;
  final Uri uri;
  final Map<String, String> headers;
  final Object? body;
  final Duration timeout;
}

final class ApiRequestBuilder {
  ApiRequestBuilder(this._method, this._path);

  final String _method;
  final String _path;
  final Map<String, String> _headers = {};
  final Map<String, String> _query = {};
  Object? _body;
  Duration _timeout = const Duration(seconds: 15);

  ApiRequestBuilder header(String k, String v) => this.._headers[k] = v;
  ApiRequestBuilder query(String k, Object? v) {
    if (v != null) _query[k] = '$v'; // conditional step
    return this;
  }
  ApiRequestBuilder json(Object body) => this
    .._headers['content-type'] = 'application/json'
    .._body = body;
  ApiRequestBuilder timeout(Duration d) => this.._timeout = d;

  ApiRequest build() {
    // Validation in one place, before an invalid object can exist.
    if (_method == 'GET' && _body != null) {
      throw StateError('GET requests cannot have a body');
    }
    return ApiRequest._(
      method: _method,
      uri: Uri.https('api.example.com', _path, _query.isEmpty ? null : _query),
      headers: Map.unmodifiable(_headers),
      body: _body,
      timeout: _timeout,
    );
  }
}

final request = ApiRequestBuilder('POST', '/v1/rides')
    .header('idempotency-key', key)
    .query('promo', promoCode) // skipped when null
    .json({'pickup': pickup.toJson(), 'dropoff': dropoff.toJson()})
    .build();
```

#### Cascades as a built-in builder

For mutable objects, the cascade operator gives builder ergonomics without a builder class.

```dart
final paint = Paint()
  ..color = Theme.of(context).colorScheme.primary
  ..strokeWidth = 4
  ..style = PaintingStyle.stroke
  ..strokeCap = StrokeCap.round;

final routePath = Path()
  ..moveTo(start.dx, start.dy)
  ..quadraticBezierTo(control.dx, control.dy, end.dx, end.dy);
```

Flutter also uses builder **callbacks** everywhere (`ListView.builder`, `LayoutBuilder`, `StreamBuilder`). Those are a different idea: a callback the framework calls when it needs a child or has new input for it. Do not confuse them with the GoF Builder in an interview.

> [!TRAP]
> Writing a Java-style builder for a class with five optional fields is a Dart code smell. Named parameters with defaults, plus `copyWith`, already give readable construction. Reserve Builder for genuinely incremental or validated assembly, such as a request built by several interceptors or a complex `SliverList` configuration assembled from feature flags.

### Prototype via copyWith

**Prototype** creates new objects by copying an existing one. In Flutter, the everyday form is `copyWith` on immutable state and on framework types like `ThemeData`, `TextStyle` and `ColorScheme`.

```dart
@immutable
final class CheckoutState {
  const CheckoutState({
    required this.items,
    required this.method,
    this.promo,
    this.submitting = false,
  });

  final List<CartItem> items;
  final PaymentMethodId method;
  final Promo? promo;
  final bool submitting;

  CheckoutState copyWith({
    List<CartItem>? items,
    PaymentMethodId? method,
    Promo? Function()? promo, // a function wrapper lets callers set null explicitly
    bool? submitting,
  }) =>
      CheckoutState(
        items: items ?? this.items,
        method: method ?? this.method,
        promo: promo != null ? promo() : this.promo,
        submitting: submitting ?? this.submitting,
      );
}

// Removing the promo needs an explicit null, which `promo ?? this.promo` cannot express.
final cleared = state.copyWith(promo: () => null);

// Framework prototypes:
final danger = Theme.of(context).textTheme.bodyMedium!.copyWith(
      color: Theme.of(context).colorScheme.error,
    );
```

> [!TRAP]
> The naive `copyWith({Promo? promo}) => ... promo: promo ?? this.promo` **cannot clear a nullable field**. Passing `null` means "keep the old value". Solutions: a function wrapper as above, a sentinel object, or code generation with `freezed`, which handles this correctly. Interviewers like this question because it shows whether you have actually shipped immutable state.

`copyWith` is a **shallow** copy. Nested mutable lists are shared between the old and new objects, which is only safe if those collections are themselves immutable.

### Object Pool, briefly

**Object Pool** reuses expensive objects instead of creating and destroying them. Dart's garbage collector is generational and very fast at short-lived allocations, so pooling ordinary objects is almost always a pessimisation. It is worth it only for things that are **expensive to create**, mostly native or I/O resources:

- database connections (a SQLite plugin with a fixed set of connections),
- HTTP connections (`http.Client` and `HttpClient` already keep a connection pool; create one client and reuse it),
- decoded images (Flutter's `ImageCache` is a bounded cache keyed by the image provider's key),
- complex `Path`s and laid-out `TextPainter`s in a hot `CustomPainter.paint`, cached rather than rebuilt per frame (a plain `Paint` is cheap).

```dart
// The most common real "pool" mistake: a new client per request.
Future<Ride> fetchRide(String id) async {
  final client = http.Client(); // new TCP and TLS handshake every time
  try {
    return Ride.fromJson(jsonDecode((await client.get(rideUri(id))).body) as Map<String, dynamic>);
  } finally {
    client.close();
  }
}
// Fix: inject one long-lived http.Client so its connection pool is reused.
```

## Pitfalls and interview traps

> [!TRAP]
> A static singleton in Dart is **per isolate**. Code that runs in `Isolate.run` or a background isolate for push handling sees a fresh, uninitialised instance. If your Firebase Messaging background handler reads `AuthSession.instance.token` on Android, where it runs in its own isolate, it gets nothing. Re-initialise what the isolate needs, or pass data in the message.

> [!TRAP]
> Dart singletons keep their state across **hot reload** (that is the point of hot reload) and are re-created on **hot restart**, but native-side singletons in plugins survive both, which confuses debugging. More importantly, Dart singletons **survive between tests** in one test file. A test that sets `FeatureFlags.instance.apply({...})` changes the result of the next test. Reset global state in `setUp`, or better, inject.

> [!WARNING]
> Factory constructors that do I/O are a smell. A constructor cannot be `async`, so people hide a `Future` inside or block on initialisation. Use a static `Future<T> create()` method or an async registration (`registerSingletonAsync` in get_it, an `AsyncNotifier` in Riverpod) instead.

## Interview questions

### Q1. How do you implement a singleton in Dart, and is it thread-safe?

Private named constructor, a `static final` instance, and optionally a `factory` constructor that returns it. Static fields with initialisers are lazily evaluated on first access. Inside one isolate, Dart code runs on a single thread, so there is no race and no need for double-checked locking. Across isolates static state is not shared: each isolate has its own copy, so you effectively have one singleton per isolate. That is the important nuance for push-notification background handlers on Android and `Isolate.run` workers.

### Q2. What is wrong with singletons, exactly?

The single instance is usually fine; the global access is the problem. A class that reaches for `Something.instance` hides its dependency, cannot be given a fake without mutating global state, leaks state between tests, and depends on a concrete type. It also makes initialisation order implicit: if `Analytics.instance` needs `Config.instance` to be ready, that ordering is invisible. The fix is to keep the single lifetime but make access explicit through constructor injection, with the instance created in one composition root.

### Q3. Service locator or dependency injection? Defend your choice.

My default is **constructor injection for every class**, with a service locator or provider tree only at the composition root. Constructor injection makes dependencies visible, compile-checked and trivially fakeable. A pure service locator used everywhere gives you runtime "not registered" errors and hidden dependencies, but it is pragmatic for apps that need access outside the widget tree, such as background handlers or Add-to-App entry points where there is no `BuildContext`. On a large team I would pick whichever the team can apply consistently and then enforce, with lints, that feature code never calls the locator directly.

### Q4. Explain Factory Method vs Abstract Factory.

Factory Method creates **one product** and lets a subclass or a factory function choose its concrete type, for example `PaymentProvider.forMarket(market)` returning Stripe, Pix or JazzCash. Abstract Factory creates **a family of related products** that must be used together, for example a `CupertinoFactory` that produces a button, a switch and a dialog that all match. If the products can be mixed freely, you only need factory methods; if mixing them would be a bug, Abstract Factory enforces consistency.

### Q5. What is a factory constructor in Dart and how is it different from a generative constructor?

A generative constructor creates a new instance of exactly its class (or, in a `const` expression, the shared canonical one) and can initialise `final` fields through an initialiser list. A `factory` constructor is a function that must return an instance of the class or a subtype; it can return a cached instance, choose a subtype, or delegate to another constructor. It has no access to `this` and cannot use an initialiser list. Use cases: singletons, caches keyed by an id, `fromJson` that picks a subtype, and redirecting factories such as `const factory Result.ok(T value) = Ok;`.

### Q6. When is a Builder justified in Dart?

When construction is incremental, conditional or needs validation before the object exists: an API request assembled by several interceptors, a deep-link URL built from optional pieces, a complex notification payload. For plain objects with many optional fields, named parameters with defaults are clearer. For mutable framework objects like `Paint` or `Path`, cascades give builder ergonomics with no extra class.

### Q7. How does copyWith relate to the Prototype pattern, and what are its pitfalls?

`copyWith` creates a new object from an existing one, overriding some fields, which is Prototype applied to immutable values. Pitfalls: it is shallow, so nested mutable collections are shared; the `field ?? this.field` idiom cannot set a nullable field back to `null`; and hand-written `copyWith` drifts out of sync when someone adds a field. `freezed` or a careful sentinel-based implementation solves the null problem, and making nested collections unmodifiable solves the sharing problem.

### Q8. Does Object Pool make sense in Dart?

Rarely for plain objects, because Dart's generational GC makes short-lived allocation cheap and pooling extends object lifetimes, which can hurt the old generation. It makes sense for resources that are expensive to create outside the Dart heap: network connections, database handles, native textures, decoded images. In practice Flutter and the HTTP stack already pool these for you, so the real interview point is "do not defeat the existing pool", for example by creating a new `http.Client` per request.

### Q9. How would you initialise a singleton that needs async setup, like remote config?

Not in a constructor. Options: a static `Future<RemoteConfigService> create()` awaited in `main` before `runApp`; `registerSingletonAsync` in get_it with `await getIt.allReady()` or `isReady<T>()`; or an `AsyncNotifier` / `FutureProvider` in Riverpod so the UI can show loading. I avoid blocking the first frame on network: I load the last cached values from local storage, start the app, and refresh in the background, because a remote config fetch on a 2G connection should never hold the user on the splash screen.

### Q10. How would you design creation of payment providers for a white-label app shipped to 12 clients?

I would define a `PaymentsKit` abstract factory per brand that creates the payment provider, the checkout sheet widget and the receipt formatter as one family. The concrete kit is created once at each brand's composition root and registered in DI. Features depend only on the abstract interfaces. Each client's kit lives in its own package, and each client gets a thin app package that depends only on its own kit. A flavor alone is not enough, because Flutter links every plugin in the app's `pubspec.yaml` into every flavor. That keeps one client's SDK out of another client's binary, which matters for app size and licensing. New clients add a kit and a thin app; checkout code does not change.

> [!SENIOR]
> The senior angle on creational patterns is **where creation happens**. Concentrate all `new`-ing of services in a composition root per app or per feature, so lifetimes, environment switches and test overrides live in one place. Everywhere else, objects receive their collaborators. That single rule makes most creational patterns an implementation detail of the root rather than something every engineer has to reason about.

### Q11. A teammate wants to make the chat socket a singleton so "every screen can use it". What do you say?

I agree with one instance and disagree with global access. One socket per session is correct; it should be owned by a `ChatConnection` service whose lifetime is tied to the signed-in session, not to the process. On logout it must be closed and a new one created for the next user, which a process-wide static makes error-prone. I would register it in a session scope (a get_it scope pushed on login, or a Riverpod provider that depends on the auth state) and inject it into the chat repository. Screens talk to the repository, never to the socket.

## Recap

- Dart's `factory` constructors, named parameters, cascades and lazy statics make most creational patterns lighter than in Java.
- A Dart singleton is lazily created and race-free within an isolate, and there is one per isolate.
- Singletons hurt through global access, not through having one instance; keep the lifetime, inject the instance.
- Service locator pulls dependencies at runtime; constructor injection declares them at compile time. Use the locator only at the composition root.
- Factory Method picks one concrete product; Abstract Factory creates a consistent family (adaptive widgets, white-label payment kits).
- Always add an unknown branch to factories that parse server-driven types.
- Builder is justified for incremental or validated construction; otherwise use named parameters and cascades.
- `copyWith` is Prototype for immutable state; it is shallow and the naive version cannot clear nullable fields.
- Pool only expensive native resources, and never defeat existing pools like `http.Client` or `ImageCache`.
