---
title: Custom Painting and RenderObjects
summary: CustomPainter and the Canvas API for charts and rings, and when and how to write your own RenderBox with layout, paint, hit testing and semantics.
level: senior
tags: [flutter, custompainter, canvas, renderobject, renderbox, shaders]
checked: 2026-12-23
---

## Overview

Most UI is composition of existing widgets. Two escape hatches exist when composition is not enough:

- **CustomPaint** with a **CustomPainter** when you need to draw something no widget draws: a chart, a progress ring, a route line on a map overlay, a signature pad.
- A custom **RenderObject** when you need layout behaviour no widget gives you, or you need full control over layout, painting, hit testing and semantics in one place for performance.

Interviewers ask about these to separate people who have used Flutter from people who understand it. A strong answer explains when each tool is appropriate, shows a working painter that does not repaint every frame for no reason, and can sketch a `RenderBox` from memory, including the parts people forget: dry layout, intrinsics, hit testing and semantics.

## How it works under the hood

### Where CustomPaint sits

`CustomPaint` is a `SingleChildRenderObjectWidget` that creates a `RenderCustomPaint`. During the paint phase it calls `painter.paint(canvas, size)`, then paints its child, then calls `foregroundPainter.paint`. The canvas records drawing commands into a picture; the engine rasterises that picture on the raster thread. With Impeller (the only renderer on iOS and the default on Android API 29+), those commands are turned into GPU work using shaders compiled ahead of time.

`CustomPaint` sizes itself to its child if it has one, otherwise to `size` (which defaults to `Size.zero`) constrained by its parent. A childless `CustomPaint` with no size inside a loose parent hands the painter a zero size, so anything drawn relative to `size` is invisible, which is a common first bug.

### The CustomPainter contract

| Member | Role |
| --- | --- |
| `paint(Canvas, Size)` | Issue drawing commands. Must be fast and side-effect free. |
| `shouldRepaint(old)` | Called when a new painter instance replaces the old one. Return `true` only if the output would differ. |
| `CustomPainter({Listenable? repaint})` | A listenable (usually an `Animation`) that triggers repaint without rebuilding the widget. |
| `hitTest(Offset)` | Return `true`/`false` to claim or ignore a hit at that point; `null` defers to the default. |
| `semanticsBuilder` | Returns `CustomPainterSemantics` nodes so screen readers can describe what you drew. |
| `shouldRebuildSemantics(old)` | Like `shouldRepaint` but for the semantics nodes. |

The `repaint` listenable is the key optimisation. If you rebuild a `CustomPaint` with a new painter every animation frame, you also run `build` for the widget that calls `setState` and everything it rebuilds. With `repaint: animation`, the render object calls `markNeedsPaint` directly on each tick, and build and layout are skipped.

### The Canvas API in brief

- Shapes: `drawLine`, `drawRect`, `drawRRect`, `drawCircle`, `drawOval`, `drawArc`, `drawPath`, `drawPoints`, `drawVertices`.
- Images and text: `drawImage`, `drawImageRect`, `drawParagraph`, or a `TextPainter` that lays out and paints text.
- Transforms: `save`/`restore`, `translate`, `rotate`, `scale`, `transform`.
- Clipping: `clipRect`, `clipRRect`, `clipPath`.
- Layers: `saveLayer` creates an offscreen buffer for group opacity or blend modes. It is expensive; avoid it in per-item or per-frame code.

A `Paint` holds `color`, `style` (fill or stroke), `strokeWidth`, `strokeCap`, `strokeJoin`, `shader` (for gradients and image shaders), `maskFilter` (blur), `colorFilter` and `blendMode`. A `Path` is built with `moveTo`, `lineTo`, `quadraticBezierTo`, `cubicTo`, `arcTo`, `addRRect`, `addOval` and `close`; `path.computeMetrics()` gives `PathMetric`s whose `extractPath` lets you animate a line being drawn.

