---
title: View Controller Lifecycle & Containment
summary: Every UIViewController callback from loadView to deinit, what is valid in each, how presentations and child controllers change the order, and traits, safe areas and margins.
level: core
tags: [uikit, view-controller, lifecycle, containment, traits, safe-area, observation]
checked: 2026-12-23
---

## Overview

The crash report points at a line that only sets a background colour.

```text
Fatal error: Unexpectedly found nil while implicitly unwrapping an Optional value

TripViewController.viewDidLoad()
-[UIViewController loadViewIfRequired]
-[UIViewController view]
TripCoordinator.showTrip(_:)      // screen.view.backgroundColor = .systemBackground
```

The coordinator creates the screen, sets the colour, and assigns `screen.trip = trip` on the next line. Until last week those two lines were in the other order, and nobody expected the order to matter. But the first read of `view` builds the view and runs `viewDidLoad` immediately, inside that line, and `viewDidLoad` uses `trip`, which is still `nil`.

"Set up views in `viewDidLoad`, refresh data in `viewWillAppear`" is the junior answer on this topic. A senior answer explains *what state the view is in* at each callback: is it in a window, does it have its final size, are its traits current, is the transition coordinator available, and how many times can the callback fire.

Interviewers check four things:

1. You know the view is **lazy** and what touching `view` too early does.
2. You know **appearance callbacks are not balanced** in every case (interactive pops, sheets, cancelled transitions) and do not hang critical logic on them.
3. You can use **containment** correctly, which is the basis of every custom container, coordinator and SwiftUI bridge.
4. You know the modern additions: `viewIsAppearing` (back-deployed to iOS 13), trait change registration (iOS 17), automatic trait tracking (iOS 18) and the `updateProperties()` step with automatic observation tracking (iOS 26).

## How it works under the hood

### The view is created lazily

`UIViewController.view` is a getter with a side effect. The first read calls `loadView()`, which creates the view (from a nib or storyboard if one is configured, otherwise a plain `UIView`), and then calls `viewDidLoad()`. Nothing about the view exists before that.

```mermaid
flowchart TD
  A["init: no view yet"] --> B["first read of vc.view"]
  B --> C["loadView: create or load the root view"]
  C --> D["viewDidLoad: once per loaded view"]
  D --> E["viewWillAppear: before the transition"]
  E --> F["view added to the window hierarchy"]
  F --> G["traits updated, superview lays out the view"]
  G --> H["viewIsAppearing: traits and geometry are accurate"]
  H --> I["updateProperties then viewWillLayoutSubviews, layoutSubviews, viewDidLayoutSubviews"]
  I --> J["transition animates"]
  J --> K["viewDidAppear"]
  K --> L["viewWillDisappear"]
  L --> M["viewDidDisappear"]
  M --> E
  M --> N["deinit when the last strong reference goes"]
```

Useful related API:

| API | What it does |
|---|---|
| `isViewLoaded` | `true` once `loadView` has run. Does not load. |
| `viewIfLoaded` | The view or `nil`. Does not load. Use it in code that may run before the screen is shown. |
| `loadViewIfNeeded()` | Forces the load. Handy in tests to trigger `viewDidLoad`. |

Since iOS 6 UIKit no longer unloads views on memory warnings, so in practice `viewDidLoad` runs once per controller instance. `viewDidUnload` is long gone.

### What is true at each callback

| Callback | Called | In a window? | Final size? | Traits current? | Typical use |
|---|---|---|---|---|---|
| `loadView` | Once | No | No | No | Assign `view = MyRootView()`. Do not call `super` if you assign. |
| `viewDidLoad` | Once | No | No (nib size, screen-sized default view, or zero) | Not reliably | Build the hierarchy, constraints, bindings, one-time setup. |
| `viewWillAppear` | Every appearance | No | No | No | Alongside animations with `transitionCoordinator`, balanced registration. |
| `viewIsAppearing` | Every appearance | Yes | Yes | Yes | Geometry or trait dependent setup, scroll to selection. |
| `updateProperties` (iOS 26) | When invalidated | Usually | Not needed | Yes | Text, colours, visibility from model data. |
| `viewWillLayoutSubviews` / `viewDidLayoutSubviews` | Many times | Usually | Yes | Yes | Manual frame work after Auto Layout. Must be idempotent. |
| `viewDidAppear` | Every appearance | Yes | Yes | Yes | Start animations, analytics "screen shown", become first responder. |
| `viewWillDisappear` | Every disappearance | Yes | Yes | Yes | Save edits, end editing, alongside animations. |
| `viewDidDisappear` | Every disappearance | No | | | Stop timers, pause video, unregister. |
| `deinit` | Once | | | | Last cleanup. Proof there is no retain cycle. |

### `viewWillAppear` versus `viewIsAppearing`

`viewWillAppear` runs **before the view is added to the window**. At that moment the view's `window` is `nil`, the trait collection may still be the one it had last time (or a default one), and the size is not final. Code that reads `view.bounds`, `safeAreaInsets` or `traitCollection.horizontalSizeClass` there gets stale values, which is the classic "the layout is wrong on first appearance only" bug.

