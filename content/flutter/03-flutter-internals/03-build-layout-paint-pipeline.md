---
title: Build, Layout and Paint Pipeline
summary: Constraints down and sizes up, relayout and repaint boundaries, the dirty lists, layers, hit testing, intrinsics and the scheduler phases.
level: advanced
tags: [flutter, layout, constraints, painting, layers, scheduler, rendering]
checked: 2026-12-23
---

## Overview

The design shows a square avatar placeholder, 48 by 48. On the phone it is a teal bar across the whole screen. The developer checks the numbers in the code, and they are correct:

```dart
ListView(
  children: [
    Container(width: 48, height: 48, color: Colors.teal),
  ],
)
```

The console shows no warning. The height of 48 was accepted and the width of 48 was ignored. A vertical `ListView` gives each child a height without a limit, but only one legal width: its own. The `Container` asked for a size that its parent did not allow. Wrap it in an `Align` and the square is back.

That conversation between parent and child is the layout phase. Every Flutter frame runs the same pipeline: **build**, **layout**, **compositing bits**, **paint**, **composite**, **semantics**. This topic covers what happens after build.

Interviewers ask about it for three reasons:

- **Layout errors** are the most common Flutter crashes in development ("unbounded height", "RenderFlex overflowed"), and the fix only makes sense once you know the constraint protocol.
- **Performance** answers depend on knowing which phase is expensive and how relayout and repaint boundaries limit the damage.
- **Timing bugs** ("I need the size of this widget", "show a dialog after build") are solved with the scheduler phases and post-frame callbacks.

The sentence to remember, from the Flutter documentation: **constraints go down, sizes go up, parent sets position.**

## How it works under the hood

### The layout protocol

Layout is a single pass, top down and then back up:

1. A parent passes **constraints** to each child.
2. Each child picks a **size** that satisfies those constraints and returns it.
3. The parent decides where to put each child, storing the **offset** in the child's `parentData`.

```mermaid
flowchart TD
  P["Parent RenderBox"] -->|"constraints: min and max width and height"| C1["Child A"]
  P -->|"constraints"| C2["Child B"]
  C1 -->|"size"| P
  C2 -->|"size"| P
  P --> POS["Parent writes each child offset into parentData"]
```

A child never knows its own position and cannot choose a size outside its constraints. A parent influences a child's size only through constraints (tight ones leave a single choice). This one-pass design is what makes Flutter layout linear in the number of render objects, unlike constraint solvers (Auto Layout) or multi-pass measure systems.

### BoxConstraints

`BoxConstraints` has four values: `minWidth`, `maxWidth`, `minHeight`, `maxHeight`.

| Kind | Meaning | Example |
|---|---|---|
| **Tight** | `min == max`: the child has exactly one legal size | `SizedBox(width: 100, height: 50)` gives its child tight 100x50; the root `RenderView` passes tight screen size |
| **Loose** | `min == 0`, whatever the max is: any size up to max | `Center` and `Align` loosen constraints for their child |
| **Unbounded** | `max == double.infinity` in an axis | `Column` gives children unbounded height; `ListView` gives its scroll axis unbounded extent |
| **Bounded** | `max` is finite | Most constraints |

The rules that explain most layout errors:

- `Column` passes its children **unbounded height** (and `Row` unbounded width) for non-flexible children, because it wants to know their natural size.
- A widget that tries to be "as big as possible" in an unbounded axis has no finite size to pick, so it throws.
- `Expanded` and `Flexible` only work when the `Flex` itself has a bounded main axis, because the flex algorithm divides the *remaining* space.

**The "unbounded height in a Column" error explained.** Put a `ListView` in a `Column`:

```dart
Column(
  children: [
    const Text('Header'),
    ListView(children: items), // Throws: "Vertical viewport was given unbounded height."
  ],
)
```

The `Column` gives the `ListView` a max height of infinity. A viewport's job is to fill the space it is given and scroll its content, so it needs a finite height. Infinity is not a size, so the viewport asserts. Fixes, in order of preference:

1. Wrap it in `Expanded` so the `Column` gives it the remaining, finite height.
2. Give it a fixed height with `SizedBox`.
3. Use one scrollable for the whole screen: `CustomScrollView` with slivers instead of nesting.
4. `shrinkWrap: true` only for short lists, because inside an unbounded parent it forces the list to lay out every child to measure its total height, which defeats lazy building.

