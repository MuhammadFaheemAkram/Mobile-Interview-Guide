---
title: Lists, Animations and Performance
summary: Choosing between List, lazy stacks and scroll views, identity and invalidation at scale, the animation system from transactions to keyframes, and how to measure and fix SwiftUI performance.
level: advanced
tags: [swiftui, list, lazyvstack, animation, transaction, performance, instruments]
checked: 2026-12-23
---

## Overview

Most SwiftUI performance problems are not slow drawing. They are **too much work per update**: bodies that run too often, bodies that do too much, collections that diff too much, and images decoded on the main thread. Animations add a second dimension: an animation is just a sequence of updates, so anything slow in an update becomes a stutter while animating.

Senior interviews here are practical. "This feed stutters on older devices, what do you do?" "Why did the wrong row animate when we deleted an item?" "How do you make a hero transition?" "How do you prove your optimisation worked?" A strong answer connects three ideas from earlier topics (identity, dependency tracking, layout) to concrete tools: lazy containers, stable IDs, narrow inputs, `Equatable` views, transactions, and the SwiftUI instrument in Xcode 26 and later.

## How it works under the hood

### `List`, `LazyVStack` and `ScrollView`

| | `List` | `ScrollView` + `LazyVStack` | `ScrollView` + `VStack` |
| --- | --- | --- | --- |
| Backing | Platform collection view (UICollectionView on iOS 16+) with cell reuse | SwiftUI lazy layout | Eager SwiftUI layout |
| Row creation | On demand, reused | On demand, not reused in the UIKit sense | All rows at once |
| Built-in features | Selection, edit mode, swipe actions, sections, separators, refresh | Pinned headers, full styling freedom | Full styling freedom |
| Scroll metrics | Estimated for unseen self-sizing rows | Estimated for unseen rows | Accurate |
| Good for | Very large data, standard list UX | Custom feeds of moderate size | Short, fixed content |

Practical rules:

- **`List`** handles tens of thousands of rows well because it creates cells only for visible rows and reuses them. Styling is constrained but improves every release (`listRowBackground`, `listRowSeparator`, `listRowInsets`, `.listStyle(.plain)`).
- **`LazyVStack`** creates row views when they near the viewport. It does not recycle them like a collection view, so very long sessions with complex rows use more memory than `List`. Variable row heights make scroll position estimates jump; giving rows predictable heights helps.
- **`VStack`** in a `ScrollView` builds everything. With 500 rows, the first frame lays out 500 rows.

Since iOS 17, `ScrollView` gained `scrollPosition(id:)`, `scrollTargetLayout()`, `scrollTargetBehavior(.paging / .viewAligned)`, `defaultScrollAnchor` and `contentMargins`; iOS 18 added `onScrollGeometryChange` and `onScrollVisibilityChange`. iOS 27 adds `.reorderable()` on `ForEach` (inside a `.reorderContainer`) and lets `.swipeActions` work on rows outside `List` (add `.swipeActionsContainer()` to the scroll view so only one row is open at a time), which removes two classic reasons to force `List`.

### Identity in `ForEach`

`ForEach` diffs its data by ID between updates: same ID means "update this row", new ID means "insert", missing ID means "remove". Consequences:

- IDs must be **stable** (the same item keeps its ID across updates) and **unique** within the collection. Server IDs are ideal; `UUID()` generated in a computed property is the classic bug, because every update creates new IDs and every row is removed and reinserted.
- `id: \.self` on a value type is fine only if the values are unique and the identity is the value itself. If an item's content changes, its ID changes too, so the row is replaced (state lost, insert and remove animation) instead of updated.
- Indices as IDs (`ForEach(items.indices, id: \.self)`) tie identity to position: deleting row 0 makes every row shift identity, so state moves to the wrong rows.

Diffing cost is linear in the number of elements, plus the cost of whatever SwiftUI must do for changed rows. For large collections, the expensive part is usually not the diff but the work the container's body does to **produce** the collection on every update (sorting, filtering, mapping).

### Invalidation scope

From the identity topic: a body re-runs when a dependency it read changes, or when its parent passes a new, unequal value. To keep updates small:

1. **Split views.** A view that reads a frequently changing value should be small, so only it re-runs. Extract the timer label from the screen; extract each row into its own view type.
2. **Pass narrow data.** A row that takes `title: String, isUnread: Bool` re-runs only when those change. A row that takes the whole `AppModel` with `ObservableObject` re-runs on every change of anything.
3. **Read late.** With `@Observable`, pass the model and let the child read the property, so the parent does not depend on it.
4. **Avoid unstable inputs.** Closures created in the parent's body, freshly formatted strings, new arrays and new `Date()`s make children compare unequal on every parent update.
5. **Keep `body` pure and cheap.** No sorting, no `DateFormatter()` creation, no file or network access. Compute in the model, cache derived data, and use `.task` for async work.

### `Equatable` views

If a view conforms to `Equatable`, you can wrap it with `.equatable()` (which creates an `EquatableView`) to make SwiftUI use your `==` to decide whether the new value differs from the old. If `==` returns true, the body is skipped. Use it for expensive leaf views with inputs SwiftUI cannot compare well: a closure you know is irrelevant to rendering, or a large struct where only a version number matters. Do not use it to hide state that should cause an update, and remember that dynamic properties (`@State`, `@Environment`, observed reads) still invalidate the view independently of `==`.

### The animation system

An animation in SwiftUI is not a separate engine; it is **how a state change is applied**. When state changes inside an animation context, SwiftUI computes the new view tree as usual, then, for every animatable property whose value differs (position, size, opacity, colour, any `Animatable` value), it interpolates from old to new over time, rendering intermediate frames.

The context is a **`Transaction`**: a value that travels with each update and carries the animation plus other flags. Every state change happens inside some transaction.

```mermaid
flowchart LR
  A["withAnimation or .animation value"] --> T["Transaction with animation"]
  T --> U["State change and body re-evaluation"]
  U --> D["Compare old and new animatable values"]
  D --> I["Interpolate each frame using the animation curve"]
  I --> R["Render intermediate frames until the animation settles"]
```

- **Explicit animation**: `withAnimation(.spring) { isExpanded.toggle() }` sets the transaction's animation for all changes caused by that state mutation, everywhere in the tree.
- **Implicit animation**: `.animation(.easeInOut, value: isExpanded)` attaches an animation to a subtree, applied whenever `value` changes. The `value:` parameter scopes it; the deprecated version without `value` animated every change and caused surprise animations.
- **Scoped implicit animation** (iOS 17): `.animation(.bouncy) { content in content.scaleEffect(scale) }` animates only the modifiers inside the closure.
- **Transactions**: `.transaction { $0.animation = nil }` removes animation for a subtree; `withTransaction(Transaction(animation: nil))` applies a change without animation; `disablesAnimations` stops implicit animations. Since iOS 17 you can define custom transaction values (with `@Entry` on `Transaction`) to pass "this change came from a drag" down to views that decide how to animate.
- **Completion**: `withAnimation(.smooth) { ... } completion: { ... }` (iOS 17) runs when the animation logically finishes.
- Since iOS 17 the default animation is a spring, and springs (`.smooth`, `.snappy`, `.bouncy`, `.spring(duration:bounce:)`) are the recommended choice: they preserve velocity when interrupted, so a second tap mid-animation retargets smoothly.

### Transitions and matched geometry

Animatable properties interpolate when a view **changes**. When a view is **inserted or removed** (its identity appears or disappears), SwiftUI uses a **transition**: `.opacity` by default, or `.slide`, `.move(edge:)`, `.scale`, `.push(from:)`, combinations with `.combined(with:)`, and `.asymmetric(insertion:removal:)`. Since iOS 17 you can write a custom transition with the `Transition` protocol. Transitions only animate when the insertion or removal happens inside an animated transaction.

`matchedGeometryEffect(id:in:)` connects two views with the same ID in a `@Namespace`. When one disappears and the other appears in the same animated update, SwiftUI interpolates frame (and optionally position only) from the source to the destination, which gives hero transitions within a screen. For navigation pushes and sheets, iOS 18 adds `.navigationTransition(.zoom(sourceID:in:))` with `.matchedTransitionSource(id:in:)`, which zooms from a cell into the pushed screen and supports interactive dismissal.

### Phase and keyframe animators (iOS 17)

- **`PhaseAnimator`** / `.phaseAnimator(phases)` cycles through a sequence of phases, animating between them, either continuously or each time a trigger changes. Good for multi-step effects such as a pulse or a shake.
- **`KeyframeAnimator`** / `.keyframeAnimator(initialValue:trigger:content:keyframes:)` drives several properties along independent timelines of keyframes (`LinearKeyframe`, `SpringKeyframe`, `CubicKeyframe`, `MoveKeyframe`). Values are computed per frame, and only the content closure re-runs, not the surrounding body.

