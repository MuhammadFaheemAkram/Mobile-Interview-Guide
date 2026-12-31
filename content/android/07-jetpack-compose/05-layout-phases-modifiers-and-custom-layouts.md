---
title: Layout, Modifiers & Custom Layouts
summary: How Compose measures and places in a single pass, how constraints flow, why modifier order matters, intrinsics, Layout and SubcomposeLayout, the Modifier.Node API, deferring state reads to layout and draw, and the new Grid layout.
level: advanced
tags: [android, kotlin, compose, layout, modifiers, modifier-node, constraints, intrinsics, subcomposelayout, grid]
checked: 2026-12-23
---

## Overview

Every Compose frame runs three phases: **composition** decides what UI exists, **layout** decides how big each element is and where it goes, and **drawing** paints it. This topic is about the second phase and about modifiers, the mechanism that touches all three.

Layout in Compose follows one rule that interviewers love to probe: **constraints go down, sizes go up, and every child is measured at most once per pass**. That single-pass rule is why Compose can nest layouts deeply without the exponential cost that nested `RelativeLayout` and weighted `LinearLayout` had in the View system. It is also why a few things that were easy in Views (measure a child twice, ask "how tall would you like to be?") need special tools in Compose: intrinsic measurements and `SubcomposeLayout`.

Senior interviews use this topic to check four things:

- Whether you can explain **constraints** precisely and predict the size of a composable from its modifier chain.
- Whether you know **why modifier order matters** and can reason about a chain as a sequence of wrappers.
- Whether you can write a **custom layout** and a **custom modifier** with the `Modifier.Node` API, which is how Compose builds its own modifiers.
- Whether you can connect phases to performance: reading state in the right phase (`offset {}` instead of `offset()`, `graphicsLayer {}` instead of `alpha()`) turns a recomposition per frame into a cheap redraw.

Recomposition and stability are covered in the recomposition topic, and state reads in general in the state topic. Here the focus is what happens after composition.

## How it works under the hood

### From composition to the LayoutNode tree

Composition does not produce pixels. Each layout-emitting composable (`Box`, `Row`, `Text`, your own `Layout`) inserts a **`LayoutNode`** into a tree through the `Applier`. A `LayoutNode` holds a `MeasurePolicy` (how to measure and place its children) and a **modifier chain** (how to wrap, measure, draw and handle input for itself).

When the frame is produced, the `Owner` (on Android, `AndroidComposeView`, the single View that hosts a composition) walks the dirty parts of this tree: it remeasures nodes whose measurement was invalidated, re-places nodes whose placement was invalidated, and redraws layers whose drawing was invalidated. Those three invalidations are separate. That separation is the whole basis of "defer state reads".

```mermaid
flowchart TD
  C["Composition: composable functions run"] --> T["LayoutNode tree with modifier chains"]
  T --> M["Measure: constraints down, sizes up"]
  M --> P["Place: parent positions each child"]
  P --> D["Draw: nodes record into RenderNode layers"]
  D --> R["RenderThread and GPU"]
  S1["State read in composition"] -.->|"invalidates"| C
  S2["State read in measure or layout block"] -.->|"invalidates"| M
  S3["State read in draw or graphicsLayer block"] -.->|"invalidates"| D
```

### Constraints down, sizes up

Measurement is a recursive conversation. A parent receives `Constraints` from its own parent, decides what constraints to give each child, measures the children (each returns a `Placeable` with a width and height), decides its own size, and later places the children inside itself.

`Constraints` is four integers in pixels:

| Field | Meaning |
| --- | --- |
| `minWidth`, `maxWidth` | The width the child must choose between |
| `minHeight`, `maxHeight` | The same for height |
| `Constraints.Infinity` | An unbounded maximum, for example inside a scroll container on its scroll axis |
| `hasFixedWidth` | `minWidth == maxWidth`, the child has no choice |

Three shapes matter in practice:

- **Bounded**: a range, such as `0..1080`. The child picks any size in it, typically its content size.
- **Fixed**: `min == max`. The child gets that size whatever it wants.
- **Unbounded**: `max == Infinity`. The child must pick a finite size from its content. This is what `verticalScroll` gives its content on the vertical axis.

A child must return a size within the constraints it received. If a child reports a size outside them (for example `requiredSize`), the parent sees the size coerced into the constraints and the child is centred in that space. This is why `requiredSize(300.dp)` inside a 200 dp box overflows symmetrically.

### Single-pass measurement

In one layout pass, a parent may call `measure()` on each child **once**. Calling it twice throws an `IllegalStateException`. Placement is separate: a parent can measure all children first, do arithmetic, then place them.

Why enforce this? In the View system a `RelativeLayout` measures children twice, and a weighted `LinearLayout` can as well. Nest two of them and a leaf is measured four times; nest ten and it is measured 1024 times. Compose makes nesting free by making repeated measurement impossible. When you genuinely need information before measuring, Compose gives you two tools:

- **Intrinsic measurements**: a cheap query ("what is your minimum width for this height?") that does not count as a measure.
- **SubcomposeLayout**: compose part of the content *during* measurement, so later content can depend on the measured size of earlier content.

### The modifier chain is a chain of wrappers

`Modifier.padding(16.dp).background(Color.Red).size(100.dp)` is not a set of properties. It is an ordered list. Each element wraps everything to its **right**. For layout, that means each layout modifier receives constraints from the modifier to its left (or the parent), transforms them, measures the rest of the chain with the new constraints, and reports a size back.

```mermaid
flowchart LR
  P["Parent constraints 0..1080"] --> A["padding 16dp: shrink max by 32dp"]
  A --> B["background: no layout change, draws behind what follows"]
  B --> C["size 100dp: fixed 100dp, coerced into incoming range"]
  C --> N["The node's own MeasurePolicy"]
```

Consequences worth knowing by heart:

| Chain | Result |
| --- | --- |
| `padding(16.dp).background(Red)` | Red only behind the content, padding is transparent outside it |
| `background(Red).padding(16.dp)` | Red fills the padding too |
| `clickable {}.padding(16.dp)` | Ripple and touch area include the padding |
| `padding(16.dp).clickable {}` | Touch area excludes the padding |
| `fillMaxSize().size(50.dp)` | Full size. `fillMaxSize` fixed the constraints first, so `size` can only coerce into a fixed range |
| `size(50.dp).fillMaxSize()` | 50 dp. `size` fixed the constraints, `fillMaxSize` fills that |
| `clip(CircleShape).background(Red)` | Red circle |
| `background(Red).clip(CircleShape)` | Red square, the clip only affects what comes after it |

The rule to say out loud: **a size modifier narrows the constraints for everything to its right; it can never widen them**. `requiredSize` and `wrapContentSize` are the escape hatches.

### Common layout modifiers and their effect on constraints

| Modifier | What it does to incoming constraints |
| --- | --- |
| `size(w, h)` | Sets min and max to the value, coerced into the incoming range |
| `requiredSize(w, h)` | Sets exactly that size, ignoring the incoming range |
| `fillMaxWidth(fraction)` | Sets min and max width to `maxWidth * fraction` when `maxWidth` is bounded |
| `widthIn(min, max)` | Intersects the width range with `[min, max]` |
| `wrapContentSize(align)` | Sets min to 0 so content can be smaller, then aligns it within the incoming min size |
| `padding(...)` | Subtracts padding from min and max, measures, adds padding to the result |
| `weight(1f)` | Not a constraint change: parent data that `Row` or `Column` reads |
| `aspectRatio(r)` | Picks the largest size satisfying the ratio within the constraints |

