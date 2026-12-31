---
title: Testing Strategy & Unit Tests
summary: The Flutter test pyramid, testing async code, mocks vs fakes, testing Bloc and Riverpod, coverage and TDD in practice.
level: core
tags: [flutter, testing, unit-tests, mocktail, bloc-test, riverpod, coverage, tdd]
checked: 2026-12-23
---

## Overview

CI reports 300 passing tests, and the booking screen is blank. A customer picks 10:30, someone else takes that slot first, and the list of times disappears with no message. The new state for this case, `SlotTaken`, has its own unit test: the Cubit emits it exactly when it should. The screen does this with it:

```dart
return switch (state) {
  BookingLoading() => const CircularProgressIndicator(),
  BookingReady(:final slots) => SlotList(slots: slots),
  _ => const SizedBox.shrink(),
};
```

`BookingState` is sealed, so without the last case the compiler would have refused to build. No test ever put the state and the screen together, although a widget test for that takes a few lines. What belongs in which layer?

Flutter gives you three test levels out of the box, all with the same `package:flutter_test` vocabulary: **unit tests** for pure Dart logic, **widget tests** for UI in a headless test environment, and **integration tests** on real devices. Golden tests add pixel comparison on top of widget tests.

Senior interviews start from that question. Then they ask how you make async and time-dependent code deterministic, when a mock is the wrong tool, and what a coverage number means. This page covers strategy and unit testing; widget, golden and end-to-end tests have their own pages.

## How it works under the hood

### The pyramid for Flutter

```mermaid
flowchart TD
  E["E2E and integration tests: few, slow, real devices"] --> G["Golden tests: key screens and components"]
  G --> W["Widget tests: many, fast, headless"]
  W --> U["Unit tests: most, fastest, pure Dart"]
```

Flutter shifts the classic pyramid slightly. Widget tests run in the same Dart VM as unit tests, without a device or emulator, and usually take tens of milliseconds each. So the sweet spot is wider than on native platforms, where UI tests need an emulator. A realistic split for a mature app, by test count:

| Layer | Share | What belongs there |
| --- | --- | --- |
| Unit | 50 to 60% | Domain logic, mappers, validators, repositories with fake data sources, Bloc/Notifier/ViewModel state transitions |
| Widget | 30 to 40% | Screens and components: rendering per state, interactions, navigation triggers, error and empty states |
| Golden | 5 to 10% | Design system components and a few key screens, in light/dark and large text |
| Integration/E2E | 1 to 5% | Critical journeys only: login, booking, payment, with real platform plugins |

The ratio is a guide, not a target. The real rule: test each behaviour at the **lowest layer that can catch the bug**, and use higher layers only for what lower ones cannot see (layout, platform plugins, real navigation, real network contracts).

### How `flutter test` runs

`flutter test` compiles each test file and runs it in the Dart VM on the host machine. Unit tests use `package:test` semantics. Widget tests add a `TestWidgetsFlutterBinding` on top of a headless build of the engine: no GPU, no real vsync, a fixed default surface size, and a **fake clock** controlled by `pump`. Each test file runs in its own `flutter_tester` process, several at a time; tests inside one file run sequentially.

### Test doubles

| Double | What it is | Use when |
| --- | --- | --- |
| **Stub** | Returns canned answers, no logic | You only need an input for the unit under test |
| **Fake** | A working lightweight implementation (in-memory repository, fake clock) | The collaborator has behaviour you want to reuse across many tests |
| **Mock** | Records calls and lets you verify them; answers are configured per test | The interaction itself is the behaviour (analytics was sent, payment was called once) |
| **Spy** | Wraps a real object and records calls | Rare in Dart; usually a fake that records calls is clearer |

Overusing mocks couples tests to implementation details: rename a private call path and twenty tests break although behaviour did not change. Prefer fakes for data sources and repositories, mocks for side-effect boundaries.

## Code examples

### Structure: group, setUp, tearDown

```dart
import 'package:test/test.dart';

import 'package:rides/pricing/fare_calculator.dart';

void main() {
  group(FareCalculator, () {
    late FareCalculator calculator;

    setUp(() {
      // Fresh instance per test: no shared mutable state between tests.
      calculator = FareCalculator(baseFareMinor: 250, perKmMinor: 120, minimumFareMinor: 500);
    });

    test('applies the minimum fare for very short trips', () {
      expect(calculator.fareFor(distanceKm: 0.5), 500);
    });

    test('adds a surge multiplier on top of the distance fare', () {
      expect(calculator.fareFor(distanceKm: 10, surge: 1.5), (250 + 1200) * 1.5);
    });

    test('rejects negative distances', () {
      expect(() => calculator.fareFor(distanceKm: -1), throwsA(isA<ArgumentError>()));
    });
  });
}
```

