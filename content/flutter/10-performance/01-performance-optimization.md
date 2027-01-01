---
title: Performance Optimization
summary: Frame budgets, telling UI-thread jank from raster-thread jank in DevTools, shrinking rebuild and repaint scope, avoiding saveLayer, lazy lists, images, startup time and measuring performance in CI.
level: senior
tags: [flutter, performance, devtools, rendering, jank, impeller]
checked: 2026-12-23
---

## Overview

A three-day plan to rewrite the product list comes with evidence: a frame chart full of red bars, recorded with `flutter run`. A colleague asks for one more recording, with `flutter run --profile` on the cheapest phone in the office.

```text
debug,   new phone      build 34 ms   raster  5 ms
profile, cheap phone    build  6 ms   raster 29 ms
```

The slow `build` existed only in the debug version, which no customer runs. The stutter that customers reported came from drawing: every card had a blurred panel. The rewrite would have changed the widgets and kept the blur.

Flutter performance work comes down to one question: **did each frame finish in time?** At 60 Hz the budget is **16.6 ms** per frame, at 90 Hz 11.1 ms, at 120 Hz **8.3 ms**. Miss it and the user sees **jank**: a dropped or late frame during a scroll, animation or gesture.

Senior interviews go beyond "use `const`". They expect you to:

- Explain the rendering pipeline and which thread does what.
- Diagnose a janky screen in profile mode, and say whether it is UI-thread or raster-thread bound.
- Pick the fix that matches: smaller rebuilds, fewer repaints, no offscreen layers, smaller images, or work moved off the UI isolate.
- Protect performance over time with measurements in CI.

## How it works under the hood

### Two threads per frame

A frame is produced in a pipeline:

1. **UI thread** (the Dart UI isolate, which runs on the platform main thread: on iOS and Android since 3.29, now on desktop too): runs animations (tickers), then `build`, `layout`, `paint`. Paint does not draw pixels; it records drawing commands into a **layer tree** of display lists.
2. **Raster thread**: takes the layer tree and turns it into GPU commands through **Impeller** (or Skia on web and on Android below API 29), then presents the frame.

```mermaid
flowchart LR
  V["Vsync"] --> A["UI thread: animate"]
  A --> B["build"]
  B --> L["layout"]
  L --> P["paint: record layer tree"]
  P --> R["Raster thread: Impeller draws"]
  R --> G["GPU presents frame"]
```

The two threads work in parallel on consecutive frames: while the raster thread draws frame N, the UI thread builds frame N+1. So **each** thread must stay within the budget on its own. A frame is janky if either side overruns.

### UI-thread jank versus raster-thread jank

| | UI-thread bound | Raster-thread bound |
| --- | --- | --- |
| Where it shows | Tall UI bar in the DevTools frame chart | Tall raster bar |
| Typical causes | Large rebuilds, expensive `build` methods, synchronous parsing, heavy layout (intrinsics, deep nesting), sorting or filtering big lists, too much work in animation listeners | `saveLayer` (opacity, clips with save layer, shader masks, backdrop filters), huge or many images, complex paths and shadows, very large layer trees |
| Look at | Timeline events for `Build`, `Layout`, `Paint`, your own `Timeline` spans | Raster events, layer counts, offscreen passes, image sizes |
| Fixes | Rebuild less, compute less, move CPU work to isolates, cache results | Remove offscreen passes, simplify effects, downscale images, add or remove `RepaintBoundary` |

### Rebuild, relayout, repaint

- **Rebuild** happens when an element is marked dirty (`setState`, an `InheritedWidget` dependency changes, a listener fires). Rebuilding creates new widget objects; elements compare them and update render objects only where needed.
- **Relayout** propagates up to the nearest **relayout boundary** (a render object whose size does not depend on its child, for example tight constraints).
- **Repaint** propagates up to the nearest **repaint boundary**, which has its own layer. Everything inside that layer is re-recorded.