The mirror error, "RenderFlex children have non-zero flex but incoming height constraints are unbounded", happens when you put a `Column` with an `Expanded` child inside a `SingleChildScrollView`: the scroll view gives unbounded height, so there is no remaining space to divide.

### performLayout, parentUsesSize and relayout boundaries

A render object's `layout(constraints, parentUsesSize: ...)` method is called by its parent. It decides whether it actually needs to do work, then calls `performLayout` (or `performResize` first if `sizedByParent` is true).

```dart
// Inside a parent's performLayout.
child.layout(childConstraints, parentUsesSize: true); // I will read child.size.
final childSize = child.size;
```

`parentUsesSize` is a promise: "my own layout depends on your size". If the parent passes `false`, the child's size cannot affect the parent, so a change inside the child never needs to propagate up.

A render object becomes a **relayout boundary** when any of these is true:

- The parent passed `parentUsesSize: false`.
- `sizedByParent` is true (size depends only on constraints).
- The incoming constraints are tight (only one possible size).
- It is the root.

When a render object calls `markNeedsLayout()`, the dirty flag walks *up* the tree until it reaches a relayout boundary, and only that boundary is added to the `PipelineOwner`'s `_nodesNeedingLayout` list. Everything above the boundary is untouched.

```mermaid
flowchart TD
  A["Scaffold body"] --> B["SizedBox: passes tight constraints down"]
  B --> C["Column: tight constraints, so a relayout boundary"]
  C --> D["Text that changed: markNeedsLayout"]
  D -.->|"dirty walks up and stops here"| C
```

> [!SENIOR]
> Relayout boundaries are why giving widgets tight constraints is a real optimization, not a style choice. A chat list item with a fixed height, or a ticker widget inside a `SizedBox`, means a change inside it relayouts only that subtree. The same idea for painting is `RepaintBoundary`. In profiling, a "Layout" phase that touches thousands of render objects every frame usually means a frequently changing leaf with no boundary above it.

### The dirty flags and the dirty lists

There are three main "please redo" calls, one per phase:

| Call | Who calls it | Effect | Processed by |
|---|---|---|---|
| `markNeedsBuild()` | `setState`, inherited widget changes | Element marked dirty, added to a dirty list managed by `BuildOwner`, frame scheduled | `BuildOwner.buildScope` |
| `markNeedsLayout()` | Render object property setters that affect size | Walks up to the relayout boundary, added to `PipelineOwner._nodesNeedingLayout` | `PipelineOwner.flushLayout` |
| `markNeedsPaint()` | Setters that only affect appearance | Walks up to the nearest repaint boundary, added to `_nodesNeedingPaint` | `PipelineOwner.flushPaint` |

Supporting calls: `markNeedsCompositingBitsUpdate()` when a subtree's need for layers changes, and `markNeedsSemanticsUpdate()` for accessibility.

`WidgetsBinding.drawFrame` runs them in a fixed order:

```dart
// Simplified from WidgetsBinding.drawFrame and RendererBinding.drawFrame.
void drawFrame() {
  buildOwner.buildScope(rootElement); // 1. Build: rebuild dirty elements, depth order.
  pipelineOwner.flushLayout(); // 2. Layout dirty relayout boundaries, shallowest first.
  pipelineOwner.flushCompositingBits(); // 3. Which subtrees need their own layer.
  pipelineOwner.flushPaint(); // 4. Repaint dirty repaint boundaries.
  renderView.compositeFrame(); // 5. Layer tree to Scene, send to the engine.
  pipelineOwner.flushSemantics(); // 6. Accessibility update.
  buildOwner.finalizeTree(); // 7. Unmount elements left inactive this frame.
}
```

`buildScope` sorts dirty elements by depth so parents rebuild before children: a parent's rebuild may update a child anyway, and then the child's own dirty entry is cleared. `flushLayout` similarly processes shallow nodes first. Real code also handles multiple render views and pipeline owners for multi-view apps, but the order is the same.

### Paint and layers

Painting walks the render tree and calls `paint(PaintingContext context, Offset offset)` on each render object. A **PaintingContext** wraps a `Canvas` that records into the current `PictureLayer`. Painting does not rasterize; it records.

Key ideas:

- **Repaint boundary**: a render object with `isRepaintBoundary == true` gets its own `OffsetLayer`. When something inside it calls `markNeedsPaint`, only that boundary repaints; its layer's contents are re-recorded while the rest of the layer tree is reused. When the boundary *moves* (for example while scrolling), only the layer's offset changes, so the content inside it is not repainted.
- **`RepaintBoundary` widget** creates such a boundary explicitly. `ListView` wraps each item in one by default (`addRepaintBoundaries: true`), and routes, drawers and text fields add their own.
- **Container layers** come from effects: `context.pushClipRect` may create a `ClipRectLayer`, `pushOpacity` creates an `OpacityLayer`, `pushTransform` a `TransformLayer`. When the subtree does not need compositing, many of these effects are applied directly on the canvas instead of creating a layer.
- **`needsCompositing`**: computed in `flushCompositingBits`. A subtree needs compositing if it contains a repaint boundary or something that always needs a layer (platform views, textures). This decides whether, for example, a clip can be a canvas clip or must be a clip layer.

```mermaid
flowchart TD
  R["Root TransformLayer"] --> O1["OffsetLayer: app bar boundary"]
  R --> O2["OffsetLayer: list item 1 boundary"]
  R --> O3["OffsetLayer: list item 2 boundary"]
  O1 --> P1["PictureLayer: recorded draw commands"]
  O2 --> P2["PictureLayer"]
  O3 --> CL["ClipRRectLayer"]
  CL --> P3["PictureLayer"]
```

> [!WARNING]
> `RepaintBoundary` is not free. Each one is an extra layer to composite and, on Skia, a candidate for raster caching that uses memory. Add them where profiling shows a frequently repainting region (a spinner, a ticking clock, a custom painter that animates) next to static, expensive content. Use DevTools "Highlight repaints" to see repaint regions before and after.

### Compositing

After paint, `RenderView.compositeFrame` asks the root layer to build a `ui.Scene` with `SceneBuilder`: each layer adds itself (push offset, push clip, add picture, pop). The scene is handed to the engine with `FlutterView.render(scene)`. On the raster thread, the engine walks the layer tree and draws each picture with Impeller or Skia, applying the transforms, clips and opacity of container layers.

### Hit testing

Hit testing is the third job of the render tree. When a pointer down event arrives:

1. `GestureBinding` receives the event from the engine.
2. It runs a hit test from the root: `RenderView.hitTest` calls `child.hitTest(result, position: ...)`.
3. A `RenderBox.hitTest` checks if the position is inside its size; if so it calls `hitTestChildren` (children are tested in reverse paint order, front-most first) and `hitTestSelf`, and adds itself to the `HitTestResult` if hit.
4. The result is an ordered path from the deepest hit render object up to the root.
5. That event and all subsequent move and up events for that pointer are dispatched to every entry in the path. Gesture recognizers on those entries join the **gesture arena**, which picks a single winner (for example vertical drag vs tap).

`HitTestBehavior` on `GestureDetector` controls step 3: `deferToChild` (default when it has a child, hit only if a child is hit), `opaque` (hit anywhere in bounds, block what is behind), `translucent` (hit in bounds and let targets behind also receive the event).

### Intrinsic dimensions and why they are expensive

Normal layout is one pass. Some widgets need to know a child's size *before* laying it out, for example "make all these columns as tall as the tallest one". They use **intrinsic dimensions**: `getMinIntrinsicWidth(height)`, `getMaxIntrinsicWidth(height)`, `getMinIntrinsicHeight(width)`, `getMaxIntrinsicHeight(width)`.

`IntrinsicHeight` asks its child for its max intrinsic height, then lays it out with that height as a tight constraint. The intrinsic query is a *speculative* layout of the whole subtree. The result is cached until the subtree is marked dirty, but:

- Each `IntrinsicHeight` causes its subtree to be measured once speculatively and then laid out again.
- Nested intrinsic widgets multiply this: each level re-measures everything beneath it, giving **O(n squared)** behaviour in the depth of the tree in the worst case, which is what the Flutter documentation warns about.
- Some render objects cannot compute intrinsics at all (for example viewports and `LayoutBuilder`), and they throw.

Related is **dry layout** (`getDryLayout`/`computeDryLayout`): "what size would you be for these constraints?" without actually laying out or changing state. It is cheaper than a full speculative layout and is used by widgets that need a size answer.

> [!TIP]
> Replace `IntrinsicHeight` in long lists with a fixed height, a `CrossAxisAlignment.stretch` inside a parent that already has a bounded height, or a custom `RenderBox`. Keep intrinsics for small, shallow subtrees.

