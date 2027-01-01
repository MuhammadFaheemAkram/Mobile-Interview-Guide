---
title: UIKit and SwiftUI Interop
summary: Hosting SwiftUI in UIKit and UIKit in SwiftUI, the representable lifecycle and coordinators, sizing on both sides, shared state with Observation, and a migration strategy for a large UIKit app.
level: senior
tags: [swiftui, uikit, interop, uihostingcontroller, representable, migration, observation]
checked: 2026-12-23
---

## Overview

Almost every production iOS app with some history is a hybrid. New screens are written in SwiftUI, older flows stay in UIKit, and some components (a text editor, a camera preview, a map, a complex collection layout) cross the boundary in one direction or the other. Interop is where SwiftUI's declarative model meets UIKit's imperative, object-based one, and most hybrid bugs happen exactly at that seam: views that size wrongly, delegates that call into stale closures, environment values that do not cross, double navigation bars, retain cycles through coordinators.

At senior and lead level, this topic is also about strategy: how you migrate a large UIKit code base without a rewrite, what you keep in UIKit on purpose, and how you share state across both frameworks without a tangle of notifications. This page covers both directions of embedding, the representable lifecycle in detail, sizing, state sharing (including UIKit's Observation support in iOS 26), and a migration plan you can defend in an interview.

## How it works under the hood

### Two directions

```mermaid
flowchart LR
  subgraph U["UIKit world"]
    VC["UIViewController"] --> HC["UIHostingController: SwiftUI inside UIKit"]
    CELL["UICollectionViewCell"] --> HCONF["UIHostingConfiguration: SwiftUI in cells"]
  end
  subgraph S["SwiftUI world"]
    SV["SwiftUI view"] --> REP["UIViewRepresentable or UIViewControllerRepresentable: UIKit inside SwiftUI"]
  end
  HC --> SV
  REP --> UV["UIView or UIViewController"]
```

- **SwiftUI inside UIKit**: `UIHostingController` (a full view controller), `UIHostingConfiguration` (cell content, iOS 16), and through them any SwiftUI view.
- **UIKit inside SwiftUI**: `UIViewRepresentable` and `UIViewControllerRepresentable`, plus `UIGestureRecognizerRepresentable` (iOS 18) for UIKit gesture recognisers.

### `UIHostingController`

`UIHostingController<Content: View>` is a `UIViewController` whose view renders a SwiftUI hierarchy. You can push it, present it, or embed it as a child view controller. Things to know:

- **Child containment.** When embedding, use the full containment dance: `addChild(hosting)`, add `hosting.view` with constraints, `hosting.didMove(toParent: self)`. Skipping it breaks appearance callbacks, SwiftUI's `dismiss` and safe area.
- **Updating content.** Assigning `hosting.rootView = NewView(...)` replaces the root value, which SwiftUI diffs like a parent re-render. Better: give the root view an `@Observable` model and mutate the model, so only dependent views update.
- **Sizing.** By default the hosting view fills whatever frame UIKit gives it, and UIKit is not told when the SwiftUI content's size changes. `sizingOptions` (iOS 16) controls how SwiftUI's ideal size flows back to UIKit:
  - `.intrinsicContentSize`: the hosting view's `intrinsicContentSize` tracks the SwiftUI content's ideal size and invalidates automatically when it changes, so Auto Layout can size it.
  - `.preferredContentSize`: the controller's `preferredContentSize` tracks the content, which popovers, form sheets and container controllers read.
- **Safe area.** The hosting view applies safe area insets to SwiftUI content. For a hosting view inside a cell or a small inline container, safe area insets are usually wrong; `safeAreaRegions` (iOS 16.4) lets you remove them (`hosting.safeAreaRegions = []`).
- **Navigation bridging.** Inside a `UINavigationController`, the root SwiftUI view's `navigationTitle`, `toolbar` and related modifiers configure the hosting controller's `navigationItem`. Do not add a `NavigationStack` inside it.
- **Background.** The hosting view has an opaque system background by default; set `hosting.view.backgroundColor = .clear` for overlays and inline components.

### `UIHostingConfiguration` in cells (iOS 16)

```swift
cell.contentConfiguration = UIHostingConfiguration {
    OrderRow(order: order)
}
.margins(.horizontal, 16)
```

It renders SwiftUI content as a cell's content configuration in `UICollectionView` or `UITableView`. Cells self-size from the SwiftUI content, reuse works normally (a new configuration on reuse diffs against the old content), and SwiftUI modifiers such as `.swipeActions` work in list-style collection views. It is the cheapest way to migrate list rows: keep the UIKit data source, diffable snapshots, prefetching and layout, and rewrite only the row.

### The representable lifecycle

`UIViewRepresentable` is a SwiftUI view whose job is to manage a UIKit view. SwiftUI calls its methods at specific points in the identity's life:

```mermaid
sequenceDiagram
  participant S as SwiftUI
  participant R as Representable struct
  participant C as Coordinator
  participant V as UIView
  S->>R: makeCoordinator, once per identity
  R-->>C: create coordinator
  S->>R: makeUIView, once per identity
  R-->>V: create and configure view, set delegate to coordinator
  S->>R: updateUIView, immediately and on every relevant change
  R->>V: push new values into the view
  V->>C: delegate callbacks and target actions
  C->>S: write through bindings or call closures
  S->>R: dismantleUIView, when identity is removed
  R->>V: tear down observers, timers
```

- **`makeCoordinator()`**: called first, once per identity. The coordinator is a class you define; it is the long-lived object that UIKit can hold a reference to as a delegate, data source or target.
- **`makeUIView(context:)`**: called once per identity to create the view. Configure things that never change here, and connect delegates to `context.coordinator`.
- **`updateUIView(_:context:)`**: called right after creation and then whenever the representable's inputs change: a new struct value with different properties, a changed binding source, a changed environment value it reads. Push the current SwiftUI state into the view. It must be **idempotent** and should avoid redundant writes, because writing to some UIKit properties has side effects (setting a different `text` on a `UITextView` moves the cursor to the end).
- **`dismantleUIView(_:coordinator:)`**: a static method called when the identity is removed. Remove observers, invalidate timers, cancel tasks.
- **`sizeThatFits(_:uiView:context:)`** (iOS 16): lets the representable answer SwiftUI's size proposal. Return `nil` to fall back to the default behaviour (which uses the view's intrinsic content size and compression and hugging priorities).