`viewIsAppearing(_:)` was introduced with the iOS 17 SDK and is **back-deployed to iOS 13**. UIKit calls it once per appearance, after the view has been added to the hierarchy, after the superview has laid it out and after traits were updated. Both callbacks run inside the **same `CATransaction`**, so anything you change in `viewIsAppearing` is visible in the very first frame of the transition, exactly as if you had done it in `viewWillAppear`. There is no flash.

Use `viewWillAppear` only for two things: adding alongside animations to `transitionCoordinator` (they must be registered before the transition starts), and balanced work that does not depend on geometry or traits, such as registering for notifications that you unregister in `viewDidDisappear`.

One limit: at `viewIsAppearing` the controller's **root view** has its final size, but on a first appearance its subviews have not been laid out yet (that layout pass comes next). If you need a subview's frame there, call `view.layoutIfNeeded()` first.

> [!NOTE]
> Before `viewIsAppearing` existed, the usual workaround was a "did lay out first time" flag in `viewDidLayoutSubviews`. That callback runs many times, during rotation, keyboard changes and sheet resizing, so the flag pattern was fragile. `viewIsAppearing` is called exactly once per appearance and even if no layout is needed.

### Layout callbacks run many times

`viewWillLayoutSubviews` and `viewDidLayoutSubviews` are not lifecycle events. UIKit calls them just before and just after the root view's `layoutSubviews`, which runs whenever the root view is marked as needing layout: on appearance, rotation, size class changes, sheet detent changes, safe area changes, keyboard changes if you use the keyboard layout guide, and when a constraint change affects its direct subviews. Anything you do there must be cheap and **idempotent**. Never add subviews or constraints there.

One subtle point: the root view's `layoutSubviews` gives subviews their frames, but each subview runs its own `layoutSubviews` afterwards, during the same layout pass. So in `viewDidLayoutSubviews` your direct subviews have final frames, but their descendants may not be laid out yet.

### iOS 26: the update pass, `updateProperties()` and observation tracking

iOS 26 added a step to UIKit's top-down update pass on both `UIView` and `UIViewController`:

1. Trait collections update.
2. `updateProperties()` runs, if properties were invalidated.
3. `layoutSubviews()` (and for controllers `viewWillLayoutSubviews` / `viewDidLayoutSubviews`) runs, if layout was invalidated.
4. The display pass runs `draw(_:)` for views that need display.
5. The frame is committed and presented.

`updateProperties()` is for **non-geometric** updates: label text, colours, images, `isHidden`, badge values. You invalidate it with `setNeedsUpdateProperties()` and force it with `updatePropertiesIfNeeded()`. Keeping those changes out of `layoutSubviews` avoids layout passes for changes that do not move anything.

The bigger change is **automatic observation tracking**. If you read properties of an `@Observable` model inside `updateProperties()`, `layoutSubviews()`, `viewWillLayoutSubviews()`, `updateConstraints()`, `draw(_:)` or a cell's `configurationUpdateHandler`, UIKit records the dependency, the same way SwiftUI does for `body`. When one of those properties changes, UIKit invalidates the right step for you. On iOS 26 this is on by default; on iOS 18 you can enable it with the `UIObservationTrackingEnabled` Info.plist key (where `viewWillLayoutSubviews` is the tracked controller method, because `updateProperties` does not exist there).

iOS 26 also added the `.flushUpdates` animation option: `UIView.animate(withDuration:delay:options: .flushUpdates)` animates the property and layout updates caused by changes you make inside the block, so you no longer need the `layoutIfNeeded()` dance for constraint or observable-driven animations.

> [!SENIOR]
> This makes a unidirectional UIKit architecture much cheaper: an `@Observable` store, controllers that only *read* it in `updateProperties`, and no Combine bindings or delegate fan-out to keep views in sync. When migrating a large UIKit codebase, you can adopt it screen by screen because the tracking is scoped to the methods where you read the model.

### Disappearance and the flags that say why

`viewWillDisappear` and `viewDidDisappear` fire for many reasons: a push covered the screen, the controller was popped, a full-screen modal covered it, the user switched tabs. Four flags tell you why:

| Flag | Meaning |
|---|---|
| `isMovingToParent` | Being added to a container (pushed, embedded) in this transition. |
| `isMovingFromParent` | Being removed from a container (popped, removed) in this transition. |
| `isBeingPresented` | Being presented modally in this transition. |
| `isBeingDismissed` | Being dismissed in this transition. |

A common pattern: `if isMovingFromParent || isBeingDismissed { cancelWork() }` in `viewWillDisappear`. Two cautions: the transition can still be cancelled (see below), and when a whole modal navigation stack is dismissed the flag is set on the navigation controller, so also check `navigationController?.isBeingDismissed`.

### Unbalanced callbacks: interactive pop and sheets

An interactive back swipe starts a transition. When the user starts swiping on B (pushed over A): B gets `viewWillDisappear`, A gets `viewWillAppear`. If the user lets go early and the pop is **cancelled**, A gets `viewWillDisappear` and `viewDidDisappear`, and B gets `viewWillAppear` and `viewDidAppear`. So a `viewWillDisappear` is not a promise that the view will disappear, and `viewWillAppear` can fire without a matching `viewDidAppear` on the same controller. Put "the screen is gone" logic in `viewDidDisappear`, or better, use the transition coordinator:

```swift
override func viewWillDisappear(_ animated: Bool) {
    super.viewWillDisappear(animated)
    let isLeaving = isMovingFromParent // only reliable inside the disappear callbacks
    transitionCoordinator?.animate(alongsideTransition: nil) { [viewModel] context in
        guard isLeaving, !context.isCancelled else { return }
        viewModel.discardDraft()
    }
}
```

### Presentations change which callbacks the presenter gets

Since iOS 13 the default `modalPresentationStyle` is `.automatic`, which resolves to `.pageSheet` for most controllers. That has a lifecycle consequence many people miss: **with a sheet, the presenter's view stays in the window**, so the presenter gets no `viewWillDisappear` / `viewDidDisappear` when the sheet appears, and no `viewWillAppear` / `viewDidAppear` when it goes away.

| Presented style | Presenter view removed? | Presenter gets disappear callbacks? | Presenter gets appear callbacks on dismiss? |
|---|---|---|---|
| `.fullScreen` | Yes, after the transition | Yes | Yes |
| `.pageSheet`, `.formSheet`, `.automatic` | No | No | No |
| `.overFullScreen`, `.overCurrentContext` | No | No | No |
| `.popover` (regular width) | No | No | No |
| `.custom` | Only if `shouldRemovePresentersView` returns `true` | Same as left | Same as left |

So "refresh the list in `viewWillAppear` when the edit sheet closes" silently breaks when someone changes the presentation style. The robust fixes are: an explicit completion callback or delegate from the presented screen, a shared observable model the presenter reads, or `UIAdaptivePresentationControllerDelegate`, which tells you about swipe-to-dismiss:

| Delegate method | When |
|---|---|
| `presentationControllerShouldDismiss(_:)` | Ask whether a swipe may dismiss. |
| `presentationControllerDidAttemptToDismiss(_:)` | The user swiped but dismissal is blocked (`isModalInPresentation == true`, or `ShouldDismiss` returned `false`): show "discard changes?". |
| `presentationControllerWillDismiss(_:)` | Swipe dismissal started. Can still be cancelled. |
| `presentationControllerDidDismiss(_:)` | Swipe dismissal finished. **Not** called for programmatic `dismiss`. |

### Order with child controllers

When a container appears, UIKit calls the container's callback first and then forwards it to each child (as long as `shouldAutomaticallyForwardAppearanceMethods` is `true`, the default). For a navigation push from A to B the usual order is:

```mermaid
sequenceDiagram
  participant A as A, the visible controller
  participant B as B, being pushed
  Note over B: viewDidLoad when B.view is first read
  A->>A: viewWillDisappear
  B->>B: viewWillAppear
  B->>B: viewIsAppearing, then layout
  Note over A,B: push animation runs
  A->>A: viewDidDisappear
  B->>B: viewDidAppear
```

Presenting full screen has the same shape: both "will" callbacks before the animation, both "did" callbacks after it. Do not depend on which of the two "did" callbacks comes first. For containment you build yourself, a child added before the container appears simply gets the container's callbacks forwarded. If you add or remove a child's view while the container is visible, UIKit sends the callbacks as a non-animated change: `viewWillAppear` or `viewWillDisappear` inside that call, `viewDidAppear` or `viewDidDisappear` a moment later, on the next turn of the run loop. To make them bracket your own animation, use `transition(from:to:duration:options:animations:completion:)`, or turn automatic forwarding off and call `beginAppearanceTransition(_:animated:)` / `endAppearanceTransition()` yourself.

### The containment API

Containment exists so UIKit can route lifecycle callbacks, trait changes, rotation, safe area, status bar and accessibility through the controller tree. Adding a child's view without adding the child controller ("view controller view stealing") leaves the child with no parent, so appearance callbacks are unreliable, and navigation, safe area and status bar support break.

The add and remove sequences are not symmetric, because `addChild` calls `willMove(toParent:)` for you and `removeFromParent` calls `didMove(toParent: nil)` for you:

| Step | Add | Remove |
|---|---|---|
| 1 | `addChild(child)` (calls `child.willMove(toParent: self)`) | `child.willMove(toParent: nil)` |
| 2 | `view.addSubview(child.view)` plus constraints | `child.view.removeFromSuperview()` |
| 3 | `child.didMove(toParent: self)` | `child.removeFromParent()` (calls `child.didMove(toParent: nil)`) |

Container controllers can also customise what children inherit: `traitOverrides` on the child (iOS 17+; it replaces the deprecated `setOverrideTraitCollection(_:forChild:)`), `childForStatusBarStyle`, `childForHomeIndicatorAutoHidden`, and `additionalSafeAreaInsets` on the child.

### Trait collections and trait change registration

A `UITraitCollection` describes the environment: size classes, user interface style (dark mode), display scale, content size category (Dynamic Type), layout direction, accessibility contrast, idiom. Traits flow down the hierarchy: window scene, window, then views and view controllers. Since iOS 17 a view controller inherits from its **view's superview**, not directly from its parent controller, which is why its traits are only up to date once its view is in the hierarchy.

