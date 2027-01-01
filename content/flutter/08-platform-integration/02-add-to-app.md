---
title: Add-to-App
summary: Embedding Flutter modules in large native iOS and Android apps, engine lifecycle and cost, engine groups, two-way communication, navigation and rollout.
level: senior
tags: [flutter, add-to-app, flutter-engine, engine-group, pigeon, architecture, ios, android]
checked: 2026-12-23
---

## Overview

**Add-to-App** means embedding Flutter inside an existing native iOS or Android app instead of building the whole app in Flutter. Large companies rarely rewrite a mature app in one go. They add Flutter screen by screen or flow by flow, keep native where it is strong (maps, payments SDKs, deep OS integration), and share new features across platforms.

It is a favourite senior interview topic because it forces you to reason about things a pure Flutter app hides: the cost of a `FlutterEngine`, how many engines to run, who owns navigation, how two codebases communicate, how dependencies collide, and how to roll out and roll back safely across two release processes.

Typical shapes:

| Shape | Example | Engine strategy |
| --- | --- | --- |
| Single full-screen flow | Onboarding, checkout, rating flow | One cached, pre-warmed engine |
| Several independent screens | Wallet, promotions, help centre | Engine group, one engine per screen |
| Partial screen | A Flutter card inside a native home feed | `FlutterFragment` / child `FlutterViewController`, small engine group |
| Flutter shell with native islands | Flutter app hosting native map | Not add-to-app; platform views instead |

## How it works under the hood

### What a FlutterEngine is

A **FlutterEngine** is the full Flutter runtime for one Dart program: a Dart isolate running your code, the framework's widget/element/render trees, the rendering pipeline (Impeller), the platform channels, and the plugin registry. A `FlutterActivity`, `FlutterFragment` or `FlutterViewController` is just a **view host** that attaches a surface and input to an engine.

Separating the two is the core idea of Add-to-App:

- The engine can start **before** any UI exists (pre-warming), so the first frame appears almost instantly.
- The engine can **outlive** the screen (caching), so returning to the flow keeps Dart state.
- On mobile, one engine renders into one view at a time. Two Flutter surfaces visible together need two engines.

### Cost model

Starting an engine is the expensive part:

1. Load the Flutter engine library and the AOT-compiled Dart snapshot.
2. Create the isolate and run `main()`.
3. Build the first widget tree, lay it out and rasterise it.

On a mid-range Android device, a cold engine start plus first frame typically takes a few hundred milliseconds and tens of megabytes of memory. That is why you either pre-warm and cache, or use an engine group.

### Engine groups

A **FlutterEngineGroup** creates engines that share heavy, read-only resources: the loaded engine library, the AOT snapshot (code), the GPU context and font data. Each engine still gets its **own isolate**, so Dart objects, singletons and state are not shared. The Flutter docs describe additional engines in a group as costing on the order of 180 KB, compared with megabytes for a separate standalone engine.

```mermaid
flowchart TD
  G["FlutterEngineGroup"] --> S["Shared: engine library, AOT snapshot, GPU context, fonts"]
  G --> E1["Engine 1: own isolate - Wallet screen"]
  G --> E2["Engine 2: own isolate - Promotions screen"]
  G --> E3["Engine 3: own isolate - Help centre"]
  E1 --> V1["FlutterActivity"]
  E2 --> V2["FlutterFragment in native tab"]
  E3 --> V3["FlutterViewController"]
```

Because isolates do not share memory, anything that must be common across Flutter screens (auth token, user profile, feature flags) should be owned by **native** and read by each engine, or by a shared persistence layer. Do not expect a Dart singleton in engine 1 to be visible in engine 2.

### Reference architecture

```mermaid
flowchart LR
  subgraph Host["Native host app"]
    NAV["Native navigation and coordinators"]
    SVC["Native services: auth, analytics, flags, network"]
    FAC["FlutterEngineFactory: create, warm, cache, register plugins"]
  end
  subgraph Bridge["Bridge contract"]
    PG["Pigeon APIs: HostApi and FlutterApi"]
  end
  subgraph Module["Flutter module"]
    EP["Entrypoints and initial routes"]
    FEAT["Feature screens"]
    ADP["Host adapters: auth, analytics, navigation"]
  end
  NAV --> FAC
  FAC --> EP
  FEAT --> ADP
  ADP --> PG
  PG --> SVC
  PG --> NAV
```