### Modifier.Node: what the chain becomes at runtime

Since Compose 1.5, almost every built-in modifier is implemented with the **`Modifier.Node`** API. When you write `Modifier.padding(16.dp)`, the factory returns a lightweight **`ModifierNodeElement`**, an immutable data object. Composition stores the chain of elements. The `LayoutNode` turns elements into long-lived **`Modifier.Node`** instances, kept in a doubly linked list.

On recomposition, the new chain of elements is diffed against the old one position by position:

- Same element type and `equals` returns true: nothing to do.
- Same type but different values: call `element.update(node)` on the existing node. The node keeps its identity and its internal state (an ongoing animation, a pointer input coroutine).
- Different type at that position: detach the old node, `create()` a new one.

That is why an element must implement `equals` and `hashCode` structurally (a `data class` is the usual choice). An element that uses identity equality forces an `update` on every recomposition.

Each node implements one or more capability interfaces:

| Interface | Capability |
| --- | --- |
| `LayoutModifierNode` | Measure and place the wrapped content |
| `DrawModifierNode` | Draw before, after or around content |
| `PointerInputModifierNode` | Receive pointer events |
| `SemanticsModifierNode` | Add accessibility and test semantics |
| `ParentDataModifierNode` | Provide data to the parent layout (weight, alignment) |
| `LayoutAwareModifierNode` | Get `onRemeasured` and `onPlaced` callbacks |
| `GlobalPositionAwareModifierNode` | Get final coordinates after layout |
| `CompositionLocalConsumerModifierNode` | Read composition locals with `currentValueOf` |
| `ObserverModifierNode` | Re-run logic when observed snapshot reads change |
| `DelegatingNode` | Compose several nodes into one, sharing state |

Every `LayoutModifierNode` gets its own **`NodeCoordinator`** in the layout tree. Measure goes from the outermost coordinator inwards to the node's `MeasurePolicy`; draw goes the same way, each draw node calling `drawContent()` to draw what it wraps.

```mermaid
flowchart TD
  E["Composition holds elements: PaddingElement, BackgroundElement, SizeElement"] --> D["Diff by position and equals"]
  D -->|"same type, new values"| U["element.update on existing node"]
  D -->|"different type"| N["detach old node, element.create new node"]
  U --> L["Linked list of Modifier.Node on the LayoutNode"]
  N --> L
  L --> C1["Coordinator for padding node"]
  C1 --> C2["Coordinator for size node"]
  C2 --> C3["Inner coordinator: MeasurePolicy of the LayoutNode"]
```

Why this replaced `Modifier.composed {}`:

- A `composed` modifier wraps a composable factory. The factory runs in composition **once for every layout the modifier is applied to**, every time that layout's caller recomposes, and allocates a new chain each time. An unkeyed `composed` modifier also never equals the previous one, so a composable that takes it as a parameter **cannot be skipped**.
- The other old approach, a `@Composable` function that returns a `Modifier`, is not skippable either (it returns a value), and it resolves composition locals at the **call site**, not where the modifier ends up being used.
- A node is created once, updated in place, has a `coroutineScope` tied to its attach lifetime, invalidates only the phase it needs (`invalidateDraw()`, `invalidateMeasurement()`, `invalidatePlacement()`, `invalidateSemantics()`), and reads composition locals from where it sits in the tree.

The official guidance is that `composed {}` is no longer recommended for performance reasons.

### Intrinsic measurements

Sometimes a parent needs a child's preferred size before measuring. The classic case is a `Row` with two texts and a divider between them that should be as tall as the taller text. The divider has no content height, and the texts are not measured yet.

Intrinsics are a separate query API on `IntrinsicMeasurable`: `minIntrinsicWidth(height)`, `maxIntrinsicWidth(height)`, `minIntrinsicHeight(width)`, `maxIntrinsicHeight(width)`. For a `Text`, min intrinsic width is the width of the longest word, max intrinsic width is the width of the whole string on one line. Asking does not count as a measure, so it does not break the single-pass rule.

`Modifier.height(IntrinsicSize.Min)` on a `Row` means: before measuring, ask every child for its min intrinsic height, take the maximum, and measure the `Row` with that fixed height. A `fillMaxHeight()` divider then fills exactly that.

Costs and limits:

- An intrinsic query walks the subtree, and a `Row` or `Column` may have to ask a child for more than one intrinsic to answer. Nest intrinsic modifiers and you pay for repeated walks, so keep them shallow.
- `SubcomposeLayout` and the lazy layouts that build on it (`LazyColumn`, `LazyRow`, lazy grids) **do not support intrinsics**: their content does not exist until measure time. Asking throws an `IllegalStateException`.
- A custom `Layout` gets default intrinsics computed by running the `MeasurePolicy` with special measurables. For a non-trivial policy, override the four intrinsic functions on `MeasurePolicy` so answers are correct and cheap.

### Layout, MeasurePolicy and placement

`Layout(content, modifier, measurePolicy)` is the primitive under every built-in layout. The `MeasurePolicy` lambda receives `List<Measurable>` and `Constraints` and must return a `MeasureResult` from `layout(width, height) { ... }`. Inside the placement block:

- `place(x, y)` positions a child in absolute coordinates.
- `placeRelative(x, y)` mirrors `x` in right-to-left layouts. Use it by default so RTL works.
- `placeWithLayer(x, y) { ... }` places the child on its own graphics layer, with a layer block (alpha, translation, rotation) that is re-run on state changes without remeasuring.
- `zIndex` controls drawing order among siblings.

Children can pass information up without being measured twice:

- **Parent data**: modifiers such as `weight`, `align` and `layoutId` attach data that the parent reads from `measurable.parentData` before measuring.
- **Alignment lines**: a measured `Placeable` exposes lines such as `FirstBaseline` and `LastBaseline`, so a parent can align text baselines across children (`Row` with `Modifier.alignByBaseline()`).

### SubcomposeLayout and the cost of BoxWithConstraints

`SubcomposeLayout` composes content **during** the measure phase: inside its measure block you call `subcompose(slotId) { content }`, get measurables, measure them, and can then compose further slots based on the result. It is the foundation of `LazyColumn` (items are composed only when measure reaches them), `Scaffold` (body padding depends on measured bars) and `BoxWithConstraints`.

`BoxWithConstraints` gives its content a `maxWidth` and `maxHeight` to branch on. It is convenient, and it has real costs:

- Composition of its content is deferred to layout, so the content is composed later in the frame and recomposed whenever constraints change.
- It does not support intrinsics, so it cannot sit inside anything that asks for them.
- It is often used for decisions that do not need it. Window-level decisions belong to window size classes, read once at the top. Local decisions that only change sizes or positions belong in a `Layout`, which needs no subcomposition.

Use `BoxWithConstraints` or `SubcomposeLayout` only when **what you compose** depends on available space or on another child's measured size.

### Deferring state reads to the right phase

Compose tracks state reads per phase. A read during composition invalidates composition (the recompose scope re-runs, then layout and draw follow). A read inside a measure or placement block invalidates only layout. A read inside a draw block or a graphics layer block invalidates only drawing.

