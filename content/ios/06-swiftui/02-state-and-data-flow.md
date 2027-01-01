---
title: State and Data Flow
summary: Sources of truth versus derived values, every SwiftUI property wrapper and when to use it, preferences for child-to-parent data, and the bugs each choice prevents.
level: core
tags: [swiftui, state, binding, stateobject, environment, preferences, data-flow]
checked: 2026-12-23
---

## Overview

A support ticket for a contacts app on iPad says: "I renamed Anna, and now Ben has her new name too." The user had edited Anna, then tapped Ben in the sidebar. The heading on the right changed to Ben, but the text field still showed Anna's new name. Then they tapped Save.

```swift
struct ContactEditor: View {
    let contact: Contact
    @State private var name: String

    init(contact: Contact) {
        self.contact = contact
        _name = State(initialValue: contact.name)
    }
    // body: TextField("Name", text: $name), then save(name, for: contact.id)
}
```

SwiftUI used that initial value once, for Anna. When the same editor received Ben, `contact` changed and `name` did not. The screen now held two answers to one question, and Save combined them.

SwiftUI's promise is "UI is a function of state". It only holds if every piece of data has **exactly one source of truth**, and every view either owns that source, borrows a reference to it, or reads a value derived from it. The property wrappers (`@State`, `@Binding`, `@StateObject`, `@ObservedObject`, `@EnvironmentObject`, `@Environment`, `@AppStorage`, `@SceneStorage`, `@FocusState`) are just different answers to two questions:

1. **Who owns this data?** The view, a parent, the app, the system, or disk.
2. **What kind of data is it?** A value type, a reference type, or a system value such as focus.

Juniors are asked what `@Binding` does. Seniors are asked why a view model resets every time a parent re-renders, how a child reports its size to a parent, and how to structure data flow for twenty screens. This topic covers the classic wrappers. The Observation framework (`@Observable`, `@Bindable`) has its own topic next, and this one points to it where the modern answer differs.

## How it works under the hood

### Source of truth versus derived value

A **source of truth** is the one place where a piece of data is stored and mutated. A **derived value** is computed from sources of truth and is never stored separately.

```swift
struct CartView: View {
    @State private var items: [CartItem] = []      // source of truth
    var total: Decimal { items.map(\.price).reduce(0, +) } // derived, never stored

    var body: some View {
        VStack {
            List($items) { $item in CartRow(item: $item) } // bindings into the source
            Text(total, format: .currency(code: "EUR"))
        }
    }
}
```

The most common data-flow bug is **duplicated truth**: copying a value into a second `@State` "for convenience" and then failing to keep the two in sync. If you can compute it, compute it. If you need it in a child, pass a value (read-only) or a binding (read-write), never a copy.

### Every wrapper is a `DynamicProperty`

All SwiftUI data wrappers conform to `DynamicProperty`. Before SwiftUI calls `body`, it walks the view's stored properties, finds dynamic properties, and connects each one to storage that lives in the attribute graph for that identity (or in the environment, or in `UserDefaults`). Reading them during `body` records a dependency. That is why:

- They only work inside a view (or a type nested in one that is itself a dynamic property) that SwiftUI installs.
- Reading them in `init` gives initial or default values, not live ones.
- Their storage lifetime is the view's identity lifetime (except environment and persisted storage, which live elsewhere).

### `@State`: view-owned value

`@State` declares storage owned by this view identity. Use it for local, transient UI state: whether a section is expanded, the text in a search field, the selected tab, a sheet's presentation flag. Mark it `private`, because only the initial value can come from outside, and only the first time.

The projected value `$name` is a `Binding<Value>`: a get and set pair that reads and writes the same storage. Passing `$name` on does not count as reading the value: a body that only hands out the binding does not re-run when the value changes.

### `@Binding`: borrowed read-write access

