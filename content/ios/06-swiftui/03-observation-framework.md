---
title: The Observation Framework
summary: What the @Observable macro generates, how per-property tracking works, @Bindable, withObservationTracking, the Observations sequence, UIKit tracking and migrating from ObservableObject.
level: advanced
tags: [swiftui, observation, observable, macros, bindable, uikit, performance, concurrency]
checked: 2026-12-23
---

## Overview

The Observation framework (iOS 17+, Swift 5.9+) replaced `ObservableObject` as the recommended way to make reference-type models drive SwiftUI. You mark a class `@Observable`, and SwiftUI tracks exactly which properties each view's `body` reads. When one of those properties changes, only those views update.

It looks like a small syntax change, and that is why interviews dig into it. A senior candidate should be able to:

- Expand the macro on a whiteboard: the registrar, `access`, `withMutation`, `@ObservationIgnored`.
- Explain why per-property tracking is faster than `objectWillChange`, and where it still leaks invalidation (collections, computed properties, observing whole objects).
- Use `@State`, `@Bindable` and `@Environment` correctly with observable types.
- Explain `withObservationTracking`, why it fires once, and what `Observations` (Swift 6.2) adds.
- Plan a migration of a large `ObservableObject` code base and talk about threading.

## How it works under the hood

### What the macro generates

You write:

```swift
import Observation

@Observable @MainActor
final class Player {
    var title = ""
    var position: Duration = .zero
    @ObservationIgnored var analyticsToken: String?
}
```

The `@Observable` macro rewrites the class roughly into this (simplified from the real expansion):

```swift
@MainActor
final class Player {
    // Each tracked stored property becomes a computed property with hidden storage.
    @ObservationTracked var title: String {
        @storageRestrictions(initializes: _title)
        init(initialValue) { _title = initialValue }
        get {
            access(keyPath: \.title)          // record "someone read title"
            return _title
        }
        set {
            withMutation(keyPath: \.title) {  // notify "title will change", then change it
                _title = newValue
            }
        }
    }
    @ObservationIgnored private var _title = ""

    // position is expanded the same way.

    @ObservationIgnored var analyticsToken: String? // left as a plain stored property

    @ObservationIgnored private let _$observationRegistrar = ObservationRegistrar()

    nonisolated func access<Member>(keyPath: KeyPath<Player, Member>) {
        _$observationRegistrar.access(self, keyPath: keyPath)
    }

    nonisolated func withMutation<Member, T>(
        keyPath: KeyPath<Player, Member>,
        _ mutation: () throws -> T
    ) rethrows -> T {
        try _$observationRegistrar.withMutation(of: self, keyPath: keyPath, mutation)
    }
}

extension Player: Observable {}
```

Key points:

- **`ObservationRegistrar`** is the per-instance bookkeeping object. It is thread-safe internally and stores, for each key path, the observers interested in it.
- **`access(keyPath:)`** does nothing unless a tracking scope is active on the current thread. If one is, it records "this scope read `\.title` on this instance".
- **`withMutation(keyPath:_:)`** calls `willSet` on the registrar (notifying observers of that key path), performs the mutation, then calls `didSet`. With current toolchains the generated setter first compares old and new values, and skips the notification when an `Equatable` value is unchanged.
- **`@ObservationIgnored`** opts a property out: no `access`, no `withMutation`, no updates.
- `Observable` itself is a marker protocol with no requirements. The work is all in the generated code.

The macro only applies to classes. Structs and enums cannot be `@Observable`: observation is about identity, and value types have none.

### Tracking: how SwiftUI knows what you read

Tracking is done by `withObservationTracking(_:onChange:)`:

```swift
withObservationTracking {
    render(player.title)       // access(\.title) recorded
} onChange: {
    print("title will change") // called once, on the first relevant willSet
}
```