Gradients come from `LinearGradient`, `RadialGradient` and `SweepGradient` via `createShader(rect)`, or from `dart:ui`'s `Gradient.linear` and friends.

### When to write a RenderObject

Reach for a custom render object when:

- The parent's size depends on its children in a way no widget expresses (a chat bubble that tucks the timestamp onto the last text line when it fits; a "tag row" that shows as many chips as fit plus a "+3" counter).
- You need custom hit testing or gesture handling tied to layout geometry.
- Composition would need intrinsics, `LayoutBuilder` plus post-frame measurement, or `GlobalKey` size lookups, which are slow, cause extra frames, or flicker.
- You are building a reusable, performance-critical primitive (a design-system component, a map overlay layer) that will be used thousands of times.

Do not reach for it when `CustomMultiChildLayout`, `Flow` (for paint-time transforms), `CustomPaint` or plain composition suffices. Render objects are harder to read, review and test, and fewer people on a team can maintain them.

### Anatomy of a RenderBox

```mermaid
flowchart TD
  A["LeafRenderObjectWidget"] -->|"createRenderObject"| B["RenderBox"]
  A -->|"updateRenderObject on rebuild"| B
  B --> C["setters call markNeedsLayout or markNeedsPaint"]
  C --> D["performLayout: set size from constraints"]
  D --> E["paint: draw with context.canvas at offset"]
  E --> F["hitTestSelf and handleEvent"]
  F --> G["describeSemanticsConfiguration"]
```

- **Widget side**: a `LeafRenderObjectWidget` (no children), `SingleChildRenderObjectWidget` or `MultiChildRenderObjectWidget`. It implements `createRenderObject` and `updateRenderObject`. The widget is rebuilt often; the render object persists and only its properties change.
- **Setters**: each property setter compares, stores, and calls the cheapest invalidation: `markNeedsLayout` if size or child layout changes, `markNeedsPaint` if only appearance changes, `markNeedsSemanticsUpdate` if accessibility output changes.
- **Layout**: `performLayout` must set `size`, which must satisfy `constraints`. Implement `computeDryLayout` so parents can ask "what size would you be?" without side effects, and the intrinsic methods if your size has a natural minimum or maximum.
- **Paint**: `paint(PaintingContext context, Offset offset)` draws at `offset`, which is your position in the current layer. Forgetting to add `offset` is the most common bug: everything draws at the top-left of the layer.
- **Hit testing**: `hitTest` checks bounds and calls `hitTestChildren` and `hitTestSelf`. Return `true` from `hitTestSelf` to receive pointer events in `handleEvent`, where you feed them to gesture recognizers.
- **Semantics**: override `describeSemanticsConfiguration` to set label, value, actions and flags.
- **Lifecycle**: `attach`/`detach` when entering and leaving the tree; `dispose` to release recognizers and other resources.

### Multi-child render objects and ParentData

Each child has a **ParentData** object owned by the parent's layout protocol. A multi-child box usually defines `class MyParentData extends ContainerBoxParentData<RenderBox>`, which gives each child an `offset` and links to its siblings. The render object mixes in `ContainerRenderObjectMixin` (child list management) and `RenderBoxContainerDefaultsMixin` (default paint and hit test for children), overrides `setupParentData` to install its parent data type, and in `performLayout` lays out each child, reads its `size`, and writes its `offset`. This is exactly how `RenderFlex` and `RenderStack` work, and why `Expanded` and `Positioned` are `ParentDataWidget`s.

### Relayout and repaint boundaries

When `markNeedsLayout` is called, Flutter walks up until it finds a **relayout boundary**: a render object whose size cannot change as a result of its child's layout (tight constraints, `sizedByParent`, or a parent that did not use the child's size). Only that subtree relayouts. Similarly, `markNeedsPaint` walks up to the nearest **repaint boundary**, which has its own layer. A `RepaintBoundary` around an animating painter isolates its repaints from the rest of the screen.

