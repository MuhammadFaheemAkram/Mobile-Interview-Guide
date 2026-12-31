---
title: Rapid-Fire Revision
summary: Over 110 short Flutter and Dart questions with one-to-three sentence answers, grouped by area, for the night before the interview.
level: core
tags: [revision, flashcards, dart, flutter, rapid-fire]
checked: 2026-12-23
---

## Overview

This page is for the last evening before an interview, or the 30 minutes before a call. Every question has a short answer, the kind you would give in a screening round or as the first sentence of a longer deep-dive answer. Turn on Practice mode, read each question, answer out loud, then reveal.

It is not a substitute for the full topics. When an answer here feels thin or unfamiliar, go back to the topic in its section. The questions are grouped in the same order as the guide, so a weak group points to the section to revisit.

## How to use this page

1. Turn on Practice mode so answers are hidden.
2. Go group by group. Answer each question out loud in one or two sentences.
3. Reveal and compare. If you missed the key term or mechanism, mark the question.
4. Do a second pass of only the marked questions.
5. Stop at least an hour before sleeping. Tired revision does not stick.

> [!TIP]
> In a real interview, a rapid-fire answer is your opening line, not the whole answer. Say it, then pause. If the interviewer wants more, they will ask, and you continue with the mechanism and a trade-off.

## Pitfalls and interview traps

> [!TRAP]
> **Outdated answers.** `WillPopScope` is replaced by `PopScope`, `MaterialStateProperty` by `WidgetStateProperty`, `withOpacity` by `withValues(alpha: ...)`, `MediaQuery.of(context).size` by `MediaQuery.sizeOf(context)`, and macros were cancelled. Interviewers notice old answers.

> [!TRAP]
> **Confusing async with parallel.** `async` and `await` never create a thread. Only isolates run Dart code in parallel.

> [!SENIOR]
> When an answer has a trade-off, always say it, even in rapid fire. "Riverpod gives compile-time safety, at the cost of a learning curve for the team" sounds senior. "Riverpod is better" does not.

## Dart language

### Q1. What does sound null safety guarantee?

A variable of a non-nullable type can never hold `null` at runtime. The compiler enforces it, and because the guarantee is sound, it can also optimise away null checks. Since Dart 3, all code runs with sound null safety.

### Q2. What is the difference between `final` and `const`?

`final` means the variable is assigned once, at runtime. `const` means the value is a compile-time constant: deeply immutable and canonicalised, so equal constants are the same object.

### Q3. What does `late` do?

It lets a non-nullable variable be initialised after declaration, moving the check to runtime: reading it too early throws `LateInitializationError`. With an initialiser, `late` makes the variable lazy.

### Q4. How does Dart compile in debug and release?

Debug builds run on the Dart VM with a JIT compiler, which enables hot reload. Release builds are compiled ahead of time to native machine code for fast startup and predictable performance. On the web, Dart compiles to JavaScript or WebAssembly.

### Q5. What is a mixin, and how is method order resolved?

A mixin is a reusable set of members applied to a class with `with`. Mixins are applied left to right, each creating a new superclass layer, so the last mixin's method wins and its `super` calls go to the previous one.

### Q6. What are Dart 3's class modifiers?

`base`, `interface`, `final`, `sealed` and `mixin class`, alongside `abstract`. They control whether a class can be extended, implemented or mixed in outside its library, which lets package authors evolve APIs safely.

### Q7. What is a sealed class for?

It declares a closed set of direct subtypes, all in the same library. The compiler can then check that a `switch` over it is exhaustive, which makes it ideal for UI states, events and results.

### Q8. What are records?

Anonymous, immutable aggregate values with positional and named fields, such as `(int, {String name})`. They have structural equality and are the idiomatic way to return several values from a function.

### Q9. Where can you use patterns?

In `switch` statements and expressions, `if-case`, variable declarations and `for` loops. They destructure and match at the same time, for example `if (json case {'id': int id}) ...`.

### Q10. What is an extension type?

A Dart 3.3 feature that gives an existing type a different static interface at zero runtime cost, for example `extension type UserId(String value) {}`. There is no wrapper object at runtime, so an `is` check sees the underlying representation type.