While the `apply` closure runs, a thread-local tracking context is active. Every `access` call adds an entry (instance plus key path). When `apply` returns, the framework installs observers on exactly those entries. The first `willSet` on any of them calls `onChange` and **removes all of the observers**. Tracking is one-shot; to keep observing, you must track again.

SwiftUI does exactly that. Evaluating a view's `body` happens inside a tracking scope. When `onChange` fires, SwiftUI marks that view's body attribute dirty, and the next update re-runs `body` inside a new tracking scope, which captures the current set of reads. That re-tracking is a feature: if `body` no longer reads a property (for example a branch changed), the view stops depending on it.

```mermaid
sequenceDiagram
  participant SUI as SwiftUI update
  participant B as View body
  participant R as ObservationRegistrar
  participant M as Model setter
  SUI->>B: evaluate body inside tracking scope
  B->>R: access title
  SUI->>R: install one-shot observer for title
  M->>R: withMutation title: willSet
  R->>SUI: onChange: mark body dirty, observers removed
  SUI->>B: next update: evaluate body again, track again
```

### Per-property tracking versus `objectWillChange`

| | `ObservableObject` | `@Observable` |
| --- | --- | --- |
| Notification | `objectWillChange` publisher, one per object | Per property, through the registrar |
| What invalidates a view | Any `@Published` change on any observed object | Change of a property this body actually read |
| Nested objects | Changes in a child object do not propagate unless you forward them | Reads through `parent.child.name` are tracked on the child instance |
| Collections | `@Published var items` fires on any mutation | Same: the property `items` changes as a whole |
| Computed properties | Work when derived from `@Published` storage, because the whole object fires | Computed properties are tracked through the stored properties they read |
| Wrappers in views | `@StateObject`, `@ObservedObject`, `@EnvironmentObject` | `@State`, plain property, `@Bindable`, `@Environment` |
| Dependency | Combine | Swift standard library module, no Combine |

Nested tracking is a large practical win. With `ObservableObject`, `appModel.session.user.name` would not update the UI when `user.name` changed unless every level forwarded `objectWillChange`. With Observation, each read is recorded on the instance that owns the property, so the view depends on `user.name` directly.

### Using observable types in SwiftUI

| Situation | Declaration |
| --- | --- |
| View creates and owns the model | `@State private var model = FeedModel()` |
| View receives the model, reads it | `let model: FeedModel` or `var model: FeedModel` |
| View receives the model, needs `$model.field` bindings | `@Bindable var model: FeedModel` |
| Model injected for a subtree | `.environment(model)` and `@Environment(FeedModel.self) private var model` |
| Binding to a model from the environment | `@Bindable var model = model` as a local inside `body` |

A plain property is enough for reading because tracking does not depend on the wrapper: any read of a tracked property during `body` is recorded. The wrappers only exist for **ownership** (`@State`) and **bindings** (`@Bindable`).

`@Bindable` is a lightweight property wrapper whose projected value produces `Binding`s through dynamic member lookup: `$model.title` becomes a binding that reads and writes `model.title`. It does not own the object.

With Xcode 27, `@State` is a macro and an `@Observable` instance written as its default value is created once per view lifetime instead of every time the parent re-creates the struct. That behaviour is back-deployed to iOS 17. With older toolchains, the initialiser expression ran on every re-creation and all but the first instance were discarded, which is why some teams wrapped observable models in `@StateObject`-like helpers.

### `withObservationTracking` outside SwiftUI

You can observe models in your own code with `withObservationTracking`, but you must respect its semantics:

- `onChange` is called **before** the change is applied (it is a `willSet`), so reading the property inside `onChange` gives the old value.
- `onChange` runs synchronously on the thread that performed the mutation. If a background task mutates the model, `onChange` runs on that background thread.
- It fires once. To keep observing, re-register, typically by scheduling another tracking call after the change has been applied.

That is easy to get wrong by hand, which is why Swift 6.2 added a proper async sequence.

### `Observations` (Swift 6.2, iOS 26+)

