---
title: Behavioral Patterns
summary: Observer, Strategy, Command, State, Chain of Responsibility, Template Method, Mediator, Iterator and Memento, shown on ride lifecycles, fare pricing, interceptors and undo stacks.
level: advanced
tags: [architecture, design-patterns, behavioral, observer, strategy, command, state-machine, dart]
checked: 2026-12-23
---

## Overview

**Behavioural patterns** describe how objects communicate and divide responsibilities at runtime. They are the patterns you use most often in Flutter, frequently without naming them: every `Stream` and `ChangeNotifier` is an Observer, every `Dio` interceptor is a link in a Chain of Responsibility, every `State` subclass fills in a Template Method, and the official Flutter architecture guide recommends a Command between a button and its view model's action.

Interviewers use these patterns to probe two things. First, whether you understand the framework's own mechanics (how does `ChangeNotifier` notify, why can a stream subscription leak). Second, whether you can model business behaviour cleanly: a ride lifecycle as an explicit state machine, pricing as swappable strategies, user actions as commands with loading and error state.

## How it works under the hood

### Observer in the framework

Flutter has three observer mechanisms, each with different guarantees:

| Mechanism | Push model | Delivery | Typical use |
| --- | --- | --- | --- |
| `Listenable` / `ChangeNotifier` / `ValueNotifier` | "Something changed", listener re-reads state | Synchronous, in the same call stack as `notifyListeners()` | View models, controllers (`TextEditingController`, `ScrollController`, `AnimationController`) |
| `Stream` | Each event carries data | Asynchronous by default (scheduled as microtasks), or synchronous with `sync: true` controllers | Sockets, location updates, database watches, BLoC |
| `InheritedWidget` | Dependents marked dirty | In the same build pass that updates the inherited widget | Theme, MediaQuery, providers |

`ChangeNotifier.notifyListeners()` iterates its listener list and calls each one synchronously. Its internal listener list tolerates listeners being added or removed during notification. A `ListenableBuilder` (or `AnimatedBuilder`) subscribes in `initState`, calls `setState` in the listener, and unsubscribes in `dispose`, so the observer relationship is tied to the element's lifetime.

```mermaid
sequenceDiagram
  participant VM as RideViewModel
  participant LB as ListenableBuilder
  participant E as Element
  VM->>LB: notifyListeners
  LB->>E: setState marks dirty
  E->>E: rebuild on next frame
```

### State machines and sealed classes

The **State pattern** lets an object change behaviour when its internal state changes. The textbook version uses polymorphic state objects. In Dart 3, a `sealed` class hierarchy plus exhaustive `switch` gives you the same thing with compiler-checked completeness: add a new state and every `switch` that does not handle it fails to compile, unless that `switch` has a `_` case.

### Chain of Responsibility in networking

`Dio`'s interceptors form a chain: each `Interceptor` receives the request options and a handler, and decides to pass it on (`handler.next`), short-circuit with a response (`handler.resolve`), or fail (`handler.reject`). Responses and errors go through the chain too, in the same order as requests, not reversed. `QueuedInterceptor` serialises calls through one interceptor, which is what you want for token refresh.

## Code examples

### Observer: ChangeNotifier, ValueNotifier and Streams

```dart
// ValueNotifier: one observable value. Notifies only when the value changes (by ==).
final selectedProduct = ValueNotifier<RideProduct>(RideProduct.economy);

ValueListenableBuilder<RideProduct>(
  valueListenable: selectedProduct,
  builder: (context, product, child) => ProductCard(product: product),
);

// ChangeNotifier: several fields, you decide when to notify.
class DriverTrackingViewModel extends ChangeNotifier {
  DriverTrackingViewModel(this._tracking);
  final DriverTrackingRepository _tracking;
  StreamSubscription<DriverPosition>? _sub;

  DriverPosition? position;
  int? etaMinutes;
  Object? error;

  void start(String rideId) {
    _sub?.cancel();
    // Stream observer: the repository pushes positions from a socket.
    _sub = _tracking.watch(rideId).listen((p) {
      position = p;
      etaMinutes = p.etaMinutes;
      error = null;
      notifyListeners(); // one notification for all field updates
    }, onError: (Object e) {
      error = e; // without onError, a stream error is an uncaught error
      notifyListeners();
    });
  }

  @override
  void dispose() {
    _sub?.cancel(); // without this, the socket callback outlives the screen
    super.dispose();
  }
}
```

