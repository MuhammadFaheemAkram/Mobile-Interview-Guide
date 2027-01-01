---
title: View Identity, Lifetime and Rendering
summary: Views as values, the attribute graph, when body runs, structural and explicit identity, and the three lifetimes that decide whether your state survives.
level: advanced
tags: [swiftui, identity, lifetime, attribute-graph, rendering, state, performance]
checked: 2026-12-23
---

## Overview

The pull request changes one line, and the reviewer approves it in a minute. When the phone goes offline, the upload card should fade and stop reacting to taps. The project already has an `.if` helper that applies modifiers only when a condition is true.

```swift
UploadCard(photo: photo)      // keeps the caption in its own @State
    .if(isOffline) { $0.opacity(0.4).disabled(true) }
```

Then someone types a long caption in a lift, and the phone loses its signal. The card fades as designed, and the caption is gone. The helper contains an `if` with two branches, so to SwiftUI the faded card is a **different view** from the normal one, and a different view starts with fresh state.

A SwiftUI `View` is a small value that **describes** a piece of UI: "a text with this string, padded by 16". SwiftUI keeps the real, long-lived things (state storage, platform views, layers, layout results) somewhere else and uses your view values only to update them. Almost every confusing SwiftUI behaviour, from "my state reset" to "this screen re-renders on every keystroke", comes from not separating those two worlds.

Senior interviews check three things:

- **What identity is**, and how SwiftUI decides that "this view" in the new description is the same as "that view" in the old one.
- **When `body` runs**, and why it runs more or less often than you expected.
- How those mechanics cause real bugs: a `ForEach` that animates the wrong row, an `AnyView` that kills list performance, a `.task` that restarts unexpectedly.

If you can describe the dependency graph, the three lifetimes and the rule "state lives as long as identity", you can answer most SwiftUI questions that look unrelated, including the classic `@StateObject` versus `@ObservedObject` question.

## How it works under the hood

### Views are values, and `body` is a function

```swift
struct Greeting: View {
    let name: String
    var body: some View {
        Text("Hello, \(name)")
            .padding()
    }
}
```

`Greeting` is a struct with one stored property. Creating it allocates nothing on the heap and does nothing on screen. `body` is a computed property: a pure function from the view's inputs to another description. The `some View` it returns has a concrete static type, here `ModifiedContent<Text, _PaddingLayout>`. Larger bodies produce deeply nested generic types such as `VStack<TupleView<(Text, _ConditionalContent<Image, Text>)>>` (with an iOS 27 target the multi-child type is `TupleContent` instead of `TupleView`).

That static type matters. It tells SwiftUI the **shape** of the UI at compile time: how many children, which positions are conditional, which branch is which. SwiftUI uses it to assign identity without you writing any IDs.

### The attribute graph

When a view first appears, SwiftUI instantiates a node for it in an internal dependency graph (the private `AttributeGraph` framework). Each node holds **attributes**: inputs such as the view value itself, the environment, the values of dynamic properties (`@State`, `@Binding`, `@Environment`, observed objects), and outputs such as the body's result, layout geometry and the display list.

Attributes are connected by dependencies. Evaluating `body` is a **rule** whose inputs are exactly the attributes it read during evaluation. When one input changes, SwiftUI marks every attribute that depends on it as dirty. On the next update (SwiftUI batches updates and runs them before Core Animation commits the frame), it re-evaluates only dirty rules.

```mermaid
flowchart TD
  S["State storage for count"] --> B["Rule: Counter.body"]
  E["Environment: font, colorScheme"] --> B
  V["View value: Counter struct fields"] --> B
  B --> C1["Child: Text value"]
  B --> C2["Child: Button value"]
  C1 --> L["Layout attributes"]
  C2 --> L
  L --> D["Display list"]
  D --> R["Core Animation layers and render server"]
```

The important consequences:

- **Reads create dependencies.** If `body` reads `@State var count`, the body depends on that state. If it reads `model.title` on an `@Observable` model, it depends on `title` and nothing else on that model.
- **Unread state does not cause updates.** If a `@State` value or an `@Observable` property changes and your body never read it, your body does not re-run. Two wrappers are coarser: a view that declares `@Environment(\.key)` re-runs when that key changes, and a view that holds an `ObservableObject` re-runs on any `objectWillChange`, whether or not `body` reads the value.
- **Dirty propagation stops at equal values.** When a parent's body produces a new child value, SwiftUI compares it with the previous one. If all stored properties compare equal, the child's body is not called.

### When does `body` run?

`body` runs when SwiftUI needs a new description for a view whose identity is alive. That happens in two cases:

| Trigger | Example | Notes |
| --- | --- | --- |
| A dynamic property the view depends on has changed | `@State`, the source behind a `@Binding`, an `@Environment` key, a tracked `@Observable` property, `objectWillChange` of an `ObservableObject` | This is the "self-invalidation" path |
| The parent produced a new view value that differs from the old one | Parent passes `name: "Ann"` instead of `"Bob"` | SwiftUI compares field by field; equal values skip the child |

And **not** in these cases:

- When the struct is initialised. Parents re-create child structs on every body run, and that is cheap. Initialising a view is not rendering it.
- When an unrelated `@State` elsewhere changes.
- When an `@Observable` property that the body never read changes.

> [!NOTE]
> The comparison of old and new view values is a SwiftUI implementation detail. Plain values (`Int`, `String`, small structs of them) compare cheaply and reliably. Closures cannot be compared in a meaningful way, so a view that stores a closure is usually treated as changed whenever its parent re-runs. That is one reason to pass narrow data rather than closures to expensive subviews.

### Identity: structural and explicit

Identity answers the question "is this the same view as before?". SwiftUI uses two kinds.

**Structural identity** comes from the view's position in the static type. In this body:

```swift
var body: some View {
    if isLoggedIn {
        HomeView()
    } else {
        LoginView()
    }
}
```

the result type is `_ConditionalContent<HomeView, LoginView>`. The "true" branch and the "false" branch are two different positions. Flipping `isLoggedIn` does not update one view into the other: it **removes** one identity and **inserts** another. All state in the removed branch is destroyed, and if the change is animated, a transition (by default a fade) plays for the removal and the insertion.

**Explicit identity** is an identifier you supply:

- `ForEach(items)` uses each element's `id` (from `Identifiable` or `id: \.someKey`).
- `.id(value)` attaches an identity to any view. When `value` changes, SwiftUI treats it as a new view.
- `ScrollViewReader.scrollTo(_:)` and `matchedGeometryEffect` look views up by explicit IDs.

Explicit identity is layered on top of structural identity. A view with `.id(user.id)` inside the `true` branch of an `if` is identified by both its position and its ID.

### Three lifetimes

| Lifetime | What lives | How long |
| --- | --- | --- |
| View value | Your struct | Very short. Created by the parent's body, compared, then dropped |
| View identity | The node in the graph, its render resources | From insertion until the identity is removed (branch flip, `.id` change, `ForEach` element removed) |
| State | `@State`, `@StateObject`, `@FocusState` | Exactly the same as identity |

The rule to say out loud: **state is tied to identity, not to the struct**. The struct is re-created hundreds of times; the `@State` storage is created once when the identity appears and destroyed when the identity goes away.

### How `@State` actually stores data

`@State` is a `DynamicProperty`. The struct holds only the initial value and a lightweight handle. When SwiftUI installs the view in the graph, it allocates storage for the value and links the handle to it. On later re-creations of the struct, the initial value you wrote (`= 0`) is ignored because storage already exists for that identity. Reading `wrappedValue` registers a dependency; writing it marks dependents dirty.