`Observations` (SE-0475) turns a tracked closure into an `AsyncSequence`:

```swift
let titles = Observations { player.title }

Task {
    for await title in titles {
        print("Title is now", title)
    }
}
```

Its semantics are designed for consumers rather than for rendering:

- It emits the **current value first**, then a new value after changes.
- Values are delivered with **did-set** semantics, so you see the new value, not the old.
- Changes are **transactional**: several synchronous mutations made together are coalesced, and you usually get one value that reflects all of them. It is eventually consistent, not a log of every intermediate value.
- The closure can read several properties and even several objects; any of them changing produces a new value.
- Iteration stops when you break out of the loop or the iterating task is cancelled, so tie it to a task you own.
- Every iteration of the same `Observations` value starts with its own initial value, so several consumers can share one sequence.

It is the modern replacement for `$property.sink { }` in Combine, for `@Observable` models.

### UIKit observation tracking (iOS 26)

UIKit in iOS 26 tracks `@Observable` reads automatically in specific update methods, the same way SwiftUI tracks `body`. If `layoutSubviews()`, `viewWillLayoutSubviews()`, `draw(_:)`, `updateConfiguration(using:)` or the new `updateProperties()` method read an observable property, UIKit records the dependency and invalidates the right step when the property changes: it calls `setNeedsLayout` or `setNeedsUpdateProperties` for you.

`updateProperties()` is a new step on `UIView` and `UIViewController` that runs before layout. It is the recommended place to copy model values into views (text, colours, `isHidden`), so that property changes do not force a full layout pass.

```swift
final class NowPlayingViewController: UIViewController {
    let player: Player
    private let titleLabel = UILabel()

    init(player: Player) {
        self.player = player
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    override func updateProperties() {
        super.updateProperties()
        titleLabel.text = player.title // tracked: changes re-run updateProperties
    }
}
```

On iOS 18, the same tracking could be enabled with the `UIObservationTrackingEnabled` Info.plist key; from iOS 26 it is on by default.

### Threading rules

The registrar is thread-safe; **your model is not**. Observation does not make property access atomic or serialise mutations. Two threads writing `player.position` is a data race whether or not the class is observable.

The rules that work in practice:

- Mark UI-facing models `@MainActor`. In new Xcode 26+ app targets with default main-actor isolation, this is the default for unannotated types.
- Do slow work off the main actor (in `@concurrent` functions, actors or services) and assign results back on the main actor.
- If a model must be touched from several isolation domains, it is not a UI model. Use an actor or protect state with `Mutex`, and publish snapshots to a main-actor model.

SwiftUI expects that properties read by `body` are mutated on the main thread. A background mutation calls `onChange` on the background thread; SwiftUI copes with scheduling the update, but you have a race between the mutation and the body read.

### Performance implications

- Invalidation is per property, so the number of body evaluations usually drops sharply after migration.
- Every tracked read costs a call into the registrar. In a hot loop inside `body` that reads a tracked property thousands of times, copy it into a local first.
- Collection properties are still one property. Appending to `var items: [Item]` invalidates every view that read `items`, including views that only read `items.count`. If rows are observable objects themselves, a row view that reads `item.isFavourite` depends only on that row's property, which is the pattern that scales.
- Observation tracks reads, so **passing the model is cheap** and does not by itself create dependencies. A parent that passes `model` to a child without reading anything does not re-run when the child's properties change.

## Code examples

### A screen model, owner and readers