Each of the three has its own tools to limit scope, covered below.

### saveLayer

**`saveLayer`** asks the renderer to allocate an offscreen buffer, draw the child into it, then composite the buffer back with an effect. On GPUs this means switching render targets, which is expensive and can be catastrophic when repeated every frame. Widgets that can trigger it include `Opacity` (with a value strictly between 0 and 1), `ShaderMask`, `ColorFiltered`, `BackdropFilter`, and clips using `Clip.antiAliasWithSaveLayer`. Plain `Clip.antiAlias` does not save a layer but still costs more than `Clip.hardEdge`.

### Shader compilation and Impeller

With Skia, shaders were compiled on first use, at runtime, which caused visible stutter the first time an effect appeared ("shader compilation jank"). The mitigation was capturing SkSL shaders and bundling them. **Impeller** compiles its shaders ahead of time when the engine is built, so first-run shader jank is gone. Impeller is the only renderer on iOS, the default on Android API 29+ (on Vulkan, or on OpenGL ES where Vulkan is not usable), and the default on desktop since 3.47. Android below API 29 still uses Skia, where first-use stutter can still appear, so test on such a device if your user base includes them. Web still uses CanvasKit or skwasm.

## Code examples

### Measure in profile mode only

```bash
# Debug mode is JIT-compiled with asserts and checks: its timings are meaningless.
# Profile mode is AOT-compiled like release, but keeps tracing for DevTools.
flutter run --profile

# Profile mode does not run on the iOS Simulator, and an Android emulator's timings
# say nothing about a phone: use a physical, preferably mid-range or low-end, device.
```

### Shrinking rebuild scope

```dart
import 'package:material_ui/material_ui.dart';
import 'package:flutter_bloc/flutter_bloc.dart';

final class CartState {
  const CartState({required this.items, required this.totalLabel, required this.isSyncing});
  final List<String> items;
  final String totalLabel; // formatted from integer minor units, never a double
  final bool isSyncing;
}

final class CartCubit extends Cubit<CartState> {
  CartCubit() : super(const CartState(items: [], totalLabel: '', isSyncing: false));
}

class CartScreen extends StatelessWidget {
  const CartScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      // const subtrees are never rebuilt by a parent: same instance, no work.
      appBar: AppBar(title: const Text('Cart')),
      body: const Column(
        children: [
          Expanded(child: _CartList()),
          _TotalBar(),
        ],
      ),
    );
  }
}

class _TotalBar extends StatelessWidget {
  const _TotalBar();

  @override
  Widget build(BuildContext context) {
    // Rebuilds only when the total changes, not when isSyncing flips.
    return BlocSelector<CartCubit, CartState, String>(
      selector: (state) => state.totalLabel,
      builder: (context, totalLabel) => Padding(
        padding: const EdgeInsets.all(16),
        child: Text(
          'Total: $totalLabel',
          style: Theme.of(context).textTheme.titleLarge,
        ),
      ),
    );
  }
}

class _CartList extends StatelessWidget {
  const _CartList();

  @override
  Widget build(BuildContext context) {
    final items = context.select((CartCubit c) => c.state.items);
    return ListView.builder(
      itemCount: items.length,
      itemBuilder: (context, i) => ListTile(title: Text(items[i])),
    );
  }
}
```

The same idea in other libraries: `context.select` and `Selector` in Provider, `ref.watch(provider.select((s) => s.total))` in Riverpod, and `ValueListenableBuilder` for a single `ValueNotifier`. Splitting a large `build` into small widget **classes** (not helper methods) gives each part its own element, so it can be skipped or rebuilt independently.

### AnimatedBuilder with a child