- **Before iOS 17**, you overrode `traitCollectionDidChange(_:)`, which fired for any trait change and needed manual comparisons. It is deprecated in iOS 17.
- **iOS 17** made traits more flexible: `registerForTraitChanges(_:handler:)` (or target-action form) observes only the traits you list; `traitOverrides` lets any view or controller override traits for its subtree; and you can define **custom traits** with `UITraitDefinition`, which can also bridge to a SwiftUI environment value.
- **iOS 18** added **automatic trait tracking**: if you read a trait inside `layoutSubviews`, `updateConstraints`, `draw(_:)`, `viewWillLayoutSubviews` and similar update methods, UIKit invalidates the right step when that trait changes. No registration needed.

```mermaid
flowchart TD
  S["UIWindowScene traits"] --> W["UIWindow"]
  W --> R["root view controller"]
  R --> RV["root view"]
  RV --> C["child view controller, can receive traitOverrides"]
  C --> CV["child view"]
  CV --> SV["subviews inherit, or override with traitOverrides"]
```

### Safe areas and layout margins

**Safe area** is the part of the view not covered by system or container chrome: status bar, home indicator, notch or Dynamic Island, navigation and tab bars, and anything a parent adds with `additionalSafeAreaInsets`.

- `safeAreaInsets` and `safeAreaLayoutGuide` on every view (iOS 11+).
- `viewSafeAreaInsetsDidChange()` on controllers, `safeAreaInsetsDidChange()` on views.
- `additionalSafeAreaInsets` on a controller: how a container says "I draw a toolbar over the bottom 60 points of my child".
- `UIScrollView.contentInsetAdjustmentBehavior` decides how a scroll view converts the safe area into `adjustedContentInset`.

**Layout margins** are padding *inside* the safe area: `directionalLayoutMargins` (leading and trailing, so right-to-left languages work), `layoutMarginsGuide`, `preservesSuperviewLayoutMargins`, `insetsLayoutMarginsFromSafeArea` (default `true`) and, on controllers, `systemMinimumLayoutMargins` with `viewRespectsSystemMinimumLayoutMargins`. `readableContentGuide` limits line length for text on wide screens.

## Code examples

### A programmatic controller that uses each callback for its job

```swift
import UIKit
import Observation

@Observable
final class ProfileModel {
    var name = ""
    var isPremium = false
    var selectedIndex: IndexPath?
}

final class ProfileViewController: UIViewController {
    private let model: ProfileModel
    private let rootView = ProfileView()

    init(model: ProfileModel) {
        self.model = model
        super.init(nibName: nil, bundle: nil)
        // Do not touch `view` here: it would call loadView before the caller finishes configuring us.
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    override func loadView() {
        view = rootView // no super.loadView(): we supply the view ourselves
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Profile"
        rootView.collectionView.delegate = self
    }

    override func viewIsAppearing(_ animated: Bool) {
        super.viewIsAppearing(animated)
        // Our size and traits are final here, so scrolling lands in the right place.
        if let index = model.selectedIndex {
            view.layoutIfNeeded() // subviews are not laid out yet on the first appearance
            rootView.collectionView.scrollToItem(at: index, at: .centeredVertically, animated: false)
        }
    }

    // iOS 26: reads of @Observable properties here are tracked automatically.
    override func updateProperties() {
        super.updateProperties()
        rootView.nameLabel.text = model.name
        rootView.badge.isHidden = !model.isPremium
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        Analytics.screenShown("profile") // only once the user can actually see it
    }
}

extension ProfileViewController: UICollectionViewDelegate {}

final class ProfileView: UIView { // addSubview calls and constraints omitted
    let nameLabel = UILabel()
    let badge = UIImageView(image: UIImage(systemName: "star.fill"))
    let collectionView = UICollectionView(frame: .zero, collectionViewLayout: UICollectionViewFlowLayout())
}

enum Analytics { static func screenShown(_ name: String) {} }
```

### A lifecycle logger you can drop into any project

```swift
import UIKit
import os

class LoggingViewController: UIViewController {
    private let log = Logger(subsystem: "app", category: "lifecycle")
    private var name: String { String(describing: type(of: self)) }

    override func viewDidLoad() { super.viewDidLoad(); log.debug("\(self.name, privacy: .public) viewDidLoad") }
    override func viewWillAppear(_ a: Bool) { super.viewWillAppear(a); log.debug("\(self.name, privacy: .public) viewWillAppear window=\(self.view.window != nil)") }
    override func viewIsAppearing(_ a: Bool) { super.viewIsAppearing(a); log.debug("\(self.name, privacy: .public) viewIsAppearing size=\(self.view.bounds.size.debugDescription)") }
    override func viewDidAppear(_ a: Bool) { super.viewDidAppear(a); log.debug("\(self.name, privacy: .public) viewDidAppear") }
    override func viewWillDisappear(_ a: Bool) {
        super.viewWillDisappear(a)
        log.debug("\(self.name, privacy: .public) viewWillDisappear movingFromParent=\(self.isMovingFromParent) dismissed=\(self.isBeingDismissed)")
    }
    override func viewDidDisappear(_ a: Bool) { super.viewDidDisappear(a); log.debug("\(self.name, privacy: .public) viewDidDisappear") }
    deinit { print("deinit \(type(of: self))") } // if this never prints after a pop, you have a leak
}
```