### Q11. How are extension methods dispatched?

Statically, by the static type of the receiver, at compile time. They do not work on `dynamic` receivers and cannot be overridden polymorphically.

### Q12. What are dot shorthands?

A Dart 3.10 feature that lets you omit the type name when the context type is known, such as `mainAxisAlignment: .center` or `.fromJson(json)`. It reduces noise in widget trees and enum-heavy code.

### Q13. What are primary constructors?

Stable since Dart 3.13, they declare fields and the constructor in the class header, such as `class Point(final int x, final int y);`. They remove the repetitive field-plus-constructor boilerplate of simple data classes.

### Q14. Are Dart generics covariant and reified?

Yes to both. A `List<int>` is a `List<num>`, and type arguments exist at runtime, so writes that would violate the real type are checked and throw at runtime.

### Q15. What is the `==` and `hashCode` contract?

If you override `==`, you must override `hashCode` so that equal objects have equal hash codes. Otherwise sets and map keys behave incorrectly.

### Q16. What replaced the macros feature?

Nothing in the language. Macros were cancelled in January 2025, and code generation with `build_runner` and packages such as `json_serializable` and `freezed` remains the standard approach.

### Q17. How does garbage collection work in Dart?

It is generational. A fast scavenger collects the young generation, where most short-lived objects such as widgets die, and a mark-sweep and compacting collector handles the old generation. That is why creating many short-lived widgets per frame is cheap.

## Async and concurrency

### Q18. What is the difference between a Future and a Stream?

A `Future` delivers one value or one error, once. A `Stream` delivers a sequence of values or errors over time and then may close.

### Q19. In what order do sync code, microtasks and events run?

Synchronous code runs to completion, then the entire microtask queue drains, then one event runs from the event queue, then microtasks drain again. So `scheduleMicrotask` callbacks run before `Future(...)` and timer callbacks.

### Q20. Does `async` code run on another thread?

No. It runs on the same isolate's single thread; `await` only suspends the function and lets the event loop run other work until the future completes.

### Q21. What is the difference between `Future.wait` and `(f1, f2).wait`?

`Future.wait` takes a list of futures of one type, waits for all by default, and reports the first error. The record `.wait` extension keeps each result's type, and on failure throws a `ParallelWaitError` carrying both values and errors.

### Q22. Single-subscription vs broadcast streams?

A single-subscription stream allows one listener and buffers events until it listens, which suits a file or HTTP body. A broadcast stream allows many listeners and drops events when there are none, which suits UI events.

### Q23. What do `async*`, `yield` and `await for` do?

`async*` defines a function that returns a `Stream`; `yield` emits a value and `yield*` forwards another stream. `await for` consumes a stream inside an `async` function, one event at a time.

### Q24. How do you cancel a Future?

You cannot cancel a Dart `Future` itself. You ignore its result (a generation counter or a `mounted` check), wrap it with `CancelableOperation` from `package:async`, or cancel the underlying work, such as a `dio` `CancelToken`.

### Q25. `Isolate.run`, `compute` or `Isolate.spawn`?

`Isolate.run` is the preferred way to run one function in a new isolate and get the result. `compute` is Flutter's wrapper around it. `Isolate.spawn` with `SendPort` and `ReceivePort` is for long-lived workers that handle many messages.

### Q26. How is data passed between isolates?

Isolates share no mutable objects, so messages are copied, except immutable values such as strings. `Isolate.exit`, which `Isolate.run` uses, hands the result back without a copy, and `TransferableTypedData` copies large byte buffers once, when you create it, and then moves them freely.

### Q27. Can a background isolate use platform channels?

Yes. Pass `RootIsolateToken.instance` from the root isolate and call `BackgroundIsolateBinaryMessenger.ensureInitialized(token)` in the background isolate before making channel or plugin calls. Messages started by native code, such as event channels, still reach only the root isolate.

### Q28. Do isolates work on the web?

No. On the web, `compute` runs the function on the main thread. True parallelism there needs web workers.

### Q29. What is a Zone?