| Where the read happens | Example | Cost when the value changes |
| --- | --- | --- |
| Composition | `Modifier.offset(y = scroll.value.dp)` | Recompose the scope, then relayout and redraw |
| Placement | `Modifier.offset { IntOffset(0, scroll.value) }` | Re-place only |
| Layer properties | `Modifier.graphicsLayer { translationY = scroll.value.toFloat() }` | Update the layer only, no relayout |
| Draw | `Modifier.drawBehind { drawRect(color.value) }` | Redraw only |

For a value that changes every frame (scroll offset, animation value, drag position) that difference is the difference between a smooth scroll and jank. The pattern is: **pass a lambda or a `State`, not a value**, and read it as late as possible.

### Draw modifiers and graphics layers

- `drawBehind { }` draws before the content.
- `drawWithContent { }` gives full control: draw something, call `drawContent()`, draw more.
- `drawWithCache { onDrawBehind { } }` lets you build expensive objects (paths, brushes, shaders) once per size or state change and reuse them across draws.
- `graphicsLayer { }` puts the content on its own `RenderNode`. Changing alpha, scale, rotation or translation then updates layer properties without re-recording the content. Cheap for animation, but each layer costs memory, so do not wrap every list item in one without reason.
- `clip()` and `graphicsLayer { clip = true; shape = ... }` clip what comes after them in the chain.

### Lookahead

`LookaheadScope` runs an extra measure and place pass that computes the **target** layout before the animated one. Shared element transitions and `animateBounds` build on it: they know where an element will end up and animate towards it. `approachLayout` is the modifier-level API for writing your own lookahead-aware animation. Interviews rarely go deep here, but naming it shows you know how shared elements work under the hood.

### The Grid layout

Compose has long had `LazyVerticalGrid` for scrolling collections, but no non-lazy two-dimensional layout for screen structure. **`Grid`** in `foundation-layout` fills that gap. It arrived as an experimental API in Compose 1.11 (April 2026), gained named areas in 1.12 (`GridConfigurationScope.area()` and `Modifier.gridItem(areaId = ...)`) and was promoted to **stable in Compose 1.13** (November 2026).

Its model is close to CSS grid:

- A `config` block declares tracks: `column(100.dp)` (fixed), `column(0.5f)` (a fraction of the space left after gaps), `row(1.fr)` (a flexible share of remaining space), `GridTrackSize.Auto` (sized by content), `GridTrackSize.MinMax(100.dp, 1.fr)`.
- `gap()`, `rowGap()` and `columnGap()` set spacing.
- `area(areaId, row, column, rowSpan, columnSpan)` names a region. Indices are 1-based.
- Children are auto-placed in order, or placed with `Modifier.gridItem(...)`.

The value of named areas is that an adaptive layout changes only the `config` block per window size, while child composables stay the same.

## Code examples

### A custom layout with `Layout`: overlapping avatars

```kotlin
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.Placeable
import androidx.compose.ui.unit.constrainHeight
import androidx.compose.ui.unit.constrainWidth
import kotlin.math.roundToInt

/**
 * Lays children out in a row where each child overlaps the previous one,
 * like a stack of avatars. The first child draws on top.
 */
@Composable
fun OverlappingRow(
    modifier: Modifier = Modifier,
    overlapFraction: Float = 0.3f,
    content: @Composable () -> Unit,
) {
    require(overlapFraction in 0f..1f) { "overlapFraction must be in 0..1" }

    Layout(content = content, modifier = modifier) { measurables, constraints ->
        // Loosen the minimums: if our parent forces a minimum width on us
        // (fillMaxWidth), we do not want to force it onto every avatar.
        val childConstraints = constraints.copy(minWidth = 0, minHeight = 0)

        // Measure every child exactly once.
        val placeables: List<Placeable> = measurables.map { it.measure(childConstraints) }

        // Horizontal advance after each child.
        fun advance(p: Placeable): Int = (p.width * (1f - overlapFraction)).roundToInt()

        val contentWidth = if (placeables.isEmpty()) 0
        else placeables.dropLast(1).sumOf { advance(it) } + placeables.last().width
        val contentHeight = placeables.maxOfOrNull { it.height } ?: 0

        // Report a size that respects our own incoming constraints.
        val width = constraints.constrainWidth(contentWidth)
        val height = constraints.constrainHeight(contentHeight)

        layout(width, height) {
            var x = 0
            placeables.forEachIndexed { index, placeable ->
                // placeRelative mirrors x in RTL. Higher zIndex draws on top.
                placeable.placeRelative(
                    x = x,
                    y = (height - placeable.height) / 2,
                    zIndex = (placeables.size - index).toFloat(),
                )
                x += advance(placeable)
            }
        }
    }
}
```

Three habits to point out in an interview: children are measured once, the policy loosens minimums it should not propagate, and the result is coerced with `constrainWidth` and `constrainHeight` rather than trusting the arithmetic.

### A single-element layout with `Modifier.layout`

When you only need to change how **one** element is measured or placed, a layout modifier is lighter than a `Layout` composable.

```kotlin
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.AlignmentLine
import androidx.compose.ui.layout.FirstBaseline
import androidx.compose.ui.layout.layout
import androidx.compose.ui.unit.Dp

/**
 * Positions text so that its first baseline sits [distance] from the top,
 * the way design specs often describe typography.
 */
fun Modifier.firstBaselineToTop(distance: Dp): Modifier = layout { measurable, constraints ->
    val placeable = measurable.measure(constraints)

    // Alignment lines are available after measurement, no second measure needed.
    val baseline = placeable[FirstBaseline]
    check(baseline != AlignmentLine.Unspecified) { "Content has no first baseline" }

    val y = distance.roundToPx() - baseline
    val height = placeable.height + y

    layout(placeable.width, height) {
        placeable.placeRelative(0, y)
    }
}
```

`Modifier.layout {}` is a convenience that creates a `LayoutModifierNode` under the hood. For a modifier that is used widely or needs state, write the node yourself, as below.

### A custom draw modifier with `Modifier.Node`

```kotlin
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.ContentDrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.node.DrawModifierNode
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.node.invalidateDraw
import androidx.compose.ui.platform.InspectorInfo
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

// 1. Public factory: cheap, allocation of one small data object.
fun Modifier.dashedBorder(
    color: Color,
    width: Dp = 1.dp,
    dash: Dp = 6.dp,
    cornerRadius: Dp = 8.dp,
): Modifier = this then DashedBorderElement(color, width, dash, cornerRadius)

// 2. Element: immutable, structural equals via data class.
private data class DashedBorderElement(
    val color: Color,
    val width: Dp,
    val dash: Dp,
    val cornerRadius: Dp,
) : ModifierNodeElement<DashedBorderNode>() {

    override fun create() = DashedBorderNode(color, width, dash, cornerRadius)

    // Called when the element at this position changed. The node survives.
    override fun update(node: DashedBorderNode) {
        node.update(color, width, dash, cornerRadius)
    }

    // Shows up in Layout Inspector.
    override fun InspectorInfo.inspectableProperties() {
        name = "dashedBorder"
        properties["color"] = color
        properties["width"] = width
    }
}

// 3. Node: long-lived, holds state, does the work.
private class DashedBorderNode(
    private var color: Color,
    private var width: Dp,
    private var dash: Dp,
    private var cornerRadius: Dp,
) : Modifier.Node(), DrawModifierNode {

    // We invalidate precisely ourselves, so opt out of the default
    // "invalidate everything on update" behaviour.
    override val shouldAutoInvalidate: Boolean get() = false

    fun update(color: Color, width: Dp, dash: Dp, cornerRadius: Dp) {
        if (color == this.color && width == this.width &&
            dash == this.dash && cornerRadius == this.cornerRadius
        ) return
        this.color = color
        this.width = width
        this.dash = dash
        this.cornerRadius = cornerRadius
        invalidateDraw() // Only the draw phase is affected, never layout.
    }

    override fun ContentDrawScope.draw() {
        drawContent()
        val strokePx = width.toPx()
        val dashPx = dash.toPx()
        drawRoundRect(
            color = color,
            topLeft = Offset(strokePx / 2, strokePx / 2),
            size = Size(size.width - strokePx, size.height - strokePx),
            cornerRadius = CornerRadius(cornerRadius.toPx()),
            style = Stroke(
                width = strokePx,
                pathEffect = PathEffect.dashPathEffect(floatArrayOf(dashPx, dashPx)),
            ),
        )
    }
}
```

