---
title: Widget & Golden Tests
summary: WidgetTester, pump vs pumpAndSettle, finders and interactions, navigation and provider setup, network images, golden files in CI and accessibility checks.
level: core
tags: [flutter, testing, widget-tests, golden-tests, accessibility, flutter-test]
checked: 2026-12-23
---

## Overview

A **widget test** builds a widget tree in a headless test environment, drives it with taps, text and drags, and asserts on what is rendered. It runs in the Dart VM on your machine, with no emulator, so a screen test usually takes tens of milliseconds. That speed is Flutter's biggest testing advantage over native UI testing, and it is why strong Flutter teams have hundreds or thousands of widget tests.

A **golden test** is a widget test that renders to an image and compares it pixel by pixel with a stored reference file. It catches visual regressions that functional assertions miss: wrong padding, a colour token change, a clipped label at large text sizes.

Interviewers probe whether you understand the fake clock behind `pump`, why `pumpAndSettle` sometimes hangs, how to set up dependencies around a widget, and how to keep goldens stable across machines.

## How it works under the hood

### The test binding and the fake clock

`testWidgets` runs on **`TestWidgetsFlutterBinding`** (the automated variant in `flutter test`). It sits on a headless build of the engine and controls frames and time itself:

- There is no real vsync. Frames happen only when the test calls **`pump`**.
- Time is **fake**. `Timer`s, animations and `Future.delayed` advance only when the test pumps with a duration.
- The default surface is 800 by 600 logical pixels at device pixel ratio 3.0, so 2400 by 1800 physical (configurable through `tester.view`).
- Text renders with a test font that draws glyphs as solid boxes unless you load real fonts, which makes text layout deterministic across machines.
- Real HTTP is blocked: every `HttpClient` request gets status 400, so `Image.network` fails unless you provide images another way.

### pump, pumpAndSettle and friends

```mermaid
flowchart LR
  A["pumpWidget"] --> B["Attach tree and render first frame"]
  C["pump"] --> D["Run one frame now"]
  E["pump with duration"] --> F["Advance fake clock then run one frame"]
  G["pumpAndSettle pumps 100 ms"] --> H{"More frames scheduled?"}
  H -->|"yes"| I["pump 100 ms"]
  I --> H
  H -->|"no"| J["Return"]
```

| Call | What it does | Use for |
| --- | --- | --- |
| `pumpWidget(widget)` | Mounts the widget as the root and renders a frame | Start of every test |
| `pump()` | Renders one frame at the current fake time | After `setState`, taps, or a resolved Future |
| `pump(duration)` | Advances the clock by `duration`, fires due timers, renders one frame | Debounce, a specific point in an animation |
| `pumpAndSettle()` | Pumps at least once, then repeatedly until no frames are scheduled, or times out; pending timers and futures don't count | Finite animations: route transitions, dialogs, ripples |
| `runAsync(callback)` | Runs real async work (real I/O) outside the fake zone | Rare: decoding real files, platform-like work |

**Why `pumpAndSettle` hangs:** it waits until no frame is scheduled. An indeterminate `CircularProgressIndicator`, a repeating `AnimationController`, a shimmer or a Lottie loop schedules frames forever, so `pumpAndSettle` fails with a timeout. Use `pump` with explicit durations in those tests, or disable animations for loading states in test builds.

### Finders and matchers

A **Finder** describes how to locate elements in the tree; matchers assert how many were found.

| Finder | Matches |
| --- | --- |
| `find.byType(TripCard)` | Widgets of exactly that type |
| `find.byKey(const ValueKey('pay-button'))` | Widget with that key; most stable for interactions |
| `find.text('Pay')` | `Text` and `EditableText` with that exact string |
| `find.textContaining('Pay')` | Partial text match |
| `find.byIcon(Icons.close)` | `Icon` widgets with that icon |
| `find.bySemanticsLabel('Close')` | Semantics label; tests accessibility at the same time |
| `find.descendant(of: a, matching: b)` | `b` inside `a`, to disambiguate repeated widgets |
| `find.ancestor(of: a, matching: b)` | `b` above `a` |
| `find.widgetWithText(FilledButton, 'Pay')` | A widget of a type containing that text |

Matchers: `findsOneWidget`, `findsNothing`, `findsNWidgets(n)`, `findsAtLeastNWidgets(n)`, `findsWidgets`.

### How golden comparison works