Until Xcode 27, `@State` was a property wrapper, and the expression in `@State private var model = Model()` was evaluated **every time the struct was initialised**, even though only the first instance was kept. For `@Observable` classes with expensive or side-effecting initialisers this was a real cost and a source of bugs (duplicate subscriptions, duplicate analytics events, extra network calls).

> [!NOTE]
> In Xcode 27, `@State` is implemented as a **macro**. An `@Observable` object given to `@State` as a default value (`@State private var model = Model()`) is now created **once per view lifetime**, not on every re-initialisation of the parent. A model you build in the view's `init` is still constructed on every `init`. The behaviour is back-deployed to iOS 17, so it applies whenever you build with the new toolchain. It removes the main reason people kept using `@StateObject` for observable models.

### `AnyView` and why it hurts

`AnyView` erases the static type. SwiftUI can no longer tell from the type which branch is which. It has to check the dynamic type of the wrapped view on every update: if it is the same type, it updates in place; if the type changes, it tears down everything inside and builds a new subtree. That has three costs:

- **Lost structure.** Diffing becomes a runtime type check instead of a compile-time shape.
- **Lost state.** Any change of wrapped type destroys state, even when it looks like "the same screen".
- **Slower lists.** In `List` and lazy stacks, SwiftUI can use static type information to size and reuse rows efficiently. Erased rows force more work.

Prefer `@ViewBuilder` functions, `some View` return types, `Group` and `switch` in a builder. Use `AnyView` only at real dynamic boundaries such as a plug-in registry of screens.

### Conditional modifiers destroy state

The popular helper:

```swift
extension View {
    @ViewBuilder
    func `if`<Content: View>(_ condition: Bool, transform: (Self) -> Content) -> some View {
        if condition { transform(self) } else { self }
    }
}
```

wraps the view in `_ConditionalContent`. When `condition` flips, the view moves from one branch to the other, so it gets a **new identity**. Any `@State` inside it resets, any `.task` restarts, text fields lose focus, and the change animates as a removal plus insertion instead of a smooth property change. Use **inert modifiers** with a parameter instead: `.opacity(isHidden ? 0 : 1)`, `.padding(isCompact ? 4 : 16)`, `.disabled(flag)`, `.foregroundStyle(isError ? .red : .primary)`.

### Lifecycle hooks: `onAppear`, `onDisappear`, `task`

| Hook | Fires when | Cancels automatically | Restarts |
| --- | --- | --- | --- |
| `onAppear` | The identity's view is about to appear on screen | No | Every time it appears again (tab switch, pop back) |
| `onDisappear` | It disappeared | n/a | Every time |
| `.task` | Before appearing; runs an async closure | Yes, when the view disappears | Each new appearance |
| `.task(id:)` | Same, plus whenever `id` changes | Yes, previous task cancelled when `id` changes | On every `id` change |

`onAppear` is about **appearance**, not creation. In a `TabView` it fires again when you return to the tab; in a lazy stack it fires when a row is materialised near the viewport. Use `.task` for async loading: it gives you structured cancellation tied to the view's lifetime, and with the default main-actor isolation of views the code before the first `await` runs on the main actor.

### From the graph to pixels

After bodies are evaluated, SwiftUI runs layout (see the layout topic), then produces a **display list**: a description of drawing commands and platform views. Most SwiftUI primitives (text, shapes, images, colours) render through SwiftUI's own rendering into Core Animation layers. Some controls are still backed by UIKit views (for example text inputs and some list machinery). The layer tree is committed to the render server in a Core Animation transaction, which composites and displays it. That is why heavy `body` work shows up as hitches: it delays the commit for that frame.

## Code examples

### Watching what invalidates a body