### The scheduler and its phases

`SchedulerBinding` drives the frame. Its `schedulerPhase` moves through five values:

| Phase | What runs | Typical users |
|---|---|---|
| `idle` | No frame in progress; event loop handles input, timers, futures | Your async code |
| `transientCallbacks` | `scheduleFrameCallback` callbacks with the frame timestamp | `Ticker`, so every `AnimationController` |
| `midFrameMicrotasks` | Microtasks scheduled by transient callbacks | Futures completed by animations |
| `persistentCallbacks` | `addPersistentFrameCallback`, run every frame | `drawFrame`: build, layout, paint, composite |
| `postFrameCallbacks` | One-shot `addPostFrameCallback` callbacks, then cleared | Reading sizes, showing dialogs after build, scroll-to |

```mermaid
flowchart LR
  I["idle"] --> T["transientCallbacks: tickers"]
  T --> M["midFrameMicrotasks"]
  M --> P["persistentCallbacks: build, layout, paint"]
  P --> F["postFrameCallbacks"]
  F --> I
```

`setState` during `idle` schedules a frame. `setState` during `postFrameCallbacks` is allowed but schedules *another* frame. `setState` while the framework is building the tree in `persistentCallbacks` asserts ("setState() or markNeedsBuild() called during build"), except in narrow cases such as marking a descendant that has not been built yet in this pass. Changing state from inside layout or paint is equally a bug: defer it to an event handler or a post-frame callback.

### addPostFrameCallback use cases

`WidgetsBinding.instance.addPostFrameCallback` runs a callback once after the current frame finishes layout and paint. It does not schedule a frame on its own, so call it during a frame (for example in `initState` or `build`) or pair it with `scheduleFrame` if nothing else will trigger one.

Common legitimate uses:

- Read a widget's rendered size or position via `context.findRenderObject()` or a `GlobalKey`.
- Scroll to an item or jump a controller after the list has laid out.
- Show a dialog, snackbar or navigate in response to state discovered during build, without calling `Navigator` during build.
- Start an overlay or tooltip positioned relative to a widget that just appeared.
- Measure the first frame's timing.

## Code examples

### Reading a size after layout

```dart
class MeasuredBox extends StatefulWidget {
  const MeasuredBox({super.key, required this.child});

  final Widget child;

  @override
  State<MeasuredBox> createState() => _MeasuredBoxState();
}

class _MeasuredBoxState extends State<MeasuredBox> {
  Size? _size;

  @override
  void initState() {
    super.initState();
    // initState runs during the build phase of the first frame,
    // so this callback runs after that same frame's layout and paint.
    WidgetsBinding.instance.addPostFrameCallback((_) => _measure());
  }

  void _measure() {
    if (!mounted) return; // The widget may be gone by the time this runs.
    final box = context.findRenderObject() as RenderBox?;
    if (box == null || !box.hasSize) return;
    setState(() => _size = box.size); // Schedules another frame.
  }

  @override
  Widget build(BuildContext context) {
    return Stack(
      children: [
        widget.child,
        if (_size case final size?)
          Positioned(
            right: 0,
            child: Text('${size.width.round()} x ${size.height.round()}'),
          ),
      ],
    );
  }
}
```

> [!TIP]
> If you only need the size to choose a layout, use `LayoutBuilder` instead: it gives you the *constraints* during layout, in the same frame, with no extra rebuild. Measuring after the fact is for cases where you need the child's actual size.

### An equal-height row without IntrinsicHeight

`CustomMultiChildLayout` must choose its own size before laying out its children, so it cannot size itself to fit them. When you need "size to my children" plus a custom rule, write a `RenderBox` with `ContainerRenderObjectMixin`: measure the children first with `getDryLayout`, then lay them out and set `size`. This one makes every child as tall as the tallest, with the work contained in one render object instead of nested intrinsic queries.