An execution context that follows async callbacks, used to intercept uncaught errors, timers or `print`. For app-wide error handling, Flutter recommends `FlutterError.onError` for framework errors and `PlatformDispatcher.instance.onError` for other uncaught Dart errors in the root isolate.

### Q30. When would you use a Completer?

To turn a callback-based API into a `Future`, or to complete a future from somewhere other than where it was created. Always make sure every path completes it, or the awaiting code hangs forever.

## Flutter internals

### Q31. What are the three trees?

Widgets are immutable configuration. Elements are the long-lived instances that hold state and the tree structure. RenderObjects do layout, painting and hit testing.

### Q32. What is a BuildContext?

It is the `Element` for the widget being built, exposed through a narrower interface. It locates the widget in the tree, which is how `Theme.of(context)` and similar lookups work.

### Q33. What does `setState` actually do?

It runs the callback synchronously, marks the element dirty and schedules a frame. The rebuild happens during the next frame's build phase, not immediately.

### Q34. What happens in a frame?

On vsync, Flutter runs animation callbacks, then build, layout, compositing bits update, paint, compositing and semantics on the UI thread. The resulting layer tree is handed to the raster thread, which renders it with Impeller or Skia.

### Q35. When do you need keys?

When widgets of the same type move, are inserted or are removed in a list and they hold state. Keys let Flutter match old elements to new widgets by identity instead of position.

### Q36. What decides whether an element is updated or replaced?

`Widget.canUpdate`: if the new widget has the same `runtimeType` and `key` as the old one, the element is updated in place. Otherwise the old element is deactivated (and unmounted at the end of the frame) and a new one is created.

### Q37. Why are `const` widgets cheaper?

A `const` widget is the same instance on every build. When the element sees an identical widget, it skips rebuilding that subtree.

### Q38. How does InheritedWidget work?

Descendants call `dependOnInheritedWidgetOfExactType`, which finds the nearest one in constant time and registers a dependency. When it is replaced and `updateShouldNotify` returns true, only the dependents rebuild.

### Q39. What is the State lifecycle order?

`createState`, `initState`, `didChangeDependencies`, `build`, then `didUpdateWidget` and `build` when the parent rebuilds. On removal, `deactivate` and then `dispose`, with `activate` if it is re-inserted elsewhere in the same frame using a GlobalKey.

### Q40. Hot reload vs hot restart?

Hot reload injects changed code into the running VM and rebuilds, keeping state, but does not re-run `main`, `initState` or static initialisers. Hot restart restarts the app and loses state, and is required for some changes such as altering generic type parameters or converting a class to an enum.

### Q41. What is Impeller and why does it matter?

Flutter's rendering engine that compiles shaders ahead of time, which removes first-run shader compilation jank. It is the only renderer on iOS, the default on Android API 29 and above (on Vulkan, or OpenGL ES where Vulkan is not usable), and the default on desktop since 3.47. Android below API 29 still uses Skia, and the web uses CanvasKit or skwasm.

### Q42. Which threads does Flutter use?

On iOS and Android since Flutter 3.29, the Dart UI isolate runs on the platform's main thread, and now on desktop too. The raster thread is separate and turns layer trees into GPU commands, and an IO thread pool handles tasks such as image decoding.

### Q43. What is a relayout boundary?

A render object whose size cannot affect its parent, for example because it received tight constraints. Layout changes below it do not propagate upward, which keeps relayout cheap.

## UI, layout and animation

### Q44. What is the core layout rule?

Constraints go down, sizes go up, and the parent sets the position. A child chooses its size within the constraints it receives and never knows its own position during layout.

### Q45. Expanded vs Flexible?

Both share the remaining main-axis space in a `Row` or `Column` by flex factor. `Expanded` forces the child to fill its share (tight fit); `Flexible` lets it be smaller (loose fit).

### Q46. Why does a ListView inside a Column throw?

The `Column` gives its children unbounded height, and a vertical `ListView` wants to be as tall as possible, so it cannot choose a size. Wrap it in `Expanded`, or use `shrinkWrap` only for short lists because it lays out every child.

### Q47. What are slivers?

Scrollable layout pieces that receive scroll-aware constraints and build their children lazily. Use `CustomScrollView` with slivers to combine collapsing headers, lists and grids in one scroll.

