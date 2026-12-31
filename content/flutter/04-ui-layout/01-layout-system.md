---
title: The Layout System in Practice
summary: Constraints go down, sizes go up, parent sets position. Flex, Stack, the sizing widgets, custom layouts, and why each classic layout error throws.
level: core
tags: [flutter, layout, constraints, flex, stack, renderbox]
checked: 2026-12-23
---

## Overview

Every Flutter layout question reduces to one rule: **constraints go down, sizes go up, the parent sets the position**. A parent passes a `BoxConstraints` (min and max width, min and max height) to each child. The child picks a size inside those constraints and reports it back. The parent then decides where to put the child. A child never knows its own position during layout, and it can never be bigger than its constraints allow.

Interviewers use layout because it exposes whether you understand the render tree or only the widget catalogue. "Why does this `ListView` inside a `Column` throw?" and "why does my `Container` ignore its width?" are the same question: what constraints did the child receive?

> [!NOTE]
> Code in this guide imports `package:material_ui/material_ui.dart`. Since Flutter 3.50 the in-framework `package:flutter/material.dart` is deprecated in favour of the standalone package. The widget names are unchanged.

## How it works under the hood

### Constraints, tight and loose

A `BoxConstraints` is **tight** when min equals max on an axis (the child has no choice) and **loose** when min is zero (the child can be anything up to max). It is **unbounded** on an axis when max is `double.infinity`, which happens inside scrollables and along the main axis of a `Row` or `Column` for non-flex children.

| Constraint | Example source | What the child can do |
| --- | --- | --- |
| Tight | Screen root, `SizedBox(width: 100, height: 100)`, `Expanded` main axis | Exactly that size |
| Loose | `Center`, `Align`, `Stack` with `StackFit.loose` | Any size up to max |
| Unbounded | `ListView` main axis, `Row` main axis for non-flex children | Must pick a finite size from its content |

The root of the app receives tight constraints equal to the screen. That is why a bare `Container(width: 100, color: red)` at the root fills the whole screen: the constraint is tight and the requested width is ignored. Wrap it in `Center` and the constraint becomes loose, so the width is honoured.

### Stateless and Stateful widgets

A **StatelessWidget** describes UI purely from its constructor arguments and inherited data. A **StatefulWidget** pairs an immutable widget with a mutable `State` object that lives on the `Element`, survives rebuilds and is disposed when the element leaves the tree. Layout does not care which one you use: both build a subtree of other widgets, and only `RenderObjectWidget`s create something that participates in layout. The practical rule is to keep state as low as possible so `setState` rebuilds the smallest subtree.

### Container is a composition, not a primitive

`Container` has no render object of its own. Its `build` method wraps the child in a stack of single-purpose widgets, applied from the inside out:

```mermaid
flowchart LR
  A["child"] --> B["Align: alignment"]
  B --> C["Padding: padding"]
  C --> D["ColoredBox: color"]
  D --> E["ClipPath: clipBehavior"]
  E --> F["DecoratedBox: decoration"]
  F --> G["DecoratedBox: foregroundDecoration"]
  G --> H["ConstrainedBox: width, height, constraints"]
  H --> I["Padding: margin"]
  I --> J["Transform: transform"]
```

Only the properties you set are added. Two consequences follow:

- `width` and `height` become a tightened `ConstrainedBox`. If the parent's constraints are already tight, the `ConstrainedBox` is clamped to them and your width is silently ignored.
- A `Container` with no child and no alignment tries to be as big as possible; inside unbounded constraints it becomes as small as possible. With a child and no `alignment` or size it wraps the child. Add `alignment` and it expands to fill bounded constraints, then positions the child inside.

`color` and `decoration` are mutually exclusive (the constructor asserts): with a decoration, put the colour inside it, as in `BoxDecoration(color: ...)`.

### How Flex lays out (Row, Column, Flex)

`Row` and `Column` are `Flex` with a fixed direction. `RenderFlex.performLayout` runs in two passes:

1. Lay out every **non-flex** child with an **unbounded main axis** and a cross axis that is loose (or tight if `crossAxisAlignment` is `stretch`). Sum their main-axis sizes.
2. Compute the free space: incoming max main extent minus the sum. Divide it among **flex** children (`Expanded`, `Flexible`) in proportion to their `flex` factor. `FlexFit.tight` children (`Expanded`) receive a tight main-axis constraint of their share. `FlexFit.loose` children (`Flexible`) receive a loose constraint up to their share.

Then `mainAxisSize` decides the Flex's own size: `MainAxisSize.max` takes the full incoming max, `MainAxisSize.min` shrinks to the children. `mainAxisAlignment` distributes any leftover space.

This algorithm explains nearly every Flex error:

- A non-flex child that is wider than the available space is laid out unbounded, picks its natural width, and overflows. That is the yellow and black stripe.
- Flex children need a finite free space to divide. If the Flex itself received an unbounded main axis (a `Row` inside a horizontal `ListView`, or a `Column` inside a `SingleChildScrollView`), there is nothing to divide and it throws. The one exception is `MainAxisSize.min` with only loose `Flexible` children, which then just take their own size.

`Spacer` is just `Expanded(child: SizedBox.shrink())` with a flex factor. Since Flutter 3.27, `Row`, `Column` and `Flex` take a `spacing` parameter that inserts a fixed gap between children, which replaces most `SizedBox(width: 8)` separators.

### Stack, Positioned and Align

`RenderStack` lays out **non-positioned** children first using `fit` (`StackFit.loose` by default, so children get loose constraints). The Stack sizes itself to the biggest non-positioned child, or to the incoming max if every child is positioned. **Positioned** children are then laid out with constraints derived from their `left/right/top/bottom/width/height` and placed relative to the Stack's box. Children paint in order, so the last child is on top. `clipBehavior` defaults to `Clip.hardEdge`, which is why a negatively positioned badge gets cut off until you set `Clip.none`.

`Align` (and `Center`, which is `Align` with `Alignment.center`) loosens the constraints, lets the child pick its size, then positions it. With `widthFactor`/`heightFactor` it sizes itself as a multiple of the child instead of expanding.

### The sizing toolbox

| Widget | What it does to constraints | Typical use |
| --- | --- | --- |
| `SizedBox` | Tight constraints of the given size (clamped to parent) | Fixed size, gaps |
| `ConstrainedBox` | Adds min/max, intersected with incoming | Minimum button height, max content width |
| `UnconstrainedBox` | Lays the child out with no constraints, then clips or reports overflow | Let a child pick its natural size inside a tight parent |
| `OverflowBox` | Gives the child different constraints and allows it to exceed the parent | Decorations that bleed outside their slot |
| `FittedBox` | Lays the child out unconstrained, then scales and positions it to fit | Text or icons that must shrink to fit |
| `AspectRatio` | Picks the largest size with the given ratio inside the constraints | Video players, cards |
| `FractionallySizedBox` | Tight constraints as a fraction of the incoming max | 80% width dialogs |
| `LimitedBox` | Applies a max only when the incoming max is unbounded | Children of lists that would otherwise be infinite |

### Intrinsics and their cost

`IntrinsicHeight` and `IntrinsicWidth` ask the child "how tall would you be at this width?" before the real layout. That query is a speculative layout walk of the subtree. Inside a list, every item pays it, and nested intrinsics multiply the cost, so the worst case grows with the square of the depth. Use them for small, shallow subtrees (a row of cards that should match the tallest one) and never around a long list.

### LayoutBuilder

`LayoutBuilder` defers building its child until layout, and hands you the incoming `BoxConstraints`. It rebuilds whenever those constraints change, and when its parent rebuilds it. It is the right tool for "this widget adapts to the space its parent gives it", which is different from `MediaQuery.sizeOf`, which reports the whole window.

### Custom layout without a RenderObject