```dart
import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';

class SpinningLogo extends StatefulWidget {
  const SpinningLogo({super.key});

  @override
  State<SpinningLogo> createState() => _SpinningLogoState();
}

class _SpinningLogoState extends State<SpinningLogo> with SingleTickerProviderStateMixin {
  late final AnimationController _controller = AnimationController(
    vsync: this,
    duration: const Duration(seconds: 2),
  )..repeat();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return RepaintBoundary(
      // Isolate the 60 or 120 repaints per second from the rest of the screen.
      child: AnimatedBuilder(
        animation: _controller,
        // Built once and reused every tick: only the Transform is rebuilt.
        child: const FlutterLogo(size: 96),
        builder: (context, child) => Transform.rotate(
          angle: _controller.value * 2 * math.pi,
          child: child,
        ),
      ),
    );
  }
}
```

### Avoiding saveLayer

```dart
import 'package:material_ui/material_ui.dart';

class StatusPill extends StatelessWidget {
  const StatusPill({super.key, required this.visible, required this.label});

  final bool visible;
  final String label;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return AnimatedOpacity(
      // Animates an opacity layer without rebuilding or repainting the child each frame.
      // Between 0 and 1 the raster thread may still need an offscreen pass.
      opacity: visible ? 1 : 0,
      duration: const Duration(milliseconds: 200),
      child: DecoratedBox(
        decoration: BoxDecoration(
          // Rounded corners from the decoration: no clip, no save layer.
          borderRadius: BorderRadius.circular(12),
          // Translucency on the colour itself instead of wrapping in Opacity.
          color: scheme.primary.withValues(alpha: 0.85),
        ),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
          child: Text(label, style: TextStyle(color: scheme.onPrimary)),
        ),
      ),
    );
  }
}
```

| Instead of | Prefer | Why |
| --- | --- | --- |
| `Opacity` animated with `setState` | `FadeTransition` or `AnimatedOpacity` | Only the layer's alpha changes per frame; the child is not rebuilt. This saves UI-thread work, not the offscreen pass |
| `Opacity` around a coloured box or text | Colour with alpha (`withValues(alpha: ...)`) | No group opacity, no offscreen pass |
| `Opacity` around an image | `Image(opacity: animation)` or `FadeInImage` | Alpha applied while drawing the image |
| `ClipRRect` around a container | `BoxDecoration(borderRadius: ...)` | Drawn as a rounded rect, no clip |
| `Clip.antiAliasWithSaveLayer` | `Clip.antiAlias` or `Clip.hardEdge` | Avoids the offscreen buffer |
| `BackdropFilter` over a scrolling list | A static blurred image, or blur a small region | Blur re-samples everything behind it each frame |
| `ShaderMask` for a fade at list edges | A gradient overlay drawn on top | Plain drawing instead of masking |

### Lazy lists done right

```dart
import 'package:material_ui/material_ui.dart';

class ContactList extends StatelessWidget {
  const ContactList({super.key, required this.contacts});

  final List<Contact> contacts;

  @override
  Widget build(BuildContext context) {
    return ListView.builder(
      itemCount: contacts.length,
      // Fixed extent lets the viewport compute positions without laying out children,
      // which makes jumps and scrollbar dragging cheap on long lists.
      itemExtent: 72,
      itemBuilder: (context, index) {
        final contact = contacts[index];
        return ListTile(
          // A stable key stops one contact's state from ending up on another row. To keep
          // the state when rows move, a lazy list also needs findChildIndexCallback.
          key: ValueKey(contact.id),
          leading: CircleAvatar(child: Text(contact.initials)),
          title: Text(contact.name),
        );
      },
    );
  }
}

final class Contact {
  const Contact({required this.id, required this.name});
  final String id;
  final String name;
  String get initials => name.isEmpty ? '?' : name[0];
}
```

When items have the same but unknown height, use `prototypeItem:` and the list measures one prototype. For variable but computable heights, `itemExtentBuilder` gives the same benefit. Never use a `Column` inside `SingleChildScrollView` for long or unbounded data: every child is built and laid out up front. `ListView(children: [...])` is milder, since it still builds and lays out lazily, but it creates every child widget object up front. `shrinkWrap: true` in unbounded height (a list inside a `Column` or another scrollable) lays out every item and defeats laziness.

