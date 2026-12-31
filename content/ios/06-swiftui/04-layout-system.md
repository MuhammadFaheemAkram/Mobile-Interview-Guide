---
title: The SwiftUI Layout System
summary: The propose, choose, place negotiation, flexible and fixed views, frames, alignment, stacks and grids, geometry APIs, the Layout protocol with a full flow layout, and custom containers.
level: advanced
tags: [swiftui, layout, layout-protocol, geometry, alignment, stacks, containers]
checked: 2026-12-23
---

## Overview

SwiftUI layout looks like magic until you learn its one rule: **the parent proposes a size, the child chooses its own size, and the parent places the child**. There are no constraints to solve, no intrinsic content size to compress, no priorities that fight. Every container, every modifier and every custom layout follows the same three steps.

Senior interviews use layout to see whether you understand SwiftUI or only copy modifiers. Typical questions: why does `.frame(width: 100)` not make a text 100 points wide, why does a `GeometryReader` break my layout, what does `fixedSize` do, how would you build a tag cloud, how do you align a label with the first line of a multi-line text, and when do you reach for the `Layout` protocol. This topic goes through the negotiation, the tools built on top of it, and a full custom `FlowLayout`.

## How it works under the hood

### The three-step negotiation

```mermaid
sequenceDiagram
  participant P as Parent
  participant C as Child
  P->>C: 1. Propose a size: width W, height H, either can be nil
  C->>C: 2. Choose its size using the proposal and its content
  C-->>P: Return chosen size
  P->>C: 3. Place the child at a position in parent coordinates
```

1. **Propose.** The parent offers a `ProposedViewSize`, whose `width` and `height` are each an optional `CGFloat`.
2. **Choose.** The child decides its size. It may honour the proposal, ignore it, or use it as a limit. A child can never be resized by its parent afterwards; its decision is final.
3. **Place.** The parent positions the child within its own bounds, usually using alignment.

Layout starts at the root, which proposes the window or scene size minus safe area, and recurses down. Sizes bubble back up. A container can ask a child for its size several times with different proposals before deciding (stacks do this to measure flexibility), so `sizeThatFits` must be pure and cheap.

### `ProposedViewSize`

| Proposal | Meaning | Typical use |
| --- | --- | --- |
| `.init(width: 200, height: 100)` | "You have this much space" | Normal case |
| `.unspecified` (nil, nil) | "Use your ideal size" | `fixedSize`, scroll view content along its axis |
| `.zero` | "What is your minimum?" | Stacks measuring flexibility |
| `.infinity` | "What is your maximum?" | Stacks measuring flexibility |

`nil` along an axis means "ideal": the child returns the size it would like with no constraint. A `Text` returns its single-line width; a `Color` returns a default of 10 points.

### How common views choose

| View | Behaviour |
| --- | --- |
| `Text` | Fits within the proposed width by wrapping and then truncating; height follows. Never wider than its ideal width |
| `Image` (not resizable) | Fixed: its size in points (pixels divided by scale), ignores the proposal |
| `Image().resizable()` | Takes the whole proposal (aspect ratio modifiers adjust) |
| `Color`, `Rectangle`, shapes | Take the whole proposal; ideal size is small |
| `Spacer` | Takes all space along the stack axis, minimum length configurable |
| `GeometryReader` | Takes the whole proposal; places its content at the top-leading corner |
| `ScrollView` | Takes the proposal; proposes `nil` (ideal) to content along the scroll axis |

Views that take whatever they are offered are **flexible**. Views that return the same size regardless are **fixed**. Most views are in between: flexible within a range.

### Modifiers are layout layers

Each modifier wraps the view in a new layout node that takes part in the same negotiation. Order therefore matters: `.padding().background(.blue)` paints behind the padding, `.background(.blue).padding()` does not.