`matchesGoldenFile('goldens/trip_card.png')` renders the nearest `RepaintBoundary` at or above the found widget to an image (often the whole route, so wrap the widget in one to capture it alone) and hands it to the global **`goldenFileComparator`**. The default `LocalFileComparator` compares pixels exactly against the file next to the test. `flutter test --update-goldens` writes new references instead of comparing. Because rasterisation, anti-aliasing and font hinting differ slightly between macOS, Linux and Windows, goldens are only stable when generated and compared on the **same platform**, which is why teams run golden tests on one OS in CI, typically Linux in a pinned container.

## Code examples

### A reusable test harness

Most screens need a theme, localisation, a router and dependency overrides. Wrap them once:

```dart
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

extension PumpApp on WidgetTester {
  Future<void> pumpApp(
    Widget child, {
    List<Override> overrides = const [],
    ThemeData? theme,
    double textScale = 1.0,
  }) {
    return pumpWidget(
      ProviderScope(
        overrides: overrides,
        // Riverpod 3 retries failed providers; without this, error states show up late.
        retry: (_, _) => null,
        child: MaterialApp(
          theme: theme ?? AppTheme.light(),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: MediaQuery.withClampedTextScaling(
            minScaleFactor: textScale,
            maxScaleFactor: textScale,
            child: child,
          ),
        ),
      ),
    );
  }
}
```

`AppTheme` and `AppLocalizations` stand for your app's theme factory and generated localisations.

### Rendering states and interacting

```dart
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:mocktail/mocktail.dart';

class MockTripRepository extends Mock implements TripRepository {}

void main() {
  late MockTripRepository repo;

  setUp(() => repo = MockTripRepository());

  testWidgets('shows the fare and confirms the booking', (tester) async {
    when(() => repo.quote(any())).thenAnswer((_) async => const Quote(priceMinor: 1299, currency: 'USD'));
    when(() => repo.book(any())).thenAnswer((_) async => const BookingId('b1'));

    await tester.pumpApp(
      const BookingScreen(),
      overrides: [tripRepositoryProvider.overrideWith((ref) => repo)],
    );

    // First frame shows the loading state.
    expect(find.byType(CircularProgressIndicator), findsOneWidget);

    // Let the quote Future resolve, then render one frame.
    await tester.pump();
    expect(find.text(r'$12.99'), findsOneWidget);

    // Type a note, then tap the button by key (stable even if the label is localised).
    await tester.enterText(find.byKey(const ValueKey('driver-note')), 'Gate 4');
    await tester.tap(find.byKey(const ValueKey('book-button')));
    await tester.pump(); // Start the booking

    verify(() => repo.book(any(that: isA<BookingRequest>().having((r) => r.note, 'note', 'Gate 4')))).called(1);
  });

  testWidgets('shows a retry button when the quote fails', (tester) async {
    when(() => repo.quote(any())).thenThrow(const NetworkException());

    await tester.pumpApp(
      const BookingScreen(),
      overrides: [tripRepositoryProvider.overrideWith((ref) => repo)],
    );
    await tester.pump();

    expect(find.widgetWithText(FilledButton, 'Retry'), findsOneWidget);
  });
}
```

`registerFallbackValue` for `BookingRequest` would be set in `setUpAll` as on the unit testing page.

### Scrolling and lists

```dart
testWidgets('scrolls to the 40th trip in history', (tester) async {
  await tester.pumpApp(TripHistoryList(trips: List.generate(50, tripFixtureAt)));

  final target = find.text('Trip 40');
  // Scrolls the first Scrollable until the finder is built and visible.
  await tester.scrollUntilVisible(target, 300, scrollable: find.byType(Scrollable).first);

  expect(target, findsOneWidget);
});
```

### Testing navigation with a real router

Prefer a real `GoRouter` configured for the test over mocking navigation:

```dart
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

void main() {
  testWidgets('tapping a trip opens its details', (tester) async {
    final router = GoRouter(
      initialLocation: '/trips',
      routes: [
        GoRoute(path: '/trips', builder: (_, _) => const TripListScreen()),
        GoRoute(
          path: '/trips/:id',
          builder: (_, state) => TripDetailScreen(id: state.pathParameters['id']!),
        ),
      ],
    );
    addTearDown(router.dispose);

    await tester.pumpWidget(MaterialApp.router(routerConfig: router));
    await tester.tap(find.text('Trip t42'));
    await tester.pumpAndSettle(); // Route transition is a finite animation

    expect(find.byType(TripDetailScreen), findsOneWidget);
    expect(router.state.uri.path, '/trips/t42');
  });
}
```