`CustomSingleChildLayout` takes a `SingleChildLayoutDelegate` that decides the parent's size (`getSize`), the child's constraints (`getConstraintsForChild`) and the child's position (`getPositionForChild`). Popup menus use it to position themselves relative to an anchor.

`CustomMultiChildLayout` takes a `MultiChildLayoutDelegate`. Children are wrapped in `LayoutId` and in `performLayout(Size size)` you call `layoutChild(id, constraints)` and `positionChild(id, offset)`. Its limitation: the parent's size cannot depend on the children's sizes. When you need that, write a `RenderBox` (see the custom painting topic).

### Wrap, Table and SafeArea

`Wrap` lays children along the main axis and starts a new run when the next child does not fit, with `spacing` between children and `runSpacing` between runs. It is the answer for chips and tags.

`Table` sizes columns with `TableColumnWidth` (`FixedColumnWidth`, `FlexColumnWidth`, `FractionColumnWidth`, `IntrinsicColumnWidth`) and makes each row as tall as its tallest cell. The cells' children keep their own height by default (top aligned); `TableCellVerticalAlignment.intrinsicHeight` stretches them to the row, at the cost of an intrinsic pass. With fixed or flex columns a `Table` is cheaper than nesting `Row`s inside `IntrinsicHeight`, but it is not lazy, so it is for small tables.

`SafeArea` reads `MediaQuery.paddingOf(context)` (notches, status bar, home indicator) and adds that padding to its child, then removes it from the `MediaQuery` it passes down so nested `SafeArea`s do not pad twice.

## Code examples

### A row whose title ellipsizes instead of overflowing

```dart
class PriceRow extends StatelessWidget {
  const PriceRow({super.key, required this.title, required this.price});

  final String title;
  final String price;

  @override
  Widget build(BuildContext context) {
    return Row(
      spacing: 12, // Flutter 3.27+: fixed gap between children
      children: [
        const Icon(Icons.local_taxi),
        // Expanded gives the text a tight width equal to the free space,
        // so it can wrap or ellipsize instead of overflowing.
        Expanded(
          child: Text(
            title,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
        ),
        // Non-flex: laid out first at its natural width.
        Text(price, style: Theme.of(context).textTheme.titleMedium),
      ],
    );
  }
}
```

### Expanded vs Flexible

```dart
Row(
  children: [
    // Tight: always takes 2/3 of the free space, even if the child is small.
    Expanded(flex: 2, child: Container(color: Colors.blue, height: 40)),
    // Loose: takes up to 1/3, but this button shrinks to its own width.
    Flexible(
      child: FilledButton(onPressed: () {}, child: const Text('Go')),
    ),
  ],
)
```

### Responsive switch with LayoutBuilder

```dart
class AdaptiveDetails extends StatelessWidget {
  const AdaptiveDetails({super.key, required this.list, required this.detail});

  final Widget list;
  final Widget detail;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        // Uses the space this widget was given, not the whole window.
        if (constraints.maxWidth >= 840) {
          return Row(
            children: [
              SizedBox(width: 360, child: list),
              const VerticalDivider(width: 1),
              Expanded(child: detail),
            ],
          );
        }
        return list;
      },
    );
  }
}
```

### A tooltip positioned with CustomSingleChildLayout

```dart
class _AboveAnchorDelegate extends SingleChildLayoutDelegate {
  _AboveAnchorDelegate(this.anchor);

  // Rect of the target widget in this layout's coordinates: the global rect
  // when the layout fills the screen, as in an Overlay.
  final Rect anchor;

  @override
  BoxConstraints getConstraintsForChild(BoxConstraints constraints) =>
      // Let the bubble pick its natural size, but keep an 8 px side margin.
      constraints.loosen().deflate(const EdgeInsets.symmetric(horizontal: 8));

  @override
  Offset getPositionForChild(Size size, Size childSize) {
    // Centre horizontally over the anchor, clamp inside the screen.
    // clamp throws if max < min, which rounding alone could cause.
    final maxX = size.width - childSize.width - 8;
    final x = (anchor.center.dx - childSize.width / 2)
        .clamp(8.0, maxX < 8 ? 8.0 : maxX);
    final y = anchor.top - childSize.height - 8;
    return Offset(x, y);
  }

  @override
  bool shouldRelayout(_AboveAnchorDelegate oldDelegate) =>
      oldDelegate.anchor != anchor;
}
```