### Images sized for the screen

```dart
import 'package:material_ui/material_ui.dart';

class Thumbnail extends StatelessWidget {
  const Thumbnail({super.key, required this.url});

  final String url;

  @override
  Widget build(BuildContext context) {
    const logicalSize = 64.0;
    final dpr = MediaQuery.devicePixelRatioOf(context);
    // Decode near display size: a 4000x3000 photo shown at 64x64 would otherwise
    // be decoded at full resolution (about 48 MB) for every thumbnail.
    // Only the width is set, so the height follows the photo's shape. The 1.5 keeps
    // landscape photos up to 3:2 sharp when BoxFit.cover fills the square.
    final cachePx = (logicalSize * dpr * 1.5).round();
    return Image.network(
      url,
      width: logicalSize,
      height: logicalSize,
      fit: BoxFit.cover,
      cacheWidth: cachePx,
    );
  }
}

/// Warm the cache before a hero transition or a page that must appear instantly.
/// The page must use the same provider (same url and width), or it decodes again.
Future<void> warmHeroImage(BuildContext context, String url) {
  return precacheImage(
    ResizeImage(NetworkImage(url), width: 1080), // ResizeImage wraps any provider
    context,
  );
}
```

`PaintingBinding.instance.imageCache` holds decoded images, by default up to 1000 entries or 100 MB. Lower `maximumSizeBytes` on memory-constrained devices, or raise it for image-heavy galleries where re-decoding causes jank; the memory topic covers the trade-off.

### Startup: show the first frame early

```dart
import 'package:material_ui/material_ui.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  // Only what the first screen truly needs is awaited.
  final session = await SessionStore.load();
  runApp(App(session: session));
  // Everything else starts after the first frame.
  WidgetsBinding.instance.addPostFrameCallback((_) {
    Analytics.init();
    RemoteConfig.fetchInBackground();
  });
}

final class SessionStore {
  static Future<String?> load() async => null;
}

final class Analytics {
  static void init() {}
}

final class RemoteConfig {
  static void fetchInBackground() {}
}

class App extends StatelessWidget {
  const App({super.key, required this.session});
  final String? session;

  @override
  Widget build(BuildContext context) => MaterialApp(
        home: Scaffold(body: Center(child: Text(session ?? 'Welcome'))),
      );
}
```

Other startup levers:

- A native launch screen (`flutter_native_splash` generates it) so the user sees something during engine start, instead of a Flutter splash widget that itself waits for the engine.
- Deferred imports for heavy features: `import 'reports.dart' deferred as reports;` then `await reports.loadLibrary();`. On Android this can be backed by deferred components to download code on demand; on web it splits the output into chunks.
- In add-to-app, pre-warm a `FlutterEngine` (and cache it with `FlutterEngineCache` on Android) so opening the first Flutter screen does not pay engine start and Dart VM initialisation.
- Measure with `flutter run --trace-startup --profile`, which writes start-up timings, and with Android vitals and Xcode Organizer launch metrics in production.

### Built-in profiling switches

```dart
import 'package:flutter/rendering.dart';
import 'package:flutter/widgets.dart';

void enablePerfDebugging() {
  debugProfileBuildsEnabled = true; // adds an event per widget build to the timeline
  debugProfileLayoutsEnabled = true; // per render object layout
  debugProfilePaintsEnabled = true; // per render object paint
  debugRepaintRainbowEnabled = true; // debug builds only: rotates colours on repainted layers
}
```

The first three are also available as "Enhance tracing" toggles in the DevTools Performance view; the repaint rainbow is "Highlight repaints" in the inspector. They add overhead, so compare timings with them off. `MaterialApp(showPerformanceOverlay: true)` draws two graphs on the device: the top one is the raster thread, the bottom one the UI thread, with a red bar for each frame over budget.

