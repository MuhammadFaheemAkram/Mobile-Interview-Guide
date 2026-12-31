---
title: SOLID & Core Design Principles
summary: SOLID with violating and fixed Flutter examples, plus DRY, KISS, YAGNI, composition over inheritance, Law of Demeter, coupling, cohesion, purity and immutability.
level: core
tags: [architecture, solid, oop, design-principles, dart]
checked: 2026-12-23
---

## Overview

Design principles are the vocabulary every architecture discussion is built on. When an interviewer asks "why did you put this behind an interface?" or "why is this class 900 lines?", they expect you to answer in terms of **responsibilities**, **dependencies** and **reasons to change**, not taste.

Interviewers ask about SOLID for two reasons. Junior candidates are checked on whether they know the five letters. Senior candidates are checked on whether they can spot violations in real code, explain the cost of each violation, and know when applying a principle is over-engineering. This topic covers both: each principle with a violating Dart example and a fixed one from a realistic Flutter app, then the supporting principles (DRY, KISS, YAGNI, composition over inheritance, Law of Demeter, coupling and cohesion, purity and immutability) and how Dart 3 supports a mixed OOP and functional style.

## How it works under the hood

### Why principles exist at all

Software cost is dominated by change, not by first delivery. Every principle in this topic is a heuristic for one question: **when requirements change, how many files do I have to touch, and how many unrelated things can break?**

- **Coupling** is how much one module knows about another. High coupling means a change in one place forces changes elsewhere.
- **Cohesion** is how strongly the contents of one module belong together. High cohesion means a module has one clear job.

Good design aims for **low coupling and high cohesion**. SOLID is five concrete rules that push you in that direction for object-oriented code.

### SOLID at a glance

| Letter | Principle | One-line meaning | Typical Flutter smell |
| --- | --- | --- | --- |
| S | Single Responsibility | A module has one reason to change | A screen widget that calls HTTP, parses JSON and formats currency |
| O | Open/Closed | Extend behaviour without editing existing code | A `switch` on payment type repeated in five files |
| L | Liskov Substitution | Subtypes honour the contract of their base type | A `CachedRepository` that throws `UnimplementedError` for `refresh()` |
| I | Interface Segregation | Clients should not depend on methods they do not use | A `MapService` with 30 methods that every widget must fake in tests |
| D | Dependency Inversion | High-level policy depends on abstractions, not details | A view model that calls `FirebaseFirestore.instance` directly |

### Dart features that matter here

Dart has no `interface` keyword in the Java sense: **every class declares an implicit interface**, and any other class can `implements` it unless a modifier forbids that. Dart 3 added **class modifiers** that let you state intent and have the compiler enforce it:

| Modifier | Can be extended outside its library | Can be implemented outside its library | Use it for |
| --- | --- | --- | --- |
| `abstract interface class` | No | Yes | Pure contracts such as `PaymentGateway` |
| `abstract base class` | Yes | No | Template-method bases that must be extended, so the shared code always comes along |
| `final class` | No | No | Value types and closed implementations |
| `sealed class` | No (only in same library) | No | Closed hierarchies you switch over exhaustively |
| `mixin class` | Yes | Yes | Something usable both as a class and as a mixin |

These modifiers turn some SOLID rules from team convention into compile errors, which is a strong point to make in a senior interview.

## Code examples

### S: Single Responsibility Principle

A module should have **one reason to change**. "Reason to change" means one actor or one source of requirements, not "one method".

Violates: the fare screen owns networking, parsing, business rules and formatting. A change to the pricing API, the currency format or the surge rule all edit the same widget.

