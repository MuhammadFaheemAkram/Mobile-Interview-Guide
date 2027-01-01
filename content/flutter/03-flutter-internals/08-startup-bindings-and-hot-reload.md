---
title: Startup, Bindings and Hot Reload
summary: What main and runApp really do, the binding mixins, the first frame, how hot reload works inside the VM, and what each build mode enables.
level: advanced
tags: [flutter, bindings, runapp, startup, hot-reload, build-modes, tree-shaking]
checked: 2026-12-23
---

## Overview

Every Flutter app starts with two lines: `main()` and `runApp(...)`. Behind them sits the **binding**, a singleton that glues the framework to the engine: it receives vsync, pointer events, platform messages and lifecycle changes, and owns the build and pipeline owners that run each frame.

Interviewers ask about this area because it explains a cluster of very practical questions:

- Why do I need `WidgetsFlutterBinding.ensureInitialized()` before initializing Firebase or reading preferences?
- Why does my native splash screen stay up, and how do I control when the first frame appears?
- Why did hot reload not pick up my change, and why did `initState` not run again?
- What is actually different between debug, profile and release builds?

## How it works under the hood

### From main to the first frame

```mermaid
flowchart TD
  A["Embedder starts engine and root isolate"] --> B["Dart main runs"]
  B --> C["WidgetsFlutterBinding.ensureInitialized: create binding singleton"]
  C --> D["Optional async setup: plugins, config, storage"]
  D --> E["runApp: wrap app in a View for the implicit FlutterView"]
  E --> F["scheduleAttachRootWidget: create root element and render view"]
  E --> G["scheduleWarmUpFrame: draw first frame without waiting for vsync"]
  F --> H["First build, layout, paint, composite"]
  G --> H
  H --> I["First frame rasterized"]
  I --> J["Embedder removes the native launch screen"]
```

`runApp` is short. Simplified from the framework:

```dart
void runApp(Widget app) {
  // Creates the binding if it does not exist yet; returns the singleton.
  final WidgetsBinding binding = WidgetsFlutterBinding.ensureInitialized();
  // Wraps the app in a View widget bound to the platform's default window,
  // then attaches it as the root of the element tree and draws a first frame.
  binding
    ..scheduleAttachRootWidget(binding.wrapWithDefaultView(app))
    ..scheduleWarmUpFrame();
}
```

- **`wrapWithDefaultView`** puts your widget inside a `View` widget for the platform's implicit `FlutterView`. The `View` creates the `RenderView`, the root of the render tree, and its `PipelineOwner`. (Multi-view apps, such as desktop apps with several windows, manage several views explicitly.)
- **`scheduleAttachRootWidget`** creates the root element (`RootElement` for a `RootWidget`) owned by the binding's `BuildOwner` and mounts your tree under it.
- **`scheduleWarmUpFrame`** runs a frame immediately rather than waiting for the next vsync, so the first frame appears as soon as possible.

Calling `runApp` again replaces the root widget: the new widget is reconciled against the old root like any rebuild.

### The binding and its mixins

`WidgetsFlutterBinding` is a concrete class built entirely from mixins:

```dart
class WidgetsFlutterBinding extends BindingBase
    with
        GestureBinding,
        SchedulerBinding,
        ServicesBinding,
        PaintingBinding,
        SemanticsBinding,
        RendererBinding,
        WidgetsBinding {
  static WidgetsBinding ensureInitialized() {
    if (WidgetsBinding._instance == null) {
      WidgetsFlutterBinding();
    }
    return WidgetsBinding.instance;
  }
}
```

`BindingBase`'s constructor calls `initInstances()`, and each mixin overrides it and calls `super.initInstances()`, so every layer initializes in mixin order. Each mixin also registers its debug **service extensions** (the hooks DevTools and the tool use).