```swift
import SwiftUI

struct CounterScreen: View {
    @State private var count = 0
    @State private var unrelated = false

    var body: some View {
        // Prints the reason for each body evaluation, e.g.
        // "CounterScreen: @self, @identity, __count, __unrelated changed." first,
        // then "CounterScreen: __count changed." on each tap.
        let _ = Self._printChanges()

        VStack(spacing: 16) {
            Text("Count: \(count)")
            Button("Increment") { count += 1 }
            Toggle("Unrelated", isOn: $unrelated)
            ExpensiveFooter(title: "Static footer") // body not re-run: input unchanged
        }
        .padding()
    }
}

struct ExpensiveFooter: View {
    let title: String
    var body: some View {
        let _ = Self._printChanges() // prints once, at first appearance
        Text(title).font(.footnote)
    }
}
```

`_printChanges()` is a debugging aid, not public API, and it prints to the console. `@self` means the view value changed, `@identity` means the identity is new, and `__count` names the backing storage of a `@State` property (that is Xcode 27, where `@State` is a macro; older toolchains print `_count`). On iOS 17.1+ `Self._logChanges()` writes the same information to the unified log.

### Resetting state on purpose with `.id`

```swift
struct ProfileScreen: View {
    let userID: User.ID

    var body: some View {
        ProfileEditor(userID: userID)
            // New identity per user: draft text, scroll position and tasks reset.
            .id(userID)
    }
}

struct ProfileEditor: View {
    let userID: User.ID
    @State private var draftBio = ""

    var body: some View {
        TextEditor(text: $draftBio)
            .task { draftBio = await ProfileAPI.bio(for: userID) }
    }
}
```

Without `.id(userID)`, switching from one user to another would keep the same identity, so `draftBio` would still hold the first user's text and `.task` would not re-run. An alternative that keeps identity is `.task(id: userID)`, which re-runs the loader but leaves other state alone. Pick deliberately.

### Inert modifier versus conditional branch

```swift
struct SearchField: View {
    @Binding var query: String
    let showsError: Bool

    var body: some View {
        // ❌ identity flips with showsError: focus lost, typing interrupted
        // if showsError { field.border(.red) } else { field }

        // ✅ same identity, only a parameter changes
        TextField("Search", text: $query)
            .padding(8)
            .overlay {
                RoundedRectangle(cornerRadius: 8)
                    .stroke(showsError ? Color.red : Color.secondary, lineWidth: 1)
            }
    }
}
```

### `task(id:)` for loading that follows an input

```swift
struct ArticleView: View {
    let articleID: Article.ID
    @State private var article: Article?

    var body: some View {
        Group {
            if let article {
                ArticleBody(article: article)
            } else {
                ProgressView()
            }
        }
        .task(id: articleID) {
            article = nil
            do {
                article = try await ArticleAPI.fetch(articleID)
            } catch is CancellationError {
                // A newer ID replaced this one, or the view disappeared.
            } catch {
                // Show an error state in real code.
            }
        }
    }
}
```

When `articleID` changes, SwiftUI cancels the running task and starts a new one, so a slow response for the old article cannot overwrite the new one, provided the API honours cancellation.

## Pitfalls and interview traps

> [!TRAP]
> "SwiftUI redraws the whole screen on every state change." It re-evaluates only bodies whose dependencies changed, compares the resulting child values, and updates only what differs. Re-creating structs is not redrawing.

> [!TRAP]
> "Putting work in a view's `init` is fine because it runs once." The parent re-creates the struct on every body run. Anything in `init` (formatters, network calls, subscriptions) runs again and again. Keep `init` trivial; put work in `.task` or in a model owned by state.

> [!TRAP]
> "`.id(UUID())` makes a view refresh." It gives the view a new identity every time the enclosing body runs, which destroys its state and restarts its tasks each time. Use a stable ID that changes only when you want a reset.

> [!WARNING]
> `ForEach` over indices (`ForEach(0..<items.count, id: \.self)`) ties identity to position: deleting or inserting rows shifts state to the wrong rows and animations target the wrong cells. `id: \.self` over values that are not unique gives several rows the same identity, and the results are undefined.

