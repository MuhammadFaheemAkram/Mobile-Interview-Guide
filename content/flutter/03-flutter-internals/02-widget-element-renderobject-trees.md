---
title: Widget, Element and RenderObject Trees
summary: The three main trees plus the layer and semantics trees, how elements reconcile new widgets, and the element lifecycle.
level: advanced
tags: [flutter, widgets, elements, render-objects, reconciliation, internals]
checked: 2026-12-23
---

## Overview

Two engineers disagree about a delivery clock that calls `setState` every second. One wants to replace it with a custom painter: "We build a new `Text` every second. That is 3,600 text objects an hour, created and thrown away." The other logs the `Text`, its element and its render object:

```text
12:00:01  widget 51833  element 20417  render object 77120
12:00:02  widget 90266  element 20417  render object 77120
12:00:03  widget 14952  element 20417  render object 77120
```

The widget is new each time, so the first engineer is right about that. The element and the object that lays out and paints the text are still the ones from the first second. To settle the argument, you must know which objects survive a rebuild, and what makes Flutter throw them away.

"Everything is a widget" is only a third of the truth. Flutter keeps several parallel trees:

1. **Widget tree**: immutable, cheap configuration objects you create in `build`.
2. **Element tree**: the live, mutable instantiation of those widgets. It holds tree position, `State`, inherited dependencies and the link to render objects.
3. **RenderObject tree**: the objects that do layout, painting and hit testing.
4. **Layer tree**: what painting produces and the raster thread consumes.
5. **Semantics tree**: what accessibility services see.

If you can walk through `updateChild` and `Widget.canUpdate` out loud, most questions about keys and lost state become easy.

## How it works under the hood

### The three main trees side by side

```mermaid
flowchart LR
  subgraph W["Widget tree: immutable config"]
    W1["Padding"] --> W2["Text"]
  end
  subgraph E["Element tree: long-lived instances"]
    E1["SingleChildRenderObjectElement"] --> E2["StatelessElement for Text"]
    E2 --> E3["MultiChildRenderObjectElement for RichText"]
  end
  subgraph R["Render tree: layout and paint"]
    R1["RenderPadding"] --> R2["RenderParagraph"]
  end
  W1 -.-> E1
  W2 -.-> E2
  E1 -.-> R1
  E3 -.-> R2
```

Note what the diagram shows: `Text` is a `StatelessWidget`. It has an element but **no render object of its own**. Its `build` returns a `RichText`, and that is the widget that creates `RenderParagraph`. The element tree has more nodes than the render tree, because only `RenderObjectWidget`s create render objects.

| Tree | Node type | Mutable? | Lifetime | Job |
|---|---|---|---|---|
| Widget | `Widget` | No, all fields `final` | Usually one frame | Describe configuration |
| Element | `Element` (implements `BuildContext`) | Yes | As long as the position in the tree survives | Hold state and tree position, reconcile widgets |
| Render | `RenderObject`, usually `RenderBox` | Yes | Owned by its `RenderObjectElement` | Layout, paint, hit testing |
| Layer | `Layer` | Yes, rebuilt as needed | Owned by repaint boundaries | Input to compositing and rasterization |
| Semantics | `SemanticsNode` | Yes | Owned by `SemanticsOwner` | Accessibility tree sent to the OS |

### Widget: immutable configuration

A **Widget** is a description: "a padding of 8 around this child". It is immutable and has no idea where it lives. The same widget instance can even be used in several places in the tree at once. Its two key members:

- `Key? key`: identity among siblings.
- `Element createElement()`: how to instantiate it.

The static method that drives reconciliation is:

```dart
// Simplified from the framework source.
static bool canUpdate(Widget oldWidget, Widget newWidget) {
  return oldWidget.runtimeType == newWidget.runtimeType &&
      oldWidget.key == newWidget.key;
}
```

That is the whole rule. If the type and key match, the existing element is reused and updated with the new widget. Otherwise the old element is thrown away and a new one is created.

### Element: the real, long-lived node

An **Element** is an instantiation of a widget at a specific location. It is the thing that persists across rebuilds. It stores:

- `widget`: the current configuration (swapped on every update).
- `parent`, `slot`, `depth`: its position.
- `owner`: the `BuildOwner` that schedules its rebuilds.
- `_inheritedElements` and `_dependencies`: which inherited widgets it can see and which it depends on.
- `dirty`: whether it must rebuild in the next frame.
- For `StatefulElement`, the `State` object.
- For `RenderObjectElement`, the `renderObject`.

**`BuildContext` is the Element.** `Element implements BuildContext`, and the `context` passed to `build` is literally `this` element. That is why `context` knows its position and can look up ancestors.

The element class hierarchy:

```mermaid
flowchart TD
  A["Element"] --> B["ComponentElement: builds children"]
  A --> C["RenderObjectElement: owns a RenderObject"]
  B --> D["StatelessElement"]
  B --> F["StatefulElement: holds State"]
  B --> G["ProxyElement"]
  G --> H["InheritedElement"]
  G --> I["ParentDataElement"]
  C --> J["LeafRenderObjectElement"]
  C --> K["SingleChildRenderObjectElement"]
  C --> L["MultiChildRenderObjectElement"]
  C --> M["RenderTreeRootElement"]
```

- **ComponentElement**s compose other widgets. They have no render object; `performRebuild` calls `build()` and reconciles the single child it returns.
- **RenderObjectElement**s own a render object. They create it on mount (`createRenderObject`), update it when the widget changes (`updateRenderObject`), and insert their child render objects into it.

### RenderObject: layout, paint, hit test

A **RenderObject** does the expensive work. Most are `RenderBox`es using the box protocol (`BoxConstraints` in, `Size` out). Slivers use `RenderSliver` with `SliverConstraints` and `SliverGeometry`. Render objects:

- Lay out with `performLayout`, receiving constraints from the parent.
- Paint with `paint(PaintingContext, Offset)`, recording into layers.
- Answer hit tests with `hitTest`.
- Contribute semantics with `describeSemanticsConfiguration`.

Render objects are mutable and long-lived. When a `Padding` widget changes from 8 to 16, the framework does not create a new `RenderPadding`: it calls `updateRenderObject`, which sets `renderObject.padding = 16`, and that setter calls `markNeedsLayout()`.

```dart
// Simplified from the framework's Padding widget.
class Padding extends SingleChildRenderObjectWidget {
  const Padding({super.key, required this.padding, super.child});

  final EdgeInsetsGeometry padding;

  @override
  RenderPadding createRenderObject(BuildContext context) {
    return RenderPadding(
      padding: padding,
      textDirection: Directionality.maybeOf(context),
    );
  }

  @override
  void updateRenderObject(BuildContext context, RenderPadding renderObject) {
    // Setters only mark dirty when the value actually changed.
    renderObject
      ..padding = padding
      ..textDirection = Directionality.maybeOf(context);
  }
}
```

The three `RenderObjectWidget` flavours map to child counts:

| Widget base class | Element | Children | Examples |
|---|---|---|---|
| `LeafRenderObjectWidget` | `LeafRenderObjectElement` | None | `RawImage`, `ErrorWidget` |
| `SingleChildRenderObjectWidget` | `SingleChildRenderObjectElement` | One | `Padding`, `Opacity`, `ClipRRect`, `ColoredBox`, `SizedBox` |
| `MultiChildRenderObjectWidget` | `MultiChildRenderObjectElement` | Many | `Flex` (`Row`, `Column`), `Stack`, `Wrap`, `Flow`, `RichText` (its children are the `WidgetSpan`s) |

### How build produces widgets and the element reconciles them

When an element is dirty, `BuildOwner.buildScope` calls `element.rebuild()`, which calls `performRebuild()`. For a `ComponentElement`:

```dart
// Simplified from ComponentElement.performRebuild.
@override
void performRebuild() {
  final Widget built = build(); // Calls State.build or StatelessWidget.build.
  super.performRebuild(); // Clears the dirty flag.
  _child = updateChild(_child, built, slot);
}
```

`updateChild` is the heart of reconciliation. It has four cases:

| | `newWidget == null` | `newWidget != null` |
|---|---|---|
| **`child == null`** | Nothing to do, return null | Create: `inflateWidget(newWidget, slot)` |
| **`child != null`** | Remove: `deactivateChild(child)`, return null | Update if `Widget.canUpdate(child.widget, newWidget)`, otherwise deactivate the old child and inflate a new one (replace) |

There is one more shortcut inside the update case: if `child.widget == newWidget` (the very same instance, which is what `const` widgets give you), the framework only updates the slot if needed and **skips the child's rebuild entirely**.

```mermaid
flowchart TD
  A["updateChild old child, new widget"] --> B{"new widget is null?"}
  B -- "yes" --> C{"old child is null?"}
  C -- "yes" --> C1["return null"]
  C -- "no" --> C2["deactivateChild, return null"]
  B -- "no" --> D{"old child is null?"}
  D -- "yes" --> D1["inflateWidget: create and mount new element"]
  D -- "no" --> E{"same widget instance?"}
  E -- "yes" --> E1["keep child, skip rebuild"]
  E -- "no" --> F{"Widget.canUpdate: same runtimeType and key?"}
  F -- "yes" --> F1["child.update new widget, child rebuilds"]
  F -- "no" --> F2["deactivate old child, inflateWidget new one"]
```

**`inflateWidget`** creates a new element: if the widget has a `GlobalKey`, it first tries to retake an inactive element with that key (reparenting, see the keys topic). Otherwise it calls `newWidget.createElement()` and `mount(parent, slot)`.

**`update(newWidget)`** swaps the element's `widget` field and then:

- `StatelessElement`: rebuilds.
- `StatefulElement`: calls `state.didUpdateWidget(oldWidget)`, then rebuilds. The `State` object survives.
- `RenderObjectElement`: calls `widget.updateRenderObject(this, renderObject)`, then updates its children.
- `InheritedElement`: calls `updateShouldNotify` and notifies dependents if needed.

For multi-child elements, `updateChildren` matches the old and new lists. It walks from the top while `canUpdate` succeeds, compares from the bottom as far as `canUpdate` succeeds (those are updated last), and in the middle builds a map of the old **keyed** children so moved keyed children are found and reused. Old un-keyed children left in the middle are deactivated, never reused: un-keyed children only match by lining up from the top or the bottom.

### The element lifecycle

```mermaid
flowchart LR
  A["initial"] -->|"mount"| B["active"]
  B -->|"update or rebuild"| B
  B -->|"deactivate"| C["inactive"]
  C -->|"activate: reinserted in the same frame via GlobalKey"| B
  C -->|"unmount at end of frame"| D["defunct"]
```

1. **mount**: the element is attached to a parent and slot, gets its depth and owner, copies the parent's inherited map, and (for render object elements) creates and attaches its render object. `StatefulElement` runs `initState`, `didChangeDependencies` and the first `build` during the first build.
2. **update**: the parent gave a new widget that `canUpdate`.
3. **deactivate**: the element was removed from the tree. It goes to the `BuildOwner`'s inactive list. Its render object is detached. Dependencies on inherited widgets are removed.
4. **activate**: an inactive element was reinserted during the same frame. This only happens through `GlobalKey` reparenting.
5. **unmount**: at the end of the frame, `BuildOwner.finalizeTree` unmounts everything still inactive. `State.dispose` runs here. The element is now defunct and never comes back.

### Why rebuilding widgets is cheap

People are surprised that Flutter happily rebuilds widgets on every animation frame. It is cheap because:

- **Widgets are tiny immutable objects**, allocated in the young generation of Dart's generational garbage collector. Short-lived allocations are extremely cheap to create and collect.
- **Rebuild does not mean relayout or repaint**. A rebuild produces new widgets; render objects only mark themselves dirty if a property *actually changed*, because setters compare old and new values.
- **Elements are reused**, so no state is recreated and no render objects are rebuilt unless the type or key changes.
- **`const` widgets are canonicalized**. The same instance comes back each build, `updateChild` sees `child.widget == newWidget`, and the whole subtree is skipped (unless something inside it is dirty itself).
- **Rebuilds are scoped**. Only dirty elements and their descendants that receive new widgets rebuild. Pushing state down (smaller widgets) keeps that scope small.