```dart
import 'dart:math' as math;

import 'package:flutter/rendering.dart';
import 'package:flutter/widgets.dart';

class EqualHeightRow extends MultiChildRenderObjectWidget {
  const EqualHeightRow({super.key, super.children, this.spacing = 8});

  final double spacing;

  @override
  RenderEqualHeightRow createRenderObject(BuildContext context) {
    return RenderEqualHeightRow(spacing: spacing);
  }

  @override
  void updateRenderObject(BuildContext context, RenderEqualHeightRow renderObject) {
    renderObject.spacing = spacing;
  }
}

class _RowParentData extends ContainerBoxParentData<RenderBox> {}

class RenderEqualHeightRow extends RenderBox
    with
        ContainerRenderObjectMixin<RenderBox, _RowParentData>,
        RenderBoxContainerDefaultsMixin<RenderBox, _RowParentData> {
  RenderEqualHeightRow({required double spacing}) : _spacing = spacing;

  double _spacing;
  set spacing(double value) {
    if (value == _spacing) return;
    _spacing = value;
    markNeedsLayout(); // Spacing changes positions and child widths.
  }

  @override
  void setupParentData(RenderBox child) {
    if (child.parentData is! _RowParentData) child.parentData = _RowParentData();
  }

  @override
  void performLayout() {
    assert(constraints.hasBoundedWidth, 'EqualHeightRow needs a bounded width');
    final count = childCount;
    if (count == 0) {
      size = constraints.smallest;
      return;
    }
    final childWidth =
        math.max(0.0, (constraints.maxWidth - _spacing * (count - 1)) / count);

    // Pass 1: ask each child for its natural height without laying it out.
    // Calling layout() here and again with tight constraints below would make
    // the child a relayout boundary, and the row would not grow with its content.
    // A child that answered getDryLayout marks its parent dirty when it changes.
    final measure = BoxConstraints(
      minWidth: childWidth,
      maxWidth: childWidth,
      maxHeight: constraints.maxHeight,
    );
    var tallest = 0.0;
    var child = firstChild;
    while (child != null) {
      tallest = math.max(tallest, child.getDryLayout(measure).height);
      child = childAfter(child);
    }

    // Pass 2: force every child to the tallest height and position it.
    var x = 0.0;
    child = firstChild;
    while (child != null) {
      child.layout(BoxConstraints.tightFor(width: childWidth, height: tallest));
      (child.parentData! as _RowParentData).offset = Offset(x, 0);
      x += childWidth + _spacing;
      child = childAfter(child);
    }

    size = constraints.constrain(Size(constraints.maxWidth, tallest));
  }

  @override
  void paint(PaintingContext context, Offset offset) => defaultPaint(context, offset);

  @override
  bool hitTestChildren(BoxHitTestResult result, {required Offset position}) {
    return defaultHitTestChildren(result, position: position);
  }
}
```

Each child is measured once and laid out once, so the cost stays linear in the number of children. The limit is that every child must support dry layout: a `LayoutBuilder` or a viewport inside it does not.

### Isolating an animated region with RepaintBoundary

```dart
class Dashboard extends StatelessWidget {
  const Dashboard({super.key});

  @override
  Widget build(BuildContext context) {
    return const Column(
      children: [
        ExpensiveStaticChart(), // Complex, never changes during the animation.
        // The pulsing dot repaints 60 or 120 times a second.
        // Without the boundary, its repaints would dirty the shared layer
        // and force the chart to be re-recorded every frame too.
        RepaintBoundary(child: LivePulseIndicator()),
      ],
    );
  }
}
```

## Pitfalls and interview traps

> [!TRAP]
> "Fix unbounded height with `shrinkWrap: true`." It silences the error but makes the list lay out every child to measure its full height, losing lazy building. For anything longer than a handful of items, use `Expanded` or a `CustomScrollView` with slivers.

> [!TRAP]
> "A child can be any size it wants." It must satisfy its constraints. `Container(width: 100)` inside a parent that gives tight 300-wide constraints will be 300 wide. Wrap it in `Center` or `Align` to loosen the constraints if you want 100.

> [!TRAP]
> "Add `RepaintBoundary` everywhere to be fast." Each boundary is a layer with composition and memory costs. It helps only when a frequently repainting region sits next to expensive static content. Measure with "Highlight repaints" and the raster timeline.

> [!TRAP]
> "`IntrinsicHeight` is just a convenience." It triggers a speculative layout of its subtree and can be O(n squared) when nested. In a long list it is a classic cause of layout jank.

> [!WARNING]
> Reading `(context.findRenderObject()! as RenderBox).size` inside `build` gives a stale value from the previous frame, or throws on the first frame because there is no render object yet. `context.size` in `build` always asserts in debug. Use `LayoutBuilder` during layout or a post-frame callback after it.