A `Binding` does not own anything. It is a reference to someone else's source of truth. Children that need to edit a parent's state take a `@Binding`. You can derive bindings with key paths (`$settings.isEnabled`), by subscripting into collections with `ForEach($items) { $item in ... }`, or by building one by hand with `Binding(get:set:)` when you need transformation or validation.

### `@StateObject` and `@ObservedObject`: reference types with Combine

Before iOS 17, reference-type models conformed to `ObservableObject` and published changes through `objectWillChange` (synthesised from `@Published` properties).

- `@StateObject` means **this view owns the object**. SwiftUI calls the initialiser autoclosure once, when the identity appears, and keeps the instance for the identity's lifetime.
- `@ObservedObject` means **someone else owns it**. The view only subscribes to `objectWillChange`. If the view creates the object inline, a new instance is created every time the struct is initialised.

```mermaid
flowchart TD
  P["Parent body runs"] --> C["Child struct re-created"]
  C --> Q{"Wrapper on the model property?"}
  Q -- "@StateObject" --> S["Existing instance reused, autoclosure ignored"]
  Q -- "@ObservedObject with inline init" --> N["New instance created, old state lost"]
  Q -- "@ObservedObject passed in" --> O["Whatever the parent passes, parent owns it"]
```

Any `@Published` change invalidates **every** view observing the object, whether or not that view reads the changed property. That coarse granularity is the main reason to move to `@Observable`.

### `@EnvironmentObject` and `@Environment`

The **environment** is a dictionary-like set of values that flows down the view tree. Each view sees its parent's environment plus any modifiers applied above it.

- `@EnvironmentObject var session: Session` looks up an `ObservableObject` by type, injected with `.environmentObject(session)`. If none was injected, the app **crashes** at runtime when the property is read.
- `@Environment(\.dismiss)`, `@Environment(\.colorScheme)`, `@Environment(\.locale)` read system values.
- `@Environment(Session.self)` reads an `@Observable` object injected with `.environment(session)` (iOS 17+). The optional form `@Environment(Session.self) var session: Session?` avoids the crash.

Custom environment values used to require a key type plus an extension. Since Xcode 16 the `@Entry` macro generates the key:

```swift
extension EnvironmentValues {
    @Entry var analytics: AnalyticsClient = .noop
    @Entry var featureFlags: FeatureFlags = .default
}

// Inject:  .environment(\.analytics, LiveAnalytics())
// Read:    @Environment(\.analytics) private var analytics
```

`@Entry` also works for `FocusedValues`, `Transaction` and `ContainerValues`. Because the macro just generates code, it back-deploys to older OS versions.

Environment lookups are tracked per key path: a view that declares `@Environment(\.colorScheme)` re-runs when the colour scheme changes, not when `\.locale` changes.

### Preferences: data flowing up

The environment flows down. **Preferences** flow up. A child sets a value with `.preference(key:value:)`; SwiftUI combines values from all children using the key's `reduce` function; an ancestor reads the combined value with `.onPreferenceChange` or transforms it with `overlayPreferenceValue` / `backgroundPreferenceValue`. SwiftUI uses preferences internally for `navigationTitle`, toolbar items and `presentationDetents`: the child declares, the container reads.

```mermaid
flowchart BT
  C1["Child A sets height 120"] --> R["reduce combines values"]
  C2["Child B sets height 80"] --> R
  R --> P["Ancestor onPreferenceChange receives max 120"]
```

Preference updates run after layout, so writing to `@State` inside `onPreferenceChange` triggers another update pass. If that write changes layout, which changes the preference again, you get a loop (SwiftUI logs "Bound preference ... tried to update multiple times per frame").

### Persistence wrappers: `@AppStorage` and `@SceneStorage`

- `@AppStorage("key")` reads and writes `UserDefaults` and invalidates the view when that key changes. Good for small settings: theme, onboarding flag. Not for secrets (use the Keychain) or large data.
- `@SceneStorage("key")` stores small values per **scene** for state restoration: selected tab, navigation path data, a draft. The system saves and restores it with the scene. It is not shared across scenes and not guaranteed to survive if the user force-quits.