### Containment done properly

```swift
import UIKit

extension UIViewController {
    func embed(_ child: UIViewController, in container: UIView? = nil) {
        let host = container ?? view!
        addChild(child) // calls child.willMove(toParent: self)
        child.view.translatesAutoresizingMaskIntoConstraints = false
        host.addSubview(child.view)
        NSLayoutConstraint.activate([
            child.view.topAnchor.constraint(equalTo: host.topAnchor),
            child.view.bottomAnchor.constraint(equalTo: host.bottomAnchor),
            child.view.leadingAnchor.constraint(equalTo: host.leadingAnchor),
            child.view.trailingAnchor.constraint(equalTo: host.trailingAnchor),
        ])
        child.didMove(toParent: self)
    }

    func unembed() {
        guard parent != nil else { return }
        willMove(toParent: nil)
        view.removeFromSuperview()
        removeFromParent() // calls didMove(toParent: nil)
    }
}
```

### Observing only the traits you care about (iOS 17+)

```swift
import UIKit

final class ChartViewController: UIViewController {
    private let chart = ChartView()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.addSubview(chart)
        // Only fires for these two traits, unlike the deprecated traitCollectionDidChange.
        registerForTraitChanges(
            [UITraitUserInterfaceStyle.self, UITraitHorizontalSizeClass.self]
        ) { (self: Self, previous: UITraitCollection) in
            self.applyTraits()
        }
    }

    override func viewIsAppearing(_ animated: Bool) {
        super.viewIsAppearing(animated)
        applyTraits() // the handler runs only on changes, so set the initial state here
    }

    private func applyTraits() {
        chart.palette = traitCollection.userInterfaceStyle == .dark ? .dark : .light
        chart.isCompact = traitCollection.horizontalSizeClass == .compact
    }
}

final class ChartView: UIView {
    enum Palette { case light, dark }
    var palette: Palette = .light
    var isCompact = false
}
```

### A custom trait that a container pushes down

```swift
import UIKit

struct IsInCardTrait: UITraitDefinition {
    static let defaultValue = false
}

extension UITraitCollection {
    var isInCard: Bool { self[IsInCardTrait.self] }
}

extension UIMutableTraits {
    var isInCard: Bool {
        get { self[IsInCardTrait.self] }
        set { self[IsInCardTrait.self] = newValue }
    }
}

final class CardContainerViewController: UIViewController {
    func show(_ child: UIViewController) {
        child.traitOverrides.isInCard = true // every view under the child can read it
        embed(child)
    }
}

final class PriceLabel: UILabel {
    override func updateProperties() {
        super.updateProperties()
        // Reading a trait here registers for changes automatically (iOS 26; on iOS 18 register for the trait).
        font = traitCollection.isInCard ? .preferredFont(forTextStyle: .footnote) : .preferredFont(forTextStyle: .body)
    }
}
```

## Pitfalls and interview traps

> [!TRAP]
> "Reading `view.frame` in `viewDidLoad` gives the screen size." It gives a placeholder: the size from the nib, usually the full screen for the default view, or zero for a view you create in `loadView`. The view is not in a window yet. Read geometry in `viewIsAppearing` or in layout callbacks.

> [!TRAP]
> "Touching `vc.view` in an initialiser or a factory is harmless." It runs `loadView` and `viewDidLoad` immediately, before dependencies are injected. Crashes on implicitly unwrapped properties often come from a test or coordinator reading `view` too early.

> [!TRAP]
> "`viewWillAppear` always pairs with `viewDidAppear`." Not for cancelled interactive pops or cancelled sheet swipes. After a cancelled pop the top screen even gets a second `viewDidAppear` with no `viewDidDisappear` before it, so an analytics event there fires twice. For logic that must run once, use the transition coordinator's completion with `isCancelled`, or a flag you reset in `viewDidDisappear`.

> [!TRAP]
> "The list refreshes in `viewWillAppear` after the edit modal closes." Only for full-screen presentations. With the default page sheet the presenter never disappears, so the callback never fires. Use a delegate, a completion closure or a shared observable model.

> [!WARNING]
> Adding subviews or constraints in `viewDidLayoutSubviews` or `layoutSubviews` creates duplicates on every pass and can loop forever if it invalidates layout again.

> [!WARNING]
> Forgetting `super` in lifecycle overrides breaks containers: a missing `super.viewWillAppear` in a child of a navigation controller can break appearance forwarding and bar updates. `loadView` is the one place where you skip `super` when you assign `view`.

> [!TRAP]
> "Adding `child.view` as a subview is enough." Without `addChild` the child does not reliably receive appearance callbacks, its `navigationController` and `parent` are `nil`, and safe area and status bar delegation break.

## Interview questions

### Q1. List the view controller lifecycle callbacks in order for a controller that is pushed and later popped.

`init`, then on first read of `view`: `loadView`, `viewDidLoad`. As the push starts: `viewWillAppear`, then the view joins the window and is laid out, `viewIsAppearing`, then `viewWillLayoutSubviews` and `viewDidLayoutSubviews` (possibly several times; on iOS 26 `updateProperties` runs before layout when invalidated), then `viewDidAppear` when the push animation finishes. On pop: `viewWillDisappear`, the animation, `viewDidDisappear`, and when the navigation controller drops its last strong reference, `deinit`. If anything else still holds the controller (a closure, a timer, a delegate stored strongly), `deinit` never runs, so a missing `deinit` log after a pop is the quickest leak check.