| Mixin | Responsibility | Key members |
|---|---|---|
| `GestureBinding` | Receives pointer data from the engine, runs hit tests, dispatches events, owns the gesture arena | `pointerRouter`, `gestureArena`, `hitTestInView` |
| `SchedulerBinding` | Frame scheduling and phases, transient and post-frame callbacks, task priorities, current lifecycle state | `scheduleFrame`, `addPostFrameCallback`, `schedulerPhase`, `lifecycleState` |
| `ServicesBinding` | Platform messaging, system channels, lifecycle messages, keyboard, restoration, license registry | `defaultBinaryMessenger`, `keyboard`, `restorationManager` |
| `PaintingBinding` | Image cache and image decoding, system font changes | `imageCache`, `instantiateImageCodecWithSize` |
| `SemanticsBinding` | Accessibility features and semantics enablement | `accessibilityFeatures`, `ensureSemantics` |
| `RendererBinding` | Pipeline owners and render views, the render part of `drawFrame`, first frame control | `rootPipelineOwner`, `deferFirstFrame`, `allowFirstFrame` |
| `WidgetsBinding` | `BuildOwner`, root element, observers, route and app lifecycle messages, the full `drawFrame` | `buildOwner`, `rootElement`, `addObserver` |

```mermaid
flowchart LR
  E["Engine via PlatformDispatcher"] -->|"pointer data"| G["GestureBinding"]
  E -->|"begin frame, draw frame"| S["SchedulerBinding"]
  E -->|"platform messages, lifecycle"| SV["ServicesBinding"]
  S --> W["WidgetsBinding.drawFrame"]
  W --> B["BuildOwner: build"]
  W --> R["RendererBinding: layout, paint, composite"]
  R -->|"Scene"| E
```

Tests use different bindings: `TestWidgetsFlutterBinding.ensureInitialized()` in unit tests that touch services, `AutomatedTestWidgetsFlutterBinding` (fake time, used by `testWidgets`) and `IntegrationTestWidgetsFlutterBinding` for `integration_test` on devices.

### When you must call ensureInitialized yourself

`runApp` calls it for you. You need to call it explicitly when you use anything that relies on the binding **before** `runApp`:

- Plugins and platform channels: `Firebase.initializeApp()`, `SharedPreferences.getInstance()`, `path_provider`, secure storage, reading build flavor info from native code.
- `SystemChrome.setPreferredOrientations` or `SystemChrome.setSystemUIOverlayStyle` before the first frame.
- Image cache configuration, or anything touching `ServicesBinding.instance`.
- Calling `deferFirstFrame` before `runApp`.

Without it, the first platform call fails with an error telling you the binding has not been initialized, because there is no binary messenger to send the message.

Background isolates are separate: they have no binding. To use platform channels from a background isolate, pass `RootIsolateToken.instance` from the main isolate and call `BackgroundIsolateBinaryMessenger.ensureInitialized(token)` in the background isolate.

> [!TRAP]
> Calling `ensureInitialized()` in one zone and `runApp` inside `runZonedGuarded` produces a "zone mismatch" warning, and errors may be reported to the wrong handler. Either do everything inside the guarded zone, or (preferred today) skip the custom zone and use `FlutterError.onError` for framework errors plus `PlatformDispatcher.instance.onError` for uncaught asynchronous errors.

### The first frame, splash screens and deferring the first frame

The native launch screen (the iOS `LaunchScreen` storyboard, the Android launch theme or Android 12+ splash screen) is shown by the OS before any Dart code runs. The Flutter embedder keeps it until Flutter has rendered its **first frame**, then removes it. So **startup time to first frame** is: process start, engine initialization, Dart isolate start, everything awaited in `main` before `runApp`, then the first build, layout, paint and raster.

Consequences:

- Every `await` before `runApp` extends the splash. Keep it to work the first screen truly needs.
- If you call `runApp` early and show a Flutter-drawn loading screen, the native splash disappears sooner and you control the transition.
- To keep the native splash until async work is done without blocking `runApp`, use **`deferFirstFrame()`** and **`allowFirstFrame()`**: frames are produced but not sent to the engine until allowed.