Both support `Bool`, `Int`, `Double`, `String`, `URL`, `Data` and `RawRepresentable` types whose raw value is `Int` or `String`.

### `@FocusState`

`@FocusState` tracks which field has keyboard focus. Bind it with `.focused($isFocused)` for a single field or `.focused($focus, equals: .email)` for an enum of fields. Setting it moves focus programmatically; it becomes `nil` or `false` when focus leaves. It replaces many UIKit `becomeFirstResponder` dances.

### Unidirectional data flow

Even without a framework, a SwiftUI app reads best when data flows in one direction:

```mermaid
flowchart LR
  ST["State: source of truth"] --> V["View renders state"]
  V --> A["User action"]
  A --> M["Mutation through a method on the owner"]
  M --> ST
```

Views do not mutate shared models directly from deep inside the tree. They call an intent method (`cart.add(item)`) on the owner, or edit through a binding that the owner handed down deliberately. That keeps mutations auditable and testable. Architectures such as TCA make this explicit with actions and reducers; plain MVVM with `@Observable` gets most of the benefit with less ceremony.

### Which wrapper should I use?

| Data | Owner | Wrapper (iOS 17+ with Observation) | Wrapper (iOS 16 and earlier) |
| --- | --- | --- | --- |
| Local value, UI-only | This view | `@State private var` | `@State private var` |
| Parent's value, child edits it | Parent | `@Binding var` | `@Binding var` |
| Parent's value, child reads it | Parent | `let` | `let` |
| Model object created by this view | This view | `@State private var model = Model()` with `@Observable` | `@StateObject private var model = Model()` |
| Model object passed in, read only | Someone else | `let model: Model` (or `var`) | `@ObservedObject var model: Model` |
| Model object passed in, need bindings | Someone else | `@Bindable var model: Model` | `@ObservedObject var model` then `$model.field` |
| App-wide object, many screens | App or feature root | `@Environment(Model.self)` | `@EnvironmentObject` |
| System or configuration value | System or ancestor | `@Environment(\.key)` | `@Environment(\.key)` |
| Small user setting | `UserDefaults` | `@AppStorage` | `@AppStorage` |
| Per-scene restoration | Scene | `@SceneStorage` | `@SceneStorage` |
| Keyboard focus | System | `@FocusState` | `@FocusState` (iOS 15+) |
| Child reports to ancestor | Child | `PreferenceKey` | `PreferenceKey` |

## Code examples

### `@StateObject` versus `@ObservedObject`: the classic bug

```swift
import SwiftUI
import Combine

@MainActor
final class TimerModel: ObservableObject {
    @Published private(set) var ticks = 0
    private var cancellable: AnyCancellable?

    init() {
        print("TimerModel init") // watch how often this prints
        cancellable = Timer.publish(every: 1, on: .main, in: .common)
            .autoconnect()
            .sink { [weak self] _ in self?.ticks += 1 }
    }
}

struct TimerBadge: View {
    // ❌ re-created whenever the parent re-renders: count resets to 0
    @ObservedObject var model = TimerModel()
    // ✅ created once per identity
    // @StateObject private var model = TimerModel()

    var body: some View { Text("\(model.ticks)s") }
}

struct Screen: View {
    @State private var query = ""
    var body: some View {
        VStack {
            TextField("Search", text: $query)
            Text("Results for \(query)")      // reads query: every keystroke re-runs Screen.body
            TimerBadge()                       // new struct, new TimerModel with @ObservedObject
        }
    }
}
```

With `@ObservedObject`, every keystroke creates a new `TimerModel`, the badge jumps back to zero and a new timer subscription starts each time. With `@StateObject`, SwiftUI evaluates the autoclosure only once for the badge's identity.

### Initialising `@StateObject` from a parameter