### `Animatable` and the `@Animatable` macro (Xcode 26)

Any view or shape can expose `animatableData`, a value conforming to `VectorArithmetic`, and SwiftUI interpolates it. Multiple values are combined with `AnimatablePair`, which gets verbose. Xcode 26 adds the `@Animatable` macro, which synthesises `animatableData` from the type's animatable stored properties; mark properties to exclude with `@AnimatableIgnored`. The macro generates ordinary code, so it back-deploys to iOS 13.

### Measuring: `_printChanges` and the SwiftUI instrument

- `Self._printChanges()` in a body prints why the body ran. Fast feedback during development, never shipped.
- **The SwiftUI instrument** (Instruments in Xcode 26 and later) records every update on a device running iOS 26 or later. Its lanes show update groups, **long view body updates**, **long representable updates** and other long updates, coloured by severity, and a **Cause and Effect Graph** that explains which state change caused which bodies to update. This is the tool to answer "why did this view update?" in a release build.
- Pair it with the **Hitches** and **Time Profiler** instruments: a hitch tells you a frame was late; the SwiftUI lanes tell you which updates ran in that frame; Time Profiler tells you what the expensive body was doing.

Always measure on a real, older device in a release configuration. Debug builds and simulators distort SwiftUI performance heavily.

### Images

Image work is the most common cause of scroll hitches in feeds:

- **Decode off the main thread.** `UIImage(data:)` decodes lazily, at first render, on the main thread. Use `byPreparingForDisplay()` or `preparingThumbnail(of:)` (iOS 15+) in a background task, then hand the ready image to the view.
- **Downsample to display size.** A 4000 by 3000 photo shown at 120 points still costs about 48 MB decoded. Use ImageIO thumbnails (`CGImageSourceCreateThumbnailAtIndex` with `kCGImageSourceThumbnailMaxPixelSize`) or `preparingThumbnail(of:)` at the target pixel size.
- **Cache** decoded thumbnails in memory (`NSCache`) and raw data on disk; cancel loads for rows that scroll away (a `.task` on the row does that automatically).
- **`AsyncImage`** is fine for simple cases. Historically it did not respect HTTP caching well; from iOS 27 it respects HTTP cache headers by default and accepts a `URLRequest`. It still does not downsample, so large images in a feed still need your own pipeline or a library.

### Type-checking time

Large `body` expressions with many nested builders, generic modifiers and literals can take seconds to type-check, which slows builds and SwiftUI previews. Mitigations: split bodies into small subviews and `@ViewBuilder` properties, add explicit types to complex expressions, avoid long chains of ternaries inside modifiers, and use `-Xfrontend -warn-long-function-bodies=100` and `-Xfrontend -warn-long-expression-type-checking=100` to find offenders. Xcode 27 unifies result builders into a single `@ContentBuilder`, which reduces type-checking time for SwiftUI code, but splitting views remains good practice for readability and invalidation scope.

## Code examples

### A feed row with narrow inputs and stable identity

```swift
struct FeedItem: Identifiable, Equatable, Sendable {
    let id: Int              // server ID: stable and unique
    var author: String
    var text: String
    var likeCount: Int
    var isLiked: Bool
    var thumbnailURL: URL?
}

struct FeedList: View {
    let items: [FeedItem]                       // already sorted and filtered by the model
    let onLike: (FeedItem.ID) -> Void

    var body: some View {
        List(items) { item in
            FeedRow(author: item.author, text: item.text,
                    likeCount: item.likeCount, isLiked: item.isLiked,
                    thumbnailURL: item.thumbnailURL) {
                onLike(item.id)
            }
            .equatable()                         // compare data, ignore the closure
            .listRowSeparator(.hidden)
        }
        .listStyle(.plain)
    }
}

struct FeedRow: View, Equatable {
    let author: String
    let text: String
    let likeCount: Int
    let isLiked: Bool
    let thumbnailURL: URL?
    let like: () -> Void

    // View makes the type @MainActor; Equatable needs a nonisolated == in Swift 6 mode.
    nonisolated static func == (lhs: FeedRow, rhs: FeedRow) -> Bool {
        lhs.author == rhs.author && lhs.text == rhs.text &&
        lhs.likeCount == rhs.likeCount && lhs.isLiked == rhs.isLiked &&
        lhs.thumbnailURL == rhs.thumbnailURL
    }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Thumbnail(url: thumbnailURL).frame(width: 56, height: 56)
            VStack(alignment: .leading, spacing: 4) {
                Text(author).font(.headline)
                Text(text).font(.body).lineLimit(3)
                Button(action: like) {
                    Label("\(likeCount)", systemImage: isLiked ? "heart.fill" : "heart")
                }
                .buttonStyle(.borderless)
            }
        }
    }
}
```