```dart
Future<void> main() async {
  final binding = WidgetsFlutterBinding.ensureInitialized();
  binding.deferFirstFrame(); // Native splash stays up.

  runApp(const AppRoot()); // Tree builds; frames are not shown yet.

  try {
    await AppBootstrap.loadEssentials(); // Remote config, session restore.
  } finally {
    // Always release it: if loading throws, the splash must not stay forever.
    binding.allowFirstFrame(); // First frame goes to the engine; splash is removed.
  }
}
```

The future `WidgetsBinding.instance.waitUntilFirstFrameRasterized` completes when the first frame has been rasterized, useful for startup metrics. `flutter run --trace-startup --profile` writes a startup timing summary, including time to first frame, for local measurement.

> [!SENIOR]
> In a large app, startup work tends to creep into `main`. A senior approach is to classify every initializer as "blocking first frame", "needed for first interaction" or "can be lazy", measure time to first frame in CI on a reference device, and move non-critical work (analytics, remote config refresh, prefetching) after the first frame with `addPostFrameCallback` or a low-priority task. In Add-to-App, pre-warming a `FlutterEngine` at native app start hides most of the engine and isolate startup cost from the user.

### Hot reload: what really happens

Hot reload works only in **debug mode**, because it needs the Dart VM's JIT and its ability to load new code into a running isolate.

```mermaid
sequenceDiagram
  participant Dev as Developer
  participant Tool as flutter tool
  participant FS as Frontend server
  participant VM as Dart VM on device
  participant FW as Flutter framework
  Dev->>Tool: save file, press r
  Tool->>FS: recompile changed libraries
  FS-->>Tool: incremental kernel delta
  Tool->>VM: sync delta to device file system
  Tool->>VM: reloadSources via VM service
  VM->>VM: load new kernel, swap class and function definitions, keep heap
  VM-->>Tool: reload accepted or rejected
  Tool->>FW: call reassemble service extension
  FW->>FW: reassemble: State.reassemble, mark all elements dirty
  FW->>FW: rebuild, relayout, repaint next frame
```

1. The `flutter` tool tracks which Dart files changed and asks the **frontend server** (the incremental Dart compiler) to recompile only the affected libraries into a **kernel delta**.
2. The delta is synced to the device and the tool asks the VM, through the **VM service protocol**, to **reload sources**.
3. The VM loads the new kernel into the running isolate. Function bodies and class definitions are replaced; **existing objects on the heap keep their field values**. The VM validates the change and rejects reloads it cannot apply safely.
4. The tool calls the framework's **reassemble** service extension. `BindingBase.reassembleApplication` walks the element tree, calls `State.reassemble` on every state, marks every element dirty, and marks render objects for layout and paint.
5. The next frame rebuilds the whole tree with the **new `build` methods** and the **old state**.

That is why your `build` changes appear instantly while counters, text field contents and navigation stacks are preserved.

What hot reload does **not** pick up, and why:

| Change | Why hot reload misses it | What to do |
|---|---|---|
| Code in `initState`, constructors of existing objects, or `main()` | That code already ran; reload only rebuilds | Hot restart, or trigger the code path again |
| Initializers of global variables and static fields | They are treated as state: already initialized values are kept (changed `const` values do reload) | Hot restart |
| Changing an enum to a class or a class to an enum | The VM cannot convert existing instances | Hot restart |
| Changing generic type parameters of a class | Existing instances' type arguments cannot be migrated | Hot restart |
| Native code (Kotlin, Swift, Objective-C, Gradle, Podfile, Package.swift, manifest, Info.plist) | Not Dart; needs a native rebuild | Full restart (stop and run again) |
| New dependencies in `pubspec.yaml` | Packages must be resolved first; plugins also add native code | `flutter pub get`, then hot reload for pure Dart packages; full restart for plugins with native code |
| Errors that prevent compilation | The reload is rejected | Fix and reload again |

### Hot reload vs hot restart vs full restart

| | Hot reload | Hot restart | Full restart |
|---|---|---|---|
| Speed | Sub-second typically | A few seconds | Native build time |
| Dart state | Preserved | Lost: isolate restarted, `main` runs again | Lost |
| Native state | Preserved | Preserved: the native app process keeps running | Lost |
| Picks up | Changed Dart code in methods, new widgets | All Dart changes, including globals, statics, enums | Everything, including native code and plugins |
| Requires | Debug mode (JIT) | Debug mode | Any mode |