- `.padding(16)` proposes the incoming size minus 32 per axis to its child, then reports the child's size plus 32.
- `.frame(width: 100, height: 50)` creates a **container** of exactly that size. It proposes 100 by 50 to the child, the child chooses whatever it likes (a text may be 40 wide), and the frame places it using its alignment (centre by default). The frame, not the child, is 100 wide.
- `.frame(minWidth:idealWidth:maxWidth:...)` creates a flexible frame that clamps the proposal before passing it down and clamps the child's answer before reporting it. `.frame(maxWidth: .infinity)` is the idiom for "take all the width offered".
- `.fixedSize()` proposes `nil` along both axes (or the chosen axis), so the child uses its ideal size, and reports that size up even if the parent offered less. Text then neither wraps nor truncates; it may overflow its parent.
- `.layoutPriority(1)` raises a child's priority inside its stack so it is offered space before siblings with lower priority.
- `.offset(x:y:)` moves the drawing but not the layout slot. `.position(x:y:)` places the view's centre in its parent's coordinate space and makes the modifier itself take all proposed space.

### How `HStack` divides space

An `HStack` with a proposed width `W`:

1. Subtracts spacing between children.
2. Measures each child's flexibility by asking for its minimum and maximum widths.
3. Groups children by `layoutPriority`, highest first, after reserving the minimum widths of the lower-priority children.
4. Within a priority group, sorts children from **least flexible to most flexible** and offers each one an equal share of the remaining width. A fixed child takes what it needs; the leftover goes back into the pool for the more flexible ones.
5. Height: proposes the stack's height to each child, then sizes itself to the tallest child and aligns the others with its vertical alignment.

That is why two `Text`s in an `HStack` with too little space truncate roughly equally, and why `.layoutPriority(1)` on one of them makes the other truncate first.

### Alignment and alignment guides

Stacks align children by **alignment guides**: named positions inside each child's `ViewDimensions`. `VStack(alignment: .leading)` asks each child for its `.leading` guide and lines them up. Text provides `.firstTextBaseline` and `.lastTextBaseline`. You can override a guide for one child with `.alignmentGuide(.leading) { d in d[.leading] - 20 }`, or define a **custom alignment** to align views in different branches of the hierarchy, a classic example being aligning a label column across separate rows.

`ZStack` and `frame` use a two-dimensional `Alignment` built from a horizontal and a vertical alignment.

### Stacks, lazy stacks and grids

| Container | Creates children | Measures | Best for |
| --- | --- | --- | --- |
| `HStack` / `VStack` | All at once | All children, every layout | Small, fixed sets of views |
| `LazyHStack` / `LazyVStack` | On demand as they scroll into view | Only visible children; estimates the rest | Long, scrolling lists of custom rows |
| `Grid` (iOS 16) | All at once | All cells; columns size to the widest cell | Small, aligned tables and forms |
| `LazyVGrid` / `LazyHGrid` | On demand | Visible cells, column definitions fixed ahead | Large photo grids, catalogues |
| `List` | On demand, backed by platform collection views | Visible rows, with cell reuse | Standard lists, selection, swipe actions, edit mode |

Lazy containers trade layout accuracy for speed: off-screen rows are not measured, so total content size and scroll indicators are estimates that refine as you scroll. They must sit inside a `ScrollView` to be useful.

`Grid` measures every cell to align columns, so it is not suitable for hundreds of rows. `LazyVGrid` uses `GridItem` definitions (`.fixed`, `.flexible`, `.adaptive(minimum:)`) so it can lay out a row without seeing the rest.

### `GeometryReader` and its costs

`GeometryReader` gives its content a `GeometryProxy` with the proposed size, safe area insets and frames in named coordinate spaces. Its costs:

- It is **greedy**: it takes the full proposal, which changes the layout of whatever you wrap. Putting one in a `VStack` often makes it expand unexpectedly.
- It places content at the top-leading corner, not the centre.
- Writing geometry into `@State` from inside it causes another layout pass; if the stored value changes the layout, you get loops or flicker.
- It invalidates its content on every geometry change, including during scrolling.

The safe way to **measure** a view without changing its layout is to put the reader in a `background` or `overlay`, which is proposed the view's own size.

### `onGeometryChange` (iOS 18 SDK, back-deployed to iOS 16)

```swift
.onGeometryChange(for: CGFloat.self) { proxy in
    proxy.size.height
} action: { newHeight in
    contentHeight = newHeight
}
```