### Fragment shaders

For effects that are pixel-per-pixel (shimmer, ripples, blur variants, noise), Flutter supports custom **fragment shaders** written in GLSL. You list the file under `flutter: shaders:` in `pubspec.yaml`, load it with `FragmentProgram.fromAsset`, create a `FragmentShader`, set uniforms by index with `setFloat`, and assign it to `Paint.shader`. Shaders are compiled at build time, so they work with Impeller without runtime compilation jank.

## Code examples

### An animated progress ring with a gradient

```dart
class ProgressRing extends StatefulWidget {
  const ProgressRing({super.key, required this.progress, this.size = 96});

  final double progress; // 0.0 to 1.0
  final double size;

  @override
  State<ProgressRing> createState() => _ProgressRingState();
}

class _ProgressRingState extends State<ProgressRing>
    with SingleTickerProviderStateMixin {
  late final AnimationController _controller = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 600),
  );
  late Animation<double> _value; // assigned in initState via _animateTo

  @override
  void initState() {
    super.initState();
    _animateTo(widget.progress, from: 0);
  }

  @override
  void didUpdateWidget(ProgressRing oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.progress != widget.progress) {
      _animateTo(widget.progress, from: _value.value);
    }
  }

  void _animateTo(double target, {required double from}) {
    // drive + CurveTween: unlike CurvedAnimation, nothing to dispose.
    _value = _controller.drive(
      Tween(begin: from, end: target)
          .chain(CurveTween(curve: Curves.easeOutCubic)),
    );
    _controller.forward(from: 0);
  }

  @override
  void dispose() {
    _controller.dispose(); // stops the ticker and frees resources
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return RepaintBoundary(
      // Isolates per-frame repaints from the rest of the screen.
      child: CustomPaint(
        size: Size.square(widget.size),
        painter: _RingPainter(
          progress: _value,
          track: colors.surfaceContainerHighest,
          start: colors.primary,
          end: colors.tertiary,
        ),
      ),
    );
  }
}

class _RingPainter extends CustomPainter {
  _RingPainter({
    required this.progress,
    required this.track,
    required this.start,
    required this.end,
  }) : super(repaint: progress); // repaint on each tick, no rebuild

  final Animation<double> progress;
  final Color track;
  final Color start;
  final Color end;

  static const _stroke = 10.0;

  @override
  void paint(Canvas canvas, Size size) {
    final rect = Offset.zero & size;
    final arcRect = rect.deflate(_stroke / 2);

    final trackPaint = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = _stroke
      ..color = track;
    canvas.drawArc(arcRect, 0, 2 * math.pi, false, trackPaint);

    final sweep = 2 * math.pi * progress.value;
    final arcPaint = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = _stroke
      ..strokeCap = StrokeCap.round
      ..shader = SweepGradient(
        startAngle: 0,
        endAngle: 2 * math.pi,
        colors: [start, end],
        // Start at 12 o'clock like the arc, turned back a little further so
        // the round start cap does not pick up the end colour.
        transform: GradientRotation(-math.pi / 2 - _stroke / arcRect.width),
      ).createShader(rect);
    canvas.drawArc(arcRect, -math.pi / 2, sweep, false, arcPaint);
  }

  @override
  bool shouldRepaint(_RingPainter old) =>
      old.progress != progress ||
      old.track != track ||
      old.start != start ||
      old.end != end;
}
```

This file needs `import 'dart:math' as math;`.

### A small line chart with a filled area