### Header and footer with CustomMultiChildLayout

```dart
enum _Slot { header, body, footer }

class _SheetLayout extends MultiChildLayoutDelegate {
  @override
  void performLayout(Size size) {
    final loose = BoxConstraints.loose(size);
    final headerSize = layoutChild(_Slot.header, loose);
    final footerSize = layoutChild(_Slot.footer, loose);

    // Body gets exactly the space left between header and footer, never less
    // than zero (negative constraints would assert).
    final bodyHeight = (size.height - headerSize.height - footerSize.height)
        .clamp(0.0, size.height);
    layoutChild(
      _Slot.body,
      BoxConstraints.tight(Size(size.width, bodyHeight)),
    );

    positionChild(_Slot.header, Offset.zero);
    positionChild(_Slot.body, Offset(0, headerSize.height));
    positionChild(_Slot.footer, Offset(0, size.height - footerSize.height));
  }

  @override
  bool shouldRelayout(_SheetLayout oldDelegate) => false;
}

// Usage
CustomMultiChildLayout(
  delegate: _SheetLayout(),
  children: [
    LayoutId(id: _Slot.header, child: const Text('Header')),
    LayoutId(id: _Slot.body, child: const Placeholder()),
    LayoutId(id: _Slot.footer, child: const Text('Footer')),
  ],
)
```

## Pitfalls and interview traps

> [!TRAP]
> "Why does my `Container(width: 100)` fill the screen?" Because its parent gave it tight constraints. A child cannot be smaller than a tight minimum, so the width is clamped away. Put `Center`, `Align` or `UnconstrainedBox` between them to loosen the constraints.

> [!TRAP]
> `ListView` inside `Column` throws "Vertical viewport was given unbounded height". The Column lays out non-flex children with an unbounded main axis, and a viewport must have a finite size to know how much to show. Wrapping the `ListView` in `Expanded` gives it the remaining height. `shrinkWrap: true` also stops the error but builds every item, which defeats lazy loading.

> [!TRAP]
> `TextField` inside `Row` throws "An InputDecorator, which is typically created by a TextField, cannot have an unbounded width". The Row gives non-flex children unbounded width and a text field wants to be as wide as possible. Wrap it in `Expanded` or `Flexible`.

> [!WARNING]
> "Incorrect use of ParentDataWidget" means `Expanded`/`Flexible` is not directly inside a Flex, or `Positioned` is not directly inside a Stack. These widgets write parent data on the child's render object, so a widget with its own render object in between (`Padding`, `SizedBox`, most `Container`s) breaks them. Your own `StatelessWidget` or `StatefulWidget` in between is fine.

> [!TRAP]
> `Expanded` inside a `Row` inside a horizontal `ListView` throws "RenderFlex children have non-zero flex but incoming width constraints are unbounded". There is no finite free space to divide. Give the Row a width (`SizedBox`) or drop the flex child.

> [!WARNING]
> Using `MediaQuery.of(context).size` subscribes the widget to every `MediaQuery` change, including keyboard insets and text scale. Use `MediaQuery.sizeOf(context)` so the widget only rebuilds when the size changes.

## Interview questions

### Q1. Explain Flutter's layout protocol in one sentence, then expand.

Constraints go down, sizes go up, and the parent sets the position. During `performLayout` a render object calls `child.layout(constraints, parentUsesSize: true)` on each child, reads `child.size`, and stores the child's offset in its `parentData`. Layout is a single pass in the common case, which is why Flutter layout is linear in the number of render objects. The cost is that a child cannot know its position or choose a size outside what it was given, and a parent that needs the child's size before choosing constraints has to use intrinsics or a dry layout.