```dart
// Violates SRP: four reasons to change live in one widget.
class FareEstimateScreen extends StatefulWidget {
  const FareEstimateScreen({super.key, required this.pickup, required this.dropoff});
  final LatLng pickup;
  final LatLng dropoff;

  @override
  State<FareEstimateScreen> createState() => _FareEstimateScreenState();
}

class _FareEstimateScreenState extends State<FareEstimateScreen> {
  String? _label;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    // 1. Transport and endpoint details
    final res = await http.get(Uri.parse(
      'https://api.example.com/fare?from=${widget.pickup}&to=${widget.dropoff}',
    ));
    // 2. Parsing
    final json = jsonDecode(res.body) as Map<String, dynamic>;
    var amount = (json['base'] as num).toDouble();
    // 3. Business rule
    if (DateTime.now().hour >= 22) amount *= 1.3;
    if (!mounted) return;
    // 4. Presentation formatting
    setState(() => _label = 'PKR ${amount.toStringAsFixed(0)}');
  }

  @override
  Widget build(BuildContext context) => Text(_label ?? 'Calculating...');
}
```

Fixed: each responsibility has a home. The widget only renders state.

```dart
// Data: knows the endpoint and the JSON shape.
class FareApi {
  FareApi(this._client);
  final http.Client _client;

  Future<FareDto> fetch(LatLng from, LatLng to) async {
    final res = await _client.get(Uri.https('api.example.com', '/fare', {
      'from': '${from.latitude},${from.longitude}',
      'to': '${to.latitude},${to.longitude}',
    }));
    if (res.statusCode != 200) throw http.ClientException('HTTP ${res.statusCode}');
    return FareDto.fromJson(jsonDecode(res.body) as Map<String, dynamic>);
  }
}

// Domain: knows the pricing rule, nothing about HTTP or widgets.
class FareCalculator {
  const FareCalculator(this._clock);
  final DateTime Function() _clock; // injectable for tests

  Money apply(Money base) =>
      _clock().hour >= 22 ? base.multiply(1.3) : base;
}

// Presentation: formats for humans.
class FareFormatter {
  const FareFormatter(this._format);
  final NumberFormat _format;
  // Money holds integer minor units; convert only for display.
  String label(Money m) => _format.format(m.majorUnits);
}
```

> [!NOTE]
> SRP is about **actors**. Splitting a class into twenty one-method classes is not SRP, it is fragmentation. Group code that changes together for the same stakeholder.

### O: Open/Closed Principle

Software entities should be **open for extension, closed for modification**. Adding a new variant should mean adding code, not editing tested code.

Violates: every new payment method edits this function, and the same `switch` is repeated wherever payment type matters (icons, labels, fees).

```dart
enum PaymentType { card, cash, wallet }

Future<void> pay(PaymentType type, Money amount) async {
  switch (type) {
    case PaymentType.card:
      await stripeCharge(amount);
    case PaymentType.cash:
      // nothing to charge up front
      break;
    case PaymentType.wallet:
      await walletDebit(amount);
  }
  // Adding "corporate account" means editing this file and every other switch.
}
```

Fixed: a contract plus implementations. A new method is a new class registered in one place.

```dart
abstract interface class PaymentMethod {
  String get id;
  String get label;
  Future<PaymentResult> charge(Money amount);
}

final class CardPayment implements PaymentMethod {
  CardPayment(this._gateway);
  final CardGateway _gateway;

  @override
  String get id => 'card';
  @override
  String get label => 'Card';
  @override
  Future<PaymentResult> charge(Money amount) => _gateway.charge(amount);
}

final class CorporatePayment implements PaymentMethod {
  CorporatePayment(this._accounts);
  final CorporateAccounts _accounts;

  @override
  String get id => 'corporate';
  @override
  String get label => 'Business account';
  @override
  Future<PaymentResult> charge(Money amount) => _accounts.bill(amount);
}

// Checkout code never changes when a method is added.
Future<PaymentResult> checkout(PaymentMethod method, Money total) =>
    method.charge(total);
```

> [!TIP]
> Open/Closed and `sealed` classes pull in opposite directions, and that is fine. Use an open interface when **new variants** are the likely change (plugins, payment providers). Use a `sealed` hierarchy plus exhaustive `switch` when **new operations** over a fixed set of variants are the likely change (ride states, API results). This is the classic expression problem, and naming it is a strong senior answer.

### L: Liskov Substitution Principle

Any subtype must be usable wherever its base type is expected **without the caller noticing**. Concretely: do not strengthen preconditions, do not weaken postconditions, do not throw where the base contract does not.