### Testing Futures and Streams

```dart
import 'dart:async';

import 'package:test/test.dart';

void main() {
  test('completes with the parsed trip', () async {
    final repo = InMemoryTripRepository(seed: [tripFixture]);
    // `completion` and `throwsA` also work with Futures via expectLater.
    await expectLater(repo.byId(tripFixture.id), completion(tripFixture));
  });

  test('emits status changes in order then closes', () {
    final controller = StreamController<TripStatus>();
    final tracker = TripTracker(controller.stream);

    // Register the expectation BEFORE emitting, then return it.
    final expectation = expectLater(
      tracker.statuses,
      emitsInOrder([TripStatus.driverAssigned, TripStatus.arrived, TripStatus.completed, emitsDone]),
    );

    controller
      ..add(TripStatus.driverAssigned)
      ..add(TripStatus.arrived)
      ..add(TripStatus.completed)
      ..close();

    return expectation;
  });
}
```

`InMemoryTripRepository`, `TripTracker`, `TripStatus` and `tripFixture` stand for your own types.

### Controlling time with fake_async

Debounce, retry back-off, timeouts and polling all depend on time. Real waits make tests slow and flaky. `package:fake_async` replaces timers and microtasks with a virtual clock:

```dart
import 'package:fake_async/fake_async.dart';
import 'package:test/test.dart';

import 'package:rides/search/debouncer.dart';

void main() {
  test('only fires once after the user stops typing for 300 ms', () {
    fakeAsync((async) {
      final calls = <String>[];
      final debouncer = Debouncer(const Duration(milliseconds: 300));

      debouncer.run(() => calls.add('a'));
      async.elapse(const Duration(milliseconds: 100));
      debouncer.run(() => calls.add('ab'));
      async.elapse(const Duration(milliseconds: 299));
      expect(calls, isEmpty); // Not yet

      async.elapse(const Duration(milliseconds: 1));
      expect(calls, ['ab']); // Exactly once, with the latest value
    });
  });
}
```

Code under test must use `Timer`, `Future.delayed` or `Stream.periodic` (which fake_async intercepts), or an injected `Clock`. Calls to `DateTime.now()` are not faked unless you inject a clock, for example with `package:clock`.

### Mocking with mocktail

```dart
import 'package:mocktail/mocktail.dart';
import 'package:test/test.dart';

class MockPaymentApi extends Mock implements PaymentApi {}
class MockAnalytics extends Mock implements Analytics {}

// Needed because any() is used for a custom type below.
class FakeChargeRequest extends Fake implements ChargeRequest {}

void main() {
  late MockPaymentApi api;
  late MockAnalytics analytics;
  late CheckoutService service;

  setUpAll(() {
    registerFallbackValue(FakeChargeRequest());
  });

  setUp(() {
    api = MockPaymentApi();
    analytics = MockAnalytics();
    service = CheckoutService(api: api, analytics: analytics);
  });

  test('charges once and reports success', () async {
    when(() => api.charge(any())).thenAnswer((_) async => const ChargeResponse(id: 'ch_1'));

    final result = await service.pay(amountMinor: 1299);

    expect(result, const CheckoutResult.success('ch_1'));
    // The interaction is the behaviour here, so verify it.
    verify(() => api.charge(any(that: isA<ChargeRequest>()))).called(1);
    verify(() => analytics.track('checkout_success', any())).called(1);
  });

  test('maps a declined card to a domain failure and never retries', () async {
    when(() => api.charge(any())).thenThrow(const CardDeclinedException());

    final result = await service.pay(amountMinor: 1299);

    expect(result, const CheckoutResult.declined());
    verify(() => api.charge(any())).called(1);
  });
}
```

**mocktail** needs no code generation: stubs are closures. **mockito** generates mock classes with `@GenerateNiceMocks([MockSpec<PaymentApi>()])` and `build_runner`, gives slightly stronger static typing, and uses `when(api.charge(any))` without closures. Both are fine; mocktail is more common in new projects because it avoids a build step.

### Testing a Cubit with bloc_test