### Q2. What are tight, loose and unbounded constraints? Give an example of each.

Tight means min equals max, so the child has one legal size: the root view, `SizedBox`, or an `Expanded` child along the main axis. Loose means min is zero, so the child picks anything up to max: `Center`, `Align`, a loose `Stack`. Unbounded means max is infinity: the main axis of a scroll view, or the main axis of a `Row`/`Column` for non-flex children. Unbounded constraints are legal, but a child that wants to be "as big as possible" (a viewport, a `TextField`, a childless `Container`) cannot satisfy them and either throws or collapses.

### Q3. Walk through how a Row lays out three children where the middle one is Expanded.

The Row first lays out the first and third children with an unbounded width and loose height, and sums their widths. It subtracts that from its own max width to get the free space. The `Expanded` child receives a tight width equal to the free space times its flex divided by the total flex. With `MainAxisSize.max` the Row takes the full width; `mainAxisAlignment` has no leftover space to distribute because the flex child consumed it. Cross-axis sizing comes from `crossAxisAlignment`: `stretch` gives tight height, anything else gives loose height, and the Row's height is the tallest child.

### Q4. Expanded vs Flexible: what is the actual difference?

Both are `Flexible` under the hood. `Expanded` is `Flexible` with `fit: FlexFit.tight`, so the child is forced to fill its share. `Flexible` defaults to `FlexFit.loose`, so the child may be smaller than its share and the unused space goes back to `mainAxisAlignment`, not to siblings. Use `Expanded` for "fill the rest" and `Flexible` for "you may shrink if needed, but do not grow", for example a label that should ellipsize only when space runs out.

### Q5. Explain why this throws and how you fix it.

```dart
Column(
  children: [
    const Text('Rides'),
    ListView.builder(
      itemCount: rides.length,
      itemBuilder: (_, i) => RideTile(ride: rides[i]),
    ),
  ],
)
```

The `ListView` is a non-flex child of a `Column`, so it is laid out with an unbounded height. A viewport needs a finite main-axis extent to know how many items to build, so `RenderViewport` asserts "Vertical viewport was given unbounded height". The fix is `Expanded(child: ListView.builder(...))`, which gives the list the remaining height as a tight constraint. `shrinkWrap: true` silences the error but makes the viewport lay out every child to measure itself, which removes laziness. For a header above a list, a better design is a single `CustomScrollView` with the header as a `SliverToBoxAdapter`.

### Q6. What does Container actually build?

It builds a chain of single-purpose widgets for the properties you set: `Align` for alignment, `Padding` for padding, `ColoredBox` for color, `ClipPath` for clipping, `DecoratedBox` for decoration and foreground decoration, `ConstrainedBox` for width, height and constraints, `Padding` again for margin, and `Transform` for transform. Knowing this explains its behaviour: width is a constraint, so it is clamped by tight parents; an empty `Container` expands. In performance-sensitive code, reaching for `ColoredBox`, `Padding` or `SizedBox` directly is clearer and builds fewer elements, and the `use_colored_box` and `sized_box_for_whitespace` lints push you that way.

### Q7. How do Stack and Positioned decide sizes?

Non-positioned children are laid out first with constraints from `fit`: loose by default, tight to the max with `StackFit.expand`. The Stack takes the size of its largest non-positioned child, clamped to its constraints. Positioned children are then laid out: if both `left` and `right` (or `width`) are set, the width is tight; otherwise it is unbounded, so a long `Text` with only `left` set does not wrap at the Stack's edge. Height works the same way. They do not affect the Stack's size, which is why a Stack with only positioned children takes the incoming max size, and why a badge offset outside the box is clipped unless `clipBehavior: Clip.none`.

### Q8. When would you use UnconstrainedBox, OverflowBox, FittedBox or FractionallySizedBox?