```dart
class SparklinePainter extends CustomPainter {
  SparklinePainter({required this.points, required this.line, required this.fill});

  final List<double> points; // already normalised to 0.0 - 1.0
  final Color line;
  final Color fill;

  @override
  void paint(Canvas canvas, Size size) {
    if (points.length < 2) return;
    final dx = size.width / (points.length - 1);

    // Build the line path; y is inverted because canvas y grows downwards.
    final path = Path()..moveTo(0, size.height * (1 - points.first));
    for (var i = 1; i < points.length; i++) {
      final x = dx * i;
      final y = size.height * (1 - points[i]);
      final prevX = dx * (i - 1);
      final prevY = size.height * (1 - points[i - 1]);
      // Smooth curve through midpoints.
      final midX = (prevX + x) / 2;
      path.cubicTo(midX, prevY, midX, y, x, y);
    }

    // Area under the line: copy the path and close it along the bottom.
    final area = Path.from(path)
      ..lineTo(size.width, size.height)
      ..lineTo(0, size.height)
      ..close();
    canvas.drawPath(
      area,
      Paint()
        ..shader = LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [fill.withValues(alpha: 0.35), fill.withValues(alpha: 0)],
        ).createShader(Offset.zero & size),
    );

    canvas.drawPath(
      path,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 2
        ..color = line,
    );
  }

  @override
  bool shouldRepaint(SparklinePainter old) =>
      !listEquals(old.points, points) || old.line != line || old.fill != fill;
}
```

`listEquals` comes from `package:flutter/foundation.dart`. A chart that people need to read should also provide semantics, for example a `Semantics` label summarising the trend.

### A complete leaf RenderBox: an interactive star rating