## Interview questions

### Q1. Explain "constraints go down, sizes go up, parent sets position".

A parent gives each child `BoxConstraints` (min and max width and height). The child chooses a size within those constraints, lays out its own children the same way, and reports its size up. The parent then decides each child's offset and stores it in the child's `parentData`. Layout is a single pass, so it is linear in the number of render objects laid out, and a child never knows or picks its own position.

### Q2. What are tight, loose and unbounded constraints?

Tight means min equals max, so exactly one size is legal, for example the screen size given to the root or a `SizedBox` with both dimensions. Loose means min is zero, so anything up to the max is allowed; `Center` and `Align` loosen. Unbounded means max is infinity in an axis; `Column` gives unbounded height to non-flex children and scrollables give unbounded extent along their scroll axis.

### Q3. Why does a ListView inside a Column throw, and how do you fix it?

`Column` gives its non-flex children unbounded height to learn their natural size. A `ListView` is a viewport, which must fill a finite extent, so it asserts "Vertical viewport was given unbounded height". Fix with `Expanded` (remaining finite height), a `SizedBox` with a fixed height, or a single `CustomScrollView` with slivers. `shrinkWrap: true` works only for short lists because it lays out every item.

### Q4. What is a relayout boundary and when is a render object one?

It is a node where layout changes stop propagating upward. A render object is a relayout boundary when its parent does not use its size (`parentUsesSize: false`), when it is `sizedByParent`, when its constraints are tight, or when it is the root. `markNeedsLayout` walks up to the nearest boundary and only that node is queued, so a change deep inside a fixed-size card relayouts only the card.

### Q5. What do markNeedsBuild, markNeedsLayout and markNeedsPaint do?

`markNeedsBuild` marks an element dirty, has the `BuildOwner` add it to a dirty list and schedules a frame. `markNeedsLayout` marks a render object and walks up to its relayout boundary, which is added to the `PipelineOwner`'s layout list. `markNeedsPaint` walks up to the nearest repaint boundary, which is added to the paint list. They are flushed in order in the next frame: `buildScope`, `flushLayout`, `flushCompositingBits`, `flushPaint`, then composite and `flushSemantics`.

### Q6. What does RepaintBoundary actually do?

It makes its render object a repaint boundary, which gets its own `OffsetLayer`. Repaints inside stay inside: only that layer's pictures are re-recorded, and the rest of the layer tree is reused. Moving the boundary only changes the layer's offset. Use it to separate frequently repainting content (animations, tickers, custom painters) from expensive static content. It costs an extra layer to composite and some memory, so add it based on profiling.

### Q7. Does painting draw pixels?

No. `paint` records drawing commands into a `PictureLayer` through the `PaintingContext`'s canvas. The UI thread produces a layer tree; `compositeFrame` turns it into a `Scene`; the raster thread rasterizes it with Impeller or Skia on the GPU. This separation is why the UI thread can move on to the next frame while the previous one rasterizes.

### Q8. How does hit testing work?

On pointer down, `GestureBinding` runs a hit test from the root render view. Each `RenderBox` checks whether the point is within its bounds, tests children front-most first, and adds itself to the `HitTestResult`. The result is a path from the deepest target to the root. All events for that pointer are dispatched along the path, and gesture recognizers compete in the gesture arena for a single winner. `HitTestBehavior` controls whether a detector is hit in empty space and whether it blocks targets behind it.

### Q9. Why are intrinsic dimensions expensive?

Because they require a speculative layout of the subtree to answer "how big would you like to be?" before the real layout happens. Each intrinsic widget measures its subtree and then lays it out again; nesting them re-measures lower levels repeatedly, giving O(n squared) cost in tree depth in the worst case. Some render objects, like viewports, cannot answer intrinsics at all. Prefer fixed sizes, `Table`, stretch alignment in bounded parents, or a custom render object.

### Q10. What are the scheduler phases in a frame?

`idle`, then `transientCallbacks` (tickers and animations get the frame timestamp), `midFrameMicrotasks` (microtasks they scheduled), `persistentCallbacks` (`drawFrame`: build, layout, paint, composite, semantics), `postFrameCallbacks` (one-shot callbacks after the frame), then back to `idle`. Knowing the phase explains why `setState` during build asserts but during a post-frame callback it is fine and schedules another frame.

### Q11. When would you use addPostFrameCallback, and what are the risks?