### Q2. What does `loadView` do, and when should you override it?

`loadView` creates the controller's root view. The default implementation loads from the nib or storyboard if one is associated, otherwise creates an empty `UIView`. Override it when you build the UI in code and want a custom root view class: assign `view = MyView()` and do not call `super`, because `super` would create a view you immediately throw away. Do not configure subviews here beyond creating the root; put the rest in `viewDidLoad`. Never call `loadView` yourself; read `view` or call `loadViewIfNeeded()`.

### Q3. Why is `viewIsAppearing` the right place for geometry or trait dependent setup?

In `viewWillAppear` the view is not yet in the window, so its size, safe area and trait collection can be stale. `viewIsAppearing` runs after the view is added and laid out by its superview and after traits are updated, so the root view's `bounds`, `safeAreaInsets` and `traitCollection` are accurate (subviews are laid out just after, so call `view.layoutIfNeeded()` if you need their frames). It runs exactly once per appearance, unlike `viewDidLayoutSubviews`, and it is in the same `CATransaction` as `viewWillAppear`, so there is no visible flash: the change shows in the first frame. It shipped with the iOS 17 SDK but is back-deployed to iOS 13, so almost every app can use it today. Keep `viewWillAppear` for transition coordinator alongside animations and for balanced, geometry-free registration.

### Q4. Why might `viewDidLayoutSubviews` be called many times, and what does that mean for your code?

It runs every time the root view's `layoutSubviews` runs, which happens whenever the root view's layout is invalidated: rotation, size class change, sheet detent change, safe area change, keyboard (with the keyboard layout guide), or a constraint change that affects its direct subviews. So code there must be cheap and idempotent: set frames, update a shadow path, adjust insets. Never add subviews or constraints there, never trigger network requests, and avoid setting properties that invalidate layout again, which causes layout loops. If you need a one-time geometry setup, use `viewIsAppearing`.

### Q5. A screen refreshes its data in `viewWillAppear` after an edit screen is dismissed. After a redesign the edit screen is a sheet and the refresh stopped working. Why, and how do you fix it properly?

Since iOS 13 a sheet (`.pageSheet`, `.formSheet`, `.automatic`) keeps the presenter's view in the window, so the presenter gets neither disappear callbacks when it is shown nor appear callbacks when it is dismissed. The refresh relied on a side effect of the presentation style. Fixes, from most to least robust: make both screens read a shared source of truth (an `@Observable` store or repository) so the list updates when the data changes regardless of navigation; or pass a completion closure or delegate to the edit screen and call it on save; and set `presentationController?.delegate` to handle swipe dismissal with `presentationControllerDidDismiss`. Lifecycle callbacks are for view state, not for data flow.

### Q6. What happens in the lifecycle when an interactive back swipe is cancelled?

At the start of the swipe on B (on top of A), B gets `viewWillDisappear` and A gets `viewWillAppear`. If the user releases early, the transition is cancelled: A gets `viewWillDisappear` and `viewDidDisappear`, and B gets `viewWillAppear` and `viewDidAppear`. So callbacks are not balanced per controller. If `viewWillDisappear` had cancelled B's network request or saved a draft as if leaving, the screen is now in a broken state. Use `transitionCoordinator?.animate(alongsideTransition:completion:)` and check `context.isCancelled`, or move "the screen is gone" logic to `viewDidDisappear` combined with `isMovingFromParent`.

### Q7. Walk through adding and removing a child view controller. Why the asymmetry?

Add: `addChild(child)`, add `child.view` to your hierarchy with constraints, then `child.didMove(toParent: self)`. Remove: `child.willMove(toParent: nil)`, `child.view.removeFromSuperview()`, `child.removeFromParent()`. The asymmetry exists because `addChild` already sends `willMove(toParent:)` and `removeFromParent` already sends `didMove(toParent: nil)`; you send the other half, after the view work is done, so the child knows the move is complete. Containment makes UIKit forward appearance callbacks, trait changes, safe area insets, rotation and status bar queries, and it sets `parent`, `navigationController` and `presentingViewController` correctly for the child.

### Q8. When does a container need `beginAppearanceTransition` and `endAppearanceTransition`?

When it swaps visible children itself without `transition(from:to:...)` and wants the children to get correct `viewWillAppear`/`viewDidAppear` callbacks. If you override `shouldAutomaticallyForwardAppearanceMethods` to return `false`, for example to control timing for a custom carousel where several children are partly visible, you must call `child.beginAppearanceTransition(true, animated:)` before and `child.endAppearanceTransition()` after for each child entering, and the same with `false` for each leaving. You must then also forward the container's own four appearance callbacks to its visible children. Otherwise children either get no callbacks or get them at the wrong time, which breaks analytics, video playback and keyboard handling.

### Q9. How did trait handling change in iOS 17 and iOS 18?