```dart
import 'package:bloc_test/bloc_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:test/test.dart';

class MockTripRepository extends Mock implements TripRepository {}

void main() {
  late MockTripRepository repo;

  setUp(() => repo = MockTripRepository());

  blocTest<TripCubit, TripState>(
    'emits loading then loaded when the trip is fetched',
    setUp: () => when(() => repo.byId('t1')).thenAnswer((_) async => tripFixture),
    build: () => TripCubit(repo),
    act: (cubit) => cubit.load('t1'),
    expect: () => [
      const TripState.loading(),
      TripState.loaded(tripFixture),
    ],
    verify: (_) => verify(() => repo.byId('t1')).called(1),
  );

  blocTest<TripCubit, TripState>(
    'emits failure when the repository throws',
    setUp: () => when(() => repo.byId(any())).thenThrow(const NetworkException()),
    build: () => TripCubit(repo),
    act: (cubit) => cubit.load('t1'),
    expect: () => [const TripState.loading(), isA<TripFailure>()],
  );
}
```

`seed` sets an initial state, `wait` handles debounced events, and `errors` asserts on errors added with `addError`.

### Testing Riverpod with ProviderContainer overrides

```dart
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:test/test.dart';

void main() {
  test('trip notifier loads the trip from the repository', () async {
    // ProviderContainer.test disposes the container automatically after the test.
    final container = ProviderContainer.test(
      overrides: [
        // Replace the real repository with an in-memory fake.
        tripRepositoryProvider.overrideWith((ref) => InMemoryTripRepository(seed: [tripFixture])),
      ],
    );

    // Keep an auto-dispose provider alive and record emissions.
    final states = <AsyncValue<Trip>>[];
    container.listen(tripProvider('t1'), (_, next) => states.add(next), fireImmediately: true);

    final trip = await container.read(tripProvider('t1').future);

    expect(trip, tripFixture);
    expect(states.first, isA<AsyncLoading<Trip>>());
    expect(states.last, AsyncData(tripFixture));
  });
}
```

### Coverage

```bash
# Produces coverage/lcov.info (only for files that some test imports)
flutter test --coverage

# Remove generated code before measuring
lcov --remove coverage/lcov.info '**/*.g.dart' '**/*.freezed.dart' -o coverage/lcov.info

# HTML report for local review
genhtml coverage/lcov.info -o coverage/html
```

## Pitfalls and interview traps

> [!TRAP]
> "We have 90% coverage, so we are well tested." Coverage only proves lines were executed, not that results were asserted. A test that calls a function and checks nothing raises coverage. Use coverage to find untested areas, gate on it not dropping, and judge quality by whether tests fail when behaviour breaks.

> [!TRAP]
> Set up `expectLater` before events are emitted, and await or return it. A broadcast stream drops events that nobody listens to, so a late `expect(stream, emits(1))` waits until the test times out (a single-subscription stream buffers them). Plain `test` waits for an un-awaited async matcher, but the lines after it run too early; in `testWidgets`, an un-awaited one can hang, because time only moves when you pump.

> [!WARNING]
> Shared mutable state between tests (a top-level singleton, a static cache, a `late` variable initialised in `setUpAll` and mutated) makes tests order-dependent. Create fresh objects in `setUp`, and reset singletons in `tearDown` if you cannot remove them.

> [!TRAP]
> Mocking what you do not own. Mocking `http.Client` or `Dio` in fifty tests ties every test to the HTTP library's API. Wrap the library in your own `ApiClient` interface, mock or fake that, and test the thin wrapper once against a local test server or recorded responses.

> [!WARNING]
> Real delays in tests (`await Future.delayed(Duration(seconds: 2))`) slow the suite and still flake on a busy CI machine. Use fake_async in unit tests and `tester.pump(duration)` in widget tests.

## Interview questions

### Q1. Describe your testing pyramid for a Flutter app.

Most tests are **unit tests** on pure Dart: domain rules, mappers, validators, repositories with fake sources, and state holders like Blocs, Notifiers or ViewModels. Next come many **widget tests**, which in Flutter are cheap because they run headless in the VM; they cover every screen state, interactions and navigation triggers. A small set of **golden tests** protects the design system and key screens across themes and text scales. At the top, a handful of **integration tests** run critical journeys on real devices with real plugins. Roughly 55% unit, 35% widget, under 10% golden and a few percent E2E, but the real rule is to test each behaviour at the lowest layer that can catch the bug.

### Q2. What is the difference between a mock, a stub and a fake?

A **stub** returns canned values and has no behaviour. A **fake** is a working, simplified implementation, like an in-memory repository or a fake clock. A **mock** records interactions so you can verify them, with answers configured per test. I default to fakes for data sources because they make tests read like scenarios and survive refactors. I use mocks when the interaction is the observable behaviour: an analytics event was sent once, a payment was not retried. Too many mocks lead to tests that mirror the implementation and break on every refactor.