The `context` carries the `coordinator`, the current `environment` (colour scheme, Dynamic Type, layout direction, custom values) and the `transaction`. Since iOS 18, `context.animate { }` applies the transaction's SwiftUI animation to UIKit changes, and `UIView.animate(_:)` accepts a SwiftUI `Animation`, so both sides can share spring parameters.

`UIViewControllerRepresentable` is the same with `makeUIViewController`, `updateUIViewController` and `dismantleUIViewController`. Use it for things that are controllers by nature: `PHPickerViewController`, `UIDocumentPickerViewController`, a legacy screen, or anything that needs view controller containment.

### The stale-parent problem in coordinators

The coordinator outlives the struct. If it stores a copy of the representable (`let parent: TextView`) captured at creation, its bindings and closures are the first ones ever passed. Bindings usually still point at the right storage, but closures, plain values and configuration captured in that copy go stale. The fix is to refresh the coordinator's reference in every `updateUIView`: `context.coordinator.parent = self`.

### Sizing representables

By default SwiftUI asks the UIKit view's `intrinsicContentSize` and respects its hugging and compression resistance to answer proposals: a `UILabel` behaves like a fixed-size view, a `UIView` with no intrinsic size behaves like a flexible one and takes the proposal. Problems appear with views whose height depends on width, such as multi-line labels or text views: UIKit needs a width to compute height, but intrinsic size does not receive one. `sizeThatFits(_:uiView:context:)` solves it: read `proposal.width`, ask the view for its fitting size at that width (`systemLayoutSizeFitting` or `sizeThatFits`), and return it.

### Environment and traits across the boundary

SwiftUI's environment is not UIKit's trait collection, but they are bridged:

- A hosting controller derives SwiftUI environment values (colour scheme, Dynamic Type size, size classes, layout direction) from its trait collection.
- A representable sees the SwiftUI environment in `context.environment`, and its UIKit view gets traits from the hosting view hierarchy.
- **Custom** SwiftUI environment values and injected objects travel down the view hierarchy, also through UIKit views. A `UIHostingController` or a `UIHostingConfiguration` cell inside a representable inherits all of them. A hosting controller that UIKit code pushes or presents has no SwiftUI view above it and starts a new root, so custom values, `@Observable` objects injected with `.environment(_:)` and environment objects must be passed in again. Since iOS 17, `UITraitBridgedEnvironmentKey` lets a custom UIKit trait and a custom SwiftUI environment value mirror each other.

### Sharing state across the boundary

Options, best first:

1. **An `@Observable` model shared by both sides.** SwiftUI tracks reads automatically. UIKit in iOS 26 also tracks reads automatically in `updateProperties()`, `layoutSubviews()`, `viewWillLayoutSubviews()` and similar methods, and invalidates them when tracked properties change (available on iOS 18 with the `UIObservationTrackingEnabled` Info.plist key, but `updateProperties()` itself is iOS 26 only, so use the layout methods there). One model, no glue code.
2. On earlier OS versions, observe the model from UIKit with `withObservationTracking` and re-register after each change, or expose an `AsyncStream` from the model.
3. **Closures and delegates** for events from SwiftUI to UIKit (`onSelect`, `onClose`), injected when the hosting controller is created.
4. `ObservableObject` with Combine `sink` in UIKit: still common in iOS 15 and 16 code bases.

Avoid `NotificationCenter` as a state-sharing mechanism between screens; it hides dependencies and ordering.

### Migration strategy for a large UIKit app

```mermaid
flowchart TD
  A["1. Foundations: minimum OS, design tokens, shared models, Observation"] --> B["2. Leaves: cells with UIHostingConfiguration, settings, empty states"]
  B --> C["3. New features as SwiftUI screens in UIHostingController"]
  C --> D["4. Whole flows in SwiftUI under a UIKit coordinator"]
  D --> E["5. Shell decision: keep UIKit shell or move navigation to SwiftUI"]
```

1. **Foundations.** Set the minimum OS that gives you the SwiftUI you need (iOS 17 for Observation, ideally iOS 18 for custom containers and better interop). Build design tokens and core components usable from both frameworks. Move screen state into `@Observable`, main-actor models that do not depend on either UI framework.
2. **Leaves first.** Migrate cells with `UIHostingConfiguration`, static screens (settings, about, empty and error states), and small components. Low risk, quick feedback on performance and team skills.
3. **New features in SwiftUI.** Ship them as `UIHostingController`s inside the existing UIKit navigation, with coordinators handling navigation out of each screen.
4. **Whole flows.** When a flow (onboarding, checkout, profile) is entirely SwiftUI, host a `NavigationStack` at its root and present it as a unit.
5. **The shell last, if ever.** Moving the root tab and navigation structure to SwiftUI is the riskiest step and gives the least user value. Many large apps keep a UIKit shell indefinitely, which is fine.

Keep UIKit deliberately for: very complex or highly customised collection layouts with heavy prefetching, advanced text editing and text input, camera and AV pipelines, custom interactive view controller transitions, places where you need fine-grained control of cell reuse and memory, and any screen where SwiftUI measurably underperforms on your minimum devices.

## Code examples

### Embedding a self-sizing SwiftUI view in a UIKit screen

```swift
import SwiftUI
import UIKit

@Observable @MainActor
final class PromoModel {
    var title = "Free delivery today"
    var detail = "On orders over €20"
    var isDismissed = false
}

struct PromoBanner: View {
    let model: PromoModel
    var body: some View {
        if !model.isDismissed {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(model.title).font(.headline)
                    Text(model.detail).font(.subheadline).foregroundStyle(.secondary)
                }
                Spacer()
                Button("Dismiss", systemImage: "xmark") { model.isDismissed = true }
                    .labelStyle(.iconOnly)
            }
            .padding()
            .background(.tint.opacity(0.12), in: .rect(cornerRadius: 12))
        }
    }
}

final class CheckoutViewController: UIViewController {
    private let promo = PromoModel()
    private lazy var hosting = UIHostingController(rootView: PromoBanner(model: promo))

    override func viewDidLoad() {
        super.viewDidLoad()
        hosting.sizingOptions = [.intrinsicContentSize]   // Auto Layout follows SwiftUI's size
        hosting.safeAreaRegions = []                       // inline component: no safe area insets
        hosting.view.backgroundColor = .clear

        addChild(hosting)
        hosting.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(hosting.view)
        NSLayoutConstraint.activate([
            hosting.view.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 16),
            hosting.view.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor),
            hosting.view.trailingAnchor.constraint(equalTo: view.layoutMarginsGuide.trailingAnchor)
        ])
        hosting.didMove(toParent: self)
    }

    func applyServerPromo(title: String, detail: String) {
        promo.title = title          // SwiftUI updates; intrinsic size invalidates automatically
        promo.detail = detail
    }
}
```

When the banner is dismissed, the SwiftUI content becomes empty, the intrinsic size shrinks to zero, and the constraints collapse the space, with no manual height bookkeeping.

### A `UITextView` wrapper done right

