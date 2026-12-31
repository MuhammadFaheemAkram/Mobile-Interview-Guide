---
title: Architecture Overview
summary: Why Flutter draws every pixel itself, the framework, engine and embedder layers, the threads, and how one frame travels from vsync to the GPU.
level: core
tags: [flutter, architecture, engine, embedder, threads, rendering]
checked: 2026-12-23
---

## Overview

On the first day in a Flutter team, an Android developer looks for the "Buy" button in Android Studio's Layout Inspector. The screen has a title, a long list and the button. The view tree shows almost nothing: a `FlutterView`, and inside it one surface to draw on. No text views, no list, no button. "So where is the button?"

It exists only in Dart. Android sees one rectangle and does not know what is painted in it. Two questions follow. How does TalkBack read the button aloud? Why does a real Google map on the same screen cost extra?

Flutter is a UI toolkit that **owns its own rendering**. It asks the operating system for a surface, then draws every pixel of the UI itself. That single decision explains most of what makes Flutter different: near-identical UI across platforms, no bridge to native widgets on the hot path, and a framework that is "just Dart" all the way down to the paint calls.

The price is that platform views are expensive and accessibility needs a separate semantics tree. The layer and thread model is also the foundation for every performance answer: you cannot explain UI jank versus raster jank without knowing which thread does what.

At senior level you are expected to:

- Name the three layers (framework, engine, embedder) and what lives in each.
- Explain the threads and what changed when the UI and platform threads were merged.
- Walk through one frame end to end, from the vsync signal to the GPU.
- Compare Flutter with React Native and fully native development honestly, including where Flutter is the wrong choice.

## How it works under the hood

### The core idea: a canvas, not a wrapper

There are three broad ways to build a cross-platform UI:

1. **Native**: write UIKit/SwiftUI on iOS and Views/Jetpack Compose on Android. The OS draws everything.
2. **Wrap native widgets**: describe the UI in a shared language and map each element to a real platform view. React Native does this: a `<View>` becomes a `UIView` on iOS and an `android.view.ViewGroup` on Android.
3. **Own the pixels**: get a rendering surface from the OS and draw everything yourself. Flutter does this, as do game engines.

Flutter's text, buttons, shadows and scroll physics are all implemented in Dart in the framework and drawn by the engine. The platform only provides the window, input events, the vsync signal, accessibility bridges and access to platform services.

```mermaid
flowchart LR
  subgraph NATIVE["Native"]
    N1["Swift or Kotlin code"] --> N2["UIKit or Android Views"] --> N3["OS compositor"]
  end
  subgraph RN["React Native"]
    R1["JavaScript or TypeScript"] --> R2["JSI and Fabric"] --> R3["Real native views"] --> R4["OS compositor"]
  end
  subgraph FL["Flutter"]
    F1["Dart widgets"] --> F2["Flutter framework"] --> F3["Flutter engine renderer"] --> F4["One native surface"]
  end
```

### The layered architecture

Flutter is built as a stack of layers. Each layer depends only on the layers below it, and every framework layer is optional and replaceable.

```mermaid
flowchart TD
  A["Your app code"] --> B["Design libraries: material_ui and cupertino_ui packages"]
  B --> C["Widgets layer"]
  C --> D["Rendering layer"]
  D --> E["Animation, Painting, Gestures"]
  E --> F["Foundation"]
  F --> G["dart:ui"]
  G --> H["Engine in C++: Impeller or Skia, Dart runtime, text layout, channel plumbing"]
  H --> I["Embedder: Android, iOS, Windows, macOS, Linux, web"]
  I --> J["Operating system and GPU"]
```

#### Framework (Dart)

The framework is the part you write against. From top to bottom:

| Layer | What it provides | Example types |
|---|---|---|
| Design systems | Opinionated widget sets. As of Flutter 3.50 the built-in Material and Cupertino libraries are deprecated in favour of the standalone `material_ui` and `cupertino_ui` packages | `Scaffold`, `FilledButton`, `CupertinoNavigationBar` |
| Widgets | Composition model, state, inheritance, keys, navigation primitives | `StatelessWidget`, `StatefulWidget`, `InheritedWidget`, `Navigator` |
| Rendering | The render tree: layout, painting, hit testing, the pipeline owner | `RenderObject`, `RenderBox`, `RenderFlex`, `PipelineOwner` |
| Animation, Painting, Gestures | Tickers and curves, decorations and text painting, the gesture arena | `AnimationController`, `BoxDecoration`, `TextPainter`, `TapGestureRecognizer` |
| Foundation | Low-level utilities used by everything above | `ChangeNotifier`, `Key`, `kDebugMode`, `debugPrint` |