### A layout node: minimum touch target without changing visual size

```kotlin
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Measurable
import androidx.compose.ui.layout.MeasureResult
import androidx.compose.ui.layout.MeasureScope
import androidx.compose.ui.node.LayoutModifierNode
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.constrainHeight
import androidx.compose.ui.unit.constrainWidth
import androidx.compose.ui.unit.dp

fun Modifier.atLeast(size: Dp = 48.dp): Modifier = this then AtLeastElement(size)

private data class AtLeastElement(val size: Dp) : ModifierNodeElement<AtLeastNode>() {
    override fun create() = AtLeastNode(size)
    // Default shouldAutoInvalidate = true: changing size remeasures. That is correct here.
    override fun update(node: AtLeastNode) { node.size = size }
}

private class AtLeastNode(var size: Dp) : Modifier.Node(), LayoutModifierNode {
    override fun MeasureScope.measure(
        measurable: Measurable,
        constraints: Constraints,
    ): MeasureResult {
        val minPx = size.roundToPx()
        // Measure content with the incoming constraints, once.
        val placeable = measurable.measure(constraints)
        // Grow our own reported size to the minimum, within what the parent allows.
        val width = constraints.constrainWidth(maxOf(placeable.width, minPx))
        val height = constraints.constrainHeight(maxOf(placeable.height, minPx))
        return layout(width, height) {
            // Centre the content in the enlarged box.
            placeable.place((width - placeable.width) / 2, (height - placeable.height) / 2)
        }
    }
}
```

Material components already do this with `minimumInteractiveComponentSize()`. Writing it yourself is a common interview exercise because it touches constraints, single measurement and placement in twenty lines.

### Deferring reads: a collapsing header that never recomposes

```kotlin
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp

@Composable
fun CollapsingHeaderScreen(rows: List<String>) {
    val listState = rememberLazyListState()
    val headerHeight = 240.dp
    val headerHeightPx = with(LocalDensity.current) { headerHeight.toPx() }

    Box {
        LazyColumn(state = listState) {
            // A real item, not contentPadding: while it is item 0, the scroll offset
            // runs from 0 to the header height. With top contentPadding the index
            // would move on after the first row and the header would jump.
            item(key = "header-space") { Spacer(Modifier.height(headerHeight)) }
            items(rows, key = { it }) { row -> Text(row, Modifier.padding(16.dp)) }
        }

        Box(
            Modifier
                .fillMaxWidth()
                .height(headerHeight)
                // The state is read in the layer block. Scroll changes update the layer
                // properties only: no recomposition, no relayout of the header.
                .graphicsLayer {
                    val scrolled = if (listState.firstVisibleItemIndex > 0) headerHeightPx
                    else listState.firstVisibleItemScrollOffset.toFloat().coerceAtMost(headerHeightPx)
                    translationY = -scrolled / 2f // parallax
                    alpha = 1f - scrolled / headerHeightPx
                }
                .background(MaterialTheme.colorScheme.primaryContainer),
        )
    }
}
```

The same screen written with `val offset = listState.firstVisibleItemScrollOffset` in the composable body and `Modifier.offset(y = ...)` recomposes `CollapsingHeaderScreen` on every scroll frame. Layout Inspector's recomposition counts make the difference obvious.

### SubcomposeLayout: compose a fallback only when the full version does not fit

```kotlin
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.SubcomposeLayout
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.constrainHeight
import androidx.compose.ui.unit.constrainWidth

private enum class Slot { Full, Compact }

/**
 * Shows [full] if it fits on one line in the available width, otherwise [compact].
 * What we compose depends on a measurement, which is exactly the case
 * SubcomposeLayout exists for.
 */
@Composable
fun FitOrFallback(
    modifier: Modifier = Modifier,
    full: @Composable () -> Unit,
    compact: @Composable () -> Unit,
) {
    SubcomposeLayout(modifier) { constraints ->
        // Measure the full version without a width limit to learn its natural width.
        val unbounded = constraints.copy(minWidth = 0, maxWidth = Constraints.Infinity)
        val fullPlaceables = subcompose(Slot.Full, full).map { it.measure(unbounded) }
        val fullWidth = fullPlaceables.maxOfOrNull { it.width } ?: 0

        val chosen = if (fullWidth <= constraints.maxWidth) {
            fullPlaceables
        } else {
            // Compose the compact version only when needed.
            subcompose(Slot.Compact, compact).map { it.measure(constraints.copy(minWidth = 0)) }
        }

        val width = constraints.constrainWidth(chosen.maxOfOrNull { it.width } ?: 0)
        val height = constraints.constrainHeight(chosen.maxOfOrNull { it.height } ?: 0)
        layout(width, height) {
            chosen.forEach { it.placeRelative(0, 0) }
        }
    }
}
```

Note the cost: the full version is always composed and measured, even when it is not shown. That is the trade-off of measuring to decide. If the decision can be made from the window width alone, a window size class read once is cheaper.

### Intrinsics: a divider as tall as the taller text

```kotlin
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

@Composable
fun TwoColumnFact(left: String, right: String, modifier: Modifier = Modifier) {
    // Row asks each child for its min intrinsic height, takes the max,
    // and measures itself with that fixed height.
    Row(modifier.height(IntrinsicSize.Min)) {
        Text(left, Modifier.weight(1f).padding(8.dp))
        // Without IntrinsicSize.Min, fillMaxHeight would fill the whole incoming
        // max height (possibly the screen) or nothing at all.
        VerticalDivider(Modifier.fillMaxHeight())
        Text(right, Modifier.weight(1f).padding(8.dp))
    }
}
```

### Grid with named areas for an adaptive dashboard

```kotlin
import androidx.compose.foundation.layout.Grid
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

private enum class DashArea { Header, Chart, Stats, Feed }

@Composable
fun Dashboard(isWide: Boolean, modifier: Modifier = Modifier) {
    Grid(
        config = {
            if (isWide) {
                // Two columns: chart and feed side by side.
                column(0.6f)
                column(0.4f)
                row(64.dp)
                row(1.fr)
                row(1.fr)
                area(areaId = DashArea.Header, row = 1, column = 1, columnSpan = 2)
                area(areaId = DashArea.Chart, row = 2, column = 1)
                area(areaId = DashArea.Stats, row = 3, column = 1)
                area(areaId = DashArea.Feed, rows = 2..3, columns = 2..2)
            } else {
                // One column, everything stacked.
                column(1f)
                row(64.dp)
                repeat(3) { row(1.fr) }
                area(areaId = DashArea.Header, row = 1, column = 1)
                area(areaId = DashArea.Chart, row = 2, column = 1)
                area(areaId = DashArea.Stats, row = 3, column = 1)
                area(areaId = DashArea.Feed, row = 4, column = 1)
            }
            gap(8.dp)
        },
        modifier = modifier.fillMaxSize(),
    ) {
        // Children do not change between layouts, only the config does.
        // gridItem is a member of GridScope, so it needs no import.
        HeaderBar(Modifier.gridItem(areaId = DashArea.Header))
        RevenueChart(Modifier.gridItem(areaId = DashArea.Chart))
        StatsPanel(Modifier.gridItem(areaId = DashArea.Stats))
        ActivityFeed(Modifier.gridItem(areaId = DashArea.Feed))
    }
}
```