> [!TRAP]
> "`onAppear` is SwiftUI's `viewDidLoad`." It is closer to `viewWillAppear`. It can fire many times for one identity, and in lazy containers it fires when rows come near the viewport.

> [!WARNING]
> Starting `Task { }` inside `onAppear` creates an unstructured task that is not cancelled when the view disappears. Prefer `.task`, which is cancelled automatically.

> [!TRAP]
> "`AnyView` is just a performance hint." It changes semantics: when the wrapped type changes, state below is destroyed.

## Interview questions

### Q1. Why are SwiftUI views structs, and what does a view value actually represent?

A view value is a lightweight, immutable description of UI, not the UI itself. Structs fit that role: they are cheap to create (usually no heap allocation), have value semantics so SwiftUI can compare old and new descriptions safely, and cannot be shared and mutated from elsewhere. The long-lived parts (state storage, layout results, platform views, layers) live in SwiftUI's graph and are keyed by identity. Your struct is re-created every time a parent's body runs; that is expected and cheap. The real question an interviewer is probing is whether you understand that creating a view value is not rendering, so you keep `init` trivial and never treat the struct as an object with a lifecycle.

### Q2. When does a view's `body` run?

In two situations. First, when a dynamic property the view depends on changes: a `@State` value, a `@Binding`'s source or a tracked `@Observable` property that the body **read**, an environment key the view declares, or any `objectWillChange` of an `ObservableObject` held by `@ObservedObject` or `@StateObject`, even if the changed property was not read. Second, when the parent re-runs and produces a new value for this view whose stored properties differ from the previous value. If the new value compares equal, SwiftUI skips the body. Body does **not** run just because the struct was initialised, and it does not run when `@State` or `@Observable` data it never read changes. This is why narrowing what a body reads is the main performance tool in SwiftUI.

### Q3. Explain structural identity versus explicit identity.

Structural identity comes from a view's position in the static type that `body` returns. Each branch of an `if` or `switch` is a different position in a `_ConditionalContent`, and each child of a `TupleView` (`TupleContent` with an iOS 27 target) is a separate slot. SwiftUI uses that to match views across updates without IDs. Explicit identity is a value you supply: the `id` of elements in `ForEach`, or `.id(_:)` on any view. It is used where position is not enough, mainly dynamic collections, and to force a reset. Explicit identity sits on top of structural identity: a view with `.id(x)` inside an `if` branch is identified by both. The practical rule is to keep structure stable (prefer inert modifiers) and to make IDs stable and unique.

### Q4. What are the three lifetimes in SwiftUI?

The **view value** lifetime is the life of your struct: created in a parent body, compared, discarded, often within microseconds. The **identity** lifetime runs from when SwiftUI inserts a view at a given identity until that identity is removed, for example when an `if` branch flips, an `.id` changes or a `ForEach` element is deleted. The **state** lifetime equals the identity lifetime: `@State`, `@StateObject` and `@FocusState` storage is created when the identity appears and destroyed when it goes away. (`.task` is shorter: it follows appearance, so it is cancelled on disappear and restarts on the next appearance.) Most "my state reset" bugs are identity changes you did not intend, and most "my state did not reset" bugs are identity that stayed the same when you expected a new one.

### Q5. What does this code do when `isEditing` toggles, and how would you fix it?

```swift
struct NoteRow: View {
    @State private var isExpanded = false
    let isEditing: Bool

    var body: some View {
        if isEditing {
            content.background(Color.yellow)
        } else {
            content
        }
    }

    var content: some View {
        Text("Note").onTapGesture { isExpanded.toggle() }
    }
}
```