Below the framework sits **`dart:ui`**, the thin Dart library that the engine exposes. It contains `Canvas`, `Paint`, `Path`, `Picture`, `SceneBuilder`, `PlatformDispatcher` and `FlutterView`. Everything the framework does eventually turns into calls on these types.

> [!NOTE]
> The design-system move matters for the layering story: Material and Cupertino were always *just widgets built on the widgets layer*. Moving them to `material_ui` and `cupertino_ui` packages makes that explicit, lets them release on their own cadence, and is migrated with `dart fix --apply --code=migrate_design_widgets`. They are deprecated, not removed, in 3.50.

#### Engine (C++)

The engine is the portable core shared by every platform. It contains:

- **The renderer**: Impeller (the only renderer on iOS, the default on Android API 29+, using Vulkan with an OpenGL ES fallback, and on desktop since 3.47) or Skia (web, and Android below API 29). It turns the layer tree into GPU commands.
- **The Dart runtime**: the Dart VM in debug builds (JIT, for hot reload) and the precompiled AOT runtime in profile and release builds. It also hosts isolates and the garbage collector.
- **Text layout**: shaping and line breaking (built on SkParagraph, HarfBuzz and ICU), font management and fallback.
- **Platform channel plumbing**: the binary messaging that carries `MethodChannel`, `EventChannel` and Pigeon calls between Dart and the host platform.
- **Shell and task runners**: the code that owns the threads, schedules frames (the `Animator`), and passes layer trees to the rasterizer.

#### Embedder (platform specific)

The embedder is the platform-native host. It is written in the platform's language and does the "OS glue":

| Platform | Embedder language | Main entry points | Responsibilities |
|---|---|---|---|
| Android | Java and Kotlin, plus JNI | `FlutterActivity`, `FlutterFragment`, `FlutterEngine`, `FlutterView` | Surface (`SurfaceView` or `TextureView`), Choreographer vsync, input, lifecycle, accessibility, plugins |
| iOS | Objective-C and Swift | `FlutterViewController`, `FlutterEngine`, `FlutterAppDelegate` | `CAMetalLayer` surface, `CADisplayLink` vsync, touches, lifecycle, VoiceOver bridge |
| Windows, macOS, Linux | C++, Objective-C, GTK | Runner projects generated by `flutter create` | Windowing, keyboard and text input, menus |
| Web | Dart compiled to JS or Wasm | `flutter_bootstrap.js` | Canvas element, browser events, CanvasKit or skwasm |

The embedder is also why **Add-to-App** works: a native app can create a `FlutterEngine`, keep it warm, and show it inside a `FlutterViewController` or `FlutterFragment` alongside native screens.

> [!SENIOR]
> In an Add-to-App product the embedder boundary is where most production issues live: engine pre-warming and memory cost per engine, `FlutterEngineGroup` to share resources across multiple engines, lifecycle mismatches when the host app backgrounds a screen, and keeping navigation and deep links coherent between the native shell and the Flutter router. Being able to say "the framework is pure Dart, the engine is shared C++, and the embedder is the piece my native team owns" is a strong framing.

### Threads

Flutter runs its work on a small set of task runners. The names matter in performance interviews because DevTools shows "UI" and "Raster" separately.

| Thread | What runs there | What causes jank on it |
|---|---|---|
| Platform thread | The OS main thread: embedder code, plugins, platform channel handlers, lifecycle callbacks | Slow native plugin handlers |
| UI thread | The root Dart isolate: your Dart code, the framework's build, layout and paint (recording), producing the layer tree | Heavy `build` methods, expensive layout, synchronous parsing, large computations |
| Raster thread | Takes the layer tree and rasterizes it with Impeller or Skia, talking to the GPU | `saveLayer`, large blurs, clips with anti-aliasing, huge images, shader compilation on Skia |
| IO thread pool | Image decoding, asset loading, uploading textures | Very large images decoded at full size |

**Merged threads.** Since Flutter 3.29 on iOS and Android, the Dart UI isolate runs on the platform's main thread. The old model had a separate UI thread and platform thread, so every platform call had to hop threads asynchronously. macOS, Windows and Linux now merge the two by default as well. With merged threads:

- Synchronous FFI calls into main-thread-only platform APIs (for example UIKit) are possible. This is what makes direct native interop through FFIgen and JNIgen practical, and Pigeon can now generate FFIgen and JNIgen bindings through its opt-in native interop mode.
- The "UI thread" in DevTools is still a separate lane conceptually; it just executes on the platform main thread.
- The **raster thread stays separate**, so GPU work still does not block Dart.

> [!WARNING]
> Merged threads cut both ways: a long synchronous Dart task now blocks the platform main thread too, not only Flutter frames. On Android that can trigger an ANR; on iOS it freezes system gestures. Heavy work belongs in an isolate (`Isolate.run`), not in an event handler.

Background isolates (spawned with `Isolate.run` or `Isolate.spawn`) run on their own threads managed by the Dart VM. They do not share memory with the UI isolate.

### How a frame is produced, end to end

Flutter does nothing on a frame unless something asked for one. A `setState`, an animation tick, a scroll or a new route all call `scheduleFrame()`, which asks the engine for the next vsync.

```mermaid
flowchart TD
  A["Something calls scheduleFrame"] --> B["Engine requests vsync from the OS"]
  B --> C["Vsync arrives"]
  C --> D["handleBeginFrame: Animate phase, tickers update values"]
  D --> E["Microtasks flushed"]
  E --> F["handleDrawFrame: Build dirty elements"]
  F --> G["Layout dirty render objects"]
  G --> H["Update compositing bits"]
  H --> I["Paint dirty repaint boundaries into layers"]
  I --> J["Composite: layer tree becomes a Scene"]
  J --> K["Semantics updated"]
  K --> L["Post-frame callbacks run"]
  J --> M["Scene handed to raster thread"]
  M --> N["Rasterizer: Impeller or Skia issue GPU commands"]
  N --> O["GPU draws, surface presented on next vsync"]
```

Step by step:

1. **Vsync**. The embedder listens to the display's refresh signal (Choreographer on Android, `CADisplayLink` on iOS). The engine's `Animator` receives it and calls `PlatformDispatcher.onBeginFrame`.
2. **Animate**. `SchedulerBinding.handleBeginFrame` runs *transient callbacks*: every active `Ticker` advances, so `AnimationController` values update and listeners mark widgets dirty.
3. **Microtasks**. Microtasks scheduled by those callbacks run before drawing continues.
4. **Build**. `handleDrawFrame` runs persistent callbacks. `WidgetsBinding.drawFrame` calls `BuildOwner.buildScope`, which rebuilds every dirty element (sorted by depth), producing new widgets and updating the element and render trees.
5. **Layout**. `PipelineOwner.flushLayout` lays out dirty render objects: constraints go down, sizes go up.
6. **Compositing bits**. `flushCompositingBits` works out which render objects need their own layer.
7. **Paint**. `flushPaint` repaints dirty repaint boundaries. Painting does not draw pixels: it *records* drawing commands into `PictureLayer`s inside a **layer tree**.
8. **Composite**. The root `RenderView.compositeFrame` builds a `ui.Scene` from the layer tree with `SceneBuilder` and calls `FlutterView.render(scene)`.
9. **Semantics**. `flushSemantics` sends accessibility updates to the platform.
10. **Finalize and post-frame**. Elements left inactive are unmounted, then post-frame callbacks run.
11. **Raster**. The engine passes the layer tree to the raster thread. The rasterizer walks it and issues GPU commands through Impeller (Metal or Vulkan) or Skia. The frame is presented.

For 60 Hz the whole budget is about 16.7 ms, and for 120 Hz about 8.3 ms, but the UI thread and the raster thread work as a **pipeline**: while the raster thread draws frame N, the UI thread can already build frame N+1. So each thread has roughly the full budget on its own.

```mermaid
sequenceDiagram
  participant OS as OS vsync
  participant UI as UI isolate
  participant R as Raster thread
  participant GPU as GPU
  OS->>UI: vsync for frame N
  UI->>UI: animate, build, layout, paint
  UI->>R: layer tree N
  OS->>UI: vsync for frame N plus 1
  R->>GPU: rasterize frame N
  UI->>UI: build frame N plus 1
  UI->>R: layer tree N plus 1
  GPU-->>OS: present frame N
```

### Flutter vs React Native vs native