```dart
import 'dart:math' as math;

import 'package:flutter/gestures.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/widgets.dart';

class StarRating extends LeafRenderObjectWidget {
  const StarRating({
    super.key,
    required this.value,
    required this.color,
    this.count = 5,
    this.starSize = 28,
    this.onChanged,
  });

  final int value;
  final int count;
  final double starSize;
  final Color color;
  final ValueChanged<int>? onChanged;

  @override
  RenderStarRating createRenderObject(BuildContext context) {
    return RenderStarRating(
      value: value,
      count: count,
      starSize: starSize,
      color: color,
      onChanged: onChanged,
    );
  }

  @override
  void updateRenderObject(BuildContext context, RenderStarRating renderObject) {
    // Called on every rebuild; setters decide what to invalidate.
    renderObject
      ..value = value
      ..count = count
      ..starSize = starSize
      ..color = color
      ..onChanged = onChanged;
  }
}

class RenderStarRating extends RenderBox {
  RenderStarRating({
    required int value,
    required int count,
    required double starSize,
    required Color color,
    ValueChanged<int>? onChanged,
  })  : _onChanged = onChanged,
        _value = value,
        _count = count,
        _starSize = starSize,
        _color = color {
    _tap = TapGestureRecognizer(debugOwner: this)..onTapUp = _handleTapUp;
  }

  late final TapGestureRecognizer _tap;

  ValueChanged<int>? _onChanged;
  set onChanged(ValueChanged<int>? v) {
    final toggled = (v == null) != (_onChanged == null);
    _onChanged = v; // no repaint needed when this changes
    if (toggled) markNeedsSemanticsUpdate(); // actions appear or disappear
  }

  int _value;
  set value(int v) {
    if (v == _value) return;
    _value = v;
    markNeedsPaint(); // appearance only
    markNeedsSemanticsUpdate(); // screen reader value changed
  }

  int _count;
  set count(int v) {
    if (v == _count) return;
    _count = v;
    markNeedsLayout(); // size depends on count
  }

  double _starSize;
  set starSize(double v) {
    if (v == _starSize) return;
    _starSize = v;
    markNeedsLayout();
  }

  Color _color;
  set color(Color v) {
    if (v == _color) return;
    _color = v;
    markNeedsPaint();
  }

  Size get _preferredSize => Size(_count * _starSize, _starSize);

  // Layout: preferred size clamped to constraints, no side effects.
  @override
  Size computeDryLayout(covariant BoxConstraints constraints) =>
      constraints.constrain(_preferredSize);

  @override
  void performLayout() {
    size = computeDryLayout(constraints);
  }

  // Intrinsics let IntrinsicWidth, Table and friends size us correctly.
  @override
  double computeMinIntrinsicWidth(double height) => _count * _starSize;
  @override
  double computeMaxIntrinsicWidth(double height) => _count * _starSize;
  @override
  double computeMinIntrinsicHeight(double width) => _starSize;
  @override
  double computeMaxIntrinsicHeight(double width) => _starSize;

  // Hit testing: claim every hit inside our bounds.
  @override
  bool hitTestSelf(Offset position) => true;

  @override
  void handleEvent(PointerEvent event, BoxHitTestEntry entry) {
    if (event is PointerDownEvent && _onChanged != null) {
      _tap.addPointer(event); // enter the gesture arena
    }
  }

  void _handleTapUp(TapUpDetails details) {
    final starWidth = size.width / _count;
    final tapped = (details.localPosition.dx / starWidth).floor() + 1;
    _onChanged?.call(tapped.clamp(1, _count));
  }

  @override
  void paint(PaintingContext context, Offset offset) {
    final canvas = context.canvas;
    final starWidth = size.width / _count;
    final radius = math.min(starWidth, size.height) / 2 * 0.9;
    final fill = Paint()..color = _color;
    final outline = Paint()
      ..color = _color
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.5;

    for (var i = 0; i < _count; i++) {
      // Always add offset: it is our position inside the current layer.
      final center = offset + Offset(starWidth * (i + 0.5), size.height / 2);
      canvas.drawPath(_star(center, radius), i < _value ? fill : outline);
    }
  }

  Path _star(Offset c, double r) {
    final path = Path();
    for (var i = 0; i < 10; i++) {
      final radius = i.isEven ? r : r * 0.45;
      final angle = -math.pi / 2 + i * math.pi / 5;
      final p = c + Offset(math.cos(angle) * radius, math.sin(angle) * radius);
      i == 0 ? path.moveTo(p.dx, p.dy) : path.lineTo(p.dx, p.dy);
    }
    return path..close();
  }

  @override
  void describeSemanticsConfiguration(SemanticsConfiguration config) {
    super.describeSemanticsConfiguration(config);
    config
      ..isSemanticBoundary = true
      ..label = 'Rating'
      ..value = '$_value of $_count stars'
      ..textDirection = TextDirection.ltr;
    // Without these, screen reader users could hear the rating but not set it.
    if (_onChanged != null && _value < _count) {
      config
        ..increasedValue = '${_value + 1} of $_count stars'
        ..onIncrease = () => _onChanged?.call(_value + 1);
    }
    if (_onChanged != null && _value > 1) {
      config
        ..decreasedValue = '${_value - 1} of $_count stars'
        ..onDecrease = () => _onChanged?.call(_value - 1);
    }
  }

  @override
  void dispose() {
    _tap.dispose(); // recognizers hold arena state; always dispose
    super.dispose();
  }
}
```

### A multi-child render object: overlapping avatars

The parent's width depends on the children, which `CustomMultiChildLayout` cannot express.

```dart
class _AvatarParentData extends ContainerBoxParentData<RenderBox> {}

class RenderAvatarStack extends RenderBox
    with
        ContainerRenderObjectMixin<RenderBox, _AvatarParentData>,
        RenderBoxContainerDefaultsMixin<RenderBox, _AvatarParentData> {
  RenderAvatarStack({required double overlap}) : _overlap = overlap;

  double _overlap;
  set overlap(double v) {
    if (v == _overlap) return;
    _overlap = v;
    markNeedsLayout();
  }

  @override
  void setupParentData(RenderBox child) {
    if (child.parentData is! _AvatarParentData) {
      child.parentData = _AvatarParentData();
    }
  }

  @override
  void performLayout() {
    var x = 0.0;
    var height = 0.0;
    var child = firstChild;
    while (child != null) {
      child.layout(constraints.loosen(), parentUsesSize: true);
      final data = child.parentData! as _AvatarParentData;
      data.offset = Offset(x, 0);
      x += child.size.width - _overlap;
      height = math.max(height, child.size.height);
      child = data.nextSibling;
    }
    // Our size comes from the children, clamped to constraints.
    size = constraints.constrain(Size(x + (firstChild == null ? 0 : _overlap), height));
  }

  @override
  void paint(PaintingContext context, Offset offset) =>
      defaultPaint(context, offset); // paints children at their offsets

  @override
  bool hitTestChildren(BoxHitTestResult result, {required Offset position}) =>
      defaultHitTestChildren(result, position: position);
}
```