### Measuring in CI with integration_test

```dart
// integration_test/scroll_perf_test.dart
import 'package:material_ui/material_ui.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:my_app/main.dart' as app;

void main() {
  final binding = IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('feed scrolls without jank', (tester) async {
    app.main();
    await tester.pumpAndSettle();

    final list = find.byType(Scrollable).first;
    // Records a timeline for the action and attaches it to the report under this key.
    await binding.traceAction(() async {
      for (var i = 0; i < 5; i++) {
        await tester.fling(list, const Offset(0, -800), 3000);
        await tester.pumpAndSettle();
      }
    }, reportKey: 'feed_scroll_timeline');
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
      final timeline = driver.Timeline.fromJson(
        data['feed_scroll_timeline'] as Map<String, dynamic>,
      );
      final summary = driver.TimelineSummary.summarize(timeline);
      // Writes average and percentile build and raster times, missed frames, etc.
      await summary.writeTimelineToFile(
        'feed_scroll',
        pretty: true,
        includeSummary: true,
      );
    },
  );
}
```

```bash
# Without --no-dds the test on the device can't reach the VM service and fails.
flutter drive \
  --driver=test_driver/perf_driver.dart \
  --target=integration_test/scroll_perf_test.dart \
  --profile --no-dds
```

Track the 90th and 99th percentile frame build and raster times over builds and fail the pipeline on regressions beyond a threshold. `binding.watchPerformance(...)` is a lighter alternative that reports frame timing summaries without a full timeline.

## Pitfalls and interview traps

> [!TRAP]
> Profiling in debug mode. Debug builds run JIT code with assertions and extra checks, often several times slower than release. Every performance claim must come from **profile mode on a physical device**, ideally a low-end Android phone.

> [!TRAP]
> "`const` makes the app fast." `const` avoids rebuilding a subtree when its parent rebuilds, which helps, but it does nothing for a slow layout, a `saveLayer`, or a 12-megapixel image decode. Diagnose first, then pick the tool.

> [!TRAP]
> Adding `RepaintBoundary` everywhere. Each boundary creates a layer with its own memory and compositing cost. Use one where a frequently repainting region sits next to static content, and verify with the repaint rainbow. `ListView` already wraps each item in one.

> [!WARNING]
> `MediaQuery.of(context)` subscribes to every MediaQuery field, so the widget rebuilds when the keyboard opens (`viewInsets` changes on every animation frame). Use the field-specific accessors such as `MediaQuery.sizeOf(context)` and `MediaQuery.viewPaddingOf(context)` (`padding` itself shrinks as the keyboard opens).

> [!TRAP]
> Using `UniqueKey()` inside `build` "to force a refresh". It recreates the element and state on every build, throwing away caches, animations and scroll positions. Use stable `ValueKey`s from data IDs.

> [!WARNING]
> `IntrinsicHeight`, `IntrinsicWidth` and widgets that ask for intrinsic dimensions lay out their subtree more than once. Inside list items they can multiply layout cost. Prefer fixed sizes, `Row` with `CrossAxisAlignment.stretch` inside a sized parent, or a custom layout.

## Interview questions

### Q1. What is the frame budget and how do the UI and raster threads share it?

At 60 Hz each frame has 16.6 ms, at 120 Hz 8.3 ms. The UI thread runs build, layout and paint to produce a layer tree; the raster thread turns that tree into GPU work. They run in a pipeline on consecutive frames, so each must individually finish within the budget. A frame that takes 10 ms on the UI thread is fine at 60 Hz and janky at 120 Hz, which is why modern high-refresh devices expose problems older phones hid.

### Q2. A screen is janky. Walk me through how you diagnose it.