`HeaderBar`, `RevenueChart`, `StatsPanel` and `ActivityFeed` stand for your own composables. `Grid` is not lazy: use it for screen structure, and keep `LazyVerticalGrid` for long scrolling collections.

## Pitfalls and interview traps

> [!TRAP]
> **"`Modifier.size(100.dp)` always makes it 100 dp."** Size modifiers narrow the incoming constraints; they cannot widen them. After `fillMaxSize()` the constraints are already fixed, so `size(100.dp)` is coerced to the full size. Use `requiredSize` to override, or reorder the chain.

> [!TRAP]
> **"Order of modifiers is cosmetic."** Each modifier wraps everything to its right. `padding().clickable()` and `clickable().padding()` have different touch areas, `background().clip()` does not clip the background, and `padding().background()` leaves the padding transparent. Read the chain left to right as "outside to inside".

> [!TRAP]
> **"I can measure a child twice to find its natural size, then measure it again."** Compose throws on a second `measure()` call in the same pass. Use intrinsic queries for a preferred size, or `SubcomposeLayout` if what you compose depends on the measurement.

> [!WARNING]
> `fillMaxHeight()` inside a `Column(Modifier.verticalScroll(...))` does nothing useful: the vertical max is `Infinity`, so there is nothing to fill. Nesting a `LazyColumn` without a fixed height inside a vertically scrolling `Column` throws an `IllegalStateException` for the same reason. Give the inner list a bounded height or merge the content into one `LazyColumn`.

> [!TRAP]
> **"`BoxWithConstraints` is the Compose way to be responsive."** It moves composition of its content into the layout phase and blocks intrinsics. Use window size classes for screen-level decisions, a custom `Layout` for size-only adaptations, and `BoxWithConstraints` only when the set of composables depends on local space.

> [!TRAP]
> **"`Modifier.composed {}` is fine for custom modifiers."** Its factory runs again in composition for every layout it is applied to, it allocates on every recomposition, and an unkeyed one never equals its previous instance, so composables that receive it cannot skip. New code should use `Modifier.Node`; simple stateless cases can just chain existing modifiers.

> [!WARNING]
> A `ModifierNodeElement` that is a plain `class` without structural `equals` makes every recomposition call `update`, and with the default `shouldAutoInvalidate` that means relayout or redraw on every frame of an unrelated recomposition. Make elements `data class`es, and capture lambdas carefully: a new lambda instance compares unequal.

> [!TRAP]
> **"`Modifier.offset(y = value.dp)` and `Modifier.offset { IntOffset(0, value) }` are the same."** The first reads `value` in composition, the second in placement. For a value that changes every frame, the lambda form avoids recomposition entirely. The same applies to `alpha()` versus `graphicsLayer { alpha = ... }`.

> [!WARNING]
> Asking a `LazyColumn`, `BoxWithConstraints` or any `SubcomposeLayout` for intrinsics throws at runtime. Wrapping a lazy list inside `Modifier.height(IntrinsicSize.Min)` compiles fine and crashes the first time the screen is shown.

> [!TRAP]
> **"`onGloballyPositioned` is how I read a composable's size."** It fires after every layout pass that moves the node anywhere in the window, which can be every scroll frame, and writing its result into state causes another composition. For size alone use `onSizeChanged`; for position relative to the parent use `onPlaced`; for visibility tracking use `onVisibilityChanged`.

## Interview questions

### Q1. Walk me through how Compose lays out a screen.

After composition produces the `LayoutNode` tree, layout runs top-down and bottom-up in one pass. The root receives constraints from the window. Each parent decides constraints for each child, measures the child (the child recursively does the same), receives a `Placeable` with a width and height, decides its own size within its constraints, then in the placement block positions each child. Measurement and placement are separately invalidated, so a node can be re-placed without being remeasured. Drawing follows, with nodes recording into `RenderNode` layers (a node gets its own layer only when something asks for one, such as `graphicsLayer`). So the slogan is: constraints go down, sizes go up, parents place children. The key property is that each child is measured at most once per pass, which keeps layout linear in the number of nodes however deep the nesting.

### Q2. What does "single-pass measurement" mean, and why did Compose choose it?

A parent may call `measure()` on each child only once per layout pass; a second call throws. The reason is performance under nesting. In the View system, `RelativeLayout` and weighted `LinearLayout` measure children twice, so each level of nesting doubles the work for the leaves, which is why the old advice was to keep View hierarchies flat. Compose wants you to nest `Row`, `Column` and `Box` freely, so it forbids the pattern that made nesting expensive. When you need information before measuring, you use intrinsic measurements, which are a cheaper query and do not count as measurement, or `SubcomposeLayout`, which composes content during measure. Both are explicit, so the cost is visible in code review.

### Q3. Explain `Constraints`. What happens when a child gets unbounded constraints?

`Constraints` is a min and max for width and height in pixels. Bounded means a finite max, fixed means min equals max, unbounded means max is `Constraints.Infinity`. Scrollable containers give their content unbounded constraints on the scroll axis, because content may be taller than the viewport. A child with unbounded constraints must choose a finite size from its content: a `Text` uses its text height, a `Column` sums its children. Anything that tries to fill the max (`fillMaxHeight`, `weight` in that direction) has nothing to fill. A lazy list placed there without a height throws, because it cannot be infinitely tall and has no viewport to decide how many items to compose. The production version of this bug is a `LazyColumn` nested inside a `Column(Modifier.verticalScroll())`; the fix is one `LazyColumn` with heterogeneous items.

### Q4. Why does modifier order matter? Give concrete examples.

A modifier chain is an ordered list of wrappers, and each modifier affects everything to its right. For layout, a modifier receives constraints from its left, transforms them, measures the rest of the chain and reports a size back. For drawing, a draw modifier draws behind or around everything to its right. So `background(Red).padding(16.dp)` paints the padding red, while `padding(16.dp).background(Red)` does not. `clickable().padding(16.dp)` makes the padding tappable, which is usually what you want for touch targets. `clip(CircleShape).background(Red)` gives a red circle, while `background(Red).clip(CircleShape)` draws a red square because the clip only affects later modifiers. And `fillMaxSize().size(50.dp)` is full size, because `fillMaxSize` already fixed the constraints and `size` can only narrow them. I read chains as "outside to inside".

### Q5. What is the difference between `size`, `requiredSize` and `wrapContentSize`?