The widget side is a `MultiChildRenderObjectWidget` whose `createRenderObject` returns `RenderAvatarStack(overlap: overlap)` and whose `updateRenderObject` sets `overlap`. In production you would also implement `computeDryLayout` and intrinsics.

### Using a fragment shader

```yaml
flutter:
  shaders:
    - shaders/shimmer.frag
```

```dart
class ShimmerPainter extends CustomPainter {
  ShimmerPainter(this.shader, this.time) : super(repaint: time);

  final ui.FragmentShader shader;
  final Animation<double> time;

  @override
  void paint(Canvas canvas, Size size) {
    // Uniform indices follow declaration order in the .frag file.
    shader
      ..setFloat(0, size.width)
      ..setFloat(1, size.height)
      ..setFloat(2, time.value);
    canvas.drawRect(Offset.zero & size, Paint()..shader = shader);
  }

  @override
  bool shouldRepaint(ShimmerPainter old) => old.shader != shader;
}

// Needs `import 'dart:ui' as ui;`. Load once, for example during start-up:
// final program = await ui.FragmentProgram.fromAsset('shaders/shimmer.frag');
// final shader = program.fragmentShader();
```

## Pitfalls and interview traps

> [!TRAP]
> "`shouldRepaint` returning `true` is safe." It is correct but wasteful: every time the parent rebuilds, the painter repaints even if nothing changed. Conversely, returning `false` while a field actually changed leaves stale pixels. Compare every field that affects output.

> [!TRAP]
> Animating a `CustomPaint` by calling `setState` on every tick and creating a new painter. That runs `build` for the subtree every frame. Pass the `Animation` as the painter's `repaint` listenable so only paint runs.

> [!TRAP]
> In a custom `RenderBox`, drawing at `Offset.zero` instead of `offset`. The canvas belongs to the layer, not to your box, so your drawing lands at the layer origin. Always translate by `offset` or draw relative to it.

> [!WARNING]
> Calling `markNeedsLayout` in a setter that only changes colour forces layout for nothing, and calling only `markNeedsPaint` when size changed leaves a wrong layout. Map each property to the cheapest correct invalidation.

> [!WARNING]
> Creating `Paint`, `Path`, `TextPainter` or shaders inside `paint` for content that never changes allocates every frame. Cache what is static in fields. A `TextPainter` should also be disposed when you are done with it.

> [!TRAP]
> A childless `CustomPaint` with no `size` inside a `Center` usually shows nothing: it sizes to `Size.zero`, and painters draw relative to `size`. Give it a `size` or a sized child.

## Interview questions

### Q1. When do you use CustomPaint, and when do you write a RenderObject?

`CustomPaint` is for drawing: the layout is ordinary (a fixed or parent-given size) and you only need pixels no widget gives you, like a chart or a ring. A custom `RenderObject` is for layout, hit testing or semantics that composition cannot express efficiently, such as a parent whose size depends on measuring its children in a non-standard way. If the problem is "draw this", use a painter. If the problem is "size and position this", try composition and `CustomMultiChildLayout` first, and write a render object when those require intrinsics, `GlobalKey` measurement or extra frames.

### Q2. What does shouldRepaint do, and what happens if you get it wrong?