> [!TRAP]
> "Hot restart restarts the app." It restarts the **Dart isolate**, not the native process. Native singletons, plugin state held on the platform side, open native connections and native caches survive a hot restart. Bugs that "go away after a full restart" are often native-side state.

### Build modes

| | Debug | Profile | Release |
|---|---|---|---|
| Compilation | JIT (kernel run by the VM) | AOT to native machine code | AOT to native machine code |
| Asserts | Enabled | Disabled | Disabled |
| Hot reload | Yes | No | No |
| VM service and service extensions | All, including debug painting and the widget inspector | Enabled for performance tracing: timeline, performance overlay, frame timings | Disabled |
| Performance | Slow; not representative | Close to release, plus tracing overhead | Fastest |
| Devices | Simulators, emulators and devices | Real devices (the iOS Simulator cannot run it, and emulator numbers mean nothing) | Devices and stores |
| Typical use | Development | Measuring performance, DevTools profiling | Shipping |
| Constant | `kDebugMode` | `kProfileMode` | `kReleaseMode` |

On Android the AOT output is a native library (`libapp.so`) alongside the engine; on iOS it is an `App.framework`. Release builds can also be **obfuscated** with `--obfuscate --split-debug-info=<dir>`, which keeps symbol files outside the binary so stack traces can be symbolized later.

> [!TRAP]
> "Debug is just slower release." Debug runs JIT-compiled code with asserts and extra checks, and differs in behaviour as well as speed: asserts that throw in debug are silent in release, and timing-dependent bugs may appear only in one mode. Always measure performance in profile mode and test release builds before shipping.

### Tree shaking

AOT compilation is **whole-program**: the compiler starts from `main` and every other entry point, performs type flow analysis, and **removes code that is unreachable**. This is tree shaking. It is why:

- Flutter does not support `dart:mirrors`: reflection would make any code potentially reachable and defeat tree shaking. Code generation (`json_serializable`, `freezed`, `riverpod_generator`) is used instead.
- Code under `if (kDebugMode) { ... }` is removed from release builds, because the constant folds to false.
- `assert(...)` bodies are removed from profile and release.
- **Icon fonts are tree shaken** in release: only glyphs actually referenced by `const IconData` are kept, which requires icons to be constant. `--no-tree-shake-icons` turns this off if you build `IconData` dynamically.
- Unused packages and unused parts of packages add little to the binary, but anything referenced from a reachable path, including via global registries and plugin registration, stays.

Related: **deferred imports** (`import 'package:feature/feature.dart' deferred as feature;` then `await feature.loadLibrary()`) split code into separately loadable units. They are used for deferred components on Android (Play Feature Delivery) and for code splitting on the web.

## Code examples

### A production-style main

```dart
import 'dart:async';
import 'dart:ui';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

Future<void> main() async {
  // Needed because we call platform channels before runApp.
  final binding = WidgetsFlutterBinding.ensureInitialized();

  // Framework errors: build, layout, paint, gesture callbacks.
  FlutterError.onError = (details) {
    FlutterError.presentError(details); // Keep console output in debug.
    CrashReporter.record(details.exception, details.stack);
  };

  // Uncaught async errors that escape the framework.
  PlatformDispatcher.instance.onError = (error, stack) {
    CrashReporter.record(error, stack);
    return true; // Handled.
  };

  await SystemChrome.setPreferredOrientations([DeviceOrientation.portraitUp]);

  // Only what the first screen needs blocks the first frame. load() must time out
  // and fall back to defaults: if it throws here, runApp never runs.
  final config = await AppConfig.load();

  runApp(App(config: config));

  // Non-critical work after the first frame has been built.
  binding.addPostFrameCallback((_) {
    unawaited(Analytics.start());
    unawaited(RemoteConfig.refreshInBackground());
  });

  if (kProfileMode) {
    await binding.waitUntilFirstFrameRasterized;
    debugPrint('First frame rasterized');
  }
}
```

### Making code hot-reload friendly