```swift
struct RichTextField: UIViewRepresentable {
    @Binding var text: String
    var isEditable = true
    var onReturn: () -> Void = {}

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.delegate = context.coordinator
        view.isScrollEnabled = false                      // grow with content
        view.backgroundColor = .clear
        view.adjustsFontForContentSizeCategory = true
        view.font = .preferredFont(forTextStyle: .body)
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.parent = self                 // refresh closures and values
        if view.text != text {                            // avoid resetting the selection
            view.text = text
        }
        view.isEditable = isEditable
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        guard let width = proposal.width, width.isFinite else { return nil }
        let fitting = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        return CGSize(width: width, height: fitting.height)
    }

    static func dismantleUIView(_ view: UITextView, coordinator: Coordinator) {
        view.delegate = nil
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: RichTextField
        init(parent: RichTextField) { self.parent = parent }

        func textViewDidChange(_ textView: UITextView) {
            parent.text = textView.text                   // write back through the binding
        }

        func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange,
                      replacementText replacement: String) -> Bool {
            if replacement == "\n" { parent.onReturn(); return false }
            return true
        }
    }
}
```

The three classic bugs are all handled: the coordinator's `parent` is refreshed so `onReturn` is never stale; `updateUIView` writes text only when it differs, so typing does not jump the cursor; and `sizeThatFits` answers the width proposal so the view grows vertically like a SwiftUI text field. On iOS 26, SwiftUI's `TextEditor` with `AttributedString` covers many rich text needs without UIKit, so check that first.

### A controller representable for the photo picker with a coordinator

```swift
import PhotosUI

struct PhotoPicker: UIViewControllerRepresentable {
    let selectionLimit: Int
    let onPick: ([PHPickerResult]) -> Void   // the presenter dismisses in this callback

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    func makeUIViewController(context: Context) -> PHPickerViewController {
        var config = PHPickerConfiguration(photoLibrary: .shared())
        config.filter = .images
        config.selectionLimit = selectionLimit
        let picker = PHPickerViewController(configuration: config)
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ controller: PHPickerViewController, context: Context) {
        context.coordinator.parent = self   // the configuration was copied at creation
    }

    @MainActor
    final class Coordinator: NSObject, PHPickerViewControllerDelegate {
        var parent: PhotoPicker
        init(parent: PhotoPicker) { self.parent = parent }

        func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
            parent.onPick(results)          // the delegate protocol belongs to the main actor
        }
    }
}
```

The coordinator does not read `@Environment(\.dismiss)` from the stored struct: environment values are only valid while SwiftUI is updating the view, so the presenter clears its sheet binding inside `onPick` instead. SwiftUI's own `PhotosPicker` (iOS 16) is preferable for most uses; the wrapper shows the pattern for any delegate-based controller. Changing `selectionLimit` later has no effect in this wrapper, because the picker copies its `PHPickerConfiguration` at creation. If the limit must change, call `updatePicker(using:)` in `updateUIViewController` (iOS 17+), or give the representable a new identity (`.id(limit)`).

### SwiftUI cells in a diffable collection view

```swift
final class OrdersViewController: UIViewController {
    private var dataSource: UICollectionViewDiffableDataSource<Int, Order.ID>!
    private let store: OrderStore      // @Observable, holds orders by ID

    init(store: OrderStore) {
        self.store = store
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    override func viewDidLoad() {
        super.viewDidLoad()
        let layout = UICollectionViewCompositionalLayout.list(using: .init(appearance: .plain))
        let collectionView = UICollectionView(frame: view.bounds, collectionViewLayout: layout)
        collectionView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(collectionView)

        let registration = UICollectionView.CellRegistration<UICollectionViewListCell, Order.ID> {
            [store] cell, _, id in
            cell.contentConfiguration = UIHostingConfiguration {
                OrderRowView(store: store, id: id)   // reads store.orders[id]; tracked by SwiftUI
            }
            .margins(.horizontal, 16)
        }
        dataSource = UICollectionViewDiffableDataSource(collectionView: collectionView) {
            collectionView, indexPath, id in
            collectionView.dequeueConfiguredReusableCell(using: registration, for: indexPath, item: id)
        }
    }
}
```

The diffable data source holds only IDs, so it handles inserts, deletes and moves; the SwiftUI row reads the order from the observable store by ID, so content updates for one order re-render only that row without reapplying a snapshot.

## Pitfalls and interview traps

> [!TRAP]
> "Assign `hosting.rootView` whenever data changes." It works, but it re-runs the root body every time and makes UIKit responsible for pushing state. Share an `@Observable` model and let SwiftUI track it.

> [!WARNING]
> Embedding `hosting.view` without `addChild` and `didMove(toParent:)` breaks appearance callbacks, SwiftUI's `dismiss`, safe area and `preferredContentSize` updates. Always use view controller containment.

> [!TRAP]
> "`makeUIView` runs whenever the view updates." It runs once per identity. Updates go to `updateUIView`. Code that reconfigures everything in `makeUIView` silently ignores later changes.