> [!SENIOR]
> The cost model to describe in an interview: build cost is proportional to the number of elements that rebuild, layout cost to the number of render objects whose constraints or properties changed (bounded by relayout boundaries), and paint cost to the number of dirty repaint boundaries. Optimizations map one to one: `const` and smaller widgets for build, tight constraints and avoiding intrinsics for layout, `RepaintBoundary` for paint.

### The fourth and fifth trees

**Layer tree.** Painting does not draw pixels. Each repaint boundary owns an `OffsetLayer`; painting records drawing commands into `PictureLayer`s, and effects like clips, opacity and transforms push container layers (`ClipRectLayer`, `OpacityLayer`, `TransformLayer`). The root layer is turned into a `ui.Scene` and sent to the raster thread. This tree is what lets Flutter repaint one part of the screen and reuse the rest.

**Semantics tree.** Render objects describe themselves for accessibility via `describeSemanticsConfiguration`. The `PipelineOwner` builds a tree of `SemanticsNode`s (merged and pruned, much smaller than the render tree) and sends updates to the platform's accessibility APIs (TalkBack, VoiceOver). Widgets such as `Semantics`, `MergeSemantics` and `ExcludeSemantics` edit this tree. It is only built when an accessibility service or a test asks for it.

### Walkthrough 1: a Text's content changes

```dart
class Counter extends StatefulWidget {
  const Counter({super.key});

  @override
  State<Counter> createState() => _CounterState();
}

class _CounterState extends State<Counter> {
  int _count = 0;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.all(8),
      child: Text('$_count'),
    );
  }
}
```

When `setState` increments `_count`:

1. `setState` calls `markNeedsBuild` on the `StatefulElement`; it is added to the dirty list and a frame is scheduled.
2. In the next frame, `build` returns a new `Padding` with a new `Text('1')`.
3. `updateChild(oldPaddingElement, newPadding)`: same type, no key, so `canUpdate` is true. `Padding.updateRenderObject` sets the same padding; the setter sees no change and does **not** mark layout.
4. The padding element updates its child: `Text` matches `Text`, so the `StatelessElement` updates and rebuilds. `Text.build` returns a new `RichText`.
5. `RichText` matches the existing `RichText`; `updateRenderObject` sets `renderParagraph.text` to the new span. The setter compares spans, sees a layout-affecting change, and calls `markNeedsLayout`.
6. Layout runs for the paragraph (and up to its relayout boundary), then paint.

Result: zero new elements, zero new render objects, one relayout, one repaint. The `State` with `_count` is untouched.

### Walkthrough 2: the widget type swaps

```dart
Widget build(BuildContext context) {
  return _loading
      ? const CircularProgressIndicator()
      : const Text('Done');
}
```

When `_loading` flips to false:

1. `updateChild(progressElement, const Text('Done'))`.
2. `canUpdate` is false: `CircularProgressIndicator` vs `Text` are different runtime types.
3. The old element is **deactivated**: its render object is detached, its subtree goes to the inactive list, and its `State` (the indicator is stateful, it owns an animation controller) will be disposed at the end of the frame.
4. `inflateWidget(Text('Done'))` creates a new `StatelessElement`, which mounts and builds a `RichText`, which creates a new `RenderParagraph`.
5. The new render object is inserted into the parent's render object; the parent relayouts.

The same thing happens, often by accident, when you wrap a subtree in a new widget conditionally (`if (highlight) return DecoratedBox(decoration: border, child: form); return form;`). The type at that position changes, so the whole `form` subtree loses its state. Fix it by keeping the wrapper always present with a neutral configuration, or by giving the moving subtree a `GlobalKey`.

## Code examples

### A custom leaf render object widget

Writing one end to end is the best proof you understand the split between widget, element and render object.

