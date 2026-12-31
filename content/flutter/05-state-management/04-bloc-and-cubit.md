---
title: BLoC and Cubit
summary: The BLoC pattern, Cubit vs Bloc, sealed states, the flutter_bloc widgets, event transformers, BlocObserver, hydrated_bloc, internals and testing with bloc_test.
level: advanced
tags: [flutter, state-management, bloc, cubit, streams, testing]
checked: 2026-12-23
---

## Overview

You open a saved playlist with two songs and add a third. The header still says "2 songs". Leave the screen, come back, and it says 3. The cubit even creates a new state object:

```dart
// PlaylistState extends Equatable, props => [songs]
void add(Song song) {
  state.songs.add(song);
  emit(PlaylistState(state.songs));
}
```

`emit` skips a state that equals the current one. Only the very first `emit` always goes through, and here that one loaded the playlist. Now both states hold the same list, which the first line has already changed, so both contain three songs. Nothing is emitted, and no widget rebuilds. Emitting a new list, `[...state.songs, song]`, fixes it.

**BLoC** (Business Logic Component) was introduced by Google engineers in 2018 with a simple rule: business logic is a pure Dart component whose inputs are a stream of events and whose output is a stream of states. The UI only adds events and renders states. That let Flutter and AngularDart share logic. It still appeals to large teams because there is one way to do things, and every state transition is observable.

The `bloc` and `flutter_bloc` packages (version 9 line in 2026) are the standard implementation. They offer two classes:

- **`Cubit<State>`**: state changes through plain method calls that `emit` new states.
- **`Bloc<Event, State>`**: state changes in response to **events** handled by `on<Event>` handlers, with configurable concurrency per event type.

Interviewers ask when to choose Cubit or Bloc, how event transformers work, and how the pattern scales in big codebases.

## How it works under the hood

### BlocBase, Cubit and Bloc

Both classes extend **`BlocBase<State>`**, which holds the current `state` and a broadcast `StreamController<State>`. `emit(newState)`:

1. Throws a `StateError` if the bloc is closed.
2. Ignores the call if `newState == state` and an emission already happened (so value equality on states matters).
3. Calls `onChange` (and the global `BlocObserver.onChange`), sets `state`, and adds it to the stream.

`Cubit` exposes `emit` directly to its methods. `Bloc` adds an event stream: `add(event)` pushes into an internal event controller. Each `on<E>(handler, transformer: ...)` call subscribes to that controller filtered to `E`, passes the filtered stream through the **transformer**, and for each event runs the handler with an **`Emitter<State>`**. The emitter is only valid while the handler runs; calling it after the handler has completed fails an assertion in debug builds (in release the late state is emitted). Handlers can await, and `emit.forEach` or `emit.onEach` subscribe to a stream for the lifetime of the handler.

```mermaid
flowchart LR
  UI["Widget"] -->|"add event"| EC["Event stream"]
  EC --> T1["Transformer for SearchChanged"]
  EC --> T2["Transformer for SearchCleared"]
  T1 --> H1["Handler with Emitter"]
  T2 --> H2["Handler with Emitter"]
  H1 -->|"emit"| SC["State stream"]
  H2 -->|"emit"| SC
  SC --> W["BlocBuilder rebuilds"]
```

This is what happens when somebody taps twice, and the server is slow:

```play
bloc-update
```

### Transitions and observability

For a `Bloc`, every emission is a **`Transition`** of `currentState`, `event`, `nextState`. `onTransition` and `BlocObserver.onTransition` see each one. That gives a full audit log of why every state happened, which is the strongest argument for `Bloc` over `Cubit` in complex flows.

### flutter_bloc widgets

The widgets are thin wrappers over `Provider` and stream subscriptions:

| Widget | Purpose |
| --- | --- |
| `BlocProvider` | Creates (and closes) or exposes a bloc to the subtree |
| `MultiBlocProvider` | Flattens nested `BlocProvider`s |
| `RepositoryProvider` | Exposes a repository or service (DI, no state stream) |
| `BlocBuilder` | Rebuilds on state changes; `buildWhen(previous, current)` filters |
| `BlocSelector` | Rebuilds only when a selected value changes |
| `BlocListener` | Runs side effects once per state change; `listenWhen` filters |
| `MultiBlocListener` | Flattens listeners |
| `BlocConsumer` | Builder plus listener in one widget |

Extension methods mirror Provider: `context.read<B>()`, `context.watch<B>()`, `context.select((B b) => b.state.x)`.

## Code examples

### A Cubit with sealed states

```dart
sealed class WalletState {
  const WalletState();
}

final class WalletLoading extends WalletState {
  const WalletLoading();
}

final class WalletLoaded extends WalletState {
  const WalletLoaded(this.balance, {this.isToppingUp = false});
  final Money balance;
  final bool isToppingUp;

  @override
  bool operator ==(Object other) =>
      other is WalletLoaded && other.balance == balance && other.isToppingUp == isToppingUp;
  @override
  int get hashCode => Object.hash(balance, isToppingUp);
}

final class WalletFailure extends WalletState {
  const WalletFailure(this.message);
  final String message;
}

class WalletCubit extends Cubit<WalletState> {
  WalletCubit(this._repository) : super(const WalletLoading());

  final WalletRepository _repository;

  Future<void> load() async {
    emit(const WalletLoading());
    try {
      final balance = await _repository.balance();
      if (isClosed) return; // the cubit may be closed after the await
      emit(WalletLoaded(balance));
    } on WalletException catch (e) {
      if (isClosed) return;
      emit(WalletFailure(e.message));
    }
  }

  Future<void> topUp(Money amount) async {
    final current = state;
    if (current is! WalletLoaded || current.isToppingUp) return; // ignore double taps
    emit(WalletLoaded(current.balance, isToppingUp: true));
    try {
      // The repository sends one idempotency key per top-up, so a resend can't pay twice.
      final balance = await _repository.topUp(amount);
      if (isClosed) return;
      emit(WalletLoaded(balance));
    } on WalletException catch (e) {
      if (isClosed) return;
      emit(WalletFailure(e.message));
    }
  }
}
```

### A Bloc with events and a restartable search

```dart
sealed class SearchEvent {
  const SearchEvent();
}

final class SearchQueryChanged extends SearchEvent {
  const SearchQueryChanged(this.query);
  final String query;
}

final class SearchCleared extends SearchEvent {
  const SearchCleared();
}

sealed class SearchState {
  const SearchState();
}

final class SearchIdle extends SearchState {
  const SearchIdle();
}

final class SearchInProgress extends SearchState {
  const SearchInProgress(this.query);
  final String query;
}

final class SearchSuccess extends SearchState {
  const SearchSuccess(this.query, this.places);
  final String query;
  final List<Place> places;
}

final class SearchError extends SearchState {
  const SearchError(this.message);
  final String message;
}

class SearchBloc extends Bloc<SearchEvent, SearchState> {
  SearchBloc(this._places) : super(const SearchIdle()) {
    // One handler for both events: clearing must cancel a search in flight. With
    // two on<E> registrations, a late result would overwrite the cleared state.
    on<SearchEvent>(_onEvent, transformer: restartable());
  }

  final PlacesRepository _places;

  Future<void> _onEvent(SearchEvent event, Emitter<SearchState> emit) async {
    final query = switch (event) {
      SearchQueryChanged(:final query) => query.trim(),
      SearchCleared() => '',
    };
    if (query.length < 2) return emit(const SearchIdle());

    // Debounce: a newer event cancels this handler while it waits.
    await Future<void>.delayed(const Duration(milliseconds: 300));
    if (emit.isDone) return; // replaced, so don't send the request

    emit(SearchInProgress(query));
    try {
      final places = await _places.search(query);
      // With restartable, a newer query cancels this handler; emit becomes a no-op.
      emit(SearchSuccess(query, places));
    } on PlacesException catch (e) {
      emit(SearchError(e.message));
    }
  }
}
```