```swift
struct OrderDetail: View {
    @StateObject private var model: OrderDetailModel

    init(orderID: Order.ID) {
        // The autoclosure runs only when the identity is first installed.
        _model = StateObject(wrappedValue: OrderDetailModel(orderID: orderID))
    }

    var body: some View { OrderSummary(order: model.order) }
}

// Caller: give it a new identity when the ID changes, or the old model is kept.
// OrderDetail(orderID: selected).id(selected)
```

The same applies to `@State` with `@Observable` models: `_model = State(initialValue: OrderDetailModel(orderID: orderID))` only takes effect for a new identity.

### Child-to-parent: equal-width labels with a `PreferenceKey`

```swift
struct MaxWidthKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = max(value, nextValue())
    }
}

struct FormRow: View {
    let label: String
    let labelWidth: CGFloat?
    @Binding var value: String

    var body: some View {
        HStack {
            Text(label)
                .fixedSize()
                .background(GeometryReader { proxy in
                    Color.clear.preference(key: MaxWidthKey.self, value: proxy.size.width)
                })
                .frame(width: labelWidth, alignment: .leading)
            TextField(label, text: $value)
        }
    }
}

struct AddressForm: View {
    @State private var labelWidth: CGFloat?
    @State private var street = ""
    @State private var postcode = ""

    var body: some View {
        VStack(alignment: .leading) {
            FormRow(label: "Street", labelWidth: labelWidth, value: $street)
            FormRow(label: "Postcode", labelWidth: labelWidth, value: $postcode)
        }
        .onPreferenceChange(MaxWidthKey.self) { labelWidth = $0 }
    }
}
```

Each label measures itself with a `GeometryReader` in its background (which does not affect its size), publishes the width, the key keeps the maximum, and the parent stores it and hands it back down. Before Xcode 16.3, the iOS 18 SDK wanted a `@Sendable` closure for `onPreferenceChange`, so main-actor views needed `MainActor.assumeIsolated { labelWidth = $0 }` in strict concurrency mode. Now the code compiles as it stands. `onGeometryChange` is an alternative (see the layout topic).

### `@FocusState` with an enum

```swift
struct SignInForm: View {
    enum Field: Hashable { case email, password }

    @State private var email = ""
    @State private var password = ""
    @FocusState private var focus: Field?

    var body: some View {
        Form {
            TextField("Email", text: $email)
                .textContentType(.emailAddress)
                .focused($focus, equals: .email)
                .onSubmit { focus = .password }
            SecureField("Password", text: $password)
                .focused($focus, equals: .password)
                .onSubmit(signIn)
        }
        .onAppear { focus = .email }
    }

    private func signIn() { focus = nil /* dismiss keyboard, then submit */ }
}
```

### A validating `Binding`

```swift
extension Binding where Value == String {
    func limited(to maxLength: Int) -> Binding<String> {
        Binding(
            get: { wrappedValue },
            set: { wrappedValue = String($0.prefix(maxLength)) }
        )
    }
}

// TextField("Code", text: $code.limited(to: 6))
```

The state never gets more than six characters, but the field can still show more of them. When the setter cuts off the seventh one, the state doesn't change, so SwiftUI has no reason to update the field. To shorten the visible text too, bind the field to `$code` and cut it in `.onChange(of: code) { code = String(code.prefix(6)) }`, which does change the state.

## Pitfalls and interview traps

> [!TRAP]
> "`@State` initialised from a parameter will update when the parameter changes." `@State private var name: String` with `init(name:) { _name = State(initialValue: name) }` takes the parameter only when the identity is created. Later values are ignored. Either use `.id(name)` to force a new identity, use a `let` and derive, or sync with `.onChange(of:)` if you truly need an editable copy.

> [!TRAP]
> "`@ObservedObject` and `@StateObject` behave the same, one is just newer." They differ in **ownership**. `@StateObject` creates once per identity; `@ObservedObject` never creates or retains anything across re-creations. Creating an object inline with `@ObservedObject` is always a bug.