`size(100.dp)` sets the preferred size but respects incoming constraints: if the parent allows at most 80 dp, you get 80. `requiredSize(100.dp)` ignores incoming constraints and measures the content at exactly 100 dp; the parent still sees a size coerced into its constraints, so the content overflows and is centred in the space the parent sees. `wrapContentSize(align)` relaxes the minimum to zero so the content can be smaller than what the parent forces, and aligns it inside the forced size. A typical use is a `Button` inside a parent that forces `fillMaxWidth`: `wrapContentWidth()` keeps the button at its natural width, centred. `requiredSize` is the tool for deliberate overflow, such as a badge that must keep its size in a tight slot.

### Q6. What are intrinsic measurements and when would you use them?

Intrinsics let a parent ask a child "what is your min or max width for this height" (or height for this width) before measuring it, without counting as a measurement. `Text`'s min intrinsic width is its longest word, its max intrinsic width is its single-line width. `Modifier.height(IntrinsicSize.Min)` on a `Row` asks each child for its min intrinsic height, takes the maximum and measures the row at that fixed height, so a `fillMaxHeight` divider matches the tallest text. Use cases are matching sizes among siblings: equal-width buttons, dividers, columns aligned to the widest label. The trade-offs: each query walks the subtree, so stacking intrinsics gets expensive; `SubcomposeLayout` and lazy lists do not support them and throw; and a custom `Layout` should override the intrinsic functions if its default answers would be wrong.

### Q7. How do you write a custom layout, and when do you choose `Layout` over `Modifier.layout`?

`Layout(content, modifier) { measurables, constraints -> ... }` is for a node with several children: measure each child once with the constraints you choose, compute your size, call `layout(width, height)` and place children inside. `Modifier.layout { measurable, constraints -> ... }` is for changing how one element is measured or placed, such as offsetting text so its baseline sits a fixed distance from the top. Both must respect incoming constraints, so I coerce the final size with `constrainWidth` and `constrainHeight`. I also loosen minimums I do not want to pass down, use `placeRelative` for RTL, and override intrinsics in the `MeasurePolicy` if the layout will be used inside intrinsic parents. For a widely used or stateful modifier I go one step further and write a `LayoutModifierNode`.

```kotlin
Layout(content) { measurables, constraints ->
    val loose = constraints.copy(minWidth = 0, minHeight = 0)
    val placeables = measurables.map { it.measure(loose) }
    val h = placeables.sumOf { it.height }
    val w = placeables.maxOfOrNull { it.width } ?: 0
    layout(constraints.constrainWidth(w), constraints.constrainHeight(h)) {
        var y = 0
        placeables.forEach { it.placeRelative(0, y); y += it.height }
    }
}
```

### Q8. What is the difference between `place`, `placeRelative` and `placeWithLayer`?

`place(x, y)` positions a child at absolute coordinates inside the parent. `placeRelative(x, y)` does the same in left-to-right layouts but mirrors `x` when the layout direction is right-to-left, so it is the right default for anything horizontal. `placeWithLayer(x, y) { ... }` places the child on its own graphics layer with a layer block that sets alpha, scale, translation, rotation or clipping; reads inside that block invalidate only the layer, not layout. That is how `Modifier.graphicsLayer {}` is built. All three accept a `zIndex` to control drawing order among siblings. A common interview bug is a custom layout that uses `place` and looks wrong in Arabic or Hebrew; the fix is `placeRelative`.

### Q9. What is `SubcomposeLayout`, and why is `BoxWithConstraints` considered expensive?

`SubcomposeLayout` lets you compose content during the measure phase. You call `subcompose(slotId) { ... }`, measure the result, and then decide what else to compose. That is what makes `LazyColumn` lazy (items are composed only when measure reaches them) and lets `Scaffold` pad its body by the measured height of the bars. `BoxWithConstraints` is a `SubcomposeLayout` that passes constraints into its content. Its costs: content composition is deferred to layout and re-run when constraints change, it blocks intrinsics, and teams use it for decisions that do not need it. My rule is: window-level adaptation reads a window size class once near the root; size-only adaptation is a custom `Layout`; `BoxWithConstraints` is for when the set of composables genuinely depends on local available space.

### Q10. How does the `Modifier.Node` API work, and why did it replace `composed {}`?

A modifier factory returns a `ModifierNodeElement`, an immutable data object stored in composition. The layout node turns each element into a long-lived `Modifier.Node` in a linked list. On recomposition the new elements are diffed by position: equal means nothing happens, same type with new values calls `update(node)`, different type replaces the node. Nodes implement capability interfaces such as `LayoutModifierNode`, `DrawModifierNode`, `PointerInputModifierNode` and `SemanticsModifierNode`, have `onAttach` and `onDetach`, a `coroutineScope` cancelled on detach, and can invalidate exactly one phase. `composed {}` by contrast runs a composable factory for every layout it is applied to, on every recomposition of that layout's caller, allocates a new chain, and (without keys) never equals its previous instance, so composables that take it as a parameter cannot skip. Compose migrated its own modifiers to nodes for these reasons, and the docs now discourage `composed`.

> [!SENIOR]
> A senior answer connects the API to measurable outcomes: fewer allocations per recomposition, no recomposition for animation driven inside the node, and precise invalidation. In a design system, I would put a Lint rule on `composed` and review custom modifiers for structural `equals` on the element, because an element without it quietly invalidates every frame.

### Q11. Write the skeleton of a custom modifier with `Modifier.Node`. What are the rules?

Three parts: a public factory `fun Modifier.x(args) = this then XElement(args)`, a `data class XElement : ModifierNodeElement<XNode>` with `create()` and `update(node)`, and the node class extending `Modifier.Node` plus the capability interfaces. The rules: the element must have structural `equals` and `hashCode`; `update` should copy new values into the node and, if you set `shouldAutoInvalidate = false`, call the precise invalidation (`invalidateDraw()`, `invalidateMeasurement()`, `invalidatePlacement()`, `invalidateSemantics()`); start coroutines in `onAttach` with the node's `coroutineScope`; reset reusable state in `onReset`, because nodes can be reused, for example in lazy lists; read composition locals with `currentValueOf` through `CompositionLocalConsumerModifierNode`; and implement `inspectableProperties` so Layout Inspector shows it. If several behaviours share state, use a `DelegatingNode` that delegates to child nodes, which is how `clickable` combines focus, indication and pointer input.

### Q12. Which phase does a state read invalidate? How do you use that for performance?

A read during composition invalidates the recompose scope that read it, which then relayouts and redraws what changed. A read inside a measure or placement block (`Modifier.layout`, `offset {}`) invalidates only layout. A read inside a draw block or a graphics layer block (`drawBehind {}`, `graphicsLayer {}`) invalidates only drawing. For a value that changes every frame (scroll offset, drag position, animation progress) I make sure it is read in the latest possible phase: `Modifier.offset { IntOffset(0, scroll.value) }` instead of `offset(y = ...)`, `graphicsLayer { alpha = progress() }` instead of `alpha(progress)`, and I pass `() -> Float` or a `State` down the tree instead of the raw value so parents do not read it. The production effect is visible in Layout Inspector: recomposition counts stay flat during scroll.

```kotlin
// Recomposes on every frame:
Box(Modifier.offset(y = with(LocalDensity.current) { scrollState.value.toDp() }))
// Re-places only:
Box(Modifier.offset { IntOffset(0, scrollState.value) })
```

### Q13. When do you use `drawBehind`, `drawWithContent`, `drawWithCache` and `graphicsLayer`?