### Q48. Implicit vs explicit animations?

Implicit animations such as `AnimatedContainer` or `TweenAnimationBuilder` animate automatically when a value changes. Explicit animations use an `AnimationController` you drive yourself, for repeating, sequenced or gesture-driven motion.

### Q49. Why does AnimationController need `vsync`?

The `TickerProvider` ties the controller to the frame clock and mutes it when `TickerMode` is off, for example on a route fully covered by another, which saves CPU and battery. Use `SingleTickerProviderStateMixin` for one controller.

### Q50. How does a Hero animation work?

Two widgets on different routes share a `tag`. During the transition, Flutter flies a copy of the destination hero through the navigator's overlay between the two positions.

### Q51. What does `shouldRepaint` control?

It tells the framework whether a new `CustomPainter` needs to repaint compared with the old one. For animation, pass a `Listenable` as `repaint` so the painter repaints on each tick without a rebuild.

### Q52. What are the accessibility basics in Flutter?

Meaningful `Semantics` labels, respecting text scaling through `TextScaler`, sufficient contrast, tap targets of at least 48 by 48 logical pixels, and testing with TalkBack and VoiceOver.

### Q53. How is localisation done?

`flutter_localizations` plus `gen-l10n`, which generates a typed localisations class from ARB files, with `intl` for plurals and formatting. Right-to-left layouts follow `Directionality`, so use start and end instead of left and right.

### Q54. Why prefer `MediaQuery.sizeOf(context)`?

It subscribes only to size changes. `MediaQuery.of(context)` subscribes to everything, so the widget also rebuilds when the keyboard opens or insets change.

## State management

### Q55. Ephemeral state vs app state?

Ephemeral state belongs to one widget, such as a tab index or an animation, and fits `setState`. App state is shared or long-lived, such as the user session or a cart, and belongs in a state holder outside the widget tree.

### Q56. Provider vs Riverpod?

Provider is built on `InheritedWidget` and needs a `BuildContext`; a missing provider is found at runtime. Riverpod declares providers globally but keeps their state in a container, works without `BuildContext`, and catches more mistakes at compile time.

### Q57. What are Notifier and AsyncNotifier in Riverpod 3?

Classes that hold state and expose methods to change it; `AsyncNotifier` models loading and error with `AsyncValue`. With `riverpod_generator`, you annotate them with `@riverpod`.

### Q58. `ref.watch`, `ref.read` or `ref.listen`?

`watch` in build methods to rebuild on change, `read` in callbacks to get a value once, and `listen` to react with side effects such as navigation or a snackbar.

### Q59. Bloc vs Cubit?

A Cubit exposes methods that emit states directly. A Bloc receives events and maps them to states, which adds traceability and lets you control event concurrency with transformers.

### Q60. BlocBuilder, BlocListener, BlocSelector?

`BlocBuilder` rebuilds UI on state changes, `BlocListener` runs side effects once per change, and `BlocSelector` rebuilds only when a selected part of the state changes. `BlocConsumer` combines builder and listener.

### Q61. What do `bloc_concurrency` transformers do?

They set how a Bloc handles overlapping events: `concurrent` (the default), `sequential`, `droppable` (ignore new events while one runs) and `restartable` (cancel the running one, as for search; its later emits are ignored, but the HTTP request itself is not cancelled).

### Q62. What does the Flutter team's architecture guide recommend?

MVVM: views, view models (often `ChangeNotifier`), repositories and services, with a `Command` pattern for user actions and `Result` types for errors.

### Q63. How do you limit rebuilds from state?

Select only the part of state a widget needs, split large widgets, use `ValueListenableBuilder` or `ListenableBuilder` for small scopes, and make static subtrees `const`.

## Navigation and routing

### Q64. Navigator 1.0 vs 2.0?

Navigator 1.0 is imperative: `push` and `pop`. Navigator 2.0, the Router API, is declarative: the page stack is derived from app state, which suits deep links, web URLs and complex flows.

### Q65. ShellRoute vs StatefulShellRoute in go_router?