The `@State` lives on `NoteRow`, so `isExpanded` survives. But the `Text` inside moves between the two branches of `_ConditionalContent`, so it gets a new identity on every toggle: it is removed and re-inserted instead of updated, and any state inside `content` (if it were a stateful subview, a text field's focus, a running `.task`) would reset. The fix is one branch with an inert modifier: `content.background(isEditing ? Color.yellow : Color.clear)`. The general rule: when the same thing should merely look different, change a parameter, not the structure.

### Q6. Why is `AnyView` discouraged?

`AnyView` erases the static type of what it wraps, so SwiftUI loses compile-time knowledge of the structure. On each update it compares the dynamic types: same type, update in place; different type, destroy and rebuild the whole subtree, losing state. Diffing becomes a runtime check, and inside lists and lazy stacks SwiftUI cannot use static type information to handle rows efficiently. The alternatives are `@ViewBuilder` functions returning `some View`, `switch` inside a builder, `Group`, and generics. `AnyView` is still acceptable at true dynamic boundaries, such as a feature registry where screens come from modules unknown at compile time, as long as each wrapped type is stable over time.

### Q7. What is the attribute graph?

It is SwiftUI's internal dependency graph, implemented in the private AttributeGraph framework. Each live view identity owns attributes: inputs such as the view value, environment and dynamic property values, and outputs such as the evaluated body, layout geometry and display list. Rules compute outputs from inputs, and the graph records which inputs each rule actually read. When an input changes, SwiftUI marks dependent attributes dirty and, on the next update before the frame commits, recomputes only those. That is how SwiftUI can re-evaluate a single small view after a state change without touching its siblings. It also explains why reading a `@State` or `@Observable` property is what subscribes you: those dependencies are discovered from reads, not declared.

### Q8. What does `Self._printChanges()` print, and when would you use it?

Called inside `body`, it prints the reasons the body was evaluated: `@self` if the view value differed from the previous one, `@identity` if this is a new identity, and the names of changed dynamic properties, such as `__count` for a `@State var count` (`_count` before Xcode 27). I use it to answer "why does this body run so often?": if I see `@self` on every keystroke elsewhere on the screen, a parent is passing a changing value or a closure; if I see a property I did not expect, the body reads more than it should. It is underscored, unsupported API, so it must never ship. On iOS 17.1+ `_logChanges()` sends the same data to the unified log, and in Xcode 26+ the SwiftUI instrument gives the production-grade version of this view.

### Q9. What is the difference between `onAppear` and `.task`?

`onAppear` runs a synchronous closure when the view appears, every time it appears. It has no cancellation, so if you start `Task { }` inside it, that work outlives the view. `.task` runs an async closure tied to the view: it starts before the view appears and is **cancelled automatically** when the view disappears. `.task(id:)` additionally cancels and restarts when the ID changes, which is ideal for "load data for the current selection". For async loading in SwiftUI I default to `.task`; I keep `onAppear` for synchronous side effects like analytics, and even then I remember it can fire repeatedly.

### Q10. A parent re-renders 60 times a second during an animation. Does every child's body also run 60 times?

Not necessarily. Each time the parent's body runs, SwiftUI creates new child values and compares them with the previous ones. Children whose inputs did not change are skipped. Children whose inputs change on each frame (a value computed per frame, a closure created in the parent's body, a newly created object) will re-run. So the answer depends on what you pass down. A plain `withAnimation` change is different again: the parent's body runs once and SwiftUI interpolates the values without re-running bodies. The fix for an expensive child is to pass it only the stable data it needs, extract it into its own view, avoid capturing changing values in closures, and, if needed, make it `Equatable` with `.equatable()` so SwiftUI uses your comparison.

### Q11. How does SwiftUI keep `@State` when the struct is re-created?

The struct holds only the initial value and a handle. When the view's identity is installed in the graph, SwiftUI allocates the actual storage and binds the handle to it before calling `body`. Later structs for the same identity are bound to the same storage, and the initial value expression is ignored because storage already exists. Reading through the handle registers a dependency; writing marks dependents dirty and schedules an update. This is also why reading `@State` in `init` gives the initial value rather than the live one: the handle is not yet connected to storage. And it explains why `@State` should be `private`: external code that passes a value in can only ever set the initial value.

