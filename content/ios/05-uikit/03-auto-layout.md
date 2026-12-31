---
title: Auto Layout
summary: Constraints as linear equations solved by the Cassowary engine, intrinsic size, hugging and compression resistance, debugging ambiguity and conflicts, self-sizing cells, performance and the keyboard layout guide.
level: core
tags: [uikit, auto-layout, constraints, cassowary, stack-view, self-sizing, performance]
checked: 2026-12-23
---

## Overview

Auto Layout describes a layout as a set of relationships instead of frames: "the price is 8 points after the title", "the button is never narrower than its text". A solver turns those relationships into frames every time something changes. It is the default layout system for UIKit, and the mental model behind it (constraints, priorities, intrinsic size) still matters when you mix UIKit with SwiftUI.

Interviews use Auto Layout to test two levels:

1. **Fluency**: anchors, priorities, hugging and compression resistance, stack views, self-sizing cells, `translatesAutoresizingMaskIntoConstraints`.
2. **Depth**: what the engine actually solves, why constraint churn is slow, how the update, layout and display passes relate, how to debug an ambiguous or unsatisfiable layout from the console log, and when manual frames or SwiftUI layout are the better choice.

## How it works under the hood

### A constraint is a linear equation

Every `NSLayoutConstraint` is one equation or inequality:

```swift
// item1.attribute  RELATION  multiplier × item2.attribute + constant   @ priority
// title.leading    ==        1.0 × container.leading     + 16         @ 1000
// price.leading    >=        1.0 × title.trailing        + 8          @ 1000
// title.width      ==        0.5 × container.width       + 0          @ 750
```

The unknowns are each view's position and size: in practice the engine keeps variables for each view's minimum x, minimum y, width and height. **Priority** is a number from 1 to 1000:

| Priority | Constant | Meaning |
|---|---|---|
| 1000 | `.required` | Must hold. If it cannot, the layout is unsatisfiable. |
| 750 | `.defaultHigh` | Default compression resistance. |
| 250 | `.defaultLow` | Default content hugging. |
| 50 | `.fittingSizeLevel` | Used when computing a fitting size. |
| 1 to 999 | Custom | Optional: the solver tries to satisfy it, and if not, gets as close as possible. |

### The Cassowary engine

UIKit's layout engine is based on **Cassowary**, an incremental constraint solver built on the simplex method from linear programming. Two properties matter for interviews:

- **Required constraints are hard limits; optional ones form an objective.** The solver finds values that satisfy every required constraint and minimise the weighted error of the optional ones, where higher priority weighs far more than lower priority. That is how "be 200 wide, but never wider than the container" works: `width == 200 @ 750` plus `width <= container.width @ 1000`.
- **It is incremental.** Adding, removing or changing a constraint updates the existing solution instead of solving from scratch. Changing a constraint's `constant` is the cheapest edit of all; removing and recreating constraints is far more expensive.

Each window has one engine. The cost of a change depends on how many other constraints are connected to it. Independent subtrees (cells, separate cards) stay cheap and scale roughly linearly; a big web where everything relates to everything does not.

### Three passes per frame

Auto Layout runs inside the commit phase of the render loop, in three passes:

```mermaid
flowchart LR
  A["Update constraints pass: updateConstraints, leaf views first"] --> B["Layout pass: layoutSubviews, root first, engine values copied into frames"]
  B --> C["Display pass: draw for views that need display"]
```

1. **Update constraints**, triggered by `setNeedsUpdateConstraints()`. It runs from subviews up to superviews, because a parent's constraints may depend on a child's intrinsic size. Your `updateConstraints()` override runs here, and must call `super` at the end.
2. **Layout**, triggered by `setNeedsLayout()` (and by any constraint change). It runs from the top down. `super.layoutSubviews()` asks the engine for values and assigns frames to subviews. Code after `super` sees final frames.
3. **Display**, for views that need `draw(_:)`.

Changing constraints marks layout as needed; nothing moves until the next pass. That is why you call `layoutIfNeeded()` inside an animation block to animate constraint changes.

### Intrinsic content size, hugging and compression resistance

Some views know their natural size: a `UILabel` from its text and font, a `UIButton` from its title and insets, a `UIImageView` from its image, a `UISwitch` always. They report it from `intrinsicContentSize`. A view with no natural size in a dimension returns `UIView.noIntrinsicMetric`.

The engine turns an intrinsic size into two pairs of optional constraints per axis:

- **Content hugging**: `width <= intrinsicWidth` at the hugging priority. "Do not grow larger than my content." Default `.defaultLow` (250).
- **Compression resistance**: `width >= intrinsicWidth` at the compression resistance priority. "Do not shrink smaller than my content." Default `.defaultHigh` (750).

