---
title: Riverpod 3
summary: Compile-safe providers without BuildContext, Notifier and AsyncNotifier, AsyncValue, families, auto-dispose, overrides, and what changed in Riverpod 3.
level: advanced
tags: [flutter, state-management, riverpod, dependency-injection, async, testing]
checked: 2026-12-23
---

## Overview

The search screen never gets past its grey placeholders, whatever the connection. The server has answered every request:

```text
10:14:02.110  GET /products?category=shoes  200
10:14:02.305  GET /products?category=shoes  200
10:14:02.498  GET /products?category=shoes  200
```

One line in `build` keeps this going:

```dart
final products = ref.watch(productsProvider(ProductFilter(category: 'shoes')));
```

`ProductFilter` is a plain class without its own `==`. Each build creates a filter that is equal to no other, so Riverpod treats it as a new key and starts a new provider in the loading state. When the answer comes, the widget rebuilds with another new filter, and the loop starts again.

**Riverpod** is a reactive caching and dependency injection framework by the author of Provider. It keeps Provider's idea but moves the state out of the widget tree into a **`ProviderContainer`**. Providers are declared as top-level, immutable objects and resolved by identity, not by type. That gives:

- **Compile safety**: if you can reference a provider, it exists. No `ProviderNotFoundException`.
- **No `BuildContext` dependency**: providers read other providers through `ref`.
- **Many providers of the same type**: each provider is its own object.
- **First-class async**: `FutureProvider`, `AsyncNotifier` and `AsyncValue` model loading, data and error.
- **Overrides**: any provider can be replaced in tests, for flavors, or in a subtree.

Riverpod 3 (released 2025, current line through 2026) simplified the API (one `Notifier` type, one `Ref` type), added automatic retry, pauses listeners for widgets that are not visible, and introduced experimental offline persistence and mutations.

## How it works under the hood

### Container, elements and the graph

A provider declaration is only a recipe. The actual state lives in a **`ProviderElement`** inside a `ProviderContainer`. The first time anyone reads a provider, the container creates its element, runs its `build` (or the provider function), and caches the result.

When provider B calls `ref.watch(A)` during its build, the container records an edge A to B. When A's state changes, every dependent is marked dirty. Dependents that are providers rebuild lazily (on next read, or immediately if someone is listening). Dependents that are widgets get `markNeedsBuild`. This is a **dependency graph**, so derived state is recomputed only when its inputs change.

```mermaid
flowchart LR
  A["authRepositoryProvider"] --> B["currentUserProvider"]
  B --> C["ridesProvider family userId"]
  C --> D["RideList widget via ref.watch"]
  B --> E["ProfileHeader widget via ref.watch"]
```

In Flutter, `ProviderScope` creates the root container and exposes it through an `InheritedWidget`. `ConsumerWidget`, `ConsumerStatefulWidget` and `Consumer` give you a **`WidgetRef`**, which is how widgets talk to the container. Nested `ProviderScope`s with overrides create child containers for scoping. A provider that watches an overridden one sees the scoped value only if it lists that provider in its `dependencies`; otherwise it keeps using the root value.

### Rebuild scoping

A widget rebuilds only if it watched a provider whose state changed according to `==` (Riverpod 3 filters every provider type with `==`; override `updateShouldNotify` in a notifier to customise). With `select`, the widget rebuilds only if the selected value changed. `ref.read` never subscribes. Because notifiers expose immutable state, assigning `state = state.copyWith(...)` produces a new value that dependents compare.

### Lifecycle

- **Auto-dispose**: when a provider has no listeners, its state is destroyed (after the current frame). Code-generated providers are auto-dispose by default; manual ones opt in with `.autoDispose`.
- **keepAlive**: `@Riverpod(keepAlive: true)` or calling `ref.keepAlive()` inside the build prevents disposal while nobody listens. `ref.keepAlive()` returns a link you can `close()` later, which allows "keep for 5 minutes" cache policies.
- **`ref.onDispose`**: register cleanup (cancel a timer, close a socket, cancel a `CancelToken`). In Riverpod 3, lifecycle listeners return a function that removes them.
- **Rebuild**: when a watched dependency changes, the provider's previous state is disposed (its `onDispose` callbacks run) and `build` runs again.