```swift
import SwiftUI
import Observation

@Observable @MainActor
final class InboxModel {
    private(set) var threads: [MailThread] = []
    private(set) var isLoading = false
    var searchText = ""

    var visibleThreads: [MailThread] {   // computed: tracked via threads and searchText
        guard !searchText.isEmpty else { return threads }
        return threads.filter { $0.subject.localizedStandardContains(searchText) }
    }

    @ObservationIgnored private let api: MailAPI
    init(api: MailAPI) { self.api = api }

    func load() async {
        isLoading = true
        defer { isLoading = false }
        threads = (try? await api.threads()) ?? []
    }
}

struct InboxScreen: View {
    @State private var model = InboxModel(api: .live)  // owner

    var body: some View {
        NavigationStack {
            ThreadList(model: model)
                .overlay { LoadingOverlay(model: model) }
                .searchable(text: Bindable(model).searchText)  // binding without @Bindable property
                .task { await model.load() }
        }
    }
}

struct ThreadList: View {
    let model: InboxModel                     // reader: tracking works without a wrapper
    var body: some View {
        List(model.visibleThreads) { ThreadRow(thread: $0) }
    }
}

struct LoadingOverlay: View {
    let model: InboxModel
    var body: some View {
        if model.isLoading { ProgressView() } // depends only on isLoading
    }
}
```

`LoadingOverlay` re-runs only when `isLoading` changes; typing in the search field invalidates `ThreadList` (through `visibleThreads` reading `searchText`) but not the overlay. With `ObservableObject`, every keystroke would re-run both.

### `@Bindable` for an editing child

```swift
@Observable @MainActor
final class ProfileDraft {
    var displayName = ""
    var bio = ""
    var isPublic = true
}

struct ProfileForm: View {
    @Bindable var draft: ProfileDraft

    var body: some View {
        Form {
            TextField("Name", text: $draft.displayName)
            TextField("Bio", text: $draft.bio, axis: .vertical)
            Toggle("Public profile", isOn: $draft.isPublic)
        }
    }
}

struct SettingsFromEnvironment: View {
    @Environment(ProfileDraft.self) private var draft

    var body: some View {
        @Bindable var draft = draft      // local bindable for $ syntax
        Toggle("Public profile", isOn: $draft.isPublic)
    }
}
```

### Observing outside SwiftUI with `Observations`

```swift
@MainActor
final class PlaybackAnalytics {
    private var task: Task<Void, Never>?

    func start(observing player: Player) {
        task?.cancel()
        task = Task {
            let positions = Observations { player.position }
            for await position in positions {
                // Coalesced: one value per transaction, delivered after the change.
                Analytics.log(.progress(position))
            }
        }
    }

    func stop() { task?.cancel() }
}
```

### Re-registering `withObservationTracking` by hand (pre iOS 26)

```swift
@MainActor
func observeTitle(of player: Player, _ handler: @escaping @MainActor (String) -> Void) {
    withObservationTracking {
        handler(player.title)                    // read, so it is tracked
    } onChange: {
        // willSet: the new value is not stored yet, and this may run on any thread.
        Task { @MainActor in
            observeTitle(of: player, handler)    // re-track after the mutation lands
        }
    }
}
```

This is the pattern `Observations` replaces. It must hop to the main actor both to read the new value and to re-register.

### Migrating a view model

```diff
-import Combine
-
-final class FeedViewModel: ObservableObject {
-    @Published var posts: [Post] = []
-    @Published var isRefreshing = false
-    private var cancellables = Set<AnyCancellable>()
-}
+import Observation
+
+@Observable @MainActor
+final class FeedViewModel {
+    var posts: [Post] = []
+    var isRefreshing = false
+    @ObservationIgnored private var refreshTask: Task<Void, Never>?
+}

 struct FeedScreen: View {
-    @StateObject private var model = FeedViewModel()
+    @State private var model = FeedViewModel()
 }

 struct FeedHeader: View {
-    @ObservedObject var model: FeedViewModel
+    @Bindable var model: FeedViewModel   // or `let` if no bindings are needed
 }

-// .environmentObject(model)  and  @EnvironmentObject var model: FeedViewModel
+// .environment(model)        and  @Environment(FeedViewModel.self) private var model
```

## Pitfalls and interview traps