> [!TRAP]
> Calling `notifyListeners()` after `dispose()` throws in debug ("A DriverTrackingViewModel was used after being disposed"). It happens when an `await` completes after the screen closed. Cancel subscriptions in `dispose`, and guard async continuations with a `_disposed` flag or by cancelling the work.

### Strategy: fare pricing and retry policies

**Strategy** encapsulates interchangeable algorithms behind one interface so the caller can choose at runtime. In Dart, a strategy is often just a function type; use a class when it needs a name, configuration or several methods.

```dart
abstract interface class FareStrategy {
  Money estimate(TripQuote quote);
}

final class MeteredFare implements FareStrategy {
  const MeteredFare(this.table);
  final FareTable table;
  @override
  Money estimate(TripQuote q) =>
      table.base + table.perKm.multiply(q.km) + table.perMinute.multiply(q.minutes);
}

final class FixedFare implements FareStrategy {
  const FixedFare(this.price);
  final Money price;
  @override
  Money estimate(TripQuote q) => price; // airport flat rate
}

final class SurgeFare implements FareStrategy {
  const SurgeFare(this.inner, this.multiplier);
  final FareStrategy inner; // strategies compose
  final double multiplier;
  @override
  Money estimate(TripQuote q) => inner.estimate(q).multiply(multiplier);
}

// Bid-based pricing, where the passenger proposes a price, is just another strategy.
final class PassengerBidFare implements FareStrategy {
  const PassengerBidFare(this.bid, {required this.floor});
  final Money bid;
  final Money floor;
  @override
  Money estimate(TripQuote q) => bid < floor ? floor : bid;
}

FareStrategy strategyFor(PricingConfig c, TripQuote q) => switch (c) {
      PricingConfig(airportFlat: final flat?) when q.isAirport => FixedFare(flat),
      PricingConfig(surge: final s) when s > 1.0 => SurgeFare(MeteredFare(c.table), s),
      _ => MeteredFare(c.table),
    };
```

Retry is a second classic strategy, and a function type is enough:

```dart
typedef RetryDelay = Duration? Function(int attempt, Object error);

Duration? exponentialJitter(int attempt, Object error) {
  if (attempt >= 5 || error is! TransientNetworkError) return null; // give up
  final base = Duration(milliseconds: 200 * (1 << attempt));
  return base + Duration(milliseconds: Random().nextInt(250));
}

/// Only for calls that are safe to repeat: reads, or writes with an idempotency key.
Future<T> withRetry<T>(Future<T> Function() op, {RetryDelay delay = exponentialJitter}) async {
  for (var attempt = 0;; attempt++) {
    try {
      return await op();
    } catch (e) {
      final wait = delay(attempt, e);
      if (wait == null) rethrow;
      await Future<void>.delayed(wait);
    }
  }
}
```

When **not** to use Strategy: if there is one algorithm and no realistic second one, a plain function is clearer. If the variants are a fixed, known set and differ only in data, a `switch` over an enum or sealed class may be simpler than a class per variant.

### Command: UI actions with loading and error state

**Command** turns a request into an object, so it can be executed, queued, logged, undone or observed. The official Flutter app architecture guide uses Commands to expose view model actions: the view binds a button to a command, and the command tracks whether it is running and whether it failed, so every action gets loading and error handling for free and cannot be double-submitted.