When two labels share a row and there is extra space, the one with **lower hugging** stretches. When there is too little space, the one with **lower compression resistance** shrinks and truncates. The classic interview example is a title and a price on one line: the price should hug and resist compression more than the title, so the title truncates first.

When your custom view's content changes in a way that changes its natural size, call `invalidateIntrinsicContentSize()` so the engine re-reads it.

### Ambiguous versus unsatisfiable

| Problem | Meaning | Symptom | Tools |
|---|---|---|---|
| **Ambiguous** | Not enough constraints: more than one solution exists | Views at zero size, at the origin, or jumping between runs | `hasAmbiguousLayout`, `exerciseAmbiguityInLayout()`, view debugger purple warnings |
| **Unsatisfiable** | Required constraints contradict each other | Console log "Unable to simultaneously satisfy constraints", one constraint broken, not one you chose | Symbolic breakpoint `UIViewAlertForUnsatisfiableConstraints`, constraint identifiers |

When required constraints conflict, UIKit breaks one of them to recover and logs the full set. Which one it breaks is an implementation detail, so the layout may look fine on one device and wrong on another. Treat every such log as a bug.

Reading the log: each line is `<NSLayoutConstraint:0x... UILabel:0x....leading == UIView:0x....leading + 16 (active)>`. Three habits make it readable:

- Give constraints an `identifier` and views an `accessibilityIdentifier`; both appear in the log.
- Look for `NSAutoresizingMaskLayoutConstraint` entries: almost always a view where you forgot `translatesAutoresizingMaskIntoConstraints = false`.
- Look for `UIView-Encapsulated-Layout-Height` or `-Width`: the size the table or collection view imposed on a cell, conflicting with your required vertical chain. Lower one constraint in the chain to 999.

### `translatesAutoresizingMaskIntoConstraints`

Views created in code default this to `true`. UIKit then converts the view's frame and autoresizing mask into constraints (`NSAutoresizingMaskLayoutConstraint`) that fix its position and size. Add your own constraints on top and you get conflicts. Set it to `false` on every view **you** position with constraints. Leave it alone on views positioned by someone else: a controller's root view, a cell's `contentView`, and views managed by a stack view (the stack view sets it for you).

### Anchors and layout guides

`NSLayoutAnchor` (iOS 9+) builds constraints with type safety. `NSLayoutXAxisAnchor`, `NSLayoutYAxisAnchor` and `NSLayoutDimension` cannot be mixed, so `view.leadingAnchor.constraint(equalTo: other.topAnchor)` does not compile. Prefer `leading`/`trailing` over `left`/`right` so layouts flip in right-to-left languages.

`UILayoutGuide` is an invisible rectangle that takes part in layout without being a view: no layer, no rendering, no events. Use guides instead of "spacer views". The system ones are on every view:

| Guide | Area |
|---|---|
| `safeAreaLayoutGuide` | Not covered by bars, notch, home indicator, or `additionalSafeAreaInsets` |
| `layoutMarginsGuide` | Inside the view's layout margins |
| `readableContentGuide` | Comfortable line length for text |
| `keyboardLayoutGuide` (iOS 15+) | The space the keyboard takes, animated with it |

### Stack views

`UIStackView` generates and maintains constraints for its `arrangedSubviews` along one axis. `axis`, `spacing`, `setCustomSpacing(_:after:)`, `distribution` (`fill`, `fillEqually`, `fillProportionally`, `equalSpacing`, `equalCentering`) and `alignment` (`fill`, `leading`, `center`, `firstBaseline` and others) cover most rows and columns. Hiding an arranged subview removes it from the layout, and setting `isHidden` inside an animation block animates the collapse. Before iOS 14 a stack view was non-rendering (`backgroundColor` was ignored); since iOS 14 it can have a background. Stack views are still Auto Layout underneath, so a deeply nested stack in a cell has the cost of all the constraints it generates.

### Self-sizing cells

- **Table views**: `rowHeight` is `UITableView.automaticDimension` by default. The cell's height comes from an unbroken chain of constraints from the top of `contentView` to the bottom. Set a reasonable `estimatedRowHeight` so the scroll indicator and content size are close before rows are measured.
- **Collection views with compositional layout**: give items and groups `.estimated(…)` heights. The layout asks each cell for its preferred size via `preferredLayoutAttributesFitting(_:)`, which by default runs Auto Layout on the content view with `systemLayoutSizeFitting`.
- **Resizing a visible cell** (iOS 16+): `selfSizingInvalidation` on table and collection views (`.enabled` by default, `.enabledIncludingConstraints` to react to constraint changes automatically). A cell calls `invalidateIntrinsicContentSize()` and the list animates the new size, without the old `beginUpdates()`/`endUpdates()` trick.

