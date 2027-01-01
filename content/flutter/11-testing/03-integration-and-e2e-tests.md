---
title: Integration & End-to-End Tests
summary: integration_test and Patrol on real devices, device farms, flakiness, test data control, performance tracing, API contract tests and running E2E at team scale.
level: advanced
tags: [flutter, testing, integration-test, e2e, patrol, firebase-test-lab, ci, flaky-tests]
checked: 2026-12-23
---

## Overview

**Integration tests** run your real app, or a large slice of it, on a real device or emulator, with the real engine, real plugins and real platform behaviour. **End-to-end (E2E) tests** go further and talk to real or staging backends, so a whole user journey is verified: sign in, book a ride, pay, rate.

They are the most realistic and the most expensive tests you have: slow to run, slow to debug, and the main source of flakiness in most pipelines. That is exactly why interviewers ask about them. A senior engineer should explain which journeys deserve E2E coverage, how to control data and environment, how to handle native dialogs, how to run hundreds of device tests within a CI time budget, and how to stop flaky tests from destroying trust in the suite.

## How it works under the hood

### integration_test

The `integration_test` package (part of the Flutter SDK) reuses the `flutter_test` API, so tests look like widget tests, but they run inside the real app process on a device:

- `IntegrationTestWidgetsFlutterBinding.ensureInitialized()` replaces the test binding with one that drives the real engine: real rendering, real plugins, real clock. By default it still draws only the frames the test pumps; `framePolicy` changes that.
- Tests live in `integration_test/` and are run with `flutter test integration_test -d <device>`, which builds the app, installs it, runs the tests and streams results back.
- On Android the tests can also be packaged as an instrumentation test (a `MainActivityTest` using `FlutterTestRunner`), and on iOS as an XCTest bundle, which is how they run on device farms like Firebase Test Lab.
- `flutter drive` with a driver script is still used when you need host-side reporting, for example writing performance timelines to files.

What `integration_test` cannot do on its own is interact with anything outside Flutter's rendering: system permission dialogs, notifications, the home screen, Wi-Fi settings, a native login web view, or an add-to-app native screen.

### Patrol

**Patrol** (by LeanCode) extends Flutter's testing with two things:

1. **Native automation**: through the platform's own UI test frameworks (UI Automator on Android, XCUITest on iOS) it can grant permissions, tap notifications, press home and back, open the notification shade, and interact with native views. Since Patrol 4 these calls live under `$.platform` (for example `$.platform.mobile`), replacing the older `$.native` naming, and Patrol 4 also added web support.
2. **Test bundling and isolation**: all Patrol tests are compiled into one app, and each test is exposed to the native test runner as a separate test case. That gives per-test isolation (the app can be restarted between tests), standard JUnit and XCTest reports, and compatibility with device farms and sharding.

It also adds concise finders: `$(#loginButton)` finds by key, `$('Sign in')` by text, `$(TripCard).$('Pay')` chains.

### Where the layers sit

```mermaid
flowchart TD
  A["Unit and widget tests: VM, fake clock, fakes"] --> B["Integration tests on device: real engine and plugins, fake or local backend"]
  B --> C["E2E tests: real app, staging backend, seeded data"]
  B --> D["Patrol: same as integration plus native UI automation"]
  C --> E["Device farm: Firebase Test Lab or similar, sharded matrix"]
  D --> E
```

A useful distinction in a design discussion:

| Test | Backend | Purpose |
| --- | --- | --- |
| Integration (hermetic) | In-app fake server or recorded responses | App behaviour on real devices, deterministic, can block pull requests |
| E2E (staging) | Real staging services with seeded accounts | Whole system works together; runs nightly or pre-release |
| Contract tests | None on device; run in CI on both client and server | Client and API agree on schema and semantics without a full E2E run |

## Code examples

### A basic integration test