| Aspect | Flutter | React Native (New Architecture) | Native (SwiftUI/UIKit, Compose/Views) |
|---|---|---|---|
| Language | Dart, AOT compiled to machine code in release | JavaScript or TypeScript on Hermes, plus native modules | Swift, Kotlin |
| UI rendering | Draws every pixel with Impeller or Skia onto one surface | Maps components to real platform views through Fabric | Platform toolkit draws directly |
| Native look and feel | Re-implemented in Dart; can drift from the latest OS design until packages update | Real native controls, so OS updates come for free | Always current |
| Cross-platform consistency | Near-identical by default (system fonts and adaptive behaviour such as scroll physics can differ) | Close, but controls differ per OS by design | None, two codebases |
| Bridge cost | No bridge for UI; platform channels or FFI for services | JSI gives synchronous C++ calls, no JSON bridge | None |
| Embedding native views | Platform views, with a composition cost | Natural, everything is a native view | Natural |
| Hot reload | Stateful hot reload in debug (JIT) | Fast Refresh | SwiftUI previews, Compose live edit (limited) |
| Platforms | iOS, Android, web, Windows, macOS, Linux, embedded | iOS, Android, plus community targets | One platform each |
| Startup and size | Ships the engine; larger baseline binary | Ships Hermes and the JS bundle | Smallest |
| Best fit | Brand-heavy custom UI, many platforms, one team | Teams with strong web/React skills, apps that must use native controls | Deep OS integration, platform-first UX, widgets and extensions |

> [!SENIOR]
> A balanced answer names the costs: Flutter's own rendering means accessibility, text input, selection menus and platform conventions are re-implemented and must be kept up to date; embedding native maps or web views needs platform views, which are more expensive than ordinary widgets; and the baseline binary includes the engine. In exchange you get one rendering model, no UI bridge, and predictable performance across devices.

## Code examples

### Seeing the layers in your own code

The same "red box" written at three different levels of the stack. Most apps only ever use the first, but knowing the lower levels exist is what makes the architecture concrete.

```dart
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter/widgets.dart';

// 1. Widgets layer: declarative configuration.
class RedBox extends StatelessWidget {
  const RedBox({super.key});

  @override
  Widget build(BuildContext context) {
    return const SizedBox(
      width: 100,
      height: 100,
      child: ColoredBox(color: Color(0xFFE53935)),
    );
  }
}

// 2. Rendering layer: a RenderBox that lays itself out and paints.
class RenderRedBox extends RenderBox {
  @override
  void performLayout() {
    // Ask for 100x100, adjusted to fit the parent's constraints.
    size = constraints.constrain(const Size(100, 100));
  }

  @override
  void paint(PaintingContext context, Offset offset) {
    // Painting records commands; nothing is rasterized yet.
    context.canvas.drawRect(offset & size, Paint()..color = const Color(0xFFE53935));
  }
}

// 3. dart:ui layer: record a Picture directly, no framework at all.
ui.Picture recordRedBox() {
  final recorder = ui.PictureRecorder();
  final canvas = ui.Canvas(recorder);
  canvas.drawRect(
    const ui.Rect.fromLTWH(0, 0, 100, 100),
    ui.Paint()..color = const ui.Color(0xFFE53935),
  );
  return recorder.endRecording(); // An immutable list of drawing commands.
}
```

### Observing frames and phases

`SchedulerBinding` exposes the frame pipeline. This is useful for logging slow frames in production or for tests that need to wait for the next frame.

```dart
import 'dart:ui' show FrameTiming;

import 'package:flutter/scheduler.dart';
import 'package:flutter/widgets.dart';

void installFrameMonitor() {
  // Called in batches with real timings measured by the engine.
  SchedulerBinding.instance.addTimingsCallback((List<FrameTiming> timings) {
    for (final timing in timings) {
      final build = timing.buildDuration; // UI thread: animate, build, layout, paint.
      final raster = timing.rasterDuration; // Raster thread.
      if (build.inMilliseconds > 16 || raster.inMilliseconds > 16) {
        debugPrint('Slow frame: build=${build.inMilliseconds}ms '
            'raster=${raster.inMilliseconds}ms');
      }
    }
  });
}

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  installFrameMonitor();
  runApp(const Center(child: Text('Hello', textDirection: TextDirection.ltr)));
}
```

### Calling the platform: channel vs direct interop

Both of these cross the embedder boundary. The channel is asynchronous and message based. Direct interop (generated by FFIgen or JNIgen) is a function call, and with merged threads it can be synchronous on the main thread.

```dart
import 'package:flutter/services.dart';

// Classic platform channel: async, serialized through the engine's
// binary messenger, handled on the platform thread by native code.
const _battery = MethodChannel('com.example/battery');

Future<int> batteryLevel() async {
  final level = await _battery.invokeMethod<int>('getBatteryLevel');
  return level ?? -1;
}

// With FFIgen or JNIgen you instead import generated Dart bindings and call
// the native API directly, for example a generated class wrapping an
// Android or Apple API. No message encoding, no channel name strings.
```