The first closure transforms geometry into an `Equatable` value; the action runs only when that value changes. It does not affect layout, it is cheaper than a reader plus a preference, and the transform lets you pick exactly the value you care about (a height rounded to whole points, a Boolean "is wider than 600"). For scroll-specific geometry, iOS 18 adds `onScrollGeometryChange` and `onScrollVisibilityChange`.

### The `Layout` protocol (iOS 16)

`Layout` lets you write a container that takes part in the negotiation directly. You implement two methods:

- `sizeThatFits(proposal:subviews:cache:)`: given the parent's proposal, return the container's size. You may query each subview with `subview.sizeThatFits(_:)` using any proposals you like.
- `placeSubviews(in:proposal:subviews:cache:)`: place every subview with `subview.place(at:anchor:proposal:)` inside `bounds`. Bounds may not start at zero, so always offset from `bounds.minX` and `bounds.minY`.

Optional parts: a `Cache` type with `makeCache` and `updateCache` to avoid repeated measurement, `explicitAlignment` to provide alignment guides, `spacing` for system spacing, and `LayoutValueKey` to let children pass per-view parameters (`.layoutValue(key:value:)`). Layouts are values, so switching between two layouts with `AnyLayout` animates the change while keeping identity and state.

### `ViewThatFits`

`ViewThatFits` takes several candidate views and shows the **first one whose ideal size fits** the proposal along the chosen axes, or the last one if none fits. It is the declarative answer to "show the full label if there is room, otherwise the short one", and it adapts to Dynamic Type automatically. It measures candidates with `fixedSize` semantics, so text in candidates does not wrap to fit; it either fits at its ideal size or the next candidate is tried.

### `containerRelativeFrame` (iOS 17)

`.containerRelativeFrame(.horizontal, count: 3, span: 2, spacing: 12)` sizes a view relative to its nearest container (a scroll view, a navigation stack, the window). It replaces many `GeometryReader` hacks such as "each card is 80 percent of the screen width" in a horizontal pager, and works with `scrollTargetBehavior(.paging)` or `.viewAligned`.

### Safe area

The root proposes the scene size minus the safe area. Content stays inside it unless you opt out:

- `.ignoresSafeArea()` lets a view extend under bars, the home indicator or the keyboard (`.ignoresSafeArea(.keyboard)` stops the keyboard from pushing content up).
- `.background(.red)` with a `ShapeStyle` already extends into the safe area by default; a `.background { Color.red }` view does not.
- `.safeAreaInset(edge: .bottom) { BottomBar() }` places a view on an edge **and** shrinks the safe area for the content, so a `ScrollView` can scroll its last rows above the bar.
- `.safeAreaPadding(_:)` (iOS 17) adds padding to the safe area itself, which scroll views respect for their content insets.

### Custom containers with `ForEach(subviews:)` (iOS 18)

Before iOS 18, a container view that took a `@ViewBuilder` closure could only place the content as a whole. iOS 18 lets you resolve the content into individual **subviews**:

- `ForEach(subviews: content) { subview in ... }` iterates each resolved subview, including those produced by a `ForEach` inside the content.
- `Group(subviews: content) { subviews in ... }` gives you the whole collection, so you can count, slice or treat the first one specially.
- `ForEach(sections: content)` gives you sections with their headers and footers.
- `ContainerValues` with `@Entry` let callers attach per-subview values (`.containerValue(\.isPinned, true)`), which the container reads from `subview.containerValues`.

This is how you build components that feel native, such as a card stack or a custom picker, with the same `@ViewBuilder` call site as `List` or `VStack`.

## Code examples

### A complete `FlowLayout`

