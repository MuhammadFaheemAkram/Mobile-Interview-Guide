---
title: Memory & App Size
summary: Finding and fixing memory leaks, image and list memory, bounded caches, and cutting download size with size analysis, split builds, tree shaking, deferred loading, obfuscation and proper iOS measurement.
level: advanced
tags: [flutter, memory, leaks, devtools, app-size, release]
checked: 2026-12-23
---

## Overview

Memory and size problems rarely show up in a demo. They show up as out-of-memory crashes on 3 GB Android phones after twenty minutes of use, as iOS killing your app in the background, and as install conversion dropping because the download crossed a cellular limit. Interviewers ask about them to see whether you have operated an app at scale:

- **Memory**: how Dart memory works, what a leak looks like in Flutter, how to find one with DevTools and `leak_tracker`, and why images dominate.
- **App size**: how to measure it correctly per platform, what makes a Flutter app big, and which levers actually move the number.

## How it works under the hood

### Where a Flutter app's memory lives

| Region | What lives there | Seen in |
| --- | --- | --- |
| Dart heap | Your objects: widgets, elements, state, models, closures | DevTools Memory view |
| External / native memory owned by Dart objects | Decoded images, typed data backed by native buffers, platform resources | DevTools as "external", platform profilers |
| Engine and GPU memory | Textures, layer caches, Impeller resources, raster caches | Android Studio profiler, Xcode Instruments, `dumpsys meminfo` |
| Native platform code | Plugins, SDKs, native views such as maps and WebViews | Platform profilers |

The Dart VM uses a **generational garbage collector**: a fast scavenger for short-lived objects (most widgets die young) and a mark-sweep/compact collector for the old generation. GC frees anything unreachable, so in Dart a **leak** means an object is still **reachable** after it should be gone, usually from a long-lived root: a static field, a singleton, a global stream, a timer, a platform callback, or a listener registered on something that outlives you.

### Common leak shapes in Flutter

- A `StreamSubscription`, `Timer`, running `AnimationController`, or listener on a longer-lived `ChangeNotifier` that is never cancelled, disposed or removed. The callback closure captures the `State`, and with it everything its fields and its widget reference. (An undisposed controller held only by its own `State` is collected with it; dispose it anyway, because you rarely control who else listens to it.)
- A singleton or service holding a `BuildContext` (which keeps the element subtree alive), a `State`, or a callback from a screen.
- Caches with no bound (a `Map` of decoded images, responses or view models keyed by ID).
- Navigation stacks that grow forever (pushing instead of replacing in a loop).
- Native resources: a platform view, player or database handle that is never released.

### Image memory

A decoded image costs **width x height x 4 bytes** (RGBA), independent of the compressed file size. A 4000 x 3000 photo is 12 megapixels, so about **48 MB** decoded, even if the JPEG is 2 MB. Ten such thumbnails in a grid can exhaust a low-end device. The `ImageCache` keeps decoded images (default up to 1000 images or 100 MB), and images currently on screen are held as "live" images on top of that.

### What makes a Flutter app big

- The **engine** (native library per ABI) and the **AOT-compiled Dart code** (`libapp.so` on Android, `App.framework` on iOS): a fixed baseline plus your code and packages.
- **Assets**: images, fonts, Lottie and Rive files, JSON, localisation files.
- **Native dependencies** of plugins: SDKs such as maps, analytics, payments and ML models often dwarf the Flutter code.
- Multiple **ABIs** in one fat APK.

## Code examples

### Dispose discipline in a State