`ShellRoute` wraps child routes in a shared UI such as a scaffold. `StatefulShellRoute` keeps a separate navigation stack per branch, which is what bottom navigation tabs need.

### Q66. How do you guard routes for authentication in go_router?

A `redirect` callback that returns a login path when the user is not signed in. Pass the auth state as `refreshListenable` so redirects re-run when it changes.

### Q67. How does PopScope work, and why did it replace WillPopScope?

`canPop` declares in advance whether a pop is allowed, and `onPopInvokedWithResult` reports a pop that happened or was blocked. Android's predictive back gesture needs to know before the gesture starts, which an async `onWillPop` callback cannot provide.

### Q68. How are deep links set up?

Android App Links with a verified `assetlinks.json`, and iOS Universal Links with an `apple-app-site-association` file on the domain. The router then maps the incoming path to screens.

### Q69. How do you return a result from a route?

`final result = await Navigator.of(context).push<T>(...)` or `await context.push<T>(...)` with go_router, and the destination calls `pop(result)`. The result is nullable because the user can leave without returning one.

## Data, networking and storage

### Q70. How do you handle JSON serialization?

`json_serializable` or `freezed` for generated, typed models, or hand-written `fromJson` for small models. Decode very large payloads in an isolate to keep the UI thread free.

### Q71. How do you refresh an expired token with dio?

A `QueuedInterceptor` handles 401s one at a time: the first refreshes the token, and later ones see that the token has changed and only retry. Send the refresh and the retries through a separate `Dio` without that interceptor, and log out only if the server rejects the refresh token.

### Q72. Which local storage fits which data?

`shared_preferences` for small settings, `flutter_secure_storage` (Keychain and Keystore) for tokens, and SQLite through `drift` or `sqflite` for structured, queryable data.

### Q73. What does offline-first mean?

The local database is the source of truth: the UI reads from it, and a sync engine reconciles with the server. Writes go to a local outbox that syncs when online, with a conflict strategy.

### Q74. What caching strategies do you know?

Cache-first, network-first, and stale-while-revalidate (show cached, refresh in the background). Use HTTP validators such as `ETag` with `If-None-Match` to avoid downloading unchanged data.

### Q75. Cursor vs offset pagination?

Offset pagination skips or duplicates items when the list changes between pages. A cursor marks a stable position, so it is the better default for feeds.

### Q76. What is an idempotency key?

A unique id sent with a non-idempotent request, such as a payment, so the server can recognise a retry and avoid doing the work twice. Retries are safe only if they reuse the same key, saved before the first send.

### Q77. Why use the repository pattern?

It hides where data comes from, such as API, cache or database, behind one interface. That keeps the UI and business logic independent of data sources and easy to test with fakes.

## Platform integration

### Q78. MethodChannel, EventChannel, BasicMessageChannel?

`MethodChannel` for request and response calls, `EventChannel` for a stream of events from native code, and `BasicMessageChannel` for raw messages with a custom codec. All are asynchronous and serialise messages.

### Q79. What does Pigeon give you?

Type-safe generated APIs on both sides instead of stringly-typed channel calls. Pigeon also has an opt-in native interop mode, still labelled a preview, that generates FFIgen and JNIgen bindings instead of channel code.

### Q80. What are FFI, FFIgen and JNIgen?

`dart:ffi` calls C APIs directly. FFIgen generates bindings for C and Apple (Objective-C, `@objc` Swift) APIs, and JNIgen for Android Java and Kotlin APIs, so Dart can call native code without platform channels, synchronously where appropriate.

### Q81. What does Add-to-App involve?

Embedding a Flutter module in a native app through a `FlutterEngine`, usually pre-warmed for fast first frames, or a `FlutterEngineGroup` for several entry points. Plan for engine memory, shared auth and a typed navigation contract.

### Q82. What do platform views cost?

They embed native views such as maps or web views in the Flutter tree. They add composition overhead and can affect frame performance, so use them only where no Flutter alternative exists.

### Q83. Swift Package Manager or CocoaPods for iOS plugins?

Swift Package Manager, Flutter's default since 3.44. CocoaPods is only a fallback for plugins without SwiftPM support: its trunk has been read-only since 2 December 2026, and Flutter warns when SwiftPM is turned off.