> [!WARNING]
> `@EnvironmentObject` crashes with "No ObservableObject of type X found" when an ancestor forgot `.environmentObject`. This often shows up only in previews, sheets presented from UIKit, or a new navigation path. With Observation, use the optional `@Environment(Model.self) var model: Model?` where the object is genuinely optional.

> [!TRAP]
> "Mutating a `@Published` property from a background thread is fine because SwiftUI will redraw." SwiftUI logs "Publishing changes from background threads is not allowed" and you have a data race. Mark models `@MainActor`.

> [!WARNING]
> `Binding.constant(...)` in production code makes controls silently ignore edits. It belongs in previews.

> [!TRAP]
> Using a `@State` copy of a parent value "so the child can edit it" creates two sources of truth. Pass a `@Binding` instead, or let the child own a draft deliberately and commit through a callback.

> [!WARNING]
> A preference that depends on layout which depends on the preference causes an update loop. Make sure the value you write back cannot change the measured size, or break the cycle by comparing before writing.

## Interview questions

### Q1. What is a source of truth, and why does SwiftUI care?

A source of truth is the single place where a piece of data is stored and mutated. Everything else either holds a reference to it (a binding, an observed object) or computes from it. SwiftUI rebuilds UI from state; if the same fact is stored in two places, one of them will eventually be stale and the UI will show contradictory data. In practice I store minimal state, compute everything derivable (totals, filtered lists, validation flags) as computed properties, and pass values or bindings down instead of copies. When I review code, a `@State` whose initial value comes from a parent's property is the first smell I look for.

### Q2. What is the difference between `@State` and `@Binding`?

`@State` owns storage. SwiftUI allocates it for the view's identity and keeps it alive as long as the identity exists. `@Binding` owns nothing: it is a get and set pair pointing to storage owned elsewhere, usually a parent's `@State` or a property of a model. A parent passes `$value` to a child that takes `@Binding var value`. Both trigger updates: writing through a binding mutates the owner's storage, which invalidates every view that read it. Use `@State` when this view is the natural owner, `@Binding` when the child needs to edit a parent's data, and plain `let` when the child only reads.

### Q3. Explain the `@StateObject` versus `@ObservedObject` bug.

If a view writes `@ObservedObject var model = Model()`, the initialiser runs every time the view's struct is created, which happens on every parent body evaluation. Each time SwiftUI gets a fresh instance, so the model's state resets and any work in `init` (timers, subscriptions, network) restarts. `@StateObject` takes the initial value as an autoclosure and evaluates it only once, when the view's identity is installed, then reuses the same instance for the identity's lifetime. The rule: the view that **creates** the object uses `@StateObject`; views that **receive** it use `@ObservedObject`. With Observation on iOS 17+, the equivalents are `@State` for the owner and a plain property or `@Bindable` for receivers.

### Q4. What does this print when the user types three characters in the text field?

```swift
final class Model: ObservableObject { init() { print("init") } }

struct Child: View {
    @StateObject private var model = Model()
    var body: some View { Text("child") }
}

struct Parent: View {
    @State private var text = ""
    var body: some View {
        VStack { TextField("x", text: $text); Text(text); Child() }
    }
}
```

It prints `init` once, when `Child` first appears. Each keystroke re-runs `Parent.body` (it reads `text`; passing only `$text` would not make it depend on the value), which creates a new `Child` struct, but `@StateObject` ignores the autoclosure because storage already exists for that identity. If you change it to `@ObservedObject var model = Model()`, it prints `init` once at first appearance and once per keystroke, four times in total, and the instances are discarded each time. The same question with `@State private var model = Model()` on an `@Observable` class used to print four times with older toolchains (only the first instance kept), and prints once with Xcode 27's `@State` macro.

### Q5. How do you initialise `@StateObject` or `@State` from an initialiser parameter, and what is the catch?

Assign the underscored storage in `init`: `_model = StateObject(wrappedValue: Model(id: id))` or `_model = State(initialValue: Model(id: id))`. The catch is that SwiftUI uses that value only when the view's identity is created. If the parent later passes a different `id`, the view keeps the original model. You fix it by tying identity to the input, `.id(id)` on the call site, which creates a fresh view and model per ID, or by keeping the model stable and having it react with `.task(id: id)` or `.onChange(of: id)`. Which one is right depends on whether all child state should reset.