## Pitfalls and interview traps

> [!TRAP]
> "Flutter uses native widgets under the hood." It does not. Flutter widgets are Dart objects drawn by Flutter's renderer. Only platform views (maps, web views, some ads SDKs) embed real native views, and those are the exception, with a measurable cost.

> [!TRAP]
> "Dart is single-threaded, so Flutter is single-threaded." Your Dart code runs on one isolate's event loop, but the engine uses several threads: the raster thread, an IO pool, and the platform thread (merged with the UI isolate on iOS and Android since 3.29). Background isolates add more. A frame can be janky because of the raster thread even when your Dart code is fast.

> [!TRAP]
> "The widget tree is what gets drawn." Widgets are configuration. Drawing comes from render objects that record into layers, and the raster thread draws the layer tree. Confusing these layers leads to wrong performance advice like "reduce the number of widgets" when the real cost is a `saveLayer` on the raster thread.

> [!WARNING]
> Do not put heavy synchronous work in a gesture handler or `build`. With merged threads it blocks both Flutter frames and the platform's main thread.

## Interview questions

### Q1. What is fundamentally different about how Flutter renders UI compared with native and React Native?

Flutter draws every pixel itself. The embedder gives it a single surface, and the framework and engine produce all text, shapes and images on that surface with Impeller or Skia. Native apps use the platform's own widget toolkit, and React Native maps each component to a real platform view through Fabric.

The consequence is a near-identical UI on every platform and a rendering model fully under Flutter's control, without a bridge on the UI hot path. The cost is that platform look and feel, accessibility and text input are re-implemented and must track OS changes, and embedding native views requires platform views.

### Q2. Describe Flutter's layered architecture.

Three layers. The **framework** is Dart: design packages (`material_ui`, `cupertino_ui`), then Widgets, Rendering, Animation/Painting/Gestures and Foundation, sitting on `dart:ui`. The **engine** is C++ and shared across platforms: the renderer (Impeller or Skia), the Dart runtime, text layout and the platform messaging plumbing. The **embedder** is platform-specific code that provides the surface, vsync, input events, lifecycle, accessibility bridge and plugin registration.

Each layer only depends on the ones below it, so you can drop down a level when you need to: write a custom `RenderObject`, or even paint with `dart:ui` directly.

### Q3. What is `dart:ui`?

It is the lowest-level Dart library, the API the engine exposes to Dart. It contains `Canvas`, `Paint`, `Path`, `Picture`, `PictureRecorder`, `SceneBuilder`, `Scene`, `PlatformDispatcher`, `FlutterView`, `Image` and text primitives. The framework is built entirely on top of it. If you deleted the framework you could still render a frame by recording a `Picture`, building a `Scene` and calling `FlutterView.render`.

### Q4. What threads does Flutter use, and what runs on each?

The **platform thread** is the OS main thread where the embedder and plugin handlers run. The **UI thread** runs the root Dart isolate: your code plus build, layout and paint recording. Since 3.29 on iOS and Android, the UI isolate runs on the platform main thread. The **raster thread** takes the layer tree and turns it into GPU commands. The **IO thread pool** decodes images and loads assets.

In DevTools you diagnose jank by which lane is slow: a slow UI lane means expensive Dart work; a slow raster lane means expensive drawing, such as `saveLayer`, large blurs or huge images.

### Q5. What changed when Flutter merged the UI and platform threads, and why does it matter?

The Dart UI isolate now executes on the platform's main thread on iOS and Android. Previously every call between Dart and the platform crossed threads asynchronously.

It matters because synchronous calls into main-thread-only APIs (UIKit, many Android APIs) are now possible through FFI. That is the foundation that makes FFIgen and JNIgen direct interop practical, and why Pigeon added an opt-in mode that generates them. The trade-off: long synchronous Dart work now also blocks the platform main thread, which can cause ANRs on Android, so isolates matter even more.

### Q6. Walk me through how a single frame is produced.

Something calls `scheduleFrame`, which requests a vsync. When vsync arrives:

1. `handleBeginFrame` runs transient callbacks, so tickers advance animations.
2. Microtasks flush.
3. `handleDrawFrame` runs `drawFrame`: the `BuildOwner` rebuilds dirty elements, the `PipelineOwner` flushes layout, compositing bits and paint, the render view composites the layer tree into a `Scene`, and semantics are flushed.
4. Post-frame callbacks run.
5. The layer tree goes to the raster thread, which rasterizes it with Impeller or Skia and the GPU presents it.