`UnconstrainedBox` when a tight parent would stretch a child that should keep its natural size, for example a button inside a tight cell. It reports overflow in debug if the child is too big. `OverflowBox` when a child must intentionally be larger than its slot, such as a glow that extends outside a button. `FittedBox` when content should scale down to fit, for example a large price that must shrink on narrow devices; note that it scales, so text becomes smaller rather than wrapping. `FractionallySizedBox` when a child should take a fraction of the available space, for example a dialog that is 90% of the width.

### Q9. Why are IntrinsicHeight and IntrinsicWidth expensive?

They call `getMaxIntrinsicHeight` (or width) on the child before laying it out, which walks the subtree computing a hypothetical size. That is a second, speculative layout pass. Intrinsic values are cached per layout, but a subtree that changes still pays twice, and nested intrinsic widgets compound because each level asks its child again for each query. In a list of a hundred cards each wrapped in `IntrinsicHeight`, you pay the extra pass per card every frame they relayout. Prefer `crossAxisAlignment: stretch` with a fixed-height parent, or a custom render object that measures each child once.

### Q10. LayoutBuilder vs MediaQuery.sizeOf: when do you use each?

`MediaQuery.sizeOf` reports the size of the window (the Flutter view). `LayoutBuilder` reports the constraints from the parent. A component in a side panel of a tablet layout should adapt to its panel width, not to the window, so it uses `LayoutBuilder`. Page-level decisions such as switching between a navigation bar and a navigation rail are window decisions and use `MediaQuery.sizeOf`. Also, `LayoutBuilder` builds during layout, so it cannot answer intrinsic or dry layout queries (inside `IntrinsicHeight` it throws in debug), and it rebuilds on every constraint change, so keep the builder cheap.

### Q11. When is CustomMultiChildLayout not enough, and what do you use instead?

`MultiChildLayoutDelegate.getSize` receives only the incoming constraints, so the parent's size cannot depend on the children. A chat bubble that sizes to its text and places the timestamp on the last line when it fits, or a flow layout whose height is the sum of its rows, needs the children's sizes first. That requires a custom `RenderBox` with `ContainerRenderObjectMixin`, where `performLayout` lays out children, computes its own `size` from them, and sets offsets in parent data. It also lets you implement intrinsics and dry layout correctly.

### Q12. What does SafeArea do, and why does a nested SafeArea not double the padding?

`SafeArea` reads the view padding from `MediaQuery` (status bar, notch, home indicator, rounded corners) and wraps its child in `Padding`. It then passes down a new `MediaQuery` with that padding removed, so a descendant `SafeArea` sees zero padding on those edges. `Scaffold` does something similar for app bars. Use `minimum` to guarantee a gutter even on devices without insets, and disable edges (`bottom: false`) when a bottom bar already handles the home indicator.

### Q13. A designer wants a row of three cards that all match the height of the tallest one, inside a long scrolling list. How do you build it?

The naive answer is `IntrinsicHeight(child: Row(crossAxisAlignment: stretch))`. It works and is acceptable if the row is a small, rarely relaid-out part of the screen. Inside a long list that rebuilds often, I would first ask whether the design can use a fixed or minimum height, which makes it free. A `Table` is not a shortcut: its cells keep their own height unless you use `TableCellVerticalAlignment.intrinsicHeight`, which runs an intrinsic pass too. For a component used everywhere, a small custom `RenderBox` that measures each card with `getDryLayout`, takes the max, and lays each card out once with that tight height is an option, as long as the cards support dry layout, and I would profile before choosing it.

> [!SENIOR]
> On a large team the main layout problem is not knowledge but drift: every screen solves spacing and responsive breakpoints differently. Senior answers mention shared layout primitives (a `Gap` or the `spacing` parameter, a `ResponsiveScaffold`, a `MaxWidth` content wrapper), a lint set that bans `MediaQuery.of(context).size`, and golden tests at two or three widths so layout regressions show up in review instead of in production.