### Q84. What is a federated plugin?

A plugin split into an app-facing package, a platform interface package and separate platform implementation packages. Each platform can be maintained and published independently.

### Q85. What is the Android 16 KB page size requirement?

New apps and updates on Google Play that target Android 15 or higher must support devices with 16 KB memory pages, which means native libraries must be built and aligned for it. Keep the NDK, Android Gradle Plugin and native plugins up to date.

## Architecture and design patterns

### Q86. What are the layers in clean architecture?

Presentation, domain and data. Dependencies point inward: the domain has no Flutter or data-source dependencies, and the data layer implements interfaces the domain defines.

### Q87. MVVM vs MVI?

MVVM exposes observable state and methods from a view model. MVI models user intents as events reduced into one immutable state, which makes the flow stricter and easier to trace; BLoC is close to MVI.

### Q88. Constructor injection or a service locator?

Constructor injection makes dependencies explicit and testable. A service locator such as `get_it` is convenient but hides dependencies; Riverpod providers are compile-checked dependency injection.

### Q89. Give a SOLID example in Flutter.

Dependency inversion: a view model depends on an `AuthRepository` interface, not on a `dio` client. Tests pass a fake, and the data source can change without touching the view model.

### Q90. Feature-first or layer-first folders?

Feature-first groups everything for one feature together, which scales better and maps to team ownership. Layer-first groups by type and becomes hard to navigate in large apps.

### Q91. How do you modularise a large Flutter app?

Split it into local packages per feature and for shared core code, managed with pub workspaces (Dart 3.6) or `melos`. Enforce dependency direction so features do not import each other directly.

### Q92. Result types or exceptions?

A `Result` type makes failure part of the function's signature, so callers have to deal with the failure case to read the value. Exceptions are fine for truly exceptional cases; the important part is one consistent convention.

## Performance

### Q93. What is the frame budget?

About 16.7 ms per frame at 60 Hz and 8.3 ms at 120 Hz. The UI thread and the raster thread each need to finish their part within it.

### Q94. Which build mode do you measure performance in?

Profile mode on a real device, ideally a mid-range Android phone. Debug mode is much slower because of the JIT and assertions, so its numbers are misleading.

### Q95. How do you tell UI-thread jank from raster jank?

The DevTools performance view shows both threads per frame. A slow UI thread points to build or layout work; a slow raster thread points to expensive painting such as `saveLayer`, clips or large images.

### Q96. What does RepaintBoundary do?

It gives a subtree its own layer, so repainting it does not repaint its neighbours, and vice versa. Use it around frequently animating parts, but not everywhere, because each layer costs memory.

### Q97. Why is Opacity expensive and what to use instead?

An `Opacity` widget with a value between 0 and 1 can force an offscreen `saveLayer`. For simple shapes, put the alpha in the colour, which avoids it. For animation use `FadeTransition` or `AnimatedOpacity`: they save rebuilds and repaints, though not the offscreen pass.

### Q98. What are common memory leaks?

Timers, stream subscriptions and running animation controllers that are never stopped, listeners left on longer-lived objects, and singletons holding a `BuildContext` or `State` in a closure. Find them with the DevTools memory view and `leak_tracker` in tests.

### Q99. How do you reduce app size?

Use `--split-debug-info` and `--obfuscate`, rely on icon tree shaking, compress and resize assets, remove unused packages, and use deferred components where they fit. Measure with `--analyze-size`.

### Q100. How do you improve startup time?

Do as little as possible before `runApp`, initialise plugins and SDKs lazily or after the first frame, and avoid synchronous disk work on the main isolate. Measure time to first frame in profile mode.

## Testing

### Q101. Unit vs widget vs integration tests?

Unit tests check logic without Flutter. Widget tests render widgets in a fake environment and are fast. Integration tests run the full app on a device or emulator.

### Q102. `pump` vs `pumpAndSettle`?

`pump` renders one frame, optionally after advancing fake time. `pumpAndSettle` pumps until no frames are scheduled, and times out if something animates forever, such as an indeterminate progress indicator.