### Q3. How do you test code that uses timers, debounce or retries?

I control time instead of waiting for it. In unit tests I wrap the test body in `fakeAsync` and move the clock with `async.elapse`, which fires timers and flushes microtasks deterministically; a 30-second back-off test runs in milliseconds. If code reads `DateTime.now()`, I inject a `Clock` (for example from `package:clock`) and use a fixed clock in tests. In widget tests the binding already uses a fake clock, so `tester.pump(const Duration(milliseconds: 300))` advances it. The design lesson is that time is a dependency, so it should be injectable like any other.

### Q4. How do you test streams?

With `expectLater` and stream matchers: `emits`, `emitsInOrder`, `emitsThrough`, `emitsError`, `emitsDone`, `neverEmits`. I set up the expectation before the events happen and return or await it. For broadcast streams I make sure the listener is attached before events are added. For state holders built on streams, like Blocs, I prefer `bloc_test`, which subscribes, runs `act`, collects emissions and compares them to `expect`. For Riverpod, I use `container.listen` to record emissions in a list and assert on the list.

### Q5. mocktail or mockito?

Both work. **mocktail** uses closures for stubbing and verification (`when(() => api.call(any()))`), needs no code generation, and works well with null safety; for custom types used with `any()` you call `registerFallbackValue` once. **mockito** generates mock classes with `build_runner` from `@GenerateNiceMocks`, which adds a build step but gives generated, strongly typed mocks and works with `when(api.call(any))` directly. In a codebase already running `build_runner` heavily, mockito adds little cost. In most new projects I pick mocktail for simplicity. The bigger decision is how much to mock at all.

### Q6. How does dependency injection make code testable?

Testability comes from being able to replace collaborators. If a class creates its own `http.Client`, reads `DateTime.now()` and calls a static analytics singleton, a test cannot control any of them. If those come through the constructor (or a provider, or a service locator scope), a test passes fakes. In Flutter that means constructor injection for plain classes, and overrides at the composition root: `ProviderScope(overrides: [...])` or `ProviderContainer.test(overrides: [...])` in Riverpod, `RepositoryProvider` or `BlocProvider` with test instances in Bloc. A rule I use: anything that touches I/O, time, randomness or platform channels must be injectable.

### Q7. How do you test a Bloc or Cubit?

With `bloc_test`. `blocTest` takes `build` to create the bloc with mocked or fake dependencies, optional `seed` for an initial state, `act` to add events or call methods, `wait` for debounced events, and `expect` with the exact list of states emitted. `verify` checks interactions after. Because Blocs are plain Dart, these are fast unit tests. For event transformers like `droppable` or `restartable` from `bloc_concurrency`, I add tests that fire events rapidly and assert which ones produced states. Widget tests then only need to check that each state renders correctly, using a mocked bloc with `whenListen`.

### Q8. How do you test Riverpod providers?

I create a `ProviderContainer` with overrides, in Riverpod 3 usually `ProviderContainer.test(overrides: [...])`, which is disposed automatically after the test. I override the lowest-level dependencies (repositories, API clients) with fakes rather than overriding the provider under test. Then I read the provider, call methods on its notifier through `container.read(provider.notifier)`, and await `provider.future` for async providers. For auto-dispose providers I call `container.listen` to keep them alive and record emissions. In widget tests, the same overrides go into a `ProviderScope` wrapping the widget. Riverpod 3's automatic retry can matter here: a provider that throws may retry, so I configure retry behaviour in tests when asserting error states.

### Q9. What does code coverage tell you, and what target would you set?

Coverage tells you which lines ran during tests. It says nothing about whether outcomes were asserted, or whether edge cases were covered. I also know that `flutter test --coverage` leaves out files no test imports, so a fully untested file does not lower the number unless a script or an import-all test adds it. I use coverage in two ways: to spot untested code, and as a **ratchet** in CI that fails if coverage drops on changed files. I avoid a single global target like 80%, because teams then write assertion-free tests to hit it. Better targets are per layer: domain and state logic near full coverage, UI covered by widget tests per state, generated code excluded. I also look at mutation-style thinking in reviews: "if I flip this condition, does a test fail?"

### Q10. Do you practise TDD? How does it work in Flutter?