The **bridge contract** is the most important artefact. It is versioned, code-reviewed by both sides, and generated with Pigeon so neither side can drift.

### Integration options

**Android:**

| Option | How | Pros | Cons |
| --- | --- | --- | --- |
| AAR | `flutter build aar` publishes debug/profile/release artefacts to a Maven repo; the host depends on them | Native devs do not need the Flutter SDK; clean versioned artefact | Extra publish step; slower iteration |
| Source | `settings.gradle.kts` applies the module's `.android/include_flutter.groovy`; host depends on `project(":flutter")` | One build, fast iteration, debugging both sides | Every host build needs the Flutter SDK; longer builds |

**iOS:**

| Option | How | Status |
| --- | --- | --- |
| Swift Package | `flutter build swift-package --platform ios` produces a `FlutterNativeIntegration` package plus build scripts; add to Xcode with a scheme pre-action and a run script phase | Current path since Flutter 3.44 |
| CocoaPods | `install_all_flutter_pods` in the host `Podfile` | Maintenance mode; CocoaPods trunk became read-only on 2 December 2026 |
| Prebuilt frameworks | `flutter build ios-framework` producing `App.xcframework`, `Flutter.xcframework` and plugin frameworks | Still in the tool, but only in the legacy guide |

## Code examples

### Dart: multiple entrypoints and initial routes

```dart
import 'dart:ui';

import 'package:flutter/widgets.dart';
import 'package:go_router/go_router.dart';

// Default entrypoint: the full module app.
void main(List<String> args) => runApp(ModuleApp(args: args));

// Extra entrypoints used by engine groups. The pragma stops AOT tree shaking.
@pragma('vm:entry-point')
void walletMain(List<String> args) => runApp(const WalletApp());

class ModuleApp extends StatelessWidget {
  ModuleApp({super.key, required this.args});

  final List<String> args;

  // The host passes the initial route when it starts the engine.
  late final GoRouter _router = GoRouter(
    initialLocation: PlatformDispatcher.instance.defaultRouteName,
    routes: moduleRoutes,
  );

  @override
  Widget build(BuildContext context) => AppShell(routerConfig: _router);
}
```

`AppShell`, `WalletApp` and `moduleRoutes` stand for your own widgets and route table. The important parts are `defaultRouteName` and the `vm:entry-point` pragma.

### Android: a central engine factory

```kotlin
import android.content.Context
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.embedding.engine.FlutterEngineCache
import io.flutter.embedding.engine.FlutterEngineGroup
import io.flutter.embedding.engine.dart.DartExecutor

object FlutterEngines {
    const val CHECKOUT = "checkout_engine"
    private lateinit var group: FlutterEngineGroup

    fun init(context: Context) {
        group = FlutterEngineGroup(context.applicationContext)
    }

    /** Pre-warm the single most important flow, ideally after first native frame. */
    fun prewarmCheckout(context: Context) {
        if (FlutterEngineCache.getInstance().contains(CHECKOUT)) return
        val engine = group.createAndRunEngine(
            FlutterEngineGroup.Options(context.applicationContext)
                .setDartEntrypoint(DartExecutor.DartEntrypoint.createDefault())
                .setInitialRoute("/checkout"),
        )
        // Engines created by the embedding register generated plugins automatically.
        // App-specific Pigeon APIs must be set up on every engine:
        // (application context: the cached engine outlives every activity)
        CheckoutHostApi.setUp(
            engine.dartExecutor.binaryMessenger,
            CheckoutHostApiImpl(context.applicationContext),
        )
        FlutterEngineCache.getInstance().put(CHECKOUT, engine)
    }

    /** Lightweight engine per screen, sharing resources with the group. */
    fun newWalletEngine(context: Context): FlutterEngine =
        group.createAndRunEngine(
            FlutterEngineGroup.Options(context.applicationContext)
                .setDartEntrypoint(
                    DartExecutor.DartEntrypoint(
                        io.flutter.FlutterInjector.instance().flutterLoader().findAppBundlePath(),
                        "walletMain",
                    ),
                )
                .setDartEntrypointArgs(listOf("source=home_tab")),
        )
}
```