```dart
import 'dart:async';

import 'package:material_ui/material_ui.dart';

class ChatInput extends StatefulWidget {
  const ChatInput({super.key, required this.typingEvents, required this.onSend});

  final Stream<bool> typingEvents;
  final ValueChanged<String> onSend;

  @override
  State<ChatInput> createState() => _ChatInputState();
}

class _ChatInputState extends State<ChatInput> with SingleTickerProviderStateMixin {
  final _text = TextEditingController();
  final _focus = FocusNode();
  late final AnimationController _pulse = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 600),
    value: 1, // fully visible until someone types
  );
  StreamSubscription<bool>? _typingSub;
  Timer? _draftTimer;

  @override
  void initState() {
    super.initState();
    // If the parent can pass a new stream, resubscribe in didUpdateWidget.
    _typingSub = widget.typingEvents.listen((typing) {
      if (typing) {
        _pulse.repeat(reverse: true);
      } else {
        _pulse.value = 1; // setting the value also stops the animation
      }
    });
    _text.addListener(_scheduleDraftSave);
  }

  void _scheduleDraftSave() {
    _draftTimer?.cancel();
    _draftTimer = Timer(const Duration(seconds: 2), () {
      // Save draft; the timer is cancelled in dispose, so this never runs after it.
    });
  }

  @override
  void dispose() {
    // Stop callbacks first, then dispose what this State created.
    _draftTimer?.cancel();
    _typingSub?.cancel();
    _text.removeListener(_scheduleDraftSave);
    _pulse.dispose();
    _focus.dispose();
    _text.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        Expanded(child: TextField(controller: _text, focusNode: _focus)),
        FadeTransition(
          opacity: _pulse,
          child: IconButton(
            icon: const Icon(Icons.send),
            onPressed: () => widget.onSend(_text.text),
          ),
        ),
      ],
    );
  }
}
```

A rule of thumb for reviews: everything you **create** in a `State` you **dispose**; everything you **listen** to you **cancel**; anything you **add** a listener to you **remove** it from, unless you also own and dispose that object.

### Catching leaks in tests with leak_tracker

```dart
// test/flutter_test_config.dart
import 'dart:async';

import 'package:leak_tracker_flutter_testing/leak_tracker_flutter_testing.dart';

FutureOr<void> testExecutable(FutureOr<void> Function() testMain) async {
  // Objects created in testWidgets (controllers, notifiers, focus nodes...) must
  // now be disposed. Leaks are reported at the end of each test file.
  LeakTesting.enable();
  // Off by default and experimental: also check they are garbage collected.
  LeakTesting.settings = LeakTesting.settings.withTracked(experimentalAllNotGCed: true);
  await testMain();
}
```

`leak_tracker` reports three kinds of problems: objects **not disposed** before being garbage collected, objects **not GCed** after disposal (something still references them), and objects **GCed late**. The Flutter framework itself runs its tests this way. To adopt it gradually on a large codebase, ignore known leaking classes with `LeakTesting.settings.withIgnored(classes: [...])`. A single test can opt out through the `experimentalLeakTesting` parameter of `testWidgets`, which is documented as experimental.

### A bounded LRU cache

```dart
import 'dart:collection';

/// Least-recently-used cache with a hard size limit.
/// LinkedHashMap keeps insertion order, so the first key is the least recently used.
final class LruCache<K, V extends Object> {
  LruCache(this.maxEntries) : assert(maxEntries > 0);

  final int maxEntries;
  final _map = LinkedHashMap<K, V>();

  V? get(K key) {
    final value = _map.remove(key);
    if (value != null) _map[key] = value; // move to most-recently-used position
    return value;
  }

  void put(K key, V value) {
    _map.remove(key);
    _map[key] = value;
    if (_map.length > maxEntries) {
      _map.remove(_map.keys.first); // evict the least recently used entry
    }
  }

  void clear() => _map.clear();

  int get length => _map.length;
}
```

For caches whose entries vary greatly in size (images, response bodies), bound by **bytes**, not count. For "keep it if someone else still uses it" semantics, `WeakReference` and `Finalizer` from `dart:core` let a cache hold entries without keeping them alive.

### Tuning the image cache and decode sizes