```swift
import SwiftUI

/// Places subviews left to right and wraps to a new row when the width runs out.
struct FlowLayout: Layout {
    var horizontalSpacing: CGFloat = 8
    var verticalSpacing: CGFloat = 8

    struct Cache {
        var sizes: [CGSize] = []
    }

    func makeCache(subviews: Subviews) -> Cache {
        Cache(sizes: subviews.map { $0.sizeThatFits(.unspecified) })
    }

    func updateCache(_ cache: inout Cache, subviews: Subviews) {
        cache.sizes = subviews.map { $0.sizeThatFits(.unspecified) }
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) -> CGSize {
        let maxWidth = proposal.width ?? .infinity       // nil: lay out on one line
        let rows = makeRows(maxWidth: maxWidth, sizes: cache.sizes)
        let width = rows.map(\.width).max() ?? 0
        let height = rows.map(\.height).reduce(0, +)
            + verticalSpacing * CGFloat(max(rows.count - 1, 0))
        return CGSize(width: width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize,
                       subviews: Subviews, cache: inout Cache) {
        let rows = makeRows(maxWidth: bounds.width, sizes: cache.sizes)
        var y = bounds.minY                              // bounds may not start at zero
        for row in rows {
            var x = bounds.minX
            for index in row.indices {
                let size = cache.sizes[index]
                subviews[index].place(
                    at: CGPoint(x: x, y: y + (row.height - size.height) / 2), // centre in row
                    anchor: .topLeading,
                    proposal: ProposedViewSize(width: size.width, height: size.height)
                )
                x += size.width + horizontalSpacing
            }
            y += row.height + verticalSpacing
        }
    }

    private struct Row {
        var indices: [Int] = []
        var width: CGFloat = 0
        var height: CGFloat = 0
    }

    private func makeRows(maxWidth: CGFloat, sizes: [CGSize]) -> [Row] {
        var rows: [Row] = []
        var current = Row()
        for (index, size) in sizes.enumerated() {
            let needed = current.indices.isEmpty ? size.width
                                                 : current.width + horizontalSpacing + size.width
            if needed > maxWidth, !current.indices.isEmpty {
                rows.append(current)                     // wrap
                current = Row()
            }
            current.width = current.indices.isEmpty ? size.width
                                                    : current.width + horizontalSpacing + size.width
            current.height = max(current.height, size.height)
            current.indices.append(index)
        }
        if !current.indices.isEmpty { rows.append(current) }
        return rows
    }
}

struct TagCloud: View {
    let tags: [String]
    var body: some View {
        FlowLayout(horizontalSpacing: 6, verticalSpacing: 6) {
            ForEach(tags, id: \.self) { tag in
                Text(tag)
                    .padding(.horizontal, 10).padding(.vertical, 4)
                    .background(.tint.opacity(0.15), in: .capsule)
            }
        }
    }
}
```

Notes for the interview: the cache measures each subview once per content change, not once per layout pass; both methods share `makeRows` so measurement and placement agree; a `nil` width proposal (ideal size) yields a single row, which is what `fixedSize` and `ViewThatFits` expect. A tag wider than the container gets a row to itself; for production, clamp it by proposing `min(size.width, bounds.width)` and measuring its height with that width so long tags wrap instead of overflowing.

### Measuring without disturbing layout

```swift
struct ExpandableText: View {
    let text: String
    @State private var isExpanded = false
    @State private var isTruncated = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(text)
                .lineLimit(isExpanded ? nil : 3)
                .background {
                    // Measure the full height invisibly and compare with the limited one.
                    Text(text)
                        .fixedSize(horizontal: false, vertical: true)
                        .hidden()
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { full in
                            isTruncated = full > 3 * 22 // approximate line height in this sketch
                        }
                }
            if isTruncated {
                Button(isExpanded ? "Less" : "More") { isExpanded.toggle() }
            }
        }
    }
}
```

The background is proposed the visible text's size, so the hidden copy never changes the layout of the real one. In production, measure the limited text too and compare the two heights instead of using a constant.

### A custom alignment across rows

```swift
extension HorizontalAlignment {
    private enum ValueColumn: AlignmentID {
        static func defaultValue(in d: ViewDimensions) -> CGFloat { d[.leading] }
    }
    static let valueColumn = HorizontalAlignment(ValueColumn.self)
}

struct ReceiptView: View {
    var body: some View {
        VStack(alignment: .valueColumn, spacing: 8) {
            HStack {
                Text("Subtotal")
                Text("€42.00").alignmentGuide(.valueColumn) { $0[.leading] }
            }
            HStack {
                Text("Delivery fee")
                Text("€3.50").alignmentGuide(.valueColumn) { $0[.leading] }
            }
        }
    }
}
```