> [!TRAP]
> "`@Observable` makes my model thread-safe." The registrar is thread-safe; your stored properties are not. Isolate UI models to the main actor.

> [!TRAP]
> "I need `@ObservedObject` or `@Bindable` for the view to update." Reading a tracked property inside `body` is what creates the dependency. `@Bindable` is only for producing bindings; a plain `let` updates just fine.

> [!WARNING]
> Using `@State` for a model that a parent owns ("`@State var model: FeedModel` passed in from outside") makes the child keep the first instance forever. Use `let`, `var` or `@Bindable` for received models; `@State` only for models the view creates.

> [!TRAP]
> "Computed properties are not observed." They are, indirectly: a computed property that reads tracked stored properties records those reads. What is **not** observed is a computed property over `@ObservationIgnored` storage or over values outside Observation (a `UserDefaults` read, a global).

> [!WARNING]
> Arrays of value types invalidate as a whole. A list of 5,000 structs in `var items` re-runs every view that read `items` when one element changes. Make row models observable classes, or keep per-row state keyed by ID, when rows change independently and often.

> [!TRAP]
> "`withObservationTracking` calls `onChange` every time." It calls it once, before the first relevant change, and then stops. You must re-track.

> [!WARNING]
> Property wrappers do not mix with `@Observable` stored properties: the macro needs to rewrite the property's accessors. Mark such a property `@ObservationIgnored` or move the wrapper's behaviour into the setter.

> [!TRAP]
> Making a protocol-typed property (`var service: any FeedService`) tracked does not observe the service's internals. Observation tracks the property's reassignment, not changes inside an arbitrary existential.

## Interview questions

### Q1. What does `@Observable` do, in one minute?

It is a macro that turns a class's stored properties into computed properties backed by hidden storage. Each getter calls `access(keyPath:)` on an `ObservationRegistrar`, which records the read if a tracking scope is active. Each setter wraps the write in `withMutation(keyPath:)`, which notifies observers of that key path before the change. It also adds the registrar and conformance to the marker protocol `Observable`. SwiftUI evaluates `body` inside a tracking scope, so it learns exactly which properties of which instances the view read, and updates the view only when one of those changes. You opt properties out with `@ObservationIgnored`.

### Q2. Why is per-property tracking better than `objectWillChange`?

With `ObservableObject`, every `@Published` change emits one `objectWillChange` for the whole object, and every view observing the object re-runs, whether or not it reads the changed property. On a screen with a frequently changing value, everything re-renders. Observation records which properties each body read, so a change to `progress` re-runs only views that read `progress`. It also tracks through nested objects, because the read is recorded on the instance that owns the property. The trade-off is a small cost per tracked read and the need to understand that collections are single properties. In real apps the reduction in body evaluations is usually large.

### Q3. When do you use `@State`, `@Bindable`, `@Environment` or a plain property with an observable model?

`@State private var model = Model()` when this view creates and owns the model, so it lives as long as the view's identity. A plain `let model: Model` when the view receives it and only reads. `@Bindable var model: Model` when the view receives it and needs `$model.property` bindings for controls. `@Environment(Model.self)` when the model is injected for a whole subtree with `.environment(model)`. If you read from the environment and need bindings, create a local `@Bindable var model = model` inside `body`. The wrappers are about ownership and bindings; tracking works the same everywhere.

### Q4. What does this print when the button is tapped?

```swift
@Observable final class Counter { var a = 0; var b = 0 }

struct AView: View {
    let c: Counter
    var body: some View { let _ = print("A"); Text("\(c.a)") }
}
struct BView: View {
    let c: Counter
    var body: some View { let _ = print("B"); Text("\(c.b)") }
}
struct Root: View {
    @State private var c = Counter()
    var body: some View {
        let _ = print("Root")
        VStack { AView(c: c); BView(c: c); Button("+a") { c.a += 1 } }
    }
}
```