```dart
// integration_test/booking_flow_test.dart
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';

import 'package:rides/main_test_harness.dart' as harness;

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('rider books a ride from home to office', (tester) async {
    // Start the real app wired to a local fake backend with seeded data.
    await harness.launch(scenario: harness.Scenario.riderWithSavedPlaces);
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const ValueKey('saved-place-office')));
    await tester.pumpAndSettle();

    expect(find.byKey(const ValueKey('fare-estimate')), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('confirm-ride')));
    // Real clock: wait for an explicit condition instead of a fixed sleep.
    await tester.pumpUntilFound(find.text('Looking for a driver'));

    expect(find.text('Looking for a driver'), findsOneWidget);
  });
}

extension on WidgetTester {
  /// Polls with real frames until the finder matches or the timeout elapses.
  Future<void> pumpUntilFound(Finder finder, {Duration timeout = const Duration(seconds: 10)}) async {
    final end = DateTime.now().add(timeout);
    while (DateTime.now().isBefore(end)) {
      await pump(const Duration(milliseconds: 100));
      if (finder.evaluate().isNotEmpty) return;
    }
    throw TestFailure('Timed out waiting for $finder');
  }
}
```

`harness.launch` and `Scenario` stand for a test entrypoint that builds the app with injected test configuration. Keeping a dedicated test entrypoint is the single most useful pattern for reliable device tests.

### A test entrypoint that controls the environment

```dart
// lib/main_test_harness.dart (excluded from release builds by not being a build target)
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

enum Scenario { riderWithSavedPlaces, riderWithLongHistory, newRider, paymentDeclined }

Future<void> launch({required Scenario scenario}) async {
  // In-process fake server; wait until it is listening before reading its URL.
  final fakeBackend = await FakeRidesBackend.start(scenario);
  runApp(
    ProviderScope(
      overrides: [
        apiBaseUrlProvider.overrideWithValue(fakeBackend.baseUrl),
        clockProvider.overrideWithValue(FixedClock(DateTime.utc(2026, 12, 19, 9))),
        featureFlagsProvider.overrideWithValue(FeatureFlags.allDefaults()),
        analyticsProvider.overrideWithValue(NoopAnalytics()),
      ],
      child: const RidesApp(),
    ),
  );
}
```

### Patrol: permissions and notifications

```dart
// patrol_test/location_permission_test.dart
import 'package:flutter_test/flutter_test.dart';
import 'package:patrol/patrol.dart';

import 'package:rides/main_test_harness.dart' as harness;

void main() {
  patrolTest('asks for location and shows nearby drivers after granting', ($) async {
    await harness.launch(scenario: harness.Scenario.newRider);
    await $.pumpAndSettle();

    await $(#enableLocationButton).tap();

    // The OS dialog is outside Flutter; Patrol drives it through native automation.
    if (await $.platform.mobile.isPermissionDialogVisible()) {
      await $.platform.mobile.grantPermissionWhenInUse();
    }

    await $(#nearbyDriversMap).waitUntilVisible();
    expect($(#nearbyDriversMap), findsOneWidget);
  });

  patrolTest('tapping the trip notification opens the trip screen', ($) async {
    await harness.launch(scenario: harness.Scenario.riderWithSavedPlaces);
    await $.pumpAndSettle();

    // Assumes notifications are already allowed; else grant the permission first.
    await $.platform.mobile.pressHome();             // Put the app in background
    await harness.triggerTripStartedNotification();  // Fake backend sends a push or local notification
    await $.platform.mobile.openNotifications();
    await $.platform.mobile.tapOnNotificationByIndex(0);

    await $(#tripScreen).waitUntilVisible();
  });
}
```

Method names follow Patrol 4's `platform` API; check the Patrol docs for the exact calls in your version. Run with `patrol test --target patrol_test/location_permission_test.dart`, or `patrol develop` for a hot-restart loop while writing tests.

### Performance tracing in an integration test