The `VStack` aligns the rows by the custom guide, and each row exposes the guide at the leading edge of its value, so values line up even though labels differ in width.

### `ViewThatFits` for adaptive controls

```swift
struct CheckoutButtons: View {
    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack { payButton; laterButton }       // preferred
            VStack { payButton; laterButton }       // fallback for narrow widths or large type
        }
    }

    private var payButton: some View {
        Button("Pay now with saved card") {}.buttonStyle(.borderedProminent)
    }
    private var laterButton: some View {
        Button("Pay on delivery") {}.buttonStyle(.bordered)
    }
}
```

### A custom container with `ForEach(subviews:)` and container values

```swift
extension ContainerValues {
    @Entry var isFeatured: Bool = false
}

struct CardStack<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        VStack(spacing: 12) {
            Group(subviews: content) { subviews in
                ForEach(subviews) { subview in
                    subview
                        .padding()
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(subview.containerValues.isFeatured ? AnyShapeStyle(.tint.opacity(0.2))
                                                                       : AnyShapeStyle(.thinMaterial),
                                    in: .rect(cornerRadius: 12))
                }
                if subviews.isEmpty { ContentUnavailableView("No cards", systemImage: "rectangle.stack") }
            }
        }
    }
}

// Call site reads like a built-in container:
// CardStack {
//     Text("Welcome back").containerValue(\.isFeatured, true)
//     ForEach(orders) { OrderSummary(order: $0) }
// }
```

## Pitfalls and interview traps

> [!TRAP]
> "`.frame(width: 100)` makes the text 100 points wide." It creates a 100-point-wide container and proposes 100 to the text. The text chooses its own width (maybe 40) and is centred inside the frame. Backgrounds applied before the frame hug the text; after the frame they fill 100 points.

> [!TRAP]
> "A parent can force a child to a size." It cannot. It can only propose. `Image` without `.resizable()` ignores every proposal; `fixedSize` makes a child ignore the proposal on purpose.

> [!WARNING]
> Wrapping content in `GeometryReader` to read its width changes the layout: the reader is greedy and top-leading aligned. Measure in a `background` or use `onGeometryChange`.

> [!TRAP]
> "`offset` moves the view." It moves the drawing only. Siblings still lay out around the original position, and hit testing follows the drawing, which surprises people with overlapping buttons.

> [!WARNING]
> In `placeSubviews`, `bounds.origin` is often not zero (inside padding or a parent with a non-zero origin). Placing at `CGPoint(x: 0, y: 0)` instead of `bounds.minX`, `bounds.minY` puts subviews in the wrong place.

> [!TRAP]
> "`Grid` is the lazy version of a stack." `Grid` is eager and measures every cell; `LazyVGrid` is the lazy one. Putting a thousand rows in `Grid` is a performance bug.

> [!WARNING]
> Nesting a vertical `ScrollView` inside another vertical `ScrollView`, or putting a `List` inside a `ScrollView`, gives the inner one an unspecified height proposal. It either collapses or tries to lay out everything.

## Interview questions

### Q1. Describe the SwiftUI layout process.

It is a three-step negotiation applied recursively from the root. The parent proposes a size to the child, as a `ProposedViewSize` whose width and height may be `nil` for "use your ideal size". The child chooses its own size, using the proposal as input; the parent cannot override that choice. The parent then places the child at a position within its own bounds, usually based on alignment. Modifiers like `padding` and `frame` are layout nodes in the same chain, which is why their order matters. Compared with Auto Layout, there is no global constraint solver: each node makes local decisions, which makes layout predictable and fast once you know how each view responds to proposals.

### Q2. What does `.frame(width: 200, height: 100)` actually do to a `Text("Hi")`?

It wraps the text in a fixed-size frame container. The frame proposes 200 by 100 to the text. The text, being short, chooses its natural size, perhaps 18 by 20. The frame reports 200 by 100 to its parent and places the text in its centre because the default alignment is `.center`. Anything applied after the frame, like `.background(.yellow)`, covers 200 by 100; anything before it covers only the text. To make the text's own background fill the frame, apply `.frame(maxWidth: .infinity, maxHeight: .infinity)` before the background, or put the background after the frame.