Before iOS 17 you overrode `traitCollectionDidChange(_:)`, which fired for every trait change and needed manual `hasDifferentColorAppearance`-style checks. iOS 17 deprecated it and added `registerForTraitChanges(_:handler:)` (and target-action variants) so you only hear about the traits you list. It added `traitOverrides` on views, controllers, windows and scenes, so any node can override traits for its subtree without a container, and custom traits via `UITraitDefinition`, which can bridge to a SwiftUI environment key. iOS 18 added automatic trait tracking: reading a trait inside `layoutSubviews`, `updateConstraints`, `draw(_:)`, `viewWillLayoutSubviews` or a cell's configuration update invalidates that step when the trait changes. In new code you rarely register manually.

### Q10. What is `updateProperties()` in iOS 26, and how does automatic observation tracking work?

It is a new step on `UIView` and `UIViewController`, run in the update pass after traits update and before layout. It is for content and styling: text, colours, images, visibility. You invalidate it with `setNeedsUpdateProperties()`. With automatic observation tracking, any `@Observable` property you read inside `updateProperties`, `layoutSubviews`, `viewWillLayoutSubviews`, `updateConstraints`, `draw(_:)` or a cell's `configurationUpdateHandler` is recorded, and when it changes UIKit invalidates the matching step. It is on by default in iOS 26 and can be enabled on iOS 18 with the `UIObservationTrackingEnabled` Info.plist key. The benefit: no manual `setNeedsLayout` calls, no Combine bindings for simple view sync, and property changes do not trigger layout unless you read them in a layout method.

```swift
override func updateProperties() {
    super.updateProperties()
    titleLabel.text = store.title          // tracked
    retryButton.isHidden = !store.hasError // tracked
}
```

### Q11. What is the difference between the safe area and layout margins?

The safe area is the region not covered by system UI and container chrome: status bar, Dynamic Island, home indicator, navigation and tab bars, plus anything a parent adds with `additionalSafeAreaInsets`. Layout margins are spacing inside a view, by default inset from the safe area (`insetsLayoutMarginsFromSafeArea`), with system minimums on a controller's root view. Pin full-bleed backgrounds to the view edges, interactive content to the safe area, and text or forms to `layoutMarginsGuide` or `readableContentGuide`. Use `directionalLayoutMargins` so leading and trailing flip in right-to-left languages. Containers use `additionalSafeAreaInsets` on a child to say "I draw over this part of you", which is how a custom player bar avoids covering a child's content.

### Q12. Your controller never prints `deinit` after being popped. How do you find the cause?

Common causes: a closure stored on `self` or on a long-lived object that captures `self` strongly (Combine `sink`, `NotificationCenter` block observers, timers, animation completions stored as properties); a `Timer` or `CADisplayLink` that retains its target; a delegate declared `var delegate: Delegate?` instead of `weak`; a `Task` that loops forever and captures `self`. Check with the Xcode memory graph debugger (find the controller instance and follow the retaining path), the Leaks instrument, or a `deinit` log in a debug base class. Fix with `[weak self]`, cancelling tasks and subscriptions in `viewDidDisappear` when `isMovingFromParent`, invalidating timers, and making delegates weak. In UI tests some teams assert that screens deallocate after navigation.

### Q13. Why can't you safely touch UIKit from `deinit` in a Swift 6 project, and what do you do instead?

`UIViewController` is `@MainActor`, but `deinit` is nonisolated by default because Swift cannot guarantee which thread releases the last reference. In the Swift 6 language mode, touching a non-`Sendable` main-actor property from `deinit` is an error. Calling a main-actor method there is an error in your own `@MainActor` classes, and in subclasses of UIKit classes only a warning so far. A `Sendable` stored property, such as a `Task` handle, is allowed. In practice a controller is usually released on the main thread, but the compiler cannot prove it. Do UI cleanup earlier, in `viewDidDisappear` when the controller is leaving its parent; cancel stored `Task` handles from `deinit` (an `AnyCancellable` cancels itself when released); or, on Swift 6.2+, mark it `isolated deinit` (SE-0371), which runs the deinitialiser on the main actor (that also works for older iOS versions; only other actors need iOS 18.4 or later). Most of the time, cancelling tasks when the screen leaves is the right design anyway.

### Q14. Design a custom container, for example a bottom drawer that hosts any child screen. What must it handle to behave like a system container?

It must use containment (`addChild`, `didMove`) so children get lifecycle and trait callbacks. It should set `additionalSafeAreaInsets` on the content child so content is not hidden behind the drawer, and give the drawer child its own safe area. It forwards appearance correctly when the drawer opens or closes (manual `beginAppearanceTransition` if children are partially visible), overrides `childForStatusBarStyle` and `childForHomeIndicatorAutoHidden`, and passes traits down, possibly with `traitOverrides` (for example a compact width trait inside the drawer). It supports state restoration of the drawer position, accessibility (`accessibilityViewIsModal` when expanded, escape gesture to close) and keyboard avoidance via `keyboardLayoutGuide`. And it exposes a typed API (`setContent(_:)`, `setDrawer(_:)`, `setPosition(_:animated:)`) so feature teams do not reach into the view hierarchy.