```dart
// Global with an initializer: changing 42 to 43 and hot reloading has
// no effect, because the already-initialized value is kept as state.
int maxRetries = 42;

// A getter is code, so a hot reload picks up the new value immediately.
int get maxRetriesFromCode => 43;

class _SettingsState extends State<Settings> {
  late List<String> _items;

  @override
  void initState() {
    super.initState();
    _items = buildItems(); // Hot reload does not rerun this.
  }

  @override
  void reassemble() {
    super.reassemble();
    // Debug only: recompute derived data so edits to buildItems show up
    // on hot reload without a restart.
    _items = buildItems();
  }

  @override
  Widget build(BuildContext context) {
    return Column(children: [for (final item in _items) Text(item)]);
  }
}
```

### Using platform channels from a background isolate

```dart
import 'dart:isolate';

import 'package:flutter/services.dart';

Future<ParsedData> parseInBackground() {
  final token = RootIsolateToken.instance!; // Only available on the root isolate.
  return Isolate.run(() async {
    // Gives this isolate a binary messenger so plugins and channels work.
    BackgroundIsolateBinaryMessenger.ensureInitialized(token);
    final raw = await const MethodChannel('com.example/storage').invokeMethod<String>('read');
    return heavyParse(raw ?? '');
  });
}
```

## Pitfalls and interview traps

> [!TRAP]
> "I changed a global variable's initial value and hot reload ignored it, so hot reload is broken." Global and static variables are state that was already initialized; hot reload keeps it. (A changed `const` value does reload, because it is treated as an alias, not as state.) Hot restart reruns `main` and reinitializes globals. Knowing which changes need a restart is the expected answer.

> [!TRAP]
> "Profile my app in debug mode with DevTools." Debug mode numbers are meaningless for performance: JIT, asserts and debug checks dominate. Use profile mode on a real device.

> [!WARNING]
> Long `await` chains before `runApp` keep the native splash up and directly increase time to first frame. Measure them, and move anything non-essential after the first frame.

## Interview questions

### Q1. What does runApp do?

It ensures the binding exists (`WidgetsFlutterBinding.ensureInitialized()`), wraps your widget in a `View` for the platform's default window, attaches it as the root of the element tree under a root element owned by the binding's `BuildOwner`, and schedules a warm-up frame so the first frame is produced immediately without waiting for vsync. Calling it again replaces the root widget.

### Q2. What is the binding and which mixins make up WidgetsFlutterBinding?

The binding is the singleton glue between the framework and the engine. `WidgetsFlutterBinding` extends `BindingBase` with `GestureBinding` (pointer events, hit testing, gesture arena), `SchedulerBinding` (frames and callbacks), `ServicesBinding` (platform messages, lifecycle, keyboard, restoration), `PaintingBinding` (image cache), `SemanticsBinding` (accessibility), `RendererBinding` (pipeline owners, render views, layout and paint) and `WidgetsBinding` (build owner, root element, observers). Each mixin initializes in order through `initInstances`.

### Q3. When do you need to call WidgetsFlutterBinding.ensureInitialized() yourself?

When anything before `runApp` needs the binding: plugin and platform channel calls (Firebase initialization, shared preferences, path provider, secure storage), `SystemChrome` settings, `deferFirstFrame`, or service bindings like the image cache. `runApp` calls it internally, so it is only needed when work happens earlier.

### Q4. How does the native splash screen relate to Flutter's first frame?

The OS shows the native launch screen before Dart starts. The Flutter embedder keeps it until Flutter renders its first frame, then removes it. So everything awaited before `runApp`, plus the first build, layout and raster, is time on the splash. You can show a Flutter loading screen earlier by calling `runApp` sooner, or deliberately hold the splash with `deferFirstFrame` and `allowFirstFrame`.

### Q5. How does hot reload work?

The tool recompiles only the changed libraries into an incremental kernel delta with the frontend server, syncs it to the device and asks the Dart VM through the VM service to reload sources. The JIT VM swaps in new function and class definitions while keeping existing heap objects. The tool then triggers the framework's reassemble, which calls `State.reassemble`, marks every element dirty and rebuilds on the next frame with new code and old state.