Opening a screen with the cached engine:

```kotlin
startActivity(
    FlutterActivity
        .withCachedEngine(FlutterEngines.CHECKOUT)
        .build(this),
)
```

Declare your `FlutterActivity` with `android:exported="false"`. The engine ID and the initial route travel as `Intent` extras, and since Flutter 3.50 release builds ignore them unless the embedding can verify that your own app sent the `Intent`. A non-exported activity is always trusted. An exported one started with plain `startActivity` fails that check on API 33 and lower, so it opens the default route in a new engine, and only in release builds.

Embedding a Flutter fragment in a native tab:

```kotlin
val fragment = FlutterFragment
    .withCachedEngine(FlutterEngines.CHECKOUT)
    .build<FlutterFragment>()

supportFragmentManager.beginTransaction()
    .replace(R.id.flutter_container, fragment, "flutter")
    .commit()
```

When you host a `FlutterFragment` yourself, forward the activity callbacks the docs list (`onPostResume`, `onNewIntent`, `onRequestPermissionsResult`, `onActivityResult`, `onUserLeaveHint`, `onTrimMemory`, back handling), otherwise plugins that need the activity misbehave.

### iOS: engine factory and presenting a screen

```swift
import Flutter
import FlutterPluginRegistrant
import UIKit

@MainActor
final class FlutterEngines {
  static let shared = FlutterEngines()
  private let group = FlutterEngineGroup(name: "rides", project: nil)
  private(set) var checkout: FlutterEngine?

  /// Pre-warm after the first native screen has rendered, not in didFinishLaunching.
  func prewarmCheckout() {
    guard checkout == nil else { return }
    let options = FlutterEngineGroupOptions()
    options.initialRoute = "/checkout"
    let engine = group.makeEngine(with: options)
    GeneratedPluginRegistrant.register(with: engine) // Required for every engine
    CheckoutHostApiSetup.setUp(
      binaryMessenger: engine.binaryMessenger, api: CheckoutHostApiImpl())
    checkout = engine
  }

  func makeWalletEngine() -> FlutterEngine {
    let options = FlutterEngineGroupOptions()
    options.entrypoint = "walletMain"
    options.entrypointArgs = ["source=home_tab"]
    let engine = group.makeEngine(with: options)
    GeneratedPluginRegistrant.register(with: engine)
    return engine
  }
}

// Presenting. One FlutterViewController can be attached to an engine at a time.
@MainActor
func openCheckout(from presenter: UIViewController) {
  FlutterEngines.shared.prewarmCheckout()
  guard let engine = FlutterEngines.shared.checkout else { return }
  let vc = FlutterViewController(engine: engine, nibName: nil, bundle: nil)
  vc.modalPresentationStyle = .fullScreen
  presenter.present(vc, animated: true)
}
```

The generated Pigeon setup type name depends on your definition file; `CheckoutHostApiSetup` follows Pigeon's Swift naming for a `CheckoutHostApi`.

### Returning a result from Flutter to native

Flutter cannot "pop with a result" into a native stack. Define an explicit API in the bridge:

```dart
// pigeons/checkout.dart
import 'package:pigeon/pigeon.dart';

enum CheckoutOutcome { paid, cancelled, failed }

class CheckoutResult {
  CheckoutResult({required this.outcome, this.tripId, this.errorCode});
  CheckoutOutcome outcome;
  String? tripId;
  String? errorCode;
}

@HostApi()
abstract class CheckoutHostApi {
  /// Flutter tells native the flow is finished; native dismisses the container.
  void finish(CheckoutResult result);

  /// Native owns auth; Flutter asks for a fresh token when it needs one.
  @async
  String accessToken();

  void trackEvent(String name, Map<String, Object?> params);
}

@FlutterApi()
abstract class CheckoutFlutterApi {
  /// Native resets the cached engine to a fresh flow before re-showing it.
  void startNewCheckout(String routeWithParams);
}
```