Reproduce in **profile mode** on a real, ideally low-end, device. Open DevTools, Performance view, and record while reproducing. In the frame chart, look at the red frames and see which bar is tall: UI or raster. For UI-bound frames, open the timeline events for that frame, turn on "Track widget builds" and "Track layouts" if needed, and find the expensive build, layout or Dart work. For raster-bound frames, look for offscreen layers and large images in the raster events (the old Raster Stats tab was removed from DevTools). Use the CPU profiler or flame chart to find hot Dart code. Form a hypothesis, change one thing, measure again, and compare percentiles, not a single run.

### Q3. How do you tell UI-thread jank from raster-thread jank without DevTools?

Turn on the performance overlay. It shows two graphs: the top graph is the raster thread, the bottom the UI thread. Red vertical bars mark frames over budget, and whichever graph spikes tells you the bottleneck. That is quick on a test device in front of a product manager, but DevTools is needed to find the cause.

### Q4. What techniques reduce rebuild scope?

`const` constructors for static subtrees. Splitting big widgets into smaller widget classes so `setState` touches less. Pushing state down to the leaf that needs it. Fine-grained subscriptions: `context.select`/`Selector`, Riverpod `select`, `BlocSelector`, `buildWhen` on `BlocBuilder`. `ValueListenableBuilder` for a single value. The `child` parameter of `AnimatedBuilder`, `ValueListenableBuilder` and `Consumer` to keep the static part out of the per-tick rebuild. Field-specific `MediaQuery` accessors. And not creating new objects (controllers, streams, futures) inside `build`.

### Q5. What does `RepaintBoundary` do and when do you use it?

It gives its subtree its own compositing layer. When something inside repaints, only that layer is re-recorded; when something outside repaints, the inside is not re-recorded and its existing layer is reused. The raster thread still draws that layer each frame, so this mainly saves paint work on the UI thread. Use it to separate a frequently animating widget (a spinner, a progress ring, a custom painter that ticks, a video) from expensive static content around it. Do not add it blindly: each layer costs memory and compositing work, and if the boundary repaints together with its neighbours anyway, it only adds overhead. Confirm with `debugRepaintRainbowEnabled`.

### Q6. Why is `Opacity` expensive and what do you use instead?

For values between 0 and 1, `Opacity` has to apply alpha to the group as a whole, which needs an offscreen buffer (`saveLayer`) and a composite. Animating it with `setState` also rebuilds the child every frame. For animation use `FadeTransition` or `AnimatedOpacity`, which change only the layer's alpha: that removes the UI-thread work, though the raster thread may still pay for the offscreen pass while the value is between 0 and 1. For static translucency of simple content, put alpha on the colour, on the image (`Image.opacity`) or use `FadeInImage`. `Opacity` at exactly 0 or 1 is optimised (0 skips painting, 1 paints normally), and `Visibility` or `Offstage` are clearer when the goal is hiding.

### Q7. Which widgets trigger `saveLayer` and how do you find them?

`Opacity` between 0 and 1, `ShaderMask`, `ColorFiltered`, `BackdropFilter`, and clips with `Clip.antiAliasWithSaveLayer`. Custom painters can call `canvas.saveLayer` directly. To find them, look at the raster thread in DevTools for expensive frames and at the layer tree, and use `debugDisableOpacityLayers`, `debugDisableClipLayers` and `debugDisablePhysicalShapeLayers` from `package:flutter/rendering.dart` to switch effects off and see which one matters. Those flags work only in debug builds, so confirm the saving by removing the effect and measuring in profile mode.

### Q8. How does Impeller change performance work compared with Skia?

Impeller precompiles all its shaders when the engine is built, so the first-use shader compilation stutter that Skia apps suffered is gone and SkSL warm-up bundling is no longer needed. It is the only renderer on iOS and the default on Android API 29+ and on desktop. What does not change: the frame budget, the cost of offscreen passes, overdraw, huge images and UI-thread work. Android devices below API 29 still run Skia, where the old issues remain, so keep one such device in the test matrix if your analytics show those users.

### Q9. How do you make long lists fast?

