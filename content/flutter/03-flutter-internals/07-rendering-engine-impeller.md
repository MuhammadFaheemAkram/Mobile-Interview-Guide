---
title: Rendering Engine and Impeller
summary: Skia vs Impeller, why Impeller exists, backends and platform status, saveLayer costs, diagnosing raster jank, and custom fragment shaders.
level: senior
tags: [flutter, impeller, skia, rendering, raster, shaders, performance]
checked: 2026-12-23
---

## Overview

The renderer is the part of the engine that turns Flutter's layer tree into GPU commands on the raster thread. For most of Flutter's history that was **Skia**, Google's 2D graphics library also used by Chrome and Android. Today the default on mobile and desktop is **Impeller**, a renderer the Flutter team built specifically for Flutter.

Interviewers ask about this for two reasons. Historically the most visible Flutter performance complaint was **first-run animation jank caused by shader compilation**, and Impeller exists to remove it. And senior candidates are expected to diagnose **raster-thread jank** (expensive drawing) separately from UI-thread jank (expensive Dart), which requires knowing what the renderer does with clips, opacity, blurs and layers.

Current platform status (Flutter 3.50):

| Platform | Renderer | Backend | Opt-out |
|---|---|---|---|
| iOS | Impeller only | Metal | None; Skia is no longer available on iOS |
| Android API 29+ with Vulkan | Impeller (default) | Vulkan | Manifest flag or `--no-enable-impeller` |
| Android API 29+ without usable Vulkan | Impeller (automatic fallback) | OpenGL ES | Same as above |
| Android below API 29 | Skia | OpenGL ES | Not needed; Impeller is not used there |
| macOS | Impeller (default since 3.47) | Metal | `FLTEnableImpeller` in `Info.plist` or `--no-enable-impeller`, for now |
| Windows, Linux | Impeller (default since 3.47) | OpenGL (through ANGLE on Windows) | A setting in the native runner or `--no-enable-impeller`, for now |
| Web | Skia via CanvasKit, or skwasm | WebGL / Wasm | Impeller is not used on the web |

## How it works under the hood

### What the renderer does

On every frame the UI thread produces a **layer tree**: container layers (transforms, clips, opacity, filters) and picture layers holding recorded drawing commands (`drawRect`, `drawPath`, `drawImage`, text). The raster thread's **rasterizer** walks that tree and produces GPU work:

```mermaid
flowchart LR
  A["Layer tree from UI isolate"] --> B["Rasterizer on raster thread"]
  B --> C["Renderer: Impeller or Skia"]
  C --> D["Convert paths and text into geometry"]
  D --> E["Pick shader pipelines"]
  E --> F["Encode command buffers"]
  F --> G["GPU via Metal, Vulkan or OpenGL ES"]
  G --> H["Present to the surface"]
```

Each draw call needs a **shader program**: a small GPU program that decides the colour of each pixel for that kind of drawing (solid fill, gradient, image with a filter, blur, anti-aliased edge and so on). How and when those programs are created is the core difference between Skia and Impeller.

### Skia and the shader compilation problem

Skia generates shaders **dynamically**. When it meets a new combination of drawing features (say, a rounded rect clip with a linear gradient and an opacity), it generates shader source in its SkSL language, translates it for the backend, and asks the GPU driver to compile it, **at runtime, on the raster thread, the first time that combination is drawn**.

Driver compilation can take tens or hundreds of milliseconds. If that happens in the middle of an animation, the frame misses its deadline: the classic "the first time I open this page the transition stutters, the second time it is smooth". On iOS this was especially bad because Metal shader compilation was expensive and there was no persistent cache across launches that Flutter could fully rely on.

The workaround was **SkSL warm-up**: run the app in profile mode with `--cache-sksl`, exercise every animation, export the captured shaders and bundle them with `--bundle-sksl-path`. It was brittle (device- and driver-specific, had to be redone when UI changed) and never covered everything.

### Why Impeller was built

Impeller's design goal is **predictable performance**: no surprise work at runtime that depends on what you happen to draw.