```dart
import 'package:material_ui/material_ui.dart';

void configureImageCache({required bool lowMemoryDevice}) {
  final cache = PaintingBinding.instance.imageCache;
  // Defaults are 1000 images / 100 MB. Lower on constrained devices,
  // raise for galleries where re-decoding would cause jank.
  cache.maximumSizeBytes = (lowMemoryDevice ? 50 : 150) << 20;
}

/// Respond to OS memory warnings by dropping what can be rebuilt.
final class MemoryPressureObserver with WidgetsBindingObserver {
  MemoryPressureObserver(this.responses);
  final LruCache<String, Object> responses;

  @override
  void didHaveMemoryPressure() {
    // The framework has already called imageCache.clear() for this signal.
    // clearLiveImages() would free nothing: widgets still hold those images.
    responses.clear(); // your own caches are your job
  }
}

class Avatar extends StatelessWidget {
  const Avatar({super.key, required this.url});
  final String url;

  @override
  Widget build(BuildContext context) {
    final px = (40 * MediaQuery.devicePixelRatioOf(context)).round();
    // Assumes square avatars; exact width and height would distort other shapes.
    // ResizeImage decodes at display size: 40 dp at 3x is 120 x 120 px, about 58 KB decoded.
    return CircleAvatar(
      radius: 20,
      backgroundImage: ResizeImage(NetworkImage(url), width: px, height: px),
    );
  }
}
```

Register the observer with `WidgetsBinding.instance.addObserver(...)` at startup. Reacting to memory warnings reduces the chance of the system killing the app for using too much memory.

### Measuring and shrinking app size

```bash
# Size analysis needs a single target platform. Produces a JSON breakdown
# you open in DevTools > App Size to see Dart packages, assets and native libs.
# It cannot be combined with --split-debug-info.
flutter build appbundle --analyze-size --target-platform android-arm64
flutter build apk --analyze-size --target-platform android-arm64
flutter build ios --analyze-size

# Ship an App Bundle to Play: the store generates per-ABI, per-density splits.
flutter build appbundle --release

# Sideloaded or non-Play distribution: one APK per ABI instead of one fat APK.
flutter build apk --release --split-per-abi

# Obfuscate Dart symbols and move debug info out of the binary.
# Keep the symbols directory per release to symbolicate crash stack traces.
flutter build appbundle --release \
  --obfuscate --split-debug-info=build/symbols/1.4.0+120

# Symbolicate an obfuscated stack trace later.
flutter symbolize -i crash.txt -d build/symbols/1.4.0+120/app.android-arm64.symbols
```

```kotlin
// android/app/build.gradle.kts (Kotlin DSL), release build type
// Flutter already turns both flags on for release builds; shown here explicitly.
android {
    buildTypes {
        release {
            isMinifyEnabled = true      // R8 shrinks and optimises Kotlin/Java code
            isShrinkResources = true    // removes unused Android resources
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }
}
```

### Deferred imports

```dart
// Rarely used, heavy feature: loaded only when the user opens it.
import 'package:my_app/features/reports/reports_screen.dart' deferred as reports;
import 'package:material_ui/material_ui.dart';

class ReportsEntry extends StatelessWidget {
  const ReportsEntry({super.key});

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<void>(
      future: reports.loadLibrary(), // in real code, create this future once
      builder: (context, snapshot) {
        if (snapshot.connectionState != ConnectionState.done) {
          return const Center(child: CircularProgressIndicator());
        }
        if (snapshot.hasError) return const Center(child: Text('Could not load reports'));
        return reports.ReportsScreen();
      },
    );
  }
}
```

On **Android**, deferred imports can become **deferred components**: separate Dart code (and assets) delivered as Play Feature Delivery modules and downloaded on demand. It needs App Bundle distribution through Play, a `deferred-components` section in `pubspec.yaml` and Android project setup. On **iOS**, deferred imports still work at the language level but the code ships in the main binary, so there is no download size win. On **web**, they split the compiled output into chunks loaded on demand.

## Pitfalls and interview traps

> [!TRAP]
> "Dart has a garbage collector, so Flutter apps can't leak." GC only frees unreachable objects. A forgotten subscription, timer or listener on something long-lived keeps a `State` reachable, plus its widget and every model, image and controller it references.

> [!TRAP]
> "The image is 200 KB, so it uses 200 KB." Memory cost is the **decoded** size: width x height x 4 bytes. A 2 MB JPEG at 12 megapixels uses about 48 MB in memory. Always decode at display size.