### Screen size and text scale

```dart
testWidgets('fare breakdown does not overflow on a small phone at 2x text', (tester) async {
  tester.view.physicalSize = const Size(720, 1280);
  tester.view.devicePixelRatio = 2.0; // 360 x 640 logical
  addTearDown(tester.view.reset);      // Always restore for the next test

  await tester.pumpApp(const FareBreakdown(), textScale: 2.0);

  // Layout overflow errors are reported as exceptions; this fails the test if any occurred.
  expect(tester.takeException(), isNull);
});
```

### Network images

The test binding makes real HTTP fail. Either inject an image provider, or use `mocktail_image_network`, which serves a transparent image for every network request:

```dart
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail_image_network/mocktail_image_network.dart';

void main() {
  testWidgets('driver card shows the avatar', (tester) async {
    await mockNetworkImages(() async {
      await tester.pumpApp(const DriverCard(avatarUrl: 'https://cdn.example.com/a.png'));
      expect(find.byType(Image), findsOneWidget);
    });
  });
}
```

### Golden test

```dart
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

void main() {
  for (final (name, theme) in [('light', AppTheme.light()), ('dark', AppTheme.dark())]) {
    testWidgets('TripCard golden - $name', (tester) async {
      tester.view.physicalSize = const Size(400, 200);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.reset);

      await tester.pumpApp(
        // The boundary makes the image exactly the card, not the whole screen.
        const Center(child: RepaintBoundary(child: TripCard(trip: tripFixture))),
        theme: theme,
      );

      await expectLater(
        find.byType(TripCard),
        matchesGoldenFile('goldens/trip_card_$name.png'),
      );
    });
  }
}
```

Generate or refresh references with `flutter test --update-goldens`, review the image diff in the pull request, and commit the PNGs.

### Real fonts and a tolerant comparator

Put this in `test/flutter_test_config.dart`; Flutter runs `testExecutable` around every test file in that directory and below:

```dart
import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

Future<void> testExecutable(FutureOr<void> Function() testMain) async {
  TestWidgetsFlutterBinding.ensureInitialized(); // rootBundle needs a binding
  // Load the app font so goldens show real glyphs instead of test boxes.
  final loader = FontLoader('Inter')..addFont(rootBundle.load('assets/fonts/Inter-Regular.ttf'));
  await loader.load();

  if (goldenFileComparator case final LocalFileComparator local) {
    goldenFileComparator = TolerantComparator(local.basedir.resolve('golden.png'), tolerance: 0.001);
  }
  await testMain();
}

/// Accepts up to [tolerance] (0.1%) differing pixels, to absorb tiny anti-aliasing noise.
/// Keep it tiny: a one-pixel text shift can change well under 1% of the image.
class TolerantComparator extends LocalFileComparator {
  TolerantComparator(super.testFile, {required this.tolerance});
  final double tolerance;

  @override
  Future<bool> compare(Uint8List imageBytes, Uri golden) async {
    final result = await GoldenFileComparator.compareLists(imageBytes, await getGoldenBytes(golden));
    if (result.passed || result.diffPercent <= tolerance) return true;
    final error = await generateFailureOutput(result, golden, basedir);
    throw FlutterError(error);
  }
}
```

The `alchemist` package wraps these concerns: it renders scenarios in a grid, produces platform-independent "CI goldens" with obscured text for cross-OS stability, and separate platform goldens for local visual review.

### Accessibility guidelines

```dart
testWidgets('booking screen meets basic accessibility guidelines', (tester) async {
  final semantics = tester.ensureSemantics();

  await tester.pumpApp(const BookingScreen());
  await tester.pump();

  await expectLater(tester, meetsGuideline(androidTapTargetGuideline)); // 48x48 dp
  await expectLater(tester, meetsGuideline(iOSTapTargetGuideline));     // 44x44 pt
  await expectLater(tester, meetsGuideline(labeledTapTargetGuideline)); // Tappables have labels
  await expectLater(tester, meetsGuideline(textContrastGuideline));     // WCAG contrast

  semantics.dispose(); // inside the test: addTearDown would run too late and fail it
});
```

## Pitfalls and interview traps