### Q6. What is the environment, and how do you add a custom environment value?

The environment is a set of values that flows down the view hierarchy. Every view inherits its parent's environment, and modifiers such as `.environment(\.locale, ...)`, `.font(...)` or `.tint(...)` change it for the subtree. Views read values with `@Environment(\.keyPath)`, and SwiftUI tracks dependencies per key, so only views that declare a changed key re-run. To add a custom value since Xcode 16, write `extension EnvironmentValues { @Entry var analytics: AnalyticsClient = .noop }`. The macro generates the `EnvironmentKey` type and the accessor. Before that you wrote the key struct with a `defaultValue` and a computed property by hand. The environment is excellent for dependencies such as clients, formatters and feature flags because it gives you dependency injection without passing parameters through every level.

### Q7. When would you use `@EnvironmentObject` (or `@Environment` with an `@Observable` type) instead of passing a model down?

When many views at different depths need the same object and intermediate views have no use for it: the signed-in session, a cart, theme, a router. Passing it through every initialiser creates noise and coupling. The trade-off is that the dependency becomes implicit: the compiler cannot check it was injected, and a missing injection crashes at runtime for `@EnvironmentObject` and for non-optional `@Environment(Type.self)`. I keep environment objects for genuinely cross-cutting concerns, inject them at the feature root, provide them in every preview, and pass feature-specific models explicitly so the data flow stays readable.

### Q8. How does a child send data to its parent in SwiftUI?

Three ways, depending on the data. A **binding** when the parent owns the value and the child edits it. A **callback closure** (`onSelect: (Item) -> Void`) for events or intents, which keeps the child reusable. A **preference** when the data is something the child declares about itself, often layout-related, and an ancestor needs a combined value from many children: sizes, anchors, titles. A `PreferenceKey` defines a `defaultValue` and a `reduce` that merges sibling values; the ancestor reads with `onPreferenceChange` or `overlayPreferenceValue`. SwiftUI's own `navigationTitle` and `toolbar` work this way. For sizes specifically, iOS 18 SDKs add `onGeometryChange`, which is often simpler than a preference.

### Q9. What is the difference between `@AppStorage` and `@SceneStorage`?

`@AppStorage` is backed by `UserDefaults`, shared by all scenes, and persists until removed. It is for small app-wide settings and re-renders any view that reads the key when it changes, even if it changed elsewhere. `@SceneStorage` is per scene and exists for state restoration: the system saves it when the scene goes to the background and restores it when the scene is recreated. On iPad with two windows, each scene has its own value. Neither is for secrets or large data: tokens go in the Keychain, larger data in files or a database. Both accept only simple types and `RawRepresentable` wrappers of them, so for a navigation path you store `Data` from a `Codable` representation.

### Q10. How does `@FocusState` work, and what problems does it solve?

`@FocusState` is a dynamic property that mirrors which view has keyboard focus. You bind fields to it with `.focused($isFocused)` for a `Bool` or `.focused($focus, equals: .email)` for an optional `Hashable` enum. Reading it tells you where focus is; writing it moves focus or, with `nil` or `false`, dismisses the keyboard. It solves the classic form problems: moving to the next field on submit, focusing the first invalid field after validation, and dismissing the keyboard before submitting. Because it is tied to identity like other state, a field that changes identity (for example via a conditional modifier) loses focus, which is a useful debugging clue.

### Q11. Why does writing to `@State` inside `onPreferenceChange` sometimes cause a loop?

Preferences are collected after layout. Writing to state in the callback invalidates views, which re-runs layout, which may change the preference value, which calls the callback again. If the new state changes the measured size (for example storing a height that is then applied as a frame on the measured view), the cycle never settles, and SwiftUI logs that a preference tried to update multiple times per frame. The fix is to measure something the written value does not affect, apply the value to a different view than the one measured, or compare and write only when the value actually changes beyond a threshold.