## Code examples

### Setup and provider types

```dart
void main() {
  runApp(const ProviderScope(child: App()));
}
```

| Provider | Use it for | Exposes |
| --- | --- | --- |
| `Provider` | Services, repositories, derived synchronous values | `T` |
| `FutureProvider` | Read-only async data (fetch once, refreshable) | `AsyncValue<T>` |
| `StreamProvider` | Read-only stream (auth changes, socket events) | `AsyncValue<T>` |
| `NotifierProvider` | Synchronous state with methods to change it | `T` plus notifier |
| `AsyncNotifierProvider` | Async state with methods (load, then mutate) | `AsyncValue<T>` plus notifier |
| `StreamNotifierProvider` | Stream-backed state with methods | `AsyncValue<T>` plus notifier |

`StateProvider`, `StateNotifierProvider` and Riverpod's `ChangeNotifierProvider` are legacy in Riverpod 3 and live under `package:flutter_riverpod/legacy.dart`. New code uses `Notifier` and `AsyncNotifier`.

### Code generation with @riverpod

The recommended style uses `riverpod_generator`. The generator picks the provider type from the shape of what you write.

```dart
import 'package:riverpod_annotation/riverpod_annotation.dart';

part 'rides_providers.g.dart';

// Function returning a value: a Provider. keepAlive because it is a singleton service.
@Riverpod(keepAlive: true)
RidesApi ridesApi(Ref ref) {
  final dio = ref.watch(dioProvider);
  return RidesApi(dio);
}

// Function returning a Future, with a parameter: a FutureProvider family, auto-dispose.
@riverpod
Future<Ride> rideDetails(Ref ref, String rideId) async {
  final api = ref.watch(ridesApiProvider);
  final cancelToken = CancelToken();
  ref.onDispose(cancelToken.cancel); // leaving the screen cancels the request
  return api.fetchRide(rideId, cancelToken: cancelToken);
}

// Class with an async build: an AsyncNotifierProvider.
@riverpod
class RideHistory extends _$RideHistory {
  @override
  Future<List<Ride>> build() async {
    final api = ref.watch(ridesApiProvider); // watch before the first await
    final user = await ref.watch(currentUserProvider.future);
    return api.history(user.id);
  }

  Future<void> cancelRide(String rideId) async {
    final api = ref.read(ridesApiProvider); // read inside methods, never watch
    final rides = state.value;
    // Optimistic update: remove locally first.
    if (rides != null) {
      state = AsyncData([
        for (final ride in rides)
          if (ride.id != rideId) ride,
      ]);
    }
    try {
      await api.cancel(rideId);
    } catch (_) {
      // Refetch instead of restoring an old snapshot, which could undo a newer change.
      // The provider may be disposed after the await, so check first.
      if (ref.mounted) ref.invalidateSelf();
      rethrow; // the caller tells the user
    }
  }

  Future<void> reload() async {
    ref.invalidateSelf(); // runs build again; don't call build() yourself
    await future; // completes when the new value is ready, throws if it fails
  }
}
```

The same `AsyncNotifier` without codegen:

```dart
final rideHistoryProvider =
    AsyncNotifierProvider.autoDispose<RideHistoryNotifier, List<Ride>>(RideHistoryNotifier.new);

class RideHistoryNotifier extends AsyncNotifier<List<Ride>> {
  @override
  Future<List<Ride>> build() async {
    final api = ref.watch(ridesApiProvider);
    final user = await ref.watch(currentUserProvider.future);
    return api.history(user.id);
  }
}
```

> [!NOTE]
> Riverpod 3 removed `AutoDisposeNotifier`, `FamilyNotifier` and their variants. There is one `Notifier` (and one `AsyncNotifier`) class. For manual families, the argument is passed to the notifier's constructor. Code-generated notifiers still receive parameters in `build`.

```dart
// Manual family in Riverpod 3: argument goes to the constructor.
final counterProvider = NotifierProvider.family<CounterNotifier, int, String>(
  CounterNotifier.new,
);

class CounterNotifier extends Notifier<int> {
  CounterNotifier(this.counterId);
  final String counterId;

  @override
  int build() => 0;

  void increment() => state++;
}
```

### Consuming in widgets: watch, read, listen, select