> [!TRAP]
> "`pumpAndSettle` is the safe default after every action." It hangs on infinite animations (progress indicators, shimmers, repeating controllers) and also hides timing bugs by waiting for everything. Use `pump()` after synchronous state changes and `pump(duration)` when you need time to pass. Keep `pumpAndSettle` for finite transitions like route pushes and dialogs.

> [!TRAP]
> "Goldens are flaky by nature." They are flaky when generated on one OS and compared on another, when fonts are not loaded, or when the widget depends on `DateTime.now()` or random data. Fix those causes: one CI platform in a pinned container, bundled fonts, injected clocks and fixed fixtures. Tolerances are a last resort for sub-pixel noise, not for hiding real changes.

> [!WARNING]
> Forgetting `addTearDown(tester.view.reset)` after changing `physicalSize` leaks the size into later tests in the same file, which then fail or pass depending on order.

> [!TRAP]
> Finding by text in a localised app ties tests to copy. A copy change breaks fifty tests. Use keys for interaction targets and semantics labels for accessibility-relevant elements, and keep text finders for asserting that the right content is shown.

> [!WARNING]
> Widgets that start real I/O in `initState` (a repository call that hits the network) make widget tests slow or hang. Inject the dependency through providers or constructors and override it in the test harness.

## Interview questions

### Q1. What is a widget test and how is it different from a unit test and an integration test?

A **widget test** mounts a widget tree in a headless test binding, drives it with simulated input, and asserts on the rendered tree. Unlike a **unit test**, it exercises the framework: build, layout, gestures, focus, animations. Unlike an **integration test**, it does not run on a device, has no real platform plugins or network, and uses a fake clock, so it is fast and deterministic. That makes widget tests the main tool for screens and components: every state, every interaction, without the cost of a device.

### Q2. Explain pump, pump with a duration, and pumpAndSettle.

The test binding has no real frame scheduler, so nothing renders until you ask. **`pump()`** renders one frame at the current fake time, which is what you need after `setState` or after a Future resolves. **`pump(duration)`** first advances the fake clock by that duration, firing due timers, then renders one frame; I use it for debounce, timeouts, and checking an animation mid-way. An animation takes its start time from its first frame, so after triggering it I call a bare `pump()` before `pump(duration)`. **`pumpAndSettle()`** keeps pumping in 100 ms steps until no more frames are scheduled, and it does not wait for timers or futures; it is convenient for route transitions and dialogs, but it times out on anything that animates forever.

### Q3. Why does pumpAndSettle sometimes time out?

Because some widget keeps scheduling frames. An indeterminate `CircularProgressIndicator`, a `repeat()`ing `AnimationController`, shimmer placeholders, or a looping Lottie never stop, so the tree never settles and the call fails after its timeout. Fixes: pump explicit durations instead; resolve the loading state first so the spinner disappears; or make looping animations configurable and disabled in tests. The timeout is also a useful signal that a screen is animating when nobody expects it, which wastes battery in production.

### Q4. Which finders do you use and how do you keep them stable?

For interactions I prefer **keys** (`find.byKey(const ValueKey('book-button'))`) because they survive copy changes and localisation. For asserting content I use `find.text` or `find.textContaining`. To disambiguate repeated widgets I combine finders with `find.descendant(of: ..., matching: ...)`. For accessibility-relevant elements I use `find.bySemanticsLabel`, which also proves the label exists. `find.byType` is fine for checking that a section rendered. I avoid deep structural finders that encode the widget hierarchy, because refactoring layout should not break behaviour tests.

### Q5. How do you set up dependencies around a widget under test?

I write a **test harness**, usually an extension on `WidgetTester` like `pumpApp`, that wraps the widget in the same scaffolding as production: `ProviderScope` with overrides or `MultiBlocProvider` with mocked blocs, `MaterialApp` with the app theme, localisation delegates and supported locales, and optionally a router. Tests pass only what differs: overrides, theme, text scale. That keeps each test short and ensures widgets see realistic `Theme.of(context)` and localisations. For Bloc I use `MockBloc` from `bloc_test` with `whenListen` to drive states.

### Q6. How do you test navigation?

With a real router configured for the test rather than mocking navigation calls. I build a `GoRouter` with the routes involved and an `initialLocation`, pump `MaterialApp.router`, tap the trigger, `pumpAndSettle` the transition, and assert that the destination screen is shown and, if useful, that `router.state.uri` matches. This tests what users experience, including redirects and path parameters. For guards I start at a protected location and assert the redirect. Mocking `GoRouter` with a mocked inherited router is possible, but tests then verify method calls rather than behaviour.