On first appearance it prints `Root`, `A`, `B`. On each tap it prints only `A`. `Root.body` does not read `c.a` (it only passes the reference, and the closure that mutates runs later, outside tracking), so it is not invalidated. `BView` reads only `c.b`. With `ObservableObject` and `@ObservedObject` in all three, a tap would print all three lines.

### Q5. How does SwiftUI use `withObservationTracking`?

Conceptually, SwiftUI evaluates each body inside a tracking scope. The scope collects every `access` call, and when `body` returns SwiftUI installs a one-shot observer on those exact properties. When any of them is about to change, the observer fires, SwiftUI marks that view's body attribute dirty and schedules an update. On the next update it re-evaluates the body inside a fresh scope, which records the current set of reads. Because the set is recomputed every time, dependencies follow the code: a property read only in an `if` branch is a dependency only while that branch is taken.

### Q6. Why does `withObservationTracking` fire only once, and what are the gotchas when you use it directly?

It is designed as a building block for render loops, where you always re-evaluate after a change and re-track then. The observer is removed on the first change so that one render does not receive a stream of redundant callbacks. Using it directly has three gotchas: `onChange` is called with **will-set** semantics, so the new value is not yet visible; it runs **synchronously on the mutating thread**, which may not be the main thread; and you must **re-register** after each change, usually by hopping to your actor and tracking again. On iOS 26 and Swift 6.2, prefer the `Observations` async sequence, which handles all three.

### Q7. What is `Observations`, and how is it different from a Combine `sink`?

`Observations` is an `AsyncSequence` added in Swift 6.2 that yields a value computed from a tracked closure: first the current value, then a new value whenever something the closure read changes. It delivers after the change (did-set), coalesces multiple synchronous changes into one value per transaction, and can combine reads from several properties and objects. Compared with `$value.sink`, it works with `@Observable` models (which have no publishers), integrates with structured concurrency so cancellation is automatic when the task ends, and needs no `AnyCancellable` bookkeeping. It does not give you Combine's operator library; for debounce or throttle you use AsyncAlgorithms or write the timing yourself.

### Q8. Are computed properties observed?

Yes, indirectly. A computed property has no storage, so the macro does not instrument it, but its getter reads tracked stored properties, and those reads are recorded in the current scope. So a view that reads `model.visibleThreads` depends on `threads` and `searchText`. What breaks it is a computed property that reads something outside Observation: an `@ObservationIgnored` property, a `UserDefaults` value, a global, a cache in a non-observable object. Those reads create no dependency, so the UI goes stale. The fix is to make the underlying storage tracked or to bridge the external source into a tracked property.

### Q9. How do you handle a list of 10,000 items where individual items change often?

If items are structs in `var items: [Item]`, any element change rewrites the array property and invalidates every view that read `items`, including the list container. That can still be fine because `ForEach` diffing by ID limits actual row updates, but the container body and diffing run on each change. When rows change independently and frequently (a like count, a download progress), I make each row model an `@Observable` class, store `[ItemModel]` in the parent, and let each row view read its own model. Then a change to one item's `progress` invalidates only that row's body, and the parent's array is untouched. I also keep the array itself stable (append in batches) so the container rarely re-evaluates.

### Q10. What are the threading rules for observable models?

Observation does not synchronise your data. The registrar uses a lock internally, but the stored properties are ordinary memory, so concurrent writes or a write racing a read are data races. For UI models the answer is main-actor isolation: annotate the class `@MainActor` (or rely on default main-actor isolation in Swift 6.2 app targets), do heavy work in nonisolated async functions or services, and assign results back on the main actor. In Swift 6 language mode the compiler enforces this. Observers registered with `withObservationTracking` are called on whatever thread mutates, which is another reason to keep mutations on the main actor.

### Q11. How does UIKit in iOS 26 use Observation?