```dart
class RideDetailsScreen extends ConsumerWidget {
  const RideDetailsScreen({super.key, required this.rideId});
  final String rideId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // listen: side effects (snackbar, navigation), never rebuilds this widget.
    ref.listen(rideDetailsProvider(rideId), (previous, next) {
      // isLoading: false skips the old error that is still shown while a retry loads.
      if (next case AsyncError(:final error, isLoading: false)) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$error')));
      }
    });

    final ride = ref.watch(rideDetailsProvider(rideId));

    // Sealed AsyncValue: exhaustive pattern matching.
    return switch (ride) {
      AsyncData(:final value) => RideCard(ride: value),
      AsyncError(:final error) => ErrorView(
          message: '$error',
          onRetry: () => ref.invalidate(rideDetailsProvider(rideId)),
        ),
      AsyncLoading() => const Center(child: CircularProgressIndicator()),
    };
  }
}

class DriverName extends ConsumerWidget {
  const DriverName({super.key, required this.rideId});
  final String rideId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // select: rebuild only when the driver's name changes.
    final name = ref.watch(
      rideDetailsProvider(rideId).select((ride) => ride.value?.driver.name),
    );
    return Text(name ?? '');
  }
}
```

`AsyncValue.when(data:, error:, loading:)` is still available and skips the loading state during a refresh by default, showing the previous data instead. With pattern matching, a refresh (`invalidate`, `refresh`) stays `AsyncData` with `isLoading: true`, while a reload caused by a changed dependency becomes `AsyncLoading` that still carries the previous `value`; `isLoading`, `isRefreshing` and `isReloading` tell you which case you are in.

> [!NOTE]
> In Riverpod 3, `AsyncValue.value` returns `null` when there is no data (it was `valueOrNull` in 2.x). `requireValue` throws if there is no value. `AsyncLoading` can carry an optional `progress`.

### Invalidate vs refresh

```dart
// invalidate: mark dirty; recompute on next read (or now if listened). Returns void.
ref.invalidate(rideDetailsProvider(rideId));

// refresh: invalidate and immediately read the new value. Useful for pull-to-refresh.
RefreshIndicator(
  onRefresh: () => ref.refresh(rideDetailsProvider(rideId).future),
  child: const RideList(),
);

// invalidate a whole family: every rideDetailsProvider(x) is reset.
ref.invalidate(rideDetailsProvider);
```

### Automatic retry

In Riverpod 3, a provider whose initialization fails is retried with exponential backoff (by default up to 10 times, starting at 200 ms and doubling up to 6.4 s, about 38 s of waiting in total). The default skips `Error`s (bugs such as `StateError`) and `ProviderException`s rethrown from another provider. While a retry is pending the state is `AsyncLoading` with the error attached, so a `switch` shows the spinner, not the error, until the retries end. Stop early for errors that retrying cannot fix. You can customise this globally or per provider. The function returns the delay before the next retry, or `null` to stop.

```dart
ProviderScope(
  retry: (retryCount, error) {
    // Your function replaces the default, so skip bugs (Error) here too.
    if (error is Error || error is UnauthorizedException) return null;
    if (retryCount >= 3) return null;
    return Duration(milliseconds: 300 * (1 << retryCount));
  },
  child: const App(),
);
```

### Overrides for tests and flavors

```dart
// Flavor-specific configuration: declare an abstract provider, override at the root.
@Riverpod(keepAlive: true)
AppConfig appConfig(Ref ref) => throw UnimplementedError('Override in main');

void mainStaging() {
  runApp(
    ProviderScope(
      overrides: [appConfigProvider.overrideWithValue(AppConfig.staging())],
      child: const App(),
    ),
  );
}
```

### Testing with ProviderContainer

```dart
void main() {
  test('cancelRide removes the ride and calls the API', () async {
    final api = MockRidesApi();
    when(() => api.history(any())).thenAnswer((_) async => [rideA, rideB]);
    when(() => api.cancel('a')).thenAnswer((_) async {});

    // Disposed automatically at the end of the test.
    final container = ProviderContainer.test(
      overrides: [
        ridesApiProvider.overrideWithValue(api),
        currentUserProvider.overrideWith((ref) async => testUser),
      ],
    );

    // Keep the auto-dispose provider alive during the test.
    container.listen(rideHistoryProvider, (_, _) {});
    await container.read(rideHistoryProvider.future);

    await container.read(rideHistoryProvider.notifier).cancelRide('a');

    expect(container.read(rideHistoryProvider).value, [rideB]);
    verify(() => api.cancel('a')).called(1);
  });
}
```