### Q103. Why are golden tests flaky, and how do you fix it?

Rendering differs across operating systems and fonts. Generate and compare goldens on one platform in CI, load fonts explicitly, and use a helper such as `alchemist` if the team needs it.

### Q104. mocktail or mockito?

`mocktail` needs no code generation; you call `registerFallbackValue` for custom types used with `any()`. `mockito` generates mocks with `build_runner`.

### Q105. What is Patrol used for?

End-to-end tests that interact with native UI, such as permission dialogs and notifications, which `integration_test` alone cannot reach.

### Q106. How do you test a stream?

`expect(stream, emitsInOrder([...]))` or `expectLater` when you need to await it, with matchers such as `emits`, `emitsError` and `emitsDone`. For BLoC, `blocTest` does this for you.

### Q107. How do you split tests across levels?

Most logic in fast unit tests, key screens and states in widget tests, and a few critical journeys, such as login and checkout, in end-to-end tests on real devices.

## Build, release and CI/CD

### Q108. What are the three build modes?

Debug for development with hot reload and assertions, profile for performance measurement with tracing, and release for users, AOT-compiled and optimised.

### Q109. How do you configure environments?

Flavors (Android product flavors, iOS schemes) for app ids and icons, and `--dart-define` or `--dart-define-from-file` for compile-time configuration such as API URLs.

### Q110. How is signing handled?

Android uses an upload keystore with Play App Signing holding the app signing key. iOS uses certificates and provisioning profiles, often managed in CI with fastlane `match`.

### Q111. What can Shorebird code push update?

Dart code in a released app, and on releases built with Flutter 3.50.2 or newer also pubspec assets, delivered as a patch without a store release. Native code, plugins with native changes, native resources such as icons, and a new Flutter version need a normal store release.

### Q112. What is a staged rollout?

Releasing to a growing percentage of users, such as 1, 10, 50, then 100 percent, while watching crash and business metrics. It limits the impact of a bad release, which cannot be rolled back on installed devices.

### Q113. How do you read crash stack traces from obfuscated builds?

Build with `--split-debug-info` to keep symbols out of the app, then upload those symbol files to the crash reporting service so it can symbolicate traces.

## Security

### Q114. Where should secrets live?

Not in the app. Anything in the binary, including `--dart-define` values, can be extracted. Keep real secrets on the backend and store user tokens in secure storage.

### Q115. What are the trade-offs of certificate pinning?

It blocks man-in-the-middle attacks with rogue certificates, but a certificate rotation without updated pins locks users out. By default don't pin. If a rule demands it, pin public keys you control, include a backup and an expiry, and have a remote way to update or disable pinning.

### Q116. Does obfuscation secure the app?

No. It makes reverse engineering harder and shrinks symbol names, but it does not protect secrets or logic. Treat the client as untrusted.

### Q117. How do you verify the app and device are genuine?

Use platform attestation, Play Integrity on Android and App Attest on iOS, and verify the result on your server. Client-side root or jailbreak checks alone are easy to bypass.

### Q118. What security checks apply to deep links?

Treat every incoming link as untrusted input: validate parameters, never perform a sensitive action directly from a link without confirmation, and use verified App Links and Universal Links so other apps cannot claim your URLs.

### Q119. What should never appear in logs?

Tokens, passwords, full card or identity numbers, and personal data. Use an allow-list of fields in the logger, and strip logs from release builds or send them only to a protected backend.

## Recap

- Lead every answer with one clear sentence, then pause.
- Async is not parallel; only isolates run Dart in parallel.
- Know the current APIs: `PopScope`, `WidgetStateProperty`, `withValues`, `MediaQuery.sizeOf`, `Isolate.run`, dot shorthands, primary constructors.
- Three trees, `canUpdate`, keys and `InheritedWidget` explain most internals questions.
- Constraints go down, sizes go up, the parent sets the position.
- State management answers need a trade-off, not a favourite.
- Measure performance in profile mode on a real mid-range device.
- Mobile releases cannot be rolled back, so use flags, staged rollouts and crash gates.
- Treat the client as untrusted: no secrets in the binary, attestation verified on the server.