> [!WARNING]
> Writing unconditionally to UIKit properties in `updateUIView` (text, selected range, scroll offset, map region) fights the user: the cursor jumps, scrolling snaps back, the map stops panning. Compare before writing, and track whether a change originated from the user.

> [!TRAP]
> "The coordinator's `parent` is always current." It is whatever you stored at creation unless you refresh it in `updateUIView`. Stale closures are the result.

> [!WARNING]
> A coordinator that captures the UIView strongly in a closure stored on the view (for example a gesture handler) creates a retain cycle. Use `[weak]` captures, and clean up in `dismantleUIView`.

> [!TRAP]
> "Environment values flow into any SwiftUI view." Only down the view hierarchy. A `UIHostingController` that UIKit code pushes or presents starts a new root; custom environment values and injected observable objects must be passed again.

> [!WARNING]
> A `NavigationStack` inside a hosting controller that is pushed on a `UINavigationController` gives you two navigation bars and two back stacks.

## Interview questions

### Q1. How do you show a SwiftUI view inside a UIKit app?

With `UIHostingController(rootView:)`, which is a normal view controller: push it, present it, or embed it as a child using `addChild`, adding its view with constraints, and `didMove(toParent:)`. For list content, `UIHostingConfiguration` (iOS 16) sets SwiftUI as a cell's content configuration and self-sizes. I pass state as an `@Observable` model rather than reassigning `rootView`, set `sizingOptions` when UIKit needs SwiftUI's size, clear the background for overlays, and set `safeAreaRegions = []` for inline components. Inside a navigation controller, the SwiftUI view's `navigationTitle` and `toolbar` configure the hosting controller's navigation item, so I do not add a `NavigationStack`.

### Q2. Walk through the lifecycle of a `UIViewRepresentable`.

When the representable's identity appears, SwiftUI calls `makeCoordinator()` first, then `makeUIView(context:)` once to create the UIKit view, then `updateUIView(_:context:)` immediately. After that, `updateUIView` runs whenever inputs change: different stored properties on a new struct value, a changed binding source, or environment values it read. UIKit callbacks go to the coordinator, which writes back through bindings or calls closures. When the identity is removed, SwiftUI calls the static `dismantleUIView(_:coordinator:)` for cleanup. Since iOS 16, `sizeThatFits(_:uiView:context:)` can answer layout proposals. The struct itself is recreated many times; only the coordinator and the UIView persist per identity.

### Q3. What is the coordinator for?

UIKit's patterns (delegates, data sources, target-action, KVO) need a long-lived reference type, but the representable is a short-lived struct. The coordinator is that reference type: created once per identity by `makeCoordinator()`, available as `context.coordinator`, and set as the UIKit view's delegate or target. It translates UIKit events into SwiftUI terms by writing through bindings or calling closures. Two rules: refresh its reference to the current representable in `updateUIView` (`context.coordinator.parent = self`) so closures and values are not stale, and avoid strong cycles between the coordinator, the view and closures.

### Q4. Why might a cursor jump to the end while typing in a wrapped `UITextView`, and how do you fix it?