When the `CustomPaint` widget rebuilds with a new painter instance, the render object calls `newPainter.shouldRepaint(oldPainter)`. If it returns `true`, the render object marks itself as needing paint. Returning `true` always wastes raster and paint time on unchanged frames. Returning `false` when something visible changed leaves the old picture on screen. It is not called on the first paint, and it is not how animation repaints are triggered; that is the `repaint` listenable.

### Q3. How do you animate a CustomPainter efficiently?

Pass the `Animation` (or any `Listenable`) to the `CustomPainter` super constructor as `repaint`. `RenderCustomPaint` listens to it and calls `markNeedsPaint` on each tick, so build and layout are skipped. Read `animation.value` inside `paint`. Wrap the `CustomPaint` in a `RepaintBoundary` so the repaint does not invalidate the parent layer, and make sure the controller is disposed with the `State`.

### Q4. How does hit testing work for a CustomPainter and for a RenderBox?

For a painter, `RenderCustomPaint` asks `painter.hitTest(position)`. Returning `null` uses the default (hit if inside the box); returning `false` lets touches pass through transparent areas, which is useful for a ring where the centre should not be tappable. For a `RenderBox`, `hitTest` first checks `size.contains(position)`, then calls `hitTestChildren` and `hitTestSelf`; if either returns `true`, an entry for this box is added to the result. Each entry later receives pointer events in `handleEvent`, where you typically pass `PointerDownEvent`s to a gesture recognizer with `addPointer`.

### Q5. Walk me through writing a custom leaf RenderBox.

A `LeafRenderObjectWidget` implements `createRenderObject` and `updateRenderObject`. The `RenderBox` stores properties behind setters that compare values and call `markNeedsLayout`, `markNeedsPaint` or `markNeedsSemanticsUpdate`. `performLayout` sets `size` from `constraints`, ideally by delegating to `computeDryLayout` so parents can measure without side effects. Intrinsic methods report natural sizes. `paint` draws with `context.canvas` at `offset`. `hitTestSelf` returns `true` to receive events, `handleEvent` feeds recognizers, `describeSemanticsConfiguration` exposes label, value and actions, and `dispose` releases recognizers.

### Q6. Why do updateRenderObject and setters with equality checks matter?

Widgets are rebuilt constantly; render objects are long-lived. `updateRenderObject` is called on every rebuild of the widget, so it pushes all properties every time. The setters' equality checks are what prevent a rebuild from triggering layout or paint when nothing changed. Without them, any ancestor `setState` that rebuilds your widget would also relayout and repaint it.

### Q7. What is ParentData and why does it exist?

`ParentData` is per-child storage owned and defined by the parent's layout protocol. The parent writes each child's `offset` there during layout and reads it during paint and hit testing. Layout-specific per-child configuration also lives there: `flex` and `fit` in `FlexParentData`, `top/left` in `StackParentData`. That is why `Expanded` and `Positioned` are `ParentDataWidget`s that must sit under the right parent, with only stateless or stateful widgets in between: they write to the child render object's parent data, which only makes sense for a parent that installed that type in `setupParentData`.

### Q8. What are dry layout and intrinsics, and do I need to implement them?

Dry layout (`computeDryLayout`) answers "what size would you be under these constraints?" without changing any state. Intrinsics (min and max width and height) answer the looser question "how big would you like to be?". `IntrinsicWidth`, `IntrinsicHeight` and intrinsic `Table` columns call the intrinsic methods, and parents such as `Wrap` and `Flex` call their children's dry layout when they are measured that way themselves. A missing `computeDryLayout` asserts in debug when something calls it; missing intrinsics silently report 0, so an `IntrinsicHeight` collapses your box. For a reusable component, implement both; for a one-off leaf with a fixed size, it can be trivial.

### Q9. What are relayout and repaint boundaries?