The four transformers from `bloc_concurrency`:

| Transformer | Behaviour | Typical use |
| --- | --- | --- |
| `concurrent()` | Process all events in parallel (the default) | Independent events such as "like" on different items |
| `sequential()` | Queue events, process one at a time in order | Writes that must not interleave, such as cart updates |
| `droppable()` | Ignore new events while one is processing | Submit buttons, pull-to-refresh |
| `restartable()` | Cancel the in-flight handler, start the new one | Search-as-you-type, filter changes |

> [!NOTE]
> Transformers are per `on<E>` registration. Two different event types each get their own stream, so `sequential()` on one handler does not serialise it against another handler. If two event types must be serialised together, register them under a common sealed supertype with one handler and switch inside.

### Wiring with providers and listeners

```dart
class SearchPage extends StatelessWidget {
  const SearchPage({super.key});

  @override
  Widget build(BuildContext context) {
    return BlocProvider(
      // create owns the bloc: closed automatically when the page leaves the tree
      create: (context) => SearchBloc(context.read<PlacesRepository>()),
      child: const SearchView(),
    );
  }
}

class SearchView extends StatelessWidget {
  const SearchView({super.key});

  @override
  Widget build(BuildContext context) {
    return BlocListener<SearchBloc, SearchState>(
      listenWhen: (previous, current) => current is SearchError,
      listener: (context, state) {
        final message = (state as SearchError).message;
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message)));
      },
      child: Column(
        children: [
          TextField(
            onChanged: (q) => context.read<SearchBloc>().add(SearchQueryChanged(q)),
          ),
          Expanded(
            child: BlocBuilder<SearchBloc, SearchState>(
              // Keep the old results on screen while the next query loads.
              buildWhen: (previous, current) =>
                  !(previous is SearchSuccess && current is SearchInProgress),
              builder: (context, state) => switch (state) {
                SearchIdle() => const SizedBox.shrink(),
                SearchInProgress() => const Center(child: CircularProgressIndicator()),
                SearchSuccess(:final places) => PlaceList(places: places),
                // Rebuild for errors too, or the spinner stays; the listener shows the message.
                SearchError() => const SizedBox.shrink(),
              },
            ),
          ),
        ],
      ),
    );
  }
}

class ResultCount extends StatelessWidget {
  const ResultCount({super.key});

  @override
  Widget build(BuildContext context) {
    return BlocSelector<SearchBloc, SearchState, int>(
      selector: (state) => state is SearchSuccess ? state.places.length : 0,
      builder: (context, count) => Text('$count results'),
    );
  }
}
```

App-level wiring:

```dart
MultiRepositoryProvider(
  providers: [
    RepositoryProvider(create: (_) => ApiClient()), // before those that read it
    RepositoryProvider(create: (_) => AuthRepository()),
    RepositoryProvider(create: (context) => PlacesRepository(context.read<ApiClient>())),
  ],
  child: MultiBlocProvider(
    providers: [
      BlocProvider(create: (context) => AuthBloc(context.read<AuthRepository>())),
    ],
    child: const App(),
  ),
);
```

### BlocObserver for logging and crash reporting

```dart
class AppBlocObserver extends BlocObserver {
  const AppBlocObserver(this._logger);
  final Logger _logger;

  @override
  void onTransition(Bloc<dynamic, dynamic> bloc, Transition<dynamic, dynamic> transition) {
    super.onTransition(bloc, transition);
    _logger.debug('${bloc.runtimeType}: ${transition.event.runtimeType} -> '
        '${transition.nextState.runtimeType}');
  }

  @override
  void onError(BlocBase<dynamic> bloc, Object error, StackTrace stackTrace) {
    _logger.error('${bloc.runtimeType} failed', error, stackTrace); // forward to crash reporting
    super.onError(bloc, error, stackTrace);
  }
}

void main() {
  Bloc.observer = AppBlocObserver(Logger());
  runApp(const App());
}
```