UIKit now evaluates certain update methods inside an observation tracking scope: `layoutSubviews`, `viewWillLayoutSubviews`, `updateConfiguration(using:)`, `draw(_:)` and the new `updateProperties()`. If one of them reads an `@Observable` property, UIKit records it, and when the property changes it invalidates the matching step automatically, for example calling `setNeedsUpdateProperties()` or `setNeedsLayout()`. `updateProperties()` runs before layout and is the place to push model values into views, so a text change does not force layout. The practical effect is that a UIKit screen and a SwiftUI screen can share the same observable model without any Combine bindings or manual notifications. It was available behind an Info.plist key on iOS 18 and is on by default from iOS 26.

### Q12. How would you migrate a large app from `ObservableObject` to `@Observable`?

Incrementally, screen by screen, because both systems coexist. The minimum OS must be iOS 17. For each model: replace `ObservableObject` with `@Observable`, remove `@Published`, add `@MainActor` if missing, mark non-UI state `@ObservationIgnored`. In views: `@StateObject` becomes `@State`, `@ObservedObject` becomes `let` or `@Bindable`, `@EnvironmentObject` becomes `@Environment(Type.self)` with `.environment(_:)` for injection. The risky parts are Combine pipelines that subscribed to `$property` publishers: those need `Observations` (iOS 26+), `withObservationTracking`, or explicit async streams. I would add a test per migrated model that asserts behaviour through its public API, migrate leaf screens first, measure body counts with the SwiftUI instrument before and after, and keep a lint rule that blocks new `ObservableObject` types.

> [!SENIOR]
> The migration is also a chance to fix ownership. Many `ObservableObject` code bases have models created in the wrong place (inline `@ObservedObject`) or passed whole to every child. When you change the wrappers, also decide where each model is owned and narrow what each child reads. That is where most of the performance gain comes from.

### Q13. What are the common pitfalls with `@Observable`?

Five come up repeatedly. Using `@State` for a model that is passed in, which freezes the first instance. Assuming thread safety and mutating from background tasks. Expecting an `@ObservationIgnored` or external value read in a computed property to update the UI. Storing a large array of structs and being surprised that one element change invalidates every reader of the array. And using a property wrapper on a tracked property, which the macro cannot rewrite. A sixth, for code built with toolchains before Xcode 27: `@State private var model = Model()` evaluated `Model()` on every struct re-creation, so side effects in `init` repeated even though only the first instance was kept.

### Q14. Can you observe a model from a non-UI service, for example to sync settings to the server when they change?

Yes. On iOS 26 and later I use `Observations { settings.snapshot }` in a task owned by the service, so each transaction produces one value after the change, and I debounce before sending to the network. Reading a single computed `snapshot` that touches every relevant property keeps the closure simple and coalesces several edits into one sync. On iOS 17 and 18 I either use `withObservationTracking` with re-registration on the main actor, or I add explicit intent methods on the model that call the service, which is often cleaner than observing anyway. The design question is whether syncing is a reaction to state (observe) or part of the action (call it from the intent); for writes to a server I usually prefer the explicit call, and observation for derived side effects like analytics.

### Q15. Does passing an observable model to many child views hurt performance?

No, passing a reference does not create dependencies; reading tracked properties does. A parent that hands `model` to ten children without reading anything does not re-run when the model changes. Each child re-runs only for the properties it reads. What can hurt is a parent that reads a broad property (for example the whole `items` array) only to pass it on, because then the parent depends on it too. So with Observation, passing the model object is often cheaper than passing derived values computed in the parent's body. The exception is reusable leaf components, which should still take plain values so they do not depend on a specific model type.

## Problem solving

### Problem 1: Predict the updates

```swift
@Observable @MainActor final class Session {
    var user: User? = nil
    var unread = 0
}
@Observable @MainActor final class User { var name: String; init(name: String) { self.name = name } }

struct Header: View {
    let session: Session
    var body: some View {
        let _ = print("Header")
        Text(session.user?.name ?? "Guest")
    }
}

struct Badge: View {
    let session: Session
    var body: some View {
        let _ = print("Badge")
        Text("\(session.unread)")
    }
}
```