> [!SENIOR]
> In interviews it helps to say why you would build a container rather than reach for a sheet: a sheet can leave the content behind it interactive (`largestUndimmedDetentIdentifier`), but it is still a modal presentation: it occupies the presenter's one presentation slot, covers the tab bar, and owns its gesture and detent logic. A container gives you control of all that, at the cost of reimplementing accessibility and safe area behaviour that sheets give you for free.

## Problem solving

### Problem 1: Predict the callbacks

A is the root of a navigation controller and visible. The user taps a button that pushes B. On B, the user taps "Edit", which presents C with the default presentation style. The user swipes C down to dismiss it. Then the user pops B with the back button. List every appearance callback (will appear, is appearing, did appear, will disappear, did disappear) in order. Assume none are cancelled.

#### Solution

```swift
// Push B over A
// A viewWillDisappear
// B viewWillAppear
// B viewIsAppearing
// A viewDidDisappear
// B viewDidAppear

// Present C as a page sheet (default .automatic): B stays in the window
// C viewWillAppear
// C viewIsAppearing
// C viewDidAppear
// (no callbacks on B)

// Swipe C down
// C viewWillDisappear
// C viewDidDisappear
// (no callbacks on B; presentationControllerDidDismiss fires if B set the delegate)

// Pop B
// B viewWillDisappear
// A viewWillAppear
// A viewIsAppearing
// B viewDidDisappear
// A viewDidAppear
// B deinit, if nothing else retains it
```

The key points interviewers look for: the sheet leaves B untouched, and on pop A appears again without `viewDidLoad`, because its view is still loaded.

### Problem 2: Build a tab-like switcher container with correct appearance callbacks

Write a container that shows one of several children and switches between them with a cross-fade, so that each child receives correct appearance callbacks.

#### Solution

```swift
import UIKit

final class SwitcherViewController: UIViewController {
    private let pages: [UIViewController]
    private(set) var selectedIndex: Int
    private var isTransitioning = false

    init(children: [UIViewController], selectedIndex: Int = 0) {
        precondition(!children.isEmpty)
        self.pages = children
        self.selectedIndex = selectedIndex
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        // Added before the container appears, so forwarding is automatic.
        embed(pages[selectedIndex])
    }

    func select(_ index: Int, animated: Bool = true) {
        guard index != selectedIndex, isViewLoaded, !isTransitioning else { return }
        isTransitioning = true
        let old = pages[selectedIndex]
        let new = pages[index]
        selectedIndex = index

        old.willMove(toParent: nil)
        addChild(new)
        new.view.translatesAutoresizingMaskIntoConstraints = true // embed() set it to false on the first page
        new.view.frame = view.bounds
        new.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]

        // transition(from:to:) adds new.view, removes old.view,
        // and sends appearance callbacks to both children.
        transition(from: old, to: new, duration: animated ? 0.25 : 0,
                   options: [.transitionCrossDissolve]) {
        } completion: { _ in
            old.removeFromParent()
            new.didMove(toParent: self)
            self.isTransitioning = false
        }
    }

    override var childForStatusBarStyle: UIViewController? { pages[selectedIndex] }
}
```

`transition(from:to:duration:options:animations:completion:)` requires both controllers to be children of the same parent at the time of the call, which is why `addChild(new)` runs first and `old.removeFromParent()` runs in the completion.

### Problem 3: Fix the scroll position bug

This code is meant to show the selected row centred when the screen opens, but on iPad in split view the row ends up off centre the first time only. Explain and fix.

```swift
override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    tableView.scrollToRow(at: selected, at: .middle, animated: false)
}
```

#### Solution

In `viewWillAppear` the view is not in the window yet and has not been sized for the split view column, so the table computes the offset with the wrong height (often the full screen or the nib size). Later appearances work because the view keeps its previous size. Move the call to `viewIsAppearing`, where the view has its final size and traits:

```swift
override func viewIsAppearing(_ animated: Bool) {
    super.viewIsAppearing(animated)
    view.layoutIfNeeded() // the table gets its final frame and rows before we scroll
    tableView.scrollToRow(at: selected, at: .middle, animated: false)
}
```

Because `viewIsAppearing` is in the same transaction as `viewWillAppear`, the user never sees the unscrolled state.

## Recap

- `view` is lazy: the first read runs `loadView` then `viewDidLoad`. Never read it in `init`.
- `viewDidLoad` runs once; geometry and traits are not final there.
- `viewWillAppear` is before the view joins the window; `viewIsAppearing` (back-deployed to iOS 13) has the root view's final geometry and traits and is in the same transaction.
- Layout callbacks run many times; keep them cheap and idempotent.
- iOS 26: traits, then `updateProperties`, then layout, then display; `@Observable` reads in update methods are tracked automatically (iOS 18 with `UIObservationTrackingEnabled`).
- Appearance callbacks are not balanced for cancelled interactive transitions; use the transition coordinator and `isCancelled`.
- Sheets and over-full-screen styles do not trigger the presenter's appear or disappear callbacks.
- Containment: `addChild`, add view, `didMove`; `willMove(nil)`, remove view, `removeFromParent`.
- iOS 17 trait registration, `traitOverrides` and custom traits; iOS 18 automatic trait tracking.
- Safe area is where content is not covered; layout margins are padding inside it; containers use `additionalSafeAreaInsets`.