In widget tests, wrap the app in `ProviderScope(overrides: [...])`. `overrideWithBuild` lets you replace only a notifier's `build` while keeping its real methods.

### Experimental: offline persistence and mutations

Both are marked **experimental** in Riverpod 3; their APIs may change without a major version bump.

- **Offline persistence**: inside a `Notifier` or `AsyncNotifier` `build`, call `persist(...)` with a storage (for example `JsonSqFliteStorage` from the `riverpod_sqflite` package), a unique key, and encode and decode functions. The state is restored on next launch and `AsyncValue.isFromCache` tells you the value came from storage.
- **Mutations**: a top-level `Mutation<T>()` represents a side effect such as "submit order". You run it with `mutation.run(ref, (tsx) async { ... })`, and widgets watch the mutation to show idle, pending, error or success states without adding flags to the provider's own state.

```dart
import 'package:flutter_riverpod/experimental/mutation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

final submitRatingMutation = Mutation<void>();

class RateDriverButton extends ConsumerWidget {
  const RateDriverButton({super.key, required this.rideId, required this.stars});
  final String rideId;
  final int stars;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // Keyed by ride: without a key every rating button would share one state.
    final submitRating = submitRatingMutation(rideId);
    final mutation = ref.watch(submitRating);
    return FilledButton(
      onPressed: mutation is MutationPending
          ? null
          // run also rethrows; ignore() because MutationError already holds the error.
          : () => submitRating.run(ref, (tsx) async {
                await tsx.get(ridesApiProvider).rate(rideId, stars);
              }).ignore(),
      child: mutation is MutationPending
          ? const SizedBox.square(dimension: 16, child: CircularProgressIndicator())
          : Text(mutation is MutationError ? 'Failed, try again' : 'Submit rating'),
    );
  }
}
```

> [!WARNING]
> Do not build a production offline strategy on an experimental API without a fallback plan. For anything beyond caching a small piece of state, a proper local database with a sync layer (see the offline-first topic) is more predictable.

## Pitfalls and interview traps

> [!TRAP]
> `ref.watch` inside a callback or a notifier method. `watch` is for `build` (of a widget or provider) only. In `onPressed`, in notifier methods, and in `initState`, use `ref.read`. Watching in a method can create subscriptions at the wrong time and rebuild loops.

> [!TRAP]
> Using `ref.read` in `build` to "avoid rebuilds". The widget never sees updates. If you want fewer rebuilds, use `select`, not `read`.

> [!TRAP]
> Auto-dispose surprise: a code-generated provider is auto-dispose. If you read it once from a notifier method with `ref.read` and nobody listens, it may be created and disposed immediately, losing its state and cancelling work. Either keep a listener, use `keepAlive`, or `ref.watch` it from a provider that is alive.

> [!TRAP]
> Family parameters must have stable equality. `userProvider(UserFilter(...))` with a class that does not override `==` creates a new provider instance on every rebuild, so the request fires again each time and the screen can stay in loading. Use primitives, records, or classes with value equality (freezed).

- Calling `state = ...` after an `await` when the provider was disposed throws in Riverpod 3. Check `ref.mounted` after async gaps.
- Errors thrown in providers are wrapped in `ProviderException` when you catch them from `read`; inspect `e.exception`. `AsyncValue.error`, awaiting `provider.future` and observers still give the original error.
- Overusing global keep-alive providers recreates the "everything is a singleton" problem. Default to auto-dispose and keep alive deliberately.

## Interview questions

### Q1. Why does Riverpod exist if Provider works?

Riverpod fixes Provider's structural limits. Provider resolves by type at runtime through `BuildContext`, so missing providers fail at runtime, two providers of the same type collide, and non-widget code cannot read providers. Riverpod declares providers as global constants resolved by identity in a `ProviderContainer`: references are checked at compile time, any number of providers can share a type, and providers read each other through `ref` without a context. It also adds first-class async state (`AsyncValue`), families, auto-dispose, and an override system that makes testing and flavors simple.