The closure is recreated whenever `FeedList` re-runs, which would make every row compare unequal. `Equatable` with `.equatable()` tells SwiftUI to compare only the data. The closure still works because it captures the item's ID, which is stable.

### Downsampled, cancellable thumbnails

```swift
import ImageIO
import UIKit

actor ThumbnailLoader {
    static let shared = ThumbnailLoader()
    private let cache = NSCache<NSString, UIImage>()

    func thumbnail(for url: URL, maxPixel: Int) async throws -> UIImage {
        let key = "\(maxPixel)|\(url.absoluteString)" as NSString   // the size is part of the key
        if let cached = cache.object(forKey: key) { return cached }
        let (data, _) = try await URLSession.shared.data(from: url)
        try Task.checkCancellation()
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixel,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true      // decode now, off the main thread
        ]
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
        else { throw URLError(.cannotDecodeContentData) }
        let image = UIImage(cgImage: cgImage)
        cache.setObject(image, forKey: key)
        return image
    }
}

struct Thumbnail: View {
    let url: URL?
    @State private var image: UIImage?
    @Environment(\.displayScale) private var scale

    var body: some View {
        Color.secondary.opacity(0.1)
            .overlay {                           // an overlay never changes the size, so a filled image is clipped
                if let image { Image(uiImage: image).resizable().scaledToFill() }
            }
            .clipShape(.rect(cornerRadius: 8))
            .task(id: url) {                     // cancelled when the row scrolls away
                image = nil
                guard let url else { return }
                image = try? await ThumbnailLoader.shared.thumbnail(for: url, maxPixel: Int(56 * scale))
            }
    }
}
```

The loader is an actor, so downloading and decoding run off the main actor and do not block scrolling; the row only assigns the finished image. `NSCache` is thread-safe and fine inside an actor.

### Explicit, implicit and transaction control

```swift
struct DetailsCard: View {
    @State private var isExpanded = false
    @State private var progress = 0.0

    var body: some View {
        VStack(alignment: .leading) {
            Button("Toggle") {
                withAnimation(.snappy) { isExpanded.toggle() }   // explicit
            }
            if isExpanded {
                Text("Details...")
                    .transition(.move(edge: .top).combined(with: .opacity))
            }
            ProgressView(value: progress)
                .transaction { t in                                  // closest to the view, so it has the last word
                    if isExpanded { t.animation = nil }               // no progress animation while expanded
                }
                .animation(.linear(duration: 0.2), value: progress) // implicit, scoped to progress
        }
        .clipped()
    }
}
```

A transaction flows from the outer modifiers in towards the view, so the innermost modifier wins. With the two modifiers the other way round, `.animation` would put the animation back.

### Hero transition with `matchedGeometryEffect`

```swift
struct AlbumGrid: View {
    let albums: [Album]
    @Namespace private var hero
    @State private var selected: Album?

    var body: some View {
        ZStack {
            ScrollView {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 120))]) {
                    ForEach(albums) { album in
                        if selected?.id != album.id {
                            AlbumCover(album: album)
                                .matchedGeometryEffect(id: album.id, in: hero)
                                .onTapGesture { withAnimation(.smooth) { selected = album } }
                        } else {
                            Color.clear.aspectRatio(1, contentMode: .fit) // keep the grid slot
                        }
                    }
                }
            }
            if let selected {
                AlbumCover(album: selected)
                    .matchedGeometryEffect(id: selected.id, in: hero)
                    .frame(maxWidth: .infinity)
                    .onTapGesture { withAnimation(.smooth) { self.selected = nil } }
            }
        }
    }
}
```

Only one view with a given ID should be visible as the source at a time; the grid hides its cover while the large one is shown, and the effect interpolates the frame between the two.

### Keyframes and the `@Animatable` macro