```dart
import 'package:flutter/rendering.dart';
import 'package:flutter/widgets.dart';

/// Draws a progress bar. Leaf widget: no children.
class ProgressBar extends LeafRenderObjectWidget {
  const ProgressBar({super.key, required this.value, required this.color});

  final double value; // 0.0 to 1.0
  final Color color;

  @override
  RenderProgressBar createRenderObject(BuildContext context) {
    return RenderProgressBar(
      value: value,
      color: color,
      textDirection: Directionality.of(context),
    );
  }

  @override
  void updateRenderObject(BuildContext context, RenderProgressBar renderObject) {
    renderObject
      ..value = value
      ..color = color
      ..textDirection = Directionality.of(context);
  }
}

class RenderProgressBar extends RenderBox {
  RenderProgressBar({
    required double value,
    required Color color,
    required TextDirection textDirection,
  })  : _value = value,
        _color = color,
        _textDirection = textDirection;

  double _value;
  set value(double v) {
    if (v == _value) return; // Skip work when nothing changed.
    _value = v;
    markNeedsPaint(); // Size does not depend on value, so no relayout.
    markNeedsSemanticsUpdate(); // The spoken percentage changed too.
  }

  Color _color;
  set color(Color c) {
    if (c == _color) return;
    _color = c;
    markNeedsPaint();
  }

  TextDirection _textDirection;
  set textDirection(TextDirection t) {
    if (t == _textDirection) return;
    _textDirection = t;
    markNeedsSemanticsUpdate();
  }

  @override
  bool get sizedByParent => true; // Size depends only on constraints.

  @override
  Size computeDryLayout(BoxConstraints constraints) {
    return constraints.constrain(Size(constraints.maxWidth, 8));
  }

  @override
  void paint(PaintingContext context, Offset offset) {
    final canvas = context.canvas;
    final track = offset & size;
    canvas.drawRect(track, Paint()..color = _color.withValues(alpha: 0.2));
    final filled = Rect.fromLTWH(offset.dx, offset.dy, size.width * _value, size.height);
    canvas.drawRect(filled, Paint()..color = _color);
  }

  @override
  void describeSemanticsConfiguration(SemanticsConfiguration config) {
    super.describeSemanticsConfiguration(config);
    config.textDirection = _textDirection; // Required once there is a value or label.
    config.value = '${(_value * 100).round()}%'; // Read by screen readers.
  }
}
```

Note that `ProgressBar` with a non-finite `maxWidth` would be invalid; in a real widget you would guard against unbounded width.

### Watching reconciliation happen

A debug helper that logs element lifecycle events, handy when explaining why state was lost.

```dart
class LifecycleProbe extends StatefulWidget {
  const LifecycleProbe({super.key, required this.label});

  final String label;

  @override
  State<LifecycleProbe> createState() => _LifecycleProbeState();
}

class _LifecycleProbeState extends State<LifecycleProbe> {
  @override
  void initState() {
    super.initState();
    debugPrint('${widget.label}: initState (new element mounted)');
  }

  @override
  void didUpdateWidget(LifecycleProbe oldWidget) {
    super.didUpdateWidget(oldWidget);
    debugPrint('${widget.label}: didUpdateWidget (element reused)');
  }

  @override
  void dispose() {
    debugPrint('${widget.label}: dispose (element unmounted)');
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Text(widget.label);
}
```

Drop it inside a conditional wrapper and you will see `initState` (the new element) followed by `dispose` (the old one, at the end of the frame) each time the wrapper toggles.

## Pitfalls and interview traps

> [!TRAP]
> "Rebuilding a widget recreates the render object." It does not. Rebuild creates new widget objects; the element is reused and the render object is updated through `updateRenderObject`. Render objects are only created when an element is inflated, which happens when the type or key changes or the child is new.

> [!TRAP]
> "`setState` rebuilds the whole screen." It marks one element dirty. That element rebuilds and its children are updated, but any child whose widget is the identical `const` instance is skipped, and render objects only relayout or repaint if their properties actually change.

> [!TRAP]
> "Every widget has a render object." Only `RenderObjectWidget`s do. `StatelessWidget`, `StatefulWidget`, `InheritedWidget` and `ParentDataWidget` produce elements without render objects.

> [!WARNING]
> Conditionally wrapping a subtree changes the type at that position and destroys all state below it, including text field contents, scroll positions and animation controllers.

## Interview questions

### Q1. What are the three main trees in Flutter and why are there three?