Use the builder constructors (`ListView.builder`, `GridView.builder`, slivers) so only visible items plus a cache extent are built. Give the list `itemExtent`, `prototypeItem` or `itemExtentBuilder` when heights are known so it can compute scroll positions without laying out offscreen items. Keep item widgets cheap and `const` where possible, use stable `ValueKey`s, decode images at display size, and paginate data. Avoid `shrinkWrap` and nesting scrollables; compose with `CustomScrollView` and slivers instead.

### Q10. How do images cause jank and memory pressure, and how do you fix it?

Decoding is expensive and a decoded image costs width times height times 4 bytes, regardless of the file size. A list of full-resolution photos shown as thumbnails decodes huge bitmaps and thrashes the image cache, which causes both raster-thread jank and memory spikes. Fixes: `cacheWidth`/`cacheHeight` or `ResizeImage` to decode at display size, server-side resizing and modern formats, `precacheImage` before transitions, `FadeInImage` placeholders, and an image cache sized for the device.

### Q11. How do you improve startup time?

Measure first: `--trace-startup` in profile mode locally, and launch metrics from Play vitals and Xcode Organizer in production. Then shorten the path to the first frame: await only what the first screen needs, initialise analytics, remote config and non-critical SDKs after the first frame, avoid synchronous disk work in `main`, lazily construct services, and keep the first route light. Use a native launch screen so the wait looks intentional. For large apps, defer rarely used features with deferred imports (and Android deferred components). In add-to-app, pre-warm and cache the `FlutterEngine`.

> [!SENIOR]
> On a large app, startup and jank are team problems, not individual fixes. A senior answer mentions guarding them: a performance test in CI with percentile thresholds, a startup budget with an owner, dashboards from production (slow and frozen frames, launch time by device tier), and a review checklist (no full-size images in lists, no `Opacity` animations, no work in `build`). That is how a 30-engineer codebase stays fast after the optimisation sprint ends.

### Q12. When would you move work to an isolate for performance?

When a single synchronous piece of Dart work on the UI isolate takes a meaningful share of the frame budget: parsing a multi-megabyte JSON response, filtering or sorting tens of thousands of items, image manipulation, encryption, diffing large data sets. Do the mapping to models inside the worker so the result needs no further processing, and keep a long-lived worker if the job repeats. Do not move I/O itself: it is already asynchronous.

### Q13. Why do keys matter for performance in lists?

Without keys, elements are matched to new widgets by position. Inserting at the top of a list then makes every element update to a different item, rebuilding them all and moving state (text field contents, expansion state, animations) to the wrong row. With `ValueKey(item.id)` in a `Column` or `Row`, the framework matches by identity, moves elements instead of recreating them, and keeps state with the right item. Lazy lists look children up by index, so `ListView.builder` also needs `findChildIndexCallback` (`findItemIndexCallback` in `ListView.separated`); with the key alone, moved rows lose their state. `UniqueKey` in `build` is the opposite: no element is ever reused.

### Q14. How do you prevent performance regressions over time?

Automate measurement. `integration_test` with `traceAction` or `watchPerformance`, run in profile mode on a fixed physical device or device farm, writes a timeline summary with average and percentile build and raster times and missed frame counts. Store those numbers per build, alert on regressions beyond a tolerance, and keep the scenarios close to real user journeys (feed scroll, map with markers, checkout). Combine with production telemetry: frame timings via `SchedulerBinding.instance.addTimingsCallback`, plus platform vitals.

## Problem solving

### Problem 1: A map screen drops frames while the driver marker animates

On a ride-hailing map screen, the car marker moves smoothly in a demo but the bottom sheet, ETA text and route polyline stutter on mid-range Android phones. DevTools shows the UI thread at 24 ms per frame during the animation, with `Build` dominated by the whole screen.

#### Solution

The animation is driving a `setState` near the top of the screen, so every tick rebuilds the bottom sheet, the text and the map overlay widgets.