```swift
struct ShakeOnError: ViewModifier {
    let trigger: Int
    func body(content: Content) -> some View {
        content.keyframeAnimator(initialValue: CGFloat.zero, trigger: trigger) { view, offset in
            view.offset(x: offset)
        } keyframes: { _ in
            KeyframeTrack {
                CubicKeyframe(-10, duration: 0.07)
                CubicKeyframe(10, duration: 0.07)
                CubicKeyframe(-6, duration: 0.07)
                SpringKeyframe(0)          // no duration: it runs until the view is back at 0
            }
        }
    }
}

@Animatable                                // Xcode 26: synthesises animatableData
struct Ring: Shape {
    var progress: Double
    var thickness: Double
    @AnimatableIgnored var clockwise = true

    func path(in rect: CGRect) -> Path {
        let sweep = 360 * progress * (clockwise ? 1 : -1)
        return Path { p in
            p.addArc(center: CGPoint(x: rect.midX, y: rect.midY),
                     radius: min(rect.width, rect.height) / 2 - thickness / 2,
                     startAngle: .degrees(-90),
                     endAngle: .degrees(-90 + sweep),
                     clockwise: !clockwise)
        }
        .strokedPath(.init(lineWidth: thickness, lineCap: .round))
    }
}
```

Without the macro, the ring needs `var animatableData: AnimatablePair<Double, Double>` with a getter and setter mapping to `progress` and `thickness`.

## Pitfalls and interview traps

> [!TRAP]
> "`ForEach(items, id: \.self)` is fine." Only if items are unique and their content never changes. Otherwise edits become delete plus insert, and duplicates crash or misbehave. Use a stable ID property.

> [!WARNING]
> Generating IDs in a computed property (`var id: UUID { UUID() }`) makes every update look like a full replacement: all rows are removed and reinserted, state is lost, and performance collapses.

> [!TRAP]
> "`.id(refreshToken)` on a `List` is a neat way to reload it." It destroys and rebuilds the entire list, its scroll position and every row's state. Change the data instead.

> [!TRAP]
> "`.animation(.default)` without `value:` is just shorter." It animates every change in that subtree, including unrelated ones such as layout changes from rotation or keyboard. It is deprecated for that reason.

> [!WARNING]
> Sorting, filtering or formatting large collections inside `body` repeats the work on every update. Compute in the model when inputs change and pass the result.

> [!TRAP]
> "`drawingGroup()` makes everything faster." It flattens a subtree into a single Metal-rendered image, which helps complex vector drawing with many layers but costs offscreen rendering and can hurt simple views or text. Measure.

> [!WARNING]
> Profiling SwiftUI in a debug build or in the simulator gives misleading numbers. Profile release builds on the slowest device you support.

## Interview questions

### Q1. When do you choose `List`, `LazyVStack` or a plain `VStack`?

`List` for large or unbounded data with standard list behaviour: it is backed by a collection view with cell reuse, so memory stays flat with tens of thousands of rows, and it gives selection, swipe actions, sections and edit mode. `ScrollView` with `LazyVStack` when I need full control of styling and the data is moderate, accepting that rows are created on demand but not recycled and that scroll metrics are estimated. A plain `VStack` only for short, bounded content, because it creates and lays out every row up front. On iOS 27, `.swipeActions` outside `List` and `.reorderable()` on `ForEach` narrow the gap, but for very large data I still start with `List` and measure.

### Q2. Why do IDs matter so much in `ForEach`?

`ForEach` diffs data by ID to decide which rows are updated, inserted or removed. Stable unique IDs mean an edited item updates in place, keeping its row state and animating property changes. Unstable IDs (generated per update) turn every update into remove all, insert all, losing state and destroying performance. Positional IDs (indices) make identity follow position, so deleting a row shifts every other row's state and animations to the wrong items. Value-as-ID (`\.self`) breaks when values change or repeat. I always use model IDs from the server or the database, and in code review I flag any `id: \.self` on non-trivial models.

### Q3. How do you reduce how often bodies run on a complex screen?

I shrink the dependency graph. Extract frequently changing parts into small subviews so only they re-run. Pass each child the narrowest data it renders instead of a whole model. With Observation, pass the model reference and let children read what they need, so the parent does not depend on those properties. Avoid creating closures, arrays, formatters or dates in a parent's body that make children compare unequal. Make expensive leaf views `Equatable` with `.equatable()` when their inputs include things SwiftUI cannot compare. Then I verify with `_printChanges` and the SwiftUI instrument rather than assuming.

### Q4. What does `.equatable()` do, and when is it a bad idea?

It wraps an `Equatable` view in `EquatableView`, so SwiftUI uses the view's `==` to decide whether a new value differs from the old one; if `==` says equal, the body is skipped. It is useful when a view's inputs include values SwiftUI cannot compare meaningfully, like closures, or when only part of the input affects rendering. It is a bad idea when `==` ignores something that does affect rendering, because the view then shows stale data; when the comparison itself is expensive; and as a blanket fix instead of narrowing inputs. It does not stop updates caused by the view's own `@State`, environment reads or observed properties.