For logic with clear rules, yes: pricing, validation, state machines, parsing, retry policies. I write a failing test for the next rule, make it pass with the simplest code, then refactor. It produces small, injectable units and documents edge cases. For UI layout I do not test-drive pixels; I build the widget, then add widget tests for behaviour and states, and goldens once the design is stable. For bugs, I always start with a failing test that reproduces the bug, which prevents regressions and proves the fix. Pragmatism matters: TDD is a tool for design and confidence, not a ritual.

### Q11. Your test suite takes 25 minutes and is flaky. What do you do?

Measure first: time per file, slowest tests, flake rate per test from CI history. Then: quarantine flaky tests into a separate non-blocking job with owners and a fix deadline, so the main signal becomes trustworthy again. Remove real delays and network calls, replacing them with fake clocks and fakes. Move tests down the pyramid where possible: an integration test that checks a validation message can be a widget test. Shard the remaining suite across CI machines and run only affected packages on pull requests in a monorepo, with the full suite on main or nightly. And watch for shared state, a common cause of flakes that appear only when the tests in a file run in a different order; `--test-randomize-ordering-seed=random` exposes them.

> [!SENIOR]
> The senior view of testing is about feedback loops and trust. A suite is only valuable if engineers believe a red build means a real problem and a green build means they can ship. Budget the pull request pipeline (for example, under 10 minutes), measure flake rate as a team metric, assign owners to slow and flaky tests, and design code for testability from the start: injected I/O, time and platform dependencies, thin widgets over testable state holders. Coverage is a trend to watch, not a target to game.

### Q12. What do you not unit test?

Generated code (JSON serialisers, freezed classes) unless I customised it; framework behaviour (that `setState` rebuilds); trivial getters and pass-through methods; and third-party libraries themselves. I also avoid unit testing private methods directly; they are covered through the public API, and needing to test them separately usually means a class wants to be split. Layout and visual details go to widget and golden tests, and platform plugin behaviour goes to integration tests or the plugin's own native tests.

## Problem solving

### Problem 1: Make this class testable

```dart
class SessionManager {
  Future<bool> isSessionValid() async {
    final prefs = await SharedPreferences.getInstance();
    final expiry = prefs.getInt('expiry') ?? 0;
    return DateTime.now().millisecondsSinceEpoch < expiry;
  }
}
```

Refactor it so you can test "valid one second before expiry, invalid at expiry" without real storage or real time.

#### Solution

Inject storage and the clock, and depend on small interfaces:

```dart
abstract interface class KeyValueStore {
  Future<int?> readInt(String key);
}

typedef Now = DateTime Function();

class SessionManager {
  SessionManager({required KeyValueStore store, Now? now})
      : _store = store,
        _now = now ?? DateTime.now;

  final KeyValueStore _store;
  final Now _now;

  Future<bool> isSessionValid() async {
    final expiry = await _store.readInt('expiry') ?? 0;
    return _now().millisecondsSinceEpoch < expiry;
  }
}

class InMemoryStore implements KeyValueStore {
  InMemoryStore(this._values);
  final Map<String, int> _values;

  @override
  Future<int?> readInt(String key) async => _values[key];
}
```

```dart
import 'package:test/test.dart';

void main() {
  final expiry = DateTime.utc(2026, 12, 19, 12);
  final store = InMemoryStore({'expiry': expiry.millisecondsSinceEpoch});

  test('valid one second before expiry', () async {
    final manager = SessionManager(store: store, now: () => expiry.subtract(const Duration(seconds: 1)));
    expect(await manager.isSessionValid(), isTrue);
  });

  test('invalid exactly at expiry', () async {
    final manager = SessionManager(store: store, now: () => expiry);
    expect(await manager.isSessionValid(), isFalse);
  });
}
```

The production implementation of `KeyValueStore` wraps `SharedPreferences` and is tested once, separately.

## Recap

- Test each behaviour at the lowest layer that can catch the bug; Flutter widget tests are cheap, so use many.
- Realistic split: roughly half unit, a third widget, a few goldens, very few E2E journeys.
- Prefer fakes for data, mocks for side-effect interactions; avoid mocking libraries you do not own.
- Control time with fake_async, `tester.pump(duration)` and an injected clock; never sleep in tests.
- Set up `expectLater` stream expectations before emitting and await them.
- mocktail: closures, no codegen, `registerFallbackValue` for custom `any()`; mockito: generated mocks.
- `bloc_test` for Blocs; `ProviderContainer.test` with overrides for Riverpod.
- Coverage is a ratchet and a map of gaps, not a quality score.
- Inject anything that touches I/O, time, randomness or platform channels.