1. Move the animation down: the marker gets its own `AnimatedBuilder` or `TweenAnimationBuilder`; nothing above it listens to the controller.
2. Pass the static parts as `child` so they are not rebuilt per tick.
3. Wrap the moving marker in a `RepaintBoundary` so its repaints do not re-record the bottom sheet and the route.
4. Subscribe the ETA text with a selector to the ETA value only, which changes every few seconds, not every frame.
5. Throttle location updates driving the animation to the display rate, and interpolate between fixes instead of rebuilding on every GPS event.
6. Re-measure in profile mode: the target is UI time comfortably below the budget at 60 Hz and at 120 Hz.

```dart
import 'package:material_ui/material_ui.dart';

class DriverMarker extends StatelessWidget {
  const DriverMarker({super.key, required this.position, required this.icon});

  /// Interpolated screen position, driven by the marker's own animation.
  final Animation<Offset> position;
  final Widget icon;

  @override
  Widget build(BuildContext context) {
    return RepaintBoundary(
      child: AnimatedBuilder(
        animation: position,
        child: icon, // static: built once
        builder: (context, child) => Transform.translate(
          offset: position.value,
          child: child,
        ),
      ),
    );
  }
}
```

### Problem 2: Review this list item

```dart
Widget buildItem(Product p) {
  return Opacity(
    opacity: p.inStock ? 1 : 0.5,
    child: ClipRRect(
      borderRadius: BorderRadius.circular(16),
      clipBehavior: Clip.antiAliasWithSaveLayer,
      child: Column(
        children: [
          Image.network(p.imageUrl),
          IntrinsicHeight(child: Row(children: [Text(p.name), Text(p.price)])),
        ],
      ),
    ),
  );
}
```

List what you would change and why.

#### Solution

- It is a helper method, not a widget: it cannot be `const`, has no element of its own and rebuilds with its parent. Make it a `StatelessWidget` with a `ValueKey(p.id)` at the call site.
- `Opacity(0.5)` on every out-of-stock item forces a `saveLayer` per item. Dim the content directly: a translucent colour on text, `Image(opacity: ...)`, or a translucent scrim drawn on top of the item.
- `Clip.antiAliasWithSaveLayer` adds a second offscreen pass. Use `Clip.antiAlias`, or a `DecoratedBox` with `borderRadius` and an image clipped only where needed (or rounded on the server).
- `Image.network` without size hints decodes the full-resolution image. Add `cacheWidth` based on the item width and device pixel ratio, plus a placeholder.
- `IntrinsicHeight` inside a list item doubles layout work for nothing here; a plain `Row` suffices.
- Give the list a fixed `itemExtent` or `prototypeItem` if all items share a height.

## Recap

- Budget: 16.6 ms at 60 Hz, 8.3 ms at 120 Hz, separately for the UI and raster threads.
- Measure only in profile mode on a physical, preferably low-end, device.
- Tall UI bar: too much build, layout or Dart work. Tall raster bar: offscreen passes, effects, big images.
- Rebuild less: `const`, small widget classes, selectors, `ValueListenableBuilder`, `AnimatedBuilder` `child`, `MediaQuery.sizeOf`.
- Repaint less: `RepaintBoundary` around frequently animating regions, verified with the repaint rainbow.
- Avoid `saveLayer`: no animated `Opacity`, alpha on colours, decoration radii instead of clips, careful with `BackdropFilter` and `ShaderMask`.
- Lists: builders, `itemExtent`/`prototypeItem`, stable `ValueKey`s, no `shrinkWrap` on long lists.
- Images: decode at display size with `cacheWidth` or `ResizeImage`; precache before transitions.
- Impeller removes shader compilation jank; Android devices below API 29 still run Skia and need testing.
- Startup: await only first-screen needs, defer the rest, native splash, deferred imports, pre-warmed engines in add-to-app.
- Guard with `integration_test` performance traces and percentile thresholds in CI.