### Q12. What changed about `@State` in Xcode 27?

`@State` is now implemented as a macro rather than a plain property wrapper. The visible effect is on reference types: with `@State private var model = FeedModel()`, the old wrapper evaluated `FeedModel()` every time the struct was initialised and kept only the first instance, so any side effects in the initialiser ran repeatedly. With the macro, an `@Observable` object stored in `@State` is created once per view lifetime. Because it is a compile-time change, it is back-deployed to iOS 17 when you build with the new toolchain. In an interview I would mention it as the reason `@State` plus `@Observable` is now a complete replacement for `@StateObject`, while noting that code built with older toolchains still has the old behaviour.

### Q13. Your team uses a `.if(condition) { $0.modifier }` helper everywhere. What do you say in code review?

I would explain that it wraps the view in `_ConditionalContent`, so whenever `condition` changes the view switches branches and gets a new identity. That resets `@State`, restarts `.task`, drops focus and turns property changes into insert and remove transitions. It also makes the body's type bigger and type-checking slower. I would suggest inert modifiers that take a parameter (`opacity`, `padding`, `foregroundStyle`, `disabled`, `overlay` with a clear colour). The helper is only safe when the condition is constant for the lifetime of the view, such as a platform or OS version check, and even then `#if` or `if #available` inside the specific modifier is clearer. I would also add a lint rule so the pattern does not come back.

### Q14. How would you design a large screen so that typing in one field does not re-run the whole screen?

First I make sure the field's state is local to the smallest view that needs it, so changes invalidate only that subtree. Second, I split the screen into child views with narrow inputs: each child gets the few values it renders, not the whole model. Third, with `@Observable` models, each child reads only the properties it shows, so per-property tracking keeps invalidation local. Fourth, I avoid closures and changing values in the parent's body that would make every child compare as changed. Finally I verify with `_printChanges()` during development and the SwiftUI instrument in Xcode 26+ to see update counts and long body updates. The senior point is that SwiftUI performance is about controlling the dependency graph, not about micro-optimising individual bodies.

> [!SENIOR]
> In a real code base, the biggest wins usually come from one root cause: a single large view model observed by a root view and passed whole to every child. Moving to `@Observable` with per-property tracking and splitting the root view into focused subviews often removes most body evaluations without any change to the visual design. Measure before and after with the SwiftUI instrument so the team trusts the change.

### Q15. What happens to a view's state when its row is scrolled out of a `LazyVStack` and back?

Do not count on it. The lazy stack may discard rows that are far off screen together with their state, although the `ForEach` element and its ID still exist. After a short scroll the state is usually still there. After a long one it is gone: first in views nested deeper inside the row, then also `@State` declared directly on the row view. `List` drops it even sooner. So the bug rarely shows in a quick test. `onDisappear` and `onAppear` fire as the row leaves and returns, and `.task` is cancelled and restarted, because those track appearance, not identity. So never use `onAppear` as "created" or `onDisappear` as "destroyed" in lazy containers. State that must survive scrolling belongs in the model, keyed by the element's ID, and the row gets a binding to it. Keep expensive data such as decoded images in a shared cache so memory stays bounded.

## Problem solving

### Problem 1: The form that forgets

A checkout form shows a promo code field. When the user enters an invalid code, the field gets a red border. Users report that the keyboard closes and the field flickers every time the error appears, so they cannot correct the code without tapping the field again. Here is the code:

```swift
struct PromoField: View {
    @Binding var isInvalid: Bool
    @State private var code = ""

    var body: some View {
        if isInvalid {
            field.border(.red)
        } else {
            field
        }
    }

    private var field: some View {
        TextField("Promo code", text: $code)
            .onSubmit { isInvalid = !PromoValidator.isValid(code) }
    }
}
```