### Q3. What is the difference between `frame`, `fixedSize` and `layoutPriority`?

`frame` creates a container that changes the proposal passed to the child and the size reported to the parent: a fixed frame overrides both, a flexible frame clamps them with min and max. `fixedSize` makes the child ignore the proposal and use its ideal size along one or both axes, then report that size even if it overflows the parent; it is how you stop a text from truncating or make it wrap vertically while respecting width (`fixedSize(horizontal: false, vertical: true)`). `layoutPriority` does not change sizes directly; it changes the order in which a stack offers space, so a higher-priority child is offered space before its siblings and keeps its full width while others truncate.

### Q4. How does an `HStack` decide how much width each child gets?

It subtracts spacing from the proposed width, then measures each child's flexibility by asking for its minimum and maximum sizes. It processes children in groups by `layoutPriority`, highest first. Within a group, it orders them from least flexible to most flexible and offers each an equal share of the remaining space. A fixed child, such as an icon, takes only what it needs, and the unused part returns to the pool for the more flexible children that come later. Vertically, it proposes its own height to each child, sizes itself to the tallest, and aligns the others using its vertical alignment.

### Q5. Why is `GeometryReader` considered a code smell, and what are the alternatives?

It is not always wrong, but it is overused. It takes all the space it is offered, so wrapping a view in it changes that view's layout. It places content at the top-leading corner. Storing its values in state triggers extra layout passes and can loop. And it re-evaluates on every geometry change, including scrolling. Alternatives: for sizing relative to a container, `containerRelativeFrame` (iOS 17); for adaptive layouts, `ViewThatFits` or size classes; for measuring, `onGeometryChange` (back-deployed to iOS 16), or a reader inside a `background` with a preference; for scroll offsets, `onScrollGeometryChange` (iOS 18); for custom arrangements, the `Layout` protocol, which receives proposals directly without the greedy behaviour.

### Q6. When would you implement the `Layout` protocol instead of composing stacks?

When the arrangement depends on the sizes of the children in a way stacks cannot express: wrapping tags (flow layout), radial menus, masonry or waterfall grids, equal-width buttons that size to the widest label, or a layout that switches structure based on available space while keeping identity. `Layout` lets me measure children with any proposals and place them exactly, without `GeometryReader` or preference loops, and the result composes like a built-in container. I avoid it when stacks, grids and alignment guides can express the design, because a custom layout is more code to test, and lazy containers cannot be built with `Layout` since it always receives all subviews.

### Q7. Walk through a `FlowLayout` implementation.

In `sizeThatFits`, I read the proposed width (treating `nil` as infinite, which yields one row), measure each subview at its ideal size, and break them into rows: add subviews to the current row until the next one would exceed the width, then start a new row. Each row's height is its tallest subview. The container's size is the widest row by the sum of row heights plus vertical spacing. In `placeSubviews` I compute the same rows for `bounds.width`, walk them, and place each subview at its running x and y offset from `bounds.minX` and `bounds.minY`, proposing its measured size. I cache measured sizes in `makeCache` and `updateCache`, and I share the row algorithm between both methods so measurement and placement always agree.

### Q8. Explain alignment guides and when you would create a custom alignment.

Every view exposes alignment guides: named positions within its dimensions, such as `.leading`, `.center`, `.firstTextBaseline`. Containers align children by matching a guide. You can override a guide for one view with `.alignmentGuide(_:computeValue:)`, for example to shift an icon so text lines up with other rows. A custom alignment, defined with an `AlignmentID` type, lets views in **different** subtrees align to each other, which a single stack's built-in alignments cannot do: the classic cases are aligning values in a receipt or form across rows whose labels differ in width, or aligning a marker with a specific line of text. Alignment guides affect placement only, never sizes.

### Q9. What is the difference between `VStack`, `LazyVStack` and `List` for a long list?