Violates: the offline repository claims to be a `ChatRepository` but breaks the contract of `send`.

```dart
abstract interface class ChatRepository {
  /// Sends [text]. Completes when the server has acknowledged the message.
  Future<Message> send(String conversationId, String text);
  Stream<List<Message>> watch(String conversationId);
}

class OfflineChatRepository implements ChatRepository {
  @override
  Future<Message> send(String conversationId, String text) =>
      throw UnsupportedError('Cannot send while offline'); // breaks the contract

  @override
  Stream<List<Message>> watch(String conversationId) => _localDb.watch(conversationId);
}
```

Every caller that holds a `ChatRepository` now needs to know which concrete type it has. That is the definition of an LSP break.

Fixed: change the contract to describe what really happens, so every implementation can honour it.

```dart
sealed class SendOutcome {
  const SendOutcome();
}

final class Delivered extends SendOutcome {
  const Delivered(this.message);
  final Message message;
}

final class Queued extends SendOutcome {
  const Queued(this.localId); // will be retried by the outbox
  final String localId;
}

abstract interface class ChatRepository {
  /// Sends or queues [text]. Never throws for connectivity problems.
  Future<SendOutcome> send(String conversationId, String text);
  Stream<List<Message>> watch(String conversationId);
}
```

Now an online and an offline implementation are both honest, and the UI handles both outcomes with an exhaustive `switch`.

### I: Interface Segregation Principle

Clients should not be forced to depend on methods they do not use. Fat interfaces make every fake in a test huge and couple unrelated features.

Violates: a widget that only needs the user's current location depends on a 15-method map service.

```dart
abstract interface class MapService {
  Stream<LatLng> get location;
  Future<List<Place>> search(String query);
  Future<Route> route(LatLng a, LatLng b);
  Future<void> downloadOfflineRegion(Bounds b);
  Future<String> reverseGeocode(LatLng p);
  // ... ten more
}
```

Fixed: role interfaces. One concrete class may still implement all of them.

```dart
abstract interface class LocationSource {
  Stream<LatLng> get location;
}

abstract interface class PlaceSearch {
  Future<List<Place>> search(String query);
}

abstract interface class Router {
  Future<Route> route(LatLng a, LatLng b);
}

// One adapter over the real SDK can implement all three roles.
final class GoogleMapsAdapter implements LocationSource, PlaceSearch, Router {
  // ...
}

// The pickup pin view model asks only for what it uses.
class PickupPinViewModel {
  PickupPinViewModel(this._location);
  final LocationSource _location;
}
```

> [!NOTE]
> The name `Router` above would clash with Flutter's own `Router` widget in a real file. In a codebase, prefer a precise name such as `RoutePlanner`.

### D: Dependency Inversion Principle

High-level modules should not depend on low-level modules; **both should depend on abstractions**, and the abstraction is owned by the high-level side.

Violates: the ride view model imports Firestore and the HTTP client. You cannot test it without a backend, and swapping Firestore for a REST API edits business logic.

```dart
class RideViewModel extends ChangeNotifier {
  Future<void> requestRide(RideRequest r) async {
    await FirebaseFirestore.instance.collection('rides').add(r.toJson());
    await http.post(Uri.parse('https://api.example.com/notify-drivers'));
    notifyListeners();
  }
}
```

Fixed: the view model depends on an interface it owns. The data layer implements it.

```dart
// Owned by the feature (domain or UI layer).
abstract interface class RideRepository {
  Future<Result<Ride>> request(RideRequest request);
}

class RideViewModel extends ChangeNotifier {
  RideViewModel({required RideRepository rides}) : _rides = rides;
  final RideRepository _rides;

  Ride? ride;
  Object? error;
  bool _disposed = false;

  Future<void> requestRide(RideRequest r) async {
    final result = await _rides.request(r);
    if (_disposed) return; // the screen closed while we waited
    switch (result) {
      case Ok(:final value):
        ride = value;
        error = null;
      case Error(:final error):
        this.error = error;
    }
    notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}

// Data layer: depends on the abstraction by implementing it.
class RemoteRideRepository implements RideRepository {
  RemoteRideRepository(this._api);
  final RidesApi _api;

  @override
  Future<Result<Ride>> request(RideRequest request) async {
    try {
      return Result.ok((await _api.create(request.toDto())).toDomain());
    } on Exception catch (e) {
      return Result.error(e);
    }
  }
}
```