Native implementation of `finish` on Android calls `activity.setResult(...)` and `finish()`; on iOS it dismisses the view controller and calls the coordinator's completion closure. Before reusing a cached engine, native calls `startNewCheckout`, so the user never sees the last session's state.

```mermaid
sequenceDiagram
  participant N as "Native coordinator"
  participant F as "EngineFactory"
  participant E as "Cached FlutterEngine"
  participant D as "Dart checkout flow"
  N->>F: "openCheckout tripDraftId"
  F->>E: "startNewCheckout route with params"
  E->>D: "reset router to checkout start"
  N->>N: "present FlutterViewController or FlutterActivity"
  D->>E: "accessToken via HostApi"
  E->>N: "return token from native auth"
  D->>E: "finish result paid with tripId"
  E->>N: "dismiss container and complete with result"
```

## Pitfalls and interview traps

> [!TRAP]
> "Each Flutter screen should get its own `FlutterEngine`." Separate standalone engines each cost a full runtime in memory and startup time. Use one cached engine for a single flow, or a `FlutterEngineGroup` when you need several independent Flutter surfaces. The opposite mistake is also common: trying to show two Flutter views at once from one engine, which mobile embedders do not support.

> [!TRAP]
> "State is shared between engines in a group." Only code and resources are shared. Each engine has its own isolate, so Riverpod containers, Bloc instances and Dart singletons are separate. Shared state must live in native, in storage, or be synchronised over the bridge.

> [!WARNING]
> A cached engine keeps running when its screen is gone. Timers, streams and polling in Dart continue to consume CPU and battery in the background. Pause work on `AppLifecycleState` changes, and destroy engines you no longer need (`engine.destroy()` on Android, release all references on iOS).

> [!TRAP]
> Pre-warming in `Application.onCreate` or `didFinishLaunchingWithOptions` looks smart but competes with the host app's own cold start, which is usually the most watched metric in the company. Pre-warm lazily: after the first native frame, when the user is one step away from the Flutter flow, or on idle.

> [!WARNING]
> Native dependency conflicts are the number one integration bug. The Flutter module's plugins pull native libraries (Firebase, OkHttp, Play Services, Google Maps SDK) that the host already uses at different versions. Align versions deliberately, prefer plugins that do not pin native versions tightly, and have one owner for the dependency graph.

## Interview questions

### Q1. What is Add-to-App and why would a company choose it over a full rewrite?

**Add-to-App** embeds Flutter screens or flows inside an existing native app. Companies choose it because a full rewrite of a large app is high-risk and freezes feature work for months. With Add-to-App you migrate incrementally, prove Flutter's value on a few flows, share new features across iOS and Android with one team, and keep native where it is strongest: maps, real-time location, payment SDKs, deep OS integrations. The costs are real: two build systems, a bridge contract to maintain, engine memory and startup overhead, and native dependency alignment. It pays off when the shared flows are substantial and the organisation commits to a platform team that owns the integration.

### Q2. How do you create and structure a Flutter module?

`flutter create -t module --org com.example rides_flutter` creates a module whose `.android/` and `.ios/` folders are generated hosts used for running it standalone; they are regenerated and should not be edited or committed. I keep the module as a normal layered Flutter app: entrypoints per flow, a router driven by `PlatformDispatcher.instance.defaultRouteName`, feature packages, and a `host` layer of adapters (auth, analytics, navigation, flags) that talk to native through Pigeon. Native-only code that the module needs goes into a plugin, not into the generated folders. The module should also run standalone with fake host adapters, so Flutter engineers can iterate without building the whole native app.

### Q3. Compare the Android integration options.