Both views are on screen with a signed-in user. Which bodies run for each event: (a) `session.unread += 1`, (b) `session.user?.name = "Sam"`, (c) `session.user = User(name: "Kim")`, (d) `session.user = nil`, then (e) the old `User` instance's name is changed.

#### Solution

(a) Only `Badge`: it is the only body that read `unread`.

(b) Only `Header`: it read `session.user` (on the session) and `name` (on that user instance). Nested tracking records the read on the `User` instance.

(c) Only `Header`: `user` on the session changed. After re-running, `Header` now depends on the new user's `name`, not the old one.

(d) Only `Header`. After it re-runs, it reads `session.user` (now `nil`) and nothing on any `User`.

(e) Nothing. The re-tracking after (c) and (d) dropped the dependency on the old instance. This is why Observation does not leak stale subscriptions the way manual Combine forwarding can.

### Problem 2: Build a debounced search model

Write an `@Observable` search model where the view binds to `query`, and results are fetched 300 ms after the user stops typing. Cancel in-flight searches when the query changes. Target iOS 17.

#### Solution

```swift
@Observable @MainActor
final class SearchModel {
    private var storedQuery = ""          // tracked storage
    var query: String {                    // computed: reads are tracked through storedQuery
        get { storedQuery }
        set {
            storedQuery = newValue
            scheduleSearch()
        }
    }
    private(set) var results: [Product] = []
    private(set) var isSearching = false

    @ObservationIgnored private var searchTask: Task<Void, Never>?
    @ObservationIgnored private let api: ProductAPI

    init(api: ProductAPI) { self.api = api }

    private func scheduleSearch() {
        searchTask?.cancel()
        isSearching = false                // a cancelled search no longer owns the flag
        let term = query.trimmingCharacters(in: .whitespaces)
        guard !term.isEmpty else { results = []; return }

        searchTask = Task {
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled else { return }
            isSearching = true
            let found = try? await api.search(term)
            guard !Task.isCancelled else { return } // a newer search owns the state now
            isSearching = false
            if let found { results = found }        // on a network error keep the previous results
        }
    }
}

struct SearchScreen: View {
    @State private var model = SearchModel(api: .live)
    var body: some View {
        List(model.results) { Text($0.name) }
            .overlay { if model.isSearching { ProgressView() } }
            .searchable(text: Bindable(model).query)
    }
}
```

The side effect lives in the setter of a computed property over tracked storage. A `didSet` on a tracked property also works; the explicit setter makes the side effect easier to see, and it keeps the binding working because reads of `query` are tracked through `storedQuery`. The task is cancelled on each keystroke, so only the last query survives the sleep. Both the cancellation check after the sleep and after the network call prevent a stale task from overwriting newer results or the `isSearching` flag. On iOS 26 you could instead iterate `Observations { self.query }` and apply a debounce from AsyncAlgorithms.

## Recap

- `@Observable` rewrites stored properties to call `access` on reads and `withMutation` on writes through an `ObservationRegistrar`; `@ObservationIgnored` opts out.
- SwiftUI tracks the exact properties each body reads and re-tracks on every evaluation, including through nested objects.
- Use `@State` to own, `let` to read, `@Bindable` for bindings, `@Environment(Type.self)` for injected models.
- `withObservationTracking` is one-shot, will-set and runs on the mutating thread; `Observations` (Swift 6.2, iOS 26) is the async, did-set, coalescing alternative.
- UIKit tracks observable reads in update methods from iOS 26, with the new `updateProperties()` step.
- Observation does not make models thread-safe: isolate UI models to the main actor.
- Collections are one property; use observable row models for frequently changing rows.
- Migrate incrementally: `@StateObject` to `@State`, `@ObservedObject` to `let`/`@Bindable`, `@EnvironmentObject` to `@Environment`.