### Q5. What is the difference between implicit and explicit animation?

Explicit animation wraps a state change: `withAnimation(.spring) { isOpen.toggle() }`. Every view affected by that change animates, wherever it is in the tree, because the animation travels in the update's transaction. Implicit animation is attached to a view: `.animation(.easeOut, value: isOpen)` animates changes within that subtree when `isOpen` changes, regardless of who changed it. Explicit is clearer for user actions ("this tap animates"); implicit is convenient for a component that should always animate a specific property. The old `.animation(_:)` without `value:` animated every change and is deprecated. iOS 17 also added scoped `.animation(_:body:)` that applies only to modifiers inside its closure.

### Q6. What is a `Transaction`?

It is the context value that accompanies every state update in SwiftUI. It carries the animation for that update and flags such as `disablesAnimations` and whether the change is part of a continuous gesture, plus custom values you define with `@Entry` on `Transaction` (iOS 17+). `withAnimation` is shorthand for running a change in a transaction with an animation. You can read or modify it for a subtree with `.transaction { }`, for example removing animation from a badge while the rest of the screen animates, or run a change with `withTransaction` to control it precisely. Understanding transactions explains why animations "leak" into unrelated views and how to stop them.

### Q7. How do transitions differ from animations of properties?

Property animation interpolates values on a view whose identity persists: frame, opacity, colour, any `Animatable` data. A transition applies when a view's identity is **inserted or removed**, for example the content of an `if` branch appearing. Since there is no old or new value to interpolate, the transition defines how the view enters and leaves (fade, slide, move from an edge, scale, or a custom `Transition`). Transitions run only if the insertion or removal happens in an animated transaction. This is why a conditional-modifier bug turns a smooth colour change into a fade out and fade in: the view's identity changed, so you got a transition instead of an animation.

### Q8. How would you build a hero transition from a grid cell to a detail view?

Within one screen, `matchedGeometryEffect` with a shared `@Namespace` and the item's ID on both the grid cell and the expanded view; toggle which one is present inside `withAnimation`, and SwiftUI interpolates the frame between them. Only one should be the visible source at a time, so the grid shows a placeholder for the selected item. For a real navigation push, iOS 18's zoom transition is better: `.matchedTransitionSource(id:in:)` on the cell and `.navigationTransition(.zoom(sourceID:in:))` on the destination, which also gives an interactive, gesture-driven dismissal back into the cell. On older OS versions in a UIKit-hosted flow, a custom `UIViewControllerAnimatedTransitioning` is the fallback.

### Q9. What are phase and keyframe animators for?

Both arrived in iOS 17 for multi-step animations that used to require chains of `DispatchQueue.asyncAfter` and state flags. A phase animator steps through a list of phases, animating between each, either continuously or once per trigger change: a pulse, a breathing glow, an attention wiggle. A keyframe animator gives several properties independent timelines (`LinearKeyframe`, `SpringKeyframe`, `CubicKeyframe`) and evaluates them per frame, with only the content closure re-running, so the rest of the body is not re-evaluated each frame. I use keyframes for a shake on invalid input or a celebratory bounce, and phases for repeating, state-like loops.

### Q10. How do you make a custom shape animate, and what did Xcode 26 change?

SwiftUI interpolates a view's `animatableData`. For a shape with one animatable value, I implement `animatableData` as a get and set computed property mapping to that value; for several, I combine them with `AnimatablePair`, which nests awkwardly beyond two values. Xcode 26 adds the `@Animatable` macro (it back-deploys to iOS 13), which synthesises `animatableData` from the type's animatable stored properties, and `@AnimatableIgnored` to exclude properties such as a direction flag. The mechanism is unchanged: SwiftUI interpolates `animatableData` between the old and new values and calls `path(in:)` (or `body`) for each frame, so the per-frame work must be cheap.

### Q11. A feed stutters when scrolling on older iPhones. How do you investigate and fix it?

Measure first: release build on the oldest supported device, Instruments with the Hitches and SwiftUI instruments (Xcode 26+), plus Time Profiler. The SwiftUI lanes show long body updates and which views updated in the hitching frames; the cause-and-effect graph shows what triggered them. Typical findings and fixes: images decoded or downscaled on the main thread (decode and downsample off the main actor, cache thumbnails); rows that re-run for unrelated changes (narrow inputs, `Equatable` rows, Observation); expensive work in `body` such as formatting or filtering (move to the model); unstable IDs causing reinsertions; deep stacks of shadows and blurs (simplify, `compositingGroup`, or pre-render). I fix one cause at a time and re-measure, and I add a performance test with `XCTOSSignpostMetric.scrollingAndDecelerationMetric` or a hitch-rate check in CI so it does not regress.