> [!WARNING]
> Never log full state or event objects in production observers. They often contain tokens, addresses or payment data. Log the type and an ID.

### hydrated_bloc for persisted state

`hydrated_bloc` persists a bloc's state to disk and restores it on startup. It suits small, user-facing state such as theme, onboarding progress or a draft form, not large datasets.

```dart
Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  HydratedBloc.storage = await HydratedStorage.build(
    storageDirectory: kIsWeb
        ? HydratedStorageDirectory.web
        : HydratedStorageDirectory((await getApplicationSupportDirectory()).path),
  );
  runApp(const App());
}

class ThemeCubit extends HydratedCubit<ThemeMode> {
  ThemeCubit() : super(ThemeMode.system);

  void select(ThemeMode mode) => emit(mode);

  @override
  ThemeMode? fromJson(Map<String, dynamic> json) =>
      ThemeMode.values.byName(json['mode'] as String);

  @override
  Map<String, dynamic>? toJson(ThemeMode state) => {'mode': state.name};
}
```

### Bloc-to-bloc communication

Blocs should not hold references to other blocs. Share data through the layer below (a repository exposing a stream) or coordinate in the presentation layer with `BlocListener`.

```dart
// Both blocs depend on the repository; neither knows about the other.
class AuthRepository {
  final _controller = StreamController<User?>.broadcast();
  Stream<User?> get userChanges => _controller.stream;
  // signIn and signOut push into _controller. A broadcast stream doesn't replay, so a
  // bloc created after sign-in must also read the current user once.
}

class CartBloc extends Bloc<CartEvent, CartState> {
  CartBloc(AuthRepository auth) : super(const CartState.empty()) {
    on<_UserChanged>(_onUserChanged);
    on<CartItemAdded>(_onItemAdded, transformer: sequential());
    // Translate repository updates into internal events.
    _authSubscription = auth.userChanges.listen((user) => add(_UserChanged(user)));
  }

  late final StreamSubscription<User?> _authSubscription;

  @override
  Future<void> close() {
    _authSubscription.cancel();
    return super.close();
  }

  // handlers omitted
}
```

An alternative is `emit.forEach(auth.userChanges, onData: ...)` inside a handler for a "started" event, which ties the subscription to the handler's lifetime and cancels it automatically on `close`.

### Testing with bloc_test

```dart
class MockPlacesRepository extends Mock implements PlacesRepository {}

class MockWalletRepository extends Mock implements WalletRepository {}

void main() {
  late MockPlacesRepository places;
  late MockWalletRepository wallet;

  setUpAll(() => registerFallbackValue(Money(0))); // needed for any() with a custom type
  setUp(() {
    places = MockPlacesRepository();
    wallet = MockWalletRepository();
  });

  blocTest<SearchBloc, SearchState>(
    'emits in-progress then success after the debounce',
    build: () {
      when(() => places.search('cafe')).thenAnswer((_) async => [cafe]);
      return SearchBloc(places);
    },
    act: (bloc) => bloc.add(const SearchQueryChanged('cafe')),
    wait: const Duration(milliseconds: 300), // let the debounce elapse
    expect: () => [
      isA<SearchInProgress>(),
      isA<SearchSuccess>().having((s) => s.places, 'places', [cafe]),
    ],
    verify: (_) => verify(() => places.search('cafe')).called(1),
  );

  blocTest<WalletCubit, WalletState>(
    'top-up from a loaded state',
    build: () {
      when(() => wallet.topUp(any())).thenAnswer((_) async => Money(150));
      return WalletCubit(wallet);
    },
    seed: () => WalletLoaded(Money(100)), // start from a known state
    act: (cubit) => cubit.topUp(Money(50)),
    expect: () => [
      WalletLoaded(Money(100), isToppingUp: true),
      WalletLoaded(Money(150)),
    ],
  );
}
```