### Q7. Network images fail in widget tests. Why, and what do you do?

The test binding overrides HTTP so real requests do not run and every response is a 400. `Image.network` then reports an exception, which fails the test unless the widget has an `errorBuilder`. Options: depend on an image abstraction and inject a `MemoryImage` or asset in tests; or wrap the test in `mockNetworkImages` from `mocktail_image_network`, which answers every image request with a transparent image. For cached image packages, override their cache manager or image provider through DI. I avoid real network in any widget test, because it makes tests slow, non-deterministic and dependent on the CI network.

### Q8. What are golden tests and when are they worth it?

A golden test renders a widget to an image and compares it to a reference PNG stored in the repository. It catches visual regressions that functional asserts miss: spacing, colour, typography, clipping at large text sizes, dark mode issues. They are worth it for **design system components**, a few **key screens**, and **variants** that are easy to break (dark theme, right-to-left, 2x text scale). They are not worth it for every screen, because each design change then needs many golden updates and reviewers start rubber-stamping image diffs.

### Q9. How do you keep golden tests stable in CI?

Four rules. Generate and compare goldens on **one platform**, typically Linux in a pinned Docker image in CI, because anti-aliasing and font rendering differ by OS; developers on macOS either run golden tests in the same container or treat local failures as informational. **Load real fonts** in `flutter_test_config.dart`, otherwise you test the box font. Remove nondeterminism: fixed fixtures, injected clocks, no network images, no random data. And if needed, use a **comparator with a tiny tolerance** for sub-pixel noise. Packages like `alchemist` help by producing CI goldens with obscured text that are stable across platforms.

### Q10. How do you update goldens and review them?

Run `flutter test --update-goldens` (scoped to the affected test files) in the same environment CI uses, then commit the new PNGs. In code review, the image diff is the review: GitHub and GitLab show before and after images. When a golden test fails in CI, the failure output includes the masked diff and isolated diff images, which I upload as CI artifacts so reviewers can inspect them. A team rule I like: golden updates go in their own commit with a sentence explaining the visual change.

### Q11. How do you test accessibility in widget tests?

Keep the semantics tree on (`testWidgets` enables it by default; `tester.ensureSemantics()` makes that explicit), then use the built-in guidelines: `androidTapTargetGuideline` and `iOSTapTargetGuideline` for minimum tap target sizes, `labeledTapTargetGuideline` for tappable elements without labels, and `textContrastGuideline` for WCAG contrast. I also assert semantics directly with `find.bySemanticsLabel` and `tester.getSemantics(finder)` with `matchesSemantics(...)` for important controls. And I run layout tests at 2x text scale on a small screen to catch overflows. These checks are cheap and catch most accessibility regressions before manual testing with TalkBack and VoiceOver.

### Q12. How would you test that a screen does not overflow on small devices?

Set `tester.view.physicalSize` and `devicePixelRatio` to a small phone, for example 360 by 640 logical pixels, raise the text scale, pump the screen in each state, and assert `tester.takeException()` is null, since overflow errors are reported through `FlutterError` and captured by the test binding. Always reset the view in `addTearDown`. I run this as a parameterised test over a few device sizes and text scales for critical screens, sometimes with goldens to see the result.

> [!SENIOR]
> A senior answer connects widget tests to architecture. Screens should be thin: they render state and forward intents. Then widget tests are simple tables of "given this state, this is shown; when this is tapped, this intent is sent", and the logic is tested in fast unit tests. Shared harnesses, keys as a test API, one golden platform in CI, and accessibility guidelines in the default test template make the whole team write consistent tests without thinking about it.

## Recap

- Widget tests run headless in the VM with a fake clock; nothing renders until you `pump`.
- `pump()` for one frame, `pump(duration)` to move time, `pumpAndSettle()` only for finite animations.
- Use keys for interactions, text for content, semantics labels for accessibility, `descendant` to disambiguate.
- Wrap widgets in a shared harness with providers, theme, localisation and router.
- Test navigation with a real router; mock network images or inject image providers.
- Set `tester.view` sizes and text scale to catch overflows; always reset in `addTearDown`.
- Goldens: one OS in CI, real fonts, deterministic data, optional tiny tolerance, reviewed as image diffs.
- Accessibility: `ensureSemantics` plus tap target, label and contrast guidelines.