### Q12. What is unidirectional data flow, and how would you apply it in a plain SwiftUI app without a framework?

It means state flows down into views and events flow up to a single owner that mutates state; views never reach sideways to mutate shared data. In plain SwiftUI: models are `@Observable` and `@MainActor`, their stored properties are `private(set)`, and all mutations go through intent methods (`cart.add(item)`, `checkout.submit()`). Views receive models or narrow values, call intents on user actions, and get bindings only where editing is the point, such as form fields. This keeps mutations in one place, makes the model unit-testable without a UI, and makes it easy to add logging or undo. TCA formalises the same idea with actions and reducers; I choose it when a team wants strict, testable state machines across many features and accepts the learning curve.

### Q13. A screen uses one large `ObservableObject` view model with twenty `@Published` properties. What problems does that cause and how would you fix it?

Any `@Published` change sends `objectWillChange`, and **every** view observing the object re-runs its body, even views that only read one unrelated property. On a busy screen (a timer, a progress value, typing) that means the whole screen re-evaluates constantly. Fixes in order of preference: migrate to `@Observable`, which tracks per property, so views re-run only when properties they read change; split the model by responsibility so each subview observes a smaller object; pass narrow values instead of the whole model to child views. If migration is not possible yet, avoid publishing high-frequency values on the shared object, and move them into a small dedicated object observed only by the view that shows them.

### Q14. How do you decide what goes into the environment versus explicit parameters in a large modular app?

I put in the environment what is truly cross-cutting and has a sensible default: service clients (analytics, logging, API), configuration (feature flags, locale-dependent formatters), and app-scope objects like the session or router. I pass explicitly what defines the screen: the entity being shown, bindings for editing, callbacks for navigation. Explicit parameters document dependencies and are compiler-checked; environment values reduce plumbing but hide dependencies. For testability, every environment dependency has a no-op or mock default via `@Entry`, so previews and tests never crash and each module can override what it needs. In code review I push back on environment values used to avoid passing one parameter one level down.

> [!SENIOR]
> Data-flow decisions compound. On a team, agree on a short written rule set: who owns models (feature roots), how models are injected (environment for app scope, initialisers for screen scope), which wrappers are banned (`@ObservedObject` with inline initialisation, `Binding.constant` outside previews), and how a feature exposes events (closures or a router). A one-page convention removes most SwiftUI state bugs before they are written.

### Q15. How would you handle a form where the user edits a copy and can cancel?

The form should not edit the source of truth directly, because cancelling would require undoing. I give the form its own draft: `@State private var draft: Profile` initialised from the original when the sheet's identity is created. Controls bind to `$draft.name` and so on. "Save" calls a callback or an intent with the draft (`onSave(draft)`), and the owner validates and commits; "Cancel" just dismisses, and the draft disappears with the sheet's identity. This is one of the few legitimate cases for initialising `@State` from a parameter, because the copy is deliberate and short-lived. For `@Observable` models I make the draft a value type so copying is trivial, and I compare `draft != original` to enable the Save button.

## Problem solving

### Problem 1: The resetting cart badge

A tab bar shows a cart badge. The badge view model subscribes to a cart stream. QA reports the count flickers to zero whenever the user types in the search tab, and the backend sees many duplicate subscriptions.

```swift
struct RootTabs: View {
    @State private var query = ""
    var body: some View {
        TabView {
            SearchScreen(query: $query).tabItem { Label("Search", systemImage: "magnifyingglass") }
            CartScreen().tabItem { CartTabLabel() }
        }
        .onChange(of: query) { SearchLog.record(query) }
    }
}

struct CartTabLabel: View {
    @ObservedObject var model = CartBadgeModel(service: .live)
    var body: some View { Label("Cart \(model.count)", systemImage: "cart") }
}
```

Fix it for iOS 17+ and explain why the fix works.