The **widget tree** is immutable configuration, rebuilt freely. The **element tree** is the live, mutable instantiation that holds tree position and state and decides what to reuse. The **render tree** does layout, painting and hit testing.

They are separate so that the expensive, stateful objects (elements and render objects) can be long-lived while the API stays declarative and immutable. You rebuild descriptions every frame; the framework diffs them against the long-lived trees and changes only what is needed.

### Q2. What exactly is a BuildContext?

It is the `Element`. `Element` implements `BuildContext`, and the context you receive in `build` is the element for that widget. That is why it can look up ancestors, inherited widgets and the render object, and why a context becomes invalid after the element unmounts.

### Q3. How does Flutter decide whether to reuse an element when a parent rebuilds?

With `Widget.canUpdate(oldWidget, newWidget)`: same `runtimeType` and same `key`. If true, the element is updated with the new widget (state kept). If false, the old element is deactivated and a new one is inflated (state lost). Before that check there is a fast path: if the new widget is the identical instance, the child is not rebuilt at all.

### Q4. Explain the four cases of updateChild.

- Old child null, new widget null: nothing.
- Old child null, new widget present: inflate a new element.
- Old child present, new widget null: deactivate the old child.
- Both present: if `canUpdate`, update the child in place; otherwise deactivate the old one and inflate the new widget.

Plus the identical-instance shortcut, which is why `const` subtrees are skipped.

### Q5. What is the difference between a ComponentElement and a RenderObjectElement?

A **ComponentElement** composes: its `performRebuild` calls `build` and reconciles a single child. `StatelessElement`, `StatefulElement` and `InheritedElement` (via `ProxyElement`) are component elements. They have no render object.

A **RenderObjectElement** owns a render object: it creates it with `createRenderObject` on mount, updates it with `updateRenderObject`, and attaches child render objects. Leaf, single-child and multi-child variants differ only in how many children they manage.

### Q6. Walk me through the element lifecycle.

`mount` attaches it to a parent and slot and creates its render object if it has one; stateful elements run `initState`, `didChangeDependencies` and `build`. `update` happens when the parent provides a compatible widget. `deactivate` happens when it is removed: it moves to the inactive list and its render object is detached. If a `GlobalKey` reinserts it elsewhere in the same frame, `activate` puts it back. Otherwise `unmount` runs at the end of the frame in `finalizeTree`, `State.dispose` is called and the element is defunct forever.

### Q7. Why is rebuilding widgets cheap if it happens so often?

Widgets are small immutable allocations that Dart's generational GC handles cheaply. Rebuilding reuses elements and render objects; render object setters only mark layout or paint dirty when values actually change. `const` widgets are skipped. And rebuilds are scoped to the dirty element's subtree, so with good widget boundaries a `setState` touches a small region.

### Q8. Why does `Text` not have a render object of its own?

`Text` is a `StatelessWidget` that adds defaults from `DefaultTextStyle`, text scaling and selection registration, then builds a `RichText`. `RichText` is the `MultiChildRenderObjectWidget` that creates `RenderParagraph` (multi-child because a `WidgetSpan` can embed widgets). Many familiar widgets are like this: `Container` builds a combination of `Padding`, `Align`, `DecoratedBox`, `ConstrainedBox` and so on depending on which arguments you pass.

### Q9. What happens when a Padding widget's padding changes from 8 to 16?

The parent rebuilds and produces a new `Padding`. `canUpdate` is true, so the element is reused and `Padding.updateRenderObject` sets `renderPadding.padding = 16`. The setter sees a different value and calls `markNeedsLayout`. In the next layout pass, `RenderPadding` re-lays out its child with deflated constraints and computes a new size. No elements or render objects are created.

### Q10. What happens when the widget at a position changes type?

`canUpdate` fails, so the old element and its whole subtree are deactivated and, at the end of the frame, unmounted (all `State.dispose` methods run). The new widget is inflated: new elements, new states, new render objects. Any state below that point is gone. This is the root cause of "my text field cleared itself when I toggled a wrapper".

### Q11. How are multi-child lists reconciled?