The **AAR** option runs `flutter build aar`, which publishes debug, profile and release artefacts into a Maven repository. The host app depends on versioned coordinates. Native engineers do not need the Flutter SDK, builds are faster, and releases are explicit. The **source** option includes the module as a Gradle subproject via `include_flutter.groovy` in `settings.gradle.kts` and `implementation(project(":flutter"))`. It gives one build and fast iteration, but every host build, including CI, needs the Flutter SDK. In practice large teams use source integration on developer machines for the Flutter team and AAR from CI for everyone else, or AAR everywhere with a fast publish pipeline. Also set `abiFilters` to the ABIs Flutter builds (`arm64-v8a`, `armeabi-v7a`, `x86_64`) to avoid a missing `libflutter.so` crash.

### Q4. And the iOS options today?

Since Flutter 3.44 the documented path is **Swift Package Manager**: `flutter build swift-package --platform ios` produces a local `FlutterNativeIntegration` package plus scripts, which you add to Xcode, then add a scheme pre-action and a run-script phase that call the integration script. Optionally Xcode can rebuild the Dart code itself if Flutter is installed on the machine. **CocoaPods** integration with `install_all_flutter_pods` is in maintenance mode, and CocoaPods trunk stopped accepting new pod versions on 2 December 2026, so existing pods still install but vendors stop publishing updates there. **Prebuilt xcframeworks** from `flutter build ios-framework` are legacy. For a new integration I use SwiftPM, and for an existing CocoaPods integration I plan the migration, starting with checking that every plugin ships a `Package.swift`.

### Q5. What does a FlutterEngine cost and how do you hide that cost?

A cold engine loads the engine library and Dart snapshot, creates an isolate, runs `main()`, and renders the first frame. On mid-range Android that is typically a few hundred milliseconds and tens of megabytes. Users see that as a blank or white screen when opening the Flutter flow. To hide it I **pre-warm** the engine: create and run it before the user taps, cache it in `FlutterEngineCache` on Android or hold a reference on iOS, and attach the view only when needed. Pre-warming trades memory for latency, so I only warm the flows users are likely to open, and I warm after the host's first frame rather than during app launch. For flows used rarely, I accept a cold start and show a native placeholder that matches the first Flutter frame.

### Q6. When do you use a single cached engine versus a FlutterEngineGroup?

A **single cached engine** suits one dominant flow, or several screens that are always visited in sequence: one Dart app, one router, shared Dart state, fast warm reuse. Its limit is that only one Flutter view can be shown at a time, and you must reset its state between sessions. A **FlutterEngineGroup** suits several independent Flutter surfaces, especially ones visible at the same time (a Flutter tab plus a Flutter card on a native screen) or in different native stacks. Engines in a group are cheap because they share code and GPU resources, but each has its own isolate, so shared state must come from native or storage. Many apps end up with both: one pre-warmed engine for the critical flow and a group for secondary screens.

### Q7. How do you pass the initial route and arguments into Flutter?

There are three levels. The **initial route** is set when the engine starts: `setInitialRoute` in `FlutterEngineGroup.Options` or `FlutterActivity.withNewEngine().initialRoute(...)` on Android (for a non-exported activity, see above), and `initialRoute` in `FlutterEngineGroupOptions` or `engine.run(withEntrypoint:initialRoute:)` on iOS. Dart reads it from `PlatformDispatcher.instance.defaultRouteName`. **Entrypoint arguments** (`setDartEntrypointArgs`, `entrypointArgs`) arrive in `main(List<String> args)` and suit start-up configuration like environment or source screen. For **anything dynamic or typed**, like a trip draft or a user context, I use a Pigeon call after start, because routes are strings and a cached engine is started only once. With a cached engine, the initial route only applies to the first run, so re-entry always goes through an explicit "start flow" call.

### Q8. How does navigation work between native and Flutter stacks?

Each side owns its own stack. Native presents a container (`FlutterActivity`, `FlutterFragment`, `FlutterViewController`), and inside it Flutter runs its own `Navigator` or `go_router`. Rules I follow: native decides when a Flutter container appears and disappears; Flutter never assumes it is the root; Flutter asks native to navigate to native screens through a host API like `openNativeScreen(route)`; and Flutter signals completion with an explicit `finish(result)` call rather than relying on popping the last route. Back handling must be consistent: on Android, when the Flutter stack is at its root, back should close the container; when a nested route is open, Flutter handles it. A `PopScope` at the module root lets Flutter decide, and predictive back on Android needs testing on both sides of the boundary.