Because `updateUIView` assigns a text that differs from what the view shows, and that puts the cursor at the end. Typing calls the delegate, which writes to the binding, which invalidates the representable, which calls `updateUIView`. If the text comes back changed, because the model upper-cases, trims or limits it, or if it comes back late, the assignment replaces what the user just typed. (Current iOS versions leave the cursor alone when you assign exactly the same text, but don't build on that.) The fix is to compare before writing (`if uiView.text != text`), so plain typing assigns nothing, and to save `selectedRange` and set it again when the text really has to change. For attributed text compare the underlying string or keep a flag in the coordinator that marks the change as user-originated. The general lesson: `updateUIView` must be idempotent and minimal, because it runs far more often than you expect.

### Q5. How do you size a representable whose height depends on its width?

Implement `sizeThatFits(_:uiView:context:)` (iOS 16). SwiftUI passes its `ProposedViewSize`; I take `proposal.width`, ask the UIKit view for its fitting size at that width (`sizeThatFits` or `systemLayoutSizeFitting` with fitting priorities), and return the width with the computed height. If the width is `nil` or infinite I return `nil` to fall back to intrinsic sizing. Before iOS 16 the workaround was setting `preferredMaxLayoutWidth` from a geometry reader or forcing intrinsic content size invalidation, which was fragile. Also set compression resistance to low horizontally, otherwise the view's intrinsic width can push past the proposal.

### Q6. What do `sizingOptions` on `UIHostingController` do?

They decide how the SwiftUI content's ideal size is reported to UIKit. With `.intrinsicContentSize`, the hosting view's intrinsic content size follows the SwiftUI content and is invalidated automatically when it changes, so Auto Layout can size the hosting view from its content, which is what you want for inline components like banners. With `.preferredContentSize`, the controller's `preferredContentSize` follows the content, which matters for popovers, form sheets and custom containers that read it. Without either, the hosting view just fills the frame UIKit gives it and UIKit is not told when the content's size changes, so you have to manage height yourself.

### Q7. How do you share state between a UIKit screen and a SwiftUI screen?

The cleanest way is one `@Observable`, main-actor model that both use. SwiftUI tracks reads automatically. On iOS 26 UIKit does as well, in `updateProperties()`, `layoutSubviews()` and similar update methods, invalidating them when tracked properties change; on iOS 18 the same tracking can be enabled with an Info.plist key, for the layout methods only, because `updateProperties()` does not exist there. On older versions, UIKit observes with `withObservationTracking` and re-registers after each change, or the model exposes an async stream. Events from SwiftUI to UIKit are closures or a coordinator protocol injected when the hosting controller is created. I avoid notifications and singletons as glue because they hide dependencies and ordering.

### Q8. What is `updateProperties()` in iOS 26 UIKit?

It is a new update step on `UIView` and `UIViewController` that runs before layout. You override it to copy model values into views: label text, colours, `isHidden`, button configuration. UIKit runs it inside an observation tracking scope, so reading `@Observable` properties there records dependencies, and changing those properties schedules `updateProperties()` again automatically. You can also trigger it manually with `setNeedsUpdateProperties()`. Separating property updates from layout avoids running a full layout pass just because a text changed, and it gives UIKit the same "read state, get updated" model that SwiftUI has, which makes hybrid screens much simpler.

### Q9. Why don't my custom environment values reach a SwiftUI view inside a `UIHostingController`?

Because the environment travels down the view hierarchy, and no SwiftUI view is above this controller. A hosting controller that UIKit code pushes or presents starts a new SwiftUI root, even if the screen that opened it is SwiftUI. It derives system environment values from its UIKit trait collection (colour scheme, Dynamic Type, size classes, layout direction), and everything else has its default. Custom `@Entry` values, `.environment(model)` objects and environment objects must be injected again on its root view. A hosting controller inside a representable is different: it has a SwiftUI view above it and inherits the whole environment, custom values and objects included. For values that should flow both ways through UIKit, iOS 17's custom traits with `UITraitBridgedEnvironmentKey` can bridge a UIKit trait to a SwiftUI environment value. In a large app, a small helper that builds hosting controllers with the standard environment applied avoids forgetting this.

### Q10. When would you use `UIViewControllerRepresentable` instead of `UIViewRepresentable`?

When the UIKit component is a controller by design or needs controller behaviour: system pickers (`PHPickerViewController`, `UIDocumentPickerViewController`, `UIImagePickerController`), `SFSafariViewController`, a legacy screen you are embedding in a SwiftUI flow, or anything that relies on appearance callbacks, child containment, presentation or its own navigation item. For a plain view such as a map, a text view or a custom drawing view, `UIViewRepresentable` is lighter. In both cases, check first whether SwiftUI has a native equivalent: `PhotosPicker`, `Map`, `TextEditor` with rich text on iOS 26, `WebView` on iOS 26.

### Q11. How do animations cross the boundary?

SwiftUI changes that reach a representable arrive with a transaction in `context.transaction`. Before iOS 18 you had to read its animation and translate it into a `UIView.animate` call yourself, which rarely matched. Since iOS 18, `context.animate { }` in `updateUIView` runs UIKit changes with the SwiftUI animation from the current transaction, and `UIView.animate(_:changes:completion:)` accepts a SwiftUI `Animation` directly, so UIKit code can use the same spring as SwiftUI. For the other direction, a UIKit-driven change applied to an `@Observable` model inside `withAnimation` animates the SwiftUI side.

### Q12. How do you handle navigation when a SwiftUI screen inside UIKit needs to open a UIKit screen?

The SwiftUI view should not know about UIKit navigation. I inject navigation intents as closures or a protocol (`onSelectOrder: (Order.ID) -> Void`) when creating the hosting controller, and the UIKit coordinator that owns the navigation controller implements them by pushing whatever screen comes next, UIKit or another hosting controller. That keeps the SwiftUI screen reusable and previewable, and lets the navigation owner change later without touching the screen. I avoid passing the `UINavigationController` into SwiftUI or walking the responder chain from a representable to find a parent controller.

### Q13. What does a sensible migration plan from UIKit to SwiftUI look like for a 500-screen app?

Incremental and measurable. First, foundations: raise the minimum OS to at least iOS 17 for Observation, build shared design tokens and components usable from both frameworks, and move screen state into framework-agnostic `@Observable` models. Second, leaves: cells via `UIHostingConfiguration`, settings, empty and error states. Third, all new features in SwiftUI, hosted inside the existing UIKit navigation via coordinators. Fourth, migrate whole flows when they are touched anyway for product work. Keep the UIKit shell unless there is a clear reason to replace it. Track crash rate, hitch rate and screen load times per migrated screen, and keep a list of areas that stay UIKit on purpose. Never freeze product work for a rewrite.

> [!SENIOR]
> The hard part of a migration is people, not APIs. Train the team with paired work on the first screens, write down the conventions (model ownership, navigation intents, environment injection helper), make the shared component library the path of least resistance, and report progress with user-facing metrics. A migration that "finishes" but makes the app slower or the team less productive has failed; one that is half done but improves velocity is a success.

### Q14. What would you deliberately keep in UIKit, and why?

Things where UIKit still gives control or performance SwiftUI cannot match on my minimum OS. Very large, highly custom collection views with compositional layouts, prefetching and precise cell reuse; complex text input and editing beyond what `TextEditor` offers; camera and video capture previews and AV pipelines; custom interactive view controller transitions; screens where profiling shows SwiftUI hitches on the oldest supported devices. I keep them behind clean interfaces (a representable or a coordinator), so the decision is local and revisitable each year when SwiftUI improves. Keeping UIKit is a cost-benefit decision, not a failure.

### Q15. What are common memory and lifecycle bugs at the interop boundary?

Retain cycles: a coordinator that stores closures capturing the UIView, or a UIKit view holding a closure that captures the coordinator strongly; fix with weak captures and cleanup in `dismantleUIView`. Leaked observers: notification or KVO observers added in `makeUIView` and never removed. Stale state: coordinator holding the first representable value. Unexpected re-creation: a representable whose identity changes (inside a conditional modifier, or with a changing `.id`) recreates the UIKit view and coordinator, losing scroll position, playback or map state. Hosting controllers added without containment that never receive appearance callbacks. I catch these with the memory graph debugger, leak checks in UI tests, and logging in `dismantleUIView` during development.

## Problem solving

### Problem 1: A map wrapper that does not fight the user

Wrap `MKMapView` so that SwiftUI owns a `@Binding var region: MKCoordinateRegion` and a list of annotations. Requirements: panning by the user updates the binding; changing the binding from SwiftUI moves the map; the map must not snap back while the user is panning; annotations update without removing and re-adding all of them.

#### Solution

```swift
import MapKit
import SwiftUI

struct PlacesMap: UIViewRepresentable {
    @Binding var region: MKCoordinateRegion
    let places: [Place]                      // Place: Identifiable, has coordinate and name

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    func makeUIView(context: Context) -> MKMapView {
        let map = MKMapView()
        map.setRegion(region, animated: false)   // before the delegate, so it cannot write state during make
        map.delegate = context.coordinator
        return map
    }

    func updateUIView(_ map: MKMapView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self

        // Move the map only for programmatic changes, never while the user drives it.
        if !coordinator.isUserInteracting, !region.isApproximatelyEqual(to: map.region) {
            coordinator.isApplyingRegion = true  // the delegate may be called synchronously
            map.setRegion(region, animated: !context.transaction.disablesAnimations)
            coordinator.isApplyingRegion = false
        }

        // Diff annotations by ID.
        let existing = map.annotations.compactMap { $0 as? PlaceAnnotation }
        let existingIDs = Set(existing.map(\.placeID))
        let newIDs = Set(places.map(\.id))
        map.removeAnnotations(existing.filter { !newIDs.contains($0.placeID) })
        map.addAnnotations(places.filter { !existingIDs.contains($0.id) }.map(PlaceAnnotation.init))
    }

    @MainActor
    final class Coordinator: NSObject, MKMapViewDelegate {
        var parent: PlacesMap
        var isUserInteracting = false
        var isApplyingRegion = false
        init(parent: PlacesMap) { self.parent = parent }

        func mapView(_ mapView: MKMapView, regionWillChangeAnimated animated: Bool) {
            // A gesture recogniser in the began or changed state means the user is panning.
            isUserInteracting = mapView.subviews.first?.gestureRecognizers?
                .contains { $0.state == .began || $0.state == .changed } ?? false
        }

        func mapView(_ mapView: MKMapView, regionDidChangeAnimated animated: Bool) {
            isUserInteracting = false
            guard !isApplyingRegion else { return }   // never write state during a view update
            parent.region = mapView.region       // write back once the movement settles
        }
    }
}

final class PlaceAnnotation: NSObject, MKAnnotation {
    let placeID: Place.ID
    let coordinate: CLLocationCoordinate2D
    let title: String?
    init(_ place: Place) {
        placeID = place.id
        coordinate = place.coordinate
        title = place.name
    }
}

extension MKCoordinateRegion {
    func isApproximatelyEqual(to other: MKCoordinateRegion, tolerance: Double = 1e-6) -> Bool {
        abs(center.latitude - other.center.latitude) < tolerance &&
        abs(center.longitude - other.center.longitude) < tolerance &&
        abs(span.latitudeDelta - other.span.latitudeDelta) < tolerance &&
        abs(span.longitudeDelta - other.span.longitudeDelta) < tolerance
    }
}
```

The binding is written back only when movement settles, which avoids a write-update-write feedback loop. `updateUIView` compares before calling `setRegion` and skips it while the user is interacting, so the map never snaps back. Annotations are diffed by ID instead of being replaced wholesale, which keeps selection and avoids flicker. If an existing place can move or be renamed, also compare those values and update its annotation (with `@objc dynamic var` properties, so MapKit sees the change). The gesture check is a pragmatic heuristic; a dedicated pan gesture recogniser added in `makeUIView` with `shouldRecognizeSimultaneouslyWith` is more robust. On iOS 17+, also consider SwiftUI's `Map` with `MapCameraPosition`, which removes the need for this wrapper in many apps.

### Problem 2: A SwiftUI row inside an existing UIKit table, with height changes

A legacy `UITableView` shows orders. You must replace one row type with a SwiftUI view that can expand to show details. Expanding must animate the row height smoothly, and the table must not reload.

#### Solution

```swift
@Observable @MainActor
final class ExpandableRowModel {
    var isExpanded = false
    let order: Order
    init(order: Order) { self.order = order }
}

struct ExpandableOrderRow: View {
    let model: ExpandableRowModel

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(model.order.title).font(.headline)
                Spacer()
                Button(model.isExpanded ? "Less" : "More") {
                    model.isExpanded.toggle()     // the cell resizes itself
                }
            }
            if model.isExpanded {
                OrderDetails(order: model.order)
            }
        }
        .padding(.vertical, 8)
    }
}

final class OrdersTableViewController: UITableViewController {
    private var models: [Order.ID: ExpandableRowModel] = [:]
    var orders: [Order] = []

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "order", for: indexPath)
        let order = orders[indexPath.row]
        let model = models[order.id] ?? ExpandableRowModel(order: order)
        models[order.id] = model                           // state survives cell reuse
        cell.contentConfiguration = UIHostingConfiguration {
            ExpandableOrderRow(model: model)
        }
        .margins(.horizontal, 16)
        return cell
    }
}
```

Expansion state lives in a per-order model kept by the controller, keyed by ID, so it survives cell reuse and scrolling. `UIHostingConfiguration` makes the cell self-size from the SwiftUI content. Since iOS 16, self-sizing cells are also self-resizing: when the SwiftUI content changes size, the table resizes the row, animated by default, without reloading data or recreating cells. This is controlled by the table's `selfSizingInvalidation` property, which is enabled by default. If you disable it, or host SwiftUI in a cell some other way, call `performBatchUpdates(nil)` after the change to make the table ask for heights again. Register the cell class for the `"order"` identifier and set `rowHeight = UITableView.automaticDimension` for self-sizing.

## Recap

- SwiftUI in UIKit: `UIHostingController` with proper containment, `sizingOptions` for self-sizing, `safeAreaRegions` for inline use; `UIHostingConfiguration` for cells.
- UIKit in SwiftUI: representables with `makeCoordinator`, `make`, `update` (idempotent, compare before writing), static `dismantle`, and `sizeThatFits` for width-dependent heights.
- Refresh `context.coordinator.parent = self` in every update to avoid stale closures.
- The environment follows the view hierarchy: a hosting controller inside a representable inherits it, one that UIKit pushes or presents does not. Re-inject custom values there or bridge with `UITraitBridgedEnvironmentKey`.
- Share state with one `@Observable` main-actor model; UIKit tracks it automatically from iOS 26 via `updateProperties()` and layout methods.
- iOS 18 lets both sides share animations: `context.animate` and `UIView.animate` with a SwiftUI `Animation`.
- One framework owns each navigation stack; SwiftUI screens request navigation through injected intents.
- Migrate leaves first, new features in SwiftUI, whole flows next, the shell last if ever; keep UIKit where it measurably wins.