`RenderObjectElement.updateChildren` matches the old and new child lists: it syncs from the top while `canUpdate` holds, then compares from the bottom, then for the middle it builds a map from key to old element for keyed children. New widgets with a matching key reuse that element even if it moved; un-keyed old children left in the middle are deactivated, not reused, and so are keyed leftovers. This is why keys are needed when stateful items are reordered or removed.

### Q12. What are the layer tree and semantics tree, and who builds them?

The **layer tree** is produced by painting: repaint boundaries own `OffsetLayer`s, painting records `PictureLayer`s, and effects add container layers. It is composited into a `Scene` and rasterized on the raster thread. It lets Flutter repaint parts of the UI independently.

The **semantics tree** is built by the `PipelineOwner` from render objects' semantics configurations, merged and pruned, and sent to TalkBack or VoiceOver. It is only maintained when accessibility is on or a test enables it.

### Q13. When would you write your own RenderObject instead of composing widgets?

When composition cannot express the layout or would be inefficient: a custom layout algorithm (for example a chat bubble that wraps around a timestamp, or a ride timeline with variable spacing), painting that must avoid intermediate layers, custom hit testing, or a need to compute layout in one pass where `IntrinsicHeight` would be O(n squared). Start with `CustomPaint`, `CustomMultiChildLayout` or `Flow`; drop to a `RenderBox` when those cannot do it. The cost is more code, manual semantics and more careful testing.

> [!SENIOR]
> On a large team, custom render objects should be rare, well tested (golden plus semantics tests) and owned by someone. They are powerful but bypass a lot of framework behaviour, and a bug in `performLayout` or `hitTestChildren` can be very hard for others to debug.

## Problem solving

### Problem 1: Explain the state loss

A form loses everything the user typed whenever `isError` toggles. Explain why and fix it.

```dart
@override
Widget build(BuildContext context) {
  final form = const ProfileForm(); // Stateful, owns TextEditingControllers.
  if (isError) {
    return DecoratedBox(
      decoration: BoxDecoration(border: Border.all(color: Colors.red)),
      child: form,
    );
  }
  return form;
}
```

#### Solution

At the position returned by `build`, the widget type alternates between `DecoratedBox` and `ProfileForm`. `canUpdate` fails, the old subtree is deactivated and disposed, and a fresh `ProfileForm` with empty controllers is inflated. Keep the tree shape stable:

```dart
@override
Widget build(BuildContext context) {
  final colors = Theme.of(context).colorScheme;
  return DecoratedBox(
    // Always present; only its configuration changes.
    decoration: BoxDecoration(
      border: Border.all(color: isError ? colors.error : Colors.transparent),
    ),
    child: const ProfileForm(),
  );
}
```

Now `DecoratedBox` always matches, `updateRenderObject` changes only the decoration (a repaint), and `ProfileForm` keeps its element and state. A `GlobalKey` on `ProfileForm` would also work, but it is heavier and unnecessary here.

### Problem 2: Count the render objects

How many render objects does this create?

```dart
const Center(
  child: Padding(
    padding: EdgeInsets.all(8),
    child: Text('Hi'),
  ),
)
```

#### Solution

Three: `RenderPositionedBox` (from `Center`, which is an `Align`), `RenderPadding`, and `RenderParagraph` (from the `RichText` that `Text` builds). There are four elements: `Center`, `Padding`, `Text` (a stateless component element) and `RichText`. The difference is exactly the stateless `Text`.

## Recap

- Widgets are immutable config; elements are the live nodes; render objects do layout, paint and hit testing.
- `BuildContext` is the element.
- `Widget.canUpdate` = same `runtimeType` and `key`. True: update in place. False: replace.
- `updateChild` cases: null/null, create, remove, update or replace; identical instances skip rebuild.
- Element lifecycle: mount, update, deactivate, activate (GlobalKey only), unmount at end of frame.
- `updateRenderObject` pushes new config into existing render objects; setters mark dirty only on change.
- Only `RenderObjectWidget`s create render objects: leaf, single-child, multi-child.
- Changing the widget type at a position destroys all state below it.
- Layers come from painting and feed the raster thread; semantics feed accessibility.