Explain the bug and fix it.

#### Solution

`code` lives on `PromoField`, so the text itself survives; the trouble is the `TextField`. The two `if` branches are different structural positions, so when `isInvalid` flips, the `TextField` in the old branch is removed and a new one is inserted. The new text field has a new identity: it is not first responder, so the keyboard closes, and any internal editing state is lost. If `code` had been moved into a child view inside `field`, it would also reset.

```swift
struct PromoField: View {
    @Binding var isInvalid: Bool
    @State private var code = ""
    @FocusState private var isFocused: Bool

    var body: some View {
        TextField("Promo code", text: $code)
            .focused($isFocused)
            .padding(8)
            .overlay {
                RoundedRectangle(cornerRadius: 6)
                    .stroke(isInvalid ? Color.red : Color.secondary.opacity(0.4), lineWidth: 1)
            }
            .onSubmit {
                isInvalid = !PromoValidator.isValid(code)
                if isInvalid { isFocused = true }
            }
    }
}
```

One branch, one identity, and only the stroke colour changes. The explicit focus binding is needed too: pressing Return in a single-line field ends editing by default, so it puts focus back when validation fails.

### Problem 2: Reset the right amount

A messaging app shows `ConversationView(conversationID:)`. When the user switches conversations in a split view, the draft text from the previous conversation appears in the new one, and the "load older messages" task does not run. One engineer proposes `.id(conversationID)`, another proposes `.task(id: conversationID)`. Which do you choose?

#### Solution

They solve different problems. `.id(conversationID)` gives the whole `ConversationView` a new identity per conversation, so every piece of state below it resets: the draft, scroll position, focus, any child `@State`, and all tasks restart. `.task(id:)` keeps the identity and restarts only the loading task.

Here the draft must not leak across conversations, so state must reset. But a better product answer keeps drafts per conversation, so neither approach alone is right:

```swift
@Observable @MainActor
final class DraftStore {
    private var drafts: [Conversation.ID: String] = [:]
    func draft(for id: Conversation.ID) -> String { drafts[id, default: ""] }
    func setDraft(_ text: String, for id: Conversation.ID) { drafts[id] = text }
}

struct ConversationView: View {
    let conversationID: Conversation.ID
    @Environment(DraftStore.self) private var drafts
    @State private var messages: [Message] = []

    var body: some View {
        VStack {
            MessageList(messages: messages)
            TextField("Message", text: Binding(
                get: { drafts.draft(for: conversationID) },
                set: { drafts.setDraft($0, for: conversationID) }
            ))
        }
        .task(id: conversationID) {
            messages = []
            guard let recent = try? await ChatAPI.recent(in: conversationID),
                  !Task.isCancelled else { return } // a cancelled load must not overwrite the new one
            messages = recent
        }
    }
}
```

Drafts live outside view identity, keyed by conversation, and loading follows the ID. Use `.id` when you want a clean slate for everything below; use `.task(id:)` when only the async work should follow the input.

## Recap

- A `View` is a cheap value that describes UI. The live parts sit in SwiftUI's attribute graph, keyed by identity.
- Bodies re-run when a dynamic property they depend on changes, or when the parent passes a value that differs. Initialising a struct is not rendering.
- Reads create dependencies. Narrow reads mean narrow invalidation.
- Structural identity comes from position in the static type; explicit identity from `ForEach` IDs and `.id`.
- State lives exactly as long as identity. Branch flips and `.id` changes destroy it.
- Avoid `AnyView` and conditional-modifier helpers; prefer inert modifiers with parameters.
- `onAppear` tracks appearance and can repeat; `.task` is cancelled on disappear and `.task(id:)` restarts on change.
- Xcode 27 makes `@State` a macro: an `@Observable` object that is the default value of a `@State` property is created once per view lifetime, back-deployed to iOS 17.
- Debug with `_printChanges()` and verify with the SwiftUI instrument.