### Q9. How do Flutter and native communicate in a production Add-to-App setup?

Through a **versioned, generated contract**, usually Pigeon. `@HostApi` interfaces expose native capabilities to Flutter: auth tokens, analytics, feature flags, navigation, native SDKs. `@FlutterApi` interfaces let native push events to Flutter: "user logged out", "trip status changed", "start a new flow". Native owns cross-cutting state like the session, so there is one source of truth and engines stay stateless with respect to identity. I keep APIs coarse-grained to limit crossings, make every async call cancellable or time-limited, and set up the APIs in one engine factory so no engine is missing a handler. Changes to the contract go through code review by both the Flutter and native owners, with CODEOWNERS on the definition file.

### Q10. How do plugins behave in an Add-to-App module?

The module's plugins are compiled into the host, and their native code runs in the host process. Three practical issues. First, **registration**: every engine needs its plugins registered; Android does this automatically for engines created by the embedding, while on iOS you call `GeneratedPluginRegistrant.register(with:)` per engine. Second, **activity and lifecycle**: plugins that need an `Activity` (permissions, pickers) only work when the engine is attached to a `FlutterActivity` or a correctly forwarded `FlutterFragment`; a pre-warmed engine with no view cannot show a permission dialog. Third, **native dependency conflicts**: a Firebase or Maps plugin may pull a different SDK version than the host. I keep an allow-list of plugins for the module, prefer plugins that wrap native services through the host instead of bundling their own SDK, and sometimes write a thin plugin that calls the host's existing SDK through the bridge.

### Q11. How do you keep theming and UX consistent between native and Flutter screens?

Treat the design system as data, not as two implementations that drift. A shared token source (colours, typography, spacing, radii) generates Dart `ThemeData`/`ThemeExtension` code and native theme code in the same CI job. Flutter follows the platform's brightness automatically, and the host can pass extra flags like high contrast or a brand variant at engine start. Fonts must be bundled in the module. For transitions, I match native presentation styles: on iOS, present the container with the same modal or push style the native app uses; on Android, use the same activity transitions. The first Flutter frame should look like the native placeholder so the swap is invisible.

### Q12. How do you handle analytics, logging and crash reporting across the boundary?

Use **one pipeline**, owned by native. Flutter sends analytics events through a host API (`trackEvent(name, params)`) so session IDs, user IDs, consent state and batching are identical across native and Flutter screens. Screen views from Flutter routes are reported with the same naming scheme as native screens. Crash reporting is initialised by native; on the Flutter side `FlutterError.onError` and `PlatformDispatcher.instance.onError` forward Dart errors to the same crash SDK, with Dart symbol files uploaded for obfuscated builds. I tag every event and crash with the Flutter module version so issues can be traced to a module release, not just an app release.

### Q13. How do you test and run CI for a hybrid app?

The module has its own full pipeline: analyze, unit and widget tests, goldens, and integration tests running the module standalone with fake host adapters. The bridge has **contract tests**: Pigeon-generated APIs are exercised from both sides, JUnit and XCTest on native implementations, Dart tests with mocked host APIs. The host app has native UI tests (Espresso, XCUITest) that cover entry into and exit from Flutter flows, including results and back navigation. CI publishes versioned module artefacts (AAR to an internal Maven repo, a Swift package for iOS) and the host pins a version, so a broken module build never blocks native teams. Release builds run a smoke test that launches each Flutter entrypoint on real devices.

### Q14. How would you roll out a new Flutter flow that replaces a native one?

Behind a **remote flag** with a native fallback. Phase 1: ship both implementations; the flag routes a small percentage of users to Flutter. Phase 2: compare metrics per cohort: conversion, time to first frame, crash-free sessions, ANRs, memory, support tickets. Phase 3: ramp up gradually and keep the kill switch for at least one or two releases after 100%. Only then delete the native flow. Because a binary cannot be rolled back, the kill switch is the real safety net. I also gate pre-warming behind the same flag, so users who never see the Flutter flow do not pay its memory cost.