`VStack` creates and lays out every child immediately; with thousands of rows inside a `ScrollView` that means slow initial rendering and high memory. `LazyVStack` creates rows only as they approach the viewport and measures only visible ones, estimating the rest; it gives full styling control but no cell reuse in the UIKit sense, no built-in swipe actions before iOS 27, and scroll position estimates can jump with variable heights. `List` is backed by the platform's collection views with cell reuse, offers selection, swipe actions, edit mode and sections, and handles very large data well, but is harder to style. For huge, uniform data I prefer `List`; for custom, moderately long feeds `LazyVStack`.

### Q10. How does `ViewThatFits` decide which view to show?

It asks each candidate, in order, for its ideal size along the constrained axes and shows the first one that fits within the proposal; if none fits, it shows the last. Text candidates are measured unwrapped, so a long label does not "fit" by wrapping; it fits only if its ideal width fits. That makes it well suited to "full layout, compact layout, minimal layout" progressions such as a horizontal button row that becomes vertical with large Dynamic Type. Each candidate is a separate structural position, so switching between them is an identity change: state inside the candidates is not shared. If you need to keep state while switching arrangement, use `AnyLayout` with `HStackLayout` and `VStackLayout` instead.

### Q11. How do you handle the safe area and the keyboard in SwiftUI?

By default, content is laid out inside the safe area, which includes the keyboard when it is visible, so a form moves up automatically. `.ignoresSafeArea()` lets backgrounds extend under bars; `.ignoresSafeArea(.keyboard)` prevents keyboard avoidance for a specific view, useful for a background or a full-screen canvas. `.safeAreaInset(edge:)` adds a bar and shrinks the safe area for content so scroll views inset correctly, which is the right way to build a custom bottom bar or sticky footer. `.safeAreaPadding` (iOS 17) adds extra inset that scroll views respect. A detail interviewers like: `.background(.red)` with a shape style already extends into the safe area, while `.background { Color.red }` does not.

### Q12. What does `AnyLayout` give you?

`AnyLayout` is a type-erased `Layout`. Because `HStackLayout`, `VStackLayout`, `ZStackLayout`, `GridLayout` and custom layouts are values, you can choose one at runtime, `let layout = isCompact ? AnyLayout(VStackLayout()) : AnyLayout(HStackLayout())`, and write `layout { content }`. The children keep their identity because the container's type does not change, only its layout value. So state is preserved and the switch animates smoothly with `withAnimation`. Compare that with an `if` that chooses between `HStack { content }` and `VStack { content }`: two branches, two identities, state lost and a crossfade instead of a movement.

### Q13. What did iOS 18 add for building custom containers, and why does it matter?

`ForEach(subviews:)`, `Group(subviews:)` and `ForEach(sections:)` let a container that takes `@ViewBuilder` content resolve it into individual subviews, including views produced by nested `ForEach`es. Before, a container could only treat the content as one opaque view, so components like a card stack, a carousel or a custom segmented control had to take arrays of data and closures instead of natural view content. `ContainerValues`, declared with `@Entry`, lets call sites attach per-child configuration with `.containerValue(_:_:)`, which the container reads from `subview.containerValues`. It means design system components can have the same call-site ergonomics as `List` and `Section`, which matters a lot for adoption in a large team.

### Q14. A design requires three buttons in a row to have equal widths matching the widest label, and to stack vertically when they do not fit. How would you build it?

I would write a small `Layout`: in `sizeThatFits`, measure each subview's ideal width, take the maximum, multiply by the count plus spacing, and compare with the proposed width. If it fits, report a row of equal widths; otherwise report a column using the maximum width. `placeSubviews` places them with a proposal of that maximum width so each button fills it. Because the arrangement is a single layout, switching between row and column keeps identity and animates. A simpler alternative is `ViewThatFits` with an `HStack` and a `VStack` of buttons each using `.frame(maxWidth: .infinity)` inside a `fixedSize` container, but it loses state on switch and duplicates the buttons. In a design system I would ship the `Layout` once and reuse it.

> [!SENIOR]
> Layout bugs in production are often Dynamic Type and localisation bugs: a German label or accessibility text size breaks a row that looked fine in English at default size. Bake `ViewThatFits`, `AnyLayout` or custom layouts into the design system components, add previews at the largest accessibility sizes and in right-to-left and long-string pseudo-languages, and snapshot-test them. That prevents a whole class of late regressions.