> [!SENIOR]
> Tie performance work to a user-facing metric the team agrees on, such as hitch time ratio during feed scrolling, and track it in production with MetricKit's `MXAnimationMetric`, which reports the scroll hitch time ratio. Without that, performance fixes get reverted by the next feature. With it, you can show the before and after in a release note and justify the time spent.

### Q12. What does the SwiftUI instrument show that `_printChanges` does not?

`_printChanges` tells you, in a debug build, why one body ran. The SwiftUI instrument records every update across the app on a real device in a release build, with timing: it highlights long view body updates, long representable updates (slow `UIViewRepresentable` work) and other long updates, groups updates per frame so you can correlate them with hitches, and its cause and effect graph shows the chain from a state change (a timer, a network response, an environment change) through every view it invalidated. It answers "how expensive", "how often" and "triggered by what" together, which is what you need to prioritise fixes.

### Q13. What does this code animate when the button is tapped?

```swift
struct Demo: View {
    @State private var on = false
    var body: some View {
        VStack {
            Circle().frame(width: on ? 100 : 50)
                .animation(.linear(duration: 1), value: on)
            Rectangle().frame(width: on ? 100 : 50, height: 20)
            Button("Go") { withAnimation(.spring(duration: 0.3)) { on.toggle() } }
        }
    }
}
```

Both shapes animate. The rectangle animates with the explicit spring from `withAnimation`, because the transaction carries that animation to every affected view. The circle animates with the linear one-second animation: an implicit `.animation(_:value:)` modifier overrides the transaction's animation for its subtree when its value changes. So the rectangle settles in about 0.3 seconds and the circle takes a full second. If you wanted the circle to follow the explicit animation, remove the implicit modifier; if you wanted it not to animate, replace it with `.transaction { $0.animation = nil }` or `.animation(nil, value: on)`.

### Q14. How do you load images efficiently in a SwiftUI list?

Do the expensive parts off the main actor and only once. Download with `URLSession`, decode and downsample to the displayed pixel size using ImageIO thumbnails or `preparingThumbnail(of:)`, cache the decoded thumbnail in memory and raw data on disk, and give the row a ready-to-draw `UIImage`. Start the load in `.task(id: url)` on the row so it is cancelled when the row scrolls away and restarted if the URL changes. `AsyncImage` is acceptable for simple screens, and from iOS 27 it honours HTTP cache headers and takes a `URLRequest`, but it does not downsample, so for feeds I use a dedicated loader or a mature library. Reserve a fixed frame for the image so loading does not change row height and make the list jump.

### Q15. Does a large SwiftUI view body slow down the build, and what do you do about it?

Yes. Result builders produce deeply nested generic types, and the type checker must solve them along with every literal and overloaded modifier in the expression. A long body with many ternaries, literals and closures can take seconds per file, slowing builds and previews. I find offenders with `-warn-long-function-bodies` and `-warn-long-expression-type-checking` thresholds, then split bodies into subviews and `@ViewBuilder` helpers, add explicit types to complex literals, and replace long ternary chains with computed properties. Xcode 27's unified `@ContentBuilder` reduces builder type-checking time, but splitting views still pays twice: faster compiles and narrower invalidation at runtime.

## Problem solving

### Problem 1: Review a slow list

Find the performance problems in this screen and rewrite it.

```swift
final class InboxModel: ObservableObject {
    @Published var messages: [Message] = []
    @Published var now = Date()          // updated every second by a timer
}

struct InboxView: View {
    @ObservedObject var model: InboxModel
    var body: some View {
        ScrollView {
            VStack {
                ForEach(model.messages.sorted { $0.date > $1.date }, id: \.self) { message in
                    HStack {
                        Image(uiImage: UIImage(data: message.avatarData)!)
                            .resizable().frame(width: 40, height: 40)
                        Text(message.subject)
                        Text(DateFormatter.localizedString(from: message.date,
                                                           dateStyle: .short, timeStyle: .short))
                        Text("\(Int(model.now.timeIntervalSince(message.date)))s ago")
                    }
                }
            }
        }
    }
}
```

#### Solution