`drawBehind` draws under the content, for backgrounds and decorations. `drawWithContent` lets you decide when `drawContent()` happens, for overlays, scrims or drawing content twice. `drawWithCache` creates expensive objects such as `Path`, `Brush` or shaders once per size or state change and reuses them in every draw, which avoids allocation in the draw loop. `graphicsLayer` moves the content to its own `RenderNode`, so alpha, scale, rotation and translation changes are cheap property updates that do not re-record the content. It is the right tool for animation, but each layer costs memory, and `compositingStrategy = Offscreen` costs an extra buffer, so I use it where there is something to animate or isolate, not everywhere.

### Q14. Compare `onSizeChanged`, `onPlaced`, `onGloballyPositioned` and `onVisibilityChanged`.

`onSizeChanged` fires when the measured size changes, which is what you want for "how big am I". `onPlaced` fires after placement with coordinates relative to the parent. `onGloballyPositioned` fires after any layout pass that changes the node's position in the window, which includes every scroll frame for content in a scrolling list, so it is easy to turn into a per-frame callback. Newer APIs are better for common needs: `onLayoutRectChanged` reports bounds relative to root, window and screen with throttling, and `onVisibilityChanged(minDurationMs, minFractionVisible)` built on it handles impressions and auto-play. `Modifier.onFirstVisible` was deprecated in Compose 1.12 in favour of `onVisibilityChanged`. In all cases, avoid writing the callback result straight into state that the same composable reads, because that creates a layout, composition, layout loop.

### Q15. What is parent data, and how does `weight` work in a `Row`?

Parent data is information a child attaches through a modifier for its parent's measure policy to read from `measurable.parentData` before measuring. `weight`, `align`, `alignBy` and `layoutId` are all parent data. `Row` measures in two steps: first all children without weight, each with at most the width still left, to learn how much space they use; then it divides the remaining width among weighted children in proportion to their weights and measures them with fixed widths (or a maximum if `fill = false`). Each child is still measured once. That is why a `weight(1f)` child inside a horizontally scrolling `Row` makes no sense: the remaining width is infinite, so there is nothing to share and the weight is ignored. Writing your own `ParentDataModifierNode` is how you give custom layouts a typed child API, such as `Modifier.span(2)` for a custom grid.

### Q16. What is lookahead layout?

`LookaheadScope` runs an additional measure and place pass that computes the target layout of its content before the real pass. Layouts inside can then animate from where they are now to where lookahead says they will be. Shared element transitions (`SharedTransitionLayout`, `sharedElement`, `sharedBounds`) and `animateBounds` rely on it to know the destination bounds of an element that moves between screens or layouts. `approachLayout` is the modifier API for writing your own approach animation from current to lookahead size and position. The cost is an extra layout pass for content inside the scope, so it is applied where transitions happen rather than at the root of the whole app.

### Q17. When would you use the new `Grid` layout instead of `LazyVerticalGrid` or `ConstraintLayout`?