## Problem solving

### Problem 1: Equal-width button row

Implement a `Layout` named `EqualWidthHStack` that sizes every subview to the width of the widest one and lays them out horizontally with spacing.

#### Solution

```swift
struct EqualWidthHStack: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard !subviews.isEmpty else { return .zero }
        let maxSize = maxIdealSize(subviews)
        let totalSpacing = spacing * CGFloat(subviews.count - 1)
        return CGSize(width: maxSize.width * CGFloat(subviews.count) + totalSpacing,
                      height: maxSize.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize,
                       subviews: Subviews, cache: inout ()) {
        guard !subviews.isEmpty else { return }
        let maxSize = maxIdealSize(subviews)
        let itemProposal = ProposedViewSize(width: maxSize.width, height: maxSize.height)
        var x = bounds.minX + maxSize.width / 2
        for subview in subviews {
            subview.place(at: CGPoint(x: x, y: bounds.midY), anchor: .center, proposal: itemProposal)
            x += maxSize.width + spacing
        }
    }

    private func maxIdealSize(_ subviews: Subviews) -> CGSize {
        subviews.map { $0.sizeThatFits(.unspecified) }.reduce(.zero) { result, size in
            CGSize(width: max(result.width, size.width), height: max(result.height, size.height))
        }
    }
}

// EqualWidthHStack { Button("OK") {}; Button("Cancel") {}; Button("Learn more") {} }
//     .buttonStyle(.bordered)
// Give each button `.frame(maxWidth: .infinity)` inside its label so it fills the proposal.
```

Each subview is measured at its ideal size, the maximum wins, and every subview is proposed that maximum. Placing with a `.center` anchor at running centres keeps the maths simple. A senior extension: check the proposed width in `sizeThatFits` and fall back to a vertical arrangement when the row does not fit, which keeps identity when switching.

### Problem 2: Sticky footer above the keyboard and home indicator

A chat screen has a scrolling message list and an input bar. The bar must stay above the keyboard and home indicator, the last message must never hide behind the bar, and the background colour must extend to the bottom edge. Sketch the layout.

#### Solution

```swift
struct ChatScreen: View {
    let messages: [ChatMessage]
    @State private var draft = ""

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 8) {
                ForEach(messages) { MessageBubble(message: $0) }
            }
            .padding(.horizontal)
        }
        .defaultScrollAnchor(.bottom)               // iOS 17: start at the newest message
        .safeAreaInset(edge: .bottom, spacing: 0) {
            InputBar(text: $draft)
                .padding()
                .background(.bar)                    // shape style: extends under the home indicator
        }
    }
}
```

`safeAreaInset` places the bar at the bottom of the safe area and reduces the safe area for the scroll view, so its content insets automatically and the last message scrolls above the bar. Because the keyboard is part of the safe area, the inset bar rides on top of the keyboard without any manual keyboard observation. `.background(.bar)` with a shape style extends into the bottom safe area, so the material reaches the screen edge while the bar's content stays above the home indicator. `defaultScrollAnchor(.bottom)` starts the list at the newest message.

## Recap

- Layout is propose, choose, place. Parents propose, children decide, parents position. Nobody overrides a child's choice.
- `ProposedViewSize` uses `nil` for "ideal"; stacks also probe with `.zero` and `.infinity` to measure flexibility.
- Modifiers are layout nodes, so order matters. `frame` makes a container; `fixedSize` uses ideal size; `layoutPriority` changes stack order.
- `HStack` offers space to the least flexible children first within each priority group.
- Alignment guides position views; custom alignments align across subtrees.
- Eager stacks and `Grid` measure everything; lazy stacks, lazy grids and `List` do not.
- `GeometryReader` is greedy; measure with backgrounds or `onGeometryChange`, size with `containerRelativeFrame`.
- The `Layout` protocol handles flow, equal-width and other size-dependent arrangements; `AnyLayout` switches layouts while keeping identity.
- iOS 18 custom containers use `ForEach(subviews:)`, `Group(subviews:)` and `ContainerValues`.