Problems: an eager `VStack` builds every row; sorting runs on every update; `id: \.self` on a whole model makes edits look like replacements; avatar decoding happens on the main thread for every row on every update, with a force unwrap; `now` changes every second and the whole view observes the whole object, so the entire list re-runs every second; date formatting runs per row per update.

```swift
@Observable @MainActor
final class InboxModel {
    private(set) var messages: [Message] = []       // kept sorted when loaded or changed

    func replace(with new: [Message]) {
        messages = new.sorted { $0.date > $1.date }
    }
}

struct InboxView: View {
    let model: InboxModel
    var body: some View {
        List(model.messages) { message in            // lazy, reused cells, ID from Identifiable
            MessageRow(subject: message.subject, date: message.date, avatarURL: message.avatarURL)
        }
        .listStyle(.plain)
    }
}

struct MessageRow: View {
    let subject: String
    let date: Date
    let avatarURL: URL?

    var body: some View {
        HStack {
            Thumbnail(url: avatarURL).frame(width: 40, height: 40)  // async, downsampled, cached
            VStack(alignment: .leading) {
                Text(subject)
                Text(date, format: .dateTime.day().month().hour().minute())
            }
            Spacer()
            // Only this small view updates over time, and only while visible.
            Text(date, style: .relative).monospacedDigit().foregroundStyle(.secondary)
        }
    }
}
```

`List` creates only visible rows. Sorting happens once in the model. IDs come from `Identifiable` (assume `Message` has a stable server `id`, and the avatar is now a URL rather than raw data). Avatars load asynchronously with the downsampling loader from the examples. The per-second timer is gone: `Text(date, style: .relative)` updates itself efficiently without invalidating any body, and `FormatStyle` formatting is cached by the system.

### Problem 2: An interruptible expanding card

Build a card that expands when tapped, showing details with a transition, and that behaves well when tapped repeatedly mid-animation. The chevron should rotate, and the details should not animate their text layout.

#### Solution

```swift
struct ExpandingCard: View {
    let title: String
    let details: String
    @State private var isExpanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(title).font(.headline)
                Spacer()
                Image(systemName: "chevron.down")
                    .rotationEffect(.degrees(isExpanded ? 180 : 0))
            }
            .contentShape(.rect)
            .onTapGesture { toggle() }

            if isExpanded {
                Text(details)
                    .fixedSize(horizontal: false, vertical: true)
                    .transition(.opacity.combined(with: .move(edge: .top))
                        .animation(.snappy.speed(1.5)))          // only the details run faster
            }
        }
        .padding()
        .background(.thinMaterial, in: .rect(cornerRadius: 16))
        .clipShape(.rect(cornerRadius: 16))
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityValue(isExpanded ? "Expanded" : "Collapsed")
        .accessibilityAction { toggle() }        // VoiceOver taps the card's centre, not the header
    }

    private func toggle() {
        withAnimation(.snappy) { isExpanded.toggle() }           // spring: retargets smoothly
    }
}
```

The spring from `.snappy` preserves velocity, so a second tap mid-animation reverses smoothly instead of jumping. The chevron's rotation interpolates because its identity persists. The details use a transition because they are inserted and removed. `fixedSize(horizontal: false, vertical: true)` makes the text lay out at its final height immediately, so only position and opacity animate rather than the text reflowing. The `.animation` attached to the transition gives the details their own, faster timing while the card keeps the spring from `withAnimation`, and `clipShape` keeps the moving text inside the card's rounded corners during the transition.

## Recap

- `List` reuses cells and scales to huge data; `LazyVStack` creates on demand without reuse; `VStack` builds everything.
- `ForEach` diffs by ID: stable, unique model IDs only; never generated UUIDs, indices or `\.self` on changing values.
- Keep invalidation small: split views, pass narrow data, read late with Observation, avoid unstable inputs, keep `body` pure.
- `.equatable()` lets your `==` skip bodies; use it on expensive leaves with uncomparable inputs.
- Animations ride on transactions: explicit with `withAnimation`, implicit with `.animation(_:value:)`, controlled with `.transaction`.
- Transitions handle insertion and removal; `matchedGeometryEffect` and iOS 18 zoom transitions handle hero effects.
- Phase and keyframe animators (iOS 17) handle multi-step effects; `@Animatable` (Xcode 26) synthesises `animatableData`.
- Measure with `_printChanges` in development and the SwiftUI instrument plus Hitches on a real device in release.
- Decode and downsample images off the main actor, cache them, and cancel with `.task(id:)`.