> [!TRAP]
> "Dependency Inversion" and "Dependency Injection" are not the same thing. Inversion is a **design rule** about which way source-code dependencies point. Injection is a **technique** for supplying collaborators from outside. You can inject a concrete `FirebaseFirestore` (injection without inversion), and you can invert dependencies and then fetch the implementation from a service locator (inversion without constructor injection).

### Composition over inheritance, and why Flutter is built on it

Inheritance couples a subclass to every implementation detail of its parent (the **fragile base class problem**). Composition assembles behaviour from small parts that each have a narrow interface.

Flutter's own design is the strongest argument. There is no `PaddedBorderedRoundedButton` class. You compose `Padding`, `DecoratedBox`, `ClipRRect` and a `GestureDetector`. `Container` itself is just a convenience widget that composes `Padding`, `DecoratedBox`, `ConstrainedBox`, `Align` and `Transform` in its `build` method. The framework docs explicitly tell you to extend `StatelessWidget` or `StatefulWidget` and compose, rather than subclass concrete widgets.

```dart
// Inheritance approach: brittle, and breaks when ElevatedButton changes.
// class BrandButton extends ElevatedButton { ... }  // do not do this

// Composition approach: wraps and configures, owns its own API.
class BrandButton extends StatelessWidget {
  const BrandButton({super.key, required this.label, required this.onPressed, this.busy = false});

  final String label;
  final VoidCallback? onPressed;
  final bool busy;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return FilledButton(
      onPressed: busy ? null : onPressed,
      style: FilledButton.styleFrom(
        backgroundColor: colors.primary,
        // Busy also disables the button; keep the brand colour behind the spinner.
        disabledBackgroundColor: busy ? colors.primary : null,
      ),
      child: busy
          ? SizedBox.square(
              dimension: 18,
              child: CircularProgressIndicator(strokeWidth: 2, color: colors.onPrimary),
            )
          : Text(label),
    );
  }
}
```

Dart **mixins** sit between the two: they let you share implementation without a deep hierarchy (`TickerProviderStateMixin`, `AutomaticKeepAliveClientMixin`, `WidgetsBindingObserver`). Use them for cross-cutting capabilities, not for modelling "is-a" domain relationships.

### Law of Demeter

"Only talk to your immediate friends." A method should call methods on itself, its fields, its parameters and objects it creates, not reach through a chain.

```dart
// Violates: the widget knows the internal shape of four objects.
final city = context.read<Session>().user.profile.address.city;

// Better: ask for what you need from the object that should know it.
final city = context.read<Session>().homeCity;
```

Long chains make refactors expensive because every intermediate type becomes part of the caller's contract. Fluent builders and collection pipelines (`list.where(...).map(...)`) are not violations: they return the same kind of object, not a walk through a foreign object graph.

### DRY, KISS, YAGNI