`blocTest` creates the bloc, applies `seed`, runs `act`, waits, closes the bloc, compares the emitted states with `expect` (only states emitted after `seed`), then runs `verify`. `errors` asserts thrown errors and `skip` drops the first N states.

### Folder structure per feature

```text
lib/
  features/
    search/
      data/
        places_api.dart
        places_repository.dart
      domain/
        place.dart
      presentation/
        bloc/
          search_bloc.dart
          search_event.dart
          search_state.dart
        view/
          search_page.dart   // BlocProvider lives here
          search_view.dart   // pure UI, easy to widget-test with a mock bloc
        widgets/
          place_list.dart
```

Splitting `Page` (provides the bloc) from `View` (consumes it) lets you test the view with a `MockBloc` from `bloc_test` and lets deep links construct the page with different dependencies.

## Pitfalls and interview traps

> [!TRAP]
> "Cubit is a simpler Bloc, so it is always better for small features." Cubit loses the event log and per-event concurrency control. If you need debounce, cancellation of stale requests, or "ignore taps while submitting", Bloc with a transformer solves it in one line. With Cubit you reimplement it by hand with flags and timers.

> [!TRAP]
> Emitting the same mutated object does nothing. If a state holds a `List` and you `add` to it then `emit(state)`, the new state is `==` to the current one (same instance), and `emit` ignores it. Always emit a new instance with a new list, and give states value equality (freezed, equatable or hand-written).

> [!TRAP]
> Calling `emit` after an `await` inside a `Cubit` that has been closed throws a `StateError`. Check `isClosed` after async gaps in cubits. In `Bloc` handlers, an emitter whose handler was cancelled (for example by `restartable`) ignores emissions, which is the behaviour you want.

> [!WARNING]
> `BlocProvider(create: ...)` closes the bloc when it unmounts. `BlocProvider.value(value: bloc)` does not. Using `create` to wrap an existing bloc when pushing a route closes it when the route pops, breaking the original screen. Use `.value` to pass an existing bloc to a new route.

- Putting side effects (navigation, snackbars) in `BlocBuilder` runs them on every rebuild. Use `BlocListener`.
- Blocs referencing other blocs creates tight coupling, lifecycle bugs and test pain. Go through repositories or listeners.
- Heavy work in a handler still runs on the UI isolate. Use `Isolate.run` for CPU work.

## Interview questions

### Q1. What is the BLoC pattern and why was it created?

BLoC separates business logic from UI by making logic a component with a stream of inputs (events) and a stream of outputs (states). The UI adds events and renders states, and never contains logic. It was introduced so logic could be shared across Flutter and web clients and tested in pure Dart. Today the value is predictability: one pattern for every feature, an auditable event-to-state log, and clean unit tests.

### Q2. Cubit vs Bloc: when do you use each?

A Cubit exposes methods that emit states: less code, easy to read, ideal for simple state such as a toggle, a form, or a fetch-and-show screen. A Bloc receives events and maps them to states through handlers: more code, but you get traceability (every transition has an event), and per-event concurrency control through transformers. I start with Cubit and promote to Bloc when I need debounce, cancellation, droppable submits, or an audit trail of user intent. Because both extend `BlocBase`, widgets do not change when you switch.

### Q3. Why model states as sealed classes?

Each state then carries exactly the data valid for it: a loading state has no data, a success has a list, a failure has a message. Invalid combinations cannot be represented. Pattern matching with `switch` is exhaustive, so adding a new state forces every builder to handle it at compile time. The alternative, one class with a status enum and nullable fields, is fine for forms where most fields persist across statuses, and is often combined with `copyWith`. I use sealed states for screen lifecycle and a single class with `copyWith` for long-lived editable state.

### Q4. Explain buildWhen, listenWhen and BlocSelector.