### Q15. How do you organise team ownership in an Add-to-App codebase?

I split responsibilities. A **platform team** owns the engine factory, the bridge contract, build integration, dependency alignment, performance budgets and the release process for the module. **Feature teams** own their Flutter screens and the native code their feature needs, but go through the platform team's adapters for auth, analytics and navigation. Contract files have CODEOWNERS from both Flutter and native. Native engineers get a short onboarding on how to open a Flutter flow and read its logs, and Flutter engineers learn the host app's navigation and lifecycle. Without this, Add-to-App degrades into each team creating engines and channels its own way, and memory and crash rates creep up.

> [!SENIOR]
> A senior Add-to-App answer is about budgets and contracts. Set explicit budgets per Flutter entry point (time to first frame, memory added, binary size added) and measure them in CI on real devices. Treat the bridge as a public API with versioning and review. Keep native as the owner of identity, session and navigation, and Flutter screens as stateless guests that ask the host for what they need. Make every Flutter flow reversible with a remote kill switch, and only delete native code after a stable period at full rollout.

## Problem solving

### Problem 1: Choose an engine strategy

A ride-hailing app wants Flutter for: (a) the checkout flow opened after every ride request, (b) a promotions tab in the native bottom bar, (c) a help centre opened about once a month, and (d) a small "rewards progress" card on the native home screen. Memory on low-end Android is tight. Propose an engine strategy.

#### Solution

- **Checkout (a)**: high frequency and latency-sensitive. One pre-warmed engine, created lazily once the user starts searching for a ride (not at app launch), cached and reset with `startNewCheckout` before each use.
- **Promotions tab (b) and rewards card (d)**: can be visible at the same time as native UI and as each other, so they need separate engines. Create both from one `FlutterEngineGroup` with separate entrypoints, so each extra engine is cheap. Create the tab engine when the tab is first selected; create the card engine when the home screen is shown, and destroy it under memory pressure (`onTrimMemory`) with a native placeholder.
- **Help centre (c)**: rare. Cold start from the same engine group on demand, with a native loading placeholder that matches the first frame. Destroy the engine on exit.
- Shared state (user, token, flags) is owned by native and fetched over Pigeon by each engine. Pre-warming and engine creation are behind remote flags so they can be tuned per device class.

### Problem 2: The blank flash

Users report a white flash for about 400 ms when opening the Flutter checkout on Android. List the likely causes and fixes.

#### Solution

1. **Cold engine start**: the engine is created on tap. Fix: pre-warm and cache it, and open with `FlutterActivity.withCachedEngine`.
2. **First frame waits on data**: Dart awaits a network call before building anything. Fix: render a skeleton immediately and load in the background; read cached data first.
3. **Window background mismatch**: the activity theme's window background is white while the app is dark. Fix: set a launch theme that matches the first Flutter frame.
4. **Expensive first build**: large images decoded or heavy JSON parsed synchronously in `initState`. Fix: precache assets during pre-warm, move parsing to `Isolate.run`.
5. Verify with a profile build and Perfetto or DevTools timeline, measuring time from tap to first Flutter frame, not just engine start.

## Recap

- A `FlutterEngine` is the runtime; `FlutterActivity`, `FlutterFragment` and `FlutterViewController` are only view hosts.
- Engine start is expensive: pre-warm and cache critical flows, but after the host's first frame.
- `FlutterEngineGroup` engines share code and GPU resources but not Dart state; each extra engine is cheap.
- Pass the initial route and entrypoint args at engine start; use typed Pigeon calls for dynamic data and for resetting cached engines.
- Native owns navigation between containers, identity and analytics; Flutter returns results through an explicit host API.
- Android integrates via AAR or source; iOS via `flutter build swift-package` since 3.44, with CocoaPods in maintenance mode.
- Register plugins and app APIs on every engine from one factory; align native dependency versions deliberately.
- Roll out behind remote flags with a native fallback, measure per cohort, and keep the kill switch after full rollout.
- Split ownership: a platform team for engines, bridge and build; feature teams for screens.