A compact version in the spirit of the guide (the guide's sample defines its own `Command` classes in the app; it is not a framework API):

```dart
typedef CommandAction0<T> = Future<Result<T>> Function();
typedef CommandAction1<T, A> = Future<Result<T>> Function(A);

abstract class Command<T> extends ChangeNotifier {
  bool _running = false;
  bool _disposed = false;
  Result<T>? _result;

  bool get running => _running;
  Result<T>? get result => _result;
  bool get error => _result is Error<T>;
  bool get completed => _result is Ok<T>;

  void clearResult() {
    _result = null;
    notifyListeners();
  }

  Future<void> _execute(CommandAction0<T> action) async {
    if (_running) return; // prevents double taps from charging twice
    _running = true;
    _result = null;
    notifyListeners();
    try {
      _result = await action();
    } finally {
      _running = false;
      if (!_disposed) notifyListeners(); // the screen may have closed meanwhile
    }
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}

final class Command0<T> extends Command<T> {
  Command0(this._action);
  final CommandAction0<T> _action;
  Future<void> execute() => _execute(_action);
}

final class Command1<T, A> extends Command<T> {
  Command1(this._action);
  final CommandAction1<T, A> _action;
  Future<void> execute(A arg) => _execute(() => _action(arg));
}
```

```dart
class BookRideViewModel extends ChangeNotifier {
  BookRideViewModel({required RideRepository rides}) : _rides = rides {
    book = Command1<Ride, RideRequest>(_book);
  }

  final RideRepository _rides;
  late final Command1<Ride, RideRequest> book;

  Future<Result<Ride>> _book(RideRequest request) => _rides.request(request);

  @override
  void dispose() {
    book.dispose();
    super.dispose();
  }
}

// View: the button reflects the command's state.
ListenableBuilder(
  listenable: viewModel.book,
  builder: (context, _) => FilledButton(
    onPressed: viewModel.book.running ? null : () => viewModel.book.execute(request),
    child: viewModel.book.running
        ? const SizedBox.square(dimension: 20, child: CircularProgressIndicator(strokeWidth: 2))
        : const Text('Confirm pickup'),
  ),
);
```

#### Command for undo and redo

The classic use: each command knows how to undo itself. Example: editing stops on a multi-stop trip.

```dart
abstract interface class TripEdit {
  TripDraft apply(TripDraft d);
  TripDraft revert(TripDraft d);
}

final class AddStop implements TripEdit {
  const AddStop(this.stop, this.index);
  final Stop stop;
  final int index;
  @override
  TripDraft apply(TripDraft d) => d.copyWith(stops: [...d.stops]..insert(index, stop));
  @override
  TripDraft revert(TripDraft d) => d.copyWith(stops: [...d.stops]..removeAt(index));
}

class TripEditor extends ChangeNotifier {
  TripEditor(this._draft);
  TripDraft _draft;
  final _undo = <TripEdit>[];
  final _redo = <TripEdit>[];

  TripDraft get draft => _draft;
  bool get canUndo => _undo.isNotEmpty;
  bool get canRedo => _redo.isNotEmpty;

  void run(TripEdit e) {
    _draft = e.apply(_draft);
    _undo.add(e);
    _redo.clear(); // a new edit invalidates the redo history
    notifyListeners();
  }

  void undo() {
    if (_undo.isEmpty) return;
    final e = _undo.removeLast();
    _draft = e.revert(_draft);
    _redo.add(e);
    notifyListeners();
  }

  void redo() {
    if (_redo.isEmpty) return;
    final e = _redo.removeLast();
    _draft = e.apply(_draft);
    _undo.add(e);
    notifyListeners();
  }
}
```

Flutter's own `Actions` and `Shortcuts` widgets are a Command system too: an `Intent` describes what the user wants and an `Action` executes it, decoupling key bindings from behaviour. `UndoHistory` and `UndoHistoryController` provide undo for text fields.

### State: the ride lifecycle as a sealed state machine

A ride has real states with real rules: you cannot cancel for free after the driver arrives, you cannot rate before completion. Model it explicitly.

```dart
sealed class RideState {
  const RideState();
}

final class Searching extends RideState {
  const Searching({required this.since});
  final DateTime since;
}

final class DriverAssigned extends RideState {
  const DriverAssigned({required this.driver, required this.etaMinutes});
  final Driver driver;
  final int etaMinutes;
}

final class DriverArrived extends RideState {
  const DriverArrived({required this.driver, required this.arrivedAt});
  final Driver driver;
  final DateTime arrivedAt;
}

final class OnTrip extends RideState {
  const OnTrip({required this.driver, required this.dropoffEtaMinutes});
  final Driver driver;
  final int dropoffEtaMinutes;
}

final class Completed extends RideState {
  const Completed({required this.fare});
  final Money fare;
}

final class Cancelled extends RideState {
  const Cancelled({required this.by, this.fee});
  final CancelledBy by;
  final Money? fee;
}

sealed class RideEvent {
  const RideEvent();
}

final class DriverMatched extends RideEvent {
  const DriverMatched(this.driver, this.eta);
  final Driver driver;
  final int eta;
}

final class DriverReachedPickup extends RideEvent {
  const DriverReachedPickup(this.at);
  final DateTime at;
}

final class TripStarted extends RideEvent {
  const TripStarted(this.eta);
  final int eta;
}

final class TripFinished extends RideEvent {
  const TripFinished(this.fare);
  final Money fare;
}

final class PassengerCancelled extends RideEvent {
  const PassengerCancelled(this.now);
  final DateTime now;
}

/// Pure transition function: (state, event) -> next state. Easy to test exhaustively.
RideState transition(RideState s, RideEvent e) => switch ((s, e)) {
      (Searching(), DriverMatched(:final driver, :final eta)) =>
        DriverAssigned(driver: driver, etaMinutes: eta),
      (DriverAssigned(:final driver), DriverReachedPickup(:final at)) =>
        DriverArrived(driver: driver, arrivedAt: at),
      (DriverArrived(:final driver), TripStarted(:final eta)) =>
        OnTrip(driver: driver, dropoffEtaMinutes: eta),
      (OnTrip(), TripFinished(:final fare)) => Completed(fare: fare),
      (Searching() || DriverAssigned(), PassengerCancelled()) =>
        const Cancelled(by: CancelledBy.passenger),
      (DriverArrived(:final arrivedAt), PassengerCancelled(:final now)) => Cancelled(
          by: CancelledBy.passenger,
          // Late cancellation fee after a 2-minute grace period. This is an
          // estimate for the UI: the server's clock and fee are final.
          fee: now.difference(arrivedAt) > const Duration(minutes: 2) ? Money(15000) : null,
        ),
      // Anything else is an illegal or duplicate event: the state stays the same.
      // The caller logs it, so this function stays pure.
      _ => s,
    };
```

```mermaid
flowchart LR
  S["Searching"] --> A["DriverAssigned"]
  A --> R["DriverArrived"]
  R --> T["OnTrip"]
  T --> C["Completed"]
  S --> X["Cancelled"]
  A --> X
  R --> X
```

The UI then switches on the state, and the compiler guarantees each state is rendered:

```dart
Widget build(BuildContext context) => switch (state) {
      Searching() => const SearchingPanel(),
      DriverAssigned(:final driver, :final etaMinutes) => DriverEnRoutePanel(driver, etaMinutes),
      DriverArrived(:final driver) => DriverWaitingPanel(driver),
      OnTrip(:final dropoffEtaMinutes) => OnTripPanel(etaMinutes: dropoffEtaMinutes),
      Completed(:final fare) => RateTripPanel(fare: fare),
      Cancelled(:final fee) => CancelledPanel(fee: fee),
    };
```

> [!TIP]
> Keep the transition function **pure** and separate from the code that performs side effects (sending the cancel request, playing a sound). Pure transitions can be tested with a table of `(state, event, expected)` rows, and the same function can be replayed on the server's event log to debug a user report.

### Chain of Responsibility: interceptors and middleware

Each handler either processes the request or passes it on. Interceptors are the canonical Flutter example.

```dart
final class AuthInterceptor extends QueuedInterceptor {
  AuthInterceptor(this._tokens, this._refreshDio, {required this.apiHost});
  final TokenStore _tokens;
  final Dio _refreshDio; // a separate Dio without this interceptor, to avoid loops
  final String apiHost;

  @override
  void onRequest(RequestOptions options, RequestInterceptorHandler handler) {
    final token = _tokens.accessToken;
    if (token != null && options.uri.host == apiHost) { // never send it to another host
      options.headers['authorization'] = 'Bearer $token';
    }
    handler.next(options); // pass along the chain
  }

  @override
  Future<void> onError(DioException err, ErrorInterceptorHandler handler) async {
    final request = err.requestOptions;
    final sent = request.headers['authorization'];
    var token = _tokens.accessToken;
    if (err.response?.statusCode != 401 || sent == null || token == null) {
      handler.next(err); // not ours to handle, or already signed out
      return;
    }
    try {
      // Another queued 401 may already have refreshed: then only retry.
      if (sent == 'Bearer $token') token = await _tokens.refresh(_refreshDio);
      request.headers['authorization'] = 'Bearer $token';
      final retry = await _refreshDio.fetch<dynamic>(request);
      handler.resolve(retry); // short-circuit: the caller sees the retried response
    } on SessionExpiredException {
      await _tokens.clear(); // the server rejected the refresh token (400 or 401)
      handler.next(err);
    } on DioException catch (e) {
      handler.next(e); // offline, timeout, 5xx or failed retry: still signed in
    }
  }
}

final options = BaseOptions(
  baseUrl: 'https://api.example.com',
  connectTimeout: const Duration(seconds: 10),
  receiveTimeout: const Duration(seconds: 20),
);

final dio = Dio(options)
  ..interceptors.addAll([
    RequestIdInterceptor(), // adds x-request-id for tracing
    AuthInterceptor(tokens, Dio(options), apiHost: 'api.example.com'),
    // Headers are logged by default, and they hold the token.
    LogInterceptor(requestHeader: false, responseHeader: false),
  ]);
```

Other chains in Flutter: `go_router` redirects evaluated top-level then per route, `NotificationListener` bubbling notifications up the tree until one returns `true`, and key events bubbling from the focused node up its ancestors until one handles them.

### Template Method

**Template Method** defines the skeleton of an algorithm in a base class and lets subclasses fill in specific steps. Flutter's `State` class is the best-known example: the framework owns the lifecycle algorithm (`createState`, `initState`, `didChangeDependencies`, `build`, `didUpdateWidget`, `dispose`) and you override the hooks. `CustomPainter.paint` and `shouldRepaint` follow the same idea.

A realistic app-level example: every paginated list in the app shares loading, de-duplication and end detection, and only the fetch step differs.

```dart
abstract base class PaginatedController<T, Cursor> extends ChangeNotifier {
  final List<T> items = [];
  Cursor? _cursor;
  bool _loading = false;
  bool _disposed = false;
  bool hasMore = true;
  Object? error;

  /// The varying step. Subclasses supply only this.
  Future<(List<T>, Cursor?)> fetchPage(Cursor? cursor);

  /// Hook with a default: subclasses may override to de-duplicate by id.
  bool isSame(T a, T b) => a == b;

  /// The template: fixed algorithm, not meant to be overridden.
  Future<void> loadMore() async {
    if (_loading || !hasMore) return;
    _loading = true;
    notifyListeners();
    try {
      final (page, next) = await fetchPage(_cursor);
      if (_disposed) return;
      items.addAll(page.where((p) => !items.any((e) => isSame(e, p))));
      _cursor = next;
      hasMore = next != null;
      error = null;
    } catch (e) {
      error = e;
    } finally {
      _loading = false;
      if (!_disposed) notifyListeners();
    }
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}

final class TripHistoryController extends PaginatedController<TripSummary, String> {
  TripHistoryController(this._api);
  final TripsApi _api;

  @override
  Future<(List<TripSummary>, String?)> fetchPage(String? cursor) => _api.history(after: cursor);

  @override
  bool isSame(TripSummary a, TripSummary b) => a.id == b.id;
}
```

`abstract base class` ensures subclasses extend (and therefore inherit the template) rather than `implements` it and skip the algorithm. The downside is inheritance coupling; the composition alternative is a `PaginatedController` that takes a `fetchPage` function in its constructor (Strategy), which many teams prefer.

### Mediator: event bus and its risks

A **Mediator** centralises communication so components do not reference each other. A global **event bus** is the common, and commonly abused, form.

```dart
sealed class AppEvent {
  const AppEvent();
}

final class SessionExpired extends AppEvent {
  const SessionExpired();
}

final class RideCompleted extends AppEvent {
  const RideCompleted(this.rideId);
  final String rideId;
}

final class AppEventBus {
  final _controller = StreamController<AppEvent>.broadcast();
  Stream<T> on<T extends AppEvent>() => _controller.stream.where((e) => e is T).cast<T>();
  void emit(AppEvent e) => _controller.add(e);
  Future<void> dispose() => _controller.close();
}

// Legitimate use: cross-cutting, app-wide signals with no natural owner.
bus.on<SessionExpired>().listen((_) => router.go('/login'));
```

Risks of an event bus:

- **Invisible control flow**: you cannot find who reacts to `RideCompleted` without a global search.
- **Ordering and timing bugs**: broadcast streams drop events when nobody is listening yet, and listener order is not a contract.
- **Leaks**: forgotten subscriptions keep screens alive.
- **Coupling disguised as decoupling**: modules still depend on each other's events, just without the compiler's help.

Prefer direct dependencies or shared repositories (two features watching the same `RidesRepository` stream) and reserve a bus for a handful of typed, app-wide signals.

### Iterator

Dart's **Iterator** is built into the language: `Iterable<T>` exposes an `Iterator<T>` with `moveNext()` and `current`, and `for-in` uses it. `sync*` generators let you write custom iterators lazily.

```dart
/// Lazily yields map polyline points between two GPS fixes, without building a list.
Iterable<GeoPoint> interpolate(GeoPoint a, GeoPoint b, {required int steps}) sync* {
  for (var i = 0; i <= steps; i++) {
    final t = i / steps;
    yield GeoPoint(a.lat + (b.lat - a.lat) * t, a.lng + (b.lng - a.lng) * t);
  }
}

final firstTen = interpolate(start, end, steps: 10000).take(10); // iterating it computes only 10
```

`Iterable` methods (`map`, `where`, `take`) are **lazy**: nothing runs until iterated, and iterating twice runs the pipeline twice. `Stream` with `async*` is the asynchronous counterpart.

### Memento, briefly

**Memento** captures an object's state so it can be restored later without exposing internals. With immutable state, every previous state object already **is** a memento, so a history stack is simply a list of snapshots.

```dart
class FormHistory<S> {
  FormHistory(S initial) : _states = [initial];
  final List<S> _states;
  S get current => _states.last;
  void save(S s) => _states.add(s);
  S restore() => _states.length > 1 ? (_states..removeLast()).last : current;
}
```

Restoring a checkout form after the OS kills the app is the same idea persisted: Flutter's `RestorationMixin` and `RestorableProperty` save and restore state across process death.

## Pitfalls and interview traps

> [!TRAP]
> "Streams are always asynchronous" is a half-truth. A default `StreamController` delivers events asynchronously (in a later microtask). A `StreamController(sync: true)` delivers synchronously inside `add`, which can cause re-entrancy bugs. And a single-subscription stream buffers events until listened to, while a broadcast stream **drops** events with no listener. Interviewers ask why a broadcast "session expired" event never reached the login listener: it was emitted before anyone subscribed.

> [!TRAP]
> In a state machine, `_ => s` (ignore unknown transitions) hides bugs if you do not log it. Silently ignoring `TripFinished` while in `Searching` might be the symptom of a lost socket message. Log illegal transitions with the current state and event, and alert if their rate spikes.

> [!WARNING]
> Commands that do not guard against re-entry let a double tap fire two payment requests. The `if (_running) return;` check in the Command is not cosmetic. Combine it with a server-side idempotency key, because a guard in the client cannot protect against retries after a crash.

## Interview questions

### Q1. How does ChangeNotifier implement the Observer pattern, and what are its limits?

It keeps a list of `VoidCallback` listeners; `addListener` and `removeListener` manage the list, and `notifyListeners` calls each listener synchronously. Widgets subscribe through `ListenableBuilder`, `AnimatedBuilder` or `context.watch` in Provider. Limits: notifications carry no data, so listeners re-read the whole object; there is no built-in selection, so every listener rebuilds on every change unless you split notifiers or use selectors; it is synchronous, so a notification during build throws; and it is easy to leak listeners or notify after dispose. For complex state, `ValueNotifier` per field, Riverpod's `select` or BLoC's `buildWhen` give finer control.

### Q2. When would you use a Stream instead of a ChangeNotifier?

When the data is a **sequence of events over time** that the source pushes, not a current value you re-read: socket messages, GPS fixes, database change feeds, upload progress. Streams carry data, support errors and completion, compose with operators, and handle backpressure through pause and resume. `ChangeNotifier` fits "current state of a screen" better. A common combination is a repository exposing a stream and a view model listening to it and exposing current state through `ChangeNotifier`.

### Q3. Explain the Strategy pattern with a real example from your work.

Fare calculation in a ride app. Pricing differs by market and product: metered, flat airport rate, surge multiplier, and bid-based fares where the passenger proposes a price. Each is a `FareStrategy` implementation; a small factory chooses one from remote config and trip context. Strategies compose, so surge wraps metered. The estimate screen depends only on the interface. When the business launched a new pricing experiment, it was a new class behind a feature flag, with its own tests, and no edits to the checkout flow.

### Q4. What is the Command pattern in the official Flutter architecture guide and why is it useful?

The guide wraps each view model action in a `Command` object that is itself a `ChangeNotifier`. It exposes `execute`, `running`, `error`, `completed` and the `Result` of the last run. The view binds buttons and indicators to the command rather than to ad hoc booleans on the view model. Benefits: consistent loading and error handling for every action, built-in protection against double submission, easy testing of the action independently of the UI, and less boilerplate in view models. It is a pattern implemented in the sample app's own code, not a Flutter SDK class.

### Q5. How would you model a ride lifecycle, and why not booleans?

As a sealed state hierarchy (`Searching`, `DriverAssigned`, `DriverArrived`, `OnTrip`, `Completed`, `Cancelled`) with a pure transition function from `(state, event)` to the next state. Booleans like `isSearching`, `hasDriver`, `isOnTrip` allow impossible combinations (on trip with no driver), which become crash reports. A sealed hierarchy makes illegal states unrepresentable, each state carries only the data valid in it, and an exhaustive `switch` without a `_` case in the UI forces every state to be handled. Server events, local actions and timeouts all feed the same transition function, which makes behaviour testable and replayable.

### Q6. How does a Dio interceptor chain implement Chain of Responsibility, and how do you handle token refresh in it?

Each interceptor gets the request and a handler. It can call `next` to pass along, `resolve` to answer without hitting the network, or `reject` to fail. For token refresh I use a `QueuedInterceptor` so concurrent 401s are processed one at a time: the first refreshes the token, later ones compare the token they were sent with to the current one, see a newer token and just retry. The refresh call and the retry use a separate `Dio` without the auth interceptor, to avoid recursion or a stuck queue. Only when the server rejects the refresh token (400 or 401) do I clear the session and emit a session-expired signal so the router redirects to login. On a timeout, a 5xx or no network the request fails but the user stays signed in.

### Q7. Give an example of Template Method in the Flutter framework.

`State<T>`. The framework owns the algorithm: create the state, call `initState`, call `didChangeDependencies`, call `build` whenever dirty, call `didUpdateWidget` when the parent supplies a new configuration, call `deactivate` and `dispose` on removal. You override the hooks and must call `super` in the ones that require it (`initState`, `dispose`), which the analyzer checks through the `@mustCallSuper` annotation. `CustomPainter` is another: the framework decides when to call `paint`, and `shouldRepaint` is the hook that controls repainting.

### Q8. What are the dangers of a global event bus?

It hides control flow, so nobody knows who reacts to an event without searching the whole codebase; it loses events emitted before a listener subscribes when backed by a broadcast stream; it creates ordering dependencies that are not part of any contract; and it leaks subscriptions. It also gives a false sense of decoupling, since modules still depend on each other's event types. I allow a bus only for a few typed, app-wide signals with no natural owner, such as session expiry or forced upgrade, and use explicit dependencies or shared repository streams for everything else.

### Q9. Strategy vs State: they look the same. What is the difference?

Both delegate behaviour to an object behind an interface. In **Strategy**, the client chooses the algorithm and it usually does not change on its own; the strategies do not know about each other. In **State**, the object's behaviour changes because its internal state changes, and transitions are part of the model; states often determine the next state. Fare calculation by market is Strategy. A ride moving from searching to arrived to on-trip is State.

### Q10. How do you implement undo and redo in a Flutter editor screen?

Two options. **Command-based**: each edit is a command with `apply` and `revert`, kept on undo and redo stacks; a new edit clears the redo stack. It is memory-efficient and works well when reverting is cheap and well defined. **Memento-based**: with immutable state, push every state snapshot onto a history list and restore by index; it is simpler and always correct but uses more memory, so cap the history. For text fields specifically, Flutter provides `UndoHistory` and `UndoHistoryController`. For collaborative editing you need operational transforms or CRDTs, which is a different problem.

### Q11. Is Iterable lazy in Dart? What bug does that cause?

Yes. `map`, `where`, `expand` and `take` return lazy iterables that run when iterated, and they run **again** on every iteration. A common bug: `final visible = rides.where(expensiveFilter);` then using `visible.length` and iterating `visible` in `build`, which runs the filter twice per build; or a `map` with side effects (like creating controllers) that creates new instances each time it is iterated. Call `toList()` once when you need a stable, reusable result.

> [!SENIOR]
> In a design discussion, describe behavioural patterns in terms of **where state and control live**. Observers push state to the UI, commands carry intent from the UI, the state machine owns the rules, strategies plug in policies, and chains handle cross-cutting concerns at the edges. A senior answer also covers failure: what happens when an event arrives out of order, when a command is retried after a crash, when a listener throws. Those are the questions a production incident will ask.

### Q12. How would you make the ride state machine robust against out-of-order or duplicate socket events?

Give every server event a monotonic sequence number or version per ride, and drop events older than the last applied one. Make transitions idempotent so a duplicate `DriverMatched` while already `DriverAssigned` is a no-op. On reconnect or when a number is skipped, buffer live events, fetch the authoritative ride snapshot from REST, replace local state, then apply the buffered events that are newer than the snapshot's version. Log illegal transitions with the state and event for monitoring. Keep the transition function pure so the same logic can be unit tested with recorded event logs from real incidents.

## Recap

- `ChangeNotifier` and `ValueNotifier` are synchronous observers of current state; `Stream` carries events over time; `InheritedWidget` propagates through the tree.
- Always cancel subscriptions and guard against notifying after dispose.
- Strategy isolates interchangeable algorithms such as fares and retry policies; a function type is often enough.
- Commands wrap actions with running, error and result state, prevent double submission and enable undo and redo.
- Model lifecycles as sealed state hierarchies with a pure, exhaustively tested transition function.
- Interceptor chains are Chain of Responsibility; use a queued interceptor and a separate client for token refresh.
- `State` and `CustomPainter` are Template Methods; prefer a strategy function when inheritance coupling hurts.
- Event buses hide control flow and drop early events; reserve them for a few app-wide signals.
- `Iterable` is lazy and re-evaluated on each iteration; call `toList()` for stable results.
- Immutable state snapshots are mementos; history stacks become trivial.