`buildWhen(previous, current)` returns whether a `BlocBuilder` should rebuild for a transition; `listenWhen` does the same for `BlocListener`. `BlocSelector` maps state to a value and rebuilds only when that value changes by `==`. Use them to keep rebuilds narrow and to route one-time effects (errors, navigation) to listeners while builders ignore them. Keep the predicates pure and cheap; they run on every state.

### Q5. How do event transformers work? Give a real example of each.

Each `on<E>` gets its own stream of `E` events. The transformer is a function `(events, mapper)` that decides how events become handler invocations. The default is concurrent. `sequential` queues them (cart writes), `droppable` ignores events while one runs (payment submit), `restartable` cancels the running handler when a new event arrives (search). You can compose them with stream operators, for example `restartable<E>().call(events.debounce(duration), mapper)` with `debounce` from `package:stream_transform` for type-ahead search, so you do not fire a request on every keystroke and stale responses never overwrite newer ones.

### Q6. How does a cancelled handler under restartable behave?

The previous handler's `Emitter` is marked done. Any `emit` after that is ignored, and stream subscriptions started with `emit.forEach` are cancelled. The `Future` you awaited, such as an HTTP call, still completes unless you cancel it, so for real cancellation pair it with a `CancelToken` and cancel when `emit.isDone` or when the handler is replaced. This is the key point: the transformer prevents stale states, but network cancellation is your job.

### Q7. How should two blocs communicate?

Not by holding references to each other. Options, in order of preference: both depend on a repository that exposes a stream, and each bloc subscribes and translates updates into its own events; or the presentation layer uses a `BlocListener` on bloc A to add an event to bloc B. Direct references create hidden coupling, make lifecycle bugs (a closed bloc still referenced) and complicate tests. The repository approach also gives a single source of truth.

### Q8. Explain the internals of Bloc.

`Bloc` extends `BlocBase`, which holds `state` and a broadcast `StreamController<State>`. `Bloc` adds an event controller. `on<E>` subscribes to the event stream filtered to `E`, applies the transformer, and for each event creates an `Emitter` and calls the handler. `emit` checks the emitter is not done, skips the emission if the new state equals the current one, calls `onTransition` and `onChange`, updates `state` and adds to the state stream. Errors in handlers go to `onError` and the observer, and are then rethrown as uncaught errors, so avoid reporting them twice. `close` closes the event controller, cancels handler subscriptions, then closes the state controller.

### Q9. What is BlocObserver used for in production?

A single place to observe every bloc: logging transitions in debug builds, sending errors with context to crash reporting, adding breadcrumbs (event type and state type, never sensitive payloads), and measuring how long handlers take. It is global, so keep it light and avoid logging state contents. It makes BLoC apps much easier to support than ad-hoc state.

### Q10. When would you use hydrated_bloc, and what are its limits?

For small state that should survive restarts: settings, theme, onboarding step, a draft. It serialises state to JSON with `toJson` and `fromJson` and writes on each change. Limits: it is not a database (no queries, writes the whole state each time), large states hurt startup and I/O, schema changes need versioned `fromJson` that tolerates old shapes, and storing sensitive data needs encryption. For lists of records, use a real database and let the bloc observe it.

### Q11. How do you test blocs?

With `bloc_test`: `blocTest` builds the bloc with mocked repositories (mocktail), optionally `seed`s a starting state, runs `act`, `wait`s for debounce, and compares emitted states with `expect`. `verify` checks repository calls and `errors` checks thrown errors. States need value equality for `expect` to work. For widgets, `MockBloc` with `whenListen` stubs a state sequence so the view is tested without real logic.

### Q12. What are the pros and cons of BLoC for a large team?

Pros: one consistent pattern, strict separation of UI and logic, explicit events that read like a spec, transformers for concurrency, observer-based logging, excellent test tooling, and a large hiring pool. Cons: boilerplate (events, states, equality), a learning curve around streams, the temptation to make blocs too large, and no built-in caching or DI beyond `RepositoryProvider`. Many teams pair BLoC with a DI container and code snippets or generators to cut boilerplate.