When you need something that only exists after layout: a widget's size or position, a scroll extent, or when you want to navigate or show a dialog in reaction to state found during build. Risks: the widget may be unmounted by the time it runs (check `mounted`), calling `setState` from it causes an extra frame and can create a loop if done unconditionally, and it does not schedule a frame by itself. `LayoutBuilder` is often a better tool when you only need constraints.

### Q12. What is the difference between `sizedByParent` and a normal layout?

A `sizedByParent` render object's size depends only on the incoming constraints, never on its children. The framework calls `performResize` (which by default uses `computeDryLayout`) and then `performLayout` to lay out children. Because its size cannot change unless the constraints change, it is automatically a relayout boundary. Many leaf widgets that "fill the available space" use it.

### Q13. A screen's Layout phase takes 10 ms every frame during a simple animation. How do you investigate?

Open the DevTools performance view and look at the frame's timeline: check which render objects are laid out (enable "Track layouts" to see them in the timeline). Usually an animating value changes a property that affects size (for example animating `padding` or `height` of a widget high in the tree), and there is no relayout boundary above it, so a large subtree relayouts. Fixes: animate a paint-only or transform property (`Transform`, `FadeTransition`, `SlideTransition`) instead of a layout property, wrap the animated region in a fixed-size `SizedBox` to create a relayout boundary, and remove intrinsic widgets in the subtree.

> [!SENIOR]
> "Prefer animating transforms and opacity over layout properties" is the same principle as on the web and in native UIs: layout is the expensive phase and its cost scales with how much of the tree depends on the changing size. Senior answers connect the fix to the boundary concept rather than reciting widget names.

## Problem solving

### Problem 1: Make a header and a long list scroll together

A screen has a 300-pixel header and a long list. The current code nests a `ListView` with `shrinkWrap: true` inside a `SingleChildScrollView` and stutters on long data. Rewrite it.

#### Solution

Use one scrollable with slivers so the list stays lazy:

```dart
class OrdersScreen extends StatelessWidget {
  const OrdersScreen({super.key, required this.orders});

  final List<String> orders;

  @override
  Widget build(BuildContext context) {
    return CustomScrollView(
      slivers: [
        const SliverToBoxAdapter(
          child: SizedBox(height: 300, child: OrdersHeader()),
        ),
        SliverList.builder(
          itemCount: orders.length,
          // Only visible items are built and laid out.
          itemBuilder: (context, index) => ListTile(title: Text(orders[index])),
        ),
      ],
    );
  }
}
```

The old version laid out every item to compute the inner list's height, every time. The sliver version builds and lays out only what is visible plus the cache extent.

### Problem 2: Equal-height cards in a horizontal row

Three cards of varying content must be the same height in a row. A teammate wrapped the `Row` in `IntrinsicHeight` inside a long vertical list and scrolling became janky. What do you suggest?

#### Solution

`IntrinsicHeight` performs a speculative layout of each row on every layout pass, and in a list that happens for every row that appears. Options, from simplest:

1. If the design allows, give the row a fixed height (`SizedBox(height: 160)`) and use `CrossAxisAlignment.stretch`, which is then a relayout boundary and a single pass.
2. If the height must fit content, compute it once from the data (for example by line count) rather than from layout.
3. If it truly must be "tallest child", use a small custom `RenderBox` like the `EqualHeightRow` above: measure the children with `getDryLayout`, take the max height, then lay them out with that tight height. That is still two passes per row, but contained in one render object.

## Recap

- Constraints go down, sizes go up, parent sets position; layout is one linear pass.
- Tight, loose and unbounded constraints explain almost every layout error.
- `ListView` in `Column` fails because a viewport cannot be infinitely tall: use `Expanded` or slivers.
- Relayout boundaries: `parentUsesSize: false`, `sizedByParent`, tight constraints, or root.
- Dirty lists: `BuildOwner` for build, `PipelineOwner` for layout, compositing bits, paint and semantics.
- Painting records into layers; `RepaintBoundary` gives a subtree its own `OffsetLayer`.
- Hit testing walks the render tree front-most first and feeds the gesture arena.
- Intrinsics cause speculative layout and can be O(n squared) when nested.
- Scheduler phases: idle, transientCallbacks, midFrameMicrotasks, persistentCallbacks, postFrameCallbacks.
- `addPostFrameCallback` is for work that needs a finished layout; check `mounted`.