A relayout boundary is a render object whose size cannot be affected by its subtree's layout, because its constraints are tight, it is `sizedByParent`, or its parent does not use its size. `markNeedsLayout` stops propagating upward there, so only that subtree is laid out again. Flutter determines these automatically. A repaint boundary is a render object with its own compositing layer, created by `RepaintBoundary` or `isRepaintBoundary`. Repaints inside it re-record only its layer. Use them around frequently repainting content (animations, a ticking clock) next to static content, but each layer has memory and compositing cost, so measure.

### Q10. What is saveLayer and why is it expensive?

`canvas.saveLayer` allocates an offscreen render target, draws subsequent commands into it, and composites it back with the layer's paint when you call `restore`. It is required for group opacity and some blend modes, but each one costs a render target switch and extra memory bandwidth. `Opacity`, `ShaderMask`, `ColorFiltered` and `Clip.antiAliasWithSaveLayer` can introduce it implicitly; plain `Clip.antiAlias` does not. In a list of items, a `saveLayer` per item is a well-known cause of raster jank; prefer painting with a translucent colour. `FadeTransition` avoids rebuilds, but while partly transparent it can still need an offscreen buffer.

### Q11. How would you make a custom chart accessible?

Canvas drawings are invisible to screen readers. Either wrap the chart in `Semantics` with a summary label ("Earnings this week, up 12 percent, highest on Friday"), or implement `semanticsBuilder` on the painter to expose one `CustomPainterSemantics` node per bar or point with its rect and label so a VoiceOver or TalkBack user can explore it. Also check colour contrast and do not rely on colour alone for series.

### Q12. When would you use a fragment shader instead of CustomPainter?

When the effect is computed per pixel: shimmer, noise, distortions, custom blurs or procedural gradients. Doing that with canvas primitives would mean many draw calls or images; a shader runs on the GPU in parallel. Shaders are declared in `pubspec.yaml`, compiled at build time, loaded with `FragmentProgram.fromAsset`, and fed uniforms by index. The trade-offs are GLSL knowledge on the team, testing (goldens draw the shader in software, so also check it on real devices), and web support differences.

> [!SENIOR]
> On a team, the bar for a custom render object should be explicit: it lives in the design-system package, has golden tests at several sizes and text scales, widget tests for hit testing and semantics, documented invalidation rules for each property, and an owner. The usual senior judgement is "composition first, measure, then go lower", and being able to explain to a reviewer why the lower level was worth its maintenance cost.

### Q13. A ride-tracking screen draws the route polyline and a moving car marker over a map. How would you implement the overlay?

If the map SDK supports native polylines and markers, use them: they move with the map in the native layer and avoid syncing two renderers. If the overlay must be in Flutter (custom styling, animation, or a non-map background), use a `CustomPaint` with the projected points, with the car position driven by an `Animation` through `repaint`, wrapped in a `RepaintBoundary` so only the overlay layer repaints. Precompute and cache the projected `Path` when the camera changes, not on every tick, and interpolate the car between location updates with a short tween so it moves smoothly between GPS fixes. Hit testing for the car uses `hitTest` on the painter or a separate positioned widget for accessibility.

## Recap

- `CustomPainter` draws; a custom `RenderObject` lays out, paints, hit tests and describes semantics.
- `shouldRepaint` compares fields; the `repaint` listenable drives animation without rebuilds.
- Canvas: shapes, paths, gradients via `createShader`, transforms with `save`/`restore`, avoid `saveLayer` in hot paths.
- A leaf `RenderBox`: setters with cheapest invalidation, `performLayout` via `computeDryLayout`, intrinsics, `paint` at `offset`, `hitTestSelf` plus `handleEvent`, semantics, `dispose`.
- `updateRenderObject` runs on every rebuild; equality checks in setters keep it cheap.
- Multi-child boxes use `ContainerBoxParentData`, `ContainerRenderObjectMixin` and the default paint and hit test helpers.
- Relayout boundaries limit layout; `RepaintBoundary` limits repaint at the cost of a layer.
- Fragment shaders are compiled at build time and suit per-pixel effects.