> [!SENIOR]
> At scale, I set rules: one bloc per screen or per cohesive feature, never per widget; blocs never import Flutter; side effects through listeners only; transformers chosen deliberately for every event type that triggers I/O; and every bloc has `blocTest` coverage for its main transitions. On a ride-hailing style app, the booking flow is a natural Bloc (events like `PickupSelected`, `FareRequested`, `RideConfirmed` with `droppable` on confirm), while small settings screens are Cubits.

## Problem solving

### Problem 1: Submit button that ignores double taps and retries once

Design a `CheckoutBloc` where tapping "Pay" twice sends one request, and a transient network failure is retried once before giving up.

#### Solution

```dart
sealed class CheckoutEvent {
  const CheckoutEvent();
}

final class PayPressed extends CheckoutEvent {
  const PayPressed(this.orderId, {required this.idempotencyKey});
  final String orderId;
  // Created and saved with the order before the first tap, so it survives an app
  // restart. Replaced only after the payment was clearly declined.
  final String idempotencyKey;
}

sealed class CheckoutState {
  const CheckoutState();
}

final class CheckoutIdle extends CheckoutState {
  const CheckoutIdle();
}

final class CheckoutPaying extends CheckoutState {
  const CheckoutPaying();
}

final class CheckoutPaid extends CheckoutState {
  const CheckoutPaid(this.receiptId);
  final String receiptId;
}

// No answer: the charge may have gone through. Show "Checking your payment" and ask
// the server for the order's status; never say it failed.
final class CheckoutUnconfirmed extends CheckoutState {
  const CheckoutUnconfirmed();
}

final class CheckoutFailed extends CheckoutState {
  const CheckoutFailed(this.message);
  final String message;
}

class CheckoutBloc extends Bloc<CheckoutEvent, CheckoutState> {
  CheckoutBloc(this._payments) : super(const CheckoutIdle()) {
    // droppable: a second tap while paying is ignored entirely.
    on<PayPressed>(_onPay, transformer: droppable());
  }

  final PaymentsRepository _payments;

  Future<void> _onPay(PayPressed event, Emitter<CheckoutState> emit) async {
    emit(const CheckoutPaying());
    for (var attempt = 0; attempt < 2; attempt++) {
      try {
        // Same idempotency key for the retry, so the server never charges twice.
        final receipt =
            await _payments.pay(event.orderId, idempotencyKey: event.idempotencyKey);
        return emit(CheckoutPaid(receipt.id));
      } on TransientNetworkException {
        if (attempt == 1) break;
        await Future<void>.delayed(const Duration(milliseconds: 500));
      } on PaymentDeclinedException catch (e) {
        return emit(CheckoutFailed(e.reason)); // not retryable
      }
    }
    emit(const CheckoutUnconfirmed());
  }
}
```

Key points to say: `droppable` handles double taps at the logic layer, so the UI does not need its own guard; retrying only transient errors; an idempotency key so a retry after a timeout cannot double-charge; and no answer after the retry means "unconfirmed, check the status", not "failed".

## Recap

- BLoC: events in, states out; logic is pure Dart and observable.
- Cubit uses methods and `emit`; Bloc uses events, `on<E>` handlers and transformers.
- `emit` ignores states equal to the current one; states need value equality and new instances.
- `BlocBuilder` with `buildWhen`, `BlocListener` with `listenWhen`, `BlocSelector`, `BlocConsumer`.
- Transformers: concurrent (default), sequential, droppable, restartable; compose with debounce.
- `BlocObserver` for logging and crash reporting; never log sensitive state.
- `hydrated_bloc` for small persisted state only.
- Blocs talk through repositories or listeners, not direct references.
- Test with `blocTest`: build, seed, act, wait, expect, verify.