The UI and raster threads are pipelined, so frame N rasterizes while frame N+1 builds.

### Q7. What does the embedder do, and why should a senior engineer care?

It hosts the engine on a platform: creates the rendering surface, forwards input and vsync, maps lifecycle events, bridges accessibility, registers plugins and runs platform channel handlers. On Android it is `FlutterActivity`, `FlutterFragment`, `FlutterEngine` and `FlutterView`; on iOS `FlutterViewController` and `FlutterEngine`.

It matters for Add-to-App, custom embedded devices, startup time (pre-warming an engine), memory (each engine has a cost; `FlutterEngineGroup` shares resources), and debugging lifecycle or keyboard bugs that only reproduce in a native shell.

### Q8. Why can Flutter hit 120 Hz when each frame looks like it needs build, layout, paint and raster?

Because the work is split across two threads and pipelined. The UI thread only has to produce a layer tree within the frame budget (about 8.3 ms at 120 Hz), and the raster thread separately has roughly the same budget to draw the previous frame. Add to that incremental work: only dirty elements rebuild, only dirty render objects relayout (bounded by relayout boundaries), and only dirty repaint boundaries repaint. Most frames touch a small part of the tree.

### Q9. Compare Flutter, React Native and native. When would you not choose Flutter?

Flutter: one rendering model, near-identical UI everywhere, Dart AOT, strong for custom branded UI and many platforms from one team. React Native: real native controls, JavaScript/TypeScript, JSI and Fabric in the New Architecture, strong for teams with React skills and apps that must feel exactly like the OS. Native: best platform fidelity and the newest APIs on day one.

I would not choose Flutter when the product is dominated by platform surfaces Flutter cannot draw (home screen widgets, watch apps, extensions, App Clips at very small size limits), when the UI must track the latest OS design language exactly on release day, or when the app is mostly embedded native views such as maps and video where platform view overhead dominates. In those cases native, or native shells with Flutter modules, is the better fit.

### Q10. How does Flutter embed a native view, and what does it cost?

Through **platform views**: `AndroidView` and `UiKitView` (and higher-level helpers in plugins like maps and web views). The native view is rendered by the OS and composed with Flutter's own content. Depending on the platform and mode, that means extra composition layers, thread synchronization, or rendering the native view to a texture.

The cost shows up as extra raster and composition work, interactions with gestures and keyboard focus, and sometimes visual artifacts at boundaries. In interviews, say you minimize the number of simultaneous platform views, avoid placing them in scrolling lists where possible, and measure with the performance overlay.

### Q11. Where does text layout happen in Flutter?

In the engine. The framework's `TextPainter` and `RenderParagraph` build a paragraph through `dart:ui` (`ParagraphBuilder`), and the engine performs shaping and line breaking using SkParagraph, HarfBuzz and ICU, with font fallback. That is why text metrics are computed during layout and why measuring text (`TextPainter.layout`) is not free.

### Q12. What happens on the web, where there is no C++ engine process?

The web engine re-implements the engine layer for the browser. The Dart code is compiled to JavaScript (dart2js) or WebAssembly (dart2wasm). Rendering uses CanvasKit (Skia compiled to WebAssembly) or skwasm. Impeller is not used on the web. The Wasm build runs by default on Chromium browsers; since Flutter 3.50 you can opt in to it on Safari 26.2+ and Firefox 147+, and other browsers fall back to the JavaScript build. There are no isolates on the web, so `compute` runs on the main thread there.

## Recap

- Flutter owns its pixels: one surface, everything drawn by its renderer, no UI bridge.
- Three layers: framework (Dart), engine (C++: renderer, Dart runtime, text, messaging), embedder (platform host).
- Material and Cupertino are now the `material_ui` and `cupertino_ui` packages; the built-ins are deprecated in 3.50.
- Threads: platform, UI isolate (merged with the platform main thread on iOS and Android since 3.29), raster, IO pool.
- A frame: vsync, animate, microtasks, build, layout, compositing bits, paint, composite, semantics, post-frame, raster.
- UI and raster threads are pipelined, so each has roughly a full frame budget.
- Painting records commands into layers; the raster thread does the actual drawing.
- Platform views are the exception, not the rule, and they cost composition work.
- Choose Flutter for custom UI across platforms; choose native for platform-only surfaces and day-one OS fidelity.