### Q2. Providers are global variables. Isn't that global state?

The declaration is global; the state is not. A provider is an immutable recipe. State lives in a `ProviderContainer`, and each container has its own copy. Tests create a fresh container per test, and a nested `ProviderScope` can override providers for a subtree (providers built on top of them must declare `dependencies`). That is closer to a DI container with typed keys than to a global singleton.

### Q3. Explain ref.watch, ref.read and ref.listen.

- `ref.watch(p)` returns the value and subscribes: if `p` changes, the widget or provider that called it rebuilds. Use in `build`.
- `ref.read(p)` returns the current value without subscribing. Use in callbacks and notifier methods.
- `ref.listen(p, (prev, next) {...})` subscribes for side effects without rebuilding: show a snackbar, navigate, log. In widgets call it in `build`; in providers, in `build` too. It returns a subscription that can be paused and closed.

`select` narrows any of these to a slice compared with `==`.

### Q4. What is AsyncValue and why is it better than a status enum plus nullable fields?

`AsyncValue<T>` is a sealed type with three cases: `AsyncData`, `AsyncError` and `AsyncLoading`. It also carries the previous value during refresh, so you can show stale data with a spinner instead of blanking the screen. Because it is sealed, a `switch` without a `_` wildcard is exhaustive, so a new screen cannot forget the error state. A manual enum with nullable `data` and `error` fields allows invalid combinations (loading with an error and no data) and forces null checks everywhere. `AsyncValue.guard` turns a `Future` into `AsyncData` or `AsyncError` without try/catch boilerplate.

### Q5. What is a family and what are its pitfalls?

A family turns a provider into a function of a parameter: `rideDetailsProvider('r1')` and `rideDetailsProvider('r2')` are separate cached instances. With codegen, just add parameters to the function or to `build`. Pitfalls: the parameter must have value equality and be immutable, otherwise each build creates a new instance; families should usually be auto-dispose, otherwise every parameter ever used stays in memory; and invalidating "all rides" requires invalidating the family itself, not one instance.

### Q6. Explain auto-dispose and keepAlive. How would you implement a five-minute cache?

An auto-dispose provider destroys its state when it has no listeners. That is right for screen-scoped data: leaving the screen cancels requests and frees memory. `keepAlive` (annotation flag or `ref.keepAlive()`) keeps it. For a time-based cache, call `ref.keepAlive()` after a successful fetch and start a timer that closes the link:

```dart
@riverpod
Future<List<Promo>> promos(Ref ref) async {
  final promos = await ref.watch(promoApiProvider).fetch();
  if (!ref.mounted) return promos; // left during the fetch: ref can't be used any more
  final link = ref.keepAlive(); // keep after success only, so errors are retried
  final timer = Timer(const Duration(minutes: 5), link.close);
  ref.onDispose(timer.cancel);
  return promos;
}
```

Five minutes after the fetch the link closes. If nobody is listening, the state is dropped then; otherwise when the last listener leaves. The next read fetches again.

### Q7. What is the difference between ref.invalidate and ref.refresh?

`invalidate` marks a provider dirty. If something listens, it rebuilds right away; otherwise on next read. It returns nothing. `refresh` invalidates and immediately reads, returning the new value, so `ref.refresh(p.future)` is a natural `onRefresh` for `RefreshIndicator`. Invalidate from mutation code ("the list is stale now"), refresh where you need the new value.

### Q8. How do you use Riverpod for dependency injection?

Declare services and repositories as `keepAlive` providers that build their dependencies with `ref.watch`: `dioProvider`, then `ridesApiProvider`, then `ridesRepositoryProvider`. Business logic depends on the repository provider, never constructs dependencies itself. Swapping implementations is an override at the root (flavors, feature flags) or in a test container. Because dependencies are watched, changing the base URL or the auth token in `dioProvider` rebuilds the chain automatically. This replaces get_it in most apps, with the advantage that the graph is reactive and scoped.

### Q9. What changed in Riverpod 3?

The main changes:

- **Unified API**: one `Notifier`, one `AsyncNotifier`; the auto-dispose and family variants are gone. Manual family arguments go to the constructor.
- **Unified `Ref`**: no generic parameter and no provider-specific ref types; generated providers take `Ref ref`.
- **Automatic retry** with exponential backoff for failing providers, configurable globally or per provider.
- **Paused listeners**: widgets that are not visible (based on `TickerMode`) pause their subscriptions, so off-screen routes stop rebuilding; `ref.listen` subscriptions can be paused and resumed manually.
- **`==` filtering** for all providers, and `ref.mounted` to guard work after `await`.
- **Sealed `AsyncValue`**; `valueOrNull` renamed to `value`.
- **Legacy providers** (`StateProvider`, `StateNotifierProvider`, `ChangeNotifierProvider`) moved to `legacy.dart`.
- **Testing**: `ProviderContainer.test()`, `overrideWithBuild`.
- **Experimental** offline persistence and mutations.

### Q10. How are rebuilds scoped in Riverpod, and how do you debug excessive rebuilds?

A widget rebuilds only when a provider it watched produces a value that is not `==` to the previous one. Granularity comes from three tools: split state into several providers, derive slices with small providers that watch a bigger one (Riverpod caches derived values and only notifies when the derived value changes), and use `select` in widgets. To debug, add a `ProviderObserver` that logs updates, check whether state classes implement value equality (a missing `==` means every `copyWith` notifies), and look for families created with unstable parameters. The DevTools rebuild counter confirms which widgets rebuild.

### Q11. Where does business logic go in a Riverpod app?

In notifiers for UI-facing state and in repositories or use-case classes for domain logic. Widgets call notifier methods and render state. Notifiers orchestrate: call repositories, update `state`, handle optimistic updates. Repositories own data sources and caching. I avoid putting HTTP calls directly in widgets or in plain `Provider` functions that become hard to test, and I keep notifiers free of Flutter imports so they run in pure Dart tests.

### Q12. How do you test a Riverpod notifier and a Riverpod widget?

For logic, use `ProviderContainer.test(overrides: [...])`, override repositories with fakes or mocks, keep auto-dispose providers alive with `container.listen`, await `provider.future`, call notifier methods through `container.read(p.notifier)`, and assert on `container.read(p)`. For widgets, pump the widget inside `ProviderScope(overrides: [...])`. To test loading and error UI, override the provider with a future that never completes or that throws, and pass `retry: (_, _) => null` to the scope or container, otherwise automatic retry keeps the state in loading. Because providers are declarations, there is no global state to reset between tests.

> [!SENIOR]
> At scale, the risk with Riverpod is not the library, it is an unstructured graph: hundreds of providers in random files, widgets watching repositories directly, and keep-alive everywhere. I enforce a few conventions: providers live next to the feature that owns them; widgets only watch notifiers or derived view-state providers, never repositories; repositories are keep-alive, screen state is auto-dispose; and `riverpod_lint` runs in CI. Those rules make the graph readable and code review fast.

### Q13. How do Riverpod and BLoC compare for a large team?

BLoC enforces a single pattern (events in, states out) and an explicit event log, which helps large teams with mixed experience and makes behaviour easy to audit. Riverpod is more flexible and less ceremonious, with built-in DI, caching, families and async handling, but needs conventions to stay consistent. Both test well. I would pick BLoC when auditability and strict structure matter most, and Riverpod when the app has a lot of derived and cached server state and the team can agree on conventions. Mixing them is possible: Riverpod for DI and server state, BLoC for complex flows.

## Recap

- Providers are global recipes; state lives in a `ProviderContainer` created by `ProviderScope`.
- No `BuildContext`, compile-safe references, many providers per type.
- `watch` in build, `read` in callbacks, `listen` for side effects, `select` for slices.
- `AsyncValue` is sealed; switch on `AsyncData`, `AsyncError`, loading; `value` is nullable in v3.
- Families need stable, value-equal parameters and usually auto-dispose.
- Auto-dispose by default with codegen; `keepAlive` deliberately; `ref.onDispose` for cleanup; check `ref.mounted` after `await`.
- Riverpod 3: one Notifier type, unified `Ref`, automatic retry, paused listeners off screen, `==` filtering.
- Offline persistence and mutations are experimental.
- Test with `ProviderContainer.test` and overrides.