```dart
// integration_test/scroll_perf_test.dart
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';

import 'package:rides/main_test_harness.dart' as harness;

void main() {
  final binding = IntegrationTestWidgetsFlutterBinding.ensureInitialized();
  // Draw every frame the app asks for, as in production, not only pumped ones.
  binding.framePolicy = LiveTestWidgetsFlutterBindingFramePolicy.benchmarkLive;

  testWidgets('trip history scrolls without jank', (tester) async {
    await harness.launch(scenario: harness.Scenario.riderWithLongHistory);
    await tester.pumpAndSettle();

    final list = find.byKey(const ValueKey('trip-history-list'));

    // Records a timeline for the action; reported to the host under this key.
    await binding.traceAction(
      () async {
        await tester.fling(list, const Offset(0, -2000), 3000);
        await tester.pumpAndSettle();
      },
      reportKey: 'trip_history_scroll',
    );
  });
}
```

```dart
// test_driver/perf_driver.dart
import 'package:flutter_driver/flutter_driver.dart' as driver;
import 'package:integration_test/integration_test_driver.dart';

Future<void> main() {
  return integrationDriver(
    responseDataCallback: (data) async {
      if (data == null) return;
      final timeline = driver.Timeline.fromJson(data['trip_history_scroll'] as Map<String, dynamic>);
      final summary = driver.TimelineSummary.summarize(timeline);
      // Writes frame build and raster time percentiles for CI to compare against a budget.
      await summary.writeTimelineToFile('trip_history_scroll', pretty: true, includeSummary: true);
    },
  );
}
```

Run on a real device in profile mode: `flutter drive --driver=test_driver/perf_driver.dart --target=integration_test/scroll_perf_test.dart --profile --no-dds` (the Flutter docs ask for `--no-dds` on mobile devices). CI then parses the summary JSON and fails if, for example, the 90th percentile frame build time exceeds the budget.

### Running on Firebase Test Lab (Android)

```bash
# Build the app APK and the instrumentation test APK for one integration test target
pushd android
flutter build apk --debug
./gradlew app:assembleAndroidTest
./gradlew app:assembleDebug -Ptarget=integration_test/booking_flow_test.dart
popd

# Run on a small device matrix
gcloud firebase test android run \
  --type instrumentation \
  --app build/app/outputs/apk/debug/app-debug.apk \
  --test build/app/outputs/apk/androidTest/debug/app-debug-androidTest.apk \
  --device model=oriole,version=33 \
  --device model=redfin,version=30 \
  --timeout 10m
```

Test Lab is deprecated and shuts down on 30 September 2027; Google replaces it with the Developer Device Platform in Google Cloud. The run requires the `MainActivityTest` instrumentation class described in the `integration_test` docs. iOS follows the same idea with `xcodebuild build-for-testing`, a zipped test bundle and `gcloud firebase test ios run`. Patrol's CLI can produce the same artefacts for Patrol tests.

## Pitfalls and interview traps

> [!TRAP]
> "Let's write E2E tests for every screen." E2E tests are slow, expensive and flaky by nature. Cover only the critical journeys that make money or break trust (sign-in, booking, payment, safety features), and push everything else down to widget and unit tests. Fifty well-chosen E2E tests beat five hundred brittle ones.

> [!TRAP]
> Fixed sleeps (`await Future.delayed(const Duration(seconds: 5))`) in device tests. Too short and the test flakes on a slow device; too long and the suite crawls. Wait for conditions: poll until a finder appears with a timeout, or use Patrol's `waitUntilVisible`.

> [!WARNING]
> Running E2E tests against shared staging data. Another test or a manual tester changes the same account and your test fails for reasons unrelated to the code. Create unique test data per run through a seeding API, or use hermetic fake backends for anything that blocks merges.

> [!TRAP]
> "`pumpAndSettle` works the same in integration tests." On a real device it uses the real clock, so it waits real time, and live map tiles, spinners or animated markers can keep it waiting until the timeout. Prefer explicit waits for specific conditions.

> [!WARNING]
> Retrying failed tests automatically without tracking them hides real race conditions in the app. Retries are acceptable only if every retried test is recorded, counted as flaky, and owned by someone with a deadline to fix it.