> [!TRAP]
> Measuring iOS size from the `.ipa` or the `Runner.app` built locally. That bundle contains everything before App Store processing (and is compressed differently). Users download a **thinned**, device-specific variant. Use Xcode's App Thinning Size Report or the sizes App Store Connect shows per device.

> [!TRAP]
> Measuring Android size from a universal APK. Play delivers per-ABI and per-density splits from the App Bundle, so the user's download is much smaller. Compare like with like: the App Bundle size analysis for one ABI, or Play Console's download size estimates.

> [!WARNING]
> `--obfuscate` without keeping the `--split-debug-info` output makes production stack traces unreadable forever. Archive the symbols per build in CI and upload them to your crash reporter.

> [!WARNING]
> Icon tree shaking only works when `IconData` is constant. Building icons dynamically (`IconData(codePoint, fontFamily: 'MaterialIcons')` from server data) makes the build fail with a tree-shaking error, or forces `--no-tree-shake-icons`, which ships the full icon fonts.

## Interview questions

### Q1. What is a memory leak in a garbage-collected language like Dart?

An object that is no longer needed but is still reachable from a GC root, so the collector cannot free it. In Flutter the usual roots are statics, singletons, long-lived streams and notifiers, timers, and platform callbacks. The typical chain is: a service's stream holds a subscription, the subscription's closure captures a `State`, and the `State` holds its widget, controllers, models and image handles. (The framework clears the `State`'s link to its element on unmount, but a stored `BuildContext` still keeps the element subtree.) One missing `cancel()` can keep a screen's data and images alive after the user left.

### Q2. How do you find a leak with DevTools?

Run in profile mode (or debug for exploration), open the Memory view and watch the Dart heap and external memory while repeating a scenario, for example opening and closing a screen ten times. A sawtooth that returns to baseline is healthy; a staircase that keeps rising is a leak. Take a heap snapshot before and after the repetitions and use the snapshot **diff** to see which classes increased, for example ten extra `_ChatScreenState` instances. Inspect the **retaining path** of one instance to see what keeps it alive, which usually points directly at the missing dispose or cancel. Trace Instances can show where a class is allocated when the creation site is unclear.

### Q3. What is `leak_tracker` and how do you use it?

A Flutter team package that tracks disposable objects (controllers, notifiers, focus nodes and your own classes that opt in) and reports those not disposed and, if you turn that check on, those not garbage collected after disposal or collected late. The practical use is in tests: enable it in `flutter_test_config.dart` with `LeakTesting.enable()` from `leak_tracker_flutter_testing`, and a test file fails when any of its widget tests leaks; by default only missing `dispose` calls count, and the garbage collection check is an experimental setting. On a large codebase, adopt it gradually by ignoring known leaks and burning them down.

### Q4. What must you dispose in a StatefulWidget?

Anything you create that holds resources or callbacks: `AnimationController`, `TextEditingController`, `ScrollController`, `PageController`, `TabController`, `FocusNode`, your own `ChangeNotifier`s, `StreamSubscription`s, `Timer`s, listeners added to objects you do not own, and platform resources such as video or camera controllers. Objects passed in from outside are disposed by their owner, not by you; disposing them is a bug of its own. Also check `mounted` after awaits so async callbacks do not touch a disposed state.

### Q5. Why do images dominate memory in Flutter apps and how do you control it?

Because decoded size is width times height times four bytes and photos are large. Control it by decoding at display size (`cacheWidth`/`cacheHeight`, `ResizeImage`), serving appropriately sized images from the backend or CDN, bounding the `ImageCache` (`maximumSize`, `maximumSizeBytes`), clearing your own caches on `didHaveMemoryPressure` (the framework already clears the `ImageCache` then), and using lazy lists so offscreen images can be evicted. For galleries, use thumbnails in the grid and full resolution only on the detail page.

### Q6. How do large lists affect memory?

The builder constructors keep only visible items and a cache extent alive, so widget and element memory stays flat. The data model is a different story: holding 50,000 rich model objects, each with decoded images or large strings, can cost far more than the widgets. Paginate, keep lightweight models in the list and load details on demand, and avoid `ListView(children: ...)`, which creates every child widget up front, and `shrinkWrap` inside an unbounded parent, which builds and lays out every item.

### Q7. How would you design a cache that cannot grow without bound?

Pick an eviction policy and a bound. LRU is the default choice: a `LinkedHashMap` where reads move the entry to the end and inserts evict from the front when the bound is exceeded. Bound by bytes when entry sizes vary. Add a TTL for data that goes stale, clear on memory pressure and on logout (privacy), and expose hit and miss metrics. For objects that should live only while used elsewhere, `WeakReference` avoids the cache becoming the reason they stay alive.

> [!SENIOR]
> On low-end Android fleets, memory problems show up as OOM crashes and background kills, not as warnings. A senior answer ties memory to observability: track OOM crash rate and memory by device tier in production, set per-feature memory budgets (for example the map screen and the photo picker), and test on a 2 or 3 GB device in CI or a device farm. That turns "we fixed a leak" into "we keep memory under control".

### Q8. How do you measure the size of a Flutter app correctly?

Per platform, on what users actually download. For Android, build an App Bundle and use `--analyze-size --target-platform android-arm64` to get a per-ABI breakdown, then confirm with Play Console's download size. For iOS, archive in Xcode and export with app thinning for all compatible devices to get the App Thinning Size Report, or read the per-device sizes in App Store Connect. Use the DevTools App Size tool on the `--analyze-size` JSON to see which Dart packages, assets and native libraries contribute, and diff two builds to catch regressions.

### Q9. What levers reduce Android download size?

Ship an App Bundle so Play serves only the user's ABI and screen density. Keep R8 (`isMinifyEnabled`) and resource shrinking (`isShrinkResources`) on, as Flutter release builds do by default, and avoid overly broad keep rules. Keep icon tree shaking on. Remove unused packages, whose native SDKs are often the biggest items. Compress and resize assets, prefer vector or WebP, and move large rarely used assets to on-demand download. Use deferred components for big optional features. For sideloaded APKs, `--split-per-abi`. `--split-debug-info` also removes Dart debug symbols from the binary.

### Q10. What do `--obfuscate` and `--split-debug-info` do?

`--split-debug-info=<dir>` moves the DWARF debug information for the AOT-compiled Dart code out of the binary into files in that directory, which reduces app size. `--obfuscate` renames Dart identifiers such as classes and functions so the binary is harder to reverse engineer; it requires `--split-debug-info`. The cost: stack traces become unreadable until you symbolicate them with `flutter symbolize` or your crash reporter, using the exact symbol files from that build. Obfuscation does not hide string literals, assets or API keys, so it is not a security boundary.

### Q11. What is icon tree shaking and font subsetting?

In release builds, Flutter scans the compiled code for constant `IconData` usages and subsets icon fonts such as `MaterialIcons` and `CupertinoIcons` to only the glyphs used, often cutting hundreds of kilobytes. It is on by default and can be disabled with `--no-tree-shake-icons` when icons are chosen dynamically. Regular text fonts are not subset automatically; for large custom fonts (CJK fonts can be several megabytes) subset them with font tooling at design time, ship only the weights you use, or download fonts at runtime where that is acceptable.

### Q12. How do deferred imports and deferred components differ by platform?

Deferred imports (`deferred as` plus `loadLibrary()`) are a Dart language feature. On web they split compiled output into lazily loaded chunks. On Android, Flutter can package deferred libraries as **deferred components** delivered through Play Feature Delivery, so code and assets download on demand; this requires App Bundles from Play and extra project setup. On iOS there is no dynamic code loading, so deferred code is compiled into the main binary and only the initialisation is deferred. It is a real size lever only on Android and web.

### Q13. Your iOS app is 30 MB larger than the Android one. Where do you look?

First, check you compare like with like: the thinned iOS download for one device against the Android download for one ABI. Then look at what differs: iOS-only native SDKs pulled in by plugins (they can be large static frameworks), assets duplicated in the Runner target, debug symbols or dSYMs accidentally embedded, and architectures. Use the App Thinning Size Report and the `--analyze-size` output for iOS, and inspect `Frameworks` inside the app bundle to find the heaviest dependencies. Migrating plugins to Swift Package Manager does not shrink binaries by itself but makes the dependency graph easier to audit.

## Problem solving

### Problem 1: The photo feed crashes on low-end Android after a few minutes

Crash reports show OOM on 3 GB devices. The feed shows user photos in a `ListView.builder` with `Image.network(url)`, and a detail page with zoom.

#### Solution

1. Reproduce in profile mode on a low-end device and watch external memory in DevTools while scrolling: it climbs because each photo is decoded at full camera resolution.
2. Decode feed images at display size: `cacheWidth` from the item width times device pixel ratio, or `ResizeImage`. Request resized images from the CDN as well, which also cuts bandwidth.
3. Bound the image cache in bytes for low-memory devices, and drop your own caches in `didHaveMemoryPressure` (the framework clears the image cache itself).
4. Load full resolution only on the detail page, and evict it when the page is popped.
5. Check for leaks while navigating feed to detail and back ten times with a snapshot diff; look for retained detail states or zoom controllers.
6. Add a regression check: a scripted scroll in a performance test on a low-memory device, tracking peak memory.

```dart
import 'package:material_ui/material_ui.dart';

class FeedPhoto extends StatelessWidget {
  const FeedPhoto({super.key, required this.url});

  final String url;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final px = (constraints.maxWidth * MediaQuery.devicePixelRatioOf(context)).round();
        return AspectRatio(
          aspectRatio: 4 / 3,
          child: Image.network(
            url,
            fit: BoxFit.cover,
            cacheWidth: px, // decode at the width actually drawn
            errorBuilder: (context, error, stack) => const ColoredBox(color: Colors.black12),
          ),
        );
      },
    );
  }
}
```

### Problem 2: Cut 20% from the download size

The Android App Bundle download for arm64 is 48 MB. Product wants it under 40 MB. Plan the work.

#### Solution

1. **Measure**: `flutter build appbundle --analyze-size --target-platform android-arm64`, open the JSON in DevTools App Size, and list the top contributors: Dart code by package, assets, native libraries.
2. **Native SDKs**: usually the biggest wins. Remove unused plugins, replace a heavy SDK with a lighter one or a REST call, and check that nobody turned off R8 and resource shrinking.
3. **Assets**: convert PNGs to WebP or vectors, remove unused images and animation files, drop unused font weights, and subset large fonts.
4. **Dart code**: `--split-debug-info` (and `--obfuscate` if you also want it), remove dead features and unused packages, keep icon tree shaking on.
5. **On-demand delivery**: move an optional, heavy feature (for example a document scanner with an ML model) to a deferred component, or download its model at first use.
6. **Guard it**: add a CI step that fails when the analysed size grows by more than an agreed threshold, with the size diff attached to the pull request.

## Recap

- A Dart leak is a reachable object that should be gone; roots are statics, singletons, streams, timers and platform callbacks.
- Dispose what you create, cancel what you listen to, remove listeners you added; check `mounted` after awaits.
- DevTools Memory: watch for a staircase, diff heap snapshots, follow the retaining path.
- `leak_tracker` in widget tests catches undisposed objects, and with an experimental setting objects that are never garbage collected.
- Decoded images cost width x height x 4 bytes; decode at display size and bound the image cache.
- Caches need bounds (LRU by count or bytes), TTLs and memory-pressure handling.
- Measure size on what users download: App Bundle per ABI on Android, app thinning report on iOS.
- Levers: App Bundles, `--split-per-abi`, R8 and resource shrinking, icon tree shaking, asset hygiene, fewer native SDKs, `--split-debug-info`, deferred components on Android.
- `--obfuscate` needs archived symbols; it is not a security boundary.