#### Solution

`RootTabs.body` re-runs on every keystroke because it reads `query` for `.onChange(of:)`. That re-creates `CartTabLabel`, and `@ObservedObject` with an inline initialiser creates a new `CartBadgeModel` each time, which starts a new subscription and starts at zero.

The fix moves ownership to a stable place and uses Observation:

```swift
@Observable @MainActor
final class CartBadgeModel {
    private(set) var count = 0
    @ObservationIgnored private var task: Task<Void, Never>?

    init(service: CartService) {
        task = Task { [weak self] in
            for await count in service.countStream() {
                self?.count = count
            }
        }
    }

    deinit { task?.cancel() }
}

@main
struct ShopApp: App {
    @State private var badge = CartBadgeModel(service: .live) // owned once, app scope

    var body: some Scene {
        WindowGroup {
            RootTabs().environment(badge)
        }
    }
}

struct CartTabLabel: View {
    @Environment(CartBadgeModel.self) private var badge
    var body: some View { Label("Cart \(badge.count)", systemImage: "cart") }
}
```

The model is created once at app scope, so typing cannot re-create it. `CartTabLabel` reads only `badge.count`, so it re-runs only when the count changes. `RootTabs` no longer passes anything that changes per keystroke to the label. On iOS 16 the same structure works with `@StateObject` in the app and `@EnvironmentObject` in the label. Note that `deinit` on a main-actor class is nonisolated; cancelling a task from it is safe.

### Problem 2: Equal-height cards

Three cards sit in an `HStack`. Their text lengths differ, and design wants all three cards to match the tallest one without hard-coding a height. Implement it with a preference key.

#### Solution

```swift
struct HeightKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = max(value, nextValue())
    }
}

struct Card: View {
    let text: String
    let height: CGFloat?

    var body: some View {
        Text(text)
            .padding()
            .fixedSize(horizontal: false, vertical: true) // natural height
            .background(GeometryReader { proxy in
                Color.clear.preference(key: HeightKey.self, value: proxy.size.height)
            })
            .frame(maxWidth: .infinity, minHeight: height, alignment: .top)
            .background(.thinMaterial, in: .rect(cornerRadius: 12))
    }
}

struct CardRow: View {
    let texts: [String]
    @State private var height: CGFloat?

    var body: some View {
        HStack(alignment: .top) {
            ForEach(texts, id: \.self) { Card(text: $0, height: height) }
        }
        .onPreferenceChange(HeightKey.self) { newValue in
            if height != newValue { height = newValue }
        }
    }
}
```

As in the earlier example, only toolchains before Xcode 16.3 may ask you to wrap the write in `MainActor.assumeIsolated { }`.

The geometry reader measures the text's natural height before the `minHeight` frame is applied, so writing the height back cannot change what is measured and the loop settles after one pass. The comparison before writing avoids redundant updates. A simpler alternative for exactly this case is `HStack` with `.frame(maxHeight: .infinity)` on each card inside a `.fixedSize(horizontal: false, vertical: true)` container, which makes the stack take the tallest child's height and stretches the others; mention it as the layout-only solution.

## Recap

- Every fact has one source of truth. Derive everything else; never copy into a second `@State`.
- `@State` owns a value per identity; `@Binding` borrows read-write access; `let` is for read-only input.
- `@StateObject` creates once per identity; `@ObservedObject` never owns. Inline creation with `@ObservedObject` is always a bug.
- Initial values from `init` apply only to a new identity; use `.id` or `.task(id:)` to follow changing inputs.
- Environment flows down and is tracked per key; `@Entry` generates custom keys. Missing environment objects crash unless optional.
- Preferences flow up and are combined with `reduce`; avoid layout feedback loops.
- `@AppStorage` is `UserDefaults` for small settings; `@SceneStorage` is per-scene restoration.
- `@FocusState` drives keyboard focus declaratively.
- Prefer unidirectional flow: models with private setters and intent methods, bindings only for editing.