### Q6. Why is state preserved on hot reload, and why does initState not run again?

Because the heap is not reset: the same `State` objects with the same field values survive, and the element tree is rebuilt, not recreated. `initState` only runs when an element is first mounted, and reassembly does not remount elements. Changes to `initState` take effect for newly created states, or after a hot restart.

### Q7. Which changes require hot restart or a full restart?

Hot restart: changes to global variable or static field initializers, `main`, enum-to-class or class-to-enum changes, generic type parameter changes on classes, and anything whose effect depends on code that already ran at startup. Full restart: native code or configuration changes (Kotlin, Swift, Gradle, Podfile or Swift Package Manager setup, manifest, Info.plist) and adding plugins with native parts.

### Q8. What is the difference between hot reload, hot restart and a full restart?

Hot reload swaps code into the running isolate and keeps Dart state. Hot restart recompiles and restarts the Dart isolate, rerunning `main`, so Dart state is lost but the native process and its state remain. A full restart rebuilds and relaunches the native app, resetting everything. Only the first two need debug mode.

### Q9. Compare debug, profile and release modes.

Debug: JIT, asserts on, all service extensions, hot reload, slow, runs on simulators and emulators. Profile: AOT, asserts off, service protocol kept for tracing and DevTools performance tools, run on real devices (the iOS Simulator supports only debug), used to measure performance. Release: AOT, asserts off, no service protocol, fully optimized and tree shaken, optionally obfuscated, used for shipping. The `kDebugMode`, `kProfileMode` and `kReleaseMode` constants let code branch at compile time.

### Q10. What is tree shaking and how does it affect how you write code?

The AOT compiler analyses the whole program from its entry points and removes unreachable code. It is why reflection via `dart:mirrors` is unavailable and code generation is used instead, why `if (kDebugMode)` blocks vanish from release builds, and why icon fonts are reduced to the glyphs referenced by constant `IconData`. Dynamic icon construction needs `--no-tree-shake-icons`.

### Q11. How would you reduce time to first frame?

Measure first, with `--trace-startup` in profile mode and production metrics. Then: minimize work awaited before `runApp`, initialize plugins lazily, move analytics and remote config after the first frame, keep the first screen's build light (no synchronous parsing, small images decoded at size), avoid shader-heavy effects on the first screen, and in Add-to-App pre-warm the engine. Consider deferred imports for large rarely used features.

### Q12. How do you use platform channels from a background isolate?

Capture `RootIsolateToken.instance` on the root isolate, pass it into the background isolate, and call `BackgroundIsolateBinaryMessenger.ensureInitialized(token)` there. After that, `MethodChannel` calls, including those plugins make through the default binary messenger, work from that isolate. Messages started by native code, such as event channels, still reach only the root isolate. Without it, background isolates have no binding and channel calls fail.

> [!SENIOR]
> A good closing point for startup questions: "time to first frame" and "time to first meaningful interaction" are different metrics. Optimizing the first hides the native splash quickly; optimizing the second means the first screen is actually usable. Track both, because a fast first frame that shows a spinner for three seconds is not a fast app.

## Recap

- `runApp` = ensure binding, wrap in a `View`, attach root widget, schedule a warm-up frame.
- `WidgetsFlutterBinding` = Gesture, Scheduler, Services, Painting, Semantics, Renderer and Widgets bindings.
- Call `ensureInitialized` yourself whenever platform channels or bindings are used before `runApp`.
- The native splash stays until the first Flutter frame; `deferFirstFrame` and `allowFirstFrame` control it.
- Hot reload: incremental kernel compile, VM reloads code keeping the heap, framework reassembles and rebuilds.
- `initState`, `main`, global and static initializers are not rerun by hot reload; enum and generic shape changes need a restart; native changes need a full restart.
- Hot restart restarts the Dart isolate only; native state survives.
- Debug is JIT with asserts; profile and release are AOT; measure performance in profile on devices.
- Tree shaking removes unreachable code, debug-only branches and unused icon glyphs; no `dart:mirrors`.