### Q14. A RenderFlex overflowed by 37 pixels in production on small Android devices with large font settings. How do you diagnose and fix it systematically?

First reproduce: run on a small emulator with the system font scale raised, or wrap the tree in a `MediaQuery` with a larger `textScaler` in a widget test. The overflow message names the Flex and its constraints, and the Flutter inspector shows which child is too wide. The fix depends on intent: text that may shrink gets `Expanded` plus `maxLines` and ellipsis; content that may wrap goes into a `Wrap` or switches from `Row` to `Column` below a breakpoint with `LayoutBuilder`; a whole form that may not fit goes inside a scroll view. Then prevent regressions with golden or widget tests at large text scale and a small surface size, because the striped warning is debug-only: in release the content silently runs off the screen edge or paints over its neighbours (a Flex does not clip by default).

## Problem solving

### Problem 1: Explain and fix three layout errors

For each snippet, say what throws and give the fix.

```dart
// A
Row(children: [const Text('Name'), TextField()])

// B
SingleChildScrollView(child: Column(children: [Expanded(child: RideMap())]))

// C
Stack(children: [Padding(padding: const EdgeInsets.all(8), child: Positioned(top: 0, child: Badge()))])
```

#### Solution

A: the `TextField` is a non-flex child of a `Row`, so it gets an unbounded width, and an `InputDecorator` cannot be infinitely wide. Fix with `Expanded(child: TextField())`.

B: the scroll view gives the `Column` an unbounded height, so the Column cannot compute free space for `Expanded` and throws "RenderFlex children have non-zero flex but incoming height constraints are unbounded". Either remove the scroll view and let the Column take the screen height, or give the map a fixed height with `SizedBox`. If the content must scroll but fill the screen when short, use a `CustomScrollView` with `SliverFillRemaining(hasScrollBody: false)`.

C: `Positioned` writes `StackParentData`, so no other render object widget may sit between it and the `Stack`. With `Padding` in between, Flutter reports "Incorrect use of ParentDataWidget". Move `Positioned` outside: `Positioned(top: 0, child: Padding(..., child: Badge()))`.

### Problem 2: A content width cap for tablets and web

Build a widget that centres its child and caps its width at 720 logical pixels, but lets it fill narrower screens.

#### Solution

```dart
class MaxWidth extends StatelessWidget {
  const MaxWidth({super.key, this.maxWidth = 720, required this.child});

  final double maxWidth;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Align(
      alignment: Alignment.topCenter, // loosens the incoming constraints
      child: ConstrainedBox(
        // Intersected with the loose constraints from Align:
        // narrow screens keep their width, wide screens are capped.
        constraints: BoxConstraints(maxWidth: maxWidth),
        child: child,
      ),
    );
  }
}
```

`Align` is needed because if the parent passes tight constraints, `ConstrainedBox` alone would be clamped back to the full width.

## Recap

- Constraints go down, sizes go up, the parent sets the position. A child cannot leave its constraints.
- Tight constraints override requested sizes; loosen them with `Center`, `Align` or `UnconstrainedBox`.
- Flex lays out non-flex children unbounded first, then shares free space among `Expanded` (tight) and `Flexible` (loose) by flex factor.
- Unbounded main axis plus flex children or a viewport is the root of most layout exceptions.
- `Container` is a composition of `Align`, `Padding`, `ColoredBox`, `DecoratedBox`, `ConstrainedBox` and `Transform`.
- `Positioned` and `Expanded` write parent data, so no other render object widget may sit between them and their `Stack` or Flex.
- Intrinsics cost a speculative layout pass and compound when nested; avoid them in lists.
- `LayoutBuilder` adapts to the parent; `MediaQuery.sizeOf` adapts to the window.
- `CustomMultiChildLayout` cannot size itself from its children; a custom `RenderBox` can.
- Use `spacing` on Row/Column (3.27+) and `Wrap` for flowing chips.