- **All shaders are compiled ahead of time.** Impeller uses a small, fixed set of shaders written in GLSL and compiled offline by the engine's shader compiler (`impellerc`) into each backend's format (Metal Shading Language, SPIR-V for Vulkan, GLSL ES). They ship inside the engine. There is no runtime shader generation, so **first-run shader compilation jank is gone**.
- **Pipeline state objects are built up front.** Expensive GPU state setup happens at startup, not mid-animation.
- **Dynamic content becomes data, not code.** Different colours, gradients and geometry are fed to the same precompiled shaders as uniforms and vertex data.
- **Paths are tessellated** into triangles that the GPU draws with simple shaders, instead of relying on complex per-feature shaders.
- **Designed for modern, explicit APIs** (Metal and Vulkan), with multithreaded command encoding.
- **Instrumented**: Impeller annotates its GPU work so platform GPU tools (Xcode's Metal debugger, Android GPU Inspector) can show what each pass is doing.

The trade-off: Impeller had to re-implement Skia's long tail of features and quirks. Early releases had fidelity bugs (text rendering differences, some blend modes and filters) and some workloads were slower at first. That is why Android kept an opt-out and why rollout went platform by platform.

| | Skia | Impeller |
|---|---|---|
| Shader creation | Generated and compiled at runtime when first needed | Fixed set, precompiled when the engine is built |
| First-run jank | Yes, mitigated by brittle SkSL warm-up | Eliminated by design |
| Target APIs | Many (OpenGL, Vulkan, Metal, CPU) | Metal, Vulkan, OpenGL ES |
| Scope | General-purpose 2D library | Built only for Flutter's needs |
| Performance profile | Excellent steady state, occasional large spikes | More predictable frame times |
| Web | Used (CanvasKit) | Not used |

### Backends and current status

- **iOS and macOS**: Metal. On iOS Impeller is the only renderer; the old opt-out no longer exists.
- **Android**: Vulkan on API 29 and above when the device supports it. Devices on API 29+ without suitable Vulkan support fall back automatically to Impeller's OpenGL ES backend, and devices below API 29 still use the legacy Skia renderer on OpenGL ES (the Flutter docs call both cases "the legacy OpenGL renderer"). You do not need to configure this.
- **Desktop**: Impeller is the default on macOS, Windows and Linux since Flutter 3.47. An opt-out still exists there, but the Flutter docs say it will be removed.
- **Web**: still Skia, through CanvasKit (Skia compiled to WebAssembly) or skwasm. Impeller does not run on the web.

Opting out on Android, for example while you report a rendering bug:

```xml
<!-- android/app/src/main/AndroidManifest.xml, inside <application> -->
<meta-data
    android:name="io.flutter.embedding.android.EnableImpeller"
    android:value="false" />
```

```bash
# Or for a single debug or profile run:
flutter run --no-enable-impeller
```

> [!WARNING]
> Treat the opt-out as temporary. File a reproducible bug with the Flutter team, and plan to remove it: the legacy path gets less attention over time, and iOS already has no opt-out at all, so any visual issue must be solved within Impeller there anyway.

### The raster thread and the GPU

Raster work is separate from Dart work. In DevTools, a janky frame shows two bars: **UI** (build, layout, paint recording) and **Raster** (rasterizer plus GPU submission). If the raster bar is the long one, optimizing `build` does nothing.

Common raster-thread costs:

- **`saveLayer`**: an offscreen render target. See below.
- **Large blurs**: `BackdropFilter` and `ImageFilter.blur` sample many pixels per output pixel; a full-screen backdrop blur is expensive every frame it is visible.
- **Anti-aliased clips with save layers**: `Clip.antiAliasWithSaveLayer` is the most expensive clip behaviour. `Clip.hardEdge` is cheapest, `Clip.antiAlias` is in between.
- **Huge images**: decoding a 4000x3000 photo to show it in a 100x100 avatar wastes memory and upload bandwidth. Use `cacheWidth`/`cacheHeight` or `ResizeImage`.
- **Overdraw**: many full-screen translucent layers stacked on each other.
- **Platform views**: extra composition and synchronization with native views.

### Why saveLayer is expensive

`Canvas.saveLayer` tells the renderer: "draw what follows into a separate offscreen buffer, then composite that buffer back with some effect". On a GPU that means:

1. Allocate (or reuse) an offscreen texture.
2. **Switch render targets**, which on mobile tile-based GPUs forces the current work to be flushed to memory.
3. Draw the children into the offscreen texture.
4. Switch back and draw the texture onto the original target with the effect (opacity, blend mode, colour filter).

Render target switches are among the most expensive operations on mobile GPUs. Flutter widgets that may trigger save layers include:

| Widget or setting | Why it may need a layer | Cheaper alternative |
|---|---|---|
| `Opacity` over complex children | Children must be composed first, then faded as a group | For a single image or colour, apply alpha to the paint (`color.withValues(alpha: ...)`, `Image` `opacity`). `FadeTransition` and `AnimatedOpacity` avoid rebuilds and repaints, but pay the same raster cost while partly transparent |
| `ShaderMask`, `ColorFiltered` | Effect applies to the composited result | Bake the effect into assets, or apply to a single image |
| `BackdropFilter` | Reads and filters what is behind | Limit the area with a `ClipRect`; avoid animating it |
| `Clip.antiAliasWithSaveLayer` | Explicit save layer for perfect edges | `Clip.antiAlias` or `Clip.hardEdge` |
| Some blend modes in `CustomPainter` | Need the destination as input | Avoid unless necessary |

> [!TIP]
> In custom painting, never call `saveLayer` per item in a loop. If you need group opacity for one shape, put the alpha in the `Paint` instead.

### Diagnosing raster jank

A practical workflow, with every measurement taken on a **real device in profile mode** (`flutter run --profile`), never in debug or on an emulator:

1. **Performance overlay** (`showPerformanceOverlay: true` on the app, or the DevTools toggle) shows the UI and raster graphs live. Red bars in the raster graph point to drawing cost.
2. **DevTools Performance view**: select a janky frame and inspect the raster thread events in the timeline. Look for unexpectedly long rasterization and many offscreen passes.
3. **Bisect the widget tree**: framework debug flags such as `debugDisableOpacityLayers`, `debugDisableClipLayers` and `debugDisablePhysicalShapeLayers` (from `package:flutter/rendering.dart`) temporarily turn layer effects off. They work **only in debug builds** (they are read inside asserts), so use them to find which effects are on screen, then remove the suspect in code and compare raster times in profile mode.
4. **Check images**: DevTools "Highlight oversized images" (`debugInvertOversizedImages`) inverts images decoded far larger than displayed (also debug builds only).
5. **Use platform GPU tools** for deep dives: Xcode's Metal frame capture on iOS, Android GPU Inspector or Perfetto on Android. Impeller labels its passes, so these tools show which Flutter operation produced which GPU work.
6. **Fix and re-measure**: remove or shrink the effect, replace `Opacity` with alpha in paints, add `cacheWidth` to images, limit blur area, or move a frequently repainting region behind a `RepaintBoundary` so static content is not re-rasterized.

```mermaid
flowchart TD
  A["Janky frame in profile mode"] --> B{"Which bar is long?"}
  B -->|"UI"| C["Dart cost: build, layout, sync work. See performance topic"]
  B -->|"Raster"| D["Drawing cost"]
  D --> E["Find effects with debug-build layer flags, confirm in profile"]
  E --> F["Check oversized images"]
  F --> G["Inspect GPU passes with Metal capture or AGI"]
  G --> H["Remove saveLayer sources, limit blurs, resize images"]
```

> [!SENIOR]
> On a large app, raster regressions are best caught before users see them: run a fixed set of scripted scrolls and transitions with `integration_test` in profile mode on a couple of reference devices in CI, record frame timing summaries (average and worst raster times, missed frames), and fail or flag the build when they regress beyond a threshold. Impeller's predictable frame times make these budgets far more stable than they were with Skia.

### Custom fragment shaders

Flutter lets you write your own **fragment shaders** in GLSL and use them as a `Paint.shader`. They are compiled at **build time** (by the same shader compiler Impeller uses) and loaded with `FragmentProgram`.

Steps:

1. Write a `.frag` file in GLSL. Include Flutter's runtime effect header, declare `uniform`s for inputs (size, time, colours, samplers) and an `out vec4` colour, and use `FlutterFragCoord()` to get the pixel position.
2. Declare it in `pubspec.yaml` under `flutter: shaders:`.
3. Load it once with `FragmentProgram.fromAsset`, create a `FragmentShader`, set uniforms by index with `setFloat` (and `setImageSampler` for images), and assign it to a `Paint`.

```yaml
# pubspec.yaml
flutter:
  shaders:
    - shaders/ripple.frag
```

```dart
import 'dart:ui' as ui;

import 'package:flutter/scheduler.dart';
import 'package:flutter/widgets.dart';

class RippleBackground extends StatefulWidget {
  const RippleBackground({super.key});

  @override
  State<RippleBackground> createState() => _RippleBackgroundState();
}

class _RippleBackgroundState extends State<RippleBackground>
    with SingleTickerProviderStateMixin {
  ui.FragmentShader? _shader;
  late final Ticker _ticker;
  double _seconds = 0;

  @override
  void initState() {
    super.initState();
    _load();
    _ticker = createTicker((elapsed) {
      setState(() => _seconds = elapsed.inMicroseconds / 1e6);
    })..start();
  }

  Future<void> _load() async {
    // Compiled at build time; loading is cheap and done once.
    final program = await ui.FragmentProgram.fromAsset('shaders/ripple.frag');
    if (!mounted) return;
    setState(() => _shader = program.fragmentShader());
  }

  @override
  void dispose() {
    _ticker.dispose();
    _shader?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final shader = _shader;
    if (shader == null) return const SizedBox.expand();
    return RepaintBoundary(
      // Isolate the per-frame repaint from the rest of the screen.
      child: CustomPaint(
        size: Size.infinite,
        painter: _ShaderPainter(shader, _seconds),
      ),
    );
  }
}

class _ShaderPainter extends CustomPainter {
  _ShaderPainter(this.shader, this.seconds);

  final ui.FragmentShader shader;
  final double seconds;

  @override
  void paint(Canvas canvas, Size size) {
    // Uniform indexes follow declaration order in the .frag file:
    // uniform vec2 uSize; uniform float uTime;
    shader
      ..setFloat(0, size.width)
      ..setFloat(1, size.height)
      ..setFloat(2, seconds);
    canvas.drawRect(Offset.zero & size, Paint()..shader = shader);
  }

  @override
  bool shouldRepaint(_ShaderPainter oldDelegate) => oldDelegate.seconds != seconds;
}
```

Uniform values are set by **float index in declaration order**: a `vec2` takes two consecutive indexes. Shaders are a good fit for effects that would otherwise need many layers or images (animated gradients, shimmer, noise, distortion), and they run entirely on the GPU, but every pixel runs the program every frame, so keep them simple and confine them to the area that needs them.

### Flutter GPU (preview)

**Flutter GPU** is a low-level API that exposes Impeller's rendering primitives (buffers, textures, shader pipelines, render passes) to Dart, so packages can build custom renderers, including 3D scene rendering, on top of Flutter. It is a **preview**: it must be explicitly enabled, requires Impeller, and its API may change. Mention it as an emerging capability for 3D and custom rendering; do not present it as a production default.

## Code examples

### Replacing expensive effects

```dart
// Expensive: Opacity over a complex subtree may need an offscreen layer,
// and a static 0.5 opacity is paid on every rasterization.
Opacity(
  opacity: 0.5,
  child: Image.asset('assets/hero.png'),
);

// Cheaper: the image applies alpha while drawing, no group layer needed.
Image.asset(
  'assets/hero.png',
  opacity: const AlwaysStoppedAnimation(0.5),
);

// Animated fades: FadeTransition updates only the OpacityLayer's alpha each
// frame; the child is not rebuilt or repainted (the raster blend still costs).
FadeTransition(opacity: animation, child: const ExpensiveCard());
```

### Decoding images at display size

```dart
class Avatar extends StatelessWidget {
  const Avatar({super.key, required this.url});

  final String url;

  @override
  Widget build(BuildContext context) {
    // Decode at the physical size actually needed, not the source size.
    final dpr = MediaQuery.devicePixelRatioOf(context);
    return ClipOval(
      child: Image.network(
        url,
        width: 48,
        height: 48,
        fit: BoxFit.cover,
        // Saves decode time, memory and GPU upload. Fine for square or portrait
        // photos; a wide photo needs cacheHeight instead or `cover` upscales it.
        cacheWidth: (48 * dpr).round(),
      ),
    );
  }
}
```

### Limiting a blur to a small area

```dart
import 'dart:ui' as ui;

import 'package:material_ui/material_ui.dart';

class FrostedBar extends StatelessWidget {
  const FrostedBar({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    // ClipRect bounds the backdrop filter to the bar instead of the whole screen.
    return ClipRect(
      child: BackdropFilter(
        filter: ui.ImageFilter.blur(sigmaX: 12, sigmaY: 12),
        child: ColoredBox(
          color: colors.surface.withValues(alpha: 0.6),
          child: child,
        ),
      ),
    );
  }
}
```

## Pitfalls and interview traps

> [!TRAP]
> "Impeller makes Flutter faster at everything." Impeller's main win is **predictability**: no runtime shader compilation and fewer large spikes. Some workloads were initially slower than Skia's mature optimizations. The honest claim is smoother first runs and more consistent frame times.

> [!TRAP]
> "Run SkSL warm-up to fix first-frame jank." That technique only applied to Skia. With Impeller there is no runtime shader compilation to warm up, and on iOS Skia is no longer available at all.

> [!TRAP]
> "My frame is janky, so I should reduce rebuilds." Only if the **UI** bar is the problem. If the **raster** bar is long, the cost is in drawing: save layers, blurs, clips, oversized images. Measure which thread is slow first.

> [!WARNING]
> Never profile rendering in debug mode or on simulators and emulators. Debug mode is JIT with asserts, and simulators use different GPU paths. Use profile mode on real, ideally low-end, devices.

## Interview questions

### Q1. What is Impeller and why did Flutter build it?

Impeller is Flutter's own renderer, replacing Skia on mobile and desktop. It was built to remove shader compilation jank: Skia generated and compiled shaders at runtime the first time a drawing combination appeared, causing dropped frames in first-run animations. Impeller precompiles a fixed set of shaders when the engine is built and creates pipeline state up front, so frame times are predictable. It targets Metal and Vulkan directly, with an OpenGL ES backend as fallback, and is instrumented for platform GPU tools.

### Q2. Explain shader compilation jank.

GPUs need compiled shader programs for each kind of drawing. Skia generated new shader variants as it encountered new combinations of effects and asked the driver to compile them on the raster thread at that moment. Compilation could take tens of milliseconds or more, so the first frame using a new combination missed its deadline. It was most visible on first launch and on iOS. Subsequent frames were smooth because the shader was cached.

### Q3. What is the current Impeller status per platform?

iOS: Impeller only, on Metal, no opt-out. Android: default on API 29+ devices with Vulkan; API 29+ devices without usable Vulkan fall back automatically to Impeller on OpenGL ES, and devices below API 29 still use Skia; you can opt out with the `EnableImpeller` manifest flag or `--no-enable-impeller`. macOS, Windows and Linux: default since 3.47, with an opt-out that is due to be removed. Web: not used; web renders with CanvasKit or skwasm.

### Q4. How do you disable Impeller on Android, and when would you?

Add `io.flutter.embedding.android.EnableImpeller` with value `false` as `meta-data` in the application element of the manifest, or pass `--no-enable-impeller` to `flutter run`. I would only do it temporarily for a confirmed rendering regression on specific devices, with a bug filed upstream and a plan to remove it, because the legacy path is not where improvements happen.

### Q5. What is saveLayer and why is it expensive?

It redirects drawing into an offscreen buffer so an effect can be applied to the group, then composites the buffer back. That requires allocating a texture and switching render targets twice, which on tile-based mobile GPUs flushes work to memory. Widgets like `Opacity` over complex children, `ShaderMask`, `ColorFiltered`, `BackdropFilter` and `Clip.antiAliasWithSaveLayer` can introduce it. Avoid it in hot paths and loops.

### Q6. How do you tell whether jank is on the UI thread or the raster thread?

Run in profile mode on a real device and look at the performance overlay or the DevTools frame chart. Each frame has a UI bar (Dart: build, layout, paint recording) and a raster bar (rasterizing the layer tree on the GPU). The long one tells you where to look. UI jank is fixed with fewer or cheaper rebuilds, isolates and layout fixes; raster jank with cheaper drawing.

### Q7. Walk me through diagnosing raster jank.

Reproduce in profile mode on a low-end device. Confirm the raster bar is the problem. Inspect the frame's raster events in DevTools. In a debug build, toggle `debugDisableOpacityLayers`, `debugDisableClipLayers` and `debugDisablePhysicalShapeLayers` and highlight oversized images to find suspects (these tools do nothing in profile mode), then remove a suspect in code and compare raster times in profile. For deep cases capture a GPU frame with Xcode or Android GPU Inspector, where Impeller's labels show the expensive pass. Fix by removing save layers, bounding blurs, resizing images, and isolating repainting regions, then re-measure.

### Q8. Why is Opacity sometimes expensive, and what do you use instead?

`Opacity` applies alpha to its whole subtree as a group, which may need an offscreen layer and recomposition each frame. For a single image or shape, put the alpha in the paint or use `Image`'s `opacity` parameter. For animations, use `FadeTransition` or `AnimatedOpacity`, which only update the `OpacityLayer`'s alpha without rebuilding or repainting the child; that saves UI-thread work, while the raster thread still blends the group each frame. And `Opacity` at exactly 0 or 1 is optimized away, so the cost is in the in-between values.

### Q9. How do custom fragment shaders work in Flutter?

You write GLSL in a `.frag` file using Flutter's runtime effect header, declare it under `shaders` in `pubspec.yaml`, and it is compiled at build time. At runtime you load it with `FragmentProgram.fromAsset`, create a `FragmentShader`, set uniforms by float index (and image samplers), and use it as `Paint.shader` in a `CustomPainter`. It runs per pixel on the GPU, so it is powerful for effects but must be kept cheap and bounded.

### Q10. Does Impeller change anything for app developers?

Mostly no: the framework API is identical. What changes is that first-run shader jank disappears, SkSL warm-up becomes irrelevant, some rendering edge cases may look slightly different (worth golden tests on real devices), and profiling uses different engine internals. Teams that relied on Skia-only debugging habits need to update their workflow.

### Q11. Why does the web still use Skia?

Impeller targets native GPU APIs (Metal, Vulkan, OpenGL ES) through the C++ engine. On the web, Flutter runs inside a browser and renders through WebGL and WebAssembly, using CanvasKit (Skia compiled to Wasm) or skwasm. The web engine is a separate implementation, so Impeller does not apply.

### Q12. What is Flutter GPU?

A preview API that exposes Impeller's low-level rendering primitives to Dart: buffers, textures, shaders and render passes. It lets packages build custom renderers, including 3D. It must be explicitly enabled, requires Impeller, and is not yet a stable production API, so I would only use it for experiments or isolated features with a fallback.

> [!SENIOR]
> When a product team asks for heavy visual effects (live blur behind a moving map card, animated gradients across the whole screen), the senior response is to quantify the raster cost on the lowest supported device, propose cheaper equivalents (static blur snapshots, a fragment shader confined to one region, pre-rendered assets), and add a raster-time budget to the performance test suite so the effect cannot silently regress.

## Recap

- The renderer turns the layer tree into GPU commands on the raster thread.
- Skia compiled shaders at runtime, causing first-run jank; SkSL warm-up was a brittle workaround.
- Impeller precompiles a fixed shader set and builds pipelines up front: predictable frames.
- iOS: Impeller only (Metal). Android: Impeller on API 29+ (Vulkan, else OpenGL ES), Skia below API 29, manifest opt-out. Desktop: default since 3.47. Web: Skia (CanvasKit) or skwasm.
- `saveLayer` means an offscreen target and costly render target switches; watch `Opacity`, masks, filters and save-layer clips.
- Diagnose in profile mode on real devices; check which thread is slow before optimizing.
- Layer flags and oversized-image highlighting (debug builds only) find suspects; profile mode and platform GPU tools confirm the cost.
- Fragment shaders are compiled at build time and loaded with `FragmentProgram`.
- Flutter GPU is a preview, low-level rendering API.