- **DRY (Don't Repeat Yourself)** is about **knowledge**, not text. Two snippets that look the same but change for different reasons should stay separate. Merging them creates accidental coupling. The rule of three is a sound heuristic: extract on the third real occurrence.
- **KISS (Keep It Simple)**: prefer the design a new team member understands in one read. A `ValueNotifier` beats a full BLoC for a toggle.
- **YAGNI (You Aren't Gonna Need It)**: do not build extension points for requirements nobody has. An `abstract interface class` with exactly one implementation and no test double is often YAGNI, unless it marks a module boundary.

### Pure functions and immutability

A **pure function** returns the same output for the same input and has no side effects. Pure code is trivial to test and safe to run in another isolate.

```dart
// Pure: easy to unit test exhaustively, safe to move to Isolate.run.
Money fareFor(TripMetrics m, FareTable t) =>
    t.base + t.perKm.multiply(m.km) + t.perMinute.multiply(m.minutes);

// Impure: depends on the clock and writes a log. Push these to the edges.
Money fareNow(TripMetrics m, FareTable t) {
  final surge = DateTime.now().hour >= 22 ? 1.3 : 1.0;
  debugPrint('fare computed');
  return fareFor(m, t).multiply(surge);
}
```

**Immutability** means an object cannot change after construction. In Flutter it matters for three reasons: widgets are immutable by design (`@immutable`), state comparisons (`==`, `select`, `buildWhen`) only work if old and new states are different objects, and code that holds a value across an `await` never sees it change underneath.

```dart
@immutable
final class TripState {
  const TripState({required this.status, required this.stops, this.driver});

  final RideStatus status;
  final List<Stop> stops; // never mutated in place
  final Driver? driver;

  TripState copyWith({RideStatus? status, List<Stop>? stops, Driver? driver}) =>
      TripState(
        status: status ?? this.status,
        // Copy only a new list, so an unrelated change keeps the same `stops`.
        stops: stops == null ? this.stops : List.unmodifiable(stops),
        driver: driver ?? this.driver,
      );
}
```

> [!TRAP]
> A `final` field holding a `List` does not make the list immutable. `state.stops.add(x)` still mutates it, and because the state object is the same instance, `BlocBuilder` or a Riverpod `select` sees no change and does not rebuild. Copy into `List.unmodifiable` or use a collection type that is immutable by construction.

### OOP and functional style in Dart

Dart 3 is a genuinely multi-paradigm language. Modern Flutter code mixes both styles deliberately:

| Concern | OOP tool | Functional tool |
| --- | --- | --- |
| Behaviour that varies by implementation | Interfaces, polymorphism | Function types, closures |
| Data that varies by shape | Class hierarchy with virtual methods | `sealed` classes plus `switch` expressions and patterns |
| Data transformation | Methods on collections | `map`, `where`, `fold`, records |
| State | Mutable objects with methods | Immutable values plus `copyWith` |
| Errors | Exceptions | `Result` types |

```dart
// Functional style: a sealed type and an exhaustive switch expression.
String statusLabel(RideStatus s) => switch (s) {
      Searching() => 'Finding a driver',
      DriverAssigned(:final driver) => '${driver.name} is on the way',
      InProgress(:final etaMinutes) => 'Arriving in $etaMinutes min',
      Completed() => 'Trip complete',
      Cancelled(:final reason) => 'Cancelled: $reason',
    };
```

A good rule: model **behaviour** with objects and interfaces, model **data** with immutable values and sealed types, and keep side effects at the edges.

## Pitfalls and interview traps

> [!TRAP]
> "Every class should have an interface" is not what DIP says. Abstractions belong at **boundaries that are likely to vary or need to be faked**: network, storage, platform channels, clocks, third-party SDKs. An interface over a pure `FareCalculator` with one implementation adds a file and a jump in the IDE for no gain.

> [!TRAP]
> Calling a 3,000-line `AppRepository` "single responsibility because it only does data" is a common answer that fails. Its reasons to change include rides, payments, chat and profile, which belong to different teams. Split repositories by domain concept.

> [!WARNING]
> Over-applying DRY across features creates a shared `utils` package that every module depends on. A change for one feature then rebuilds and re-tests the whole app. Prefer some duplication across feature boundaries over a coupling hub.

> [!TRAP]
> Liskov is not only about thrown exceptions. A subclass that is **slower by orders of magnitude**, that **blocks the UI thread**, or that **silently ignores** a call (an analytics fake that drops events in production builds) also breaks substitutability if callers rely on that behaviour.

## Interview questions

### Q1. Explain SOLID in one sentence each, with a Flutter example.

**S**: a class has one reason to change, so a screen widget should not also parse JSON and apply surge pricing. **O**: add behaviour by adding code, so a new payment method is a new `PaymentMethod` implementation rather than another `case` in five switches. **L**: subtypes keep the base contract, so an offline `ChatRepository` should queue messages rather than throw from `send`. **I**: depend on small role interfaces, so a pickup pin needs a `LocationSource`, not the whole map SDK. **D**: business logic depends on abstractions it owns, so a view model depends on `RideRepository`, not on Firestore. The common thread is reducing the blast radius of change.

### Q2. What exactly is a "reason to change" in SRP?

It is a **source of requirements**, usually a person or team. Robert Martin later restated SRP as "a module should be responsible to one, and only one, actor". In a ride app the pricing team, the design team and the backend team are different actors. If a single class must change when any of them changes their mind, it has three responsibilities. The practical test I use in code review: list the people who could file a ticket that touches this file. If the list is long and unrelated, split.

### Q3. How do Dart class modifiers help enforce SOLID?

They move intent into the compiler. `abstract interface class` declares a pure contract that cannot be extended, which stops people inheriting implementation by accident and supports DIP and ISP. `final class` prevents subtyping outside its library, which protects invariants and avoids LSP surprises in value types. `base` forces outside subtypes to extend rather than implement, so your constructor always runs and your methods are inherited, which suits template-method bases (add `@mustCallSuper` where an override must call `super`). `sealed` gives a closed hierarchy with exhaustive `switch`, which is the functional alternative to Open/Closed when the set of variants is fixed. In a package boundary, these modifiers are the difference between "please do not subclass this" in a comment and a compile error.

### Q4. When would you choose a sealed class over an open interface?

When the **set of variants is closed and the set of operations grows**. Ride status, API results and form validation errors are fixed sets owned by one team; new features add new operations (labels, analytics, notifications) over them, and exhaustive `switch` makes the compiler point at every place that must handle a new variant. Choose an open interface when **variants grow and operations are stable**: payment providers, analytics sinks, map vendors. That is the expression problem. Picking the wrong side shows up as either a `switch` scattered through the codebase or a visitor pattern bolted on later.

### Q5. Why is Flutter said to favour composition over inheritance?

Because the framework is designed so that you build every UI by nesting small, single-purpose widgets. `Container` is itself a composition of `Padding`, `DecoratedBox`, `ConstrainedBox` and `Align`. Widgets are immutable configuration, so subclassing a concrete widget to change one behaviour is fragile: you depend on its private `build` structure and constructor parameters. The documented approach is to extend `StatelessWidget` or `StatefulWidget` and compose. On the state side, mixins like `TickerProviderStateMixin` provide capabilities without a deep hierarchy. The benefit is that each piece is testable and replaceable on its own.

### Q6. What is the Law of Demeter and when is a chain of calls acceptable?

It says a method should only call methods on objects it directly holds: itself, fields, parameters and objects it creates. `session.user.profile.address.city` makes the caller depend on four types' internals. Chains are fine when every step returns the **same abstraction** (a fluent builder, a stream pipeline, `Iterable` methods) or when the objects are plain immutable data records you own. The fix for a real violation is to move the question to the object that has the knowledge, for example `session.homeCity`, which also gives you one place to handle a missing address.

### Q7. DRY says do not repeat yourself. When should you duplicate code deliberately?

When the two pieces of code represent **different knowledge that happens to look alike today**. Two features formatting a price the same way may diverge when one market needs tax-inclusive display. Merging them couples two teams. Across module boundaries in a large app I prefer duplication over a shared dependency, because the shared helper becomes a coupling hub that slows builds and makes every change a cross-team negotiation. Inside one module, I extract on the third genuine repetition.

### Q8. What is a pure function and why does it matter in Flutter specifically?

A pure function's output depends only on its inputs and it has no observable side effects. In Flutter it matters for testing (no mocks needed), for isolates (a pure top-level function is exactly what `Isolate.run` wants), for rebuilds (a pure `build` that only reads state can be called any number of times safely, which Flutter assumes) and for memoisation (selectors and derived providers only cache correctly if the derivation is pure). A strong pattern is "functional core, imperative shell": pure fare and ETA calculations in the domain, side effects such as network and clock in thin outer layers.

### Q9. Why does immutability matter for state management?

Most state tools decide whether to rebuild by comparing the old and new state. A Bloc's `emit` drops a state that is `==` to the current one, Riverpod's `select` and `ValueNotifier` compare values, `Selector` in Provider compares results. If you mutate a list inside the existing state object and emit the same instance, the comparison says "unchanged" and the UI goes stale. Immutable state with `copyWith` guarantees a new identity per change, makes time-travel debugging and undo easy, and means a state read before an `await` is still intact after it (it may be out of date, so read the latest state again before you `copyWith`). The cost is allocation, which is negligible for UI-sized state; for very large collections use persistent data structures or targeted notifiers.

### Q10. Is an interface with one implementation a YAGNI violation?

Sometimes. It is justified when it marks a **boundary**: the implementation touches I/O, a third-party SDK, a platform channel or the clock, and tests need a fake. It is also justified when it is the public API of a package consumed by other teams, because it lets you change the implementation without a breaking change. It is not justified for pure in-module logic such as a formatter, where a concrete class is easier to read and still testable. Dart helps here: since every class has an implicit interface, a test can later `implements` a concrete class that is not marked `base`, `final` or `sealed`, so you rarely need to add an interface speculatively.

### Q11. Walk me through how you would refactor a 1,500-line StatefulWidget.

First I write characterisation tests (widget tests or goldens) so I have a safety net. Then I map responsibilities: rendering, local UI state such as animation controllers, business state, I/O and formatting. I pull I/O into a repository behind an interface, business state into a view model or notifier, and formatting into pure functions with unit tests. Then I split the widget tree into private widget classes, not helper methods, so each subtree can be `const` and rebuild independently. I ship this in small PRs, each behaviour-preserving, rather than one rewrite. The senior part is sequencing: I would refactor the part that blocks the next feature first, not the whole file at once.

### Q12. How do coupling and cohesion apply at the module level in a large Flutter app?

At module level, **cohesion** means a package contains one feature or capability end to end: its screens, view models, repositories and models. **Coupling** is the number and direction of `dependencies:` entries between packages. I aim for features that depend on core packages (design system, networking, analytics contract) but never on each other directly. When two features need to talk, they do it through a small contract package or through navigation with typed arguments. I measure coupling with the package dependency graph and enforce it in CI, because once a cycle appears it is very hard to remove.

> [!SENIOR]
> A senior answer connects principles to **organisational outcomes**. SRP and high cohesion let one team own a module end to end; low coupling and DIP let teams release independently and keep CI fast; ISP keeps test fakes small, which keeps the test suite maintained. When you justify a refactor to a manager, translate it: "this split removes the pricing team from the payments review queue and cuts the feature's test time from 9 minutes to 2."

### Q13. Defend or attack: "SOLID is an OOP relic and does not apply to functional-style Flutter code."

I would attack it. The principles are about **managing dependencies and change**, which every paradigm has. In a functional style, SRP is small pure functions; OCP is higher-order functions and strategy closures; LSP is honouring a function type's contract (a `Future<Result<T>> Function()` that never throws); ISP is depending on a narrow function type like `Future<void> Function(String)` rather than a whole object; DIP is passing functions in rather than calling globals. Riverpod providers and BLoC event handlers are full of these ideas. What does fade is ceremony: you do not need a class hierarchy to apply SOLID.

## Recap

- SOLID exists to limit the blast radius of change: one reason to change, extend by adding, honest subtypes, narrow interfaces, abstractions owned by policy.
- SRP is about actors, not method count; split by who requests changes.
- Open interfaces suit growing variants; `sealed` plus exhaustive `switch` suits growing operations.
- LSP breaks include throwing, silently ignoring calls and drastically different performance.
- Dependency inversion is a design rule; dependency injection is a delivery technique.
- Dart 3 class modifiers (`interface`, `base`, `final`, `sealed`) turn design intent into compiler errors.
- Flutter is composition all the way down; extend `StatelessWidget`/`StatefulWidget` and compose instead of subclassing concrete widgets.
- DRY is about knowledge; duplicate across module boundaries before you create a shared coupling hub.
- Pure functions and immutable state make tests trivial, isolates safe and rebuild comparisons correct.
- A `final List` is not immutable; emit new instances or rebuilds will be skipped.