### `updateConstraints`: when to use it

Apple's guidance is to change constraints right where the change happens (in an action or a property observer) and to use `updateConstraints()` only when batching many changes there is measurably faster. If you override it: change constraints in place, never remove and recreate all of them, and call `super.updateConstraints()` last. Trigger it with `setNeedsUpdateConstraints()`. A view that creates constraints only in `updateConstraints` must override `requiresConstraintBasedLayout` to return `true`.

### Performance

- **Constraint churn** is the main cost: removing all constraints and adding new ones on every update (common in cells' `configure` methods and in `updateConstraints`). Create constraints once; change `constant`, or keep two sets and swap with `activate`/`deactivate`.
- **Activate in batches** with `NSLayoutConstraint.activate([...])`. It finds the right common ancestor for each constraint and adds them in one go instead of one engine update per constraint.
- **Text measurement** is expensive: every `UILabel` intrinsic size requires laying out its text. Avoid needless `systemLayoutSizeFitting` calls and cache heights for complex static content.
- **Keep subtrees independent.** Constraints that tie a cell's content to something outside the cell make the engine solve bigger systems.
- Measure with the Time Profiler: look for `NSISEngine` and `-[UIView(AdditionalLayoutSupport) updateConstraints]` frames during scrolling.

### Auto Layout versus manual frames versus SwiftUI layout

| | Auto Layout | Manual frames in `layoutSubviews` | SwiftUI layout |
|---|---|---|---|
| Model | Global constraint system solved by Cassowary | You compute every frame | Parent proposes a size, child chooses, parent places |
| Expressiveness | Relationships, priorities, inequalities | Anything you can compute | Stacks, grids, `Layout` protocol |
| Cost | Solver overhead, grows with connected constraints | Cheapest at runtime | Cheap single pass, caches |
| Debuggability | Logs, ambiguity tools | Plain code, but every case is yours | Layout is local and predictable |
| Localisation, Dynamic Type | Mostly automatic | Manual work | Automatic |
| Good for | Most screens and cells | Very hot paths (complex cells, text layout engines), custom collection layouts | New screens |

> [!SENIOR]
> A pragmatic team rule: Auto Layout by default, manual frames for the one or two cell types that dominate a feed if profiling proves the solver is the bottleneck, and SwiftUI for new screens. Write it down, because mixed approaches inside one screen are where most layout bugs come from.

### The keyboard layout guide

Before iOS 15 keyboard avoidance meant observing `keyboardWillShowNotification`, converting the end frame into the view's coordinates, changing a bottom constraint and animating with the keyboard's duration and curve. iOS 15 added `keyboardLayoutGuide` on every view. Constrain content's bottom to `view.keyboardLayoutGuide.topAnchor` and UIKit tracks the keyboard, including its animation, the iPad floating and undocked keyboards (with `followsUndockedKeyboard = true`) and hardware keyboards. When the keyboard is hidden the guide's top sits at the bottom of the safe area.

## Code examples

### A row with correct truncation priorities

```swift
import UIKit

final class PriceRowView: UIView {
    let titleLabel = UILabel()
    let priceLabel = UILabel()

    override init(frame: CGRect) {
        super.init(frame: frame)
        titleLabel.numberOfLines = 1
        titleLabel.font = .preferredFont(forTextStyle: .body)
        titleLabel.adjustsFontForContentSizeCategory = true
        priceLabel.font = .monospacedDigitSystemFont(ofSize: 17, weight: .semibold)

        // The price keeps its natural width and the title truncates first. Extra space goes into the >= gap.
        priceLabel.setContentHuggingPriority(.required, for: .horizontal)
        priceLabel.setContentCompressionResistancePriority(.required, for: .horizontal)
        titleLabel.setContentHuggingPriority(.defaultLow, for: .horizontal)
        titleLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

        for label in [titleLabel, priceLabel] {
            label.translatesAutoresizingMaskIntoConstraints = false
            addSubview(label)
        }
        NSLayoutConstraint.activate([
            titleLabel.leadingAnchor.constraint(equalTo: layoutMarginsGuide.leadingAnchor),
            titleLabel.firstBaselineAnchor.constraint(equalTo: priceLabel.firstBaselineAnchor),
            priceLabel.leadingAnchor.constraint(greaterThanOrEqualToSystemSpacingAfter: titleLabel.trailingAnchor, multiplier: 1),
            priceLabel.trailingAnchor.constraint(equalTo: layoutMarginsGuide.trailingAnchor),
            priceLabel.topAnchor.constraint(equalTo: layoutMarginsGuide.topAnchor),
            priceLabel.bottomAnchor.constraint(equalTo: layoutMarginsGuide.bottomAnchor),
        ])
    }

    required init?(coder: NSCoder) { fatalError() }
}
```

### Two layouts swapped without churn

```swift
import UIKit

final class PlayerViewController: UIViewController {
    private let videoView = UIView()
    private let detailsView = UIView()
    private var portrait: [NSLayoutConstraint] = []
    private var landscape: [NSLayoutConstraint] = []

    override func viewDidLoad() {
        super.viewDidLoad()
        [videoView, detailsView].forEach {
            $0.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview($0)
        }
        let guide = view.safeAreaLayoutGuide
        let shared = [
            videoView.topAnchor.constraint(equalTo: guide.topAnchor),
            videoView.leadingAnchor.constraint(equalTo: guide.leadingAnchor),
            detailsView.trailingAnchor.constraint(equalTo: guide.trailingAnchor),
            detailsView.bottomAnchor.constraint(equalTo: guide.bottomAnchor),
        ]
        portrait = [
            videoView.trailingAnchor.constraint(equalTo: guide.trailingAnchor),
            videoView.heightAnchor.constraint(equalTo: videoView.widthAnchor, multiplier: 9.0 / 16.0),
            detailsView.topAnchor.constraint(equalTo: videoView.bottomAnchor),
            detailsView.leadingAnchor.constraint(equalTo: guide.leadingAnchor),
        ]
        landscape = [
            videoView.bottomAnchor.constraint(equalTo: guide.bottomAnchor),
            videoView.widthAnchor.constraint(equalTo: guide.widthAnchor, multiplier: 0.65),
            detailsView.topAnchor.constraint(equalTo: guide.topAnchor),
            detailsView.leadingAnchor.constraint(equalTo: videoView.trailingAnchor),
        ]
        NSLayoutConstraint.activate(shared)
        registerForTraitChanges([UITraitVerticalSizeClass.self]) { (self: Self, _: UITraitCollection) in
            self.applyLayout()
        }
    }

    override func viewIsAppearing(_ animated: Bool) {
        super.viewIsAppearing(animated)
        applyLayout()
    }

    private func applyLayout() {
        let compactHeight = traitCollection.verticalSizeClass == .compact
        // Deactivate first so the two sets never coexist and conflict.
        NSLayoutConstraint.deactivate(compactHeight ? portrait : landscape)
        NSLayoutConstraint.activate(compactHeight ? landscape : portrait)
    }
}
```

### A custom view with an intrinsic size

```swift
import UIKit

final class TagView: UIView {
    private let label = UILabel()
    private let padding = UIEdgeInsets(top: 4, left: 10, bottom: 4, right: 10)

    var text: String? {
        didSet {
            label.text = text
            invalidateIntrinsicContentSize() // the natural size changed: tell the engine
        }
    }

    override var intrinsicContentSize: CGSize {
        let size = label.intrinsicContentSize
        return CGSize(width: size.width + padding.left + padding.right,
                      height: size.height + padding.top + padding.bottom)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        label.frame = bounds.inset(by: padding) // manual frame inside, Auto Layout outside
        layer.cornerRadius = bounds.height / 2
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        addSubview(label)
        setContentHuggingPriority(.required, for: .horizontal)
    }

    required init?(coder: NSCoder) { fatalError() }
}
```

### Keyboard avoidance in one constraint

```swift
import UIKit

final class ChatViewController: UIViewController {
    private let composer = UIView()
    private let messages = UITableView()

    override func viewDidLoad() {
        super.viewDidLoad()
        [messages, composer].forEach {
            $0.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview($0)
        }
        view.keyboardLayoutGuide.followsUndockedKeyboard = true
        NSLayoutConstraint.activate([
            messages.topAnchor.constraint(equalTo: view.topAnchor),
            messages.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            messages.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            messages.bottomAnchor.constraint(equalTo: composer.topAnchor),
            composer.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            composer.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            // Moves with the keyboard, animated; sits on the safe area when the keyboard is hidden.
            composer.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
        ])
    }
}
```

### Making the conflict log readable

```swift
let height = card.heightAnchor.constraint(equalToConstant: 120)
height.identifier = "card.fixedHeight"
card.accessibilityIdentifier = "promoCard"
height.isActive = true
// The log now prints "card.fixedHeight" and "promoCard" instead of bare addresses.
```

## Pitfalls and interview traps

> [!TRAP]
> "I added constraints but the view is at the top left with zero size." Almost always `translatesAutoresizingMaskIntoConstraints` is still `true` (you get a conflict log) or the layout is ambiguous (no log, just a wrong frame). Check the log first, then `hasAmbiguousLayout`.

> [!TRAP]
> "Content hugging stops a view from shrinking." Hugging resists *growing* beyond the intrinsic size; compression resistance resists *shrinking*. Mixing them up is the most common Auto Layout interview mistake.

> [!WARNING]
> Don't change a constraint's priority from required to optional (or back) while it is installed. Apple's documentation says that this throws an exception. Up to iOS 12 it did; current versions accept the change without a word. Create it with the final priority, or deactivate it before changing.

> [!WARNING]
> Removing and recreating constraints in a cell's `configure` method on every reuse is constraint churn. It is the most common Auto Layout performance bug in feeds. Create once, then change constants or toggle `isActive`.

> [!TRAP]
> "The self-sizing cell log shows `UIView-Encapsulated-Layout-Height`, so Auto Layout is broken." The table gave the cell another height than your required vertical chain asks for: the default 44 points before the cell was measured, or one extra point for the separator (iOS 26 and 27). Lower the priority of one vertical constraint (for example the bottom) to 999 so the table's height wins without a log.

> [!TRAP]
> "Multiplier can be changed later." `multiplier` is read-only. To change it, deactivate the constraint and create a new one, or express the ratio with a layout guide or constant instead.

## Interview questions

### Q1. What is a constraint, mathematically?

It is a linear equation or inequality between two layout attributes: `item1.attribute relation multiplier × item2.attribute + constant`, where the relation is `==`, `<=` or `>=`, plus a priority from 1 to 1000. The unknowns are the views' positions and sizes. A layout is the solution of the whole set of constraints in a window. Required constraints (1000) must hold; optional ones are satisfied as closely as possible, with higher priorities winning. Thinking of it as equations explains everything else: ambiguity is too few equations, unsatisfiable is contradictory equations, and priorities are weights in an optimisation.

### Q2. What is Cassowary and why does it matter to you as an app developer?

Cassowary is an incremental constraint-solving algorithm based on the simplex method. UIKit's engine uses it to find frames that satisfy all required constraints and minimise the weighted error of optional ones. It matters because it is incremental: changing a constant updates the current solution cheaply, while removing and adding constraints forces more work. The cost of an edit depends on how many constraints are connected to it. So you design for performance by creating constraints once, changing constants, keeping subtrees independent, and avoiding constraint churn in cells.

### Q3. Explain content hugging and compression resistance with an example.

Both come from the intrinsic content size. Hugging is an optional `size <= intrinsic` constraint ("do not grow"), default priority 250. Compression resistance is `size >= intrinsic` ("do not shrink"), default 750. With a title label and a price label in one row: if there is extra space, the label with lower hugging stretches; if there is too little, the label with lower compression resistance shrinks and truncates. For a price that must always be fully visible, raise its hugging and compression resistance above the title's. Both labels default to the same priorities, so without changing them the layout is ambiguous about which one truncates, and the result can differ between runs.

### Q4. What is the difference between an ambiguous and an unsatisfiable layout, and how do you debug each?

Ambiguous means there are not enough constraints, so several solutions exist; the engine picks one, and views end up in odd places with no log. Debug it with `view.hasAmbiguousLayout`, `exerciseAmbiguityInLayout()` (which flips between valid solutions so you can see what is free), or the purple runtime warnings in Xcode's view debugger. Unsatisfiable means required constraints contradict each other; UIKit logs "Unable to simultaneously satisfy constraints" and breaks one that you do not control. Debug with a symbolic breakpoint on `UIViewAlertForUnsatisfiableConstraints`, constraint identifiers and view accessibility identifiers in the log, and by looking for autoresizing mask and encapsulated layout constraints in the list.

### Q5. What does `translatesAutoresizingMaskIntoConstraints` do, and when should you not set it to `false`?

When `true` (the default for views made in code), UIKit converts the view's frame and autoresizing mask into constraints that pin its position and size. If you then add your own constraints, they conflict. Set it to `false` on every view you lay out with constraints. Do not set it on views whose frame someone else manages: a view controller's root view (its parent or window sets the frame), a cell's `contentView`, and a stack view's arranged subviews (the stack view handles them). Storyboard and nib views have it set to `false` automatically when you add constraints in Interface Builder.

### Q6. Describe the update constraints, layout and display passes.

They run in order during the commit phase of each frame. The update constraints pass calls `updateConstraints()` on views that called `setNeedsUpdateConstraints()`, from leaf views up, because a parent's constraints can depend on children's intrinsic sizes. The layout pass runs top down: each view's `layoutSubviews` asks the engine for the solved values and sets its subviews' frames. The display pass calls `draw(_:)` on views marked with `setNeedsDisplay()`. Each pass is lazy and coalesced, so ten constraint changes in one run loop turn cost one solve and one layout. On iOS 26, `updateProperties()` runs before layout as well.

### Q7. When would you override `updateConstraints`, and what are the rules?

Rarely. Apple recommends changing constraints directly where the change happens. Override it only when you change many constraints at once and batching them in one place is measurably faster, or when the constraints depend on several properties that change together. Rules: change existing constraints in place instead of removing all and re-adding, call `super.updateConstraints()` as the last line, trigger it with `setNeedsUpdateConstraints()`, and if the view only creates constraints there, override `requiresConstraintBasedLayout` to return `true` so UIKit calls it at all. Never call `setNeedsUpdateConstraints()` from inside it.

### Q8. How do you animate a constraint change?

Change the constraint (its `constant`, or deactivate one set and activate another) before the block or at its start, then call `layoutIfNeeded()` on a common ancestor of every view that will move, inside `UIView.animate`. Changing the constraint only marks layout dirty; `layoutIfNeeded()` inside the block computes the new frames while the animation context is active, so each frame change becomes an animation. Calling `layoutIfNeeded()` once before the change flushes unrelated pending layout so it does not animate by accident. On iOS 26 you can pass `.flushUpdates` instead and change the constraint **inside** the block; UIKit flushes pending updates before the block without animating them, so a change made earlier would jump.

### Q9. How do self-sizing table and collection view cells work, and what usually breaks them?

The list asks each cell for its size by running Auto Layout on the cell's `contentView` with the width fixed and the height free (`systemLayoutSizeFitting` with a required horizontal and fitting-level vertical priority). That needs an unbroken vertical chain of constraints from the top of `contentView` to the bottom through views with known heights. Common breakages: constraints to the cell instead of `contentView`; a missing bottom constraint; a multiline label with `numberOfLines = 1`; content with no intrinsic height (an image view with no image and no height constraint); and conflicts with `UIView-Encapsulated-Layout-Height`, fixed by setting one vertical constraint to priority 999. From iOS 16, `selfSizingInvalidation` lets a visible cell resize itself by calling `invalidateIntrinsicContentSize()`.

### Q10. What are layout guides, and why are they better than spacer views?

A `UILayoutGuide` is a rectangle that participates in Auto Layout but is not a view: no layer, no rendering, no hit testing, no place in the responder chain. You add it with `addLayoutGuide(_:)` and constrain it like a view. Use guides to express equal spacing, centring groups of views or reserving space. Spacer views do the same job but cost a view and a layer, take part in hit testing, and clutter the view debugger. UIKit's own guides (`safeAreaLayoutGuide`, `layoutMarginsGuide`, `readableContentGuide`, `keyboardLayoutGuide`) are the main way to adapt to system chrome.

### Q11. What do `UIStackView`'s `distribution` modes do, and what does hiding an arranged subview do?

`fill` lets arranged views keep their intrinsic sizes and stretches or squeezes according to hugging and compression resistance. `fillEqually` makes them all the same size. `fillProportionally` sizes them in proportion to their intrinsic sizes. `equalSpacing` keeps natural sizes and puts equal gaps between them. `equalCentering` puts their centres at equal distances. Hiding an arranged subview removes it from the stack's layout (the stack deactivates its constraints and collapses the space), and wrapping `isHidden` in an animation block animates that collapse. To remove it permanently use `removeArrangedSubview` plus `removeFromSuperview`, because `removeArrangedSubview` alone keeps it as a subview.

### Q12. Why is constraint churn slow, and how do you avoid it in a feed?

Each removal and addition is an engine edit that can touch every connected constraint, and recreating constraint objects allocates and invalidates the cell's layout. A cell that removes all its constraints and adds new ones in `configure(with:)` does this for every cell on every scroll. Avoid it by building constraints once in the initialiser, changing `constant` for size or spacing changes, and keeping alternative layouts as pre-built arrays toggled with `NSLayoutConstraint.activate` and `deactivate`. Also prefer hiding views in a stack view over adding and removing them, use `activate` for batches, and keep the cell's constraints inside the cell.

### Q13. How did keyboard avoidance change with `keyboardLayoutGuide`?

Before iOS 15 you observed `keyboardWillShowNotification` and `keyboardWillHideNotification`, read the end frame, converted it to the view's coordinate space, adjusted a bottom constraint or scroll view insets, and animated with the duration and curve from the notification. Split view, floating iPad keyboards and hardware keyboards made this fragile. Since iOS 15 every view has `keyboardLayoutGuide`; constraining content to its `topAnchor` handles all of that, animated with the keyboard. With `followsUndockedKeyboard = true` it also tracks undocked and floating keyboards on iPad. For scroll views you may still want to adjust `contentInset` so the focused field can scroll above the keyboard.

### Q14. When would you choose manual frames over Auto Layout?

When profiling shows the solver is the bottleneck in a hot path, typically a complex feed cell that appears thousands of times, or a layout where every position is a simple function of the width (a custom grid, a chat bubble with computed text size). Manual layout in `layoutSubviews` is the cheapest option at runtime and very predictable, but you own everything Auto Layout gave you for free: right-to-left mirroring, Dynamic Type changes, safe area, and size calculation for self-sizing (`sizeThatFits`). A common hybrid is Auto Layout outside the cell and manual frames inside it, with heights computed off the main thread and cached.

### Q15. How does Auto Layout compare with SwiftUI's layout system, and how do they meet in a mixed app?

Auto Layout solves one global constraint system for the window; any constraint can relate any two views, which is powerful but makes cost and debugging non-local. SwiftUI's layout is a single, local negotiation: a parent proposes a size, the child picks its own size, the parent places it. There are no conflicts, only proposals, and it caches well. Where they meet: a `UIHostingController` view takes part in Auto Layout through its intrinsic size (set `sizingOptions = .intrinsicContentSize`, iOS 16+, so it updates when SwiftUI content changes), and a `UIViewRepresentable` reports its size to SwiftUI through `sizeThatFits(_:uiView:context:)` (iOS 16+) or the view's intrinsic size and hugging priorities. Most mixed-app layout bugs are at that seam, so a senior answer names it.

## Problem solving

### Problem 1: The badge that never shrinks

Design a header row containing a username label (can be long), a verified badge image that should sit right after the name, and a timestamp aligned to the trailing edge. When space runs out, only the username truncates; the badge stays glued to the name and the timestamp never truncates.

#### Solution

```swift
import UIKit

final class HeaderRow: UIView {
    let nameLabel = UILabel()
    let badge = UIImageView(image: UIImage(systemName: "checkmark.seal.fill"))
    let timeLabel = UILabel()

    override init(frame: CGRect) {
        super.init(frame: frame)
        for v in [nameLabel, badge, timeLabel] {
            v.translatesAutoresizingMaskIntoConstraints = false
            addSubview(v)
        }
        nameLabel.lineBreakMode = .byTruncatingTail
        nameLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        badge.setContentCompressionResistancePriority(.required, for: .horizontal)
        badge.setContentHuggingPriority(.required, for: .horizontal)
        timeLabel.setContentCompressionResistancePriority(.required, for: .horizontal)
        timeLabel.setContentHuggingPriority(.required, for: .horizontal)

        NSLayoutConstraint.activate([
            nameLabel.leadingAnchor.constraint(equalTo: leadingAnchor),
            nameLabel.topAnchor.constraint(equalTo: topAnchor),
            nameLabel.bottomAnchor.constraint(equalTo: bottomAnchor),
            badge.leadingAnchor.constraint(equalTo: nameLabel.trailingAnchor, constant: 4),
            badge.centerYAnchor.constraint(equalTo: nameLabel.centerYAnchor),
            // Inequality: the gap can grow, so the badge stays next to the name.
            timeLabel.leadingAnchor.constraint(greaterThanOrEqualTo: badge.trailingAnchor, constant: 8),
            timeLabel.trailingAnchor.constraint(equalTo: trailingAnchor),
            timeLabel.firstBaselineAnchor.constraint(equalTo: nameLabel.firstBaselineAnchor),
        ])
    }

    required init?(coder: NSCoder) { fatalError() }
}
```

The key is the `>=` constraint between the badge and the timestamp: extra space goes into that gap instead of stretching the name label (which would push the badge away from the text). Required compression resistance on the badge and timestamp, and low on the name, decides who truncates.

### Problem 2: Read the log and fix it

You see this in the console when a cell appears. What is wrong and how do you fix it?

```bash
Unable to simultaneously satisfy constraints.
(
    "<NSLayoutConstraint:0x600 UIImageView:0x7f1.height == 200 (active)>",
    "<NSLayoutConstraint:0x601 V:|-(12)-[UIImageView:0x7f1] (active, names: '|':UITableViewCellContentView:0x7f0 )>",
    "<NSLayoutConstraint:0x602 V:[UIImageView:0x7f1]-(12)-| (active, names: '|':UITableViewCellContentView:0x7f0 )>",
    "<NSLayoutConstraint:0x603 'UIView-Encapsulated-Layout-Height' UITableViewCellContentView:0x7f0.height == 44 (active)>"
)
Will attempt to recover by breaking constraint
<NSLayoutConstraint:0x600 UIImageView:0x7f1.height == 200 (active)>
```

#### Solution

The vertical chain requires the content view to be 12 + 200 + 12 = 224 points tall, but the cell was laid out before the table had measured it, for example by a `layoutIfNeeded()` in `cellForRowAt`. Until then it has the default height of a new cell, 44 points, and `UIView-Encapsulated-Layout-Height` is required too. The cell is measured and resized right after, but the log appears and you do not control which constraint is broken. Fix it by making one constraint in the chain slightly optional so the table's height can win without a conflict:

```swift
let height = imageView.heightAnchor.constraint(equalToConstant: 200)
height.priority = UILayoutPriority(999) // satisfied once the real height is applied
height.identifier = "cell.image.height"
height.isActive = true
```

The same fix covers a log that says `height == 225`: on iOS 26 and 27 a table with separators makes the cell one point taller than your chain, and a required chain then conflicts for good. Also set a realistic `estimatedRowHeight` (around 224), which reduces jumpy scroll indicators. If the cell stays 44 points tall, the table is not self-sizing at all: check that `rowHeight` is `automaticDimension` and that the delegate does not return a fixed height.

### Problem 3: An expandable description cell

A cell shows a description limited to 3 lines and a "More" button. Tapping it expands to the full text with animation, and the collection view resizes the cell smoothly. Target iOS 16+.

#### Solution

```swift
import UIKit

final class DescriptionCell: UICollectionViewListCell {
    private let body = UILabel()
    private let toggle = UIButton(configuration: .plain())
    var onToggle: (() -> Void)?

    private(set) var isExpanded = false {
        didSet {
            body.numberOfLines = isExpanded ? 0 : 3
            toggle.configuration?.title = isExpanded ? "Less" : "More"
            invalidateIntrinsicContentSize() // iOS 16+: the list re-measures and animates
        }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        body.numberOfLines = 3
        body.font = .preferredFont(forTextStyle: .body)
        body.adjustsFontForContentSizeCategory = true
        toggle.configuration?.title = "More"
        toggle.addAction(UIAction { [weak self] _ in self?.onToggle?() }, for: .primaryActionTriggered)

        let stack = UIStackView(arrangedSubviews: [body, toggle])
        stack.axis = .vertical
        stack.alignment = .leading
        stack.spacing = 4
        stack.translatesAutoresizingMaskIntoConstraints = false
        contentView.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: contentView.layoutMarginsGuide.topAnchor),
            stack.leadingAnchor.constraint(equalTo: contentView.layoutMarginsGuide.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: contentView.layoutMarginsGuide.trailingAnchor),
            stack.bottomAnchor.constraint(equalTo: contentView.layoutMarginsGuide.bottomAnchor),
        ])
    }

    required init?(coder: NSCoder) { fatalError() }

    func configure(text: String, expanded: Bool) {
        body.text = text
        isExpanded = expanded
    }
}
```

The expanded state must live in the controller's model (a `Set` of expanded IDs), not only in the cell, because cells are reused. `onToggle` updates that set and calls `configure` on the visible cell (or reconfigures the item through the diffable data source). With the collection view's `selfSizingInvalidation` at its default `.enabled`, `invalidateIntrinsicContentSize()` makes the layout re-measure the cell and animate the height change. Before iOS 16 you would call `collectionView.collectionViewLayout.invalidateLayout()` inside a `performBatchUpdates` block instead.

## Recap

- A constraint is `item1.attr relation multiplier × item2.attr + constant` at a priority from 1 to 1000.
- Cassowary solves required constraints exactly and optional ones by weighted error, incrementally; changing constants is cheap, churn is not.
- Passes: update constraints (leaf up), layout (root down), display; all lazy and coalesced.
- Hugging resists growing (default 250), compression resistance resists shrinking (default 750).
- Ambiguous means too few constraints (no log); unsatisfiable means contradictions (log, one constraint broken).
- Set `translatesAutoresizingMaskIntoConstraints = false` on views you constrain, not on root views, content views or arranged subviews.
- Use layout guides instead of spacer views; `keyboardLayoutGuide` (iOS 15+) replaces keyboard notifications.
- Self-sizing needs an unbroken vertical chain; lower one constraint to 999 to avoid encapsulated height conflicts; iOS 16 `selfSizingInvalidation` resizes live cells.
- Animate constraints with `layoutIfNeeded()` on a common ancestor inside the block, or change them inside a `.flushUpdates` block on iOS 26.