`Grid` is a non-lazy two-dimensional layout for screen structure: dashboards, forms, detail pages on tablets. It shipped as experimental in Compose 1.11, got named areas in 1.12 and became stable in 1.13. You declare tracks (fixed dp, fractions, flexible `fr` units, auto, min-max), gaps and optionally named areas, then place children by area. `LazyVerticalGrid` remains the choice for long scrolling collections, because it composes only visible items. `ConstraintLayout` is for relationships that are not grid-shaped (chains, barriers, aligning one element to another's edge). In an adaptive app I like named areas because only the `config` changes between compact and expanded layouts, and the child composables, with their state, stay put.

### Q18. A screen visibly stutters during a scroll animation. How do you find and fix a layout problem?

I confirm the stutter in a release-like build (minified, with baseline profiles) because debug Compose is far slower. Layout Inspector's recomposition and skip counts, which need a debuggable build but are valid as counts, tell me whether the problem is composition: if a large composable recomposes every frame, something reads scroll or animation state in composition. A Perfetto trace with composition tracing shows whether frames are spent in composition, measure or draw. The usual layout culprits are: per-frame state read in composition (fix by moving the read into `offset {}`, `graphicsLayer {}` or `drawBehind {}`); `onGloballyPositioned` writing to state every frame; `BoxWithConstraints` or `SubcomposeLayout` re-composing on constraint changes during the animation; nested intrinsics in list items; and a `Modifier.composed` or non-data-class element invalidating each frame. I fix one cause at a time and verify with a Macrobenchmark `FrameTimingMetric` run so the improvement is measured, not felt.

> [!SENIOR]
> The senior addition is to prevent regressions: a Macrobenchmark scroll test in CI with a threshold on frame overrun percentiles, Compose compiler reports reviewed for new unstable parameters, and Lint rules for `composed {}` and for value-based `offset` and `alpha` on animated values.

### Q19. You are designing a component library. How should components expose and apply `Modifier`?

Every component that emits UI takes `modifier: Modifier = Modifier` as the first optional parameter, after required ones. It is applied once, to the outermost layout node, as the first element of the internal chain, so the caller's modifiers wrap the component: `Surface(modifier = modifier.semantics { ... }.padding(...))`. Internal modifiers go after it. Components do not set their own outer size or padding that a caller cannot override; they size from content and let the caller constrain them. Modifiers are not passed to several children, because that duplicates touch handling and semantics. This convention is what lets a caller write `Modifier.weight(1f)` or `Modifier.testTag("x")` and have it behave predictably, and the Compose Lint checks for components enforce most of it.

## Problem solving

### Problem 1: Equal-width buttons

Design wants a horizontal group of two to four buttons. All buttons must be as wide as the widest one's natural width, the group must not exceed the available width, and if the widest natural width does not fit, the buttons share the width equally. Write the layout without measuring any child twice.

#### Solution

Intrinsic queries give each child's natural width without measuring it. Then measure every child exactly once with a fixed width.

```kotlin
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.constrainHeight
import androidx.compose.ui.unit.constrainWidth
import androidx.compose.ui.unit.dp

@Composable
fun EqualWidthRow(
    modifier: Modifier = Modifier,
    spacing: Dp = 8.dp,
    content: @Composable () -> Unit,
) {
    Layout(content = content, modifier = modifier) { measurables, constraints ->
        if (measurables.isEmpty()) return@Layout layout(constraints.minWidth, constraints.minHeight) {}

        val gapPx = spacing.roundToPx()
        val totalGaps = gapPx * (measurables.size - 1)

        // 1. Natural width of each child, via intrinsics (not a measure).
        val widest = measurables.maxOf { it.maxIntrinsicWidth(constraints.maxHeight) }

        // 2. Fit: if the widest does not fit for all, share the width equally.
        val available = if (constraints.hasBoundedWidth) constraints.maxWidth - totalGaps
        else widest * measurables.size
        val itemWidth = minOf(widest, available / measurables.size).coerceAtLeast(0)

        // 3. Measure each child once with a fixed width.
        val childConstraints = Constraints.fixedWidth(itemWidth).copy(maxHeight = constraints.maxHeight)
        val placeables = measurables.map { it.measure(childConstraints) }

        val width = itemWidth * placeables.size + totalGaps
        val height = placeables.maxOf { it.height }
        layout(constraints.constrainWidth(width), constraints.constrainHeight(height)) {
            var x = 0
            placeables.forEach { p ->
                p.placeRelative(x, (height - p.height) / 2)
                x += itemWidth + gapPx
            }
        }
    }
}
```

Cost: one intrinsic walk per child plus one measure per child, linear in the number of buttons. Trade-off: if a button's intrinsic width is expensive (deep content), the intrinsic query walks it; for a few buttons that is negligible. A simpler alternative for vertical stacks is `Column(Modifier.width(IntrinsicSize.Max)) { buttons with fillMaxWidth() }`, but it cannot express the "share equally if it does not fit" rule. If the row itself will sit inside a parent that asks for intrinsics, override the intrinsic functions of its `MeasurePolicy` (for example, max intrinsic width is `widest * count + gaps`) so the answer is correct without running the whole policy.

### Problem 2: The janky progress bar

A file upload screen shows a custom progress bar. Profiling shows the whole screen recomposing about 60 times a second during upload. Here is the code:

```kotlin
@Composable
fun UploadScreen(viewModel: UploadViewModel) {
    val progress by viewModel.progress.collectAsStateWithLifecycle() // Float 0..1, updated often
    Column {
        FileHeader(viewModel.fileName)
        ProgressBar(progress = progress)
        UploadDetails(viewModel.details)
    }
}

@Composable
fun ProgressBar(progress: Float) {
    Box(Modifier.fillMaxWidth().height(8.dp).background(Color.LightGray)) {
        Box(Modifier.fillMaxWidth(progress).fillMaxHeight().background(Color.Blue))
    }
}
```

Fix it so progress changes do not recompose `UploadScreen` and ideally do not relayout either.

#### Solution

Two changes. First, stop reading the value in the screen: pass a lambda so only the progress bar observes it. Second, read it in the draw phase so a change only redraws.

```kotlin
@Composable
fun UploadScreen(viewModel: UploadViewModel) {
    val progressState = viewModel.progress.collectAsStateWithLifecycle()
    Column {
        FileHeader(viewModel.fileName)
        // The State is read inside the lambda, not here.
        ProgressBar(progress = { progressState.value })
        UploadDetails(viewModel.details)
    }
}

@Composable
fun ProgressBar(progress: () -> Float, modifier: Modifier = Modifier) {
    val track = Color.LightGray
    val bar = Color.Blue
    Box(
        modifier
            .fillMaxWidth()
            .height(8.dp)
            .drawBehind {
                // Read in the draw phase: a change invalidates drawing only.
                drawRect(track)
                drawRect(bar, size = size.copy(width = size.width * progress().coerceIn(0f, 1f)))
            },
    )
}
```

`collectAsStateWithLifecycle()` still returns a `State`, but `UploadScreen` no longer reads `.value`, so it is not subscribed. `ProgressBar` does not read it in composition either. Each progress update now costs one redraw of an 8 dp strip. In an interview, also mention throttling at the source: an upload library that reports progress per kilobyte should be sampled (for example `sample(16)` on the flow) because the screen cannot show more than one frame per vsync anyway. Material's `LinearProgressIndicator` has a lambda overload for exactly this reason.

### Problem 3: Migrate a `composed` modifier

This modifier is used on every row of a long list. Rewrite it with `Modifier.Node`.

```kotlin
fun Modifier.pulse(minAlpha: Float = 0.4f, periodMillis: Int = 800): Modifier = composed {
    val transition = rememberInfiniteTransition(label = "pulse")
    val alpha by transition.animateFloat(
        initialValue = 1f,
        targetValue = minAlpha,
        animationSpec = infiniteRepeatable(tween(periodMillis), RepeatMode.Reverse),
        label = "alpha",
    )
    this.graphicsLayer { this.alpha = alpha }
}
```

#### Solution

```kotlin
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.tween
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.GraphicsLayerScope
import androidx.compose.ui.layout.Measurable
import androidx.compose.ui.layout.MeasureResult
import androidx.compose.ui.layout.MeasureScope
import androidx.compose.ui.node.LayoutModifierNode
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.unit.Constraints
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

fun Modifier.pulse(minAlpha: Float = 0.4f, periodMillis: Int = 800): Modifier =
    this then PulseElement(minAlpha, periodMillis)

private data class PulseElement(
    val minAlpha: Float,
    val periodMillis: Int,
) : ModifierNodeElement<PulseNode>() {
    override fun create() = PulseNode(minAlpha, periodMillis)
    override fun update(node: PulseNode) = node.update(minAlpha, periodMillis)
}

private class PulseNode(
    private var minAlpha: Float,
    private var periodMillis: Int,
) : Modifier.Node(), LayoutModifierNode {

    // Changing parameters restarts the animation; nothing needs relayout.
    override val shouldAutoInvalidate: Boolean get() = false

    private val pulseAlpha = Animatable(1f)
    private var job: Job? = null

    // Read inside the layer block: each animation frame updates the layer only.
    private val layerBlock: GraphicsLayerScope.() -> Unit = { alpha = pulseAlpha.value }

    override fun onAttach() = start()

    override fun onDetach() {
        job = null // coroutineScope is cancelled on detach, which stops the animation.
    }

    fun update(minAlpha: Float, periodMillis: Int) {
        if (minAlpha == this.minAlpha && periodMillis == this.periodMillis) return
        this.minAlpha = minAlpha
        this.periodMillis = periodMillis
        if (isAttached) start()
    }

    private fun start() {
        job?.cancel()
        job = coroutineScope.launch {
            pulseAlpha.snapTo(1f)
            pulseAlpha.animateTo(
                targetValue = minAlpha,
                animationSpec = infiniteRepeatable(tween(periodMillis), RepeatMode.Reverse),
            )
        }
    }

    override fun MeasureScope.measure(
        measurable: Measurable,
        constraints: Constraints,
    ): MeasureResult {
        val placeable = measurable.measure(constraints)
        return layout(placeable.width, placeable.height) {
            placeable.placeWithLayer(0, 0, layerBlock = layerBlock)
        }
    }
}
```

What improved: the factory no longer runs composable code, so rows that use it can skip; there is no `InfiniteTransition` in composition per row; the animation runs in the node's own coroutine scope and stops automatically on detach (for example when a lazy row is disposed); and each frame updates only the layer's alpha. The layer block is the same mechanism `Modifier.graphicsLayer {}` uses internally. Trade-off: more code than the `composed` version, which is why the right place for it is a shared design system module, not every feature.

## Recap

- Layout is one pass: constraints go down, sizes go up, parents place children, and each child is measured at most once.
- `Constraints` are min and max width and height; bounded, fixed and unbounded shapes explain most "why is it this size" questions.
- A modifier chain is ordered wrappers read outside to inside; size modifiers narrow constraints and never widen them.
- Intrinsics answer "what size would you like" without measuring; lazy lists and `SubcomposeLayout` do not support them.
- `Layout` for multi-child custom layouts, `Modifier.layout` or a `LayoutModifierNode` for one element; coerce sizes and use `placeRelative`.
- `SubcomposeLayout` composes during measure; `BoxWithConstraints` is for when what you compose depends on local space, not for every responsive tweak.
- `Modifier.Node` is how Compose builds modifiers: data-class elements, long-lived nodes, precise invalidation, node coroutine scope; `composed {}` is discouraged.
- Read fast-changing state in the latest phase: `offset {}`, `graphicsLayer {}`, `drawBehind {}`, and pass lambdas instead of values.
- `onVisibilityChanged` replaces `onFirstVisible` (deprecated in 1.12) for impressions; avoid per-frame `onGloballyPositioned` writes.
- `Grid` (experimental in 1.11, stable in 1.13) is a non-lazy 2D layout with tracks, `fr` units and named areas for adaptive screen structure.