## Interview questions

### Q1. What does integration_test give you that widget tests do not?

It runs the real app on a real device or emulator: the real engine and renderer, real platform plugins (camera, location, secure storage), real platform channels, real performance characteristics and the real clock. So it catches problems widget tests cannot: plugin integration bugs, platform-specific layout issues, startup crashes, permission flows, and performance regressions. The price is speed and determinism, which is why it should cover a small set of journeys while widget tests cover the breadth.

### Q2. What are the limits of integration_test, and how does Patrol address them?

`integration_test` only sees what Flutter renders. It cannot tap a system permission dialog, a notification, the home button, a native web view, or a native screen in an add-to-app host. **Patrol** adds native automation through UI Automator and XCUITest, so tests can grant permissions, open and tap notifications, background and foreground the app, and interact with native views. Patrol also bundles tests so each one is a separate native test case with isolation between tests, which works well with device farms and sharding, and it adds shorter finder syntax. In Patrol 4 native calls moved to the `$.platform` API, and web support was added.

### Q3. How do you make device tests deterministic?

Control every input. Start the app through a **test entrypoint** that injects configuration: base URL pointing to a fake or local backend, a fixed clock, default feature flags, disabled analytics and crash reporting, and seeded data for a named scenario. Disable or shorten animations where possible. Replace fixed sleeps with explicit waits for conditions. Reset app state between tests (Patrol's per-test isolation, or clearing storage). Pin device models and OS versions in the farm. And keep hermetic tests (fake backend) separate from staging E2E tests, so the tests that gate merges do not depend on shared environments.

### Q4. How do you manage test data for E2E tests against staging?

Each run creates its own data through a **seeding API** that the backend team supports: unique test users, wallets with balance, drivers near the test location. Tests never depend on manually created accounts. Data is tagged with the run ID and cleaned up afterwards or expired automatically. For flows involving third parties, like payments or SMS codes, staging uses sandbox providers and test card numbers, and OTP codes are retrievable through a test-only endpoint or fixed for test phone numbers. Without this backend support, E2E suites become flaky within weeks.

### Q5. How do you run integration tests in CI?

Two tiers. On **pull requests**, a small hermetic smoke set runs on emulators or simulators in CI (Android emulator on Linux runners with hardware acceleration, iOS simulator on macOS runners), within a strict time budget. **Nightly or pre-release**, the full suite runs on a **device farm** such as Firebase Test Lab across a matrix of real devices and OS versions, sharded so it finishes in a reasonable time, with JUnit reports, videos and logs uploaded as artifacts. Failures in the nightly run create tickets for the owning team. Release candidates must pass the full matrix.

### Q6. Your E2E suite has a 7% flake rate. What do you do?

First, **measure per test**: flake rate, failure signatures, device and OS. Most flakiness concentrates in a few tests. Second, **quarantine** them: move flaky tests to a non-blocking job so the main pipeline is trustworthy again, each with an owner and a fix date. Third, **fix causes**, which are usually: fixed sleeps, shared staging data, animations or network timing, test order dependence, and real app race conditions. That last one matters: a flaky test is sometimes the only signal of a real bug users hit. Fourth, use **bounded retries** only with reporting, never silently. Finally, track flake rate as a team metric and review it in retrospectives.

### Q7. How do you measure performance in integration tests?

With `IntegrationTestWidgetsFlutterBinding.traceAction` or `watchPerformance`, which record a timeline or frame timing summary during an action and report it to the host. A `flutter drive` driver script converts the data with `TimelineSummary` into frame build and raster time percentiles and missed frame counts. Runs must use **profile mode on real devices**, because debug mode and emulators give meaningless numbers. CI stores results over time and fails the build when a key journey (startup, opening the map, scrolling history) exceeds its budget by a margin, which catches regressions before users do.

### Q8. What are contract tests and why use them instead of more E2E tests?

A **contract test** checks that the client and the API agree on requests and responses, without running both together. In consumer-driven contracts, the app's tests record what it sends and expects (a contract file), and the backend's CI verifies it can satisfy that contract; Pact is the best known tool for this. A lighter variant validates the app's request builders and response parsers against the OpenAPI schema in CI, and validates recorded fixtures against the same schema so fakes cannot drift from reality. Contract tests catch the most common E2E failure, an API change breaking parsing, in seconds and without a device, so E2E tests can focus on journeys.

### Q9. How do you test flows that involve native screens in an add-to-app setup?

From the native side and the Flutter side. Native UI tests (UI Automator on Android, XCUITest on iOS; Espresso alone sees `FlutterView` as one view, not the widgets inside) open the Flutter container, interact with it through accessibility identifiers that Flutter exposes via semantics, and verify the result returned to native. The Flutter module has its own integration tests running standalone with fake host adapters. Patrol can also drive native views in tests that start from the Flutter side. The bridge between the two gets contract tests on both sides. What I avoid is testing the whole hybrid app only through long E2E journeys, because failures then take hours to localise.

### Q10. How do you organise integration testing across a large team?

Ownership and budgets. Each journey test has an **owning team** in a CODEOWNERS-style file, so failures route automatically. The pull request pipeline has a **time budget**, for example 10 minutes for the integration smoke tier, enforced by sharding and by limiting what qualifies as a smoke test. In a monorepo, only tests affected by changed packages run on pull requests, and the full suite runs on main. Shared infrastructure, like the test entrypoint, fake backend, seeding API and device matrix, belongs to a platform or quality team. New features must come with widget tests by default; an E2E test needs a justification.

> [!SENIOR]
> The senior message is that E2E tests are a product with a cost, not a goal. Spend them on the journeys that matter most to the business, invest in the infrastructure that makes them deterministic (test entrypoints, fake backends, seeding APIs, isolated runs), separate hermetic tests that gate merges from staging tests that monitor the system, and manage the suite with numbers: duration, flake rate, and bugs caught per test. A suite nobody trusts is worse than a smaller suite everybody trusts.

### Q11. How do you shard and parallelise device tests?

Split the suite into roughly equal shards by historical duration, not by file count, and run each shard on its own device or emulator in parallel. Device farms can split a run by native test case, for example uniform shards in Firebase Test Lab. That does not help plain `integration_test`, whose `FlutterTestRunner` presents one bundle to Android as a single test, so there you start one run per target file. Patrol's bundling exposes each test as a separate native test case, which farms can distribute. In CI, a matrix job per shard with merged JUnit reports works for emulators. Two requirements make sharding work: tests must be independent (no ordering or shared accounts), and app state must be reset per test.

### Q12. When would you not write an integration test?

When a lower layer can catch the bug. Validation messages, state transitions, formatting, error states and most navigation are covered by widget and unit tests in milliseconds. I write integration tests for: app start-up and the critical journeys, flows that depend on real plugins or permissions, platform-specific behaviour, performance budgets, and regressions that only reproduced on a device. If a proposed E2E test mainly checks UI text, it should be a widget test.

## Recap

- `integration_test` runs the real app on devices with real plugins, engine and clock, using `flutter_test` APIs.
- Patrol adds native automation (permissions, notifications, home and back) under `$.platform` since Patrol 4, plus per-test isolation and bundling.
- A test entrypoint with injected config, fake backend, fixed clock and named scenarios is the key to determinism.
- Wait for conditions, never for fixed durations; be careful with `pumpAndSettle` on real devices.
- Hermetic integration tests gate pull requests; staging E2E runs nightly and before release on a device farm.
- Measure performance with `traceAction` in profile mode on real devices and fail on budget regressions.
- Contract tests keep client and API in sync without full E2E runs.
- Quarantine, measure and own flaky tests; retries only with reporting.
- Shard by duration, keep tests independent, and give every journey test an owning team.
